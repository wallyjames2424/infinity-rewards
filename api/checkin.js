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

    const today = new Date().toISOString().split('T')[0];
    const yesterday = new Date(Date.now() - 86400000)
      .toISOString()
      .split('T')[0];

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

    if (user.last_checkin === today) {
      return res.status(400).json({
        success: false,
        error: 'Daily check-in already claimed'
      });
    }

    const { data: activity, error: activityError } = await supabase
      .from('activities')
      .select('*')
      .eq('activity_code', 'daily_checkin')
      .single();

    if (activityError) throw activityError;

    const settings = await getSettings();
    const xpReward = num(settings, 'xp_per_checkin', activity.reward_amount);

    const newXp = (user.xp_balance || 0) + xpReward;

    const newStreak =
      user.last_checkin === yesterday ? (user.streak || 0) + 1 : 1;

    const { error: updateError } = await supabase
      .from('user_profiles')
      .update({
        xp_balance: newXp,
        streak: newStreak,
        last_checkin: today
      })
      .eq('id', user.id);

    if (updateError) throw updateError;

    await supabase.from('activity_logs').insert({
      user_id: user.id,
      activity_id: activity.id,
      reward_given: xpReward,
      completed_at: new Date().toISOString()
    });

    return res.status(200).json({
      success: true,
      reward: xpReward,
      xp: newXp,
      streak: newStreak
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      error: error.message
    });
  }
}
