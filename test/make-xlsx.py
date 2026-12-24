"""Filled forms and an ordinary workbook for excel.test.mjs, with invented data. Run: python3 test/make-xlsx.py"""
import datetime
from pathlib import Path
from openpyxl import Workbook, load_workbook

HERE = Path(__file__).resolve().parent
form = lambda: load_workbook(HERE.parent / 'public' / 'SHG_Cashbook_Form.xlsx')
(HERE / 'xlsx').mkdir(exist_ok=True)


def fill(wb, name, month, year, openings, members, rows, others):
    a, b, c = wb.worksheets[:3]
    a['B3'], a['B4'], a['B5'] = name, month, year
    for r, v in zip((6, 7, 8, 9), openings):
        a.cell(r, 2, v)
    for sheet, start, data in ((a, 13, members), (b, 5, rows), (c, 5, others)):
        for i, row in enumerate(data):
            for j, v in enumerate(row):
                if v is not None:
                    cell = sheet.cell(start + i, j + 1, v)
                    if isinstance(v, datetime.date):
                        cell.number_format = 'dd/mm/yyyy'
    return wb


d = datetime.date
fill(form(), 'Jonaki SHG', 4, 2026, (1000, 5000, 850, 5150),
     [('Rekha Das', None, 2000), ('Mina Bora', 'মীনা বৰা', None)],
     [('5', 'Rekha Das', 100, 500, 50, None), (d(2026, 4, 5), 'Mina Bora', 50), ('12/04/2026', None, 150),
      (d(2026, 12, 4), 'Mina Bora', None, None, None, '₹800/-')],
     [(20, 'Cash deposited to bank', 200), ('30-04-26', 'Bank charges', 50, 'Bank', 'SMS charge')]).save(HERE / 'xlsx' / 'april.xlsx')
fill(form(), 'Jonaki SHG', 5, 2026, (0, None, None, None), [('Rekha Das',)],
     [('৭', 'Rekha Das', '১০০'), ('31/12/2026', 'Someone New', 20), ('9', None, None, 70), ('9', 'Rekha Das', 'ten')],
     [('9', 'Fine', 10), ('9', 'SHG expenses', 25, 'Cash', 'tea & <sugar>')]).save(HERE / 'xlsx' / 'may.xlsx')

wb = Workbook()
ws = wb.active
ws.title = 'April & May'
ws.append(['Member', 'Date', 'Saved'])
ws.append(['Rekha "R" Das', d(2026, 4, 5), 100.5])
wb.create_sheet('secret').sheet_state = 'hidden'
wb['secret']['A1'] = 'hidden text'
wb.save(HERE / 'xlsx' / 'other.xlsx')
