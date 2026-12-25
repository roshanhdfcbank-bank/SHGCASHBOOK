import test from 'node:test';
import assert from 'node:assert/strict';
import Excel from '../public/excel.js';
import Table from '../public/table.js';

const known = [{ id: 1, name: 'Rekha Das', name_as: 'ৰেখা দাস' }, { id: 2, name: 'Mina Bora', name_as: '' }];
const read = (rows, o = {}) => Table.read([{ name: o.name || 'a.xlsx', sheets: [{ name: o.sheet || 'Sheet1', rows }] }], { ym: o.ym || '2026-11', known });
const entries = m => m.entries.map(e => [e.kind, e.date, e.amount, e.mode]).sort();

test('savings with members down and meetings across', () => {
  const { reading, found } = read([['Jonaki SHG - savings, November 2026'], ['Sl', 'Name', '01/11/2026', '8 Nov'], [1, 'Rekha Das', 50, 50], [2, 'Mina Bora', 50], ['', 'Total', 100, 50]]);
  assert.ok(found);
  assert.equal(reading.shg_name, 'Jonaki SHG');
  assert.deepEqual(reading.months[0].savings.map(s => [s.date, s.members.map(m => m.amount), s.written_total]), [['2026-11-01', [50, 50], 100], ['2026-11-08', [50], 50]]);
  assert.deepEqual(reading.members.map(m => m.known_id), [1, 2]);
});

test('one row for each member, a misspelt name is matched and pointed out', () => {
  const { reading } = read([['Date', 'Member Name', 'Savings', 'Principal', 'Interest', 'New Loan'], ['05/11/2026', 'Rekha Das', 100, 500, 50], ['05/11/2026', 'Mina Borah', 100, , , 2000], ['', 'Total', 200, 500, 50, 2000]]);
  const m = reading.months[0];
  assert.deepEqual(m.repayments.map(r => [r.member, r.principal, r.interest]), [['Rekha Das', 500, 50]]);
  assert.deepEqual(m.loans.map(l => [l.member, l.amount]), [['Mina Bora', 2000]]);
  assert.match(m.loans[0].unsure, /Mina Borah/);
  assert.equal(m.figures.find(f => f.figure === 'loans_total').amount, 2000);
});

test('a cash book with receipts and payments', () => {
  const { reading } = read([['Date', 'Particulars', 'Receipt', 'Payment', 'Cash/Bank'], ['01/11/2026', 'Opening balance', 500, , 'Cash'],
    ['05/11/2026', 'Cash deposited in bank', , 1000, 'Cash'], ['06/11/2026', 'Tea and snacks', , 60, 'Cash'], ['07/11/2026', 'Loan to Rekha Das', , 2000, 'Cash'],
    ['08/11/2026', 'Bank interest', 25, , 'Bank'], ['09/11/2026', 'Something odd', 25, , 'Cash']]);
  const m = reading.months[0];
  assert.deepEqual(entries(m), [['bi', '2026-11-08', 25, 'bank'], ['cb', '2026-11-05', 1000, ''], ['sh', '2026-11-06', 60, 'cash']]);
  assert.deepEqual(m.loans.map(l => [l.member, l.amount]), [['Rekha Das', 2000]]);
  assert.deepEqual(m.figures.map(f => [f.figure, f.amount]), [['opening_cash', 500]]);
  assert.match(reading.not_placed[0].text, /Something odd/);
});

test('a transfer on both sides of a cash book counts once', () => {
  const { reading } = read([['RECEIPTS', , , , 'PAYMENTS'], ['Date', 'Particulars', 'Cash', 'Bank', 'Date', 'Particulars', 'Cash', 'Bank'],
    ['02/11/2026', 'Weekly savings', 500, , '03/11/2026', 'Cash deposited to bank', 400], ['03/11/2026', 'Cash deposited', , 400, '04/11/2026', 'Bank charges', , 12]]);
  assert.deepEqual(entries(reading.months[0]), [['bc', '2026-11-04', 12, 'bank'], ['cb', '2026-11-03', 400, '']]);
  assert.equal(reading.months[0].savings[0].written_total, 500);
});

test('CSV files, and amounts without a meaning are not guessed', () => {
  const [sheet] = Excel.openCsv('Date,Member,Savings\r\n5/11/2026,"Das, Rekha","1,050"\r\n', 's');
  assert.deepEqual(read(sheet.rows).reading.months[0].savings[0].members, [{ member: 'Rekha Das', amount: 1050 }]);
  const odd = read([['Member', 'Amount'], ['Rekha Das', 50]]);
  assert.equal(odd.reading.months.length, 0);
  assert.match(odd.problems.join(), /does not say whether it is savings/);
  assert.equal(read([['just', 'words']]).found, false);
});

test('words found on a picture become rows and columns', () => {
  const at = (text, x, y, conf = 95) => ({ text, x, y, w: text.length * 9, h: 14, conf });
  const words = [at('Date', 10, 40), at('Member', 120, 41), at('Name', 180, 40), at('Savings', 300, 40),
    at('05/11/2026', 10, 80), at('Rekha', 120, 81), at('Das', 170, 80), at('1OO', 320, 80), at('05/11/2026', 10, 110), at('Mina', 120, 110), at('Bora', 162, 110), at('50', 330, 111, 30)];
  const rows = Table.fromWords(words);
  assert.deepEqual(rows.map(r => r.map(c => c.text)), [['Date', 'Member Name', 'Savings'], ['05/11/2026', 'Rekha Das', '100'], ['05/11/2026', 'Mina Bora', '50']]);
  assert.ok(rows[1][2].conf < 60 && rows[2][2].conf < 60, 'both are shown for checking');
  assert.equal(Table.fromWords(words.slice(4)), null, 'no headings, no guess');
});

/** One sheet of the Assamese monthly cash book: savings beside a summary, two loan tables side by side, then deposits and expenses. */
const monthSheet = (ym, title) => {
  const d = n => ({ date: `${ym}-${String(n).padStart(2, '0')}` });
  return [['আত্মসহায়ক গোটৰ মাহিলী নগদ বহী'], ['নমুনা (ছেপ্টেম্বৰ–ডিচেম্বৰ ২০২৬)'], ['গোটৰ নাম:', , 'জোনাকী গোট', , , , 'মাহ / বছৰ:', , title],
    ['খণ্ড ১: সাপ্তাহিক সঞ্চয়', , , , , , 'মাহিলী নগদ আৰু বেংক সাৰাংশ'],
    ['ক্ৰ.', 'সপ্তাহ / সভা', 'সভাৰ তাৰিখ', 'সঞ্চয়ৰ পৰিমাণ (টকা)', 'মন্তব্য', , 'প্ৰাৰম্ভিক জমা (নগদ + বেংক)', , , 700],
    [1, '১ম সপ্তাহ', d(1), 250, 'সপ্তাহ ১', , '(+) মুঠ সাপ্তাহিক সঞ্চয়', , , 550], [2, '২য় সপ্তাহ', d(8), 300, , , '(−) মুঠ খৰছ', , , 1100],
    [3, '৩য় সপ্তাহ'], ['মুঠ সাপ্তাহিক সঞ্চয়', , , 550],
    ['ক. ঋণ পৰিশোধ', , , , , , 'খ. নতুন ঋণ লোৱা'],
    ['ক্ৰ.', 'সদস্যাৰ নাম', 'তাৰিখ', 'মূলধন পৰিশোধ (টকা)', 'সুত পৰিশোধ (টকা)', , 'ক্ৰ.', 'সদস্যাৰ নাম (স্বয়ংক্ৰিয়)', 'ঋণ লোৱাৰ তাৰিখ', 'ঋণৰ পৰিমাণ (টকা)'],
    [1, 'অনিতা', d(8), 500, 20, , 1, 'অনিতা'], [2, 'বনিতা', d(16), 0, 30, , 2, 'বনিতা'], [3, 'ৰেখা', , , , , 3, 'ৰেখা', d(22), 400],
    ['মুঠ ঋণ পৰিশোধ', , , 500, 50, , 'মুঠ নতুন ঋণ', , , 400],
    ['খণ্ড ৩: জমা আৰু সংগ্ৰহ'], ['ক্ৰ.', 'তাৰিখ', 'জমা / সংগ্ৰহৰ ধৰণ', , 'পৰিমাণ (টকা)', 'বিৱৰণ'],
    [1, d(16), 'ঋণৰ কিস্তি (EMI) সংগ্ৰহ', , 900, 'কিস্তি (নগদ)'], [2, d(22), 'নগদ বেংকত জমা (কণ্ট্ৰা)', , 100, 'কণ্ট্ৰা (বেংক +)'], [3, d(28), 'বেংকৰ সুত প্ৰাপ্তি', , 21, 'সুত'],
    ['মুঠ জমা আৰু সংগ্ৰহ', , , , 1021], ['খণ্ড ৪: খৰছ'], ['ক্ৰ.', 'তাৰিখ', 'খৰছৰ ধৰণ', , 'পৰিমাণ (টকা)', 'বিৱৰণ'],
    [1, d(10), 'গ্ৰাম্য সংগঠন (VO) অৱদান', , 60, 'VO (নগদ)'], [2, d(22), 'বেংক ঋণৰ কিস্তি (EMI) জমা', , 900, 'ঋণৰ কিস্তি পৰিশোধ (নগদ)'], [3, d(22), 'নগদ বেংকত জমা (কণ্ট্ৰা)', , 100, 'কণ্ট্ৰা (নগদ −)'],
    [4, d(23), 'বেংক ভ্ৰমণ / গোটৰ খৰছ', , 40, 'যাতায়াত'], ['মুঠ খৰছ', , , , 1100], ['নগদ ₹500  +  বেংক ₹200  =  ₹700', , , 'নগদ ₹430  +  বেংক ₹321  =  ₹751', , , , 'মুঠ ঋণ (৩০/০৯/২৬): ₹7,500']];
};
const book = sheets => Table.read([{ name: 'a.xlsx', sheets: sheets.map(([name, rows]) => ({ name, rows })) }], { ym: '2026-12', known: [] });

test('a monthly sheet in Assamese: weekly savings beside a summary, every other part in its place', () => {
  const { reading, problems } = book([['Sep 26', monthSheet('2026-09', 'ছেপ্টেম্বৰ ২০২৬')], ['Oct 26', monthSheet('2026-10', 'অক্টোবৰ ২০২৬')]]);
  assert.deepEqual(problems, []);
  assert.equal(reading.shg_name, 'জোনাকী গোট');
  assert.deepEqual(reading.months.map(m => m.ym), ['2026-09', '2026-10']);
  assert.deepEqual(reading.members.map(m => m.name_as), ['অনিতা', 'বনিতা', 'ৰেখা']);
  for (const m of reading.months) {
    assert.deepEqual(m.savings.map(s => [s.date.slice(8), s.written_total]), [['01', 250], ['08', 300]]);
    assert.deepEqual(m.repayments.map(r => [r.member, r.principal, r.interest]), [['অনিতা', 500, 20], ['বনিতা', 0, 30]]);
    assert.deepEqual(m.loans.map(l => [l.member, l.date.slice(8), l.amount]), [['ৰেখা', '22', 400]]);
    assert.deepEqual(m.entries.map(e => [e.kind, e.amount]).sort(), [['bi', 21], ['bl', 900], ['cb', 100], ['mc', 900], ['sh', 40], ['vc', 60]]);
    assert.deepEqual(['opening_cash', 'opening_bank', 'closing_cash', 'closing_bank', 'savings_total'].map(f => m.figures.find(x => x.figure === f).amount), [500, 200, 430, 321, 550]);
  }
  assert.deepEqual(reading.not_placed.map(x => /7,500/.test(x.text)), [true]);
});

test('the dates of the entries decide the month, not a heading left from another month', () => {
  const { reading, problems } = book([['Sheet1', monthSheet('2026-10', 'ছেপ্টেম্বৰ ২০২৬')]]);
  assert.deepEqual(reading.months.map(m => m.ym), ['2026-10']);
  assert.deepEqual(reading.months[0].savings.map(s => s.date), ['2026-10-01', '2026-10-08']);
  assert.match(problems[0], /09\/2026.*10\/2026/);
});
