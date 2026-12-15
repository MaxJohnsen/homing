// Text from outside Homing, such as an email or a document, as Homing shows it: without the
// characters that hide text or turn it around, so nothing in it can pass for Homing's own words.

import type { Party } from './connectors.ts';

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

/** People as a list of recipients says them, the first so many and how many more. */
export function peopleLine(people: Party[], atMost = Infinity): string {
  const more = people.length - atMost;
  return more > 0 ? `${people.slice(0, atMost).map(recipientLine).join(', ')} and ${more} more` : people.map(recipientLine).join(', ');
}

/** "Ben Ek" <ben@beta.test>, as a list of recipients says each. */
export const recipientLine = (party: Party) => (party.name && party.name !== party.address ? `${quoted(party.name)} <${oneLine(party.address ?? '')}>` : `<${oneLine(party.address ?? '')}>`);

/** Text from elsewhere, set apart from Homing's own words, every line of it, never cut: the exact change. */
export function setApart(label: string, text: string): string {
  return `${label}:\n${text.replace(/\r\n?/g, '\n').split('\n').map((line) => (line ? `> ${line}` : '>')).join('\n')}`;
}

/** "a, b and c". */
export const inList = (parts: string[]) => (parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}` : (parts[0] ?? ''));
