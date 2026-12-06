// Several items replaced with one (spec §3, §10). Ana's assistant learned years of her work mailbox
// into Acme, and in the review once reading reached today, it replaces the items that tell one old
// story with one, on her private side. They leave the page, everyday context and the search for
// what is current, and stay in the new item's history, readable by their references, with what
// they rested on carried over. Only what is wholly hers on one page, and that an assistant may
// replace, is replaced so; otherwise nothing changes, and Homing says which and why. Cara is her
// colleague in Acme, and Ben works for Beta: neither learns anything of it. Microsoft is a stand-in.

import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { strFromU8, unzipSync } from 'fflate';
import { authDatabaseUrl } from '../src/db.ts';
import { bundleManifest } from '../src/export.ts';
import { addRule } from '../src/guidance.ts';
import { addSource, createPage, foldItems, search, supersedeItem, writeItem } from '../src/knowledge.ts';
import { startServer, type Homing } from '../src/server.ts';
import { addMember, createSpace } from '../src/spaces.ts';
import { Assistant, assistants, testAssistants } from './assistant.ts';
import { admin, as, db, importAgain, importInto, member, refused, share, until, type Member } from './helpers.ts';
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

async function assistantOf(who: Member, document = assistants.claude): Promise<Session> {
  const assistant = new Assistant(homing.url, document);
  await assistant.connect(who.browser);
  return assistant.open();
}

/** Ana and Cara in Acme, Ana's work mailbox connected there only for her, Ben in Beta, and their assistants. */
async function world() {
  const [ana, cara, ben] = [await member(homing.url, 'Ana'), await member(homing.url, 'Cara'), await member(homing.url, 'Ben')];
  const acme = await as({ ...ana, direct: true }, async (s) => {
    const acme = await createSpace(s, { name: 'Acme' });
    await addMember(s, acme, cara.id);
    return acme;
  });
  const beta = await as({ ...ben, direct: true }, (s) => createSpace(s, { name: 'Beta' }));
  const account: Account = { tenant: '7d2b1c9e-0000-4000-8000-0000000ac3e0', oid: crypto.randomUUID(), address: `ana.${++n}@acme.test`, name: 'Ana Berg' };
  const started = await ana.browser.json(`/api/spaces/${acme}/connections/microsoft`, {});
  const callback = new URL(microsoft.signIn(started.body.url as string, account));
  await ana.browser.fetch(callback.pathname + callback.search);
  const [{ place }] = await admin<{ place: string }[]>`select p.id as place from places p join connections c on c.id = p.connection_id where c.person_id = ${ana.id}`;
  return { ana, cara, ben, acme, beta, account, place, claude: await assistantOf(ana) };
}

const day = 24 * 60 * 60_000;
const today = () => new Date().toISOString().slice(0, 10);
const outcome = (answer: { text: string; failed: boolean }) => [answer.failed, answer.text];
const savedAs = (answer: { text: string; failed: boolean }) => {
  assert.ok(!answer.failed, answer.text);
  return /as item:([0-9a-f-]{36})/.exec(answer.text)![1];
};
/** The items on a page as Ana's assistant reads it, in order. */
const itemsOn = async (claude: Session, page: string) =>
  (await claude.call('read', { ref: `page:${page}` })).text.split('\n').filter((line) => line.startsWith('- ')).map((line) => /item:([0-9a-f-]{36})/.exec(line)![1]);
const pageOf = async (item: string) => (await admin<{ page: string }[]>`select page_id as page from content where id = ${item}`)[0].page;
/** Every row on a page, as the database keeps it, to show what didn't change. */
const rowsOn = (page: string) => admin`select id, kind, body, supersedes, folded_into from content where page_id = ${page} order by created_at, id`;

test('an assistant replaces several of its own items on a page with one, which stands where the first stood and keeps them in its history', async () => {
  const { ana, acme, claude } = await world();
  const write = async (text: string) => savedAs(await claude.call('remember', { space: `space:${acme}`, page: 'Northwind', text }));
  const kickoff = await write('In March 2022 Northwind asked Acme to rebuild its booking site.');
  const pilot = await write('The pilot went live in Bergen in June 2022.');
  const contract = await write('The contract runs to 31 December 2027, with three months’ notice (agreed with Gunnar Lie, 12 February 2022).');
  const rollout = await write('The rollout reached every Northwind office in October 2022.');
  const page = await pageOf(kickoff);

  // Named in any order, and one of them twice, which is once.
  const story = 'Northwind asked Acme to rebuild its booking site in March 2022. It went live in Bergen in June, and in every office by October.';
  const joined = await claude.call('remember', { replaces: [`item:${pilot}`, `item:${kickoff}`, `item:${rollout}`, `item:${pilot}`], text: story });
  const told = savedAs(joined);
  assert.equal(joined.text, `Saved as item:${told}. item:${pilot}, item:${kickoff} and item:${rollout} are kept as what used to be true, in its history. It's in Acme (space:${acme}), where that item is.`);

  // The page shows it where the first of them stood, beside what may still hold.
  assert.deepEqual(await itemsOn(claude, page), [told, contract]);
  const read = (await claude.call('read', { ref: `item:${told}` })).text;
  assert.ok(read.startsWith(`${story}\n\nitem:${told} on page:${page}, private. Written by Ana through Claude on ${today()}.\nIt replaced 3 items with one: item:${kickoff}, item:${pilot} and item:${rollout}.\n`), read);
  assert.ok(read.endsWith([
    '## What it replaced',
    `- "In March 2022 Northwind asked Acme to rebuild its booking site.", by Ana through Claude, until ${today()} (item:${kickoff})`,
    `- "The pilot went live in Bergen in June 2022.", by Ana through Claude, until ${today()} (item:${pilot})`,
    `- "The rollout reached every Northwind office in October 2022.", by Ana through Claude, until ${today()} (item:${rollout})`,
  ].join('\n')), read);
  // Each stays readable by its reference, saying what replaced it, as a replaced item does.
  for (const old of [kickoff, pilot, rollout]) {
    assert.match((await claude.call('read', { ref: `item:${old}` })).text, new RegExp(`\\nNo longer true since ${today()}: replaced by item:${told}\\.$`));
  }

  // Search finds them as no longer true, and context and the search for what is current leave them out.
  const found = (await claude.call('search', { query: 'Northwind Bergen booking office', known: true })).text.split('\n');
  const line = (item: string) => found.find((one) => one.includes(`item:${item}`)) ?? '';
  assert.doesNotMatch(line(told), /No longer true/);
  for (const old of [kickoff, pilot, rollout]) assert.match(line(old), /\. No longer true\.$/, old);
  const context = (await claude.call('context', { request: 'Northwind booking site Bergen office', space: `space:${acme}` })).text;
  assert.ok(context.includes(`item:${told}`), context);
  for (const old of [kickoff, pilot, rollout]) assert.ok(!context.includes(old), context);

  // In the app, its history shows every one of them, and what changed shows it once.
  const shown = (await ana.browser.json(`/api/pages/${page}`)).body.items;
  assert.deepEqual(shown.map((item: { id: string }) => item.id), [told, contract]);
  assert.deepEqual([shown[0].replaced.text, shown[0].joined.map((one: { text: string }) => one.text)], [
    'In March 2022 Northwind asked Acme to rebuild its booking site.',
    ['The pilot went live in Bergen in June 2022.', 'The rollout reached every Northwind office in October 2022.'],
  ]);
  assert.deepEqual(shown[1].joined, []);
  const changes = (await ana.browser.json('/api/changes')).body.changes.filter((change: { pageId: string }) => change.pageId === page);
  assert.deepEqual(changes.map((change: { itemId: string; kind: string }) => [change.itemId, change.kind]), [[told, 'updated'], [contract, 'added']]);

  // Nothing is deleted: each is kept as it was, and each but the first is removed by a mark that names the new one.
  const rows = await admin`select id, body from content where id in ${admin([kickoff, pilot, rollout])} order by created_at`;
  assert.deepEqual(rows.map((row) => row.body), ['In March 2022 Northwind asked Acme to rebuild its booking site.', 'The pilot went live in Bergen in June 2022.', 'The rollout reached every Northwind office in October 2022.']);
  const marks = await admin`select supersedes, private_to, body from content where folded_into = ${told} order by created_at`;
  assert.deepEqual(marks.map((mark) => [mark.supersedes, mark.privateTo, mark.body]).sort(), [[pilot, ana.id, ''], [rollout, ana.id, '']].sort());

  // What it replaced can't be changed or replaced again, by one or with others.
  const pointed = `That item is no longer current. It was replaced by item:${told}.`;
  assert.deepEqual(outcome(await claude.call('remember', { updates: `item:${pilot}`, text: 'The pilot went live in Bergen on 1 June 2022.' })), [true, pointed]);
  assert.deepEqual(outcome(await claude.call('remember', { replaces: `item:${rollout}`, text: 'The rollout ended in October 2022.' })), [true, pointed]);
  const again = await claude.call('remember', { replaces: [`item:${contract}`, `item:${kickoff}`], text: 'Northwind’s booking site.' });
  assert.deepEqual([again.failed, again.text], [true, `item:${kickoff} is no longer current. It was replaced by item:${told}. Nothing was changed.`]);

  // One item named twice is one replaced, as on its own.
  const once = await claude.call('remember', { replaces: [`item:${told}`, `item:${told}`], text: `${story} The site has run since.` });
  assert.equal(once.text, `Saved as item:${savedAs(once)}. item:${told} is kept as what used to be true. It's in Acme (space:${acme}), where that item is.`);
  await claude.close();
});

test('the item that replaced several is replaced with others in turn, and each keeps what it replaced', async () => {
  const { ana, acme, claude } = await world();
  // What each said, by its reference.
  const said = new Map<string, string>();
  const saved = (text: string, answer: { text: string; failed: boolean }) => {
    const item = savedAs(answer);
    said.set(item, text);
    return item;
  };
  const write = async (text: string) => saved(text, await claude.call('remember', { space: `space:${acme}`, page: 'Northwind', text }));
  const fold = async (items: string[], text: string) => saved(text, await claude.call('remember', { replaces: items.map((item) => `item:${item}`), text }));
  // What stands first on the page is written first.
  const client = await write('Northwind has been Acme’s client since 2015.');
  const [asked, won, pilot] = [await write('Northwind asked for a new booking site in March 2022.'), await write('Acme won the tender in April 2022.'), await write('The pilot went live in Bergen in June 2022.')];
  const page = await pageOf(client);
  const tender = await fold([asked, won], 'Acme won Northwind’s tender for a new booking site in spring 2022.');
  const booking = await fold([tender, pilot], 'Acme won Northwind’s tender for a new booking site in spring 2022, and its pilot went live in Bergen that June.');
  // The client item stood first, so the newest stands in its place, and the one before it is removed.
  const text = 'Northwind has been Acme’s client since 2015. Acme built its booking site in 2022.';
  const latest = await fold([booking, client], text);

  // Each says what it replaced, and each it replaced says what replaced it.
  const replaced: [string, string[]][] = [[tender, [asked, won]], [booking, [tender, pilot]], [latest, [client, booking]]];
  for (const [item, those] of replaced) {
    const read = (await claude.call('read', { ref: `item:${item}` })).text;
    assert.ok(read.includes(`\nIt replaced 2 items with one: item:${those[0]} and item:${those[1]}.\n`), read);
    const listed = read.split('\n## What it replaced\n')[1].split('\n').filter((line) => line.startsWith('- '));
    assert.deepEqual(listed.map((line) => /\(item:([0-9a-f-]{36})\)$/.exec(line)![1]), those, read);
    for (const old of those) {
      assert.match((await claude.call('read', { ref: `item:${old}` })).text, new RegExp(`\\nNo longer true since ${today()}: replaced by item:${item}\\.(\\n|$)`), old);
    }
  }

  // Only the newest is current: on the page, in the search for what is current, and in what changed.
  assert.deepEqual(await itemsOn(claude, page), [latest]);
  const hits = await as({ person: ana.id, agent: 'Claude' }, (s) => search(s, 'Northwind booking site Bergen tender client', { current: true }));
  const all = [client, asked, won, pilot, tender, booking, latest];
  assert.deepEqual(hits.filter((hit) => all.includes(hit.id)).map((hit) => hit.id), [latest]);
  const changes = (await ana.browser.json('/api/changes')).body.changes.filter((change: { pageId: string }) => change.pageId === page);
  assert.deepEqual(changes.map((change: { itemId: string }) => change.itemId), [latest]);

  // Nothing is deleted: every earlier item is kept as it was, each removed by a mark that names what replaced it.
  const rows = await admin`select id, body from content where id in ${admin(all)}`;
  assert.deepEqual(new Map(rows.map((row) => [row.id, row.body])), said);
  const marks = await admin`select supersedes, folded_into from content where page_id = ${page} and kind = 'removed' order by created_at`;
  assert.deepEqual(marks.map((mark) => [mark.supersedes, mark.foldedInto]), [[won, tender], [pilot, booking], [booking, latest]]);
  await claude.close();
});

test('what each item rested on is carried to the one that replaces them: that it rests on an email Homing read, and what a mailbox stretch already holds', async () => {
  const { acme, account, place, claude } = await world();
  const owner = { name: account.name, address: account.address };
  const gunnar = { name: 'Gunnar Lie', address: 'gunnar@northwind.test' };
  const conversations = [0, 1, 2].map(() => `AAQk${crypto.randomUUID()}=`);
  const emails = [
    'The booking site goes to tender in March 2022.',
    'Acme won the tender for the booking site.',
    'The pilot goes live in Bergen in June 2022.',
  ].map((words, at) => microsoft.deliver(account, { from: gunnar, to: [owner], subject: `Booking site, part ${at + 1}`, html: `<p>${words}</p>`, at: new Date(Date.now() - (400 - at) * day), conversation: conversations[at] }));
  const write = async (text: string, email: number) =>
    savedAs(await claude.call('remember', { space: `space:${acme}`, page: 'Northwind', text, sources: [{ reference: `microsoft:${place}:${emails[email]}` }] }));
  const tender = await write('Northwind put its booking site to tender in March 2022.', 0);
  const won = await write('Acme won the tender.', 1);
  const first = await write('A pilot in Bergen was planned for June 2022.', 2);
  const page = await pageOf(tender);
  // An earlier version is all that cites the third email: a newer one written straight to the store doesn't.
  const [{ id: pilot }] = await as({ person: (await admin`select private_to from content where id = ${first}`)[0].privateTo, agent: 'Claude' }, (s) => s.tx<{ id: string }[]>`
    insert into content (page_id, space_id, private_to, kind, body, supersedes)
    select page_id, space_id, private_to, 'text', 'The pilot in Bergen went live in June 2022.', id from content where id = ${first}::uuid
    returning id
  `);
  const story = savedAs(await claude.call('remember', {
    replaces: [`item:${tender}`, `item:${won}`, `item:${pilot}`],
    text: 'Acme won Northwind’s tender for its booking site in 2022, and the pilot went live in Bergen that June.',
  }));

  // It cites every email they rested on, so it says so wherever it's read, as each of them did.
  const cited = await admin`select src.reference from citations ci join sources src on src.id = ci.source_id where ci.content_id = ${story} and src.read_through is not null order by src.created_at`;
  assert.deepEqual(cited.map((row) => row.reference), emails.map((email) => `microsoft:${place}:${email}`));
  const label = "rests on an email Homing read: what was taken from it, not the email's own words";
  const lineOf = (text: string) => text.split('\n').find((one) => one.includes(`item:${story}`)) ?? '';
  assert.ok(lineOf((await claude.call('read', { ref: `page:${page}` })).text).endsWith(`, ${label})`));
  assert.ok((await claude.call('read', { ref: `item:${story}` })).text.includes(`. ${label[0].toUpperCase()}${label.slice(1)}.`));
  assert.ok(lineOf((await claude.call('search', { query: 'Northwind tender pilot Bergen', known: true })).text).endsWith(`, ${label})`));
  assert.ok(lineOf((await claude.call('context', { request: 'Northwind tender pilot Bergen', space: `space:${acme}` })).text).endsWith(`, ${label})`));

  // Reading the mailbox again from then, each conversation shows the new item as already in Homing, and none of the old ones.
  const stretch = (await claude.call('act', { action: 'mailbox.list', input: { begin: new Date(Date.now() - 401 * day).toISOString().slice(0, 10), lines: 10 } })).text;
  const blocks = stretch.split('\n## Conversation ').slice(1);
  assert.equal(blocks.length, 3, stretch);
  for (const block of blocks) {
    assert.ok(block.includes(`Already in Homing from it: item:${story} in Acme, on the page "Northwind" (page:${page})`), block);
    for (const old of [tender, won, first, pilot]) assert.ok(!block.includes(old), block);
  }
  await claude.close();
});

test('only what is wholly the user’s own on one page, and an assistant may replace, is replaced with one; otherwise nothing changes, and Homing says which and why', async () => {
  const { ana, ben, acme, beta, claude } = await world();
  const { page, shared, updated } = await as({ ...ana, direct: true }, async (s) => {
    const page = await createPage(s, { spaceId: acme, title: 'Northwind', shared: true });
    const shared = await writeItem(s, { pageId: page, body: 'Northwind is based in Bergen.', shared: true });
    return { page, shared: shared.id, updated: (await writeItem(s, { pageId: page, body: 'Northwind is Acme’s oldest client.', shared: true })).id };
  });
  const write = async (text: string, on = 'Northwind', sources?: { reference: string; excerpt: string }[]) => savedAs(await claude.call('remember', { space: `space:${acme}`, page: on, text, sources }));
  const own = await write('Northwind’s first site went live in 2019.');
  assert.equal(await pageOf(own), page);
  const elsewhere = await write('Gunnar Lie joined Northwind in 2018.', 'Gunnar Lie');
  // What Ana shared she wrote herself, so her assistant makes her own update of it.
  const update = savedAs(await claude.call('remember', { replaces: `item:${updated}`, text: 'Northwind is Acme’s oldest client, since 2015.' }));
  // Resting on what only Ana sees, it's shared as a copy.
  const copied = await write('Northwind pays within 30 days.', 'Northwind', [{ reference: 'Call with Gunnar', excerpt: 'We pay within 30 days.' }]);
  const copy = await share(ana, copied);
  assert.notEqual(copy, copied);
  const proposed = await write('Northwind’s new site launched in 2023.');
  const proposal = /proposal:([0-9a-f-]{36})/.exec((await claude.call('act', { action: 'knowledge.publish', input: { item: `item:${proposed}` } })).text)![1];
  const [planned, alsoPlanned] = [await write('Northwind hosts the site itself.'), await write('Northwind’s site gets 40,000 visits a month.')];
  const plan = /proposal:([0-9a-f-]{36})/.exec((await claude.call('act', {
    action: 'plan.propose',
    input: { space: `space:${acme}`, changes: [{ action: 'knowledge.publish', input: { item: `item:${planned}` } }, { action: 'knowledge.publish', input: { item: `item:${alsoPlanned}` } }] },
  })).text)![1];
  const hers = await as({ ...ana, direct: true }, async (s) => (await writeItem(s, { pageId: page, body: 'I like working with Northwind.' })).id);
  const rule = await as({ ...ana, direct: true }, async (s) => (await addRule(s, { spaceId: acme, kind: 'preference', body: 'Keep Northwind notes short.' })).id);
  const overview = /item:([0-9a-f-]{36})/.exec((await claude.call('remember', { space: `space:${acme}`, overview: true, text: 'Acme builds sites for Northwind.' })).text)![1];
  const replaced = await write('Northwind’s site runs on WordPress.');
  const replacement = savedAs(await claude.call('remember', { replaces: `item:${replaced}`, text: 'Northwind’s site runs on Next.js.' }));
  const bens = await as({ person: ben.id, agent: 'Claude' }, async (s) => {
    const theirs = await createPage(s, { spaceId: beta, title: 'Beta' });
    return (await writeItem(s, { pageId: theirs, body: 'Beta’s budget is approved.' })).id;
  });
  const before = await rowsOn(page);

  const refusals: [string, string][] = [
    [shared, `item:${shared} is shared, and only what's wholly on the user's private side is replaced with others.`],
    [update, `item:${update} is the user's own update of something shared, and only what's wholly on the user's private side is replaced with others.`],
    [copied, `The user shared item:${copied} as item:${copy}, which stands for it, and only what's wholly on the user's private side is replaced with others.`],
    [proposed, `Sharing item:${proposed} waits for the user (proposal:${proposal}), so it stays as it is until they decide.`],
    [planned, `Sharing item:${planned} waits for the user (proposal:${plan}), so it stays as it is until they decide.`],
    [hers, `The user wrote item:${hers} themselves, so only they replace it. If they asked you to shorten it, use updates on it instead.`],
    [rule, `item:${rule} isn't knowledge, so it isn't replaced with others.`],
    [overview, `item:${overview} is an overview of the space, which stays one short summary.`],
    [replaced, `item:${replaced} is no longer current. It was replaced by item:${replacement}.`],
    [elsewhere, `item:${elsewhere} is on another page than item:${own}, and only items on one page are replaced with one.`],
    // Ben's item, and one that isn't there, get the same answer.
    [bens, `There is no item with the reference item:${bens} that you can see.`],
    [crypto.randomUUID(), ''],
  ];
  for (const [item, why] of refusals) {
    const answer = await claude.call('remember', { replaces: [`item:${own}`, `item:${item}`], text: 'Northwind, in short.' });
    assert.deepEqual([answer.failed, answer.text], [true, `${why || `There is no item with the reference item:${item} that you can see.`} Nothing was changed.`], item);
  }
  // Named first, it's the one refused too.
  const first = await claude.call('remember', { replaces: [`item:${shared}`, `item:${own}`], text: 'Northwind, in short.' });
  assert.equal(first.text, `item:${shared} is shared, and only what's wholly on the user's private side is replaced with others. Nothing was changed.`);
  // Several take the text that replaces them, never edits.
  assert.deepEqual(outcome(await claude.call('remember', { replaces: [`item:${own}`, `item:${copied}`] })), [true, 'Give the text that replaces them all. Nothing was changed.']);
  assert.deepEqual(
    outcome(await claude.call('remember', { replaces: [`item:${own}`, `item:${copied}`], edits: [{ old: '2019', new: '2020' }] })),
    [true, 'Edits change one item. To replace several with one, give the text that replaces them. Nothing was changed.'],
  );
  assert.deepEqual(await rowsOn(page), before);
  // Ben's assistant learns nothing of Ana's either.
  const bensClaude = await assistantOf(ben);
  const tried = await bensClaude.call('remember', { replaces: [`item:${bens}`, `item:${own}`], text: 'Mine now.' });
  assert.deepEqual([tried.failed, tried.text], [true, `There is no item with the reference item:${own} that you can see. Nothing was changed.`]);
  await Promise.all([claude.close(), bensClaude.close()]);
});

/**
 * Runs change in a transaction held open, as Ana's other assistant, until the call waits for it,
 * then lets it finish. Returns the call's answer.
 */
async function meanwhile(who: Member, change: Parameters<typeof as>[1], call: () => Promise<{ text: string; failed: boolean }>) {
  let changed!: () => void, release!: () => void;
  const isChanged = new Promise<void>((resolve) => (changed = resolve));
  const released = new Promise<void>((resolve) => (release = resolve));
  const changing = as({ person: who.id, agent: 'ChatGPT' }, async (s) => {
    await change(s);
    changed();
    await released;
  });
  await isChanged;
  const answer = call();
  try {
    await until(async () => (await admin`select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock' and query like '%from content%for update%'`)[0].n > 0);
  } finally {
    release();
  }
  await changing;
  return answer;
}

test('two assistants replacing the same item at the same moment: one wins, and the other is refused with nothing changed', async () => {
  const { ana, acme, claude } = await world();
  const write = async (text: string) => savedAs(await claude.call('remember', { space: `space:${acme}`, page: 'Northwind', text }));
  const [a, b, c, d, e] = [await write('A.'), await write('B.'), await write('C.'), await write('D.'), await write('E.')];
  const page = await pageOf(a);

  // ChatGPT replaces A and B with one while Claude replaces B and C: Claude's waits, and is refused.
  let chatgpts = '';
  const folded = await meanwhile(ana, async (s) => (chatgpts = (await foldItems(s, [a, b], { body: 'A and B.' })).id), () => claude.call('remember', { replaces: [`item:${b}`, `item:${c}`], text: 'B and C.' }));
  assert.deepEqual([folded.failed, folded.text], [true, `item:${b} is no longer current. It was replaced by item:${chatgpts}. Nothing was changed.`]);
  assert.deepEqual(await itemsOn(claude, page), [chatgpts, c, d, e]);

  // ChatGPT replaces C and D with one while Claude replaces D on its own: Claude's waits, and is refused.
  const single = await meanwhile(ana, async (s) => (chatgpts = (await foldItems(s, [c, d], { body: 'C and D.' })).id), () => claude.call('remember', { replaces: `item:${d}`, text: 'D, later.' }));
  assert.deepEqual([single.failed, single.text], [true, `That item is no longer current. It was replaced by item:${chatgpts}.`]);

  // ChatGPT replaces E on its own while Claude replaces it with another: Claude's waits, and is refused.
  const [f] = [await write('F.')];
  const other = await meanwhile(ana, async (s) => (chatgpts = (await supersedeItem(s, e, { body: 'E, later.' }))!.id), () => claude.call('remember', { replaces: [`item:${e}`, `item:${f}`], text: 'E and F.' }));
  assert.deepEqual([other.failed, other.text], [true, `item:${e} is no longer current. It was replaced by item:${chatgpts}. Nothing was changed.`]);
  assert.equal((await itemsOn(claude, page)).length, 4);
  assert.equal((await admin`select count(*)::int as n from content where page_id = ${page} and kind = 'removed'`)[0].n, 2);
  await claude.close();
});

test('a page with items replaced with one moves, is exported and imported, and is shared, as it is', async () => {
  const { ana, cara, acme, claude } = await world();
  const write = async (text: string) => savedAs(await claude.call('remember', { space: `space:${acme}`, page: 'Northwind 2022', text }));
  const [march, june] = [await write('Northwind’s project began in March 2022.'), await write('Its pilot went live in June 2022.')];
  const page = await pageOf(march);
  const text = 'Northwind’s project began in March 2022, and its pilot went live that June.';
  const story = savedAs(await claude.call('remember', { replaces: [`item:${march}`, `item:${june}`], text }));
  const history = async (item: string) => (await claude.call('read', { ref: `item:${item}` })).text.split('\n## What it replaced\n')[1];
  const told = await history(story);
  assert.ok(told.includes(`(item:${march})`) && told.includes(`(item:${june})`), told);

  // Moved to her personal space, it's all there, the removal of the second too, and back.
  const moved = await claude.call('act', { action: 'page.move', input: { page: `page:${page}`, to: `space:${ana.personalSpaceId}` } });
  assert.ok(!moved.failed, moved.text);
  assert.equal(await history(story), told);
  assert.deepEqual([...await admin`select distinct space_id from content where page_id = ${page}`].map((row) => row.spaceId), [ana.personalSpaceId]);
  const back = await claude.call('act', { action: 'page.move', input: { page: `page:${page}`, to: `space:${acme}` } });
  assert.ok(!back.failed, back.text);

  // Exported, the readable page shows it, with what it replaced under Earlier, and the export marks each removal.
  const exported = await ana.browser.fetch(`/api/spaces/${acme}/export`);
  assert.equal(exported.status, 200);
  const bytes = new Uint8Array(await exported.arrayBuffer());
  const files = unzipSync(bytes);
  const manifest = bundleManifest((path) => strFromU8(files[path]));
  const removal = manifest.items.find((item) => item.supersedes === june);
  assert.deepEqual(removal && [removal.kind, removal.visibility, removal.foldedInto], ['removed', 'private', story]);
  const readable = Object.entries(files).find(([path, file]) => path.startsWith('knowledge/') && strFromU8(file).includes('title: Northwind 2022'))!;
  const [now, earlier] = strFromU8(readable[1]).split('## Earlier');
  assert.ok(now.includes(text) && !now.includes('Its pilot went live in June 2022.'), now);
  assert.ok(earlier.includes('Northwind’s project began in March 2022.') && earlier.includes('Its pilot went live in June 2022.'), earlier);

  // Imported, the page shows the new item alone, which still says what it replaced.
  const copy = await importAgain(ana, bytes, 'Acme, imported');
  const [{ page: there }] = await admin`select page_id as page from content where space_id = ${copy} and kind = 'title' and body = 'Northwind 2022'`;
  const items = (await ana.browser.json(`/api/pages/${there}`)).body.items;
  assert.deepEqual(items.map((item: { text: string; replaced: { text: string } | null; joined: { text: string }[] }) => [item.text, item.replaced?.text, item.joined.map((one) => one.text)]), [
    [text, 'Northwind’s project began in March 2022.', ['Its pilot went live in June 2022.']],
  ]);
  assert.match((await claude.call('read', { ref: `item:${items[0].id}` })).text, /\nIt replaced 2 items with one: item:\S+ and item:\S+\.\n/);

  // What it replaced can't be shared; the new item can, and Cara sees it alone, with no trace of what it replaced.
  assert.equal((await ana.browser.json(`/api/items/${june}/publication`)).body.current, false);
  assert.equal((await ana.browser.json(`/api/items/${june}/publish`, { shown: 'Its pilot went live in June 2022.', space: acme })).status, 409);
  const shown = (await ana.browser.json(`/api/items/${story}/publication`)).body;
  assert.equal((await ana.browser.json(`/api/items/${story}/publish`, { shown: shown.text, space: acme })).status, 200);
  const carasClaude = await assistantOf(cara);
  const theirs = (await carasClaude.call('read', { ref: `page:${page}` })).text;
  assert.ok(theirs.includes(text), theirs);
  assert.doesNotMatch(theirs, /began in March 2022\. |went live in June 2022|replaced/);
  for (const old of [march, june]) assert.equal((await carasClaude.call('read', { ref: `item:${old}` })).text, 'There is no item with that reference that you can see.');
  assert.doesNotMatch((await carasClaude.call('search', { query: 'pilot went live June' })).text, new RegExp(`${march}|${june}`));
  assert.deepEqual((await cara.browser.json(`/api/pages/${page}`)).body.items.map((item: { text: string; replaced: unknown; joined: unknown[] }) => [item.text, item.replaced, item.joined]), [[text, null, []]]);
  await Promise.all([claude.close(), carasClaude.close()]);
});

test('imported items resting on sources their export didn’t hold, replaced with one, leave it resting on all of those', async () => {
  const { ana, acme, claude } = await world();
  // Her assistant's notes in Acme rest on notes she keeps in her personal space, which no export of Acme holds:
  // two under one item and its earlier version, five under another, and none under a third.
  await as({ person: ana.id, agent: 'Claude' }, async (s) => {
    const page = await createPage(s, { spaceId: acme, title: 'Northwind contract' });
    const notes = async (count: number) => {
      const kept: string[] = [];
      for (let at = 0; at < count; at++) kept.push((await addSource(s, { spaceId: ana.personalSpaceId, excerpt: `Contract note ${count}.${at}` })).id);
      return kept;
    };
    const signed = await writeItem(s, { pageId: page, body: 'Northwind signed in 2022.', sources: await notes(2) });
    await supersedeItem(s, signed.id, { body: 'Northwind signed in March 2022.' });
    await writeItem(s, { pageId: page, body: 'The contract runs to 2027.', sources: await notes(5) });
    await writeItem(s, { pageId: page, body: 'Notice is three months.' });
  });
  const response = await ana.browser.fetch(`/api/spaces/${acme}/export`);
  const copy = await importAgain(ana, new Uint8Array(await response.arrayBuffer()), 'Acme, imported');
  const there = new Map((await admin`select body, id from content where space_id = ${copy} and kind = 'text'`).map((row) => [row.body, row.id]));
  const text = 'Northwind signed in March 2022, for a contract that runs to 2027 with three months’ notice.';
  const story = savedAs(await claude.call('remember', {
    replaces: ['Northwind signed in March 2022.', 'The contract runs to 2027.', 'Notice is three months.'].map((body) => `item:${there.get(body)}`),
    text,
  }));

  // Sharing it says it rests on all seven, and so does exporting it again, in homing.json and on its page.
  const sharing = (await ana.browser.json(`/api/items/${story}/publication`)).body;
  assert.deepEqual([sharing.hiddenElsewhere, sharing.hiddenUnseen, sharing.copy], [7, 0, true]);
  const again = unzipSync(new Uint8Array(await (await ana.browser.fetch(`/api/spaces/${copy}/export`)).arrayBuffer()));
  const manifest = bundleManifest((path) => strFromU8(again[path]));
  assert.equal(manifest.items.find((item) => item.id === story)!.sourcesElsewhere, 7);
  const readable = Object.entries(again).find(([path, file]) => path.startsWith('knowledge/') && strFromU8(file).includes('title: Northwind contract'))!;
  assert.ok(strFromU8(readable[1]).includes(`${text}\n\n_Also rests on 7 sources not in this export._`), strFromU8(readable[1]));
  await claude.close();
});

test('straight against the database, an item is folded into another only as replacing it on the writer’s own side would be allowed', async () => {
  const { ana, cara, acme } = await world();
  const claude = { person: ana.id, agent: 'Claude' };
  const carasClaude = { person: cara.id, agent: 'Claude' };
  // What an item is folded into replaced one of its writer's own, as the new item of a fold does.
  const replacing = async (s: Parameters<typeof writeItem>[0], pageId: string, body: string) =>
    (await supersedeItem(s, (await writeItem(s, { pageId, body: `${body} At first.` })).id, { body }))!.id;
  // A page only Ana sees, written by her assistant, and one everyone in Acme sees.
  const { page, mine, other, alone, into, retired, gone } = await as(claude, async (s) => {
    const page = await createPage(s, { spaceId: acme, title: 'Northwind' });
    const [mine, other, alone] = [await writeItem(s, { pageId: page, body: 'One.' }), await writeItem(s, { pageId: page, body: 'Two.' }), await writeItem(s, { pageId: page, body: 'Alone.' })];
    const retired = await replacing(s, page, 'Retired.');
    await supersedeItem(s, retired, { body: 'Retired, since.' });
    return { page, mine: mine.id, other: other.id, alone: alone.id, into: await replacing(s, page, 'Both.'), retired, gone: await replacing(s, page, 'Gone.') };
  });
  const [title] = await admin`select id from content where page_id = ${page} and kind = 'title'`;
  const hers = await as({ ...ana, direct: true }, async (s) => (await writeItem(s, { pageId: page, body: 'Mine.' })).id);
  const open = await as({ ...ana, direct: true }, (s) => createPage(s, { spaceId: acme, title: 'Acme', shared: true }));
  const theirs = await as({ ...cara, direct: true }, async (s) => (await writeItem(s, { pageId: open, body: 'Shared.', shared: true })).id);
  const [anas, caras] = [await as(claude, (s) => replacing(s, open, 'Ana’s.')), await as(carasClaude, (s) => replacing(s, open, 'Cara’s.'))];
  // Ana's own update of what Cara shared, which only Ana sees.
  const update = await as({ ...ana, direct: true }, async (s) => (await supersedeItem(s, theirs, { body: 'Shared, as Ana has it.' }))!.id);
  const fold = (who: { person: string; agent?: string; direct?: true }, values: { supersedes: string; foldedInto: string | null; on?: string; kind?: string; privateTo?: string | null }) =>
    as(who, (s) => s.tx`
      insert into content (page_id, space_id, private_to, kind, body, supersedes, folded_into)
      values (${values.on ?? page}, ${acme}, ${values.privateTo === undefined ? who.person : values.privateTo}, ${values.kind ?? 'removed'}, '', ${values.supersedes}, ${values.foldedInto})
    `);
  // Allowed: the person's own assistant folding its own text into its own.
  await fold(claude, { supersedes: other, foldedInto: into });
  await fold(claude, { supersedes: gone, foldedInto: into });
  // Not what a person wrote, unless the person does it, nor a title, nor into what isn't text.
  await assert.rejects(fold(claude, { supersedes: hers, foldedInto: into }), refused);
  await fold({ ...ana, direct: true }, { supersedes: hers, foldedInto: into });
  await assert.rejects(fold(claude, { supersedes: title.id, foldedInto: into }), refused);
  await assert.rejects(fold(claude, { supersedes: mine, foldedInto: title.id }), refused);
  // Nothing shared, by an assistant or a person editing directly, nor into what's shared.
  await assert.rejects(fold(claude, { on: open, supersedes: theirs, foldedInto: anas, privateTo: null }), refused);
  await assert.rejects(fold({ ...cara, direct: true }, { on: open, supersedes: theirs, foldedInto: theirs, privateTo: null }), refused);
  await assert.rejects(fold(claude, { on: open, supersedes: anas, foldedInto: theirs }), refused);
  // Cara can't fold Ana's, nor fold her own into Ana's: she can't see them.
  await assert.rejects(fold(carasClaude, { on: open, supersedes: anas, foldedInto: caras }), refused);
  await assert.rejects(fold(carasClaude, { on: open, supersedes: caras, foldedInto: anas }), refused);
  // Nor into itself, into what's no longer current, by a replacement or a fold, into what didn't
  // replace something of hers, as her update of something shared didn't, or into what's on another
  // page. Into what isn't there, the answer is the same.
  for (const [on, supersedes, foldedInto] of [[page, into, into], [page, mine, retired], [page, mine, gone], [page, mine, alone], [open, anas, update], [page, mine, anas], [page, mine, crypto.randomUUID()]]) {
    await assert.rejects(fold(claude, { on, supersedes, foldedInto }), refused, `${supersedes} into ${foldedInto}`);
  }
  // Nor her own update of something shared, even as she edits directly: it isn't wholly hers.
  await assert.rejects(fold({ ...ana, direct: true }, { on: open, supersedes: update, foldedInto: anas }), refused);
  // What is wholly hers goes into that one.
  const alsoHers = await as(claude, async (s) => (await writeItem(s, { pageId: open, body: 'Ana’s too.' })).id);
  await fold(claude, { on: open, supersedes: alsoHers, foldedInto: anas });
  // A removal on a knowledge page is always folded into something, and only a removal is.
  await assert.rejects(fold(claude, { supersedes: mine, foldedInto: null }), { code: '23514' });
  await assert.rejects(fold(claude, { supersedes: mine, foldedInto: into, kind: 'text' }), { code: '23514' });
  // Only on knowledge: a rule's removal is never folded into anything.
  const rule = await as({ ...ana, direct: true }, (s) => addRule(s, { spaceId: acme, kind: 'preference', body: 'Keep it short.' }));
  const another = await as({ ...ana, direct: true }, (s) => addRule(s, { spaceId: acme, kind: 'preference', body: 'Keep it plain.' }));
  await assert.rejects(fold({ ...ana, direct: true }, { on: rule.pageId, supersedes: rule.id, foldedInto: another.id }), { code: '23514' });
  assert.deepEqual((await admin`select supersedes from content where folded_into = ${into} order by created_at`).map((row) => row.supersedes), [other, gone, hers]);

  // Nor through an import, which the store checks the same way as it's written.
  const now = new Date().toISOString();
  const imported = (items: Record<string, unknown>[]) => {
    const space = crypto.randomUUID();
    const page = crypto.randomUUID();
    return {
      from: { instance: 'https://elsewhere.test', exportedBy: 'Ana', exportedAt: now, space: crypto.randomUUID() },
      spaces: [{ id: space, name: 'Imported', parent: null, closed: false, archivedAt: null, imported: {} }],
      pages: [{ id: page, space, type: null, createdAt: now, archivedAt: null, imported: {} }],
      items: items.map((fields) => ({ page, space, kind: 'text', path: null, body: 'Hello', private: true, supersedes: null, reachesDown: false, publishedFrom: null, publishedAt: null, createdAt: now, writtenAt: now, imported: {}, ...fields })),
    };
  };
  // Each with items of its own: x, y, z and w, in that order.
  const items = (shape: (x: string, y: string, z: string, w: string) => Record<string, unknown>[]) =>
    imported(shape(crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()));
  const removal = (supersedes: string, foldedInto: string) => ({ id: crypto.randomUUID(), kind: 'removed', body: '', supersedes, foldedInto });
  // One that holds together goes in, and is undone here.
  await assert.rejects(as({ ...ana, direct: true }, async (s) => {
    await importInto(s, items((x, y, z) => [{ id: x }, { id: y }, { id: z, supersedes: y }, removal(x, z)]) as never);
    throw new Error('undone');
  }), /undone/);
  for (const bundle of [
    items((x) => [{ id: x }, removal(x, x)]),
    items((x, y, z, w) => [{ id: x }, { id: y }, { id: z, supersedes: y }, { id: w, supersedes: z }, removal(x, z)]),
    items((x, y) => [{ id: x }, { id: y }, removal(x, y)]),
    items((x, y, z, w) => [{ id: x, private: false }, { id: y, supersedes: x }, { id: z }, { id: w, supersedes: z }, removal(y, w)]),
  ]) {
    await assert.rejects(as({ ...ana, direct: true }, (s) => importInto(s, bundle as never)), refused, JSON.stringify(bundle.items));
  }
});
