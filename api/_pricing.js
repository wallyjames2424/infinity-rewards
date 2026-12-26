import { num } from './_settings.js';
import {
  airtimeNetworks, dataNetworks, dataPlans,
  cableProviders, cablePlans, electricityPlans, verifyCable, verifyMeter,
  otpServices, otpPrice, esimDestinations, esimPlans
} from './_peyflex.js';

export function kindOf(reward) {
  const t = String(reward.type || '').trim().toLowerCase();
  if (['airtime', 'data', 'cash', 'physical', 'cable', 'electricity', 'otp', 'esim'].includes(t)) return t;
  return 'fixed';
}

function clean(v, max) {
  return String(v == null ? '' : v).trim().slice(0, max || 200);
}

function fail(error) {
  return { ok: false, error };
}

const PHONE = /^0\d{10}$/;

export function esimSellPrice(plan, markupPct) {
  const retail = plan.list_price * (1 + (Number(markupPct) || 0) / 100);
  return Math.max(Math.ceil(Math.round(retail * 100) / 100), Math.ceil(plan.price));
}

// How much of an order is paid with coins and how much from the wallet.
export function splitPayment(priced, rate, balCoins, coinsToUse) {
  const full = priced.coins;

  if (priced.kind === 'cash' || !(priced.naira > 0)) {
    return { coins: full, wallet: 0 };
  }

  let c = Number.isFinite(coinsToUse) ? Math.floor(coinsToUse) : Math.min(balCoins, full);
  c = Math.max(0, Math.min(c, balCoins, full));

  let wallet = c >= full ? 0 : Math.max(0, Math.round((priced.naira - c / rate) * 100) / 100);

  if (c < full && wallet < 0.01) {
    c = full;
    wallet = 0;
  }

  return { coins: c, wallet };
}

export async function priceOrder(reward, input, settings) {
  input = input || {};

  const rate = Math.max(num(settings, 'coins_per_naira', 100), 0.0001);
  const kind = kindOf(reward);
  const phone = clean(input.phone, 20).replace(/\s+/g, '');
  const network = clean(input.network, 60);

  const meta = { kind };
  let details = null;
  let naira = 0;
  let label = reward.name;

  if (kind === 'airtime' || kind === 'data' || kind === 'cable' || kind === 'electricity') {
    if (!PHONE.test(phone)) return fail('Enter a valid 11-digit phone number');
    meta.phone = phone;
  }

  if (kind === 'airtime') {
    const nets = await airtimeNetworks();
    const net = nets.find(n => n.id === network);
    if (!net) return fail('Choose a network');

    const min = num(settings, 'airtime_min_naira', 50);
    const max = num(settings, 'airtime_max_naira', 1000);
    const amount = Math.floor(Number(input.amount));

    if (!Number.isFinite(amount) || amount < min || amount > max) {
      return fail('Enter an amount between ₦' + min + ' and ₦' + max);
    }

    naira = amount;
    meta.network_id = net.id;
    meta.network_name = net.name;
    label = net.name + ' airtime ₦' + amount;
  } else if (kind === 'data') {
    const nets = await dataNetworks();
    const net = nets.find(n => n.id === network);
    if (!net) return fail('Choose a network');

    let plans;
    try {
      plans = await dataPlans(net.id);
    } catch (e) {
      return fail('Data plans are unavailable right now. Try again shortly.');
    }

    const plan = plans.find(p => p.plan_code === clean(input.planCode, 60));
    if (!plan || !(plan.amount > 0)) return fail('That plan is not available');

    naira = plan.amount;
    meta.network_id = net.id;
    meta.network_name = net.name;
    meta.plan_code = plan.plan_code;
    label = net.name + ' ' + plan.label;
  } else if (kind === 'cable') {
    const providers = await cableProviders();
    const prov = providers.find(x => x.id === clean(input.provider, 40));
    if (!prov) return fail('Choose a TV provider');

    const iuc = clean(input.iuc, 30).replace(/\s+/g, '');
    if (!/^\d{6,20}$/.test(iuc)) return fail('Enter a valid smartcard / IUC number');

    let plans;
    try {
      plans = await cablePlans(prov.id);
    } catch (e) {
      return fail('Plans are unavailable right now. Try again shortly.');
    }

    const plan = plans.find(x => x.plan_code === clean(input.planCode, 60));
    if (!plan || !(plan.amount > 0)) return fail('That plan is not available');

    const v = await verifyCable(prov.id, iuc);
    if (!v.ok) return fail('We could not verify that smartcard / IUC number');

    naira = plan.amount;
    meta.provider_id = prov.id;
    meta.provider_name = prov.name;
    meta.plan_code = plan.plan_code;
    meta.iuc = iuc;
    meta.customer_name = v.name;
    label = prov.name + ' ' + plan.label +
      (v.name && v.name.toUpperCase() !== 'UNKNOWN' ? ' for ' + v.name : ' (IUC ' + iuc + ')');
  } else if (kind === 'electricity') {
    const discos = await electricityPlans();
    const disco = discos.find(x => x.id === clean(input.disco, 60));
    if (!disco) return fail('Choose your electricity company');

    const meterType = input.meterType === 'postpaid' ? 'postpaid' : 'prepaid';
    const meter = clean(input.meter, 30).replace(/\s+/g, '');
    if (!/^\d{6,20}$/.test(meter)) return fail('Enter a valid meter number');

    const min = Math.max(disco.min || 0, num(settings, 'electricity_min_naira', 500));
    const max = Math.min(disco.max || Infinity, num(settings, 'electricity_max_naira', 50000));
    const amount = Math.floor(Number(input.amount));

    if (!Number.isFinite(amount) || amount < min || amount > max) {
      return fail('Enter an amount between ₦' + min + ' and ₦' + max);
    }

    const v = await verifyMeter(disco.id, meter, meterType);
    if (!v.ok) return fail('We could not verify that meter number');

    naira = amount;
    meta.disco_id = disco.id;
    meta.disco_name = disco.name;
    meta.meter = meter;
    meta.meter_type = meterType;
    meta.customer_name = v.name;
    label = disco.name + ' ' + meterType + ' ₦' + amount +
      (v.name && v.name.toUpperCase() !== 'UNKNOWN' ? ' for ' + v.name : ' (meter ' + meter + ')');
  } else if (kind === 'otp') {
    const services = await otpServices();
    const sid = Math.floor(Number(input.serviceId));
    const cid = Math.floor(Number(input.countryId));
    const svc = services.find(x => x.id === sid);
    if (!svc) return fail('Choose a service');
    if (!(cid > 0)) return fail('Choose a country');

    const p = await otpPrice(sid, cid);
    if (!p) return fail('That number is not available right now');

    naira = p.price;
    meta.service_id = sid;
    meta.country_id = cid;
    meta.service_name = p.service_name || svc.name;
    meta.country_name = p.country_name;
    label = (p.service_name || svc.name) + ' number (' + p.country_name + ')';
  } else if (kind === 'esim') {
    const country = clean(input.country, 60);
    const dests = await esimDestinations();
    if (!dests.find(d => d.code === country)) return fail('Choose a destination');

    let plans;
    try {
      plans = await esimPlans(country);
    } catch (e) {
      return fail('eSIM plans are unavailable right now. Try again shortly.');
    }

    const plan = plans.find(x => x.plan_id === Math.floor(Number(input.planId)));
    if (!plan) return fail('That plan is not available');

    naira = esimSellPrice(plan, num(settings, 'esim_markup_percent', 0));
    meta.plan_id = plan.plan_id;
    meta.country = country;
    label = (plan.name || country) + ' eSIM ' + plan.data + (plan.validity ? ' • ' + plan.validity : '');
  } else if (kind === 'cash') {
    const min = num(settings, 'cash_min_naira', 500);
    const max = num(settings, 'cash_max_naira', 5000);
    const amount = Math.floor(Number(input.amount));

    if (!Number.isFinite(amount) || amount < min || amount > max) {
      return fail('Enter an amount between ₦' + min + ' and ₦' + max);
    }

    const d = input.details || {};
    const bank = clean(d.bank, 80);
    const acc = clean(d.account_number, 20).replace(/\s+/g, '');
    const accName = clean(d.account_name, 80);

    if (!bank || !/^\d{10}$/.test(acc) || !accName) {
      return fail('Enter your bank name, 10-digit account number and account name');
    }

    details = { bank, account_number: acc, account_name: accName };
    naira = amount;
    label = '₦' + amount + ' cash voucher';
  } else if (kind === 'physical') {
    const d = input.details || {};
    const fullName = clean(d.full_name, 80);
    const dPhone = clean(d.phone, 20).replace(/\s+/g, '');
    const address = clean(d.address, 300);

    if (!fullName || !PHONE.test(dPhone) || address.length < 10) {
      return fail('Enter your full name, phone number and delivery address');
    }

    details = { full_name: fullName, phone: dPhone, address };
    naira = Number(reward.real_value) || 0;
  } else {
    naira = Number(reward.real_value) || 0;
  }

  let coins;

  if ((kind === 'physical' || kind === 'fixed') && !(naira > 0)) {
    coins = Math.ceil(Number(reward.coin_cost) || 0);
  } else {
    coins = Math.ceil(naira * rate);
  }

  if (!(coins > 0)) return fail('This item is not available right now');

  return { ok: true, kind, coins, naira, label, meta, details };
}
