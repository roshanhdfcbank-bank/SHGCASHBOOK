/* The "Upload records" tab: takes photos and Excel files and fills the cash book from them.
   The app's own Excel form is read on the device. Photos and other Excel files go to the agent.
   Uses these from index.html: s, currentMobile, view, esc, showBanner, askConfirm, analyzeMonth, ... */
const SCAN_TAB = 7;
const scan = (() => {
  const CODE_KEY = 'shgcb_scan_code';
  const JOB_KEY = 'shgcb_scan_job';
  const URL_KEY = 'shgcb_agent_url';
  const MAX_PHOTOS = 6;
  const MAX_SHEETS = 3;
  const MAX_TOTAL = 5200000; // base64 characters in one upload; the server accepts 6 MB
  const MAX_EACH = 1600000;
  const GIVE_UP_MS = 14 * 60 * 1000;

  let photos = [];      // { type, data, url }
  let sheets = [];      // { name, text }: Excel files that are not the app's form
  let busy = '';        // what is happening now
  let error = '';
  let askCode = false;
  let report = null;    // { rows, checks, months, problems, before, data }: belongs to this exact `s`, so a restore hides it

  const read = k => { try { return localStorage.getItem(k) || ''; } catch (e) { return ''; } };
  const write = (k, v) => { try { v ? localStorage.setItem(k, v) : localStorage.removeItem(k); } catch (e) {} };
  // On the website the agent is at the same address. The Android app must know where it is.
  const inApp = !!window.AndroidBridge;
  const agentUrl = () => (inApp ? read(URL_KEY) || window.AndroidBridge.agentUrl() : '');
  const ready = () => read(CODE_KEY) && (!inApp || agentUrl());

  /** "my-site.netlify.app/" becomes "https://my-site.netlify.app"; anything unusable becomes "". */
  function cleanUrl(v) {
    try {
      const u = new URL(/^[a-z]+:\/\//i.test(v.trim()) ? v.trim() : 'https://' + v.trim());
      return u.protocol === 'https:' && u.hostname.includes('.') ? u.origin : '';
    } catch (e) { return ''; }
  }
  const refresh = () => { if (currentMobile && tab === SCAN_TAB) view(); };
  const setBusy = t => { busy = t; refresh(); };
  const wait = ms => new Promise(r => setTimeout(r, ms));

  // ---------- Photos ----------
  function loadImage(file) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      const url = URL.createObjectURL(file);
      img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('unreadable')); };
      img.src = url;
    });
  }

  /** Makes a photo small enough to send, giving up as little detail as possible. */
  function shrink(img, limit) {
    let out = '';
    for (const [edge, quality] of [[2400, 0.85], [2400, 0.7], [2000, 0.7], [1700, 0.65], [1400, 0.6]]) {
      const k = Math.min(1, edge / Math.max(img.naturalWidth, img.naturalHeight));
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(img.naturalWidth * k));
      c.height = Math.max(1, Math.round(img.naturalHeight * k));
      const g = c.getContext('2d');
      g.fillStyle = '#fff';
      g.fillRect(0, 0, c.width, c.height);
      g.drawImage(img, 0, 0, c.width, c.height);
      out = c.toDataURL('image/jpeg', quality);
      if (out.length <= limit) break;
    }
    return out;
  }

  async function addPhotos(files, thenRead) {
    error = '';
    const list = [...files].slice(0, MAX_PHOTOS - photos.length);
    if (files.length > list.length) error = `Up to ${MAX_PHOTOS} photos can be read at a time. Send the rest afterwards.`;
    setBusy('Preparing photos');
    for (const f of list) {
      try {
        const img = await loadImage(f);
        const small = shrink(img, Math.min(MAX_EACH, MAX_TOTAL / MAX_PHOTOS));
        photos.push({ type: 'image/jpeg', data: small.slice(small.indexOf(',') + 1), url: small });
      } catch (e) {
        error = `"${f.name}" could not be opened. Please use a JPG or PNG photo.`;
      }
    }
    setBusy('');
    if (thenRead && photos.length && !error) start();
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

  async function addSheets(files) {
    const mine = owner();
    error = '';
    if (files.length + sheets.length > MAX_SHEETS) {
      error = `Up to ${MAX_SHEETS} Excel files can be read at a time.`;
      refresh();
      return;
    }
    setBusy('Opening the Excel files');
    const forms = [];
    const others = [];
    try {
      await loadUnzip();
      for (const f of files) {
        try {
          if (f.size > 15 * 1024 * 1024) throw new Excel.ExcelError('This Excel file is too large.');
          const book = Excel.open(new Uint8Array(await f.arrayBuffer()), window.fflate.unzipSync);
          if (Excel.isForm(book)) forms.push({ name: f.name, sheets: book });
          else others.push({ name: f.name.slice(0, 200), text: Excel.asText(book) });
        } catch (e) {
          if (!(e instanceof Excel.ExcelError)) console.error(e);
          throw new Error(`${f.name}: ${e instanceof Excel.ExcelError ? e.message : 'This file could not be read.'} Nothing was changed.`);
        }
      }
    } catch (e) {
      if (owner() === mine) { error = e.message; setBusy(''); }
      return;
    }
    if (owner() !== mine) return;
    setBusy('');
    const next = () => {
      sheets.push(...others);
      if (others.length) { start(); return; }
      if (report) report.form = false;
      refresh();
    };
    if (!forms.length) { next(); return; }
    const { reading, problems } = Excel.readForms(forms, s.activeYm);
    const fillForms = () => {
      if (reading.months.length) fill(reading, problems, true);
      else { error = problems.join(' ') || 'The form is empty.'; refresh(); }
      next();
    };
    const other = reading.shg_name && s.shg && ScanPlace.nameKey(reading.shg_name) !== ScanPlace.nameKey(s.shg);
    if (other) {
      askConfirm('Is this the right SHG?', `The form is for "${reading.shg_name}", but the cash book of "${s.shg}" is open. Use "My SHGs" to open another one.`,
        `Put it in "${s.shg}"`, true, fillForms);
    } else fillForms();
  }

  async function getForm() {
    try {
      const res = await fetch('SHG_Cashbook_Form.xlsx');
      if (!res.ok) throw new Error('missing');
      const type = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
      await saveFileBlob('SHG_Cashbook_Form.xlsx', new Blob([await res.arrayBuffer()], { type }));
    } catch (e) {
      error = 'The form could not be loaded. Connect to the internet and try again.';
      refresh();
    }
  }

  // ---------- Agent ----------
  /** A reading belongs to one SHG of one login. */
  const owner = () => (currentMobile ? `${currentMobile}/${account.bookId()}` : '');
  async function call(method, query, body) {
    let res;
    try {
      res = await fetch(agentUrl() + '/api/scan' + (query || ''), {
        method,
        headers: { 'x-scan-code': encodeURIComponent(read(CODE_KEY)), ...(body ? { 'content-type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined
      });
    } catch (e) {
      throw Object.assign(new Error(inApp
        ? `The agent at ${agentUrl()} could not be reached. Check the internet connection and the agent address.`
        : 'No internet connection. Your photos are still here. Please try again.'), { offline: true });
    }
    const data = await res.json().catch(() => null);
    if (res.ok && data) return data;
    if (res.status === 429) throw Object.assign(new Error('Too many requests. Please wait a minute and try again.'), { offline: true });
    throw Object.assign(
      new Error((data && data.error) || 'Photo reading is not available on this site. It needs the hosting described in the README.'),
      { status: res.status }
    );
  }

  async function start() {
    if (busy || !(photos.length + sheets.length)) return;
    if (!ready()) { askCode = true; refresh(); return; }
    const mine = owner();
    error = '';
    if (!report || !report.form) report = null;
    setBusy('Sending your records');
    try {
      const now = new Date();
      const { id } = await call('POST', '', {
        images: photos.map(p => ({ type: p.type, data: p.data })),
        sheets,
        context: {
          shg: s.shg || '',
          ym: s.activeYm,
          today: iso(now.getFullYear(), now.getMonth(), now.getDate()),
          members: s.mem.filter(m => m.n || m.as).map(m => ({ id: m.id, name: m.n, name_as: m.as }))
        }
      });
      write(JOB_KEY, JSON.stringify({ id, owner: mine, at: Date.now() }));
      await follow(id, mine, Date.now());
    } catch (e) {
      fail(e);
    }
  }

  function fail(e) {
    if (e.status === 401) {
      write(CODE_KEY, '');
      askCode = true;
    }
    error = e.message;
    setBusy('');
  }

  async function follow(id, mine, startedAt) {
    setBusy('Reading your records');
    for (;;) {
      await wait(3000);
      if (owner() !== mine) { busy = ''; return; } // logged out: resume() picks it up at the next login
      let job;
      try {
        job = await call('GET', '?id=' + encodeURIComponent(id));
      } catch (e) {
        if (!e.offline || Date.now() - startedAt > GIVE_UP_MS) { write(JOB_KEY, ''); throw e; }
        continue;
      }
      if (owner() !== mine) { busy = ''; return; }
      if (job.state === 'done') {
        write(JOB_KEY, '');
        fill(job.reading, job.problems || []);
        call('DELETE', '?id=' + encodeURIComponent(id)).catch(() => {});
        return;
      }
      if (job.state === 'failed') { write(JOB_KEY, ''); throw new Error(job.error); }
      if (Date.now() - startedAt > GIVE_UP_MS) {
        write(JOB_KEY, '');
        throw new Error('Reading took too long. Please try again with fewer photos.');
      }
      if (busy !== job.step) setBusy(job.step);
    }
  }

  /** Phones often close a page while it waits. Continue the reading when the user comes back. */
  function resume() {
    photos = [];
    sheets = [];
    error = '';
    report = null;
    askCode = false;
    if (busy) return;
    let job = null;
    try { job = JSON.parse(read(JOB_KEY)); } catch (e) {}
    if (job && job.owner === owner()) follow(job.id, job.owner, job.at).catch(fail);
  }

  // ---------- Filling the cash book ----------
  function fill(reading, problems, form) {
    const before = JSON.stringify(s);
    const next = JSON.parse(before);
    const live = s;
    let result;
    try {
      // analyzeMonth() works on the global `s`, so point it at the copy while placing.
      s = next;
      result = ScanPlace.place(next, reading, {
        emptyMonth: createEmptyMonth, analyze: analyzeMonth, assameseName: asTranslit
      });
      if (!s.months[s.activeYm]) activeMonth();
    } catch (e) {
      s = live;
      console.error(e);
      throw new Error('Your records were read but could not be put in the cash book. Nothing was changed.');
    }
    // A form filled just before stays in the same report, so one undo takes back everything.
    if (report && report.form && report.data === live) {
      result.rows.unshift(...report.rows);
      result.checks = [...report.checks.filter(c => !result.checks.some(x => x.ym === c.ym && x.name === c.name)), ...result.checks];
      result.months = [...new Set([...report.months, ...result.months])].sort();
      report = { ...result, problems: [...report.problems, ...problems], before: report.before, data: s };
    } else report = { ...result, problems, before, data: s, form: !!form };
    recheck();
    photos = [];
    sheets = [];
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
    const thumbs = photos.length ? `<div class="row2">${photos.map((p, i) => `
      <div style="position:relative">
        <img src="${p.url}" alt="Photo ${i + 1}" style="width:92px;height:116px;object-fit:cover;border-radius:8px;border:1px solid var(--bd);display:block">
        ${busy ? '' : `<button type="button" class="g" data-scan-drop="${i}" aria-label="Remove photo ${i + 1}" style="position:absolute;top:4px;right:4px;padding:2px 8px;min-height:28px">✕</button>`}
      </div>`).join('')}</div>` : '';
    const codeForm = `<form id="scan_code_form" class="r" style="margin:10px 0">
        ${inApp ? `<div class="fg" style="flex-basis:100%"><label for="scan_url">Agent address (the website link of your cash book)</label>
        <input id="scan_url" type="text" inputmode="url" autocapitalize="off" autocomplete="off" placeholder="your-site.netlify.app" value="${esc(agentUrl())}" required></div>` : ''}
        <div class="fg"><label for="scan_code">Access code (ask the person who runs this site)</label>
        <input id="scan_code" type="password" autocomplete="off" value="${esc(read(CODE_KEY))}" required></div>
        <button type="submit" class="b x" style="align-self:flex-end">Continue</button>
      </form>`;
    const pickers = `<div class="row2">
        <button type="button" class="b" data-scan-camera>Take a photo</button>
        <button type="button" class="b b-blue" data-scan-gallery>Choose photos</button>
        <button type="button" class="b b-blue" data-scan-excel>Upload Excel (up to ${MAX_SHEETS})</button>
        ${photos.length + sheets.length ? '<button type="button" class="b" data-scan-start>Read these records</button>' : ''}
      </div>`;
    return `<div class="card card-blue">
        <h3>Fill the cash book from photos or Excel</h3>
        <p class="m" style="margin:0 0 6px">Photograph the cash book page, savings sheet, loan ledger or bank passbook, up to ${MAX_PHOTOS} photos at a time, or upload up to ${MAX_SHEETS} Excel files. The entries go to their places by themselves.</p>
        <p style="margin:0 0 6px"><button type="button" class="g" data-scan-form>Get the Excel form</button> <small class="m">Every amount has its fixed place. The form is read on this device, without the photo agent.</small></p>
        ${error ? `<div class="err-box" role="alert">${esc(error)}</div>` : ''}
        ${thumbs}
        ${sheets.length ? `<p style="margin:0 0 6px">${sheets.map(x => esc(x.name)).join('<br>')}</p>` : ''}
        ${busy
          ? `<div class="ok-box" role="status">${esc(busy)}…<br><small>This can take a few minutes. You can use the other tabs meanwhile.</small></div>`
          : askCode ? codeForm : pickers}
        <input type="file" id="scan_camera" accept="image/*" capture="environment" style="display:none">
        <input type="file" id="scan_excel" accept=".xlsx,.xlsm,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" multiple style="display:none">
        <input type="file" id="scan_gallery" accept="image/*" multiple style="display:none">
        ${inApp && !busy && !askCode ? '<p style="margin:0 0 8px"><button type="button" class="g" data-scan-setup>Agent address and code</button></p>' : ''}
        <small class="m">Photos, member names and Excel files other than the form are sent to Claude (Anthropic) for reading. This site deletes them when reading starts.</small>
      </div>
      ${report && report.data === s ? reportHtml() : ''}`;
  }

  document.addEventListener('change', e => {
    if (!['scan_camera', 'scan_gallery', 'scan_excel'].includes(e.target.id)) return;
    const files = [...e.target.files];
    e.target.value = '';
    if (e.target.id === 'scan_excel') {
      if (files.length && !busy) addSheets(files);
      return;
    }
    // Chosen photos are read straight away. The camera gives one page at a time, so wait for the button.
    if (files.length && !busy) addPhotos(files, e.target.id === 'scan_gallery');
  });

  document.addEventListener('submit', e => {
    if (e.target.id !== 'scan_code_form') return;
    e.preventDefault();
    if (inApp) {
      const url = cleanUrl(document.getElementById('scan_url').value);
      if (!url) { error = 'The agent address must be a website link, such as your-site.netlify.app'; refresh(); return; }
      write(URL_KEY, url);
    }
    write(CODE_KEY, document.getElementById('scan_code').value.trim());
    askCode = false;
    error = '';
    if (photos.length + sheets.length) start(); else refresh();
  });

  document.addEventListener('click', e => {
    const b = e.target.closest('button');
    if (!b || !currentMobile) return;
    const x = b.dataset;
    if ('scanCamera' in x) document.getElementById('scan_camera').click();
    else if ('scanGallery' in x) document.getElementById('scan_gallery').click();
    else if ('scanExcel' in x) document.getElementById('scan_excel').click();
    else if ('scanForm' in x) getForm();
    else if ('scanStart' in x) start();
    else if (x.scanDrop != null) { photos.splice(+x.scanDrop, 1); refresh(); }
    else if ('scanSetup' in x) { askCode = true; error = ''; refresh(); }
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

  return { html, resume, inApp, agentUrl, isBusy: () => !!busy };
})();
