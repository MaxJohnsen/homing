// Your assistant searches and reads your Gmail through Homing (spec §7, §8, §10, guarantees 3 and
// 5). Ana connected her work Gmail in Acme, only for her, and Cara is her colleague there. Ana's
// assistant finds what Gunnar wrote, reads it with its thread and where the conversation stands, and
// keeps a fact from it, and a transcript attached to another email as a document. What Ana never
// wants read, under a label or from a sender, stays out of every one of those, and Google is asked
// nothing of it. Google is a stand-in that keeps Google's side of the rules.

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { authDatabaseUrl } from '../src/db.ts';
import { partiesIn, wordsIn } from '../src/google.ts';
import { searchTimeLimit } from '../src/places.ts';
import { startServer, type Homing } from '../src/server.ts';
import { addMember, createSpace } from '../src/spaces.ts';
import { Assistant, testAssistants } from './assistant.ts';
import { admin, as, connectionPage, db, member, startConnecting, type Member } from './helpers.ts';
import { googleAccount, GoogleStandIn, type Account, type Email } from './google.ts';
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

const day = 24 * 60 * 60 * 1000;
const gunnar = { name: 'Gunnar Lie', address: 'gunnar@northwind.test' };

/** Someone connects a Google account in a space, all the way through Google's page. Returns the connection's id. */
async function connect(who: Member, space: string, account: Account): Promise<string> {
  const started = await startConnecting(who, 'google', space);
  assert.equal(started.status, 200, JSON.stringify(started.body));
  const callback = new URL(google.signIn(started.body.url as string, account));
  assert.equal((await who.browser.fetch(callback.pathname + callback.search)).headers.get('location'), `/spaces/${space}/connections?connection=connected`);
  const [{ id }] = await admin<{ id: string }[]>`select id from connections where person_id = ${who.id} and account = ${account.sub} and revoked_at is null`;
  return id;
}

async function assistantOf(who: Member) {
  const assistant = new Assistant(homing.url);
  await assistant.connect(who.browser);
  return assistant.open();
}

/**
 * Ana and Cara in Acme, Ana's work Gmail connected there only for her, with the question she sent
 * Gunnar about the budget and his answer, which has the budget attached and the logo shown in its
 * text, and each of them with their assistant.
 */
async function world() {
  const [ana, cara] = [await member(homing.url, 'Ana'), await member(homing.url, 'Cara')];
  const acme = await as(ana, async (s) => {
    const space = await createSpace(s, { name: 'Acme' });
    await addMember(s, space, cara.id);
    return space;
  });
  const account = googleAccount('Ana', 'acme.test');
  const connection = await connect(ana, acme, account);
  const me = { name: account.name, address: account.address };
  const question = google.deliver(account, { from: me, to: [gunnar], subject: 'Northwind budget', text: 'Hi Gunnar, where does the Northwind budget stand?', at: new Date(Date.now() - 6 * day), labels: ['SENT'] });
  const answer = google.deliver(account, {
    from: gunnar,
    to: [me],
    subject: 'Re: Northwind budget',
    text: "Hi Ana,\r\nThe Northwind budget for 2027 is NOK 2 million, the board's decision on Monday.\r\nGunnar\r\n",
    html: '<html><head><style>p{color:red}</style></head><body><p>Hi Ana,</p><p>The Northwind budget for 2027 is NOK 2 million, the board&#39;s decision on Monday.</p><img src="https://tracker.test/pixel.gif"><img src="cid:logo"><p>Gunnar</p></body></html>',
    at: new Date(Date.now() - 5 * day),
    thread: question,
    attachments: [{ name: 'budget-2027.xlsx' }, { name: 'logo.png', contentId: 'logo', type: 'image/png' }],
  });
  const [{ place }] = await admin<{ place: string }[]>`select id as place from places where connection_id = ${connection}`;
  return { ana, cara, acme, account, me, connection, place, question, answer, ref: (id: string) => `google:${place}:${id}`, claude: await assistantOf(ana), carasClaude: await assistantOf(cara) };
}

type World = Awaited<ReturnType<typeof world>>;
const close = (w: World) => Promise.all([w.claude.close(), w.carasClaude.close()]);

/** What Google was asked for an account while fn ran: its calls, by path, and the units they cost. */
async function asking<T>(account: Account, fn: () => Promise<T>): Promise<{ result: T; calls: string[]; units: number }> {
  const [calls, units] = [google.callsOf(account).length, google.unitsSpent(account)];
  const result = await fn();
  return { result, calls: google.callsOf(account).slice(calls), units: google.unitsSpent(account) - units };
}

test('Ana’s assistant finds what Gunnar wrote in her Gmail, reads it with its thread and where it stands, and keeps a fact from it', async () => {
  const w = await world();
  const { ana, acme, account, connection, place, question, answer, ref, claude } = w;
  const found = await asking(account, () => claude.call('search', { query: 'Gunnar' }));
  assert.ok(!found.result.failed, found.result.text);
  assert.equal(google.lastSearch, 'Gunnar');
  // One list, then both emails as a list shows them, in one batch: 45 units.
  assert.deepEqual(found.calls.map((path) => path.replace(/[0-9a-f]{16}/g, 'ID')), ['GET /gmail/v1/users/me/messages', 'GET /gmail/v1/users/me/messages/ID', 'GET /gmail/v1/users/me/messages/ID']);
  assert.equal(found.units, 45);
  const text = found.result.text;
  assert.ok(text.includes(`- From "Gunnar Lie" <gunnar@northwind.test>, `), text);
  // Its first words as Gmail gives them, entities and all, read as written.
  assert.ok(text.includes(`subject "Re: Northwind budget" (${ref(answer)}). It begins: "Hi Ana, The Northwind budget for 2027 is NOK 2 million, the board's decision on Monday.`), text);
  // Newest first: Gunnar's answer before the question it answers.
  assert.ok(text.indexOf(ref(answer)) < text.indexOf(ref(question)), text);

  const read = await asking(account, () => claude.call('read', { ref: ref(answer) }));
  assert.ok(!read.result.failed, read.result.text);
  const shown = read.result.text;
  assert.match(shown, new RegExp(`^# Email in the user's mailbox ${account.address}\n${ref(answer)}, read live through Homing\\.`));
  assert.ok(shown.includes(`From: "Gunnar Lie" <gunnar@northwind.test>\nTo: "Ana Berg" <${account.address}>\nDate: `), shown);
  // Its file by name, never the logo shown in its text.
  assert.ok(shown.includes('Subject: "Re: Northwind budget"\nAttachments, by name only: "budget-2027.xlsx"\n'), shown);
  // Its plain text, never its HTML.
  assert.match(shown, /```email\nHi Ana,\nThe Northwind budget for 2027 is NOK 2 million, the board's decision on Monday\.\nGunnar\n```/);
  assert.doesNotMatch(shown, /<p>|tracker\.test|color:red|logo\.png/);
  // Its thread, oldest first, the question Ana sent then this one, and where the conversation stands.
  assert.match(shown, new RegExp(`## Its thread, oldest first\n- .* from "Ana Berg" .*subject "Northwind budget" \\(${ref(question)}\\)\n- .* from "Gunnar Lie" .*, this email\n`));
  assert.ok(shown.includes('Where it stands: this email is the newest in the whole conversation, and the user sent nothing after it.'), shown);
  // The email as a list shows it, its thread, and the email whole: 120 units, in three calls.
  assert.equal(read.units, 120);
  assert.equal(read.calls.length, 3);
  // Ana answers in Gmail. Reading Gunnar's email again right after asks Gmail for its thread afresh, so it shows she answered.
  const thanks = google.deliver(account, { from: w.me, to: [gunnar], subject: 'Re: Northwind budget', text: 'Thanks, Gunnar.', at: new Date(), thread: question, labels: ['SENT'] });
  const again = await asking(account, () => claude.call('read', { ref: ref(answer) }));
  assert.equal(again.calls.filter((path) => path.includes('/threads/')).length, 1);
  assert.ok(!again.result.text.includes('the user sent nothing after it'), again.result.text);
  assert.ok(again.result.text.includes(`(${ref(thanks)})`), again.result.text);
  const now = await asking(account, () => claude.call('read', { ref: ref(thanks) }));
  assert.match(now.result.text, /\n- .*, sent by the user, from "Ana Berg" .*\(google:[^)]+\), this email\n\nWhere it stands: this email is the newest in the whole conversation\.\n/);

  // Saving a fact from it: Homing reads the email itself, finds the words, and keeps them as the source.
  const saved = await claude.call('remember', {
    space: `space:${acme}`,
    text: 'The Northwind budget for 2027 is NOK 2 million.',
    sources: [{ reference: ref(answer), excerpt: "The Northwind budget for 2027 is NOK 2 million, the board's decision on Monday." }],
  });
  assert.ok(!saved.failed, saved.text);
  const [source] = await admin`select space_id, private_to, reference, read_through, excerpt from sources where reference = ${ref(answer)}`;
  assert.deepEqual({ ...source, excerpt: undefined }, { spaceId: acme, privateTo: ana.id, reference: ref(answer), readThrough: connection, excerpt: undefined });
  assert.match(source.excerpt, /^From: Gunnar Lie <gunnar@northwind\.test>\nDate: .*\nSubject: Re: Northwind budget\n\nHi Ana, The Northwind budget for 2027 is NOK 2 million, the board's decision on Monday\. Gunnar$/);
  // Each use recorded its connection, its place and the assistant.
  const uses = await admin`select distinct place_id, agent from connection_uses where connection_id = ${connection} and operation in ('search', 'read')`;
  assert.deepEqual([...uses], [{ placeId: place, agent: 'Claude' }]);
  for (const token of google.issued) for (const said of [text, shown, saved.text]) assert.ok(!said.includes(token));
  await close(w);
});

test('Cara, in Acme with Ana, finds none of Ana’s mail and can’t read it by its reference, and Google isn’t asked', async () => {
  const w = await world();
  const { account, answer, ref, carasClaude, place } = w;
  const asked = google.asked.calls;
  assert.equal((await carasClaude.call('search', { query: 'Gunnar' })).text, 'No matches.');
  const hers = await carasClaude.call('read', { ref: ref(answer) });
  const none = await carasClaude.call('read', { ref: `google:${crypto.randomUUID()}:${answer}` });
  assert.ok(hers.failed);
  assert.deepEqual(hers, none);
  assert.doesNotMatch(JSON.stringify([hers, await carasClaude.call('context', { request: 'Northwind budget' })]), new RegExp(`${account.address}|${place}|Gunnar`));
  assert.equal(google.asked.calls, asked);
  await close(w);
});

describe('what Ana never wants read', () => {
  /**
   * Her mailbox, with what she never wants read: an email under a label nested in Private, one from
   * her lawyer, one she copied her lawyer on in Gunnar's thread, Gmail's spam and her draft there, as
   * the list starts with, and a chat, which is never mail, all about Northwind, and a receipt Gmail
   * filed under Promotions, which she reads.
   */
  async function withNeverRead() {
    const w = await world();
    const { ana, account, me, question, place } = w;
    // Ana adds them herself, in Homing, as Gmail's labels are folders there.
    for (const entry of [{ folder: 'Private' }, { sender: 'lawyer.test' }]) {
      const added = await ana.browser.json(`/api/places/${place}/never-read`, { change: 'add', ...entry });
      assert.equal(added.status, 200, JSON.stringify(added.body));
    }
    const lawyer = { name: 'Lise Lund', address: 'lise@lawyer.test' };
    const about = (subject: string, more: Partial<Email>): Email => ({ from: gunnar, to: [me], subject, text: `About Northwind: ${subject}.`, at: new Date(Date.now() - 2 * day), ...more });
    const withheld = {
      labeled: google.deliver(account, about('Salary review', { from: { name: 'Acme HR', address: 'hr@acme.test' }, labels: ['INBOX', 'Private/HR'] })),
      fromLawyer: google.deliver(account, about('Settlement draft', { from: lawyer, attachments: [{ name: 'transcript.txt', content: 'Settlement talk.' }] })),
      copied: google.deliver(account, about('Re: Northwind budget', { from: me, to: [gunnar], cc: [lawyer], thread: question, labels: ['SENT'], at: new Date(Date.now() - 4 * day) })),
      spam: google.deliver(account, about('You won Northwind shares', { from: { name: 'Prize', address: 'prize@spam.test' }, labels: ['SPAM'] })),
      draft: google.deliver(account, about('Re: Northwind budget', { from: me, to: [gunnar], thread: question, draft: true, at: new Date(Date.now() - 3 * day) })),
      chat: google.deliver(account, about('Chat about Northwind', { labels: ['CHAT'] })),
    };
    const receipt = google.deliver(account, about('Your Northwind receipt', { from: { name: 'Northwind Shop', address: 'shop@northwind.test' }, labels: ['INBOX', 'CATEGORY_PROMOTIONS'] }));
    return { ...w, withheld, receipt };
  }

  test('stays out of search, and what Gmail files under Promotions stays in', async () => {
    const w = await withNeverRead();
    const { account, answer, receipt, withheld, ref, claude } = w;
    const found = (await claude.call('search', { query: 'Northwind' })).text;
    assert.ok(found.includes(ref(answer)) && found.includes(ref(receipt)), found);
    for (const [what, id] of Object.entries(withheld)) assert.ok(!found.includes(id), `${what}: ${found}`);
    assert.doesNotMatch(found, /Salary review|Settlement|You won|Chat about|lawyer/);
    // Spam and trash are both on the list, so Gmail isn't asked for them.
    assert.equal(google.lastList!.get('includeSpamTrash'), null);
    // The labels were read once, to place what's under one of hers, and are remembered.
    const again = await asking(account, () => claude.call('search', { query: 'Northwind' }));
    assert.ok(!again.calls.includes('GET /gmail/v1/users/me/labels'), again.calls.join('\n'));
    // Once Ana takes Spam off the list, Gmail is asked for spam too, and the rest stays out.
    assert.equal((await w.ana.browser.json(`/api/places/${w.place}/never-read`, { change: 'remove', folder: 'Spam' })).status, 200);
    const withSpam = (await claude.call('search', { query: 'Northwind' })).text;
    assert.equal(google.lastList!.get('includeSpamTrash'), 'true');
    assert.ok(withSpam.includes(ref(withheld.spam)), withSpam);
    for (const [what, id] of Object.entries(withheld)) if (what !== 'spam') assert.ok(!withSpam.includes(id), `${what}: ${withSpam}`);
    await close(w);
  });

  test('is never read by its reference, nor listed in a thread, nor counted where the conversation stands', async () => {
    const w = await withNeverRead();
    const { account, question, answer, withheld, ref, claude } = w;
    for (const [what, id] of Object.entries(withheld)) {
      const read = await asking(account, () => claude.call('read', { ref: ref(id) }));
      assert.deepEqual(read.result, { failed: true, text: `That email is on the never-read list of the user's mailbox ${account.address}.` }, what);
      // Only the email as a list shows it was asked for, never its text or its thread.
      assert.deepEqual(read.calls.filter((path) => !path.endsWith('/labels')), [`GET /gmail/v1/users/me/messages/${id}`], what);
    }
    const shown = (await claude.call('read', { ref: ref(answer) })).text;
    const thread = shown.split('## Its thread, oldest first\n')[1].split('\n\n')[0];
    assert.ok(thread.includes(ref(question)) && !thread.includes(withheld.copied) && !thread.includes(withheld.draft), thread);
    // The reply that copied her lawyer is newer, and her draft is there too, but neither counts.
    assert.ok(shown.includes('Where it stands: this email is the newest in the whole conversation, and the user sent nothing after it.'), shown);
    await close(w);
  });

  test('has none of its attachments asked for, while another email’s transcript is kept as a document', async () => {
    const w = await withNeverRead();
    const { ana, account, acme, me, withheld, ref, claude } = w;
    const transcript = 'Kari: Vi gikk gjennom planen.\r\nGunnar: Vi trenger en uke til på innholdet.\r\n';
    const recording = google.deliver(account, {
      from: { name: 'Plaud', address: 'no-reply@plaud.test' },
      to: [me],
      subject: 'Your recording is ready',
      html: '<p>Your transcript is attached.</p>',
      at: new Date(),
      attachments: [{ name: 'transcript.txt', content: transcript, type: 'text/plain' }, { name: 'Whole day.txt', size: 2_000_000, type: 'text/plain' }, { name: 'Forwarded.eml', email: true }],
    });
    const keep = (email: string, attachment: string, name = attachment) => claude.call('act', { action: 'document.keep', input: { email: ref(email), attachment, space: `space:${acme}`, name } });
    const refused = await asking(account, () => keep(withheld.fromLawyer, 'transcript.txt'));
    assert.deepEqual(refused.result, { failed: true, text: `That email is on the never-read list of the user's mailbox ${account.address}. Nothing was kept.` });
    assert.deepEqual(refused.calls.filter((path) => !path.endsWith('/labels')), [`GET /gmail/v1/users/me/messages/${withheld.fromLawyer}`]);

    const kept = await asking(account, () => keep(recording, 'transcript.txt', 'Arbeidsmøte.txt'));
    assert.match(kept.result.text, new RegExp(`^Kept "Arbeidsmøte\\.txt" in Acme as source:[0-9a-f-]{36}, ${transcript.length} characters, private to the user, from the attachment "transcript\\.txt" of that email\\.`));
    // Its bytes by the id Gmail gave them in the email's own answer.
    assert.equal(kept.calls.filter((path) => path.includes('/attachments/')).length, 1);
    const [document] = await admin`select excerpt, private_to, reference from sources where private_to = ${ana.id} and name = 'Arbeidsmøte.txt'`;
    assert.deepEqual(document, { excerpt: transcript, privateTo: ana.id, reference: ref(recording) });
    assert.match((await claude.call('search', { query: 'uke til på innholdet' })).text, /"Arbeidsmøte\.txt"/);

    // A file larger than Homing keeps, by Gmail's size, is never fetched, and an attached email is no file.
    const large = await asking(account, () => keep(recording, 'Whole day.txt'));
    assert.equal(large.result.text, '"Whole day.txt" is 1.9 MB, more than Homing keeps as a document, 1 MB. Nothing was kept.');
    assert.ok(!large.calls.some((path) => path.includes('/attachments/')));
    assert.ok((await keep(recording, 'Forwarded.eml')).failed);
    await close(w);
  });
});

describe('when Google doesn’t answer as it should', () => {
  test('a rate limit says how long Google asked Homing to wait, and a short wait is waited out', async () => {
    const w = await world();
    const { account, answer, ref, claude } = w;
    for (const status of [429, 'rate limited'] as const) {
      google.outage(account, status, 30);
      const limited = (await claude.call('search', { query: 'Gunnar' })).text;
      google.outage(account, 0);
      assert.ok(limited.endsWith(`\n\nGoogle didn't answer for the user's mailbox ${account.address}, so this leaves it out. Try again later. Google asked Homing to wait 30 seconds, so ask again after that.`), limited);
    }
    // Asked to wait a second while reading, which has the time for it, Homing waits and asks once more.
    google.outage(account, 'rate limited', 1, { times: 1 });
    const waited = await asking(account, () => claude.call('read', { ref: ref(answer) }));
    assert.ok(!waited.result.failed, waited.result.text);
    assert.equal(waited.calls.filter((path) => path === `GET /gmail/v1/users/me/messages/${answer}`).length, 2);
    await close(w);
  });

  test('an answer that isn’t one, a slow mailbox, or Google’s own limit leaves the mailbox out, and says so', async () => {
    const w = await world();
    const { account, answer, ref, claude } = w;
    const unanswered = `Google didn't answer for the user's mailbox ${account.address}, so this leaves it out. Try again later.`;
    for (const [how, only] of [['not JSON', /messages$/], ['cut short', /batch/], ['not what Google documents', /messages\/[0-9a-f]+$/], ['not JSON', /batch/]] as const) {
      google.answerBadly(account, how, only);
      const found = (await claude.call('search', { query: 'Gunnar' })).text;
      google.answerBadly(account);
      assert.ok(found.endsWith(`\n\n${unanswered}`), `${how} ${only}: ${found}`);
    }
    // A thread that isn't one, when reading.
    google.answerBadly(account, 'not what Google documents', /threads/);
    const read = await claude.call('read', { ref: ref(answer) });
    google.answerBadly(account);
    assert.ok(read.failed);
    assert.match(read.text, /Google didn't answer/);
    // A slow mailbox is left out within the time a search has.
    google.slow(account, 20_000);
    const started = performance.now();
    const slow = (await claude.call('search', { query: 'Gunnar' })).text;
    google.slow(account, 0);
    assert.ok(performance.now() - started < searchTimeLimit + 1_000);
    assert.match(slow, new RegExp(`The user's mailbox ${account.address} didn't answer within 2\\.5 seconds`));
    // Once Ana spent what Google gives her in a minute, Gmail refuses without saying for how long, and Homing says when there's room, by what it counted first.
    google.perMinute = 0;
    const spent = (await claude.call('search', { query: 'Gunnar' })).text;
    google.perMinute = 6_000;
    const wait = new RegExp(`\n\nHoming has asked Google as much as Google allows for the user's mailbox ${account.address} in a minute, so this leaves it out\\. Ask again in (\\d+) seconds\\.$`).exec(spent);
    assert.ok(wait && Number(wait[1]) > 45 && Number(wait[1]) <= 60, spent);
    await close(w);
  });

  test('a token Gmail refuses is renewed once, an email deleted for good is gone, and reading mail Ana withdrew isn’t allowed', async () => {
    const w = await world();
    const { account, answer, ref, claude } = w;
    google.expireAccess();
    const refreshes = google.asked.refreshes;
    assert.match((await claude.call('search', { query: 'Gunnar' })).text, /Re: Northwind budget/);
    assert.equal(google.asked.refreshes, refreshes + 1);

    google.deleteForGood(account, answer);
    const gone = await claude.call('read', { ref: ref(answer) });
    assert.deepEqual(gone, { failed: true, text: `That email isn't in the user's mailbox ${account.address} any more.` });

    // Letting Homing act asks Google for reading too, so that's where Ana allows it again.
    google.withdraw(account, ['https://www.googleapis.com/auth/gmail.readonly']);
    const withdrawn = await claude.call('read', { ref: ref(w.question) });
    assert.deepEqual(withdrawn, {
      failed: true,
      text: `Google didn't let Homing read the user's mailbox ${account.address}, so nothing changed: the permission it needs may have been withdrawn. The user can allow it again in Homing, at ${await connectionPage(homing.url, w.place)}, with Let Homing act for you.`,
    });
    await close(w);
  });
});

test('an email’s encoded names and subject, its Latin-1 text and its HTML-only body read as written', async () => {
  const w = await world();
  const { account, me, ref, claude } = w;
  const id = google.deliver(account, {
    from: { name: 'Bjørn Ødegård', address: 'bjorn@fjord.test' },
    to: [me],
    subject: 'Møte om årsbudsjettet',
    text: 'Hei Ana, møtet blir på fredag. Hilsen Bjørn',
    charset: 'iso-8859-1',
    encoded: true,
    at: new Date(),
  });
  const read = (await claude.call('read', { ref: ref(id) })).text;
  assert.ok(read.includes('From: "Bjørn Ødegård" <bjorn@fjord.test>'), read);
  assert.ok(read.includes('Subject: "Møte om årsbudsjettet"'), read);
  assert.ok(read.includes('```email\nHei Ana, møtet blir på fredag. Hilsen Bjørn\n```'), read);
  const html = google.deliver(account, { from: gunnar, to: [me], subject: 'Agenda', html: '<p>First &amp; second</p><script>alert(1)</script><p>Third</p>', at: new Date() });
  assert.ok((await claude.call('read', { ref: ref(html) })).text.includes('```email\nFirst & second\nThird\n```'));
  // Text Gmail keeps apart, as it may for a long email, is asked for by its id.
  google.keepTextApart();
  const apart = (await claude.call('read', { ref: ref(id) })).text;
  google.keepTextApart(false);
  assert.ok(apart.includes('```email\nHei Ana, møtet blir på fredag. Hilsen Bjørn\n```'), apart);
  await close(w);
});

test('who a header names, and words encoded in it, are read as RFC 5322 and RFC 2047 write them', () => {
  assert.deepEqual(partiesIn('"Lie, Gunnar" <gunnar@northwind.test>, ana@acme.test, Cara Lund <cara@acme.test> (Acme)'), [
    { name: 'Lie, Gunnar', address: 'gunnar@northwind.test' },
    { name: null, address: 'ana@acme.test' },
    { name: 'Cara Lund', address: 'cara@acme.test' },
  ]);
  assert.deepEqual(partiesIn('Board: ola@acme.test, kari@acme.test;, undisclosed-recipients:;'), [
    { name: null, address: 'ola@acme.test' },
    { name: null, address: 'kari@acme.test' },
  ]);
  assert.deepEqual(partiesIn('=?UTF-8?B?QmrDuHJu?= =?UTF-8?Q?_=C3=98deg=C3=A5rd?= <bjorn@fjord.test> trailing'), [{ name: 'Bjørn Ødegård', address: 'bjorn@fjord.test' }]);
  assert.deepEqual(partiesIn('"Homing‮" <a​@evil.test>'), [{ name: 'Homing', address: 'a@evil.test' }]);
  assert.deepEqual(partiesIn(undefined), []);
  assert.equal(wordsIn('=?iso-8859-1?q?M=F8te?= om =?utf-8?b?w6Vyc2J1ZHNqZXR0ZXQ=?='), 'Møte om årsbudsjettet');
  assert.equal(wordsIn('=?x-unknown?B?QmrDuHJu?='), '=?x-unknown?B?QmrDuHJu?=');
});
