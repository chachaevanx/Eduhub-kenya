const express = require("express");
const jwt = require("jsonwebtoken");

const router = express.Router();

const BASE_URL = "https://api.safaricom.co.ke";

function getConfig() {
    const required = [
        "MPESA_SHORTCODE",
        "MPESA_CONSUMER_KEY",
        "MPESA_CONSUMER_SECRET",
        "MPESA_PASSKEY",
        "JWT_SECRET"
    ];

    for (const key of required) {
        if (!process.env[key]) {
            throw new Error(`Missing environment variable: ${key}`);
        }
    }

    return {
        shortcode: process.env.MPESA_SHORTCODE,
        consumerKey: process.env.MPESA_CONSUMER_KEY,
        consumerSecret: process.env.MPESA_CONSUMER_SECRET,
        passkey: process.env.MPESA_PASSKEY,
        callbackUrl:
            process.env.MPESA_CALLBACK_URL ||
            "https://eduhub-kenya.onrender.com/api/payments/mpesa/callback"
    };
}

function normalizePhone(phone) {
    let value = String(phone || "").replace(/\D/g, "");

    if (value.startsWith("0")) {
        value = "254" + value.substring(1);
    } else if (value.startsWith("7") || value.startsWith("1")) {
        value = "254" + value;
    }

    if (!/^254[71]\d{8}$/.test(value)) {
        throw new Error("Enter a valid Kenyan M-Pesa number.");
    }

    return value;
}

function getTimestamp() {
    const d = new Date();

    return (
        d.getFullYear() +
        String(d.getMonth() + 1).padStart(2, "0") +
        String(d.getDate()).padStart(2, "0") +
        String(d.getHours()).padStart(2, "0") +
        String(d.getMinutes()).padStart(2, "0") +
        String(d.getSeconds()).padStart(2, "0")
    );
}

async function getAccessToken() {
    const config = getConfig();

    const credentials = Buffer.from(
        `${config.consumerKey}:${config.consumerSecret}`
    ).toString("base64");

    const response = await fetch(
        `${BASE_URL}/oauth/v1/generate?grant_type=client_credentials`,
        {
            headers: {
                Authorization: `Basic ${credentials}`
            }
        }
    );

    const data = await response.json();

    if (!response.ok || !data.access_token) {
        throw new Error("M-Pesa authentication failed.");
    }

    return data.access_token;
}

function authenticate(req, res, next) {
    try {
        const header = req.headers.authorization || "";
        const token = header.startsWith("Bearer ")
            ? header.substring(7)
            : null;

        if (!token) {
            return res.status(401).json({
                error: "Authentication required."
            });
        }

        const decoded = jwt.verify(token, process.env.JWT_SECRET, {
            issuer: "eduhub-kenya"
        });

        if (!decoded.sub) {
            return res.status(401).json({
                error: "Invalid authentication token."
            });
        }

        req.userId = decoded.sub;
        next();
    } catch {
        return res.status(401).json({
            error: "Your session is invalid or has expired."
        });
    }
}

async function queryStkStatus(checkoutRequestId) {
    const config = getConfig();
    const token = await getAccessToken();
    const timestamp = getTimestamp();

    const password = Buffer.from(
        config.shortcode + config.passkey + timestamp
    ).toString("base64");

    const response = await fetch(
        `${BASE_URL}/mpesa/stkpushquery/v1/query`,
        {
            method: "POST",
            headers: {
                Authorization: `Bearer ${token}`,
                "Content-Type": "application/json"
            },
            body: JSON.stringify({
                BusinessShortCode: config.shortcode,
                Password: password,
                Timestamp: timestamp,
                CheckoutRequestID: checkoutRequestId
            })
        }
    );

    const data = await response.json();

    if (!response.ok) {
        throw new Error("M-Pesa verification is temporarily unavailable.");
    }

    return data;
}

function getCallbackItems(callback) {
    const items =
        callback?.Body?.stkCallback?.CallbackMetadata?.Item || [];

    const result = {};

    for (const item of items) {
        result[item.Name] = item.Value;
    }

    return result;
}

async function activateSubscription(pool, payment) {
    const client = await pool.connect();

    try {
        await client.query("BEGIN");

        const locked = await client.query(
            `SELECT *
             FROM payment_transactions
             WHERE id = $1
             FOR UPDATE`,
            [payment.id]
        );

        if (!locked.rows.length) {
            throw new Error("Payment transaction not found.");
        }

        const current = locked.rows[0];

        if (current.status === "successful") {
            await client.query("COMMIT");
            return;
        }

        if (
            !current.user_id ||
            !current.plan_id ||
            !current.mpesa_receipt_number
        ) {
            throw new Error("Payment record is incomplete.");
        }

        const planResult = await client.query(
            `SELECT id, duration_days
             FROM subscription_plans
             WHERE id = $1 AND is_active = TRUE`,
            [current.plan_id]
        );

        if (!planResult.rows.length) {
            throw new Error("Subscription plan is unavailable.");
        }

        const plan = planResult.rows[0];
        const now = new Date();

        const existing = await client.query(
            `SELECT id, expires_at
             FROM student_subscriptions
             WHERE user_id = $1
               AND plan_id = $2
               AND status = 'active'
             ORDER BY expires_at DESC
             LIMIT 1
             FOR UPDATE`,
            [current.user_id, current.plan_id]
        );

        if (existing.rows.length) {
            const subscription = existing.rows[0];
            const previousExpiry = subscription.expires_at;

            const startFrom =
                previousExpiry && new Date(previousExpiry) > now
                    ? new Date(previousExpiry)
                    : now;

            const newExpiry = new Date(
                startFrom.getTime() +
                Number(plan.duration_days) * 86400000
            );

            await client.query(
                `UPDATE student_subscriptions
                 SET expires_at = $1,
                     status = 'active',
                     updated_at = NOW()
                 WHERE id = $2`,
                [newExpiry, subscription.id]
            );

            await client.query(
                `INSERT INTO subscription_renewals
                 (subscription_id, payment_id,
                  previous_expiry, new_expiry)
                 VALUES ($1, $2, $3, $4)`,
                [
                    subscription.id,
                    current.id,
                    previousExpiry,
                    newExpiry
                ]
            );
        } else {
            const newExpiry = new Date(
                now.getTime() +
                Number(plan.duration_days) * 86400000
            );

            await client.query(
                `INSERT INTO student_subscriptions
                 (user_id, plan_id, payment_id, status,
                  started_at, expires_at, auto_renew,
                  created_at, updated_at)
                 VALUES ($1, $2, $3, 'active',
                         $4, $5, FALSE, NOW(), NOW())`,
                [
                    current.user_id,
                    current.plan_id,
                    current.id,
                    now,
                    newExpiry
                ]
            );
        }

        await client.query(
            `UPDATE payment_transactions
             SET status = 'successful',
                 verified_at = NOW(),
                 updated_at = NOW()
             WHERE id = $1`,
            [current.id]
        );

        await client.query("COMMIT");
    } catch (error) {
        await client.query("ROLLBACK");
        throw error;
    } finally {
        client.release();
    }
}

/*
 * Start subscription payment.
 * POST /api/payments/mpesa/subscription
 */
router.post("/subscription", authenticate, async (req, res) => {
    const pool = req.app.locals.pool;

    if (!pool) {
        return res.status(503).json({
            error: "Payment database is unavailable."
        });
    }

    let paymentId = null;

    try {
        const phone = normalizePhone(req.body.phone);
        const planId = String(req.body.plan_id || "");

        if (!/^[0-9a-f-]{36}$/i.test(planId)) {
            return res.status(400).json({
                error: "Select a valid subscription plan."
            });
        }

        const planResult = await pool.query(
            `SELECT id, plan_name, amount_kes, duration_days
             FROM subscription_plans
             WHERE id = $1 AND is_active = TRUE`,
            [planId]
        );

        if (!planResult.rows.length) {
            return res.status(404).json({
                error: "Subscription plan not found."
            });
        }

        const plan = planResult.rows[0];
        const amount = Math.ceil(Number(plan.amount_kes));

        if (!Number.isSafeInteger(amount) || amount < 1) {
            return res.status(400).json({
                error: "Invalid subscription amount."
            });
        }

        const inserted = await pool.query(
            `INSERT INTO payment_transactions
             (user_id, plan_id, payment_type, phone_number,
              amount_kes, currency, payment_method, status,
              created_at, updated_at)
             VALUES ($1, $2, 'subscription', $3,
                     $4, 'KES', 'mpesa', 'pending', NOW(), NOW())
             RETURNING id`,
            [req.userId, plan.id, phone, amount]
        );

        paymentId = inserted.rows[0].id;

        const config = getConfig();
        const token = await getAccessToken();
        const timestamp = getTimestamp();

        const password = Buffer.from(
            config.shortcode + config.passkey + timestamp
        ).toString("base64");

        const response = await fetch(
            `${BASE_URL}/mpesa/stkpush/v1/processrequest`,
            {
                method: "POST",
                headers: {
                    Authorization: `Bearer ${token}`,
                    "Content-Type": "application/json"
                },
                body: JSON.stringify({
                    BusinessShortCode: config.shortcode,
                    Password: password,
                    Timestamp: timestamp,
                    TransactionType:
                        process.env.MPESA_TRANSACTION_TYPE ||
                        "CustomerBuyGoodsOnline",
                    Amount: amount,
                    PartyA: phone,
                    PartyB: config.shortcode,
                    PhoneNumber: phone,
                    CallBackURL: config.callbackUrl,
                    AccountReference: "EDUHUB",
                    TransactionDesc: "EduHub subscription"
                })
            }
        );

        const stkData = await response.json();

        if (
            !response.ok ||
            String(stkData.ResponseCode) !== "0" ||
            !stkData.CheckoutRequestID
        ) {
            await pool.query(
                `UPDATE payment_transactions
                 SET status = 'failed',
                     result_description = $1,
                     updated_at = NOW()
                 WHERE id = $2`,
                [
                    stkData.errorMessage ||
                    stkData.ResponseDescription ||
                    "M-Pesa could not initiate payment.",
                    paymentId
                ]
            );

            return res.status(502).json({
                error:
                    stkData.errorMessage ||
                    stkData.ResponseDescription ||
                    "M-Pesa could not initiate payment."
            });
        }

        await pool.query(
            `UPDATE payment_transactions
             SET merchant_request_id = $1,
                 checkout_request_id = $2,
                 updated_at = NOW()
             WHERE id = $3`,
            [
                stkData.MerchantRequestID,
                stkData.CheckoutRequestID,
                paymentId
            ]
        );

        return res.json({
            message: "Payment prompt sent. Complete payment on your phone.",
            payment_id: paymentId,
            amount_kes: amount,
            plan: plan.plan_name,
            status: "pending"
        });
    } catch (error) {
        console.error("STK initiation error:", error.message);

        if (paymentId) {
            await pool.query(
                `UPDATE payment_transactions
                 SET status = 'failed',
                     result_description = $1,
                     updated_at = NOW()
                 WHERE id = $2 AND status = 'pending'`,
                ["STK initiation failed.", paymentId]
            ).catch(() => {});
        }

        return res.status(500).json({
            error: error.message.includes("valid Kenyan")
                ? error.message
                : "Could not start M-Pesa payment. Please try again."
        });
    }
});

/*
 * Safaricom payment callback.
 * POST /api/payments/mpesa/callback
 */
router.post("/callback", async (req, res) => {
    const pool = req.app.locals.pool;
    let payment = null;

    // Respond promptly to Safaricom.
    res.status(200).json({
        ResultCode: 0,
        ResultDesc: "Accepted"
    });

    if (!pool) return;

    const callback = req.body?.Body?.stkCallback;

    if (!callback?.CheckoutRequestID) return;

    try {
        const result = await pool.query(
            `SELECT *
             FROM payment_transactions
             WHERE checkout_request_id = $1
             LIMIT 1`,
            [callback.CheckoutRequestID]
        );

        if (!result.rows.length) return;

        payment = result.rows[0];

        if (payment.status === "successful") return;

        const items = getCallbackItems(req.body);

        if (Number(callback.ResultCode) !== 0) {
            const failedStatus =
                Number(callback.ResultCode) === 1032
                    ? "cancelled"
                    : "failed";

            await pool.query(
                `UPDATE payment_transactions
                 SET status = $1,
                     result_code = $2,
                     result_description = $3,
                     callback_payload = $4,
                     updated_at = NOW()
                 WHERE id = $5 AND status = 'pending'`,
                [
                    failedStatus,
                    String(callback.ResultCode),
                    callback.ResultDesc || "Payment was not completed.",
                    req.body,
                    payment.id
                ]
            );

            await pool.query(
                `INSERT INTO payment_verification_logs
                 (payment_id, checkout_request_id,
                  verification_status, verification_response,
                  verified_by, created_at)
                 VALUES ($1, $2, $3, $4, 'safaricom_callback', NOW())`,
                [
                    payment.id,
                    callback.CheckoutRequestID,
                    failedStatus,
                    req.body
                ]
            );

            return;
        }

        // Confirm success directly with Safaricom.
        const verification = await queryStkStatus(
            callback.CheckoutRequestID
        );

        const verified =
            String(verification.ResponseCode) === "0" &&
            String(verification.ResultCode) === "0";

        if (!verified) {
            await pool.query(
                `INSERT INTO payment_verification_logs
                 (payment_id, checkout_request_id,
                  verification_status, verification_response,
                  verified_by, created_at)
                 VALUES ($1, $2, 'verification_pending', $3,
                         'daraja_query', NOW())`,
                [
                    payment.id,
                    callback.CheckoutRequestID,
                    verification
                ]
            );

            return;
        }

        const callbackAmount = Number(items.Amount);
        const callbackPhone = normalizePhone(items.PhoneNumber);
        const receipt = String(items.MpesaReceiptNumber || "");

        if (
            !Number.isFinite(callbackAmount) ||
            callbackAmount !== Number(payment.amount_kes)
        ) {
            throw new Error("Payment amount does not match.");
        }

        if (callbackPhone !== payment.phone_number) {
            throw new Error("Payment phone number does not match.");
        }

        if (!receipt) {
            throw new Error("M-Pesa receipt number is missing.");
        }

        const client = await pool.connect();

        try {
            await client.query("BEGIN");

            const locked = await client.query(
                `SELECT *
                 FROM payment_transactions
                 WHERE id = $1
                 FOR UPDATE`,
                [payment.id]
            );

            if (
                !locked.rows.length ||
                locked.rows[0].status === "successful"
            ) {
                await client.query("COMMIT");
                return;
            }

            await client.query(
                `UPDATE payment_transactions
                 SET mpesa_receipt_number = $1,
                     result_code = '0',
                     result_description = $2,
                     callback_payload = $3,
                     updated_at = NOW()
                 WHERE id = $4`,
                [
                    receipt,
                    callback.ResultDesc || "Payment verified.",
                    req.body,
                    payment.id
                ]
            );

            await client.query("COMMIT");
        } catch (error) {
            await client.query("ROLLBACK");
            throw error;
        } finally {
            client.release();
        }

        await activateSubscription(pool, payment);

        await pool.query(
            `INSERT INTO payment_verification_logs
             (payment_id, checkout_request_id,
              verification_status, verification_response,
              verified_by, created_at)
             VALUES ($1, $2, 'verified', $3,
                     'daraja_query', NOW())`,
            [
                payment.id,
                callback.CheckoutRequestID,
                verification
            ]
        );
    } catch (error) {
        console.error("M-Pesa callback error:", error.message);

        try {
            await pool.query(
                `INSERT INTO payment_verification_logs
                 (payment_id, checkout_request_id,
                  verification_status, verification_response,
                  verified_by, created_at)
                 VALUES ($1, $2, 'verification_error', $3,
                         'backend', NOW())`,
                [
                    payment ? payment.id : null,
                    callback.CheckoutRequestID,
                    { error: error.message }
                ]
            );
        } catch (logError) {
            console.error("Payment logging error:", logError.message);
        }
    }
});

/*
 * Check payment status.
 * GET /api/payments/mpesa/status/:paymentId
 */
router.get("/status/:paymentId", authenticate, async (req, res) => {
    try {
        const result = await req.app.locals.pool.query(
            `SELECT
                p.id,
                p.amount_kes,
                p.status,
                p.mpesa_receipt_number,
                p.created_at,
                s.status AS subscription_status,
                s.expires_at
             FROM payment_transactions p
             LEFT JOIN student_subscriptions s
               ON s.payment_id = p.id
             WHERE p.id = $1
               AND p.user_id = $2`,
            [req.params.paymentId, req.userId]
        );

        if (!result.rows.length) {
            return res.status(404).json({
                error: "Payment not found."
            });
        }

        return res.json(result.rows[0]);
    } catch (error) {
        console.error("Payment status error:", error.message);

        return res.status(500).json({
            error: "Could not retrieve payment status."
        });
    }
});

module.exports = router;
                
     
