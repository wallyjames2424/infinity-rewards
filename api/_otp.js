import { createClient } from '@supabase/supabase-js';
import { verifyTelegram } from './_verify.js';
import { refundRedemption } from './_wallet.js';
import { otpStatus, cancelOtp, otpServices, otpCountries, rawRequest } from './_peyflex.js';

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SECRET_KEY
);

function fail(res, code, error) {
  return res.status(code).json({ success: false, error });
}

async function userFor(tgUser) {
  const { data, error } = await supabase
    .from('user_profiles').select('id').eq('telegram_id', tgUser.id).maybeSingle();
  if (error) throw error;
  return data;
}

// Check the provider and update the order. Returns the (possibly changed) row.
async function settle(row) {
  if (row.status !== 'processing' || !row.provider_reference) return row;

  const st = await otpStatus(row.provider_reference);

  if (st.state === 'received') {
    const details = Object.assign({}, row.details, { otp_code: st.code, full_text: st.text });
    const { data } = await supabase
      .from('redemptions')
      .update({
        status: 'completed',
        provider_status: 'delivered',
        processed_at: new Date().toISOString(),
        details
      })
      .eq('id', row.id)
      .eq('status', 'processing')
      .select()
      .maybeSingle();
    return data || row;
  }

  if (st.state === 'ended') {
    await refundRedemption(row, 'No code received');
    return Object.assign({}, row, { status: 'refunded' });
  }

  if (st.state === 'waiting' && st.remaining <= 0 && st.can_cancel) {
    const c = await cancelOtp(row.provider_reference);
    if (c.ok) {
      await refundRedemption(row, 'Expired with no code');
      return Object.assign({}, row, { status: 'refunded' });
    }
  }

  return row;
}

export async function otpList(req, res) {
  try {
    const tgUser = verifyTelegram(req);
    if (!tgUser || !tgUser.id) return fail(res, 401, 'Unauthorized');

    const user = await userFor(tgUser);
    if (!user) return res.status(200).json({ success: true, numbers: [] });

    const since = new Date(Date.now() - 24 * 3600 * 1000).toISOString();

    const { data: rows, error } = await supabase
      .from('redemptions')
      .select('*')
      .eq('user_id', user.id)
      .eq('details->>kind', 'otp')
      .gte('requested_at', since)
      .order('id', { ascending: false })
      .limit(15);
    if (error) throw error;

    const out = [];
    for (const r of rows || []) {
      let row = r;
      try {
        row = await settle(r);
      } catch (e) {
        console.error('otp settle error:', e);
      }
      const d = row.details || {};
      out.push({
        id: row.id,
        label: d.label || 'Virtual number',
        phone: d.phone_number || '',
        status: row.status,
        code: d.otp_code || '',
        text: d.full_text || '',
        expires_at: d.expires_at || null
      });
    }

    return res.status(200).json({ success: true, numbers: out });
  } catch (error) {
    console.error('otp-list error:', error);
    return fail(res, 500, error.message);
  }
}

export async function otpCancel(req, res) {
  try {
    if (req.method !== 'POST') return fail(res, 405, 'POST only');

    const tgUser = verifyTelegram(req);
    if (!tgUser || !tgUser.id) return fail(res, 401, 'Unauthorized');

    const user = await userFor(tgUser);
    if (!user) return fail(res, 404, 'User not found');

    const id = Number((req.body || {}).id);
    const { data: row, error } = await supabase
      .from('redemptions').select('*').eq('id', id).eq('user_id', user.id).maybeSingle();
    if (error) throw error;
    if (!row) return fail(res, 404, 'Order not found');
    if (row.status !== 'processing' || !row.provider_reference) {
      return fail(res, 400, 'This number can no longer be cancelled');
    }

    const c = await cancelOtp(row.provider_reference);
    if (!c.ok) return fail(res, 400, c.message || 'Could not cancel');

    await refundRedemption(row, 'Cancelled by user');
    return res.status(200).json({ success: true, message: 'Cancelled. Your payment was refunded.' });
  } catch (error) {
    console.error('otp-cancel error:', error);
    return fail(res, 500, error.message);
  }
}

export async function otpCountriesRoute(req, res) {
  const tgUser = verifyTelegram(req);
  if (!tgUser || !tgUser.id) return fail(res, 401, 'Unauthorized');

  const sid = Number((req.query && req.query.service) || 0);
  const services = await otpServices();

  if (!services.find(s => s.id === sid)) return fail(res, 400, 'Unknown service');

  try {
    const countries = await otpCountries(sid);
    return res.status(200).json({ success: true, countries });
  } catch (e) {
    return fail(res, 502, 'Could not load countries');
  }
}

export async function otpServicesRoute(req, res) {
  const tgUser = verifyTelegram(req);
  if (!tgUser || !tgUser.id) return fail(res, 401, 'Unauthorized');

  const services = await otpServices();

  if (!services.length) {
    let why = '';
    try {
      const probe = await rawRequest('/api/otp/services/', 'GET', null);
      why = String(probe.body).indexOf('Just a moment') !== -1
        ? ' (the provider is temporarily blocking requests)'
        : ' (HTTP ' + probe.http_status + ': ' + String(probe.body).replace(/\s+/g, ' ').slice(0, 90) + ')';
    } catch (e) {
      why = ' (' + String(e.message).slice(0, 60) + ')';
    }
    return fail(res, 502, 'Services unavailable' + why);
  }

  return res.status(200).json({
    success: true,
    services: services.map(s => ({ id: s.id, name: s.name }))
  });
}
