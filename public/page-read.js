/* Reads photos and scans on the device: the app's paper form (paper-form.js) or, without internet, a page with a
   printed table (Tesseract and table.js). Other pages are made ready for the reading service (agent/read-photos.mjs).
   Uses pdfRead.makeWorker and saveFileBlob. */
const pageRead = (() => {
  const EDGE = 3200;
  let net = null;
  const pause = () => new Promise(ok => setTimeout(ok, 30)); // lets the screen show what is happening

  async function digits() {
    if (!net) {
      const res = await fetch('lib/digits.json');
      if (!res.ok) throw new Error('The number reader could not be loaded. Connect to the internet and try again.');
      net = PaperForm.network(await res.json());
    }
    return net;
  }

  function canvasOf(w, h) {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    return [c, c.getContext('2d', { willReadFrequently: true })];
  }

  function toCanvas(src, w, h) {
    const k = Math.min(1, EDGE / Math.max(w, h));
    const [c, g] = canvasOf(Math.max(1, Math.round(w * k)), Math.max(1, Math.round(h * k)));
    g.fillStyle = '#fff';
    g.fillRect(0, 0, c.width, c.height);
    g.drawImage(src, 0, 0, c.width, c.height);
    return c;
  }

  function gray(c) {
    const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    const px = new Uint8Array(c.width * c.height);
    for (let i = 0, j = 0; i < px.length; i++, j += 4) px[i] = (d[j] * 77 + d[j + 1] * 150 + d[j + 2] * 29) >> 8;
    return { px, w: c.width, h: c.height };
  }

  /** A grey picture as a canvas, or a part of it. */
  function picture(im, x, y, w, h) {
    x = Math.max(0, Math.round(x));
    y = Math.max(0, Math.round(y));
    w = Math.max(1, Math.min(im.w - x, Math.round(w)));
    h = Math.max(1, Math.min(im.h - y, Math.round(h)));
    const [c, g] = canvasOf(w, h);
    const d = g.createImageData(w, h);
    for (let j = 0; j < h; j++) {
      for (let i = 0; i < w; i++) {
        const p = (j * w + i) * 4;
        d.data[p] = d.data[p + 1] = d.data[p + 2] = im.px[(y + j) * im.w + x + i];
        d.data[p + 3] = 255;
      }
    }
    g.putImageData(d, 0, 0);
    return c;
  }
  const crop = (im, b) => picture(im, b.x, b.y, b.w, b.h).toDataURL('image/jpeg', 0.75);

  // ---------- The paper form ----------
  const LABELS = {
    rd: 'day repaid', rp: 'principal', ri: 'interest', ld: 'day of new loan', la: 'new loan', ol: 'old loan',
    opening_cash: 'Opening cash', opening_bank: 'Opening bank', closing_cash: 'Closing cash', closing_bank: 'Closing bank'
  };
  function label(v) {
    if (v.member) return LABELS[v.key];
    if (LABELS[v.key]) return LABELS[v.key];
    const m = /^(sv|[a-z]{2})(\d)\.(\w)$/.exec(v.key);
    const what = { d: 'day', a: 'amount', c: 'cash', b: 'bank' }[m[3]];
    return m[1] === 'sv' ? `Savings week ${+m[2] + 1}, ${what}` : `${ScanPlace.KINDS[m[1]]}, ${what}`;
  }

  function form(im, read, name) {
    if (read.foreignRows) {
      return { name, error: 'This form was printed before the member list was changed, or for another SHG. Some rows could not be matched to a member, so nothing was taken from it. Please print a new form.' };
    }
    if (!read.values.length) return { name, error: 'The boxes of this form are empty.' };
    const groups = [];
    read.values.forEach(v => {
      const title = v.member ? v.member.n || v.member.as : /^(sv|opening|closing)/.test(v.key) ? 'Savings and balances' : 'Other money in and out';
      let g = groups.find(x => x.title === title);
      if (!g) groups.push(g = { title, items: [] });
      const b = v.box;
      const k = read.scale;
      g.items.push({ v, label: label(v), img: crop(read.page, { x: b.x * k, y: b.y * k, w: b.w * k, h: b.h * k }) });
    });
    return { name, kind: 'form', ym: read.head.ym, otherShg: read.otherShg, values: read.values, groups };
  }

  // ---------- A page with a printed table ----------
  /** Even light, straight lines of text, and no table lines. Returns { canvas, rules }. */
  function clean(im) {
    const { w, h } = im;
    const B = 32;
    const bw = Math.ceil(w / B);
    const bh = Math.ceil(h / B);
    const light = new Uint8Array(bw * bh);
    for (let by = 0; by < bh; by++) {
      for (let bx = 0; bx < bw; bx++) {
        let max = 0;
        for (let y = by * B; y < Math.min(h, by * B + B); y += 3) for (let x = bx * B; x < Math.min(w, bx * B + B); x += 3) max = Math.max(max, im.px[y * w + x]);
        light[by * bw + bx] = max;
      }
    }
    const px = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
      const by = Math.min(bh - 1, Math.floor(y / B));
      for (let x = 0; x < w; x++) {
        const v = im.px[y * w + x] / Math.max(40, light[by * bw + Math.min(bw - 1, Math.floor(x / B))]);
        px[y * w + x] = Math.max(0, Math.min(255, (v - 0.35) * 255 / 0.45));
      }
    }
    // The angle at which the lines of print are level: then their rows are darkest and the gaps lightest.
    const step = Math.max(2, Math.round(w / 700));
    const dots = [];
    for (let y = 0; y < h; y += step) for (let x = 0; x < w; x += step) if (px[y * w + x] < 110) dots.push([x, y]);
    const score = deg => {
      const t = Math.tan(deg * Math.PI / 180);
      const n = new Float32Array(Math.ceil((h + w) / step) + 2);
      const off = w / 2;
      dots.forEach(([x, y]) => { n[Math.max(0, Math.round((y - x * t + off) / step))]++; });
      return n.reduce((a, v) => a + v * v, 0);
    };
    let best = 0;
    let top = score(0);
    for (let d = -8; d <= 8; d += 0.5) { const v = score(d); if (v > top * 1.01) { top = v; best = d; } }
    for (const d of [best - 0.25, best + 0.25]) { const v = score(d); if (v > top) { top = v; best = d; } }
    let flat = { px, w, h };
    if (best) {
      const src = picture(flat, 0, 0, w, h);
      const [c, g] = canvasOf(w, h);
      g.fillStyle = '#fff';
      g.fillRect(0, 0, w, h);
      g.translate(w / 2, h / 2);
      g.rotate(-best * Math.PI / 180);
      g.drawImage(src, -w / 2, -h / 2);
      flat = gray(c);
    }
    // Long dark runs are table lines: taken out, because they confuse the reader of the letters.
    const long = Math.round(w / 14);
    const p = flat.px;
    const kill = [];
    const down = new Float32Array(w);
    const run = (n, at, len) => {
      let from = -1;
      let gap = 0;
      for (let i = 0; i <= n; i++) {
        const dark = i < n && p[at(i)] < 205;
        if (dark) { if (from < 0) from = i; gap = 0; } else if (from >= 0 && (++gap > 2 || i === n)) {
          if (i - gap - from >= len) kill.push([from, i - gap, at]);
          from = -1;
          gap = 0;
        }
      }
    };
    for (let y = 0; y < h; y++) run(w, i => y * w + i, long);
    const across = kill.length;
    for (let x = 0; x < w; x++) run(h, i => i * w + x, long);
    kill.slice(across).forEach(([a, b, at]) => { down[at(0)] += b - a; });
    // With their soft edges, but not where a letter touches the line
    kill.forEach(([a, b, at], n) => {
      const side = n < across ? w : 1;
      for (let i = a; i <= b; i++) {
        const q = at(i);
        p[q] = 255;
        [q - side, q + side].forEach(z => { if (p[z] > 90) p[z] = 255; });
      }
    });
    const rules = [];
    const tallest = Math.max(...down);
    for (let x = 0; x < w; x++) {
      if (down[x] < Math.max(h * 0.06, tallest * 0.4)) continue;
      const last = rules[rules.length - 1];
      if (last && x - last.b < w * 0.008) last.b = x; else rules.push({ a: x, b: x });
    }
    return { im: flat, rules: rules.map(r => (r.a + r.b) / 2) };
  }

  async function words(worker, im) {
    const res = await worker.recognize(picture(im, 0, 0, im.w, im.h), {}, { text: false, tsv: true });
    return (res.data.tsv || '').split('\n').map(l => l.split('\t')).filter(c => c[0] === '5' && c[11] && c[11].trim())
      .map(c => ({ x: +c[6], y: +c[7], w: +c[8], h: +c[9], conf: +c[10], text: c[11].trim() }));
  }

  const HAND = 'No printed table could be read here. The app cannot read handwriting from an ordinary register. Use the paper form or the Excel form, or type the entries in the numbered tabs. If this is a printed page, take the photo again from straight above in good light.';

  async function table(im, name, worker) {
    const ready = clean(im);
    await pause();
    let rows = null;
    // Sideways and upside-down pictures get a second chance.
    const w0 = await words(worker, ready.im);
    rows = Table.fromWords(w0, ready.rules);
    let used = ready;
    if (!rows) {
      for (const turn of [90, 270, 180]) {
        const [c, g] = turn === 180 ? canvasOf(im.w, im.h) : canvasOf(im.h, im.w);
        g.translate(c.width / 2, c.height / 2);
        g.rotate(turn * Math.PI / 180);
        g.drawImage(picture(im, 0, 0, im.w, im.h), -im.w / 2, -im.h / 2);
        used = clean(gray(c));
        rows = Table.fromWords(await words(worker, used.im), used.rules);
        if (rows) break;
      }
    }
    if (!rows) return { name, error: HAND };
    const numbers = rows.filter(r => !r.head).reduce((a, r) => a.concat(r.filter(c => c && /\d/.test(c.text))), []);
    const clear = numbers.filter(c => c.conf >= 60);
    if (!numbers.length || clear.length < numbers.length * 0.5) return { name, error: HAND };
    const lines = rows.map(r => ({ cells: r, head: r.head }));
    // Every column of every row is shown. Print in a cell that gave no word is marked, so that nothing is lost unseen.
    const heads = rows.filter(r => r.head).pop();
    const mid = (a, b) => (a.box.x + a.box.w + b.box.x) / 2;
    const skipped = [];
    lines.filter(l => !l.head && l.cells.some(c => c && /\d/.test(c.text))).forEach(l => {
      const there = l.cells.filter(Boolean);
      const y0 = Math.min(...there.map(c => c.box.y));
      const y1 = Math.max(...there.map(c => c.box.y + c.box.h));
      heads.forEach((q, i) => {
        if (!q || l.cells[i]) return;
        const near = heads.filter(Boolean);
        const k = near.indexOf(q);
        let x0 = k ? mid(near[k - 1], q) : q.box.x;
        let x1 = near[k + 1] ? mid(q, near[k + 1]) : q.box.x + q.box.w;
        const c = q.box.x + q.box.w / 2;
        if (used.rules.length > 2) {
          x0 = Math.max(...used.rules.filter(x => x < c), 0) + 2;
          x1 = Math.min(...used.rules.filter(x => x > c), used.im.w) - 2;
        }
        let ink = 0;
        for (let y = y0; y < y1; y++) for (let x = Math.round(x0); x < x1; x++) if (used.im.px[y * used.im.w + x] < 100) ink++;
        l.cells[i] = { text: '', conf: 100, box: { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } };
        if (ink > (y1 - y0)) { l.cells[i].conf = 0; skipped.push({ cell: l.cells[i], x: x0, y: y0 - 6, w: x1 - x0, h: y1 - y0 + 12 }); }
      });
    });
    // Cells that the reader skipped are read once more, alone and larger. They stay marked.
    if (skipped.length) {
      await worker.setParameters({ tessedit_pageseg_mode: '7' });
      for (const q of skipped.slice(0, 60)) {
        // Only the print itself, without specks, at the size of ordinary text
        const all = gray(picture(used.im, q.x, q.y, q.w, q.h));
        const print = PaperForm.blobs(all.px.map(v => (v < 130 ? 1 : 0)), all.w, all.h, 14);
        if (!print.length) { q.cell.conf = 100; continue; }
        const [x0, y0] = [Math.min(...print.map(z => z.x0)) - 3, Math.min(...print.map(z => z.y0)) - 3];
        const [x1, y1] = [Math.max(...print.map(z => z.x1)) + 4, Math.max(...print.map(z => z.y1)) + 4];
        const src = picture(all, x0, y0, x1 - x0, y1 - y0);
        const k = 46 / src.height;
        const [c, g] = canvasOf(Math.round(src.width * k) + 60, 106);
        g.fillStyle = '#fff';
        g.fillRect(0, 0, c.width, c.height);
        g.imageSmoothingQuality = 'high';
        g.drawImage(src, 30, 30, src.width * k, 46);
        q.cell.box = { x: q.x + x0, y: q.y + y0, w: x1 - x0, h: y1 - y0 };
        q.cell.text = (await words(worker, gray(c))).map(x => x.text).join(' ');
      }
      await worker.setParameters({ tessedit_pageseg_mode: '11' });
    }
    lines.forEach(l => { if (!l.head) l.cells.forEach(c => { if (c) c.img = crop(used.im, { x: c.box.x - 8, y: c.box.y - 6, w: c.box.w + 16, h: c.box.h + 12 }); }); });
    return { name, kind: 'table', lines, heads: heads.map(c => c && c.text) };
  }

  /**
   * pages: [{ name, file } or { name, canvas }]. Returns one result for each: { kind: 'form' | 'table', ... } to be
   * checked by the user, or { error }. members and shg are those of the open cash book.
   */
  /** Makes a page small enough to send, giving up as little detail as possible. */
  function shrink(canvas, limit) {
    let out = '';
    for (const [edge, quality] of [[2400, 0.8], [2200, 0.7], [2000, 0.6], [1800, 0.5], [1500, 0.45], [1200, 0.4], [1000, 0.35]]) {
      const k = Math.min(1, edge / Math.max(canvas.width, canvas.height));
      const [c, g] = canvasOf(Math.max(1, Math.round(canvas.width * k)), Math.max(1, Math.round(canvas.height * k)));
      g.drawImage(canvas, 0, 0, c.width, c.height);
      out = c.toDataURL('image/jpeg', quality);
      c.width = c.height = 0;
      if (out.length <= limit) break;
    }
    return out;
  }

  /** With `limit`, pages that are not the paper form come back as { kind: 'photo', url } of at most that many characters. */
  async function read(pages, want, say, limit) {
    const out = [];
    let worker = null;
    try {
      for (const [i, page] of pages.entries()) {
        const of = pages.length > 1 ? `Page ${i + 1} of ${pages.length}: ` : '';
        say(`${of}looking at the picture`);
        await pause();
        const canvas = page.canvas || await open(page.file);
        const im = gray(canvas);
        const got = PaperForm.read(im, want, await digits());
        const url = !got && limit ? shrink(canvas, limit) : '';
        if (!url || !page.canvas) canvas.width = canvas.height = 0; // iPhones keep little memory for canvases
        if (got) { out.push(form(im, got, page.name)); continue; }
        if (url) { out.push({ kind: 'photo', url }); continue; }
        say(`${of}reading the printed table`);
        await pause();
        if (!worker) worker = await pdfRead.makeWorker('eng', { tessedit_pageseg_mode: '11' });
        out.push(await table(im, page.name, worker));
      }
    } finally { if (worker) worker.terminate(); }
    return out;
  }

  function load(file) {
    return new Promise((ok, no) => {
      const img = new Image();
      const url = URL.createObjectURL(file);
      img.onload = () => { URL.revokeObjectURL(url); ok(img); };
      img.onerror = () => { URL.revokeObjectURL(url); no(new Error('unreadable')); };
      img.src = url;
    });
  }
  async function open(file) {
    const img = await load(file);
    return toCanvas(img, img.naturalWidth, img.naturalHeight);
  }
  /** One picture as a JPEG of at most `limit` characters, for the reading service. */
  async function photo(page, limit) {
    const canvas = page.canvas || await open(page.file);
    const url = shrink(canvas, limit);
    canvas.width = canvas.height = 0;
    return url;
  }
  /** A small picture for the list of chosen photos; fails when the file is not a picture. */
  async function thumb(file) {
    const img = await load(file);
    const k = 240 / Math.max(img.naturalWidth, img.naturalHeight);
    const [c, g] = canvasOf(Math.max(1, Math.round(img.naturalWidth * k)), Math.max(1, Math.round(img.naturalHeight * k)));
    g.drawImage(img, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', 0.7);
  }

  // ---------- Printing the form ----------
  async function print(ym, shg, members) {
    await ensurePdfLibs();
    ensureBengaliFont();
    try { await Promise.all(['400', '700'].map(b => document.fonts.load(`${b} 30px "Noto Sans Bengali"`, 'অ'))); } catch (e) {}
    const doc = new window.jspdf.jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4', compress: true });
    PaperForm.pages({ ym, shg, members, monthName: formatYmLabel(ym) }).forEach((page, i) => {
      if (i) doc.addPage();
      const k = 9;
      const [c, g] = canvasOf(PaperForm.W * k, PaperForm.H * k);
      PaperForm.draw(g, page, k);
      doc.addImage(c.toDataURL('image/png'), 'PNG', 0, 0, PaperForm.W, PaperForm.H, undefined, 'FAST');
      c.width = c.height = 0;
    });
    return saveFileBlob(`SHG_Paper_Form_${ym}.pdf`, doc.output('blob'));
  }

  return { read, thumb, photo, print };
})();
