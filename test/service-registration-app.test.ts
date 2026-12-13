// Issue #190: a service whose server takes only clients registered with it, such as Miro's, where
// it lets Homing register itself (RFC 7591, spec §7). Ana adds it and signs in, and Homing registers
// once, as a public client, for everyone on this Homing: Ben connecting later uses the same
// registration. A server that forgot Homing gets one new registration at the next sign-in, and one
// whose secret runs out gets a new one before it does. A secret the server insists on goes only to
// its token endpoint, by the way it says, and is never logged or answered. Where Homing registers
// must be on the server's own host, so nothing is sent anywhere else; a server that refuses public
// clients stays refused, and one that takes Homing's client metadata document is never registered
// with. Registering counts as asking the server once more. The mix-ups from #208 still get no code,
// no refresh token and no secret. The servers are stand-ins (test/service.ts).

import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { accessToken, ConnectionUnusable } from '../src/connections.ts';
import { connectorsFor } from '../src/connectors.ts';
import { authDatabaseUrl } from '../src/db.ts';
import { developmentSecret, startServer, type Homing } from '../src/server.ts';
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

/** A server Homing reaches that takes only registered clients and, unless a test says otherwise, lets Homing register itself, under a name of its own. */
async function registering(name: string, set: Partial<Pick<ServiceStandIn, 'registers' | 'issuesSecret' | 'secretLifetime' | 'refusesPublic' | 'sendsIssuer'>> = {}): Promise<ServiceStandIn> {
  const standIn = await new ServiceStandIn(`${name}.service.test`).start();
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

/** Homing's registration with a stand-in, as kept. */
const registrationAt = async (standIn: ServiceStandIn) => [...await admin<{ clientId: string; authMethod: string; clientSecret: Uint8Array | null; secretExpiresAt: Date | null }[]>`
  select client_id, auth_method, client_secret, secret_expires_at from service_registrations where issuer = ${standIn.issuer}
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

  // Homing asked to be what its client metadata document says, with its one redirect, for the web, for the scopes it asks for.
  assert.deepEqual(miro.registrations, [{
    client_name: 'Homing',
    client_uri: new URL('/', homing.url).toString(),
    redirect_uris: [callback()],
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    token_endpoint_auth_method: 'none',
    application_type: 'web',
    scope: 'read write',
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
  assert.ok(logged.some((line) => line.includes('forgetful.service.test no longer knows Homing’s registration there')), logged.join('\n'));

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

test('where Homing registers must be on the server’s own host, over https: elsewhere, or on a private address, nothing is sent there and nothing is registered', async () => {
  const strayed = await registering('strayed');
  const other = await registering('other-registrar');
  const ana = await member(homing.url, 'Ana');
  const unusable = { field: 'address', message: 'That server’s sign-in isn’t one Homing can use, so nothing was connected.' };
  for (const address of [`${other.issuer}/register`, 'https://private.service.test/register', `${inside.issuer}/register`]) {
    strayed.registrationEndpoint = address;
    const asked = await ask(ana, strayed, 'Acme’s tracker');
    assert.deepEqual([asked.status, asked.body], [409, unusable], address);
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
