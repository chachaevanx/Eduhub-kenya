const express = require("express");
const jwt = require("jsonwebtoken");
const multer = require("multer");
const path = require("path");

const router = express.Router();

/* =========================================
   OPTIONAL STUDENT AUTHENTICATION
========================================= */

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

/* =========================================
   FILE UPLOAD CONFIGURATION
========================================= */

const allowedTypes = {
    ".pdf": [
        "application/pdf"
    ],
    ".doc": [
        "application/msword"
    ],
    ".docx": [
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
    ],
    ".txt": [
        "text/plain"
    ],
    ".csv": [
        "text/csv",
        "application/vnd.ms-excel",
        "text/plain"
    ],
    ".xls": [
        "application/vnd.ms-excel"
    ],
    ".xlsx": [
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    ],
    ".jpg": [
        "image/jpeg"
    ],
    ".jpeg": [
        "image/jpeg"
    ],
    ".png": [
        "image/png"
    ]
};

const storage = multer.memoryStorage();

const upload = multer({
    storage,

    limits: {
        fileSize: 8 * 1024 * 1024,
        files: 10,
        fields: 20,
        fieldSize: 25000
    },

    fileFilter: (req, file, callback) => {
        const extension = path.extname(file.originalname)
            .toLowerCase();

        const allowedMimeTypes = allowedTypes[extension];

        if (
            !allowedMimeTypes ||
            !allowedMimeTypes.includes(file.mimetype)
        ) {
            return callback(
                new Error(
                    "Unsupported file type: " +
                    file.originalname
                )
            );
        }

        callback(null, true);
    }
});

/* =========================================
   FILE CONTENT VALIDATION
========================================= */

function validateFileContent(file) {
    const extension = path.extname(file.originalname)
        .toLowerCase();

    const buffer = file.buffer;

    if (extension === ".pdf") {
        return buffer.subarray(0, 5).toString() === "%PDF-";
    }

    if (extension === ".png") {
        return buffer.subarray(0, 8).equals(
            Buffer.from([
                0x89, 0x50, 0x4E, 0x47,
                0x0D, 0x0A, 0x1A, 0x0A
            ])
        );
    }

    if (extension === ".jpg" || extension === ".jpeg") {
        return (
            buffer.length >= 3 &&
            buffer[0] === 0xFF &&
            buffer[1] === 0xD8 &&
            buffer[2] === 0xFF
        );
    }

    if (
        [".doc", ".xls"].includes(extension)
    ) {
        return buffer.subarray(0, 8).equals(
            Buffer.from([
                0xD0, 0xCF, 0x11, 0xE0,
                0xA1, 0xB1, 0x1A, 0xE1
            ])
        );
    }

    if (
        [".docx", ".xlsx"].includes(extension)
    ) {
        return buffer.subarray(0, 2).toString() === "PK";
    }

    return true;
}

/* =========================================
   REPORT SUBMISSION AND FILE STORAGE
========================================= */

router.post("/submit", (req, res) => {

    upload.fields([
        { name: "references", maxCount: 5 },
        { name: "dataFiles", maxCount: 5 }
    ])(req, res, async (uploadError) => {

        if (uploadError) {
            const message =
                uploadError instanceof multer.MulterError
                    ? uploadError.code === "LIMIT_FILE_SIZE"
                        ? "Each uploaded file must be 8 MB or smaller."
                        : "Too many files or upload fields were provided."
                    : uploadError.message;

            return res.status(400).json({
                error: message
            });
        }

        const pool = req.app.locals.pool;

        if (!pool) {
            return res.status(503).json({
                error: "Database is currently unavailable."
            });
        }

        const client = await pool.connect();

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
                reportType.length > 100 ||
                instructions.length > 20000 ||
                (programme && programme.length > 200) ||
                (additional && additional.length > 10000)
            ) {
                return res.status(400).json({
                    error: "One or more fields exceed the allowed length."
                });
            }

            const referenceFiles =
                req.files?.references || [];

            const dataFiles =
                req.files?.dataFiles || [];

            const allFiles = [
                ...referenceFiles.map(file => ({
                    file,
                    category: "reference"
                })),
                ...dataFiles.map(file => ({
                    file,
                    category: "data"
                }))
            ];

            for (const item of allFiles) {

                if (!validateFileContent(item.file)) {
                    return res.status(400).json({
                        error:
                            "The file content does not match its file type: " +
                            item.file.originalname
                    });
                }
            }

            const userId = getOptionalUserId(req);

            await client.query("BEGIN");

            const reportResult = await client.query(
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
                    reference_files,
                    data_files,
                    status
                )
                VALUES (
                    $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'submitted'
                )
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
                    additional ? additional.trim() : null,
                    JSON.stringify(
                        referenceFiles.map(file => file.originalname)
                    ),
                    JSON.stringify(
                        dataFiles.map(file => file.originalname)
                    )
                ]
            );

            const report = reportResult.rows[0];

            for (const item of allFiles) {

                const file = item.file;

                const safeFilename = path.basename(
                    file.originalname
                ).replace(/[\x00-\x1F\x7F]/g, "_");

                await client.query(
                    `INSERT INTO report_request_files (
                        request_id,
                        original_filename,
                        mime_type,
                        file_category,
                        file_size,
                        file_content
                    )
                    VALUES ($1,$2,$3,$4,$5,$6)`,
                    [
                        report.id,
                        safeFilename,
                        file.mimetype,
                        item.category,
                        file.size,
                        file.buffer
                    ]
                );
            }

            await client.query("COMMIT");

            return res.status(201).json({
                message: "Your report request and uploaded files have been saved.",
                request: report,
                account_type: userId
                    ? "registered_student"
                    : "guest",
                uploaded_files: {
                    references: referenceFiles.length,
                    data_files: dataFiles.length,
                    total: allFiles.length
                },
                next_step:
                    "AI report generation, preview, payment and PDF generation are not yet connected."
            });

        } catch (error) {

            await client.query("ROLLBACK");

            console.error("Report submission error:", error);

            return res.status(500).json({
                error: "Unable to save your report request and files."
            });

        } finally {

            client.release();

        }

    });

});

module.exports = router;
        
