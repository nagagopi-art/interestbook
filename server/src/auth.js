import { randomBytes, scryptSync, timingSafeEqual, createHash } from 'node:crypto';

const DAY = 86400000;
const SESSION_MS = 365 * DAY; // counted from the last use, so people stay logged in until they log out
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

export async function validSession(db, token) {
  const s = await db.get('SELECT expires_at FROM sessions WHERE token_hash = ? AND expires_at > ?', sha(token), Date.now());
  if (!s) return false;
  // Renew at most once a day, to save database writes.
  if (s.expires_at < Date.now() + SESSION_MS - DAY)
    await db.run('UPDATE sessions SET expires_at = ? WHERE token_hash = ?', Date.now() + SESSION_MS, sha(token));
  return true;
}

export const endSession = (db, token) => db.run('DELETE FROM sessions WHERE token_hash = ?', sha(token));
