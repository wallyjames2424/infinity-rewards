import { createClient } from '@supabase/supabase-js';
import { requireAdmin } from './_admin.js';
import { refundRedemption } from './_wallet.js';
import { checkStatus } from './_peyflex.js';

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SECRET_KEY
);

const GROUPS = {
  open: ['pending', 'processing'],
  done: ['completed'],
  refunded: ['refunded', 'rejected']
};

function fail(res, code, error) {
  return res.status(code).json({ success: false, error });
}

export async function adminOrdersList(req, res) {
  try {
    const admin = requireAdmin(req, res);
    if (!admin) return;

    const group = String((req.query && req.query.group) || 'open');
    const statuses = GROUPS[group] || GROUPS.open;

    const { data: rows, error } = await supabase
      .from('redemptions')
      .select('*')
      .in('status', statuses)
      .order('id', { ascending: group === 'open' })
      .limit(50);
    if (error) throw error;

    const list = rows || [];
    const userIds = [...new Set(list.map(r => r.user_id))];
    const rewardIds = [...new Set(list.map(r => r.reward_id))];

    const users = {};
    const rewards = {};

    if (userIds.length) {
      const { data } = await supabase.from('user_profiles').select('*').in('id', userIds);
      (data || []).forEach(u => { users[u.id] = u; });
    }
    if (rewardIds.length) {
      const { data } = await supabase.from('rewards').select('id,name,type').in('id', rewardIds);
      (data || []).forEach(r => { rewards[r.id] = r; });
    }

    return res.status(200).json({
      success: true,
      orders: list.map(r => {
        const u = users[r.user_id] || {};
        const rw = rewards[r.reward_id] || {};
        return {
          id: r.id,
          status: r.status,
          kind: (r.details && r.details.kind) || rw.type || '',
          label: (r.details && r.details.label) || rw.name || 'Order',
          details: (() => {
            const d = Object.assign({}, r.details || {});
            delete d.activation;
            delete d.otp_code;
            delete d.full_text;
            return d;
          })(),
          coins_spent: r.coins_spent || 0,
          wallet_paid: Number(r.wallet_paid || 0),
          naira_value: Number(r.naira_value || 0),
          requested_at: r.requested_at,
          provider_reference: r.provider_reference || null,
          failure_reason: r.failure_reason || null,
          user: {
            telegram_id: u.telegram_id || null,
            name: u.username || u.first_name || u.name || null
          }
        };
      })
    });
  } catch (error) {
    console.error('admin-orders-list error:', error);
    return fail(res, 500, error.message);
  }
}

export async function adminOrdersUpdate(req, res) {
  try {
    if (req.method !== 'POST') return fail(res, 405, 'POST only');

    const admin = requireAdmin(req, res);
    if (!admin) return;

    const b = req.body || {};
    const id = Number(b.id);
    const action = String(b.action || '');

    if (!Number.isFinite(id) || !['complete', 'refund', 'recheck'].includes(action)) {
      return fail(res, 400, 'Invalid request');
    }

    const { data: row, error } = await supabase
      .from('redemptions').select('*').eq('id', id).maybeSingle();
    if (error) throw error;
    if (!row) return fail(res, 404, 'Order not found');
    if (row.status !== 'pending' && row.status !== 'processing') {
      return fail(res, 400, 'This order is already ' + row.status);
    }

    if (action === 'complete') {
      const { data: done, error: e2 } = await supabase
        .from('redemptions')
        .update({ status: 'completed', processed_at: new Date().toISOString() })
        .eq('id', id)
        .in('status', ['pending', 'processing'])
        .select()
        .maybeSingle();
      if (e2) throw e2;
      if (!done) return fail(res, 409, 'Order was already updated');
      return res.status(200).json({ success: true, message: 'Marked as completed' });
    }

    if (action === 'refund') {
      const ok = await refundRedemption(row, String(b.reason || 'Rejected by admin'));
      if (!ok) return fail(res, 409, 'Order was already updated');
      return res.status(200).json({ success: true, message: 'Refunded to the user' });
    }

    // recheck with the provider
    if (!row.provider_reference) {
      return fail(res, 400, 'No provider reference. Check in your Peyflex dashboard, then complete or refund.');
    }

    const s = await checkStatus(row.provider_reference);

    if (s.state === 'delivered') {
      await supabase
        .from('redemptions')
        .update({ status: 'completed', provider_status: 'delivered', processed_at: new Date().toISOString() })
        .eq('id', id)
        .in('status', ['pending', 'processing']);
      return res.status(200).json({ success: true, message: 'Provider says delivered. Marked completed.' });
    }

    if (s.state === 'failed') {
      await refundRedemption(row, 'Provider reported failure');
      return res.status(200).json({ success: true, message: 'Provider says failed. User refunded.' });
    }

    return res.status(200).json({
      success: true,
      message: s.state === 'pending' ? 'Provider still processing.' : 'Could not get a clear answer from the provider.'
    });
  } catch (error) {
    console.error('admin-orders-update error:', error);
    return fail(res, 500, error.message);
  }
}
