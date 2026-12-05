require("dotenv").config();

const express = require("express");
const cors = require("cors");
const { Pool } = require("pg");

const authRoutes = require("./auth");
const profileRoutes = require("./profile");
const academicProfileRoutes = require("./academic-profile");

const app = express();
const PORT = process.env.PORT || 10000;

// CORS configuration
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
        "Authorization"
    ]
}));

app.use(express.json({ limit: "10mb" }));

// PostgreSQL connection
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

// API homepage
app.get("/", (req, res) => {
    res.json({
        service: "EduHub Kenya API",
        status: "online",
        version: "1.0.0"
    });
});

// General health check
app.get("/api/health", (req, res) => {
    res.json({
        service: "EduHub Kenya API",
        status: "online",
        database: pool ? "configured" : "not configured"
    });
});

// Database health check
app.get("/api/db-health", async (req, res) => {
    if (!pool) {
        return res.status(503).json({
            status: "error",
            message: "Database connection is not configured."
        });
    }

    try {
        const result = await pool.query(`
            SELECT
                NOW() AS server_time,
                current_database() AS database
        `);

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

// Authentication routes
app.use("/api/auth", authRoutes);

// Student account routes
app.use("/api/student", profileRoutes);

// Student academic profile routes
app.use(
    "/api/student/academic-profile",
    academicProfileRoutes
);

// 404 handler
app.use((req, res) => {
    res.status(404).json({
        error: "API endpoint not found."
    });
});

// General error handler
app.use((error, req, res, next) => {
    console.error("Server error:", error.message);

    res.status(500).json({
        error: "An internal server error occurred."
    });
});

// Start server
const server = app.listen(PORT, "0.0.0.0", () => {
    console.log(
        `EduHub Kenya API running on port ${PORT}`
    );
});

// Graceful shutdown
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
