import { createClient } from '@supabase/supabase-js';

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SECRET_KEY
);

export default async function handler(req, res) {

  try {
return res.status(200).json({
  success: true,
  body: req.body
});

    const {
      id,
      username,
      first_name
    } = req.body;

    const {
      data: existingUser
    } = await supabase
      .from('user_profiles')
      .select('*')
      .eq('telegram_id', id)
      .single();

    if (existingUser) {

      return res.status(200).json({
        success: true,
        user: existingUser
      });

    }

    const referralCode =
      'INF' +
      Math.floor(
        10000 +
        Math.random() * 90000
      );

    const {
      data: newUser,
      error
    } = await supabase
      .from('user_profiles')
      .insert([
        {
          telegram_id: id,
          username:
            username || '',
          first_name:
            first_name || '',
          coin_balance: 0,
          xp_balance: 0,
          current_level: 1,
          status: 'active',
          referral_code:
            referralCode
        }
      ])
      .select()
      .single();

    if (error) {

      return res.status(500).json({
        success: false,
        error:
          error.message
      });

    }

    return res.status(200).json({
      success: true,
      user: newUser
    });

  } catch(error) {

    return res.status(500).json({
      success: false,
      error: error.message
    });

  }

}
