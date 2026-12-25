/* One login with its SHGs, kept on this device and online.
   Uses these from index.html: s, currentMobile, currentPin, dirty, view, openAccount, normalizeState, writeLocalAccount, ...

   The open SHG is always the global `s`. `me` holds the rest: which SHG is open, the other SHGs, and for each
   the online version number it is based on. Changes are saved on the device first, then sent. */
const account = (() => {
  let me = null;        // { online, token, backup, bk, book, books: { id: { rev, dirty, at, data? } }, gone: [id] }; no data for the open one
  let typedPin = '';    // only in memory, to get a new sign-in when the internet was away at login
  let last = '';        // the open SHG as it was last saved, to see whether anything changed
  let state = '';       // ok | busy | wait | signin | full
  let note = '';
  let running = false;
  let again = false;
  let timer = 0;
  let retried = false;  // one new sign-in per visit
  let visit = 0;        // changes at every login and logout, so that late answers are ignored

  const box = () => $('#acct_dlg');
  const show = html => { $('#acct_dlg_body').innerHTML = html; box().classList.add('open'); };
  const close = () => { box().classList.remove('open'); $('#acct_dlg_body').innerHTML = ''; };
  const newId = () => Array.from(crypto.getRandomValues(new Uint8Array(10)), b => b.toString(16).padStart(2, '0')).join('');
  const same = data => JSON.stringify(normalizeState(data));
  const isEmpty = d => !d || (!d.shg && !(d.mem || []).some(m => m.n || m.as) && !Object.values(d.months || {}).some(M =>
    [M.oc, M.ob, ...(M.sv || []).map(w => w.a), ...Object.values(M.memOpen || {})].some(v => parseFloat(v))
    || Object.keys(M.L || {}).some(k => (M.L[k] || []).length)));
  const dataOf = id => (id === me.book ? s : me.books[id].data);

  // ---------- Talking to the site ----------
  /** { status, body }. Status 0: no internet, or this site has no online saving. */
  async function call(method, path, body, token) {
    const base = scan.agentUrl();
    if (inApp && !base) return { status: 0, body: {} };
    try {
      const res = await fetch(base + path, {
        method,
        headers: { ...(token ? { authorization: `Bearer ${currentMobile}.${token}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined
      });
      const json = await res.json().catch(() => null);
      if (res.status === 429) return { status: 0, body: { error: (json && json.error) || 'Too many tries. Please wait a minute.' } };
      return json && res.status < 500 ? { status: res.status, body: json } : { status: 0, body: {} };
    } catch (e) { return { status: 0, body: {} }; }
  }
  const sign = body => call('POST', '/api/login', body);

  /** Asks the site something in the name of this login; signs in again when needed. */
  async function ask(method, path, body) {
    const mine = visit;
    if (!me || !me.online) return { status: 401, body: { error: 'Reading handwriting needs a login that is kept online. Connect to the internet, press "Save online" on top and try again.' } };
    for (let i = 0; i < 2; i++) {
      if (!me.token) {
        if (!typedPin) break;
        const r = await sign({ do: 'login', mobile: currentMobile, pin: typedPin });
        if (visit !== mine) return { status: 0, body: {} };
        if (r.status !== 200) return r;
        me.token = r.body.token;
        me.backup = r.body.backup;
        store();
      }
      const r = await call(method, path, body, me.token);
      if (visit !== mine) return { status: 0, body: {} };
      if (r.status !== 401) return r;
      me.token = '';
      store();
    }
    return { status: 401, body: { error: 'You were signed out. Please log out, log in with your PIN and send the photos again.' } };
  }

  // ---------- On this device ----------
  function store() {
    const keep = getSession() === currentMobile;
    writeLocalAccount(currentMobile, {
      mobile: currentMobile, pin: currentPin, data: s, updatedAt: new Date().toISOString(),
      account: { ...me, token: keep ? me.token : '' }
    });
  }

  /** Called when a login opens. `rec` may come from an earlier version without SHG list. */
  function begin(rec, pin) {
    visit++;
    typedPin = pin || '';
    state = '';
    note = '';
    running = false;
    retried = false;
    me = rec.account && rec.account.books && rec.account.books[rec.account.book]
      ? JSON.parse(JSON.stringify(rec.account)) : null;
    if (!me) {
      const id = newId();
      me = { online: false, token: '', book: id, books: { [id]: { rev: 0, dirty: true, at: 0 } }, gone: [] };
    }
    if (rec.bk) me.bk = rec.bk;
    last = same(rec.data);
    if (me.online) sync();
  }

  function end() {
    if (me && me.token) {
      call('POST', '/api/books?logout', null, me.token);
      me.token = '';
      store();
    }
    visit++;
    clearTimeout(timer);
    me = null;
    typedPin = '';
    close();
  }

  /** The open SHG was changed: save it here now and online a little later. */
  function saved() {
    const cur = same(s);
    if (cur !== last) {
      last = cur;
      Object.assign(me.books[me.book], { dirty: true, at: Date.now() });
    }
    store();
    if (me.online && me.books[me.book].dirty) {
      clearTimeout(timer);
      timer = setTimeout(sync, 3000);
    }
  }

  function open(id, data) {
    if (id !== me.book && me.books[me.book]) me.books[me.book].data = s;
    me.book = id;
    delete me.books[id].data;
    s = normalizeState(data);
    last = same(s);
    dirty = false;
    const { y, m } = parseYm(s.activeYm);
    repCfg = { mode: 'single', singleYm: s.activeYm, fromM: m, fromY: y, toM: m, toY: y };
    store();
    scan.resume();
    view();
  }

  function add(data) {
    const id = newId();
    me.books[id] = { rev: 0, dirty: true, at: Date.now() };
    open(id, data || createDefaultState());
  }

  /** Forgets an SHG on this device. Another one opens, or an empty one. */
  function drop(id) {
    delete me.books[id];
    if (id !== me.book) return;
    const next = Object.keys(me.books)[0];
    if (next) open(next, me.books[next].data);
    else add();
  }

  /** Empties the open SHG. It stays open with its name; the other SHGs are not touched. */
  function erase() {
    const id = me.book;
    me.fresh = true; // an empty SHG that the user wants to keep
    open(id, createDefaultState(s.shg));
    Object.assign(me.books[id], { dirty: true, at: Date.now() });
    store();
    if (me.online) sync();
  }

  /** Takes an SHG out of the list, here and online. */
  function remove(id) {
    if (me.books[id].rev) me.gone.push(id);
    drop(id);
    store();
    if (me.online) sync();
  }

  // ---------- Online copy ----------
  const setState = (st, text) => {
    state = st;
    note = text || '';
    badge();
  };

  async function sync() {
    if (!me || !me.online) return;
    if (running) { again = true; return; }
    if (dirty) saveAccountData(true);
    clearTimeout(timer);
    running = true;
    again = false;
    const mine = visit;
    setState('busy');
    let result = ['wait'];
    try { result = await exchange(() => visit !== mine); } catch (e) { console.error('Online saving failed:', e); }
    if (visit !== mine) return;
    running = false;
    setState(...result);
    if (again) sync();
  }

  /** Brings this device and the online copy together. Returns the state to show. */
  async function exchange(left) {
    if (!me.token) {
      if (!typedPin) return ['signin', 'Please enter your PIN to go on saving online.'];
      const r = await sign({ do: 'login', mobile: currentMobile, pin: typedPin });
      if (left()) return [];
      if (r.status !== 200) {
        if (!r.status) return ['wait'];
        typedPin = '';
        return ['signin', r.body.reason === 'pin' ? 'Your PIN was changed on another device. Please enter the new PIN.' : r.body.error];
      }
      me.token = r.body.token;
      me.backup = r.body.backup;
      store();
    }
    const api = (method, query, body) => call(method, '/api/books' + query, body, me.token);
    const signedOut = () => {
      me.token = '';
      store();
      if (typedPin && !retried) { retried = true; again = true; return ['busy']; } // signs in again with the PIN from the login
      return ['signin', 'You were signed out. Please enter your PIN to go on saving online.'];
    };

    for (const id of [...me.gone]) {
      const r = await api('DELETE', '?id=' + id);
      if (left()) return [];
      if (r.status === 401) return signedOut();
      if (r.status !== 200) return ['wait'];
      me.gone = me.gone.filter(x => x !== id);
      store();
    }

    for (let round = 0; round < 3; round++) {
      const list = await api('GET', '');
      if (left()) return [];
      if (list.status === 401) return signedOut();
      if (list.status !== 200) return ['wait'];
      const remote = {};
      list.body.books.forEach(b => { remote[b.id] = b; });

      for (const r of list.body.books) {
        const mineNow = me.books[r.id];
        if (me.gone.includes(r.id)) continue;
        if (r.gone) {
          if (mineNow && !mineNow.dirty && r.rev > mineNow.rev) drop(r.id);
          else if (mineNow) mineNow.rev = r.rev;
          continue;
        }
        if (mineNow && r.rev === mineNow.rev) continue;
        const got = await api('GET', '?id=' + r.id);
        if (left()) return [];
        if (got.status !== 200 || !got.body.data) return ['wait'];
        if (dirty) saveAccountData(true); // typed while waiting
        const cur = me.books[r.id];
        if (cur && cur.dirty && same(dataOf(r.id)) !== same(got.body.data)) {
          const keepMine = await askWhich(dataOf(r.id), got.body.data, cur.at, got.body.at);
          if (left()) return [];
          if (keepMine === null) return ['wait'];
          if (dirty) saveAccountData(true);
          if (keepMine) { cur.rev = got.body.rev; store(); continue; }
          const put = await api('PUT', `?id=${r.id}&old=keep`, { base: 0, data: dataOf(r.id) });
          if (left()) return [];
          if (put.status !== 200) return ['wait'];
        }
        const fresh = { rev: got.body.rev, dirty: false, at: got.body.at };
        me.books[r.id] = fresh;
        if (r.id === me.book) open(r.id, got.body.data);
        else fresh.data = got.body.data;
        store();
      }

      // A new phone starts with an empty cash book. Once the real ones have arrived it only gets in the way.
      const real = Object.keys(me.books).filter(id => !isEmpty(dataOf(id))).sort((a, b) => me.books[b].at - me.books[a].at);
      if (real.length && !me.books[me.book].rev && isEmpty(s) && !me.fresh) drop(me.book);

      let changed = false;
      for (const id of Object.keys(me.books)) {
        const b = me.books[id];
        if (!remote[id] && b.rev) { b.rev = 0; b.dirty = true; }
        if (!b.dirty || (!b.rev && isEmpty(dataOf(id)))) continue;
        const sent = b.at;
        const put = await api('PUT', '?id=' + id, { base: b.rev, data: dataOf(id) });
        if (left()) return [];
        if (put.status === 401) return signedOut();
        if (put.status === 409) { changed = true; continue; }
        if (put.status === 400 || put.status === 413) return ['full', put.body.error];
        if (put.status !== 200) return ['wait'];
        b.rev = put.body.rev;
        if (b.at === sent) b.dirty = false; else again = true;
        store();
      }
      if (!changed) return ['ok'];
    }
    return ['wait'];
  }

  const when = t => (t ? new Date(t).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : 'unknown time');

  /** The same SHG was changed on two devices. Resolves true to keep this device's copy, null if not answered. */
  function askWhich(mine, theirs, mineAt, theirsAt) {
    return new Promise(res => {
      const months = d => Object.keys(d.months).sort().map(formatYmLabel).join(', ');
      show(`<p><strong>${esc(mine.shg || theirs.shg || 'This SHG')}</strong> was changed on this device and on another one. Which copy should be used?</p>
        <p class="m">This device: changed ${esc(when(mineAt))}<br>${esc(months(mine))}</p>
        <p class="m">Other device: changed ${esc(when(theirsAt))}<br>${esc(months(theirs))}</p>
        <div class="row2"><button type="button" class="b" data-which="mine">Use this device's copy</button>
        <button type="button" class="b b-blue" data-which="theirs">Use the other copy</button></div>
        <small class="m">The other one is not lost. You find it under "Earlier online copies" in the Cash Book tab.</small>`);
      const watch = setInterval(() => { if (!document.querySelector('[data-which]')) { clearInterval(watch); res(null); } }, 500);
      $('#acct_dlg_body').querySelectorAll('[data-which]').forEach(b => {
        b.onclick = () => { clearInterval(watch); close(); res(b.dataset.which === 'mine'); };
      });
    });
  }

  // ---------- Login screen ----------
  /** Opens a login that exists online but not (or with an old PIN) on this device. Returns an error text or ''. */
  function enter(mob, pinHash, pin, token, keep, backup) {
    const rec = readLocalAccount(mob);
    const known = rec && rec.account && rec.account.books;
    const id = newId();
    // What was only on this device stays and goes online with the rest.
    const next = known ? { ...rec, pin: pinHash } : {
      mobile: mob, pin: pinHash, data: rec ? rec.data : createDefaultState(),
      account: { online: true, book: id, books: { [id]: { rev: 0, dirty: true, at: 0 } }, gone: [] }
    };
    Object.assign(next.account, { online: true, token, backup });
    setLastMobile(mob);
    setSession(keep ? mob : '');
    openAccount(mob, next, '', pin);
    store();
    if (!backup) pins('Choose a backup PIN now. With it you can open your account again if you forget your PIN.');
  }

  async function login(mob, pin, keep) {
    const rec = readLocalAccount(mob);
    const r = await sign({ do: 'login', mobile: mob, pin });
    if (r.status === 200) { enter(mob, await hashPin(mob, pin), pin, r.body.token, keep, r.body.backup); return ''; }
    if (r.status === 404 && rec) return 'Incorrect PIN. Please try again, or tap "Forgot PIN?".';
    if (r.status === 404) return 'This mobile number is not registered. Tap "Not an existing user? Register", or restore a backup or cash book PDF below.';
    if (r.status) return r.body.error;
    return rec ? 'Incorrect PIN. If you changed it on another device, connect to the internet and try again.'
      : r.body.error || 'This number is not on this device yet, and the online copy could not be reached. Check the internet connection and try again.';
  }

  /** Returns { error } or { token, backup } or {} when only this device could be used. */
  async function register(mob, pin, backup) {
    const r = await sign({ do: 'register', mobile: mob, pin, backup });
    if (r.status === 200) return r.body;
    return r.status ? { error: r.body.error } : {};
  }

  const pinField = (id, label, extra = '') => `<div class="fg"><label for="${id}">${label}</label>
    <input id="${id}" class="pin-input" type="password" inputmode="numeric" maxlength="4" pattern="[0-9]{4}" autocomplete="new-password" required ${extra}></div>`;
  // A login made earlier can still have a PIN of 6 digits.
  const oldPinField = (id, label) => pinField(id, label).replace('maxlength="4" pattern="[0-9]{4}" autocomplete="new', 'maxlength="6" pattern="[0-9]{4}([0-9]{2})?" autocomplete="current');
  const backupHash = (mob, code) => hashPin(mob, 'backup' + code);

  function forgot() {
    show(`<h3 style="margin-top:0">Forgot PIN</h3>
      <p class="m">Your backup PIN lets you choose a new PIN. Your cash books come back from the online copy, also on a new phone.</p>
      <form id="acct_forgot">
        <div class="fg"><label for="fg_mob">Mobile number</label><input id="fg_mob" type="tel" inputmode="numeric" maxlength="10" pattern="[0-9]{10}" value="${esc(getLastMobile())}" required></div>
        ${pinField('fg_code', '4-digit backup PIN')}
        ${pinField('fg_pin', 'New 4-digit PIN')}
        ${pinField('fg_pin2', 'New PIN again')}
        <div id="acct_err" role="alert"></div>
        <div class="row2"><button type="submit" class="b">Set new PIN</button><button type="button" class="g" data-acct-close>Cancel</button></div>
      </form>
      <p style="margin:0 0 6px"><button type="button" class="g" data-old-code>I only have the older 16-letter recovery code</button></p>
      <small class="m">No backup PIN? On a device that is still signed in, open "My SHGs", then "PIN and backup PIN". Or restore your backup file or cash book PDF.</small>`);
  }

  /** Change the PIN, the backup PIN, or both. */
  function pins(why = '') {
    if (!me.online) { connect(); return; }
    show(`<h3 style="margin-top:0">PIN and backup PIN</h3>
      ${why ? `<p>${esc(why)}</p>` : ''}
      <p class="m">For mobile number +91 ${esc(currentMobile)}, the same on every device. Leave a field empty to keep what you have.</p>
      <form id="acct_pins">
        ${oldPinField('ap_pin', 'Your present PIN')}
        ${pinField('ap_new', 'New 4-digit PIN').replace(' required', '')}
        ${pinField('ap_backup', me.backup ? 'New 4-digit backup PIN' : 'Backup PIN (4 digits, for "Forgot PIN")').replace(' required', me.backup ? '' : ' required')}
        <div id="acct_err" role="alert"></div>
        <div class="row2"><button type="submit" class="b">Save</button><button type="button" class="g" data-acct-close>${why ? 'Later' : 'Cancel'}</button></div>
      </form>`);
  }

  /** Turn on online saving, or sign in again. */
  function connect() {
    const again = me.online;
    show(`<h3 style="margin-top:0">${again ? 'Enter your PIN' : 'Save online'}</h3>
      <p class="m">${again ? esc(note || 'Your PIN is needed to save online.')
    : 'Your cash books stay on this device and a copy is kept online, so nothing is lost if the phone breaks. Only your login can open them in this app. The person who runs this site can see the stored copies.'}</p>
      <form id="acct_connect">
        ${again ? oldPinField('ac_pin', 'PIN') : pinField('ac_pin', '4-digit PIN for this mobile number (you can keep the one you have)')
    + pinField('ac_pin2', 'PIN again') + pinField('ac_backup', '4-digit backup PIN, different from the PIN (for "Forgot PIN" or a new phone)')}
        <div id="acct_err" role="alert"></div>
        <div class="row2"><button type="submit" class="b">${again ? 'Continue' : 'Save online'}</button><button type="button" class="g" data-acct-close>Not now</button></div>
      </form>`);
  }

  const complain = t => { const e = $('#acct_err'); if (e) e.innerHTML = t ? `<div class="err-box">${esc(t)}</div>` : ''; };
  const NO_NET = 'The online copy could not be reached. Check the internet connection and try again.';

  /** The number is only on this device: its backup PIN is checked here. Returns an error text or ''. */
  async function resetHere(mob, rec, code, pin) {
    const bk = rec.bk || (rec.account && rec.account.bk);
    if (!bk) return 'This number is saved only on this device and has no backup PIN. Restore your backup file or cash book PDF with another login.';
    if (await backupHash(mob, code) !== bk) return 'The backup PIN is not correct.';
    if (pin === code) return 'The new PIN must be different from the backup PIN.';
    const next = { ...rec, pin: await hashPin(mob, pin) };
    writeLocalAccount(mob, next);
    setLastMobile(mob);
    setSession(mob);
    close();
    openAccount(mob, next, 'Your new PIN is set.', pin);
    return '';
  }

  document.addEventListener('submit', async e => {
    const f = e.target;
    if (!['acct_connect', 'acct_forgot', 'acct_pins'].includes(f.id)) return;
    e.preventDefault();
    const button = f.querySelector('[type=submit]');
    const val = id => ($(id) ? $(id).value.trim() : '');
    const problem = r => (r.status ? r.body.error : r.body.error || NO_NET);
    button.disabled = true;
    complain('');
    try {
      if (f.id === 'acct_forgot') {
        const [mob, code, pin] = [val('#fg_mob'), val('#fg_code'), val('#fg_pin')];
        if (pin !== val('#fg_pin2')) { complain('The two new PINs are not the same.'); return; }
        const r = await sign({ do: 'recover', mobile: mob, code, pin });
        if (r.status === 200) {
          close();
          enter(mob, await hashPin(mob, pin), pin, r.body.token, true, r.body.backup);
          return;
        }
        const rec = readLocalAccount(mob);
        const onlyHere = rec && !(rec.account && rec.account.online);
        complain(onlyHere && (!r.status || r.status === 404) ? await resetHere(mob, rec, code, pin) : problem(r));
        return;
      }
      const mine = visit;
      if (f.id === 'acct_pins') {
        const [pin, newPin, backup] = [val('#ap_pin'), val('#ap_new'), val('#ap_backup')];
        if (!newPin && !backup) { complain('Enter a new PIN, a new backup PIN, or both.'); return; }
        const r = await sign({ do: 'change', mobile: currentMobile, pin, ...(newPin ? { newPin } : {}), ...(backup ? { backup } : {}) });
        if (visit !== mine) return;
        if (r.status !== 200) { complain(problem(r)); return; }
        typedPin = newPin || pin;
        currentPin = await hashPin(currentMobile, typedPin);
        me.backup = r.body.backup;
        store();
        close();
        view();
        showBanner(`${[newPin && 'Your new PIN', backup && 'Your backup PIN'].filter(Boolean).join(' and ')} is saved for +91 ${currentMobile}. Please remember it.`, 'ok');
        return;
      }
      const pin = val('#ac_pin');
      let r;
      if (!me.online && !f.dataset.exists) {
        if (pin !== val('#ac_pin2')) { complain('The two PINs are not the same.'); return; }
        r = await sign({ do: 'register', mobile: currentMobile, pin, backup: val('#ac_backup') });
        if (visit !== mine) return;
        if (r.status === 409) {
          f.dataset.exists = '1';
          ['#ac_pin2', '#ac_backup'].forEach(id => $(id).closest('.fg').remove());
          $('#ac_pin').closest('.fg').outerHTML = oldPinField('ac_pin', 'PIN of your online account');
          complain('This mobile number already has an online account. Enter its PIN to join this device to it.');
          return;
        }
      } else r = await sign({ do: 'login', mobile: currentMobile, pin });
      if (visit !== mine) return;
      if (r.status !== 200) { complain(problem(r)); return; }
      currentPin = await hashPin(currentMobile, pin);
      typedPin = pin;
      Object.assign(me, { online: true, token: r.body.token, backup: r.body.backup });
      store();
      close();
      view();
      sync();
    } finally { button.disabled = false; }
  });

  // ---------- SHG list and earlier copies ----------
  function list() {
    if (dirty) saveAccountData(true);
    const rows = Object.keys(me.books).map(id => {
      const d = dataOf(id);
      const people = d.mem.filter(m => m.n || m.as).length;
      return `<li style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin:0 0 8px">
        <span><strong>${esc(d.shg || 'SHG without a name')}</strong><br><small class="m">${people} ${people === 1 ? 'member' : 'members'}, ${esc(formatYmLabel(d.activeYm))}</small></span>
        <span style="white-space:nowrap">${id === me.book ? '<span class="m">Open now</span>' : `<button type="button" class="b" data-shg-open="${id}">Open</button>`} <button type="button" class="g" data-shg-remove="${id}" aria-label="Remove ${esc(d.shg || 'this SHG')}">Remove</button></span></li>`;
    }).join('');
    show(`<h3 style="margin-top:0">My SHGs</h3><ul style="list-style:none;padding:0;margin:0 0 10px">${rows}</ul>
      <div class="row2"><button type="button" class="b b-blue" data-shg-add>Add another SHG</button><button type="button" class="g" data-pins>PIN and backup PIN</button><button type="button" class="g" data-acct-close>Close</button></div>`);
  }

  async function versions() {
    if (!me.online) { connect(); return; }
    const mine = visit;
    const id = me.book;
    show('<p>Looking for earlier copies…</p>');
    const r = await call('GET', `/api/books?id=${id}&old=`, null, me.token);
    if (visit !== mine) return;
    const names = r.status === 200 ? r.body.versions : [];
    show(`<h3 style="margin-top:0">Earlier online copies</h3>
      ${r.status !== 200 ? `<div class="err-box">${esc(NO_NET)}</div>` : names.length
    ? `<p class="m">How the cash book was before the first change of each day.</p><ul style="padding-left:0;list-style:none">${names.map(n =>
      `<li style="margin:0 0 6px"><button type="button" class="g" data-version="${esc(n)}">${n.slice(8, 10)}/${n.slice(5, 7)}/${n.slice(0, 4)}${n.length > 10 ? ' (copy not used)' : ''}</button></li>`).join('')}</ul>`
    : '<p>There are no earlier copies yet.</p>'}
      <div class="row2"><button type="button" class="g" data-acct-close>Close</button></div>`);
  }

  async function restoreVersion(name) {
    const mine = visit;
    const id = me.book;
    const r = await call('GET', `/api/books?id=${id}&old=${encodeURIComponent(name)}`, null, me.token);
    if (visit !== mine || id !== me.book) return;
    close();
    if (r.status !== 200) { showBanner(NO_NET, 'err'); return; }
    askConfirm('Go back to this copy', `${r.body.data.shg || 'This SHG'} goes back to the copy last changed ${when(r.body.at)}. Download a backup first if you may need the present entries.`, 'Use this copy', true, () => {
      s = normalizeState(r.body.data);
      saveAccountData(true);
      open(me.book, s);
      showBanner('The earlier copy is open now.', 'ok');
    });
  }

  document.addEventListener('click', e => {
    const b = e.target.closest('button');
    if (!b) return;
    const x = b.dataset;
    if ('acctClose' in x) close();
    else if ('forgotPin' in x) forgot();
    else if ('oldCode' in x) {
      $('#fg_code').closest('.fg').outerHTML = '<div class="fg"><label for="fg_code">Recovery code</label><input id="fg_code" type="text" autocapitalize="characters" autocomplete="off" required></div>';
      b.remove();
    }
    if (!currentMobile || !me) return;
    const busy = ('shgAdd' in x || x.shgOpen || x.shgRemove) && scan.isBusy();
    if (busy) { close(); showBanner('Please wait until your records have been read, then change the SHG.', 'err'); return; }
    if ('shgs' in x) list();
    else if ('pins' in x) pins();
    else if ('online' in x) { if (!me.online || state === 'signin') connect(); else sync(); }
    else if ('versions' in x) versions();
    else if (x.version) restoreVersion(x.version);
    else if (x.shgOpen) { close(); open(x.shgOpen, me.books[x.shgOpen].data); }
    else if (x.shgRemove) {
      const id = x.shgRemove;
      const name = dataOf(id).shg || 'SHG without a name';
      close();
      askConfirm(`Remove "${name}"`, `"${name}" is taken out of your list with all its months${me.online ? ', here, online and on your other devices, with its earlier copies' : ''}. This cannot be undone. Your other SHGs stay.`, 'Remove this SHG', true, () => {
        if (!me || !me.books[id]) return;
        remove(id);
        view();
        showBanner(`"${name}" was removed.`, 'ok');
      });
    }
    else if ('shgAdd' in x) {
      close();
      me.fresh = true; // the user wants an empty one
      add();
      tab = 0;
      view();
      $('#shg').focus();
    }
  });

  window.addEventListener('online', () => sync());
  document.addEventListener('visibilitychange', () => { if (!document.hidden) sync(); });

  // ---------- Header ----------
  const LABEL = {
    ok: 'Saved online', busy: 'Saving online…', wait: 'Not online yet. Tap to try again', signin: 'Enter PIN to save online', full: 'Not saved online'
  };
  function badge() {
    const el = $('#online_state');
    if (!el || !me) return;
    el.textContent = me.online ? LABEL[state] || LABEL.wait : 'Only on this device';
    el.title = note;
    if (state === 'full' && note) showBanner(note, 'err');
    const n = Object.keys(me.books).length;
    $('#shgs_btn').textContent = n > 1 ? `My SHGs (${n})` : 'My SHGs';
  }
  const card = () => (me && !me.online ? `<div class="card card-amber"><h3>Your cash book is only on this device</h3>
      <p class="m" style="margin:0 0 8px">Save it online too, so it is not lost if the phone breaks, and open it on any device with your login.</p>
      <button type="button" class="b" data-online>Save online</button></div>`
    : me && me.online && me.backup === false ? `<div class="card card-amber"><h3>Set your backup PIN</h3>
      <p class="m" style="margin:0 0 8px">With this 4-digit PIN you can open your account again if you forget your PIN or change your phone.</p>
      <button type="button" class="b" data-pins>Set backup PIN</button></div>` : '');

  return { ask, begin, end, saved, erase, login, register, enter, backupHash, badge, card, sync, bookId: () => (me ? me.book : ''), isOnline: () => !!(me && me.online) };
})();
