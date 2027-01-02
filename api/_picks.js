// Admin bot webhook: you send booking codes on Telegram, they appear in the app
import { createClient } from '@supabase/supabase-js';

const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SECRET_KEY);
const BOOKS = { sportybet: 'SportyBet', bet9ja: 'Bet9ja', msport: 'MSport', 'football.com': 'Football.com', footballdotcom: 'Football.com', football: 'Football.com' };
const HELP = 'Send one code per line:\nbookmaker code odds note\nExample:\nsportybet ABC123 2.15 2 odds A';

async function reply(chatId, text) {
  await fetch(`https://api.telegram.org/bot${process.env.ADMIN_BOT_TOKEN}/sendMessage`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: chatId, text })
  });
}

export async function picksHook(req, res) {
  const secret = process.env.PICKS_WEBHOOK_SECRET;
  if (!secret || req.headers['x-telegram-bot-api-secret-token'] !== secret) {
    return res.status(401).json({ success: false });
  }

  const msg = req.body && req.body.message;
  if (!msg || !msg.text || String(msg.chat.id) !== String(process.env.ADMIN_CHAT_ID)) {
    return res.status(200).json({ success: true }); // ignore everyone else
  }

  const results = [];
  for (const line of msg.text.split('\n').map(l => l.trim()).filter(Boolean)) {
    const [book, code, odds, ...note] = line.split(/\s+/);
    const bookmaker = BOOKS[book.toLowerCase()];
    if (!bookmaker || !code || !/^\d+(\.\d+)?$/.test(odds || '')) {
      results.push(`Not posted: ${line}`);
      continue;
    }
    const { error } = await supabase.from('hub_posts').insert({
      bookmaker, code: code.slice(0, 60), odds: odds.slice(0, 20),
      details: note.join(' ').slice(0, 200),
      match_date: new Date().toISOString().split('T')[0], status: 'active'
    });
    results.push(error ? `Failed: ${line} (${error.message})` : `Posted: ${bookmaker} ${code}`);
  }

  if (results.some(r => !r.startsWith('Posted'))) results.push('', HELP);
  await reply(msg.chat.id, results.join('\n'));
  return res.status(200).json({ success: true });
}
