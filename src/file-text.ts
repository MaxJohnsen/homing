// The text a file is read as: written a line at a time, up to a limit, and, for a file that is text
// itself, worked out from its bytes.

/** The most characters of a file's text that are read. */
export const textMost = 2_000_000;

/** Why a file can't be read, for its reader to say. */
export class FileRefused extends Error {
  readonly reason: 'locked' | 'broken' | 'unsupported' | 'too much';

  constructor(reason: FileRefused['reason']) {
    super(reason);
    this.reason = reason;
  }
}

/** Thrown when the text is as long as it may be, to stop reading there. */
export class Full extends Error {}

/** A file's text as it's written, line by line. */
export class Writing {
  private readonly lines: string[] = [];
  private blank = true;
  /** How long the text is so far. */
  length = 0;
  cut = false;

  /** Adds a line, or several, or stops at the limit. */
  line(value: string): void {
    let line = `${tidy(value)}\n`;
    if (this.length + line.length > textMost) {
      // Never inside a character.
      line = line.slice(0, textMost - this.length).replace(/[\ud800-\udbff]$/, '');
      this.cut = true;
    }
    this.lines.push(line);
    this.length += line.length;
    this.blank = line === '\n';
    if (this.cut) throw new Full();
  }

  /** Adds a text that is whole already, whose last line may not end. */
  whole(value: string): void {
    const text = tidy(value);
    this.line(text.endsWith('\n') ? text.slice(0, -1) : text);
  }

  /** Leaves one blank line before what comes next. */
  gap(): void {
    if (!this.blank) this.line('');
  }

  get text(): string {
    return this.lines.join('');
  }
}

/** Text with one kind of line break, and without control characters and halves of characters. */
export function tidy(text: string): string {
  return text.replace(/\r\n?/g, '\n').replace(/[\0-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '').toWellFormed();
}

/** Text on one line, such as a name. */
export const onLine = (text: string) => tidy(text).replace(/\s+/g, ' ').trim();

/** Rows of cells as a Markdown table. */
export function table(rows: string[][]): string[] {
  const wide = rows.reduce((most, row) => Math.max(most, row.length), 0);
  const lines = rows.map(tableRow);
  if (lines.length && wide) lines.splice(1, 0, `|${' --- |'.repeat(wide)}`);
  return lines;
}

export const tableRow = (cells: string[]) => `| ${cells.map((cell) => cell.trim().replace(/\|/g, '\\|').replace(/\r?\n/g, '<br>')).join(' | ')} |`;

/**
 * The bytes as text, in UTF-8, in UTF-16 when it says so, or else in Windows-1252, which Excel on
 * Windows writes a CSV in. Undefined when they aren't plausibly text.
 */
export function plainText(bytes: Uint8Array): string | undefined {
  const utf16 = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : undefined;
  let text: string;
  try {
    text = new TextDecoder(utf16 ?? 'utf-8', { fatal: true }).decode(bytes);
  } catch {
    if (utf16) return undefined;
    // Bytes it has no letter for, or mostly letters past ASCII, is something else.
    const high = bytes.reduce((count, byte) => count + (byte > 0x7f ? 1 : 0), 0);
    if (high > bytes.length * 0.3 || bytes.some((byte) => [0x81, 0x8d, 0x8f, 0x90, 0x9d].includes(byte))) return undefined;
    text = new TextDecoder('windows-1252').decode(bytes);
  }
  // What only a binary file holds: control characters other than those that move or color text.
  return /[\0-\x07\x0e-\x19\x1c-\x1f]/.test(text) ? undefined : text;
}
