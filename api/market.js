import { createClient } from '@supabase/supabase-js';
import { verifyTelegram } from './_verify.js';
import { getSettings, num } from './_settings.js';
import { kindOf, parseNetworks } from './_pricing.js';

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SECRET_KEY
);

export default async function handler(req, res) {
  try {
    const tgUser = verifyTelegram(req);

    if (!tgUser || !tgUser.id) {
      return res.status(401).json({ success: false, error: 'Unauthorized' });
    }

    const settings = await getSettings();

    const { data: rewards, error } = await supabase
      .from('rewards')
      .select('*')
      .eq('active', true)
      .order('id', { ascending: true });

    if (error) throw error;

    let plans = [];
    const { data: planRows, error: planError } = await supabase
      .from('data_plans')
      .select('id, network, name')
      .eq('active', true)
      .order('id', { ascending: true });

    if (planError) {
      console.error('data_plans error:', planError);
    } else {
      plans = planRows || [];
    }

    const items = (rewards || []).map(r => {
      const kind = kindOf(r);
      const item = { id: r.id, name: r.name, kind };

      if (kind === 'airtime') {
        item.min = num(settings, 'airtime_min_naira', 50);
        item.max = num(settings, 'airtime_max_naira', 1000);
      }

      if (kind === 'cash') {
        item.min = num(settings, 'cash_min_naira', 500);
        item.max = num(settings, 'cash_max_naira', 5000);
      }

      return item;
    });

    return res.status(200).json({
      success: true,
      items,
      plans,
      networks: parseNetworks(settings)
    });
  } catch (error) {
    console.error('market error:', error);
    return res.status(500).json({ success: false, error: error.message });
  }
}
