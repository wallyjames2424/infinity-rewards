
export default async function handler(req, res) {
  try {
    return res.status(200).json({
      success: true,
      env: {
        hasUrl: !!process.env.SUPABASE_URL,
        hasSecret: !!process.env.SUPABASE_SECRET_KEY
      }
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      error: error.message
    });
  }
}
