import express from 'express';
import { fileURLToPath } from 'node:url';
import { randomInt } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { computeLoan } from './interest.js';
import { validAadhaar, validPan } from './proofs.js';
import { saveCopy } from './db.js';
import { hashPassword, checkPassword, createSession, validSession, endSession } from './auth.js';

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

export function createApp(db, { timeZone = 'Asia/Kolkata', setupCode = '', now = () => new Date() } = {}) {
  const today = () => new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now());
  const pastDate = (value, label) => {
    if (date(value, label) > today()) throw bad(`The ${label} cannot be in the future`);
    return value;
  };

  // ---------- loans ----------
  const LOAN_SQL = `SELECT l.*, b.name AS borrower_name, b.phone AS borrower_phone
                    FROM loans l JOIN borrowers b ON b.id = l.borrower_id`;
  const getLoan = async (id, db_ = db) => {
    const loan = await db_.get(`${LOAN_SQL} WHERE l.id = ?`, toId(id));
    if (!loan) throw new HttpError(404, 'Loan not found');
    return loan;
  };
  const getPayments = (id, db_ = db) => db_.all('SELECT * FROM payments WHERE loan_id = ?', id);
  const getBorrower = async (id, db_ = db) => {
    const b = await db_.get('SELECT * FROM borrowers WHERE id = ?', toId(id));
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
        id: p.id, date: p.date, amount: rupees(p.amount), kind: p.kind, notes: p.notes,
        toInterest: rupees(p.toInterest), toPrincipal: rupees(p.toPrincipal), remaining: rupees(p.remaining),
      })),
    };
  }

  async function listLoans(borrowerId) {
    const loans = borrowerId
      ? await db.all(`${LOAN_SQL} WHERE l.borrower_id = ?`, borrowerId)
      : await db.all(LOAN_SQL);
    const byLoan = Map.groupBy(await db.all('SELECT * FROM payments'), (p) => p.loan_id);
    return loans
      .sort((a, b) => (a.start_date < b.start_date ? 1 : a.start_date > b.start_date ? -1 : b.id - a.id))
      .map((l) => {
        const { payments, ...rest } = present(l, byLoan.get(l.id) ?? []);
        return rest;
      });
  }

  // Every recorded payment must still fit what was owed on its date.
  async function assertPaymentsFit(loanId, tx) {
    const loan = await getLoan(loanId, tx);
    const payments = await getPayments(loanId, tx);
    if (payments.some((p) => p.date < loan.start_date))
      throw bad(`Payments cannot be before the loan date (${loan.start_date})`);
    const over = computeLoan(loan, payments, '9999-12-31').rows.find((r) => r.excess > 0);
    if (over)
      throw bad(over.kind === 'principal'
        ? `On ${over.date} only ${fmt(over.amount - over.excess)} principal was remaining`
        : `On ${over.date} only ${fmt(over.amount - over.excess)} was due, but ${fmt(over.amount)} was entered`);
  }

  function loanInput(b) {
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
    return [principal, rateType, rate, fixed, start, due, text(b.notes, 'notes')];
  }

  const insertBorrower = async (b, db_ = db) =>
    (await db_.get('INSERT INTO borrowers (name, phone, address) VALUES (?, ?, ?) RETURNING id', ...borrowerInput(b))).id;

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
  const owner = () => db.get('SELECT * FROM users');
  const password = (v) => {
    if (typeof v !== 'string' || v.length < 8 || v.length > 200) throw bad('Password must be at least 8 characters');
    return v;
  };
  // Slows down password guessing: 10 wrong tries locks that visitor (not the owner) out for 15 minutes.
  let failures = [];
  // Render's traffic comes through Cloudflare, which always sets this header itself.
  const clientIp = (req) => (process.env.RENDER && req.get('CF-Connecting-IP')) || req.ip;
  function limit(ip) {
    failures = failures.filter((f) => f.time > Date.now() - 15 * 60000);
    if (failures.filter((f) => f.ip === ip).length >= 10) throw new HttpError(429, 'Too many wrong tries. Wait 15 minutes.');
  }
  async function verify(ip, username, pass) {
    limit(ip);
    const u = await owner();
    if (!u || String(username).trim().toLowerCase() !== u.username.toLowerCase() || !checkPassword(String(pass), u.password)) {
      failures.push({ ip, time: Date.now() });
      return false;
    }
    failures = failures.filter((f) => f.ip !== ip);
    return true;
  }

  app.get('/api/status', async (_req, res) => res.json({ app: 'interest-book', needsSetup: !(await owner()), needsSetupCode: !!setupCode }));

  app.post('/api/setup', async (req, res) => {
    if (await owner()) throw new HttpError(409, 'An account already exists. Please log in.');
    if (setupCode) {
      limit(clientIp(req));
      if (String(req.body.setupCode ?? '').trim() !== setupCode) {
        failures.push({ ip: clientIp(req), time: Date.now() });
        throw new HttpError(403, 'Wrong setup code');
      }
    }
    const username = text(req.body.username, 'username', { required: true, max: 50 });
    const made = await db.get('INSERT INTO users (id, username, password) VALUES (1, ?, ?) ON CONFLICT DO NOTHING RETURNING id', username, hashPassword(password(req.body.password)));
    if (!made) throw new HttpError(409, 'An account already exists. Please log in.');
    res.status(201).json({ token: await createSession(db) });
  });

  app.post('/api/login', async (req, res) => {
    if (!(await verify(clientIp(req), req.body.username, req.body.password))) throw new HttpError(401, 'Wrong username or password');
    res.json({ token: await createSession(db) });
  });

  app.use('/api', async (req, _res, next) => {
    req.token = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1];
    if (!req.token || !(await validSession(db, req.token))) throw new HttpError(401, 'Please log in');
    next();
  });

  app.post('/api/logout', async (req, res) => {
    await endSession(db, req.token);
    res.json({ ok: true });
  });

  app.put('/api/password', async (req, res) => {
    const next = password(req.body.newPassword);
    if (!(await verify(clientIp(req), (await owner()).username, req.body.currentPassword))) throw bad('Current password is wrong');
    await db.run('UPDATE users SET password = ?', hashPassword(next));
    await db.run('DELETE FROM sessions'); // logs out every other device
    res.json({ token: await createSession(db) });
  });

  // ---------- data ----------
  app.get('/api/dashboard', async (_req, res) => {
    const loans = await listLoans();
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

  app.get('/api/borrowers', async (_req, res) => {
    const byPerson = Map.groupBy(await listLoans(), (l) => l.borrowerId);
    res.json((await db.all('SELECT * FROM borrowers ORDER BY LOWER(name), id')).map((b) => {
      const loans = byPerson.get(b.id) ?? [];
      return {
        ...b,
        loanCount: loans.length,
        totalDue: Math.round(loans.reduce((s, l) => s + l.totalDue * 100, 0)) / 100,
      };
    }));
  });
  app.post('/api/borrowers', async (req, res) => res.status(201).json(await getBorrower(await insertBorrower(req.body))));
  app.get('/api/borrowers/:id', async (req, res) => {
    const b = await getBorrower(req.params.id);
    res.json(await presentBorrower(b));
  });
  app.put('/api/borrowers/:id', async (req, res) => {
    const { id } = await getBorrower(req.params.id);
    await db.run('UPDATE borrowers SET name = ?, phone = ?, address = ? WHERE id = ?', ...borrowerInput(req.body), id);
    res.json(await getBorrower(id));
  });
  app.delete('/api/borrowers/:id', async (req, res) => {
    const { id } = await getBorrower(req.params.id);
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
      loans: await listLoans(b.id),
    };
  }

  // ---------- phone check by SMS ----------
  // The app opens the phone's own SMS app with this message, so no paid SMS service is needed.
  app.post('/api/borrowers/:id/phone-code', async (req, res) => {
    const b = await getBorrower(req.params.id);
    if (b.phone.replace(/\D/g, '').length < 10) throw bad('Save a full phone number first');
    const code = String(randomInt(100000, 1000000));
    await db.run(`INSERT INTO phone_checks (borrower_id, phone, code, expires_at) VALUES (?, ?, ?, ?)
      ON CONFLICT (borrower_id) DO UPDATE SET phone = excluded.phone, code = excluded.code,
        expires_at = excluded.expires_at, tries = 0, verified_on = NULL`, b.id, b.phone, code, now().getTime() + 10 * 60000);
    res.json({ phone: b.phone, message: `Your verification code is ${code}. It is valid for 10 minutes. Tell it only to the person giving you the loan.` });
  });
  app.post('/api/borrowers/:id/phone-verify', async (req, res) => {
    const b = await getBorrower(req.params.id);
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
    const b = await getBorrower(req.params.id);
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
    const p = await db.get('SELECT photo FROM proofs WHERE id = ?', toId(req.params.id));
    if (!p?.photo) throw new HttpError(404, 'Photo not found');
    res.set('X-Content-Type-Options', 'nosniff').type('image/jpeg').send(Buffer.from(p.photo));
  });
  app.delete('/api/proofs/:id', async (req, res) => {
    if (!(await db.run('DELETE FROM proofs WHERE id = ?', toId(req.params.id)))) throw new HttpError(404, 'Proof not found');
    res.json({ ok: true });
  });

  app.get('/api/loans', async (_req, res) => res.json(await listLoans()));
  app.post('/api/loans', async (req, res) => {
    const values = loanInput(req.body);
    const id = await db.tx(async (tx) => {
      const borrowerId = req.body.borrowerId ? (await getBorrower(req.body.borrowerId, tx)).id : await insertBorrower(req.body.borrower, tx);
      return (await tx.get(`INSERT INTO loans (borrower_id, principal, rate_type, rate, fixed_interest, start_date, due_date, notes)
                            VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`, borrowerId, ...values)).id;
    });
    res.status(201).json(present(await getLoan(id), []));
  });
  // ?asOf=YYYY-MM-DD shows the loan as it stood on that day.
  app.get('/api/loans/:id', async (req, res) => {
    const loan = await getLoan(req.params.id);
    const asOf = req.query.asOf ? date(req.query.asOf, 'date') : today();
    res.json(present(loan, await getPayments(loan.id), asOf));
  });
  app.put('/api/loans/:id', async (req, res) => {
    const { id } = await getLoan(req.params.id);
    const values = loanInput(req.body);
    await db.tx(async (tx) => {
      await tx.run(`UPDATE loans SET principal = ?, rate_type = ?, rate = ?, fixed_interest = ?, start_date = ?, due_date = ?, notes = ?
                  WHERE id = ?`, ...values, id);
      await assertPaymentsFit(id, tx);
    });
    res.json(present(await getLoan(id), await getPayments(id)));
  });
  app.delete('/api/loans/:id', async (req, res) => {
    await db.run('DELETE FROM loans WHERE id = ?', (await getLoan(req.params.id)).id);
    res.json({ ok: true });
  });

  app.post('/api/loans/:id/payments', async (req, res) => {
    const { id } = await getLoan(req.params.id);
    const { kind = 'payment' } = req.body;
    if (!['payment', 'principal', 'discount'].includes(kind)) throw bad('Choose a payment type');
    const values = [pastDate(req.body.date, 'payment date'), money(req.body.amount, 'amount'), kind, text(req.body.notes, 'notes')];
    await db.tx(async (tx) => {
      await tx.run('INSERT INTO payments (loan_id, date, amount, kind, notes) VALUES (?, ?, ?, ?, ?)', id, ...values);
      await assertPaymentsFit(id, tx);
    });
    res.status(201).json(present(await getLoan(id), await getPayments(id)));
  });
  app.delete('/api/payments/:id', async (req, res) => {
    const p = await db.get('SELECT * FROM payments WHERE id = ?', toId(req.params.id));
    if (!p) throw new HttpError(404, 'Payment not found');
    await db.run('DELETE FROM payments WHERE id = ?', p.id);
    res.json(present(await getLoan(p.loan_id), await getPayments(p.loan_id)));
  });

  // Opens in Excel.
  app.get('/api/export.csv', async (_req, res) => {
    const cell = (v) => {
      let s = String(v ?? '');
      if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s)) s = "'" + s; // stop Excel running text as a formula
      return `"${s.replaceAll('"', '""')}"`;
    };
    const cols = {
      Name: 'borrowerName', Phone: 'borrowerPhone', 'Amount given': 'principal', 'Interest type': 'rateType', 'Rate %': 'rate',
      'From date': 'startDate', 'Return by': 'dueDate', 'Closed on': 'closedOn', Days: 'days', 'Total interest': 'interestTotal',
      'Interest received': 'interestReceived', 'Interest remaining': 'interestDue', 'Principal received': 'principalReceived',
      'Principal remaining': 'principalDue', Discount: 'discount', 'Total remaining': 'totalDue', Status: 'status', Notes: 'notes',
    };
    const lines = [Object.keys(cols), ...(await listLoans()).map((l) => Object.values(cols).map((k) => l[k]))];
    res.type('text/csv').send('\uFEFF' + lines.map((r) => r.map(cell).join(',')).join('\r\n'));
  });

  app.get('/api/backup', async (_req, res, next) => {
    const dir = mkdtempSync(join(tmpdir(), 'interest-'));
    const file = join(dir, 'interest.db');
    const clean = () => rmSync(dir, { recursive: true, force: true });
    try {
      await saveCopy(db, file);
    } catch (e) {
      clean();
      throw e;
    }
    res.download(file, 'interest.db', (err) => {
      clean();
      if (err && !res.headersSent) next(err);
    });
  });

  app.use('/api', () => { throw new HttpError(404, 'Not found'); });
  app.use(express.static(fileURLToPath(new URL('../public', import.meta.url))));

  app.use((err, _req, res, _next) => {
    const status = err.status ?? 500;
    if (status >= 500) console.error(err);
    res.status(status).json({ error: status >= 500 ? 'Something went wrong on the server' : err.message });
  });
  return app;
}
