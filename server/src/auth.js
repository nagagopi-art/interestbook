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

export async function createSession(db, accountId) {
  const token = randomBytes(32).toString('hex');
  await db.run('DELETE FROM logins WHERE expires_at < ?', Date.now());
  await db.run('INSERT INTO logins (token_hash, account_id, expires_at) VALUES (?, ?, ?)', sha(token), accountId, Date.now() + SESSION_MS);
  return token;
}

// Returns the account that is logged in with this token, if any.
export async function sessionUser(db, token) {
  const s = await db.get(`SELECT a.id, a.username, l.expires_at FROM logins l JOIN accounts a ON a.id = l.account_id
                          WHERE l.token_hash = ? AND l.expires_at > ?`, sha(token), Date.now());
  if (!s) return null;
  // Renew at most once a day, to save database writes.
  if (s.expires_at < Date.now() + SESSION_MS - DAY)
    await db.run('UPDATE logins SET expires_at = ? WHERE token_hash = ?', Date.now() + SESSION_MS, sha(token));
  return { id: s.id, username: s.username };
}

export const endSession = (db, token) => db.run('DELETE FROM logins WHERE token_hash = ?', sha(token));
