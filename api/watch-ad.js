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
      return res.status(405).json({
        success: false,
        error: 'POST only'
      });
    }

    const tgUser = verifyTelegram(req);

    if (!tgUser || !tgUser.id) {
      return res.status(401).json({
        success: false,
        error: 'Unauthorized'
      });
    }

    const { data: user, error: userError } = await supabase
      .from('user_profiles')
      .select('*')
      .eq('telegram_id', tgUser.id)
      .maybeSingle();

    if (userError) throw userError;

    if (!user) {
      return res.status(404).json({
        success: false,
        error: 'User not found'
      });
    }

    const { data: activity, error: activityError } = await supabase
      .from('activities')
      .select('*')
      .eq('activity_code', 'watch_ad')
      .single();

    if (activityError) throw activityError;

    const settings = await getSettings();
    const reward = num(settings, 'ad_reward_coins', activity.reward_amount);
    const dailyLimit = num(settings, 'daily_ad_limit', 10);

    const startOfDay = new Date();
    startOfDay.setUTCHours(0, 0, 0, 0);

    const { data: todayLogs, error: countError } = await supabase
      .from('activity_logs')
      .select('id')
      .eq('user_id', user.id)
      .eq('activity_id', activity.id)
      .gte('completed_at', startOfDay.toISOString());

    if (countError) throw countError;

    if ((todayLogs || []).length >= dailyLimit) {
      return res.status(400).json({
        success: false,
        error: 'Daily ad limit reached'
      });
    }

    const newBalance = (user.coin_balance || 0) + reward;

    const { error: updateError } = await supabase
      .from('user_profiles')
      .update({ coin_balance: newBalance })
      .eq('id', user.id);

    if (updateError) throw updateError;

    const { error: logError } = await supabase
      .from('activity_logs')
      .insert({
        user_id: user.id,
        activity_id: activity.id,
        reward_given: reward,
        completed_at: new Date().toISOString()
      });

    if (logError) throw logError;

    return res.status(200).json({
      success: true,
      reward,
      newBalance
    });
  } catch (error) {
    console.error('watch-ad error:', error);

    return res.status(500).json({
      success: false,
      error: error.message
    });
  }
}
