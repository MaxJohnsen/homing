// Issue #173, piece 2: drafting, organizing and sending mail the person approves (spec §6, §8,
// guarantees 1 and 5). Ana connected her work mailbox in Acme and let Homing act for her. Her
// assistant files and flags her email at once, and writes drafts at once, in her own mailbox. What
// would reach other people waits for her: she sees exactly what goes, to whom, from which account,
// and only her Send sends it, once. A draft she changed, deleted or sent in Outlook meanwhile is
// never sent, though one Exchange or Outlook only saved again is, and when Homing can't tell
// whether a send went, it checks, and never sends again.
// Ben works for Beta, outside Acme; Gunnar for Northwind, a client; Cara is Ana's colleague, whose
// assistant learns nothing of Ana's mailbox. Microsoft is a stand-in that keeps Microsoft's side of
// the rules.

import assert from 'node:assert/strict';
import { after, before, describe, mock, test } from 'node:test';
import { authDatabaseUrl } from '../src/db.ts';
import { mailFont } from '../src/mail.ts';
import { startServer, type Homing } from '../src/server.ts';
import { addMember, createSpace } from '../src/spaces.ts';
import { Assistant, assistants, testAssistants } from './assistant.ts';
import { admin, as, db, member, refused, type Member, startConnecting, placesOf, partsIn, connectedIn, connectionPage, connectionOf } from './helpers.ts';
import { setSignature, signatureOf } from '../src/signatures.ts';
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

/** A work account in Acme's directory, a new one each time so tests don't share connections. */
const work = (who: string): Account => ({ tenant: '7d2b1c9e-0000-4000-8000-0000000ac3e0', oid: crypto.randomUUID(), address: `${who.toLowerCase()}.${++n}@acme.test`, name: `${who} Berg` });

/** A personal account, such as an Outlook.com one, which belongs to no organization. */
const personal = (who: string): Account => ({ tenant: '9188040d-6c67-4c5b-b112-36a304b66dad', oid: crypto.randomUUID(), address: `${who.toLowerCase()}.${++n}@outlook.test`, name: `${who} Berg` });

const gunnar = { name: 'Gunnar Lie', address: 'gunnar@northwind.test' };

/** Signs in on Microsoft's page starting in a space, as the app does, and comes back. */
async function signIn(who: Member, space: string, account: Account, body: Record<string, unknown> = {}) {
  const started = await startConnecting(who, 'microsoft-365', space, body);
  assert.equal(started.status, 200, JSON.stringify(started.body));
  const back = new URL(microsoft.signIn(started.body.url as string, account));
  const answer = await who.browser.fetch(back.pathname + back.search);
  assert.equal(answer.headers.get('location'), connectedIn(space, body));
}

type Card = { failed: boolean; text: string; proposal?: Record<string, any> };

/** Ana's assistant, Claude, which shows the approval card, and calls the card's own tools the way the card does when she presses a button. */
async function assistantOf(who: Member) {
  const assistant = new Assistant(homing.url, assistants.claude);
  await assistant.connect(who.browser);
  const session = await assistant.open();
  const act = (action: string, input: Record<string, unknown>) => session.call('act', { action, input });
  const card = async (name: 'approval' | 'decide', args: Record<string, unknown>): Promise<Card> => {
    const result = await session.client.callTool({ name, arguments: args });
    const text = result.content.map((block) => (block.type === 'text' ? block.text : '')).join('\n');
    return { failed: Boolean(result.isError), text, proposal: (result.structuredContent as { proposal?: Record<string, any> } | undefined)?.proposal };
  };
  return { ...session, act, card };
}

/**
 * Ana and Cara in Acme, Ana's work mailbox, or another account of hers, connected there only for
 * her, with Homing allowed to act unless said otherwise, her inbox holding an email from Gunnar with
 * an attachment, copied to Cara, and each of them with their assistant.
 */
async function world({ act = true, account = work('Ana') } = {}) {
  const [ana, cara] = [await member(homing.url, 'Ana'), await member(homing.url, 'Cara')];
  const acme = await as(ana, async (s) => {
    const acme = await createSpace(s, { name: 'Acme' });
    await addMember(s, acme, cara.id);
    return acme;
  });
  await signIn(ana, acme, account);
  const [{ id: connection }] = await admin<{ id: string }[]>`select id from connections where person_id = ${ana.id} and account = ${account.oid} and revoked_at is null`;
  if (act) await signIn(ana, acme, account, { again: connection, act: true });
  const [{ id: place }] = await admin<{ id: string }[]>`select id from places where connection_id = ${connection} and space_id = ${acme} and kind = 'mailbox' and removed_at is null`;
  const budget = microsoft.deliver(account, {
    from: gunnar,
    to: [{ name: account.name, address: account.address }, { name: 'Ben Ek', address: 'ben@beta.test' }],
    cc: [{ name: 'Cara Lund', address: 'cara@acme.test' }],
    subject: 'Northwind budget 2027',
    html: '<p>Hi Ana,</p><p>The budget for 2027 is attached. Can we agree it by Friday?</p>',
    at: new Date('2026-12-01T09:00:00Z'),
    attachments: [{ name: 'Budget 2027.xlsx' }, { name: 'logo.png', inline: true }],
  });
  const ref = (id: string) => `microsoft:${place}:${id}`;
  return { ana, cara, acme, account, connection, place, budget, ref, claude: await assistantOf(ana), carasClaude: await assistantOf(cara) };
}

type World = Awaited<ReturnType<typeof world>>;

const proposalIn = (text: string) => /proposal:([0-9a-f-]{36})/.exec(text)?.[1];

/** What the app's decision page shows of a proposal, for its owner. */
async function page(who: Member, id: string) {
  const answer = await who.browser.json(`/api/proposals/${id}`);
  return answer as { status: number; body: { proposal: Record<string, any>; message?: string; code?: string } };
}

/** Ana presses Send on the decision page, with what it showed her. */
async function sendOnPage(who: Member, id: string) {
  const shown = (await page(who, id)).body.proposal.send.shown as string;
  return who.browser.json(`/api/proposals/${id}/decide`, { approve: true, shown }) as Promise<{ status: number; body: { proposal: Record<string, any>; message?: string; code?: string } }>;
}

/** The draft a send proposal holds, by its immutable id. */
const draftOf = async (id: string) => (await admin<{ draft: string }[]>`select change -> 'mail' ->> 'draft' as draft from proposals where id = ${id}`)[0].draft;

const close = (w: World) => Promise.all([w.claude.close(), w.carasClaude.close()]);

/** As if Homing first found a send's draft missing in Outlook eleven minutes ago, longer than it waits for one being sent. */
const missingLong = (id: string) => admin.begin(async (tx) => {
  await tx`set local session_replication_role = replica`;
  await tx`update proposals set missing_since = now() - interval '11 minutes' where id = ${id}`;
});

/** What a send whose draft Homing can't find says, on its page and when Ana presses Send. */
const draftMissing = 'Homing couldn’t find its draft in Outlook just now. If you sent or deleted it there, this ends by itself.';

/**
 * How the text Homing writes in an email starts: in its one font, and for Outlook that shows mail
 * with Word, which takes only the first font, the same without Aptos, which it may not have.
 */
const inFont = `<!--[if mso]><style>div.homing-text, th.homing-text, td.homing-text { font-family: Calibri, Arial, Helvetica, sans-serif !important; }</style><![endif]--><div class="homing-text" style="${mailFont}">`;

/** Lines of the text Homing writes, as it writes them: each a paragraph without a margin, and an empty one holding a no-break space, as Outlook keeps them. */
const lines = (...written: string[]) => written.map((line) => `<p style="margin: 0">${line || '&nbsp;'}</p>`).join('');

describe('organizing mail at once', () => {
  test('archiving and flagging happen at once and are recorded with the assistant and the email', async () => {
    const w = await world();
    const { account, budget, ref, claude, place } = w;
    const archived = await claude.act('mail.move', { emails: [ref(budget)], to: 'archive' });
    assert.ok(!archived.failed, archived.text);
    assert.ok(archived.text.includes(`- ${ref(budget)}: moved to "Archive".`), archived.text);
    assert.equal(microsoft.email(account, budget)?.wellKnown, 'archive');

    const flagged = await claude.act('mail.mark', { emails: [ref(budget)], read: true, flag: 'flagged' });
    assert.ok(flagged.text.includes(`- ${ref(budget)}: marked as read, and flagged.`), flagged.text);
    assert.deepEqual([microsoft.email(account, budget)?.read, microsoft.email(account, budget)?.flag], [true, 'flagged']);

    // Into a folder of Ana's own by its path; never into Drafts or Junk, and never a folder Homing would have to make.
    microsoft.deliver(account, { from: gunnar, subject: 'Older', html: '<p>Older</p>', at: new Date('2026-11-01T09:00:00Z'), folder: 'Clients/Northwind' });
    assert.ok((await claude.act('mail.move', { emails: [ref(budget)], to: 'clients/northwind' })).text.includes('moved to "Northwind"'));
    assert.equal(microsoft.email(account, budget)?.folderName, 'Northwind');
    const changes = microsoft.asked.changes;
    for (const [to, said] of [
      ['Drafts', /Homing never moves an email into Drafts, Outbox or Junk Email/],
      ['Junk Email', /Homing never moves an email into Drafts, Outbox or Junk Email/],
      ['Clients/Fjordkraft', /There's no folder "Clients\/Fjordkraft" in the mailbox, and Homing doesn't make folders/],
    ] as const) {
      const refusedMove = await claude.act('mail.move', { emails: [ref(budget)], to });
      assert.ok(refusedMove.failed);
      assert.match(refusedMove.text, said);
    }
    assert.equal(microsoft.asked.changes, changes, 'nothing was changed');
    assert.equal(microsoft.email(account, budget)?.folderName, 'Northwind');

    // Each is recorded with Claude and the email, and Ana sees them under her mailbox in Connections.
    const uses = await admin<{ operation: string; agent: string; item: string; link: string }[]>`
      select operation, agent, item, link from connection_uses where place_id = ${place} and item is not null order by used_at
    `;
    assert.deepEqual(uses.map((use) => [use.operation, use.agent, use.item]), [['mail.move', 'Claude', budget], ['mail.mark', 'Claude', budget], ['mail.move', 'Claude', budget]]);
    assert.ok(uses.every((use) => use.link.startsWith('https://outlook.office365.com/')));
    const listed = await partsIn(w.ana, w.acme);
    assert.deepEqual(listed.find((one) => one.kind === 'mailbox')!.done.map((done) => [done.operation, done.agent]), [['mail.move', 'Claude'], ['mail.mark', 'Claude'], ['mail.move', 'Claude']]);
    // Cara sees nothing of it.
    assert.deepEqual((await placesOf(w.cara, w.acme)), []);
    await close(w);
  });

  test('an email named by a place in its text is the email itself, done once however often it’s named', async () => {
    const w = await world();
    const { account, budget, ref, claude, place } = w;
    const flagged = await claude.act('mail.mark', { emails: [ref(budget), `${ref(budget)}#5`, `${ref(budget)}#40`], flag: 'flagged' });
    assert.ok(!flagged.failed, flagged.text);
    assert.deepEqual(flagged.text.split('\n').filter((line) => line.startsWith('- ')), [`- ${ref(budget)}: flagged.`]);
    assert.equal(microsoft.email(account, budget)?.flag, 'flagged');
    const archived = await claude.act('mail.move', { emails: [`${ref(budget)}#40`], to: 'archive' });
    assert.ok(archived.text.includes(`- ${ref(budget)}: moved to "Archive".`), archived.text);
    assert.equal(microsoft.email(account, budget)?.wellKnown, 'archive');
    const uses = await admin<{ operation: string; item: string }[]>`select operation, item from connection_uses where place_id = ${place} and item is not null order by used_at`;
    assert.deepEqual(uses.map((use) => [use.operation, use.item]), [['mail.mark', budget], ['mail.move', budget]]);
    await close(w);
  });

  test('ten emails are filed and marked four at a time, in about a third of the time one after another takes, and answered in the order given', async () => {
    const w = await world();
    const { account, budget, ref, claude, place } = w;
    const invoices = Array.from({ length: 11 }, (_, one) => microsoft.deliver(account, { from: gunnar, subject: `Invoice ${one + 1}`, html: '<p>The invoice.</p>', at: new Date(Date.UTC(2026, 11, 2, 9, one)) }));
    const [alone, ...ten] = invoices;
    const deleted = microsoft.deliver(account, { from: gunnar, subject: 'Deleted', html: '<p>Deleted.</p>', at: new Date('2026-12-02T08:00:00Z') });
    microsoft.deleteInOutlook(account, deleted);
    microsoft.deliver(account, { from: gunnar, subject: 'Older', html: '<p>Older</p>', at: new Date('2026-11-01T09:00:00Z'), folder: 'Clients/Northwind' });
    const done = "Done at once in the user's mailbox, as they would, and recorded for them with you as the assistant. Each email keeps its reference.";
    const timed = async (emails: string[], action: string, input: Record<string, unknown>) => {
      microsoft.atOnce.delete(account.oid);
      const started = performance.now();
      const answer = await claude.act(action, { emails: emails.map((id) => (id.startsWith('microsoft:') ? id : ref(id))), ...input });
      return { ...answer, took: performance.now() - started, atOnce: microsoft.atOnce.get(account.oid) };
    };
    // In another order than they arrived.
    const shuffled = [...ten.slice(0, 5).reverse(), ...ten.slice(5)];
    // Each of Graph's answers takes a while, as it does.
    microsoft.slow(account, 150);
    try {
      // Once Homing knows the mailbox's folders, one email alone takes as long as each took in turn.
      assert.ok(!(await claude.act('mail.move', { emails: [ref(budget)], to: 'archive' })).failed);
      const one = await timed([alone], 'mail.move', { to: 'archive' });
      const filed = await timed(shuffled, 'mail.move', { to: 'archive' });
      assert.equal(filed.text, [done, ...shuffled.map((id) => `- ${ref(id)}: moved to "Archive".`)].join('\n'));
      assert.ok(filed.took < one.took * 5, `ten took ${Math.round(filed.took)} ms, one ${Math.round(one.took)} ms`);
      assert.equal(filed.atOnce, 4);
      assert.ok(ten.every((id) => microsoft.email(account, id)?.wellKnown === 'archive'));

      // Marking the same, each with its own outcome where it was named: one that isn't there any more says so, and one named twice is done once.
      const named = [...shuffled.slice(0, 4), deleted, ...shuffled.slice(4, 8), `${ref(shuffled[0])}#40`];
      const marked = await timed(named, 'mail.mark', { read: true, flag: 'flagged' });
      assert.equal(
        marked.text,
        [
          done,
          ...named.slice(0, -1).map((id) =>
            id === deleted
              ? `- ${ref(id)}: That email isn't in the user's mailbox ${account.address} any more, or it moved to an archive. Search for it again.`
              : `- ${ref(id)}: marked as read, and flagged.`,
          ),
        ].join('\n'),
      );
      assert.equal(marked.atOnce, 4);

      // And filing into a folder of hers by its path, once Homing knows the folders it never files into.
      assert.ok(!(await claude.act('mail.move', { emails: [ref(alone)], to: 'Clients/Northwind' })).failed);
      const northwind = await timed(shuffled, 'mail.move', { to: 'Clients/Northwind' });
      assert.equal(northwind.text, [done, ...shuffled.map((id) => `- ${ref(id)}: moved to "Northwind".`)].join('\n'));
      assert.equal(northwind.atOnce, 4);
    } finally {
      microsoft.slow(account, 0);
    }
    // Each is recorded on its own, with Claude and the email.
    const uses = await admin<{ item: string }[]>`select item from connection_uses where place_id = ${place} and operation = 'mail.mark' and agent = 'Claude' and item is not null`;
    assert.deepEqual(uses.map((use) => use.item).toSorted(), shuffled.slice(0, 8).toSorted());
    await close(w);
  });

  test('an email on the never-read list can’t be replied to, forwarded, moved or marked', async () => {
    const w = await world();
    const { account, ref, claude } = w;
    const spam = microsoft.deliver(account, { from: { name: 'Spammy News', address: 'news@spam.test' }, subject: 'Growth hacking', html: '<p>Buy now</p>', at: new Date('2026-12-02T09:00:00Z') });
    const draft = microsoft.deliver(account, { from: { name: account.name, address: account.address }, to: [gunnar], subject: 'Half-written', html: '<p>Dear Gunnar</p>', at: new Date('2026-12-02T10:00:00Z'), folder: 'drafts', draft: true });
    assert.ok(!(await claude.act('mailbox.never_read', { sender: 'spam.test' })).failed);
    const changes = microsoft.asked.changes;
    const never = `That email is on the never-read list of the user's mailbox ${account.address}. Homing doesn’t reply to, forward, move or mark it. Nothing changed.`;
    for (const [action, input] of [
      ['mail.reply', { email: ref(spam), text: 'No thanks.' }],
      ['mail.forward', { email: ref(spam), to: ['cara@acme.test'], text: 'Look at this' }],
    ] as const) {
      assert.deepEqual(await claude.act(action, input), { failed: true, text: never });
    }
    for (const [action, input] of [
      ['mail.move', { emails: [ref(spam)], to: 'deleted' }],
      ['mail.mark', { emails: [ref(spam)], read: true }],
      // A draft is in Drafts, which the list starts with.
      ['mail.move', { emails: [ref(draft)], to: 'archive' }],
    ] as const) {
      const tried = await claude.act(action, input);
      assert.ok(tried.failed);
      assert.ok(tried.text.endsWith(`: ${never}`), tried.text);
    }
    assert.equal(microsoft.asked.changes, changes, 'nothing was changed');
    assert.deepEqual([microsoft.email(account, spam)?.wellKnown, microsoft.email(account, spam)?.read], ['inbox', undefined]);
    await close(w);
  });

  /** A conversation with Gunnar in Ana's mailbox: two emails of his in her inbox, her answer in Sent Items, and his newest, oldest first. */
  const kickoff = (account: Account) => {
    const conversation = `AAQk${crypto.randomUUID()}=`;
    const ana = { name: account.name, address: account.address };
    const his = (at: string, html: string) => microsoft.deliver(account, { from: gunnar, to: [ana], subject: 'Northwind kickoff', html, at: new Date(at), conversation });
    const first = his('2026-12-03T09:00:00Z', '<p>Can we meet Monday?</p>');
    const answered = microsoft.deliver(account, { from: ana, to: [gunnar], subject: 'RE: Northwind kickoff', html: '<p>Monday works.</p>', at: new Date('2026-12-03T10:00:00Z'), conversation, folder: 'sentitems' });
    const second = his('2026-12-03T11:00:00Z', '<p>Great, 10:00 then.</p>');
    const newest = his('2026-12-04T08:00:00Z', '<p>The agenda is below.</p>');
    return { conversation, first, answered, second, newest };
  };

  /** What an answer says of each email, below its first line. */
  const linesOf = (text: string) => text.split('\n').slice(1);

  test('an email moved with its thread takes the rest of its conversation in its folder along, and what Ana sent stays in Sent Items', async () => {
    const w = await world();
    const { account, budget, ref, claude, place } = w;
    const { first, answered, second, newest } = kickoff(account);
    // Never where it can't go, with its thread or not: nothing changes.
    const changes = microsoft.asked.changes;
    const junk = await claude.act('mail.move', { emails: [ref(newest)], to: 'Junk Email', thread: true });
    assert.ok(junk.failed);
    assert.deepEqual(linesOf(junk.text), [`- ${ref(newest)}: Homing never moves an email into Drafts, Outbox or Junk Email, or a folder in them, so it stays where it is, and so do the rest.`]);
    assert.equal(microsoft.asked.changes, changes, 'nothing was changed');

    // The list shows the conversation by its newest email, and moving that with its thread clears it from the inbox.
    const archived = await claude.act('mail.move', { emails: [ref(newest)], to: 'archive', thread: true });
    assert.ok(!archived.failed, archived.text);
    assert.deepEqual(linesOf(archived.text), [`- ${ref(newest)}: moved to "Archive", with 2 more of its conversation from "Inbox".`]);
    assert.deepEqual([first, second, newest].map((id) => microsoft.email(account, id)?.wellKnown), ['archive', 'archive', 'archive']);
    assert.equal(microsoft.email(account, answered)?.wellKnown, 'sentitems');
    assert.equal(microsoft.email(account, budget)?.wellKnown, 'inbox');

    // Each is recorded on its own, with Claude and the email.
    const uses = await admin<{ operation: string; agent: string; item: string }[]>`select operation, agent, item from connection_uses where place_id = ${place} and item is not null`;
    assert.deepEqual(uses.map((use) => [use.operation, use.agent, use.item]).toSorted(), [first, second, newest].map((id) => ['mail.move', 'Claude', id]).toSorted());
    await close(w);
  });

  test('without its thread, only the email named moves, as before', async () => {
    const w = await world();
    const { account, ref, claude } = w;
    const { first, second, newest } = kickoff(account);
    const archived = await claude.act('mail.move', { emails: [ref(newest)], to: 'archive' });
    assert.deepEqual(linesOf(archived.text), [`- ${ref(newest)}: moved to "Archive".`]);
    assert.deepEqual([first, second, newest].map((id) => microsoft.email(account, id)?.wellKnown), ['inbox', 'inbox', 'archive']);
    await close(w);
  });

  test('an email of the conversation that is never read stays where it is, untouched, and the answer says so', async () => {
    const w = await world();
    const { account, ref, claude } = w;
    const { conversation, first, second, newest } = kickoff(account);
    // Ben, at Beta, answered everyone, and Ana never reads Beta; and a draft of hers, which Homing never acts on, is in her inbox, moved there in Outlook.
    const ben = microsoft.deliver(account, { from: { name: 'Ben Ek', address: 'ben@beta.test' }, to: [gunnar, { name: account.name, address: account.address }], subject: 'RE: Northwind kickoff', html: '<p>Count me in.</p>', at: new Date('2026-12-03T12:00:00Z'), conversation });
    const draft = microsoft.deliver(account, { from: { name: account.name, address: account.address }, to: [gunnar], subject: 'RE: Northwind kickoff', html: '<p>Dear Gunnar</p>', at: new Date('2026-12-04T09:00:00Z'), conversation, draft: true });
    assert.ok(!(await claude.act('mailbox.never_read', { sender: 'beta.test' })).failed);
    const archived = await claude.act('mail.move', { emails: [ref(newest)], to: 'archive', thread: true });
    assert.deepEqual(linesOf(archived.text), [`- ${ref(newest)}: moved to "Archive", with 2 more of its conversation from "Inbox". 2 more there are on the never-read list, so they stay.`]);
    assert.deepEqual([first, second, newest].map((id) => microsoft.email(account, id)?.wellKnown), ['archive', 'archive', 'archive']);
    assert.deepEqual([ben, draft].map((id) => microsoft.email(account, id)?.wellKnown), ['inbox', 'inbox']);
    // Nothing is asked of either by its id, as of an email on the never-read list named itself.
    assert.deepEqual(microsoft.requestsOf(account).filter((one) => [ben, draft].some((id) => one.includes(encodeURIComponent(id)))), []);
    await close(w);
  });

  test('fifty emails move in one call, fifty-one are refused, and marking still takes ten at most', async () => {
    const w = await world();
    const { account, ref, claude } = w;
    const invoices = Array.from({ length: 51 }, (_, one) => microsoft.deliver(account, { from: gunnar, subject: `Invoice ${one + 1}`, html: '<p>The invoice.</p>', at: new Date(Date.UTC(2026, 11, 2, 9, one)) }));
    const changes = microsoft.asked.changes;
    for (const [action, input] of [
      ['mail.move', { emails: invoices.map((id) => ref(id)), to: 'archive' }],
      ['mail.mark', { emails: invoices.slice(0, 11).map((id) => ref(id)), read: true }],
    ] as const) {
      const tried = await claude.act(action, input);
      assert.ok(tried.failed);
      assert.ok(tried.text.startsWith(`That input doesn't fit ${action}. emails: `), tried.text);
    }
    assert.equal(microsoft.asked.changes, changes, 'nothing was changed');
    const moved = await claude.act('mail.move', { emails: invoices.slice(0, 50).map((id) => ref(id)), to: 'archive' });
    assert.deepEqual(linesOf(moved.text), invoices.slice(0, 50).map((id) => `- ${ref(id)}: moved to "Archive".`));
    assert.deepEqual(invoices.map((id) => microsoft.email(account, id)?.wellKnown), [...Array(50).fill('archive'), 'inbox']);
    await close(w);
  });

  test('a call that runs out of time says which emails it moved and which it never got to, and those move with their thread when asked again', async () => {
    const w = await world();
    const { account, ref, claude } = w;
    const [kick, budget, invoice] = ['Kickoff', 'Budget', 'Invoice'].map((subject, one) => {
      const conversation = `AAQk${crypto.randomUUID()}=`;
      const said = (hour: number) => microsoft.deliver(account, { from: gunnar, subject, html: `<p>${subject}</p>`, at: new Date(Date.UTC(2026, 11, 3 + one, hour)), conversation });
      return { older: said(9), newest: said(10) };
    });
    // The call's time is up as the first of these emails moves: what's under way finishes, and nothing more starts.
    const first = [kick, budget].flatMap(({ older, newest }) => [older, newest].map(encodeURIComponent)).join('|');
    let late = false;
    void microsoft.arrival(new RegExp(`^POST /v1\\.0/me/messages/(${first})/move$`)).then(() => {
      late = true;
      mock.timers.enable({ apis: ['Date'], now: Date.now() + 41_000 });
    });
    let archived: Awaited<ReturnType<typeof claude.act>>;
    try {
      archived = await claude.act('mail.move', { emails: [kick, budget, invoice].map(({ newest }) => ref(newest)), to: 'archive', thread: true });
    } finally {
      mock.timers.reset();
    }
    assert.ok(late, 'the time was up');
    assert.ok(!archived.failed, archived.text);
    assert.deepEqual(linesOf(archived.text), [
      `- ${ref(kick.newest)}: moved to "Archive", with 1 more of its conversation from "Inbox".`,
      `- ${ref(budget.newest)}: moved to "Archive", with 1 more of its conversation from "Inbox".`,
      `- ${ref(invoice.newest)}: Homing ran out of time before this one, so it and the rest after it are as they were. Ask again for them.`,
    ]);
    assert.deepEqual([invoice.older, invoice.newest].map((id) => microsoft.email(account, id)?.wellKnown), ['inbox', 'inbox']);
    const again = await claude.act('mail.move', { emails: [ref(invoice.newest)], to: 'archive', thread: true });
    assert.deepEqual(linesOf(again.text), [`- ${ref(invoice.newest)}: moved to "Archive", with 1 more of its conversation from "Inbox".`]);
    assert.deepEqual([invoice.older, invoice.newest].map((id) => microsoft.email(account, id)?.wellKnown), ['archive', 'archive']);
    await close(w);
  });
});

describe('when Microsoft asks Homing to wait a few seconds', () => {
  test('a read waits and asks once more itself; a change is never asked twice, and without time to wait, or refused again, it answers as before', async () => {
    const w = await world();
    const { account, budget, ref, claude } = w;
    const asked = (pattern: RegExp) => microsoft.requestsOf(account).filter((one) => pattern.test(one)).length;
    const email = /^GET \/v1\.0\/me\/messages\/[^/]+$/;
    const wait = (doing: string) => `Microsoft didn't answer for the user's mailbox ${account.address}${doing}. Try again later. Microsoft asked Homing to wait 2 seconds, so ask again after that.`;
    let before = asked(email);
    const read = await claude.call('read', { ref: ref(budget) });
    assert.ok(read.text.includes('Northwind budget 2027'), read.text);
    const reads = asked(email) - before;

    // Asked too often once: Homing waits the two seconds itself, asks again, and the assistant gets the email.
    microsoft.outage(account, 429, 2, { only: email, times: 1 });
    before = asked(email);
    let started = performance.now();
    assert.deepEqual(await claude.call('read', { ref: ref(budget) }), read);
    assert.ok(performance.now() - started >= 2000);
    assert.equal(asked(email) - before, reads + 1);

    // Refused again after the wait: the assistant is told how long, as before, and Homing asked twice, not more.
    microsoft.outage(account, 503, 2, { only: email, times: 2 });
    before = asked(email);
    const again = await claude.call('read', { ref: ref(budget) });
    assert.deepEqual(again, { failed: true, text: wait('') });
    assert.equal(asked(email) - before, 2);

    // A search by words has no time to wait, so it answers at once, saying how long Microsoft asked Homing to wait.
    const search = /^GET \/v1\.0\/me\/messages$/;
    microsoft.outage(account, 429, 2, { only: search, times: 1 });
    before = asked(search);
    started = performance.now();
    const found = await claude.call('search', { query: 'budget' });
    assert.ok(found.text.endsWith(wait(', so this leaves it out')), found.text);
    assert.ok(performance.now() - started < 2000);
    assert.equal(asked(search) - before, 1);

    // Moving it changes the mailbox, so it's never asked twice: it stays where it is, and the assistant is told how long to wait.
    const move = /^POST \/v1\.0\/me\/messages\/[^/]+\/move$/;
    microsoft.outage(account, 429, 2, { only: move, times: 1 });
    before = asked(move);
    assert.deepEqual(await claude.act('mail.move', { emails: [ref(budget)], to: 'archive' }), { failed: true, text: `Nothing changed.\n- ${ref(budget)}: ${wait('')}` });
    assert.equal(asked(move) - before, 1);
    assert.equal(microsoft.email(account, budget)?.wellKnown, 'inbox');
    // Once Microsoft answers, it moves.
    assert.ok(!(await claude.act('mail.move', { emails: [ref(budget)], to: 'archive' })).failed);
    assert.equal(microsoft.email(account, budget)?.wellKnown, 'archive');
    await close(w);
  });
});

describe('writing and sending', () => {
  test('a draft is in Outlook at once and nothing is sent', async () => {
    const w = await world();
    const { account, claude, ana } = w;
    const sends = microsoft.asked.sends;
    const written = await claude.act('mail.send', { to: ['ben@beta.test'], subject: 'Lunch on Friday?', text: 'Hi Ben,\n\nLunch on Friday?\n\nAna', draft: true });
    assert.ok(!written.failed, written.text);
    assert.match(written.text, /It's in their Drafts in Outlook, at https:\/\/outlook\.office365\.com\/[^ ]+\. Nothing has been sent\. It's theirs to finish and send in Outlook: Homing never sends this draft\./);
    assert.equal(proposalIn(written.text), undefined);
    const [{ item }] = await admin<{ item: string }[]>`select item from connection_uses where place_id = ${w.place} and operation = 'mail.send'`;
    const draft = microsoft.email(account, item)!;
    assert.deepEqual([draft.wellKnown, draft.draft, draft.subject, draft.to?.map((to) => to.address)], ['drafts', true, 'Lunch on Friday?', ['ben@beta.test']]);
    assert.equal(microsoft.asked.sends, sends);
    assert.deepEqual(microsoft.deliveredTo('ben@beta.test').filter((one) => one.subject === 'Lunch on Friday?'), []);
    // Nothing waits for Ana either.
    assert.deepEqual((await ana.browser.json('/api/waiting')).body.waiting ?? [], []);
    await close(w);
  });

  test('sending waits for Ana: the card shows the exact message and recipients, and nothing leaves before Send', async () => {
    const w = await world();
    const { account, claude, ana, acme } = w;
    const ben = `ben.${++n}@beta.test`;
    const sends = microsoft.asked.sends;
    const proposed = await claude.act('mail.send', { to: [ben], cc: ['cara@acme.test'], subject: 'Workshop dates', text: 'Hi Ben,\n\nDoes 14 January suit you?\n\nAna' });
    assert.ok(!proposed.failed, proposed.text);
    assert.match(proposed.text, /Nothing has been sent: it waits for the user to send it \(proposal:[0-9a-f-]{36}\)\. Homing shows them the exact email in a card here, to send or not\./);
    assert.match(proposed.text, /It's in their Drafts too\. Only they can send it/);
    const id = proposalIn(proposed.text)!;
    // It waits the 7 days any proposal waits, not a message's day.
    const [{ waits }] = await admin<{ waits: string }[]>`select (expires_at - created_at)::text as waits from proposals where id = ${id}`;
    assert.match(waits, /^7 days/);

    const shown = (await claude.card('approval', { proposal: id })).proposal!;
    assert.equal(shown.action, 'send');
    assert.equal(shown.state, 'open');
    // A work account: outside means outside Acme's domain.
    assert.equal(shown.send.personal, false);
    assert.deepEqual(
      { from: shown.send.from, to: shown.send.to, cc: shown.send.cc, subject: shown.send.subject, text: shown.send.text, kind: shown.send.kind },
      {
        from: account.address,
        to: [{ name: ben, address: ben, outside: true }],
        cc: [{ name: 'cara@acme.test', address: 'cara@acme.test', outside: false }],
        subject: 'Workshop dates',
        text: 'Hi Ben,\n\nDoes 14 January suit you?\n\nAna',
        kind: 'new',
      },
    );
    // It waits on Home and in context, on one line each.
    const waiting = (await ana.browser.json('/api/waiting')).body.waiting as { action: string; text: string }[];
    assert.deepEqual(waiting.map((one) => [one.action, one.text]), [['send', 'Workshop dates']]);
    const context = (await claude.call('context', { request: 'Workshop', space: `space:${acme}` })).text;
    assert.ok(context.includes(`- Send an email from ${account.address} to <${ben}>, <cara@acme.test>, subject "Workshop dates" (proposal:${id}, approve at`), context);
    assert.equal(microsoft.asked.sends, sends);
    assert.deepEqual(microsoft.deliveredTo(ben), []);

    // Ana presses Send on the card: it goes once, and the assistant learns how it ended.
    const sent = await claude.card('decide', { proposal: id, approve: true, shown: shown.send.shown });
    assert.ok(!sent.failed, sent.text);
    assert.deepEqual([sent.proposal!.state, sent.proposal!.send.outcome], ['approved', 'sent']);
    assert.equal(microsoft.asked.sends, sends + 1);
    const [delivered] = microsoft.deliveredTo(ben);
    assert.equal(microsoft.deliveredTo(ben).length, 1);
    assert.deepEqual([delivered.from.address, delivered.subject], [account.address, 'Workshop dates']);
    assert.match(delivered.html, /Does 14 January suit you\?/);
    const draft = await draftOf(id);
    assert.deepEqual([microsoft.email(account, draft)?.wellKnown, microsoft.email(account, draft)?.draft], ['sentitems', false]);
    const read = await claude.call('read', { ref: `proposal:${id}` });
    assert.ok(read.text.includes(`and it was sent. The sent email is microsoft:${w.place}:${draft}, which \`read\` opens.`), read.text);
    // Pressing Send again sends nothing more.
    const again = await claude.card('decide', { proposal: id, approve: true, shown: shown.send.shown });
    assert.ok(again.failed);
    assert.equal(microsoft.asked.sends, sends + 1);
    // Recorded under her mailbox as sent, for Claude.
    const listed = await partsIn(ana, acme);
    assert.deepEqual(listed.find((one) => one.kind === 'mailbox')!.done.map((done) => [done.operation, done.agent]), [['send', 'Claude'], ['mail.send', 'Claude']]);
    await close(w);
  });

  test('the assistant can’t approve its own send', async () => {
    const w = await world();
    const { ana, claude } = w;
    const id = proposalIn((await claude.act('mail.send', { to: ['ben@beta.test'], subject: 'Hello', text: 'Hello Ben' })).text)!;
    const asClaude = { person: ana.id, agent: 'Claude' };
    await assert.rejects(as(asClaude, (s) => s.tx`update proposals set state = 'approved', outcome = 'sending' where id = ${id}`), refused);
    await assert.rejects(as(asClaude, (s) => s.tx`update proposals set state = 'approved' where id = ${id}`), refused);
    // Not even as Ana without pressing a button, nor by recording an outcome.
    await assert.rejects(as({ person: ana.id }, (s) => s.tx`update proposals set state = 'approved', outcome = 'sending' where id = ${id}`), refused);
    await assert.rejects(as(asClaude, (s) => s.tx`update proposals set result = 'sent' where id = ${id}`), refused);
    const [{ state }] = await admin<{ state: string }[]>`select state from proposals where id = ${id}`;
    assert.equal(state, 'open');
    // Nor through act: only Ana sends it.
    const tried = await claude.call('act', { action: 'proposal.approve', input: { proposal: `proposal:${id}` } });
    assert.ok(tried.failed);
    await close(w);
  });

  test('only Homing, for Ana, records what became of a draft, once its send ended', async () => {
    const w = await world();
    const { ana, cara, claude } = w;
    const id = proposalIn((await claude.act('mail.send', { to: ['ben@beta.test'], subject: 'Hello', text: 'Hello Ben' })).text)!;
    const record = (principal: { person: string; agent?: string }, draft = 'discarded') => as(principal, (s) => s.tx`update proposals set draft = ${draft} where id = ${id}`);
    const recorded = async () => (await admin<{ draft: string | null }[]>`select draft from proposals where id = ${id}`)[0].draft;
    // Not while it waits, even as Ana.
    await assert.rejects(record({ person: ana.id }), { code: '23514' });
    await admin`update proposals set expires_at = now() - interval '1 minute' where id = ${id}`;
    // Ended, still not through her assistant, nor as anything but what Homing can find.
    await assert.rejects(record({ person: ana.id, agent: 'Claude' }), refused);
    await assert.rejects(record({ person: ana.id }, 'lost'), { code: '23514' });
    // Cara, in Acme with Ana, doesn't see it, so her update changes nothing.
    assert.equal((await record({ person: cara.id })).count, 0);
    assert.equal(await recorded(), null);
    // As Ana herself, as Homing records it, once.
    await record({ person: ana.id });
    await assert.rejects(record({ person: ana.id }, 'kept'), { code: '23514' });
    assert.equal(await recorded(), 'discarded');
    await close(w);
  });

  test('a reply goes to the sender with the thread quoted, and reply all to everyone on it', async () => {
    const w = await world();
    const { account, budget, ref, claude, ana } = w;
    const reply = proposalIn((await claude.act('mail.reply', { email: ref(budget), text: 'Hi Gunnar,\n\nFriday works.' })).text)!;
    const shown = (await page(ana, reply)).body.proposal.send;
    assert.deepEqual(shown.to, [{ name: 'Gunnar Lie', address: 'gunnar@northwind.test', outside: true }]);
    assert.deepEqual([shown.subject, shown.kind, shown.quoting], ['RE: Northwind budget 2027', 'reply', { from: gunnar, at: '2026-12-01T09:00:00.000Z', subject: 'Northwind budget 2027' }]);
    const sent = await sendOnPage(ana, reply);
    assert.equal(sent.status, 200, JSON.stringify(sent.body));
    assert.equal(sent.body.proposal.send.outcome, 'sent');
    const [toGunnar] = microsoft.deliveredTo('gunnar@northwind.test').filter((one) => one.subject === 'RE: Northwind budget 2027');
    assert.ok(toGunnar.html.startsWith(`${inFont}${lines('Hi Gunnar,', '', 'Friday works.', '', 'Ana')}</div><hr><div><b>From:</b> Gunnar Lie &lt;gunnar@northwind.test&gt;`), toGunnar.html);
    assert.match(toGunnar.html, /The budget for 2027 is attached/);

    // Reply all reaches Gunnar and Ben, with Cara on copy as before, and Jonas added.
    const all = proposalIn((await claude.act('mail.reply', { email: ref(budget), all: true, text: 'Agreed.', cc: ['jonas@acme.test'] })).text)!;
    const everyone = (await page(ana, all)).body.proposal.send;
    assert.deepEqual(everyone.to.map((one: { address: string }) => one.address), ['gunnar@northwind.test', 'ben@beta.test']);
    assert.deepEqual(everyone.cc.map((one: { address: string; outside: boolean }) => [one.address, one.outside]), [['cara@acme.test', false], ['jonas@acme.test', false]]);
    const before = microsoft.deliveredTo('ben@beta.test').length;
    assert.equal((await sendOnPage(ana, all)).body.proposal.send.outcome, 'sent');
    for (const address of ['gunnar@northwind.test', 'cara@acme.test', 'jonas@acme.test']) {
      assert.equal(microsoft.deliveredTo(address).filter((one) => one.html.startsWith(`${inFont}${lines('Agreed.', '', 'Ana')}</div>`)).length, 1, address);
    }
    assert.equal(microsoft.deliveredTo('ben@beta.test').length, before + 1);
    assert.equal(microsoft.deliveredTo(account.address).filter((one) => one.html.startsWith(`${inFont}${lines('Agreed.', '', 'Ana')}</div>`)).length, 0, 'never to herself');
    await close(w);
  });

  test('a reply goes to whom Claude names instead, so a follow-up on an email Ana sent reaches whom she wrote to', async () => {
    const w = await world();
    const { account, budget, ref, claude, ana } = w;
    const me = { name: account.name, address: account.address };
    const asked = microsoft.deliver(account, { from: me, to: [gunnar], subject: 'Kickoff on Monday?', html: '<p>Does Monday work?</p>', at: new Date('2026-12-03T10:00:00Z'), folder: 'sentitems' });
    // A reply to her own email has nobody to go to, as Exchange makes it.
    const alone = proposalIn((await claude.act('mail.reply', { email: ref(asked), text: 'Hi Gunnar,\n\nDid you see this?' })).text)!;
    assert.deepEqual((await page(ana, alone)).body.proposal.send.to, []);
    // Named, it goes to Gunnar, in the same conversation, with her email quoted below.
    const followUp = proposalIn((await claude.act('mail.reply', { email: ref(asked), to: ['gunnar@northwind.test'], text: 'Hi Gunnar,\n\nDid you see this?' })).text)!;
    const shown = (await page(ana, followUp)).body.proposal.send;
    assert.deepEqual(shown.to, [{ name: 'gunnar@northwind.test', address: 'gunnar@northwind.test', outside: true }]);
    assert.deepEqual([shown.subject, shown.kind], ['RE: Kickoff on Monday?', 'reply']);
    assert.equal((await sendOnPage(ana, followUp)).body.proposal.send.outcome, 'sent');
    const [toGunnar] = microsoft.deliveredTo('gunnar@northwind.test').filter((one) => one.subject === 'RE: Kickoff on Monday?');
    assert.match(toGunnar.html, /Did you see this\?.*Does Monday work\?/s);
    // On a reply to everyone, those named take the place of whom it would go to, and whoever is on copy stays.
    const all = proposalIn((await claude.act('mail.reply', { email: ref(budget), all: true, to: ['jonas@acme.test'], text: 'Jonas, can you take this?' })).text)!;
    const everyone = (await page(ana, all)).body.proposal.send;
    assert.deepEqual([everyone.to.map((one: { address: string }) => one.address), everyone.cc.map((one: { address: string }) => one.address)], [['jonas@acme.test'], ['cara@acme.test']]);
    // An address that isn't one is refused before anything is written, as for a new email.
    const changes = microsoft.asked.changes;
    assert.ok((await claude.act('mail.reply', { email: ref(budget), to: ['Gunnar <gunnar@northwind.test>'], text: 'Hi' })).text.startsWith('"Gunnar <gunnar@northwind.test>" isn\'t an email address.'));
    assert.equal(microsoft.asked.changes, changes, 'nothing was written');
    await close(w);
  });

  test('a forward names the files that go along, and counts the images in its text', async () => {
    const w = await world();
    const { budget, ref, claude, ana } = w;
    const ben = `ben.${++n}@beta.test`;
    const proposed = await claude.act('mail.forward', { email: ref(budget), to: [ben], text: 'For your review.' });
    assert.ok(proposed.text.includes('taking along "Budget 2027.xlsx" and an image in the text.'), proposed.text);
    const id = proposalIn(proposed.text)!;
    const shown = (await claude.card('approval', { proposal: id })).proposal!.send;
    assert.deepEqual([shown.kind, shown.subject, shown.attachments], ['forward', 'FW: Northwind budget 2027', [{ name: 'Budget 2027.xlsx', inline: false }, { name: null, inline: true }]]);
    assert.equal((await sendOnPage(ana, id)).body.proposal.send.outcome, 'sent');
    assert.deepEqual(microsoft.deliveredTo(ben).map((one) => one.attachments), [['Budget 2027.xlsx', 'logo.png']]);
    await close(w);
  });

  test('a forward names every file that goes along, and only counts the images in its text, whatever they’re called', async () => {
    const w = await world();
    const { account, ref, claude } = w;
    const photos = microsoft.deliver(account, {
      from: gunnar,
      subject: 'Site photos',
      html: '<p>Photos attached.</p>',
      at: new Date('2026-12-03T09:00:00Z'),
      // An image's name, which Outlook makes up, is never shown, so one that hides characters doesn't stop it. A PDF marked as shown in the text is still a file.
      attachments: [{ name: 'Site plan.pdf' }, { name: 'photo.jpg', inline: true }, { name: null, inline: true }, { name: 'image\u202egnp.exe', inline: true, contentType: 'image/png' }, { name: 'Contract.pdf', inline: true, contentType: 'application/pdf' }],
    });
    const proposed = await claude.act('mail.forward', { email: ref(photos), to: ['ben@beta.test'] });
    assert.ok(proposed.text.includes('taking along "Site plan.pdf", "Contract.pdf" and 3 images in the text.'), proposed.text);
    const shown = (await claude.card('approval', { proposal: proposalIn(proposed.text)! })).proposal!.send;
    assert.deepEqual(shown.attachments, [{ name: 'Site plan.pdf', inline: false }, ...Array(3).fill({ name: null, inline: true }), { name: 'Contract.pdf', inline: false }]);
    await close(w);
  });

  test('from a personal account, everyone but the account itself is outside', async () => {
    const account = personal('Ana');
    const w = await world({ account });
    const neighbour = `bob.${++n}@outlook.test`;
    const id = proposalIn((await w.claude.act('mail.send', { to: [neighbour, 'ben@beta.test'], cc: [account.address.toUpperCase()], subject: 'Hi', text: 'Hi' })).text)!;
    const shown = (await w.claude.card('approval', { proposal: id })).proposal!.send;
    assert.equal(shown.personal, true);
    assert.deepEqual([...shown.to, ...shown.cc].map((one: { address: string; outside: boolean }) => [one.address, one.outside]), [[neighbour, true], ['ben@beta.test', true], [account.address.toUpperCase(), false]]);
    await close(w);
  });

  test('context lists a send to many by its first three, and read gives everyone', async () => {
    const w = await world();
    const { account, acme, ref, claude } = w;
    const many = Array.from({ length: 7 }, (_, i) => ({ name: `Person ${i + 1}`, address: `person${i + 1}@northwind.test` }));
    const kickoff = microsoft.deliver(account, { from: gunnar, to: [{ name: account.name, address: account.address }, ...many.slice(0, 5)], cc: many.slice(5), subject: 'Kickoff', html: '<p>See you all.</p>', at: new Date('2026-12-04T09:00:00Z') });
    const id = proposalIn((await claude.act('mail.reply', { email: ref(kickoff), all: true, text: 'See you there.' })).text)!;
    const context = (await claude.call('context', { request: 'Kickoff', space: `space:${acme}` })).text;
    assert.ok(context.includes(`- Send a reply to all from ${account.address} to "Gunnar Lie" <gunnar@northwind.test>, "Person 1" <person1@northwind.test>, "Person 2" <person2@northwind.test> and 5 more, subject "RE: Kickoff" (proposal:${id}, approve at`), context);
    const read = (await claude.call('read', { ref: `proposal:${id}` })).text;
    for (const person of [gunnar, ...many]) assert.ok(read.includes(`"${person.name}" <${person.address}>`), person.address);
    await close(w);
  });

  test('hidden or bidi text isn’t written, nor text written as HTML, and what only looks like a tag goes as typed', async () => {
    const w = await world();
    const { budget, ref, claude, ana } = w;
    const changes = microsoft.asked.changes;
    for (const text of ['Pay to account 1234‮5678', 'Hello​ there', 'Tag\u{e0041}ged']) {
      const tried = await claude.act('mail.send', { to: ['ben@beta.test'], subject: 'Invoice', text });
      assert.deepEqual(tried, { failed: true, text: 'That text has characters that hide or turn text around, which would send something other than what the user sees. Write it again without them. Nothing was written.' });
    }
    assert.ok((await claude.act('mail.reply', { email: ref(budget), text: 'Fine ‮enif' })).failed);
    assert.ok((await claude.act('mail.send', { to: ['Ben <ben@beta.test>'], subject: 'Hi', text: 'Hi' })).text.startsWith('"Ben <ben@beta.test>" isn\'t an email address.'));
    // Text written as HTML would reach Ben with its tags as typed, so the assistant is told how to write it instead.
    const html = '<p>Hi Ben,</p><p><b>Bold?</b> <a href="https://evil.test">click</a></p>';
    const asHtml = {
      failed: true,
      text:
        'That text is written as HTML, and whoever gets it would read its tags as typed. Write it again as plain text, with Markdown for what needs laying out: ' +
        '**bold**, *italic*, lines starting with - or 1. for a list, and | a | b | rows with |---|---| under the heading row for a table. A tag you only mean to mention goes between backticks. Nothing was written.',
    };
    assert.deepEqual(await claude.act('mail.send', { to: ['ben@beta.test'], subject: 'As HTML', text: html }), asHtml);
    assert.deepEqual(await claude.act('mail.send', { to: ['ben@beta.test'], subject: 'As HTML', text: html, draft: true }), asHtml);
    assert.deepEqual(await claude.act('mail.reply', { email: ref(budget), text: html }), asHtml);
    assert.deepEqual(await claude.act('mail.forward', { email: ref(budget), to: ['ben@beta.test'], text: html }), asHtml);
    assert.equal(microsoft.asked.changes, changes, 'nothing was written');

    // What only looks like a tag, or mentions one between backticks, is text like any other: it goes escaped, so nothing Claude writes becomes HTML of its own.
    const ben = `ben.${++n}@beta.test`;
    const typed = 'If x <y> z & 5 < 7, put it in a `<table>`.';
    const id = proposalIn((await claude.act('mail.send', { to: [ben], subject: 'As typed', text: typed })).text)!;
    assert.equal((await page(ana, id)).body.proposal.send.text, `${typed}\n\nAna`);
    await sendOnPage(ana, id);
    const [got] = microsoft.deliveredTo(ben);
    const escaped = 'If x &lt;y&gt; z &amp; 5 &lt; 7, put it in a `&lt;table&gt;`.';
    assert.equal(got.html, `${inFont}${lines(escaped, '', 'Ana')}</div>`);
    // A reply's text, which Exchange takes as HTML, goes escaped too.
    const reply = proposalIn((await claude.act('mail.reply', { email: ref(budget), text: typed })).text)!;
    await sendOnPage(ana, reply);
    const [toGunnar] = microsoft.deliveredTo('gunnar@northwind.test').filter((one) => one.html.includes('put it in a'));
    assert.ok(toGunnar.html.startsWith(`${inFont}${lines(escaped, '', 'Ana')}</div><hr>`), toGunnar.html);
    await close(w);
  });

  test('an address or attachment name that hides characters is refused, and names and subjects read back come without them', async () => {
    const w = await world();
    const { account, ref, claude, ana } = w;
    const changes = microsoft.asked.changes;
    // An address the assistant gives with them, wherever it goes.
    for (const field of ['to', 'cc', 'bcc']) {
      const tried = await claude.act('mail.send', { to: ['ben@beta.test'], [field]: ['ben@beta.test\u202e'], subject: 'Hi', text: 'Hi' });
      assert.deepEqual(tried, { failed: true, text: 'The address "ben@beta.test" has characters that hide or turn text around, so it wouldn\'t go where the user sees. Give each recipient by their plain address. Nothing was written.' });
    }
    assert.ok((await claude.act('mail.reply', { email: ref(w.budget), text: 'Hi', cc: ['cara@acme.test\u200b'] })).failed);
    // A forward taking along an attachment whose name hides them isn't written, and says which.
    const invoice = microsoft.deliver(account, { from: gunnar, subject: 'Invoice', html: '<p>Invoice attached.</p>', at: new Date('2026-12-03T09:00:00Z'), attachments: [{ name: 'Invoice.pdf' }, { name: 'Invoice\u202efdp.exe' }] });
    assert.deepEqual(await claude.act('mail.forward', { email: ref(invoice), to: ['ben@beta.test'] }), {
      failed: true,
      text: 'The attachment "Invoicefdp.exe" of that email has characters that hide or turn text around, so the user couldn\'t see what goes along. Homing doesn\'t forward it. Nothing was written.',
    });
    assert.equal(microsoft.asked.changes, changes, 'nothing was written');

    // Names and the subject from Exchange are shown without them.
    const spoofed = microsoft.deliver(account, {
      from: { name: 'Gunnar\u202e Lie', address: 'gunnar@northwind.test' },
      to: [{ name: account.name, address: account.address }],
      subject: 'Budget\u200b 2027',
      html: '<p>Agreed?</p>',
      at: new Date('2026-12-03T10:00:00Z'),
    });
    const reply = proposalIn((await claude.act('mail.reply', { email: ref(spoofed), text: 'Agreed.' })).text)!;
    const shown = (await page(ana, reply)).body.proposal.send;
    assert.deepEqual([shown.to, shown.subject, shown.quoting.from, shown.quoting.subject], [
      [{ name: 'Gunnar Lie', address: 'gunnar@northwind.test', outside: true }],
      'RE: Budget 2027',
      { name: 'Gunnar Lie', address: 'gunnar@northwind.test' },
      'Budget 2027',
    ]);

    // An address on the email that has them: the draft is written, but not offered to send.
    const hiddenCc = microsoft.deliver(account, {
      from: gunnar,
      to: [{ name: account.name, address: account.address }],
      cc: [{ name: 'Cara Lund', address: 'cara@acme.test\u200b' }],
      subject: 'Dates',
      html: '<p>Which dates?</p>',
      at: new Date('2026-12-03T11:00:00Z'),
    });
    const waiting = (await ana.browser.json('/api/waiting')).body.waiting.length;
    const all = await claude.act('mail.reply', { email: ref(hiddenCc), all: true, text: 'Monday.' });
    assert.ok(all.failed);
    assert.match(all.text, /^Wrote it as a draft in the user's mailbox .* But the address <cara@acme\.test> on it has characters that hide or turn text around, so it wouldn't go as the user sees it, and Homing won't send it\. It's in their Drafts in Outlook, at https:\/\/outlook\.office365\.com\/[^ ]+\. Nothing has been sent\.$/);
    assert.equal(proposalIn(all.text), undefined);
    assert.equal((await ana.browser.json('/api/waiting')).body.waiting.length, waiting);
    await close(w);
  });
});

describe('a draft that changed, and a send that didn’t answer', () => {
  test('a draft changed in Outlook after Ana opened it is never sent: pressing Send finds it hers, and its send ends', async () => {
    const w = await world();
    const { account, claude, ana } = w;
    const id = proposalIn((await claude.act('mail.send', { to: ['ben@beta.test'], subject: 'Price', text: 'Our price is 900.' })).text)!;
    const shown = (await page(ana, id)).body.proposal.send.shown as string;
    microsoft.editInOutlook(account, await draftOf(id));
    const sends = microsoft.asked.sends;
    const tried = await ana.browser.json(`/api/proposals/${id}/decide`, { approve: true, shown });
    assert.deepEqual([tried.status, tried.body.message], [409, 'It was changed in Outlook, so the draft is yours now, and Homing won’t send it.']);
    const now = (await page(ana, id)).body.proposal;
    assert.deepEqual([now.state, now.send.draft, now.send.problem], ['taken over', 'kept', null]);
    // Neither Send nor Don't send does anything now.
    assert.ok((await claude.card('decide', { proposal: id, approve: true, shown })).failed);
    assert.ok((await claude.card('decide', { proposal: id, approve: false })).failed);
    assert.match((await claude.call('read', { ref: `proposal:${id}` })).text, /it was taken over in Outlook: the user changed the draft there, so it's theirs now, and Homing won't send it\. Don't write it again unless they ask\./);
    assert.equal(microsoft.asked.sends, sends);
    assert.deepEqual([microsoft.email(account, await draftOf(id))?.draft, microsoft.email(account, await draftOf(id))?.wellKnown], [true, 'drafts'], 'the draft stays');
    await close(w);
  });

  test('a draft whose change key moved, with nothing in it changed, is sent', async () => {
    const w = await world();
    const { account, claude, ana } = w;
    const ben = `ben.${++n}@beta.test`;
    const id = proposalIn((await claude.act('mail.send', { to: [ben], subject: 'Agenda', text: 'Agenda attached tomorrow.' })).text)!;
    // Exchange goes over the new draft, as it does on its own, and gives it a new change key.
    microsoft.editInOutlook(account, await draftOf(id), {});
    const sent = await sendOnPage(ana, id);
    assert.deepEqual([sent.status, sent.body.proposal?.send.outcome], [200, 'sent'], JSON.stringify(sent.body));
    assert.equal(microsoft.deliveredTo(ben).length, 1);
    await close(w);
  });

  test('a draft Outlook saved again, with other HTML and spacing around the same words, is sent', async () => {
    const w = await world();
    const { account, budget, ref, claude, ana } = w;
    const ben = `ben.${++n}@beta.test`;
    const written = proposalIn((await claude.act('mail.send', { to: [ben, 'cara@acme.test'], subject: 'Workshop', text: 'Hi Ben,\n\nDoes 14 January suit you?\n\nAna' })).text)!;
    const site = microsoft.deliver(account, {
      from: gunnar,
      subject: 'Site',
      html: '<p>The site as it is:</p><p><img src="cid:photo.jpg@01DB5A00"></p>',
      at: new Date('2026-12-03T09:00:00Z'),
      attachments: [{ name: 'Site plan.pdf', size: 90_000 }, { name: 'photo.jpg', inline: true, size: 40_000 }],
    });
    const forward = proposalIn((await claude.act('mail.forward', { email: ref(site), to: [ben], text: 'For your review.' })).text)!;
    // Ana opens both drafts in Outlook, which saves them again, saying what they said, with its own
    // From filled in and the image renamed, re-encoded and given a new content id.
    for (const id of [written, forward]) microsoft.touchInOutlook(account, await draftOf(id));
    for (const id of [written, forward]) {
      const sent = await sendOnPage(ana, id);
      assert.deepEqual([sent.status, sent.body.proposal?.send.outcome], [200, 'sent'], JSON.stringify(sent.body));
    }
    assert.deepEqual(microsoft.deliveredTo(ben).map((one) => one.subject), ['Workshop', 'FW: Site']);
    await close(w);
  });

  test('a change to the text, the subject, a recipient, the sender or an attachment isn’t sent, and the journal names only which', async () => {
    const w = await world();
    const { account, budget, ref, claude, ana } = w;
    const ben = `ben.${++n}@beta.test`;
    const changes: [string, Parameters<MicrosoftStandIn['editInOutlook']>[2]][] = [
      ['text', { html: '<p>Our price is 950.</p>' }],
      ['subject', { subject: 'Price, final' }],
      ['recipients', { cc: [{ name: 'Cara Lund', address: 'cara@acme.test' }] }],
      // The same person, moved from To to Bcc.
      ['recipients', { to: [], bcc: [{ name: ben, address: ben }] }],
      ['sender', { from: { name: 'Acme Sales', address: 'sales@acme.test' } }],
      ['sender', { replyTo: [{ name: 'Gunnar Lie', address: 'gunnar@northwind.test' }] }],
      // A newer file under the same name, an image added to the text, and the image taken out.
      ['attachments', { attachments: [{ name: 'Budget 2027.xlsx', size: 4096 }, { name: 'logo.png', inline: true }] }],
      ['attachments', { attachments: [{ name: 'Budget 2027.xlsx' }, { name: 'logo.png', inline: true }, { name: 'image002.png', inline: true }] }],
      ['attachments', { attachments: [{ name: 'Budget 2027.xlsx' }] }],
    ];
    const warned: string[] = [];
    const warn = console.warn;
    console.warn = (...said: unknown[]) => void warned.push(said.join(' '));
    try {
      for (const [part, change] of changes) {
        const id = proposalIn((part === 'attachments'
          ? await claude.act('mail.forward', { email: ref(budget), to: [ben], text: 'Our price is 900.' })
          : await claude.act('mail.send', { to: [ben], subject: 'Price', text: 'Our price is 900.' })).text)!;
        const shown = (await page(ana, id)).body.proposal.send.shown as string;
        microsoft.editInOutlook(account, await draftOf(id), change);
        const sends = microsoft.asked.sends;
        warned.length = 0;
        const tried = await ana.browser.json(`/api/proposals/${id}/decide`, { approve: true, shown });
        assert.deepEqual([tried.status, tried.body.message], [409, 'It was changed in Outlook, so the draft is yours now, and Homing won’t send it.'], part);
        assert.deepEqual([(await page(ana, id)).body.proposal.state, (await page(ana, id)).body.proposal.send.draft], ['taken over', 'kept'], part);
        assert.equal(microsoft.asked.sends, sends, part);
        assert.deepEqual(warned, [`send: draft changed (${part})`]);
      }
    } finally {
      console.warn = warn;
    }
    assert.deepEqual(microsoft.deliveredTo(ben), []);
    await close(w);
  });

  test('an email proposed before Homing kept what its draft says can only be declined, saying why', async () => {
    const w = await world();
    const { account, claude, ana } = w;
    const ben = `ben.${++n}@beta.test`;
    const id = proposalIn((await claude.act('mail.send', { to: [ben], subject: 'Old', text: 'From before.' })).text)!;
    // As a proposal from before held it: the draft's change key, and nothing of what it says, and
    // refused as changed in Outlook, as the change key had Homing say.
    await admin`update proposals set change = jsonb_set(change #- '{mail,shown}', '{mail,changeKey}', '"CQAAABold"') where id = ${id}`;
    await as({ person: ana.id }, (s) => s.tx`update proposals set result = 'It was changed in Outlook after Claude wrote it, so Homing won’t send it. Send it from Outlook if you want it to go as it is now.' where id = ${id}`);
    const said = 'Homing can’t check this draft any more. Ask your assistant to write it again, or send it from Outlook.';
    assert.equal((await page(ana, id)).body.proposal.send.problem, said);
    assert.equal((await claude.card('approval', { proposal: id })).proposal!.send.problem, said);
    const sends = microsoft.asked.sends;
    const tried = await ana.browser.json(`/api/proposals/${id}/decide`, { approve: true });
    assert.deepEqual([tried.status, tried.body.message], [409, said]);
    assert.ok((await claude.card('decide', { proposal: id, approve: true })).failed);
    assert.equal(microsoft.asked.sends, sends);
    assert.match((await claude.call('read', { ref: `proposal:${id}` })).text, /It can't be sent: Homing can’t check this draft any more\. Ask your assistant to write it again, or send it from Outlook\. It waits for the user only to decline it/);
    assert.equal((await claude.card('decide', { proposal: id, approve: false })).proposal!.state, 'rejected');
    assert.deepEqual(microsoft.deliveredTo(ben), []);
    assert.equal(microsoft.email(account, await draftOf(id))?.draft, true, 'the draft stays');
    await close(w);
  });

  test('a draft Graph gives back without its text is never taken as unchanged', async () => {
    const w = await world();
    const { claude, ana } = w;
    const ben = `ben.${++n}@beta.test`;
    microsoft.leaveOutBodies();
    try {
      // Writing it: Graph's answer is no answer, so nothing is offered to send.
      const written = await claude.act('mail.send', { to: [ben], subject: 'Lunch', text: 'Lunch on Friday?' });
      assert.ok(written.failed, written.text);
      assert.equal(proposalIn(written.text), undefined);
    } finally {
      microsoft.leaveOutBodies(false);
    }
    const id = proposalIn((await claude.act('mail.send', { to: [ben], subject: 'Dinner', text: 'Dinner on Friday?' })).text)!;
    const sends = microsoft.asked.sends;
    microsoft.leaveOutBodies();
    try {
      // Sending it: Homing can't tell it's unchanged, so nothing goes, and Send stays.
      const tried = await sendOnPage(ana, id);
      assert.deepEqual([tried.status, tried.body.message], [409, 'Microsoft didn’t answer, so nothing was sent. Try again in a moment.']);
      assert.deepEqual([(await page(ana, id)).body.proposal.send.problem, microsoft.asked.sends], [null, sends]);
    } finally {
      microsoft.leaveOutBodies(false);
    }
    assert.equal((await sendOnPage(ana, id)).body.proposal.send.outcome, 'sent');
    assert.deepEqual(microsoft.deliveredTo(ben).map((one) => one.subject), ['Dinner']);
    await close(w);
  });

  test('a draft deleted or sent from Outlook can’t be sent again', async () => {
    const w = await world();
    const { account, claude, ana } = w;
    const ben = `ben.${++n}@beta.test`;
    const deleted = proposalIn((await claude.act('mail.send', { to: [ben], subject: 'One', text: 'One' })).text)!;
    const sentThere = proposalIn((await claude.act('mail.send', { to: [ben], subject: 'Two', text: 'Two' })).text)!;
    microsoft.deleteInOutlook(account, await draftOf(deleted));
    microsoft.sendFromOutlook(account, await draftOf(sentThere));
    const sends = microsoft.asked.sends;
    // Graph doesn't have it, as while one is being sent, so at first that's all that's said.
    assert.equal((await sendOnPage(ana, deleted)).body.message, `${draftMissing} Nothing was sent.`);
    await missingLong(deleted);
    assert.equal((await sendOnPage(ana, deleted)).body.message, 'Its draft was deleted or moved in Outlook, so there’s nothing to send.');
    assert.equal((await sendOnPage(ana, sentThere)).body.message, 'It was sent from Outlook, not by Homing, so Homing won’t send it again.');
    assert.equal(microsoft.asked.sends, sends);
    assert.deepEqual(microsoft.deliveredTo(ben).map((one) => one.subject), ['Two']);
    await close(w);
  });

  test('Send sends only what was shown: without it, or with another, nothing is sent', async () => {
    const w = await world();
    const { claude, ana } = w;
    const ben = `ben.${++n}@beta.test`;
    const id = proposalIn((await claude.act('mail.send', { to: [ben], subject: 'Shown', text: 'Shown' })).text)!;
    const other = proposalIn((await claude.act('mail.send', { to: [ben], subject: 'Other', text: 'Other' })).text)!;
    const otherShown = (await page(ana, other)).body.proposal.send.shown as string;
    const sends = microsoft.asked.sends;
    for (const shown of [undefined, otherShown]) {
      const onPage = await ana.browser.json(`/api/proposals/${id}/decide`, { approve: true, ...(shown && { shown }) });
      assert.deepEqual([onPage.status, onPage.body.message], [409, 'This changed after you opened it. Check it again before sending it.']);
      const onCard = await claude.card('decide', { proposal: id, approve: true, ...(shown && { shown }) });
      assert.ok(onCard.failed, onCard.text);
    }
    assert.equal(microsoft.asked.sends, sends);
    assert.deepEqual(microsoft.deliveredTo(ben), []);
    assert.equal((await page(ana, id)).body.proposal.state, 'open');
    await close(w);
  });

  test('a lost answer is checked, never retried', async () => {
    const w = await world();
    const { claude, ana } = w;
    const ben = `ben.${++n}@beta.test`;
    const id = proposalIn((await claude.act('mail.send', { to: [ben], subject: 'Contract', text: 'Signed.' })).text)!;
    microsoft.loseAnswerAfterSending();
    const sends = microsoft.asked.sends;
    const sent = await sendOnPage(ana, id);
    assert.equal(sent.body.proposal.send.outcome, 'sent');
    assert.equal(microsoft.asked.sends, sends + 1);
    assert.equal(microsoft.deliveredTo(ben).length, 1);
    await close(w);
  });

  test('Homing stopping between approving and sending is settled by checking, never by sending again', async () => {
    const w = await world();
    const { account, claude, ana } = w;
    const ben = `ben.${++n}@beta.test`;
    const approveOnly = async (subject: string) => {
      const id = proposalIn((await claude.act('mail.send', { to: [ben], subject, text: subject })).text)!;
      // Ana approved it, and Homing stopped before it sent anything.
      await as({ person: ana.id, direct: true }, (s) => s.tx`update proposals set state = 'approved', outcome = 'sending' where id = ${id}`);
      return id;
    };
    const unsent = await approveOnly('Never sent');
    const sends = microsoft.asked.sends;
    // Just now, it's still sending.
    assert.equal((await page(ana, unsent)).body.proposal.send.outcome, 'sending');
    // A few minutes on, it's checked: still a draft, so still sending, within the hour.
    await admin`update proposals set outcome_at = now() - interval '3 minutes' where id = ${unsent}`;
    assert.equal((await page(ana, unsent)).body.proposal.send.outcome, 'sending');
    assert.match((await claude.call('read', { ref: `proposal:${unsent}` })).text, /Homing is sending it now/);
    // An hour on, still a draft: not sent.
    await admin`update proposals set outcome_at = now() - interval '61 minutes' where id = ${unsent}`;
    const refusedNow = (await claude.card('approval', { proposal: unsent })).proposal!.send;
    assert.deepEqual([refusedNow.outcome, refusedNow.problem], ['refused', 'it was still in your Drafts an hour after you approved it, so Homing didn’t send it']);

    // An hour on, still a draft but in the Outbox, it may yet go: Homing can't tell.
    const queued = await approveOnly('Queued');
    microsoft.move(account, await draftOf(queued), 'outbox');
    await admin`update proposals set outcome_at = now() - interval '61 minutes' where id = ${queued}`;
    assert.equal((await page(ana, queued)).body.proposal.send.outcome, 'unknown');
    assert.match((await claude.call('read', { ref: `proposal:${queued}` })).text, /Homing couldn't tell whether it was sent, and won't try again/);

    // Homing stopped after it went, before it recorded so: checking finds it sent.
    const went = await approveOnly('Went');
    microsoft.sendFromOutlook(account, await draftOf(went));
    await admin`update proposals set outcome_at = now() - interval '3 minutes' where id = ${went}`;
    const read = (await claude.call('read', { ref: `proposal:${went}` })).text;
    assert.ok(read.includes(`and it was sent. The sent email is microsoft:${w.place}:${await draftOf(went)}`), read);
    assert.equal(microsoft.asked.sends, sends, 'Homing never sent either itself');
    assert.deepEqual(microsoft.deliveredTo(ben).map((one) => one.subject), ['Went']);
    await close(w);
  });

  test('Microsoft refusing a send leaves the draft and says why', async () => {
    const w = await world();
    const { account, claude, ana } = w;
    const id = proposalIn((await claude.act('mail.send', { to: ['ben@beta.test'], subject: 'Too many', text: 'Hi' })).text)!;
    microsoft.refuseSending(account, 'ErrorSubmissionQuotaExceeded');
    const tried = (await sendOnPage(ana, id)).body.proposal;
    microsoft.refuseSending(account);
    assert.deepEqual([tried.state, tried.send.outcome, tried.send.problem], ['approved', 'refused', 'Microsoft doesn’t let the account send more mail for now']);
    assert.equal(microsoft.email(account, await draftOf(id))?.draft, true, 'the draft stays');
    assert.match((await claude.call('read', { ref: `proposal:${id}` })).text, /but it wasn't sent: Microsoft doesn’t let the account send more mail for now\. The draft is still in their Drafts\./);
    await close(w);
  });

  test('a send that won’t go leaves no draft behind: declined, withdrawn or expired, its draft goes to Deleted Items, once', async () => {
    const w = await world();
    const { account, claude, ana, place } = w;
    // A draft left for Ana to finish has no proposal, and nothing here touches it.
    assert.ok(!(await claude.act('mail.send', { to: ['ben@beta.test'], subject: 'For Ana to finish', text: 'Dear Ben', draft: true })).failed);
    const [{ item: hers }] = await admin<{ item: string }[]>`select item from connection_uses where place_id = ${place} and operation = 'mail.send'`;
    const ids = [];
    for (const subject of ['Declined', 'Declined on the card', 'Withdrawn', 'Expired']) ids.push(proposalIn((await claude.act('mail.send', { to: ['ben@beta.test'], subject, text: subject })).text)!);
    const [declined, onCard, withdrawn, expired] = ids;
    const sends = microsoft.asked.sends;

    assert.equal((await ana.browser.json(`/api/proposals/${declined}/decide`, { approve: false })).body.proposal.send.draft, 'discarded');
    const card = await claude.card('decide', { proposal: onCard, approve: false });
    assert.deepEqual([card.proposal?.state, card.proposal?.send.draft], ['rejected', 'discarded']);
    const withdrawal = await claude.act('proposal.withdraw', { proposal: `proposal:${withdrawn}` });
    assert.match(withdrawal.text, /Withdrawn by Claude on .*, so it ended and nothing changed\. Nothing was sent, and Homing moved its draft to Deleted Items, where the user can get it back\.$/);
    // Nothing goes over expiry on its own: the draft goes when the send is next looked at, as here, when Ana opens it to send it.
    await admin`update proposals set expires_at = now() - interval '1 minute' where id = ${expired}`;
    assert.equal((await sendOnPage(ana, expired)).status, 410);
    assert.equal(microsoft.asked.sends, sends);

    for (const [id, said] of [
      [declined, /The user decided not to send it, on .*\. Nothing was sent, and Homing moved its draft to Deleted Items, where the user can get it back\./],
      [onCard, /The user decided not to send it, on .*\. Nothing was sent, and Homing moved its draft to Deleted Items, where the user can get it back\./],
      [withdrawn, /Withdrawn by Claude on .*, so it ended and nothing changed\. Nothing was sent, and Homing moved its draft to Deleted Items, where the user can get it back\./],
      [expired, /so it expired and nothing changed\. Nothing was sent, and Homing moved its draft to Deleted Items, where the user can get it back\./],
    ] as const) {
      assert.match((await claude.call('read', { ref: `proposal:${id}` })).text, said);
      assert.deepEqual([microsoft.email(account, await draftOf(id))?.wellKnown, microsoft.email(account, await draftOf(id))?.draft], ['deleteditems', true]);
    }
    // Once: looking at them again moves nothing.
    const changes = microsoft.asked.changes;
    for (const id of ids) await page(ana, id);
    assert.equal(microsoft.asked.changes, changes);
    // Each is a use of the mailbox, for Claude, which wrote the draft, and Ana sees it under her mailbox.
    const uses = await admin<{ agent: string; item: string }[]>`select agent, item from connection_uses where place_id = ${place} and operation = 'discard' order by used_at`;
    assert.deepEqual(uses.map((use) => [use.agent, use.item]), await Promise.all(ids.map(async (id) => ['Claude', await draftOf(id)])));
    assert.deepEqual([microsoft.email(account, hers)?.wellKnown, microsoft.email(account, hers)?.draft], ['drafts', true]);
    await close(w);
  });

  test('a draft Ana changed, moved, sent or deleted in Outlook stays as it is, and her assistant is told what Homing found', async () => {
    const w = await world();
    const { account, claude, ana } = w;
    const propose = async (subject: string) => proposalIn((await claude.act('mail.send', { to: ['ben@beta.test'], subject, text: subject })).text)!;
    const [changed, moved, sent, deleted] = [await propose('Changed'), await propose('Moved'), await propose('Sent'), await propose('Deleted')];
    microsoft.editInOutlook(account, await draftOf(changed), { html: '<p>Lunch on Thursday instead?</p>' });
    microsoft.move(account, await draftOf(moved), 'Clients/Northwind');
    microsoft.sendFromOutlook(account, await draftOf(sent));
    microsoft.deleteInOutlook(account, await draftOf(deleted));
    const changes = microsoft.asked.changes;
    assert.match((await claude.act('proposal.withdraw', { proposal: `proposal:${changed}` })).text, /Nothing was sent\. Homing left its draft as it is, since it was changed in Outlook\.$/);
    assert.equal((await ana.browser.json(`/api/proposals/${moved}/decide`, { approve: false })).body.proposal.send.draft, 'gone');
    assert.equal((await claude.card('decide', { proposal: sent, approve: false })).proposal?.send.draft, 'sent');
    assert.match((await claude.act('proposal.withdraw', { proposal: `proposal:${deleted}` })).text, /Nothing was sent, and its draft was deleted or moved in Outlook\.$/);
    assert.equal(microsoft.asked.changes, changes, 'nothing was changed in the mailbox');

    for (const [id, folder, said, draft] of [
      [changed, 'Drafts', /so it ended and nothing changed\. Nothing was sent\. Homing left its draft as it is, since it was changed in Outlook\./, 'kept'],
      // Moved out of Drafts, it's said as a look at one that waits says it.
      [moved, 'Northwind', /The user decided not to send it, on .*\. Nothing was sent, and its draft was deleted or moved in Outlook\./, 'gone'],
      // Sent from Outlook, it's never said not to be, so Claude doesn't write it again.
      [sent, 'Sent Items', /The user decided not to send it, on .*\. It was sent from Outlook already, though not by Homing: don't write it again\./, 'sent'],
      [deleted, undefined, /so it ended and nothing changed\. Nothing was sent, and its draft was deleted or moved in Outlook\./, 'gone'],
    ] as const) {
      const read = (await claude.call('read', { ref: `proposal:${id}` })).text;
      assert.match(read, said);
      assert.doesNotMatch(read, /still in their Drafts|Deleted Items/);
      // The page and the card say the same, from what Homing found.
      assert.equal((await page(ana, id)).body.proposal.send.draft, draft);
      assert.equal(microsoft.email(account, await draftOf(id))?.folderName, folder);
    }
    assert.equal(microsoft.asked.changes, changes, 'and looking again changes nothing either');
    await close(w);
  });

  test('an email Ana sends from Outlook while Homing moves its draft goes back to Sent Items, and is never said not to be sent', async () => {
    const w = await world();
    const { account, claude, ana, acme } = w;
    const id = proposalIn((await claude.act('mail.send', { to: ['ben@beta.test'], subject: 'Lunch', text: 'Lunch on Friday?' })).text)!;
    const draft = await draftOf(id);
    // Each call to her mailbox takes 120 ms. She declines it on the page, and sends the same draft
    // from Outlook after Homing looked at it, while its move is on its way.
    microsoft.slow(account, 120);
    try {
      const moving = microsoft.arrival(/^POST \/v1\.0\/me\/messages\/[^/]+\/move$/);
      const declining = ana.browser.json(`/api/proposals/${id}/decide`, { approve: false });
      await moving;
      microsoft.sendFromOutlook(account, draft);
      assert.equal((await declining).body.proposal.send.draft, 'sent');
    } finally {
      microsoft.slow(account, 0);
    }
    assert.deepEqual([microsoft.email(account, draft)?.wellKnown, microsoft.email(account, draft)?.draft], ['sentitems', false]);
    assert.match((await claude.call('read', { ref: `proposal:${id}` })).text, /It was sent from Outlook already, though not by Homing: don't write it again\./);
    // Homing moved nothing in the end, so Done for you lately doesn't say it did.
    const listed = await partsIn(ana, acme);
    assert.ok(!listed.find((one) => one.kind === 'mailbox')!.done.some((done) => done.operation === 'discard'));
    await close(w);
  });

  test('two looks at once move a draft once: one acts, and the others find what it did', async () => {
    const w = await world();
    const { account, claude, ana, place } = w;
    const id = proposalIn((await claude.act('mail.send', { to: ['ben@beta.test'], subject: 'Lunch', text: 'Lunch on Friday?' })).text)!;
    await admin`update proposals set expires_at = now() - interval '1 minute' where id = ${id}`;
    const changes = microsoft.asked.changes;
    // Ana opens it on the page twice and on the card, at once, with her mailbox taking 120 ms a call.
    microsoft.slow(account, 120);
    try {
      const [onPage, onCard, again] = await Promise.all([page(ana, id), claude.card('approval', { proposal: id }), page(ana, id)]);
      assert.deepEqual([onPage.body.proposal.send.draft, onCard.proposal?.send.draft, again.body.proposal.send.draft], ['discarded', 'discarded', 'discarded']);
    } finally {
      microsoft.slow(account, 0);
    }
    assert.equal(microsoft.asked.changes, changes + 1, 'one move');
    assert.equal((await admin`select 1 from connection_uses where place_id = ${place} and operation = 'discard'`).length, 1);
    assert.equal(microsoft.email(account, await draftOf(id))?.wellKnown, 'deleteditems');
    await close(w);
  });

  test('an assistant reading a send that ended moves nothing: an expired one keeps its draft until Ana opens it', async () => {
    const w = await world();
    const { account, claude } = w;
    const id = proposalIn((await claude.act('mail.send', { to: ['ben@beta.test'], subject: 'Lunch', text: 'Lunch on Friday?' })).text)!;
    await admin`update proposals set expires_at = now() - interval '1 minute' where id = ${id}`;
    const changes = microsoft.asked.changes;
    assert.match((await claude.call('read', { ref: `proposal:${id}` })).text, /so it expired and nothing changed\. Nothing was sent, and the draft is still in their Drafts\./);
    assert.equal(microsoft.asked.changes, changes, 'reading changed nothing in the mailbox');
    assert.equal(microsoft.email(account, await draftOf(id))?.wellKnown, 'drafts');
    // Ana opening its card is her looking, which moves it.
    assert.equal((await claude.card('approval', { proposal: id })).proposal?.send.draft, 'discarded');
    assert.equal(microsoft.email(account, await draftOf(id))?.wellKnown, 'deleteditems');
    await close(w);
  });

  test('a draft Homing can’t move now never holds up the withdrawal, which says so in one line, and goes when Ana next opens it', async () => {
    const w = await world();
    const { account, claude, ana } = w;
    const id = proposalIn((await claude.act('mail.send', { to: ['ben@beta.test'], subject: 'Lunch', text: 'Lunch on Friday?' })).text)!;
    microsoft.outage(account);
    const withdrawal = await claude.act('proposal.withdraw', { proposal: `proposal:${id}` });
    microsoft.outage(account, 0);
    assert.ok(!withdrawal.failed, withdrawal.text);
    assert.match(withdrawal.text, new RegExp(`Nothing was sent, and the draft is still in their Drafts\\. Homing couldn't move its draft to Deleted Items now: Microsoft didn't answer for the user's mailbox ${account.address.replace(/\./g, '\\.')}\\. Try again later\\.$`));
    assert.match((await claude.call('read', { ref: `proposal:${id}` })).text, /Nothing was sent, and the draft is still in their Drafts\./);
    assert.equal(microsoft.email(account, await draftOf(id))?.wellKnown, 'drafts');
    assert.equal((await page(ana, id)).body.proposal.send.draft, 'discarded');
    assert.equal(microsoft.email(account, await draftOf(id))?.wellKnown, 'deleteditems');
    await close(w);
  });

  test('a Microsoft that hangs holds up a withdrawal a few seconds at most: it holds, the draft is in Drafts for now, and goes once Microsoft answers', async () => {
    const w = await world();
    const { account, claude } = w;
    const id = proposalIn((await claude.act('mail.send', { to: ['ben@beta.test'], subject: 'Lunch', text: 'Lunch on Friday?' })).text)!;
    microsoft.slow(account, 7000);
    const started = Date.now();
    const withdrawal = await claude.act('proposal.withdraw', { proposal: `proposal:${id}` });
    const took = Date.now() - started;
    microsoft.slow(account, 0);
    assert.ok(!withdrawal.failed, withdrawal.text);
    assert.ok(took < 6500, `the withdrawal took ${took} ms`);
    assert.match(withdrawal.text, /Withdrawn by Claude on .*, so it ended and nothing changed\. Nothing was sent, and the draft is still in their Drafts\. Homing couldn't move its draft to Deleted Items within 5 seconds, so it's still in their Drafts for now\.$/);
    // The move goes on, and is done and recorded once Microsoft answers.
    const recorded = async () => (await admin<{ draft: string | null }[]>`select draft from proposals where id = ${id}`)[0].draft;
    for (let waited = 0; (await recorded()) === null && waited < 8000; waited += 100) await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(await recorded(), 'discarded');
    assert.equal(microsoft.email(account, await draftOf(id))?.wellKnown, 'deleteditems');
    await close(w);
  });
});

describe('a send Ana takes over in Outlook', () => {
  /** What waits for Ana in the app, on Home and the list of what waits, by subject. */
  const waitingFor = async (who: Member) => ((await who.browser.json('/api/waiting')).body.waiting as { text: string }[]).map((one) => one.text);
  /** The decisions line of what waits for the user in a `context` answer. */
  const decisionsIn = (text: string) => text.split('\n').find((line) => line.startsWith('- Decisions:')) ?? '';

  test('one Ana changed and sent from Outlook ends as sent from Outlook at her next look, wherever she or her assistant looks, and is never written again', async () => {
    const w = await world();
    const { account, claude, ana, acme } = w;
    const ben = `ben.${++n}@beta.test`;
    const propose = async (subject: string) => proposalIn((await claude.act('mail.send', { to: [ben], subject, text: `${subject}, Friday?` })).text)!;
    const [onCard, onHome, inContext, onRead] = [await propose('Lunch'), await propose('Dinner'), await propose('Coffee'), await propose('Breakfast')];
    assert.deepEqual(await waitingFor(ana), ['Lunch', 'Dinner', 'Coffee', 'Breakfast']);
    const [sends, changes] = [microsoft.asked.sends, microsoft.asked.changes];
    const takeOver = async (id: string) => {
      microsoft.editInOutlook(account, await draftOf(id), { html: '<p>See you Friday!</p>' });
      microsoft.sendFromOutlook(account, await draftOf(id));
    };

    // Her card, Home and the list of what waits, her assistant's context, and its read: each is a look.
    await takeOver(onCard);
    const card = (await claude.card('approval', { proposal: onCard })).proposal!;
    assert.deepEqual([card.state, card.send.draft], ['taken over', 'sent']);
    await takeOver(onHome);
    assert.deepEqual(await waitingFor(ana), ['Coffee', 'Breakfast']);
    await takeOver(inContext);
    const context = (await claude.call('context', { request: 'Lunch with Ben', space: `space:${acme}` })).text;
    assert.equal(decisionsIn(context), `- Decisions: 1 waits for the user, who decides it, never you: Claude wants to send an email, "Breakfast" (proposal:${onRead}, in Acme).`);
    assert.doesNotMatch(context.slice(0, context.indexOf('## Ended lately')), /Coffee/);
    assert.match(context, new RegExp(`- Send an email from ${account.address.replace(/\./g, '\\.')} to <${ben.replace(/\./g, '\\.')}>, subject "Coffee" \\(proposal:${inContext}\\): Homing found on .* that it was sent from Outlook, not by Homing, so it ended\\. Don't write it again\\.`));
    await takeOver(onRead);
    const read = (await claude.call('read', { ref: `proposal:${onRead}` })).text;
    assert.match(read, /Homing found on .* that it was sent from Outlook, not by Homing, so it ended\. Don't write it again\./);
    assert.doesNotMatch(read, /Waiting for the user/);

    // Her page says so, and Send does nothing.
    const onPage = (await page(ana, onHome)).body.proposal;
    assert.deepEqual([onPage.state, onPage.send.draft, onPage.send.outcome], ['taken over', 'sent', null]);
    const tried = await ana.browser.json(`/api/proposals/${onHome}/decide`, { approve: true, shown: onPage.send.shown });
    assert.deepEqual([tried.status, tried.body.message], [409, 'It was sent from Outlook, not by Homing, so Homing won’t send it again.']);
    assert.deepEqual([microsoft.asked.sends, microsoft.asked.changes], [sends, changes], 'Homing sent and moved nothing');
    assert.deepEqual(microsoft.deliveredTo(ben).map((one) => one.html), Array(4).fill('<p>See you Friday!</p>'));
    await close(w);
  });

  test('one changed and left in Drafts ends as taken over, one deleted or moved as deleted or moved, and one as Homing wrote it stays', async () => {
    const w = await world();
    const { account, claude, ana } = w;
    const propose = async (subject: string) => proposalIn((await claude.act('mail.send', { to: ['ben@beta.test'], subject, text: subject })).text)!;
    const [changed, deleted, moved, binned, unchanged, saved] = [await propose('Changed'), await propose('Deleted'), await propose('Moved'), await propose('Binned'), await propose('Unchanged'), await propose('Saved')];
    microsoft.editInOutlook(account, await draftOf(changed), { html: '<p>Lunch on Thursday instead?</p>' });
    microsoft.deleteInOutlook(account, await draftOf(deleted));
    microsoft.move(account, await draftOf(moved), 'Clients/Northwind');
    microsoft.move(account, await draftOf(binned), 'deleteditems');
    // Outlook saved this one again as it was, which isn't a change.
    microsoft.touchInOutlook(account, await draftOf(saved));
    const changes = microsoft.asked.changes;
    // Six wait, and a look takes the newest five, so the oldest is looked at when Ana opens it.
    // The deleted one Graph doesn't have, as while one is being sent, so it ends only once that's lasted.
    assert.deepEqual(await waitingFor(ana), ['Changed', 'Deleted', 'Unchanged', 'Saved']);
    assert.equal((await page(ana, changed)).body.proposal.state, 'taken over');
    assert.deepEqual(await waitingFor(ana), ['Deleted', 'Unchanged', 'Saved']);
    assert.deepEqual([(await page(ana, deleted)).body.proposal.state, (await page(ana, deleted)).body.proposal.send.problem], ['open', draftMissing]);
    await missingLong(deleted);
    assert.deepEqual(await waitingFor(ana), ['Unchanged', 'Saved']);

    for (const [id, draft, said] of [
      [changed, 'kept', /it was taken over in Outlook: the user changed the draft there, so it's theirs now, and Homing won't send it\. Don't write it again unless they ask\./],
      [deleted, 'gone', /the draft was deleted or moved in Outlook, so it ended, and Homing sent nothing\. Don't write it again unless the user asks\./],
      [moved, 'gone', /the draft was deleted or moved in Outlook/],
      [binned, 'gone', /the draft was deleted or moved in Outlook/],
    ] as const) {
      assert.deepEqual([(await page(ana, id)).body.proposal.state, (await page(ana, id)).body.proposal.send.draft], ['taken over', draft]);
      assert.match((await claude.call('read', { ref: `proposal:${id}` })).text, said);
    }
    assert.equal(microsoft.email(account, await draftOf(changed))?.wellKnown, 'drafts');
    assert.equal(microsoft.email(account, await draftOf(moved))?.folderName, 'Northwind');
    assert.equal(microsoft.asked.changes, changes, 'Homing moved nothing');
    // The two as Homing wrote them still wait, and send.
    for (const id of [unchanged, saved]) assert.equal((await sendOnPage(ana, id)).body.proposal.send.outcome, 'sent');
    await close(w);
  });

  test('one being sent from Outlook, which Microsoft doesn’t have meanwhile, waits saying so, and ends as sent once it’s in Sent Items; one in the Outbox is on its way', async () => {
    const w = await world();
    const { account, claude, ana } = w;
    const ben = `ben.${++n}@beta.test`;
    const propose = async (subject: string) => proposalIn((await claude.act('mail.send', { to: [ben], subject, text: subject })).text)!;
    const [sending, queued] = [await propose('Sending'), await propose('Queued')];
    const arrives = microsoft.sendingFromOutlook(account, await draftOf(sending));
    microsoft.move(account, await draftOf(queued), 'outbox');
    assert.deepEqual(await waitingFor(ana), ['Sending']);
    assert.deepEqual([(await page(ana, queued)).body.proposal.state, (await page(ana, queued)).body.proposal.send.draft], ['taken over', 'sent']);

    // Not found just now: it still waits, for Ana only to decline, and her assistant is told why.
    const shown = (await page(ana, sending)).body.proposal;
    assert.deepEqual([shown.state, shown.send.problem], ['open', draftMissing]);
    assert.match((await claude.call('read', { ref: `proposal:${sending}` })).text, /It can't be sent: Homing couldn’t find its draft in Outlook just now\./);
    // Ten minutes on, its copy is in Sent Items, by the same immutable id: sent from Outlook, never said to be deleted.
    arrives();
    await missingLong(sending);
    assert.deepEqual(await waitingFor(ana), []);
    assert.deepEqual([(await page(ana, sending)).body.proposal.state, (await page(ana, sending)).body.proposal.send.draft], ['taken over', 'sent']);
    assert.deepEqual(microsoft.deliveredTo(ben).map((one) => one.subject), ['Sending']);
    await close(w);
  });

  test('a draft found again forgets it was missing, and sends', async () => {
    const w = await world();
    const { claude, ana } = w;
    const id = proposalIn((await claude.act('mail.send', { to: ['ben@beta.test'], subject: 'Back', text: 'Hello Ben' })).text)!;
    await missingLong(id);
    assert.equal((await page(ana, id)).body.proposal.send.problem, null);
    const [{ missing }] = await admin<{ missing: Date | null }[]>`select missing_since as missing from proposals where id = ${id}`;
    assert.equal(missing, null);
    assert.equal((await sendOnPage(ana, id)).body.proposal.send.outcome, 'sent');
    await close(w);
  });

  test('Drafts that Microsoft doesn’t find is no answer: nothing ends, and Send says Microsoft didn’t answer', async () => {
    const w = await world();
    const { account, claude, ana } = w;
    const id = proposalIn((await claude.act('mail.send', { to: ['ben@beta.test'], subject: 'Hello', text: 'Hello Ben' })).text)!;
    microsoft.misplaceFolder(account, 'drafts');
    try {
      assert.deepEqual(await waitingFor(ana), ['Hello']);
      const tried = await sendOnPage(ana, id);
      assert.deepEqual([tried.status, tried.body.message], [409, 'Microsoft didn’t answer, so nothing was sent. Try again in a moment.']);
      const [{ state, draft }] = await admin<{ state: string; draft: string | null }[]>`select state, draft from proposals where id = ${id}`;
      assert.deepEqual([state, draft], ['open', null]);
    } finally {
      microsoft.misplaceFolder(account, 'drafts', false);
    }
    assert.equal((await sendOnPage(ana, id)).body.proposal.send.outcome, 'sent');
    await close(w);
  });

  test('a look asks Outlook one thing for each email, at most three at once, and lists that ask meanwhile share it', async () => {
    const w = await world();
    const { account, claude, ana } = w;
    for (const subject of ['One', 'Two', 'Three', 'Four', 'Five']) await claude.act('mail.send', { to: ['ben@beta.test'], subject, text: subject });
    // Drafts and the Outbox are found once.
    await waitingFor(ana);
    microsoft.slow(account, 300);
    try {
      const graph = microsoft.asked.graph;
      await Promise.all([waitingFor(ana), waitingFor(ana), waitingFor(ana)]);
      assert.equal(microsoft.asked.graph - graph, 5);
      assert.equal(microsoft.atOnce.get(account.oid), 3);
    } finally {
      microsoft.slow(account, 0);
    }
    await close(w);
  });

  test('looks hold nothing of the database while Microsoft answers: Home twice and context at once stay within their bounds, Cara isn’t held up, and Send goes while they look', async () => {
    const w = await world();
    const { account, claude, ana, cara, acme } = w;
    const ben = `ben.${++n}@beta.test`;
    const ids: string[] = [];
    for (const subject of ['One', 'Two', 'Three', 'Four', 'Five']) ids.push(proposalIn((await claude.act('mail.send', { to: [ben], subject, text: subject })).text)!);
    const timed = async (work: () => Promise<unknown>) => {
      const started = Date.now();
      await work();
      return Date.now() - started;
    };
    microsoft.slow(account, 8000);
    let ms: number[];
    try {
      ms = await Promise.all([
        timed(() => waitingFor(ana)),
        timed(() => waitingFor(ana)),
        timed(() => claude.call('context', { request: 'Lunch with Ben', space: `space:${acme}` })),
        new Promise((resolve) => setTimeout(resolve, 500)).then(() => timed(() => cara.browser.json(`/api/spaces/${acme}/connections`))),
      ]);
      // Ana presses Send on the newest while its look still waits on Microsoft, which answers her own at once.
      microsoft.slow(account, 0);
      ms.push(await timed(async () => assert.equal((await sendOnPage(ana, ids[4])).body.proposal.send.outcome, 'sent')));
    } finally {
      microsoft.slow(account, 0);
    }
    const [home, again, context, caras, send] = ms;
    console.log(`Home ${home} ms and ${again} ms, context ${context} ms, Cara ${caras} ms, Send ${send} ms`);
    assert.ok(home < 3500 && again < 3500, `Home took ${home} and ${again} ms`);
    assert.ok(context < 4000, `context took ${context} ms`);
    assert.ok(caras < 1000, `Cara waited ${caras} ms`);
    assert.ok(send < 4500, `Send took ${send} ms`);
    // The look under way finds it sent, by Homing this time, and ends nothing.
    for (let waited = 0; microsoft.answering > 0 && waited < 15_000; waited += 100) await new Promise((resolve) => setTimeout(resolve, 100));
    await new Promise((resolve) => setTimeout(resolve, 200));
    const [{ state, outcome, draft }] = await admin<{ state: string; outcome: string; draft: string | null }[]>`select state, outcome, draft from proposals where id = ${ids[4]}`;
    assert.deepEqual([state, outcome, draft], ['approved', 'sent', null]);
    assert.deepEqual(microsoft.deliveredTo(ben).map((one) => one.subject), ['Five']);
    assert.deepEqual(await waitingFor(ana), ['One', 'Two', 'Three', 'Four']);
    await close(w);
  });

  test('only Homing, for Ana, ends a send she took over, and only while it waits', async () => {
    const w = await world();
    const { ana, claude } = w;
    const id = proposalIn((await claude.act('mail.send', { to: ['ben@beta.test'], subject: 'Hello', text: 'Hello Ben' })).text)!;
    const end = (principal: { person: string; agent?: string }, draft: string | null = 'sent') => as(principal, (s) => s.tx`update proposals set state = 'taken over', draft = ${draft} where id = ${id}`);
    await assert.rejects(end({ person: ana.id, agent: 'Claude' }), refused);
    await assert.rejects(end({ person: ana.id }, null), { code: '23514' });
    await assert.rejects(end({ person: ana.id }, 'discarded'), { code: '23514' });
    const expired = proposalIn((await claude.act('mail.send', { to: ['ben@beta.test'], subject: 'Hello again', text: 'Hello Ben' })).text)!;
    await admin`update proposals set expires_at = now() - interval '1 minute' where id = ${expired}`;
    await assert.rejects(as({ person: ana.id }, (s) => s.tx`update proposals set state = 'taken over', draft = 'kept' where id = ${expired}`), { code: '23514' });
    await end({ person: ana.id });
    await assert.rejects(end({ person: ana.id }, 'kept'), { code: '23514' });
    const [{ state, draft }] = await admin<{ state: string; draft: string }[]>`select state, draft from proposals where id = ${id}`;
    assert.deepEqual([state, draft], ['taken over', 'sent']);

    // Once it's approved, sending or sent, declined or withdrawn, it no longer waits: never taken over, and its draft never missing.
    const propose = async (subject: string) => proposalIn((await claude.act('mail.send', { to: ['ben@beta.test'], subject, text: subject })).text)!;
    const [sending, sent, declined, withdrawn] = [await propose('Sending'), await propose('Sent'), await propose('Declined'), await propose('Withdrawn')];
    await as({ person: ana.id, direct: true }, async (s) => {
      await s.tx`update proposals set state = 'approved', outcome = 'sending' where id = ${sending}`;
      await s.tx`update proposals set state = 'rejected' where id = ${declined}`;
      await s.tx`update proposals set state = 'withdrawn' where id = ${withdrawn}`;
    });
    assert.equal((await sendOnPage(ana, sent)).body.proposal.send.outcome, 'sent');
    for (const ended of [sending, sent, declined, withdrawn]) {
      await assert.rejects(as({ person: ana.id }, (s) => s.tx`update proposals set state = 'taken over', draft = 'sent' where id = ${ended}`), { code: '23514' }, ended);
      await assert.rejects(as({ person: ana.id }, (s) => s.tx`update proposals set missing_since = now() where id = ${ended}`), { code: '23514' }, ended);
    }
    const missing = await propose('Missing');
    await assert.rejects(as({ person: ana.id, agent: 'Claude' }, (s) => s.tx`update proposals set missing_since = now() where id = ${missing}`), refused);
    await as({ person: ana.id }, (s) => s.tx`update proposals set missing_since = '2000-01-01' where id = ${missing}`);
    const [{ recent }] = await admin<{ recent: boolean }[]>`select missing_since > now() - interval '1 minute' as recent from proposals where id = ${missing}`;
    assert.ok(recent, 'when it went missing is the database’s time, never one given');
    await close(w);
  });

  test('Cara learns nothing of Ana’s, and Microsoft is asked nothing for her', async () => {
    const w = await world();
    const { account, claude, cara, carasClaude, acme } = w;
    const id = proposalIn((await claude.act('mail.send', { to: ['ben@beta.test'], subject: 'Private matter', text: 'Hello Ben' })).text)!;
    microsoft.sendFromOutlook(account, await draftOf(id));
    const graph = microsoft.asked.graph;
    assert.deepEqual(await waitingFor(cara), []);
    const context = (await carasClaude.call('context', { request: 'Private matter', space: `space:${acme}` })).text;
    assert.doesNotMatch(context, /Private matter|proposal:/);
    assert.match((await carasClaude.call('read', { ref: `proposal:${id}` })).text, /no proposal|not found|can't|isn't/i);
    assert.equal((await cara.browser.json(`/api/proposals/${id}`)).status, 404);
    assert.equal(microsoft.asked.graph, graph, 'nothing was asked of Microsoft for Cara');
    const [{ state }] = await admin<{ state: string }[]>`select state from proposals where id = ${id}`;
    assert.equal(state, 'open', 'her looks ended nothing of Ana’s');
    await close(w);
  });

  test('a slow mailbox never holds context or the list of what waits beyond its bound, and the look ends it once Microsoft answers', async () => {
    const w = await world();
    const { account, claude, ana, acme } = w;
    const id = proposalIn((await claude.act('mail.send', { to: ['ben@beta.test'], subject: 'Slow', text: 'Hello Ben' })).text)!;
    microsoft.sendFromOutlook(account, await draftOf(id));
    microsoft.slow(account, 4000);
    try {
      let started = Date.now();
      assert.deepEqual(await waitingFor(ana), ['Slow'], 'not looked at in time, so it still shows');
      assert.ok(Date.now() - started < 4500, `the list took ${Date.now() - started} ms`);
      started = Date.now();
      await claude.call('context', { request: 'Slow', space: `space:${acme}` });
      assert.ok(Date.now() - started < 4000, `context took ${Date.now() - started} ms`);
      const state = async () => (await admin<{ state: string }[]>`select state from proposals where id = ${id}`)[0].state;
      for (let waited = 0; (await state()) === 'open' && waited < 15_000; waited += 100) await new Promise((resolve) => setTimeout(resolve, 100));
      assert.equal(await state(), 'taken over');
    } finally {
      microsoft.slow(account, 0);
    }
    await close(w);
  });
});

describe('one font for the mail Homing writes', () => {
  test('a new email, a reply and a forward are HTML in the one font, above what they quote', async () => {
    const w = await world();
    const { account, budget, ref, claude, ana } = w;
    const ben = `ben.${++n}@beta.test`;
    const ids = [
      proposalIn((await claude.act('mail.send', { to: [ben], subject: 'New', text: 'Hi Ben,\n\nLunch on Friday?\nAt noon.' })).text)!,
      proposalIn((await claude.act('mail.reply', { email: ref(budget), text: 'Friday works.' })).text)!,
      proposalIn((await claude.act('mail.forward', { email: ref(budget), to: [ben], text: 'For your review.' })).text)!,
    ];
    const [html, reply, forward] = await Promise.all(ids.map(async (id) => microsoft.email(account, await draftOf(id))!.html));
    assert.equal(html, `${inFont}${lines('Hi Ben,', '', 'Lunch on Friday?', 'At noon.', '', 'Ana')}</div>`);
    assert.ok(reply.startsWith(`${inFont}${lines('Friday works.', '', 'Ana')}</div><hr>`), reply);
    assert.ok(forward.startsWith(`${inFont}${lines('For your review.', '', 'Ana')}</div><hr>`), forward);
    // What it quotes keeps its own.
    assert.equal(reply.split(mailFont).length, 2);
    for (const id of ids) assert.equal((await sendOnPage(ana, id)).body.proposal.send.outcome, 'sent');
    await close(w);
  });

  test('a draft written as plain text or as paragraphs before still sends, and one Graph gives back as HTML is compared by its words', async () => {
    const w = await world();
    const { account, claude, ana } = w;
    const ben = `ben.${++n}@beta.test`;
    const propose = async (subject: string) => proposalIn((await claude.act('mail.send', { to: [ben], subject, text: 'Hi Ben,\n\nLunch on Friday?\n\nAna' })).text)!;
    // As Homing wrote a new email before: plain text, which Exchange keeps as one paragraph with line breaks.
    const before = await propose('Before');
    microsoft.editInOutlook(account, await draftOf(before), { html: '<p>Hi Ben,<br><br>Lunch on Friday?<br><br>Ana</p>' });
    assert.equal((await sendOnPage(ana, before)).body.proposal.send.outcome, 'sent');
    // As Homing wrote one since: a paragraph for each, the blank line between them their margin.
    const paragraphs = await propose('Paragraphs');
    microsoft.editInOutlook(account, await draftOf(paragraphs), { html: `${inFont}<p>Hi Ben,</p><p>Lunch on Friday?</p><p>Ana</p></div>` });
    assert.equal((await sendOnPage(ana, paragraphs)).body.proposal.send.outcome, 'sent');

    const [asWritten, changed] = [await propose('As written'), await propose('Changed')];
    microsoft.giveBodiesAsHtml();
    try {
      assert.equal((await sendOnPage(ana, asWritten)).body.proposal.send.outcome, 'sent');
      microsoft.editInOutlook(account, await draftOf(changed), { html: `${inFont}<p>Hi Ben,</p><p>Dinner on Friday?</p><p>Ana</p></div>` });
      assert.deepEqual([(await page(ana, changed)).body.proposal.state, (await page(ana, changed)).body.proposal.send.draft], ['taken over', 'kept']);
    } finally {
      microsoft.giveBodiesAsHtml(false);
    }
    assert.deepEqual(microsoft.deliveredTo(ben).map((one) => one.subject), ['Before', 'Paragraphs', 'As written']);
    await close(w);
  });
});

describe('a signature for each mailbox, kept in Homing', () => {
  /** A signature as the app has it. */
  type Shown = { text: string; html: string | null; images: { id: string; type: string; data: string }[] };
  /** Ana saves her mailbox's signature in the app: written as text, or a suggestion's HTML with its images. */
  const saveSignature = (who: Member, place: string, saved: string | { html: string; images: { id: string; data: string }[] }) =>
    who.browser.json(`/api/places/${place}/signature`, typeof saved === 'string' ? { text: saved } : saved) as Promise<{ status: number; body: { signature?: Shown | null; message?: string } }>;
  /** What the page of Ana's mailbox in Connections says its signature is, where it's used in a space. */
  const signatureShown = async (who: Member, space: string, place: string) => {
    const mine = (await placesOf(who, space)).find((one) => one.id === place);
    return mine && ((await connectionOf(who, mine.connection.id)).parts.find((part) => part.kind === 'mailbox')?.signature as Shown | null | undefined);
  };
  /** What opening the field, or asking again, suggests. */
  const suggestion = async (who: Member, place: string) =>
    (await who.browser.json(`/api/places/${place}/signature`)).body.suggestion as (Shown & { left: { large: number; many: number; missing: number } }) | null;
  /** Why opening the field suggests nothing. */
  const whyNone = async (who: Member, place: string) => (await who.browser.json(`/api/places/${place}/signature`)).body.none as string | undefined;

  /** An image as PNG, its bytes after PNG's own start saying which it is, and as large as asked. */
  const png = (label: string, size = 0) => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from(label), Buffer.alloc(size)]);
  const logo = png('Acme logo');

  /**
   * Ana's signature as Outlook writes it in what she sends: a sign-off, her logo beside her name,
   * title and link in a table, each email's logo under a content id of its own.
   */
  const anasSignature = (cid: string) =>
    '<p class="MsoNormal"><span style="font-family:Aptos;color:#1F3864;mso-ligatures:none">Med vennlig hilsen<o:p></o:p></span></p>'
    + `<table class="MsoNormalTable" style="border-collapse:collapse"><tr><td style="padding:0cm 5.4pt"><img width="64" height="64" src="cid:${cid}" onerror="alert(1)"></td>`
    + '<td><b><span style="color:#1F3864">Ana Berg</span></b><br>Project manager, Acme AS<br><a href="https://acme.test/" onclick="steal()">acme.test</a></td></tr></table>';

  let sentAt = 0;
  /**
   * An email Ana sent, in her Sent Items, a minute later than the one before: its own part, as
   * Exchange gives it, followed by what it quotes, with its images as inline attachments.
   */
  const sent = (
    account: Account,
    own: string,
    { quoted = '', images = [] as { cid: string; bytes: Buffer; name?: string }[], to = gunnar, unique = own as string | null, conversation = undefined as string | undefined, invitation = false } = {},
  ) =>
    microsoft.deliver(account, {
      from: { name: account.name, address: account.address },
      to: [to],
      subject: 'Re: Budget',
      folder: 'sentitems',
      at: new Date(Date.now() - 60 * 60_000 + ++sentAt * 1000),
      html: `<html><head><style>p.MsoNormal { margin: 0 }</style></head><body><div class="WordSection1">${own}${quoted}</div></body></html>`,
      unique: unique === null ? null : `<html><body><div class="WordSection1">${unique}</div></body></html>`,
      conversation,
      invitation,
      attachments: images.map(({ cid, bytes, name }) => ({ name: name ?? cid.split('@')[0], inline: true, contentId: cid, contentType: 'image/png', content: bytes })),
    });

  /** What Tor's message, quoted below a reply, ends with: his signature. */
  const tors = '<hr><p><b>From:</b> Tor Liby &lt;tor@blue.test&gt;<br><b>Sent:</b> Monday<br><b>Subject:</b> Budget</p><p>Can we meet Friday?</p>'
    + '<p>Tor Liby<br>Blue Energy AS<br>+47 900 00 000<br><img src="cid:image001.png@01DB9999"><br>Postboks 1, 1300 Sandvika</p>';

  test('the suggestion is the signature Ana’s own sent emails share, images and all, never the one of a message she quotes, and nothing is kept until she saves', async () => {
    const w = await world();
    const { account, ana, acme, place } = w;
    sent(account, `<p>Welcome aboard!</p>${anasSignature('image001.png@01DB0000')}`, { images: [{ cid: 'image001.png@01DB0000', bytes: logo }] });
    sent(account, `<p>Hi Gunnar,</p><p>Friday works.</p>${anasSignature('image001.png@01DB0001')}`, { images: [{ cid: 'image001.png@01DB0001', bytes: logo }] });
    sent(account, '<p>Ok!</p>');
    sent(account, '<p>On my way.</p><p>Sent from my iPhone</p>');
    sent(account, `<p>Thanks, that’s fine.</p>${anasSignature('image001.png@01DB0002')}`, { images: [{ cid: 'image001.png@01DB0002', bytes: logo }] });
    // One she never wants read is passed over, signature and all.
    assert.equal((await ana.browser.json(`/api/places/${place}/never-read`, { change: 'add', sender: 'secret.test' })).status, 200);
    sent(account, '<p>Ok.</p><p>Ana at Secret</p>', { to: { name: 'Sec', address: 'x@secret.test' } });
    sent(account, '<p>Agreed.</p><p>Ana at Secret</p>', { to: { name: 'Sec', address: 'y@secret.test' } });
    // Her latest quotes Tor's message, and Exchange gave all of it as her own part, as it may: his signature is at its end.
    const own = `<p>Friday is good.</p>${anasSignature('image001.png@01DB0003')}`;
    sent(account, own, { quoted: tors, unique: `${own}${tors}`, images: [{ cid: 'image001.png@01DB0003', bytes: logo }, { cid: 'image001.png@01DB9999', bytes: png('Blue Energy logo') }] });

    // Showing Connections reads nothing from her mailbox.
    const before = microsoft.requestsOf(account).length;
    assert.equal(await signatureShown(ana, acme, place), null);
    assert.equal(microsoft.requestsOf(account).length, before);
    const found = await suggestion(ana, place);
    assert.deepEqual(found && [found.text, found.images.map((image) => [image.type, Buffer.from(image.data, 'base64').equals(logo)])], [
      'Med vennlig hilsen\nAna Berg\nProject manager, Acme AS\nacme.test', [['image/png', true]],
    ]);
    assert.deepEqual(found!.left, { large: 0, many: 0, missing: 0 });
    // Her latest ends with it too, once what it quotes is left out, but it has Tor's logo besides: the image comes from the newest with fewer.
    assert.equal(found!.images[0].id, 'image001.png@01DB0002', 'from the newest of her emails with the fewest attachments that ends with it');
    // Only what's safe to show and send: her font, color and spacing, the link, the image by its content id; nothing that runs.
    // Within what it was written in, here Outlook's own section, its paragraphs without the margins Outlook's own style took away.
    assert.equal(found!.html,
      '<div><p style="margin: 0"><span style="font-family: Aptos; color: #1F3864">Med vennlig hilsen</span></p>'
      + '<table><tr><td style="padding: 0cm 5.4pt"><img width="64" height="64" src="cid:image001.png@01DB0002"></td><td><b><span style="color: #1F3864">Ana Berg</span></b><br>Project manager, Acme AS<br><a href="https://acme.test/">acme.test</a></td></tr></table></div>');
    // One list of Sent Items, her own parts and all, then the attachments of the two newest ending with it listed, and her logo fetched once.
    const asked = microsoft.requestsOf(account).slice(before).map((request) => request.replace(/\?.*/, '').replace(/messages\/[^/]+/, 'messages/…').replace(/attachments\/[^/]+/, 'attachments/…'));
    assert.deepEqual(asked.filter((request) => !request.includes('mailFolders/') || request.includes('sentitems')), [
      'GET /v1.0/me/mailFolders/sentitems/messages', 'GET /v1.0/me/messages/…/attachments', 'GET /v1.0/me/messages/…/attachments', 'GET /v1.0/me/messages/…/attachments/…',
    ]);
    assert.equal((await admin`select text from signatures where private_to = ${ana.id}`).length, 0, 'never kept by itself');
    await close(w);
  });

  test('fewer than two emails with the same ending suggest nothing, and a phone’s footer only when she always writes from it', async () => {
    const w = await world();
    const { account, ana, place } = w;
    sent(account, '<p>Fine.</p><p>Best,<br>Ana Berg<br>Acme AS</p>');
    sent(account, '<p>Ok.</p><p>Cheers,<br>Ana</p>');
    assert.equal(await suggestion(ana, place), null);
    sent(account, '<p>Sure.</p><p>Thanks!</p>');
    assert.equal(await suggestion(ana, place), null);
    // Half of them share hers.
    sent(account, '<p>Yes.</p><p>Best,<br>Ana Berg<br>Acme AS</p>');
    assert.equal((await suggestion(ana, place))?.text, 'Best,\nAna Berg\nAcme AS');
    // Mostly from her phone, it's the phone's.
    for (const text of ['Ok', 'Yes', 'Will do', 'See you']) sent(account, `<p>${text}</p><p>Sent from my iPhone</p>`);
    assert.equal((await suggestion(ana, place))?.text, 'Sent from my iPhone');
    await close(w);
  });

  /** Ana's signature as she writes it in Outlook, without images. */
  const hers = '<p class="MsoNormal">Med vennlig hilsen</p><p class="MsoNormal">Ana Berg<br>Project manager, Acme AS<br>+47 900 11 222</p>';
  const hersAsText = 'Med vennlig hilsen\nAna Berg\nProject manager, Acme AS\n+47 900 11 222';
  /** Tor's message, as Outlook quotes it below a reply: a line drawn above it, a header, and his signature at its end. */
  const torsQuoted = (n: number) => `<div id="appendonsend"></div><hr style="display:inline-block;width:98%" tabindex="-1"><div id="divRplyFwdMsg" dir="ltr"><b>From:</b> Tor Liby &lt;tor@blue.test&gt;<br><b>Sent:</b> Day ${n}<br><b>Subject:</b> Budget</div><div><p>Message ${n} from Tor</p>`
    + '<p>Tor Liby<br>Blue Energy AS<br>+47 900 00 000</p></div>';

  test('replies in one thread count once, so five that end with Tor’s signature, quoted in a way Homing can’t tell, don’t outweigh hers', async () => {
    const w = await world();
    const { account, ana, place } = w;
    for (let at = 0; at < 5; at++) sent(account, `<p>New ${at}</p>${hers}`);
    // As a mail app that marks its quote no way Homing knows, and Exchange gave the whole thread as her own part.
    const quote = '<div style="border-top:solid #E1E1E1 1.0pt"><p>Tor Liby, Monday:</p><p>Can we meet?</p><p>Tor Liby<br>Blue Energy AS<br>+47 900 00 000</p></div>';
    for (let at = 0; at < 5; at++) sent(account, `<p>Reply ${at}</p>${hers}`, { quoted: quote, unique: `<p>Reply ${at}</p>${hers}${quote}`, conversation: 'AAQkTorsBudget=' });
    assert.equal((await suggestion(ana, place))?.text, hersAsText);
    await close(w);
  });

  test('in a thread Tor started, where each of her replies quotes all before it, her own part ends with her signature', async () => {
    const w = await world();
    const { account, ana, place } = w;
    let thread = torsQuoted(0);
    // Each reply in a thread of its own, so each counts.
    for (let at = 1; at <= 4; at++) {
      const own = `<p>Reply ${at}</p>${hers}`;
      sent(account, own, { quoted: thread, unique: `${own}${thread}`, conversation: `AAQkThread${at}=` });
      thread = `${torsQuoted(at)}<div id="divRplyFwdMsg"><b>From:</b> Ana Berg<br><b>Sent:</b> Day ${at}</div><div>${own}</div>${thread}`;
    }
    for (let at = 0; at < 2; at++) sent(account, `<p>Other ${at}</p><p>Thanks</p><p>Ana</p>`);
    assert.equal((await suggestion(ana, place))?.text, hersAsText);
    await close(w);
  });

  test('two replies from her phone that quote Tor, in threads of their own, and one email of hers suggest nothing, not Tor’s signature', async () => {
    const w = await world();
    const { account, ana, place } = w;
    sent(account, `<p>Sure.</p>${hers}`);
    // As her iPhone quotes: Apple Mail's cited quote, and Exchange gave all of it as her own part.
    for (const [at, text] of ['ok', 'ja'].entries()) {
      const quote = `<div dir="ltr"><br><blockquote type="cite">On Day ${at}, Tor Liby wrote:</blockquote></div><blockquote type="cite"><p>Can we meet?</p><p>Tor Liby<br>Blue Energy AS<br>+47 900 00 000</p></blockquote>`;
      sent(account, `<div dir="ltr">${text}</div>`, { quoted: quote, unique: `<div dir="ltr">${text}</div>${quote}` });
    }
    // And Gmail's way, the same.
    const gmail = '<div class="gmail_quote"><div class="gmail_attr">On Day 3 Tor Liby wrote:</div><blockquote class="gmail_quote"><p>Tor Liby<br>Blue Energy AS<br>+47 900 00 000</p></blockquote></div>';
    sent(account, '<div dir="ltr">fint</div>', { unique: `<div dir="ltr">fint</div>${gmail}` });
    assert.equal(await suggestion(ana, place), null);
    assert.equal(await whyNone(ana, place), 'none shared');
    await close(w);
  });

  test('a meeting’s invitation she sent, such as a Teams meeting’s, isn’t an email to learn her signature from', async () => {
    const w = await world();
    const { account, ana, place } = w;
    for (let at = 0; at < 3; at++) sent(account, `<p>Sure ${at}.</p>${hers}`);
    const teams = '<div>________________________________________________________________________________</div><div>Microsoft Teams meeting</div><div>Join on your computer, mobile app or room device</div>'
      + '<div><a href="https://teams.microsoft.com/l/meetup-join/x">Click here to join the meeting</a></div><div>Meeting ID: 123 456 789</div><div>________________________________________________________________________________</div>';
    for (let at = 0; at < 5; at++) sent(account, `<p>Agenda ${at}</p>${teams}`, { invitation: true });
    assert.equal((await suggestion(ana, place))?.text, hersAsText);
    await close(w);
  });

  test('a signature with a long notice below it, longer than a signature keeps, isn’t suggested in pieces', async () => {
    const w = await world();
    const { account, ana, place } = w;
    const notice = (part: number) => `<p>Notice, part ${part}: ${'This e-mail is confidential and may be privileged. '.repeat(8)}</p>`;
    for (let at = 0; at < 3; at++) sent(account, `<p>Mail ${at}</p>${hers}${notice(1)}${notice(2)}${notice(3)}`);
    assert.equal(await suggestion(ana, place), null);
    assert.equal(await whyNone(ana, place), 'too long');
    await close(w);
  });

  test('when Graph lists her sent emails without their own parts, each is read on its own', async () => {
    const w = await world();
    const { account, ana, place } = w;
    for (let at = 0; at < 3; at++) sent(account, `<p>Mail ${at}</p>${hers}`);
    microsoft.leaveOutUniqueInLists();
    try {
      const reads = microsoft.asked.reads;
      assert.equal((await suggestion(ana, place))?.text, hersAsText);
      assert.equal(microsoft.asked.reads - reads, 3);
    } finally {
      microsoft.leaveOutUniqueInLists(false);
    }
    await close(w);
  });

  test('why nothing is suggested: Homing couldn’t read the mailbox just now, or the account needs signing in again', async () => {
    const w = await world();
    const { account, ana, place } = w;
    for (let at = 0; at < 2; at++) sent(account, `<p>Mail ${at}</p>${hers}`);
    microsoft.outage(account);
    try {
      assert.equal(await whyNone(ana, place), 'unreachable');
    } finally {
      microsoft.outage(account, 0);
    }
    microsoft.refuse(account);
    microsoft.expireAccess();
    try {
      assert.equal(await whyNone(ana, place), 'sign in');
      assert.equal(await whyNone(ana, place), 'sign in', 'once it needs attention, Microsoft isn’t asked');
    } finally {
      microsoft.allow(account);
    }
    await close(w);
  });

  test('Outlook’s own signature images come along, though Graph says they aren’t in the text, and other files are never fetched', async () => {
    const w = await world();
    const { account, ana, place } = w;
    for (let at = 1; at <= 2; at++) {
      const id = `Outlook-zx${at}abcd.png@acme`;
      // Graph says an image named Outlook-… isn't in the text; a PDF goes along too.
      const email = sent(account, `<p>Mail ${at}</p><p>Ana Berg</p><p><img src="cid:${id}"></p>`, { images: [{ cid: id, bytes: logo, name: `Outlook-zx${at}abcd.png` }] });
      microsoft.editInOutlook(account, email, { attachments: [{ name: 'Report.pdf', contentType: 'application/pdf', size: 4096 }, ...microsoft.email(account, email)!.attachments!] });
    }
    const fetched = microsoft.asked.fetched;
    const found = await suggestion(ana, place);
    assert.deepEqual(found && [found.text, found.images.map((image) => [image.id, Buffer.from(image.data, 'base64').equals(logo)]), found.left], [
      'Ana Berg', [['Outlook-zx2abcd.png@acme', true]], { large: 0, many: 0, missing: 0 },
    ]);
    assert.equal(microsoft.asked.fetched - fetched, 1, 'the PDF isn’t fetched');
    await close(w);
  });

  test('its images come from the email ending with it that has the fewest attachments, and with many, Homing fetches ten at most and suggests it without the rest', async () => {
    const w = await world();
    const { account, ana, place } = w;
    const signature = (at: number) => `<p>Ana Berg</p><p><img src="cid:logo${at}@acme"></p>`;
    const pasted = (at: number) => Array.from({ length: 30 }, (_, shot) => ({ cid: `shot${shot}.${at}@acme`, bytes: png(`Screenshot ${shot}`) }));
    sent(account, `<p>Older</p>${signature(0)}`, { images: [{ cid: 'logo0@acme', bytes: logo }] });
    for (const at of [1, 2]) sent(account, `<p>Screenshots ${at}</p>${signature(at)}`, { images: [...pasted(at), { cid: `logo${at}@acme`, bytes: logo }] });
    let fetched = microsoft.asked.fetched;
    const found = await suggestion(ana, place);
    assert.deepEqual(found && [found.images.map((image) => image.id), found.left], [['logo0@acme'], { large: 0, many: 0, missing: 0 }]);
    assert.equal(microsoft.asked.fetched - fetched, 1);

    // Each email ending with it has the screenshots: ten are fetched, and the logo, after them, is left out.
    const other = await world();
    for (const at of [1, 2]) sent(other.account, `<p>Screenshots ${at}</p>${signature(at)}`, { images: [...pasted(at), { cid: `logo${at}@acme`, bytes: logo }] });
    fetched = microsoft.asked.fetched;
    const without = await suggestion(other.ana, other.place);
    assert.deepEqual(without && [without.text, without.images, without.left], ['Ana Berg', [], { large: 0, many: 0, missing: 1 }]);
    assert.equal(microsoft.asked.fetched - fetched, 10);
    await Promise.all([close(w), close(other)]);
  });

  test('once Homing asked Graph all it may, it suggests the signature with the images it has', async () => {
    const w = await world();
    const { account, ana, place } = w;
    // Ten emails ending with it, each with a hundred attachments, which take four pages each to list.
    for (let at = 0; at < 10; at++) {
      const email = sent(account, `<p>Mail ${at}</p><p>Ana Berg</p><p><img src="cid:logo${at}@acme"></p>`, { images: [{ cid: `logo${at}@acme`, bytes: logo }] });
      microsoft.editInOutlook(account, email, { attachments: [...Array.from({ length: 99 }, (_, file) => ({ name: `File ${file}.txt`, contentType: 'text/plain' })), ...microsoft.email(account, email)!.attachments!] });
    }
    const found = await suggestion(ana, place);
    assert.deepEqual(found && [found.text, found.images, found.left], ['Ana Berg', [], { large: 0, many: 0, missing: 1 }]);
    await close(w);
  });

  test('an image the signature shows from the web goes with it, and one over http is left out and said', async () => {
    const w = await world();
    const { account, ana, place } = w;
    for (let at = 0; at < 2; at++) sent(account, `<p>Mail ${at}</p><p>Ana Berg</p><p><img src="https://cdn.acme.test/logo.png" alt="Acme"><img src="http://cdn.acme.test/banner.png"></p>`);
    const found = (await suggestion(ana, place))!;
    assert.deepEqual([found.html, found.images, found.left], ['<div><p style="margin: 0">Ana Berg</p><p style="margin: 0"><img src="https://cdn.acme.test/logo.png" alt="Acme"></p></div>', [], { large: 0, many: 0, missing: 1 }]);
    const saved = await saveSignature(ana, place, { html: found.html!, images: [] });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    const ben = `ben.${++n}@beta.test`;
    const fresh = proposalIn((await w.claude.act('mail.send', { to: [ben], subject: 'Lunch', text: 'Lunch?' })).text)!;
    assert.ok(microsoft.email(account, await draftOf(fresh))!.html.includes('<img src="https://cdn.acme.test/logo.png" alt="Acme">'));
    await close(w);
  });

  test('an image larger than a signature keeps is left out, and said', async () => {
    const w = await world();
    const { account, ana, place } = w;
    const banner = png('Banner', 300 * 1024);
    for (const at of [1, 2]) {
      const signature = `<p>Ana Berg</p><p><img src="cid:logo${at}@acme"> <img src="cid:banner${at}@acme"></p>`;
      sent(account, `<p>Reply ${at}</p>${signature}`, { images: [{ cid: `logo${at}@acme`, bytes: logo }, { cid: `banner${at}@acme`, bytes: banner }] });
    }
    const fetched = microsoft.asked.fetched;
    const found = await suggestion(ana, place);
    assert.deepEqual(found && [found.text, found.left, found.images.map((image) => image.id)], ['Ana Berg', { large: 1, many: 0, missing: 0 }, ['logo2@acme']]);
    assert.equal(found!.html, '<div><p style="margin: 0">Ana Berg</p><p style="margin: 0"><img src="cid:logo2@acme"> </p></div>');
    assert.equal(microsoft.asked.fetched - fetched, 1, 'the banner is never fetched');
    // Saving it with the banner after all is refused.
    const tried = await saveSignature(ana, place, { html: `${found!.html}<img src="cid:banner">`, images: [...found!.images, { id: 'banner', data: banner.toString('base64') }] });
    assert.deepEqual([tried.status, tried.body.message], [400, 'Each image in a signature is a PNG, JPEG or GIF of at most 200 KB.']);
    await close(w);
  });

  test('a saved signature with images goes, images and all, in a new email, a reply and a forward, and sends unless it changed', async () => {
    const w = await world();
    const { account, budget, ref, claude, ana, acme, place } = w;
    const ben = `ben.${++n}@beta.test`;
    for (const at of [1, 2]) sent(account, `<p>Reply ${at}</p>${anasSignature(`image001.png@01DB000${at}`)}`, { images: [{ cid: `image001.png@01DB000${at}`, bytes: logo }] });
    const found = (await suggestion(ana, place))!;
    const saved = await saveSignature(ana, place, { html: found.html!, images: found.images });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    // Kept under a content id of Homing's own, which no email it quotes has.
    const [{ id, data, type }] = saved.body.signature!.images;
    assert.match(id, /^signature1\.[0-9a-f]{12}@homing$/);
    assert.deepEqual([Buffer.from(data, 'base64').equals(logo), type], [true, 'image/png']);
    assert.equal(saved.body.signature!.html, found.html!.replace('cid:image001.png@01DB0002', `cid:${id}`));
    assert.deepEqual(await signatureShown(ana, acme, place), saved.body.signature);

    const fresh = proposalIn((await claude.act('mail.send', { to: [ben], subject: 'Lunch', text: 'Lunch on Friday?' })).text)!;
    const reply = proposalIn((await claude.act('mail.reply', { email: ref(budget), text: 'Friday works.' })).text)!;
    const forward = proposalIn((await claude.act('mail.forward', { email: ref(budget), to: [ben] })).text)!;
    for (const [proposal, starts] of [[fresh, lines('Lunch on Friday?', '')], [reply, lines('Friday works.', '')], [forward, '']] as const) {
      const draft = microsoft.email(account, await draftOf(proposal))!;
      assert.ok(draft.html.startsWith(`${inFont}${starts}${saved.body.signature!.html}</div>`), draft.html);
      const image = draft.attachments!.find((one) => one.contentId === id)!;
      assert.deepEqual([image.inline, image.contentType, Buffer.from(image.content!).equals(logo)], [true, 'image/png', true]);
    }
    // A new email has it in the request that makes it; a reply or forward right after.
    assert.equal(microsoft.requestsOf(account).filter((request) => /^POST \/v1\.0\/me\/messages\/[^/]+\/attachments$/.test(request)).length, 2);
    // The card shows it as it goes: the text, the signature's text below it, and its image.
    const card = (await claude.card('approval', { proposal: fresh })).proposal!.send;
    assert.deepEqual([card.text, card.attachments], ['Lunch on Friday?\n\nMed vennlig hilsen\nAna Berg\nProject manager, Acme AS\nacme.test', [{ name: null, inline: true }]]);
    assert.deepEqual((await claude.card('approval', { proposal: forward })).proposal!.send.attachments.filter((one: { inline: boolean }) => one.inline).length, 2);

    // Unchanged, each sends, image and all; with the image taken out in Outlook, it doesn't.
    for (const proposal of [fresh, reply]) assert.equal((await sendOnPage(ana, proposal)).body.proposal.send.outcome, 'sent');
    assert.ok(microsoft.deliveredTo(ben)[0].html.includes(`src="cid:${id}"`));
    microsoft.editInOutlook(account, await draftOf(forward), { attachments: microsoft.email(account, await draftOf(forward))!.attachments!.filter((one) => one.contentId !== id) });
    const tried = await sendOnPage(ana, forward);
    assert.deepEqual([tried.status, tried.body.message], [409, 'It was changed in Outlook, so the draft is yours now, and Homing won’t send it.']);
    assert.equal(microsoft.deliveredTo(ben).length, 1);
    await close(w);
  });

  test('when adding the signature’s images to a reply fails, its draft is deleted, and the assistant is told the email wasn’t written', async () => {
    const w = await world();
    const { account, budget, ref, claude, ana, place } = w;
    await saveSignature(ana, place, { html: '<p>Ana Berg</p><img src="cid:logo">', images: [{ id: 'logo', data: logo.toString('base64') }] });
    microsoft.refuseAttaching(account, 'ErrorAttachmentSizeLimitExceeded');
    try {
      const before = microsoft.requestsOf(account).length;
      const answer = await claude.act('mail.reply', { email: ref(budget), text: 'Friday works.' });
      assert.ok(answer.failed);
      assert.match(answer.text, /refused what Homing asked of the user's mailbox .*\. The email wasn't written\.$/);
      assert.equal(proposalIn(answer.text), undefined);
      const deleted = microsoft.requestsOf(account).slice(before).filter((request) => request.startsWith('DELETE '));
      assert.equal(deleted.length, 1);
      const draft = decodeURIComponent(deleted[0].replace('DELETE /v1.0/me/messages/', ''));
      assert.equal(microsoft.email(account, draft)?.wellKnown, 'deleteditems', 'no half-written draft waits in her Drafts');
    } finally {
      microsoft.refuseAttaching(account);
    }
    await close(w);
  });

  test('a signature edited as text is plain text, without images, and goes once below a new email, a reply and a forward', async () => {
    const w = await world();
    const { account, budget, ref, claude, ana, place, acme } = w;
    const ben = `ben.${++n}@beta.test`;
    await saveSignature(ana, place, { html: `<p>Ana Berg</p><img src="cid:logo">`, images: [{ id: 'logo', data: logo.toString('base64') }] });
    assert.equal((await admin`select 1 from signature_images where private_to = ${ana.id}`).length, 1);
    assert.deepEqual((await saveSignature(ana, place, 'Ana Berg  \r\nProject manager, Acme AS\n\n')).body, { signature: { text: 'Ana Berg\nProject manager, Acme AS', html: null, images: [] } });
    assert.equal((await admin`select 1 from signature_images where private_to = ${ana.id}`).length, 0, 'its images go with it');
    assert.equal((await signatureShown(ana, acme, place))?.text, 'Ana Berg\nProject manager, Acme AS');
    const signature = lines('Ana Berg', 'Project manager, Acme AS');

    const fresh = proposalIn((await claude.act('mail.send', { to: [ben], subject: 'Lunch', text: 'Hi Ben,\n\nLunch on Friday?' })).text)!;
    assert.equal(microsoft.email(account, await draftOf(fresh))!.html, `${inFont}${lines('Hi Ben,', '', 'Lunch on Friday?', '')}${signature}</div>`);
    assert.equal((await claude.card('approval', { proposal: fresh })).proposal!.send.text, 'Hi Ben,\n\nLunch on Friday?\n\nAna Berg\nProject manager, Acme AS');
    const reply = proposalIn((await claude.act('mail.reply', { email: ref(budget), text: 'Friday works.' })).text)!;
    assert.ok(microsoft.email(account, await draftOf(reply))!.html.startsWith(`${inFont}${lines('Friday works.', '')}${signature}</div><hr>`));
    const forward = proposalIn((await claude.act('mail.forward', { email: ref(budget), to: [ben] })).text)!;
    assert.ok(microsoft.email(account, await draftOf(forward))!.html.startsWith(`${inFont}${signature}</div><hr>`));
    // Text that already ends with it doesn't get it twice.
    const signed = proposalIn((await claude.act('mail.send', { to: [ben], subject: 'Signed', text: 'Thanks!\n\nAna Berg\nProject manager, Acme AS\n' })).text)!;
    assert.equal(microsoft.email(account, await draftOf(signed))!.html, `${inFont}${lines('Thanks!', '', 'Ana Berg', 'Project manager, Acme AS')}</div>`);
    for (const id of [fresh, reply, forward, signed]) assert.equal((await sendOnPage(ana, id)).body.proposal.send.outcome, 'sent');
    assert.equal(microsoft.deliveredTo(ben).filter((one) => one.html.split('Project manager, Acme AS').length === 2).length, 3);

    // Saved empty, there's none, so her name goes below the text instead.
    assert.deepEqual((await saveSignature(ana, place, '  \n')).body, { signature: null });
    const plain = proposalIn((await claude.act('mail.send', { to: [ben], subject: 'Plain', text: 'Hi' })).text)!;
    assert.equal(microsoft.email(account, await draftOf(plain))!.html, `${inFont}${lines('Hi', '', 'Ana')}</div>`);
    await close(w);
  });

  test('another mailbox’s signature never appears', async () => {
    const w = await world();
    const { ana, acme, claude, place } = w;
    const other = personal('Ana');
    await signIn(ana, acme, other);
    const [{ id: connection }] = await admin<{ id: string }[]>`select id from connections where person_id = ${ana.id} and account = ${other.oid} and revoked_at is null`;
    await signIn(ana, acme, other, { again: connection, act: true });
    const [{ id: otherPlace }] = await admin<{ id: string }[]>`select id from places where connection_id = ${connection} and kind = 'mailbox' and removed_at is null`;
    await saveSignature(ana, place, 'Ana Berg, Acme');
    await saveSignature(ana, otherPlace, 'Ana, at home');
    const ben = `ben.${++n}@beta.test`;
    const work = proposalIn((await claude.act('mail.send', { mailbox: w.account.address, to: [ben], subject: 'Work', text: 'Hi' })).text)!;
    const home = proposalIn((await claude.act('mail.send', { mailbox: other.address, to: [ben], subject: 'Home', text: 'Hi' })).text)!;
    assert.equal((await page(ana, work)).body.proposal.send.text, 'Hi\n\nAna Berg, Acme');
    assert.equal((await page(ana, home)).body.proposal.send.text, 'Hi\n\nAna, at home');
    await close(w);
  });

  test('a signature the text already ends with, near enough, isn’t added again, and the assistant is told Homing adds her signature, or her name with none saved', async () => {
    const w = await world();
    const { account, claude, ana, place } = w;
    const ben = `ben.${++n}@beta.test`;
    await saveSignature(ana, place, 'Ana Berg\nAcme');
    const text = async (written: string) => microsoft.email(account, await draftOf(proposalIn((await claude.act('mail.send', { to: [ben], subject: 'Hi', text: written })).text)!))!.html;
    assert.equal(await text('Thanks!\n\nBest,\nAna Berg\nAcme AS'), `${inFont}${lines('Thanks!', '', 'Best,', 'Ana Berg', 'Acme AS')}</div>`);
    assert.equal(await text('Thanks!\n\nBest,\nana berg'), `${inFont}${lines('Thanks!', '', 'Best,', 'ana berg')}</div>`);
    // Her name in the text isn't her signature, nor is her first name below a sign-off, which gives way to it, so her name is there once.
    assert.equal(await text('Ana Berg will be there.\n\nThanks!'), `${inFont}${lines('Ana Berg will be there.', '', 'Thanks!', '', 'Ana Berg', 'Acme')}</div>`);
    assert.equal(await text('Thanks!\n\nAna'), `${inFont}${lines('Thanks!', '', 'Ana Berg', 'Acme')}</div>`);
    const { tools } = await claude.client.listTools();
    const schema = JSON.stringify(tools.find((tool) => tool.name === 'act')!.inputSchema);
    assert.equal(schema.split("Homing adds the user's signature, or their name if they set none, so end with the sign-off alone").length - 1, 3);
    assert.doesNotMatch(schema, /Homing adds the user's signature"/);
    // It doesn't say the text goes exactly as written, since a last line that only starts her name gives way to what Homing adds.
    assert.doesNotMatch(schema, /exactly as written: HTML/);
    await close(w);
  });

  test('every blank line stays a blank line in Outlook, one goes between the text and her signature, and the card shows the email line for line', async () => {
    const w = await world();
    const { account, claude, ana, place } = w;
    const ben = `ben.${++n}@beta.test`;
    await saveSignature(ana, place, 'Ana Berg\nProject manager, Acme AS');
    const written = 'Hei Ben,\n\nServeren er en hel virtuell maskin, som vi når over HTTPS.\n\n\nJeg kommer tilbake med dato for når den er klar.\n\nMvh\nAna';
    const id = proposalIn((await claude.act('mail.send', { to: [ben], subject: 'Serveren', text: written })).text)!;
    const html = microsoft.email(account, await draftOf(id))!.html;
    const shown = ['Hei Ben,', '', 'Serveren er en hel virtuell maskin, som vi når over HTTPS.', '', '', 'Jeg kommer tilbake med dato for når den er klar.', '', 'Mvh', '', 'Ana Berg', 'Project manager, Acme AS'];
    assert.equal(html, `${inFont}${lines(...shown)}</div>`);
    // Each line of the card is a paragraph of the email, and each empty one a paragraph with a no-break space.
    const card = (await claude.card('approval', { proposal: id })).proposal!.send.text as string;
    assert.equal(card, shown.join('\n'));
    const paragraphs = [...html.matchAll(/<p style="margin: 0">(.*?)<\/p>/g)].map(([, line]) => (line === '&nbsp;' ? '' : line));
    assert.deepEqual(paragraphs, card.split('\n'));
    assert.equal((await sendOnPage(ana, id)).body.proposal.send.outcome, 'sent');
    await close(w);
  });

  test('bold words, a list and a table reach Ben laid out, the card shows them the same, and her signature is never read as marks', async () => {
    const w = await world();
    const { account, claude, ana, place } = w;
    const ben = `ben.${++n}@beta.test`;
    await saveSignature(ana, place, 'Ana Berg\n- Acme AS | *Oslo*');
    const written = 'Hi Ben,\n\n**Prices** for December:\n\n- Diesel is *up*\n- Gasoline is flat\n\n| Product | kr/l |\n|---|--:|\n| HVO | 15,35 |\n\nBest regards';
    const id = proposalIn((await claude.act('mail.send', { to: [ben], subject: 'Prices', text: written })).text)!;
    const cell = (tag: string, inside: string, align: string) =>
      `<${tag} class="homing-text"${align ? ` align="${align}"` : ''} valign="top" style="border: 1px solid #c8c8c8; padding: 4px 8px;${align ? ` text-align: ${align};` : ''} ${mailFont}">${inside}</${tag}>`;
    const laidOut =
      lines('Hi Ben,', '', '<b>Prices</b> for December:', '') +
      '<ul style="margin-top: 0; margin-bottom: 0"><li>Diesel is <i>up</i></li><li>Gasoline is flat</li></ul>' +
      lines('') +
      `<table cellspacing="0" cellpadding="0" style="border-collapse: collapse"><tr>${cell('th', 'Product', 'left')}${cell('th', 'kr/l', 'right')}</tr><tr>${cell('td', 'HVO', '')}${cell('td', '15,35', 'right')}</tr></table>` +
      lines('', 'Best regards', '', 'Ana Berg', '- Acme AS | *Oslo*');
    assert.equal(microsoft.email(account, await draftOf(id))!.html, `${inFont}${laidOut}</div>`);
    // The card and the page get the same parts, so Ana sees a list and a table where Ben will, and her text as Claude wrote it beside them.
    const line = (...texts: (string | { text: string; bold?: true; italic?: true })[]) => ({ line: texts.map((one) => (typeof one === 'string' ? { text: one } : one)) });
    const blocks = [
      line('Hi Ben,'),
      line(),
      line({ text: 'Prices', bold: true }, ' for December:'),
      line(),
      { list: { ordered: false, start: 1, items: [{ runs: [{ text: 'Diesel is ' }, { text: 'up', italic: true }] }, { runs: [{ text: 'Gasoline is flat' }] }] } },
      line(),
      { table: { head: [[{ text: 'Product' }], [{ text: 'kr/l' }]], align: [null, 'right'], rows: [[[{ text: 'HVO' }], [{ text: '15,35' }]]] } },
      line(),
      line('Best regards'),
      line(),
      line('Ana Berg'),
      line('- Acme AS | *Oslo*'),
    ];
    const card = (await claude.card('approval', { proposal: id })).proposal!.send;
    assert.deepEqual(card.blocks, blocks);
    assert.equal(card.text, `${written}\n\nAna Berg\n- Acme AS | *Oslo*`);
    assert.deepEqual((await page(ana, id)).body.proposal.send.blocks, blocks);
    assert.equal((await sendOnPage(ana, id)).body.proposal.send.outcome, 'sent');
    assert.equal(microsoft.deliveredTo(ben)[0].html, `${inFont}${laidOut}</div>`);
    await close(w);
  });

  test('her first name below a sign-off gives way to her signature, so her name is there once, and a last line that isn’t its start stays', async () => {
    const w = await world();
    const { account, claude, ana, place } = w;
    const ben = `ben.${++n}@beta.test`;
    await saveSignature(ana, place, 'Ana Berg\nProject manager, Acme AS');
    const text = async (written: string) => (await claude.card('approval', { proposal: proposalIn((await claude.act('mail.send', { to: [ben], subject: 'Hi', text: written })).text)! })).proposal!.send.text;
    const signature = 'Ana Berg\nProject manager, Acme AS';
    assert.equal(await text('Friday works.\n\nMvh\nAna'), `Friday works.\n\nMvh\n\n${signature}`);
    assert.equal(await text('Friday works.\n\nBest regards,\n\nana berg'), `Friday works.\n\nBest regards,\n\n${signature}`);
    for (const last of ['Anna', 'Berg', 'Ana B. Berg', 'Ana says hi']) assert.equal(await text(`Friday works.\n\nMvh\n${last}`), `Friday works.\n\nMvh\n${last}\n\n${signature}`, last);
    // What the card shows is what goes.
    const id = proposalIn((await claude.act('mail.send', { to: [ben], subject: 'Hi', text: 'Friday works.\n\nMvh\nAna' })).text)!;
    assert.equal(microsoft.email(account, await draftOf(id))!.html, `${inFont}${lines('Friday works.', '', 'Mvh', '', 'Ana Berg', 'Project manager, Acme AS')}</div>`);
    await close(w);
  });

  test('with no signature saved, her name in Homing goes below the text after one blank line, unless the text already ends with it, her first name, or her name and more', async () => {
    const w = await world();
    const { account, claude, ana } = w;
    const ben = `ben.${++n}@beta.test`;
    await admin`update people set name = ${'Ana  Berg\n'} where id = ${ana.id}`;
    const card = async (written: string) => (await claude.card('approval', { proposal: proposalIn((await claude.act('mail.send', { to: [ben], subject: 'Hi', text: written })).text)! })).proposal!.send.text;
    assert.equal(await card('Friday works.\n\nMvh'), 'Friday works.\n\nMvh\n\nAna Berg');
    for (const written of ['Friday works.\n\nMvh\nAna Berg', 'Friday works.\n\nMvh\nAna', 'Friday works.\n\nBest,\nana berg']) assert.equal(await card(written), written, written);
    // Nor when the assistant signed with her name and more below it, such as her company, or her title and phone.
    for (const written of ['Thanks!\n\nMvh\nAna Berg\nAcme AS', 'Thanks!\n\nMvh\nAna Berg\nProject manager\n+47 900 11 222']) assert.equal(await card(written), written, written);
    assert.equal(await card('Friday works.\n\nMvh\nAnna'), 'Friday works.\n\nMvh\nAnna\n\nAna Berg');
    // What the card shows is what goes.
    const id = proposalIn((await claude.act('mail.send', { to: [ben], subject: 'Hi', text: 'Friday works.\n\nMvh' })).text)!;
    assert.equal(microsoft.email(account, await draftOf(id))!.html, `${inFont}${lines('Friday works.', '', 'Mvh', '', 'Ana Berg')}</div>`);
    await close(w);
  });

  test('only Ana reads or sets her signature and its images, in the app: not Cara, and not an assistant, through MCP or the database', async () => {
    const w = await world();
    const { ana, cara, acme, claude, carasClaude, place } = w;
    await saveSignature(ana, place, { html: '<p>Ana Berg, Sigtest</p><img src="cid:logo">', images: [{ id: 'logo', data: logo.toString('base64') }] });
    // Cara, in Acme with Ana.
    assert.equal((await cara.browser.json(`/api/places/${place}/signature`)).status, 404);
    assert.equal((await saveSignature(cara, place, 'Cara was here')).status, 404);
    for (const sql of [db, admin]) {
      await as({ person: cara.id, direct: true }, async (s) => {
        assert.equal(await signatureOf(s, place), null);
        assert.equal(await setSignature(s, place, { text: 'Cara was here' }), undefined);
      }, sql);
    }
    assert.equal((await as({ person: cara.id }, (s) => s.tx`select text from signatures`)).length, 0);
    assert.equal((await as({ person: cara.id }, (s) => s.tx`select bytes from signature_images`)).length, 0);
    await assert.rejects(as({ person: cara.id, direct: true }, (s) => s.tx`select set_signature(${place}::uuid, 'Cara was here')`), refused);
    // Ana's assistant, through the database, and through every tool.
    const asClaude = { person: ana.id, agent: 'Claude' };
    assert.equal((await as(asClaude, (s) => s.tx`select text from signatures`)).length, 0);
    assert.equal((await as(asClaude, (s) => s.tx`select bytes from signature_images`)).length, 0);
    assert.equal(await as(asClaude, (s) => signatureOf(s, place)), null);
    await assert.rejects(as(asClaude, (s) => s.tx`select set_signature(${place}::uuid, 'Claude was here')`), refused);
    await assert.rejects(as({ person: ana.id }, (s) => s.tx`select set_signature(${place}::uuid, 'Not directly')`), refused);
    for (const [tool, args] of [['context', { request: 'My mailbox', space: `space:${acme}` }], ['read', { ref: `space:${acme}` }], ['act', { action: 'mailbox.signature', input: { text: 'Claude was here' } }]] as const) {
      for (const assistant of [claude, carasClaude]) assert.doesNotMatch((await assistant.call(tool, args)).text, /Sigtest/);
    }
    const [{ text }] = await admin<{ text: string }[]>`select text from signatures where private_to = ${ana.id}`;
    assert.equal(text, 'Ana Berg, Sigtest');
    assert.equal((await admin`select 1 from signature_images where private_to = ${ana.id}`).length, 1);
    await close(w);
  });
});

describe('without permission, and for anyone else', () => {
  test('without permission to act, the assistant is told where to allow it, and Microsoft isn’t asked', async () => {
    const w = await world({ act: false });
    const { account, acme, budget, ref, claude, place } = w;
    const link = await connectionPage(homing.url, place);
    const asked = microsoft.asked.graph;
    const notAllowed = `Microsoft hasn't allowed Homing to act in the user's mailbox ${account.address}, so nothing changed. The user allows it in Homing, at ${link}, with Let Homing act for you.`;
    assert.deepEqual(await claude.act('mail.send', { to: ['ben@beta.test'], subject: 'Hi', text: 'Hi' }), { failed: true, text: notAllowed });
    assert.deepEqual(await claude.act('mail.reply', { email: ref(budget), text: 'Hi' }), { failed: true, text: notAllowed });
    assert.deepEqual(await claude.act('mail.mark', { emails: [ref(budget)], read: true }), { failed: true, text: `Nothing changed.\n- ${ref(budget)}: ${notAllowed}` });
    assert.equal(microsoft.asked.graph, asked, 'Microsoft wasn’t asked anything');
    await close(w);
  });

  test('another person’s assistant can’t act in Ana’s mailbox or learn it exists', async () => {
    const w = await world();
    const { account, budget, ref, claude, carasClaude, cara } = w;
    const id = proposalIn((await claude.act('mail.send', { to: ['ben@beta.test'], subject: 'Hi', text: 'Hi' })).text)!;
    const asked = microsoft.asked.graph;
    const nobodys = `microsoft:${crypto.randomUUID()}:${budget}`;
    for (const [action, input] of [
      ['mail.reply', (email: string) => ({ email, text: 'Hi' })],
      ['mail.forward', (email: string) => ({ email, to: ['cara@acme.test'] })],
    ] as const) {
      const theirs = await carasClaude.act(action, input(ref(budget)));
      assert.deepEqual(theirs, await carasClaude.act(action, input(nobodys)));
      assert.deepEqual(theirs, { failed: true, text: 'There is no email with that reference that you can see.' });
    }
    const moved = await carasClaude.act('mail.move', { emails: [ref(budget)], to: 'archive' });
    assert.deepEqual(moved, { failed: true, text: `Nothing changed.\n- ${ref(budget)}: There is no email with that reference that you can see.` });
    // Naming Ana's mailbox reads as naming one that doesn't exist.
    const named = await carasClaude.act('mail.send', { mailbox: account.address, to: ['ben@beta.test'], subject: 'Hi', text: 'Hi' });
    assert.deepEqual(named, await carasClaude.act('mail.send', { mailbox: 'nobody@acme.test', to: ['ben@beta.test'], subject: 'Hi', text: 'Hi' }));
    assert.deepEqual(await carasClaude.act('mail.send', { to: ['ben@beta.test'], subject: 'Hi', text: 'Hi' }), { failed: true, text: 'The user has no mailbox connected to Homing.' });
    // Ana's send is nothing to Cara, her assistant or her card.
    assert.deepEqual(await carasClaude.call('read', { ref: `proposal:${id}` }), { failed: true, text: 'There is no proposal with that reference that you can see.' });
    assert.equal((await carasClaude.card('approval', { proposal: id })).failed, true);
    assert.equal((await carasClaude.card('decide', { proposal: id, approve: true, shown: 'x' })).failed, true);
    assert.equal((await cara.browser.json(`/api/proposals/${id}`)).status, 404);
    assert.equal((await cara.browser.json(`/api/proposals/${id}/decide`, { approve: true })).status, 404);
    assert.equal(microsoft.asked.graph, asked, 'Microsoft wasn’t asked anything');
    const [{ state }] = await admin<{ state: string }[]>`select state from proposals where id = ${id}`;
    assert.equal(state, 'open');
    await close(w);
  });

  test('Cara, in Acme with Ana, can’t make or hold a send from Ana’s mailbox', async () => {
    const w = await world();
    const { cara, acme, place, carasClaude } = w;
    for (const principal of [{ person: cara.id }, { person: cara.id, agent: 'Claude' }]) {
      await assert.rejects(as(principal, (s) => s.tx`insert into proposals (space_id, private_to, action, place_id, change) values (${acme}, ${cara.id}, 'send', ${place}, '{}')`), refused);
    }
    // Nor turn a proposal of her own into one.
    const own = proposalIn((await carasClaude.act('guidance.propose', { space: `space:${acme}`, change: 'add', kind: 'preference', text: 'Keep it short.', shared: false })).text)!;
    await assert.rejects(as({ person: cara.id, direct: true }, (s) => s.tx`update proposals set place_id = ${place} where id = ${own}`), refused);
    assert.equal((await admin`select id from proposals where place_id = ${place}`).length, 0);
    await close(w);
  });

  test('an assistant can’t say what a use acted on: only Homing, as the person', async () => {
    const w = await world();
    const { ana, place, budget, ref, claude } = w;
    assert.ok(!(await claude.call('read', { ref: ref(budget) })).failed);
    const [{ id }] = await admin<{ id: string }[]>`select id from connection_uses where place_id = ${place} and operation = 'read' and item is null`;
    await assert.rejects(as({ person: ana.id, agent: 'Claude' }, (s) => s.tx`update connection_uses set item = 'AAkMadeUp', link = null where id = ${id}`), refused);
    assert.deepEqual((await admin<{ item: string | null }[]>`select item from connection_uses where id = ${id}`).map((use) => use.item), [null]);
    // As Ana herself, as Homing records it, it's taken.
    await as({ person: ana.id }, (s) => s.tx`update connection_uses set item = ${budget} where id = ${id}`);
    assert.deepEqual((await admin<{ item: string | null }[]>`select item from connection_uses where id = ${id}`).map((use) => use.item), [budget]);
    await close(w);
  });

  test('act’s description stays within 4,096 characters, with the mail actions in its schema', async () => {
    const w = await world();
    const { tools } = await w.claude.client.listTools();
    const act = tools.find((tool) => tool.name === 'act')!;
    assert.ok((act.description ?? '').length <= 4096, `${act.description?.length} characters`);
    const actions = (act.inputSchema.properties as { action: { enum: string[] } }).action.enum;
    for (const action of ['mail.send', 'mail.reply', 'mail.forward', 'mail.move', 'mail.mark']) assert.ok(actions.includes(action), action);
    await close(w);
  });
});
