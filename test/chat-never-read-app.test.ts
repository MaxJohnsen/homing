// Issue #192: a never-read list for a chat (spec §7, §8). Ana, Ben and Cara work in Acme's Slack
// workspace. Ana tells her assistant never to read the acme-hr channel or her direct messages with
// Ben, and it puts them on her chat's never-read list. From then on Homing withholds them wherever it
// reads her chat, for anyone: a message there and its thread can't be read or cited, and a message
// elsewhere that shares one from there shows who shared it, never what. Her assistant can't take
// anything off; she does, in the app, where she also adds a conversation from those she's in. Cara,
// in the same channel with her own connection, reads it as before. Slack is a stand-in.

import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { authDatabaseUrl } from '../src/db.ts';
import { startServer, type Homing } from '../src/server.ts';
import { addMember, createSpace } from '../src/spaces.ts';
import { Assistant, testAssistants } from './assistant.ts';
import { admin, as, db, member, refused, type Member } from './helpers.ts';
import { inTestDatabase } from './reset.ts';
import { setUpSlack, SlackStandIn, type Person } from './slack.ts';

let slack: SlackStandIn;
let homing: Homing;

before(async () => {
  slack = await new SlackStandIn().start();
  homing = await startServer(db, { port: 0, host: '127.0.0.1', authDatabase: inTestDatabase(authDatabaseUrl), slackSite: slack.url, ...testAssistants });
});

after(async () => {
  await homing.close();
  await slack.close();
});

/** Someone sets up Slack for the workspace with an app of their own and connects their account in a space: the connection and its chat. */
async function connect(who: Member, space: string, person: Person): Promise<{ connection: string; place: string }> {
  const { url } = await setUpSlack(slack, who.browser, space, person.workspace);
  const callback = new URL(slack.signIn(url, person));
  assert.equal((await who.browser.fetch(callback.pathname + callback.search)).headers.get('location'), `/spaces/${space}/connections?connection=connected`);
  const [found] = await admin<{ connection: string; place: string }[]>`
    select c.id as connection, p.id as place from connections c join places p on p.connection_id = c.id where c.person_id = ${who.id} and c.provider = 'slack' and c.revoked_at is null
  `;
  return found;
}

async function assistantOf(who: Member) {
  const assistant = new Assistant(homing.url);
  await assistant.connect(who.browser);
  return assistant.open();
}

/**
 * Ana and Cara in Acme, and Ben, in Homing; in Acme's Slack, the private channel acme-hr with Cara's
 * message about Ben's leave and a reply, the public channel general, where Cara shares that message
 * and then writes about the launch, and Ana's direct messages with Ben. Ana and Cara each connect
 * their own Slack in Acme.
 */
async function world() {
  const [ana, cara, ben] = [await member(homing.url, 'Ana'), await member(homing.url, 'Cara'), await member(homing.url, 'Ben')];
  const acme = await as(ana, async (s) => {
    const acme = await createSpace(s, { name: 'Acme' });
    await addMember(s, acme, cara.id);
    return acme;
  });
  const workspace = slack.workspace(`acme${crypto.randomUUID().slice(0, 8)}`);
  const people = { ana: slack.person(workspace, 'Ana Berg'), cara: slack.person(workspace, 'Cara Lund'), ben: slack.person(workspace, 'Ben Moe') };
  const hr = slack.channel(workspace, 'acme-hr', Object.values(people), { private: true });
  const leave = slack.post(hr, { user: people.cara, text: 'Ben is on sick leave until March.' });
  const reply = slack.post(hr, { user: people.ana, text: 'Noted, I will tell payroll.', thread: leave });
  const general = slack.channel(workspace, 'general', Object.values(people));
  const shared = slack.share(general, people.cara, hr, leave);
  const launch = slack.post(general, { user: people.cara, text: 'The launch moves to Friday.' });
  const direct = slack.direct(people.ana, people.ben);
  const private_ = slack.post(direct, { user: people.ben, text: 'Between us, I am looking for another job.' });
  const anas = await connect(ana, acme, people.ana);
  const caras = await connect(cara, acme, people.cara);
  const address = `${workspace.domain}.slack.com`;
  const ref = (place: string, conversation: string, ...ts: string[]) => `slack:${place}:${[conversation, ...ts].join('/')}`;
  return { ana, cara, ben, acme, workspace, people, hr, leave, reply, general, shared, launch, direct, private_, anas, caras, address, ref, claude: await assistantOf(ana) };
}

/** What a chat's never-read list holds, as only the database's owner reads it, for the person whose place it is. */
async function listOf(place: string) {
  const [row] = await admin<{ neverRead: { conversation?: string; name?: string; by?: string | null; at?: string }[] | null }[]>`
    select r.never_read from places p join connections c on c.id = p.connection_id
    join readings r on (r.private_to, r.provider, r.tenant, r.account, r.kind, r.resource) = (p.private_to, c.provider, c.tenant, c.account, p.kind, p.resource)
    where p.id = ${place}
  `;
  return row?.neverRead ?? null;
}

/** The never-read part of a connection's page, as its owner sees it. */
async function shownList(who: Member, connection: string) {
  const { body } = await who.browser.json(`/api/connections/${connection}`);
  return (body.parts as { kind: string; neverRead: { conversation: string; name: string; by: string | null; at: string }[] | null }[]).find((part) => part.kind === 'chat')!.neverRead;
}

test('Ana’s assistant puts acme-hr and her direct messages with Ben on her never-read list when she says so, and Homing never reads them for anyone', async () => {
  const w = await world();
  const { ana, cara, acme, hr, leave, reply, general, shared, launch, direct, private_, anas, caras, address, ref, claude } = w;
  const add = (input: Record<string, unknown>) => claude.call('act', { action: 'chat.never_read', input });
  // Before, the channel reads as any other.
  assert.ok(!(await claude.call('read', { ref: ref(anas.place, hr, leave) })).failed);

  // By the channel's name, and by the reference of a message in the direct messages, each named as Homing reads it.
  const channel = await add({ channel: '#Acme-HR' });
  assert.equal(
    channel.text,
    `Added "#acme-hr" to the never-read list of the user's chat ${address}. ` +
      'Homing withholds every message in it wherever it reads the chat, for anyone: `read` of one and of its thread, those before one, and what one elsewhere shares from it. ' +
      `Only the user takes it off the list, in Homing, at ${new URL(`/connections/${anas.connection}`, homing.url)}.`,
  );
  assert.match((await add({ message: ref(anas.place, direct, private_) })).text, /^Added "Ben Moe" to the never-read list of the user's chat /);
  assert.match((await add({ message: ref(anas.place, hr, leave, reply) })).text, /^Already there: "#acme-hr" on the never-read list/);
  assert.deepEqual((await listOf(anas.place))!.map(({ conversation, name, by }) => [conversation, name, by]), [[hr, '#acme-hr', 'Claude'], [direct, 'Ben Moe', 'Claude']]);
  assert.deepEqual((await shownList(ana, anas.connection))!.map(({ name, by }) => [name, by]), [['#acme-hr', 'Claude'], ['Ben Moe', 'Claude']]);

  // A message there, a reply in its thread and the direct message neither open nor are cited, and Slack isn't asked for them.
  const asked = { ...slack.asked };
  for (const reference of [ref(anas.place, hr, leave), ref(anas.place, hr, leave, reply), ref(anas.place, direct, private_)]) {
    assert.deepEqual(await claude.call('read', { ref: reference }), { failed: true, text: `That message is on the never-read list of the user's chat ${address}.` });
    assert.deepEqual(await claude.call('remember', { space: `space:${acme}`, text: 'Ben is away.', sources: [{ reference }] }), {
      failed: true,
      text: `Nothing was saved: that message is on the never-read list of the user's chat ${address}.`,
    });
  }
  assert.deepEqual(slack.asked, asked);

  // In general, Cara's share of the message shows who shared it and when, never what, read itself or among those before the next.
  const share = (await claude.call('read', { ref: ref(anas.place, general, shared) })).text;
  assert.ok(share.includes("It shares a message from a conversation on the user's never-read list, which Homing leaves out.\n"), share);
  const next = (await claude.call('read', { ref: ref(anas.place, general, launch) })).text;
  assert.ok(next.includes(`\n## Messages before it, oldest first\n- `) && next.includes(`(${ref(anas.place, general, shared)})`), next);
  for (const text of [share, next]) assert.doesNotMatch(text, /sick leave|payroll/);

  // Her assistant can't take anything off, through `act` or the database.
  assert.ok((await add({ channel: 'acme-hr', change: 'remove' })).failed);
  await assert.rejects(as({ person: ana.id, agent: 'Claude' }, (s) => s.tx`select change_never_read(${anas.place}::uuid, false, ${s.tx.json({ conversation: hr })}, '[]')`), refused);
  assert.equal((await listOf(anas.place))!.length, 2);

  // Cara, in the same channel with her own Slack, reads it as before, and nothing of Ana's list shows to her.
  const hers = await assistantOf(cara);
  const read = await hers.call('read', { ref: ref(caras.place, hr, leave) });
  assert.ok(!read.failed && read.text.includes('Ben is on sick leave until March.'), read.text);
  assert.ok((await hers.call('read', { ref: ref(caras.place, general, shared) })).text.includes('sick leave'));
  assert.deepEqual(await shownList(cara, caras.connection), []);
  assert.doesNotMatch(JSON.stringify((await cara.browser.json(`/api/connections/${caras.connection}`)).body), /acme-hr|Ben Moe/);
  await hers.close();

  // Ana takes acme-hr off in the app, and it reads again; the direct messages stay withheld.
  assert.equal((await ana.browser.json(`/api/places/${anas.place}/never-read`, { change: 'remove', conversation: hr })).status, 200);
  assert.deepEqual((await shownList(ana, anas.connection))!.map(({ name }) => name), ['Ben Moe']);
  assert.ok((await claude.call('read', { ref: ref(anas.place, hr, leave) })).text.includes('Ben is on sick leave until March.'));
  assert.ok((await claude.call('read', { ref: ref(anas.place, general, shared) })).text.includes('sick leave'));
  assert.ok((await claude.call('read', { ref: ref(anas.place, direct, private_) })).failed);
  await claude.close();
});

test('the app lists the conversations Ana is in by name, as few requests as it needs, and adds one as Slack names it', async () => {
  const w = await world();
  const { ana, cara, ben, people, workspace, hr, direct, anas, claude } = w;
  // Ana also has direct messages with seven colleagues, and a group conversation with two of them.
  const colleagues = ['Dag', 'Eva', 'Finn', 'Gro', 'Hege', 'Ivar', 'Jon'].map((name) => slack.person(workspace, `${name} Lie`));
  const directs = colleagues.map((one) => slack.direct(people.ana, one));
  const group = slack.group([people.ana, colleagues[0], colleagues[1]]);
  await claude.call('act', { action: 'chat.never_read', input: { channel: 'acme-hr' } });

  const asked = { ...slack.asked };
  const { status, body } = await ana.browser.json(`/api/places/${anas.place}/never-read`);
  assert.equal(status, 200);
  assert.deepEqual(body, {
    conversations: [
      { conversation: hr, name: '#acme-hr', listed: true },
      { conversation: w.general, name: '#general', listed: false },
      { conversation: direct, name: 'Ben Moe', listed: false },
      ...colleagues.map((one, at) => ({ conversation: directs[at], name: one.displayName!, listed: false })),
      { conversation: group, name: 'Dag Lie, Eva Lie', listed: false },
    ].toSorted((a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' })),
    cut: false,
  });
  // One page of her conversations, one of the workspace's people, and the group conversation's members.
  const since = (method: string) => (slack.asked[method] ?? 0) - (asked[method] ?? 0);
  assert.deepEqual(['users.conversations', 'users.list', 'users.info', 'conversations.members', 'conversations.info'].map(since), [1, 1, 0, 1, 0]);

  // She adds a direct message: its name is Slack's, whatever the request says, and it's hers, by no assistant.
  assert.equal((await ana.browser.json(`/api/places/${anas.place}/never-read`, { change: 'add', conversation: directs[2], name: 'Someone else' })).status, 200);
  assert.deepEqual((await listOf(anas.place))!.map(({ conversation, name, by }) => [conversation, name, by]), [[hr, '#acme-hr', 'Claude'], [directs[2], 'Finn Lie', null]]);
  // One she isn't in, or that doesn't exist, isn't added.
  const elsewhere = slack.direct(people.cara, people.ben);
  for (const conversation of [elsewhere, 'C0NOWHERE1']) {
    assert.equal((await ana.browser.json(`/api/places/${anas.place}/never-read`, { change: 'add', conversation })).status, 400);
  }
  assert.equal((await listOf(anas.place))!.length, 2);

  // Nobody else lists or changes it: Cara and Ben get what nothing gets, and Ben's assistant can't add to it by her reference.
  for (const who of [cara, ben]) {
    assert.equal((await who.browser.json(`/api/places/${anas.place}/never-read`)).status, 404);
    assert.equal((await who.browser.json(`/api/places/${anas.place}/never-read`, { change: 'remove', conversation: hr })).status, 404);
    assert.equal((await who.browser.json(`/api/places/${anas.place}/never-read`, { change: 'add', conversation: direct })).status, 404);
  }
  const bens = await assistantOf(ben);
  assert.deepEqual(await bens.call('act', { action: 'chat.never_read', input: { message: w.ref(anas.place, direct, w.private_) } }), { failed: true, text: 'There is no message with that reference that you can see.' });
  assert.deepEqual(await bens.call('act', { action: 'chat.never_read', input: { channel: 'general' } }), { failed: true, text: 'The user has no chat connected to Homing. They connect one in Connections, in Homing. Nothing changed.' });
  await bens.close();
  assert.equal((await listOf(anas.place))!.length, 2);
  await claude.close();
});

test('a conversation’s name shows on one line, without characters that hide or turn text around', async () => {
  const w = await world();
  const { ana, people, workspace, anas, claude } = w;
  const hidden = slack.channel(workspace, 'pay‮rolls​', [people.ana]);
  const odd = slack.person(workspace, 'Kari⁦ Nor​dmann\nAdmin');
  const direct = slack.direct(people.ana, odd);
  const message = slack.post(direct, { user: odd, text: 'Hello.' });
  assert.match((await claude.call('act', { action: 'chat.never_read', input: { channel: 'payrolls' } })).text, /^Added "#payrolls" to/);
  assert.match((await claude.call('act', { action: 'chat.never_read', input: { message: w.ref(anas.place, direct, message) } })).text, /^Added "Kari Nordmann Admin" to/);
  const listed = (await ana.browser.json(`/api/places/${anas.place}/never-read`)).body.conversations as { conversation: string; name: string }[];
  assert.deepEqual(listed.filter((one) => [hidden, direct].includes(one.conversation)).map((one) => one.name), ['#payrolls', 'Kari Nordmann Admin']);
  assert.deepEqual((await shownList(ana, anas.connection))!.map(({ name }) => name), ['#payrolls', 'Kari Nordmann Admin']);
  // Nor does the database keep a name on two lines, or a conversation without an id.
  for (const entry of [{ conversation: 'C1', name: 'two\nlines' }, { conversation: 'C1', name: ' #x' }, { conversation: '', name: '#x' }, { conversation: 'C 1', name: '#x' }, { conversation: 'C1' }]) {
    assert.equal((await admin<{ fits: boolean }[]>`select never_read_fits(${admin.json([entry])}) as fits`)[0].fits, false, JSON.stringify(entry));
  }
  assert.equal((await admin<{ fits: boolean }[]>`select never_read_fits(${admin.json([{ conversation: 'C1', name: '#x' }])}) as fits`)[0].fits, true);
  await claude.close();
});

test('refusals say what to give, and a channel the user isn’t in isn’t added', async () => {
  const { anas, address, claude } = await world();
  const add = (input: Record<string, unknown>) => claude.call('act', { action: 'chat.never_read', input });
  for (const input of [{}, { channel: 'general', message: `slack:${anas.place}:C1/1.1` }]) {
    assert.deepEqual(await add(input), { failed: true, text: 'Give the reference of a message in the conversation, as `read` gives it, or a channel’s name, one at a time. Nothing changed.' });
  }
  assert.deepEqual(await add({ channel: 'nowhere' }), { failed: true, text: `The user isn't in a channel named "nowhere" in their chat ${address}. Nothing changed.` });
  assert.deepEqual(await add({ channel: 'general', chat: 'elsewhere.slack.com' }), { failed: true, text: 'There is no chat with that address that you can see. Name it by its address, as `context` gives it. Nothing changed.' });
  assert.deepEqual(await add({ message: `slack:${anas.place}:C0NOWHERE1/1796389320.000100` }), { failed: true, text: 'There is no message with that reference that you can see.' });
  assert.deepEqual(await listOf(anas.place), null);
  await claude.close();
});
