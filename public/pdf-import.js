/* The "Cash book from PDF" window: reads the chosen PDFs, shows what was found, and adds it to the cash book.
   Uses these from index.html: s, T, view, esc, showBanner, analyzeMonth, normalizeState, ... */
const pdfImport = (() => {
  let files = [];      // { name, draft } read from pictures, { name, book } with its entries inside, or { name, error }
  let run = 0;         // a cancelled reading must not open the window again
  let waiting = [];    // PDFs chosen on the login screen
  const box = () => $('#pdf_dlg');
  const body = () => $('#pdf_dlg_body');
  const copy = x => JSON.parse(JSON.stringify(x));
  const money = p => '₹' + ScanPlace.text(p);

  const REASONS = {
    notpdf: 'This is not a PDF file.',
    engine: 'The reader could not start. Connect to the internet, update your browser (on Android also "Android System WebView" in the Play Store), and try again.',
    notours: 'No cash book page of this app was found in this PDF. For a scanned or photographed page, use "Upload records".'
  };

  async function isPdf(file) {
    const head = new Uint8Array(await file.slice(0, 1024).arrayBuffer());
    return String.fromCharCode(...head).includes('%PDF-');
  }

  function show(html) {
    body().innerHTML = html;
    box().classList.add('open');
  }
  function close() {
    run++;
    files = [];
    box().classList.remove('open');
    body().innerHTML = '';
  }

  async function open(list) {
    const mine = ++run;
    files = [];
    for (const [i, file] of list.entries()) {
      const of = list.length > 1 ? `File ${i + 1} of ${list.length}: ` : '';
      const say = t => show(`<p>${esc(of + file.name)}</p><p><strong>${esc(t)}</strong></p>
        <p class="m">The PDF is read on this device. It is not sent anywhere.</p>
        <div class="row2"><button type="button" class="g" data-pdf-cancel>Cancel</button></div>`);
      say('Opening the PDF…');
      try {
        const got = await pdfRead.read(file, (n, of_) => { if (mine === run) say(`Reading page ${n} of ${of_}…`); });
        if (mine !== run) return;
        if (got.book) {
          const st = normalizeState(got.book);
          const months = {};
          Object.keys(got.book.months).filter(k => /^\d{4}-(0[1-9]|1[0-2])$/.test(k)).forEach(k => { months[k] = st.months[k]; });
          if (!Object.keys(months).length) throw new Error('notours');
          files.push({ name: file.name, book: { shg: st.shg, mem: st.mem, months } });
        } else {
          const draft = got.pages.length ? PdfBook.build(got.pages, T, createEmptyMonth) : null;
          if (!draft || !draft.months.length) throw new Error('notours');
          if (got.photos.length) draft.months[0].problems.unshift('Some pages of this PDF are not cash book pages and were left out.');
          files.push({ name: file.name, draft });
        }
      } catch (e) {
        if (mine !== run) return;
        console.error('PDF:', e && (e.stack || e.message || e));
        files.push({ name: file.name, error: REASONS[e.message] || 'This PDF could not be read. It may be damaged or locked with a password.' });
      }
    }
    if (mine === run) review();
  }

  /** What the cash book would look like with the answers given so far. */
  function outcome() {
    const state = copy(s);
    const books = files.filter(f => !f.error).map(f => ({ file: f, book: f.book ? copy(f.book) : PdfBook.finish(copyDraft(f.draft)) }));
    books.sort((a, b) => (Object.keys(a.book.months).sort()[0] < Object.keys(b.book.months).sort()[0] ? -1 : 1));
    const replaced = new Set();
    const lines = [];
    books.forEach(({ book }) => PdfBook.clashes(s, book).forEach(ym => replaced.add(ym)));
    books.forEach(({ book }) => PdfBook.merge(state, book, { assameseName: asTranslit }));
    const real = s;
    s = state;
    try {
      books.forEach(({ file, book }) => Object.keys(book.months).sort().forEach(ym => {
        const res = analyzeMonth(ym);
        const loans = Object.values(res.memberOut).reduce((a, b) => a + b, 0);
        const from = file.draft && file.draft.months.find(m => m.ym === ym);
        const bad = from ? [...from.problems] : [];
        if (from) {
          const p = from.paper;
          [['Closing cash', p.cl && p.cl.cash, res.cl.c], ['Closing bank', p.cl && p.cl.bank, res.cl.b], ['Loans outstanding', p.sum, loans]].forEach(([name, want, is]) => {
            if (want !== is) bad.push(`${name} comes to ${money(is)}, but the PDF says ${Number.isFinite(want) ? money(want) : 'something unreadable'}.`);
          });
        }
        lines.push({ ym, bad, exact: !from, cash: res.cl.c, bank: res.cl.b, loans, count: res.R.concat(res.P).filter(e => !e.det).length, replaced: replaced.has(ym) });
      }));
    } finally { s = real; }
    return { state, lines, months: [...new Set(lines.map(l => l.ym))].sort() };
  }
  // JSON would turn NaN (an amount that could not be read) into null (an empty cell).
  function copyDraft(x) {
    if (Array.isArray(x)) return x.map(copyDraft);
    if (x && typeof x === 'object') return Object.fromEntries(Object.entries(x).map(([k, v]) => [k, copyDraft(v)]));
    return x;
  }

  function summary() {
    const out = outcome();
    const html = out.lines.map(l => `<div class="${l.bad.length ? 'err-box' : 'ok-box'}">
      <strong>${esc(formatYmLabel(l.ym))}</strong>: ${l.count} entries<br>
      Closing cash ${money(l.cash)}, bank ${money(l.bank)}, loans ${money(l.loans)}
      ${l.bad.length ? '<br>' + l.bad.map(b => '✕ ' + esc(b)).join('<br>') : l.exact ? '<br>✓ Taken from the entries saved inside the PDF' : '<br>✓ Matches the totals in the PDF'}
      ${l.replaced ? '<br><strong>This month already has entries on this device. They will be replaced.</strong>' : ''}
    </div>`).join('');
    return { html, out };
  }

  const options = (list, value) => list.map(([v, label]) => `<option value="${esc(v)}" ${String(v) === String(value) ? 'selected' : ''}>${esc(label)}</option>`).join('');
  function question(f, q, fi, qi) {
    const at = `data-pdf-q="${fi}:${qi}"`;
    const day = q.date ? fd(q.date) : 'no date';
    const who = options(f.draft.members.map(m => [m.id, m.name || 'Member ' + m.id]), q.member);
    const inner = q.kind === 'type'
      ? `<label>${day}, ${money(q.amount)}. What is it?<select ${at} data-k="value">${options(q.options.map(k => [k, T[k][0]]), q.value)}</select></label>`
      : q.kind === 'member'
        ? `<label>${day}, new loan ${money(q.amount)}. To which member?<select ${at} data-k="member">${who}</select></label>`
        : `<label>${day}, repayment. The whole day is ${money(q.day)}.<select ${at} data-k="member">${who}</select></label>
           <div class="row2"><label>Principal<input ${at} data-k="p" inputmode="decimal" value="${ScanPlace.text(q.p)}"></label>
           <label>Interest<input ${at} data-k="i" inputmode="decimal" value="${ScanPlace.text(q.i)}"></label></div>`;
    return `<div class="pdf-q"><img alt="" src="${esc(q.picture)}">${inner}</div>`;
  }

  function review() {
    const usable = files.filter(f => !f.error);
    const errors = files.filter(f => f.error).map(f => `<div class="err-box"><strong>${esc(f.name)}</strong><br>${esc(f.error)}</div>`).join('');
    if (!usable.length) {
      show(`${errors}<p>Nothing was changed.</p><div class="row2"><button type="button" class="b" data-pdf-cancel>Close</button></div>`);
      return;
    }
    const asks = files.map((f, fi) => (f.draft ? f.draft.questions.map((q, qi) => question(f, q, fi, qi)).join('') : '')).join('');
    const names = files.map((f, fi) => (f.draft ? f.draft.members.map((m, i) => `<div class="pdf-q">
        <img alt="" src="${esc(m.picture)}"><input data-pdf-name="${fi}:${i}" aria-label="Name of member ${i + 1}" value="${esc(m.name)}"></div>`).join('') : '')).join('');
    const shown = usable.map(f => (f.book || f.draft).shg).find(n => n && s.shg && ScanPlace.nameKey(n) !== ScanPlace.nameKey(s.shg));
    const other = shown ? `<div class="err-box"><strong>Is this the right SHG?</strong><br>This PDF is of "${esc(shown)}", but the cash book of "${esc(s.shg)}" is open. For another group press Cancel, then "My SHGs" and "Add another SHG", and choose the PDF there.</div>` : '';
    show(`${errors}${other}
      <div id="pdf_months">${summary().html}</div>
      ${asks ? `<h3>Please check these</h3><p class="m">They were not printed clearly. Compare each one with its picture.</p>${asks}` : ''}
      ${names ? `<h3>Member names</h3><p class="m">Amounts were checked against the totals. Names cannot be, so please compare them with the pictures.</p>${names}` : ''}
      <div class="row2">
        <button type="button" class="b" data-pdf-add>Add to cash book</button>
        <button type="button" class="g" data-pdf-cancel>Cancel</button>
      </div>`);
  }

  function add() {
    if (files.some(f => f.draft && f.draft.members.some(m => !m.name.trim()))) {
      const empty = [...body().querySelectorAll('[data-pdf-name]')].find(i => !i.value.trim());
      if (empty) { empty.focus(); empty.placeholder = 'Please type the name'; }
      return;
    }
    const { state, months } = outcome();
    s = normalizeState(state);
    const { y, m } = parseYm(s.activeYm);
    const first = parseYm(months[0]);
    const inOnePeriod = months.length > 1 && (y - first.y) * 12 + m - first.m < 6;
    repCfg = { mode: inOnePeriod ? 'period' : 'single', singleYm: s.activeYm, fromM: inOnePeriod ? first.m : m, fromY: inOnePeriod ? first.y : y, toM: m, toY: y };
    dirty = true;
    saveAccountData(true);
    close();
    tab = 6;
    view();
    showBanner(`${months.map(formatYmLabel).join(', ')} added from PDF and saved on this device.`, 'ok');
  }

  document.addEventListener('input', e => {
    const x = e.target.dataset || {};
    if (x.pdfName) {
      const [fi, i] = x.pdfName.split(':');
      files[fi].draft.members[i].name = e.target.value;
    } else if (x.pdfQ) {
      const [fi, qi] = x.pdfQ.split(':');
      const q = files[fi].draft.questions[qi];
      q[x.k] = x.k === 'value' ? e.target.value : x.k === 'member' ? Number(e.target.value) : ScanPlace.paise(e.target.value);
      $('#pdf_months').innerHTML = summary().html;
    }
  });
  document.addEventListener('click', e => {
    const x = (e.target.closest && e.target.closest('button') || {}).dataset || {};
    if ('pdfCancel' in x) close();
    else if ('pdfAdd' in x) add();
  });

  return {
    isPdf,
    open,
    /** Keeps PDFs chosen before login. They are read as soon as an account is open. */
    later: list => { waiting = list; },
    resume: () => { if (waiting.length) { const w = waiting; waiting = []; open(w); } }
  };
})();
