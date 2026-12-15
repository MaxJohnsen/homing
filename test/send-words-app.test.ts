// How what waits to be sent reads to the person's assistant (spec §6): each kind in its own words,
// an email in Outlook's words for where its draft is, and what goes from a calendar in the
// calendar's, so the code every send shares names no system. Ana connected her work account in Acme
// and let Homing act for her; her reply to Gunnar, her forward, her invitation with a room, her
// answer and her cancellation read to Claude word for word the same, waiting and however they
// ended. Microsoft is a stand-in that keeps Microsoft's side of the rules.

import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { OutgoingEvent } from '../src/calendar.ts';
import { authDatabaseUrl } from '../src/db.ts';
import { proposeSend, sendAskedOf } from '../src/proposals.ts';
import { startServer, type Homing } from '../src/server.ts';
import { createSpace } from '../src/spaces.ts';
import { Assistant, assistants, testAssistants } from './assistant.ts';
import { admin, as, db, member, type Member, startConnecting, connectedIn } from './helpers.ts';
import { MicrosoftStandIn, type Account } from './microsoft.ts';
import { inTestDatabase } from './reset.ts';

let microsoft: MicrosoftStandIn;
let homing: Homing;
let n = 0;

before(async () => {
  microsoft = await new MicrosoftStandIn().start();
  homing = await startServer(db, {
    port: 0,
    host: '127.0.0.1',
    authDatabase: inTestDatabase(authDatabaseUrl),
    microsoft: microsoft.settings(),
    cardClients: [assistants.claude.client_id],
    ...testAssistants,
  });
});

after(async () => {
  await homing.close();
  await microsoft.close();
});

const gunnar = { name: 'Gunnar Lie', address: 'gunnar@northwind.test' };

/** Signs in on Microsoft's page starting in a space, as the app does, and comes back. */
async function signIn(who: Member, space: string, account: Account, body: Record<string, unknown> = {}) {
  const started = await startConnecting(who, 'microsoft-365', space, body);
  assert.equal(started.status, 200, JSON.stringify(started.body));
  const back = new URL(microsoft.signIn(started.body.url as string, account));
  const answer = await who.browser.fetch(back.pathname + back.search);
  assert.equal(answer.headers.get('location'), connectedIn(space, body));
}

/** Ana in Acme, her work account connected there with Homing allowed to act, an email from Gunnar in her inbox, and Claude. */
async function world() {
  const ana = await member(homing.url, 'Ana');
  const account: Account = { tenant: '7d2b1c9e-0000-4000-8000-0000000ac3e0', oid: crypto.randomUUID(), address: `ana.${++n}@acme.test`, name: 'Ana Berg' };
  const acme = await as(ana, (s) => createSpace(s, { name: 'Acme' }));
  await signIn(ana, acme, account);
  const [{ id: connection }] = await admin<{ id: string }[]>`select id from connections where person_id = ${ana.id} and account = ${account.oid} and revoked_at is null`;
  await signIn(ana, acme, account, { again: connection, act: true });
  const placeOf = async (kind: string) => (await admin<{ id: string }[]>`select id from places where connection_id = ${connection} and space_id = ${acme} and kind = ${kind} and removed_at is null`)[0].id;
  const [mailbox, calendar] = [await placeOf('mailbox'), await placeOf('calendar')];
  const budget = microsoft.deliver(account, {
    from: gunnar,
    to: [{ name: account.name, address: account.address }],
    subject: 'Northwind budget 2027',
    html: '<p>Hi Ana,</p><p>The budget for 2027 is attached.</p>',
    at: new Date('2026-12-01T09:00:00Z'),
    attachments: [{ name: 'Budget 2027.xlsx' }],
  });
  const claude = new Assistant(homing.url, assistants.claude);
  await claude.connect(ana.browser);
  const session = await claude.open();
  return { ana, acme, account, mailbox, calendar, email: `microsoft:${mailbox}:${budget}`, claude: session };
}

/** As if a send had ended so, as Homing records it for the person. */
const ended = (id: string, set: { state: string; outcome?: string; result?: string; draft?: string }) => admin.begin(async (tx) => {
  await tx`set local session_replication_role = replica`;
  await tx`update proposals set state = ${set.state}, outcome = ${set.outcome ?? null}, result = ${set.result ?? null}, draft = ${set.draft ?? null},
             decided_at = now(), outcome_at = ${set.outcome ? new Date() : null} where id = ${id}`;
});

const proposalIn = (text: string) => /proposal:([0-9a-f-]{36})/.exec(text)?.[1];

test('an email reads to Ana’s assistant as before, waiting and however it ended, in Outlook’s words for where its draft is', async () => {
  const { account, email, claude } = await world();
  const read = async (id: string) => (await claude.call('read', { ref: `proposal:${id}` })).text;

  const reply = proposalIn((await claude.call('act', { action: 'mail.reply', input: { email, text: 'Agreed.' } })).text)!;
  const waiting = await read(reply);
  assert.ok(waiting.includes(`Send a reply from ${account.address} to "Gunnar Lie" <gunnar@northwind.test>, subject "RE: Northwind budget 2027"`), waiting);
  assert.match(waiting, /Waiting for the user to send it, until [^,]+, at http[^ ]+\. Nothing has been sent; the draft is in their Drafts\./);

  const forward = proposalIn((await claude.call('act', { action: 'mail.forward', input: { email, to: ['ben@beta.test'], text: 'For you.' } })).text)!;
  assert.ok((await read(forward)).includes(`Send a forward from ${account.address} to <ben@beta.test>, subject "FW: Northwind budget 2027"`));

  await ended(reply, { state: 'approved', outcome: 'unknown' });
  assert.match(await read(reply), /but Homing couldn't tell whether it was sent, and won't try again\. Ask the user to look in their Sent Items in Outlook\./);
  await ended(forward, { state: 'rejected', draft: 'gone' });
  assert.match(await read(forward), /The user decided not to send it, on [^\n]+\. Nothing was sent, and its draft was deleted or moved in Outlook\./);
  await claude.close();
});

test('what goes from a calendar reads to Ana’s assistant as before, waiting and however it ended, and leaves nothing behind', async () => {
  const { ana, acme, account, calendar, claude } = await world();
  const read = async (id: string) => (await claude.call('read', { ref: `proposal:${id}` })).text;
  const from = account.address;
  const event = (what: OutgoingEvent['what'], more: Partial<OutgoingEvent> = {}): OutgoingEvent => ({
    what, from, personal: false, event: 'AAMkEvent', shown: 'fingerprint', subject: 'Workshop planning', start: '2027-01-12T08:00:00.000Z', end: '2027-01-12T09:00:00.000Z',
    allDay: false, days: null, zone: 'UTC', iana: 'UTC', where: null, teams: false, organizer: null, attendees: [gunnar], optional: [], rooms: [], removed: [], text: '', change: null, answer: null, link: null,
    ...more,
  });
  const propose = (held: OutgoingEvent) => as(ana, async (s) => (await proposeSend(s, { spaceId: acme, placeId: calendar, event: held })).id);

  const invitation = await propose(event('invitation', { rooms: [{ name: 'Fjord', address: 'fjord@acme.test' }] }));
  const waiting = await read(invitation);
  assert.ok(waiting.includes(`Send an invitation from ${from} to "Gunnar Lie" <gunnar@northwind.test>, for "Workshop planning", 2027-01-12 08:00 to 09:00, with the room "Fjord" <fjord@acme.test>`), waiting);
  assert.match(waiting, /Waiting for the user to send it, until [^,]+, at http[^ ]+\. Nothing has been sent\.(\n|$)/);

  const answer = await propose(event('answer', { organizer: gunnar, attendees: [], answer: 'decline', text: 'Sorry, I can’t.' }));
  assert.ok((await read(answer)).includes(`Send the user's answer, declining, to "Gunnar Lie" <gunnar@northwind.test>, for "Workshop planning", 2027-01-12 08:00 to 09:00, with a message`));
  await ended(answer, { state: 'approved', outcome: 'sent', result: `microsoft:${calendar}:AAMkEvent` });
  assert.match(await read(answer), new RegExp(`, and the answer, declining, went to its organizer\\. The event is microsoft:${calendar}:AAMkEvent, which \`read\` opens\\.`));

  const cancellation = await propose(event('cancellation'));
  assert.ok((await read(cancellation)).includes(`Send a cancellation from ${from} to "Gunnar Lie" <gunnar@northwind.test>, for "Workshop planning", 2027-01-12 08:00 to 09:00`));
  await ended(cancellation, { state: 'approved', outcome: 'sent' });
  assert.match(await read(cancellation), /, and the meeting was cancelled, and those invited were told\./);

  await ended(invitation, { state: 'approved', outcome: 'refused', result: 'Microsoft refused it' });
  assert.match(await read(invitation), /but it wasn't sent: Microsoft refused it\. Tell the user; don't propose it again unless they ask\./);
  const unknown = await propose(event('invitation'));
  await ended(unknown, { state: 'approved', outcome: 'unknown' });
  assert.match(await read(unknown), /Ask the user to look in their calendar in Outlook\./);
  const declined = await propose(event('invitation'));
  await ended(declined, { state: 'rejected' });
  assert.match(await read(declined), /The user decided not to send it, on [^\n]+\. Nothing was sent\.(\n|$)/);
  await claude.close();
});

/** The app's own words for how it ended, which hide Send on the card and the page once there are any. */
const { outcomeOf }: { outcomeOf(proposal: object): { kind: string; heading: string; detail: string } | undefined } = await import(new URL('../web/src/lib/proposals.ts', import.meta.url).href);

test('a send missing or taken over that its kind has no words for reads plainly, ended once taken over, and pressing Send sends nothing', async () => {
  const { ana, acme, account, calendar, claude } = await world();
  const held: OutgoingEvent = {
    what: 'invitation', from: account.address, personal: false, event: null, shown: 'fingerprint', subject: 'Workshop planning', start: '2027-01-12T08:00:00.000Z', end: '2027-01-12T09:00:00.000Z',
    allDay: false, days: null, zone: 'UTC', iana: 'UTC', where: null, teams: false, organizer: null, attendees: [gunnar], optional: [], rooms: [], removed: [], text: '', change: null, answer: null, link: null,
  };
  const id = await as(ana, async (s) => (await proposeSend(s, { spaceId: acme, placeId: calendar, event: held })).id);
  // Only an email is missing or taken over today; a kind that waits as nothing can be, once any send may be.
  await admin.begin(async (tx) => {
    await tx`set local session_replication_role = replica`;
    await tx`update proposals set missing_since = now() where id = ${id}`;
  });
  assert.match((await claude.call('read', { ref: `proposal:${id}` })).text, /It can't be sent: Homing couldn’t find it just now\. It waits for the user only to decline it/);
  await ended(id, { state: 'taken over', draft: 'gone' });

  const read = await claude.call('read', { ref: `proposal:${id}` });
  assert.equal(read.failed, false, read.text);
  assert.match(read.text, /Homing found on [^\n]+ that it was taken over, so it ended, and Homing sent nothing\. Don't write it again unless the user asks\./);
  const context = await claude.call('context', { request: 'What waits for me in Acme?' });
  assert.equal(context.failed, false, context.text);
  assert.ok(context.text.includes('# Acme'), context.text);

  const page = await ana.browser.json(`/api/proposals/${id}`);
  assert.equal(page.status, 200);
  const card = await claude.client.callTool({ name: 'approval', arguments: { proposal: id } });
  for (const shown of [(page.body as { proposal: object }).proposal, (card.structuredContent as { proposal: object }).proposal]) {
    assert.deepEqual(outcomeOf(shown), { kind: 'gone', heading: 'Taken over', detail: 'Homing won’t send it.' });
  }

  const onPage = await ana.browser.json(`/api/proposals/${id}/decide`, { approve: true, shown: held.shown });
  assert.equal(onPage.status, 409);
  assert.equal((onPage.body as { message: string }).message, 'It was taken over, so Homing won’t send it.');
  const onCard = await claude.client.callTool({ name: 'decide', arguments: { proposal: id, approve: true, shown: held.shown } });
  assert.ok(onCard.content.some((block) => block.type === 'text' && block.text.includes('It was taken over, so Homing won’t send it.')), JSON.stringify(onCard.content));
  assert.equal((await admin<{ state: string; outcome: string | null }[]>`select state, outcome from proposals where id = ${id}`)[0].outcome, null);
  await claude.close();
});

test('an email and an invitation can’t be changed on the card, the page or in the conversation: their owner changes them in Outlook, and a text sent with them sends nothing', async () => {
  const { ana, acme, account, calendar, email, claude } = await world();
  const reply = proposalIn((await claude.call('act', { action: 'mail.reply', input: { email, text: 'Agreed.' } })).text)!;
  const invitation = await as(ana, async (s) => (await proposeSend(s, {
    spaceId: acme,
    placeId: calendar,
    event: {
      what: 'invitation', from: account.address, personal: false, event: null, shown: 'fingerprint', subject: 'Workshop planning', start: '2027-01-12T08:00:00.000Z', end: '2027-01-12T09:00:00.000Z',
      allDay: false, days: null, zone: 'UTC', iana: 'UTC', where: null, teams: false, organizer: null, attendees: [gunnar], optional: [], rooms: [], removed: [], text: '', change: null, answer: null, link: null,
    },
  })).id);
  for (const id of [reply, invitation]) {
    const { send } = ((await claude.client.callTool({ name: 'approval', arguments: { proposal: id } })).structuredContent as { proposal: { send: { shown: string } } }).proposal;
    // The question in the conversation offers no text to change.
    assert.equal(sendAskedOf(send, 'Claude', 'UTC')?.text, undefined, id);
    const onCard = await claude.client.callTool({ name: 'decide', arguments: { proposal: id, approve: true, shown: send.shown, text: 'Changed here.' } });
    assert.ok(onCard.isError && onCard.content.some((block) => block.type === 'text' && block.text === 'This can’t be changed here, so nothing was sent.'), JSON.stringify(onCard.content));
    const onPage = await ana.browser.json(`/api/proposals/${id}/decide`, { approve: true, shown: send.shown, text: 'Changed here.' });
    assert.deepEqual([onPage.status, (onPage.body as { message: string }).message], [409, 'This can’t be changed here, so nothing was sent.']);
    assert.deepEqual((await admin<{ state: string; outcome: string | null; revised: string | null }[]>`select state, outcome, revised from proposals where id = ${id}`)[0], { state: 'open', outcome: null, revised: null });
  }
  await claude.close();
});

test('a send that holds no kind Homing knows reads as a plain line, and never fails `read` or `context`', async () => {
  const { ana, acme, account, calendar, claude } = await world();
  const id = await as(ana, async (s) => (await proposeSend(s, {
    spaceId: acme, placeId: calendar, event: {
      what: 'invitation', from: account.address, personal: false, event: null, shown: 'fingerprint', subject: 'Workshop planning', start: '2027-01-12T08:00:00.000Z', end: '2027-01-12T09:00:00.000Z',
      allDay: false, days: null, zone: 'UTC', iana: 'UTC', where: null, teams: false, organizer: null, attendees: [gunnar], optional: [], rooms: [], removed: [], text: '', change: null, answer: null, link: null,
    },
  })).id);
  // As a newer Homing might have made it: neither an email, what goes from a calendar, nor a message.
  const holds = (state: string, outcome: string | null) => admin.begin(async (tx) => {
    await tx`set local session_replication_role = replica`;
    await tx`update proposals set change = ${tx.json({ note: { text: 'Hi' } })}, state = ${state}, outcome = ${outcome}, outcome_at = ${outcome ? new Date() : null},
               decided_at = ${state === 'open' ? null : new Date()} where id = ${id}`;
  });
  for (const [state, outcome, said] of [
    ['open', null, /Waiting for the user to send it, until [^,]+, at http[^ ]+\. Nothing has been sent\./],
    ['approved', 'sent', /The user approved sending it on [^\n]+, and it was sent\./],
    ['approved', 'unknown', /Ask the user to look in the place it was sent from\./],
    ['rejected', null, /The user decided not to send it, on [^\n]+\. Nothing was sent\./],
  ] as const) {
    await holds(state, outcome);
    const read = await claude.call('read', { ref: `proposal:${id}` });
    assert.equal(read.failed, false, read.text);
    assert.ok(read.text.startsWith("Send something Homing can't show, since it holds no kind of send Homing knows\n"), read.text);
    assert.match(read.text, said);
    const context = await claude.call('context', { request: 'What waits for me in Acme?' });
    assert.equal(context.failed, false, context.text);
    assert.ok(context.text.includes('# Acme'), context.text);
  }
  await claude.close();
});
