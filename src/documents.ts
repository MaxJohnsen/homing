// Documents (spec §3): a whole file a person keeps as evidence, such as a meeting's transcript. It's
// a source of their own, whose excerpt is the whole file, marked by its name: searched in a section
// of its own, read a stretch at a time, and cited by the words knowledge rests on. A place in one is
// a character offset in its text as stored, so a reference to it, source:<id>#<offset>, opens there
// whatever stretch length a later Homing picks. The file never passes through an assistant: it
// comes to a link that works once (`Uploads`), or from the app, which uses the same link, or Homing
// fetches it itself, from an email's attachment in the person's connected mailbox.

import { createHash, randomBytes } from 'node:crypto';
import postgres from 'postgres';
import { personOf, type Session } from './db.ts';
import { aroundAt, checkSpace, markedFor, snippetIn, termsOf, visible, type Imported } from './knowledge.ts';
import { hides, oneLine, quoted, withoutHidden } from './framing.ts';
import { accessibleSpaces } from './spaces.ts';
import { when } from './times.ts';
import type { App } from './web.ts';

/** The most a document holds, in bytes of UTF-8, and the most a person keeps in one space. */
export const documentBytes = 1_048_576;
export const spaceBytes = 100 * 1024 * 1024;
/** The kinds of file Homing keeps as a document for now: plain text, Markdown and subtitles. */
export const documentKinds = ['.txt', '.md', '.markdown', '.vtt', '.srt'];
/** The most characters one stretch of a document holds, as `read` gives it and the app's parts. */
export const stretchLength = 10_000;
/** How far before a point reading starts at the latest, and how far before a match a search's reference points. */
const lead = 1_000;
/** How long a link to send a file to works, and how many a person may have waiting. */
export const linkMinutes = 10;
export const linksWaiting = 20;

/** A document as its owner sees it, without its text. */
export interface Document {
  id: string;
  spaceId: string;
  name: string;
  /** Its size in bytes of UTF-8, as the file was. */
  bytes: number;
  createdAt: Date;
  /** Who added it, and the assistant that did it for them, if one did. */
  writtenBy: string | null;
  agent: string | null;
  /** Where it came from, such as an email, if Homing fetched it. */
  reference: string | null;
  /**
   * The kind of the person's own place Homing fetched it from, such as their mailbox: the place its
   * reference names, never what the reference starts with. Null for any other.
   */
  keptFrom: string | null;
  /** The earlier document it's a newer version of. */
  replaces: string | null;
  removedAt: Date | null;
  /** Not removed, and no document that isn't removed replaces it. */
  current: boolean;
  imported: Imported | null;
}

/**
 * Why a document can't be added as asked: its name, or a file Homing doesn't keep, a space the person
 * can't open, a current one of theirs with that name there, what it replaces, the 100 MB they keep in
 * a space, too many links waiting, or a text the search index can't hold.
 */
export type Problem =
  | { kind: 'name' }
  | { kind: 'type' }
  | { kind: 'space' }
  | { kind: 'named'; id: string; name: string; at: Date }
  | { kind: 'missing' }
  | { kind: 'elsewhere' }
  | { kind: 'replaced'; by: string }
  | { kind: 'removed' }
  | { kind: 'full' }
  | { kind: 'links' }
  | { kind: 'words' };

export class DocumentRefused extends Error {
  readonly problem: Problem;

  constructor(problem: Problem) {
    super(problem.kind);
    this.problem = problem;
  }
}

/**
 * Why a document can't be added, in words for whoever asked: an assistant, about the user, or the
 * person themselves, in the app. Without what to do then, which the caller adds.
 */
export function problemSaid(problem: Problem, space: string, to: 'assistant' | 'person'): string {
  const assistant = to === 'assistant';
  switch (problem.kind) {
    case 'name':
      return assistant
        ? 'Give the file’s name on one line, ending in .txt, .md, .vtt or .srt, at most 200 characters, without characters that hide or turn text around.'
        : 'Homing keeps a file whose name is on one line, at most 200 characters, without characters that hide or turn text around. Rename it, then choose it again.';
    case 'type':
      return assistant
        ? 'Homing keeps plain text for now: .txt, .md, .vtt and .srt files. PDF and Word files come later: until then, save its text as .txt.'
        : 'Homing keeps plain text for now: .txt, .md, .vtt and .srt files. PDF and Word files come later: until then, save its text as .txt.';
    case 'space':
      return assistant ? 'The user can’t open that space any more.' : 'You can’t open that space any more.';
    case 'named':
      return assistant
        ? `${space} already has a document of the user’s called ${quoted(problem.name)} (source:${problem.id}, added ${when(problem.at, 'day')}). For a newer version of it, give replaces with that reference; to keep both, give this one another name.`
        : `You already have a document called ${quoted(problem.name)} in ${space}. To add a newer version, open it and choose Add a newer version. To keep both, rename this file first.`;
    case 'missing':
      return assistant ? 'There is no document with that reference that you can see.' : 'There’s no document here that you can open.';
    case 'elsewhere':
      return assistant ? 'That document is in another space: a newer version goes in the space the earlier one is in.' : 'That document is in another space.';
    case 'replaced':
      return assistant ? `That document was already replaced by source:${problem.by}: replace that one.` : 'That document has a newer version now. Add to that one instead.';
    case 'removed':
      return assistant ? 'The user removed that document. Only they put it back, in Homing.' : 'You removed that document. Put it back first.';
    case 'full':
      return assistant
        ? `The user’s documents in ${space} already come to 100 MB, the most Homing keeps in one space.`
        : `Your documents in ${space} already come to 100 MB, the most Homing keeps in one space.`;
    case 'links':
      return assistant ? `The user has ${linksWaiting} links waiting. Use one, or wait ten minutes.` : 'You have several files on their way already. Wait a few minutes and try again.';
    case 'words':
      return 'Homing can’t search that file: it has more different words than a text does, as data or code can.';
  }
}

/**
 * What adding a file the person already keeps in a space says, naming the document they have: one
 * they removed, only they put back. In words for an assistant, about the user, or for the person.
 */
export function alreadySaid(document: Document, where: string, to: 'assistant' | 'person'): string {
  const assistant = to === 'assistant';
  if (document.removedAt) {
    return assistant
      ? `The user removed this document on ${when(document.removedAt, 'day')}. Only they put it back, in Homing. Nothing was added.`
      : `You removed this file from ${where} on ${document.removedAt.toLocaleDateString('en-US', { month: 'long', day: 'numeric', timeZone: 'UTC' })}. Put it back from Removed, in its sources.`;
  }
  return assistant
    ? `Homing already has this file in ${where}, as ${quoted(document.name)} (source:${document.id}). Nothing was added.`
    : `You already have this file in ${where}, as ${quoted(document.name)}.`;
}

/**
 * A file's bytes as the text Homing keeps, exactly as they are, a byte order mark too, or why they
 * aren't one: empty, or not plain text, that is, not UTF-8, or holding a NUL. Every way a file comes
 * to Homing checks it here.
 */
export function fileText(bytes: Uint8Array): { text: string } | { refused: 'empty' | 'not text' } {
  if (bytes.length === 0) return { refused: 'empty' };
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return { refused: 'not text' };
  }
  return text.includes('\0') ? { refused: 'not text' } : { text };
}

/** Whether a file's name is one Homing keeps: on one line, of a kind it keeps, at most 200 characters, hiding nothing. */
export function nameProblem(name: string): Problem | undefined {
  if (!name || name.length > 200 || name !== name.trim() || /\p{Cc}/u.test(name) || hides(name)) return { kind: 'name' };
  if (name.lastIndexOf('.') <= 0) return { kind: 'name' };
  return keptKind(name) ? undefined : { kind: 'type' };
}

/** Whether a file's name says it's of a kind Homing keeps as a document, such as transcript.txt. */
export function keptKind(name: string): boolean {
  const dot = name.lastIndexOf('.');
  return dot > 0 && documentKinds.includes(name.slice(dot).toLowerCase());
}

const documentColumns = (s: Session, table = 'd') => {
  const t = s.tx(table);
  return s.tx`${t}.id, ${t}.space_id, ${t}.name, octet_length(${t}.excerpt) as bytes, ${t}.created_at, ${t}.written_by, ${t}.agent, ${t}.reference,
              (select p.kind from places p where p.private_to = ${t}.private_to and p.id::text = lower(substring(${t}.reference from '^[a-z][a-z0-9]*:([0-9a-fA-F-]{36}):'))) as kept_from,
              ${t}.replaces, ${t}.removed_at, document_current(${t}.id) as current, ${t}.imported`;
};

/** One of the person's documents, if they can see it: only ever their own. Without its text. */
export async function documentOf(s: Session, id: string): Promise<Document | undefined> {
  const [found] = await s.tx<Document[]>`
    select ${documentColumns(s)} from sources d where d.id = ${id}::uuid and d.name is not null and ${visible(s, 'd')}
  `;
  return found && { ...found, bytes: Number(found.bytes) };
}

/** A document's whole text, exactly as it was sent. Only this and the search of documents read it whole. */
export async function documentText(s: Session, id: string): Promise<string | undefined> {
  const [found] = await s.tx<{ excerpt: string }[]>`
    select excerpt from sources d where d.id = ${id}::uuid and d.name is not null and ${visible(s, 'd')}
  `;
  return found?.excerpt;
}

/** The current version among a document and those that replaced it since, however many on, removed or not. */
export async function currentOf(s: Session, id: string): Promise<string | undefined> {
  const [found] = await s.tx<{ id: string }[]>`
    with recursive line (id, depth) as (
      select ${id}::uuid, 0
      union all
      select n.id, line.depth + 1 from sources n join line on n.replaces = line.id
      where ${visible(s, 'n')} and line.depth < 1000
    )
    select id from line where document_current(id) order by depth desc limit 1
  `;
  return found?.id;
}

/**
 * The versions of a document, oldest first: what it replaced, back to the first, and what replaced
 * it since, the person's own, with when each was added and whether it's current or removed.
 */
export async function versionsOf(s: Session, id: string): Promise<Document[]> {
  const rows = await s.tx<Document[]>`
    with recursive back (id, depth) as (
      select ${id}::uuid, 0
      union all
      select d.replaces, back.depth + 1 from sources d join back on d.id = back.id where d.replaces is not null and back.depth < 1000
    ), ahead (id, depth) as (
      select ${id}::uuid, 0
      union all
      select n.id, ahead.depth + 1 from sources n join ahead on n.replaces = ahead.id where ahead.depth < 1000
    )
    select ${documentColumns(s)} from sources d
    where d.id in (select id from back union select id from ahead) and d.name is not null and ${visible(s, 'd')}
    order by d.created_at, d.id
  `;
  return rows.map((row) => ({ ...row, bytes: Number(row.bytes) }));
}

/** How many current documents the person keeps in a space, for `context` to say there's something to search. */
export async function documentsIn(s: Session, spaceId: string): Promise<number> {
  const [{ count }] = await s.tx<{ count: number }[]>`
    select count(*)::int from sources d
    where d.space_id = ${spaceId}::uuid and d.name is not null and ${visible(s, 'd')} and document_current(d.id)
  `;
  return count;
}

/** The documents the person removed in a space, newest first, which only they put back. */
export async function removedIn(s: Session, spaceId: string): Promise<Document[]> {
  const rows = await s.tx<Document[]>`
    select ${documentColumns(s)} from sources d
    where d.space_id = ${spaceId}::uuid and d.name is not null and d.removed_at is not null and ${visible(s, 'd')}
    order by d.removed_at desc, d.id
  `;
  return rows.map((row) => ({ ...row, bytes: Number(row.bytes) }));
}

/**
 * Why a new document, or a link to send one to, can't be made as asked, if it can't: its name, the
 * space, what it replaces, another current one of the person's with its name, or their 100 MB there.
 */
export async function newDocumentProblem(s: Session, input: { spaceId: string; name: string; replaces?: string | null; bytes?: number }): Promise<Problem | undefined> {
  const named = nameProblem(input.name);
  if (named) return named;
  const [space] = await s.tx`select id from spaces where id = ${input.spaceId}::uuid and id in (${accessibleSpaces(s)})`;
  if (!space) return { kind: 'space' };
  if (input.replaces) {
    const earlier = await documentOf(s, input.replaces);
    if (!earlier) return { kind: 'missing' };
    if (earlier.spaceId !== input.spaceId) return { kind: 'elsewhere' };
    if (earlier.removedAt) return { kind: 'removed' };
    if (!earlier.current) return { kind: 'replaced', by: (await currentOf(s, earlier.id)) ?? earlier.id };
  }
  const [taken] = await s.tx<{ id: string; name: string; createdAt: Date }[]>`
    select d.id, d.name, d.created_at from sources d
    where d.space_id = ${input.spaceId}::uuid and d.name is not null and ${visible(s, 'd')} and lower(d.name) = lower(${input.name})
      and d.id is distinct from ${input.replaces ?? null}::uuid and document_current(d.id)
    limit 1
  `;
  if (taken) return { kind: 'named', id: taken.id, name: taken.name, at: taken.createdAt };
  const [{ kept }] = await s.tx<{ kept: string }[]>`
    select coalesce(sum(octet_length(d.excerpt)), 0) as kept from sources d
    where d.space_id = ${input.spaceId}::uuid and d.name is not null and ${visible(s, 'd')}
  `;
  if (Number(kept) + (input.bytes ?? 0) > spaceBytes || Number(kept) >= spaceBytes) return { kind: 'full' };
  return undefined;
}

/**
 * Keeps a whole file as one of the person's documents in a space, on their private side, exactly as
 * it was sent: the one function every way of adding a document ends in, from a link or an email's
 * attachment. The same file there already, theirs, removed or not, adds nothing and says which
 * it is. Anything else that's wrong is refused (DocumentRefused).
 */
export async function addDocument(
  s: Session,
  input: { spaceId: string; name: string; text: string; replaces?: string | null; reference?: string | null },
): Promise<{ added: true; document: Document; length: number } | { added: false; document: Document }> {
  const me = personOf(s.principal);
  await checkSpace(s, input.spaceId);
  const bytes = Buffer.from(input.text, 'utf8');
  const sha256 = createHash('sha256').update(bytes).digest();
  const [same] = await s.tx<{ id: string }[]>`
    select d.id from sources d
    where d.space_id = ${input.spaceId}::uuid and d.private_to = ${me ?? null}::uuid and d.name is not null and d.sha256 = ${sha256}
  `;
  if (same) return { added: false, document: (await documentOf(s, same.id))! };
  const problem = await newDocumentProblem(s, { ...input, bytes: bytes.length });
  if (problem) throw new DocumentRefused(problem);
  let id: string;
  try {
    // In a savepoint, so a refusal leaves the rest of the transaction usable.
    [{ id }] = await s.tx.savepoint((sp) => sp<{ id: string }[]>`
      insert into sources (space_id, private_to, reference, excerpt, name, sha256, replaces)
      values (${input.spaceId}::uuid, ${me ?? null}::uuid, ${input.reference ?? null}, ${input.text}, ${input.name}, ${sha256}, ${input.replaces ?? null}::uuid)
      returning id
    `);
  } catch (error) {
    // PostgreSQL's search index holds at most 1 MB of distinct words and where they are.
    if (error instanceof postgres.PostgresError && error.code === '54000') throw new DocumentRefused({ kind: 'words' });
    // Their documents in the space would come to more than 100 MB, as another one came first.
    if (error instanceof postgres.PostgresError && error.code === '53400') throw new DocumentRefused({ kind: 'full' });
    // Two at once: whichever came second is told what the first did.
    if (error instanceof postgres.PostgresError && (error.code === '23505' || error.code === '42501' || error.code === '23514')) {
      const now = await newDocumentProblem(s, { ...input, bytes: bytes.length });
      if (now) throw new DocumentRefused(now);
    }
    throw error;
  }
  return { added: true, document: (await documentOf(s, id))!, length: input.text.length };
}

/**
 * Removes one of the person's documents, whichever version, or puts back one they removed, as the
 * person in the app: never an assistant, which the database refuses. Says what happened: done,
 * unchanged, none of theirs, replaced, as another version took its place since, or the name of
 * another current document of theirs there that the one it would make current has.
 */
export async function setDocumentRemoved(
  s: Session,
  id: string,
  removed: boolean,
): Promise<{ outcome: 'done' | 'unchanged' | 'none' | 'replaced' } | { outcome: 'name'; taken: string }> {
  const [found] = await s.tx<{ outcome: 'done' | 'unchanged' | 'none' | 'replaced' | 'name'; taken: string | null }[]>`
    select outcome, taken from set_document_removed(${id}::uuid, ${removed})
  `;
  return found.outcome === 'name' ? { outcome: 'name', taken: found.taken! } : { outcome: found.outcome };
}

/** A document's match in a search: where, and the words around it. */
export interface DocumentMatch {
  document: Document;
  /** Its length, in characters. */
  length: number;
  /** Where the match is, and where reading it starts, about 1,000 characters before. */
  at: number;
  from: number;
  /** The words around it, on one line. */
  snippet: string;
  /** Where reading starts for up to three other matches in it, further on or before. */
  others: number[];
}

/**
 * Looks inside the person's current documents, optionally within a space and the spaces below it,
 * ranked among themselves only, so a long file never crowds out knowledge. The best few are cut as
 * search cuts snippets, saying where in each the match is, and where else it matches. Also says how
 * many match in all.
 */
export async function searchDocuments(s: Session, query: string, options: { spaceId?: string; limit?: number } = {}): Promise<{ found: DocumentMatch[]; total: number }> {
  const terms = await termsOf(s, query);
  if (!terms) return { found: [], total: 0 };
  const rows = await s.tx<(Document & { total: number })[]>`
    select ${documentColumns(s)}, count(*) over ()::int as total from sources d
    where ${documentMatches(s, terms, options.spaceId)}
    order by ts_rank(d.search, to_tsquery('simple', ${terms}), 1) desc, d.created_at desc, d.id
    limit ${options.limit ?? 5}
  `;
  if (rows.length === 0) return { found: [], total: 0 };
  const texts = await s.tx<{ id: string; excerpt: string }[]>`
    select d.id, d.excerpt from sources d where d.id in ${s.tx(rows.map((row) => row.id))} and ${visible(s, 'd')}
  `;
  const textOf = new Map(texts.map((row) => [row.id, row.excerpt]));
  const whole = rows.map((row) => textOf.get(row.id) ?? '');
  const { marked, telling } = await markedFor(s, query, whole);
  const found = rows.map(({ total: _, ...row }, index): DocumentMatch => {
    const text = whole[index];
    const cut = snippetIn(marked[index], telling);
    const at = cut.at ?? cut.matches[0] ?? cut.from;
    const from = readFrom(text, at);
    // Other places it matches, each a stretch away from the one shown and from each other.
    const others: number[] = [];
    for (const match of cut.matches) {
      if (others.length === 3) break;
      const place = readFrom(text, match);
      if ([from, ...others].every((taken) => Math.abs(place - taken) >= stretchLength)) others.push(place);
    }
    return { document: { ...row, bytes: Number(row.bytes) }, length: text.length, at, from, snippet: withoutHidden(cut.text), others: others.sort((a, b) => a - b) };
  });
  return { found, total: rows[0].total };
}

/** How many of the person's current documents searchDocuments finds, for a search that only counts them. */
export async function countDocuments(s: Session, query: string, options: { spaceId?: string } = {}): Promise<number> {
  const terms = await termsOf(s, query);
  if (!terms) return 0;
  const [{ count }] = await s.tx<{ count: number }[]>`select count(*)::int as count from sources d where ${documentMatches(s, terms, options.spaceId)}`;
  return count;
}

/** The person's current documents, optionally within a space and the spaces below it, that match the terms. */
function documentMatches(s: Session, terms: string, spaceId?: string) {
  const within = spaceId ? s.tx`and d.space_id in (select space_subtree(${spaceId}::uuid))` : s.tx``;
  return s.tx`d.name is not null and d.search @@ to_tsquery('simple', ${terms}) and ${visible(s, 'd')} ${within} and document_current(d.id)`;
}

/** Where to read a match from: the first line that starts in the 1,000 characters before it, or else where reading 1,000 characters before it starts. */
export function readFrom(text: string, match: number): number {
  if (match <= lead) return 0;
  const before = match - lead;
  const line = text.indexOf('\n', before - 1);
  return line >= 0 && line + 1 <= match ? line + 1 : startOf(text, before);
}

/** Where the line holding a point starts. */
function lineStart(text: string, at: number): number {
  return at <= 0 ? 0 : text.lastIndexOf('\n', at - 1) + 1;
}

const graphemes = new Intl.Segmenter();

/** The nearest place at or before a point that isn't inside a character as a reader counts them. */
function boundaryAt(text: string, at: number): number {
  if (at <= 0 || at >= text.length) return Math.max(0, Math.min(at, text.length));
  let from = Math.max(0, at - 64);
  if (/[\udc00-\udfff]/.test(text[from])) from--;
  let boundary = from;
  for (const part of graphemes.segment(text.slice(from, Math.min(text.length, at + 64)))) {
    if (from + part.index > at) break;
    boundary = from + part.index;
  }
  return boundary;
}

/**
 * Where reading from a point starts: at the start of the line holding it, so reading around a match
 * starts just before it. On a line so long that's more than 1,000 characters before the point, at
 * the start of the word holding it instead, and in a word longer than 80 characters, at the point,
 * never inside a character. So a stretch's end, where the next one starts, is always where it starts.
 */
export function startOf(text: string, at: number): number {
  const point = Math.min(Math.max(0, at), text.length);
  const line = lineStart(text, point);
  if (point - line <= lead) return line;
  for (let i = point - 1; i >= Math.max(line, point - 80); i--) if (/\s/.test(text[i])) return i + 1;
  return boundaryAt(text, point);
}

/**
 * Where a stretch that starts there ends: after the last line break within 10,000 characters, or
 * else after the last space at least 1,000 in, or else at 10,000, never inside a character, so the
 * next starts there exactly and reading on never overlaps.
 */
export function stretchEnd(text: string, start: number): number {
  const most = start + stretchLength;
  if (most >= text.length) return text.length;
  const line = text.lastIndexOf('\n', most - 1);
  if (line >= start) return line + 1;
  for (let i = most - 1; i > start + lead; i--) if (/\s/.test(text[i])) return i + 1;
  return boundaryAt(text, most);
}

/** The stretch reading from a point gives: where it starts and ends. */
export function stretchAt(text: string, at: number): { from: number; to: number } {
  const from = startOf(text, at);
  return { from, to: stretchEnd(text, from) };
}

/** Where each part of a document starts, as the app shows it a part at a time: the stretches from its start. */
export function partsOf(text: string): number[] {
  const starts = [0];
  for (let end = stretchEnd(text, 0); end < text.length; end = stretchEnd(text, end)) starts.push(end);
  return starts;
}

/** Text as compared and kept from a document: as `read` shows it, on one line, in one form of Unicode. */
const flat = (value: string) => oneLine(withoutHidden(value).normalize('NFC'));

/**
 * A document's paragraphs, each on one line as `flat` keeps it, and its lines with words: where each
 * starts in the document, its paragraph, and where it starts in that paragraph's line. A blank line
 * ends a paragraph.
 */
function paragraphsOf(text: string): { paragraphs: string[]; lines: { at: number; paragraph: number; start: number }[] } {
  const paragraphs: string[] = [];
  const lines: { at: number; paragraph: number; start: number }[] = [];
  let words: string[] = [];
  let length = 0;
  let offset = 0;
  for (const line of text.split('\n')) {
    const flattened = flat(line);
    if (flattened) {
      const start = words.length ? length + 1 : 0;
      lines.push({ at: offset, paragraph: paragraphs.length, start });
      words.push(flattened);
      length = start + flattened.length;
    } else if (words.length) {
      paragraphs.push(words.join(' '));
      words = [];
    }
    offset += line.length + 1;
  }
  if (words.length) paragraphs.push(words.join(' '));
  return { paragraphs, lines };
}

/** The fewest and most characters an assistant quotes from a document for what it keeps, and how much of its opening is kept without words. */
const quoteLength = { least: 12, most: 600 };
const openingLength = 500;

/**
 * What's kept when knowledge cites a document (spec §10): the words given, looked for from the line
 * holding the point given, or else from its start, with up to 200 characters of their paragraph, or
 * the paragraphs they run across, on each side, and where the line they begin on starts, the
 * passage's place, so a citation opens at its line. Without words, its opening from the line holding
 * the point. Homing finds the words itself, as `read` shows the text, so what's kept is what the
 * document says, never what an assistant said it says.
 */
export function passageIn(text: string, point: number, words?: string): { at: number; words: string } | 'length' | 'missing' {
  const { paragraphs, lines } = paragraphsOf(text);
  // The paragraphs on one line, and where each starts in it.
  const all = paragraphs.join(' ');
  const starts: number[] = [];
  for (let index = 0, at = 0; index < paragraphs.length; at += paragraphs[index].length + 1, index++) starts.push(at);
  const inAll = (line: (typeof lines)[number]) => starts[line.paragraph] + line.start;
  const holding = lines.findLast((line) => line.at <= point) ?? lines[0];
  if (!words?.trim()) {
    if (!holding) return { at: 0, words: '' };
    const opening = all.slice(inAll(holding));
    const cut = opening.lastIndexOf(' ', openingLength);
    return { at: holding.at, words: opening.length > openingLength ? `${opening.slice(0, cut > 0 ? cut : openingLength)}…` : opening };
  }
  const wanted = flat(words);
  if (wanted.length < quoteLength.least || wanted.length > quoteLength.most) return 'length';
  // A text without a line of words, such as an empty file, holds no words.
  if (!holding) return 'missing';
  for (const from of inAll(holding) > 0 ? [inAll(holding), 0] : [0]) {
    const found = all.indexOf(wanted, from);
    if (found < 0) continue;
    const begins = lines.findLast((line) => inAll(line) <= found)!;
    const ends = lines.findLast((line) => inAll(line) < found + wanted.length)!;
    const within = paragraphs.slice(begins.paragraph, ends.paragraph + 1).join(' ');
    return { at: begins.at, words: aroundAt(within, found - starts[begins.paragraph], wanted.length) };
  }
  return 'missing';
}

/** Whether a text holds enough words for `passageIn` to find any quoted from it: never an empty file's. */
export function quotable(text: string): boolean {
  return paragraphsOf(text).paragraphs.join(' ').length >= quoteLength.least;
}

/** What a passage keeps: which document, on its first line, then the words. */
export function passageExcerpt(name: string, words: string): string {
  return `Document: ${oneLine(name)}\n\n${words}`;
}

/** The name of the document a passage is kept from, which the first line of what it keeps says. */
export function passageName(excerpt: string): string {
  return /^Document: (.+)\n\n/.exec(excerpt)?.[1] ?? '';
}

/** Where a passage is in its document, which its reference says, as Homing wrote it. */
export function passagePlace(reference: string | null): number {
  return Number(/#(\d+)$/.exec(reference ?? '')?.[1] ?? 0);
}

/**
 * A reference to a source, source:<id>, or to a place in a document, source:<id>#<offset>, as
 * Homing gives them: undefined for anything else.
 */
export function parseSourceReference(value: string): { id: string; at: number | undefined } | undefined {
  const match = /^source:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:#(\d{1,9}))?$/i.exec(value.trim());
  return match ? { id: match[1].toLowerCase(), at: match[2] === undefined ? undefined : Number(match[2]) } : undefined;
}

/** What a link to send a file to is for: the person, the space, its name, what it replaces, and the assistant that asked, if one did. */
export interface UploadLink {
  person: string;
  space: string;
  name: string;
  replaces: string | null;
  agent: string | null;
}

/**
 * Links to send a document's file to, kept in sign-in's own store, as a connect attempt is: a random
 * token, of which only its SHA-256 is kept, for 10 minutes, used up by the statement that finds it.
 */
export interface Uploads {
  /** A new link, or why there can't be one: too many of the person's are waiting. */
  issue(link: UploadLink): Promise<string | 'too many'>;
  take(token: string): Promise<UploadLink | undefined>;
}

const linkKey = (token: string) => `homing-document:${createHash('sha256').update(token).digest('base64url')}`;

export function uploads(app: Pick<App, 'authPool' | 'url'>): Uploads {
  return {
    async issue(link) {
      // Links nobody used go once they've expired.
      await app.authPool.query(`delete from verification where identifier like 'homing-document:%' and "expiresAt" < now()`);
      const { rows } = await app.authPool.query<{ waiting: number }>(
        `select count(*)::int as waiting from verification where identifier like 'homing-document:%' and (value::jsonb ->> 'person') = $1`,
        [link.person],
      );
      if (rows[0].waiting >= linksWaiting) return 'too many';
      const token = randomBytes(32).toString('base64url');
      await app.authPool.query(`insert into verification (identifier, value, "expiresAt") values ($1, $2, now() + make_interval(mins => $3))`, [
        linkKey(token),
        JSON.stringify(link),
        linkMinutes,
      ]);
      return new URL(`/api/documents/${token}`, app.url).toString();
    },
    async take(token) {
      if (!/^[\w-]{43}$/.test(token)) return undefined;
      const { rows } = await app.authPool.query<{ value: string; current: boolean }>(
        `delete from verification where identifier = $1 returning value, "expiresAt" > now() as current`,
        [linkKey(token)],
      );
      return rows[0]?.current ? (JSON.parse(rows[0].value) as UploadLink) : undefined;
    },
  };
}
