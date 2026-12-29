// The loan assistant. It understands common questions and answers only from the account's own records.
// Nothing is sent to any outside service.
import { computeLoan } from './interest.js';
import { LOCALE, translate } from '../public/lang.js';

const DAY = 86400000;
const iso = (ms) => new Date(ms).toISOString().slice(0, 10);
const plus = (date, n) => iso(Date.parse(date) + n * DAY);
const inr = (n) => '₹' + n.toLocaleString('en-IN', { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 });
const sum = (list, f) => Math.round(list.reduce((s, x) => s + f(x) * 100, 0)) / 100;
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

export const SUGGESTIONS = ['Who has to pay this week?', 'Who is late?', 'How much is left to collect?', 'Payments received this month', 'Who owes the most?', 'Interest on 50000 at 2% for 3 months'];

const validDate = (y, m, d) => {
  const ms = Date.UTC(y, m - 1, d);
  return new Date(ms).getUTCDate() === d && new Date(ms).getUTCMonth() === m - 1 ? iso(ms) : null;
};

// Finds the time the question is about: { from, to, label }.
function period(t, today, tr, day) {
  const [y, m] = today.split('-').map(Number);
  const monthOf = (year, month) => ({ from: iso(Date.UTC(year, month - 1, 1)), to: iso(Date.UTC(year, month, 0)) });
  const monday = plus(today, -((new Date(today).getUTCDay() + 6) % 7));
  const one = (d, label) => ({ from: d, to: d, label });
  let x;
  if ((x = /\b(\d{4})-(\d\d)-(\d\d)\b/.exec(t)) && (x = validDate(+x[1], +x[2], +x[3]))) return one(x, tr('on {d}', { d: day(x) }));
  if ((x = /\b(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})\b/.exec(t)) && (x = validDate(+x[3], +x[2], +x[1]))) return one(x, tr('on {d}', { d: day(x) }));
  const month = `(${MONTHS.join('|')})[a-z]*`;
  x = new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?(?: of)? ${month}(?: (\\d{4}))?\\b`).exec(t);
  if (x && (x = validDate(+(x[3] ?? y), MONTHS.indexOf(x[2]) + 1, +x[1]))) return one(x, tr('on {d}', { d: day(x) }));
  if (/\btoday\b/.test(t)) return one(today, tr('today'));
  if (/\btomorrow\b/.test(t)) return one(plus(today, 1), tr('tomorrow'));
  if (/\byesterday\b/.test(t)) return one(plus(today, -1), tr('yesterday'));
  if ((x = /\b(next|last|past) (\d{1,3}) days?\b/.exec(t)))
    return x[1] === 'next' ? { from: today, to: plus(today, +x[2]), label: tr('in the next {n} days', { n: x[2] }) } : { from: plus(today, -x[2]), to: today, label: tr('in the last {n} days', { n: x[2] }) };
  if (/\bthis week\b/.test(t)) return { from: monday, to: plus(monday, 6), label: tr('this week') };
  if (/\bnext week\b/.test(t)) return { from: plus(monday, 7), to: plus(monday, 13), label: tr('next week') };
  if (/\blast week\b/.test(t)) return { from: plus(monday, -7), to: plus(monday, -1), label: tr('last week') };
  if (/\bthis month\b/.test(t)) return { ...monthOf(y, m), label: tr('this month') };
  if (/\bnext month\b/.test(t)) return { ...monthOf(y, m + 1), label: tr('next month') };
  if (/\blast month\b/.test(t)) return { ...monthOf(y, m - 1), label: tr('last month') };
  if (/\bthis year\b/.test(t)) return { from: `${y}-01-01`, to: `${y}-12-31`, label: tr('this year') };
  if (/\blast year\b/.test(t)) return { from: `${y - 1}-01-01`, to: `${y - 1}-12-31`, label: tr('last year') };
  x = new RegExp(`\\b(?:in|for|of|during) ${month}(?: (\\d{4}))?\\b`).exec(t);
  if (x) {
    const n = MONTHS.indexOf(x[1]);
    return { ...monthOf(+(x[2] ?? y), n + 1), label: tr('in {m}', { m: day(iso(Date.UTC(+(x[2] ?? y), n, 1)), { month: 'long', year: 'numeric' }) }) };
  }
  return null;
}

// Words of the questions themselves, which must not be taken for a person's first name.
const COMMON = new Set(('who how much what when which many money loan loans due date dates pay paid payment payments repay repayment interest total today tomorrow week month year ' +
  'late left collect collected received given give gave owe owes most the and for this next last has have not yet all open closed people person show list tell about from with day days is are did does will may').split(' '));
const words = (s) => s.toLowerCase().split(/[^\p{L}\p{M}\p{N}]+/u).filter(Boolean);

function findPeople(t, loans) {
  const asked = words(t);
  const people = [...Map.groupBy(loans, (l) => l.borrowerId).values()];
  const full = people.filter(([l]) => ` ${asked.join(' ')} `.includes(` ${words(l.borrowerName).join(' ')} `) && !words(l.borrowerName).every((w) => COMMON.has(w)));
  if (full.length) {
    // "Ravi Kumar" must not also bring up "Ravi".
    const longest = Math.max(...full.map(([l]) => words(l.borrowerName).length));
    return full.filter(([l]) => words(l.borrowerName).length === longest);
  }
  return people.filter(([l]) => words(l.borrowerName).some((w) => w.length > 2 && !COMMON.has(w) && asked.some((a) => a === w || a === `${w}s` || (/[^\x00-\x7f]/.test(w) && a.startsWith(w)))));
}

function calculator(t, today, tr) {
  const amount = /(?:₹|rs\.?|inr)?\s*(\d[\d,]*(?:\.\d+)?)\s*(k|thousand|lakhs?|lacs?|crores?)?\b(?!\s*(?:%|percent|days?|months?|years?))/.exec(t);
  const rate = /(\d+(?:\.\d+)?)\s*(?:%|percent)/.exec(t);
  const time = /(\d{1,4})\s*(day|month|year)s?\b/.exec(t);
  if (!amount || !rate || !time) return null;
  const size = { k: 1e3, t: 1e3, l: 1e5, c: 1e7 }[amount[2]?.[0]] ?? 1;
  const principal = Number(amount[1].replaceAll(',', '')) * size;
  if (!(principal > 0) || principal > 1e11 || rate[1] > 1000) return null;
  const type = /(per|a|every|each|\/)\s*day|daily/.test(t) ? 'daily' : /(per|a|every|each|\/)\s*(year|annum)|yearly|annual|p\.?a\b/.test(t) ? 'yearly' : 'monthly';
  // Whole months and years are exact; anything else is counted on the calendar from today.
  const n = +time[1];
  const [y, m, d] = today.split('-').map(Number);
  const months = time[2] === 'year' ? n * 12 : n;
  const end = time[2] === 'day' ? plus(today, n) : iso(Date.UTC(y, m - 1 + months, Math.min(d, new Date(Date.UTC(y, m + months, 0)).getUTCDate())));
  const c = computeLoan({ principal: Math.round(principal * 100), rate_type: type, rate: +rate[1], fixed_interest: 0, start_date: today }, [], end);
  return { text: tr('{amount} at {rate} for {time}: the interest is {interest}, so {total} in total.', {
    amount: inr(principal), rate: tr({ daily: '{rate}% per day', monthly: '{rate}% per month', yearly: '{rate}% per year' }[type], { rate: rate[1] }),
    time: tr(`{n} ${time[2]}${n === 1 ? '' : 's'}`, { n }), interest: inr(c.interestTotal / 100), total: inr(c.totalDue / 100),
  }) };
}

// Telugu and Hindi question words, turned into the English ones that the rest understands. Longer ones first.
const WORDS = Object.entries({
  'ఈ రోజు': 'today', 'ఈరోజు': 'today', 'రేపు': 'tomorrow', 'నిన్న': 'yesterday', 'ఈ వారం': 'this week', 'వచ్చే వారం': 'next week', 'గత వారం': 'last week',
  'ఈ నెల': 'this month', 'వచ్చే నెల': 'next month', 'గత నెల': 'last month', 'ఈ సంవత్సరం': 'this year', 'ఆలస్యం': 'late', 'గడువు దాటి': 'late', 'చెల్లించలేదు': 'late', 'కట్టలేదు': 'late',
  'అందరికంటే ఎక్కువ': 'most', 'ఎక్కువ': 'most', 'వచ్చిన': 'received', 'వచ్చాయి': 'received', 'వచ్చింది': 'received', 'చెల్లించిన': 'received', 'చెల్లించారు': 'received', 'చెల్లింపులు': 'received', 'కట్టారు': 'received', 'అందిన': 'received',
  'ఇచ్చిన': 'given', 'ఇచ్చాను': 'given', 'వడ్డీ': 'interest', 'తేదీ': 'due', 'గడువు': 'due', 'చెల్లించాలి': 'due', 'కట్టాలి': 'due', 'ఎప్పుడు': 'due', 'వసూలు': 'collect', 'మొత్తం': 'total', 'బాకీ': 'balance', 'మిగిలి': 'balance', 'అప్పులు': 'loans', 'సహాయం': 'help',
  'రోజుకు': 'per day', 'నెలకు': 'per month', 'సంవత్సరానికి': 'per year', 'రోజు': 'days', 'నెల': 'months', 'సంవత్సర': 'years', 'శాతం': 'percent', 'లక్ష': 'lakh', 'వేల': 'thousand',
  'आज': 'today', 'इस हफ्ते': 'this week', 'इस सप्ताह': 'this week', 'अगले हफ्ते': 'next week', 'अगले सप्ताह': 'next week', 'पिछले हफ्ते': 'last week', 'पिछले सप्ताह': 'last week',
  'इस महीने': 'this month', 'अगले महीने': 'next month', 'पिछले महीने': 'last month', 'इस साल': 'this year', 'देर': 'late', 'लेट': 'late', 'नहीं दिया': 'late', 'नहीं चुकाया': 'late',
  'सबसे ज्यादा': 'most', 'सबसे ज़्यादा': 'most', 'मिला': 'received', 'मिले': 'received', 'मिली': 'received', 'प्राप्त': 'received', 'भुगतान': 'received', 'चुकाया': 'received', 'दिया': 'given', 'दिए': 'given', 'ब्याज': 'interest',
  'तारीख': 'due', 'देना है': 'due', 'देने हैं': 'due', 'चुकाना': 'due', 'कब': 'due', 'वसूल': 'collect', 'कुल': 'total', 'बाकी': 'balance', 'बकाया': 'balance', 'कर्ज': 'loans', 'मदद': 'help', 'वसूलना': 'collect', 'देरी': 'late',
  'प्रति दिन': 'per day', 'रोज़ाना': 'per day', 'प्रति महीना': 'per month', 'हर महीने': 'per month', 'प्रति साल': 'per year', 'सालाना': 'per year', 'दिन': 'days', 'दिनों': 'days', 'महीने': 'months', 'महीना': 'months', 'साल': 'years', 'प्रतिशत': 'percent', 'लाख': 'lakh', 'हजार': 'thousand', 'हज़ार': 'thousand',
})
  .sort((a, b) => b[0].length - a[0].length)
  // Only from the start of a word. Telugu words may have an ending (నెల, నెలలో); Hindi words must match fully.
  .map(([word, english]) => [new RegExp(`(?<![\\p{L}\\p{M}])${word}${/[ऀ-ॿ]/.test(word) ? '(?![\\p{L}\\p{M}])' : '[\\p{L}\\p{M}]*'}`, 'gu'), ` ${english} `]);
function toEnglishWords(t) {
  // Hindi has one word for tomorrow and yesterday; the rest of the question tells which.
  t = t.replace(/[०-९౦-౯]/g, (d) => (d.codePointAt(0) & 0xf) - 6);
  t = t.replace(/(?<![\p{L}\p{M}])कल(?![\p{L}\p{M}])/gu, /मिल|दिय|दिए|चुकाया|प्राप्त/.test(t) ? ' yesterday ' : ' tomorrow ');
  for (const [word, english] of WORDS) t = t.replace(word, english);
  return t.replace(/\s+/g, ' ').trim();
}

// `loans` are the account's loans with their payments, as shown in the app.
export function answer(question, loans, today, lang = 'en') {
  const tr = (key, values) => translate(lang, key, values);
  const day = (d, options = { day: 'numeric', month: 'short', year: 'numeric' }) => new Date(d).toLocaleDateString(LOCALE[lang] ?? LOCALE.en, { ...options, timeZone: 'UTC' });
  const clock = (time) => new Date(`2000-01-01T${time}Z`).toLocaleTimeString(LOCALE[lang] ?? LOCALE.en, { hour: 'numeric', minute: '2-digit', timeZone: 'UTC' });
  // "1 loan" or "3 loans"
  const many = (n, one, more) => tr(`{n} ${n === 1 ? one : more}`, { n });
  const days = (n) => many(n, 'day', 'days');
  const loansText = (n) => many(n, 'loan', 'loans');
  const suggestions = SUGGESTIONS;
  const asked = question.toLowerCase().replace(/[’']/g, '').replace(/\s+/g, ' ').trim();
  const t = toEnglishWords(asked);
  const open = loans.filter((l) => l.status !== 'closed');
  const when = period(t, today, tr, day);
  // Adds the time to a sentence. In brackets it is correct in every language.
  const during = !when ? '' : lang in LOCALE && lang !== 'en' ? ` (${when.label})` : ` ${when.label}`;
  const inside = (d) => !when || (d >= when.from && d <= when.to);
  const dueText = (l) => {
    if (!l.dueDate) return tr('no return date');
    const n = Math.round((Date.parse(l.dueDate) - Date.parse(today)) / DAY);
    const d = day(l.dueDate);
    return n === 0 ? tr('return date {d} (today)', { d }) : n > 0 ? tr('return date {d} (in {days})', { d, days: days(n) }) : tr('return date {d} ({days} late)', { d, days: days(-n) });
  };
  const loanItem = (l) => ({ title: `${l.borrowerName}: ${inr(l.totalDue)}`, detail: dueText(l), href: `#/loan/${l.id}` });
  const list = (text, items) => ({ text: items.length > 20 ? `${text} ${tr('Here are the first 20.')}` : text, items: items.slice(0, 20) });
  const byDate = (a, b) => (a.dueDate < b.dueDate ? -1 : a.dueDate > b.dueDate ? 1 : 0);
  const split = (list_) => tr('{p} principal + {i} interest', { p: inr(sum(list_, (l) => l.principalDue)), i: inr(sum(list_, (l) => l.interestDue)) });

  const sumAsked = /\d\s*(%|percent)/.test(t) && calculator(t, today, tr);
  if (sumAsked) return sumAsked;
  if (!t || /^(hi|hello|hey|help|namaste|good (morning|afternoon|evening)|what can you do)\b/.test(t))
    return { text: tr('Ask me about your loans. For example: who has to pay this week, how much a person owes, who is late, payments received this month, or the interest on an amount. You can also use a person’s name.'), suggestions };
  if (/^(thanks|thank you|ok|okay)\b/.test(t)) return { text: tr('You are welcome.') };
  if (/\bhow (do|can|to)\b.*\b(add|make|create|record|enter|save|new)\b/.test(t))
    return { text: /payment|repay|paid|money back/.test(t)
      ? tr('Open the loan and tap “Add payment”. A payment clears the pending interest first, then the principal.')
      : tr('Tap “New loan” at the bottom, choose or add the person, then enter the amount, the interest and the dates.') };
  if (/\bhow\b.*\binterest\b.*\b(work|works|calculated|counted)\b/.test(t))
    return { text: tr('It is simple interest on the principal still remaining, with no interest on interest. Monthly and yearly rates use calendar months, and part months are counted by days. A payment clears interest first, then principal.') };
  if (!loans.length) return { text: tr('You have no loans yet. Tap “New loan” to add the first one, then ask me again.') };

  const notPaid = /\b(not|hasnt|havent|didnt|never|yet to) (yet )?(paid|pay|given|returned)\b/.test(t);
  const askLate = /\b(late|overdue|missed|defaulters?|past due)\b/.test(t) || notPaid;
  const askReceived = !notPaid && /\b(received|receive|collected|got|paid|repaid|returned|payments? history|history|last payment|payments)\b/.test(t) && !/\b(due|upcoming|has to|have to|should)\b/.test(t);
  const askGiven = /\b(given|gave|give|lent|lend|disbursed|new loans?|started)\b/.test(t) && !notPaid;
  const money = (p) => p.kind !== 'discount';
  const paymentsOf = (list_) => list_.flatMap((l) => l.payments.filter((p) => money(p) && inside(p.date)).map((p) => ({ ...p, l }))).sort((a, b) => (a.date < b.date ? 1 : -1));
  const paymentsText = (n) => many(n, 'payment', 'payments');

  const people = findPeople(asked, loans);
  if (people.length) {
    const theirs = people.flat();
    const name = people.length === 1 ? theirs[0].borrowerName : tr('{n} people with that name', { n: people.length });
    if (askReceived) {
      const paid = paymentsOf(theirs);
      if (!paid.length) return { text: `${tr('No payments from {name}', { name })}${during}.`, items: theirs.filter((l) => l.status !== 'closed').map(loanItem) };
      return list(`${tr('{name} paid {x} in {payments}', { name, x: inr(sum(paid, (p) => p.amount)), payments: paymentsText(paid.length) })}${during}. ${tr('The last one was {x} on {d}.', { x: inr(paid[0].amount), d: day(paid[0].date) })}`,
        paid.map((p) => ({ title: `${people.length > 1 ? `${p.l.borrowerName}: ` : ''}${inr(p.amount)}`, detail: day(p.date), href: `#/loan/${p.l.id}` })));
    }
    const left = theirs.filter((l) => l.status !== 'closed');
    if (!left.length) return { text: tr('{name}: nothing is left to pay. All loans are closed.', { name }), items: theirs.slice(0, 20).map((l) => ({ title: `${l.borrowerName}: ${inr(l.principal)}`, detail: tr('closed on {d}', { d: day(l.closedOn) }), href: `#/loan/${l.id}` })) };
    return list(tr('{name}: {x} left to pay today ({split}) on {loans}.', { name, x: inr(sum(left, (l) => l.totalDue)), split: split(left), loans: loansText(left.length) }),
      left.map((l) => ({ ...loanItem(l), detail: `${tr('Given {x} on {d}, {days} ago', { x: inr(l.principal), d: day(l.startDate) + (l.startTime ? `, ${clock(l.startTime)}` : ''), days: days(l.days) })}; ${dueText(l)}` })));
  }

  if (askLate && !when) {
    const late = open.filter((l) => l.status === 'overdue').sort(byDate);
    if (!late.length) return { text: tr('Nobody is late. No open loan is past its return date.') };
    return list(tr('{loans} past the return date, {x} in total.', { loans: loansText(late.length), x: inr(sum(late, (l) => l.totalDue)) }), late.map(loanItem));
  }
  if (/\b(most|highest|biggest|largest|top)\b/.test(t)) {
    const top = [...Map.groupBy(open, (l) => l.borrowerId).values()].map((ls) => ({ name: ls[0].borrowerName, id: ls[0].borrowerId, total: sum(ls, (l) => l.totalDue), n: ls.length })).sort((a, b) => b.total - a.total);
    if (!top.length) return { text: tr('Nobody owes you anything. All loans are closed.') };
    return { text: tr('{name} owes the most: {x}.', { name: top[0].name, x: inr(top[0].total) }), items: top.slice(0, 5).map((p) => ({ title: `${p.name}: ${inr(p.total)}`, detail: loansText(p.n), href: `#/person/${p.id}` })) };
  }
  if (/\b(no|without)\b.*\b(due|return|repayment)? ?dates?\b/.test(t)) {
    const none = open.filter((l) => !l.dueDate);
    return none.length ? list(tr('{loans} without a return date.', { loans: loansText(none.length) }), none.map(loanItem)) : { text: tr('Every open loan has a return date.') };
  }
  if (askReceived) {
    const paid = paymentsOf(loans);
    if (!paid.length) return { text: `${tr('No payments received')}${during}.` };
    return list(`${tr('You received {x} in {payments}', { x: inr(sum(paid, (p) => p.amount)), payments: paymentsText(paid.length) })}${during}: ${tr('{p} interest, {q} principal', { p: inr(sum(paid, (p) => p.toInterest)), q: inr(sum(paid, (p) => p.toPrincipal)) })}.`,
      paid.map((p) => ({ title: `${p.l.borrowerName}: ${inr(p.amount)}`, detail: day(p.date), href: `#/loan/${p.l.id}` })));
  }
  if (askGiven) {
    const given = loans.filter((l) => inside(l.startDate));
    if (!given.length) return { text: `${tr('No loans given')}${during}.` };
    return list(`${tr('You gave {x} in {loans}', { x: inr(sum(given, (l) => l.principal)), loans: loansText(given.length) })}${during}.`,
      given.map((l) => ({ title: `${l.borrowerName}: ${inr(l.principal)}`, detail: tr('given on {d}', { d: day(l.startDate) }), href: `#/loan/${l.id}` })));
  }
  if (/\b(interest|profit|earned|earnings|income)\b/.test(t) && !when)
    return { text: tr('Interest earned (already received): {x}. Interest still pending today: {y}.', { x: inr(sum(loans, (l) => l.interestReceived)), y: inr(sum(open, (l) => l.interestDue)) }) };
  if (when || /\b(due|dues|dates?|repay|repayments?|upcoming|when|pay|return|remind|reminders?)\b/.test(t)) {
    const dated = open.filter((l) => l.dueDate && inside(l.dueDate)).sort(byDate);
    if (!dated.length) return { text: when ? `${tr('No loan has its return date')}${during}.` : tr('No open loan has a return date.') };
    return list(`${tr('{loans} to be returned', { loans: loansText(dated.length) })}${during}. ${tr('{x} is due as of today.', { x: inr(sum(dated, (l) => l.totalDue)) })}`, dated.map(loanItem));
  }
  if (/\b(closed|finished|completed)\b/.test(t)) return { text: tr('{a} closed and {b} open.', { a: loans.length - open.length, b: open.length }) };
  if (/\b(total|totals|summary|collect|left|remaining|balance|pending|outstanding|owes?|how many|open|active|loans)\b/.test(t))
    return { text: tr('{x} is left to collect today ({split}) on {loans}. {n} past the return date.', { x: inr(sum(open, (l) => l.totalDue)), split: split(open), loans: loansText(open.length), n: open.filter((l) => l.status === 'overdue').length }) };
  return { text: tr('Sorry, I did not understand that. I can only answer questions about your loans. Try one of these, or use a person’s name as you saved it.'), suggestions };
}
