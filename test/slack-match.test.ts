// Telling a message Homing posted by its text, as Slack stores it (spec §6): after an answer that
// never came, Homing looks for a message by the person whose text is the text sent, once Slack's
// link wrapping and its escaping of &, < and > are undone, each run of emoji standing for those
// emoji or whatever names Slack gave them. Anything else Slack changed isn't the same text, nor is a
// message with a real mention. Telling takes time in step with the text.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { escaped, sameText } from '../src/slack.ts';

/** What was sent, as written, what Slack stored, and whether that's the same text. */
const table: [sent: string, stored: string, same: boolean][] = [
  ['Thanks Cara', 'Thanks Cara', true],
  ['Q&A at 3 > 2 < 4', 'Q&amp;A at 3 &gt; 2 &lt; 4', true],
  ['typed &amp; already', 'typed &amp;amp; already', true],
  ['typed &amp; already', 'typed &amp; already', false],
  ['<@U0CARA> and <!channel>', '&lt;@U0CARA&gt; and &lt;!channel&gt;', true],
  ['<@U0CARA>', '<@U0CARA>', false],
  ['see https://acme.test/plan?a=1&b=2', 'see <https://acme.test/plan?a=1&amp;b=2>', true],
  ['see https://acme.test/x', 'see <https://acme.test/x|https://acme.test/x>', true],
  ['mail ana@acme.no', 'mail <mailto:ana@acme.no|ana@acme.no>', true],
  ['Shipped 🎉', 'Shipped :tada:', true],
  ['Shipped 🎉', 'Shipped 🎉', true],
  ['Good 👍🏽', 'Good :+1::skin-tone-4:', true],
  ['Flag 🇳🇴', 'Flag :flag-no:', true],
  ['Shipped 🎉', 'Shipped :tada: and more', false],
  ['Shipped :tada:', 'Shipped :rocket:', false],
  ['two  spaces\n\nand lines', 'two  spaces\n\nand lines', true],
  ['two  spaces', 'two spaces', false],
  ['line\r\nbreak', 'line\nbreak', true],
  ['*bold* (a.b)?', '*bold* (a.b)?', true],
  ['*bold*', 'bold', false],
  ['Thanks Cara', 'Thanks Cara.', false],
  ['Thanks Cara', '', false],
  // Only a link is unwrapped: a real mention, a conversation or @here is never plain text Homing sent.
  ['ping @U0CARA', 'ping <@U0CARA>', false],
  ['see general', 'see <#C0GENERAL|general>', false],
  ['@here hi', '<!here> hi', false],
  ['!here hi', '<!here> hi', false],
  ['<!here> hi', '&lt;!here&gt; hi', true],
  // A run of emoji is one run, however long, each as itself or as a name, in any mix.
  ['🎉'.repeat(200), ':tada:'.repeat(200), true],
  ['Great ' + '🎉'.repeat(200), 'Great ' + '🎉:tada:'.repeat(100), true],
  ['🎉'.repeat(200) + ' done', ':tada:'.repeat(200) + ' other', false],
  ['🎉'.repeat(200), ':tada:'.repeat(199) + ':tada', false],
  ['👍🏽'.repeat(200), ':+1::skin-tone-4:'.repeat(200), true],
  ['🎉🚀 shipped', ':tada::rocket: shipped', true],
  ['🎉 and 🚀', ':tada: and', false],
];

test('a message’s text as Slack stores it is the text Homing sent only once what Slack does on the way in is undone', () => {
  for (const [sent, stored, same] of table) assert.equal(sameText(sent, stored), same, `${JSON.stringify(sent)} as ${JSON.stringify(stored)}`);
});

test('telling takes time in step with the text, however its emoji and names are made, never time that grows faster', () => {
  const most = 4_000;
  const cases: [sent: string, stored: string][] = [
    ['🎉'.repeat(200) + ' done', ':tada:'.repeat(200) + ' other'],
    ['🎉'.repeat(1_000), ':tada:'.repeat(999) + ':tada'],
    ['🎉a'.repeat(most / 3), ':tada:a'.repeat(most / 3) + 'b'],
    ['🎉' + ':a'.repeat(most / 2), ':tada:' + ':a:'.repeat(most / 2)],
    [Array.from({ length: most / 2 }, (_, n) => String.fromCodePoint(0x1f300 + (n % 700))).join('') + 'x', ':a:'.repeat(most / 2) + 'y'],
    ['x'.repeat(most), '<https://acme.test|'.repeat(most / 20) + 'x'.repeat(most)],
  ];
  for (const [sent, stored] of cases) {
    const started = performance.now();
    assert.equal(sameText(sent, stored), false);
    assert.ok(performance.now() - started < 250, `${sent.slice(0, 20)}… took ${performance.now() - started} ms`);
  }
  // 800 different emoji that start alike, such as 👨‍🍳 and 👨‍🚀, against 40,000 characters of the last of them, in each of the 100 messages a look reads.
  const zwj = '\u200d';
  const alike = Array.from({ length: 0x1faff - 0x1f300 }, (_, n) => `👨${zwj}${String.fromCodePoint(0x1f300 + n)}`)
    .filter((one) => /\p{Extended_Pictographic}/u.test(one.slice(3)) && [...new Intl.Segmenter('en', { granularity: 'grapheme' }).segment(one)].length === 1)
    .slice(0, 800);
  assert.equal(alike.length, 800);
  const sent = alike.join('');
  const stored = alike[799].repeat(8_000) + 'x';
  const started = performance.now();
  for (let n = 0; n < 100; n++) assert.equal(sameText(sent, stored), false);
  // About 85 ms on a laptop and 270 ms on CI; the scan that grew faster took 4.9 s on the laptop.
  assert.ok(performance.now() - started < 1_500, `800 emoji that start alike, in 100 messages, took ${performance.now() - started} ms`);
});

test('what Homing sends escapes &, < and >, and nothing else, so its own escaped form reads back as sent', () => {
  assert.equal(escaped('a & b <@U1> > c *d*'), 'a &amp; b &lt;@U1&gt; &gt; c *d*');
  for (const [sent] of table) assert.ok(sameText(sent, escaped(sent.replace(/\r\n?/g, '\n'))), sent);
});
