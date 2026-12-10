import { createClient } from '@supabase/supabase-js';
import { verifyTelegram } from './_verify.js';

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

    const { data, error } = await supabase
      .from('user_profiles')
      .select('*')
      .eq('telegram_id', tgUser.id)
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
