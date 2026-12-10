import { createClient } from '@supabase/supabase-js';

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SECRET_KEY
);

export default async function handler(req, res) {

  try {

    const { data: redemptions, error } =
  await supabase
    .from('redemptions')
    .select('*')
    .order('created_at', {
      ascending: false
    });


    if (error) {

      return res.status(500).json({
        success: false,
        error: error.message
      });

    }

    const { data: rewards } =
  await supabase
    .from('rewards')
    .select('id,name');

const rewardMap = {};

rewards.forEach(reward => {
  rewardMap[reward.id] = reward.name;
});

const enrichedRedemptions =
  redemptions.map(redemption => ({
    ...redemption,
    reward_name:
      rewardMap[
        redemption.reward_id
      ] || 'Unknown Reward'
  }));

return res.status(200).json({
  success: true,
  redemptions:
    enrichedRedemptions
});


  } catch(error) {

    return res.status(500).json({
      success: false,
      error: error.message
    });

  }

}
