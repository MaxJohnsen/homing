// The start of a tool's description that people see before they run it (toolSaid in src/places.ts):
// its first line, and when that's long, whole sentences or else whole words, never half a word.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { toolSaid } from '../src/places.ts';

const said = (description: string | null = null) => toolSaid({ description });

test('a short description shows whole, by its first line, on one line', () => {
  assert.equal(said('Create or update an issue in a team.'), 'Create or update an issue in a team.');
  assert.equal(said('\n  Retrieve an issue\tby its identifier\n\nArgs:\n  id: the issue'), 'Retrieve an issue by its identifier');
  assert.equal(said(), '');
  assert.equal(said('x'.repeat(200)), 'x'.repeat(200));
});

test('a long description ends with the last sentence that fits', () => {
  const first = 'Sends a document’s current version to be signed with BankID through eSigner, as «Send til signering» on its page (/dokumenter/<id>) does.';
  assert.equal(said(`${first} Called without confirmed, it sends nothing and answers a preview of what it would send, and to whom.`), first);
  // Two sentences fit, the third doesn't, and a period inside a number or a name ends nothing.
  const two = `Lists invoices over 3.5 million from acme.no. ${'Each has its lines. '.repeat(6).trim()}`;
  assert.equal(said(`${two} ${'And this one is far too long to fit, since it goes on and on. '.repeat(3)}`), two);
  // One that ends exactly at 200 characters fits.
  const exact = `${'a'.repeat(199)}.`;
  assert.equal(said(`${exact} More.`), exact);
});

test('a first sentence too long to fit ends with its last whole word and an ellipsis', () => {
  const words = 'Sends the current version of a document to everyone who signs it';
  const long = `${words} ${'and then some more '.repeat(12)}`;
  const shown = said(long);
  assert.ok(shown.endsWith('…') && shown.length <= 201, shown);
  assert.ok(long.startsWith(shown.slice(0, -1)) && long[shown.length - 1] === ' ', 'it ends between two words');
  // One word longer than fits has no word to end with, so it's cut where it must be.
  assert.equal(said('x'.repeat(300)), `${'x'.repeat(200)}…`);
});
