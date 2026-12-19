// Connecting once (spec §7): Ana connects an account from Connections, her own list, and chooses the
// spaces her assistant uses it in. She connects Linear from Homing's list without choosing a space,
// then uses it in Acme and Website, and her assistant reaches it in both, while Cara, her colleague
// in Acme, and Ben at Beta learn nothing. Used in no space, it reaches nothing. Started in Acme, it's
// used there at once. Her mailbox goes into another space without signing in again, and brings its
// calendar once Homing acts for her, wherever it's used. Removing it from one space leaves it in the
// others; disconnecting it stops it everywhere. She connects a second account at Linear, told apart by
// its name, with its own tools and spaces, and renames each, which every space shows. Homing's list
// says where she'll sign in, and when the server names another page, she sees that host before she
// goes. What needs her waits for her, and nobody else. Microsoft and Linear are stand-ins, and
// Linear's entry in Homing's list points at the stand-in.

import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { catalog, type Catalog } from '../src/catalog.ts';
import { accessToken, ConnectionUnusable } from '../src/connections.ts';
import { connectorsFor } from '../src/connectors.ts';
import { authDatabaseUrl } from '../src/db.ts';
import { developmentSecret, startServer, type Homing } from '../src/server.ts';
import { addMember, createSpace } from '../src/spaces.ts';
import { vault } from '../src/vault.ts';
import { Assistant, testAssistants } from './assistant.ts';
import { admin, as, db, member, type Member, placesOf } from './helpers.ts';
import { MicrosoftStandIn, type Account } from './microsoft.ts';
import { inTestDatabase } from './reset.ts';
import { guardFor, ServiceStandIn } from './service.ts';

let microsoft: MicrosoftStandIn;
let linear: ServiceStandIn;
let homing: Homing;
const guard = guardFor(() => [linear]);
let n = 0;

/** Homing's list, with Linear's entry at the stand-in, as probing it would have found it. */
const listing = (): Catalog => ({
  ...catalog,
  entries: catalog.entries.map((entry) => (entry.id === 'linear' ? { ...entry, mcp: linear.address, signIn: linear.host, client: 'metadata-document' as const } : entry)),
});

before(async () => {
  microsoft = await new MicrosoftStandIn().start();
  linear = await new ServiceStandIn('linear.service.test').start();
  homing = await startServer(db, {
    port: 0, host: '127.0.0.1', authDatabase: inTestDatabase(authDatabaseUrl), microsoft: microsoft.settings(), guard, catalog: listing(), ...testAssistants,
  });
});

after(async () => {
  await homing.close();
  await Promise.all([microsoft.close(), linear.close()]);
});

beforeEach(() => {
  linear.reset();
  linear.tools = [
    { name: 'get_issue', description: 'Retrieve an issue', onlyReads: true },
    { name: 'save_comment', description: 'Comment on an issue', onlyReads: false },
  ];
});

/** A work account in Acme's directory, a new one each time. */
const work = (who: string): Account => ({ tenant: '7d2b1c9e-0000-4000-8000-0000000ac3e0', oid: crypto.randomUUID(), address: `${who.toLowerCase()}.${++n}@acme.test`, name: `${who} Berg` });

/** Ana and Cara in Acme, Ana's Website beside it, and Ben at Beta. */
async function world() {
  const [ana, cara, ben] = [await member(homing.url, 'Ana'), await member(homing.url, 'Cara'), await member(homing.url, 'Ben')];
  const acme = await as({ person: ana.id, direct: true }, async (s) => {
    const acme = await createSpace(s, { name: 'Acme' });
    await addMember(s, acme, cara.id);
    return acme;
  });
  const website = await as({ person: ana.id, direct: true }, (s) => createSpace(s, { name: 'Website' }));
  const beta = await as({ person: ben.id, direct: true }, (s) => createSpace(s, { name: 'Beta' }));
  return { ana, cara, ben, acme, website, beta };
}

/** Starting to connect, as the app asks: where to sign in, or why not. */
async function start(who: Member, body: Record<string, unknown>) {
  const started = await who.browser.json('/api/connections/start', body);
  assert.equal(started.status, 200, JSON.stringify(started.body));
  return started.body as { url: string; signInAt: string; server: string | null; asListed: boolean };
}

/** The system sends the browser back; Homing answers with where to land. */
async function back(who: Member, callback: string) {
  const url = new URL(callback);
  const answer = await who.browser.fetch(url.pathname + url.search);
  assert.equal(answer.status, 302);
  return answer.headers.get('location')!;
}

/** The connection a landing names, on its page or where it's used. */
const named = (to: string) => /^\/connections\/([0-9a-f-]{36})/.exec(to)?.[1] ?? assert.fail(`no connection in ${to}`);

/** Ana connects Linear from Homing's list, signing in on its own page, and lands where Homing sends her. */
async function connectLinear(who: Member, body: Record<string, unknown> = {}) {
  const started = await start(who, { entry: 'linear', ...body });
  assert.deepEqual([started.signInAt, started.server, started.asListed], [linear.host, 'linear.service.test/mcp', true]);
  return back(who, await linear.signIn(started.url));
}

const page = async (who: Member, connection: string) => who.browser.json(`/api/connections/${connection}`);
const usedIn = async (who: Member, connection: string) => ((await page(who, connection)).body.spaces as { id: string }[]).map((space) => space.id).sort();
const use = (who: Member, connection: string, spaces: string[]) => who.browser.json(`/api/connections/${connection}/spaces`, { spaces });

/** Each person's assistant, connected once. */
const connected = new Map<string, Assistant>();

/** What the person's assistant is told in a space. */
async function contextIn(who: Member, space: string) {
  let assistant = connected.get(who.id);
  if (!assistant) {
    assistant = new Assistant(homing.url);
    await assistant.connect(who.browser);
    connected.set(who.id, assistant);
  }
  const claude = await assistant.open();
  const said = (await claude.call('context', { request: 'What’s the status on B2?', space: `space:${space}` })).text;
  await claude.close();
  return said;
}

test('Ana connects Linear from Homing’s list without choosing a space, then uses it in Acme and Website, and her assistant reaches it in both, while Cara in Acme and Ben at Beta learn nothing', async () => {
  const { ana, cara, ben, acme, website, beta } = await world();
  // Linear is listed, with where she'll sign in and through which server, and nothing of hers yet.
  const listed = (await ana.browser.json('/api/catalog')).body;
  const entry = listed.entries.find((one: { id: string }) => one.id === 'linear');
  assert.deepEqual([entry.connector, entry.servers, entry.yours], ['service', [{ region: null, server: 'linear.service.test/mcp', signIn: linear.host }], []]);

  const to = await connectLinear(ana);
  const connection = named(to);
  // Connected, it asks where her assistant should use it.
  assert.equal(to, `/connections/${connection}/where`);
  const connected = (await page(ana, connection)).body;
  assert.deepEqual([connected.name, connected.server, connected.entry, connected.kind, connected.spaces, connected.parts], ['Linear', 'linear.service.test/mcp', { id: 'linear', name: 'Linear', mark: 'linear' }, 'projects', [], []]);

  assert.equal((await use(ana, connection, [acme, website])).status, 200);
  assert.deepEqual(await usedIn(ana, connection), [acme, website].sort());
  for (const space of [acme, website]) assert.match(await contextIn(ana, space), /The user's service "Linear" in (Acme|Website) .*is connected to Homing/);
  // Homing's list now says it's hers, and where it's used.
  const yours = (await ana.browser.json(`/api/catalog?space=${website}`)).body.entries.find((one: { id: string }) => one.id === 'linear').yours;
  assert.deepEqual(yours, [{ id: connection, provider: 'service', name: 'Linear', address: 'linear.service.test/mcp', needs: null, used: true }]);

  // Cara, in Acme with her, and Ben, at Beta, find nothing of it: not by its id, in Homing's list, among what waits, or in context.
  for (const [someone, space] of [[cara, acme], [ben, beta]] as const) {
    const theirs = await page(someone, connection);
    const nothing = await page(someone, crypto.randomUUID());
    assert.deepEqual([theirs.status, theirs.body], [nothing.status, nothing.body]);
    assert.equal(theirs.status, 404);
    const seen = JSON.stringify([(await someone.browser.json('/api/catalog')).body, (await someone.browser.json('/api/connections')).body, (await someone.browser.json('/api/waiting')).body]);
    assert.ok(!seen.includes(connection));
    assert.doesNotMatch(await contextIn(someone, space), /Linear/);
  }
});

test('a connection used in no space reaches nothing until Ana uses it in one', async () => {
  const { ana, acme } = await world();
  const connection = named(await connectLinear(ana));
  // Her assistant finds no place of it anywhere.
  const places = async () => (await admin`select count(*)::int as count from places where connection_id = ${connection} and removed_at is null`)[0].count;
  assert.equal(await places(), 0);
  assert.doesNotMatch(await contextIn(ana, acme), /Linear/);
  // It's hers all the same, listed under Linear, used nowhere.
  const [mine] = (await ana.browser.json('/api/connections')).body.connections;
  assert.deepEqual([mine.id, mine.entry.id, mine.kind, mine.places], [connection, 'linear', 'projects', []]);

  assert.equal((await use(ana, connection, [acme])).status, 200);
  assert.equal(await places(), 1);
  assert.match(await contextIn(ana, acme), /The user's service "Linear" in Acme .*is connected to Homing/);
  // Using it there again changes nothing.
  assert.equal((await use(ana, connection, [acme])).status, 200);
  assert.equal(await places(), 1);
});

test('starting in Acme uses the connection there at once', async () => {
  const { ana, acme } = await world();
  assert.equal(await connectLinear(ana, { space: acme }), `/spaces/${acme}/connections?connection=connected`);
  const [mine] = (await ana.browser.json('/api/connections')).body.connections;
  assert.deepEqual(await usedIn(ana, mine.id), [acme]);
});

test('the space a sign-in comes back naming is never where it’s used: only the one it started in', async () => {
  const { ana, acme } = await world();
  const account = work('Ana');
  const started = await start(ana, { entry: 'microsoft-365', space: acme });
  const callback = new URL(microsoft.signIn(started.url, account));
  callback.searchParams.set('space', ana.personalSpaceId);
  assert.equal(await back(ana, callback.toString()), `/spaces/${acme}/connections?connection=connected`);
  const [mine] = (await ana.browser.json('/api/connections')).body.connections;
  assert.deepEqual(await usedIn(ana, mine.id), [acme]);
});

test('using her mailbox in another space needs no signing in, and brings its calendar once Homing acts for her', async () => {
  const { ana, cara, acme, website } = await world();
  const account = work('Ana');
  // Microsoft 365, from Homing's list, in Acme, only reading.
  const started = await start(ana, { entry: 'microsoft-365', space: acme });
  assert.deepEqual([started.server, started.asListed], [null, true]);
  assert.equal(await back(ana, microsoft.signIn(started.url, account)), `/spaces/${acme}/connections?connection=connected`);
  const [{ id: connection }] = (await ana.browser.json('/api/connections')).body.connections;

  const asked = () => microsoft.asked.codes + microsoft.asked.graph + microsoft.asked.refreshes;
  const before = asked();
  assert.equal((await use(ana, connection, [ana.personalSpaceId])).status, 200);
  assert.equal(asked(), before, 'Microsoft wasn’t asked anything');
  const kinds = async () => (await page(ana, connection)).body.spaces.map((space: { places: { kind: string }[] }) => space.places.map((place) => place.kind).join(' '));
  assert.deepEqual(await kinds(), ['mailbox', 'mailbox']);

  // She lets Homing act for her from its page, which signs in again for the same account, and lands back there.
  const acting = await start(ana, { again: connection, act: true });
  assert.match(new URL(acting.url).searchParams.get('scope') ?? '', /Calendars\.ReadWrite/);
  assert.equal(await back(ana, microsoft.signIn(acting.url, account)), `/connections/${connection}?connection=connected`);
  assert.deepEqual(await kinds(), ['mailbox calendar', 'mailbox calendar']);
  // In a space she adds it to now, the calendar comes with the mailbox, still without signing in.
  const now = asked();
  assert.equal((await use(ana, connection, [website])).status, 200);
  assert.equal(asked(), now);
  const shown = (await page(ana, connection)).body;
  // Where it's used, in the order of her spaces, each with what's used there.
  assert.deepEqual(shown.spaces.map((space: { name: string; personal: boolean; places: { kind: string }[] }) => [space.personal ? 'her personal space' : space.name, space.places.map((place) => place.kind)]), [
    ['her personal space', ['mailbox', 'calendar']],
    ['Acme', ['mailbox', 'calendar']],
    ['Website', ['mailbox', 'calendar']],
  ]);
  // Its parts, each through one of its places, as one account: the mailbox, then the calendar, both allowed.
  assert.deepEqual(shown.parts.map((part: { kind: string; allowed: boolean }) => [part.kind, part.allowed]), [['mailbox', true], ['calendar', true]]);
  const [mailbox] = shown.parts;
  assert.ok(shown.spaces.some((space: { places: { id: string }[] }) => space.places.some((place) => place.id === mailbox.via)));
  // What Homing did through it lately, in any space she can open, newest first.
  const places = await admin<{ id: string; spaceId: string }[]>`select id, space_id from places where connection_id = ${connection} and kind = 'mailbox' order by added_at`;
  for (const [at, place] of places.entries()) {
    await admin`
      insert into connection_uses (connection_id, place_id, space_id, private_to, operation, agent, item, used_at)
      values (${connection}, ${place.id}, ${place.spaceId}, ${ana.id}, 'mail.move', 'Claude', ${`AAk${at}`}, now() - make_interval(mins => ${10 - at}))
    `;
  }
  const done = (await page(ana, connection)).body.parts[0].done as { at: string }[];
  assert.equal(done.length, 3);
  assert.deepEqual(done.map((one) => one.at), done.map((one) => one.at).toSorted().reverse());
  // Nobody else gets its page.
  assert.equal((await page(cara, connection)).status, 404);
});

test('removing a connection from Acme leaves it in Website, and disconnecting it stops it everywhere at once', async () => {
  const { ana, acme, website } = await world();
  const connection = named(await connectLinear(ana));
  await use(ana, connection, [acme, website]);

  assert.equal((await ana.browser.json(`/api/connections/${connection}/spaces/${acme}/remove`, {})).status, 200);
  assert.deepEqual(await usedIn(ana, connection), [website]);
  assert.doesNotMatch(await contextIn(ana, acme), /Linear/);
  assert.match(await contextIn(ana, website), /The user's service "Linear" in Website/);
  // Removing it where it isn't used finds nothing to remove.
  assert.equal((await ana.browser.json(`/api/connections/${connection}/spaces/${acme}/remove`, {})).status, 404);

  assert.equal((await ana.browser.json(`/api/connections/${connection}/disconnect`, {})).status, 200);
  assert.equal((await page(ana, connection)).status, 404);
  assert.deepEqual((await ana.browser.json('/api/connections')).body.connections, []);
  assert.doesNotMatch(await contextIn(ana, website), /Linear/);
  const broker = { sql: db, vault: vault(developmentSecret), connectors: connectorsFor({}) };
  await assert.rejects(accessToken(broker, ana.id, connection), (error) => error instanceof ConnectionUnusable && error.reason === 'gone');
  assert.equal((await admin`select count(*)::int as count from credentials where connection_id = ${connection}`)[0].count, 0);
  assert.equal((await ana.browser.json(`/api/connections/${connection}/disconnect`, {})).status, 404);
});

test('Ana connects a second account at Linear, and each keeps its own name, tools and spaces', async () => {
  const { ana, acme, website } = await world();
  const first = named(await connectLinear(ana));
  // Starting Linear again offers hers there first.
  const again = await ana.browser.json('/api/connections/start', { entry: 'linear' });
  assert.deepEqual([again.status, again.body], [200, { existing: [{ id: first, name: 'Linear', address: 'linear.service.test/mcp' }] }]);
  // Connecting another is another account, by a name that tells it apart.
  const second = named(await connectLinear(ana, { another: true }));
  assert.notEqual(second, first);
  const rows = await admin<{ id: string; tenant: string; account: string; name: string }[]>`select id, tenant, account, name from connections where person_id = ${ana.id} and revoked_at is null order by connected_at`;
  assert.deepEqual(rows.map((row) => [row.id, row.tenant, row.name]), [[first, linear.address, 'Linear'], [second, linear.address, 'Linear 2']]);
  assert.equal(rows[0].account, '');
  assert.match(rows[1].account, /^[\w-]{16}$/);
  // Homing's list has both under Linear.
  const listed = (await ana.browser.json('/api/catalog')).body.entries.find((one: { id: string }) => one.id === 'linear');
  assert.deepEqual(listed.yours.map((one: { id: string }) => one.id), [first, second]);

  // Each has its own name, which must differ from the other's.
  const rename = (connection: string, name: string) => ana.browser.json(`/api/connections/${connection}/name`, { name });
  assert.equal((await rename(first, 'Acme’s Linear')).status, 200);
  assert.equal((await rename(second, 'Northwind’s Linear')).status, 200);
  const taken = await rename(second, 'Acme’s Linear');
  assert.deepEqual([taken.status, taken.body.field], [409, 'name']);

  // Each is used in its own space, and has its own tools.
  await use(ana, first, [acme]);
  await use(ana, second, [website]);
  assert.deepEqual([await usedIn(ana, first), await usedIn(ana, second)], [[acme], [website]]);
  const via = async (connection: string) => (await page(ana, connection)).body.parts[0].via as string;
  const [acmes, northwinds] = [await via(first), await via(second)];
  const tools = (await ana.browser.json(`/api/places/${acmes}/tools`)).body.tools as { name: string; fingerprint: string; runs: string | null }[];
  const getIssue = tools.find((tool) => tool.name === 'get_issue')!;
  assert.equal((await ana.browser.json(`/api/places/${acmes}/tools`, { tool: 'get_issue', fingerprint: getIssue.fingerprint, runs: 'reads' })).status, 200);
  const runs = async (place: string) => ((await ana.browser.json(`/api/places/${place}/tools`)).body.tools as { name: string; runs: string | null }[]).find((tool) => tool.name === 'get_issue')?.runs;
  assert.deepEqual([await runs(acmes), await runs(northwinds)], ['reads', null]);

  // Signing in again is always for one of them, which it keeps.
  const signedIn = await start(ana, { again: second });
  assert.equal(signedIn.server, 'linear.service.test/mcp');
  assert.equal(await back(ana, await linear.signIn(signedIn.url)), `/connections/${second}?connection=connected`);
  assert.equal((await admin`select count(*)::int as count from connections where person_id = ${ana.id} and revoked_at is null`)[0].count, 2);
  assert.equal((await page(ana, second)).body.name, 'Northwind’s Linear');
});

test('Ana renames her Linear, and every space shows the new name', async () => {
  const { ana, acme, website } = await world();
  const connection = named(await connectLinear(ana));
  await use(ana, connection, [acme, website]);
  const renamed = await ana.browser.json(`/api/connections/${connection}/name`, { name: 'Acme’s Linear' });
  assert.equal(renamed.status, 200);
  for (const space of [acme, website]) {
    const [place] = (await placesOf(ana, space));
    assert.equal(place.name, 'Acme’s Linear');
    assert.match(await contextIn(ana, space), /The user's service "Acme’s Linear" in /);
  }
  // A name is on one line, and not too long, and a system's own account goes by the system's name for it.
  for (const name of ['', 'Two\nlines', 'x'.repeat(81)]) assert.equal((await ana.browser.json(`/api/connections/${connection}/name`, { name })).status, 400, name);
  const account = work('Ana');
  await back(ana, microsoft.signIn((await start(ana, { entry: 'microsoft-365' })).url, account));
  const mailbox = (await ana.browser.json('/api/connections')).body.connections.find((one: { provider: string }) => one.provider === 'microsoft');
  assert.equal((await ana.browser.json(`/api/connections/${mailbox.id}/name`, { name: 'Work' })).status, 409);
});

test('choosing to let Homing act as she connects asks Microsoft for it once, and allowed less, connects nothing', async () => {
  const { ana } = await world();
  const account = work('Ana');
  const reading = 'openid profile email offline_access User.Read Mail.Read';
  // Only reading, unless she chooses otherwise.
  assert.equal(new URL((await start(ana, { entry: 'microsoft-365' })).url).searchParams.get('scope'), reading);
  const asking = await start(ana, { entry: 'microsoft-365', act: true });
  assert.equal(new URL(asking.url).searchParams.get('scope'), `${reading} Mail.ReadWrite Mail.Send Calendars.ReadWrite`);
  // Her organization allows only reading: nothing is connected, and she's back where she started.
  assert.equal(await back(ana, microsoft.signIn(asking.url, account, { only: reading.split(' ') })), '/connections/add/microsoft-365?connection=not-allowed');
  assert.deepEqual((await ana.browser.json('/api/connections')).body.connections, []);
  // Allowed, it's connected acting, in one sign-in, with its calendar wherever it's used.
  const to = await back(ana, microsoft.signIn((await start(ana, { entry: 'microsoft-365', act: true })).url, account));
  const connection = named(to);
  assert.equal(to, `/connections/${connection}/where`);
  assert.equal((await page(ana, connection)).body.acting, true);
  await use(ana, connection, [ana.personalSpaceId]);
  assert.deepEqual((await page(ana, connection)).body.parts.map((part: { kind: string }) => part.kind), ['mailbox', 'calendar']);
});

test('a listed service whose server names another sign-in page than Homing’s list has isn’t opened until Ana has seen its host', async () => {
  const { ana } = await world();
  linear.signInPage = 'https://auth.service.test/authorize';
  const started = await start(ana, { entry: 'linear' });
  assert.deepEqual([started.signInAt, started.asListed, new URL(started.url).host], ['auth.service.test', false, 'auth.service.test']);
  // Having seen it, she goes there, and it connects.
  const to = await back(ana, await linear.signIn(started.url));
  assert.equal(to, `/connections/${named(to)}/where`);
  // By its address, nothing is listed to compare with, so she always sees the host first; an address in Homing's list opens its entry instead.
  const listed = await ana.browser.json('/api/connections/start', { address: `${linear.address}/`, name: 'Acme’s Linear' });
  assert.deepEqual(listed.body, { entry: { id: 'linear', name: 'Linear' } });
});

test('on a Homing without Microsoft set up, Homing’s list has no Microsoft 365, and starting it is refused', async () => {
  const plain = await startServer(db, { port: 0, host: '127.0.0.1', authDatabase: inTestDatabase(authDatabaseUrl), microsoft: null, google: null, guard, catalog: listing(), logRequests: false });
  try {
    const [dan, eve] = [await member(plain.url, 'Dan'), await member(plain.url, 'Eve')];
    await admin`update people set instance_admin = true where id = ${dan.id}`;
    const forDan = (await dan.browser.json('/api/catalog')).body;
    const forEve = (await eve.browser.json('/api/catalog')).body;
    for (const listed of [forDan, forEve]) {
      const ids = listed.entries.map((entry: { id: string }) => entry.id);
      // Slack needs nothing set up, since each person sets up its app.
      assert.deepEqual(['microsoft-365', 'slack', 'github'].filter((id) => ids.includes(id)), ['slack']);
      assert.ok(ids.includes('linear'));
      assert.ok(!listed.starts.includes('microsoft-365'));
    }
    // Whoever looks after Homing is told which show once it's set up for them; nobody else is offered anything that can't work.
    assert.deepEqual([forDan.notSetUp, forEve.notSetUp], [['Microsoft 365', 'Google', 'Asana', 'GitHub'], []]);
    const started = await eve.browser.json('/api/connections/start', { entry: 'microsoft-365' });
    assert.deepEqual([started.status, started.body], [404, { message: 'That service isn’t one this Homing connects.' }]);
  } finally {
    await plain.close();
  }
});

test('a connection Microsoft stopped letting Homing into shows among what waits for Ana, and nobody else’s does', async () => {
  const { ana, cara, acme } = await world();
  const account = work('Ana');
  const waiting = async (who: Member) => (await who.browser.json('/api/waiting')).body.connections as { id: string; needs: string; service: string }[];
  await back(ana, microsoft.signIn((await start(ana, { entry: 'microsoft-365', space: acme, act: true })).url, account));
  const [{ id: connection }] = (await ana.browser.json('/api/connections')).body.connections;
  assert.deepEqual(await waiting(ana), []);

  // Her organization withdraws acting, and signing in again keeps only reading: the calendar it brought stays, unused until she allows acting again.
  microsoft.withdraw(account, ['Mail.ReadWrite', 'Mail.Send', 'Calendars.ReadWrite']);
  await back(ana, microsoft.signIn((await start(ana, { again: connection })).url, account, { only: ['openid', 'profile', 'email', 'offline_access', 'User.Read', 'Mail.Read'] }));
  assert.deepEqual((await waiting(ana)).map((one) => [one.id, one.needs]), [[connection, 'acting']]);

  // Then Microsoft stops letting Homing in.
  microsoft.refuse(account);
  await admin`update credentials set access_expires_at = now() - interval '1 minute' where connection_id = ${connection}`;
  await assert.rejects(accessToken({ sql: db, vault: vault(developmentSecret), connectors: connectorsFor({ microsoft: microsoft.settings() }) }, ana.id, connection), ConnectionUnusable);
  assert.deepEqual((await waiting(ana)).map((one) => [one.id, one.needs, one.service]), [[connection, 'sign in', 'Microsoft 365']]);
  assert.equal((await ana.browser.json('/api/connections')).body.connections[0].needs, 'sign in');
  // Cara, in Acme where it's used, has nothing waiting of it.
  assert.deepEqual(await waiting(cara), []);
  microsoft.allow(account);
});
