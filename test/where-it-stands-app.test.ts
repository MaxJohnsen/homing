// Where a conversation stands (spec §8, §10): every list of mail, and an email read with its
// thread, says where the whole conversation stands now, from its newest emails in every folder,
// drafts too, so an assistant never guesses from the part it was shown. Ana connected her work
// mailbox in Acme and lets Homing act for her. Gunnar, at Northwind, writes to her. An email is
// hers when it's in Sent Items, never by who it says it's from, and a draft is her draft, not sent,
// wherever it is; what's on her never-read list never shows, not even that it's there. Microsoft is
// a stand-in that keeps Microsoft's side of the rules, its JSON batching included.

import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { authDatabaseUrl } from '../src/db.ts';
import { startServer, type Homing } from '../src/server.ts';
import { createSpace } from '../src/spaces.ts';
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

const gunnar = { name: 'Gunnar Lie', address: 'gunnar@northwind.test' };
const at = (when: string) => new Date(`${when}Z`);
const hour = 60 * 60_000;
/** A day and a minute as Homing tells them, in UTC, since Ana's time zone isn't known. */
const dayOf = (moment: Date) => moment.toISOString().slice(0, 10);
const minute = (moment: Date) => moment.toISOString().slice(0, 16).replace('T', ' ');

/** Signs in on Microsoft's page from a space's Connections, as the app does, and comes back. */
async function signIn(who: Member, space: string, account: Account, body: Record<string, unknown> = {}) {
  const started = await who.browser.json(`/api/spaces/${space}/connections/microsoft`, body);
  assert.equal(started.status, 200, JSON.stringify(started.body));
  const back = new URL(microsoft.signIn(started.body.url as string, account));
  await who.browser.fetch(back.pathname + back.search);
}

/** Ana in Acme, her work mailbox connected there only for her, letting Homing act for her, and her assistant. */
async function world() {
  const ana = await member(homing.url, 'Ana');
  const acme = await as(ana, (s) => createSpace(s, { name: 'Acme' }));
  const account: Account = { tenant: '7d2b1c9e-0000-4000-8000-0000000ac3e0', oid: crypto.randomUUID(), address: `ana.${++n}@acme.test`, name: 'Ana Berg' };
  await signIn(ana, acme, account);
  const [{ id: connection }] = await admin<{ id: string }[]>`select id from connections where person_id = ${ana.id} and account = ${account.oid} and revoked_at is null`;
  await signIn(ana, acme, account, { again: connection, act: true });
  const [{ id: place }] = await admin<{ id: string }[]>`select id from places where connection_id = ${connection} and kind = 'mailbox' and removed_at is null`;
  const assistant = new Assistant(homing.url);
  await assistant.connect(ana.browser);
  const me = { name: account.name, address: account.address };
  return { ana, account, place, me, claude: await assistant.open(), ref: (id: string) => `microsoft:${place}:${id}`, conversation: () => `AAQk${crypto.randomUUID()}=` };
}

/** Each conversation of a list of mail: its line, and where it stands, if Homing said. */
const conversationsOf = (text: string) =>
  text.split('\n## Conversation ').slice(1).map((block) => {
    const lines = block.split('\n');
    return { line: lines.find((one) => one.startsWith('- '))!, standing: lines.find((one) => one.startsWith('Where it stands: ')) };
  });

/** Where it stands, as `read` says it below an email's thread. */
const standingOf = (text: string) => text.split('\n').find((line) => line.startsWith('Where it stands: '));

test('a folder list says where the whole conversation stands: Ana answered Gunnar from Sent Items, so his archived question shows her reply as the newest', async () => {
  const { account, me, claude, ref, conversation } = await world();
  const thread = conversation();
  const asks = microsoft.deliver(account, { from: gunnar, to: [me], subject: 'Northwind budget', html: '<p>Can we agree the budget by Friday?</p>', at: at('2026-12-10T09:00:00'), conversation: thread, folder: 'archive' });
  const reply = microsoft.deliver(account, { from: me, to: [gunnar], subject: 'RE: Northwind budget', html: '<p>Yes, Friday works.</p>', at: at('2026-12-10T10:30:00'), conversation: thread, folder: 'sentitems' });

  // The archive holds his question alone; where it stands comes from every folder.
  const archive = await claude.call('search', { in: 'archive' });
  assert.ok(!archive.failed, archive.text);
  assert.deepEqual(conversationsOf(archive.text), [{
    line: `- arrived 2026-12-10 09:00 from "Gunnar Lie" <gunnar@northwind.test> to the user: "Northwind budget", in "Archive", unread, id ${asks}. It begins: "Can we agree the budget by Friday?"`,
    standing: 'Where it stands: the newest in the whole conversation is the user\'s, sent 2026-12-10 10:30.',
  }]);
  assert.ok(!archive.text.includes(reply));

  // Reading his question, her reply in its thread is hers, sent, and where it stands says the same.
  const read = (await claude.call('read', { ref: ref(asks) })).text;
  assert.ok(read.includes(`\n- 2026-12-10 10:30, sent by the user, from "Ana Berg" <${account.address}>, subject "RE: Northwind budget" (${ref(reply)})\n`), read);
  assert.equal(standingOf(read), 'Where it stands: the newest in the whole conversation is the user\'s, sent 2026-12-10 10:30.');

  // Gunnar writes again, to her inbox: now the newest is his, and she sent nothing after it.
  microsoft.deliver(account, { from: gunnar, to: [me], subject: 'RE: Northwind budget', html: '<p>And the contract?</p>', at: at('2026-12-11T08:15:00'), conversation: thread });
  const later = conversationsOf((await claude.call('search', { in: 'archive' })).text);
  assert.equal(later[0].standing, 'Where it stands: the newest in the whole conversation is from "Gunnar Lie" <gunnar@northwind.test>, 2026-12-11 08:15, and the user sent nothing after it.');
  await claude.close();
});

test('a reply Ana’s assistant wrote and she hasn’t sent shows as her draft, not sent, never as arrived, in a list, a stretch and read', async () => {
  const { ana, account, place, me, claude, ref, conversation } = await world();
  // Ana reads her drafts too: she took Drafts off her never-read list.
  assert.equal((await ana.browser.json(`/api/places/${place}/never-read`, { change: 'remove', folder: 'Drafts' })).status, 200);
  const asked = new Date(Math.floor((Date.now() - 2 * hour) / 60_000) * 60_000);
  const asks = microsoft.deliver(account, { from: gunnar, to: [me], subject: 'Northwind budget', html: '<p>Can we agree the budget by Friday?</p>', at: asked, conversation: conversation() });
  const written = await claude.call('act', { action: 'mail.reply', input: { email: ref(asks), text: 'Thanks, Gunnar. Friday works.' } });
  assert.ok(!written.failed, written.text);
  const proposal = /proposal:([0-9a-f-]{36})/.exec(written.text)![1];
  const [{ draft }] = await admin<{ draft: string }[]>`select change -> 'mail' ->> 'draft' as draft from proposals where id = ${proposal}`;
  const drafted = minute(microsoft.email(account, draft)!.at);
  const waits = `their draft dated ${drafted} isn't sent: it waits for them to send it (proposal:${proposal})`;

  // A list by days holds both: the newest is her draft, not sent, never one that arrived.
  const listed = conversationsOf((await claude.call('search', { from: dayOf(asked), until: dayOf(new Date()) })).text);
  assert.equal(listed.length, 1);
  assert.ok(
    listed[0].line.startsWith(
      `- 2 emails, ${minute(asked)} to ${drafted}, 1 of them the user's draft, not sent, from "Gunnar Lie" <gunnar@northwind.test> to the user, "Gunnar Lie" <gunnar@northwind.test>, ` +
        `the newest is the user's draft, not sent: "RE: Northwind budget", in "Inbox", "Drafts", newest id ${draft}.`,
    ),
    listed[0].line,
  );
  assert.equal(listed[0].standing, `Where it stands: the newest in the whole conversation is from "Gunnar Lie" <gunnar@northwind.test>, ${minute(asked)}, and the user sent nothing after it; ${waits}.`);

  // A stretch holds back what came in the last five minutes, so it lists his question alone, and where it stands still says her draft isn't sent.
  const stretch = conversationsOf((await claude.call('act', { action: 'mailbox.list', input: { begin: dayOf(asked) } })).text);
  assert.equal(stretch.length, 1);
  assert.ok(stretch[0].line.startsWith(`- arrived ${minute(asked)} from "Gunnar Lie" <gunnar@northwind.test> to the user: "Northwind budget", in "Inbox", id ${asks}.`), stretch[0].line);
  assert.equal(stretch[0].standing, `Where it stands: this is the newest in the whole conversation, and the user sent nothing after it; ${waits}.`);

  // Reading his question, the draft in its thread is hers, not sent.
  const question = (await claude.call('read', { ref: ref(asks) })).text;
  assert.ok(question.includes(`\n- ${drafted}, the user's draft, not sent, subject "RE: Northwind budget" (${ref(draft)})\n`), question);
  assert.equal(standingOf(question), `Where it stands: this email is the newest in the whole conversation, and the user sent nothing after it; ${waits}.`);
  // And reading the draft itself says so first.
  const own = (await claude.call('read', { ref: ref(draft) })).text;
  assert.ok(own.split('\n\n')[0].endsWith("\nThis is the user's draft, not sent."), own);
  assert.equal(standingOf(own), `Where it stands: the newest in the whole conversation is from "Gunnar Lie" <gunnar@northwind.test>, ${minute(asked)}, and the user sent nothing after it; ${waits}.`);
  for (const text of [question, own]) assert.doesNotMatch(text, /arrived/);
  await claude.close();
});

test('a question nobody answered says it’s the newest, and that Ana sent nothing after it', async () => {
  const { account, me, claude, ref, conversation } = await world();
  const asks = microsoft.deliver(account, { from: gunnar, to: [me], subject: 'Northwind budget', html: '<p>Can we agree the budget by Friday?</p>', at: at('2026-12-10T09:00:00'), conversation: conversation() });
  const listed = conversationsOf((await claude.call('search', { from: '2026-12-10' })).text);
  assert.deepEqual(listed.map((one) => one.standing), ['Where it stands: this is the newest in the whole conversation, and the user sent nothing after it.']);
  assert.equal(standingOf((await claude.call('read', { ref: ref(asks) })).text), 'Where it stands: this email is the newest in the whole conversation, and the user sent nothing after it.');
  await claude.close();
});

test('what’s on the never-read list never shows where a conversation stands, not even that it’s there', async () => {
  const { account, me, claude, ref, conversation } = await world();
  assert.ok(!(await claude.call('act', { action: 'mailbox.never_read', input: { sender: 'clinic.test' } })).failed);
  const thread = conversation();
  const asks = microsoft.deliver(account, { from: gunnar, to: [me], subject: 'Northwind budget', html: '<p>Can we agree the budget by Friday?</p>', at: at('2026-12-10T09:00:00'), conversation: thread, folder: 'archive' });
  microsoft.deliver(account, { from: me, to: [gunnar], subject: 'RE: Northwind budget', html: '<p>Yes, Friday works.</p>', at: at('2026-12-10T10:30:00'), conversation: thread, folder: 'sentitems' });
  // Newer than her reply, and each never read: the clinic, copied in, writing in the thread; Gunnar's next email, which she deleted; and her own draft, as Drafts is on the list as it starts.
  const hidden = [
    microsoft.deliver(account, { from: { name: 'Dr. Hansen', address: 'hansen@clinic.test' }, to: [me, gunnar], subject: 'RE: Northwind budget', html: '<p>Results attached.</p>', at: at('2026-12-10T11:00:00'), conversation: thread }),
    microsoft.deliver(account, { from: gunnar, to: [me], subject: 'RE: Northwind budget', html: '<p>Forget it.</p>', at: at('2026-12-10T12:00:00'), conversation: thread, folder: 'deleteditems' }),
    microsoft.deliver(account, { from: me, to: [gunnar], subject: 'RE: Northwind budget', html: '<p>About that.</p>', at: at('2026-12-10T13:00:00'), conversation: thread, folder: 'drafts', draft: true }),
  ];
  const standing = 'Where it stands: the newest in the whole conversation is the user\'s, sent 2026-12-10 10:30.';
  const archive = (await claude.call('search', { in: 'archive' })).text;
  const read = (await claude.call('read', { ref: ref(asks) })).text;
  assert.deepEqual(conversationsOf(archive).map((one) => one.standing), [standing]);
  assert.equal(standingOf(read), standing);
  for (const text of [archive, read]) {
    for (const said of [...hidden, 'clinic', 'Hansen', '11:00', '12:00', '13:00', 'draft']) assert.ok(!text.includes(said), said);
  }
  await claude.close();
});

test('where sixty conversations stand takes three of Graph’s batches, one at a time, and ten take one', async () => {
  const { account, me, claude, conversation } = await world();
  const base = at('2026-12-10T06:00:00').getTime();
  for (let one = 0; one < 60; one++) microsoft.deliver(account, { from: gunnar, to: [me], subject: `Invoice ${one}`, html: '<p>Invoice.</p>', at: new Date(base + one * 60_000), conversation: conversation() });
  // Slow enough that requests under way at once overlap.
  microsoft.slow(account, 20);
  const before = microsoft.requestsOf(account).length;
  const batched = microsoft.batched.length;
  const sixty = conversationsOf((await claude.call('search', { from: '2026-12-10' })).text);
  microsoft.slow(account, 0);
  assert.equal(sixty.length, 60);
  assert.ok(sixty.every((one) => one.standing === 'Where it stands: this is the newest in the whole conversation, and the user sent nothing after it.'));
  assert.equal(microsoft.requestsOf(account).slice(before).filter((request) => request === 'POST /v1.0/$batch').length, 3);
  assert.equal(microsoft.batched.length - batched, 60);
  // Graph sends a mailbox four of a batch's requests at once, which is as many as it takes, so Homing sends one batch at a time.
  assert.ok(microsoft.atOnce.get(account.oid)! <= 4, `${microsoft.atOnce.get(account.oid)} at once`);

  const ten = await world();
  for (let one = 0; one < 10; one++) microsoft.deliver(ten.account, { from: gunnar, to: [ten.me], subject: `Invoice ${one}`, html: '<p>Invoice.</p>', at: new Date(base + one * 60_000), conversation: ten.conversation() });
  const since = microsoft.requestsOf(ten.account).length;
  assert.equal(conversationsOf((await ten.claude.call('search', { from: '2026-12-10' })).text).filter((one) => one.standing).length, 10);
  assert.equal(microsoft.requestsOf(ten.account).slice(since).filter((request) => request === 'POST /v1.0/$batch').length, 1);
  await Promise.all([claude.close(), ten.claude.close()]);
});

test('when Graph doesn’t answer where conversations stand, the list comes without it', async () => {
  const { account, me, claude, conversation } = await world();
  microsoft.deliver(account, { from: gunnar, to: [me], subject: 'Northwind budget', html: '<p>Can we agree the budget by Friday?</p>', at: at('2026-12-10T09:00:00'), conversation: conversation() });
  microsoft.answerBadly(account, 'not JSON', /\$batch/);
  try {
    const listed = await claude.call('search', { from: '2026-12-10' });
    assert.ok(!listed.failed, listed.text);
    assert.deepEqual(conversationsOf(listed.text).map((one) => one.standing), [undefined]);
    assert.match(listed.text, /It lists 1 email in 1 conversation/);
  } finally {
    microsoft.answerBadly(account);
  }
  await claude.close();
});
