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
