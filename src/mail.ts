// Email in general, for any connector with a mailbox (spec §7, §10): how
// Homing words a mailbox, what it reads of an email as an item, who could
// see it, what a source keeps of one, and how an email that waits to be sent
// reads to its owner and their assistant. What's one system's own, such as
// Graph or the Gmail API, stays in its connector, microsoft.ts or google.ts,
// and what's the same for every system, such as finding places and framing,
// is in places.ts and mcp.ts.

import type { Audience, Envelope, Found, Item, NeverRead, Party, SendAsked, SendWords, Standing, Unsent, Words } from './connectors.ts';
import { inList, peopleLine, quoted, setApart } from './framing.ts';
import { around } from './knowledge.ts';
import { blocksOf, emptyLine, htmlOfBlocks, plainBlocks, type Block } from './mail-format.ts';
import { oneLine, SourceRefused } from './places.ts';
import { longDay, stamped } from './times.ts';

/** How Homing words a mailbox and the emails in it. */
export const mailbox: Words = {
  place: 'mailbox',
  places: 'mailboxes',
  item: 'email',
  items: 'emails',
  anItem: 'an email',
  title: 'subject',
  author: 'sender',
  related: 'thread',
  keeps: 'the sender, date, subject and the sentences with the words you quote from what its sender wrote',
};

/** An email, as its mailbox gives it: who it's from and to, its text, and its attachments by name. */
export interface Email {
  id: string;
  subject: string | null;
  from: Party | null;
  to: Party[];
  cc: Party[];
  /** When the mailbox received it, or sent it. */
  at: Date | null;
  /** Its text, never its HTML. */
  body: string;
  /** The part of its text that's its own, without what it quotes from earlier emails, where the mailbox tells them apart. */
  unique: string | null;
  /** Its first words, as the mailbox gives them. */
  preview: string;
  attachments: string[];
  /** Sent by the mailbox's owner, as the mailbox keeps what they sent, or their draft, not sent, where the mailbox tells. */
  own?: 'sent' | 'draft';
}

/** An email as a list of them shows it, such as a search or its thread. */
export type EmailSummary = Pick<Email, 'id' | 'subject' | 'from' | 'at' | 'preview' | 'own'> & { conversation?: string | null };

/** How many of an email's recipients its audience keeps. */
const audienceKept = 100;

/** An email a search found. Who it went to isn't known until it's read. */
export function emailFound(email: EmailSummary): Found {
  return { ...envelopeOf(email), preview: email.preview };
}

function envelopeOf(email: EmailSummary, audience: Audience = 'unknown'): Envelope {
  return { id: email.id, title: email.subject, at: email.at, author: email.from, audience, conversation: email.conversation ?? null, ...(email.own && { own: email.own }) };
}

/** Where an email is: the names of its folder and of every folder it's in, and which of them the system makes itself, by its own names for them. */
export interface Where {
  names: string[];
  standard: string[];
}

/** Whether a never-read list names any folder, so where an email is decides too. */
export const namesFolders = (never: NeverRead) => never.some((entry) => !('sender' in entry));

/**
 * Whether an email is never read: it's in a folder on the never-read list, or in one within such a
 * folder, by the system's own name for one it makes, or else by name whatever its case, or it's
 * from or to a sender on the list, by address, or by domain, which covers its subdomains. Where it
 * is is null when Homing couldn't tell, which counts as on the list once the list names any folder.
 * Only where it is and who it's from and to decide, never what it says. A sender it only quotes
 * can't be recognized.
 */
export function withheld(email: { parties: Party[]; where: Where | null }, never: NeverRead): boolean {
  if (namesFolders(never)) {
    if (email.where === null) return true;
    const { names, standard } = email.where;
    const listed = new Set(names.map((name) => name.toLowerCase()));
    if (never.some((entry) => ('standard' in entry ? standard.includes(entry.standard) : 'folder' in entry && listed.has(entry.folder.toLowerCase())))) return true;
  }
  return neverReadSender(email.parties, never);
}

/** Whether any of these people is a sender on the never-read list, by address, or by domain, which covers its subdomains. */
export function neverReadSender(parties: Party[], never: NeverRead): boolean {
  return parties.some(({ address }) => {
    const at = address?.trim().toLowerCase();
    if (!at) return false;
    const domain = at.slice(at.lastIndexOf('@') + 1);
    return never.some((entry) => 'sender' in entry && (entry.sender.includes('@') ? at === entry.sender : domain === entry.sender || domain.endsWith(`.${entry.sender}`)));
  });
}

/**
 * An email as Homing reads it: its sender, recipients, date, subject and attachments' names, its
 * text, its thread around it, and where its conversation stands, where the mailbox told. Who could
 * see it are its To and Cc, unless it names nobody there, as an email sent only as Bcc doesn't.
 */
export function emailItem(email: Email, thread: EmailSummary[], moreInThread: Item['moreRelated'], standing?: Standing): Item {
  const recipients = [...email.to, ...email.cc];
  const audience: Audience = recipients.length ? { people: recipients.slice(0, audienceKept), more: Math.max(0, recipients.length - audienceKept) } : 'unknown';
  const fields: Item['fields'] = [['From', { party: email.from }]];
  if (email.to.length) fields.push(['To', { parties: email.to }]);
  if (email.cc.length) fields.push(['Cc', { parties: email.cc }]);
  fields.push(['Date', { at: email.at }], ['Subject', { text: email.subject ?? '' }]);
  if (email.attachments.length) fields.push(['Attachments, by name only', { texts: email.attachments }]);
  return {
    envelope: envelopeOf(email, audience),
    fields,
    text: email.body,
    related: thread.map((summary) => envelopeOf(summary)),
    moreRelated: moreInThread,
    ...(standing && { standing }),
    files: email.attachments,
    excerpt: (words) => emailExcerpt(email, words),
  };
}

/** The fewest and most characters an assistant may quote from an email for a source. */
const quoteLength = { least: 12, most: 600 };
/** What a source keeps of an email when no words are given: its opening. */
const openingLength = 500;

/**
 * What a source keeps of an email Homing read: its sender, date, subject and the words given with
 * what's around them in their paragraph, so a "not" before them comes along, or else the sender's
 * opening. The words are looked for in what its sender wrote, never in its subject. Words it only
 * quotes from an earlier email are kept marked as quoted: Homing read this email, not the earlier
 * one. So what's kept is what Homing read, never what an assistant said it says.
 */
export function emailExcerpt(email: Email, words?: string): string {
  // What its sender wrote: the mailbox's own part unique to this email, or, where it doesn't give
  // one, the text up to what it quotes, as Outlook and Gmail mark that in English and Norwegian.
  const own = splitQuoted(email.unique ?? email.body).own;
  let kept: string;
  let quoted = false;
  if (words?.trim()) {
    const wanted = flat(words);
    if (wanted.length < quoteLength.least || wanted.length > quoteLength.most) {
      throw new SourceRefused(`Nothing was saved: quote ${quoteLength.least} to ${quoteLength.most} characters of the email as its excerpt, the words the knowledge rests on.`);
    }
    const found = around(own, wanted) ?? around(quotedPart(email.body, own), wanted);
    if (!found) {
      throw new SourceRefused('Nothing was saved: those words aren’t in the email’s text as Homing reads it. Quote them exactly as `read` shows them, or leave out the excerpt to keep its opening.');
    }
    quoted = !around(own, wanted);
    kept = found;
  } else {
    // Only the sender's own words. The mailbox's preview is used only for an email without any text.
    const opening = own.join(' ');
    const cut = opening.lastIndexOf(' ', openingLength);
    kept = opening.length > openingLength ? `${opening.slice(0, cut > 0 ? cut : openingLength)}…` : opening || (flat(email.body) ? '' : flat(email.preview));
  }
  return [
    `From: ${addressLine(email.from)}`,
    `Date: ${email.at ? stamped(email.at) : 'unknown'}`,
    `Subject: ${oneLine(email.subject ?? '')}`,
    ...(quoted ? [quotedLine] : []),
    '',
    kept || '(no text)',
  ].join('\n');
}

/** What a source says above the words when the email only quotes them from an earlier one. */
const quotedLine = 'Quoted: as this email quotes an earlier one, which Homing didn’t read';

/**
 * Whether a source Homing made from an email keeps words it only quotes from an earlier one. Its
 * first lines, before the blank line, are Homing's own, each on one line.
 */
export const quotesEarlier = (excerpt: string) => excerpt.split('\n\n', 1)[0].split('\n').includes(quotedLine);

/**
 * An email's text as paragraphs, one line each: a single line break is only where a line was
 * wrapped, and a blank line ends a paragraph. Markers of quoting, ">", are left out.
 */
function paragraphs(text: string): string[] {
  const found: string[] = [];
  let current: string[] = [];
  for (const line of text.replace(/\r\n?/g, '\n').split('\n').map((line) => flat(line.replace(/^\s*(>\s?)+/, '')))) {
    if (line) current.push(line);
    else if (current.length) found.push(current.join(' ')), (current = []);
  }
  if (current.length) found.push(current.join(' '));
  return found;
}

/**
 * What an email's text holds besides what its sender wrote, which comes first: the rest of its
 * paragraphs, from where the sender's own words end. All of them when the sender's words don't come
 * first, as in an answer written between quoted lines.
 */
function quotedPart(body: string, own: string[]): string[] {
  const all = paragraphs(body);
  let left = own.join(' ');
  for (const [at, paragraph] of all.entries()) {
    if (!left) return all.slice(at);
    if (paragraph.startsWith(left)) return [paragraph.slice(left.length).trim(), ...all.slice(at + 1)].filter(Boolean);
    if (!left.startsWith(paragraph)) return all;
    left = left.slice(paragraph.length).trim();
  }
  return [];
}

/**
 * An email's text split into what its sender wrote and what it quotes from earlier emails: lines
 * starting with ">", and everything from a line that starts a quoted email, as Outlook and Gmail
 * write it in English and Norwegian. Both as paragraphs.
 */
export function splitQuoted(body: string): { own: string[]; earlier: string[] } {
  const lines = body.replace(/\r\n?/g, '\n').split('\n');
  const plainLines = lines.map(flat);
  const header = (at: number) =>
    /^(From|Fra|Von|Från):\s/i.test(plainLines[at]) && plainLines.slice(at + 1, at + 5).some((line) => /^(Sent|Sendt|Date|Dato|Gesendet|Skickat):\s/i.test(line));
  const starts = (at: number) =>
    /^-{2,}\s*(Original Message|Opprinnelig melding)\s*-{2,}$/i.test(plainLines[at]) ||
    /^_{8,}$/.test(plainLines[at]) ||
    /^On\s.*\bwrote:$/i.test(plainLines[at]) ||
    (/^On\s/i.test(plainLines[at]) && /\bwrote:$/i.test(plainLines[at + 1] ?? '')) ||
    /\d.*\bskrev\b.*:$/i.test(plainLines[at]) ||
    header(at);
  const first = plainLines.findIndex((_, at) => starts(at));
  const before = first < 0 ? lines : lines.slice(0, first);
  const quotes = (line: string) => /^\s*>/.test(line);
  return {
    // A quoted line among the sender's own ends a paragraph, as a blank line would.
    own: paragraphs(before.map((line) => (quotes(line) ? '' : line)).join('\n')),
    earlier: paragraphs([...before.map((line) => (quotes(line) ? line : '')), '', ...(first < 0 ? [] : lines.slice(first))].join('\n')),
  };
}

/** "Gunnar Lie <gunnar@minus1.no>", or whichever of the two the email gives. */
function addressLine(address: Party | null): string {
  if (!address) return 'unknown';
  const name = address.name && oneLine(address.name);
  const at = address.address && oneLine(address.address);
  return name && at && name !== at ? `${name} <${at}>` : (name || at || 'unknown');
}

/** Text as compared and kept: in one form of Unicode, without characters that hide or turn text around, with single spaces. */
const flat = (value: string) => oneLine(value.normalize('NFC'));

/**
 * HTML as plain text, for an email a mailbox gives as HTML: its words and line breaks, without tags,
 * scripts, styles or anything to fetch.
 */
export function textOf(html: string): string {
  const entities: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
  return html
    .replace(/<(script|style|head|title)\b[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h[1-6]|blockquote|table)\s*>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name: string) => {
      if (name[0] !== '#') return entities[name.toLowerCase()] ?? whole;
      const code = name[1].toLowerCase() === 'x' ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    })
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * An email an assistant writes in the person's mailbox (spec §6): a new one, a reply to its sender
 * or to everyone on it, or a forward, always as a draft first, by the email it answers or forwards,
 * from the mailbox's own address. Its text is plain text, which goes as it is, HTML and all, with
 * the mailbox's signature below it, if it gets one.
 */
export type Compose = { from: string; signature: Signature | null } & (
  | { kind: 'new'; to: string[]; cc: string[]; bcc: string[]; subject: string; text: string }
  | { kind: 'reply' | 'reply all'; email: string; to: string[]; cc: string[]; bcc: string[]; text: string }
  | { kind: 'forward'; email: string; to: string[]; cc: string[]; bcc: string[]; text: string }
);

/** A draft Homing wrote in the mailbox, as the mailbox gives it back, never its text. */
export interface Draft {
  id: string;
  /** A fingerprint of what its recipients would get, which sending it checks the draft against, so a change made since is never sent. */
  shown: string;
  to: Party[];
  cc: Party[];
  bcc: Party[];
  subject: string | null;
  /** What it takes along: its files, and the images shown in its text. */
  attachments: Attachment[];
  /** Where it opens in the mailbox's own app, if it says. */
  link: string | null;
  /**
   * What on it has characters that hide or turn text around, which are left out of what Homing
   * shows of it, such as an address or a file's name, so the person couldn't see it as it goes.
   */
  hidden: string[];
  /** The mailbox's own app, by its name, where the person finds the draft, such as Gmail. None for Outlook's. */
  app?: string;
  /**
   * The system's own ids for the draft besides its email's, where it has more, such as Gmail's for
   * the draft itself, which stays while its email's changes on every edit: what checking, sending
   * and deleting it go by. Only its connector reads them.
   */
  ids?: Record<string, string>;
}

/**
 * An attachment an email takes along: a file, by its name if it has one, or an image shown in the
 * email's text, which goes without a name, since Outlook renames those as it pleases.
 */
export interface Attachment {
  name: string | null;
  inline: boolean;
}

/**
 * What an email takes along, as Homing says it: each file by its name, as `name` sets it, or without
 * one, what it is, then how many images are in its text: "Budget.xlsx", "2 images in the text".
 */
export function takesAlong(attachments: Attachment[], name: (name: string) => string): string[] {
  const files = attachments.filter((one) => !one.inline).map((one) => (one.name ? name(one.name) : 'a file without a name'));
  const images = attachments.filter((one) => one.inline).length;
  return images ? [...files, images === 1 ? 'an image in the text' : `${images} images in the text`] : files;
}

/** The email a reply or forward quotes below its text: who it's from, when it came and its subject. */
export type Quoting = { from: Party | null; at: Date | null; subject: string | null };

/**
 * What writing an email gave: the draft, and the email it quotes. Or, with nothing written, what on
 * the email it would forward has characters that hide or turn text around, such as an attachment's name.
 */
export type Composed = { draft: Draft; quoting: Quoting | null } | { hidden: string[] };

/**
 * An email waiting to be sent, as a send proposal holds it: what it is, the draft and its
 * fingerprint when it was shown, the account it goes from and whether that's a personal one, its
 * recipients and subject, the text the assistant wrote, the email it quotes, the attachments it
 * takes along, and where the draft opens.
 */
export interface OutgoingMail {
  kind: Compose['kind'];
  draft: string;
  /** None for an email proposed before Homing kept it, which can't be checked, so can't be sent. */
  shown?: string;
  from: string;
  /** A personal account, such as an Outlook.com one, which belongs to no organization: everyone but itself is outside. */
  personal: boolean;
  to: Party[];
  cc: Party[];
  bcc: Party[];
  subject: string | null;
  text: string;
  /** How its text is laid out in its draft, which the card and the page show. None for an email written before Homing laid text out, which shows as its text, line for line. */
  blocks?: Block[];
  quoting: { from: Party | null; at: string | null; subject: string | null } | null;
  attachments: Attachment[];
  link: string | null;
  /** The mailbox's own app, where the person finds the draft and what became of it, as its draft says (`Draft.app`). None for Outlook's, as every email proposed before Homing kept it is. */
  app?: string;
  /** The system's own ids for the draft besides its email's, as its draft gives them (`Draft.ids`). */
  ids?: Record<string, string>;
}

/** An email that waits to be sent, as what waits for the user names it. */
export const emailSorts = { email: 'an email' };

/**
 * What becomes of a draft Homing doesn't send, in its mail app's own words, where they differ by
 * more than its name: Outlook keeps one Homing discards in Deleted Items, where its owner gets it
 * back, and a draft gone from Drafts there was deleted or moved, since one sent is found as sent.
 * Gmail keeps no deleted draft, so Homing deletes one for good, and a draft gone from Drafts there was
 * sent or deleted, which Homing can't tell when Gmail shows no email sent as Homing wrote it.
 */
function draftEnds(app: string) {
  if (app === 'Gmail') {
    return {
      gone: 'Its draft is gone from Gmail: you sent or deleted it there, and Homing can’t tell which, so it won’t send it.',
      discarded: 'Nothing was sent, and Homing deleted its draft in Gmail, where a deleted draft can’t be got back; its text is still here in Homing.',
      unsentGone: "Homing sent nothing, and its draft is gone from Gmail: the user sent or deleted it there, and Homing can't tell which.",
      goneOver: "the draft is gone from Gmail: the user sent or deleted it there, and Homing can't tell which, so it ended, and Homing sent nothing. Don't write it again unless the user asks.",
      sentPlace: 'their Sent mail in Gmail',
      slow: (seconds: number) => `Homing couldn't delete its draft in Gmail within ${seconds} seconds, so it's still in their Drafts for now.`,
      problem: (problem: string) => `Homing couldn't delete its draft in Gmail now: ${problem}`,
    };
  }
  return {
    gone: `Its draft was deleted or moved in ${app}, so there’s nothing to send.`,
    discarded: 'Nothing was sent, and Homing moved its draft to Deleted Items, where the user can get it back.',
    unsentGone: `Nothing was sent, and its draft was deleted or moved in ${app}.`,
    goneOver: `the draft was deleted or moved in ${app}, so it ended, and Homing sent nothing. Don't write it again unless the user asks.`,
    sentPlace: `their Sent Items in ${app}`,
    slow: (seconds: number) => `Homing couldn't move its draft to Deleted Items within ${seconds} seconds, so it's still in their Drafts for now.`,
    problem: (problem: string) => `Homing couldn't move its draft to Deleted Items now: ${problem}`,
  };
}

/**
 * How Homing words an email that waits to be sent (spec §6), in its mail app's own words for where
 * its draft is: the one it holds, or Outlook's for one proposed before it held one. The card and the
 * page show what it is, the account it goes from and whether it's a personal one, every recipient by
 * address, marked when they're outside the account's organization, or for a personal account, anyone
 * but itself, its subject and text, what it quotes and takes along, where its draft opens, its app,
 * and once it ended without going, what became of its draft.
 */
export function emailWords(mail: OutgoingMail): SendWords {
  const app = mail.app ?? 'Outlook';
  const ends = draftEnds(app);
  return {
    card: (draft) => emailCard(mail, draft),
    // Proposed before Homing kept its draft's fingerprint, there's nothing to check the draft against.
    unchecked: mail.shown ? undefined : `Homing can’t check this draft any more. Ask your assistant to write it again, or send it from ${app}.`,
    missing: `Homing couldn’t find its draft in ${app} just now. If you sent or deleted it there, this ends by itself.`,
    taken: {
      sent: `It was sent from ${app}, not by Homing, so Homing won’t send it again.`,
      kept: `It was changed in ${app}, so the draft is yours now, and Homing won’t send it.`,
      gone: ends.gone,
    },
    said: (recipientsAtMost = Infinity) => {
      const what = { new: 'an email', reply: 'a reply', 'reply all': 'a reply to all', forward: 'a forward' }[mail.kind];
      return `Send ${what} from ${oneLine(mail.from)} to ${peopleLine([...mail.to, ...mail.cc, ...mail.bcc], recipientsAtMost) || 'nobody'}, subject ${quoted(mail.subject ?? '')}`;
    },
    waiting: 'Nothing has been sent; the draft is in their Drafts.',
    // Discarded, left as it was changed, sent from its app all the same, so it's never written again, gone from Drafts there, or still in Drafts as far as Homing knows.
    unsent: (draft) => {
      switch (draft) {
        case 'discarded':
          return ends.discarded;
        case 'kept':
          return `Nothing was sent. Homing left its draft as it is, since it was changed in ${app}.`;
        case 'sent':
          return `It was sent from ${app} already, though not by Homing: don't write it again.`;
        case 'gone':
          return ends.unsentGone;
        default:
          return 'Nothing was sent, and the draft is still in their Drafts.';
      }
    },
    // Said as Homing found it, so it's never written again behind the user's back.
    takenOver: {
      sent: `it was sent from ${app}, not by Homing, so it ended. Don't write it again.`,
      kept: `it was taken over in ${app}: the user changed the draft there, so it's theirs now, and Homing won't send it. Don't write it again unless they ask.`,
      gone: ends.goneOver,
    },
    went: (named) => `it was sent.${named('sent email')}`,
    refused: "The draft is still in their Drafts. Tell the user; don't write it again unless they ask.",
    lookIn: ends.sentPlace,
    undiscarded: { slow: ends.slow, problem: ends.problem },
  };
}

/** An email that waits to be sent as its card and page show it, with what became of its draft, and its app when it isn't Outlook. */
function emailCard(mail: OutgoingMail, draft: Unsent | null) {
  const personal = mail.personal === true;
  const people = (parties: Party[]) => parties.map((party) => ({ name: party.name, address: party.address, outside: outside(party.address, mail.from, personal) }));
  return {
    what: 'email' as const,
    kind: mail.kind,
    from: mail.from,
    personal,
    to: people(mail.to),
    cc: people(mail.cc),
    bcc: people(mail.bcc),
    subject: mail.subject,
    text: mail.text,
    blocks: mail.blocks ?? null,
    quoting: mail.quoting,
    attachments: mail.attachments,
    link: mail.link,
    ...(mail.app && { app: mail.app }),
    draft,
  };
}

/** An email that waits to be sent, as its card shows it. */
export type EmailCard = ReturnType<typeof emailCard>;

/** Someone it goes to, as the card shows them: their full address, with their name when it says more, and whether they're outside. */
export function recipientAsked(person: { name: string | null; address: string | null; outside: boolean }, outside: string): string {
  const named = person.name && person.name !== person.address;
  return `${named ? `${person.name} <${person.address}>` : person.address}${person.outside ? ` (${outside})` : ''}`;
}

/** "Outside acme.no", or from a personal account, "Outside". */
export const outsideAsked = (send: { personal: boolean; from: string }) => (send.personal ? 'Outside' : `Outside ${send.from.slice(send.from.lastIndexOf('@') + 1)}`);

/**
 * How Homing asks the person in the conversation to send an email that waits (spec §6), from what
 * its card shows, as its decision page says it: who wrote it as what, every recipient, its subject
 * and text, what it quotes and takes along, and that its draft is in Drafts.
 */
export function emailAsked(send: EmailCard, assistant: string): SendAsked {
  const what = { new: 'a new email', reply: 'a reply', 'reply all': 'a reply to everyone on the email', forward: 'a forward' }[send.kind];
  const outside = outsideAsked(send);
  const lists = ([['To', send.to], ['Cc', send.cc], ['Bcc', send.bcc]] as const).filter(([, people]) => people.length > 0);
  const files = send.attachments.filter((one) => !one.inline).map((one) => one.name ?? 'a file without a name');
  const images = send.attachments.filter((one) => one.inline).length;
  const along = images ? [...files, images === 1 ? 'an image in the text' : `${images} images in the text`] : files;
  const { quoting } = send;
  const thread = quoting
    ? `Below it, the thread it ${send.kind === 'forward' ? 'forwards' : 'answers'}, starting with ${quoting.from ? `${quoting.from.name ?? quoting.from.address}’s email` : 'the email'}` +
      `${quoting.at ? ` of ${longDay(quoting.at)}` : ''}${quoting.subject ? `, “${quoting.subject}”` : ''}.`
    : undefined;
  return {
    question: `Send this email from ${send.from}?`,
    details: [
      `${assistant} wrote it for you as ${what}.`,
      [`From: ${send.from}`, ...lists.flatMap(([name, people]) => people.map((person) => `${name}: ${recipientAsked(person, outside)}`))].join('\n'),
      `Subject: ${send.subject ?? '(no subject)'}`,
      send.text ? setApart('Its text', send.text) : undefined,
      thread,
      along.length ? `It takes along ${inList(along)}.` : undefined,
      'It’s in your Drafts too.',
    ].filter((part): part is string => Boolean(part)),
  };
}

/** Where mail.move files an email: one of the folders every mailbox has, or one of the person's own by its path, such as Clients/Northwind. */
export type Destination = 'archive' | 'inbox' | 'deleted' | { path: string[] };

/** How mail.mark marks an email: read or unread, and its flag. */
export interface Marks {
  read?: boolean;
  flag?: 'flagged' | 'done' | 'none';
}

/**
 * Plain text as HTML that shows exactly that text, as Outlook itself writes it: every character that
 * means something in HTML escaped, each line a paragraph of its own without a margin, and each empty
 * line one holding a no-break space, since Outlook drops margins and empty paragraphs, so every
 * blank line stays. For where a system takes only HTML and nothing in the text is laid out, such as
 * a signature kept as text.
 */
export const htmlOfText = (text: string) => htmlOfBlocks(plainBlocks(text));

/** The fonts every email Homing writes is in: Outlook's own default, Aptos, then its default before it, Calibri, and common fallbacks. */
const mailFonts = ['Aptos', 'Calibri', 'Arial', 'Helvetica', 'sans-serif'];

/** The one font every email Homing writes is in, at Outlook's usual size. */
export const mailFont = `font-family: ${mailFonts.join(', ')}; font-size: 11pt;`;

/**
 * The same for Outlook that shows mail with Word, as classic Outlook does, which takes only the
 * first font and shows Times New Roman when it's missing, as Aptos is before current Microsoft 365:
 * without Aptos, so it's Calibri. Only Word reads what's within [if mso].
 */
const wordFont = `<!--[if mso]><style>div.homing-text, th.homing-text, td.homing-text { font-family: ${mailFonts.slice(1).join(', ')} !important; }</style><![endif]-->`;

/**
 * A mailbox's signature, as the person keeps it in Homing: its text, line by line, and unless it's
 * plain text, its HTML, which shows the images it carries along, each by its content id.
 */
export interface Signature {
  text: string;
  html: string | null;
  images: SignatureImage[];
}

/** An image a signature shows, by its content id, which its HTML names it by, with its type and bytes. */
export interface SignatureImage {
  id: string;
  type: string;
  bytes: Buffer;
}

/**
 * A signature found in the person's sent emails, to suggest, and how many of its images were left
 * out, by why: larger than an image may be, past the most a signature shows, or not found in the
 * email, which includes one at an address Homing doesn't keep, such as http.
 */
export type SignatureSuggested = Signature & { left: { large: number; many: number; missing: number } };

/**
 * Why no signature is suggested: the person's recent emails share no ending, or where the mailbox's
 * own app keeps the person's signature, as Gmail does, it has none saved; what was found is longer
 * than a signature may be; Homing couldn't read the mailbox just now; or the account needs signing in again.
 */
export type NoSignature = 'none shared' | 'none saved' | 'too long' | 'unreachable' | 'sign in';

/** The longest a signature's text is, and its HTML. */
export const signatureLength = 1_000;
export const signatureHtmlLength = 50_000;

/** The most images a signature shows, and the most each may be. */
export const signatureImages = { most: 5, bytes: 200 * 1024 };

/** The types of image a signature shows, by the bytes each starts with. */
const imageTypes: [string, number[]][] = [
  ['image/png', [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]],
  ['image/jpeg', [0xff, 0xd8, 0xff]],
  ['image/gif', [0x47, 0x49, 0x46, 0x38]],
];

/** What an image is, by its bytes, whatever it says it is: PNG, JPEG or GIF, or undefined for anything else. */
export const imageTypeOf = (bytes: Uint8Array) => imageTypes.find(([, start]) => start.every((byte, at) => bytes[at] === byte))?.[0];

/**
 * The text Homing writes in an email, as HTML in its one font, never what it quotes below it, laid
 * out as mail-format.ts reads it, with the mailbox's signature below it after one empty line, as
 * HTML, or its text as HTML when it's plain text: what the card shows, part for part (`laidOut`).
 * A table's cells name the font themselves, since Outlook that shows mail with Word passes none on
 * into a table.
 */
export function mailOfText(text: string, signature: Signature | null = null): string {
  const above = signature ? aboveSignature(text, signature.text) : text;
  const lines = above ? htmlOfBlocks(blocksOf(above), { name: 'homing-text', style: mailFont }) : '';
  const below = signature ? (signature.html ?? htmlOfText(signature.text)) : '';
  return `${wordFont}<div class="homing-text" style="${mailFont}">${lines}${lines && below ? emptyLine : ''}${below}</div>`;
}

/**
 * An email's text as the card shows it, laid out as its draft is: what the assistant wrote, then
 * the signature's text after one empty line, line for line, since nothing in a signature is read as
 * a mark (`signed` is the same as text).
 */
export function laidOut(text: string, signature: string | null): Block[] {
  if (signature === null) return blocksOf(text);
  const above = aboveSignature(text, signature);
  return [...(above ? [...blocksOf(above), { line: [] }] : []), ...plainBlocks(linesOf(signature))];
}

/** Text's lines as written, without the spaces that end them, and without empty lines around them. Line breaks as \n. */
const linesOf = (value: string) => value.replace(/\r\n?/g, '\n').split('\n').map((line) => line.trimEnd()).join('\n').trim();

/** The words of text, in lowercase, for telling whether two say the same. */
const wordsOf = (value: string) => value.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

/**
 * Whether the text Homing writes already ends with the mailbox's signature, or near enough: among
 * the text's last lines, one that says what the signature's first line says, such as the person's
 * name, from which on most of the signature's words follow.
 */
export function endsWithSignature(text: string, signature: string): boolean {
  const own = linesOf(signature);
  const first = wordsOf(own.split('\n')[0]).join(' ');
  const last = linesOf(text).split('\n').slice(-(own.split('\n').length + 2));
  const at = last.findLastIndex((line) => first !== '' && wordsOf(line).join(' ') === first);
  const following = new Set(wordsOf(last.slice(Math.max(at, 0)).join('\n')));
  const words = wordsOf(own);
  return at >= 0 && words.filter((word) => following.has(word)).length * 2 > words.length;
}

/** Whether text's last line is only the first words of a line, such as the person's first name or whole name before "Ana Berg". */
export function endsWithStartOf(text: string, line: string): boolean {
  const written = text.replace(/\r\n?/g, '\n').replace(/\s+$/, '');
  const last = wordsOf(written.slice(written.lastIndexOf('\n') + 1));
  const first = wordsOf(line);
  return last.length > 0 && last.every((word, index) => word === first[index]);
}

/**
 * The text above the signature Homing adds: without the empty lines that end it, and without a last
 * line that's only the start of the signature's first line, such as the person's first name below a
 * sign-off, so "Best regards" and "Ana" above "Ana Berg" end with "Best regards", and the name is
 * there once. Line breaks as \n.
 */
export function aboveSignature(text: string, signature: string): string {
  const written = text.replace(/\r\n?/g, '\n').replace(/\s+$/, '');
  return endsWithStartOf(written, linesOf(signature).split('\n')[0]) ? written.slice(0, written.lastIndexOf('\n') + 1).replace(/\s+$/, '') : written;
}

/** The text Homing writes with the signature's text below it after one empty line, as it shows the email. Line breaks as \n. */
export function signed(text: string, signature: string): string {
  const above = aboveSignature(text, signature);
  return above ? `${above}\n\n${linesOf(signature)}` : linesOf(signature);
}

/** One plain address, nothing a mail program could read as a name and another address. */
export const plainAddress = /^[^\s@<>()[\]\\,;:"]+@[^\s@<>()[\]\\,;:"]+\.[^\s@<>()[\]\\,;:"]+$/;

/**
 * Whether an address is outside an account's organization: its own domain and the domains under
 * it. A personal account belongs to none, so everyone but the account itself is outside, whatever
 * their domain, as everyone on Outlook.com is.
 */
export function outside(address: string | null, account: string, personal = false): boolean {
  const domainOf = (value: string) => value.slice(value.lastIndexOf('@') + 1).toLowerCase();
  if (!address) return true;
  if (personal) return address.toLowerCase() !== account.toLowerCase();
  const own = domainOf(account);
  const theirs = domainOf(address);
  return theirs !== own && !theirs.endsWith(`.${own}`);
}
