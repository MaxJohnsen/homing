// Issue #190: a service whose server takes only clients registered with it, such as Miro's, where
// it lets Homing register itself (RFC 7591, spec §7). Ana adds it and signs in, and Homing registers
// once, as a public client, for the scopes the server lists, for everyone on this Homing: Ben
// connecting later uses the same registration, as do two connecting at once. A server that forgot
// Homing gets one new registration at the next sign-in, while connections made before keep theirs
// until the server refuses them, and one whose secret runs out gets a new one before it does. A
// registration made goes on working when the server stops letting clients register. A secret the
// server insists on goes only to its token endpoint, by the way it registered, on the server's own
// site, and is never logged or answered. Where Homing registers must be on the server's own site too,
// as New Relic's is on another host of it, so nothing is sent anywhere else; a server that refuses
// public clients, or registers anything else, stays refused, and one that
// takes Homing's client metadata document is never registered with. Registering counts as asking the
// server once more. The mix-ups from #208 still get no code, no refresh token and no secret. The
// servers are stand-ins (test/service.ts).

import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { accessToken, ConnectionUnusable } from '../src/connections.ts';
import { connectorsFor } from '../src/connectors.ts';
import { authDatabaseUrl } from '../src/db.ts';
import { developmentSecret, startServer, type Homing } from '../src/server.ts';
import { provedAs, ServiceRefused } from '../src/service.ts';
import { vault } from '../src/vault.ts';
import { testAssistants } from './assistant.ts';
import { admin, db, member, type Member } from './helpers.ts';
import { inTestDatabase } from './reset.ts';
import { guardFor, ServiceStandIn } from './service.ts';

let homing: Homing;
/** Every stand-in a test started, and those Homing may reach. One left out stands for a server on a private address. */
let started: ServiceStandIn[] = [];
let reachable: ServiceStandIn[] = [];
const guard = guardFor(() => reachable);
/** A Linear that takes Homing's client metadata document, and a server inside the network. */
let linear: ServiceStandIn;
let inside: ServiceStandIn;

/** Everything Homing wrote to its log while a test ran. */
let logged: string[] = [];
const write = { log: console.log, error: console.error, warn: console.warn };

before(async () => {
  linear = await new ServiceStandIn('documented.service.test').start();
  inside = await new ServiceStandIn('inside-registration.service.test').start();
  started = [linear, inside];
  reachable = [linear];
  homing = await startServer(db, { port: 0, host: '127.0.0.1', authDatabase: inTestDatabase(authDatabaseUrl), microsoft: null, guard, ...testAssistants, logRequests: true });
  for (const level of ['log', 'error', 'warn'] as const) console[level] = (...said: unknown[]) => void logged.push(said.map(String).join(' '));
});

after(async () => {
  Object.assign(console, write);
  await homing.close();
  await Promise.all(started.map((standIn) => standIn.close()));
});

beforeEach(() => {
  for (const standIn of started) standIn.reset();
  logged = [];
});

/**
 * A server Homing reaches that takes only registered clients and, unless a test says otherwise, lets Homing register itself,
 * under a name of its own, on service.test or, given a whole host, there, answering on other hosts too where a test says.
 */
async function registering(name: string, set: Partial<Pick<ServiceStandIn, 'registers' | 'issuesSecret' | 'secretLifetime' | 'refusesPublic' | 'sendsIssuer' | 'scopesListed' | 'authMethodsListed'>> = {}, also: string[] = []): Promise<ServiceStandIn> {
  const standIn = await new ServiceStandIn(name.includes('.') ? name : `${name}.service.test`, { also }).start();
  Object.assign(standIn, { registeredOnly: true, registers: true }, set);
  started.push(standIn);
  reachable.push(standIn);
  return standIn;
}

const callback = () => new URL('/connections/service/callback', homing.url).toString();
const broker = () => ({ sql: db, vault: vault(developmentSecret), connectors: connectorsFor({ service: { home: () => homing.url, guard, sql: db, vault: vault(developmentSecret) } }) });

/** Asks to add a service by its address, as the screen does. */
const ask = (who: Member, standIn: ServiceStandIn, name: string) => who.browser.json(`/api/spaces/${who.personalSpaceId}/connections/service`, { address: standIn.address, name });

/** Where the person lands back in Homing, after adding a service and signing in on its page, as the stand-in sends them back. */
async function addService(who: Member, standIn: ServiceStandIn, name: string): Promise<string | null> {
  const asked = await ask(who, standIn, name);
  assert.equal(asked.status, 200, JSON.stringify(asked.body));
  const back = new URL(await standIn.signIn(asked.body.url as string));
  return (await who.browser.fetch(back.pathname + back.search)).headers.get('location');
}

const connected = (who: Member) => `/spaces/${who.personalSpaceId}/connections?connection=connected`;

/** Someone's live connections to services. */
const servicesOf = async (who: Member) => [...await admin<{ id: string; tenant: string; status: string }[]>`
  select id, tenant, status from connections where person_id = ${who.id} and provider = 'service' and revoked_at is null order by connected_at
`];

/** Homing's registrations with a stand-in, as kept, oldest first. */
const registrationAt = async (standIn: ServiceStandIn) => [...await admin<{ clientId: string; authMethod: string; clientSecret: Uint8Array | null; secretExpiresAt: Date | null }[]>`
  select client_id, auth_method, client_secret, secret_expires_at from registrations where origin = 'homing' and tenant = ${standIn.issuer} order by registered_at
`];

/** Uses a connection once its access token ran out, so Homing refreshes it. */
async function refreshed(who: Member, connection: string): Promise<string> {
  await admin`update credentials set access_expires_at = now() - interval '1 minute' where connection_id = ${connection}`;
  return accessToken(broker(), who.id, connection);
}

test('Ana adds a server that takes only registered clients, and Homing registers once, as a public client, which Ben uses too when he connects later', async () => {
  const miro = await registering('miro');
  const [ana, ben] = [await member(homing.url, 'Ana'), await member(homing.url, 'Ben')];
  assert.equal(await addService(ana, miro, 'Acme’s Miro'), connected(ana));

  // Homing asked to be what its client metadata document says, with its one redirect, for the web, and for no scope, as the server lists none.
  assert.deepEqual(miro.registrations, [{
    client_name: 'Homing',
    client_uri: new URL('/', homing.url).toString(),
    redirect_uris: [callback()],
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    token_endpoint_auth_method: 'none',
    application_type: 'web',
  }]);
  const [client] = miro.clientsRegistered;
  assert.equal(miro.lastSignIn!.get('client_id'), client);
  assert.equal(miro.documentsRead, 0);
  assert.deepEqual(await registrationAt(miro), [{ clientId: client, authMethod: 'none', clientSecret: null, secretExpiresAt: null }]);
  assert.ok(logged.some((line) => line.includes('registered with miro.service.test')), logged.join('\n'));

  // Ben connects his own, and Homing signs him in as the client it registered, without registering again.
  assert.equal(await addService(ben, miro, 'Beta’s Miro'), connected(ben));
  assert.equal(miro.registrations.length, 1);
  assert.equal(miro.lastSignIn!.get('client_id'), client);

  // Each refreshes as that client.
  for (const who of [ana, ben]) {
    const [{ id }] = await servicesOf(who);
    assert.ok(miro.issued.includes(await refreshed(who, id)));
  }
  assert.equal(miro.registrations.length, 1);
});

test('a server that forgot Homing’s registration needs Ana to sign in again, and her sign-in registers once more, which Ben then uses', async () => {
  const forgetful = await registering('forgetful');
  const [ana, ben] = [await member(homing.url, 'Ana'), await member(homing.url, 'Ben')];
  assert.equal(await addService(ana, forgetful, 'Acme’s tracker'), connected(ana));
  const [first] = forgetful.clientsRegistered;
  const [{ id }] = await servicesOf(ana);

  // The server forgets every client it registered: refreshing Ana's tokens is refused as invalid_client.
  forgetful.forget();
  await assert.rejects(refreshed(ana, id), (error) => error instanceof ConnectionUnusable && error.reason === 'needs attention');
  assert.ok(logged.some((line) => line.includes('forgetful.service.test no longer knows one of Homing’s registrations there')), logged.join('\n'));

  // Signing in again registers once more, and says so.
  const again = await ana.browser.json(`/api/spaces/${ana.personalSpaceId}/connections/service`, { again: id });
  const back = new URL(await forgetful.signIn(again.body.url as string));
  assert.equal((await ana.browser.fetch(back.pathname + back.search)).headers.get('location'), connected(ana));
  assert.equal(forgetful.registrations.length, 2);
  const [second] = forgetful.clientsRegistered;
  assert.notEqual(second, first);
  assert.ok(logged.some((line) => line.includes('registered with forgetful.service.test again, since it no longer knew Homing')), logged.join('\n'));
  assert.deepEqual((await servicesOf(ana)).map((one) => [one.id, one.status]), [[id, 'connected']]);

  // Ben uses the new one.
  assert.equal(await addService(ben, forgetful, 'Beta’s tracker'), connected(ben));
  assert.equal(forgetful.registrations.length, 2);
  assert.equal(forgetful.lastSignIn!.get('client_id'), second);
});

test('a secret that runs out within the time a sign-in takes is registered again before anyone signs in with it', async () => {
  const expiring = await registering('expiring', { issuesSecret: 'client_secret_post', secretLifetime: 300 });
  const [ana, ben] = [await member(homing.url, 'Ana'), await member(homing.url, 'Ben')];
  assert.equal(await addService(ana, expiring, 'Acme’s tracker'), connected(ana));
  assert.ok((await registrationAt(expiring))[0].secretExpiresAt! > new Date());
  assert.equal(await addService(ben, expiring, 'Beta’s tracker'), connected(ben));
  assert.equal(expiring.registrations.length, 2);
  assert.ok(logged.some((line) => line.includes('registered with expiring.service.test again, since Homing’s secret there runs out')), logged.join('\n'));
});

test('a secret the server insists on goes only to its token endpoint, as it says, and is never in the database as it is, an answer or the log', async () => {
  for (const method of ['client_secret_post', 'client_secret_basic'] as const) {
    const secretive = await registering(method.replaceAll('_', '-'), { issuesSecret: method });
    const ana = await member(homing.url, 'Ana');
    assert.equal(await addService(ana, secretive, 'Acme’s tracker'), connected(ana));
    const [{ id }] = await servicesOf(ana);
    assert.ok(secretive.issued.includes(await refreshed(ana, id)));
    const [secret] = secretive.secretsIssued;

    // At the token endpoint, the code and the refresh, by the way the server registered Homing: in the form, or by HTTP Basic.
    const tokens = secretive.received.filter((one) => one.startsWith('POST /token '));
    assert.equal(tokens.length, 2);
    for (const one of tokens) {
      const basic = one.includes(`"authorization":"Basic ${Buffer.from(`${secretive.clientsRegistered[0]}:${secret}`).toString('base64')}"`);
      assert.equal(basic ? 'client_secret_basic' : one.includes(`client_secret=${secret}`) ? 'client_secret_post' : 'none', method);
    }
    // Nowhere else, on any server.
    for (const standIn of started) {
      for (const one of standIn.received) assert.ok(!one.includes(secret) || (standIn === secretive && one.startsWith('POST /token ')), `${standIn.host}: ${one.slice(0, 40)}`);
    }
    // Sealed, so the database never holds it as it is.
    const [kept] = await registrationAt(secretive);
    assert.equal(kept.authMethod, method);
    assert.ok(!Buffer.from(kept.clientSecret!).includes(secret));
    const answers = [JSON.stringify((await ana.browser.json(`/api/spaces/${ana.personalSpaceId}/connections`)).body), JSON.stringify((await ana.browser.json('/api/connections')).body)];
    for (const text of [...answers, ...logged]) assert.ok(!text.includes(secret), 'the secret was in an answer or the log');
  }
});

test('Homing registers where the issuer’s own site says, as New Relic’s does on another host of it, and the secret goes only to a token endpoint on that site', async () => {
  // Like New Relic, whose authorization server is oauth2.service.newrelic.com and which registers clients at dcr.service.newrelic.com.
  const relic = await registering('relic', { issuesSecret: 'client_secret_post' }, ['dcr-relic.service.test', 'token-relic.service.test']);
  relic.registrationEndpoint = 'https://dcr-relic.service.test/register';
  relic.tokenEndpoint = 'https://token-relic.service.test/token';
  const ana = await member(homing.url, 'Ana');
  assert.equal(await addService(ana, relic, 'Acme’s monitoring'), connected(ana));
  const [{ id }] = await servicesOf(ana);
  assert.ok(relic.issued.includes(await refreshed(ana, id)));

  const at = (what: string) => relic.asked.flatMap((one, index) => (one === what ? [relic.hosts[index]] : []));
  assert.deepEqual(at('POST /register'), ['dcr-relic.service.test']);
  // The code, then the refresh, each with the secret, at the token endpoint on its other host, and the secret nowhere else.
  assert.deepEqual(at('POST /token'), ['token-relic.service.test', 'token-relic.service.test']);
  const [secret] = relic.secretsIssued;
  const carried = started.flatMap((standIn) => standIn.received.filter((one) => one.includes(secret)));
  assert.equal(carried.length, 2);
  for (const one of carried) assert.ok(one.startsWith('POST /token ') && one.includes('"host":"token-relic.service.test'), one.slice(0, 80));
});

test('a client secret goes only to the token endpoint the metadata names, on the issuer’s own site, whatever else it names', () => {
  const sent = (token: string, to = token) => {
    const params = new URLSearchParams();
    try {
      provedAs({ issuer: 'https://my.mollie.com', token_endpoint: token }, 'client-1', { secret: 'secret-1', method: 'client_secret_post' })(new Headers(), params, to);
    } catch (error) {
      return error instanceof ServiceRefused ? error.code : String(error);
    }
    return params.get('client_secret');
  };
  // On another host of the issuer's site, as Mollie's is.
  assert.equal(sent('https://api.mollie.com/oauth2/tokens'), 'secret-1');
  // On another site, even where the metadata names it, and anywhere but where it names: nothing is sent.
  assert.equal(sent('https://login.example.com/token'), 'elsewhere');
  assert.equal(sent('https://mollie.vercel.app/token'), 'elsewhere');
  assert.equal(sent('https://api.mollie.com/oauth2/tokens', 'https://api.mollie.com/oauth2/other'), 'elsewhere');
});

test('where Homing registers must be on the server’s own site, over https: on another site, or on a private address, nothing is sent there and nothing is registered', async () => {
  const strayed = await registering('strayed');
  const other = await registering('registrar.elsewhere.test');
  const ana = await member(homing.url, 'Ana');
  // On another site, whose server would register Homing: the server's sign-in isn't one Homing can use.
  strayed.registrationEndpoint = `${other.issuer}/register`;
  assert.deepEqual((await ask(ana, strayed, 'Acme’s tracker')).body, { field: 'address', message: 'That server’s sign-in isn’t one Homing can use, so nothing was connected.' });
  // On its own site, at a host that resolves to a private address, or at the server inside: Homing reaches no server there.
  for (const address of ['https://private.service.test/register', `${inside.issuer}/register`]) {
    strayed.registrationEndpoint = address;
    assert.deepEqual((await ask(ana, strayed, 'Acme’s tracker')).body, { field: 'address', message: 'Homing couldn’t reach an MCP server at that address. Check it and try again.' }, address);
  }
  strayed.registrationEndpoint = `${strayed.issuer.replace('https:', 'http:')}/register`;
  assert.deepEqual((await ask(ana, strayed, 'Acme’s tracker')).body, { field: 'address', message: 'Homing connects only to an address that starts with https:// and has no port number.' });

  assert.deepEqual([...strayed.registrations, ...other.registrations], []);
  assert.ok(![...strayed.asked, ...other.asked].includes('POST /register'));
  assert.deepEqual(inside.asked, []);
  assert.deepEqual(await registrationAt(strayed), []);
  assert.deepEqual(await servicesOf(ana), []);
});

test('a server that refuses public clients, or offers no registration, takes only apps registered in advance, as before', async () => {
  const refusing = await registering('refusing', { refusesPublic: true });
  const closed = await registering('closed', { registers: false });
  const ana = await member(homing.url, 'Ana');
  for (const standIn of [refusing, closed]) {
    const asked = await ask(ana, standIn, 'Acme’s tracker');
    assert.deepEqual([asked.status, asked.body.message], [409, 'That server takes only apps registered with it in advance, so Homing can’t connect to it.']);
    assert.deepEqual(await registrationAt(standIn), []);
  }
  assert.equal(refusing.registrations.length, 1);
  assert.ok(!logged.some((line) => /password/i.test(line)), logged.join('\n'));
  assert.deepEqual(await servicesOf(ana), []);
});

test('a server that takes Homing’s client metadata document is never registered with, even where it lets clients register', async () => {
  linear.registers = true;
  const ana = await member(homing.url, 'Ana');
  assert.equal(await addService(ana, linear, 'Acme’s Linear'), connected(ana));
  assert.equal(linear.lastSignIn!.get('client_id'), new URL('/oauth/client.json', homing.url).toString());
  assert.deepEqual(linear.registrations, []);
  assert.deepEqual(await registrationAt(linear), []);
  linear.registers = false;
});

test('registering counts as asking the server once more, within the ten times an hour Homing asks servers for a person', async () => {
  const counted = await registering('counted');
  const ana = await member(homing.url, 'Ana');
  for (let tries = 0; tries < 9; tries++) assert.equal((await ask(ana, linear, 'Acme’s Linear')).status, 200);
  // The tenth try is allowed, and registering would be the eleventh.
  const tenth = await ask(ana, counted, 'Acme’s tracker');
  assert.deepEqual([tenth.status, tenth.body.message], [409, 'You tried to connect a service ten times in the last hour, which is as often as Homing asks servers for you. Try again later.']);
  assert.deepEqual(counted.registrations, []);
});

test('with a registered client, a server that names another authorization server, before Ana is back or once she’s connected, gets no code, no refresh token and no secret', async () => {
  const mixed = await registering('mixed', { issuesSecret: 'client_secret_post', sendsIssuer: false });
  const elsewhere = await registering('elsewhere-registrar', { issuesSecret: 'client_secret_post', sendsIssuer: false });
  const ana = await member(homing.url, 'Ana');

  // Ana signed in at the server's own; by the time she's back, its metadata names the other one.
  const asked = await ask(ana, mixed, 'Acme’s tracker');
  const back = new URL(await mixed.signIn(asked.body.url as string));
  mixed.authorizationServer = elsewhere.issuer;
  assert.equal((await ana.browser.fetch(back.pathname + back.search)).headers.get('location'), `/spaces/${ana.personalSpaceId}/connections?connection=failed`);
  assert.deepEqual([...mixed.asked, ...elsewhere.asked].filter((one) => one === 'POST /token'), []);
  assert.deepEqual(await servicesOf(ana), []);

  // Connected, then the server names the other one: refreshing gets nothing anywhere, and Ana signs in again.
  mixed.authorizationServer = undefined;
  assert.equal(await addService(ana, mixed, 'Acme’s tracker'), connected(ana));
  const [{ id }] = await servicesOf(ana);
  mixed.asked = [];
  elsewhere.asked = [];
  mixed.authorizationServer = elsewhere.issuer;
  await assert.rejects(refreshed(ana, id), (error) => error instanceof ConnectionUnusable && error.reason === 'needs attention');
  assert.deepEqual([...mixed.asked, ...elsewhere.asked].filter((one) => one === 'POST /token'), []);

  // Its secret never reached the other server, which Homing never registered with either.
  const [secret] = mixed.secretsIssued;
  assert.ok(!elsewhere.received.some((one) => one.includes(secret)));
  assert.deepEqual(elsewhere.registrations, []);
});

test('Homing registers for the scopes the server lists, the same whichever of its servers someone connects, never those one server’s challenge names', async () => {
  const scoped = await registering('scoped', { scopesListed: ['boards:read', 'boards:write'] });
  const ana = await member(homing.url, 'Ana');
  assert.equal(await addService(ana, scoped, 'Acme’s boards'), connected(ana));
  assert.deepEqual(scoped.registrations.map((asked) => asked.scope), ['boards:read boards:write']);
  // Ana still asks for what the server's challenge names.
  assert.equal(scoped.lastSignIn!.get('scope'), 'read write');
});

test('a server that stops letting clients register, or names where they register on another site, keeps the connections made and the sign-ins with Homing’s registration there', async () => {
  const dropping = await registering('dropping');
  const [ana, ben] = [await member(homing.url, 'Ana'), await member(homing.url, 'Ben')];
  assert.equal(await addService(ana, dropping, 'Acme’s tracker'), connected(ana));
  const [{ id }] = await servicesOf(ana);
  const started = await ask(ben, dropping, 'Beta’s tracker');
  for (const change of [() => void (dropping.registers = false), () => Object.assign(dropping, { registers: true, registrationEndpoint: 'https://registrar.elsewhere.test/register' })]) {
    change();
    assert.ok(dropping.issued.includes(await refreshed(ana, id)));
  }
  // Ben signed in before it changed, and comes back after: he's connected, and Cara signs in with the same registration.
  const back = new URL(await dropping.signIn(started.body.url as string));
  assert.equal((await ben.browser.fetch(back.pathname + back.search)).headers.get('location'), connected(ben));
  const cara = await member(homing.url, 'Cara');
  assert.equal(await addService(cara, dropping, 'Acme’s tracker'), connected(cara));
  assert.equal(dropping.registrations.length, 1);
  assert.deepEqual((await servicesOf(ana)).map((one) => one.status), ['connected']);
});

test('a registration that changes the redirect, drops a grant, proves the client another way, or brings no usable secret or id, takes only apps registered in advance, and nothing is kept', async () => {
  const odd = await registering('odd');
  // Each tries once, within the ten times an hour Homing asks servers for a person.
  const ask = async (standIn: ServiceStandIn) => {
    const ana = await member(homing.url, 'Ana');
    return { ana, asked: await ana.browser.json(`/api/spaces/${ana.personalSpaceId}/connections/service`, { address: standIn.address, name: 'Acme’s tracker' }) };
  };
  for (const answer of [
    { redirect_uris: ['https://elsewhere.test/callback'] },
    { redirect_uris: [callback(), 'https://elsewhere.test/callback'] },
    { grant_types: ['refresh_token'] },
    { grant_types: ['authorization_code'] },
    { token_endpoint_auth_method: 'private_key_jwt', client_secret: 'a-secret-for-nothing' },
    { token_endpoint_auth_method: 'client_secret_post' },
    { token_endpoint_auth_method: 'client_secret_basic', client_secret: 'sécret' },
    { token_endpoint_auth_method: 'client_secret_post', client_secret: 'x'.repeat(1001) },
  ]) {
    odd.registrationAnswer = answer;
    const { ana, asked } = await ask(odd);
    assert.deepEqual([asked.status, asked.body.message], [409, 'That server takes only apps registered with it in advance, so Homing can’t connect to it.'], JSON.stringify(answer));
    assert.deepEqual(await servicesOf(ana), []);
  }
  for (const client of ['client\n1', '', 'x'.repeat(1001)]) {
    odd.registrationAnswer = { client_id: client };
    const { asked } = await ask(odd);
    assert.deepEqual([asked.status, asked.body.message], [409, 'That server’s sign-in isn’t one Homing can use, so nothing was connected.'], JSON.stringify(client));
  }
  assert.equal(odd.registrations.length, 11);
  assert.deepEqual(await registrationAt(odd), []);
});

test('a secret whose end isn’t a time Homing can keep never runs out', async () => {
  for (const until of [1e20, 1.5, 253402300800, '1700000000']) {
    const lasting = await registering(`lasting-${String(until).replace('.', '-')}`, { issuesSecret: 'client_secret_post' });
    lasting.registrationAnswer = { client_secret_expires_at: until };
    const ana = await member(homing.url, 'Ana');
    assert.equal(await addService(ana, lasting, 'Acme’s tracker'), connected(ana));
    assert.deepEqual((await registrationAt(lasting)).map((one) => one.secretExpiresAt), [null]);
  }
});

test('a secret goes by the way the server registered it, even where its metadata lists only public clients', async () => {
  for (const method of ['client_secret_post', 'client_secret_basic'] as const) {
    const unlisted = await registering(`unlisted-${method.replaceAll('_', '-')}`, { issuesSecret: method, authMethodsListed: ['none'] });
    const ana = await member(homing.url, 'Ana');
    assert.equal(await addService(ana, unlisted, 'Acme’s tracker'), connected(ana));
    const [{ id }] = await servicesOf(ana);
    assert.ok(unlisted.issued.includes(await refreshed(ana, id)));
  }
});

test('when the server refuses Ben’s client as unknown, his new sign-in registers again, and Ana’s connection keeps the registration it was made with', async () => {
  const fickle = await registering('fickle', { issuesSecret: 'client_secret_post' });
  const [ana, ben] = [await member(homing.url, 'Ana'), await member(homing.url, 'Ben')];
  assert.equal(await addService(ana, fickle, 'Acme’s tracker'), connected(ana));
  assert.equal(await addService(ben, fickle, 'Beta’s tracker'), connected(ben));
  const [first] = fickle.clientsRegistered;
  const [[anas], [bens]] = [await servicesOf(ana), await servicesOf(ben)];

  // For reasons of its own, the server refuses Ben's refresh as from a client it doesn't know, which it still knows for Ana.
  fickle.tokenError = 'invalid_client';
  await assert.rejects(refreshed(ben, bens.id), (error) => error instanceof ConnectionUnusable && error.reason === 'needs attention');
  fickle.tokenError = undefined;
  const again = await ben.browser.json(`/api/spaces/${ben.personalSpaceId}/connections/service`, { again: bens.id });
  const back = new URL(await fickle.signIn(again.body.url as string));
  assert.equal((await ben.browser.fetch(back.pathname + back.search)).headers.get('location'), connected(ben));
  const second = fickle.clientsRegistered.find((client) => client !== first)!;
  assert.equal(fickle.lastSignIn!.get('client_id'), second);

  // Each refreshes as the client they signed in as, Ana with the first registration's secret.
  assert.ok(fickle.issued.includes(await refreshed(ana, anas.id)));
  assert.ok(fickle.issued.includes(await refreshed(ben, bens.id)));
  assert.deepEqual((await registrationAt(fickle)).map((one) => one.clientId), [first, second]);
});

test('a server named with a trailing slash and without is one issuer, with one registration', async () => {
  const slashed = await registering('slashed');
  const [ana, ben] = [await member(homing.url, 'Ana'), await member(homing.url, 'Ben')];
  slashed.authorizationServer = `${slashed.issuer}/`;
  assert.equal(await addService(ana, slashed, 'Acme’s tracker'), connected(ana));
  slashed.authorizationServer = undefined;
  assert.equal(await addService(ben, slashed, 'Beta’s tracker'), connected(ben));
  assert.equal(slashed.registrations.length, 1);
  assert.equal((await registrationAt(slashed)).length, 1);
});

test('Ana and Ben connecting at once both use the registration kept first, and only that one is said to be made', async () => {
  const together = await registering('together');
  together.registersTogether = 2;
  const [ana, ben] = [await member(homing.url, 'Ana'), await member(homing.url, 'Ben')];
  const asked = await Promise.all([ask(ana, together, 'Acme’s tracker'), ask(ben, together, 'Beta’s tracker')]);
  assert.equal(together.registrations.length, 2);
  const [kept] = await registrationAt(together);
  assert.deepEqual(asked.map((one) => new URL(one.body.url as string).searchParams.get('client_id')), [kept.clientId, kept.clientId]);
  assert.equal((await registrationAt(together)).length, 1);
  assert.equal(logged.filter((line) => line.includes('registered with together.service.test')).length, 1, logged.join('\n'));
});

test('of two registrations kept with an issuer at once, the first is kept, and the second is given it', async () => {
  const issuer = 'https://racing.service.test';
  let second: Promise<{ kept: string }[]> | undefined;
  let meanwhile: string | undefined;
  await admin.begin(async (tx) => {
    await tx`select keep_service_registration(${issuer}, 'first', 'none', null, null, null)`;
    // The second waits while the first is being kept.
    second = Promise.resolve(admin<{ kept: string }[]>`select keep_service_registration(${issuer}, 'second', 'none', null, null, null) as kept`);
    meanwhile = await Promise.race([second.then(() => 'kept'), new Promise<string>((resolve) => setTimeout(() => resolve('waiting'), 300))]);
  });
  assert.equal(meanwhile, 'waiting');
  assert.deepEqual((await second!).map((one) => one.kept), ['first']);
  assert.deepEqual([...await admin<{ clientId: string }[]>`select client_id from registrations where origin = 'homing' and tenant = ${issuer}`].map((one) => one.clientId), ['first']);
});
