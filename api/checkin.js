import { createClient } from '@supabase/supabase-js';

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

    const { telegram_id } = req.body || {};

    if (!telegram_id) {
      return res.status(400).json({
        success: false,
        error: 'telegram_id missing'
      });
    }

    const today = new Date().toISOString().split('T')[0];
    const yesterday = new Date(Date.now() - 86400000)
      .toISOString()
      .split('T')[0];

    const { data: user, error: userError } = await supabase
      .from('user_profiles')
      .select('*')
      .eq('telegram_id', telegram_id)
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

    const newXp = (user.xp_balance || 0) + activity.reward_amount;

    // Streak continues only if the last check-in was yesterday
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
      reward_given: activity.reward_amount
    });

    return res.status(200).json({
      success: true,
      reward: activity.reward_amount,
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
