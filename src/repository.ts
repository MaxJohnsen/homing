// Repositories in general, for any connector to a code host (spec §3, §7): how Homing words a
// repository and what's in it, how a reference writes a path, a file, a folder and a commit as
// items, which files at its root are its own guidance for assistants, what Homing never reads
// there, for anyone, how it searches a repository's files by words: from the archive of one commit,
// read in memory and held there for a while, for each connection on its own, and how a list by days
// shows its commits. What's GitHub's own, such as its API, stays in github.ts, and what's the same
// for every system, such as finding places and framing, is in places.ts and mcp.ts.

import { Unanswered } from './connections.ts';
import type { Envelope, Found, Item, Party, TooMuch, Words } from './connectors.ts';
import { documentBytes, fileText } from './documents.ts';
import { quoted, withoutHidden } from './framing.ts';
import { bestMatches, type Named } from './matches.ts';
import { ZipReader, ZipRefused } from './zip.ts';

/**
 * How much text Homing searches in one repository at most, in bytes of its files; how large an
 * archive of one it reads; how much of that archive it unpacks to find the text, counting files that
 * turn out not to be text, since unpacking takes time whatever they are; and how many files it reads
 * an archive with.
 */
export const textMost = 8 * 1_048_576;
export const archiveMost = 32 * 1_048_576;
const unpackedMost = 64 * 1_048_576;
const filesMost = 200_000;

/** How Homing words a commit, beside a repository's files. A commit isn't kept as a source: a passage of a file at one is. */
const commitWords: NonNullable<Envelope['words']> = { item: 'commit', items: 'commits', anItem: 'a commit', title: 'message', author: 'author', keeps: undefined };

/**
 * How Homing words a repository and the files in it, and the commits on its default branch, which a
 * list by days gives. A source keeps a passage of a file, never one without words.
 */
export const repository: Words = {
  place: 'repository',
  places: 'repositories',
  item: 'file',
  items: 'files',
  anItem: 'a file',
  title: 'path',
  lost: 'or it was renamed, moved or deleted',
  tooMuch: {
    text: `it holds more text than Homing searches, ${textMost / 1_048_576} MB`,
    archive: `it's too large as a whole, with an archive over ${archiveMost / 1_048_576} MB, counting files Homing never reads, such as images`,
    unpacked: `it's too large as a whole, with more than ${unpackedMost / 1_048_576} MB of files to unpack, counting files that aren't text, such as images`,
    files: `it holds more files than Homing searches, ${filesMost.toLocaleString('en-US')}`,
  },
  keeps: 'its path, the commit it was read at and the sentences with the words you quote, which it needs as the excerpt',
  between: { ...commitWords, where: 'on its default branch' },
};

/**
 * The files at a repository's root that hold its own guidance for assistants, as coding assistants
 * read them, by their exact names, in the order context names them. Nothing else counts, never a path.
 */
export const guidanceFiles = ['AGENTS.md', 'CLAUDE.md'];

/** Which of a repository's own guidance files are among its text files, as a search holds them, by their ids. */
export const guidanceIn = (texts: Extract<Texts, { files: Named[] }>) => guidanceFiles.filter((name) => texts.files.some((file) => file.name === name));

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
 * does where a folder lists it. A commit's is @ and its whole id alone. Never #, which
 * percent-encoding writes as %23, so a place in a file's or a commit's text can follow it.
 */
export const ids = new RegExp(String.raw`^(?:(?:/|${part}(?:/${part})*/?)(?:@[0-9a-f]{40})?|@[0-9a-f]{40})$`);

/** The whole id of the commit an id names by itself, as @ and that id, or undefined for a file's or a folder's. */
export const commitNamed = (id: string) => /^@([0-9a-f]{40})$/.exec(id)?.[1];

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

/**
 * For an id pinned to a commit, that it's pinned to one, and the id by its path alone, which opens
 * the file or folder as it is now; for a commit's, only that it names one.
 */
export function pinned(id: string): { to: string; now?: string } | undefined {
  if (commitNamed(id)) return { to: 'commit' };
  const named = pathOf(id);
  return named?.commit ? { to: 'commit', now: pathId(named.path) } : undefined;
}

/** The first or the last line of a private key block, as PEM, OpenSSH and PGP write one. */
const privateKey = /-----(?:BEGIN|END) (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----/;

/**
 * Two lines in a row of a key's body in a change, after the character that says how each changed:
 * base64 as wide as PEM and PGP wrap it, 64 characters, or OpenSSH, 70, as in a change made inside a
 * key, which shows neither its first line nor its last.
 */
const keyLines = /^[ +-](?:[A-Za-z0-9+/=]{64}|[A-Za-z0-9+/=]{70})\n[ +-](?:[A-Za-z0-9+/=]{64}|[A-Za-z0-9+/=]{70})$/m;

/**
 * Whether Homing never reads a file, for anyone: one whose name is .env or starts with .env., in any
 * case, or, once its text is known, one holding a private key, by its first or last line, as it is
 * and as `read` would show it, without what hides text, so a hidden character can't split that line.
 * Of a change, such as a commit's, which shows only some of a file's lines, also one with lines of a
 * key's body. A floor, not a scan for secrets: a change is judged by what it shows.
 */
export function neverRead(name: string, text?: string, { change = false } = {}): boolean {
  const named = name.toLowerCase();
  if (named === '.env' || named.startsWith('.env.')) return true;
  if (text === undefined) return false;
  const lines = text.replace(/\r\n?/g, '\n');
  return [text, withoutHidden(lines)].some((one) => privateKey.test(one) || (change && keyLines.test(one)));
}

/**
 * Where a file or folder was read: its path, '' for the root, the commit, and, for one read as it is
 * now, when that commit, the newest on the default branch, was made; or, for one pinned to a commit,
 * that the host said just now that it's the newest there.
 */
export interface At {
  path: string;
  commit: string;
  newest?: { at: Date };
  current?: boolean;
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
 * is now, when that commit was made and that it's the newest, which a source never keeps; read at a
 * commit, that it may be one on another branch, or in a fork, which the host gives all the same.
 * Withheld when Homing never reads the file, by its name or its text, which goes no further. The
 * repository's own guidance for assistants says so, but only as it is now, at the newest commit on
 * the default branch: at any other, such as one in a fork, it's outside text like any other, and
 * says that.
 */
export function itemOf(at: At, contents: Contents): Item | 'withheld' {
  const envelope: Envelope = { id: `${pathId(at.path)}@${at.commit}`, title: at.path || '/', at: at.newest?.at ?? null, author: null, audience: 'unknown' };
  const fields: Item['fields'] = [['Path', { text: at.path || '/' }], ['Commit', { text: at.commit.slice(0, 10) }]];
  const now: Item['now'] = at.newest && [['Committed, the newest on the default branch', { at: at.newest.at }]];
  const said = (withheld?: string) => [at.newest || at.current ? '' : "It's read at that commit, which may be on another branch than the default, or in a fork.", withheld].filter(Boolean).join(' ');
  const item = (text: string | null, withheld?: string): Item => ({ envelope, fields, ...(now && { now }), text, related: [], moreRelated: { earlier: false, later: false }, ...(said(withheld) && { withheld: said(withheld) }) });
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
      const read = textOf(contents);
      if (read === 'withheld') return read;
      if ('unread' in read) return unread(read.unread);
      if (!guidanceFiles.includes(at.path)) return item(read.text);
      // The repository's own guidance for assistants, which `read` frames as the repository's, only as it is now.
      return at.newest || at.current ? { ...item(read.text), guidance: true } : item(read.text, "It's the file at another commit than the newest, so it's outside text like any other.");
    }
  }
}

/**
 * A file's text as Homing reads it: withheld when Homing never reads it, by its name or its text;
 * or, when its size or that it isn't text keeps Homing from reading it, why.
 */
function textOf(file: Extract<Contents, { type: 'file' }>): { text: string } | { unread: string } | 'withheld' {
  if (neverRead(file.name)) return 'withheld';
  if (file.bytes === null || file.size > documentBytes) return { unread: `It’s ${(file.size / 1_048_576).toFixed(1)} MB, and Homing reads text files up to 1 MB.` };
  const read = fileText(file.bytes);
  if ('refused' in read && read.refused === 'not text') return { unread: 'It isn’t a text file, such as an image or a PDF, so Homing doesn’t read it.' };
  const text = 'text' in read ? read.text : '';
  return neverRead(file.name, text) ? 'withheld' : { text };
}

/**
 * Whether what the code host gives at a path is one of the repository's own guidance files: at its
 * root, by its exact name, a file whose text Homing reads, as a search would, never a folder, a link
 * or a submodule, one too large or not text, or one the never-read rule keeps out.
 */
export function isGuidance(path: string, contents: Contents): boolean {
  if (!guidanceFiles.includes(path) || contents.type !== 'file') return false;
  const read = textOf(contents);
  return read !== 'withheld' && 'text' in read;
}

/**
 * A commit as a code host gives it: its whole id, its message as Homing shows it (`messageShown`),
 * the name its author gave, never their address, when it was committed, how many parents it has,
 * more than one for a merge, the files it changed, and whether the host gives more of those than
 * these.
 */
export interface Commit {
  sha: string;
  message: string;
  author: string | null;
  at: Date;
  parents: number;
  files: Changed[];
  moreFiles: boolean;
}

/**
 * A file a commit changed: its path, the one it had before, for one renamed or copied, how it
 * changed, how many of its lines changed, and the change's lines as a patch, where the host gives
 * them. A change of no lines, such as a rename alone, a change of a file's mode, an empty file or
 * one that isn't text, has none, and nor has a change too large for the host to show.
 */
export interface Changed {
  path: string;
  before?: string;
  how: 'added' | 'removed' | 'modified' | 'renamed' | 'copied' | 'changed';
  lines: number;
  patch?: string;
}

/** A line of a message's trailers, such as Co-authored-by: or Signed-off-by:, by its key. */
const trailer = /^([A-Za-z][A-Za-z0-9-]*:)(.*)$/;

/** Anything shaped like an email address, in angle brackets or not. */
const address = /\s*(?:<[^<>]*@[^<>]*>|[^\s<>()[\]]*@[^\s<>()[\]]+)/g;

/**
 * A commit's message as Homing shows it, and finds words in: as it was written, but for the trailers
 * at its end, the lines such as Co-authored-by: and Signed-off-by: that name people with their email
 * addresses, which keep only the names, so a commit never shows an address. Its first line is what
 * someone wrote, and stays as it is.
 */
export function messageShown(message: string): string {
  const lines = message.replace(/\r\n?/g, '\n').split('\n');
  let end = lines.length;
  while (end > 1 && !lines[end - 1].trim()) end--;
  for (let at = end - 1; at > 0 && trailer.test(lines[at]); at--) {
    lines[at] = lines[at].replace(trailer, (_, key: string, value: string) => `${key}${value.replace(address, '')}`.trimEnd());
  }
  return lines.join('\n');
}

/** A commit's message's first line, as a list names it. */
const firstLine = (message: string) => message.trimStart().split(/\r\n|\r|\n/)[0];

/** A file's name, the last part of its path. */
const nameIn = (path: string) => path.slice(path.lastIndexOf('/') + 1);

/**
 * Who made a commit, as Homing shows it: the name they gave, without anything in it shaped like an
 * email address, which some put there, so a commit never shows one; nobody known when nothing else
 * is left.
 */
export function authorOf(name: string | null): Party | null {
  const plain = name
    ?.replace(/<[^<>]*>|[^\s<>()[\]]*@[^\s<>()[\]]+/g, '')
    .replace(/\(\s*\)|\[\s*\]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return plain ? { name: plain, address: null } : null;
}

/** Whether a commit has every word, whatever their case, in its message or the name its author gave, as Homing shows them, never in an address. */
export function commitHas(commit: Pick<Commit, 'message' | 'author'>, words: string): boolean {
  const flat = (value: string) => withoutHidden(value).normalize('NFC').toLowerCase();
  const shown = flat(`${commit.message}\n${authorOf(commit.author)?.name ?? ''}`);
  const each = flat(words).split(/\s+/).filter(Boolean);
  return each.length > 0 && each.every((word) => shown.includes(word));
}

/** How many of the files a commit changed its line in a list names, and `read` among its fields. */
const filesNamed = 3;
const filesListed = 20;

/** Paths, a few at most, then how many more, or more than that many where the host didn't say how many, as a field's value. */
function pathsOf(paths: string[], most: number, over: boolean): Item['fields'][number][1] {
  const more = paths.length - Math.min(paths.length, most);
  return { texts: paths.slice(0, most), ...((more || over) && { more, ...(over && { over }) }) };
}

/**
 * A commit as a list by days gives it: when it was committed, who made it, its message's first line,
 * a few of the files it changed, by path, and its id, @ and its whole id.
 */
export function commitFound(commit: Commit): Found {
  const paths = commit.files.map((file) => file.path);
  return {
    id: `@${commit.sha}`,
    title: firstLine(commit.message),
    at: commit.at,
    author: authorOf(commit.author),
    audience: 'unknown',
    words: commitWords,
    ...(paths.length && { fields: [['Files', pathsOf(paths, filesNamed, commit.moreFiles)]] }),
  };
}

/** How much of what a commit changed Homing reads at most, in characters, as it reads a text file up to 1 MB. */
const changesMost = documentBytes;

/** Up to ten paths, quoted, in a sentence, and how many more. */
function pathsSaid(paths: string[]): string {
  const named = paths.slice(0, 10).map((path) => quoted(path, 200));
  const more = paths.length - named.length;
  if (more) return `${named.join(', ')} and ${more} more`;
  return named.length > 1 ? `${named.slice(0, -1).join(', ')} and ${named.at(-1)}` : named.join('');
}

/**
 * A file's change as `git show` writes it: which file it is, before and after, how it changed, as a
 * file renamed from the path the host gives it had before, then its lines, where the host gives them.
 */
function changeOf(file: Changed): string {
  const before = file.how === 'added' ? null : (file.before ?? file.path);
  const after = file.how === 'removed' ? null : file.path;
  const moved = file.before ? [`${file.how === 'copied' ? 'copy' : 'rename'} from ${file.before}`, `${file.how === 'copied' ? 'copy' : 'rename'} to ${file.path}`] : [];
  return [
    `diff --git a/${before ?? file.path} b/${after ?? file.path}`,
    ...(file.how === 'added' ? ['new file'] : file.how === 'removed' ? ['deleted file'] : moved),
    ...(file.patch ? [`--- ${before === null ? '/dev/null' : `a/${before}`}`, `+++ ${after === null ? '/dev/null' : `b/${after}`}`, file.patch.replace(/\n$/, '')] : []),
  ].join('\n');
}

/**
 * A commit as Homing reads it, by its id, @ and its whole id: who made it, when it was committed and
 * the files it changed, as fields, and as its text, its message and then each file's change, as `git
 * show` writes it, up to 1 MB, read a stretch at a time. First it says, in Homing's own words, naming
 * the code host where it's the host's doing, that the host gives a commit for the repository from
 * any branch or a fork, while a list by days keeps to the default branch; for a merge, that the host
 * shows what it changed against its first parent, and that the commits it brings in are listed on
 * their own; and what Homing leaves out: the change to a file it never reads, by its name or by what
 * the change shows, whose path it still names; that the host gave no lines of a change of some, as
 * for one too large to show; the changes past 1 MB; and files past those the host gives.
 */
export function commitItem(commit: Commit, host: string): Item {
  const withheld: string[] = [];
  const ungiven: string[] = [];
  const past: string[] = [];
  let text = commit.message.trimEnd();
  for (const file of commit.files) {
    if ([file.path, file.before].some((path) => path !== undefined && neverRead(nameIn(path), file.patch, { change: true }))) {
      withheld.push(file.path);
      continue;
    }
    if (past.length) {
      past.push(file.path);
      continue;
    }
    const change = changeOf(file);
    if (text.length + change.length + 2 > changesMost) {
      past.push(file.path);
      continue;
    }
    text += `\n\n${change}`;
    if (file.patch === undefined && file.lines > 0) ungiven.push(file.path);
  }
  const one = (paths: string[]) => paths.length === 1;
  const said = [
    `${host} gives this commit for the repository, from any branch or a fork: only a list by days keeps to the default branch.`,
    ...(commit.parents > 1 ? [`It's a merge commit, joining ${commit.parents} lines of work: ${host} shows what it changed against the first, and the commits it brings in are listed on their own, by days.`] : []),
    ...(withheld.length ? [`Homing leaves out the change to ${pathsSaid(withheld)}, ${one(withheld) ? 'a file' : 'files'} it never reads, for anyone, since ${one(withheld) ? 'it' : 'they'} may hold a secret.`] : []),
    ...(ungiven.length ? [`${host} gives no lines of the change to ${pathsSaid(ungiven)}, as for a change too large to show.`] : []),
    ...(past.length ? [`The changes to ${pathsSaid(past)} are left out: with them, what it changed would come to more than Homing reads of a commit, ${changesMost / 1_048_576} MB.`] : []),
    ...(commit.moreFiles ? [`${host} gives only the first ${commit.files.length.toLocaleString('en-US')} files a commit changed, and this one changed more, which this leaves out.`] : []),
  ];
  return {
    envelope: { id: `@${commit.sha}`, title: firstLine(commit.message), at: commit.at, author: authorOf(commit.author), audience: 'unknown', words: commitWords },
    fields: [
      ['Commit', { text: commit.sha.slice(0, 10) }],
      ['Author', { party: authorOf(commit.author) }],
      ['Committed', { at: commit.at }],
      ...(commit.files.length ? [['Files', pathsOf(commit.files.map((file) => file.path), filesListed, commit.moreFiles)] as Item['fields'][number]] : []),
    ],
    text,
    related: [],
    moreRelated: { earlier: false, later: false },
    withheld: said.join(' '),
  };
}

/** A moment to the whole second before it. */
const second = (at: Date) => new Date(Math.floor(at.getTime() / 1000) * 1000);

/**
 * What a list by days shows of items listed newest first, each with its moment, such as commits: of
 * those from the whole second the listing got back to, reached, at most so many, ending at a whole
 * second, so none of a second is shown in one answer and the rest in the next. Through is the second
 * it got back to, where the list goes on before, which is reached when it shows them all. When the
 * newest second alone holds more than most, the first of it, partly, through that second.
 */
export function shownBetween<T extends { at: Date }>(listed: T[], { reached, most }: { reached: Date; most: number }): { shown: T[]; through: Date; partly?: boolean } {
  const kept = listed.filter((one) => one.at >= reached);
  if (kept.length <= most) return { shown: kept, through: reached };
  const cut = new Date(second(kept[most].at).getTime() + 1000);
  const shown = kept.filter((one) => one.at >= cut);
  return shown.length ? { shown, through: cut } : { shown: kept.slice(0, most), through: second(kept[0].at), partly: true };
}

/**
 * A repository's text files at a commit, as Homing holds them to search them by words: each by its
 * path, with its text exactly as `read` gives it at that commit; how many bytes they come to, and what
 * they cost in memory as JavaScript holds them, a byte a character, or two in a text with one outside
 * Latin-1; and whether a place in one is a place `read` opens, which it isn't where the repository's
 * export settings change a file's text in its archive. Or what it holds too much of to search.
 */
export type Texts = { files: Named[]; bytes: number; memory: number; offsets: boolean } | { tooMuch: TooMuch };

/** What in a .gitattributes makes an archive give a file other text than `read` does: other line endings, another encoding, or words filled in. */
const changesText = /\b(?:eol=|working-tree-encoding|export-subst|ident\b)/;

/** How long reading an archive holds up other requests at most before they get a turn, in milliseconds. */
const turnTime = 10;

/** What a text costs in memory as JavaScript holds it: a byte a character, or two in one with a character outside Latin-1. */
const costOf = (text: string) => (/[^\0-\xff]/.test(text) ? 2 : 1) * text.length;

/**
 * A repository's text files, from an archive of one commit as a zip, as a code host makes one: every
 * file in one folder named for the commit, a symbolic link with its mode, and another repository inside
 * it, a submodule, as an empty folder. It's read in memory, never on disk, by what `read` takes of a
 * file: the same never-read rule, by name and by text, up to 1 MB, as `fileText` takes it, and only a
 * path a reference can name; never a link or a submodule. Unpacking takes time whatever a file turns
 * out to be, so what that leaves is added up from the archive's list first, and more than 64 MB of it
 * is too large before anything is unpacked; so are more than 8 MB of text and more than 200,000 files.
 * An archive that isn't one is refused as damaged (`ZipRefused`).
 */
export async function textsIn(zip: Uint8Array | Uint8Array[], signal?: AbortSignal): Promise<Texts> {
  let reader: ZipReader;
  try {
    reader = ZipReader.memory(zip, (name) => !name.endsWith('/'), { files: filesMost });
  } catch (error) {
    if (error instanceof ZipRefused && error.reason === 'too many files') return { tooMuch: 'files' };
    throw error;
  }
  // Other requests get a turn every few milliseconds, and reading stops once the signal does.
  let turned = performance.now();
  const turn = async () => {
    await new Promise((resolve) => setImmediate(resolve));
    if (signal?.aborted) throw new Unanswered();
    turned = performance.now();
  };
  const wanted: { name: string; path: string; file: string; size: number }[] = [];
  let unpacking = 0;
  let top: string | undefined;
  for (const [name, entry] of reader.entries) {
    if (performance.now() - turned > turnTime) await turn();
    top ??= name.slice(0, name.indexOf('/') + 1);
    if (!top || !name.startsWith(top)) throw new ZipRefused('damaged');
    const path = name.slice(top.length);
    const file = path.slice(path.lastIndexOf('/') + 1);
    // A symbolic link, which Homing doesn't follow, holds where it points, which isn't the file's text.
    if ((entry.mode & 0o170000) === 0o120000 || neverRead(file) || entry.size > documentBytes || !ids.test(pathId(path))) continue;
    unpacking += entry.size;
    wanted.push({ name, path, file, size: entry.size });
  }
  if (unpacking > unpackedMost) return { tooMuch: 'unpacked' };
  const files: Named[] = [];
  let bytes = 0;
  let memory = 0;
  let offsets = true;
  for (const { name, path, file, size } of wanted) {
    if (performance.now() - turned > turnTime) await turn();
    // Never unpacked past what its entry says, so a list that lies can't make it more than was added up.
    const read = fileText(reader.read(name, size));
    if (!('text' in read) || neverRead(file, read.text)) continue;
    bytes += size;
    if (bytes > textMost) return { tooMuch: 'text' };
    if (file === '.gitattributes' && changesText.test(read.text)) offsets = false;
    memory += costOf(read.text);
    files.push({ name: path, text: read.text });
  }
  return { files, bytes, memory, offsets };
}

/**
 * The files that match words best, at most so many, as a search finds them, and how many more match:
 * each by its path pinned to the commit, so `read` opens what was searched, with the words around the
 * match and where to read from to see it, unless the archive's text isn't the file's, when it opens
 * from its start.
 */
export function filesMatching(texts: Extract<Texts, { files: Named[] }>, commit: string, words: string, most: number): { found: Found[]; more: number } {
  const { matches, total } = bestMatches(texts.files, words, most);
  const found = matches.map(({ index, snippet, from }): Found => {
    const path = texts.files[index].name;
    return { id: `${pathId(path)}@${commit}`, title: path, at: null, author: null, audience: 'unknown', snippet, ...(texts.offsets && { from }) };
  });
  return { found, more: total - found.length };
}

/**
 * How much of all repositories' text Homing holds at most, as it costs in memory; how long after its
 * last use; how long loading one may take; and how many loads run at once in all.
 */
const heldMost = 48 * 1_048_576;
const heldFor = 10 * 60_000;
export const loadTime = 30_000;
const loadsAtOnce = 4;

/**
 * What Homing holds of a repository for one connection: the newest commit it loaded, the code host's
 * ETag for it, its text or what it holds too much of, when it was last used, and in what order its
 * load began.
 */
export interface Held {
  commit: string;
  etag: string | null;
  texts: Texts;
  used: number;
  order: number;
}

/** What a held repository costs in memory: its text, or nothing for one too large, which holds none. */
const costOfHeld = (held: Held) => ('tooMuch' in held.texts ? 0 : held.texts.memory);

/** Whether what's held went unused for ten minutes. One too large holds no text, so it stays until the repository changes. */
const expired = (held: Held) => !('tooMuch' in held.texts) && held.used + heldFor <= Date.now();

/** A load under way: for which key, in what order it began, what it gives, and whether that's no longer to be kept. */
interface Load {
  key: string;
  order: number;
  held: Promise<Held>;
  stale: boolean;
}

/**
 * The repositories Homing holds in memory to search, never anywhere else, each by a key a connector
 * makes from the connection and the repository, so nobody reads from another's: the newest commit
 * only, for ten minutes after its last use, at most 48 MB in all as their text costs in memory, the
 * least recently used going first. That one is too large is kept until it changes, since it holds
 * no text. One load runs for a key and commit at a time, shared by whoever asks meanwhile, and four
 * at most in all, each within 30 seconds however long they wait, so the next search finds it. What a
 * load gives is kept only if nothing begun after it was kept first, and the key wasn't forgotten.
 */
export class Memory {
  private readonly held = new Map<string, Held>();
  private readonly loads = new Map<string, Load>();
  private readonly waiting: (() => void)[] = [];
  private memory = 0;
  private begun = 0;
  private running = 0;
  private sweeping?: ReturnType<typeof setTimeout>;

  /** What's held for a key, as its last use, unless it went unused for ten minutes. */
  get(key: string): Held | undefined {
    const held = this.held.get(key);
    if (!held) return undefined;
    if (expired(held)) {
      this.drop(key);
      return undefined;
    }
    // Used last, so it goes last.
    this.held.delete(key);
    this.held.set(key, held);
    held.used = Date.now();
    return held;
  }

  /** Forgets what's held for a key, and what a load under way for it gives, such as once the code host no longer lets the person read the repository. */
  forget(key: string): void {
    this.drop(key);
    for (const load of this.loads.values()) if (load.key === key) load.stale = true;
  }

  /** What's held in all, as it costs in memory, and of how many repositories. */
  get size(): { memory: number; repositories: number } {
    return { memory: this.memory, repositories: this.held.size };
  }

  /**
   * A key's repository at a commit: what's held, when it's that commit, or else a load, with the
   * commit's ETag, joining the one under way, which reads it and holds it in place of what was held.
   */
  load(key: string, commit: string, etag: string | null, read: (signal: AbortSignal) => Promise<Texts>): Promise<Held> {
    // Such as one a load kept while this search asked for the newest commit.
    const held = this.get(key);
    if (held?.commit === commit) {
      held.etag = etag ?? held.etag;
      return Promise.resolve(held);
    }
    const id = `${key} ${commit}`;
    const under = this.loads.get(id);
    if (under) return under.held;
    const signal = AbortSignal.timeout(loadTime);
    const load = { key, order: ++this.begun, stale: false } as Load;
    load.held = this.turn(signal)
      .then(async (free) => {
        try {
          return await read(signal);
        } finally {
          free();
        }
      })
      .then((texts) => this.keep(key, { commit, etag, texts, used: Date.now(), order: load.order }, load.stale))
      .finally(() => this.loads.delete(id));
    // However it ends, even after everyone stopped waiting.
    load.held.catch(() => {});
    this.loads.set(id, load);
    return load.held;
  }

  /** Waits, within a load's time, for one of the four loads that run at once, and gives what frees it for the next. */
  private turn(signal: AbortSignal): Promise<() => void> {
    const free = () => {
      this.running--;
      this.waiting.shift()?.();
    };
    if (this.running < loadsAtOnce) {
      this.running++;
      return Promise.resolve(free);
    }
    return new Promise((resolve, reject) => {
      const go = () => {
        signal.removeEventListener('abort', stop);
        this.running++;
        resolve(free);
      };
      const stop = () => {
        this.waiting.splice(this.waiting.indexOf(go), 1);
        reject(new Unanswered());
      };
      this.waiting.push(go);
      signal.addEventListener('abort', stop, { once: true });
    });
  }

  /** Holds what a load gave in place of what was held, unless it's stale or a load begun after it was kept first; gives it either way. */
  private keep(key: string, held: Held, stale: boolean): Held {
    const now = this.held.get(key);
    if (stale || (now && now.order > held.order)) return held;
    this.drop(key);
    this.held.set(key, held);
    this.memory += costOfHeld(held);
    // Those unused for ten minutes go, and then the least recently used, until everything fits.
    for (const [other, one] of this.held) {
      if (other !== key && (expired(one) || (this.memory > heldMost && costOfHeld(one) > 0))) this.drop(other);
    }
    this.sweep();
    return held;
  }

  private drop(key: string): void {
    const held = this.held.get(key);
    if (!held) return;
    this.memory -= costOfHeld(held);
    this.held.delete(key);
  }

  /** Forgets what went unused for ten minutes, a minute at a time while anything is held, without keeping Homing running. */
  private sweep(): void {
    if (this.sweeping || !this.held.size) return;
    this.sweeping = setTimeout(() => {
      this.sweeping = undefined;
      for (const [key, held] of this.held) if (expired(held)) this.drop(key);
      this.sweep();
    }, 60_000);
    this.sweeping.unref();
  }
}
