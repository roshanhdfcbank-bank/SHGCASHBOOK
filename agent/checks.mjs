import place from '../public/scan-place.js';

const { paise, text, validDate, nameKey, savingsAmount, flows, figure } = place;
const rs = p => `₹${text(p)}`;

/** Compares a reading with itself and with the totals on the page. Returns what does not agree. */
export function findProblems(reading) {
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
      const what = `${place.KINDS[e.kind]} of ${rs(paise(e.amount))}`;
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
