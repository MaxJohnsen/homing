// What Homing holds of a repository to search it (spec §7): the text of one commit's archive, read in
// memory and counted as it costs there, and kept for each connection on its own. A load that began
// earlier never replaces one that began later, a commit already held isn't loaded again, and that a
// repository is too large is kept until it changes, since it holds no text.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Memory, textsIn, type Texts } from '../src/repository.ts';
import { zip } from '../src/zip.ts';

/** Texts of one file, as a load gives them. */
const texts = (text: string): Texts => ({ files: [{ name: 'notes.md', text }], bytes: text.length, memory: text.length, offsets: true });

/** A load whose texts come when the test gives them. */
function later() {
  let give!: (texts: Texts) => void;
  const texts = new Promise<Texts>((resolve) => (give = resolve));
  return { read: () => texts, give };
}

test('a load that began before a push and ends after the next one is given to those who waited, never kept in its place', async () => {
  const memory = new Memory();
  const [before, after] = [later(), later()];
  const old = memory.load('ana handbook', 'c1', '"1"', before.read);
  const pushed = memory.load('ana handbook', 'c2', '"2"', after.read);
  after.give(texts('Status: done.'));
  await pushed;
  before.give(texts('Status: on track.'));
  assert.equal((await old).commit, 'c1');
  assert.equal(memory.get('ana handbook')?.commit, 'c2');
});

test('a commit already held is not loaded again, though the search asked before it was kept', async () => {
  const memory = new Memory();
  let reads = 0;
  const read = async () => {
    reads++;
    return texts('Status: on track.');
  };
  await memory.load('ana handbook', 'c1', '"1"', read);
  assert.equal((await memory.load('ana handbook', 'c1', '"1"', read)).commit, 'c1');
  assert.equal(reads, 1);
});

test('forgetting a repository while it loads keeps nothing of the load', async () => {
  const memory = new Memory();
  const load = later();
  const loading = memory.load('cara handbook', 'c1', '"1"', load.read);
  memory.forget('cara handbook');
  load.give(texts('Status: on track.'));
  await loading;
  assert.equal(memory.get('cara handbook'), undefined);
});

test('that a repository is too large is kept past ten minutes until it changes, and costs nothing in memory', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const memory = new Memory();
  await memory.load('ana monorepo', 'c1', '"1"', async () => ({ tooMuch: 'text' }));
  await memory.load('ana handbook', 'c1', '"1"', async () => texts('Status: on track.'));
  assert.deepEqual(memory.size, { memory: 'Status: on track.'.length, repositories: 2 });
  t.mock.timers.tick(11 * 60_000);
  assert.deepEqual(memory.get('ana monorepo')?.texts, { tooMuch: 'text' });
  assert.equal(memory.get('ana handbook'), undefined);
  assert.deepEqual(memory.size, { memory: 0, repositories: 1 });
});

test('text with a character outside Latin-1 counts two bytes a character in memory, as JavaScript holds it', async () => {
  const [latin, other] = ['Plain café notes.', 'Ærlig talt – en tankestrek.'];
  const held = await textsIn(await zip([['acme-handbook-84d2/a.md', latin], ['acme-handbook-84d2/b.md', other]]));
  assert.ok('files' in held);
  assert.equal(held.memory, latin.length + 2 * other.length);
  assert.equal(held.bytes, Buffer.byteLength(latin) + Buffer.byteLength(other));
});

test('an archive read in the small parts it arrived in gives what it gives whole', async () => {
  const archive = await zip(Array.from({ length: 40 }, (_, n) => [`acme-handbook-84d2/notes/${n}.md`, `# Note ${n}\n\n${'The B2 review moved. '.repeat(n * 20)}\n`]));
  const parts = Array.from({ length: Math.ceil(archive.length / 7) }, (_, n) => archive.subarray(n * 7, n * 7 + 7));
  assert.deepEqual(await textsIn(parts), await textsIn(archive));
});
