import { createClient } from '@supabase/supabase-js';

export default async function handler(req, res) {
  return res.status(200).json({
    success: true,
    url: process.env.SUPABASE_URL,
    secretPrefix: process.env.SUPABASE_SECRET_KEY
      ? process.env.SUPABASE_SECRET_KEY.substring(0, 20)
      : null
  });
}
