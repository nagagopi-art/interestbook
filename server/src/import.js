// Copies a backup file (interest.db) into an empty online database.
// Usage: put DATABASE_URL in the environment, then: npm run import -- path/to/interest.db
import { existsSync } from 'node:fs';
import { openDb, copyAll } from './db.js';
import { DATABASE_URL } from './config.js';

const file = process.argv[2];
if (!DATABASE_URL || !file || !existsSync(file)) {
  console.error('Set DATABASE_URL and give an existing backup file.');
  process.exit(1);
}
const [from, to] = [await openDb({ file }), await openDb({ url: DATABASE_URL })];
await copyAll(from, to);
await from.close();
await to.close();
console.log('All data copied. Log in with the same username and password.');
