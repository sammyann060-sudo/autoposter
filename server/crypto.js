const crypto = require('node:crypto');
function key() {
  const raw = process.env.TOKEN_ENCRYPTION_KEY || '';
  if (!/^[a-f\d]{64}$/i.test(raw)) throw new Error('TOKEN_ENCRYPTION_KEY must be 64 hex characters (32 bytes).');
  return Buffer.from(raw, 'hex');
}
function encrypt(value) {
  if (!value) return null;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key(), iv);
  const data = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  return `v1:${iv.toString('base64')}:${cipher.getAuthTag().toString('base64')}:${data.toString('base64')}`;
}
function decrypt(value) {
  if (!value) return null;
  const [version, iv, tag, body] = value.split(':');
  if (version !== 'v1' || !iv || !tag || !body) throw new Error('Unsupported encrypted token format.');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key(), Buffer.from(iv, 'base64'));
  decipher.setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(body, 'base64')), decipher.final()]).toString('utf8');
}
module.exports = { encrypt, decrypt };
