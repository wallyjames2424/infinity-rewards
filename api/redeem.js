import { createClient } from '@supabase/supabase-js';
import { verifyTelegram } from './_verify.js';
import { getSettings, num } from './_settings.js';
import { priceOrder } from './_pricing.js';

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

    const body = req.body || {};

    const { data: user, error: userError } = await supabase
      .from('user_profiles')
      .select('*')
      .eq('telegram_id', tgUser.id)
      .maybeSingle();

    if (userError) throw userError;

    if (!user) {
      return res.status(404).json({ success: false, error: 'User not found' });
    }

    const { data: reward, error: rewardError } = await supabase
      .from('rewards')
      .select('*')
      .eq('id', Number(body.rewardId))
      .eq('active', true)
      .maybeSingle();

    if (rewardError) throw rewardError;

    if (!reward) {
      return res.status(404).json({ success: false, error: 'Reward not available' });
    }

    const settings = await getSettings();
    const priced = await priceOrder(reward, body, settings);

    if (!priced.ok) {
      return res.status(400).json({ success: false, error: priced.error });
    }

    if (
      body.expected_coins !== undefined &&
      Number(body.expected_coins) !== priced.coins
    ) {
      return res.status(409).json({
        success: false,
        error: 'The cost changed. Please check the cost again.'
      });
    }

    const balance = user.coin_balance || 0;

    if (balance < priced.coins) {
      return res.status(400).json({ success: false, error: 'Insufficient coins' });
    }

    // Daily cap on the naira value a user can redeem
    const dailyCap = num(settings, 'daily_redeem_limit_naira', 2000);

    if (dailyCap > 0 && priced.naira > 0) {
      const startOfDay = new Date();
      startOfDay.setUTCHours(0, 0, 0, 0);

      const { data: todayRows, error: todayError } = await supabase
        .from('redemptions')
        .select('naira_value')
        .eq('user_id', user.id)
        .gte('requested_at', startOfDay.toISOString());

      if (todayError) throw todayError;

      const usedToday = (todayRows || []).reduce(
        (sum, r) => sum + (Number(r.naira_value) || 0),
        0
      );

      if (usedToday + priced.naira > dailyCap) {
        return res.status(400).json({
          success: false,
          error: 'Daily redemption limit reached. Try again tomorrow.'
        });
      }
    }

    // Deduct coins first; the balance check stops double-taps
    const { data: updated, error: updateError } = await supabase
      .from('user_profiles')
      .update({ coin_balance: balance - priced.coins })
      .eq('id', user.id)
      .eq('coin_balance', balance)
      .select()
      .maybeSingle();

    if (updateError) throw updateError;

    if (!updated) {
      return res.status(409).json({
        success: false,
        error: 'Balance changed. Please try again.'
      });
    }

    const { error: redemptionError } = await supabase
      .from('redemptions')
      .insert([
        {
          user_id: user.id,
          reward_id: reward.id,
          coins_spent: priced.coins,
          status: 'pending',
          naira_value: priced.naira,
          details: Object.assign(
            { label: priced.label },
            priced.meta,
            priced.details || {}
          )
        }
      ]);

    if (redemptionError) {
      await supabase
        .from('user_profiles')
        .update({ coin_balance: balance })
        .eq('id', user.id);

      throw redemptionError;
    }

    return res.status(200).json({
      success: true,
      message: '✅ ' + priced.label + ' request received. It is being processed.',
      newBalance: updated.coin_balance
    });
  } catch (error) {
    console.error('redeem error:', error);
    return res.status(500).json({ success: false, error: error.message });
  }
}
