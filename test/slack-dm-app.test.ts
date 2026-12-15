// Issue #192, the maintainer's answers, point 2: Ana, who let Homing act for her in Slack, asks her
// assistant to send Ben a message, by his name (spec §6, §10). The card shows exactly who, with his
// full name, title and workspace, and that it starts a conversation with him. Slack is asked only what
// reading asks until she presses Send: then it looks at him again, opens the direct message and posts
// once, the post last. A name is matched under the fold, as said by voice; a name two people show
// sends nothing and names both, told apart, or says Homing can't tell them apart; an app, a bot,
// Slackbot and a deactivated account aren't found. An answer lost after the opening is settled by
// looking in that conversation, never by posting again. Slack is a stand-in that keeps Slack's side of
// the rules.

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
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
      `^Wrote a message for the user's chat ${address.replace(/\./g, '\\.')}, to "Ben Moe" \\(full name "Benjamin Moe", title "Product designer"\\), in a new direct message, which sending it starts\\. ` +
        `Nothing has been posted: it waits for the user to send it \\(proposal:${id}\\) until [^.]+\\. Homing shows them the exact message in a card here, to send or not\\.`,
    ),
  );
  // Proposing asked Slack only what reading asks: the workspace's people, and her channels and direct messages. Nothing was opened or posted.
  const changed = Object.keys(slack.asked).filter((method) => (slack.asked[method] ?? 0) !== (asked[method] ?? 0));
  assert.deepEqual(changed.sort(), ['users.conversations', 'users.list']);
  assert.equal(directWith(w, w.people.ben), undefined);

  // The card shows exactly who, by name, full name, title and workspace, and that it starts a conversation with him.
  const card = (await claude.card('approval', { proposal: id })).proposal!;
  const { shown, ...send } = card.send;
  assert.deepEqual(send, {
    what: 'message', from: address, personal: false, link: null, app: 'Slack',
    where: { sort: 'direct message', people: [{ name: 'Ben Moe', address: null }] }, people: 2, answers: null, goes: 'conversation',
    person: { name: 'Ben Moe', full: 'Benjamin Moe', title: 'Product designer', external: false, starts: true },
    text: 'Hi Ben, could you bring the new checkout flow on Thursday?', draft: null, outcome: null, endedAt: null, problem: null,
  });
  // Home and context say it goes to Ben, and context says a message can go to someone by their name.
  const [waiting] = (await w.ana.browser.json('/api/waiting')).body.waiting;
  assert.deepEqual([waiting.sends, waiting.where], ['message', { sort: 'direct message', people: [{ name: 'Ben Moe', address: null }] }]);
  const context = (await claude.call('context', { request: 'Write to Ben', space: `space:${w.acme}` })).text;
  assert.ok(context.includes('Claude wants to send a message to "Ben Moe", "Hi Ben, could you bring the new checkout flow on Thursday?"'), context);
  assert.ok(context.includes('`act` message.send writes a message there, in a channel by its name, to someone by their name or in answer to a message by its reference'), context);
  const waits = (await claude.call('read', { ref: `proposal:${id}` })).text;
  assert.ok(waits.includes('to "Ben Moe" (full name "Benjamin Moe", title "Product designer"), in a new direct message, which sending it starts'), waits);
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
      `- "Ben Moe" (full name "Benjamin Moe", title "Product designer"): to "@${w.people.ben.id}"\n` +
      `- "Ben Moe", of another organization, without a title: to "@${other.id}"\n` +
      'Ask the user which one they mean, then write to that one by what follows "to". Nothing waits.',
  });
  assert.deepEqual((await w.ana.browser.json('/api/waiting')).body.waiting, []);
  assert.equal(opens(), asked['conversations.open'] ?? 0);
  // The user meant the one from another organization, which the card says.
  const id = await proposed(w, { to: `@${other.id}`, text: 'Hi Ben.' });
  const card = (await w.claude.card('approval', { proposal: id })).proposal!;
  assert.deepEqual(card.send.person, { name: 'Ben Moe', full: null, title: null, external: true, starts: true });
  await w.claude.close();
});

test('an app, a bot, Slackbot, a deactivated account, someone Slack won’t show and the user aren’t found, and nothing waits', async () => {
  const w = await world();
  slack.person(w.workspace, 'Deploy Bot', { bot: true });
  slack.person(w.workspace, 'Linear', { app: true });
  slack.person(w.workspace, 'Old Ben', { deleted: true });
  slack.person(w.workspace, 'Hidden Hanna', { hidden: true });
  const asked = { ...slack.asked };
  const nobody = (name: string) => `Nobody Homing can write to in ${w.address} shows the name "${name}". Give the name they show in Slack, or their full name. Nothing waits.`;
  // Slack lists Slackbot among the workspace's people, and doesn't call it a bot.
  for (const name of ['Deploy Bot', 'Linear', 'Old Ben', 'Hidden Hanna', 'Ana Berg', 'Slackbot', 'USLACKBOT']) assert.deepEqual(await w.claude.send({ to: `@${name}`, text: 'Hi.' }), { failed: true, text: nobody(name) });
  // Without @, the same, and nor is a channel by that name.
  assert.equal((await w.claude.send({ to: 'Old Ben', text: 'Hi.' })).text, `The user isn't in a channel called "Old Ben" in ${w.address}, and nobody Homing can write to there shows that name. Give a channel's name exactly as Slack shows it, without characters that hide text, a person's name as Slack shows it or their full name, or answer a message by its reference. Nothing waits.`);
  assert.equal(opens(), asked['conversations.open'] ?? 0);
  assert.deepEqual((await w.ana.browser.json('/api/waiting')).body.waiting, []);
  await w.claude.close();
});

test('a name is matched as said, in any case, form or with hidden characters, and the names that are then the same are several', async () => {
  const w = await world();
  const lower = slack.person(w.workspace, 'ben', { realName: 'Ben Lund' });
  const upper = slack.person(w.workspace, 'Ben', { realName: 'Ben Berg' });
  const composed = slack.person(w.workspace, 'José Ruiz', { title: 'Chef' });
  const decomposed = slack.person(w.workspace, 'José Ruiz');
  slack.person(w.workspace, 'Cara‍ Lund');
  const asked = { ...slack.asked };
  // As an assistant writes what the user said: "ben moe" is the one Ben Moe, and so is his name with a hidden character in it, and his full name.
  for (const to of ['ben moe', '@BEN  MOE', 'Ben​ Moe', 'benjamin moe']) {
    const card = (await w.claude.card('approval', { proposal: await proposed(w, { to, text: 'Hi.' }) })).proposal!;
    assert.equal(card.send.person.name, 'Ben Moe', to);
  }
  // "ben" and "Ben" are the same name, so either is several.
  for (const to of ['ben', 'Ben']) {
    assert.deepEqual(await w.claude.send({ to, text: 'Hi.' }), {
      failed: true,
      text:
        `2 people in ${w.address} show the name "${to}", so Homing can't tell which one is meant:\n` +
        `- "ben" (full name "Ben Lund"), without a title: to "@${lower.id}"\n` +
        `- "Ben" (full name "Ben Berg"), without a title: to "@${upper.id}"\n` +
        'Ask the user which one they mean, then write to that one by what follows "to". Nothing waits.',
    });
  }
  // José Ruiz, composed or not, is one name, shown by two people.
  for (const to of ['José Ruiz', 'José Ruiz', 'josé ruiz']) {
    assert.deepEqual(await w.claude.send({ to, text: 'Hi.' }), {
      failed: true,
      text:
        `2 people in ${w.address} show the name "${to}", so Homing can't tell which one is meant:\n` +
        `- "José Ruiz" (title "Chef"): to "@${composed.id}"\n` +
        `- "José Ruiz", without a title: to "@${decomposed.id}"\n` +
        'Ask the user which one they mean, then write to that one by what follows "to". Nothing waits.',
    });
  }
  // Cara Lund and Cara Lund with a joiner are one name, and nothing else tells them apart.
  for (const to of ['Cara Lund', 'Cara‍ Lund']) {
    assert.deepEqual(await w.claude.send({ to, text: 'Hi.' }), {
      failed: true,
      text: `2 people in ${w.address} show the name "${to}", and some of them have the same name, full name, title and organization, so Homing can't tell them apart: the user can write to them in Slack. Nothing waits.`,
    });
  }
  assert.equal(opens(), asked['conversations.open'] ?? 0);
  // Each to Ben Moe replaced the one before it, so one waits.
  assert.equal((await w.ana.browser.json('/api/waiting')).body.waiting.length, 1);
  await w.claude.close();
});

test('people who show the same name are told apart by their full names, or Homing says it can’t tell them apart; and the card shows a full name that differs', async () => {
  const w = await world();
  slack.person(w.workspace, 'Sam');
  slack.person(w.workspace, 'Sam');
  const holm = slack.person(w.workspace, 'Alex', { realName: 'Alex Holm' });
  const berg = slack.person(w.workspace, 'Alex', { realName: 'Alex Berg' });
  const kim = slack.person(w.workspace, 'Kim', { realName: 'Kim Berg' });
  // Two "Sam"s, without a title, are the same in everything Homing can show, so it offers no one to choose.
  const sams = await w.claude.send({ to: 'Sam', text: 'Hi.' });
  assert.deepEqual(sams, {
    failed: true,
    text: `2 people in ${w.address} show the name "Sam", and some of them have the same name, full name, title and organization, so Homing can't tell them apart: the user can write to them in Slack. Nothing waits.`,
  });
  // Two "Alex"s are told apart by their full names.
  assert.deepEqual(await w.claude.send({ to: 'Alex', text: 'Hi.' }), {
    failed: true,
    text:
      `2 people in ${w.address} show the name "Alex", so Homing can't tell which one is meant:\n` +
      `- "Alex" (full name "Alex Holm"), without a title: to "@${holm.id}"\n` +
      `- "Alex" (full name "Alex Berg"), without a title: to "@${berg.id}"\n` +
      'Ask the user which one they mean, then write to that one by what follows "to". Nothing waits.',
  });
  // Kim's card, page and `read` show her full name beside the name she shows.
  const id = await proposed(w, { to: 'Kim', text: 'Hi Kim.' });
  const card = (await w.claude.card('approval', { proposal: id })).proposal!;
  assert.deepEqual(card.send.person, { name: 'Kim', full: 'Kim Berg', title: null, external: false, starts: true });
  assert.deepEqual((await w.ana.browser.json(`/api/proposals/${id}`)).body.proposal.send.person, card.send.person);
  assert.ok((await w.claude.call('read', { ref: `proposal:${id}` })).text.includes('to "Kim" (full name "Kim Berg"), in a new direct message'));
  assert.equal((await sendOnCard(w, id)).proposal!.send.outcome, 'sent');
  assert.deepEqual(anasIn(w, directWith(w, kim)!).map((raw) => raw.text), ['Hi Kim.']);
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
  // Deactivated just after Homing looked at her as Ana pressed Send.
  slack.refuse(w.workspace, 'conversations.open', 'user_disabled', { once: true });
  const two = await sendOnCard(w, gone);
  assert.deepEqual([two.proposal!.send.outcome, two.proposal!.send.problem], ['refused', 'that person’s account is deactivated']);
  assert.equal(posts(), before);
  assert.deepEqual([directWith(w, w.people.ben), directWith(w, w.people.cara)], [undefined, undefined]);
  await w.claude.close();
});

test('Slack answering the opening with a conversation with someone else posts nothing there', async () => {
  const w = await world();
  const cara = slack.direct(w.people.ana, w.people.cara);
  const id = await proposed(w, { to: 'Ben Moe', text: 'Only for Ben.' });
  const before = posts();
  slack.openNextAs = cara;
  const sent = await sendOnCard(w, id);
  assert.deepEqual([sent.proposal!.send.outcome, sent.proposal!.send.problem], ['refused', 'Slack didn’t open the conversation with them, so it wasn’t posted']);
  assert.equal(posts(), before);
  assert.deepEqual(anasIn(w, cara), []);
  assert.equal(directWith(w, w.people.ben), undefined);
  await w.claude.close();
});

test('Homing posts only in the direct message Send looked at: another that Slack opens, one gone for Ana, or one started just before the opening posts nothing, and says why', async () => {
  const w = await world();
  const other = 'Slack opened another conversation with Ben Moe than the one Homing checked, so it wasn’t posted';
  // Slack opens another direct message with Ben than the one it was proposed for, where Ana wrote since.
  const d1 = slack.direct(w.people.ana, w.people.ben);
  slack.post(d1, { user: w.people.ben, text: 'Lunch?' });
  const opened = await proposed(w, { to: 'Ben Moe', text: 'Sure, 12:00.' });
  const d2 = slack.direct(w.people.ana, w.people.ben);
  slack.post(d2, { user: w.people.ana, text: 'Sure, noon works.' });
  const before = posts();
  slack.openNextAs = d2;
  const sent = await sendOnCard(w, opened);
  assert.deepEqual([sent.proposal!.send.outcome, sent.proposal!.send.problem], ['refused', other]);
  assert.deepEqual(await stateOf(opened), { state: 'approved', outcome: 'refused', result: other });
  const read = (await w.claude.call('read', { ref: `proposal:${opened}` })).text;
  assert.ok(read.includes(other), read);
  assert.deepEqual([anasIn(w, d1), anasIn(w, d2).map((raw) => raw.text)], [[], ['Sure, noon works.']]);

  // The one it was proposed for is gone for Ana, and she has another with Ben, where she wrote since: Send checks the one it was proposed for.
  const gone = await proposed(w, { to: 'Ben Moe', text: 'Sure, 12:30.' });
  slack.leave(d1, w.people.ana);
  const notFound = 'When you pressed Send, Slack couldn’t find that conversation for you, so nothing was sent.';
  assert.deepEqual(await sendOnCard(w, gone).then(({ failed, text }) => ({ failed, text })), { failed: true, text: notFound });
  assert.deepEqual(await stateOf(gone), { state: 'open', outcome: null, result: notFound });

  // To Cara, with no direct message, Send finds none, and Ana starts one with her just before the opening.
  const none = await proposed(w, { to: 'Cara Lund', text: 'Hi Cara.' });
  const shown = (await w.claude.card('approval', { proposal: none })).proposal!;
  let started: string | undefined;
  slack.beforeNextOpen = () => {
    started = slack.direct(w.people.ana, w.people.cara);
    slack.post(started, { user: w.people.ana, text: 'Hi Cara, me first.' });
  };
  const first = await w.claude.card('decide', { proposal: none, approve: true, shown: shown.send.shown });
  const cara = 'Slack opened another conversation with Cara Lund than the one Homing checked, so it wasn’t posted';
  assert.deepEqual([first.proposal!.send.outcome, first.proposal!.send.problem], ['refused', cara]);
  assert.deepEqual(anasIn(w, started!).map((raw) => raw.text), ['Hi Cara, me first.']);
  assert.equal(posts(), before);
  await w.claude.close();
});

test('to someone with no direct message when it was proposed, who started one since, it goes in that one, once', async () => {
  const w = await world();
  const id = await proposed(w, { to: 'Ben Moe', text: 'Could you bring the checkout flow?' });
  const direct = slack.direct(w.people.ana, w.people.ben);
  slack.post(direct, { user: w.people.ben, text: 'Hi Ana, about Thursday?' });
  const before = posts();
  assert.equal((await sendOnCard(w, id)).proposal!.send.outcome, 'sent');
  assert.equal(posts(), before + 1);
  assert.deepEqual(anasIn(w, direct).map((raw) => raw.text), ['Could you bring the checkout flow?']);
  await w.claude.close();
});

test('Send looks at the person again: Ben renamed or deactivated since it was proposed sends nothing, and it waits only to be declined', async () => {
  const w = await world();
  const [renamed, deactivated] = [await proposed(w, { to: 'Ben Moe', text: 'Renamed.' }), await proposed(w, { to: 'Cara Lund', text: 'Deactivated.' })];
  w.people.ben.displayName = 'Benny';
  w.people.cara.deleted = true;
  for (const [id, said] of [
    [renamed, 'When you pressed Send, Ben Moe showed another name or title in Slack than this message did, so nothing was sent.'],
    [deactivated, 'When you pressed Send, Cara Lund’s account in Slack was deactivated, so nothing was sent.'],
  ]) {
    const asked = { ...slack.asked };
    const people = slack.asked['users.list'];
    const sent = await w.claude.card('decide', { proposal: id, approve: true, shown: (await w.claude.card('approval', { proposal: id })).proposal!.send.shown });
    assert.deepEqual([sent.failed, sent.text], [true, said]);
    assert.deepEqual(await stateOf(id), { state: 'open', outcome: null, result: said });
    // Slack was asked about them once, directly, and nothing was opened or posted.
    assert.equal(slack.asked['users.info'], (asked['users.info'] ?? 0) + 1);
    assert.equal(slack.asked['users.list'], people);
    for (const method of ['conversations.open', 'chat.postMessage']) assert.equal(slack.asked[method] ?? 0, asked[method] ?? 0, method);
    const read = (await w.claude.call('read', { ref: `proposal:${id}` })).text;
    assert.ok(read.includes(`It can't be sent: ${said} It waits for the user only to decline it, until `) && read.includes('Nothing has been sent. If the user still wants it sent, propose it again.'), read);
  }
  assert.deepEqual([directWith(w, w.people.ben), directWith(w, w.people.cara)], [undefined, undefined]);
  w.people.cara.deleted = false;
  await w.claude.close();
});

test('with more people than Homing looks through, a name before or past the cut and an id past it find nobody, and a channel by its name is found', async () => {
  const w = await world();
  // Ten pages of two: Slackbot, Ana, Cara, Ben and sixteen more, and then Lars.
  slack.peoplePage = 2;
  try {
    for (let n = 1; n <= 16; n++) slack.person(w.workspace, `Person ${n}`);
    const lars = slack.person(w.workspace, 'Lars Late');
    slack.channel(w.workspace, 'launch', [w.people.ana, w.people.cara]);
    const asked = { ...slack.asked };
    assert.deepEqual(await w.claude.send({ to: 'Ben Moe', text: 'Hi.' }), {
      failed: true,
      text: `Homing couldn't look through everyone in ${w.address}, as there are more people than it lists at once, so it can't tell that only one shows the name "Ben Moe". Nothing waits.`,
    });
    for (const to of ['Lars Late', `@${lars.id}`]) {
      assert.deepEqual(await w.claude.send({ to, text: 'Hi.' }), {
        failed: true,
        text: `Homing couldn't look through everyone in ${w.address}, as there are more people than it lists at once, so it can't tell who shows the name "${to.replace(/^@/, '')}", or that only one does. Nothing waits.`,
      });
    }
    // Ten pages, read once.
    assert.equal(slack.asked['users.list'], (asked['users.list'] ?? 0) + 10);
    assert.equal((await w.claude.card('approval', { proposal: await proposed(w, { to: 'launch', text: 'Hi all.' }) })).proposal!.send.where.name, 'launch');
    // An id is only ever one person's.
    assert.equal((await w.claude.card('approval', { proposal: await proposed(w, { to: `@${w.people.ben.id}`, text: 'Hi.' }) })).proposal!.send.person.name, 'Ben Moe');
  } finally {
    slack.peoplePage = 999;
  }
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

test('the question in the conversation says who, by their full name too, and that it starts a conversation with them', async () => {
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
    `To: Ben Moe (Benjamin Moe), Product designer, in ${w.address}. You have no conversation with Ben Moe yet: this starts one.`,
    'Its text:\n> Hi Ben.',
    'It isn’t in Slack until you send it.',
    'Only you can send it, and Claude can’t do it for you. It goes once, exactly as shown.',
  ].join('\n\n')]);
  assert.deepEqual(anasIn(w, directWith(w, w.people.ben)!).map((raw) => raw.text), ['Hi Ben.']);
  await code.close();
  await w.claude.close();
});

// Issue #192, piece two, PR 3, for a message to someone by their name: what's written there since, and Ana writing there
// herself, count only once there is a conversation with them.
describe('ending once Ana wrote to them herself', () => {
  const wrote = 'You wrote there yourself, so Homing won’t send it.';
  const endedAs = async (id: string) => (await admin<{ state: string; draft: string | null }[]>`select state, draft from proposals where id = ${id}`)[0];
  const keepsNewest = async (id: string) => (await admin<{ kept: boolean }[]>`select change -> 'message' ? 'newest' as kept from proposals where id = ${id}`)[0].kept;

  test('with no direct message when it was proposed, nothing counts until there is one, and then all of it does', async () => {
    const w = await world();
    const id = await proposed(w, { to: 'Ben Moe', text: 'Could you bring the checkout flow?' });
    assert.equal(await keepsNewest(id), false);
    const card = (await w.claude.card('approval', { proposal: id })).proposal!;
    assert.deepEqual([card.state, card.send.since, card.send.problem], ['open', undefined, null]);
    // Ben starts the conversation: that's written since, and ends nothing.
    const direct = slack.direct(w.people.ana, w.people.ben);
    slack.post(direct, { user: w.people.ben, text: 'Hi Ana, about Thursday?' });
    const since = (await w.claude.card('approval', { proposal: id })).proposal!.send.since;
    assert.deepEqual([since.count, since.more, since.latest.by.name], [1, false, 'Ben Moe']);
    assert.equal((await w.ana.browser.json('/api/waiting')).body.waiting.length, 1);
    // Ana answers him herself: Home ends it, and Send opens and posts nothing.
    slack.post(direct, { user: w.people.ana, text: 'Yes, I’ll bring it.' });
    assert.deepEqual((await w.ana.browser.json('/api/waiting')).body.waiting, []);
    assert.deepEqual(await endedAs(id), { state: 'taken over', draft: 'sent' });
    const before = [opens(), posts()];
    const { failed, text } = await sendOnCard(w, id);
    assert.deepEqual({ failed, text }, { failed: true, text: wrote });
    assert.deepEqual([opens(), posts()], before);
    await w.claude.close();
  });

  test('with more direct messages than Homing looks through, Send can’t tell whether Ana wrote to Ben past the cut, so it opens and posts nothing', async () => {
    const w = await world();
    const id = await proposed(w, { to: 'Ben Moe', text: 'Could you bring the checkout flow?' });
    for (let n = 0; n < 9_991; n++) slack.direct(w.people.ana, w.people.cara);
    const direct = slack.direct(w.people.ana, w.people.ben);
    slack.post(direct, { user: w.people.ana, text: 'Bring the flow please.' });
    const before = [opens(), posts()];
    const said = 'Homing couldn’t look through all your direct messages to check whether you wrote to Ben Moe yourself, so nothing was sent.';
    const { failed, text } = await sendOnCard(w, id);
    assert.deepEqual({ failed, text }, { failed: true, text: said });
    assert.deepEqual(await stateOf(id), { state: 'open', outcome: null, result: said });
    assert.deepEqual([opens(), posts()], before);
    assert.deepEqual(anasIn(w, direct).map((raw) => raw.text), ['Bring the flow please.']);
    await w.claude.close();
  });

  test('with a direct message there already, it’s looked at as any: Ana writing before it was proposed ends nothing, and after it does', async () => {
    const w = await world();
    const direct = slack.direct(w.people.ana, w.people.ben);
    slack.post(direct, { user: w.people.ana, text: 'Lunch on Friday?' });
    const id = await proposed(w, { to: 'Ben Moe', text: 'Or Thursday?' });
    assert.equal(await keepsNewest(id), true);
    assert.equal((await w.claude.card('approval', { proposal: id })).proposal!.state, 'open');
    slack.post(direct, { user: w.people.ben, text: 'Friday works.' });
    assert.equal((await w.claude.card('approval', { proposal: id })).proposal!.send.since.count, 1);
    slack.post(direct, { user: w.people.ana, text: 'Great, Friday then.' });
    const before = [opens(), posts()];
    const { failed, text } = await sendOnCard(w, id);
    assert.deepEqual({ failed, text }, { failed: true, text: wrote });
    assert.deepEqual(await endedAs(id), { state: 'taken over', draft: 'sent' });
    assert.deepEqual([opens(), posts()], before);
    await w.claude.close();
  });
});
