// Repositories in general, for any connector to a code host (spec §3, §7): how Homing words a
// repository and what's in it, how a reference writes a path, a file and a folder as items, and
// what Homing never reads there, for anyone. What's GitHub's own, such as its API, stays in
// github.ts, and what's the same for every system, such as finding places and framing, is in
// places.ts and mcp.ts.

import type { Envelope, Item, Words } from './connectors.ts';
import { documentBytes, fileText } from './documents.ts';
import { withoutHidden } from './framing.ts';

/** How Homing words a repository and the files in it. A source keeps a passage of a file, never one without words. */
export const repository: Words = {
  place: 'repository',
  places: 'repositories',
  item: 'file',
  items: 'files',
  anItem: 'a file',
  title: 'path',
  lost: 'or it was renamed, moved or deleted',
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
