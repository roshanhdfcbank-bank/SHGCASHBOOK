/*
 * The printed paper form for entries written by hand, and the reader for photos of it.
 *
 * Handwriting is only read where the app knows what must stand there: one digit in each box. Four black
 * corner squares show how the photo was taken, a strip of small squares says which form and month it is,
 * and every member row carries the member's number the same way. The digits are read by a small neural
 * network that ships with the app (lib/digits.json). Nothing is sent anywhere.
 *
 * No page or network access here, so the same file runs in the browser and in tests. All lengths are mm.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./scan-place.js'));
  else root.PaperForm = factory(root.ScanPlace);
})(typeof self !== 'undefined' ? self : this, function (ScanPlace) {
  const W = 210;
  const H = 297;
  const CORNERS = [[12, 12], [198, 12], [198, 285], [12, 285]];
  const CORNER = 7;
  const VERSION = 1;
  const PER_PAGE = 16;           // members on one page
  const BOX = { w: 5.6, h: 7 };
  const MARK = 2.6;              // black squares at the rows, against bent paper
  const KINDS = ['cb', 'wd', 'mc', 'rf', 'vl', 'bi', 'bl', 'sh', 'bc', 'vc', 'vr', 'ox'];
  const two = n => String(n).padStart(2, '0');

  // ---------- Numbers as black and white squares ----------
  function crc8(bits) {
    let c = 0xff;
    bits.forEach(b => { c = ((c >> 7) ^ b) & 1 ? ((c << 1) ^ 0x07) & 0xff : (c << 1) & 0xff; });
    return c;
  }
  const toBits = (n, len) => Array.from({ length: len }, (_, i) => (n >> (len - 1 - i)) & 1);
  const toNum = bits => bits.reduce((a, b) => a * 2 + b, 0);
  /** A small check number of a name, to notice a form that was printed for somebody else. */
  function hash(t, bits) {
    let h = 7;
    for (const c of ScanPlace.nameKey(t)) h = (h * 31 + c.codePointAt(0)) % 1000003;
    return h % (1 << bits);
  }
  const nameOf = m => m.n || m.as || '';

  const STRIP = { x: 27, y: 10.6, size: 3, y2: 13.9 };  // two lines of 24 squares, between the upper corners
  function stripBits({ type, page, ym, shg }) {
    const [y, m] = ym.split('-').map(Number);
    const bits = [...toBits(VERSION, 3), ...toBits(type, 2), ...toBits(page, 4), ...toBits((y - 2020) * 12 + m - 1, 10), ...toBits(hash(shg, 12), 12)];
    // 1010 in front: shows the reader what black and white look like on this photo
    return [1, 0, 1, 0, ...bits, ...toBits(crc8(bits), 8), 0, 1, 0, 1, 1];
  }
  function readStrip(bits) {
    if (toNum(bits.slice(0, 4)) !== 10 || toNum(bits.slice(43)) !== 11) return null;
    const body = bits.slice(4, 35);
    if (crc8(body) !== toNum(bits.slice(35, 43)) || toNum(body.slice(0, 3)) !== VERSION) return null;
    const n = toNum(body.slice(9, 19));
    return { type: toNum(body.slice(3, 5)), page: toNum(body.slice(5, 9)), ym: `${2020 + Math.floor(n / 12)}-${two(n % 12 + 1)}`, shg: toNum(body.slice(19)) };
  }
  const stripAt = i => ({ x: STRIP.x + (i % 24) * STRIP.size, y: i < 24 ? STRIP.y - STRIP.size : STRIP.y, w: STRIP.size, h: STRIP.size });

  // ---------- Where everything stands ----------
  /**
   * One page: { texts, boxes, squares, fields, rows }. fields: { key, kind: 'num' | 'tick', row, boxes }.
   * rows: { y, marks: [x], id: [box] }.
   */
  function design({ type, page = 0, ym, shg = '', members = [], monthName = ym }) {
    const texts = [];
    const fields = [];
    const rows = [];
    const lines = [];
    const text = (t, x, y, size = 3.2, o = {}) => texts.push({ t, x, y, size, ...o });
    const num = (key, x, y, n, row) => {
      fields.push({ key, kind: 'num', row, boxes: Array.from({ length: n }, (_, i) => ({ x: x + i * BOX.w, y: y - BOX.h / 2, w: BOX.w, h: BOX.h })) });
      return x + n * BOX.w;
    };
    const tick = (key, x, y, row) => fields.push({ key, kind: 'tick', row, boxes: [{ x, y: y - 2.5, w: 5, h: 5 }] });
    const addRow = (y, marks) => { rows.push({ y, marks }); return rows.length - 1; };

    text(`${shg || 'SHG'}`, 27, 20.5, 5, { bold: true, max: 95 });
    text(monthName, 184, 20.5, 5, { bold: true, right: true });
    text('One digit in each box, whole rupees, dark blue or black pen. Leave unused boxes empty. You can correct numbers in the app before they are added.', 27, 25.5, 2.5);

    if (type === 1) {
      text('SAVINGS', 16, 33, 3.4, { bold: true });
      text('Day', 40, 33, 2.8);
      text('All members together ₹', 57, 33, 2.8);
      text('BALANCES ₹', 112, 33, 3.4, { bold: true });
      const balances = [['opening_cash', 'Opening cash'], ['opening_bank', 'Opening bank'], ['closing_cash', 'Closing cash'], ['closing_bank', 'Closing bank']];
      for (let i = 0; i < 5; i++) {
        const y = 40 + i * 9.4;
        const row = addRow(y, [12, 104, 198]);
        text(`Week ${i + 1}`, 16, y + 1.1);
        num(`sv${i}.d`, 38, y, 2, row);
        num(`sv${i}.a`, 56, y, 7, row);
        if (balances[i]) {
          text(balances[i][1], 112, y + 1.1);
          num(balances[i][0], 145, y, 7, row);
        } else text('Balances can be left empty when the month before is in the app.', 112, y + 1.1, 2.3);
      }
      const top = 95;
      text('OTHER MONEY IN AND OUT', 16, top - 5.5, 3.4, { bold: true });
      [0, 1].forEach(k => {
        const x = 58 + k * 70;
        text('Day', x + 2, top, 2.8);
        text('Amount ₹', x + 15, top, 2.8);
        text('Cash', x + 48.6, top, 2.3);
        text('Bank', x + 55.6, top, 2.3);
      });
      KINDS.forEach((kind, i) => {
        const y = top + 7 + i * 13.6;
        const row = addRow(y, [12, 123.2, 198]);
        text(ScanPlace.KINDS[kind], 16, y + 1.1, 2.9, { max: 40, wrap: true });
        [0, 1].forEach(k => {
          const x = 58 + k * 70;
          num(`${kind}${k}.d`, x, y, 2, row);
          num(`${kind}${k}.a`, x + 13, y, 6, row);
          if (!['cb', 'wd', 'bi'].includes(kind)) {
            tick(`${kind}${k}.c`, x + 48.6, y, row);
            tick(`${kind}${k}.b`, x + 55.6, y, row);
          }
        });
      });
      text('Tick Cash or Bank. Loans and repayments of members go on the members’ page.', 16, 268, 2.8);
    } else {
      const cols = [['REPAID', 16, 'Day', 2, 'rd'], ['', 29, 'Principal ₹', 6, 'rp'], ['', 65, 'Interest ₹', 5, 'ri'],
        ['NEW LOAN', 101, 'Day', 2, 'ld'], ['', 114, 'Amount ₹', 6, 'la'], ['OLD LOAN', 156, 'First month only ₹', 6, 'ol']];
      cols.forEach(([t, x, sub]) => { if (t) text(t, x, 31.5, 3, { bold: true }); text(sub, x, 35.4, 2.7); });
      members.slice(page * PER_PAGE, (page + 1) * PER_PAGE).forEach((m, i) => {
        const y = 46 + i * 14.6;
        const row = addRow(y, [12, 97, 152, 198]);
        const code = toBits(m.id, 10).concat(toBits(hash(nameOf(m), 5), 5));
        const bits = [1, ...code, code.reduce((a, b) => a ^ b, 1)];
        rows[row].id = bits.map((b, k) => ({ x: 160 + k * 2, y: y - 6.7, w: 2, h: 2, on: b }));
        text(`${i + 1 + page * PER_PAGE}.  ${nameOf(m)}`, 16, y - 4.8, 3.6, { bold: true, max: 130 });
        cols.forEach(([, x, , n, key]) => num(`${key}`, x, y, n, row));
        lines.push({ x: 16, y: y + 5.6, w: 178 });
      });
    }
    text('SHG Cash Book', 184, 284, 2.6, { right: true });
    text(`Take the photo from straight above, in good light, with all four black corners in the picture.`, 27, 284, 2.6);

    const squares = CORNERS.map(([x, y]) => ({ x: x - CORNER / 2, y: y - CORNER / 2, w: CORNER, h: CORNER }));
    stripBits({ type, page, ym, shg }).forEach((b, i) => { if (b) squares.push(stripAt(i)); });
    rows.forEach(r => {
      r.marks.forEach(x => squares.push({ x: x - MARK / 2, y: r.y - MARK / 2, w: MARK, h: MARK }));
      (r.id || []).forEach(b => { if (b.on) squares.push(b); });
    });
    return { texts, squares, fields, rows, lines };
  }

  /** All pages for one month: the month page, then the members. */
  function pages({ ym, shg, members, monthName }) {
    const named = members.filter(m => nameOf(m).trim());
    const out = [design({ type: 1, ym, shg, monthName })];
    for (let p = 0; p * PER_PAGE < named.length; p++) out.push(design({ type: 2, page: p, ym, shg, monthName, members: named }));
    return out;
  }

  /** Draws a page on a canvas with `k` pixels to the millimetre. */
  function draw(g, page, k) {
    g.fillStyle = '#fff';
    g.fillRect(0, 0, W * k, H * k);
    g.strokeStyle = '#e4e4e4';
    g.lineWidth = 0.2 * k;
    page.lines.forEach(l => { g.beginPath(); g.moveTo(l.x * k, l.y * k); g.lineTo((l.x + l.w) * k, l.y * k); g.stroke(); });
    // Light grey, so that the reader can tell the boxes from the pen
    g.strokeStyle = '#c4c4c4';
    g.lineWidth = 0.3 * k;
    page.fields.forEach(f => f.boxes.forEach(b => g.strokeRect(b.x * k, b.y * k, b.w * k, b.h * k)));
    g.fillStyle = '#000';
    page.squares.forEach(q => g.fillRect(q.x * k, q.y * k, q.w * k + 0.5, q.h * k + 0.5));
    page.texts.forEach(t => {
      const font = size => `${t.bold ? '700' : '400'} ${size * k}px "Noto Sans Bengali", Arial, sans-serif`;
      g.textAlign = t.right ? 'right' : 'left';
      g.font = font(t.size);
      const wide = g.measureText(t.t).width;
      if (t.max && wide > t.max * k && t.wrap) {
        const words = t.t.split(' ');
        let a = '';
        while (words.length && g.measureText(`${a} ${words[0]}`).width <= t.max * k) a = `${a} ${words.shift()}`.trim();
        g.fillText(a, t.x * k, (t.y - 1.7) * k);
        g.fillText(words.join(' '), t.x * k, (t.y + 1.9) * k, t.max * k);
      } else {
        if (t.max && wide > t.max * k) g.font = font(t.size * t.max * k / wide);
        g.fillText(t.t, t.x * k, t.y * k);
      }
    });
  }

  // ---------- Finding the form on a photo. Pictures are { px: Uint8Array of greys, w, h } ----------
  function shrink(im, f) {
    const w = Math.floor(im.w / f);
    const h = Math.floor(im.h / f);
    const px = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        let sum = 0;
        for (let j = 0; j < f; j++) for (let i = 0; i < f; i++) sum += im.px[(y * f + j) * im.w + x * f + i];
        px[y * w + x] = sum / (f * f);
      }
    }
    return { px, w, h };
  }

  /** How bright the paper is around every point, from the brightest tenth of each block. */
  function paper(im, block) {
    const bw = Math.ceil(im.w / block);
    const bh = Math.ceil(im.h / block);
    const raw = new Float32Array(bw * bh);
    for (let by = 0; by < bh; by++) {
      for (let bx = 0; bx < bw; bx++) {
        const hist = new Uint32Array(256);
        let n = 0;
        for (let y = by * block; y < Math.min(im.h, (by + 1) * block); y += 2) {
          for (let x = bx * block; x < Math.min(im.w, (bx + 1) * block); x += 2) { hist[im.px[y * im.w + x]]++; n++; }
        }
        let v = 255;
        for (let left = n * 0.15; v > 0 && (left -= hist[v]) > 0; v--);
        raw[by * bw + bx] = v;
      }
    }
    // Neighbours help out where a block is mostly ink, then everything is smoothed.
    const pass = (src, how) => Float32Array.from(src, (_, i) => {
      const x0 = i % bw;
      const y0 = Math.floor(i / bw);
      const near = [];
      for (let y = Math.max(0, y0 - 1); y <= Math.min(bh - 1, y0 + 1); y++) for (let x = Math.max(0, x0 - 1); x <= Math.min(bw - 1, x0 + 1); x++) near.push(src[y * bw + x]);
      return how(near);
    });
    const g = pass(pass(raw, l => Math.max(...l) * 0.5 + l.reduce((a, b) => a + b, 0) / l.length * 0.5), l => l.reduce((a, b) => a + b, 0) / l.length);
    return (x, y) => {
      const u = Math.min(bw - 1, Math.max(0, x / block - 0.5));
      const v = Math.min(bh - 1, Math.max(0, y / block - 0.5));
      const i = Math.min(bw - 2, Math.floor(u));
      const j = Math.min(bh - 2, Math.floor(v));
      if (bw < 2 || bh < 2) return g[0];
      const a = u - i;
      const b = v - j;
      return (g[j * bw + i] * (1 - a) + g[j * bw + i + 1] * a) * (1 - b) + (g[(j + 1) * bw + i] * (1 - a) + g[(j + 1) * bw + i + 1] * a) * b;
    };
  }

  /** Connected dark areas: [{ x0, y0, x1, y1, n, cx, cy }] */
  function blobs(on, w, h, min) {
    const seen = new Uint8Array(w * h);
    const out = [];
    const stack = [];
    for (let i = 0; i < seen.length; i++) {
      if (!on[i] || seen[i]) continue;
      seen[i] = 1;
      stack.push(i);
      const b = { x0: w, y0: h, x1: 0, y1: 0, n: 0, cx: 0, cy: 0, at: [] };
      while (stack.length) {
        const p = stack.pop();
        const x = p % w;
        const y = (p - x) / w;
        b.n++;
        b.cx += x;
        b.cy += y;
        if (min < 0) b.at.push(p);
        if (x < b.x0) b.x0 = x;
        if (x > b.x1) b.x1 = x;
        if (y < b.y0) b.y0 = y;
        if (y > b.y1) b.y1 = y;
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            const q = p + dy * w + dx;
            if (x + dx < 0 || x + dx >= w || y + dy < 0 || y + dy >= h || seen[q] || !on[q]) continue;
            seen[q] = 1;
            stack.push(q);
          }
        }
      }
      if (b.n >= min) { b.cx /= b.n; b.cy /= b.n; out.push(b); }
    }
    return out;
  }

  /** The projective map that takes the four points `from` to `to`. */
  function mapping(from, to) {
    const A = [];
    from.forEach(([x, y], i) => {
      const [u, v] = to[i];
      A.push([x, y, 1, 0, 0, 0, -u * x, -u * y, u], [0, 0, 0, x, y, 1, -v * x, -v * y, v]);
    });
    for (let c = 0; c < 8; c++) {
      let p = c;
      for (let r = c + 1; r < 8; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
      [A[c], A[p]] = [A[p], A[c]];
      if (Math.abs(A[c][c]) < 1e-9) return null;
      for (let r = 0; r < 8; r++) {
        if (r === c) continue;
        const f = A[r][c] / A[c][c];
        for (let k = c; k < 9; k++) A[r][k] -= f * A[c][k];
      }
    }
    const m = A.map((row, i) => row[8] / row[i]);
    return (x, y) => { const d = m[6] * x + m[7] * y + 1; return [(m[0] * x + m[1] * y + m[2]) / d, (m[3] * x + m[4] * y + m[5]) / d]; };
  }

  function at(im, x, y) {
    if (x < 0 || y < 0 || x >= im.w - 1 || y >= im.h - 1) return 255;
    const i = Math.floor(x);
    const j = Math.floor(y);
    const a = x - i;
    const b = y - j;
    const p = j * im.w + i;
    return (im.px[p] * (1 - a) + im.px[p + 1] * a) * (1 - b) + (im.px[p + im.w] * (1 - a) + im.px[p + im.w + 1] * a) * b;
  }

  /** Four corner squares around a strip that makes sense: { head, map } or null. `seen` tells how many squares were found. */
  function find(im) {
    const f = Math.max(1, Math.round(Math.max(im.w, im.h) / 1100));
    const small = f > 1 ? shrink(im, f) : im;
    const bg = paper(small, 40);
    const on = new Uint8Array(small.w * small.h);
    for (let y = 0; y < small.h; y++) for (let x = 0; x < small.w; x++) on[y * small.w + x] = small.px[y * small.w + x] < bg(x, y) * 0.55 ? 1 : 0;
    const side = Math.min(small.w, small.h);
    const squares = blobs(on, small.w, small.h, 30).filter(b => {
      const w = b.x1 - b.x0 + 1;
      const h = b.y1 - b.y0 + 1;
      return w > side * 0.012 && w < side * 0.09 && h > side * 0.012 && h < side * 0.09 && w / h > 0.5 && w / h < 2 && b.n / (w * h) > 0.55;
    }).sort((a, b) => b.n - a.n).slice(0, 14);
    const q = squares.map(b => [(b.cx + 0.5) * f - 0.5, (b.cy + 0.5) * f - 0.5, b.n]);
    const cross = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    const tried = [];
    for (let a = 0; a < q.length; a++) for (let b = a + 1; b < q.length; b++) for (let c = b + 1; c < q.length; c++) for (let d = c + 1; d < q.length; d++) {
      const set = [q[a], q[b], q[c], q[d]];
      if (set[0][2] > set[3][2] * 4) continue;
      const mx = (set[0][0] + set[1][0] + set[2][0] + set[3][0]) / 4;
      const my = (set[0][1] + set[1][1] + set[2][1] + set[3][1]) / 4;
      set.sort((p, r) => Math.atan2(p[1] - my, p[0] - mx) - Math.atan2(r[1] - my, r[0] - mx));
      const turn = set.map((p, i) => cross(p, set[(i + 1) % 4], set[(i + 2) % 4]));
      if (turn.some(t => t <= 0)) continue;
      tried.push({ set, area: turn[0] + turn[2] });
    }
    tried.sort((a, b) => b.area - a.area);
    for (const { set } of tried) {
      for (let r = 0; r < 4; r++) {
        const map = mapping(CORNERS, [0, 1, 2, 3].map(i => set[(i + r) % 4]));
        if (!map) continue;
        const v = Array.from({ length: 48 }, (_, i) => {
          const b = stripAt(i);
          let sum = 0;
          for (const dy of [0.3, 0.5, 0.7]) for (const dx of [0.3, 0.5, 0.7]) sum += at(im, ...map(b.x + dx * b.w, b.y + dy * b.h));
          return sum / 9;
        });
        const limit = (v[0] + v[1] + v[2] + v[3]) / 4;
        if (v[1] - v[0] < 25) continue;
        const head = readStrip(v.map(x => (x < limit ? 1 : 0)));
        if (head) return { head, map, seen: squares.length };
      }
    }
    return { head: null, seen: squares.length };
  }

  const K = 8; // pixels to the millimetre on the straightened page
  function straighten(im, map) {
    const w = W * K;
    const h = H * K;
    const px = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) px[y * w + x] = at(im, ...map((x + 0.5) / K, (y + 0.5) / K));
    return { px, w, h };
  }

  // ---------- One digit ----------
  /** The network's input: cut to the ink, longest side 20, centre of mass in the middle of 28 x 28 (as in training). */
  function norm(a, w, h) {
    let x0 = w, y0 = h, x1 = -1, y1 = -1, n = 0;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (a[y * w + x] > 60) {
          n++;
          if (x < x0) x0 = x;
          if (x > x1) x1 = x;
          if (y < y0) y0 = y;
          if (y > y1) y1 = y;
        }
      }
    }
    if (n < 4) return null;
    const cw = x1 - x0 + 1;
    const ch = y1 - y0 + 1;
    let c = new Float32Array(cw * ch);
    for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) c[y * cw + x] = a[(y + y0) * w + x + x0];
    const k = 20 / Math.max(cw, ch);
    if (k < 1) {
      const s = 0.4 / k;
      const r = Math.floor(4 * s + 0.5);
      const g = Array.from({ length: 2 * r + 1 }, (_, i) => Math.exp(-((i - r) ** 2) / (2 * s * s)));
      const all = g.reduce((p, q) => p + q, 0);
      // Edges are mirrored, as scipy does
      const fold = (i, m) => { const p = 2 * m; i = ((i % p) + p) % p; return i < m ? i : p - 1 - i; };
      const t = new Float32Array(cw * ch);
      for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) { let v = 0; for (let i = -r; i <= r; i++) v += c[fold(y + i, ch) * cw + x] * g[i + r]; t[y * cw + x] = v / all; }
      c = new Float32Array(cw * ch);
      for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) { let v = 0; for (let i = -r; i <= r; i++) v += t[y * cw + fold(x + i, cw)] * g[i + r]; c[y * cw + x] = v / all; }
    }
    const even = v => { const f = Math.floor(v); return v - f === 0.5 ? f + (f % 2) : Math.round(v); }; // as Python rounds
    const nh = Math.max(1, even(ch * k));
    const nw = Math.max(1, even(cw * k));
    const b = new Float32Array(nw * nh);
    let max = 1;
    const lim = (v, m) => Math.min(m, Math.max(0, v));
    for (let y = 0; y < nh; y++) {
      for (let x = 0; x < nw; x++) {
        const u = lim((x + 0.5) / k - 0.5, cw - 1);
        const v = lim((y + 0.5) / k - 0.5, ch - 1);
        const i = Math.floor(u), j = Math.floor(v), i2 = Math.min(cw - 1, i + 1), j2 = Math.min(ch - 1, j + 1);
        const val = (c[j * cw + i] * (1 - u + i) + c[j * cw + i2] * (u - i)) * (1 - v + j) + (c[j2 * cw + i] * (1 - u + i) + c[j2 * cw + i2] * (u - i)) * (v - j);
        b[y * nw + x] = val;
        if (val > max) max = val;
      }
    }
    let t = 0, cx = 0, cy = 0;
    for (let i = 0; i < b.length; i++) { b[i] /= max; t += b[i]; cx += b[i] * (i % nw); cy += b[i] * Math.floor(i / nw); }
    const ox = lim(even(13.5 - cx / t), 28 - nw);
    const oy = lim(even(13.5 - cy / t), 28 - nh);
    const o = new Float32Array(784);
    for (let y = 0; y < nh; y++) for (let x = 0; x < nw; x++) o[(y + oy) * 28 + x + ox] = b[y * nw + x];
    return o;
  }

  /** The digit network. data: { layers: [{ shape, scale: [..], w: base64 of int8, b: [..] }] } */
  function network(data) {
    const un64 = typeof atob === 'function' ? atob : t => Buffer.from(t, 'base64').toString('latin1');
    const L = data.layers.map(l => {
      const raw = un64(l.w);
      const out = l.shape[l.shape.length - 1];
      return { shape: l.shape, b: l.b, w: Float32Array.from(raw, (c, i) => ((c.charCodeAt(0) << 24) >> 24) * l.scale[i % out]) };
    });
    const conv = (x, n, ci, l) => {
      const co = l.shape[3];
      const m = n - 2;
      const y = new Float32Array(m * m * co);
      for (let r = 0; r < m; r++) {
        for (let c = 0; c < m; c++) {
          const o = (r * m + c) * co;
          for (let k = 0; k < co; k++) y[o + k] = l.b[k];
          for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) for (let p = 0; p < ci; p++) {
            const v = x[((r + i) * n + c + j) * ci + p];
            if (!v) continue;
            const q = ((i * 3 + j) * ci + p) * co;
            for (let k = 0; k < co; k++) y[o + k] += v * l.w[q + k];
          }
          for (let k = 0; k < co; k++) if (y[o + k] < 0) y[o + k] = 0;
        }
      }
      return y;
    };
    const pool = (x, n, c) => {
      const m = n >> 1;
      const y = new Float32Array(m * m * c);
      for (let r = 0; r < m; r++) for (let q = 0; q < m; q++) for (let k = 0; k < c; k++) {
        const p = i => x[i * c + k];
        y[(r * m + q) * c + k] = Math.max(p(2 * r * n + 2 * q), p(2 * r * n + 2 * q + 1), p((2 * r + 1) * n + 2 * q), p((2 * r + 1) * n + 2 * q + 1));
      }
      return y;
    };
    const dense = (x, l) => {
      const n = l.shape[1];
      const y = Float32Array.from(l.b);
      for (let i = 0; i < x.length; i++) if (x[i]) for (let k = 0; k < n; k++) y[k] += x[i] * l.w[i * n + k];
      return y;
    };
    /** { digit, sure }: sure is the share of certainty, 0 to 1 */
    return input => {
      let x = pool(conv(conv(input, 28, 1, L[0]), 26, 16, L[1]), 24, 16);
      x = pool(conv(conv(x, 12, 16, L[2]), 10, 32, L[3]), 8, 32);
      const y = dense(dense(x, L[4]).map(v => Math.max(0, v)), L[5]);
      const max = Math.max(...y);
      const e = Array.from(y, v => Math.exp(v - max));
      return { digit: y.indexOf(max), sure: 1 / e.reduce((a, b) => a + b, 0) };
    };
  }

  // ---------- Reading a page ----------
  const SURE = 0.95;
  /**
   * im: the photo in grey. want: { shg, members } of the open cash book. net: network(...).
   * Returns null when it is not a form at all, or { error }, or { head, other, values, crop }.
   * values: [{ key, member, value: '1250' | true, unsure, box (mm, on the straightened page) }]
   */
  function read(im, want, net) {
    const hit = find(im);
    if (!hit.head) return null;
    const { head } = hit;
    const pg = straighten(im, hit.map);
    const bg = paper(pg, 5 * K);
    // 0 for paper and the light grey print, 255 for ink
    const ink = (x, y) => {
      if (x < 0 || y < 0 || x >= pg.w || y >= pg.h) return 0;
      const v = pg.px[y * pg.w + x] / bg(x, y);
      return Math.max(0, Math.min(255, (0.7 - v) * 255 / 0.3));
    };
    const probe = design({ type: head.type, ym: head.ym, members: Array.from({ length: PER_PAGE }, (_, i) => ({ id: i, n: 'x' })) });

    // Bent paper: where does each row's black square really stand?
    const spot = (x, y) => {
      let n = 0, sx = 0, sy = 0;
      const r = 3.4 * K;
      const cx = x * K;
      const cy = y * K;
      const w = Math.round(2 * r);
      const on = new Uint8Array(w * w);
      for (let j = 0; j < w; j++) for (let i = 0; i < w; i++) on[j * w + i] = ink(Math.round(cx - r + i), Math.round(cy - r + j)) > 150 ? 1 : 0;
      blobs(on, w, w, MARK * MARK * K * K * 0.45).forEach(b => {
        const bw = b.x1 - b.x0 + 1;
        const bh = b.y1 - b.y0 + 1;
        if (b.n > n && b.n / (bw * bh) > 0.7 && bw < MARK * K * 1.6 && bh < MARK * K * 1.6) { n = b.n; sx = b.cx; sy = b.cy; }
      });
      return n ? { dx: (cx - r + sx - cx) / K, dy: (cy - r + sy - cy) / K } : null;
    };
    const values = [];
    const foreign = [];
    probe.rows.forEach((row, ri) => {
      const found = row.marks.map(x => ({ x, at: spot(x, row.y) })).filter(m => m.at);
      if (!found.length) return; // no such row on this page
      const shift = x => {
        let a = found[0];
        let b = found[found.length - 1];
        found.forEach(m => { if (m.x <= x && m.x > a.x) a = m; if (m.x >= x && m.x < b.x) b = m; });
        const t = b.x > a.x ? Math.max(0, Math.min(1, (x - a.x) / (b.x - a.x))) : 0;
        return { dx: a.at.dx + (b.at.dx - a.at.dx) * t, dy: a.at.dy + (b.at.dy - a.at.dy) * t };
      };
      const place = b => { const s = shift(b.x + b.w / 2); return { x: b.x + s.dx, y: b.y + s.dy, w: b.w, h: b.h }; };

      let member = null;
      if (row.id) {
        const bits = row.id.map(b0 => {
          const b = place(b0);
          let sum = 0;
          for (const j of [0.3, 0.5, 0.7]) for (const i of [0.3, 0.5, 0.7]) sum += ink(Math.round((b.x + i * b.w) * K), Math.round((b.y + j * b.h) * K));
          return sum / 9 > 110 ? 1 : 0;
        });
        if (!bits[0] && found.length < 3) return;
        const code = bits.slice(1, 16);
        const good = bits[0] && code.reduce((a, b) => a ^ b, 1) === bits[16];
        const m = good && want.members.find(x => x.id === toNum(code.slice(0, 10)));
        if (m && hash(nameOf(m), 5) === toNum(code.slice(10))) member = m;
      }

      probe.fields.filter(f => f.row === ri).forEach(f => {
        const boxes = f.boxes.map(place);
        const first = boxes[0];
        const last = boxes[boxes.length - 1];
        const area = { x: first.x - 1, y: first.y - 1, w: last.x + last.w - first.x + 2, h: first.h + 2 };
        const { marks, odd } = digitsIn(boxes);
        if (!marks.some(Boolean)) return;
        const out = { key: f.key, row: ri, member, value: '', unsure: odd, box: area };
        if (f.kind === 'tick') out.value = true;
        else {
          let gap = false;
          marks.forEach((m, i) => {
            if (!m) { gap = gap || (!!out.value && marks.slice(i).some(Boolean)); return; }
            const r = net(m);
            out.value += r.digit;
            if (r.sure < SURE) out.unsure = true;
          });
          if (gap) out.unsure = true;
          // No such day in this month
          if (/d$/.test(f.key) && !ScanPlace.validDate(`${head.ym}-${out.value.padStart(2, '0')}`)) out.unsure = true;
        }
        if (row.id && !member) foreign.push(ri);
        values.push(out);
      });
    });

    /**
     * The ink of each box as network input, null for an empty box. People write over the edges, so ink
     * goes to the box where most of it is. Digits that touch each other are cut at the edge between them.
     * `odd` is true when that was needed or when some ink could not be used.
     */
    function digitsIn(boxes) {
      const more = 1.3;
      const n = boxes.length;
      const top = Math.min(...boxes.map(b => b.y)) - more;
      const left = boxes[0].x - more;
      const w = Math.round((boxes[n - 1].x + boxes[n - 1].w + more - left) * K);
      const h = Math.round((Math.max(...boxes.map(b => b.y + b.h)) + more - top) * K);
      const x0 = Math.round(left * K);
      const y0 = Math.round(top * K);
      const a = new Float32Array(w * h);
      const on = new Uint8Array(w * h);
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const v = ink(x0 + x, y0 + y); a[y * w + x] = v; on[y * w + x] = v > 60 ? 1 : 0; }
      const edge = boxes.map(b => (b.x - left) * K).concat((boxes[n - 1].x + boxes[n - 1].w - left) * K);
      const wide = edge[1] - edge[0];
      const own = new Int8Array(w * h).fill(-1);
      const size = new Array(n).fill(0);
      const boxOf = x => { let i = 0; while (i < n - 1 && x >= edge[i + 1]) i++; return i; };
      const e = more * K;
      let odd = false;
      blobs(on, w, h, -1).forEach(q => {
        if (q.n < 10) return;
        if (q.cy < e * 0.8 || q.cy > h - e * 0.8 || q.cx < e * 0.5 || q.cx > w - e * 0.5) return; // print or another field
        const per = new Array(n).fill(0);
        q.at.forEach(p => { per[boxOf(p % w)]++; });
        const first = boxOf(q.x0);
        const last = boxOf(q.x1);
        // Reaches well into two boxes, and is wider than one digit
        const cut = last > first && q.x1 - q.x0 > wide * 1.15 && per.filter(v => v > q.n * 0.2).length > 1;
        if (cut) odd = true;
        const main = per.indexOf(Math.max(...per));
        q.at.forEach(p => { const i = cut ? boxOf(p % w) : main; own[p] = i; size[i]++; });
      });
      const least = 0.012 * boxes[0].w * boxes[0].h * K * K;
      /** A second look inside a box that seems empty, for a thin or pale pen. */
      const faint = b => {
        const w1 = Math.round((b.w - 1.4) * K);
        const h1 = Math.round((b.h - 1.4) * K);
        const c = new Float32Array(w1 * h1);
        const dark = new Uint8Array(w1 * h1);
        for (let y = 0; y < h1; y++) {
          for (let x = 0; x < w1; x++) {
            const px = Math.round((b.x + 0.7) * K) + x;
            const py = Math.round((b.y + 0.7) * K) + y;
            const v = pg.px[py * pg.w + px] / bg(px, py);
            c[y * w1 + x] = Math.max(0, Math.min(255, (0.92 - v) * 255 / 0.3));
            dark[y * w1 + x] = v < 0.88 ? 1 : 0;
          }
        }
        // A stroke is one long piece; dust and paper grain are small ones.
        const piece = blobs(dark, w1, h1, 25).filter(q => Math.max(q.x1 - q.x0, q.y1 - q.y0) > 1.8 * K);
        return piece.length ? norm(c, w1, h1) : null;
      };
      const marks = boxes.map((b, i) => {
        if (size[i] < least) {
          const pale = faint(b);
          if (pale || size[i] > least * 0.4) odd = true;
          return pale;
        }
        const x1 = Math.max(0, Math.floor(edge[i] - wide * 0.6));
        const cw = Math.min(w, Math.ceil(edge[i + 1] + wide * 0.6)) - x1;
        const c = new Float32Array(cw * h);
        for (let y = 0; y < h; y++) {
          for (let x = 0; x < cw; x++) {
            const p = y * w + x + x1;
            const px = x + x1;
            if (own[p] === i) c[y * cw + x] = a[p];
            // Soft edges around the ink stay
            else if (!on[p] && ((px && own[p - 1] === i) || (px < w - 1 && own[p + 1] === i) || (y && own[p - w] === i) || (y < h - 1 && own[p + w] === i))) c[y * cw + x] = a[p];
          }
        }
        return norm(c, cw, h);
      });
      return { marks, odd };
    }

    return { head, otherShg: head.shg !== hash(want.shg, 12), foreignRows: new Set(foreign).size, values, page: pg, scale: K };
  }

  /** Turns checked values of all pages into a reading for scan-place.js. */
  function toReading(list, shg) {
    const reading = { shg_name: shg || '', members: [], months: [], not_placed: [] };
    list.forEach(({ ym, values }) => {
      let M = reading.months.find(m => m.ym === ym);
      if (!M) reading.months.push(M = { ym, figures: [], member_openings: [], savings: [], repayments: [], loans: [], entries: [] });
      const get = (key, row) => { const v = values.find(x => x.key === key && (row === undefined || x.row === row)); return v ? v.value : ''; };
      const day = v => { const d = v && Number(v) ? `${ym}-${two(Number(v))}` : ''; return ScanPlace.validDate(d) ? d : ''; };
      const note = v => (v && !day(v) ? `There is no day ${v} in this month. ` : '');
      const money = v => Number(v) || 0;
      ['opening_cash', 'opening_bank', 'closing_cash', 'closing_bank'].forEach(k => { if (get(k) !== '') M.figures.push({ figure: k, amount: money(get(k)), unsure: '' }); });
      for (let i = 0; i < 5; i++) {
        const a = money(get(`sv${i}.a`));
        if (a) M.savings.push({ date: day(get(`sv${i}.d`)), members: [], written_total: a, unsure: note(get(`sv${i}.d`)) });
      }
      KINDS.forEach(kind => [0, 1].forEach(k => {
        const p = `${kind}${k}`;
        const amount = money(get(`${p}.a`));
        if (!amount) return;
        const c = get(`${p}.c`) === true;
        const b = get(`${p}.b`) === true;
        const asks = !['cb', 'wd', 'bi'].includes(kind);
        M.entries.push({ kind, date: day(get(`${p}.d`)), amount, mode: c && !b ? 'cash' : b && !c ? 'bank' : '', details: '',
          unsure: (note(get(`${p}.d`)) + (asks && c === b ? 'Cash or bank was not clearly ticked.' : '')).trim() });
      }));
      [...new Set(values.filter(v => v.member).map(v => v.row))].forEach(row => {
        const m = values.find(v => v.row === row && v.member).member;
        const member = nameOf(m);
        if (!reading.members.some(x => x.known_id === m.id)) reading.members.push({ name: m.n || '', name_as: m.as || '', known_id: m.id, unsure: '' });
        const principal = money(get('rp', row));
        const interest = money(get('ri', row));
        const loan = money(get('la', row));
        const old = money(get('ol', row));
        if (principal || interest) M.repayments.push({ date: day(get('rd', row)), member, principal, interest, unsure: note(get('rd', row)) });
        if (loan) M.loans.push({ date: day(get('ld', row)), member, amount: loan, unsure: note(get('ld', row)) });
        if (old) M.member_openings.push({ member, amount: old, unsure: '' });
      });
    });
    reading.months = reading.months.filter(m => Object.values(m).some(v => Array.isArray(v) && v.length));
    return reading;
  }

  return { W, H, K, KINDS, design, pages, draw, find, read, toReading, network, norm, blobs };
});
