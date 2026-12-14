// Moving a space (spec §1), through an assistant. Within the personal space, or from a shared space
// the user is an admin of into another they're an admin of. Where a space is decides who has it and
// which rules reach it, so a move that changes either for anyone else waits for the user, who sees
// what changes before they decide. Everything in it, and in the spaces in it, goes with it.

import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { authDatabaseUrl } from '../src/db.ts';
import { addRule } from '../src/guidance.ts';
import { createPage, writeItem } from '../src/knowledge.ts';
import { setModelProcessing } from '../src/model.ts';
import { decide } from '../src/proposals.ts';
import { startServer, type Homing } from '../src/server.ts';
import { addMember, archiveSpace, createSpace } from '../src/spaces.ts';
import { addTask } from '../src/tasks.ts';
import { Assistant, assistants, testAssistants } from './assistant.ts';
import { admin, as, db, member, refused, type Member } from './helpers.ts';
import { inTestDatabase } from './reset.ts';

let homing: Homing;
let ana: Member, cara: Member, ben: Member;
let acme: string, board: string, globex: string;
let claude: Awaited<ReturnType<Assistant['open']>>;

const proposalIn = (text: string) => /proposal:([0-9a-f-]{36})/.exec(text)?.[1];
const shown = async (who: Member, proposal: string) => (await who.browser.json(`/api/proposals/${proposal}`)).body.proposal;
const parentOf = async (space: string) => (await admin`select parent_id from spaces where id = ${space}`)[0].parentId as string | null;
const opens = async (who: Member, path: string) => (await who.browser.json(path)).status === 200;
const move = (space: string, to: string, why?: string) => claude.call('act', { action: 'space.move', input: { space: `space:${space}`, to, ...(why && { why }) } });

before(async () => {
  homing = await startServer(db, { port: 0, host: '127.0.0.1', authDatabase: inTestDatabase(authDatabaseUrl), ...testAssistants });
  [ana, cara, ben] = [await member(homing.url, 'Ana'), await member(homing.url, 'Cara'), await member(homing.url, 'Ben')];
  // Acme, where Cara works with Ana, with its board, which only Ana and Ben are in. And Globex, Ana and Ben's.
  ({ acme, board, globex } = await as({ ...ana, direct: true }, async (s) => {
    const acme = await createSpace(s, { name: 'Acme' });
    await addMember(s, acme, cara.id);
    await addRule(s, { spaceId: acme, kind: 'preference', body: 'Write to Acme in English.', shared: true });
    const board = await createSpace(s, { name: 'Board', parentId: acme, closed: true });
    await addMember(s, board, ben.id);
    await addRule(s, { spaceId: board, kind: 'requirement', body: 'Board matters stay in the board.', shared: true });
    const globex = await createSpace(s, { name: 'Globex' });
    await addMember(s, globex, ben.id);
    await addRule(s, { spaceId: globex, kind: 'preference', body: 'Invoice Globex in NOK.', shared: true });
    return { acme, board, globex };
  }));
  const assistant = new Assistant(homing.url, assistants.claude);
  await assistant.connect(ana.browser);
  claude = await assistant.open();
});

after(() => homing.close());

test('a space in the personal space moves at once, with the spaces in it, and the rules from where it was stop applying', async () => {
  const { home, garden, kitchen, tiles } = await as({ ...ana, direct: true }, async (s) => {
    const home = await createSpace(s, { name: 'Home', parentId: ana.personalSpaceId });
    await addRule(s, { spaceId: home, kind: 'preference', body: 'Keep renovation notes in Norwegian.' });
    const garden = await createSpace(s, { name: 'Garden', parentId: ana.personalSpaceId });
    const kitchen = await createSpace(s, { name: 'Kitchen', parentId: home });
    const tiles = await createSpace(s, { name: 'Tiles', parentId: kitchen });
    const page = await createPage(s, { spaceId: tiles, title: 'Tile quotes' });
    await writeItem(s, { pageId: page, body: 'Flisekompaniet quoted 12,000.' });
    return { home, garden, kitchen, tiles };
  });
  const answer = await move(kitchen, 'Garden');
  assert.equal(answer.failed, false, answer.text);
  assert.match(answer.text, new RegExp(`^Moved Kitchen \\(space:${kitchen}\\) from Home \\(space:${home}\\) into Garden \\(space:${garden}\\), with everything in it\\. Only the user has it\\.`));
  assert.match(answer.text, /These rules stop applying there: Preference, from Home, private: "Keep renovation notes in Norwegian\."/);
  assert.deepEqual([await parentOf(kitchen), await parentOf(tiles)], [garden, kitchen]);
  // Still only hers, everything in it too, and the rule from Home no longer reaches the tiles.
  assert.deepEqual((await admin`select distinct private_to from spaces where id in ${admin([kitchen, tiles])}`).map((row) => row.privateTo), [ana.id]);
  const tilesContext = (await claude.call('context', { request: 'tile quotes', space: `space:${tiles}` })).text;
  assert.match(tilesContext, /Tile quotes/);
  assert.doesNotMatch(tilesContext, /Keep renovation notes in Norwegian/);
  assert.match((await claude.call('read', { ref: `space:${kitchen}` })).text, new RegExp(`Moved here from Home \\(space:${home}\\) by the user through Claude on `));
});

test('a move that takes a space from someone waits for the user, says who, and once approved they see nothing of it or below it', async () => {
  const { iben, notes, plan, task } = await as({ ...ana, direct: true }, async (s) => {
    const iben = await createSpace(s, { name: 'Iben', parentId: acme });
    const plan = await createPage(s, { spaceId: iben, title: 'Iben plan', shared: true });
    await writeItem(s, { pageId: plan, body: 'Iben starts in March.', shared: true });
    const task = await addTask(s, { spaceId: iben, title: 'Order Iben a laptop', shared: true });
    const notes = await createSpace(s, { name: 'Iben notes', parentId: iben });
    const notesPage = await createPage(s, { spaceId: notes, title: 'Onboarding', shared: true });
    await writeItem(s, { pageId: notesPage, body: 'Iben meets the team on day one.', shared: true });
    return { iben, notes, plan, task: task.id };
  });
  assert.ok(await opens(cara, `/api/spaces/${iben}`), 'Cara has it through Acme');

  const answer = await move(iben, 'Board', 'Only the board follows Iben now.');
  assert.equal(answer.failed, false, answer.text);
  assert.match(answer.text, /^Waiting for the user's approval \(proposal:[0-9a-f-]{36}\), since moving Iben into Board changes it for others too\. Nothing has moved yet\./);
  assert.match(answer.text, /Ben gains access to it and a space in it\. Cara loses access to it and a space in it\./);
  assert.match(answer.text, /These rules start applying in it and the spaces in it: Requirement, from Board: "Board matters stay in the board\." /);
  const proposal = proposalIn(answer.text)!;
  assert.equal(await parentOf(iben), acme, 'nothing moves before Ana decides');
  assert.match((await move(iben, 'Globex')).text, /already waits for the user/);

  // The decision shows from where to where, and what changes, to Ana alone.
  const view = await shown(ana, proposal);
  assert.equal(view.action, 'move');
  assert.deepEqual([view.space, view.move.from, view.move.into, view.move.why, view.move.problem], ['Iben', { name: 'Acme', path: 'Acme' }, { name: 'Board', path: 'Acme › Board' }, 'Only the board follows Iben now.', null]);
  assert.deepEqual([view.move.effects.gain.map((one: { name: string }) => one.name), view.move.effects.lose.map((one: { name: string }) => one.name)], [['Ben'], ['Cara']]);
  assert.deepEqual(view.move.effects.rulesStart.map((rule: { text: string; from: string }) => [rule.text, rule.from]), [['Board matters stay in the board.', 'Board']]);
  assert.deepEqual(view.move.effects.rulesStop, []);
  assert.equal((await cara.browser.json(`/api/proposals/${proposal}`)).status, 404);
  assert.match((await claude.call('read', { ref: `proposal:${proposal}` })).text, /^Move the space from Acme into Acme › Board \(space:[0-9a-f-]{36}\)\. Ben gains access[\s\S]*Waiting for the user's approval until/);

  // Only Ana decides it, never her assistant, and her assistant can't move it either.
  await assert.rejects(as({ person: ana.id, agent: 'Claude' }, (s) => s.tx`update proposals set state = 'approved' where id = ${proposal}::uuid`), refused);
  await assert.rejects(as({ person: ana.id, agent: 'Claude' }, (s) => s.tx`select move_space(${iben}::uuid, ${board}::uuid)`), refused);
  await assert.rejects(as({ person: ana.id, agent: 'Claude' }, (s) => decide(s, proposal, { approve: true, shown: view.move.shown })));
  assert.equal(await parentOf(iben), acme);

  const approved = await ana.browser.json(`/api/proposals/${proposal}/decide`, { approve: true, shown: view.move.shown });
  assert.equal(approved.status, 200, JSON.stringify(approved.body));
  assert.equal(approved.body.proposal.state, 'approved');
  assert.deepEqual([await parentOf(iben), await parentOf(notes)], [board, iben]);
  assert.match((await claude.call('read', { ref: `proposal:${proposal}` })).text, /The user moved it on .+, with everything in it/);

  // Cara sees nothing of it, nor of what's below it, through the app or search.
  for (const path of [`/api/spaces/${iben}`, `/api/spaces/${notes}`, `/api/pages/${plan}`]) assert.equal(await opens(cara, path), false, path);
  const caraSpaces = ((await cara.browser.json('/api/spaces')).body.spaces as { id: string }[]).map((space) => space.id);
  assert.ok(!caraSpaces.includes(iben) && !caraSpaces.includes(notes));
  assert.doesNotMatch(JSON.stringify((await cara.browser.json('/api/search?q=Iben')).body), /Iben starts|laptop|meets the team/);
  // Ben has it now, with what's shared in it and below it.
  assert.ok(await opens(ben, `/api/pages/${plan}`));
  assert.ok(await opens(ben, `/api/spaces/${notes}`));
  assert.ok(((await ben.browser.json(`/api/spaces/${iben}/tasks`)).body.open as { id: string }[]).some((one) => one.id === task));

  // Where it was is Ben's to see, as someone who could open it when it moved, and never Cara's.
  const moves = (who: Member) => as(who, (s) => s.tx`select moved_from, moved_to, moved_by from space_moves where space_id = ${iben}::uuid`);
  assert.deepEqual((await moves(ben)).map((row) => [row.movedFrom, row.movedTo, row.movedBy]), [[acme, board, ana.id]]);
  assert.deepEqual([...(await moves(cara))], []);
  await assert.rejects(as(ben, (s) => s.tx`select seen_by from space_moves`), refused);
  assert.match((await claude.call('read', { ref: `space:${iben}` })).text, new RegExp(`Moved here from Acme \\(space:${acme}\\) by the user on `));
});

test('everyone in the space it goes in gains it, except through a closed space, and the rules there apply instead', async () => {
  const { payroll, website } = await as({ ...ana, direct: true }, async (s) => ({
    payroll: await createSpace(s, { name: 'Payroll', parentId: acme, closed: true }),
    website: await createSpace(s, { name: 'Website', parentId: acme }),
  }));
  // Closed, and only Ana's: Ben in Globex doesn't get it, so it moves at once, and only her rules change.
  const atOnce = await move(payroll, 'Globex');
  assert.match(atOnce.text, /^Moved Payroll .+ Only the user has it\./);
  assert.match(atOnce.text, /These rules start applying in it and the spaces in it: Preference, from Globex: "Invoice Globex in NOK\." These rules stop applying there: Preference, from Acme: "Write to Acme in English\."$/);
  assert.equal(await parentOf(payroll), globex);
  assert.equal(await opens(ben, `/api/spaces/${payroll}`), false);
  const rules = (await claude.call('context', { request: 'salaries', space: `space:${payroll}` })).text;
  assert.match(rules, /Invoice Globex in NOK/);
  assert.doesNotMatch(rules, /Write to Acme in English/);

  // Open, it goes to everyone in Globex, and away from everyone in Acme.
  const answer = await move(website, `space:${globex}`);
  assert.match(answer.text, /Ben gains access .+ Cara loses access/);
  const proposal = proposalIn(answer.text)!;
  const view = await shown(ana, proposal);
  assert.deepEqual(view.move.effects.rulesStop.map((rule: { text: string }) => rule.text), ['Write to Acme in English.']);
  assert.equal((await ana.browser.json(`/api/proposals/${proposal}/decide`, { approve: true, shown: view.move.shown })).status, 200);
  assert.ok(await opens(ben, `/api/spaces/${website}`));
  assert.equal(await opens(cara, `/api/spaces/${website}`), false);
  // Ben's assistant gets Globex's rules there, never Acme's.
  const bens = new Assistant(homing.url, assistants.claude);
  await bens.connect(ben.browser);
  const context = (await (await bens.open()).call('context', { request: 'the website', space: `space:${website}` })).text;
  assert.match(context, /Invoice Globex in NOK/);
  assert.doesNotMatch(context, /Write to Acme in English/);
  // He could open it once it moved, so he sees that it did, though not from where.
  assert.match(context, /Moved here from a space the user can't open by Ana on /);
});

test('a move is refused, saying why, when it can’t be made, and nothing changes', async () => {
  const { kitchen, sales, old, scratch, crowded, apps } = await as({ ...ana, direct: true }, async (s) => {
    const kitchen = await createSpace(s, { name: 'Kitchen 2', parentId: ana.personalSpaceId });
    const sales = await createSpace(s, { name: 'Sales', parentId: acme });
    const old = await createSpace(s, { name: 'Old clients' });
    await archiveSpace(s, old, true);
    // Shared, but only Ana's, with nothing in it but her own: it may go in her personal space.
    const scratch = await createSpace(s, { name: 'Scratch' });
    // Only Ana's too, but with something on its shared side, which a personal space has none of.
    const crowded = await createSpace(s, { name: 'Crowded' });
    const page = await createPage(s, { spaceId: crowded, title: 'Shared notes', shared: true });
    await writeItem(s, { pageId: page, body: 'Everyone may read this.', shared: true });
    const apps = await createSpace(s, { name: 'Sales', parentId: globex });
    return { kitchen, sales, old, scratch, crowded, apps };
  });
  const team = await as({ ...cara, direct: true }, async (s) => {
    const team = await createSpace(s, { name: 'Cara’s team' });
    await addMember(s, team, ana.id);
    return team;
  });
  const refusals: [string, string, RegExp][] = [
    [ana.personalSpaceId, `space:${globex}`, /^Your personal space stays where it is\. Nothing moved\.$/],
    [sales, `space:${sales}`, /^Sales can’t go inside itself or a space in it\. Nothing moved\.$/],
    [acme, `space:${board}`, /^Acme can’t go inside itself or a space in it\. Nothing moved\.$/],
    [sales, `space:${old}`, /^Old clients is archived\. Reopen it before moving anything into it\. Nothing moved\. Ask the user whether to reopen it first\.$/],
    [sales, `space:${ana.personalSpaceId}`, /^Others have Sales, so it can’t go in your personal space: they would lose it, and what’s theirs in it with it\. Nothing moved\.$/],
    [kitchen, `space:${acme}`, /^Kitchen 2 is in your personal space, so only you have it\. Sharing it with others is a decision of its own.+ Propose it with space\.share/],
    [sales, `space:${team}`, /^Only Cara’s team’s admins put spaces in it: Cara\. Nothing moved\. The user can ask one of them\.$/],
    [team, `space:${globex}`, /^Only Cara’s team’s admins move it: Cara\. Nothing moved\./],
    [sales, `space:${globex}`, new RegExp(`^There’s already a space called Sales in Globex\\. Rename one of them first\\. Nothing moved\\. It's space:${apps}\\.$`)],
    [sales, `space:${acme}`, /^Sales is in Acme already\. Nothing moved\.$/],
    [crowded, `space:${ana.personalSpaceId}`, /^Something in it is shared or someone else's, and a personal space holds only what's yours\. Nothing moved\.$/],
  ];
  for (const [space, to, why] of refusals) {
    const answer = await claude.call('act', { action: 'space.move', input: { space: `space:${space}`, to } });
    assert.equal(answer.failed, true, answer.text);
    assert.match(answer.text, why);
  }
  assert.deepEqual([await parentOf(sales), await parentOf(kitchen), await parentOf(crowded)], [acme, ana.personalSpaceId, null]);
  assert.equal((await admin`select count(*)::int as n from space_moves where space_id in ${admin([sales, kitchen, acme, team, crowded])}`)[0].n, 0);

  // A shared space only Ana has, with nothing in it but hers, goes in her personal space at once, and is hers alone there.
  assert.match((await move(scratch, `space:${ana.personalSpaceId}`)).text, /^Moved Scratch .+ into the user's personal space/);
  assert.deepEqual((await admin`select parent_id, private_to from spaces where id = ${scratch}`).map((row) => [row.parentId, row.privateTo]), [[ana.personalSpaceId, ana.id]]);

  // Straight against the database too, even editing directly.
  const direct = { ...ana, direct: true as const };
  await assert.rejects(as(direct, (s) => s.tx`select move_space(${sales}::uuid, ${cara.personalSpaceId}::uuid)`), refused);
  await assert.rejects(as(direct, (s) => s.tx`select move_space(${sales}::uuid, ${team}::uuid)`), refused);
  await assert.rejects(as(direct, (s) => s.tx`select move_space(${acme}::uuid, ${board}::uuid)`), { code: '23514' });
  await assert.rejects(as(direct, (s) => s.tx`select move_space(${kitchen}::uuid, ${acme}::uuid)`), { code: '23514' });
  await assert.rejects(as(direct, (s) => s.tx`select move_space(${sales}::uuid, ${ana.personalSpaceId}::uuid)`), refused);
  await assert.rejects(as(direct, (s) => s.tx`select move_space(${crowded}::uuid, ${ana.personalSpaceId}::uuid)`), { code: '23514' });
  await assert.rejects(as(direct, (s) => s.tx`update spaces set parent_id = ${globex} where id = ${sales}`), refused);
  assert.deepEqual([await parentOf(sales), await parentOf(acme)], [acme, null]);
});

test('what changes after it was shown means the move can only be declined, saying what changed', async () => {
  const jonas = await member(homing.url, 'Jonas');
  const events = await as({ ...ana, direct: true }, (s) => createSpace(s, { name: 'Events', parentId: acme }));
  const proposal = proposalIn((await move(events, 'Globex')).text)!;
  const first = await shown(ana, proposal);
  assert.equal(first.move.problem, null);

  // Jonas joins Acme meanwhile, so moving it would take it from him too.
  await as({ ...ana, direct: true }, (s) => addMember(s, acme, jonas.id));
  const now = await shown(ana, proposal);
  assert.equal(now.move.problem, 'Since this was proposed, who loses access changed.');
  assert.deepEqual(now.move.effects.lose.map((one: { name: string }) => one.name).sort(), ['Cara', 'Jonas']);
  assert.match((await claude.call('read', { ref: `proposal:${proposal}` })).text, /can't be approved as it is: Since this was proposed, who loses access changed\. Nothing has moved\./);
  const approving = await ana.browser.json(`/api/proposals/${proposal}/decide`, { approve: true, shown: first.move.shown });
  assert.equal(approving.status, 409);
  assert.match(approving.body.message, /^Since this was proposed, who loses access changed\. Nothing moved\.$/);
  assert.equal(await parentOf(events), acme);

  // Nor does approving run anything but what was shown.
  await as({ ...ana, direct: true }, async (s) => s.tx`select remove_member(${acme}::uuid, ${jonas.id}::uuid)`);
  assert.equal((await shown(ana, proposal)).move.problem, null);
  assert.equal((await ana.browser.json(`/api/proposals/${proposal}/decide`, { approve: true, shown: '{}' })).status, 409);
  assert.equal(await parentOf(events), acme);

  // Declined, it stays where it is.
  assert.equal((await ana.browser.json(`/api/proposals/${proposal}/decide`, { approve: false })).status, 200);
  assert.equal(await parentOf(events), acme);
  assert.match((await claude.call('read', { ref: `proposal:${proposal}` })).text, /The user kept it where it is, on .+ Nothing moved/);
});

test('model processing off above a space stays off once it moves, as sharing keeps it', async () => {
  const { legal, contracts } = await as({ ...ana, direct: true }, async (s) => {
    const legal = await createSpace(s, { name: 'Legal', parentId: acme, closed: true });
    await setModelProcessing(s, legal, false);
    return { legal, contracts: await createSpace(s, { name: 'Contracts', parentId: legal, closed: true }) };
  });
  const answer = await move(contracts, 'Globex');
  assert.match(answer.text, /^Moved Contracts .+ Model processing stays off in it\./);
  const [row] = await admin`select parent_id, model_off_at, model_off_by from spaces where id = ${contracts}`;
  assert.deepEqual([row.parentId, row.modelOffAt !== null, row.modelOffBy], [globex, true, ana.id]);
  assert.ok(legal);
});
