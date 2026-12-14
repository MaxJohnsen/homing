// Deleting a space for good (spec §1). An archived space that only its admin can open goes, with
// everything in it and in the spaces in it, once they delete it in Homing. A space others can open
// stays, since they have their own private side there, and an assistant never deletes one. What
// points to it from elsewhere doesn't keep it: an include of its rules ends, and a page moved out of
// it stays, saying the space it came from was deleted.

import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { authDatabaseUrl } from '../src/db.ts';
import { addDocument } from '../src/documents.ts';
import { addInclude, addRule, rulesFor } from '../src/guidance.ts';
import { addSource, archivePage, createPage, gather, movePage, updateItem, writeItem, writeOverview } from '../src/knowledge.ts';
import { moveSpace } from '../src/move-space.ts';
import { proposeInclude, proposeRule } from '../src/proposals.ts';
import { startServer, type Homing } from '../src/server.ts';
import { saveSkill, skillsFor } from '../src/skills.ts';
import { addMember, createSpace, removeMember, renameSpace } from '../src/spaces.ts';
import { addTask } from '../src/tasks.ts';
import { Assistant, assistants, testAssistants } from './assistant.ts';
import { admin, as, db, importInto, member, refused, type Member } from './helpers.ts';
import { inTestDatabase } from './reset.ts';

let homing: Homing;
let ana: Member, ben: Member, cara: Member;
let claude: Awaited<ReturnType<Assistant['open']>>;

const archive = (who: Member, space: string) => who.browser.json(`/api/spaces/${space}/archive`, { archived: true });
const takes = (who: Member, space: string) => who.browser.json(`/api/spaces/${space}/deletion`);
const remove = (who: Member, space: string) => who.browser.json(`/api/spaces/${space}/delete`, {});
const direct = () => ({ ...ana, direct: true as const });
const deleteStraight = (principal: Parameters<typeof as>[0], space: string) => as(principal, (s) => s.tx`select delete_space(${space}::uuid)`);

before(async () => {
  homing = await startServer(db, { port: 0, host: '127.0.0.1', authDatabase: inTestDatabase(authDatabaseUrl), ...testAssistants });
  [ana, ben, cara] = [await member(homing.url, 'Ana'), await member(homing.url, 'Ben'), await member(homing.url, 'Cara')];
  const assistant = new Assistant(homing.url, assistants.claude);
  await assistant.connect(ana.browser);
  claude = await assistant.open();
});

after(() => homing.close());

test('deleting an archived space takes it and everything in it, for good', async () => {
  // Ana's finished rebrand, only hers: a space in it, pages with their history and sources, a
  // collection, rules, a skill, an overview, tasks, a document, an include of the brand book's
  // rules, her mailbox, a proposal, and a space she imported and moved in.
  const now = new Date().toISOString();
  const made = await as(direct(), async (s) => {
    const brandBook = await createSpace(s, { name: 'Brand book' });
    await addRule(s, { spaceId: brandBook, kind: 'requirement', body: 'Use the brand colors as they are.', shared: true });
    const rebrand = await createSpace(s, { name: 'Rebrand' });
    const ads = await createSpace(s, { name: 'Ads', parentId: rebrand });
    await renameSpace(s, ads, 'Ad campaigns');
    const source = await addSource(s, { spaceId: rebrand, reference: 'Kickoff notes', excerpt: 'The new logo is teal.', shared: true });
    const launch = await createPage(s, { spaceId: rebrand, title: 'Rebrand launch', shared: true });
    const shared = await writeItem(s, { pageId: launch, body: 'The rebrand launches with a teal logo.', sources: [source.id], shared: true });
    const draft = await writeItem(s, { pageId: launch, body: 'Ana thinks the teal is too bright.' });
    await updateItem(s, draft.id, { body: 'Ana thinks the teal works after all.' });
    const budget = await createPage(s, { spaceId: ads, title: 'Ad budget', shared: true });
    const spend = await writeItem(s, { pageId: budget, body: 'The teal ads cost 40,000 a month.', shared: true });
    const collection = await createPage(s, { spaceId: rebrand, title: 'Rebrand 2026', shared: true });
    await gather(s, { collectionId: collection, pageId: launch, shared: true });
    const old = await createPage(s, { spaceId: rebrand, title: 'Old logo', shared: true });
    await writeItem(s, { pageId: old, body: 'The old logo was orange.', shared: true });
    await archivePage(s, old, true);
    await addRule(s, { spaceId: rebrand, kind: 'preference', body: 'Say teal, never turquoise.', shared: true });
    await saveSkill(s, { spaceId: rebrand, files: [{ path: 'SKILL.md', body: '---\nname: rebrand-check\ndescription: Checks a page against the rebrand\n---\n' }], shared: true });
    await writeOverview(s, { spaceId: rebrand, text: 'The rebrand is done and the teal logo is live.', shared: true });
    await addInclude(s, { spaceId: rebrand, included: { space: brandBook }, shared: true });
    const tasks = [
      await addTask(s, { spaceId: rebrand, title: 'Order the teal signs', shared: true }),
      await addTask(s, { spaceId: ads, title: 'Cancel the teal ads' }),
    ];
    const kickoff = await addDocument(s, { spaceId: ads, name: 'Kickoff.md', text: 'Kickoff transcript: the teal logo was chosen by the board.' });
    // Her mailbox, used there once.
    const account = crypto.randomUUID();
    const [{ connection }] = await s.tx<{ connection: string }[]>`
      select connect_account(${rebrand}::uuid, 'microsoft', ${crypto.randomUUID()}, ${account}, 'ana@rebrand.test', null, ${s.tx.array(['User.Read', 'Mail.Read'])}::text[]) as connection
    `;
    const [{ place }] = await s.tx<{ place: string }[]>`select add_place(${rebrand}::uuid, ${connection}::uuid, 'mailbox', ${account}) as place`;
    await s.tx`select keep_credentials(${connection}::uuid, ${Buffer.from('sealed refresh token')}, null, null)`;
    await s.tx`insert into connection_uses (connection_id, place_id, space_id, private_to, operation, agent) values (${connection}, ${place}, ${rebrand}, ${ana.id}, 'search', 'Claude')`;
    // A space she imported, then moved in.
    const imported = await importInto(s, {
      from: { instance: 'https://elsewhere.test', exportedBy: 'Ana', exportedAt: now, space: crypto.randomUUID() },
      spaces: [{ id: crypto.randomUUID(), name: 'Old ads', parent: null, closed: false, archivedAt: null, imported: {} }],
    });
    await moveSpace(s, imported, rebrand);
    return { brandBook, rebrand, ads, imported, connection, place, source: source.id, pages: [launch, budget, collection, old], items: [shared.id, draft.id, spend.id], tasks: tasks.map((task) => task.id), kickoff: kickoff.document.id };
  });
  // Her notes, which her assistant moved in, and a rule it proposed there.
  const notes = await as(ana, async (s) => {
    const page = await createPage(s, { spaceId: ana.personalSpaceId, title: 'Teal notes' });
    await writeItem(s, { pageId: page, body: 'Teal swatches from the printer.' });
    return page;
  });
  const proposal = await as({ person: ana.id, agent: 'Claude' }, async (s) => {
    await movePage(s, notes, made.rebrand);
    return proposeRule(s, { action: 'add rule', spaceId: made.rebrand, kind: 'preference', text: 'Keep the teal logo on every slide.', shared: true });
  });
  // The record of a call her assistant made there.
  const call = crypto.randomUUID();
  await as(ana, (s) => s.tx`
    insert into assistant_calls (private_to, at, session, nth, client, tool, space_id, ms, bytes, outcome, asked, held)
    values (${ana.id}, now(), ${call}, 1, 'Claude', 'context', ${made.rebrand}, 40, 900, 'answered', ${s.tx.json({ request: { chars: 20, words: 4 } })}, ${s.tx.json({ knowledge: 2 })})
  `);
  const gone = [made.rebrand, made.ads, made.imported];
  assert.match((await claude.call('search', { query: 'teal logo' })).text, /teal logo/);

  assert.equal((await archive(ana, made.rebrand)).status, 200);
  const named = 'How did the Rebrand launch go?';
  assert.match((await claude.call('context', { request: named })).text, /# Rebrand/);
  const seen = await takes(ana, made.rebrand);
  assert.equal(seen.status, 200);
  assert.deepEqual(seen.body, { refused: null, spaces: 2, pages: 5, documents: 1, tasks: 2, includedIn: [], citedElsewhere: 0 });

  const deleted = await remove(ana, made.rebrand);
  assert.equal(deleted.status, 200, JSON.stringify(deleted.body));
  assert.deepEqual(deleted.body, { parentId: null });

  // Nothing of it opens or shows, in the app or to her assistant.
  for (const space of gone) assert.equal((await ana.browser.json(`/api/spaces/${space}`)).status, 404);
  for (const page of [...made.pages, notes]) assert.equal((await ana.browser.json(`/api/pages/${page}`)).status, 404);
  const spaces = (await ana.browser.json('/api/spaces')).body.spaces as { id: string; name: string }[];
  assert.deepEqual(spaces.filter((space) => gone.includes(space.id)), []);
  for (const words of ['teal logo', 'teal ads', 'Teal swatches', 'teal signs', 'chosen by the board']) {
    assert.doesNotMatch((await claude.call('search', { query: words })).text, /teal|Teal|board/, words);
  }
  assert.doesNotMatch((await claude.call('context', { request: named })).text, /Rebrand|Ad campaigns|Old ads|teal/);

  // Not a row of it is left.
  const tables = await admin<{ tableName: string }[]>`
    select table_name from information_schema.columns
    where table_schema = 'public' and column_name = 'space_id' and table_name <> 'assistant_calls'
  `;
  assert.ok(tables.length >= 17, tables.map((table) => table.tableName).join(', '));
  for (const { tableName } of tables) {
    const [{ count }] = await admin`select count(*)::int from ${admin(tableName)} where space_id in ${admin(gone)}`;
    assert.equal(count, 0, tableName);
  }
  const left = async (query: Promise<{ count: number }[]>) => (await query)[0].count;
  const pages = [...made.pages, notes];
  assert.equal(await left(admin`select count(*)::int from spaces where id in ${admin(gone)}`), 0);
  assert.equal(await left(admin`select count(*)::int from pages where id in ${admin(pages)}`), 0);
  assert.equal(await left(admin`select count(*)::int from page_archives where page_id in ${admin(pages)}`), 0);
  assert.equal(await left(admin`select count(*)::int from page_moves where page_id in ${admin(pages)}`), 0);
  assert.equal(await left(admin`select count(*)::int from revisions where content_id in ${admin(made.items)}`), 0);
  assert.equal(await left(admin`select count(*)::int from citations where content_id in ${admin(made.items)} or source_id = ${made.source}`), 0);
  assert.equal(await left(admin`select count(*)::int from sources where id in ${admin([made.source, made.kickoff])}`), 0);
  assert.equal(await left(admin`select count(*)::int from tasks where id in ${admin(made.tasks)}`), 0);
  assert.equal(await left(admin`select count(*)::int from proposals where id = ${proposal.id}`), 0);
  assert.equal(await left(admin`select count(*)::int from places where id = ${made.place}`), 0);

  // Her account stays connected, the brand book keeps its rule, and the record of the call stays.
  assert.deepEqual([...(await admin`select status, revoked_at from connections where id = ${made.connection}`)], [{ status: 'connected', revokedAt: null }]);
  assert.equal(await left(admin`select count(*)::int from credentials where connection_id = ${made.connection}`), 1);
  assert.deepEqual((await as(ana, (s) => rulesFor(s, made.brandBook))).map((rule) => rule.body), ['Use the brand colors as they are.']);
  assert.equal(await left(admin`select count(*)::int from assistant_calls where session = ${call}`), 1);
});

test('a space that is open, the personal space, or one someone else can open isn’t deleted', async () => {
  const spaces = await as(direct(), async (s) => {
    const website = await createSpace(s, { name: 'Website' });
    // Cara is in it.
    const summer = await createSpace(s, { name: 'Summer campaign' });
    await addMember(s, summer, cara.id);
    // Ben is in a closed space in it, which Ana has left, so she doesn't see it.
    const board = await createSpace(s, { name: 'Old board' });
    const minutes = await createSpace(s, { name: 'Minutes', parentId: board, closed: true });
    await addMember(s, minutes, ben.id, 'admin');
    await removeMember(s, minutes, ana.id);
    // Cara has it through Acme.
    const acme = await createSpace(s, { name: 'Acme' });
    await addMember(s, acme, cara.id);
    const site = await createSpace(s, { name: 'Old site', parentId: acme });
    const banners = await createSpace(s, { name: 'Banners', parentId: site });
    const page = await createPage(s, { spaceId: summer, title: 'Summer plan', shared: true });
    await writeItem(s, { pageId: page, body: 'The summer campaign starts in June.', shared: true });
    return { website, summer, board, minutes, acme, site, banners };
  });
  for (const space of [spaces.summer, spaces.board, spaces.site]) assert.equal((await archive(ana, space)).status, 200);
  const before = await admin`select id, parent_id, archived_at from spaces where id in ${admin(Object.values(spaces))} order by id`;
  const members = await admin`select space_id, person_id, role from memberships where space_id in ${admin(Object.values(spaces))} order by space_id, person_id`;

  const refusal = async (who: Member, space: string, status: number, message: RegExp) => {
    const shown = await takes(who, space);
    assert.equal(shown.status, 200);
    assert.match(shown.body.refused, message);
    const answer = await remove(who, space);
    assert.equal(answer.status, status, JSON.stringify(answer.body));
    assert.match(answer.body.message, message);
  };
  await refusal(ana, spaces.website, 400, /^Archive Website before deleting it\.$/);
  await refusal(ana, ana.personalSpaceId, 403, /^Your personal space can’t be deleted\.$/);
  await refusal(ana, spaces.banners, 400, /^It’s archived with Old site\. To delete it on its own, reopen Old site and archive Banners itself\.$/);
  for (const [space, name] of [[spaces.summer, 'Summer campaign'], [spaces.board, 'Old board'], [spaces.site, 'Old site']]) {
    await refusal(ana, space, 403, new RegExp(`^Others can open ${name} or a space in it, and have their own private side there, so it can’t be deleted\\.$`));
  }
  await refusal(cara, spaces.site, 403, /^Only Old site’s admins delete it\.$/);

  // The database refuses each of them on its own, too.
  await assert.rejects(deleteStraight(direct(), spaces.website), { code: '23514' });
  for (const space of [spaces.summer, spaces.board, spaces.site]) await assert.rejects(deleteStraight(direct(), space), refused);
  await assert.rejects(deleteStraight({ ...cara, direct: true }, spaces.site), refused);
  await assert.rejects(as(cara, (s) => s.tx`select space_others(${spaces.site}::uuid)`), refused, 'only its admins ask');
  // A personal space is never archived, but even archived, it stays.
  await admin`update spaces set archived_at = now() where id = ${ana.personalSpaceId}`;
  await assert.rejects(deleteStraight(direct(), ana.personalSpaceId), { code: '23514' });
  await admin`update spaces set archived_at = null where id = ${ana.personalSpaceId}`;
  // And so does a space whose only one isn't its admin, which Homing never leaves.
  const orphan = await as(direct(), (s) => createSpace(s, { name: 'Orphan' }));
  assert.equal((await archive(ana, orphan)).status, 200);
  await admin`update memberships set role = 'member' where space_id = ${orphan} and person_id = ${ana.id}`;
  await assert.rejects(deleteStraight(direct(), orphan), refused);
  assert.equal((await remove(ana, orphan)).status, 403);

  assert.deepEqual([...(await admin`select id, parent_id, archived_at from spaces where id in ${admin(Object.values(spaces))} order by id`)], [...before]);
  assert.deepEqual([...(await admin`select space_id, person_id, role from memberships where space_id in ${admin(Object.values(spaces))} order by space_id, person_id`)], [...members]);
  assert.equal((await admin`select count(*)::int from content where space_id = ${spaces.summer}`)[0].count, 2);
  assert.equal((await admin`select count(*)::int from spaces where id = ${orphan} or id = ${ana.personalSpaceId}`)[0].count, 2);
});

test('an assistant can’t delete a space', async () => {
  const old = await as(direct(), (s) => createSpace(s, { name: 'Old notes' }));
  assert.equal((await archive(ana, old)).status, 200);
  await assert.rejects(deleteStraight({ person: ana.id, agent: 'Claude' }, old), refused);
  await assert.rejects(deleteStraight(ana, old), refused, 'not without acting directly');
  const asked = await claude.call('act', { action: 'space.delete', input: { space: `space:${old}` } });
  assert.equal(asked.failed, true, asked.text);
  assert.equal((await admin`select count(*)::int from spaces where id = ${old}`)[0].count, 1);
  // Ana herself can.
  assert.equal((await remove(ana, old)).status, 200);
  assert.equal((await admin`select count(*)::int from spaces where id = ${old}`)[0].count, 0);
});

test('a space that included its rules loses them, and a page moved out of it stays with its history', async () => {
  // Ana's style guide, created by approving her assistant's suggestion, with a rule her personal
  // space includes, a skill Agency includes, and a space in it she moved to her personal space.
  const suggested = await claude.call('act', { action: 'space.suggest', input: { name: 'Style guide', who: 'with others', why: 'You keep a house style.' } });
  const suggestion = /proposal:([0-9a-f-]{36})/.exec(suggested.text)![1];
  assert.equal((await ana.browser.json(`/api/proposals/${suggestion}/decide`, { approve: true })).status, 200);
  const [{ spaceCreated: style }] = await admin<{ spaceCreated: string }[]>`select space_created from proposals where id = ${suggestion}`;
  const made = await as(direct(), async (s) => {
    await addRule(s, { spaceId: style, kind: 'requirement', body: 'Write headlines in sentence case.', shared: true });
    const skill = await saveSkill(s, { spaceId: style, files: [{ path: 'SKILL.md', body: '---\nname: press-release\ndescription: Writes a press release in the house style\n---\n' }], shared: true });
    const agency = await createSpace(s, { name: 'Agency' });
    await addMember(s, agency, cara.id);
    const includes = [
      await addInclude(s, { spaceId: ana.personalSpaceId, included: { space: style } }),
      await addInclude(s, { spaceId: agency, included: { skill: skill.pageId }, shared: true }),
    ];
    const drafts = await createSpace(s, { name: 'Drafts', parentId: style });
    await moveSpace(s, drafts, ana.personalSpaceId);
    const source = await addSource(s, { spaceId: style, reference: 'Style meeting', excerpt: 'Headlines go in sentence case.' });
    const page = await createPage(s, { spaceId: style, title: 'Headline notes' });
    const item = await writeItem(s, { pageId: page, body: 'Sentence case reads calmer.', sources: [source.id] });
    return { skill: skill.pageId, agency, includes: includes.map((include) => include.id), drafts, page, item: item.id };
  });
  // Her assistant moved her notes out, and proposed including the skill in her personal space too.
  const proposal = await as({ person: ana.id, agent: 'Claude' }, async (s) => {
    await movePage(s, made.page, ana.personalSpaceId);
    return proposeInclude(s, { action: 'add include', spaceId: ana.personalSpaceId, included: { skill: made.skill } });
  });
  assert.ok((await as(ana, (s) => rulesFor(s, ana.personalSpaceId))).some((rule) => rule.body === 'Write headlines in sentence case.'));
  assert.ok((await as(ana, (s) => skillsFor(s, made.agency))).some((skill) => skill.name === 'press-release'));

  // Only deleting it sets what created it to nothing: nobody does that for a space that's there.
  await assert.rejects(as(direct(), (s) => s.tx`update proposals set space_created = null where id = ${suggestion}`), { code: '23514' });

  assert.equal((await archive(ana, style)).status, 200);
  const seen = (await takes(ana, style)).body;
  assert.deepEqual(seen.includedIn.map((space: { name: string }) => space.name).sort(), ['Agency', 'your personal space']);
  // Her notes, moved out, still cite the source kept there.
  assert.equal(seen.citedElsewhere, 1);
  assert.equal((await remove(ana, style)).status, 200);

  // The includes ended, pointing to nothing, and nothing of the guide applies anywhere.
  assert.ok(!(await as(ana, (s) => rulesFor(s, ana.personalSpaceId))).some((rule) => rule.body === 'Write headlines in sentence case.'));
  assert.ok(!(await as(ana, (s) => skillsFor(s, made.agency))).some((skill) => skill.name === 'press-release'));
  const ended = await admin`select removed_at is not null as ended, space_included, skill_included from includes where id in ${admin(made.includes)}`;
  assert.deepEqual([...ended], [{ ended: true, spaceIncluded: null, skillIncluded: null }, { ended: true, spaceIncluded: null, skillIncluded: null }]);

  // Her notes stay, without the source they cited, and say where they came from was deleted.
  const page = await ana.browser.json(`/api/pages/${made.page}`);
  assert.equal(page.status, 200);
  assert.deepEqual([page.body.moved.from, page.body.moved.deleted, page.body.moved.agent], [null, true, 'Claude']);
  assert.match(JSON.stringify(page.body.items), /Sentence case reads calmer/);
  assert.equal((await admin`select count(*)::int from citations where content_id = ${made.item}`)[0].count, 0);
  assert.match((await claude.call('read', { ref: `page:${made.page}` })).text, /Moved here from a space that has since been deleted by Claude on /);
  // So does the space she moved out of it.
  assert.match((await claude.call('context', { request: 'drafts', space: `space:${made.drafts}` })).text, /Moved here from a space that has since been deleted by the user on /);

  // The suggestion that created it names no space now, and the proposal to include its skill has nothing to include.
  assert.equal((await ana.browser.json(`/api/proposals/${suggestion}`)).status, 200);
  assert.deepEqual([...(await admin`select space_created from proposals where id = ${suggestion}`)], [{ spaceCreated: null }]);

  const waiting = await ana.browser.json(`/api/proposals/${proposal.id}`);
  assert.equal(waiting.status, 200);
  assert.equal(waiting.body.proposal.include.open, false);
  assert.notEqual((await ana.browser.json(`/api/proposals/${proposal.id}/decide`, { approve: true, shown: waiting.body.proposal.include.shown })).status, 200);
  assert.equal((await admin`select count(*)::int from includes where space_id = ${ana.personalSpaceId} and removed_at is null`)[0].count, 0);
});
