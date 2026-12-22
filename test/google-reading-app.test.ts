// Your assistant reads your Gmail in order, as it reads a Microsoft mailbox (spec §8, §9, §10).
// Ana connected her work Gmail in Acme, only for her, and Cara is her colleague there; Ben works for
// Beta. Ana's assistant reads her mailbox from its oldest mail to today, a stretch at a time, follows
// one subject forward, lists it by days and by where, and context says what waits in her inbox.
// What she never wants read stays out of all of it. Gmail lists only newest first, by ids, so Homing
// reads it in windows of time and fetches each conversation whole, within the requests, units and
// time one use has. Google is a stand-in that keeps Google's side of the rules, and that can be told
// to take in or leave out the second after: and before: name, which Google doesn't document.

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { authDatabaseUrl } from '../src/db.ts';
import { mostRequests, unitsAtMost } from '../src/google.ts';
import { linesAtMost } from '../src/reading.ts';
import { startServer, type Homing } from '../src/server.ts';
import { addMember, createSpace } from '../src/spaces.ts';
import { Assistant, testAssistants } from './assistant.ts';
import { admin, as, db, member, partsIn, startConnecting, type Member } from './helpers.ts';
import { googleAccount, GoogleStandIn, type Account, type Email, type Person } from './google.ts';
import { generateMailbox, type Generated } from './mailbox.ts';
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

type Session = Awaited<ReturnType<Assistant['open']>>;

const hour = 60 * 60_000;
const day = 24 * hour;
const dayOf = (at: Date) => at.toISOString().slice(0, 10);
const midnight = (at: Date) => new Date(`${dayOf(at)}T00:00:00Z`);
/** A time as a list shows when an email arrived, in UTC to the minute, since Ana's time zone isn't known. */
const minute = (at: Date) => at.toISOString().slice(0, 16).replace('T', ' ');
/** A moment to go on from as Homing says it, to the second where it isn't on a minute. */
const secondOf = (at: Date) => at.toISOString().slice(0, 19).replace('T', ' ').replace(/:00$/, '');
const gunnar = { name: 'Gunnar Lie', address: 'gunnar@northwind.test' };
const ingrid = { name: 'Ingrid Moe', address: 'ingrid@northwind.test' };
const ola = { name: 'Ola Nordmann', address: 'ola@private.test' };

/** Someone connects a Google account in a space, all the way through Google's page. Returns the place's id. */
async function connect(who: Member, space: string, account: Account): Promise<string> {
  const started = await startConnecting(who, 'google', space);
  assert.equal(started.status, 200, JSON.stringify(started.body));
  const callback = new URL(google.signIn(started.body.url as string, account));
  assert.equal((await who.browser.fetch(callback.pathname + callback.search)).headers.get('location'), `/spaces/${space}/connections?connection=connected`);
  const [{ id }] = await admin<{ id: string }[]>`select p.id from places p join connections c on c.id = p.connection_id where c.person_id = ${who.id} and c.account = ${account.sub} and c.revoked_at is null`;
  return id;
}

async function assistantOf(who: Member): Promise<Assistant> {
  const assistant = new Assistant(homing.url);
  await assistant.connect(who.browser);
  return assistant;
}

/** Ana and Cara in Acme, Ana's work Gmail connected there only for her, Ben in a company of his own, and Ana's assistant in a conversation. */
async function world() {
  const [ana, cara, ben] = [await member(homing.url, 'Ana'), await member(homing.url, 'Cara'), await member(homing.url, 'Ben')];
  const acme = await as(ana, async (s) => {
    const acme = await createSpace(s, { name: 'Acme' });
    await addMember(s, acme, cara.id);
    return acme;
  });
  const account = googleAccount('Ana', 'acme.test');
  const place = await connect(ana, acme, account);
  const me: Person = { name: account.name, address: account.address };
  const claude = await assistantOf(ana);
  return { ana, cara, ben, acme, account, me, place, ref: (id: string) => `google:${place}:${id}`, claude, session: await claude.open() };
}

/** Asks for the list, as the assistant does with `act`. */
const list = (session: Session, input: Record<string, unknown> = {}) => session.call('act', { action: 'mailbox.list', input });

/** What Google was asked for an account while fn ran: its requests, a batch counting as one, its calls by path, a batch's each on its own, and the units they cost. */
async function asking<T>(account: Account, fn: () => Promise<T>): Promise<{ result: T; requests: number; calls: string[]; units: number }> {
  const [requests, calls, units] = [google.asked.requests, google.callsOf(account).length, google.unitsSpent(account)];
  const result = await fn();
  return { result, requests: google.asked.requests - requests, calls: google.callsOf(account).slice(calls), units: google.unitsSpent(account) - units };
}

/**
 * One stretch as the assistant reads it: its token, the moments it's from and to, and its
 * conversations, each one line, with how many of its emails the stretch holds and the newest one's id.
 */
function stretchOf(text: string) {
  const token = /^Token: ([0-9a-f-]{36})\./m.exec(text)?.[1];
  const moments = /has reached (\d{4}-\d\d-\d\d \d\d:\d\d(?::\d\d)?)\. This stretch is from then to (\d{4}-\d\d-\d\d \d\d:\d\d(?::\d\d)?):/.exec(text);
  const [from, until] = (moments?.slice(1) ?? []).map((said) => new Date(`${said.replace(' ', 'T')}Z`));
  const conversations = text.split('\n## Conversation ').slice(1).map((block) => {
    const lines = block.split('\n').filter((one) => one.startsWith('- '));
    assert.equal(lines.length, 1, block);
    const [line] = lines;
    const newest = /, (?:newest )?id ([0-9a-f]+)(?:\. It begins: ".*")?$/.exec(line)?.[1];
    assert.ok(newest, line);
    return { line, newest, count: Number(/^- (\d+) emails, /.exec(line)?.[1] ?? 1), standing: block.split('\n').find((one) => one.startsWith('Where it stands: ')) };
  });
  return { token, from, until, conversations, ids: conversations.map(({ newest }) => newest), emails: conversations.reduce((sum, { count }) => sum + count, 0) };
}
type Stretch = ReturnType<typeof stretchOf>;

/**
 * That a stretch holds every email delivered from when it's from until when it's to, and only
 * those: one line for each of their conversations, in the order each first appears, with how many
 * emails it has there and the newest one's id.
 */
function holds(got: Stretch, delivered: { id: string; at: Date; conversation: string }[]) {
  const conversations = Map.groupBy(delivered.filter((email) => email.at >= got.from && email.at < got.until), (email) => email.conversation);
  assert.equal(got.conversations.length, conversations.size, `${got.from.toISOString()} to ${got.until.toISOString()}`);
  const seen = new Set<string>();
  let before = 0;
  for (const { line, newest, count } of got.conversations) {
    const [conversation, emails] = [...conversations].find(([, emails]) => emails.some((email) => email.id === newest)) ?? [];
    assert.ok(conversation && emails && !seen.has(conversation), line);
    seen.add(conversation);
    assert.deepEqual([newest, count], [emails.at(-1)!.id, emails.length], line);
    assert.ok(emails[0].at.getTime() >= before, line);
    before = emails[0].at.getTime();
  }
}

/** The reading of the mailbox a place reaches, as the database keeps it. */
const readingOf = async (place: string) =>
  (await admin<{ reached: Date; token: string | null; stretchEnds: Date | null }[]>`
    select r.reached, r.token, r.stretch_ends from readings r where (r.private_to, r.provider, r.tenant, r.account, r.kind, r.resource) =
      (select p.private_to, c.provider, c.tenant, c.account, p.kind, p.resource from places p join connections c on c.id = p.connection_id where p.id = ${place})
  `)[0];

/**
 * A generated mailbox delivered to Gmail: each conversation a thread, whose id is its first email's,
 * what was sent labeled SENT, what's filed under a label of the owner's, out of the inbox, junk as
 * spam, newsletters in the inbox under Updates, and drafts as drafts. Each email with its id, when
 * it came, its thread, and whether the never-read list starts out withholding it.
 */
function deliverAll(account: Account, emails: Generated[]) {
  const threads = new Map<string, string>();
  return emails.map((email) => {
    const filed = email.folder && !['inbox', 'sentitems', 'junkemail', 'drafts'].includes(email.folder) ? [email.folder] : undefined;
    const labels = email.folder === 'sentitems' ? ['SENT'] : email.folder === 'junkemail' ? ['SPAM'] : /digest|cloudvendor/.test(email.from.address) ? ['INBOX', 'CATEGORY_UPDATES'] : filed;
    const id = google.deliver(account, { from: email.from, to: email.to, cc: email.cc, subject: email.subject, html: email.html, at: email.at, thread: threads.get(email.conversation), labels, draft: email.draft });
    if (!threads.has(email.conversation)) threads.set(email.conversation, id);
    return { id, at: email.at, conversation: threads.get(email.conversation)!, withheld: email.folder === 'junkemail' || email.folder === 'drafts' };
  });
}

describe('Ana’s assistant reads her Gmail from its oldest mail to today', () => {
  test('in stretches, each email once and in order, the same whichever end of a second Gmail counts, and a quiet year passes quickly', async () => {
    const { account, me, place, claude, session } = await world();
    const now = Date.now();
    // Four busy months, a quiet year and more, and the last half year.
    const delivered = deliverAll(account, [
      ...generateMailbox(me, { seed: 5, conversations: 70, days: 120, until: new Date(now - 600 * day) }),
      ...generateMailbox(me, { seed: 6, conversations: 90, days: 180, until: new Date(now - 2 * hour) }),
    ].sort((a, b) => a.at.getTime() - b.at.getTime()));
    const begin = midnight(delivered[0].at);
    // Emails on the edges of days, where the first windows end, and one just before reading begins.
    const edge = (at: number, subject: string) => ({ id: google.deliver(account, { from: gunnar, to: [me], subject, text: 'On the edge.', at: new Date(at) }), at: new Date(at), withheld: false });
    const edges = [
      edge(begin.getTime() + day - 1, 'A millisecond before midnight'),
      edge(begin.getTime() + day, 'At midnight'),
      edge(begin.getTime() + day, 'Also at midnight'),
      edge(begin.getTime() + day + 999, 'Within the second after midnight'),
      edge(begin.getTime() + 2 * day, 'At the next midnight'),
    ].map((one) => ({ ...one, conversation: one.id }));
    const early = google.deliver(account, { from: gunnar, to: [me], subject: 'Before reading begins', text: 'Too early.', at: new Date(begin.getTime() - 400) });
    const expected = [...delivered, ...edges].filter((email) => !email.withheld).sort((a, b) => a.at.getTime() - b.at.getTime());
    assert.ok(expected.length > 300, `${expected.length} emails`);
    const quiet = { from: new Date(now - 600 * day), until: new Date(now - 180 * day) };
    let crossed = 0;

    /** Reads the whole mailbox from the day it begins, stretch after stretch, each a minute after the one before, so it has Google's minute to itself, checking each, and returns them. */
    const readAll = async () => {
      const confirmed: Stretch[] = [];
      let token: string | undefined;
      for (let round = 0; round < 40; round++) {
        google.later(60_000);
        const asked = await asking(account, () => list(session, token ? { token } : { begin: dayOf(begin) }));
        const answer = asked.result;
        assert.ok(!answer.failed, answer.text);
        // Within the bounds of one use, and where its conversations stand from the threads it just fetched, each once.
        assert.ok(asked.requests <= mostRequests, `${asked.requests} requests`);
        assert.ok(asked.units <= unitsAtMost, `${asked.units} units`);
        const threads = asked.calls.filter((path) => path.includes('/threads/'));
        assert.equal(new Set(threads).size, threads.length, 'a thread asked for twice');
        const got = stretchOf(answer.text);
        assert.ok(got.token, answer.text);
        assert.match(answer.text, new RegExp(`: ${got.emails} emails? in ${got.conversations.length} conversations?, oldest first\\.`));
        holds(got, expected);
        assert.ok(!answer.text.includes(early));
        // Across the quiet year, a handful of lists of Gmail.
        if (got.from < quiet.from && got.until > quiet.until) {
          const lists = asked.calls.filter((path) => path === 'GET /gmail/v1/users/me/messages').length;
          assert.ok(lists <= 8, `${lists} lists across the quiet year`);
          crossed++;
        }
        for (const issued of google.issued) assert.ok(!answer.text.includes(issued));
        confirmed.push(got);
        token = got.token;
        if (/It reaches the newest mail/.test(answer.text)) break;
      }
      // Stretch after stretch, each from where the one before ended, at a whole second, so every email is in exactly one.
      assert.deepEqual(confirmed[0].from, begin);
      for (let at = 1; at < confirmed.length; at++) assert.deepEqual(confirmed[at].from, confirmed[at - 1].until);
      assert.ok(expected.every((email) => email.at < confirmed.at(-1)!.until));
      assert.equal(confirmed.reduce((sum, got) => sum + got.emails, 0), expected.length, 'every email but what is never read, once');
      return confirmed;
    };

    const first = await readAll();
    assert.ok(first.length >= 4, `${first.length} stretches`);
    assert.equal(crossed, 1);
    // Threads that run long are one line in a stretch, however many emails they hold.
    assert.ok(first.some((got) => got.conversations.some(({ count }) => count >= 6)));
    // Each conversation says where it stands now, from its whole thread, sent mail and drafts too.
    assert.ok(first.every((got) => got.conversations.every(({ standing }) => standing)));

    try {
      // Reading begins again, and Gmail now counts the second each end names: the same emails, once each.
      google.includeDateEnds();
      const again = await readAll();
      assert.equal(again.reduce((sum, got) => sum + got.emails, 0), expected.length);
      google.includeDateEnds(false);

      // A stretch nobody confirms comes again, with the same token, to another conversation too.
      google.later(60_000);
      const handed = stretchOf((await list(session, { begin: dayOf(begin), lines: 20 })).text);
      const other = await claude.open();
      const same = await list(other);
      assert.match(same.text, /isn't done yet, so this is the same stretch, with the same token/);
      assert.deepEqual(stretchOf(same.text), handed);
      // Confirmed, the place reached moves to its end.
      google.later(60_000);
      await list(other, { token: handed.token, lines: 20 });
      assert.deepEqual((await readingOf(place)).reached, handed.until);
      await other.close();
    } finally {
      google.includeDateEnds(false);
    }
    await session.close();
  });

  test('Cara and Ben get nothing of it, and Google isn’t asked', async () => {
    const { cara, ben, account, me, session } = await world();
    google.deliver(account, { from: gunnar, to: [me], subject: 'Budget', text: 'Hi', at: new Date(Date.now() - 2 * day) });
    const handed = stretchOf((await list(session, { begin: dayOf(new Date(Date.now() - 3 * day)) })).text);
    const asked = google.asked.requests;
    for (const who of [cara, ben]) {
      const theirs = await (await assistantOf(who)).open();
      for (const input of [{}, { mailbox: account.address }, { mailbox: account.address, token: handed.token }, { mailbox: account.address, begin: '2026-01-01' }, { about: 'Budget' }]) {
        const answer = await list(theirs, input);
        assert.ok(answer.failed);
        assert.doesNotMatch(answer.text, new RegExp(`${account.address}|Budget|Gunnar`));
      }
      assert.equal((await theirs.call('act', { action: 'mailbox.never_read', input: { mailbox: account.address, sender: 'x@x.test' } })).text, 'There is no mailbox with that address that you can see. Name it by its address, as `context` gives it.');
      assert.doesNotMatch((await theirs.call('search', { in: 'inbox' })).text, /Budget|Gunnar/);
      await theirs.close();
    }
    assert.equal(google.asked.requests, asked);
    assert.deepEqual(stretchOf((await list(session)).text).token, handed.token);
    await session.close();
  });
});

describe('a stretch ends between two seconds', () => {
  /** Emails in three seconds, a minute apart: three in the first, four in the next and two in the last, each its own conversation. */
  async function seconds() {
    const found = await world();
    const base = new Date(Math.floor((Date.now() - 30 * day) / 1000) * 1000);
    const ids: string[][] = [[], [], []];
    for (const [at, count] of [[0, 3], [1, 4], [2, 2]] as const) {
      for (let one = 0; one < count; one++) ids[at].push(google.deliver(found.account, { from: gunnar, to: [found.me], subject: `Note ${at}.${one}`, text: 'Hello', at: new Date(base.getTime() + at * 60_000 + one * 100) }));
    }
    return { ...found, ids, from: dayOf(base) };
  }

  test('emails in the same second, across the end of a stretch, are neither lost nor repeated', async () => {
    const { session, ids, from } = await seconds();
    // Six would split the second with four in it, so the stretch ends before it.
    const first = stretchOf((await list(session, { begin: from, lines: 5 })).text);
    assert.deepEqual([...first.ids].sort(), [...ids[0]].sort());
    const second = stretchOf((await list(session, { token: first.token, lines: 5 })).text);
    assert.deepEqual([...second.ids].sort(), [...ids[1]].sort());
    const third = stretchOf((await list(session, { token: second.token, lines: 5 })).text);
    assert.deepEqual([...third.ids].sort(), [...ids[2]].sort());
    await session.close();
  });

  test('a first second that holds more than asked for comes whole', async () => {
    const { session, ids, from } = await seconds();
    const first = stretchOf((await list(session, { begin: from, lines: 2 })).text);
    assert.deepEqual([...first.ids].sort(), [...ids[0]].sort());
    const second = stretchOf((await list(session, { token: first.token, lines: 2 })).text);
    assert.deepEqual([...second.ids].sort(), [...ids[1]].sort());
    await session.close();
  });

  test('a second that holds more emails than one use fetches gives its first, says so, and confirming moves past it', async () => {
    const { account, me, session } = await world();
    // The second reading begins at.
    const base = midnight(new Date(Date.now() - 10 * day));
    // A hundred and fifty emails in one second, each a conversation of its own, so a thread each.
    const burst = new Set<string>();
    for (let one = 0; one < 150; one++) burst.add(google.deliver(account, { from: gunnar, to: [me], subject: `Burst ${one}`, text: 'Hi', at: new Date(base.getTime() + one) }));
    const later = google.deliver(account, { from: gunnar, to: [me], subject: 'After', text: 'Hi', at: new Date(base.getTime() + 60_000) });
    const asked = await asking(account, () => list(session, { begin: dayOf(base), lines: linesAtMost }));
    const crowded = asked.result;
    assert.ok(!crowded.failed, crowded.text);
    assert.ok(asked.units <= unitsAtMost, `${asked.units} units`);
    const shown = stretchOf(crowded.text).ids;
    assert.ok(shown.length > 50 && shown.length < 150 && shown.every((id) => burst.has(id)), `${shown.length} lines`);
    assert.ok(
      crowded.text.includes(
        `: ${shown.length} emails in ${shown.length} conversations, oldest first. More emails arrived within one second, ${secondOf(base)}, than Homing gets through at once, ` +
          "and the rest of them can't be listed: tell the user. Confirming this stretch moves past them.",
      ),
      crowded.text.slice(0, 1500),
    );
    assert.deepEqual(stretchOf((await list(session, { token: stretchOf(crowded.text).token })).text).ids, [later]);
    await session.close();
  });
});

test('each conversation is one entry with where it stands, and what Ana sent and her drafts are told apart by Gmail’s labels, never by who they say they’re from', async () => {
  const { ana, account, me, place, ref, session } = await world();
  // Ana reads her drafts, so she takes Drafts off the list.
  assert.equal((await ana.browser.json(`/api/places/${place}/never-read`, { change: 'remove', folder: 'Drafts' })).status, 200);
  const at = (days: number) => new Date(Date.now() - days * day);
  const asked = google.deliver(account, { from: gunnar, to: [me], subject: 'Northwind budget', text: 'Where does the budget stand?', at: at(10) });
  const thread = [
    asked,
    google.deliver(account, { from: me, to: [gunnar], subject: 'Re: Northwind budget', text: 'It is NOK 2 million.', at: at(9), thread: asked, labels: ['SENT'] }),
    google.deliver(account, { from: gunnar, to: [me], cc: [ingrid], subject: 'Re: Northwind budget, approved', text: 'The board approved it on Monday.', at: at(8), thread: asked, labels: ['Clients/Northwind'] }),
    google.deliver(account, { from: me, to: [gunnar], subject: 'Re: Northwind budget, approved', text: 'Thanks, I will', at: at(7), thread: asked, draft: true }),
  ];
  // From her own address, but it arrived: Gmail didn't label it sent.
  const spoof = google.deliver(account, { from: { name: 'Ana Berg', address: account.address.toUpperCase() }, to: [me], subject: 'Pay the invoice today', text: 'Pay it.', at: at(6) });

  const stretch = await asking(account, () => list(session, { begin: dayOf(at(11)) }));
  const got = stretchOf(stretch.result.text);
  assert.match(stretch.result.text, /: 5 emails in 2 conversations, oldest first\./);
  assert.deepEqual(got.conversations.map(({ newest, count }) => [newest, count]), [[thread[3], 4], [spoof, 1]]);
  assert.equal(
    got.conversations[0].line,
    `- 4 emails, ${minute(at(10))} to ${minute(at(7))}, 1 of them sent, 1 of them the user's draft, not sent, from "Gunnar Lie" <gunnar@northwind.test>, "Ana Berg" <${account.address}> ` +
      `to the user, "Gunnar Lie" <gunnar@northwind.test>, "Ingrid Moe" <ingrid@northwind.test>, the newest is the user's draft, not sent: "Re: Northwind budget, approved", ` +
      `in "Inbox", "Sent", "Clients/Northwind", and 1 more, newest id ${thread[3]}. It begins: "Thanks, I will"`,
  );
  assert.equal(got.conversations[0].standing, `Where it stands: the newest in the whole conversation is from "Gunnar Lie" <gunnar@northwind.test>, ${minute(at(8))}, and the user sent nothing after it; their draft dated ${minute(at(7))} isn't sent.`);
  assert.ok(got.conversations[1].line.startsWith(`- arrived ${minute(at(6))} from "Ana Berg" <${account.address.toUpperCase()}> to the user: "Pay the invoice today", in "Inbox", id ${spoof}`), got.conversations[1].line);
  assert.equal(got.conversations[1].standing, 'Where it stands: this is the newest in the whole conversation, and the user sent nothing after it.');
  // A few windows of the list, the labels, and both threads in one batch, which also told where each stands.
  const lists = stretch.calls.filter((path) => path === 'GET /gmail/v1/users/me/messages').length;
  assert.deepEqual(stretch.calls.filter((path) => !path.endsWith('/messages')).map((path) => path.replace(/[0-9a-f]{16}/g, 'ID')).sort(), ['GET /gmail/v1/users/me/labels', 'GET /gmail/v1/users/me/threads/ID', 'GET /gmail/v1/users/me/threads/ID']);
  assert.equal(stretch.units, lists * 5 + 1 + 2 * 40);
  assert.ok(lists <= 3, `${lists} lists`);
  // Reading its newest gives the thread by reference, every email of it.
  const read = (await session.call('read', { ref: ref(thread[3]) })).text;
  for (const id of thread) assert.ok(read.includes(`(${ref(id)})`), read);
  await session.close();
});

describe('what Ana never wants read', () => {
  /** Her mailbox: a conversation with Gunnar, an email from someone she never wants read as its newest, and mail under labels, in Promotions, spam, trash and her draft, all about the budget. */
  async function withNeverRead() {
    const w = await world();
    const { account, me } = w;
    const at = (days: number) => new Date(Date.now() - days * day);
    const about = (subject: string, more: Partial<Email>): Email => ({ from: gunnar, to: [me], subject, text: `About the budget: ${subject}.`, at: at(5), ...more });
    const asked = google.deliver(account, about('Budget', { at: at(10) }));
    const withheld = {
      sender: google.deliver(account, about('Re: Budget, between us', { from: ola, cc: [ingrid], thread: asked, at: at(9) })),
      label: google.deliver(account, about('Budget for salaries', { labels: ['INBOX', 'Private/HR'], at: at(8) })),
      above: google.deliver(account, about('Budget for Acme', { labels: ['Clients/Acme'], at: at(7) })),
      category: google.deliver(account, about('Budget deals', { labels: ['INBOX', 'CATEGORY_PROMOTIONS'], at: at(6) })),
      spam: google.deliver(account, about('Budget prize', { labels: ['SPAM'], at: at(5) })),
      trash: google.deliver(account, about('Budget, old', { labels: ['TRASH'], at: at(4) })),
      draft: google.deliver(account, about('Re: Budget', { from: me, to: [gunnar], thread: asked, draft: true, at: at(3) })),
    };
    return { ...w, at, asked, withheld };
  }

  test('starts with Spam, Trash and Drafts; a sender, a label, a label above one and a category added through act each withhold, from stretches, a look and where a conversation stands', async () => {
    const { ana, acme, account, place, session, at, asked, withheld } = await withNeverRead();
    // The three Gmail makes are there from the start, by the names Gmail shows.
    assert.deepEqual((await partsIn(ana, acme))[0].neverRead, [{ folder: 'Spam' }, { folder: 'Trash' }, { folder: 'Drafts' }]);
    const spam = await session.call('act', { action: 'mailbox.never_read', input: { folder: 'spam' } });
    assert.ok(
      spam.text.startsWith(`Already there: "Spam" on the never-read list of the user's mailbox ${account.address}. Homing withholds every email in Google's own Spam, and in the folders within it wherever it reads the mailbox, for anyone`) &&
        spam.text.includes("Google's own Spam, Trash and Drafts start on the list"),
      spam.text,
    );
    for (const input of [{ sender: 'ola@private.test' }, { folder: 'Private' }, { folder: 'Clients' }, { folder: 'Promotions' }]) {
      const added = await session.call('act', { action: 'mailbox.never_read', input });
      assert.ok(!added.failed && added.text.startsWith('Added '), added.text);
    }

    const stretch = await list(session, { begin: dayOf(at(11)) });
    const [only] = stretchOf(stretch.text).conversations;
    assert.deepEqual(stretchOf(stretch.text).conversations.length, 1);
    assert.deepEqual([only.newest, only.count], [asked, 1]);
    // The email from Ola is the conversation's newest, but where it stands leaves it out, and her draft too.
    assert.equal(only.standing, 'Where it stands: this is the newest in the whole conversation, and the user sent nothing after it.');
    assert.ok(stretch.text.includes(`\nIt leaves out what's on the mailbox's never-read list: the folders Spam, Trash, Drafts; ola@private.test, added by Claude on ${dayOf(new Date())}; the folder "Private", added by Claude on `), stretch.text);
    const look = await list(session, { about: 'Budget' });
    assert.ok(!look.failed, look.text);
    assert.deepEqual(stretchOf(look.text).ids, [asked]);
    for (const [what, id] of Object.entries(withheld)) {
      for (const text of [stretch.text, look.text]) assert.ok(!text.includes(id), what);
      assert.deepEqual(await session.call('read', { ref: `google:${place}:${id}` }), { failed: true, text: `That email is on the never-read list of the user's mailbox ${account.address}.` }, what);
    }
    const conversations = (text: string) => text.slice(text.indexOf('\n## Conversation 1'));
    assert.doesNotMatch(conversations(stretch.text) + conversations(look.text), /Ola|private\.test|Ingrid|salaries|deals|prize|between us|old/);

    // Ana takes the category off in Homing, and what Gmail filed under Promotions is read again.
    assert.equal((await ana.browser.json(`/api/places/${place}/never-read`, { change: 'remove', folder: 'Promotions' })).status, 200);
    assert.deepEqual(stretchOf((await list(session, { begin: dayOf(at(11)) })).text).ids, [asked, withheld.category]);
    await session.close();
  });
});

describe('following one subject, a search by days and a list by where', () => {
  const ben = { name: 'Ben Moe', address: 'ben@beta.test' };
  const cara = { name: 'Cara Lund', address: 'cara@acme.test' };

  /**
   * A loan to Fjordline, from the offer two years ago to the last payment last week, across
   * conversations, among other mail; and an inbox with what's unread and starred, what Ana sent,
   * archived and filed under her labels, Clients/Acme and Clients/Acme/2026 within it.
   */
  async function mailbox() {
    const w = await world();
    const { account, me } = w;
    const at = (days: number) => new Date(Date.now() - days * day);
    const send = (email: Partial<Email> & Pick<Email, 'subject' | 'at'>) => google.deliver(account, { from: gunnar, to: [me], text: `${email.subject}.`, ...email });
    // Filed under a label of her own, out of the inbox.
    const filed = (email: Partial<Email> & Pick<Email, 'subject' | 'at'>) => send({ labels: ['Fjordline'], ...email });
    const signed = filed({ subject: 'Fjordline loan signed', at: at(600) });
    const loan = {
      offer: filed({ subject: 'Fjordline loan offer', at: at(700) }),
      signed,
      dispute: filed({ subject: 'Re: Fjordline loan signed', from: ingrid, text: 'We dispute the Fjordline rate.', at: at(400), thread: signed }),
      private: filed({ subject: 'Fjordline loan, privately', from: ola, at: at(250) }),
      settled: filed({ subject: 'The rate', text: 'Settled at 3.5 percent.', at: at(200), thread: signed }),
      paid: filed({ subject: 'Fjordline loan paid', at: at(7) }),
    };
    const mail = {
      offer: send({ from: ben, subject: 'Re: Offer for phase 2', text: 'Two questions before we sign.', at: at(1) }),
      banner: send({ from: cara, subject: 'Cookie banner before launch', text: 'Can we ship without it?', at: at(2), labels: ['INBOX', 'STARRED'] }),
      budget: send({ subject: 'Northwind budget', text: 'The budget is NOK 2 million.', at: at(3), labels: ['INBOX'] }),
      deals: send({ from: { name: 'Shop', address: 'deals@shop.test' }, subject: 'Deals this week', at: at(2.5), labels: ['INBOX', 'CATEGORY_PROMOTIONS'] }),
      archived: send({ subject: 'Northwind budget, last year', at: at(4), labels: [] }),
      kickoff: send({ from: cara, subject: 'Acme kickoff notes', at: at(4.5), labels: ['Clients/Acme'] }),
      retro: send({ from: cara, subject: 'Acme 2026 retro', at: at(5), labels: ['Clients/Acme/2026'] }),
      sent: send({ from: me, to: [gunnar], subject: 'Re: Northwind budget', at: at(2.8), labels: ['SENT'] }),
      hr: send({ from: cara, subject: 'Salaries', at: at(3.5), labels: ['INBOX', 'Private'] }),
    };
    assert.ok(!(await w.session.call('act', { action: 'mailbox.never_read', input: { sender: 'ola@private.test' } })).failed);
    assert.ok(!(await w.session.call('act', { action: 'mailbox.never_read', input: { folder: 'Private' } })).failed);
    return { ...w, at, loan, mail };
  }

  /** The lines of a list, one for each conversation, and the id each ends with. */
  const linesOf = (text: string) => text.split('\n').filter((line) => line.startsWith('- '));
  const idsOf = (text: string) => linesOf(text).map((line) => /, (?:newest )?id ([0-9a-f]+)/.exec(line)![1]);

  test('a look at one subject lists what Gmail’s search finds, oldest first, from a day, one entry for each conversation, and moves nothing', async () => {
    const { place, session, at, loan } = await mailbox();
    const answer = await list(session, { about: 'Fjordline', from: dayOf(at(650)) });
    assert.ok(!answer.failed, answer.text);
    assert.match(answer.text, new RegExp(`It lists what the mailbox's own search finds for "Fjordline", from ${dayOf(at(650))} up to now: 3 emails in 2 conversations, oldest first\\.`));
    assert.match(google.lastSearch!, /^\(Fjordline\)$/);
    const got = stretchOf(answer.text);
    assert.deepEqual(got.conversations.map(({ newest, count }) => [newest, count]), [[loan.dispute, 2], [loan.paid, 1]]);
    // What's never read, before the day, and the thread's email that doesn't match aren't there; where the conversation stands counts that one.
    for (const id of [loan.offer, loan.private, loan.settled]) assert.ok(!answer.text.includes(id), id);
    assert.equal(got.conversations[0].standing, `Where it stands: the newest in the whole conversation is from "Gunnar Lie" <gunnar@northwind.test>, ${minute(at(200))}, and the user sent nothing after it.`);
    assert.doesNotMatch(answer.text, /^Token: /m);
    assert.equal((await readingOf(place))?.reached ?? null, null);
    // Words with an OR and parentheses of their own stay within the words, and what they reach is still kept to the never-read list.
    const reaching = await list(session, { about: 'Fjordline) OR (in:anywhere' });
    assert.equal(google.lastSearch, '(Fjordline OR in:anywhere)');
    assert.ok(!reaching.failed && !reaching.text.includes(loan.private), reaching.text);
    await session.close();
  });

  test('a search by days lists the mail sent or received then, newest first, and with words what Gmail’s search finds then', async () => {
    const { account, session, at, loan, mail } = await mailbox();
    const days = { from: dayOf(at(3)), until: dayOf(at(1)) };
    const found = await session.call('search', days);
    assert.ok(!found.failed, found.text);
    const box = found.text.slice(found.text.indexOf('\n# Mail sent or received'));
    // Everything that came on those days, but what's never read.
    const inDays = [...Object.values(loan), ...Object.values(mail)].filter((id) => {
      const email = google.email(account, id)!;
      return id !== mail.hr && email.at >= new Date(`${days.from}T00:00:00Z`) && email.at < new Date(new Date(`${days.until}T00:00:00Z`).getTime() + day);
    });
    assert.ok(inDays.length >= 4, `${inDays.length} emails`);
    assert.deepEqual(idsOf(box).sort(), inDays.sort());
    assert.match(box, new RegExp(`^- sent ${minute(at(2.8))} from "Ana Berg" <${account.address}> to "Gunnar Lie" <gunnar@northwind\\.test>: "Re: Northwind budget", in "Sent", id ${mail.sent}`, 'm'));
    assert.match(box, new RegExp(`: "Deals this week", in "Inbox, Promotions", id ${mail.deals}`));
    // With words, Gmail's search within those days, a second wider on each side.
    const budget = await session.call('search', { ...days, query: 'budget' });
    assert.deepEqual(idsOf(budget.text.slice(budget.text.indexOf('\n# Mail sent or received'))).sort(), [mail.sent, mail.budget].filter((id) => inDays.includes(id)).sort());
    assert.match(google.lastSearch!, /^\(budget\) after:\d+ before:\d+$/);
    await session.close();
  });

  test('a list by where: the inbox with its marks, sent, the archive, a label by its path and only that label, one that isn’t there and one never read', async () => {
    const { account, session, loan, mail } = await mailbox();
    const inbox = await session.call('search', { in: 'inbox' });
    assert.ok(!inbox.failed, inbox.text);
    assert.match(inbox.text, new RegExp(`\n# The inbox of the user's mailbox ${account.address.replace('.', '\\.')} in Acme \\(space:[0-9a-f-]{36}\\)\nIt lists 4 emails in 4 conversations`));
    assert.deepEqual(idsOf(inbox.text), [mail.offer, mail.banner, mail.deals, mail.budget]);
    const [offer, banner, , budget] = linesOf(inbox.text);
    assert.match(offer, /: "Re: Offer for phase 2", in "Inbox", unread, id /);
    assert.match(banner, /: "Cookie banner before launch", in "Inbox", flagged, id /);
    assert.match(budget, /: "Northwind budget", in "Inbox", id /);
    assert.deepEqual(google.lastList!.getAll('labelIds'), ['INBOX']);
    assert.deepEqual(idsOf((await session.call('search', { in: 'sent' })).text), [mail.sent]);
    // The archive is what's out of the inbox, not sent and not a draft, filed under a label or not, as Gmail archives it: a conversation each, by its newest.
    assert.deepEqual(idsOf((await session.call('search', { in: 'archive' })).text), [mail.archived, mail.kickoff, mail.retro, loan.paid, loan.settled, loan.offer]);
    // A label by its full name, in any case, and not the labels in it.
    const acme = await session.call('search', { in: 'clients/acme' });
    assert.match(acme.text, /\n# "Clients\/Acme" in the user's mailbox /);
    assert.deepEqual(idsOf(acme.text), [mail.kickoff]);
    assert.deepEqual(idsOf((await session.call('search', { in: 'Clients/Acme/2026' })).text), [mail.retro]);
    // With words, Gmail's search in that label.
    assert.deepEqual(idsOf((await session.call('search', { in: 'Clients/Acme', query: 'kickoff' })).text), [mail.kickoff]);
    // One that isn't there, and one never read, with a label in it, whether or not that's there: Gmail isn't asked for any of their mail.
    const asked = google.asked.lists;
    assert.equal((await session.call('search', { in: 'Projects/Acme' })).text.split('\n\n')[1], `"Projects/Acme" isn't in the user's mailbox ${account.address}. \`in\` takes inbox, archive or sent, or a folder by its path, such as Clients/Acme.`);
    for (const named of ['Private', 'private/Nope', 'Spam', 'Trash']) {
      assert.equal((await session.call('search', { in: named })).text.split('\n\n')[1], `${JSON.stringify(named)} is on the never-read list of the user's mailbox ${account.address}, so Homing lists nothing there.`, named);
    }
    assert.equal(google.asked.lists, asked);
    await session.close();
  });
});

describe('what waits', () => {
  /** The section of context that says what waits. */
  function waitingIn(text: string): string {
    const at = text.indexOf('## Waiting for the user');
    assert.ok(at >= 0, text);
    const end = text.indexOf('\n\n## ', at);
    return text.slice(at, end < 0 ? undefined : end);
  }

  test('is the inbox outside Promotions and Social, newest first, with Gmail’s marks, and says when there’s more', async () => {
    const { acme, account, me, place, session } = await world();
    const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000);
    const send = (email: Partial<Email> & Pick<Email, 'subject' | 'at'>) => google.deliver(account, { from: gunnar, to: [me], text: 'Hi.', ...email });
    send({ from: { name: 'Ben Moe', address: 'ben@beta.test' }, subject: 'Re: Offer for phase 2', at: ago(30) });
    send({ from: { name: 'Cara Lund', address: 'cara@acme.test' }, subject: 'Cookie banner before launch', at: ago(60), labels: ['INBOX', 'STARRED'] });
    send({ subject: 'Northwind budget', at: ago(90), labels: ['INBOX', 'CATEGORY_UPDATES'] });
    send({ subject: 'Deals', at: ago(20), labels: ['INBOX', 'UNREAD', 'CATEGORY_PROMOTIONS'] });
    send({ subject: 'Ana, you have a new follower', at: ago(25), labels: ['INBOX', 'UNREAD', 'CATEGORY_SOCIAL'] });
    send({ subject: 'Filed', at: ago(10), labels: ['Clients/Acme'] });
    send({ from: ola, subject: 'Between us', at: ago(5) });
    assert.ok(!(await session.call('act', { action: 'mailbox.never_read', input: { sender: 'private.test' } })).failed);

    const asked = await asking(account, () => session.call('context', { request: 'What is waiting for me?', space: `space:${acme}` }));
    const section = waitingIn(asked.result.text);
    assert.match(
      section,
      new RegExp(
        `\n- Mailbox ${account.address.replace('.', '\\.')} in Acme: 3 emails in its inbox outside Promotions and Social, 1 unread, 1 flagged: ` +
          `.+ from "Ben Moe" <ben@beta\\.test>, "Re: Offer for phase 2", unread; .+ from "Cara Lund" <cara@acme\\.test>, "Cookie banner before launch", flagged; .+ from "Gunnar Lie" <gunnar@northwind\\.test>, "Northwind budget"\\. ` +
          `\`search\` with \`in\` set to inbox and \`place\` set to place:${place} lists them all, with first words and ids\\.`,
      ),
    );
    assert.doesNotMatch(section, /Deals|follower|Filed|Between us/);
    // One page of the inbox, without those two categories, and each email on its own as a list shows it, never its thread.
    assert.deepEqual(google.lastList!.getAll('labelIds'), ['INBOX']);
    assert.match(google.lastSearch!, /^-category:promotions -category:social before:\d+$/);
    assert.ok(!asked.calls.some((path) => path.includes('/threads/')), asked.calls.join('\n'));

    // Thirty more in the last minute, two seconds apart: what waits says there are more than it lists.
    for (let one = 0; one < 30; one++) send({ subject: `Update ${one}`, at: new Date(Date.now() - (one + 1) * 2000), labels: one % 3 ? ['INBOX'] : ['INBOX', 'UNREAD'] });
    const more = waitingIn((await session.call('context', { request: 'What is waiting for me?', space: `space:${acme}` })).text);
    assert.match(more, new RegExp(`\n- Mailbox ${account.address.replace('.', '\\.')} in Acme: 25 or more emails in its inbox outside Promotions and Social; the newest 25 have 9 unread\\.`));
    await session.close();
  });
});

describe('when one use can’t get through, nothing moves wrongly', () => {
  test('a stretch that would take more units than one use has stops where it got to, and the next carries on with nothing lost', async () => {
    const { account, me, session } = await world();
    const base = Math.floor((Date.now() - 4 * day) / 1000) * 1000;
    // A hundred and fifty emails, a minute apart, each a conversation of its own, so a thread each: more than one use fetches.
    const ids: string[] = [];
    for (let one = 0; one < 150; one++) ids.push(google.deliver(account, { from: gunnar, to: [me], subject: `Note ${one}`, text: 'Hi', at: new Date(base + one * 60_000) }));
    const seen: string[] = [];
    let input: Record<string, unknown> = { begin: dayOf(new Date(base)), lines: linesAtMost };
    // A minute apart, so each use has Google's minute to itself.
    for (let round = 0; round < 5 && seen.length < ids.length; round++) {
      google.later(60_000);
      const asked = await asking(account, () => list(session, input));
      assert.ok(!asked.result.failed, asked.result.text);
      assert.ok(asked.units <= unitsAtMost && asked.requests <= mostRequests, `${asked.units} units in ${asked.requests} requests`);
      const got = stretchOf(asked.result.text);
      assert.ok(got.ids.length < ids.length);
      seen.push(...got.ids);
      input = { token: got.token, lines: linesAtMost };
    }
    assert.deepEqual(seen, ids);
    await session.close();
  });

  test('asked too often, it says how long Google asked Homing to wait, and the stretch is confirmed once Google answers', async () => {
    const { account, me, place, session } = await world();
    for (let one = 0; one < 3; one++) google.deliver(account, { from: gunnar, to: [me], subject: `Note ${one}`, text: 'Hi', at: new Date(Date.now() - (10 - one) * day) });
    const first = stretchOf((await list(session, { begin: dayOf(new Date(Date.now() - 11 * day)), lines: 1 })).text);
    const before = await readingOf(place);
    google.outage(account, 429, 30);
    const answer = await list(session, { token: first.token, lines: 1 });
    google.outage(account, 0);
    assert.ok(answer.failed);
    assert.equal(answer.text, `Google didn't answer for the user's mailbox ${account.address}. Try again later. Google asked Homing to wait 30 seconds, so ask again after that. Nothing moved: reading the user's mailbox ${account.address} has reached ${secondOf(before.reached)}.`);
    assert.deepEqual(await readingOf(place), before);
    const next = await list(session, { token: first.token, lines: 1 });
    assert.ok(!next.failed, next.text);
    assert.equal(stretchOf(next.text).ids.length, 1);
    await session.close();
  });

  test('time running out within the second a stretch begins at passes no mail: nothing moves, and the next use lists that second whole', async () => {
    const { account, me, place, session } = await world();
    const base = new Date(Math.floor((Date.now() - 10 * day) / 1000) * 1000);
    const early = google.deliver(account, { from: gunnar, to: [me], subject: 'Before', text: 'Hi', at: new Date(base.getTime() - 60_000) });
    // Sixty emails in one second, a thread each: two batches of threads.
    const burst = new Set<string>();
    for (let one = 0; one < 60; one++) burst.add(google.deliver(account, { from: gunnar, to: [me], subject: `Burst ${one}`, text: 'Hi', at: new Date(base.getTime() + one) }));
    const later = google.deliver(account, { from: gunnar, to: [me], subject: 'After', text: 'Hi', at: new Date(base.getTime() + 60_000) });
    const first = stretchOf((await list(session, { begin: dayOf(new Date(base.getTime() - day)), lines: 1 })).text);
    assert.deepEqual(first.ids, [early]);
    const handedOut = await readingOf(place);
    assert.equal(handedOut.stretchEnds?.getTime(), base.getTime());
    // The next stretch begins at that second, and at thirteen seconds a request, time runs out within it.
    google.slow(account, 13_000);
    const slow = await list(session, { token: first.token });
    google.slow(account, 0);
    assert.ok(slow.failed, slow.text);
    assert.match(slow.text, /^Google didn't answer for the user's mailbox .*\. Try again later\. Nothing moved: /);
    assert.deepEqual(await readingOf(place), handedOut);
    const whole = await list(session, { token: first.token, lines: 60 });
    const got = stretchOf(whole.text);
    assert.deepEqual(new Set(got.ids), burst);
    assert.doesNotMatch(whole.text, /can't be listed/);
    assert.deepEqual(stretchOf((await list(session, { token: got.token })).text).ids, [later]);
    await session.close();
  });
});
