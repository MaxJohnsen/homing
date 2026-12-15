// Issue #192, the maintainer's answers, point 2: Ana, who let Homing act for her in Slack, asks her
// assistant to send Ben a message, by his name (spec §6, §10). The card shows exactly who, with his
// title and workspace, and that it starts a conversation with him. Slack is asked only what reading
// asks until she presses Send: then it opens the direct message and posts once, the post last. A name
// two people show sends nothing and names both, told apart; an app, a bot, a deactivated account and
// a name that differs by a hidden character aren't found. An answer lost after the opening is settled
// by looking in that conversation, never by posting again. Slack is a stand-in that keeps Slack's
// side of the rules.

import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { ClientOptions } from '@modelcontextprotocol/client';
import { authDatabaseUrl } from '../src/db.ts';
import { startServer, type Homing } from '../src/server.ts';
import { addMember, createSpace } from '../src/spaces.ts';
import { Assistant, assistants, testAssistants } from './assistant.ts';
import { admin, as, db, member, startConnecting, type Member } from './helpers.ts';
import { inTestDatabase } from './reset.ts';
import { setUpSlack, SlackStandIn, type Person } from './slack.ts';

let slack: SlackStandIn;
let homing: Homing;

before(async () => {
  slack = await new SlackStandIn().start();
  homing = await startServer(db, {
    port: 0,
    host: '127.0.0.1',
    authDatabase: inTestDatabase(authDatabaseUrl),
    slackSite: slack.url,
    cardClients: [assistants.claude.client_id],
    askClients: [{ client: assistants.claude.client_id, name: 'claude-code' }],
    ...testAssistants,
  });
});

after(async () => {
  await homing.close();
  await slack.close();
});

/** Ana sets up Slack for her workspace in a space, connects her account, and lets Homing act for her. */
async function connect(who: Member, space: string, person: Person): Promise<{ connection: string; place: string }> {
  const { url } = await setUpSlack(slack, who.browser, space, person.workspace);
  const back = new URL(slack.signIn(url, person));
  assert.equal((await who.browser.fetch(back.pathname + back.search)).headers.get('location'), `/spaces/${space}/connections?connection=connected`);
  const [{ connection, place }] = await admin<{ connection: string; place: string }[]>`
    select c.id as connection, p.id as place from connections c join places p on p.connection_id = c.id where c.person_id = ${who.id} and c.account = ${person.id} and c.revoked_at is null
  `;
  const started = await startConnecting(who, 'slack', space, { again: connection, act: true });
  assert.equal(started.status, 200, JSON.stringify(started.body));
  const again = new URL(slack.signIn(started.body.url as string, person));
  assert.equal((await who.browser.fetch(again.pathname + again.search)).headers.get('location'), `/connections/${connection}?connection=connected`);
  return { connection, place };
}

type Card = { failed: boolean; text: string; proposal?: Record<string, any> };

/** Each person's assistant, connected once, as allowing one again ends its earlier sign-in. */
const signedIn = new Map<string, Assistant>();

/** Ana's assistant, Claude, which shows the approval card and calls its tools as the card does; or, by its name and what it says it takes, Claude Code. */
async function assistantOf(who: Member, options?: ClientOptions, name?: string) {
  if (!signedIn.has(who.id)) {
    const assistant = new Assistant(homing.url, assistants.claude);
    await assistant.connect(who.browser);
    signedIn.set(who.id, assistant);
  }
  const session = await signedIn.get(who.id)!.open(options, name);
  const send = (input: Record<string, unknown>) => session.call('act', { action: 'message.send', input });
  const card = async (tool: 'approval' | 'decide', args: Record<string, unknown>): Promise<Card> => {
    const result = await session.client.callTool({ name: tool, arguments: args });
    const text = result.content.map((block) => (block.type === 'text' ? block.text : '')).join('\n');
    return { failed: Boolean(result.isError), text, proposal: (result.structuredContent as { proposal?: Record<string, any> } | undefined)?.proposal };
  };
  return { ...session, send, card };
}

/**
 * Ana and Cara in Acme, in Homing; in Slack, Acme's workspace, where Ana Berg, Cara Lund and Ben Moe,
 * a product designer, are, with no conversation between Ana and Ben. Ana's Slack is connected in
 * Acme, and she let Homing act for her.
 */
async function world() {
  const [ana, cara] = [await member(homing.url, 'Ana'), await member(homing.url, 'Cara')];
  const acme = await as(ana, async (s) => {
    const acme = await createSpace(s, { name: 'Acme' });
    await addMember(s, acme, cara.id);
    return acme;
  });
  const workspace = slack.workspace(`acme${crypto.randomUUID().slice(0, 8)}`);
  const people = { ana: slack.person(workspace, 'Ana Berg'), cara: slack.person(workspace, 'Cara Lund'), ben: slack.person(workspace, 'Ben Moe', { realName: 'Benjamin Moe', title: 'Product designer' }) };
  const { connection, place } = await connect(ana, acme, people.ana);
  return { ana, cara, acme, workspace, people, connection, place, address: `${workspace.domain}.slack.com`, claude: await assistantOf(ana), ref: (id: string) => `slack:${place}:${id}` };
}

type World = Awaited<ReturnType<typeof world>>;

const proposalIn = (text: string) => /proposal:([0-9a-f-]{36})/.exec(text)?.[1];

/** Ana presses Send on the card, with what it showed her. */
async function sendOnCard(w: World, id: string): Promise<Card> {
  const shown = (await w.claude.card('approval', { proposal: id })).proposal!;
  return w.claude.card('decide', { proposal: id, approve: true, shown: shown.send.shown });
}

/** Ana's assistant writes a message, which waits for her: the proposal's id. */
async function proposed(w: World, input: Record<string, unknown>): Promise<string> {
  const answer = await w.claude.send(input);
  assert.ok(!answer.failed, answer.text);
  return proposalIn(answer.text)!;
}

/** The proposal's state and how sending it ended. */
const stateOf = async (id: string) => (await admin<{ state: string; outcome: string | null; result: string | null }[]>`select state, outcome, result from proposals where id = ${id}`)[0];

/** How many posts, and openings, Slack was asked for. */
const posts = () => slack.asked['chat.postMessage'] ?? 0;
const opens = () => slack.asked['conversations.open'] ?? 0;

/** The direct message Ana and someone have, as Slack keeps it, if any. */
const directWith = (w: World, person: Person) => slack.directBetween(w.people.ana, person);

/** The messages Ana's account has in a conversation, as Slack keeps them. */
const anasIn = (w: World, conversation: string) => slack.messagesIn(conversation).filter((raw) => raw.user === w.people.ana.id);

/** Slack takes one post a second in a conversation. */
const aSecond = () => new Promise((resolve) => setTimeout(resolve, 1_000));

test('Ana sees on the card that it starts a conversation with Ben Moe, presses Send, and one message by her is in a new direct message with Ben', async () => {
  const w = await world();
  const { claude, address, place } = w;
  const asked = { ...slack.asked };
  const answer = await claude.send({ to: 'Ben Moe', text: 'Hi Ben, could you bring the new checkout flow on Thursday?' });
  assert.ok(!answer.failed, answer.text);
  const id = proposalIn(answer.text)!;
  assert.match(
    answer.text,
    new RegExp(
      `^Wrote a message for the user's chat ${address.replace(/\./g, '\\.')}, to "Ben Moe" \\("Product designer"\\), in a new direct message, which sending it starts\\. ` +
        `Nothing has been posted: it waits for the user to send it \\(proposal:${id}\\) until [^.]+\\. Homing shows them the exact message in a card here, to send or not\\.`,
    ),
  );
  // Proposing asked Slack only what reading asks: the workspace's people, and her channels and direct messages. Nothing was opened or posted.
  const changed = Object.keys(slack.asked).filter((method) => (slack.asked[method] ?? 0) !== (asked[method] ?? 0));
  assert.deepEqual(changed.sort(), ['users.conversations', 'users.list']);
  assert.equal(directWith(w, w.people.ben), undefined);

  // The card shows exactly who, by name, title and workspace, and that it starts a conversation with him.
  const card = (await claude.card('approval', { proposal: id })).proposal!;
  const { shown, ...send } = card.send;
  assert.deepEqual(send, {
    what: 'message', from: address, personal: false, link: null, app: 'Slack',
    where: { sort: 'direct message', people: [{ name: 'Ben Moe', address: null }] }, people: 2, answers: null, goes: 'conversation',
    person: { name: 'Ben Moe', title: 'Product designer', external: false, starts: true },
    text: 'Hi Ben, could you bring the new checkout flow on Thursday?', outcome: null, endedAt: null, problem: null,
  });
  // Home and context say it goes to Ben, and context says a message can go to someone by their name.
  const [waiting] = (await w.ana.browser.json('/api/waiting')).body.waiting;
  assert.deepEqual([waiting.sends, waiting.where], ['message', { sort: 'direct message', people: [{ name: 'Ben Moe', address: null }] }]);
  const context = (await claude.call('context', { request: 'Write to Ben', space: `space:${w.acme}` })).text;
  assert.ok(context.includes('Claude wants to send a message to "Ben Moe", "Hi Ben, could you bring the new checkout flow on Thursday?"'), context);
  assert.ok(context.includes('`act` message.send writes a message there, in a channel by its name, to someone by their name or in answer to a message by its reference'), context);
  const waits = (await claude.call('read', { ref: `proposal:${id}` })).text;
  assert.ok(waits.includes('to "Ben Moe" ("Product designer"), in a new direct message, which sending it starts'), waits);
  // The page, opened and looked at again, opens nothing either.
  assert.equal((await w.ana.browser.json(`/api/proposals/${id}`)).body.proposal.send.person.starts, true);
  assert.equal(opens(), asked['conversations.open'] ?? 0);
  assert.equal(posts(), asked['chat.postMessage'] ?? 0);

  // Send opens the direct message and posts once, as Ana.
  const sent = await sendOnCard(w, id);
  assert.ok(!sent.failed, sent.text);
  assert.equal(sent.proposal!.send.outcome, 'sent');
  assert.deepEqual([opens(), posts()], [(asked['conversations.open'] ?? 0) + 1, (asked['chat.postMessage'] ?? 0) + 1]);
  const direct = directWith(w, w.people.ben)!;
  assert.ok(direct);
  assert.deepEqual(slack.opened.filter((one) => one === direct), [direct]);
  const mine = anasIn(w, direct);
  assert.deepEqual(mine.map((raw) => [raw.text, raw.thread_ts]), [['Hi Ben, could you bring the new checkout flow on Thursday?', undefined]]);
  const reference = `slack:${place}:${direct}/${mine[0].ts}`;
  assert.deepEqual(await stateOf(id), { state: 'approved', outcome: 'sent', result: reference });
  const read = (await claude.call('read', { ref: `proposal:${id}` })).text;
  assert.match(read, new RegExp(`it was posted, once\\. The message is ${reference.replace(/[.]/g, '\\.')}, which \`read\` opens\\.`));
  const opened = (await claude.call('read', { ref: reference })).text;
  assert.ok(opened.includes('\nFrom: "Ana Berg"\n') && opened.includes('In a direct message with: "Ben Moe"'), opened);
  // The page says where it went.
  assert.equal((await w.ana.browser.json(`/api/proposals/${id}`)).body.proposal.send.outcome, 'sent');

  // Writing to Ben again, within ten minutes, asks Slack for the workspace's people no more, and finds the conversation they have now.
  const people = slack.asked['users.list'];
  const again = (await claude.card('approval', { proposal: await proposed(w, { to: 'Ben Moe', text: 'And the slides.' }) })).proposal!;
  assert.equal(slack.asked['users.list'], people);
  assert.equal(again.send.person.starts, false);
  await claude.close();
});

test('a name two people show sends nothing and names both, told apart, and the user’s choice by what the answer gives is found', async () => {
  const w = await world();
  const other = slack.person(w.workspace, 'Ben Moe', { stranger: true });
  const asked = { ...slack.asked };
  const answer = await w.claude.send({ to: 'Ben Moe', text: 'Hi Ben.' });
  assert.deepEqual(answer, {
    failed: true,
    text:
      `2 people in ${w.address} show the name "Ben Moe", so Homing can't tell which one is meant:\n` +
      `- "Ben Moe" ("Product designer"): to "@${w.people.ben.id}"\n` +
      `- "Ben Moe", of another organization, without a title: to "@${other.id}"\n` +
      'Ask the user which one they mean, then write to that one by what follows "to". Nothing waits.',
  });
  assert.deepEqual((await w.ana.browser.json('/api/waiting')).body.waiting, []);
  assert.equal(opens(), asked['conversations.open'] ?? 0);
  // The user meant the one from another organization, which the card says.
  const id = await proposed(w, { to: `@${other.id}`, text: 'Hi Ben.' });
  const card = (await w.claude.card('approval', { proposal: id })).proposal!;
  assert.deepEqual(card.send.person, { name: 'Ben Moe', title: null, external: true, starts: true });
  await w.claude.close();
});

test('a name with a hidden character, an app, a bot, a deactivated account and someone Slack won’t show aren’t found, and nothing waits', async () => {
  const w = await world();
  slack.person(w.workspace, 'Cara​ Lund');
  slack.person(w.workspace, 'Deploy Bot', { bot: true });
  slack.person(w.workspace, 'Linear', { app: true });
  slack.person(w.workspace, 'Old Ben', { deleted: true });
  slack.person(w.workspace, 'Hidden Hanna', { hidden: true });
  const asked = { ...slack.asked };
  const nobody = (name: string) => `Nobody Homing can write to in ${w.address} shows the name "${name}". Give their name exactly as Slack shows it, without characters that hide text. Nothing waits.`;
  assert.deepEqual(await w.claude.send({ to: '@Ben​ Moe', text: 'Hi.' }), { failed: true, text: nobody('Ben Moe') });
  for (const name of ['Deploy Bot', 'Linear', 'Old Ben', 'Hidden Hanna', 'Ana Berg']) assert.deepEqual(await w.claude.send({ to: `@${name}`, text: 'Hi.' }), { failed: true, text: nobody(name) });
  // Without @, the same, and nor is a channel by that name.
  assert.equal((await w.claude.send({ to: 'Old Ben', text: 'Hi.' })).text, `The user isn't in a channel called "Old Ben" in ${w.address}, and nobody Homing can write to there shows that name. Give a channel's or a person's name exactly as Slack shows it, without characters that hide text, or answer a message by its reference. Nothing waits.`);
  // Cara's name, which another shows with a hidden character, is two people.
  assert.match((await w.claude.send({ to: 'Cara Lund', text: 'Hi.' })).text, /^2 people in .+ show the name "Cara Lund"/);
  // Ben is found by his full name too.
  assert.ok(proposalIn((await w.claude.send({ to: 'Benjamin Moe', text: 'Hi.' })).text));
  assert.equal(opens(), asked['conversations.open'] ?? 0);
  assert.equal((await w.ana.browser.json('/api/waiting')).body.waiting.length, 1);
  await w.claude.close();
});

test('a channel and someone that show the same name are told apart by # and @', async () => {
  const w = await world();
  slack.channel(w.workspace, 'design', [w.people.ana, w.people.cara]);
  const designer = slack.person(w.workspace, 'design');
  assert.deepEqual(await w.claude.send({ to: 'design', text: 'Hi.' }), {
    failed: true,
    text: `Both a channel and someone in ${w.address} show the name "design". Write "#design" for the channel, or "@design" for the person. Nothing waits.`,
  });
  const channel = (await w.claude.card('approval', { proposal: await proposed(w, { to: '#design', text: 'Hi.' }) })).proposal!;
  assert.deepEqual([channel.send.where.sort, channel.send.person], ['channel', null]);
  const person = (await w.claude.card('approval', { proposal: await proposed(w, { to: '@design', text: 'Hi.' }) })).proposal!;
  assert.deepEqual([person.send.where, person.send.person.starts], [{ sort: 'direct message', people: [{ name: 'design', address: null }] }, true]);
  assert.ok(designer);
  await w.claude.close();
});

test('an existing direct message with Ben is used, and the card says it’s theirs', async () => {
  const w = await world();
  const direct = slack.direct(w.people.ana, w.people.ben);
  slack.post(direct, { user: w.people.ben, text: 'Lunch?' });
  const id = await proposed(w, { to: 'Ben Moe', text: 'Sure, 12:00.' });
  const card = (await w.claude.card('approval', { proposal: id })).proposal!;
  assert.equal(card.send.person.starts, false);
  const before = slack.opened.length;
  assert.equal((await sendOnCard(w, id)).proposal!.send.outcome, 'sent');
  assert.equal(slack.opened.length, before);
  assert.deepEqual(anasIn(w, direct).map((raw) => raw.text), ['Sure, 12:00.']);
  assert.equal((await stateOf(id)).result, w.ref(`${direct}/${anasIn(w, direct)[0].ts}`));
  await w.claude.close();
});

test('an answer lost after the opening is settled by looking in that conversation: one post at most, never posted again', async () => {
  const w = await world();
  // Lost after Slack stored it: found in the new direct message.
  const stored = await proposed(w, { to: 'Ben Moe', text: 'After, stored.' });
  slack.loseNextAnswer({ how: '503', stored: true });
  const before = posts();
  assert.equal((await sendOnCard(w, stored)).proposal!.send.outcome, 'sent');
  const direct = directWith(w, w.people.ben)!;
  const [found] = anasIn(w, direct);
  assert.deepEqual(await stateOf(stored), { state: 'approved', outcome: 'sent', result: w.ref(`${direct}/${found.ts}`) });
  assert.equal(posts(), before + 1);
  await aSecond();
  // Lost before Slack stored it, after the opening: Homing can't tell, and doesn't post again.
  const cara = slack.direct(w.people.ana, w.people.cara);
  slack.post(cara, { user: w.people.ana, text: 'Lost, before.' });
  const lost = await proposed(w, { to: 'Cara Lund', text: 'Lost, before.' });
  slack.loseNextAnswer({ how: 'fatal_error', stored: false });
  assert.equal((await sendOnCard(w, lost)).proposal!.send.outcome, 'unknown');
  assert.deepEqual(await stateOf(lost), { state: 'approved', outcome: 'unknown', result: null });
  assert.equal(posts(), before + 2);
  assert.deepEqual(anasIn(w, cara).map((raw) => raw.text), ['Lost, before.']);
  const read = (await w.claude.call('read', { ref: `proposal:${lost}` })).text;
  assert.ok(read.includes(`Ask the user to look in their direct message with "Cara Lund" in Slack.`), read);
  await w.claude.close();
});

test('a send left unfinished after the opening is settled by looking in the direct message the person has with them now, never by posting', async () => {
  const w = await world();
  const id = await proposed(w, { to: 'Ben Moe', text: 'Left unfinished.' });
  // Homing stopped after Slack opened the direct message and stored the post, and started again knowing nothing of either.
  const direct = slack.direct(w.people.ana, w.people.ben);
  const ts = slack.post(direct, { user: w.people.ana, text: 'Left unfinished.', more: { bot_id: 'B0HOMING01', app_id: 'A0HOMING' } });
  await as({ ...w.ana, direct: true }, (s) => s.tx`update proposals set state = 'approved', outcome = 'sending' where id = ${id}`);
  await admin`update proposals set outcome_at = to_timestamp(${Number(ts.split('.')[0]) - 30}) where id = ${id}`;
  const before = [opens(), posts()];
  await w.claude.call('read', { ref: `proposal:${id}` });
  assert.deepEqual(await stateOf(id), { state: 'approved', outcome: 'sent', result: w.ref(`${direct}/${ts}`) });
  // Stopped before the opening: there's no direct message with Cara, so Homing can't tell, and opens nothing.
  const none = await proposed(w, { to: 'Cara Lund', text: 'Never opened.' });
  await as({ ...w.ana, direct: true }, (s) => s.tx`update proposals set state = 'approved', outcome = 'sending' where id = ${none}`);
  await admin`update proposals set outcome_at = now() - interval '10 minutes' where id = ${none}`;
  await w.claude.call('read', { ref: `proposal:${none}` });
  assert.deepEqual(await stateOf(none), { state: 'approved', outcome: 'unknown', result: null });
  assert.deepEqual([opens(), posts()], before);
  await w.claude.close();
});

test('Slack refusing to open the conversation, or not answering, posts nothing and says so', async () => {
  const w = await world();
  const [unanswered, gone] = [await proposed(w, { to: 'Ben Moe', text: 'Not opened.' }), await proposed(w, { to: 'Cara Lund', text: 'Deactivated.' })];
  const before = posts();
  slack.refuse(w.workspace, 'conversations.open', 'fatal_error', { once: true });
  const one = await sendOnCard(w, unanswered);
  assert.deepEqual([one.proposal!.send.outcome, one.proposal!.send.problem], ['refused', 'Slack didn’t open the conversation with them, so it wasn’t posted']);
  w.people.cara.deleted = true;
  const two = await sendOnCard(w, gone);
  assert.deepEqual([two.proposal!.send.outcome, two.proposal!.send.problem], ['refused', 'that person’s account is deactivated']);
  assert.equal(posts(), before);
  assert.deepEqual([directWith(w, w.people.ben), directWith(w, w.people.cara)], [undefined, undefined]);
  w.people.cara.deleted = false;
  await w.claude.close();
});

test('Ben, whose direct message with Ana is on her never-read list, is refused before Slack is asked to open anything, and one that waited sends nothing', async () => {
  const w = await world();
  const direct = slack.direct(w.people.ana, w.people.ben);
  const lunch = slack.post(direct, { user: w.people.ben, text: 'Lunch?' });
  const waiting = await proposed(w, { to: 'Ben Moe', text: 'Before the list.' });
  assert.ok(!(await w.claude.call('act', { action: 'chat.never_read', input: { message: w.ref(`${direct}/${lunch}`) } })).failed);
  const asked = { ...slack.asked };
  assert.deepEqual(await w.claude.send({ to: 'Ben Moe', text: 'Hi.' }), {
    failed: true,
    text: `That conversation is on the never-read list of the user's chat ${w.address}, so Homing sends nothing there. Nothing waits.`,
  });
  const said = 'When you pressed Send, the conversation was on your never-read list, so Homing sent nothing there.';
  const sent = await w.claude.card('decide', { proposal: waiting, approve: true, shown: (await w.claude.card('approval', { proposal: waiting })).proposal!.send.shown });
  assert.deepEqual([sent.failed, sent.text], [true, said]);
  assert.deepEqual(await stateOf(waiting), { state: 'open', outcome: null, result: said });
  for (const method of ['conversations.open', 'chat.postMessage', 'conversations.history']) assert.equal(slack.asked[method] ?? 0, asked[method] ?? 0, method);
  // Cara had no conversation with Ana when it was proposed. Then she wrote to Ana, who put that on her list: Send opens nothing.
  const first = await proposed(w, { to: 'Cara Lund', text: 'Before Cara wrote.' });
  const cara = slack.direct(w.people.ana, w.people.cara);
  const hello = slack.post(cara, { user: w.people.cara, text: 'Hello Ana' });
  assert.ok(!(await w.claude.call('act', { action: 'chat.never_read', input: { message: w.ref(`${cara}/${hello}`) } })).failed);
  const later = await w.claude.card('decide', { proposal: first, approve: true, shown: (await w.claude.card('approval', { proposal: first })).proposal!.send.shown });
  assert.deepEqual([later.failed, later.text], [true, said]);
  for (const method of ['conversations.open', 'chat.postMessage', 'conversations.history']) assert.equal(slack.asked[method] ?? 0, asked[method] ?? 0, method);
  await w.claude.close();
});

test('the question in the conversation says who, and that it starts a conversation with them', async () => {
  const w = await world();
  const code = await assistantOf(w.ana, { capabilities: { elicitation: { form: {} } }, versionNegotiation: { mode: 'auto' } }, 'claude-code');
  const asked: string[] = [];
  code.client.setRequestHandler('elicitation/create', async (request) => {
    asked.push((request.params as unknown as { message: string }).message);
    return { action: 'accept', content: { decision: 'approve' } };
  });
  await code.send({ to: 'Ben Moe', text: 'Hi Ben.' });
  assert.deepEqual(asked, [[
    `Send this message as you in ${w.address}?`,
    'Claude wrote it for you as a new message.',
    `To: Ben Moe, Product designer, in ${w.address}. You have no conversation with Ben Moe yet: this starts one.`,
    'Its text:\n> Hi Ben.',
    'It isn’t in Slack until you send it.',
    'Only you can send it, and Claude can’t do it for you. It goes once, exactly as shown.',
  ].join('\n\n')]);
  assert.deepEqual(anasIn(w, directWith(w, w.people.ben)!).map((raw) => raw.text), ['Hi Ben.']);
  await code.close();
  await w.claude.close();
});
