const express = require("express");
const jwt = require("jsonwebtoken");

const router = express.Router();

function authenticate(req, res, next) {
    try {
        const header = req.headers.authorization || "";
        const token = header.startsWith("Bearer ")
            ? header.substring(7)
            : null;

        if (!token) {
            return res.status(401).json({
                error: "Please log in to submit a report request."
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

    } catch (error) {
        return res.status(401).json({
            error: "Your session has expired. Please log in again."
        });
    }
}

router.post("/submit", authenticate, async (req, res) => {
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
            if (typeof value !== "string" || !value.trim()) {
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
                req.userId,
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
            next_step: "AI generation, file upload and payment are not yet connected."
        });

    } catch (error) {
        console.error("Report submission error:", error);

        return res.status(500).json({
            error: "Unable to submit your report request."
        });
    }
});

module.exports = router;
                
