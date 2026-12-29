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
  return async () => {
    const name = `t${opened.length}`;
    await pg.createDatabase(name);
    const db = await openDb({ url: `postgres://postgres:test@127.0.0.1:${port}/${name}` });
    opened.push(db);
    return db;
  };
}

test('api on SQLite', (t) => apiTest(t, () => openDb({ file: ':memory:' })));
test('api on PostgreSQL', async (t) => apiTest(t, await startPostgres(t)));

async function apiTest(t, newDb) {
  const db = await newDb();
  const app = createApp(db, { now: () => new Date('2026-04-01T06:00:00Z'), setupCode: 'open-sesame' });
  const server = app.listen(0);
  t.after(() => server.close());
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
  for (const table of ['users', 'borrowers', 'loans', 'payments', 'proofs', 'phone_checks'])
    assert.deepEqual((await fresh.all(`SELECT * FROM ${table} ORDER BY 1`)).map((x) => ({ ...x })), (await db.all(`SELECT * FROM ${table} ORDER BY 1`)).map((x) => ({ ...x })), table);
  assert.ok((await fresh.get("INSERT INTO borrowers (name) VALUES ('Next') RETURNING id")).id > 0, 'new ids continue after the copied ones');
  await backup.close();
  rmSync(dir, { recursive: true, force: true });

  await db.run('UPDATE sessions SET expires_at = ?', Date.now() + 60000);
  assert.equal((await call('GET', '/loans')).status, 200);
  assert.ok((await db.get('SELECT MAX(expires_at) AS e FROM sessions')).e > Date.now() + 360 * 86400000, 'using the app renews the login');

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
