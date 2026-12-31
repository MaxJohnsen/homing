// Reads an Excel file: each sheet as a table with its columns' letters and its rows' numbers, so a
// cell can be pointed at, and each cell as a person sees it there: what a formula came to, and dates
// and percentages as such, which are only numbers with a format. Empty rows and columns are left out.

import { inside, within, type Element, type Parts } from './file-office.ts';
import { onLine, table, textMost, type Writing } from './file-text.ts';

type Shown = 'date' | 'time' | 'date and time' | 'length' | 'percent' | 'number';

export function excel(parts: Parts, main: string, writing: Writing, count: (sheets: number) => void): void {
  const sheets: Element[] = [];
  let from1904 = false;
  parts.each(main, (name) => name === 'sheet' || name === 'workbookPr', (element) => {
    if (element.name === 'sheet') sheets.push(element);
    else from1904 = ['1', 'true'].includes(element.has.date1904 ?? '');
  });
  count(sheets.length);

  const formats = formatsOf(parts, parts.relatedOf(main, 'styles'));
  const shared: string[] = [];
  parts.each(parts.relatedOf(main, 'sharedStrings'), (name) => name === 'si', (item) => shared.push(textIn(item)));
  const related = new Map(parts.related(main).map((relation) => [relation.id, relation]));

  for (const [index, sheet] of sheets.entries()) {
    const found = related.get(sheet.has['r:id'] ?? '');
    const about = [onLine(sheet.has.name ?? ''), ...((sheet.has.state ?? 'visible') === 'visible' ? [] : ['hidden']), ...(found?.type === 'chartsheet' ? ['a chart'] : [])];
    const heading = `[Sheet ${index + 1}: ${about.join(', ')}`;
    const { columns, rows } = found?.type === 'worksheet' ? rowsOf(parts, found.path, (cell) => shownAs(cell, shared, formats, from1904)) : { columns: [], rows: [] };
    writing.gap();
    writing.line(rows.length || found?.type !== 'worksheet' ? `${heading}]` : `${heading}, empty]`);
    // The first row holds the columns' letters. A row ends at its last cell with something in it.
    const lines = table([['', ...columns.map(lettersOf)]]);
    if (rows.length) for (const line of lines) writing.line(line);
    for (const { number, cells } of rows) {
      const last = Math.max(...cells.keys());
      writing.line(table([[String(number), ...columns.filter((column) => column <= last).map((column) => cells.get(column) ?? '')]])[0]);
    }
    if (found && !found.outside) drawings(parts, found.path);
  }
}

type Row = { number: number; cells: Map<number, string> };

/**
 * A sheet's rows with something in them, and the columns any of them uses. It stops once they hold
 * more than is read anyway.
 */
function rowsOf(parts: Parts, path: string, shown: (cell: Element) => string): { columns: number[]; rows: Row[] } {
  const rows: Row[] = [];
  const columns = new Set<number>();
  let number = 0;
  let held = 0;
  parts.each(path, (name) => name === 'row', (row) => {
    number = Number(row.has.r) || number + 1;
    if (held > textMost) return;
    const cells = new Map<number, string>();
    let column = -1;
    for (const cell of row.in) {
      if (cell.name !== 'c') continue;
      column = cell.has.r ? columnOf(cell.has.r) : column + 1;
      const value = shown(cell).trim();
      if (!value) continue;
      cells.set(column, value);
      columns.add(column);
      held += value.length + 3;
    }
    if (cells.size) rows.push({ number, cells });
  });
  return { columns: [...columns].sort((a, b) => a - b), rows };
}

/** The column a cell such as AB12 is in, from 0. */
function columnOf(cell: string): number {
  let column = 0;
  for (const letter of /^[A-Z]{1,3}/.exec(cell)?.[0] ?? 'A') column = column * 26 + letter.charCodeAt(0) - 64;
  return column - 1;
}

/** A column's letters, such as AB. */
function lettersOf(column: number): string {
  return (column >= 26 ? lettersOf(Math.floor(column / 26) - 1) : '') + String.fromCharCode(65 + (column % 26));
}

/** Text in a cell or a shared one, whose runs may be formatted apart, without how to pronounce it. */
function textIn(element: Element): string {
  const runs = element.in.map((child) => (child.name === 't' ? child.text : child.name === 'r' ? (inside(child, 't')?.text ?? '') : ''));
  // A character XML can't hold is written as its number, such as a line break.
  return runs.join('').replace(/_x([0-9A-Fa-f]{4})_/g, (_, code: string) => String.fromCharCode(parseInt(code, 16)));
}

/** A cell as a person sees it in Excel. */
function shownAs(cell: Element, shared: string[], formats: Shown[], from1904: boolean): string {
  const value = inside(cell, 'v')?.text ?? '';
  const type = cell.has.t ?? 'n';
  if (type === 'inlineStr') return textIn(inside(cell, 'is') ?? cell);
  if (type === 's') return shared[Number(value)] ?? '';
  if (type === 'b') return value === '1' || value === 'true' ? 'TRUE' : value ? 'FALSE' : '';
  if (value && type === 'n' && Number.isFinite(Number(value))) return numberAs(Number(value), formats[Number(cell.has.s) || 0] ?? 'number', from1904);
  if (value) return value;
  // A program that never worked its formulas out leaves only the formulas.
  const formula = inside(cell, 'f')?.text;
  return formula ? `=${formula}` : '';
}

const day = 86_400_000;
/** Without what counting in binary adds, such as 0.30000000000000004. */
const plain = (value: number) => String(Number(value.toPrecision(15)));

function numberAs(value: number, shown: Shown, from1904: boolean): string {
  if (shown === 'percent') return `${plain(value * 100)}%`;
  // Past the year 9999, Excel shows no date either.
  if (shown === 'number' || value < 0 || value >= 2_958_466) return plain(value);
  const seconds = Math.round(value * 86_400);
  const two = (part: number) => String(part).padStart(2, '0');
  if (shown === 'length') return [Math.floor(seconds / 3600), two(Math.floor(seconds / 60) % 60), ...(seconds % 60 ? [two(seconds % 60)] : [])].join(':');
  // Excel counts days from 1900 as if that were a leap year, so those after its February are one off.
  const start = from1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, value < 60 ? 31 : 30);
  const [date, time] = new Date(start + (seconds / 86_400) * day).toISOString().slice(0, 19).split('T');
  const clock = time.endsWith(':00') ? time.slice(0, 5) : time;
  if (shown === 'time' && value < 1) return clock;
  return shown === 'date' && Number.isInteger(value) ? date : `${date} ${clock}`;
}

/** How each cell style shows a number, by the style's place in the list. */
function formatsOf(parts: Parts, path: string | undefined): Shown[] {
  const custom = new Map<number, string>();
  const styles: number[] = [];
  parts.each(path, (name, holder) => (name === 'numFmt' && holder === 'numFmts') || (name === 'xf' && holder === 'cellXfs'), ({ name, has }) => {
    if (name === 'numFmt') custom.set(Number(has.numFmtId), has.formatCode ?? '');
    else styles.push(Number(has.numFmtId) || 0);
  });
  return styles.map((id) => {
    const code = custom.get(id);
    return code === undefined ? builtIn(id) : formatOf(code);
  });
}

/** What Excel's own formats show, which files name only by number. */
function builtIn(id: number): Shown {
  if (id === 9 || id === 10) return 'percent';
  if (id === 22) return 'date and time';
  if (id === 46) return 'length';
  if ((id >= 18 && id <= 21) || id === 45 || id === 47) return 'time';
  return (id >= 14 && id <= 17) || (id >= 27 && id <= 36) || (id >= 50 && id <= 58) ? 'date' : 'number';
}

/** What a custom format shows, from the letters it's made of: that of numbers above zero, which comes first. */
function formatOf(code: string): Shown {
  // Words in quotes and characters marked to stand for themselves aren't part of it.
  const bare = code.replace(/"[^"]*"|\\.|_.|\*./g, '');
  if (/\[(h+|m+|s+)\]/i.test(bare)) return 'length';
  const format = bare.replace(/\[[^\]]*\]/g, '').split(';')[0].replace(/general|am\/pm|a\/p/gi, '').toLowerCase();
  if (format.includes('%')) return 'percent';
  const time = /[hs]/.test(format);
  // An m is a month, unless there are hours or seconds for it to be the minutes of.
  const date = /[yd]/.test(format) || (!time && format.includes('m'));
  return date ? (time ? 'date and time' : 'date') : time ? 'time' : 'number';
}

/** Counts the pictures and charts on a sheet. */
function drawings(parts: Parts, path: string): void {
  parts.each(parts.relatedOf(path, 'drawing'), (name) => name === 'wsDr', (drawing) => {
    for (const name of ['blip', 'chart']) within(drawing, name).forEach((element) => parts.sees(element));
  });
}
