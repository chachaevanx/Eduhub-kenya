
const express = require("express");
const bcrypt = require("bcryptjs");
const crypto = require("crypto");
const jwt = require("jsonwebtoken");

const router = express.Router();

const API_URL =
  process.env.API_BASE_URL || "https://eduhub-kenya.onrender.com";

const EMAIL_FROM =
  process.env.EMAIL_FROM || "EduHub Kenya <onboarding@resend.dev>";

function getPool(req) {
  return req.app.locals.pool;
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
        <a href="https://chachaevanx.github.io/Eduhub-kenya/">
          Visit EduHub Kenya
        </a>
      </div>
    </body>
    </html>
  `;
}

async function sendVerificationEmail(email, token) {
  if (!process.env.RESEND_API_KEY) {
    throw new Error("Email service is not configured.");
  }

  const verificationLink =
    `${API_URL}/api/auth/verify-email?token=${encodeURIComponent(token)}`;

  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${process.env.RESEND_API_KEY}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      from: EMAIL_FROM,
      to: [email],
      subject: "Verify your EduHub Kenya account",
      html: `
        <div style="font-family:Arial,sans-serif;max-width:600px;margin:auto;color:#243247">
          <h2 style="color:#123b70">Welcome to EduHub Kenya</h2>
          <p>Thank you for registering.</p>
          <p>Click the button below to verify your email and activate your account.</p>
          <p style="margin:30px 0">
            <a href="${verificationLink}"
              style="background:#123b70;color:white;padding:14px 22px;text-decoration:none;border-radius:6px">
              Verify My Email
            </a>
          </p>
          <p>This verification link expires in 24 hours.</p>
          <p>If you did not create this account, you can ignore this email.</p>
          <hr>
          <p>EduHub Kenya</p>
        </div>
      `
    })
  });

  const data = await response.json();

  if (!response.ok) {
    console.error("Resend error:", data);
    throw new Error("Verification email could not be sent.");
  }

  return data;
}

// Student registration
router.post("/register", async (req, res) => {
  const pool = getPool(req);

  if (!pool) {
    return res.status(503).json({
      error: "Database is unavailable."
    });
  }

  const { full_name, email, phone, password } = req.body;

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

  if (!process.env.RESEND_API_KEY) {
    return res.status(503).json({
      error: "Email verification service is not configured."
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

    const verificationToken =
      crypto.randomBytes(32).toString("hex");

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

    await sendVerificationEmail(
      normalizedEmail,
      verificationToken
    );

    await client.query("COMMIT");

    return res.status(201).json({
      message: "Registration successful. Check your email to verify your account.",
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
    if (client) {
      client.release();
    }
  }
});

// Verify student email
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
       WHERE token_hash = $1
         AND expires_at > NOW()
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
       SET email_verified = true,
           account_status = 'active'
       WHERE id = $1`,
      [userId]
    );

    await client.query(
      `DELETE FROM email_verification_tokens
       WHERE token_hash = $1`,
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
    if (client) {
      await client.query("ROLLBACK").catch(() => {});
    }

    console.error("Email verification error:", error.message);

    return res.status(500).send(
      verificationPage(
        "Verification failed",
        "We could not verify your email. Please try again."
      )
    );

  } finally {
    if (client) {
      client.release();
    }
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
        
