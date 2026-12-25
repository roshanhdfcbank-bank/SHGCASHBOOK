/*
 * Finds SHG records in ordinary tables (Excel, CSV, or a typed page read by OCR) by their headings and
 * words, and turns them into a reading for scan-place.js. Fixed rules only: nothing is sent anywhere,
 * and what no rule covers is reported in not_placed instead of being guessed.
 * No page or network access here, so the same file runs in the browser and in tests.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./scan-place.js'), require('./excel.js'));
  else root.Table = factory(root.ScanPlace, root.Excel);
})(typeof self !== 'undefined' ? self : this, function (ScanPlace, Excel) {
  const { nameKey, validDate, paise } = ScanPlace;
  const { words, digits } = Excel;
  const two = n => String(n).padStart(2, '0');

  // ---------- Months and dates ----------
  const MONTHS = [
    'jan|জানুৱাৰী|জানুয়ারি|जनवरी', 'feb|ফেব্ৰুৱাৰী|ফেব্রুয়ারি|फरवरी', 'mar|মাৰ্চ|মার্চ|मार्च', 'apr|এপ্ৰিল|এপ্রিল|अप्रैल',
    'may|মে|मई', 'jun|জুন|जून', 'jul|জুলাই|जुलाई', 'aug|আগষ্ট|আগস্ট|अगस्त', 'sep|ছেপ্টেম্বৰ|সেপ্টেম্বর|सितंबर',
    'oct|অক্টোবৰ|অক্টোবর|अक्टूबर', 'nov|নৱেম্বৰ|নভেম্বর|नवंबर', 'dec|ডিচেম্বৰ|ডিসেম্বর|दिसंबर'
  ];
  const monthOf = t => MONTHS.findIndex(m => new RegExp(`(^|[^\\p{L}])(${m})(\\p{L}*)`, 'iu').test(t)
    && (!/^[a-z]/i.test(t) || new RegExp(`(^|[^a-z])(${['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'][MONTHS.indexOf(m)]}|${m.split('|')[0]}t?)([^a-z]|$)`, 'i').test(t))) + 1;

  /** "Jonaki SHG - November 2026" or "04/2026" -> "2026-11"; '' when no month and year are written. */
  function monthIn(text) {
    const t = digits(text);
    let m = /(^|\D)(20\d\d)[-/.](0?[1-9]|1[0-2])(?![-/.\d])/.exec(t);
    if (m) return `${m[2]}-${two(m[3])}`;
    m = /(^|[^\d/.-])(0?[1-9]|1[0-2])[-/.](20\d\d)(\D|$)/.exec(t);
    if (m) return `${m[3]}-${two(m[2])}`;
    const year = /(^|\D)(20\d\d)(\D|$)/.exec(t) || /()['’-]\s?(\d\d)(\D|$)/.exec(t);
    // The month nearest to the year counts, so "May Flower SHG, June 2026" is June.
    const parts = t.split(/[^\p{L}\p{M}]+/u).filter(Boolean).map(monthOf).filter(Boolean);
    return year && parts.length ? `${year[2].length === 2 ? '20' + year[2] : year[2]}-${two(parts[parts.length - 1])}` : '';
  }

  /** Any way of writing a date, day first. `ym` completes "5/4" and "5 April". */
  function dateOf(v, ym) {
    if (v && typeof v === 'object') return validDate(v.date) ? v.date : '';
    const t = digits(words(v)).replace(/(\d)(st|nd|rd|th)\b/i, '$1');
    let m = /^(\d{4})-(\d{2})-(\d{2})/.exec(t);
    let d = m ? m[0] : '';
    if (!d && (m = /^(\d{1,2})\s*[./-]\s*(\d{1,2})(?:\s*[./-]\s*(\d{4}|\d{2}))?$/.exec(t))) {
      d = `${m[3] ? (m[3].length === 2 ? '20' + m[3] : m[3]) : ym.slice(0, 4)}-${two(m[2])}-${two(m[1])}`;
    }
    if (!d && (m = /^(\d{1,2})[\s.-]*([\p{L}\p{M}’']+)[\s.,'-]*(\d{4}|\d{2})?$/u.exec(t)) && monthOf(m[2])) {
      d = `${m[3] ? (m[3].length === 2 ? '20' + m[3] : m[3]) : ym.slice(0, 4)}-${two(monthOf(m[2]))}-${two(m[1])}`;
    }
    return validDate(d) ? d : '';
  }

  // ---------- Headings ----------
  const HEADS = [
    ['date', /\bdate\b|তাৰিখ|তারিখ|दिनांक|तारीख/i],
    ['type', /ধৰণ|ধরন|প্ৰকাৰ|प्रकार/],
    ['sn', /^(sl|s|sr|serial|no|id|#|ক্ৰমিক|ক্ৰ|ক্র|क्र)[\s.]*(no|number|নং)?\.?$/i],
    ['sn', /folio|voucher|receipt no|খতিয়ান|cheque|phone|mobile/i],
    ['mode', /\bmode\b|cash\s*(\/|or)\s*bank|paid (by|from|through)|\bthrough\b/i],
    ['old', /(opening|old|previous|prev|start|b\/f).*(loan|lending|outstanding|balance|due)|(loan|lending|outstanding).*(opening|start|b\/f)/i],
    ['bal', /balance|outstanding|\bdue\b|closing|remaining|বাকী|স্থিতি|बकाया/i],
    ['total', /\btotal\b|মুঠ|মোট|कुल/i],
    ['interest', /interest|\bint\b|সুত|সুদ|ब्याज/i],
    ['principal', /principal|\bprin\b|মূলধন|मूलधन/i],
    ['repaid', /repa(y|id)|recover|return|loan.*\bpaid\b|instal|\bemi\b|পৰিশোধ|পরিশোধ/i],
    ['loan', /\bloans?\b|lending|ঋণ|ऋण|कर्ज/i],
    ['savings', /saving|saved|contribution|thrift|সঞ্চয়|সঞ্চয়|बचत/i],
    ['name', /member|\bname\b|নাম|সদস্য|नाम|सदस्य/i],
    ['cash', /\bcash\b|নগদ|नकद/i],
    ['bank', /\bbank\b|বেংক|ব্যাংক|बैंक/i],
    ['text', /particular|detail|descri|narration|\bitem\b|purpose|বিৱৰণ|বিবরণ|विवरण/i],
    ['type', /^(type|category|head|kind)\b/i],
    ['more', /remark|note|মন্তব্য/i],
    ['in', /receipt|received|deposit|credit|\bcr\b|income|jama|জমা|जमा/i],
    ['out', /payment|paid|withdraw|debit|\bdr\b|expen|spent|kharach|খৰছ|খরচ|खर्च/i],
    ['amount', /amount|\brs\b|₹|rupee|টকা|টাকা|रुपय|राशि/i]
  ];
  const DAY = /\bweek\b|\bmeeting\b|সপ্তাহ|^w\s*\d$/i;
  const IN = /receipt|deposit|credit|income|জমা|jama/i;
  const OUT = /payment|withdraw|debit|expen|খৰছ|খরচ|kharach/i;
  const VALUE = ['savings', 'principal', 'interest', 'repaid', 'loan', 'old', 'amount', 'cash', 'bank', 'in', 'out', 'day'];
  const role = v => {
    if (v && typeof v === 'object') return 'day';
    const t = words(v);
    if (!t || t.length > 60 || typeof v === 'number') return '';
    if (/^\d/.test(digits(t)) && dateOf(v, '2026-01')) return 'day';
    if (DAY.test(t) && /\d/.test(digits(t))) return 'day';
    return (HEADS.find(h => h[1].test(t)) || [''])[0];
  };

  /** The headings of a row, split where a second table starts beside the first; null when it is no heading row. */
  function heading(row, above) {
    if (row.some(v => typeof v === 'number')) {
      // A summary box with amounts can stand beside the headings: they are then read up to the empty column.
      const runs = [];
      row.forEach((v, c) => {
        if (!words(v)) return;
        const last = runs[runs.length - 1];
        if (last && last[last.length - 1] === c - 1) last.push(c); else runs.push([c]);
      });
      if (runs.length > 1) {
        const part = runs.filter(x => x.length > 2 && x.every(c => typeof row[c] === 'string'))
          .map(x => { const only = []; x.forEach(c => { only[c] = row[c]; }); return heading(only, above); }).filter(Boolean);
        if (part.length) return part.flat();
      }
    }
    const cols = [];
    row.forEach((v, c) => { const r = role(v); if (r) cols.push({ c, r, t: words(v), v }); });
    const has = (list, ...r) => list.some(x => r.includes(x.r));
    if (cols.length < 2 || !has(cols, 'name', 'text', 'type', 'date') || !has(cols, ...VALUE)) return null;
    if (row.some(v => typeof v === 'number') && !has(cols, 'day')) return null;
    if (cols.filter(x => x.r === 'day').length && !has(cols, 'name')) return null; // a row of entries that starts with a date
    const groups = [[]];
    cols.forEach(x => {
      const g = groups[groups.length - 1];
      if (['date', 'text', 'name'].includes(x.r) && has(g, x.r) && has(g, ...VALUE)) groups.push([x]);
      else g.push(x);
    });
    const real = groups.filter(g => has(g, ...VALUE) && has(g, 'name', 'text', 'type', 'date'));
    return real.map((g, i) => {
      // "DEPOSITS" and "PAYMENTS" stand above the headings, or inside them, or the left side is money in.
      const own = g.map(x => x.t).join(' ');
      const over = (above || []).slice(g[0].c, g[g.length - 1].c + 1).map(words).join(' ');
      const plain = !has(g, 'in', 'out');
      const type = (g.find(x => x.r === 'type') || { t: '' }).t; // "Kind of deposit", "Kind of expense"
      const side = !plain ? '' : IN.test(type) !== OUT.test(type) ? (IN.test(type) ? 'in' : 'out') : IN.test(over) && !OUT.test(over) ? 'in' : OUT.test(over) && !IN.test(over) ? 'out'
        : /deposits|receipts/i.test(own) ? 'in' : /payments|expenses/i.test(own) ? 'out' : real.length === 2 ? ['in', 'out'][i] : '';
      return { cols: g, side };
    });
  }

  // ---------- What a line of a cash book is ----------
  const TOTAL = /^(grand |sub |day |month(ly)? )*total\b|^(মুঠ|মোট|कुल)|\btotal (deposits|payments|receipts|savings)\b/i;
  const VO = /\bv\.?o\b|village org|gram sangathan/i;
  const RUNNING = /\btea\b|station|travel|\bfare\b|\bbus\b|honorar|register|\bpen\b|photocop|xerox|print|meeting|snack|food|\bshg\b|expense|খৰচ|খৰছ|খরচ|repair|\brent\b|audit|book ?keep/i;
  function classify(text, side, passbook) {
    const t = text;
    const has = re => re.test(t);
    const loan = has(/loan|\bemi\b|instal|lending|ঋণ/i);
    if (has(/opening|প্ৰাৰম্ভিক|\bb\/f\b|brought forward/i)) return 'opening';
    if (has(/closing|সমাপ্তি|\bc\/f\b|carried forward/i)) return 'closing';
    if (TOTAL.test(t.trim())) return 'skip';
    if (has(/revolving|\brf\b/i)) return 'rf';
    if (VO.test(t)) {
      if (!loan) return side === 'in' ? '' : 'vc';
      return side === 'in' || has(/receiv|প্ৰাপ্তি/i) ? 'vl' : side === 'out' || has(/repa|paid|পৰিশোধ/i) ? 'vr' : '';
    }
    if (has(/bank.*(charge|fee)|\bsms\b|(service|maintenance|annual|debit card|atm).*(charge|fee)|\bcharges\b|বেংক মাচুল/i)) return 'bc';
    if (has(/withdr|উত্তোলন|উলিওৱা|(cash|money|taken) .*from (the )?bank/i)) return side === 'in' && passbook ? '' : 'wd';
    if (passbook && side === 'in' && has(/cash|deposit|\bself\b|\bcdm\b/i)) return 'cb';
    if (passbook && side === 'out' && has(/\bcash\b|\bself\b/i)) return 'wd';
    if (has(/(deposit|put|paid|sent|kept).*(in|to|into|at) (the )?bank|bank deposit|deposit(ed)? cash|cash deposit|বেংকত জমা/i)) return 'cb';
    if (loan && has(/collect|সংগ্ৰহ/i) && has(/bank|\bemi\b|instal|বেংক/i) && side !== 'out') return 'mc';
    if (has(/bank interest|interest.*(bank|\bsb\b)|interest credit|বেংকৰ সুত/i) || (passbook && side === 'in' && has(/interest|\bint\b/i))) return 'bi';
    if (loan && (passbook ? side === 'out' : has(/bank|\bemi\b|বেংক/i) && side !== 'in')) return 'bl';
    if (loan && has(/repa|return|recover|paid back|principal|interest|instal|পৰিশোধ/i) && side !== 'out') return 'repay';
    if (!loan && has(/principal|interest/i) && side === 'in') return 'repay';
    if (loan && side !== 'in') return 'loan';
    if (has(/saving|contribution|thrift|সঞ্চয়|সঞ্চয়|বচত|बचत/i) && side !== 'out') return 'savings';
    if (side === 'out' && has(/^(other|অন্যান্য)/i)) return 'other';
    if (side === 'out') return RUNNING.test(t) ? 'sh' : 'other';
    return !side && has(/\btea\b|station|travel|\bfare\b|honorar|expense/i) ? 'sh' : '';
  }

  // ---------- Sheets to a reading ----------
  function distance(a, b) {
    let row = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i++) {
      const next = [i];
      for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      row = next;
    }
    return row[b.length];
  }

  /**
   * files: [{ name, sheets }]; known: [{ id, name, name_as }]; ym: the month the cash book is open on.
   * Returns { reading, problems, found }: found is false when no table was understood.
   */
  function read(files, { ym: openYm, known = [] }) {
    const reading = { shg_name: '', members: [], months: [], not_placed: [] };
    const problems = [];
    const people = known.filter(k => k.name || k.name_as).map(k => ({ ...k, keys: [k.name, k.name_as].map(nameKey).filter(Boolean) }));
    let found = false;
    let toldDebt = false;

    /** The name to use for a person, and a remark when the spelling was not exactly a known one. */
    let inSheet = new Set(); // every text of the sheet being read, as name keys
    function person(raw) {
      const text = raw.replace(/^\s*\d+\s*[.)]\s*/, '').trim().replace(/^([^,]+),\s*([^,]+)$/, '$2 $1');
      const key = nameKey(text);
      if (!key || !/\p{L}\p{M}*\p{L}/u.test(text)) return null;
      let hit = people.find(p => p.keys.includes(key));
      let note = '';
      if (!hit) {
        // Anita and Banita are two people: a slip rarely changes the first letter, and both can be in the list.
        const near = people.filter(p => !p.keys.some(k => inSheet.has(k)) && p.keys.some(k => k[0] === key[0] && Math.min(k.length, key.length) > 4 && distance(k, key) <= (Math.max(k.length, key.length) > 9 ? 2 : 1)));
        if (near.length === 1) {
          hit = near[0];
          note = `The record says "${text}". It was taken as ${hit.name || hit.name_as}.`;
        }
      }
      if (!hit) {
        const latin = /[a-z]/i.test(text);
        hit = { id: 0, name: latin ? text : '', name_as: latin ? '' : text, keys: [key] };
        people.push(hit);
      }
      if (!reading.members.some(m => m.name === hit.name && m.name_as === hit.name_as)) {
        reading.members.push({ name: hit.name, name_as: hit.name_as, known_id: hit.id, unsure: '' });
      }
      return { member: hit.name || hit.name_as, note };
    }
    /** A member named inside a line, such as "Loan to Rekha Das". */
    function personIn(text) {
      const key = nameKey(text);
      const inside = people.filter(p => p.keys.some(k => k.length > 3 && key.includes(k)));
      if (inside.length) return person(inside[0].name || inside[0].name_as);
      const m = /(?:\b(?:to|from|by|of)\b|[-–:(])\s*((?!bank|vo\b|shg|member|group|the\b)[\p{L}\p{M}][\p{L}\p{M}. ]{2,40}?)\s*\)?$/iu.exec(text);
      return m ? person(m[1]) : null;
    }
    const month = ym => {
      let m = reading.months.find(x => x.ym === ym);
      if (!m) reading.months.push(m = { ym, figures: [], member_openings: [], savings: [], repayments: [], loans: [], entries: [] });
      return m;
    };
    const lost = (text, why) => reading.not_placed.push({ text, why });

    files.forEach(file => file.sheets.forEach(sheet => {
      const where = file.sheets.length > 1 ? `${file.name}, ${sheet.name}` : file.name;
      const rows = Array.from(sheet.rows, r => (r ? Array.from(r) : []));
      const note0 = file.unsure || '';
      inSheet = new Set(rows.flat().filter(v => typeof v === 'string').map(v => nameKey(v.replace(/^\s*\d+\s*[.)]\s*/, ''))));
      const tables = [];
      let title = [sheet.name];
      rows.forEach((row, r) => {
        const groups = heading(row, rows[r - 1]);
        if (groups && groups.length) {
          tables.push({ at: r, groups, title: title.join(' '), rows: [] });
          title = [];
        } else if (tables.length && row.some(v => words(v))) {
          tables[tables.length - 1].rows.push({ r, row });
          const text = row.filter(v => words(v));
          title = text.length <= 2 && text.every(v => typeof v === 'string') ? title.concat(text) : [];
        } else title.push(...row.map(words).filter(Boolean));
      });
      const top = rows.slice(0, tables.length ? tables[0].at : 8);
      const label = /^(গোটৰ নাম|গোষ্ঠীর নাম|দলের নাম|समूह का नाम|name of (the )?(shg|group)|(shg|group) name)\s*:?$/i;
      const named = top.map(row => { const c = row.findIndex(v => label.test(words(v))); return c < 0 ? '' : row.slice(c + 1).map(words).find(Boolean) || ''; }).find(Boolean);
      const name = named || top.flat().map(words).find(t => /\bSHG\b|self help group|আত্মসহায়ক/i.test(t) && t.length < 100);
      if (!reading.shg_name && name) {
        const cut = name.replace(/^(name of (the )?(shg|group)|shg name|group)\s*[:-]\s*/i, '').split(/\s+[-–|(]\s*|,|\s+cash ?book/i)[0].trim();
        if (cut && !/^(shg|self help group|আত্মসহায়ক (গোট|গোটৰ .*)|আত্মসহায়ক (গোট|গোটৰ .*))$/i.test(cut)) reading.shg_name = cut;
      }

      // Balances written beside their names, outside the tables
      const sheetYm = monthIn(top.flat().map(words).join(' ')) || monthIn(sheet.name) || monthIn(file.name);
      // The dates of the entries decide the month, also when the heading of a copied sheet was not changed.
      const monthOfDates = list => {
        const n = {};
        list.forEach(d => { n[d.slice(0, 7)] = (n[d.slice(0, 7)] || 0) + 1; });
        const best = Object.keys(n).sort((a, b) => n[b] - n[a])[0];
        return best && n[best] > 2 && n[best] > list.length / 2 ? best : '';
      };
      const datesIn = tb => tb.groups.flatMap(g => {
        const c = (g.cols.find(x => x.r === 'date') || { c: -1 }).c;
        return c < 0 ? [] : tb.rows.map(x => dateOf(x.row[c], sheetYm || openYm)).filter(Boolean);
      });
      const usual = monthOfDates(tables.flatMap(datesIn));
      if (usual && sheetYm && usual !== sheetYm) {
        const show = ym => ym.split('-').reverse().join('/');
        problems.push(`${where}: the heading says ${show(sheetYm)}, but most entries are dated ${show(usual)}. The dates were used.`);
      }
      const homeYm = usual || sheetYm || openYm;

      // "Cash 1,250 + Bank 3,255 = 4,505": the balance at the start, then the one at the end of the month
      const both = [];
      rows.forEach((row, r) => row.forEach(v => {
        const m = typeof v === 'string' && /(?:cash|নগদ|नकद)\D{0,6}([\d,]+(?:\.\d+)?)\s*\+\s*(?:bank|বেংক|ব্যাংক|बैंक)\D{0,6}([\d,]+(?:\.\d+)?)/i.exec(digits(v));
        if (m) both.push({ r, cash: Number(m[1].replace(/,/g, '')), bank: Number(m[2].replace(/,/g, '')), t: v });
      }));
      const startsAt = rows.flatMap(row => row.map((v, c) => (typeof v === 'string' && /opening|প্ৰাৰম্ভিক|প্রারম্ভিক/i.test(v) ? row.slice(c + 1).find(x => typeof x === 'number') : undefined))).find(x => x !== undefined);
      const isStart = x => paise(x.cash) + paise(x.bank) === paise(startsAt);
      const start = startsAt !== undefined ? both.find(isStart) : both.find(x => /opening|প্ৰাৰম্ভিক|প্রারম্ভিক/i.test(x.t));
      const end = both.find(x => x !== start && start && x.r === start.r) || both.find(x => /closing|সমাপ্তি/i.test(x.t));
      [['opening', start], ['closing', end]].forEach(([k, x]) => {
        if (x) ['cash', 'bank'].forEach(w => month(homeYm).figures.push({ figure: `${k}_${w}`, amount: x[w], unsure: note0 }));
      });
      if (startsAt && !start && /cash|নগদ/i.test(rows.flat().filter(v => /opening|প্ৰাৰম্ভিক/i.test(words(v))).join(' '))) {
        lost(`Opening balance ₹${startsAt} (${where})`, 'It is not divided into cash and bank. Please enter both in the Savings tab.');
      }
      const owed = /^(মুঠ ঋণ|total loans?|loans? outstanding)[^:]*:\s*\D{0,3}[\d,]+/i;
      const debt = rows.flat().find(v => typeof v === 'string' && owed.test(digits(v)));
      if (debt && !toldDebt) {
        toldDebt = true;
        lost(debt, 'Only the total is written, not what each member owes. Please enter each member\'s opening loan in the Members tab.');
      }
      const inTables = new Set(tables.flatMap(t => t.rows.map(x => x.r)));
      rows.forEach((row, r) => row.forEach((v, c) => {
        const t = typeof v === 'string' ? v : '';
        const m = /(opening|closing).*\b(cash|bank)\b|\b(cash|bank)\b.*(opening|closing)/i.exec(t);
        if (!m || (inTables.has(r) && row.filter(x => words(x)).length > 2)) return;
        const a = Excel.amount(row[c + 1]);
        const zero = Number(digits(words(row[c + 1])) || NaN) === 0;
        if (!zero && !(a && a.amount)) return;
        const figure = `${(m[1] || m[4]).toLowerCase()}_${(m[2] || m[3]).toLowerCase()}`;
        const M = month(homeYm);
        if (!M.figures.some(f => f.figure === figure)) M.figures.push({ figure, amount: zero ? 0 : a.amount, unsure: note0 });
        found = true;
      }));

      tables.forEach(tb => tb.groups.forEach(({ cols, side: groupSide }) => {
        const col = r => (cols.find(x => x.r === r) || { c: -1 }).c;
        const at = {};
        ['date', 'name', 'text', 'type', 'more', 'mode', ...VALUE].forEach(k => { at[k] = col(k); });
        const days = cols.filter(x => x.r === 'day');
        const dated = tb.rows.map(x => dateOf(x.row[at.date], openYm)).filter(Boolean).concat(days.map(d => dateOf(d.v, openYm)).filter(Boolean));
        const count = {};
        dated.forEach(d => { count[d.slice(0, 7)] = (count[d.slice(0, 7)] || 0) + 1; });
        const often = Object.keys(count).sort((a, b) => count[b] - count[a])[0];
        const own = tb === tables[0] ? '' : monthIn(tb.title);
        const written = own ? (monthOfDates(datesIn(tb)) || own) : usual || sheetYm;
        const ym = written || often || openYm;
        if (!written && !often) problems.push(`${where}: no month is written, so its entries were put in the month that is open now.`);
        const ctx = tb.title;
        const topic = /repay|recover|পৰিশোধ/i.test(ctx) ? 'repaid' : /loan|lending|ঋণ/i.test(ctx) ? 'loan' : /saving|contribution|thrift|সঞ্চয়/i.test(ctx) ? 'savings' : '';
        const M = d => month(d ? d.slice(0, 7) : ym);
        const label = (row) => row.map(words).filter(Boolean).join(' | ').slice(0, 160);

        const money = (row, c, what) => {
          if (c < 0) return 0;
          const a = Excel.amount(row[c]);
          if (a && a.bad) { lost(`${what}: "${a.bad}"`, `This is not an amount (${where}).`); return 0; }
          return a ? a.amount : 0;
        };
        const dateCell = (row, last) => {
          const v = row[at.date];
          const raw = words(v);
          if (!raw || /^["”〃,]+$|^do\.?$/i.test(raw)) return { date: last, note: '' };
          let d = dateOf(v, ym);
          if (!d && /^\d{1,2}$/.test(digits(raw)) && validDate(`${ym}-${two(digits(raw))}`)) d = `${ym}-${two(digits(raw))}`;
          if (!d) return { date: '', note: `The date "${raw}" could not be understood.` };
          // Excel set to American dates turns 05/04 (5 April) into 4 May.
          const turned = `${d.slice(0, 4)}-${d.slice(8, 10)}-${d.slice(5, 7)}`;
          if (written && !d.startsWith(written) && turned.startsWith(written) && validDate(turned)) {
            return { date: turned, note: `Day and month were the other way round (${raw}).` };
          }
          return { date: d, note: '' };
        };
        const save = (date, who, amount, unsure) => {
          const list = M(date).savings;
          let day = list.find(x => x.date === date && !!x.members.length === !!who && !x.unsure === !unsure);
          if (!day || !who) list.push(day = { date, members: [], written_total: null, unsure });
          if (who) day.members.push({ member: who, amount });
          else day.written_total = amount;
        };

        // ---- Members down, meetings across ----
        if (days.length && at.name >= 0) {
          found = true;
          tb.rows.forEach(({ row }) => {
            const raw = words(row[at.name]);
            if (TOTAL.test(raw) || !raw) {
              if (topic === 'repaid' || topic === 'loan') return;
              days.forEach(d => {
                const day = M(dateOf(d.v, ym)).savings.find(x => x.head === d.c && x.tb === tb.at);
                const a = Excel.amount(row[d.c]);
                if (day && a && a.amount) day.written_total = a.amount;
              });
              return;
            }
            const values = days.map(d => money(row, d.c, `${raw}, ${d.t}`));
            if (!values.some(Boolean)) return;
            const p = person(raw);
            if (!p) { lost(label(row), 'No member name is written in this row.'); return; }
            days.forEach((d, i) => {
              if (!values[i]) return;
              const date = dateOf(d.v, ym);
              const unsure = [note0, p.note].filter(Boolean).join(' ');
              if (topic === 'repaid') M(date).repayments.push({ date, member: p.member, principal: values[i], interest: 0, unsure: `${unsure} The record does not split principal and interest.`.trim() });
              else if (topic === 'loan') M(date).loans.push({ date, member: p.member, amount: values[i], unsure });
              else {
                const list = M(date).savings;
                let day = list.find(x => x.head === d.c && x.tb === tb.at);
                if (!day) list.push(day = { date, members: [], written_total: null, unsure: note0, head: d.c, tb: tb.at });
                day.members.push({ member: p.member, amount: values[i] });
              }
            });
          });
          // The other columns of the same rows (loans, repayments) are read below.
          if (!['principal', 'interest', 'repaid', 'loan', 'old'].some(k => at[k] >= 0)) return;
          at.savings = -1;
          at.amount = -1;
        }

        // ---- One member in each row ----
        const memberCols = ['savings', 'principal', 'interest', 'repaid', 'loan', 'old'].filter(k => at[k] >= 0);
        if (at.name >= 0 && (memberCols.length || (at.amount >= 0 && at.type < 0 && at.text < 0))) {
          if (!memberCols.length) {
            if (!topic) { problems.push(`${where}: a list of members and amounts does not say whether it is savings, repayment or loan. Write it above the table.`); return; }
            at[topic] = at.amount;
          }
          found = true;
          let last = '';
          tb.rows.forEach(({ row }) => {
            const raw = words(row[at.name]);
            const v = {};
            ['savings', 'principal', 'interest', 'repaid', 'loan', 'old'].forEach(k => {
              v[k] = raw || at[k] < 0 ? money(row, at[k], `${raw || label(row)}, ${k}`) : (Excel.amount(row[at[k]]) || {}).amount || 0;
            });
            if (!Object.values(v).some(Boolean)) return;
            const isTotal = row.slice(0, at.name + 1).some(x => TOTAL.test(words(x)));
            if (isTotal || !raw) {
              if (!isTotal) { lost(label(row), 'No member name is written in this row.'); return; }
              if (dated.every(d => d.startsWith(ym))) {
                [['savings', 'savings_total'], ['principal', 'principal_total'], ['interest', 'interest_total'], ['loan', 'loans_total']].forEach(([k, figure]) => {
                  if (v[k] && !month(ym).figures.some(f => f.figure === figure)) month(ym).figures.push({ figure, amount: v[k], unsure: '' });
                });
              }
              return;
            }
            const p = person(raw);
            if (!p) { lost(label(row), 'No member name is written in this row.'); return; }
            const { date, note } = at.date < 0 ? { date: '', note: '' } : dateCell(row, last);
            last = date;
            const unsure = [note0, p.note, note].filter(Boolean).join(' ');
            if (v.savings) save(date, p.member, v.savings, [note0, note].filter(Boolean).join(' '));
            let principal = v.principal;
            let extra = '';
            if (v.repaid && !principal) {
              principal = v.repaid - (v.interest || 0);
              if (at.interest < 0) extra = 'The record does not split principal and interest.';
              else if (principal < 0 || at.principal < 0) { principal = v.repaid; extra = 'Please check whether the amount repaid includes the interest.'; }
            }
            if (principal || v.interest) M(date).repayments.push({ date, member: p.member, principal, interest: v.interest, unsure: `${unsure} ${extra}`.trim() });
            if (v.loan) M(date).loans.push({ date, member: p.member, amount: v.loan, unsure });
            if (v.old) M(date).member_openings.push({ member: p.member, amount: v.old, unsure });
          });
          return;
        }

        // ---- One meeting in each row, with the savings of the whole group ----
        const total = at.savings >= 0 ? at.savings : topic === 'savings' ? at.amount : -1;
        if (at.date >= 0 && total >= 0 && at.name < 0 && at.text < 0 && at.type < 0) {
          found = true;
          tb.rows.forEach(({ row }) => {
            const left = row.slice(cols[0].c, total);
            const isTotal = left.some(x => TOTAL.test(words(x)));
            const amount = money(row, total, `${left.map(words).filter(Boolean).join(' ')}, savings`);
            if (!amount) return;
            if (isTotal) {
              if (!month(ym).figures.some(f => f.figure === 'savings_total')) month(ym).figures.push({ figure: 'savings_total', amount, unsure: '' });
              return;
            }
            const { date, note } = dateCell(row, '');
            save(date, '', amount, [note0, note].filter(Boolean).join(' '));
          });
          return;
        }

        // ---- Lines of a cash book, an expense list or a passbook ----
        const textCol = at.text >= 0 ? at.text : at.type >= 0 ? at.type : at.name;
        if (textCol < 0) return;
        found = true;
        const passbook = (at.in >= 0 || at.out >= 0) && at.cash < 0 && at.bank < 0
          && (/passbook|statement|\bbank\b/i.test(ctx) || cols.some(x => x.r === 'bal'));
        const ctxSide = /expen|payment|খৰছ|খৰচ/i.test(ctx) && !/receipt|deposit|জমা/i.test(ctx) ? 'out' : '';
        const contra = [];
        let last = '';
        tb.rows.forEach(({ row }) => {
          const text = [at.type, textCol, at.name, at.more].filter((c, i, l) => c >= 0 && l.indexOf(c) === i).map(c => words(row[c])).filter(Boolean).join(' - ');
          // The app's own cash book: "-> Rekha Das: Prin. 500.00 + Int. 50.00" below the day's repayments
          const split = /^(?:\W*)(.+?)\s*:\s*(?:prin|মূলধন)\D*?([\d.,]+)\s*\+\s*(?:int|সুত)\D*?([\d.,]+)/i.exec(digits(text));
          if (split) {
            const p = !/^(day total|দিনৰ মুঠ)/i.test(split[1]) && person(split[1]);
            if (p) {
              const [pr, it] = [split[2], split[3]].map(x => Number(x.replace(/,/g, '')) || 0);
              M(last).repayments.push({ date: last, member: p.member, principal: pr, interest: it, unsure: [note0, p.note].filter(Boolean).join(' ') });
              const i = reading.not_placed.findIndex(x => x.day === last && x.tb === tb.at);
              if (i >= 0) reading.not_placed.splice(i, 1);
            }
            return;
          }
          const raw = {};
          ['cash', 'bank', 'in', 'out', 'amount', 'loan', 'savings', 'principal', 'interest', 'repaid'].forEach(k => { raw[k] = text ? money(row, at[k], `${text}, ${k}`) : 0; });
          const amounts = Object.values(raw).filter(Boolean);
          const { date, note } = at.date < 0 ? { date: '', note: '' } : dateCell(row, last);
          if (date) last = date;
          if (!amounts.length) return;
          const side = raw.in ? 'in' : raw.out ? 'out' : groupSide || ctxSide;
          const amount = raw.in || raw.out || raw.amount || raw.cash || raw.bank || amounts[0];
          const said = words(row[at.mode]).toLowerCase();
          const mode = /bank|cheque|upi|online|neft|বেংক/.test(said) ? 'bank' : /cash|hand|নগদ/.test(said) ? 'cash'
            : /\((cash|নগদ)\)$/i.test(text) ? 'cash' : /\((bank|বেংক)\)$/i.test(text) ? 'bank'
            : raw.bank && !raw.cash ? 'bank' : raw.cash && !raw.bank ? 'cash' : passbook ? 'bank' : '';
          const kind = classify(text, side, passbook);
          const unsure = [note0, note].filter(Boolean).join(' ');
          const details = (at.type >= 0 && at.text >= 0 && words(row[at.text])) || text;
          const line = `${date ? date.split('-').reverse().join('/') + ' ' : ''}${text} ₹${amount}`;
          if (kind === 'skip') return;
          if (kind === 'opening' || kind === 'closing') {
            if (at.cash >= 0 || at.bank >= 0) {
              ['cash', 'bank'].forEach(k => {
                if (at[k] >= 0 && !M(date).figures.some(f => f.figure === `${kind}_${k}`)) M(date).figures.push({ figure: `${kind}_${k}`, amount: raw[k], unsure });
              });
            } else if (passbook || mode) M(date).figures.push({ figure: `${kind}_${passbook ? 'bank' : mode}`, amount, unsure });
            else lost(line, 'It does not say whether this balance is cash or bank.');
            return;
          }
          if (kind === 'savings') {
            const p = personIn(text.replace(/member'?s?|weekly|savings?/gi, ' ').trim());
            save(date, p ? p.member : '', amount, [unsure, p ? p.note : '', mode === 'bank' ? 'The app keeps savings as cash. Add a bank deposit if it went to the bank.' : ''].filter(Boolean).join(' '));
          } else if (kind === 'repay' || kind === 'loan') {
            const p = personIn(text);
            if (!p) {
              lost(line, 'No member name is written in this line.');
              Object.assign(reading.not_placed[reading.not_placed.length - 1], { day: date, tb: tb.at });
              return;
            }
            const u = [unsure, p.note].filter(Boolean).join(' ');
            if (kind === 'loan') { M(date).loans.push({ date, member: p.member, amount, unsure: u }); return; }
            const onlyInterest = /interest|সুত/i.test(text) && !/principal|মূলধন/i.test(text);
            const both = !onlyInterest && !/principal|মূলধন/i.test(text);
            M(date).repayments.push({ date, member: p.member, principal: onlyInterest ? 0 : amount, interest: onlyInterest ? amount : 0, unsure: `${u} ${both ? 'The record does not split principal and interest.' : ''}`.trim() });
          } else if (kind === 'cb' || kind === 'wd') {
            contra.push({ kind, date, amount, side, text: details, unsure });
          } else if (kind) {
            M(date).entries.push({
              kind: kind === 'other' ? 'ox' : kind, date, amount, mode, details: details.slice(0, 100),
              unsure: `${unsure} ${kind === 'other' ? 'It was put under "Other expense". Change it if it belongs elsewhere.' : ''}`.trim()
            });
          } else lost(line, 'The app could not tell what this is. Please enter it in the right tab.');
        });
        tb.contra = (tb.contra || []).concat(contra);
      }));

      // A transfer between cash and bank stands on both sides of a cash book: it counts once.
      const moves = tables.flatMap(tb => tb.contra || []);
      const left = moves.filter(x => x.side !== 'in');
      moves.filter(x => x.side === 'in').forEach(x => {
        const twin = left.find(y => !y.used && y.kind === x.kind && y.date === x.date && paise(y.amount) === paise(x.amount));
        if (twin) twin.used = true; else left.push({ ...x, used: true });
      });
      left.forEach(x => month(x.date ? x.date.slice(0, 7) : homeYm).entries.push({ kind: x.kind, date: x.date, amount: x.amount, mode: '', details: /^(cash )?(deposited|withdrawn)/i.test(x.text) ? '' : x.text.slice(0, 100), unsure: x.unsure }));
      if (!tables.length && rows.some(r => r.length)) problems.push(`${where}: no table with headings was found. The first row of a table must say what each column is, for example Date, Member, Savings.`);
    }));

    reading.months = reading.months.filter(m => ['figures', 'member_openings', 'savings', 'repayments', 'loans', 'entries'].some(k => m[k].length));
    reading.months.forEach(m => m.savings.forEach(x => { delete x.head; delete x.tb; }));
    reading.not_placed.forEach(x => { delete x.day; delete x.tb; });
    return { reading, problems, found: found && !!(reading.months.length || reading.not_placed.length || reading.members.length) };
  }

  // ---------- Words found on a picture of a printed page ----------
  const LOOKS = { O: 0, o: 0, D: 0, Q: 0, l: 1, I: 1, '|': 1, i: 1, S: 5, s: 5, B: 8, Z: 2, z: 2 };
  /**
   * words: [{ x, y, w, h, text, conf }] in pixels; rules: x positions of the table's vertical lines.
   * Returns rows of cells [{ text, conf, box }] (sparse, by column), or null without a heading row.
   */
  function fromWords(words_, rules = []) {
    const list = words_.filter(w => /[\p{L}\p{N}]/u.test(w.text) && (w.conf > 35 || /\d/.test(w.text)));
    if (list.length < 4) return null;
    const mid = (a, f) => a.map(f).sort((x, y) => x - y)[Math.floor(a.length / 2)];
    const tall = mid(list, w => w.h);
    const lines = [];
    [...list].sort((a, b) => a.y + a.h / 2 - b.y - b.h / 2).forEach(w => {
      const y = w.y + w.h / 2;
      const last = lines[lines.length - 1];
      if (last && y - last.y < tall * 0.6) { last.words.push(w); last.y += (y - last.y) / last.words.length; } else lines.push({ y, words: [w] });
    });
    /** Words close together are one cell; a ruled line between them always separates. */
    const cells = line => {
      const out = [];
      line.words.sort((a, b) => a.x - b.x).forEach(w => {
        const c = out[out.length - 1];
        const ruled = c && rules.some(x => x > c.x1 - 3 && x < w.x + 3);
        if (c && !ruled && w.x - c.x1 < tall * (rules.length > 2 ? 2 : 0.9)) { c.text += ` ${w.text}`; c.x1 = w.x + w.w; c.conf = Math.min(c.conf, w.conf); c.y0 = Math.min(c.y0, w.y); c.y1 = Math.max(c.y1, w.y + w.h); }
        else out.push({ text: w.text, conf: w.conf, x0: w.x, x1: w.x + w.w, y0: w.y, y1: w.y + w.h });
      });
      return out;
    };
    const split = lines.map(cells);
    const at = split.findIndex(cs => heading(cs.map(c => c.text)));
    if (at < 0) return null;
    // Columns: between the ruled lines, or around the headings
    const head = split[at];
    const bounds = rules.length > 2 ? rules : head.slice(1).map((c, i) => (head[i].x1 + c.x0) / 2);
    const columnOf = c => {
      if (rules.length > 2) return bounds.filter(x => x < (c.x0 + c.x1) / 2).length;
      let best = 0;
      let most = -Infinity;
      head.forEach((q, i) => {
        const over = Math.min(q.x1, c.x1) - Math.max(q.x0, c.x0); // negative: how far apart they are
        if (over > most) { most = over; best = i; }
      });
      return best;
    };
    return split.map((cs, r) => {
      const row = [];
      cs.forEach(c => {
        const i = r < at ? cs.indexOf(c) : columnOf(c);
        const box = { x: c.x0, y: c.y0, w: c.x1 - c.x0, h: c.y1 - c.y0 };
        if (row[i]) { row[i].text += ` ${c.text}`; row[i].conf = Math.min(row[i].conf, c.conf); row[i].box.w = c.x1 - row[i].box.x; } else row[i] = { text: c.text, conf: c.conf, box };
      });
      if (r > at) {
        row.forEach((c, i) => {
          const h0 = head.find(q => columnOf(q) === i);
          if (!h0 || !VALUE.includes(role(h0.text))) return;
          // A letter in an amount is a digit that was misread.
          const t = c.text.replace(/\s+/g, '').replace(/^[₹%&]|^Rs\.?/i, '');
          if (/^[\d.,/=-]+$/.test(t)) { c.text = t; return; }
          const fixed = t.replace(/[A-Za-z|]/g, x => (x in LOOKS ? LOOKS[x] : x));
          const bare = /\d/.test(t) && [fixed, t.replace(/^\D{1,3}(?=\d)/, '')].find(x => /^[\d.,/=-]+$/.test(x));
          if (bare) { c.text = bare; c.conf = Math.min(c.conf, 40); }
        });
      }
      row.head = r <= at;
      return row;
    });
  }

  return { read, fromWords, monthIn, dateOf, classify };
});
