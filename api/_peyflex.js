const cache = {};

function base() {
  return (process.env.PEYFLEX_BASE_URL || 'https://client.peyflex.com.ng').replace(/\/$/, '');
}

function authHeaders() {
  return {
    Authorization: 'Token ' + (process.env.PEYFLEX_API_TOKEN || ''),
    'Content-Type': 'application/json',
    Accept: 'application/json'
  };
}

async function pfFetch(path, options, timeoutMs) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs || 15000);
  try {
    const r = await fetch(base() + path, Object.assign({}, options, { signal: ctrl.signal }));
    const text = await r.text();
    let json = null;
    try { json = JSON.parse(text); } catch (e) {}
    return { ok: r.ok, status: r.status, json };
  } finally {
    clearTimeout(timer);
  }
}

async function cached(key, ttlMs, loader) {
  const hit = cache[key];
  if (hit && Date.now() - hit.at < ttlMs) return hit.value;
  const value = await loader();
  cache[key] = { at: Date.now(), value };
  return value;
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
