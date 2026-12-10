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

    const { telegram_id, rewardId } = req.body || {};

    if (!telegram_id || !rewardId) {
      return res.status(400).json({
        success: false,
        error: 'telegram_id and rewardId required'
      });
    }

    const { data: user, error: userError } = await supabase
      .from('user_profiles')
      .select('*')
      .eq('telegram_id', telegram_id)
      .maybeSingle();

    if (userError) throw userError;

    const { data: reward, error: rewardError } = await supabase
      .from('rewards')
      .select('*')
      .eq('id', rewardId)
      .eq('active', true)
      .maybeSingle();

    if (rewardError) throw rewardError;

    if (!user || !reward) {
      return res.status(400).json({
        success: false,
        error: 'User or reward not found'
      });
    }

    const balance = user.coin_balance || 0;

    if (balance < reward.coin_cost) {
      return res.status(400).json({
        success: false,
        error: 'Insufficient coins'
      });
    }

    // Deduct coins first. The .eq on coin_balance makes this fail
    // if the balance changed since we read it (double-tap protection).
    const { data: updated, error: updateError } = await supabase
      .from('user_profiles')
      .update({ coin_balance: balance - reward.coin_cost })
      .eq('id', user.id)
      .eq('coin_balance', balance)
      .select()
      .maybeSingle();

    if (updateError) throw updateError;

    if (!updated) {
      return res.status(409).json({
        success: false,
        error: 'Balance changed, please try again'
      });
    }

    // Record the redemption; refund if this fails
    const { error: redemptionError } = await supabase
      .from('redemptions')
      .insert([
        {
          user_id: user.id,
          reward_id: reward.id,
          coins_spent: reward.coin_cost,
          status: 'pending'
        }
      ]);

    if (redemptionError) {
      await supabase
        .from('user_profiles')
        .update({ coin_balance: balance })
        .eq('id', user.id);

      return res.status(500).json({
        success: false,
        error: redemptionError.message
      });
    }

    return res.status(200).json({
      success: true,
      message: 'Redemption submitted successfully',
      newBalance: updated.coin_balance
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      error: error.message
    });
  }
}
