// Usage: npm run reset-password -- "new password"              (the first account)
//        npm run reset-password -- "new password" "username"   (another account)
import { openDb } from './db.js';
import { hashPassword } from './auth.js';
import { DATABASE } from './config.js';

const next = process.argv[2] ?? '';
if (next.length < 8) {
  console.error('Give a new password of at least 8 characters:\n  npm run reset-password -- "new password"');
  process.exit(1);
}
const db = await openDb(DATABASE);
const user = await (process.argv[3]
  ? db.get('SELECT * FROM accounts WHERE LOWER(username) = LOWER(?)', process.argv[3])
  : db.get('SELECT * FROM accounts WHERE id = 1'));
if (!user) {
  console.error('There is no such account.');
  process.exit(1);
}
await db.run('UPDATE accounts SET password = ? WHERE id = ?', hashPassword(next), user.id);
await db.run('DELETE FROM logins WHERE account_id = ?', user.id);
await db.close();
console.log(`Password changed. Log in as "${user.username}".`);
