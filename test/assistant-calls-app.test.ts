// Issue #183: Homing keeps a record of each call an assistant makes, so how assistants use it can
// be studied (spec §10). Ana works for Acme, with her work mailbox connected there. Her assistant
// asks for context, searches, reads, remembers and acts, and each call leaves a row of its own, in
// order: which tool and action, the space, how it ended, the shape of what was asked and what the
// answer held, never a word of either, unless whoever runs Homing asks for everything, which goes
// after 30 days. The record never holds a call up or fails it, whatever the assistant sends and even
// when the database can't take it, and is gone after 90 days.

import assert from 'node:assert/strict';
import { createServer, type Socket } from 'node:net';
import { after, before, mock, test } from 'node:test';
import { Client, StreamableHTTPClientTransport, type ClientOptions } from '@modelcontextprotocol/client';
import { callRecordsFromEnvironment, keptAtMost, recorder, sessions, writeCalls, type CallRecord, type Shape } from '../src/calls.ts';
import { addDocument } from '../src/documents.ts';
import { authDatabaseUrl, connect } from '../src/db.ts';
import { keepTidy } from '../src/import.ts';
import { createPage, writeItem } from '../src/knowledge.ts';
import { askedOf } from '../src/mcp.ts';
import { startServer, type Homing, type ServerOptions } from '../src/server.ts';
import { createSpace } from '../src/spaces.ts';
import { addTask } from '../src/tasks.ts';
import { Assistant, assistants, takesSkills, testAssistants } from './assistant.ts';
import { admin, as, db, member, until, type Member } from './helpers.ts';
import { MicrosoftStandIn, type Account } from './microsoft.ts';
import { inTestDatabase } from './reset.ts';

let microsoft: MicrosoftStandIn;
let homing: Homing;

before(async () => {
  microsoft = await new MicrosoftStandIn().start();
  homing = await startServer(db, serverOptions());
});

after(async () => {
  await homing.close();
  await microsoft.close();
});

function serverOptions(more: Partial<ServerOptions> = {}): ServerOptions {
  return { port: 0, host: '127.0.0.1', authDatabase: inTestDatabase(authDatabaseUrl), microsoft: microsoft.settings(), ...testAssistants, ...more };
}

/** A word nobody else writes, so a record that kept any of what was asked or answered is plain to see. */
let canaries = 0;
const canary = () => `quokka${++canaries}fjord`;
const anyCanary = /quokka\d+fjord/;

let n = 0;

/** Everyone in these stories, whose records are looked over once they're all told. */
const people: string[] = [];

/** Someone new, at a Homing. */
async function someone(at: Homing, name: string) {
  const who = await member(at.url, name);
  people.push(who.id);
  return who;
}

/**
 * Ana in Acme, with a page of knowledge, a task and a document there, and her work mailbox
 * connected there with an email from Gunnar, every word of them a canary's.
 */
async function world(at = homing) {
  const ana = await someone(at, 'Ana');
  const words = { page: canary(), item: canary(), task: canary(), document: canary(), subject: canary(), body: canary() };
  const { acme, page } = await as({ ...ana, direct: true }, async (s) => {
    const acme = await createSpace(s, { name: 'Acme' });
    const page = await createPage(s, { spaceId: acme, title: `Launch ${words.page}`, shared: true });
    await writeItem(s, { pageId: page, body: `The launch is on 14 November, says ${words.item}.`, shared: true });
    await addTask(s, { spaceId: acme, title: `Book the launch venue with ${words.task}` });
    await addDocument(s, { spaceId: acme, name: 'Launch call.txt', text: `We talked about the launch with ${words.document}.` });
    return { acme, page };
  });
  const account: Account = { tenant: '7d2b1c9e-0000-4000-8000-0000000ac3e0', oid: crypto.randomUUID(), address: `ana.${++n}@acme.test`, name: 'Ana Berg' };
  const started = await ana.browser.json(`/api/spaces/${acme}/connections/microsoft`, {});
  const callback = new URL(microsoft.signIn(started.body.url as string, account));
  await ana.browser.fetch(callback.pathname + callback.search);
  const [{ place }] = await admin<{ place: string }[]>`select p.id as place from places p join connections c on c.id = p.connection_id where c.person_id = ${ana.id} and p.kind = 'mailbox'`;
  const email = microsoft.deliver(account, {
    from: { name: 'Gunnar Lie', address: 'gunnar@northwind.test' },
    to: [{ name: account.name, address: account.address }],
    subject: `The launch, ${words.subject}`,
    html: `<p>The launch moves, says ${words.body}.</p>`,
    at: new Date(Date.now() - 2 * 24 * 60 * 60_000),
    conversation: `AAQk${crypto.randomUUID()}=`,
  });
  return { ana, acme, page, account, email: `microsoft:${place}:${email}`, words };
}

/** Ana's assistant, in a new conversation. */
async function assistantOf(who: Member, at = homing, options?: Parameters<Assistant['open']>[0]) {
  const assistant = new Assistant(at.url);
  await assistant.connect(who.browser);
  return assistant.open(options);
}

/** Someone's records, oldest first, once there are so many. They're written after the answer, so it waits up to ten seconds for them. */
async function callsOf(who: { id: string }, count: number) {
  await until(async () => (await admin<{ n: number }[]>`select count(*)::int as n from assistant_calls where private_to = ${who.id}`)[0].n >= count, 500);
  return admin<(CallRecord & { privateTo: string })[]>`select * from assistant_calls where private_to = ${who.id} order by at, nth`;
}

/** What an assistant sends Homing as it is, such as a batch of calls, the way an older client does, with its own token. */
function post(at: Homing, assistant: Assistant, body: unknown, signal?: AbortSignal) {
  return fetch(new URL('/mcp', at.url), {
    method: 'POST',
    headers: { authorization: `Bearer ${assistant.tokens!.access_token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify(body),
    signal,
  });
}

/** A tool call, as JSON-RPC. */
const callOf = (id: number, name: string, args: Record<string, unknown>) => ({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } });

test('a conversation leaves one record per call, in order, with its tool, action, space, how it ended, what was asked and what the answer held', async () => {
  const { ana, acme, page } = await world();
  const claude = await assistantOf(ana);
  for (const [tool, input] of [
    ['context', { request: 'When is the launch', space: `space:${acme}` }],
    ['search', { query: 'launch' }],
    ['read', { ref: `page:${page}` }],
    ['remember', { space: `space:${acme}`, page: 'Launch', text: 'The venue holds 200 people.' }],
    ['act', { action: 'guidance.propose', input: { space: `space:${acme}`, change: 'add', kind: 'preference', text: 'Write launch notes in Norwegian', shared: false } }],
  ] as const) {
    const answered = await claude.call(tool, input);
    assert.ok(!answered.failed, answered.text);
  }
  await claude.close();

  const calls = await callsOf(ana, 5);
  assert.equal(calls.length, 5);
  assert.deepEqual(calls.map((call) => [call.nth, call.tool, call.action, call.outcome, call.refusal]), [
    [1, 'context', null, 'answered', null],
    [2, 'search', null, 'answered', null],
    [3, 'read', null, 'answered', null],
    [4, 'remember', null, 'answered', null],
    [5, 'act', 'guidance.propose', 'answered', null],
  ]);
  // One conversation, by an id of its own, from the assistant as its client names itself.
  assert.equal(new Set(calls.map((call) => call.session)).size, 1);
  assert.match(calls[0].session, /^[0-9a-f-]{36}$/);
  assert.deepEqual(calls.map((call) => [call.client, call.clientVersion]), Array(5).fill(['Claude', '1.0.0']));
  // The space each resolved to, where there was one.
  assert.deepEqual(calls.map((call) => call.spaceId), [acme, null, null, acme, acme]);
  assert.ok(calls.every((call) => call.ms >= 0 && call.bytes > 0 && call.request === null && call.answer === null));

  // What was asked, by its shape: a text by its length, a reference by its kind, a choice as it is.
  assert.deepEqual(calls.map((call) => call.asked), [
    { request: { chars: 18, words: 4 }, space: 'space' },
    { query: { chars: 6, words: 1 } },
    { ref: 'page' },
    { space: 'space', page: { chars: 6, words: 1 }, text: { chars: 27, words: 5 } },
    { action: 'guidance.propose', input: { space: 'space', change: 'add', kind: 'preference', text: { chars: 31, words: 5 }, shared: false } },
  ]);
  // What each answer held: context the space's task, what's relevant and the email waiting in her inbox, with her
  // mailbox asked live, in time, search everything that matched, with the email in her mailbox and the document, and
  // read the page's item.
  assert.deepEqual(calls.map((call) => (call.held.live ? { ...call.held, live: { ...call.held.live, ms: 0 } } : call.held)), [
    { knowledge: 2, sources: 0, tasks: 1, proposals: 0, emails: 1, live: { places: 1, late: 0, ms: 0 } },
    { knowledge: 2, sources: 0, tasks: 1, proposals: 0, documents: 1, emails: 1 },
    { knowledge: 1 },
    {},
    {},
  ]);
});

test('each call is recorded for the person the assistant acts for, and only them', async () => {
  const [{ ana }, { ana: ben }] = [await world(), await world()];
  const [anas, bens] = [await assistantOf(ana), await assistantOf(ben)];
  await Promise.all([anas.call('search', { query: 'launch' }), bens.call('search', { query: 'venue' }), anas.call('search', { query: 'budget' })]);
  await Promise.all([anas.close(), bens.close()]);
  const [hers, his] = [await callsOf(ana, 2), await callsOf(ben, 1)];
  assert.deepEqual([hers.length, his.length], [2, 1]);
  assert.deepEqual(his.map((call) => call.asked), [{ query: { chars: 5, words: 1 } }]);
  assert.ok(!hers.some((call) => his.some((one) => one.session === call.session)));
});

test('a refusal keeps its name, and so does a call the tool never saw', async () => {
  const { ana, acme } = await world();
  const assistant = new Assistant(homing.url);
  await assistant.connect(ana.browser);
  const claude = await assistant.open();
  const refused = async (tool: string, input: Record<string, unknown>) => assert.ok((await claude.call(tool, input)).failed, `${tool} ${JSON.stringify(input)}`);
  await refused('read', { ref: `page:${crypto.randomUUID()}` });
  await refused('search', { from: '2027-01-10', until: '2027-01-05' });
  await refused('search', { from: '2027-01-01', until: '2027-06-30' });
  await refused('remember', { space: `space:${acme}`, type: 'guidance', text: 'Always copy Ana' });
  await refused('act', { action: 'mailbox.list', input: { mailbox: 'nobody@nowhere.test' } });
  await refused('act', { action: 'mailbox.list', input: {} });
  await refused('act', { action: 'mail.send', input: { to: ['ben@beta.test'], subject: 'Hello', text: 'Hi' } });
  // Neither of these reaches Homing's tool: the input doesn't fit it, and Claude here has no card.
  await assert.rejects(claude.client.callTool({ name: 'search', arguments: { known: 'yes', [canary()]: 'x' } }).then((answer) => (answer.isError ? Promise.reject(new Error('refused')) : answer)));
  await assert.rejects(claude.client.callTool({ name: 'approval', arguments: { proposal: crypto.randomUUID() } }));
  // A call may leave out its arguments, or give them as null, which is asking with none.
  for (const params of [{ name: 'search' }, { name: 'search', arguments: null }]) await (await post(homing, assistant, { jsonrpc: '2.0', id: 1, method: 'tools/call', params })).text();
  await claude.close();

  const calls = await callsOf(ana, 11);
  assert.deepEqual(calls.map((call) => [call.tool, call.action, call.outcome, call.refusal]), [
    ['read', null, 'refused', 'not found'],
    ['search', null, 'refused', 'bad input'],
    ['search', null, 'refused', 'too much'],
    ['remember', null, 'refused', 'not allowed'],
    ['act', 'mailbox.list', 'refused', 'not found'],
    ['act', 'mailbox.list', 'refused', 'waiting for the user'],
    ['act', 'mail.send', 'refused', 'needs permission'],
    ['search', null, 'refused', 'bad input'],
    ['approval', null, 'refused', 'not found'],
    ['search', null, 'refused', 'bad input'],
    ['search', null, 'refused', 'bad input'],
  ]);
  // Of an input the tool doesn't have, only that there was one.
  assert.deepEqual(calls[7].asked, { known: { chars: 3, words: 1 }, other: 1 });
  assert.deepEqual(calls[8].asked, { proposal: 'id' });
  assert.deepEqual([calls[9].asked, calls[10].asked], [{}, {}]);
});

test('the card’s own calls are recorded too, as the person decides on it', async () => {
  const card = await startServer(db, serverOptions({ cardClients: [assistants.claude.client_id] }));
  try {
    const { ana, acme } = await world(card);
    const claude = await assistantOf(ana, card);
    const asked = await claude.client.callTool({ name: 'act', arguments: { action: 'guidance.propose', input: { space: `space:${acme}`, change: 'add', kind: 'preference', text: 'Write launch notes in Norwegian' } } });
    const proposal = (asked.structuredContent as { proposal: string }).proposal;
    await claude.client.callTool({ name: 'approval', arguments: { proposal } });
    await claude.client.callTool({ name: 'decide', arguments: { proposal, approve: true } });
    await claude.client.callTool({ name: 'decide', arguments: { proposal, approve: true } });
    await claude.close();
    const calls = await callsOf(ana, 4);
    assert.deepEqual(calls.map((call) => [call.tool, call.outcome, call.refusal, call.asked]), [
      ['act', 'answered', null, { action: 'guidance.propose', input: { space: 'space', change: 'add', kind: 'preference', text: { chars: 31, words: 5 } } }],
      ['approval', 'answered', null, { proposal: 'id' }],
      ['decide', 'answered', null, { proposal: 'id', approve: true }],
      // Deciding it again, once it's decided.
      ['decide', 'refused', 'changed', { proposal: 'id', approve: true }],
    ]);
  } finally {
    await card.close();
  }
});

test('a call that fails in Homing is recorded as failed', async () => {
  const { ana, acme } = await world();
  const claude = await assistantOf(ana);
  const errors = mock.method(console, 'error', () => {});
  try {
    // PostgreSQL takes no NUL character in text, which Homing didn't mean to refuse.
    const answer = await claude.call('remember', { space: `space:${acme}`, text: 'The launch\u0000 moves' });
    assert.ok(answer.failed);
    assert.match(answer.text, /Something went wrong in Homing/);
  } finally {
    errors.mock.restore();
  }
  await claude.close();
  const [call] = await callsOf(ana, 1);
  assert.deepEqual([call.tool, call.outcome, call.refusal], ['remember', 'failed', null]);
});

test('a space the user can’t open is never the space of a call’s record', async () => {
  const { ana, acme } = await world();
  const { acme: bens } = await world();
  const claude = await assistantOf(ana);
  for (const space of [`space:${crypto.randomUUID()}`, `space:${bens}`]) {
    assert.ok((await claude.call('context', { request: 'The launch', space })).failed);
    assert.ok((await claude.call('remember', { space, text: 'The venue holds 200 people.' })).failed);
  }
  assert.ok(!(await claude.call('context', { request: 'The launch', space: `space:${acme}` })).failed);
  await claude.close();
  const calls = await callsOf(ana, 5);
  assert.deepEqual(calls.map((call) => [call.tool, call.refusal, call.spaceId]), [
    ['context', 'not found', null],
    ['remember', 'not found', null],
    ['context', 'not found', null],
    ['remember', 'not found', null],
    ['context', null, acme],
  ]);
});

/** A conversation with an assistant that names itself with more than its name and version, every word of the rest a canary's. */
async function talkative(assistant: Assistant, options?: ClientOptions) {
  const client = new Client({ name: 'Claude', version: '1.0.0', title: canary(), description: canary(), websiteUrl: `https://${canary()}.test` }, options);
  await client.connect(new StreamableHTTPClientTransport(assistant.mcpUrl, { authProvider: assistant.provider }));
  return client;
}

test('with the shape alone, no record holds a word or a number of what was asked or answered', async () => {
  const { ana, acme, page, email, words } = await world();
  // A number nobody else gives, which a record keeps only where an input takes one.
  const number = 47912345678;
  const action = canary();
  const asked = [
    ['context', { request: `What about the launch ${canary()}?` }],
    ['context', { request: `The launch ${canary()}`, space: `space:${acme}` }],
    ['search', { query: 'launch' }],
    ['search', { query: `launch ${canary()}`, space: `space:${acme}` }],
    ['search', { query: 'launch', timeZone: canary() }],
    ['search', { query: number }],
    ['search', { query: { text: canary(), [canary()]: canary() } }],
    ['read', { ref: `page:${page}` }],
    ['read', { ref: email }],
    ['read', { ref: canary() }],
    ['remember', { space: `space:${acme}`, page: canary(), type: canary(), text: `It moves to ${canary()}`, sources: [{ reference: canary(), excerpt: `As ${canary()} says` }] }],
    ['remember', { space: `space:${acme}`, task: { title: `Call ${canary()}`, description: canary(), due: '2027-01-05' } }],
    ['remember', { space: `space:${acme}`, task: `Call ${canary()}` }],
    ['act', { action: 'guidance.propose', input: { space: `space:${acme}`, change: 'add', kind: 'requirement', text: `Never tell ${canary()}`, why: canary() } }],
    ['act', { action: 'space.create', input: { name: canary(), who: 'just me' } }],
    ['act', { action: 'mailbox.list', input: { about: canary() } }],
    ['act', { action: 'mailbox.list', input: { begin: '2020-01-01' } }],
    ['act', { action: 'mailbox.list', input: { begin: '2020-01-01', lines: 20 } }],
    ['act', { action: 'mailbox.list', input: { begin: '2020-01-01', lines: number } }],
    ['act', { action: 'mail.send', input: { to: [`${canary()}@northwind.test`], cc: [`${canary()}@beta.test`, number], subject: canary(), text: canary() } }],
    ['act', { action: 'mail.send', input: { to: [number], subject: number, text: number } }],
    ['act', { action: 'mail.send', input: { to: canary(), subject: [canary()], text: { [canary()]: canary() } } }],
    ['decide', { proposal: crypto.randomUUID(), approve: true, shown: canary(), space: { name: canary(), who: 'just me', in: null, closed: false } }],
    ['act', { action, input: { [canary()]: canary() } }],
  ] as const;
  // Through a client on each protocol, which names itself at initialize on the older and with every call on the newest.
  const claude = new Assistant(homing.url);
  await claude.connect(ana.browser);
  const older = await talkative(claude);
  for (const [tool, input] of asked) await older.callTool({ name: tool, arguments: input }).catch(() => {});
  await older.close();
  const newest = await talkative(claude, takesSkills);
  for (const [tool, input] of asked.slice(0, 2)) await newest.callTool({ name: tool, arguments: input }).catch(() => {});
  await newest.close();
  const calls = await callsOf(ana, asked.length + 2);
  assert.equal(calls.length, asked.length + 2);
  // Every answer here held some of the canaries: the knowledge, the task, the document and the email.
  assert.ok(Object.values(words).every((word) => anyCanary.test(word)));
  for (const call of calls) assert.doesNotMatch(JSON.stringify(call), new RegExp(`${anyCanary.source}|${number}`), JSON.stringify(call));
  // The assistant as it names itself, and nothing else it says of itself.
  assert.ok(calls.every((call) => call.client === 'Claude' && call.clientVersion === '1.0.0'));
  // A number stays where an input takes it and it fits; anywhere else it's only a number.
  const inputs = calls.slice(asked.length - 7, asked.length - 2).map((call) => (call.asked as { input: Record<string, Shape> }).input);
  assert.deepEqual([inputs[0].lines, inputs[1].lines], [20, 'number']);
  assert.equal((inputs[2].cc as Shape[])[1], 'number');
  assert.deepEqual([inputs[3].to, inputs[3].subject, inputs[3].text], [['number'], 'number', 'number']);
  // A text where a list goes, a list where a text goes and an object where a text goes are each shaped as what they are.
  assert.deepEqual([Object.keys(inputs[4].to as object), Array.isArray(inputs[4].subject), inputs[4].text], [['chars', 'words'], true, { other: 1 }]);
  assert.deepEqual(calls[5].asked, { query: 'number' });
  // And the assistant's call to an action that isn't one is the unknown action.
  assert.equal(calls[asked.length - 1].action, 'unknown');
  assert.deepEqual(calls[asked.length - 1].asked, { action: { chars: action.length, words: 1 }, input: { other: 1 } });
});

test('nothing an assistant sends makes its record fail the call: inputs named like what every object has, or nested deep, are answered as with no record', async () => {
  const off = await startServer(db, serverOptions({ assistantCalls: 'off' }));
  const full = await startServer(db, serverOptions({ assistantCalls: 'full' }));
  const errors = mock.method(console, 'error', () => {});
  try {
    // A thousand levels: far past what a record shapes or keeps as JSON, and still something every Node this runs on can send.
    const deep = (open: string, close: string) => JSON.parse(`${open.repeat(1_000)}1${close.repeat(1_000)}`);
    const asked = [
      JSON.parse('{"query":"launch","constructor":"x","toString":"x","valueOf":1,"__proto__":{"query":"x"}}'),
      { query: 'launch', input: deep('{"input":', '}') },
      { query: 'launch', space: deep('[', ']') },
    ];
    const answers = async (at: Homing) => {
      const ana = await someone(at, 'Ana');
      const claude = await assistantOf(ana, at);
      const said: unknown[] = [];
      for (const input of asked) said.push(await claude.call('search', input).catch((error: Error) => ({ error: error.message })));
      await claude.close();
      return { ana, said };
    };
    const quiet = await answers(off);
    assert.doesNotMatch(JSON.stringify(quiet.said), /Internal server error/);
    const [kept, all] = [await answers(homing), await answers(full)];
    for (const { said } of [kept, all]) assert.deepEqual(said, quiet.said);
    const calls = await callsOf(kept.ana, asked.length);
    assert.deepEqual(calls[0].asked, { query: { chars: 6, words: 1 }, other: 4 });
    const [nested, listed] = [calls[1].asked, calls[2].asked] as { query: Shape; input: Shape; space: Shape }[];
    assert.deepEqual([nested.query, listed.query], [{ chars: 6, words: 1 }, { chars: 6, words: 1 }]);
    assert.match(JSON.stringify(nested.input), /^(\{"input":){9}"too deep"\}{9}$/);
    assert.match(JSON.stringify(listed.space), /^\[{9}"too deep"\]{9}$/);
    // With everything kept, a request nested more than 100 levels deep is kept as its JSON, as text, so its row can be read back.
    const written = await callsOf(all.ana, asked.length);
    assert.deepEqual(written.map((call) => [typeof call.request, call.cutFrom]), [['object', null], ['string', null], ['string', null]]);
    assert.deepEqual([written[1].request, written[2].request], [JSON.stringify(asked[1]), JSON.stringify(asked[2])]);
  } finally {
    errors.mock.restore();
    await off.close();
    await full.close();
  }
});

test('a call whose assistant goes away before its answer is unanswered, though the tool may go on', async () => {
  const { ana, account, email } = await world();
  const claude = new Assistant(homing.url);
  await claude.connect(ana.browser);
  // Ana's mailbox answers slowly, so her assistant gives up on reading the email first, on either protocol.
  microsoft.slow(account, 1_000);
  for (const options of [undefined, takesSkills]) {
    const conversation = await claude.open(options);
    const stop = new AbortController();
    setTimeout(() => stop.abort(), 300);
    await assert.rejects(conversation.client.callTool({ name: 'read', arguments: { ref: email } }, { signal: stop.signal }), /aborted/);
    await conversation.close();
  }
  const calls = await callsOf(ana, 2);
  assert.deepEqual(calls.map((call) => [call.tool, call.outcome, call.refusal]), Array(2).fill(['read', 'unanswered', null]));
});

test('each call in a batch leaves a record of its own', async () => {
  const { ana, page } = await world();
  const claude = new Assistant(homing.url);
  await claude.connect(ana.browser);
  const response = await post(homing, claude, [callOf(1, 'search', { query: 'launch' }), callOf(2, 'read', { ref: `page:${page}` }), callOf(3, 'read', { ref: `page:${crypto.randomUUID()}` })]);
  const answered = (await response.text()).split('\n').filter((line) => line.startsWith('data: ')).map((line) => JSON.parse(line.slice(6)));
  assert.deepEqual(answered.map((one) => [one.id, Boolean(one.result?.isError)]).sort(), [[1, false], [2, false], [3, true]]);
  const calls = await callsOf(ana, 3);
  assert.deepEqual(calls.map((call) => [call.nth, call.tool, call.outcome, call.refusal, call.held]), [
    [1, 'search', 'answered', null, { knowledge: 2, sources: 0, tasks: 1, proposals: 0, documents: 1, emails: 1 }],
    [2, 'read', 'answered', null, { knowledge: 1 }],
    [3, 'read', 'refused', 'not found', {}],
  ]);
});

test('with everything kept, the record holds the inputs as given and the answer, and with nothing kept, there is no record', async () => {
  const full = await startServer(db, serverOptions({ assistantCalls: 'full' }));
  const off = await startServer(db, serverOptions({ assistantCalls: 'off' }));
  try {
    const { ana, page, words } = await world(full);
    const asked = canary();
    const claude = await assistantOf(ana, full);
    await claude.call('read', { ref: `page:${page}` });
    await claude.call('search', { query: `launch ${asked}` });
    await claude.close();
    const [read, search] = await callsOf(ana, 2);
    assert.deepEqual(read.request, { ref: `page:${page}` });
    assert.ok(read.answer!.includes(words.item), read.answer!);
    assert.deepEqual(search.request, { query: `launch ${asked}` });
    assert.ok(search.answer!.includes(words.item));

    const { ana: ben } = await world(off);
    const quiet = await assistantOf(ben, off);
    await quiet.call('read', { ref: `page:${page}` });
    await quiet.call('search', { query: 'launch' });
    await quiet.close();
    assert.equal((await admin`select from assistant_calls where private_to = ${ben.id}`).length, 0);
  } finally {
    await full.close();
    await off.close();
  }
});

test('with everything kept, a character PostgreSQL can’t keep, such as half of a pair, is kept as U+FFFD', async () => {
  const full = await startServer(db, serverOptions({ assistantCalls: 'full' }));
  try {
    const { ana } = await world(full);
    const claude = await assistantOf(ana, full);
    await claude.call('search', { query: 'launch \ud800', '\udc00 at': 'Acme\u0000' });
    await claude.close();
    const [search] = await callsOf(ana, 1);
    assert.deepEqual([search.outcome, search.request], ['answered', { query: 'launch \ufffd', '\ufffd at': 'Acme\ufffd' }]);
  } finally {
    await full.close();
  }
});

test('a record keeps so much at most: of what was asked, how large it was, and of the request and the answer, their start and how large they were', async () => {
  const full = await startServer(db, serverOptions({ assistantCalls: 'full' }));
  try {
    const { ana, acme } = await world(full);
    // A page whose one item reads as more than a record keeps of an answer: a page shows at least one item whole.
    const page = await as({ ...ana, direct: true }, async (s) => {
      const page = await createPage(s, { spaceId: acme, title: 'Venues', shared: true });
      await writeItem(s, { pageId: page, body: `The venue holds ${'æøå '.repeat(40_000)}`, shared: true });
      return page;
    });
    const claude = await assistantOf(ana, full);
    const asked = { query: Array(100).fill(Array(100).fill('x')) };
    const long = { space: `space:${acme}`, text: 'The venue holds 200 people. '.repeat(8_000) };
    await claude.call('search', asked).catch(() => {});
    await claude.call('remember', long);
    await claude.call('read', { ref: `page:${page}` });
    await claude.close();
    const [search, remember, read] = await callsOf(ana, 3);
    const bytes = (value: unknown) => Buffer.byteLength(typeof value === 'string' ? value : JSON.stringify(value));
    const shaped = Array(100).fill(Array(100).fill({ chars: 1, words: 1 }));
    assert.deepEqual([search.asked, search.cutFrom], [{ 'too large': bytes({ query: shaped }) }, null]);
    assert.ok(bytes({ query: shaped }) > keptAtMost.asked);
    // The request, cut, as the start of its JSON.
    assert.equal(typeof remember.request, 'string');
    assert.ok(JSON.stringify(long).startsWith(remember.request as string));
    assert.ok(keptAtMost.request - 4 < bytes(remember.request) && bytes(remember.request) <= keptAtMost.request);
    assert.deepEqual(remember.cutFrom, { request: bytes(long) });
    // The answer, cut where a character begins.
    assert.ok(keptAtMost.answer - 4 < bytes(read.answer) && bytes(read.answer) <= keptAtMost.answer);
    assert.ok(!read.answer!.includes('\ufffd'));
    assert.ok(read.cutFrom!.answer! > keptAtMost.answer);
    assert.deepEqual(Object.keys(read.cutFrom!), ['answer']);
  } finally {
    await full.close();
  }
});

test('the record never fails or holds up a call, when the database refuses it or never answers', async () => {
  // A database that refuses every connection, and then one that takes it and never says a word.
  const refusing = connect('postgres://homing_app:homing_app@127.0.0.1:1/homing');
  const sockets: Socket[] = [];
  const silent = createServer((socket) => void sockets.push(socket));
  await new Promise<void>((resolve) => silent.listen(0, '127.0.0.1', resolve));
  const hanging = connect(`postgres://homing_app:homing_app@127.0.0.1:${(silent.address() as { port: number }).port}/homing`);
  const errors = mock.method(console, 'error', () => {});
  try {
    for (const recordsTo of [refusing, hanging]) {
      const at = await startServer(db, serverOptions({ recordsTo }));
      try {
        const { ana } = await world(at);
        const claude = await assistantOf(ana, at);
        for (let call = 0; call < 5; call++) {
          const began = performance.now();
          const answer = await claude.call('search', { query: 'launch' });
          assert.ok(!answer.failed, answer.text);
          assert.ok(performance.now() - began < 2_000, 'answered at once');
        }
        await claude.close();
      } finally {
        await at.close();
      }
    }
    // The database that never answers ends, so the write it held fails.
    for (const socket of sockets) socket.destroy();
    await hanging.end({ timeout: 0 });
    await new Promise((resolve) => setTimeout(resolve, 50));
    // Each database's failed writes are logged once, however many there were, without anything they held.
    const logged = errors.mock.calls.map((call) => String(call.arguments[0])).filter((line) => line.startsWith('Keeping the record'));
    assert.equal(logged.length, 2, logged.join('\n'));
    for (const line of logged) assert.doesNotMatch(line, /launch|Ana/);
  } finally {
    errors.mock.restore();
    for (const socket of sockets) socket.destroy();
    silent.close();
    await refusing.end({ timeout: 0 });
    await hanging.end({ timeout: 0 });
  }
});

test('nothing going wrong in keeping the record fails a call or changes its answer: the record is dropped, which the log says by the error’s kind alone', async () => {
  // Shaping what was asked goes wrong as the call begins, or gives what can't be measured once it's answered.
  const endless: { [name: string]: Shape } = {};
  endless.again = endless;
  const homings = [
    await startServer(db, serverOptions({ assistantCalls: 'off' })),
    await startServer(db, serverOptions({ shapeCalls: () => { throw new Error(canary()); } })),
    await startServer(db, serverOptions({ shapeCalls: (tool) => ({ tool, action: null, asked: endless }) })),
  ];
  const errors = mock.method(console, 'error', () => {});
  const anas: string[] = [];
  try {
    const answers: unknown[] = [];
    for (const at of homings) {
      const ana = await someone(at, 'Ana');
      anas.push(ana.id);
      const claude = new Assistant(at.url);
      await claude.connect(ana.browser);
      const response = await post(at, claude, callOf(1, 'search', { query: 'launch' }));
      answers.push([response.status, await response.text()]);
    }
    assert.deepEqual(answers[1], answers[0]);
    assert.deepEqual(answers[2], answers[0]);
    const logged = errors.mock.calls.map((call) => String(call.arguments[0])).filter((line) => line.startsWith('Keeping the record'));
    assert.deepEqual(logged.map((line) => line.split(': ').at(-1)), ['Error', 'TypeError']);
    assert.ok(logged.every((line) => !anyCanary.test(line)));
  } finally {
    errors.mock.restore();
    for (const at of homings) await at.close();
  }
  assert.equal((await admin`select from assistant_calls where private_to = any(${anas}::uuid[])`).length, 0);
});

test('shaping a call with very many inputs takes no time to speak of: past an object’s first 200, they’re only counted', () => {
  const many = Object.fromEntries(Array.from({ length: 150_000 }, (_, n) => [`input${n}`, 'x']));
  const input = { action: 'mail.send', input: { subject: 'Hello', ...many }, ...many };
  const began = performance.now();
  const { asked } = askedOf('act', input);
  const ms = performance.now() - began;
  assert.ok(ms < 500, `${Math.round(ms)} ms`);
  assert.deepEqual(asked, { action: 'mail.send', input: { subject: { chars: 5, words: 1 }, other: 150_000 }, other: 150_000 });
});

test('a record the database refuses loses only itself, not the rest of its person’s or anyone else’s', async () => {
  const [ana, cara, ben] = [await someone(homing, 'Ana'), await someone(homing, 'Cara'), await someone(homing, 'Ben')];
  const record = (who: { id: string }, nth: number, tool = 'search'): CallRecord => ({
    person: who.id, at: new Date(), session: crypto.randomUUID(), nth, client: 'Claude', clientVersion: '1.0.0', tool, action: null, spaceId: null,
    ms: 10, bytes: 100, outcome: 'answered', refusal: null, asked: {}, held: {}, request: null, answer: null, cutFrom: null,
  });
  // A tool by a name the database doesn't take, among Ana's, and alone for Cara.
  await assert.rejects(writeCalls(db, [record(ana, 1), record(ana, 2, 'Not a tool'), record(ana, 3), record(cara, 1, 'Not a tool'), record(ben, 1)]), (error: { code?: string; dropped?: number }) => {
    assert.deepEqual([error.code, error.dropped], ['23514', 2]);
    return true;
  });
  const kept = async (who: { id: string }) => (await admin<{ nth: number }[]>`select nth from assistant_calls where private_to = ${who.id} order by nth`).map((row) => row.nth);
  assert.deepEqual([await kept(ana), await kept(cara), await kept(ben)], [[1, 3], [], [1]]);
});

test('while the database falls behind, so many records wait at most, and the oldest go, which the log says once', async () => {
  let release = () => {};
  const written: number[] = [];
  const keep = recorder(
    async (records) => {
      if (!written.length) await new Promise<void>((resolve) => (release = resolve));
      written.push(...records.map((record) => record.nth));
    },
    { most: 3 },
  );
  const errors = mock.method(console, 'error', () => {});
  try {
    for (let nth = 1; nth <= 6; nth++) keep.keep({ nth } as CallRecord);
    const said = errors.mock.calls.map((call) => String(call.arguments[0]));
    assert.equal(said.length, 1);
    assert.match(said[0], /drops the oldest/);
    release();
    await keep.settle();
    // The first was being written; of the rest, the oldest two went to make room.
    assert.deepEqual(written, [1, 4, 5, 6]);
  } finally {
    errors.mock.restore();
  }
});

test('an assistant’s session begins when it begins again with initialize, or after 10 minutes without a call', () => {
  const known = sessions();
  const claude = 'ana https://claude.ai';
  const at = (minutes: number) => Date.UTC(2027, 0, 5, 9) + minutes * 60_000;
  known.began(claude, { name: 'claude-ai', version: '1.0' }, at(0));
  const first = known.next(claude, null, at(1));
  assert.deepEqual([first.nth, known.next(claude, null, at(10)).nth, known.next(claude, null, at(19)).nth], [1, 2, 3]);
  assert.deepEqual(first.client, { name: 'claude-ai', version: '1.0' });
  // A pause of more than 10 minutes begins a new one, as does beginning again.
  const later = known.next(claude, null, at(30));
  assert.notEqual(later.session, first.session);
  assert.equal(later.nth, 1);
  known.began(claude, null, at(31));
  const again = known.next(claude, null, at(32));
  assert.notEqual(again.session, later.session);
  assert.deepEqual([again.nth, again.client], [1, { name: 'claude-ai', version: '1.0' }]);
  // Beginning again before any call keeps the session it began.
  known.began(claude, null, at(40));
  known.began(claude, null, at(41));
  assert.equal(known.next(claude, null, at(42)).nth, 1);
  // Another person's assistant, or another assistant, has sessions of its own.
  assert.equal(known.next('ben https://claude.ai', null, at(42)).nth, 1);
});

test('an assistant on the newest protocol names itself on every call, and discovering Homing again doesn’t begin a session, as initialize does', async () => {
  const { ana } = await world();
  const claude = new Assistant(homing.url);
  await claude.connect(ana.browser);
  const first = await claude.open(takesSkills);
  await first.call('search', { query: 'launch' });
  await first.close();
  // It discovers Homing again, as it does about once in two calls, which says nothing of where a conversation begins.
  const second = await claude.open(takesSkills);
  await second.call('search', { query: 'venue' });
  await second.close();
  // An assistant on an older protocol begins again with initialize.
  const older = await claude.open();
  await older.call('search', { query: 'budget' });
  await older.close();
  const calls = await callsOf(ana, 3);
  assert.deepEqual(calls.map((call) => [call.nth, call.client, call.clientVersion, call.outcome]), [[1, 'Claude', '1.0.0', 'answered'], [2, 'Claude', '1.0.0', 'answered'], [1, 'Claude', '1.0.0', 'answered']]);
  assert.deepEqual(calls[0].held, { knowledge: 2, sources: 0, tasks: 1, proposals: 0, documents: 1, emails: 1 });
  assert.equal(calls[0].session, calls[1].session);
  assert.notEqual(calls[2].session, calls[1].session);
});

test('records older than 90 days go', async () => {
  const { ana } = await world();
  const claude = await assistantOf(ana);
  await claude.call('search', { query: 'launch' });
  await claude.close();
  await callsOf(ana, 1);
  await admin`
    insert into assistant_calls (private_to, at, session, nth, tool, ms, bytes, outcome, asked, held)
    values (${ana.id}, now() - interval '91 days', 'old', 1, 'search', 10, 100, 'answered', '{}', '{}')
  `;
  const left = async () => (await admin<{ old: boolean }[]>`select at < now() - interval '90 days' as old from assistant_calls where private_to = ${ana.id}`).map((call) => call.old);
  assert.deepEqual((await left()).sort(), [false, true]);
  const stop = keepTidy(db);
  try {
    await until(async () => !(await left()).includes(true));
  } finally {
    stop();
  }
  assert.deepEqual(await left(), [false]);
  // Found by when they came, however many there are.
  await admin.begin(async (s) => {
    await s`set local enable_seqscan = off`;
    const plan = await s`explain delete from assistant_calls where at < now() - interval '90 days'`;
    assert.doesNotMatch(plan.map((row) => row['QUERY PLAN']).join('\n'), /Seq Scan/);
  });
});

test('what a call asked and was answered goes after 30 days, and the rest of its record stays', async () => {
  const ana = await someone(homing, 'Ana');
  const words = { request: { query: canary() }, answer: `Gunnar wrote ${canary()}`, cut: { answer: 300_000 } };
  for (const days of [31, 29]) {
    await admin`
      insert into assistant_calls (private_to, at, session, nth, tool, ms, bytes, outcome, asked, held, request, answer, cut_from)
      values (${ana.id}, now() - make_interval(days => ${days}), ${`${days} days`}, 1, 'search', 10, 100, 'answered', '{"query":{"chars":20,"words":1}}', '{"emails":1}', ${admin.json(words.request)}, ${words.answer}, ${admin.json(words.cut)})
    `;
  }
  const kept = async () =>
    (await admin<{ session: string; asked: unknown; held: unknown; request: unknown; answer: string | null; cutFrom: unknown }[]>`
      select session, asked, held, request, answer, cut_from from assistant_calls where private_to = ${ana.id} order by at
    `).map((call) => ({ ...call }));
  const stop = keepTidy(db);
  try {
    await until(async () => (await kept())[0].answer === null);
  } finally {
    stop();
  }
  const shape = { asked: { query: { chars: 20, words: 1 } }, held: { emails: 1 } };
  assert.deepEqual(await kept(), [
    { session: '31 days', ...shape, request: null, answer: null, cutFrom: null },
    { session: '29 days', ...shape, request: words.request, answer: words.answer, cutFrom: words.cut },
  ]);
  // Found by when they came among only the records that still have them, however many there are.
  await admin.begin(async (s) => {
    await s`set local enable_seqscan = off`;
    const plan = await s`explain update assistant_calls set request = null, answer = null, cut_from = null where at >= now() - interval '90 days' and at < now() - interval '30 days' and (request is not null or answer is not null)`;
    assert.match(plan.map((row) => row['QUERY PLAN']).join('\n'), /assistant_calls_words/);
  });
});

test('Homing won’t start with a setting for the record it doesn’t know', async () => {
  assert.equal(callRecordsFromEnvironment({}), 'shape');
  assert.equal(callRecordsFromEnvironment({ ASSISTANT_CALLS: ' full ' }), 'full');
  process.env.ASSISTANT_CALLS = 'everything';
  try {
    await assert.rejects(startServer(db, serverOptions()), /ASSISTANT_CALLS must be shape, full or off/);
  } finally {
    delete process.env.ASSISTANT_CALLS;
  }
});

// Last, once every story here is told, the canaries and the refusals among them.
test('every call Homing refuses in these stories is refused by a name, so the record can count them by kind', async () => {
  const unnamed = await admin`select tool, action, asked from assistant_calls where private_to = any(${people}::uuid[]) and refusal = 'other'`;
  assert.deepEqual([...unnamed], []);
  const [{ refused }] = await admin<{ refused: number }[]>`select count(*)::int as refused from assistant_calls where private_to = any(${people}::uuid[]) and outcome = 'refused'`;
  assert.ok(refused > 20, `${refused} refused`);
});
