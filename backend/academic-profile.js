const express = require("express");
const jwt = require("jsonwebtoken");

const router = express.Router();

function authenticate(req, res, next) {
    const authorization = req.headers.authorization || "";

    if (!authorization.startsWith("Bearer ")) {
        return res.status(401).json({
            error: "Authentication required."
        });
    }

    try {
        const secret = process.env.JWT_SECRET;

        if (!secret) {
            return res.status(503).json({
                error: "Authentication is not configured."
            });
        }

        const decoded = jwt.verify(
            authorization.slice(7),
            secret,
            { issuer: "eduhub-kenya" }
        );

        req.studentId = decoded.sub;
        next();

    } catch (error) {
        return res.status(401).json({
            error: "Invalid or expired login session."
        });
    }
}

router.use(authenticate);

// GET academic profile
router.get("/", async (req, res) => {
    const pool = req.app.locals.pool;

    try {
        const result = await pool.query(
            `SELECT
                sp.id,
                sp.user_id,
                sp.institution_id,
                sp.campus_id,
                sp.faculty_id,
                sp.department_id,
                sp.programme_id,
                sp.academic_level,
                sp.admission_number,
                sp.study_year,
                sp.study_mode,
                sp.academic_year,
                sp.semester,
                sp.institutional_email,
                sp.profile_completed,
                u.full_name,
                u.email,
                u.phone
             FROM student_profiles sp
             JOIN users u ON u.id = sp.user_id
             WHERE sp.user_id = $1
             LIMIT 1`,
            [req.studentId]
        );

        if (result.rows.length === 0) {
            return res.status(404).json({
                error: "Academic profile not found."
            });
        }

        return res.json({
            success: true,
            profile: result.rows[0]
        });

    } catch (error) {
        console.error("Academic profile retrieval:", error.message);

        return res.status(500).json({
            error: "Could not retrieve academic profile."
        });
    }
});

// UPDATE academic profile
router.put("/", async (req, res) => {
    const pool = req.app.locals.pool;

    const {
        institution_id,
        campus_id,
        faculty_id,
        department_id,
        programme_id,
        academic_level,
        admission_number,
        study_year,
        study_mode,
        academic_year,
        semester,
        institutional_email
    } = req.body;

    const optionalUuidFields = {
        institution_id,
        campus_id,
        faculty_id,
        department_id,
        programme_id
    };

    for (const [field, value] of Object.entries(optionalUuidFields)) {
        if (value !== undefined && value !== null && value !== "") {
            const uuidPattern =
                /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

            if (!uuidPattern.test(String(value))) {
                return res.status(400).json({
                    error: "Invalid " + field + "."
                });
            }
        }
    }

    if (
        study_year !== undefined &&
        study_year !== null &&
        study_year !== "" &&
        (!Number.isInteger(Number(study_year)) ||
         Number(study_year) < 1 ||
         Number(study_year) > 20)
    ) {
        return res.status(400).json({
            error: "Study year must be a valid number between 1 and 20."
        });
    }

    if (
        institutional_email &&
        !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(institutional_email)
    ) {
        return res.status(400).json({
            error: "Enter a valid institutional email."
        });
    }

    try {
        const result = await pool.query(
            `INSERT INTO student_profiles (
                user_id,
                institution_id,
                campus_id,
                faculty_id,
                department_id,
                programme_id,
                academic_level,
                admission_number,
                study_year,
                study_mode,
                academic_year,
                semester,
                institutional_email,
                profile_completed,
                updated_at
            )
            VALUES (
                $1, $2, $3, $4, $5, $6, $7,
                $8, $9, $10, $11, $12, $13,
                TRUE, NOW()
            )
            ON CONFLICT (user_id)
            DO UPDATE SET
                institution_id = EXCLUDED.institution_id,
                campus_id = EXCLUDED.campus_id,
                faculty_id = EXCLUDED.faculty_id,
                department_id = EXCLUDED.department_id,
                programme_id = EXCLUDED.programme_id,
                academic_level = EXCLUDED.academic_level,
                admission_number = EXCLUDED.admission_number,
                study_year = EXCLUDED.study_year,
                study_mode = EXCLUDED.study_mode,
                academic_year = EXCLUDED.academic_year,
                semester = EXCLUDED.semester,
                institutional_email = EXCLUDED.institutional_email,
                profile_completed = TRUE,
                updated_at = NOW()
            RETURNING *`,
            [
                req.studentId,
                institution_id || null,
                campus_id || null,
                faculty_id || null,
                department_id || null,
                programme_id || null,
                academic_level || null,
                admission_number || null,
                study_year ? Number(study_year) : null,
                study_mode || null,
                academic_year || null,
                semester || null,
                institutional_email || null
            ]
        );

        return res.json({
            success: true,
            message: "Academic profile saved successfully.",
            profile: result.rows[0]
        });

    } catch (error) {
        console.error("Academic profile update:", error.message);

        return res.status(500).json({
            error: "Could not save academic profile."
        });
    }
});

module.exports = router;
