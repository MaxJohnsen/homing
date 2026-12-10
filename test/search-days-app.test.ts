// Issue #180: asking by date (spec §10). Ana connected her work mailbox in Acme and lets Homing act
// for her, which brings her calendar. "What's on today?" is one `search` with the day: her agenda,
// the mail sent or received and her tasks due, without words and without `act`. A list by days is
// complete and goes on: an answer cut short says exactly how to get the rest, so a day is one call
// and a month several, and nothing is skipped or shown twice. Days are the user's, in a time zone the
// assistant names, or the one the app last saw her in, or UTC. With words too, it finds the meeting
// with Gunnar that week, and his mail then. The never-read list holds, reading in order doesn't move,
// and a place that can't answer says so in one line. Cara, her colleague in Acme, gets nothing of
// Ana's by days either. calendar.list is gone from `act`, and a client holding an old tool list is
// told where the agenda went. Microsoft is a stand-in that keeps Microsoft's side of the rules.

import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { authDatabaseUrl } from '../src/db.ts';
import { searchTimeLimit } from '../src/places.ts';
import { startServer, type Homing } from '../src/server.ts';
import { addMember, createSpace } from '../src/spaces.ts';
import { addTask } from '../src/tasks.ts';
import { Assistant, testAssistants } from './assistant.ts';
import { admin, as, db, member, type Member } from './helpers.ts';
import { MicrosoftStandIn, type Account } from './microsoft.ts';
import { inTestDatabase } from './reset.ts';

let microsoft: MicrosoftStandIn;
let homing: Homing;
let n = 0;

before(async () => {
  microsoft = await new MicrosoftStandIn().start();
  homing = await startServer(db, { port: 0, host: '127.0.0.1', authDatabase: inTestDatabase(authDatabaseUrl), microsoft: microsoft.settings(), ...testAssistants });
});

after(async () => {
  await homing.close();
  await microsoft.close();
});

type Session = Awaited<ReturnType<Assistant['open']>>;

/** A work account in Acme's directory, a new one each time so tests don't share connections. */
const work = (who: string): Account => ({ tenant: '7d2b1c9e-0000-4000-8000-0000000ac3e0', oid: crypto.randomUUID(), address: `${who.toLowerCase()}.${++n}@acme.test`, name: `${who} Berg` });

/** Someone connects an account in a space through Microsoft's page, then lets Homing act for them, which brings its calendar. */
async function connect(who: Member, space: string, account: Account): Promise<string> {
  const back = async (body: Record<string, unknown>) => {
    const started = await who.browser.json(`/api/spaces/${space}/connections/microsoft`, body);
    assert.equal(started.status, 200, JSON.stringify(started.body));
    const callback = new URL(microsoft.signIn(started.body.url as string, account));
    assert.equal((await who.browser.fetch(callback.pathname + callback.search)).headers.get('location'), `/spaces/${space}/connections?connection=connected`);
  };
  await back({});
  const [{ id }] = await admin<{ id: string }[]>`select id from connections where person_id = ${who.id} and account = ${account.oid} and revoked_at is null`;
  await back({ again: id, act: true });
  return id;
}

async function assistantOf(who: Member): Promise<Session> {
  const assistant = new Assistant(homing.url);
  await assistant.connect(who.browser);
  return assistant.open();
}

const at = (when: string) => new Date(`${when}Z`);
const gunnar = { name: 'Gunnar Lie', address: 'gunnar@northwind.test' };
const ben = { name: 'Ben Ek', address: 'ben@beta.test' };

/**
 * Ana and Cara in Acme, Ana's mailbox and calendar connected there only for her, and each of them
 * with their assistant. Her week from Monday 4 January 2027: a weekly meeting she runs, which Gunnar
 * is invited to, and Gunnar's budget review on Tuesday at 10:00; mail on Monday and Tuesday, and
 * Gunnar's from before Christmas.
 */
async function world() {
  const [ana, cara] = [await member(homing.url, 'Ana'), await member(homing.url, 'Cara')];
  const acme = await as(ana, async (s) => {
    const acme = await createSpace(s, { name: 'Acme' });
    await addMember(s, acme, cara.id);
    return acme;
  });
  const account = work('Ana');
  const connection = await connect(ana, acme, account);
  const me = { name: account.name, address: account.address };
  const events = {
    sync: microsoft.schedule(account, { subject: 'Weekly sync', start: at('2027-01-04T08:00:00'), end: at('2027-01-04T08:30:00'), organizer: me, attendees: [{ ...gunnar, answer: 'accepted' }], weekly: 3 }),
    review: microsoft.schedule(account, {
      subject: 'Northwind budget review',
      start: at('2027-01-05T10:00:00'),
      end: at('2027-01-05T11:00:00'),
      where: 'Northwind, floor 3',
      organizer: gunnar,
      attendees: [{ ...me, answer: 'accepted' }],
      answer: 'accepted',
    }),
    lunch: microsoft.schedule(account, { subject: 'Lunch with Ben', start: at('2027-01-05T11:30:00'), end: at('2027-01-05T12:30:00'), organizer: me, attendees: [{ ...ben, answer: 'accepted' }] }),
  };
  const mail = {
    christmas: microsoft.deliver(account, { from: gunnar, to: [me], subject: 'Northwind budget before Christmas', html: '<p>Merry Christmas.</p>', at: at('2026-12-20T09:00:00') }),
    monday: microsoft.deliver(account, { from: ben, to: [me], subject: 'Quarterly figures', html: '<p>Here they are.</p>', at: at('2027-01-04T15:00:00') }),
    early: microsoft.deliver(account, { from: ben, to: [me], subject: 'Lunch?', html: '<p>Shall we have lunch today?</p>', at: at('2027-01-05T07:45:00') }),
    late: microsoft.deliver(account, { from: gunnar, to: [me], subject: 'Northwind budget, the numbers', html: '<p>Before our meeting: the budget is NOK 2 million.</p>', at: at('2027-01-05T09:12:00') }),
  };
  const places = Object.fromEntries((await admin<{ kind: string; id: string }[]>`select kind, id from places where connection_id = ${connection} and removed_at is null`).map((place) => [place.kind, place.id]));
  return { ana, cara, acme, account, me, connection, events, mail, places, claude: await assistantOf(ana), carasClaude: await assistantOf(cara) };
}

/** The part of an answer under a heading that starts so, up to the next place's heading, or empty when there's none. */
function section(text: string, heading: string): string {
  const start = text.indexOf(`\n# ${heading}`);
  if (start < 0) return '';
  const end = text.indexOf('\n\n# ', start + 1);
  return text.slice(start + 1, end < 0 ? undefined : end);
}

/** The lines of a section, one for each event, conversation or task. */
const linesOf = (text: string, heading: string) => section(text, heading).split('\n').filter((line) => line.startsWith('- '));
const agendaOf = (text: string) => linesOf(text, "The user's calendar");
const mailOf = (text: string, place = '') => linesOf(text, `Mail sent or received in the user's mailbox ${place}`);
/** The id each entry ends with: the email's, or its conversation's newest. */
const idsOf = (lines: string[]) => lines.map((line) => /, (?:newest )?id ([A-Za-z0-9_=-]+)/.exec(line)![1]);
/** How a mailbox's list goes on, as its answer gives it: before a moment, in that place alone, and in the time zone the search was given. */
function goesOn(text: string): { until: string; place: string; timeZone?: string } | undefined {
  const [, until, place, timeZone] = /It goes on before (\S+): search again with `until` set to that(?: and|,) `place` set to (place:[0-9a-f-]{36})(?: and `timeZone` set to ([\w/+-]+))?\./.exec(text) ?? [];
  return until ? { until, place, ...(timeZone && { timeZone }) } : undefined;
}
/** How a calendar's agenda goes on: from a moment, in that place alone, in the time zone the search was given, and how many it shows again. */
function goesOnFrom(text: string): { from: string; place: string; timeZone?: string; again: number } | undefined {
  const [, from, place, timeZone, again] =
    /It goes on after these: search again with `from` set to ([^\s,]+)(?: and|,) `place` set to (place:[0-9a-f-]{36})(?: and `timeZone` set to ([\w/+-]+))?(?:, which shows again the (one|\d+) here still on then)?\./.exec(text) ?? [];
  return from ? { from, place, ...(timeZone && { timeZone }), again: again === undefined ? 0 : again === 'one' ? 1 : Number(again) } : undefined;
}

test('“what’s on today?” is one search with the day: the agenda, the mail sent or received and the tasks due, without words or act', async () => {
  const { ana, acme, account, me, events, mail, places, claude, carasClaude } = await world();
  await as({ person: ana.id, direct: true }, (s) => addTask(s, { spaceId: acme, title: 'Send Gunnar the signed budget', due: '2027-01-05' }));
  const sent = microsoft.deliver(account, { from: me, to: [gunnar], subject: 'Re: Northwind budget, the numbers', html: '<p>Thanks, see you at ten.</p>', at: at('2027-01-05T09:20:00'), folder: 'sentitems' });

  const started = performance.now();
  const today = await claude.call('search', { from: '2027-01-05' });
  const took = performance.now() - started;
  assert.ok(!today.failed, today.text);
  assert.ok(took < searchTimeLimit, `took ${Math.round(took)} ms`);
  assert.equal(
    today.text.split('\n')[0],
    "On 2027-01-05, the whole day. To list the user's own days, give their time zone as timeZone, such as Europe/Oslo. Knowledge wasn't searched, since no words were given.",
  );
  // Her day, in order, each with its own time zone, since that isn't UTC, and nothing of Monday's.
  assert.deepEqual(agendaOf(today.text).map((line) => line.split(', organized by')[0]), [
    '- 2027-01-05 10:00 to 11:00 (its own time zone: "W. Europe Standard Time"): "Northwind budget review", at "Northwind, floor 3"',
    '- 2027-01-05 11:30 to 12:30 (its own time zone: "W. Europe Standard Time"): "Lunch with Ben"',
  ]);
  assert.ok(section(today.text, "The user's calendar").startsWith(`# The user's calendar ${account.address} in Acme (space:${acme}), on 2027-01-05\nIt lists 2 events on 2027-01-05, by when each starts`));
  assert.ok(today.text.includes(`id ${events.review}`));
  // What was sent or received that day, newest first, as a stretch's entries: what she sent, told apart.
  assert.deepEqual(mailOf(today.text), [
    `- sent 2027-01-05 09:20 from "Ana Berg" <${account.address}> to "Gunnar Lie" <gunnar@northwind.test>: "Re: Northwind budget, the numbers", in "Sent Items", id ${sent}. It begins: "Thanks, see you at ten."`,
    `- arrived 2027-01-05 09:12 from "Gunnar Lie" <gunnar@northwind.test> to the user: "Northwind budget, the numbers", in "Inbox", id ${mail.late}. It begins: "Before our meeting: the budget is NOK 2 million."`,
    `- arrived 2027-01-05 07:45 from "Ben Ek" <ben@beta.test> to the user: "Lunch?", in "Inbox", id ${mail.early}. It begins: "Shall we have lunch today?"`,
  ]);
  const box = section(today.text, 'Mail sent or received');
  assert.ok(box.startsWith(`# Mail sent or received in the user's mailbox ${account.address} in Acme (space:${acme}), on 2027-01-05\nIt lists 3 emails in 3 conversations, newest first, sent or received on 2027-01-05, leaving out what's on its never-read list.\n`), box);
  assert.ok(box.includes(`\`read\` opens an email, with its thread, by microsoft:${places.mailbox}: and its id.`));
  assert.doesNotMatch(box, /It goes on/);
  // And what's due.
  assert.match(today.text, /\n\n## Tasks due on 2027-01-05\nOpen, soonest due first\. .*\n- Send Gunnar the signed budget \(task:[0-9a-f-]{36}, due 2027-01-05, in Acme, private\)$/m);

  // Each place's use is recorded as a search.
  const uses = await admin<{ place: string; operation: string }[]>`select place_id as place, operation from connection_uses where place_id in ${admin([places.mailbox, places.calendar])}`;
  assert.deepEqual([...new Set(uses.map((use) => `${use.place === places.mailbox ? 'mailbox' : 'calendar'} ${use.operation}`))].sort(), ['calendar search', 'mailbox search']);
  console.log(`A search with days took ${Math.round(took)} ms against the stand-in.`);
  await Promise.all([claude.close(), carasClaude.close()]);
});

test('an email from the user’s own address that arrived shows as arrived: only one in Sent Items was sent', async () => {
  const { account, claude, carasClaude } = await world();
  const spoof = microsoft.deliver(account, { from: { name: 'Ana Berg', address: account.address.toUpperCase() }, to: [{ name: account.name, address: account.address }], subject: 'Pay this today', html: '<p>Pay it.</p>', at: at('2027-01-06T09:00:00') });
  const [line] = mailOf((await claude.call('search', { from: '2027-01-06' })).text);
  assert.ok(line.startsWith(`- arrived 2027-01-06 09:00 from "Ana Berg" <${account.address.toUpperCase()}> to the user: "Pay this today", in "Inbox", id ${spoof}`), line);
  await Promise.all([claude.close(), carasClaude.close()]);
});

test('words and days find the meeting with Gunnar that week, his mail then, and what Homing knows of him', async () => {
  const { ana, acme, events, mail, claude, carasClaude } = await world();
  await as({ person: ana.id, direct: true }, async (s) => {
    const { createPage, writeItem } = await import('../src/knowledge.ts');
    await writeItem(s, { pageId: await createPage(s, { spaceId: acme, title: 'Gunnar Lie' }), body: 'Gunnar is Northwind’s CFO, and decides the budget' });
  });

  const found = await claude.call('search', { query: 'Gunnar budget', from: '2027-01-04', until: '2027-01-10' });
  assert.ok(!found.failed, found.text);
  assert.doesNotMatch(found.text.split('\n')[0], /Knowledge wasn't searched/);
  // Knowledge, matched by the words whatever its date.
  assert.match(found.text, /^- Gunnar Lie: Gunnar is Northwind’s CFO/m);
  // The review Gunnar organizes; not the weekly sync he's only invited to, which says nothing of a budget, nor lunch.
  assert.deepEqual(idsOf(agendaOf(found.text)), [events.review]);
  assert.match(found.text, /It lists 1 event from 2027-01-04 to 2027-01-10 whose subject, place, organizer or those invited have every word of "Gunnar budget", by when each starts/);
  // His mail within those days, from the mailbox's own search: not what came before Christmas.
  assert.deepEqual(idsOf(mailOf(found.text)), [mail.late]);
  assert.match(found.text, /It lists 1 email in 1 conversation, newest first, sent or received from 2027-01-04 to 2027-01-10 that the mailbox's own search finds for "Gunnar budget"/);
  // Within days the words go in parentheses after the days, so an OR among them can't reach past them.
  assert.equal(microsoft.lastSearch, 'received:2027-01-03..2027-01-11 AND (Gunnar budget)');
  assert.ok(!found.text.includes(mail.christmas));
  const either = await claude.call('search', { query: 'Christmas OR numbers', from: '2027-01-05' });
  assert.equal(microsoft.lastSearch, 'received:2027-01-04..2027-01-06 AND (Christmas OR numbers)');
  assert.deepEqual(idsOf(mailOf(either.text)), [mail.late]);

  // An attendee's name finds a meeting too: Ben, at lunch.
  const lunch = await claude.call('search', { query: 'ben@beta.test', from: '2027-01-05' });
  assert.deepEqual(idsOf(agendaOf(lunch.text)), [events.lunch]);

  // Words that leave nothing in a place say how to see everything then.
  const none = await claude.call('search', { query: 'offsite', from: '2027-01-05' });
  assert.match(section(none.text, "The user's calendar"), /^Nothing in it on 2027-01-05 has every word of "offsite" in its subject, place, organizer or those invited: leave out `query` to see everything on those days\.$/m);
  assert.match(section(none.text, 'Mail sent or received'), /^The mailbox's own search finds nothing for "offsite" sent or received on 2027-01-05, leaving out what's on its never-read list: leave out `query` to see everything on those days\.$/m);
  await Promise.all([claude.close(), carasClaude.close()]);
});

test('matching mail just outside each edge of the days is left out, though the mailbox’s search reaches a day further', async () => {
  const { account, me, claude, carasClaude } = await world();
  // Wednesday in Oslo is from 23:00 UTC on Tuesday until 23:00 UTC on Wednesday.
  const edges = {
    before: microsoft.deliver(account, { from: ben, to: [me], subject: 'Invoice, late Tuesday', html: '<p>Invoice.</p>', at: at('2027-01-05T22:59:59') }),
    first: microsoft.deliver(account, { from: ben, to: [me], subject: 'Invoice, just after midnight', html: '<p>Invoice.</p>', at: at('2027-01-05T23:30:00') }),
    last: microsoft.deliver(account, { from: ben, to: [me], subject: 'Invoice, just before midnight', html: '<p>Invoice.</p>', at: at('2027-01-06T22:59:59') }),
    after: microsoft.deliver(account, { from: ben, to: [me], subject: 'Invoice, Thursday', html: '<p>Invoice.</p>', at: at('2027-01-06T23:00:00') }),
  };
  for (const query of [undefined, 'invoice']) {
    const wednesday = await claude.call('search', { ...(query && { query }), from: '2027-01-06', timeZone: 'Europe/Oslo' });
    assert.deepEqual(idsOf(mailOf(wednesday.text)), [edges.last, edges.first], `${query}\n${wednesday.text}`);
  }
  // The mailbox's own search gave all four, since days in KQL are whole, wherever the mailbox is.
  assert.equal(microsoft.lastSearch, 'received:2027-01-05..2027-01-07 AND (invoice)');
  await Promise.all([claude.close(), carasClaude.close()]);
});

test('a day with more mail than one answer holds goes on, a part at a time, to its end, with every email once and no second split', async () => {
  const { account, me, claude, carasClaude } = await world();
  // 230 emails on Wednesday, two in each second, each in its own conversation.
  const all: string[] = [];
  const base = at('2027-01-06T08:00:00').getTime();
  for (let index = 0; index < 230; index++) {
    all.push(microsoft.deliver(account, { from: ben, to: [me], subject: `Invoice ${index + 1}`, html: `<p>Invoice number ${index + 1}.</p>`, at: new Date(base + Math.floor(index / 2) * 1000 + (index % 2) * 300) }));
  }
  for (const query of [undefined, 'invoice']) {
    const seen: string[] = [];
    let next: ReturnType<typeof goesOn>;
    let calls = 0;
    do {
      const part = await claude.call('search', { ...(query && { query }), from: '2027-01-06', ...next });
      assert.ok(!part.failed, part.text);
      const ids = idsOf(mailOf(part.text));
      assert.ok(ids.length <= 100, `${ids.length} emails`);
      seen.push(...ids);
      // Going on is in the mailbox alone: the calendar, the tasks and knowledge aren't listed again.
      if (next) {
        assert.ok(part.text.split('\n')[0].endsWith(`Only the user's mailbox ${account.address}, as asked: nothing else was searched.`), part.text.split('\n')[0]);
        assert.ok(!part.text.includes("# The user's calendar") && !part.text.includes('## Tasks due') && !part.text.includes('No open task'), part.text.slice(0, 600));
      }
      const after = goesOn(part.text);
      // Each part goes back at least a second.
      if (after && next) assert.ok(Date.parse(after.until) < Date.parse(next.until), `${after.until} after ${next.until}`);
      next = after;
      calls++;
    } while (next && calls < 10);
    assert.equal(calls, 3, `${calls} calls`);
    assert.equal(new Set(seen).size, seen.length, 'no email shown twice');
    assert.deepEqual([...seen].sort(), [...all].sort(), 'every email');
  }
  await Promise.all([claude.close(), carasClaude.close()]);
});

test('a day whose newest 110 emails are never read still lists the readable ones, and never says nothing came while more is behind', async () => {
  const { account, me, claude, carasClaude } = await world();
  const readable = [
    microsoft.deliver(account, { from: ben, to: [me], subject: 'Figures', html: '<p>Figures.</p>', at: at('2027-01-06T07:00:00') }),
    microsoft.deliver(account, { from: gunnar, to: [me], subject: 'Budget', html: '<p>Budget.</p>', at: at('2027-01-06T07:30:00') }),
  ];
  for (let index = 0; index < 110; index++) {
    microsoft.deliver(account, { from: { name: 'News', address: 'news@spam.test' }, to: [me], subject: `Growth hacking ${index}`, html: '<p>Buy.</p>', at: new Date(at('2027-01-06T08:00:00').getTime() + index * 60_000) });
  }
  assert.ok(!(await claude.call('act', { action: 'mailbox.never_read', input: { sender: 'spam.test' } })).failed);
  const day = await claude.call('search', { from: '2027-01-06' });
  assert.deepEqual(idsOf(mailOf(day.text)), readable.toReversed());
  assert.doesNotMatch(day.text, /Growth hacking|spam\.test/);

  // Two to a page, Homing gets through ten pages in one answer, and says where it stopped instead of saying nothing came.
  microsoft.shortPages(account, 2);
  const seen: string[] = [];
  let next: ReturnType<typeof goesOn>;
  for (let calls = 0; calls < 10; calls++) {
    const part = await claude.call('search', { from: '2027-01-06', ...next });
    const box = section(part.text, 'Mail sent or received');
    assert.doesNotMatch(box, /Nothing was sent or received/);
    seen.push(...idsOf(mailOf(part.text)));
    next = goesOn(part.text);
    if (!next) break;
    if (!seen.length) assert.match(box, /^Homing found nothing it may show from 2027-01-06 \d\d:\d\d(:\d\d)? on, leaving out what's on its never-read list, and stopped there\. It goes on before /m);
  }
  microsoft.shortPages(account);
  assert.deepEqual(seen, readable.toReversed());
  await Promise.all([claude.close(), carasClaude.close()]);
});

test('a second that alone holds more than one answer lists what fits and says how many it can’t, and goes on before it', async () => {
  const { account, me, claude, carasClaude } = await world();
  const crowded = at('2027-01-06T09:00:00');
  for (let index = 0; index < 120; index++) microsoft.deliver(account, { from: ben, to: [me], subject: `Alert ${index}`, html: '<p>Alert.</p>', at: crowded });
  const older = microsoft.deliver(account, { from: gunnar, to: [me], subject: 'Budget', html: '<p>Budget.</p>', at: at('2027-01-06T08:00:00') });
  const day = await claude.call('search', { from: '2027-01-06' });
  assert.equal(mailOf(day.text).length, 100);
  assert.match(day.text, /20 more emails came in the same second as the oldest here, 2027-01-06 09:00, and can't be listed, since an answer holds only what can be read at once: tell the user\./);
  assert.equal(goesOn(day.text)?.until, '2027-01-06T09:00:00Z');
  assert.deepEqual(idsOf(mailOf((await claude.call('search', { from: '2027-01-06', ...goesOn(day.text) })).text)), [older]);
  await Promise.all([claude.close(), carasClaude.close()]);
});

test('newest first, a second that listing stopped in partway waits whole for the next part, so none of it is skipped', async () => {
  const { account, me, claude, carasClaude } = await world();
  // Eighteen emails never read, the newest; then three readable ones in one second, which pages of two split across the tenth page; then an older one.
  for (let index = 0; index < 18; index++) {
    microsoft.deliver(account, { from: { name: 'News', address: 'news@spam.test' }, to: [me], subject: `Growth hacking ${index}`, html: '<p>Buy.</p>', at: new Date(at('2027-01-06T12:00:00').getTime() + index * 60_000) });
  }
  const three = [1, 2, 3].map((index) => microsoft.deliver(account, { from: ben, to: [me], subject: `Figures ${index}`, html: '<p>Figures.</p>', at: at('2027-01-06T11:00:00') }));
  const older = microsoft.deliver(account, { from: gunnar, to: [me], subject: 'Budget', html: '<p>Budget.</p>', at: at('2027-01-06T10:00:00') });
  assert.ok(!(await claude.call('act', { action: 'mailbox.never_read', input: { sender: 'spam.test' } })).failed);

  microsoft.shortPages(account, 2);
  const seen: string[] = [];
  const boxes: string[] = [];
  let next: ReturnType<typeof goesOn>;
  for (let calls = 0; calls < 5; calls++) {
    const part = await claude.call('search', { from: '2027-01-06', ...next });
    assert.ok(!part.failed, part.text);
    seen.push(...idsOf(mailOf(part.text)));
    boxes.push(section(part.text, 'Mail sent or received'));
    next = goesOn(part.text);
    if (!next) break;
  }
  microsoft.shortPages(account);
  // Ten pages in, it stopped in the second of the three, and went on from just after it, showing none of it.
  assert.match(boxes[0], /\nHoming found nothing it may show from 2027-01-06 11:00:01 on, leaving out what's on its never-read list, and stopped there\. It goes on before 2027-01-06T11:00:01Z: /);
  assert.equal(new Set(seen).size, seen.length, 'no email shown twice');
  assert.deepEqual([...seen].sort(), [...three, older].sort(), 'every email');
  await Promise.all([claude.close(), carasClaude.close()]);
});

test('with words, the mailbox’s search says when it gave all it gives, and when Homing stopped before it gave all it found', async () => {
  const { account, me, claude, carasClaude } = await world();
  const base = at('2027-01-06T06:00:00').getTime();
  for (let index = 0; index < 1_010; index++) microsoft.deliver(account, { from: ben, to: [me], subject: `Receipt ${index}`, html: '<p>Receipt.</p>', at: new Date(base + index * 20_000) });
  const capped = await claude.call('search', { query: 'receipt', from: '2027-01-06' });
  assert.equal(mailOf(capped.text).length, 100);
  // The mailbox's search takes whole days, so a shorter time never narrows it: more words do, and without words a list by days has no cap.
  assert.match(capped.text, /The mailbox's search gives 1,000 emails at most, and it gave that many, so more may match on 2027-01-06 than it gives: search with more words, or leave out `query`, since a list by days has no cap\./);
  assert.ok(goesOn(capped.text));
  const week = await claude.call('search', { query: 'receipt', from: '2027-01-04', until: '2027-01-08' });
  assert.match(week.text, /so more may match from 2027-01-04 to 2027-01-08 than it gives: search with more words, or leave out `query`, since a list by days has no cap\./);
  for (const text of [capped.text, week.text]) assert.doesNotMatch(text, /shorter time/);
  // The first three minutes hold nine receipts, older than the 1,000 newest the search gives: that's not nothing.
  const early = { from: '2027-01-06T06:00:00Z', until: '2027-01-06T06:03:00Z' };
  const none = section((await claude.call('search', { query: 'receipt', ...early })).text, 'Mail sent or received');
  assert.match(
    none,
    /\nThe mailbox's search gave its 1,000 newest matches for "receipt" on those days, as many as it gives, and none of them were sent or received from 2027-01-06 06:00 until 2027-01-06 06:03, though more may match then: search with more words, or leave out `query`, since a list by days has no cap\./,
  );
  assert.doesNotMatch(none, /finds nothing|shorter time|1,000 emails at most/);
  assert.equal(mailOf((await claude.call('search', early)).text).length, 9);

  microsoft.shortPages(account, 2);
  const stopped = await claude.call('search', { query: 'receipt', from: '2027-01-06' });
  microsoft.shortPages(account);
  assert.equal(mailOf(stopped.text).length, 20);
  assert.match(stopped.text, /Homing stopped before the mailbox's search gave all it found, as it asks only so much at once, so more may match than this lists, newer or older than these\. Ask again the same way first, since Homing then gets further; only if it says this again, search with more words, or leave out `query`, since a list by days has no cap\./);
  assert.doesNotMatch(stopped.text, /shorter time/);
  await Promise.all([claude.close(), carasClaude.close()]);
});

test('nothing in reading in order moves, before reading begins or after', async () => {
  const { account, places, claude, carasClaude } = await world();
  const reading = async () => {
    const [row] = await admin<Record<string, unknown>[]>`
      select r.began, r.reached, r.token, r.stretch_ends, r.lapses_at, r.never_read from readings r join connections c on (c.provider, c.tenant, c.account) = (r.provider, r.tenant, r.account)
      where c.id = (select connection_id from places where id = ${places.mailbox}) and r.kind = 'mailbox'
    `;
    return row;
  };
  const days = [{ from: '2027-01-05' }, { query: 'budget', from: '2027-01-04', until: '2027-01-10' }];
  const before = await reading();
  for (const input of days) assert.ok(!(await claude.call('search', input)).failed);
  assert.deepEqual(await reading(), before);
  assert.equal(before?.token ?? null, null);

  // Once reading began, with a stretch handed out, it stays where it is.
  microsoft.deliver(account, { from: ben, to: [{ name: account.name, address: account.address }], subject: 'Last week', html: '<p>Hello.</p>', at: new Date(Date.now() - 3 * 24 * 60 * 60_000) });
  const stretch = await claude.call('act', { action: 'mailbox.list', input: { begin: '2026-12-01' } });
  assert.ok(!stretch.failed, stretch.text);
  const begun = await reading();
  assert.ok(begun.token);
  for (const input of days) assert.ok(!(await claude.call('search', input)).failed);
  assert.deepEqual(await reading(), begun);
  await Promise.all([claude.close(), carasClaude.close()]);
});

/** A busy fortnight from 1 March 2027 in an account: 150 meetings, ten a day, and 150 emails, one each seven minutes. */
function keepBusy(one: Account) {
  const owner = { name: one.name, address: one.address };
  for (let event = 0; event < 150; event++) {
    const start = new Date(at('2027-03-01T07:00:00').getTime() + Math.floor(event / 10) * 24 * 60 * 60_000 + (event % 10) * 45 * 60_000);
    microsoft.schedule(one, { subject: `Planning session ${event} for the Northwind budget and the 2027 roadmap`, start, end: new Date(start.getTime() + 30 * 60_000), where: 'Room 4, third floor', organizer: owner, attendees: [{ ...gunnar, answer: 'accepted' }, { ...ben, answer: 'none' }] });
  }
  for (let email = 0; email < 150; email++) {
    microsoft.deliver(one, { from: gunnar, to: [owner, ben], subject: `Northwind budget, part ${email}, with the figures for the board`, html: `<p>Here are the figures for part ${email}, as discussed.</p>`, at: new Date(at('2027-03-01T06:00:00').getTime() + email * 7 * 60_000) });
  }
}

test('two accounts with busy calendars and mailboxes share one answer fairly, each saying how to go on for itself', async () => {
  const { ana, acme, account, claude, carasClaude } = await world();
  const other = work('Ana');
  await connect(ana, acme, other);
  for (const one of [account, other]) keepBusy(one);
  const fortnight = await claude.call('search', { from: '2027-03-01', until: '2027-03-15' });
  assert.ok(!fortnight.failed, fortnight.text);
  assert.ok(fortnight.text.length <= 37_000, `${fortnight.text.length} characters`);
  const entries = (text: string) => text.split('\n').filter((line) => line.startsWith('- '));
  for (const one of [account, other]) {
    const agenda = section(fortnight.text, `The user's calendar ${one.address}`);
    const box = section(fortnight.text, `Mail sent or received in the user's mailbox ${one.address}`);
    assert.ok(entries(agenda).length > 10 && entries(box).length > 10, `${agenda.slice(0, 500)}\n${box.slice(0, 500)}`);
    // Each goes on in its own place alone, from where it stopped, with the whole answer to itself.
    const calendarOn = goesOnFrom(agenda)!;
    assert.equal(calendarOn.again, 0);
    const moreEvents = await claude.call('search', { from: calendarOn.from, until: '2027-03-15', place: calendarOn.place });
    assert.ok(!moreEvents.failed, moreEvents.text);
    assert.deepEqual(moreEvents.text.split('\n\n# ').slice(1).map((part) => part.split(',')[0]), [`The user's calendar ${one.address} in Acme (space:${acme})`]);
    assert.ok(entries(moreEvents.text).length > entries(agenda).length, `${entries(moreEvents.text).length} after ${entries(agenda).length}`);
    assert.ok(!entries(agenda).some((line) => entries(moreEvents.text).includes(line)), 'no event twice');
    const mailOn = goesOn(box)!;
    const moreMail = await claude.call('search', { from: '2027-03-01', until: mailOn.until, place: mailOn.place });
    assert.deepEqual(moreMail.text.split('\n\n# ').slice(1).map((part) => part.split(',')[0]), [`Mail sent or received in the user's mailbox ${one.address} in Acme (space:${acme})`]);
    assert.ok(!idsOf(entries(box)).some((id) => idsOf(entries(moreMail.text)).includes(id)), 'no email twice');
    assert.ok(moreMail.text.length <= 37_000 && moreEvents.text.length <= 37_000);
  }
  await Promise.all([claude.close(), carasClaude.close()]);
});

test('a second whose mail takes more than a mailbox’s part of an answer of several places comes whole where it goes on alone, so none of it is skipped', async () => {
  const { ana, acme, account, claude, carasClaude } = await world();
  const [other, third] = [work('Ana'), work('Ana')];
  await connect(ana, acme, other);
  await connect(ana, acme, third);
  for (const one of [account, other]) keepBusy(one);
  // The third mailbox's newest mail is 35 alerts in one second, and there's one older email.
  const owner = { name: third.name, address: third.address };
  const alerts = Array.from({ length: 35 }, (_, index) =>
    microsoft.deliver(third, { from: { name: 'Build server', address: 'alerts@builds.test' }, to: [owner], subject: `Disk ${index} on the build server is nearly full`, html: '<p>Clean it up.</p>', at: at('2027-03-10T09:00:00') }),
  );
  const older = microsoft.deliver(third, { from: gunnar, to: [owner], subject: 'Budget', html: '<p>Budget.</p>', at: at('2027-03-09T08:00:00') });

  const fortnight = await claude.call('search', { from: '2027-03-01', until: '2027-03-15' });
  assert.ok(!fortnight.failed, fortnight.text);
  // Its part of this answer holds fewer than the 35, so it lists none of them, and goes on from just after their second.
  assert.deepEqual(mailOf(fortnight.text, third.address), []);
  const box = section(fortnight.text, `Mail sent or received in the user's mailbox ${third.address}`);
  assert.match(box, /\nIts newest 35 emails came in one second, 2027-03-10 09:00, more than fit in its part of this answer, so they're listed where it goes on, in this mailbox alone\. It goes on before 2027-03-10T09:00:01Z: /);
  assert.doesNotMatch(box, /can't be listed/);
  // Going on, in that mailbox alone, with the whole answer to itself: every email once.
  const seen: string[] = [];
  let next = goesOn(box);
  for (let calls = 0; next && calls < 5; calls++) {
    const part = await claude.call('search', { from: '2027-03-01', ...next });
    assert.ok(!part.failed, part.text);
    seen.push(...idsOf(mailOf(part.text)));
    next = goesOn(part.text);
  }
  assert.equal(new Set(seen).size, seen.length, 'no email shown twice');
  assert.deepEqual([...seen].sort(), [...alerts, older].sort(), 'every email');
  await Promise.all([claude.close(), carasClaude.close()]);
});

test('a busy calendar goes on from the moment the first event left out starts, in it alone, to its end, saying what shows again', async () => {
  const { account, me, events, claude, carasClaude } = await world();
  // A conference on all week, and four meetings each half hour from 7:00 to 18:00 every day.
  const conference = microsoft.schedule(account, { subject: 'Northwind conference', start: at('2027-02-01T06:00:00'), end: at('2027-02-05T18:00:00'), where: 'Oslo Spektrum, main hall', organizer: me });
  const meetings: string[] = [];
  for (let day = 0; day < 5; day++) {
    for (let slot = 0; slot < 88; slot++) {
      const start = new Date(at('2027-02-01T07:00:00').getTime() + day * 24 * 60 * 60_000 + Math.floor(slot / 4) * 30 * 60_000);
      meetings.push(microsoft.schedule(account, { subject: `Stand at the conference, shift ${day}-${slot}, with the people from the Northwind team`, start, end: new Date(start.getTime() + 30 * 60_000), organizer: me }));
    }
  }
  const counted = new Map<string, number>();
  let next: ReturnType<typeof goesOnFrom>;
  let again = 0;
  let calls = 0;
  do {
    const part = await claude.call('search', { from: '2027-02-01', until: '2027-02-05', ...next });
    assert.ok(!part.failed, part.text);
    for (const id of idsOf(agendaOf(part.text))) counted.set(id, (counted.get(id) ?? 0) + 1);
    // Mail and tasks come only in the first answer, before going on in the calendar alone.
    if (next) assert.ok(!part.text.includes('Mail sent or received') && !part.text.includes('No open task'), part.text.slice(0, 600));
    next = goesOnFrom(part.text);
    again += next?.again ?? 0;
    calls++;
  } while (next && calls < 20);
  assert.ok(calls > 2 && calls < 20, `${calls} calls`);
  // Every event, each once but for what an answer said shows again: the conference, still on at each moment it went on from,
  // and the meetings that start at the moment it goes on from, when it goes on among those starting together.
  assert.deepEqual([...counted.keys()].sort(), [conference, ...meetings].sort());
  assert.equal([...counted.values()].reduce((sum, shown) => sum + shown, 0), counted.size + again);
  assert.equal(counted.get(conference), calls);
  assert.ok(again > 0 && !counted.has(events.sync));
  await Promise.all([claude.close(), carasClaude.close()]);
});

test('place takes one of the user’s own places, as an answer names it: anyone else’s, or none, answers the same and asks nothing', async () => {
  const { acme, account, places, mail, claude, carasClaude } = await world();
  const mine = `place:${places.mailbox}`;
  // With words alone, only that place's own search; with days, only that place.
  const words = await claude.call('search', { query: 'budget', place: mine });
  assert.ok(words.text.includes(mail.late) && !words.text.includes('Nothing in Homing matches') && !words.text.includes("The user's calendar"), words.text);
  const calendarWords = await claude.call('search', { query: 'budget', place: `place:${places.calendar}` });
  assert.ok(calendarWords.text.includes('Event in the user'), calendarWords.text);
  const asked = microsoft.asked.graph;
  const nobodys = await claude.call('search', { from: '2027-01-05', place: `place:${crypto.randomUUID()}` });
  assert.deepEqual(nobodys, { failed: true, text: 'There is no place with that reference that you can see. Give it as an answer of `search` names it, such as place:….' });
  for (const input of [{ from: '2027-01-05', place: mine }, { query: 'budget', place: mine }, { query: 'budget', from: '2027-01-04', until: '2027-01-10', place: `place:${places.calendar}` }]) {
    assert.deepEqual(await carasClaude.call('search', input), nobodys);
  }
  assert.equal(microsoft.asked.graph, asked, 'Microsoft wasn’t asked anything');
  for (const [input, said] of [
    [{ place: mine }, 'place goes with from, or with query: give the days to list in it, or words to look for there.'],
    [{ from: '2027-01-05', place: mine, known: true }, "known is for what Homing knows, and place for one of the user's places: give one or the other."],
    [{ from: '2027-01-05', place: mine, space: `space:${acme}` }, 'place names where to go on by itself, so it goes without space: give place alone.'],
    [{ query: 'budget', place: mine, space: 'Acme' }, 'place names where to go on by itself, so it goes without space: give place alone.'],
    [{ from: '2027-01-05', place: account.address }, 'There is no place with that reference that you can see. Give it as an answer of `search` names it, such as place:….'],
  ] as const) {
    assert.deepEqual(await claude.call('search', input), { failed: true, text: said }, JSON.stringify(input));
  }
  await Promise.all([claude.close(), carasClaude.close()]);
});

test('a search by words shows the times it finds in one time zone, named once: the one asked for, or the user’s own', async () => {
  const { ana, events, mail, claude, carasClaude } = await world();
  const utc = await claude.answer('search', { query: 'Northwind budget' });
  assert.ok(utc.text.startsWith("Days and times here are in UTC: Homing doesn't know the user's time zone until they use the app.\n\n"), utc.text);
  assert.ok(utc.text.includes(`, 2027-01-05 09:12, subject "Northwind budget, the numbers"`) && utc.text.includes(events.review), utc.text);
  const oslo = await claude.answer('search', { query: 'Northwind budget', timeZone: 'Europe/Oslo' });
  assert.equal(oslo.text.split('Europe/Oslo').length, 2, oslo.text);
  assert.ok(oslo.text.startsWith('Days and times here are in Europe/Oslo, as asked.\n\n') && oslo.text.includes(`, 2027-01-05 10:12, subject "Northwind budget, the numbers" (`), oslo.text);
  assert.ok(oslo.text.includes(mail.late));
  assert.equal((await ana.browser.json('/api/me/time-zone', { timeZone: 'Asia/Tokyo' })).status, 200);
  const tokyo = await claude.answer('search', { query: 'Northwind budget' });
  assert.ok(tokyo.text.startsWith("Days and times here are in Asia/Tokyo, the user's own time zone, as Homing last saw it in the app.\n\n") && tokyo.text.includes(', 2027-01-05 18:12, subject'), tokyo.text);
  // Nothing found live, no time zone said.
  assert.doesNotMatch((await claude.answer('search', { query: 'zebra crossing' })).text, /Days and times here/);
  await Promise.all([claude.close(), carasClaude.close()]);
});

test('days are the user’s: in the time zone asked for, or the one the app last saw them in, or UTC, every time shown in it', async () => {
  const { ana, account, me, claude, carasClaude } = await world();
  // At the edges of Wednesday 6 January in Los Angeles (UTC-8) and Tokyo (UTC+9).
  const mail = {
    laBefore: microsoft.deliver(account, { from: ben, to: [me], subject: 'LA, Tuesday', html: '<p>A.</p>', at: at('2027-01-06T07:59:00') }),
    laFirst: microsoft.deliver(account, { from: ben, to: [me], subject: 'LA, first', html: '<p>B.</p>', at: at('2027-01-06T08:00:00') }),
    laLast: microsoft.deliver(account, { from: ben, to: [me], subject: 'LA, last', html: '<p>C.</p>', at: at('2027-01-07T07:59:00') }),
    laAfter: microsoft.deliver(account, { from: ben, to: [me], subject: 'LA, Thursday', html: '<p>D.</p>', at: at('2027-01-07T08:00:00') }),
    tokyoBefore: microsoft.deliver(account, { from: ben, to: [me], subject: 'Tokyo, Tuesday', html: '<p>E.</p>', at: at('2027-01-05T14:59:00') }),
    tokyoFirst: microsoft.deliver(account, { from: ben, to: [me], subject: 'Tokyo, first', html: '<p>F.</p>', at: at('2027-01-05T15:00:00') }),
    oslo: microsoft.deliver(account, { from: ben, to: [me], subject: 'Oslo, half past midnight', html: '<p>G.</p>', at: at('2027-01-05T23:30:00') }),
  };
  const ids = (text: string) => idsOf(mailOf(text));
  const losAngeles = await claude.answer('search', { from: '2027-01-06', timeZone: 'America/Los_Angeles' });
  assert.deepEqual(losAngeles.text.split('\n').slice(0, 3), ['Days and times here are in America/Los_Angeles, as asked.', '', "On 2027-01-06, the whole day. Knowledge wasn't searched, since no words were given."]);
  assert.ok(ids(losAngeles.text).includes(mail.laFirst) && ids(losAngeles.text).includes(mail.laLast));
  assert.ok(!ids(losAngeles.text).includes(mail.laBefore) && !ids(losAngeles.text).includes(mail.laAfter));
  assert.match(mailOf(losAngeles.text)[0], /^- arrived 2027-01-06 23:59 from "Ben Ek" <ben@beta\.test> to the user: "LA, last"/);
  const tokyo = await claude.call('search', { from: '2027-01-06', timeZone: 'Asia/Tokyo' });
  assert.ok(ids(tokyo.text).includes(mail.tokyoFirst) && !ids(tokyo.text).includes(mail.tokyoBefore), tokyo.text);
  assert.ok(mailOf(tokyo.text).at(-1)!.startsWith('- arrived 2027-01-06 00:00 from'), tokyo.text);
  // A time zone that isn't one is refused before anything is asked.
  assert.deepEqual(await claude.call('search', { from: '2027-01-06', timeZone: 'Mars/Olympus' }), { failed: true, text: '"Mars/Olympus" isn\'t a time zone. Give one by its IANA name, such as Europe/Oslo.' });

  // Ana opens Homing in Oslo, so her assistant's days are Oslo's without naming it: mail at 00:30 there is Wednesday's.
  for (const zone of ['Europe/Oslo', 'Europe/Oslo']) assert.equal((await ana.browser.json('/api/me/time-zone', { timeZone: zone })).status, 200);
  assert.equal((await ana.browser.json('/api/me/time-zone', { timeZone: 'Not a zone' })).status, 400);
  const oslo = await claude.answer('search', { from: '2027-01-06' });
  assert.deepEqual(oslo.text.split('\n').slice(0, 3), ["Days and times here are in Europe/Oslo, the user's own time zone, as Homing last saw it in the app.", '', "On 2027-01-06, the whole day. Knowledge wasn't searched, since no words were given."]);
  assert.ok(mailOf(oslo.text).some((line) => line.startsWith('- arrived 2027-01-06 00:30 from "Ben Ek" <ben@beta.test> to the user: "Oslo, half past midnight"')), oslo.text);
  // Tuesday's meeting at 10:00 UTC is at 11:00 in Oslo, whose offset W. Europe shares, so its own zone isn't named.
  const tuesday = await claude.call('search', { from: '2027-01-05' });
  assert.ok(agendaOf(tuesday.text)[0].startsWith('- 2027-01-05 11:00 to 12:00: "Northwind budget review"'), tuesday.text);
  assert.ok(!mailOf(tuesday.text).some((line) => line.includes('Oslo, half past midnight')));
  // A meeting in another zone than the search's names its own.
  const pacific = microsoft.schedule(account, { subject: 'Seattle call', start: at('2027-01-05T17:00:00'), end: at('2027-01-05T17:30:00'), zone: 'Pacific Standard Time', organizer: me });
  assert.ok(agendaOf((await claude.call('search', { from: '2027-01-05' })).text).some((line) => line.startsWith('- 2027-01-05 18:00 to 18:30 (its own time zone: "Pacific Standard Time"): "Seattle call"') && line.endsWith(pacific)));
  // Given, the time zone asked for wins.
  assert.match((await claude.answer('search', { from: '2027-01-06', timeZone: 'UTC' })).text, /^Days and times here are in UTC, as asked\.\n\nOn 2027-01-06, the whole day\./);
  await Promise.all([claude.close(), carasClaude.close()]);
});

test('from and until take a moment too, which until ends before, and a moment for from alone runs to the end of its day', async () => {
  const { mail, claude, carasClaude } = await world();
  const morning = await claude.call('search', { from: '2027-01-05T07:00:00Z', until: '2027-01-05T09:12:00Z' });
  assert.ok(morning.text.startsWith('From 2027-01-05 07:00 until 2027-01-05 09:12. '), morning.text);
  assert.deepEqual(idsOf(mailOf(morning.text)), [mail.early]);
  assert.deepEqual(idsOf(agendaOf(morning.text)), []);
  const rest = await claude.call('search', { from: '2027-01-05T09:00:00+01:00' });
  assert.ok(rest.text.startsWith('From 2027-01-05 08:00 until 2027-01-06 00:00. '), rest.text);
  assert.deepEqual(idsOf(mailOf(rest.text)), [mail.late]);
  await Promise.all([claude.close(), carasClaude.close()]);
});

test('an all-day event is on its own days, by days or by moments, in any time zone, and not on a day next to them elsewhere', async () => {
  const { account, me, claude, carasClaude } = await world();
  const allDay = (subject: string, day: string, zone: string) =>
    microsoft.schedule(account, { subject, start: at(`${day}T00:00:00`), end: new Date(at(`${day}T00:00:00`).getTime() + 24 * 60 * 60_000), allDay: true, zone, organizer: me });
  const pacific = allDay('Pacific holiday', '2027-01-06', 'Pacific Standard Time');
  const tokyo = allDay('Tokyo holiday', '2027-01-06', 'Tokyo Standard Time');
  const osloFifth = allDay('Oslo holiday on the 5th', '2027-01-05', 'W. Europe Standard Time');
  const osloSeventh = allDay('Oslo holiday on the 7th', '2027-01-07', 'W. Europe Standard Time');
  const agenda = async (input: Record<string, string>) => idsOf(agendaOf((await claude.call('search', input)).text));

  // 16:00 on the 6th in Los Angeles is midnight UTC on the 7th, and the Pacific holiday is still that day there.
  assert.deepEqual(await agenda({ from: '2027-01-06T16:00:00-08:00', timeZone: 'America/Los_Angeles' }), [pacific]);
  // Until 09:00 on the 6th in Tokyo, which is midnight UTC: Tokyo's holiday began that day.
  assert.deepEqual(await agenda({ from: '2027-01-06', until: '2027-01-06T09:00:00+09:00', timeZone: 'Asia/Tokyo' }), [tokyo]);
  // The 6th in Los Angeles reaches into Oslo's 7th, and in Tokyo back into Oslo's 5th, though neither holiday is on the 6th.
  const losAngeles = await agenda({ from: '2027-01-06', timeZone: 'America/Los_Angeles' });
  assert.ok(losAngeles.includes(pacific) && !losAngeles.includes(osloSeventh), losAngeles.join(', '));
  const inTokyo = await agenda({ from: '2027-01-06', timeZone: 'Asia/Tokyo' });
  assert.ok(inTokyo.includes(tokyo) && !inTokyo.includes(osloFifth), inTokyo.join(', '));
  await Promise.all([claude.close(), carasClaude.close()]);
});

test('the calendar says how many it shows again where it goes on, and counts no all-day event that isn’t on the days it goes on in', async () => {
  const { account, me, claude, carasClaude } = await world();
  // A holiday all day on the 6th in Los Angeles lasts until 08:00 UTC on the 7th, which is busy from midnight UTC.
  const holiday = microsoft.schedule(account, { subject: 'Pacific holiday', start: at('2027-01-06T00:00:00'), end: at('2027-01-07T00:00:00'), allDay: true, zone: 'Pacific Standard Time', organizer: me });
  const meetings = Array.from({ length: 300 }, (_, index) => {
    const start = new Date(at('2027-01-07T00:00:00').getTime() + index * 60_000);
    return microsoft.schedule(account, { subject: `Stand shift ${index} at the Northwind conference`, start, end: new Date(start.getTime() + 30 * 60_000), organizer: me });
  });
  const counted = new Map<string, number>();
  let shown: string[] = [];
  let next: ReturnType<typeof goesOnFrom>;
  let calls = 0;
  do {
    const part = await claude.call('search', { from: '2027-01-06', until: '2027-01-07', ...next });
    assert.ok(!part.failed, part.text);
    const ids = idsOf(agendaOf(part.text));
    // What the last part said shows again is exactly what does.
    if (next) assert.equal(ids.filter((id) => shown.includes(id)).length, next.again, `${calls}: ${part.text.slice(0, 600)}`);
    for (const id of ids) counted.set(id, (counted.get(id) ?? 0) + 1);
    [shown, next] = [ids, goesOnFrom(part.text)];
    calls++;
  } while (next && calls < 20);
  assert.ok(calls > 1 && calls < 20, `${calls} calls`);
  assert.equal(counted.get(holiday), 1);
  assert.deepEqual([...counted.keys()].sort(), [holiday, ...meetings].sort());
  await Promise.all([claude.close(), carasClaude.close()]);
});

test('going on repeats the time zone the search was given, so the next part reads its days the same', async () => {
  const { account, me, claude, carasClaude } = await world();
  // Wednesday in Los Angeles from its midnight, 08:00 UTC: 230 emails, a minute apart, and 200 meetings, five minutes apart.
  const base = at('2027-01-06T08:00:00').getTime();
  const emails = Array.from({ length: 230 }, (_, index) => microsoft.deliver(account, { from: ben, to: [me], subject: `Invoice ${index + 1}`, html: '<p>Invoice.</p>', at: new Date(base + index * 60_000) }));
  const meetings = Array.from({ length: 200 }, (_, index) => {
    const start = new Date(base + index * 5 * 60_000);
    return microsoft.schedule(account, { subject: `Stand shift ${index} at the Northwind conference, with the team`, start, end: new Date(start.getTime() + 5 * 60_000), organizer: me });
  });
  const first = await claude.call('search', { from: '2027-01-06', timeZone: 'America/Los_Angeles' });
  assert.ok(!first.failed, first.text);
  for (const [read, all, on] of [
    [mailOf, emails, goesOn(first.text)],
    [agendaOf, meetings, goesOnFrom(first.text)],
  ] as const) {
    assert.equal(on?.timeZone, 'America/Los_Angeles', first.text.slice(0, 2_000));
    // Each goes on in its place alone, in Los Angeles' days, to its end, with every one once.
    const seen = idsOf(read(first.text));
    let next: { timeZone?: string } | undefined = on;
    for (let calls = 0; next && calls < 10; calls++) {
      const part = await claude.answer('search', { from: '2027-01-06', ...next });
      assert.match(part.text, /^Days and times here are in America\/Los_Angeles, as asked\.\n/);
      seen.push(...idsOf(read(part.text)));
      next = read === mailOf ? goesOn(part.text) : goesOnFrom(part.text);
    }
    assert.deepEqual([...new Set(seen)].sort(), [...all].sort());
  }
  // Not given a time zone, going on names none: the user's own, or UTC, is read the same way again.
  const utc = await claude.call('search', { from: '2027-01-06' });
  assert.ok(goesOn(utc.text) && goesOnFrom(utc.text) && !utc.text.includes('`timeZone` set to'), utc.text.slice(0, 2_000));
  await Promise.all([claude.close(), carasClaude.close()]);
});

test('a time zone is kept and shown by its canonical name, as search is given it and as the app posts it', async () => {
  const { ana, claude, carasClaude } = await world();
  assert.match((await claude.answer('search', { from: '2027-01-06', timeZone: 'asia/tokyo' })).text, /^Days and times here are in Asia\/Tokyo, as asked\./);
  assert.equal((await ana.browser.json('/api/me/time-zone', { timeZone: 'europe/oslo' })).status, 200);
  const [{ zone }] = await admin<{ zone: string }[]>`select time_zone as zone from people where id = ${ana.id}`;
  assert.equal(zone, 'Europe/Oslo');
  assert.match((await claude.answer('search', { from: '2027-01-06' })).text, /^Days and times here are in Europe\/Oslo, the user's own time zone, as Homing last saw it in the app\./);
  await Promise.all([claude.close(), carasClaude.close()]);
});

test('tasks due between the days are listed, soonest first, saying when their space is archived, and with words only those that match', async () => {
  const { ana, cara, acme, claude, carasClaude } = await world();
  const task = (who: Member, input: Parameters<typeof addTask>[1]) => as({ person: who.id, direct: true }, async (s) => (await addTask(s, input)).id);
  const offsite = await task(ana, { spaceId: acme, title: 'Book the offsite', due: '2027-01-07' });
  const budget = await task(ana, { spaceId: acme, title: 'Send Gunnar the signed budget', due: '2027-01-05' });
  const shared = await task(ana, { spaceId: acme, title: 'Agree the agenda for Thursday', due: '2027-01-06', shared: true, assignee: cara.id });
  const later = await task(ana, { spaceId: acme, title: 'Plan February', due: '2027-01-12' });
  const undated = await task(ana, { spaceId: acme, title: 'Ask Gunnar about travel' });
  const done = await task(ana, { spaceId: acme, title: 'Renew the domain', due: '2027-01-06' });
  await as({ person: ana.id, direct: true }, (s) => s.tx`update tasks set done_at = now() where id = ${done}`);
  const carasOwn = await task(cara, { spaceId: acme, title: 'Cara’s dentist', due: '2027-01-05' });
  const old = await as({ person: ana.id, direct: true }, async (s) => {
    const space = await createSpace(s, { name: 'Old project' });
    const id = (await addTask(s, { spaceId: space, title: 'Close the old project', due: '2027-01-08' })).id;
    await s.tx`select archive_space(${space}::uuid, true)`;
    return id;
  });

  const week = await claude.call('search', { from: '2027-01-04', until: '2027-01-10' });
  const due = linesOf(`\n# ${week.text.slice(week.text.indexOf('## Tasks due'))}`, '## Tasks due');
  assert.deepEqual(due.map((line) => /\(task:([0-9a-f-]{36})/.exec(line)![1]), [budget, shared, offsite, old]);
  assert.ok(week.text.includes(`- Agree the agenda for Thursday (task:${shared}, due 2027-01-06, in Acme, for Cara, shared)`), week.text);
  assert.ok(week.text.includes(`- Close the old project (task:${old}, due 2027-01-08, in Old project, archived, private)`), week.text);
  for (const left of [later, undated, done, carasOwn]) assert.ok(!week.text.includes(left), left);

  // With words, only the tasks due then that match, once each: an undated one about Gunnar isn't due then.
  const gunnars = await claude.call('search', { query: 'Gunnar', from: '2027-01-04', until: '2027-01-10' });
  assert.equal(gunnars.text.split(`task:${budget}`).length, 2);
  assert.ok(!gunnars.text.includes(undated) && !gunnars.text.includes(offsite));
  assert.match((await claude.call('search', { query: 'Gunnar', from: '2027-01-11' })).text, /^No open task is due on 2027-01-11 that matches the words\.$/m);

  // Cara sees her own and the shared one, never Ana's private ones.
  const hers = await carasClaude.call('search', { from: '2027-01-04', until: '2027-01-10' });
  for (const id of [carasOwn, shared]) assert.ok(hers.text.includes(id));
  for (const id of [budget, offsite, old]) assert.ok(!hers.text.includes(id));
  await Promise.all([claude.close(), carasClaude.close()]);
});

test('Cara’s assistant learns nothing of Ana’s calendar or mailbox by days, with words or without, nor her time zone', async () => {
  const { ana, acme, account, events, mail, places, claude, carasClaude } = await world();
  assert.equal((await ana.browser.json('/api/me/time-zone', { timeZone: 'Pacific/Auckland' })).status, 200);
  const asked = microsoft.asked.graph;
  for (const input of [{ from: '2027-01-05' }, { from: '2027-01-04', until: '2027-01-10', space: `space:${acme}` }, { query: 'Gunnar budget', from: '2027-01-04', until: '2027-01-10' }]) {
    const found = await carasClaude.answer('search', input);
    assert.ok(!found.failed, found.text);
    assert.ok(found.text.split('\n\n').includes('The user has no mailbox or calendar connected to Homing that this search reaches.'), found.text);
    assert.match(found.text, /^Days and times here are in UTC: Homing doesn't know the user's time zone/);
    for (const hers of [account.address, places.mailbox, places.calendar, events.review, mail.late, 'Northwind budget', 'Lunch', 'Auckland']) assert.ok(!found.text.includes(hers), `${hers}\n${found.text}`);
  }
  assert.equal(microsoft.asked.graph, asked, 'Microsoft wasn’t asked anything');
  // Ana's own search of the same day has them, in her time zone.
  const hers = await claude.answer('search', { from: '2027-01-05' });
  assert.ok(hers.text.includes(mail.late) && hers.text.includes('Pacific/Auckland'));
  await Promise.all([claude.close(), carasClaude.close()]);
});

test('calendar.list, for a client holding an old tool list, answers that the agenda is now search with days, without words', async () => {
  const { claude, carasClaude } = await world();
  const asked = microsoft.asked.graph;
  assert.deepEqual(await claude.call('act', { action: 'calendar.list', input: { from: '2027-01-04', until: '2027-01-10' } }), {
    failed: true,
    text: 'The agenda is now `search` with `from` and `until`, without `query`.',
  });
  assert.equal(microsoft.asked.graph, asked);
  // And act no longer offers it.
  const { tools } = await claude.client.listTools();
  const actions = ((tools.find((tool) => tool.name === 'act')!.inputSchema.properties as { action: { enum: string[] } }).action).enum;
  assert.ok(actions.includes('calendar.free') && !actions.includes('calendar.list'), actions.join(', '));
  await Promise.all([claude.close(), carasClaude.close()]);
});

test('days that aren’t days, until before from, more than 62 days, and neither words nor days are refused, saying what to give', async () => {
  const { claude, carasClaude } = await world();
  const asked = microsoft.asked.graph;
  const notADay = (value: string) => `"${value}" isn't a day or a moment. Give a day as YYYY-MM-DD, such as 2026-12-07, or a moment as an ISO time with its offset, such as 2026-12-07T09:30:00+01:00.`;
  for (const [input, said] of [
    [{ from: '2027-02-30' }, notADay('2027-02-30')],
    [{ from: 'today' }, notADay('today')],
    [{ from: '2027-01-05T09:00' }, notADay('2027-01-05T09:00')],
    [{ from: '2027-01-04', until: 'next week' }, notADay('next week')],
    // Days Postgres doesn't take, given as days or as moments that fall on them.
    [{ from: '0000-01-01' }, notADay('0000-01-01')],
    [{ from: '0000-06-01T09:00:00Z' }, notADay('0000-06-01T09:00:00Z')],
    [{ from: '0001-01-01T00:00:00+14:00' }, notADay('0001-01-01T00:00:00+14:00')],
    [{ from: '2027-01-04', until: '0000-12-31' }, notADay('0000-12-31')],
    [{ from: '2027-01-10', until: '2027-01-04' }, 'until comes before from. Give the first day, or a moment, as from, and the last day, or the moment to end before, as until.'],
    [{ from: '2027-01-05T10:00:00Z', until: '2027-01-05T10:00:00Z' }, 'until comes before from. Give the first day, or a moment, as from, and the last day, or the moment to end before, as until.'],
    [{ from: '2027-01-01', until: '2027-03-05' }, "That's 64 days, and a search covers at most 62 at once. Ask for fewer days at a time."],
    [{ until: '2027-01-04' }, 'until goes with from: give the first day as from, and the last as until.'],
    [{}, 'Say what to look for: words as query, or days as from and until.'],
    [{ space: 'Acme' }, 'Say what to look for: words as query, or days as from and until.'],
  ] as const) {
    assert.deepEqual(await claude.call('search', input), { failed: true, text: said }, JSON.stringify(input));
  }
  assert.equal(microsoft.asked.graph, asked, 'Microsoft wasn’t asked anything');
  // 62 days is fine, and so is the last day Postgres takes.
  const most = await claude.call('search', { from: '2027-01-01', until: '2027-03-03' });
  assert.ok(!most.failed && most.text.startsWith('From 2027-01-01 to 2027-03-03, whole days. '), most.text);
  const last = await claude.call('search', { from: '9999-12-31' });
  assert.ok(!last.failed && last.text.startsWith('On 9999-12-31, the whole day. '), last.text);
  await Promise.all([claude.close(), carasClaude.close()]);
});

test('a place that needs attention, or doesn’t answer in time, says so in one line, and the rest still answers', async () => {
  const { ana, acme, account, connection, events, claude, carasClaude } = await world();
  const link = new URL(`/spaces/${acme}/connections`, homing.url).toString();
  await as({ person: ana.id, direct: true }, (s) => addTask(s, { spaceId: acme, title: 'Send Gunnar the signed budget', due: '2027-01-05' }));

  // Slow mail: a search by words waits 2.5 seconds for it, and one by days, which may take a few requests in turn, 10.
  microsoft.slow(account, 12_000);
  const words = await claude.call('search', { query: 'budget' });
  assert.ok(words.text.includes(`The user's mailbox ${account.address} didn't answer within 2.5 seconds, so this leaves it out. Try again in a moment.`), words.text);
  const started = performance.now();
  const slow = await claude.call('search', { from: '2027-01-04', until: '2027-01-08' });
  const took = performance.now() - started;
  microsoft.slow(account, 0);
  assert.ok(!slow.failed && took > 9_000 && took < 11_000, `took ${Math.round(took)} ms`);
  assert.ok(slow.text.includes(`\n\nThe user's mailbox ${account.address} didn't answer within 10 seconds, so this leaves it out. Ask for fewer days at a time.`), slow.text);
  assert.ok(slow.text.includes(`id ${events.review}`) && slow.text.includes('Send Gunnar the signed budget'));

  // Once the account needs Ana to sign in again, each place says so, and Microsoft isn't asked.
  await admin`update connections set status = 'needs attention' where id = ${connection}`;
  const asked = microsoft.asked.graph;
  const waiting = await claude.call('search', { from: '2027-01-05' });
  assert.ok(!waiting.failed, waiting.text);
  for (const kind of ['calendar', 'mailbox']) {
    assert.ok(waiting.text.includes(`\n\nThe user's ${kind} ${account.address} needs them to sign in to Microsoft again in Homing, at ${link}, before Homing can search it.`), waiting.text);
  }
  assert.ok(waiting.text.includes('Send Gunnar the signed budget'));
  assert.equal(microsoft.asked.graph, asked);
  await Promise.all([claude.close(), carasClaude.close()]);
});

test('context says a calendar gives its agenda, and a mailbox what was sent or received, with from and until', async () => {
  const { acme, account, claude, carasClaude } = await world();
  const context = (await claude.call('context', { request: 'My week', space: `space:${acme}` })).text;
  assert.ok(context.includes(`The user's mailbox ${account.address} in Acme (space:${acme}) is connected to Homing: \`search\` here also searches it live, and with \`from\` and \`until\` lists what was sent or received between two days, `), context);
  assert.ok(context.includes(`The user's calendar ${account.address} in Acme (space:${acme}) is connected to Homing: \`search\` here also searches it live, and with \`from\` and \`until\` gives its agenda between two days, `), context);
  await Promise.all([claude.close(), carasClaude.close()]);
});

test('the instructions name the five tools, say to load act before saying something can’t be done, and point days to search', async () => {
  const ana = await member(homing.url, 'Ana');
  const claude = await assistantOf(ana);
  const instructions = claude.client.getInstructions() ?? '';
  assert.match(instructions, /Homing has five tools: `context`, `search`, `read`, `remember` and `act`\. If your client loads tools when they're needed and `act` isn't loaded yet, load it before telling the user something can't be done\./);
  assert.match(instructions, /for what's on some days or what arrived then, `search` with `from` and `until`/);
  await claude.close();
});

test('an email or event Graph gives an id that isn’t one of its own loses only its line, in a thread, a search and the agenda', async () => {
  const { acme, account, me, mail, places, claude, carasClaude } = await world();
  // A board meeting's thread on Tuesday: two emails, and a third Graph gives an id holding #, as none of its own does, and the same for a meeting.
  const conversation = `AAQk${crypto.randomUUID()}=`;
  const board = (subject: string, hour: string) => ({ from: gunnar, to: [me], subject, html: `<p>${subject}.</p>`, at: at(`2027-01-05T${hour}:00:00`), conversation });
  const first = microsoft.deliver(account, board('Styremøte, agenda', '12'));
  const second = microsoft.deliver(account, board('Styremøte, papers', '13'));
  const meeting = microsoft.schedule(account, { subject: 'Styremøte', start: at('2027-01-07T09:00:00'), end: at('2027-01-07T10:00:00'), organizer: me });
  microsoft.giveOddIds();
  const odd = { email: microsoft.deliver(account, board('Styremøte, minutes', '14')), event: microsoft.schedule(account, { subject: 'Styremøte, dinner', start: at('2027-01-05T17:00:00'), end: at('2027-01-05T19:00:00'), organizer: me }) };
  microsoft.giveOddIds(false);
  assert.ok(odd.email.includes('#') && odd.event.includes('#'));
  const ref = (place: string, id: string) => `microsoft:${place}:${id}`;
  const leftOut = (text: string) => !text.includes(odd.email.slice(-12)) && !/minutes|dinner/.test(text);

  // Its thread lists the other two.
  const read = await claude.call('read', { ref: ref(places.mailbox, second) });
  assert.ok(!read.failed, read.text);
  assert.deepEqual(read.text.split('\n').filter((line) => line.startsWith('- ')).map((line) => /\((microsoft:\S+)\)/.exec(line)![1]), [ref(places.mailbox, first), ref(places.mailbox, second)]);
  assert.ok(leftOut(read.text), read.text);

  // A search finds the other emails and the other meeting, beside what Homing knows.
  assert.ok(!(await claude.call('remember', { space: `space:${acme}`, text: 'The Styremøte papers go out on Tuesday.' })).failed);
  const found = await claude.call('search', { query: 'Styremøte' });
  assert.ok(!found.failed, found.text);
  for (const one of ['The Styremøte papers go out on Tuesday.', ref(places.mailbox, first), ref(places.mailbox, second), ref(places.calendar, meeting)]) assert.ok(found.text.includes(one), `${one} in ${found.text}`);
  assert.ok(leftOut(found.text), found.text);

  // Tuesday's agenda is as it was, and its mail has the thread's other two emails.
  const tuesday = await claude.call('search', { from: '2027-01-05' });
  assert.ok(!tuesday.failed, tuesday.text);
  const agenda = agendaOf(tuesday.text);
  assert.deepEqual([agenda.length, agenda[0].includes('"Northwind budget review"'), agenda[1].includes('"Lunch with Ben"')], [2, true, true], tuesday.text);
  assert.ok(idsOf(mailOf(tuesday.text)).includes(second) && idsOf(mailOf(tuesday.text)).includes(mail.late), tuesday.text);
  assert.ok(tuesday.text.includes('- 2 emails, 2027-01-05 12:00 to 2027-01-05 13:00, ') && leftOut(tuesday.text), tuesday.text);
  await Promise.all([claude.close(), carasClaude.close()]);
});
