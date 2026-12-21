import * as hub from './_hub.js';

const ROUTES = {
  'hub-feed': hub.hubFeed,
  'hub-ack18': hub.hubAck18,
  'hub-react': hub.hubReact,
  'hub-claim': hub.hubClaim,
  'hub-admin-list': hub.adminHubList,
  'hub-admin-post': hub.adminHubPost,
  'hub-admin-result': hub.adminHubResult
};

export default async function handler(req, res) {
  try {
    const route = String((req.query && req.query.route) || '').trim();
    const fn = ROUTES[route];

    if (!fn) {
      return res.status(404).json({ success: false, error: 'Unknown route' });
    }

    return await fn(req, res);
  } catch (error) {
    console.error('router error:', error);
    return res.status(500).json({ success: false, error: error.message });
  }
}
