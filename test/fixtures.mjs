export const month = (ym, over = {}) => ({
  ym, figures: [], member_openings: [], savings: [], repayments: [], loans: [], entries: [], ...over
});
export const reading = (over = {}) => ({ shg_name: '', members: [], months: [], not_placed: [], ...over });
export const person = (name, over = {}) => ({ name, name_as: '', known_id: 0, unsure: '', ...over });
export const fig = (figure, amount) => ({ figure, amount, unsure: '' });

/** A page that adds up: cash 1000 + 300 + 550 - 800 - 200 = 850, bank 5000 + 200 - 50 = 5150. */
export const april = () => reading({
  shg_name: 'Jonaki SHG',
  members: [person('Rekha Das'), person('Mina Bora', { name_as: 'মীনা বৰা' })],
  months: [month('2026-04', {
    figures: [fig('opening_cash', 1000), fig('opening_bank', 5000), fig('savings_total', 300),
      fig('closing_cash', 850), fig('closing_bank', 5150)],
    member_openings: [{ member: 'Rekha Das', amount: 2000, unsure: '' }],
    savings: [
      { date: '2026-04-05', members: [{ member: 'Rekha Das', amount: 100 }, { member: 'Mina Bora', amount: 50 }], written_total: 150, unsure: '' },
      { date: '2026-04-12', members: [], written_total: 150, unsure: 'The 5 is faint.' }
    ],
    repayments: [{ date: '2026-04-05', member: 'Rekha Das', principal: 500, interest: 50, unsure: '' }],
    loans: [{ date: '2026-04-12', member: 'Mina Bora', amount: 800, unsure: '' }],
    entries: [
      { kind: 'cb', date: '2026-04-20', amount: 200, mode: '', details: '', unsure: '' },
      { kind: 'bc', date: '2026-04-30', amount: 50, mode: '', details: 'SMS charge', unsure: '' }
    ]
  })],
  not_placed: [{ text: 'Fine 10', why: 'There is no place for fines.' }]
});
