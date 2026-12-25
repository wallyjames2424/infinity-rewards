import crypto from 'crypto';
import { createClient } from '@supabase/supabase-js';
import { getSettings, num } from './_settings.js';
import { creditCoins } from './_wallet.js';

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SECRET_KEY
);

// HMAC-SHA256 of "user:tx:amount" (the exact strings received) using the secret
export function verifyOfferwallSignature(user, tx, amount, sig, secret) {
  if (!secret || !sig) return false;

  const expected = crypto
    .createHmac('sha256', secret)
    .update(user + ':' + tx + ':' + amount)
    .digest('hex');

  const a = Buffer.from(expected, 'hex');
  let b;
  try {
    b = Buffer.from(String(sig).trim().toLowerCase(), 'hex');
  } catch (e) {
    return false;
  }
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

async function debitUpTo(userId, n) {
  for (let i = 0; i < 3; i++) {
    const { data: u, error } = await supabase
      .from('user_profiles').select('coin_balance').eq('id', userId).maybeSingle();
    if (error) throw error;
    const bal = (u && u.coin_balance) || 0;
    const next = Math.max(0, bal - n);
    const { data: upd, error: e2 } = await supabase
      .from('user_profiles').update({ coin_balance: next })
      .eq('id', userId).eq('coin_balance', bal).select().maybeSingle();
    if (e2) throw e2;
    if (upd) return;
  }
  throw new Error('Balance busy, retry');
}

export async function offerwallHook(req, res) {
  try {
    const q = req.query || {};
    const user = String(q.user || '');
    const tx = String(q.tx || '');
    const amountRaw = String(q.amount || '');
    const sig = String(q.sig || '');
    const status = String(q.status || 'credited').toLowerCase() === 'reversed' ? 'reversed' : 'credited';

    if (!verifyOfferwallSignature(user, tx, amountRaw, sig, process.env.OFFERWALL_SECRET)) {
      console.error('offerwall: bad signature');
      return res.status(403).send('invalid signature');
    }

    // test postbacks are never credited
    if (String(q.test || '0') === '1') return res.status(200).send('ok');

    const userId = Math.floor(Number(user));
    const amount = Math.floor(Number(amountRaw));

    if (!(userId > 0) || !tx || tx.length > 120 || !Number.isFinite(amount) || amount === 0) {
      console.error('offerwall: bad values', { user, tx, amountRaw });
      return res.status(200).send('ok');
    }

    const settings = await getSettings();
    const maxCoins = num(settings, 'offerwall_max_coins', 20000000);

    const { data: exists } = await supabase
      .from('user_profiles').select('id').eq('id', userId).maybeSingle();

    let eventStatus = status;
    if (!exists) eventStatus = 'no_user';
    else if (Math.abs(amount) > maxCoins) eventStatus = 'held';

    const { data: event, error: insertError } = await supabase
      .from('offerwall_events')
      .insert({
        event_key: tx + ':' + status,
        tx,
        user_id: userId,
        coins: amount,
        status: eventStatus,
        offer: String(q.offer || '').slice(0, 200),
        payout_usd: Number(q.payout) || null
      })
      .select()
      .maybeSingle();

    if (insertError) {
      if (insertError.code === '23505') return res.status(200).send('ok'); // already handled
      throw insertError;
    }

    if (eventStatus !== 'credited' && eventStatus !== 'reversed') {
      console.error('offerwall: not applied (' + eventStatus + ') tx ' + tx);
      return res.status(200).send('ok');
    }

    try {
      if (eventStatus === 'reversed') await debitUpTo(userId, Math.abs(amount));
      else if (amount > 0) await creditCoins(userId, amount);
    } catch (e) {
      if (event) await supabase.from('offerwall_events').delete().eq('id', event.id);
      throw e;
    }

    return res.status(200).send('ok');
  } catch (error) {
    console.error('offerwall hook error:', error);
    return res.status(500).send('error');
  }
}
