/*
 * Puts a reading (from a photo, a form or an Excel file) into the cash book data.
 * No page or network access here, so the same file runs in the browser and in tests.
 *
 * A reading: { shg_name, members: [{ name, name_as, known_id, unsure }], months, not_placed: [{ text, why }] }
 * A month: { ym, figures: [{ figure, amount, unsure }], member_openings: [{ member, amount, unsure }],
 *   savings: [{ date, members: [{ member, amount }], written_total, unsure }],
 *   repayments: [{ date, member, principal, interest, unsure }], loans: [{ date, member, amount, unsure }],
 *   entries: [{ kind, date, amount, mode: 'cash' | 'bank' | '', details, unsure }] }
 * figure: opening_cash, opening_bank, closing_cash, closing_bank, closing_loans, savings_total, principal_total,
 *   interest_total, loans_total, receipts_cash, receipts_bank, payments_cash, payments_bank.
 * unsure is empty, or one sentence for the user to check.
 *
 * Amounts in a reading are rupees (numbers). Amounts in the cash book are strings such as "500.00".
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.ScanPlace = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  const KINDS = {
    mc: 'Member collection for bank loan instalment',
    rf: 'RF received',
    vl: 'VO loan received',
    bi: 'Bank interest received',
    cb: 'Cash deposited to bank',
    wd: 'Cash withdrawn from bank',
    bl: 'Bank loan repayment (EMI)',
    sh: 'SHG expenses',
    bc: 'Bank charges',
    vc: 'VO contribution',
    vr: 'VO loan repayment',
    ox: 'Other expense'
  };
  const MAX_MEMBERS = 20;
  const DEPOSIT_KINDS = ['mc', 'rf', 'vl', 'bi'];
  const BANK_BY_DEFAULT = ['rf', 'vl', 'bi', 'bc'];
  // Tab numbers used by index.html
  const TAB = { members: 0, savings: 1, repayment: 2, loan: 3, deposits: 4, expenses: 5 };

  const paise = v => Math.round((parseFloat(v) || 0) * 100);
  const text = p => (p / 100).toFixed(2);
  const isBlank = v => v === undefined || v === null || v === '';
  const show = d => (d ? `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(2, 4)}` : 'no date');

  function validDate(d) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d || '')) return false;
    const x = new Date(d + 'T00:00:00Z');
    return !Number.isNaN(x.getTime()) && x.toISOString().slice(0, 10) === d;
  }

  function nameKey(n) {
    return String(n || '').normalize('NFC').toLowerCase()
      .replace(/^\s*(smt|shri|sri|srimati|shrimati|mrs|miss|ms|mr|md)[.\s]+/, '')
      .replace(/[\s.,'’\-]+/g, '');
  }

  function entryMode(e) {
    if (e.kind === 'bi') return 'bank';
    return e.mode || (BANK_BY_DEFAULT.includes(e.kind) ? 'bank' : 'cash');
  }

  /** One meeting's savings in paise: the member amounts when they are listed, else the written total. */
  function savingsAmount(sv) {
    return sv.members.length
      ? sv.members.reduce((a, m) => a + paise(m.amount), 0)
      : paise(sv.written_total);
  }

  /** Money in and out for one month of a reading, in paise, without the opening balance. */
  function flows(month) {
    const f = { inCash: 0, inBank: 0, outCash: 0, outBank: 0 };
    month.savings.forEach(sv => { f.inCash += savingsAmount(sv); });
    month.repayments.forEach(r => { f.inCash += paise(r.principal) + paise(r.interest); });
    month.loans.forEach(l => { f.outCash += paise(l.amount); });
    month.entries.forEach(e => {
      const a = paise(e.amount);
      if (e.kind === 'cb') { f.inBank += a; f.outCash += a; return; }
      if (e.kind === 'wd') { f.inCash += a; f.outBank += a; return; }
      const side = DEPOSIT_KINDS.includes(e.kind) ? 'in' : 'out';
      f[side + (entryMode(e) === 'bank' ? 'Bank' : 'Cash')] += a;
    });
    return f;
  }

  function figure(month, name) {
    const hit = month.figures.find(x => x.figure === name);
    return hit ? paise(hit.amount) : null;
  }

  function hasEntries(M) {
    return M.sv.some(w => paise(w.a))
      || Object.values(M.rp).some(r => paise(r.p) || paise(r.i))
      || Object.values(M.fl).some(r => paise(r.a))
      || Object.values(M.L).some(list => list.some(e => paise(e.a)));
  }
  const isUntouched = M => !hasEntries(M) && !paise(M.oc) && !paise(M.ob)
    && !Object.values(M.memOpen || {}).some(v => paise(v));

  /** An entry whose date belongs to another month moves to that month. */
  function groupByMonth(reading) {
    const out = {};
    const get = ym => out[ym] || (out[ym] = {
      ym, figures: [], member_openings: [], savings: [], repayments: [], loans: [], entries: []
    });
    reading.months.forEach(m => {
      if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(m.ym)) return;
      const home = get(m.ym);
      home.figures.push(...m.figures);
      home.member_openings.push(...m.member_openings);
      ['savings', 'repayments', 'loans', 'entries'].forEach(k => m[k].forEach(x => {
        const ok = validDate(x.date);
        (ok ? get(x.date.slice(0, 7)) : home)[k].push({ ...x, date: ok ? x.date : '' });
      }));
    });
    return Object.keys(out).sort().map(k => out[k]);
  }

  /**
   * Writes the reading into `s` (the cash book data) and returns the report shown to the user.
   * tools: { emptyMonth(oc, ob, memOpen), analyze(ym), assameseName(name), linked(ym), link() } from index.html.
   * linked(ym) is the month before when it decides the opening balance, link() carries balances forward.
   *
   * Row status: placed | already | conflict | missed. A conflict keeps the saved value and carries
   * use(), which writes the photo's value instead.
   */
  function place(s, reading, tools) {
    const rows = [];
    const add = (ym, tab, what, status, note, use) =>
      rows.push({ ym, tab, what, status, note: note || '', use: use || null });

    if (reading.shg_name && !s.shg) s.shg = reading.shg_name;

    // ---- Members ----
    const memberOf = {};
    reading.members.forEach(r => {
      const keys = [nameKey(r.name), nameKey(r.name_as)].filter(Boolean);
      if (!keys.length) return;
      let m = s.mem.find(x => r.known_id && x.id === r.known_id)
        || s.mem.find(x => [nameKey(x.n), nameKey(x.as)].some(k => k && keys.includes(k)));
      if (!m) {
        m = s.mem.find(x => !x.n && !x.as);
        if (!m && s.mem.length >= MAX_MEMBERS) {
          add('', TAB.members, `Member: ${r.name || r.name_as}`, 'missed', `An SHG can have up to ${MAX_MEMBERS} members.`);
          return;
        }
        if (!m) {
          m = { id: s.nid++, n: '', as: '', o: '' };
          s.mem.push(m);
        }
        m.n = r.name;
        m.as = r.name_as || tools.assameseName(r.name);
        m.asAuto = !r.name_as;
        add('', TAB.members, `New member: ${r.name || r.name_as}`, 'placed', r.unsure);
      }
      keys.forEach(k => { memberOf[k] = m; });
    });
    const label = m => m.n || m.as;

    // The app opens with an empty current month. Left in place, it would look like a month that closed at zero.
    const months = groupByMonth(reading);
    if (months.length) {
      const wanted = months.map(m => m.ym);
      Object.keys(s.months).forEach(k => {
        if (!wanted.includes(k) && isUntouched(s.months[k])) delete s.months[k];
      });
    }

    months.forEach(R => {
      const ym = R.ym;
      let fresh = false;
      if (!s.months[ym] || isUntouched(s.months[ym])) {
        fresh = true;
        const before = Object.keys(s.months).filter(k => k < ym).sort().pop();
        if (before) {
          const prev = tools.analyze(before);
          const memOpen = {};
          s.mem.forEach(m => { memOpen[m.id] = text(prev.memberOut[m.id] || 0); });
          s.months[ym] = tools.emptyMonth(text(prev.cl.c), text(prev.cl.b), memOpen);
        } else {
          s.months[ym] = tools.emptyMonth('', '', {});
        }
      }
      const M = s.months[ym];
      // Everything placed from photos is remembered, so the same page scanned twice is not counted twice.
      const log = M.scan || (M.scan = []);
      const newest = Object.keys(s.months).sort().pop() === ym;

      // ---- Opening balances ----
      [['opening_cash', 'oc', 'Opening cash'], ['opening_bank', 'ob', 'Opening bank']].forEach(([fig, key, name]) => {
        const hit = R.figures.find(x => x.figure === fig);
        if (!hit) return;
        const v = paise(hit.amount);
        const what = `${name} ₹${text(v)}`;
        const set = () => { M[key] = text(v); M.ot = text(paise(M.oc) + paise(M.ob)); };
        const differs = !isBlank(M[key]) && paise(M[key]) !== v;
        const from = tools.linked && tools.linked(ym);
        if (from) {
          add(ym, TAB.savings, what, differs ? 'conflict' : 'already', differs
            ? `The month before closed at ₹${M[key]}, and the app always carries that forward. If this record is right, correct ${from.slice(5)}/${from.slice(0, 4)}.` : hit.unsure);
          return;
        }
        if (fresh || isBlank(M[key])) {
          const carried = M[key];
          set();
          add(ym, TAB.savings, what, 'placed', differs
            ? `The month before closed at ₹${carried}. ${hit.unsure}` : hit.unsure);
        } else if (!differs) add(ym, TAB.savings, what, 'already', hit.unsure);
        else add(ym, TAB.savings, what, 'conflict', `The cash book already has ₹${M[key]}.`, set);
      });

      R.member_openings.forEach(o => {
        const m = memberOf[nameKey(o.member)];
        const v = paise(o.amount);
        const what = `${o.member}: opening loan ₹${text(v)}`;
        if (!m) { add(ym, TAB.members, what, 'missed', 'This name is not in the member list.'); return; }
        const cur = M.memOpen[m.id];
        const set = () => { M.memOpen[m.id] = text(v); if (newest) m.o = text(v); };
        const differs = !isBlank(cur) && paise(cur) !== v;
        if (fresh || isBlank(cur)) {
          set();
          add(ym, TAB.members, what, 'placed', differs
            ? `The month before ended with ₹${cur} for this member. ${o.unsure}` : o.unsure);
        } else if (!differs) add(ym, TAB.members, what, 'already', o.unsure);
        else add(ym, TAB.members, what, 'conflict', `The cash book already has ₹${cur}.`, set);
      });

      const noDate = x => (x.date ? '' : 'No date could be read. Please choose it. ');

      // ---- Weekly savings: the app keeps one group total per week ----
      const byDate = [];
      R.savings.forEach(sv => {
        const amt = savingsAmount(sv);
        if (amt <= 0) return;
        const same = sv.date && byDate.find(x => x.date === sv.date);
        const notes = [sv.unsure];
        if (sv.members.length && !isBlank(sv.written_total) && paise(sv.written_total) !== amt) {
          notes.push(`The members add up to ₹${text(amt)} but the page says ₹${text(paise(sv.written_total))}.`);
        }
        if (same) { same.amt += amt; same.notes.push(...notes); }
        else byDate.push({ date: sv.date, amt, notes });
      });
      byDate.forEach(sv => {
        const what = `Savings ${show(sv.date)} ₹${text(sv.amt)}`;
        const note = (noDate(sv) + sv.notes.filter(Boolean).join(' ')).trim();
        const sig = `sv|${sv.date}|${sv.amt}`;
        const onDay = sv.date && M.sv.find(w => w.d === sv.date && paise(w.a));
        if ((log.includes(sig) && M.sv.some(w => paise(w.a))) || (onDay && paise(onDay.a) === sv.amt)) {
          add(ym, TAB.savings, what, 'already', note);
          return;
        }
        if (onDay) {
          add(ym, TAB.savings, what, 'conflict', `The cash book already has ₹${onDay.a} on this date.`,
            () => { onDay.a = text(sv.amt); log.push(sig); });
          return;
        }
        const free = w => w && !w.d && !paise(w.a);
        const week = sv.date ? Math.floor((Number(sv.date.slice(8, 10)) - 1) / 7) : -1;
        const slot = free(M.sv[week]) ? M.sv[week] : M.sv.find(free);
        if (!slot) {
          add(ym, TAB.savings, what, 'missed', 'All 5 weeks of this month are already filled.');
          return;
        }
        slot.d = sv.date;
        slot.a = text(sv.amt);
        log.push(sig);
        add(ym, TAB.savings, what, 'placed', note);
      });

      // ---- Repayments and fresh loans: the app keeps one line per member per month ----
      const touched = new Set();
      function perMember(x, box, tab, fields, name, what) {
        const m = memberOf[nameKey(x.member)];
        if (!m) { add(ym, tab, what, 'missed', 'This name is not in the member list.'); return; }
        const vals = {};
        fields.forEach(([key, from]) => { vals[key] = paise(x[from]); });
        if (!Object.values(vals).some(v => v > 0)) return;
        const id = `${name}|${m.id}`;
        const sig = [id, x.date, ...Object.values(vals)].join('|');
        const cur = box[m.id] || {};
        const filled = fields.some(([key]) => paise(cur[key]));
        const same = filled && (cur.d || '') === x.date && fields.every(([key]) => paise(cur[key]) === vals[key]);
        const note = (noDate(x) + (x.unsure || '')).trim();
        const set = () => {
          const next = { ...cur, d: x.date };
          fields.forEach(([key]) => { next[key] = vals[key] ? text(vals[key]) : ''; });
          box[m.id] = next;
          log.push(sig);
        };
        if ((filled && log.includes(sig)) || same) {
          add(ym, tab, what, 'already', touched.has(id) ? 'It appears twice in these records and was counted once.' : note);
        } else if (!filled) {
          set();
          touched.add(id);
          add(ym, tab, what, 'placed', note);
        } else if (touched.has(id) || (x.date && cur.d && x.date !== cur.d)) {
          const next = { ...cur, d: [cur.d || '', x.date].sort().pop() };
          fields.forEach(([key]) => {
            const v = paise(cur[key]) + vals[key];
            next[key] = v ? text(v) : '';
          });
          box[m.id] = next;
          log.push(sig);
          touched.add(id);
          add(ym, tab, what, 'placed',
            `Added to the ${show(cur.d)} amount, because the app keeps one line per member per month. ${note}`.trim());
        } else {
          const had = fields.map(([key, from]) => `${from} ₹${text(paise(cur[key]))}`).join(', ');
          add(ym, tab, what, 'conflict', `The cash book already has ${had} (${show(cur.d)}).`, set);
        }
      }
      const inOrder = list => [...list].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
      inOrder(R.repayments).forEach(r => perMember(r, M.rp, TAB.repayment, [['p', 'principal'], ['i', 'interest']], 'rp',
        `${r.member} repaid ${show(r.date)}: principal ₹${text(paise(r.principal))}, interest ₹${text(paise(r.interest))}`));
      inOrder(R.loans).forEach(l => perMember(l, M.fl, TAB.loan, [['a', 'amount']], 'fl',
        `New loan to ${l.member} ${show(l.date)} ₹${text(paise(l.amount))}`));

      // ---- Other deposits and expenses ----
      const matched = new Set();
      R.entries.forEach(e => {
        const a = paise(e.amount);
        if (a <= 0 || !KINDS[e.kind]) return;
        const contra = e.kind === 'cb' || e.kind === 'wd';
        const mode = entryMode(e) === 'bank' ? 'b' : 'c';
        const tab = contra || DEPOSIT_KINDS.includes(e.kind) ? TAB.deposits : TAB.expenses;
        const what = `${KINDS[e.kind]} ${show(e.date)} ₹${text(a)}${contra ? '' : mode === 'b' ? ' (bank)' : ' (cash)'}`
          + (e.details ? ` - ${e.details}` : '');
        const list = M.L[e.kind] || (M.L[e.kind] = []);
        const defaultMode = BANK_BY_DEFAULT.includes(e.kind) ? 'b' : 'c';
        // Two equal payments on one page are two payments, so each saved line can match only once.
        const twin = list.find(x => !matched.has(x) && (x.d || '') === e.date && paise(x.a) === a
          && (contra || (x.m || defaultMode) === mode));
        if (twin) {
          matched.add(twin);
          add(ym, tab, what, 'already', e.unsure);
          return;
        }
        const line = { d: e.date, a: text(a), t: e.details || '' };
        if (!contra) line.m = mode;
        list.push(line);
        matched.add(line);
        add(ym, tab, what, 'placed', (noDate(e) + (e.unsure || '')).trim());
      });
      if (tools.link) tools.link();
    });

    reading.not_placed.forEach(x => add('', null, x.text, 'missed', x.why));

    // ---- Does the finished month close where the paper book closes? ----
    const checks = [];
    months.forEach(R => {
      const res = tools.analyze(R.ym);
      const loans = Object.values(res.memberOut).reduce((a, b) => a + b, 0);
      [['closing_cash', res.cl.c, 'Closing cash'], ['closing_bank', res.cl.b, 'Closing bank'],
        ['closing_loans', loans, 'Loans outstanding']].forEach(([fig, app, name]) => {
        const paper = figure(R, fig);
        if (paper !== null) checks.push({ ym: R.ym, name, paper, app, ok: paper === app });
      });
    });

    if (months.length) s.activeYm = months[months.length - 1].ym;
    return { rows, checks, months: months.map(m => m.ym) };
  }

  const rs = p => `₹${text(p)}`;
  /** Compares a reading with itself and with the totals on the page. Returns what does not agree. */
  function findProblems(reading) {
    const out = [];
    const names = new Set(reading.members.flatMap(m => [nameKey(m.name), nameKey(m.name_as)]).filter(Boolean));

    for (const m of reading.months) {
      if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(m.ym)) {
        out.push(`"${m.ym}" is not a month in the form YYYY-MM.`);
        continue;
      }
      const at = what => `${m.ym}, ${what}`;
      const unknown = new Set();
      const checkName = n => { if (!names.has(nameKey(n))) unknown.add(n); };
      const checkDate = (d, what) => {
        if (d && !validDate(d)) out.push(at(`${what}: "${d}" is not a real date.`));
        else if (d && !d.startsWith(m.ym)) out.push(at(`${what}: the date ${d} is outside this month.`));
      };
      const checkAmount = (a, what) => {
        if (!(a >= 0)) out.push(at(`${what}: ${a} is not a possible amount.`));
      };

      m.member_openings.forEach(o => { checkName(o.member); checkAmount(o.amount, `opening loan of ${o.member}`); });
      m.savings.forEach(sv => {
        const what = `savings of ${sv.date || 'an undated meeting'}`;
        checkDate(sv.date, what);
        sv.members.forEach(x => { checkName(x.member); checkAmount(x.amount, `${what}, ${x.member}`); });
        if (sv.written_total !== null) {
          checkAmount(sv.written_total, what);
          if (sv.members.length && paise(sv.written_total) !== savingsAmount(sv)) {
            out.push(at(`${what}: the members add up to ${rs(savingsAmount(sv))} but the written total is ${rs(paise(sv.written_total))}.`));
          }
        }
      });
      m.repayments.forEach(r => {
        const what = `repayment by ${r.member}`;
        checkName(r.member);
        checkDate(r.date, what);
        checkAmount(r.principal, what);
        checkAmount(r.interest, what);
      });
      m.loans.forEach(l => {
        const what = `loan to ${l.member}`;
        checkName(l.member);
        checkDate(l.date, what);
        checkAmount(l.amount, what);
      });
      m.entries.forEach(e => {
        const what = `${KINDS[e.kind]} of ${rs(paise(e.amount))}`;
        checkDate(e.date, what);
        checkAmount(e.amount, what);
      });
      unknown.forEach(n => out.push(at(`"${n}" is used but is not in the members list.`)));

      const sum = (list, key) => list.reduce((a, x) => a + paise(x[key]), 0);
      const compare = (fig, got, what) => {
        const w = figure(m, fig);
        if (w !== null && w !== got) out.push(at(`${what}: your entries add up to ${rs(got)} but the page says ${rs(w)}.`));
      };
      compare('savings_total', m.savings.reduce((a, sv) => a + savingsAmount(sv), 0), 'total savings');
      compare('principal_total', sum(m.repayments, 'principal'), 'total principal repaid');
      compare('interest_total', sum(m.repayments, 'interest'), 'total interest');
      compare('loans_total', sum(m.loans, 'amount'), 'total new loans');

      const f = flows(m);
      for (const [key, name] of [['cash', 'Cash'], ['bank', 'Bank']]) {
        const open = figure(m, `opening_${key}`);
        const close = figure(m, `closing_${key}`);
        const got = f[`in${name}`];
        const paid = f[`out${name}`];
        const received = figure(m, `receipts_${key}`);
        const spent = figure(m, `payments_${key}`);
        // Books differ on whether these totals include the opening and closing balance, so accept both.
        if (received !== null && received !== got && received !== got + (open ?? 0)) {
          out.push(at(`${key} received: your entries add up to ${rs(got)} but the page total is ${rs(received)}.`));
        }
        if (spent !== null && spent !== paid && spent !== paid + (close ?? 0)) {
          out.push(at(`${key} paid: your entries add up to ${rs(paid)} but the page total is ${rs(spent)}.`));
        }
        if (open !== null && close !== null && open + got - paid !== close) {
          out.push(at(`${key} balance: opening ${rs(open)} + received ${rs(got)} - paid ${rs(paid)} = ${rs(open + got - paid)}, but the page closes at ${rs(close)}.`));
        }
      }
    }
    return out;
  }

  return { MAX_MEMBERS, KINDS, TAB, paise, text, validDate, nameKey, savingsAmount, flows, figure, findProblems, place };
});
