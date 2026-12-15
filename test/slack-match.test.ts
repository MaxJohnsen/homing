// Telling a message Homing posted by its text, as Slack stores it (spec §6): after an answer that
// never came, Homing looks for a message by the person whose text is the text sent, once Slack's
// link wrapping and its escaping of &, < and > are undone, each emoji standing for whatever name
// Slack gave it. Anything else Slack changed isn't the same text.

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
];

test('a message’s text as Slack stores it is the text Homing sent only once what Slack does on the way in is undone', () => {
  for (const [sent, stored, same] of table) assert.equal(sameText(sent, stored), same, `${JSON.stringify(sent)} as ${JSON.stringify(stored)}`);
});

test('what Homing sends escapes &, < and >, and nothing else, so its own escaped form reads back as sent', () => {
  assert.equal(escaped('a & b <@U1> > c *d*'), 'a &amp; b &lt;@U1&gt; &gt; c *d*');
  for (const [sent] of table) assert.ok(sameText(sent, escaped(sent.replace(/\r\n?/g, '\n'))), sent);
});
