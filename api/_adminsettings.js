import { createClient } from '@supabase/supabase-js';
import { requireAdmin } from './_admin.js';

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SECRET_KEY
);

export async function adminSettingsDelete(req, res) {
  try {
    if (req.method !== 'POST') {
      return res.status(405).json({ success: false, error: 'POST only' });
    }

    const admin = requireAdmin(req, res);
    if (!admin) return;

    const key = String((req.body || {}).key || '').trim();
    if (!/^[a-z0-9_]{1,80}$/i.test(key)) {
      return res.status(400).json({ success: false, error: 'Invalid key' });
    }

    const { error } = await supabase.from('settings').delete().eq('key', key);
    if (error) throw error;

    return res.status(200).json({ success: true });
  } catch (error) {
    console.error('admin-settings-delete error:', error);
    return res.status(500).json({ success: false, error: error.message });
  }
}
