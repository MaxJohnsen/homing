// A mailbox's signature as HTML (spec §6): found at the end of the person's own part of the emails
// they sent, and kept only as far as it's safe to show in Homing and to write into mail again:
// basic text formatting, links, line breaks, tables for layout, and images, which it carries along
// itself by their content ids. Nothing in it is ever fetched or run, and nothing in it hides text.

import { withoutHidden } from './framing.ts';

/** A piece of HTML: text, as it reads, or a tag, by its name in lowercase. */
type Token =
  | { kind: 'text'; text: string }
  | { kind: 'open'; name: string; attributes: [string, string][]; closed: boolean }
  | { kind: 'close'; name: string };

/** Elements whose content is never text to read, left out whole. */
const rawText = new Set(['script', 'style', 'title', 'textarea', 'xmp', 'iframe', 'noembed', 'noframes', 'noscript', 'template', 'plaintext']);

/** Elements left out with all that's in them. */
const leftOut = new Set(['head', 'svg', 'math', 'object', 'embed', 'applet', 'form', 'select', 'button', 'input', 'video', 'audio', 'canvas', 'map', 'frameset', 'frame']);

/** Elements without an end. */
const voids = new Set(['br', 'img', 'hr', 'meta', 'link', 'base', 'col', 'area', 'wbr', 'input', 'source', 'param']);

/** The elements kept, each with the attributes it keeps besides a style of font and color. */
const kept: Record<string, string[]> = {
  p: ['align'], div: ['align'], span: [], br: [], hr: [], b: [], strong: [], i: [], em: [], u: [], s: [], small: [], sup: [], sub: [],
  font: ['color', 'face', 'size'], a: ['href'], img: ['src', 'alt', 'width', 'height'],
  table: ['width', 'border', 'cellpadding', 'cellspacing', 'align'], tbody: [], thead: [], tr: [], td: ['width', 'colspan', 'rowspan', 'valign', 'align'], th: ['width', 'colspan', 'rowspan', 'valign', 'align'],
  ul: [], ol: [], li: [],
};

/** What of a style is kept: its font and color, nothing that fetches or computes. */
const keptStyles = new Set(['font-family', 'font-size', 'font-weight', 'font-style', 'color']);

/** Where one line ends and another starts. */
const lineBreaks = new Set(['p', 'div', 'br', 'hr', 'tr', 'li', 'ul', 'ol', 'table', 'tbody', 'thead', 'blockquote', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6']);

const entities: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0', copy: '©', reg: '®', trade: '™', ndash: '–', mdash: '—', hellip: '…', middot: '·', bull: '•',
  laquo: '«', raquo: '»', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', euro: '€', pound: '£',
  aelig: 'æ', AElig: 'Æ', oslash: 'ø', Oslash: 'Ø', aring: 'å', Aring: 'Å', auml: 'ä', Auml: 'Ä', ouml: 'ö', Ouml: 'Ö', uuml: 'ü', Uuml: 'Ü',
  eacute: 'é', Eacute: 'É', egrave: 'è', ecirc: 'ê', aacute: 'á', agrave: 'à', oacute: 'ó', iacute: 'í', uacute: 'ú', ntilde: 'ñ', ccedil: 'ç', szlig: 'ß',
};

/** HTML's characters as they read, without those that hide or turn text around. */
function decoded(value: string): string {
  return withoutHidden(value).replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name: string) => {
    if (name[0] !== '#') return entities[name] ?? entities[name.toLowerCase()] ?? whole;
    const code = name[1].toLowerCase() === 'x' ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
    return code > 0 && code <= 0x10ffff ? withoutHidden(String.fromCodePoint(code)) : '';
  });
}

const openTag = /<([a-zA-Z][a-zA-Z0-9:-]*)((?:\s+[^\s"'>/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*)\s*(\/?)>/y;
const closeTag = /<\/([a-zA-Z][a-zA-Z0-9:-]*)[^>]*>/y;
const attribute = /([^\s"'>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;

/** HTML as its pieces, in order, without comments, declarations, or elements whose content is never text, such as scripts and styles. */
function tokensOf(html: string): Token[] {
  const tokens: Token[] = [];
  let at = 0;
  while (at < html.length) {
    const lt = html.indexOf('<', at);
    if (lt !== at) {
      tokens.push({ kind: 'text', text: decoded(html.slice(at, lt < 0 ? html.length : lt)) });
      if (lt < 0) break;
      at = lt;
    }
    const skipTo = (end: string, from: number) => {
      const found = html.indexOf(end, from);
      return found < 0 ? html.length : found + end.length;
    };
    if (html.startsWith('<!--', at)) {
      at = skipTo('-->', at + 4);
      continue;
    }
    if (html[at + 1] === '!' || html[at + 1] === '?') {
      at = skipTo('>', at);
      continue;
    }
    closeTag.lastIndex = at;
    const close = closeTag.exec(html);
    if (close) {
      tokens.push({ kind: 'close', name: close[1].toLowerCase() });
      at = closeTag.lastIndex;
      continue;
    }
    openTag.lastIndex = at;
    const open = openTag.exec(html);
    if (!open) {
      tokens.push({ kind: 'text', text: '<' });
      at++;
      continue;
    }
    at = openTag.lastIndex;
    const name = open[1].toLowerCase();
    if (rawText.has(name)) {
      const end = new RegExp(`</${name}\\b[^>]*>`, 'ig');
      end.lastIndex = at;
      at = end.exec(html) ? end.lastIndex : html.length;
      continue;
    }
    const attributes: [string, string][] = [...open[2].matchAll(attribute)].map((found) => [found[1].toLowerCase(), decoded(found[2] ?? found[3] ?? found[4] ?? '')]);
    tokens.push({ kind: 'open', name, attributes, closed: open[3] === '/' || voids.has(name) });
  }
  return tokens;
}

const escapedText = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const escapedValue = (value: string) => escapedText(value).replace(/"/g, '&quot;');

/** A style as kept: only its font and color, each a plain value. */
function styleOf(style: string): string {
  return style
    .split(';')
    .map((part) => /^\s*([a-z-]+)\s*:\s*(.*?)\s*$/i.exec(part))
    .filter((found): found is RegExpExecArray => !!found && keptStyles.has(found[1].toLowerCase()))
    .filter(([, , value]) => /^[#\w\s.,%'"-]{1,200}$/.test(value) || /^(?:rgb|rgba|hsl|hsla)\([\d\s.,%]{1,40}\)$/i.test(value))
    .map(([, name, value]) => `${name.toLowerCase()}: ${value}`)
    .join('; ');
}

/**
 * HTML with only what a signature keeps: the elements above, each with only its own attributes as
 * plain values, links only to the web, mail or a phone number, and images only by a content id,
 * which image gives the source of, or none to leave the image out. Every element it opens, it
 * closes. Text it leaves out with its element, such as a script's, never shows.
 */
function sanitized(tokens: Token[], image: (contentId: string) => string | null): string {
  let html = '';
  const open: string[] = [];
  const dropping: string[] = [];
  for (const token of tokens) {
    if (dropping.length) {
      if (token.kind === 'open' && leftOut.has(token.name) && !token.closed) dropping.push(token.name);
      if (token.kind === 'close' && token.name === dropping.at(-1)) dropping.pop();
      continue;
    }
    if (token.kind === 'text') {
      html += escapedText(token.text);
    } else if (token.kind === 'open') {
      if (leftOut.has(token.name)) {
        if (!token.closed) dropping.push(token.name);
        continue;
      }
      const keeps = Object.hasOwn(kept, token.name) ? kept[token.name] : undefined;
      if (!keeps) continue;
      const attributes: string[] = [];
      for (const [name, value] of token.attributes) {
        let plain: string | null = null;
        if (name === 'style') plain = styleOf(value) || null;
        else if (!keeps.includes(name)) continue;
        else if (name === 'href') plain = /^(?:https?:|mailto:|tel:)/i.test(value.trim()) ? value.trim() : null;
        else if (name === 'src') plain = /^cid:/i.test(value.trim()) ? image(value.trim().slice(4)) : null;
        else if (name === 'alt' || name === 'face') plain = value.slice(0, 200);
        else plain = /^[\w%#.-]{1,40}$/.test(value) ? value : null;
        if (plain !== null) attributes.push(`${name}="${escapedValue(plain)}"`);
      }
      if (token.name === 'img' && !attributes.some((one) => one.startsWith('src='))) continue;
      html += `<${token.name}${attributes.map((one) => ` ${one}`).join('')}>`;
      if (!token.closed && !voids.has(token.name)) open.push(token.name);
    } else if (open.includes(token.name)) {
      while (open.length) {
        const name = open.pop()!;
        html += `</${name}>`;
        if (name === token.name) break;
      }
    }
  }
  return html + open.reverse().map((name) => `</${name}>`).join('');
}

/** A line of an email as written, as it reads, and the piece it starts at. An image counts as something written. */
interface Line {
  text: string;
  at: number;
}

/** What marks an image in a line, so lines with images compare as written. */
const imageMark = '\u{FFFC}';

/** The lines of HTML with anything on them: its paragraphs, line breaks, rows and the like; a table's cells apart by a space. */
function linesOf(tokens: Token[]): Line[] {
  const lines: Line[] = [];
  let text = '';
  let at = -1;
  const end = () => {
    const line = text.replace(/[\s ]+/g, ' ').trim();
    if (line && at >= 0) lines.push({ text: line, at });
    text = '';
    at = -1;
  };
  for (const [index, token] of tokens.entries()) {
    if (token.kind === 'text') {
      if (at < 0 && token.text.replace(/[\s ]+/g, '')) at = index;
      if (at >= 0) text += token.text;
    } else if (lineBreaks.has(token.name)) {
      end();
    } else if (token.kind === 'open' && token.name === 'img') {
      if (at < 0) at = index;
      text += imageMark;
    } else if (token.kind === 'close' && (token.name === 'td' || token.name === 'th')) {
      text += ' ';
    }
  }
  end();
  return lines;
}

/** Lines as compared: in one form of Unicode, in lowercase, with whitespace folded. */
const compared = (lines: Line[]) => lines.map((line) => line.text.normalize('NFC').toLowerCase());

/** The elements open at a piece of HTML, outermost first, as written, so what follows can open within them again. */
function openAt(tokens: Token[], at: number): Token[] {
  const open: Extract<Token, { kind: 'open' }>[] = [];
  for (const token of tokens.slice(0, at)) {
    if (token.kind === 'open' && !token.closed) open.push(token);
    else if (token.kind === 'close') {
      const found = open.findLastIndex((one) => one.name === token.name);
      if (found >= 0) open.length = found;
    }
  }
  return open;
}

/** A signature as Homing keeps it: its HTML, its text as it reads, line by line, and the content ids of the images it shows, in order. */
export interface SignatureFound {
  html: string;
  text: string;
  images: string[];
}

/**
 * Sanitized HTML, as a signature keeps it, with each image's content id as image gives it, or left
 * out without one; with its text, line by line, and the images it kept.
 */
export function signatureOfHtml(html: string, image: (contentId: string) => string | null = (id) => `cid:${id}`): SignatureFound {
  const images: string[] = [];
  const clean = sanitized(tokensOf(html), (id) => {
    const source = image(id);
    if (source !== null) images.push(source.replace(/^cid:/i, ''));
    return source;
  });
  return { html: clean, text: textOfSignature(clean), images };
}

/** A signature's text as it reads, line by line, without its images. */
export function textOfSignature(html: string): string {
  return linesOf(tokensOf(html)).map((line) => line.text.replaceAll(imageMark, '').replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n');
}

/**
 * The signature the person's own emails share, from their newest sent emails' own parts as HTML,
 * newest first: the longest run of last lines, compared as text with whitespace folded, at the end
 * of at least half of them and of at least two, within the longest a signature may be. Someone
 * else's signature, quoted in one, isn't at the end of most of them, so it never wins. Null when
 * none is shared. With which email it's taken from, the newest that ends with it, its images still
 * by their content ids in that email.
 */
export function sharedEnding(emails: string[], most: { text: number; html: number }): (SignatureFound & { email: number }) | null {
  const read = emails.map((html) => {
    const tokens = tokensOf(html);
    const lines = linesOf(tokens);
    return { tokens, lines, keys: compared(lines) };
  });
  const written = read.filter((one) => one.lines.length);
  const needed = Math.max(2, Math.ceil(written.length / 2));
  let found: (SignatureFound & { email: number }) | null = null;
  for (let length = 1; ; length++) {
    // Each ending this long, by how many end with it, the newest first.
    const counts = new Map<string, number[]>();
    for (const [index, one] of read.entries()) {
      if (one.lines.length < length) continue;
      const ending = JSON.stringify(one.keys.slice(-length));
      counts.set(ending, [...(counts.get(ending) ?? []), index]);
    }
    const best = [...counts.values()].filter((emails) => emails.length >= needed).sort((a, b) => b.length - a.length || a[0] - b[0])[0];
    if (!best) return found;
    const email = best[0];
    const { tokens, lines } = read[email];
    const at = lines[lines.length - length].at;
    const signature = signatureOfHtml(htmlOfTokens([...openAt(tokens, at), ...tokens.slice(at)]));
    if (signature.text.length > most.text || signature.html.length > most.html) return found;
    found = { ...signature, email };
  }
}

/** Pieces of HTML written as HTML again, as they are, for sanitizing. */
function htmlOfTokens(tokens: Token[]): string {
  return tokens
    .map((token) =>
      token.kind === 'text' ? escapedText(token.text)
      : token.kind === 'close' ? `</${token.name}>`
      : `<${token.name}${token.attributes.map(([name, value]) => ` ${name}="${escapedValue(value)}"`).join('')}${token.closed && !voids.has(token.name) ? ' /' : ''}>`,
    )
    .join('');
}
