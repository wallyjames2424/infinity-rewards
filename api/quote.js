import { createClient } from '@supabase/supabase-js';
import { verifyTelegram } from './_verify.js';
import { getSettings, num } from './_settings.js';
import { priceOrder, splitPayment } from './_pricing.js';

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
      .select('coin_balance, wallet_balance')
      .eq('telegram_id', tgUser.id)
      .maybeSingle();

    if (userError) throw userError;
    if (!user) return res.status(404).json({ success: false, error: 'User not found' });

    const { data: reward, error: rewardError } = await supabase
      .from('rewards')
      .select('*')
      .eq('id', Number(body.rewardId))
      .eq('active', true)
      .maybeSingle();

    if (rewardError) throw rewardError;
    if (!reward) return res.status(404).json({ success: false, error: 'Reward not available' });

    const settings = await getSettings();
    const priced = await priceOrder(reward, body, settings);

    if (!priced.ok) {
      return res.status(400).json({ success: false, error: priced.error });
    }

    const rate = Math.max(num(settings, 'coins_per_naira', 100), 0.0001);
    const balCoins = user.coin_balance || 0;
    const coinsToUse = body.coins_to_use === undefined ? undefined : Number(body.coins_to_use);
    const split = splitPayment(priced, rate, balCoins, coinsToUse);

    return res.status(200).json({
      success: true,
      label: priced.label,
      kind: priced.kind,
      naira: priced.naira,
      rate,
      coins_full: priced.coins,
      allow_wallet: priced.kind !== 'cash' && priced.naira > 0,
      coins: split.coins,
      wallet_pay: split.wallet,
      balance_coins: balCoins,
      balance_wallet: Number(user.wallet_balance || 0)
    });
  } catch (error) {
    console.error('quote error:', error);
    return res.status(500).json({ success: false, error: error.message });
  }
}
