const express = require("express");
const axios = require("axios");
const crypto = require("crypto");

const router = express.Router();

const MPESA_BASE_URL =
    process.env.MPESA_ENV === "production"
        ? "https://api.safaricom.co.ke"
        : "https://sandbox.safaricom.co.ke";

const CALLBACK_URL =
    process.env.MPESA_REPORT_CALLBACK_URL ||
    "https://eduhub-kenya.onrender.com/api/reports/payments/callback";

const TRANSACTION_TYPE =
    process.env.MPESA_TRANSACTION_TYPE || "CustomerBuyGoodsOnline";

/* =====================================================
   DATABASE
===================================================== */

function getPool(req) {
    const pool = req.app.locals.pool;

    if (!pool) {
        throw new Error("Database connection is unavailable.");
    }

    return pool;
}

/* =====================================================
   VALIDATION AND HELPERS
===================================================== */

function validUUID(value) {
    return (
        typeof value === "string" &&
        /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)
    );
}

function normalizePhone(phone) {
    let value = String(phone || "").replace(/\D/g, "");

    if (value.startsWith("0") && value.length === 10) {
        value = "254" + value.substring(1);
    } else if (
        (value.startsWith("7") || value.startsWith("1")) &&
        value.length === 9
    ) {
        value = "254" + value;
    }

    if (!/^254[17]\d{8}$/.test(value)) {
        throw new Error("Enter a valid Kenyan Safaricom phone number.");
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

    if (first.length !== second.length) return false;

    return crypto.timingSafeEqual(first, second);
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
        if (part.type !== "literal") {
            values[part.type] = part.value;
        }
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

function getMpesaConfig() {
function getMpesaConfig() {
    const config = {
        shortcode: String(process.env.MPESA_SHORTCODE || "").trim(),
        tillNumber: String(process.env.MPESA_TILL_NUMBER || "").trim(),
        passkey: String(process.env.MPESA_PASSKEY || "").trim(),
        consumerKey: String(process.env.MPESA_CONSUMER_KEY || "").trim(),
        consumerSecret: String(process.env.MPESA_CONSUMER_SECRET || "").trim(),
        transactionType: TRANSACTION_TYPE
    };

    const required = {
        MPESA_SHORTCODE: config.shortcode,
        MPESA_TILL_NUMBER: config.tillNumber,
        MPESA_PASSKEY: config.passkey,
        MPESA_CONSUMER_KEY: config.consumerKey,
        MPESA_CONSUMER_SECRET: config.consumerSecret
    };

    const missing = Object.entries(required)
        .filter(([name, value]) => !value)
        .map(([name]) => name);

    if (missing.length > 0) {
        const error = new Error(
            "Missing M-Pesa environment variables: " +
            missing.join(", ")
        );

        error.code = "MPESA_CONFIG_MISSING";
        throw error;
    }

    if (!/^\d{4,7}$/.test(config.shortcode)) {
        throw new Error("Invalid M-Pesa store shortcode configuration.");
    }

    if (!/^\d{4,7}$/.test(config.tillNumber)) {
        throw new Error("Invalid M-Pesa Till number configuration.");
    }

    if (config.transactionType !== "CustomerBuyGoodsOnline") {
        throw new Error("Incorrect transaction type for Buy Goods payments.");
    }

    if (!CALLBACK_URL.startsWith("https://")) {
        throw new Error("M-Pesa callback URL must use HTTPS.");
    }

    return config;
}
}

function getPassword(shortcode, passkey, timestamp) {
    return Buffer.from(
        shortcode + passkey + timestamp
    ).toString("base64");
}

/* =====================================================
   M-PESA ACCESS TOKEN
===================================================== */

async function getMpesaAccessToken(config) {
    const credentials = Buffer.from(
        config.consumerKey + ":" + config.consumerSecret
    ).toString("base64");

    const response = await axios.get(
        MPESA_BASE_URL +
            "/oauth/v1/generate?grant_type=client_credentials",
        {
            headers: {
                Authorization: "Basic " + credentials
            },
            timeout: 20000
        }
    );

    if (!response.data || !response.data.access_token) {
        throw new Error("Safaricom did not return an access token.");
    }

    return response.data.access_token;
}

/* =====================================================
   REPORT AUTHORIZATION
===================================================== */

async function authorizeReport(pool, reportId, token) {
    if (!validUUID(reportId)) {
        throw new Error("Invalid report ID.");
    }

    if (!token || typeof token !== "string") {
        throw new Error("Report access token is required.");
    }

    const result = await pool.query(
        `SELECT
            id,
            status,
            amount_kes,
            pdf_data,
            access_token_hash
         FROM report_requests
         WHERE id = $1
         LIMIT 1`,
        [reportId]
    );

    if (!result.rows.length) {
        throw new Error("Report not found.");
    }

    const report = result.rows[0];

    const submittedHash = hashToken(token);

    if (!safeEqual(submittedHash, report.access_token_hash)) {
        throw new Error("Invalid report access token.");
    }

    return report;
}

/* =====================================================
   SAFARICOM STK QUERY VERIFICATION
===================================================== */

async function verifySafaricomPayment(
    config,
    accessToken,
    checkoutRequestId
) {
    const timestamp = getTimestamp();

    const payload = {
        BusinessShortCode: config.shortcode,
        Password: getPassword(
            config.shortcode,
            config.passkey,
            timestamp
        ),
        Timestamp: timestamp,
        CheckoutRequestID: checkoutRequestId
    };

    const response = await axios.post(
        MPESA_BASE_URL + "/mpesa/stkpushquery/v1/query",
        payload,
        {
            headers: {
                Authorization: "Bearer " + accessToken,
                "Content-Type": "application/json"
            },
            timeout: 25000
        }
    );

    const data = response.data || {};

    if (
        String(data.ResponseCode) !== "0" ||
        String(data.ResultCode) !== "0"
    ) {
        throw new Error(
            data.ResultDesc ||
            data.ResponseDescription ||
            "Safaricom payment verification failed."
        );
    }

    return data;
}

/* =====================================================
   START REPORT PAYMENT
   POST /api/reports/payments/:reportId/stk
===================================================== */

router.post("/:reportId/stk", async (req, res) => {
    let pool;
    let paymentId;

    try {
        pool = getPool(req);

        const reportId = req.params.reportId;

        const accessToken =
            req.headers["x-report-access-token"];

        const report = await authorizeReport(
            pool,
            reportId,
            accessToken
        );

        if (
            report.status !== "awaiting_payment" &&
            report.status !== "pending_payment"
        ) {
            return res.status(400).json({
                error: "This report is not awaiting payment."
            });
        }

        if (!report.pdf_data) {
            return res.status(400).json({
                error: "The report PDF is not ready yet."
            });
        }

        const amount = Number(report.amount_kes);

        if (
            !Number.isSafeInteger(amount) ||
            amount < 1
        ) {
            return res.status(400).json({
                error: "Invalid report payment amount."
            });
        }

        const phone = normalizePhone(req.body.phone);

        const config = getMpesaConfig();

        const client = await pool.connect();

        try {
            await client.query("BEGIN");

            await client.query(
                "SELECT pg_advisory_xact_lock(hashtext($1))",
                [reportId]
            );

            const existing = await client.query(
                `SELECT id, checkout_request_id
                 FROM report_payments
                 WHERE report_id = $1
                   AND status = 'pending'
                 ORDER BY created_at DESC
                 LIMIT 1
                 FOR UPDATE`,
                [reportId]
            );

            if (existing.rows.length) {
                await client.query("ROLLBACK");

                return res.status(409).json({
                    error: "A payment request is already pending. Check its status before trying again.",
                    paymentId: existing.rows[0].id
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
                RETURNING id`,
                [reportId, phone, amount]
            );

            paymentId = inserted.rows[0].id;

            await client.query("COMMIT");
        } catch (error) {
            await client.query("ROLLBACK");
            throw error;
        } finally {
            client.release();
        }

        const mpesaToken = await getMpesaAccessToken(config);
        const timestamp = getTimestamp();

        const stkPayload = {
            BusinessShortCode: config.shortcode,
            Password: getPassword(
                config.shortcode,
                config.passkey,
                timestamp
            ),
            Timestamp: timestamp,
            TransactionType: config.transactionType,
            Amount: amount,
            PartyA: phone,
            PartyB: config.tillNumber,
            PhoneNumber: phone,
            CallBackURL: CALLBACK_URL,
            AccountReference: "EDUHUB-" + paymentId.substring(0, 8),
            TransactionDesc: "Report payment"
        };

        const stkResponse = await axios.post(
            MPESA_BASE_URL + "/mpesa/stkpush/v1/processrequest",
            stkPayload,
            {
                headers: {
                    Authorization: "Bearer " + mpesaToken,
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
                     result_description = $1,
                     updated_at = NOW()
                 WHERE id = $2`,
                [
                    data.ResponseDescription ||
                    data.errorMessage ||
                    "Safaricom rejected the STK request.",
                    paymentId
                ]
            );

            return res.status(502).json({
                error:
                    data.ResponseDescription ||
                    data.errorMessage ||
                    "Safaricom rejected the STK request."
            });
        }

        await pool.query(
            `UPDATE report_payments
             SET merchant_request_id = $1,
                 checkout_request_id = $2,
                 result_description = $3,
                 updated_at = NOW()
             WHERE id = $4`,
            [
                data.MerchantRequestID || null,
                data.CheckoutRequestID,
                data.ResponseDescription || "STK request accepted.",
                paymentId
            ]
        );

        return res.json({
            success: true,
            paymentId,
            checkoutRequestId: data.CheckoutRequestID,
            message:
                data.CustomerMessage ||
                "Check your phone and enter your M-Pesa PIN."
        });

        } catch (error) {
        console.error(
            "Report STK error:",
            error.response?.data || error.message
        );

        const isConfigError =
            error.code === "MPESA_CONFIG_MISSING";

        if (pool && paymentId) {
            try {
                // A definite Safaricom HTTP rejection means
                // the STK request was not accepted.
                if (error.response) {
                    await pool.query(
                        `UPDATE report_payments
                         SET status = 'failed',
                             result_description = $1,
                             updated_at = NOW()
                         WHERE id = $2
                           AND status = 'pending'`,
                        [
                            error.response.data?.errorMessage ||
                            error.response.data?.ResponseDescription ||
                            error.message,
                            paymentId
                        ]
                    );
                } else {
                    // A timeout or connection failure can leave
                    // the STK outcome uncertain. Keep it pending.
                    await pool.query(
                        `UPDATE report_payments
                         SET result_description = $1,
                             updated_at = NOW()
                         WHERE id = $2
                           AND status = 'pending'`,
                        [
                            "STK outcome uncertain. Check payment status before retrying.",
                            paymentId
                        ]
                    );
                }
            } catch (dbError) {
                console.error(
                    "Could not update payment:",
                    dbError.message
                );
            }
        }

        return res.status(isConfigError ? 503 : 502).json({
            success: false,
            error: isConfigError
                ? error.message
                : (
                    error.response?.data?.errorMessage ||
                    error.response?.data?.ResponseDescription ||
                    "Could not initiate M-Pesa payment. Please try again."
                ),
            ...(paymentId ? { paymentId } : {})
        });
    }

/* =====================================================
   M-PESA CALLBACK
   POST /api/reports/payments/callback
===================================================== */

router.post("/callback", async (req, res) => {
    let pool;
    let client;

    try {
        pool = getPool(req);

        const callback =
            req.body?.Body?.stkCallback;

        if (!callback || !callback.CheckoutRequestID) {
            return res.status(400).json({
                error: "Invalid M-Pesa callback."
            });
        }

        const checkoutRequestId =
            callback.CheckoutRequestID;

        const paymentResult = await pool.query(
            `SELECT *
             FROM report_payments
             WHERE checkout_request_id = $1
             LIMIT 1`,
            [checkoutRequestId]
        );

        if (!paymentResult.rows.length) {
            console.error(
                "M-Pesa callback for unknown checkout request:",
                checkoutRequestId
            );

            return res.json({
                ResultCode: 0,
                ResultDesc: "Callback received."
            });
        }

        const payment = paymentResult.rows[0];

        if (payment.status === "successful") {
            return res.json({
                ResultCode: 0,
                ResultDesc: "Payment already processed."
            });
        }

        const resultCode = String(callback.ResultCode);

        if (resultCode !== "0") {
            const cancelled = resultCode === "1032";

            await pool.query(
                `UPDATE report_payments
                 SET status = $1,
                     result_code = $2,
                     result_description = $3,
                     callback_payload = $4,
                     updated_at = NOW()
                 WHERE id = $5
                   AND status <> 'successful'`,
                [
                    cancelled ? "cancelled" : "failed",
                    resultCode,
                    callback.ResultDesc || "Payment was not completed.",
                    JSON.stringify(req.body),
                    payment.id
                ]
            );

            return res.json({
                ResultCode: 0,
                ResultDesc: "Payment result recorded."
            });
        }

        const items =
            callback.CallbackMetadata?.Item || [];

        const metadata = {};

        for (const item of items) {
            metadata[item.Name] = item.Value;
        }

        const receipt =
            metadata.MpesaReceiptNumber;

        const paidAmount =
            Number(metadata.Amount);

        const paidPhone =
            metadata.PhoneNumber
                ? normalizePhone(metadata.PhoneNumber)
                : null;

        if (
            !receipt ||
            !Number.isSafeInteger(paidAmount) ||
            paidAmount !== Number(payment.amount_kes) ||
            paidPhone !== normalizePhone(payment.phone_number)
        ) {
            await pool.query(
                `UPDATE report_payments
                 SET result_code = $1,
                     result_description = $2,
                     callback_payload = $3,
                     updated_at = NOW()
                 WHERE id = $4`,
                [
                    "CALLBACK_VALIDATION_FAILED",
                    "Callback amount, phone or receipt validation failed.",
                    JSON.stringify(req.body),
                    payment.id
                ]
            );

            return res.status(400).json({
                error: "Payment callback validation failed."
            });
        }

        const config = getMpesaConfig();
        const mpesaToken = await getMpesaAccessToken(config);

        const verification = await verifySafaricomPayment(
            config,
            mpesaToken,
            checkoutRequestId
        );

        client = await pool.connect();

        try {
            await client.query("BEGIN");

            const lockedPayment = await client.query(
                `SELECT *
                 FROM report_payments
                 WHERE id = $1
                 FOR UPDATE`,
                [payment.id]
            );

            if (!lockedPayment.rows.length) {
                throw new Error("Payment record not found.");
            }

            if (
                lockedPayment.rows[0].status === "successful"
            ) {
                await client.query("COMMIT");

                return res.json({
                    ResultCode: 0,
                    ResultDesc: "Payment already processed."
                });
            }

            const lockedReport = await client.query(
                `SELECT id, status
                 FROM report_requests
                 WHERE id = $1
                 FOR UPDATE`,
                [payment.report_id]
            );

            if (!lockedReport.rows.length) {
                throw new Error("Associated report not found.");
            }

            await client.query(
                `UPDATE report_payments
                 SET status = 'successful',
                     result_code = '0',
                     result_description = $1,
                     mpesa_receipt_number = $2,
                     callback_payload = $3,
                     verification_response = $4,
                     verified_at = NOW(),
                     updated_at = NOW()
                 WHERE id = $5`,
                [
                    verification.ResultDesc ||
                    "Payment verified successfully.",
                    receipt,
                    JSON.stringify(req.body),
                    JSON.stringify(verification),
                    payment.id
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
        }

        return res.json({
            ResultCode: 0,
            ResultDesc: "Payment verified and recorded."
        });

    } catch (error) {
        console.error(
            "Report M-Pesa callback error:",
            error.response?.data || error.message
        );

        return res.status(500).json({
            error: "Payment callback processing failed."
        });

    } finally {
        if (client) {
            client.release();
        }
    }
});

/* =====================================================
   PAYMENT STATUS
   GET /api/reports/payments/:paymentId/status
===================================================== */
router.get("/:paymentId/status", async (req, res) => {
    try {
        const pool = getPool(req);

        const paymentId = req.params.paymentId;

        if (!validUUID(paymentId)) {
            return res.status(400).json({
                error: "Invalid payment ID."
            });
        }

        const accessToken =
            req.headers["x-report-access-token"];

        if (!accessToken) {
            return res.status(401).json({
                error: "Report access token is required."
            });
        }
        const result = await pool.query(
            `SELECT
                rp.id,
                rp.report_id,
                rp.status AS payment_status,
                rp.amount_kes,
                rp.result_description,
                rp.mpesa_receipt_number,
                rr.status AS report_status,
                rr.access_token_hash
             FROM report_payments rp
             INNER JOIN report_requests rr
                 ON rr.id = rp.report_id
             WHERE rp.id = $1`,
            [paymentId]
        );

        if (!result.rows.length) {
            return res.status(404).json({
                error: "Payment not found."
            });
        }
        const payment = result.rows[0];

        if (
            !safeEqual(
                hashToken(accessToken),
                payment.access_token_hash
            )
        ) {
            return res.status(403).json({
                error: "Invalid report access token."
            });
        }

        const downloadUnlocked =
            payment.payment_status === "successful" &&
            ["paid", "completed"].includes(payment.report_status);

        return res.json({
            success: true,
            paymentId: payment.id,
            reportId: payment.report_id,
            status:payment.payment_status,
            reportStatus: payment.report_status,
            amount: payment.amount_kes,
            receipt: payment.mpesa_receipt_number,
            message: payment.result_description,
            download_unlocked: downloadUnlocked
        });

    } catch (error) {
        console.error(
            "Report payment status error:",
            error.message
        );

        return res.status(500).json({
            error: "Could not retrieve payment status."
        });
    }
});
module.exports = router;
   
