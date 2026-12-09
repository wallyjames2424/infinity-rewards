import { createClient } from '@supabase/supabase-js';

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SECRET_KEY
);

export default async function handler(req, res) {

  try {

    const { userId, rewardId } = req.body;

    // Get user

    const {
      data: user
    } = await supabase
      .from('user_profiles')
      .select('*')
      .eq('id', userId)
      .single();

    // Get reward

    const {
      data: reward
    } = await supabase
      .from('rewards')
      .select('*')
      .eq('id', rewardId)
      .single();

    if (!user || !reward) {
      return res.status(400).json({
        success: false,
        error: 'User or reward not found'
      });
    }

    if (user.coin_balance < reward.coin_cost) {
      return res.status(400).json({
        success: false,
        error: 'Insufficient coins'
      });
    }

    return res.status(200).json({
      success: true,
      message: 'Validation passed'
    });

  } catch(error) {

    return res.status(500).json({
      success: false,
      error: error.message
    });

  }

}
