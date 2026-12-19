// Letting Homing act in a Gmail mailbox (spec §6, §7, §8, guarantees 1 and 5). Ana connected her
// work Gmail in Acme, only for her, which lets Homing read her mail. From her mailbox's page she lets
// Homing act for her, which asks Google once more, on its own page, for the same account. Her
// assistant then files her email at once, as she would in Gmail, where folders are labels: out of
// the inbox, under a label of hers, back to the inbox and to Trash, with the rest of its thread when
// asked, and marks it read, unread or starred. What she never wants read is never moved or marked,
// and a change Google may have made is never asked for twice. Homing suggests the signature Gmail
// has for her. Ben works for Beta, whose mail Ana never reads; Cara is her colleague, whose assistant
// learns nothing of Ana's mailbox. Google is a stand-in that keeps Google's side of the rules.

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { authDatabaseUrl } from '../src/db.ts';
import { acting, calendarEvents, calendarFreeBusy, gmailModify, gmailRead } from '../src/google.ts';
import { startServer, type Homing } from '../src/server.ts';
import { addMember, createSpace } from '../src/spaces.ts';
import { Assistant, testAssistants } from './assistant.ts';
import { admin, as, connectionOf, connectionPage, db, member, partsIn, placesOf, startConnecting, type Member } from './helpers.ts';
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
const cara = { name: 'Cara Lund', address: 'cara@acme.test' };

/** What connecting asks Google for, and letting Homing act besides. */
const reading = `openid email profile ${gmailRead}`;
const everything = `${reading} ${acting.join(' ')}`;

/** Starts signing in starting in a space, as the app does: Google's page, for this attempt. */
async function start(who: Member, space: string, body: Record<string, unknown> = {}): Promise<string> {
  const started = await startConnecting(who, 'google', space, body);
  assert.equal(started.status, 200, JSON.stringify(started.body));
  return started.body.url as string;
}

/** Google sends the browser back; Homing answers with where to go next. */
async function back(who: Member, callback: string): Promise<string> {
  const url = new URL(callback);
  const answer = await who.browser.fetch(url.pathname + url.search);
  assert.equal(answer.status, 302);
  return answer.headers.get('location')!;
}

/** Someone lets Homing act for them with a connection, from its page, and allows it on Google's page. */
const letAct = async (who: Member, space: string, connection: string, account: Account) => back(who, google.signIn(await start(who, space, { again: connection, act: true }), account));

/** An assistant's session for someone, with `act` as the assistant calls it. */
async function assistantOf(who: Member) {
  const assistant = new Assistant(homing.url);
  await assistant.connect(who.browser);
  const session = await assistant.open();
  return { ...session, act: (action: string, input: Record<string, unknown>) => session.call('act', { action, input }) };
}

/**
 * Ana and Cara in Acme, Ana's work Gmail connected there only for her, with Homing allowed to act
 * unless said otherwise, her inbox holding an email from Gunnar, to her and Ben, copied to Cara, and
 * each of them with their assistant.
 */
async function world({ act = true } = {}) {
  const [ana, caraMember] = [await member(homing.url, 'Ana'), await member(homing.url, 'Cara')];
  const acme = await as(ana, async (s) => {
    const acme = await createSpace(s, { name: 'Acme' });
    await addMember(s, acme, caraMember.id);
    return acme;
  });
  const account = googleAccount('Ana', 'acme.test');
  assert.equal(await back(ana, google.signIn(await start(ana, acme), account)), `/spaces/${acme}/connections?connection=connected`);
  const [{ id: connection }] = await admin<{ id: string }[]>`select id from connections where person_id = ${ana.id} and account = ${account.sub} and revoked_at is null`;
  if (act) assert.equal(await letAct(ana, acme, connection, account), `/connections/${connection}?connection=connected`);
  const [{ id: place }] = await admin<{ id: string }[]>`select id from places where connection_id = ${connection} and space_id = ${acme} and kind = 'mailbox' and removed_at is null`;
  const me = { name: account.name, address: account.address };
  const budget = google.deliver(account, {
    from: gunnar,
    to: [me, ben],
    cc: [cara],
    subject: 'Northwind budget 2027',
    html: '<p>Hi Ana,</p><p>The budget for 2027 is attached. Can we agree it by Friday?</p>',
    at: new Date('2026-12-01T09:00:00Z'),
  });
  const ref = (id: string) => `google:${place}:${id}`;
  return { ana, cara: caraMember, acme, account, me, connection, place, budget, ref, claude: await assistantOf(ana), carasClaude: await assistantOf(caraMember) };
}

type World = Awaited<ReturnType<typeof world>>;

const close = (w: World) => Promise.all([w.claude.close(), w.carasClaude.close()]);

/** An email's labels in Gmail now, by name, sorted, without those a new email has that a move leaves as they are. */
const labelsOf = (account: Account, id: string, besides = ['UNREAD', 'CATEGORY_PERSONAL']) =>
  google.email(account, id)!.labelNames.filter((name) => !besides.includes(name)).sort();

/** What an answer says of each email, below its first line. */
const linesOf = (text: string) => text.split('\n').slice(1);

/** The changes Google was asked to make in an account's mailbox, and made, as "POST …/modify". */
const changesIn = (account: Account) => google.callsOf(account).filter((one) => one.startsWith('POST '));

/** What Homing did in a place for an assistant, oldest first: the action, the assistant, the email and the link to it. */
const usesOf = (place: string) =>
  admin<{ operation: string; agent: string; item: string; link: string | null }[]>`
    select operation, agent, item, link from connection_uses where place_id = ${place} and item is not null order by used_at
  `;

describe('letting Homing act for you', () => {
  test('asks Google for organizing her mail on its own page, for the same account, and saying no, or Google granting reading alone, changes nothing', async () => {
    const w = await world({ act: false });
    const { ana, cara, acme, account, connection } = w;
    assert.equal(google.lastSignIn!.get('scope'), reading);
    const [mailbox] = await placesOf(ana, acme);
    assert.deepEqual([mailbox.connection.can, mailbox.connection.acting], [['read mail'], false]);

    const address = new URL(await start(ana, acme, { again: connection, act: true }));
    assert.equal(address.searchParams.get('scope'), everything);
    assert.equal(address.searchParams.get('login_hint'), account.address);
    assert.equal(await back(ana, google.decline(address.toString())), `/connections/${connection}?connection=not-allowed`);
    // She unticks organizing her mail on Google's page, which grants reading alone.
    assert.equal(await back(ana, google.signIn(await start(ana, acme, { again: connection, act: true }), account, { only: [gmailRead] })), `/connections/${connection}?connection=not-allowed`);
    const scopesOf = async () => [...(await admin<{ scopes: string[] }[]>`select scopes from connections where id = ${connection}`)[0].scopes].sort();
    assert.deepEqual(await scopesOf(), ['email', gmailRead, 'openid', 'profile'].sort());
    assert.deepEqual((await placesOf(ana, acme)).map((place) => [place.connection.can, place.connection.acting]), [[['read mail'], false]]);

    // Allowed, the connection says what Homing may do, and what letting it act allowed, where she lets it.
    assert.equal(await letAct(ana, acme, connection, account), `/connections/${connection}?connection=connected`);
    assert.deepEqual(await scopesOf(), ['email', gmailModify, gmailRead, calendarEvents, calendarFreeBusy, 'openid', 'profile'].sort());
    const can = ['read mail', 'organize mail and write drafts', 'send mail and invitations you approve', 'read and change your calendar'];
    assert.deepEqual((await placesOf(ana, acme)).map((place) => [place.kind, place.connection.can, place.connection.acting]), [['mailbox', can, true], ['calendar', can, true]]);
    const listed = ((await ana.browser.json('/api/connections')).body.connections as { id: string; actingSaid: string }[]).find((one) => one.id === connection)!;
    assert.equal(listed.actingSaid, 'Homing may then search and read your calendar, organize your mail and write drafts, and send mail and invitations only after you approve each one.');
    // Only for Ana: Cara sees nothing of it in Acme.
    assert.deepEqual(await placesOf(cara, acme), []);
    // Signing in again keeps acting, without her asking for it.
    const again = await start(ana, acme, { again: connection });
    assert.equal(new URL(again).searchParams.get('scope'), everything);
    assert.equal(await back(ana, google.signIn(again, account)), `/connections/${connection}?connection=connected`);
    assert.equal((await placesOf(ana, acme))[0].connection.acting, true);
    await close(w);
  });

  test('once Google stops letting Homing act, her assistant is told where she allows it again, and signing in again with reading alone keeps her mail read', async () => {
    const w = await world();
    const { ana, acme, account, connection, place, budget, ref, claude } = w;
    const link = await connectionPage(homing.url, place);
    // Her organization takes organizing mail away; Gmail refuses it from then on, with the token Homing has too.
    google.withdraw(account, [gmailModify]);
    const changes = google.asked.changes;
    const tried = await claude.act('mail.move', { emails: [ref(budget)], to: 'archive' });
    assert.deepEqual(tried, {
      failed: true,
      text: `Nothing changed.\n- ${ref(budget)}: Google didn't let Homing act in the user's mailbox ${account.address}, so nothing changed: the permission it needs may have been withdrawn. The user can allow it again in Homing, at ${link}, with Let Homing act for you.`,
    });
    assert.equal(google.asked.changes, changes + 1, 'Google refused the one change');
    assert.deepEqual(labelsOf(account, budget), ['INBOX']);

    // Signing in again asks for acting too, and Google gives reading alone: she's connected, reading only.
    const again = await start(ana, acme, { again: connection });
    assert.equal(new URL(again).searchParams.get('scope'), everything);
    assert.equal(await back(ana, google.signIn(again, account, { only: [gmailRead] })), `/connections/${connection}?connection=connected`);
    const [mailbox] = await placesOf(ana, acme);
    assert.deepEqual([mailbox.connection.status, mailbox.connection.can, mailbox.connection.acting], ['connected', ['read mail'], false]);
    // Her mail is read as before, and acting is refused before Google is asked anything.
    assert.ok((await claude.call('read', { ref: ref(budget) })).text.includes('Northwind budget 2027'));
    const requests = google.asked.requests;
    assert.deepEqual(await claude.act('mail.mark', { emails: [ref(budget)], read: true }), {
      failed: true,
      text: `Nothing changed.\n- ${ref(budget)}: Google hasn't allowed Homing to act in the user's mailbox ${account.address}, so nothing changed. The user allows it in Homing, at ${link}, with Let Homing act for you.`,
    });
    assert.equal(google.asked.requests, requests);
    await close(w);
  });
});

describe('organizing mail at once', () => {
  test('archiving, filing under a label of hers by its path, back to the inbox and to Trash happen at once, each recorded with the assistant and the email', async () => {
    const w = await world();
    const { ana, acme, account, budget, ref, claude, place } = w;
    // A label Ana made in Gmail, nested under another.
    google.deliver(account, { from: gunnar, subject: 'Older', html: '<p>Older</p>', at: new Date('2026-11-01T09:00:00Z'), labels: ['Clients/Northwind'] });
    const before = google.callsOf(account).length;
    const move = (to: string) => claude.act('mail.move', { emails: [ref(budget)], to });
    const moves = async (steps: (readonly [string, string, string[]])[]) => {
      for (const [to, said, labels] of steps) {
        const moved = await move(to);
        assert.ok(!moved.failed, moved.text);
        assert.deepEqual(linesOf(moved.text), [`- ${ref(budget)}: moved to "${said}".`], to);
        assert.deepEqual(labelsOf(account, budget), labels, to);
      }
    };
    await moves([
      ['archive', 'Archive', []],
      // By its path, whatever its case, as she'd type it.
      ['clients/northwind', 'Clients/Northwind', ['Clients/Northwind']],
      // Back to the inbox, its label staying, as Gmail's own Move to leaves it.
      ['inbox', 'Inbox', ['Clients/Northwind', 'INBOX']],
      ['deleted', 'Trash', ['Clients/Northwind', 'INBOX', 'TRASH']],
    ]);
    // Trash is on her never-read list from the start, so Homing doesn't move what's there.
    const stays = await move('inbox');
    assert.ok(stays.failed);
    assert.deepEqual(linesOf(stays.text), [`- ${ref(budget)}: That email is on the never-read list of the user's mailbox ${account.address}. Homing doesn’t reply to, forward, move or mark it. Nothing changed.`]);
    // Once she takes Trash off it, it comes out of Trash into her inbox.
    assert.equal((await ana.browser.json(`/api/places/${place}/never-read`, { change: 'remove', folder: 'Trash' })).status, 200);
    await moves([['inbox', 'Inbox', ['Clients/Northwind', 'INBOX']]]);
    // Each is one change, Trash's its own, with the email read first to place it, and Ana's address once, for the link.
    const asked = google.callsOf(account).slice(before).map((one) => one.replace(budget, '…'));
    assert.deepEqual(asked.filter((one) => one.startsWith('POST ')), [
      'POST /gmail/v1/users/me/messages/…/modify', 'POST /gmail/v1/users/me/messages/…/modify', 'POST /gmail/v1/users/me/messages/…/modify',
      'POST /gmail/v1/users/me/messages/…/trash', 'POST /gmail/v1/users/me/messages/…/modify',
    ]);
    assert.equal(asked.filter((one) => one === 'GET /gmail/v1/users/me/profile').length, 1);

    // Each is recorded with Claude and the email, and where it is in Gmail, and Ana sees them under her mailbox in Connections.
    const uses = await usesOf(place);
    assert.deepEqual(uses.map((use) => [use.operation, use.agent, use.item]), Array(5).fill(['mail.move', 'Claude', budget]));
    assert.ok(uses.every((use) => use.link === `https://mail.google.com/mail/?authuser=${encodeURIComponent(account.address)}#all/${budget}`));
    const mailbox = (await partsIn(ana, acme)).find((one) => one.kind === 'mailbox')!;
    assert.deepEqual(mailbox.done.map((done) => [done.operation, done.agent]), Array(5).fill(['mail.move', 'Claude']));
    await close(w);
  });

  test('a label that isn’t there, Drafts and Spam are refused, nothing changes, and a label she made since Homing last looked is found', async () => {
    const w = await world();
    const { account, budget, ref, claude } = w;
    const changes = google.asked.changes;
    for (const [to, said] of [
      ['Drafts', 'Homing never moves an email into Drafts or Spam'],
      ['spam', 'Homing never moves an email into Drafts or Spam'],
      ['Clients/Fjordkraft', 'There\'s no label "Clients/Fjordkraft" in the mailbox, and Homing doesn\'t make labels'],
    ] as const) {
      const refused = await claude.act('mail.move', { emails: [ref(budget)], to });
      assert.ok(refused.failed);
      assert.deepEqual(linesOf(refused.text), [`- ${ref(budget)}: ${said}, so it stays where it is, and so do the rest.`]);
    }
    assert.equal(google.asked.changes, changes, 'nothing was changed');
    assert.deepEqual(labelsOf(account, budget), ['INBOX']);

    // Ana makes the label in Gmail; Homing reads her labels again once it doesn't know it.
    google.deliver(account, { from: gunnar, subject: 'Power prices', html: '<p>Prices</p>', at: new Date('2026-11-02T09:00:00Z'), labels: ['Clients/Fjordkraft'] });
    assert.deepEqual(linesOf((await claude.act('mail.move', { emails: [ref(budget)], to: 'Clients/Fjordkraft' })).text), [`- ${ref(budget)}: moved to "Clients/Fjordkraft".`]);
    assert.deepEqual(labelsOf(account, budget), ['Clients/Fjordkraft']);
    await close(w);
  });

  /** A thread with Gunnar in Ana's mailbox: two emails of his in her inbox, her answer, sent, and his newest, oldest first. */
  const kickoff = (account: Account) => {
    const ana = { name: account.name, address: account.address };
    const first = google.deliver(account, { from: gunnar, to: [ana], subject: 'Northwind kickoff', html: '<p>Can we meet Monday?</p>', at: new Date('2026-12-03T09:00:00Z') });
    const his = (at: string, html: string) => google.deliver(account, { from: gunnar, to: [ana], subject: 'Re: Northwind kickoff', html, at: new Date(at), thread: first });
    const answered = google.deliver(account, { from: ana, to: [gunnar], subject: 'Re: Northwind kickoff', html: '<p>Monday works.</p>', at: new Date('2026-12-03T10:00:00Z'), thread: first, labels: ['SENT'] });
    const second = his('2026-12-03T11:00:00Z', '<p>Great, 10:00 then.</p>');
    const newest = his('2026-12-04T08:00:00Z', '<p>The agenda is below.</p>');
    return { first, answered, second, newest };
  };

  test('an email moved with its thread takes the rest of its thread where it is along, and what Ana sent stays as it was', async () => {
    const w = await world();
    const { account, budget, ref, claude, place } = w;
    const { first, answered, second, newest } = kickoff(account);
    // A list shows the thread by its newest email, and moving that with its thread clears it from the inbox.
    const archived = await claude.act('mail.move', { emails: [ref(newest)], to: 'archive', thread: true });
    assert.ok(!archived.failed, archived.text);
    assert.deepEqual(linesOf(archived.text), [`- ${ref(newest)}: moved to "Archive", with 2 more of its conversation from "Inbox".`]);
    assert.deepEqual([first, second, newest].map((id) => labelsOf(account, id)), [[], [], []]);
    assert.deepEqual(labelsOf(account, answered, []), ['SENT']);
    assert.deepEqual(labelsOf(account, budget), ['INBOX']);

    // From the archive under a label of hers, which leaves it in the archive too, and from there to Trash, the rest of it goes along each time.
    google.deliver(account, { from: gunnar, subject: 'Older', html: '<p>Older</p>', at: new Date('2026-11-01T09:00:00Z'), labels: ['Clients/Northwind'] });
    for (const [to, said, from, labels] of [
      ['Clients/Northwind', 'Clients/Northwind', 'Archive', ['Clients/Northwind']],
      ['deleted', 'Trash', 'Archive', ['Clients/Northwind', 'TRASH']],
    ] as const) {
      const moved = await claude.act('mail.move', { emails: [ref(newest)], to, thread: true });
      assert.deepEqual(linesOf(moved.text), [`- ${ref(newest)}: moved to "${said}", with 2 more of its conversation from "${from}".`]);
      assert.deepEqual([first, second, newest].map((id) => labelsOf(account, id)), [labels, labels, labels], to);
      assert.deepEqual(labelsOf(account, answered, []), ['SENT'], to);
    }

    // Each is recorded on its own, with Claude and the email.
    const uses = await usesOf(place);
    assert.deepEqual(uses.map((use) => [use.operation, use.agent, use.item]).toSorted(), [first, second, newest].flatMap((id) => Array(3).fill(['mail.move', 'Claude', id])).toSorted());
    await close(w);
  });

  test('an email of the thread that is never read stays where it is, untouched, and the answer says so', async () => {
    const w = await world();
    const { account, me, ref, claude } = w;
    const { first, second, newest } = kickoff(account);
    // Ben, at Beta, answered everyone, and Ana never reads Beta.
    const bens = google.deliver(account, { from: ben, to: [gunnar, me], subject: 'Re: Northwind kickoff', html: '<p>Count me in.</p>', at: new Date('2026-12-03T12:00:00Z'), thread: first });
    assert.ok(!(await claude.act('mailbox.never_read', { sender: 'beta.test' })).failed);
    const archived = await claude.act('mail.move', { emails: [ref(newest)], to: 'archive', thread: true });
    assert.deepEqual(linesOf(archived.text), [`- ${ref(newest)}: moved to "Archive", with 2 more of its conversation from "Inbox". 1 more there is on the never-read list, so it stays.`]);
    assert.deepEqual([first, second, newest].map((id) => labelsOf(account, id)), [[], [], []]);
    assert.deepEqual(labelsOf(account, bens), ['INBOX']);
    // Nothing is asked of it by its id, as of an email on the never-read list named itself.
    assert.deepEqual(google.callsOf(account).filter((one) => one.includes(bens)), []);
    await close(w);
  });

  test('marking read, unread and starred happens at once, and a star marked done is taken away, as Gmail has no done', async () => {
    const w = await world();
    const { account, budget, ref, claude, place } = w;
    const mark = async (input: Record<string, unknown>) => linesOf((await claude.act('mail.mark', { emails: [ref(budget)], ...input })).text);
    const marks = () => labelsOf(account, budget, ['INBOX', 'CATEGORY_PERSONAL']);
    assert.deepEqual(marks(), ['UNREAD']);
    assert.deepEqual(await mark({ read: true, flag: 'flagged' }), [`- ${ref(budget)}: marked as read, and flagged.`]);
    assert.deepEqual(marks(), ['STARRED']);
    assert.deepEqual(await mark({ read: false }), [`- ${ref(budget)}: marked as unread.`]);
    assert.deepEqual(marks(), ['STARRED', 'UNREAD']);
    assert.deepEqual(await mark({ flag: 'none' }), [`- ${ref(budget)}: its flag cleared.`]);
    assert.deepEqual(marks(), ['UNREAD']);
    await mark({ flag: 'flagged' });
    assert.deepEqual(await mark({ flag: 'done' }), [`- ${ref(budget)}: its flag cleared.`]);
    assert.deepEqual(marks(), ['UNREAD']);
    // Each a change of its labels alone, recorded with Claude and the email.
    assert.deepEqual(changesIn(account).map((one) => one.replace(budget, '…')), Array(5).fill('POST /gmail/v1/users/me/messages/…/modify'));
    assert.deepEqual((await usesOf(place)).map((use) => [use.operation, use.agent, use.item]), Array(5).fill(['mail.mark', 'Claude', budget]));
    await close(w);
  });

  test('an email on the never-read list, or a draft, is neither moved nor marked, alone or with its thread', async () => {
    const w = await world();
    const { account, me, ref, claude } = w;
    const spam = google.deliver(account, { from: { name: 'Spammy News', address: 'news@spam.test' }, to: [me], subject: 'Growth hacking', html: '<p>Buy now</p>', at: new Date('2026-12-02T09:00:00Z') });
    // Drafts is on the list from the start.
    const draft = google.deliver(account, { from: me, to: [gunnar], subject: 'Half-written', html: '<p>Dear Gunnar</p>', at: new Date('2026-12-02T10:00:00Z'), draft: true });
    assert.ok(!(await claude.act('mailbox.never_read', { sender: 'spam.test' })).failed);
    const changes = google.asked.changes;
    const never = `That email is on the never-read list of the user's mailbox ${account.address}. Homing doesn’t reply to, forward, move or mark it. Nothing changed.`;
    for (const [action, input] of [
      ['mail.move', { emails: [ref(spam)], to: 'deleted' }],
      ['mail.move', { emails: [ref(spam)], to: 'archive', thread: true }],
      ['mail.mark', { emails: [ref(spam)], read: true }],
      ['mail.move', { emails: [ref(draft)], to: 'archive' }],
      ['mail.mark', { emails: [ref(draft)], flag: 'flagged' }],
    ] as const) {
      const tried = await claude.act(action, input);
      assert.ok(tried.failed);
      assert.deepEqual(linesOf(tried.text), [`- ${input.emails[0]}: ${never}`]);
    }
    assert.equal(google.asked.changes, changes, 'nothing was changed');
    assert.deepEqual([labelsOf(account, spam, []), labelsOf(account, draft, [])], [['CATEGORY_PERSONAL', 'INBOX', 'UNREAD'], ['DRAFT']]);
    await close(w);
  });
});

describe('when Google doesn’t answer a change', () => {
  test('a change whose answer is lost is never sent twice: the assistant is told Google didn’t answer, and asking again finds it done', async () => {
    const w = await world();
    const { account, budget, ref, claude } = w;
    google.loseAnswer(account, /\/modify$/);
    const changes = google.asked.changes;
    const tried = await claude.act('mail.move', { emails: [ref(budget)], to: 'archive' });
    assert.ok(tried.failed);
    assert.deepEqual(linesOf(tried.text), [`- ${ref(budget)}: Google didn't answer for the user's mailbox ${account.address}. Try again later.`]);
    assert.equal(google.asked.changes, changes + 1, 'asked once');
    // Google made it all the same.
    assert.deepEqual(labelsOf(account, budget), []);
    // Asked again, it's done once more, which leaves it where it is.
    assert.deepEqual(linesOf((await claude.act('mail.move', { emails: [ref(budget)], to: 'archive' })).text), [`- ${ref(budget)}: moved to "Archive".`]);
    assert.equal(google.asked.changes, changes + 2);
    assert.deepEqual(labelsOf(account, budget), []);
    await close(w);
  });

  test('a change Google asks Homing to wait for is never asked twice, and the assistant is told how long', async () => {
    const w = await world();
    const { account, budget, ref, claude } = w;
    google.outage(account, 429, 2, { only: /^POST \/gmail\/v1\/users\/me\/messages\/[^/]+\/modify$/, times: 1 });
    const changes = google.asked.changes;
    const started = performance.now();
    assert.deepEqual(await claude.act('mail.mark', { emails: [ref(budget)], read: true }), {
      failed: true,
      text: `Nothing changed.\n- ${ref(budget)}: Google didn't answer for the user's mailbox ${account.address}. Try again later. Google asked Homing to wait 2 seconds, so ask again after that.`,
    });
    assert.ok(performance.now() - started < 2000, 'it didn’t wait to ask again');
    assert.equal(google.asked.changes, changes + 1);
    assert.deepEqual(labelsOf(account, budget, ['CATEGORY_PERSONAL', 'INBOX']), ['UNREAD']);
    // Once Google answers, it's marked.
    assert.ok(!(await claude.act('mail.mark', { emails: [ref(budget)], read: true })).failed);
    assert.deepEqual(labelsOf(account, budget, ['CATEGORY_PERSONAL', 'INBOX']), []);
    await close(w);
  });
});

describe('the signature Homing suggests', () => {
  type Shown = { text: string; html: string | null; images: { id: string; type: string; data: string }[] };
  const suggestion = async (who: Member, place: string) => (await who.browser.json(`/api/places/${place}/signature`)).body.suggestion as (Shown & { left: { large: number; many: number; missing: number } }) | null;
  const whyNone = async (who: Member, place: string) => (await who.browser.json(`/api/places/${place}/signature`)).body.none as string | undefined;

  /** Ana's signature as Gmail keeps it for her address: her name, title, Acme's logo from the web, a banner over http, and a link. */
  const hers =
    '<div dir="ltr"><div>Med vennlig hilsen</div><div><b>Ana Berg</b></div><div style="color:#1f3864">Project manager, Acme AS</div>'
    + '<div><img src="https://ci3.googleusercontent.com/mail-sig/AIorK4acme" width="96" height="32" onerror="alert(1)"><img src="http://cdn.acme.test/banner.png"></div>'
    + '<div><a href="https://acme.test/" onclick="steal()">acme.test</a></div><script>steal()</script></div>';

  test('is the one Gmail has for her default address, with its images from the web, and Homing keeps nothing until she saves it', async () => {
    // Reading her mail is all it takes.
    const w = await world({ act: false });
    const { ana, account, place, connection } = w;
    google.sendAs(account, { signature: hers, others: [{ address: 'post@acme.test', name: 'Acme', signature: '<div>Acme AS, the front desk</div>' }] });
    const before = google.callsOf(account).length;
    const found = await suggestion(ana, place);
    assert.deepEqual(found && [found.text, found.images, found.left], ['Med vennlig hilsen\nAna Berg\nProject manager, Acme AS\nacme.test', [], { large: 0, many: 0, missing: 1 }]);
    // Only what's safe to show and send: her color, the link, the logo from the web over https; nothing that runs.
    assert.equal(found!.html,
      '<div><div>Med vennlig hilsen</div><div><b>Ana Berg</b></div><div style="color: #1f3864">Project manager, Acme AS</div>'
      + '<div><img src="https://ci3.googleusercontent.com/mail-sig/AIorK4acme" width="96" height="32"></div><div><a href="https://acme.test/">acme.test</a></div></div>');
    // One read of her settings, never anything in her mailbox, and nothing kept by itself.
    assert.deepEqual(google.callsOf(account).slice(before), ['GET /gmail/v1/users/me/settings/sendAs']);
    assert.equal((await admin`select text from signatures where private_to = ${ana.id}`).length, 0);

    // Saved, it's hers in Homing, as her mailbox's page shows it.
    const saved = await ana.browser.json(`/api/places/${place}/signature`, { html: found!.html, images: [] });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    const part = (await connectionOf(ana, connection)).parts.find((one) => one.kind === 'mailbox') as unknown as { signature: Shown | null };
    assert.equal(part.signature?.text, found!.text);

    // Another address made her default in Gmail: its signature.
    google.sendAs(account, { signature: hers, others: [{ address: 'post@acme.test', name: 'Acme', signature: '<div>Acme AS, the front desk</div>', default: true }] });
    assert.equal((await suggestion(ana, place))?.text, 'Acme AS, the front desk');
    await close(w);
  });

  test('says when Gmail has none saved for her, or one longer than a signature keeps, or Google didn’t answer', async () => {
    const w = await world({ act: false });
    const { ana, account, place } = w;
    // Gmail keeps her signature itself, so none is none saved there, never that her sent emails share none.
    assert.equal(await whyNone(ana, place), 'none saved');
    google.sendAs(account, { signature: '<div dir="ltr"><br></div>' });
    assert.equal(await whyNone(ana, place), 'none saved');
    google.sendAs(account, { signature: `<div>Ana Berg</div><div>${'This e-mail is confidential and may be privileged. '.repeat(25)}</div>` });
    assert.equal(await whyNone(ana, place), 'too long');
    google.outage(account, 503, undefined, { only: /settings\/sendAs$/ });
    try {
      assert.equal(await whyNone(ana, place), 'unreachable');
    } finally {
      google.outage(account, 0);
    }
    await close(w);
  });
});

describe('for anyone else', () => {
  test('without permission to act, every move and mark is refused before Google is asked anything, saying where she allows it', async () => {
    const w = await world({ act: false });
    const { account, budget, ref, claude, place } = w;
    const link = await connectionPage(homing.url, place);
    const requests = google.asked.requests;
    const notAllowed = `Google hasn't allowed Homing to act in the user's mailbox ${account.address}, so nothing changed. The user allows it in Homing, at ${link}, with Let Homing act for you.`;
    for (const [action, input] of [
      ['mail.move', { emails: [ref(budget)], to: 'archive' }],
      ['mail.move', { emails: [ref(budget)], to: 'archive', thread: true }],
      ['mail.mark', { emails: [ref(budget)], read: true }],
    ] as const) {
      assert.deepEqual(await claude.act(action, input), { failed: true, text: `Nothing changed.\n- ${ref(budget)}: ${notAllowed}` }, action);
    }
    assert.equal(google.asked.requests, requests, 'Google wasn’t asked anything');
    await close(w);
  });

  test('Cara’s assistant can’t move or mark Ana’s email, or learn it exists, and Google isn’t asked', async () => {
    const w = await world();
    const { account, budget, ref, carasClaude } = w;
    const requests = google.asked.requests;
    const nobodys = `google:${crypto.randomUUID()}:${budget}`;
    for (const [action, input] of [['mail.move', { to: 'deleted', thread: true }], ['mail.mark', { read: true }]] as const) {
      const theirs = await carasClaude.act(action, { emails: [ref(budget)], ...input });
      assert.deepEqual(theirs, { failed: true, text: `Nothing changed.\n- ${ref(budget)}: There is no email with that reference that you can see.` });
      assert.deepEqual((await carasClaude.act(action, { emails: [nobodys], ...input })).text, theirs.text.replace(ref(budget), nobodys));
    }
    assert.equal(google.asked.requests, requests, 'Google wasn’t asked anything');
    assert.deepEqual(labelsOf(account, budget, []), ['CATEGORY_PERSONAL', 'INBOX', 'UNREAD']);
    await close(w);
  });
});
