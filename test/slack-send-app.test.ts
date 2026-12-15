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
 * a message there was written, by Slack's clock, and her assistant proposed an hour before that; so,
 * started again, Homing knows nothing of where it goes as she approved it. Then `read` settles it.
 */
async function settledAfterRestart(w: World, id: string, after: string, seconds: number): Promise<void> {
  await as({ ...w.ana, direct: true }, (s) => s.tx`update proposals set state = 'approved', outcome = 'sending' where id = ${id}`);
  const proposedAt = new Date((secondsOf(after) - 3_600) * 1000).toISOString();
  await admin`
    update proposals set outcome_at = to_timestamp(${secondsOf(after) + seconds}), change = jsonb_set(change, '{message,at}', to_jsonb(${proposedAt}::text))
    where id = ${id}
  `;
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
  assert.ok(answer.text.endsWith('Only they can send it, so never say it was sent until `read` shows it was. To change it, withdraw it with proposal.withdraw and write it again.'), answer.text);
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
    goes: 'under it', person: null, text: 'Thanks Cara, the 19th works for me.', outcome: null, endedAt: null, problem: null,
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
  assert.ok(opened.includes('\nFrom: "Ana Berg"\n') && opened.includes('Thanks Cara, the 19th works for me.'), opened);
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

  test('a send left unfinished is settled by looking from a minute before Ana approved it, never by posting', async () => {
    const w = await world();
    const before = posts();
    // Homing stopped after marking it sending, and the message is there, posted just after she approved it: as found, it went.
    const id = await proposed(w, { to: w.ref(`${w.channel}/${w.review}`), text: 'Left unfinished.' });
    const ts = slack.post(w.channel, { user: w.people.ana, text: 'Left unfinished.', thread: w.review, more: { bot_id: 'B0HOMING01', app_id: 'A0HOMING' } });
    await settledAfterRestart(w, id, ts, -30);
    assert.deepEqual(await stateOf(id), { state: 'approved', outcome: 'sent', result: w.ref(`${w.channel}/${w.review}/${ts}`) });
    // Ana wrote "On it." in the thread herself after it was proposed, and minutes before she approved the same text: that's
    // hers, not what Homing posted, so Homing can't tell.
    const onIt = await proposed(w, { to: w.ref(`${w.channel}/${w.review}`), text: 'On it.' });
    const hers = slack.post(w.channel, { user: w.people.ana, text: 'On it.', thread: w.review });
    await settledAfterRestart(w, onIt, hers, 5 * 60);
    assert.deepEqual(await stateOf(onIt), cantTell);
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
    assert.equal(slack.asked['conversations.replies'], looked + 2);
    assert.equal(posts(), before + 2);
    await w.claude.close();
  });

  test('Slack not answering at the token check or the read before the post leaves the message waiting, posts nothing, and Send later sends it once', async () => {
    const w = await world();
    const id = await proposed(w, { to: w.ref(`${w.channel}/${w.review}`), text: 'Once Slack is back.' });
    const before = posts();
    const said = 'Slack didn’t answer, so nothing was sent. Try again in a moment.';
    // The token is due for its daily check, and Slack is down.
    await admin`update credentials set access_expires_at = now() - interval '1 minute' where connection_id = ${w.connection}`;
    const checks = slack.asked['auth.test'] ?? 0;
    slack.outage(w.workspace);
    assert.deepEqual(await refusedOnCard(w, id), { failed: true, text: said });
    assert.equal(slack.asked['auth.test'], checks + 1);
    // The token works, and Slack is down for the read before the post.
    await admin`update credentials set access_expires_at = now() + interval '1 day' where connection_id = ${w.connection}`;
    const reads = slack.asked['conversations.replies'] ?? 0;
    assert.deepEqual(await refusedOnCard(w, id), { failed: true, text: said });
    assert.equal(slack.asked['conversations.replies'], reads + 1);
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
  const cases: [string, Record<string, unknown>, () => void, string][] = [
    ['archived', { to: 'general', text: 'Archived.' }, () => slack.archive(general), 'The channel is archived.'],
    ['left', { to: 'general', text: 'Left.' }, () => slack.leave(general, w.people.ana), 'You’re not in that channel any more.'],
    ['locked', { to: w.ref(`${w.channel}/${w.review}`), text: 'Locked.' }, () => slack.restrict(w.channel, 'restricted_action_thread_locked', w.review), 'The thread is locked.'],
    ['forbidden', { to: 'acme-launch', text: 'Forbidden.' }, () => slack.restrict(w.channel, 'restricted_action'), 'A setting of the workspace doesn’t let you post there.'],
    ['missing scope', { to: 'acme-launch', text: 'Missing.' }, () => slack.refuse(w.workspace, 'chat.postMessage', 'missing_scope', { once: true }), 'Slack hasn’t allowed Homing to send as you: let Homing act for you in Connections, in Homing.'],
  ];
  // Each proposed while it could go, and then Slack's side changed.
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
  const [first, second] = [await proposed(w, { to: 'acme-launch', text: 'One.' }), await proposed(w, { to: 'acme-launch', text: 'Two.' })];
  assert.equal((await sendOnCard(w, first)).proposal!.send.outcome, 'sent');
  const sent = await sendOnCard(w, second);
  assert.deepEqual([sent.proposal!.send.outcome, sent.proposal!.send.problem], ['refused', 'Slack asked Homing to wait before posting more, so it wasn’t posted']);
  assert.deepEqual(anasIn(w, w.channel).map((raw) => raw.text), ['One.']);
  await w.claude.close();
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
  // Only the list of her channels was asked, and the one found: no messages.
  assert.equal(slack.asked['conversations.history'] ?? 0, asked['conversations.history'] ?? 0);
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
  assert.deepEqual([connection.acting, connection.actingSaid, connection.can], [false, 'Homing may then send messages as you, only after you approve each one.', ['read messages']]);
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

test('the message it answers removed before Ana presses Send: it waits only to be declined, and nothing is posted', async () => {
  const w = await world();
  const lone = slack.post(w.channel, { user: w.people.cara, text: 'A lone question?' });
  const id = await proposed(w, { to: w.ref(`${w.channel}/${lone}`), text: 'An answer to it.' });
  slack.remove(w.channel, lone);
  await waitsOnlyToBeDeclined(w, id, 'When you pressed Send, the message it answers was gone from Slack, so nothing was sent.');
  await w.claude.close();
});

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
