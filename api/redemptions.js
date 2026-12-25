import { createClient } from '@supabase/supabase-js';
import { verifyTelegram } from './_verify.js';
import { refundRedemption } from './_wallet.js';
import { checkStatus } from './_peyflex.js';

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SECRET_KEY
);

async function settle(rows) {
  for (const r of rows) {
    try {
      if (r.status !== 'processing' || !r.provider_reference) continue;
      if (r.details && r.details.kind === 'otp') continue;
      if (Date.now() - new Date(r.requested_at).getTime() < 20000) continue;

      const s = await checkStatus(r.provider_reference);

      if (s.state === 'delivered') {
        await supabase
          .from('redemptions')
          .update({ status: 'completed', provider_status: 'delivered', processed_at: new Date().toISOString() })
          .eq('id', r.id)
          .eq('status', 'processing');
        r.status = 'completed';
      } else if (s.state === 'failed') {
        const done = await refundRedemption(r, s.message);
        if (done) r.status = 'refunded';
      }
    } catch (e) {
      console.error('settle error:', e);
    }
  }
}

export default async function handler(req, res) {
  try {
    const tgUser = verifyTelegram(req);
    if (!tgUser || !tgUser.id) {
      return res.status(401).json({ success: false, error: 'Unauthorized' });
    }

    const { data: user, error: userError } = await supabase
      .from('user_profiles').select('id').eq('telegram_id', tgUser.id).maybeSingle();
    if (userError) throw userError;
    if (!user) return res.status(200).json({ success: true, redemptions: [] });

    const { data: rows, error } = await supabase
      .from('redemptions')
      .select('*')
      .eq('user_id', user.id)
      .order('id', { ascending: false })
      .limit(30);
    if (error) throw error;

    const list = rows || [];
    await settle(list);

    const { data: rewards } = await supabase.from('rewards').select('id,name');
    const names = {};
    (rewards || []).forEach(r => { names[r.id] = r.name; });

    return res.status(200).json({
      success: true,
      redemptions: list.map(r => ({
        ...r,
        reward_name: (r.details && r.details.label) || names[r.reward_id] || 'Unknown Reward'
      }))
    });
  } catch (error) {
    return res.status(500).json({ success: false, error: error.message });
  }
}
