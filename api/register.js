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


    // Validation

    if (!id) {
      return res.status(400).json({
        success: false,
        error: 'Telegram ID missing'
      });
    }

    // Check if user already exists

    const {
      data: existingUser,
      error: existingError
    } = await supabase
      .from('user_profiles')
      .select('*')
      .eq('telegram_id', id)
      .single();

    // Existing user found

    if (existingUser) {
      return res.status(200).json({
        success: true,
        user: existingUser
      });
    }

    // Ignore "no rows" error
    if (
      existingError &&
      !existingError.message.includes('0 rows')
    ) {
      return res.status(500).json({
        success: false,
        error: existingError.message
      });
    }

    // Create referral code

    const referralCode =
      'INF' +
      Math.floor(
        10000 +
        Math.random() * 90000
      );

    // Create new user

    const {
      data: newUser,
      error: createError
    } = await supabase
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
      return res.status(500).json({
        success: false,
        error: createError.message
      });
    }

    return res.status(200).json({
      success: true,
      user: newUser
    });

  } catch (error) {

    return res.status(500).json({
      success: false,
      error: error.message
    });

  }

}
