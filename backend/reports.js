const express = require("express");
const crypto = require("crypto");
const jwt = require("jsonwebtoken");
const multer = require("multer");
const path = require("path");
const OpenAI = require("openai");
const mammoth = require("mammoth");
const pdfParse = require("pdf-parse");
const ExcelJS = require("exceljs");

const router = express.Router();

/* =========================================
   CONFIGURATION
========================================= */

const MAX_FILE_SIZE = 8 * 1024 * 1024;
const MAX_FILES = 10;
const MAX_TOTAL_TEXT = 45000;
const PREVIEW_CHARACTERS = 6000;
const MAX_GENERATION_ATTEMPTS = 2;

const ALLOWED_TYPES = {
    ".pdf": ["application/pdf"],
    ".doc": ["application/msword"],
    ".docx": [
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
    ],
    ".txt": ["text/plain"],
    ".csv": [
        "text/csv",
        "application/vnd.ms-excel",
        "text/plain",
        "application/octet-stream"
    ],
    ".xls": [
        "application/vnd.ms-excel",
        "application/octet-stream"
    ],
    ".xlsx": [
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "application/octet-stream"
    ],
    ".jpg": ["image/jpeg"],
    ".jpeg": ["image/jpeg"],
    ".png": ["image/png"]
};

const upload = multer({
    storage: multer.memoryStorage(),
    limits: {
        fileSize: MAX_FILE_SIZE,
        files: MAX_FILES
    },
    fileFilter: (req, file, callback) => {
        const extension = path.extname(file.originalname).toLowerCase();
        const allowedMimes = ALLOWED_TYPES[extension];

        if (!allowedMimes) {
            return callback(
                new Error(
                    "Unsupported file type: " + extension
                )
            );
        }

        if (!allowedMimes.includes(file.mimetype)) {
            return callback(
                new Error(
                    "Invalid file format for " + file.originalname
                )
            );
        }

        callback(null, true);
    }
});

const uploadFiles = upload.fields([
    { name: "references", maxCount: 5 },
    { name: "dataFiles", maxCount: 5 }
]);

/* =========================================
   GENERAL HELPERS
========================================= */

function getPool(req) {
    return req.app.locals.pool;
}

function cleanText(value, maxLength = 20000) {
    if (typeof value !== "string") {
        return "";
    }

    return value.trim().slice(0, maxLength);
}

function getUploadedFiles(req) {
    const references = req.files?.references || [];
    const dataFiles = req.files?.dataFiles || [];

    return {
        references,
        dataFiles,
        all: [...references, ...dataFiles]
    };
}

function getFileMetadata(files) {
    return files.map(file => ({
        original_filename: file.originalname,
        mime_type: file.mimetype,
        file_size: file.size
    }));
}

function createPreview(content) {
    const text = String(content || "").trim();

    if (text.length <= PREVIEW_CHARACTERS) {
        return text;
    }

    return (
        text.slice(0, PREVIEW_CHARACTERS) +
        "\n\n[Free preview ends here. The complete report is available after payment confirmation.]"
    );
}

/* =========================================
   REPORT ACCESS SECURITY
========================================= */

function createReportAccessToken() {
    return crypto.randomBytes(32).toString("hex");
}

function hashReportAccessToken(token) {
    return crypto
        .createHash("sha256")
        .update(token)
        .digest("hex");
}

function verifyReportAccessToken(token, storedHash) {
    if (
        typeof token !== "string" ||
        typeof storedHash !== "string"
    ) {
        return false;
    }

    const suppliedHash = Buffer.from(
        hashReportAccessToken(token),
        "hex"
    );

    const expectedHash = Buffer.from(
        storedHash,
        "hex"
    );

    return (
        suppliedHash.length === expectedHash.length &&
        crypto.timingSafeEqual(
            suppliedHash,
            expectedHash
        )
    );
}

/* =========================================
   OPTIONAL STUDENT AUTHENTICATION
========================================= */

function getOptionalUser(req) {
    const authorization = req.headers.authorization;

    if (!authorization) {
        return {
            userId: null,
            error: null
        };
    }

    if (!authorization.startsWith("Bearer ")) {
        return {
            userId: null,
            error: "Invalid authorization format."
        };
    }

    const token = authorization.substring(7).trim();

    if (!token) {
        return {
            userId: null,
            error: "Invalid authorization token."
        };
    }

    if (!process.env.JWT_SECRET) {
        return {
            userId: null,
            error: "Authentication service is not configured."
        };
    }

    try {
        const decoded = jwt.verify(
            token,
            process.env.JWT_SECRET
        );

        return {
            userId:
                decoded.sub ||
                decoded.userId ||
                decoded.id ||
                null,
            error: null
        };

    } catch (error) {
        return {
            userId: null,
            error: "Your login session is invalid or expired."
        };
    }
}

/* =========================================
   FILE TABLE COLUMN DISCOVERY

   Supports common column names in the
   existing report_request_files table.
========================================= */

async function getFileColumnMap(pool) {
    const result = await pool.query(
        `SELECT column_name
         FROM information_schema.columns
         WHERE table_schema = 'public'
           AND table_name = 'report_request_files'`
    );

    const available = result.rows.map(
        row => row.column_name
    );

    function findColumn(candidates) {
        return candidates.find(
            name => available.includes(name)
        ) || null;
    }

    const columns = {
        requestId: findColumn([
            "report_request_id",
            "report_id",
            "request_id"
        ]),

        category: findColumn([
            "file_type",
            "file_category",
            "category",
            "type"
        ]),

        filename: findColumn([
            "original_filename",
            "file_name",
            "filename"
        ]),

        mime: findColumn([
            "mime_type",
            "mimetype"
        ]),

        size: findColumn([
            "file_size",
            "size_bytes",
            "size"
        ]),

        data: findColumn([
            "file_data",
            "file_content",
            "data",
            "content"
        ])
    };

    const missing = Object.entries(columns)
        .filter(([, value]) => !value)
        .map(([key]) => key);

    if (missing.length) {
        throw new Error(
            "The report_request_files table is missing required file columns: " +
            missing.join(", ")
        );
    }

    return columns;
}

/* =========================================
   SAVE UPLOADED FILES
========================================= */

async function saveUploadedFiles(
    client,
    requestId,
    references,
    dataFiles,
    columns
) {
    const files = [
        ...references.map(file => ({
            file,
            category: "reference"
        })),

        ...dataFiles.map(file => ({
            file,
            category: "data"
        }))
    ];

    const columnNames = [
        columns.requestId,
        columns.category,
        columns.filename,
        columns.mime,
        columns.size,
        columns.data
    ];

    const placeholders = columnNames.map(
        (_, index) => "$" + (index + 1)
    );

    const sql = `
        INSERT INTO report_request_files (
            ${columnNames.join(", ")}
        )
        VALUES (
            ${placeholders.join(", ")}
        )
    `;

    for (const item of files) {
        await client.query(sql, [
            requestId,
            item.category,
            item.file.originalname,
            item.file.mimetype,
            item.file.size,
            item.file.buffer
        ]);
    }
}

/* =========================================
   LOAD SAVED REPORT FILES
========================================= */

async function loadReportFiles(pool, requestId, columns) {
    const result = await pool.query(
        `SELECT *
         FROM report_request_files
         WHERE ${columns.requestId} = $1
         ORDER BY ${columns.filename} ASC`,
        [requestId]
    );

    return result.rows.map(row => ({
        original_filename: row[columns.filename],
        mime_type: row[columns.mime],
        file_data: row[columns.data]
    }));
}

/* =========================================
   EXTRACT TEXT FROM UPLOADED FILES
========================================= */

async function extractFileText(file) {
    const extension = path.extname(
        file.original_filename
    ).toLowerCase();

    const buffer = Buffer.isBuffer(file.file_data)
        ? file.file_data
        : Buffer.from(file.file_data);

    if (extension === ".txt" || extension === ".csv") {
        return buffer.toString("utf8");
    }

    if (extension === ".pdf") {
        const parsePdf =
            typeof pdfParse === "function"
                ? pdfParse
                : pdfParse.default;

        if (typeof parsePdf !== "function") {
            throw new Error(
                "PDF extraction library is not available."
            );
        }

        const parsed = await parsePdf(buffer);

        return parsed.text || "";
    }

    if (extension === ".docx") {
        const result = await mammoth.extractRawText({
            buffer
        });

        return result.value || "";
    }

    if (extension === ".xlsx") {
        const workbook = new ExcelJS.Workbook();

        await workbook.xlsx.load(buffer);

        const output = [];

        workbook.eachSheet(worksheet => {
            output.push(
                "\nWORKSHEET: " + worksheet.name
            );

            worksheet.eachRow(
                { includeEmpty: false },
                row => {
                    const values = [];

                    row.eachCell(
                        { includeEmpty: false },
                        cell => {
                            values.push(
                                String(cell.text || "")
                            );
                        }
                    );

                    if (values.length) {
                        output.push(values.join(" | "));
                    }
                }
            );
        });

        return output.join("\n");
    }

    if (extension === ".doc") {
        throw new Error(
            "Please convert " +
            file.original_filename +
            " to DOCX before uploading."
        );
    }

    if (extension === ".xls") {
        throw new Error(
            "Please convert " +
            file.original_filename +
            " to XLSX before uploading."
        );
    }

    if (
        extension === ".jpg" ||
        extension === ".jpeg" ||
        extension === ".png"
    ) {
        throw new Error(
            "Image text extraction is not available yet. " +
            "Please provide the information in a PDF, DOCX or text file."
        );
    }

    throw new Error(
        "Cannot extract text from " +
        file.original_filename
    );
}

/* =========================================
   SUBMIT REPORT REQUEST

   Guests and registered students are allowed.
========================================= */

router.post(
    "/submit",
    (req, res, next) => {
        uploadFiles(req, res, error => {
            if (error) {
                return res.status(400).json({
                    error: error.message
                });
            }

            next();
        });
    },

    async (req, res) => {
        const pool = getPool(req);

        if (!pool) {
            return res.status(503).json({
                error: "Database is currently unavailable."
            });
        }

        const authentication = getOptionalUser(req);

        if (authentication.error) {
            return res.status(401).json({
                error: authentication.error
            });
        }

        const userId = authentication.userId;

        const fullName = cleanText(
            req.body.fullName,
            200
        );

        const registrationNumber = cleanText(
            req.body.registrationNumber,
            100
        );

        const institution = cleanText(
            req.body.institution,
            200
        );

        const programme = cleanText(
            req.body.programme,
            200
        );

        const reportTitle = cleanText(
            req.body.title,
            500
        );

        const reportType = cleanText(
            req.body.reportType,
            150
        );

        const instructions = cleanText(
            req.body.instructions,
            20000
        );

        const additionalInformation = cleanText(
            req.body.additional,
            10000
        );

        if (
            !fullName ||
            !registrationNumber ||
            !institution ||
            !reportTitle ||
            !reportType ||
            !instructions
        ) {
            return res.status(400).json({
                error: "Please complete all required report fields."
            });
        }

        const {
            references,
            dataFiles,
            all
        } = getUploadedFiles(req);

        if (references.length > 5 || dataFiles.length > 5) {
            return res.status(400).json({
                error: "A maximum of 5 reference documents and 5 data files is allowed."
            });
        }

        for (const file of all) {
            if (file.size > MAX_FILE_SIZE) {
                return res.status(400).json({
                    error: "A file exceeds the 8 MB limit."
                });
            }
        }

        const reportAccessToken =
            createReportAccessToken();

        const reportAccessTokenHash =
            hashReportAccessToken(reportAccessToken);

        const referenceMetadata =
            getFileMetadata(references);

        const dataMetadata =
            getFileMetadata(dataFiles);

        let client;

        try {
            const fileColumns =
                await getFileColumnMap(pool);

            client = await pool.connect();

            await client.query("BEGIN");

            const insertResult = await client.query(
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
                    status,
                    access_token_hash
                )
                VALUES (
                    $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,
                    'submitted',$12
                )
                RETURNING
                    id,
                    report_title,
                    status,
                    created_at`,
                [
                    userId,
                    fullName,
                    registrationNumber,
                    institution,
                    programme,
                    reportTitle,
                    reportType,
                    instructions,
                    additionalInformation,
                    JSON.stringify(referenceMetadata),
                    JSON.stringify(dataMetadata),
                    reportAccessTokenHash
                ]
            );

            const report = insertResult.rows[0];

            await saveUploadedFiles(
                client,
                report.id,
                references,
                dataFiles,
                fileColumns
            );

            await client.query("COMMIT");

            return res.status(201).json({
                message: "Your report request and files have been saved.",
                request: report,

                // Frontend requires this exact property.
                accessToken: reportAccessToken,

                account_type: userId
                    ? "registered_student"
                    : "guest",

                uploaded_files: {
                    references: references.length,
                    data_files: dataFiles.length,
                    total: all.length
                }
            });

        } catch (error) {
            if (client) {
                try {
                    await client.query("ROLLBACK");
                } catch (rollbackError) {
                    console.error(
                        "Report submission rollback error:",
                        rollbackError.message
                    );
                }
            }

            console.error(
                "Report submission error:",
                error.message
            );

            return res.status(500).json({
                error: "Unable to save your report request. Please try again."
            });

        } finally {
            if (client) {
                client.release();
            }
        }
    }
);

/* =========================================
   GENERATE AI REPORT
========================================= */

router.post("/:id/generate", async (req, res) => {
    const pool = getPool(req);

    if (!pool) {
        return res.status(503).json({
            error: "Database is currently unavailable."
        });
    }

    if (!process.env.OPENAI_API_KEY) {
        return res.status(503).json({
            error: "AI service is not configured."
        });
    }

    const requestId = req.params.id;

    if (
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
            requestId
        )
    ) {
        return res.status(400).json({
            error: "Invalid report request ID."
        });
    }

    const accessToken =
        req.headers["x-report-access-token"];

    if (
        typeof accessToken !== "string" ||
        accessToken.length < 40
    ) {
        return res.status(401).json({
            error: "A valid report access token is required."
        });
    }

    let client;
    let generationStarted = false;

    try {
        /*
         * Lock the report row to prevent two simultaneous
         * requests from generating the same report.
         */

        client = await pool.connect();

        await client.query("BEGIN");

        const reportResult = await client.query(
            `SELECT *
             FROM report_requests
             WHERE id = $1
             FOR UPDATE`,
            [requestId]
        );

        if (!reportResult.rows.length) {
            await client.query("ROLLBACK");

            return res.status(404).json({
                error: "Report request was not found."
            });
        }

        const report = reportResult.rows[0];

        if (
            !verifyReportAccessToken(
                accessToken,
                report.access_token_hash
            )
        ) {
            await client.query("ROLLBACK");

            return res.status(403).json({
                error: "Invalid report access token."
            });
        }

        /*
         * If already generated, return the existing preview.
         * Do not spend another AI generation attempt.
         */
if (
            report.status === "generated" ||
            report.status === "awaiting_payment" ||
            report.status === "paid" ||
            report.status === "completed"
        ) {
            await client.query("COMMIT");

            return res.json({
                message: "Your report has already been generated.",
                request_id: requestId,
                status: report.status,
                preview: report.preview_content,
                preview_content: report.preview_content,
                payment_required: true
            });
}
       if (report.status === "processing") {
            await client.query("ROLLBACK");

            return res.status(409).json({
                error: "This report is already being generated. Please wait."
            });
        }

        const attempts = Number(
            report.generation_attempts || 0
        );

        if (attempts >= MAX_GENERATION_ATTEMPTS) {
            await client.query("ROLLBACK");
           return res.status(429).json({
                error: "You have reached the maximum number of generation attempts for this report."
            });
        }

        if (
            report.status !== "submitted" &&
            report.status !== "failed"
        ) {
            await client.query("ROLLBACK");

            return res.status(409).json({
                error: "This report cannot be generated in its current status."
            });
        }
       await client.query(
            `UPDATE report_requests
             SET status = 'processing',
                 generation_attempts =
                     COALESCE(generation_attempts, 0) + 1,
                 updated_at = NOW()
             WHERE id = $1`,
            [requestId]
        );

        await client.query("COMMIT");

        generationStarted = true;

        /*
         * Release the row lock before the slower AI operation.
         */

        client.release();
        client = null;

        /* =========================================
           LOAD ORIGINAL UPLOADED FILES
        ========================================= */

        const fileColumns =
            await getFileColumnMap(pool);

        const savedFiles = await loadReportFiles(
            pool,
            requestId,
            fileColumns
        );

        const extractedParts = [];

        for (const file of savedFiles) {
            const extracted = await extractFileText(file);

            if (extracted.trim()) {
                extractedParts.push(
                    "\n\nFILE: " +
                   file.original_filename +
                    "\n" +
                    extracted
                );
            }

            if (
                extractedParts.join("\n").length >
                MAX_TOTAL_TEXT
            ) {
                break;
            }
        }

        const sourceMaterial = extractedParts
            .join("\n")
            .slice(0, MAX_TOTAL_TEXT);

        /* =========================================
           PREPARE AI INSTRUCTIONS
        ========================================= */
       const reportInformation = `
STUDENT DETAILS

Full name: ${report.full_name}
Registration number: ${report.registration_number}
Institution: ${report.institution}
Programme: ${report.programme || "Not provided"}

REPORT DETAILS

Title: ${report.report_title}
Report type: ${report.report_type}

STUDENT INSTRUCTIONS

${report.instructions}

ADDITIONAL INFORMATION

${report.additional_information || "None provided"}

UPLOADED REFERENCE AND DATA MATERIALS

${sourceMaterial || "No readable uploaded text was provided."}
`;

       const systemInstructions = `
You are an academic report writing assistant for EduHub Kenya.

Your task is to prepare a detailed, well-organised academic report
using the student's instructions and supplied source materials.

STRICT REQUIREMENTS:

1. Never invent experimental results, measurements, observations,
   survey responses, dates, references or institutional facts.

2. If required information is missing, clearly identify it with
   [INFORMATION REQUIRED] instead of fabricating it.

3. Use uploaded reference materials and experimental data
   wherever relevant.

4. Do not claim that an experiment was performed if no evidence
   of its performance was supplied.

5. Explain calculations clearly and show formulas where relevant.
6. Use appropriate academic language and a logical report structure.

7. Include a title page section, abstract or executive summary
   where appropriate, introduction, objectives, methodology,
   results, discussion, conclusion and recommendations where
   suitable for the report type.

8. Include tables only where supported by the supplied data.

9. Do not fabricate citations or bibliographic sources.
   Identify references that need verification.

10. Make the report detailed and useful, not merely an outline.

11. Respect the student's specific report requirements.

12. Return the report content only, with clear headings.
`;
       /* =========================================
           CALL OPENAI
        ========================================= */

        const openai = new OpenAI({
            apiKey: process.env.OPENAI_API_KEY
        });

        const response = await openai.responses.create({
            model:
                process.env.OPENAI_MODEL ||
                "gpt-4.1-mini",

            instructions: systemInstructions,

            input: reportInformation,

            max_output_tokens: 7000
        });

        const generatedContent =
            response.output_text || "";
       
if (generatedContent.trim().length < 200) {
            throw new Error(
                "The AI returned an incomplete report."
            );
        }

        /* =========================================
           CREATE FREE PREVIEW
        ========================================= */

        const preview = createPreview(
            generatedContent
        );

        const wordCount = generatedContent
            .trim()
            .split(/\s+/)
            .length;
       
/* =========================================
           SAVE GENERATED REPORT
        ========================================= */

        const saveResult = await pool.query(
            `UPDATE report_requests
             SET generated_content = $1,
                 preview_content = $2,
                 status = 'generated',
                 updated_at = NOW()
             WHERE id = $3
               AND status = 'processing'
             RETURNING id`,
            [
                generatedContent,
                preview,
                requestId
            ]
        );
       if (!saveResult.rows.length) {
            throw new Error(
                "The generated report could not be saved."
            );
        }

        /* =========================================
           RETURN FREE PREVIEW
        ========================================= */

        return res.json({
            message: "Your academic report has been generated.",
            request_id: requestId,
            status: "generated",

            preview: preview,
            preview_content: preview,

            word_count: wordCount,

            payment_required: true,

            next_step:
               "Your free preview is ready. Final page count, pricing, M-Pesa payment and complete PDF download will be connected next."
        });

    } catch (error) {
        console.error(
            "AI report generation error:",
            error.message
        );

        if (generationStarted) {
            try {
                await pool.query(
                    `UPDATE report_requests
                     SET status = 'submitted',
                         updated_at = NOW()
                     WHERE id = $1
                       AND status = 'processing'`,
                    [requestId]
                );
               } catch (resetError) {
                console.error(
                    "Could not reset report status:",
                    resetError.message
                );
            }
        }

        return res.status(500).json({
            error:
                "Unable to generate your report. Please try again if attempts remain."
        });

    } finally {
        if (client) {
            client.release();
        }
    }
});

/* =========================================
   CHECK REPORT STATUS
========================================= */
router.get("/:id/status", async (req, res) => {
    const pool = getPool(req);

    if (!pool) {
        return res.status(503).json({
            error: "Database is currently unavailable."
        });
    }

    const requestId = req.params.id;
    const accessToken =
        req.headers["x-report-access-token"];

    if (
        typeof accessToken !== "string" ||
        accessToken.length < 40
    ) {
        return res.status(401).json({
            error: "A valid report access token is required."
        });
    }

    try {
        const result = await pool.query(
            `SELECT
            id,
                status,
                preview_content,
                page_count,
                amount_kes,
                created_at,
                updated_at,
                access_token_hash
             FROM report_requests
             WHERE id = $1`,
            [requestId]
        );

        if (!result.rows.length) {
            return res.status(404).json({
                error: "Report request was not found."
            });
        }

        const report = result.rows[0];

        if (
            !verifyReportAccessToken(
                accessToken,
                report.access_token_hash
            )
           ) {
            return res.status(403).json({
                error: "Invalid report access token."
            });
        }

        return res.json({
            request_id: report.id,
            status: report.status,
            preview: report.preview_content,
            page_count: report.page_count,
            amount_kes: report.amount_kes,
            created_at: report.created_at,
            updated_at: report.updated_at
        });

    } catch (error) {
        console.error(
            "Report status error:",
            error.message
        );
       return res.status(500).json({
            error: "Unable to retrieve report status."
        });
    }
});

module.exports = router;
