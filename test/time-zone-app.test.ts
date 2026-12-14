// Issue #184: every time Homing shows an assistant is in the user's own time zone (spec §10). Ana
// opens Homing in Oslo, so her assistant gets every day and time in Europe/Oslo, named once at the
// top of each answer that has any, and an event's own time zone only where it differs. A
// conversation that touches every tool, from reading her week and keeping what Gunnar wrote to
// moving a meeting, finding free time, reading a message in her chat, a file in her repository and
// her mailbox in order, never shows her a time in UTC. Cara is her colleague in Acme; Gunnar works
// for Northwind, outside it. Microsoft, Slack and GitHub are stand-ins that keep their side of the
// rules.

import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { authDatabaseUrl } from '../src/db.ts';
import { startServer, type Homing } from '../src/server.ts';
import { addMember, createSpace } from '../src/spaces.ts';
import { telling, when } from '../src/times.ts';
import { Assistant, testAssistants } from './assistant.ts';
import { GitHubStandIn } from './github.ts';
import { admin, as, db, member, type Member, startConnecting } from './helpers.ts';
import { MicrosoftStandIn, type Account } from './microsoft.ts';
import { setUpSlack, SlackStandIn } from './slack.ts';
import { inTestDatabase } from './reset.ts';

let microsoft: MicrosoftStandIn;
let slack: SlackStandIn;
let github: GitHubStandIn;
let homing: Homing;
let n = 0;

before(async () => {
  microsoft = await new MicrosoftStandIn().start();
  slack = await new SlackStandIn().start();
  github = await new GitHubStandIn().start();
  homing = await startServer(db, { port: 0, host: '127.0.0.1', authDatabase: inTestDatabase(authDatabaseUrl), microsoft: microsoft.settings(), slackSite: slack.url, github: github.settings(), ...testAssistants });
});

after(async () => {
  await homing.close();
  await microsoft.close();
  await slack.close();
  await github.close();
});

/** A work account in Acme's directory, a new one each time so tests don't share connections. */
const work = (who: string): Account => ({ tenant: '7d2b1c9e-0000-4000-8000-0000000ac3e0', oid: crypto.randomUUID(), address: `${who.toLowerCase()}.${++n}@acme.test`, name: `${who} Berg` });

/** Someone connects an account in a space through Microsoft's page, then lets Homing act for them, which brings its calendar. */
async function connect(who: Member, space: string, account: Account): Promise<string> {
  const back = async (body: Record<string, unknown>) => {
    const started = await startConnecting(who, 'microsoft-365', space, body);
    assert.equal(started.status, 200, JSON.stringify(started.body));
    const callback = new URL(microsoft.signIn(started.body.url as string, account));
    return (await who.browser.fetch(callback.pathname + callback.search)).headers.get('location');
  };
  assert.equal(await back({}), `/spaces/${space}/connections?connection=connected`);
  const [{ id }] = await admin<{ id: string }[]>`select id from connections where person_id = ${who.id} and account = ${account.oid} and revoked_at is null`;
  assert.equal(await back({ again: id, act: true }), `/connections/${id}?connection=connected`);
  return id;
}

const at = (when: string) => new Date(`${when}Z`);
const gunnar = { name: 'Gunnar Lie', address: 'gunnar@northwind.test' };
const oslo = "Days and times here are in Europe/Oslo, the user's own time zone, as Homing last saw it in the app.";

test('a conversation that touches every tool tells Ana’s assistant every day and time in Europe/Oslo, named once at the top, and none in UTC', async () => {
  const [ana, cara] = [await member(homing.url, 'Ana'), await member(homing.url, 'Cara')];
  const acme = await as(ana, async (s) => {
    const acme = await createSpace(s, { name: 'Acme' });
    await addMember(s, acme, cara.id);
    return acme;
  });
  // Ana opens Homing in Oslo, an hour ahead of UTC in January.
  assert.equal((await ana.browser.json('/api/me/time-zone', { timeZone: 'Europe/Oslo' })).status, 200);
  const account = work('Ana');
  const colleague = work('Cara');
  const connection = await connect(ana, acme, account);
  const places = Object.fromEntries((await admin<{ kind: string; id: string }[]>`select kind, id from places where connection_id = ${connection} and removed_at is null`).map((place) => [place.kind, place.id]));
  const me = { name: account.name, address: account.address };
  // Gunnar's budget review on Tuesday 5 January at 10:00 UTC, in W. Europe, which tells time as Oslo does, and his email before it, at 09:12 UTC on 1 December.
  const review = microsoft.schedule(account, { subject: 'Northwind budget review', start: at('2027-01-05T10:00:00'), end: at('2027-01-05T11:00:00'), organizer: gunnar, attendees: [{ ...me, answer: 'none' }] });
  const late = microsoft.deliver(account, {
    from: gunnar,
    to: [me],
    subject: 'Northwind budget, the numbers',
    html: '<p>Before our meeting: the budget is NOK 2 million.</p>',
    at: at('2026-12-01T09:12:00'),
    attachments: [{ name: 'transcript.txt', content: 'Gunnar: the budget is NOK 2 million.\nAna: Agreed.\n' }],
  });
  microsoft.schedule(colleague, { subject: 'Dentist', start: at('2027-01-12T08:00:00'), end: at('2027-01-12T09:00:00'), organizer: { name: colleague.name, address: colleague.address } });

  const assistant = new Assistant(homing.url);
  await assistant.connect(ana.browser);
  const claude = await assistant.open();
  const answers: { asked: string; text: string }[] = [];
  /** One call of the conversation, which must work, kept for the end. */
  const ask = async (tool: string, args: Record<string, unknown>) => {
    const { text, failed } = await claude.answer(tool, args);
    const asked = `${tool} ${JSON.stringify(args)}`;
    assert.ok(!failed, `${asked}\n${text}`);
    answers.push({ asked, text });
    return text;
  };
  const act = (action: string, input: Record<string, unknown>) => ask('act', { action, input });
  const ref = (kind: 'mailbox' | 'calendar', id: string) => `microsoft:${places[kind]}:${id}`;
  const idIn = (text: string, kind: string) => new RegExp(`${kind}:([0-9a-f-]{36})`).exec(text)?.[1];
  const eventIn = (text: string) => new RegExp(`microsoft:${places.calendar}:([A-Za-z0-9_=-]+)`).exec(text)?.[1];

  // Her week, by words and by days, and the meeting and the email themselves.
  await ask('context', { request: 'Where does the Northwind budget stand?' });
  const found = await ask('search', { query: 'Northwind budget' });
  assert.ok(found.includes(', 2026-12-01 10:12, subject "Northwind budget, the numbers"') && found.includes(', 2027-01-05 11:00, subject "Northwind budget review"'), found);
  const tuesday = await ask('search', { from: '2027-01-05' });
  assert.ok(tuesday.includes('- 2027-01-05 11:00 to 12:00: "Northwind budget review"'), tuesday);
  const meeting = await ask('read', { ref: ref('calendar', review) });
  assert.match(meeting, /^Starts: 2027-01-05 11:00$/m);
  assert.doesNotMatch(meeting, /Its own time zone/);
  assert.match(await ask('read', { ref: ref('mailbox', late) }), /^Date: 2026-12-01 10:12$/m);

  // What Gunnar wrote is kept with its source, which outlives the answer, so it keeps its time in UTC, named beside it.
  const kept = await ask('remember', { space: `space:${acme}`, page: 'Northwind budget', text: 'The 2027 budget is NOK 2 million.', sources: [{ reference: ref('mailbox', late), excerpt: 'the budget is NOK 2 million' }] });
  const item = await ask('read', { ref: `item:${idIn(kept, 'item')}` });
  assert.ok(item.includes('Date: 2026-12-01 09:12 UTC'), item);
  await ask('read', { ref: `page:${idIn(item, 'page')}` });
  const task = idIn(await ask('remember', { space: `space:${acme}`, task: { title: 'Send Gunnar the signed budget', due: '2027-01-08' } }), 'task');
  await ask('remember', { task: { ref: `task:${task}`, done: true } });
  await ask('read', { ref: `task:${task}` });

  // Her calendar: a block of her own at once, moved and deleted; an invitation and an answer that wait; and free time.
  const made = await act('calendar.create', { subject: 'Focus', start: '2027-01-11T09:00:00+01:00', end: '2027-01-11T11:00:00+01:00', timeZone: 'Europe/Oslo' });
  assert.ok(made.includes('Made "Focus", 2027-01-11 09:00 to 11:00 at once'), made);
  const focus = ref('calendar', eventIn(made)!);
  assert.ok((await act('calendar.update', { event: focus, start: '2027-01-11T14:00:00+01:00', end: '2027-01-11T16:00:00+01:00' })).includes('Changed "Focus", 2027-01-11 14:00 to 16:00 at once'));
  const invitation = await act('calendar.create', { subject: 'Budget workshop', start: '2027-01-12T09:00:00+01:00', end: '2027-01-12T10:00:00+01:00', timeZone: 'Europe/Oslo', attendees: [colleague.address] });
  assert.ok(invitation.includes('for "Budget workshop", 2027-01-12 09:00 to 10:00.'), invitation);
  assert.ok((await act('calendar.respond', { event: ref('calendar', review), answer: 'tentative' })).includes('for "Northwind budget review", 2027-01-05 11:00 to 12:00'));
  const free = await act('calendar.free', { people: [colleague.address], from: '2027-01-12', until: '2027-01-12' });
  assert.ok(free.includes('# When they\'re busy, on 2027-01-12') && free.includes(`- <${colleague.address}>: busy 2027-01-12 09:00 to 10:00.`), free);
  await ask('read', { ref: `proposal:${idIn(invitation, 'proposal')}` });
  assert.ok((await act('calendar.cancel', { event: focus })).includes('Deleted "Focus", 2027-01-11 14:00 to 16:00 at once'));

  // Her chat: Cara's message in the launch channel at 08:30 UTC, 09:30 in Oslo, and Ana's reply an hour later.
  const workspace = slack.workspace(`acme${n}`);
  const [inSlack, caraInSlack] = [slack.person(workspace, 'Ana Berg'), slack.person(workspace, 'Cara Lund')];
  const launch = slack.channel(workspace, 'acme-launch', [inSlack, caraInSlack], { private: true });
  const said = slack.post(launch, { user: caraInSlack, text: 'The review is at eleven.', at: at('2027-01-04T08:30:00') });
  slack.post(launch, { user: inSlack, text: 'See you there.', thread: said, at: at('2027-01-04T09:30:00') });
  const started = await setUpSlack(slack, ana.browser, acme, workspace);
  const callback = new URL(slack.signIn(started.url, inSlack));
  assert.equal((await ana.browser.fetch(callback.pathname + callback.search)).headers.get('location'), `/spaces/${acme}/connections?connection=connected`);
  const [{ id: chat }] = await admin<{ id: string }[]>`select p.id from places p join connections c on c.id = p.connection_id where c.person_id = ${ana.id} and c.provider = 'slack' and p.removed_at is null`;
  const message = await ask('read', { ref: `slack:${chat}:${launch}/${said}` });
  assert.ok(message.includes('Date: 2027-01-04 09:30\n') && message.includes('- 2027-01-04 10:30, from "Ana Berg": "See you there."'), message);

  // Her repository: the budget notes, committed at 13:02 UTC on 4 December, 14:02 in Oslo.
  const onGitHub = github.account('Ana');
  const notes = github.repository(`acme-${n}`, 'notes', [onGitHub]);
  github.commit(notes, { 'budget.md': '# Budget\n\nNOK 2 million.\n' }, { at: at('2026-12-04T13:02:00') });
  github.install(`acme-${n}`, [notes]);
  const signIn = await startConnecting(ana, 'github', acme);
  const back = new URL(github.signIn(signIn.body.url as string, onGitHub));
  const landed = (await ana.browser.fetch(back.pathname + back.search)).headers.get('location');
  const [{ id: viaGitHub }] = await admin<{ id: string }[]>`select id from connections where person_id = ${ana.id} and provider = 'github' and revoked_at is null`;
  assert.equal(landed, `/connections/${viaGitHub}?connection=connected&choose=${acme}`);
  const added = await ana.browser.json(`/api/spaces/${acme}/connections/${viaGitHub}/repository`, { resource: String(notes.id) });
  assert.equal(added.status, 200, JSON.stringify(added.body));
  const file = await ask('read', { ref: `github:${added.body.id}:budget.md` });
  assert.ok(file.includes('\nCommitted, the newest on the default branch: 2026-12-04 14:02\n'), file);

  // Her mail: a reply that waits, withdrawn; marking; reading in order from a Monday, as her day has it; a look at one subject; a transcript kept.
  const reply = idIn(await act('mail.reply', { email: ref('mailbox', late), text: 'Thanks, see you at eleven.' }), 'proposal');
  await act('proposal.withdraw', { proposal: `proposal:${reply}` });
  await act('mail.mark', { emails: [ref('mailbox', late)], read: true });
  const stretch = await act('mailbox.list', { begin: '2026-11-30' });
  assert.ok(stretch.includes('Reading began from 2026-11-30 and has reached 2026-11-30 00:00.') && stretch.includes('- arrived 2026-12-01 10:12 from "Gunnar Lie"'), stretch);
  await act('mailbox.list', { about: 'Northwind budget' });
  const transcript = await act('document.keep', { email: ref('mailbox', late), attachment: 'transcript.txt', space: `space:${acme}`, name: 'Budget meeting.txt' });
  await ask('read', { ref: `source:${idIn(transcript, 'source')}` });
  const context = await ask('context', { request: 'Where does the Northwind budget stand?', space: `space:${acme}` });
  assert.ok(context.includes('in order began from 2026-11-30 and has reached'), context);

  // Not one answer shows a time in UTC, but for what a source kept, which names it beside its time,
  // and each that tells a time names Oslo once, at its top.
  assert.ok(answers.length > 25, `${answers.length} answers`);
  for (const { asked, text } of answers) {
    const told = text.replace(/Date: \d{4}-\d\d-\d\d \d\d:\d\d UTC/g, '');
    assert.doesNotMatch(told, /UTC/, `${asked}\n${text}`);
    if (/\d{4}-\d\d-\d\d \d\d:\d\d/.test(told)) assert.ok(text.startsWith(`${oslo}\n\n`), `${asked}\n${text}`);
    assert.ok(text.split(oslo).length <= 2, `${asked}\n${text}`);
  }
  await claude.close();
});

test('what a source keeps doesn’t change with the time zone it’s kept in, so the same email kept again is one source', async () => {
  const ana = await member(homing.url, 'Ana');
  const acme = await as(ana, (s) => createSpace(s, { name: 'Acme' }));
  const account = work('Ana');
  const connection = await connect(ana, acme, account);
  const [{ id: mailbox }] = await admin<{ id: string }[]>`select id from places where connection_id = ${connection} and kind = 'mailbox' and removed_at is null`;
  const email = microsoft.deliver(account, { from: gunnar, to: [{ name: account.name, address: account.address }], subject: 'Northwind budget', html: '<p>The budget is NOK 2 million.</p>', at: at('2026-12-01T09:12:00') });
  const assistant = new Assistant(homing.url);
  await assistant.connect(ana.browser);
  const claude = await assistant.open();
  const keep = (text: string) => claude.answer('remember', { space: `space:${acme}`, page: 'Northwind budget', text, sources: [{ reference: `microsoft:${mailbox}:${email}`, excerpt: 'The budget is NOK 2 million' }] });
  // Kept before Homing knew her time zone, and again from Oslo.
  assert.ok(!(await keep('The 2027 budget is NOK 2 million.')).failed);
  assert.equal((await ana.browser.json('/api/me/time-zone', { timeZone: 'Europe/Oslo' })).status, 200);
  assert.ok(!(await keep('Northwind agreed the budget.')).failed);
  const sources = await admin<{ excerpt: string }[]>`select excerpt from sources where reference = ${`microsoft:${mailbox}:${email}`}`;
  assert.deepEqual(sources.map((source) => source.excerpt.split('\n')[1]), ['Date: 2026-12-01 09:12 UTC']);
  await claude.close();
});

test('outside an answer, a time names UTC, and inside one it’s in the answer’s time zone, named once at its top', async () => {
  const moment = at('2026-12-08T09:00:30');
  assert.deepEqual([when(moment), when(moment, 'second'), when(moment, 'day'), when(moment, 'iso')], ['2026-12-08 09:00 UTC', '2026-12-08 09:00:30 UTC', '2026-12-08 UTC', '2026-12-08T09:00:30Z']);
  const { answer, told } = await telling({ zone: 'Europe/Oslo', zoneFrom: 'stored' }, async () => [when(moment), when(moment, 'second'), when(moment, 'day'), when(moment, 'iso')]);
  assert.deepEqual([answer, told], [['2026-12-08 10:00', '2026-12-08 10:00:30', '2026-12-08', '2026-12-08T10:00:30+01:00'], true]);
});
