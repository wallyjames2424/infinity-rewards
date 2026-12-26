const cache = {};

function base() {
  return (process.env.PEYFLEX_BASE_URL || 'https://client.peyflex.com.ng').replace(/\/$/, '');
}

function authHeaders() {
  return {
    Authorization: 'Token ' + (process.env.PEYFLEX_API_TOKEN || ''),
    'Content-Type': 'application/json',
    Accept: 'application/json',
    'User-Agent': UA
  };
}

const UA = 'InfinityRewards/1.0 (+https://infinity-rewards-sigma.vercel.app)';

async function pfFetchOnce(path, options, timeoutMs, baseUrl) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs || 15000);
  try {
    const opts = Object.assign({}, options, { signal: ctrl.signal });
    opts.headers = Object.assign({ 'User-Agent': UA, Accept: 'application/json' }, (options && options.headers) || {});
    const r = await fetch((baseUrl || base()) + path, opts);
    const text = await r.text();
    let json = null;
    try { json = JSON.parse(text); } catch (e) {}
    return { ok: r.ok, status: r.status, json };
  } finally {
    clearTimeout(timer);
  }
}

async function pfFetch(path, options, timeoutMs) {
  const r = await pfFetchOnce(path, options, timeoutMs);
  const method = String((options && options.method) || 'GET').toUpperCase();

  // Only repeat safe reads when we got a block page instead of JSON
  if (method === 'GET' && !r.json && (r.status === 403 || r.status === 503 || r.status === 429)) {
    await new Promise(res => setTimeout(res, 800));
    return pfFetchOnce(path, options, timeoutMs);
  }
  return r;
}

async function cached(key, ttlMs, loader) {
  const hit = cache[key];
  if (hit && Date.now() - hit.at < ttlMs) return hit.value;
  try {
    const value = await loader();
    cache[key] = { at: Date.now(), value };
    return value;
  } catch (e) {
    if (hit) return hit.value;
    throw e;
  }
}

export async function airtimeNetworks() {
  try {
    return await cached('airtime', 600000, async () => {
      const r = await pfFetch('/api/airtime/networks/');
      const list = r.json && r.json.networks;
      if (!Array.isArray(list) || !list.length) throw new Error('no networks');
      return list.map(n => ({ id: String(n.id), name: String(n.name || n.id) }));
    });
  } catch (e) {
    return [
      { id: 'mtn', name: 'MTN' },
      { id: 'glo', name: 'GLO' },
      { id: 'airtel', name: 'Airtel' },
      { id: '9mobile', name: '9mobile' }
    ];
  }
}

export async function dataNetworks() {
  try {
    return await cached('datanets', 600000, async () => {
      const r = await pfFetch('/api/data/networks/');
      const list = r.json && r.json.networks;
      if (!Array.isArray(list) || !list.length) throw new Error('no networks');
      return list.map(n => ({ id: String(n.identifier), name: String(n.name || n.identifier) }));
    });
  } catch (e) {
    return [];
  }
}

export async function dataPlans(network) {
  const key = 'plans:' + network;
  return cached(key, 300000, async () => {
    const r = await pfFetch('/api/data/plans/?network=' + encodeURIComponent(network));
    const list = r.json && r.json.plans;
    if (!Array.isArray(list)) throw new Error('Could not load data plans');
    return list.map(p => ({
      plan_code: String(p.plan_code),
      amount: Number(p.amount),
      label: String(p.label || p.plan_code)
    }));
  });
}


export async function cableProviders() {
  try {
    return await cached('cableprov', 600000, async () => {
      const r = await pfFetch('/api/cable/providers/');
      const list = r.json && r.json.providers;
      if (!Array.isArray(list) || !list.length) throw new Error('none');
      return list.map(x => ({ id: String(x.identifier), name: String(x.name || x.identifier) }));
    });
  } catch (e) {
    return [];
  }
}

export async function cablePlans(identifier) {
  return cached('cableplans:' + identifier, 300000, async () => {
    const r = await pfFetch('/api/cable/plans/' + encodeURIComponent(identifier) + '/');
    const list = r.json && r.json.plans;
    if (!Array.isArray(list)) throw new Error('Could not load cable plans');
    return list.map(x => ({
      plan_code: String(x.plan_code),
      amount: Number(x.amount),
      label: String(x.description || x.display || x.plan_code)
    }));
  });
}

export async function electricityPlans() {
  try {
    return await cached('discos', 600000, async () => {
      const r = await pfFetch('/api/electricity/plans/?identifier=electricity');
      const list = r.json && r.json.plans;
      if (!Array.isArray(list) || !list.length) throw new Error('none');
      return list.map(x => ({
        id: String(x.plan_code || x.plan_id),
        name: String(x.plan_name || x.plan_code),
        min: Number(x.min_amount) || 0,
        max: Number(x.max_amount) || 0
      }));
    });
  } catch (e) {
    return [];
  }
}

export async function verifyCable(identifier, iuc) {
  try {
    const r = await pfFetch(
      '/api/cable/verify/',
      { method: 'POST', headers: authHeaders(), body: JSON.stringify({ iuc, identifier }) },
      15000
    );
    const j = r.json || {};
    if (String(j.status).toUpperCase() !== 'SUCCESS') return { ok: false };
    return { ok: true, name: j.customer_name ? String(j.customer_name) : '' };
  } catch (e) {
    return { ok: false };
  }
}

export async function verifyMeter(plan, meter, type) {
  try {
    const q = '?identifier=electricity&meter=' + encodeURIComponent(meter) +
      '&plan=' + encodeURIComponent(plan) + '&type=' + encodeURIComponent(type);
    const r = await pfFetch('/api/electricity/verify/' + q, {}, 15000);
    const j = r.json || {};
    if (String(j.status).toUpperCase() !== 'SUCCESS') return { ok: false };
    return { ok: true, name: j.customer_name ? String(j.customer_name) : '' };
  } catch (e) {
    return { ok: false };
  }
}

export async function deliver(args) {
  let path;
  let body;

  if (args.kind === 'airtime') {
    path = '/api/airtime/topup/';
    body = { network: args.networkId, amount: Number(args.amount), mobile_number: args.phone };
  } else if (args.kind === 'data') {
    path = '/api/data/purchase/';
    body = { network: args.networkId, mobile_number: args.phone, plan_code: args.planCode };
  } else if (args.kind === 'cable') {
    path = '/api/cable/subscribe/';
    body = {
      identifier: args.identifier,
      plan: args.planCode,
      iuc: args.iuc,
      phone: args.phone,
      amount: String(args.amount)
    };
  } else {
    path = '/api/electricity/subscribe/';
    body = {
      identifier: 'electricity',
      meter: args.meter,
      plan: args.plan,
      amount: String(args.amount),
      type: args.meterType,
      phone: args.phone
    };
  }

  try {
    const r = await pfFetch(
      path,
      { method: 'POST', headers: authHeaders(), body: JSON.stringify(body) },
      25000
    );
    const j = r.json || {};
    const status = String(j.status || '').toUpperCase();
    const reference = j.reference ? String(j.reference) : null;

    if (status === 'SUCCESS') return { state: 'delivered', reference, token: j.token ? String(j.token) : null };
    if (status === 'FAILED') return { state: 'failed', reference, message: j.message || 'Failed' };
    if (r.status >= 400 && r.status < 500) {
      return { state: 'failed', reference, message: j.message || j.detail || 'Request rejected' };
    }
    return { state: 'pending', reference };
  } catch (e) {
    // timeout or network problem: we do not know if it went through
    return { state: 'pending', reference: null };
  }
}

export async function checkStatus(reference) {
  const ref = encodeURIComponent(reference);
  const attempts = [
    { path: '/transactions/api/transactions/' + ref + '/requery/', method: 'POST' },
    { path: '/transactions/api/transactions/' + ref + '/', method: 'GET' }
  ];

  for (const a of attempts) {
    try {
      const r = await pfFetch(a.path, { method: a.method, headers: authHeaders() }, 15000);
      const tx = r.json && r.json.transaction;
      if (tx && tx.status) {
        const s = String(tx.status).toUpperCase();
        if (s === 'SUCCESS') return { state: 'delivered' };
        if (s === 'FAILED') return { state: 'failed', message: 'Provider reported failure' };
        return { state: 'pending' };
      }
    } catch (e) {}
  }
  return { state: 'unknown' };
}

// Admin-only raw call, used by the Peyflex tester page. Never exposes the token.
export async function rawRequest(path, method, bodyObj) {
  const options = { method, headers: authHeaders() };
  if (bodyObj) options.body = JSON.stringify(bodyObj);

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 20000);
  try {
    const r = await fetch(base() + path, Object.assign({}, options, { signal: ctrl.signal }));
    const text = await r.text();
    return { http_status: r.status, body: text.slice(0, 8000) };
  } finally {
    clearTimeout(timer);
  }
}

/* ---------------- virtual numbers (OTP) ---------------- */

export async function otpServices() {
  try {
    return await cached('otpservices', 600000, async () => {
      const r = await pfFetch('/api/otp/services/', { headers: authHeaders() });
      const list = r.json && r.json.services;
      if (!Array.isArray(list) || !list.length) throw new Error('none');
      return list.map(x => ({
        id: Number(x.id),
        name: String(x.name),
        price: Number(x.price_ngn) || 0,
        featured: !!x.is_featured
      }));
    });
  } catch (e) {
    return [];
  }
}

export async function otpCountries(serviceId) {
  return cached('otpcountries:' + serviceId, 300000, async () => {
    const r = await pfFetch(
      '/api/otp/countries/?service_id=' + encodeURIComponent(serviceId),
      { headers: authHeaders() }
    );
    const list = r.json && r.json.countries;
    if (!Array.isArray(list)) throw new Error('Could not load countries');
    return list.map(x => ({
      id: Number(x.id),
      name: String(x.name),
      flag: String(x.flag || ''),
      price: Number(x.price_ngn) || 0
    }));
  });
}

export async function otpPrice(serviceId, countryId) {
  try {
    const r = await pfFetch(
      '/api/otp/price/?service_id=' + encodeURIComponent(serviceId) + '&country_id=' + encodeURIComponent(countryId),
      { headers: authHeaders() }
    );
    const j = r.json || {};
    const price = Number(j.price_ngn);
    if (String(j.status).toUpperCase() !== 'SUCCESS' || !(price > 0)) return null;
    return {
      price,
      service_name: String(j.service_name || ''),
      country_name: String(j.country_name || '')
    };
  } catch (e) {
    return null;
  }
}

export async function purchaseOtp(serviceId, countryId) {
  try {
    const r = await pfFetch(
      '/api/otp/purchase/',
      {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({ service_id: Number(serviceId), country_id: Number(countryId) })
      },
      25000
    );
    const j = r.json || {};
    const status = String(j.status || '').toUpperCase();

    if (status === 'SUCCESS' && j.reference) {
      return {
        state: 'waiting',
        reference: String(j.reference),
        phone: String(j.phone_number || ''),
        expires_at: j.expires_at || null
      };
    }
    if (status === 'FAILED' || (r.status >= 400 && r.status < 500)) {
      return { state: 'failed', message: j.message || j.detail || 'Could not get a number' };
    }
    return { state: 'pending' };
  } catch (e) {
    return { state: 'pending' };
  }
}

export async function otpStatus(reference) {
  try {
    const r = await pfFetch('/api/otp/status/' + encodeURIComponent(reference) + '/', { headers: authHeaders() }, 15000);
    const a = r.json && r.json.activation;
    if (!a) return { state: 'unknown' };

    const code = String(a.otp_code || '').trim();
    const st = String(a.status || '').toLowerCase();
    const base = {
      code,
      text: String(a.full_text || ''),
      phone: String(a.phone_number || ''),
      expires_at: a.expires_at || null,
      remaining: Number(a.time_remaining_seconds) || 0,
      can_cancel: !!a.can_cancel
    };

    if (code) return Object.assign({ state: 'received' }, base);
    if (a.refunded === true || ['refunded', 'cancelled', 'canceled', 'expired', 'failed', 'timeout'].includes(st)) {
      return Object.assign({ state: 'ended' }, base);
    }
    return Object.assign({ state: 'waiting' }, base);
  } catch (e) {
    return { state: 'unknown' };
  }
}

export async function cancelOtp(reference) {
  try {
    const r = await pfFetch(
      '/api/otp/cancel/' + encodeURIComponent(reference) + '/',
      { method: 'POST', headers: authHeaders() },
      15000
    );
    const j = r.json || {};
    if (String(j.status).toUpperCase() === 'SUCCESS') return { ok: true };
    return { ok: false, message: j.message || j.detail || 'Could not cancel' };
  } catch (e) {
    return { ok: false, message: 'Could not reach the provider' };
  }
}


/* ---------------- eSIM ---------------- */

const sleep = ms => new Promise(res => setTimeout(res, ms));

// The eSIM service may live at a different address than the other services.
// PEYFLEX_ESIM_BASE (optional) pins it; otherwise the app finds the one that answers.
const ESIM_BASES = [
  'https://client.peyflex.com.ng',
  'https://client.peyflex.com.ng/esim',
  'https://esim.peyflex.com.ng',
  'https://api.peyflex.com.ng'
];
let esimBaseFound = null;

async function esimFetch(path, options, timeoutMs) {
  const configured = (process.env.PEYFLEX_ESIM_BASE || '').trim().replace(/\/$/, '');
  const bases = configured ? [configured] : (esimBaseFound ? [esimBaseFound] : ESIM_BASES);
  let last = null;

  for (const b of bases) {
    try {
      const r = await pfFetchOnce(path, options, timeoutMs, b);
      if (r.json) {
        if (!configured) esimBaseFound = b;
        return r;
      }
      last = r;
    } catch (e) {
      if (e && e.name === 'AbortError') throw e;
    }
  }

  if (esimBaseFound && !configured) esimBaseFound = null; // re-discover next time
  if (last) return last;
  throw new Error('eSIM service not reachable');
}

export async function esimDiagnose() {
  const configured = (process.env.PEYFLEX_ESIM_BASE || '').trim().replace(/\/$/, '');
  const bases = configured ? [configured] : ESIM_BASES;
  const parts = [];

  for (const b of bases) {
    const name = b.replace('https://', '');
    try {
      const r = await pfFetchOnce('/api/esim/account/', { headers: authHeaders() }, 8000, b);
      parts.push(name + ': HTTP ' + r.status + (r.json && r.json.status ? ' ' + r.json.status : ''));
    } catch (e) {
      parts.push(name + ': no answer');
    }
  }
  return parts.join(' • ');
}

// Returns a list (possibly empty), or null when the provider could not be reached.
export async function esimDestinations(search) {
  const q = String(search || '').trim().slice(0, 40);
  try {
    return await cached('esimdest:' + q.toLowerCase(), 300000, async () => {
      const r = await esimFetch(
        '/api/esim/plans/?page=1&page_size=200' + (q ? '&search=' + encodeURIComponent(q) : ''),
        { headers: authHeaders() }
      );
      const list = r.json && (r.json.destinations || r.json.results);
      if (!Array.isArray(list)) throw new Error('bad response');
      return list
        .map(d => ({ code: String(d.country_code || d.code || d.slug || ''), name: String(d.name || d.country_code || '') }))
        .filter(d => d.code);
    });
  } catch (e) {
    return null;
  }
}

export async function esimPlans(country) {
  return cached('esimplans:' + country, 120000, async () => {
    const r = await esimFetch('/api/esim/plans/?country=' + encodeURIComponent(country), { headers: authHeaders() });
    const list = r.json && r.json.plans;
    if (!Array.isArray(list)) throw new Error('Could not load eSIM plans');
    return list
      .map(x => ({
        plan_id: Number(x.plan_id),
        name: String(x.name || ''),
        data: String(x.data || ''),
        validity: String(x.validity_days || x.days || x.validity || x.duration || x.duration_days || x.period || x.validity_period || ''),
        price: Number(x.price),
        list_price: Number(x.list_price || x.price)
      }))
      .filter(x => x.plan_id > 0 && x.price > 0);
  });
}

function mapEsim(o) {
  const st = String((o && o.state) || '').toLowerCase();
  const a = (o && o.activation) || null;
  let state = 'provisioning';
  if (st === 'ready' || st === 'activated' || st === 'expired') state = 'ready';
  else if (st === 'failed' || st === 'refunded') state = 'failed';

  return {
    state,
    esim_id: o && o.esim_id ? String(o.esim_id) : null,
    activation: a
      ? {
          lpa: String(a.lpa || ''),
          smdp_address: String(a.smdp_address || ''),
          activation_code: String(a.activation_code || '')
        }
      : null
  };
}

// Safe to repeat: the same request_id can never charge twice.
export async function orderEsim(planId, requestId) {
  const body = JSON.stringify({ request_id: requestId, plan_id: Number(planId) });
  const waits = [0, 1000, 2000];

  for (let i = 0; i < waits.length; i++) {
    if (waits[i]) await sleep(waits[i]);
    try {
      const r = await esimFetch('/api/esim/order/', { method: 'POST', headers: authHeaders(), body }, 25000);
      const j = r.json || {};
      const code = String(j.error_code || '');

      if (String(j.status).toUpperCase() === 'SUCCESS' && j.order) return mapEsim(j.order);

      if (!r.json && r.status === 404) {
        return { state: 'failed', message: 'eSIM service address not found' };
      }

      if ((r.status === 409 && code === 'ORDER_IN_PROGRESS') || r.status === 429) continue;
      if (r.status >= 500 && code !== 'ORDER_FAILED') continue;

      if (code === 'ORDER_FAILED' || (r.status >= 400 && r.status < 500)) {
        return { state: 'failed', message: j.message || code || 'Order failed' };
      }
    } catch (e) {
      // timeout: try again with the same request_id
    }
  }
  return { state: 'pending' };
}

export async function getEsim(esimId) {
  try {
    const r = await esimFetch('/api/esim/esims/?id=' + encodeURIComponent(esimId), { headers: authHeaders() }, 15000);
    const o = r.json && r.json.esim;
    if (!o) return { state: 'unknown' };
    return mapEsim(o);
  } catch (e) {
    return { state: 'unknown' };
  }
}
