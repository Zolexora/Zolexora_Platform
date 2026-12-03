const { Pool } = require("pg");

if (!process.env.DATABASE_URL) {
  throw new Error("DATABASE_URL is not set — add it to Infisical (/MaunKavach) or set it on Render.");
}

const caCert = process.env.DATABASE_CA_CERT || process.env.PG_CA_CERT;
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: {
    rejectUnauthorized: process.env.DATABASE_SSL_REJECT_UNAUTHORIZED !== "false",
    ...(caCert ? { ca: caCert } : {}),
  }
});

pool.on("error", (err) => {
  console.error("Unexpected Postgres pool error:", err);
});

module.exports = { pool };
