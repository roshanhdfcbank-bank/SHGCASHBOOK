/* The "Upload records" tab: takes photos, scans and Excel files and fills the cash book from them.
   Excel files and the paper form are read on this device by excel.js, table.js and page-read.js. Other pages, such as
   handwritten registers, go to the site's reading service (/api/scan) and come back as a reading for reading-check.js.
   Uses these from index.html: s, currentMobile, view, esc, showBanner, askConfirm, analyzeMonth, ... */
const SCAN_TAB = 7;
const scan = (() => {
  const URL_KEY = 'shgcb_agent_url';
  const JOB_KEY = 'shgcb_scan_job';
  const MAX_EACH = 690000; // characters in one photo; two pages are read together, see agent/read-photos.mjs
  const GIVE_UP_MS = 14 * 60 * 1000;
  const MAX_SHEETS = 3;

  let photos = [];      // { name, file or canvas, url }
  let busy = '';        // what is happening now
  let error = '';
  let askUrl = false;   // only in the Android app: the address of the website that keeps the online copies
  let check = null;     // { owner, pages, reading, shots }: what was read from photos, waiting for the user's yes
  let report = null;    // { rows, checks, months, problems, before, data }: belongs to this exact `s`, so a restore hides it

  const read = k => { try { return localStorage.getItem(k) || ''; } catch (e) { return ''; } };
  const write = (k, v) => { try { v ? localStorage.setItem(k, v) : localStorage.removeItem(k); } catch (e) {} };
  // On the website the logins are at the same address. The Android app must know where they are.
  // The web app can also be opened from GitHub Pages, which has no logins of its own.
  const SITE = 'https://shg-cashbook-agent.netlify.app';
  const agentUrl = () => (inApp ? read(URL_KEY) || window.AndroidBridge.agentUrl() : /\.github\.io$/.test(location.hostname) ? SITE : '');

  /** Pages in one upload. Netlify takes smaller uploads than Google Cloud. */
  const maxPhotos = () => (/\.netlify\.app$/.test(agentUrl() || location.hostname) ? 12 : 20);

  /** "my-site.netlify.app/" becomes "https://my-site.netlify.app"; anything unusable becomes "". */
  function cleanUrl(v) {
    try {
      const u = new URL(/^[a-z]+:\/\//i.test(v.trim()) ? v.trim() : 'https://' + v.trim());
      return u.protocol === 'https:' && u.hostname.includes('.') ? u.origin : '';
    } catch (e) { return ''; }
  }
  const refresh = () => { if (currentMobile && (tab === SCAN_TAB || (tab === 0 && !memberUpload.waiting()))) view(); };
  const setBusy = t => { busy = t; refresh(); };
  /** What is read belongs to one SHG of one login. */
  const owner = () => (currentMobile ? `${currentMobile}/${account.bookId()}` : '');
  const known = () => s.mem.filter(m => m.n || m.as).map(m => ({ id: m.id, name: m.n, name_as: m.as }));

  // ---------- Photos and scans ----------
  async function addPhotos(files, thenRead) {
    const mine = owner();
    error = '';
    check = null;
    const list = [...files].slice(0, maxPhotos() - photos.length);
    const cashBooks = []; // PDFs of this app; opened together at the end
    if (files.length > list.length) error = `Up to ${maxPhotos()} pages can be read at a time. Send the rest afterwards.`;
    setBusy('Opening the pictures');
    for (const f of list) {
      try {
        if (await pdfImport.isPdf(f)) {
          const got = await pdfRead.read(f, () => {});
          if (owner() !== mine) break;
          if (got.book || got.pages.length) { cashBooks.push(f); continue; } // a cash book of this app
          got.photos.slice(0, maxPhotos() - photos.length).forEach((canvas, i) => photos.push({ name: `${f.name}, page ${i + 1}`, canvas, url: '' }));
        } else photos.push({ name: f.name, file: f, url: await pageRead.thumb(f) });
      } catch (e) {
        error = `"${f.name}" could not be opened. Please use a JPG or PNG photo, or a PDF.`;
      }
    }
    if (owner() !== mine) { photos = []; busy = ''; return; }
    setBusy('');
    if (cashBooks.length) pdfImport.open(cashBooks);
    else if (thenRead && photos.length && !error) start();
  }

  async function start() {
    if (busy || !photos.length) return;
    const mine = owner();
    error = '';
    report = null;
    setBusy('Reading');
    // The Android app needs to know the site, and only an online login can use the reading service
    if (inApp && !agentUrl()) { busy = ''; askUrl = true; refresh(); return; }
    try {
      const members = s.mem.filter(m => m.n || m.as);
      const want = { shg: s.shg || '', members };
      const say = t => { if (owner() === mine) setBusy(t); };
      let pages = await pageRead.read(photos, want, say, photos.length > 1 ? MAX_EACH / 2 : MAX_EACH);
      if (owner() !== mine) { busy = ''; return; }
      const shots = pages.filter(p => p.kind === 'photo').map(p => p.url);
      let reading = null;
      if (shots.length) {
        try {
          reading = await readOnline(shots, members, mine);
        } catch (e) {
          if (owner() !== mine) { busy = ''; return; }
          // Without the service a printed table can still be read here
          pages = await pageRead.read(photos, want, say).catch(() => []);
          if (owner() !== mine) { busy = ''; return; }
          if (!pages.some(p => p.kind)) throw e;
        }
        if (owner() !== mine) { busy = ''; return; }
      }
      check = { owner: mine, pages: pages.filter(p => p.kind !== 'photo'), reading, shots };
      if (!reading && !pages.some(p => p.kind)) { error = pages.map((p, i) => `${pages.length > 1 ? `Page ${i + 1}: ` : ''}${p.error}`).join(' '); check = null; }
      photos = [];
    } catch (e) {
      console.error(e);
      error = e.message === 'engine' ? 'The reader could not start. Connect to the internet, update your browser (on Android also "Android System WebView" in the Play Store), and try again.'
        : e.message && /\s/.test(e.message) && /^[A-Z"]/.test(e.message) && e.constructor === Error ? e.message : 'The pictures could not be read. Please try again.';
    }
    setBusy('');
    if (check) scrollTo(0, 0);
  }

  // ---------- The reading service ----------
  async function ask(method, query, body) {
    const r = await account.ask(method, '/api/scan' + query, body);
    if (r.status >= 200 && r.status < 300) return r.body;
    if (!r.status && !r.body.error) throw Object.assign(new Error('No internet connection, or the site could not be reached. Reading handwriting needs internet. Your photos are still here. Please try again.'), { offline: true });
    throw new Error(r.body.error || 'Handwriting could not be read just now. Please try again.');
  }

  /** kind 'members' reads only a list of members. */
  async function readOnline(shots, members, mine, kind = 'records') {
    setBusy('Sending the pages');
    const now = new Date();
    const ym = s.activeYm;
    const { id } = await ask('POST', '', {
      kind,
      images: shots.map(u => ({ type: 'image/jpeg', data: u.slice(u.indexOf(',') + 1) })),
      context: {
        shg: s.shg || '', ym: s.activeYm, today: iso(now.getFullYear(), now.getMonth(), now.getDate()),
        members: members.map(m => ({ id: m.id, name: m.n || '', name_as: m.as || '' }))
      }
    });
    write(JOB_KEY, JSON.stringify({ id, owner: mine, at: Date.now(), kind, ym }));
    return follow(id, mine, Date.now(), kind);
  }

  /** Waits for a reading. Returns null when the user has gone to another SHG or logged out. */
  async function follow(id, mine, startedAt, kind) {
    setBusy('Reading the handwriting');
    for (;;) {
      await new Promise(ok => setTimeout(ok, 2500));
      if (owner() !== mine) return null; // resume() picks it up when the user comes back
      let job;
      try {
        job = await ask('GET', '?id=' + encodeURIComponent(id));
      } catch (e) {
        if (owner() !== mine) return null;
        if (e.offline && Date.now() - startedAt < GIVE_UP_MS) continue;
        write(JOB_KEY, '');
        throw e;
      }
      if (owner() !== mine) return null;
      if (job.state === 'done' || job.state === 'failed') {
        write(JOB_KEY, '');
        ask('DELETE', '?id=' + encodeURIComponent(id)).catch(() => {});
        if (job.state === 'failed') throw new Error(job.error);
        const r = job.reading;
        if (kind === 'members') {
          if (!r.members.length) throw new Error('No member names were found on this page. Please take the photo again in good light.');
          return r;
        }
        if (!r.months.length) throw new Error(`No entries were found on these pages. ${r.not_placed.map(x => `${x.text}: ${x.why}`).join(' ')}`.trim());
        return r;
      }
      if (Date.now() - startedAt > GIVE_UP_MS) { write(JOB_KEY, ''); throw new Error('Reading took too long. Please try again with fewer photos.'); }
      if (busy !== job.step) setBusy(job.step);
    }
  }

  /** Photos or PDF scans of a member list, for the Members tab. Returns { reading, shots }, or null when the user went elsewhere. */
  async function readMembers(files, ym) {
    const mine = owner();
    if (inApp && !agentUrl()) throw new Error('Please enter the website address in "Upload records" first.');
    setBusy('Opening the pictures');
    try {
      const pages = [];
      for (const file of files) {
        try {
          if (await pdfImport.isPdf(file)) {
            const got = await pdfRead.read(file, () => {});
            got.photos.forEach(canvas => pages.push({ canvas }));
          } else pages.push({ file });
        } catch (e) { throw new Error(`"${file.name}" could not be opened. Please use a JPG or PNG photo, or a PDF.`); }
      }
      if (!pages.length) throw new Error('There is no picture of a member list in this PDF.');
      if (pages.length > maxPhotos()) throw new Error(`Up to ${maxPhotos()} pages can be read at a time.`);
      const shots = [];
      for (const p of pages) {
        try { shots.push(await pageRead.photo(p, pages.length > 1 ? MAX_EACH / 2 : MAX_EACH)); } catch (e) {
          throw new Error('The picture could not be opened. Please use a JPG or PNG photo, or a PDF.');
        }
      }
      if (owner() !== mine || s.activeYm !== ym) return null;
      const reading = await readOnline(shots, s.mem.filter(m => m.n || m.as), mine, 'members');
      return reading && { reading, shots };
    } finally { busy = ''; refresh(); }
  }

  /** Puts what the user has checked into the cash book. */
  function addChecked() {
    const forms = check.pages.filter(p => p.kind === 'form');
    const tables = check.pages.filter(p => p.kind === 'table');
    const bad = forms.some(p => p.values.some(v => v.value !== true && !/^\d*$/.test(v.value)));
    if (bad) { error = 'Please write only digits in the boxes marked in red.'; refresh(); return; }
    const parts = [];
    if (check.reading) {
      try { parts.push({ reading: readingCheck.finish(check.reading), problems: [] }); } catch (e) { error = e.message; refresh(); return; }
    }
    if (forms.length) parts.push({ reading: PaperForm.toReading(forms.map(p => ({ ym: p.ym, values: p.values.filter(v => v.value !== '') })), ''), problems: [] });
    // Each page is a table of its own; a number is a number, everything else stays text
    if (tables.length) {
      parts.push(Table.read(tables.map(p => ({ name: p.name, sheets: [{ name: '', rows: p.lines.map(l => {
        const row = [];
        l.cells.forEach((c, i) => { if (c && c.text.trim()) row[i] = c.text.trim(); });
        return row;
      }) }] })), { ym: s.activeYm, known: known() }));
    }
    const read = check.reading && check.reading.shg_name;
    const other = forms.some(p => p.otherShg) || (read && s.shg && ScanPlace.nameKey(read) !== ScanPlace.nameKey(s.shg));
    const go = () => { if (put(parts)) check = null; refresh(); };
    if (other) {
      askConfirm('Is this the right SHG?', `These pages show a group with another name, but the cash book of "${s.shg || 'this SHG'}" is open.`, 'Add it here', true, go);
    } else go();
  }

  /** Joins readings and fills the cash book. Returns true when something was in them. */
  function put(parts) {
    const reading = { shg_name: '', members: [], months: [], not_placed: [] };
    const problems = [];
    parts.forEach(p => {
      reading.shg_name = reading.shg_name || p.reading.shg_name;
      ['members', 'months', 'not_placed'].forEach(k => reading[k].push(...p.reading[k]));
      problems.push(...p.problems, ...ScanPlace.findProblems(p.reading));
    });
    if (!reading.months.length && !reading.not_placed.length) {
      error = problems.join(' ') || 'No entries were found.';
      return false;
    }
    try { fill(reading, [...new Set(problems)]); } catch (e) { error = e.message; return false; }
    return true;
  }

  // ---------- Excel files ----------
  let unzipper = null;
  function loadUnzip() {
    if (window.fflate) return Promise.resolve();
    return unzipper || (unzipper = new Promise((ok, no) => {
      const el = document.createElement('script');
      el.src = 'lib/fflate.min.js';
      el.onload = ok;
      el.onerror = () => { unzipper = null; no(new Error('The Excel reader could not be loaded. Connect to the internet and try again.')); };
      document.head.appendChild(el);
    }));
  }

  /** Opens Excel and CSV files: [{ name, sheets }]. Throws an Error that can be shown. */
  async function openSheets(files) {
    if (files.length > MAX_SHEETS) throw new Error(`Up to ${MAX_SHEETS} Excel files can be read at a time.`);
    await loadUnzip();
    const out = [];
    for (const f of files) {
      try {
        if (f.size > 15 * 1024 * 1024) throw new Excel.ExcelError('This Excel file is too large.');
        const csv = /\.(csv|txt)$/i.test(f.name);
        out.push({ name: f.name, sheets: csv ? Excel.openCsv(await f.text(), f.name.replace(/\.\w+$/, '')) : Excel.open(new Uint8Array(await f.arrayBuffer()), window.fflate.unzipSync) });
      } catch (e) {
        if (!(e instanceof Excel.ExcelError)) console.error(e);
        throw new Error(`${f.name}: ${e instanceof Excel.ExcelError ? e.message : 'This file could not be read.'} Nothing was changed.`);
      }
    }
    return out;
  }

  async function addSheets(files) {
    const mine = owner();
    error = '';
    check = null;
    report = null;
    setBusy('Opening the Excel files');
    const forms = [];
    const others = [];
    try {
      (await openSheets(files)).forEach(f => (Excel.isForm(f.sheets) ? forms : others).push(f));
    } catch (e) {
      if (owner() === mine) { error = e.message; setBusy(''); }
      return;
    }
    if (owner() !== mine) return;
    const parts = [];
    if (forms.length) parts.push(Excel.readForms(forms, s.activeYm));
    if (others.length) parts.push(Table.read(others, { ym: s.activeYm, known: known() }));
    setBusy('');
    const name = parts.map(p => p.reading.shg_name).find(Boolean);
    const go = () => { put(parts); refresh(); };
    if (name && s.shg && ScanPlace.nameKey(name) !== ScanPlace.nameKey(s.shg)) {
      askConfirm('Is this the right SHG?', `The file is for "${name}", but the cash book of "${s.shg}" is open. Use "My SHGs" to open another one.`,
        `Put it in "${s.shg}"`, true, go);
    } else go();
  }

  async function getForm() {
    try {
      const res = await fetch('SHG_Cashbook_Form.xlsx');
      if (!res.ok) throw new Error('missing');
      const type = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
      await saveFileBlob('SHG_Cashbook_Form.xlsx', new Blob([await res.arrayBuffer()], { type }), true);
    } catch (e) {
      error = 'The form could not be loaded. Connect to the internet and try again.';
      refresh();
    }
  }

  async function printForm() {
    const members = s.mem.filter(m => m.n || m.as);
    if (!members.length) { error = 'Please enter the members first (tab 1). Their names are printed on the form.'; refresh(); return; }
    error = '';
    setBusy('Preparing the form');
    try { await pageRead.print(s.activeYm, s.shg || '', members); } catch (e) {
      console.error(e);
      error = 'The form could not be made. Connect to the internet and try again.';
    }
    setBusy('');
  }

  /** Phones often close a page while it waits. Goes on with the reading when the user comes back. */
  function resume() {
    photos = [];
    error = '';
    report = null;
    check = null;
    askUrl = false;
    memberUpload.reset();
    if (busy) return;
    let job = null;
    try { job = JSON.parse(read(JOB_KEY)); } catch (e) {}
    if (!job || job.owner !== owner()) return;
    follow(job.id, job.owner, job.at, job.kind)
      .then(reading => {
        if (reading && job.kind === 'members') { busy = ''; tab = 0; memberUpload.take({ reading, shots: [] }, job.owner, job.ym); } else if (reading) check = { owner: job.owner, pages: [], reading, shots: [] };
      }, e => { error = e.message; })
      .then(() => { if (owner() === job.owner) setBusy(''); else busy = ''; });
  }

  // ---------- Filling the cash book ----------
  function fill(reading, problems) {
    const before = JSON.stringify(s);
    const next = JSON.parse(before);
    const live = s;
    let result;
    try {
      // analyzeMonth() works on the global `s`, so point it at the copy while placing.
      s = next;
      result = ScanPlace.place(next, reading, {
        emptyMonth: createEmptyMonth, analyze: analyzeMonth, assameseName: asTranslit, linked: linkedTo, link: linkMonths
      });
      if (!s.months[s.activeYm]) activeMonth();
    } catch (e) {
      s = live;
      console.error(e);
      throw new Error('Your records were read but could not be put in the cash book. Nothing was changed.');
    }
    report = { ...result, problems, before, data: s };
    recheck();
    photos = [];
    busy = '';
    error = '';
    useMonth(s.activeYm);
    saveAccountData(true);
    tab = SCAN_TAB;
    view();
    scrollTo(0, 0);
  }

  function useMonth(ym) {
    const { y, m } = parseYm(ym);
    repCfg = { mode: 'single', singleYm: ym, fromM: m, fromY: y, toM: m, toY: y };
  }

  /** Compares with the paper's totals again after a value has changed. */
  function recheck() {
    report.checks = report.checks.map(c => {
      const d = analyzeMonth(c.ym);
      const app = c.name === 'Closing cash' ? d.cl.c : c.name === 'Closing bank' ? d.cl.b
        : Object.values(d.memberOut).reduce((a, v) => a + v, 0);
      return { ...c, app, ok: app === c.paper };
    });
  }

  function undo() {
    askConfirm('Undo this upload', 'The cash book goes back to how it was before these records. Anything you changed after that is also undone.', 'Undo upload', true, () => {
      s = normalizeState(JSON.parse(report.before));
      report = null;
      useMonth(s.activeYm);
      saveAccountData(true);
      view();
      showBanner('The upload was undone.', 'ok');
    });
  }

  // ---------- Screen ----------
  /** Every value that was read, beside its picture, so that the user can compare and correct. */
  function checkHtml() {
    const doubt = v => (v.unsure ? 'border:2px solid var(--bad)' : '');
    const pages = check.pages.map((p, pi) => {
      const title = check.pages.length > 1 ? `<h3>Page ${pi + 1}${p.kind === 'form' ? `: ${formatYmLabel(p.ym)}` : ''}</h3>` : p.kind === 'form' ? `<h3>${formatYmLabel(p.ym)}</h3>` : '';
      if (!p.kind) return `${title}<div class="err-box">${esc(p.error)}</div>`;
      if (p.kind === 'form') {
        return title + p.groups.map(g => `<h4 style="margin:14px 0 4px">${esc(g.title)}</h4><div class="chk">${g.items.map(({ v, label, img }) => `<label>
          <span>${esc(label)}</span><img alt="" src="${img}">
          ${v.value === true || v.tick ? `<input type="checkbox" data-chk="${pi}:${p.values.indexOf(v)}" ${v.value ? 'checked' : ''}>`
    : `<input inputmode="numeric" maxlength="7" data-chk="${pi}:${p.values.indexOf(v)}" value="${esc(v.value)}" style="${doubt(v)}">`}
        </label>`).join('')}</div>`).join('');
      }
      return title + p.lines.map((l, li) => (l.head ? `<div class="chk-row">${l.cells.map((c, ci) => (c ? `<input data-chk="${pi}:${li}:${ci}" value="${esc(c.text)}" aria-label="Heading">` : '')).join('')}</div>`
        : `<div class="chk" style="border-top:2px solid var(--bd);padding:10px 0">${l.cells.map((c, ci) => (c ? `<label><span>${esc(p.heads[ci] || '')}</span><img alt="" src="${c.img}"><input data-chk="${pi}:${li}:${ci}" value="${esc(c.text)}" style="${doubt({ unsure: c.conf < 75 })}"></label>` : '')).join('')}</div>`)).join('');
    }).join('');
    return `<div class="card card-emerald" id="scan_check">
      <h3>Please check before adding</h3>
      <p class="m" style="margin:0 0 6px">Compare each number with the page and correct it if needed. Red boxes were not clear. Clear a box to leave it out. Nothing is in the cash book yet.</p>
      ${check.reading ? readingCheck.html(check.reading, check.shots) : ''}
      ${pages}
      ${error ? `<div class="err-box" role="alert">${esc(error)}</div>` : ''}
      <div class="row2"><button type="button" class="b" data-scan-add>Add to cash book</button><button type="button" class="g" data-scan-cancel>Cancel</button></div>
    </div>`;
  }

  function rowHtml(r, i) {
    const colour = r.status === 'conflict' || r.status === 'missed' ? 'var(--bad)' : r.note && r.status === 'placed' ? 'var(--amber)' : 'var(--mut)';
    return `<li style="margin:0 0 8px;line-height:1.4">${esc(r.what)}`
      + (r.note ? `<br><small style="color:${colour}">${esc(r.note)}</small>` : '')
      + (r.use ? `<br><button type="button" class="g" data-scan-use="${i}" style="margin-top:4px">Use the new value</button>` : '')
      + '</li>';
  }

  function reportHtml() {
    const all = report.rows.map((r, i) => ({ ...r, i }));
    const pick = f => all.filter(f);
    const conflict = pick(r => r.status === 'conflict');
    const missed = pick(r => r.status === 'missed');
    const doubt = pick(r => r.status === 'placed' && r.note);
    const clear = pick(r => r.status === 'placed' && !r.note);
    const already = pick(r => r.status === 'already');
    const placed = clear.length + doubt.length;
    const list = rows => `<ul style="padding-left:18px;margin:8px 0">${rows.map(r => rowHtml(r, r.i)).join('')}</ul>`;
    const part = (title, rows, open) => rows.length
      ? `<details ${open ? 'open' : ''} style="margin:10px 0"><summary style="font-weight:700;cursor:pointer">${title} (${rows.length})</summary>${list(rows)}</details>` : '';
    const byTab = [0, 1, 2, 3, 4, 5].map(k => part(TABS[k], clear.filter(r => r.tab === k), false)).join('');
    const wrong = report.checks.filter(c => !c.ok);
    const right = report.checks.filter(c => c.ok);
    const checkLine = c => `${c.name}, ${formatYmLabel(c.ym)}: paper ${fmtR(c.paper)}, cash book ${fmtR(c.app)}`;

    return `<div class="card card-emerald" id="scan_report">
      <h3>${placed ? `${placed} ${placed === 1 ? 'entry' : 'entries'} put in the cash book` : 'Nothing new was put in the cash book'}</h3>
      ${report.months.length ? `<p class="m" style="margin:0 0 8px">${report.months.map(formatYmLabel).join(', ')}</p>` : ''}
      ${wrong.length ? `<div class="err-box">The cash book does not match the paper yet:<br>${wrong.map(c => esc(checkLine(c))).join('<br>')}</div>` : ''}
      ${right.length ? `<div class="ok-box">Matches the paper:<br>${right.map(c => esc(checkLine(c))).join('<br>')}</div>` : ''}
      ${report.problems.length ? `<div class="err-box">Please check:<br>${report.problems.map(esc).join('<br>')}</div>` : ''}
      ${part('Different from what was saved', conflict, true)}
      ${part('Not put anywhere', missed, true)}
      ${part('Please check these', doubt, true)}
      ${byTab}
      ${part('Already in the cash book', already, false)}
      <div class="row2">
        ${report.months.length ? '<button type="button" class="b" data-goto-tab="6">Open cash book</button>' : ''}
        <button type="button" class="g" data-scan-undo>Undo this upload</button>
      </div>
    </div>`;
  }

  function html() {
    if (check && check.owner === owner() && !busy) return checkHtml();
    const thumbs = photos.length ? `<div class="row2">${photos.map((p, i) => `
      <div style="position:relative">
        ${p.url ? `<img src="${p.url}" alt="Photo ${i + 1}" style="width:92px;height:116px;object-fit:cover;border-radius:8px;border:1px solid var(--bd);display:block">` : `<div class="m" style="width:92px;height:116px;overflow:hidden;border:1px solid var(--bd);border-radius:8px;padding:30px 6px 6px;font-size:11px">${esc(p.name)}</div>`}
        ${busy ? '' : `<button type="button" class="g" data-scan-drop="${i}" aria-label="Remove photo ${i + 1}" style="position:absolute;top:4px;right:4px;padding:2px 8px;min-height:28px">✕</button>`}
      </div>`).join('')}</div>` : '';
    const urlForm = `<form id="scan_url_form" class="r" style="margin:10px 0">
        <div class="fg" style="flex-basis:100%"><label for="scan_url">Website address of your cash book (for logins and online copies)</label>
        <input id="scan_url" type="text" inputmode="url" autocapitalize="off" autocomplete="off" placeholder="your-site.netlify.app" value="${esc(agentUrl())}" required></div>
        <button type="submit" class="b x" style="align-self:flex-end">Save</button>
      </form>`;
    const pickers = `<div class="row2">
        <button type="button" class="b" data-scan-camera>Take a photo</button>
        <button type="button" class="b b-blue" data-scan-gallery>Choose photos</button>
        <button type="button" class="b b-blue" data-scan-excel>Upload Excel (up to ${MAX_SHEETS})</button>
        <button type="button" class="b" data-scan-pdf>Cash book PDF or backup</button>
        ${photos.length ? '<button type="button" class="b" data-scan-start>Read these pages</button>' : ''}
      </div>`;
    return `<div class="card card-blue">
        <h3>Fill the cash book from photos, Excel or PDF</h3>
        <ul class="m" style="margin:0 0 8px;padding-left:18px;line-height:1.5">
          <li><strong>Excel:</strong> any sheet with headings such as Date, Member, Savings, Principal, Interest, Loan, Particulars, Receipt, Payment. Or use the Excel form.</li>
          <li><strong>Handwriting:</strong> take a photo of your register, minutes, savings sheet or loan ledger, in Assamese, Bengali, Hindi or English. Hold the phone straight, in good light, one page in each photo, up to ${maxPhotos()} pages at a time.</li>
          <li><strong>Cash book PDF:</strong> earlier months or a backup made by this app. Every entry goes back into its place, without internet and at no cost.</li>
          <li><strong>Printed pages:</strong> photos or PDF scans of passbooks and bank statements.</li>
          <li><strong>Paper form:</strong> an extra form with boxes, which can be read without internet.</li>
        </ul>
        ${error ? `<div class="err-box" role="alert">${esc(error)}</div>` : ''}
        ${thumbs}
        ${busy
          ? `<div class="ok-box" role="status">${esc(busy)}…<br><small>Please keep this page open.</small></div>`
          : askUrl ? urlForm : pickers}
        ${busy ? '' : `<div class="row2"><button type="button" class="g" data-scan-print>${shares ? 'Share paper form for printing' : 'Print paper form'} (${formatYmLabel(s.activeYm)})</button>
          <button type="button" class="g" data-scan-form>Get the Excel form</button></div>`}
        <input type="file" id="scan_camera" accept="image/*" capture="environment" style="display:none">
        <input type="file" id="scan_excel" accept=".xlsx,.xlsm,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" multiple style="display:none">
        <input type="file" id="scan_gallery" accept="image/*,application/pdf" multiple style="display:none">
        <input type="file" id="scan_pdf" accept=".pdf,application/pdf" multiple style="display:none">
        ${inApp && !busy && !askUrl ? '<p style="margin:0 0 8px"><button type="button" class="g" data-scan-setup>Website address</button></p>' : ''}
        <small class="m">Excel files and the paper form are read on this device. Photos of other pages are sent through this app's website to Google's reading service (Gemini), only to read them. The website deletes them straight after. If it uses Google's free service, Google may use what is sent to improve its products.</small>
      </div>
      ${report && report.data === s ? reportHtml() : ''}`;
  }

  document.addEventListener('input', e => {
    const at = e.target.dataset && e.target.dataset.chk;
    if (!at || !check) return;
    const [pi, a, c] = at.split(':').map(Number);
    const page = check.pages[pi];
    if (page.kind === 'table') { page.lines[a].cells[c].text = e.target.value; page.lines[a].cells[c].conf = 100; } else {
      const v = page.values[a];
      if (e.target.type === 'checkbox') { v.tick = true; v.value = e.target.checked ? true : ''; } else v.value = e.target.value.trim();
      v.unsure = v.value !== true && !/^\d*$/.test(v.value);
    }
    e.target.style.border = page.kind === 'form' && page.values[a].unsure ? '2px solid var(--bad)' : '';
  });

  document.addEventListener('change', e => {
    if (check && check.reading && e.target.closest('#scan_check') && readingCheck.change(check.reading, e.target)) { refresh(); return; }
    if (!['scan_camera', 'scan_gallery', 'scan_excel', 'scan_pdf'].includes(e.target.id)) return;
    const files = [...e.target.files];
    e.target.value = '';
    if (e.target.id === 'scan_excel') {
      if (files.length && !busy) addSheets(files);
      return;
    }
    // Chosen photos are read straight away. The camera gives one page at a time, so wait for the button.
    if (files.length && !busy) addPhotos(files, e.target.id !== 'scan_camera');
  });

  document.addEventListener('submit', e => {
    if (e.target.id !== 'scan_url_form') return;
    e.preventDefault();
    if (inApp) {
      const url = cleanUrl(document.getElementById('scan_url').value);
      if (!url) { error = 'The address must be a website link, such as your-site.netlify.app'; refresh(); return; }
      write(URL_KEY, url);
    }
    askUrl = false;
    error = '';
    refresh();
  });

  document.addEventListener('click', e => {
    const b = e.target.closest('button');
    if (!b || !currentMobile) return;
    const x = b.dataset;
    if ('scanCamera' in x) document.getElementById('scan_camera').click();
    else if ('scanGallery' in x) document.getElementById('scan_gallery').click();
    else if ('scanExcel' in x) document.getElementById('scan_excel').click();
    else if ('scanPdf' in x) document.getElementById('scan_pdf').click();
    else if ('scanForm' in x) getForm();
    else if ('scanPrint' in x) printForm();
    else if ('scanAdd' in x) addChecked();
    else if ('scanCancel' in x) { check = null; error = ''; refresh(); }
    else if ('scanStart' in x) start();
    else if (x.scanDrop != null) { photos.splice(+x.scanDrop, 1); refresh(); }
    else if ('scanSetup' in x) { askUrl = true; error = ''; refresh(); }
    else if ('scanUndo' in x) undo();
    else if (x.scanUse != null) {
      const r = report.rows[+x.scanUse];
      r.use();
      r.use = null;
      r.status = 'placed';
      r.note = 'Changed to the new value.';
      recheck();
      saveAccountData(true);
      view();
    }
  });

  return { html, resume, agentUrl, owner, openSheets, readMembers, isBusy: () => !!busy, busyText: () => busy };
})();
