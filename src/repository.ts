// Repositories in general, for any connector to a code host (spec §3, §7): how Homing words a
// repository and what's in it, how a reference writes a path, a file and a folder as items, what
// Homing never reads there, for anyone, and how it searches a repository's files by words: from the
// archive of one commit, read in memory and held there for a while, for each connection on its own.
// What's GitHub's own, such as its API, stays in github.ts, and what's the same for every system,
// such as finding places and framing, is in places.ts and mcp.ts.

import type { Envelope, Found, Item, Words } from './connectors.ts';
import { documentBytes, fileText } from './documents.ts';
import { withoutHidden } from './framing.ts';
import { bestMatches, type Named } from './matches.ts';
import { ZipReader, ZipRefused } from './zip.ts';

/** How much text Homing searches in one repository at most, in bytes of its files, and how large an archive of one it reads. */
export const textMost = 8 * 1_048_576;
export const archiveMost = 32 * 1_048_576;

/** How Homing words a repository and the files in it. A source keeps a passage of a file, never one without words. */
export const repository: Words = {
  place: 'repository',
  places: 'repositories',
  item: 'file',
  items: 'files',
  anItem: 'a file',
  title: 'path',
  lost: 'or it was renamed, moved or deleted',
  tooMuch: `it holds more text than Homing searches, ${textMost / 1_048_576} MB`,
  keeps: 'its path, the commit it was read at and the sentences with the words you quote, which it needs as the excerpt',
};

/** How Homing words a folder in a repository, beside its files. A folder isn't kept as a source. */
const folder: NonNullable<Envelope['words']> = { item: 'folder', items: 'folders', anItem: 'a folder', title: 'path', keeps: undefined };

/**
 * A part of a path as a reference writes it: what survives being repeated as it is, and every other
 * byte percent-encoded, never . or .. on its own.
 */
const part = String.raw`(?!\.\.?(?:[/@]|$))(?:[A-Za-z0-9._~-]|%[0-9A-Fa-f]{2})+`;

/**
 * What the id of a file or folder in a repository is made of: its path, or / for the root, and @
 * and the whole id of the commit it's pinned to, if it is. A path may end in one /, as a folder's
 * does where a folder lists it. Never #, which percent-encoding writes as %23, so a place in a
 * file's text can follow it.
 */
export const ids = new RegExp(String.raw`^(?:/|${part}(?:/${part})*/?)(?:@[0-9a-f]{40})?$`);

/** A path as a reference writes it: A to Z, a to z, 0 to 9, ., _, ~, - and / as they are, and every other byte of its UTF-8 as % and two hex digits. The root is /. */
export function pathId(path: string): string {
  if (path === '') return '/';
  let id = '';
  for (const byte of new TextEncoder().encode(path)) {
    const character = String.fromCharCode(byte);
    id += /[A-Za-z0-9._~/-]/.test(character) ? character : `%${byte.toString(16).toUpperCase().padStart(2, '0')}`;
  }
  return id;
}

/**
 * The path an id names, '' for the root, and the commit it's pinned to, if it is, or undefined when
 * it isn't written as pathId writes it, such as a / percent-encoded, whatever case its hex digits
 * are. A / it ends in, as a folder's does where a folder lists it, names the same path without it.
 */
export function pathOf(id: string): { path: string; commit?: string } | undefined {
  const [, whole, commit] = /^([^@]+)(?:@([0-9a-f]{40}))?$/.exec(id) ?? [];
  if (!whole || !ids.test(id)) return undefined;
  if (whole === '/') return { path: '', ...(commit && { commit }) };
  const written = whole.replace(/\/$/, '');
  let path: string;
  try {
    const bytes = Uint8Array.from(written.match(/%[0-9A-Fa-f]{2}|[^%]/g) ?? [], (piece) => (piece.length === 3 ? parseInt(piece.slice(1), 16) : piece.charCodeAt(0)));
    path = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return undefined;
  }
  if (pathId(path) !== written.replace(/%[0-9a-f]{2}/gi, (byte) => byte.toUpperCase())) return undefined;
  return { path, ...(commit && { commit }) };
}

/** For an id pinned to a commit, that it's pinned to one, and the id by its path alone, which opens the file or folder as it is now. */
export function pinned(id: string): { to: string; now: string } | undefined {
  const named = pathOf(id);
  return named?.commit ? { to: 'commit', now: pathId(named.path) } : undefined;
}

/** A private key block, as PEM, OpenSSH and PGP write one. */
const privateKey = /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----/;

/**
 * Whether Homing never reads a file, for anyone: one whose name is .env or starts with .env., in any
 * case, or, once its text is known, one holding a private key, as it is and as `read` would show it,
 * without what hides text, so a hidden character can't split a key's first line. A floor, not a
 * scan for secrets.
 */
export function neverRead(name: string, text?: string): boolean {
  const named = name.toLowerCase();
  if (named === '.env' || named.startsWith('.env.')) return true;
  return text !== undefined && (privateKey.test(text) || privateKey.test(withoutHidden(text.replace(/\r\n?/g, '\n'))));
}

/** Where a file or folder was read: its path, '' for the root, the commit, and, for one read as it is now, when that commit, the newest on the default branch, was made. */
export interface At {
  path: string;
  commit: string;
  newest?: { at: Date };
}

/**
 * What a code host gives for a path at a commit: a file with its bytes, or without them when it's
 * larger than the host gives; a folder with the paths in it, saying which are folders, and, when
 * there are as many as the host lists of a folder at most, how many that is, since there may be
 * more; or a link or another repository inside this one, which Homing doesn't follow.
 */
export type Contents =
  | { type: 'file'; name: string; size: number; bytes: Uint8Array | null }
  | { type: 'folder'; entries: { path: string; folder: boolean }[]; most?: number }
  | { type: 'link' | 'submodule' };

/**
 * A file or folder as Homing reads it, by its path pinned to the commit it was read at, so reading on
 * never mixes two versions, an id the connector's rule takes, since the path is one a reference named
 * and the commit one checked where the host's answer came in: a file's text, or why Homing doesn't read it, such as its size, and a
 * folder as the list of what's in it, each by its path as a reference writes it, a folder's ending
 * in /. Its fields are its path and the commit, all a source keeps beside the words, and read as it
 * is now, when that commit was made and that it's the newest, which a source never keeps. Withheld
 * when Homing never reads the file, by its name or its text, which goes no further.
 */
export function itemOf(at: At, contents: Contents): Item | 'withheld' {
  const envelope: Envelope = { id: `${pathId(at.path)}@${at.commit}`, title: at.path || '/', at: at.newest?.at ?? null, author: null, audience: 'unknown' };
  const fields: Item['fields'] = [['Path', { text: at.path || '/' }], ['Commit', { text: at.commit.slice(0, 10) }]];
  const now: Item['now'] = at.newest && [['Committed, the newest on the default branch', { at: at.newest.at }]];
  const item = (text: string | null, withheld?: string): Item => ({ envelope, fields, ...(now && { now }), text, related: [], moreRelated: { earlier: false, later: false }, ...(withheld && { withheld }) });
  // A file whose text Homing doesn't read, saying why, of which a source keeps nothing.
  const unread = (why: string): Item => ({ ...item(null), unread: why });
  switch (contents.type) {
    case 'folder':
      // Only a path a reference can name, so every line opens what it lists.
      return {
        ...item(
          contents.entries.filter((entry) => ids.test(pathId(entry.path))).map((entry) => `${pathId(entry.path)}${entry.folder ? '/' : ''}\n`).join(''),
          contents.most ? `The list may be cut short: Homing is given at most ${contents.most.toLocaleString('en-US')} entries of a folder, so there may be more in it.` : undefined,
        ),
        envelope: { ...envelope, words: folder },
      };
    case 'link':
      return unread('It’s a symbolic link, which Homing doesn’t follow.');
    case 'submodule':
      return unread('It’s another repository inside this one, a submodule, which Homing doesn’t follow.');
    case 'file': {
      if (neverRead(contents.name)) return 'withheld';
      if (contents.bytes === null || contents.size > documentBytes) return unread(`It’s ${(contents.size / 1_048_576).toFixed(1)} MB, and Homing reads text files up to 1 MB.`);
      const read = fileText(contents.bytes);
      if ('refused' in read && read.refused === 'not text') return unread('It isn’t a text file, such as an image or a PDF, so Homing doesn’t read it.');
      const text = 'text' in read ? read.text : '';
      return neverRead(contents.name, text) ? 'withheld' : item(text);
    }
  }
}

/**
 * A repository's text files at a commit, as Homing holds them to search them by words: each by its
 * path, with its text exactly as `read` gives it at that commit, so a place in one is a place `read`
 * opens, and how many bytes they come to; or that they come to more than Homing searches.
 */
export type Texts = { files: Named[]; bytes: number } | 'too large';

/** How many files Homing reads an archive with at most, which its 32 MB keeps fewer anyway. */
const filesMost = 200_000;

/**
 * A repository's text files, from an archive of one commit as a zip, as a code host makes one: every
 * file in one folder named for the commit, a symbolic link with its mode, and another repository inside
 * it, a submodule, as an empty folder. It's read in memory, never on disk, by what `read` takes of a
 * file: the same never-read rule, by name and by text, up to 1 MB, as `fileText` takes it, and only a
 * path a reference can name; never a link or a submodule. More than 8 MB of text all told is too large.
 * An archive that isn't one is refused as damaged (`ZipRefused`).
 */
export function textsIn(zip: Buffer): Texts {
  const reader = ZipReader.memory(zip, (name) => !name.endsWith('/'), { files: filesMost });
  const files: Named[] = [];
  let bytes = 0;
  let top: string | undefined;
  for (const [name, entry] of reader.entries) {
    top ??= name.slice(0, name.indexOf('/') + 1);
    if (!top || !name.startsWith(top)) throw new ZipRefused('damaged');
    const path = name.slice(top.length);
    const file = path.slice(path.lastIndexOf('/') + 1);
    // A symbolic link, which Homing doesn't follow, holds where it points, which isn't the file's text.
    if ((entry.mode & 0o170000) === 0o120000) continue;
    if (neverRead(file) || entry.size > documentBytes || !ids.test(pathId(path))) continue;
    const read = fileText(reader.read(name, documentBytes));
    if (!('text' in read) || neverRead(file, read.text)) continue;
    bytes += entry.size;
    if (bytes > textMost) return 'too large';
    files.push({ name: path, text: read.text });
  }
  return { files, bytes };
}

/**
 * The files that match words best, at most so many, as a search finds them: each by its path pinned to
 * the commit, so `read` opens what was searched, with the words around the match and where to read
 * from to see it.
 */
export function filesMatching(texts: Exclude<Texts, 'too large'>, commit: string, words: string, most: number): Found[] {
  return bestMatches(texts.files, words, most).map(({ index, snippet, from }) => {
    const path = texts.files[index].name;
    return { id: `${pathId(path)}@${commit}`, title: path, at: null, author: null, audience: 'unknown', snippet, from };
  });
}

/** How much of all repositories' text Homing holds at most, how long after its last use, and how long loading one may take. */
const heldMost = 48 * 1_048_576;
const heldFor = 10 * 60_000;
export const loadTime = 30_000;

/** What Homing holds of a repository for one connection: the newest commit it loaded, the code host's ETag for it, its text, and when it was last used. */
export interface Held {
  commit: string;
  etag: string | null;
  texts: Texts;
  used: number;
}

const sizeOf = (held: Held) => (held.texts === 'too large' ? 0 : held.texts.bytes);

/**
 * The repositories Homing holds in memory to search, never anywhere else, each by a key a connector
 * makes from the connection and the repository, so nobody reads from another's: the newest commit
 * only, for ten minutes after its last use, at most 48 MB in all, the least recently used going first.
 * One load runs for a key and commit at a time, shared by whoever asks meanwhile, and finishes within
 * 30 seconds however long they wait, so the next search finds it.
 */
export class Memory {
  private readonly held = new Map<string, Held>();
  private readonly loads = new Map<string, Promise<Held>>();
  private bytes = 0;
  private sweeping?: ReturnType<typeof setTimeout>;

  /** What's held for a key, as its last use, unless ten minutes went by since the one before. */
  get(key: string): Held | undefined {
    const held = this.held.get(key);
    if (!held) return undefined;
    if (held.used + heldFor <= Date.now()) {
      this.forget(key);
      return undefined;
    }
    // Used last, so it goes last.
    this.held.delete(key);
    this.held.set(key, held);
    held.used = Date.now();
    return held;
  }

  forget(key: string): void {
    const held = this.held.get(key);
    if (!held) return;
    this.bytes -= sizeOf(held);
    this.held.delete(key);
  }

  /** How much text is held in all, in bytes, and of how many repositories. */
  get size(): { bytes: number; repositories: number } {
    return { bytes: this.bytes, repositories: this.held.size };
  }

  /** Loads a key's repository at a commit, with its ETag, or joins the load under way, which reads it within 30 seconds and holds it in place of what was held. */
  load(key: string, commit: string, etag: string | null, read: (signal: AbortSignal) => Promise<Texts>): Promise<Held> {
    const id = `${key} ${commit}`;
    const under = this.loads.get(id);
    if (under) return under;
    const started = read(AbortSignal.timeout(loadTime))
      .then((texts) => this.keep(key, { commit, etag, texts, used: Date.now() }))
      .finally(() => this.loads.delete(id));
    // However it ends, even after everyone stopped waiting.
    started.catch(() => {});
    this.loads.set(id, started);
    return started;
  }

  private keep(key: string, held: Held): Held {
    this.forget(key);
    this.held.set(key, held);
    this.bytes += sizeOf(held);
    // Those past ten minutes go, and then the least recently used, until everything fits.
    for (const [other, one] of this.held) {
      if (other !== key && (one.used + heldFor <= Date.now() || this.bytes > heldMost)) this.forget(other);
    }
    this.sweep();
    return held;
  }

  /** Forgets what's past ten minutes, a minute at a time while anything is held, without keeping Homing running. */
  private sweep(): void {
    if (this.sweeping || !this.held.size) return;
    this.sweeping = setTimeout(() => {
      this.sweeping = undefined;
      for (const [key, held] of this.held) if (held.used + heldFor <= Date.now()) this.forget(key);
      this.sweep();
    }, 60_000);
    this.sweeping.unref();
  }
}
