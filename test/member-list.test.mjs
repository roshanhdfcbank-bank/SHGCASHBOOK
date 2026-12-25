import test from 'node:test';
import assert from 'node:assert/strict';
import MemberList from '../public/member-list.js';

const read = (rows, name = 'Sheet1') => MemberList.read([{ name: 'a.xlsx', sheets: [{ name, rows }] }], '2026-12').map(m => [m.name, m.name_as, m.opening]);
const row = (name, opening = '', x = {}) => ({ name, name_as: '', opening, known_id: 0, unsure: '', ...x });
const book = names => ({ nid: names.length + 1, mem: names.map((n, i) => ({ id: i + 1, n, as: '', o: '' })), months: { m: { memOpen: {}, rp: {}, fl: {} } } });

test('all columns of the members section are read', () => {
  assert.deepEqual(read([['Jonaki SHG members'], ['#', 'Name (English)', 'Name (Assamese)', 'Opening internal lending ₹'],
    [1, 'Rekha Das', 'ৰেখা দাস', 2500], [2, 'Mina Bora', '', 0], [3, , 'দীপা', '১,২০০'], ['', 'Total', , 3700], ['', 'Secretary Someone']]),
  [['Rekha Das', 'ৰেখা দাস', '2500'], ['Mina Bora', '', '0'], ['', 'দীপা', '1200']]);
});

test('new loans, repayments and dates are not taken for opening loans', () => {
  assert.deepEqual(read([['ক্ৰ.', 'সদস্যাৰ নাম', 'তাৰিখ', 'মূলধন পৰিশোধ', , 'ক্ৰ.', 'সদস্যাৰ নাম (স্বয়ংক্ৰিয়)', 'ঋণ লোৱাৰ তাৰিখ', 'ঋণৰ পৰিমাণ (টকা)'],
    [1, 'অনিতা', { date: '2026-12-08' }, 500, , 1, 'অনিতা'], [2, 'বনিতা', , , , 2, 'বনিতা', { date: '2026-12-08' }, 900], ['মুঠ']]),
  [['', 'অনিতা', ''], ['', 'বনিতা', '']]);
  assert.deepEqual(read([['Sl No', 'Member Name', 'Phone', 'New loan', 'Outstanding'], [1, 'Rekha Das', 9000000000, 700, 300]]), [['Rekha Das', '', '300']]);
});

test('a plain list without headings, and two people with one name', () => {
  assert.deepEqual(read([['Jonaki SHG'], [1, 'Rekha Das', 500], [2, '2. Mina Bora']]), [['Rekha Das', '', '500'], ['Mina Bora', '', '']]);
  assert.equal(read([['Name'], ['Anita Das'], ['Anita Das']]).length, 2);
});

test('comparing keeps the spelling of the cash book and points out a changed loan', () => {
  const s = book(['Rekha Das']);
  const [a, b] = MemberList.compare([row('Rekha  das', '700', { name_as: 'ৰেখা' }), row('Mina Bora')], s.mem, () => '500.00');
  assert.deepEqual([a.name, a.name_as, a.known_id, a.isNew], ['Rekha Das', 'ৰেখা', 1, false]);
  assert.match(a.note, /500\.00/);
  assert.equal(b.isNew, true);
});

test('adding fills blank rows first and stops at 20 members', () => {
  const s = book(['Rekha Das', '', '']);
  const M = s.months.m;
  assert.deepEqual(MemberList.apply(s, M, [row('Rekha Das', '700'), row('Mina Bora', '1,250')], n => `as ${n}`), { added: 1, updated: 1 });
  assert.deepEqual(s.mem.map(m => m.n), ['Rekha Das', 'Mina Bora', '']);
  assert.deepEqual(M.memOpen, { 1: '700.00', 2: '1250.00' });
  assert.equal(s.mem[1].as, 'as Mina Bora');
  const many = Array.from({ length: 19 }, (_, i) => row(`New ${'abcdefghijklmnopqrs'[i]}`));
  assert.throws(() => MemberList.apply(s, M, many, n => n), /up to 20 members.*19 new names.*room for 18/);
  assert.equal(s.mem.length, 3);
  MemberList.apply(s, M, many.slice(1), n => n);
  assert.equal(s.mem.length, 20);
  assert.throws(() => MemberList.apply(s, M, [row('Mina Bora'), row('mina bora')], n => n), /twice/);
  assert.throws(() => MemberList.apply(s, M, [row('Mina Bora', '12x')], n => n), /not an amount/);
});
