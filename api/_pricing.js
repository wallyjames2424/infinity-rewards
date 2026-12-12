import { createClient } from '@supabase/supabase-js';
import { num } from './_settings.js';

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SECRET_KEY
);

export function kindOf(reward) {
  const t = String(reward.type || '').trim().toLowerCase();
  if (t === 'airtime' || t === 'data' || t === 'cash' || t === 'physical') return t;
  return 'fixed';
}

export function parseNetworks(settings) {
  return String(settings.networks || 'MTN,Glo,Airtel,9mobile')
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);
}

function clean(v, max) {
  return String(v == null ? '' : v).trim().slice(0, max || 200);
}

function fail(error) {
  return { ok: false, error };
}

const PHONE = /^0\d{10}$/;

export async function priceOrder(reward, input, settings) {
  input = input || {};

  const rate = Math.max(num(settings, 'coins_per_naira', 100), 0.0001);
  const kind = kindOf(reward);
  const phone = clean(input.phone, 20).replace(/\s+/g, '');
  const network = clean(input.network, 30);

  const meta = { kind };
  let details = null;
  let naira = 0;
  let label = reward.name;

  if (kind === 'airtime' || kind === 'data') {
    if (!parseNetworks(settings).includes(network)) return fail('Choose a network');
    if (!PHONE.test(phone)) return fail('Enter a valid 11-digit phone number');
    meta.network = network;
    meta.phone = phone;
  }

  if (kind === 'airtime') {
    const min = num(settings, 'airtime_min_naira', 50);
    const max = num(settings, 'airtime_max_naira', 1000);
    const amount = Math.floor(Number(input.amount));

    if (!Number.isFinite(amount) || amount < min || amount > max) {
      return fail('Enter an amount between ₦' + min + ' and ₦' + max);
    }

    naira = amount;
    label = network + ' airtime ₦' + amount;
  } else if (kind === 'data') {
    const planId = Number(input.planId);
    if (!Number.isFinite(planId) || planId <= 0) return fail('Choose a data plan');

    const { data: plan, error } = await supabase
      .from('data_plans')
      .select('*')
      .eq('id', planId)
      .eq('active', true)
      .maybeSingle();

    if (error) throw error;

    if (!plan || String(plan.network).trim() !== network) {
      return fail('That plan is not available');
    }

    naira = Number(plan.naira_price);
    if (!(naira > 0)) return fail('That plan is not available');

    meta.plan_id = plan.id;
    meta.provider_code = plan.provider_code || null;
    label = network + ' ' + plan.name;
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
    // legacy items that only have a stored coin price
    coins = Math.ceil(Number(reward.coin_cost) || 0);
  } else {
    coins = Math.ceil(naira * rate);
  }

  if (!(coins > 0)) return fail('This item is not available right now');

  return { ok: true, kind, coins, naira, label, meta, details };
}
