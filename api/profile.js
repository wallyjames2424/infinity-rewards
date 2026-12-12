import { createClient } from '@supabase/supabase-js';
import { verifyTelegram } from './_verify.js';
import { getSettings, num } from './_settings.js';

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SECRET_KEY
);

async function safe(fn, fallback) {
  try {
    return await fn();
  } catch (e) {
    console.error('profile extras error:', e);
    return fallback;
  }
}

async function buildExtras(user) {
  const settings = await safe(() => getSettings(), {});
  const today = new Date().toISOString().split('T')[0];

  const startOfDay = new Date();
  startOfDay.setUTCHours(0, 0, 0, 0);

  const taskType =
    String(settings.adsgram_task_reward_type || 'coins').trim() === 'xp'
      ? 'xp'
      : 'coins';

  const unitFor = code => {
    if (code === 'daily_checkin') return 'xp';
    if (code === 'adsgram_task') return taskType;
    return 'coins';
  };

  const byId = {};
  const { data: acts } = await supabase
    .from('activities')
    .select('id, activity_code, activity_name');
  (acts || []).forEach(a => { byId[a.id] = a; });

  const stats = await safe(async () => {
    const { data: logs, error } = await supabase
      .from('activity_logs')
      .select('activity_id, reward_given')
      .eq('user_id', user.id)
      .gte('completed_at', startOfDay.toISOString());

    if (error) throw error;

    let adsToday = 0;
    let coinsToday = 0;
    let xpToday = 0;

    (logs || []).forEach(l => {
      const a = byId[l.activity_id];
      if (!a) return;
      const amount = Number(l.reward_given) || 0;
      if (a.activity_code === 'watch_ad') adsToday++;
      if (unitFor(a.activity_code) === 'xp') xpToday += amount;
      else coinsToday += amount;
    });

    return {
      ads_today: adsToday,
      ad_limit: num(settings, 'daily_ad_limit', 10),
      checked_in_today: user.last_checkin === today,
      coins_today: coinsToday,
      xp_today: xpToday
    };
  }, null);

  const recent = await safe(async () => {
    const { data, error } = await supabase
      .from('activity_logs')
      .select('activity_id, reward_given, completed_at')
      .eq('user_id', user.id)
      .order('completed_at', { ascending: false })
      .limit(5);

    if (error) throw error;

    return (data || []).map(l => {
      const a = byId[l.activity_id] || {};
      return {
        name: a.activity_name || 'Activity',
        amount: Number(l.reward_given) || 0,
        unit: unitFor(a.activity_code),
        at: l.completed_at
      };
    });
  }, []);

  const level = await safe(async () => {
    const { data: levels, error } = await supabase
      .from('levels')
      .select('level_number, level_name, xp_required')
      .order('level_number', { ascending: true });

    if (error) throw error;
    if (!levels || !levels.length) return null;

    // only trust the table if thresholds strictly increase
    const increasing = levels.every(
      (l, i) => i === 0 || Number(l.xp_required) > Number(levels[i - 1].xp_required)
    );
    if (!increasing) return null;

    const xp = user.xp_balance || 0;
    let cur = levels[0];
    levels.forEach(l => {
      if (Number(l.xp_required) <= xp) cur = l;
    });

    const next =
      levels.find(l => Number(l.level_number) > Number(cur.level_number)) || null;

    return {
      number: cur.level_number,
      name: cur.level_name,
      floor_xp: Number(cur.xp_required) || 0,
      next_number: next ? next.level_number : null,
      next_name: next ? next.level_name : null,
      next_xp: next ? Number(next.xp_required) : null
    };
  }, null);

  return { stats, recent, level };
}

export default async function handler(req, res) {
  try {
    const tgUser = verifyTelegram(req);

    if (!tgUser || !tgUser.id) {
      return res.status(401).json({ success: false, error: 'Unauthorized' });
    }

    const { data: user, error } = await supabase
      .from('user_profiles')
      .select('*')
      .eq('telegram_id', tgUser.id)
      .maybeSingle();

    if (error) {
      return res.status(500).json({ success: false, error: error.message });
    }

    if (!user) {
      return res.status(200).json({ success: true, data: [] });
    }

    const extras = await safe(() => buildExtras(user), {});

    return res.status(200).json({ success: true, data: [user], ...extras });
  } catch (error) {
    return res.status(500).json({ success: false, error: error.message });
  }
}
