import { createClient } from '@supabase/supabase-js';
import { verifyTelegram } from './_verify.js';
import { requireAdmin } from './_admin.js';
import { getSettings, num } from './_settings.js';
import { walletAdjust } from './_wallet.js';

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SECRET_KEY
);

const REACTIONS = ['following', 'cut', 'won'];
const DEFAULT_DISCLAIMER =
  '18+ only. Booking codes are shared for entertainment and discussion. ' +
  'No outcome is guaranteed. Play responsibly.';

function clean(v, max) {
  return String(v == null ? '' : v).trim().slice(0, max);
}

function today() {
  return new Date().toISOString().split('T')[0];
}

function fail(res, code, error) {
  return res.status(code).json({ success: false, error });
}

async function getUser(tgUser) {
  const { data, error } = await supabase
    .from('user_profiles')
    .select('*')
    .eq('telegram_id', tgUser.id)
    .maybeSingle();
  if (error) throw error;
  return data;
}

const PLANS = { monthly: 1, quarterly: 3, annual: 12 };
const isVip = u => !!u.vip_until && new Date(u.vip_until) > new Date();
const isAdmin = u => (process.env.ADMIN_TELEGRAM_IDS || '').split(',').map(s => s.trim()).includes(String(u.telegram_id));

// Active codes first (the free ones on top), settled codes after. Locked codes never leave the server.
async function visiblePosts(user, settings) {
  const { data, error } = await supabase
    .from('hub_posts').select('*').neq('status', 'archived')
    .order('created_at', { ascending: false }).limit(12);
  if (error) throw error;
  const all = data || [];
  const free = Math.max(0, Math.floor(num(settings, 'hub_free_codes', 2)));
  const vip = isVip(user) || isAdmin(user);
  return [...all.filter(p => p.status === 'active'), ...all.filter(p => p.status !== 'active')]
    .map((p, i) => (vip || p.status !== 'active' || i < free) ? p
      : { ...p, code: null, details: null, odds: null, locked: true });
}

async function weekStats() {
  const since = new Date(Date.now() - 6 * 864e5).toISOString().split('T')[0];
  const { data, error } = await supabase
    .from('hub_posts').select('status').neq('status', 'archived').gte('match_date', since);
  if (error) throw error;
  const rows = data || [];
  return {
    total: rows.length,
    won: rows.filter(r => r.status === 'won').length,
    lost: rows.filter(r => r.status === 'lost').length
  };
}

export async function hubVipBuy(req, res) {
  try {
    if (req.method !== 'POST') return fail(res, 405, 'POST only');
    const tgUser = verifyTelegram(req);
    if (!tgUser || !tgUser.id) return fail(res, 401, 'Unauthorized');

    const plan = String((req.body || {}).plan || '');
    if (!PLANS[plan]) return fail(res, 400, 'Unknown plan');
    const settings = await getSettings();
    const price = num(settings, 'vip_price_' + plan, 0);
    if (price <= 0) return fail(res, 400, 'This plan is not available');
    if (price !== Number(req.body.price)) return fail(res, 400, 'Price changed, please reopen the Hub');

    const user = await getUser(tgUser);
    if (!user) return fail(res, 404, 'User not found');
    if (!user.adult_confirmed) return fail(res, 403, 'Please confirm you are 18+');
    if (user.vip_until === undefined) return fail(res, 500, 'VIP is not set up yet');

    const until = new Date(isVip(user) ? user.vip_until : Date.now());
    until.setMonth(until.getMonth() + PLANS[plan]);

    try {
      await walletAdjust(user.id, -price, 'vip', null, 'VIP ' + plan);
    } catch (e) {
      if (e.message === 'INSUFFICIENT_WALLET') return fail(res, 400, 'Not enough money in your wallet. Add money first.');
      throw e;
    }

    // only update if VIP date is unchanged, so a double tap cannot charge twice
    let q = supabase.from('user_profiles').update({ vip_until: until.toISOString() }).eq('id', user.id);
    q = user.vip_until ? q.eq('vip_until', user.vip_until) : q.is('vip_until', null);
    const { data, error } = await q.select().maybeSingle();
    if (error || !data) {
      await walletAdjust(user.id, price, 'vip_refund', null, 'VIP not activated');
      return fail(res, 409, 'Could not activate VIP, you were refunded');
    }
    return res.status(200).json({ success: true, vip_until: data.vip_until });
  } catch (error) {
    console.error('hub-vip-buy error:', error);
    return fail(res, 500, error.message);
  }
}

async function withCounts(posts, userId) {
  const ids = posts.map(p => p.id);
  const counts = {};
  const mine = {};

  ids.forEach(id => {
    counts[id] = { following: 0, cut: 0, won: 0 };
  });

  if (ids.length) {
    const { data, error } = await supabase
      .from('hub_reactions')
      .select('post_id, user_id, reaction')
      .in('post_id', ids);

    if (error) throw error;

    (data || []).forEach(r => {
      if (counts[r.post_id] && counts[r.post_id][r.reaction] !== undefined) {
        counts[r.post_id][r.reaction]++;
      }
      if (userId && Number(r.user_id) === Number(userId)) {
        mine[r.post_id] = r.reaction;
      }
    });
  }

  return posts.map(p => ({
    id: p.id,
    bookmaker: p.bookmaker,
    code: p.code,
    odds: p.odds,
    details: p.details,
    match_date: p.match_date,
    status: p.status,
    locked: !!p.locked,
    created_at: p.created_at,
    counts: counts[p.id],
    my_reaction: mine[p.id] || null
  }));
}

async function creditCoins(userId, amount) {
  for (let i = 0; i < 3; i++) {
    const { data: u, error } = await supabase
      .from('user_profiles')
      .select('coin_balance')
      .eq('id', userId)
      .maybeSingle();

    if (error) throw error;

    const bal = (u && u.coin_balance) || 0;

    const { data: upd, error: updError } = await supabase
      .from('user_profiles')
      .update({ coin_balance: bal + amount })
      .eq('id', userId)
      .eq('coin_balance', bal)
      .select()
      .maybeSingle();

    if (updError) throw updError;
    if (upd) return upd.coin_balance;
  }
  throw new Error('Could not add coins, please try again');
}

/* ---------------- user routes ---------------- */

export async function hubFeed(req, res) {
  try {
    const tgUser = verifyTelegram(req);
    if (!tgUser || !tgUser.id) return fail(res, 401, 'Unauthorized');

    const settings = await getSettings();
    const enabled = String(settings.hub_enabled || 'true').trim() === 'true';
    const sportsEnabled = String(settings.hub_sports_enabled || 'false').trim() === 'true';
    const bonus = Math.max(0, Math.floor(num(settings, 'hub_daily_bonus_coins', 20)));

    const user = await getUser(tgUser);
    if (!user) return fail(res, 404, 'User not found');

    if (!enabled) return res.status(200).json({ success: true, enabled: false });

    const { data: claim, error: claimError } = await supabase
      .from('hub_claims')
      .select('id')
      .eq('user_id', user.id)
      .eq('claim_date', today())
      .maybeSingle();

    if (claimError) throw claimError;

    const out = {
      success: true,
      enabled: true,
      sports_enabled: sportsEnabled,
      bonus,
      claimed_today: !!claim,
      balance: user.coin_balance || 0,
      adult_confirmed: !!user.adult_confirmed,
      disclaimer: settings.hub_disclaimer || DEFAULT_DISCLAIMER,
      posts: []
    };

    // codes are never sent until the user has confirmed 18+
    if (sportsEnabled && user.adult_confirmed) {
      out.posts = await withCounts(await visiblePosts(user, settings), user.id);
      out.week = await weekStats();
      out.admin = isAdmin(user);
      out.vip_until = isVip(user) ? user.vip_until : null;
      out.plans = Object.keys(PLANS)
        .map(id => ({ id, price: num(settings, 'vip_price_' + id, 0) }))
        .filter(p => p.price > 0);
    }

    return res.status(200).json(out);
  } catch (error) {
    console.error('hub-feed error:', error);
    return fail(res, 500, error.message);
  }
}

export async function hubAck18(req, res) {
  try {
    if (req.method !== 'POST') return fail(res, 405, 'POST only');

    const tgUser = verifyTelegram(req);
    if (!tgUser || !tgUser.id) return fail(res, 401, 'Unauthorized');

    const user = await getUser(tgUser);
    if (!user) return fail(res, 404, 'User not found');

    const { error } = await supabase
      .from('user_profiles')
      .update({ adult_confirmed: true })
      .eq('id', user.id);

    if (error) throw error;

    return res.status(200).json({ success: true });
  } catch (error) {
    console.error('hub-ack18 error:', error);
    return fail(res, 500, error.message);
  }
}

export async function hubReact(req, res) {
  try {
    if (req.method !== 'POST') return fail(res, 405, 'POST only');

    const tgUser = verifyTelegram(req);
    if (!tgUser || !tgUser.id) return fail(res, 401, 'Unauthorized');

    const body = req.body || {};
    const postId = Number(body.postId);
    const reaction = String(body.reaction || '');

    if (!Number.isFinite(postId) || !REACTIONS.includes(reaction)) {
      return fail(res, 400, 'Invalid reaction');
    }

    const user = await getUser(tgUser);
    if (!user) return fail(res, 404, 'User not found');
    if (!user.adult_confirmed) return fail(res, 403, 'Please confirm you are 18+');

    const { data: post, error: postError } = await supabase
      .from('hub_posts')
      .select('*')
      .eq('id', postId)
      .maybeSingle();

    if (postError) throw postError;
    if (!post) return fail(res, 404, 'Post not found');
    if (post.status === 'archived') return fail(res, 400, 'Reactions are closed for this post');

    const allowed = (await visiblePosts(user, await getSettings())).find(p => p.id === post.id);
    if (!allowed || allowed.locked) return fail(res, 403, 'This code is for VIP members');

    const { data: existing, error: existingError } = await supabase
      .from('hub_reactions')
      .select('id, reaction')
      .eq('post_id', postId)
      .eq('user_id', user.id)
      .maybeSingle();

    if (existingError) throw existingError;

    if (existing && existing.reaction === reaction) {
      const { error } = await supabase.from('hub_reactions').delete().eq('id', existing.id);
      if (error) throw error;
    } else if (existing) {
      const { error } = await supabase
        .from('hub_reactions')
        .update({ reaction })
        .eq('id', existing.id);
      if (error) throw error;
    } else {
      const { error } = await supabase
        .from('hub_reactions')
        .insert({ post_id: postId, user_id: user.id, reaction });
      if (error) throw error;
    }

    const [updated] = await withCounts([post], user.id);
    return res.status(200).json({ success: true, post: updated });
  } catch (error) {
    console.error('hub-react error:', error);
    return fail(res, 500, error.message);
  }
}

export async function hubClaim(req, res) {
  try {
    if (req.method !== 'POST') return fail(res, 405, 'POST only');

    const tgUser = verifyTelegram(req);
    if (!tgUser || !tgUser.id) return fail(res, 401, 'Unauthorized');

    const settings = await getSettings();

    if (String(settings.hub_enabled || 'true').trim() !== 'true') {
      return fail(res, 400, 'The Daily Hub is switched off');
    }

    const amount = Math.max(0, Math.floor(num(settings, 'hub_daily_bonus_coins', 20)));
    if (amount <= 0) return fail(res, 400, 'No daily bonus right now');

    const user = await getUser(tgUser);
    if (!user) return fail(res, 404, 'User not found');

    const { data: claimRow, error: claimError } = await supabase
      .from('hub_claims')
      .insert({ user_id: user.id, claim_date: today(), coins: amount })
      .select()
      .maybeSingle();

    if (claimError) {
      if (claimError.code === '23505') {
        return fail(res, 400, 'You already claimed today. Come back tomorrow!');
      }
      throw claimError;
    }

    try {
      const newBalance = await creditCoins(user.id, amount);
      return res.status(200).json({ success: true, coins: amount, balance: newBalance });
    } catch (creditError) {
      if (claimRow) {
        await supabase.from('hub_claims').delete().eq('id', claimRow.id);
      }
      throw creditError;
    }
  } catch (error) {
    console.error('hub-claim error:', error);
    return fail(res, 500, error.message);
  }
}

/* ---------------- admin routes ---------------- */

export async function adminHubList(req, res) {
  try {
    const admin = requireAdmin(req, res);
    if (!admin) return;

    const { data: posts, error } = await supabase
      .from('hub_posts')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(30);

    if (error) throw error;

    return res.status(200).json({ success: true, posts: await withCounts(posts || [], null) });
  } catch (error) {
    console.error('hub-admin-list error:', error);
    return fail(res, 500, error.message);
  }
}

export async function adminHubPost(req, res) {
  try {
    if (req.method !== 'POST') return fail(res, 405, 'POST only');

    const admin = requireAdmin(req, res);
    if (!admin) return;

    const b = req.body || {};
    const code = clean(b.code, 60);
    if (!code) return fail(res, 400, 'Code is required');

    const date = /^\d{4}-\d{2}-\d{2}$/.test(String(b.match_date || ''))
      ? b.match_date
      : today();

    const { data, error } = await supabase
      .from('hub_posts')
      .insert({
        bookmaker: clean(b.bookmaker, 40),
        code,
        odds: clean(b.odds, 20),
        details: clean(b.details, 200),
        match_date: date,
        status: 'active'
      })
      .select()
      .maybeSingle();

    if (error) throw error;

    return res.status(200).json({ success: true, post: data });
  } catch (error) {
    console.error('hub-admin-post error:', error);
    return fail(res, 500, error.message);
  }
}

export async function adminHubResult(req, res) {
  try {
    if (req.method !== 'POST') return fail(res, 405, 'POST only');

    const admin = requireAdmin(req, res);
    if (!admin) return;

    const b = req.body || {};
    const postId = Number(b.postId);
    const status = String(b.status || '');

    if (!Number.isFinite(postId) || !['active', 'won', 'lost', 'archived'].includes(status)) {
      return fail(res, 400, 'Invalid request');
    }

    const { error } = await supabase
      .from('hub_posts')
      .update({ status })
      .eq('id', postId);

    if (error) throw error;

    return res.status(200).json({ success: true });
  } catch (error) {
    console.error('hub-admin-result error:', error);
    return fail(res, 500, error.message);
  }
}
