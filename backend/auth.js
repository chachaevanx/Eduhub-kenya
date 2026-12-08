const express = require("express");
const bcrypt = require("bcryptjs");
const crypto = require("crypto");
const jwt = require("jsonwebtoken");
const nodemailer = require("nodemailer");

const router = express.Router();

const API_URL =
  process.env.API_BASE_URL || "https://eduhub-kenya.onrender.com";

const FRONTEND_URL =
  process.env.FRONTEND_URL || "https://chachaevanx.github.io/Eduhub-kenya";

const EMAIL_USER = process.env.EMAIL_USER;
const EMAIL_PASS = process.env.EMAIL_PASS;
const EMAIL_FROM =
  process.env.EMAIL_FROM || `EduHub Kenya <${EMAIL_USER || "noreply@gmail.com"}>`;

function getPool(req) {
  return req.app.locals.pool;
}

function emailIsConfigured() {
  return Boolean(EMAIL_USER && EMAIL_PASS);
}

function createMailer() {
  if (!emailIsConfigured()) {
    throw new Error("Gmail email service is not configured.");
  }

  return nodemailer.createTransport({
    host: process.env.EMAIL_HOST || "smtp.gmail.com",
    port: Number(process.env.EMAIL_PORT || 465),
    secure: Number(process.env.EMAIL_PORT || 465) === 465,
    auth: {
      user: EMAIL_USER,
      pass: String(EMAIL_PASS).replace(/\s+/g, "")
    }
  });
}

async function sendEmail({ to, subject, html }) {
  const transporter = createMailer();

  return transporter.sendMail({
    from: EMAIL_FROM,
    to,
    subject,
    html
  });
}

function verificationPage(title, message) {
  return `
    <!DOCTYPE html>
    <html lang="en">
    <head>
      <meta charset="UTF-8">
      <meta name="viewport" content="width=device-width, initial-scale=1">
      <title>${title} | EduHub Kenya</title>
      <style>
        body {
          font-family: Arial, sans-serif;
          background: #f3f6fb;
          display: grid;
          place-items: center;
          min-height: 100vh;
          margin: 0;
          color: #243247;
        }
        .box {
          background: white;
          padding: 30px;
          border-radius: 14px;
          max-width: 420px;
          margin: 20px;
          text-align: center;
          box-shadow: 0 4px 20px #0001;
        }
        h2 { color: #123b70; }
        a {
          display: inline-block;
          margin-top: 15px;
          padding: 12px 22px;
          background: #123b70;
          color: white;
          text-decoration: none;
          border-radius: 7px;
        }
      </style>
    </head>
    <body>
      <div class="box">
        <h2>${title}</h2>
        <p>${message}</p>
        <a href="${FRONTEND_URL}/">Visit EduHub Kenya</a>
      </div>
    </body>
    </html>
  `;
}

async function sendVerificationEmail(email, token) {
  const verificationLink =
    `${API_URL}/api/auth/verify-email?token=${encodeURIComponent(token)}`;

  await sendEmail({
    to: email,
    subject: "Verify your EduHub Kenya account",
    html: `
      <div style="font-family:Arial,sans-serif;max-width:600px;margin:auto;color:#243247">
        <h2 style="color:#123b70">Welcome to EduHub Kenya</h2>
        <p>Thank you for registering.</p>
        <p>Click below to verify your email and activate your account.</p>
        <p style="margin:30px 0">
          <a href="${verificationLink}"
            style="background:#123b70;color:white;padding:14px 22px;text-decoration:none;border-radius:6px">
            Verify My Email
          </a>
        </p>
        <p>This verification link expires in 24 hours.</p>
        <p>If you did not create this account, you can ignore this email.</p>
        <hr><p>EduHub Kenya</p>
      </div>
    `
  });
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

// STUDENT REGISTRATION
router.post("/register", async (req, res) => {
  const pool = getPool(req);

  if (!pool) {
    return res.status(503).json({ error: "Database is unavailable." });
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
    return res.status(400).json({ error: "Enter a valid full name." });
  }

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
    return res.status(400).json({ error: "Enter a valid email address." });
  }

  if (String(password).length < 10) {
    return res.status(400).json({
      error: "Password must contain at least 10 characters."
    });
  }

  if (!emailIsConfigured()) {
    return res.status(503).json({
      error: "Gmail email service is not configured. Check EMAIL_USER and EMAIL_PASS in Render."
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
        error: "An account with this email already exists."
      });
    }

    const passwordHash = await bcrypt.hash(String(password), 12);

    const userResult = await client.query(
      `INSERT INTO users
       (full_name, email, phone, password_hash, role,
        email_verified, account_status)
       VALUES ($1, $2, $3, $4, 'student', false, 'pending')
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
      `INSERT INTO student_profiles (user_id) VALUES ($1)`,
      [user.id]
    );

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

    try {
      await sendVerificationEmail(normalizedEmail, verificationToken);
    } catch (mailError) {
      console.error("Verification email sending failed:", mailError.message);
      return res.status(202).json({
        message: "Your account was created, but the verification email could not be sent. Please contact support.",
        user: {
          id: user.id,
          full_name: user.full_name,
          email: user.email
        },
        email_sent: false
      });
    }

    return res.status(201).json({
      message: "Registration successful. Check your email to verify your account.",
      user,
      email_sent: true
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

// VERIFY STUDENT EMAIL
router.get("/verify-email", async (req, res) => {
  const pool = getPool(req);
  const token = req.query.token;

  if (!pool) {
    return res.status(503).send(
      verificationPage("Service unavailable", "Please try again later.")
    );
  }

  if (!token || typeof token !== "string") {
    return res.status(400).send(
      verificationPage("Invalid link", "The verification link is invalid.")
    );
  }

  const tokenHash = crypto
    .createHash("sha256")
    .update(token)
    .digest("hex");

  let client;

  try {
    client = await pool.connect();
    await client.query("BEGIN");

    const result = await client.query(
      `SELECT user_id
       FROM email_verification_tokens
       WHERE token_hash = $1 AND expires_at > NOW()
       LIMIT 1`,
      [tokenHash]
    );

    if (result.rows.length === 0) {
      await client.query("ROLLBACK");
      return res.status(400).send(
        verificationPage(
          "Link expired or invalid",
          "This verification link is invalid or has expired. Please contact support."
        )
      );
    }

    const userId = result.rows[0].user_id;

    await client.query(
      `UPDATE users
       SET email_verified = true, account_status = 'active'
       WHERE id = $1`,
      [userId]
    );

    await client.query(
      `DELETE FROM email_verification_tokens WHERE token_hash = $1`,
      [tokenHash]
    );

    await client.query("COMMIT");

    return res.send(
      verificationPage(
        "Email verified successfully!",
        "Your EduHub Kenya account is now active. You can log in."
      )
    );

  } catch (error) {
    if (client) await client.query("ROLLBACK").catch(() => {});
    console.error("Email verification error:", error.message);

    return res.status(500).send(
      verificationPage(
        "Verification failed",
        "We could not verify your email. Please try again."
      )
    );

  } finally {
    if (client) client.release();
  }
});

// FORGOT PASSWORD
router.post("/forgot-password", async (req, res) => {
  const pool = getPool(req);

  if (!pool) {
    return res.status(503).json({ error: "Database is unavailable." });
  }

  const email = String(req.body?.email || "").trim().toLowerCase();

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return res.status(400).json({ error: "Enter a valid email address." });
  }

  if (!emailIsConfigured()) {
    return res.status(503).json({ error: "Email service is not configured." });
  }

  try {
    await ensurePasswordResetTable(pool);

    const result = await pool.query(
      `SELECT id, full_name FROM users WHERE lower(email) = $1 LIMIT 1`,
      [email]
    );

    if (result.rows.length > 0) {
      const user = result.rows[0];
      const resetToken = crypto.randomBytes(32).toString("hex");
      const tokenHash = crypto
        .createHash("sha256")
        .update(resetToken)
        .digest("hex");

      await pool.query(
        `DELETE FROM password_reset_tokens WHERE user_id = $1`,
        [user.id]
      );

      await pool.query(
        `INSERT INTO password_reset_tokens (user_id, token_hash, expires_at)
         VALUES ($1, $2, NOW() + INTERVAL '30 minutes')`,
        [user.id, tokenHash]
      );

      const resetLink =
        `${FRONTEND_URL}/reset-password.html?token=${encodeURIComponent(resetToken)}`;

      try {
        await sendEmail({
          to: email,
          subject: "Reset your EduHub Kenya password",
          html: `
            <div style="font-family:Arial,sans-serif;max-width:600px;margin:auto;color:#243247">
              <h2 style="color:#123b70">Password reset request</h2>
              <p>Hello ${String(user.full_name || "Student").replace(/[&<>"']/g, "")},</p>
              <p>We received a request to reset your EduHub Kenya password.</p>
              <p style="margin:30px 0">
                <a href="${resetLink}"
                  style="background:#123b70;color:white;padding:14px 22px;text-decoration:none;border-radius:6px">
                  Reset My Password
                </a>
              </p>
              <p>This link expires in 30 minutes and can only be used once.</p>
              <p>If you did not request this, ignore this email.</p>
              <hr><p>EduHub Kenya</p>
            </div>
          `
        });
      } catch (mailError) {
        console.error("Password reset email failed:", mailError.message);
        return res.status(503).json({
          error: "We could not send the reset email. Please try again later."
        });
      }
    }

    return res.json({
      message: "If an account exists for that email, password reset instructions have been sent."
    });

  } catch (error) {
    console.error("Forgot password error:", error.message);
    return res.status(500).json({
      error: "Password reset could not be started. Please try again."
    });
  }
});

// RESET PASSWORD
router.post("/reset-password", async (req, res) => {
  const pool = getPool(req);

  if (!pool) {
    return res.status(503).json({ error: "Database is unavailable." });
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
       WHERE token_hash = $1 AND expires_at > NOW()
       LIMIT 1
       FOR UPDATE`,
      [tokenHash]
    );

    if (result.rows.length === 0) {
      await client.query("ROLLBACK");
      return res.status(400).json({
        error: "This password reset link is invalid or has expired. Request a new one."
      });
    }

    const userId = result.rows[0].user_id;
    const passwordHash = await bcrypt.hash(String(password), 12);

    await client.query(
      `UPDATE users SET password_hash = $1 WHERE id = $2`,
      [passwordHash, userId]
    );

    await client.query(
      `DELETE FROM password_reset_tokens WHERE user_id = $1`,
      [userId]
    );

    await client.query("COMMIT");

    return res.json({
      message: "Your password has been reset successfully. You can now log in."
    });

  } catch (error) {
    if (client) await client.query("ROLLBACK").catch(() => {});
    console.error("Reset password error:", error.message);

    return res.status(500).json({
      error: "Password could not be reset. Please try again."
    });

  } finally {
    if (client) client.release();
  }
});

// STUDENT LOGIN
router.post("/login", async (req, res) => {
  const pool = getPool(req);

  if (!pool) {
    return res.status(503).json({ error: "Database is unavailable." });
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

    if (!user.email_verified || user.account_status !== "active") {
      return res.status(403).json({
        error: "Please verify your email before logging in."
      });
    }

    const secret = process.env.JWT_SECRET;

    if (!secret) {
      return res.status(503).json({
        error: "Authentication is not configured."
      });
    }

    const token = jwt.sign(
      { sub: user.id, role: user.role },
      secret,
      { expiresIn: "2h", issuer: "eduhub-kenya" }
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
    
