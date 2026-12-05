const express = require("express");

const router = express.Router();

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

        const requiredFields = {
            fullName,
            registrationNumber,
            institution,
            title,
            reportType,
            instructions
        };

        for (const [field, value] of Object.entries(requiredFields)) {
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
            reportType.length > 100
        ) {
            return res.status(400).json({
                error: "One or more fields exceed the allowed length."
            });
        }

        if (
            instructions.length > 20000 ||
            (additional && additional.length > 10000)
        ) {
            return res.status(400).json({
                error: "Your instructions or additional information are too long."
            });
        }

        const result = await pool.query(
            `INSERT INTO report_requests (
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
            VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'submitted')
            RETURNING id, report_title, status, created_at`,
            [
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
            message: "Your report request has been submitted successfully.",
            request: result.rows[0],
            next_step: "AI generation and file upload are not yet connected."
        });

    } catch (error) {
        console.error("Report submission error:", error);

        return res.status(500).json({
            error: "Unable to submit your report request."
        });
    }
});

module.exports = router;
