// Pure interest maths. All money is integer paise; dates are 'YYYY-MM-DD' strings.
const DAY = 86400000;
const toUtc = (iso) => Date.parse(iso + 'T00:00:00Z');

export const daysBetween = (from, to) => Math.round((toUtc(to) - toUtc(from)) / DAY);

function addMonths(iso, n) {
  const [y, m, d] = iso.split('-').map(Number);
  const lastDay = new Date(Date.UTC(y, m + n, 0)).getUTCDate();
  return Date.UTC(y, m - 1 + n, Math.min(d, lastDay));
}

// Months since `start`: whole calendar months plus the used share of the current one.
// 1 Jan -> 1 Feb is exactly 1, so a 2% monthly loan earns exactly 2%.
export function monthsBetween(start, date) {
  const [y1, m1] = start.split('-').map(Number);
  const [y2, m2] = date.split('-').map(Number);
  const target = toUtc(date);
  let whole = (y2 - y1) * 12 + (m2 - m1);
  if (addMonths(start, whole) > target) whole--;
  const from = addMonths(start, whole);
  return whole + (target - from) / (addMonths(start, whole + 1) - from);
}

const PERIODS = {
  daily: daysBetween,
  monthly: monthsBetween,
  yearly: (a, b) => monthsBetween(a, b) / 12,
};

/**
 * Replays a loan's payments up to `asOf`.
 * Simple interest runs on the principal still outstanding.
 * kind 'payment'   - clears pending interest first, then principal
 * kind 'principal' - goes only to principal
 * kind 'discount'  - like 'payment', but it is waived, not cash received
 */
export function computeLoan(loan, payments, asOf) {
  const periods = PERIODS[loan.rate_type];
  const at = (date) => (periods ? periods(loan.start_date, date) : 0);
  let principal = loan.principal;
  let accrued = periods ? 0 : loan.fixed_interest;
  let interestCleared = 0;
  let last = 0;
  let closedOn = null;
  const t = { interestReceived: 0, principalReceived: 0, discount: 0 };

  const accrueTo = (date) => {
    if (!periods) return;
    const now = at(date);
    accrued += (principal * loan.rate * (now - last)) / 100;
    last = now;
  };
  const interestDue = () => Math.round(accrued) - interestCleared;

  const rows = payments
    .filter((p) => p.date <= asOf)
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.id - b.id))
    .map((p) => {
      accrueTo(p.date);
      const toInterest = p.kind === 'principal' ? 0 : Math.min(p.amount, interestDue());
      const toPrincipal = Math.min(p.amount - toInterest, principal);
      interestCleared += toInterest;
      principal -= toPrincipal;
      if (p.kind === 'discount') t.discount += toInterest + toPrincipal;
      else {
        t.interestReceived += toInterest;
        t.principalReceived += toPrincipal;
      }
      const remaining = principal + interestDue();
      if (remaining === 0) closedOn ??= p.date;
      return { ...p, toInterest, toPrincipal, excess: p.amount - toInterest - toPrincipal, remaining };
    });

  if (!closedOn) accrueTo(asOf);
  const endDate = closedOn ?? asOf;
  return {
    ...t,
    rows,
    closedOn,
    endDate,
    days: Math.max(0, daysBetween(loan.start_date, endDate)),
    interestTotal: Math.round(accrued),
    interestDue: interestDue(),
    principalDue: principal,
    totalReceived: t.interestReceived + t.principalReceived,
    totalDue: principal + interestDue(),
  };
}
