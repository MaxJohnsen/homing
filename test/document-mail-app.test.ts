// Issue #177, piece 2: keeping an email's text attachment as a document. Ana's meeting recorder
// emails each recording with its transcript attached, always called transcript.txt. Her assistant
// asks Homing to keep one whole, in the project it's about, under a name that says which meeting:
// Homing fetches it itself, from her own mailbox through her own connection, so the text never passes
// through the assistant, and search then finds what was said. Nothing of a sender she never wants read
// is asked for, and nobody else, Cara her colleague or Ben at Beta, can keep anything from her mail.
// Microsoft is a stand-in that keeps Microsoft's side of the rules.

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { authDatabaseUrl } from '../src/db.ts';
import { startServer, type Homing } from '../src/server.ts';
import { addMember, createSpace, removeMember } from '../src/spaces.ts';
import { Assistant, testAssistants } from './assistant.ts';
import { admin, as, db, member, type Member } from './helpers.ts';
import { MicrosoftStandIn, type Account, type Attachment } from './microsoft.ts';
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

/** A work account, a new one each time so tests don't share connections. */
const work = (who: string, domain = 'acme.test'): Account => ({ tenant: '7d2b1c9e-0000-4000-8000-0000000ac3e0', oid: crypto.randomUUID(), address: `${who.toLowerCase()}.${++n}@${domain}`, name: `${who} Berg` });

/** Signs in on Microsoft's page from a space's Connections, as the app does, and comes back. */
async function signIn(who: Member, space: string, account: Account) {
  const started = await who.browser.json(`/api/spaces/${space}/connections/microsoft`, {});
  assert.equal(started.status, 200, JSON.stringify(started.body));
  const back = new URL(microsoft.signIn(started.body.url as string, account));
  assert.equal((await who.browser.fetch(back.pathname + back.search)).headers.get('location'), `/spaces/${space}/connections?connection=connected`);
}

async function assistantOf(who: Member) {
  const assistant = new Assistant(homing.url);
  await assistant.connect(who.browser);
  const session = await assistant.open();
  return { ...session, keep: (input: Record<string, unknown>) => session.call('act', { action: 'document.keep', input }) };
}

/** A meeting's transcript as the recorder writes it: a speaker a line, what Gunnar said about the content in the middle. */
function transcript(meeting: number): string {
  const talk = ['Kari: Vi gikk gjennom planen for våren, og omfanget holder.', 'Ola: Designet er godkjent, og utviklerne starter mandag.', 'Kari: Brukerne vil ha en kort ukentlig oppdatering på e-post.'];
  const lines = Array.from({ length: 80 }, (_, at) => `[00:${String(at % 60).padStart(2, '0')}] ${talk[at % talk.length]}`);
  lines.splice(40, 0, `[00:40] Gunnar: Vi trenger en uke til på innholdet før lanseringen, sier Gunnar i møte ${meeting}.`);
  return `${lines.join('\r\n')}\r\n`;
}

const plaud = { name: 'Plaud', address: 'no-reply@plaud.test' };

/** A recording's email from the recorder, with its transcript attached, as Ana's mailbox has it. */
function recording(account: Account, meeting: number, attachments: Attachment[] = [{ name: 'transcript.txt', content: transcript(meeting) }]) {
  return microsoft.deliver(account, {
    from: plaud,
    to: [{ name: account.name, address: account.address }],
    subject: `Your recording "Arbeidsmøte ${meeting}" is ready`,
    html: '<p>Your transcript is attached.</p>',
    at: new Date(Date.UTC(2026, 11, 1, meeting)),
    attachments,
  });
}

/**
 * Ana and Cara in Acme, where Ana connected her work mailbox for herself, and in Website, the project
 * her meetings are about. Her mailbox holds a recording's email from the recorder.
 */
async function world() {
  const [ana, cara] = [await member(homing.url, 'Ana'), await member(homing.url, 'Cara')];
  const { acme, website } = await as(ana, async (s) => {
    const acme = await createSpace(s, { name: 'Acme' });
    const website = await createSpace(s, { name: 'Website' });
    for (const space of [acme, website]) await addMember(s, space, cara.id);
    return { acme, website };
  });
  const account = work('Ana');
  await signIn(ana, acme, account);
  const [{ id: place }] = await admin<{ id: string }[]>`
    select p.id from places p join connections c on c.id = p.connection_id where c.person_id = ${ana.id} and p.space_id = ${acme} and p.kind = 'mailbox'
  `;
  const ref = (id: string) => `microsoft:${place}:${id}`;
  return { ana, cara, acme, website, account, place, ref, meeting: recording(account, 13), claude: await assistantOf(ana), carasClaude: await assistantOf(cara) };
}

type World = Awaited<ReturnType<typeof world>>;

const close = (w: World) => Promise.all([w.claude.close(), w.carasClaude.close()]);

/** The names of someone's documents, wherever they are. */
const documentsOf = async (who: Member) => (await admin<{ name: string }[]>`select name from sources where private_to = ${who.id} and name is not null order by created_at`).map((row) => row.name);

/** What Homing writes to its log while fn runs. */
async function logged<T>(fn: () => Promise<T>): Promise<{ result: T; log: string }> {
  const lines: string[] = [];
  const kept = { log: console.log, info: console.info, warn: console.warn, error: console.error };
  for (const level of ['log', 'info', 'warn', 'error'] as const) console[level] = (...args: unknown[]) => void lines.push(args.map(String).join(' '));
  try {
    return { result: await fn(), log: lines.join('\n') };
  } finally {
    Object.assign(console, kept);
  }
}

describe('keeping a transcript from an email', () => {
  test('Ana’s assistant keeps a recorder’s transcript in the project it’s about, named for its meeting, and search finds what was said', async () => {
    const w = await world();
    const { ana, website, account, ref, meeting, claude } = w;
    // Reading the email says its transcript can be kept, and how, but none of what it says.
    const read = (await claude.call('read', { ref: ref(meeting) })).text;
    assert.match(read, /Attachments, by name only: "transcript\.txt"/);
    assert.ok(read.endsWith(
      "\nIts attachment \"transcript.txt\" is a text file Homing can keep whole as the user's document, such as a meeting's transcript: `act` document.keep with this reference and the attachment's name, " +
        'in the space it belongs in, named so it says what it is. Homing fetches it itself.',
    ), read);
    assert.doesNotMatch(read, /innholdet/);

    const text = transcript(13);
    const { result: kept, log } = await logged(() => claude.keep({ email: ref(meeting), attachment: 'transcript.txt', space: `space:${website}`, name: '2026-12-08 Arbeidsmøte 13.txt' }));
    assert.equal(kept.failed, false, kept.text);
    const id = /source:([0-9a-f-]{36})/.exec(kept.text)![1];
    assert.equal(
      kept.text,
      `Kept "2026-12-08 Arbeidsmøte 13.txt" in Website as source:${id}, ${text.length.toLocaleString('en-US')} characters, private to the user, from the attachment "transcript.txt" of that email. \`search\` finds what’s in it.`,
    );
    // Kept exactly as the recorder wrote it, line endings and all, in Website on Ana's side, added through Claude, by the email's reference.
    const [row] = await admin`select space_id, private_to, name, excerpt, reference, agent from sources where id = ${id}`;
    assert.deepEqual(
      { ...row, excerpt: row.excerpt === text },
      { spaceId: website, privateTo: ana.id, name: '2026-12-08 Arbeidsmøte 13.txt', excerpt: true, reference: ref(meeting), agent: 'Claude' },
    );
    // Nothing of what was said went into Homing's log.
    assert.doesNotMatch(log, /innholdet|Kari|Gunnar/);

    // Search finds what Gunnar said, in the document, and where, and says it came from an email.
    const found = (await claude.call('search', { query: 'en uke til på innholdet' })).text;
    const section = found.slice(found.indexOf("## In the user's documents"));
    assert.match(section, new RegExp(`^- "2026-12-08 Arbeidsmøte 13\\.txt", at [\\d,]+ of ${text.length.toLocaleString('en-US')} characters: ".*uke til på innholdet.*" \\(source:${id}#\\d+, in Website, private, added \\d{4}-\\d{2}-\\d{2}, from an email\\)`, 'm'));
    // Reading it says which email it was kept from, and so does the app.
    assert.match((await claude.call('read', { ref: `source:${id}` })).text, new RegExp(`^source:${id}#0, private to the user, kept on \\d{4}-\\d{2}-\\d{2} through Claude, from an attachment of the email ${ref(meeting)}\\. Characters `, 'm'));
    assert.equal((await ana.browser.json(`/api/sources/${id}`)).body.document.keptFrom, 'mailbox');
    assert.ok(microsoft.email(account, meeting), 'the email is where it was');
    await close(w);
  });

  test('a newer version of a transcript replaces the one kept before, which still opens', async () => {
    const w = await world();
    const { ana, account, website, ref, meeting, claude } = w;
    const first = /source:([0-9a-f-]{36})/.exec((await claude.keep({ email: ref(meeting), attachment: 'transcript.txt', space: `space:${website}`, name: 'Arbeidsmøte 13.txt' })).text)![1];
    // The recorder sends the transcript again, corrected.
    const corrected = recording(account, 13, [{ name: 'transcript.txt', content: transcript(13).replace('Ola:', 'Ole:') }]);
    const kept = await claude.keep({ email: ref(corrected), attachment: 'transcript.txt', space: `space:${website}`, name: 'Arbeidsmøte 13.txt', replaces: `source:${first}` });
    assert.equal(kept.failed, false, kept.text);
    const second = /source:([0-9a-f-]{36})/.exec(kept.text)![1];
    const [row] = await admin`select replaces from sources where id = ${second}`;
    assert.equal(row.replaces, first);
    assert.deepEqual(await documentsOf(ana), ['Arbeidsmøte 13.txt', 'Arbeidsmøte 13.txt']);
    // Search finds the newer one only, and the earlier one says what replaced it.
    const found = (await claude.call('search', { query: 'en uke til på innholdet' })).text;
    assert.ok(found.includes(`source:${second}#`) && !found.includes(`source:${first}#`), found);
    assert.match((await claude.call('read', { ref: `source:${first}` })).text, new RegExp(`This is an earlier version: source:${second} replaced it`));
    await close(w);
  });

  test('a file of exactly 1 MB is kept, and one a byte over is refused once Homing sees its size', async () => {
    const w = await world();
    const { ana, account, website, ref, claude } = w;
    // Plain text, a line at a time, cut to the byte.
    const line = 'Kari: Vi gikk gjennom planen for vaaren, og omfanget holder.\n';
    const of = (bytes: number) => line.repeat(Math.ceil(bytes / line.length)).slice(0, bytes);
    const email = recording(account, 13, [{ name: 'Whole day.txt', content: of(1_048_576) }, { name: 'Whole day and a byte.txt', content: `${of(1_048_576)}.` }]);
    const kept = await claude.keep({ email: ref(email), attachment: 'Whole day.txt', space: `space:${website}` });
    assert.match(kept.text, /^Kept "Whole day\.txt" in Website as source:[0-9a-f-]{36}, 1,048,576 characters, /);
    const fetched = microsoft.asked.fetched;
    assert.deepEqual(await claude.keep({ email: ref(email), attachment: 'Whole day and a byte.txt', space: `space:${website}` }), {
      failed: true,
      text: '"Whole day and a byte.txt" is 1,048,577 bytes, more than Homing keeps as a document, 1 MB. Nothing was kept.',
    });
    assert.equal(microsoft.asked.fetched, fetched + 1, 'fetched, since Microsoft counts a little more than the file');
    assert.deepEqual(await documentsOf(ana), ['Whole day.txt']);
    await close(w);
  });

  test('a transcript after 27 images in the text is found on the next page, for read and for keeping', async () => {
    const w = await world();
    const { ana, account, website, ref, claude } = w;
    const images = Array.from({ length: 27 }, (_, at): Attachment => ({ name: `image${String(at + 1).padStart(3, '0')}.png`, inline: true }));
    const email = recording(account, 13, [...images, { name: 'transcript.txt', content: transcript(13) }]);
    const read = (await claude.call('read', { ref: ref(email) })).text;
    assert.match(read, /Attachments, by name only: "transcript\.txt"\n/);
    assert.match(read, /\nIts attachment "transcript\.txt" is a text file Homing can keep whole/);
    assert.match((await claude.keep({ email: ref(email), attachment: 'transcript.txt', space: `space:${website}`, name: 'Arbeidsmøte 13.txt' })).text, /^Kept "Arbeidsmøte 13\.txt" in Website/);
    // Two of one name a page apart are two.
    const twice = recording(account, 14, [{ name: 'minutes.txt', content: 'First draft.' }, ...images, { name: 'minutes.txt', content: 'Second draft.' }]);
    assert.deepEqual(await claude.keep({ email: ref(twice), attachment: 'minutes.txt', space: `space:${website}` }), {
      failed: true,
      text: 'That email has 2 attachments called "minutes.txt", so Homing can’t tell which. The user can add the right one in Homing. Nothing was kept.',
    });
    // When Homing stops listing before the end, it says how many it looked at.
    microsoft.shortPages(account, 5);
    const later = recording(account, 15, [...images, { name: 'transcript.txt', content: transcript(15) }]);
    assert.deepEqual(await claude.keep({ email: ref(later), attachment: 'transcript.txt', space: `space:${website}`, name: 'Arbeidsmøte 15.txt' }), {
      failed: true,
      text: 'That email has no attachment called "transcript.txt" among the first 20 Homing looked at. Nothing was kept.',
    });
    assert.deepEqual(await documentsOf(ana), ['Arbeidsmøte 13.txt']);
    await close(w);
  });

  test('what an attachment is decides only when Microsoft says it: a file without a type is kept, and an attached email is still refused', async () => {
    const w = await world();
    const { ana, account, website, ref, claude } = w;
    const email = recording(account, 13, [
      { name: 'transcript.txt', content: transcript(13) },
      { name: 'Referat.txt', kind: 'item' },
      { name: 'Notater.md', kind: 'reference' },
      { name: 'notes.txt', content: 'Notes from the meeting.' },
    ]);
    const keep = (attachment: string) => claude.keep({ email: ref(email), attachment, space: `space:${website}` });
    const notFile = (attachment: string) => ({ failed: true, text: `"${attachment}" isn’t a file: it’s another email, or a link to a file kept elsewhere. Nothing was kept.` });
    try {
      // A list that doesn't say what each is: fetching it tells.
      microsoft.sayAttachmentTypes('left out');
      assert.match((await keep('transcript.txt')).text, /^Kept "transcript\.txt" in Website/);
      const fetched = microsoft.asked.fetched;
      assert.deepEqual(await keep('Referat.txt'), notFile('Referat.txt'));
      assert.equal(microsoft.asked.fetched, fetched + 1);
      // Without the # Graph's documentation shows, it's the same type.
      microsoft.sayAttachmentTypes('without #');
      assert.match((await keep('notes.txt')).text, /^Kept "notes\.txt" in Website/);
      assert.deepEqual(await keep('Notater.md'), notFile('Notater.md'));
      assert.equal(microsoft.asked.fetched, fetched + 2, 'a link the list calls one isn’t fetched');
    } finally {
      microsoft.sayAttachmentTypes();
    }
    assert.deepEqual(await documentsOf(ana), ['transcript.txt', 'notes.txt']);
    await close(w);
  });

  test('the use is recorded as a read of Ana’s mailbox, with her assistant', async () => {
    const w = await world();
    const { place, website, ref, meeting, claude } = w;
    const before = await admin`select id from connection_uses where place_id = ${place}`;
    assert.equal((await claude.keep({ email: ref(meeting), attachment: 'transcript.txt', space: `space:${website}`, name: 'Arbeidsmøte 13.txt' })).failed, false);
    const uses = await admin<{ operation: string; agent: string; spaceId: string }[]>`select operation, agent, space_id from connection_uses where place_id = ${place} order by used_at`;
    assert.deepEqual(uses.slice(before.length).map((use) => [use.operation, use.agent, use.spaceId]), [['read', 'Claude', w.acme]]);
    await close(w);
  });

  test('an email named by a place in its text is the email itself: its transcript is kept by the email’s own reference', async () => {
    const w = await world();
    const { website, ref, meeting, claude } = w;
    const kept = await claude.keep({ email: `${ref(meeting)}#12`, attachment: 'transcript.txt', space: `space:${website}`, name: 'Arbeidsmøte 13.txt' });
    assert.equal(kept.failed, false, kept.text);
    const id = /source:([0-9a-f-]{36})/.exec(kept.text)![1];
    assert.deepEqual((await admin`select reference from sources where id = ${id}`).map((row) => row.reference), [ref(meeting)]);
    await close(w);
  });

  test('the same file kept again adds nothing, and the same name is refused before Microsoft is asked', async () => {
    const w = await world();
    const { ana, website, account, ref, meeting, claude } = w;
    const first = await claude.keep({ email: ref(meeting), attachment: 'transcript.txt', space: `space:${website}` });
    const id = /source:([0-9a-f-]{36})/.exec(first.text)![1];
    assert.match(first.text, /^Kept "transcript\.txt" in Website as source:/);
    // The same file under another name: Homing has it already, and says as what.
    assert.deepEqual(await claude.keep({ email: ref(meeting), attachment: 'transcript.txt', space: `space:${website}`, name: 'Again.txt' }), {
      failed: false,
      text: `Homing already has this file in Website, as "transcript.txt" (source:${id}). Nothing was added.`,
    });
    // The next recording's transcript has the same name, so it needs one of its own, which is said before anything is fetched.
    const next = recording(account, 14);
    const fetched = microsoft.asked.fetched;
    const named = await claude.keep({ email: ref(next), attachment: 'transcript.txt', space: `space:${website}` });
    assert.equal(named.failed, true);
    assert.match(named.text, new RegExp(
      `^Website already has a document of the user’s called "transcript\\.txt" \\(source:${id}, added \\d{4}-\\d{2}-\\d{2}\\)\\. ` +
        'Give this one a name of its own with name, one that says which meeting it is, such as "2026-12-08 Steering group\\.txt"\\. Nothing was kept\\.$',
    ));
    assert.equal(microsoft.asked.fetched, fetched);
    // A name the assistant gives that isn't a text file's is the name to fix.
    assert.deepEqual(await claude.keep({ email: ref(next), attachment: 'transcript.txt', space: `space:${website}`, name: 'Arbeidsmøte 14.pdf' }), {
      failed: true,
      text: 'Give the file’s name on one line, ending in .txt, .md, .vtt or .srt, at most 200 characters, without characters that hide or turn text around. Nothing was kept.',
    });
    assert.deepEqual(await documentsOf(ana), ['transcript.txt']);
    await close(w);
  });
});

describe('what Homing doesn’t keep', () => {
  test('nothing of an email from a sender Ana never wants read is asked for, and what she kept before stays', async () => {
    const w = await world();
    const { account, website, ref, meeting, claude } = w;
    assert.equal((await claude.keep({ email: ref(meeting), attachment: 'transcript.txt', space: `space:${website}`, name: 'Arbeidsmøte 13.txt' })).failed, false);
    assert.equal((await claude.call('act', { action: 'mailbox.never_read', input: { sender: 'plaud.test' } })).failed, false);
    const later = recording(account, 14);
    const asked = { ...microsoft.asked };
    for (const email of [later, meeting]) {
      assert.deepEqual(await claude.keep({ email: ref(email), attachment: 'transcript.txt', space: `space:${website}`, name: 'Arbeidsmøte 14.txt' }), {
        failed: true,
        text: `That email is on the never-read list of the user's mailbox ${account.address}. Nothing was kept.`,
      });
    }
    assert.deepEqual([microsoft.asked.attachments, microsoft.asked.fetched], [asked.attachments, asked.fetched], 'no attachment of theirs was asked for');
    // The transcript kept before the recorder went on the list is still there, and found.
    assert.match((await claude.call('search', { query: 'en uke til på innholdet', space: `space:${website}` })).text, /- "Arbeidsmøte 13\.txt", at /);
    await close(w);
  });

  test('nor of an email to someone Ana never wants read, or in a folder she never wants read', async () => {
    const w = await world();
    const { ana, account, website, ref, claude } = w;
    for (const input of [{ sender: 'lawyer.test' }, { folder: 'Private' }]) {
      assert.equal((await claude.call('act', { action: 'mailbox.never_read', input })).failed, false);
    }
    const copied = microsoft.deliver(account, {
      from: plaud,
      to: [{ name: account.name, address: account.address }],
      cc: [{ name: 'Lise Lund', address: 'lise@lawyer.test' }],
      subject: 'Your recording "Settlement" is ready',
      html: '<p>Your transcript is attached.</p>',
      at: new Date('2026-12-02T09:00:00Z'),
      attachments: [{ name: 'transcript.txt', content: transcript(20) }],
    });
    const filed = microsoft.deliver(account, {
      from: plaud,
      to: [{ name: account.name, address: account.address }],
      subject: 'Your recording "Appraisal" is ready',
      html: '<p>Your transcript is attached.</p>',
      at: new Date('2026-12-03T09:00:00Z'),
      folder: 'Private',
      attachments: [{ name: 'transcript.txt', content: transcript(21) }],
    });
    const asked = { ...microsoft.asked };
    for (const email of [copied, filed]) {
      assert.deepEqual(await claude.keep({ email: ref(email), attachment: 'transcript.txt', space: `space:${website}`, name: 'Meeting.txt' }), {
        failed: true,
        text: `That email is on the never-read list of the user's mailbox ${account.address}. Nothing was kept.`,
      });
    }
    assert.deepEqual([microsoft.asked.attachments, microsoft.asked.fetched], [asked.attachments, asked.fetched], 'no attachment of theirs was asked for');
    assert.deepEqual(await documentsOf(ana), []);
    await close(w);
  });

  test('an empty file, text with a NUL in it, and one larger than Microsoft listed it are refused once fetched', async () => {
    const w = await world();
    const { ana, account, website, ref, claude } = w;
    const email = recording(account, 13, [
      { name: 'empty.txt', content: '' },
      { name: 'nul.txt', content: 'abc\0def' },
      // Microsoft lists it at 2 KB, and it's 1.2 MB.
      { name: 'notes.txt', size: 2048, content: 'Notes.\n'.repeat(179_756) },
    ]);
    const keep = (attachment: string) => claude.keep({ email: ref(email), attachment, space: `space:${website}` });
    const fetched = microsoft.asked.fetched;
    assert.deepEqual(await keep('empty.txt'), { failed: true, text: '"empty.txt" is empty. Nothing was kept.' });
    assert.deepEqual(await keep('nul.txt'), { failed: true, text: '"nul.txt" isn’t plain text in UTF-8, which is all Homing keeps for now. Nothing was kept.' });
    assert.deepEqual(await keep('notes.txt'), { failed: true, text: '"notes.txt" is 1.2 MB, more than Homing keeps as a document, 1 MB. Nothing was kept.' });
    assert.equal(microsoft.asked.fetched, fetched + 3);
    assert.deepEqual(await documentsOf(ana), []);
    await close(w);
  });

  test('a transcript Ana removed doesn’t come back through her assistant', async () => {
    const w = await world();
    const { ana, website, ref, meeting, claude } = w;
    const id = /source:([0-9a-f-]{36})/.exec((await claude.keep({ email: ref(meeting), attachment: 'transcript.txt', space: `space:${website}`, name: 'Arbeidsmøte 13.txt' })).text)![1];
    assert.equal((await ana.browser.json(`/api/sources/${id}/remove`, {})).status, 200);
    const again = await claude.keep({ email: ref(meeting), attachment: 'transcript.txt', space: `space:${website}`, name: 'Arbeidsmøte 13 again.txt' });
    assert.equal(again.failed, true);
    assert.match(again.text, /^The user removed this document on \d{4}-\d{2}-\d{2}\. Only they put it back, in Homing\. Nothing was added\.$/);
    const [row] = await admin`select count(*)::int as kept, count(removed_at)::int as removed from sources where private_to = ${ana.id} and name is not null`;
    assert.deepEqual({ ...row }, { kept: 1, removed: 1 });
    await close(w);
  });

  test('read offers to keep only text attachments, naming three at most', async () => {
    const w = await world();
    const { account, ref, claude } = w;
    const pdf = recording(account, 13, [{ name: 'Board pack.pdf', content: '%PDF-1.7\n' }, { name: 'Budget.xlsx', content: 'PK' }]);
    const read = (await claude.call('read', { ref: ref(pdf) })).text;
    assert.match(read, /Attachments, by name only: "Board pack\.pdf", "Budget\.xlsx"/);
    assert.doesNotMatch(read, /document\.keep|text file/);
    const long = `${'Referat fra styremøtet om lanseringen av den nye nettsiden, '.repeat(2)}uke 49.txt`;
    const many = recording(account, 14, ['a.txt', long, 'c.md', 'd.vtt', 'e.srt', 'f.pdf'].map((name) => ({ name, content: `${name}\n` })));
    assert.match((await claude.call('read', { ref: ref(many) })).text, new RegExp(
      `\\nIts attachments "a\\.txt", "${Array.from(long).slice(0, 80).join('')}…", "c\\.md" and 2 more are text files Homing can keep whole as the user's document`,
    ));
    await close(w);
  });

  test('an email without the attachment asked for names ten of its own at most, each cut short', async () => {
    const w = await world();
    const { account, website, ref, claude } = w;
    const names = Array.from({ length: 12 }, (_, at) => `${'Referat fra styremøtet om lanseringen av den nye nettsiden, '.repeat(2)}${at + 1}.pdf`);
    const email = recording(account, 13, names.map((name) => ({ name, content: '%PDF-1.7\n' })));
    const shown = names.slice(0, 10).map((name) => JSON.stringify(`${Array.from(name).slice(0, 80).join('')}…`));
    assert.deepEqual(await claude.keep({ email: ref(email), attachment: 'transcript.txt', space: `space:${website}` }), {
      failed: true,
      text: `That email has no attachment called "transcript.txt". It has ${shown.join(', ')} and 2 more. Nothing was kept.`,
    });
    await close(w);
  });

  test('a space Ana loses while Homing fetches the file is said as such', async () => {
    const w = await world();
    const { ana, cara, ref, meeting, claude } = w;
    const northwind = await as(cara, async (s) => {
      const space = await createSpace(s, { name: 'Northwind' });
      await addMember(s, space, ana.id);
      return space;
    });
    microsoft.whenFetched(async () => {
      await as(cara, (s) => removeMember(s, northwind, ana.id));
    });
    assert.deepEqual(await claude.keep({ email: ref(meeting), attachment: 'transcript.txt', space: `space:${northwind}`, name: 'Arbeidsmøte 13.txt' }), {
      failed: true,
      text: 'The user can’t open that space any more. Nothing was kept.',
    });
    assert.deepEqual(await documentsOf(ana), []);
    await close(w);
  });

  test('a PDF, a file over 1 MB, two of one name, one in the text, an attached email, a link and text that isn’t UTF-8 are each refused, and nothing is kept', async () => {
    const w = await world();
    const { ana, account, website, ref, claude } = w;
    const board = microsoft.deliver(account, {
      from: { name: 'Gunnar Lie', address: 'gunnar@northwind.test' },
      to: [{ name: account.name, address: account.address }],
      subject: 'Board pack and notes',
      html: '<p>Attached.</p>',
      at: new Date('2026-12-02T09:00:00Z'),
      attachments: [
        { name: 'Board pack.pdf', content: '%PDF-1.7\n' },
        { name: 'Full recording.txt', size: 3_355_000 },
        { name: 'minutes.txt', content: 'Minutes, first draft.' },
        { name: 'minutes.txt', content: 'Minutes, second draft.' },
        { name: 'notes.txt', inline: true, content: 'Inline notes.' },
        { name: 'Referat.txt', kind: 'item' },
        { name: 'Notater.md', kind: 'reference' },
        { name: 'utf16.txt', content: new Uint8Array(Buffer.from('﻿Møtenotater', 'utf16le')) },
      ],
    });
    const keep = (attachment: string) => claude.keep({ email: ref(board), attachment, space: `space:${website}` });
    const before = { ...microsoft.asked };
    // A PDF by its name, before Microsoft is asked anything.
    assert.deepEqual(await keep('Board pack.pdf'), { failed: true, text: 'Homing keeps only text attachments for now: .txt, .md, .vtt and .srt files. Nothing was kept.' });
    assert.equal(microsoft.asked.graph, before.graph);
    // Over 1 MB, by the size Microsoft lists, never fetched.
    assert.deepEqual(await keep('Full recording.txt'), { failed: true, text: '"Full recording.txt" is 3.2 MB, more than Homing keeps as a document, 1 MB. Nothing was kept.' });
    assert.deepEqual(await keep('minutes.txt'), { failed: true, text: 'That email has 2 attachments called "minutes.txt", so Homing can’t tell which. The user can add the right one in Homing. Nothing was kept.' });
    // An image's or a file's place in the text isn't an attachment `read` names.
    const named = '"Board pack.pdf", "Full recording.txt", "minutes.txt", "minutes.txt", "Referat.txt", "Notater.md" and "utf16.txt"';
    assert.deepEqual(await keep('notes.txt'), { failed: true, text: `That email has no attachment called "notes.txt". It has ${named}. Nothing was kept.` });
    for (const attachment of ['Referat.txt', 'Notater.md']) {
      assert.deepEqual(await keep(attachment), { failed: true, text: `"${attachment}" isn’t a file: it’s another email, or a link to a file kept elsewhere. Nothing was kept.` });
    }
    assert.equal(microsoft.asked.fetched, before.fetched, 'none of those was fetched');
    assert.deepEqual(await keep('utf16.txt'), { failed: true, text: '"utf16.txt" isn’t plain text in UTF-8, which is all Homing keeps for now. Nothing was kept.' });
    assert.equal(microsoft.asked.fetched, before.fetched + 1);
    assert.deepEqual(await documentsOf(ana), []);
    await close(w);
  });

  test('a connection that needs Ana to sign in again says so, to her assistant', async () => {
    const w = await world();
    const { acme, account, website, ref, meeting, claude } = w;
    microsoft.refuse(account);
    microsoft.expireAccess();
    const signIn = new URL(`/spaces/${acme}/connections`, homing.url).toString();
    for (let tries = 0; tries < 2; tries++) {
      assert.deepEqual(await claude.keep({ email: ref(meeting), attachment: 'transcript.txt', space: `space:${website}`, name: 'Arbeidsmøte 13.txt' }), {
        failed: true,
        text: `The user's mailbox ${account.address} needs them to sign in to Microsoft again in Homing, at ${signIn}, before Homing can read it. Nothing was kept.`,
      });
    }
    microsoft.allow(account);
    await close(w);
  });
});

describe('nobody keeps anything from someone else’s mail', () => {
  test('Cara, with Ana’s email’s reference, gets the answer for one that doesn’t exist, and Microsoft isn’t asked', async () => {
    const w = await world();
    const { ana, cara, website, ref, meeting, carasClaude } = w;
    const graph = microsoft.asked.graph;
    const hers = await carasClaude.keep({ email: ref(meeting), attachment: 'transcript.txt', space: `space:${website}`, name: 'Arbeidsmøte 13.txt' });
    const nobodys = await carasClaude.keep({ email: `microsoft:${crypto.randomUUID()}:${meeting}`, attachment: 'transcript.txt', space: `space:${website}`, name: 'Arbeidsmøte 13.txt' });
    assert.deepEqual(hers, { failed: true, text: 'There is no email with that reference that you can see. Nothing was kept.' });
    assert.deepEqual(hers, nobodys);
    assert.equal(microsoft.asked.graph, graph, 'Microsoft wasn’t asked anything');
    assert.deepEqual([await documentsOf(ana), await documentsOf(cara)], [[], []]);
    await close(w);
  });

  test('Ben, at Beta, with his own mailbox connected, can’t keep from Ana’s', async () => {
    const w = await world();
    const { ana, ref, meeting } = w;
    const ben = await member(homing.url, 'Ben');
    const beta = await as(ben, (s) => createSpace(s, { name: 'Beta' }));
    const benAccount = work('Ben', 'beta.test');
    await signIn(ben, beta, benAccount);
    const bens = recording(benAccount, 15);
    const claude = await assistantOf(ben);
    const graph = microsoft.asked.graph;
    const tried = await claude.keep({ email: ref(meeting), attachment: 'transcript.txt', space: `space:${beta}`, name: 'Arbeidsmøte 13.txt' });
    assert.deepEqual(tried, { failed: true, text: 'There is no email with that reference that you can see. Nothing was kept.' });
    assert.equal(microsoft.asked.graph, graph, 'Microsoft wasn’t asked anything');
    // Nor by naming Ana's space, which he can't open.
    assert.equal((await claude.keep({ email: ref(meeting), attachment: 'transcript.txt', space: `space:${w.website}` })).failed, true);
    assert.deepEqual(await documentsOf(ana), []);
    // His own recording he keeps, in his own space.
    const [{ id: place }] = await admin<{ id: string }[]>`select p.id from places p join connections c on c.id = p.connection_id where c.person_id = ${ben.id} and p.kind = 'mailbox'`;
    assert.match((await claude.keep({ email: `microsoft:${place}:${bens}`, attachment: 'transcript.txt', space: `space:${beta}`, name: 'Arbeidsmøte 15.txt' })).text, /^Kept "Arbeidsmøte 15\.txt" in Beta as source:/);
    await claude.close();
    await close(w);
  });

  test('act’s description stays within 4,096 characters, with document.keep in its schema', async () => {
    const w = await world();
    const { tools } = await w.claude.client.listTools();
    const act = tools.find((tool) => tool.name === 'act')!;
    assert.ok((act.description ?? '').length <= 4096, `${act.description?.length} characters`);
    assert.ok((act.inputSchema.properties as { action: { enum: string[] } }).action.enum.includes('document.keep'));
    await close(w);
  });
});
