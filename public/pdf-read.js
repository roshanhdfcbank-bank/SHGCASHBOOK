/*
 * Reads a cash book PDF on the device itself: nothing is sent anywhere.
 *
 * PDFs made by this version carry their entries inside the file. PDFs made by earlier versions are
 * pictures of the pages, so the table is found on the picture and each cell is read with Tesseract.
 * Making sense of the cells is the job of pdf-book.js.
 */
const pdfRead = (() => {
  const MARK = 'SHGCB1:';
  const END = ':SHGCB1';
  const WIDTH = 2246; // the page width that the app draws; other sizes are scaled to it

  // ---------- The entries inside new PDFs ----------
  function pack(book) {
    const bytes = new TextEncoder().encode(JSON.stringify(book));
    let bin = '';
    for (let i = 0; i < bytes.length; i += 8192) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192));
    return MARK + btoa(bin) + END;
  }

  function unpack(raw) {
    const from = raw.indexOf(MARK);
    const to = raw.indexOf(END, from + 1);
    if (from < 0 || to < 0) return null;
    try {
      const bin = atob(raw.slice(from + MARK.length, to));
      const book = JSON.parse(new TextDecoder().decode(Uint8Array.from(bin, c => c.charCodeAt(0))));
      return book && Array.isArray(book.mem) && book.months && typeof book.months === 'object' ? book : null;
    } catch (e) { return null; }
  }

  // ---------- Pages as pictures ----------
  function latin1(bytes) {
    let out = '';
    for (let i = 0; i < bytes.length; i += 8192) out += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192));
    return out;
  }

  /** The app's own PDFs hold one JPEG per page. Taking it as it is loses nothing and needs no PDF engine. */
  function ownPictures(bytes, raw) {
    if (!/\/Producer \(jsPDF/.test(raw)) return [];
    const out = [];
    const re = /<<([^<>]*\/Subtype \/Image[^<>]*)>>\s*stream\r?\n/g;
    for (let m = re.exec(raw); m; m = re.exec(raw)) {
      const len = /\/Length (\d+)/.exec(m[1]);
      if (!len || !/\/Filter \/DCTDecode/.test(m[1])) return [];
      out.push(new Blob([bytes.subarray(re.lastIndex, re.lastIndex + Number(len[1]))], { type: 'image/jpeg' }));
      re.lastIndex += Number(len[1]);
    }
    const pages = (raw.match(/\/Type \/Page\b(?!s)/g) || []).length;
    return out.length === pages ? out : [];
  }

  function canvasOf(w, h) {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const g = c.getContext('2d', { willReadFrequently: true });
    g.fillStyle = '#fff';
    g.fillRect(0, 0, w, h);
    return [c, g];
  }

  async function fromPicture(blob) {
    const url = URL.createObjectURL(blob);
    try {
      const img = new Image();
      await new Promise((ok, no) => { img.onload = ok; img.onerror = () => no(new Error('unreadable')); img.src = url; });
      const [c, g] = canvasOf(WIDTH, Math.round(img.naturalHeight * WIDTH / img.naturalWidth));
      g.drawImage(img, 0, 0, c.width, c.height);
      return c;
    } finally { URL.revokeObjectURL(url); }
  }

  /** Any other PDF, for example one saved again by a print or compress tool. */
  async function* drawnPages(bytes) {
    const base = new URL('lib/', document.baseURI).href;
    const pdfjs = await import(base + 'pdf.min.mjs');
    pdfjs.GlobalWorkerOptions.workerSrc = base + 'pdf.worker.min.mjs';
    const loading = pdfjs.getDocument({ data: bytes, isEvalSupported: false });
    try {
      const doc = await loading.promise;
      for (let i = 1; i <= doc.numPages; i++) {
        const page = await doc.getPage(i);
        const size = page.getViewport({ scale: 1 });
        const viewport = page.getViewport({ scale: WIDTH / size.width });
        const [c, g] = canvasOf(Math.round(viewport.width), Math.round(viewport.height));
        await page.render({ canvasContext: g, viewport }).promise;
        yield { canvas: c, count: doc.numPages };
      }
    } finally { loading.destroy(); }
  }

  // ---------- Finding the table ----------
  function gray(canvas) {
    const { width: w, height: h } = canvas;
    const d = canvas.getContext('2d').getImageData(0, 0, w, h).data;
    const px = new Uint8Array(w * h);
    for (let i = 0, j = 0; i < px.length; i++, j += 4) px[i] = (d[j] * 77 + d[j + 1] * 150 + d[j + 2] * 29) >> 8;
    return { px, w, h };
  }

  /** Centres of runs of true values, with their first and last positions. */
  function runs(from, to, test) {
    const out = [];
    let start = -1;
    for (let i = from; i <= to; i++) {
      const on = i < to && test(i);
      if (on && start < 0) start = i;
      if (!on && start >= 0) { out.push({ a: start, b: i - 1 }); start = -1; }
    }
    return out;
  }

  const LINE = 190; // printed lines and letters are darker than this, all backgrounds are lighter
  function across(im, x0, x1, y0, y1, share) {
    return runs(y0, y1, y => {
      let n = 0;
      for (let x = x0; x < x1; x++) if (im.px[y * im.w + x] < LINE) n++;
      return n >= share * (x1 - x0);
    });
  }
  function down(im, x0, x1, y0, y1, share, level = LINE) {
    return runs(x0, x1, x => {
      let n = 0;
      for (let y = y0; y < y1; y++) if (im.px[y * im.w + x] < level) n++;
      return n >= share * (y1 - y0);
    });
  }
  const gaps = (lines, min) => lines.slice(1)
    .map((l, i) => ({ a: lines[i].b + 1, b: l.a - 1 })).filter(g => g.b - g.a >= min);

  /** Cells of one half of the page: rows of six boxes [date, text, folio, cash, bank, total]. */
  function halfTable(im, x0, x1) {
    const mid = across(im, Math.round(x0 + (x1 - x0) * 0.15), Math.round(x0 + (x1 - x0) * 0.85), 0, im.h, 0.93);
    // The table is the first stretch of evenly spaced lines. The members' box starts after a wider step.
    let best = [];
    for (const l of mid) {
      const step = best.length ? l.a - best[best.length - 1].a : 0;
      if (best.length && (step < 34 || step > 47)) {
        if (best.length >= 6) break;
        best = [];
      }
      best.push(l);
    }
    if (best.length < 6) return null;
    const sides = down(im, x0, x1, best[0].b + 3, best[5].a - 3, 0.8);
    const cols = gaps(sides, 20);
    if (cols.length !== 6) return null;
    // On a full page the members' box follows closely. It does not have the column lines of the table.
    const inner = sides.slice(1, -1).map(l => Math.round((l.a + l.b) / 2));
    const inTable = (a, b) => inner.every(x => down(im, x - 2, x + 3, a, b, 0.8).length);
    const end = best.findIndex((l, i) => i > 5 && !inTable(best[i - 1].b + 4, l.a - 4));
    if (end > 0) best = best.slice(0, end);
    const rows = gaps(best, 20).map(r => cols.map(c => ({ x: c.a + 1, y: r.a + 1, w: c.b - c.a - 1, h: r.b - r.a - 1 })));
    return { rows: rows.slice(1), bottom: best[best.length - 1].b }; // the first row is the heading
  }

  /** The box with every member's outstanding loan, on the last page of a month. */
  function memberBox(im, x0, x1, top) {
    const lines = across(im, x0 + 20, x1 - 20, top + 10, im.h - 10, 0.93);
    if (lines.length < 4) return null;
    const bands = gaps(lines, 20);
    if (bands.length < 3) return null;
    const box = (a, b, r) => ({ x: a, y: r.a + 2, w: b - a, h: r.b - r.a - 3 });
    const grid = bands.slice(1, -1);
    const sides = down(im, x0 - 6, x1 + 6, grid[0].a, grid[0].b, 0.9);
    const cols = gaps(sides, 200);
    if (cols.length !== 4) return null;
    const head = bands[0];
    const last = bands[bands.length - 1];
    const w = x1 - x0;
    return {
      date: box(Math.round(x1 - w * 0.12), x1 - 6, head),
      members: grid.flatMap(r => cols.map(c => box(c.a + 3, c.b - 2, r))),
      total: box(Math.round(x1 - w * 0.2), x1 - 6, last)
    };
  }

  /** The part of a box that has print in it, or null when the box is empty. */
  function ink(im, box, level = 150) {
    let x0 = 1e9, x1 = -1, y0 = 1e9, y1 = -1, n = 0;
    for (let y = box.y; y < box.y + box.h; y++) {
      for (let x = box.x; x < box.x + box.w; x++) {
        if (im.px[y * im.w + x] < level) {
          n++;
          if (x < x0) x0 = x;
          if (x > x1) x1 = x;
          if (y < y0) y0 = y;
          if (y > y1) y1 = y;
        }
      }
    }
    return n < 6 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
  }

  /** Pieces of print in a box, separated by blank columns at least `gap` wide. */
  function pieces(im, box, gap) {
    const cols = runs(box.x, box.x + box.w, x => {
      for (let y = box.y; y < box.y + box.h; y++) if (im.px[y * im.w + x] < 170) return true;
      return false;
    });
    const out = [];
    cols.forEach(c => {
      const last = out[out.length - 1];
      if (last && c.a - last.b <= gap) last.b = c.b;
      else out.push({ ...c });
    });
    return out.map(c => ({ x: c.a, y: box.y, w: c.b - c.a + 1, h: box.h }));
  }

  /** The app marks wrong entries with a solid red "MISMATCH" label in front of the text. */
  function afterBadge(im, cell) {
    const p = pieces(im, cell, 1)[0];
    if (!p || p.w < 60) return cell;
    const box = ink(im, p, 170);
    let n = 0;
    for (let y = box.y; y < box.y + box.h; y++) for (let x = box.x; x < box.x + box.w; x++) if (im.px[y * im.w + x] < 150) n++;
    const cut = p.x + p.w + 2 - cell.x;
    return n > box.w * box.h * 0.6 ? { x: cell.x + cut, y: cell.y, w: cell.w - cut, h: cell.h } : cell;
  }

  function layout(im) {
    // The two halves are separated by a tall line in the middle, darker than the table's own lines.
    const centre = down(im, Math.round(im.w * 0.45), Math.round(im.w * 0.55), Math.round(im.h * 0.15), Math.round(im.h * 0.6), 0.95, 75);
    if (!centre.length) return null;
    const left = halfTable(im, 10, centre[0].a - 3);
    const right = halfTable(im, centre[centre.length - 1].b + 4, im.w - 10);
    if (!left || !right) return null;
    const firstCell = left.rows[0][0];
    const lastCell = right.rows[0][5];
    return {
      R: left.rows,
      P: right.rows,
      box: memberBox(im, firstCell.x, lastCell.x + lastCell.w, Math.max(left.bottom, right.bottom)),
      title: { x: Math.round(im.w * 0.05), y: Math.round(im.h * 0.018), w: Math.round(im.w * 0.9), h: Math.round(im.h * 0.0335) },
      heading: { x: centre[centre.length - 1].b + 4, y: Math.round(im.h * 0.085), w: Math.round(im.w * 0.2), h: Math.round(im.h * 0.021) }
    };
  }

  // ---------- Reading ----------
  /** Copies boxes under each other on white paper, so that many small cells are read in one go. */
  function sheet(canvas, boxes, scale) {
    const pad = 14 * scale;
    const w = Math.max(...boxes.map(b => b.w)) * scale + pad * 2;
    const tops = [];
    let y = pad;
    boxes.forEach(b => { tops.push(y); y += b.h * scale + pad * 1.6; });
    const [c, g] = canvasOf(Math.ceil(w), Math.ceil(y));
    g.imageSmoothingQuality = 'high';
    boxes.forEach((b, i) => g.drawImage(canvas, b.x, b.y, b.w, b.h, pad, tops[i], b.w * scale, b.h * scale));
    // Black print on white paper, whatever the colours of the page were.
    const d = g.getImageData(0, 0, c.width, c.height);
    for (let i = 0; i < d.data.length; i += 4) {
      const v = (d.data[i] * 77 + d.data[i + 1] * 150 + d.data[i + 2] * 29) >> 8;
      const k = Math.max(0, Math.min(255, (v - 60) * 255 / 135));
      d.data[i] = d.data[i + 1] = d.data[i + 2] = k;
    }
    g.putImageData(d, 0, 0);
    return { canvas: c, mid: boxes.map((b, i) => tops[i] + b.h * scale / 2), half: boxes.map(b => (b.h * scale + pad * 1.6) / 2) };
  }

  async function readBoxes(worker, canvas, boxes, scale = 2) {
    const out = boxes.map(() => '');
    for (let from = 0; from < boxes.length; from += 40) {
      const part = boxes.slice(from, from + 40);
      const sh = sheet(canvas, part, scale);
      const res = await worker.recognize(sh.canvas, {}, { text: false, tsv: true });
      const words = part.map(() => []);
      (res.data.tsv || '').split('\n').forEach(l => {
        const [level, , , , , , x, top, , h, , text] = l.split('\t');
        if (level !== '5' || !text || !text.trim()) return;
        const y = Number(top) + h / 2;
        const i = sh.mid.findIndex((m, k) => Math.abs(m - y) <= sh.half[k]);
        if (i >= 0) words[i].push({ x: Number(x), text: text.trim() });
      });
      words.forEach((list, i) => {
        out[from + i] = list.sort((a, b) => a.x - b.x).map(w => w.text).join(' ').trim();
      });
      sh.canvas.width = sh.canvas.height = 0; // iPhones keep little memory for canvases
    }
    return out;
  }

  function hasSimd() {
    try {
      return WebAssembly.validate(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11]));
    } catch (e) { return false; }
  }

  /** The core without SIMD is version 5.1.1: browsers without SIMD often lack what version 7 needs too. */
  async function makeWorker(langs, params) {
    if (!window.Tesseract) {
      await new Promise((ok, no) => {
        const sc = document.createElement('script');
        sc.src = 'lib/ocr/tesseract.min.js';
        sc.onload = ok;
        sc.onerror = () => { sc.remove(); no(new Error('engine')); };
        document.head.appendChild(sc);
      });
    }
    const base = new URL('lib/ocr/', document.baseURI).href;
    // Tesseract reports a failed start only here, and would leave us waiting for ever.
    let fail;
    const failed = new Promise((ok, no) => { fail = no; });
    failed.catch(() => {});
    const w = await Promise.race([failed, window.Tesseract.createWorker(langs, 1, {
      workerPath: base + 'worker.min.js',
      corePath: base + (hasSimd() ? 'tesseract-core-simd-lstm.wasm.js' : 'tesseract-core-lstm.wasm.js'),
      langPath: base.replace(/\/$/, ''),
      gzip: false,
      cacheMethod: 'none',
      workerBlobURL: false,
      errorHandler: e => { console.error('Tesseract:', String(e)); fail(new Error('engine')); }
    })]);
    await w.setParameters({ tessedit_pageseg_mode: '6', user_defined_dpi: '300', ...params });
    return w;
  }

  /** "4250.00" in paise. The app always prints two decimals, so a lost dot can be put back. */
  function amount(t) {
    const m = /^(-?)(\d+)\.?(\d\d)$/.exec(String(t).replace(/[\s,]/g, ''));
    return m ? (m[1] ? -1 : 1) * (Number(m[2]) * 100 + Number(m[3])) : NaN;
  }
  /** "05/04/26" as 2026-04-05, or '' */
  function date(t) {
    const m = /^(\d\d)\/?(\d\d)\/?(\d\d)$/.exec(String(t).replace(/\s/g, ''));
    if (!m) return '';
    const iso = `20${m[3]}-${m[2]}-${m[1]}`;
    return ScanPlace.validDate(iso) ? iso : '';
  }

  /** Reads twice at different sizes. Where the two differ, a third reading decides. */
  async function sure(worker, canvas, boxes, parse) {
    const a = (await readBoxes(worker, canvas, boxes, 2)).map(parse);
    const b = (await readBoxes(worker, canvas, boxes, 2.6)).map(parse);
    const bad = v => v === '' || Number.isNaN(v);
    const open = boxes.map((_, i) => i).filter(i => bad(a[i]) || a[i] !== b[i]);
    if (open.length) {
      const c = (await readBoxes(worker, canvas, open.map(i => boxes[i]), 3.3)).map(parse);
      open.forEach((i, k) => {
        if (!bad(c[k]) && (c[k] === a[i] || c[k] === b[i])) a[i] = c[k];
        else if (bad(a[i])) a[i] = bad(b[i]) ? c[k] : b[i];
      });
    }
    return a;
  }

  const picture = (canvas, box) => {
    const [c, g] = canvasOf(box.w + 12, box.h + 4);
    g.drawImage(canvas, box.x - 6, box.y - 2, c.width, c.height, 0, 0, c.width, c.height);
    return c.toDataURL('image/png');
  };

  /** One page as plain values. Amounts are paise; null is an empty cell and NaN one that cannot be read. */
  async function readPage(canvas, workers) {
    const im = gray(canvas);
    const at = layout(im);
    if (!at) return null;
    const digits = await workers.digits();
    const isEnglish = /PAY|MENT|YMEN/i.test((await readBoxes(await workers.words('eng'), canvas, [at.heading]))[0]);
    const words = await workers.words(isEnglish ? 'eng' : 'asm');

    const page = { assamese: !isEnglish, title: '', R: [], P: [], box: null };
    const nums = [], dates = [], texts = [], names = [];
    const want = (list, box, put) => { const i = box && ink(im, box); if (i) list.push({ box: grow(i, im), put }); return !!i; };
    ['R', 'P'].forEach(side => at[side].forEach(cells => {
      const row = { date: null, text: '', cash: null, bank: null, total: null, picture: '', cell: cells[1] };
      let any = want(dates, cells[0], v => { row.date = v; });
      any = want(texts, afterBadge(im, cells[1]), v => { row.text = v; }) || any;
      if (any && ink(im, cells[1])) row.picture = picture(canvas, ink(im, cells[1]));
      ['cash', 'bank', 'total'].forEach((k, i) => { any = want(nums, cells[3 + i], v => { row[k] = v; }) || any; });
      if (any) page[side].push(row);
    }));
    if (at.box) {
      page.box = { date: '', members: [], total: NaN };
      want(dates, at.box.date, v => { page.box.date = v; });
      // The rupee sign can be taken for a digit, so it is cut off. When it touches the first digit, its
      // usual width shows where to cut.
      const start = box => { const p = pieces(im, box, 24); return p[p.length - 1]; };
      const sign = box => pieces(im, box, 1)[0].w;
      const cells = at.box.members.map(c => (pieces(im, c, 24).length > 1 ? start(c) : null)).filter(Boolean);
      const usual = cells.map(sign).sort((a, b) => a - b)[Math.floor(cells.length / 4)] || 11;
      const money = (box, put) => {
        const cut = Math.min(sign(box), Math.round(usual * (box.h > 34 ? 1.1 : 1))) + 1;
        want(nums, { x: box.x + cut, y: box.y, w: box.w - cut, h: box.h }, put);
      };
      money(start(at.box.total), v => { page.box.total = v; });
      at.box.members.forEach(cell => {
        const p = pieces(im, cell, 24);
        if (p.length < 2) return;
        const last = p[p.length - 1];
        const m = { text: '', again: '', amount: NaN, picture: '' };
        page.box.members.push(m);
        money(last, v => { m.amount = v; });
        const name = { x: cell.x, y: cell.y, h: cell.h, w: last.x - 8 - cell.x };
        const print = ink(im, name);
        if (print) m.picture = picture(canvas, print);
        want(texts, name, v => { m.text = v; });
        want(names, name, v => { m.again = v; });
      });
    }
    want(texts, at.title, v => { page.title = v; });

    (await sure(digits, canvas, nums.map(x => x.box), amount)).forEach((v, i) => { nums[i].value = v; nums[i].put(v); });
    (await sure(digits, canvas, dates.map(x => x.box), date)).forEach((v, i) => dates[i].put(v));
    (await readBoxes(words, canvas, texts.map(x => x.box))).forEach((v, i) => texts[i].put(v));
    if (names.length) (await readBoxes(words, canvas, names.map(x => x.box), 3)).forEach((v, i) => names[i].put(v));
    await splitAgain(canvas, im, digits, page, nums);
    page.R.concat(page.P).forEach(r => { delete r.cell; });
    return page;
  }

  /**
   * Repayment lines read "Name: Prin. 1000.00 + Int. 100.00". In some old Assamese pages the letters are
   * printed over the first digits. For days that do not add up, each amount is read again from its right
   * end with one more digit at a time. pdf-book.js then picks the readings that match the day's total.
   */
  async function splitAgain(canvas, im, digits, page, nums) {
    const jobs = [];
    // How wide one digit is, from amounts already read. The lines are printed a little smaller.
    const widths = nums.filter(n => n.value > 0)
      .map(n => (n.box.w - 4) / (String(n.value).length + 0.5)).sort((a, b) => a - b);
    const digit = (widths[Math.floor(widths.length / 2)] || 10.5) * 9.5 / 10.5;
    PdfBook.days(page.R).filter(d => !d.ok).forEach(d => d.lines.forEach(row => {
      const parts = pieces(im, row.cell, 3);
      const plus = parts.findIndex((p, i) => {
        const k = i && i < parts.length - 1 && ink(im, p);
        return k && k.w <= 13 && k.h <= 13 && k.w >= 6 && k.h >= 6 && Math.abs(k.w - k.h) <= 3;
      });
      if (plus < 1) return;
      row.cands = { p: [], i: [] };
      [['p', parts[plus - 1]], ['i', parts[parts.length - 1]]].forEach(([key, part]) => {
        const end = part.x + part.w;
        for (let n = 1; n <= 6; n++) {
          const w = Math.round((n + 2.5) * digit) + 1;
          if (end - w < row.cell.x) break;
          jobs.push({ n, list: row.cands[key], box: { x: end - w, y: row.cell.y, w: w + 2, h: row.cell.h } });
        }
      });
    }));
    if (!jobs.length) return;
    for (const scale of [2, 3]) {
      (await readBoxes(digits, canvas, jobs.map(j => j.box), scale)).forEach((t, i) => {
        const v = amount(t.replace(/^[./-]+/, ''));
        const { n, list } = jobs[i];
        // "0.00" with another digit in front of it is only the end of a larger amount.
        if (n === 2 && /\d0\.00$/.test(t)) list.splice(0, list.length, ...list.filter(x => x));
        if (!Number.isNaN(v) && String(Math.floor(v / 100)).length === n && !list.includes(v)) list.push(v);
      });
    }
  }
  const grow = (b, im) => {
    const x = Math.max(0, b.x - 2), y = Math.max(0, b.y - 2);
    return { x, y, w: Math.min(im.w - x, b.w + 4), h: Math.min(im.h - y, b.h + 4) };
  };

  /**
   * Returns { book } for a PDF that carries its entries, { pages } for one read from its pictures,
   * or { photos } (canvases) when the pages are not cash book pages of this app.
   */
  async function read(file, progress) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const raw = latin1(bytes);
    if (!raw.slice(0, 1024).includes('%PDF-')) throw new Error('notpdf');
    const book = unpack(raw);
    if (book) return { book };

    const made = {};
    const once = (k, fn) => made[k] || (made[k] = fn());
    const workers = {
      digits: () => once('digits', () => makeWorker('eng', { tessedit_char_whitelist: '0123456789./-' })),
      words: l => once(l, () => makeWorker(l === 'eng' ? 'eng' : ['asm', 'eng'], {}))
    };
    const own = ownPictures(bytes, raw);
    async function* source() {
      if (!own.length) { yield* drawnPages(bytes); return; }
      for (const p of own) yield { canvas: await fromPicture(p), count: own.length };
    }
    const pages = [];
    const photos = [];
    try {
      let n = 0;
      for await (const { canvas, count } of source()) {
        progress(++n, count);
        const page = await readPage(canvas, workers);
        if (page) { pages.push(page); canvas.width = canvas.height = 0; }
        else if (photos.length < 6) photos.push(canvas);
      }
    } finally {
      Object.values(made).forEach(p => p.then(w => w.terminate(), () => {}));
    }
    return { pages, photos };
  }

  return { pack, unpack, read, amount, date, makeWorker };
})();
