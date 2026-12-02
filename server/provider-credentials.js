const db = require('./db');

const cache = new Map();
const CACHE_MS = 5 * 60 * 1000;

async function getProviderCredential(name) {
  const fromEnvironment = process.env[name];
  if (fromEnvironment) return fromEnvironment;
  const cached = cache.get(name);
  if (cached && cached.expiresAt > Date.now()) return cached.value;

  const { data, error } = await db.client().rpc('get_oauth_credential', { credential_name: name });
  if (error) throw error;
  if (typeof data === 'string' && data.length) {
    cache.set(name, { value: data, expiresAt: Date.now() + CACHE_MS });
    return data;
  }
  return null;
}

module.exports = { getProviderCredential };
