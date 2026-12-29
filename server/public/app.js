// Runs both in the browser (served by the Node server) and inside the Android app.
const IN_APP = !!window.Capacitor?.isNativePlatform?.();

const ONLINE_SERVER = 'https://interest-book.onrender.com';
// Phones set up before the app went online still point to the PC.
if (IN_APP && localStorage.server === 'http://192.168.0.132:4000') {
  localStorage.removeItem('server');
  localStorage.removeItem('token');
}

const store = {
  get server() { return IN_APP ? localStorage.server || ONLINE_SERVER : location.origin; },
  get token() { return localStorage.token || ''; },
};

// ---------- helpers ----------
const $ = (s, root = document) => root.querySelector(s);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const inr = (n) => '₹' + Number(n).toLocaleString('en-IN', { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 });
const day = (iso) => iso ? new Date(iso + 'T00:00:00').toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '—';
const days = (n) => `${n} ${n === 1 ? 'day' : 'days'}`;
const today = () => { const d = new Date(); return new Date(d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };
const PER = { daily: 'day', monthly: 'month', yearly: 'year' };
const rateText = (l) => (l.rateType === 'fixed' ? `Fixed ${inr(l.fixedInterest)}` : `${l.rate}% per ${PER[l.rateType]}`);
const STATUS = { active: 'Active', overdue: 'Overdue', closed: 'Closed' };
const KIND = { payment: 'Payment', principal: 'Principal only', discount: 'Discount' };

let toastTimer;
function toast(msg, ms = 2500) {
  $('#toast').textContent = msg;
  $('#toast').classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $('#toast').classList.remove('on'), ms);
}

async function request(path, { method = 'GET', body, server = store.server, seconds = 100 } = {}) {
  let res;
  // A free online server sleeps when unused and needs about a minute to start.
  const slow = setTimeout(() => toast('The server is waking up. This can take a minute…', 90000), 4000);
  try {
    res = await fetch(`${server}/api${path}`, {
      method,
      headers: { ...(body && { 'Content-Type': 'application/json' }), ...(store.token && { Authorization: `Bearer ${store.token}` }) },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(seconds * 1000),
    });
  } catch {
    throw new Error('Cannot reach the server. Check that it is running and that you are connected.');
  } finally {
    clearTimeout(slow);
    if ($('#toast').textContent.startsWith('The server is waking')) $('#toast').classList.remove('on');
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
  if (!res.ok) throw new Error(data.error || 'The server gave an unexpected answer');
  return data;
}

const go = (hash) => { if (location.hash === hash) render(); else location.hash = hash; };
// Leaves a finished form so that Back does not reopen it.
let previous = '';
const leave = (hash) => { if (previous === hash) history.back(); else location.replace(hash); };

function show(title, html, { back, action = '' } = {}) {
  $('#top').innerHTML = `<div class="bar">${back ? `<a href="${back}" aria-label="Back">←</a>` : ''}<h1>${esc(title)}</h1>${action}</div>`;
  $('#page').innerHTML = html;
  scrollTo(0, 0);
}

// Wires a form: shows errors in its .err box and blocks double taps.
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
      err.textContent = ex.message;
      err.scrollIntoView({ block: 'nearest' });
    } finally {
      btn.disabled = false;
    }
  });
}
const onClick = (selector, handler) => document.querySelectorAll(selector).forEach((el) =>
  el.addEventListener('click', async () => {
    try { await handler(el); } catch (ex) { alert(ex.message); }
  }));

const loanRow = (l) => `
  <a href="#/loan/${l.id}">
    <span class="l"><b>${esc(l.borrowerName)}</b>
      <span class="soft">${inr(l.principal)} · ${rateText(l)}<br>${day(l.startDate)} · ${days(l.days)}</span></span>
    <span class="r"><b class="num">${inr(l.totalDue)}</b><span class="tag ${l.status}">${STATUS[l.status]}</span></span>
  </a>`;
const loanList = (loans, empty) => (loans.length ? `<div class="list">${loans.map(loanRow).join('')}</div>` : `<div class="card soft">${empty}</div>`);
const lines = (rows) => `<dl>${rows.filter(Boolean).map(([k, v, cls = '']) => `<div class="${cls}"><dt>${k}</dt><dd>${v}</dd></div>`).join('')}</dl>`;

// ---------- before login ----------
function serverPage() {
  show('Connect to server', `
    <form class="card">
      <p class="soft">This is the online server. Change it only if you use your own.</p>
      <div class="err"></div>
      <label>Server address<input name="server" inputmode="url" autocapitalize="off" autocorrect="off" required
        placeholder="http://192.168.0.10:4000" value="${esc(store.server)}"></label>
      <button type="submit">Connect</button>
    </form>`);
  onSubmit($('form'), async ({ server }) => {
    let url = server.trim().replace(/\/+$/, '');
    if (!/^https?:\/\//i.test(url)) url = 'http://' + url;
    const res = await request('/status', { server: url });
    const info = await res.json().catch(() => ({}));
    if (info.app !== 'interest-book') throw new Error('That address is not an Interest Book server');
    if (url !== store.server) localStorage.removeItem('token'); // never send a login to a different server
    localStorage.server = url;
    go('#/');
  });
}

async function loginPage() {
  show('Interest Book', '<div class="card soft">Connecting…</div>');
  const { needsSetup, needsSetupCode } = await api('/status');
  show('Interest Book', `
    <form class="card">
      <h2 style="margin-top:0">${needsSetup ? 'Create your account' : 'Log in'}</h2>
      ${needsSetup ? '<p class="soft">This is the only account. Keep the password safe.</p>' : ''}
      <div class="err"></div>
      <label>Username<input name="username" autocomplete="username" autocapitalize="off" required></label>
      <label>Password<input name="password" type="password" minlength="${needsSetup ? 8 : 1}" autocomplete="${needsSetup ? 'new-password' : 'current-password'}" required></label>
      ${needsSetup && needsSetupCode ? '<label>Setup code (the SETUP_CODE you chose for the server)<input name="setupCode" autocomplete="off" autocapitalize="off" required></label>' : ''}
      <button type="submit">${needsSetup ? 'Create account' : 'Log in'}</button>
    </form>
    ${IN_APP ? '<a class="btn plain" href="#/server">Change server</a>' : ''}`);
  onSubmit($('form'), async (f) => {
    localStorage.token = (await api(needsSetup ? '/setup' : '/login', 'POST', f)).token;
    go('#/');
  });
}

// ---------- pages ----------
async function homePage() {
  const { totals: t, counts, overdue, recent } = await api('/dashboard');
  return () => show('Interest Book', `
    <div class="card">
      <div class="soft">Total still to collect</div>
      <div class="big num">${inr(t.totalDue)}</div>
      <div class="soft">${inr(t.principalDue)} principal + ${inr(t.interestDue)} interest</div>
    </div>
    <div class="card">${lines([
      ['Total given', inr(t.principal)],
      ['Total received back', inr(t.totalReceived)],
      ['Principal received', inr(t.principalReceived)],
      ['Interest received (your earning)', `<span class="good">${inr(t.interestReceived)}</span>`],
      ['Total interest so far', inr(t.interestTotal)],
      t.discount > 0 && ['Discount given', inr(t.discount)],
      ['Loans', `${counts.active + counts.overdue} open, ${counts.closed} closed`],
    ])}</div>
    ${overdue.length ? `<h2 class="bad">Past return date (${overdue.length})</h2>${loanList(overdue)}` : ''}
    <h2>Latest loans</h2>
    ${loanList(recent, 'No loans yet. Tap “New loan” to add the first one.')}`);
}

async function loansPage(_id, params) {
  const all = await api('/loans');
  const status = params.get('status') || 'open';
  const match = { open: (l) => l.status !== 'closed', overdue: (l) => l.status === 'overdue', closed: (l) => l.status === 'closed', all: () => true };
  const loans = all.filter(match[status] ?? match.all);
  const names = { open: 'Open', overdue: 'Overdue', closed: 'Closed', all: 'All' };
  return () => {
    show('Loans', `
      <div class="tabs">${Object.entries(names).map(([k, n]) => `<a href="#/loans?status=${k}" ${k === status ? 'aria-current="true"' : ''}>${n} (${all.filter(match[k]).length})</a>`).join('')}</div>
      <input type="search" id="q" placeholder="Search name or phone" aria-label="Search name or phone" style="margin-bottom:12px">
      <div id="results"></div>`);
    const draw = () => {
      const q = $('#q').value.trim().toLowerCase();
      $('#results').innerHTML = loanList(loans.filter((l) => `${l.borrowerName} ${l.borrowerPhone}`.toLowerCase().includes(q)), 'No loans here.');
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
        <div class="soft">${inr(l.principalDue)} principal + ${inr(l.interestDue)} interest</div>
      </div>
      <div class="card">${lines([
        ['Amount given', inr(l.principal)],
        ['Interest', rateText(l)],
        ['From', day(l.startDate)],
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
      ${l.notes ? `<div class="card" style="white-space:pre-wrap;overflow-wrap:anywhere">${esc(l.notes)}</div>` : ''}
      ${closed ? '' : `<a class="btn" href="#/pay/${l.id}">Add payment</a>`}
      <h2>Payments received</h2>
      ${l.payments.length ? `<div class="list">${l.payments.map((p) => `
        <div><span class="l"><b>${inr(p.amount)}</b>
          <span class="soft">${day(p.date)}${p.kind === 'payment' ? '' : ' · ' + KIND[p.kind]}<br>
          ${inr(p.toInterest)} interest, ${inr(p.toPrincipal)} principal<br>${inr(p.remaining)} remaining after this
          ${p.notes ? `<br>${esc(p.notes)}` : ''}</span></span>
          <button class="danger small" data-pay="${p.id}" data-text="${inr(p.amount)} on ${day(p.date)}">Delete</button></div>`).join('')}</div>`
        : '<div class="card soft">No payments yet.</div>'}
      <h2>More</h2>
      <div class="stack">
        ${l.borrowerPhone ? `<a class="btn plain" href="tel:${esc(l.borrowerPhone.replace(/[^\d+]/g, ''))}">Call ${esc(l.borrowerPhone)}</a>` : ''}
        <a class="btn plain" href="#/person/${l.borrowerId}">ID proofs, phone check and all loans</a>
        <button class="danger" id="del">Delete loan</button>
      </div>`, { back: '#/loans', action: `<a href="#/edit/${l.id}">Edit</a>` });
    onClick('[data-pay]', async (b) => {
      if (!confirm(`Delete the payment of ${b.dataset.text}?`)) return;
      await api(`/payments/${b.dataset.pay}`, 'DELETE');
      toast('Payment deleted');
      render();
    });
    onClick('#del', async () => {
      if (!confirm(`Delete this ${inr(l.principal)} loan and all its payments? This cannot be undone.`)) return;
      await api(`/loans/${l.id}`, 'DELETE');
      toast('Loan deleted');
      leave('#/loans');
    });
  };
}

async function payPage(id) {
  const l = await api(`/loans/${id}`);
  return () => {
    show('Add payment', `
      <form>
        <div class="card"><b>${esc(l.borrowerName)}</b><div class="soft" id="due" aria-live="polite"></div></div>
        <div class="card">
          <div class="err"></div>
          <label>Date received<input type="date" name="date" value="${today()}" min="${l.startDate}" max="${today()}" required></label>
          <label>Amount (₹)<input name="amount" type="number" inputmode="decimal" min="0.01" step="0.01" required></label>
          <button type="button" class="plain small" id="full" style="margin:-4px 0 14px">Fill full amount</button>
          <label>Type<select name="kind">
            <option value="payment">Payment (interest first, then principal)</option>
            <option value="principal">Principal only (interest stays pending)</option>
            <option value="discount">Discount (waived, no money received)</option>
          </select></label>
          <label>Notes<input name="notes" maxlength="500" placeholder="Cash, UPI…"></label>
          <button type="submit">Save payment</button>
        </div>
      </form>`, { back: `#/loan/${id}` });
    const form = $('form');
    let due = null;
    const refresh = async () => {
      const date = form.date.value;
      due = null;
      if (!date) return;
      try {
        const at = await api(`/loans/${id}?asOf=${date}`);
        if (form.date.value !== date) return;
        due = at;
        $('#due').textContent = `Due on ${day(date)}: ${inr(at.totalDue)} (${inr(at.principalDue)} principal + ${inr(at.interestDue)} interest)`;
      } catch (ex) {
        $('#due').textContent = ex.message;
      }
    };
    form.date.addEventListener('change', refresh);
    $('#full').addEventListener('click', () => {
      if (due) form.amount.value = form.kind.value === 'principal' ? due.principalDue : due.totalDue;
    });
    refresh();
    onSubmit(form, async (f) => {
      const after = await api(`/loans/${id}/payments`, 'POST', f);
      toast(after.status === 'closed' ? 'Saved. Loan fully closed.' : 'Payment saved');
      leave(`#/loan/${id}`);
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
        ${editing ? `<p><b>${esc(l.borrowerName)}</b></p>` : `
          <label ${people.length ? '' : 'hidden'}>Person<select name="borrowerId">
            ${opt('', '+ New person', chosen)}${people.map((p) => opt(p.id, esc(p.name + (p.phone ? ` (${p.phone})` : '')), chosen)).join('')}
          </select></label>
          <div id="newPerson">
            <label>Name<input name="name" maxlength="100" autocomplete="off"></label>
            <label>Phone<input name="phone" type="tel" maxlength="30" autocomplete="off"></label>
          </div>`}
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
          <label>Return by (optional)<input name="dueDate" type="date" value="${l.dueDate ?? ''}"></label>
        </div>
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
      $('#hint').textContent = fixed
        ? (amount && form.fixedInterest.value ? `Total to collect: ${inr(amount + Number(form.fixedInterest.value))}` : 'The same interest no matter how many days.')
        : (amount && form.rate.value ? `Interest: ${inr(Math.round(amount * form.rate.value) / 100)} per ${PER[form.rateType.value]}` : '₹2 per ₹100 per month = 2% per month.');
    };
    form.addEventListener('input', update);
    update();
    onSubmit(form, async ({ name, phone, ...f }) => {
      const saved = editing ? await api(`/loans/${id}`, 'PUT', f) : await api('/loans', 'POST', { ...f, borrower: { name, phone } });
      toast(editing ? 'Changes saved' : 'Loan saved');
      leave(`#/loan/${saved.id}`);
    });
  };
}

async function peoplePage() {
  const people = await api('/borrowers');
  return () => show('People', people.length ? `<div class="list">${people.map((p) => `
    <a href="#/person/${p.id}"><span class="l"><b>${esc(p.name)}</b><span class="soft">${esc(p.phone) || 'No phone'} · ${p.loanCount} ${p.loanCount === 1 ? 'loan' : 'loans'}</span></span>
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
        <p><b>${esc(p.name)}</b></p>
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
      $('#numLabel').textContent = { aadhaar: 'Aadhaar number (12 digits)', pan: 'PAN number', other: 'Name or number of the proof' }[type];
      $('#proofHint').textContent = {
        aadhaar: 'The number is checked for typing mistakes and only its last 4 digits are kept. For the photo, a masked Aadhaar is safest.',
        pan: 'The number is checked for typing mistakes.', other: 'For example voter ID, driving licence or cheque.',
      }[type];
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
        } catch (ex) { alert(ex.message); }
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
    <div style="flex-wrap:wrap"><span class="l"><b>${PROOF[x.type]}</b><span class="soft">${x.number ? (x.type === 'aadhaar' ? 'XXXX XXXX ' : '') + esc(x.number) + '<br>' : ''}Added ${day(x.addedOn)}</span></span>
    <span style="display:flex;gap:8px">${x.hasPhoto ? `<button class="plain small" data-photo="${x.id}">View photo</button>` : ''}<button class="danger small" data-proof="${x.id}">Delete</button></span></div>`).join('')}</div>`
    : '<div class="card soft">No proofs yet.</div>'}
  <a class="btn plain" style="margin-top:10px" href="#/proof/${p.id}">Add Aadhaar, PAN or other proof</a>
  <h2>Phone check</h2>
  <div class="card">
    ${!p.phone ? '<span class="soft">Save a phone number below first.</span>'
      : p.phoneVerifiedOn ? `<b class="good">${esc(p.phone)} verified</b><div class="soft">by SMS code on ${day(p.phoneVerifiedOn)}</div>`
      : `<p>${esc(p.phone)} <span class="bad">not verified</span></p>
        <p class="soft">Your SMS app opens with a code. Send it, then ask ${esc(p.name)} to read the code back to you.</p>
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
    if (!confirm('Delete this proof?')) return;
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
  const sum = (k) => p.loans.reduce((s, l) => s + Math.round(l[k] * 100), 0) / 100;
  return () => {
    show(p.name, `
      <div class="card">${lines([
        ['Total given', inr(sum('principal'))],
        ['Total received', inr(sum('totalReceived'))],
        ['Interest received', inr(sum('interestReceived'))],
        ['Total remaining', inr(sum('totalDue')), 'total'],
      ])}</div>
      <a class="btn" href="#/new?person=${p.id}">New loan for ${esc(p.name)}</a>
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
      ${p.loans.length ? '' : '<button class="danger" id="del">Delete person</button>'}`, { back: '#/people' });
    wireProofs(p);
    onSubmit($('#details'), async (f) => {
      await api(`/borrowers/${id}`, 'PUT', f);
      toast('Details saved');
      render();
    });
    onClick('#del', async () => {
      if (!confirm(`Delete ${p.name} and their ID proofs?`)) return;
      await api(`/borrowers/${id}`, 'DELETE');
      leave('#/people');
    });
  };
}

async function settingsPage() {
  return () => {
    show('Settings', `
      <form class="card">
        <h2 style="margin-top:0">Change password</h2>
        <div class="err"></div>
        <label>Current password<input name="currentPassword" type="password" autocomplete="current-password" required></label>
        <label>New password<input name="newPassword" type="password" minlength="8" autocomplete="new-password" required></label>
        <button type="submit" class="plain">Change password</button>
      </form>
      <div class="stack">
        ${IN_APP ? `<p class="soft">Server: ${esc(store.server)}</p><a class="btn plain" href="#/server">Change server</a>`
          : '<button class="plain" id="csv">Download all loans (Excel / CSV)</button><button class="plain" id="backup">Download full backup</button>'}
        <button class="danger" id="out">Log out</button>
      </div>`);
    onSubmit($('form'), async (f) => {
      localStorage.token = (await api('/password', 'PUT', f)).token;
      $('form').reset();
      toast('Password changed');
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
    onClick('#backup', () => download('/backup', `interest-${today()}.db`));
    onClick('#out', async () => {
      await api('/logout', 'POST').catch(() => {});
      localStorage.removeItem('token');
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
  ['#/settings', 'Settings', '<path d="M4 7h10M18 7h2M4 17h2M10 17h10"/><circle cx="16" cy="7" r="2"/><circle cx="8" cy="17" r="2"/>'],
];
const ROUTES = { '': homePage, loans: loansPage, loan: loanPage, pay: payPage, new: loanFormPage, edit: loanFormPage, people: peoplePage, person: personPage, proof: proofPage, settings: settingsPage };

let current = 0;
async function render() {
  const turn = ++current;
  const [path, query] = location.hash.replace(/^#\/?/, '').split('?');
  const [name, id] = path.split('/');
  const nav = $('#nav');
  nav.hidden = true;
  if (IN_APP && name === 'server') return serverPage();
  try {
    if (!store.token) return await loginPage();
    nav.innerHTML = NAV.map(([href, text, icon]) =>
      `<a href="${href}" ${href === `#/${name}` ? 'aria-current="page"' : ''}><svg viewBox="0 0 24 24" aria-hidden="true">${icon}</svg>${text}</a>`).join('');
    nav.hidden = false;
    const draw = await (ROUTES[name] ?? homePage)(id, new URLSearchParams(query));
    if (turn === current) draw();
  } catch (ex) {
    if (turn !== current) return;
    show('Interest Book', `<div class="err">${esc(ex.message)}</div><div class="stack"><button id="retry">Try again</button>
      ${IN_APP ? '<a class="btn plain" href="#/server">Change server</a>' : ''}</div>`);
    onClick('#retry', render);
  }
}

// Android back button: previous page, or close the app on the home page.
if (IN_APP) {
  const { App } = window.Capacitor.Plugins;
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
