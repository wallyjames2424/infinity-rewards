import { createClient } from '@supabase/supabase-js';
import { verifyTelegram } from './_verify.js';
import { getSettings, num } from './_settings.js';
import { kindOf } from './_pricing.js';
import { airtimeNetworks, dataNetworks, cableProviders, electricityPlans, otpServices } from './_peyflex.js';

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
      .from('rewards').select('*').eq('active', true).order('id', { ascending: true });
    if (error) throw error;

    const [airtime, data, cable, discos, otps] = await Promise.all([
      airtimeNetworks(), dataNetworks(), cableProviders(), electricityPlans(), otpServices()
    ]);

    const items = (rewards || []).map(r => {
      const kind = kindOf(r);
      const item = { id: r.id, name: r.name, kind };

      if (kind === 'airtime') {
        item.min = num(settings, 'airtime_min_naira', 50);
        item.max = num(settings, 'airtime_max_naira', 1000);
      }

      if (kind === 'electricity') {
        item.min = num(settings, 'electricity_min_naira', 500);
        item.max = num(settings, 'electricity_max_naira', 50000);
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
      airtime_networks: airtime,
      data_networks: data,
      cable_providers: cable,
      electricity_discos: discos.map(d => ({ id: d.id, name: d.name })),
      otp_services: otps.map(o => ({ id: o.id, name: o.name }))
    });
  } catch (error) {
    console.error('market error:', error);
    return res.status(500).json({ success: false, error: error.message });
  }
}
