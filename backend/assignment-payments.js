const express = require("express");
const axios = require("axios");
const crypto = require("crypto");

const router = express.Router();

const BASE_URL =
    process.env.MPESA_ENV === "production"
        ? "https://api.safaricom.co.ke"
        : "https://sandbox.safaricom.co.ke";

function required(name) {
    const value = process.env[name];

    if (!value) {
        throw new Error(`Missing environment variable: ${name}`);
    }

    return value;
}

function normalizePhone(phone) {
    let value = String(phone || "").replace(/\D/g, "");

    if (value.startsWith("0")) {
        value = "254" + value.substring(1);
    } else if (value.startsWith("7") || value.startsWith("1")) {
        value = "254" + value;
    }

    if (!/^254[17]\d{8}$/.test(value)) {
        throw new Error("Invalid Kenyan phone number.");
    }

    return value;
}

function timestamp() {
    const date = new Date();

    return (
        date.getFullYear() +
        String(date.getMonth() + 1).padStart(2, "0") +
        String(date.getDate()).padStart(2, "0") +
        String(date.getHours()).padStart(2, "0") +
        String(date.getMinutes()).padStart(2, "0") +
        String(date.getSeconds()).padStart(2, "0")
    );
}

function getPool(req) {
    const pool = req.app.locals.pool;

    if (!pool) {
        throw new Error("Database connection is unavailable.");
    }

    return pool;
}

function getAccessToken(req) {
    const token = req.headers["x-assignment-access-token"];

    if (!token) {
        throw new Error("Assignment access token is required.");
    }

    return crypto
        .createHash("sha256")
        .update(String(token))
        .digest("hex");
}

async function getMpesaToken() {
    const key = required("MPESA_CONSUMER_KEY");
    const secret = required("MPESA_CONSUMER_SECRET");

    const credentials = Buffer
        .from(`${key}:${secret}`)
        .toString("base64");

    const response = await axios.get(
        `${BASE_URL}/oauth/v1/generate?grant_type=client_credentials`,
        {
            headers: {
                Authorization: `Basic ${credentials}`
            },
            timeout: 20000
        }
    );

    if (!response.data.access_token) {
        throw new Error("Unable to obtain M-Pesa access token.");
    }

    return response.data.access_token;
}

function getMpesaPassword(time) {
    const shortcode = required("MPESA_SHORTCODE");
    const passkey = required("MPESA_PASSKEY");

    return Buffer
        .from(shortcode + passkey + time)
        .toString("base64");
}

async function queryMpesa(checkoutRequestId) {
    const token = await getMpesaToken();
    const shortcode = required("MPESA_SHORTCODE");
    const time = timestamp();

    const response = await axios.post(
        `${BASE_URL}/mpesa/stkpushquery/v1/query`,
        {
            BusinessShortCode: shortcode,
            Password: getMpesaPassword(time),
            Timestamp: time,
            CheckoutRequestID: checkoutRequestId
        },
        {
            headers: {
                Authorization: `Bearer ${token}`,
                "Content-Type": "application/json"
            },
            timeout: 30000
        }
    );

    return response.data;
}

function getCallbackItems(callback) {
    return callback?.Body?.stkCallback?.CallbackMetadata?.Item || [];
}

function getCallbackValue(items, name) {
    return items.find(item => item.Name === name)?.Value;
}

/*
==================================================
1. INITIATE ASSIGNMENT PAYMENT
POST /:assignmentId/stk
==================================================
*/

router.post("/:assignmentId/stk", async (req, res) => {
    const pool = getPool(req);
    const client = await pool.connect();

    try {
        const assignmentId = req.params.assignmentId;
        const accessHash = getAccessToken(req);

        const phone = normalizePhone(req.body.phone);

        await client.query("BEGIN");

        const assignmentResult = await client.query(
            `
            SELECT *
            FROM assignment_requests
            WHERE id = $1
            AND access_token_hash = $2
            FOR UPDATE
            `,
            [assignmentId, accessHash]
        );

        if (!assignmentResult.rows.length) {
            await client.query("ROLLBACK");

            return res.status(404).json({
                error: "Assignment not found."
            });
        }

        const assignment = assignmentResult.rows[0];

        if (!assignment.generated_solution) {
            await client.query("ROLLBACK");

            return res.status(400).json({
                error: "Generate your assignment solution before payment."
            });
        }

        const amount = Number(assignment.amount_kes);

        if (!Number.isInteger(amount) || amount < 1) {
            await client.query("ROLLBACK");

            return res.status(400).json({
                error: "Invalid assignment payment amount."
            });
        }

        if (assignment.status === "paid") {
            await client.query("ROLLBACK");

            return res.status(409).json({
                error: "This assignment has already been paid for."
            });
        }

        const existingPayment = await client.query(
            `
            SELECT id, status, checkout_request_id
            FROM assignment_payments
            WHERE assignment_id = $1
            AND status = 'pending'
            ORDER BY created_at DESC
            LIMIT 1
            `,
            [assignmentId]
        );

        if (existingPayment.rows.length) {
            await client.query("ROLLBACK");

            return res.status(409).json({
                error: "A payment is already pending for this assignment. Check its status before trying again.",
                payment: existingPayment.rows[0]
            });
        }

        const paymentResult = await client.query(
            `
            INSERT INTO assignment_payments
            (
                assignment_id,
                phone_number,
                amount_kes,
                status
            )
            VALUES ($1, $2, $3, 'pending')
            RETURNING id
            `,
            [assignmentId, phone, amount]
        );

        const paymentId = paymentResult.rows[0].id;

        await client.query("COMMIT");

        const token = await getMpesaToken();
        const shortcode = required("MPESA_SHORTCODE");
        const till = process.env.MPESA_TILL_NUMBER || shortcode;
        const time = timestamp();

        const callbackUrl = required(
            "MPESA_ASSIGNMENT_CALLBACK_URL"
        );

        const stkResponse = await axios.post(
            `${BASE_URL}/mpesa/stkpush/v1/processrequest`,
            {
                BusinessShortCode: shortcode,
                Password: getMpesaPassword(time),
                Timestamp: time,
                TransactionType:
                    process.env.MPESA_TRANSACTION_TYPE ||
                    "CustomerBuyGoodsOnline",
                Amount: amount,
                PartyA: phone,
                PartyB: till,
                PhoneNumber: phone,
                CallBackURL: callbackUrl,
                AccountReference: `ASSIGN-${String(assignmentId).substring(0, 8)}`,
                TransactionDesc: "Assignment payment"
            },
            {
                headers: {
                    Authorization: `Bearer ${token}`,
                    "Content-Type": "application/json"
                },
                timeout: 30000
            }
        );

        const data = stkResponse.data;

        if (data.ResponseCode !== "0") {
            throw new Error(
                data.errorMessage ||
                data.ResponseDescription ||
                "M-Pesa rejected the payment request."
            );
        }

        await pool.query(
            `
            UPDATE assignment_payments
            SET checkout_request_id = $1,
                merchant_request_id = $2,
                updated_at = NOW()
            WHERE id = $3
            `,
            [
                data.CheckoutRequestID,
                data.MerchantRequestID,
                paymentId
            ]
        );

        return res.json({
            message: "Payment request sent. Check your phone.",
            payment_id: paymentId,
            checkout_request_id: data.CheckoutRequestID,
            amount_kes: amount
        });

    } catch (error) {
        await client.query("ROLLBACK").catch(() => {});

        console.error(
            "Assignment STK error:",
            error.response?.data || error.message
        );

        return res.status(500).json({
            error: error.response?.data?.errorMessage ||
                error.message ||
                "Unable to initiate assignment payment."
        });

    } finally {
        client.release();
    }
});

/*
==================================================
2. M-PESA CALLBACK
POST /callback
==================================================
*/

router.post("/callback", async (req, res) => {
    const pool = getPool(req);

    try {
        const callback = req.body;
        const stk = callback?.Body?.stkCallback;

        if (!stk || !stk.CheckoutRequestID) {
            return res.status(400).json({
                error: "Invalid M-Pesa callback."
            });
        }

        const checkoutId = stk.CheckoutRequestID;

        const paymentResult = await pool.query(
            `
            SELECT *
            FROM assignment_payments
            WHERE checkout_request_id = $1
            LIMIT 1
            `,
            [checkoutId]
        );

        if (!paymentResult.rows.length) {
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

        const items = getCallbackItems(callback);

        const callbackAmount = Number(
            getCallbackValue(items, "Amount")
        );

        const receipt = getCallbackValue(
            items,
            "MpesaReceiptNumber"
        );

        const callbackPhone = getCallbackValue(
            items,
            "PhoneNumber"
        );

        const callbackPhoneNormalized = callbackPhone
            ? normalizePhone(callbackPhone)
            : null;

        const expectedPhone = normalizePhone(
            payment.phone_number
        );

        if (
            String(stk.ResultCode) !== "0" ||
            !receipt ||
            callbackAmount !== Number(payment.amount_kes) ||
            callbackPhoneNormalized !== expectedPhone
        ) {
            await pool.query(
                `
                UPDATE assignment_payments
                SET status = 'failed',
                    result_code = $1,
                    result_description = $2,
                    callback_data = $3,
                    updated_at = NOW()
                WHERE id = $4
                AND status = 'pending'
                `,
                [
                    String(stk.ResultCode),
                    stk.ResultDesc || "Payment verification failed.",
                    JSON.stringify(callback),
                    payment.id
                ]
            );

            return res.json({
                ResultCode: 0,
                ResultDesc: "Callback processed."
            });
        }

        const verification = await queryMpesa(checkoutId);

        if (
            String(verification.ResultCode) !== "0"
        ) {
            await pool.query(
                `
                UPDATE assignment_payments
                SET result_code = $1,
                    result_description = $2,
                    callback_data = $3,
                    verification_response = $4,
                    updated_at = NOW()
                WHERE id = $5
                AND status = 'pending'
                `,
                [
                    String(verification.ResultCode || ""),
                    verification.ResultDesc || "Payment verification pending.",
                    JSON.stringify(callback),
                    JSON.stringify(verification),
                    payment.id
                ]
            );

            return res.json({
                ResultCode: 0,
                ResultDesc: "Payment verification is pending."
            });
        }

        const client = await pool.connect();

        try {
            await client.query("BEGIN");

            const lockedPayment = await client.query(
                `
                SELECT *
                FROM assignment_payments
                WHERE id = $1
                FOR UPDATE
                `,
                [payment.id]
            );

            if (
                lockedPayment.rows.length &&
                lockedPayment.rows[0].status !== "successful"
            ) {
                await client.query(
                    `
                    UPDATE assignment_payments
                    SET status = 'successful',
                        mpesa_receipt_number = $1,
                        result_code = $2,
                        result_description = $3,
                        callback_data = $4,
                        verification_response = $5,
                        verified_at = NOW(),
                        paid_at = NOW(),
                        updated_at = NOW()
                    WHERE id = $6
                    `,
                    [
                        receipt,
                        String(stk.ResultCode),
                        stk.ResultDesc || "Payment successful.",
                        JSON.stringify(callback),
                        JSON.stringify(verification),
                        payment.id
                    ]
                );

                await client.query(
                    `
                    UPDATE assignment_requests
                    SET status = 'paid',
                        updated_at = NOW()
                    WHERE id = $1
                    `,
                    [payment.assignment_id]
                );
            }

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
            "Assignment callback error:",
            error.response?.data || error.message
        );

        return res.status(500).json({
            error: "Callback processing failed."
        });
    }
});

/*
==================================================
3. CHECK PAYMENT STATUS
GET /:paymentId/status
==================================================
*/

router.get("/:paymentId/status", async (req, res) => {
    try {
        const pool = getPool(req);
        const accessHash = getAccessToken(req);
        const paymentId = req.params.paymentId;

        const result = await pool.query(
            `
            SELECT
                p.id,
                p.assignment_id,
                p.amount_kes,
                p.status AS payment_status,
                p.mpesa_receipt_number,
                p.paid_at,
                a.status AS assignment_status
            FROM assignment_payments p
            JOIN assignment_requests a
                ON a.id = p.assignment_id
            WHERE p.id = $1
            AND a.access_token_hash = $2
            `,
            [paymentId, accessHash]
        );

        if (!result.rows.length) {
            return res.status(404).json({
                error: "Payment not found."
            });
        }

        const payment = result.rows[0];

        const unlocked =
            payment.payment_status === "successful" &&
            payment.assignment_status === "paid";

        return res.json({
            payment_id: payment.id,
            assignment_id: payment.assignment_id,
            amount_kes: payment.amount_kes,
            payment_status: payment.payment_status,
            receipt: payment.mpesa_receipt_number,
            paid_at: payment.paid_at,
            download_unlocked: unlocked
        });

    } catch (error) {
        console.error(
            "Assignment payment status error:",
            error.message
        );

        return res.status(500).json({
            error: error.message || "Unable to check payment status."
        });
    }
});

module.exports = router;
            
