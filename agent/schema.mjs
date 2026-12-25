import { z } from 'zod';

const unsure = z.string().describe('Empty if clearly read. Otherwise one short sentence saying what is unclear.');
const date = z.string().describe('YYYY-MM-DD, or empty if no date is written or it cannot be read.');
const member = z.string().describe('Exactly the "name" used for this person in the members list.');
const rupees = z.number().describe('Rupees, for example 1250 or 1250.5');

export const MemberList = z.object({
  shg_name: z.string().describe('Name of the group if written, else empty.'),
  members: z.array(z.object({
    name: z.string().describe('Name in English letters. If the page has it only in another script, write it in English letters the way it is said.'),
    name_as: z.string().describe('Name in Assamese script if the page has it in Assamese or Bengali script, else empty.'),
    opening: z.number().nullable().describe('Loan this member owed the group at the start, in rupees; null if the list has no such amount for this member.'),
    known_id: z.number().int().describe('The id from the known members list if it is the same person, else 0.'),
    unsure
  })).describe('Every member of the list, in the order of the page.'),
  written_total: z.number().nullable().describe('Total of the opening loans as written, else null.')
});

export const Reading = z.object({
  shg_name: z.string().describe('Name of the group if written, else empty.'),
  members: z.array(z.object({
    name: z.string().describe('Name in English letters.'),
    name_as: z.string().describe('Name in Assamese script if the page has it in Assamese or Bengali script, else empty.'),
    known_id: z.number().int().describe('The id from the known members list if it is the same person, else 0.'),
    unsure
  })),
  months: z.array(z.object({
    ym: z.string().describe('YYYY-MM'),
    figures: z.array(z.object({
      figure: z.enum([
        'opening_cash', 'opening_bank', 'savings_total', 'principal_total', 'interest_total', 'loans_total',
        'receipts_cash', 'receipts_bank', 'payments_cash', 'payments_bank',
        'closing_cash', 'closing_bank', 'closing_loans'
      ]),
      amount: rupees,
      unsure
    })).describe('Balances and month totals exactly as written on the page. Never calculated by you.'),
    member_openings: z.array(z.object({ member, amount: rupees, unsure }))
      .describe('Loan each member still owed to the group at the start of the month.'),
    savings: z.array(z.object({
      date,
      members: z.array(z.object({ member, amount: rupees })),
      written_total: z.number().nullable().describe('Total for this meeting as written, else null.'),
      unsure
    })).describe('One item for each meeting.'),
    repayments: z.array(z.object({ date, member, principal: rupees, interest: rupees, unsure })),
    loans: z.array(z.object({ date, member, amount: rupees, unsure })),
    entries: z.array(z.object({
      kind: z.enum(['mc', 'rf', 'vl', 'bi', 'cb', 'wd', 'bl', 'sh', 'bc', 'vc', 'vr', 'ox']),
      date,
      amount: rupees,
      mode: z.enum(['cash', 'bank', '']).describe('Empty if the page does not show it.'),
      details: z.string().describe('Short note from the page, such as "tea for meeting". Can be empty.'),
      unsure
    }))
  })),
  not_placed: z.array(z.object({
    text: z.string().describe('What the page says, with the amount.'),
    why: z.string()
  })).describe('Money written on the page that fits none of the places above, and photos or lines that cannot be read.')
});
