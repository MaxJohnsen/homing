// Issue #40, collections (spec §3): any page can gather other pages in its space, which makes it
// a collection. Gathering is its own link, apart from mentions, and like an item it is shared or
// only yours. A page can be in several collections or none, a collection can be in another, and
// gathering never changes who can see a page. Assistants gather on the user's private side.
// An assistant is shown the collections as it works: which ones each page is in, and for a new
// page, which ones the space has. When many pages are in none, Homing says so, with the skill
// that says how to organize them.

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, before, test } from 'node:test';
import { authDatabaseUrl } from '../src/db.ts';
import { addRule } from '../src/guidance.ts';
import { collectionsOf, createPage, gather, gatheredCounts, pagesIn, writeItem } from '../src/knowledge.ts';
import { startServer, type Homing } from '../src/server.ts';
import { saveSkill } from '../src/skills.ts';
import { addMember, archiveSpace, createSpace } from '../src/spaces.ts';
import { Assistant, assistants, testAssistants } from './assistant.ts';
import { admin, as, db, member, refused, type Member } from './helpers.ts';
import { inTestDatabase } from './reset.ts';

let homing: Homing;
let ana: Member, cara: Member;
let acme: string, northwind: string;
let planning: string, launch: string, budget: string, salary: string, elsewhere: string;

before(async () => {
  homing = await startServer(db, { port: 0, host: '127.0.0.1', authDatabase: inTestDatabase(authDatabaseUrl), ...testAssistants });
  [ana, cara] = [await member(homing.url, 'Ana'), await member(homing.url, 'Cara')];
  ({ acme, northwind } = await as(ana, async (s) => {
    const acme = await createSpace(s, { name: 'Acme' });
    await addMember(s, acme, cara.id);
    return { acme, northwind: await createSpace(s, { name: 'Northwind', parentId: acme, closed: true }) };
  }));
  ({ planning, launch, budget, salary, elsewhere } = await as(ana, async (s) => {
    const page = (title: string, shared = true, spaceId = acme) => createPage(s, { spaceId, title, shared });
    const planning = await page('2027 planning');
    const launch = await page('Website launch');
    const budget = await page('Budget');
    const salary = await page('Salary talks', false);
    const elsewhere = await page('Northwind roadmap', true, northwind);
    // The budget page mentions the launch page, which doesn't put it in a collection.
    await writeItem(s, { pageId: budget, body: 'Most of it goes to the [launch](page:' + launch + ').', shared: true });
    return { planning, launch, budget, salary, elsewhere };
  }));
});

after(() => homing.close());

const post = (who: Member, path: string, body: unknown) => who.browser.json(path, body);
const page = async (who: Member, id: string) => (await who.browser.json(`/api/pages/${id}`)).body;
const titles = async (who: Member, query: string) =>
  ((await who.browser.json(`/api/spaces/${acme}/pages${query}`)).body.pages as { title: string; gathers: number; gatheredShared?: boolean }[]);

test('a page gathers others for everyone, or only for you, and lists only what each person sees', async () => {
  assert.equal((await post(ana, `/api/pages/${planning}/gather`, { pageId: launch, shared: true })).status, 200);
  assert.equal((await post(ana, `/api/pages/${planning}/gather`, { pageId: budget })).status, 200);
  assert.equal((await post(ana, `/api/pages/${planning}/gather`, { pageId: salary })).status, 200);
  // Gathering it again changes nothing.
  assert.equal((await post(ana, `/api/pages/${planning}/gather`, { pageId: launch, shared: true })).status, 200);

  assert.deepEqual((await titles(ana, `?in=${planning}&sort=name`)).map((p) => [p.title, p.gatheredShared]), [
    ['Budget', false],
    ['Salary talks', false],
    ['Website launch', true],
  ]);
  // Cara sees only what's shared in it, and so a collection of one page.
  assert.deepEqual((await titles(cara, `?in=${planning}&sort=name`)).map((p) => [p.title, p.gatheredShared]), [['Website launch', true]]);
  assert.deepEqual((await titles(cara, '?collections=1')).map((p) => [p.title, p.gathers]), [['2027 planning', 1]]);
  assert.deepEqual((await titles(ana, '?collections=1')).map((p) => [p.title, p.gathers]), [['2027 planning', 3]]);
  assert.equal((await page(cara, planning)).gathers, 1);
  assert.equal((await page(ana, planning)).gathers, 3);
  // Gathering didn't change who sees the salary page.
  assert.equal((await cara.browser.json(`/api/pages/${salary}`)).status, 404);
});

test('a page says which collections it’s in and which pages mention it, as each person sees them', async () => {
  const forAna = await page(ana, budget);
  assert.deepEqual(forAna.collections, [{ id: planning, title: '2027 planning', shared: false }]);
  assert.deepEqual((await page(cara, budget)).collections, []);
  // Being mentioned isn't being gathered.
  const launchPage = await page(cara, launch);
  assert.deepEqual(launchPage.mentionedOn, [{ id: budget, title: 'Budget' }]);
  assert.deepEqual(launchPage.collections, [{ id: planning, title: '2027 planning', shared: true }]);
  assert.equal(launchPage.gathers, 0);
});

test('a collection can be in another without making a hierarchy', async () => {
  const everything = await as(ana, (s) => createPage(s, { spaceId: acme, title: 'Everything for 2027', shared: true }));
  assert.equal((await post(ana, `/api/pages/${everything}/gather`, { pageId: planning, shared: true })).status, 200);
  // It lists only what it gathers itself, and nothing passes down through 2027 planning.
  assert.deepEqual((await titles(cara, `?in=${everything}`)).map((p) => [p.title, p.gathers]), [['2027 planning', 1]]);
  assert.equal((await page(cara, everything)).gathers, 1);
});

test('only what you could see and write is gathered, and a shared gathering joins shared pages', async () => {
  const refuse = async (who: Member, collection: string, body: { pageId: string; shared?: boolean }, status: number) => {
    const answer = await post(who, `/api/pages/${collection}/gather`, body);
    assert.equal(answer.status, status, JSON.stringify(answer.body));
  };
  // Ana's private page can't be put in a collection for everyone, and Cara can't gather it at all.
  await refuse(ana, planning, { pageId: salary, shared: true }, 403);
  await refuse(cara, planning, { pageId: salary }, 403);
  // Not across spaces, not a page into itself, not rules or skills, not in a space you can't open.
  await refuse(ana, planning, { pageId: elsewhere, shared: true }, 403);
  await refuse(ana, planning, { pageId: planning }, 403);
  const rule = await as({ person: ana.id, direct: true }, (s) => addRule(s, { spaceId: acme, kind: 'preference', body: 'Plan in quarters', shared: true }));
  const [guidance] = await admin`select page_id as id from content where id = ${rule.id}`;
  await refuse(ana, planning, { pageId: guidance.id }, 403);
  await refuse(cara, elsewhere, { pageId: launch }, 403);
  // The store refuses the same on its own.
  await assert.rejects(
    as(ana, (s) => s.tx`insert into gathered (collection_id, page_id, space_id, private_to) values (${planning}, ${salary}, ${acme}, null)`),
    refused,
  );
  const [{ count }] = await admin`
    select count(*)::int from gathered
    where (collection_id = ${planning} and page_id in (${salary}, ${elsewhere}, ${planning}, ${guidance.id}) and private_to is null)
       or (collection_id = ${elsewhere})
  `;
  assert.equal(count, 0);
});

test('taking a page out says on which side, and the page itself stays', async () => {
  // Cara can take the shared launch page out, but not Ana's own gathering of the budget.
  assert.equal((await post(cara, `/api/pages/${planning}/gather/remove`, { pageId: budget })).status, 404);
  assert.equal((await post(cara, `/api/pages/${planning}/gather/remove`, { pageId: launch, shared: true })).status, 200);
  assert.deepEqual(await titles(cara, `?in=${planning}`), []);
  assert.equal((await cara.browser.json(`/api/pages/${launch}`)).status, 200);
  assert.deepEqual((await titles(ana, `?in=${planning}&sort=name`)).map((p) => p.title), ['Budget', 'Salary talks']);
});

test('an assistant gathers on the user’s private side, and reads what a collection gathers', async () => {
  const claude = new Assistant(homing.url, assistants.claude);
  await claude.connect(cara.browser);
  const chat = await claude.open();
  const done = await chat.call('remember', { space: `space:${acme}`, page: 'Website launch', gatherInto: `page:${planning}` });
  assert.ok(!done.failed, done.text);
  assert.deepEqual((await titles(cara, `?in=${planning}`)).map((p) => [p.title, p.gatheredShared]), [['Website launch', false]]);
  // Only for Cara: Ana doesn't see Cara's gathering.
  assert.ok(!(await titles(ana, `?in=${planning}`)).some((p) => p.title === 'Website launch'));

  const read = await chat.call('read', { ref: `page:${planning}` });
  assert.match(read.text, /Pages in this collection \(1\)/);
  assert.match(read.text, /Website launch \(page:[0-9a-f-]+, private\)/);
  const launchRead = await chat.call('read', { ref: `page:${launch}` });
  assert.match(launchRead.text, /In "2027 planning" \(page:[0-9a-f-]+, private\)/);
  assert.match(launchRead.text, /Mentioned on "Budget"/);

  const out = await chat.call('remember', { space: `space:${acme}`, page: `page:${launch}`, removeFrom: `page:${planning}` });
  assert.ok(!out.failed, out.text);
  assert.deepEqual(await titles(cara, `?in=${planning}`), []);
  // A page that doesn't exist isn't made just to be gathered.
  const missing = await chat.call('remember', { space: `space:${acme}`, page: 'No such page', gatherInto: `page:${planning}` });
  assert.ok(missing.failed);
});

test('gathering works through Homing as well as the app', async () => {
  const notes = await as(cara, (s) => createPage(s, { spaceId: acme, title: 'Cara’s notes' }));
  assert.equal(await as(cara, (s) => gather(s, { collectionId: notes, pageId: launch })), true);
  assert.equal(await as(cara, (s) => gather(s, { collectionId: notes, pageId: launch })), false);
});

/** A new conversation in someone's assistant. */
async function assistantOf(who: Member) {
  const assistant = new Assistant(homing.url, assistants.claude);
  await assistant.connect(who.browser);
  return assistant.open();
}

type Chat = Awaited<ReturnType<typeof assistantOf>>;

/** The Pages section of a space, line by line, as `context` and `read` of the space both give it. */
async function pagesSection(chat: Chat, space: string): Promise<string[]> {
  const section = (text: string) => text.slice(text.indexOf('\n## Pages\n') + 1).split('\n## ')[0].trimEnd();
  const context = section((await chat.call('context', { request: 'What do we have here?', space: `space:${space}` })).text);
  assert.equal(section((await chat.call('read', { ref: `space:${space}` })).text), context);
  return context.split('\n');
}

/** Pages with a first item each, made as the person, on the shared side or their own. */
async function pagesFor(who: Member, spaceId: string, titles: [title: string, type?: string][], shared = false): Promise<string[]> {
  return as(who, async (s) => {
    const ids = [];
    for (const [title, type] of titles) {
      const id = await createPage(s, { spaceId, title, type, shared });
      await writeItem(s, { pageId: id, body: `What we know about ${title.toLowerCase()}.`, shared });
      ids.push(id);
    }
    return ids;
  });
}

const savedOn = (answer: { text: string; failed: boolean }) => {
  assert.ok(!answer.failed, answer.text);
  return /\(page:([0-9a-f-]{36})\)/.exec(answer.text)![1];
};

const collectionsHere = 'Collections gather pages here. A new page goes in the one it belongs to, with `remember` and gatherInto.';

test('context and read of a space say which collections each page is in, and how many pages a collection gathers', async () => {
  const ana = await member(homing.url, 'Ana');
  const acme = await as(ana, (s) => createSpace(s, { name: 'Acme' }));
  const [agreements, routines, master, prices, invoicing, open] = await pagesFor(ana, acme, [
    ['Agreements', 'collection'],
    ['Routines', 'collection'],
    ['Master agreement'],
    ['Price list'],
    ['Invoicing', 'routine'],
    ['Open'],
  ]);
  const claude = await assistantOf(ana);
  for (const [page, collection] of [['Master agreement', agreements], ['Price list', agreements], ['Price list', routines], ['Invoicing', routines]]) {
    const done = await claude.call('remember', { page, gatherInto: `page:${collection}` });
    assert.ok(!done.failed, done.text);
  }

  const lines = await pagesSection(claude, acme);
  assert.equal(lines[1], collectionsHere, lines.join('\n'));
  for (const line of [
    `- Agreements (collection), page:${agreements}, 1 item, gathers 2 pages`,
    `- Routines (collection), page:${routines}, 1 item, gathers 2 pages`,
    `- Master agreement, page:${master}, 1 item, in "Agreements"`,
    `- Price list, page:${prices}, 1 item, in "Agreements" and "Routines"`,
    `- Invoicing (routine), page:${invoicing}, 1 item, in "Routines"`,
    // A page in no collection says nothing more.
    `- Open, page:${open}, 1 item`,
  ]) {
    assert.ok(lines.includes(line), `${line}\n\n${lines.join('\n')}`);
  }
  await claude.close();
});

test('another person’s own gatherings and collections never show or count, with or without row-level security', async () => {
  const [ana, ben, cara] = [await member(homing.url, 'Ana'), await member(homing.url, 'Ben'), await member(homing.url, 'Cara')];
  const acme = await as(ana, async (s) => {
    const acme = await createSpace(s, { name: 'Acme' });
    await addMember(s, acme, cara.id);
    return acme;
  });
  const [agreements, master, prices, open] = await pagesFor(ana, acme, [['Agreements', 'collection'], ['Master agreement'], ['Price list'], ['Open']], true);
  // Ana put the master agreement in Agreements for everyone.
  await as(ana, (s) => gather(s, { collectionId: agreements, pageId: master, shared: true }));
  // Cara's assistant put the price list in Agreements for her, and made a collection of her own.
  const carasClaude = await assistantOf(cara);
  assert.ok(!(await carasClaude.call('remember', { page: 'Price list', gatherInto: `page:${agreements}` })).failed);
  const reading = savedOn(await carasClaude.call('remember', { space: `space:${acme}`, page: 'Cara’s reading', type: 'collection', text: 'What Cara reads before the renewal.' }));
  for (const page of ['Master agreement', 'Open']) assert.ok(!(await carasClaude.call('remember', { page, gatherInto: `page:${reading}` })).failed);
  // Ben keeps a collection of his own in Beta.
  const beta = await as(ben, (s) => createSpace(s, { name: 'Beta' }));
  const [deals] = await pagesFor(ben, beta, [['Beta deals', 'collection'], ['Beta pricing']]);
  const bensClaude = await assistantOf(ben);
  assert.ok(!(await bensClaude.call('remember', { page: 'Beta pricing', gatherInto: `page:${deals}` })).failed);

  const claude = await assistantOf(ana);
  const forAna = await pagesSection(claude, acme);
  for (const line of [
    collectionsHere,
    `- Agreements (collection), page:${agreements}, 1 item, gathers 1 page`,
    `- Master agreement, page:${master}, 1 item, in "Agreements"`,
    `- Price list, page:${prices}, 1 item`,
    `- Open, page:${open}, 1 item`,
  ]) {
    assert.ok(forAna.includes(line), `${line}\n\n${forAna.join('\n')}`);
  }
  // Her new page is told of Agreements alone.
  const renewal = await claude.call('remember', { space: `space:${acme}`, page: 'Renewal', text: 'Acme renews with Northwind in March.' });
  assert.match(renewal.text, new RegExp(` It's in no collection yet\\. The collections here are "Agreements" \\(page:${agreements}\\): if one fits, put the page in it with gatherInto\\.$`));
  for (const text of [forAna.join('\n'), renewal.text]) assert.doesNotMatch(text, /Cara’s reading|Beta|gathers 2/);

  // Cara sees her own as well.
  const forCara = await pagesSection(carasClaude, acme);
  for (const line of [
    `- Agreements (collection), page:${agreements}, 1 item, gathers 2 pages`,
    `- Cara’s reading (collection), page:${reading}, 1 item, gathers 2 pages`,
    `- Master agreement, page:${master}, 1 item, in "Agreements" and "Cara’s reading"`,
    `- Price list, page:${prices}, 1 item, in "Agreements"`,
    `- Open, page:${open}, 1 item, in "Cara’s reading"`,
  ]) {
    assert.ok(forCara.includes(line), `${line}\n\n${forCara.join('\n')}`);
  }
  // And Ben, Beta's alone.
  const forBen = await pagesSection(bensClaude, beta);
  assert.ok(forBen.includes(`- Beta deals (collection), page:${deals}, 1 item, gathers 1 page`), forBen.join('\n'));

  // Homing's own filters keep it to what Ana sees, without row-level security too.
  for (const sql of [db, admin]) {
    await as(ana, async (s) => {
      assert.deepEqual([...(await collectionsOf(s, [master, prices, open, reading]))], [[master, [{ id: agreements, title: 'Agreements', shared: true }]]]);
      assert.deepEqual([...(await gatheredCounts(s, [agreements, reading, deals]))], [[agreements, 1]]);
      assert.deepEqual((await pagesIn(s, acme, { collections: true })).pages.map((page) => [page.title, page.gathers]), [['Agreements', 1]]);
    }, sql);
  }
  for (const chat of [claude, carasClaude, bensClaude]) await chat.close();
});

test('a new page’s answer names the space’s collections, and stays quiet when there are none or when it’s put in one', async () => {
  const ana = await member(homing.url, 'Ana');
  const acme = await as(ana, (s) => createSpace(s, { name: 'Acme' }));
  const claude = await assistantOf(ana);
  const remember = (page: string | undefined, extra: Record<string, unknown> = {}) =>
    claude.call('remember', { space: `space:${acme}`, ...(page && { page }), text: `What we know about ${page ?? 'small things'}.`, ...extra });

  // With no collections, a new page's answer and the space's pages say nothing of them.
  const quiet = await remember('Renewal');
  assert.equal(quiet.text, `Saved on your private side as item:${/item:([0-9a-f-]{36})/.exec(quiet.text)![1]}, on the new page "Renewal" (page:${savedOn(quiet)}).`);
  const lines = await pagesSection(claude, acme);
  assert.ok(!lines.includes(collectionsHere), lines.join('\n'));
  assert.doesNotMatch(lines.join('\n'), /, in "|gathers/);

  // Thirteen collections, each gathering a page: the first twelve by name, and how many more.
  const names = ['Agreements', 'Budgets', 'Clients', 'Deliveries', 'Equipment', 'Finance', 'Guidelines', 'Hiring', 'Invoices', 'Journeys', 'Knowledge base', 'Legal', 'Meetings'];
  const collections = await pagesFor(ana, acme, names.map((name) => [name, 'collection']));
  const gathered = await pagesFor(ana, acme, names.map((name) => [`${name} in short`]));
  await as(ana, async (s) => {
    for (const [n, collectionId] of collections.entries()) await gather(s, { collectionId, pageId: gathered[n] });
  });
  const told = await remember('Supplier list');
  const named = names.slice(0, 12).map((name, n) => `"${name}" (page:${collections[n]})`);
  assert.ok(
    told.text.endsWith(` on the new page "Supplier list" (page:${savedOn(told)}). It's in no collection yet. The collections here are ${named.join(', ')} and 1 more: if one fits, put the page in it with gatherInto.`),
    told.text,
  );

  // Not for a page put in a collection as it's made, an existing page, or the space's notes.
  for (const answer of [await remember('Price list', { gatherInto: `page:${collections[0]}` }), await remember('Supplier list'), await remember(undefined), await remember(undefined)]) {
    assert.ok(!answer.failed, answer.text);
    assert.doesNotMatch(answer.text, /no collection yet|collections here/, answer.text);
  }
  await claude.close();
});

test('context offers to organize a space once twelve of its pages are in no collection, with the skill that says how', async () => {
  const ana = await member(homing.url, 'Ana');
  const acme = await as(ana, (s) => createSpace(s, { name: 'Acme' }));
  // Eleven loose pages, then a collection of fifty letters, changed since, so context shows none of the eleven.
  await pagesFor(ana, acme, Array.from({ length: 11 }, (_, n) => [`Subject ${n + 1}`]));
  const [letters] = await pagesFor(ana, acme, [['Letters', 'collection']]);
  const letterPages = await pagesFor(ana, acme, Array.from({ length: 50 }, (_, n) => [`Letter ${n + 1}`]));
  await as(ana, async (s) => {
    for (const pageId of letterPages) await gather(s, { collectionId: letters, pageId });
  });
  const claude = await assistantOf(ana);
  const offer = /^(\d+) pages here are in no collection\. Once what the user asked for is done, offer once to organize them as the skill organize-a-space \((page:[0-9a-f-]{36})\) says, and drop it if they say no\.$/;
  const offered = async () => {
    const lines = await pagesSection(claude, acme);
    return lines.map((line) => offer.exec(line)).find(Boolean);
  };
  assert.equal(await offered(), undefined);
  assert.ok(!(await pagesSection(claude, acme)).some((line) => line.includes('in no collection')));

  // The twelfth, though eleven of them are beyond the fifty shown.
  savedOn(await claude.call('remember', { space: `space:${acme}`, page: 'Subject 12', text: 'What we know about subject 12.' }));
  const [, count, reference] = (await offered())!;
  assert.equal(count, '12');
  assert.ok(!(await pagesSection(claude, acme)).some((line) => line.startsWith('- Subject 1,')));
  const skillFile = await readFile(new URL('../skills/organize-a-space/SKILL.md', import.meta.url), 'utf8');
  assert.equal((await claude.call('read', { ref: reference })).text, `# organize-a-space\nA skill built into Homing (${reference}). A skill of the user's own with its name replaces it. Its SKILL.md:\n\n${skillFile}`);

  // Ana's own skill with its name is the one it points to.
  const own = await as({ person: ana.id, direct: true }, (s) =>
    saveSkill(s, { spaceId: ana.personalSpaceId, files: [{ path: 'SKILL.md', body: '---\nname: organize-a-space\ndescription: How Ana organizes a space.\n---\n\nBy year.\n' }] }),
  );
  assert.equal((await offered())![2], `page:${own.pageId}`);

  // Not in an archived space.
  await as({ person: ana.id, direct: true }, (s) => archiveSpace(s, acme, true));
  assert.equal(await offered(), undefined);
  await claude.close();
});
