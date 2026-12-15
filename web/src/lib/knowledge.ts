import type { PublicationData } from '@/lib/proposals';

/** A page in a space's list of pages, as the person sees it. */
export interface PageSummary {
  /** Archived, which a collection still lists. */
  archived?: boolean;
  id: string;
  type: string | null;
  title: string;
  /** Its first item, for a glimpse of what it says. */
  excerpt: string | null;
  updatedAt: string;
  /** Nobody else sees any of it. */
  onlyYou: boolean;
  /** How many pages it gathers, which makes it a collection. */
  gathers: number;
  /** In a collection's list: whether it's there for everyone, or only for you. */
  gatheredShared?: boolean;
}

export type PageOrder = 'recent' | 'name' | 'match';

/** A space's pages, fifty at a time, and how many there are in all and of each type. */
export interface PagesData {
  pages: PageSummary[];
  /** How many match what was asked. */
  total: number;
  /** How many there are without searching or filtering. */
  all: number;
  types: { type: string; count: number }[];
  /** How many archived pages there are, which show on request. */
  archived?: number;
}

/**
 * Who wrote something: you, someone by name, or someone the reader no longer shares a space with.
 * Imported, they wrote it before it came in an import, and are nobody here. Null when a space's own
 * routine did.
 */
export type Author = { name: string | null; you: boolean; imported?: boolean } | null;

/** An earlier version of an item: what it said, who wrote it, through which assistant, and until when. */
export interface Version {
  text: string;
  by: Author;
  agent: string | null;
  editAgent?: string | null;
  writtenAt: string;
  until: string;
}

export interface ItemData {
  id: string;
  /** Markdown. */
  text: string;
  shared: boolean;
  by: Author;
  /** The assistant that wrote it for that person, or null when they wrote it themselves. */
  agent: string | null;
  /** The assistant that made its latest change for the person who wrote it, which stays theirs. */
  editAgent?: string | null;
  writtenAt: string;
  /** Who shared it with the space from their own private side, and when, if someone did. */
  sharedBy?: Author;
  sharedAt?: string | null;
  /** Its sources as you see them. Your own aren't shared, such as those behind something you shared. */
  sources: { id: string; reference: string | null; excerpt: string; shared?: boolean; readFrom?: string | null; passageOf?: string | null }[];
  /** The kind of place Homing read what it rests on in, such as a mailbox, if it read any itself, told to everyone who sees it. */
  readFrom?: string | null;
  /** What it replaced. When it's your private update of something shared that the others still see, shared is true. */
  replaced: { text: string; shared: boolean; until: string } | null;
  /** The others it replaced, when it replaced several items with one. */
  joined?: { text: string }[];
  /** What it said before it was last changed, oldest first, each with who wrote that version. */
  earlier: Version[];
}

/** A page as the person sees it: the shared items and their own, and no trace of anyone else's. */
export interface PageData {
  id: string;
  title: string;
  type: string | null;
  /** On the space's shared side, so everyone there sees its title. */
  shared: boolean;
  updatedAt: string;
  /** How many pages it gathers, which makes it a collection. */
  gathers: number;
  /** The collections it's in, each for everyone or only for you. */
  collections: { id: string; title: string; shared: boolean }[];
  /** The pages whose items link to it. */
  mentionedOn: { id: string; title: string }[];
  /** When it was archived and by whom, if it is. Archived by someone else before you could see the page, since then, by nobody named. */
  archived?: { at: string; by: Author; since: boolean } | null;
  /**
   * Where you last moved it from, by which assistant and when, if you did. Null for a space you can no
   * longer open, and deleted when that space has since been deleted.
   */
  moved?: { from: { id: string; name: string; personal: boolean } | null; deleted?: boolean; agent: string | null; at: string } | null;
  /** Where it is, and how many people see what's shared there now. */
  space: { id: string; name: string; personal: boolean; private: boolean; people: number; above: boolean };
  items: ItemData[];
}

/** Writing on a page. Each answers with what went wrong, or nothing when it's saved. */
export interface PageActions {
  add: (text: string, shared: boolean) => Promise<string | undefined>;
  correct: (itemId: string, text: string, shared: boolean) => Promise<string | undefined>;
  /** Puts a page in this one, or takes it out, which makes this a collection. */
  gather: (pageId: string, shared: boolean) => Promise<string | undefined>;
  ungather: (pageId: string, shared: boolean) => Promise<string | undefined>;
  /** Puts this page in a collection, or takes it out. */
  join: (collectionId: string, shared: boolean) => Promise<string | undefined>;
  leave: (collectionId: string, shared: boolean) => Promise<string | undefined>;
  /** Finds pages in the page's space by what they say, or only collections. */
  find: (query: string, collections?: boolean) => Promise<PageSummary[]>;
  /** What sharing one of your items with the space would do, or null when there's nothing of yours to share, and sharing it, exactly as shown. */
  publication: (itemId: string) => Promise<PublicationData | null>;
  publish: (itemId: string, shown: string) => Promise<string | undefined>;
  /** Archives the page, or reopens it. */
  archive?: (archived: boolean) => Promise<string | undefined>;
}

/** Starting a page. Answers with the new page, or what went wrong. */
export type NewPage = (input: { title: string; type: string; shared: boolean }) => Promise<{ id: string } | { problem: string }>;

/** The text without its Markdown, for a one-line glimpse. */
export function plain(markdown: string): string {
  return markdown
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}(#{1,6}\s+|>\s?|[-*+]\s+|\d+[.)]\s+)/gm, '')
    .replace(/(\*\*|__|\*|_|~~|`)(\S(?:.*?\S)?)\1/g, '$2')
    .replace(/\s+/g, ' ')
    .trim();
}

/** "Cara Lund", "You", or "Someone" when the reader no longer shares a space with them. */
export function nameOf(author: Author): string {
  if (!author) return 'Homing';
  if (author.imported) return `${author.name ?? 'Someone'} (imported)`;
  return author.you ? 'You' : (author.name ?? 'Someone');
}

/** Who something was for, or by, in the middle of a sentence: "you", "Cara Lund", "Cara Lund (imported)", or nobody named. */
export function nameIn(author: Author): string | null {
  if (author?.you) return 'you';
  return author?.name || author?.imported ? nameOf(author) : null;
}

/** The assistant that changed someone's own text for them: "your assistant Claude", "their assistant Claude". */
export function theirAssistant(author: Author, agent: string): string {
  return `${author?.you ? 'your' : 'their'} assistant ${agent}`;
}

/**
 * What something says, to everyone who sees it, when it rests on what Homing read itself in a kind
 * of place, such as an email in a mailbox, whoever wrote or corrected it. Null when it rests on none.
 */
export function restsOn(readFrom: string | null | undefined): string | null {
  if (readFrom == null) return null;
  const [what, whose] = readFrom === 'mailbox'
    ? ['an email', 'the email’s']
    : readFrom === 'chat' ? ['a message', 'the message’s'] : readFrom === 'repository' ? ['a file', 'the file’s'] : ['something', 'its'];
  return `Rests on ${what} Homing read: what was taken from it, not ${whose} own words.`;
}

/** The kind of your own place Homing read a source in, as people say it, such as your mailbox, your chat or your repository, or else just your account. */
export function placeOf(readFrom: string | null | undefined): string {
  return readFrom === 'mailbox' || readFrom === 'chat' || readFrom === 'calendar' || readFrom === 'repository' ? readFrom : 'account';
}

/**
 * What a source is called: a document's name, its reference, or, for an email Homing read in your
 * mailbox or a message in your chat, whose it is, for a file in your repository, its path, and for
 * what was kept from one of your documents, which one, since their references are for assistants to
 * open them again.
 */
export function sourceName(source: { reference: string | null; excerpt: string; readFrom?: string | null; name?: string | null; passageOf?: string | null }, unnamed = 'A source without a name'): string {
  if (source.name) return source.name;
  const document = passageOf(source);
  if (document) return `A passage of ${document}`;
  // Its first line is Homing's own, the file's path on one line.
  if (source.readFrom === 'repository') return /^Path: (.+)$/.exec(source.excerpt.split('\n', 1)[0])?.[1] ?? 'A file';
  if (source.readFrom === 'chat') {
    // Its first line names who wrote it, quoted, and an app says it's one, since the name it chose says nothing of who wrote it.
    // Only that line: the message's own words, further down, can say anything.
    const [, name, app] = /^From: ("(?:[^"\\]|\\.)*")(, an app)?$/.exec(source.excerpt.split('\n', 1)[0]) ?? [];
    let said = '';
    try {
      said = name ? String(JSON.parse(name)) : '';
    } catch {
      // Not a name as Homing quotes one, so none.
    }
    if (!said) return 'A message';
    return app ? `A message from the app ${said}` : `${said}’s message`;
  }
  if (source.readFrom !== 'mailbox') return source.reference ?? unnamed;
  const from = /^From: (.+?)(?: <[^>]*>)?$/m.exec(source.excerpt)?.[1];
  return from && from !== 'unknown' ? `${from}’s email` : 'An email';
}

/** For a passage, what was kept when knowledge cited one of your documents: the document's name, which its first line says. */
export function passageOf(source: { excerpt: string; passageOf?: string | null }): string | undefined {
  if (!source.passageOf) return undefined;
  return /^Document: (.+)\n\n/.exec(source.excerpt)?.[1] ?? '';
}

/** What was kept of a source, without the line a passage of a document starts with to name it. */
export function keptWords(source: { excerpt: string; passageOf?: string | null }): string {
  return passageOf(source) === undefined ? source.excerpt : source.excerpt.slice(source.excerpt.indexOf('\n\n') + 2);
}

/** The kinds of file Homing keeps as a document for now, and how large one may be. */
export const documentKinds = ['.txt', '.md', '.markdown', '.vtt', '.srt'];
export const documentBytes = 1_048_576;

/** A file's size as people say it: "840 bytes", "84 KB", "1.0 MB". */
export function sizeOf(bytes: number): string {
  if (bytes < 1000) return `${bytes.toLocaleString('en-US')} bytes`;
  if (bytes < 1000 * 1000) return `${Math.round(bytes / 1000).toLocaleString('en-US')} KB`;
  return `${(bytes / 1000 / 1000).toFixed(1)} MB`;
}

/** Whether a source Homing made from an email keeps words the email only quotes from an earlier one, which Homing says in its first lines. */
export function quotesEarlier(excerpt: string): boolean {
  return excerpt.split('\n\n', 1)[0].split('\n').includes('Quoted: as this email quotes an earlier one, which Homing didn’t read');
}

/** A source in a space's list of sources. */
export interface SourceSummary {
  id: string;
  reference: string | null;
  excerpt: string;
  createdAt: string;
  /** Only you have it. */
  onlyYou: boolean;
  /** How many pages you see it used on. */
  pages: number;
  /** The kind of place Homing read it in, such as a mailbox, when it read it itself. */
  readFrom: string | null;
  /** For a document you keep: its file's name and its size in bytes. */
  name?: string | null;
  bytes?: number | null;
  /** For a passage of one of your documents, the document. */
  passageOf?: string | null;
}

/** One of your documents, without its text. */
export interface DocumentSummary {
  id: string;
  name: string;
  bytes: number;
  createdAt: string;
  /** The assistant that added it for you, if one did. */
  agent: string | null;
  removedAt: string | null;
}

/** A space's sources, fifty at a time. */
export interface SourcesData {
  sources: SourceSummary[];
  /** How many match the search. */
  total: number;
  /** How many there are without searching. */
  all: number;
  /** How many of those are your documents, for the filter that shows only them. */
  documents?: number;
  /** Your documents you removed here, which only you put back. */
  removed?: DocumentSummary[];
}

/**
 * One of your documents, a part at a time, as the same stretches your assistant reads: the part
 * holding the place asked for, its versions, and whether it's current, replaced or removed.
 */
export interface DocumentData {
  name: string;
  bytes: number;
  /** In characters. */
  length: number;
  current: boolean;
  removedAt: string | null;
  /** The kind of your own place Homing fetched it from, such as your mailbox, when it did. */
  keptFrom: string | null;
  part: { index: number; count: number; from: number; to: number; text: string; previous: number | null; next: number | null };
  versions: (DocumentSummary & { current: boolean; here: boolean })[];
}

/** A source: what Homing kept of it, who kept it, and the pages whose items rest on it. */
export interface SourceData {
  id: string;
  reference: string | null;
  excerpt: string;
  shared: boolean;
  keptAt: string;
  by: Author;
  agent: string | null;
  /**
   * Where Homing read it, when it read it itself: a place you chose by its name, such as a repository,
   * or else the account by its address. And the kind of place that is, such as a mailbox or a chat.
   */
  readIn: string | null;
  readFrom: string | null;
  space: { id: string; name: string; personal: boolean; private: boolean };
  pages: { id: string; title: string; items: { id: string; text: string; shared: boolean }[] }[];
  /** For one of your documents: its text a part at a time, and its versions. */
  document?: DocumentData | null;
  /** For what was kept from one of your documents: which one, and where in it. */
  passage?: { id: string; name: string; at: number; removed: boolean } | null;
  passageOf?: string | null;
  /** A document's name. */
  name?: string | null;
}

/** A change to knowledge, for what changed lately. */
export interface ChangeData {
  itemId: string;
  pageId: string;
  /** The page's title. */
  title: string;
  /** Markdown. */
  text: string;
  /** Added, replacing what was true, or corrected where it stood. */
  kind: 'added' | 'updated' | 'corrected';
  /** The first thing on its page, which makes it a new page. */
  newPage: boolean;
  /** On the space's overview rather than a page. */
  overview?: boolean;
  by: Author;
  agent: string | null;
  /** The assistant that made the change for the person who wrote it, which stays theirs. */
  editAgent?: string | null;
  /** Who shared it from their own side, when that's what changed. */
  sharedBy?: Author;
  at: string;
  onlyYou: boolean;
  /** The kind of place Homing read what it rests on in, if it read any itself. */
  readFrom?: string | null;
  /** On a page that's archived. */
  pageArchived?: boolean;
  /** Where it changed, and whether that space is archived, as you see it. */
  space: { id: string | null; name: string | null; within: string | null; private?: boolean; archived?: boolean };
}

/** A space's overview: what people wrote about where it stands, and the map Homing keeps beside it. */
export interface OverviewData {
  /** The written overview as you see it: the shared one, your own, or both. */
  overview: { id: string; text: string; shared: boolean; by: Author; agent: string | null; editAgent?: string | null; writtenAt: string; replacesShared: string | null; earlier?: Version[] }[];
  /** The pages changed most recently, and how many there are in all. */
  active: PageSummary[];
  pages: number;
  collections: PageSummary[];
  decisions: PageSummary[];
  waiting: { id: string; action: 'add rule' | 'change rule' | 'remove rule' | 'add space' | 'change members' | 'publish' | 'share task' | 'archive space' | 'share space' | 'archive page' | 'reopen page' | 'add include' | 'remove include' | 'plan' | 'run tool' | 'move space'; kind: string; text: string | null; asked?: boolean; member?: 'add' | 'make admin' | 'make member' | 'remove' | null; included?: 'rules' | 'skill' | null; changes?: number | null; service?: string | null; assistant: string; request: { by: string | null; yours: boolean; sent: boolean } | null }[];
  spaces: { id: string; name: string; closed: boolean; archived?: boolean }[];
}

/** Writing a space's overview, for everyone or only you. Answers with what went wrong, or nothing. */
/** Writes the overview, or one of them in particular, such as one whose earlier version is restored. */
export type WriteOverview = (text: string, shared: boolean, item?: string) => Promise<string | undefined>;
