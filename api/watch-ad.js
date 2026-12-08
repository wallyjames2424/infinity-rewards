import { createClient } from '@supabase/supabase-js';

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SECRET_KEY
);

export default async function handler(req, res) {
  try {

    const USER_ID = 1;

    const { data: activity, error: activityError } =
      await supabase
        .from('activities')
        .select('*')
        .eq('activity_code', 'watch_ad')
        .single();

    if (activityError) throw activityError;

    const { data: user, error: userError } =
      await supabase
        .from('user_profiles')
        .select('*')
        .eq('id', USER_ID)
        .single();

    if (userError) throw userError;

    const newBalance =
      user.coin_balance + activity.reward_amount;

    const { error: updateError } =
      await supabase
        .from('user_profiles')
        .update({
          coin_balance: newBalance
        })
        .eq('id', USER_ID);

    if (updateError) throw updateError;

    await supabase
      .from('activity_logs')
      .insert({
        user_id: USER_ID,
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
