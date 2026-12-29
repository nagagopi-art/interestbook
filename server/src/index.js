import { networkInterfaces } from 'node:os';
import { openDb } from './db.js';
import { createApp } from './app.js';
import { DATABASE, DATABASE_URL, DB_FILE, HOST, PORT, TIME_ZONE, SETUP_CODE, OPERATOR_NAME, CONTACT_EMAIL } from './config.js';

// Render erases local files on every restart, so never keep the data there by accident.
if (process.env.RENDER && !DATABASE_URL && !process.env.DB_FILE)
  throw new Error('Set DATABASE_URL to your Neon connection string. Without it, Render would erase all data.');

const db = await openDb(DATABASE);
createApp(db, { timeZone: TIME_ZONE, setupCode: SETUP_CODE, operator: OPERATOR_NAME, email: CONTACT_EMAIL }).listen(PORT, HOST, (err) => {
  if (err) throw err;
  console.log('Interest Book is running');
  if (!DATABASE_URL) {
    console.log(`  This PC:   http://localhost:${PORT}`);
    for (const [name, list] of Object.entries(networkInterfaces()))
      for (const a of list)
        if (a.family === 'IPv4' && !a.internal) console.log(`  Phone app: http://${a.address}:${PORT}   (${name})`);
  }
  console.log(`  Database:  ${DATABASE_URL ? 'PostgreSQL' : DB_FILE}`);
});
