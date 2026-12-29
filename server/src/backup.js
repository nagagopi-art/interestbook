// Usage: node src/backup.js <folder>   Saves a dated copy and keeps the newest 14.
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
const old = readdirSync(dir).filter((f) => /^interest-\d{4}-\d\d-\d\d\.db$/.test(f)).sort().slice(0, -14);
for (const f of old) rmSync(join(dir, f));
console.log(`Backup saved: ${join(dir, name)}`);
