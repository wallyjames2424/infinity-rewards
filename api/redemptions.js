import { createClient } from '@supabase/supabase-js';
import { verifyTelegram } from './_verify.js';

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SECRET_KEY
);

export default async function handler(req, res) {
  try {
    const tgUser = verifyTelegram(req);

    if (!tgUser || !tgUser.id) {
      return res.status(401).json({
        success: false,
        error: 'Unauthorized'
      });
    }

    const { data: user, error: userError } = await supabase
      .from('user_profiles')
      .select('id')
      .eq('telegram_id', tgUser.id)
      .maybeSingle();

    if (userError) throw userError;

    if (!user) {
      return res.status(200).json({
        success: true,
        redemptions: []
      });
    }

    const { data: redemptions, error } = await supabase
      .from('redemptions')
      .select('*')
      .eq('user_id', user.id)
            .order('id', { ascending: false });

    if (error) throw error;

    const { data: rewards, error: rewardsError } = await supabase
      .from('rewards')
      .select('id,name');

    if (rewardsError) throw rewardsError;

    const rewardMap = {};
    (rewards || []).forEach(reward => {
      rewardMap[reward.id] = reward.name;
    });

    const enriched = (redemptions || []).map(redemption => ({
      ...redemption,
     reward_name: (redemption.details && redemption.details.label) || rewardMap[redemption.reward_id] || 'Unknown Reward'
    }));

    return res.status(200).json({
      success: true,
      redemptions: enriched
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      error: error.message
    });
  }
}
