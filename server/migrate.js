require('dotenv').config();
const fs = require('node:fs');
const path = require('node:path');
const { pool } = require('./db');

async function main() {
  await pool.query('CREATE TABLE IF NOT EXISTS schema_migrations (version VARCHAR(255) PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())');
  const directory = path.join(__dirname, '..', 'migrations');
  for (const file of fs.readdirSync(directory).filter(name => name.endsWith('.sql')).sort()) {
    const exists = await pool.query('SELECT 1 FROM schema_migrations WHERE version = $1', [file]);
    if (exists.rowCount) continue;
    const sql = fs.readFileSync(path.join(directory, file), 'utf8');
    const client = await pool.connect();
    try { await client.query('BEGIN'); await client.query(sql); await client.query('INSERT INTO schema_migrations(version) VALUES ($1)', [file]); await client.query('COMMIT'); console.log(`Applied ${file}`); }
    catch (error) { await client.query('ROLLBACK'); throw error; }
    finally { client.release(); }
  }
  await pool.end();
}
main().catch(error => { console.error(error); process.exitCode = 1; pool.end(); });
