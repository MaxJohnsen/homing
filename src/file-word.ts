// Reads a Word file as Markdown: headings, lists numbered as Word shows them, tables, links and
// footnotes. It says what the document says now: what a tracked change deleted is left out, and
// what one inserted is there. Comments come last, each with who made it.

import { inside, isOn, within, type Element, type Parts } from './file-office.ts';
import { onLine, table, type Writing } from './file-text.ts';

export function word(parts: Parts, main: string, writing: Writing): void {
  const document = new Document(parts, main);
  const edges = (type: string) => {
    const said = new Set<string>();
    for (const relation of parts.related(main).filter((relation) => relation.type === type)) {
      const lines: string[] = [];
      parts.each(relation.path, (_, holder) => holder === 'hdr' || holder === 'ftr', (block) => lines.push(...new Document(parts, relation.path).block(block)));
      const text = lines.map(onLine).filter(Boolean).join(' | ');
      // Only a page's number says nothing.
      if (/\p{L}/u.test(text)) said.add(text);
    }
    return said;
  };

  for (const header of edges('header')) writing.line(`Header: ${header}`);
  writing.gap();
  parts.each(main, (_, holder) => holder === 'body', (block) => {
    // Room around a table and a heading, so each reads as one.
    const lines = document.block(block);
    const apart = block.name === 'tbl' || lines[0]?.startsWith('#');
    if (apart) writing.gap();
    for (const line of lines) {
      if (line) writing.line(line);
      else writing.gap();
    }
    if (apart) writing.gap();
  });
  writing.gap();
  for (const footer of edges('footer')) writing.line(`Footer: ${footer}`);

  // In the order the text points to them.
  for (const [type, marks] of [['footnote', document.footnotes], ['endnote', document.endnotes]] as const) {
    const notes = textsOf(parts, main, `${type}s`, type);
    writing.gap();
    for (const [id, mark] of marks) writing.line(`[^${mark}]: ${notes.get(id)?.text ?? ''}`);
  }
  const comments = textsOf(parts, main, 'comments', 'comment');
  writing.gap();
  for (const [id, { text, author }] of comments) writing.line(`[Comment ${document.comment(id)}] ${onLine(author) || 'Someone'}: ${text}`);
}

/** The texts of a part that holds many, such as footnotes, by their numbers. */
function textsOf(parts: Parts, main: string, type: string, name: string): Map<string, { text: string; author: string }> {
  const path = parts.relatedOf(main, type);
  const texts = new Map<string, { text: string; author: string }>();
  if (!path) return texts;
  const document = new Document(parts, path);
  parts.each(path, (element) => element === name, (element) => {
    const text = element.in.flatMap((block) => document.block(block)).join('\n').trim();
    texts.set(element.has.id ?? '', { text, author: element.has.author ?? '' });
  });
  return texts;
}

interface Style {
  based?: string;
  /** Its place in the outline: 1 for a heading of the first level, 0 for text. */
  level?: number;
  list?: Element;
}

interface Level {
  format: string;
  text: string;
  start: number;
  style?: string;
  /** Every number in it is written as 1, 2 and 3, as in a contract whose articles are I and II and whose clauses are 1.1. */
  legal: boolean;
}

/** What it takes to read one part of a Word file: its styles, lists and links, and where its lists have come to. */
class Document {
  /** The notes and comments pointed to so far, by their id in the file, with the mark each got in the text. */
  readonly footnotes = new Map<string, string>();
  readonly endnotes = new Map<string, string>();
  private readonly comments = new Map<string, number>();
  private readonly parts: Parts;
  private readonly links = new Map<string, string>();
  private readonly styles = new Map<string, Style>();
  private readonly outlines = new Map<string, Level[]>();
  private readonly lists = new Map<string, { outline: string; starts: Map<number, number> }>();
  /** How far each outline has counted, by level. Lists that share one count on, unless they start over. */
  private readonly counts = new Map<string, number[]>();
  private readonly started = new Set<string>();
  /** Fields open now, such as a link, whose address comes before its text. */
  private readonly fields: { code: string; shows: boolean }[] = [];
  /** Text in boxes, read after the paragraph each is on. */
  private boxes: Element[] = [];

  constructor(parts: Parts, path: string) {
    this.parts = parts;
    for (const { id, path: target, type, outside } of parts.related(path)) if (type === 'hyperlink' && outside) this.links.set(id, target);
    parts.each(parts.relatedOf(path, 'styles'), (name) => name === 'style', (style) => {
      const properties = inside(style, 'pPr');
      const outline = inside(properties, 'outlineLvl')?.has.val;
      // Word names its own headings in English in the file, whatever language shows, and only ids are translated.
      const named = /^heading ([1-9])$/i.exec(inside(style, 'name')?.has.val ?? '')?.[1];
      const title = inside(style, 'name')?.has.val?.toLowerCase() === 'title';
      this.styles.set(style.has.styleId ?? '', {
        based: inside(style, 'basedOn')?.has.val,
        level: title ? 1 : outline !== undefined ? levelOf(outline) : named ? Number(named) : undefined,
        list: inside(properties, 'numPr'),
      });
    });
    parts.each(parts.relatedOf(path, 'numbering'), (name) => name === 'abstractNum' || name === 'num', (list) => {
      if (list.name === 'abstractNum') {
        const levels: Level[] = [];
        for (const level of list.in.filter(({ name }) => name === 'lvl')) {
          const start = Number(inside(level, 'start')?.has.val ?? 0);
          levels[place(level.has.ilvl)] = { format: inside(level, 'numFmt')?.has.val ?? 'decimal', text: inside(level, 'lvlText')?.has.val ?? '', start, style: inside(level, 'pStyle')?.has.val, legal: isOn(inside(level, 'isLgl')) };
        }
        this.outlines.set(list.has.abstractNumId ?? '', levels);
      } else {
        const starts = new Map<number, number>();
        for (const over of list.in) {
          const start = inside(over, 'startOverride')?.has.val;
          if (start !== undefined) starts.set(place(over.has.ilvl), Number(start));
        }
        this.lists.set(list.has.numId ?? '', { outline: inside(list, 'abstractNumId')?.has.val ?? '', starts });
      }
    });
  }

  /** The number a comment goes by in the text, in the order they come. */
  comment(id: string): number {
    if (!this.comments.has(id)) this.comments.set(id, this.comments.size + 1);
    return this.comments.get(id)!;
  }

  /** The lines a paragraph, a table or what holds some of them reads as. An empty paragraph is an empty line. */
  block(element: Element): string[] {
    if (gone.has(element.name)) return [];
    if (element.name === 'tbl') return this.table(element);
    if (element.name !== 'p') return element.in.flatMap((child) => this.block(child));
    const text = this.inline(element.in).trim();
    const boxes = this.boxes;
    this.boxes = [];
    const lines = [this.paragraph(element, text)];
    for (const box of boxes) lines.push(...box.in.flatMap((child) => this.block(child)));
    return lines;
  }

  private paragraph(element: Element, text: string): string {
    const properties = inside(element, 'pPr');
    const styles = this.stylesOf(inside(properties, 'pStyle')?.has.val);
    const outline = inside(properties, 'outlineLvl')?.has.val;
    const level = outline !== undefined ? levelOf(outline) : (styles.find(([, style]) => style.level !== undefined)?.[1].level ?? 0);
    const item = this.item(properties, styles);
    if (!text) return '';
    if (level) return `${'#'.repeat(Math.min(level, 6))} ${item?.mark && item.mark !== '-' ? `${item.mark} ` : ''}${onLine(text)}`;
    return item?.mark ? `${'  '.repeat(item.level)}${item.mark} ${text}` : text;
  }

  /** A style, by its id, and those it's based on, nearest first. */
  private stylesOf(id: string | undefined): [string, Style][] {
    const found: [string, Style][] = [];
    for (let next = id; next !== undefined && found.length < 20; ) {
      const style: Style | undefined = this.styles.get(next);
      if (!style) break;
      found.push([next, style]);
      next = style.based;
    }
    return found;
  }

  /** What a paragraph in a list starts with, counting it, and how deep in the list it is. */
  private item(properties: Element | undefined, styles: [string, Style][]): { mark: string; level: number } | undefined {
    const own = inside(properties, 'numPr');
    const styled = styles.find(([, style]) => inside(style.list, 'numId'));
    const number = (inside(own, 'numId') ?? inside(styled?.[1].list, 'numId'))?.has.val ?? '';
    const list = this.lists.get(number);
    const levels = list && this.outlines.get(list.outline);
    if (!list || !levels) return undefined;
    // Its level is its own, its style's, or the one that names its style.
    const said = (inside(own, 'ilvl') ?? inside(styled?.[1].list, 'ilvl'))?.has.val;
    const level = said !== undefined ? place(said) : Math.max(0, levels.findIndex((level) => level?.style !== undefined && level.style === styled?.[0]));
    const { format, text, legal } = levels[level] ?? { format: 'bullet', text: '', legal: false };

    const counts = this.counts.get(list.outline) ?? [];
    this.counts.set(list.outline, counts);
    if (!this.started.has(number)) {
      this.started.add(number);
      for (const [at, start] of list.starts) counts[at] = start - 1;
    }
    const startOf = (at: number) => levels[at]?.start ?? 1;
    counts[level] = (counts[level] ?? startOf(level) - 1) + 1;
    counts.length = level + 1;
    if (format === 'bullet') return { mark: '-', level };
    if (format === 'none') return { mark: '', level };
    const mark = text.replace(/%([1-9])/g, (_, at: string) => counted(counts[Number(at) - 1] ?? startOf(Number(at) - 1), legal ? 'decimal' : (levels[Number(at) - 1]?.format ?? 'decimal')));
    return { mark: mark.trim(), level };
  }

  private table(element: Element): string[] {
    const rows: string[][] = [];
    const read = (holder: Element) => {
      for (const child of holder.in) {
        if (gone.has(child.name)) continue;
        if (child.name !== 'tr') {
          read(child);
          continue;
        }
        if (inside(inside(child, 'trPr'), 'del')) continue;
        const cells: string[] = [];
        for (const cell of within(child, 'tc')) {
          const properties = inside(cell, 'tcPr');
          cells.push(this.block(cell).filter(Boolean).join('\n'));
          // One across several columns takes as many, so what's under each other stays so.
          const across = Math.min(Number(inside(properties, 'gridSpan')?.has.val) || 1, 64);
          for (let more = 1; more < across; more++) cells.push('');
        }
        rows.push(cells);
      }
    };
    read(element);
    return table(rows);
  }

  /** The text of what's in a paragraph. */
  private inline(elements: Element[]): string {
    let text = '';
    for (const element of elements) {
      const { name, has } = element;
      if (gone.has(name) || this.parts.sees(element)) continue;
      const field = this.fields.at(-1);
      if (name === 'fldChar') {
        if (has.fldCharType === 'begin') {
          this.fields.push({ code: '', shows: false });
          // An older form's box to tick, which has no text of its own.
          const box = inside(inside(element, 'ffData'), 'checkBox');
          if (box) text += `${isOn(inside(box, 'checked') ?? inside(box, 'default')) ? '☒' : '☐'}`;
        }
        else if (has.fldCharType === 'separate' && field) {
          field.shows = true;
          if (addressIn(field.code)) text += '[';
        } else if (has.fldCharType === 'end' && field) {
          this.fields.pop();
          const address = addressIn(field.code);
          if (address && field.shows) text += `](${address})`;
        }
      } else if (name === 'instrText') {
        if (field && !field.shows) field.code += element.text;
      } else if (name === 't') text += element.text;
      else if (name === 'tab' || name === 'ptab') text += '\t';
      else if (name === 'br' || name === 'cr') text += '\n';
      else if (name === 'noBreakHyphen') text += '-';
      else if (name === 'sym') text += symbolOf(has.font ?? '', has.char ?? '');
      else if (name === 'txbxContent') this.boxes.push(element);
      else if (name === 'footnoteReference') text += `[^${marked(this.footnotes, has.id, '')}]`;
      else if (name === 'endnoteReference') text += `[^${marked(this.endnotes, has.id, 'e')}]`;
      else if (name === 'commentReference') text += `[Comment ${this.comment(has.id ?? '')}]`;
      else if (name === 'r') {
        // Text formatted as hidden, which Word neither shows nor prints.
        if (!isOn(inside(inside(element, 'rPr'), 'vanish'))) text += this.inline(element.in);
      } else {
        const address = name === 'hyperlink' ? this.links.get(has['r:id'] ?? '') : name === 'fldSimple' ? addressIn(has.instr ?? '') : undefined;
        const said = this.inline(element.in);
        text += address && said && said !== address ? `[${said}](${address})` : said;
      }
    }
    return text;
  }
}

/** What isn't said: what a tracked change deleted or moved from here, and properties, which hold how things were too. */
const gone = new Set(['del', 'moveFrom', 'pPr', 'rPr', 'tblPr', 'tcPr', 'trPr', 'sdtPr', 'sectPr']);

/** The symbols people mark things with in Wingdings, by the character that font draws them for. */
const wingdings: Partial<Record<number, string>> = { 0x6f: '☐', 0x71: '☐', 0x72: '☐', 0xa8: '☐', 0x78: '☒', 0xfd: '☒', 0xfe: '☑', 0xfb: '✗', 0xfc: '✓', 0xe0: '→', 0xa7: '▪', 0x6c: '●' };

/** A symbol put in by its number in a font, as text, or as � for one only that font can show. */
function symbolOf(font: string, char: string): string {
  const code = parseInt(char, 16);
  if (!(code > 0x1f && code < 0xffff)) return '';
  const drawn = code >= 0xf000 && code <= 0xf0ff ? code - 0xf000 : code;
  if (/^wingdings$/i.test(font.trim())) return wingdings[drawn] ?? '�';
  return code === drawn && !(code >= 0xd800 && code <= 0xf8ff) ? String.fromCharCode(code) : code === 0xf0b7 ? '•' : '�';
}

/** An outline level as the file counts them, from 0, where 9 is text, as a heading's: 1 to 9, or 0 for text. */
const levelOf = (outline: string) => (Number(outline) < 9 ? Number(outline) + 1 : 0);

/** A list's level, from 0 to 8. */
const place = (level: string | undefined) => Math.min(Math.max(0, Math.trunc(Number(level) || 0)), 8);

/** The mark a note got when it was first pointed to. */
function marked(marks: Map<string, string>, id = '', before: string): string {
  if (!marks.has(id)) marks.set(id, `${before}${marks.size + 1}`);
  return marks.get(id)!;
}

/** The address a field links to, if it's a link out of the document. */
const addressIn = (code: string) => /^\s*HYPERLINK\s+"([^"]+)"/i.exec(code)?.[1];

/** A count as a list shows it. */
function counted(count: number, format: string): string {
  if (/Letter$/.test(format) && count > 0) {
    // After z comes aa, then bb.
    const letters = String.fromCharCode(97 + ((count - 1) % 26)).repeat(Math.min(Math.ceil(count / 26), 10));
    return format === 'upperLetter' ? letters.toUpperCase() : letters;
  }
  if (/Roman$/.test(format) && count > 0 && count < 4000) {
    let roman = '';
    let left = count;
    for (const [value, sign] of [[1000, 'm'], [900, 'cm'], [500, 'd'], [400, 'cd'], [100, 'c'], [90, 'xc'], [50, 'l'], [40, 'xl'], [10, 'x'], [9, 'ix'], [5, 'v'], [4, 'iv'], [1, 'i']] as const) {
      for (; left >= value; left -= value) roman += sign;
    }
    return format === 'upperRoman' ? roman.toUpperCase() : roman;
  }
  return format === 'decimalZero' ? String(count).padStart(2, '0') : String(count);
}
