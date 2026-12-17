// How an email's text is laid out (src/mail-format.ts): plain text stays as it was written, line
// for line, and only what marks bold, italic, a heading, a list or a table is read. Whatever else
// the text holds, HTML too, comes out escaped, since Homing writes every tag itself.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { blocksOf, htmlOfBlocks, writtenAsHtml } from '../src/mail-format.ts';

const html = (text: string) => htmlOfBlocks(blocksOf(text));
const line = (inside: string) => `<p style="margin: 0">${inside}</p>`;
const empty = line('&nbsp;');
/** Text as it went before anything was laid out: each line a paragraph, escaped, an empty one a no-break space. */
const asTyped = (text: string) =>
  text.replace(/\r\n?/g, '\n').split('\n')
    .map((one) => (one.trim() ? line(one.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')) : empty))
    .join('');

test('plain text goes line for line, exactly as it did before anything was laid out', () => {
  const texts = [
    'Hi Gunnar,\n\nFriday works.\n\nBest,\nAna',
    'Two blank lines\n\n\nstay two.\n   \nA line of spaces is an empty one.',
    'Tom & Jerry <tj@acme.test> said "5 > 3", isn\'t it?',
    'Line one\r\nLine two\rLine three',
    'snake_case_name, 2*3*4 = 24, a * b * c, and a footnote* stay as typed.',
    'See https://acme.test/a_b?c=*d* and [the report](https://acme.test).',
    '> quoted\n---\n```\ncode\n```',
    '',
  ];
  for (const text of texts) assert.equal(html(text), asTyped(text), text);
});

test('words between asterisks are bold or italic, and an asterisk after a backslash is an asterisk', () => {
  assert.equal(html('**Index:** follows *Platts* daily.'), line('<b>Index:</b> follows <i>Platts</i> daily.'));
  assert.equal(html('***Both*** and **bold with *italic* inside**'), line('<b><i>Both</i></b> and <b>bold with <i>italic</i> inside</b>'));
  assert.equal(html('\\*not italic\\* and **5 \\* 3**'), line('*not italic* and <b>5 * 3</b>'));
  // Nothing opens before a space or closes after one, and what's marked is escaped like the rest.
  assert.equal(html('** not bold ** and * not italic *'), line('** not bold ** and * not italic *'));
  assert.equal(html('**<b>R&D</b>**'), line('<b>&lt;b&gt;R&amp;D&lt;/b&gt;</b>'));
});

test('a heading is a bold line', () => {
  assert.equal(html('# Answers to your questions\n## Three *things* ##\n#hashtag'), `${line('<b>Answers to your questions</b>')}${line('<b>Three <i>things</i></b>')}${line('#hashtag')}`);
});

test('lines that start with a hyphen or an asterisk are a list, one further in a list inside it', () => {
  const list = '<ul style="margin-top: 0; margin-bottom: 0">';
  assert.equal(html('Bring:\n- **Passport**\n* Tickets\n\nThanks'), `${line('Bring:')}${list}<li><b>Passport</b></li><li>Tickets</li></ul>${empty}${line('Thanks')}`);
  assert.equal(
    html('- Diesel\n  - colored\n  - clear\n- Gasoline'),
    `${list}<li>Diesel${list}<li>colored</li><li>clear</li></ul></li><li>Gasoline</li></ul>`,
  );
  // A hyphen without a space after it, or with nothing after it, is only a hyphen.
  assert.equal(html('-5 degrees\n-\n- '), `${line('-5 degrees')}${line('-')}${line('- ')}`);
});

test('numbered lines are a list that keeps its numbers, and only when they count on by one', () => {
  const numbered = (start = '') => `<ol${start} style="margin-top: 0; margin-bottom: 0">`;
  assert.equal(html('1. Index\n2. Premium\n3) Winter'), `${numbered()}<li>Index</li><li>Premium</li><li>Winter</li></ol>`);
  assert.equal(html('3. Third\n4. Fourth'), `${numbered(' start="3"')}<li>Third</li><li>Fourth</li></ol>`);
  assert.equal(
    html('1. Index\n   - Platts\n   - Ethanol\n2. Premium'),
    `${numbered()}<li>Index<ul style="margin-top: 0; margin-bottom: 0"><li>Platts</li><li>Ethanol</li></ul></li><li>Premium</li></ol>`,
  );
  // A date, a single numbered line, and numbers that skip or repeat would read as other numbers in a list, so they stay as typed.
  for (const text of ['16. desember kommer vi.', '16. desember\n18. desember', '1. One\n1. One again', '2026. A year']) assert.equal(html(text), asTyped(text), text);
  // Bullets right after numbers are a list of their own.
  assert.equal(html('1. One\n2. Two\n- Other'), `${numbered()}<li>One</li><li>Two</li></ol><ul style="margin-top: 0; margin-bottom: 0"><li>Other</li></ul>`);
});

test('a heading row, a row of hyphens and rows with bars are a table', () => {
  const cell = (tag: string, inside: string, align = '') =>
    `<${tag}${align ? ` align="${align}"` : ''} valign="top" style="border: 1px solid #c8c8c8; padding: 4px 8px;${align ? ` text-align: ${align};` : ''}">${inside}</${tag}>`;
  assert.equal(
    html('Prices:\n| Product | kr/l |\n|---|--:|\n| **HVO** | 15,35 |\n| Diesel |\n| a \\| b | 1 | extra |\nDone'),
    line('Prices:') +
      '<table cellspacing="0" cellpadding="0" style="border-collapse: collapse">' +
      `<tr>${cell('th', 'Product', 'left')}${cell('th', 'kr/l', 'right')}</tr>` +
      `<tr>${cell('td', '<b>HVO</b>')}${cell('td', '15,35', 'right')}</tr>` +
      `<tr>${cell('td', 'Diesel')}${cell('td', '&nbsp;', 'right')}</tr>` +
      `<tr>${cell('td', 'a | b')}${cell('td', '1', 'right')}</tr>` +
      '</table>' +
      line('Done'),
  );
  // Without bars at its ends too, and every cell with what the caller gives it.
  assert.equal(
    htmlOfBlocks(blocksOf('A | B\n- | -\n1 | 2'), { name: 'homing-text', style: 'font-size: 11pt;' }),
    '<table cellspacing="0" cellpadding="0" style="border-collapse: collapse">' +
      '<tr><th class="homing-text" align="left" valign="top" style="border: 1px solid #c8c8c8; padding: 4px 8px; text-align: left; font-size: 11pt;">A</th>' +
      '<th class="homing-text" align="left" valign="top" style="border: 1px solid #c8c8c8; padding: 4px 8px; text-align: left; font-size: 11pt;">B</th></tr>' +
      '<tr><td class="homing-text" valign="top" style="border: 1px solid #c8c8c8; padding: 4px 8px; font-size: 11pt;">1</td>' +
      '<td class="homing-text" valign="top" style="border: 1px solid #c8c8c8; padding: 4px 8px; font-size: 11pt;">2</td></tr>' +
      '</table>',
  );
  // Bars without the row of hyphens, or with one for another number of columns, are only bars.
  for (const text of ['a | b\nc | d', 'a | b\n|---|\nc | d', 'either | or']) assert.equal(html(text), asTyped(text), text);
});

test('text written as HTML is told from text that only mentions a tag', () => {
  for (const text of ['<p>Hei Sverre,</p>', 'Hi<br>there', '<table border="1" cellpadding="5">', 'Read <a href="https://acme.test">this</a>', '<B>Loud</B>']) assert.ok(writtenAsHtml(text), text);
  for (const text of ['5 < 7 and 9 > 2', 'Ana Berg <ana@acme.test>', 'Put it in a `<table>`, not a `<div>`.', '<sup>, <kbd> and <the rest>', '']) assert.ok(!writtenAsHtml(text), text);
});
