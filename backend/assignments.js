const express = require("express");
const crypto = require("crypto");
const multer = require("multer");
const path = require("path");
const mammoth = require("mammoth");
const pdfParse = require("pdf-parse");

const router = express.Router();
const MAX_TEXT_LENGTH = 50000;


const GEMINI_MODEL =
    process.env.GEMINI_MODEL || "gemini-2.5-flash-lite";

const MAX_FILE_SIZE = 8 * 1024 * 1024;
const MAX_FILES = 10;
const MAX_TEXT = 40000;
const PREVIEW_LENGTH = 5000;

const upload = multer({
    storage: multer.memoryStorage(),
    limits: {
        fileSize: MAX_FILE_SIZE,
        files: MAX_FILES
    },
    fileFilter: (req, file, callback) => {
        const ext = path.extname(file.originalname).toLowerCase();

        const allowed = [
            ".pdf", ".docx", ".txt",
            ".jpg", ".jpeg", ".png"
        ];

        if (!allowed.includes(ext)) {
            return callback(
                new Error(
                    "Use PDF, DOCX, TXT, JPG, JPEG or PNG files. Legacy DOC files are not supported yet."
                )
            );
        }

        callback(null, true);
    }
});

function getPool(req) {
    const pool = req?.app?.locals?.pool;

    if (!pool) {
        throw new Error(
            "Database connection is unavailable."
        );
    }

    return pool;
}


function cleanText(value, max = 10000) {
    return typeof value === "string"
        ? value.trim().slice(0, max)
        : "";
}

function createToken() {
    return crypto.randomBytes(32).toString("hex");
}

function hashToken(token) {
    return crypto.createHash("sha256")
        .update(token)
        .digest("hex");
}

function verifyToken(token, storedHash) {
    if (
        typeof token !== "string" ||
        typeof storedHash !== "string"
    ) {
        return false;
    }

    const supplied = Buffer.from(hashToken(token), "hex");
    const expected = Buffer.from(storedHash, "hex");

    return (
        supplied.length === expected.length &&
        crypto.timingSafeEqual(supplied, expected)
    );
}

function validUUID(value) {
    return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}

function calculatePrice(engineering, theory) {
    return (engineering * 30) + (theory > 0 ? 50 : 0);
}

function createPreview(content) {
    const text = String(content || "").trim();

    if (text.length <= PREVIEW_LENGTH) {
        return text;
    }

    return text.slice(0, PREVIEW_LENGTH) +
        "\n\n[Free preview ends here. Pay to unlock the complete solution.]";
}

/* =========================================
   SAFE GEMINI JSON PARSER
========================================= */

function repairJsonString(raw) {
    let output = "";
    let insideString = false;

    for (let i = 0; i < raw.length; i++) {
        const char = raw[i];
        const code = raw.charCodeAt(i);

        if (!insideString) {
            output += char;

            if (char === '"') {
                insideString = true;
            }

            continue;
        }

        if (char === '"') {
            output += char;
            insideString = false;
            continue;
        }

        if (char === "\\") {
            const next = raw[i + 1];

            if (next === undefined) {
                output += "\\\\";
                continue;
            }

            if ('"\\/bfnrt'.includes(next)) {
                output += char + next;
                i++;
                continue;
            }

            if (next === "u") {
                const hex = raw.slice(i + 2, i + 6);

                if (/^[0-9a-fA-F]{4}$/.test(hex)) {
                    output += raw.slice(i, i + 6);
                    i += 5;
                    continue;
                }
            }

            output += "\\\\";
            continue;
        }

        if (code < 32) {
            if (char === "\n") {
                output += "\\n";
            } else if (char === "\r") {
                output += "\\r";
            } else if (char === "\t") {
                output += "\\t";
            } else {
                output += "\\u" +
                    code.toString(16).padStart(4, "0");
            }

            continue;
        }

        output += char;
    }

    return output;
}

function parseGeminiJSON(raw) {
    if (!raw || typeof raw !== "string") {
        throw new Error("Gemini returned an empty response.");
    }

    let cleaned = raw.trim();

    cleaned = cleaned
        .replace(/^```(?:json)?\s*/i, "")
        .replace(/\s*```$/i, "")
        .trim();

    try {
        return JSON.parse(cleaned);
    } catch (firstError) {
        const repaired = repairJsonString(cleaned);

        try {
            return JSON.parse(repaired);
        } catch (secondError) {
            throw new Error(
                "Gemini returned invalid JSON. The response could not be repaired."
            );
        }
    }
}

/* =========================================
   DOCUMENT EXTRACTION
========================================= */

async function extractDocument(file) {
    const ext = path.extname(
        file.original_filename
    ).toLowerCase();

    const buffer = Buffer.from(file.file_data);

    if (ext === ".txt") {
        return buffer.toString("utf8");
    }

    if (ext === ".docx") {
        const result = await mammoth.extractRawText({ buffer });
        return result.value || "";
    }

    if (ext === ".pdf") {
        const parsePdf =
            typeof pdfParse === "function"
                ? pdfParse
                : pdfParse.default;

        if (typeof parsePdf !== "function") {
            throw new Error("PDF extraction is unavailable.");
        }

        const result = await parsePdf(buffer);
        return result.text || "";
    }

    return "";
}

/* =========================================
   PAYMENT AND ACCESS VERIFICATION
========================================= */

async function getAuthorizedAssignment(req, res) {
    const pool = getPool(req);

    if (!pool) {
        res.status(503).json({
            error: "Database is unavailable."
        });
        return null;
    }

    const id = req.params.id;
    const token = req.headers["x-assignment-access-token"];

    if (!validUUID(id)) {
        res.status(400).json({
            error: "Invalid assignment ID."
        });
        return null;
    }

    if (!token || token.length < 40) {
        res.status(401).json({
            error: "Assignment access token is required."
        });
        return null;
    }

    try {
        const result = await pool.query(
            `SELECT
                a.id,
                a.full_name,
                a.institution,
                a.programme,
                a.assignment_title,
                a.subject,
                a.generated_solution,
                a.status,
                a.amount_kes,
                a.access_token_hash,
                p.id AS payment_id,
                p.mpesa_receipt_number,
                p.paid_at
             FROM assignment_requests a
             LEFT JOIN LATERAL (
                 SELECT
                    id,
                    mpesa_receipt_number,
                    paid_at
                 FROM assignment_payments
                 WHERE assignment_id = a.id
                   AND status = 'successful'
                 ORDER BY paid_at DESC NULLS LAST
                 LIMIT 1
             ) p ON TRUE
             WHERE a.id = $1`,
            [id]
        );

        if (!result.rows.length) {
            res.status(404).json({
                error: "Assignment not found."
            });
            return null;
        }

        const assignment = result.rows[0];

        if (!verifyToken(token, assignment.access_token_hash)) {
            res.status(403).json({
                error: "Invalid assignment access token."
            });
            return null;
        }

        if (
            assignment.status !== "paid" ||
            !assignment.payment_id
        ) {
            res.status(402).json({
                success: false,
                payment_required: true,
                error: "Payment has not been verified. Complete your M-Pesa payment to unlock the full solution."
            });
            return null;
        }

        if (!assignment.generated_solution) {
            res.status(404).json({
                error: "The complete assignment solution is unavailable."
            });
            return null;
        }

        return assignment;

    } catch (error) {
        console.error(
            "Assignment access verification error:",
            error.message
        );

        res.status(500).json({
            error: "Unable to verify assignment payment."
        });

        return null;
    }
}
/* =====================================================
   PDF GENERATOR
===================================================== */

function escapePDFText(value) {
    return String(value || "")
        .replace(/[^\x20-\x7E]/g, "?")
        .replace(/\\/g, "\\\\")
        .replace(/\(/g, "\\(")
        .replace(/\)/g, "\\)");
}

function createPDF(lines) {
    const pageWidth = 595;
    const pageHeight = 842;
    const margin = 50;
    const fontSize = 10;
    const lineHeight = 15;

    const pages = [];
    let currentPage = [];
    let y = pageHeight - margin;

    for (const line of lines) {
        const words = String(line || "").split(/\s+/);
        let currentLine = "";

        for (const word of words) {
            const testLine = currentLine
                ? currentLine + " " + word
                : word;

            if (testLine.length > 90 && currentLine) {
                currentPage.push({
                    text: currentLine,
                    y
                });

                y -= lineHeight;
                currentLine = word;

                if (y < margin) {
                    pages.push(currentPage);
                    currentPage = [];
                    y = pageHeight - margin;
                }
            } else {
                currentLine = testLine;
            }
        }

        if (currentLine) {
            currentPage.push({
                text: currentLine,
                y
            });

            y -= lineHeight;
        }

        if (y < margin) {
            pages.push(currentPage);
            currentPage = [];
            y = pageHeight - margin;
        }
    }

    if (currentPage.length) {
        pages.push(currentPage);
    }

    if (!pages.length) {
        pages.push([]);
    }

    const objects = [];

    function addObject(content) {
        objects.push(content);
        return objects.length;
    }

    const catalogId = addObject("");
    const pagesId = addObject("");
    const fontId = addObject(
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"
    );

    const pageIds = [];

    for (const page of pages) {
        let stream = "";

        for (const item of page) {
            stream +=
                `BT /F1 ${fontSize} Tf ` +
                `${margin} ${item.y} Td ` +
                `(${escapePDFText(item.text)}) Tj ET\n`;
        }

        const streamId = addObject(
            `<< /Length ${stream.length} >>\n` +
            `stream\n${stream}endstream`
        );

        const pageId = addObject(
            `<< /Type /Page /Parent ${pagesId} 0 R ` +
            `/MediaBox [0 0 ${pageWidth} ${pageHeight}] ` +
            `/Resources << /Font << /F1 ${fontId} 0 R >> >> ` +
            `/Contents ${streamId} 0 R >>`
        );

        pageIds.push(pageId);
    }

    objects[catalogId - 1] =
        `<< /Type /Catalog /Pages ${pagesId} 0 R >>`;

    objects[pagesId - 1] =
        `<< /Type /Pages /Kids [` +
        pageIds.map(id => `${id} 0 R`).join(" ") +
        `] /Count ${pageIds.length} >>`;

    let pdf = "%PDF-1.4\n";
    const offsets = [0];

    for (let i = 0; i < objects.length; i++) {
        offsets.push(Buffer.byteLength(pdf, "binary"));

        pdf +=
            `${i + 1} 0 obj\n` +
            `${objects[i]}\n` +
            `endobj\n`;
    }

    const xrefOffset = Buffer.byteLength(pdf, "binary");

    pdf += `xref\n0 ${objects.length + 1}\n`;
    pdf += "0000000000 65535 f \n";

    for (let i = 1; i < offsets.length; i++) {
        pdf +=
            String(offsets[i]).padStart(10, "0") +
            " 00000 n \n";
    }

    pdf +=
        `trailer\n` +
        `<< /Size ${objects.length + 1} /Root ${catalogId} 0 R >>\n` +
        `startxref\n${xrefOffset}\n%%EOF`;

    return Buffer.from(pdf, "binary");
}


/* =====================================================
   SUBMIT ASSIGNMENT
===================================================== */

router.post(
    "/submit",
    upload.array("files", MAX_FILES),
    async (req, res) => {

        const pool = getPool(req);

        // Keep the remaining submission code here.

        if (!pool) {
            return res.status(503).json({
                error: "Database is not available."
            });
        }

        const client = await pool.connect();

        try {
            const fullName = cleanText(req.body.full_name, 150);
            const registrationNumber = cleanText(
                req.body.registration_number,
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
            const assignmentTitle = cleanText(
                req.body.assignment_title,
                250
            );
            const subject = cleanText(
                req.body.subject,
                150
            );
            const academicLevel = cleanText(
                req.body.academic_level,
                100
            );
            const solutionStyle = cleanText(
                req.body.solution_style,
                100
            );
            const instructions = cleanText(
                req.body.instructions,
                5000
            );
            const questionsText = cleanText(
                req.body.questions_text,
                MAX_TEXT_LENGTH
            );

            if (
                !fullName ||
                !registrationNumber ||
                !institution ||
                !programme ||
                !assignmentTitle ||
                !subject ||
                !academicLevel
            ) {
                return res.status(400).json({
                    error: "Please complete all required student and assignment details."
                });
            }

            if (
                !questionsText &&
                (!req.files || req.files.length === 0)
            ) {
                return res.status(400).json({
                    error: "Enter assignment questions or upload reference files."
                });
            }

            if (questionsText.length > MAX_TEXT_LENGTH) {
                return res.status(400).json({
                    error: "The assignment text is too long."
                });
            }

            const accessToken = createToken();
            const accessTokenHash = hashToken(accessToken);

            await client.query("BEGIN");

            const result = await client.query(
                `INSERT INTO assignment_requests (
                    full_name,
                    registration_number,
                    institution,
                    programme,
                    assignment_title,
                    subject,
                    academic_level,
                    solution_style,
                    instructions,
                    questions_text,
                    status,
                    access_token_hash
                )
                VALUES (
                    $1, $2, $3, $4, $5, $6,
                    $7, $8, $9, $10, 'submitted', $11
                )
                RETURNING id, created_at`,
                [
                    fullName,
                    registrationNumber,
                    institution,
                    programme,
                    assignmentTitle,
                    subject,
                    academicLevel,
                    solutionStyle || "Detailed",
                    instructions,
                    questionsText,
                    accessTokenHash
                ]
            );

            const assignment = result.rows[0];

            for (const file of req.files || []) {
                await client.query(
                    `INSERT INTO assignment_request_files (
                        assignment_id,
                        original_filename,
                        mime_type,
                        file_size,
                        file_data
                    )
                    VALUES ($1, $2, $3, $4, $5)`,
                    [
                        assignment.id,
                        file.originalname,
                        file.mimetype,
                        file.size,
                        file.buffer
                    ]
                );
            }

            await client.query("COMMIT");

            return res.status(201).json({
                message: "Assignment submitted successfully.",
                assignmentId: assignment.id,
                accessToken,
                status: "submitted",
                createdAt: assignment.created_at
            });

        } catch (error) {
            await client.query("ROLLBACK");

            console.error(
                "Assignment submission error:",
                error
            );

            return res.status(500).json({
                error: "Failed to submit assignment. Please try again."
            });

        } finally {
            client.release();
        }
    }
);
  
/* =====================================================
   GENERATE AI ASSIGNMENT SOLUTION
===================================================== */

router.post("/:id/generate", async (req, res) => {
    const pool = getPool(req);

    if (!pool) {
        return res.status(503).json({
            error: "Database is not available."
        });
    }

    const assignmentId = req.params.id;
    const accessToken = req.headers["x-assignment-access-token"];

    if (!validUUID(assignmentId)) {
        return res.status(400).json({
            error: "Invalid assignment ID."
        });
    }

    if (!verifyToken(accessToken, "")) {
        // Token verification is performed against the stored hash below.
    }

    const client = await pool.connect();

    try {
        const assignmentResult = await client.query(
            `SELECT *
             FROM assignment_requests
             WHERE id = $1`,
            [assignmentId]
        );

        if (!assignmentResult.rows.length) {
            return res.status(404).json({
                error: "Assignment not found."
            });
        }

        const assignment = assignmentResult.rows[0];

        if (
            !accessToken ||
            !verifyToken(accessToken, assignment.access_token_hash)
        ) {
            return res.status(401).json({
                error: "Invalid assignment access token."
            });
        }

        if (assignment.generated_solution) {
            return res.json({
                message: "Assignment solution has already been generated.",
                assignmentId,
                status: assignment.status,
                preview: assignment.preview_content,
                amount: assignment.amount_kes
            });
        }

        if (!process.env.GEMINI_API_KEY) {
            return res.status(503).json({
                error: "AI service is not configured."
            });
        }

        const lockResult = await client.query(
            `UPDATE assignment_requests
             SET status = 'processing',
                 updated_at = NOW()
             WHERE id = $1
               AND generated_solution IS NULL
               AND status <> 'processing'
             RETURNING id`,
            [assignmentId]
        );

        if (!lockResult.rows.length) {
            return res.status(409).json({
                error: "Assignment is already being processed. Please try again shortly."
            });
        }

        const filesResult = await client.query(
            `SELECT original_filename, mime_type, file_data
             FROM assignment_request_files
             WHERE assignment_id = $1`,
            [assignmentId]
        );

        let referenceText = "";

        const imageParts = [];

        for (const file of filesResult.rows) {
            const extracted = await extractDocument(file);

            if (extracted) {
                referenceText +=
                    `\n\nREFERENCE FILE: ${file.original_filename}\n` +
                    extracted;
            } else if (
                file.mime_type &&
                file.mime_type.startsWith("image/")
            ) {
                const buffer = Buffer.isBuffer(file.file_data)
                    ? file.file_data
                    : Buffer.from(file.file_data);

                imageParts.push({
                    inlineData: {
                        mimeType: file.mime_type,
                        data: buffer.toString("base64")
                    }
                });
            }
        }

        const prompt = `
You are an academic assignment assistant for EduHub Kenya.

Prepare a high-quality, accurate and well-structured assignment solution.

IMPORTANT RULES:
1. Answer the questions supplied by the student.
2. Do not invent facts, statistics, sources, experiments or references.
3. If information is missing, clearly state the limitation.
4. Show all relevant formulas and calculation steps for engineering questions.
5. Explain assumptions used in calculations.
6. For theory questions, provide clear academic explanations with appropriate headings.
7. Use professional academic English.
8. Do not claim that a calculation, experiment or source has been verified if it has not.
9. Use the supplied reference material where relevant.
10. Keep the answer relevant to the student's academic level.

STUDENT DETAILS:
Name: ${assignment.full_name}
Institution: ${assignment.institution}
Programme: ${assignment.programme}
Academic level: ${assignment.academic_level}
Subject: ${assignment.subject}
Assignment title: ${assignment.assignment_title}
Preferred solution style: ${assignment.solution_style || "Detailed"}

STUDENT INSTRUCTIONS:
${assignment.instructions || "No additional instructions."}

ASSIGNMENT QUESTIONS:
${assignment.questions_text || "See uploaded reference files and images."}

REFERENCE MATERIAL:
${referenceText || "No additional extracted reference text."}

Return ONLY valid JSON using this structure:

{
  "engineering_count": 0,
  "theory_count": 0,
  "solution": "Complete assignment solution in Markdown format"
}

The engineering_count must be the number of engineering or numerical calculation questions.
The theory_count must be the number of theory or explanation questions.
The solution must contain the complete answer, not a summary.
`;

        const model = process.env.GEMINI_MODEL ||
            "gemini-2.5-flash-lite";

        const endpoint =
            `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${process.env.GEMINI_API_KEY}`;

        const parts = [
            { text: prompt },
            ...imageParts
        ];

        const aiResponse = await fetch(endpoint, {
            method: "POST",
            headers: {
                "Content-Type": "application/json"
            },
            body: JSON.stringify({
                contents: [
                    {
                        role: "user",
                        parts
                    }
                ],
                generationConfig: {
                    responseMimeType: "application/json",
                    responseSchema: {
                        type: "OBJECT",
                        properties: {
                            engineering_count: {
                                type: "INTEGER"
                            },
                            theory_count: {
                                type: "INTEGER"
                            },
                            solution: {
                                type: "STRING"
                            }
                        },
                        required: [
                            "engineering_count",
                            "theory_count",
                            "solution"
                        ]
                    },
                    temperature: 0.3,
                    maxOutputTokens: 7000
                }
            })
        });

        const aiData = await aiResponse.json();

        if (!aiResponse.ok) {
            console.error(
                "Gemini API error:",
                aiData
            );

            throw new Error(
                aiData.error?.message ||
                "AI generation failed."
            );
        }

        const generatedText =
            aiData.candidates?.[0]?.content?.parts
                ?.map(part => part.text || "")
                .join("");

        if (!generatedText) {
            throw new Error(
                "AI returned an empty response."
            );
        }

        const parsed = parseGeminiJSON(generatedText);

        const engineeringCount = Math.max(
            0,
            Number(parsed.engineering_count) || 0
        );

        const theoryCount = Math.max(
            0,
            Number(parsed.theory_count) || 0
        );

        const solution = cleanText(
            parsed.solution,
            100000
        );

        if (!solution) {
            throw new Error(
                "AI did not return a usable assignment solution."
            );
        }

        const amount = calculatePrice(
            engineeringCount,
            theoryCount
        );

        const preview = createPreview(solution);

        await client.query(
            `UPDATE assignment_requests
             SET engineering_count = $1,
                 theory_count = $2,
                 amount_kes = $3,
                 generated_solution = $4,
                 preview_content = $5,
                 status = 'generated',
                 updated_at = NOW()
             WHERE id = $6`,
            [
                engineeringCount,
                theoryCount,
                amount,
                solution,
                preview,
                assignmentId
            ]
        );

        return res.json({
            message: "Assignment solution generated successfully.",
            assignmentId,
            status: "generated",
            engineeringCount,
            theoryCount,
            amount,
            preview
        });

    } catch (error) {
        console.error(
            "Assignment generation error:",
            error
        );

        await client.query(
            `UPDATE assignment_requests
             SET status = 'submitted',
                 updated_at = NOW()
             WHERE id = $1
               AND status = 'processing'
               AND generated_solution IS NULL`,
            [assignmentId]
        ).catch(() => {});

        return res.status(500).json({
            error: "Failed to generate assignment solution.",
            details: process.env.NODE_ENV === "development"
                ? error.message
                : undefined
        });

    } finally {
        client.release();
    }
});
                
/* =====================================================
   CHECK ASSIGNMENT STATUS
===================================================== */

router.get("/:id/status", async (req, res) => {
    const pool = getPool();

    if (!pool) {
        return res.status(503).json({
            error: "Database is not available."
        });
    }

    const assignmentId = req.params.id;
    const accessToken = req.headers["x-assignment-access-token"];

    if (!validUUID(assignmentId)) {
        return res.status(400).json({
            error: "Invalid assignment ID."
        });
    }

    try {
        const result = await pool.query(
            `SELECT
                id,
                status,
                engineering_count,
                theory_count,
                amount_kes,
                preview_content,
                created_at,
                updated_at
             FROM assignment_requests
             WHERE id = $1
               AND access_token_hash = $2`,
            [
                assignmentId,
                hashToken(accessToken || "")
            ]
        );

        if (!result.rows.length) {
            return res.status(404).json({
                error: "Assignment not found or access token is invalid."
            });
        }

        const assignment = result.rows[0];

        return res.json({
            assignmentId: assignment.id,
            status: assignment.status,
            engineeringCount: assignment.engineering_count,
            theoryCount: assignment.theory_count,
            amount: assignment.amount_kes,
            preview: assignment.preview_content,
            createdAt: assignment.created_at,
            updatedAt: assignment.updated_at,
            paid: assignment.status === "paid"
        });

    } catch (error) {
        console.error(
            "Assignment status error:",
            error
        );

        return res.status(500).json({
            error: "Could not retrieve assignment status."
        });
    }
});


/* =====================================================
   RETRIEVE COMPLETE PAID SOLUTION
===================================================== */

router.get("/:id/full", async (req, res) => {
    const assignment = await getAuthorizedAssignment(
        req,
        res
    );

    if (!assignment) {
        return;
    }

    return res.json({
        message: "Payment verified. Complete solution is available.",
        assignmentId: assignment.id,
        status: assignment.status,
        student: {
            fullName: assignment.full_name,
            registrationNumber: assignment.registration_number,
            institution: assignment.institution,
            programme: assignment.programme
        },
        assignment: {
            title: assignment.assignment_title,
            subject: assignment.subject,
            academicLevel: assignment.academic_level
        },
        solution: assignment.generated_solution,
        payment: {
            receiptNumber: assignment.mpesa_receipt_number || null,
            amount: assignment.amount_kes,
            paidAt: assignment.paid_at || null
        }
    });
});


/* =====================================================
   DOWNLOAD COMPLETE PAID SOLUTION AS PDF
===================================================== */

router.get("/:id/pdf", async (req, res) => {
    const assignment = await getAuthorizedAssignment(
        req,
        res
    );

    if (!assignment) {
        return;
    }

    try {
        const lines = [
            "EDUHUB KENYA",
            "AI ASSIGNMENT SOLUTION",
            "",
            `Student: ${assignment.full_name}`,
            `Registration Number: ${assignment.registration_number}`,
            `Institution: ${assignment.institution}`,
            `Programme: ${assignment.programme}`,
            `Academic Level: ${assignment.academic_level}`,
            `Subject: ${assignment.subject}`,
            "",
            `Assignment Title: ${assignment.assignment_title}`,
            "",
            "PAYMENT DETAILS",
            `Amount Paid: KES ${assignment.amount_kes}`,
            `M-Pesa Receipt: ${assignment.mpesa_receipt_number || "Not available"}`,
            `Payment Date: ${
                assignment.paid_at
                    ? new Date(assignment.paid_at).toLocaleString("en-KE")
                    : "Not available"
            }`,
            "",
            "COMPLETE ASSIGNMENT SOLUTION",
            "",
            ...String(assignment.generated_solution || "")
                .split(/\r?\n/)
        ];

        const pdfBuffer = createPDF(lines);

        const filename =
            `EduHub-Assignment-${assignment.id}.pdf`;

        res.setHeader(
            "Content-Type",
            "application/pdf"
        );

        res.setHeader(
            "Content-Disposition",
            `attachment; filename="${filename}"`
        );

        res.setHeader(
            "Content-Length",
            pdfBuffer.length
        );

        return res.send(pdfBuffer);

    } catch (error) {
        console.error(
            "Assignment PDF error:",
            error
        );

        return res.status(500).json({
            error: "Could not create the assignment PDF."
        });
    }
});


/* =====================================================
   EXPORT ROUTER
===================================================== */

module.exports = router;
                
