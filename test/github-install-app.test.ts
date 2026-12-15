// Connecting GitHub in one step (spec §7). Most people connecting GitHub on a hosted Homing haven't
// installed its app anywhere yet. Ana presses Connect GitHub once: she signs in on GitHub's page, and
// since the app reaches nothing she can read, GitHub's install page follows, where she installs it on
// her own account, and she comes back to its page in Connections with the list of repositories to add
// in the space she started in. With the app installed already, connecting is the sign-in alone. Letting
// Homing into more repositories goes to the same page and back. Cara, a member of an organization she doesn't own, sends its owners
// a request there, and comes back told so. A callback or a return Homing didn't start for that person
// connects nothing, and what GitHub sends back is never taken at its word. GitHub is a stand-in
// (test/github.ts).

import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { authDatabaseUrl } from '../src/db.ts';
import { startServer, type Homing } from '../src/server.ts';
import { addMember, createSpace } from '../src/spaces.ts';
import { testAssistants } from './assistant.ts';
import { GitHubStandIn, type GitHubAccount } from './github.ts';
import { Browser } from './browser.ts';
import { admin, as, authDb, db, member, type Member, startConnecting } from './helpers.ts';
import { inTestDatabase } from './reset.ts';

let github: GitHubStandIn;
let homing: Homing;

before(async () => {
  github = await new GitHubStandIn().start();
  homing = await startServer(db, { port: 0, host: '127.0.0.1', authDatabase: inTestDatabase(authDatabaseUrl), microsoft: null, github: github.settings(), ...testAssistants });
  github.setupUrl = new URL('/connections/github/setup', homing.url).toString();
});

after(async () => {
  await homing.close();
  await github.close();
});

// Each test starts with GitHub answering as it should.
beforeEach(() => {
  github.answerBadly();
});

/** Where Homing's answer sends the browser. */
const location = (answer: Response) => answer.headers.get('location') ?? '';

/** Someone follows a link back to Homing, as their browser does. Where Homing sends them next. */
async function follow(who: Member, address: string): Promise<string> {
  const back = new URL(address);
  return location(await who.browser.fetch(back.pathname + back.search));
}

/** Someone presses Connect GitHub in a space: the sign-in page Homing sends them to. */
async function pressConnect(who: Member, space: string): Promise<string> {
  const started = await startConnecting(who, 'github', space);
  assert.equal(started.status, 200, JSON.stringify(started.body));
  return started.body.url as string;
}

/** Someone follows Let Homing into more repositories on GitHub, on their connection's page, for a space: where Homing sends them. */
const setOut = async (who: Member, connection: string, space: string, kind = 'repository') => location(await who.browser.fetch(`/connections/github/more?${new URLSearchParams({ connection, space, kind })}`));

/** The person's GitHub connections, by account. */
const connectionsOf = (who: Member) => admin<{ id: string; account: string }[]>`select id, account from connections where person_id = ${who.id} and provider = 'github' and revoked_at is null`;

/** Where someone lands back from GitHub: their connection's page, choosing repositories for the space they started in, with what happened. */
const landed = async (who: Member, space: string, outcome = 'connected') => `/connections/${(await connectionsOf(who))[0].id}?connection=${outcome}&choose=${space}`;

/** The repositories a connection offers to add in a space, by name, as the list asks GitHub when it opens. */
async function offered(who: Member, space: string, connection: string): Promise<string[]> {
  const listed = await who.browser.json(`/api/spaces/${space}/connections/${connection}/repository`);
  assert.equal(listed.status, 200, JSON.stringify(listed.body));
  return listed.body.places.map((place: { name: string }) => place.name);
}

/** Ana in Acme, with Cara her colleague, each with a GitHub account, and Acme's organization on GitHub, which Ben owns. */
async function world() {
  const [ana, cara] = [await member(homing.url, 'Ana'), await member(homing.url, 'Cara')];
  const acme = await as(ana, async (s) => {
    const acme = await createSpace(s, { name: 'Acme' });
    await addMember(s, acme, cara.id);
    return acme;
  });
  const accounts: Record<'ana' | 'cara' | 'ben', GitHubAccount> = { ana: github.account('Ana'), cara: github.account('Cara'), ben: github.account('Ben') };
  const org = `acme-${Math.random().toString(36).slice(2, 8)}`;
  github.own(org, [accounts.ben]);
  return { ana, cara, acme, accounts, org };
}

test('Ana, with the app installed nowhere she can read, presses Connect once, installs it on GitHub’s page and comes back connected, with her repositories to add', async () => {
  const { ana, acme, accounts } = await world();
  const notes = github.repository(accounts.ana.login, 'notes', [accounts.ana]);
  github.repository(accounts.ana.login, 'drafts', [accounts.ana]);
  const codes = github.asked.codes;

  // Signed in on GitHub's page, she goes on to its install page, with a state of Homing's, and nothing of GitHub's sign-in in the address.
  const next = await follow(ana, github.signIn(await pressConnect(ana, acme), accounts.ana));
  const install = new URL(next);
  assert.equal(install.origin + install.pathname, `${github.url}/apps/homing-test/installations/new`);
  assert.deepEqual([...install.searchParams.keys()], ['state']);
  assert.notEqual(install.searchParams.get('state'), github.lastSignIn?.get('state'));
  // Her account is connected already, with nothing added.
  const [connection] = await connectionsOf(ana);
  assert.equal(connection.account, String(accounts.ana.id));
  assert.equal((await admin`select count(*)::int as count from places where connection_id = ${connection.id}`)[0].count, 0);

  // She installs it on her own account for her notes, and GitHub's Setup URL brings her back to its page, where the list for Acme opens.
  assert.equal(await follow(ana, github.installPage(next, accounts.ana, accounts.ana.login, [notes])), await landed(ana, acme));
  assert.equal(github.asked.codes - codes, 1, 'one sign-in, and no second one after installing');
  assert.deepEqual(await offered(ana, acme, connection.id), [`${accounts.ana.login}/notes`]);
  assert.equal((await connectionsOf(ana)).length, 1);

  // The return works once.
  assert.equal(await follow(ana, `${github.setupUrl}?${new URLSearchParams({ installation_id: '1', setup_action: 'install', state: install.searchParams.get('state')! })}`), '/');
});

test('with the app installed already where Ana reads, connecting is the sign-in alone', async () => {
  const { ana, acme, accounts, org } = await world();
  const handbook = github.repository(org, 'handbook', [accounts.ana]);
  github.install(org, [handbook]);
  assert.equal(await follow(ana, github.signIn(await pressConnect(ana, acme), accounts.ana)), await landed(ana, acme));
  const [connection] = await connectionsOf(ana);
  assert.deepEqual(await offered(ana, acme, connection.id), [`${org}/handbook`]);
});

test('letting Homing into more repositories goes to GitHub’s page and back, and the list then has them', async () => {
  const { ana, cara, acme, accounts } = await world();
  const notes = github.repository(accounts.ana.login, 'notes', [accounts.ana]);
  const drafts = github.repository(accounts.ana.login, 'drafts', [accounts.ana]);
  github.install(accounts.ana.login, [notes]);
  assert.equal(await follow(ana, github.signIn(await pressConnect(ana, acme), accounts.ana)), await landed(ana, acme));
  const [connection] = await connectionsOf(ana);
  assert.deepEqual(await offered(ana, acme, connection.id), [`${accounts.ana.login}/notes`]);

  // Her connection's page offers the trip for repositories, whose page Homing makes when she sets out.
  assert.deepEqual((await ana.browser.json(`/api/connections/${connection.id}`)).body.chosen, [{ kind: 'repository', place: 'repository', places: 'repositories', more: true }]);

  const page = new URL(await setOut(ana, connection.id, acme));
  assert.equal(page.origin + page.pathname, `${github.url}/apps/homing-test/installations/new`);
  assert.equal(await follow(ana, github.installPage(page.toString(), accounts.ana, accounts.ana.login, [notes, drafts])), await landed(ana, acme, 'more'));
  assert.deepEqual(await offered(ana, acme, connection.id), [`${accounts.ana.login}/drafts`, `${accounts.ana.login}/notes`]);

  // Only for someone signed in, for a connection of theirs, a space she can open, and a kind that has such a page; anything else lands on Homing's start.
  const elsewhere = await as(cara, (s) => createSpace(s, { name: 'Cara’s own' }));
  assert.equal(await setOut(ana, connection.id, elsewhere), '/');
  assert.equal(await setOut(ana, connection.id, acme, 'mailbox'), '/');
  assert.equal(location(await ana.browser.fetch(`/connections/github/more?space=${acme}&kind=repository`)), '/');
  assert.equal(location(await fetch(new URL(`/connections/github/more?connection=${connection.id}&space=${acme}&kind=repository`, homing.url), { redirect: 'manual' })), '/');
  assert.equal((await ana.browser.fetch(`/connections/slack/more?connection=${connection.id}&space=${acme}&kind=repository`)).headers.get('location'), null);
});

test('connected from Homing’s list, GitHub lands on its own page with the list to choose from, for the space it started in, and its page lets Homing into more and back', async () => {
  const { ana, cara, acme, accounts } = await world();
  const notes = github.repository(accounts.ana.login, 'notes', [accounts.ana]);
  const drafts = github.repository(accounts.ana.login, 'drafts', [accounts.ana]);
  const started = await ana.browser.json('/api/connections/start', { entry: 'github', space: acme });
  assert.deepEqual([started.status, started.body.asListed], [200, true]);
  // Its repositories are what's used in a space, so there's nothing to use it in as a whole, and it lands on its page, choosing for Acme.
  const next = await follow(ana, github.signIn(started.body.url, accounts.ana));
  const [connection] = await connectionsOf(ana);
  assert.equal(await follow(ana, github.installPage(next, accounts.ana, accounts.ana.login, [notes])), `/connections/${connection.id}?connection=connected&choose=${acme}`);
  const used = await ana.browser.json(`/api/connections/${connection.id}/spaces`, { spaces: [acme] });
  assert.deepEqual([used.status, used.body.message], [409, 'Choose the repositories to use in each space.']);
  assert.deepEqual((await ana.browser.json(`/api/connections/${connection.id}`)).body.chosen, [{ kind: 'repository', place: 'repository', places: 'repositories', more: true }]);

  // From its page, letting Homing into more goes to GitHub and back there, for a space or none.
  const more = async (query: Record<string, string>) => location(await ana.browser.fetch(`/connections/github/more?${new URLSearchParams({ connection: connection.id, kind: 'repository', ...query })}`));
  assert.equal(await follow(ana, github.installPage(await more({ space: acme }), accounts.ana, accounts.ana.login, [notes, drafts])), `/connections/${connection.id}?connection=more&choose=${acme}`);
  assert.equal(await follow(ana, github.installPage(await more({}), accounts.ana, accounts.ana.login, [notes, drafts])), `/connections/${connection.id}?connection=more`);
  assert.deepEqual(await offered(ana, acme, connection.id), [`${accounts.ana.login}/drafts`, `${accounts.ana.login}/notes`]);
  // Only for a connection of hers, and a space she can open: Cara's trip for Ana's connection, or Ana's for Cara's space, lands on Homing's start.
  assert.equal(location(await cara.browser.fetch(`/connections/github/more?${new URLSearchParams({ connection: connection.id, kind: 'repository' })}`)), '/');
  const elsewhere = await as(cara, (s) => createSpace(s, { name: 'Cara’s own' }));
  assert.equal(await more({ space: elsewhere }), '/');
});

test('Cara, who doesn’t own Acme’s organization, sends its owners a request on GitHub’s page and is told so, and its repositories come once Ben installs it', async () => {
  const { cara, acme, accounts, org } = await world();
  const handbook = github.repository(org, 'handbook', [accounts.cara, accounts.ben]);
  const next = await follow(cara, github.signIn(await pressConnect(cara, acme), accounts.cara));
  assert.equal(await follow(cara, github.installPage(next, accounts.cara, org, [handbook])), await landed(cara, acme, 'requested'));
  assert.deepEqual(github.requests.at(-1), { owner: org, by: accounts.cara.id, repositories: [handbook.id] });
  // Connected, with nothing to add until an owner approves.
  const [connection] = await connectionsOf(cara);
  assert.deepEqual(await offered(cara, acme, connection.id), []);
  github.install(org, [handbook]);
  assert.deepEqual(await offered(cara, acme, connection.id), [`${org}/handbook`]);
});

test('a callback with someone else’s state, a code GitHub issued for another challenge or no state connects nothing, and a return Homing didn’t send her on says nothing', async () => {
  const { ana, cara, acme, accounts, org } = await world();
  const handbook = github.repository(org, 'handbook', [accounts.ana, accounts.cara]);
  const other = github.repository(`beta-${org}`, 'budget', [accounts.ben]);
  github.install(org, [handbook]);
  const beta = github.install(`beta-${org}`, [other]);

  // Cara starts connecting and gets a code for her account; the link back, opened in Ana's browser, connects no one.
  const caras = await follow(ana, github.signIn(await pressConnect(cara, acme), accounts.cara));
  assert.equal(caras, '/connections?connection=expired');
  // Ana's own state, with a code GitHub issued for a challenge that isn't Homing's, such as from a sign-in page someone else made.
  const hers = new URL(await pressConnect(ana, acme));
  hers.searchParams.set('code_challenge', 'x'.repeat(43));
  assert.equal(await follow(ana, github.signIn(hers.toString(), accounts.ben)), `/connections/add/github?connection=expired&space=${acme}`);
  // A code with no state at all.
  const bare = new URL(github.signIn(await pressConnect(ana, acme), accounts.ben));
  bare.searchParams.delete('state');
  assert.equal(await follow(ana, bare.toString()), '/connections?connection=expired');
  assert.deepEqual([(await connectionsOf(ana)).length, (await connectionsOf(cara)).length], [0, 0]);

  // A return from GitHub's install page Homing didn't send her on, or sent Cara on, lands on Homing's start, saying nothing.
  assert.equal(await follow(ana, `${github.setupUrl}?installation_id=${beta.id}&setup_action=install`), '/');
  assert.equal(await follow(cara, github.signIn(await pressConnect(cara, acme), accounts.cara)), await landed(cara, acme));
  const more = new URL(await setOut(cara, (await connectionsOf(cara))[0].id, acme));
  assert.equal(await follow(ana, `${github.setupUrl}?installation_id=${beta.id}&setup_action=install&state=${more.searchParams.get('state')}`), '/');

  // Her own return, with the id of an installation she can't read, lists only what GitHub shows her.
  assert.equal(await follow(ana, github.signIn(await pressConnect(ana, acme), accounts.ana)), await landed(ana, acme));
  const [connection] = await connectionsOf(ana);
  const mine = new URL(await setOut(ana, connection.id, acme));
  assert.equal(await follow(ana, `${github.setupUrl}?installation_id=${beta.id}&setup_action=install&state=${mine.searchParams.get('state')}`), await landed(ana, acme, 'more'));
  assert.deepEqual(await offered(ana, acme, connection.id), [`${org}/handbook`]);
});

test('a return from GitHub in another of Ana’s sign-in sessions, or after the trip or the sign-in expired, connects nothing and lands on Homing’s start', async () => {
  const { ana, acme, accounts, org } = await world();
  const handbook = github.repository(org, 'handbook', [accounts.ana]);
  github.install(org, [handbook]);
  const returned = (page: string) => `${github.setupUrl}?${new URLSearchParams({ setup_action: 'update', state: new URL(page).searchParams.get('state')! })}`;

  // Ana signed in on another device: a trip started here doesn't come back there, and is used up.
  assert.equal(await follow(ana, github.signIn(await pressConnect(ana, acme), accounts.ana)), await landed(ana, acme));
  const [connection] = await connectionsOf(ana);
  const elsewhere = new Browser(homing.url);
  assert.equal((await elsewhere.signIn(ana.browser.passkeys)).status, 200);
  const trip = returned(await setOut(ana, connection.id, acme));
  assert.equal(await follow({ ...ana, browser: elsewhere }, trip), '/');
  assert.equal(await follow(ana, trip), '/');

  // A trip half an hour old.
  const late = returned(await setOut(ana, connection.id, acme));
  await authDb`update auth.verification set "expiresAt" = now() - interval '1 minute' where identifier = ${`homing-more:${new URL(late).searchParams.get('state')}`}`;
  assert.equal(await follow(ana, late), '/');

  // A sign-in ten minutes old, for another account.
  const signIn = await pressConnect(ana, acme);
  await authDb`update auth.verification set "expiresAt" = now() - interval '1 minute' where identifier = ${`homing-connect:${new URL(signIn).searchParams.get('state')}`}`;
  assert.equal(await follow(ana, github.signIn(signIn, accounts.ben)), '/connections?connection=expired');
  assert.deepEqual((await connectionsOf(ana)).map((one) => one.id), [connection.id]);
});

test('when GitHub doesn’t say which installations Ana reaches, or it lists only a suspended one, connecting still works, going on to install only where nothing is reachable', async () => {
  const { ana, cara, acme, accounts, org } = await world();
  github.repository(accounts.ana.login, 'notes', [accounts.ana]);
  // Not answered as GitHub documents: connected, without going on to install.
  for (const how of ['not JSON', 'not GitHub’s 404'] as const) {
    github.answerBadly(how, /^\/user\/installations\?/);
    assert.equal(await follow(ana, github.signIn(await pressConnect(ana, acme), accounts.ana)), await landed(ana, acme), how);
  }
  github.answerBadly();
  assert.equal((await connectionsOf(ana)).length, 1);

  // An installation the organization's owner suspended reaches nothing, so Cara goes on to install.
  const handbook = github.repository(org, 'handbook', [accounts.cara]);
  github.suspend(github.install(org, [handbook]));
  const next = new URL(await follow(cara, github.signIn(await pressConnect(cara, acme), accounts.cara)));
  assert.equal(next.origin + next.pathname, `${github.url}/apps/homing-test/installations/new`);
});

test('when Homing can’t keep the trip to GitHub’s install page, Ana lands back connected', async () => {
  const { ana, acme, accounts } = await world();
  // The trip's record is refused, as if the database failed, for Ana alone.
  const name = `refuse_trip_${ana.id.replaceAll('-', '_')}`;
  await admin.unsafe(`create function auth.${name}() returns trigger language plpgsql as $$ begin
    if new.identifier like 'homing-more:%' and new.value like '%${ana.id}%' then raise exception 'refused'; end if; return new; end $$`);
  await admin.unsafe(`create trigger ${name} before insert on auth.verification for each row execute function auth.${name}()`);
  try {
    assert.equal(await follow(ana, github.signIn(await pressConnect(ana, acme), accounts.ana)), await landed(ana, acme));
    assert.equal((await connectionsOf(ana)).length, 1);
  } finally {
    await admin.unsafe(`drop trigger ${name} on auth.verification`);
    await admin.unsafe(`drop function auth.${name}()`);
  }
});
