import { createClient } from '@supabase/supabase-js';
import { verifyTelegram } from './_verify.js';
import { getSettings, num } from './_settings.js';

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SECRET_KEY
);

export default async function handler(req, res) {
  try {
    const tgUser = verifyTelegram(req);

    if (!tgUser || !tgUser.id) {
      return res.status(401).json({
        success: false,
        error: 'Unauthorized'
      });
    }

    const { data: user, error: userError } = await supabase
      .from('user_profiles')
      .select('id, referral_code')
      .eq('telegram_id', tgUser.id)
      .maybeSingle();

    if (userError) throw userError;

    if (!user) {
      return res.status(404).json({
        success: false,
        error: 'User not found'
      });
    }

    const { data: rows, error: rowsError } = await supabase
      .from('referrals')
      .select('bonus_paid')
      .eq('referrer_id', user.id);

    if (rowsError) throw rowsError;

    const total = (rows || []).length;
    const qualified = (rows || []).filter(r => r.bonus_paid).length;

    const settings = await getSettings();
    const base = settings.referral_link_base || '';
    const link = base
      ? base + (base.includes('?') ? '&' : '?') + 'startapp=' + user.referral_code
      : '';

    return res.status(200).json({
      success: true,
      referral_code: user.referral_code,
      total,
      qualified,
      goal: Math.max(1, num(settings, 'referral_goal', 5)),
      bonus: num(settings, 'referral_bonus', 500),
      xp: num(settings, 'referral_xp', 50),
      link
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      error: error.message
    });
  }
}
