import test from 'node:test';
import assert from 'node:assert/strict';
import { computeLoan, monthsBetween, daysBetween } from '../src/interest.js';

const loan = (o) => ({ principal: 100000_00, rate_type: 'monthly', rate: 2, fixed_interest: 0, start_date: '2026-01-01', ...o });
const pay = (id, date, rupees, kind = 'payment') => ({ id, date, amount: rupees * 100, kind });

test('calendar months, including month ends and leap years', () => {
  assert.equal(monthsBetween('2026-01-01', '2026-02-01'), 1);
  assert.equal(monthsBetween('2026-01-31', '2026-02-28'), 1);
  assert.equal(monthsBetween('2026-01-31', '2026-03-31'), 2);
  assert.equal(monthsBetween('2024-02-29', '2025-02-28'), 12);
  assert.equal(monthsBetween('2026-04-01', '2026-04-16'), 0.5);
  assert.equal(daysBetween('2026-01-01', '2026-12-31'), 364);
  let prev = -1;
  for (let d = Date.UTC(2026, 0, 31); d < Date.UTC(2028, 5, 1); d += 86400000) {
    const m = monthsBetween('2026-01-31', new Date(d).toISOString().slice(0, 10));
    assert.ok(m > prev);
    prev = m;
  }
});

test('each rate type', () => {
  assert.equal(computeLoan(loan(), [], '2026-04-01').interestDue, 6000_00);
  assert.equal(computeLoan(loan({ rate_type: 'yearly', rate: 12 }), [], '2027-01-01').interestDue, 12000_00);
  assert.equal(computeLoan(loan({ rate_type: 'daily', rate: 0.1 }), [], '2026-01-11').interestDue, 1000_00);
  assert.equal(computeLoan(loan({ rate_type: 'fixed', fixed_interest: 5000_00 }), [], '2026-01-01').totalDue, 105000_00);
});

test('interest is cleared first, then interest runs on the lower principal', () => {
  const c = computeLoan(loan(), [pay(1, '2026-02-01', 52000)], '2026-03-01');
  assert.equal(c.interestReceived, 2000_00);
  assert.equal(c.principalReceived, 50000_00);
  assert.equal(c.interestDue, 1000_00);
  assert.equal(c.totalDue, 51000_00);
});

test('principal-only payment leaves interest pending', () => {
  const c = computeLoan(loan(), [pay(1, '2026-02-01', 50000, 'principal')], '2026-02-01');
  assert.equal(c.interestDue, 2000_00);
  assert.equal(c.principalDue, 50000_00);
});

test('closing stops the day count; a discount is not counted as received', () => {
  const c = computeLoan(loan(), [pay(1, '2026-02-01', 101000), pay(2, '2026-02-01', 1000, 'discount')], '2026-12-01');
  assert.equal(c.closedOn, '2026-02-01');
  assert.equal(c.days, 31);
  assert.equal(c.totalDue, 0);
  assert.equal(c.totalReceived, 101000_00);
  assert.equal(c.discount, 1000_00);
  assert.equal(c.interestTotal, 2000_00);
});

test('later payments are ignored when looking at an earlier day', () => {
  assert.equal(computeLoan(loan(), [pay(1, '2026-03-01', 1000)], '2026-02-01').totalDue, 102000_00);
});
