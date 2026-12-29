// Runs both in the browser (served by the Node server) and inside the Android app.
import { LANGUAGES, LOCALE, translate } from './lang.js';

const IN_APP = !!window.Capacitor?.isNativePlatform?.();

const SERVER = IN_APP ? 'https://interest-book.onrender.com' : location.origin;
// Older app versions let people choose a server. A login from another server is useless here.
if (IN_APP && localStorage.server) {
  if (localStorage.server !== SERVER) localStorage.removeItem('token');
  localStorage.removeItem('server');
}

const VERSION = '2.2';

const store = {
  get token() { return localStorage.token || ''; },
};

// ---------- helpers ----------
// Texts are written in English and looked up in lang.js. Values put into HTML must be escaped by the caller.
let lang = LANGUAGES[localStorage.lang] ? localStorage.lang : 'en';
document.documentElement.lang = lang;
const t = (key, values) => translate(lang, key, values);
// Error messages come from the server in English; some contain a changing part.
const FIELD_ERRORS = [[/^Enter a valid (.+)$/, 'Enter a valid value: {x}'], [/^Enter the (.+)$/, 'Fill in: {x}'], [/^The (.+) is too long$/, 'Too long: {x}'], [/^The (.+) cannot be in the future$/, 'Cannot be in the future: {x}'],
  [/^Payments cannot be before the loan date \((.+)\)$/, 'Payments cannot be before the loan date ({x})'], [/^On (\S+) only (\S+) was due, but (\S+) was entered$/, 'On {x} only {y} was due, but {z} was entered'], [/^On (\S+) only (\S+) principal was remaining$/, 'On {x} only {y} principal was remaining']];
function tError(message) {
  if (lang === 'en') return message;
  for (const [pattern, key] of FIELD_ERRORS) {
    const m = pattern.exec(message);
    if (m && t(message) === message) return t(key, { x: t(m[1]), y: m[2], z: m[3] });
  }
  return t(message);
}
// Translates the fixed texts of a freshly drawn part of the page. People's own data is marked translate="no".
function localize(root) {
  if (lang === 'en') return;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n; (n = walker.nextNode());) {
    const key = n.data.trim();
    if (key && !n.parentElement.closest('[translate=no], textarea')) n.data = n.data.replace(key, () => t(key));
  }
  for (const el of root.querySelectorAll('[placeholder], [aria-label], [alt]'))
    for (const a of ['placeholder', 'aria-label', 'alt']) if (el.getAttribute(a)) el.setAttribute(a, t(el.getAttribute(a)));
}

const $ = (s, root = document) => root.querySelector(s);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const inr = (n) => '₹' + Number(n).toLocaleString('en-IN', { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 });
const day = (iso) => iso ? new Date(iso + 'T00:00:00').toLocaleDateString(LOCALE[lang], { day: 'numeric', month: 'short', year: 'numeric' }) : '—';
const clock = (hhmm) => new Date(`2000-01-01T${hhmm}`).toLocaleTimeString(LOCALE[lang], { hour: 'numeric', minute: '2-digit' });
const moment = (date, time) => day(date) + (time ? `, ${clock(time)}` : '');
const timeNow = () => { const d = new Date(); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
const days = (n) => t(n === 1 ? '{n} day' : '{n} days', { n });
const loanCount = (n) => t(n === 1 ? '{n} loan' : '{n} loans', { n });
const split = (l) => t('{p} principal + {i} interest', { p: inr(l.principalDue), i: inr(l.interestDue) });
const today = () => { const d = new Date(); return new Date(d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };
const RATE = { daily: '{rate}% per day', monthly: '{rate}% per month', yearly: '{rate}% per year' };
const rateText = (l) => (l.rateType === 'fixed' ? t('Fixed {x}', { x: inr(l.fixedInterest) }) : t(RATE[l.rateType], { rate: l.rate }));
const STATUS = { active: 'Active', overdue: 'Overdue', closed: 'Closed' };
const KIND = { payment: 'Payment', principal: 'Principal only', discount: 'Discount' };

let toastTimer;
function toast(msg, ms = 2500) {
  $('#toast').textContent = t(msg);
  $('#toast').classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $('#toast').classList.remove('on'), ms);
}

const WAKING = 'The server is waking up. This can take a minute…';
async function request(path, { method = 'GET', body, seconds = 100 } = {}) {
  let res;
  // A free online server sleeps when unused and needs about a minute to start.
  const slow = setTimeout(() => toast(WAKING, 90000), 4000);
  try {
    res = await fetch(`${SERVER}/api${path}`, {
      method,
      headers: { ...(body && { 'Content-Type': 'application/json' }), ...(store.token && { Authorization: `Bearer ${store.token}` }) },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(seconds * 1000),
    });
  } catch {
    throw new Error('Cannot reach the server. Check your internet connection and try again.');
  } finally {
    clearTimeout(slow);
    if ($('#toast').textContent === t(WAKING)) $('#toast').classList.remove('on');
  }
  return res;
}
async function api(path, method, body) {
  const res = await request(path, { method, body });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && store.token) {
    localStorage.removeItem('token');
    render();
  }
  if (!res.ok) throw Object.assign(new Error(data.error || 'The server gave an unexpected answer'), { tooManyDevices: data.tooManyDevices });
  return data;
}

const go = (hash) => { if (location.hash === hash) render(); else location.hash = hash; };
// Leaves a finished form so that Back does not reopen it.
let previous = '';
const leave = (hash) => { if (previous === hash) history.back(); else location.replace(hash); };

// `own` means the title is the user's own data, so it is not translated.
function show(title, html, { back, action = '', own = false } = {}) {
  $('#top').innerHTML = `<div class="bar">${back ? `<a href="${back}" aria-label="Back">←</a>` : ''}<h1${own ? ' translate="no"' : ''}>${esc(title)}</h1>${action}</div>`;
  $('#page').innerHTML = html;
  localize($('#top'));
  localize($('#page'));
  document.querySelectorAll('#page input[type=password]').forEach(addEye);
  scrollTo(0, 0);
}

// Wires a form: shows errors in its .err box and blocks double taps.
const EYE = '<path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>';
// Puts a show/hide button in a password box. The password starts hidden.
function addEye(input) {
  input.setAttribute('aria-label', input.parentElement.textContent.trim());
  const box = document.createElement('span');
  box.className = 'pw';
  input.replaceWith(box);
  const eye = document.createElement('button');
  eye.type = 'button';
  const draw = () => {
    const hidden = input.type === 'password';
    eye.setAttribute('aria-label', t(hidden ? 'Show password' : 'Hide password'));
    eye.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true">${EYE}${hidden ? '' : '<path d="M3 3l18 18"/>'}</svg>`;
  };
  eye.onclick = () => { input.type = input.type === 'password' ? 'text' : 'password'; draw(); };
  draw();
  box.append(input, eye);
}

function onSubmit(form, handler) {
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = $('button[type=submit]', form);
    const err = $('.err', form);
    err.textContent = '';
    btn.disabled = true;
    try {
      await handler(Object.fromEntries(new FormData(form)));
    } catch (ex) {
      err.textContent = tError(ex.message);
      err.scrollIntoView({ block: 'nearest' });
    } finally {
      btn.disabled = false;
    }
  });
}
const onClick = (selector, handler) => document.querySelectorAll(selector).forEach((el) =>
  el.addEventListener('click', async () => {
    try { await handler(el); } catch (ex) { alert(tError(ex.message)); }
  }));

const loanRow = (l) => `
  <a href="#/loan/${l.id}">
    <span class="l"><b translate="no">${esc(l.borrowerName)}</b>
      <span class="soft">${inr(l.principal)} · ${rateText(l)}<br>${moment(l.startDate, l.startTime)} · ${days(l.days)}</span></span>
    <span class="r"><b class="num">${inr(l.totalDue)}</b><span class="tag ${l.status}">${STATUS[l.status]}</span></span>
  </a>`;
const loanList = (loans, empty) => (loans.length ? `<div class="list">${loans.map(loanRow).join('')}</div>` : `<div class="card soft">${empty}</div>`);
// The loans page: someone with several loans gets one total, with every loan below it.
function peopleList(loans, empty) {
  const people = new Map();
  for (const l of loans) people.set(l.borrowerId, [...(people.get(l.borrowerId) ?? []), l]);
  return loans.length ? `<div class="list">${[...people.values()].map((ls) => (ls.length === 1 ? loanRow(ls[0]) : `
    <a class="group" href="#/person/${ls[0].borrowerId}">
      <span class="l"><b translate="no">${esc(ls[0].borrowerName)}</b><span class="soft">${loanCount(ls.length)}: ${ls.map((l) => inr(l.totalDue)).reverse().join(' + ')}</span></span>
      <span class="r"><b class="num">${inr(sumOf(ls, 'totalDue'))}</b><span class="soft">Total remaining</span></span></a>
    ${ls.map((l) => `<a class="sub" href="#/loan/${l.id}">
      <span class="l"><b>${t('{x} given', { x: inr(l.principal) })}</b><span class="soft">${moment(l.startDate, l.startTime)}<br>${rateText(l)} · ${days(l.days)}</span></span>
      <span class="r"><b class="num">${inr(l.totalDue)}</b><span class="tag ${l.status}">${STATUS[l.status]}</span></span></a>`).join('')}`)).join('')}</div>` : `<div class="card soft">${empty}</div>`;
}
const sumOf = (loans, key) => loans.reduce((s, l) => s + Math.round(l[key] * 100), 0) / 100;
const lines = (rows) => `<dl>${rows.filter(Boolean).map(([k, v, cls = '']) => `<div class="${cls}"><dt>${k}</dt><dd>${v}</dd></div>`).join('')}</dl>`;

// ---------- before login ----------
const privacyLink = `<p style="text-align:center;margin-top:16px"><a class="soft" href="${SERVER}/privacy" target="_blank" rel="noopener">Privacy policy</a></p>`;
async function loginPage() {
  show('Interest Book', `
    <div class="brand"><img src="icon.svg" alt=""><h2>Interest Book</h2><div class="soft">Loans, interest and payments in one place</div></div>
    <form class="card">
      <h2 style="margin-top:0">Log in</h2>
      <div class="err"></div>
      <label>Username<input name="username" autocomplete="username" autocapitalize="off" required></label>
      <label>Password<input name="password" type="password" autocomplete="current-password" required></label>
      <button type="submit">Log in</button>
    </form>
    <a class="btn plain" href="#/link">Link with QR code</a>
    <a class="btn plain" href="#/signup">Create account</a>
    <a class="btn plain" href="#/forgot">Forgot password?</a>
    ${privacyLink}`);
  onSubmit($('form'), async (f) => {
    const login = (more) => api('/login', 'POST', { ...f, ...more });
    localStorage.token = (await login().catch((e) => {
      if (!e.tooManyDevices || !confirm(t('This account is already logged in on 5 devices. Log out all of them and log in here?'))) throw e;
      return login({ logoutOthers: true });
    })).token;
    go('#/');
  });
}

// The code is shown only once, so the user must say it is saved before going on.
function showRecoveryCode(code, next) {
  $('#nav').hidden = true;
  show('Your recovery code', `
    <div class="card">
      <p>Write this down or take a screenshot, and keep it private:</p>
      <p id="code" style="font-size:1.5rem;font-weight:700;letter-spacing:.04em;text-align:center;user-select:all">${esc(code)}</p>
      <p class="soft">It is the only way to get back in if you forget your password. It is shown only now. Any older code no longer works.</p>
      <label style="display:flex;gap:10px;align-items:center"><input id="saved" type="checkbox" style="width:22px;min-height:22px;margin:0">I have saved my code</label>
      <button id="next" disabled>Continue</button>
    </div>`);
  $('#saved').onchange = (e) => { $('#next').disabled = !e.target.checked; };
  onClick('#next', next);
}

const loadScript = (src) => new Promise((ok, fail) => {
  if ($(`script[src="${src}"]`)) return ok();
  const el = Object.assign(document.createElement('script'), { src, onload: ok });
  el.onerror = () => { el.remove(); fail(new Error('Could not load a part of the app. Try again.')); };
  document.head.append(el);
});

// On the new device: scan the QR code shown by a device that is already logged in.
async function linkPage(code) {
  const link = async (value) => {
    const { token, username } = await api('/link', 'POST', { code: value });
    localStorage.token = token;
    toast(t('Logged in as {name}', { name: username }));
    leave('#/');
  };
  show('Link this device', `
    ${code ? '' : `<div class="card">
      <p class="soft">On the device that is already logged in, open Profile > Devices > Link a device. Then point this camera at the QR code.</p>
      <video id="cam" playsinline muted style="display:block;width:100%;max-height:50vh;border-radius:8px;background:#000"></video>
      <p class="soft" id="camState">Starting the camera…</p>
    </div>`}
    <form class="card">
      <div class="err"></div>
      ${code ? '<p>This logs this device in to the account that showed you the QR code. Continue only if you or someone you trust made it.</p>' : ''}
      <label>${code ? 'Code' : 'Or type the code shown under the QR code'}<input name="code" value="${esc(code)}" autocomplete="off" autocapitalize="characters" required></label>
      <button type="submit">Link this device</button>
    </form>`, { back: '#/' });
  onSubmit($('form'), (f) => link(f.code));
  if (code) return;
  const video = $('#cam');
  let stream;
  try {
    if (!navigator.mediaDevices) throw new Error();
    [stream] = await Promise.all([navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } }), loadScript('vendor/jsQR.js')]);
    if (!video.isConnected) return stream.getTracks().forEach((t) => t.stop());
    video.srcObject = stream;
    await video.play();
    $('#camState').textContent = t('Looking for the QR code…');
  } catch {
    stream?.getTracks().forEach((t) => t.stop());
    if (video.isConnected) {
      video.hidden = true;
      video.style.display = 'none';
      $('#camState').textContent = t('The camera cannot be used here. Allow the camera, or type the code below.');
    }
    return;
  }
  const canvas = document.createElement('canvas');
  const pen = canvas.getContext('2d', { willReadFrequently: true });
  let busy = false;
  const timer = setInterval(async () => {
    if (!video.isConnected) {
      clearInterval(timer);
      stream.getTracks().forEach((t) => t.stop());
      return;
    }
    if (busy || !video.videoWidth) return;
    const scale = Math.min(1, 640 / Math.max(video.videoWidth, video.videoHeight));
    canvas.width = video.videoWidth * scale;
    canvas.height = video.videoHeight * scale;
    pen.drawImage(video, 0, 0, canvas.width, canvas.height);
    const text = window.jsQR(pen.getImageData(0, 0, canvas.width, canvas.height).data, canvas.width, canvas.height)?.data;
    const found = /#\/link\/([A-Z0-9-]+)$/.exec(text ?? '')?.[1];
    if (!found) return;
    busy = true;
    $('#camState').textContent = t('Linking…');
    try {
      await link(found);
    } catch (e) {
      if ($('#camState')) $('#camState').textContent = tError(e.message);
      setTimeout(() => { busy = false; }, 3000);
    }
  }, 250);
}

function signupPage() {
  show('Create account', `
    <form class="card">
      <p class="soft">You get your own private book of loans. Other users cannot see it. By creating an account you accept this: <a href="${SERVER}/privacy" target="_blank" rel="noopener">Privacy policy</a>.</p>
      <div class="err"></div>
      <label>Username<input name="username" autocomplete="username" autocapitalize="off" required></label>
      <label>Password (at least 8 characters)<input name="password" type="password" minlength="8" autocomplete="new-password" required></label>
      <button type="submit">Create account</button>
    </form>`, { back: '#/' });
  onSubmit($('form'), async (f) => {
    const made = await api('/signup', 'POST', f);
    localStorage.token = made.token;
    showRecoveryCode(made.recoveryCode, () => leave('#/'));
  });
}

function forgotPage() {
  show('Forgot password', `
    <form class="card">
      <p class="soft">Enter the recovery code you saved when you created your account. You will get a new one.</p>
      <div class="err"></div>
      <label>Username<input name="username" autocomplete="username" autocapitalize="off" required></label>
      <label>Recovery code<input name="recoveryCode" type="password" autocomplete="off" autocapitalize="off" required></label>
      <label>New password (at least 8 characters)<input name="newPassword" type="password" minlength="8" autocomplete="new-password" required></label>
      <button type="submit">Set new password</button>
    </form>`, { back: '#/' });
  onSubmit($('form'), async (f) => {
    const done = await api('/forgot', 'POST', f);
    localStorage.token = done.token;
    toast('Password changed');
    showRecoveryCode(done.recoveryCode, () => leave('#/'));
  });
}

// ---------- pages ----------
// ---------- loan assistant ----------
const ASK = ['Who has to pay this week?', 'Who is late?', 'How much is left to collect?', 'Payments received this month'];
const chips = (list) => `<div class="chips">${list.map((q) => `<button type="button" class="chip" data-ask="${esc(q)}">${esc(q)}</button>`).join('')}</div>`;
const askForm = `<form class="ask"><div class="err"></div><input name="question" maxlength="300" placeholder="Ask about your loans…" aria-label="Ask about your loans" autocomplete="off" required><button type="submit">Ask</button></form>`;
let chat = { token: '', messages: [] }; // kept until the app closes, and never shown to another account
// `sent` is the English text of a ready-made question, which the assistant surely understands.
function askNow(question, sent = question) {
  if (chat.token !== store.token) chat = { token: store.token, messages: [] };
  const mine = chat;
  const reply = { wait: true };
  mine.messages.push({ mine: true, text: question }, reply);
  const redraw = () => { if (location.hash === '#/chat' && mine.token === store.token) render(); };
  api('/chat', 'POST', { question: sent, lang }).then((r) => Object.assign(reply, r), (e) => { reply.text = tError(e.message); }).finally(() => { reply.wait = false; redraw(); });
  go('#/chat');
}
async function chatPage() {
  if (chat.token !== store.token) chat = { token: store.token, messages: [] };
  const { messages } = chat;
  return () => {
    show('Loan assistant', `
      <div class="chat" aria-live="polite">
        <div class="msg">Ask me about loans, return dates, payments and interest. I answer only from your own records.</div>
        ${messages.map((m) => (m.mine ? `<div class="msg mine" translate="no">${esc(m.text)}</div>` : `<div class="msg">${m.wait ? 'Checking your loans…' : `<span translate="no">${esc(m.text)}</span>`}
          ${(m.items ?? []).map((i) => `<a translate="no" href="${esc(i.href)}"><b>${esc(i.title)}</b><span class="soft">${esc(i.detail)}</span></a>`).join('')}
          ${m.suggestions ? chips(m.suggestions) : ''}</div>`)).join('')}
      </div>
      ${messages.length ? '' : chips(ASK)}
      ${askForm}`, { back: '#/' });
    onSubmit($('form'), async (f) => askNow(f.question));
    onClick('[data-ask]', (b) => askNow(t(b.dataset.ask), b.dataset.ask));
    if (messages.length) scrollTo(0, document.body.scrollHeight);
  };
}

async function homePage() {
  const [{ totals: sums, counts, overdue, recent }, me] = await Promise.all([api('/dashboard'), api('/me')]);
  return () => {
    show(me.business || 'Interest Book', `
    ${me.fullName ? `<p class="soft">${t('Welcome, {name}', { name: esc(me.fullName) })}</p>` : ''}
    ${me.devices > 1 ? `<a class="card notice" href="#/devices">${t('This account is logged in on {n} devices', { n: me.devices })} <span aria-hidden="true">›</span></a>` : ''}
    <div class="card hero">
      <div class="soft">Total still to collect</div>
      <div class="big num">${inr(sums.totalDue)}</div>
      <div class="soft">${split(sums)}</div>
    </div>
    <div class="tiles">
      <div class="card"><span class="soft">Total given</span><b>${inr(sums.principal)}</b></div>
      <div class="card"><span class="soft">Total received</span><b>${inr(sums.totalReceived)}</b></div>
      <div class="card"><span class="soft">Interest earned</span><b class="good">${inr(sums.interestReceived)}</b></div>
      <div class="card"><span class="soft">Open loans</span><b>${counts.active + counts.overdue}</b></div>
    </div>
    <div class="card">
      <b>Loan assistant</b>
      ${askForm}
      ${chips(ASK)}
    </div>
    <div class="card">${lines([
      ['Principal received', inr(sums.principalReceived)],
      ['Total interest so far', inr(sums.interestTotal)],
      sums.discount > 0 && ['Discount given', inr(sums.discount)],
      ['Closed loans', counts.closed],
    ])}</div>
    ${overdue.length ? `<h2 class="bad">${t('Past return date ({n})', { n: overdue.length })}</h2>${loanList(overdue)}` : ''}
    <h2>Latest loans</h2>
    ${loanList(recent, 'No loans yet. Tap “New loan” to add the first one.')}`, { own: !!me.business });
    onSubmit($('form'), async (f) => askNow(f.question));
    onClick('[data-ask]', (b) => askNow(t(b.dataset.ask), b.dataset.ask));
  };
}

async function loansPage(_id, params) {
  const all = await api('/loans');
  const status = params.get('status') || 'open';
  const match = { open: (l) => l.status !== 'closed', overdue: (l) => l.status === 'overdue', closed: (l) => l.status === 'closed', all: () => true };
  const loans = all.filter(match[status] ?? match.all);
  const names = { open: 'Open', overdue: 'Overdue', closed: 'Closed', all: 'All' };
  return () => {
    show('Loans', `
      <div class="tabs">${Object.entries(names).map(([k, n]) => `<a href="#/loans?status=${k}" ${k === status ? 'aria-current="true"' : ''}>${t(n)} (${all.filter(match[k]).length})</a>`).join('')}</div>
      <input type="search" id="q" placeholder="Search name or phone" aria-label="Search name or phone" style="margin-bottom:12px">
      <div id="results"></div>`);
    const draw = () => {
      const q = $('#q').value.trim().toLowerCase();
      $('#results').innerHTML = peopleList(loans.filter((l) => `${l.borrowerName} ${l.borrowerPhone}`.toLowerCase().includes(q)), 'No loans here.');
      localize($('#results'));
    };
    $('#q').addEventListener('input', draw);
    draw();
  };
}

async function loanPage(id) {
  const l = await api(`/loans/${id}`);
  const closed = l.status === 'closed';
  return () => {
    show(l.borrowerName, `
      <div class="card">
        <span class="tag ${l.status}">${STATUS[l.status]}</span>
        <div class="soft" style="margin-top:8px">Total remaining</div>
        <div class="big num">${inr(l.totalDue)}</div>
        <div class="soft">${split(l)}</div>
      </div>
      ${l.personOpenLoans > 1 ? `<a class="card notice" href="#/person/${l.borrowerId}"><span>${t('All {n} loans together: {x}', { n: l.personOpenLoans, x: inr(l.personDue) })}</span><span aria-hidden="true">›</span></a>` : ''}
      <div class="card">${lines([
        ['Amount given', inr(l.principal)],
        ['Interest', rateText(l)],
        ['Given on', moment(l.startDate, l.startTime)],
        closed ? ['Returned fully on', day(l.closedOn)] : ['Till today', day(l.endDate)],
        ['Number of days', days(l.days)],
        ['Return by', day(l.dueDate)],
      ])}</div>
      <div class="card">${lines([
        [closed ? 'Total interest' : 'Total interest till today', inr(l.interestTotal)],
        ['Interest received', inr(l.interestReceived)],
        ['Principal received', inr(l.principalReceived)],
        l.discount > 0 && ['Discount given', inr(l.discount)],
        ['Total received', inr(l.totalReceived), 'total'],
      ])}</div>
      ${l.notes ? `<div class="card" translate="no" style="white-space:pre-wrap;overflow-wrap:anywhere">${esc(l.notes)}</div>` : ''}
      ${closed ? '' : `<a class="btn" href="#/pay/${l.id}">Add payment</a>`}
      <h2>Payments received</h2>
      ${l.payments.length ? `<div class="list">${l.payments.map((p) => `
        <div><span class="l"><b>${inr(p.amount)}</b>
          <span class="soft">${moment(p.date, p.time)}${p.kind === 'payment' ? '' : ' · ' + t(KIND[p.kind])}<br>
          ${t('{p} interest, {q} principal', { p: inr(p.toInterest), q: inr(p.toPrincipal) })}<br>${t('{x} remaining after this', { x: inr(p.remaining) })}
          ${p.notes ? `<br><span translate="no">${esc(p.notes)}</span>` : ''}</span></span>
          <button class="danger small" data-pay="${p.id}" data-text="${inr(p.amount)}, ${day(p.date)}">Delete</button></div>`).join('')}</div>`
        : '<div class="card soft">No payments yet.</div>'}
      <h2>More</h2>
      <div class="stack">
        ${l.borrowerPhone ? `<a class="btn plain" href="tel:${esc(l.borrowerPhone.replace(/[^\d+]/g, ''))}">${t('Call {phone}', { phone: esc(l.borrowerPhone) })}</a>` : ''}
        <a class="btn plain" href="#/person/${l.borrowerId}">ID proofs, phone check and all loans</a>
        <button class="danger" id="del">Delete loan</button>
      </div>`, { own: true, back: '#/loans', action: `<a href="#/edit/${l.id}">Edit</a>` });
    onClick('[data-pay]', async (b) => {
      if (!confirm(t('Delete this payment? {x}', { x: b.dataset.text }))) return;
      await api(`/payments/${b.dataset.pay}`, 'DELETE');
      toast('Payment deleted');
      render();
    });
    onClick('#del', async () => {
      if (!confirm(t('Delete this {x} loan and all its payments? This cannot be undone.', { x: inr(l.principal) }))) return;
      await api(`/loans/${l.id}`, 'DELETE');
      toast('Loan deleted');
      leave('#/loans');
    });
  };
}

const payPage = (id) => paymentForm(id, false);
const payAllPage = (id) => paymentForm(id, true);
// `all`: one payment for all loans of a person; the server pays the oldest loan first.
async function paymentForm(id, all) {
  const path = all ? `/borrowers/${id}` : `/loans/${id}`;
  const back = all ? `#/person/${id}` : `#/loan/${id}`;
  const l = await api(path);
  return () => {
    show('Add payment', `
      <form>
        <div class="card"><b translate="no">${esc(all ? l.name : l.borrowerName)}</b>${all ? '<div class="soft">For all loans together. The oldest loan is paid first.</div>' : ''}<div class="soft" id="due" aria-live="polite"></div></div>
        <div class="card">
          <div class="err"></div>
          <div class="row">
            <label>Date received<input type="date" name="date" value="${today()}" ${all ? '' : `min="${l.startDate}"`} max="${today()}" required></label>
            <label>Time<input type="time" name="time" value="${timeNow()}"></label>
          </div>
          <label>Amount (₹)<input name="amount" type="number" inputmode="decimal" min="0.01" step="0.01" required></label>
          <button type="button" class="plain small" id="full" style="margin:-4px 0 14px">Fill full amount</button>
          <label ${all ? 'hidden' : ''}>Type<select name="kind">
            <option value="payment">Payment (interest first, then principal)</option>
            <option value="principal">Principal only (interest stays pending)</option>
            <option value="discount">Discount (waived, no money received)</option>
          </select></label>
          <label>Notes<input name="notes" maxlength="500" placeholder="Cash, UPI…"></label>
          <button type="submit">Save payment</button>
        </div>
      </form>`, { back });
    const form = $('form');
    let due = null;
    const refresh = async () => {
      const date = form.date.value;
      due = null;
      if (!date) return;
      try {
        const at = await api(`${path}?asOf=${date}`);
        if (form.date.value !== date) return;
        due = at;
        $('#due').textContent = t('Due on {d}: {x} ({split})', { d: day(date), x: inr(at.totalDue), split: split(at) });
      } catch (ex) {
        $('#due').textContent = tError(ex.message);
      }
    };
    form.date.addEventListener('change', refresh);
    $('#full').addEventListener('click', () => {
      if (due) form.amount.value = form.kind.value === 'principal' ? due.principalDue : due.totalDue;
    });
    refresh();
    onSubmit(form, async (f) => {
      const after = await api(`${path}/payments`, 'POST', f);
      toast(after.status === 'closed' ? 'Saved. Loan fully closed.' : 'Payment saved');
      leave(back);
    });
  };
}

async function loanFormPage(id, params) {
  const editing = !!id;
  const [l, people] = await Promise.all([editing ? api(`/loans/${id}`) : {}, editing ? [] : api('/borrowers')]);
  const chosen = Number(params.get('person')) || '';
  const type = l.rateType ?? 'monthly';
  const opt = (v, text, sel) => `<option value="${v}" ${v === sel ? 'selected' : ''}>${text}</option>`;
  return () => {
    show(editing ? 'Edit loan' : 'New loan', `
      <form class="card">
        <div class="err"></div>
        ${editing ? `<p><b translate="no">${esc(l.borrowerName)}</b></p>` : `
          <label ${people.length ? '' : 'hidden'}>Person<select name="borrowerId">
            ${opt('', '+ New person', chosen)}${people.map((p) => opt(p.id, esc(p.name + (p.phone ? ` (${p.phone})` : '')), chosen).replace('<option', '<option translate="no"')).join('')}
          </select></label>
          <div id="newPerson">
            <label>Name<input name="name" maxlength="100" autocomplete="off"></label>
            <label>Phone<input name="phone" type="tel" maxlength="30" autocomplete="off"></label>
          </div>`}
        <p class="soft" id="balance" aria-live="polite"></p>
        <label>Amount given (₹)<input name="principal" type="number" inputmode="decimal" min="0.01" step="0.01" value="${l.principal ?? ''}" required></label>
        <div class="row">
          <label>Interest type<select name="rateType">
            ${opt('monthly', '% per month', type)}${opt('yearly', '% per year', type)}${opt('daily', '% per day', type)}${opt('fixed', 'Fixed amount', type)}
          </select></label>
          <label id="rateBox">Interest rate (%)<input name="rate" type="number" inputmode="decimal" min="0" max="1000" step="any" value="${type === 'fixed' ? '' : l.rate ?? ''}"></label>
          <label id="fixedBox">Total interest (₹)<input name="fixedInterest" type="number" inputmode="decimal" min="0" step="0.01" value="${type === 'fixed' ? l.fixedInterest : ''}"></label>
        </div>
        <p class="soft" id="hint" aria-live="polite"></p>
        <div class="row">
          <label>From date<input name="startDate" type="date" value="${l.startDate ?? today()}" max="${today()}" required></label>
          <label>Time<input name="startTime" type="time" value="${l.startTime ?? timeNow()}"></label>
        </div>
        <label>Return by (optional)<input name="dueDate" type="date" value="${l.dueDate ?? ''}"></label>
        <label>Notes<textarea name="notes" rows="2" maxlength="500">${esc(l.notes)}</textarea></label>
        <button type="submit">${editing ? 'Save changes' : 'Save loan'}</button>
      </form>`, { back: editing ? `#/loan/${id}` : '#/' });
    const form = $('form');
    const update = () => {
      const fixed = form.rateType.value === 'fixed';
      $('#rateBox').hidden = fixed;
      $('#fixedBox').hidden = !fixed;
      form.rate.required = !fixed;
      form.fixedInterest.required = fixed;
      if (!editing) {
        const isNew = !form.borrowerId.value;
        $('#newPerson').hidden = !isNew;
        form.elements.name.required = isNew;
      }
      const amount = Number(form.principal.value);
      const old = people.find((p) => p.id === Number(form.borrowerId?.value))?.totalDue;
      $('#balance').textContent = old ? t(amount ? 'Old balance {x} + new loan {y} = {z}' : 'Old balance: {x}', { x: inr(old), y: inr(amount), z: inr(old + amount) }) : '';
      $('#hint').textContent = fixed
        ? (amount && form.fixedInterest.value ? t('Total to collect: {x}', { x: inr(amount + Number(form.fixedInterest.value)) }) : t('The same interest no matter how many days.'))
        : (amount && form.rate.value ? t({ daily: 'Interest: {x} per day', monthly: 'Interest: {x} per month', yearly: 'Interest: {x} per year' }[form.rateType.value], { x: inr(Math.round(amount * form.rate.value) / 100) }) : t('₹2 per ₹100 per month = 2% per month.'));
    };
    form.addEventListener('input', update);
    update();
    onSubmit(form, async ({ name, phone, ...f }) => {
      // The same name typed again is usually the same person, whose loans belong together.
      const digits = (v) => String(v ?? '').replace(/\D/g, '').slice(-10);
      const same = !editing && !f.borrowerId && people.find((p) => p.name.trim().toLowerCase() === name.trim().toLowerCase() && (!digits(phone) || !digits(p.phone) || digits(phone) === digits(p.phone)));
      if (same && confirm(t('{name} is already saved, with {x} left to pay. Is it the same person? OK adds this loan to them.', { name: same.name, x: inr(same.totalDue) }))) f.borrowerId = String(same.id);
      const saved = editing ? await api(`/loans/${id}`, 'PUT', f) : await api('/loans', 'POST', { ...f, borrower: { name, phone } });
      toast(editing ? 'Changes saved' : 'Loan saved');
      leave(`#/loan/${saved.id}`);
    });
  };
}

async function peoplePage() {
  const people = await api('/borrowers');
  return () => show('People', people.length ? `<div class="list">${people.map((p) => `
    <a href="#/person/${p.id}"><span class="l"><b translate="no">${esc(p.name)}</b><span class="soft">${esc(p.phone) || t('No phone')} · ${loanCount(p.loanCount)}</span></span>
    <span class="r"><b class="num">${inr(p.totalDue)}</b><span class="soft">remaining</span></span></a>`).join('')}</div>`
    : '<div class="card soft">People appear here after you add a loan.</div>');
}

const PROOF = { aadhaar: 'Aadhaar', pan: 'PAN', other: 'Other proof' };

// Shrinks a camera photo to a JPEG that is still easy to read.
async function shrinkPhoto(file) {
  let img;
  try { img = await createImageBitmap(file); } catch { throw new Error('This photo cannot be opened. Choose a JPG or PNG photo.'); }
  const scale = Math.min(1, 1600 / Math.max(img.width, img.height));
  const c = document.createElement('canvas');
  c.width = Math.round(img.width * scale);
  c.height = Math.round(img.height * scale);
  const g = c.getContext('2d');
  g.fillStyle = '#fff';
  g.fillRect(0, 0, c.width, c.height);
  g.drawImage(img, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', 0.8);
}

async function proofPage(id) {
  const p = await api(`/borrowers/${id}`);
  return () => {
    show('Add ID proof', `
      <form class="card">
        <p><b translate="no">${esc(p.name)}</b></p>
        <div class="err"></div>
        <label>Proof<select name="type"><option value="aadhaar">Aadhaar</option><option value="pan">PAN</option><option value="other">Other</option></select></label>
        <label><span id="numLabel"></span><input name="number" autocomplete="off" autocapitalize="characters" maxlength="50"></label>
        <p class="soft" id="proofHint"></p>
        <img id="preview" alt="Selected photo" hidden style="max-width:100%;border-radius:8px;margin-bottom:12px">
        <div class="row" style="margin-bottom:14px">
          <button type="button" class="plain" id="camera">Take photo</button>
          <button type="button" class="plain" id="gallery">Choose photo</button>
        </div>
        <input type="file" id="cameraFile" accept="image/*" capture="environment" hidden>
        <input type="file" id="galleryFile" accept="image/*" hidden>
        <button type="submit">Save proof</button>
      </form>`, { back: `#/person/${id}` });
    const form = $('form');
    let photo = null;
    const update = () => {
      const type = form.type.value;
      $('#numLabel').textContent = t({ aadhaar: 'Aadhaar number (12 digits)', pan: 'PAN number', other: 'Name or number of the proof' }[type]);
      $('#proofHint').textContent = t({
        aadhaar: 'The number is checked for typing mistakes and only its last 4 digits are kept. For the photo, a masked Aadhaar is safest.',
        pan: 'The number is checked for typing mistakes.', other: 'For example voter ID, driving licence or cheque.',
      }[type]);
    };
    form.type.addEventListener('change', update);
    update();
    for (const kind of ['camera', 'gallery']) {
      const input = $(`#${kind}File`);
      $(`#${kind}`).addEventListener('click', () => input.click());
      input.addEventListener('change', async () => {
        const file = input.files[0];
        input.value = '';
        if (!file) return;
        try {
          photo = await shrinkPhoto(file);
          $('#preview').src = photo;
          $('#preview').hidden = false;
        } catch (ex) { alert(tError(ex.message)); }
      });
    }
    onSubmit(form, async (f) => {
      await api(`/borrowers/${id}/proofs`, 'POST', { ...f, photo });
      toast('Proof saved');
      leave(`#/person/${id}`);
    });
  };
}

const proofsHtml = (p) => `
  <h2>ID proofs</h2>
  ${p.proofs.length ? `<div class="list">${p.proofs.map((x) => `
    <div style="flex-wrap:wrap"><span class="l"><b>${PROOF[x.type]}</b><span class="soft">${x.number ? (x.type === 'aadhaar' ? 'XXXX XXXX ' : '') + esc(x.number) + '<br>' : ''}${t('Added {d}', { d: day(x.addedOn) })}</span></span>
    <span style="display:flex;gap:8px">${x.hasPhoto ? `<button class="plain small" data-photo="${x.id}">View photo</button>` : ''}<button class="danger small" data-proof="${x.id}">Delete</button></span></div>`).join('')}</div>`
    : '<div class="card soft">No proofs yet.</div>'}
  <a class="btn plain" style="margin-top:10px" href="#/proof/${p.id}">Add Aadhaar, PAN or other proof</a>
  <h2>Phone check</h2>
  <div class="card">
    ${!p.phone ? '<span class="soft">Save a phone number below first.</span>'
      : p.phoneVerifiedOn ? `<b class="good">${t('{phone} verified', { phone: esc(p.phone) })}</b><div class="soft">${t('by SMS code on {d}', { d: day(p.phoneVerifiedOn) })}</div>`
      : `<p>${esc(p.phone)} <span class="bad">not verified</span></p>
        <p class="soft">${t('Your SMS app opens with a code. Send it, then ask {name} to read the code back to you.', { name: esc(p.name) })}</p>
        <button class="plain" id="sendCode">Send code by SMS</button>
        <form id="codeForm" style="margin-top:14px"><div class="err"></div>
          <label>Code<input name="code" inputmode="numeric" maxlength="6" autocomplete="off" required></label>
          <button type="submit">Verify phone</button></form>`}
  </div>`;

function wireProofs(p) {
  onClick('[data-photo]', async (b) => {
    const res = await request(`/proofs/${b.dataset.photo}/photo`);
    if (!res.ok) throw new Error('Could not open the photo');
    const img = new Image();
    img.src = URL.createObjectURL(await res.blob());
    img.alt = 'ID proof photo';
    img.style = 'width:100%;border-radius:8px';
    img.onload = () => URL.revokeObjectURL(img.src);
    b.closest('.list > div').append(img);
    b.remove();
  });
  onClick('[data-proof]', async (b) => {
    if (!confirm(t('Delete this proof?'))) return;
    await api(`/proofs/${b.dataset.proof}`, 'DELETE');
    render();
  });
  onClick('#sendCode', async () => {
    const { phone, message } = await api(`/borrowers/${p.id}/phone-code`, 'POST');
    location.href = `sms:${phone.replace(/[^\d+]/g, '')}${/iPhone|iPad/.test(navigator.userAgent) ? '&' : '?'}body=${encodeURIComponent(message)}`;
  });
  if ($('#codeForm')) onSubmit($('#codeForm'), async (f) => {
    await api(`/borrowers/${p.id}/phone-verify`, 'POST', f);
    toast('Phone verified');
    render();
  });
}

async function personPage(id) {
  const p = await api(`/borrowers/${id}`);
  const sum = (k) => sumOf(p.loans, k);
  const open = p.loans.filter((l) => l.status !== 'closed');
  return () => {
    show(p.name, `
      <div class="card">${lines([
        ['Total given', inr(sum('principal'))],
        ['Total received', inr(sum('totalReceived'))],
        ['Interest received', inr(sum('interestReceived'))],
        ['Total remaining', inr(sum('totalDue')), 'total'],
      ])}</div>
      ${p.sameName.map((o) => `<div class="card"><p>${t('Another person is saved with the name {name}{phone}. If it is the same person, join them to see one total.', { name: esc(p.name), phone: o.phone ? ` (${esc(o.phone)})` : '' })}</p><button class="plain" data-join="${o.id}">Same person: join</button></div>`).join('')}
      ${open.length > 1 ? `<div class="card"><b>How the total is made</b>${lines([...open].reverse().map((l) => [`${moment(l.startDate, l.startTime)}<br><span class="soft">${t('{x} given', { x: inr(l.principal) })}</span>`, inr(l.totalDue)]).concat([['Total remaining', inr(sum('totalDue')), 'total']]))}</div>` : ''}
      <div class="stack">
        ${open.length ? `<a class="btn" href="#/payall/${p.id}">Add payment</a>` : ''}
        <a class="btn ${open.length ? 'plain' : ''}" href="#/new?person=${p.id}">New loan for this person</a>
      </div>
      <h2>Loans</h2>${loanList(p.loans, 'No loans.')}
      ${proofsHtml(p)}
      <h2>Details</h2>
      <form class="card" id="details">
        <div class="err"></div>
        <label>Name<input name="name" value="${esc(p.name)}" maxlength="100" required></label>
        <label>Phone<input name="phone" type="tel" value="${esc(p.phone)}" maxlength="30"></label>
        <label>Address<textarea name="address" rows="2" maxlength="500">${esc(p.address)}</textarea></label>
        <button type="submit" class="plain">Save details</button>
      </form>
      ${p.loans.length ? '' : '<button class="danger" id="del">Delete person</button>'}`, { own: true, back: '#/people' });
    onClick('[data-join]', async (b) => {
      if (!confirm(t('Join the two entries for {name}? All loans and ID proofs come together. This cannot be undone.', { name: p.name }))) return;
      await api(`/borrowers/${id}/join`, 'POST', { otherId: b.dataset.join });
      toast('Joined');
      render();
    });
    wireProofs(p);
    onSubmit($('#details'), async (f) => {
      await api(`/borrowers/${id}`, 'PUT', f);
      toast('Details saved');
      render();
    });
    onClick('#del', async () => {
      if (!confirm(t('Delete {name} and their ID proofs?', { name: p.name }))) return;
      await api(`/borrowers/${id}`, 'DELETE');
      leave('#/people');
    });
  };
}

const newPassword = (label) => `<label>${label}<input name="newPassword" type="password" minlength="8" autocomplete="new-password" required></label>`;

const initials = (me) => (me.fullName || me.username).split(/\s+/).map((w) => w[0]).slice(0, 2).join('').toUpperCase();

async function settingsPage() {
  const me = await api('/me');
  return () => {
    const theme = localStorage.theme || '';
    show('Profile', `
      <a class="card who" href="#/profile">
        <span class="avatar" aria-hidden="true">${esc(initials(me))}</span>
        <span translate="no"><b>${esc(me.fullName || me.username)}</b><span class="soft">${me.business ? esc(me.business) + '<br>' : ''}${me.fullName ? esc(me.username) : ''}</span></span>
        <span class="soft">Edit</span>
      </a>
      <h2>Theme</h2>
      <div class="segments" role="group" aria-label="Theme">
        ${[['', 'Automatic'], ['light', 'Light'], ['dark', 'Dark']].map(([v, n]) => `<button type="button" data-theme-choice="${v}" aria-pressed="${v === theme}">${n}</button>`).join('')}
      </div>
      <h2>Language</h2>
      <div class="segments" role="group" aria-label="Language">
        ${Object.entries(LANGUAGES).map(([v, n]) => `<button type="button" translate="no" lang="${v}" data-lang="${v}" aria-pressed="${v === lang}">${n}</button>`).join('')}
      </div>
      <h2>Account</h2>
      <div class="list menu">
        <a href="#/devices">${t('Devices ({n} of {max})', { n: me.devices, max: 5 })}</a>
        <a href="#/password">Change password</a>
        <a href="#/recovery">${me.hasRecoveryCode ? 'New recovery code' : 'Create a recovery code'}</a>
        ${IN_APP ? '' : '<button id="csv">Download all loans (Excel / CSV)</button>'}
      </div>
      <button class="danger" id="out" style="margin-top:20px">Log out</button>
      <p style="text-align:center;margin-top:16px"><a class="soft" href="#/delete">Delete my account</a></p>
      ${privacyLink}
      <p class="soft" style="text-align:center;margin-top:16px"><span translate="no">Interest Book ${VERSION}</span></p>`);
    onClick('[data-lang]', (b) => {
      lang = b.dataset.lang;
      localStorage.lang = lang;
      document.documentElement.lang = lang;
      render();
    });
    onClick('[data-theme-choice]', (b) => {
      const v = b.dataset.themeChoice;
      if (v) {
        localStorage.theme = v;
        document.documentElement.dataset.theme = v;
      } else {
        localStorage.removeItem('theme');
        delete document.documentElement.dataset.theme;
      }
      document.querySelectorAll('[data-theme-choice]').forEach((x) => x.setAttribute('aria-pressed', x === b));
    });
    const download = async (path, name) => {
      const res = await request(path, { seconds: 900 });
      if (!res.ok) throw new Error('Could not download the file');
      const a = document.createElement('a');
      a.href = URL.createObjectURL(await res.blob());
      a.download = name;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 10000);
    };
    onClick('#csv', () => download('/export.csv', `loans-${today()}.csv`));
    onClick('#out', async () => {
      await api('/logout', 'POST').catch(() => {});
      localStorage.removeItem('token');
      go('#/');
    });
  };
}

async function profilePage() {
  const me = await api('/me');
  return () => {
    show('Edit profile', `
      <form class="card">
        <div class="who" style="margin-bottom:18px"><span class="avatar" aria-hidden="true">${esc(initials(me))}</span><span><b translate="no">${esc(me.username)}</b><span class="soft">Username (cannot be changed)</span></span></div>
        <div class="err"></div>
        <label>Full name<input name="fullName" value="${esc(me.fullName)}" maxlength="100" autocomplete="name"></label>
        <label>Business name<input name="business" value="${esc(me.business)}" maxlength="100" autocomplete="organization" placeholder="Shown at the top of Home"></label>
        <label>Phone<input name="phone" type="tel" value="${esc(me.phone)}" maxlength="30" autocomplete="tel"></label>
        <button type="submit">Save profile</button>
      </form>`, { back: '#/settings' });
    onSubmit($('form'), async (f) => {
      await api('/me', 'PUT', f);
      toast('Profile saved');
      leave('#/settings');
    });
  };
}

async function passwordPage() {
  return () => {
    show('Change password', `
      <form class="card">
        <div class="err"></div>
        <label>Current password<input name="currentPassword" type="password" autocomplete="current-password" required></label>
        ${newPassword('New password (at least 8 characters)')}
        <button type="submit">Change password</button>
      </form>`, { back: '#/settings' });
    onSubmit($('form'), async (f) => {
      localStorage.token = (await api('/password', 'PUT', f)).token;
      toast('Password changed');
      leave('#/settings');
    });
  };
}

async function devicesPage() {
  const { devices, max } = await api('/devices');
  const when = (ms) => (ms ? new Date(ms).toLocaleString(LOCALE[lang], { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : t('before this update'));
  return () => {
    show('Devices', `
      <p class="soft">${t('This account is logged in on {n} of {max} devices. If you do not know one, log it out and change your password.', { n: devices.length, max })}</p>
      <div class="list">${devices.map((d) => `<div><span class="l"><b>${esc(d.name)}</b><span class="soft">${d.current ? t('This device') : t('Last used: {time}', { time: when(d.lastSeen) })}</span></span>
        ${d.current ? '' : `<button class="danger small" data-device="${esc(d.id)}">Log out</button>`}</div>`).join('')}</div>
      ${devices.length < max ? '<a class="btn" style="margin-top:12px" href="#/linkdevice">Link a device</a>' : `<p class="soft" style="margin-top:12px">${t('You have reached {max} devices. Log one out to link another.', { max })}</p>`}`, { back: '#/settings' });
    onClick('[data-device]', async (b) => {
      if (!confirm(t('Log out this device?'))) return;
      await api(`/devices/${b.dataset.device}`, 'DELETE');
      toast('Device logged out');
      render();
    });
  };
}

// On the logged-in device: show the QR code and wait until the other device has used it.
async function showLinkPage() {
  await loadScript('vendor/qrcode.js');
  const before = (await api('/devices')).devices.map((d) => d.id);
  const { code, seconds } = await api('/devices/link', 'POST');
  return () => {
    const qr = window.qrcode(0, 'M');
    qr.addData(`${SERVER}/#/link/${code}`);
    qr.make();
    show('Link a device', `
      <div class="card" style="text-align:center">
        <p>On the other device, open Interest Book and tap “Link with QR code” on the login page.</p>
        <div id="qr">${qr.createSvgTag({ cellSize: 6, margin: 24, scalable: true })}</div>
        <p style="font-size:1.4rem;font-weight:700;letter-spacing:.06em" id="linkcode">${esc(code)}</p>
        <p class="soft" id="left"></p>
      </div>
      <p class="soft">Whoever scans this can open your account. Do not send it to anyone.</p>`, { back: '#/devices' });
    const box = $('#qr');
    const end = Date.now() + seconds * 1000;
    let asking = false;
    const timer = setInterval(async () => {
      if (!box.isConnected) return clearInterval(timer);
      const left = Math.ceil((end - Date.now()) / 1000);
      if (left <= 0) {
        clearInterval(timer);
        box.innerHTML = `<button id="again">${t('Show a new code')}</button>`;
        $('#linkcode').textContent = '';
        $('#left').textContent = t('This code is too old.');
        return onClick('#again', render);
      }
      $('#left').textContent = t('Works once, for {n} more seconds', { n: left });
      if (asking || left % 3) return;
      asking = true;
      const added = await api('/devices').then((x) => x.devices.find((d) => !before.includes(d.id)), () => null);
      asking = false;
      if (added && box.isConnected) {
        clearInterval(timer);
        toast(t('{name} is linked', { name: added.name }));
        leave('#/devices');
      }
    }, 1000);
  };
}

async function recoveryPage() {
  return () => {
    show('Recovery code', `
      <form class="card">
        <p class="soft">With this code you can choose a new password if you forget yours. Making a new code cancels the old one.</p>
        <div class="err"></div>
        <label>Your password<input name="password" type="password" autocomplete="current-password" required></label>
        <button type="submit">Show a new code</button>
      </form>`, { back: '#/settings' });
    onSubmit($('form'), async (f) => {
      showRecoveryCode((await api('/me/recovery-code', 'POST', f)).recoveryCode, () => leave('#/settings'));
    });
  };
}

async function deletePage() {
  const loans = (await api('/loans')).length;
  return () => {
    show('Delete my account', `
      <form class="card">
        <p>${t('This deletes your account and everything in it: {loans}, people and ID proofs. It cannot be undone.', { loans: `<b>${loanCount(loans)}</b>` })}</p>
        <p class="soft">Private backups can still contain your data for up to 90 days.</p>
        <div class="err"></div>
        <label>Your password<input name="password" type="password" autocomplete="current-password" required></label>
        <button type="submit" class="danger">Delete my account</button>
      </form>`, { back: '#/settings' });
    onSubmit($('form'), async (f) => {
      await api('/me/delete', 'POST', { ...f, loans });
      localStorage.removeItem('token');
      toast('Account deleted');
      go('#/');
    });
  };
}

// ---------- navigation ----------
const NAV = [
  ['#/', 'Home', '<path d="M4 11l8-7 8 7v9h-5v-6H9v6H4z"/>'],
  ['#/loans', 'Loans', '<path d="M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01"/>'],
  ['#/new', 'New loan', '<circle cx="12" cy="12" r="9"/><path d="M12 8v8M8 12h8"/>'],
  ['#/people', 'People', '<circle cx="9" cy="8" r="4"/><path d="M2 20c0-4 3-6 7-6s7 2 7 6M16 4a4 4 0 010 8M18 14c3 1 4 3 4 6"/>'],
  ['#/settings', 'Profile', '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="10" r="3"/><path d="M6.5 19c1-3 3-4 5.5-4s4.5 1 5.5 4"/>'],
];
const ROUTES = { '': homePage, loans: loansPage, loan: loanPage, pay: payPage, payall: payAllPage, new: loanFormPage, edit: loanFormPage, people: peoplePage, person: personPage, proof: proofPage, settings: settingsPage, recovery: recoveryPage, chat: chatPage, devices: devicesPage, linkdevice: showLinkPage, profile: profilePage, password: passwordPage, delete: deletePage };

// ---------- new version of the phone app ----------
let newVersion = null; // { name, state }: only set in the Android app when the server has a newer one
let checkedAt = 0;
async function checkUpdate() {
  const updater = IN_APP && window.Capacitor.Plugins.Updater;
  if (!updater || newVersion || Date.now() - checkedAt < 3600e3) return;
  checkedAt = Date.now();
  try {
    const mine = await updater.info();
    if (!mine.canInstall) return; // the Play Store updates its own apps
    const newest = await (await fetch(`${SERVER}/api/app`, { signal: AbortSignal.timeout(90000) })).json();
    if (newest.code > mine.code) newVersion = { name: newest.name, state: '' };
    drawUpdate();
  } catch {
    checkedAt = 0; // offline; tried again on the next page
  }
}
function drawUpdate() {
  const box = $('#update');
  const page = location.hash.replace(/^#\/?/, '');
  box.hidden = !newVersion || !['', 'settings'].includes(page);
  if (box.hidden) return;
  const { name, state, busy } = newVersion;
  box.innerHTML = `<div class="card"><span class="l"><b>${t('New version {v}', { v: esc(name) })}</b><br><span class="soft" role="status">${t(state || 'You stay logged in and your data stays safe.', { n: newVersion.percent })}</span></span>
    <button ${busy ? 'disabled' : ''}>${t('Update')}</button></div>`;
  $('button', box).onclick = installUpdate;
}
async function installUpdate() {
  const updater = window.Capacitor.Plugins.Updater;
  const say = (state, busy) => { Object.assign(newVersion, { state, busy }); drawUpdate(); };
  say('Downloading…', true);
  const listener = await updater.addListener('progress', ({ percent }) => {
    if (!newVersion.busy) return;
    newVersion.percent = percent;
    say('Downloading… {n}%', true);
  });
  try {
    await updater.update({ url: `${SERVER}/download/InterestBook.apk` });
    say('Tap Install on the next screen. If Android asks, allow Interest Book to install apps.', false);
  } catch {
    say('The update did not download. Check your internet and tap Update again.', false);
  } finally {
    listener.remove();
  }
}

let current = 0;
async function render() {
  const turn = ++current;
  const [path, query] = location.hash.replace(/^#\/?/, '').split('?');
  const [name, id] = path.split('/');
  drawUpdate();
  checkUpdate();
  const nav = $('#nav');
  nav.hidden = true;
  try {
    if (!store.token) return await (name === 'forgot' ? forgotPage() : name === 'link' ? linkPage(id) : name === 'signup' ? signupPage() : loginPage());
    nav.innerHTML = NAV.map(([href, text, icon]) =>
      `<a href="${href}" ${href === `#/${name}` ? 'aria-current="page"' : ''}><svg viewBox="0 0 24 24" aria-hidden="true">${icon}</svg>${t(text)}</a>`).join('');
    nav.hidden = false;
    const draw = await (ROUTES[name] ?? homePage)(id, new URLSearchParams(query));
    if (turn === current) draw();
  } catch (ex) {
    if (turn !== current) return;
    show('Interest Book', `<div class="err" translate="no">${esc(tError(ex.message))}</div><button id="retry">Try again</button>`);
    onClick('#retry', render);
  }
}

// Android back button: previous page, or close the app on the home page.
if (IN_APP) {
  const { App } = window.Capacitor.Plugins;
  App?.addListener('resume', checkUpdate);
  App?.addListener('backButton', ({ canGoBack }) => {
    if (canGoBack && !['', '#/'].includes(location.hash)) history.back();
    else App.exitApp();
  });
}
addEventListener('hashchange', (e) => {
  previous = new URL(e.oldURL).hash;
  render();
});
render();
