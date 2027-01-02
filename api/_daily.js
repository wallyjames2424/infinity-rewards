// Daily picks bot: market-consensus probabilities -> 4 slips -> Telegram draft
const API = 'https://api.the-odds-api.com/v4';
const { ODDS_API_KEY, ADMIN_BOT_TOKEN: TELEGRAM_BOT_TOKEN, ADMIN_CHAT_ID } = process.env;

// Edit to choose leagues. Order = priority.
const LEAGUES = ['soccer_epl', 'soccer_uefa_champs_league', 'soccer_spain_la_liga',
  'soccer_italy_serie_a', 'soccer_germany_bundesliga', 'soccer_france_ligue_one',
  'basketball_nba', 'basketball_euroleague'];
const MAX_SPORTS = 8, HOURS = 36;

async function getJSON(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Odds API ${res.status}: ${await res.text()}`);
  return res.json();
}

const median = a => { const s = [...a].sort((x, y) => x - y), m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

// Best single candidate per match, using margin-free averages across bookmakers
function bestPick(ev) {
  const lines = {};
  for (const book of ev.bookmakers || []) for (const mk of book.markets) {
    if (!['h2h', 'totals'].includes(mk.key)) continue;
    const overround = mk.outcomes.reduce((s, o) => s + 1 / o.price, 0);
    for (const o of mk.outcomes) {
      const label = mk.key === 'h2h'
        ? (o.name === 'Draw' ? 'Draw' : `${o.name} to win`)
        : `${o.name} ${o.point} total`;
      const l = (lines[label] ||= { probs: [], prices: [] });
      l.probs.push(1 / o.price / overround);
      l.prices.push(o.price);
    }
  }
  return Object.entries(lines)
    .filter(([, l]) => l.probs.length >= 3)
    .map(([label, l]) => ({ id: ev.id, label, match: `${ev.home_team} v ${ev.away_team}`,
      league: ev.sport_title, start: ev.commence_time,
      prob: l.probs.reduce((a, b) => a + b) / l.probs.length, odds: median(l.prices) }))
    .filter(p => p.prob >= 0.55 && p.odds >= 1.15 && p.odds <= 1.9)
    .sort((a, b) => b.prob * b.odds - a.prob * a.odds || b.prob - a.prob)[0];
}

function buildSlip(pool, target, maxLegs, used = new Set()) {
  const legs = []; let odds = 1;
  const free = pool.filter(p => !used.has(p.id));
  while (odds < target && legs.length < maxLegs && free.length) {
    // finish with the smallest odds that reaches the target, to avoid overshooting
    const finisher = free.filter(p => odds * p.odds >= target).sort((a, b) => a.odds - b.odds)[0];
    const p = finisher || free[0];
    free.splice(free.indexOf(p), 1);
    legs.push(p); odds *= p.odds;
  }
  return { legs, odds, chance: legs.reduce((c, p) => c * p.prob, 1), short: target !== Infinity && odds < target };
}

function format(name, s) {
  if (!s.legs.length) return `${name}: not enough good games today`;
  const legs = s.legs.map((p, i) => `${i + 1}. ${p.match}\n   ${p.label} @ ${p.odds.toFixed(2)} (${p.league}, ${
    new Date(p.start).toLocaleString('en-GB', { timeZone: 'Africa/Lagos', weekday: 'short', hour: '2-digit', minute: '2-digit' })})`);
  return `${name}: total ~${s.odds.toFixed(2)}, est. chance ${(s.chance * 100).toFixed(s.chance < 0.01 ? 2 : 0)}%${
    s.short ? ' (below target, few games)' : ''}\n${legs.join('\n')}`;
}

async function send(text) {
  const res = await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: ADMIN_CHAT_ID, text })
  });
  if (!res.ok) throw new Error(`Telegram ${res.status}: ${await res.text()}`);
}

async function run() {
  const active = (await getJSON(`${API}/sports/?apiKey=${ODDS_API_KEY}`)).filter(s => s.active).map(s => s.key);
  const tennis = active.filter(k => k.startsWith('tennis_')).slice(0, 2);
  const sports = [...tennis, ...LEAGUES.filter(k => active.includes(k))].slice(0, MAX_SPORTS);

  const now = Date.now(), pool = [];
  for (const key of sports) {
    const markets = key.startsWith('tennis_') ? 'h2h' : 'h2h,totals'; // saves credits
    try {
      const events = await getJSON(`${API}/sports/${key}/odds/?apiKey=${ODDS_API_KEY}&regions=eu&markets=${markets}&oddsFormat=decimal`);
      for (const ev of events) {
        const t = Date.parse(ev.commence_time);
        if (t < now + 3600e3 || t > now + HOURS * 3600e3) continue;
        const p = bestPick(ev); if (p) pool.push(p);
      }
    } catch (e) { console.error(key, e.message); }
  }
  pool.sort((a, b) => b.prob * b.odds - a.prob * a.odds || b.prob - a.prob);

  const a = buildSlip(pool, 2, 4);
  const b = buildSlip(pool, 2, 4, new Set(a.legs.map(p => p.id)));
  const ten = buildSlip(pool, 10, 10);
  const max = buildSlip(pool, Infinity, 20);

  await send(`Today's drafts (${pool.length} games qualified). Check odds and team news before booking.`);
  for (const [name, slip] of [['2 ODDS A', a], ['2 ODDS B', b], ['10 ODDS', ten], ['MAX ODDS', max]])
    await send(format(name, slip));
}

import { sendVipReminders } from './_vip.js';

// Called by the Vercel timer each morning
export async function dailyPicks(req, res) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.authorization !== `Bearer ${secret}`) {
    return res.status(401).json({ success: false });
  }
  await sendVipReminders().catch(e => console.error('vip reminders:', e.message));
  await run();
  return res.status(200).json({ success: true });
}
