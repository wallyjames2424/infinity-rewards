import { createClient } from '@supabase/supabase-js';

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SECRET_KEY
);

export default async function handler(req, res) {

  try {

    const { data, error } =
      await supabase
        .from('redemptions')
.select(`
  *,
  rewards (
    name
  )
`)

        .order('created_at', {
          ascending: false
        });

    if (error) {

      return res.status(500).json({
        success: false,
        error: error.message
      });

    }

    return res.status(200).json({
      success: true,
      redemptions: data
    });

  } catch(error) {

    return res.status(500).json({
      success: false,
      error: error.message
    });

  }

}
