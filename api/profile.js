import { createClient } from '@supabase/supabase-js';

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SECRET_KEY
);

export default async function handler(req, res) {
  try {
    const telegramId = req.query.telegram_id;

    if (!telegramId) {
      return res.status(400).json({
        success: false,
        error: 'telegram_id missing'
      });
    }

    const { data, error } = await supabase
      .from('user_profiles')
      .select('*')
      .eq('telegram_id', telegramId)
      .maybeSingle();

    if (error) {
      return res.status(500).json({
        success: false,
        error: error.message
      });
    }

    return res.status(200).json({
      success: true,
      data: data ? [data] : []
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      error: error.message
    });
  }
}
