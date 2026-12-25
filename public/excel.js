/*
 * Reads Excel files (.xlsx) on the device. Files made from the app's own form are turned into entries
 * from their fixed places; the tables of other files are read by table.js.
 * No page or network access here, so the same file runs in the browser and in tests.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./scan-place.js'));
  else root.Excel = factory(root.ScanPlace);
})(typeof self !== 'undefined' ? self : this, function (ScanPlace) {
  const MAX_XML = 40 * 1024 * 1024;
  const MAX_ROWS = 5000;
  const MAX_COLS = 60;
  const MAX_TEXT = 1000000;
  class ExcelError extends Error {}

  // ---------- The file ----------
  const plain = s => s
    .replace(/&#x([0-9a-f]+);/gi, (m, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (m, d) => String.fromCodePoint(Number(d)))
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
  const attr = (tag, name) => {
    const m = new RegExp(`\\s(?:\\w+:)?${name}="([^"]*)"`).exec(tag);
    return m ? plain(m[1]) : '';
  };
  /** Text of all <t> parts, without the reading aids (<rPh>) some languages have. */
  const textOf = xml => plain([...xml.replace(/<(?:\w+:)?rPh\b[\s\S]*?<\/(?:\w+:)?rPh>/g, '')
    .matchAll(/<(?:\w+:)?t(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?t>/g)].map(m => m[1]).join('')).replace(/_x000D_/g, '').trim();
  const column = ref => [...ref.replace(/\d+/g, '')].reduce((a, c) => a * 26 + c.charCodeAt(0) - 64, 0) - 1;
  const letters = i => (i > 25 ? letters(Math.floor(i / 26) - 1) : '') + String.fromCharCode(65 + (i % 26));

  function isDateFormat(id, code) {
    if ((id >= 14 && id <= 17) || id === 22 || (id >= 27 && id <= 36) || (id >= 50 && id <= 58)) return true;
    return /[dy]|m{3}/i.test((code || '').replace(/"[^"]*"|\[[^\]]*\]|\\./g, ''));
  }
  function serialDate(n, from1904) {
    const t = Date.UTC(1899, 11, 30) + Math.floor(n + (from1904 ? 1462 : 0)) * 86400000;
    const d = new Date(t);
    return n >= 1 && n < 200000 && !Number.isNaN(d.getTime()) ? d.toISOString().slice(0, 10) : '';
  }

  /** bytes -> [{ name, rows: [[value]] }]. A value is a string, a number or { date }. Hidden sheets are left out. */
  function open(bytes, unzip) {
    if (bytes[0] === 0xD0 && bytes[1] === 0xCF) {
      throw new ExcelError('This is an old Excel file (.xls) or has a password. In Excel choose "Save As", then "Excel Workbook (.xlsx)" without a password.');
    }
    let total = 0;
    let zip;
    try {
      zip = unzip(bytes, {
        filter: f => {
          if (!/^\/?xl\/(workbook\.xml|sharedStrings\.xml|styles\.xml|_rels\/workbook\.xml\.rels|worksheets\/[^/]+\.xml)$/i.test(f.name)) return false;
          total += f.originalSize;
          if (total > MAX_XML) throw new ExcelError('This Excel file is too large.');
          return true;
        }
      });
    } catch (e) {
      throw e instanceof ExcelError ? e : new ExcelError('This Excel file could not be opened. Please save it again as .xlsx.');
    }
    const files = {};
    Object.keys(zip).forEach(k => { files[k.replace(/^\//, '').toLowerCase()] = new TextDecoder().decode(zip[k]); });
    const book = files['xl/workbook.xml'];
    if (!book) throw new ExcelError('This is not an Excel file (.xlsx).');

    const strings = [...(files['xl/sharedstrings.xml'] || '').matchAll(/<(?:\w+:)?si(?:\s[^>]*)?(?:\/>|>([\s\S]*?)<\/(?:\w+:)?si>)/g)].map(m => textOf(m[1] || ''));
    const styles = files['xl/styles.xml'] || '';
    const codes = {};
    [...styles.matchAll(/<(?:\w+:)?numFmt\s[^>]*>/g)].forEach(m => { codes[attr(m[0], 'numFmtId')] = attr(m[0], 'formatCode'); });
    const xfs = (/<(?:\w+:)?cellXfs[\s\S]*?<\/(?:\w+:)?cellXfs>/.exec(styles) || [''])[0];
    const dated = [...xfs.matchAll(/<(?:\w+:)?xf\s[^>]*>/g)].map(m => {
      const id = attr(m[0], 'numFmtId');
      return isDateFormat(Number(id), codes[id]);
    });
    const from1904 = /<(?:\w+:)?workbookPr\s[^>]*date1904="(1|true)"/.test(book);
    const targets = {};
    [...(files['xl/_rels/workbook.xml.rels'] || '').matchAll(/<(?:\w+:)?Relationship\s[^>]*>/g)].forEach(m => {
      targets[attr(m[0], 'Id')] = attr(m[0], 'Target').replace(/^\/?(xl\/)?/, 'xl/').toLowerCase();
    });

    const sheets = [];
    [...book.matchAll(/<(?:\w+:)?sheet\s[^>]*>/g)].forEach(m => {
      if (/hidden/i.test(attr(m[0], 'state'))) return;
      const id = (/\s\w+:id="([^"]*)"/.exec(m[0]) || [])[1];
      const xml = files[targets[id]];
      if (!xml) return;
      const rows = [];
      let r = -1;
      for (const row of xml.matchAll(/<(?:\w+:)?row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?row>)/g)) {
        r = attr(row[1], 'r') ? Number(attr(row[1], 'r')) - 1 : r + 1;
        if (r >= MAX_ROWS) break;
        const cells = [];
        let c = -1;
        for (const cell of (row[2] || '').matchAll(/<(?:\w+:)?c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?c>)/g)) {
          const ref = attr(cell[1], 'r');
          c = ref ? column(ref) : c + 1;
          if (c >= MAX_COLS || !cell[2]) continue;
          const type = attr(cell[1], 't');
          const v = plain((/<(?:\w+:)?v(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?v>/.exec(cell[2]) || ['', ''])[1]);
          let value = v;
          if (type === 's') value = strings[Number(v)] || '';
          else if (type === 'inlineStr') value = textOf(cell[2]);
          else if (type === 'd') value = { date: v.slice(0, 10) };
          else if (type === 'str') value = v.trim();
          else if (type === 'e' || type === 'b' || v === '') value = '';
          else {
            const n = Number(v);
            const date = dated[Number(attr(cell[1], 's') || 0)] ? serialDate(n, from1904) : '';
            value = date ? { date } : Number.isFinite(n) ? Math.round(n * 1e6) / 1e6 : '';
          }
          if (value !== '') cells[c] = value;
        }
        rows[r] = cells;
      }
      sheets.push({ name: attr(m[0], 'name'), rows });
    });
    if (!sheets.some(s => s.rows.some(r => r && r.length))) throw new ExcelError('There is nothing written in this Excel file.');
    return sheets;
  }

  /** A CSV file as one sheet, in the same shape as open(). */
  function openCsv(text, name) {
    const rows = [[]];
    let cell = '';
    let col = 0;
    let quoted = false;
    const src = text.replace(/^\ufeff/, '').slice(0, MAX_TEXT);
    const sep = (src.split('\n')[0].match(/;/g) || []).length > (src.split('\n')[0].match(/,/g) || []).length ? ';' : ',';
    const end = () => {
      const t = cell.trim();
      const row = rows[rows.length - 1];
      if (t) row[col] = /^-?\d+(\.\d+)?$/.test(t) ? Number(t) : t;
      col++;
      cell = '';
    };
    for (let i = 0; i < src.length; i++) {
      const c = src[i];
      if (quoted) {
        if (c === '"' && src[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') quoted = false; else cell += c;
      } else if (c === '"') quoted = true;
      else if (c === sep || c === '\t') end();
      else if (c === '\n') { end(); rows.push([]); col = 0; } else if (c !== '\r') cell += c;
    }
    end();
    if (!rows.some(r => r.length)) throw new ExcelError('There is nothing written in this file.');
    return [{ name, rows: rows.map(r => Array.from(r)) }];
  }

  // ---------- The app's own form ----------
  const digits = s => s.replace(/[০-৯]/g, d => d.charCodeAt(0) - 0x9E6).replace(/[०-९]/g, d => d.charCodeAt(0) - 0x966);
  // One spelling for letters such as "য়", which files store in two ways
  const words = v => (v === undefined ? '' : typeof v === 'object' ? v.date : String(v)).normalize('NFC').trim();

  /** { amount } in rupees, null for an empty cell, or { bad } for something that is not an amount. */
  function amount(v) {
    const raw = words(v);
    if (!raw || /^[-–—]$/.test(raw)) return null;
    const s = digits(raw).replace(/^(₹|rs\.?|inr)\s*/i, '').replace(/\s*(\/-|\/=)$/, '').replace(/[,\s]/g, '');
    if (typeof v === 'object' || !/^\d+(\.\d+)?$/.test(s)) return { bad: raw };
    const n = Math.round(Number(s) * 100) / 100;
    return n ? { amount: n } : null;
  }

  /** A date cell for the form's month: { date, note }. */
  function formDate(v, ym) {
    const raw = words(v);
    if (!raw) return { date: '', note: '' };
    const s = digits(raw);
    const two = n => String(n).padStart(2, '0');
    let d = '';
    let m;
    if (typeof v === 'object') d = v.date;
    else if (/^\d{1,2}$/.test(s)) d = `${ym}-${two(s)}`;
    else if ((m = /^(\d{1,2})[./-](\d{1,2})[./-](\d{4}|\d{2})$/.exec(s))) d = `${m[3].length === 2 ? '20' + m[3] : m[3]}-${two(m[2])}-${two(m[1])}`;
    else if (/^\d{4}-\d{2}-\d{2}$/.test(s)) d = s;
    if (ScanPlace.validDate(d) && d.startsWith(ym)) return { date: d, note: '' };
    // Excel set to American dates turns 05/04 (5 April) into 4 May.
    const turned = d && `${d.slice(0, 4)}-${d.slice(8, 10)}-${d.slice(5, 7)}`;
    if (typeof v === 'object' && ScanPlace.validDate(turned) && turned.startsWith(ym)) {
      return { date: turned, note: `Excel had day and month the other way round (${raw}).` };
    }
    return { date: '', note: `The date "${raw}" is not in this month.` };
  }

  const MARK = /SHG CASH BOOK FORM\s*([123])/i;
  function formSheets(sheets) {
    const out = {};
    sheets.forEach(sh => {
      const m = MARK.exec(words((sh.rows[0] || [])[0]));
      if (m && !out[m[1]]) out[m[1]] = sh;
    });
    return Object.keys(out).length ? out : null;
  }
  const isForm = sheets => !!formSheets(sheets);

  function head(form) {
    const at = (row, col = 1) => (form[1].rows[row - 1] || [])[col];
    const mon = Number(digits(words(at(4))));
    const year = Number(digits(words(at(5))));
    return { at, ym: mon >= 1 && mon <= 12 && year >= 2000 && year < 2100 ? `${year}-${String(mon).padStart(2, '0')}` : '' };
  }

  /**
   * Turns up to three filled forms (or one form split over several files) into a reading, the same shape
   * table.js returns. files: [{ name, sheets }]; ym: the month the cash book is open on.
   */
  function readForms(files, ym) {
    const forms = files.map(f => ({ name: f.name, form: formSheets(f.sheets) })).filter(f => f.form);
    const months = [...new Set(forms.filter(f => f.form[1]).map(f => head(f.form).ym).filter(Boolean))];
    const reading = { shg_name: '', members: [], months: [], not_placed: [] };
    const problems = [];
    const known = new Set();
    const addMember = (name, name_as, unsure) => {
      const keys = [name, name_as].map(ScanPlace.nameKey).filter(Boolean);
      if (!keys.length) return;
      if (!keys.some(k => known.has(k))) reading.members.push({ name, name_as, known_id: 0, unsure });
      keys.forEach(k => known.add(k));
    };

    forms.forEach(({ form }) => {
      if (!form[1]) return;
      const { at } = head(form);
      if (!reading.shg_name) reading.shg_name = words(at(3));
      form[1].rows.slice(12).forEach(r => { if (r) addMember(words(r[0]), words(r[1]), ''); });
    });

    forms.forEach(({ name: file, form }) => {
      const own = form[1] ? head(form).ym : '';
      if (form[1] && !own) {
        problems.push(`${file}: write the month (1 to 12) and the year on Form 1. Nothing was taken from this file.`);
        return;
      }
      if (!own && months.length > 1) {
        problems.push(`${file}: it has no Form 1, so its month is not known. Nothing was taken from this file.`);
        return;
      }
      const M = { ym: own || months[0] || ym, figures: [], member_openings: [], savings: [], repayments: [], loans: [], entries: [] };
      reading.months.push(M);
      const money = (v, place) => {
        const a = amount(v);
        if (a && a.bad) {
          reading.not_placed.push({ text: `${place}: "${a.bad}"`, why: `This is not an amount (${file}).` });
          return 0;
        }
        return a ? a.amount : 0;
      };

      if (form[1]) {
        const { at } = head(form);
        [['opening_cash', 6], ['opening_bank', 7], ['closing_cash', 8], ['closing_bank', 9]].forEach(([figure, row]) => {
          if (!words(at(row))) return;
          const zero = Number(digits(words(at(row)))) === 0;
          const a = money(at(row), `Form 1, B${row}`);
          if (a || zero) M.figures.push({ figure, amount: a, unsure: '' });
        });
        form[1].rows.forEach((r, i) => {
          if (i < 12 || !r) return;
          const name = words(r[0]) || words(r[1]);
          const a = money(r[2], `Form 1, C${i + 1}`);
          if (a && name) M.member_openings.push({ member: name, amount: a, unsure: '' });
          else if (a) reading.not_placed.push({ text: `Form 1, row ${i + 1}: ₹${a}`, why: 'No member name is written in this row.' });
        });
      }

      if (form[2]) {
        form[2].rows.forEach((r, i) => {
          if (i < 4 || !r) return;
          const place = c => `Form 2, ${c}${i + 1}`;
          const [saved, principal, interest, loan] = ['C', 'D', 'E', 'F'].map((c, k) => money(r[k + 2], place(c)));
          if (!saved && !principal && !interest && !loan) return;
          const { date, note } = formDate(r[0], M.ym);
          const name = words(r[1]);
          if (name) addMember(name, '', known.size ? 'This name is not in the member list of Form 1.' : '');
          if (saved) {
            let day = M.savings.find(x => x.date === date && !!x.members.length === !!name && !x.note === !note);
            if (!day || !name) {
              day = { date, members: [], written_total: null, unsure: note, note };
              M.savings.push(day);
            }
            if (name) day.members.push({ member: name, amount: saved });
            else day.written_total = saved;
          }
          if (!name && (principal || interest || loan)) {
            reading.not_placed.push({ text: `Form 2, row ${i + 1}: ₹${principal + interest + loan}`, why: 'No member name is written in this row.' });
            return;
          }
          if (principal || interest) M.repayments.push({ date, member: name, principal, interest, unsure: note });
          if (loan) M.loans.push({ date, member: name, amount: loan, unsure: note });
        });
        M.savings.forEach(x => { delete x.note; });
      }

      if (form[3]) {
        const kinds = {};
        Object.entries(ScanPlace.KINDS).forEach(([k, label]) => { kinds[ScanPlace.nameKey(label)] = k; });
        form[3].rows.forEach((r, i) => {
          if (i < 4 || !r) return;
          const a = money(r[2], `Form 3, C${i + 1}`);
          if (!a) return;
          const kind = kinds[ScanPlace.nameKey(words(r[1]))];
          const details = words(r[4]);
          if (!kind) {
            reading.not_placed.push({ text: `Form 3, row ${i + 1}: ${words(r[1]) || 'no type'} ₹${a}${details ? ` - ${details}` : ''}`, why: 'Please choose the type from the list in the form.' });
            return;
          }
          const { date, note } = formDate(r[0], M.ym);
          const how = words(r[3]).toLowerCase();
          M.entries.push({ kind, date, amount: a, mode: /^b/.test(how) ? 'bank' : /^c/.test(how) ? 'cash' : '', details, unsure: note });
        });
      }
    });
    return { reading, problems };
  }

  return { open, openCsv, isForm, readForms, amount, words, digits, ExcelError };
});
