// Finding words in texts Homing holds in memory for a while, such as a repository's files (spec §7,
// §10), by the rule Homing's own search finds them by: longer words by how they start, so "launch"
// finds "launches", and shorter ones only whole. A word weighs as much as it's rare among the texts,
// so "what is the status of B2" finds the text about B2 first, without a list of common words in any
// language, and a word in a text's name or headings weighs once more, so the file named for a
// question comes first. A text matches by the weight of the words it has, then by how close together
// they come, and shows the words around where the weightiest come closest, cut as search cuts
// snippets (`snippetIn`), with where to read from to see them (`readFrom`).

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

/** A query's word, in lower case, and whether it matches by how a word starts. */
interface Word {
  word: string;
  prefix: boolean;
}

/** A query's words, as search takes them: its first 32 words by letters and digits, in lower case, each once, and whether it matches by how a word starts. */
function wordsOf(query: string): Word[] {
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
function placeOf(lower: string, { word, prefix }: Word, from = 0): number {
  for (let at = lower.indexOf(word, from); at >= 0; at = lower.indexOf(word, at + 1)) {
    if (letterBefore(lower, at) || (!prefix && letterAt(lower, at + word.length))) continue;
    return at;
  }
  return -1;
}

/** A text's headings, as Markdown writes them, on lines that start with one to six #. */
const headings = (text: string) => text.match(/^#{1,6}[ \t][^\n]*/gm)?.join('\n') ?? '';

/**
 * How much a word weighs, by how many of the texts have it: its inverse document frequency, as Okapi
 * BM25 takes it, so a word in every text weighs next to nothing and one in a single text the most.
 */
const weightOf = (texts: number, having: number) => Math.log(1 + (texts - having + 0.5) / (having + 0.5));

/** Some of the query's words, as a sum of 2 to the power of each one's place among them, which stays exact for 32 of them. */
type Some = number;
const has = (some: Some, n: number) => Math.floor(some / 2 ** n) % 2 === 1;

/** Where the weightiest words come closest in a text: where that starts, which words those are, what they weigh together, and how far apart the first and last are. */
interface Place {
  at: number;
  words: Some;
  weight: number;
  span: number;
}

/** How many of a text's places of each word are looked at for where it matches best. */
const placesLooked = 100;
/** How far apart the words may be to count as together, a snippet's length, and how much around them a snippet is cut from. */
const together = 280;
const around = { before: 400, after: 900 };

/**
 * The texts that have any of the query's words, at most so many, best first, and how many have any.
 * Each word weighs by how rare it is among the texts, and once more where it's in a text's name or
 * headings. A text ranks by the weight of the words it has, then by the most of the weight in its
 * words that comes within a snippet's length, then by how close together that comes, then by name.
 * Each with the words around where the weightiest come closest, and where to read from to see them,
 * as a place in the text as it is, never in a copy of it.
 */
export function bestMatches(texts: Named[], query: string, most: number): { matches: Match[]; total: number } {
  const words = wordsOf(query);
  if (!words.length) return { matches: [], total: 0 };
  // Which of the words each text has, and in its name and headings, and how many texts have each.
  const having = words.map(() => 0);
  const found: { index: number; words: Some; named: Some }[] = [];
  for (const [index, { name, text }] of texts.entries()) {
    const lower = text.toLowerCase();
    let some = 0;
    for (const [n, word] of words.entries()) {
      if (placeOf(lower, word) < 0) continue;
      some += 2 ** n;
      having[n]++;
    }
    if (!some) continue;
    const titled = `${name.toLowerCase()}\n${headings(lower)}`;
    found.push({ index, words: some, named: words.reduce((named, word, n) => (placeOf(titled, word) >= 0 ? named + 2 ** n : named), 0) });
  }
  const weights = having.map((count) => weightOf(texts.length, count));
  // Summed in the same order each time, so texts with the same words weigh exactly the same.
  const weighed = new Map<Some, number>();
  const weightOfSome = (some: Some) => weighed.get(some) ?? weighed.set(some, weights.reduce((sum, weight, n) => (has(some, n) ? sum + weight : sum), 0)).get(some)!;
  // A word in the name or a heading weighs once more: a file named for the words is strong evidence.
  const heaviest = found.map((one) => ({ ...one, weight: weightOfSome(one.words) + weightOfSome(one.named) })).sort((a, b) => b.weight - a.weight);
  // Past the last that shows, only those as heavy as it can still show, so only those are looked at closer.
  const last = heaviest[Math.min(most, heaviest.length) - 1]?.weight;
  const ranked = heaviest
    .filter((one, n) => n < most || one.weight === last)
    .map(({ index, weight }) => {
      const { text } = texts[index];
      return { index, weight, place: placeIn(text, text.toLowerCase(), words, weightOfSome) };
    });
  ranked.sort((a, b) => b.weight - a.weight || b.place.weight - a.place.weight || a.place.span - b.place.span || (texts[a.index].name < texts[b.index].name ? -1 : 1));
  return { matches: ranked.slice(0, Math.max(most, 0)).map(({ index, place }) => ({ index, ...matchIn(texts[index].text, words, place) })), total: found.length };
}

/**
 * Where the weightiest of the words come closest in a text, by its copy in lower case: of the places
 * where some of them come within a snippet's length, the one where they weigh the most, the shortest
 * of those, and the first of those. A copy whose length differs from the text, as lower case can
 * make it, isn't trusted for places: the text's own words are looked at instead.
 */
function placeIn(text: string, lower: string, words: Word[], weightOfSome: (some: Some) => number): Place {
  const places: { at: number; word: number }[] = [];
  if (lower.length === text.length) {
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
  let best: Place = { at: places[0]?.at ?? 0, words: 0, weight: 0, span: 0 };
  // The places from first to last, as few as hold the same words, each word counted as often as it's there.
  const counted = words.map(() => 0);
  let some = 0;
  for (let first = 0, last = 0; last < places.length; last++) {
    if (counted[places[last].word]++ === 0) some += 2 ** places[last].word;
    while (places[last].at - places[first].at > together || counted[places[first].word] > 1) {
      if (--counted[places[first].word] === 0) some -= 2 ** places[first].word;
      first++;
    }
    const weight = weightOfSome(some);
    const span = places[last].at - places[first].at;
    if (weight > best.weight || (weight === best.weight && span < best.span)) best = { at: places[first].at, words: some, weight, span };
  }
  return best;
}

/**
 * The words around a place in a text, cut by `snippetIn` from a little of the text around it, so a
 * long file is never cut whole, telling it by the words that come closest there, and where the match
 * is and where to read from to see it.
 */
function matchIn(text: string, words: Word[], place: Place): Omit<Match, 'index'> {
  // A little of the text around it, starting and ending between words.
  let start = Math.max(0, place.at - around.before);
  while (start > 0 && start < place.at && !/\s/.test(text[start - 1])) start++;
  let end = Math.min(text.length, place.at + around.after);
  while (end < text.length && end > place.at && !/\s/.test(text[end])) end--;
  const window = text.slice(start, end).replace(/[\x01\x02]/g, ' ');
  const marked = window.replace(/[\p{L}\p{M}\p{N}]+/gu, (found) => (matching(found, words) >= 0 ? `\x01${found}\x02` : found));
  const cut = snippetIn(marked, words.filter((_, n) => has(place.words, n)).map(({ word }) => word));
  const at = start + (cut.at ?? cut.matches[0] ?? cut.from);
  // Cut from a part of the text, it's cut there too, which the snippet says as snippetIn does.
  const before = start > 0 && !cut.text.startsWith('… ') ? '… ' : '';
  const after = /\S/.test(text.slice(end)) && !cut.text.endsWith(' …') ? ' …' : '';
  return { snippet: withoutHidden(`${before}${cut.text}${after}`), at, from: readFrom(text, at) };
}

/** Which of the words a word of a text matches, or -1. */
function matching(found: string, words: Word[]): number {
  const lower = found.normalize('NFC').toLowerCase();
  return words.findIndex(({ word, prefix }) => (prefix ? lower.startsWith(word) : lower === word));
}
