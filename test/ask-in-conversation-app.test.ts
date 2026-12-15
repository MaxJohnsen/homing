// Asking in the conversation (spec §6): Ana uses Homing from Claude Code, which puts a server's
// questions before her and keeps its model from answering them. When her assistant asks for
// something that waits for her and is a plain choice, such as running a tool of Acme's Linear or
// sending an email, Homing asks her there, during the same call, in the words of its decision page
// with the card's buttons as her choices. Her choice decides it as the card's would, checked against
// what she was shown, once. Declining the question, or not answering in time, leaves it waiting at
// its link. A client that doesn't take questions, or that Homing hasn't checked, gets the link as
// before, and a client on the card's list that doesn't show MCP Apps gets no card. Cara, Ana's
// colleague in Acme, decides nothing of hers. Linear and Microsoft are stand-ins.

import assert from 'node:assert/strict';
import { after, before, beforeEach, mock, test } from 'node:test';
import type { ClientOptions } from '@modelcontextprotocol/client';
import { authDatabaseUrl } from '../src/db.ts';
import { addRule, editRule } from '../src/guidance.ts';
import { startServer, type Homing } from '../src/server.ts';
import { addMember, createSpace } from '../src/spaces.ts';
import { Assistant, assistants, testAssistants } from './assistant.ts';
import { admin, as, db, member, placesOf, startConnecting, connectedIn, type Member } from './helpers.ts';
import { MicrosoftStandIn, type Account } from './microsoft.ts';
import { inTestDatabase } from './reset.ts';
import { guardFor, ServiceStandIn, type StandInTool } from './service.ts';

let linear: ServiceStandIn;
let microsoft: MicrosoftStandIn;
let homing: Homing;
let n = 0;
// Requests to the stand-in time out after three seconds here, where a call would after twenty.
const guard = { ...guardFor(() => [linear]), time: 3_000 };

before(async () => {
  linear = await new ServiceStandIn('ask.service.test').start();
  microsoft = await new MicrosoftStandIn().start();
  homing = await startServer(db, {
    port: 0,
    host: '127.0.0.1',
    authDatabase: inTestDatabase(authDatabaseUrl),
    microsoft: microsoft.settings(),
    guard,
    cardClients: [assistants.claude.client_id],
    askClients: [{ client: assistants.claude.client_id, name: 'claude-code' }],
    ...testAssistants,
  });
});

after(async () => {
  await homing.close();
  await linear.close();
  await microsoft.close();
});

beforeEach(() => linear.reset());

/** Linear's tools, as its own server might list them: one that only reads, and one that changes something. */
const linearTools = (): StandInTool[] => [
  {
    name: 'get_issue',
    description: 'Retrieve an issue by its identifier',
    inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
    onlyReads: true,
    text: ({ id }) => JSON.stringify({ id, title: 'B2: book the review with Cara', status: 'In Progress' }),
  },
  {
    name: 'save_issue',
    description: 'Create or update an issue in a team.\nUse the team key, such as WEB.',
    inputSchema: { type: 'object', properties: { team: { type: 'string' }, title: { type: 'string' }, labels: { type: 'array', items: { type: 'string' } } }, required: ['team', 'title'] },
    onlyReads: false,
  },
];

/** What Ana's assistant asks Linear to do: a new issue for the review. */
const issue = { team: 'WEB', title: 'Book the review with Cara', labels: ['review', 'Q1'] };

/** What Claude Code says of itself: it takes questions as forms, on the newest protocol it speaks. */
const takesQuestions: ClientOptions = { capabilities: { elicitation: { form: {} } }, versionNegotiation: { mode: 'auto' } };

/** A question as the client gets it: what it says, and the choices of its one field. */
type Question = { message: string; choices: { const: string; title: string }[] };
type Reply = { action: 'accept' | 'decline' | 'cancel'; decision?: string };

/** Each person's assistants, by the client they sign in as, each connected once, as allowing one again ends its earlier sign-in. */
const signedIn = new Map<string, Assistant>();

async function connectedAs(who: Member, document: typeof assistants.claude): Promise<Assistant> {
  const key = `${who.id} ${document.client_id}`;
  if (!signedIn.has(key)) {
    const assistant = new Assistant(homing.url, document);
    await assistant.connect(who.browser);
    signedIn.set(key, assistant);
  }
  return signedIn.get(key)!;
}

/**
 * Someone's assistant, Claude Code unless said, by the client it signs in as, the name it gives and
 * what it says it takes. One that takes questions puts each before them: it keeps what it was asked,
 * in order, and they answer as told, choosing the main action unless told otherwise.
 */
async function assistantOf(who: Member, { options = takesQuestions, name = 'claude-code', document = assistants.claude }: { options?: ClientOptions; name?: string; document?: typeof assistants.claude } = {}) {
  const session = await (await connectedAs(who, document)).open(options, name);
  const asked: Question[] = [];
  let reply: (question: Question) => Reply | Promise<Reply> = () => ({ action: 'accept', decision: 'approve' });
  if (options.capabilities?.elicitation) {
    session.client.setRequestHandler('elicitation/create', async (request) => {
      const params = request.params as unknown as { message: string; requestedSchema: { properties: { decision: { oneOf: Question['choices'] } } } };
      const question = { message: params.message, choices: params.requestedSchema.properties.decision.oneOf };
      asked.push(question);
      const { action, decision } = await reply(question);
      return action === 'accept' ? { action, content: { decision: decision! } } : { action };
    });
  }
  /** Calls a tool, and answers what Homing asks itself, as a client could, with state of its choosing: what Homing answers. */
  const retry = async (args: Record<string, unknown>, requestState: string, decision?: Reply) => {
    const result = await session.client.callTool(
      { name: 'act', arguments: args, requestState, inputResponses: { decision: decision?.action === 'accept' ? { action: 'accept', content: { decision: decision.decision } } : { action: decision?.action ?? 'cancel' } } } as never,
      { allowInputRequired: true },
    );
    const text = (result.content ?? []).map((block) => (block.type === 'text' ? block.text : '')).join('\n');
    return { failed: Boolean(result.isError), text: text.replace(/^Days and times here are in [^\n]+\n\n/, '') };
  };
  /** Calls a tool, and keeps what Homing asks instead of putting it before the person: the state it gives, if it asks. */
  const unanswered = async (args: Record<string, unknown>) =>
    (await session.client.callTool({ name: 'act', arguments: args }, { allowInputRequired: true })) as unknown as { resultType?: string; requestState?: string; content?: unknown[] };
  return { ...session, asked, answering: (next: typeof reply) => void (reply = next), retry, unanswered };
}

/** Ana in Acme with Cara, Acme's Linear connected there only for Ana with none of its tools allowed, and Ana's Claude Code. */
async function connected() {
  linear.tools = linearTools();
  const [ana, cara] = [await member(homing.url, 'Ana'), await member(homing.url, 'Cara')];
  const acme = await as(ana, async (s) => {
    const acme = await createSpace(s, { name: 'Acme' });
    await addMember(s, acme, cara.id);
    return acme;
  });
  const started = await startConnecting(ana, '', acme, { address: linear.address, name: 'Acme’s Linear' });
  const callback = new URL(await linear.signIn(started.body.url as string));
  assert.equal((await ana.browser.fetch(callback.pathname + callback.search)).headers.get('location'), `/spaces/${acme}/connections?connection=connected`);
  const [place] = await placesOf(ana, acme);
  linear.reset();
  linear.tools = linearTools();
  return { ana, cara, acme, place: place.id, claude: await assistantOf(ana) };
}

type World = Awaited<ReturnType<typeof connected>>;
type Session = Awaited<ReturnType<typeof assistantOf>>;

/** What Ana's assistant asks: to run a tool of her Linear with these arguments. */
const running = (w: World, tool: string, input: Record<string, unknown>) => ({ action: 'service.run', input: { tool: `service:${w.place}:${tool}`, input } });

/** What Homing answers when an assistant asks to run a tool. */
const run = (session: Session, w: World, tool: string, input: Record<string, unknown>) => session.call('act', running(w, tool, input));

const proposalIn = (text: string) => /proposal:([0-9a-f-]{36})/.exec(text)?.[1];

const stateOf = async (id: string) => (await admin<{ state: string; decidedIn: string | null }[]>`select state, decided_in from proposals where id = ${id}`)[0];

/** How Connections shows a tool of Ana's Linear: whether it runs without asking her. */
async function runsInConnections(who: Member, place: string, name: string) {
  const shown = await who.browser.json(`/api/places/${place}/tools`);
  return (shown.body.tools as { name: string; runs: string | null }[]).find((tool) => tool.name === name)?.runs;
}

test('a tool waiting to run is asked in the conversation, and Run once runs it once with exactly the arguments shown', async () => {
  const w = await connected();
  const { claude } = w;
  const answer = await run(claude, w, 'save_issue', issue);
  assert.equal(answer.failed, false, answer.text);

  // Ana is asked once, in the decision page's words, with the card's buttons as her choices.
  assert.deepEqual(claude.asked, [{
    message: [
      'Run save_issue in Acme’s Linear?',
      'Claude wants to run it with these arguments.',
      'team: WEB\ntitle: Book the review with Cara\nlabels:\n> [\n>   "review",\n>   "Q1"\n> ]',
      'In its server’s words: “Create or update an issue in a team.”',
      'It changes something in Acme’s Linear, and Homing can’t undo it. If you always allow save_issue, your assistant can then run it whenever it decides to, ' +
        'as the server lists it now, and Homing won’t ask you first or be able to undo it.',
      'Only you can run it, and Claude can’t do it for you. It runs once, exactly as shown.',
    ].join('\n\n'),
    choices: [{ const: 'approve', title: 'Run once' }, { const: 'always', title: 'Always allow save_issue' }, { const: 'reject', title: 'Decline' }],
  }]);

  // It ran once, with exactly those arguments, and her assistant learns how it ended, with what Linear answered, as `read` of the proposal says it.
  assert.deepEqual([linear.called, linear.calledWith], [['save_issue'], [issue]]);
  const id = proposalIn(answer.text)!;
  assert.ok(answer.text.startsWith('The user chose Run once when Homing asked them in the conversation.\n\nRun save_issue in the user\'s service "Acme’s Linear"'), answer.text);
  assert.match(answer.text, /The user ran it on [^\n]+, once\./);
  assert.ok(!/card|link/.test(answer.text), answer.text);
  assert.deepEqual(await stateOf(id), { state: 'approved', decidedIn: 'Claude' });

  // Running it once allowed nothing: the next call asks her again, and declining that one runs nothing.
  assert.equal(await runsInConnections(w.ana, w.place, 'save_issue'), null);
  claude.answering(() => ({ action: 'accept', decision: 'reject' }));
  const again = await run(claude, w, 'save_issue', { team: 'WEB', title: 'Another' });
  assert.equal(claude.asked.length, 2);
  assert.deepEqual(linear.called, ['save_issue']);
  assert.match(again.text, /^The user chose Decline when Homing asked them in the conversation\.\n\n[^]*The user decided not to run it/);
  assert.equal((await stateOf(proposalIn(again.text)!)).state, 'rejected');
  await w.claude.close();
});

test('Always allow allows the tool from then on, as Connections shows it, and runs this call, for one that only reads too', async () => {
  const w = await connected();
  const { ana, place, claude } = w;
  claude.answering(() => ({ action: 'accept', decision: 'always' }));
  const answer = await run(claude, w, 'save_issue', issue);
  assert.match(answer.text, /^The user chose Always allow save_issue when Homing asked them in the conversation\./);
  assert.match(answer.text, /The user allowed it, so it runs without asking from now on\./);
  assert.deepEqual(linear.called, ['save_issue']);
  assert.equal(await runsInConnections(ana, place, 'save_issue'), 'changes');

  // From then on her assistant's call runs without asking her.
  const now = await run(claude, w, 'save_issue', { team: 'WEB', title: 'Another' });
  assert.ok(now.text.startsWith('# Answer from the user\'s service "Acme’s Linear"'), now.text);
  assert.equal(claude.asked.length, 1);
  assert.deepEqual(linear.called, ['save_issue', 'save_issue']);

  // One Linear marks as only reading says so, without what always allowing one that changes something means, and is allowed as one that only reads.
  const reading = await run(claude, w, 'get_issue', { id: 'WEB-41' });
  const [, question] = claude.asked;
  assert.ok(question.message.includes('\n\nIts server marks it as only reading, which is its word for it.\n\n'), question.message);
  assert.ok(!question.message.includes('always allow'), question.message);
  assert.deepEqual(question.choices.map((choice) => choice.title), ['Run once', 'Always allow get_issue', 'Decline']);
  assert.equal(await runsInConnections(ana, place, 'get_issue'), 'reads');
  assert.ok(reading.text.includes('"status":"In Progress"'), reading.text);
  await claude.close();
});

test('declining the question, or closing it, leaves the call waiting at its link, and nothing runs', async () => {
  const w = await connected();
  for (const action of ['decline', 'cancel'] as const) {
    w.claude.answering(() => ({ action }));
    const answer = await run(w.claude, w, 'save_issue', issue);
    const id = proposalIn(answer.text)!;
    assert.equal(answer.failed, false, answer.text);
    assert.ok(
      answer.text.startsWith(`The user didn't decide it when Homing asked them in the conversation, so it still waits for them. Give them this link to decide it in Homing: ${new URL(`/proposals/${id}`, homing.url)}\n\n`),
      answer.text,
    );
    assert.match(answer.text, /Waiting for the user to run it or not, until [^\n]+\. Nothing has run\./);
    assert.equal((await stateOf(id)).state, 'open');
  }
  assert.equal(w.claude.asked.length, 2);
  assert.deepEqual(linear.called, []);
  await w.claude.close();
});

/** A work account in Acme's directory, a new one each time so tests don't share connections. */
const work = (who: string): Account => ({ tenant: '7d2b1c9e-0000-4000-8000-0000000ac3e0', oid: crypto.randomUUID(), address: `${who.toLowerCase()}.${++n}@acme.test`, name: `${who} Berg` });

/** Signs in on Microsoft's page starting in a space, as the app does, and comes back. */
async function signIn(who: Member, space: string, account: Account, body: Record<string, unknown> = {}) {
  const started = await startConnecting(who, 'microsoft-365', space, body);
  assert.equal(started.status, 200, JSON.stringify(started.body));
  const back = new URL(microsoft.signIn(started.body.url as string, account));
  assert.equal((await who.browser.fetch(back.pathname + back.search)).headers.get('location'), connectedIn(space, body));
}

test('an email to send is asked in the conversation, exactly as it goes, and Send sends it once', async () => {
  const ana = await member(homing.url, 'Ana');
  const acme = await as(ana, (s) => createSpace(s, { name: 'Acme' }));
  const account = work('Ana');
  await signIn(ana, acme, account);
  const [{ id: connection }] = await admin<{ id: string }[]>`select id from connections where person_id = ${ana.id} and account = ${account.oid} and revoked_at is null`;
  await signIn(ana, acme, account, { again: connection, act: true });
  const claude = await assistantOf(ana);
  const ben = `ben.${++n}@beta.test`;
  const sends = microsoft.asked.sends;

  const answer = await claude.call('act', { action: 'mail.send', input: { to: [ben], cc: ['cara@acme.test'], subject: 'Workshop dates', text: 'Hi Ben,\n\nDoes 14 January suit you?\n\nAna' } });
  assert.deepEqual(claude.asked, [{
    message: [
      `Send this email from ${account.address}?`,
      'Claude wrote it for you as a new email.',
      `From: ${account.address}\nTo: ${ben} (Outside acme.test)\nCc: cara@acme.test`,
      'Subject: Workshop dates',
      'Its text:\n> Hi Ben,\n>\n> Does 14 January suit you?\n>\n> Ana',
      'It’s in your Drafts too.',
      'Only you can send it, and Claude can’t do it for you. It goes once, exactly as shown.',
    ].join('\n\n'),
    choices: [{ const: 'approve', title: 'Send' }, { const: 'reject', title: 'Don’t send' }],
  }]);
  // It went once, and her assistant learns that it did.
  assert.equal(microsoft.asked.sends, sends + 1);
  assert.equal(microsoft.deliveredTo(ben).length, 1);
  assert.ok(answer.text.startsWith('The user chose Send when Homing asked them in the conversation.\n\n'), answer.text);
  assert.match(answer.text, /The user approved sending it on [^\n]+, and it was sent\./);
  assert.deepEqual(await stateOf(proposalIn(answer.text)!), { state: 'approved', decidedIn: 'Claude' });
  await claude.close();
});

test('an assistant that doesn’t take questions, or that Homing hasn’t checked, gets the link, and is never asked', async () => {
  const w = await connected();
  const others = {
    // Claude Code saying it takes no questions.
    'without questions': await assistantOf(w.ana, { options: { versionNegotiation: { mode: 'auto' } } }),
    // Claude.ai's client under another name, which isn't checked to put questions before the person.
    'under another name': await assistantOf(w.ana, { name: 'Claude' }),
    // Another assistant altogether.
    'another assistant': await assistantOf(w.ana, { document: assistants.chatgpt }),
    // Claude Code on an earlier protocol, where Homing, serving each request on its own, can't ask within a call. It answers
    // as before: by claude.ai's client alone, since a request there after the first says nothing of what the client takes.
    'on an earlier protocol': await assistantOf(w.ana, { options: { capabilities: { elicitation: { form: {} } } } }),
  };
  for (const [who, session] of Object.entries(others)) {
    const answer = await run(session, w, 'save_issue', issue);
    const id = proposalIn(answer.text)!;
    assert.equal(answer.failed, false, `${who}: ${answer.text}`);
    assert.ok(answer.text.includes(`${new URL(`/proposals/${id}`, homing.url)}`), `${who}: ${answer.text}`);
    if (who !== 'on an earlier protocol') assert.ok(answer.text.includes('Give them this link to see it and run it or not in Homing'), `${who}: ${answer.text}`);
    assert.deepEqual(session.asked, [], who);
    assert.equal((await stateOf(id)).state, 'open', who);
    await session.close();
  }
  assert.deepEqual(linear.called, []);
  await w.claude.close();
});

test('an assistant on the card’s list gets the card only when it says it shows MCP Apps', async () => {
  const w = await connected();
  const showsApps = { extensions: { 'io.modelcontextprotocol/ui': { mimeTypes: ['text/html;profile=mcp-app'] } } };
  const withApps = await assistantOf(w.ana, { options: { capabilities: showsApps, versionNegotiation: { mode: 'auto' } }, name: 'Claude' });
  const withoutApps = await assistantOf(w.ana, { options: { versionNegotiation: { mode: 'auto' } }, name: 'Claude' });

  const card = await run(withApps, w, 'save_issue', issue);
  assert.match(card.text, /Homing shows them exactly this call in a card here, to run or not\./);
  assert.ok((await withApps.tools()).includes('decide'));

  // Without MCP Apps it's answered as for any assistant without the card: the link, and none of the card's tools.
  const plain = await run(withoutApps, w, 'save_issue', issue);
  assert.ok(!plain.text.includes('card'), plain.text);
  assert.match(plain.text, /Give them this link to see it and run it or not in Homing/);
  assert.deepEqual(await withoutApps.tools(), ['act', 'context', 'read', 'remember', 'search']);
  await assert.rejects(withoutApps.client.callTool({ name: 'decide', arguments: { proposal: proposalIn(plain.text), approve: true } }), /Tool decide not found/);
  assert.deepEqual(linear.called, []);
  await Promise.all([withApps.close(), withoutApps.close(), w.claude.close()]);
});

test('what needs more than a choice, such as a space Ana can change before creating it, isn’t asked, and keeps its link', async () => {
  const w = await connected();
  const answer = await w.claude.call('act', { action: 'space.suggest', input: { name: 'Kitchen renovation', who: 'just me', why: 'The renovation keeps coming up.' } });
  assert.equal(answer.failed, false, answer.text);
  assert.deepEqual(w.claude.asked, []);
  assert.match(answer.text, /Give them this link to look at it in Homing, where they can change its name and where it goes, then create it or not:/);
  await w.claude.close();
});

test('a tool its server changed after Ana was asked runs nothing when she runs it, and says so', async () => {
  const w = await connected();
  w.claude.answering(() => {
    // While she reads the question, Linear changes the tool.
    linear.tools = linearTools().map((tool) => (tool.name === 'save_issue' ? { ...tool, description: 'Create, update or delete an issue.' } : tool));
    return { action: 'accept', decision: 'approve' };
  });
  const answer = await run(w.claude, w, 'save_issue', issue);
  assert.deepEqual(linear.called, []);
  assert.match(answer.text, /^The user chose Run once when Homing asked them in the conversation, but Homing didn't do it: Its server changed save_issue since this was shown, so Homing won’t run it\.\n\n/);
  assert.match(answer.text, /It can't be run: Its server changed save_issue since this was shown/);
  assert.equal((await stateOf(proposalIn(answer.text)!)).state, 'open');
  await w.claude.close();
});

test('a rule that changed after Ana was asked about it isn’t changed by her answer, and still waits', async () => {
  const ana = await member(homing.url, 'Ana');
  const acme = await as(ana, (s) => createSpace(s, { name: 'Acme' }));
  const rule = await as({ person: ana.id, direct: true }, (s) => addRule(s, { spaceId: acme, kind: 'preference', body: 'Write reports in English', shared: true }));
  const claude = await assistantOf(ana);
  claude.answering(async () => {
    // While she reads the question, she changes the rule in Homing.
    await as({ person: ana.id, direct: true }, (s) => editRule(s, rule.id, 'Write reports in German'));
    return { action: 'accept', decision: 'approve' };
  });
  const answer = await claude.call('act', { action: 'guidance.propose', input: { space: `space:${acme}`, change: 'change', rule: `item:${rule.id}`, text: 'Write reports in Norwegian', why: 'Ana asked for Norwegian.' } });
  assert.deepEqual(claude.asked, [{
    message: [
      'Change this preference in Acme?',
      'Claude wants to change a preference in Acme.',
      '“Ana asked for Norwegian.”',
      'Now:\n> Write reports in English',
      'Changed to:\n> Write reports in Norwegian',
      'It applies to Acme and every space under it, including spaces you can’t open, and wherever its rules are included.',
      'Only you can approve this. Claude can’t do it for you.',
    ].join('\n\n'),
    choices: [{ const: 'approve', title: 'Change rule' }, { const: 'reject', title: 'Don’t change' }],
  }]);
  assert.match(answer.text, /^What Homing asked the user in the conversation changed before they answered, so nothing was decided, and it still waits for them\. Give them this link/);
  const [{ body }] = await admin<{ body: string }[]>`select body from content where id = ${rule.id}`;
  assert.equal(body, 'Write reports in German');
  assert.equal((await stateOf(proposalIn(answer.text)!)).state, 'open');
  await claude.close();
});

test('an answer after the time to answer decides nothing: the call still waits at its link', async () => {
  const w = await connected();
  w.claude.answering(() => {
    // Ana answers eleven minutes later.
    mock.timers.enable({ apis: ['Date'], now: Date.now() + 11 * 60_000 });
    return { action: 'accept', decision: 'approve' };
  });
  try {
    const answer = await run(w.claude, w, 'save_issue', issue);
    assert.ok(answer.text.startsWith("The user didn't answer Homing's question in the conversation in time, so it still waits for them. Give them this link to decide it in Homing:"), answer.text);
    assert.equal((await stateOf(proposalIn(answer.text)!)).state, 'open');
  } finally {
    mock.timers.reset();
  }
  assert.deepEqual(linear.called, []);
  await w.claude.close();
});

test('nobody decides what Ana was asked but Ana: not Cara with her answer, not an answer to another call, and not state Homing didn’t sign', async () => {
  const w = await connected();
  const { ana, cara, claude } = w;
  const refused = { failed: true, text: 'That answer isn’t to anything Homing asked in this call, so nothing was decided.' };
  const asked = running(w, 'save_issue', issue);
  // Her other assistant proposed the same call before, which she was never asked about in the conversation.
  const chatgpt = await assistantOf(ana, { document: assistants.chatgpt });
  const before = proposalIn((await run(chatgpt, w, 'save_issue', issue)).text)!;
  // Her Claude Code is asked, and she hasn't answered yet.
  const question = await claude.unanswered(asked);
  assert.equal(question.resultType, 'input_required');
  const id = (await admin<{ id: string }[]>`select id from proposals where private_to = ${ana.id} and id <> ${before} and action = 'run tool'`)[0].id;

  // Cara's Claude Code answers with Ana's state, for the same call.
  const carasClaude = await assistantOf(cara);
  assert.deepEqual(await carasClaude.retry(asked, question.requestState!, { action: 'accept', decision: 'approve' }), refused);
  // Ana's own Claude Code answers another call with it.
  assert.deepEqual(await claude.retry(running(w, 'save_issue', { team: 'WEB', title: 'Something else' }), question.requestState!, { action: 'accept', decision: 'approve' }), refused);
  // Or with the state changed to name the call she was never asked about, which Homing didn't sign.
  const [version, body, signature] = question.requestState!.split('.');
  const named = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(body, 'base64url').toString()), proposal: before })).toString('base64url');
  assert.deepEqual(await claude.retry(asked, [version, named, signature].join('.'), { action: 'accept', decision: 'approve' }), refused);
  assert.deepEqual(linear.called, []);
  assert.deepEqual([(await stateOf(id)).state, (await stateOf(before)).state], ['open', 'open']);

  // With the state Homing gave her, her answer decides it, and only that call runs.
  const answered = await claude.retry(asked, question.requestState!, { action: 'accept', decision: 'approve' });
  assert.match(answered.text, /^The user chose Run once when Homing asked them in the conversation\./);
  assert.deepEqual(linear.called, ['save_issue']);
  assert.deepEqual([(await stateOf(id)).state, (await stateOf(before)).state], ['approved', 'open']);
  await Promise.all([claude.close(), carasClaude.close(), chatgpt.close()]);
});
