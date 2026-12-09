import { createClient } from '@supabase/supabase-js';

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SECRET_KEY
);

export default async function handler(req, res) {
  try {
    const { data, error } = await supabase
      .from('rewards')
      .select('*')
      .eq('active', true);

    if (error) {
      throw error;
    }

    return res.status(200).json({
      success: true,
      rewards: data
    });

  } catch (error) {

    return res.status(500).json({
      success: false,
      error: error.message
    });

  }
}
