import { createClient } from '@supabase/supabase-js';
import { verifyTelegram } from './_verify.js';
import { requireAdmin } from './_admin.js';
import { getSettings } from './_settings.js';
import { creditCoins } from './_wallet.js';

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SECRET_KEY
);

function fail(res, code, error) {
  return res.status(code).json({ success: false, error });
}

function clean(v, max) {
  return String(v == null ? '' : v).trim().slice(0, max);
}

export function waitLeft(startedAt, waitSeconds, now) {
  const elapsed = Math.floor(((now || Date.now()) - new Date(startedAt).getTime()) / 1000);
  return Math.max(0, Number(waitSeconds) - elapsed);
}

async function userFor(tgUser) {
  const { data, error } = await supabase
    .from('user_profiles').select('id').eq('telegram_id', tgUser.id).maybeSingle();
  if (error) throw error;
  return data;
}

async function claimCount(taskId) {
  const { count } = await supabase
    .from('task_progress')
    .select('id', { count: 'exact', head: true })
    .eq('task_id', taskId)
    .not('claimed_at', 'is', null);
  return count || 0;
}

/* ---------------- users ---------------- */

export async function tasksList(req, res) {
  try {
    const tgUser = verifyTelegram(req);
    if (!tgUser || !tgUser.id) return fail(res, 401, 'Unauthorized');

    const settings = await getSettings();
    if (String(settings.tasks_enabled == null ? 'true' : settings.tasks_enabled).trim() !== 'true') {
      return res.status(200).json({ success: true, tasks: [] });
    }

    const user = await userFor(tgUser);
    if (!user) return res.status(200).json({ success: true, tasks: [] });

    const { data: tasks, error } = await supabase
      .from('sponsored_tasks')
      .select('*')
      .eq('active', true)
      .order('sort_order', { ascending: true })
      .order('id', { ascending: false })
      .limit(30);
    if (error) throw error;

    const ids = (tasks || []).map(t => t.id);
    const progress = {};
    const claimed = {};

    if (ids.length) {
      const { data: mine } = await supabase
        .from('task_progress').select('*').eq('user_id', user.id).in('task_id', ids);
      (mine || []).forEach(p => { progress[p.task_id] = p; });

      const { data: all } = await supabase
        .from('task_progress').select('task_id').in('task_id', ids).not('claimed_at', 'is', null);
      (all || []).forEach(p => { claimed[p.task_id] = (claimed[p.task_id] || 0) + 1; });
    }

    const out = [];
    for (const t of tasks || []) {
      const p = progress[t.id];
      const done = !!(p && p.claimed_at);
      if (t.max_claims && (claimed[t.id] || 0) >= t.max_claims && !done) continue;

      out.push({
        id: t.id,
        title: t.title,
        description: t.description || '',
        reward: t.reward_coins,
        status: done ? 'claimed' : (p ? 'started' : 'new'),
        seconds_left: p && !done ? waitLeft(p.started_at, t.wait_seconds) : t.wait_seconds
      });
    }

    return res.status(200).json({ success: true, tasks: out });
  } catch (error) {
    console.error('tasks-list error:', error.message);
    return fail(res, 500, 'Could not load tasks');
  }
}

export async function tasksStart(req, res) {
  try {
    if (req.method !== 'POST') return fail(res, 405, 'POST only');
    const tgUser = verifyTelegram(req);
    if (!tgUser || !tgUser.id) return fail(res, 401, 'Unauthorized');

    const user = await userFor(tgUser);
    if (!user) return fail(res, 404, 'User not found');

    const id = Number((req.body || {}).id);
    const { data: task, error } = await supabase
      .from('sponsored_tasks').select('*').eq('id', id).eq('active', true).maybeSingle();
    if (error) throw error;
    if (!task) return fail(res, 404, 'This task is no longer available');

    let { data: p } = await supabase
      .from('task_progress').select('*').eq('task_id', id).eq('user_id', user.id).maybeSingle();

    if (p && p.claimed_at) return fail(res, 400, 'You already completed this task');

    if (!p) {
      if (task.max_claims && (await claimCount(id)) >= task.max_claims) {
        return fail(res, 400, 'This task is full');
      }
      const ins = await supabase
        .from('task_progress').insert({ task_id: id, user_id: user.id }).select().maybeSingle();
      if (ins.error && ins.error.code !== '23505') throw ins.error;
      p = ins.data || (await supabase
        .from('task_progress').select('*').eq('task_id', id).eq('user_id', user.id).maybeSingle()).data;
    }

    return res.status(200).json({
      success: true,
      url: task.url,
      seconds_left: waitLeft(p.started_at, task.wait_seconds)
    });
  } catch (error) {
    console.error('tasks-start error:', error.message);
    return fail(res, 500, 'Could not start the task');
  }
}

export async function tasksClaim(req, res) {
  try {
    if (req.method !== 'POST') return fail(res, 405, 'POST only');
    const tgUser = verifyTelegram(req);
    if (!tgUser || !tgUser.id) return fail(res, 401, 'Unauthorized');

    const user = await userFor(tgUser);
    if (!user) return fail(res, 404, 'User not found');

    const id = Number((req.body || {}).id);
    const { data: task } = await supabase
      .from('sponsored_tasks').select('*').eq('id', id).eq('active', true).maybeSingle();
    if (!task) return fail(res, 404, 'This task is no longer available');

    const { data: p } = await supabase
      .from('task_progress').select('*').eq('task_id', id).eq('user_id', user.id).maybeSingle();

    if (!p) return fail(res, 400, 'Open the task first');
    if (p.claimed_at) return fail(res, 400, 'You already claimed this task');

    const left = waitLeft(p.started_at, task.wait_seconds);
    if (left > 0) return fail(res, 400, 'Please wait ' + left + ' more seconds');

    const { data: won, error } = await supabase
      .from('task_progress')
      .update({ claimed_at: new Date().toISOString(), coins: task.reward_coins })
      .eq('id', p.id)
      .is('claimed_at', null)
      .select()
      .maybeSingle();
    if (error) throw error;
    if (!won) return fail(res, 400, 'You already claimed this task');

    try {
      const balance = await creditCoins(user.id, task.reward_coins);
      return res.status(200).json({ success: true, coins: task.reward_coins, balance });
    } catch (e) {
      await supabase.from('task_progress').update({ claimed_at: null, coins: null }).eq('id', p.id);
      throw e;
    }
  } catch (error) {
    console.error('tasks-claim error:', error.message);
    return fail(res, 500, 'Could not claim the reward');
  }
}

/* ---------------- admin ---------------- */

export async function tasksAdminList(req, res) {
  try {
    const admin = requireAdmin(req, res);
    if (!admin) return;

    const { data: tasks, error } = await supabase
      .from('sponsored_tasks').select('*').order('sort_order', { ascending: true }).order('id', { ascending: false });
    if (error) throw error;

    const counts = {};
    const { data: rows } = await supabase
      .from('task_progress').select('task_id, claimed_at');
    (rows || []).forEach(r => {
      counts[r.task_id] = counts[r.task_id] || { started: 0, claimed: 0 };
      counts[r.task_id].started++;
      if (r.claimed_at) counts[r.task_id].claimed++;
    });

    return res.status(200).json({
      success: true,
      tasks: (tasks || []).map(t => Object.assign({}, t, { stats: counts[t.id] || { started: 0, claimed: 0 } }))
    });
  } catch (error) {
    console.error('tasks-admin-list error:', error.message);
    return fail(res, 500, error.message);
  }
}

export async function tasksAdminSave(req, res) {
  try {
    if (req.method !== 'POST') return fail(res, 405, 'POST only');
    const admin = requireAdmin(req, res);
    if (!admin) return;

    const b = req.body || {};
    const title = clean(b.title, 80);
    const url = clean(b.url, 500);
    const reward = Math.floor(Number(b.reward_coins));
    const wait = Math.floor(Number(b.wait_seconds));
    const maxClaims = b.max_claims === '' || b.max_claims == null ? null : Math.floor(Number(b.max_claims));

    if (!title) return fail(res, 400, 'Title is required');
    if (url.indexOf('https://') !== 0) return fail(res, 400, 'The link must start with https://');
    if (!(reward >= 1 && reward <= 1000000)) return fail(res, 400, 'Reward must be between 1 and 1,000,000 coins');
    if (!(wait >= 5 && wait <= 600)) return fail(res, 400, 'Wait must be between 5 and 600 seconds');
    if (maxClaims != null && !(maxClaims >= 1)) return fail(res, 400, 'Max claims must be 1 or more, or empty');

    const row = {
      title,
      description: clean(b.description, 200),
      url,
      reward_coins: reward,
      wait_seconds: wait,
      max_claims: maxClaims,
      sort_order: Math.floor(Number(b.sort_order)) || 0,
      active: b.active === false || b.active === 'false' ? false : true
    };

    const id = Number(b.id);
    const q = id > 0
      ? supabase.from('sponsored_tasks').update(row).eq('id', id)
      : supabase.from('sponsored_tasks').insert(row);

    const { error } = await q;
    if (error) throw error;

    return res.status(200).json({ success: true });
  } catch (error) {
    console.error('tasks-admin-save error:', error.message);
    return fail(res, 500, error.message);
  }
}

export async function tasksAdminDelete(req, res) {
  try {
    if (req.method !== 'POST') return fail(res, 405, 'POST only');
    const admin = requireAdmin(req, res);
    if (!admin) return;

    const id = Number((req.body || {}).id);
    const { error } = await supabase.from('sponsored_tasks').delete().eq('id', id);
    if (error) throw error;

    return res.status(200).json({ success: true });
  } catch (error) {
    console.error('tasks-admin-delete error:', error.message);
    return fail(res, 500, error.message);
  }
}
