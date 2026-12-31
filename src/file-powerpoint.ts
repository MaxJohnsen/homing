// Reads a PowerPoint file: its slides in the order they're shown, each with its title, its text and
// tables, and the speaker's notes.

import { inside, within, type Element, type Parts } from './file-office.ts';
import { table, type Writing } from './file-text.ts';

export function powerpoint(parts: Parts, main: string, writing: Writing, count: (slides: number) => void): void {
  const order: string[] = [];
  parts.each(main, (name) => name === 'sldId', ({ has }) => order.push(has['r:id'] ?? ''));
  count(order.length);
  const slides = new Map(parts.related(main).map(({ id, path }) => [id, path]));
  for (const [index, id] of order.entries()) {
    const path = slides.get(id);
    writing.gap();
    let found = false;
    parts.each(path, (name) => name === 'sld', (slide) => {
      found = true;
      const lines = shapes(slide, parts);
      writing.line(`[Slide ${index + 1}${slide.has.show === '0' || slide.has.show === 'false' ? ', hidden' : ''}${lines.length ? '' : ', without text'}]`);
      for (const line of lines) writing.line(line);
    });
    if (!found) writing.line(`[Slide ${index + 1}, which can’t be read]`);
    parts.each(path && parts.relatedOf(path, 'notesSlide'), (name) => name === 'sp', (shape) => {
      const notes = placeholder(shape) === 'body' ? paragraphs(shape).join('\n') : '';
      if (notes) writing.line(`Notes: ${notes}`);
    });
  }
}

/** What a shape stands for in its slide's layout, such as its title. */
const placeholder = (shape: Element) => within(shape, 'ph')[0]?.has.type;

/** The text of a slide's shapes, its title first. */
function shapes(slide: Element, parts: Parts): string[] {
  const titles: string[] = [];
  const lines: string[] = [];
  const read = (element: Element) => {
    if (parts.sees(element)) return;
    if (element.name === 'tbl') {
      const rows = element.in.filter(({ name }) => name === 'tr').map((row) => row.in.filter(({ name }) => name === 'tc').map((cell) => paragraphs(cell).join('\n')));
      lines.push(...table(rows));
      return;
    }
    if (element.name === 'sp') {
      const kind = placeholder(element);
      // The same on every slide.
      if (kind === 'sldNum' || kind === 'dt' || kind === 'ftr') return;
      if (kind === 'title' || kind === 'ctrTitle') titles.push(`# ${paragraphs(element).join(' ')}`);
      else lines.push(...paragraphs(element));
    }
    element.in.forEach(read);
  };
  slide.in.forEach(read);
  return [...titles.filter((title) => title !== '# '), ...lines];
}

/** The paragraphs in a shape or a cell, each set in as far as its level. */
function paragraphs(element: Element): string[] {
  return within(element, 'p').flatMap((paragraph) => {
    const text = paragraph.in
      .map((part) => (part.name === 'br' ? '\n' : (inside(part, 't')?.text ?? '')))
      .join('')
      .trim();
    const level = Math.min(Number(inside(paragraph, 'pPr')?.has.lvl) || 0, 8);
    return text ? [level ? `${'  '.repeat(level - 1)}- ${text}` : text] : [];
  });
}
