// What one choice for what runs without asking does to the tools people allowed before it (spec §7).
// Ana allowed some of her services' tools one by one, or all of a kind at once, before there was a
// choice. After the migration, every tool she allowed still runs exactly as it did, and nothing else
// does: no service has a choice yet, so her page shows the one her tools fit best, with the rest set
// apart, until she changes anything. Rows are written as the functions before it wrote them.

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdir } from 'node:fs/promises';
import { after, before, test } from 'node:test';
import type { Tool } from '../src/connectors.ts';
import { connect, withPrincipal } from '../src/db.ts';
import { choiceOf, placesFor, runsAtOnce, standingOf, type Place } from '../src/places.ts';
import { createPerson, createSpace } from '../src/spaces.ts';
import { freshDatabase, migrateAlone } from './reset.ts';

let urls: Awaited<ReturnType<typeof freshDatabase>>;
let app: ReturnType<typeof connect>, admin: ReturnType<typeof connect>;
let ana: { id: string };

/** Linear's tools, as its server listed them: three that only read, one that changes something, and one that doesn't say. */
const tool = (name: string, onlyReads: boolean): Tool => ({ name, description: null, input: {}, onlyReads, fingerprint: createHash('sha256').update(name).digest('hex') });
const tools = [tool('get_issue', true), tool('list_issues', true), tool('list_teams', true), tool('save_comment', false), tool('archive_issue', false)];
const named = (...names: string[]) => tools.filter((one) => names.includes(one.name));

/** Ana's services, by what she allowed in each before the migration. */
const services: Record<string, string> = {};

/** One of Ana's services connected in Acme by its address, as she would, with the tools she allowed there, one by one or several at once. */
async function service(name: string, allowed: { one?: string[]; reads?: string[]; changes?: string[] }) {
  return withPrincipal(app, { person: ana.id, direct: true }, async (s) => {
    const space = await createSpace(s, { name });
    const address = `https://${name.toLowerCase()}.service.test/mcp`;
    const [{ connection }] = await s.tx<{ connection: string }[]>`select connect_account('service', ${address}, '', ${address}, ${name}, '{}') as connection`;
    const [{ place }] = await s.tx<{ place: string }[]>`select add_place(${space}::uuid, ${connection}::uuid, 'service', ${address}, ${name}) as place`;
    for (const one of named(...(allowed.one ?? []))) await s.tx`select accept_tool(${place}::uuid, ${one.name}, ${one.fingerprint}, ${one.onlyReads ? 'reads' : 'changes'})`;
    for (const runs of ['reads', 'changes'] as const) {
      const all = named(...(allowed[runs] ?? []));
      if (all.length) await s.tx`select accept_tools(${place}::uuid, ${s.tx.array(all.map((one) => one.name))}::text[], ${s.tx.array(all.map((one) => one.fingerprint))}::text[], ${runs})`;
    }
    services[name] = place;
  });
}

const placeOf = async (name: string): Promise<Place> => (await withPrincipal(app, { person: ana.id }, (s) => placesFor(s, undefined, services[name])))[0];

before(async () => {
  const next = (await readdir('migrations')).find((file) => /^\d{4}_unasked\.sql$/.test(file))!;
  urls = await freshDatabase('unasked', { before: next });
  app = connect(urls.app);
  admin = connect(urls.admin);
  ana = await createPerson(admin, 'Ana');
  await service('Nothing', {});
  await service('One', { one: ['get_issue'] });
  await service('Reads', { reads: ['get_issue', 'list_issues', 'list_teams'], one: ['save_comment'] });
  await service('All', { reads: ['get_issue', 'list_issues', 'list_teams'], changes: ['save_comment', 'archive_issue'] });
  await migrateAlone(urls.admin, urls.app, urls.auth);
});

after(async () => {
  await app.end();
  await admin.end();
});

test('every tool Ana allowed before still runs, nothing else does, and no service has a choice yet', async () => {
  const allowed: Record<string, string[]> = { Nothing: [], One: ['get_issue'], Reads: ['get_issue', 'list_issues', 'list_teams', 'save_comment'], All: tools.map((one) => one.name) };
  for (const [name, runs] of Object.entries(allowed)) {
    const place = await placeOf(name);
    assert.deepEqual([place.unasked, place.later, place.asksFirst, place.noticed], [null, false, [], []], name);
    assert.deepEqual(tools.filter((one) => runsAtOnce(place, one)).map((one) => one.name), runs, name);
  }
});

test('her page shows the choice her tools fit best, with the rest set apart', async () => {
  const apart = (place: Place) => tools.filter((one) => standingOf(place, one, choiceOf(place, tools)).apart).map((one) => one.name);
  const nothing = await placeOf('Nothing');
  assert.deepEqual([choiceOf(nothing, tools), apart(nothing)], ['nothing', []]);
  const one = await placeOf('One');
  assert.deepEqual([choiceOf(one, tools), apart(one)], ['nothing', ['get_issue']]);
  const reads = await placeOf('Reads');
  assert.deepEqual([choiceOf(reads, tools), apart(reads)], ['reads', ['save_comment']]);
  const all = await placeOf('All');
  assert.deepEqual([choiceOf(all, tools), apart(all)], ['everything', []]);
  // None of them says a tool changed or was added.
  for (const place of [nothing, one, reads, all]) assert.ok(tools.every((listed) => standingOf(place, listed).why === null));
});

test('a choice of what only reads takes only tools the server marks so, and nothing takes no tool', async () => {
  const place = services.Reads;
  const choose = (choice: string, chosen: Tool[]) => withPrincipal(app, { person: ana.id, direct: true }, (s) => s.tx`
    select choose_tools(${place}::uuid, ${choice}, ${s.tx.array(chosen.map((one) => one.name))}::text[], ${s.tx.array(chosen.map((one) => one.fingerprint))}::text[], ${s.tx.array(chosen.map((one) => one.onlyReads))}::boolean[])
  `);
  // An unmarked tool given as one that changes something, or one that changes something given as marked.
  await assert.rejects(choose('reads', named('get_issue', 'archive_issue')), { code: '23514' });
  await assert.rejects(choose('nothing', named('get_issue')), { code: '23514' });
  const before = await placeOf('Reads');
  assert.deepEqual([before.unasked, before.accepted.length], [null, 4]);
  await choose('reads', named('get_issue', 'list_issues', 'list_teams'));
  const after = await placeOf('Reads');
  assert.equal(after.unasked, 'reads');
  assert.deepEqual(tools.filter((one) => runsAtOnce(after, one)).map((one) => one.name), ['get_issue', 'list_issues', 'list_teams']);
});
