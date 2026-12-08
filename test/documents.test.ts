// How a document is cut into stretches, where reading from a point starts, and where a passage or a
// match is in it (#177). A place in a document is a character offset in its text, so these hold for
// any text: lines of any length, words of any length, and characters of more than one code unit.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { partsOf, passageIn, readFrom, startOf, stretchAt, stretchEnd } from '../src/documents.ts';
import { markedFor, snippetIn } from '../src/knowledge.ts';
import { as, person } from './helpers.ts';

/** Reads a text through from its start, as `read` does, checking each stretch, and gives where each starts. */
function readThrough(text: string): number[] {
  const starts: number[] = [];
  for (let at = 0; at < text.length; ) {
    const { from, to } = stretchAt(text, at);
    // Each starts exactly where the one before ended, so reading on never overlaps or skips.
    assert.equal(from, at, `the stretch from ${at} starts there`);
    assert.ok(to > from && to - from <= 10_000, `${from} to ${to}`);
    assert.ok(text.slice(from, to).isWellFormed(), `never inside a character, ${from} to ${to}`);
    starts.push(from);
    at = to;
  }
  assert.deepEqual(partsOf(text), starts);
  return starts;
}

test('a stretch ends after a line break, at most 10,000 characters on', () => {
  const lines = Array.from({ length: 600 }, (_, n) => `[00:${String(n % 60).padStart(2, '0')}] Kari: Line ${n} of what was said in the meeting.`);
  const text = `${lines.join('\r\n')}\r\n`;
  const starts = readThrough(text);
  assert.ok(starts.length >= 3);
  for (const start of starts) assert.ok(start === 0 || text[start - 1] === '\n', `${start} starts a line`);
});

test('one very long line ends at a space, and reading on starts there, past the 1,000 characters a line start may be before a point', () => {
  const text = Array.from({ length: 4_000 }, (_, n) => `word${n}`).join(' ');
  const starts = readThrough(text);
  assert.ok(starts.length >= 3);
  for (const start of starts.slice(1)) assert.equal(text[start - 1], ' ');
  // A point within a long line reads from the start of its word; near a line's start, from the line's.
  assert.equal(startOf(text, 15_003), text.lastIndexOf(' ', 15_002) + 1);
  assert.equal(startOf(`Short line.\n${text}`, 20), 12);
});

test('a line without spaces, or of characters of two code units, is cut at 10,000 characters, never inside one', () => {
  readThrough('x'.repeat(25_000));
  readThrough('🚀'.repeat(15_000));
  // Flags are two characters of two code units each, and an accent can follow a letter.
  const flags = '🇳🇴'.repeat(7_000);
  const ends = readThrough(flags).slice(1);
  for (const end of ends) assert.equal(end % 4, 0, 'between two flags');
  readThrough('é'.repeat(12_000));
  assert.equal(stretchEnd('short', 0), 5);
});

test('a match is read from the first line that starts in the 1,000 characters before it', () => {
  const lines = Array.from({ length: 100 }, (_, n) => `Line ${n}: ${'and so on '.repeat(5)}`);
  const text = lines.join('\n');
  const match = text.indexOf('Line 50:');
  const from = readFrom(text, match);
  assert.ok(from <= match && from >= match - 1_000 && text[from - 1] === '\n', `${from}`);
  assert.equal(readFrom(text, 500), 0);
});

test('a passage is where its paragraph starts, looked for from the point given, or else from the start', () => {
  const text = [
    '[00:01] Kari: The budget is approved.',
    '',
    '[00:02] Gunnar: The budget is approved, but',
    'only for the first phase.',
    '',
    `[00:03] Ola: ${'x'.repeat(3_000)} The budget is approved again.`,
  ].join('\r\n');
  const second = text.indexOf('[00:02]');
  const third = text.indexOf('[00:03]');
  assert.deepEqual(passageIn(text, 0, 'The budget is approved'), { at: 0, words: '[00:01] Kari: The budget is approved.' });
  // A paragraph's lines join, so the words are found across a wrapped line.
  assert.deepEqual(passageIn(text, second, 'approved, but only for the first'), { at: second, words: '[00:02] Gunnar: The budget is approved, but only for the first phase.' });
  // After a word longer than 2,048 bytes, which search leaves out, the place is still right.
  assert.deepEqual(passageIn(text, third, 'The budget is approved again'), { at: third, words: '…The budget is approved again.' });
  // Not there from the point given: from the start.
  assert.deepEqual(passageIn(text, third, 'Kari: The budget is approved'), { at: 0, words: '[00:01] Kari: The budget is approved.' });
  assert.equal(passageIn(text, 0, 'too short'), 'length');
  assert.equal(passageIn(text, 0, 'The budget is rejected'), 'missing');
  // Without words, its opening from the point.
  assert.deepEqual(passageIn(text, second, ''), { at: second, words: '[00:02] Gunnar: The budget is approved, but only for the first phase. [00:03] Ola:…' });
});

test('where a search matches in a document stays right after a word longer than 2,048 bytes', async () => {
  const ana = await person('Ana');
  const text = `Opening words.\n${'y'.repeat(3_000)}\nGunnar wants another week for content.\n`;
  const { marked, telling } = await as(ana, (s) => markedFor(s, 'another week content', [text]));
  const cut = snippetIn(marked[0], telling);
  assert.equal(cut.at, text.indexOf('another'));
  assert.deepEqual(cut.matches, [text.indexOf('another'), text.indexOf('week'), text.indexOf('content')]);
  // Short enough to show whole, the long word cut to 80 characters.
  assert.equal(cut.from, 0);
  assert.match(cut.text, /^Opening words\. y{80}… Gunnar wants another week for content\.$/);
});
