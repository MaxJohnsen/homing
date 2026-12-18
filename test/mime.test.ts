// The MIME Homing writes for a system that takes an email whole, as Gmail does (RFC 5322, RFC 2045
// to 2047, RFC 2231). Whatever a name, a subject or a file's name holds, it reads back as it was and
// never ends a header or starts another; every line stays within RFC 5322's lengths, and everything
// is 7-bit. Read back the way Gmail's stand-in parses what it's sent.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mimeOf, NotWritable, type Written } from '../src/mime.ts';
import { decodedWords, emailOfMime, entityOf, headerIn } from './google.ts';

const email = (more: Partial<Written> = {}): Written => ({
  from: { name: 'Ana Berg', address: 'ana@acme.test' },
  to: [{ name: null, address: 'ben@beta.test' }],
  cc: [],
  bcc: [],
  subject: 'Lunch',
  date: new Date('2026-12-17T10:00:00Z'),
  messageId: '<a1b2@acme.test>',
  text: 'Hi Ben,\n\nLunch?',
  html: '<p>Hi Ben,</p><p>Lunch?</p>',
  files: [],
  ...more,
});

/** The header names of an email as written, in order. */
const namesOf = (raw: string) => entityOf(raw).headers.map((one) => one.name);

test('a name, a subject and a file’s name that try to add a header read back as written, on one line, and add none', () => {
  const sneaky = 'Gunnar\r\nBcc: spy@evil.test';
  const raw = mimeOf(email({
    to: [{ name: sneaky, address: 'gunnar@northwind.test' }],
    subject: `Budget\r\nBcc: spy@evil.test\nX-Priority: 1`,
    files: [{ type: 'text/plain', name: 'notes.txt\r\nContent-Type: text/html', bytes: Buffer.from('notes') }],
  }));
  assert.deepEqual(namesOf(raw), ['MIME-Version', 'Date', 'Message-ID', 'Subject', 'From', 'To', 'Content-Type']);
  const parsed = emailOfMime(entityOf(raw));
  assert.deepEqual(parsed.to, [{ name: 'Gunnar Bcc: spy@evil.test', address: 'gunnar@northwind.test' }]);
  assert.equal(parsed.subject, 'Budget Bcc: spy@evil.test X-Priority: 1');
  assert.deepEqual(parsed.bcc, []);
  assert.deepEqual(parsed.attachments!.map((one) => [one.name, one.type]), [['notes.txt Content-Type: text/html', 'text/plain']]);
  // An address can't hold anything but itself.
  assert.throws(() => mimeOf(email({ to: [{ name: null, address: 'ben@beta.test>\r\nBcc: spy@evil.test' }] })), NotWritable);
  assert.throws(() => mimeOf(email({ messageId: '<a@b>\r\nBcc: spy@evil.test' })), NotWritable);
});

test('names, subjects and file names in any script read back as written, as encoded words, and every line is 7-bit and short', () => {
  const subject = `Budsjett for 2027: ${'ærlig talt, '.repeat(12)}🎉`;
  const raw = mimeOf(email({
    from: { name: 'Bjørn Ødegård', address: 'bjorn@fjord.test' },
    to: [{ name: '"Lie, Gunnar" \\ Northwind', address: 'gunnar@northwind.test' }, { name: '王小明', address: 'xiaoming@xn--fiqs8s.test' }],
    subject,
    text: `${'Linje med æøå og en lang tekst uten pause '.repeat(10)}\nslutt `,
    html: `<p>${'a'.repeat(2000)}</p>`,
    files: [
      { type: 'application/pdf', name: `Kontrakt ${'særvilkår '.repeat(30)}.pdf`, bytes: Buffer.alloc(5000, 7) },
      { type: 'image/png', name: 'logo.png', bytes: Buffer.from('png'), inline: 'signature1.abc@homing' },
    ],
  }));
  assert.ok(/^[\x00-\x7f]*$/.test(raw), 'every byte is 7-bit');
  assert.ok(raw.split('\r\n').every((line) => line.length <= 998), 'no line is longer than RFC 5322 allows');
  assert.ok(raw.split('\r\n').filter((line) => line.length > 78).length === 0, 'nor longer than it asks');
  const parsed = emailOfMime(entityOf(raw));
  assert.equal(parsed.subject, subject);
  assert.deepEqual(parsed.from, { name: 'Bjørn Ødegård', address: 'bjorn@fjord.test' });
  assert.deepEqual(parsed.to, [{ name: '"Lie, Gunnar" \\ Northwind', address: 'gunnar@northwind.test' }, { name: '王小明', address: 'xiaoming@xn--fiqs8s.test' }]);
  // A space at the end of a line goes as it is, encoded so nothing on the way takes it off.
  assert.equal(parsed.text, `${'Linje med æøå og en lang tekst uten pause '.repeat(10)}\r\nslutt `);
  assert.equal(parsed.html, `<p>${'a'.repeat(2000)}</p>`);
  assert.deepEqual(parsed.attachments!.map((one) => [one.name, one.type, one.contentId ?? null, Buffer.from(one.content!).length]), [
    ['logo.png', 'image/png', 'signature1.abc@homing', 3],
    [`Kontrakt ${'særvilkår '.repeat(30)}.pdf`, 'application/pdf', null, 5000],
  ]);
  assert.equal(decodedWords(headerIn(entityOf(raw).headers, 'Subject')!), subject);
});

test('a reply names the email it answers and those before it, and nothing that isn’t a message id', () => {
  const raw = mimeOf(email({ inReplyTo: '<b@northwind.test>', references: ['<a@northwind.test>', 'not an id', '<b@northwind.test>'] }));
  const { headers } = entityOf(raw);
  assert.equal(headerIn(headers, 'In-Reply-To'), '<b@northwind.test>');
  assert.equal(headerIn(headers, 'References'), '<a@northwind.test> <b@northwind.test>');
});

test('an email attached whole goes as an email when it’s 7-bit with short lines, and as a file otherwise', () => {
  const attached = 'From: gunnar@northwind.test\nSubject: Old\n\nHello';
  const raw = mimeOf(email({ files: [{ type: 'message/rfc822', name: 'Old.eml', bytes: Buffer.from(attached) }, { type: 'message/rfc822', name: 'Wide.eml', bytes: Buffer.from(`Subject: x\n\n${'y'.repeat(1200)}`) }] }));
  const parts = entityOf(raw).parts!.slice(1);
  assert.deepEqual(parts.map((one) => [one.mimeType, headerIn(one.headers, 'Content-Transfer-Encoding')]), [['message/rfc822', '7bit'], ['application/octet-stream', 'base64']]);
  assert.equal(parts[0].bytes!.toString('latin1'), attached.replace(/\n/g, '\r\n'));
});
