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

  } catch(error) {

    return res.status(500).json({
      success: false,
      error: error.message
    });

  }

}
