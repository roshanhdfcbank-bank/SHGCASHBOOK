import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import pdfBook from '../public/pdf-book.js';

// Cells read from two PDFs that the first version of the app made from book.json, in English and Assamese.
// On the first Assamese page the letters are printed over the first digits of the repayment amounts.
const load = f => JSON.parse(readFileSync(new URL(`./pdf/${f}.json`, import.meta.url), 'utf8'));
const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const ctx = vm.createContext({ document: { querySelector: () => null } });
vm.runInContext(html.slice(html.indexOf('// 3. BILINGUAL DICTIONARY'), html.indexOf('// 6. MODALS, BANNER')) + `
  ;globalThis.app = { T, get s() { return s; }, set s(v) { s = v; }, createDefaultState, normalizeState, analyzeMonth, createEmptyMonth, asTranslit };`, ctx);
const { app } = ctx;
const truth = load('book');
const draftOf = pages => pdfBook.build(pages, app.T, app.createEmptyMonth);
const tools = { assameseName: app.asTranslit };
const plain = x => JSON.parse(JSON.stringify(x));

/** What the cash book pages show: entries, balances and loans. */
function shown(state) {
  app.s = app.normalizeState(state);
  return plain(Object.keys(app.s.months).sort().map(ym => {
    const d = app.analyzeMonth(ym);
    const row = e => [e.dt, e.txt, e.c, e.b];
    return { ym, R: d.R.map(row), P: d.P.map(row), cl: d.cl, loans: app.s.mem.filter(m => m.n || m.as).map(m => d.memberOut[m.id]) };
  }));
}

test('an English PDF of the first version gives back the same cash book', () => {
  const draft = draftOf(load('pages-en'));
  assert.deepEqual(draft.months.flatMap(m => m.problems), []);
  assert.equal(draft.questions.length, 0);
  const s = app.createDefaultState('');
  assert.deepEqual([...pdfBook.merge(s, pdfBook.finish(draft), tools)], ['2026-04', '2026-05']);
  assert.equal(s.shg, truth.shg);
  assert.deepEqual(shown(s), shown(truth));
});

test('amounts under overprinted Assamese letters are asked, never filled in silently', () => {
  const draft = draftOf(load('pages-as'));
  const asked = draft.questions.filter(q => q.kind === 'split');
  assert.equal(asked.length, 3);
  assert.ok(asked.every(q => q.askAmount && q.ym === '2026-04'));
  assert.deepEqual(plain(draft.months[0].M.rp), {});
  const right = { 1: [100000, 10000], 2: [50000, 6000], 4: [150000, 15000] };
  asked.forEach((q, i) => { q.member = [1, 2, 4][i]; [q.p, q.i] = right[q.member]; });
  draft.questions.filter(q => q.kind === 'member').forEach(q => { q.member = 3; });
  const s = app.createDefaultState('');
  pdfBook.merge(s, pdfBook.finish(draft), tools);
  const amounts = l => l.map(m => ({ ym: m.ym, cl: m.cl, loans: m.loans, R: m.R.map(r => [r[0], r[2], r[3]]), P: m.P.map(r => [r[0], r[2], r[3]]) }));
  assert.deepEqual(amounts(shown(s)), amounts(shown(truth)));
});

test('a misread amount is reported', () => {
  const pages = load('pages-en');
  pages[0].R[1].cash = 68000;
  const { problems } = draftOf(pages).months[0];
  assert.ok(problems.some(p => p.includes('could not be read clearly')));
  assert.ok(problems.some(p => p.startsWith('Deposits (cash) add up to')));
});

test('interest cut off at the edge is worked out from the day total', () => {
  const pages = load('pages-en');
  pages[1].R[3].text = 'Anita Devi: Prin. 800.00 + Int. 8';
  const draft = draftOf(pages);
  assert.equal(draft.questions.length, 0);
  assert.equal(draft.months[1].M.rp[3].i, '80.00');
});

test('only the months in the PDF change, and members keep their place', () => {
  const s = app.createDefaultState('My SHG');
  s.mem = [{ id: 1, n: 'Mina Bora', as: '', o: '' }, { id: 2, n: 'Other Person', as: '', o: '' }];
  s.nid = 3;
  s.months = { '2026-03': app.createEmptyMonth('100.00', '', {}), '2026-04': app.createEmptyMonth('1.00', '', {}) };
  const book = pdfBook.finish(draftOf(load('pages-en')));
  assert.deepEqual(plain(pdfBook.clashes(s, book)), ['2026-04']);
  pdfBook.merge(s, book, tools);
  assert.equal(s.shg, 'My SHG');
  assert.equal(s.months['2026-03'].oc, '100.00');
  assert.equal(s.months['2026-04'].oc, '4250.00');
  assert.equal(s.months['2026-04'].rp[1].p, '500.00'); // Mina Bora is member 1 here and member 2 in the PDF
  assert.equal(s.mem.length, 7);
});

test('200 made-up cash books come back exactly from their PDF entries', () => {
  let seed = 7;
  const r = n => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
  const money = () => (r(4) ? String(1 + r(9000)) : (r(900000) / 100).toFixed(2));
  for (let k = 0; k < 200; k++) {
    const one = app.createDefaultState('Group ' + k);
    const n = 1 + r(20);
    one.mem = Array.from({ length: n }, (_, i) => ({ id: i * 3 + 1, n: `Name ${String.fromCharCode(65 + i)} ${'xyz'[r(3)]}`, as: `নাম${String.fromCharCode(0x995 + i)}`, asAuto: false, o: '' }));
    one.nid = 100;
    one.months = {};
    for (let m = 1; m <= 1 + r(12); m++) {
      const ym = `2025-${String(m).padStart(2, '0')}`;
      const day = () => `${ym}-${String(1 + r(28)).padStart(2, '0')}`;
      const M = app.createEmptyMonth(money(), money(), {});
      M.sv.forEach(w => { if (r(3)) { w.d = day(); w.a = money(); } });
      one.mem.forEach(x => {
        M.memOpen[x.id] = money();
        if (!r(3)) M.rp[x.id] = { d: day(), p: money(), i: money() };
        if (!r(4)) M.fl[x.id] = { d: day(), a: money() };
      });
      ['mc', 'rf', 'vl', 'bi', 'cb', 'wd', 'bl', 'sh', 'bc', 'vc', 'vr', 'ox'].forEach(kind => {
        if (!r(3)) M.L[kind] = Array.from({ length: 1 + r(3) }, () => ({ d: day(), a: money(), t: r(2) ? 'চাহ & "tea" <b>' : '', m: r(2) ? 'b' : 'c' }));
      });
      one.months[ym] = M;
    }
    one.activeYm = Object.keys(one.months).pop();
    app.s = app.normalizeState(plain(one));
    const want = shown(one);
    // into an empty book, and a second time over itself: nothing doubled
    const s = app.createDefaultState('');
    pdfBook.merge(s, plain(app.normalizeState(plain(one))), tools);
    assert.deepEqual(shown(s), want, 'book ' + k);
    pdfBook.merge(s, plain(app.normalizeState(plain(one))), tools);
    assert.deepEqual(shown(s), want, 'again ' + k);
  }
});
