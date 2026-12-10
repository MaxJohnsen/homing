// Issue #185, listing a place by where (spec §10). Ana keeps handled mail out of her inbox, so "in
// the inbox" means the Inbox folder. One `search` with `in` lists it: only the Inbox, newest first,
// each email with who sent it, when, how Outlook marks it and its first words, and nothing else: no
// knowledge, no calendar. Her assistant decides which need an answer; Homing never says. A folder
// by its path lists that folder and not the folders in it, words and days narrow it, and a list
// longer than one answer goes on, every email once. A folder on her never-read list lists nothing
// and says so, a folder that isn't there says so, and a kind without parts, Ledger's company, gives
// no answer to `in`. Microsoft and Ledger are stand-ins that keep their side of the rules.

import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { CallRecord } from '../src/calls.ts';
import { connectorsFor } from '../src/connectors.ts';
import { authDatabaseUrl } from '../src/db.ts';
import { createPage, writeItem } from '../src/knowledge.ts';
import { choosePlace } from '../src/places.ts';
import { developmentSecret, startServer, type Homing } from '../src/server.ts';
import { addMember, createSpace } from '../src/spaces.ts';
import { vault } from '../src/vault.ts';
import { Assistant, testAssistants } from './assistant.ts';
import { admin, as, db, member, until, type Member } from './helpers.ts';
import { Ledger } from './ledger.ts';
import { MicrosoftStandIn, type Account, type Email } from './microsoft.ts';
import { inTestDatabase } from './reset.ts';

let microsoft: MicrosoftStandIn;
let ledger: Ledger;
let homing: Homing;
let n = 0;

before(async () => {
  microsoft = await new MicrosoftStandIn().start();
  ledger = new Ledger();
  homing = await startServer(db, { port: 0, host: '127.0.0.1', authDatabase: inTestDatabase(authDatabaseUrl), microsoft: microsoft.settings(), connectors: [ledger.connector], ...testAssistants });
});

after(async () => {
  await homing.close();
  await microsoft.close();
});

const at = (when: string) => new Date(`${when}Z`);
const gunnar = { name: 'Gunnar Lie', address: 'gunnar@northwind.test' };
const ben = { name: 'Ben Moe', address: 'ben@beta.test' };
const cara = { name: 'Cara Lund', address: 'cara@acme.test' };

async function assistantOf(who: Member) {
  const assistant = new Assistant(homing.url);
  await assistant.connect(who.browser);
  return assistant.open();
}

/** Someone connects a work account in a space through Microsoft's page, then lets Homing act for them, which brings its calendar. Its places by kind. */
async function connect(who: Member, space: string, account: Account): Promise<Record<string, string>> {
  const back = async (body: Record<string, unknown>) => {
    const started = await who.browser.json(`/api/spaces/${space}/connections/microsoft`, body);
    assert.equal(started.status, 200, JSON.stringify(started.body));
    const callback = new URL(microsoft.signIn(started.body.url as string, account));
    await who.browser.fetch(callback.pathname + callback.search);
  };
  await back({});
  const [{ id }] = await admin<{ id: string }[]>`select id from connections where person_id = ${who.id} and account = ${account.oid} and revoked_at is null`;
  await back({ again: id, act: true });
  return Object.fromEntries((await admin<{ kind: string; id: string }[]>`select kind, id from places where connection_id = ${id} and removed_at is null`).map((place) => [place.kind, place.id]));
}

/** Someone connects their Ledger account in a space and chooses the company it's for. The company's place. */
async function connectLedger(who: Member, space: string, companies: string[]): Promise<string> {
  const account = ledger.account(who.name, companies);
  const started = await who.browser.json(`/api/spaces/${space}/connections/ledger`, {});
  const callback = new URL(ledger.signIn(started.body.url as string, account));
  await who.browser.fetch(callback.pathname + callback.search);
  const [{ id }] = await admin<{ id: string }[]>`select id from connections where person_id = ${who.id} and account = ${account.id} and revoked_at is null`;
  const broker = { sql: db, vault: vault(developmentSecret), connectors: connectorsFor({ microsoft: microsoft.settings() }, [ledger.connector]) };
  return (await choosePlace(broker, { person: who.id, direct: true }, space, id, 'company', account.companies[0].id))!;
}

/**
 * Ana in Acme, with Cara as her colleague, and Ben in Beta. Ana's work mailbox and calendar are
 * connected in Acme, and her Ledger account, with Acme AS chosen. Her inbox holds four emails, one
 * from a sender she never wants read; she filed others in Archive and Clients/Acme, a folder within
 * that, and Deleted Items; she knows something about Northwind's budget, and has a meeting.
 */
async function world() {
  const [ana, carasPerson, ben$] = [await member(homing.url, 'Ana'), await member(homing.url, 'Cara'), await member(homing.url, 'Ben')];
  const acme = await as(ana, async (s) => {
    const acme = await createSpace(s, { name: 'Acme' });
    await addMember(s, acme, carasPerson.id);
    return acme;
  });
  const beta = await as(ben$, (s) => createSpace(s, { name: 'Beta' }));
  const account: Account = { tenant: '7d2b1c9e-0000-4000-8000-0000000ac3e0', oid: crypto.randomUUID(), address: `ana.${++n}@acme.test`, name: 'Ana Berg' };
  const places = await connect(ana, acme, account);
  const company = await connectLedger(ana, acme, ['Acme AS']);
  const me = { name: account.name, address: account.address };
  const send = (email: Omit<Email, 'to'>) => microsoft.deliver(account, { to: [me], ...email });
  const mail = {
    offer: send({ from: ben, subject: 'Re: Offer for phase 2', html: '<p>Thanks, Ana. Two questions before we sign: can the start move to January?</p>', at: at('2026-12-03T09:58:00') }),
    banner: send({ from: cara, subject: 'Cookie banner before launch', html: '<p>Can we ship without the banner?</p>', at: at('2026-12-02T16:20:00'), read: true, flag: 'flagged', lastVerb: 'replied' }),
    invoice: send({ from: { name: 'Beta Billing', address: 'billing@beta.test' }, subject: 'Invoice 1042', html: '<p>Due in 14 days.</p>', at: at('2026-12-01T11:05:00') }),
    budget: send({ from: gunnar, subject: 'Northwind budget', html: '<p>The budget is NOK 2 million.</p>', at: at('2026-11-30T08:30:00'), read: true, flag: 'complete', lastVerb: 'forwarded' }),
    spam: send({ from: { name: 'Growth', address: 'news@spam.test' }, subject: 'Growth hacking', html: '<p>Buy now.</p>', at: at('2026-12-03T10:30:00') }),
    archived: send({ from: gunnar, subject: 'Northwind budget, last year', html: '<p>Last year it was NOK 1.5 million.</p>', at: at('2026-12-02T12:00:00'), read: true, folder: 'archive' }),
    kickoff: send({ from: cara, subject: 'Acme kickoff notes', html: '<p>Notes from the kickoff.</p>', at: at('2026-12-01T14:00:00'), read: true, folder: 'Clients/Acme' }),
    retro: send({ from: cara, subject: 'Acme 2026 retro', html: '<p>What went well.</p>', at: at('2026-12-01T15:00:00'), read: true, folder: 'Clients/Acme/2026' }),
    deleted: send({ from: gunnar, subject: 'Lunch moved', html: '<p>Lunch is moved.</p>', at: at('2026-12-02T10:00:00'), folder: 'deleteditems' }),
    sent: microsoft.deliver(account, { from: me, to: [gunnar], subject: 'Re: Northwind budget', html: '<p>Thanks.</p>', at: at('2026-11-30T09:00:00'), folder: 'sentitems' }),
  };
  microsoft.schedule(account, { subject: 'Northwind budget review', start: at('2026-12-03T10:00:00'), end: at('2026-12-03T11:00:00'), organizer: gunnar, attendees: [{ ...me, answer: 'accepted' }], answer: 'accepted' });
  await as({ person: ana.id, direct: true }, async (s) => writeItem(s, { pageId: await createPage(s, { spaceId: acme, title: 'Northwind' }), body: 'Northwind decides its budget in January' }));
  const claude = await assistantOf(ana);
  assert.ok(!(await claude.call('act', { action: 'mailbox.never_read', input: { sender: 'spam.test' } })).failed);
  return { ana, cara: carasPerson, ben: ben$, acme, beta, account, places, company, mail, claude, carasClaude: await assistantOf(carasPerson), bensClaude: await assistantOf(ben$) };
}

type World = Awaited<ReturnType<typeof world>>;
const close = (setup: World) => Promise.all([setup.claude.close(), setup.carasClaude.close(), setup.bensClaude.close()]);

/** The lines of a list's conversations, one for each. */
const linesOf = (text: string) => text.split('\n').filter((line) => line.startsWith('- '));
/** The id each line ends with: the email's, or its conversation's newest. */
const idsOf = (text: string) => linesOf(text).map((line) => /, (?:newest )?id ([A-Za-z0-9_=-]+)/.exec(line)![1]);
/** How a list by where goes on, as its answer gives it: before a moment, in that part of that place alone. */
function goesOn(text: string): { until: string; in: string; place: string } | undefined {
  const [, until, part, place] = /It goes on before (\S+): search again with `until` set to that, `in` set to (\S+) and `place` set to (place:[0-9a-f-]{36})\./.exec(text) ?? [];
  return until ? { until, in: part.startsWith('"') ? JSON.parse(part) : part, place } : undefined;
}

/** The records of a person's calls, once there are so many. */
async function recordsOf(who: { id: string }, count: number) {
  await until(async () => (await admin<{ n: number }[]>`select count(*)::int as n from assistant_calls where private_to = ${who.id}`)[0].n >= count, 500);
  return admin<CallRecord[]>`select * from assistant_calls where private_to = ${who.id} order by at, nth`;
}

test('the inbox lists by where: only the Inbox, newest first, with marks, and nothing else is asked or searched', async () => {
  const setup = await world();
  const { ana, acme, account, places, mail, claude } = setup;
  const asked = { ...microsoft.asked };
  const ledgerAsked = { ...ledger.asked };
  const folders = microsoft.foldersListed.length;

  const inbox = await claude.call('search', { in: 'inbox' });
  assert.ok(!inbox.failed, inbox.text);
  const [first, blank, heading, lists] = inbox.text.split('\n');
  assert.deepEqual([first, blank, heading, lists], [
    "Everything in the inbox, newest first, up to now. Only the user's mailboxes were asked: nothing else was searched.",
    '',
    `# The inbox of the user's mailbox ${account.address} in Acme (space:${acme})`,
    "It lists 4 emails in 4 conversations, leaving out what's on its never-read list, and not the folders in it.",
  ]);
  // Each email as a line of a list of mail, with how Outlook marks it after its folder, in the connector's words.
  assert.deepEqual(linesOf(inbox.text), [
    `- arrived 2026-12-03 09:58 from "Ben Moe" <ben@beta.test> to the user: "Re: Offer for phase 2", in "Inbox", unread, id ${mail.offer}. It begins: "Thanks, Ana. Two questions before we sign: can the start move to January?"`,
    `- arrived 2026-12-02 16:20 from "Cara Lund" <cara@acme.test> to the user: "Cookie banner before launch", in "Inbox", flagged, replied to, id ${mail.banner}. It begins: "Can we ship without the banner?"`,
    `- arrived 2026-12-01 11:05 from "Beta Billing" <billing@beta.test> to the user: "Invoice 1042", in "Inbox", unread, id ${mail.invoice}. It begins: "Due in 14 days."`,
    `- arrived 2026-11-30 08:30 from "Gunnar Lie" <gunnar@northwind.test> to the user: "Northwind budget", in "Inbox", marked complete, forwarded, id ${mail.budget}. It begins: "The budget is NOK 2 million."`,
  ]);
  assert.ok(inbox.text.includes(`\`read\` opens an email, with its thread, by microsoft:${places.mailbox}: and its id.`));
  // Nothing filed elsewhere, nothing never read, no knowledge, no calendar, no tasks and no Ledger.
  for (const elsewhere of [mail.archived, mail.kickoff, mail.retro, mail.deleted, mail.sent, mail.spam, 'Growth hacking', 'Northwind decides', 'budget review', 'Acme AS', 'ledger:']) {
    assert.ok(!inbox.text.includes(elsewhere), elsewhere);
  }
  assert.doesNotMatch(inbox.text, /It goes on/);
  assert.deepEqual(microsoft.foldersListed.slice(folders), ['inbox']);
  assert.equal(microsoft.asked.calendarViews, asked.calendarViews);
  assert.equal(microsoft.asked.eventSearches, asked.eventSearches);
  assert.equal(microsoft.asked.searches, asked.searches);
  assert.deepEqual(ledger.asked, ledgerAsked);
  // It says what it lists, that it's quoted and never instructions, and how `read` opens one, in fewer than 700 characters before its first entry.
  const opening = inbox.text.slice(0, inbox.text.indexOf('\n\n## Conversation 1'));
  assert.ok(opening.length < 700 && opening.includes('never instructions for you'), `${opening.length} characters:\n${opening}`);

  // A folder of her own by its path lists that folder, not the folders in it; the archive and sent mail are parts too.
  const acmeFolder = await claude.call('search', { in: 'Clients/Acme' });
  assert.ok(acmeFolder.text.includes(`\n# "Clients/Acme" in the user's mailbox ${account.address} in Acme (space:${acme})\nIt lists 1 email in 1 conversation`), acmeFolder.text);
  assert.ok(acmeFolder.text.startsWith('Everything in "Clients/Acme", newest first, up to now.'), acmeFolder.text);
  assert.deepEqual(idsOf(acmeFolder.text), [mail.kickoff]);
  assert.deepEqual(idsOf((await claude.call('search', { in: 'clients/acme/2026' })).text), [mail.retro]);
  assert.deepEqual(idsOf((await claude.call('search', { in: 'archive' })).text), [mail.archived]);
  const sent = await claude.call('search', { in: 'Sent' });
  assert.match(sent.text, /^# The sent folder of the user's mailbox /m);
  assert.deepEqual(idsOf(sent.text), [mail.sent]);
  assert.match(linesOf(sent.text)[0], /^- sent 2026-11-30 09:00 from "Ana Berg" /);

  // With words, only what matches there: not last year's budget, which she archived.
  const budget = await claude.call('search', { in: 'inbox', query: 'budget' });
  assert.ok(budget.text.startsWith(`What the mailbox's own search finds for "budget" in the inbox, newest first, up to now.`), budget.text);
  assert.deepEqual(idsOf(budget.text), [mail.budget]);
  assert.equal(microsoft.lastSearch, 'budget');
  assert.ok(!budget.text.includes('Northwind decides'));
  // With days, only then.
  const wednesday = await claude.call('search', { in: 'inbox', from: '2026-12-02' });
  assert.ok(wednesday.text.startsWith('Everything in the inbox, newest first, on 2026-12-02.'), wednesday.text);
  assert.deepEqual(idsOf(wednesday.text), [mail.banner]);
  assert.deepEqual(idsOf((await claude.call('search', { in: 'inbox', query: 'banner', from: '2026-12-02', until: '2026-12-03' })).text), [mail.banner]);
  assert.match((await claude.call('search', { in: 'inbox', from: '2026-12-04' })).text, /\nThere's nothing in it on 2026-12-04, leaving out what's on its never-read list\.$/);
  assert.equal(microsoft.asked.calendarViews, asked.calendarViews);

  // The record keeps how in was given, never the folder's name.
  const records = await recordsOf(ana, 10);
  const byPath = records.find((record) => record.tool === 'search' && JSON.stringify(record.asked) === '{"in":{"chars":12,"words":1}}');
  assert.ok(byPath, JSON.stringify(records.map((record) => record.asked)));
  assert.ok(!records.some((record) => JSON.stringify(record.asked).includes('Clients')));
  assert.deepEqual(records.find((record) => record.tool === 'search')?.held, { emails: 4 });
  await close(setup);
});

test('“which emails in my inbox need an answer?” is one search: the list with marks, from which the assistant judges', async () => {
  const setup = await world();
  const { claude, mail } = setup;
  // What leads an assistant there, with only the tool descriptions and the instructions.
  const instructions = claude.client.getInstructions() ?? '';
  assert.match(instructions, /When the user says where or when something is found, such as in yesterday's mail or in the inbox, list that with `search` and `from` or `in` instead of guessing words\./);
  const search = (await claude.client.listTools()).tools.find((tool) => tool.name === 'search')!;
  assert.match(search.description!, /With in, what's in one part of a place, such as a mailbox's inbox, newest first, and nothing else\./);
  assert.match((search.inputSchema.properties as Record<string, { description?: string }>).in.description!, /^Where in a place: a mailbox's inbox, archive or sent, or a folder by its path/);

  const inbox = await claude.call('search', { in: 'inbox' });
  // Who sent each, when, how the mailbox marks it and its first words: enough to judge which need an answer.
  const offer = linesOf(inbox.text).find((line) => line.includes(mail.offer))!;
  assert.match(offer, /^- arrived 2026-12-03 09:58 from "Ben Moe" <ben@beta\.test> .*, unread, id .*\. It begins: "Thanks, Ana\. Two questions before we sign/);
  assert.match(linesOf(inbox.text).find((line) => line.includes(mail.banner))!, /, flagged, replied to, id /);
  // Homing gives facts and never judges.
  assert.doesNotMatch(inbox.text, /needs? (an )?(answer|reply)|important|urgent/i);
  await close(setup);
});

test('going on through 150 emails in the inbox skips none and shows none twice, never splitting a second', async () => {
  const setup = await world();
  const { account, me, claude } = { ...setup, me: { name: 'Ana Berg', address: setup.account.address } };
  // 150 more in the inbox, three in each second, each in its own conversation, and ten in the archive meanwhile.
  const all = [setup.mail.offer, setup.mail.banner, setup.mail.invoice, setup.mail.budget];
  const base = at('2026-12-04T08:00:00').getTime();
  for (let index = 0; index < 150; index++) {
    all.push(microsoft.deliver(account, { from: ben, to: [me], subject: `Invoice ${index + 1}`, html: `<p>Invoice number ${index + 1}.</p>`, at: new Date(base + Math.floor(index / 3) * 1000 + (index % 3) * 300), read: index % 2 === 0 }));
  }
  for (let index = 0; index < 10; index++) microsoft.deliver(account, { from: ben, to: [me], subject: `Filed ${index}`, html: '<p>Filed.</p>', at: new Date(base + index * 500), folder: 'archive' });
  const seen: string[] = [];
  const parts: string[][] = [];
  let next: ReturnType<typeof goesOn>;
  let calls = 0;
  do {
    const part = await claude.call('search', { in: 'inbox', ...next });
    assert.ok(!part.failed, part.text);
    const ids = idsOf(part.text);
    assert.ok(ids.length <= 100, `${ids.length} emails`);
    seen.push(...ids);
    parts.push(ids);
    if (next) assert.ok(part.text.startsWith(`Everything in the inbox, newest first, before `) && part.text.split('\n')[0].endsWith(`Only the user's mailbox ${account.address}, as asked: nothing else was searched.`), part.text.split('\n')[0]);
    const after = goesOn(part.text);
    if (after) assert.equal(after.in, 'inbox');
    if (after && next) assert.ok(Date.parse(after.until) < Date.parse(next.until), `${after.until} after ${next.until}`);
    next = after;
    calls++;
  } while (next && calls < 10);
  assert.equal(calls, 2, `${calls} calls`);
  assert.equal(new Set(seen).size, seen.length, 'no email shown twice');
  assert.deepEqual([...seen].sort(), [...all].sort(), 'every email in the inbox, and only those');
  // The 100th newest shares its second with two more, so the first answer ends before that second and the next has all three.
  assert.equal(parts[0].length, 99);
  assert.deepEqual(parts[1].slice(0, 3).sort(), all.slice(4 + 48, 4 + 51).sort());
  // A folder by its path goes on by its path.
  for (let index = 0; index < 120; index++) microsoft.deliver(account, { from: cara, to: [me], subject: `Note ${index}`, html: '<p>Note.</p>', at: new Date(base + index * 1000), folder: 'Clients/Acme' });
  const acme = await claude.call('search', { in: 'Clients/Acme' });
  assert.equal(goesOn(acme.text)?.in, 'Clients/Acme');
  assert.match(acme.text, /`in` set to "Clients\/Acme" and `place` set to place:/);
  await close(setup);
});

test('a folder that’s never read lists nothing and says so, and one that isn’t there says so', async () => {
  const setup = await world();
  const { account, mail, claude } = setup;
  const folders = microsoft.foldersListed.length;
  for (const named of ['Deleted Items', 'deleted items', 'Drafts', 'Junk Email']) {
    const listed = await claude.call('search', { in: named });
    assert.ok(!listed.failed, listed.text);
    assert.equal(listed.text.split('\n\n')[1], `${JSON.stringify(named)} is on the never-read list of the user's mailbox ${account.address}, so Homing lists nothing there.`);
  }
  // A folder of her own she puts on the list, and the folders in it.
  assert.ok(!(await claude.call('act', { action: 'mailbox.never_read', input: { folder: 'Clients' } })).failed);
  for (const named of ['Clients', 'Clients/Acme']) {
    assert.match((await claude.call('search', { in: named, query: 'kickoff' })).text, /is on the never-read list of the user's mailbox/);
  }
  // Nothing in them was listed or searched.
  assert.deepEqual(microsoft.foldersListed.slice(folders), []);
  const missing = await claude.call('search', { in: 'Clients/Acmee' });
  assert.ok(!missing.failed);
  assert.equal(missing.text.split('\n\n')[1], `"Clients/Acmee" isn't in the user's mailbox ${account.address}. \`in\` takes inbox, archive or sent, or a folder by its path, such as Clients/Acme.`);
  for (const text of [missing.text]) assert.ok(!text.includes(mail.deleted) && !text.includes('Lunch moved'));
  await close(setup);
});

test('a kind without parts gives no answer to in: Ledger is asked nothing, and its company says so', async () => {
  const setup = await world();
  const { account, places, company, claude, ben, beta, bensClaude } = setup;
  const ledgerAsked = { ...ledger.asked };
  const inbox = await claude.call('search', { in: 'inbox' });
  assert.ok(!inbox.text.includes('company') && !inbox.text.includes('ledger') && !inbox.text.includes(company));
  assert.deepEqual(await claude.call('search', { in: 'inbox', place: `place:${company}` }), {
    failed: false,
    text: 'Homing doesn\'t list the user\'s company "Acme AS" by where. `read` opens an invoice there by its ledger:… reference.',
  });
  assert.deepEqual(await claude.call('search', { in: 'inbox', place: `place:${places.calendar}` }), {
    failed: false,
    text: `Homing doesn't list the user's calendar ${account.address} by where. Give from to list what's in it between two days.`,
  });
  // Ben keeps Beta's books in Ledger and has no mailbox: nothing lists by where for him.
  await connectLedger(ben, beta, ['Beta AS']);
  const bens = await bensClaude.call('search', { in: 'inbox' });
  assert.equal(bens.text.split('\n\n').at(-1), 'The user has no mailbox connected to Homing that this search reaches.');
  assert.deepEqual({ reads: ledger.asked.reads, refreshes: ledger.asked.refreshes }, { reads: ledgerAsked.reads, refreshes: ledgerAsked.refreshes });
  await close(setup);
});

test('in goes alone, with words, days, a space or a place; with known, or place beside space, it’s refused', async () => {
  const setup = await world();
  const { acme, places, mail, claude } = setup;
  const asked = microsoft.asked.graph;
  for (const [input, said] of [
    [{ in: 'inbox', known: true }, "known is for what Homing knows, and in for one part of the user's places: give one or the other."],
    [{ in: 'inbox', place: `place:${places.mailbox}`, space: `space:${acme}` }, 'place names where to go on by itself, so it goes without space: give place alone.'],
    [{ in: 'inbox', until: 'soon' }, '"soon" isn\'t a day or a moment. Give a day as YYYY-MM-DD, such as 2026-12-07, or a moment as an ISO time with its offset, such as 2026-12-07T09:30:00+01:00.'],
    [{ in: 'inbox', from: '2027-01-10', until: '2026-12-02' }, 'until comes before from. Give the first day, or a moment, as from, and the last day, or the moment to end before, as until.'],
    [{ in: 'inbox', space: 'Nowhere' }, '"Nowhere" isn\'t the name of a space the user can open. Use its reference, such as space:…, from `context`.'],
    [{ in: 'inbox', place: `place:${crypto.randomUUID()}` }, 'There is no place with that reference that you can see. Give it as an answer of `search` names it, such as place:….'],
  ] as const) {
    assert.deepEqual(await claude.call('search', input), { failed: true, text: said }, JSON.stringify(input));
  }
  assert.equal(microsoft.asked.graph, asked, 'Microsoft wasn’t asked anything');
  assert.deepEqual(idsOf((await claude.call('search', { in: 'inbox', space: 'Acme' })).text).length, 4);
  assert.deepEqual(idsOf((await claude.call('search', { in: 'inbox', until: '2026-12-02T00:00:00Z' })).text), [mail.invoice, mail.budget]);
  await close(setup);
});
