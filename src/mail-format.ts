// How the text of an email Homing writes is laid out. The text is plain text, line for line, and
// may mark the little an email needs set apart, as Markdown writes it: **bold** and *italic* words,
// a heading, lists and tables. Nothing else is read, so every other character goes as typed. Homing
// writes every tag itself, from what it read, so nothing in the text becomes HTML of its own.

/** A stretch of a line: its text, and whether it's bold or italic. */
export interface Run {
  text: string;
  bold?: true;
  italic?: true;
}

/** A list: bullets, or numbers from the one its first item was written with, each item with the list inside it, if it has one. */
export interface List {
  ordered: boolean;
  start: number;
  items: { runs: Run[]; list?: List }[];
}

/** A table: its heading row, how each column lines up, where it says, and its rows, each as wide as the heading. */
export interface Table {
  head: Run[][];
  align: ('left' | 'center' | 'right' | null)[];
  rows: Run[][][];
}

/** One part of an email's text, top to bottom: a line, empty when it has no runs, a list or a table. */
export type Block = { line: Run[] } | { list: List } | { table: Table };

/**
 * What marks words in a line: an asterisk written with a backslash, which is an asterisk; two
 * asterisks around what's bold; one around what's italic, only where it stands as a word would,
 * after a space or what opens, such as a bracket, and before a space or what closes, so the
 * asterisks in a sum or an address stay. Each opens before a character that isn't a space and
 * closes after one.
 */
const marked = /\\(\*)|\*\*(?=\S)(.+?)(?<=\S)\*\*(?!\*)|(?<![^\s([{"'“«‘>])\*(?=[^\s*])(.+?)(?<=[^\s*])\*(?![^\s.,;:!?)\]}"'”»’<])/gu;

/** A line's runs: what's between asterisks bold or italic, the rest as typed. */
function runsOf(text: string, style: Pick<Run, 'bold' | 'italic'> = {}): Run[] {
  const runs: Run[] = [];
  const add = (...more: Run[]) => {
    for (const run of more) {
      const last = runs.at(-1);
      if (last && last.bold === run.bold && last.italic === run.italic) last.text += run.text;
      else if (run.text) runs.push(run);
    }
  };
  let at = 0;
  for (const found of text.matchAll(marked)) {
    add({ text: text.slice(at, found.index), ...style });
    if (found[1] !== undefined) add({ text: '*', ...style });
    else if (found[2] !== undefined) add(...runsOf(found[2], { ...style, bold: true }));
    else add(...runsOf(found[3], { ...style, italic: true }));
    at = found.index + found[0].length;
  }
  add({ text: text.slice(at), ...style });
  return runs;
}

/** A line that is a heading: one to six number signs, a space, then its words. */
const heading = /^#{1,6} +(\S.*?)(?: +#+)?\s*$/;

/** A line that is a list's item: a hyphen or an asterisk, or a number of at most three digits with a period or a bracket, then a space and its words. */
const item = /^([ \t]*)(?:[-*]|(\d{1,3})[.)]) +(\S.*)$/;

/** How far in a line starts, a tab as four spaces. */
const indentOf = (space: string) => space.replace(/\t/g, '    ').length;

/**
 * The list that starts at a line, and how many lines it takes: the lines that follow as long as each
 * is an item, one further in than the item before it a list inside that item. Its numbers stay as
 * written, so a numbered list is one only when it has two items or more and counts on by one, which
 * leaves a line such as "16. desember" as it is.
 */
function listAt(lines: string[], from: number): { list: List; lines: number } | undefined {
  const first = item.exec(lines[from]);
  if (!first) return undefined;
  const root: List = { ordered: first[2] !== undefined, start: Number(first[2] ?? 1), items: [] };
  const open = [{ indent: indentOf(first[1]), list: root }];
  // The number each item was written with, or none for a bullet, by its list.
  const written = new Map<List, (number | undefined)[]>([[root, []]]);
  let at = from;
  for (; at < lines.length; at++) {
    const found = item.exec(lines[at]);
    if (!found) break;
    const indent = indentOf(found[1]);
    const number = found[2] === undefined ? undefined : Number(found[2]);
    while (open.length > 1 && open.at(-1)!.indent > indent) open.pop();
    const within = open.at(-1)!;
    // Another kind of list at the first one's place is a list of its own, which starts there.
    if (open.length === 1 && indent <= within.indent && (number !== undefined) !== root.ordered) break;
    const last = within.list.items.at(-1);
    if (indent > within.indent && last) {
      last.list = { ordered: number !== undefined, start: number ?? 1, items: [] };
      open.push({ indent, list: last.list });
      written.set(last.list, []);
    }
    open.at(-1)!.list.items.push({ runs: runsOf(found[3]) });
    written.get(open.at(-1)!.list)!.push(number);
  }
  const asWritten = [...written].every(([list, numbers]) => numbers.every((number, index) => number === (list.ordered ? list.start + index : undefined)));
  return asWritten && !(root.ordered && at - from < 2) ? { list: root, lines: at - from } : undefined;
}

/** A table row's cells: what's between its bars, without the spaces around each, a bar written with a backslash a bar in the cell. */
function cellsOf(line: string): string[] {
  const cells = line.trim().replace(/^\|/, '').replace(/(?<!\\)\|$/, '').split(/(?<!\\)\|/);
  return cells.map((cell) => cell.trim().replace(/\\\|/g, '|'));
}

/** The row under a table's heading: hyphens for each column, with a colon where it lines up. */
const ruled = /^:?-+:?$/;

/**
 * The table that starts at a line, and how many lines it takes: a heading row with a bar in it, a
 * row of hyphens under it for as many columns, then every line that follows with a bar in it.
 */
function tableAt(lines: string[], from: number): { table: Table; lines: number } | undefined {
  if (!lines[from].includes('|') || from + 1 >= lines.length || !lines[from + 1].includes('-')) return undefined;
  const head = cellsOf(lines[from]);
  const rule = cellsOf(lines[from + 1]);
  if (rule.length !== head.length || !rule.every((cell) => ruled.test(cell))) return undefined;
  const rows: Run[][][] = [];
  let at = from + 2;
  for (; at < lines.length && lines[at].includes('|'); at++) {
    const cells = cellsOf(lines[at]);
    rows.push(head.map((_, column) => runsOf(cells[column] ?? '')));
  }
  const align = rule.map((cell) => (cell.endsWith(':') ? (cell.startsWith(':') ? 'center' : 'right') : cell.startsWith(':') ? 'left' : null));
  return { table: { head: head.map((cell) => runsOf(cell)), align, rows }, lines: at - from };
}

/**
 * An email's text as its parts, top to bottom: every line a line of its own, an empty one too, so
 * the text reads line for line as written, but for the tables, lists and headings in it, a heading
 * being a bold line.
 */
export function blocksOf(text: string): Block[] {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const blocks: Block[] = [];
  for (let at = 0; at < lines.length; ) {
    const table = tableAt(lines, at);
    const list = table ? undefined : listAt(lines, at);
    if (table) blocks.push({ table: table.table });
    else if (list) blocks.push({ list: list.list });
    else {
      const title = heading.exec(lines[at]);
      blocks.push({ line: title ? runsOf(title[1], { bold: true }) : lines[at].trim() ? runsOf(lines[at]) : [] });
    }
    at += table?.lines ?? list?.lines ?? 1;
  }
  return blocks;
}

/** Text's lines as they are, each a line of its own, with nothing in them read as a mark. */
export const plainBlocks = (text: string): Block[] => text.replace(/\r\n?/g, '\n').split('\n').map((line) => ({ line: line.trim() ? [{ text: line }] : [] }));

const escaped = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

/** Runs as HTML, what's bold in one stretch between one pair of tags, with what's italic inside it. */
const htmlOfRuns = (runs: Run[]) =>
  runs
    .map((run, at) => `${run.bold && !runs[at - 1]?.bold ? '<b>' : ''}${run.italic ? '<i>' : ''}${escaped(run.text)}${run.italic ? '</i>' : ''}${run.bold && !runs[at + 1]?.bold ? '</b>' : ''}`)
    .join('');

const htmlOfList = (list: List): string =>
  `<${list.ordered ? `ol${list.start === 1 ? '' : ` start="${list.start}"`}` : 'ul'} style="margin-top: 0; margin-bottom: 0">` +
  list.items.map((one) => `<li>${htmlOfRuns(one.runs)}${one.list ? htmlOfList(one.list) : ''}</li>`).join('') +
  `</${list.ordered ? 'ol' : 'ul'}>`;

/** An empty line, which holds a no-break space, since Outlook drops empty paragraphs. */
export const emptyLine = '<p style="margin: 0">&nbsp;</p>';

/**
 * An email's parts as HTML, as Outlook itself writes it: each line a paragraph without a margin,
 * every character that means something in HTML escaped. A table's cells carry their own border and
 * spacing, and what `cells` gives every one of them, such as the font, which Outlook that shows mail
 * with Word doesn't pass on from what's around a table.
 */
export function htmlOfBlocks(blocks: Block[], cells: { name?: string; style?: string } = {}): string {
  const cell = (tag: 'th' | 'td', runs: Run[], align: Table['align'][number]) =>
    `<${tag}${cells.name ? ` class="${cells.name}"` : ''}${align || tag === 'th' ? ` align="${align ?? 'left'}"` : ''} valign="top" ` +
    `style="border: 1px solid #c8c8c8; padding: 4px 8px;${align || tag === 'th' ? ` text-align: ${align ?? 'left'};` : ''}${cells.style ? ` ${cells.style}` : ''}">${htmlOfRuns(runs) || '&nbsp;'}</${tag}>`;
  return blocks
    .map((block) => {
      if ('line' in block) return block.line.length ? `<p style="margin: 0">${htmlOfRuns(block.line)}</p>` : emptyLine;
      if ('list' in block) return htmlOfList(block.list);
      const { head, align, rows } = block.table;
      return (
        '<table cellspacing="0" cellpadding="0" style="border-collapse: collapse">' +
        `<tr>${head.map((runs, column) => cell('th', runs, align[column])).join('')}</tr>` +
        rows.map((row) => `<tr>${row.map((runs, column) => cell('td', runs, align[column])).join('')}</tr>`).join('') +
        '</table>'
      );
    })
    .join('');
}

/** The tags an email's text would be laid out with as HTML. */
const tags = /<\/?(?:p|br|b|strong|i|em|u|div|span|ul|ol|li|table|thead|tbody|tr|td|th|h[1-6]|a|font|html|body|head|style|img|hr|blockquote)(?:\s[^<>]*)?\/?>/i;

/**
 * Whether text is written as HTML: it has a tag that lays text out, such as <p> or <table>, which
 * whoever gets the email would read as typed. One between backticks is written about, not with.
 */
export const writtenAsHtml = (text: string) => tags.test(text.replace(/`[^`\n]*`/g, ''));
