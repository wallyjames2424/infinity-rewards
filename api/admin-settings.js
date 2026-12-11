import { createClient } from '@supabase/supabase-js';
import { requireAdmin } from './_admin.js';

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SECRET_KEY
);

export default async function handler(req, res) {
  try {
    const admin = requireAdmin(req, res);
    if (!admin) return;

    if (req.method === 'GET') {
      const { data, error } = await supabase
        .from('settings')
        .select('*')
        .order('key', { ascending: true });

      if (error) throw error;

      return res.status(200).json({ success: true, settings: data });
    }

    if (req.method === 'POST') {
      const key = String((req.body || {}).key || '').trim();
      const rawValue = (req.body || {}).value;

      if (!key) {
        return res.status(400).json({
          success: false,
          error: 'key required'
        });
      }

      if (rawValue === undefined || rawValue === null) {
        return res.status(400).json({
          success: false,
          error: 'value required'
        });
      }

      const value = String(rawValue).trim();

      const { data: existing, error: findError } = await supabase
        .from('settings')
        .select('id')
        .eq('key', key)
        .maybeSingle();

      if (findError) throw findError;

      if (existing) {
        const { error } = await supabase
          .from('settings')
          .update({ value })
          .eq('id', existing.id);

        if (error) throw error;
      } else {
        const { error } = await supabase
          .from('settings')
          .insert({ key, value });

        if (error) throw error;
      }

      return res.status(200).json({ success: true });
    }

    return res.status(405).json({
      success: false,
      error: 'GET or POST only'
    });
  } catch (error) {
    console.error('admin-settings error:', error);
    return res.status(500).json({
      success: false,
      error: error.message
    });
  }
}
