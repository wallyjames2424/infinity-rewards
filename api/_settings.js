import { createClient } from '@supabase/supabase-js';

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SECRET_KEY
);

export async function getSettings() {
  const { data, error } = await supabase
    .from('settings')
    .select('key,value');

  if (error) throw error;

  const map = {};
  (data || []).forEach(row => {
    map[String(row.key).trim()] = String(row.value).trim();
  });
  return map;
}

export function num(map, key, fallback) {
  const raw = map[key];
  if (raw === undefined || raw === null || raw === '') return fallback;
  const n = Number(raw);
  return Number.isFinite(n) ? n : fallback;
}
