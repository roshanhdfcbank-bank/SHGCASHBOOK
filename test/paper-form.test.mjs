import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import PaperForm from '../public/paper-form.js';

const json = p => JSON.parse(readFileSync(new URL(p, import.meta.url)));
const net = PaperForm.network(json('../public/lib/digits.json'));
const digits = json('./digits.json').map(d => Buffer.from(d, 'base64')); // one handwritten 0 to 9, 28 x 28
const members = [{ id: 1, n: 'Rekha Das', as: '' }, { id: 7, n: 'Mina Bora', as: '' }];
const want = { shg: 'Jonaki SHG', members };

/** Draws a page with handwriting in it, and "photographs" it at an angle. */
function photo(page, written, turn) {
  const k = 8;
  const w = PaperForm.W * k;
  const h = PaperForm.H * k;
  const px = new Uint8Array(w * h).fill(250);
  const rect = (x, y, rw, rh, v) => { for (let j = Math.round(y * k); j < (y + rh) * k; j++) for (let i = Math.round(x * k); i < (x + rw) * k; i++) px[j * w + i] = v; };
  page.fields.forEach(f => f.boxes.forEach(b => { rect(b.x, b.y, b.w, 0.3, 196); rect(b.x, b.y + b.h, b.w, 0.3, 196); rect(b.x, b.y, 0.3, b.h, 196); rect(b.x + b.w, b.y, 0.3, b.h, 196); }));
  page.squares.forEach(q => rect(q.x, q.y, q.w, q.h, 0));
  Object.entries(written).forEach(([key, text]) => {
    const [name, row] = key.split('/');
    const f = page.fields.find(x => x.key === name && (row === undefined || x.row === Number(row)));
    if (text === true) { rect(f.boxes[0].x + 1, f.boxes[0].y + 2, 3, 0.6, 40); return; }
    [...text].forEach((c, i) => {
      const b = f.boxes[i];
      const size = 6.6 / 28;
      for (let y = 0; y < 28; y++) for (let x = 0; x < 28; x++) if (digits[c][y * 28 + x] > 110) rect(b.x + b.w / 2 - 3.3 + x * size, b.y + b.h / 2 - 3.3 + y * size, size, size, 45);
    });
  });
  const W = 1500;
  const H = 1900;
  const out = new Uint8Array(W * H);
  const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const far = 1 / (1 + (y - H / 2) / H * 0.12); // the lower edge is nearer to the camera
      const u = (x - W / 2) * far;
      const v = (y - H / 2) * far;
      const i = Math.round((u * cos + v * sin) / 0.72 + w / 2);
      const j = Math.round((-u * sin + v * cos) / 0.72 + h / 2);
      const paper = i >= 0 && j >= 0 && i < w && j < h ? px[j * w + i] : 90;
      out[y * W + x] = paper * (0.6 + 0.4 * x / W);
    }
  }
  return { px: out, w: W, h: H };
}
const [first, second] = PaperForm.pages({ ym: '2026-11', shg: want.shg, members, monthName: 'November 2026' });
const values = r => Object.fromEntries(r.values.map(v => [`${v.key}/${v.member ? v.member.id : ''}`, v.value]));

test('the month page is found at an angle and read into the right places', () => {
  const written = { opening_cash: '1250', 'sv0.d': '05', 'sv0.a': '780', 'cb0.d': '06', 'cb0.a': '900', 'sh1.d': '13', 'sh1.a': '46', 'sh1.c': true };
  const got = PaperForm.read(photo(first, written, 0.07), want, net);
  assert.deepEqual([got.head.type, got.head.ym, got.otherShg], [1, '2026-11', false]);
  assert.deepEqual(values(got), Object.fromEntries(Object.entries(written).map(([k, v]) => [`${k}/`, v])));
  const m = PaperForm.toReading([{ ym: got.head.ym, values: got.values }], '').months[0];
  assert.deepEqual(m.savings.map(s => [s.date, s.written_total]), [['2026-11-05', 780]]);
  assert.deepEqual(m.entries.map(e => [e.kind, e.date, e.amount, e.mode, e.unsure]), [['cb', '2026-11-06', 900, '', ''], ['sh', '2026-11-13', 46, 'cash', '']]);
});

test('the members page is read upside down, each row for its own member', () => {
  const got = PaperForm.read(photo(second, { 'rd/0': '09', 'rp/0': '500', 'ri/0': '35', 'ld/1': '21', 'la/1': '2000' }, Math.PI + 0.05), want, net);
  const m = PaperForm.toReading([{ ym: got.head.ym, values: got.values }], '').months[0];
  assert.deepEqual(m.repayments.map(r => [r.date, r.member, r.principal, r.interest]), [['2026-11-09', 'Rekha Das', 500, 35]]);
  assert.deepEqual(m.loans.map(l => [l.date, l.member, l.amount]), [['2026-11-21', 'Mina Bora', 2000]]);
});

test('a form of another group or with other members is noticed, and other pictures are not forms', () => {
  const pic = photo(second, { 'rp/0': '500' }, 0);
  const got = PaperForm.read(pic, { shg: 'Other', members: [{ id: 1, n: 'Someone Else', as: '' }] }, net);
  assert.equal(got.otherShg, true);
  assert.equal(got.foreignRows, 1);
  assert.equal(PaperForm.read({ px: new Uint8Array(900 * 1200).fill(200), w: 900, h: 1200 }, want, net), null);
});
