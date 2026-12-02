const { Pool } = require('pg');

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  max: Number(process.env.PGPOOL_MAX) || 3,
  connectionTimeoutMillis: 5000,
  idleTimeoutMillis: 10000,
  ssl: process.env.PGSSL === 'true' ? { rejectUnauthorized: true } : undefined
});
pool.on('error', error => console.error('Unexpected PostgreSQL pool error:', error.message));
module.exports = { pool, query: (text, params) => pool.query(text, params) };
