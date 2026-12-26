/* Members tab: fills the member list from an Excel file or a photo. Excel is read on this device by member-list.js,
   photos go to the site's reading service through scan.js. The user checks every row before it is added.
   Uses these from index.html: s, currentMobile, tab, view, esc, activeMonth, getMemOpenVal, asTranslit, ... */
const memberUpload = (() => {
  const MAX_PAGES = 3;
  let check = null; // { owner, ym, rows, shots }
  let error = '';
  const refresh = () => { if (currentMobile && tab === 0) view(); };
  const reset = () => { check = null; error = ''; };

  function show(rows, shots, mine, ym) {
    if (!rows.length) { error = 'No member names were found. The list needs a heading such as "Name" above the names.'; refresh(); return; }
    const M = s.months[ym];
    if (!M) return;
    check = { owner: mine, ym, shots, rows: MemberList.compare(rows, s.mem, m => getMemOpenVal(M, m) || '') };
    refresh();
    if (tab === 0) scrollTo(0, 0);
  }

  async function excel(files) {
    const mine = scan.owner();
    const ym = s.activeYm;
    reset();
    try {
      const books = await scan.openSheets(files);
      if (scan.owner() !== mine || s.activeYm !== ym) return;
      show(MemberList.read(books, ym), [], mine, ym);
    } catch (e) { error = e.message; refresh(); }
  }

  async function photo(files) {
    const mine = scan.owner();
    const ym = s.activeYm;
    reset();
    try {
      if (files.length > MAX_PAGES) throw new Error(`Up to ${MAX_PAGES} pages can be read at a time.`);
      const got = await scan.readMembers(files, ym);
      if (got && scan.owner() === mine) take(got, mine, ym);
    } catch (e) { if (scan.owner() === mine) { error = e.message; refresh(); } }
  }

  /** A reading from the service, also one that arrives after the page was closed in between. */
  function take({ reading, shots }, mine, ym) {
    show(reading.members.map(m => ({
      name: m.name, name_as: m.name_as, opening: m.opening === null ? '' : String(m.opening), known_id: m.known_id, unsure: m.unsure
    })), shots, mine, ym);
  }

  function add() {
    if (s.activeYm !== check.ym) switchWorkingMonth(check.ym);
    let done;
    try { done = MemberList.apply(s, activeMonth(), check.rows, asTranslit); } catch (e) { error = e.message; refresh(); return; }
    reset();
    saveAccountData(true);
    view();
    scrollTo(0, 0);
    const n = (k, t) => (k ? `${k} ${k === 1 ? 'member' : 'members'} ${t}` : '');
    showBanner(`${[n(done.added, 'added'), n(done.updated, 'updated')].filter(Boolean).join(', ')}.`, 'ok');
  }

  function checkHtml() {
    const box = (i, key, label, value, x = '') => `<label><span>${label}</span><input data-mb="${i}.${key}" value="${esc(value)}" ${x}></label>`;
    return `<div class="card card-emerald" id="member_check">
      <h3>Please check the members before adding</h3>
      <p class="m" style="margin:0 0 6px">${check.rows.length} ${check.rows.length === 1 ? 'name was' : 'names were'} found. Correct what is wrong and remove rows that are not members. The opening internal lending is for ${formatYmLabel(check.ym)}.</p>
      ${check.shots.length ? `<div style="max-height:38vh;overflow:auto;border:1px solid var(--bd);border-radius:8px;-webkit-overflow-scrolling:touch">${check.shots.map((u, i) => `<img src="${u}" alt="Page ${i + 1}" style="display:block;width:170%;max-width:none">`).join('')}</div>` : ''}
      ${check.rows.map((r, i) => `<div style="border-top:1px solid var(--bd);padding:8px 0">
        <div style="display:flex;justify-content:space-between;align-items:center"><strong>${i + 1}. ${r.isNew ? 'New member' : 'Already in the list'}</strong><button type="button" class="g" data-mb-drop="${i}" aria-label="Remove row ${i + 1}">✕</button></div>
        <div class="chk">${box(i, 'name', 'Name (English)', r.name, 'maxlength="100"')}${box(i, 'name_as', 'Name (Assamese)', r.name_as, `maxlength="100" placeholder="${r.name ? 'filled by itself' : ''}"`)}${box(i, 'opening', 'Opening internal lending ₹', r.opening, `inputmode="decimal" maxlength="12"${r.unsure ? ' style="border:2px solid var(--bad)"' : ''}`)}</div>
        ${r.note ? `<p style="margin:2px 0 0;color:var(--bad);font-size:13px">${esc(r.note)}</p>` : ''}</div>`).join('')}
      ${error ? `<div class="err-box" role="alert">${esc(error)}</div>` : ''}
      <div class="row2"><button type="button" class="b" data-mb-add>Add to member list</button><button type="button" class="g" data-mb-cancel>Cancel</button></div>
    </div>`;
  }

  const waiting = () => !!check && check.owner === scan.owner() && !scan.isBusy();
  function html() {
    if (waiting()) return checkHtml();
    const busy = scan.isBusy();
    return `<div class="card card-blue" id="member_upload">
      <h3>Fill the member list from Excel or a photo</h3>
      <p class="m" style="margin:0 0 8px">The list can have these columns: <strong>Name (English)</strong>, <strong>Name (Assamese)</strong>, <strong>Opening internal lending ₹</strong>. Only one of the names is needed. You check everything before it is added.</p>
      ${error ? `<div class="err-box" role="alert">${esc(error)}</div>` : ''}
      ${busy ? `<div class="ok-box" role="status">${esc(scan.busyText())}…<br><small>Please keep this page open.</small></div>`
    : `<div class="row2"><button type="button" class="b b-blue" data-mb-pick="mb_excel">Upload Excel</button>
        <button type="button" class="b" data-mb-pick="mb_camera">Take a photo</button>
        <button type="button" class="b b-blue" data-mb-pick="mb_gallery">Choose photo</button></div>`}
      <input type="file" id="mb_excel" accept=".xlsx,.xlsm,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" multiple style="display:none">
      <input type="file" id="mb_camera" accept="image/*" capture="environment" style="display:none">
      <input type="file" id="mb_gallery" accept="image/*,application/pdf" multiple style="display:none">
      <small class="m">Excel is read on this device. Photos are sent through this app's website to Google's reading service (Gemini), only to read them. The website deletes them straight after. If it uses Google's free service, Google may use what is sent to improve its products.</small>
    </div>`;
  }

  document.addEventListener('input', e => {
    const at = e.target.dataset && e.target.dataset.mb;
    if (!at || !check) return;
    const [i, key] = at.split('.');
    check.rows[+i][key] = e.target.value;
  });
  document.addEventListener('change', e => {
    if (!['mb_excel', 'mb_camera', 'mb_gallery'].includes(e.target.id)) return;
    const files = [...e.target.files];
    e.target.value = '';
    if (!files.length || scan.isBusy()) return;
    if (e.target.id === 'mb_excel') excel(files); else photo(files);
  });
  document.addEventListener('click', e => {
    const b = e.target.closest('button');
    if (!b || !currentMobile) return;
    const x = b.dataset;
    if (x.mbPick) document.getElementById(x.mbPick).click();
    else if (x.mbDrop != null) { check.rows.splice(+x.mbDrop, 1); if (!check.rows.length) reset(); refresh(); }
    else if ('mbAdd' in x) add();
    else if ('mbCancel' in x) { reset(); refresh(); }
  });

  return { html, waiting, reset, take };
})();
