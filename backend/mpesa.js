const express = require("express");
const jwt = require("jsonwebtoken");

const router = express.Router();

const BASE_URL = "https://api.safaricom.co.ke";

/* =========================================
   CONFIGURATION
========================================= */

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

    const callbackUrl =
        process.env.MPESA_CALLBACK_URL ||
        "https://eduhub-kenya.onrender.com/api/payments/mpesa/callback";

    if (!callbackUrl.startsWith("https://")) {
        throw new Error("M-Pesa callback URL must use HTTPS.");
    }

    return {
        shortcode: process.env.MPESA_SHORTCODE,
        consumerKey: process.env.MPESA_CONSUMER_KEY,
        consumerSecret: process.env.MPESA_CONSUMER_SECRET,
        passkey: process.env.MPESA_PASSKEY,
        callbackUrl,
        transactionType:
            process.env.MPESA_TRANSACTION_TYPE ||
            "CustomerBuyGoodsOnline"
    };
}

/* =========================================
   PHONE NUMBER VALIDATION
========================================= */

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

/* =========================================
   SAFARICOM TIMESTAMP
   Kenya time: Africa/Nairobi
========================================= */

function getTimestamp() {
    const parts = new Intl.DateTimeFormat("en-GB", {
        timeZone: "Africa/Nairobi",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        hourCycle: "h23"
    }).formatToParts(new Date());

    const values = {};

    for (const part of parts) {
        values[part.type] = part.value;
    }

    return (
        values.year +
        values.month +
        values.day +
        values.hour +
        values.minute +
        values.second
    );
}

/* =========================================
   SAFARICOM ACCESS TOKEN
========================================= */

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
            },
            signal: AbortSignal.timeout(20000)
        }
    );

    const data = await response.json();

    if (!response.ok || !data.access_token) {
        console.error("M-Pesa authentication response:", data);
        throw new Error("M-Pesa authentication failed.");
    }

    return data.access_token;
}

/* =========================================
   AUTHENTICATION
========================================= */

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

        const decoded = jwt.verify(
            token,
            process.env.JWT_SECRET,
            { issuer: "eduhub-kenya" }
        );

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

/* =========================================
   CALLBACK METADATA
========================================= */

function getCallbackItems(callback) {
    const items =
        callback?.Body?.stkCallback?.CallbackMetadata?.Item || [];

    const result = {};

    for (const item of items) {
        if (item && item.Name) {
            result[item.Name] = item.Value;
        }
    }

    return result;
}

/* =========================================
   PAYMENT FAILURE HANDLING
========================================= */

async function processFailedCallback(pool, payment, callback, payload) {
    const failedStatus =
        Number(callback.ResultCode) === 1032
            ? "cancelled"
            : "failed";

    const client = await pool.connect();

    try {
        await client.query("BEGIN");

        const locked = await client.query(
            `SELECT id, status
             FROM payment_transactions
             WHERE id = $1
             FOR UPDATE`,
            [payment.id]
        );

        if (
            !locked.rows.length ||
            locked.rows[0].status !== "pending"
        ) {
            await client.query("COMMIT");
            return;
        }

        await client.query(
            `UPDATE payment_transactions
             SET status = $1,
                 result_code = $2,
                 result_description = $3,
                 callback_payload = $4,
                 updated_at = NOW()
             WHERE id = $5`,
            [
                failedStatus,
                String(callback.ResultCode),
                callback.ResultDesc ||
                    "Payment was not completed.",
                payload,
                payment.id
            ]
        );

        await client.query(
            `INSERT INTO payment_verification_logs
             (payment_id, checkout_request_id,
              verification_status, verification_response,
              verified_by, created_at)
             VALUES ($1, $2, $3, $4,
                     'safaricom_callback', NOW())`,
            [
                payment.id,
                callback.CheckoutRequestID,
                failedStatus,
                payload
            ]
        );

        await client.query("COMMIT");
    } catch (error) {
        await client.query("ROLLBACK");
        throw error;
    } finally {
        client.release();
    }
}

/* =========================================
   SUCCESSFUL PAYMENT AND SUBSCRIPTION
   Both are processed atomically.
========================================= */

async function processSuccessfulCallback(
    pool,
    payment,
    callback,
    items,
    payload
) {
    const amount = Number(items.Amount);
    const phone = normalizePhone(items.PhoneNumber);
    const receipt = String(
        items.MpesaReceiptNumber || ""
    ).trim();

    if (!Number.isSafeInteger(amount) || amount < 1) {
        throw new Error("Invalid payment amount in callback.");
    }

    if (!phone) {
        throw new Error("Invalid phone number in callback.");
    }

    if (!receipt) {
        throw new Error("M-Pesa receipt number is missing.");
    }

    const client = await pool.connect();

    try {
        await client.query("BEGIN");

        // Lock the payment to prevent duplicate callback processing.
        const paymentResult = await client.query(
            `SELECT *
             FROM payment_transactions
             WHERE id = $1
             FOR UPDATE`,
            [payment.id]
        );

        if (!paymentResult.rows.length) {
            throw new Error("Payment transaction not found.");
        }

        const current = paymentResult.rows[0];

        // Safaricom can send duplicate callbacks.
        if (current.status === "successful") {
            await client.query("COMMIT");
            return;
        }

        // Never activate a payment that is no longer pending.
        if (current.status !== "pending") {
            await client.query("COMMIT");
            return;
        }

        // Verify callback details against the original transaction.
        if (
            Number(current.amount_kes) !== amount ||
            normalizePhone(current.phone_number) !== phone
        ) {
            throw new Error(
                "Callback amount or phone number does not match."
            );
        }

        if (!current.user_id || !current.plan_id) {
            throw new Error("Payment record is incomplete.");
        }

        // Prevent simultaneous renewals for the same student and plan.
        await client.query(
            `SELECT pg_advisory_xact_lock(
                hashtext($1),
                hashtext($2)
            )`,
            [
                String(current.user_id),
                String(current.plan_id)
            ]
        );

        // Confirm that the purchased plan is still active.
        const planResult = await client.query(
            `SELECT id, duration_days
             FROM subscription_plans
             WHERE id = $1
               AND is_active = TRUE`,
            [current.plan_id]
        );

        if (!planResult.rows.length) {
            throw new Error("Subscription plan is unavailable.");
        }

        const plan = planResult.rows[0];
        const durationDays = Number(plan.duration_days);

        if (
            !Number.isSafeInteger(durationDays) ||
            durationDays < 1
        ) {
            throw new Error("Invalid subscription duration.");
        }

        const now = new Date();

        // Find an existing active subscription.
        const existingResult = await client.query(
            `SELECT id, expires_at
             FROM student_subscriptions
             WHERE user_id = $1
               AND plan_id = $2
               AND status = 'active'
             ORDER BY expires_at DESC
             LIMIT 1
             FOR UPDATE`,
            [
                current.user_id,
                current.plan_id
            ]
        );

        let subscriptionId;
        let previousExpiry = null;
        let newExpiry;

        if (existingResult.rows.length > 0) {
            // Renew the existing subscription.
            const subscription = existingResult.rows[0];

            previousExpiry = subscription.expires_at;

            const existingExpiry = previousExpiry
                ? new Date(previousExpiry)
                : now;

            const startFrom =
                existingExpiry > now
                    ? existingExpiry
                    : now;

            newExpiry = new Date(
                startFrom.getTime() +
                durationDays * 24 * 60 * 60 * 1000
            );

            await client.query(
                `UPDATE student_subscriptions
                 SET payment_id = $1,
                     expires_at = $2,
                     status = 'active',
                     updated_at = NOW()
                 WHERE id = $3`,
                [
                    current.id,
                    newExpiry,
                    subscription.id
                ]
            );

            subscriptionId = subscription.id;

            // Preserve the renewal history.
            await client.query(
                `INSERT INTO subscription_renewals
                 (
                    subscription_id,
                    payment_id,
                    previous_expiry,
                    new_expiry
                 )
                 VALUES ($1, $2, $3, $4)`,
                [
                    subscriptionId,
                    current.id,
                    previousExpiry,
                    newExpiry
                ]
            );

        } else {
            // Create a new subscription.
            newExpiry = new Date(
                now.getTime() +
                durationDays * 24 * 60 * 60 * 1000
            );

            const insertedSubscription = await client.query(
                `INSERT INTO student_subscriptions
                 (
                    user_id,
                    plan_id,
                    payment_id,
                    status,
                    started_at,
                    expires_at,
                    auto_renew,
                    created_at,
                    updated_at
                 )
                 VALUES (
                    $1, $2, $3, 'active',
                    $4, $5, FALSE, NOW(), NOW()
                 )
                 RETURNING id`,
                [
                    current.user_id,
                    current.plan_id,
                    current.id,
                    now,
                    newExpiry
                ]
            );

            subscriptionId = insertedSubscription.rows[0].id;
        }

        // Mark the payment successful.
        // This is committed together with subscription activation.
        await client.query(
            `UPDATE payment_transactions
             SET status = 'successful',
                 mpesa_receipt_number = $1,
                 result_code = '0',
                 result_description = $2,
                 callback_payload = $3,
                 verified_at = NOW(),
                 updated_at = NOW()
             WHERE id = $4`,
            [
                receipt,
                callback.ResultDesc || "Payment successful.",
                JSON.stringify(payload),
                current.id
            ]
        );

        // Record the payment verification event.
        await client.query(
            `INSERT INTO payment_verification_logs
             (
                payment_id,
                checkout_request_id,
                verification_status,
                verification_response,
                verified_by,
                created_at
             )
             VALUES ($1, $2, 'verified', $3, 'safaricom_callback', NOW())`,
            [
                current.id,
                callback.CheckoutRequestID,
                JSON.stringify(payload)
            ]
        );

        await client.query("COMMIT");

        console.log(
            "EduHub subscription activated:",
            subscriptionId
        );

    } catch (error) {
        await client.query("ROLLBACK");
        throw error;

    } finally {
        client.release();
    }
}
   


/* =========================================
   START SUBSCRIPTION PAYMENT
   POST /api/payments/mpesa/subscription
========================================= */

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
             WHERE id = $1
               AND is_active = TRUE`,
            [planId]
        );

        if (!planResult.rows.length) {
            return res.status(404).json({
                error: "Subscription plan not found."
            });
        }

        const plan = planResult.rows[0];
        const amount = Math.round(Number(plan.amount_kes));

        if (!Number.isSafeInteger(amount) || amount < 1) {
            return res.status(400).json({
                error: "Invalid subscription amount."
            });
        }

        const config = getConfig();

        const inserted = await pool.query(
            `INSERT INTO payment_transactions
             (user_id, plan_id, payment_type, phone_number,
              amount_kes, currency, payment_method, status,
              created_at, updated_at)
             VALUES ($1, $2, 'subscription', $3,
                     $4, 'KES', 'mpesa', 'pending',
                     NOW(), NOW())
             RETURNING id`,
            [req.userId, plan.id, phone, amount]
        );

        paymentId = inserted.rows[0].id;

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
                    TransactionType: config.transactionType,
                    Amount: amount,
                    PartyA: phone,
                    PartyB: config.shortcode,
                    PhoneNumber: phone,
                    CallBackURL: config.callbackUrl,
                    AccountReference: "EDUHUB",
                    TransactionDesc: "EduHub subscription"
                }),
                signal: AbortSignal.timeout(30000)
            }
        );

        const stkData = await response.json();

        if (
            !response.ok ||
            String(stkData.ResponseCode) !== "0" ||
            !stkData.CheckoutRequestID
        ) {
            console.error("STK initiation response:", stkData);

            await pool.query(
                `UPDATE payment_transactions
                 SET status = 'failed',
                     result_description = $1,
                     updated_at = NOW()
                 WHERE id = $2
                   AND status = 'pending'`,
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
            message:
                "Payment prompt sent. Complete payment on your phone.",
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
                 SET result_description = $1,
                     updated_at = NOW()
                 WHERE id = $2
                   AND status = 'pending'`,
                [
                    "STK initiation could not be confirmed. Check payment status before retrying.",
                    paymentId
                ]
            ).catch(() => {});
        }

        return res.status(500).json({
            error: error.message.includes("valid Kenyan")
                ? error.message
                : "Could not confirm M-Pesa request. Check payment status before retrying."
        });
    }
});

/* =========================================
   SAFARICOM CALLBACK
   POST /api/payments/mpesa/callback
========================================= */

router.post("/callback", async (req, res) => {
    const pool = req.app.locals.pool;

    if (!pool) {
        return res.status(503).json({
            ResultCode: 1,
            ResultDesc: "Payment database unavailable."
        });
    }

    const callback = req.body?.Body?.stkCallback;

    if (!callback?.CheckoutRequestID) {
        return res.status(400).json({
            ResultCode: 1,
            ResultDesc: "Invalid callback."
        });
    }

    try {
        const result = await pool.query(
            `SELECT *
             FROM payment_transactions
             WHERE checkout_request_id = $1
             LIMIT 1`,
            [callback.CheckoutRequestID]
        );

        if (!result.rows.length) {
            console.error(
                "Unknown M-Pesa CheckoutRequestID:",
                callback.CheckoutRequestID
            );

            return res.status(200).json({
                ResultCode: 0,
                ResultDesc: "Callback received."
            });
        }

        const payment = result.rows[0];

        if (payment.status === "successful") {
            return res.status(200).json({
                ResultCode: 0,
                ResultDesc: "Payment already processed."
            });
        }

        if (Number(callback.ResultCode) !== 0) {
            await processFailedCallback(
                pool,
                payment,
                callback,
                req.body
            );
        } else {
            const items = getCallbackItems(req.body);

            await processSuccessfulCallback(
                pool,
                payment,
                callback,
                items,
                req.body
            );
        }
        return res.status(200).json({
            ResultCode: 0,
            ResultDesc: "Accepted"
        });
    } catch (error) {
        console.error(
            "M-Pesa callback processing error:",
            error.message
        );

        // Do not acknowledge a callback that could not be saved
        // or processed. This allows the sender to retry if supported.
        return res.status(500).json({
            ResultCode: 1,
            ResultDesc: "Callback processing failed."
        });
    }
});

/* =========================================
   CHECK PAYMENT STATUS
   GET /api/payments/mpesa/status/:paymentId
========================================= */

router.get(
    "/status/:paymentId",
    authenticate,
    async (req, res) => {
        const pool = req.app.locals.pool;

        if (!pool) {
            return res.status(503).json({
                error: "Payment database is unavailable."
            });
        }
        const paymentId = String(req.params.paymentId || "");

        if (!/^[0-9a-f-]{36}$/i.test(paymentId)) {
            return res.status(400).json({
                error: "Invalid payment ID."
            });
        }

        try {
            const result = await pool.query(
                `SELECT
                    p.id,
                    p.payment_type,
                    p.amount_kes,
                    p.currency,
                    p.status,
                    p.mpesa_receipt_number,
                    p.phone_number,
                    p.created_at,
                    p.verified_at,
                    s.id AS subscription_id,
                    s.status AS subscription_status,
                    s.started_at,
                    s.expires_at
                 FROM payment_transactions p
                 LEFT JOIN student_subscriptions s
                    ON s.payment_id = p.id
                 WHERE p.id = $1
                   AND p.user_id = $2
                 LIMIT 1`,
                [paymentId, req.userId]
            );

            if (!result.rows.length) {
                return res.status(404).json({
                    error: "Payment record not found."
                });
            }
            
const payment = result.rows[0];

            return res.json({
                payment_id: payment.id,
                payment_type: payment.payment_type,
                amount_kes: Number(payment.amount_kes),
                currency: payment.currency,
                status: payment.status,
                receipt_number: payment.mpesa_receipt_number,
                phone_number: payment.phone_number,
                created_at: payment.created_at,
                verified_at: payment.verified_at,
                subscription: payment.subscription_id
                    ? {
                        id: payment.subscription_id,
                        status: payment.subscription_status,
                        started_at: payment.started_at,
                        expires_at: payment.expires_at
                        }
                    : null
            });
        } catch (error) {
            console.error(
                "Payment status error:",
                error.message
            );

            return res.status(500).json({
                error: "Could not retrieve payment status."
            });
        }
    }
);

/* =========================================
   EXPORT ROUTER
========================================= */

module.exports = router;
