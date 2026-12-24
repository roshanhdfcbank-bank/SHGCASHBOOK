/* The check screen for records read from handwriting: the page on top, below it every value that was read.
   The user corrects or clears values before anything goes into the cash book.
   It works on a reading, described in scan-place.js. Uses esc and formatYmLabel from index.html. */
const readingCheck = (() => {
  const FIGURES = {
    opening_cash: 'Opening cash', opening_bank: 'Opening bank', savings_total: 'Total savings', principal_total: 'Total principal',
    interest_total: 'Total interest', loans_total: 'Total new loans', receipts_cash: 'Total receipts, cash', receipts_bank: 'Total receipts, bank',
    payments_cash: 'Total payments, cash', payments_bank: 'Total payments, bank',
    closing_cash: 'Closing cash', closing_bank: 'Closing bank', closing_loans: 'Loans with members at the end'
  };
  const bad = 'border:2px solid var(--bad)';
  const amountOk = v => v === '' || v === null || /^\d+(\.\d{1,2})?$/.test(String(v).replace(/[,\s]/g, ''));

  const dayFirst = d => (/^\d{4}-\d\d-\d\d$/.test(d) ? d.split('-').reverse().join('/') : d);
  /** "5/4/26" becomes 2026-04-05; anything that is not a date becomes null. */
  function toDate(v) {
    const m = /^(\d{1,2})[/.\-\s](\d{1,2})[/.\-\s](\d{4}|\d{2})$/.exec(v);
    const d = m && `${m[3].length === 2 ? '20' + m[3] : m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
    return d && ScanPlace.validDate(d) ? d : null;
  }

  /** Every place of a reading that names a member. */
  function uses(reading) {
    const out = [];
    reading.months.forEach(m => {
      out.push(...m.member_openings, ...m.repayments, ...m.loans);
      m.savings.forEach(sv => out.push(...sv.members));
    });
    return out;
  }

  function html(reading, shots) {
    const names = reading.members.map(m => m.name);
    const bar = document.getElementById('sticky_bar');
    const field = (path, label, value, unsure, type) => `<label><span>${esc(label)}</span>
      <input data-rd="${path}" ${type === 'date' ? 'inputmode="numeric" maxlength="10" placeholder="DD/MM/YYYY"' : type === 'amount' ? 'inputmode="decimal" maxlength="12"' : 'maxlength="100"'} value="${esc(value === null ? '' : type === 'date' ? dayFirst(value) : String(value))}" style="${unsure || (type === 'date' && !value) ? bad : ''}"></label>`;
    const who = (path, value, unsure) => `<label><span>Member</span><select data-rd="${path}" style="width:100%;${unsure ? bad : ''}">${
      [...new Set([...names, value])].map(n => `<option ${n === value ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select></label>`;
    const note = t => (t ? `<p style="margin:2px 0 8px;color:var(--bad);font-size:13px">${esc(t)}</p>` : '');
    const row = (x, inner) => `<div class="chk" style="border-top:1px solid var(--bd);padding:8px 0">${inner}</div>${note(x.unsure)}`;
    const part = (title, rows) => (rows.length ? `<h4 style="margin:16px 0 4px">${title}</h4>${rows.join('')}` : '');

    const months = reading.months.map((m, i) => {
      const at = (list, j, key) => `months.${i}.${list}.${j}.${key}`;
      return `<h3 style="margin-top:18px">${/^\d{4}-(0[1-9]|1[0-2])$/.test(m.ym) ? formatYmLabel(m.ym) : 'Month not clear'}</h3>
        <label class="m">Month, if this is wrong: <input type="month" data-rd-month="${i}" value="${esc(m.ym)}" placeholder="YYYY-MM"></label>
        ${part('Savings', m.savings.map((sv, j) => row(sv, field(at('savings', j, 'date'), 'Date', sv.date, sv.unsure, 'date')
          + sv.members.map((x, k) => field(at('savings', j, `members.${k}.amount`), x.member, x.amount, sv.unsure, 'amount')).join('')
          + (sv.written_total !== null || !sv.members.length ? field(at('savings', j, 'written_total'), 'Total', sv.written_total, sv.unsure, 'amount') : ''))))}
        ${part('Loan repayments', m.repayments.map((x, j) => row(x, field(at('repayments', j, 'date'), 'Date', x.date, x.unsure, 'date') + who(at('repayments', j, 'member'), x.member, x.unsure)
          + field(at('repayments', j, 'principal'), 'Principal', x.principal, x.unsure, 'amount') + field(at('repayments', j, 'interest'), 'Interest', x.interest, x.unsure, 'amount'))))}
        ${part('New loans', m.loans.map((x, j) => row(x, field(at('loans', j, 'date'), 'Date', x.date, x.unsure, 'date') + who(at('loans', j, 'member'), x.member, x.unsure)
          + field(at('loans', j, 'amount'), 'Amount', x.amount, x.unsure, 'amount'))))}
        ${part('Deposits and expenses', m.entries.map((x, j) => row(x, `<label><span>Kind</span><select data-rd="${at('entries', j, 'kind')}" style="width:100%">${
          Object.entries(ScanPlace.KINDS).map(([k, t]) => `<option value="${k}" ${k === x.kind ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select></label>`
          + field(at('entries', j, 'date'), 'Date', x.date, x.unsure, 'date') + field(at('entries', j, 'amount'), 'Amount', x.amount, x.unsure, 'amount')
          + field(at('entries', j, 'details'), 'Details', x.details, ''))))}
        ${part('Loans the members owed at the start', m.member_openings.map((x, j) => row(x, who(at('member_openings', j, 'member'), x.member, x.unsure)
          + field(at('member_openings', j, 'amount'), 'Amount', x.amount, x.unsure, 'amount'))))}
        ${m.figures.length ? part('Balances and totals on the page', [`<div class="chk">${m.figures.map((x, j) => field(at('figures', j, 'amount'), FIGURES[x.figure] || x.figure, x.amount, x.unsure, 'amount')).join('')}</div>`]) : ''}`;
    }).join('');

    return `${shots.length ? `<div style="position:sticky;top:${bar ? bar.offsetHeight : 0}px;z-index:5;background:var(--card,#fff);padding:4px 0 8px">
        <div style="max-height:38vh;overflow:auto;border:1px solid var(--bd);border-radius:8px;-webkit-overflow-scrolling:touch">
          ${shots.map((u, i) => `<img src="${u}" alt="Page ${i + 1}" style="display:block;width:170%;max-width:none">`).join('')}
        </div><small class="m">Move the page with your finger to compare.</small></div>` : ''}
      ${reading.members.length ? `<h4 style="margin:12px 0 4px">Names on the page</h4><div class="chk">${reading.members.map((m, i) => `<label><span>${m.known_id ? 'Member' : 'New member'}</span>
        <input data-rd-name="${i}" value="${esc(m.name)}" maxlength="100" list="rd_names" style="${m.unsure ? bad : ''}"></label>`).join('')}</div>
        <datalist id="rd_names">${s.mem.filter(m => m.n).map(m => `<option value="${esc(m.n)}">`).join('')}</datalist>` : ''}
      ${months}
      ${part('Not put anywhere', reading.not_placed.map(x => `<p style="margin:4px 0">${esc(x.text)}<br><small class="m">${esc(x.why)}</small></p>`))}`;
  }

  /** Takes over what the user changed. Returns true when the screen must be drawn again. */
  function change(reading, el) {
    const d = el.dataset;
    if (d.rdName != null) {
      const m = reading.members[+d.rdName];
      const name = el.value.trim();
      if (!name) { el.value = m.name; return false; }
      uses(reading).forEach(u => { if (u.member === m.name) u.member = name; });
      const known = s.mem.find(x => ScanPlace.nameKey(x.n) === ScanPlace.nameKey(name));
      Object.assign(m, { name, name_as: known ? known.as || '' : m.name_as, known_id: known ? known.id : 0, unsure: '' });
      return true;
    }
    if (d.rdMonth != null) {
      const m = reading.months[+d.rdMonth];
      if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(el.value) || el.value === m.ym) return false;
      [...m.savings, ...m.repayments, ...m.loans, ...m.entries].forEach(x => {
        if (!x.date.startsWith(m.ym)) return;
        x.date = el.value + x.date.slice(7);
        if (!ScanPlace.validDate(x.date)) x.date = '';
      });
      m.ym = el.value;
      return true;
    }
    if (!d.rd) return false;
    const path = d.rd.split('.');
    const key = path.pop();
    const at = path.reduce((o, k) => o[k], reading);
    const v = el.value.trim();
    if (key === 'date') {
      at.date = v ? toDate(v) || v : '';
      el.value = dayFirst(at.date);
      el.style.border = toDate(el.value) ? '' : '2px solid var(--bad)';
      return false;
    }
    at[key] = v;
    const wrong = ['amount', 'principal', 'interest', 'written_total'].includes(key) && !amountOk(at[key]);
    el.style.border = wrong ? '2px solid var(--bad)' : '';
    return false;
  }

  /** The reading with numbers as numbers and without cleared values, or an Error that says what to correct. */
  function finish(reading) {
    const r = JSON.parse(JSON.stringify(reading));
    const num = v => {
      if (v === '' || v === null) return null;
      if (!amountOk(v)) throw new Error(`"${v}" is not an amount. Please correct the boxes marked in red.`);
      return Number(String(v).replace(/[,\s]/g, ''));
    };
    r.months.forEach(m => {
      [...m.savings, ...m.repayments, ...m.loans, ...m.entries].forEach(x => {
        if (x.date && !ScanPlace.validDate(x.date)) throw new Error(`"${x.date}" is not a date. Please write it as DD/MM/YYYY.`);
      });
      const keep = list => list.map(x => ({ ...x, amount: num(x.amount) })).filter(x => x.amount);
      // A balance of 0 is a real balance; every other 0 means nothing was paid
      m.figures = m.figures.map(x => ({ ...x, amount: num(x.amount) })).filter(x => x.amount !== null);
      m.member_openings = keep(m.member_openings);
      m.loans = keep(m.loans);
      m.entries = keep(m.entries);
      m.savings = m.savings.map(sv => ({ ...sv, members: keep(sv.members), written_total: num(sv.written_total) }))
        .filter(sv => sv.members.length || sv.written_total);
      m.repayments = m.repayments.map(x => ({ ...x, principal: num(x.principal) || 0, interest: num(x.interest) || 0 })).filter(x => x.principal || x.interest);
    });
    return r;
  }

  return { html, change, finish };
})();
