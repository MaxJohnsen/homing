// Issue #183: Homing keeps a record of each call an assistant makes, so how assistants use it can
// be studied (spec §10). Ana works for Acme, with her work mailbox connected there. Her assistant
// asks for context, searches, reads, remembers and acts, and each call leaves a row of its own, in
// order: which tool and action, the space, how it ended, the shape of what was asked and what the
// answer held, never a word of either, unless whoever runs Homing asks for everything. The record
// never holds a call up, even when the database can't take it, and is gone after 90 days.

import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { createServer, type Socket } from 'node:net';
import { after, before, mock, test } from 'node:test';
import { callRecordsFromEnvironment, recorder, sessions, type CallRecord } from '../src/calls.ts';
import { addDocument } from '../src/documents.ts';
import { authDatabaseUrl, connect } from '../src/db.ts';
import { keepTidy } from '../src/import.ts';
import { createPage, writeItem } from '../src/knowledge.ts';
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

/**
 * Ana in Acme, with a page of knowledge, a task and a document there, and her work mailbox
 * connected there with an email from Gunnar, every word of them a canary's.
 */
async function world(at = homing) {
  const ana = await member(at.url, 'Ana');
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

/** Someone's records, oldest first, once there are so many. */
async function callsOf(who: { id: string }, count: number) {
  await until(async () => (await admin<{ n: number }[]>`select count(*)::int as n from assistant_calls where private_to = ${who.id}`)[0].n >= count);
  return admin<(CallRecord & { privateTo: string })[]>`select * from assistant_calls where private_to = ${who.id} order by at, nth`;
}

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
  // What each answer held: context the space's task and what's relevant, the page and its item, search everything
  // that matched, with the email in her mailbox and the document, and read the page's item.
  assert.deepEqual(calls.map((call) => call.held), [
    { knowledge: 2, sources: 0, tasks: 1, proposals: 0 },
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
  const claude = await assistantOf(ana);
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
  await claude.close();

  const calls = await callsOf(ana, 9);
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
  ]);
  // Of an input the tool doesn't have, only that there was one.
  assert.deepEqual(calls[7].asked, { known: { chars: 3, words: 1 }, other: 1 });
  assert.deepEqual(calls[8].asked, { proposal: 'id' });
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

test('with the shape alone, no record holds a word of what was asked or answered', async () => {
  const { ana, acme, page, email, words } = await world();
  const claude = await assistantOf(ana);
  const action = canary();
  const asked = [
    ['context', { request: `What about the launch ${canary()}?` }],
    ['context', { request: `The launch ${canary()}`, space: `space:${acme}` }],
    ['search', { query: 'launch' }],
    ['search', { query: `launch ${canary()}`, space: `space:${acme}` }],
    ['search', { query: 'launch', timeZone: canary() }],
    ['read', { ref: `page:${page}` }],
    ['read', { ref: email }],
    ['read', { ref: canary() }],
    ['remember', { space: `space:${acme}`, page: canary(), type: canary(), text: `It moves to ${canary()}`, sources: [{ reference: canary(), excerpt: `As ${canary()} says` }] }],
    ['remember', { space: `space:${acme}`, task: { title: `Call ${canary()}`, description: canary(), due: '2027-01-05' } }],
    ['act', { action: 'guidance.propose', input: { space: `space:${acme}`, change: 'add', kind: 'requirement', text: `Never tell ${canary()}`, why: canary() } }],
    ['act', { action: 'space.create', input: { name: canary(), who: 'just me' } }],
    ['act', { action: 'mailbox.list', input: { about: canary() } }],
    ['act', { action: 'mailbox.list', input: { begin: '2020-01-01' } }],
    ['act', { action, input: { [canary()]: canary() } }],
  ] as const;
  for (const [tool, input] of asked) await claude.call(tool, input);
  await claude.close();
  const calls = await callsOf(ana, asked.length);
  assert.equal(calls.length, asked.length);
  // Every answer here held some of the canaries: the knowledge, the task, the document and the email.
  assert.ok(Object.values(words).every((word) => anyCanary.test(word)));
  for (const call of calls) assert.doesNotMatch(JSON.stringify(call), anyCanary, JSON.stringify(call));
  // And the assistant's call to an action that isn't one is the unknown action.
  assert.equal(calls.at(-1)!.action, 'unknown');
  assert.deepEqual(calls.at(-1)!.asked, { action: { chars: action.length, words: 1 }, input: { other: 1 } });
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

test('an assistant’s session begins when it begins again, or after half an hour without a call', () => {
  const known = sessions();
  const claude = 'ana https://claude.ai';
  const at = (minutes: number) => Date.UTC(2027, 0, 5, 9) + minutes * 60_000;
  known.began(claude, { name: 'claude-ai', version: '1.0' }, at(0));
  const first = known.next(claude, null, at(1));
  assert.deepEqual([first.nth, known.next(claude, null, at(20)).nth, known.next(claude, null, at(49)).nth], [1, 2, 3]);
  assert.deepEqual(first.client, { name: 'claude-ai', version: '1.0' });
  // A pause of more than half an hour begins a new one, as does beginning again.
  const later = known.next(claude, null, at(80));
  assert.notEqual(later.session, first.session);
  assert.equal(later.nth, 1);
  known.began(claude, null, at(81));
  const again = known.next(claude, null, at(82));
  assert.notEqual(again.session, later.session);
  assert.deepEqual([again.nth, again.client], [1, { name: 'claude-ai', version: '1.0' }]);
  // Beginning again before any call keeps the session it began.
  known.began(claude, null, at(90));
  known.began(claude, null, at(91));
  assert.equal(known.next(claude, null, at(92)).nth, 1);
  // Another person's assistant, or another assistant, has sessions of its own.
  assert.equal(known.next('ben https://claude.ai', null, at(92)).nth, 1);
});

test('a client on the newest protocol names itself on every call, and its session begins when it discovers Homing', async () => {
  const { ana } = await world();
  const claude = await assistantOf(ana, homing, takesSkills);
  await claude.call('search', { query: 'launch' });
  await claude.call('search', { query: 'venue' });
  await claude.close();
  const calls = await callsOf(ana, 2);
  assert.deepEqual(calls.map((call) => [call.nth, call.client, call.clientVersion]), [[1, 'Claude', '1.0.0'], [2, 'Claude', '1.0.0']]);
  assert.equal(calls[0].session, calls[1].session);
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

test('every refusal Homing makes has a name, so the record can count them by kind: those still called other are listed here', async () => {
  const unnamed: string[] = [];
  const folder = new URL('../src/', import.meta.url);
  for (const file of (await readdir(folder)).filter((name) => name.endsWith('.ts'))) {
    const lines = (await readFile(new URL(file, folder), 'utf8')).split('\n');
    lines.forEach((line, index) => {
      if (/,\s*'other'\s*\)|refusal: 'other'/.test(line)) unnamed.push(`${file}:${index + 1}`);
    });
  }
  // Each place that names none yet, to name later.
  assert.deepEqual(unnamed, []);
  // And every refused answer is made the one way that names it.
  const mcp = (await readFile(new URL('mcp.ts', folder), 'utf8')).split('\n');
  const answers = mcp.flatMap((line, index) => (/isError: true/.test(line) ? [index] : []));
  const makers = mcp.flatMap((line, index) => (/^function (refusedWith|wrong)\(/.test(line) ? [index] : []));
  assert.deepEqual(answers, makers.map((index) => index + 2));
});
