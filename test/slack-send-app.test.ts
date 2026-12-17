// Issue #192, piece two: Ana, who let Homing act for her in Slack, asks her assistant for a reply to
// Cara in acme-launch (spec §6, §7, §10). A card shows where it goes, about how many are in the
// channel, Cara's message and the text. Slack is asked only what reading asks until she presses Send,
// and then for exactly one post: one message by her lands in Cara's thread, which `read` opens by the
// proposal's reference. An answer Slack never gave is settled by looking, never by posting again,
// and only a refusal Homing knows means nothing went. The text mentions nobody. Slack is a stand-in
// that keeps Slack's side of the rules, its posting quirks too.

import assert from 'node:assert/strict';
import { after, afterEach, before, beforeEach, describe, test } from 'node:test';
import type { ClientOptions } from '@modelcontextprotocol/client';
import { authDatabaseUrl } from '../src/db.ts';
import { startServer, type Homing } from '../src/server.ts';
import { slackConnector, SlackWithheld } from '../src/slack.ts';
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

// What Homing logs, so tests can look for what mustn't be there.
let logged: string[] = [];
const originals = { error: console.error, warn: console.warn, log: console.log };
beforeEach(() => {
  logged = [];
  for (const level of ['error', 'warn', 'log'] as const) console[level] = (...values: unknown[]) => void logged.push(values.map(String).join(' '));
});
afterEach(() => Object.assign(console, originals));

/** Someone sets up Slack for their workspace in a space and connects their account, and, unless told otherwise, lets Homing act for them. */
async function connect(who: Member, space: string, person: Person, { act = true } = {}): Promise<{ connection: string; place: string }> {
  const { url } = await setUpSlack(slack, who.browser, space, person.workspace);
  const back = new URL(slack.signIn(url, person));
  assert.equal((await who.browser.fetch(back.pathname + back.search)).headers.get('location'), `/spaces/${space}/connections?connection=connected`);
  const [{ connection, place }] = await admin<{ connection: string; place: string }[]>`
    select c.id as connection, p.id as place from connections c join places p on p.connection_id = c.id where c.person_id = ${who.id} and c.account = ${person.id} and c.revoked_at is null
  `;
  if (act) {
    const started = await startConnecting(who, 'slack', space, { again: connection, act: true });
    assert.equal(started.status, 200, JSON.stringify(started.body));
    const again = new URL(slack.signIn(started.body.url as string, person));
    assert.equal((await who.browser.fetch(again.pathname + again.search)).headers.get('location'), `/connections/${connection}?connection=connected`);
  }
  return { connection, place };
}

type Card = { failed: boolean; text: string; proposal?: Record<string, any> };

/** Each person's assistant, connected once, as allowing one again ends its earlier sign-in. */
const signedIn = new Map<string, Assistant>();

/**
 * Someone's assistant, Claude, which shows the approval card, and calls the card's own tools the way
 * the card does when they press a button; or, by its name and what it says it takes, Claude Code.
 */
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
 * Ana, Cara and Ben in Homing, Ana and Cara in Acme, Ben at Beta; in Slack, Acme's workspace, where
 * the three of them and 37 others are in the private channel acme-launch, shared with another
 * organization, with Cara's message there, edited, and a reply. Ana's Slack is connected in Acme, and
 * she let Homing act for her.
 */
async function world({ act = true } = {}) {
  const [ana, cara, ben] = [await member(homing.url, 'Ana'), await member(homing.url, 'Cara'), await member(homing.url, 'Ben')];
  const acme = await as(ana, async (s) => {
    const acme = await createSpace(s, { name: 'Acme' });
    await addMember(s, acme, cara.id);
    return acme;
  });
  const workspace = slack.workspace(`acme${crypto.randomUUID().slice(0, 8)}`);
  const people = { ana: slack.person(workspace, 'Ana Berg'), cara: slack.person(workspace, 'Cara Lund'), ben: slack.person(workspace, 'Ben Moe') };
  const others = Array.from({ length: 37 }, (_, n) => slack.person(workspace, `Person ${n + 1}`));
  const channel = slack.channel(workspace, 'acme-launch', [...Object.values(people), ...others], { private: true, shared: true });
  const review = slack.post(channel, { user: people.cara, text: 'Review moved to 18 December.' });
  slack.edit(channel, review, 'Review moved to 19 December. Can everyone make it?');
  const reply = slack.post(channel, { user: people.ben, text: '19th works.', thread: review });
  const { connection, place } = await connect(ana, acme, people.ana, { act });
  return { ana, cara, ben, acme, workspace, people, channel, review, reply, connection, place, address: `${workspace.domain}.slack.com`, claude: await assistantOf(ana), ref: (id: string) => `slack:${place}:${id}` };
}

type World = Awaited<ReturnType<typeof world>>;

const proposalIn = (text: string) => /proposal:([0-9a-f-]{36})/.exec(text)?.[1];

/** When a message was written, as an answer tells it in UTC, Ana's zone until she uses the app. */
const at = (ts: string) => new Date(Number(ts.split('.')[0]) * 1000).toISOString().slice(0, 16).replace('T', ' ');

/** Ana presses Send on the card, with what it showed her. */
async function sendOnCard(w: World, id: string): Promise<Card> {
  const shown = (await w.claude.card('approval', { proposal: id })).proposal!;
  return w.claude.card('decide', { proposal: id, approve: true, shown: shown.send.shown });
}

/** Ana presses Send on the card, which refuses: whether it failed, and what it said. */
const refusedOnCard = async (w: World, id: string) => {
  const { failed, text } = await sendOnCard(w, id);
  return { failed, text };
};

/** Ana's assistant writes a reply, which waits for her: the proposal's id. */
async function proposed(w: World, input: Record<string, unknown>): Promise<string> {
  const answer = await w.claude.send(input);
  assert.ok(!answer.failed, answer.text);
  return proposalIn(answer.text)!;
}

/** The proposal's state and how sending it ended. */
const stateOf = async (id: string) => (await admin<{ state: string; outcome: string | null; result: string | null }[]>`select state, outcome, result from proposals where id = ${id}`)[0];

/** How many posts Slack was asked for. */
const posts = () => slack.asked['chat.postMessage'] ?? 0;

/** The messages Ana's account has in a conversation, as Slack keeps them. */
const anasIn = (w: World, conversation: string) => slack.messagesIn(conversation).filter((raw) => raw.user === w.people.ana.id);

/** Slack takes one post a second in a conversation. */
const aSecond = () => new Promise((resolve) => setTimeout(resolve, 1_000));

/** When a message was written, by Slack's clock, in seconds. */
const secondsOf = (ts: string) => Number(ts.split('.')[0]);

/**
 * Homing stopped right after marking Ana's message sending, which she approved so many seconds after
 * a message there was written, by Slack's clock; so, started again, Homing knows only what the proposal
 * keeps of where it goes. Then `read` settles it.
 */
async function settledAfterRestart(w: World, id: string, after: string, seconds: number): Promise<void> {
  await as({ ...w.ana, direct: true }, (s) => s.tx`update proposals set state = 'approved', outcome = 'sending' where id = ${id}`);
  await admin`update proposals set outcome_at = to_timestamp(${secondsOf(after) + seconds}) where id = ${id}`;
  await w.claude.call('read', { ref: `proposal:${id}` });
}

/** How a send that went nowhere Homing can tell ends. */
const cantTell = { state: 'approved', outcome: 'unknown', result: null };

test('Ana sees the card with the channel, about how many are in it and Cara’s message, presses Send, and one message by her is in Cara’s thread, which `read` opens', async () => {
  const w = await world();
  const { claude, channel, review, address, place } = w;
  const asked = { ...slack.asked };
  const answer = await claude.send({ to: w.ref(`${channel}/${review}`), text: 'Thanks Cara, the 19th works for me.' });
  assert.ok(!answer.failed, answer.text);
  const id = proposalIn(answer.text)!;
  assert.match(
    answer.text,
    new RegExp(
      `^Wrote a message for the user's chat ${address.replace(/\./g, '\\.')}, in the private channel "acme-launch", in the thread under "Cara Lund"'s message of ${at(review)}\\. ` +
        `Nothing has been posted: it waits for the user to send it \\(proposal:${id}\\) until [^.]+\\. Homing shows them the exact message in a card here, to send or not\\.`,
    ),
  );
  assert.ok(answer.text.endsWith('Only they can send it, and they may change its text first, so never say it was sent, or what it said, until `read` shows it. To change it, write it again for the same place, which replaces it. It ends by itself if they write there first.'), answer.text);
  // Proposing asked Slack only what reading asks: nothing that writes.
  assert.equal(posts(), asked['chat.postMessage'] ?? 0);
  assert.deepEqual(Object.keys(slack.asked).filter((method) => (slack.asked[method] ?? 0) !== (asked[method] ?? 0)).filter((method) => !/^(conversations\.(history|replies|info)|users\.info)$/.test(method)), []);

  // The card shows where it goes, by name, the sort of conversation, about how many are in it, Cara's message and the text.
  const card = (await claude.card('approval', { proposal: id })).proposal!;
  const { shown, ...send } = card.send;
  assert.ok(shown);
  assert.deepEqual(send, {
    what: 'message', from: address, personal: false, link: null, app: 'Slack',
    where: { sort: 'channel', name: 'acme-launch', private: true, shared: true }, people: 40,
    answers: { by: { name: 'Cara Lund', address: null }, at: new Date(Number(review.split('.')[0]) * 1000).toISOString(), edited: true, reply: false, text: 'Review moved to 19 December. Can everyone make it?' },
    goes: 'under it', person: null, text: 'Thanks Cara, the 19th works for me.', draft: null, outcome: null, endedAt: null, problem: null,
  });
  // Home lists it by where it goes, with its text, and so does context.
  const [waiting] = (await w.ana.browser.json('/api/waiting')).body.waiting;
  assert.deepEqual([waiting.sends, waiting.where, waiting.text], ['message', { sort: 'channel', name: 'acme-launch', private: true, shared: true }, 'Thanks Cara, the 19th works for me.']);
  const context = (await claude.call('context', { request: 'Answer Cara', space: `space:${w.acme}` })).text;
  assert.ok(context.includes('Claude wants to send a message in "acme-launch", "Thanks Cara, the 19th works for me."'), context);
  // Reading it while it waits shows its text, set apart, as the card does, so a later conversation knows what waits.
  const waits = (await claude.call('read', { ref: `proposal:${id}` })).text;
  assert.ok(waits.includes('\n\nIts text:\n> Thanks Cara, the 19th works for me.\n\nproposal:'), waits);
  assert.ok(context.includes('`act` message.send writes a message there, in a channel by its name, to someone by their name or in answer to a message by its reference, which the user sends only by approving it on a card'), context);

  // Send posts it once, as Ana, in Cara's thread.
  const sent = await sendOnCard(w, id);
  assert.ok(!sent.failed, sent.text);
  assert.equal(sent.proposal!.send.outcome, 'sent');
  assert.equal(posts(), (asked['chat.postMessage'] ?? 0) + 1);
  const mine = anasIn(w, channel);
  assert.equal(mine.length, 1);
  assert.deepEqual([mine[0].thread_ts, mine[0].text, mine[0].bot_id, mine[0].subtype], [review, 'Thanks Cara, the 19th works for me.', 'B0HOMING01', undefined]);
  assert.deepEqual(slack.posted.at(-1)!.notified, []);
  const reference = `slack:${place}:${channel}/${review}/${mine[0].ts}`;
  assert.deepEqual(await stateOf(id), { state: 'approved', outcome: 'sent', result: reference });

  // Her assistant learns it went, and the message's reference opens it, as hers, though Slack marks it with the app's bot_id.
  const read = (await claude.call('read', { ref: `proposal:${id}` })).text;
  assert.match(read, new RegExp(`The user approved sending it on [^,]+, and it was posted, once\\. The message is ${reference.replace(/[.]/g, '\\.')}, which \`read\` opens\\.`));
  const opened = (await claude.call('read', { ref: reference })).text;
  assert.ok(opened.includes('\nFrom: the user\n') && opened.includes('Thanks Cara, the 19th works for me.'), opened);
  // Pressing Send again sends nothing more.
  assert.ok((await claude.card('decide', { proposal: id, approve: true, shown })).failed);
  assert.equal(anasIn(w, channel).length, 1);
  // The use is recorded as sending, with the message, and nothing Slack or Homing holds of the sign-in went anywhere.
  const uses = await admin<{ operation: string; item: string | null }[]>`select operation, item from connection_uses where connection_id = ${w.connection} and operation = 'send'`;
  assert.deepEqual([...uses], [{ operation: 'send', item: `${channel}/${review}/${mine[0].ts}` }]);
  for (const secret of slack.issued) for (const text of [answer.text, read, ...logged]) assert.ok(!text.includes(secret));
  await claude.close();
});

describe('once', () => {
  test('an answer lost after the message was stored ends as sent, and one lost before as “can’t tell”, each with one post', async () => {
    const w = await world();
    for (const how of ['dropped', '503', 'fatal_error'] as const) {
      const id = await proposed(w, { to: w.ref(`${w.channel}/${w.review}`), text: `After, ${how}.` });
      const before = posts();
      slack.loseNextAnswer({ how, stored: true });
      const sent = await sendOnCard(w, id);
      assert.equal(sent.proposal!.send.outcome, 'sent', how);
      assert.equal(posts(), before + 1, how);
      const found = anasIn(w, w.channel).filter((raw) => raw.text === `After, ${how}.`);
      assert.equal(found.length, 1, how);
      assert.equal((await stateOf(id)).result, w.ref(`${w.channel}/${w.review}/${found[0].ts}`), how);
      await new Promise((resolve) => setTimeout(resolve, 1_000));
    }
    for (const how of ['dropped', '503', 'fatal_error'] as const) {
      const id = await proposed(w, { to: 'acme-launch', text: `Before, ${how}.` });
      const before = posts();
      slack.loseNextAnswer({ how, stored: false });
      const sent = await sendOnCard(w, id);
      assert.equal(sent.proposal!.send.outcome, 'unknown', how);
      assert.equal(posts(), before + 1, how);
      assert.deepEqual(anasIn(w, w.channel).filter((raw) => raw.text === `Before, ${how}.`), [], how);
      assert.deepEqual(await stateOf(id), { state: 'approved', outcome: 'unknown', result: null }, how);
      const read = (await w.claude.call('read', { ref: `proposal:${id}` })).text;
      assert.ok(read.includes(`but Homing couldn't tell whether it was sent, and won't try again. Ask the user to look in the channel "acme-launch" in Slack.`), read);
      await new Promise((resolve) => setTimeout(resolve, 1_000));
    }
    await w.claude.close();
  });

  test('an error Homing doesn’t know is looked for, never called refused, and a token refused at the post posts once after renewing', async () => {
    const w = await world();
    // An error Slack doesn't document for a post is no answer: Homing looks, finds nothing, and can't tell.
    const unknown = await proposed(w, { to: w.ref(`${w.channel}/${w.review}`), text: 'Something new.' });
    slack.refuse(w.workspace, 'chat.postMessage', 'something_slack_added', { once: true });
    const lookedFor = slack.asked['conversations.replies'] ?? 0;
    assert.equal((await sendOnCard(w, unknown)).proposal!.send.outcome, 'unknown');
    assert.ok((slack.asked['conversations.replies'] ?? 0) > lookedFor);
    // A token Slack refuses is renewed, and the post goes once.
    const renewed = await proposed(w, { to: w.ref(`${w.channel}/${w.review}`), text: 'After renewing.' });
    slack.refuse(w.workspace, 'chat.postMessage', 'token_revoked', { once: true });
    const checks = slack.asked['auth.test'] ?? 0;
    assert.equal((await sendOnCard(w, renewed)).proposal!.send.outcome, 'sent');
    assert.ok((slack.asked['auth.test'] ?? 0) > checks);
    assert.equal(anasIn(w, w.channel).filter((raw) => raw.text === 'After renewing.').length, 1);
    await w.claude.close();
  });

  test('a send left unfinished is settled after a restart by looking from the newest message there when it was proposed, which the proposal keeps, never by posting', async () => {
    const w = await world();
    const before = posts();
    // Homing stopped after marking it sending, and the message is there, posted just after she approved it: as found, it went.
    const id = await proposed(w, { to: w.ref(`${w.channel}/${w.review}`), text: 'Left unfinished.' });
    const ts = slack.post(w.channel, { user: w.people.ana, text: 'Left unfinished.', thread: w.review, more: { bot_id: 'B0HOMING01', app_id: 'A0HOMING' } });
    await settledAfterRestart(w, id, ts, -30);
    assert.deepEqual(await stateOf(id), { state: 'approved', outcome: 'sent', result: w.ref(`${w.channel}/${w.review}/${ts}`) });
    // It looks from what the proposal kept, not from when she approved it: a message there an hour before she approved, and after
    // it was proposed, is found, as Send looked first that she wrote nothing there herself meanwhile.
    const kept = await proposed(w, { to: w.ref(`${w.channel}/${w.review}`), text: 'Kept from proposing.' });
    const early = slack.post(w.channel, { user: w.people.ana, text: 'Kept from proposing.', thread: w.review, more: { bot_id: 'B0HOMING01', app_id: 'A0HOMING' } });
    await settledAfterRestart(w, kept, early, 3_600);
    assert.deepEqual(await stateOf(kept), { state: 'approved', outcome: 'sent', result: w.ref(`${w.channel}/${w.review}/${early}`) });
    // Ana's own same text from before it was proposed isn't it, so Homing can't tell.
    const old = slack.post(w.channel, { user: w.people.ana, text: 'Said before.', thread: w.review });
    const said = await proposed(w, { to: w.ref(`${w.channel}/${w.review}`), text: 'Said before.' });
    await settledAfterRestart(w, said, old, 60);
    assert.deepEqual(await stateOf(said), cantTell);
    // Ana wrote "On it." in the thread herself after it was proposed: pressing Send ends it, and nothing is posted.
    const onIt = await proposed(w, { to: w.ref(`${w.channel}/${w.review}`), text: 'On it.' });
    slack.post(w.channel, { user: w.people.ana, text: 'On it.', thread: w.review });
    assert.deepEqual(await refusedOnCard(w, onIt), { failed: true, text: 'You wrote there yourself, so Homing won’t send it.' });
    assert.equal((await stateOf(onIt)).state, 'taken over');
    assert.equal(posts(), before);
    await w.claude.close();
  });

  test('the look finds only Ana’s own message, where it goes, newer than where it stood as she approved it, and only with a reference', async () => {
    const w = await world();
    const before = posts();
    // Ana wrote the same text in the thread before: an answer lost before Slack stored the post can't tell, and isn't hers.
    slack.post(w.channel, { user: w.people.ana, text: 'Same again.', thread: w.review });
    const again = await proposed(w, { to: w.ref(`${w.channel}/${w.review}`), text: 'Same again.' });
    slack.loseNextAnswer({ how: '503', stored: false });
    assert.equal((await sendOnCard(w, again)).proposal!.send.outcome, 'unknown');
    assert.deepEqual(await stateOf(again), cantTell);
    // Cara wrote the same text in the thread after Ana approved it: that's Cara's.
    const caras = await proposed(w, { to: w.ref(`${w.channel}/${w.review}`), text: 'Same as Cara.' });
    await settledAfterRestart(w, caras, slack.post(w.channel, { user: w.people.cara, text: 'Same as Cara.', thread: w.review }), -30);
    assert.deepEqual(await stateOf(caras), cantTell);
    // For the channel, outside any thread: Ana's same text in another thread, also sent to the channel, isn't it.
    const other = slack.post(w.channel, { user: w.people.ben, text: 'Another topic.' });
    const top = await proposed(w, { to: 'acme-launch', text: 'Not in a thread.' });
    await settledAfterRestart(w, top, slack.post(w.channel, { user: w.people.ana, text: 'Not in a thread.', thread: other, broadcast: true }), -30);
    assert.deepEqual(await stateOf(top), cantTell);
    // For Cara's thread: Ana's same text at the channel's top level, or in another thread, isn't it.
    const threaded = await proposed(w, { to: w.ref(`${w.channel}/${w.review}`), text: 'Only in Cara’s thread.' });
    const outside = slack.post(w.channel, { user: w.people.ana, text: 'Only in Cara’s thread.' });
    slack.post(w.channel, { user: w.people.ana, text: 'Only in Cara’s thread.', thread: other });
    await settledAfterRestart(w, threaded, outside, -30);
    assert.deepEqual(await stateOf(threaded), cantTell);
    // Slack saying ok without the ts of what it posted is no answer: Homing looks, and finds it, by its reference.
    const noTs = await proposed(w, { to: w.ref(`${w.channel}/${w.review}`), text: 'Without a ts.' });
    const looked = slack.asked['conversations.replies'] ?? 0;
    slack.loseNextAnswer({ how: 'without ts', stored: true });
    assert.equal((await sendOnCard(w, noTs)).proposal!.send.outcome, 'sent');
    const [found] = anasIn(w, w.channel).filter((raw) => raw.text === 'Without a ts.');
    assert.deepEqual(await stateOf(noTs), { state: 'approved', outcome: 'sent', result: w.ref(`${w.channel}/${w.review}/${found.ts}`) });
    // Opening the card looks, Send looks and checks, and after no answer, looks for it once.
    assert.equal(slack.asked['conversations.replies'], looked + 4);
    assert.equal(posts(), before + 2);
    await w.claude.close();
  });

  test('Slack not answering at the token check or the look before the post leaves the message waiting, posts nothing, and Send later sends it once', async () => {
    const w = await world();
    const id = await proposed(w, { to: w.ref(`${w.channel}/${w.review}`), text: 'Once Slack is back.' });
    const before = posts();
    const said = 'Slack didn’t answer, so nothing was sent. Try again in a moment.';
    // The token is due for its daily check, and Slack is down.
    await admin`update credentials set access_expires_at = now() - interval '1 minute' where connection_id = ${w.connection}`;
    const checks = slack.asked['auth.test'] ?? 0;
    slack.outage(w.workspace);
    assert.deepEqual(await refusedOnCard(w, id), { failed: true, text: said });
    // Opening the card asked for the token to look, and so did Send.
    assert.equal(slack.asked['auth.test'], checks + 2);
    // The token works, and Slack is down for the read before the post.
    await admin`update credentials set access_expires_at = now() + interval '1 day' where connection_id = ${w.connection}`;
    const reads = slack.asked['conversations.replies'] ?? 0;
    assert.deepEqual(await refusedOnCard(w, id), { failed: true, text: said });
    // Opening the card looked, and so did Send, which went no further.
    assert.equal(slack.asked['conversations.replies'], reads + 2);
    slack.outage(w.workspace, 0);
    assert.deepEqual(await stateOf(id), { state: 'open', outcome: null, result: null });
    assert.equal(posts(), before);
    // Once Slack is back, Send sends it once.
    assert.equal((await sendOnCard(w, id)).proposal!.send.outcome, 'sent');
    assert.equal(posts(), before + 1);
    assert.deepEqual(anasIn(w, w.channel).map((raw) => raw.text), ['Once Slack is back.']);
    await w.claude.close();
  });
});

test('text with &, a typed mention, @channel, a bare link and an emoji arrives as plain text and mentions nobody', async () => {
  const w = await world();
  const text = `Q&A <@${w.people.cara.id}> and <!channel> at 3 > 2: see https://acme.test/plan?a=1&b=2 🎉\n\n  *Thanks*`;
  const id = await proposed(w, { to: 'acme-launch', text });
  assert.equal((await sendOnCard(w, id)).proposal!.send.outcome, 'sent');
  const [posted] = slack.posted.slice(-1);
  assert.deepEqual(posted.notified, []);
  assert.equal(posted.text, `Q&amp;A &lt;@${w.people.cara.id}&gt; and &lt;!channel&gt; at 3 &gt; 2: see <https://acme.test/plan?a=1&amp;b=2> :tada:\n\n  *Thanks*`);
  // What Slack stored is what was sent, so nothing is logged.
  assert.deepEqual(logged.filter((line) => line.includes('differs')), []);
  // It reads back as the text Ana approved, the emoji as Slack names it.
  const read = (await w.claude.call('read', { ref: (await stateOf(id)).result! })).text;
  assert.ok(read.includes(`Q&A <@${w.people.cara.id}> and <!channel> at 3 > 2: see https://acme.test/plan?a=1&b=2 :tada:`), read);
  await w.claude.close();
});

test('over 4,000 characters as sent, a hidden character, and only spaces are refused, Slack is asked nothing and nothing waits, and 4,000 goes as one message', async () => {
  const w = await world();
  const asked = { ...slack.asked };
  const refused = {
    ['x'.repeat(4_001)]: 'That text is longer than one message: at most 4,000 characters as the chat counts them, where &, < and > count as several. Make it shorter, or write it as two messages. Nothing waits.',
    ['&'.repeat(801)]: 'That text is longer than one message: at most 4,000 characters as the chat counts them, where &, < and > count as several. Make it shorter, or write it as two messages. Nothing waits.',
    'Thanks\u202e Cara': 'That text has characters that hide or turn text around, which would send something other than what the user sees. Write it again without them. Nothing waits.',
    '  \n\t ': 'That text is empty, or only spaces, so there is nothing to send. Nothing waits.',
  } as Record<string, string>;
  for (const [text, said] of Object.entries(refused)) {
    assert.deepEqual(await w.claude.send({ to: w.ref(`${w.channel}/${w.review}`), text }), { failed: true, text: said });
    assert.deepEqual(await w.claude.send({ to: 'acme-launch', text }), { failed: true, text: said });
  }
  assert.deepEqual(slack.asked, asked);
  assert.deepEqual((await w.ana.browser.json('/api/waiting')).body.waiting, []);
  // 4,000 is one message.
  const id = await proposed(w, { to: 'acme-launch', text: 'y'.repeat(4_000) });
  assert.equal((await sendOnCard(w, id)).proposal!.send.outcome, 'sent');
  assert.equal(anasIn(w, w.channel).length, 1);
  await w.claude.close();
});

test('an archived channel, one Ana left, a locked thread, a workspace that forbids posting and a missing permission each say so, and nothing is posted', async () => {
  const w = await world();
  const general = slack.channel(w.workspace, 'general', [w.people.ana, w.people.cara]);
  const random = slack.channel(w.workspace, 'random', [w.people.ana, w.people.cara]);
  slack.channel(w.workspace, 'notes', [w.people.ana, w.people.cara]);
  const cases: [string, Record<string, unknown>, () => void, string][] = [
    ['archived', { to: 'general', text: 'Archived.' }, () => slack.archive(general), 'The channel is archived.'],
    ['left', { to: 'random', text: 'Left.' }, () => slack.leave(random, w.people.ana), 'You’re not in that channel any more.'],
    ['locked', { to: w.ref(`${w.channel}/${w.review}`), text: 'Locked.' }, () => slack.restrict(w.channel, 'restricted_action_thread_locked', w.review), 'The thread is locked.'],
    ['forbidden', { to: 'acme-launch', text: 'Forbidden.' }, () => slack.restrict(w.channel, 'restricted_action'), 'A setting of the workspace doesn’t let you post there.'],
    ['missing scope', { to: 'notes', text: 'Missing.' }, () => slack.refuse(w.workspace, 'chat.postMessage', 'missing_scope', { once: true }), 'Slack hasn’t allowed Homing to send as you: let Homing act for you in Connections, in Homing.'],
  ];
  // Each proposed while it could go, each for a place of its own, since a new one replaces one that waits for the same place, and then Slack's side changed.
  const ids = [];
  for (const [, input] of cases) ids.push(await proposed(w, input));
  for (const [n, [what, , change, said]] of cases.entries()) {
    slack.restrict(w.channel);
    change();
    const before = slack.posted.length;
    const sent = await sendOnCard(w, ids[n]);
    assert.equal(sent.proposal!.send.outcome, 'refused', what);
    assert.equal(sent.proposal!.send.problem.charAt(0).toUpperCase() + sent.proposal!.send.problem.slice(1) + '.', said, what);
    assert.equal(slack.posted.length, before, what);
    const read = (await w.claude.call('read', { ref: `proposal:${ids[n]}` })).text;
    assert.ok(read.includes("Nothing was posted. Tell the user; don't write it again unless they ask."), read);
  }
  await w.claude.close();
});

test('Slack asking Homing to wait is a refusal: one post a second in a channel', async () => {
  const w = await world();
  // The second is proposed once the first went, since what Ana sends there ends what waits for the channel.
  const first = await proposed(w, { to: 'acme-launch', text: 'One.' });
  assert.equal((await sendOnCard(w, first)).proposal!.send.outcome, 'sent');
  const second = await proposed(w, { to: 'acme-launch', text: 'Two.' });
  const sent = await sendOnCard(w, second);
  assert.deepEqual([sent.proposal!.send.outcome, sent.proposal!.send.problem], ['refused', 'Slack asked Homing to wait before posting more, so it wasn’t posted']);
  assert.deepEqual(anasIn(w, w.channel).map((raw) => raw.text), ['One.']);
  await w.claude.close();
});

test('what waits leaves most of Slack’s limit to reading and sending: after three context calls in a minute for 34 direct messages, Ana and Cara still read, and Ana’s message still goes', async () => {
  const w = await world();
  const { cara, acme, workspace, people, channel, review, address, claude } = w;
  // Ana has 34 direct messages, two of them with something unread; Cara connected her own Slack in Acme, in the same workspace.
  const directs = Array.from({ length: 34 }, (_, at) => {
    const someone = slack.person(workspace, `Colleague ${at + 1}`);
    const direct = slack.direct(people.ana, someone);
    const ts = slack.post(direct, { user: someone, text: `Hello ${at + 1}` });
    if (at >= 2) slack.markRead(direct, people.ana);
    return { direct, ts };
  });
  const carasChat = await connect(cara, acme, people.cara, { act: false });
  const asked = slack.asked['conversations.info'] ?? 0;
  const lines: string[] = [];
  for (let round = 0; round < 3; round++) {
    const text = (await claude.call('context', { request: 'What is waiting for me?', space: `space:${acme}` })).text;
    lines.push(text.split('\n').find((line) => line.startsWith(`- Chat ${address} in Acme`)) ?? text);
  }
  // The first asked Slack about 15 of them; the others, in the same minute, asked nothing more of conversations.info and say so.
  assert.match(lines[0], / 2 direct messages with something unread: .+ from "Colleague \d", 1 unread; .+ from "Colleague \d", 1 unread\. Homing asked Slack about 15 of the user's 34 direct messages, so there may be more\. /);
  for (const line of lines.slice(1)) assert.ok(line.startsWith(`- Chat ${address} in Acme: Homing didn't get through the direct messages with something unread this time.`), line);
  assert.equal((slack.asked['conversations.info'] ?? 0) - asked, 15);
  // In the same minute, Ana and Cara each read Cara's message in acme-launch, with their own tokens, which Slack counts with Ana's.
  const hers = await claude.call('read', { ref: w.ref(`${channel}/${review}`) });
  assert.ok(!hers.failed && hers.text.includes('Review moved to 19 December.'), hers.text);
  const carasClaude = await assistantOf(cara);
  const theirs = await carasClaude.call('read', { ref: `slack:${carasChat.place}:${channel}/${review}` });
  assert.ok(!theirs.failed && theirs.text.includes('Review moved to 19 December.'), theirs.text);
  // A direct message what waits asked about, already read and so not shown, opens without Slack being asked about the conversation again.
  const requested = slack.requests.length;
  const sixth = await claude.call('read', { ref: w.ref(`${directs[5].direct}/${directs[5].ts}`) });
  assert.ok(!sixth.failed && sixth.text.includes('Hello 6'), sixth.text);
  assert.deepEqual(slack.requests.slice(requested).filter((one) => one.method === 'conversations.info'), []);
  // And Ana's reply to Cara still goes, once.
  const id = await proposed(w, { to: w.ref(`${channel}/${review}`), text: 'See you on the 19th.' });
  assert.equal((await sendOnCard(w, id)).proposal!.send.outcome, 'sent');
  assert.deepEqual(anasIn(w, channel).map((raw) => raw.text), ['See you on the 19th.']);
  await carasClaude.close();
  await claude.close();
});

test('a name that differs by a hidden character, two that look the same, and a channel Ana isn’t in, aren’t found, and nothing waits', async () => {
  const w = await world();
  slack.channel(w.workspace, 'acme\u200b-ops', [w.people.ana]);
  slack.channel(w.workspace, 'design', [w.people.ana]);
  slack.channel(w.workspace, 'de\u200bsign', [w.people.ana]);
  slack.channel(w.workspace, 'board', [w.people.cara]);
  const asked = { ...slack.asked };
  const notIn = (name: string) =>
    `The user isn't in a channel called "${name}" in ${w.address}, and nobody Homing can write to there shows that name. Give a channel's name exactly as Slack shows it, without characters that hide text, a person's name as Slack shows it or their full name, or answer a message by its reference. Nothing waits.`;
  assert.deepEqual(await w.claude.send({ to: 'acme-ops', text: 'Hi.' }), { failed: true, text: notIn('acme-ops') });
  assert.deepEqual(await w.claude.send({ to: 'acme\u200b-launch', text: 'Hi.' }), { failed: true, text: notIn('acme-launch') });
  assert.deepEqual(await w.claude.send({ to: 'board', text: 'Hi.' }), { failed: true, text: notIn('board') });
  // With its #, only a channel.
  assert.deepEqual(await w.claude.send({ to: '#board', text: 'Hi.' }), {
    failed: true,
    text: `The user isn't in a channel called "board" in ${w.address}. Give its name exactly as Slack shows it, without characters that hide text, or answer a message by its reference. Nothing waits.`,
  });
  assert.deepEqual(await w.claude.send({ to: 'design', text: 'Hi.' }), {
    failed: true,
    text: `More than one channel the user is in in ${w.address} shows the name "design", so Homing can't tell which one is meant. Answer a message there by its reference instead. Nothing waits.`,
  });
  // A channel by name, with or without its #, is found.
  assert.ok(proposalIn((await w.claude.send({ to: '#acme-launch', text: 'Hi.' })).text));
  // Only the list of her channels was asked, and the one found, with the newest message there, by its ts.
  assert.equal(slack.asked['conversations.history'] ?? 0, (asked['conversations.history'] ?? 0) + 1);
  assert.equal((await w.ana.browser.json('/api/waiting')).body.waiting.length, 1);
  await w.claude.close();
});

test('a reference lands in its thread in a channel, under the first message for a reply’s, and in the conversation in a direct message unless it’s in a thread there', async () => {
  const w = await world();
  const direct = slack.direct(w.people.ana, w.people.cara);
  const hello = slack.post(direct, { user: w.people.cara, text: 'Hello Ana' });
  const threaded = slack.post(direct, { user: w.people.cara, text: 'A thread here' });
  const inThread = slack.post(direct, { user: w.people.cara, text: 'In it', thread: threaded });
  const cases = [
    { to: `${w.channel}/${w.review}/${w.reply}`, conversation: w.channel, thread: w.review, goes: 'its thread' },
    { to: `${direct}/${hello}`, conversation: direct, thread: undefined, goes: 'conversation' },
    { to: `${direct}/${threaded}/${inThread}`, conversation: direct, thread: threaded, goes: 'its thread' },
  ];
  for (const [n, one] of cases.entries()) {
    const id = await proposed(w, { to: w.ref(one.to), text: `Landing ${n}.` });
    const card = (await w.claude.card('approval', { proposal: id })).proposal!;
    assert.equal(card.send.goes, one.goes, one.to);
    if (one.conversation === direct) assert.deepEqual([card.send.where, card.send.people], [{ sort: 'direct message', people: [{ name: 'Cara Lund', address: null }] }, 2]);
    assert.equal((await sendOnCard(w, id)).proposal!.send.outcome, 'sent', one.to);
    const [landed] = anasIn(w, one.conversation).filter((raw) => raw.text === `Landing ${n}.`);
    assert.equal(landed.thread_ts, one.thread, one.to);
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }
  await w.claude.close();
});

test('without the permission to post, Slack is asked nothing, and the answer and context say where to allow it', async () => {
  const w = await world({ act: false });
  const asked = { ...slack.asked };
  const link = new URL(`/connections/${w.connection}`, homing.url).toString();
  for (const to of [w.ref(`${w.channel}/${w.review}`), 'acme-launch']) {
    assert.deepEqual(await w.claude.send({ to, text: 'Hi.' }), {
      failed: true,
      text: `Slack hasn't allowed Homing to act in the user's chat ${w.address}, so nothing changed. The user allows it in Homing, at ${link}, with Let Homing act for you.`,
    });
  }
  assert.deepEqual(slack.asked, asked);
  const context = (await w.claude.call('context', { request: 'Answer Cara', space: `space:${w.acme}` })).text;
  assert.ok(context.includes(`Homing can't act for the user with ${w.address} yet: they allow that in Homing, at ${link}, with Let Homing act for you.`), context);
  assert.doesNotMatch(context, /message\.send/);
  // Connections says what letting Homing act allows.
  const [connection] = (await w.ana.browser.json('/api/connections')).body.connections;
  assert.deepEqual([connection.acting, connection.actingSaid, connection.can], [false, 'Homing may then send messages as you, only after you approve each one.', ['read messages', 'search messages']]);
  await w.claude.close();
});

test('a conversation on Ana’s never-read list is never written to: proposing is refused before Slack is asked, and one that waits sends nothing', async () => {
  const w = await world();
  const waiting = await proposed(w, { to: 'acme-launch', text: 'Before the list.' });
  assert.ok(!(await w.claude.call('act', { action: 'chat.never_read', input: { channel: 'acme-launch' } })).failed);
  const asked = { ...slack.asked };
  const never = `That conversation is on the never-read list of the user's chat ${w.address}, so Homing sends nothing there. Nothing waits.`;
  assert.deepEqual(await w.claude.send({ to: w.ref(`${w.channel}/${w.review}`), text: 'Hi.' }), { failed: true, text: never });
  assert.deepEqual(slack.asked, asked);
  assert.deepEqual(await w.claude.send({ to: 'acme-launch', text: 'Hi.' }), { failed: true, text: never });
  assert.equal(slack.asked['conversations.history'] ?? 0, asked['conversations.history'] ?? 0);
  // The one that waited sends nothing, and Slack isn't asked for the conversation's messages either: it waits only to be declined.
  const said = 'When you pressed Send, the conversation was on your never-read list, so Homing sent nothing there.';
  assert.deepEqual(await refusedOnCard(w, waiting), { failed: true, text: said });
  assert.deepEqual(await stateOf(waiting), { state: 'open', outcome: null, result: said });
  assert.equal(slack.asked['chat.postMessage'] ?? 0, asked['chat.postMessage'] ?? 0);
  assert.equal(slack.asked['conversations.history'] ?? 0, asked['conversations.history'] ?? 0);
  await w.claude.close();
});

test('a post Homing refuses for a conversation on the never-read list is a refusal, since Slack was asked nothing, never one to look for', () => {
  const sends = slackConnector(slack.url).kinds.chat.sends!;
  assert.equal(sends.refusal(new SlackWithheld('chat.postMessage')), 'the conversation is on your never-read list, so Homing sends nothing there');
});

/**
 * Ana presses Send once Slack's side changed so it can't go: it waits only to be declined, saying why
 * as it was then, and Send again asks Slack nothing, nor does the card, the page or `read` look again.
 */
async function waitsOnlyToBeDeclined(w: World, id: string, said: string) {
  const asked = posts();
  assert.deepEqual(await refusedOnCard(w, id), { failed: true, text: said });
  assert.deepEqual(await stateOf(id), { state: 'open', outcome: null, result: said });
  const before = { ...slack.asked };
  assert.deepEqual(await refusedOnCard(w, id), { failed: true, text: said });
  const page = (await w.ana.browser.json(`/api/proposals/${id}`)).body.proposal;
  assert.deepEqual([page.state, page.send.problem], ['open', said]);
  const read = (await w.claude.call('read', { ref: `proposal:${id}` })).text;
  assert.ok(read.includes(`It can't be sent: ${said} It waits for the user only to decline it, until `), read);
  assert.ok(read.includes('Nothing has been sent. If the user still wants it sent, propose it again.'), read);
  assert.deepEqual(slack.asked, before);
  assert.equal(posts(), asked);
}

test('Ana leaving the private channel before she presses Send: it waits only to be declined, and nothing is posted, even once she joins again', async () => {
  const w = await world();
  const id = await proposed(w, { to: w.ref(`${w.channel}/${w.review}`), text: 'After leaving.' });
  slack.leave(w.channel, w.people.ana);
  const said = 'When you pressed Send, Slack couldn’t find that conversation for you, so nothing was sent.';
  await waitsOnlyToBeDeclined(w, id, said);
  // The reason is never looked at again, so joining again changes nothing.
  slack.join(w.channel, w.people.ana);
  await waitsOnlyToBeDeclined(w, id, said);
  await w.claude.close();
});

test('without the permission to post at Send, Slack is asked nothing and the message still waits', async () => {
  const w = await world();
  const id = await proposed(w, { to: w.ref(`${w.channel}/${w.review}`), text: 'Not allowed any more.' });
  await admin`update connections set scopes = array_remove(scopes, 'chat:write') where id = ${w.connection}`;
  const asked = { ...slack.asked };
  assert.deepEqual(await refusedOnCard(w, id), {
    failed: true,
    text: `Slack hasn’t allowed Homing to send from ${w.address}. Let Homing act for you in Connections, in Homing, then send it. Nothing was sent.`,
  });
  assert.deepEqual(slack.asked, asked);
  assert.deepEqual(await stateOf(id), { state: 'open', outcome: null, result: null });
  await w.claude.close();
});

test('the card says how many are in a channel after Ana opened her never-read chooser, whose list of channels doesn’t say', async () => {
  const w = await world();
  const chooser = await w.ana.browser.json(`/api/places/${w.place}/never-read`);
  assert.ok(JSON.stringify(chooser.body).includes('acme-launch'), JSON.stringify(chooser.body));
  const id = await proposed(w, { to: 'acme-launch', text: 'Counted.' });
  assert.equal((await w.claude.card('approval', { proposal: id })).proposal!.send.people, 40);
  await w.claude.close();
});

test('a channel by its name, among more channels than Homing looks through, is refused, since another past those may show the same', async () => {
  const w = await world();
  for (let n = 0; n < 10_000; n++) slack.channel(w.workspace, `team-${n}`, [w.people.ana]);
  assert.deepEqual(await w.claude.send({ to: 'acme-launch', text: 'Hi.' }), {
    failed: true,
    text: `Homing couldn't look through all the channels the user is in in ${w.address}, as there are more than it lists at once, so it can't tell that only one shows the name "acme-launch". Answer a message there by its reference, as \`read\` gives it, instead. Nothing waits.`,
  });
  assert.deepEqual((await w.ana.browser.json('/api/waiting')).body.waiting, []);
  await w.claude.close();
});

describe('asked in the conversation', () => {
  /** What Claude Code says of itself: it takes questions as forms. */
  const takesQuestions: ClientOptions = { capabilities: { elicitation: { form: {} } }, versionNegotiation: { mode: 'auto' } };

  for (const [choice, decision] of [['Send', 'approve'], ['Don’t send', 'reject']] as const) {
    test(`a message is asked with the card’s details, and ${choice} ${decision === 'approve' ? 'sends it once' : 'sends nothing'}`, async () => {
      const w = await world();
      const code = await assistantOf(w.ana, takesQuestions, 'claude-code');
      const asked: { message: string; choices: { const: string; title: string }[] }[] = [];
      code.client.setRequestHandler('elicitation/create', async (request) => {
        const params = request.params as unknown as { message: string; requestedSchema: { properties: { decision: { oneOf: { const: string; title: string }[] } } } };
        asked.push({ message: params.message, choices: params.requestedSchema.properties.decision.oneOf });
        return { action: 'accept', content: { decision } };
      });
      const before = posts();
      const answer = await code.send({ to: w.ref(`${w.channel}/${w.review}`), text: 'Thanks Cara,\nthe 19th works.' });
      const when = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'UTC' }).format(new Date(Number(w.review.split('.')[0]) * 1000));
      assert.deepEqual(asked, [{
        message: [
          `Send this message as you in ${w.address}?`,
          'Claude wrote it for you as a reply.',
          'To: “acme-launch”, a private channel. About 40 people are in it, some from another organization.',
          `In answer to: Cara Lund, ${when}, edited: “Review moved to 19 December. Can everyone make it?”. It goes in the thread under it.`,
          'Its text:\n> Thanks Cara,\n> the 19th works.',
          'It isn’t in Slack until you send it.',
          'Only you can send it, and Claude can’t do it for you. It goes once, exactly as shown.',
        ].join('\n\n'),
        choices: [{ const: 'approve', title: 'Send' }, { const: 'reject', title: 'Don’t send' }],
      }]);
      const id = proposalIn(answer.text)!;
      if (decision === 'approve') {
        assert.equal(posts(), before + 1);
        assert.deepEqual(anasIn(w, w.channel).map((raw) => raw.text), ['Thanks Cara,\nthe 19th works.']);
        assert.equal((await stateOf(id)).outcome, 'sent');
      } else {
        assert.equal(posts(), before);
        assert.deepEqual(anasIn(w, w.channel), []);
        assert.equal((await stateOf(id)).state, 'rejected');
      }
      await code.close();
      await w.claude.close();
    });
  }
});

// Issue #192, piece two, PR 3: a message waits a day, and ends sooner, by itself, when Ana writes there
// herself or the message it answers is changed or deleted. What others wrote there since is said, and
// ends nothing.
describe('waiting a day, and ending once Ana answered', () => {
  /** What Homing tells the user, and her assistant, once she wrote there herself. */
  const wrote = 'You wrote there yourself, so Homing won’t send it.';
  const wroteTold = "that the user wrote there themselves since it was proposed, so it ended, and Homing sent nothing. Don't write it again unless the user asks.";
  /** And once the message it answers changed or went. */
  const changed = 'The message it answers was changed or deleted, so Homing won’t send it.';
  const changedTold = "that the message it answers was changed or deleted since it was proposed, so it ended, and Homing sent nothing. Don't write it again unless the user asks.";

  /** The proposal's state, and what became of it once taken over. */
  const endedAs = async (id: string) => (await admin<{ state: string; draft: string | null; outcome: string | null }[]>`select state, draft, outcome from proposals where id = ${id}`)[0];

  test('Ana answers Cara in Slack herself, and her card, Home, context and read each end the reply that waits, saying she wrote there, and Send does nothing', async () => {
    const w = await world();
    const before = posts();
    const ended: string[] = [];
    for (const where of ['card', 'Home', 'context', 'read'] as const) {
      const id = await proposed(w, { to: w.ref(`${w.channel}/${w.review}`), text: `Thanks Cara, from ${where}.` });
      slack.post(w.channel, { user: w.people.ana, text: 'Works for me, see you on the 19th.', thread: w.review });
      if (where === 'card') {
        const card = (await w.claude.card('approval', { proposal: id })).proposal!;
        assert.deepEqual([card.state, card.send.draft, card.send.since], ['taken over', 'sent', undefined]);
      } else if (where === 'Home') {
        assert.deepEqual((await w.ana.browser.json('/api/waiting')).body.waiting, []);
      } else if (where === 'context') {
        const context = (await w.claude.call('context', { request: 'Answer Cara', space: `space:${w.acme}` })).text;
        assert.ok(context.includes(`(proposal:${id}): Homing found on `) && context.includes(wroteTold), context);
        assert.ok(!context.includes(`from ${where}."`), context);
      } else {
        const read = (await w.claude.call('read', { ref: `proposal:${id}` })).text;
        assert.match(read, new RegExp(`Homing found on [^.]+ ${wroteTold.replace(/[.']/g, (c) => `\\${c}`)}`));
      }
      assert.deepEqual(await endedAs(id), { state: 'taken over', draft: 'sent', outcome: null }, where);
      ended.push(id);
    }
    // With the card open from before she wrote, Send looks first, ends it and posts nothing.
    const open = await proposed(w, { to: w.ref(`${w.channel}/${w.review}`), text: 'Thanks Cara, from Send.' });
    const { shown } = (await w.claude.card('approval', { proposal: open })).proposal!.send;
    slack.post(w.channel, { user: w.people.ana, text: 'On it myself.', thread: w.review });
    assert.deepEqual(await w.claude.card('decide', { proposal: open, approve: true, shown }).then(({ failed, text }) => ({ failed, text })), { failed: true, text: wrote });
    assert.deepEqual(await endedAs(open), { state: 'taken over', draft: 'sent', outcome: null });
    // Send does nothing, and the page says why, without buttons to press.
    for (const id of ended) {
      assert.deepEqual(await refusedOnCard(w, id), { failed: true, text: wrote });
      const page = (await w.ana.browser.json(`/api/proposals/${id}`)).body.proposal;
      assert.deepEqual([page.state, page.send.draft], ['taken over', 'sent']);
    }
    assert.equal(posts(), before);
    await w.claude.close();
  });

  test('Cara changing or deleting the message it answers ends it, and Ben writing in the thread doesn’t: the card, read and context say how many wrote since, and Send still sends', async () => {
    const w = await world();
    const before = posts();
    // Ben writes in the thread: it waits, and says so.
    const id = await proposed(w, { to: w.ref(`${w.channel}/${w.review}`), text: 'Thanks Cara.' });
    const bens = slack.post(w.channel, { user: w.people.ben, text: 'I’ll book the room.', thread: w.review });
    const card = (await w.claude.card('approval', { proposal: id })).proposal!;
    assert.deepEqual([card.state, card.send.since], ['open', { count: 1, more: false, latest: { by: { name: 'Ben Moe', address: null }, at: new Date(secondsOf(bens) * 1000).toISOString() } }]);
    const since = `1 new message there since, the latest from "Ben Moe" at ${at(bens)}.`;
    const read = (await w.claude.call('read', { ref: `proposal:${id}` })).text;
    assert.ok(read.includes(`Nothing has been posted. ${since}`), read);
    const context = (await w.claude.call('context', { request: 'Answer Cara', space: `space:${w.acme}` })).text;
    assert.ok(context.includes(`Claude wants to send a message in "acme-launch", "Thanks Cara."; ${since.slice(0, -1)}`), context);
    // A second one from Ben counts as two, the latest his.
    await aSecond();
    slack.post(w.channel, { user: w.people.ben, text: 'Done.', thread: w.review });
    assert.equal((await w.claude.card('approval', { proposal: id })).proposal!.send.since.count, 2);
    // It still sends, once.
    assert.equal((await sendOnCard(w, id)).proposal!.send.outcome, 'sent');
    assert.equal(posts(), before + 1);

    // Cara changes what her message says: a reply to it that waits ends.
    const edited = await proposed(w, { to: w.ref(`${w.channel}/${w.review}`), text: 'Before Cara changed it.' });
    slack.edit(w.channel, w.review, 'Review moved to 20 December.');
    assert.deepEqual(await refusedOnCard(w, edited), { failed: true, text: changed });
    assert.deepEqual(await endedAs(edited), { state: 'taken over', draft: 'kept', outcome: null });
    const told = (await w.claude.call('read', { ref: `proposal:${edited}` })).text;
    assert.ok(told.includes(changedTold), told);
    // A reply Cara deletes, and a message without replies Cara deletes, each end what answers them.
    const caras = slack.post(w.channel, { user: w.people.cara, text: 'Can someone take notes?', thread: w.review });
    const toReply = await proposed(w, { to: w.ref(`${w.channel}/${w.review}/${caras}`), text: 'I will.' });
    const lone = slack.post(w.channel, { user: w.people.cara, text: 'A lone question?' });
    const toLone = await proposed(w, { to: w.ref(`${w.channel}/${lone}`), text: 'An answer to it.' });
    slack.remove(w.channel, caras);
    slack.remove(w.channel, lone);
    for (const gone of [toReply, toLone]) {
      const page = (await w.ana.browser.json(`/api/proposals/${gone}`)).body.proposal;
      assert.deepEqual([page.state, page.send.draft], ['taken over', 'gone']);
      assert.deepEqual(await refusedOnCard(w, gone), { failed: true, text: changed });
    }
    // Cara's first message, began a thread and since deleted, leaves a placeholder: what answers it ends too.
    const placeholder = await proposed(w, { to: w.ref(`${w.channel}/${w.review}`), text: 'Under a deleted one.' });
    slack.remove(w.channel, w.review);
    assert.deepEqual(await refusedOnCard(w, placeholder), { failed: true, text: changed });
    assert.equal(posts(), before + 1);
    await w.claude.close();
  });

  test('Ana writing in another thread ends nothing; for a channel by its name, only Ana writing outside threads ends it', async () => {
    const w = await world();
    const other = slack.post(w.channel, { user: w.people.ben, text: 'Another topic.' });
    const id = await proposed(w, { to: w.ref(`${w.channel}/${w.review}`), text: 'In Cara’s thread.' });
    slack.post(w.channel, { user: w.people.ana, text: 'In Ben’s thread.', thread: other });
    slack.post(w.channel, { user: w.people.ana, text: 'In the channel itself.' });
    const named = await proposed(w, { to: 'acme-launch', text: 'In the channel.' });
    slack.post(w.channel, { user: w.people.ana, text: 'In Ben’s thread, also sent to the channel.', thread: other, broadcast: true });
    slack.post(w.channel, { user: w.people.ana, text: 'Again in Ben’s thread.', thread: other });
    for (const one of [id, named]) assert.equal((await w.claude.card('approval', { proposal: one })).proposal!.state, 'open');
    assert.equal((await w.ana.browser.json('/api/waiting')).body.waiting.length, 2);
    // Ana writes in the channel outside threads: the one for the channel ends, and the one for Cara's thread sends.
    slack.post(w.channel, { user: w.people.ana, text: 'Hello all.' });
    assert.deepEqual(await refusedOnCard(w, named), { failed: true, text: wrote });
    assert.equal((await sendOnCard(w, id)).proposal!.send.outcome, 'sent');
    await w.claude.close();
  });

  test('one Ana forgets waits a day, then is gone from Home, and context tells Claude it expired; anything else waits 7 days', async () => {
    const w = await world();
    const id = await proposed(w, { to: w.ref(`${w.channel}/${w.review}`), text: 'Forgotten.' });
    const [{ waits }] = await admin<{ waits: string }[]>`select (expires_at - created_at)::text as waits from proposals where id = ${id}`;
    assert.match(waits, /^(1 day|24:00:0\d|23:59:59)/);
    // The card says when, which it's given as the proposal has it.
    const [{ expires }] = await admin<{ expires: Date }[]>`select expires_at as expires from proposals where id = ${id}`;
    assert.equal(new Date((await w.claude.card('approval', { proposal: id })).proposal!.expiresAt).getTime(), expires.getTime());
    // A day later.
    await admin`update proposals set created_at = created_at - interval '1 day', expires_at = expires_at - interval '1 day' where id = ${id}`;
    assert.deepEqual((await w.ana.browser.json('/api/waiting')).body.waiting, []);
    const context = (await w.claude.call('context', { request: 'Answer Cara', space: `space:${w.acme}` })).text;
    assert.match(context, new RegExp(`\\(proposal:${id}\\): Nobody decided it before [^,]+, so it expired and nothing changed\\. Nothing was posted\\.`));
    assert.deepEqual(await refusedOnCard(w, id), { failed: true, text: 'This expired, so nothing was sent.' });
    assert.equal((await w.claude.card('approval', { proposal: id })).proposal!.state, 'expired');

    // Only a send waits less than 7 days, and nothing waits longer; left out, it's 7 days.
    const claude = { person: w.ana.id, agent: 'Claude' };
    const insert = (action: string, expires: string | null) =>
      as(claude, (s) => s.tx<{ waits: string }[]>`
        insert into proposals (space_id, private_to, action, place_id, change, expires_at)
        values (${w.acme}, ${w.ana.id}, ${action}, ${action === 'send' ? w.place : null}, '{"kind":"preference","text":"Short."}', ${expires === null ? null : s.tx`clock_timestamp() + ${expires}::interval`})
        returning (expires_at - created_at)::text as waits
      `);
    assert.match((await insert('send', null))[0].waits, /^7 days/);
    assert.match((await insert('add rule', null))[0].waits, /^7 days/);
    assert.match((await insert('send', '1 hour'))[0].waits, /^01:00:0/);
    await assert.rejects(insert('add rule', '1 day'), { message: 'only a send waits less, and never more than 7 days' });
    await assert.rejects(insert('send', '8 days'), { message: 'only a send waits less, and never more than 7 days' });
    await assert.rejects(insert('send', '-1 minute'), { message: 'only a send waits less, and never more than 7 days' });
    await w.claude.close();
  });

  test('only Homing, for Ana, ends one: never her assistant, Cara, or one that no longer waits', async () => {
    const w = await world();
    const takeOver = (principal: Parameters<typeof as>[0], id: string) => as(principal, (s) => s.tx`update proposals set state = 'taken over', draft = 'sent' where id = ${id}`);
    // Approved and sending, sent, declined, withdrawn and expired: none ends so. Each stops waiting before the next is proposed, which would replace it.
    const sending = await proposed(w, { to: w.ref(`${w.channel}/${w.review}`), text: 'Sending.' });
    await as({ ...w.ana, direct: true }, (s) => s.tx`update proposals set state = 'approved', outcome = 'sending' where id = ${sending}`);
    const sent = await proposed(w, { to: w.ref(`${w.channel}/${w.review}`), text: 'Sent.' });
    assert.equal((await sendOnCard(w, sent)).proposal!.send.outcome, 'sent');
    const declined = await proposed(w, { to: w.ref(`${w.channel}/${w.review}`), text: 'Declined.' });
    await as({ ...w.ana, direct: true }, (s) => s.tx`update proposals set state = 'rejected' where id = ${declined}`);
    const withdrawn = await proposed(w, { to: w.ref(`${w.channel}/${w.review}`), text: 'Withdrawn.' });
    await w.claude.call('act', { action: 'proposal.withdraw', input: { proposal: `proposal:${withdrawn}` } });
    const expired = await proposed(w, { to: w.ref(`${w.channel}/${w.review}`), text: 'Expired.' });
    await admin`update proposals set expires_at = now() - interval '1 minute' where id = ${expired}`;
    for (const id of [sending, sent, declined, withdrawn, expired]) {
      await assert.rejects(takeOver({ person: w.ana.id }, id), { message: 'only a send that waits is taken over, with what became of it' }, id);
    }
    const open = await proposed(w, { to: w.ref(`${w.channel}/${w.review}`), text: 'Waits.' });
    await assert.rejects(takeOver({ person: w.ana.id, agent: 'Claude' }, open), { message: 'only Homing, for the person it\'s for, ends a send they took over' });
    assert.equal((await takeOver({ person: w.cara.id }, open)).count, 0);
    assert.equal((await endedAs(open)).state, 'open');
    // Homing, for her, does: once she wrote there.
    slack.post(w.channel, { user: w.people.ana, text: 'Done myself.', thread: w.review });
    assert.deepEqual(await refusedOnCard(w, open), { failed: true, text: wrote });
    await w.claude.close();
  });

  test('a slow Slack costs the card 3 seconds and ends nothing; with Slack down, Send sends nothing', async () => {
    const w = await world();
    const id = await proposed(w, { to: w.ref(`${w.channel}/${w.review}`), text: 'Slowly.' });
    slack.post(w.channel, { user: w.people.ben, text: 'Meanwhile.', thread: w.review });
    slack.delay = 6_000;
    const started = performance.now();
    const card = (await w.claude.card('approval', { proposal: id })).proposal!;
    const took = performance.now() - started;
    assert.ok(took >= 2_900 && took < 5_500, `${took} ms`);
    assert.deepEqual([card.state, card.send.since], ['open', undefined]);
    // The look goes on, and ends nothing once it's done.
    await new Promise((resolve) => setTimeout(resolve, 3_500));
    slack.delay = 0;
    assert.equal((await endedAs(id)).state, 'open');
    // Slack down: Send sends nothing, and it still waits.
    slack.outage(w.workspace);
    const before = posts();
    assert.deepEqual(await refusedOnCard(w, id), { failed: true, text: 'Slack didn’t answer, so nothing was sent. Try again in a moment.' });
    slack.outage(w.workspace, 0);
    assert.equal(posts(), before);
    assert.deepEqual(await stateOf(id), { state: 'open', outcome: null, result: null });
    await w.claude.close();
  });

  test('Ana writing between the message it answers and the proposal ends nothing, and writing after it does, in a direct message and in answer to a reply', async () => {
    const w = await world();
    const dm = slack.direct(w.people.ana, w.people.cara);
    const asked = slack.post(dm, { user: w.people.cara, text: 'Lunch on Friday?' });
    const caras = slack.post(w.channel, { user: w.people.cara, text: 'Can someone take notes?', thread: w.review });
    const where = [w.ref(`${dm}/${asked}`), w.ref(`${w.channel}/${w.review}/${caras}`)];
    // Ana wrote there after the message it answers, before it was proposed.
    slack.post(dm, { user: w.people.ana, text: 'Let me check.' });
    slack.post(w.channel, { user: w.people.ana, text: 'Let me check.', thread: w.review });
    const ids = [await proposed(w, { to: where[0], text: 'Friday works.' }), await proposed(w, { to: where[1], text: 'I will.' })];
    const stateOnCard = async (id: string) => (await w.claude.card('approval', { proposal: id })).proposal!.state;
    assert.deepEqual([await stateOnCard(ids[0]), await stateOnCard(ids[1])], ['open', 'open']);
    // Ana writes there after it was proposed: each ends.
    slack.post(dm, { user: w.people.ana, text: 'Yes, Friday.' });
    slack.post(w.channel, { user: w.people.ana, text: 'Taking them.', thread: w.review });
    assert.deepEqual([await stateOnCard(ids[0]), await stateOnCard(ids[1])], ['taken over', 'taken over']);
    for (const id of ids) assert.equal((await endedAs(id)).draft, 'sent');
    await w.claude.close();
  });

  test('in a thread longer than a page, Ana answering a reply ends it, and Send reads on to her own message', async () => {
    const w = await world();
    const before = posts();
    // In answer to Cara's reply, with 105 more after it: the look asks again from where it was proposed, and finds Ana's.
    const caras = slack.post(w.channel, { user: w.people.cara, text: 'Can someone take notes?', thread: w.review });
    for (let n = 0; n < 105; n++) slack.post(w.channel, { user: w.people.ben, text: `Chatter ${n}.`, thread: w.review });
    const toReply = await proposed(w, { to: w.ref(`${w.channel}/${w.review}/${caras}`), text: 'I will take notes.' });
    slack.post(w.channel, { user: w.people.ana, text: 'I can take the notes.', thread: w.review });
    assert.deepEqual([(await w.claude.card('approval', { proposal: toReply })).proposal!.state, (await endedAs(toReply)).draft], ['taken over', 'sent']);
    assert.deepEqual(await refusedOnCard(w, toReply), { failed: true, text: wrote });

    // 100 replies by Ben, then Ana's: the card says more than a page came, and Send reads on, finds hers, and ends it.
    const inThread = await proposed(w, { to: w.ref(`${w.channel}/${w.review}`), text: 'Thanks Cara.' });
    for (let n = 0; n < 100; n++) slack.post(w.channel, { user: w.people.ben, text: `Reply ${n}.`, thread: w.review });
    slack.post(w.channel, { user: w.people.ana, text: 'Works for me.', thread: w.review });
    const card = (await w.claude.card('approval', { proposal: inThread })).proposal!;
    assert.deepEqual([card.state, card.send.since.count, card.send.since.more], ['open', 99, true]);
    const context = (await w.claude.call('context', { request: 'Answer Cara', space: `space:${w.acme}` })).text;
    assert.ok(context.includes('"Thanks Cara."; More than 99 new messages there since, the latest from "Ben Moe" at '), context);
    assert.deepEqual(await refusedOnCard(w, inThread), { failed: true, text: wrote });
    assert.deepEqual(await endedAs(inThread), { state: 'taken over', draft: 'sent', outcome: null });
    assert.equal(posts(), before);
    await w.claude.close();
  });

  // Slack doesn't say in which order history pages from oldest: newest first, as the stand-in has it, or forward from there.
  for (const forward of [false, true]) {
    const order = forward ? 'history paging forward from where it was proposed' : 'history newest first';
    test(`in the channel by its name, more than a page since: Send reads on to Ana's own message, or, past five pages, sends nothing (${order})`, async () => {
      const w = await world();
      slack.historyForward = forward;
      try {
        const before = posts();
        // Ben, then Cara: the latest is Cara's, by when it was written, wherever it is on the page.
        const latest = await proposed(w, { to: 'acme-launch', text: 'Who is first?' });
        slack.post(w.channel, { user: w.people.ben, text: 'Me.' });
        slack.post(w.channel, { user: w.people.cara, text: 'Then me.' });
        const since = (await w.claude.card('approval', { proposal: latest })).proposal!.send.since;
        assert.deepEqual([since.count, since.more, since.latest.by.name], [2, false, 'Cara Lund']);

        // 100 others, then Ana, then 100 others: whichever page comes first, the card says more, and Send reads on to hers.
        const inChannel = await proposed(w, { to: 'acme-launch', text: 'Launch is on Friday.' });
        for (let n = 0; n < 100; n++) slack.post(w.channel, { user: w.people.ben, text: `Alert ${n}.` });
        slack.post(w.channel, { user: w.people.ana, text: 'Launch is Friday, folks.' });
        for (let n = 0; n < 100; n++) slack.post(w.channel, { user: w.people.ben, text: `Alert again ${n}.` });
        const card = (await w.claude.card('approval', { proposal: inChannel })).proposal!;
        assert.deepEqual([card.state, card.send.since.count, card.send.since.more], ['open', 100, true]);
        assert.deepEqual(await refusedOnCard(w, inChannel), { failed: true, text: wrote });
        assert.deepEqual(await endedAs(inChannel), { state: 'taken over', draft: 'sent', outcome: null });

        // 600 since: past five pages, nothing is sent, and it waits only to be declined, which Claude is told.
        const tooMuch = await proposed(w, { to: 'acme-launch', text: 'Lost in the noise.' });
        for (let n = 0; n < 600; n++) slack.post(w.channel, { user: w.people.ben, text: `Noise ${n}.` });
        const said = 'So much was written there since that Homing couldn’t check whether you answered yourself, so nothing was sent.';
        assert.deepEqual(await refusedOnCard(w, tooMuch), { failed: true, text: said });
        assert.deepEqual(await stateOf(tooMuch), { state: 'open', outcome: null, result: said });
        const page = (await w.ana.browser.json(`/api/proposals/${tooMuch}`)).body.proposal;
        assert.equal(page.send.problem, said);
        const read = (await w.claude.call('read', { ref: `proposal:${tooMuch}` })).text;
        assert.ok(read.includes(`It can't be sent: ${said}`) && read.includes('If the user still wants it sent, propose it again.'), read);
        assert.equal(posts(), before);
      } finally {
        slack.historyForward = false;
      }
      await w.claude.close();
    });

    test(`in a direct message, the message it answers is checked by itself however far back, and more since than a page still says so, and Send reads on and sends once (${order})`, async () => {
      const w = await world();
      slack.historyForward = forward;
      try {
        const dm = slack.direct(w.people.ana, w.people.cara);
        const asked = slack.post(dm, { user: w.people.cara, text: 'Lunch on Friday?' });
        const dinner = slack.post(dm, { user: w.people.cara, text: 'Dinner too?' });
        // More than five pages after the messages it answers, before it was proposed.
        for (let n = 0; n < 520; n++) slack.post(dm, { user: w.people.cara, text: `Chatter ${n}.` });
        // Both answers go in the conversation, one place, so each waits on its own: a second would replace the first.
        const edited = await proposed(w, { to: w.ref(`${dm}/${dinner}`), text: 'Dinner works too.' });
        for (let n = 0; n < 101; n++) slack.post(dm, { user: w.people.cara, text: `Hello ${n}?` });
        const card = (await w.claude.card('approval', { proposal: edited })).proposal!;
        assert.deepEqual([card.state, card.send.since.count, card.send.since.more, card.send.since.latest.by.name], ['open', 100, true, 'Cara Lund']);
        // Cara changes the message it answers, 600 messages back: it ends.
        slack.edit(dm, dinner, 'Dinner on Saturday?');
        assert.deepEqual(await refusedOnCard(w, edited), { failed: true, text: changed });
        assert.deepEqual(await endedAs(edited), { state: 'taken over', draft: 'kept', outcome: null });
        // The other, answering a message further back still, with more than a page since: Send reads on and sends it once.
        const toSend = await proposed(w, { to: w.ref(`${dm}/${asked}`), text: 'Friday works.' });
        for (let n = 0; n < 101; n++) slack.post(dm, { user: w.people.cara, text: `Hello again ${n}?` });
        const before = posts();
        assert.equal((await sendOnCard(w, toSend)).proposal!.send.outcome, 'sent');
        assert.equal(posts(), before + 1);
        // Ana answers herself, with more than five pages after the message it answers.
        const answered = await proposed(w, { to: w.ref(`${dm}/${asked}`), text: 'Friday it is.' });
        slack.post(dm, { user: w.people.ana, text: 'Yes, Friday works for me.' });
        assert.equal((await w.claude.card('approval', { proposal: answered })).proposal!.state, 'taken over');
        assert.deepEqual(await endedAs(answered), { state: 'taken over', draft: 'sent', outcome: null });
        assert.equal(posts(), before + 1);
      } finally {
        slack.historyForward = false;
      }
      await w.claude.close();
    });
  }

  test('an app’s name in what others wrote since is on one line, and cut as reading cuts it', async () => {
    const w = await world();
    const id = await proposed(w, { to: w.ref(`${w.channel}/${w.review}`), text: 'Thanks.' });
    slack.post(w.channel, { text: 'Deploy done', thread: w.review, more: { subtype: 'bot_message', bot_id: 'B0X', username: 'Deploy\n bot '.repeat(40) } });
    const { by } = (await w.claude.card('approval', { proposal: id })).proposal!.send.since.latest;
    assert.equal(Array.from(by.name as string).length, 100);
    assert.ok(!(by.name as string).includes('\n') && by.app, by.name);
    await w.claude.close();
  });

  test('a message proposed before Homing kept where it stood can’t be sent, and says to write it again', async () => {
    const w = await world();
    const id = await proposed(w, { to: w.ref(`${w.channel}/${w.review}`), text: 'From before.' });
    await admin`update proposals set change = change #- '{message,newest}' where id = ${id}`;
    const said = 'Homing can’t check this message any more, so it won’t send it. Ask your assistant to write it again.';
    const asked = { ...slack.asked };
    assert.deepEqual(await refusedOnCard(w, id), { failed: true, text: said });
    assert.deepEqual(slack.asked, asked);
    assert.equal(posts(), asked['chat.postMessage'] ?? 0);
    await w.claude.close();
  });
});

// Issue #192, piece two, PR 4: Slack has no drafts Homing can write, so Ana changes the text on
// Homing's own card, or its page, or the question in the conversation, and what she sends is what it
// then says. Claude changes one by writing it again for the same place, which replaces the one that
// waits there, so two never wait for one place.
describe('changing it on the card, and replacing one that waits', () => {
  /** Ana presses Send on the card, with what it showed her and the text as she set it. */
  async function sendChanged(w: World, id: string, text: string): Promise<Card> {
    const shown = (await w.claude.card('approval', { proposal: id })).proposal!;
    return w.claude.card('decide', { proposal: id, approve: true, shown: shown.send.shown, text });
  }

  /** What the proposal keeps of the text Ana set. */
  const revisedOf = async (id: string) => (await admin<{ revised: string | null }[]>`select revised from proposals where id = ${id}`)[0].revised;

  test('Ana changes a word on the card and presses Send, the message in Slack has her word, and `read` tells Claude she changed it', async () => {
    const w = await world();
    const id = await proposed(w, { to: w.ref(`${w.channel}/${w.review}`), text: 'Thanks Cara, the 19th works for me.' });
    const before = posts();
    const sent = await sendChanged(w, id, 'Thanks Cara, the 19th suits me.');
    assert.ok(!sent.failed, sent.text);
    assert.equal(sent.proposal!.send.outcome, 'sent');
    // The card shows what went, and what was proposed stays as it was.
    assert.deepEqual([sent.proposal!.send.revised, sent.proposal!.send.text], ['Thanks Cara, the 19th suits me.', 'Thanks Cara, the 19th works for me.']);
    assert.equal(posts(), before + 1);
    const [message] = anasIn(w, w.channel);
    assert.deepEqual([message.text, message.thread_ts], ['Thanks Cara, the 19th suits me.', w.review]);
    assert.equal(await revisedOf(id), 'Thanks Cara, the 19th suits me.');
    // Claude is told she changed it, not what it says, and the message's reference opens it.
    const reference = w.ref(`${w.channel}/${w.review}/${message.ts}`);
    const read = (await w.claude.call('read', { ref: `proposal:${id}` })).text;
    assert.ok(read.includes(`after changing its text, so it says what they wrote, not what was proposed, and it was posted, once. The message is ${reference}, which \`read\` opens.`), read);
    assert.ok(!read.includes('suits me'), read);
    assert.ok((await w.claude.call('read', { ref: reference })).text.includes('Thanks Cara, the 19th suits me.'));
    // Left as it was, the text is what was proposed, and nothing says it changed.
    await aSecond();
    const same = await proposed(w, { to: 'acme-launch', text: 'Room booked.' });
    assert.equal((await sendChanged(w, same, 'Room booked.')).proposal!.send.outcome, 'sent');
    assert.equal(await revisedOf(same), null);
    assert.ok(!(await w.claude.call('read', { ref: `proposal:${same}` })).text.includes('changing its text'));
    await w.claude.close();
  });

  test('the same through the page, where a text that can’t go is refused by its field', async () => {
    const w = await world();
    const id = await proposed(w, { to: w.ref(`${w.channel}/${w.review}`), text: 'See you on the 19th.' });
    const { shown } = (await w.ana.browser.json(`/api/proposals/${id}`)).body.proposal.send;
    const before = posts();
    const hidden = await w.ana.browser.json(`/api/proposals/${id}/decide`, { approve: true, shown, text: 'See you on the 19th.‮' });
    assert.deepEqual([hidden.status, hidden.body], [400, { field: 'text', message: 'The text has characters that hide or turn text around, so it could say something other than what you see. Type it again without them. Nothing was sent.' }]);
    assert.equal(posts(), before);
    const page = await w.ana.browser.json(`/api/proposals/${id}/decide`, { approve: true, shown, text: 'See you on the 19th, Cara.' });
    assert.equal(page.status, 200, JSON.stringify(page.body));
    assert.deepEqual([page.body.proposal.send.outcome, page.body.proposal.send.revised], ['sent', 'See you on the 19th, Cara.']);
    assert.deepEqual(anasIn(w, w.channel).map((raw) => raw.text), ['See you on the 19th, Cara.']);
    await w.claude.close();
  });

  test('the question in the conversation offers no text to change, and a text in its answer is never what goes', async () => {
    const w = await world();
    const code = await assistantOf(w.ana, { capabilities: { elicitation: { form: {} } }, versionNegotiation: { mode: 'auto' } }, 'claude-code');
    const fields: string[][] = [];
    code.client.setRequestHandler('elicitation/create', async (request) => {
      fields.push(Object.keys((request.params as unknown as { requestedSchema: { properties: Record<string, unknown> } }).requestedSchema.properties));
      // A client may answer the form without the person, so a text in it is never theirs.
      return { action: 'accept', content: { decision: 'approve', text: 'Thanks Cara,\nthe 19th suits me.' } };
    });
    const before = posts();
    const answer = await code.send({ to: w.ref(`${w.channel}/${w.review}`), text: 'Thanks Cara,\nthe 19th works.' });
    assert.deepEqual(fields, [['decision']]);
    assert.ok(answer.text.startsWith('The user chose Send when Homing asked them in the conversation.'), answer.text);
    assert.equal(posts(), before + 1);
    assert.deepEqual(anasIn(w, w.channel).map((raw) => raw.text), ['Thanks Cara,\nthe 19th works.']);
    assert.equal(await revisedOf(proposalIn(answer.text)!), null);
    await code.close();
    await w.claude.close();
  });

  test('a text changed to hold a hidden character, 4,001 or 50,001 characters or only spaces sends nothing, says why by the field, and the message still waits', async () => {
    const w = await world();
    const id = await proposed(w, { to: w.ref(`${w.channel}/${w.review}`), text: 'Thanks Cara.' });
    const asked = { ...slack.asked };
    const cases: [string, string][] = [
      ['Thanks​ Cara.', 'The text has characters that hide or turn text around, so it could say something other than what you see. Type it again without them. Nothing was sent.'],
      ['x'.repeat(4_001), 'The text is longer than one message: at most 4,000 characters, where &, < and > count as several. Make it shorter. Nothing was sent.'],
      ['&'.repeat(801), 'The text is longer than one message: at most 4,000 characters, where &, < and > count as several. Make it shorter. Nothing was sent.'],
      ['   \n ', 'There’s nothing to send: the text is empty. Nothing was sent.'],
      // Longer than the card's tool would take of any other field, refused the same way.
      ['x'.repeat(50_001), 'The text is longer than one message: at most 4,000 characters, where &, < and > count as several. Make it shorter. Nothing was sent.'],
    ];
    for (const [text, said] of cases) {
      const shown = (await w.claude.card('approval', { proposal: id })).proposal!.send.shown;
      const refused = await w.claude.client.callTool({ name: 'decide', arguments: { proposal: id, approve: true, shown, text } });
      assert.ok(refused.isError);
      assert.deepEqual([(refused.content as { text: string }[])[0].text, (refused.structuredContent as { field?: string }).field], [said, 'text']);
      assert.deepEqual(await stateOf(id), { state: 'open', outcome: null, result: null });
    }
    // Slack was asked nothing, not even to look.
    assert.deepEqual(Object.keys(slack.asked).filter((method) => slack.asked[method] !== asked[method] && !/^conversations\.(replies|history)$/.test(method)), []);
    assert.equal(posts(), asked['chat.postMessage'] ?? 0);
    assert.equal(await revisedOf(id), null);
    // Exactly 4,000 goes.
    assert.equal((await sendChanged(w, id, 'y'.repeat(4_000))).proposal!.send.outcome, 'sent');
    assert.deepEqual(anasIn(w, w.channel).map((raw) => String(raw.text).length), [4_000]);
    await w.claude.close();
  });

  test('a lost answer is found by the changed text, also after a restart', async () => {
    const w = await world();
    const id = await proposed(w, { to: w.ref(`${w.channel}/${w.review}`), text: 'As proposed.' });
    slack.loseNextAnswer({ how: 'dropped', stored: true });
    const sent = await sendChanged(w, id, 'As Ana changed it.');
    assert.equal(sent.proposal!.send.outcome, 'sent');
    const [found] = anasIn(w, w.channel);
    assert.equal(found.text, 'As Ana changed it.');
    assert.equal((await stateOf(id)).result, w.ref(`${w.channel}/${w.review}/${found.ts}`));
    await aSecond();
    // Homing stopped after marking it sending with Ana's text, which Slack has: as found, it went.
    const left = await proposed(w, { to: 'acme-launch', text: 'Proposed this.' });
    await as({ ...w.ana, direct: true }, (s) => s.tx`update proposals set state = 'approved', outcome = 'sending', revised = 'Ana wrote this.' where id = ${left}`);
    const ts = slack.post(w.channel, { user: w.people.ana, text: 'Ana wrote this.', more: { bot_id: 'B0HOMING01', app_id: 'A0HOMING' } });
    await admin`update proposals set outcome_at = to_timestamp(${secondsOf(ts) - 30}) where id = ${left}`;
    await w.claude.call('read', { ref: `proposal:${left}` });
    assert.deepEqual(await stateOf(left), { state: 'approved', outcome: 'sent', result: w.ref(`${w.channel}/${ts}`) });
    await w.claude.close();
  });

  test('Claude can’t set what Ana changed, nor can Ana outside sending it, nor Cara', async () => {
    const w = await world();
    const id = await proposed(w, { to: w.ref(`${w.channel}/${w.review}`), text: 'Thanks.' });
    // Claude, even marking it approved and sending with it.
    await assert.rejects(as({ person: w.ana.id, agent: 'Claude' }, (s) => s.tx`update proposals set revised = 'Claude wrote this.' where id = ${id}`), { message: 'only the person it\'s for changes what a send says, never an assistant' });
    await assert.rejects(as({ person: w.ana.id, agent: 'Claude' }, (s) => s.tx`update proposals set state = 'approved', outcome = 'sending', revised = 'Claude wrote this.' where id = ${id}`), { code: '42501' });
    // Ana herself, only as it's marked sending, once.
    await assert.rejects(as({ ...w.ana, direct: true }, (s) => s.tx`update proposals set revised = 'Later.' where id = ${id}`), { message: 'what a send says changes only as it\'s sent' });
    // Cara sees no row of it.
    assert.equal((await as({ ...w.cara, direct: true }, (s) => s.tx`update proposals set revised = 'Cara.' where id = ${id}`)).count, 0);
    assert.equal((await sendChanged(w, id, 'Thanks, Cara.')).proposal!.send.outcome, 'sent');
    await assert.rejects(as({ ...w.ana, direct: true }, (s) => s.tx`update proposals set revised = 'Again.' where id = ${id}`), { message: 'what a send says changes only as it\'s sent' });
    assert.equal(await revisedOf(id), 'Thanks, Cara.');
    // Nobody inserts one with it.
    await assert.rejects(as({ ...w.ana, direct: true }, (s) => s.tx`insert into proposals (space_id, private_to, action, change, revised) values (${w.acme}, ${w.ana.id}, 'send', '{}', 'x')`), { code: '42501' });
    await w.claude.close();
  });

  test('Claude proposing again for the same thread leaves one card that can send, and a card drawn before it was replaced sends nothing', async () => {
    const w = await world();
    const first = await proposed(w, { to: w.ref(`${w.channel}/${w.review}`), text: 'First try.' });
    // Drawn before it's replaced.
    const drawn = (await w.claude.card('approval', { proposal: first })).proposal!;
    // A reply to the reply in the thread is the same place.
    const answer = await w.claude.send({ to: w.ref(`${w.channel}/${w.review}/${w.reply}`), text: 'Second try.' });
    const second = proposalIn(answer.text)!;
    assert.ok(answer.text.includes(`It replaces proposal:${first}, which waited for the same place and can't be sent any more.`), answer.text);
    const before = posts();
    const late = await w.claude.card('decide', { proposal: first, approve: true, shown: drawn.send.shown });
    assert.deepEqual([late.failed, late.text], [true, 'Claude wrote a new one for the same place, so nothing was sent.']);
    assert.deepEqual([late.proposal!.state, late.proposal!.send.replaced], ['withdrawn', second]);
    assert.equal(posts(), before);
    // The card opens the new one, Ana's own too.
    const newer = (await w.claude.client.callTool({ name: 'approval', arguments: { proposal: first } })).structuredContent as { newer?: string };
    assert.ok(newer.newer?.endsWith(`/proposals/${second}`), JSON.stringify(newer));
    assert.equal(((await w.claude.client.callTool({ name: 'approval', arguments: { proposal: second } })).structuredContent as { newer?: string }).newer, undefined);
    const [replaced] = await admin<{ state: string; replacedBy: string; decidedIn: string }[]>`select state, replaced_by, decided_in from proposals where id = ${first}`;
    assert.deepEqual(replaced, { state: 'withdrawn', replacedBy: second, decidedIn: 'Claude' });
    const read = (await w.claude.call('read', { ref: `proposal:${first}` })).text;
    assert.ok(read.includes(`by proposal:${second}, which Claude wrote for the same place, so it ended and nothing was sent from it.`), read);
    // One waits, and it sends once.
    assert.deepEqual((await w.ana.browser.json('/api/waiting')).body.waiting.map((one: { id: string }) => one.id), [second]);
    assert.equal((await sendOnCard(w, second)).proposal!.send.outcome, 'sent');
    assert.equal(posts(), before + 1);
    assert.deepEqual(anasIn(w, w.channel).map((raw) => raw.text), ['Second try.']);
    await w.claude.close();
  });

  test('only a message for the same place is replaced: another thread, the channel outside threads, another person’s, or one decided stay as they are', async () => {
    const w = await world();
    const other = slack.post(w.channel, { user: w.people.ben, text: 'Who books the room?' });
    const inThread = await proposed(w, { to: w.ref(`${w.channel}/${w.review}`), text: 'In the thread.' });
    const inOther = await proposed(w, { to: w.ref(`${w.channel}/${other}`), text: 'In another thread.' });
    const inChannel = await proposed(w, { to: 'acme-launch', text: 'In the channel.' });
    const toBen = await proposed(w, { to: 'Ben Moe', text: 'To Ben.' });
    for (const id of [inThread, inOther, inChannel, toBen]) assert.equal((await stateOf(id)).state, 'open', id);
    // To Ben again is the same place, and so is the channel by its name.
    const toBenAgain = await proposed(w, { to: '@Ben Moe', text: 'To Ben, again.' });
    const inChannelAgain = await proposed(w, { to: '#acme-launch', text: 'In the channel, again.' });
    assert.deepEqual([(await stateOf(toBen)).state, (await stateOf(inChannel)).state], ['withdrawn', 'withdrawn']);
    for (const id of [inThread, inOther, toBenAgain, inChannelAgain]) assert.equal((await stateOf(id)).state, 'open', id);
    // One sent, declined or expired isn't waiting, and stays as it is.
    assert.equal((await sendOnCard(w, inThread)).proposal!.send.outcome, 'sent');
    await as({ ...w.ana, direct: true }, (s) => s.tx`update proposals set state = 'rejected' where id = ${inOther}`);
    await admin`update proposals set expires_at = now() - interval '1 minute' where id = ${toBenAgain}`;
    await proposed(w, { to: w.ref(`${w.channel}/${w.review}`), text: 'In the thread, again.' });
    await proposed(w, { to: w.ref(`${w.channel}/${other}`), text: 'In another thread, again.' });
    await proposed(w, { to: 'Ben Moe', text: 'To Ben, a third time.' });
    assert.deepEqual(
      [(await stateOf(inThread)).outcome, (await stateOf(inOther)).state, (await admin<{ replacedBy: string | null }[]>`select replaced_by from proposals where id = ${toBenAgain}`)[0].replacedBy],
      ['sent', 'rejected', null],
    );
    // Withdrawing as replaced takes a newer one of Ana's for the same place, and nothing else.
    const waits = await proposed(w, { to: 'acme-launch', text: 'Once more.' });
    await assert.rejects(as({ person: w.ana.id, agent: 'Claude' }, (s) => s.tx`update proposals set state = 'withdrawn', replaced_by = ${inThread} where id = ${waits}`), { message: 'a send is replaced only by a newer one for the same place, as it\'s withdrawn' });
    // One already withdrawn isn't waiting, so nothing replaces it afterwards.
    await as({ person: w.ana.id, agent: 'Claude' }, (s) => s.tx`update proposals set state = 'withdrawn' where id = ${waits}`);
    const after = await proposed(w, { to: 'acme-launch', text: 'And once more.' });
    await assert.rejects(as({ person: w.ana.id, agent: 'Claude' }, (s) => s.tx`update proposals set replaced_by = ${after} where id = ${waits}`), { message: 'a send is replaced only by a newer one for the same place, as it\'s withdrawn' });
    assert.equal((await admin<{ replacedBy: string | null }[]>`select replaced_by from proposals where id = ${waits}`)[0].replacedBy, null);
    await w.claude.close();
  });

  test('six proposed at once for one thread leave exactly one that waits', async () => {
    const w = await world();
    for (let round = 0; round < 3; round++) {
      const answers = await Promise.all(Array.from({ length: 6 }, (_, n) => w.claude.send({ to: w.ref(`${w.channel}/${w.review}`), text: `Round ${round}, try ${n}.` })));
      for (const answer of answers) assert.ok(!answer.failed, answer.text);
      const rows = await admin<{ state: string; replacedBy: string | null }[]>`select state, replaced_by from proposals where private_to = ${w.ana.id} and action = 'send'`;
      assert.deepEqual([rows.length, rows.filter((row) => row.state === 'open').length], [6 * (round + 1), 1], `round ${round}`);
      assert.ok(rows.every((row) => row.state === 'open' || row.replacedBy), `round ${round}`);
    }
    await w.claude.close();
  });

  test('a message to Ben by his name and a reply in the direct message with him are one place, before and after he wrote', async () => {
    const w = await world();
    const byName = await proposed(w, { to: 'Ben Moe', text: 'By name.' });
    const dm = slack.direct(w.people.ana, w.people.ben);
    const hello = slack.post(dm, { user: w.people.ben, text: 'Hi Ana.' });
    const byReference = await proposed(w, { to: w.ref(`${dm}/${hello}`), text: 'By reference.' });
    assert.deepEqual([(await stateOf(byName)).state, (await stateOf(byReference)).state], ['withdrawn', 'open']);
    // And the other way round: once there's a conversation, a message to him by name replaces the reply.
    const again = await proposed(w, { to: '@Ben Moe', text: 'By name, again.' });
    assert.deepEqual([(await stateOf(byReference)).state, (await stateOf(again)).state], ['withdrawn', 'open']);
    // A reply in a thread there is another place.
    const thread = slack.post(dm, { user: w.people.ben, text: 'In a thread.', thread: hello });
    const inThread = await proposed(w, { to: w.ref(`${dm}/${hello}/${thread}`), text: 'In the thread.' });
    assert.deepEqual([(await stateOf(again)).state, (await stateOf(inThread)).state], ['open', 'open']);
    // Only one goes outside threads.
    const before = posts();
    assert.equal((await sendOnCard(w, again)).proposal!.send.outcome, 'sent');
    assert.deepEqual([(await refusedOnCard(w, byName)).text, posts()], ['Claude wrote a new one for the same place, so nothing was sent.', before + 1]);
    await w.claude.close();
  });

  test('a message search found is answered by the reference the hit shows, in its thread, and one found in the direct message with Ben is his place', async () => {
    const w = await world();
    /** The reference of the hit whose line holds these words, as search shows it. */
    const hitOf = async (query: string, line: string) => {
      const found = (await w.claude.call('search', { query })).text;
      return /\((slack:[^)]+)\)$/.exec(found.split('\n').find((one) => one.startsWith('- ') && one.includes(line)) ?? '')?.[1] ?? found;
    };
    const reference = await hitOf('review moved', '"Cara Lund" in "acme-launch"');
    assert.equal(reference, w.ref(`${w.channel}/${w.review}`));
    assert.ok((await w.claude.call('read', { ref: reference })).text.includes('Can everyone make it?'));
    const id = await proposed(w, { to: reference, text: 'Works for me.' });
    assert.equal((await sendOnCard(w, id)).proposal!.send.outcome, 'sent');
    assert.deepEqual(anasIn(w, w.channel).map((raw) => [raw.text, raw.thread_ts]), [['Works for me.', w.review]]);

    // A hit in the direct message with Ben: answering it by its reference and writing to him by his name are one place.
    const dm = slack.direct(w.people.ana, w.people.ben);
    const numbers = slack.post(dm, { user: w.people.ben, text: 'can you send the B2 numbers?' });
    const hit = await hitOf('B2 numbers', '"Ben Moe" in a direct message');
    assert.equal(hit, w.ref(`${dm}/${numbers}`));
    const byHit = await proposed(w, { to: hit, text: 'Sending them now.' });
    const byName = await proposed(w, { to: '@Ben Moe', text: 'Sending them now, Ben.' });
    assert.deepEqual([(await stateOf(byHit)).state, (await stateOf(byName)).state], ['withdrawn', 'open']);
    const before = posts();
    assert.equal((await sendOnCard(w, byName)).proposal!.send.outcome, 'sent');
    assert.deepEqual([anasIn(w, dm).map((raw) => raw.text), posts()], [['Sending them now, Ben.'], before + 1]);
    await w.claude.close();
  });

  test('ChatGPT’s message that Claude replaced says Claude wrote the new one, on the card, the page and to both', async () => {
    const w = await world();
    const chatgpt = new Assistant(homing.url, assistants.chatgpt);
    await chatgpt.connect(w.ana.browser);
    const gpt = await chatgpt.open();
    const answer = await gpt.call('act', { action: 'message.send', input: { to: w.ref(`${w.channel}/${w.review}`), text: 'From ChatGPT.' } });
    const first = proposalIn(answer.text)!;
    const second = await proposed(w, { to: w.ref(`${w.channel}/${w.review}`), text: 'From Claude.' });
    const late = await refusedOnCard(w, first);
    assert.deepEqual(late, { failed: true, text: 'Claude wrote a new one for the same place, so nothing was sent.' });
    const page = await w.ana.browser.json(`/api/proposals/${first}`);
    assert.deepEqual([page.body.proposal.assistant, page.body.proposal.withdrawnBy, page.body.proposal.send.replaced], ['ChatGPT', 'Claude', second]);
    // The card and the page say it in the app's own words.
    const { outcomeOf }: { outcomeOf(proposal: object): { heading: string; detail: string } | undefined } = await import(new URL('../web/src/lib/proposals.ts', import.meta.url).href);
    assert.deepEqual(outcomeOf(page.body.proposal), { kind: 'gone', heading: 'Replaced', detail: 'Claude wrote a new one for the same place, so nothing was sent. It isn’t in Slack.' });
    const shown = page.body.proposal.send.shown;
    const decided = await w.ana.browser.json(`/api/proposals/${first}/decide`, { approve: true, shown });
    assert.deepEqual([decided.status, decided.body.message], [409, 'Claude wrote a new one for the same place, so nothing was sent.']);
    const read = (await gpt.call('read', { ref: `proposal:${first}` })).text;
    assert.ok(read.includes(`by proposal:${second}, which Claude wrote for the same place`), read);
    await gpt.close();
    await w.claude.close();
  });
});
