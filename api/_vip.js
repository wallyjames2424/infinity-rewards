// VIP status, admin members page and expiry reminders
import { createClient } from '@supabase/supabase-js';
import { verifyTelegram } from './_verify.js';
import { requireAdmin } from './_admin.js';
import { getSettings, num } from './_settings.js';

const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SECRET_KEY);
const FIELDS = 'id,telegram_id,username,first_name,vip_until';

export async function vipStatus(req, res) {
  const tg = verifyTelegram(req);
  if (!tg || !tg.id) return res.status(401).json({ success: false, error: 'Unauthorized' });
  const { data } = await supabase.from('user_profiles').select('vip_until').eq('telegram_id', tg.id).maybeSingle();
  const settings = await getSettings();
  return res.status(200).json({
    success: true,
    vip_until: data && data.vip_until,
    on_sale: ['monthly', 'quarterly', 'annual'].some(p => num(settings, 'vip_price_' + p, 0) > 0)
  });
}

export async function vipAdminList(req, res) {
  if (!requireAdmin(req, res)) return;
  const { data, error } = await supabase.from('user_profiles').select(FIELDS)
    .not('vip_until', 'is', null).order('vip_until', { ascending: false }).limit(500);
  if (error) return res.status(500).json({ success: false, error: error.message });
  return res.status(200).json({ success: true, members: data });
}

// months 1, 3 or 12 adds free time; 0 removes VIP
export async function vipAdminSet(req, res) {
  if (!requireAdmin(req, res)) return;
  if (req.method !== 'POST') return res.status(405).json({ success: false, error: 'POST only' });
  const who = String(req.body.who || '').trim().replace(/^@/, '');
  const months = Number(req.body.months);
  if (!who || ![0, 1, 3, 12].includes(months)) {
    return res.status(400).json({ success: false, error: 'Enter a username or Telegram ID' });
  }

  const query = supabase.from('user_profiles').select(FIELDS);
  const { data: users, error } = await (/^\d+$/.test(who)
    ? query.eq('telegram_id', who)
    : query.ilike('username', who.replace(/[\\%_]/g, '\\$&')));
  if (error) return res.status(500).json({ success: false, error: error.message });
  if (!users || users.length !== 1) return res.status(404).json({ success: false, error: 'User not found' });

  let until = null;
  if (months) {
    const current = users[0].vip_until && new Date(users[0].vip_until);
    until = current && current > new Date() ? current : new Date();
    until.setMonth(until.getMonth() + months);
    until = until.toISOString();
  }
  const { error: saveError } = await supabase.from('user_profiles').update({ vip_until: until }).eq('id', users[0].id);
  if (saveError) return res.status(500).json({ success: false, error: saveError.message });
  return res.status(200).json({ success: true, vip_until: until });
}

// Runs once each morning: reminds members 3 days and 1 day before expiry
export async function sendVipReminders() {
  for (const days of [3, 1]) {
    const day = new Date(Date.now() + days * 864e5).toISOString().split('T')[0];
    const { data, error } = await supabase.from('user_profiles').select('telegram_id')
      .gte('vip_until', day + 'T00:00:00Z').lte('vip_until', day + 'T23:59:59.999Z');
    if (error) throw error;
    for (const u of data || []) {
      await fetch(`https://api.telegram.org/bot${process.env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: u.telegram_id,
          text: `👑 Your VIP ends in ${days} day${days > 1 ? 's' : ''}. To keep all codes, renew from the Hub in Infinity Rewards.`
        })
      }).catch(e => console.error('reminder failed:', e.message));
    }
  }
}
