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

  // Create redemption record

const redemptionResult =
await supabase
  .from('redemptions')
  .insert([
    {
      user_id: user.id,
      reward_id: reward.id,
      coins_spent: reward.coin_cost,
      status: 'pending'
    }
  ]);

if (redemptionResult.error) {

  return res.status(500).json({
    success: false,
    error:
      redemptionResult.error.message
  });

}

// Deduct coins

const updateResult =
await supabase
  .from('user_profiles')
  .update({
    coin_balance:
      user.coin_balance -
      reward.coin_cost
  })
  .eq('id', user.id);

if (updateResult.error) {

  return res.status(500).json({
    success: false,
    error:
      updateResult.error.message
  });

}

return res.status(200).json({
  success: true,
  message:
    'Redemption submitted successfully'
});



  } catch(error) {

    return res.status(500).json({
      success: false,
      error: error.message
    });

  }

}
