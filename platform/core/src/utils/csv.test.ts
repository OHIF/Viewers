import { csvCell, csvRow } from './csv';

/**
 * Reads a CSV text back into its rows of cells, the way RFC 4180 defines it
 * and a spreadsheet reads it: a quoted cell can hold commas, line breaks and
 * doubled quotes. Rows end at a line feed outside quotes.
 */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (quoted) {
      if (char === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (char === '"') {
        quoted = false;
      } else {
        cell += char;
      }
    } else if (char === '"') {
      quoted = true;
    } else if (char === ',') {
      row.push(cell);
      cell = '';
    } else if (char === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += char;
    }
  }
  row.push(cell);
  rows.push(row);
  return rows;
}

/**
 * Values that the CSV reports write, and the cell that a spreadsheet must
 * read back from the file.
 */
const CORPUS: Array<[unknown, string]> = [
  // Numbers, and texts that are numbers: the number, as it is.
  [1.5, '1.5'],
  [-0.25, '-0.25'],
  [-1000, '-1000'],
  [1e-7, '1e-7'],
  [0, '0'],
  ['-0.25', '-0.25'],
  ['+3', '+3'],
  ['-.5', '-.5'],
  ['-1.5E+10', '-1.5E+10'],
  ['1.0000', '1.0000'],
  ['20200923', '20200923'],
  ['1.2.840.10008.5.1.4.1.1.2', '1.2.840.10008.5.1.4.1.1.2'],
  // Texts: as they are, commas, quotes and line breaks included.
  ['Liver', 'Liver'],
  ['Doe, John', 'Doe, John'],
  ['the "hot" lesion', 'the "hot" lesion'],
  ['two\nlines', 'two\nlines'],
  ['two\r\nlines', 'two\r\nlines'],
  ['a\rb', 'a\rb'],
  ['Lesion #2', 'Lesion #2'],
  ['mm³', 'mm³'],
  ["'quoted already", "'quoted already"],
  // Texts that a spreadsheet would run: an apostrophe first.
  ['=1+1', "'=1+1"],
  ['+A1', "'+A1"],
  ['-1+1', "'-1+1"],
  ['-2-3', "'-2-3"],
  ['@SUM(A1)', "'@SUM(A1)"],
  ['\t=1', "'\t=1"],
  ['\r=1', "'\r=1"],
  ['\n=1', "'\n=1"],
  ['   =1', "'   =1"],
  ['  Liver', '  Liver'],
  ['-', "'-"],
  ['-Infinity', "'-Infinity"],
  ['-1.5 2 3', "'-1.5 2 3"],
  ['=HYPERLINK("http://x","Liver, left")', `'=HYPERLINK("http://x","Liver, left")`],
  ["-cmd|' /C calc'!A0", "'-cmd|' /C calc'!A0"],
  // A list is one cell.
  [[1.5, -2, 3], '1.5,-2,3'],
  [[-1.5, 2, 3], "'-1.5,2,3"],
  // No value: an empty cell.
  [undefined, ''],
  [null, ''],
  ['', ''],
  [NaN, ''],
  [Infinity, ''],
  [-Infinity, ''],
];

describe('a CSV cell', () => {
  it('is a plain text or number as it is', () => {
    expect(csvRow(['Liver', 'Segment 1', 1.5, -0.25, 0, 1e-7])).toBe(
      'Liver,Segment 1,1.5,-0.25,0,1e-7'
    );
  });

  it('keeps a text that is a number, its sign included, as it is', () => {
    for (const number of ['-0.25', '+3', '-3', '-.5', '5.', '-1.5E+10', '1e-7', '1.0000', '-0']) {
      expect(csvCell(number)).toBe(number);
    }
    expect(csvCell(-3)).toBe('-3');
  });

  it('quotes a text with a comma, a quote or a line break, and doubles its quotes', () => {
    expect(csvCell('Liver, left')).toBe('"Liver, left"');
    expect(csvCell('the "hot" lesion')).toBe('"the ""hot"" lesion"');
    expect(csvCell('two\nlines')).toBe('"two\nlines"');
    expect(csvCell('two\r\nlines')).toBe('"two\r\nlines"');
    expect(csvCell('a\rb')).toBe('"a\rb"');
  });

  it('keeps a text that a spreadsheet would run as a formula a text', () => {
    for (const formula of ['=1+1', '+A1', '-1+1', '@SUM(A1)', '\tx', '-', '-1.5 2 3']) {
      expect(csvCell(formula)).toBe(`'${formula}`);
    }
    expect(parseCsv(csvCell('=HYPERLINK("http://x","y")'))).toEqual([
      [`'=HYPERLINK("http://x","y")`],
    ]);
    // A carriage return first is both a formula start and a line break.
    expect(csvCell('\r=1')).toBe(`"'\r=1"`);
  });

  it('is empty for a missing value and for a number that is not finite', () => {
    expect(csvRow([undefined, null, NaN, Infinity, -Infinity, ''])).toBe(',,,,,');
  });

  it('is empty for a column that the row does not fill', () => {
    const row: unknown[] = [];
    row[0] = 'Length';
    row[2] = -1.5;
    expect(csvRow(row)).toBe('Length,,-1.5');
    row.length = 5;
    expect(csvRow(row)).toBe('Length,,-1.5,,');
  });

  it('reads back as the cells it was made from, one row for each row', () => {
    const inputs = CORPUS.map(([value]) => value);
    const expected = CORPUS.map(([, cell]) => cell);
    // One cell per row, and all of them in one row.
    const text = [...inputs.map(value => csvRow([value])), csvRow(inputs)].join('\n');
    const rows = parseCsv(text);

    expect(rows).toHaveLength(inputs.length + 1);
    expect(rows.slice(0, -1)).toEqual(expected.map(cell => [cell]));
    expect(rows.at(-1)).toEqual(expected);
  });
});
