// Organizing a lot of Gmail at once, within Google's minute (spec §6, §7, §8, guarantee 5). Ana lets
// Homing act in her work Gmail, and her assistant clears her inbox: it archives conversations with
// their threads and marks emails, many in one call, which Homing does in Gmail's batches, so it
// costs a fraction of Google's quota that one email at a time would. What she never reads stays as
// it is. Google gives each person only so much of its quota a minute: Homing keeps within it by its
// own count, says how long to wait when it would go past, and when Google refuses all the same,
// says how long by its count, and tells whoever runs Homing. Ben works for Beta, whose mail Ana
// never reads. Google is a stand-in that keeps Google's side of the rules, with a clock a test moves.

import assert from 'node:assert/strict';
import { after, before, describe, mock, test } from 'node:test';
import { authDatabaseUrl } from '../src/db.ts';
import { startServer, type Homing } from '../src/server.ts';
import { createSpace } from '../src/spaces.ts';
import { Assistant, testAssistants } from './assistant.ts';
import { admin, as, db, member, startConnecting, type Member } from './helpers.ts';
import { googleAccount, GoogleStandIn, type Account } from './google.ts';
import { inTestDatabase } from './reset.ts';

let google: GoogleStandIn;
let homing: Homing;

before(async () => {
  google = await new GoogleStandIn().start();
  homing = await startServer(db, { port: 0, host: '127.0.0.1', authDatabase: inTestDatabase(authDatabaseUrl), microsoft: null, google: google.settings(), ...testAssistants });
});

after(async () => {
  await homing.close();
  await google.close();
});

const gunnar = { name: 'Gunnar Lie', address: 'gunnar@northwind.test' };
const ben = { name: 'Ben Ek', address: 'ben@beta.test' };

/** Google's quota units for each call Homing makes here, as Google lists them. */
const units = { metadata: 20, thread: 40, modify: 5, bulk: 50, profile: 1 };

/** Starts signing in from a space, and Google sends the browser back: where Homing sends it next. */
async function signIn(who: Member, space: string, account: Account, body: Record<string, unknown> = {}): Promise<string> {
  const started = await startConnecting(who, 'google', space, body);
  assert.equal(started.status, 200, JSON.stringify(started.body));
  const url = new URL(google.signIn(started.body.url as string, account));
  const answer = await who.browser.fetch(url.pathname + url.search);
  assert.equal(answer.status, 302);
  return answer.headers.get('location')!;
}

/** Ana in Acme, her work Gmail connected there with Homing allowed to act, and her assistant. */
async function world() {
  const ana = await member(homing.url, 'Ana');
  const acme = await as(ana, (s) => createSpace(s, { name: 'Acme' }));
  const account = googleAccount('Ana', 'acme.test');
  await signIn(ana, acme, account);
  const [{ id: connection }] = await admin<{ id: string }[]>`select id from connections where person_id = ${ana.id} and account = ${account.sub} and revoked_at is null`;
  assert.equal(await signIn(ana, acme, account, { again: connection, act: true }), `/connections/${connection}?connection=connected`);
  const [{ id: place }] = await admin<{ id: string }[]>`select id from places where connection_id = ${connection} and space_id = ${acme} and kind = 'mailbox' and removed_at is null`;
  const assistant = new Assistant(homing.url);
  await assistant.connect(ana.browser);
  const session = await assistant.open();
  const me = { name: account.name, address: account.address };
  const act = (action: string, input: Record<string, unknown>) => session.call('act', { action, input });
  return { ana, account, me, place, session, act, ref: (id: string) => `google:${place}:${id}` };
}

/**
 * Conversations in Ana's inbox, each Gunnar's email and his reply a day later, the first on 1 November
 * 2026, an hour apart: each one's ids, oldest first.
 */
function conversations(account: Account, count: number, { from = 0 } = {}) {
  const me = { name: account.name, address: account.address };
  return Array.from({ length: count }, (_, n) => {
    const at = Date.UTC(2026, 10, 1) + (from + n) * 60 * 60_000;
    const first = google.deliver(account, { from: gunnar, to: [me], subject: `Order ${from + n}`, html: '<p>Confirmed.</p>', at: new Date(at) });
    const reply = google.deliver(account, { from: gunnar, to: [me], subject: `Re: Order ${from + n}`, html: '<p>Shipped.</p>', at: new Date(at + 24 * 60 * 60_000), thread: first });
    return { first, reply };
  });
}

/** An email's labels in Gmail now, by name, sorted, without those a new email has that a move leaves as they are. */
const labelsOf = (account: Account, id: string, besides = ['UNREAD', 'CATEGORY_PERSONAL']) =>
  google.email(account, id)!.labelNames.filter((name) => !besides.includes(name)).sort();

/** What an answer says of each email, below its first line. */
const linesOf = (text: string) => text.split('\n').slice(1);

/** What Google was asked meanwhile for an account: its requests, a batch counting as one, its calls, each in a batch on its own, and their units. */
async function counting<T>(account: Account, work: () => Promise<T>) {
  const [requests, calls, spent] = [google.asked.requests, google.callsOf(account).length, google.unitsSpent(account)];
  const result = await work();
  return { result, requests: google.asked.requests - requests, calls: google.callsOf(account).slice(calls), units: google.unitsSpent(account) - spent };
}

/** The ids of the emails Homing recorded acting on in a place, sorted. */
const actedOn = async (place: string) =>
  (await admin<{ item: string }[]>`select item from connection_uses where place_id = ${place} and operation like 'mail.%' and item is not null`).map((use) => use.item).sort();

describe('many emails at once', () => {
  test('archiving thirty conversations her inbox showed, with their threads, moves all sixty emails in three requests, each answered as one at a time', async () => {
    const { account, place, session, act, ref } = await world();
    const inbox = conversations(account, 30);
    // A list of her inbox shows each conversation by its newest email.
    assert.ok(!(await session.call('search', { in: 'inbox' })).failed);
    const archived = await counting(account, () => act('mail.move', { emails: inbox.map(({ reply }) => ref(reply)), to: 'archive', thread: true }));
    assert.ok(!archived.result.failed, archived.result.text);
    assert.deepEqual(linesOf(archived.result.text), inbox.map(({ reply }) => `- ${ref(reply)}: moved to "Archive", with 1 more of its conversation from "Inbox".`));
    assert.ok(inbox.every(({ first, reply }) => labelsOf(account, first).length === 0 && labelsOf(account, reply).length === 0));
    // Each conversation's thread once, fresh, in one batch, which places every email of it, then one change of all sixty, and her address for the links.
    assert.equal(archived.units, 30 * units.thread + units.bulk + units.profile);
    assert.equal(archived.requests, 3);
    assert.deepEqual(archived.calls.filter((call) => call.startsWith('POST ')), ['POST /gmail/v1/users/me/messages/batchModify']);
    // One at a time, each thread was found by placing its email and reading its thread, and each of the sixty placed again and changed on its own.
    const oneAtATime = { units: 30 * (units.metadata + units.thread) + 60 * (units.metadata + units.modify), requests: 30 * 2 + 60 * 2 };
    assert.deepEqual(oneAtATime, { units: 3_300, requests: 180 });
    assert.ok(archived.units * 2 < oneAtATime.units);
    // Each email is recorded on its own, with her assistant.
    assert.deepEqual(await actedOn(place), inbox.flatMap(({ first, reply }) => [first, reply]).sort());
    await session.close();
  });

  test('marking ten read and flagged takes one batch to place them and one change, as one at a time would take twenty requests', async () => {
    const { account, place, session, act, ref } = await world();
    const emails = conversations(account, 10).map(({ reply }) => reply);
    const marked = await counting(account, () => act('mail.mark', { emails: emails.map(ref), read: true, flag: 'flagged' }));
    assert.ok(!marked.result.failed, marked.result.text);
    assert.deepEqual(linesOf(marked.result.text), emails.map((id) => `- ${ref(id)}: marked as read, and flagged.`));
    assert.ok(emails.every((id) => labelsOf(account, id, ['INBOX', 'CATEGORY_PERSONAL']).join() === 'STARRED'));
    assert.equal(marked.units, 10 * units.metadata + units.bulk + units.profile);
    assert.equal(marked.requests, 3);
    assert.deepEqual(await actedOn(place), [...emails].sort());
    await session.close();
  });

  test('what Ana never reads, named or in a thread, stays where it is, is counted, and its thread isn’t read', async () => {
    const { account, me, session, act, ref } = await world();
    const inbox = conversations(account, 4);
    // Ben, at Beta, answered in two of the conversations, and wrote on his own.
    const answers = [inbox[0], inbox[2]].map(({ first }) => google.deliver(account, { from: ben, to: [gunnar, me], subject: 'Re: Order', html: '<p>Count me in.</p>', at: new Date(Date.UTC(2026, 10, 20)), thread: first }));
    const bens = google.deliver(account, { from: ben, to: [me], subject: 'Beta pricing', html: '<p>Prices</p>', at: new Date(Date.UTC(2026, 10, 21)) });
    assert.ok(!(await act('mailbox.never_read', { sender: 'beta.test' })).failed);
    const before = google.callsOf(account).length;
    const archived = await act('mail.move', { emails: [...inbox.map(({ reply }) => ref(reply)), ref(bens)], to: 'archive', thread: true });
    assert.deepEqual(linesOf(archived.text), [
      `- ${ref(inbox[0].reply)}: moved to "Archive", with 1 more of its conversation from "Inbox". 1 more there is on the never-read list, so it stays.`,
      `- ${ref(inbox[1].reply)}: moved to "Archive", with 1 more of its conversation from "Inbox".`,
      `- ${ref(inbox[2].reply)}: moved to "Archive", with 1 more of its conversation from "Inbox". 1 more there is on the never-read list, so it stays.`,
      `- ${ref(inbox[3].reply)}: moved to "Archive", with 1 more of its conversation from "Inbox".`,
      `- ${ref(bens)}: That email is on the never-read list of the user's mailbox ${account.address}. Homing doesn’t reply to, forward, move or mark it. Nothing changed.`,
    ]);
    assert.ok(inbox.every(({ first, reply }) => labelsOf(account, first).length === 0 && labelsOf(account, reply).length === 0));
    assert.deepEqual([...answers, bens].map((id) => labelsOf(account, id)), [['INBOX'], ['INBOX'], ['INBOX']]);
    // Ben's answers are never asked for by their ids, and his own email's thread isn't read.
    const asked = google.callsOf(account).slice(before);
    assert.deepEqual(asked.filter((call) => answers.some((id) => call.includes(id))), []);
    assert.deepEqual(asked.filter((call) => call.includes(`/threads/${bens}`)), []);
    await session.close();
  });
});

describe('within Google’s minute', () => {
  test('a burst that would pass Google’s minute stops before Google refuses, says how long to wait, and once that passes the same call goes through, nothing moved twice', async () => {
    const { account, session, act, ref } = await world();
    const inbox = conversations(account, 100).map(({ reply }) => reply);
    const archive = (some: string[]) => act('mail.move', { emails: some.map(ref), to: 'archive', thread: true });
    // Fifty emails her assistant names without a list: each placed on its own, then its thread, then one change.
    const first = await counting(account, () => archive(inbox.slice(0, 50)));
    assert.ok(!first.result.failed, first.result.text);
    assert.equal(first.units, 50 * (units.metadata + units.thread) + units.bulk + units.profile);
    const changes = google.asked.changes;

    // Fifty more at once: placing them fits in the minute, their threads wouldn't.
    const second = await archive(inbox.slice(50));
    assert.ok(second.failed);
    const waits = linesOf(second.text).map((line) => new RegExp(`^- (\\S+): Homing has asked Google as much as Google allows for the user's mailbox ${account.address} in a minute\\. Ask again in (\\d+) seconds\\.$`).exec(line));
    assert.ok(waits.every(Boolean), second.text);
    assert.deepEqual(waits.map((wait) => wait![1]), inbox.slice(50).map(ref));
    const wait = Number(waits[0]![2]);
    assert.ok(waits.every((one) => Number(one![2]) === wait));
    // True to Google's window: what it counted in the minute and their threads would pass what it gives, and it never had to refuse.
    assert.ok(wait > 45 && wait <= 60, `${wait} seconds`);
    assert.ok(google.unitsThisMinute(account) + 50 * units.thread > google.perMinute);
    assert.equal(google.asked.overQuota, 0);
    assert.equal(google.asked.changes, changes, 'nothing changed');
    assert.ok(inbox.slice(50).every((id) => labelsOf(account, id).join() === 'INBOX'));

    // Once that wait passes, the same call goes through, each email changed once.
    google.later(wait * 1000);
    const third = await archive(inbox.slice(50));
    assert.ok(!third.failed, third.text);
    assert.ok(linesOf(third.text).every((line) => line.endsWith('moved to "Archive", with 1 more of its conversation from "Inbox".')), third.text);
    assert.equal(google.asked.changes, changes + 1);
    assert.equal(google.asked.overQuota, 0);
    await session.close();
  });

  test('Google refusing for the minute without saying for how long: the assistant is told how long by Homing’s count, and whoever runs Homing reads it once a minute', async () => {
    const { account, session, act, ref } = await world();
    const [{ reply: email }] = conversations(account, 1);
    const warned = mock.method(console, 'warn', () => {});
    try {
      const refused = /^POST \/gmail\/v1\/users\/me\/messages\/[^/]+\/modify$/;
      google.outage(account, 429, undefined, { only: refused, times: 1 });
      const tried = await act('mail.mark', { emails: [ref(email)], read: true });
      assert.ok(tried.failed);
      const said = new RegExp(`^Nothing changed\\.\\n- ${ref(email)}: Homing has asked Google as much as Google allows for the user's mailbox ${account.address} in a minute\\. Ask again in (\\d+) seconds\\.$`).exec(tried.text);
      // Until what Homing counted first in the minute, placing this email moments ago, ages out.
      assert.ok(said && Number(said[1]) >= 58 && Number(said[1]) <= 60, tried.text);
      const lines = () => warned.mock.calls.map((call) => String(call.arguments[0])).filter((line) => line.startsWith('google:'));
      assert.deepEqual(lines(), [`google: Gmail refused for quota (429 rateLimitExceeded), asked to wait ${said[1]} seconds`]);
      // Refused again within the minute, it's told again, and whoever runs Homing isn't.
      google.outage(account, 429, undefined, { only: refused, times: 1 });
      assert.ok((await act('mail.mark', { emails: [ref(email)], read: true })).failed);
      assert.equal(lines().length, 1);
      assert.deepEqual(labelsOf(account, email, ['INBOX', 'CATEGORY_PERSONAL']), ['UNREAD']);
    } finally {
      warned.mock.restore();
      google.outage(account, 0);
    }
    await session.close();
  });

  test('a bulk change Google asks Homing to wait for, or whose answer is lost, is never asked twice', async () => {
    const { account, session, act, ref } = await world();
    const emails = conversations(account, 12).map(({ reply }) => reply);
    const archive = () => act('mail.move', { emails: emails.map(ref), to: 'archive' });
    google.outage(account, 429, 1, { only: /batchModify$/, times: 1 });
    const changes = google.asked.changes;
    const waited = await archive();
    assert.deepEqual(linesOf(waited.text), emails.map((id) => `- ${ref(id)}: Google didn't answer for the user's mailbox ${account.address}. Try again later. Google asked Homing to wait 1 second, so ask again after that.`));
    assert.equal(google.asked.changes, changes + 1, 'asked once');
    assert.ok(emails.every((id) => labelsOf(account, id).join() === 'INBOX'));

    // Google makes it and the answer is lost: Homing says it didn't answer, and asks nothing again.
    google.loseAnswer(account, /batchModify$/);
    const lost = await archive();
    assert.deepEqual(linesOf(lost.text), emails.map((id) => `- ${ref(id)}: Google didn't answer for the user's mailbox ${account.address}. Try again later.`));
    assert.equal(google.asked.changes, changes + 2);
    assert.ok(emails.every((id) => labelsOf(account, id).length === 0));
    await session.close();
  });

  test('changes asked in one batch that Google asks Homing to wait for are never asked twice', async () => {
    const { account, me, session, act, ref } = await world();
    // A conversation of three in her inbox, named by its newest: three changes, each on its own, in one batch.
    const first = google.deliver(account, { from: gunnar, to: [me], subject: 'Kickoff', html: '<p>Monday?</p>', at: new Date(Date.UTC(2026, 11, 1, 9)) });
    const rest = ['<p>10:00 then.</p>', '<p>The agenda.</p>'].map((html, n) => google.deliver(account, { from: gunnar, to: [me], subject: 'Re: Kickoff', html, at: new Date(Date.UTC(2026, 11, 1, 10 + n)), thread: first }));
    google.outage(account, 429, 1, { only: /^POST \/batch\/gmail\/v1$/, times: 1 });
    const batches = google.asked.batches;
    const tried = await act('mail.move', { emails: [ref(rest[1])], to: 'archive', thread: true });
    const unanswered = `Google didn't answer for the user's mailbox ${account.address}. Try again later. Google asked Homing to wait 1 second, so ask again after that.`;
    assert.deepEqual(linesOf(tried.text), [`- ${ref(rest[1])}: ${unanswered} 2 more stay there: ${unanswered}`]);
    // Placing it and reading its thread took no batch; the changes, one, asked once.
    assert.equal(google.asked.batches, batches + 1, 'asked once');
    assert.deepEqual([first, ...rest].map((id) => labelsOf(account, id)), [['INBOX'], ['INBOX'], ['INBOX']]);
    await session.close();
  });
});
