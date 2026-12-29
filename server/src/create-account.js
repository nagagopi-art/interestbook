// Used by the online setup. Reads the username and password from two lines of input.
// "--check" only tells whether an account exists (exit code 0 = yes).
import { readFileSync } from 'node:fs';
import { openDb } from './db.js';
import { hashPassword } from './auth.js';
import { DATABASE } from './config.js';

const db = await openDb(DATABASE);
const exists = !!(await db.get('SELECT 1 AS x FROM accounts'));
if (process.argv[2] === '--check') process.exit(exists ? 0 : 1);
const [username = '', password = ''] = readFileSync(0, 'utf8').split('\n');
if (exists) throw new Error('An account already exists');
if (!username.trim() || username.trim().length > 50 || password.length < 8 || password.length > 200) throw new Error('Give a username and a password of at least 8 characters');
await db.run('INSERT INTO accounts (id, username, password) VALUES (1, ?, ?)', username.trim(), hashPassword(password));
await db.close();
console.log('Account created');
