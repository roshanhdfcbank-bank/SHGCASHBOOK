/*
 * Turns the cells read from a cash book PDF (pdf-read.js) into cash book data, and adds that data to
 * the book on this device. No page or network access here, so the same file runs in tests.
 *
 * Amounts in cells are paise: null is an empty cell, NaN one that could not be read.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./scan-place.js'));
  else root.PdfBook = factory(root.ScanPlace);
})(typeof self !== 'undefined' ? self : this, function (ScanPlace) {
  const { text, paise, nameKey } = ScanPlace;
  const DEPOSITS = ['sv', 'ilr', 'mc', 'rf', 'vl', 'bi', 'cb', 'wd'];
  const PAYMENTS = ['fl', 'bl', 'sh', 'bc', 'vc', 'vr', 'ox', 'cb', 'wd'];
  const isNum = v => typeof v === 'number' && !Number.isNaN(v);
  const nextMonth = ym => {
    const [y, m] = ym.split('-').map(Number);
    return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
  };

  // ---------- Comparing print that may be misread ----------
  const plain = t => String(t || '').normalize('NFC').toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, '');
  function distance(a, b) {
    let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i++) {
      const cur = [i];
      for (let j = 1; j <= b.length; j++) {
        cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      }
      prev = cur;
    }
    return prev[b.length];
  }
  /** 1 for equal text, 0 for nothing in common. */
  function alike(a, b) {
    a = plain(a);
    b = plain(b);
    const n = Math.max(a.length, b.length);
    return n ? 1 - distance(a, b) / n : 0;
  }
  /** How well a printed line begins with a label. */
  function startsLike(line, label) {
    const a = plain(line);
    const b = plain(label);
    let best = 0;
    for (let n = Math.max(1, b.length - 3); n <= b.length + 3; n++) best = Math.max(best, alike(a.slice(0, n), b));
    return best;
  }

  // ---------- Repayment lines ----------
  const isDetail = r => r.date === null && r.cash === null && r.bank === null && r.total === null;
  function split(row) {
    const m = /^(.*?)[:;.]?\s*\S*?\s*([\d,]+\.\d\d)\s*\+\s*\S*?\s*([\d,]+\.\d\d)\s*$/.exec(row.text);
    const v = t => paise(t.replace(/,/g, ''));
    return m ? { p: v(m[2]), i: v(m[3]) } : null;
  }

  /** A long line is cut off at the edge of its cell. The principal and the first digits of the interest may be left. */
  function cutOff(row) {
    const m = /[^\d,.]([\d,]+\.\d\d)\s*\+(.*)$/.exec(row.text);
    if (!m) return null;
    const seen = /(\d[\d,]*\.?\d?)\D{0,2}$/.exec(m[2]);
    return { p: paise(m[1].replace(/,/g, '')), seen: seen ? seen[1].replace(/,/g, '') : '' };
  }

  /** Each day's repayment row with the member lines under it. */
  function days(rows) {
    const out = [];
    rows.forEach((r, i) => {
      if (!isDetail(r)) return;
      if (i && !isDetail(rows[i - 1])) out.push({ parent: rows[i - 1], all: [] });
      if (out.length) out[out.length - 1].all.push(r);
    });
    out.forEach(d => {
      const n = d.all.length;
      d.lines = d.all;
      d.members = n > 1 ? d.all.slice(0, -1) : d.all; // several members are followed by a "Day total" line
      d.total = isNum(d.parent.total) ? d.parent.total : d.parent.cash;
      const parts = d.members.map(split);
      const missing = parts.findIndex(x => !x);
      if (missing >= 0 && parts.filter(x => !x).length === 1) {
        const cut = cutOff(d.members[missing]);
        const i = cut && d.total - cut.p - parts.reduce((a, x) => a + (x ? x.p + x.i : 0), 0);
        // The last digit seen may itself be cut in half, so it is not compared.
        if (cut && i >= 0 && text(i).startsWith(cut.seen.slice(0, -1))) parts[missing] = { p: cut.p, i };
      }
      d.ok = parts.every(Boolean) && parts.reduce((a, x) => a + x.p + x.i, 0) === d.total;
      if (d.ok) d.parts = parts;
    });
    return out;
  }

  /** The one way to choose principal and interest for each line so that the day adds up, or null. */
  function solve(day) {
    const options = r => {
      const c = r.cands || { p: [], i: [] };
      const s = split(r);
      const p = [...new Set([...(s ? [s.p] : []), ...c.p])];
      const i = [...new Set([...(s ? [s.i] : []), ...c.i])];
      return p.flatMap(a => i.map(b => ({ p: a, i: b })));
    };
    const lists = day.members.map(options);
    if (lists.some(l => !l.length)) return null;
    const last = day.all.length > 1 ? options(day.all[day.all.length - 1]) : [];
    let found = [];
    let steps = 0;
    (function go(k, left, p, i, picked) {
      if (left < 0 || ++steps > 200000) return;
      if (k === lists.length) { if (!left) found.push({ p, i, picked }); return; }
      lists[k].forEach(o => go(k + 1, left - o.p - o.i, p + o.p, i + o.i, [...picked, o]));
    })(0, day.total, 0, 0, []);
    if (steps > 200000) return null;
    const agree = found.filter(f => last.some(o => o.p === f.p && o.i === f.i));
    if (agree.length) found = agree;
    return found.length === 1 ? found[0].picked : null;
  }

  // ---------- Pages to book ----------
  /**
   * labels: the dictionary T of index.html. Returns
   *   shg, assamese
   *   members   [{ id, name, picture }] in the order of the PDF
   *   months    [{ ym, M, paper, problems: [text] }]
   *   questions [{ kind: 'member' | 'split' | 'type', ... , picture }] - what a person has to decide
   */
  function build(pages, labels, emptyMonth) {
    const as = pages.filter(p => p.assamese).length > pages.length / 2;
    const L = k => labels[k][as ? 1 : 0];
    const problems = [];
    const questions = [];

    // A month ends with the page that carries the members' box.
    const groups = [];
    let open = null;
    pages.forEach(p => {
      if (!open) groups.push(open = { R: [], P: [], box: null });
      open.R.push(...p.R);
      open.P.push(...p.P);
      if (p.box) { open.box = p.box; open = null; }
    });
    groups.forEach(g => {
      const votes = {};
      g.R.concat(g.P).forEach(r => { if (r.date) votes[r.date.slice(0, 7)] = (votes[r.date.slice(0, 7)] || 0) + 1; });
      if (g.box && g.box.date) votes[g.box.date.slice(0, 7)] = (votes[g.box.date.slice(0, 7)] || 0) + 2;
      g.ym = Object.keys(votes).sort((a, b) => votes[b] - votes[a])[0] || '';
    });
    groups.forEach((g, i) => { if (!g.ym && i && groups[i - 1].ym) g.ym = nextMonth(groups[i - 1].ym); });
    const good = groups.filter(g => g.ym && g.box);
    if (good.length < groups.length) problems.push('Some pages are missing or could not be read, so their month was left out.');

    // Every page of one PDF lists the same members in the same order.
    const count = Math.max(0, ...good.map(g => g.box.members.length));
    const clean = t => t.replace(/^\W*\d+\s*[.,]?\s*/, '').replace(/^[\s.,:;|]+|[\s.,:;|]+$/g, '');
    const printed = as ? [] : good.flatMap(g => [
      ...days(g.R).flatMap(d => d.members.map(r => (/^[^\p{L}]*(?:L\s)?([\p{L}][\p{L}. ]+):/u.exec(r.text) || [])[1])),
      ...g.P.map(r => (/Fresh loan to\s*[-–—]\s*(.+)$/.exec(r.text) || [])[1])
    ]).filter(Boolean).map(clean);
    const members = Array.from({ length: count }, (_, i) => {
      const seen = good.map(g => g.box.members[i]).filter(Boolean);
      const names = seen.flatMap(m => [clean(m.text), clean(m.again || '')]).filter(Boolean);
      // The same names are printed in the repayment and loan lines.
      if (!as) {
        [...new Set(names)].slice(0, 1).forEach(n => printed.forEach(x => { if (alike(x, n) >= 0.8) names.push(x); }));
      }
      // The name that is closest to all the other readings of it. Later pages print better in old Assamese PDFs.
      let name = '', best = -1;
      names.forEach(n => {
        const score = names.reduce((a, x) => a + alike(n, x), 0);
        if (score >= best) { best = score; name = n; }
      });
      if (as && names.length) name = names[names.length - 1];
      return { id: i + 1, name, seen: names, picture: seen.length ? seen[seen.length - 1].picture : '' };
    });
    const likeness = (line, m) => Math.max(0, ...[m.name, ...m.seen].map(n => startsLike(line, n)));

    /** The lines of a day follow the order of the members, which settles names that look alike. */
    function whose(lines) {
      const n = members.length;
      const score = lines.map(l => members.map(m => likeness(l, m)));
      const memo = {};
      const go = (k, from) => {
        if (k === lines.length) return { sum: 0, pick: [] };
        const key = k + '|' + from;
        if (memo[key]) return memo[key];
        let best = { sum: -1e9, pick: [] };
        for (let j = from; j <= n - (lines.length - k); j++) {
          const rest = go(k + 1, j + 1);
          if (score[k][j] + rest.sum > best.sum) best = { sum: score[k][j] + rest.sum, pick: [j, ...rest.pick] };
        }
        return (memo[key] = best);
      };
      const { pick } = go(0, 0);
      return lines.map((_, k) => {
        const j = pick[k];
        if (j === undefined) return { m: null, sure: false };
        const next = Math.max(0, ...score[k].filter((_, x) => x !== j));
        return { m: members[j], sure: score[k][j] >= 0.6 && (score[k][j] - next >= 0.12 || (score[k][j] === 1 && next < 1)) };
      });
    }
    const nameIn = t => t.replace(/^\s*(?:↳|[^\p{L}\p{N}]+|(?:L|Ls|Ly|LO|l|4|b|>)\s+)\s*/u, '');

    const months = good.map(g => {
      const M = emptyMonth('', '', {});
      const bad = [];
      const total = r => r.date === null && r.total !== null;
      const paper = { tr: g.R.find(total), tp: g.P.find(total), cl: g.P.filter(total).pop(), loans: {}, sum: g.box.total };
      const mend = r => {
        // Cash and bank never share a line, except in the opening balance and the totals.
        const one = r.cash !== null && r.bank !== null ? null : r.cash !== null ? 'cash' : 'bank';
        if (one && Number.isNaN(r[one])) r[one] = r.total;
        if (!one && Number.isNaN(r.cash)) r.cash = r.total - r.bank;
        if (!one && Number.isNaN(r.bank)) r.bank = r.total - r.cash;
        return r;
      };
      const rowsOf = side => g[side].filter(r => !total(r) && !isDetail(r)).map(mend);
      const amt = r => (r.cash || 0) + (r.bank || 0);
      const byDay = days(g.R);
      const again = [];

      const kindOf = (r, side) => {
        const inBank = r.cash === null;
        const kinds = (side === 'R' ? DEPOSITS : PAYMENTS).filter(k => {
          if (k === 'sv' || k === 'ilr' || k === 'fl') return !inBank;
          if (k === 'bi') return inBank;
          if (k === 'cb') return inBank === (side === 'R');
          if (k === 'wd') return inBank === (side === 'P');
          return true;
        });
        const ranked = kinds.map(k => ({ k, v: startsLike(r.text, L(k)) })).sort((a, b) => b.v - a.v);
        const sure = ranked[0].v >= 0.55 && ranked[0].v - ranked[1].v >= 0.08;
        return { kind: ranked[0].k, sure, kinds };
      };
      const after = (r, k) => {
        const parts = r.text.split(/\s+[-–—]\s*|\s*[-–—]\s+/);
        if (parts.length > 1) return parts.slice(1).join(' - ').trim();
        const latin = as && /(?:^|[\s-])([A-Za-z][\x20-\x7e]*)$/.exec(r.text.replace(/\(EMI\)/, ''));
        if (latin) return latin[1].trim();
        const extra = plain(r.text).length - plain(L(k)).length;
        return extra > 2 ? r.text.split(/\s+/).slice(L(k).split(/\s+/).length).join(' ').trim() : '';
      };

      rowsOf('R').forEach((r, i) => {
        if (i === 0 && startsLike(r.text, L('ob')) > 0.55 && (r.date || '').slice(8) !== '' && Number((r.date || '').slice(8)) === 1) {
          M.oc = text(r.cash || 0);
          M.ob = text(r.bank || 0);
          return;
        }
        const day = byDay.find(d => d.parent === r);
        const { kind, sure, kinds } = day ? { kind: 'ilr', sure: true, kinds: [] } : kindOf(r, 'R');
        again.push({ r, side: 'R', kind });
        if (kind === 'sv') {
          const w = /([1-5])\s*[)\]}|]?\s*$/.exec(r.text);
          const free = k => M.sv[k] && !paise(M.sv[k].a);
          const slot = w && free(w[1] - 1) ? w[1] - 1 : M.sv.findIndex((_, k) => free(k));
          if (slot >= 0) M.sv[slot] = { d: r.date || '', a: text(amt(r)) };
          else bad.push(`Savings of ₹${text(amt(r))} did not fit in the 5 weeks.`);
        } else if (kind === 'ilr') {
          if (!day) { bad.push(`The repayment of ₹${text(amt(r))} does not say which member paid.`); return; }
          const parts = day.parts || solve(day);
          whose(day.members.map(l => nameIn(l.text))).forEach((w, k) => {
            const line = day.members[k];
            const v = parts ? parts[k] : split(line) || { p: (cutOff(line) || { p: 0 }).p, i: 0 };
            const q = { kind: 'split', ym: g.ym, date: r.date || '', day: day.total, member: w.m ? w.m.id : 0, p: v.p, i: v.i, picture: line.picture, askMember: !w.sure, askAmount: !day.parts };
            if (q.askMember || q.askAmount) questions.push(q);
            else M.rp[q.member] = { d: q.date, p: v.p ? text(v.p) : '', i: v.i ? text(v.i) : '' };
          });
        } else {
          if (kind === 'wd') return; // read from the bank side on the right
          line(kind, r, sure, kinds);
        }
      });
      rowsOf('P').forEach(r => {
        const { kind, sure, kinds } = kindOf(r, 'P');
        again.push({ r, side: 'P', kind });
        if (kind === 'fl') {
          const name = after(r, 'fl');
          const [w] = whose([name || r.text.split(/\s+/).slice(-2).join(' ')]);
          const q = { kind: 'member', ym: g.ym, date: r.date || '', member: w.m ? w.m.id : 0, amount: amt(r), picture: r.picture };
          if (!w.sure || !sure) questions.push(q);
          else M.fl[q.member] = { d: q.date, a: text(q.amount) };
        } else if (kind !== 'cb') line(kind, r, sure, kinds);
      });

      function line(kind, r, sure, kinds) {
        const e = { d: r.date || '', a: text(amt(r)), t: ['cb', 'wd', 'bi'].includes(kind) && !/\s[-–—]\s/.test(r.text) ? '' : after(r, kind) };
        if (!['cb', 'wd', 'bi'].includes(kind)) e.m = r.cash === null ? 'b' : 'c';
        const usable = kinds.filter(k => !['sv', 'ilr', 'fl', 'cb', 'wd'].includes(k) || k === kind);
        if (sure) (M.L[kind] || (M.L[kind] = [])).push(e);
        else questions.push({ kind: 'type', ym: g.ym, date: e.d, amount: amt(r), value: kind, options: usable, entry: e, picture: r.picture });
      }

      // ---- Does what was read agree with the totals printed on the page? ----
      again.forEach(({ r }) => {
        if (!r.date) bad.push(`The date of "${r.text}" ₹${text(amt(r))} could not be read. Please choose it.`);
        if (isNum(r.total) && r.total !== amt(r)) bad.push(`"${r.text}" could not be read clearly.`);
      });
      [['R', 'tr', 'Deposits'], ['P', 'tp', 'Payments']].forEach(([side, key, name]) => {
        const rows = rowsOf(side);
        ['cash', 'bank'].forEach(k => {
          const sum = rows.reduce((a, r) => a + (r[k] || 0), 0);
          const want = paper[key] && paper[key][k];
          if (sum !== want) bad.push(`${name} (${k}) add up to ₹${text(sum)}, but the PDF says ₹${isNum(want) ? text(want) : '?'}.`);
        });
      });
      members.forEach((m, i) => { paper.loans[m.id] = g.box.members[i] ? g.box.members[i].amount : 0; });
      const loanSum = Object.values(paper.loans).reduce((a, b) => a + b, 0);
      const unread = members.filter(m => Number.isNaN(paper.loans[m.id]));
      if (unread.length === 1 && isNum(paper.sum)) {
        paper.loans[unread[0].id] = 0;
        paper.loans[unread[0].id] = paper.sum - Object.values(paper.loans).reduce((a, b) => a + b, 0);
      } else if (loanSum !== paper.sum) bad.push('The members\' outstanding loans do not add up to the total on the PDF.');
      if (M.oc !== '') M.ot = text(paise(M.oc) + paise(M.ob));
      return { ym: g.ym, M, paper, problems: bad };
    });
    if (months.length && problems.length) months[0].problems.unshift(...problems);
    const title = (pages.find(p => p.title) || { title: '' }).title;
    return { shg: title, assamese: as, members, months, questions };
  }

  /** Puts the answered questions in place and works out each member's opening loan. Returns { shg, mem, months }. */
  function finish(draft) {
    const by = {};
    draft.months.forEach(m => { by[m.ym] = m.M; });
    draft.questions.forEach(q => {
      const M = by[q.ym];
      if (q.kind === 'split') {
        const had = M.rp[q.member];
        M.rp[q.member] = {
          d: q.date,
          p: text(q.p + (had ? paise(had.p) : 0)),
          i: text(q.i + (had ? paise(had.i) : 0))
        };
      } else if (q.kind === 'member') {
        const had = M.fl[q.member];
        M.fl[q.member] = { d: q.date, a: text(q.amount + (had ? paise(had.a) : 0)) };
      } else {
        const e = { ...q.entry };
        if (q.value === 'bi') delete e.m;
        (M.L[q.value] || (M.L[q.value] = [])).push(e);
      }
    });
    draft.questions = [];
    const months = {};
    draft.months.forEach(({ ym, M, paper }) => {
      draft.members.forEach(m => {
        const v = (paper.loans[m.id] || 0) + paise((M.rp[m.id] || {}).p) - paise((M.fl[m.id] || {}).a);
        M.memOpen[m.id] = text(v);
      });
      months[ym] = M;
    });
    return {
      shg: draft.shg,
      mem: draft.members.map(m => ({ id: m.id, n: draft.assamese ? '' : m.name, as: draft.assamese ? m.name : '' })),
      months
    };
  }

  // ---------- Adding to the book on this device ----------
  const busy = M => M.sv.some(w => paise(w.a)) || paise(M.oc) || paise(M.ob)
    || [M.rp, M.fl].some(b => Object.values(b).some(r => paise(r.p) || paise(r.i) || paise(r.a)))
    || Object.values(M.L).some(l => l.some(e => paise(e.a)))
    || Object.values(M.memOpen || {}).some(v => paise(v));

  /** Months of the PDF that already have entries on this device. */
  const clashes = (s, book) => Object.keys(book.months).filter(ym => s.months[ym] && busy(s.months[ym])).sort();

  /** Adds the months of the PDF. A month that exists is replaced; all other months stay. */
  function merge(s, book, tools) {
    if (!s.shg && book.shg) s.shg = book.shg;
    const ids = {};
    const taken = new Set();
    book.mem.forEach(r => {
      const keys = [nameKey(r.n), nameKey(r.as)].filter(Boolean);
      let m = s.mem.find(x => !taken.has(x.id) && [nameKey(x.n), nameKey(x.as)].some(k => k && keys.includes(k)));
      if (!m) {
        m = s.mem.find(x => !x.n && !x.as && !taken.has(x.id) && !Object.values(s.months).some(M => paise((M.memOpen || {})[x.id])));
        if (!m) {
          m = { id: s.nid++, n: '', as: '', o: '' };
          s.mem.push(m);
        }
        m.n = r.n || r.as || ''; // without an English name, the English screens show the Assamese one
        m.as = r.as || (r.n ? tools.assameseName(r.n) : '');
        m.asAuto = r.as ? !!r.asAuto : true;
      }
      taken.add(m.id);
      ids[r.id] = m.id;
    });
    // The app opens with an empty current month. Left in place, it would look like a month that closed at zero.
    Object.keys(s.months).forEach(k => { if (!book.months[k] && !busy(s.months[k])) delete s.months[k]; });
    const moved = box => Object.fromEntries(Object.entries(box || {}).filter(([id]) => ids[id]).map(([id, v]) => [ids[id], v]));
    const yms = Object.keys(book.months).filter(k => /^\d{4}-(0[1-9]|1[0-2])$/.test(k)).sort();
    yms.forEach(ym => {
      const M = book.months[ym];
      s.months[ym] = { ...M, memOpen: moved(M.memOpen), rp: moved(M.rp), fl: moved(M.fl) };
    });
    const newest = Object.keys(s.months).sort().pop();
    if (yms.includes(newest)) s.mem.forEach(m => { const v = s.months[newest].memOpen[m.id]; if (v !== undefined) m.o = v; });
    if (yms.length) s.activeYm = yms[yms.length - 1];
    return yms;
  }

  return { days, build, finish, clashes, merge, alike };
});
