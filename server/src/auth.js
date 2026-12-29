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

export const MAX_DEVICES = 5;
const deviceId = (tokenHash) => tokenHash.slice(0, 16);

// Logs a device in. Returns null when the account is already in use on the most devices allowed.
export function createSession(db, accountId, device = '', { logoutOthers = false } = {}) {
  const token = randomBytes(32).toString('hex');
  const now = Date.now();
  return db.tx(async (tx) => {
    await tx.run('DELETE FROM logins WHERE expires_at < ?', now);
    if (logoutOthers) await tx.run('DELETE FROM logins WHERE account_id = ?', accountId);
    if ((await tx.get('SELECT COUNT(*) AS n FROM logins WHERE account_id = ?', accountId)).n >= MAX_DEVICES) return null;
    await tx.run('INSERT INTO logins (token_hash, account_id, expires_at, device, added_at, last_seen) VALUES (?, ?, ?, ?, ?, ?)',
      sha(token), accountId, now + SESSION_MS, device, now, now);
    return token;
  });
}

// Returns the account that is logged in with this token, if any.
export async function sessionUser(db, token) {
  const s = await db.get(`SELECT a.id, a.username, l.expires_at, l.last_seen FROM logins l JOIN accounts a ON a.id = l.account_id
                          WHERE l.token_hash = ? AND l.expires_at > ?`, sha(token), Date.now());
  if (!s) return null;
  // Write at most once an hour, to save database work.
  if (s.last_seen < Date.now() - DAY / 24 || s.expires_at < Date.now() + SESSION_MS - DAY)
    await db.run('UPDATE logins SET expires_at = ?, last_seen = ? WHERE token_hash = ?', Date.now() + SESSION_MS, Date.now(), sha(token));
  return { id: s.id, username: s.username, device: deviceId(sha(token)) };
}

export async function listDevices(db, accountId) {
  const rows = await db.all('SELECT * FROM logins WHERE account_id = ? AND expires_at > ? ORDER BY added_at, token_hash', accountId, Date.now());
  return rows.map((r) => ({ id: deviceId(r.token_hash), name: r.device || 'Unknown device', addedAt: r.added_at, lastSeen: r.last_seen }));
}
export const removeDevice = (db, accountId, id) => db.run('DELETE FROM logins WHERE account_id = ? AND substr(token_hash, 1, 16) = ?', accountId, id);

export function deviceName(req) {
  const ua = String(req.headers['user-agent'] ?? '');
  const model = /Android [\d.]+; ([^;)]+?)(?: Build\/[^;)]*)?[;)]/.exec(ua)?.[1];
  const system = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad'
    : /Android/.test(ua) ? (model && !['K', 'wv'].includes(model) ? model : /Mobile/.test(ua) ? 'Android phone' : 'Android tablet')
    : /Windows/.test(ua) ? 'Windows' : /Macintosh/.test(ua) ? (/Chrome|Firefox/.test(ua) ? 'Mac' : 'Mac or iPad') : // an iPad says it is a Mac
     /Linux/.test(ua) ? 'Linux' : '';
  const program = /; wv\)/.test(ua) ? 'App' : /Edg/.test(ua) ? 'Edge' : /Firefox|FxiOS/.test(ua) ? 'Firefox'
    : /Chrome|CriOS/.test(ua) ? 'Chrome' : /Safari/.test(ua) ? 'Safari' : '';
  return [program, system].filter(Boolean).join(' on ').slice(0, 80) || 'Unknown device';
}

export const endSession = (db, token) => db.run('DELETE FROM logins WHERE token_hash = ?', sha(token));
