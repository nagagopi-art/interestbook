import { randomBytes, scryptSync, timingSafeEqual, createHash } from 'node:crypto';

const SESSION_MS = 90 * 86400000;
const sha = (s) => createHash('sha256').update(s).digest('hex');

export function hashPassword(password) {
  const salt = randomBytes(16);
  return `${salt.toString('hex')}:${scryptSync(password, salt, 64).toString('hex')}`;
}

export function checkPassword(password, stored) {
  const [salt, hash] = stored.split(':').map((h) => Buffer.from(h, 'hex'));
  return timingSafeEqual(scryptSync(password, salt, 64), hash);
}

export async function createSession(db) {
  const token = randomBytes(32).toString('hex');
  await db.run('DELETE FROM sessions WHERE expires_at < ?', Date.now());
  await db.run('INSERT INTO sessions (token_hash, expires_at) VALUES (?, ?)', sha(token), Date.now() + SESSION_MS);
  return token;
}

export const validSession = async (db, token) =>
  !!(await db.get('SELECT 1 AS ok FROM sessions WHERE token_hash = ? AND expires_at > ?', sha(token), Date.now()));

export const endSession = (db, token) => db.run('DELETE FROM sessions WHERE token_hash = ?', sha(token));
