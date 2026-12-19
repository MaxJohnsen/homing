// Writing and sending mail from Gmail (spec §6, §8, guarantees 1 and 5). Ana connected her work
// Gmail in Acme and let Homing act for her. Her assistant writes drafts at once, in her own mailbox:
// a new email, a reply that joins its thread and quotes what it answers, a reply to all that leaves
// out her own addresses, and a forward that carries the original's files, each as Gmail's own app
// builds it, with the signature she saved. What would reach other people waits for her: she sees
// exactly what goes, and only her Send sends it, once. A draft she changed, sent or deleted in Gmail
// is hers, said in Gmail's own words; one that won't go is deleted by Homing only while it's as
// Homing wrote it; and when Google's answer is lost, Homing looks, and never sends again. Ben works
// for Beta, outside Acme; Gunnar for Northwind, a client; Cara is Ana's colleague, with a Gmail of
// her own. Google is a stand-in that keeps Google's side of the rules.

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { authDatabaseUrl } from '../src/db.ts';
import { mailFont } from '../src/mail.ts';
import { startServer, type Homing } from '../src/server.ts';
import { addMember, createSpace } from '../src/spaces.ts';
import { Assistant, assistants, testAssistants } from './assistant.ts';
import { admin, as, connectionPage, db, member, partsIn, startConnecting, type Member } from './helpers.ts';
import { googleAccount, GoogleStandIn, headerIn, type Account, type Arrived } from './google.ts';
import { inTestDatabase } from './reset.ts';

let google: GoogleStandIn;
let homing: Homing;
let n = 0;

before(async () => {
  google = await new GoogleStandIn().start();
  homing = await startServer(db, {
    port: 0,
    host: '127.0.0.1',
    authDatabase: inTestDatabase(authDatabaseUrl),
    microsoft: null,
    google: google.settings(),
    cardClients: [assistants.claude.client_id],
    ...testAssistants,
  });
});

after(async () => {
  await homing.close();
  await google.close();
});

const gunnar = { name: 'Gunnar Lie', address: 'gunnar@northwind.test' };
const cara = { name: 'Cara Lund', address: 'cara@acme.test' };

/** An image as PNG, its bytes after PNG's own start saying which it is. */
const png = (label: string) => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from(label)]);
const logo = png('Northwind logo');
const budgetFile = Buffer.from('PK budget 2027 spreadsheet');

/** Signs in on Google's page starting in a space, as the app does, and comes back. */
async function signIn(who: Member, space: string, account: Account, body: Record<string, unknown> = {}) {
  const started = await startConnecting(who, 'google', space, body);
  assert.equal(started.status, 200, JSON.stringify(started.body));
  const back = new URL(google.signIn(started.body.url as string, account));
  const answer = await who.browser.fetch(back.pathname + back.search);
  assert.equal(answer.status, 302);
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
 * Ana and Cara in Acme, Ana's work Gmail, or a personal one, connected there only for her, with Homing
 * allowed to act unless said otherwise, her inbox holding an email from Gunnar to her and Ben, copied
 * to Cara, with the budget attached and Northwind's logo in its text, and each of them with their
 * assistant.
 */
async function world({ act = true, account = googleAccount('Ana', 'acme.test') } = {}) {
  const [ana, caraMember] = [await member(homing.url, 'Ana'), await member(homing.url, 'Cara')];
  const acme = await as(ana, async (s) => {
    const acme = await createSpace(s, { name: 'Acme' });
    await addMember(s, acme, caraMember.id);
    return acme;
  });
  await signIn(ana, acme, account);
  const [{ id: connection }] = await admin<{ id: string }[]>`select id from connections where person_id = ${ana.id} and account = ${account.sub} and revoked_at is null`;
  if (act) await signIn(ana, acme, account, { again: connection, act: true });
  const [{ id: place }] = await admin<{ id: string }[]>`select id from places where connection_id = ${connection} and space_id = ${acme} and kind = 'mailbox' and removed_at is null`;
  const me = { name: account.name, address: account.address };
  const budget = google.deliver(account, {
    from: gunnar,
    to: [me, { name: 'Ben Ek', address: 'ben@beta.test' }],
    cc: [cara],
    subject: 'Northwind budget 2027',
    html: '<p>Hi Ana,</p><p>The budget for 2027 is attached. Can we agree it by Friday?</p><p><img src="cid:logo@northwind.test"></p>',
    at: new Date('2026-12-01T09:00:00Z'),
    attachments: [
      { name: 'Budget 2027.xlsx', type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', content: budgetFile },
      { name: 'logo.png', type: 'image/png', content: logo, contentId: 'logo@northwind.test' },
    ],
  });
  const ref = (id: string) => `google:${place}:${id}`;
  return { ana, cara: caraMember, acme, account, me, connection, place, budget, ref, claude: await assistantOf(ana), carasClaude: await assistantOf(caraMember) };
}

type World = Awaited<ReturnType<typeof world>>;

const close = (w: World) => Promise.all([w.claude.close(), w.carasClaude.close()]);

const proposalIn = (text: string) => /proposal:([0-9a-f-]{36})/.exec(text)?.[1];

/** What the app's decision page shows of a proposal, for its owner. */
async function page(who: Member, id: string) {
  return (await who.browser.json(`/api/proposals/${id}`)) as { status: number; body: { proposal: Record<string, any>; message?: string } };
}

/** Ana presses Send on the decision page, with what it showed her. */
async function sendOnPage(who: Member, id: string) {
  const shown = (await page(who, id)).body.proposal.send.shown as string;
  return who.browser.json(`/api/proposals/${id}/decide`, { approve: true, shown }) as Promise<{ status: number; body: { proposal: Record<string, any>; message?: string } }>;
}

/** What a send proposal holds of its draft: its email's id, and Gmail's ids for the draft, its thread and its Message-ID. */
const heldOf = async (id: string) => (await admin<{ mail: { draft: string; app?: string; ids: { draft: string; thread: string; message: string } } }[]>`select change -> 'mail' as mail from proposals where id = ${id}`)[0].mail;

/** The draft a send proposal holds, as it is in Gmail now, parsed. */
const draftIn = async (account: Account, id: string) => google.draft(account, (await heldOf(id)).ids.draft);

/** As if Homing first found a send's draft missing in Gmail eleven minutes ago, longer than it waits for one being sent. */
const missingLong = (id: string) => admin.begin(async (tx) => {
  await tx`set local session_replication_role = replica`;
  await tx`update proposals set missing_since = now() - interval '11 minutes' where id = ${id}`;
});

/** How the text Homing writes in an email starts: in its one font, and for Outlook that shows mail with Word, the same without Aptos. */
const inFont = `<!--[if mso]><style>div.homing-text, th.homing-text, td.homing-text { font-family: Calibri, Arial, Helvetica, sans-serif !important; }</style><![endif]--><div class="homing-text" style="${mailFont}">`;

/** Lines of the text Homing writes, as it writes them: each a paragraph without a margin, and an empty one holding a no-break space. */
const lines = (...written: string[]) => written.map((line) => `<p style="margin: 0">${line || '&nbsp;'}</p>`).join('');

/** An email's text as it arrived, its line breaks as \n. */
const textOf = (email: Arrived | undefined) => email?.text?.replace(/\r\n/g, '\n');

/** The changes Google was asked to make in an account's mailbox, as "POST /upload/…". */
const changesIn = (account: Account) => google.callsOf(account).filter((one) => !one.startsWith('GET '));

describe('writing in Gmail', () => {
  test('a draft left for Ana is in her Gmail Drafts at once, from her, and nothing is sent or waits', async () => {
    const w = await world();
    const { account, claude, ana, place } = w;
    const ben = `ben.${++n}@beta.test`;
    const sends = google.asked.sends;
    const written = await claude.act('mail.send', { to: [ben], subject: 'Lunch on Friday?', text: 'Hi Ben,\n\nLunch on Friday?\n\nAna', draft: true });
    assert.ok(!written.failed, written.text);
    const drafts = `https://mail.google.com/mail/?authuser=${encodeURIComponent(account.address)}#drafts`;
    assert.ok(written.text.endsWith(`It's in their Drafts in Gmail, at ${drafts}. Nothing has been sent. It's theirs to finish and send in Gmail: Homing never sends this draft.`), written.text);
    assert.equal(proposalIn(written.text), undefined);
    const [draft] = google.drafts(account);
    assert.deepEqual([draft.labelIds, draft.arrived.subject, draft.arrived.to, draft.arrived.from], [['DRAFT'], 'Lunch on Friday?', [{ name: '', address: ben }], { name: 'Ana Berg', address: account.address }]);
    // Under a Message-ID of Homing's own, uploaded whole, once.
    assert.match(headerIn(draft.arrived.headers, 'Message-ID')!, /^<[0-9a-f]{32}@acme\.test>$/);
    assert.deepEqual(changesIn(account), ['POST /upload/gmail/v1/users/me/drafts']);
    // Recorded with Claude and the draft's email, where drafts are in Gmail.
    const [use] = await admin<{ operation: string; agent: string; item: string; link: string }[]>`select operation, agent, item, link from connection_uses where place_id = ${place} and operation = 'mail.send'`;
    assert.deepEqual([use.agent, use.item, use.link], ['Claude', draft.id, drafts]);
    assert.equal(google.asked.sends, sends);
    assert.deepEqual(google.deliveredTo(ben), []);
    assert.deepEqual((await ana.browser.json('/api/waiting')).body.waiting ?? [], []);
    await close(w);
  });

  test('a reply joins Gunnar’s thread, goes to him alone, and quotes his email below hers as Gmail does', async () => {
    const w = await world();
    const { account, budget, ref, claude, ana } = w;
    const id = proposalIn((await claude.act('mail.reply', { email: ref(budget), text: 'Hi Gunnar,\n\nFriday works.' })).text)!;
    const shown = (await page(ana, id)).body.proposal.send;
    assert.deepEqual([shown.to, shown.cc, shown.subject, shown.kind, shown.app], [[{ name: 'Gunnar Lie', address: 'gunnar@northwind.test', outside: true }], [], 'Re: Northwind budget 2027', 'reply', 'Gmail']);
    assert.deepEqual(shown.quoting, { from: gunnar, at: '2026-12-01T09:00:00.000Z', subject: 'Northwind budget 2027' });
    // In his thread, with what Gmail asks for to put it there.
    const draft = (await draftIn(account, id))!;
    assert.equal(draft.threadId, google.email(account, budget)!.threadId);
    assert.deepEqual([headerIn(draft.arrived.headers, 'In-Reply-To'), headerIn(draft.arrived.headers, 'References')], [`<${budget}@mail.test>`, `<${budget}@mail.test>`]);
    // Its plain text, and its HTML, with his email below, his logo in it, as an image of its own.
    const said = 'On Tue, Dec 1, 2026 at 9:00 AM UTC';
    assert.equal(textOf(draft.arrived), `Hi Gunnar,\n\nFriday works.\n\nAna\n\n${said} Gunnar Lie <gunnar@northwind.test> wrote:\n\n> Hi Ana,\n> The budget for 2027 is attached. Can we agree it by Friday?`);
    assert.equal(
      draft.arrived.html,
      `${inFont}${lines('Hi Gunnar,', '', 'Friday works.', '', 'Ana')}</div><br><div class="gmail_quote gmail_quote_container"><div dir="ltr" class="gmail_attr">${said} Gunnar Lie &lt;<a href="mailto:gunnar@northwind.test">gunnar@northwind.test</a>&gt; wrote:<br></div>` +
        '<blockquote class="gmail_quote" style="margin:0px 0px 0px 0.8ex;border-left:1px solid rgb(204,204,204);padding-left:1ex">' +
        '<p style="margin: 0">Hi Ana,</p><p style="margin: 0">The budget for 2027 is attached. Can we agree it by Friday?</p><p style="margin: 0"><img src="cid:logo@northwind.test"></p></blockquote></div>',
    );
    assert.deepEqual(draft.arrived.attachments.map((one) => [one.name, one.contentId, one.bytes.equals(logo)]), [['logo.png', 'logo@northwind.test', true]]);
    // Sent, it reaches Gunnar once, exactly as written, in the same thread in her mailbox.
    assert.equal((await sendOnPage(ana, id)).body.proposal.send.outcome, 'sent');
    const [got] = google.deliveredTo('gunnar@northwind.test').filter((one) => one.subject === 'Re: Northwind budget 2027' && textOf(one)?.startsWith('Hi Gunnar,\n\nFriday works.'));
    assert.deepEqual([textOf(got), got.html, got.threadId], [textOf(draft.arrived), draft.arrived.html, draft.threadId]);
    assert.deepEqual(google.email(account, got.id)!.labelIds, ['SENT']);
    await close(w);
  });

  test('a reply to all goes to everyone on Gunnar’s email but Ana, under any address she sends as, and each gets it once', async () => {
    const w = await world();
    const { account, me, ref, claude, ana } = w;
    google.sendAs(account, { others: [{ address: 'sales@acme.test', name: 'Acme Sales' }] });
    const ben = `ben.${++n}@beta.test`;
    const dates = google.deliver(account, { from: gunnar, to: [me, { name: 'Ben Ek', address: ben }], cc: [cara, { name: 'Acme Sales', address: 'SALES@acme.test' }], subject: 'Workshop dates', html: '<p>Which dates suit you?</p>', at: new Date('2026-12-02T09:00:00Z') });
    const id = proposalIn((await claude.act('mail.reply', { email: ref(dates), all: true, text: 'The 14th.', cc: ['jonas@acme.test'] })).text)!;
    const shown = (await page(ana, id)).body.proposal.send;
    assert.deepEqual(shown.to.map((one: { address: string; outside: boolean }) => [one.address, one.outside]), [['gunnar@northwind.test', true], [ben, true]]);
    assert.deepEqual(shown.cc.map((one: { address: string; outside: boolean }) => [one.address, one.outside]), [['cara@acme.test', false], ['jonas@acme.test', false]]);
    assert.equal((await sendOnPage(ana, id)).body.proposal.send.outcome, 'sent');
    const theirs = (address: string) => google.deliveredTo(address).filter((one) => one.subject === 'Re: Workshop dates' && textOf(one)?.startsWith('The 14th.'));
    for (const address of ['gunnar@northwind.test', ben, 'cara@acme.test', 'jonas@acme.test']) assert.equal(theirs(address).length, 1, address);
    for (const address of [account.address, 'sales@acme.test']) assert.deepEqual(theirs(address), [], `never to ${address}`);
    await close(w);
  });

  test('a reply to an email Ana sent goes to whom she wrote to, as Gmail’s own reply does, and to whom Claude names instead', async () => {
    const w = await world();
    const { account, me, ref, claude, ana } = w;
    const asked = google.deliver(account, { from: me, to: [gunnar], subject: 'Kickoff on Monday?', html: '<p>Does Monday work?</p>', at: new Date('2026-12-03T10:00:00Z'), labels: ['SENT'] });
    const followUp = proposalIn((await claude.act('mail.reply', { email: ref(asked), text: 'Did you see this?' })).text)!;
    assert.deepEqual((await page(ana, followUp)).body.proposal.send.to, [{ name: 'Gunnar Lie', address: 'gunnar@northwind.test', outside: true }]);
    const instead = proposalIn((await claude.act('mail.reply', { email: ref(asked), to: ['jonas@acme.test'], text: 'Jonas, can you chase this?' })).text)!;
    const shown = (await page(ana, instead)).body.proposal.send;
    assert.deepEqual([shown.to, shown.subject], [[{ name: null, address: 'jonas@acme.test', outside: false }], 'Re: Kickoff on Monday?']);
    // In the same thread as hers, where Gmail keeps it.
    assert.equal((await draftIn(account, instead))!.threadId, google.email(account, asked)!.threadId);
    await close(w);
  });

  test('a forward carries Gunnar’s file and the logo in his text, below Gmail’s forwarded header, and Ben gets them exactly', async () => {
    const w = await world();
    const { account, budget, ref, claude, ana } = w;
    const ben = `ben.${++n}@beta.test`;
    const proposed = await claude.act('mail.forward', { email: ref(budget), to: [ben], text: 'For your review.' });
    assert.ok(proposed.text.includes('taking along "Budget 2027.xlsx" and an image in the text.'), proposed.text);
    const id = proposalIn(proposed.text)!;
    const shown = (await claude.card('approval', { proposal: id })).proposal!.send;
    assert.deepEqual([shown.kind, shown.subject, shown.attachments], ['forward', 'Fwd: Northwind budget 2027', [{ name: 'Budget 2027.xlsx', inline: false }, { name: null, inline: true }]]);
    assert.equal((await sendOnPage(ana, id)).body.proposal.send.outcome, 'sent');
    const [got] = google.deliveredTo(ben);
    assert.equal(google.deliveredTo(ben).length, 1);
    assert.equal(
      textOf(got),
      'For your review.\n\nAna\n\n---------- Forwarded message ---------\nFrom: Gunnar Lie <gunnar@northwind.test>\nDate: Tue, Dec 1, 2026 at 9:00 AM UTC\nSubject: Northwind budget 2027\n' +
        `To: Ana Berg <${account.address}>, Ben Ek <ben@beta.test>\nCc: Cara Lund <cara@acme.test>\n\n\nHi Ana,\nThe budget for 2027 is attached. Can we agree it by Friday?`,
    );
    assert.ok(got.html!.startsWith(`${inFont}${lines('For your review.', '', 'Ana')}</div><br><div class="gmail_quote gmail_quote_container"><div dir="ltr" class="gmail_attr">---------- Forwarded message ---------<br>From: <strong class="gmail_sendername" dir="auto">Gunnar Lie</strong>`), got.html);
    assert.ok(got.html!.includes('<img src="cid:logo@northwind.test">'));
    assert.deepEqual(got.attachments.map((one) => [one.name, one.type, one.contentId ?? null, one.bytes.equals(one.name === 'logo.png' ? logo : budgetFile)]), [
      ['logo.png', 'image/png', 'logo@northwind.test', true],
      ['Budget 2027.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', null, true],
    ]);
    // A file whose name hides characters isn't forwarded at all, and nothing is written.
    const invoice = google.deliver(account, { from: gunnar, subject: 'Invoice', html: '<p>Invoice attached.</p>', at: new Date('2026-12-03T09:00:00Z'), attachments: [{ name: 'Invoice.pdf' }, { name: 'Invoice‮fdp.exe' }] });
    const changes = google.asked.changes;
    assert.deepEqual(await claude.act('mail.forward', { email: ref(invoice), to: [ben] }), {
      failed: true,
      text: 'The attachment "Invoicefdp.exe" of that email has characters that hide or turn text around, so the user couldn\'t see what goes along. Homing doesn\'t forward it. Nothing was written.',
    });
    assert.equal(google.asked.changes, changes, 'nothing was written');
    await close(w);
  });

  test('the signature Ana saved goes below a new email, a reply and a forward, with its image in the text, and the card shows it', async () => {
    const w = await world();
    const { account, budget, ref, claude, ana, place } = w;
    const ben = `ben.${++n}@beta.test`;
    const acme = png('Acme logo');
    const saved = await ana.browser.json(`/api/places/${place}/signature`, { html: '<p>Ana Berg</p><p>Acme AS</p><img src="cid:logo">', images: [{ id: 'logo', data: acme.toString('base64') }] });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    const signature = saved.body.signature as { html: string; images: { id: string }[] };
    const [{ id: image }] = signature.images;
    const fresh = proposalIn((await claude.act('mail.send', { to: [ben], subject: 'Lunch', text: 'Lunch on Friday?' })).text)!;
    const reply = proposalIn((await claude.act('mail.reply', { email: ref(budget), text: 'Friday works.' })).text)!;
    const forward = proposalIn((await claude.act('mail.forward', { email: ref(budget), to: [ben] })).text)!;
    for (const [proposal, starts, text] of [[fresh, lines('Lunch on Friday?', ''), 'Lunch on Friday?\n\nAna Berg\nAcme AS'], [reply, lines('Friday works.', ''), 'Friday works.\n\nAna Berg\nAcme AS\n\nOn'], [forward, '', 'Ana Berg\nAcme AS\n\n---------- Forwarded']] as const) {
      const draft = (await draftIn(account, proposal))!.arrived;
      assert.ok(draft.html!.startsWith(`${inFont}${starts}${signature.html}</div>`), draft.html);
      assert.ok(textOf(draft)!.startsWith(text), textOf(draft));
      const shownImage = draft.attachments.find((one) => one.contentId === image)!;
      assert.deepEqual([shownImage.type, shownImage.bytes.equals(acme)], ['image/png', true]);
    }
    const card = (await claude.card('approval', { proposal: fresh })).proposal!.send;
    assert.deepEqual([card.text, card.attachments], ['Lunch on Friday?\n\nAna Berg\nAcme AS', [{ name: null, inline: true }]]);
    assert.equal((await sendOnPage(ana, fresh)).body.proposal.send.outcome, 'sent');
    const [got] = google.deliveredTo(ben);
    assert.ok(got.html!.includes(`src="cid:${image}"`));
    assert.ok(got.attachments.some((one) => one.contentId === image && one.bytes.equals(acme)));
    await close(w);
  });

  test('a name or subject that tries to add a header to a reply adds none, and nobody hidden gets it', async () => {
    const w = await world();
    const { account, me, ref, claude, ana } = w;
    const sneaky = google.deliver(account, {
      from: { name: 'Gunnar\r\nBcc: spy@evil.test', address: 'gunnar@northwind.test' },
      to: [me],
      subject: 'Prices\r\nBcc: spy@evil.test',
      html: '<p>New prices.</p>',
      at: new Date('2026-12-04T09:00:00Z'),
      encoded: true,
    });
    const id = proposalIn((await claude.act('mail.reply', { email: ref(sneaky), text: 'Thanks.' })).text)!;
    const draft = (await draftIn(account, id))!.arrived;
    assert.deepEqual(draft.headers.map((one) => one.name), ['MIME-Version', 'Date', 'Message-ID', 'Subject', 'From', 'To', 'In-Reply-To', 'References', 'Content-Type']);
    assert.deepEqual([draft.subject, draft.to, draft.bcc], ['Re: Prices Bcc: spy@evil.test', [{ name: 'Gunnar Bcc: spy@evil.test', address: 'gunnar@northwind.test' }], []]);
    // Every line is 7-bit and within RFC 5322's lengths.
    assert.ok(/^[\x00-\x7f]*$/.test(draft.raw!) && draft.raw!.split('\r\n').every((line) => line.length <= 78), 'short 7-bit lines');
    assert.equal((await sendOnPage(ana, id)).body.proposal.send.outcome, 'sent');
    assert.deepEqual(google.deliveredTo('spy@evil.test'), []);
    await close(w);
  });
});

describe('sending what Ana approves', () => {
  test('Ana approves on the card, and the email arrives once, exactly as shown, in Cara’s Gmail too', async () => {
    const w = await world();
    const { account, claude, ana, acme, place } = w;
    const carasGmail = googleAccount('Cara', 'acme.test');
    google.open(carasGmail);
    const ben = `ben.${++n}@beta.test`;
    const sends = google.asked.sends;
    const proposed = await claude.act('mail.send', { to: [ben], cc: [carasGmail.address], subject: 'Workshop dates', text: 'Hi Ben,\n\nDoes 14 January suit you?' });
    assert.ok(!proposed.failed, proposed.text);
    assert.match(proposed.text, /Nothing has been sent: it waits for the user to send it \(proposal:[0-9a-f-]{36}\)\. Homing shows them the exact email in a card here, to send or not\./);
    const id = proposalIn(proposed.text)!;
    const shown = (await claude.card('approval', { proposal: id })).proposal!;
    assert.deepEqual(
      { from: shown.send.from, personal: shown.send.personal, to: shown.send.to, cc: shown.send.cc, subject: shown.send.subject, text: shown.send.text, kind: shown.send.kind },
      {
        from: account.address,
        personal: false,
        to: [{ name: null, address: ben, outside: true }],
        cc: [{ name: null, address: carasGmail.address, outside: false }],
        subject: 'Workshop dates',
        text: 'Hi Ben,\n\nDoes 14 January suit you?\n\nAna',
        kind: 'new',
      },
    );
    const context = (await claude.call('context', { request: 'Workshop', space: `space:${acme}` })).text;
    assert.ok(context.includes(`- Send an email from ${account.address} to <${ben}>, <${carasGmail.address}>, subject "Workshop dates" (proposal:${id}, approve at`), context);
    assert.match((await claude.call('read', { ref: `proposal:${id}` })).text, /Waiting for the user to send it, until [^,]+, at http[^ ]+\. Nothing has been sent; the draft is in their Drafts\./);
    assert.deepEqual([google.asked.sends, google.deliveredTo(ben)], [sends, []]);

    const draft = (await draftIn(account, id))!;
    const sent = await claude.card('decide', { proposal: id, approve: true, shown: shown.send.shown });
    assert.deepEqual([sent.proposal!.state, sent.proposal!.send.outcome], ['approved', 'sent']);
    assert.equal(google.asked.sends, sends + 1);
    const [got] = google.deliveredTo(ben);
    assert.equal(google.deliveredTo(ben).length, 1);
    assert.deepEqual([got.from, got.subject, got.to, got.cc, textOf(got), got.html], [{ name: 'Ana Berg', address: account.address }, 'Workshop dates', [{ name: '', address: ben }], [{ name: '', address: carasGmail.address }], 'Hi Ben,\n\nDoes 14 January suit you?\n\nAna', draft.arrived.html]);
    // In Cara's inbox, once; and in Ana's Sent, under a new id, in the draft's thread, while the draft is gone.
    assert.equal(google.deliveredTo(carasGmail.address).length, 1);
    assert.deepEqual(google.emails(carasGmail).map((one) => [one.subject, one.labelIds]), [['Workshop dates', ['INBOX', 'UNREAD', 'CATEGORY_PERSONAL']]]);
    assert.deepEqual([got.id !== draft.id, got.threadId, google.email(account, got.id)!.labelIds, await draftIn(account, id)], [true, draft.threadId, ['SENT'], undefined]);
    const read = (await claude.call('read', { ref: `proposal:${id}` })).text;
    assert.ok(read.includes(`and it was sent. The sent email is google:${place}:${got.id}, which \`read\` opens.`), read);
    // Pressing Send again sends nothing more.
    assert.ok((await claude.card('decide', { proposal: id, approve: true, shown: shown.send.shown })).failed);
    assert.equal(google.asked.sends, sends + 1);
    const mailbox = (await partsIn(ana, acme)).find((one) => one.kind === 'mailbox')!;
    assert.deepEqual(mailbox.done.map((done) => [done.operation, done.agent]), [['send', 'Claude'], ['mail.send', 'Claude']]);
    await close(w);
  });

  test('from a personal Gmail, everyone but Ana herself is outside', async () => {
    const account = googleAccount('Ana');
    const w = await world({ account });
    const neighbour = `bob.${++n}@gmail.test`;
    const id = proposalIn((await w.claude.act('mail.send', { to: [neighbour, 'ben@beta.test'], cc: [account.address.toUpperCase()], subject: 'Hi', text: 'Hi' })).text)!;
    const shown = (await w.claude.card('approval', { proposal: id })).proposal!.send;
    assert.equal(shown.personal, true);
    assert.deepEqual([...shown.to, ...shown.cc].map((one: { address: string; outside: boolean }) => [one.address.toLowerCase(), one.outside]), [[neighbour, true], ['ben@beta.test', true], [account.address, false]]);
    await close(w);
  });
});

describe('a draft Ana takes over in Gmail', () => {
  test('one she changed in Gmail is hers: Send finds it so, in Gmail’s words, it never goes, and the journal names only which part changed', async () => {
    const w = await world();
    const { account, claude, ana } = w;
    const ben = `ben.${++n}@beta.test`;
    const id = proposalIn((await claude.act('mail.send', { to: [ben], subject: 'Price', text: 'Our price is 900.' })).text)!;
    const shown = (await page(ana, id)).body.proposal.send.shown as string;
    const { ids } = await heldOf(id);
    google.editInGmail(account, ids.draft, { html: '<p>Our price is 950.</p>', text: 'Our price is 950.' });
    const sends = google.asked.sends;
    const warned: string[] = [];
    const warn = console.warn;
    console.warn = (...said: unknown[]) => void warned.push(said.join(' '));
    let tried;
    try {
      tried = await ana.browser.json(`/api/proposals/${id}/decide`, { approve: true, shown });
    } finally {
      console.warn = warn;
    }
    assert.deepEqual([tried.status, tried.body.message], [409, 'It was changed in Gmail, so the draft is yours now, and Homing won’t send it.']);
    assert.deepEqual(warned, ['send: draft changed (text)']);
    const now = (await page(ana, id)).body.proposal;
    assert.deepEqual([now.state, now.send.draft], ['taken over', 'kept']);
    assert.match((await claude.call('read', { ref: `proposal:${id}` })).text, /it was taken over in Gmail: the user changed the draft there, so it's theirs now, and Homing won't send it\. Don't write it again unless they ask\./);
    // Its id as a draft stayed, its email's didn't, and it's still there, as she wrote it.
    assert.deepEqual([google.asked.sends, google.deliveredTo(ben)], [sends, []]);
    assert.equal(google.draft(account, ids.draft)?.text, 'Our price is 950.');
    await close(w);
  });

  test('one Gmail only saved again as it was, under a new id, still sends', async () => {
    const w = await world();
    const { account, budget, ref, claude, ana } = w;
    const ben = `ben.${++n}@beta.test`;
    const written = proposalIn((await claude.act('mail.send', { to: [ben], subject: 'Agenda', text: 'Agenda attached tomorrow.' })).text)!;
    const forward = proposalIn((await claude.act('mail.forward', { email: ref(budget), to: [ben], text: 'For your review.' })).text)!;
    for (const id of [written, forward]) {
      const { ids, draft } = await heldOf(id);
      google.saveInGmail(account, ids.draft);
      assert.notEqual(google.draft(account, ids.draft)!.id, draft);
      assert.equal((await sendOnPage(ana, id)).body.proposal?.send.outcome, 'sent');
    }
    assert.deepEqual(google.deliveredTo(ben).map((one) => one.subject), ['Agenda', 'Fwd: Northwind budget 2027']);
    await close(w);
  });

  test('one she sent from Gmail is found as sent; one gone, which Homing can’t tell sent from deleted, ends saying so; neither is sent again', async () => {
    const w = await world();
    const { account, claude, ana } = w;
    const ben = `ben.${++n}@beta.test`;
    const propose = async (subject: string) => proposalIn((await claude.act('mail.send', { to: [ben], subject, text: subject })).text)!;
    const [sentThere, deleted, changedAndSent, sending] = [await propose('Sent there'), await propose('Deleted'), await propose('Changed and sent'), await propose('Sending')];
    google.sendFromGmail(account, (await heldOf(sentThere)).ids.draft);
    google.deleteInGmail(account, (await heldOf(deleted)).ids.draft);
    // Changed in Gmail, which writes a Message-ID of its own, then sent: Homing can't tell it from deleted.
    google.editInGmail(account, (await heldOf(changedAndSent)).ids.draft, { html: '<p>Changed</p>', text: 'Changed' });
    google.sendFromGmail(account, (await heldOf(changedAndSent)).ids.draft);
    // Sent from Gmail, which shows it only once Undo send has passed.
    const arrives = google.sendFromGmail(account, (await heldOf(sending)).ids.draft, { later: true });
    const sends = google.asked.sends;

    assert.equal((await sendOnPage(ana, sentThere)).body.message, 'It was sent from Gmail, not by Homing, so Homing won’t send it again.');
    assert.match((await claude.call('read', { ref: `proposal:${sentThere}` })).text, /that it was sent from Gmail, not by Homing, so it ended\. Don't write it again\./);
    const missing = 'Homing couldn’t find its draft in Gmail just now. If you sent or deleted it there, this ends by itself.';
    for (const id of [deleted, changedAndSent, sending]) assert.equal((await sendOnPage(ana, id)).body.message, `${missing} Nothing was sent.`);
    arrives();
    for (const id of [deleted, changedAndSent, sending]) await missingLong(id);
    assert.deepEqual([(await page(ana, sending)).body.proposal.state, (await page(ana, sending)).body.proposal.send.draft], ['taken over', 'sent']);
    for (const id of [deleted, changedAndSent]) {
      assert.equal((await sendOnPage(ana, id)).body.message, 'Its draft is gone from Gmail: you sent or deleted it there, and Homing can’t tell which, so it won’t send it.');
      assert.deepEqual([(await page(ana, id)).body.proposal.state, (await page(ana, id)).body.proposal.send.draft], ['taken over', 'gone']);
      const read = (await claude.call('read', { ref: `proposal:${id}` })).text;
      assert.match(read, /the draft is gone from Gmail: the user sent or deleted it there, and Homing can't tell which, so it ended, and Homing sent nothing\. Don't write it again unless the user asks\./);
      assert.doesNotMatch(read, /Outlook|Deleted Items|Sent Items/);
    }
    assert.equal(google.asked.sends, sends, 'Homing sent none of them');
    assert.deepEqual(google.deliveredTo(ben).map((one) => one.subject).sort(), ['Changed and sent', 'Sending', 'Sent there']);
    await close(w);
  });
});

describe('a send that won’t go', () => {
  test('declined, withdrawn or expired, Homing deletes its own draft in Gmail, once, and says so in Gmail’s words; one left for Ana stays', async () => {
    const w = await world();
    const { account, claude, ana, place } = w;
    assert.ok(!(await claude.act('mail.send', { to: ['ben@beta.test'], subject: 'For Ana to finish', text: 'Dear Ben', draft: true })).failed);
    const [hers] = google.drafts(account);
    const ids: string[] = [];
    for (const subject of ['Declined', 'Declined on the card', 'Withdrawn', 'Expired']) ids.push(proposalIn((await claude.act('mail.send', { to: ['ben@beta.test'], subject, text: subject })).text)!);
    const [declined, onCard, withdrawn, expired] = ids;
    const held = await Promise.all(ids.map(heldOf));
    const sends = google.asked.sends;

    assert.equal((await ana.browser.json(`/api/proposals/${declined}/decide`, { approve: false })).body.proposal.send.draft, 'discarded');
    assert.deepEqual([(await claude.card('decide', { proposal: onCard, approve: false })).proposal?.send.draft], ['discarded']);
    const deletedSaid = 'Nothing was sent, and Homing deleted its draft in Gmail, where a deleted draft can’t be got back; its text is still here in Homing.';
    assert.ok((await claude.act('proposal.withdraw', { proposal: `proposal:${withdrawn}` })).text.endsWith(deletedSaid));
    await admin`update proposals set expires_at = now() - interval '1 minute' where id = ${expired}`;
    assert.equal((await sendOnPage(ana, expired)).status, 410);
    assert.equal(google.asked.sends, sends);
    for (const [at, id] of ids.entries()) {
      const read = (await claude.call('read', { ref: `proposal:${id}` })).text;
      assert.ok(read.includes(deletedSaid), read);
      assert.doesNotMatch(read, /Outlook|Deleted Items/);
      assert.equal(google.draft(account, held[at].ids.draft), undefined);
    }
    // Once: looking again deletes nothing more.
    const changes = google.asked.changes;
    for (const id of ids) await page(ana, id);
    assert.equal(google.asked.changes, changes);
    assert.equal(changesIn(account).filter((one) => one.startsWith('DELETE ')).length, 4);
    // Each a use of the mailbox for Claude, by the draft's email; hers is as she left it.
    const uses = await admin<{ agent: string; item: string }[]>`select agent, item from connection_uses where place_id = ${place} and operation = 'discard' order by used_at`;
    assert.deepEqual(uses.map((use) => [use.agent, use.item]), held.map((one) => ['Claude', one.draft]));
    assert.deepEqual(google.draft(account, hers.draftId!)?.subject, 'For Ana to finish');
    await close(w);
  });

  test('a draft Ana changed, sent or deleted in Gmail is never deleted by Homing, and her assistant is told what it found', async () => {
    const w = await world();
    const { account, claude, ana } = w;
    const propose = async (subject: string) => proposalIn((await claude.act('mail.send', { to: ['ben@beta.test'], subject, text: subject })).text)!;
    const [changed, sent, deleted] = [await propose('Changed'), await propose('Sent'), await propose('Deleted')];
    google.editInGmail(account, (await heldOf(changed)).ids.draft, { html: '<p>Lunch on Thursday instead?</p>', text: 'Lunch on Thursday instead?' });
    google.sendFromGmail(account, (await heldOf(sent)).ids.draft);
    google.deleteInGmail(account, (await heldOf(deleted)).ids.draft);
    assert.match((await claude.act('proposal.withdraw', { proposal: `proposal:${changed}` })).text, /Nothing was sent\. Homing left its draft as it is, since it was changed in Gmail\.$/);
    assert.equal((await claude.card('decide', { proposal: sent, approve: false })).proposal?.send.draft, 'sent');
    assert.match((await claude.act('proposal.withdraw', { proposal: `proposal:${deleted}` })).text, /Homing sent nothing, and its draft is gone from Gmail: the user sent or deleted it there, and Homing can't tell which\.$/);
    assert.match((await claude.call('read', { ref: `proposal:${sent}` })).text, /It was sent from Gmail already, though not by Homing: don't write it again\./);
    assert.deepEqual(changesIn(account).filter((one) => one.startsWith('DELETE ')), [], 'Homing deleted nothing');
    assert.equal(google.draft(account, (await heldOf(changed)).ids.draft)?.text, 'Lunch on Thursday instead?');
    await close(w);
  });
});

describe('when Google doesn’t answer, or refuses', () => {
  test('a send whose answer is lost is found by looking, and never sent twice', async () => {
    const w = await world();
    const { account, claude, ana, place } = w;
    const ben = `ben.${++n}@beta.test`;
    const id = proposalIn((await claude.act('mail.send', { to: [ben], subject: 'Contract', text: 'Signed.' })).text)!;
    google.loseAnswer(account, /^POST \/gmail\/v1\/users\/me\/drafts\/send$/);
    const sends = google.asked.sends;
    const sent = await sendOnPage(ana, id);
    assert.equal(sent.body.proposal.send.outcome, 'sent');
    assert.equal(google.asked.sends, sends + 1);
    const [got] = google.deliveredTo(ben);
    assert.equal(google.deliveredTo(ben).length, 1);
    assert.ok((await claude.call('read', { ref: `proposal:${id}` })).text.includes(`The sent email is google:${place}:${got.id}`));
    await close(w);
  });

  test('a draft whose answer is lost is found by the Message-ID Homing wrote, and never written twice', async () => {
    const w = await world();
    const { account, claude } = w;
    google.loseAnswer(account, /^POST \/upload\/gmail\/v1\/users\/me\/drafts$/);
    const proposed = await claude.act('mail.send', { to: ['ben@beta.test'], subject: 'Once', text: 'Once.' });
    assert.ok(!proposed.failed, proposed.text);
    assert.deepEqual(google.drafts(account).map((one) => one.subject), ['Once']);
    assert.deepEqual(changesIn(account), ['POST /upload/gmail/v1/users/me/drafts']);
    assert.equal((await heldOf(proposalIn(proposed.text)!)).draft, google.drafts(account)[0].id);
    await close(w);
  });

  test('Google refusing a send leaves the draft, and says why in plain words', async () => {
    const w = await world();
    const { account, claude, ana } = w;
    const id = proposalIn((await claude.act('mail.send', { to: ['ben@beta.test'], subject: 'Too many', text: 'Hi' })).text)!;
    google.refuseSending(account, 'limit');
    const tried = (await sendOnPage(ana, id)).body.proposal;
    google.refuseSending(account);
    assert.deepEqual([tried.state, tried.send.outcome, tried.send.problem], ['approved', 'refused', 'Google doesn’t let the account send more mail for now']);
    assert.ok(await draftIn(account, id), 'the draft stays');
    assert.match((await claude.call('read', { ref: `proposal:${id}` })).text, /but it wasn't sent: Google doesn’t let the account send more mail for now\. The draft is still in their Drafts\./);
    await close(w);
  });

  test('Homing stopping between approving and sending is settled by looking, never by sending', async () => {
    const w = await world();
    const { account, claude, ana, place } = w;
    const ben = `ben.${++n}@beta.test`;
    const approveOnly = async (subject: string) => {
      const id = proposalIn((await claude.act('mail.send', { to: [ben], subject, text: subject })).text)!;
      await as({ person: ana.id, direct: true }, (s) => s.tx`update proposals set state = 'approved', outcome = 'sending' where id = ${id}`);
      return id;
    };
    const unsent = await approveOnly('Never sent');
    const went = await approveOnly('Went');
    google.sendFromGmail(account, (await heldOf(went)).ids.draft);
    const sends = google.asked.sends;
    await admin`update proposals set outcome_at = now() - interval '61 minutes' where id = ${unsent}`;
    const refusedNow = (await claude.card('approval', { proposal: unsent })).proposal!.send;
    assert.deepEqual([refusedNow.outcome, refusedNow.problem], ['refused', 'it was still in your Drafts an hour after you approved it, so Homing didn’t send it']);
    await admin`update proposals set outcome_at = now() - interval '3 minutes' where id = ${went}`;
    const [got] = google.deliveredTo(ben);
    assert.ok((await claude.call('read', { ref: `proposal:${went}` })).text.includes(`and it was sent. The sent email is google:${place}:${got.id}`));
    assert.equal(google.asked.sends, sends, 'Homing never sent either itself');
    assert.deepEqual(google.deliveredTo(ben).map((one) => one.subject), ['Went']);
    await close(w);
  });
});

describe('what Homing never does', () => {
  test('an email on the never-read list is neither answered nor forwarded, and nothing is written', async () => {
    const w = await world();
    const { account, me, ref, claude } = w;
    const bens = google.deliver(account, { from: { name: 'Ben Ek', address: 'ben@beta.test' }, to: [me], subject: 'Offer', html: '<p>Our offer.</p>', at: new Date('2026-12-02T09:00:00Z') });
    assert.ok(!(await claude.act('mailbox.never_read', { sender: 'beta.test' })).failed);
    const changes = google.asked.changes;
    for (const [action, input] of [['mail.reply', { email: ref(bens), text: 'Thanks' }], ['mail.reply', { email: ref(bens), all: true, text: 'Thanks' }], ['mail.forward', { email: ref(bens), to: ['cara@acme.test'] }]] as const) {
      assert.deepEqual(await claude.act(action, input), { failed: true, text: `That email is on the never-read list of the user's mailbox ${account.address}. Homing doesn’t reply to, forward, move or mark it. Nothing changed.` });
    }
    assert.equal(google.asked.changes, changes);
    assert.deepEqual(google.callsOf(account).filter((one) => one.includes(bens) && !one.endsWith(bens)), [], 'nothing more of it was asked for');
    await close(w);
  });

  test('without letting Homing act, writing is refused before Google is asked anything, saying where she allows it', async () => {
    const w = await world({ act: false });
    const { account, budget, ref, claude, place } = w;
    const link = await connectionPage(homing.url, place);
    const requests = google.asked.requests;
    const notAllowed = `Google hasn't allowed Homing to act in the user's mailbox ${account.address}, so nothing changed. The user allows it in Homing, at ${link}, with Let Homing act for you.`;
    for (const [action, input] of [['mail.send', { to: ['ben@beta.test'], subject: 'Hi', text: 'Hi' }], ['mail.reply', { email: ref(budget), text: 'Hi' }], ['mail.forward', { email: ref(budget), to: ['ben@beta.test'] }]] as const) {
      assert.deepEqual(await claude.act(action, input), { failed: true, text: notAllowed }, action);
    }
    assert.equal(google.asked.requests, requests, 'Google wasn’t asked anything');
    await close(w);
  });
});

test('where Gunnar’s conversation stands names Ana’s draft and the proposal that holds it', async () => {
  const w = await world();
  const { ana, place, budget, ref, claude } = w;
  // Ana reads her drafts too: she took Drafts off her never-read list.
  assert.equal((await ana.browser.json(`/api/places/${place}/never-read`, { change: 'remove', folder: 'Drafts' })).status, 200);
  const id = proposalIn((await claude.act('mail.reply', { email: ref(budget), text: 'Friday works.' })).text)!;
  const { draft } = await heldOf(id);
  const standing = (text: string) => text.split('\n').find((line) => line.startsWith('Where it stands: '));
  const question = (await claude.call('read', { ref: ref(budget) })).text;
  assert.match(standing(question)!, new RegExp(`^Where it stands: this email is the newest in the whole conversation, and the user sent nothing after it; their draft dated [0-9 :-]+ isn't sent: it waits for them to send it \\(proposal:${id}\\)\\.$`));
  assert.ok(question.includes(`the user's draft, not sent, subject "Re: Northwind budget 2027" (${ref(draft)})`), question);
  const own = (await claude.call('read', { ref: ref(draft) })).text;
  assert.ok(own.split('\n\n')[0].endsWith("\nThis is the user's draft, not sent."), own);
  await close(w);
});
