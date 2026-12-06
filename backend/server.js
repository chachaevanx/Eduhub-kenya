require("dotenv").config();

const express = require("express");
const cors = require("cors");
const { Pool } = require("pg");

const authRoutes = require("./auth");
const profileRoutes = require("./profile");
const academicProfileRoutes = require("./academic-profile");
const mpesaRoutes = require("./mpesa");
const reportsRoutes = require("./reports");
const reportPdfRoutes = require("./report-pdf");
const reportPaymentRoutes = require("./report-payments");
const assignmentRoutes = require("./assignments");
const assignmentPaymentRoutes = require("./assignment-payments");

const app = express();
const PORT = process.env.PORT || 10000;

/* =========================================
   CORS CONFIGURATION
========================================= */

app.use(cors({
    origin: [
        "https://chachaevanx.github.io"
    ],
    methods: [
        "GET",
        "POST",
        "PUT",
        "PATCH",
        "DELETE",
        "OPTIONS"
    ],
    allowedHeaders: [
        "Content-Type",
        "Authorization",
        "X-Report-Access-Token",
        "X-Assignment-Access-Token"
    ]
}));

/* =========================================
   REQUEST BODY
========================================= */

app.use(express.json({
    limit: "10mb"
}));

/* =========================================
   NEON DATABASE CONNECTION
========================================= */

const pool = process.env.DATABASE_URL
    ? new Pool({
        connectionString: process.env.DATABASE_URL,
        ssl: {
            rejectUnauthorized: false
        },
        max: 10,
        idleTimeoutMillis: 30000,
        connectionTimeoutMillis: 10000
    })
    : null;

app.locals.pool = pool;

/* =========================================
   EDUHUB AI CHAT CONFIGURATION
========================================= */

const chatSystemPrompt = `
You are EduHub Guide, the official AI assistant
for EduHub Kenya.

Your role is to help visitors and students understand
and use the EduHub Kenya learning platform.

PLATFORM INFORMATION:

- EduHub Kenya is a learning platform serving
  university, college, TVET and KMTC students.
- Students can register and select their education
  level: Certificate, Diploma, Degree, Master's
  or PhD.
- The platform includes student accounts and
  academic profiles.
- It provides an AI Assignment Solver.
- It provides an AI Report Generator.
- The Report Generator helps students prepare
  academic reports using their supplied materials,
  data and instructions.
- The platform offers short courses, including
  computer packages, web design, programming,
  artificial intelligence and related IT skills.
- The platform includes student learning and
  community features.

KNOWN PRICING INFORMATION:

- Undergraduate, Diploma and Certificate
  subscriptions: KSh 100 per four months.
- Master's and PhD subscriptions:
  KSh 500 per semester.
- Short-course certificate download fee:
  KSh 100.
- Project idea service: KSh 200 per project.

IMPORTANT RULES:

1. Answer clearly, politely and accurately.
2. Keep answers reasonably short and practical.
3. Guide visitors to register or log in when relevant.
4. Never invent features, payment status, deadlines,
   contacts, or prices.
5. If you do not know something, say so honestly.
6. Do not claim to access student accounts,
   payments or private records.
7. Do not request passwords, API keys or payment
   PINs.
8. If a visitor needs technical assistance that you
   cannot provide, direct them to the official
   EduHub Kenya website.
9. Stay focused on EduHub Kenya and student learning.
`;

const GEMINI_API_KEY = process.env.GEMINI_API_KEY;
const OPENAI_API_KEY = process.env.OPENAI_API_KEY;

const GEMINI_MODEL =
    process.env.GEMINI_MODEL || "gemini-2.5-flash";

const OPENAI_MODEL =
    process.env.OPENAI_MODEL || "gpt-4.1-mini";

/* =========================================
   BASIC CHAT REQUEST LIMIT
========================================= */

const chatRequestCounts = new Map();

function checkChatLimit(req, res, next) {
    const ip = req.ip || req.socket.remoteAddress;
    const now = Date.now();
    const windowMs = 60 * 1000;
    const maxRequests = 20;

    let record = chatRequestCounts.get(ip);

    if (!record || now - record.startedAt > windowMs) {
        record = {
            startedAt: now,
            count: 0
        };
    }

    record.count += 1;
    chatRequestCounts.set(ip, record);

    if (record.count > maxRequests) {
        return res.status(429).json({
            error: "Too many chat requests. Please wait one minute and try again."
        });
    }

    next();
}

/* =========================================
   GEMINI AI PROVIDER
========================================= */

async function askGemini(message) {
    if (!GEMINI_API_KEY) {
        throw new Error("Gemini API key is not configured.");
    }

    const response = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`,
        {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                "x-goog-api-key": GEMINI_API_KEY
            },
            body: JSON.stringify({
                system_instruction: {
                    parts: [
                        {
                            text: chatSystemPrompt
                        }
                    ]
                },
                contents: [
                    {
                        role: "user",
                        parts: [
                            {
                                text: message
                            }
                        ]
                    }
                ],
                generationConfig: {
                    temperature: 0.4,
                    maxOutputTokens: 700
                }
            }),
            signal: AbortSignal.timeout(30000)
        }
    );

    const data = await response.json();

    if (!response.ok) {
        throw new Error(
            `Gemini request failed with status ${response.status}.`
        );
    }

    const answer = data.candidates?.[0]?.content?.parts
        ?.map(part => part.text || "")
        .join("")
        .trim();

    if (!answer) {
        throw new Error("Gemini returned an empty response.");
    }

    return answer;
}

/* =========================================
   OPENAI FALLBACK PROVIDER
========================================= */

async function askOpenAI(message) {
    if (!OPENAI_API_KEY) {
        throw new Error("OpenAI API key is not configured.");
    }

    const response = await fetch(
        "https://api.openai.com/v1/responses",
        {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                "Authorization": `Bearer ${OPENAI_API_KEY}`
            },
            body: JSON.stringify({
                model: OPENAI_MODEL,
                instructions: chatSystemPrompt,
                input: message,
                max_output_tokens: 700
            }),
            signal: AbortSignal.timeout(30000)
        }
    );

    const data = await response.json();

    if (!response.ok) {
        throw new Error(
            `OpenAI request failed with status ${response.status}.`
        );
    }

    let answer = data.output_text || "";

    if (!answer && Array.isArray(data.output)) {
        answer = data.output
            .flatMap(item => item.content || [])
            .filter(item => item.type === "output_text")
            .map(item => item.text || "")
            .join("");
    }

    answer = answer.trim();

    if (!answer) {
        throw new Error("OpenAI returned an empty response.");
    }

    return answer;
}

/* =========================================
   EDUHUB AI CHAT ENDPOINT
========================================= */

app.post(
    "/api/chat",
    checkChatLimit,
    async (req, res) => {
        const message = typeof req.body?.message === "string"
            ? req.body.message.trim()
            : "";

        if (!message) {
            return res.status(400).json({
                error: "Please enter a message."
            });
        }

        if (message.length > 2000) {
            return res.status(400).json({
                error: "Your message is too long. Please use 2000 characters or fewer."
            });
        }

        if (!GEMINI_API_KEY && !OPENAI_API_KEY) {
            return res.status(503).json({
                error: "AI chat is temporarily unavailable."
            });
        }

        /* Try Gemini first */

        if (GEMINI_API_KEY) {
            try {
                const answer = await askGemini(message);

                return res.json({
                    success: true,
                    reply: answer,
                    provider: "gemini"
                });

            } catch (error) {
                console.error(
                    "Gemini chat unavailable:",
                    error.message
                );
            }
        }

        /* Use OpenAI if Gemini fails */

        if (OPENAI_API_KEY) {
            try {
                const answer = await askOpenAI(message);

                return res.json({
                    success: true,
                    reply: answer,
                    provider: "openai"
                });

            } catch (error) {
                console.error(
                    "OpenAI chat unavailable:",
                    error.message
                );
            }
        }

        return res.status(502).json({
            error: "Our AI assistants are temporarily unavailable. Please try again shortly."
        });
    }
);

/* =========================================
   ROOT ENDPOINT
========================================= */

app.get("/", (req, res) => {
    res.json({
        service: "EduHub Kenya API",
        status: "online",
        version: "1.0.0"
    });
});

/* =========================================
   API HEALTH CHECK
========================================= */

app.get("/api/health", (req, res) => {
    res.json({
        service: "EduHub Kenya API",
        status: "online",
        database: pool
            ? "configured"
            : "not configured",
        aiChat: (
            GEMINI_API_KEY || OPENAI_API_KEY
        )
            ? "configured"
            : "not configured"
    });
});

/* =========================================
   DATABASE HEALTH CHECK
========================================= */

app.get("/api/db-health", async (req, res) => {

    if (!pool) {
        return res.status(503).json({
            status: "error",
            message: "Database connection is not configured."
        });
    }

    try {
        const result = await pool.query(
            `SELECT
                NOW() AS server_time,
                current_database() AS database`
        );

        return res.json({
            status: "connected",
            database: result.rows[0].database,
            server_time: result.rows[0].server_time
        });

    } catch (error) {
        console.error(
            "Database connection failed:",
            error.message
        );

        return res.status(503).json({
            status: "error",
            message: "Database connection failed."
        });
    }
});

/* =========================================
   AUTHENTICATION ROUTES
========================================= */

app.use(
    "/api/auth",
    authRoutes
);

/* =========================================
   STUDENT PROFILE ROUTES
========================================= */

app.use(
    "/api/student",
    profileRoutes
);

/* =========================================
   STUDENT ACADEMIC PROFILE ROUTES
========================================= */

app.use(
    "/api/student/academic-profile",
    academicProfileRoutes
);

/* =========================================
   STUDENT SUBSCRIPTION M-PESA ROUTES
========================================= */

app.use(
    "/api/payments/mpesa",
    mpesaRoutes
);

/* =========================================
   REPORT PAYMENT ROUTES
========================================= */

app.use(
    "/api/reports/payments",
    reportPaymentRoutes
);

/* =========================================
   AI REPORT GENERATION ROUTES
========================================= */

app.use(
    "/api/reports",
    reportsRoutes
);

/* =========================================
   REPORT PDF ROUTES
========================================= */

app.use(
    "/api/reports",
    reportPdfRoutes
);

/* =========================================
   AI ASSIGNMENT SOLVER ROUTES
========================================= */

app.use(
    "/api/assignments",
    assignmentRoutes
);

/* =========================================
   AI ASSIGNMENT SOLVER PAYMENT ROUTES
========================================= */

app.use(
    "/api/assignments/payments",
    assignmentPaymentRoutes
);

/* =========================================
   404 HANDLER
========================================= */

app.use((req, res) => {
    res.status(404).json({
        error: "API endpoint not found."
    });
});

/* =========================================
   GLOBAL ERROR HANDLER
========================================= */

app.use((error, req, res, next) => {
    console.error(
        "Server error:",
        error.message
    );

    res.status(500).json({
        error: "An internal server error occurred."
    });
});

/* =========================================
   START SERVER
========================================= */

const server = app.listen(PORT, "0.0.0.0", () => {
    console.log(
        `EduHub Kenya API running on port ${PORT}`
    );
});

/* =========================================
   GRACEFUL SHUTDOWN
========================================= */

async function shutdown() {
    console.log(
        "Shutting down EduHub Kenya API..."
    );

    server.close(async () => {
        if (pool) {
            await pool.end();
        }

        process.exit(0);
    });
}

process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
