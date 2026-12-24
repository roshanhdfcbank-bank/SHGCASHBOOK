/* One login with its SHGs, kept on this device and online.
   Uses these from index.html: s, currentMobile, currentPin, dirty, view, openAccount, normalizeState, writeLocalAccount, ...

   The open SHG is always the global `s`. `me` holds the rest: which SHG is open, the other SHGs, and for each
   the online version number it is based on. Changes are saved on the device first, then sent. */
const account = (() => {
  let me = null;        // { online, token, book, books: { id: { rev, dirty, at, data? } }, gone: [id] }; no data for the open one
  let typedPin = '';    // only in memory, to get a new sign-in when the internet was away at login
  let last = '';        // the open SHG as it was last saved, to see whether anything changed
  let state = '';       // ok | busy | wait | signin | full
  let note = '';
  let running = false;
  let again = false;
  let timer = 0;
  let after = null;     // what to go on with after signing in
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
    if (scan.inApp && !base) return { status: 0, body: {} };
    try {
      const res = await fetch(base + path, {
        method,
        headers: { ...(token ? { authorization: `Bearer ${currentMobile}.${token}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined
      });
      const json = await res.json().catch(() => null);
      if (res.status === 429) return { status: 0, body: { error: 'Too many tries. Please wait a minute.' } };
      return json && res.status < 500 ? { status: res.status, body: json } : { status: 0, body: {} };
    } catch (e) { return { status: 0, body: {} }; }
  }
  const sign = body => call('POST', '/api/login', body);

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
    after = null;
    me = rec.account && rec.account.books && rec.account.books[rec.account.book]
      ? JSON.parse(JSON.stringify(rec.account)) : null;
    if (!me) {
      const id = newId();
      me = { online: false, token: '', book: id, books: { [id]: { rev: 0, dirty: true, at: 0 } }, gone: [] };
    }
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

  function erase() {
    const id = me.book;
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
      store();
      goOn();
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
  function enter(mob, pinHash, pin, token, keep, code) {
    const rec = readLocalAccount(mob);
    const known = rec && rec.account && rec.account.online;
    const id = newId();
    const next = known ? { ...rec, pin: pinHash } : {
      mobile: mob, pin: pinHash, data: createDefaultState(),
      account: { online: true, book: id, books: { [id]: { rev: 0, dirty: true, at: 0 } }, gone: [] }
    };
    next.account.token = token;
    setLastMobile(mob);
    setSession(keep ? mob : '');
    openAccount(mob, next, '', pin);
    store();
    if (code) showCode(code);
  }

  async function login(mob, pin, keep) {
    const rec = readLocalAccount(mob);
    if (rec && !(rec.account && rec.account.online)) return 'Incorrect PIN. Please try again.';
    const r = await sign({ do: 'login', mobile: mob, pin });
    if (r.status === 200) { enter(mob, await hashPin(mob, pin), pin, r.body.token, keep); return ''; }
    if (r.status === 404) return 'This mobile number is not registered. Tap "Not an existing user? Register", or restore a backup or cash book PDF below.';
    if (r.status) return r.body.error;
    return rec ? 'Incorrect PIN. If you changed it on another device, connect to the internet and try again.'
      : r.body.error || 'This number is not on this device yet, and the online copy could not be reached. Check the internet connection and try again.';
  }

  /** Returns { error } or { code, token } or {} when only this device could be used. */
  async function register(mob, pin) {
    const r = await sign({ do: 'register', mobile: mob, pin });
    if (r.status === 200) return r.body;
    return r.status ? { error: r.body.error } : {};
  }

  function showCode(code) {
    show(`<h3 style="margin-top:0">Write down your recovery code</h3>
      <p>If you forget your PIN, only this code can open your account again. Write it in your SHG register. Do not share it.</p>
      <p style="font:700 20px monospace;text-align:center;letter-spacing:1px;user-select:all" id="rec_code">${esc(code)}</p>
      <div class="row2"><button type="button" class="b" data-acct-close>I have written it down</button></div>`);
  }

  function forgot() {
    show(`<h3 style="margin-top:0">Forgot PIN</h3>
      <form id="acct_forgot">
        <div class="fg"><label for="fg_mob">Mobile number</label><input id="fg_mob" type="tel" inputmode="numeric" maxlength="10" pattern="[0-9]{10}" value="${esc(getLastMobile())}" required></div>
        <div class="fg"><label for="fg_code">Recovery code</label><input id="fg_code" type="text" autocapitalize="characters" autocomplete="off" required></div>
        <div class="fg"><label for="fg_pin">New 6-digit PIN</label><input id="fg_pin" class="pin-input" type="password" inputmode="numeric" maxlength="6" pattern="[0-9]{6}" autocomplete="new-password" required></div>
        <div class="fg"><label for="fg_pin2">New PIN again</label><input id="fg_pin2" class="pin-input" type="password" inputmode="numeric" maxlength="6" pattern="[0-9]{6}" autocomplete="new-password" required></div>
        <div id="acct_err" role="alert"></div>
        <div class="row2"><button type="submit" class="b">Set new PIN</button><button type="button" class="g" data-acct-close>Cancel</button></div>
      </form>
      <small class="m">No recovery code? Restore your backup file or cash book PDF, or log in on a device that is still signed in.</small>`);
  }

  /** Turn on online saving, or sign in again. */
  function connect(why = '') {
    const again = me.online;
    show(`<h3 style="margin-top:0">${again ? 'Enter your PIN' : 'Save online'}</h3>
      ${why ? `<p>${esc(why)}</p>` : ''}<p class="m">${again ? esc(note || 'Your PIN is needed to save online.')
    : 'Your cash books stay on this device and a copy is kept online, so nothing is lost if the phone breaks. Only your login can open them in this app. The person who runs this site can see the stored copies.'}</p>
      <form id="acct_connect">
        <div class="fg"><label for="ac_pin">${again ? '6-digit PIN' : 'Choose a 6-digit PIN (it becomes your PIN on this device too)'}</label>
        <input id="ac_pin" class="pin-input" type="password" inputmode="numeric" maxlength="6" pattern="[0-9]{6}" autocomplete="${again ? 'current' : 'new'}-password" required></div>
        ${again ? '' : `<div class="fg"><label for="ac_pin2">PIN again</label>
        <input id="ac_pin2" class="pin-input" type="password" inputmode="numeric" maxlength="6" pattern="[0-9]{6}" autocomplete="new-password" required></div>`}
        <div id="acct_err" role="alert"></div>
        <div class="row2"><button type="submit" class="b">${again ? 'Continue' : 'Save online'}</button><button type="button" class="g" data-acct-close>Not now</button></div>
      </form>`);
  }

  /** True when this login is known online. Otherwise asks for the PIN and calls `then` once it is. */
  function signedIn(then) {
    if (me.token) return true;
    after = then;
    if (me.online && typedPin) sync();
    else connect('To read photos and Excel files, your login must be known online.');
    return false;
  }
  function signOut() {
    me.token = '';
    store();
    if (typedPin) sync(); else setState('signin');
  }
  function goOn() {
    const f = after;
    after = null;
    if (f && me.token) f();
  }

  const complain = t => { const e = $('#acct_err'); if (e) e.innerHTML = t ? `<div class="err-box">${esc(t)}</div>` : ''; };
  const NO_NET = 'The online copy could not be reached. Check the internet connection and try again.';

  document.addEventListener('submit', async e => {
    const f = e.target;
    if (f.id !== 'acct_connect' && f.id !== 'acct_forgot') return;
    e.preventDefault();
    const button = f.querySelector('[type=submit]');
    const val = id => ($(id) ? $(id).value.trim() : '');
    button.disabled = true;
    complain('');
    try {
      if (f.id === 'acct_forgot') {
        const [mob, code, pin] = [val('#fg_mob'), val('#fg_code'), val('#fg_pin')];
        if (pin !== val('#fg_pin2')) { complain('The two PINs are not the same.'); return; }
        const rec = readLocalAccount(mob);
        if (rec && !(rec.account && rec.account.online)) { complain('This number is saved only on this device, so there is no recovery code for it.'); return; }
        const r = await sign({ do: 'recover', mobile: mob, code, pin });
        if (r.status !== 200) { complain(r.status ? r.body.error : r.body.error || NO_NET); return; }
        close();
        enter(mob, await hashPin(mob, pin), pin, r.body.token, true, r.body.code);
        return;
      }
      const pin = val('#ac_pin');
      const mine = visit;
      let r;
      if (!me.online && !f.dataset.exists) {
        if (pin !== val('#ac_pin2')) { complain('The two PINs are not the same.'); return; }
        r = await sign({ do: 'register', mobile: currentMobile, pin });
        if (visit !== mine) return;
        if (r.status === 409) {
          f.dataset.exists = '1';
          $('#ac_pin2').closest('.fg').remove();
          $('#ac_pin').value = '';
          f.querySelector('label').textContent = 'PIN of your online account';
          complain('This mobile number already has an online account. Enter its PIN to join this device to it.');
          return;
        }
      } else r = await sign({ do: 'login', mobile: currentMobile, pin });
      if (visit !== mine) return;
      if (r.status !== 200) { complain(r.status ? r.body.error : r.body.error || NO_NET); return; }
      currentPin = await hashPin(currentMobile, pin);
      typedPin = pin;
      me.online = true;
      me.token = r.body.token;
      store();
      close();
      if (r.body.code) showCode(r.body.code);
      view();
      sync();
      goOn();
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
        ${id === me.book ? '<span class="m">Open now</span>' : `<button type="button" class="b" data-shg-open="${id}">Open</button>`}</li>`;
    }).join('');
    show(`<h3 style="margin-top:0">My SHGs</h3><ul style="list-style:none;padding:0;margin:0 0 10px">${rows}</ul>
      <div class="row2"><button type="button" class="b b-blue" data-shg-add>Add another SHG</button><button type="button" class="g" data-acct-close>Close</button></div>`);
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
    if (!currentMobile || !me) return;
    const busy = ('shgAdd' in x || x.shgOpen) && scan.isBusy();
    if (busy) { close(); showBanner('Please wait until your records have been read, then change the SHG.', 'err'); return; }
    if ('shgs' in x) list();
    else if ('online' in x) { if (!me.online || state === 'signin') connect(); else sync(); }
    else if ('versions' in x) versions();
    else if (x.version) restoreVersion(x.version);
    else if (x.shgOpen) { close(); open(x.shgOpen, me.books[x.shgOpen].data); }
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
      <button type="button" class="b" data-online>Save online</button></div>` : '');

  const headers = () => (me && me.token ? { authorization: `Bearer ${currentMobile}.${me.token}` } : {});

  return { headers, signedIn, signOut, begin, end, saved, erase, login, register, enter, badge, card, sync, bookId: () => (me ? me.book : ''), isOnline: () => !!(me && me.online) };
})();
