"""Makes public/SHG_Cashbook_Form.xlsx. Run: python3 tools/make-form.py (needs openpyxl).

public/excel.js reads the form from these exact places, so change both together.
"""
import re
from pathlib import Path

from openpyxl import Workbook
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.worksheet.datavalidation import DataValidation

PUBLIC = Path(__file__).resolve().parent.parent / 'public'
source = (PUBLIC / 'scan-place.js').read_text(encoding='utf-8')
block = re.search(r'const KINDS = \{(.*?)\};', source, re.S)[1]
KINDS = re.findall(r"\w+: '([^']+)'", block)
assert len(KINDS) == 12

GREEN = PatternFill('solid', fgColor='1B4332')
HEAD = PatternFill('solid', fgColor='D8F3DC')
FILL = PatternFill('solid', fgColor='FFFBEB')
thin = Side(style='thin', color='B7C4BC')
BOX = Border(left=thin, right=thin, top=thin, bottom=thin)
wrap = Alignment(wrap_text=True, vertical='center')

book = Workbook()


def sheet(ws, title, note, widths, landscape=False):
    last = 'ABCDEF'[len(widths) - 1]
    for col, w in zip('ABCDEF', widths):
        ws.column_dimensions[col].width = w
    ws.merge_cells(f'A1:{last}1')
    ws['A1'] = title
    ws['A1'].font = Font(bold=True, size=14, color='FFFFFF')
    ws['A1'].fill = GREEN
    ws['A1'].alignment = wrap
    ws.row_dimensions[1].height = 26
    ws.merge_cells(f'A2:{last}2')
    ws['A2'] = note
    ws['A2'].alignment = wrap
    ws['A2'].font = Font(size=10, color='444444')
    ws.row_dimensions[2].height = 48
    ws.page_setup.paperSize = 9
    ws.page_setup.orientation = 'landscape' if landscape else 'portrait'
    ws.page_setup.fitToWidth = 1
    ws.page_setup.fitToHeight = 0
    ws.sheet_properties.pageSetUpPr.fitToPage = True


def table(ws, row, heads, until, formats):
    for i, h in enumerate(heads):
        c = ws.cell(row, i + 1, h)
        c.font = Font(bold=True)
        c.fill = HEAD
        c.border = BOX
        c.alignment = wrap
    ws.row_dimensions[row].height = 34
    for r in range(row + 1, until + 1):
        for i, f in enumerate(formats):
            c = ws.cell(r, i + 1)
            c.border = BOX
            c.fill = FILL
            if f:
                c.number_format = f
    ws.freeze_panes = ws.cell(row + 1, 1)
    ws.print_title_rows = f'{row}:{row}'


def choose(ws, cells, formula, message, strict=True):
    dv = DataValidation(type='list', formula1=formula, allow_blank=True, showErrorMessage=strict)
    dv.error = message
    dv.errorTitle = 'SHG Cash Book'
    ws.add_data_validation(dv)
    dv.add(cells)


def amounts(ws, cells):
    dv = DataValidation(type='decimal', operator='greaterThanOrEqual', formula1='0', allow_blank=True, showErrorMessage=True)
    dv.error = 'Write only the amount in rupees, for example 500 or 1250.50'
    dv.errorTitle = 'SHG Cash Book'
    ws.add_data_validation(dv)
    dv.add(cells)


MONEY = '#,##0.00'

ws = book.active
ws.title = '1 Group and members'
sheet(ws, 'SHG CASH BOOK FORM 1: GROUP AND MEMBERS',
      'Use one file for one month. Fill the yellow boxes. Do not move or delete rows, columns or headings: the app reads each box from its place.', [34, 30, 26])
for r, label in [(3, 'Name of SHG'), (4, 'Month (1 to 12)'), (5, 'Year (for example 2026)'), (6, 'Opening cash in hand ₹'),
                 (7, 'Opening bank balance ₹'), (8, 'Closing cash, if known (for checking) ₹'), (9, 'Closing bank, if known (for checking) ₹')]:
    ws.cell(r, 1, label).font = Font(bold=True)
    ws.cell(r, 1).alignment = wrap
    c = ws.cell(r, 2)
    c.fill = FILL
    c.border = BOX
    c.alignment = Alignment(horizontal='left')
    if r >= 6:
        c.number_format = MONEY
        ws.row_dimensions[r].height = 30 if r >= 8 else 18
choose(ws, 'B4', '"1,2,3,4,5,6,7,8,9,10,11,12"', 'Choose the month as a number from 1 to 12.')
amounts(ws, 'B6:B9')
amounts(ws, 'C13:C112')
ws.merge_cells('A11:C11')
ws['A11'] = 'Members'
ws['A11'].font = Font(bold=True, size=12)
table(ws, 12, ['Member name (English)', 'Name in Assamese (optional)', 'Loan still owed at the start of the month ₹'], 112, [None, None, MONEY])

ws = book.create_sheet('2 Savings and loans')
sheet(ws, 'SHG CASH BOOK FORM 2: SAVINGS AND LOANS',
      'One row for each member and meeting. Date: the day (5) or the full date (05/04/2026). For the savings of the whole group in one amount, leave the name empty.',
      [15, 30, 14, 18, 16, 18])
table(ws, 4, ['Date', 'Member name', 'Savings ₹', 'Loan principal repaid ₹', 'Interest paid ₹', 'New loan given ₹'], 604,
      ['@', None, MONEY, MONEY, MONEY, MONEY])
choose(ws, 'B5:B604', "'1 Group and members'!$A$13:$A$112", '', strict=False)
amounts(ws, 'C5:F604')

ws = book.create_sheet('3 Other money')
sheet(ws, 'SHG CASH BOOK FORM 3: OTHER MONEY RECEIVED AND PAID',
      'One row for each payment. Choose the type from the list. Date: the day (5) or the full date (05/04/2026).', [15, 44, 16, 14, 40], landscape=True)
table(ws, 4, ['Date', 'Type', 'Amount ₹', 'Cash or bank', 'Details (optional)'], 204, ['@', None, MONEY, None, None])
choose(ws, 'B5:B204', "'Types'!$A$1:$A$12", 'Please choose a type from the list.')
choose(ws, 'D5:D204', '"Cash,Bank"', 'Choose Cash or Bank.')
amounts(ws, 'C5:C204')

ws = book.create_sheet('Types')
for i, k in enumerate(KINDS):
    ws.cell(i + 1, 1, k)
ws.sheet_state = 'hidden'

book.save(PUBLIC / 'SHG_Cashbook_Form.xlsx')
print('saved')
