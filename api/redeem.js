import { createClient } from '@supabase/supabase-js';
import { verifyTelegram } from './_verify.js';
import { getSettings, num } from './_settings.js';
import { priceOrder, splitPayment } from './_pricing.js';
import { debitCoins, creditCoins, walletAdjust, refundRedemption } from './_wallet.js';
import { deliver, purchaseOtp, orderEsim } from './_peyflex.js';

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
      .from('user_profiles').select('*').eq('telegram_id', tgUser.id).maybeSingle();
    if (userError) throw userError;
    if (!user) return res.status(404).json({ success: false, error: 'User not found' });

    const { data: reward, error: rewardError } = await supabase
      .from('rewards').select('*').eq('id', Number(body.rewardId)).eq('active', true).maybeSingle();
    if (rewardError) throw rewardError;
    if (!reward) return res.status(404).json({ success: false, error: 'Reward not available' });

    const settings = await getSettings();
    const priced = await priceOrder(reward, body, settings);
    if (!priced.ok) return res.status(400).json({ success: false, error: priced.error });

    const autoOn = String(settings.peyflex_auto_enabled).trim() === 'true' && !!process.env.PEYFLEX_API_TOKEN;
    if ((priced.kind === 'otp' || priced.kind === 'esim') && !autoOn) {
      return res.status(400).json({ success: false, error: 'This service is not available right now.' });
    }

    const rate = Math.max(num(settings, 'coins_per_naira', 100), 0.0001);
    const balCoins = user.coin_balance || 0;
    const balWallet = Number(user.wallet_balance || 0);

    const coinsToUse = body.coins_to_use === undefined ? undefined : Number(body.coins_to_use);
    const split = splitPayment(priced, rate, balCoins, coinsToUse);

    if (
      (body.expected_coins !== undefined && Number(body.expected_coins) !== split.coins) ||
      (body.expected_wallet !== undefined &&
        Math.abs(Number(body.expected_wallet) - split.wallet) > 0.009)
    ) {
      return res.status(409).json({
        success: false,
        error: 'The cost changed. Please check the cost again.'
      });
    }

    if (balCoins < split.coins) {
      return res.status(400).json({ success: false, error: 'Not enough coins' });
    }
    if (balWallet < split.wallet) {
      return res.status(400).json({ success: false, error: 'Not enough wallet balance. Add money first.' });
    }

    // Daily cap applies to the coin-funded part only
    const dailyCap = num(settings, 'daily_redeem_limit_naira', 2000);
    const coinNaira = priced.kind === 'cash' || !(priced.naira > 0)
      ? priced.naira
      : split.coins / rate;

    if (dailyCap > 0 && coinNaira > 0 && priced.kind !== 'otp') {
      const startOfDay = new Date();
      startOfDay.setUTCHours(0, 0, 0, 0);

      const { data: todayRows, error: todayError } = await supabase
        .from('redemptions')
        .select('naira_value, wallet_paid, status, details')
        .eq('user_id', user.id)
        .gte('requested_at', startOfDay.toISOString());
      if (todayError) throw todayError;

      const used = (todayRows || [])
        .filter(r => r.status !== 'refunded' && r.status !== 'rejected' && !(r.details && r.details.kind === 'otp'))
        .reduce((s, r) => s + Math.max(0, (Number(r.naira_value) || 0) - (Number(r.wallet_paid) || 0)), 0);

      if (used + coinNaira > dailyCap) {
        return res.status(400).json({
          success: false,
          error: 'Daily coin redemption limit reached. You can pay with your wallet instead, or try tomorrow.'
        });
      }
    }

    // take the money
    if (split.coins > 0) {
      try {
        await debitCoins(user.id, split.coins);
      } catch (e) {
        if (e.message === 'INSUFFICIENT_COINS') {
          return res.status(400).json({ success: false, error: 'Not enough coins' });
        }
        throw e;
      }
    }

    if (split.wallet > 0) {
      try {
        await walletAdjust(user.id, -split.wallet, 'purchase', null, priced.label);
      } catch (e) {
        if (split.coins > 0) await creditCoins(user.id, split.coins);
        if (e.message === 'INSUFFICIENT_WALLET') {
          return res.status(400).json({ success: false, error: 'Not enough wallet balance. Add money first.' });
        }
        throw e;
      }
    }

    const { data: row, error: insertError } = await supabase
      .from('redemptions')
      .insert([
        {
          user_id: user.id,
          reward_id: reward.id,
          coins_spent: split.coins,
          wallet_paid: split.wallet,
          status: 'pending',
          naira_value: priced.naira,
          details: Object.assign({ label: priced.label }, priced.meta, priced.details || {})
        }
      ])
      .select()
      .maybeSingle();

    if (insertError || !row) {
      if (split.coins > 0) await creditCoins(user.id, split.coins);
      if (split.wallet > 0) await walletAdjust(user.id, split.wallet, 'refund', null, 'Order not saved');
      throw insertError || new Error('Could not save the order');
    }

    if (priced.kind === 'esim') {
      const requestId = 'ir-esim-' + row.id;
      const withId = Object.assign({}, row.details, { request_id: requestId });

      await supabase.from('redemptions').update({ status: 'processing', details: withId }).eq('id', row.id);

      const o = await orderEsim(priced.meta.plan_id, requestId);

      if (o.state === 'ready' || o.state === 'provisioning') {
        const upd = { details: Object.assign({}, withId, { esim_id: o.esim_id }) };
        if (o.state === 'ready') {
          upd.status = 'completed';
          upd.provider_status = 'delivered';
          upd.processed_at = new Date().toISOString();
          upd.details.activation = o.activation;
        } else {
          upd.provider_status = 'provisioning';
        }
        upd.provider_reference = o.esim_id;
        await supabase.from('redemptions').update(upd).eq('id', row.id);

        return res.status(200).json({
          success: true,
          message: o.state === 'ready'
            ? '✅ Your eSIM is ready. Open My eSIMs below to install it.'
            : '⏳ Preparing your eSIM. It will appear in My eSIMs in a few seconds.'
        });
      }

      if (o.state === 'failed') {
        await refundRedemption(row, o.message || 'Provider failed');
        return res.status(502).json({
          success: false,
          error: 'We could not complete this eSIM order. Your payment was returned.'
        });
      }

      return res.status(200).json({
        success: true,
        message: '⏳ Your eSIM order is processing. Check My eSIMs shortly.'
      });
    }

    if (priced.kind === 'otp') {
      await supabase.from('redemptions').update({ status: 'processing' }).eq('id', row.id);

      const o = await purchaseOtp(priced.meta.service_id, priced.meta.country_id);

      if (o.state === 'waiting') {
        await supabase
          .from('redemptions')
          .update({
            provider_reference: o.reference,
            provider_status: 'waiting',
            details: Object.assign({}, row.details, { phone_number: o.phone, expires_at: o.expires_at })
          })
          .eq('id', row.id);

        return res.status(200).json({
          success: true,
          message: '✅ Your number is ready. Use it now and the code will appear here.'
        });
      }

      if (o.state === 'failed') {
        await refundRedemption(row, o.message || 'Provider failed');
        return res.status(502).json({
          success: false,
          error: 'We could not get a number right now. Your payment was returned.'
        });
      }

      return res.status(200).json({
        success: true,
        message: '⏳ Your order is processing. Check back shortly.'
      });
    }

    // automatic delivery for airtime and data
    const auto =
      ['airtime', 'data', 'cable', 'electricity'].includes(priced.kind) &&
      String(settings.peyflex_auto_enabled).trim() === 'true' &&
      process.env.PEYFLEX_API_TOKEN;

    if (!auto) {
      return res.status(200).json({
        success: true,
        message: '✅ ' + priced.label + ' request received. It is being processed.'
      });
    }

    await supabase.from('redemptions').update({ status: 'processing' }).eq('id', row.id);

    const out = await deliver({
      kind: priced.kind,
      networkId: priced.meta.network_id,
      phone: priced.meta.phone,
      amount: priced.naira,
      planCode: priced.meta.plan_code,
      identifier: priced.meta.provider_id,
      iuc: priced.meta.iuc,
      plan: priced.meta.disco_id,
      meter: priced.meta.meter,
      meterType: priced.meta.meter_type
    });

    if (out.state === 'delivered') {
      const upd = {
        status: 'completed',
        provider_reference: out.reference,
        provider_status: 'delivered',
        processed_at: new Date().toISOString()
      };
      if (out.token) upd.details = Object.assign({}, row.details, { token: out.token });

      await supabase.from('redemptions').update(upd).eq('id', row.id);

      return res.status(200).json({
        success: true,
        message: '✅ ' + priced.label + ' delivered.' + (out.token ? ' Token: ' + out.token : '')
      });
    }

    if (out.state === 'failed') {
      await refundRedemption(row, out.message || 'Provider failed');
      return res.status(502).json({
        success: false,
        error: 'We could not deliver this order. Your coins and wallet money were returned.'
      });
    }

    await supabase
      .from('redemptions')
      .update({ provider_reference: out.reference, provider_status: 'pending' })
      .eq('id', row.id);

    return res.status(200).json({
      success: true,
      message: '⏳ ' + priced.label + ' is processing. The status will update shortly.'
    });
  } catch (error) {
    console.error('redeem error:', error);
    return res.status(500).json({ success: false, error: error.message });
  }
}
