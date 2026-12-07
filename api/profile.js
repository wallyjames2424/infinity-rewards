
export default function handler(req, res) {
  res.status(200).json({
    success: true,
    project: "Infinity Rewards",
    user: {
      username: "testuser",
      coins: 130,
      level: 1
    }
  });
}

