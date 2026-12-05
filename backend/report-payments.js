const express = require("express");
const crypto = require("crypto");

const router = express.Router();

const MPESA_BASE_URL = "https://api.safaricom.co.ke";

function getConfig() {
    const required = [
        "MPESA_SHORTCODE",
        "MPESA_CONSUMER_KEY",
        "MPESA_CONSUMER_SECRET",
        "MPESA_PASSKEY"
    ];

    for (const key of required) {
        if (!process.env[key]) {
            throw new Error("Missing M-Pesa configuration: " + key);
        }
    }

    const callbackUrl =
        process.env.MPESA_REPORT_CALLBACK_URL ||
        "https://eduhub-kenya.onrender.com/api/reports/payments/callback";

    if (!callbackUrl.startsWith("https://")) {
        throw new Error("Report payment callback must use HTTPS.");
    }

    return {
        shortcode: process.env.MPESA_SHORTCODE,
        consumerKey: process.env.MPESA_CONSUMER_KEY,
        consumerSecret: process.env.MPESA_CONSUMER_SECRET,
        passkey: process.env.MPESA_PASSKEY,
        transactionType:
            process.env.MPESA_TRANSACTION_TYPE ||
            "CustomerBuyGoodsOnline",
        callbackUrl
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

function isValidUUID(value) {
    return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}

function verifyAccessToken(token, storedHash) {
    if (
        typeof token !== "string" ||
        typeof storedHash !== "string"
    ) {
        return false;
    }

    const supplied = crypto
        .createHash("sha256")
        .update(token)
        .digest("hex");

    const a = Buffer.from(supplied, "hex");
    const b = Buffer.from(storedHash, "hex");

    return (
        a.length === b.length &&
        crypto.timingSafeEqual(a, b)
    );
}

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

async function getAccessToken() {
    const config = getConfig();

    const credentials = Buffer.from(
        config.consumerKey + ":" + config.consumerSecret
    ).toString("base64");

    const response = await fetch(
        MPESA_BASE_URL +
        "/oauth/v1/generate?grant_type=client_credentials",
        {
            headers: {
                Authorization: "Basic " + credentials
            },
            signal: AbortSignal.timeout(20000)
        }
    );

    const data = await response.json();

    if (!response.ok || !data.access_token) {
        console.error("Report M-Pesa authentication failed:", data);
        throw new Error("M-Pesa authentication failed.");
    }

    return data.access_token;
}

async function querySafaricomPayment(checkoutRequestId) {
    const config = getConfig();
    const token = await getAccessToken();
    const timestamp = getTimestamp();

    const password = Buffer.from(
        config.shortcode + config.passkey + timestamp
    ).toString("base64");

    const response = await fetch(
        MPESA_BASE_URL + "/mpesa/stkpushquery/v1/query",
        {
            method: "POST",
            headers: {
                Authorization: "Bearer " + token,
                "Content-Type": "application/json"
            },
            body: JSON.stringify({
                BusinessShortCode: config.shortcode,
                Password: password,
                Timestamp: timestamp,
                CheckoutRequestID: checkoutRequestId
            }),
            signal: AbortSignal.timeout(30000)
        }
    );

    const data = await response.json();

    if (!response.ok || String(data.ResponseCode) !== "0") {
        console.error("Report STK Query response:", data);
        throw new Error(
            data.errorMessage ||
            data.ResponseDescription ||
            "Safaricom could not verify the payment."
        );
    }

    return data;
}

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

/*
 * START REPORT PAYMENT
 * POST /api/reports/payments/:reportId/stk
 */

router.post("/:reportId/stk", async (req, res) => {
    const pool = req.app.locals.pool;

    if (!pool) {
        return res.status(503).json({
            error: "Payment database is unavailable."
        });
    }

    const reportId = String(req.params.reportId || "");
    const accessToken = req.headers["x-report-access-token"];

    if (!isValidUUID(reportId)) {
        return res.status(400).json({
            error: "Invalid report ID."
        });
    }

    if (!accessToken) {
        return res.status(401).json({
            error: "Report access token is required."
        });
    }

    let paymentId = null;

    try {
        const reportResult = await pool.query(
            `SELECT id, status, amount_kes, access_token_hash,
                    pdf_data
             FROM report_requests
             WHERE id = $1`,
            [reportId]
        );

        if (!reportResult.rows.length) {
            return res.status(404).json({
                error: "Report not found."
            });
        }

        const report = reportResult.rows[0];

        if (!verifyAccessToken(
            accessToken,
            report.access_token_hash
        )) {
            return res.status(403).json({
                error: "Invalid report access token."
            });
        }

        if (["paid", "completed"].includes(report.status)) {
            return res.status(409).json({
                error: "This report has already been paid for."
            });
        }

        if (
            report.status !== "awaiting_payment" ||
            !report.pdf_data
        ) {
            return res.status(409).json({
                error: "Prepare the complete PDF before paying."
            });
        }

        const amount = Number(report.amount_kes);

        if (!Number.isSafeInteger(amount) || amount < 1) {
            return res.status(400).json({
                error: "The stored report price is invalid."
            });
        }

        const phone = normalizePhone(req.body.phone);

        // Prevent multiple simultaneous pending payments
        // for the same report.
        const existing = await pool.query(
            `SELECT id, amount_kes, status
             FROM report_payments
             WHERE report_id = $1
               AND status = 'pending'
             ORDER BY created_at DESC
             LIMIT 1`,
            [reportId]
        );

        if (existing.rows.length) {
            return res.status(409).json({
                error: "A report payment is already pending. Check its status before starting another.",
                payment_id: existing.rows[0].id,
                amount_kes: existing.rows[0].amount_kes
            });
        }

        const inserted = await pool.query(
            `INSERT INTO report_payments
             (report_id, phone_number, amount_kes,
              currency, payment_method, status)
             VALUES ($1, $2, $3, 'KES', 'mpesa', 'pending')
             RETURNING id`,
            [reportId, phone, amount]
        );

        paymentId = inserted.rows[0].id;

        const config = getConfig();
        const token = await getAccessToken();
        const timestamp = getTimestamp();

        const password = Buffer.from(
            config.shortcode + config.passkey + timestamp
        ).toString("base64");

        const response = await fetch(
            MPESA_BASE_URL + "/mpesa/stkpush/v1/processrequest",
            {
                method: "POST",
                headers: {
                    Authorization: "Bearer " + token,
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
                    AccountReference: "EDUHUBREPORT",
                    TransactionDesc: "EduHub report PDF"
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
            console.error("Report STK initiation response:", stkData);

            await pool.query(
                `UPDATE report_payments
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
            `UPDATE report_payments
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
            message: "M-Pesa payment prompt sent.",
            payment_id: paymentId,
            report_id: reportId,
            amount_kes: amount,
            status: "pending"
        });

    } catch (error) {
        console.error("Report STK initiation error:", error.message);

        if (paymentId) {
            await pool.query(
                `UPDATE report_payments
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
                : "Could not confirm the M-Pesa request. Check payment status before retrying."
        });
    }
});

/*
 * SAFARICOM REPORT PAYMENT CALLBACK
 * POST /api/reports/payments/callback
 */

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

    const client = await pool.connect();

    try {
        await client.query("BEGIN");

        const result = await client.query(
            `SELECT *
             FROM report_payments
             WHERE checkout_request_id = $1
             FOR UPDATE`,
            [callback.CheckoutRequestID]
        );

        if (!result.rows.length) {
            await client.query("COMMIT");

            console.error(
                "Unknown report payment callback:",
                callback.CheckoutRequestID
            );

            return res.status(200).json({
                ResultCode: 0,
                ResultDesc: "Callback received."
            });
        }

        const payment = result.rows[0];

        if (payment.status !== "pending") {
            await client.query("COMMIT");

            return res.status(200).json({
                ResultCode: 0,
                ResultDesc: "Payment already processed."
            });
        }

        if (Number(callback.ResultCode) !== 0) {
            const failedStatus =
                Number(callback.ResultCode) === 1032
                    ? "cancelled"
                    : "failed";

            await client.query(
                `UPDATE report_payments
                 SET status = $1,
                     result_code = $2,
                     result_description = $3,
                     callback_payload = $4,
                     updated_at = NOW()
                 WHERE id = $5`,
                [
                    failedStatus,
                    String(callback.ResultCode),
                    callback.ResultDesc || "Payment was not completed.",
                    JSON.stringify(req.body),
                    payment.id
                ]
            );

            await client.query("COMMIT");

            return res.status(200).json({
                ResultCode: 0,
                ResultDesc: "Payment result recorded."
            });
        }

        const items = getCallbackItems(req.body);

        const callbackAmount = Number(items.Amount);
        const callbackPhone = normalizePhone(items.PhoneNumber);
        const receipt = String(items.MpesaReceiptNumber || "").trim();

        if (
            !Number.isSafeInteger(callbackAmount) ||
            callbackAmount !== Number(payment.amount_kes) ||
            callbackPhone !== normalizePhone(payment.phone_number) ||
            !receipt
        ) {
            throw new Error(
                "Callback amount, phone number or receipt does not match."
            );
        }

        // Query Safaricom independently before unlocking the PDF.
        const queryResult = await querySafaricomPayment(
            callback.CheckoutRequestID
        );

        if (String(queryResult.ResultCode) !== "0") {
            throw new Error(
                "Safaricom STK Query has not confirmed successful payment."
            );
        }

        // Lock report record and check that its stored amount
        // still matches the payment.
        const reportResult = await client.query(
            `SELECT id, status, amount_kes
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
            Number(report.amount_kes) !== Number(payment.amount_kes) ||
            !["awaiting_payment", "paid", "completed"].includes(report.status)
        ) {
            throw new Error(
                "Report status or stored price does not match the payment."
            );
        }

        await client.query(
            `UPDATE report_payments
             SET status = 'successful',
                 mpesa_receipt_number = $1,
                 result_code = '0',
                 result_description = $2,
                 callback_payload = $3,
                 verification_response = $4,
                 verified_at = NOW(),
                 updated_at = NOW()
             WHERE id = $5`,
            [
                receipt,
                callback.ResultDesc || "Payment verified.",
                JSON.stringify(req.body),
                JSON.stringify(queryResult),
                payment.id
            ]
        );

        await client.query(
            `UPDATE report_requests
             SET status = 'paid',
                 updated_at = NOW()
             WHERE id = $1
               AND status = 'awaiting_payment'`,
            [payment.report_id]
        );

        await client.query("COMMIT");

        console.log(
            "EduHub report payment verified:",
            payment.id,
            receipt
        );

        return res.status(200).json({
            ResultCode: 0,
            ResultDesc: "Report payment verified."
        });

    } catch (error) {
        await client.query("ROLLBACK");

        console.error(
            "Report payment callback error:",
            error.message
        );

        return res.status(500).json({
            ResultCode: 1,
            ResultDesc: "Payment verification could not be completed."
        });

    } finally {
        client.release();
    }
});

/*
 * CHECK REPORT PAYMENT STATUS
 * GET /api/reports/payments/:paymentId/status
 */

router.get("/:paymentId/status", async (req, res) => {
    const pool = req.app.locals.pool;

    if (!pool) {
        return res.status(503).json({
            error: "Payment database is unavailable."
        });
    }

    const paymentId = String(req.params.paymentId || "");
    const accessToken = req.headers["x-report-access-token"];

    if (!isValidUUID(paymentId)) {
        return res.status(400).json({
            error: "Invalid payment ID."
        });
    }

    if (!accessToken) {
        return res.status(401).json({
            error: "Report access token is required."
        });
    }

    try {
        const result = await pool.query(
            `SELECT
                p.id,
                p.report_id,
                p.amount_kes,
                p.status,
                p.mpesa_receipt_number,
                p.created_at,
                r.access_token_hash,
                r.status AS report_status
             FROM report_payments p
             JOIN report_requests r
                ON r.id = p.report_id
             WHERE p.id = $1`,
            [paymentId]
        );

        if (!result.rows.length) {
            return res.status(404).json({
                error: "Payment record not found."
            });
        }

        const payment = result.rows[0];

        if (!verifyAccessToken(
            accessToken,
            payment.access_token_hash
        )) {
            return res.status(403).json({
                error: "Invalid report access token."
            });
        }

        return res.json({
            payment_id: payment.id,
            report_id: payment.report_id,
            amount_kes: payment.amount_kes,
            payment_status: payment.status,
            report_status: payment.report_status,
            receipt_number:
                payment.status === "successful"
                    ? payment.mpesa_receipt_number
                    : null,
            download_unlocked:
                ["paid", "completed"].includes(payment.report_status)
        });

    } catch (error) {
        console.error("Report payment status error:", error.message);

        return res.status(500).json({
            error: "Unable to check report payment status."
        });
    }
});

module.exports = router;
      
