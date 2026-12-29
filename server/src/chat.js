// The loan assistant. It understands common questions and answers only from the account's own records.
// Nothing is sent to any outside service.
import { computeLoan } from './interest.js';

const DAY = 86400000;
const iso = (ms) => new Date(ms).toISOString().slice(0, 10);
const plus = (date, n) => iso(Date.parse(date) + n * DAY);
const inr = (n) => '₹' + n.toLocaleString('en-IN', { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 });
const day = (d) => new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const sum = (list, f) => Math.round(list.reduce((s, x) => s + f(x) * 100, 0)) / 100;
const many = (n, one) => `${n} ${n === 1 ? one : /person$/.test(one) ? one.replace(/person$/, 'people') : `${one}s`}`;
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const PER = { daily: 'day', monthly: 'month', yearly: 'year' };

export const SUGGESTIONS = ['Who has to pay this week?', 'Who is late?', 'How much is left to collect?', 'Payments received this month', 'Who owes the most?', 'Interest on 50000 at 2% for 3 months'];

const validDate = (y, m, d) => {
  const ms = Date.UTC(y, m - 1, d);
  return new Date(ms).getUTCDate() === d && new Date(ms).getUTCMonth() === m - 1 ? iso(ms) : null;
};

// Finds the time the question is about: { from, to, label }.
function period(t, today) {
  const [y, m] = today.split('-').map(Number);
  const monthOf = (year, month) => ({ from: iso(Date.UTC(year, month - 1, 1)), to: iso(Date.UTC(year, month, 0)) });
  const monday = plus(today, -((new Date(today).getUTCDay() + 6) % 7));
  const one = (d, label) => ({ from: d, to: d, label });
  let x;
  if ((x = /\b(\d{4})-(\d\d)-(\d\d)\b/.exec(t)) && (x = validDate(+x[1], +x[2], +x[3]))) return one(x, `on ${day(x)}`);
  if ((x = /\b(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})\b/.exec(t)) && (x = validDate(+x[3], +x[2], +x[1]))) return one(x, `on ${day(x)}`);
  const month = `(${MONTHS.join('|')})[a-z]*`;
  x = new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?(?: of)? ${month}(?: (\\d{4}))?\\b`).exec(t);
  if (x && (x = validDate(+(x[3] ?? y), MONTHS.indexOf(x[2]) + 1, +x[1]))) return one(x, `on ${day(x)}`);
  if (/\btoday\b/.test(t)) return one(today, 'today');
  if (/\btomorrow\b/.test(t)) return one(plus(today, 1), 'tomorrow');
  if (/\byesterday\b/.test(t)) return one(plus(today, -1), 'yesterday');
  if ((x = /\b(next|last|past) (\d{1,3}) days?\b/.exec(t)))
    return x[1] === 'next' ? { from: today, to: plus(today, +x[2]), label: `in the next ${x[2]} days` } : { from: plus(today, -x[2]), to: today, label: `in the last ${x[2]} days` };
  if (/\bthis week\b/.test(t)) return { from: monday, to: plus(monday, 6), label: 'this week' };
  if (/\bnext week\b/.test(t)) return { from: plus(monday, 7), to: plus(monday, 13), label: 'next week' };
  if (/\blast week\b/.test(t)) return { from: plus(monday, -7), to: plus(monday, -1), label: 'last week' };
  if (/\bthis month\b/.test(t)) return { ...monthOf(y, m), label: 'this month' };
  if (/\bnext month\b/.test(t)) return { ...monthOf(y, m + 1), label: 'next month' };
  if (/\blast month\b/.test(t)) return { ...monthOf(y, m - 1), label: 'last month' };
  if (/\bthis year\b/.test(t)) return { from: `${y}-01-01`, to: `${y}-12-31`, label: 'this year' };
  if (/\blast year\b/.test(t)) return { from: `${y - 1}-01-01`, to: `${y - 1}-12-31`, label: 'last year' };
  x = new RegExp(`\\b(?:in|for|of|during) ${month}(?: (\\d{4}))?\\b`).exec(t);
  if (x) {
    const n = MONTHS.indexOf(x[1]);
    return { ...monthOf(+(x[2] ?? y), n + 1), label: `in ${new Date(Date.UTC(2000, n, 1)).toLocaleDateString('en-IN', { month: 'long', timeZone: 'UTC' })} ${x[2] ?? y}` };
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
  return people.filter(([l]) => words(l.borrowerName).some((w) => w.length > 2 && !COMMON.has(w) && asked.some((a) => a === w || a === `${w}s`)));
}

function calculator(t, today) {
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
  return { text: `${inr(principal)} at ${rate[1]}% per ${PER[type]} for ${many(n, time[2])}: the interest is ${inr(c.interestTotal / 100)}, so ${inr(c.totalDue / 100)} in total.` };
}

const HELP = {
  text: 'Ask me about your loans. For example: who has to pay this week, how much a person owes, who is late, payments received this month, or the interest on an amount. You can also use a person’s name: “How much does Ravi owe?”',
  suggestions: SUGGESTIONS,
};

// `loans` are the account's loans with their payments, as shown in the app.
export function answer(question, loans, today) {
  const t = question.toLowerCase().replace(/[’']/g, '').replace(/\s+/g, ' ').trim();
  const open = loans.filter((l) => l.status !== 'closed');
  const when = period(t, today);
  const inside = (d) => !when || (d >= when.from && d <= when.to);
  const dueText = (l) => {
    if (!l.dueDate) return 'no return date';
    const n = Math.round((Date.parse(l.dueDate) - Date.parse(today)) / DAY);
    return `return date ${day(l.dueDate)} (${n === 0 ? 'today' : n > 0 ? `in ${many(n, 'day')}` : `${many(-n, 'day')} late`})`;
  };
  const loanItem = (l) => ({ title: `${l.borrowerName}: ${inr(l.totalDue)}`, detail: dueText(l), href: `#/loan/${l.id}` });
  const list = (text, items) => ({ text: items.length > 20 ? `${text} Here are the first 20.` : text, items: items.slice(0, 20) });
  const byDate = (a, b) => (a.dueDate < b.dueDate ? -1 : a.dueDate > b.dueDate ? 1 : 0);

  const sumAsked = /\d\s*(%|percent)/.test(t) && calculator(t, today);
  if (sumAsked) return sumAsked;
  if (!t || /^(hi|hello|hey|help|namaste|good (morning|afternoon|evening)|what can you do)\b/.test(t)) return HELP;
  if (/^(thanks|thank you|ok|okay)\b/.test(t)) return { text: 'You are welcome.' };
  if (/\bhow (do|can|to)\b.*\b(add|make|create|record|enter|save|new)\b/.test(t))
    return /payment|repay|paid|money back/.test(t)
      ? { text: 'Open the loan and tap “Add payment”. A payment clears the pending interest first, then the principal.' }
      : { text: 'Tap “New loan” at the bottom, choose or add the person, then enter the amount, the interest and the dates.' };
  if (/\bhow\b.*\binterest\b.*\b(work|works|calculated|counted)\b/.test(t))
    return { text: 'It is simple interest on the principal still remaining, with no interest on interest. Monthly and yearly rates use calendar months, and part months are counted by days. A payment clears interest first, then principal.' };
  if (!loans.length) return { text: 'You have no loans yet. Tap “New loan” to add the first one, then ask me again.' };

  const notPaid = /\b(not|hasnt|havent|didnt|never|yet to) (yet )?(paid|pay|given|returned)\b/.test(t);
  const askLate = /\b(late|overdue|missed|defaulters?|past due)\b/.test(t) || notPaid;
  const askReceived = !notPaid && /\b(received|receive|collected|got|paid|repaid|returned|payments? history|history|last payment|payments)\b/.test(t) && !/\b(due|upcoming|has to|have to|should)\b/.test(t);
  const askGiven = /\b(given|gave|give|lent|lend|disbursed|new loans?|started)\b/.test(t) && !notPaid;
  const money = (p) => p.kind !== 'discount';

  const people = findPeople(t, loans);
  if (people.length) {
    const theirs = people.flat();
    const name = people.length === 1 ? theirs[0].borrowerName : `${many(people.length, 'person')} with that name`;
    if (askReceived) {
      const paid = theirs.flatMap((l) => l.payments.filter((p) => money(p) && inside(p.date)).map((p) => ({ ...p, l }))).sort((a, b) => (a.date < b.date ? 1 : -1));
      if (!paid.length) return { text: `No payments from ${name}${when ? ` ${when.label}` : ' yet'}.`, items: theirs.filter((l) => l.status !== 'closed').map(loanItem) };
      return list(`${name} paid ${inr(sum(paid, (p) => p.amount))}${when ? ` ${when.label}` : ''} in ${many(paid.length, 'payment')}. The last one was ${inr(paid[0].amount)} on ${day(paid[0].date)}.`,
        paid.map((p) => ({ title: `${people.length > 1 ? `${p.l.borrowerName}: ` : ''}${inr(p.amount)}`, detail: day(p.date), href: `#/loan/${p.l.id}` })));
    }
    const left = theirs.filter((l) => l.status !== 'closed');
    if (!left.length) return { text: `${name}: nothing is left to pay. ${theirs.length === 1 ? 'The loan is' : `All ${theirs.length} loans are`} closed.`, items: theirs.slice(0, 20).map((l) => ({ title: `${l.borrowerName}: ${inr(l.principal)}`, detail: `closed on ${day(l.closedOn)}`, href: `#/loan/${l.id}` })) };
    return list(`${name}: ${inr(sum(left, (l) => l.totalDue))} left to pay today (${inr(sum(left, (l) => l.principalDue))} principal + ${inr(sum(left, (l) => l.interestDue))} interest) on ${many(left.length, 'loan')}.`,
      left.map((l) => ({ ...loanItem(l), detail: `Given ${inr(l.principal)} on ${day(l.startDate)}, ${many(l.days, 'day')} ago; ${dueText(l)}` })));
  }

  if (askLate && !when) {
    const late = open.filter((l) => l.status === 'overdue').sort(byDate);
    if (!late.length) return { text: 'Nobody is late. No open loan is past its return date.' };
    return list(`${many(late.length, 'loan')} past the return date, ${inr(sum(late, (l) => l.totalDue))} in total.`, late.map(loanItem));
  }
  if (/\b(most|highest|biggest|largest|top)\b/.test(t)) {
    const top = [...Map.groupBy(open, (l) => l.borrowerId).values()].map((ls) => ({ name: ls[0].borrowerName, id: ls[0].borrowerId, total: sum(ls, (l) => l.totalDue), n: ls.length })).sort((a, b) => b.total - a.total);
    if (!top.length) return { text: 'Nobody owes you anything. All loans are closed.' };
    return { text: `${top[0].name} owes the most: ${inr(top[0].total)}.`, items: top.slice(0, 5).map((p) => ({ title: `${p.name}: ${inr(p.total)}`, detail: many(p.n, 'open loan'), href: `#/person/${p.id}` })) };
  }
  if (/\b(no|without)\b.*\b(due|return|repayment)? ?dates?\b/.test(t)) {
    const none = open.filter((l) => !l.dueDate);
    return none.length ? list(`${many(none.length, 'open loan')} without a return date.`, none.map(loanItem)) : { text: 'Every open loan has a return date.' };
  }
  if (askReceived) {
    const paid = loans.flatMap((l) => l.payments.filter((p) => money(p) && inside(p.date)).map((p) => ({ ...p, l }))).sort((a, b) => (a.date < b.date ? 1 : -1));
    if (!paid.length) return { text: `No payments received${when ? ` ${when.label}` : ' yet'}.` };
    return list(`You received ${inr(sum(paid, (p) => p.amount))}${when ? ` ${when.label}` : ' so far'} in ${many(paid.length, 'payment')}: ${inr(sum(paid, (p) => p.toInterest))} interest and ${inr(sum(paid, (p) => p.toPrincipal))} principal.`,
      paid.map((p) => ({ title: `${p.l.borrowerName}: ${inr(p.amount)}`, detail: day(p.date), href: `#/loan/${p.l.id}` })));
  }
  if (askGiven) {
    const given = loans.filter((l) => inside(l.startDate));
    if (!given.length) return { text: `No loans given ${when.label}.` };
    return list(`You gave ${inr(sum(given, (l) => l.principal))}${when ? ` ${when.label}` : ' so far'} in ${many(given.length, 'loan')}.`,
      given.map((l) => ({ title: `${l.borrowerName}: ${inr(l.principal)}`, detail: `given on ${day(l.startDate)}`, href: `#/loan/${l.id}` })));
  }
  if (/\b(interest|profit|earned|earnings|income)\b/.test(t) && !when)
    return { text: `Interest earned (already received): ${inr(sum(loans, (l) => l.interestReceived))}. Interest still pending today: ${inr(sum(open, (l) => l.interestDue))}.` };
  if (when || /\b(due|dues|dates?|repay|repayments?|upcoming|when|pay|return|remind|reminders?)\b/.test(t)) {
    const dated = open.filter((l) => l.dueDate && inside(l.dueDate)).sort(byDate);
    if (!dated.length) return { text: when ? `No loan has its return date ${when.label}.` : 'No open loan has a return date.' };
    return list(`${many(dated.length, 'open loan')} ${when ? `with the return date ${when.label}` : 'with a return date, earliest first'}. ${inr(sum(dated, (l) => l.totalDue))} is due on ${dated.length === 1 ? 'it' : 'them'} as of today.`, dated.map(loanItem));
  }
  if (/\bclosed|finished|completed\b/.test(t)) return { text: `${many(loans.length - open.length, 'loan')} closed and ${open.length} open.` };
  if (/\b(total|totals|summary|collect|left|remaining|balance|pending|outstanding|owes?|how many|open|active|loans)\b/.test(t))
    return { text: `${inr(sum(open, (l) => l.totalDue))} is left to collect today: ${inr(sum(open, (l) => l.principalDue))} principal + ${inr(sum(open, (l) => l.interestDue))} interest, on ${many(open.length, 'open loan')}. ${open.filter((l) => l.status === 'overdue').length} past the return date.` };
  return { text: 'Sorry, I did not understand that. I can only answer questions about your loans. Try one of these, or use a person’s name as you saved it.', suggestions: SUGGESTIONS };
}
