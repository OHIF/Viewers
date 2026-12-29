/**
 * The first characters that make a spreadsheet read a cell as a formula
 * (OWASP, CSV injection): a label or a DICOM text that starts with one of
 * them would run when the file is opened.
 */
const FORMULA_START = /^\s*[=+\-@\t\r\n]/;

/**
 * A text that a spreadsheet reads as a number, sign and exponent included:
 * `-0.25`, `+3`, `1e-7`. It starts like a formula, but it is the number.
 */
const NUMBER = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;

/** Whether a cell must be quoted (RFC 4180): it holds a comma, a quote or a line break. */
const NEEDS_QUOTES = /[",\r\n]/;

/**
 * One cell of a CSV file. A finite number is written as it is, and so is a
 * text that is a number (a DICOM value or a rounded statistic such as
 * `-0.25`); a number that is not finite, a missing value and an empty text
 * are an empty cell. Any other text that a spreadsheet would read as a
 * formula gets a leading apostrophe, so that it stays text, and a text that
 * holds a comma, a quote or a line break is quoted, with its quotes doubled.
 * Any other value is written as its text, so a list is one cell.
 */
export function csvCell(value: unknown): string {
  if (value === undefined || value === null) {
    return '';
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? String(value) : '';
  }
  let text = String(value);
  if (FORMULA_START.test(text) && !NUMBER.test(text)) {
    text = `'${text}`;
  }
  return NEEDS_QUOTES.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/**
 * One row of a CSV file: its cells, each made with `csvCell`, separated by
 * commas. A hole in the row (a column that the row does not fill) is an
 * empty cell.
 */
export function csvRow(cells: readonly unknown[]): string {
  return cells.map(csvCell).join(',');
}
