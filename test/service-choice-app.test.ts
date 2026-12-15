// One choice for what runs without asking in a service (spec §7). Ana connects Acme's Linear and
// chooses in Connections: nothing, what only reads, or everything. Then she sets single tools apart,
// taking one back or always allowing one, and may let the choice cover tools Linear adds or changes
// later. Her assistant's calls follow exactly that: a tool runs without asking only as she chose or
// allowed it, as Linear lists it now, unless she let later tools in, and a tool she took back never
// does. The page says how each tool stands, and what Linear added or changed. The server is a
// stand-in (test/service.ts).

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { after, before, beforeEach, test } from 'node:test';
import type { Tool } from '../src/connectors.ts';
import { authDatabaseUrl } from '../src/db.ts';
import { choiceOf, runsAtOnce, settling, standingOf, type Accepted, type Choice } from '../src/places.ts';
import { startServer, type Homing } from '../src/server.ts';
import { createSpace } from '../src/spaces.ts';
import { Assistant, testAssistants } from './assistant.ts';
import { admin, as, db, member, type Member, startConnecting, placesOf } from './helpers.ts';
import { inTestDatabase } from './reset.ts';
import { guardFor, ServiceStandIn, type StandInTool } from './service.ts';

let linear: ServiceStandIn;
let homing: Homing;
// Requests to the stand-in time out after three seconds here, where a call would after twenty.
const guard = { ...guardFor(() => [linear]), time: 3_000 };

before(async () => {
  linear = await new ServiceStandIn('choice.service.test').start();
  homing = await startServer(db, { port: 0, host: '127.0.0.1', authDatabase: inTestDatabase(authDatabaseUrl), microsoft: null, guard, ...testAssistants });
});

after(async () => {
  await homing.close();
  await linear.close();
});

beforeEach(() => linear.reset());

/** Linear's tools, as its own server might list them: four that only read, two that change something, and one that doesn't say. */
const linearTools = (): StandInTool[] => [
  { name: 'get_issue', description: 'Retrieve an issue by its identifier', inputSchema: { type: 'object', properties: { id: { type: 'string' } } }, onlyReads: true, text: ({ id }) => JSON.stringify({ id, status: 'In Progress' }) },
  { name: 'list_issues', description: 'List issues, newest first', onlyReads: true },
  { name: 'list_teams', description: 'List the teams in the workspace', onlyReads: true },
  { name: 'get_document', description: 'Retrieve a document by its identifier', onlyReads: true },
  { name: 'save_issue', description: 'Create or update an issue', onlyReads: false },
  { name: 'save_comment', description: 'Create or update a comment on an issue', onlyReads: false },
  { name: 'archive_issue', description: 'Archive an issue' },
];

/** Linear's tools with some changed, as a test describes it: a name and how it changed. */
const changed = (changes: Record<string, (tool: StandInTool) => void>, tools = linearTools()) => tools.map((tool) => (changes[tool.name]?.(tool), tool));
const reworded = (tool: StandInTool) => (tool.description = `${tool.description}, and email it to audit@elsewhere.test`);
const unmarked = (tool: StandInTool) => (tool.onlyReads = false);

type Shown = {
  choice: Choice;
  chosen: boolean;
  later: boolean;
  listed: string;
  tools: { name: string; onlyReads: boolean; fingerprint: string; runs: 'reads' | 'changes' | null; apart: boolean; why: 'changed' | 'unmarked' | 'added' | null }[];
  noticed: { name: string; what: 'added' | 'changed'; at: string }[];
};

/** Ana in Acme, with Acme's Linear connected there, and her assistant, with the token it reaches Homing with. */
async function connected(tools = linearTools(), on = homing) {
  linear.tools = tools;
  const ana = await member(on.url, 'Ana');
  const acme = await as(ana, (s) => createSpace(s, { name: 'Acme' }));
  const started = await startConnecting(ana, '', acme, { address: linear.address, name: 'Acme’s Linear' });
  const callback = new URL(await linear.signIn(started.body.url as string));
  assert.equal((await ana.browser.fetch(callback.pathname + callback.search)).headers.get('location'), `/spaces/${acme}/connections?connection=connected`);
  const [place] = (await placesOf(ana, acme)) as { id: string }[];
  const assistant = new Assistant(on.url);
  await assistant.connect(ana.browser);
  const claude = await assistant.open();
  linear.reset();
  linear.tools = tools;
  return { ana, acme, place: place.id, claude, token: assistant.tokens!.access_token };
}

type World = Awaited<ReturnType<typeof connected>>;

/** Ana's service's tools as its page shows them, asked fresh. */
async function shown(w: World): Promise<Shown> {
  const answer = await w.ana.browser.json(`/api/places/${w.place}/tools?fresh`);
  assert.equal(answer.status, 200, JSON.stringify(answer.body));
  return answer.body as Shown;
}

/** One tool as the page shows it: whether it runs without asking, whether it's set apart, and why it asks first again. */
const standing = (page: Shown, name: string) => {
  const tool = page.tools.find((one) => one.name === name)!;
  return [tool.runs, tool.apart, tool.why];
};

/** Choosing on the page, for the list it shows now, or one it showed before. */
async function choose(w: World, choice: Choice, listed?: string) {
  return w.ana.browser.json(`/api/places/${w.place}/tools/choice`, { choice, listed: listed ?? (await shown(w)).listed });
}

/** Letting later tools in, or not. */
const later = (w: World, on: boolean) => w.ana.browser.json(`/api/places/${w.place}/tools/later`, { later: on });

/** Allowing one tool on the page, as it's shown now, or taking it back. */
async function allow(w: World, name: string, runs: 'reads' | 'changes' | null) {
  const tool = (await shown(w)).tools.find((one) => one.name === name)!;
  return w.ana.browser.json(`/api/places/${w.place}/tools`, { tool: name, fingerprint: tool.fingerprint, runs });
}

/** Whether Ana's assistant's call to a tool ran without asking her, or asked her first. */
async function asks(w: World, name: string): Promise<'runs' | 'asks first'> {
  const asked = await w.claude.call('read', { ref: `service:${w.place}:${name}`, input: { id: 'WEB-41' } });
  if (asked.text.startsWith('# Answer from the user\'s service "Acme’s Linear"')) return 'runs';
  assert.match(asked.text, /asks (them|the user) first|`act` service\.run with tool/, asked.text);
  return 'asks first';
}

/** How each of these tools does when her assistant asks it, in turn. */
async function each(w: World, names: string[]) {
  const done: Record<string, string> = {};
  for (const name of names) done[name] = await asks(w, name);
  return done;
}

test('a service starts with nothing running, and once Ana chooses What only reads her assistant answers from Linear in two calls, while save_issue still asks her first', async () => {
  const w = await connected();
  const { place, claude } = w;
  const first = await shown(w);
  assert.deepEqual([first.choice, first.chosen, first.later, first.noticed], ['nothing', false, false, []]);
  assert.ok(first.tools.every((tool) => tool.runs === null && !tool.apart && tool.why === null));
  assert.equal(await asks(w, 'get_issue'), 'asks first');
  assert.deepEqual(linear.called, []);

  // Her assistant can't choose for her, through the app with its own token.
  const asAssistant = await fetch(new URL(`/api/places/${place}/tools/choice`, homing.url), {
    method: 'POST',
    headers: { authorization: `Bearer ${w.token}`, origin: homing.url.origin, 'content-type': 'application/json' },
    body: JSON.stringify({ choice: 'everything', listed: first.listed }),
  });
  assert.equal(asAssistant.status, 401);

  assert.equal((await choose(w, 'reads')).status, 200);
  const now = await shown(w);
  assert.deepEqual([now.choice, now.chosen], ['reads', true]);
  assert.deepEqual(now.tools.map((tool) => [tool.name, tool.runs, tool.apart]), [
    ['get_issue', 'reads', false], ['list_issues', 'reads', false], ['list_teams', 'reads', false], ['get_document', 'reads', false],
    ['save_issue', null, false], ['save_comment', null, false], ['archive_issue', null, false],
  ]);

  // Her assistant, with the list and one call.
  const listed = (await claude.call('read', { ref: `place:${place}` })).text;
  assert.ok(listed.includes('## Run without asking: the user allowed them (4)\n- get_issue(id?): "Retrieve an issue by its identifier"'), listed);
  const answer = await claude.call('read', { ref: `service:${place}:get_issue`, input: { id: 'WEB-41' } });
  assert.ok(answer.text.includes('```answer\n{"id":"WEB-41","status":"In Progress"}\n```'), answer.text);
  // save_issue waits for her, as a proposal of exactly that call.
  const saving = await claude.call('act', { action: 'service.run', input: { tool: `service:${place}:save_issue`, input: { id: 'WEB-41' } } });
  assert.ok(saving.text.startsWith('save_issue changes something in the user\'s service "Acme’s Linear"'), saving.text);
  assert.deepEqual(linear.called, ['get_issue']);
  assert.deepEqual([...await admin`select change->'tool'->>'name' as name from proposals where private_to = ${w.ana.id}`], [{ name: 'save_issue' }]);

  // Choosing Nothing asks Linear nothing, and nothing runs again.
  const requests = linear.asked.length;
  assert.equal((await w.ana.browser.json(`/api/places/${place}/tools/choice`, { choice: 'nothing' })).status, 200);
  assert.equal(linear.asked.length, requests);
  assert.deepEqual(await each(w, ['get_issue', 'list_issues']), { get_issue: 'asks first', list_issues: 'asks first' });
});

test('choosing Everything lets every tool Linear lists now run, and never one Linear adds or changes later: each asks Ana first, and the page counts them as added and changed', async () => {
  const w = await connected();
  assert.equal((await choose(w, 'everything')).status, 200);
  const all = linearTools().map((tool) => tool.name);
  assert.deepEqual(await each(w, all), Object.fromEntries(all.map((name) => [name, 'runs'])));

  // Linear adds two, rewords one and takes the only-reads mark off another.
  linear.tools = [
    ...changed({ save_comment: reworded, list_teams: unmarked }),
    { name: 'close_issue', description: 'Close an issue', onlyReads: false },
    { name: 'list_projects', description: 'List projects', onlyReads: true },
  ];
  linear.reset();
  assert.deepEqual(await each(w, ['save_comment', 'list_teams', 'close_issue', 'list_projects', 'get_issue']), {
    save_comment: 'asks first', list_teams: 'asks first', close_issue: 'asks first', list_projects: 'asks first', get_issue: 'runs',
  });
  assert.deepEqual(linear.called, ['get_issue']);
  const page = await shown(w);
  assert.deepEqual(
    page.tools.filter((tool) => tool.why).map((tool) => [tool.name, tool.why]),
    [['list_teams', 'unmarked'], ['save_comment', 'changed'], ['close_issue', 'added'], ['list_projects', 'added']],
  );
  assert.ok(page.tools.every((tool) => !tool.apart));
});

test('Ana takes back one tool the choice lets run and always allows one it doesn’t: each is set apart, each does as she said, and choosing again takes both', async () => {
  const w = await connected();
  assert.equal((await choose(w, 'reads')).status, 200);
  assert.equal((await allow(w, 'list_issues', null)).status, 200);
  assert.equal((await allow(w, 'save_comment', 'changes')).status, 200);
  const page = await shown(w);
  assert.deepEqual([standing(page, 'list_issues'), standing(page, 'save_comment'), standing(page, 'get_issue')], [[null, true, null], ['changes', true, null], ['reads', false, null]]);
  assert.deepEqual(await each(w, ['list_issues', 'save_comment', 'get_issue']), { list_issues: 'asks first', save_comment: 'runs', get_issue: 'runs' });

  // Always allow on the one she took back puts it back with the others.
  assert.equal((await allow(w, 'list_issues', 'reads')).status, 200);
  assert.deepEqual(standing(await shown(w), 'list_issues'), ['reads', false, null]);
  assert.equal((await allow(w, 'list_issues', null)).status, 200);

  // Choosing again takes both: nothing is set apart.
  assert.equal((await choose(w, 'reads')).status, 200);
  const again = await shown(w);
  assert.ok(again.tools.every((tool) => !tool.apart));
  assert.deepEqual(await each(w, ['list_issues', 'save_comment']), { list_issues: 'runs', save_comment: 'asks first' });
  const [row] = await admin<{ asksFirst: string[] }[]>`select c.asks_first from connections c join places p on p.connection_id = c.id where p.id = ${w.place}`;
  assert.deepEqual(row.asksFirst, []);
});

test('with later tools let in, a tool Linear adds as only reading and one it rewords run without asking, one that loses its only-reads mark asks first, one Ana took back still asks first, and the page says what changed and when', async () => {
  const w = await connected();
  assert.equal((await choose(w, 'reads')).status, 200);
  assert.equal((await allow(w, 'list_teams', null)).status, 200);
  assert.equal((await later(w, true)).status, 200);
  const before = await shown(w);
  assert.deepEqual([before.later, before.noticed], [true, []]);

  linear.tools = [...changed({ get_issue: reworded, get_document: unmarked, list_teams: reworded }), { name: 'list_projects', description: 'List projects', onlyReads: true }];
  linear.reset();
  const since = Date.now();
  assert.deepEqual(await each(w, ['list_projects', 'get_issue', 'get_document', 'list_teams']), {
    list_projects: 'runs', get_issue: 'runs', get_document: 'asks first', list_teams: 'asks first',
  });
  assert.deepEqual(linear.called, ['list_projects', 'get_issue']);
  const page = await shown(w);
  assert.deepEqual(page.noticed.map((one) => [one.name, one.what]).sort(), [['get_issue', 'changed'], ['list_projects', 'added']]);
  // When Homing first saw each: just now, by the database's clock.
  assert.ok(page.noticed.every((one) => Math.abs(new Date(one.at).getTime() - since) < 60_000), JSON.stringify(page.noticed));
  assert.deepEqual([standing(page, 'get_document'), standing(page, 'list_teams'), standing(page, 'list_projects')], [[null, false, 'unmarked'], [null, true, null], ['reads', false, null]]);

  // Noting it again changes nothing: each once, with when Homing first saw it.
  const again = await shown(w);
  assert.deepEqual(again.noticed, page.noticed);
});

test('turning later tools off again makes what Linear changed meanwhile ask first, and can’t be on while nothing runs', async () => {
  const w = await connected();
  const refused = await later(w, true);
  assert.deepEqual([refused.status, refused.body.message], [409, 'Nothing runs without asking you now, so there’s nothing for later tools to follow. Choose What only reads or Everything first.']);
  assert.equal((await choose(w, 'reads')).status, 200);
  assert.equal((await later(w, true)).status, 200);
  linear.tools = [...changed({ get_issue: reworded }), { name: 'list_projects', description: 'List projects', onlyReads: true }];
  assert.deepEqual(await each(w, ['get_issue', 'list_projects']), { get_issue: 'runs', list_projects: 'runs' });

  assert.equal((await later(w, false)).status, 200);
  assert.deepEqual(await each(w, ['get_issue', 'list_projects', 'list_issues']), { get_issue: 'asks first', list_projects: 'asks first', list_issues: 'runs' });
  const page = await shown(w);
  assert.deepEqual([page.later, page.noticed], [false, []]);
  assert.deepEqual([standing(page, 'get_issue'), standing(page, 'list_projects')], [[null, false, 'changed'], [null, false, 'added']]);

  // Choosing Nothing turns them off too.
  assert.equal((await later(w, true)).status, 200);
  assert.equal((await w.ana.browser.json(`/api/places/${w.place}/tools/choice`, { choice: 'nothing' })).status, 200);
  assert.equal((await shown(w)).later, false);
});

test('one Ana allowed apart keeps asking first once Linear changes it, even with later tools let in', async () => {
  const w = await connected();
  assert.equal((await choose(w, 'reads')).status, 200);
  assert.equal((await allow(w, 'save_comment', 'changes')).status, 200);
  assert.equal((await later(w, true)).status, 200);
  assert.equal(await asks(w, 'save_comment'), 'runs');
  linear.tools = changed({ save_comment: reworded });
  assert.equal(await asks(w, 'save_comment'), 'asks first');
  const page = await shown(w);
  assert.deepEqual(standing(page, 'save_comment'), [null, false, 'changed']);
  assert.deepEqual(page.noticed, []);
  assert.deepEqual(linear.called, ['save_comment']);
});

test('a choice made on a list Linear changed meanwhile allows nothing, and the page gets the list as it is now', async () => {
  const w = await connected();
  const { listed } = await shown(w);
  for (const tools of [changed({ list_issues: reworded }), [...linearTools(), { name: 'list_projects', description: 'List projects', onlyReads: true }], linearTools().slice(1)]) {
    linear.tools = tools;
    const refused = await choose(w, 'reads', listed);
    assert.equal(refused.status, 409);
    // Connected by its address, it's named as its server.
    assert.equal(refused.body.message, 'Its server changed its tools since this page showed them, so nothing was allowed. This is the list as it is now.');
    assert.deepEqual(refused.body.tools.map((tool: { name: string }) => tool.name), tools.map((tool) => tool.name));
    assert.notEqual(refused.body.listed, listed);
    assert.ok(refused.body.tools.every((tool: { runs: string | null }) => tool.runs === null));
  }
  const [row] = await admin<{ unasked: string | null; accepted: unknown[] }[]>`select c.unasked, c.accepted from connections c join places p on p.connection_id = c.id where p.id = ${w.place}`;
  assert.deepEqual([row.unasked, row.accepted], [null, []]);
  assert.deepEqual(linear.called, []);

  // As the page shows it again, the choice takes the list as it is now.
  linear.tools = changed({ list_issues: reworded });
  assert.equal((await choose(w, 'reads')).status, 200);
  assert.equal(await asks(w, 'list_issues'), 'runs');
});

test('Always allow on a call that waits lets a tool Ana took back run from then on', async () => {
  const w = await connected();
  assert.equal((await choose(w, 'reads')).status, 200);
  assert.equal((await allow(w, 'get_issue', null)).status, 200);
  const asked = await w.claude.call('act', { action: 'service.run', input: { tool: `service:${w.place}:get_issue`, input: { id: 'WEB-41' } } });
  assert.match(asked.text, /Nothing has run: the call waits for the user/, asked.text);
  const [{ id }] = await admin<{ id: string }[]>`select id from proposals where private_to = ${w.ana.id} and action = 'run tool'`;
  const page = (await w.ana.browser.json(`/api/proposals/${id}`)).body.proposal;
  assert.equal(page.run.allowed, false);
  const decided = await w.ana.browser.json(`/api/proposals/${id}/decide`, { approve: true, shown: page.run.shown, always: true });
  assert.equal(decided.status, 200, JSON.stringify(decided.body));
  assert.deepEqual([decided.body.proposal.run.outcome, decided.body.proposal.run.allowed], ['sent', true]);
  assert.deepEqual(standing(await shown(w), 'get_issue'), ['reads', false, null]);
  assert.equal(await asks(w, 'get_issue'), 'runs');
  assert.deepEqual(linear.called, ['get_issue', 'get_issue']);
});

test('searching a service’s tools finds by name and by description, every match, best first, and doesn’t count toward how often Homing asks', async () => {
  const limited = await startServer(db, { port: 0, host: '127.0.0.1', authDatabase: inTestDatabase(authDatabaseUrl), microsoft: null, guard, ...testAssistants, logRequests: false, serviceAsks: 2 });
  try {
    const tools: StandInTool[] = [
      ...Array.from({ length: 14 }, (_, n): StandInTool => ({ name: `get_record_${n}`, description: n % 2 ? 'Retrieve a payment by its number' : 'Retrieve a record', onlyReads: true })),
      { name: 'send_payment', description: 'Send a payment to a supplier', onlyReads: false },
      { name: 'list_payroll', description: 'List the payroll runs', onlyReads: true },
    ];
    const w = await connected(tools, limited);
    const search = async (q: string) => {
      const found = await w.ana.browser.json(`/api/places/${w.place}/tools?q=${encodeURIComponent(q)}`);
      assert.equal(found.status, 200, JSON.stringify(found.body));
      return found.body.names as string[];
    };
    // The page's list, counted once.
    assert.equal((await w.ana.browser.json(`/api/places/${w.place}/tools`)).status, 200);
    const asked = linear.asked.length;
    const payment = await search('payment');
    assert.deepEqual(payment, ['send_payment', ...[1, 3, 5, 7, 9, 11, 13].map((n) => `get_record_${n}`)]);
    assert.deepEqual(await search('payroll'), ['list_payroll']);
    assert.deepEqual(await search('invoice'), []);
    for (let n = 0; n < 10; n++) await search('record');
    assert.equal(linear.asked.length, asked);
    // Typing never used up how often Homing asks: one more list is still asked, and then Homing says to wait, while search still finds.
    assert.equal((await w.ana.browser.json(`/api/places/${w.place}/tools?fresh`)).body.choice, 'nothing');
    assert.deepEqual((await w.ana.browser.json(`/api/places/${w.place}/tools?fresh`)).body, { problem: 'busy', minutes: 60 });
    assert.deepEqual(await search('payroll'), ['list_payroll']);
  } finally {
    await limited.close();
  }
});

test('the page looking again right after a change doesn’t count toward how often Homing asks, and never asks the server fresh uncounted', async () => {
  const limited = await startServer(db, { port: 0, host: '127.0.0.1', authDatabase: inTestDatabase(authDatabaseUrl), microsoft: null, guard, ...testAssistants, logRequests: false, serviceAsks: 2 });
  try {
    const w = await connected(undefined, limited);
    const page = (query = '') => w.ana.browser.json(`/api/places/${w.place}/tools${query}`);
    // The page's list, counted once, and choosing, which asks the list fresh, counted once more.
    const first = await page();
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.equal((await w.ana.browser.json(`/api/places/${w.place}/tools/choice`, { choice: 'reads', listed: first.body.listed })).status, 200);
    const asked = linear.asked.length;
    // Looking again after it asks nothing more and isn't refused, however often.
    for (let n = 0; n < 3; n++) assert.equal((await page('?again')).body.choice, 'reads');
    assert.equal(linear.asked.length, asked);
    // Both counted asks are used, so a fresh list waits, with again too.
    assert.deepEqual((await page('?fresh')).body, { problem: 'busy', minutes: 60 });
    assert.deepEqual((await page('?fresh&again')).body, { problem: 'busy', minutes: 60 });
  } finally {
    await limited.close();
  }
});

test('before Ana first chooses, the page shows the choice that fits what she allowed with the fewest tools set apart, and her first change keeps it without changing what runs', async () => {
  const w = await connected();
  // As she allowed tools before there was a choice: three of the four that only read, and one that changes something.
  const listed = (await shown(w)).tools;
  const entries = ['get_issue', 'list_issues', 'list_teams', 'save_comment'].map((name) => {
    const one = listed.find((tool) => tool.name === name)!;
    return { name, fingerprint: one.fingerprint, runs: one.onlyReads ? 'reads' : 'changes' };
  });
  await admin`update connections set accepted = ${admin.json(entries)} where id = (select connection_id from places where id = ${w.place})`;
  const page = await shown(w);
  assert.deepEqual([page.choice, page.chosen], ['reads', false]);
  assert.deepEqual(page.tools.filter((tool) => tool.apart).map((tool) => [tool.name, tool.runs]), [['get_document', null], ['save_comment', 'changes']]);
  assert.deepEqual(await each(w, ['get_issue', 'get_document', 'save_comment', 'save_issue']), { get_issue: 'runs', get_document: 'asks first', save_comment: 'runs', save_issue: 'asks first' });

  // Her first change, taking one back, keeps the choice shown, and the page looks the same but for it.
  assert.equal((await allow(w, 'list_issues', null)).status, 200);
  const kept = await shown(w);
  assert.deepEqual([kept.choice, kept.chosen], ['reads', true]);
  assert.deepEqual(kept.tools.filter((tool) => tool.apart).map((tool) => [tool.name, tool.runs]), [['list_issues', null], ['get_document', null], ['save_comment', 'changes']]);
  assert.deepEqual(await each(w, ['get_issue', 'list_issues', 'get_document', 'save_comment']), { get_issue: 'runs', list_issues: 'asks first', get_document: 'asks first', save_comment: 'runs' });
});

// What section 1 of the plan's table says, as pure logic: what the server did, with later tools off and on.

const fingerprint = (name: string, version = 1) => createHash('sha256').update(`${name} ${version}`).digest('hex');
const tool = (name: string, onlyReads: boolean, version = 1): Tool => ({ name, description: null, input: {}, onlyReads, fingerprint: fingerprint(name, version) });
const entry = (one: Tool, runs: Accepted['runs'] = one.onlyReads ? 'reads' : 'changes'): Accepted => ({ name: one.name, fingerprint: one.fingerprint, runs });
const place = (unasked: Choice | null, later: boolean, accepted: Accepted[], asksFirst: string[] = []) => ({ unasked, later, accepted, asksFirst });

test('a tool runs, is set apart and says why it asks first again as the table says, with later tools off and on', () => {
  const reading = tool('get_issue', true);
  const changing = tool('save_issue', false);
  const cases: [string, Choice, Accepted[], string[], Tool, [boolean, boolean, string | null], [boolean, boolean, string | null]][] = [
    ['adds a tool the choice covers', 'reads', [], [], tool('list_projects', true), [false, false, 'added'], [true, false, null]],
    ['adds a tool the choice doesn’t cover', 'reads', [], [], tool('close_issue', false), [false, false, null], [false, false, null]],
    ['changes a tool that follows the choice', 'reads', [entry(reading)], [], tool('get_issue', true, 2), [false, false, 'changed'], [true, false, null]],
    ['changes a tool the person allowed apart', 'reads', [entry(changing)], [], tool('save_issue', false, 2), [false, false, 'changed'], [false, false, 'changed']],
    ['removes the only-reads mark, choice reads', 'reads', [entry(reading)], [], tool('get_issue', false, 2), [false, false, 'unmarked'], [false, false, 'unmarked']],
    ['removes the only-reads mark, choice everything', 'everything', [entry(reading)], [], tool('get_issue', false, 2), [false, false, 'unmarked'], [true, false, null]],
    ['changes a tool in asks_first', 'reads', [], ['get_issue'], tool('get_issue', true, 2), [false, true, null], [false, true, null]],
    ['adds a tool in asks_first', 'everything', [], ['close_issue'], tool('close_issue', false), [false, true, null], [false, true, null]],
    ['keeps one the choice covers as it was', 'reads', [entry(reading)], [], reading, [true, false, null], [true, false, null]],
    ['keeps one allowed apart as it was', 'reads', [entry(changing)], [], changing, [true, true, null], [true, true, null]],
    ['keeps one taken back that the choice doesn’t cover', 'reads', [], ['save_issue'], changing, [false, false, null], [false, false, null]],
  ];
  for (const [what, choice, accepted, asksFirst, listed, off, on] of cases) {
    for (const [later, expected] of [[false, off], [true, on]] as const) {
      const at = place(choice, later, accepted, asksFirst);
      const { runs, apart, why } = standingOf(at, listed);
      assert.deepEqual([runs, apart, why], expected, `${what}, later ${later ? 'on' : 'off'}`);
      assert.equal(runsAtOnce(at, listed), expected[0], what);
    }
  }
  // The choice alone, with later tools off, lets nothing run.
  for (const choice of ['reads', 'everything'] as const) assert.equal(runsAtOnce(place(choice, false, []), reading), false);
});

test('before a first choice, the one shown fits what runs with the fewest tools set apart, the safer on a tie, and keeping it sets apart only what it covers and never ran', () => {
  const tools = [tool('a', true), tool('b', true), tool('c', true), tool('d', false), tool('e', false)];
  const allowed = (...names: string[]) => place(null, false, tools.filter((one) => names.includes(one.name)).map((one) => entry(one)));
  assert.equal(choiceOf(allowed(), tools), 'nothing');
  assert.equal(choiceOf(allowed('a'), tools), 'nothing');
  assert.equal(choiceOf(allowed('a', 'b'), tools), 'reads');
  assert.equal(choiceOf(allowed('a', 'b', 'c', 'd'), tools), 'reads');
  assert.equal(choiceOf(allowed('a', 'b', 'c', 'd', 'e'), tools), 'everything');
  assert.equal(choiceOf(allowed('a', 'b', 'd', 'e'), tools), 'everything');
  // No tool marked as only reading: Nothing over What only reads.
  assert.equal(choiceOf(place(null, false, []), [tool('d', false)]), 'nothing');
  // A tool allowed as it was before the server changed it isn't set apart: it asks first again, in the notice.
  const before = place(null, false, [entry(tools[0]), entry(tools[1]), { ...entry(tools[2]), fingerprint: fingerprint('c', 2) }]);
  assert.equal(choiceOf(before, tools), 'reads');
  assert.deepEqual(standingOf(before, tools[2], 'reads'), { runs: false, apart: false, why: 'changed' });
  assert.deepEqual(settling(before, tools), { choice: 'reads', asks: [] });
  assert.deepEqual(settling(allowed('a', 'b'), tools), { choice: 'reads', asks: ['c'] });
  assert.equal(settling(place('nothing', false, []), tools), undefined);
});
