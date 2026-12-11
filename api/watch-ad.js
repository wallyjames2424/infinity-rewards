import { createClient } from '@supabase/supabase-js';
import { verifyTelegram } from './_verify.js';
import { getSettings, num } from './_settings.js';

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SECRET_KEY
);

async function processReferral(user, watchActivity, settings) {
  const { data: ref, error: refError } = await supabase
    .from('referrals')
    .select('*')
    .eq('referred_user_id', user.id)
    .eq('bonus_paid', false)
    .maybeSingle();

  if (refError) throw refError;
  if (!ref) return;

  const needed = num(settings, 'referral_activation_ads', 10);

  const { data: ads, error: adsError } = await supabase
    .from('activity_logs')
    .select('id')
    .eq('user_id', user.id)
    .eq('activity_id', watchActivity.id);

  if (adsError) throw adsError;
  if ((ads || []).length < needed) return;

  // Claim: only one request can flip bonus_paid from false to true
  const { data: claimed, error: claimError } = await supabase
    .from('referrals')
    .update({ bonus_paid: true })
    .eq('id', ref.id)
    .eq('bonus_paid', false)
    .select()
    .maybeSingle();

  if (claimError) throw claimError;
  if (!claimed) return;

  const bonusCoins = num(settings, 'referral_bonus', 500);
  const bonusXp = num(settings, 'referral_xp', 50);

  const { data: referrer, error: referrerError } = await supabase
    .from('user_profiles')
    .select('*')
    .eq('id', ref.referrer_id)
    .maybeSingle();

  if (referrerError) throw referrerError;
  if (!referrer) return;

  const { error: payError } = await supabase
    .from('user_profiles')
    .update({
      coin_balance: (referrer.coin_balance || 0) + bonusCoins,
      xp_balance: (referrer.xp_balance || 0) + bonusXp
    })
    .eq('id', referrer.id);

  if (payError) {
    await supabase
      .from('referrals')
      .update({ bonus_paid: false })
      .eq('id', ref.id);
    throw payError;
  }

  const { data: refActivity } = await supabase
    .from('activities')
    .select('id')
    .eq('activity_code', 'referral')
    .maybeSingle();

  if (refActivity) {
    await supabase.from('activity_logs').insert({
      user_id: referrer.id,
      activity_id: refActivity.id,
      reward_given: bonusCoins,
      completed_at: new Date().toISOString()
    });
  }
}

export default async function handler(req, res) {
  try {
    if (req.method !== 'POST') {
      return res.status(405).json({
        success: false,
        error: 'POST only'
      });
    }

    const tgUser = verifyTelegram(req);

    if (!tgUser || !tgUser.id) {
      return res.status(401).json({
        success: false,
        error: 'Unauthorized'
      });
    }

    const { data: user, error: userError } = await supabase
      .from('user_profiles')
      .select('*')
      .eq('telegram_id', tgUser.id)
      .maybeSingle();

    if (userError) throw userError;

    if (!user) {
      return res.status(404).json({
        success: false,
        error: 'User not found'
      });
    }

    const { data: activity, error: activityError } = await supabase
      .from('activities')
      .select('*')
      .eq('activity_code', 'watch_ad')
      .single();

    if (activityError) throw activityError;

    const settings = await getSettings();
    const reward = num(settings, 'ad_reward_coins', activity.reward_amount);
    const dailyLimit = num(settings, 'daily_ad_limit', 10);

    const startOfDay = new Date();
    startOfDay.setUTCHours(0, 0, 0, 0);

    const { data: todayLogs, error: countError } = await supabase
      .from('activity_logs')
      .select('id')
      .eq('user_id', user.id)
      .eq('activity_id', activity.id)
      .gte('completed_at', startOfDay.toISOString());

    if (countError) throw countError;

    if ((todayLogs || []).length >= dailyLimit) {
      return res.status(400).json({
        success: false,
        error: 'Daily ad limit reached'
      });
    }

    const newBalance = (user.coin_balance || 0) + reward;

    const { error: updateError } = await supabase
      .from('user_profiles')
      .update({ coin_balance: newBalance })
      .eq('id', user.id);

    if (updateError) throw updateError;

    const { error: logError } = await supabase
      .from('activity_logs')
      .insert({
        user_id: user.id,
        activity_id: activity.id,
        reward_given: reward,
        completed_at: new Date().toISOString()
      });

    if (logError) throw logError;

    try {
      await processReferral(user, activity, settings);
    } catch (e) {
      console.error('referral error:', e);
    }

    return res.status(200).json({
      success: true,
      reward,
      newBalance
    });
  } catch (error) {
    console.error('watch-ad error:', error);

    return res.status(500).json({
      success: false,
      error: error.message
    });
  }
}
