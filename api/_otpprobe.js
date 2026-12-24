import { requireAdmin } from './_admin.js';
import { rawRequest } from './_peyflex.js';

export async function adminOtpProbe(req, res) {
  try {
    if (req.method !== 'POST') {
      return res.status(405).json({ success: false, error: 'POST only' });
    }

    const admin = requireAdmin(req, res);
    if (!admin) return;

    const b = req.body || {};
    const action = String(b.action || '');
    const sid = Math.floor(Number(b.service_id));
    const cid = Math.floor(Number(b.country_id));
    const ref = String(b.reference || '').trim();
    const refOk = /^[A-Za-z0-9_-]{3,80}$/.test(ref);

    let path;
    let method = 'GET';
    let body = null;

    if (action === 'services') {
      path = '/api/otp/services/';
    } else if (action === 'countries') {
      if (!(sid > 0)) return res.status(400).json({ success: false, error: 'Enter a service id' });
      path = '/api/otp/countries/?service_id=' + sid;
    } else if (action === 'price') {
      if (!(sid > 0) || !(cid > 0)) return res.status(400).json({ success: false, error: 'Enter service and country ids' });
      path = '/api/otp/price/?service_id=' + sid + '&country_id=' + cid;
    } else if (action === 'purchase') {
      if (!(sid > 0) || !(cid > 0)) return res.status(400).json({ success: false, error: 'Enter service and country ids' });
      path = '/api/otp/purchase/';
      method = 'POST';
      body = { service_id: sid, country_id: cid };
    } else if (action === 'status') {
      if (!refOk) return res.status(400).json({ success: false, error: 'Enter the reference' });
      path = '/api/otp/status/' + ref + '/';
    } else if (action === 'cancel') {
      if (!refOk) return res.status(400).json({ success: false, error: 'Enter the reference' });
      path = '/api/otp/cancel/' + ref + '/';
      method = 'POST';
    } else if (action === 'history') {
      path = '/api/otp/history/?page=1&page_size=10';
    } else {
      return res.status(400).json({ success: false, error: 'Unknown action' });
    }

    const out = await rawRequest(path, method, body);
    return res.status(200).json({ success: true, request: method + ' ' + path, ...out });
  } catch (error) {
    console.error('otp probe error:', error);
    return res.status(500).json({ success: false, error: error.message });
  }
}
