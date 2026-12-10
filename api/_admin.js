import { verifyTelegram } from './_verify.js';

export function requireAdmin(req, res) {
  const tgUser = verifyTelegram(req);

  if (!tgUser || !tgUser.id) {
    res.status(401).json({ success: false, error: 'Unauthorized' });
    return null;
  }

  const admins = (process.env.ADMIN_TELEGRAM_IDS || '')
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);

  if (!admins.includes(String(tgUser.id))) {
    res.status(403).json({ success: false, error: 'Forbidden' });
    return null;
  }

  return tgUser;
}
