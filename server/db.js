const { Pool } = require('pg');

const pool = new Pool({
  // Supabase is PostgreSQL, so its pooler URI can be used directly here.
  // Keep DATABASE_URL as the default for existing deployments.
  connectionString: process.env.SUPABASE_DB_URL || process.env.DATABASE_URL,
  max: Number(process.env.PGPOOL_MAX) || 3,
  connectionTimeoutMillis: 5000,
  idleTimeoutMillis: 10000,
  ssl: process.env.PGSSL === 'true' ? { rejectUnauthorized: true } : undefined
});
pool.on('error', error => console.error('Unexpected PostgreSQL pool error:', error.message));
module.exports = { pool, query: (text, params) => pool.query(text, params) };
