const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const { z } = require('zod');
const db = require('./db');

const credentials = z.object({ email: z.string().email().max(320), password: z.string().min(10).max(128) });
function requireAuth(req, res, next) {
  const token = (req.get('authorization') || '').replace(/^Bearer\s+/i, '');
  try { const payload = jwt.verify(token, process.env.JWT_SECRET); req.user = { id: payload.sub, email: payload.email }; next(); }
  catch { res.status(401).json({ error: 'Sign in to continue.' }); }
}
function register(app) {
  app.post('/api/auth/register', async (req, res, next) => {
    try {
      if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) return res.status(503).json({ error: 'Authentication is not configured. Set a JWT_SECRET of at least 32 characters.' });
      const parsed = credentials.safeParse(req.body);
      if (!parsed.success) return res.status(400).json({ error: 'Use a valid email and a password with at least 10 characters.' });
      const email = parsed.data.email.toLowerCase().trim();
      const hash = await bcrypt.hash(parsed.data.password, 12);
      const result = await db.query('INSERT INTO users(email,password_hash) VALUES($1,$2) RETURNING id,email', [email, hash]);
      res.status(201).json(issueToken(result.rows[0]));
    } catch (error) { if (error.code === '23505') return res.status(409).json({ error: 'An account with that email already exists.' }); next(error); }
  });
  app.post('/api/auth/login', async (req, res, next) => {
    try {
      if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) return res.status(503).json({ error: 'Authentication is not configured. Set a JWT_SECRET of at least 32 characters.' });
      const parsed = credentials.safeParse(req.body);
      if (!parsed.success) return res.status(400).json({ error: 'Enter your email and password.' });
      const result = await db.query('SELECT id,email,password_hash FROM users WHERE email=$1', [parsed.data.email.toLowerCase().trim()]);
      if (!result.rowCount || !(await bcrypt.compare(parsed.data.password, result.rows[0].password_hash))) return res.status(401).json({ error: 'Email or password is incorrect.' });
      res.json(issueToken(result.rows[0]));
    } catch (error) { next(error); }
  });
}
function issueToken(user) { return { token: jwt.sign({ sub: user.id, email: user.email }, process.env.JWT_SECRET, { expiresIn: '7d', issuer: 'omnipost' }), user: { id: user.id, email: user.email } }; }
module.exports = { requireAuth, register };
