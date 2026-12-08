
"use strict";

const express = require("express");
const bcrypt = require("bcryptjs");
const crypto = require("crypto");
const jwt = require("jsonwebtoken");

const router = express.Router();

const FRONTEND_URL =
  process.env.FRONTEND_URL ||
  "https://chachaevanx.github.io/Eduhub-kenya";

function getPool(req) {
  return req.app.locals.pool;
}

async function ensurePasswordResetTable(pool) {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS password_reset_tokens (
      id BIGSERIAL PRIMARY KEY,
      user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      token_hash TEXT NOT NULL UNIQUE,
      expires_at TIMESTAMPTZ NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
}

// ==========================================
// STUDENT REGISTRATION - NO EMAIL VERIFICATION
// ==========================================

router.post("/register", async (req, res) => {
  const pool = getPool(req);

  if (!pool) {
    return res.status(503).json({
      error: "Database is unavailable."
    });
  }

  const { full_name, email, phone, password } = req.body || {};

  if (!full_name || !email || !password) {
    return res.status(400).json({
      error: "Full name, email and password are required."
    });
  }

  const name = String(full_name).trim();
  const normalizedEmail = String(email).trim().toLowerCase();

  if (name.length < 2) {
    return res.status(400).json({
      error: "Enter a valid full name."
    });
  }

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

  let client;

  try {
    client = await pool.connect();
    await client.query("BEGIN");

    const existing = await client.query(
      `SELECT id FROM users
       WHERE lower(email) = $1
       LIMIT 1`,
      [normalizedEmail]
    );

    if (existing.rows.length > 0) {
      await client.query("ROLLBACK");

      return res.status(409).json({
        error: "An account with this email already exists. Please log in."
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
       VALUES ($1, $2, $3, $4, 'student', true, 'active')
       RETURNING id, full_name, email, phone, role,
                 email_verified, account_status, created_at`,
      [
        name,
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

    await client.query("COMMIT");

    return res.status(201).json({
      message: "Your EduHub Kenya account has been created successfully. You can now log in.",
      user
    });

  } catch (error) {
    if (client) {
      await client.query("ROLLBACK").catch(() => {});
    }

    console.error("Registration error:", error.message);

    if (error.code === "23505") {
      return res.status(409).json({
        error: "An account with this email already exists."
      });
    }

    return res.status(500).json({
      error: "Registration could not be completed. Please try again."
    });

  } finally {
    if (client) client.release();
  }
});

// ==========================================
// FORGOT PASSWORD
// Email delivery is disabled until another
// email provider is configured.
// ==========================================

router.post("/forgot-password", async (req, res) => {
  return res.status(503).json({
    error: "Password reset by email is temporarily unavailable. Please contact EduHub Kenya support."
  });
});

// ==========================================
// RESET PASSWORD
// ==========================================

router.post("/reset-password", async (req, res) => {
  const pool = getPool(req);

  if (!pool) {
    return res.status(503).json({
      error: "Database is unavailable."
    });
  }

  const { token, password } = req.body || {};

  if (!token || typeof token !== "string" || !password) {
    return res.status(400).json({
      error: "A valid reset token and new password are required."
    });
  }

  if (String(password).length < 10) {
    return res.status(400).json({
      error: "Password must contain at least 10 characters."
    });
  }

  const tokenHash = crypto
    .createHash("sha256")
    .update(token)
    .digest("hex");

  let client;

  try {
    await ensurePasswordResetTable(pool);

    client = await pool.connect();
    await client.query("BEGIN");

    const result = await client.query(
      `SELECT user_id
       FROM password_reset_tokens
       WHERE token_hash = $1
         AND expires_at > NOW()
       LIMIT 1
       FOR UPDATE`,
      [tokenHash]
    );

    if (result.rows.length === 0) {
      await client.query("ROLLBACK");

      return res.status(400).json({
        error: "This password reset link is invalid or has expired."
      });
    }

    const userId = result.rows[0].user_id;

    const passwordHash = await bcrypt.hash(
      String(password),
      12
    );

    await client.query(
      `UPDATE users
       SET password_hash = $1
       WHERE id = $2`,
      [passwordHash, userId]
    );

    await client.query(
      `DELETE FROM password_reset_tokens
       WHERE user_id = $1`,
      [userId]
    );

    await client.query("COMMIT");

    return res.json({
      message: "Your password has been reset successfully. You can now log in."
    });

  } catch (error) {
    if (client) {
      await client.query("ROLLBACK").catch(() => {});
    }

    console.error("Reset password error:", error.message);

    return res.status(500).json({
      error: "Password could not be reset. Please try again."
    });

  } finally {
    if (client) client.release();
  }
});

// ==========================================
// STUDENT LOGIN - NO EMAIL VERIFICATION
// ==========================================

router.post("/login", async (req, res) => {
  const pool = getPool(req);

  if (!pool) {
    return res.status(503).json({
      error: "Database is unavailable."
    });
  }

  const { email, password } = req.body || {};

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

    // Email verification is no longer required.
    // Account status is still enforced.
    if (user.account_status !== "active") {
      return res.status(403).json({
        error: "Your account is not active. Please contact EduHub Kenya support."
      });
    }

    const secret = process.env.JWT_SECRET;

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

    return res.json({
      message: "Login successful.",
      token,
      user
    });

  } catch (error) {
    console.error("Login error:", error.message);

    return res.status(500).json({
      error: "Login could not be completed."
    });
  }
});

module.exports = router;
