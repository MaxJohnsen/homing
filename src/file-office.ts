// Reads a Word, Excel or PowerPoint file: a zip of XML parts, which name each other by relations.
// Only the parts needed are unpacked, each within a limit and all of them within another, and each is
// read as a stream, a piece at a time, such as a row, so a large one never stands whole in memory.
// What it holds that isn't text, such as pictures, is counted, so an assistant knows it's there.

import { posix } from 'node:path';
import { SaxesParser } from 'saxes';
import { excel } from './file-excel.ts';
import { powerpoint } from './file-powerpoint.ts';
import { FileRefused, Full, type Writing } from './file-text.ts';
import { word } from './file-word.ts';
import { ZipReader } from './zip.ts';

/** The most files such a zip may list, and the most one part, and all that are read, may unpack to. */
const filesMost = 10_000;
const partMost = 128 * 1024 * 1024;
const partsMost = 256 * 1024 * 1024;
/** How deep a part's elements may nest. */
const deepest = 256;

export function office(bytes: Buffer, writing: Writing): { kind: 'word' | 'excel' | 'powerpoint'; parts?: number } {
  const parts = new Parts(bytes);
  // The part everything starts from, and what it is from its outermost element. Of any other zip there's none.
  const main = parts.related('').find(({ type }) => type === 'officeDocument')?.path;
  const start = main && parts.has(main) ? decoded(parts.read(main).subarray(0, 64 * 1024)) : '';
  const outermost = /<(?:[\w.-]+:)?(document|workbook|presentation)[\s>]/.exec(start)?.[1];
  if (!main || !outermost) throw new FileRefused('unsupported');

  const kind = ({ document: 'word', workbook: 'excel', presentation: 'powerpoint' } as const)[outermost as 'document'];
  let count: number | undefined;
  try {
    if (kind === 'word') word(parts, main, writing);
    else if (kind === 'excel') excel(parts, main, writing, (sheets) => (count = sheets));
    else powerpoint(parts, main, writing, (slides) => (count = slides));
    const { picture, chart, diagram } = parts.unread;
    const left = [counted(picture, 'picture'), counted(chart, 'chart'), counted(diagram, 'diagram')].filter(Boolean);
    if (left.length) {
      writing.gap();
      writing.line(`[Not read: ${left.join(', ')}]`);
    }
  } catch (error) {
    if (!(error instanceof Full)) throw error;
  }
  return { kind, parts: count };
}

const counted = (count: number, name: string) => (count ? `${count} ${name}${count === 1 ? '' : 's'}` : '');

/** Another part, or a place outside, that a part names. */
export interface Relation {
  id: string;
  /** The last word of its type, such as slide or hyperlink. */
  type: string;
  /** The part it names, or for one outside the file, its address. */
  path: string;
  outside: boolean;
}

/** The parts of one file, and what was seen in them that isn't read. */
export class Parts {
  readonly unread = { picture: 0, chart: 0, diagram: 0 };
  private readonly zip: ZipReader;
  private left = partsMost;

  constructor(bytes: Buffer) {
    this.zip = ZipReader.memory(bytes, (name) => /\.(xml|rels)$/i.test(name), { files: filesMost });
  }

  has(path: string): boolean {
    return this.zip.entries.has(path);
  }

  read(path: string): Buffer {
    const part = this.zip.read(path, Math.min(partMost, this.left));
    this.left -= part.length;
    return part;
  }

  /** The elements wanted in a part, one after another, each with all it holds. None if there's no such part. */
  each(path: string | undefined, wanted: (name: string, inside: string) => boolean, use: (element: Element) => void): void {
    if (path && this.has(path)) eachElement(this.read(path), wanted, use);
  }

  /** What a part names, or with '', what the file itself does. */
  related(path: string): Relation[] {
    const found: Relation[] = [];
    const folder = posix.dirname(path);
    this.each(posix.join(folder, '_rels', `${posix.basename(path)}.rels`), (name) => name === 'Relationship', ({ has }) => {
      const outside = has.TargetMode === 'External';
      const target = has.Target ?? '';
      found.push({
        id: has.Id ?? '',
        type: has.Type?.split('/').at(-1) ?? '',
        path: outside ? target : target.startsWith('/') ? posix.normalize(target).slice(1) : posix.join(folder, target),
        outside,
      });
    });
    return found;
  }

  /** The first part of a type that a part names. */
  relatedOf(path: string, type: string): string | undefined {
    return this.related(path).find((relation) => relation.type === type && !relation.outside)?.path;
  }

  /** Counts what in an element isn't read, and says whether it was such a thing. */
  sees(element: Element): boolean {
    const kind = ({ blip: 'picture', imagedata: 'picture', chart: 'chart', relIds: 'diagram' } as const)[element.name];
    if (kind) this.unread[kind]++;
    return kind !== undefined;
  }
}

/** An element of a part, by its name without a prefix, with its attributes, the elements in it, and its text. */
export interface Element {
  name: string;
  /** Its attributes, without prefixes, except that one naming a relation starts with r:, such as r:id. */
  has: Partial<Record<string, string>>;
  in: Element[];
  text: string;
}

/** The first element of a name directly in another. */
export const inside = (element: Element | undefined, name: string) => element?.in.find((child) => child.name === name);

/** Every element of a name anywhere in another, but not in one another. */
export function within(element: Element, name: string): Element[] {
  return element.in.flatMap((child) => (child.name === name ? [child] : within(child, name)));
}

/** What a property that's on or off says: on when it's there, unless it says off. */
export const isOn = (element: Element | undefined) => element !== undefined && !['0', 'false', 'off'].includes(element.has.val ?? '');

const decoded = (part: Buffer) => new TextDecoder(encodingOf(part)).decode(part);
const encodingOf = (part: Buffer) => (part[0] === 0xff && part[1] === 0xfe ? 'utf-16le' : part[0] === 0xfe && part[1] === 0xff ? 'utf-16be' : 'utf-8');

/**
 * Streams through XML, and hands over each element wanted, by its name and the name of the one it's
 * in, once it's whole. The parser knows only XML's own few entities, so a part that defines others,
 * which can grow without end or name a file, is refused where it uses one.
 */
function eachElement(xml: Buffer, wanted: (name: string, inside: string) => boolean, use: (element: Element) => void): void {
  const parser = new SaxesParser();
  const names: string[] = [];
  /** The wanted element being read, and the ones open in it. */
  const open: Element[] = [];
  /** The prefixes of attributes that name a relation, which are r in nearly every file. */
  const relating = new Set(['r']);
  const refuse = () => {
    throw new FileRefused('broken');
  };
  parser.on('error', refuse);
  parser.on('opentag', ({ name: full, attributes }) => {
    const name = full.slice(full.indexOf(':') + 1);
    if (names.length >= deepest) refuse();
    const has: Element['has'] = {};
    for (const [key, value] of Object.entries(attributes)) {
      const colon = key.indexOf(':');
      const prefix = key.slice(0, Math.max(0, colon));
      const local = key.slice(colon + 1);
      if (prefix !== 'xmlns') has[relating.has(prefix) ? `r:${local}` : local] ??= value;
      else if (value.endsWith('/relationships')) relating.add(local);
    }
    if (open.length || wanted(name, names.at(-1) ?? '')) open.push({ name, has, in: [], text: '' });
    names.push(name);
  });
  const text = (value: string) => {
    if (open.length) open.at(-1)!.text += value;
  };
  parser.on('text', text);
  parser.on('cdata', text);
  parser.on('closetag', () => {
    names.pop();
    const element = open.pop();
    if (!element) return;
    // Some things are there twice, for newer programs and for older ones. The first is what it's meant to be.
    if (element.name === 'AlternateContent') element.in = element.in.slice(0, 1);
    if (open.length) open.at(-1)!.in.push(element);
    else use(element);
  });

  const decoder = new TextDecoder(encodingOf(xml));
  for (let at = 0; at < xml.length; at += 64 * 1024) parser.write(decoder.decode(xml.subarray(at, at + 64 * 1024), { stream: true }));
  parser.close();
}
