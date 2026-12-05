const express = require("express");
const axios = require("axios");
const crypto = require("crypto");

const router = express.Router();

const BASE_URL =
    process.env.MPESA_ENV === "sandbox"
        ? "https://sandbox.safaricom.co.ke"
        : "https://api.safaricom.co.ke";

const CALLBACK_URL =
    process.env.MPESA_REPORT_CALLBACK_URL ||
    "https://eduhub-kenya.onrender.com/api/reports/payments/callback";

// --------------------------------------------------
// DATABASE
// --------------------------------------------------

function getPool(req) {
    const pool = req.app.locals.pool;

    if (!pool) {
        throw new Error("Database connection is unavailable.");
    }

    return pool;
}

// --------------------------------------------------
// VALIDATION AND SECURITY
// --------------------------------------------------

function validUUID(value) {
    return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
        String(value || "")
    );
}

function normalizePhone(phone) {
    let value = String(phone || "").replace(/\D/g, "");

    if (value.startsWith("0")) {
        value = "254" + value.substring(1);
    } else if (value.startsWith("7") || value.startsWith("1")) {
        value = "254" + value;
    }

    if (!/^254(7|1)\d{8}$/.test(value)) {
        throw new Error("Enter a valid Kenyan phone number.");
    }

    return value;
}

function hashToken(token) {
    return crypto
        .createHash("sha256")
        .update(String(token))
        .digest("hex");
}

function safeEqual(a, b) {
    if (!a || !b) return false;

    const first = Buffer.from(String(a));
    const second = Buffer.from(String(b));

    return (
        first.length === second.length &&
        crypto.timingSafeEqual(first, second)
    );
}

function getTimestamp() {
    return new Date()
        .toISOString()
        .replace(/[-:TZ.]/g, "")
        .substring(0, 14);
}

function getPassword(timestamp) {
    const shortcode = process.env.MPESA_SHORTCODE;
    const passkey = process.env.MPESA_PASSKEY;

    if (!shortcode || !passkey) {
        throw new Error("M-Pesa configuration is incomplete.");
    }

    return Buffer.from(
        shortcode + passkey + timestamp
    ).toString("base64");
}

// --------------------------------------------------
// M-PESA AUTHENTICATION
// --------------------------------------------------

async function getMpesaAccessToken() {
    const key = process.env.MPESA_CONSUMER_KEY;
    const secret = process.env.MPESA_CONSUMER_SECRET;

    if (!key || !secret) {
        throw new Error("M-Pesa API credentials are missing.");
    }

    const auth = Buffer
        .from(`${key}:${secret}`)
        .toString("base64");

    const response = await axios.get(
        `${BASE_URL}/oauth/v1/generate?grant_type=client_credentials`,
        {
            headers: {
                Authorization: `Basic ${auth}`
            },
            timeout: 20000
        }
    );

    if (!response.data?.access_token) {
        throw new Error("Unable to authenticate with Safaricom.");
    }

    return response.data.access_token;
}

// --------------------------------------------------
// REPORT AUTHORIZATION
// --------------------------------------------------

async function authorizeReport(pool, reportId, req) {
    const token = req.get("X-Report-Access-Token");

    if (!token) {
        const error = new Error(
            "Report access token is required."
        );
        error.status = 401;
        throw error;
    }

    const result = await pool.query(
        `SELECT
            id,
            status,
            amount_kes,
            pdf_data,
            access_token_hash
         FROM report_requests
         WHERE id = $1`,
        [reportId]
    );

    if (!result.rows.length) {
        const error = new Error("Report not found.");
        error.status = 404;
        throw error;
    }

    const report = result.rows[0];

    if (
        !safeEqual(
            hashToken(token),
            report.access_token_hash
        )
    ) {
        const error = new Error(
            "Invalid report access token."
        );
        error.status = 401;
        throw error;
    }

    return report;
}

// --------------------------------------------------
// 1. INITIATE M-PESA STK PUSH
// POST /api/reports/payments/:reportId/stk
// --------------------------------------------------

router.post("/:reportId/stk", async (req, res) => {
    const pool = getPool(req);
    const reportId = req.params.reportId;

    if (!validUUID(reportId)) {
        return res.status(400).json({
            error: "Invalid report ID."
        });
    }

    let client;
    let paymentId;

    try {
        const report = await authorizeReport(
            pool,
            reportId,
            req
        );

        if (
            report.status !== "awaiting_payment" ||
            !report.pdf_data
        ) {
            return res.status(409).json({
                error: "The report is not ready for payment."
            });
        }

        const phone = normalizePhone(
            req.body?.phone ||
            req.body?.phone_number
        );

        const amount = Number(report.amount_kes);

        if (!Number.isInteger(amount) || amount <= 0) {
            throw new Error("Invalid report payment amount.");
        }

        client = await pool.connect();

        await client.query("BEGIN");

        await client.query(
            "SELECT pg_advisory_xact_lock(hashtext($1))",
            [reportId]
        );

        const existing = await client.query(
            `SELECT id, status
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
                success: true,
                payment_id: existing.rows[0].id,
                payment_status: "pending",
                message: "A payment request is already pending."
            });
        }

        const inserted = await client.query(
            `INSERT INTO report_payments
                (report_id, phone_number, amount_kes, status)
             VALUES ($1, $2, $3, 'pending')
             RETURNING id`,
            [reportId, phone, amount]
        );

        paymentId = inserted.rows[0].id;

        await client.query("COMMIT");
        client.release();
        client = null;

        const accessToken = await getMpesaAccessToken();
        const timestamp = getTimestamp();
        const shortcode = process.env.MPESA_SHORTCODE;

        if (!shortcode) {
            throw new Error("M-Pesa shortcode is missing.");
        }

        const payload = {
            BusinessShortCode: shortcode,
            Password: getPassword(timestamp),
            Timestamp: timestamp,
            TransactionType:
                process.env.MPESA_TRANSACTION_TYPE ||
                "CustomerBuyGoodsOnline",
            Amount: amount,
            PartyA: phone,
            PartyB: shortcode,
            PhoneNumber: phone,
            CallBackURL: CALLBACK_URL,
            AccountReference:
                `EDUHUB-${paymentId.substring(0, 8)}`,
            TransactionDesc: "EduHub Report Payment"
        };

        const stkResponse = await axios.post(
            `${BASE_URL}/mpesa/stkpush/v1/processrequest`,
            payload,
            {
                headers: {
                    Authorization: `Bearer ${accessToken}`,
                    "Content-Type": "application/json"
                },
                timeout: 30000
            }
        );

        const data = stkResponse.data || {};

        if (
            String(data.ResponseCode) !== "0" ||
            !data.CheckoutRequestID
        ) {
            await pool.query(
                `UPDATE report_payments
                 SET status = 'failed',
                     result_description = $2,
                     updated_at = NOW()
                 WHERE id = $1`,
                [
                    paymentId,
                    data.ResponseDescription ||
                    data.errorMessage ||
                    "Safaricom did not accept the request."
                ]
            );

            return res.status(400).json({
                error:
                    data.ResponseDescription ||
                    data.errorMessage ||
                    "M-Pesa payment request was not accepted."
            });
        }

        await pool.query(
            `UPDATE report_payments
             SET merchant_request_id = $2,
                 checkout_request_id = $3,
                 updated_at = NOW()
             WHERE id = $1`,
            [
                paymentId,
                data.MerchantRequestID,
                data.CheckoutRequestID
            ]
        );

        return res.json({
            success: true,
            payment_id: paymentId,
            payment_status: "pending",
            amount_kes: amount,
            checkout_request_id: data.CheckoutRequestID,
            message: "M-Pesa payment prompt sent."
        });

    } catch (error) {
        console.error(
            "Report STK error:",
            error.response?.data || error.message
        );

        // Do not mark a request failed merely because
        // the network timed out. Safaricom may have
        // received the request.

        return res.status(error.status || 500).json({
            error:
                error.response?.data?.errorMessage ||
                error.message ||
                "Unable to initiate report payment."
        });

    } finally {
        if (client) {
            try {
                client.release();
            } catch (_) {}
        }
    }
});

// --------------------------------------------------
// 2. SAFARICOM PAYMENT CALLBACK
// POST /api/reports/payments/callback
// --------------------------------------------------

router.post("/callback", async (req, res) => {
    const pool = getPool(req);

    try {
        const callback = req.body?.Body?.stkCallback;

        if (!callback) {
            return res.json({
                ResultCode: 0,
                ResultDesc: "Callback received."
            });
        }

        const checkoutId = callback.CheckoutRequestID;
        const resultCode = String(callback.ResultCode);

        const lookup = await pool.query(
            `SELECT *
             FROM report_payments
             WHERE checkout_request_id = $1`,
            [checkoutId]
        );

        if (!lookup.rows.length) {
            console.error(
                "Unknown M-Pesa checkout:",
                checkoutId
            );

            return res.json({
                ResultCode: 0,
                ResultDesc: "Callback received."
            });
        }

        const payment = lookup.rows[0];

        if (payment.status === "successful") {
            return res.json({
                ResultCode: 0,
                ResultDesc: "Payment already processed."
            });
        }

        if (resultCode !== "0") {
            await pool.query(
                `UPDATE report_payments
                 SET status = 'failed',
                     result_code = $2,
                     result_description = $3,
                     callback_payload = $4,
                     updated_at = NOW()
                 WHERE id = $1
                   AND status = 'pending'`,
                [
                    payment.id,
                    resultCode,
                    callback.ResultDesc || "Payment failed.",
                    JSON.stringify(callback)
                ]
            );

            return res.json({
                ResultCode: 0,
                ResultDesc: "Payment failure recorded."
            });
        }

        const items =
            callback.CallbackMetadata?.Item || [];

        const metadata = {};

        for (const item of items) {
            metadata[item.Name] = item.Value;
        }

        const receipt = metadata.MpesaReceiptNumber;
        const callbackAmount = Number(metadata.Amount);
        const callbackPhone = String(
            metadata.PhoneNumber || ""
        );

        if (
            !receipt ||
            callbackAmount !== Number(payment.amount_kes) ||
            callbackPhone !== payment.phone_number
        ) {
            console.error(
                "M-Pesa callback validation failed:",
                payment.id
            );

            return res.json({
                ResultCode: 0,
                ResultDesc: "Callback received for reconciliation."
            });
        }

        // Independently verify the transaction with Safaricom.

        const accessToken = await getMpesaAccessToken();
        const timestamp = getTimestamp();

        const verification = await axios.post(
            `${BASE_URL}/mpesa/stkpushquery/v1/query`,
            {
                BusinessShortCode: process.env.MPESA_SHORTCODE,
                Password: getPassword(timestamp),
                Timestamp: timestamp,
                CheckoutRequestID: checkoutId
            },
            {
                headers: {
                    Authorization: `Bearer ${accessToken}`,
                    "Content-Type": "application/json"
                },
                timeout: 30000
            }
        );

        if (
            String(verification.data?.ResponseCode) !== "0" ||
            String(verification.data?.ResultCode) !== "0"
        ) {
            console.error(
                "M-Pesa independent verification pending:",
                verification.data
            );

            return res.json({
                ResultCode: 0,
                ResultDesc: "Payment awaits verification."
            });
        }

        const client = await pool.connect();

        try {
            await client.query("BEGIN");

            const locked = await client.query(
                `SELECT *
                 FROM report_payments
                 WHERE id = $1
                 FOR UPDATE`,
                [payment.id]
            );

            if (
                !locked.rows.length ||
                locked.rows[0].status === "successful"
            ) {
                await client.query("COMMIT");

                return res.json({
                    ResultCode: 0,
                    ResultDesc: "Payment already processed."
                });
            }

            const reportResult = await client.query(
                `SELECT id, amount_kes, pdf_data, status
                 FROM report_requests
                 WHERE id = $1
                 FOR UPDATE`,
                [payment.report_id]
            );

            if (!reportResult.rows.length) {
                throw new Error("Associated report not found.");
            }

            const report = reportResult.rows[0];

            if (
                Number(report.amount_kes) !== callbackAmount ||
                !report.pdf_data
            ) {
                throw new Error(
                    "Report payment validation failed."
                );
            }

            if (
                !["awaiting_payment", "paid", "completed"]
                    .includes(report.status)
            ) {
                throw new Error(
                    "Report is not eligible for payment confirmation."
                );
            }

            await client.query(
                `UPDATE report_payments
                 SET status = 'successful',
                     mpesa_receipt_number = $2,
                     result_code = '0',
                     result_description = 'Payment verified',
                     callback_payload = $3,
                     verification_response = $4,
                     verified_at = NOW(),
                     updated_at = NOW()
                 WHERE id = $1`,
                [
                    payment.id,
                    receipt,
                    JSON.stringify(callback),
                    JSON.stringify(verification.data)
                ]
            );

            await client.query(
                `UPDATE report_requests
                 SET status = 'paid'
                 WHERE id = $1`,
                [payment.report_id]
            );

            await client.query("COMMIT");

        } catch (error) {
            await client.query("ROLLBACK");
            throw error;

        } finally {
            client.release();
        }

        return res.json({
            ResultCode: 0,
            ResultDesc: "Payment successfully verified."
        });

    } catch (error) {
        console.error(
            "Report callback error:",
            error.response?.data || error.message
        );

        // Safaricom receives an acknowledgement.
        // Failed verification must never unlock the PDF.

        return res.json({
            ResultCode: 0,
            ResultDesc: "Callback received for processing."
        });
    }
});

// --------------------------------------------------
// 3. CHECK PAYMENT STATUS
// GET /api/reports/payments/:paymentId/status
// --------------------------------------------------

router.get("/:paymentId/status", async (req, res) => {
    const paymentId = req.params.paymentId;

    if (!validUUID(paymentId)) {
        return res.status(400).json({
            error: "Invalid payment ID."
        });
    }

    try {
        const pool = getPool(req);

        // Deliberately no LIMIT clause here.
        // The payment ID is a primary key.

        const result = await pool.query(
            `SELECT
                rp.id AS payment_id,
                rp.report_id,
                rp.phone_number,
                rp.amount_kes,
                rp.status AS payment_status,
                rp.mpesa_receipt_number,
                rr.status AS report_status,
                rr.access_token_hash
             FROM report_payments AS rp
             INNER JOIN report_requests AS rr
                ON rr.id = rp.report_id
             WHERE rp.id = $1`,
            [paymentId]
        );

        if (!result.rows.length) {
            return res.status(404).json({
                error: "Payment record not found."
            });
        }

        const payment = result.rows[0];
        const token = req.get("X-Report-Access-Token");

        if (
            !token ||
            !safeEqual(
                hashToken(token),
                payment.access_token_hash
            )
        ) {
            return res.status(401).json({
                error: "Invalid or missing report access token."
            });
        }

        const unlocked = [
            "paid",
            "completed"
        ].includes(payment.report_status);

        return res.json({
            success: true,
            payment_id: payment.payment_id,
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
        console.error(
            "Payment status error:",
            error.message
        );

        return res.status(500).json({
            error: "Unable to check payment status."
        });
    }
});

// --------------------------------------------------
// EXPORT ROUTER
// --------------------------------------------------

module.exports = router;
        
