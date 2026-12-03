# Builds the Excel test fixtures:  python3 tests/make_xlsx.py   (needs openpyxl)
import os
from openpyxl import Workbook
from openpyxl.cell.rich_text import CellRichText, TextBlock
from openpyxl.cell.text import InlineFont

here = os.path.join(os.path.dirname(os.path.abspath(__file__)), "fixtures")
os.makedirs(here, exist_ok=True)

wb = Workbook(); ws = wb.active; ws.title = "Cards"
ws.append(["Quantity", "Name", "Set", "Card Number", "Set Code", "Printing", "Condition", "Language", "My Price"])
ws.append([4, "Buddy-Buddy Poffin", "SV05: Temporal Forces", "144/162", "TEF", "Normal", "Near Mint", "English", 0.5])
ws.append([1, "Iono - 254/193", "SV02: Paldea Evolved", "254/193", "PAL", "Holofoil", "Lightly Played", "English", 30])
ws.append([12, "Nest Ball", "SV01: Scarlet & Violet", "181/198", "SVI", "Reverse Holofoil", "Near Mint", "English", 0.1 + 0.2])
wb.save(os.path.join(here, "tcgplayer.xlsx"))

wb = Workbook(); ws = wb.active; ws.title = "Sheet with a title"
other = wb.create_sheet("Notes"); other.append(["this sheet should be ignored"])
ws.append(["My Pokemon binder — for sale"])
ws.append([])
ws.append(["Card name", "Set code", "No.", "Copies", "Price SGD", "Lang"])
ws.append([CellRichText(TextBlock(InlineFont(b=True), "Boss's Orders"), " & Friends"), "PAL", "172", 2, 0.8, "EN"])
ws.append(["ナンジャモ", "sv2a", "091", 1, 25, "Japanese"])
ws.append([None, None, None, None, None, None])
ws.append(["Counter Catcher", "PAR", 160, 3, 0.3, None])
wb.save(os.path.join(here, "messy.xlsx"))
print("fixtures written to", here)
