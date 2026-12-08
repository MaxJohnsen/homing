// Issue #180: asking by date (spec §10). Ana connected her work mailbox in Acme and lets Homing act
// for her, which brings her calendar. "What's on today?" is one `search` with the day: her agenda,
// the mail that arrived and her tasks due, without words and without `act`. With words too, it finds
// the meeting with Gunnar that week, and his mail then. The never-read list holds, reading in order
// doesn't move, and a place that can't answer says so in one line. Cara, her colleague in Acme, gets
// nothing of Ana's by days either. calendar.list is gone from `act`, and a client holding an old tool
// list is told where the agenda went. Microsoft is a stand-in that keeps Microsoft's side of the rules.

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
  return { ana, cara, acme, account, connection, events, mail, places, claude: await assistantOf(ana), carasClaude: await assistantOf(cara) };
}

/** The part of an answer under a heading that starts so, up to the next heading, or empty when there's none. */
function section(text: string, heading: string): string {
  const start = text.indexOf(`\n## ${heading}`);
  if (start < 0) return '';
  const end = text.indexOf('\n\n## ', start + 1);
  return text.slice(start + 1, end < 0 ? undefined : end);
}

/** The lines of a section, one for each event, email or task. */
const linesOf = (text: string, heading: string) => section(text, heading).split('\n').filter((line) => line.startsWith('- '));

test('“what’s on today?” is one search with the day: the agenda, the mail that arrived and the tasks due, without words or act', async () => {
  const { ana, acme, account, events, mail, places, claude, carasClaude } = await world();
  await as({ person: ana.id, direct: true }, (s) => addTask(s, { spaceId: acme, title: 'Send Gunnar the signed budget', due: '2027-01-05' }));

  const started = performance.now();
  const today = await claude.call('search', { from: '2027-01-05' });
  const took = performance.now() - started;
  assert.ok(!today.failed, today.text);
  assert.ok(took < searchTimeLimit, `took ${Math.round(took)} ms`);
  assert.equal(
    today.text.split('\n')[0],
    "On 2027-01-05, the whole day in UTC. Every time below is in UTC: give it in the user's own time zone. Knowledge wasn't searched, since no words were given.",
  );
  // Her day, in order, and nothing of Monday's.
  assert.deepEqual(linesOf(today.text, "The user's calendar").map((line) => line.split(', organized by')[0]), [
    '- 2027-01-05 10:00 to 11:00 UTC (its own time zone: "W. Europe Standard Time"): "Northwind budget review", at "Northwind, floor 3"',
    '- 2027-01-05 11:30 to 12:30 UTC (its own time zone: "W. Europe Standard Time"): "Lunch with Ben"',
  ]);
  assert.ok(section(today.text, "The user's calendar").startsWith(`## The user's calendar ${account.address} in Acme (space:${acme}), on 2027-01-05\nIt lists 2 events on 2027-01-05, in UTC`));
  assert.ok(today.text.includes(`id ${events.review}`));
  // What arrived that day, newest first, each with its sender, subject, folder, id and first words.
  assert.deepEqual(linesOf(today.text, "Mail in the user's mailbox"), [
    `- 2027-01-05 09:12 from "Gunnar Lie" <gunnar@northwind.test>: "Northwind budget, the numbers", in "Inbox", id ${mail.late}. It begins: "Before our meeting: the budget is NOK 2 million."`,
    `- 2027-01-05 07:45 from "Ben Ek" <ben@beta.test>: "Lunch?", in "Inbox", id ${mail.early}. It begins: "Shall we have lunch today?"`,
  ]);
  assert.match(section(today.text, "Mail in the user's mailbox"), /^It lists 2 emails that arrived on 2027-01-05, newest first, leaving out what's on its never-read list\.$/m);
  assert.ok(today.text.includes(`\`read\` opens one by its reference, microsoft:${places.mailbox}: and the id, with its thread.`));
  // And what's due.
  assert.match(today.text, /\n\n## Tasks due on 2027-01-05\nOpen, soonest due first\. .*\n- Send Gunnar the signed budget \(task:[0-9a-f-]{36}, due 2027-01-05, in Acme, private\)$/m);

  // Each place's use is recorded as a search.
  const uses = await admin<{ place: string; operation: string }[]>`select place_id as place, operation from connection_uses where place_id in ${admin([places.mailbox, places.calendar])}`;
  assert.deepEqual([...new Set(uses.map((use) => `${use.place === places.mailbox ? 'mailbox' : 'calendar'} ${use.operation}`))].sort(), ['calendar search', 'mailbox search']);
  console.log(`A search with days took ${Math.round(took)} ms against the stand-in.`);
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
  assert.deepEqual(linesOf(found.text, "The user's calendar").map((line) => line.split(', id ')[1]), [events.review]);
  assert.match(found.text, /It lists 1 event from 2027-01-04 to 2027-01-10 whose subject, place, organizer or those invited have every word of "Gunnar budget", in UTC/);
  // His mail within those days, from the mailbox's own search: not what came before Christmas.
  assert.deepEqual(linesOf(found.text, "Mail in the user's mailbox").map((line) => line.split(', id ')[1].split('.')[0]), [mail.late]);
  assert.match(found.text, /It lists 1 email that arrived from 2027-01-04 to 2027-01-10 and that the mailbox's own search finds for "Gunnar budget", newest first/);
  assert.equal(microsoft.lastSearch, 'received:2027-01-03..2027-01-11 Gunnar budget');
  assert.ok(!found.text.includes(mail.christmas));

  // An attendee's name finds a meeting too: Ben, at lunch.
  const lunch = await claude.call('search', { query: 'ben@beta.test', from: '2027-01-05' });
  assert.deepEqual(linesOf(lunch.text, "The user's calendar").map((line) => line.split(', id ')[1]), [events.lunch]);
  await Promise.all([claude.close(), carasClaude.close()]);
});

test('mail between two days comes newest first, 25 with how many more, never-read mail left out, and nothing moves in reading', async () => {
  const { account, places, claude, carasClaude } = await world();
  const ids: string[] = [];
  for (let minute = 0; minute < 30; minute++) {
    ids.push(microsoft.deliver(account, { from: ben, to: [{ name: account.name, address: account.address }], subject: `Invoice ${minute + 1}`, html: `<p>Invoice number ${minute + 1}.</p>`, at: new Date(Date.UTC(2027, 0, 6, 9, minute)) }));
  }
  microsoft.deliver(account, { from: { name: 'Spammy News', address: 'news@spam.test' }, to: [{ name: account.name, address: account.address }], subject: 'Growth hacking invoice', html: '<p>Buy now.</p>', at: at('2027-01-06T10:00:00') });
  microsoft.deliver(account, { from: ben, to: [{ name: account.name, address: account.address }], subject: 'Junk invoice', html: '<p>Junk.</p>', at: at('2027-01-06T10:01:00'), folder: 'junkemail' });
  assert.ok(!(await claude.call('act', { action: 'mailbox.never_read', input: { sender: 'spam.test' } })).failed);

  const wednesday = await claude.call('search', { from: '2027-01-06' });
  const lines = linesOf(wednesday.text, "Mail in the user's mailbox");
  assert.equal(lines.length, 25);
  assert.deepEqual(lines.map((line) => line.split(', id ')[1].split('.')[0]), ids.slice(5).reverse());
  assert.match(lines[0], /^- 2027-01-06 09:29 from "Ben Ek" <ben@beta\.test>: "Invoice 30", in "Inbox", id /);
  assert.match(wednesday.text, /It lists the newest 25 emails that arrived on 2027-01-06, newest first, leaving out what's on its never-read list\. 5 more arrived then, which this leaves out: search fewer days, or with words, to see them\./);
  for (const withheld of ['Growth hacking', 'Spammy', 'spam.test', 'Junk invoice']) assert.ok(!wednesday.text.includes(withheld), withheld);

  // With words, the mailbox's own search, within the days: what's never read never matches.
  const invoices = await claude.call('search', { query: 'invoice', from: '2027-01-06', until: '2027-01-07' });
  assert.equal(linesOf(invoices.text, "Mail in the user's mailbox").length, 25);
  assert.match(invoices.text, /5 more match then, which this leaves out: search fewer days, or with more words, to see them\./);
  for (const withheld of ['Growth hacking', 'Junk invoice']) assert.ok(!invoices.text.includes(withheld), withheld);
  const one = await claude.call('search', { query: 'number 30', from: '2027-01-06' });
  assert.deepEqual(linesOf(one.text, "Mail in the user's mailbox").map((line) => line.split(', id ')[1].split('.')[0]), [ids[29]]);

  // Reading in order hasn't begun, and nothing about it moved.
  const [reading] = await admin<{ began: Date | null; reached: Date | null; token: string | null }[]>`
    select r.began, r.reached, r.token from readings r join connections c on (c.provider, c.tenant, c.account) = (r.provider, r.tenant, r.account)
    where c.id = (select connection_id from places where id = ${places.mailbox}) and r.kind = 'mailbox'
  `;
  assert.deepEqual([reading.began, reading.reached, reading.token], [null, null, null]);
  await Promise.all([claude.close(), carasClaude.close()]);
});

test('tasks due between the days are listed, soonest first, and with words only those that match', async () => {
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

  const week = await claude.call('search', { from: '2027-01-04', until: '2027-01-10' });
  assert.deepEqual(linesOf(week.text, 'Tasks due').map((line) => /\(task:([0-9a-f-]{36})/.exec(line)![1]), [budget, shared, offsite]);
  assert.ok(week.text.includes(`- Agree the agenda for Thursday (task:${shared}, due 2027-01-06, in Acme, for Cara, shared)`), week.text);
  for (const left of [later, undated, done, carasOwn]) assert.ok(!week.text.includes(left), left);

  // With words, only the tasks due then that match, once each: an undated one about Gunnar isn't due then.
  const gunnars = await claude.call('search', { query: 'Gunnar', from: '2027-01-04', until: '2027-01-10' });
  assert.deepEqual(linesOf(gunnars.text, 'Tasks due').map((line) => /\(task:([0-9a-f-]{36})/.exec(line)![1]), [budget]);
  assert.equal(gunnars.text.split(`task:${budget}`).length, 2);
  assert.ok(!gunnars.text.includes(undated));
  assert.match((await claude.call('search', { query: 'Gunnar', from: '2027-01-11' })).text, /^No open task is due on 2027-01-11 that matches the words\.$/m);

  // Cara sees her own and the shared one, never Ana's private ones.
  const hers = await carasClaude.call('search', { from: '2027-01-04', until: '2027-01-10' });
  assert.deepEqual(linesOf(hers.text, 'Tasks due').map((line) => /\(task:([0-9a-f-]{36})/.exec(line)![1]), [carasOwn, shared]);
  await Promise.all([claude.close(), carasClaude.close()]);
});

test('Cara’s assistant learns nothing of Ana’s calendar or mailbox by days, with words or without', async () => {
  const { acme, account, events, mail, places, claude, carasClaude } = await world();
  const asked = microsoft.asked.graph;
  for (const input of [{ from: '2027-01-05' }, { from: '2027-01-04', until: '2027-01-10', space: `space:${acme}` }, { query: 'Gunnar budget', from: '2027-01-04', until: '2027-01-10' }]) {
    const found = await carasClaude.call('search', input);
    assert.ok(!found.failed, found.text);
    assert.equal(found.text.split('\n\n').at(-1), 'The user has no mailbox or calendar connected to Homing that this search reaches.');
    for (const hers of [account.address, places.mailbox, places.calendar, events.review, mail.late, 'Northwind budget', 'Lunch']) assert.ok(!found.text.includes(hers), `${hers}\n${found.text}`);
  }
  assert.equal(microsoft.asked.graph, asked, 'Microsoft wasn’t asked anything');
  // Ana's own search of the same day has them.
  assert.ok((await claude.call('search', { from: '2027-01-05' })).text.includes(mail.late));
  await Promise.all([claude.close(), carasClaude.close()]);
});

test('calendar.list, for a client holding an old tool list, answers that the agenda is now search with days', async () => {
  const { claude, carasClaude } = await world();
  const asked = microsoft.asked.graph;
  assert.deepEqual(await claude.call('act', { action: 'calendar.list', input: { from: '2027-01-04', until: '2027-01-10' } }), { failed: true, text: 'The agenda is now `search` with from and until.' });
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
  for (const [input, said] of [
    [{ from: '2027-02-30' }, '"2027-02-30" isn\'t a day. Give days as YYYY-MM-DD, such as 2026-12-07.'],
    [{ from: 'today' }, '"today" isn\'t a day. Give days as YYYY-MM-DD, such as 2026-12-07.'],
    [{ from: '2027-01-04', until: 'next week' }, '"next week" isn\'t a day. Give days as YYYY-MM-DD, such as 2026-12-07.'],
    [{ from: '2027-01-10', until: '2027-01-04' }, 'until comes before from. Give the first day as from and the last as until.'],
    [{ from: '2027-01-01', until: '2027-03-05' }, "That's 64 days, and a search covers at most 62 at once. Ask for fewer days at a time."],
    [{ until: '2027-01-04' }, 'until goes with from: give the first day as from, and the last as until.'],
    [{}, 'Say what to look for: words as query, or days as from and until.'],
    [{ space: 'Acme' }, 'Say what to look for: words as query, or days as from and until.'],
  ] as const) {
    assert.deepEqual(await claude.call('search', input), { failed: true, text: said }, JSON.stringify(input));
  }
  assert.equal(microsoft.asked.graph, asked, 'Microsoft wasn’t asked anything');
  // 62 days is fine.
  const most = await claude.call('search', { from: '2027-01-01', until: '2027-03-03' });
  assert.ok(!most.failed && most.text.startsWith('From 2027-01-01 to 2027-03-03, whole days in UTC.'), most.text);
  await Promise.all([claude.close(), carasClaude.close()]);
});

test('a place that needs attention, or doesn’t answer in time, says so in one line, and the rest still answers', async () => {
  const { ana, acme, account, connection, events, claude, carasClaude } = await world();
  const link = new URL(`/spaces/${acme}/connections`, homing.url).toString();
  await as({ person: ana.id, direct: true }, (s) => addTask(s, { spaceId: acme, title: 'Send Gunnar the signed budget', due: '2027-01-05' }));

  // Slow mail: the agenda and tasks come within the time limit, with one line about the mailbox.
  microsoft.slow(account, 20_000);
  const started = performance.now();
  const slow = await claude.call('search', { from: '2027-01-05' });
  const took = performance.now() - started;
  microsoft.slow(account, 0);
  assert.ok(!slow.failed && took < searchTimeLimit + 1_000, `took ${Math.round(took)} ms`);
  assert.ok(slow.text.includes(`\n\nThe user's mailbox ${account.address} didn't answer within 2.5 seconds, so this leaves it out. Try again in a moment.`), slow.text);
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

test('the instructions name the five tools, say to load act before saying something can’t be done, and point days to search', async () => {
  const ana = await member(homing.url, 'Ana');
  const claude = await assistantOf(ana);
  const instructions = claude.client.getInstructions() ?? '';
  assert.match(instructions, /Homing has five tools: `context`, `search`, `read`, `remember` and `act`\. If your client loads tools when they're needed and `act` isn't loaded yet, load it before telling the user something can't be done\./);
  assert.match(instructions, /for what's on some days or what arrived then, `search` with `from` and `until`/);
  await claude.close();
});

test('the tool list is smaller than before days came to search', async () => {
  const ana = await member(homing.url, 'Ana');
  const claude = await assistantOf(ana);
  const { tools } = await claude.client.listTools();
  // 36,977 characters on main before this change, with calendar.list in act.
  assert.ok(JSON.stringify(tools).length < 36_977, `${JSON.stringify(tools).length} characters`);
  const search = tools.find((tool) => tool.name === 'search')!;
  assert.deepEqual(Object.keys(search.inputSchema.properties ?? {}), ['query', 'space', 'known', 'from', 'until']);
  assert.deepEqual(search.inputSchema.required ?? [], []);
  await claude.close();
});
