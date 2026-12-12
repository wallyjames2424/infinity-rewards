import { createClient } from '@supabase/supabase-js';
import { verifyTelegram } from './_verify.js';
import { getSettings, num } from './_settings.js';

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SECRET_KEY
);

export default async function handler(req, res) {
  try {
    if (req.method !== 'POST') {
      return res.status(405).json({ success: false, error: 'POST only' });
    }

    const tgUser = verifyTelegram(req);
    if (!tgUser || !tgUser.id) {
      return res.status(401).json({ success: false, error: 'Unauthorized' });
    }

    const settings = await getSettings();

    if (String(settings.adsgram_task_enabled).trim() !== 'true') {
      return res.status(400).json({ success: false, error: 'Tasks are switched off' });
    }

    const type =
      String(settings.adsgram_task_reward_type || 'coins').trim() === 'xp'
        ? 'xp'
        : 'coins';
    const amount = num(settings, 'adsgram_task_reward_amount', 10);
    const dailyLimit = num(settings, 'adsgram_task_daily_limit', 3);

    const { data: user, error: userError } = await supabase
      .from('user_profiles')
      .select('*')
      .eq('telegram_id', tgUser.id)
      .maybeSingle();

    if (userError) throw userError;
    if (!user) {
      return res.status(404).json({ success: false, error: 'User not found' });
    }

    const { data: activity, error: activityError } = await supabase
      .from('activities')
      .select('*')
      .eq('activity_code', 'adsgram_task')
      .maybeSingle();

    if (activityError) throw activityError;
    if (!activity) {
      return res.status(500).json({ success: false, error: 'Task activity missing' });
    }

    const startOfDay = new Date();
    startOfDay.setUTCHours(0, 0, 0, 0);

    const { data: todayLogs, error: logsError } = await supabase
      .from('activity_logs')
      .select('id, completed_at')
      .eq('user_id', user.id)
      .eq('activity_id', activity.id)
      .gte('completed_at', startOfDay.toISOString())
      .order('completed_at', { ascending: false });

    if (logsError) throw logsError;

    const logs = todayLogs || [];

    if (logs.length >= dailyLimit) {
      return res.status(400).json({ success: false, error: 'Daily task limit reached' });
    }

    if (
      logs.length > 0 &&
      Date.now() - new Date(logs[0].completed_at).getTime() < 20000
    ) {
      return res.status(429).json({ success: false, error: 'Please wait a moment' });
    }

    const field = type === 'xp' ? 'xp_balance' : 'coin_balance';

    const { error: updateError } = await supabase
      .from('user_profiles')
      .update({ [field]: (user[field] || 0) + amount })
      .eq('id', user.id);

    if (updateError) throw updateError;

    const { error: logError } = await supabase
      .from('activity_logs')
      .insert({
        user_id: user.id,
        activity_id: activity.id,
        reward_given: amount,
        completed_at: new Date().toISOString()
      });

    if (logError) throw logError;

    return res.status(200).json({ success: true, reward: amount, type });
  } catch (error) {
    console.error('adsgram-task error:', error);
    return res.status(500).json({ success: false, error: error.message });
  }
}
