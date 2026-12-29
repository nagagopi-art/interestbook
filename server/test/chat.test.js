import test from 'node:test';
import assert from 'node:assert/strict';
import { answer } from '../src/chat.js';

const today = '2026-12-29'; // a Tuesday
const loan = (id, borrowerId, borrowerName, o) => ({ id, borrowerId, borrowerName, status: 'active', principal: 1000, startDate: '2026-11-29', dueDate: null, days: 30, interestReceived: 0, interestDue: 20, principalDue: 1000, totalDue: 1020, closedOn: null, payments: [], ...o });
const pay = (date, amount, o) => ({ date, amount, kind: 'payment', toInterest: 0, toPrincipal: amount, ...o });
const loans = [
  loan(1, 1, 'Ravi Kumar', { dueDate: '2026-12-31', payments: [pay('2026-12-05', 300, { toInterest: 100, toPrincipal: 200 }), pay('2026-11-30', 50), pay('2026-12-06', 999, { kind: 'discount' })] }),
  loan(2, 2, 'Sita', { dueDate: '2026-12-20', status: 'overdue', principal: 5000, principalDue: 5000, interestDue: 0.5, totalDue: 5000.5, startDate: '2026-12-01' }),
  loan(3, 3, 'Ravi', { dueDate: '2027-01-15' }),
  loan(4, 4, 'May', {}),
  loan(5, 5, 'Old Client', { status: 'closed', totalDue: 0, principalDue: 0, interestDue: 0, interestReceived: 70, closedOn: '2026-12-10' }),
];
const ask = (q) => answer(q, loans, today);
const ids = (q) => (ask(q).items ?? []).map((i) => i.href.split('/').at(-1)).join();

test('return dates', () => {
  assert.equal(ids('Who has to pay this week?'), '1');
  assert.equal(ids('repayments due tomorrow'), '');
  assert.equal(ids('payments due on 31 dec'), '1');
  assert.equal(ids('due on 15/01/2027?'), '3');
  assert.equal(ids('who should pay next month'), '3', 'goes over the year end');
  assert.equal(ids('due in the next 20 days'), '1,3');
  assert.equal(ids('show all due dates'), '2,1,3', 'earliest first');
  assert.equal(ids('loans without a return date'), '4');
  assert.match(ask('due today').text, /No loan has its return date today/);
  assert.match(ask('due this week').items[0].detail, /31 Dec 2026 \(in 2 days\)/);
});
test('late', () => {
  for (const q of ['Who is late?', 'overdue loans', "who hasn't paid", 'who has not paid yet']) assert.equal(ids(q), '2', q);
  assert.match(ask('late').items[0].detail, /9 days late/);
});
test('people', () => {
  assert.equal(ids('How much does Ravi Kumar owe?'), '1');
  assert.equal(ids('how much does sita owe'), '2');
  assert.match(ask("What is Sita's balance").text, /₹5,000\.50 left to pay/);
  assert.equal(ids('when will ravi pay'), '3', 'the full name wins');
  assert.equal(ids('kumar due date'), '1');
  assert.match(ask('did ravi kumar pay? show payments received').text, /paid ₹350 in 2 payments\. The last one was ₹300 on 5 Dec 2026/, 'a discount is not a payment');
  assert.match(ask('has Sita paid').text, /No payments from Sita/);
  assert.match(ask('client balance').text, /nothing is left to pay/);
  assert.equal(ids('payments received in may'), '', 'May the month, not the person');
});
test('totals', () => {
  assert.match(ask('How much is left to collect?').text, /₹8,060\.50 is left.*₹8,000 principal \+ ₹60\.50 interest\) on 4 loans\. 1 past/);
  assert.match(ask('Payments received this month').text, /₹300 in 1 payment this month: ₹100 interest, ₹200 principal/);
  assert.match(ask('how much collected last month').text, /₹50 in 1 payment last month/);
  assert.match(ask('how much money given this month').text, /₹5,000 in 1 loan this month/);
  assert.match(ask('Who owes the most?').text, /^Sita owes the most: ₹5,000\.50/);
  assert.match(ask('interest earned').text, /received\): ₹70\. .*₹60\.50/);
});
test('calculator', () => {
  for (const [q, a] of [['Interest on 50000 at 2% for 3 months', '₹3,000, so ₹53,000'], ['2% per month on ₹1,00,000 for 1 year', '₹24,000, so'], ['interest for 1 lakh at 12 percent per year for 6 months', '₹6,000, so'],
    ['10k at 0.1% per day for 10 days', '₹100, so'], ['rs 5000 3% 1 month', '₹150, so']]) assert.ok(ask(q).text.includes(a), `${q}: ${ask(q).text}`);
});
test('anything else', () => {
  for (const q of ['', 'hello', 'xyz weather', '<b>x</b>', '%%%', 'due on 31/02/2027', '9'.repeat(400), 'interest at 5%']) assert.equal(typeof ask(q).text, 'string', q);
  assert.ok(ask('what is the weather').suggestions.length);
  assert.match(answer('who is late', [], today).text, /no loans yet/);
  assert.match(answer('Interest on 1000 at 1% for 1 month', [], today).text, /₹10,/);
});

test('Telugu and Hindi', () => {
  const names = [...loans, loan(6, 6, 'రవి', { startTime: '15:30' }), loan(7, 7, 'कल्पना', {})];
  const say = (q, lang) => answer(q, names, today, lang);
  const hrefs = (r) => (r.items ?? []).map((i) => i.href.split('/').at(-1)).join();
  for (const [lang, questions] of Object.entries({
    te: { 'ఈ వారం ఎవరు చెల్లించాలి?': '1', 'ఎవరు ఆలస్యం చేశారు?': '2', 'ఎవరు ఇంకా చెల్లించలేదు?': '2', 'ఈ నెల వచ్చిన చెల్లింపులు': '1', 'వచ్చే నెలలో ఎవరు కట్టాలి': '3', 'రవికి ఎంత బాకీ ఉంది?': '6', 'Sita బాకీ ఎంత': '2' },
    hi: { 'इस हफ्ते किसे देना है?': '1', 'किसकी देर हुई है?': '2', 'किसने नहीं दिया?': '2', 'इस महीने मिले भुगतान': '1', 'अगले महीने किसे देना है': '3', 'कल्पना का कितना बाकी है?': '7', 'कल किसे देना है': '' },
  }))
    for (const [q, expected] of Object.entries(questions)) {
      const r = say(q, lang);
      assert.equal(hrefs(r), expected, `${q}: ${r.text}`);
      assert.match(r.text, lang === 'te' ? /[ఀ-౿]/ : /[ऀ-ॿ]/, 'answers in the chosen language');
    }
  assert.match(say('రవి', 'te').items[0].detail, /3:30/, 'shows the time of the loan');
  assert.match(say('ఇంకా ఎంత వసూలు కావాలి?', 'te').text, /₹10,100\.50/);
  assert.match(say('कितना वसूलना बाकी है?', 'hi').text, /₹10,100\.50/);
  assert.equal(hrefs(say('ఎవరి బాకీ అందరికంటే ఎక్కువ?', 'te')).split(',')[0], '2');
  assert.equal(hrefs(say('सबसे ज्यादा बाकी किसका है?', 'hi')).split(',')[0], '2');
  assert.match(say('50000కు 2% వడ్డీ, 3 నెలలకు ఎంత?', 'te').text, /₹3,000.*₹53,000/);
  assert.match(say('५०००० पर 2% ब्याज, 3 महीने का कितना?', 'hi').text, /₹3,000.*₹53,000/);
  assert.match(say('1 లక్ష సంవత్సరానికి 12 శాతం, 6 నెలలు', 'te').text, /₹6,000/);
  assert.match(say('who is late', 'hi').text, /[ऀ-ॿ]/, 'an English question also gets an answer in Hindi');
  assert.match(say('who is late', 'xx').text, /past the return date/);
});
