const express = require("express");
const crypto = require("crypto");
const multer = require("multer");
const path = require("path");
const mammoth = require("mammoth");
const pdfParse = require("pdf-parse");

const router = express.Router();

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
    return req.app.locals.pool;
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
   SUBMIT ASSIGNMENT
   POST /api/assignments/submit
========================================= */

router.post(
    "/submit",
    (req, res, next) => {
        upload.array("assignmentFiles", MAX_FILES)(
            req,
            res,
            error => {
                if (error) {
                    return res.status(400).json({
                        error: error.message
                    });
                }

                next();
            }
        );
    },
    async (req, res) => {
        const pool = getPool(req);

        if (!pool) {
            return res.status(503).json({
                error: "Database is unavailable."
            });
        }

        const fullName = cleanText(req.body.fullName, 200);
        const registration = cleanText(req.body.regNumber, 100);
        const institution = cleanText(req.body.institution, 200);
        const programme = cleanText(req.body.programme, 200);
        const title = cleanText(req.body.assignmentTitle, 500);
        const subject = cleanText(req.body.subject, 200);
        const level = cleanText(req.body.level, 100);
        const questions = cleanText(req.body.questions, 30000);
        const style = cleanText(req.body.solutionStyle, 200);
        const instructions = cleanText(req.body.instructions, 5000);

        const files = req.files || [];

        if (
            !fullName ||
            !registration ||
            !institution ||
            !title ||
            !subject
        ) {
            return res.status(400).json({
                error: "Complete all required student and assignment details."
            });
        }

        if (!questions && !files.length) {
            return res.status(400).json({
                error: "Paste your questions or upload an assignment."
            });
        }

        const accessToken = createToken();
        const accessTokenHash = hashToken(accessToken);

        let client;

        try {
            client = await pool.connect();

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
                    access_token_hash,
                    status
                )
                VALUES (
                    $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'submitted'
                )
                RETURNING id, assignment_title, status, created_at`,
                [
                    fullName,
                    registration,
                    institution,
                    programme,
                    title,
                    subject,
                    level,
                    style,
                    instructions,
                    questions,
                    accessTokenHash
                ]
            );

            const assignment = result.rows[0];

            for (const file of files) {
                await client.query(
                    `INSERT INTO assignment_request_files (
                        assignment_id,
                        original_filename,
                        mime_type,
                        file_size,
                        file_data
                    )
                    VALUES ($1,$2,$3,$4,$5)`,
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
                success: true,
                message: "Assignment request saved.",
                assignment,
                accessToken,
                uploaded_files: files.length
            });

        } catch (error) {
            if (client) {
                await client.query("ROLLBACK").catch(() => {});
            }

            console.error(
                "Assignment submission error:",
                error.message
            );

            return res.status(500).json({
                error: "Unable to save your assignment."
            });

        } finally {
            if (client) {
                client.release();
            }
        }
    }
);
/* =========================================
   GENERATE AI SOLUTION
   POST /api/assignments/:id/generate
========================================= */

router.post("/:id/generate", async (req, res) => {
    const pool = getPool(req);

    if (!pool) {
        return res.status(503).json({
            error: "Database is unavailable."
        });
    }

    if (!process.env.GEMINI_API_KEY) {
        return res.status(503).json({
            error: "Gemini AI is not configured."
        });
    }

    const id = req.params.id;
    const token = req.headers["x-assignment-access-token"];

    if (!validUUID(id)) {
        return res.status(400).json({
            error: "Invalid assignment ID."
        });
    }

    if (!token || token.length < 40) {
        return res.status(401).json({
            error: "Assignment access token is required."
        });
    }

    let client;
    let started = false;

    try {
        client = await pool.connect();

        await client.query("BEGIN");

        const result = await client.query(
            `SELECT *
             FROM assignment_requests
             WHERE id = $1
             FOR UPDATE`,
            [id]
        );

        if (!result.rows.length) {
            await client.query("ROLLBACK");

            return res.status(404).json({
                error: "Assignment not found."
            });
        }

        const assignment = result.rows[0];

        if (!verifyToken(token, assignment.access_token_hash)) {
            await client.query("ROLLBACK");

            return res.status(403).json({
                error: "Invalid assignment access token."
            });
        }

        if (
            assignment.status === "generated" ||
            assignment.status === "awaiting_payment" ||
            assignment.status === "paid"
        ) {
            await client.query("COMMIT");

            return res.json({
                success: true,
                status: assignment.status,
                preview: assignment.preview_content,
                engineering_count: assignment.engineering_count,
                theory_count: assignment.theory_count,
                amount_kes: assignment.amount_kes
            });
        }

        if (assignment.status === "processing") {
            await client.query("ROLLBACK");

            return res.status(409).json({
                error: "Your assignment is already being processed."
            });
        }

        await client.query(
            `UPDATE assignment_requests
             SET status = 'processing',
                 updated_at = NOW()
             WHERE id = $1`,
            [id]
        );

        await client.query("COMMIT");

        client.release();
        client = null;
        started = true;

        /* Read uploaded files */

        const fileResult = await pool.query(
            `SELECT original_filename, mime_type, file_data
             FROM assignment_request_files
             WHERE assignment_id = $1`,
            [id]
        );

        let sourceText = assignment.questions_text || "";
        const imageParts = [];

        for (const file of fileResult.rows) {
            const buffer = Buffer.from(file.file_data);
            const ext = path.extname(
                file.original_filename
            ).toLowerCase();

            if ([".pdf", ".docx", ".txt"].includes(ext)) {
                const extracted = await extractDocument(file);

                sourceText +=
                    "\n\nDOCUMENT: " +
                    file.original_filename +
                    "\n" +
                    extracted;
            }

            if ([".jpg", ".jpeg", ".png"].includes(ext)) {
                const mimeType =
                    ext === ".jpg" || ext === ".jpeg"
                        ? "image/jpeg"
                        : "image/png";

                imageParts.push({
                    inlineData: {
                        mimeType,
                        data: buffer.toString("base64")
                    }
                });
            }

            if (sourceText.length > MAX_TEXT) {
                sourceText = sourceText.slice(0, MAX_TEXT);
            }
        }

        if (!sourceText.trim() && !imageParts.length) {
            throw new Error(
                "No readable assignment questions were found."
            );
        }

        /* Detailed academic instructions */

        const systemInstructions = `
You are EduHub Kenya's professional academic assignment-solving assistant.

Your responsibility is to analyse the assignment and provide a complete,
accurate, well-organised solution to EVERY question.

IMPORTANT QUESTION-BY-QUESTION RULE:

1. Read the entire assignment before solving.
2. Identify every numbered question.
3. Identify every lettered or numbered sub-question.
4. Preserve the original question numbering.
5. Never combine separate questions into one answer.
6. Never skip a question.
7. Give every question its own heading.
8. Give every sub-question its own labelled solution.
9. Answer questions in the same order as the source assignment.

ENGINEERING, MATHEMATICS AND NUMERICAL QUESTIONS:

For EACH calculation-based question, use this structure:

QUESTION [NUMBER]: [QUESTION TITLE]

Step 1: Given information
- List all supplied values.
- Include units.
- Identify relevant conditions.

Step 2: Required
- State exactly what must be calculated or proved.

Step 3: Relevant formula
- Write the correct formula.
- Define each variable.
- Explain why the formula applies.

Step 4: Substitution
- Substitute the supplied values into the formula.
- Preserve the correct units.

Step 5: Step-by-step calculation
- Show each mathematical operation.
- Do not jump directly to the final result.
- Show intermediate values where useful.
- Explain important transformations.

Step 6: Final answer
- Clearly state the final result.
- Include the correct units.
- Apply appropriate significant figures.

Step 7: Interpretation
- Briefly explain what the result means where appropriate.

For derivations:
- Begin with the governing principle or equation.
- Show every important algebraic step.
- Explain how the final expression is obtained.

For circuit questions:
- Identify the relevant circuit laws.
- Show the equations and substitutions.
- Explain current, voltage and resistance calculations.

For physics questions:
- Identify the physical principles involved.
- Show the equations, substitutions and units.

THEORY AND DESCRIPTIVE QUESTIONS:

For EACH theory question, use this structure where appropriate:

QUESTION [NUMBER]: [QUESTION TITLE]

1. Introduction or definition.
2. Explanation of the main concepts.
3. Detailed discussion organised into logical points.
4. Relevant examples or applications.
5. Advantages, disadvantages or comparisons where requested.
6. Conclusion.

Use clear academic language appropriate to the student's academic level.

MULTIPLE-PART QUESTIONS:

- Use separate labels such as (a), (b), (c).
- Solve each part independently.
- Show calculations for every numerical sub-question.
- Do not omit any sub-question.

DIAGRAMS AND TABLES:

- Include relevant tables where they improve understanding.
- If a diagram is required, provide a clear labelled text description
  when an actual diagram cannot be rendered.
- Never claim that a diagram has been drawn when it has not.

ACADEMIC ACCURACY:

- Do not invent measurements, experimental results, references or facts.
- Do not silently assume missing information.
- State clearly when information is insufficient.
- If an assumption is necessary, identify it explicitly.
- Check calculations and units before giving the final answer.
- Follow the student's requested solution style without sacrificing clarity.

QUESTION CLASSIFICATION:

- Count complex engineering, mathematical, numerical and calculation-based
  questions as engineering questions.
- Count descriptive and theory questions as theory questions.
- Count one numbered multi-part question as one question when its parts
  belong to the same main question.
- Do not count assignment instructions as questions.
- Do not count the same question twice.
- The sum of engineering_count and theory_count must represent
  the number of main questions.

PRICING:

- Engineering questions cost KSh 30 each.
- Theory questions cost KSh 50 once for the entire assignment.
- Mixed assignments combine the two charges.

Return a complete solution, not merely an outline.

The solution must be a readable academic document with separate headings
and detailed working for every question.

Return ONLY a valid JSON object matching the required response schema.
Do not use Markdown code fences around the JSON.
`;

        const prompt = `
STUDENT: ${assignment.full_name}

INSTITUTION: ${assignment.institution}

PROGRAMME: ${assignment.programme || "Not provided"}

ACADEMIC LEVEL: ${assignment.academic_level || "Not specified"}

SUBJECT: ${assignment.subject}

ASSIGNMENT TITLE: ${assignment.assignment_title}

SOLUTION STYLE:
${assignment.solution_style || "Detailed step-by-step solutions"}

ADDITIONAL STUDENT INSTRUCTIONS:
${assignment.instructions || "None"}

ASSIGNMENT QUESTIONS AND SOURCE MATERIAL:

${sourceText || "Read and solve the questions in the uploaded assignment images."}

IMPORTANT:
Solve every question separately.
Preserve the original numbering.
Show all necessary calculation steps.
Do not provide only final answers.
`;

        /* Gemini structured response schema */

        const responseSchema = {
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
            ],
            propertyOrdering: [
                "engineering_count",
                "theory_count",
                "solution"
            ]
        };

        let parsed = null;
        let lastParseError = null;

        /* Try AI generation and safe parsing */

        for (let attempt = 1; attempt <= 2; attempt++) {
            const response = await fetch(
                "https://generativelanguage.googleapis.com/v1beta/models/" +
                encodeURIComponent(GEMINI_MODEL) +
                ":generateContent",
                {
                    method: "POST",
                    headers: {
                        "Content-Type": "application/json",
                        "x-goog-api-key": process.env.GEMINI_API_KEY
                    },
                    body: JSON.stringify({
                        systemInstruction: {
                            parts: [{
                                text: systemInstructions
                            }]
                        },
                        contents: [{
                            role: "user",
                            parts: [
                                {
                                    text: prompt +
                                        (attempt === 2
                                            ? "\n\nReturn the complete valid JSON response. Do not omit any question. Ensure every engineering answer contains numbered calculation steps."
                                            : "")
                                },
                                ...imageParts
                            ]
                        }],
                        generationConfig: {
                            temperature: 0.2,
                            maxOutputTokens: 7000,
                            responseMimeType: "application/json",
                            responseSchema
                        }
                    })
                }
            );

            const data = await response.json();

            if (!response.ok) {
                console.error(
                    "Gemini API error:",
                    data.error?.message || response.status
                );

                throw new Error(
                    data.error?.message || "Gemini API request failed."
                );
            }

            const candidate = data.candidates?.[0];

            if (!candidate) {
                throw new Error(
                    "Gemini returned no solution candidate."
                );
            }

            if (candidate.finishReason === "MAX_TOKENS") {
                throw new Error(
                    "The AI response was too long. Please try a shorter assignment."
                );
            }

            const raw = candidate.content?.parts
                ?.map(part => part.text || "")
                .join("\n") || "";

            try {
                parsed = parseGeminiJSON(raw);
                break;

            } catch (parseError) {
                lastParseError = parseError;

                console.error(
                    "Assignment AI JSON parsing attempt " +
                    attempt + ":",
                    parseError.message
                );
            }
        }

        if (!parsed) {
            throw lastParseError ||
                new Error("Unable to read the AI response.");
        }

        const engineering = Number(parsed.engineering_count);
        const theory = Number(parsed.theory_count);
        const solution = String(parsed.solution || "").trim();

        if (
            !Number.isSafeInteger(engineering) ||
            !Number.isSafeInteger(theory) ||
            engineering < 0 ||
            theory < 0 ||
            engineering + theory < 1 ||
            engineering + theory > 200 ||
            solution.length < 100
        ) {
            throw new Error(
                "The AI returned an invalid question classification or incomplete solution."
            );
        }

        /* Calculate assignment price */

        const amount = calculatePrice(engineering, theory);
        const preview = createPreview(solution);

        /* Save generated solution */

        await pool.query(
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
                engineering,
                theory,
                amount,
                solution,
                preview,
                id
            ]
        );

        return res.json({
            success: true,
            message: "Assignment solution generated.",
            assignment_id: id,
            status: "generated",
            engineering_count: engineering,
            theory_count: theory,
            engineering_cost: engineering * 30,
            theory_cost: theory > 0 ? 50 : 0,
            amount_kes: amount,
            currency: "KES",
            preview,
            payment_required: true
        });

    } catch (error) {
        console.error(
            "Assignment AI error:",
            error.message
        );

        if (started) {
            await pool.query(
                `UPDATE assignment_requests
                 SET status = 'submitted',
                     updated_at = NOW()
                 WHERE id = $1
                   AND status = 'processing'`,
                [id]
            ).catch(() => {});
        }

        return res.status(500).json({
            error: "Unable to generate the assignment solution. Please try again."
        });

    } finally {
        if (client) {
            client.release();
        }
    }
});
/* =========================================
   CHECK ASSIGNMENT STATUS
   GET /api/assignments/:id/status
========================================= */

router.get("/:id/status", async (req, res) => {
    const pool = getPool(req);

    if (!pool) {
        return res.status(503).json({
            error: "Database is unavailable."
        });
    }

    const id = req.params.id;
    const token = req.headers["x-assignment-access-token"];

    if (!validUUID(id)) {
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
                access_token_hash,
                created_at,
                updated_at
             FROM assignment_requests
             WHERE id = $1`,
            [id]
        );

        if (!result.rows.length) {
            return res.status(404).json({
                error: "Assignment not found."
            });
        }

        const item = result.rows[0];

        if (!verifyToken(token, item.access_token_hash)) {
            return res.status(403).json({
                error: "Invalid assignment access token."
            });
        }

        return res.json({
            success: true,
            assignment_id: item.id,
            status: item.status,
            engineering_count: item.engineering_count,
            theory_count: item.theory_count,
            amount_kes: item.amount_kes,
            preview: item.preview_content,
            created_at: item.created_at,
            updated_at: item.updated_at
        });

    } catch (error) {
        console.error(
            "Assignment status error:",
            error.message
        );

        return res.status(500).json({
            error: "Unable to retrieve assignment status."
        });
    }
});

/* =========================================
   EXPORT ROUTER
========================================= */

module.exports = router;
