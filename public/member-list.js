/*
 * Member lists: finds names and opening loans in the sheets of a file, compares them with the open cash book
 * and writes the checked list into it. No page or network access here, so the same file runs in tests.
 *
 * A row: { name, name_as, opening, known_id, unsure }. `opening` is a text such as "500", '' when nothing is written.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./scan-place.js'), require('./excel.js'), require('./table.js'));
  else root.MemberList = factory(root.ScanPlace, root.Excel, root.Table);
})(typeof self !== 'undefined' ? self : this, function (ScanPlace, Excel, Table) {
  const { nameKey, MAX_MEMBERS } = ScanPlace;
  const { words, digits } = Excel;
  const NAME = /member|\bnames?\b|নাম|সদস্য|नाम|सदस्य/i;
  const GROUP = /\bshg\b|group|গোট|গোষ্ঠী|দল|समूह|\bbank\b|বেংক|father|husband|স্বামী|পিতা/i;
  const COUNT = /\b(no|number|total|count)\b.*member|member.*\b(no|number|id|code)\b/i;
  const TOTAL = /^(grand |sub )?total\b|^(মুঠ|মোট|कुल)/i;
  const LOAN = /loan|lending|outstanding|balance|\bdue\b|ঋণ|ऋण|कर्ज|বাকী|স্থিতি|बकाया/i;
  const START = /opening|\bold\b|previous|\bb\/f\b|start|প্ৰাৰম্ভিক|প্রারম্ভিক|পূৰ্বৰ|আৰম্ভণি|प्रारंभिक/i;
  const NOT_START = /new|fresh|repa(y|id)|paid|principal|interest|closing|নতুন|লোৱা|পৰিশোধ|পরিশোধ|সমাপ্তি|नया|date|তাৰিখ|তারিখ/i;
  const LETTERS = /\p{L}\p{M}*\p{L}/u;
  const own = t => t.replace(/^\s*[\d০-৯०-९]+\s*[.)]\s*/, '').trim();
  const field = t => (/[\u0980-\u09FF]/.test(t) ? 'name_as' : 'name');

  /** Columns of a heading row: { names: [column], opening: column or -1 }, or null. */
  function heading(row) {
    const names = [];
    const loans = [];
    let dated = false;
    row.forEach((v, c) => {
      const t = typeof v === 'string' ? words(v) : '';
      if (!t || t.length > 60) return;
      if (/\bdate\b|তাৰিখ|তারিখ|दिनांक/i.test(t)) dated = true;
      if (LOAN.test(t) && !NOT_START.test(t)) loans.push({ c, sure: START.test(t) });
      else if (NAME.test(t) && !GROUP.test(t) && !COUNT.test(t) && !/[:：]\s*\S/.test(t)) names.push(c);
      else if (/^(assamese|অসমীয়া)/i.test(t)) names.push(c);
      else if (START.test(t) && /amount|balance|₹|টকা/i.test(t) && !NOT_START.test(t)) loans.push({ c, sure: true });
    });
    if (!names.length || row.some(v => typeof v === 'number')) return null;
    const best = loans.find(x => x.sure) || (dated ? null : loans[0]);
    return { names, opening: best ? best.c : -1 };
  }

  /** files: [{ name, sheets }] as Excel.open gives them. The sheet of the open month `ym` goes first. */
  function read(files, ym) {
    const out = [];
    const byKey = {};
    /** One name can stand in several sheets and tables, but twice in the same column it is two people. */
    const add = (seen, p) => {
      const keys = [p.name, p.name_as].map(nameKey).filter(Boolean);
      if (!keys.length) return;
      const n = seen[keys[0]] = (seen[keys[0]] || 0) + 1;
      const hit = keys.map(k => byKey[`${k}#${n}`]).find(Boolean);
      if (hit) {
        ['name', 'name_as', 'opening', 'unsure'].forEach(k => { hit[k] = hit[k] || p[k]; });
      } else out.push(p);
      keys.forEach(k => { byKey[`${k}#${n}`] = hit || p; });
    };
    const money = v => {
      const a = Excel.amount(v);
      if (a && a.bad) return { opening: '', unsure: `"${a.bad}" is not an amount.` };
      return { opening: a ? String(a.amount) : /^0+([.,]0+)?$/.test(digits(words(v))) ? '0' : '', unsure: '' };
    };

    const sheets = [];
    files.forEach(f => {
      if (Excel.isForm(f.sheets)) {
        const { reading } = Excel.readForms([f], ym);
        const seen = {};
        reading.members.forEach(m => {
          const owed = reading.months.flatMap(x => x.member_openings).find(o => [m.name, m.name_as].map(nameKey).includes(nameKey(o.member)));
          add(seen, { name: m.name, name_as: m.name_as, opening: owed ? String(owed.amount) : '', known_id: 0, unsure: m.unsure || '' });
        });
      } else sheets.push(...f.sheets);
    });
    const isOpen = sh => (Table.monthIn(sh.name) || Table.monthIn(sh.rows.slice(0, 6).map(r => (r || []).map(words).join(' ')).join(' '))) === ym;
    [...sheets.filter(isOpen), ...sheets.filter(x => !isOpen(x))].forEach(sheet => {
      const rows = Array.from(sheet.rows, r => (r ? Array.from(r) : []));
      let cols = null;
      let any = false;
      let seen = [];
      rows.forEach(row => {
        const h = heading(row);
        if (h) { cols = h; any = true; seen = h.names.map(() => ({})); return; }
        if (!cols) return;
        if (row.slice(0, cols.names[0] + 1).some(v => TOTAL.test(words(v)))) { cols = null; return; }
        const got = [];
        cols.names.forEach((c, i) => {
          const t = typeof row[c] === 'string' ? own(words(row[c])) : '';
          if (!t || t.length > 60 || !LETTERS.test(t)) return;
          const last = got[got.length - 1];
          // English and Assamese beside each other are one person; two names in one script are two tables side by side
          if (last && !last.p[field(t)]) last.p[field(t)] = t;
          else got.push({ i, p: { name: '', name_as: '', opening: '', known_id: 0, unsure: '', [field(t)]: t } });
        });
        if (!got.length) return;
        if (cols.opening >= 0) {
          const near = got.filter(g => cols.names[g.i] < cols.opening).pop() || got[0];
          Object.assign(near.p, money(row[cols.opening]));
        }
        got.forEach(g => add(seen[g.i], g.p));
      });
      if (any) return;
      // A plain list without headings: a name, perhaps in both scripts, and perhaps an amount after it
      const plain = {};
      rows.forEach(row => {
        const texts = row.filter(v => typeof v === 'string' && LETTERS.test(v) && words(v).length < 60).map(v => own(words(v)));
        if (!texts.length || texts.length > 2 || TOTAL.test(texts[0]) || GROUP.test(texts.join(' ')) || Table.monthIn(texts.join(' '))) return;
        const at = row.reduce((a, v, c) => (typeof v === 'string' && LETTERS.test(v) ? c : a), 0);
        const p = { name: '', name_as: '', opening: '', known_id: 0, unsure: '' };
        texts.forEach(t => { p[field(t)] = p[field(t)] || t; });
        const amounts = row.slice(at + 1).filter(v => words(v));
        if (amounts.length) Object.assign(p, money(amounts[amounts.length - 1]));
        add(plain, p);
      });
    });
    return out;
  }

  /** The members the rows belong to, in the same order; null for a new one. */
  function match(mem, rows) {
    const taken = new Set();
    return rows.map(r => {
      const keys = [r.name, r.name_as].map(nameKey).filter(Boolean);
      const m = mem.find(x => !taken.has(x) && r.known_id && x.id === r.known_id)
        || mem.find(x => !taken.has(x) && [x.n, x.as].map(nameKey).some(k => k && keys.includes(k))) || null;
      if (m) taken.add(m);
      return m;
    });
  }

  /** What the user gets to check: spelling that is already in the cash book is kept, and a changed loan is pointed out. */
  function compare(rows, mem, owes) {
    const found = match(mem, rows);
    return rows.map((r, i) => {
      const m = found[i];
      if (!m) return { ...r, isNew: true, note: r.unsure || '' };
      const had = owes(m);
      const differs = r.opening !== '' && parseFloat(had) && parseFloat(had) !== parseFloat(r.opening);
      return {
        ...r, known_id: m.id, isNew: false,
        name: m.n || r.name, name_as: (!m.asAuto && m.as) || r.name_as || m.as || '',
        opening: r.opening === '' ? had : r.opening,
        note: [r.unsure, differs ? `The cash book has ₹${had} now. It will be replaced.` : ''].filter(Boolean).join(' ')
      };
    });
  }

  /** Writes the checked rows into the cash book `s`, month `M`. Returns { added, updated }, or throws what to correct. */
  function apply(s, M, rows, assameseName) {
    const list = rows.filter(r => r.name.trim() || r.name_as.trim());
    if (!list.length) throw new Error('There is no name in this list.');
    const found = match(s.mem, list);
    const names = new Set();
    const amounts = list.map(r => {
      const who = (r.name || r.name_as).trim();
      const key = nameKey(who);
      if (names.has(key)) throw new Error(`"${who}" is in the list twice. Remove one, or add something to tell the two apart.`);
      names.add(key);
      const a = Excel.amount(r.opening);
      if (a && a.bad) throw new Error(`"${a.bad}" is not an amount (${who}).`);
      return words(r.opening) ? (a ? a.amount : 0).toFixed(2) : '';
    });
    const blank = s.mem.filter(m => !m.n && !m.as && !parseFloat(M.memOpen[m.id]) && !Object.values(s.months).some(x => x.rp[m.id] || x.fl[m.id]));
    const fresh = found.filter(m => !m).length;
    const room = Math.max(0, MAX_MEMBERS - s.mem.length) + blank.length;
    if (fresh > room) throw new Error(`An SHG can have up to ${MAX_MEMBERS} members. This list has ${fresh} new names, but there is room for ${room}. Please remove some rows.`);
    list.forEach((r, i) => {
      let m = found[i] || blank.shift();
      if (!m) { m = { id: s.nid++, n: '', as: '', o: '' }; s.mem.push(m); }
      m.n = r.name.trim();
      m.asAuto = !r.name_as.trim();
      m.as = r.name_as.trim() || assameseName(m.n);
      m.o = amounts[i];
      M.memOpen[m.id] = amounts[i];
    });
    return { added: fresh, updated: list.length - fresh };
  }

  return { read, compare, apply };
});
