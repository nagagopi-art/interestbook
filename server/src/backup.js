// Usage: node src/backup.js <folder>   Saves a dated copy and deletes copies older than 80 days
// (the privacy page promises that backups are gone within 90 days).
import { mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { openDb, saveCopy } from './db.js';
import { DATABASE } from './config.js';

const dir = process.argv[2];
if (!dir) throw new Error('Give a backup folder');
mkdirSync(dir, { recursive: true });
const name = `interest-${new Date().toISOString().slice(0, 10)}.db`;
const part = join(dir, `${name}.part`);
rmSync(part, { force: true });
const db = await openDb(DATABASE);
await saveCopy(db, part);
await db.close();
renameSync(part, join(dir, name));
const oldest = `interest-${new Date(Date.now() - 80 * 864e5).toISOString().slice(0, 10)}.db`;
const old = readdirSync(dir).filter((f) => /^interest-\d{4}-\d\d-\d\d\.db$/.test(f) && f < oldest);
for (const f of old) rmSync(join(dir, f));
console.log(`Backup saved: ${join(dir, name)}`);
