// Connecting a Google account, for its Gmail (spec §7, §8, guarantee 5). Ana connects her work
// mailbox at Acme, a Google Workspace account, in Acme, only for her, and her personal Gmail in her
// own space, each on Google's own page. Google gives a refresh token only when someone consents, so
// Homing asks for that every time and keeps the one token through every refresh, and a sign-in Google
// stops taking needs Ana until she signs in again. Saying no, or unticking her mail on Google's page,
// connects nothing. Google is a stand-in that keeps Google's side of the rules.

import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, test } from 'node:test';
import { accessToken, ConnectionUnusable } from '../src/connections.ts';
import { connectorsFor } from '../src/connectors.ts';
import { authDatabaseUrl } from '../src/db.ts';
import { gmailRead } from '../src/google.ts';
import { developmentSecret, startServer, type Homing } from '../src/server.ts';
import { addMember, createSpace } from '../src/spaces.ts';
import { vault } from '../src/vault.ts';
import { testAssistants } from './assistant.ts';
import { admin, as, db, member, placesOf, startConnecting, type Member } from './helpers.ts';
import { googleAccount, GoogleStandIn, type Account } from './google.ts';
import { inTestDatabase } from './reset.ts';

const keys = vault(developmentSecret);
let google: GoogleStandIn;
let homing: Homing;
let ana: Member, cara: Member;
let acme: string;

/** What someone's browser is sent to, to connect Google in a space. */
async function start(who: Member, space: string, body: Record<string, unknown> = {}) {
  const started = await startConnecting(who, 'google', space, body);
  assert.equal(started.status, 200, JSON.stringify(started.body));
  return started.body.url as string;
}

/** Google sends the browser back; Homing answers with where to go next. */
async function back(who: Member, callback: string) {
  const url = new URL(callback);
  const answer = await who.browser.fetch(url.pathname + url.search);
  assert.equal(answer.status, 302);
  return answer.headers.get('location')!;
}

/** Someone connects an account in a space, all the way, and gets its place there. */
async function connect(who: Member, space: string, account: Account) {
  assert.equal(await back(who, google.signIn(await start(who, space), account)), `/spaces/${space}/connections?connection=connected`, logged.join('\n'));
  return (await placesOf(who, space)).find((place) => place.connection.address === account.address)!;
}

const accounts = async (who: Member) => (await who.browser.json('/api/connections')).body.connections as { id: string; address: string; status: string }[];
const connectionsOfAna = async () => (await admin`select count(*)::int as count from connections where person_id = ${ana.id}`)[0].count as number;
const broker = () => ({ sql: db, vault: keys, connectors: connectorsFor({ google: google.settings() }) });
const expire = (connection: string) => admin`update credentials set access_expires_at = now() - interval '1 minute' where connection_id = ${connection}`;

// What Homing writes to its log while each test runs, so a test can show no token is in it.
let logged: string[] = [];
const original = { log: console.log, error: console.error, warn: console.warn };
beforeEach(() => {
  logged = [];
});

before(async () => {
  google = await new GoogleStandIn().start();
  for (const level of ['log', 'error', 'warn'] as const) {
    console[level] = (...values: unknown[]) => void logged.push(values.map((value) => (value instanceof Error ? `${value.message} ${value.stack}` : String(value))).join(' '));
  }
  homing = await startServer(db, { port: 0, host: '127.0.0.1', authDatabase: inTestDatabase(authDatabaseUrl), microsoft: null, google: google.settings(), ...testAssistants });
  [ana, cara] = [await member(homing.url, 'Ana'), await member(homing.url, 'Cara')];
  acme = await as(ana, async (s) => {
    const space = await createSpace(s, { name: 'Acme' });
    await addMember(s, space, cara.id);
    return space;
  });
});

after(async () => {
  Object.assign(console, original);
  await homing.close();
  await google.close();
});

test('Ana connects her work mailbox in Acme, only for her, signing in on Google’s page', async () => {
  const address = new URL(await start(ana, acme));
  const asked = address.searchParams;
  assert.equal(address.origin + address.pathname, `${google.url}/o/oauth2/v2/auth`);
  assert.equal(asked.get('client_id'), google.clientId);
  assert.equal(asked.get('redirect_uri'), new URL('/connections/google/callback', homing.url).toString());
  assert.equal(asked.get('scope'), `openid email profile ${gmailRead}`);
  // A refresh token comes only with consent, so Homing asks for it every time, and lets Ana pick which account.
  assert.deepEqual(
    ['response_type', 'code_challenge_method', 'access_type', 'prompt', 'include_granted_scopes'].map((name) => asked.get(name)),
    ['code', 'S256', 'offline', 'consent select_account', 'true'],
  );
  for (const name of ['state', 'nonce', 'code_challenge']) assert.ok((asked.get(name) ?? '').length >= 32, name);

  const account = googleAccount('Ana', 'acme.test');
  assert.equal(await back(ana, google.signIn(address.toString(), account)), `/spaces/${acme}/connections?connection=connected`);
  const [place] = await placesOf(ana, acme);
  assert.deepEqual(
    { kind: place.kind, service: place.connection.service, address: place.connection.address, name: place.connection.name, can: place.connection.can, status: place.connection.status },
    { kind: 'mailbox', service: 'Google', address: account.address, name: 'Ana Berg', can: ['read mail'], status: 'connected' },
  );
  // The account is its Workspace domain and its id at Google, with what Google granted, as Homing names it.
  const [stored] = await admin`select id, tenant, account, scopes from connections where person_id = ${ana.id} and account = ${account.sub}`;
  assert.deepEqual({ ...stored, id: undefined, scopes: [...stored.scopes].sort() }, { id: undefined, tenant: 'acme.test', account: account.sub, scopes: ['email', gmailRead, 'openid', 'profile'].sort() });
  // Cara, in Acme with her, sees nothing of it.
  assert.deepEqual(await placesOf(cara, acme), []);

  // At rest the tokens are sealed, bound to the connection, and open only with the server's secret.
  const [credentials] = await admin`select refresh_token, access_token from credentials where connection_id = ${stored.id}`;
  const [accessText, refreshText] = google.issued.slice(-2);
  for (const [sealed, token] of [[credentials.refreshToken, refreshText], [credentials.accessToken, accessText]] as const) assert.ok(!Buffer.from(sealed).includes(token));
  assert.equal(keys.open(credentials.refreshToken, `connection ${stored.id} refresh token`), refreshText);

  // Nothing Homing answered or logged holds a token.
  const answers = JSON.stringify([await placesOf(ana, acme), await accounts(ana), (await ana.browser.json('/api/me')).body]);
  for (const token of google.issued) {
    assert.ok(!answers.includes(token));
    assert.ok(!logged.join('\n').includes(token));
  }
});

test('Ana’s personal Gmail connects too, as a personal account, however Google writes its issuer', async () => {
  for (const issuer of ['url', 'host'] as const) {
    google.writeIssuerAs(issuer);
    const personal = googleAccount('Ana');
    const place = await connect(ana, ana.personalSpaceId, personal);
    assert.deepEqual([place.connection.address, place.connection.service, place.connection.status], [personal.address, 'Google', 'connected']);
    const [stored] = await admin`select tenant, account from connections where id = ${place.connection.id}`;
    assert.deepEqual(stored, { tenant: 'personal', account: personal.sub });
  }
  google.writeIssuerAs('url');
});

describe('connecting nothing', () => {
  test('when Ana says no on Google’s page, unticks reading her mail there, or signs in with an account without Gmail', async () => {
    const before = await connectionsOfAna();
    assert.equal(await back(ana, google.decline(await start(ana, acme))), `/connections/add/google?connection=declined&space=${acme}`);
    // Granting less than asked: everything but her mail, which Homing can't do without.
    assert.equal(await back(ana, google.signIn(await start(ana, acme), googleAccount('Ana', 'acme.test'), { only: [] })), `/connections/add/google?connection=declined&space=${acme}`);
    assert.equal(await back(ana, google.signIn(await start(ana, acme), { ...googleAccount('Ana', 'acme.test'), noMailbox: true })), `/connections/add/google?connection=no-mailbox&space=${acme}`);
    assert.equal(await connectionsOfAna(), before);
  });

  test('with a code used before, one that expired, or an ID token for another sign-in, another client or from another issuer', async () => {
    const before = await connectionsOfAna();
    const account = googleAccount('Ana', 'acme.test');
    const first = google.signIn(await start(ana, acme), account);
    assert.equal(await back(ana, first), `/spaces/${acme}/connections?connection=connected`);
    // The used code, brought back with a fresh attempt's state: Google refuses it.
    const fresh = new URL(google.signIn(await start(ana, acme), account));
    fresh.searchParams.set('code', new URL(first).searchParams.get('code')!);
    assert.equal(await back(ana, fresh.toString()), `/connections/add/google?connection=expired&space=${acme}`);
    // A code never used, but issued for another attempt's PKCE challenge.
    const other = new URL(google.signIn(await start(ana, acme), account)).searchParams.get('code')!;
    const mine = new URL(google.signIn(await start(ana, acme), account));
    mine.searchParams.set('code', other);
    assert.equal(await back(ana, mine.toString()), `/connections/add/google?connection=expired&space=${acme}`);
    assert.equal(await back(ana, google.signIn(await start(ana, acme), account, { expired: true })), `/connections/add/google?connection=expired&space=${acme}`);
    for (const claims of [{ nonce: 'a-nonce-from-another-sign-in' }, { audience: 'another-client.apps.googleusercontent.test' }, { issuer: 'https://accounts.example.test' }, { hd: 'not a domain' }]) {
      assert.equal(await back(ana, google.signIn(await start(ana, acme), googleAccount('Ana', 'acme.test'), { claims })), `/connections/add/google?connection=failed&space=${acme}`, JSON.stringify(claims));
    }
    assert.match(logged.join('\n'), /invalid_id_token/);
    assert.equal(await connectionsOfAna(), before + 1);
  });
});

test('Homing refreshes an expired sign-in, keeping the refresh token Google gave once, and one Google stops taking needs Ana until she signs in again', async () => {
  const account = googleAccount('Ana', 'acme.test');
  const place = await connect(ana, acme, account);
  const id = place.connection.id;
  const refreshToken = google.issued.at(-1)!;

  // Once the token has expired, Homing refreshes it, asking for nothing more, and uses the new one.
  const first = await accessToken(broker(), ana.id, id);
  await expire(id);
  const refreshes = google.asked.refreshes;
  const second = await accessToken(broker(), ana.id, id);
  assert.notEqual(second, first);
  assert.equal(google.asked.refreshes, refreshes + 1);
  assert.equal(google.lastRefresh!.get('scope'), null);
  // Google gave no new refresh token, so the one it gave on consent stays, and keeps working.
  const kept = async () => keys.open((await admin`select refresh_token from credentials where connection_id = ${id}`)[0].refreshToken, `connection ${id} refresh token`);
  assert.equal(await kept(), refreshToken);
  await expire(id);
  assert.ok(await accessToken(broker(), ana.id, id));
  assert.equal(await kept(), refreshToken);

  // Ana revokes Homing's access at Google. The next refresh is refused, and the connection needs her.
  google.refuse(account);
  await expire(id);
  await assert.rejects(accessToken(broker(), ana.id, id), (error) => error instanceof ConnectionUnusable && error.reason === 'needs attention');
  assert.match(logged.join('\n'), /needs attention \(Google refused: invalid_grant\)/);
  assert.equal((await accounts(ana)).find((one) => one.id === id)?.status, 'needs attention');
  // It isn't tried again behind her back.
  const tried = google.asked.refreshes;
  await assert.rejects(accessToken(broker(), ana.id, id), ConnectionUnusable);
  assert.equal(google.asked.refreshes, tried);

  // Signing in again, for the same connection, brings it back, with a new refresh token.
  google.allow(account);
  const again = await start(ana, acme, { again: id });
  assert.equal(new URL(again).searchParams.get('login_hint'), account.address);
  assert.equal(await back(ana, google.signIn(again, account)), `/connections/${id}?connection=connected`);
  assert.equal((await accounts(ana)).find((one) => one.id === id)?.status, 'connected');
  assert.notEqual(await kept(), refreshToken);
  for (const token of google.issued) assert.ok(!logged.join('\n').includes(token));
});

describe('when Google refuses a refresh', () => {
  const refused = async (error: string) => {
    const account = googleAccount('Ana', 'acme.test');
    const place = await connect(ana, acme, account);
    google.refuse(account, error);
    await expire(place.connection.id);
    const outcome = await accessToken(broker(), ana.id, place.connection.id).then(() => 'used', (refusal: Error) => refusal);
    const [{ status }] = await admin`select status from connections where id = ${place.connection.id}`;
    return { outcome, status };
  };

  test('because Ana’s organization stopped Homing, her connection needs her', async () => {
    const { outcome, status } = await refused('admin_policy_enforced');
    assert.ok(outcome instanceof ConnectionUnusable && outcome.reason === 'needs attention');
    assert.equal(status, 'needs attention');
  });

  test('because Homing’s own client or secret is wrong, nobody’s connection is blamed, and the log says what to check', async () => {
    for (const error of ['invalid_client', 'unauthorized_client', 'deleted_client']) {
      const { outcome, status } = await refused(error);
      assert.ok(!(outcome instanceof ConnectionUnusable), error);
      assert.equal(status, 'connected', error);
    }
    assert.match(logged.join('\n'), /Google refused this Homing itself \(Google refused: deleted_client\)\. Check GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET/);
  });
});

test('without Google set up, nobody is offered it, and its callback is nowhere', async () => {
  const plain = await startServer(db, { port: 0, host: '127.0.0.1', authDatabase: inTestDatabase(authDatabaseUrl), microsoft: null, google: null, logRequests: false });
  try {
    const eve = await member(plain.url, 'Eve');
    const listed = (await eve.browser.json('/api/catalog')).body as { entries: { id: string }[] };
    assert.ok(!listed.entries.some((entry) => entry.id === 'google'));
    assert.equal((await startConnecting(eve, 'google', eve.personalSpaceId)).status, 404);
    assert.equal((await eve.browser.fetch('/connections/google/callback?code=x&state=y')).status, 404);
  } finally {
    await plain.close();
  }
});
