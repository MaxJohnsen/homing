// Finding words in texts Homing holds in memory for a while, such as a repository's files (spec §7,
// §10), by the rule Homing's own search finds them by: longer words by how they start, so "launch"
// finds "launches", and shorter ones only whole. A text matches by how many of the words it has, then
// by how many are in its name and headings, and shows the words around where most of them are, cut
// as search cuts snippets (`snippetIn`), with where to read from to see them (`readFrom`).

import { readFrom } from './documents.ts';
import { withoutHidden } from './framing.ts';
import { snippetIn } from './knowledge.ts';

/** A text held in memory, by its name, such as a file's path. */
export interface Named {
  name: string;
  text: string;
}

/** Where a text matched: which it is, the words around the match, on one line, where the match is, and where to read from to see it. */
export interface Match {
  index: number;
  snippet: string;
  at: number;
  from: number;
}

/** A query's words, as search takes them: its first 32 words by letters and digits, in lower case, each once, and whether it matches by how a word starts. */
function wordsOf(query: string): { word: string; prefix: boolean }[] {
  const words = [...new Set(query.normalize('NFC').toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu)?.slice(0, 32) ?? [])];
  return words.map((word) => ({ word, prefix: word.length >= 4 }));
}

const letter = /[\p{L}\p{M}\p{N}]/u;

/** Whether the character before a place in a text is a letter or a digit, a whole one where it's two code units. */
function letterBefore(text: string, at: number): boolean {
  if (at <= 0) return false;
  const low = text.charCodeAt(at - 1);
  return letter.test(low >= 0xdc00 && low <= 0xdfff && at >= 2 ? text.slice(at - 2, at) : text[at - 1]);
}

/** Whether the character at a place in a text is a letter or a digit. */
function letterAt(text: string, at: number): boolean {
  return at < text.length && letter.test(String.fromCodePoint(text.codePointAt(at)!));
}

/** Where a word is in a text in lower case, from a place on, as a word or the start of one when it matches by its start, or -1. */
function placeOf(lower: string, { word, prefix }: { word: string; prefix: boolean }, from = 0): number {
  for (let at = lower.indexOf(word, from); at >= 0; at = lower.indexOf(word, at + 1)) {
    if (letterBefore(lower, at) || (!prefix && letterAt(lower, at + word.length))) continue;
    return at;
  }
  return -1;
}

/** A text's headings, as Markdown writes them, on lines that start with one to six #. */
const headings = (text: string) => text.match(/^#{1,6}[ \t][^\n]*/gm)?.join('\n') ?? '';

/** How many of a text's places of each word are looked at for where it matches best. */
const placesLooked = 100;
/** How far apart the words may be to count as together, about a snippet's length, and how much around them a snippet is cut from. */
const together = 280;
const around = { before: 400, after: 900 };

/**
 * The texts that have any of the query's words, at most so many, best first: by how many of the
 * words each has, then by how many of them are in its name and headings, then by name. Each with the
 * words around where most of them are together, and where to read from to see them, as a place in
 * the text as it is, never in a copy of it.
 */
export function bestMatches(texts: Named[], query: string, most: number): Match[] {
  const words = wordsOf(query);
  if (!words.length || most <= 0) return [];
  const ranked: { index: number; has: number; named: number; lower: string }[] = [];
  for (const [index, { name, text }] of texts.entries()) {
    const lower = text.toLowerCase();
    const has = words.filter((word) => placeOf(lower, word) >= 0).length;
    if (!has) continue;
    const titled = `${name.toLowerCase()}\n${headings(lower)}`;
    ranked.push({ index, has, named: words.filter((word) => placeOf(titled, word) >= 0).length, lower });
  }
  ranked.sort((a, b) => b.has - a.has || b.named - a.named || (texts[a.index].name < texts[b.index].name ? -1 : 1));
  return ranked.slice(0, most).map(({ index, lower }) => ({ index, ...matchIn(texts[index].text, lower, words) }));
}

/**
 * Where a text matches best, by its copy in lower case: the first place where most of the words are
 * together, and the words around it there, cut by `snippetIn` from a little of the text around it, so
 * a long file is never cut whole. A copy whose length differs from the text, as lower case can make
 * it, is not trusted for places: the text's own words are looked at instead.
 */
function matchIn(text: string, lower: string, words: { word: string; prefix: boolean }[]): Omit<Match, 'index'> {
  const places: { at: number; word: number }[] = [];
  const same = lower.length === text.length;
  if (same) {
    for (const [n, word] of words.entries()) {
      for (let at = placeOf(lower, word), count = 0; at >= 0 && count < placesLooked; at = placeOf(lower, word, at + 1), count++) places.push({ at, word: n });
    }
  } else {
    for (const { index, 0: found } of text.matchAll(/[\p{L}\p{M}\p{N}]+/gu)) {
      const n = matching(found, words);
      if (n >= 0) places.push({ at: index, word: n });
    }
  }
  places.sort((a, b) => a.at - b.at);
  let best = { at: places[0]?.at ?? 0, count: 0 };
  for (const [i, { at }] of places.entries()) {
    const count = new Set(places.slice(i).filter((one) => one.at < at + together).map((one) => one.word)).size;
    if (count > best.count) best = { at, count };
  }
  // A little of the text around it, starting and ending between words.
  let start = Math.max(0, best.at - around.before);
  while (start > 0 && start < best.at && !/\s/.test(text[start - 1])) start++;
  let end = Math.min(text.length, best.at + around.after);
  while (end < text.length && end > best.at && !/\s/.test(text[end])) end--;
  const window = text.slice(start, end).replace(/[\x01\x02]/g, ' ');
  const marked = window.replace(/[\p{L}\p{M}\p{N}]+/gu, (found) => (matching(found, words) >= 0 ? `\x01${found}\x02` : found));
  const cut = snippetIn(marked, words.map(({ word }) => word));
  const at = start + (cut.at ?? cut.matches[0] ?? cut.from);
  // Cut from a part of the text, it's cut there too, which the snippet says as snippetIn does.
  const before = start > 0 && !cut.text.startsWith('… ') ? '… ' : '';
  const after = /\S/.test(text.slice(end)) && !cut.text.endsWith(' …') ? ' …' : '';
  return { snippet: withoutHidden(`${before}${cut.text}${after}`), at, from: readFrom(text, at) };
}

/** Which of the words a word of a text matches, or -1. */
function matching(found: string, words: { word: string; prefix: boolean }[]): number {
  const lower = found.normalize('NFC').toLowerCase();
  return words.findIndex(({ word, prefix }) => (prefix ? lower.startsWith(word) : lower === word));
}
