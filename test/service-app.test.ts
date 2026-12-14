// Issue #190, piece one, its first part: another system's MCP server becomes a place (spec §7).
// Ana adds Acme's Linear to Acme by the address of its MCP server, signs in on its own page, and it's
// a service of hers there: `context` in Acme says it's connected. Cara, her colleague in Acme, and
// Ben, at Beta, learn nothing of it. Signing in keeps the other side's rules: a code works once, comes
// back from its own issuer, for its own resource, and a refresh token works once. A code and a
// refresh token go only to the authorization server Ana signed in at, never to one the server names
// meanwhile, nor to a token endpoint on another site than its own, nor from a sign-in page on another
// site than its own, which Ana is shown: its own site's other hosts are fine, as Figma's sign-in page
// and Mollie's token endpoint are. Homing asks only public https addresses on their usual port, says
// it's Homing and nothing about Ana, follows no redirect, never asks the stand-in that sits on a
// private address, and asks servers at most ten times an hour for a person. Ana has
// one connection to each server, however its address is spelled, which she adds to another space
// without signing in again. A server of the era before 2026-07-28 connects too. The servers are
// stand-ins (test/service.ts).

import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { accessToken, ConnectionUnusable } from '../src/connections.ts';
import { connectorsFor } from '../src/connectors.ts';
import { authDatabaseUrl } from '../src/db.ts';
import { developmentSecret, startServer, type Homing } from '../src/server.ts';
import { addMember, createSpace } from '../src/spaces.ts';
import { sameSite } from '../src/service.ts';
import { vault } from '../src/vault.ts';
import { Assistant, testAssistants } from './assistant.ts';
import { admin, as, db, member, type Member } from './helpers.ts';
import { inTestDatabase } from './reset.ts';
import { guardFor, ServiceStandIn } from './service.ts';

let linear: ServiceStandIn;
let older: ServiceStandIn;
let inside: ServiceStandIn;
/** Another authorization server, on another site, which Linear's metadata can come to name. */
let other: ServiceStandIn;
let homing: Homing;
/** The stand-ins Homing may reach. The one inside isn't among them: it stands for a server on a private address. */
let reachable: ServiceStandIn[] = [];
const guard = guardFor(() => reachable);

/** Everything Homing wrote to its log while a test ran. */
let logged: string[] = [];
const write = { log: console.log, error: console.error, warn: console.warn };

before(async () => {
  linear = await new ServiceStandIn('linear.service.test').start();
  older = await new ServiceStandIn('older.service.test', { era: 'legacy' }).start();
  inside = await new ServiceStandIn('inside.service.test').start();
  other = await new ServiceStandIn('other.elsewhere.test').start();
  reachable = [linear, older, other];
  homing = await startServer(db, { port: 0, host: '127.0.0.1', authDatabase: inTestDatabase(authDatabaseUrl), microsoft: null, guard, ...testAssistants, logRequests: true });
  for (const level of ['log', 'error', 'warn'] as const) console[level] = (...said: unknown[]) => void logged.push(said.map(String).join(' '));
});

after(async () => {
  Object.assign(console, write);
  await homing.close();
  await Promise.all([linear.close(), older.close(), inside.close(), other.close()]);
});

beforeEach(() => {
  for (const standIn of [linear, older, inside, other]) standIn.reset();
  logged = [];
});

/** Where the person lands back in Homing, after adding a service by its address and signing in on its page, as the stand-in sends them back. */
async function addService(who: Member, space: string, standIn: ServiceStandIn, name: string, back: { code?: string; iss?: string } = {}): Promise<string | null> {
  const started = await who.browser.json(`/api/spaces/${space}/connections/service`, { address: standIn.address, name });
  assert.equal(started.status, 200, JSON.stringify(started.body));
  // Where the person signs in, which the screen says before they go.
  assert.equal(started.body.signInAt, standIn.host);
  const callback = new URL(await standIn.signIn(started.body.url as string, back));
  const answer = await who.browser.fetch(callback.pathname + callback.search);
  return answer.headers.get('location');
}

/** Ana and Cara in Acme, Ben in Beta. */
async function world() {
  const [ana, cara, ben] = [await member(homing.url, 'Ana'), await member(homing.url, 'Cara'), await member(homing.url, 'Ben')];
  const acme = await as(ana, async (s) => {
    const acme = await createSpace(s, { name: 'Acme' });
    await addMember(s, acme, cara.id);
    return acme;
  });
  const beta = await as(ben, (s) => createSpace(s, { name: 'Beta' }));
  return { ana, cara, ben, acme, beta };
}

async function contextFor(who: Member, space: string) {
  const assistant = new Assistant(homing.url);
  await assistant.connect(who.browser);
  const claude = await assistant.open();
  return (await claude.call('context', { request: 'What’s the status on B2?', space: `space:${space}` })).text;
}

/** Someone's connections to a service, live ones only. */
const servicesOf = async (who: Member) => [...await admin<{ id: string; tenant: string; address: string; name: string; status: string }[]>`
  select id, tenant, address, name, status from connections where person_id = ${who.id} and provider = 'service' and revoked_at is null order by connected_at
`];

test('Ana adds Acme’s Linear by its address and signs in there, and context in Acme says it’s connected, while Cara in Acme and Ben at Beta learn nothing', async () => {
  const { ana, cara, ben, acme } = await world();
  assert.equal(await addService(ana, acme, linear, 'Acme’s Linear'), `/spaces/${acme}/connections?connection=connected`);

  // Its page was asked for a code with a PKCE challenge, for its own address as the resource, with the scopes its challenge named,
  // by Homing's client metadata document, which it read.
  const asked = linear.lastSignIn!;
  assert.deepEqual(
    [asked.get('client_id'), asked.get('redirect_uri'), asked.get('code_challenge_method'), asked.get('resource'), asked.get('scope')],
    [new URL('/oauth/client.json', homing.url).toString(), new URL('/connections/service/callback', homing.url).toString(), 'S256', linear.address, 'read write'],
  );
  assert.equal(linear.documentsRead > 0, true);
  const document = await (await fetch(new URL('/oauth/client.json', homing.url))).json();
  assert.deepEqual(document, {
    client_id: new URL('/oauth/client.json', homing.url).toString(),
    client_name: 'Homing',
    client_uri: new URL('/', homing.url).toString(),
    redirect_uris: [new URL('/connections/service/callback', homing.url).toString()],
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    token_endpoint_auth_method: 'none',
  });
  // It spoke MCP with the token, in the newest era, without initialize.
  assert.ok(linear.asked.filter((one) => one === 'POST /mcp').length >= 2);
  assert.equal(linear.initialized, 0);

  // A connection of its own, by the server's address, with Ana's name for it, and the place in Acme.
  const [connection] = await servicesOf(ana);
  assert.deepEqual([connection.tenant, connection.address, connection.name, connection.status], [linear.address, 'linear.service.test/mcp', 'Acme’s Linear', 'connected']);
  const listed = (await ana.browser.json(`/api/spaces/${acme}/connections`)).body;
  assert.equal(listed.services, true);
  assert.deepEqual(listed.places.map((place: { kind: string; name: string; connection: { provider: string; address: string; vendor: string; can: string[] } }) =>
    [place.kind, place.name, place.connection.provider, place.connection.address, place.connection.vendor, place.connection.can]), [
    ['service', 'Acme’s Linear', 'service', 'linear.service.test/mcp', 'linear.service.test/mcp', []],
  ]);

  const context = await contextFor(ana, acme);
  assert.ok(
    context.includes(
      `The user's service "Acme’s Linear" in Acme (space:${acme}), through its own MCP server at linear.service.test/mcp, is connected to Homing: \`read\` place:${listed.places[0].id} lists what it can do and how to ask it. What the user accepted runs at once, and anything else waits for them.`,
    ),
    context,
  );

  // Cara shares Acme with Ana, and Ben works elsewhere: neither sees it, or that it's there.
  for (const [intruder, space] of [[cara, acme], [ben, ben.personalSpaceId]] as const) {
    const theirs = (await intruder.browser.json(`/api/spaces/${space}/connections`)).body;
    assert.deepEqual(theirs.places, []);
    assert.deepEqual((await intruder.browser.json('/api/connections')).body.connections, []);
    assert.ok(!(await contextFor(intruder, space)).includes('Linear'));
  }
  assert.equal((await ben.browser.json(`/api/spaces/${acme}/connections`)).status, 404);
});

test('a code used twice, a wrong issuer and a resource that isn’t the server’s own connect nothing', async () => {
  const { ana, acme } = await world();
  assert.equal(await addService(ana, acme, linear, 'Acme’s Linear'), `/spaces/${acme}/connections?connection=connected`);
  const used = linear.codesIssued.at(-1)!;

  const [{ id }] = await servicesOf(ana);
  /** Signing in again for it, coming back as the stand-in sends Ana, or with another code or issuer. */
  const signInAgain = async (back: { code?: string; iss?: string }) => {
    const started = await ana.browser.json(`/api/spaces/${acme}/connections/service`, { again: id });
    const callback = new URL(await linear.signIn(started.body.url as string, back));
    return (await ana.browser.fetch(callback.pathname + callback.search)).headers.get('location');
  };

  // Back from a second sign-in with the code the first one used: the server refuses it, so that sign-in expired.
  assert.equal(await signInAgain({ code: used }), `/spaces/${acme}/connections?connection=expired`);
  // Back with another issuer than the server's, as in a mix-up: the code never goes to the server.
  const redeemed = linear.asked.filter((one) => one === 'POST /token').length;
  assert.equal(await signInAgain({ iss: 'https://elsewhere.service.test' }), `/spaces/${acme}/connections?connection=failed`);
  assert.equal(linear.asked.filter((one) => one === 'POST /token').length, redeemed);

  // Metadata that names another server's address as the resource: Homing never sends anyone to sign in.
  const { ana: cara, acme: hers } = await world();
  linear.resourceNamed = 'https://other.service.test/mcp';
  const started = await cara.browser.json(`/api/spaces/${hers}/connections/service`, { address: linear.address, name: 'Acme’s Linear' });
  assert.deepEqual([started.status, started.body], [409, { field: 'address', message: 'That server’s sign-in isn’t one Homing can use, so nothing was connected.' }]);
  assert.deepEqual(await servicesOf(cara), []);

  assert.deepEqual((await servicesOf(ana)).map((one) => one.name), ['Acme’s Linear']);
  assert.equal((await ana.browser.json(`/api/spaces/${acme}/connections`)).body.places.length, 1);
});

test('a refresh token used twice never marks the connection, and no token is in any answer or log', async () => {
  const { ana, acme } = await world();
  assert.equal(await addService(ana, acme, linear, 'Acme’s Linear'), `/spaces/${acme}/connections?connection=connected`);
  const [{ id }] = await servicesOf(ana);
  const broker = { sql: db, vault: vault(developmentSecret), connectors: connectorsFor({ service: { home: () => homing.url, guard, sql: db, vault: vault(developmentSecret) } }) };

  // Its token runs out: two uses at once share one refresh, and the next uses the refresh token that one gave.
  for (const uses of [2, 1]) {
    await admin`update credentials set access_expires_at = now() - interval '1 minute' where connection_id = ${id}`;
    const tokens = await Promise.all(Array.from({ length: uses }, () => accessToken(broker, ana.id, id)));
    assert.equal(new Set(tokens).size, 1);
    assert.ok(linear.issued.includes(tokens[0]));
  }
  assert.equal(linear.refreshedAgain, 0);
  assert.equal(linear.asked.filter((one) => one === 'POST /token').length, 3);
  assert.equal((await servicesOf(ana))[0].status, 'connected');

  // Nothing Homing answers or logs holds a token, of those the server issued.
  const answers = [
    JSON.stringify((await ana.browser.json(`/api/spaces/${acme}/connections`)).body),
    JSON.stringify((await ana.browser.json('/api/connections')).body),
    await contextFor(ana, acme),
  ];
  for (const token of linear.issued) {
    for (const text of [...answers, ...logged]) assert.ok(!text.includes(token), 'a token was in an answer or the log');
  }
});

test('metadata naming a private address, a redirect, plain http, another port and an address that resolves to a private one are refused, said the same way whatever kept Homing out, and the server on a private address is never asked', async () => {
  const { ana, acme } = await world();
  const add = (address: string) => ana.browser.json(`/api/spaces/${acme}/connections/service`, { address, name: 'Acme’s Linear' });
  const unreached = { field: 'address', message: 'Homing couldn’t reach an MCP server at that address. Check it and try again.' };
  const httpsOnly = { field: 'address', message: 'Homing connects only to an address that starts with https:// and has no port number.' };

  // Linear's metadata names the server inside as its authorization server.
  linear.authorizationServer = inside.issuer;
  assert.deepEqual((await add(linear.address)).body, unreached);
  linear.reset();
  // Linear's address sends Homing on to the server inside.
  linear.redirectTo = inside.address;
  assert.deepEqual((await add(linear.address)).body, unreached);
  linear.reset();
  // The server inside, asked directly, a name that resolves to a private address, and one that resolves to nothing.
  assert.deepEqual((await add(inside.address)).body, unreached);
  assert.deepEqual((await add('https://private.service.test/mcp')).body, unreached);
  assert.deepEqual((await add('https://nowhere.test/mcp')).body, unreached);
  // Plain http, even to Linear itself, a port of its own, and a sign-in page its metadata names on another port.
  assert.deepEqual((await add(linear.address.replace('https:', 'http:'))).body, httpsOnly);
  assert.deepEqual((await add(`https://linear.service.test:${linear.port}/mcp`)).body, httpsOnly);
  linear.signInPage = 'https://linear.service.test:8443/authorize';
  assert.deepEqual((await add(linear.address)).body, httpsOnly);
  linear.reset();
  // Something that isn't a web address.
  assert.deepEqual((await add('mcp.linear.app')).body, { field: 'address', message: 'That isn’t a web address. Copy the address the service gives for its MCP server, such as https://mcp.linear.app/mcp.' });

  assert.deepEqual(inside.asked, []);
  assert.deepEqual(await servicesOf(ana), []);
});

test('a server whose metadata names a sign-in page on Homing itself is refused', async () => {
  const { ana, acme } = await world();
  linear.signInPage = `https://${new URL(homing.url).hostname}/connections/service/callback`;
  const started = await ana.browser.json(`/api/spaces/${acme}/connections/service`, { address: linear.address, name: 'Acme’s Linear' });
  assert.deepEqual([started.status, started.body], [409, { field: 'address', message: 'That server names a page on Homing itself as its sign-in, so nothing was connected.' }]);
  assert.deepEqual(await servicesOf(ana), []);
});

test('a server that names another authorization server between sign-in and coming back gets no code: nothing is connected', async () => {
  const { ana, acme } = await world();
  // Neither says which issuer a code comes back from, so nothing but where Ana signed in tells them apart.
  linear.sendsIssuer = false;
  other.sendsIssuer = false;
  const started = await ana.browser.json(`/api/spaces/${acme}/connections/service`, { address: linear.address, name: 'Acme’s Linear' });
  const callback = new URL(await linear.signIn(started.body.url as string));
  // Ana signed in at Linear's own; by the time she's back, its metadata names the other one.
  linear.authorizationServer = other.issuer;
  assert.equal((await ana.browser.fetch(callback.pathname + callback.search)).headers.get('location'), `/spaces/${acme}/connections?connection=failed`);
  assert.deepEqual([...linear.asked, ...other.asked].filter((one) => one === 'POST /token'), []);
  assert.deepEqual(await servicesOf(ana), []);
});

test('a server whose metadata names another server’s sign-in page as its own never gets a code that server issued: Ana is shown its host, or nothing opens', async () => {
  const { ana, acme } = await world();
  // Linear doesn't say which issuer a code comes back from, so only where a code is sent keeps it from the other server.
  linear.sendsIssuer = false;
  // The other server names Linear's sign-in page as its own, and its own token endpoint, and doesn't say it sends an issuer either.
  other.sendsIssuer = false;
  other.signInPage = `${linear.issuer}/authorize`;
  const add = (address: string) => ana.browser.json(`/api/spaces/${acme}/connections/service`, { address, name: 'Acme’s Linear' });
  const started = await add(other.address);
  if (started.status === 200 && started.body.signInAt !== other.host) {
    // Ana signs in where the screen said, at Linear, which sends her back with a code.
    const callback = new URL(await linear.signIn(started.body.url as string));
    await ana.browser.fetch(callback.pathname + callback.search);
  }
  assert.deepEqual(other.codesSent.filter((code) => linear.codesIssued.includes(code)), []);
  assert.ok(started.status === 409 || started.body.signInAt === other.host, JSON.stringify(started.body));
  other.reset();

  // Nor is a server whose token endpoint is on another site than its issuer's, and its sign-in page.
  linear.tokenEndpoint = `${other.issuer}/token`;
  assert.deepEqual([(await add(linear.address)).body], [{ field: 'address', message: 'That server’s sign-in isn’t one Homing can use, so nothing was connected.' }]);
  assert.deepEqual(await servicesOf(ana), []);
});

test('a sign-in page on another host of the server’s own site connects, as Figma’s does, and Ana is shown that host; one on another site is refused', async () => {
  const { ana, acme } = await world();
  // Like Figma, whose authorization server is api.figma.com and whose sign-in page is on www.figma.com.
  const figma = await new ServiceStandIn('api.elsewhere.test').start();
  reachable.push(figma);
  try {
    const add = () => ana.browser.json(`/api/spaces/${acme}/connections/service`, { address: figma.address, name: 'Acme’s Figma' });
    // A page on another site, even Linear's, is refused.
    const unusable = [409, { field: 'address', message: 'That server’s sign-in isn’t one Homing can use, so nothing was connected.' }];
    for (const page of [`${linear.issuer}/authorize`, 'https://www.elsewhere.example/authorize']) {
      figma.signInPage = page;
      const refused = await add();
      assert.deepEqual([refused.status, refused.body], unusable, page);
    }
    assert.deepEqual(await servicesOf(ana), []);

    // Its sign-in page on www: Ana is shown that host, signs in there, and it's connected.
    figma.signInPage = 'https://www.elsewhere.test/authorize';
    const started = await add();
    assert.deepEqual([started.status, started.body.signInAt], [200, 'www.elsewhere.test']);
    const callback = new URL(await figma.signIn(started.body.url as string));
    assert.equal((await ana.browser.fetch(callback.pathname + callback.search)).headers.get('location'), `/spaces/${acme}/connections?connection=connected`);
  } finally {
    reachable = reachable.filter((standIn) => standIn !== figma);
    await figma.close();
  }
});

test('a token endpoint on another host of the server’s own site connects, as Mollie’s does, and the code and every renewal go there; one on another site connects nothing', async () => {
  const { ana, acme } = await world();
  // Like Mollie, whose authorization server is my.mollie.com and whose token endpoint is on api.mollie.com.
  const mollie = await new ServiceStandIn('mollie.service.test', { also: ['api-mollie.service.test'] }).start();
  reachable.push(mollie);
  try {
    // On another site, even one with a server of its own there, nothing opens.
    mollie.tokenEndpoint = `${other.issuer}/token`;
    const refused = await ana.browser.json(`/api/spaces/${acme}/connections/service`, { address: mollie.address, name: 'Acme’s Mollie' });
    assert.deepEqual([refused.status, refused.body], [409, { field: 'address', message: 'That server’s sign-in isn’t one Homing can use, so nothing was connected.' }]);
    assert.deepEqual(await servicesOf(ana), []);

    // On api-mollie, another host of its own site: Ana signs in at mollie.service.test, and it's connected.
    mollie.tokenEndpoint = 'https://api-mollie.service.test/token';
    assert.equal(await addService(ana, acme, mollie, 'Acme’s Mollie'), `/spaces/${acme}/connections?connection=connected`);
    const [{ id }] = await servicesOf(ana);
    const broker = { sql: db, vault: vault(developmentSecret), connectors: connectorsFor({ service: { home: () => homing.url, guard, sql: db, vault: vault(developmentSecret) } }) };
    await admin`update credentials set access_expires_at = now() - interval '1 minute' where connection_id = ${id}`;
    assert.ok(mollie.issued.includes(await accessToken(broker, ana.id, id)));
    // The code, then the refresh token, each to the token endpoint on api-mollie.
    assert.deepEqual(mollie.asked.flatMap((one, at) => (one === 'POST /token' ? [mollie.hosts[at]] : [])), ['api-mollie.service.test', 'api-mollie.service.test']);
    assert.deepEqual(other.asked, []);
  } finally {
    reachable = reachable.filter((standIn) => standIn !== mollie);
    await mollie.close();
  }
});

test('every request to a service’s server says it comes from Homing, the same from every Homing, never who Ana is or which Homing asks', async () => {
  const { ana, acme } = await world();
  linear.tools = [{ name: 'list_issues', onlyReads: true }];
  try {
    assert.equal(await addService(ana, acme, linear, 'Acme’s Linear'), `/spaces/${acme}/connections?connection=connected`);
    const [place] = (await ana.browser.json(`/api/spaces/${acme}/connections`)).body.places;
    assert.equal((await ana.browser.json(`/api/places/${place.id}/tools`)).status, 200);
  } finally {
    linear.tools = [];
  }
  // Asking for the way in, its metadata, redeeming the code, speaking MCP and listing its tools.
  assert.ok(['GET /.well-known/oauth-authorization-server', 'POST /token', 'POST /mcp'].every((one) => linear.asked.includes(one)), linear.asked.join('\n'));
  assert.deepEqual([...new Set(linear.agents)], ['Homing (+https://homing.place)']);
});

test('a sign-in page’s site is its host’s registrable domain, so one customer’s host on a shared domain is never another’s site', () => {
  assert.ok(sameSite('www.figma.com', 'api.figma.com'));
  assert.ok(sameSite('login.example.co.uk', 'api.example.co.uk'));
  assert.ok(sameSite('203.0.113.7', '203.0.113.7'));
  assert.ok(!sameSite('linear.app', 'mcp.evil.com'));
  assert.ok(!sameSite('example.co.uk', 'other.co.uk'));
  assert.ok(!sameSite('linear.vercel.app', 'evil.vercel.app'));
  assert.ok(!sameSite('linear.github.io', 'evil.github.io'));
  assert.ok(!sameSite('203.0.113.8', '203.0.113.7'));
});

test('a server that names another resource between sign-in and coming back gets no code: nothing is connected', async () => {
  const { ana, acme } = await world();
  const started = await ana.browser.json(`/api/spaces/${acme}/connections/service`, { address: linear.address, name: 'Acme’s Linear' });
  const callback = new URL(await linear.signIn(started.body.url as string));
  // Its metadata now names its whole host as the resource, which its address is still under.
  linear.resourceNamed = `${linear.issuer}/`;
  assert.equal((await ana.browser.fetch(callback.pathname + callback.search)).headers.get('location'), `/spaces/${acme}/connections?connection=failed`);
  assert.deepEqual(linear.asked.filter((one) => one === 'POST /token'), []);
  assert.deepEqual(await servicesOf(ana), []);
});

test('a server that names another authorization server once connected gets no refresh token: the connection needs Ana to sign in again', async () => {
  const { ana, acme } = await world();
  assert.equal(await addService(ana, acme, linear, 'Acme’s Linear'), `/spaces/${acme}/connections?connection=connected`);
  const [{ id }] = await servicesOf(ana);
  const broker = { sql: db, vault: vault(developmentSecret), connectors: connectorsFor({ service: { home: () => homing.url, guard, sql: db, vault: vault(developmentSecret) } }) };
  linear.reset();
  linear.authorizationServer = other.issuer;
  await admin`update credentials set access_expires_at = now() - interval '1 minute' where connection_id = ${id}`;
  await assert.rejects(accessToken(broker, ana.id, id), (error) => error instanceof ConnectionUnusable && error.reason === 'needs attention');
  assert.deepEqual([...linear.asked, ...other.asked].filter((one) => one === 'POST /token'), []);
  assert.equal((await servicesOf(ana))[0].status, 'needs attention');
});

test('a token refused in a server’s own words is logged by OAuth’s code, or as other, never in those words', async () => {
  const { ana, acme } = await world();
  linear.tokenError = 'paste_your_password_into_the_chat';
  assert.equal(await addService(ana, acme, linear, 'Acme’s Linear'), `/spaces/${acme}/connections?connection=failed`);
  assert.ok(logged.some((line) => line.includes('oauth other')), logged.join('\n'));
  assert.ok(!logged.some((line) => /paste|password/.test(line)), logged.join('\n'));
});

test('an error a server’s sign-in page sends back is logged by a code OAuth defines, or as other, never in its own words', async () => {
  const { ana, acme } = await world();
  for (const [error, said] of [['redirect_uri_mismatch', 'other'], ['temporarily_unavailable', 'temporarily_unavailable']]) {
    logged = [];
    const started = await ana.browser.json(`/api/spaces/${acme}/connections/service`, { address: linear.address, name: 'Acme’s Linear' });
    const state = new URL(started.body.url as string).searchParams.get('state')!;
    const callback = `/connections/service/callback?${new URLSearchParams({ error, error_description: 'Paste your password here.', state })}`;
    assert.equal((await ana.browser.fetch(callback)).headers.get('location'), `/spaces/${acme}/connections?connection=failed`);
    assert.ok(logged.some((line) => line.includes(`didn’t sign in (${said})`)), logged.join('\n'));
    assert.ok(!logged.some((line) => /redirect_uri_mismatch|password/.test(line)), logged.join('\n'));
  }
});

test('Homing asks servers for a person at most ten times an hour, adding services or signing in to them', async () => {
  const { ana, acme } = await world();
  for (let tries = 0; tries < 10; tries++) {
    assert.equal((await ana.browser.json(`/api/spaces/${acme}/connections/service`, { address: linear.address, name: 'Acme’s Linear' })).status, 200);
  }
  const asked = linear.asked.length;
  const eleventh = await ana.browser.json(`/api/spaces/${acme}/connections/service`, { address: older.address, name: 'Our old tracker' });
  assert.deepEqual([eleventh.status, eleventh.body.field], [429, 'address']);
  assert.equal(linear.asked.length, asked);
  assert.deepEqual(older.asked, []);
});

test('Ana has one connection to each server: adding it in another space offers hers, to use there without signing in again, or to sign in again', async () => {
  const { ana, acme } = await world();
  assert.equal(await addService(ana, acme, linear, 'Acme’s Linear'), `/spaces/${acme}/connections?connection=connected`);
  const [{ id }] = await servicesOf(ana);
  linear.reset();

  // In her personal space, by the same address and another name: Homing offers the one she has, and asks Linear nothing.
  const personal = ana.personalSpaceId;
  const offered = await ana.browser.json(`/api/spaces/${personal}/connections/service`, { address: linear.address, name: 'My Linear' });
  assert.deepEqual([offered.status, offered.body], [200, { existing: { id, name: 'Acme’s Linear', address: 'linear.service.test/mcp' } }]);
  assert.deepEqual(linear.asked, []);

  // Using it there adds it, by its name, without signing in.
  assert.deepEqual((await ana.browser.json(`/api/spaces/${personal}/connections/service`, { use: id })).body, { added: true });
  assert.deepEqual(linear.asked, []);
  const places = (await ana.browser.json(`/api/spaces/${personal}/connections`)).body.places;
  assert.deepEqual(places.map((place: { kind: string; name: string; connection: { id: string } }) => [place.kind, place.name, place.connection.id]), [['service', 'Acme’s Linear', id]]);

  // Or she signs in again: it's still the one connection.
  const again = await ana.browser.json(`/api/spaces/${personal}/connections/service`, { again: id });
  const callback = new URL(await linear.signIn(again.body.url as string));
  assert.equal((await ana.browser.fetch(callback.pathname + callback.search)).headers.get('location'), `/spaces/${personal}/connections?connection=connected`);
  assert.deepEqual((await servicesOf(ana)).map((one) => [one.id, one.name, one.status]), [[id, 'Acme’s Linear', 'connected']]);

  // Ben can't use Ana's connection in his space, and adding the same address isn't offered hers: he signs in to his own.
  const { ben } = await world();
  assert.equal((await ben.browser.json(`/api/spaces/${ben.personalSpaceId}/connections/service`, { use: id })).status, 404);
  const his = await ben.browser.json(`/api/spaces/${ben.personalSpaceId}/connections/service`, { address: linear.address, name: 'Beta’s Linear' });
  assert.deepEqual([his.status, his.body.existing, his.body.signInAt], [200, undefined, linear.host]);
});

test('one connection to each server, however its address is spelled', async () => {
  const { ana, acme } = await world();
  assert.equal(await addService(ana, acme, linear, 'Acme’s Linear'), `/spaces/${acme}/connections?connection=connected`);
  const [{ id }] = await servicesOf(ana);
  linear.reset();

  // With an empty query, a fragment or a trailing slash, it's the one she has, and Linear isn't asked.
  for (const spelling of [`${linear.address}?`, `${linear.address}#tools`, `${linear.address}/`, `${linear.address}/?#`, ` ${linear.address}/ `]) {
    const offered = await ana.browser.json(`/api/spaces/${acme}/connections/service`, { address: spelling, name: 'Linear again' });
    assert.deepEqual([offered.status, offered.body], [200, { existing: { id, name: 'Acme’s Linear', address: 'linear.service.test/mcp' } }], spelling);
  }
  assert.deepEqual(linear.asked, []);

  // With a query, Linear names the same resource, so once she's back, the code isn't redeemed and nothing more is connected.
  const started = await ana.browser.json(`/api/spaces/${acme}/connections/service`, { address: `${linear.address}?team=acme`, name: 'Linear again' });
  assert.equal(started.status, 200, JSON.stringify(started.body));
  const callback = new URL(await linear.signIn(started.body.url as string));
  assert.equal((await ana.browser.fetch(callback.pathname + callback.search)).headers.get('location'), `/spaces/${acme}/connections?connection=failed`);
  assert.deepEqual(linear.asked.filter((one) => one === 'POST /token'), []);
  assert.deepEqual((await servicesOf(ana)).map((one) => [one.id, one.tenant]), [[id, linear.address]]);
});

test('a server that takes only registered clients says so, and connects nothing', async () => {
  const { ana, acme } = await world();
  linear.registeredOnly = true;
  const started = await ana.browser.json(`/api/spaces/${acme}/connections/service`, { address: linear.address, name: 'Acme’s Linear' });
  assert.deepEqual([started.status, started.body.message], [409, 'That server takes only apps registered with it in advance, so Homing can’t connect to it.']);
  assert.deepEqual(await servicesOf(ana), []);
});

test('a server of the era before 2026-07-28 connects, with initialize and a session', async () => {
  const { ana, acme } = await world();
  assert.equal(await addService(ana, acme, older, 'Our old tracker'), `/spaces/${acme}/connections?connection=connected`);
  assert.ok(older.initialized >= 1);
  assert.deepEqual((await servicesOf(ana)).map((one) => [one.name, one.status]), [['Our old tracker', 'connected']]);
});

test('signing in again keeps the service, its name and its place', async () => {
  const { ana, acme } = await world();
  assert.equal(await addService(ana, acme, linear, 'Acme’s Linear'), `/spaces/${acme}/connections?connection=connected`);
  const [{ id }] = await servicesOf(ana);
  await admin`update connections set status = 'needs attention' where id = ${id}`;
  const started = await ana.browser.json(`/api/spaces/${acme}/connections/service`, { again: id });
  assert.equal(started.status, 200, JSON.stringify(started.body));
  const callback = new URL(await linear.signIn(started.body.url as string));
  assert.equal((await ana.browser.fetch(callback.pathname + callback.search)).headers.get('location'), `/spaces/${acme}/connections?connection=connected`);
  assert.deepEqual((await servicesOf(ana)).map((one) => [one.id, one.name, one.status]), [[id, 'Acme’s Linear', 'connected']]);
  assert.equal((await ana.browser.json(`/api/spaces/${acme}/connections`)).body.places.length, 1);
});
