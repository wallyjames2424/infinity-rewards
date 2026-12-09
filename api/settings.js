import { createClient } from '@supabase/supabase-js';

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY
);

export default async function handler(req, res) {

  try {

    const { data, error } = await supabase
      .from('settings')
      .select('key,value');

    if (error) {
      throw error;
    }

    const settings = {};

    data.forEach(item => {
      settings[item.key] = item.value;
    });

    return res.status(200).json({
      success: true,
      settings
    });

  } catch (error) {

    return res.status(500).json({
      success: false,
      error: error.message
    });

  }

}
