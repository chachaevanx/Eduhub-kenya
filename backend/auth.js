const express = require("express");
const bcrypt = require("bcryptjs");
const crypto = require("crypto");
const jwt = require("jsonwebtoken");

const router = express.Router();

function getPool(req) {
  return req.app.locals.pool;
}

function getJwtSecret() {
  return process.env.JWT_SECRET;
}

// Student registration
router.post("/register", async (req, res) => {
  const pool = getPool(req);

  if (!pool) {
    return res.status(503).json({
      error: "Database is unavailable."
    });
  }

  const {
    full_name,
    email,
    phone,
    password
  } = req.body;

  if (!full_name || !email || !password) {
    return res.status(400).json({
      error: "Full name, email and password are required."
    });
  }

  if (String(full_name).trim().length < 2) {
    return res.status(400).json({
      error: "Enter a valid full name."
    });
  }

  const normalizedEmail = String(email).trim().toLowerCase();

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
    return res.status(400).json({
      error: "Enter a valid email address."
    });
  }

  if (String(password).length < 10) {
    return res.status(400).json({
      error: "Password must contain at least 10 characters."
    });
  }

  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    const existing = await client.query(
      "SELECT id FROM users WHERE lower(email) = $1 LIMIT 1",
      [normalizedEmail]
    );

    if (existing.rows.length > 0) {
      await client.query("ROLLBACK");

      return res.status(409).json({
        error: "An account with this email already exists."
      });
    }

    const passwordHash = await bcrypt.hash(
      String(password),
      12
    );

    const userResult = await client.query(
      `INSERT INTO users
       (full_name, email, phone, password_hash, role,
        email_verified, account_status)
       VALUES ($1, $2, $3, $4, 'student', false, 'pending')
       RETURNING id, full_name, email, phone, role,
                 email_verified, account_status, created_at`,
      [
        String(full_name).trim(),
        normalizedEmail,
        phone ? String(phone).trim() : null,
        passwordHash
      ]
    );

    const user = userResult.rows[0];

    await client.query(
      `INSERT INTO student_profiles (user_id)
       VALUES ($1)`,
      [user.id]
    );

    // Create email verification token
    const verificationToken = crypto.randomBytes(32).toString("hex");

    const tokenHash = crypto
      .createHash("sha256")
      .update(verificationToken)
      .digest("hex");

    await client.query(
      `INSERT INTO email_verification_tokens
       (user_id, token_hash, expires_at)
       VALUES ($1, $2, NOW() + INTERVAL '24 hours')`,
      [user.id, tokenHash]
    );

    await client.query("COMMIT");

    // Token is not returned to the browser.
    // Email delivery will be connected separately.

    res.status(201).json({
      message: "Registration successful. Email verification is required.",
      user
    });

  } catch (error) {
    await client.query("ROLLBACK");

    console.error("Registration error:", error.message);

    res.status(500).json({
      error: "Registration could not be completed."
    });

  } finally {
    client.release();
  }
});

// Student login
router.post("/login", async (req, res) => {
  const pool = getPool(req);

  if (!pool) {
    return res.status(503).json({
      error: "Database is unavailable."
    });
  }

  const { email, password } = req.body;

  if (!email || !password) {
    return res.status(400).json({
      error: "Email and password are required."
    });
  }

  try {
    const result = await pool.query(
      `SELECT id, full_name, email, phone, password_hash,
              role, email_verified, account_status
       FROM users
       WHERE lower(email) = $1
       LIMIT 1`,
      [String(email).trim().toLowerCase()]
    );

    if (result.rows.length === 0) {
      return res.status(401).json({
        error: "Invalid email or password."
      });
    }

    const user = result.rows[0];

    const passwordMatches = await bcrypt.compare(
      String(password),
      user.password_hash
    );

    if (!passwordMatches) {
      return res.status(401).json({
        error: "Invalid email or password."
      });
    }

    if (user.account_status !== "active") {
      return res.status(403).json({
        error: "Your account is pending activation or has been suspended."
      });
    }

    if (!user.email_verified) {
      return res.status(403).json({
        error: "Please verify your email before logging in."
      });
    }

    const secret = getJwtSecret();

    if (!secret) {
      return res.status(503).json({
        error: "Authentication is not configured."
      });
    }

    const token = jwt.sign(
      {
        sub: user.id,
        role: user.role
      },
      secret,
      {
        expiresIn: "2h",
        issuer: "eduhub-kenya"
      }
    );

    delete user.password_hash;

    res.json({
      message: "Login successful.",
      token,
      user
    });

  } catch (error) {
    console.error("Login error:", error.message);

    res.status(500).json({
      error: "Login could not be completed."
    });
  }
});

module.exports = router;
        
