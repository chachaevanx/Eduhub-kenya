
const express = require("express");
const jwt = require("jsonwebtoken");

const router = express.Router();

// Login is optional for report requests.
function getOptionalUserId(req) {
    try {
        const header = req.headers.authorization || "";

        if (!header.startsWith("Bearer ")) {
            return null;
        }

        const token = header.substring(7);

        const decoded = jwt.verify(
            token,
            process.env.JWT_SECRET,
            { issuer: "eduhub-kenya" }
        );

        return decoded.sub || null;

    } catch {
        return null;
    }
}

router.post("/submit", async (req, res) => {
    const pool = req.app.locals.pool;

    if (!pool) {
        return res.status(503).json({
            error: "Database is currently unavailable."
        });
    }

    try {
        const {
            fullName,
            registrationNumber,
            institution,
            programme,
            title,
            reportType,
            instructions,
            additional
        } = req.body;

        const fields = {
            fullName,
            registrationNumber,
            institution,
            title,
            reportType,
            instructions
        };

        for (const [field, value] of Object.entries(fields)) {
            if (
                typeof value !== "string" ||
                !value.trim()
            ) {
                return res.status(400).json({
                    error: `The ${field} field is required.`
                });
            }
        }

        if (
            fullName.length > 200 ||
            registrationNumber.length > 100 ||
            institution.length > 200 ||
            title.length > 500 ||
            reportType.length > 100 ||
            instructions.length > 20000 ||
            (programme && programme.length > 200) ||
            (additional && additional.length > 10000)
        ) {
            return res.status(400).json({
                error: "One or more fields exceed the allowed length."
            });
        }

        const userId = getOptionalUserId(req);

        const result = await pool.query(
            `INSERT INTO report_requests (
                user_id,
                full_name,
                registration_number,
                institution,
                programme,
                report_title,
                report_type,
                instructions,
                additional_information,
                status
            )
            VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'submitted')
            RETURNING id, report_title, status, created_at`,
            [
                userId,
                fullName.trim(),
                registrationNumber.trim(),
                institution.trim(),
                programme ? programme.trim() : null,
                title.trim(),
                reportType.trim(),
                instructions.trim(),
                additional ? additional.trim() : null
            ]
        );

        return res.status(201).json({
            message: "Your report request has been received.",
            request: result.rows[0],
            account_type: userId ? "registered_student" : "guest",
            next_step: "AI generation, file uploads and payment are not yet connected."
        });

    } catch (error) {
        console.error("Report submission error:", error);

        return res.status(500).json({
            error: "Unable to submit your report request."
        });
    }
});

module.exports = router;
