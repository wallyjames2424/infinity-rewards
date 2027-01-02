import * as hub from './_hub.js';
import * as wallet from './_wallet.js';
import * as orders from './_orders.js';
import * as otp from './_otp.js';
import { offerwallHook } from './_offerwall.js';
import * as esim from './_esim.js';
import * as tasks from './_tasks.js';
import { picksHook } from './_picks.js';
import { dailyPicks } from './_daily.js';
import { vipStatus, vipAdminList, vipAdminSet } from './_vip.js';
import { adminSettingsDelete } from './_adminsettings.js';
import { verifyTelegram } from './_verify.js';
import { dataNetworks, dataPlans, cableProviders, cablePlans } from './_peyflex.js';

export const config = { api: { bodyParser: false } };

async function shopPlans(req, res) {
  const tgUser = verifyTelegram(req);
  if (!tgUser || !tgUser.id) {
    return res.status(401).json({ success: false, error: 'Unauthorized' });
  }

  const network = String((req.query && req.query.network) || '').trim();
  const nets = await dataNetworks();

  if (!nets.find(n => n.id === network)) {
    return res.status(400).json({ success: false, error: 'Unknown network' });
  }

  try {
    const plans = await dataPlans(network);
    return res.status(200).json({ success: true, plans });
  } catch (e) {
    return res.status(502).json({ success: false, error: 'Could not load plans' });
  }
}

async function shopCablePlans(req, res) {
  const tgUser = verifyTelegram(req);
  if (!tgUser || !tgUser.id) {
    return res.status(401).json({ success: false, error: 'Unauthorized' });
  }

  const provider = String((req.query && req.query.provider) || '').trim();
  const list = await cableProviders();

  if (!list.find(p => p.id === provider)) {
    return res.status(400).json({ success: false, error: 'Unknown provider' });
  }

  try {
    const plans = await cablePlans(provider);
    return res.status(200).json({ success: true, plans });
  } catch (e) {
    return res.status(502).json({ success: false, error: 'Could not load plans' });
  }
}

const ROUTES = {
  'hub-feed': hub.hubFeed,
  'hub-ack18': hub.hubAck18,
  'hub-react': hub.hubReact,
  'hub-claim': hub.hubClaim,
  'hub-vip-buy': hub.hubVipBuy,
  'hub-admin-list': hub.adminHubList,
  'hub-admin-post': hub.adminHubPost,
  'hub-admin-result': hub.adminHubResult,
  'admin-orders-list': orders.adminOrdersList,
  'admin-orders-update': orders.adminOrdersUpdate,
  'otp-list': otp.otpList,
  'otp-cancel': otp.otpCancel,
  'otp-countries': otp.otpCountriesRoute,
  'otp-services': otp.otpServicesRoute,
  'shop-plans': shopPlans,
  'shop-cable-plans': shopCablePlans,
  'wallet-deposit': wallet.createDeposit,
  'wallet-history': wallet.walletHistory,
  'fx': wallet.fxInfo,
  'hook-bachs': wallet.bachsWebhook,
  'admin-settings-delete': adminSettingsDelete,
  'esim-destinations': esim.esimDestinationsRoute,
  'esim-plans': esim.esimPlansRoute,
  'esim-list': esim.esimList,
  'tasks-list': tasks.tasksList,
  'tasks-start': tasks.tasksStart,
  'tasks-claim': tasks.tasksClaim,
  'tasks-admin-list': tasks.tasksAdminList,
  'tasks-admin-save': tasks.tasksAdminSave,
  'tasks-admin-delete': tasks.tasksAdminDelete,
  'hook-offerwall': offerwallHook,
  'hook-picks': picksHook,
  'cron-daily': dailyPicks,
  'vip-status': vipStatus,
  'vip-admin-list': vipAdminList,
  'vip-admin-set': vipAdminSet
};

async function readRaw(req) {
  const chunks = [];
  for await (const c of req) chunks.push(typeof c === 'string' ? Buffer.from(c) : c);
  return Buffer.concat(chunks).toString('utf8');
}

export default async function handler(req, res) {
  try {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      let raw = await readRaw(req);

      // if the platform already parsed the body, fall back to it
      if (!raw && req.body && typeof req.body === 'object') raw = JSON.stringify(req.body);

      req.rawBody = raw;
      try {
        req.body = raw ? JSON.parse(raw) : {};
      } catch (e) {
        req.body = {};
      }
    }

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
