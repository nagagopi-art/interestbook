import express from 'express';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { randomInt } from 'node:crypto';
import { computeLoan } from './interest.js';
import { validAadhaar, validPan } from './proofs.js';
import { publicPages } from './pages.js';
import { answer } from './chat.js';
import { hashPassword, checkPassword, createSession, sessionUser, endSession, listDevices, removeDevice, deviceName, MAX_DEVICES } from './auth.js';

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
const bad = (message) => new HttpError(400, message);

// ---------- input checks ----------
const MAX_PAISE = 1e13; // 10,000 crore rupees

function money(value, label, { min = 1 } = {}) {
  const n = typeof value === 'string' && value.trim() === '' ? NaN : Number(value ?? NaN);
  const paise = Math.round(n * 100);
  if (!Number.isFinite(n) || paise < min || paise > MAX_PAISE) throw bad(`Enter a valid ${label}`);
  return paise;
}
function date(value, label) {
  const ok = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);
  const d = ok ? new Date(value + 'T00:00:00Z') : null;
  if (!d || isNaN(d) || d.toISOString().slice(0, 10) !== value || value < '1950-01-01')
    throw bad(`Enter a valid ${label}`);
  return value;
}
function text(value, label, { required = false, max = 500 } = {}) {
  if (value != null && typeof value !== 'string') throw bad(`Enter a valid ${label}`);
  const s = (value ?? '').trim();
  if (required && !s) throw bad(`Enter the ${label}`);
  if (s.includes('\0')) throw bad(`Enter a valid ${label}`);
  if (s.length > max) throw bad(`The ${label} is too long`);
  return s;
}
const borrowerInput = (b = {}) => [
  text(b?.name, 'name', { required: true, max: 100 }),
  text(b?.phone, 'phone', { max: 30 }),
  text(b?.address, 'address'),
];

const toId = (v) => (/^\d{1,9}$/.test(String(v)) ? Number(v) : 0);
const rupees = (paise) => paise / 100;
const fmt = (paise) => '₹' + rupees(paise).toLocaleString('en-IN', { maximumFractionDigits: 2 });

export function createApp(db, { timeZone = 'Asia/Kolkata', setupCode = '', signupsPerHour = 30, operator = '', email = '', now = () => new Date() } = {}) {
  const today = () => new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now());
  const timeNow = () => new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(now());
  // Older app versions send no time; then the current time is used for something that happens today.
  const timeInput = (value, day) => {
    if (value === undefined) return day === today() ? timeNow() : '';
    if (value !== '' && !/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) throw bad('Enter a valid time');
    return value;
  };
  const pastDate = (value, label) => {
    if (date(value, label) > today()) throw bad(`The ${label} cannot be in the future`);
    return value;
  };

  // ---------- loans ----------
  const LOAN_SQL = `SELECT l.*, b.name AS borrower_name, b.phone AS borrower_phone
                    FROM loans l JOIN borrowers b ON b.id = l.borrower_id`;
  // `me` is the logged-in account. Every lookup needs it, so nobody can reach another account's records.
  const getLoan = async (id, me, db_ = db) => {
    const loan = await db_.get(`${LOAN_SQL} WHERE l.id = ? AND b.account_id = ?`, toId(id), me);
    if (!loan) throw new HttpError(404, 'Loan not found');
    return loan;
  };
  const getPayments = (id, db_ = db) => db_.all('SELECT * FROM payments WHERE loan_id = ?', id);
  const getBorrower = async (id, me, db_ = db) => {
    const b = await db_.get('SELECT * FROM borrowers WHERE id = ? AND account_id = ?', toId(id), me);
    if (!b) throw new HttpError(404, 'Person not found');
    return b;
  };

  function present(loan, payments, asOf = today()) {
    const c = computeLoan(loan, payments, asOf);
    return {
      id: loan.id,
      borrowerId: loan.borrower_id,
      borrowerName: loan.borrower_name,
      borrowerPhone: loan.borrower_phone,
      principal: rupees(loan.principal),
      rateType: loan.rate_type,
      rate: loan.rate,
      fixedInterest: rupees(loan.fixed_interest),
      startDate: loan.start_date,
      startTime: loan.start_time,
      dueDate: loan.due_date,
      notes: loan.notes,
      status: c.closedOn ? 'closed' : loan.due_date && loan.due_date < asOf ? 'overdue' : 'active',
      closedOn: c.closedOn,
      endDate: c.endDate,
      days: c.days,
      interestTotal: rupees(c.interestTotal),
      interestReceived: rupees(c.interestReceived),
      interestDue: rupees(c.interestDue),
      principalReceived: rupees(c.principalReceived),
      principalDue: rupees(c.principalDue),
      totalReceived: rupees(c.totalReceived),
      discount: rupees(c.discount),
      totalDue: rupees(c.totalDue),
      payments: c.rows.reverse().map((p) => ({
        id: p.id, date: p.date, time: p.time, amount: rupees(p.amount), kind: p.kind, notes: p.notes,
        toInterest: rupees(p.toInterest), toPrincipal: rupees(p.toPrincipal), remaining: rupees(p.remaining),
      })),
    };
  }

  const total = (loans, key) => Math.round(loans.reduce((s, l) => s + l[key] * 100, 0)) / 100;

  async function listLoans(me, borrowerId, { withPayments = false, asOf } = {}) {
    const loans = borrowerId
      ? await db.all(`${LOAN_SQL} WHERE b.account_id = ? AND l.borrower_id = ?`, me, borrowerId)
      : await db.all(`${LOAN_SQL} WHERE b.account_id = ?`, me);
    const byLoan = Map.groupBy(await db.all(`SELECT p.* FROM payments p JOIN loans l ON l.id = p.loan_id
                                             JOIN borrowers b ON b.id = l.borrower_id WHERE b.account_id = ?`, me), (p) => p.loan_id);
    return loans
      .sort((a, b) => (a.start_date < b.start_date ? 1 : a.start_date > b.start_date ? -1 : a.start_time < b.start_time ? 1 : a.start_time > b.start_time ? -1 : b.id - a.id))
      .map((l) => {
        const { payments, ...rest } = present(l, byLoan.get(l.id) ?? [], asOf);
        return withPayments ? { ...rest, payments } : rest;
      });
  }

  // Every recorded payment must still fit what was owed on its date.
  async function assertPaymentsFit(loanId, me, tx) {
    const loan = await getLoan(loanId, me, tx);
    const payments = await getPayments(loanId, tx);
    if (payments.some((p) => p.date < loan.start_date))
      throw bad(`Payments cannot be before the loan date (${loan.start_date})`);
    const over = computeLoan(loan, payments, '9999-12-31').rows.find((r) => r.excess > 0);
    if (over)
      throw bad(over.kind === 'principal'
        ? `On ${over.date} only ${fmt(over.amount - over.excess)} principal was remaining`
        : `On ${over.date} only ${fmt(over.amount - over.excess)} was due, but ${fmt(over.amount)} was entered`);
  }

  function loanInput(b, oldTime) {
    const rateType = b.rateType;
    if (!['daily', 'monthly', 'yearly', 'fixed'].includes(rateType)) throw bad('Choose how interest is charged');
    const principal = money(b.principal, 'amount given');
    let rate = 0;
    let fixed = 0;
    if (rateType === 'fixed') fixed = money(b.fixedInterest, 'interest amount', { min: 0 });
    else {
      rate = b.rate === '' || b.rate == null ? NaN : Number(b.rate);
      if (!(rate >= 0 && rate <= 1000)) throw bad('Enter a valid interest rate');
    }
    const start = pastDate(b.startDate, 'loan date');
    const due = b.dueDate ? date(b.dueDate, 'return date') : null;
    if (due && due < start) throw bad('The return date cannot be before the loan date');
    return [principal, rateType, rate, fixed, start, b.startTime === undefined && oldTime !== undefined ? oldTime : timeInput(b.startTime, start), due, text(b.notes, 'notes')];
  }

  const insertBorrower = async (b, me, db_ = db) =>
    (await db_.get('INSERT INTO borrowers (account_id, name, phone, address) VALUES (?, ?, ?, ?) RETURNING id', me, ...borrowerInput(b))).id;

  // ---------- app ----------
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 'loopback'); // online, Caddy on the same machine passes on the visitor's address
  app.get('/healthz', (_req, res) => res.type('text').send(`ok ${(process.env.RENDER_GIT_COMMIT ?? '').slice(0, 7)}`.trim())); // no database, so checks do not keep Neon awake
  // The APK runs from a localhost origin inside the phone.
  app.use('/api', (req, res, next) => {
    if (['http://localhost', 'https://localhost'].includes(req.headers.origin)) {
      res.set({
        'Access-Control-Allow-Origin': req.headers.origin,
        'Access-Control-Allow-Headers': 'Content-Type, Authorization',
        'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE',
        Vary: 'Origin',
      });
      if (req.method === 'OPTIONS') return res.sendStatus(204);
    }
    res.set('Cache-Control', 'no-store');
    next();
  });
  // Photos are larger, so that route reads its own body after the login check.
  const smallJson = express.json({ limit: '50kb' });
  const isPhotoUpload = (path) => /^\/api\/borrowers\/\d+\/proofs\/?$/i.test(path);
  app.use((req, res, next) => (isPhotoUpload(req.path) ? next() : smallJson(req, res, next)));
  app.use((req, _res, next) => { req.body ??= {}; next(); });

  // ---------- login ----------
  const findAccount = (username, q = db) => q.get('SELECT * FROM accounts WHERE LOWER(username) = LOWER(?)', String(username ?? '').trim());
  const usernameInput = (v) => text(v, 'username', { required: true, max: 50 });
  const password = (v) => {
    if (typeof v !== 'string' || v.length < 8 || v.length > 200) throw bad('Password must be at least 8 characters');
    return v;
  };
  // Sets a password and logs that account out everywhere.
  const setPassword = (id, value) => db.tx(async (tx) => {
    await tx.run('UPDATE accounts SET password = ? WHERE id = ?', hashPassword(value), id);
    await tx.run('DELETE FROM logins WHERE account_id = ?', id);
    for (const [code, l] of links) if (l.id === id) links.delete(code);
  });

  // Slows down guessing: 10 wrong tries locks that visitor (not the account) out for 15 minutes.
  let failures = [];
  // Render's traffic comes through Cloudflare, which always sets this header itself.
  const clientIp = (req) => (process.env.RENDER && req.get('CF-Connecting-IP')) || req.ip;
  function limit(req) {
    failures = failures.filter((f) => f.time > Date.now() - 15 * 60000);
    if (failures.filter((f) => f.ip === clientIp(req)).length >= 10) throw new HttpError(429, 'Too many wrong tries. Wait 15 minutes.');
  }
  const failed = (req) => failures.push({ ip: clientIp(req), time: Date.now() });
  const NOBODY = hashPassword('nobody'); // checked for unknown names, so the reply takes equally long
  function checkLogin(req, account, pass) {
    limit(req);
    if (!checkPassword(String(pass), account?.password ?? NOBODY) || !account) {
      failed(req);
      return false;
    }
    failures = failures.filter((f) => f.ip !== clientIp(req));
    return true;
  }
  // Each account has a secret recovery code, shown once, for when the password is forgotten.
  const LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const cleanCode = (v) => String(v ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const makeCode = () => Array.from({ length: 3 }, () => Array.from({ length: 4 }, () => LETTERS[randomInt(32)]).join('')).join('-');
  async function newRecoveryCode(id) {
    const code = makeCode();
    await db.run('UPDATE accounts SET recovery = ? WHERE id = ?', hashPassword(cleanCode(code)), id);
    return code;
  }

  async function newSession(req, id, options) {
    const token = await createSession(db, id, deviceName(req), options);
    if (!token) throw Object.assign(new HttpError(409, `This account is already logged in on ${MAX_DEVICES} devices. Log out from one of them first.`), { tooManyDevices: true });
    return token;
  }

  // Linking a device: a logged-in device shows a code (as a QR code), which works once and for 2 minutes.
  const LINK_MS = 2 * 60000;
  const links = new Map(); // code -> { id, until }
  app.post('/api/link', async (req, res) => {
    limit(req);
    const code = cleanCode(req.body.code);
    const link = links.get(code);
    links.delete(code);
    if (!link || link.until < Date.now()) {
      failed(req);
      throw new HttpError(403, 'This code is wrong or too old. Make a new one on the other device.');
    }
    const user = await db.get('SELECT username FROM accounts WHERE id = ?', link.id);
    if (!user) throw new HttpError(403, 'This account no longer exists');
    res.json({ token: await newSession(req, link.id), username: user.username });
  });

  app.get('/api/status', (_req, res) => res.json({ app: 'interest-book' }));
  // The newest phone app, made by mobile/build-apk.ps1. Older apps offer it as an update.
  const downloads = new URL('../download/', import.meta.url);
  let appVersion = { code: 0, name: '' };
  try {
    appVersion = JSON.parse(readFileSync(new URL('version.json', downloads), 'utf8'));
  } catch { /* no app file on this server */ }
  app.get('/api/app', (_req, res) => res.json(appVersion));
  app.get('/download/InterestBook.apk', (_req, res) => res.download(fileURLToPath(new URL('InterestBook.apk', downloads)), 'InterestBook.apk', { headers: { 'Content-Type': 'application/vnd.android.package-archive', 'Cache-Control': 'no-cache' } }));

  app.post('/api/login', async (req, res) => {
    const account = await findAccount(req.body.username);
    if (!checkLogin(req, account, req.body.password)) throw new HttpError(401, 'Wrong username or password');
    res.json({ token: await newSession(req, account.id, { logoutOthers: req.body.logoutOthers === true }) });
  });

  // Anyone may create an account, which starts empty and sees only its own records.
  let signups = [];
  app.post('/api/signup', async (req, res) => {
    signups = signups.filter((s) => s.time > Date.now() - 60 * 60000);
    if (signups.filter((s) => s.ip === clientIp(req)).length >= signupsPerHour) throw new HttpError(429, 'Too many new accounts from here. Try again in an hour.');
    const username = usernameInput(req.body.username);
    const hash = hashPassword(password(req.body.password));
    const id = await db.tx(async (tx) => {
      if (await findAccount(username, tx)) throw bad('This username is already used. Choose another one.');
      const made = await tx.get('INSERT INTO accounts (id, username, password) SELECT COALESCE(MAX(id), 0) + 1, ?, ? FROM accounts RETURNING id', username, hash);
      return made.id;
    });
    signups.push({ ip: clientIp(req), time: Date.now() });
    res.status(201).json({ recoveryCode: await newRecoveryCode(id), token: await createSession(db, id, deviceName(req)) });
  });

  // Forgot password: the account's own recovery code lets its user choose a new one, and is then replaced.
  // Accounts made before recovery codes existed can use the server's setup code until they make one.
  app.post('/api/forgot', async (req, res) => {
    limit(req);
    const next = password(req.body.newPassword);
    const account = await findAccount(req.body.username);
    const given = String(req.body.recoveryCode ?? '').trim();
    const right = checkPassword(cleanCode(given), account?.recovery || NOBODY) && !!account?.recovery;
    if (!right && !(account && !account.recovery && setupCode && given === setupCode)) {
      failed(req);
      throw new HttpError(403, 'Wrong username or recovery code');
    }
    await setPassword(account.id, next);
    res.json({ recoveryCode: await newRecoveryCode(account.id), token: await createSession(db, account.id, deviceName(req)) });
  });

  app.use('/api', async (req, _res, next) => {
    req.token = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1];
    req.user = req.token && (await sessionUser(db, req.token));
    if (!req.user) throw new HttpError(401, 'Please log in');
    next();
  });

  app.post('/api/logout', async (req, res) => {
    await endSession(db, req.token);
    res.json({ ok: true });
  });

  app.put('/api/password', async (req, res) => {
    const next = password(req.body.newPassword);
    if (!checkLogin(req, await findAccount(req.user.username), req.body.currentPassword)) throw bad('Current password is wrong');
    await setPassword(req.user.id, next);
    res.json({ token: await createSession(db, req.user.id, deviceName(req)) });
  });

  // ---------- my account ----------
  app.put('/api/me', async (req, res) => {
    await db.run('UPDATE accounts SET full_name = ?, business = ?, phone = ? WHERE id = ?', text(req.body.fullName, 'name', { max: 100 }),
      text(req.body.business, 'business name', { max: 100 }), text(req.body.phone, 'phone', { max: 30 }), req.user.id);
    res.json({ ok: true });
  });
  app.get('/api/me', async (req, res) => {
    const p = await db.get('SELECT full_name, business, phone, recovery FROM accounts WHERE id = ?', req.user.id);
    res.json({ username: req.user.username, fullName: p.full_name, business: p.business, phone: p.phone, hasRecoveryCode: !!p.recovery, devices: (await listDevices(db, req.user.id)).length });
  });
  app.get('/api/devices', async (req, res) =>
    res.json({ max: MAX_DEVICES, devices: (await listDevices(db, req.user.id)).map((d) => ({ ...d, current: d.id === req.user.device })) }));
  app.delete('/api/devices/:id', async (req, res) => {
    if (!(await removeDevice(db, req.user.id, req.params.id))) throw new HttpError(404, 'This device is already logged out');
    res.json({ ok: true });
  });
  app.post('/api/devices/link', async (req, res) => {
    if ((await listDevices(db, req.user.id)).length >= MAX_DEVICES) throw new HttpError(409, `At most ${MAX_DEVICES} devices can be linked. Log one out first.`);
    for (const [code, l] of links) if (l.id === req.user.id || l.until < Date.now()) links.delete(code);
    const code = makeCode().slice(0, 9);
    links.set(cleanCode(code), { id: req.user.id, until: Date.now() + LINK_MS });
    res.json({ code, seconds: LINK_MS / 1000 });
  });
  app.post('/api/me/recovery-code', async (req, res) => {
    if (!checkLogin(req, await findAccount(req.user.username), req.body.password)) throw bad('Password is wrong');
    res.json({ recoveryCode: await newRecoveryCode(req.user.id) });
  });
  // The caller must say how many loans will be lost, so records are never deleted by surprise.
  const deleteAccount = (id, expectedLoans) =>
    db.tx(async (tx) => {
      const people = 'SELECT id FROM borrowers WHERE account_id = ?';
      const loans = await tx.all(`SELECT id FROM loans WHERE borrower_id IN (${people})`, id);
      if (loans.length !== expectedLoans) throw new HttpError(409, `This account has ${loans.length} loans. Open this page again and retry.`);
      await tx.run(`DELETE FROM loans WHERE borrower_id IN (${people})`, id);
      await tx.run('DELETE FROM borrowers WHERE account_id = ?', id);
      await tx.run('DELETE FROM accounts WHERE id = ?', id);
    });
  app.post('/api/me/delete', async (req, res) => {
    if (!checkLogin(req, await findAccount(req.user.username), req.body.password)) throw bad('Password is wrong');
    await deleteAccount(req.user.id, toId(req.body.loans));
    res.json({ ok: true });
  });

  // ---------- data ----------
  app.post('/api/chat', async (req, res) =>
    res.json(answer(text(req.body.question, 'question', { required: true, max: 300 }), await listLoans(req.user.id, null, { withPayments: true }), today(), req.body.lang)));

  app.get('/api/dashboard', async (req, res) => {
    const loans = await listLoans(req.user.id);
    const sum = (key) => Math.round(loans.reduce((s, l) => s + l[key] * 100, 0)) / 100;
    const totals = {};
    for (const k of ['principal', 'interestTotal', 'interestReceived', 'interestDue', 'principalReceived', 'principalDue', 'totalReceived', 'totalDue', 'discount'])
      totals[k] = sum(k);
    const count = (s) => loans.filter((l) => l.status === s).length;
    res.json({
      today: today(),
      totals,
      counts: { active: count('active'), overdue: count('overdue'), closed: count('closed') },
      overdue: loans.filter((l) => l.status === 'overdue').sort((a, b) => (a.dueDate < b.dueDate ? -1 : 1)),
      recent: loans.slice(0, 5),
    });
  });

  app.get('/api/borrowers', async (req, res) => {
    const byPerson = Map.groupBy(await listLoans(req.user.id), (l) => l.borrowerId);
    res.json((await db.all('SELECT id, name, phone, address FROM borrowers WHERE account_id = ? ORDER BY LOWER(name), id', req.user.id)).map((b) => {
      const loans = byPerson.get(b.id) ?? [];
      return {
        ...b,
        loanCount: loans.length,
        totalDue: Math.round(loans.reduce((s, l) => s + l.totalDue * 100, 0)) / 100,
      };
    }));
  });
  app.post('/api/borrowers', async (req, res) => res.status(201).json(await getBorrower(await insertBorrower(req.body, req.user.id), req.user.id)));
  app.get('/api/borrowers/:id', async (req, res) => {
    const b = await getBorrower(req.params.id, req.user.id);
    if (!req.query.asOf) return res.json(await presentBorrower(b));
    // What the person owed on a day, over all loans given by then.
    const asOf = date(req.query.asOf, 'date');
    const loans = (await listLoans(req.user.id, b.id, { asOf })).filter((l) => l.startDate <= asOf);
    res.json({ totalDue: total(loans, 'totalDue'), principalDue: total(loans, 'principalDue'), interestDue: total(loans, 'interestDue') });
  });
  // One payment for everything the person owes. The oldest loan is paid first.
  app.post('/api/borrowers/:id/payments', async (req, res) => {
    const b = await getBorrower(req.params.id, req.user.id);
    const paidOn = pastDate(req.body.date, 'payment date');
    const time = timeInput(req.body.time, paidOn);
    const amount = money(req.body.amount, 'amount');
    const notes = text(req.body.notes, 'notes');
    await db.tx(async (tx) => {
      let left = amount;
      for (const loan of await tx.all('SELECT * FROM loans WHERE borrower_id = ? AND start_date <= ? ORDER BY start_date, start_time, id', b.id, paidOn)) {
        const part = Math.min(left, computeLoan(loan, await getPayments(loan.id, tx), paidOn).totalDue);
        if (part <= 0) continue;
        await tx.run('INSERT INTO payments (loan_id, date, amount, kind, time, notes) VALUES (?, ?, ?, ?, ?, ?)', loan.id, paidOn, part, 'payment', time, notes);
        await assertPaymentsFit(loan.id, req.user.id, tx);
        left -= part;
      }
      if (left > 0) throw bad(`On ${paidOn} only ${fmt(amount - left)} was due, but ${fmt(amount)} was entered`);
    });
    res.status(201).json(await presentBorrower(b));
  });
  // The same person was saved twice: moves everything of the other one here.
  app.post('/api/borrowers/:id/join', async (req, res) => {
    const id = await db.tx(async (tx) => {
      const keep = await getBorrower(req.params.id, req.user.id, tx);
      const other = await getBorrower(req.body.otherId, req.user.id, tx);
      if (keep.id === other.id) throw bad('Choose two different people');
      await tx.run('UPDATE loans SET borrower_id = ? WHERE borrower_id = ?', keep.id, other.id);
      await tx.run('UPDATE proofs SET borrower_id = ? WHERE borrower_id = ?', keep.id, other.id);
      await tx.run('UPDATE borrowers SET phone = ?, address = ? WHERE id = ?', keep.phone || other.phone, keep.address || other.address, keep.id);
      await tx.run('DELETE FROM borrowers WHERE id = ?', other.id);
      return keep.id;
    });
    res.json(await presentBorrower(await getBorrower(id, req.user.id)));
  });
  app.put('/api/borrowers/:id', async (req, res) => {
    const { id } = await getBorrower(req.params.id, req.user.id);
    await db.run('UPDATE borrowers SET name = ?, phone = ?, address = ? WHERE id = ?', ...borrowerInput(req.body), id);
    res.json(await getBorrower(id, req.user.id));
  });
  app.delete('/api/borrowers/:id', async (req, res) => {
    const { id } = await getBorrower(req.params.id, req.user.id);
    if (await db.get('SELECT 1 AS x FROM loans WHERE borrower_id = ?', id))
      throw new HttpError(409, 'This person has loans. Delete those loans first.');
    await db.run('DELETE FROM borrowers WHERE id = ?', id);
    res.json({ ok: true });
  });

  async function presentBorrower(b) {
    const check = await db.get('SELECT * FROM phone_checks WHERE borrower_id = ? AND phone = ?', b.id, b.phone);
    return {
      ...b,
      phoneVerifiedOn: check?.verified_on ?? null, // a changed phone number needs a new check
      proofs: (await db.all(`SELECT id, type, number, added_on, photo IS NOT NULL AS has_photo
                          FROM proofs WHERE borrower_id = ? ORDER BY id`, b.id))
        .map((p) => ({ id: p.id, type: p.type, number: p.number, addedOn: p.added_on, hasPhoto: !!p.has_photo })),
      loans: await listLoans(b.account_id, b.id),
      sameName: await db.all('SELECT id, phone FROM borrowers WHERE account_id = ? AND id <> ? AND LOWER(name) = LOWER(?) ORDER BY id', b.account_id, b.id, b.name),
    };
  }

  // ---------- phone check by SMS ----------
  // The app opens the phone's own SMS app with this message, so no paid SMS service is needed.
  app.post('/api/borrowers/:id/phone-code', async (req, res) => {
    const b = await getBorrower(req.params.id, req.user.id);
    if (b.phone.replace(/\D/g, '').length < 10) throw bad('Save a full phone number first');
    const code = String(randomInt(100000, 1000000));
    await db.run(`INSERT INTO phone_checks (borrower_id, phone, code, expires_at) VALUES (?, ?, ?, ?)
      ON CONFLICT (borrower_id) DO UPDATE SET phone = excluded.phone, code = excluded.code,
        expires_at = excluded.expires_at, tries = 0, verified_on = NULL`, b.id, b.phone, code, now().getTime() + 10 * 60000);
    res.json({ phone: b.phone, message: `Your verification code is ${code}. It is valid for 10 minutes. Tell it only to the person giving you the loan.` });
  });
  app.post('/api/borrowers/:id/phone-verify', async (req, res) => {
    const b = await getBorrower(req.params.id, req.user.id);
    const c = await db.get('SELECT * FROM phone_checks WHERE borrower_id = ? AND phone = ?', b.id, b.phone);
    if (!c?.code || c.expires_at < now().getTime() || c.tries >= 5) throw bad('This code has expired. Send a new one.');
    if (String(req.body.code ?? '').trim() !== c.code) {
      await db.run('UPDATE phone_checks SET tries = tries + 1 WHERE borrower_id = ?', b.id);
      throw bad('Wrong code');
    }
    await db.run('UPDATE phone_checks SET code = NULL, verified_on = ? WHERE borrower_id = ?', today(), b.id);
    res.json(await presentBorrower(b));
  });

  // ---------- ID proofs ----------
  app.post('/api/borrowers/:id/proofs', express.json({ limit: '6mb' }), async (req, res) => {
    const b = await getBorrower(req.params.id, req.user.id);
    const { type, photo } = req.body ?? {};
    if (!['aadhaar', 'pan', 'other'].includes(type)) throw bad('Choose the proof type');
    let number = text(req.body.number, 'number', { max: 50 }).toUpperCase();
    if (type !== 'other') number = number.replace(/[\s-]/g, '');
    if (type === 'aadhaar' && number) {
      if (!validAadhaar(number)) throw bad('This Aadhaar number is not correct. Check the 12 digits.');
      number = number.slice(-4); // the full number is never stored
    }
    if (type === 'pan' && number && !validPan(number)) throw bad('This PAN is not correct. It looks like ABCPD1234E.');
    let image = null;
    if (photo) {
      image = Buffer.from(String(photo).replace(/^data:image\/jpeg;base64,/, ''), 'base64');
      if (image.length < 4 || image.readUIntBE(0, 3) !== 0xffd8ff) throw bad('The photo could not be read');
    }
    if (!number && !image) throw bad('Enter the number or add a photo');
    await db.run('INSERT INTO proofs (borrower_id, type, number, photo, added_on) VALUES (?, ?, ?, ?, ?)', b.id, type, number, image, today());
    res.status(201).json(await presentBorrower(b));
  });
  app.get('/api/proofs/:id/photo', async (req, res) => {
    const p = await db.get(`SELECT p.photo FROM proofs p JOIN borrowers b ON b.id = p.borrower_id
                             WHERE p.id = ? AND b.account_id = ?`, toId(req.params.id), req.user.id);
    if (!p?.photo) throw new HttpError(404, 'Photo not found');
    res.set('X-Content-Type-Options', 'nosniff').type('image/jpeg').send(Buffer.from(p.photo));
  });
  app.delete('/api/proofs/:id', async (req, res) => {
    if (!(await db.run('DELETE FROM proofs WHERE id = ? AND borrower_id IN (SELECT id FROM borrowers WHERE account_id = ?)', toId(req.params.id), req.user.id))) throw new HttpError(404, 'Proof not found');
    res.json({ ok: true });
  });

  app.get('/api/loans', async (req, res) => res.json(await listLoans(req.user.id)));
  app.post('/api/loans', async (req, res) => {
    const values = loanInput(req.body);
    const id = await db.tx(async (tx) => {
      const borrowerId = req.body.borrowerId ? (await getBorrower(req.body.borrowerId, req.user.id, tx)).id : await insertBorrower(req.body.borrower, req.user.id, tx);
      return (await tx.get(`INSERT INTO loans (borrower_id, principal, rate_type, rate, fixed_interest, start_date, start_time, due_date, notes)
                            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`, borrowerId, ...values)).id;
    });
    res.status(201).json(present(await getLoan(id, req.user.id), []));
  });
  // ?asOf=YYYY-MM-DD shows the loan as it stood on that day.
  app.get('/api/loans/:id', async (req, res) => {
    const loan = await getLoan(req.params.id, req.user.id);
    const asOf = req.query.asOf ? date(req.query.asOf, 'date') : today();
    const all = await listLoans(req.user.id, loan.borrower_id);
    const open = all.filter((l) => l.status !== 'closed');
    res.json({ ...present(loan, await getPayments(loan.id), asOf), personOpenLoans: open.length, personDue: total(open, 'totalDue') });
  });
  app.put('/api/loans/:id', async (req, res) => {
    const { id, start_time: oldTime } = await getLoan(req.params.id, req.user.id);
    const values = loanInput(req.body, oldTime);
    await db.tx(async (tx) => {
      await tx.run(`UPDATE loans SET principal = ?, rate_type = ?, rate = ?, fixed_interest = ?, start_date = ?, start_time = ?, due_date = ?, notes = ?
                  WHERE id = ?`, ...values, id);
      await assertPaymentsFit(id, req.user.id, tx);
    });
    res.json(present(await getLoan(id, req.user.id), await getPayments(id)));
  });
  app.delete('/api/loans/:id', async (req, res) => {
    await db.run('DELETE FROM loans WHERE id = ?', (await getLoan(req.params.id, req.user.id)).id);
    res.json({ ok: true });
  });

  app.post('/api/loans/:id/payments', async (req, res) => {
    const { id } = await getLoan(req.params.id, req.user.id);
    const { kind = 'payment' } = req.body;
    if (!['payment', 'principal', 'discount'].includes(kind)) throw bad('Choose a payment type');
    const paidOn = pastDate(req.body.date, 'payment date');
    const values = [paidOn, money(req.body.amount, 'amount'), kind, timeInput(req.body.time, paidOn), text(req.body.notes, 'notes')];
    await db.tx(async (tx) => {
      await tx.run('INSERT INTO payments (loan_id, date, amount, kind, time, notes) VALUES (?, ?, ?, ?, ?, ?)', id, ...values);
      await assertPaymentsFit(id, req.user.id, tx);
    });
    res.status(201).json(present(await getLoan(id, req.user.id), await getPayments(id)));
  });
  app.delete('/api/payments/:id', async (req, res) => {
    const p = await db.get('SELECT * FROM payments WHERE id = ?', toId(req.params.id));
    if (!p) throw new HttpError(404, 'Payment not found');
    const loan = await getLoan(p.loan_id, req.user.id); // also checks that it is yours
    await db.run('DELETE FROM payments WHERE id = ?', p.id);
    res.json(present(loan, await getPayments(p.loan_id)));
  });

  // Opens in Excel.
  app.get('/api/export.csv', async (req, res) => {
    const cell = (v) => {
      let s = String(v ?? '');
      if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s)) s = "'" + s; // stop Excel running text as a formula
      return `"${s.replaceAll('"', '""')}"`;
    };
    const cols = {
      Name: 'borrowerName', Phone: 'borrowerPhone', 'Amount given': 'principal', 'Interest type': 'rateType', 'Rate %': 'rate',
      'From date': 'startDate', Time: 'startTime', 'Return by': 'dueDate', 'Closed on': 'closedOn', Days: 'days', 'Total interest': 'interestTotal',
      'Interest received': 'interestReceived', 'Interest remaining': 'interestDue', 'Principal received': 'principalReceived',
      'Principal remaining': 'principalDue', Discount: 'discount', 'Total remaining': 'totalDue', Status: 'status', Notes: 'notes',
    };
    const lines = [Object.keys(cols), ...(await listLoans(req.user.id)).map((l) => Object.values(cols).map((k) => l[k]))];
    res.type('text/csv').send('\uFEFF' + lines.map((r) => r.map(cell).join(',')).join('\r\n'));
  });

  app.use('/api', () => { throw new HttpError(404, 'Not found'); });
  const pages = publicPages({ operator, email });
  app.get('/privacy', (_req, res) => res.type('html').send(pages.privacy));
  app.get('/delete-account', (_req, res) => res.type('html').send(pages.deleteAccount));
  app.use(express.static(fileURLToPath(new URL('../public', import.meta.url))));

  app.use((err, _req, res, _next) => {
    const status = err.status ?? 500;
    if (status >= 500) console.error(err);
    res.status(status).json({ error: status >= 500 ? 'Something went wrong on the server' : err.message, ...(err.tooManyDevices && { tooManyDevices: true }) });
  });
  return app;
}
