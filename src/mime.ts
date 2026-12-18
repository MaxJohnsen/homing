// An email as MIME (RFC 5322, RFC 2045 to 2047, RFC 2231), for a system that takes the email Homing
// writes whole, as Gmail does. Homing writes every header and every part itself: each header on lines
// within RFC 5322's lengths, a name, a subject or a file's name that isn't plain ASCII as encoded
// words, and nothing a recipient, a name, a subject or a file's name holds can end a header or start
// another. Text goes as quoted-printable and files as base64, so every line is 7-bit and short.

import { randomBytes } from 'node:crypto';
import { domainToASCII } from 'node:url';

/** Someone an email is from or to: their name, if it has one, and their address. */
export interface Mailbox {
  name: string | null;
  address: string;
}

/** A file an email takes along: an image shown in its text, by its content id, or one attached to it. */
export interface Carried {
  type: string;
  name: string;
  bytes: Buffer;
  /** For an image shown in the text, the content id its HTML names it by, as in src="cid:…". */
  inline?: string;
}

/** An email as Homing writes it: who it's from and to, its subject, its text in both forms, and what it takes along. */
export interface Written {
  from: Mailbox;
  to: Mailbox[];
  cc: Mailbox[];
  bcc: Mailbox[];
  subject: string;
  date: Date;
  /** Its own Message-ID, angle brackets and all, and for a reply or forward, the email's it answers and those before it. */
  messageId: string;
  inReplyTo?: string;
  references?: string[];
  text: string;
  html: string;
  files: Carried[];
}

/** What can't be written as a header: an address that isn't plain ASCII, once its domain is, or a value with a line break in it. */
export class NotWritable extends Error {
  override name = 'NotWritable';
}

/** An address as a header takes it: plain ASCII, its domain as IDNA writes one, or undefined when it can't be. */
export function writableAddress(address: string): string | undefined {
  const at = address.lastIndexOf('@');
  if (at < 1) return undefined;
  const domain = domainToASCII(address.slice(at + 1));
  const written = `${address.slice(0, at)}@${domain}`;
  return domain && /^[A-Za-z0-9!#$%&'*+/=?^_`{|}~.-]{1,64}@[A-Za-z0-9.-]{1,253}$/.test(written) ? written : undefined;
}

/** A message id as RFC 5322 writes one, in angle brackets, with nothing that could end a header, or undefined. */
export function messageIdIn(value: string): string | undefined {
  const found = /^\s*(<[!-;=?-~]{1,250}>)\s*$/.exec(value);
  return found?.[1];
}

/** Every message id in a header such as References, in order, as RFC 5322 writes them. */
export function messageIdsIn(value: string): string[] {
  return [...value.matchAll(/<[!-;=?-~]{1,250}>/g)].map((found) => found[0]);
}

/** Whether text can go in a header as it is: printable ASCII, and nothing that reads as an encoded word. */
const plainAscii = (text: string) => /^[\x20-\x7e]*$/.test(text) && !text.includes('=?');

/**
 * Text as RFC 2047's encoded words, in UTF-8 and base64, each at most 64 characters and never
 * splitting a character, with a space between them, where a header can fold.
 */
export function encodedWords(text: string): string {
  const words: string[] = [];
  let bytes: Buffer[] = [];
  let size = 0;
  for (const character of text) {
    const one = Buffer.from(character, 'utf8');
    // 39 bytes are 52 characters of base64, which with =?UTF-8?B? and ?= is 64, so a header's name fits beside one.
    if (size + one.length > 39) {
      words.push(`=?UTF-8?B?${Buffer.concat(bytes).toString('base64')}?=`);
      bytes = [];
      size = 0;
    }
    bytes.push(one);
    size += one.length;
  }
  if (size) words.push(`=?UTF-8?B?${Buffer.concat(bytes).toString('base64')}?=`);
  return words.join(' ');
}

/** A name as a header's phrase: a quoted string when it's plain ASCII, or encoded words. */
function phrase(name: string): string {
  return plainAscii(name) ? `"${name.replace(/[\\"]/g, '\\$&')}"` : encodedWords(name);
}

/** Someone as a header names them: their name before their address, or their address alone. */
function mailboxOf({ name, address }: Mailbox): string {
  const written = writableAddress(address);
  if (!written) throw new NotWritable('An address that isn’t plain ASCII can’t be written.');
  const named = name?.replace(/[\p{Cc}\s]+/gu, ' ').trim();
  return named ? `${phrase(named)} <${written}>` : written;
}

/**
 * A header, folded at its spaces so each line is at most 78 characters where its words allow, and
 * never more than 998. Nothing in it may end the header: a value with a line break is refused.
 */
export function header(name: string, value: string): string {
  if (/[\r\n\0]/.test(value) || !/^[!-9;-~]+$/.test(name)) throw new NotWritable('A header can’t hold a line break.');
  const words = value.split(' ');
  const lines: string[] = [];
  let line = `${name}:`;
  for (const word of words) {
    // Never a line of spaces alone, which RFC 5322 doesn't allow a folded header.
    if (word && line.length + 1 + word.length > 78 && line.trim().length > name.length + 1) {
      lines.push(line);
      line = '';
    }
    line += ` ${word}`;
  }
  lines.push(line);
  if (lines.some((one) => one.length > 998)) throw new NotWritable('A header’s line is longer than RFC 5322 allows.');
  return lines.join('\r\n');
}

/** Text as an unstructured header, such as a subject: as it is when it's plain ASCII, or as encoded words. */
const unstructured = (text: string) => (plainAscii(text) ? text : encodedWords(text));

/**
 * A parameter of a header such as Content-Disposition: quoted when its value is plain ASCII, or in
 * RFC 2231's UTF-8 form, in pieces of at most 50 characters each, so a long name folds.
 */
function parameter(name: string, value: string): string {
  const plain = value.replace(/[\p{Cc}]+/gu, ' ');
  if (/^[\x20-\x7e]*$/.test(plain)) return `${name}="${plain.replace(/[\\"]/g, '\\$&')}"`;
  const bytes = [...Buffer.from(plain, 'utf8')].map((byte) => (/[A-Za-z0-9!#$&+.^_`|~-]/.test(String.fromCharCode(byte)) ? String.fromCharCode(byte) : `%${byte.toString(16).toUpperCase().padStart(2, '0')}`));
  const pieces: string[] = [''];
  for (const byte of bytes) {
    if (pieces.at(-1)!.length + byte.length > 50) pieces.push('');
    pieces[pieces.length - 1] += byte;
  }
  return pieces.length === 1 ? `${name}*=UTF-8''${pieces[0]}` : pieces.map((piece, at) => `${name}*${at}*=${at === 0 ? "UTF-8''" : ''}${piece}`).join('; ');
}

/** A type as Content-Type takes one, type/subtype, or application/octet-stream for anything else. */
const typeOf = (type: string) => (/^[a-z0-9!#$&^_.+-]{1,64}\/[a-z0-9!#$&^_.+-]{1,64}$/i.test(type) ? type.toLowerCase() : 'application/octet-stream');

/**
 * Text as quoted-printable (RFC 2045), in UTF-8: its own line breaks as the email's, and every line
 * at most 76 characters, broken where it's longer with a soft break that's never inside one byte's =XX.
 */
export function quotedPrintable(text: string): string {
  return text.replace(/\r\n?/g, '\n').split('\n').map((line) => {
    const bytes = Buffer.from(line, 'utf8');
    let out = '';
    let current = '';
    for (const [at, byte] of bytes.entries()) {
      // A space or tab at the end of a line is written out, since a line's last ones may be taken off on the way.
      const literal = (byte >= 33 && byte <= 126 && byte !== 61) || ((byte === 32 || byte === 9) && at < bytes.length - 1);
      const token = literal ? String.fromCharCode(byte) : `=${byte.toString(16).toUpperCase().padStart(2, '0')}`;
      if (current.length + token.length > 75) {
        out += `${current}=\r\n`;
        current = '';
      }
      current += token;
    }
    return out + current;
  }).join('\r\n');
}

/** Bytes as base64, 76 characters a line. */
const base64Lines = (bytes: Buffer) => bytes.toString('base64').replace(/.{76}(?!$)/g, '$&\r\n');

/** A part of the email: its headers, then a blank line, then its body. */
const entity = (headers: string[], body: string) => `${headers.join('\r\n')}\r\n\r\n${body}`;

/** A boundary between parts, which nothing in them holds. */
const boundary = () => `homing_${randomBytes(16).toString('hex')}`;

/** Parts as one multipart entity of a type, with the boundary between them. */
function multipart(type: string, parts: string[], more = ''): string {
  const between = boundary();
  return entity([header('Content-Type', `${type}; boundary="${between}"${more}`)], `${parts.map((part) => `--${between}\r\n${part}`).join('\r\n')}\r\n--${between}--`);
}

/**
 * An email Homing carries along whole, such as one attached to the email it forwards: as it is, as
 * message/rfc822 takes it, when it's 7-bit with lines within RFC 5322's lengths, its line breaks as
 * the email's; otherwise as a file, in base64.
 */
function carriedEmail(file: Carried): string {
  const text = file.bytes.toString('latin1').replace(/\r?\n/g, '\r\n');
  const fits = /^[\x01-\x7f]*$/.test(text) && text.split('\r\n').every((line) => line.length <= 998) && !text.includes('\r\n--homing_');
  const disposition = header('Content-Disposition', `attachment; ${parameter('filename', file.name)}`);
  if (fits) return entity([header('Content-Type', `message/rfc822; ${parameter('name', file.name)}`), disposition, 'Content-Transfer-Encoding: 7bit'], text);
  return entity([header('Content-Type', `application/octet-stream; ${parameter('name', file.name)}`), disposition, 'Content-Transfer-Encoding: base64'], base64Lines(file.bytes));
}

/** A file the email takes along: attached, or an image shown in its text, by its content id. */
function carried(file: Carried): string {
  if (!file.inline && typeOf(file.type) === 'message/rfc822') return carriedEmail(file);
  const id = file.inline && messageIdIn(`<${file.inline}>`);
  if (file.inline && !id) throw new NotWritable('A content id can’t hold that.');
  return entity(
    [
      header('Content-Type', `${typeOf(file.type)}; ${parameter('name', file.name)}`),
      header('Content-Disposition', `${id ? 'inline' : 'attachment'}; ${parameter('filename', file.name)}`),
      ...(id ? [header('Content-ID', id)] : []),
      'Content-Transfer-Encoding: base64',
    ],
    base64Lines(file.bytes),
  );
}

/** Text in one form, plain or HTML, in UTF-8, as quoted-printable. */
const textPart = (type: 'text/plain' | 'text/html', text: string) =>
  entity([`Content-Type: ${type}; charset="UTF-8"`, 'Content-Transfer-Encoding: quoted-printable'], quotedPrintable(text));

/**
 * The email as MIME, as RFC 5322 writes one, with CRLF between its lines: its headers, then its text
 * in both forms as a choice, beside the images its HTML shows, then the files attached to it.
 */
export function mimeOf(email: Written): string {
  const forms = multipart('multipart/alternative', [textPart('text/plain', email.text), textPart('text/html', email.html)]);
  const inline = email.files.filter((file) => file.inline);
  const attached = email.files.filter((file) => !file.inline);
  const related = inline.length ? multipart('multipart/related', [forms, ...inline.map(carried)], '; type="multipart/alternative"') : forms;
  const whole = attached.length ? multipart('multipart/mixed', [related, ...attached.map(carried)]) : related;
  const people = (list: Mailbox[]) => list.map(mailboxOf).join(', ');
  const messageId = messageIdIn(email.messageId);
  if (!messageId) throw new NotWritable('A Message-ID is one id in angle brackets.');
  const inReplyTo = email.inReplyTo === undefined ? undefined : messageIdIn(email.inReplyTo);
  const references = (email.references ?? []).map((one) => messageIdIn(one)).filter((one): one is string => one !== undefined);
  return [
    'MIME-Version: 1.0',
    header('Date', email.date.toUTCString().replace(/GMT$/, '+0000')),
    header('Message-ID', messageId),
    header('Subject', unstructured(email.subject.replace(/[\p{Cc}]+/gu, ' '))),
    header('From', mailboxOf(email.from)),
    ...(email.to.length ? [header('To', people(email.to))] : []),
    ...(email.cc.length ? [header('Cc', people(email.cc))] : []),
    ...(email.bcc.length ? [header('Bcc', people(email.bcc))] : []),
    ...(inReplyTo ? [header('In-Reply-To', inReplyTo)] : []),
    ...(references.length ? [header('References', references.join(' '))] : []),
    whole,
  ].join('\r\n');
}
