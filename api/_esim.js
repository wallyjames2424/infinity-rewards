import { createClient } from '@supabase/supabase-js';
import { verifyTelegram } from './_verify.js';
import { getSettings, num } from './_settings.js';
import { refundRedemption } from './_wallet.js';
import { esimSellPrice } from './_pricing.js';
import { esimDestinations, esimPlans, orderEsim, getEsim, rawRequest } from './_peyflex.js';

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SECRET_KEY
);

function fail(res, code, error) {
  return res.status(code).json({ success: false, error });
}

async function reason(path) {
  const parts = [];
  const checks = [['plans', path], ['account', '/api/esim/account/']];

  for (const c of checks) {
    try {
      const probe = await rawRequest(c[1], 'GET', null);
      const body = String(probe.body);
      let status = '';
      try { status = String(JSON.parse(body).status || ''); } catch (err) {}
      const blocked = body.indexOf('Just a moment') !== -1;
      parts.push(c[0] + ': ' + (blocked ? 'blocked' : 'HTTP ' + probe.http_status + (status ? ' ' + status : '')));
    } catch (err) {
      parts.push(c[0] + ': ' + String(err.message).slice(0, 30));
    }
  }
  return ' (' + parts.join(' • ') + ')';
}

export async function esimDestinationsRoute(req, res) {
  const tgUser = verifyTelegram(req);
  if (!tgUser || !tgUser.id) return fail(res, 401, 'Unauthorized');

  const search = String((req.query && req.query.search) || '').trim().slice(0, 40);
  const list = await esimDestinations(search);

  if (list === null) {
    // an empty search is optional, so do not show an error for it
    if (!search) return res.status(200).json({ success: true, destinations: [], needs_search: true });
    return fail(res, 502, 'Destinations unavailable' + await reason('/api/esim/plans/?search=' + encodeURIComponent(search)));
  }

  return res.status(200).json({ success: true, destinations: list, needs_search: !search && !list.length });
}

export async function esimPlansRoute(req, res) {
  const tgUser = verifyTelegram(req);
  if (!tgUser || !tgUser.id) return fail(res, 401, 'Unauthorized');

  const country = String((req.query && req.query.country) || '').trim();
  if (!/^[a-z0-9_-]{2,60}$/i.test(country)) return fail(res, 400, 'Unknown destination');

  try {
    const settings = await getSettings();
    const markup = num(settings, 'esim_markup_percent', 0);
    const plans = await esimPlans(country);

    return res.status(200).json({
      success: true,
      plans: plans.map(p => ({
        plan_id: p.plan_id,
        label: (p.data || p.name) + (p.validity ? ' • ' + p.validity : '') + ' — ₦' + esimSellPrice(p, markup).toLocaleString('en-US')
      }))
    });
  } catch (e) {
    return fail(res, 502, 'Could not load plans' + await reason('/api/esim/plans/?country=' + encodeURIComponent(country)));
  }
}

async function settle(row) {
  if (row.status !== 'processing') return row;
  if (Date.now() - new Date(row.requested_at).getTime() < 8000) return row;

  const d = row.details || {};
  let st;

  if (d.esim_id) {
    st = await getEsim(d.esim_id);
  } else if (d.request_id && d.plan_id) {
    // never got an answer: repeat the same order, it cannot charge twice
    st = await orderEsim(d.plan_id, d.request_id);
  } else {
    return row;
  }

  if (st.state === 'ready') {
    const details = Object.assign({}, d, { esim_id: st.esim_id || d.esim_id, activation: st.activation });
    const { data } = await supabase
      .from('redemptions')
      .update({
        status: 'completed',
        provider_status: 'delivered',
        provider_reference: details.esim_id || null,
        processed_at: new Date().toISOString(),
        details
      })
      .eq('id', row.id)
      .eq('status', 'processing')
      .select()
      .maybeSingle();
    return data || row;
  }

  if (st.state === 'failed') {
    await refundRedemption(row, st.message || 'Provider failed');
    return Object.assign({}, row, { status: 'refunded' });
  }

  if (st.state === 'provisioning' && st.esim_id && !d.esim_id) {
    const details = Object.assign({}, d, { esim_id: st.esim_id });
    await supabase.from('redemptions').update({ details, provider_reference: st.esim_id }).eq('id', row.id);
    return Object.assign({}, row, { details });
  }

  return row;
}

export async function esimList(req, res) {
  try {
    const tgUser = verifyTelegram(req);
    if (!tgUser || !tgUser.id) return fail(res, 401, 'Unauthorized');

    const { data: user, error: userError } = await supabase
      .from('user_profiles').select('id').eq('telegram_id', tgUser.id).maybeSingle();
    if (userError) throw userError;
    if (!user) return res.status(200).json({ success: true, esims: [] });

    const since = new Date(Date.now() - 60 * 24 * 3600 * 1000).toISOString();

    const { data: rows, error } = await supabase
      .from('redemptions')
      .select('*')
      .eq('user_id', user.id)
      .eq('details->>kind', 'esim')
      .gte('requested_at', since)
      .order('id', { ascending: false })
      .limit(10);
    if (error) throw error;

    const out = [];
    for (const r of rows || []) {
      let row = r;
      try {
        row = await settle(r);
      } catch (e) {
        console.error('esim settle error');
      }
      const d = row.details || {};
      const a = row.status === 'completed' ? d.activation || {} : {};
      out.push({
        id: row.id,
        label: d.label || 'eSIM',
        status: row.status,
        lpa: a.lpa || '',
        smdp: a.smdp_address || '',
        code: a.activation_code || ''
      });
    }

    return res.status(200).json({ success: true, esims: out });
  } catch (error) {
    console.error('esim-list error:', error.message);
    return fail(res, 500, 'Could not load your eSIMs');
  }
}
