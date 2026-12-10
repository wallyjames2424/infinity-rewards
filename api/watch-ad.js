import { createClient } from '@supabase/supabase-js';
import { verifyTelegram } from './_verify.js';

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

    const startOfDay = new Date();
    startOfDay.setUTCHours(0, 0, 0, 0);

    const { data: todayLogs, error: countError } = await supabase
      .from('activity_logs')
      .select('id')
      .eq('user_id', user.id)
      .eq('activity_id', activity.id)
      .gte('completed_at', startOfDay.toISOString());

    if (countError) {
      console.error('count error:', countError);
      throw new Error(
        'count: ' + (countError.message || countError.code || 'unknown')
      );
    }

    if ((todayLogs || []).length >= DAILY_AD_LIMIT) {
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

    const { error: logError } = await supabase
      .from('activity_logs')
      .insert({
        user_id: user.id,
        activity_id: activity.id,
        reward_given: activity.reward_amount,
        completed_at: new Date().toISOString()
      });

    if (logError) throw logError;

    return res.status(200).json({
      success: true,
      reward: activity.reward_amount,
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
