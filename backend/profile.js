const express = require("express");
const jwt = require("jsonwebtoken");

const router = express.Router();

// Verify the student's login token
router.get("/me", async (req, res) => {
  const pool = req.app.locals.pool;

  if (!pool) {
    return res.status(503).json({
      error: "Database is unavailable."
    });
  }

  const authorization = req.headers.authorization || "";

  if (!authorization.startsWith("Bearer ")) {
    return res.status(401).json({
      error: "Authentication required."
    });
  }

  const token = authorization.slice(7);
  const secret = process.env.JWT_SECRET;

  if (!secret) {
    return res.status(503).json({
      error: "Authentication is not configured."
    });
  }

  try {
    const decoded = jwt.verify(token, secret, {
      issuer: "eduhub-kenya"
    });

    const result = await pool.query(
      `SELECT
        id,
        full_name,
        email,
        phone,
        role,
        email_verified,
        account_status,
        created_at
       FROM users
       WHERE id = $1
       LIMIT 1`,
      [decoded.sub]
    );

    if (result.rows.length === 0) {
      return res.status(401).json({
        error: "Student account not found."
      });
    }

    const user = result.rows[0];

    if (
      !user.email_verified ||
      user.account_status !== "active"
    ) {
      return res.status(403).json({
        error: "Your account is not active."
      });
    }

    return res.json({
      authenticated: true,
      user
    });

  } catch (error) {
    if (error.name === "TokenExpiredError") {
      return res.status(401).json({
        error: "Your login session has expired."
      });
    }

    if (error.name === "JsonWebTokenError") {
      return res.status(401).json({
        error: "Invalid login session."
      });
    }

    console.error("Profile verification error:", error.message);

    return res.status(500).json({
      error: "Could not verify your account."
    });
  }
});

module.exports = router;
