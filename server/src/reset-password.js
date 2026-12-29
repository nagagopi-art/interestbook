// Usage: npm run reset-password -- "new password"
import { openDb } from './db.js';
import { hashPassword } from './auth.js';
import { DATABASE } from './config.js';

const next = process.argv[2] ?? '';
if (next.length < 8) {
  console.error('Give a new password of at least 8 characters:\n  npm run reset-password -- "new password"');
  process.exit(1);
}
const db = await openDb(DATABASE);
const user = await db.get('SELECT username FROM users');
if (!user) {
  console.error('No account exists yet. Open the app to create one.');
  process.exit(1);
}
await db.run('UPDATE users SET password = ?', hashPassword(next));
await db.run('DELETE FROM sessions');
await db.close();
console.log(`Password changed. Log in as "${user.username}".`);
