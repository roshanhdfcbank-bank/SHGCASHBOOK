import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import place from '../public/scan-place.js';
import { april, fig, month, person, reading } from './fixtures.mjs';

/** Loads the cash book's own calculations out of index.html, so placing is tested against the real app. */
function book() {
  const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  const from = html.indexOf('// 3. BILINGUAL DICTIONARY');
  const to = html.indexOf('// 6. MODALS, BANNER');
  const ctx = vm.createContext({ document: { querySelector: () => null } });
  vm.runInContext(html.slice(from, to) + `
    ;globalThis.app = {
      get s() { return s; }, set s(v) { s = v; },
      createDefaultState, normalizeState, analyzeMonth, createEmptyMonth, asTranslit, linkMonths, linkedTo
    };`, ctx);
  const app = ctx.app;
  app.s = app.createDefaultState('');
  return {
    app,
    scan: r => place.place(app.s, r, { emptyMonth: app.createEmptyMonth, analyze: app.analyzeMonth, assameseName: app.asTranslit, linked: app.linkedTo, link: app.linkMonths })
  };
}
const statuses = out => out.rows.map(r => r.status);
const repay = (date, principal, interest = 0) => ({ date, member: 'Rekha Das', principal, interest, unsure: '' });
const one = over => reading({ members: [person('Rekha Das')], months: [month('2026-04', over)] });

test('every kind of record goes to its place and the month tallies', () => {
  const { app, scan } = book();
  const out = scan(april());
  const { s } = app;
  const M = s.months['2026-04'];
  assert.equal(s.shg, 'Jonaki SHG');
  assert.deepEqual(Array.from(s.mem, m => m.n).filter(Boolean), ['Rekha Das', 'Mina Bora']);
  assert.equal(s.mem.length, 10); // fills the first of the ten blank rows
  assert.equal(s.mem[1].as, 'মীনা বৰা');
  assert.deepEqual(Object.keys(s.months), ['2026-04']); // the empty current month is gone
  assert.equal(M.memOpen[1], '2000.00');
  assert.deepEqual({ ...M.sv[0] }, { d: '2026-04-05', a: '150.00' });
  assert.deepEqual({ ...M.sv[1] }, { d: '2026-04-12', a: '150.00' });
  assert.deepEqual({ ...M.rp[1] }, { d: '2026-04-05', p: '500.00', i: '50.00' });
  assert.deepEqual({ ...M.fl[2] }, { d: '2026-04-12', a: '800.00' });
  assert.equal(M.L.cb[0].a, '200.00');
  assert.equal(M.L.bc[0].m, 'b');
  assert.ok(app.analyzeMonth('2026-04').isTallied);
  assert.ok(out.checks.length === 2 && out.checks.every(c => c.ok));
  assert.match(out.rows.find(r => r.status === 'missed').what, /Fine/);
  assert.match(out.rows.find(r => /12\/04\/26 ₹150/.test(r.what)).note, /faint/);
});

test('scanning the same page twice changes nothing, also after saving and loading', () => {
  const { app, scan } = book();
  scan(april());
  app.s = app.normalizeState(JSON.parse(JSON.stringify(app.s)));
  const before = JSON.stringify(app.s);
  const out = scan(april());
  assert.equal(JSON.stringify(app.s), before);
  assert.ok(!statuses(out).includes('placed') && !statuses(out).includes('conflict'));
});

test('a different value never overwrites a saved one unless the user asks', () => {
  const { app, scan } = book();
  scan(one({ repayments: [repay('2026-04-05', 500)] }));
  const row = scan(one({ repayments: [repay('2026-04-05', 900)] })).rows.find(r => r.status === 'conflict');
  assert.equal(app.s.months['2026-04'].rp[1].p, '500.00');
  row.use();
  assert.equal(app.s.months['2026-04'].rp[1].p, '900.00');
});

test('a second repayment in the month is added, and a rescan does not add it again', () => {
  const { app, scan } = book();
  scan(one({ repayments: [repay('2026-04-05', 500, 20)] }));
  scan(one({ repayments: [repay('2026-04-12', 300, 10)] }));
  scan(one({ repayments: [repay('2026-04-05', 500, 20)] }));
  assert.deepEqual({ ...app.s.months['2026-04'].rp[1] }, { d: '2026-04-12', p: '800.00', i: '30.00' });
});

test('a value corrected by hand survives a rescan', () => {
  const { app, scan } = book();
  scan(one({ repayments: [repay('2026-04-05', 500)] }));
  app.s.months['2026-04'].rp[1].p = '5000';
  scan(one({ repayments: [repay('2026-04-05', 500)] }));
  assert.equal(app.s.months['2026-04'].rp[1].p, '5000');
});

test('two equal expenses on one day are both kept', () => {
  const { app, scan } = book();
  const tea = { kind: 'sh', date: '2026-04-05', amount: 50, mode: 'cash', details: 'tea', unsure: '' };
  scan(one({ entries: [tea, tea] }));
  scan(one({ entries: [tea, tea] }));
  assert.equal(app.s.months['2026-04'].L.sh.length, 2);
});

test('the next month starts from the closing of the month before', () => {
  const { app, scan } = book();
  scan(april());
  scan(reading({ members: [person('Rekha Das')], months: [month('2026-05', { repayments: [repay('2026-05-03', 100)] })] }));
  const M = app.s.months['2026-05'];
  assert.equal(M.oc, '850.00');
  assert.equal(M.memOpen[1], '1500.00');
  assert.ok(app.analyzeMonth('2026-05').isTallied);
});

test('known members are matched by id or spelling, not added again', () => {
  const { app, scan } = book();
  scan(april());
  scan(reading({ members: [person('Smt. Rekha  das'), person('Mina Borah', { known_id: 2 })] }));
  assert.equal(app.s.mem.filter(m => m.n).length, 2);
});

test('missing dates and a sixth week are reported, not hidden', () => {
  const { app, scan } = book();
  const sv = d => ({ date: d, members: [], written_total: 10, unsure: '' });
  const out = scan(one({
    figures: [fig('closing_cash', 999)],
    savings: ['2026-04-01', '2026-04-08', '2026-04-15', '2026-04-22', '2026-04-29', '2026-04-30'].map(sv),
    repayments: [repay('', 5)]
  }));
  assert.equal(statuses(out).filter(x => x === 'missed').length, 1);
  assert.match(out.rows.find(r => /repaid/.test(r.what)).note, /No date/);
  assert.equal(out.checks[0].ok, false);
  assert.equal(app.analyzeMonth('2026-04').isTallied, false);
});

test('a correction in one month moves the opening balance of every month after it', () => {
  const { app, scan } = book();
  scan(april());
  const later = (ym, amount) => scan(reading({ months: [month(ym, { savings: [{ date: `${ym}-03`, members: [], written_total: amount, unsure: '' }] })] }));
  later('2026-05', 100);
  later('2026-06', 100);
  later('2026-08', 100); // July is missing, so August keeps its own opening balance
  const m = app.s.months;
  assert.deepEqual([m['2026-05'].oc, m['2026-06'].oc, m['2026-08'].oc], ['850.00', '950.00', '1050.00']);
  m['2026-04'].oc = '2000.00';
  m['2026-05'].ob = '1.00';
  const changed = app.linkMonths();
  assert.deepEqual([...changed].map(c => c.ym), ['2026-05', '2026-06']);
  assert.deepEqual([m['2026-05'].oc, m['2026-05'].ob, m['2026-05'].ot, m['2026-06'].oc, m['2026-08'].oc], ['1850.00', '5150.00', '7000.00', '1950.00', '1050.00']);
  assert.equal(app.linkMonths().length, 0);
});

test('a page that opens with another balance than the month before closed with is reported', () => {
  const { app, scan } = book();
  scan(april());
  const out = scan(reading({ months: [month('2026-05', { figures: [fig('opening_cash', 900), fig('opening_bank', 5150)] , savings: [{ date: '2026-05-03', members: [], written_total: 10, unsure: '' }] })] }));
  assert.equal(app.s.months['2026-05'].oc, '850.00');
  assert.deepEqual(statuses(out).slice(0, 2), ['conflict', 'already']);
  assert.match(out.rows[0].note, /closed at ₹850\.00.*04\/2026/);
});

test('an empty month before does not wipe an opening balance', () => {
  const { app } = book();
  app.s.months = { '2026-04': app.createEmptyMonth(), '2026-05': app.createEmptyMonth('500.00', '20.00', {}) };
  app.linkMonths();
  assert.equal(app.s.months['2026-05'].oc, '500.00');
});

test('a bank deposit may be lower or higher than the savings', () => {
  for (const [amount, cash, notes] of [[60, 40, 0], [100, 0, 0], [250, -150, 1]]) {
    const { app, scan } = book();
    scan(one({
      savings: [{ date: '2026-04-05', members: [], written_total: 100, unsure: '' }],
      entries: [{ kind: 'cb', date: '2026-04-06', amount, mode: '', details: '', unsure: '' }]
    }));
    const d = app.analyzeMonth('2026-04');
    assert.equal(d.isTallied, true, String(amount));
    assert.deepEqual([d.cl.c, d.cl.b, Object.keys(d.depositNotes).length], [cash * 100, amount * 100, notes]);
  }
  const { app, scan } = book();
  scan(one({ entries: [{ kind: 'sh', date: '2026-04-06', amount: 5, mode: 'cash', details: '', unsure: '' }] }));
  assert.equal(app.analyzeMonth('2026-04').isTallied, false, 'an expense without cash is still a mistake');
});

test('sums that do not agree with the totals on the page are found', () => {
  assert.deepEqual(place.findProblems(april()), []);
  const r = april();
  r.months[0].loans[0].amount = 300;
  assert.match(place.findProblems(r).join(), /cash balance.*1350\.00.*closes at ₹850\.00/);
  r.months[0].savings[0].members[0].amount = 700;
  r.months[0].repayments[0].date = '2026-04-31';
  assert.match(place.findProblems(r).join('\n'), /members add up to ₹750\.00 but the written total is ₹150\.00[^]*not a real date/);
});

test('an SHG takes up to 20 members; more are reported, not added', () => {
  const { app, scan } = book();
  const out = scan(reading({ members: Array.from({ length: 22 }, (_, i) => person(`Member ${'ABCDEFGHIJKLMNOPQRSTUV'[i]}`)) }));
  assert.equal(app.s.mem.length, 20);
  assert.equal(new Set(app.s.mem.map(m => m.id)).size, 20);
  assert.deepEqual(statuses(out).filter(x => x === 'missed').length, 2);
});
