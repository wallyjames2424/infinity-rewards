import { createClient } from '@supabase/supabase-js';
import { verifyTelegram } from './_verify.js';

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SECRET_KEY
);

export default async function handler(req, res) {
  try {
    if (req.method !== 'POST') {
      return res.status(405).json({ success: false, error: 'POST only' });
    }

    const tgUser = verifyTelegram(req);

    if (!tgUser || !tgUser.id) {
      return res.status(401).json({ success: false, error: 'Unauthorized' });
    }

    const { id, username, first_name } = tgUser;

    const { data: existingUser, error: existingError } = await supabase
      .from('user_profiles')
      .select('*')
      .eq('telegram_id', id)
      .maybeSingle();

    if (existingError) {
      return res.status(500).json({ success: false, error: existingError.message });
    }

    if (existingUser) {
      if (tgUser.start_param) {
        console.log('register: existing user, referral ignored, start_param=' + tgUser.start_param);
      }
      return res.status(200).json({ success: true, user: existingUser });
    }

    const referralCode = 'INF' + Math.floor(10000 + Math.random() * 90000);

    const { data: newUser, error: createError } = await supabase
      .from('user_profiles')
      .insert([
        {
          telegram_id: id,
          username: username || '',
          first_name: first_name || '',
          coin_balance: 0,
          xp_balance: 0,
          current_level: 1,
          streak: 0,
          status: 'active',
          referral_code: referralCode
        }
      ])
      .select()
      .single();

    if (createError) {
      return res.status(500).json({ success: false, error: createError.message });
    }

    const refCode = String(tgUser.start_param || '').trim();
    console.log('register: new user, start_param=' + (refCode || 'none'));

    if (refCode) {
      try {
        const { data: referrer, error: referrerError } = await supabase
          .from('user_profiles')
          .select('id')
          .eq('referral_code', refCode)
          .maybeSingle();

        if (referrerError) console.error('referral lookup error:', referrerError);

        if (!referrer) {
          console.error('referral code not found: ' + refCode);
        } else if (referrer.id === newUser.id) {
          console.error('referral ignored: self referral');
        } else {
          const { error: refInsertError } = await supabase
            .from('referrals')
            .insert([
              {
                referrer_id: referrer.id,
                referred_user_id: newUser.id,
                bonus_paid: false
              }
            ]);

          if (refInsertError) {
            console.error('referral insert error:', refInsertError);
          } else {
            console.log('referral created: referrer ' + referrer.id + ' -> user ' + newUser.id);
          }
        }
      } catch (e) {
        console.error('referral error:', e);
      }
    }

    return res.status(200).json({ success: true, user: newUser });
  } catch (error) {
    return res.status(500).json({ success: false, error: error.message });
  }
}
