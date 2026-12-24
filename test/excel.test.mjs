import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import Excel from '../public/excel.js';
import fflate from '../public/lib/fflate.min.js';
import Table from '../public/table.js';
import place from '../public/scan-place.js';
import { april } from './fixtures.mjs';

const open = name => ({ name, sheets: Excel.open(new Uint8Array(readFileSync(new URL(`./xlsx/${name}`, import.meta.url))), fflate.unzipSync) });

test('a filled form gives exactly the entries written in it', () => {
  const f = open('april.xlsx');
  assert.ok(Excel.isForm(f.sheets));
  const { reading, problems } = Excel.readForms([f], '2026-01');
  assert.deepEqual(problems, []);
  assert.deepEqual(place.findProblems(reading), []);
  const want = april();
  const [got, m] = [reading.months[0], want.months[0]];
  assert.equal(reading.shg_name, 'Jonaki SHG');
  assert.deepEqual(reading.members, want.members);
  assert.deepEqual(got.member_openings, m.member_openings);
  assert.deepEqual(got.savings.map(s => [s.date, s.members, s.written_total]), [
    [m.savings[0].date, m.savings[0].members, null], ['2026-04-12', [], 150]]);
  assert.deepEqual(got.repayments, m.repayments);
  assert.deepEqual(got.loans.map(l => [l.date, l.member, l.amount]), [['2026-04-12', 'Mina Bora', 800]]);
  assert.match(got.loans[0].unsure, /other way round/);
  assert.deepEqual(got.entries, m.entries.map(e => (e.kind === 'bc' ? { ...e, mode: 'bank' } : e)));
});

test('what does not fit in a form is reported, not dropped or guessed', () => {
  const { reading } = Excel.readForms([open('may.xlsx')], '2026-01');
  const m = reading.months[0];
  assert.deepEqual(m.figures, [{ figure: 'opening_cash', amount: 0, unsure: '' }]);
  assert.deepEqual(m.savings.map(s => [s.date, s.members]), [
    ['2026-05-07', [{ member: 'Rekha Das', amount: 100 }]], ['', [{ member: 'Someone New', amount: 20 }]]]);
  assert.match(m.savings[1].unsure, /31\/12\/2026/);
  assert.match(reading.members[1].unsure, /not in the member list/);
  assert.equal(m.entries[0].details, 'tea & <sugar>');
  assert.deepEqual(reading.not_placed.map(x => x.text), ['Form 2, row 7: ₹70', 'Form 2, C8: "ten"', 'Form 3, row 5: Fine ₹10']);
});

test('forms for several months, and one form split over files', () => {
  const [a, b] = [open('april.xlsx'), open('may.xlsx')];
  assert.deepEqual(Excel.readForms([a, b], '2026-01').reading.months.map(m => m.ym), ['2026-04', '2026-05']);
  const split = a.sheets.map((sh, i) => ({ name: `${i}.xlsx`, sheets: [sh] }));
  const { reading } = Excel.readForms(split.reverse(), '2026-01');
  assert.deepEqual([...new Set(reading.months.map(m => m.ym))], ['2026-04']);
  const lost = Excel.readForms([a, b, split[0]], '2026-01');
  assert.match(lost.problems[0], /month is not known/);
});

test('an ordinary workbook is read by its headings, without its hidden sheets', () => {
  const f = open('other.xlsx');
  assert.ok(!Excel.isForm(f.sheets));
  const { reading } = Table.read([f], { ym: '2026-04', known: [] });
  assert.deepEqual(reading.months[0].savings.map(x => [x.date, x.members]), [['2026-04-05', [{ member: 'Rekha "R" Das', amount: 100.5 }]]]);
});

test('files that cannot be read say why', () => {
  assert.throws(() => Excel.open(new Uint8Array([0xD0, 0xCF, 1, 2]), fflate.unzipSync), /old Excel file/);
  assert.throws(() => Excel.open(new TextEncoder().encode('hello world, not a zip'), fflate.unzipSync), /could not be opened/);
  assert.throws(() => Excel.open(fflate.zipSync({ 'a.txt': new Uint8Array(3) }), fflate.unzipSync), /not an Excel file/);
});
