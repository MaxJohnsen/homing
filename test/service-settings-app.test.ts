// A service whose authorization server takes only a client registered there by hand, such as
// Asana's (spec §7): no client metadata document and no registering. Whoever runs this Homing
// registers one in the service's developer console and gives it in the settings, and Homing signs
// everyone in there as that client. Ana connects Asana from Homing's list, her assistant lists its
// tools, and an hour on it still does. The client's secret comes from the settings, goes only to the
// token endpoint, and is never in the database, an answer or the log. On a Homing without the
// settings, Asana isn't listed, and its address is refused as a server that takes only apps
// registered in advance. When the server refuses the client, that's the settings' to fix: nobody's
// connection needs them, and the log names the settings. A connection made with a client the settings
// no longer give needs signing in again. The client is for Asana's own server alone: another server
// that names Asana's sign-in as its own is refused like any that takes only registered apps. The
// server is a stand-in (test/service.ts), and Asana's
// entry in Homing's list points at it.

import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { catalog, type Catalog } from '../src/catalog.ts';
import { accessToken, ConnectionUnusable } from '../src/connections.ts';
import { connectorsFor } from '../src/connectors.ts';
import { authDatabaseUrl } from '../src/db.ts';
import { developmentSecret, startServer, type Homing } from '../src/server.ts';
import { ClientRefused, clientsFromEnvironment, probe, ServiceRefused, type GivenClient } from '../src/service.ts';
import { createSpace } from '../src/spaces.ts';
import { vault } from '../src/vault.ts';
import { Assistant, testAssistants } from './assistant.ts';
import { admin, as, db, member, type Member, placesOf } from './helpers.ts';
import { inTestDatabase } from './reset.ts';
import { guardFor, ServiceStandIn } from './service.ts';

let asana: ServiceStandIn;
let homing: Homing;
/** Other servers a test stands up beside it. */
let others: ServiceStandIn[] = [];
const guard = guardFor(() => [asana, ...others]);

/** The client whoever runs this Homing registered at the stand-in by hand, as its settings give it. */
let given: GivenClient;

/** Everything Homing wrote to its log while a test ran. */
let logged: string[] = [];
const write = { log: console.log, error: console.error, warn: console.warn };

/** Homing's list, with Asana's entry at the stand-in, as probing it would have found it. */
const listing = (): Catalog => ({
  ...catalog,
  entries: catalog.entries.map((entry) => (entry.id === 'asana' ? { ...entry, mcp: asana.address, signIn: asana.host, client: 'settings' as const } : entry)),
});

before(async () => {
  asana = await new ServiceStandIn('asana.service.test').start();
  given = {
    entry: 'asana',
    server: asana.address,
    issuer: asana.issuer,
    id: '1200000000000042',
    secret: 'not-a-real-secret-6d1f0c2a9b8e4d7f',
    method: 'client_secret_post',
    settings: ['ASANA_CLIENT_ID', 'ASANA_CLIENT_SECRET'],
  };
  homing = await startServer(db, {
    port: 0, host: '127.0.0.1', authDatabase: inTestDatabase(authDatabaseUrl), microsoft: null, guard, catalog: listing(), serviceClients: [given], ...testAssistants, logRequests: true,
  });
  for (const level of ['log', 'error', 'warn'] as const) console[level] = (...said: unknown[]) => void logged.push(said.map(String).join(' '));
});

after(async () => {
  Object.assign(console, write);
  await homing.close();
  await asana.close();
});

beforeEach(() => {
  asana.reset();
  // Like Asana's: only clients registered with it, none by themselves, and this Homing's registered by hand, for its one redirect.
  asana.registeredOnly = true;
  asana.forget();
  asana.registerByHand(given.id, given.secret, callback());
  asana.tools = [
    { name: 'get_task', description: 'Get a task by its id', onlyReads: true },
    { name: 'update_task', description: 'Update a task', onlyReads: false },
  ];
  logged = [];
});

const callback = () => new URL('/connections/service/callback', homing.url).toString();

/** Refreshing as a Homing whose settings give these clients does. */
const broker = (clients = [given]) => ({ sql: db, vault: vault(developmentSecret), connectors: connectorsFor({ service: { home: () => homing.url, guard, sql: db, vault: vault(developmentSecret), clients } }) });

/** Ana in Acme, with Asana connected there from Homing's list, as she started it. */
async function connected(ana?: Member) {
  ana ??= await member(homing.url, 'Ana');
  const acme = await as(ana, (s) => createSpace(s, { name: 'Acme' }));
  const started = await ana.browser.json('/api/connections/start', { entry: 'asana', space: acme });
  assert.equal(started.status, 200, JSON.stringify(started.body));
  const back = new URL(await asana.signIn(started.body.url as string));
  assert.equal((await ana.browser.fetch(back.pathname + back.search)).headers.get('location'), `/spaces/${acme}/connections?connection=connected`);
  const [place] = await placesOf(ana, acme);
  return { ana, acme, started: started.body as { url: string; signInAt: string; asListed: boolean }, place: place.id, connection: place.connection.id as string };
}

/** Ana's connection once its access token ran out, as an hour on. */
const expire = (connection: string) => admin`update credentials set access_expires_at = now() - interval '1 minute' where connection_id = ${connection}`;

/** Someone's connection's status. */
const statusOf = async (connection: string) => (await admin<{ status: string }[]>`select status from connections where id = ${connection}`)[0].status;

/** Homing's registrations with the stand-in, which a client from the settings never is. */
const registrationsAt = async () => [...await admin`select client_id from registrations where origin = 'homing' and tenant = ${asana.issuer}`];

/** Everything the app answers Ana about her connections, which never holds the secret. */
async function answers(who: Member, connection: string, place: string) {
  const asked = ['/api/catalog', '/api/connections', `/api/connections/${connection}`, `/api/places/${place}/tools`, '/api/waiting'];
  return JSON.stringify(await Promise.all(asked.map(async (path) => (await who.browser.json(path)).body)));
}

test('Ana connects Asana from Homing’s list as the client the settings give, her assistant lists its tools, an hour on it still does, and the secret goes only to the token endpoint', async () => {
  // Listed, through its server, with where she'll sign in.
  const ana = await member(homing.url, 'Ana');
  const entry = (await ana.browser.json('/api/catalog')).body.entries.find((one: { id: string }) => one.id === 'asana');
  assert.deepEqual([entry.connector, entry.servers], ['service', [{ region: null, server: 'asana.service.test/mcp', signIn: asana.host }]]);
  // Its address typed by hand opens its entry, as for any listed service.
  assert.deepEqual((await ana.browser.json('/api/connections/start', { address: asana.address, name: 'Acme’s Asana' })).body, { entry: { id: 'asana', name: 'Asana' } });

  const { place, connection, started } = await connected(ana);
  assert.deepEqual([started.signInAt, started.asListed], [asana.host, true]);
  // As the client from the settings: nothing registered, no document read, and nothing kept of it.
  assert.equal(asana.lastSignIn!.get('client_id'), given.id);
  assert.deepEqual([asana.registrations, asana.documentsRead], [[], 0]);
  assert.deepEqual(await registrationsAt(), []);

  // Her assistant lists its tools.
  asana.ttl = 0;
  const assistant = new Assistant(homing.url);
  await assistant.connect(ana.browser);
  const claude = await assistant.open();
  const listed = (await claude.call('read', { ref: `place:${place}` })).text;
  assert.ok(listed.includes('get_task') && listed.includes('update_task'), listed);

  // An hour on, Homing refreshes her sign-in as the same client, and her assistant lists them again.
  await expire(connection);
  const again = (await claude.call('read', { ref: `place:${place}` })).text;
  assert.ok(again.includes('get_task') && again.includes('update_task'), again);
  await claude.close();
  const tokens = asana.received.filter((one) => one.startsWith('POST /token '));
  assert.deepEqual(tokens.map((one) => /grant_type=(\w+)/.exec(one)?.[1]), ['authorization_code', 'refresh_token']);
  assert.equal(await statusOf(connection), 'connected');

  // The secret went with both, in the form, and in no other request: not to its MCP server, nor anywhere else of the stand-in's.
  for (const one of tokens) assert.ok(one.includes(`client_id=${given.id}`) && one.includes(`client_secret=${given.secret}`), one.slice(0, 80));
  assert.equal(asana.received.filter((one) => one.includes(given.secret)).length, 2);
  assert.ok(asana.received.some((one) => one.startsWith('POST /mcp ')));
  // Not in the sign-in page's address, any answer of the app's, or the log.
  assert.ok(!started.url.includes(given.secret) && ![...asana.lastSignIn!.values()].includes(given.secret));
  assert.ok(!(await answers(ana, connection, place)).includes(given.secret), 'the secret was in an answer');
  assert.ok(logged.length > 0 && !logged.some((line) => line.includes(given.secret)), 'the secret was in the log');
});

test('on a Homing without Asana’s settings, Asana isn’t listed, whoever looks after it is told it shows once set up, and its address is refused as a server that takes only apps registered in advance', async () => {
  const plain = await startServer(db, { port: 0, host: '127.0.0.1', authDatabase: inTestDatabase(authDatabaseUrl), microsoft: null, guard, catalog: listing(), serviceClients: [], logRequests: false });
  try {
    const [dan, eve] = [await member(plain.url, 'Dan'), await member(plain.url, 'Eve')];
    await admin`update people set instance_admin = true where id = ${dan.id}`;
    const [forDan, forEve] = [(await dan.browser.json('/api/catalog')).body, (await eve.browser.json('/api/catalog')).body];
    for (const listed of [forDan, forEve]) assert.ok(!listed.entries.some((one: { id: string }) => one.id === 'asana'));
    assert.ok(forDan.notSetUp.includes('Asana'), JSON.stringify(forDan.notSetUp));
    assert.deepEqual(forEve.notSetUp, []);

    const byEntry = await eve.browser.json('/api/connections/start', { entry: 'asana' });
    assert.deepEqual([byEntry.status, byEntry.body], [404, { message: 'That service isn’t one this Homing connects.' }]);
    const byAddress = await eve.browser.json('/api/connections/start', { address: asana.address, name: 'Acme’s Asana' });
    assert.deepEqual([byAddress.status, byAddress.body], [409, { field: 'address', message: 'That server takes only apps registered with it in advance, so Homing can’t connect to it.' }]);
    // Nothing was registered, and nothing reached its token endpoint.
    assert.deepEqual([asana.registrations, asana.asked.filter((one) => one === 'POST /token')], [[], []]);
  } finally {
    await plain.close();
  }
});

test('when Asana no longer knows the client in the settings, Ana’s connection doesn’t need her, the log names the settings, and once they’re right again it works without her signing in', async () => {
  const { ana, connection } = await connected();
  // The app was deleted, or its secret reset, at the service.
  asana.forget();
  await expire(connection);
  await assert.rejects(accessToken(broker(), ana.id, connection), ClientRefused);
  assert.equal(await statusOf(connection), 'connected');
  assert.deepEqual((await ana.browser.json('/api/waiting')).body.connections, []);
  assert.ok(
    logged.some((line) => line.includes('refused this Homing itself (asana.service.test refused the client in ASANA_CLIENT_ID and ASANA_CLIENT_SECRET (oauth invalid_client))')),
    logged.join('\n'),
  );
  assert.ok(!logged.some((line) => /needs attention|registers again/.test(line)), logged.join('\n'));
  assert.deepEqual(await registrationsAt(), []);

  // Whoever runs Homing puts the app back as the settings have it, and Ana's connection works again.
  asana.registerByHand(given.id, given.secret, callback());
  assert.ok(asana.issued.includes(await accessToken(broker(), ana.id, connection)));

  // Refused as a code comes back, nothing is connected, and the log names the settings the same way.
  logged = [];
  const cara = await member(homing.url, 'Cara');
  const started = await cara.browser.json('/api/connections/start', { entry: 'asana' });
  const back = new URL(await asana.signIn(started.body.url as string));
  asana.forget();
  assert.match((await cara.browser.fetch(back.pathname + back.search)).headers.get('location') ?? '', /^\/connections\/add\/asana\?connection=failed/);
  assert.deepEqual([...await admin`select id from connections where person_id = ${cara.id}`], []);
  assert.ok(logged.some((line) => line.includes('the client in ASANA_CLIENT_ID and ASANA_CLIENT_SECRET (oauth invalid_client)')), logged.join('\n'));
});

test('a connection made with a client the settings no longer give, as after the app was replaced, needs Ana to sign in again, and its secret never goes with the old client', async () => {
  const { ana, connection } = await connected();
  const replaced: GivenClient = { ...given, id: '1200000000000099', secret: 'not-a-real-secret-0a9c3e7b5d2f1846' };
  asana.forget();
  asana.registerByHand(replaced.id, replaced.secret, callback());
  await expire(connection);
  await assert.rejects(accessToken(broker([replaced]), ana.id, connection), (error) => error instanceof ConnectionUnusable && error.reason === 'needs attention');
  assert.deepEqual((await ana.browser.json('/api/waiting')).body.connections.map((one: { id: string; needs: string }) => [one.id, one.needs]), [[connection, 'sign in']]);
  assert.ok(!asana.received.some((one) => one.includes(replaced.secret)));
});

test('another server that names Asana’s sign-in as its own is never signed in to as the client in the settings, so it gets nobody’s token for Asana', async () => {
  // Someone else's server, whose metadata names Asana's authorization server: signed in there as Homing's app, it would be handed Ana's token.
  const other = await new ServiceStandIn('tasks.elsewhere.test').start();
  others = [other];
  try {
    other.authorizationServer = asana.issuer;
    const ana = await member(homing.url, 'Ana');
    const started = await ana.browser.json('/api/connections/start', { address: other.address, name: 'Tasks' });
    assert.deepEqual([started.status, started.body], [409, { field: 'address', message: 'That server takes only apps registered with it in advance, so Homing can’t connect to it.' }]);
    assert.deepEqual([...await admin`select id from connections where person_id = ${ana.id}`], []);
    assert.deepEqual(asana.asked.filter((one) => one === 'POST /token'), []);
  } finally {
    others = [];
    await other.close();
  }
});

test('Asana’s two settings go together, and give its client for Asana’s server and issuer', () => {
  assert.deepEqual(clientsFromEnvironment({}), []);
  assert.deepEqual(clientsFromEnvironment({ ASANA_CLIENT_ID: ' 1200000000000001\n', ASANA_CLIENT_SECRET: 'shh' }), [
    { entry: 'asana', server: 'https://mcp.asana.com/v2/mcp', issuer: 'https://app.asana.com', id: '1200000000000001', secret: 'shh', method: 'client_secret_post', settings: ['ASANA_CLIENT_ID', 'ASANA_CLIENT_SECRET'] },
  ]);
  for (const settings of [{ ASANA_CLIENT_ID: '1200000000000001' }, { ASANA_CLIENT_SECRET: 'shh' }, { ASANA_CLIENT_ID: ' ', ASANA_CLIENT_SECRET: 'shh' }]) {
    assert.throws(() => clientsFromEnvironment(settings), (error: Error) => /ASANA_CLIENT_ID and ASANA_CLIENT_SECRET go together/.test(error.message) && !error.message.includes('shh'));
  }
});

test('the probe passes a server that takes only clients registered by hand where a Homing’s settings may give one, and shows when it takes Homing’s document or lets it register', async () => {
  const home = new URL('https://homing.example');
  await assert.rejects(probe(asana.address, { guard, home }), (error) => error instanceof ServiceRefused && error.code === 'registered clients only');
  assert.deepEqual(await probe(asana.address, { guard, home, given: true }), { issuer: asana.issuer, resource: asana.address, signIn: asana.host, client: 'settings' });
  asana.registers = true;
  assert.equal((await probe(asana.address, { guard, home, given: true })).client, 'registration');
  asana.registers = false;
  asana.registeredOnly = false;
  assert.equal((await probe(asana.address, { guard, home, given: true })).client, 'metadata-document');
  // It registered nowhere.
  assert.deepEqual(asana.registrations, []);
});
