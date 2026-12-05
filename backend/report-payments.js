"use strict";

const express = require("express");
const crypto = require("crypto");

const router = express.Router();

/* =========================================
   CONFIGURATION
========================================= */

function getConfig() {
    const required = [
        "MPESA_SHORTCODE",
        "MPESA_CONSUMER_KEY",
        "MPESA_CONSUMER_SECRET",
        "MPESA_PASSKEY"
    ];

    const missing = required.filter(
        key => !process.env[key]
    );

    if (missing.length) {
        throw new Error(
            "Missing M-Pesa configuration: " +
            missing.join(", ")
        );
    }

    const environment =
        (process.env.MPESA_ENV || "production").toLowerCase();

    const baseUrl = environment === "sandbox"
        ? "https://sandbox.safaricom.co.ke"
        : "https://api.safaricom.co.ke";

    return {
        baseUrl,
        shortcode: process.env.MPESA_SHORTCODE,
        consumerKey: process.env.MPESA_CONSUMER_KEY,
        consumerSecret: process.env.MPESA_CONSUMER_SECRET,
        passkey: process.env.MPESA_PASSKEY,
        transactionType:
            process.env.MPESA_TRANSACTION_TYPE ||
            "CustomerBuyGoodsOnline",
        callbackUrl:
            process.env.MPESA_REPORT_CALLBACK_URL ||
            "https://eduhub-kenya.onrender.com/api/reports/payments/callback"
    };
}

/* =========================================
   DATABASE
========================================= */

function getPool(req) {
    const pool = req.app.locals.pool;

    if (!pool) {
        throw new Error("Database is unavailable.");
    }

    return pool;
}

/* =========================================
   PHONE NUMBER NORMALIZATION
========================================= */

function normalizePhone(value) {
    if (value === undefined || value === null) {
        throw new Error("M-Pesa phone number is required.");
    }

    let phone = String(value).replace(/\s+/g, "");

    if (/^0[17]\d{8}$/.test(phone)) {
        phone = "254" + phone.substring(1);
    }

    if (!/^254[17]\d{8}$/.test(phone)) {
        throw new Error(
            "Enter a valid Kenyan M-Pesa phone number."
        );
    }

    return phone;
}

/* =========================================
   REPORT ACCESS TOKEN VERIFICATION
========================================= */

function verifyAccessToken(rawToken, storedHash) {
    if (!rawToken || !storedHash) {
        return false;
    }

    const suppliedHash = crypto
        .createHash("sha256")
        .update(rawToken)
        .digest("hex");

    const supplied = Buffer.from(suppliedHash, "hex");
    const stored = Buffer.from(String(storedHash), "hex");

    if (supplied.length !== stored.length) {
        return false;
    }

    return crypto.timingSafeEqual(supplied, stored);
}

async function authorizeReport(pool, reportId, req) {
    const token = req.get("X-Report-Access-Token");

    if (!token) {
        return null;
    }

    const result = await pool.query(
        `SELECT id, status, amount_kes, pdf_data,
                access_token_hash
         FROM report_requests
         WHERE id = $1
         LIMIT 1`,
        [reportId]
    );

    if (!result.rows.length) {
        return null;
    }

    const report = result.rows[0];

    if (
        !verifyAccessToken(
            token,
            report.access_token_hash
        )
    ) {
        return null;
    }

    return report;
}

/* =========================================
   TIMESTAMP
========================================= */

function getTimestamp() {
    const now = new Date();

    const parts = new Intl.DateTimeFormat(
        "en-GB",
        {
            timeZone: "Africa/Nairobi",
            year: "numeric",
            month: "2-digit",
            day: "2-digit",
            hour: "2-digit",
            minute: "2-digit",
            second: "2-digit",
            hourCycle: "h23"
        }
    ).formatToParts(now);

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
   SAFARICOM HTTP REQUEST
========================================= */

async function fetchSafaricom(url, options) {
    const response = await fetch(
        url,
        {
            ...options,
            signal: AbortSignal.timeout(25000)
        }
    );

    const text = await response.text();

    let data;

    try {
        data = JSON.parse(text);
    } catch (_) {
        throw new Error(
            "Safaricom returned an invalid response."
        );
    }

    if (!response.ok) {
        throw new Error(
            data.errorMessage ||
            data.ResponseDescription ||
            "Safaricom request failed."
        );
    }

    return data;
}

/* =========================================
   GET SAFARICOM OAUTH TOKEN
========================================= */

async function getAccessToken(config) {
    const credentials = Buffer.from(
        config.consumerKey + ":" + config.consumerSecret
    ).toString("base64");

    const data = await fetchSafaricom(
        config.baseUrl +
        "/oauth/v1/generate?grant_type=client_credentials",
        {
            method: "GET",
            headers: {
                Authorization: "Basic " + credentials
            }
        }
    );

    if (!data.access_token) {
        throw new Error(
            "Safaricom authentication failed."
        );
    }

    return data.access_token;
}

/* =========================================
   STK PASSWORD
========================================= */

function createPassword(config, timestamp) {
    return Buffer.from(
        config.shortcode +
        config.passkey +
        timestamp
    ).toString("base64");
}

/* =========================================
   INITIATE STK PUSH
========================================= */

async function initiateSTK(
    config,
    accessToken,
    phone,
    amount,
    reportId
) {
    const timestamp = getTimestamp();

    const password = createPassword(
        config,
        timestamp
    );

    const payload = {
        BusinessShortCode: config.shortcode,
        Password: password,
        Timestamp: timestamp,
        TransactionType: config.transactionType,
        Amount: amount,
        PartyA: phone,
        PartyB: config.shortcode,
        PhoneNumber: phone,
        CallBackURL: config.callbackUrl,
        AccountReference: "EDUHUB-REPORT",
        TransactionDesc: "Academic Report " +
            String(reportId).substring(0, 12)
    };

    return await fetchSafaricom(
        config.baseUrl +
        "/mpesa/stkpush/v1/processrequest",
        {
            method: "POST",
            headers: {
                Authorization: "Bearer " + accessToken,
                "Content-Type": "application/json"
            },
            body: JSON.stringify(payload)
        }
    );
}

/* =========================================
   QUERY SAFARICOM STK TRANSACTION
========================================= */

async function querySafaricomPayment(
    config,
    accessToken,
    checkoutRequestId
) {
    const timestamp = getTimestamp();

    const password = createPassword(
        config,
        timestamp
    );

    return await fetchSafaricom(
        config.baseUrl +
        "/mpesa/stkpushquery/v1/query",
        {
            method: "POST",
            headers: {
                Authorization: "Bearer " + accessToken,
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
}

/* =========================================
   CALLBACK METADATA
========================================= */

function getCallbackItems(callback) {
    const metadata =
        callback.CallbackMetadata &&
        callback.CallbackMetadata.Item
            ? callback.CallbackMetadata.Item
            : [];

    const result = {};

    for (const item of metadata) {
        result[item.Name] = item.Value;
    }

    return result;
}

/* =========================================
   SAFE UUID VALIDATION
========================================= */

function isUUID(value) {
    return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
        .test(String(value));
}

/* =========================================
   INITIATE REPORT PAYMENT
   POST /:reportId/stk
========================================= */

router.post("/:reportId/stk", async (req, res) => {
    const reportId = req.params.reportId;

    if (!isUUID(reportId)) {
        return res.status(400).json({
            error: "Invalid report ID."
        });
    }

    let pool;
    let client;
    let payment;

    try {
        pool = getPool(req);

        const report = await authorizeReport(
            pool,
            reportId,
            req
        );

        if (!report) {
            return res.status(401).json({
                error: "Invalid or missing report access token."
            });
        }

        if (
            report.status === "paid" ||
            report.status === "completed"
        ) {
            return res.status(409).json({
                error: "This report has already been paid.",
                payment_status: "successful",
                download_unlocked: true
            });
        }

        if (report.status !== "awaiting_payment") {
            return res.status(400).json({
                error: "Prepare the PDF before initiating payment.",
                report_status: report.status
            });
        }

        if (!report.pdf_data) {
            return res.status(400).json({
                error: "The complete PDF has not been prepared."
            });
        }

        const amount = Number(report.amount_kes);

        if (
            !Number.isSafeInteger(amount) ||
            amount <= 0
        ) {
            return res.status(400).json({
                error: "Invalid report payment amount."
            });
        }

        const phone = normalizePhone(
            req.body.phone ||
            req.body.phone_number
        );

        /*
         * Lock the report while checking for an existing
         * pending payment. This prevents concurrent requests
         * from creating duplicate pending payments.
         */

        client = await pool.connect();

        await client.query("BEGIN");

        await client.query(
            `SELECT pg_advisory_xact_lock(
                hashtext($1)
            )`,
            [reportId]
        );

        const existing = await client.query(
            `SELECT id, status, checkout_request_id
             FROM report_payments
             WHERE report_id = $1
               AND status = 'pending'
             ORDER BY created_at DESC
             LIMIT 1`,
            [reportId]
        );

        if (existing.rows.length) {
            await client.query("COMMIT");

            return res.json({
                payment_id: existing.rows[0].id,
                payment_status: "pending",
                message:
                    "An existing payment request is still pending. No duplicate STK Push was sent."
            });
        }

        const inserted = await client.query(
            `INSERT INTO report_payments (
                report_id,
                phone_number,
                amount_kes,
                currency,
                payment_method,
                status
            )
            VALUES ($1, $2, $3, 'KES', 'mpesa', 'pending')
            RETURNING id, amount_kes, status`,
            [
                reportId,
                phone,
                amount
            ]
        );

        payment = inserted.rows[0];

        await client.query("COMMIT");

        client.release();
        client = null;

        /*
         * Safaricom request happens after the database
         * transaction has been committed.
         */

        const config = getConfig();

        const accessToken = await getAccessToken(config);

        const stkResponse = await initiateSTK(
            config,
            accessToken,
            phone,
            amount,
            reportId
        );

        if (
            String(stkResponse.ResponseCode) !== "0" ||
            !stkResponse.CheckoutRequestID
        ) {
            await pool.query(
                `UPDATE report_payments
                 SET status = 'failed',
                     result_code = $1,
                     result_description = $2,
                     updated_at = NOW()
                 WHERE id = $3
                   AND status = 'pending'`,
                [
                    String(stkResponse.ResponseCode || ""),
                    stkResponse.ResponseDescription ||
                        stkResponse.errorMessage ||
                        "Safaricom rejected the STK request.",
                    payment.id
                ]
            );

            return res.status(502).json({
                error:
                    stkResponse.errorMessage ||
                    stkResponse.ResponseDescription ||
                    "Safaricom did not accept the STK request.",
                payment_status: "failed"
            });
        }

        await pool.query(
            `UPDATE report_payments
             SET merchant_request_id = $1,
                 checkout_request_id = $2,
                 updated_at = NOW()
             WHERE id = $3`,
            [
                stkResponse.MerchantRequestID,
                stkResponse.CheckoutRequestID,
                payment.id
            ]
        );

        return res.json({
            success: true,
            payment_id: payment.id,
            payment_status: "pending",
            amount_kes: amount,
            checkout_request_id:
                stkResponse.CheckoutRequestID,
            message:
                "M-Pesa payment prompt sent. Check your phone."
        });

    } catch (error) {
        console.error(
            "Report STK error:",
            error.message
        );

        /*
         * If Safaricom timed out after accepting the request,
         * the outcome may be uncertain. Keep the payment pending
         * rather than automatically creating another charge.
         */

        if (payment && pool) {
            return res.status(202).json({
                success: false,
                payment_id: payment.id,
                payment_status: "pending",
                message:
                    "The payment request was created, but its Safaricom response could not be confirmed. Do not initiate another payment yet."
            });
        }

        return res.status(500).json({
            error: error.message ||
                "Unable to initiate report payment."
        });

    } finally {
        if (client) {
            try {
                await client.query("ROLLBACK");
            } catch (_) {}

            client.release();
        }
    }
});

/* =========================================
   SAFARICOM PAYMENT CALLBACK
   POST /callback
========================================= */

router.post("/callback", async (req, res) => {
    const pool = req.app.locals.pool;

    if (!pool) {
        return res.status(503).json({
            ResultCode: 1,
            ResultDesc: "Database unavailable."
        });
    }

    const callback =
        req.body &&
        req.body.Body &&
        req.body.Body.stkCallback;

    if (!callback) {
        return res.status(400).json({
            ResultCode: 1,
            ResultDesc: "Invalid callback structure."
        });
    }

    const checkoutRequestId =
        callback.CheckoutRequestID;

    if (!checkoutRequestId) {
        return res.status(400).json({
            ResultCode: 1,
            ResultDesc: "Missing checkout request ID."
        });
    }

    let client;

    try {
        const lookup = await pool.query(
            `SELECT *
             FROM report_payments
             WHERE checkout_request_id = $1
             LIMIT 1`,
            [checkoutRequestId]
        );

        if (!lookup.rows.length) {
            return res.status(200).json({
                ResultCode: 0,
                ResultDesc: "Callback received."
            });
        }

        const payment = lookup.rows[0];

        if (payment.status === "successful") {
            return res.status(200).json({
                ResultCode: 0,
                ResultDesc: "Payment already confirmed."
            });
        }

        const resultCode = String(
            callback.ResultCode
        );

        /*
         * Handle unsuccessful customer transactions.
         */

        if (resultCode !== "0") {
            await pool.query(
                `UPDATE report_payments
                 SET status = 'failed',
                     result_code = $1,
                     result_description = $2,
                     callback_payload = $3,
                     updated_at = NOW()
                 WHERE id = $4
                   AND status = 'pending'`,
                [
                    resultCode,
                    callback.ResultDesc ||
                        "M-Pesa payment was not completed.",
                    JSON.stringify(req.body),
                    payment.id
                ]
            );

            return res.status(200).json({
                ResultCode: 0,
                ResultDesc: "Payment failure recorded."
            });
        }

        const items = getCallbackItems(callback);

        const amount = Number(items.Amount);

        const phone = normalizePhone(
            items.PhoneNumber
        );

        const receipt = String(
            items.MpesaReceiptNumber || ""
        );

        if (
            !Number.isSafeInteger(amount) ||
            amount !== Number(payment.amount_kes) ||
            phone !== payment.phone_number ||
            !receipt
        ) {
            console.error(
                "Report payment callback mismatch:",
                payment.id
            );

            return res.status(200).json({
                ResultCode: 0,
                ResultDesc:
                    "Callback received but payment details require verification."
            });
        }

        /*
         * Independently query Safaricom before marking
         * the report as paid.
         */

        const config = getConfig();

        const accessToken = await getAccessToken(config);

        const queryResult = await querySafaricomPayment(
            config,
            accessToken,
            checkoutRequestId
        );

        if (
            String(queryResult.ResponseCode) !== "0" ||
            String(queryResult.ResultCode) !== "0"
        ) {
            console.error(
                "Safaricom STK verification unsuccessful:",
                queryResult.ResultDesc
            );

            return res.status(200).json({
                ResultCode: 0,
                ResultDesc:
                    "Payment callback received. Independent verification is not yet successful."
            });
        }

        /*
         * Recheck the report and payment inside a transaction.
         */

        client = await pool.connect();

        await client.query("BEGIN");

        const lockedPayment = await client.query(
            `SELECT *
             FROM report_payments
             WHERE id = $1
             FOR UPDATE`,
            [payment.id]
        );

        if (!lockedPayment.rows.length) {
            await client.query("ROLLBACK");

            return res.status(200).json({
                ResultCode: 0,
                ResultDesc: "Payment record unavailable."
            });
        }

        if (
            lockedPayment.rows[0].status === "successful"
        ) {
            await client.query("COMMIT");

            return res.status(200).json({
                ResultCode: 0,
                ResultDesc: "Payment already confirmed."
            });
        }

        const lockedReport = await client.query(
            `SELECT id, status, amount_kes, pdf_data
             FROM report_requests
             WHERE id = $1
             FOR UPDATE`,
            [payment.report_id]
        );

        if (!lockedReport.rows.length) {
            throw new Error("Report record not found.");
        }

        const report = lockedReport.rows[0];

        if (
            Number(report.amount_kes) !== amount ||
            !report.pdf_data ||
            !["awaiting_payment", "paid", "completed"]
                .includes(report.status)
        ) {
            throw new Error(
                "Report details do not match the payment."
            );
        }
        await client.query(
            `UPDATE report_payments
             SET status = 'successful',
                 mpesa_receipt_number = $1,
                 result_code = $2,
                 result_description = $3,
                 callback_payload = $4,
                 verification_response = $5,
                 verified_at = NOW(),
                 updated_at = NOW()
             WHERE id = $6`,
            [
                receipt,
                resultCode,
                callback.ResultDesc || "Payment successful.",
                JSON.stringify(req.body),
                JSON.stringify(queryResult),
                payment.id
            ]
        );
        await client.query(
            `UPDATE report_requests
             SET status = 'paid'
             WHERE id = $1
               AND status = 'awaiting_payment'`,
            [payment.report_id]
        );

        await client.query("COMMIT");

        return res.status(200).json({
            ResultCode: 0,
            ResultDesc: "Payment verified and report unlocked."
        });

    } catch (error) {
        if (client) {
            try {
                await client.query("ROLLBACK");
            } catch (_) {}
        }

        console.error(
            "Report payment callback error:",
            error.message );

        return res.status(500).json({
            ResultCode: 1,
            ResultDesc: "Payment verification is pending."
        });

    } finally {
        if (client) {
            client.release();
        }
    }
});

/* =========================================
   CHECK PAYMENT STATUS
   GET /:paymentId/status
========================================= */

router.get("/:paymentId/status", async (req, res) => {
    const paymentId = req.params.paymentId;
            if (!isUUID(paymentId)) {
        return res.status(400).json({
            error: "Invalid payment ID."
        });
    }

    try {
        const pool = getPool(req);

        const result = await pool.query(
            `SELECT
                p.id,
                p.report_id,
                p.amount_kes,
                p.status AS payment_status,
                p.mpesa_receipt_number,
                r.status AS report_status,
                r.access_token_hash
             FROM report_payments p
             JOIN report_requests r
               ON r.id = p.report_id
             WHERE p.id = $1LIMIT 1`,
            [paymentId]
        );

        if (!result.rows.length) {
            return res.status(404).json({
                error: "Payment record not found."
            });
        }

        const payment = result.rows[0];

        const token = req.get(
            "X-Report-Access-Token"
        );

        if (
            !verifyAccessToken(
                token,
                payment.access_token_hash
            )
        ) {
            return res.status(401).json({
                error: "Invalid report access token."
            });
        }
        const unlocked = [
            "paid",
            "completed"
        ].includes(payment.report_status);

        return res.json({
            success: true,
            payment_id: payment.id,
            report_id: payment.report_id,
            payment_status: payment.payment_status,
            report_status: payment.report_status,
            amount_kes: Number(payment.amount_kes),
            receipt_number:
                payment.payment_status === "successful"
                    ? payment.mpesa_receipt_number
                    : null,
            download_unlocked: unlocked
        });

    } catch (error) {
        console.error("Payment status error:",
            error.message
        );

        return res.status(500).json({
            error: "Unable to check payment status."
        });
    }
});

/* =========================================
   EXPORT ROUTER
========================================= */

module.exports = router;
