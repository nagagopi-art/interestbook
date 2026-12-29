// One small interface over two databases:
//   SQLite      - a file, used on a PC or your own server
//   PostgreSQL  - used when DATABASE_URL is set (for example Neon)
// get/all/run take SQL with ? placeholders. tx(fn) runs fn(q) in a transaction; use only q inside it.
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const schema = (t) => `
  CREATE TABLE IF NOT EXISTS accounts (
    id INTEGER PRIMARY KEY,                  -- every account is equal and separate
    username TEXT NOT NULL,
    password TEXT NOT NULL,
    full_name TEXT NOT NULL DEFAULT '',
    business TEXT NOT NULL DEFAULT '',
    phone TEXT NOT NULL DEFAULT '',
    recovery TEXT NOT NULL DEFAULT ''        -- hash of the recovery code; empty until one is made
  );
  CREATE UNIQUE INDEX IF NOT EXISTS accounts_username ON accounts(LOWER(username));
  CREATE TABLE IF NOT EXISTS logins (
    token_hash TEXT PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    expires_at BIGINT NOT NULL,
    device TEXT NOT NULL DEFAULT '',         -- for example "Chrome on Windows"
    added_at BIGINT NOT NULL DEFAULT 0,
    last_seen BIGINT NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS borrowers (
    id ${t.id},
    account_id INTEGER NOT NULL DEFAULT 1,   -- whose records these are; loans, payments and proofs follow the person
    name TEXT NOT NULL,
    phone TEXT NOT NULL DEFAULT '',
    address TEXT NOT NULL DEFAULT ''
  );
  -- money columns are integer paise
  CREATE TABLE IF NOT EXISTS loans (
    id ${t.id},
    borrower_id INTEGER NOT NULL REFERENCES borrowers(id),
    principal BIGINT NOT NULL CHECK (principal > 0),
    rate_type TEXT NOT NULL CHECK (rate_type IN ('daily','monthly','yearly','fixed')),
    rate DOUBLE PRECISION NOT NULL DEFAULT 0,
    fixed_interest BIGINT NOT NULL DEFAULT 0,
    start_date TEXT NOT NULL,
    start_time TEXT NOT NULL DEFAULT '',     -- HH:MM, or empty when not known; interest counts days only
    due_date TEXT,
    notes TEXT NOT NULL DEFAULT ''
  );
  CREATE INDEX IF NOT EXISTS loans_borrower ON loans(borrower_id);
  CREATE TABLE IF NOT EXISTS payments (
    id ${t.id},
    loan_id INTEGER NOT NULL REFERENCES loans(id) ON DELETE CASCADE,
    date TEXT NOT NULL,
    amount BIGINT NOT NULL CHECK (amount > 0),
    kind TEXT NOT NULL CHECK (kind IN ('payment','principal','discount')),
    time TEXT NOT NULL DEFAULT '',
    notes TEXT NOT NULL DEFAULT ''
  );
  CREATE INDEX IF NOT EXISTS payments_loan ON payments(loan_id);
  CREATE TABLE IF NOT EXISTS proofs (
    id ${t.id},
    borrower_id INTEGER NOT NULL REFERENCES borrowers(id) ON DELETE CASCADE,
    type TEXT NOT NULL CHECK (type IN ('aadhaar','pan','other')),
    number TEXT NOT NULL DEFAULT '',         -- Aadhaar: last 4 digits only
    photo ${t.blob},                         -- JPEG
    added_on TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS proofs_borrower ON proofs(borrower_id);
  CREATE TABLE IF NOT EXISTS phone_checks (
    borrower_id INTEGER PRIMARY KEY REFERENCES borrowers(id) ON DELETE CASCADE,
    phone TEXT NOT NULL,                     -- the number that was checked
    code TEXT,
    expires_at BIGINT,
    tries INTEGER NOT NULL DEFAULT 0,
    verified_on TEXT
  );`;

const SQLITE_SCHEMA = schema({ id: 'INTEGER PRIMARY KEY', blob: 'BLOB' });

export async function openDb({ file, url }) {
  const db = await (url ? openPostgres(url) : openSqlite(file));
  await db.tx((q) => upgrade(q, db.kind));
  return db;
}

// Databases made before there were several logins had one user in "users" and its logins in "sessions".
async function upgrade(q, kind) {
  const columns = kind === 'postgres'
    ? await q.all("SELECT column_name AS name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'borrowers'")
    : await q.all("SELECT name FROM pragma_table_info('borrowers')");
  if (!columns.some((c) => c.name === 'account_id')) await q.run('ALTER TABLE borrowers ADD COLUMN account_id INTEGER NOT NULL DEFAULT 1');
  await q.run('CREATE INDEX IF NOT EXISTS borrowers_account ON borrowers(account_id)');

  // For a short time there could be only 5 accounts.
  if (kind === 'postgres') await q.run('ALTER TABLE accounts DROP CONSTRAINT IF EXISTS accounts_id_check');
  else if ((await q.get("SELECT sql FROM sqlite_master WHERE name = 'accounts'")).sql.includes('BETWEEN 1 AND 5')) {
    const logins = await q.all('SELECT token_hash, account_id, expires_at FROM logins');
    await q.exec('DROP TABLE logins; DROP INDEX accounts_username; ALTER TABLE accounts RENAME TO accounts_old;' + SQLITE_SCHEMA);
    await q.exec('INSERT INTO accounts (id, username, password, full_name, business, phone) SELECT id, username, password, full_name, business, phone FROM accounts_old; DROP TABLE accounts_old;');
    for (const l of logins) await q.run('INSERT INTO logins (token_hash, account_id, expires_at) VALUES (?, ?, ?)', ...Object.values(l));
  }

  for (const [table, column, type] of [['accounts', 'recovery', "TEXT NOT NULL DEFAULT ''"], ['logins', 'device', "TEXT NOT NULL DEFAULT ''"],
    ['loans', 'start_time', "TEXT NOT NULL DEFAULT ''"], ['payments', 'time', "TEXT NOT NULL DEFAULT ''"],
    ['logins', 'added_at', 'BIGINT NOT NULL DEFAULT 0'], ['logins', 'last_seen', 'BIGINT NOT NULL DEFAULT 0']]) {
    if (kind === 'postgres') await q.run(`ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS ${column} ${type}`);
    else if (!(await q.all(`SELECT name FROM pragma_table_info('${table}')`)).some((c) => c.name === column))
      await q.run(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
  }

  const old = await q.get(kind === 'postgres' ? "SELECT to_regclass('public.users') AS name" : "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'users'");
  if (!old?.name) return;
  await q.run('INSERT INTO accounts (id, username, password) SELECT id, username, password FROM users WHERE NOT EXISTS (SELECT 1 FROM accounts)');
  await q.run('INSERT INTO logins (token_hash, account_id, expires_at) SELECT token_hash, 1, expires_at FROM sessions WHERE EXISTS (SELECT 1 FROM accounts WHERE id = 1)');
  await q.run('DROP TABLE sessions');
  await q.run('DROP TABLE users');
}

async function openSqlite(file) {
  const { DatabaseSync } = await import('node:sqlite');
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
  const raw = new DatabaseSync(file);
  raw.exec('PRAGMA foreign_keys = ON;' + SQLITE_SCHEMA);
  const q = {
    get: async (sql, ...p) => raw.prepare(sql).get(...p),
    all: async (sql, ...p) => raw.prepare(sql).all(...p),
    run: async (sql, ...p) => Number(raw.prepare(sql).run(...p).changes),
    exec: async (sql) => raw.exec(sql),
  };
  // There is one connection, so everything else waits while a transaction is open.
  let queue = Promise.resolve();
  const wait = (fn) => {
    const result = queue.then(fn);
    queue = result.catch(() => {});
    return result;
  };
  return {
    kind: 'sqlite',
    get: (...a) => wait(() => q.get(...a)),
    all: (...a) => wait(() => q.all(...a)),
    run: (...a) => wait(() => q.run(...a)),
    tx: (fn) => wait(async () => {
      raw.exec('BEGIN IMMEDIATE');
      try {
        const result = await fn(q);
        raw.exec('COMMIT');
        return result;
      } catch (e) {
        raw.exec('ROLLBACK');
        throw e;
      }
    }),
    close: async () => raw.close(),
  };
}

async function openPostgres(url) {
  const { default: pg } = await import('pg');
  const pool = new pg.Pool({
    // Always check the server's certificate; newer pg versions would treat 'require' as weaker.
    connectionString: url.replace(/sslmode=(prefer|require|verify-ca)\b/, 'sslmode=verify-full'),
    max: 5,
    connectionTimeoutMillis: 20000,
    types: { getTypeParser: (oid, format) => (oid === 20 ? Number : pg.types.getTypeParser(oid, format)) }, // BIGINT as number
  });
  pool.on('error', (e) => console.error('Idle database connection closed:', e.message)); // Neon does this when it sleeps
  const on = (client) => {
    const query = (sql, p) => {
      let n = 0;
      return client.query(sql.replace(/\?/g, () => `$${++n}`), p);
    };
    return {
      get: async (sql, ...p) => (await query(sql, p)).rows[0],
      all: async (sql, ...p) => (await query(sql, p)).rows,
      run: async (sql, ...p) => (await query(sql, p)).rowCount,
      exec: (sql) => client.query(sql),
    };
  };
  const tx = async (fn) => {
    const client = await pool.connect();
    let broken;
    try {
      await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock(4000)'); // one change at a time, like SQLite
      const result = await fn(on(client));
      await client.query('COMMIT');
      return result;
    } catch (e) {
      await client.query('ROLLBACK').catch((err) => { broken = err; });
      throw e;
    } finally {
      client.release(broken);
    }
  };
  await tx((q) => q.exec(schema({ id: 'INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY', blob: 'BYTEA' })));
  return { kind: 'postgres', ...on(pool), tx, close: () => pool.end() };
}

// Copies everything except who is logged in into an empty database of either kind.
export async function copyAll(from, to) {
  await from.tx((src) => to.tx(async (dst) => {
    if (await dst.get('SELECT 1 AS x FROM accounts') || await dst.get('SELECT 1 AS x FROM borrowers'))
      throw new Error('The target database already has data');
    for (const table of ['accounts', 'borrowers', 'loans', 'payments', 'proofs', 'phone_checks']) {
      const key = table === 'phone_checks' ? 'borrower_id' : 'id';
      let last = 0;
      for (;;) {
        // Small batches, because photos are large.
        const rows = await src.all(`SELECT * FROM ${table} WHERE ${key} > ? ORDER BY ${key} LIMIT ${table === 'proofs' ? 10 : 500}`, last);
        if (!rows.length) break;
        for (const row of rows) {
          const cols = Object.keys(row);
          await dst.run(`INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`, ...Object.values(row));
        }
        last = rows.at(-1)[key];
      }
      if (to.kind === 'postgres' && !['accounts', 'phone_checks'].includes(table) && last)
        await dst.get('SELECT setval(pg_get_serial_sequence(?, ?), ?)', table, 'id', last);
    }
  }));
}

export async function saveCopy(db, file) {
  const copy = await openDb({ file });
  try {
    await copyAll(db, copy);
  } finally {
    await copy.close();
  }
}
