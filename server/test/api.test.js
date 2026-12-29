import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';
import EmbeddedPostgres from 'embedded-postgres';
import { openDb, copyAll } from '../src/db.js';
import { createApp } from '../src/app.js';

const freePort = () => new Promise((resolve) => {
  const s = createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
});

// Starts a real, temporary PostgreSQL server; returns a function that opens a new empty database on it.
async function startPostgres(t) {
  const dir = mkdtempSync(join(tmpdir(), 'ib-pg-'));
  const port = await freePort();
  const pg = new EmbeddedPostgres({
    databaseDir: join(dir, 'data'), port, user: 'postgres', password: 'test', persistent: false,
    initdbFlags: ['--encoding=UTF8', '--locale=C'], onLog: () => {}, onError: () => {},
  });
  await pg.initialise();
  await pg.start();
  const opened = [];
  t.after(async () => {
    for (const db of opened) await db.close();
    await pg.stop();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  });
  let name;
  const connect = async () => {
    const db = await openDb({ url: `postgres://postgres:test@127.0.0.1:${port}/${name}` });
    opened.push(db);
    return db;
  };
  const create = async () => {
    name = `t${opened.length}`;
    await pg.createDatabase(name);
    return connect();
  };
  return Object.assign(create, { again: connect });
}

// The live database was made by the first version, with one user.
async function upgradeTest(newDb, reopen) {
  let db = await newDb();
  await db.tx(async (q) => {
    await q.run('CREATE TABLE users (id INTEGER PRIMARY KEY CHECK (id = 1), username TEXT NOT NULL, password TEXT NOT NULL)');
    await q.run('CREATE TABLE sessions (token_hash TEXT PRIMARY KEY, expires_at BIGINT NOT NULL)');
    await q.run("INSERT INTO users VALUES (1, 'me@example.com', 'hash')");
    await q.run("INSERT INTO sessions VALUES ('abc', 9999999999999)");
    await q.run("INSERT INTO borrowers (name) VALUES ('Old person')");
    await q.run('DROP INDEX borrowers_account');
    await q.run('ALTER TABLE borrowers DROP COLUMN account_id');
  });
  for (let i = 0; i < 2; i++) {
    db = await reopen(db);
    assert.deepEqual({ ...(await db.get('SELECT * FROM accounts')) }, { id: 1, username: 'me@example.com', password: 'hash', full_name: '', business: '', phone: '' });
    assert.deepEqual({ ...(await db.get('SELECT * FROM logins')) }, { token_hash: 'abc', account_id: 1, expires_at: 9999999999999 });
    assert.equal((await db.get('SELECT * FROM borrowers')).account_id, 1, 'old records belong to the owner');
  }
}
// Version 1.5 allowed only accounts 1 to 5; everything must survive removing that limit.
async function limitTest(newDb, reopen) {
  let db = await newDb();
  await db.tx(async (q) => {
    await q.exec(`DROP TABLE logins; DROP TABLE accounts;
      CREATE TABLE accounts (id INTEGER PRIMARY KEY CHECK (id BETWEEN 1 AND 5), username TEXT NOT NULL, password TEXT NOT NULL,
        full_name TEXT NOT NULL DEFAULT '', business TEXT NOT NULL DEFAULT '', phone TEXT NOT NULL DEFAULT '');
      CREATE UNIQUE INDEX accounts_username ON accounts(LOWER(username));
      CREATE TABLE logins (token_hash TEXT PRIMARY KEY, account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, expires_at BIGINT NOT NULL);
      INSERT INTO accounts VALUES (1, 'me', 'h1', 'Me', 'Biz', '9'), (5, 'five', 'h5', '', '', '');
      INSERT INTO logins VALUES ('abc', 1, 99), ('def', 5, 98);
      INSERT INTO borrowers (account_id, name) VALUES (5, 'Kept');`);
  });
  const read = async () => JSON.stringify([await db.all('SELECT * FROM accounts WHERE id < 6 ORDER BY id'), await db.all('SELECT * FROM logins ORDER BY token_hash'), await db.all('SELECT * FROM borrowers')]);
  const before = await read();
  for (let i = 0; i < 2; i++) {
    db = await reopen(db);
    assert.equal(await read(), before);
  }
  await db.run("INSERT INTO accounts (id, username, password) VALUES (6, 'six', 'h6')");
  await assert.rejects(db.run("INSERT INTO accounts (id, username, password) VALUES (7, 'SIX', 'h')"), 'names stay unique');
  await db.run('DELETE FROM accounts WHERE id = 5');
  assert.equal((await db.get('SELECT COUNT(*) AS n FROM logins')).n, 1, 'deleting an account still ends its logins');
}
test('upgrade on SQLite', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ib-up-'));
  const file = join(dir, 'x.db');
  let last;
  await upgradeTest(async () => (last = await openDb({ file })), async (db) => { await db.close(); return (last = await openDb({ file })); });
  await last.close();
  rmSync(file);
  await limitTest(async () => (last = await openDb({ file })), async (db) => { await db.close(); return (last = await openDb({ file })); });
  await last.close();
  rmSync(dir, { recursive: true, force: true });
});
test('upgrade on PostgreSQL', async (t) => {
  const start = await startPostgres(t);
  await upgradeTest(start, () => start.again());
  await limitTest(start, () => start.again());
});

test('api on SQLite', (t) => apiTest(t, () => openDb({ file: ':memory:' })));
test('api on PostgreSQL', async (t) => apiTest(t, await startPostgres(t)));

async function apiTest(t, newDb) {
  const db = await newDb();
  const app = createApp(db, { now: () => new Date('2026-04-01T06:00:00Z'), setupCode: 'open-sesame' });
  const server = app.listen(0);
  t.after(() => { server.close(); server.closeAllConnections(); });
  await new Promise((r) => server.once('listening', r));
  let token = '';
  const call = async (method, path, body, headers = {}) => {
    const res = await fetch(`http://localhost:${server.address().port}/api${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }), ...headers },
      body: body && JSON.stringify(body),
    });
    const txt = await res.text();
    return { status: res.status, headers: res.headers, body: res.headers.get('content-type')?.includes('json') ? JSON.parse(txt) : txt };
  };

  assert.equal((await call('GET', '/loans')).status, 401);
  assert.equal((await call('POST', '/setup', { username: 'raju', password: 'short', setupCode: 'open-sesame' })).status, 400);
  assert.equal((await call('POST', '/setup', { username: 'raju', password: 'password1' })).status, 403, 'setup code needed');
  token = (await call('POST', '/setup', { username: 'raju', password: 'password1', setupCode: 'open-sesame' })).body.token;
  assert.equal((await call('POST', '/setup', { username: 'x', password: 'password1' })).status, 409);
  assert.equal((await call('POST', '/login', { username: 'raju', password: 'nope' })).status, 401);
  assert.equal((await call('POST', '/login', { username: 'Raju', password: 'password1' })).status, 200);
  assert.equal((await call('GET', '/status', null, { Origin: 'http://localhost' })).headers.get('access-control-allow-origin'), 'http://localhost');
  assert.equal((await call('GET', '/status', null, { Origin: 'http://evil.example' })).headers.get('access-control-allow-origin'), null);

  const good = { borrower: { name: 'Sita', phone: '99' }, principal: 100000, rateType: 'monthly', rate: 2, startDate: '2026-01-01', dueDate: '2026-03-01' };
  for (const change of [{ principal: 0 }, { principal: 'abc' }, { principal: '' }, { rate: -1 }, { rate: '' }, { startDate: '2026-02-30' },
    { startDate: '2026-05-01' }, { dueDate: '2025-01-01' }, { rateType: 'x' }, { borrower: { name: ' ' } }, { borrower: null }])
    assert.equal((await call('POST', '/loans', { ...good, ...change })).status, 400, JSON.stringify(change));
  assert.equal((await call('GET', '/borrowers')).body.length, 0, 'failed loans leave no person behind');

  const loan = (await call('POST', '/loans', good)).body;
  assert.equal(loan.interestDue, 6000);
  assert.equal(loan.days, 90);
  assert.equal(loan.status, 'overdue');

  const p = `/loans/${loan.id}/payments`;
  assert.equal((await call('POST', p, { date: '2025-12-01', amount: 10 })).status, 400);
  assert.equal((await call('POST', p, { date: '2026-04-02', amount: 10 })).status, 400);
  assert.match((await call('POST', p, { date: '2026-02-01', amount: 102001 })).body.error, /only ₹1,02,000 was due/);
  let r = (await call('POST', p, { date: '2026-02-01', amount: 52000 })).body;
  assert.equal(r.totalDue, 52000);
  assert.equal((await call('GET', `/loans/${loan.id}?asOf=2026-03-01`)).body.totalDue, 51000);
  assert.equal((await call('PUT', `/loans/${loan.id}`, { ...good, principal: 40000 })).status, 400, 'edit may not strand payments');
  assert.equal((await call('GET', `/loans/${loan.id}`)).body.principal, 100000, 'failed edit is rolled back');
  r = (await call('POST', p, { date: '2026-04-01', amount: 51500 })).body;
  r = (await call('POST', p, { date: '2026-04-01', amount: 500, kind: 'discount' })).body;
  assert.equal(r.status, 'closed');
  assert.equal(r.closedOn, '2026-04-01');

  const d = (await call('GET', '/dashboard')).body;
  assert.equal(d.totals.totalReceived, 103500);
  assert.equal(d.totals.totalDue, 0);
  assert.equal(d.counts.closed, 1);

  const person = `/borrowers/${loan.borrowerId}`;
  assert.equal((await call('POST', `${person}/proofs`, { type: 'aadhaar', number: '2341 2341 2347' })).status, 400);
  assert.equal((await call('POST', `${person}/proofs`, { type: 'pan', number: 'ABC1234' })).status, 400);
  assert.equal((await call('POST', `${person}/proofs`, { type: 'pan' })).status, 400);
  assert.equal((await call('POST', `${person}/proofs`, { type: 'other', photo: btoa('<svg onload=x>') })).status, 400);
  let who = (await call('POST', `${person}/proofs`, { type: 'aadhaar', number: '2341 2341 2346' })).body;
  assert.equal(who.proofs[0].number, '2346', 'only the last 4 digits are stored');
  const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(300000)]).toString('base64');
  who = (await call('POST', `${person}/proofs`, { type: 'pan', number: 'abcpd1234e', photo: jpeg })).body;
  assert.equal(who.proofs[1].number, 'ABCPD1234E');
  const photo = `/proofs/${who.proofs[1].id}/photo`;
  assert.equal((await call('GET', photo)).headers.get('content-type'), 'image/jpeg');
  assert.equal((await call('GET', photo, null, { Authorization: '' })).status, 401);
  assert.equal((await call('POST', `${person}/proofs`, { type: 'pan', photo: jpeg }, { Authorization: '' })).status, 401);
  assert.equal((await call('DELETE', `/proofs/${who.proofs[1].id}`)).status, 200);

  assert.equal((await call('POST', `${person}/phone-code`)).status, 400, 'phone too short');
  await call('PUT', person, { name: 'Sita', phone: '9876543210' });
  const code = (await call('POST', `${person}/phone-code`)).body.message.match(/\d{6}/)[0];
  assert.equal((await call('POST', `${person}/phone-verify`, { code: '000000' })).status, 400);
  assert.equal((await call('POST', `${person}/phone-verify`, { code })).body.phoneVerifiedOn, '2026-04-01');
  assert.equal((await call('POST', `${person}/phone-verify`, { code })).status, 400, 'a code works once');
  await call('PUT', person, { name: 'Sita', phone: '9876543211' });
  assert.equal((await call('GET', person)).body.phoneVerifiedOn, null, 'a new number is unverified');

  assert.equal((await call('DELETE', `/borrowers/${loan.borrowerId}`)).status, 409);
  assert.match((await call('GET', '/export.csv')).body, /"Sita"/);
  r = (await call('DELETE', `/payments/${r.payments[0].id}`)).body;
  assert.equal(r.totalDue, 500);
  assert.equal((await call('DELETE', `/loans/${loan.id}`)).status, 200);
  assert.equal((await call('DELETE', `/borrowers/${loan.borrowerId}`)).status, 200);

  assert.equal((await call('GET', '/backup', null, { Authorization: '' })).status, 401);
  await call('POST', '/loans', { borrower: { name: 'Copy' }, principal: 1234.56, rateType: 'daily', rate: 0.1, startDate: '2026-03-01' });
  const many = await Promise.all(Array.from({ length: 8 }, (_, i) => call('POST', '/loans', { borrower: { name: `P${i}` }, principal: 10, rateType: 'fixed', fixedInterest: 1, startDate: '2026-03-01' })));
  assert.ok(many.every((m) => m.status === 201), 'loans saved at the same moment');
  const race = await Promise.all([1, 2, 3].map(() => call('POST', `/loans/${many[0].body.id}/payments`, { date: '2026-04-01', amount: 11 })));
  assert.deepEqual(race.map((x) => x.status).sort(), [201, 400, 400], 'the same money cannot be collected twice');

  // Download a backup, then load it into a new database of the same kind.
  const raw = await fetch(`http://localhost:${server.address().port}/api/backup`, { headers: { Authorization: `Bearer ${token}` } });
  const dir = mkdtempSync(join(tmpdir(), 'ib-test-'));
  const file = join(dir, 'b.db');
  writeFileSync(file, Buffer.from(await raw.arrayBuffer()));
  const backup = await openDb({ file });
  const fresh = await newDb();
  await copyAll(backup, fresh);
  await assert.rejects(copyAll(backup, fresh), /already has data/);
  for (const table of ['accounts', 'borrowers', 'loans', 'payments', 'proofs', 'phone_checks'])
    assert.deepEqual((await fresh.all(`SELECT * FROM ${table} ORDER BY 1`)).map((x) => ({ ...x })), (await db.all(`SELECT * FROM ${table} ORDER BY 1`)).map((x) => ({ ...x })), table);
  assert.ok((await fresh.get("INSERT INTO borrowers (name) VALUES ('Next') RETURNING id")).id > 0, 'new ids continue after the copied ones');
  await backup.close();
  rmSync(dir, { recursive: true, force: true });

  await db.run('UPDATE logins SET expires_at = ?', Date.now() + 60000);
  assert.equal((await call('GET', '/loans')).status, 200);
  assert.ok((await db.get('SELECT MAX(expires_at) AS e FROM logins')).e > Date.now() + 360 * 86400000, 'using the app renews the login');

  // Anyone can create an account, and each has its own separate loans.
  const owner = token;
  token = '';
  const signUp = (username, password = 'password9') => call('POST', '/signup', { username, password });
  assert.equal((await signUp('Raju')).status, 400, 'name taken');
  assert.equal((await signUp('guest', 'short')).status, 400);
  assert.equal((await signUp('')).status, 400);
  token = (await signUp('guest')).body.token;
  assert.deepEqual((await call('GET', '/loans')).body, [], 'starts empty');
  assert.equal((await call('GET', '/backup')).status, 403);
  assert.equal((await call('POST', '/loans', { principal: 5, rateType: 'fixed', fixedInterest: 1, startDate: '2026-03-01', borrower: { name: 'Guest person' } })).status, 201);
  assert.equal((await call('POST', '/me/delete', { password: 'wrong', loans: 1 })).status, 400);
  assert.equal((await call('POST', '/me/delete', { password: 'password9', loans: 0 })).status, 409, 'must know what is lost');
  assert.equal((await call('POST', '/me/delete', { password: 'password9', loans: 1 })).status, 200);
  assert.equal((await call('GET', '/loans')).status, 401, 'account is gone');
  assert.equal((await db.get("SELECT COUNT(*) AS n FROM borrowers WHERE name = 'Guest person'")).n, 0);
  token = owner;
  assert.equal((await call('POST', '/me/delete', { password: 'password1', loans: 9 })).status, 403);
  assert.deepEqual((await call('GET', '/me')).body.logins, [{ id: 1, username: 'raju', name: '', loans: 9 }]);
  const made = await Promise.all(['a', 'b', 'c', 'd', 'e', 'f'].map((n) => signUp(`staff-${n}`)));
  assert.deepEqual(made.map((m) => m.status), Array(6).fill(201), 'more than 5 accounts, made at the same time');
  const more = [];
  for (let i = 0; i < 4; i++) more.push((await signUp(`more-${i}`)).status);
  assert.deepEqual(more, [201, 201, 201, 429], 'at most 10 an hour from one place');
  const staff = (await call('GET', '/me')).body.logins[1];
  token = (await call('POST', '/login', { username: staff.username, password: 'password9' })).body.token;
  const staffToken = token;
  // A new login starts empty and cannot reach the owner's records in any way.
  const mine = { l: many[1].body, pay: null, proof: null };
  token = owner;
  mine.pay = (await call('POST', `/loans/${mine.l.id}/payments`, { date: '2026-04-01', amount: 1 })).body.payments[0].id;
  mine.proof = (await call('POST', `/borrowers/${mine.l.borrowerId}/proofs`, { type: 'pan', number: 'ABCPD1234E', photo: jpeg })).body.proofs[0].id;
  const before = JSON.stringify([(await call('GET', `/loans/${mine.l.id}`)).body, (await call('GET', `/borrowers/${mine.l.borrowerId}`)).body]);
  token = staffToken;
  for (const list of ['/loans', '/borrowers']) assert.deepEqual((await call('GET', list)).body, []);
  assert.equal((await call('GET', '/dashboard')).body.totals.principal, 0);
  assert.equal((await call('GET', '/export.csv')).body.split('\r\n').length, 1, 'only the heading');
  const L = `/loans/${mine.l.id}`, P = `/borrowers/${mine.l.borrowerId}`;
  const loanBody = { principal: 5, rateType: 'fixed', fixedInterest: 1, startDate: '2026-03-01' };
  for (const [m, u, b] of [['GET', L], ['PUT', L, loanBody], ['DELETE', L], ['POST', `${L}/payments`, { date: '2026-04-01', amount: 1 }],
    ['DELETE', `/payments/${mine.pay}`], ['GET', P], ['PUT', P, { name: 'Hacked' }], ['DELETE', P], ['POST', `${P}/phone-code`],
    ['POST', `${P}/phone-verify`, { code: '1' }], ['POST', `${P}/proofs`, { type: 'pan', number: 'ABCPD1234E' }],
    ['GET', `/proofs/${mine.proof}/photo`], ['DELETE', `/proofs/${mine.proof}`], ['POST', '/loans', { ...loanBody, borrowerId: mine.l.borrowerId }]])
    assert.equal((await call(m, u, b)).status, 404, `another login must not ${m} ${u}`);
  token = owner;
  assert.equal(JSON.stringify([(await call('GET', L)).body, (await call('GET', P)).body]), before, 'nothing changed');
  token = staffToken;
  const own = await call('POST', '/loans', { ...loanBody, borrower: { name: 'Staff person' } });
  assert.equal(own.status, 201);
  assert.equal((await call('GET', '/loans')).body.length, 1);
  token = owner;
  assert.ok(!(await call('GET', '/loans')).body.some((x) => x.borrowerName === 'Staff person'), 'the owner sees only their own list');
  token = staffToken;
  assert.equal((await call('PUT', '/me', { fullName: ' Ravi K ' })).status, 200);
  assert.deepEqual((await call('GET', '/me')).body, { username: staff.username, fullName: 'Ravi K', business: '', phone: '', isOwner: false, logins: [] });
  for (const [m, p2, b] of [['DELETE', '/logins/3'], ['PUT', '/logins/3/password', { newPassword: 'password9' }], ['GET', '/backup']])
    assert.equal((await call(m, p2, b)).status, 403, `${m} ${p2} is for the owner`);
  token = owner;
  assert.equal((await call('DELETE', '/logins/1')).status, 404, 'the owner cannot be deleted');
  assert.equal((await call('PUT', `/logins/${staff.id}/password`, { newPassword: 'password10' })).status, 200);
  assert.equal((await call('GET', '/loans', null, { Authorization: `Bearer ${staffToken}` })).status, 401, 'logged out by the reset');
  token = (await call('POST', '/login', { username: staff.username, password: 'password10' })).body.token;
  const second = token;
  token = owner;
  assert.equal((await call('DELETE', `/logins/${staff.id}`)).status, 409, 'warns that loans will be lost');
  const ownerLoans = (await call('GET', '/loans')).body.length;
  assert.equal((await call('DELETE', `/logins/${staff.id}?loans=1`)).status, 200);
  assert.equal((await call('GET', '/loans')).body.length, ownerLoans);
  assert.equal((await db.get("SELECT COUNT(*) AS n FROM borrowers WHERE name = 'Staff person'")).n, 0);
  assert.equal((await call('GET', '/loans', null, { Authorization: `Bearer ${second}` })).status, 401, 'deleted logins stop working');

  // Forgot password.
  assert.equal((await call('GET', '/status')).body.canReset, true);
  assert.equal((await call('POST', '/forgot', { username: 'raju', newPassword: 'password1', setupCode: 'wrong' })).status, 403);
  assert.equal((await call('POST', '/forgot', { username: 'nobody', newPassword: 'password1', setupCode: 'open-sesame' })).status, 400);
  assert.equal((await call('POST', '/forgot', { username: 'raju', newPassword: 'short', setupCode: 'open-sesame' })).status, 400);
  token = (await call('POST', '/forgot', { username: 'Raju', newPassword: 'password1', setupCode: 'open-sesame' })).body.token;
  assert.equal((await call('GET', '/loans', null, { Authorization: `Bearer ${owner}` })).status, 401, 'old logins end');

  const old = token;
  token = (await call('PUT', '/password', { currentPassword: 'password1', newPassword: 'password2' })).body.token;
  assert.equal((await call('GET', '/loans')).status, 200);
  assert.equal((await call('GET', '/loans', null, { Authorization: `Bearer ${old}` })).status, 401);
  await call('POST', '/logout');
  assert.equal((await call('GET', '/loans')).status, 401);
  for (let i = 0; i < 10; i++) await call('POST', '/login', { username: 'raju', password: 'bad' });
  assert.equal((await call('POST', '/login', { username: 'raju', password: 'password2' })).status, 429);
  assert.equal((await call('POST', '/login', { username: 'raju', password: 'password2' }, { 'X-Forwarded-For': '203.0.113.9' })).status, 200, 'other visitors are not locked out');
}
