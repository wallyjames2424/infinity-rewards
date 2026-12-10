import { createClient } from '@supabase/supabase-js';

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SECRET_KEY
);

const DAILY_AD_LIMIT = 10;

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

    const { data: activity, error: activityError } = await supabase
      .from('activities')
      .select('*')
      .eq('activity_code', 'watch_ad')
      .single();

    if (activityError) throw activityError;

    // Daily limit: count today's ad rewards for this user
    const startOfDay = new Date();
    startOfDay.setUTCHours(0, 0, 0, 0);

    const { count, error: countError } = await supabase
      .from('activity_logs')
      .select('*', { count: 'exact', head: true })
      .eq('user_id', user.id)
      .eq('activity_id', activity.id)
      .gte('created_at', startOfDay.toISOString());

    if (countError) throw countError;

    if ((count || 0) >= DAILY_AD_LIMIT) {
      return res.status(400).json({
        success: false,
        error: 'Daily ad limit reached'
      });
    }

    const newBalance =
      (user.coin_balance || 0) + activity.reward_amount;

    const { error: updateError } = await supabase
      .from('user_profiles')
      .update({ coin_balance: newBalance })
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
      newBalance
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      error: error.message
    });
  }
}
