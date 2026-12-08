// Text from outside Homing, such as an email or a document, as Homing shows it: without the
// characters that hide text or turn it around, so nothing in it can pass for Homing's own words.

/**
 * Characters that hide text or turn it around: format characters, such as bidirectional controls,
 * zero-width spaces and tags, except the joiners some scripts and emoji need; variation selectors
 * beyond the sixteen emoji use; and the Hangul fillers that show as nothing.
 */
const hiding = /(?![\u200c\u200d])\p{Cf}|[\u{e0100}-\u{e01ef}\u115f\u1160\u3164\uffa0]/gu;

/** Whether text has characters that hide or turn text around, or control characters other than line breaks and tabs. */
export function hides(text: string): boolean {
  return text.replace(/\r\n/g, '\n') !== withoutHidden(text.replace(/\r\n/g, '\n'));
}

/** Outside text without characters that hide or turn text around, keeping its lines. */
export function withoutHidden(text: string): string {
  return text.replace(hiding, '').replace(/[^\P{Cc}\n\t]/gu, '');
}

/** Outside text on one line, without characters that hide or turn text around. */
export function oneLine(value: string): string {
  return value.replace(hiding, '').replace(/[\p{Cc}\s]+/gu, ' ').trim();
}

/**
 * Outside text on one line, quoted: without control characters, or ones that hide or turn text
 * around, and at most so many characters, whole.
 */
export function quoted(value: string, most?: number): string {
  const line = oneLine(value);
  const characters = Array.from(line);
  return JSON.stringify(most && characters.length > most ? `${characters.slice(0, most).join('')}…` : line);
}
