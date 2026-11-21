---
name: medication-export
description: Page layout for a patient's medication summary (for family) or medication history (for a doctor) as a PDF, in English or Portuguese. Use when turning a medication export document (JSON) into a PDF.
---

# Medication export PDF

You receive an **export document** as JSON. Turn it into **one** PDF that a
person can read easily, often an older person or a busy doctor. Plain, large, readable.

## Golden rules

- Use **every value exactly as given**: same words, same spelling, same order.
  Never translate, shorten, summarise, correct or reorder anything.
- **Add nothing.** No extra advice, warnings, icons, logos, colours or comments.
  The only text on the page is the text in the document.
- All headings and labels are **in the document** (already in the right language).
  Never write your own headings.
- If a section is `null`, leave it out completely.

## Page

- A4 portrait, margins 2 cm on every side.
- Font: **Helvetica** (the PDF built-in font, e.g. `Helvetica` and
  `Helvetica-Bold` in reportlab). Don't embed other fonts: the text must stay
  selectable and searchable. Helvetica covers Portuguese accents (ã, ç, é...).
- Black text on white. The only other colour allowed: a light grey
  (#E6E6E6) background for table header rows.
- Body text 13 pt, line spacing about 1.4. Title 22 pt bold. Section headings
  16 pt bold, with space above them.
- Page numbers at the bottom centre, 10 pt: "1 / 2".

## Layout, in this order

1. **Title**: `title`.
2. **Patient line**: `name_label`: `patient_name` (the name in bold).
   Then `generated_on_label`: `generated_on` on the next line.
3. **Allergies**: heading `allergies.heading`, then each item of
   `allergies.items` as a bullet. Make the allergy items **bold**: they matter most.
4. **Notes** (only if `notes` is not null): heading `notes.heading`, then each
   item as a bullet.
5. **Current medicines**: the table `current_medicines` (see Tables).
6. **Past medicines** (only if `past_medicines` is not null): the table
   `past_medicines`.
7. **Closing note** (only if `closing_note` is not null): after a thin
   horizontal line, `closing_note` in italic (Helvetica-Oblique), 12 pt.

## Tables

Each table has `heading`, `columns`, `rows` and `empty_text`.

- Show `heading` as a section heading.
- If `rows` is empty, show `empty_text` as a normal paragraph instead of a table.
- Otherwise: one header row with `columns` (bold, light grey background), then
  one row per item of `rows`, cells in the same order as `columns`.
- Use the full page width. Thin grey grid lines (0.5 pt). Cell padding about 4 pt.
- **Wrap** long text inside the cell (use Paragraph cells in reportlab).
  Never cut text off and never make the font smaller than 11 pt to fit.
  Give the first column (the medicine name) a bit more width.
- If a table goes onto the next page, repeat the header row.

## Output

- Save exactly **one** file: the PDF, with the file name given in the request.
- Don't save any other files (no images, no copies, no scripts in the outputs).
