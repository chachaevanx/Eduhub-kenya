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

const app = express();
const PORT = process.env.PORT || 10000;

app.use(cors({
    origin: ["https://chachaevanx.github.io"],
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
        "X-Report-Access-Token"
    ]
}));

app.use(express.json({ limit: "10mb" }));

const pool = process.env.DATABASE_URL
    ? new Pool({
        connectionString: process.env.DATABASE_URL,
        ssl: { rejectUnauthorized: false },
        max: 10,
        idleTimeoutMillis: 30000,
        connectionTimeoutMillis: 10000
    })
    : null;

app.locals.pool = pool;

app.get("/", (req, res) => {
    res.json({
        service: "EduHub Kenya API",
        status: "online",
        version: "1.0.0"
    });
});

app.get("/api/health", (req, res) => {
    res.json({
        service: "EduHub Kenya API",
        status: "online",
        database: pool ? "configured" : "not configured"
    });
});

app.get("/api/db-health", async (req, res) => {
    if (!pool) {
        return res.status(503).json({
            status: "error",
            message: "Database connection is not configured."
        });
    }

    try {
        const result = await pool.query(
            "SELECT NOW() AS server_time, current_database() AS database"
        );

        res.json({
            status: "connected",
            database: result.rows[0].database,
            server_time: result.rows[0].server_time
        });
    } catch (error) {
        console.error(
            "Database connection failed:",
            error.message
        );

        res.status(503).json({
            status: "error",
            message: "Database connection failed."
        });
    }
});

app.use("/api/auth", authRoutes);
app.use("/api/student", profileRoutes);

app.use(
    "/api/student/academic-profile",
    academicProfileRoutes
);

app.use("/api/payments/mpesa", mpesaRoutes);

// Existing AI report routes
app.use("/api/reports", reportsRoutes);

// New PDF preparation and secure download routes
app.use("/api/reports", reportPdfRoutes);

app.use((req, res) => {
    res.status(404).json({
        error: "API endpoint not found."
    });
});

app.use((error, req, res, next) => {
    console.error("Server error:", error.message);

    res.status(500).json({
        error: "An internal server error occurred."
    });
});

const server = app.listen(PORT, "0.0.0.0", () => {
    console.log(
        `EduHub Kenya API running on port ${PORT}`
    );
});

async function shutdown() {
    console.log("Shutting down EduHub Kenya API...");

    server.close(async () => {
        if (pool) {
            await pool.end();
        }

        process.exit(0);
    });
}

process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
