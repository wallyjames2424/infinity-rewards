import crypto from 'crypto';
import { createClient } from '@supabase/supabase-js';
import { verifyTelegram } from './_verify.js';
import { getSettings, num } from './_settings.js';

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SECRET_KEY
);

export function r2(n) {
  return Math.round(Number(n) * 100) / 100;
}

function fail(res, code, error) {
  return res.status(code).json({ success: false, error });
}

export async function creditCoins(userId, amount) {
  for (let i = 0; i < 3; i++) {
    const { data: u, error } = await supabase
      .from('user_profiles').select('coin_balance').eq('id', userId).maybeSingle();
    if (error) throw error;
    const bal = (u && u.coin_balance) || 0;
    const { data: upd, error: e2 } = await supabase
      .from('user_profiles').update({ coin_balance: bal + amount })
      .eq('id', userId).eq('coin_balance', bal).select().maybeSingle();
    if (e2) throw e2;
    if (upd) return upd.coin_balance;
  }
  throw new Error('Could not update coins, please try again');
}

export async function debitCoins(userId, amount) {
  for (let i = 0; i < 3; i++) {
    const { data: u, error } = await supabase
      .from('user_profiles').select('coin_balance').eq('id', userId).maybeSingle();
    if (error) throw error;
    const bal = (u && u.coin_balance) || 0;
    if (bal < amount) throw new Error('INSUFFICIENT_COINS');
    const { data: upd, error: e2 } = await supabase
      .from('user_profiles').update({ coin_balance: bal - amount })
      .eq('id', userId).eq('coin_balance', bal).select().maybeSingle();
    if (e2) throw e2;
    if (upd) return upd.coin_balance;
  }
  throw new Error('Balance changed, please try again');
}

export async function walletAdjust(userId, delta, kind, ref, note) {
  for (let i = 0; i < 3; i++) {
    const { data: u, error } = await supabase
      .from('user_profiles').select('wallet_balance').eq('id', userId).maybeSingle();
    if (error) throw error;
    const bal = Number((u && u.wallet_balance) || 0);
    const next = r2(bal + delta);
    if (next < 0) throw new Error('INSUFFICIENT_WALLET');

    const { data: upd, error: e2 } = await supabase
      .from('user_profiles').update({ wallet_balance: next })
      .eq('id', userId).eq('wallet_balance', bal).select().maybeSingle();
    if (e2) throw e2;

    if (upd) {
      const { error: le } = await supabase.from('wallet_ledger').insert({
        user_id: userId, kind, amount: delta, balance_after: next,
        ref: ref || null, note: note || null
      });
      if (le) console.error('ledger error:', le);
      return next;
    }
  }
  throw new Error('Wallet busy, please try again');
}

export async function refundRedemption(row, reason) {
  const { data: claimed, error } = await supabase
    .from('redemptions')
    .update({
      status: 'refunded',
      provider_status: 'failed',
      failure_reason: String(reason || '').slice(0, 200)
    })
    .eq('id', row.id)
    .in('status', ['pending', 'processing'])
    .select()
    .maybeSingle();

  if (error) throw error;
  if (!claimed) return false;

  try {
    if (Number(row.coins_spent) > 0) await creditCoins(row.user_id, Number(row.coins_spent));
    if (Number(row.wallet_paid) > 0) {
      await walletAdjust(
        row.user_id,
        Number(row.wallet_paid),
        'refund',
        'red_' + row.id,
        'Refund: ' + ((row.details && row.details.label) || 'order')
      );
    }
  } catch (e) {
    console.error('REFUND FAILED, fix manually for redemption ' + row.id + ':', e);
    throw e;
  }
  return true;
}

export function verifyBachsSignature(raw, timestamp, signature, secret) {
  if (!raw || !timestamp || !signature || !secret) return false;

  const ts = Number(timestamp);
  if (!Number.isFinite(ts) || Math.abs(Date.now() / 1000 - ts) > 600) return false;

  const expected = crypto
    .createHmac('sha256', secret)
    .update(String(timestamp) + '.' + raw)
    .digest('hex');

  const a = Buffer.from(expected, 'hex');
  let b;
  try {
    b = Buffer.from(String(signature).trim().toLowerCase(), 'hex');
  } catch (e) {
    return false;
  }
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export async function createDeposit(req, res) {
  try {
    if (req.method !== 'POST') return fail(res, 405, 'POST only');

    const tgUser = verifyTelegram(req);
    if (!tgUser || !tgUser.id) return fail(res, 401, 'Unauthorized');

    const key = process.env.BACHS_API_KEY;
    if (!key) return fail(res, 500, 'Payments are not set up yet');

    const settings = await getSettings();
    const min = num(settings, 'deposit_min_naira', 500);
    const max = num(settings, 'deposit_max_naira', 50000);
    const pct = num(settings, 'deposit_fee_percent', 2);

    const amount = Math.floor(Number((req.body || {}).amount));
    if (!Number.isFinite(amount) || amount < min || amount > max) {
      return fail(res, 400, 'Enter an amount between ₦' + min + ' and ₦' + max);
    }

    const fee = r2((amount * pct) / 100);
    const total = r2(amount + fee);

    const { data: user, error: userError } = await supabase
      .from('user_profiles').select('id').eq('telegram_id', tgUser.id).maybeSingle();
    if (userError) throw userError;
    if (!user) return fail(res, 404, 'User not found');

    const ref = 'dep_' + crypto.randomBytes(8).toString('hex');

    const { data: row, error: insertError } = await supabase
      .from('wallet_deposits')
      .insert({ user_id: user.id, reference: ref, amount, fee, total, status: 'pending' })
      .select()
      .maybeSingle();
    if (insertError) throw insertError;

    const methods = String(settings.deposit_methods || 'NGN_BANK_TRANSFER,NGN_OPAY')
      .split(',').map(s => s.trim()).filter(Boolean);

    const appUrl = String(settings.app_url || settings.referral_link_base || '').trim().split('?')[0];

    const body = {
      pricing: { currency: 'NGN', amount: total.toFixed(2) },
      payment_method_types: methods,
      reference: ref,
      metadata: { user_id: String(user.id), deposit_id: String(row.id), deposit_ref: ref },
      expires_in_minutes: 60
    };
    if (appUrl.indexOf('https://') === 0) {
      body.success_url = appUrl;
      body.cancel_url = appUrl;
    }

    const baseUrl = (process.env.BACHS_BASE_URL || 'https://sandbox-api.bachs.io').replace(/\/$/, '');

    const r = await fetch(baseUrl + '/v1/checkout-sessions', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + key,
        'Content-Type': 'application/json',
        'Idempotency-Key': ref
      },
      body: JSON.stringify(body)
    });

    const j = await r.json().catch(() => ({}));

    if (!r.ok || !j.checkout_url) {
      await supabase.from('wallet_deposits').update({ status: 'failed' }).eq('id', row.id);
      console.error('bachs create error:', r.status, j);
      return fail(res, 502, j.detail || 'Could not start the payment. Try again.');
    }

    await supabase
      .from('wallet_deposits')
      .update({ checkout_id: j.checkout_id || null, checkout_url: j.checkout_url })
      .eq('id', row.id);

    return res.status(200).json({
      success: true,
      checkout_url: j.checkout_url,
      amount,
      fee,
      total
    });
  } catch (error) {
    console.error('wallet-deposit error:', error);
    return fail(res, 500, error.message);
  }
}

export async function bachsWebhook(req, res) {
  try {
    if (req.method !== 'POST') return fail(res, 405, 'POST only');

    const secret = process.env.BACHS_WEBHOOK_SECRET;
    const raw = req.rawBody || '';

    const ok = verifyBachsSignature(
      raw,
      req.headers['x-bachs-timestamp'],
      req.headers['x-bachs-signature'],
      secret
    );

    if (!ok) {
      console.error('bachs webhook: bad signature');
      return fail(res, 401, 'Invalid signature');
    }

    let payload = {};
    try { payload = JSON.parse(raw); } catch (e) {}

    const type = String(payload.type || payload.event || payload.event_type || '');
    const isSuccess = type
      ? type.indexOf('collection.succeeded') !== -1
      : raw.indexOf('collection.succeeded') !== -1;

    if (!isSuccess) return res.status(200).json({ received: true, ignored: true });

    const m = raw.match(/dep_[a-f0-9]{16}/);
    if (!m) {
      console.error('bachs webhook: no deposit reference found');
      return res.status(200).json({ received: true, ignored: true });
    }

    const { data: deposit, error } = await supabase
      .from('wallet_deposits').select('*').eq('reference', m[0]).maybeSingle();
    if (error) throw error;
    if (!deposit) return res.status(200).json({ received: true, ignored: true });

    const { data: claimed, error: claimError } = await supabase
      .from('wallet_deposits')
      .update({ status: 'paid', paid_at: new Date().toISOString() })
      .eq('id', deposit.id)
      .eq('status', 'pending')
      .select()
      .maybeSingle();
    if (claimError) throw claimError;

    if (!claimed) return res.status(200).json({ received: true, duplicate: true });

    try {
      await walletAdjust(deposit.user_id, Number(deposit.amount), 'deposit', deposit.reference, 'Deposit');
    } catch (e) {
      await supabase.from('wallet_deposits').update({ status: 'pending', paid_at: null }).eq('id', deposit.id);
      throw e;
    }

    return res.status(200).json({ received: true, credited: true });
  } catch (error) {
    console.error('bachs webhook error:', error);
    return fail(res, 500, error.message);
  }
}


/* ---------------- history and currency display ---------------- */

export async function walletHistory(req, res) {
  try {
    const tgUser = verifyTelegram(req);
    if (!tgUser || !tgUser.id) return fail(res, 401, 'Unauthorized');

    const { data: user, error: userError } = await supabase
      .from('user_profiles').select('id').eq('telegram_id', tgUser.id).maybeSingle();
    if (userError) throw userError;
    if (!user) return res.status(200).json({ success: true, items: [] });

    const { data: rows, error } = await supabase
      .from('wallet_ledger')
      .select('id, kind, amount, balance_after, note, created_at')
      .eq('user_id', user.id)
      .order('id', { ascending: false })
      .limit(30);
    if (error) throw error;

    const since = new Date(Date.now() - 2 * 3600 * 1000).toISOString();
    const { data: pending } = await supabase
      .from('wallet_deposits')
      .select('id, amount, created_at')
      .eq('user_id', user.id)
      .eq('status', 'pending')
      .gte('created_at', since)
      .order('id', { ascending: false })
      .limit(3);

    const items = (pending || []).map(d => ({
      id: 'p' + d.id,
      kind: 'deposit',
      amount: Number(d.amount),
      note: 'Deposit',
      created_at: d.created_at,
      pending: true
    })).concat((rows || []).map(r => ({
      id: r.id,
      kind: r.kind,
      amount: Number(r.amount),
      balance_after: Number(r.balance_after),
      note: r.note || '',
      created_at: r.created_at,
      pending: false
    })));

    return res.status(200).json({ success: true, items });
  } catch (error) {
    console.error('wallet-history error:', error);
    return fail(res, 500, error.message);
  }
}

const FX_CURRENCIES = ['NGN', 'USD', 'GBP', 'EUR', 'GHS', 'KES', 'ZAR', 'CAD', 'AUD', 'INR', 'AED', 'XOF'];

const COUNTRY_CCY = {
  NG: 'NGN', GH: 'GHS', KE: 'KES', ZA: 'ZAR', US: 'USD', GB: 'GBP', CA: 'CAD', AU: 'AUD',
  IN: 'INR', AE: 'AED', SN: 'XOF', CI: 'XOF', BJ: 'XOF', TG: 'XOF', ML: 'XOF', BF: 'XOF', NE: 'XOF',
  DE: 'EUR', FR: 'EUR', ES: 'EUR', IT: 'EUR', NL: 'EUR', IE: 'EUR', PT: 'EUR', BE: 'EUR',
  AT: 'EUR', FI: 'EUR', GR: 'EUR'
};

let fxCache = null;

async function getRates() {
  if (fxCache && Date.now() - fxCache.at < 6 * 3600 * 1000) return fxCache.rates;

  try {
    const r = await fetch('https://open.er-api.com/v6/latest/NGN');
    const j = await r.json();
    if (j && j.result === 'success' && j.rates) {
      const rates = {};
      FX_CURRENCIES.forEach(c => {
        if (Number(j.rates[c]) > 0) rates[c] = Number(j.rates[c]);
      });
      fxCache = { at: Date.now(), rates };
      return rates;
    }
  } catch (e) {}

  return fxCache ? fxCache.rates : {};
}

export async function fxInfo(req, res) {
  const tgUser = verifyTelegram(req);
  if (!tgUser || !tgUser.id) return fail(res, 401, 'Unauthorized');

  const country = String(req.headers['x-vercel-ip-country'] || '').toUpperCase();
  const rates = await getRates();
  const wanted = COUNTRY_CCY[country] || 'NGN';

  return res.status(200).json({
    success: true,
    country,
    default_currency: rates[wanted] ? wanted : 'NGN',
    rates
  });
}
