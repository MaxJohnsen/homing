// Skills over MCP (spec §2, §10). An assistant that takes skills from the servers it connects to,
// as Claude Code does, gets the person's skills as skills of its own: every one its `read` gets,
// each once and whole, at an address of its own, but not one in a space they see archived or one
// another with its name is used instead of in its own space, which still open by their address,
// Homing's skill for learning from a mailbox when it's offered to them, and its skills for onboarding
// a project and organizing a space, which everyone gets unless their own with its name applies everywhere. Ana runs Acme, with
// the Website project below it; Cara is her colleague there, and Gunnar, from the client, is only
// in a closed workshop below it. Microsoft is a stand-in.

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { after, before, mock, test } from 'node:test';
import { authDatabaseUrl } from '../src/db.ts';
import { startServer, type Homing } from '../src/server.ts';
import { removeSkill, saveSkill } from '../src/skills.ts';
import { addMember, archiveSpace, createSpace } from '../src/spaces.ts';
import { Assistant, skillAnswers, takesSkills, testAssistants, unknownSkillAnswers } from './assistant.ts';
import { admin, as, db, member, type Member } from './helpers.ts';
import { MicrosoftStandIn } from './microsoft.ts';
import { inTestDatabase } from './reset.ts';

let microsoft: MicrosoftStandIn;
let homing: Homing;

before(async () => {
  microsoft = await new MicrosoftStandIn().start();
  homing = await startServer(db, { port: 0, host: '127.0.0.1', authDatabase: inTestDatabase(authDatabaseUrl), microsoft: microsoft.settings(), ...testAssistants });
});

after(async () => {
  await homing.close();
  await microsoft.close();
});

const direct = (who: Member) => ({ person: who.id, direct: true as const });

const skillMd = (name: string, description: string) => `---\nname: ${name}\ndescription: ${description}\n---\n\n1. Collect what changed.\n2. Write it in two sentences.\n`;

/** A new conversation in someone's assistant, which takes skills from Homing. */
async function assistantOf(who: Member, url = homing.url) {
  const assistant = new Assistant(url);
  await assistant.connect(who.browser);
  return assistant.open(takesSkills);
}

type Session = Awaited<ReturnType<typeof assistantOf>>;

const uri = (pageId: string, name: string, path = 'SKILL.md') => `skill://${pageId}/${name}/${path}`;

/** The address of one of Homing's own skills, whose reference is made from its name. */
function homingUri(name: string) {
  const hash = createHash('sha256').update(`homing skill ${name}`).digest('hex');
  return uri([hash.slice(0, 8), hash.slice(8, 12), hash.slice(12, 16), hash.slice(16, 20), hash.slice(20, 32)].join('-'), name);
}
const onboarding = homingUri('onboard-a-project');
const organizing = homingUri('organize-a-space');

/** The addresses listed, but Homing's skills that everyone gets, as the test of them shows. */
const listed = async ({ skills }: Session) => (await skills.list()).skills.map((skill) => skill.uri).filter((address) => address !== onboarding && address !== organizing).sort();

/** Ana's Acme with the Website below it, which Cara also works in, and a closed workshop below it that Gunnar is in. */
async function acme() {
  const [ana, cara, gunnar] = [await member(homing.url, 'Ana'), await member(homing.url, 'Cara'), await member(homing.url, 'Gunnar')];
  const spaces = await as(direct(ana), async (s) => {
    const acme = await createSpace(s, { name: 'Acme' });
    await addMember(s, acme, cara.id);
    const website = await createSpace(s, { name: 'Website', parentId: acme });
    const workshop = await createSpace(s, { name: 'Workshop', parentId: acme, closed: true });
    await addMember(s, workshop, gunnar.id);
    return { acme, website, workshop };
  });
  return { ana, cara, gunnar, ...spaces };
}

test('an assistant that takes skills gets each of the person’s skills as its own, whole, and nothing about where it applies', async () => {
  const { ana, acme: space, website } = await acme();
  const files = {
    'SKILL.md': skillMd('status-report', 'Writes the weekly status report for a client.'),
    'references/tone.md': 'Plain and short. No exclamation marks.\n',
    'references/Q&A notes.md': 'Answer the board’s questions first.\n',
    'references/glossary.txt': '\uFEFFBoard: the steering group\n',
    'scripts/count.py': 'import sys\nprint(len(sys.stdin.read().split()))\n',
  };
  const { report, websiteReport, invoice } = await as(direct(ana), async (s) => ({
    report: await saveSkill(s, { spaceId: space, files: Object.entries(files).map(([path, body]) => ({ path, body })), shared: true }),
    // Another with its name, set below, which replaces it there, and one in her personal space.
    websiteReport: await saveSkill(s, { spaceId: website, files: [{ path: 'SKILL.md', body: skillMd('status-report', 'Writes the website’s status report.') }] }),
    invoice: await saveSkill(s, { spaceId: ana.personalSpaceId, files: [{ path: 'SKILL.md', body: skillMd('invoice', 'Prepares an invoice.') }] }),
  }));
  const claude = new Assistant(homing.url);
  await claude.connect(ana.browser);
  const anas = await claude.open(takesSkills);
  assert.equal(anas.skills.supported, true);
  assert.equal(anas.skills.directoryRead, false);

  // Each skill once, by its own reference, so the two with one name stay two; private, and never kept.
  const listing = await anas.skills.list();
  assert.deepEqual([listing.ttlMs, listing.cacheScope], [0, 'private']);
  assert.deepEqual(await listed(anas), [uri(report.pageId, 'status-report'), uri(websiteReport.pageId, 'status-report'), uri(invoice.pageId, 'invoice')].sort());
  const entry = listing.skills.find((skill) => skill.uri === uri(report.pageId, 'status-report'))!;
  assert.deepEqual(entry.frontmatter, { name: 'status-report', description: 'Writes the weekly status report for a client.' });
  const got = await anas.skills.get(entry.uri);
  assert.deepEqual([got.skill, got.ttlMs, got.cacheScope], [entry, 0, 'private']);

  // Every file, listed with the digest and size of its bytes as they were imported, and read back as exactly those.
  assert.deepEqual(
    entry.resources !== 'dynamic' && entry.resources.map(({ uri: address, digest, size }) => [decodeURI(address), digest, size]),
    Object.entries(files)
      .map(([path, body]) => [uri(report.pageId, 'status-report', path), `sha256:${createHash('sha256').update(body).digest('hex')}`, Buffer.byteLength(body)])
      .sort(([a], [b]) => (a < b ? -1 : 1)),
  );
  for (const [path, body] of Object.entries(files)) {
    const file = await anas.skills.read(entry, encodeURI(path));
    assert.equal(file.verified, true, path);
    assert.deepEqual(Buffer.from(file.bytes), Buffer.from(body), path);
    assert.equal(file.mimeType, path.endsWith('.md') ? 'text/markdown' : 'text/plain', path);
  }
  // A file the skill doesn't have, or one of another skill's at this one's address, isn't there.
  for (const address of [uri(report.pageId, 'status-report', 'references/missing.md'), uri(report.pageId, 'invoice'), uri(invoice.pageId, 'status-report', 'references/tone.md')]) {
    assert.deepEqual(await skillAnswers(anas, address), await unknownSkillAnswers(anas, address), address);
  }
  // Skills come only this way: not among the resources listed, and never written to.
  assert.deepEqual((await anas.client.listResources()).resources, []);
  assert.deepEqual((await anas.client.listResourceTemplates()).resourceTemplates.map((template) => template.uriTemplate), ['skill://{+path}']);
  const [stored] = await admin`select count(*)::int as count from content where page_id in ${admin([report.pageId, websiteReport.pageId, invoice.pageId])}`;
  assert.equal(stored.count, 10);

  // Context still says which apply in a space, and read still opens them.
  const context = (await anas.call('context', { request: 'Write the status report', space: `space:${website}` })).text;
  assert.match(context, new RegExp(`^- status-report: Writes the website’s status report\\. \\(page:${websiteReport.pageId}\\)$`, 'm'));
  assert.ok((await anas.call('read', { ref: `page:${report.pageId}` })).text.includes(files['SKILL.md']));

  // An assistant on the protocol before 2026-07-28, which has no cache hints, gets the same.
  const older = await claude.open({ capabilities: takesSkills.capabilities });
  assert.equal(older.client.getNegotiatedProtocolVersion(), '2025-11-25');
  const olderListing = await older.skills.list();
  assert.deepEqual([olderListing.skills, olderListing.ttlMs], [listing.skills, undefined]);
  assert.equal((await older.skills.read(entry, 'references/tone.md')).text, files['references/tone.md']);
  for (const session of [anas, older]) await session.close();
});

test('a private skill reaches only its owner’s assistant, and a shared one everyone below, a closed space too', async () => {
  const { ana, cara, gunnar, acme: space, website, workshop } = await acme();
  const { report, own, minutes } = await as(direct(ana), async (s) => ({
    report: await saveSkill(s, { spaceId: space, files: [{ path: 'SKILL.md', body: skillMd('status-report', 'Writes Acme’s status report.') }], shared: true }),
    own: await saveSkill(s, { spaceId: website, files: [{ path: 'SKILL.md', body: skillMd('status-report', 'Ana’s way for the website.') }, { path: 'notes.md', body: 'Ana’s notes' }] }),
    minutes: await saveSkill(s, { spaceId: workshop, files: [{ path: 'SKILL.md', body: skillMd('minutes', 'Takes the workshop’s minutes.') }], shared: true }),
  }));
  const [anas, caras, gunnars] = [await assistantOf(ana), await assistantOf(cara), await assistantOf(gunnar)];
  assert.deepEqual(await listed(anas), [uri(report.pageId, 'status-report'), uri(own.pageId, 'status-report'), uri(minutes.pageId, 'minutes')].sort());
  assert.deepEqual(await listed(caras), [uri(report.pageId, 'status-report')]);
  // Gunnar can't open Acme, and still gets its skill, which reaches the workshop.
  assert.deepEqual(await listed(gunnars), [uri(report.pageId, 'status-report'), uri(minutes.pageId, 'minutes')].sort());
  const [shared] = (await gunnars.skills.list()).skills.filter((skill) => skill.uri === uri(report.pageId, 'status-report'));
  assert.match((await gunnars.skills.read(shared)).text!, /Writes Acme’s status report\./);

  // Ana's own skill is nobody else's to get, and the workshop's isn't Cara's, who isn't in it.
  for (const [chat, address] of [
    [caras, uri(own.pageId, 'status-report')],
    [caras, uri(own.pageId, 'status-report', 'notes.md')],
    [gunnars, uri(own.pageId, 'status-report')],
    [caras, uri(minutes.pageId, 'minutes')],
  ] as const) {
    assert.deepEqual(await skillAnswers(chat, address), await unknownSkillAnswers(chat, address), address);
  }
  // A skill removed is gone for everyone it reached, at once.
  await as(direct(ana), (s) => removeSkill(s, minutes.pageId));
  assert.deepEqual(await listed(gunnars), [uri(report.pageId, 'status-report')]);
  assert.deepEqual(await skillAnswers(gunnars, uri(minutes.pageId, 'minutes')), await unknownSkillAnswers(gunnars, uri(minutes.pageId, 'minutes')));
  for (const chat of [anas, caras, gunnars]) await chat.close();
});

test('an assistant isn’t offered a skill in a space the person sees archived, nor one another is used instead of in its own space, and still opens both', async () => {
  const { ana, cara, gunnar, acme: space, workshop } = await acme();
  const { report, mine, minutes, invoice } = await as(direct(ana), async (s) => ({
    report: await saveSkill(s, { spaceId: space, files: [{ path: 'SKILL.md', body: skillMd('status-report', 'Writes Acme’s status report.') }], shared: true }),
    // Ana's own with its name in Acme, which is used there instead of the shared one, for her.
    mine: await saveSkill(s, { spaceId: space, files: [{ path: 'SKILL.md', body: skillMd('status-report', 'Ana’s way for Acme.') }] }),
    minutes: await saveSkill(s, { spaceId: workshop, files: [{ path: 'SKILL.md', body: skillMd('minutes', 'Takes the workshop’s minutes.') }], shared: true }),
    invoice: await saveSkill(s, { spaceId: ana.personalSpaceId, files: [{ path: 'SKILL.md', body: skillMd('invoice', 'Prepares an invoice.') }] }),
  }));
  const [anas, caras, gunnars] = [await assistantOf(ana), await assistantOf(cara), await assistantOf(gunnar)];
  assert.deepEqual(await listed(anas), [uri(mine.pageId, 'status-report'), uri(minutes.pageId, 'minutes'), uri(invoice.pageId, 'invoice')].sort());
  assert.deepEqual(await listed(caras), [uri(report.pageId, 'status-report')]);
  assert.deepEqual(await listed(gunnars), [uri(report.pageId, 'status-report'), uri(minutes.pageId, 'minutes')].sort());

  // Ana archives Acme, and the spaces in it with it, so their skills aren't offered to anyone who sees that.
  await as(direct(ana), (s) => archiveSpace(s, space, true));
  assert.deepEqual(await listed(anas), [uri(invoice.pageId, 'invoice')]);
  assert.deepEqual(await listed(caras), []);
  // Gunnar, only in the closed workshop, can't see that Acme is archived, and learns nothing of it.
  assert.deepEqual(await listed(gunnars), [uri(report.pageId, 'status-report'), uri(minutes.pageId, 'minutes')].sort());

  // Each one still opens by its address, and with read.
  for (const skill of [report, mine, minutes]) {
    const { skill: entry } = await anas.skills.get(uri(skill.pageId, skill.name));
    assert.match((await anas.skills.read(entry)).text!, new RegExp(`^---\\nname: ${skill.name}\\n`));
    assert.ok((await anas.call('read', { ref: `page:${skill.pageId}` })).text.includes(skill.name));
  }
  assert.equal((await caras.skills.get(uri(report.pageId, 'status-report'))).skill.uri, uri(report.pageId, 'status-report'));
  for (const chat of [anas, caras, gunnars]) await chat.close();
});

test('a skill opens only at the address its entry gives, and one near it answers as a skill that isn’t there, whoever’s it is', async () => {
  const { ana, cara, acme: space } = await acme();
  const { report, talks } = await as(direct(ana), async (s) => ({
    report: await saveSkill(s, { spaceId: space, files: [{ path: 'SKILL.md', body: skillMd('status-report', 'Writes Acme’s status report.') }], shared: true }),
    talks: await saveSkill(s, { spaceId: ana.personalSpaceId, files: [{ path: 'SKILL.md', body: skillMd('salary-talks', 'Prepares Ana’s salary talks.') }] }),
  }));
  // A skill's folder with and without a slash, its name alone or as the folder, another scheme,
  // its reference in capitals, and its name or SKILL.md written with a percent sign.
  const near = (pageId: string, name: string) => [
    `skill://${pageId}/${name}`,
    `skill://${pageId}/${name}/`,
    name,
    `skill://${name}/SKILL.md`,
    `file:///${pageId}/${name}/SKILL.md`,
    `skill://${pageId.toUpperCase()}/${name}/SKILL.md`,
    `skill://${pageId}/%${name.charCodeAt(0).toString(16)}${name.slice(1)}/SKILL.md`,
    `skill://${pageId}/${name}/SKILL%2Emd`,
  ];
  const nobodys = near(crypto.randomUUID(), 'no-such-skill');
  const [anas, caras] = [await assistantOf(ana), await assistantOf(cara)];
  // Ana's own skills, the shared one Cara gets too, and Ana's private one, which Cara can't.
  for (const [chat, skill] of [[anas, report], [anas, talks], [caras, report], [caras, talks]] as const) {
    for (const [n, address] of near(skill.pageId, skill.name).entries()) {
      const answers = await skillAnswers(chat, address);
      assert.ok(answers.every((answer) => answer.startsWith('{"code":-32602,')), `${address}\n${answers.join('\n')}`);
      assert.deepEqual(answers, await skillAnswers(chat, nobodys[n]), address);
    }
  }
  for (const chat of [anas, caras]) await chat.close();
});

/** Someone connects their work mailbox in a space, all the way through Microsoft's page. */
async function connectMailbox(who: Member, space: string) {
  const account = { tenant: '7d2b1c9e-0000-4000-8000-0000000ac3e0', oid: crypto.randomUUID(), address: `${who.name.toLowerCase()}.${crypto.randomUUID()}@acme.test`, name: `${who.name} Berg` };
  const started = await who.browser.json(`/api/spaces/${space}/connections/microsoft`, {});
  const callback = new URL(microsoft.signIn(started.body.url as string, account));
  await who.browser.fetch(callback.pathname + callback.search);
}

test('Homing’s skill for learning from a mailbox comes with a connected mailbox, unless the person’s own with its name applies there', async () => {
  const { ana, cara, acme: space, website } = await acme();
  const anas = await assistantOf(ana);
  const skillFile = await readFile(new URL('../skills/learn-from-a-mailbox/SKILL.md', import.meta.url), 'utf8');

  // Without a mailbox, nobody gets it.
  assert.deepEqual(await listed(anas), []);
  await connectMailbox(ana, space);
  const listing = (await anas.skills.list()).skills.filter((skill) => skill.uri !== onboarding && skill.uri !== organizing);
  assert.deepEqual(listing.map((skill) => skill.frontmatter.name), ['learn-from-a-mailbox']);
  const [entry] = listing;
  assert.match(entry.uri, /^skill:\/\/[0-9a-f-]{36}\/learn-from-a-mailbox\/SKILL\.md$/);
  // It's the skill context points to for the mailbox, whole.
  const context = (await anas.call('context', { request: 'Learn from my mailbox', space: `space:${space}` })).text;
  assert.ok(context.includes(`follow the skill learn-from-a-mailbox (page:${entry.uri.slice('skill://'.length, 'skill://'.length + 36)})`), context);
  assert.equal((await anas.skills.read(entry)).text, skillFile);
  // A mailbox whose connection needs Ana to sign in again doesn't bring it, until she has.
  await admin`update connections set status = 'needs attention' where person_id = ${ana.id}`;
  assert.deepEqual(await listed(anas), []);
  assert.deepEqual(await skillAnswers(anas, entry.uri), await unknownSkillAnswers(anas, entry.uri));
  await admin`update connections set status = 'connected' where person_id = ${ana.id}`;
  assert.deepEqual(await listed(anas), [entry.uri]);
  // Cara, with no mailbox of her own, doesn't get it, though she works where Ana's is.
  const caras = await assistantOf(cara);
  assert.deepEqual(await listed(caras), []);
  assert.deepEqual(await skillAnswers(caras, entry.uri), await unknownSkillAnswers(caras, entry.uri));

  // Ana's own skill with its name, set only in the Website, doesn't apply where the mailbox is.
  const below = await as(direct(ana), (s) => saveSkill(s, { spaceId: website, files: [{ path: 'SKILL.md', body: skillMd('learn-from-a-mailbox', 'Ana’s way for the website.') }] }));
  assert.deepEqual(await listed(anas), [entry.uri, uri(below.pageId, 'learn-from-a-mailbox')].sort());
  // In her personal space it applies everywhere, so hers is offered instead.
  const mine = await as(direct(ana), (s) => saveSkill(s, { spaceId: ana.personalSpaceId, files: [{ path: 'SKILL.md', body: skillMd('learn-from-a-mailbox', 'Ana’s own way.') }] }));
  assert.deepEqual(await listed(anas), [uri(below.pageId, 'learn-from-a-mailbox'), uri(mine.pageId, 'learn-from-a-mailbox')].sort());
  assert.deepEqual(await skillAnswers(anas, entry.uri), await unknownSkillAnswers(anas, entry.uri));
  for (const chat of [anas, caras]) await chat.close();
});

test('Homing’s skills for onboarding a project and organizing a space come to everyone, wherever they are, unless the person’s own with its name applies everywhere', async () => {
  const { ana, cara, gunnar, website } = await acme();
  const [anas, caras, gunnars] = [await assistantOf(ana), await assistantOf(cara), await assistantOf(gunnar)];
  for (const [address, name] of [[onboarding, 'onboard-a-project'], [organizing, 'organize-a-space']]) {
    const skillFile = await readFile(new URL(`../skills/${name}/SKILL.md`, import.meta.url), 'utf8');
    const reference = `page:${address.slice('skill://'.length, 'skill://'.length + 36)}`;

    // Everyone gets it, with nothing connected, Gunnar in only a closed workshop too, and opens it whole.
    for (const chat of [anas, caras, gunnars]) {
      const [entry] = (await chat.skills.list()).skills.filter((skill) => skill.uri === address);
      assert.equal(entry.frontmatter.name, name);
      assert.equal((await chat.skills.read(entry)).text, skillFile);
      const read = await chat.call('read', { ref: reference });
      assert.equal(read.text, `# ${name}\nA skill built into Homing (${reference}). A skill of the user's own with its name replaces it. Its SKILL.md:\n\n${skillFile}`);
    }
  }
  // Never matched to a request or listed among a space's skills.
  for (const space of [website, undefined]) {
    for (const [request, name] of [['Onboard my project folder to Homing', /onboard-a-project/], ['Organize the pages of this space', /organize-a-space/]] as const) {
      const context = (await anas.call('context', { request, ...(space && { space: `space:${space}` }) })).text;
      assert.doesNotMatch(context, name, context);
    }
  }

  // Ana's own with its name, set only in the Website, doesn't apply everywhere, so both are offered.
  const own = (description: string) => [{ path: 'SKILL.md', body: skillMd('onboard-a-project', description) }];
  const below = await as(direct(ana), (s) => saveSkill(s, { spaceId: website, files: own('Ana’s way for the website.') }));
  assert.deepEqual((await anas.skills.list()).skills.map((skill) => skill.uri).sort(), [onboarding, organizing, uri(below.pageId, 'onboard-a-project')].sort());
  // In her personal space it applies everywhere, so hers is offered instead, and Homing's isn't there for her.
  const mine = await as(direct(ana), (s) => saveSkill(s, { spaceId: ana.personalSpaceId, files: own('Ana’s own way.') }));
  assert.deepEqual((await anas.skills.list()).skills.map((skill) => skill.uri).sort(), [organizing, uri(below.pageId, 'onboard-a-project'), uri(mine.pageId, 'onboard-a-project')].sort());
  assert.deepEqual(await skillAnswers(anas, onboarding), await unknownSkillAnswers(anas, onboarding));
  // Cara still gets Homing's.
  assert.ok((await caras.skills.list()).skills.some((skill) => skill.uri === onboarding));
  for (const chat of [anas, caras, gunnars]) await chat.close();
});

test('a skill the Skills extension can’t serve is left out, and the rest are still served; context and read still have it', async () => {
  const { ana, acme: space } = await acme();
  const { invoice, folded, typed } = await as(direct(ana), async (s) => ({
    invoice: await saveSkill(s, { spaceId: space, files: [{ path: 'SKILL.md', body: skillMd('invoice', 'Prepares an invoice.') }], shared: true }),
    // A description over two lines in quotes, which YAML allows and the extension's reader doesn't.
    folded: await saveSkill(s, { spaceId: space, files: [{ path: 'SKILL.md', body: '---\nname: weekly-report\ndescription: "Writes the weekly report,\n  in Acme’s format."\n---\n\nSteps\n' }], shared: true }),
    // Metadata that isn't text, which an Agent Skill's metadata must be.
    typed: await saveSkill(s, { spaceId: space, files: [{ path: 'SKILL.md', body: '---\nname: brand\ndescription: Applies Acme’s visual identity.\nmetadata:\n  version: 2\n---\n\nSteps\n' }], shared: true }),
  }));
  const anas = await assistantOf(ana);
  assert.deepEqual(await listed(anas), [uri(invoice.pageId, 'invoice')]);
  for (const address of [uri(folded.pageId, 'weekly-report'), uri(typed.pageId, 'brand')]) {
    assert.deepEqual(await skillAnswers(anas, address), await unknownSkillAnswers(anas, address), address);
  }
  const context = (await anas.call('context', { request: 'Write the weekly report', space: `space:${space}` })).text;
  assert.match(context, /^- weekly-report: Writes the weekly report, in Acme’s format\. \(page:/m);
  assert.match(context, /^- brand: Applies Acme’s visual identity\. \(page:/m);
  assert.match((await anas.call('read', { ref: `page:${folded.pageId}` })).text, /in Acme’s format/);
  await anas.close();
});

test('the log names a skill or a file an assistant asked for only as a skill or a resource, never its name or path', async () => {
  const logged = await startServer(db, { port: 0, host: '127.0.0.1', authDatabase: inTestDatabase(authDatabaseUrl), ...testAssistants, logRequests: true });
  try {
    const ana = await member(logged.url, 'Ana');
    const report = await as(direct(ana), (s) =>
      saveSkill(s, { spaceId: ana.personalSpaceId, files: [{ path: 'SKILL.md', body: skillMd('salary-talks', 'Prepares Ana’s salary talks.') }, { path: 'raise.md', body: 'Ask for more' }] }),
    );
    const lines = mock.method(console, 'log', () => {});
    const anas = await assistantOf(ana, logged.url);
    const [entry] = (await anas.skills.list()).skills;
    await anas.skills.get(entry.uri);
    await anas.skills.read(entry, 'raise.md');
    // Its name alone, and a file's path as an address of Homing's, alone, after its reference, or in another scheme.
    await anas.skills.get('salary-talks').catch(() => undefined);
    for (const address of [uri(report.pageId, 'salary-talks', 'secret.md'), 'salary-talks/raise.md', `${report.pageId}/salary-talks/raise.md`, `skills://${report.pageId}/salary-talks/raise.md`, 'file:///salary-talks/raise.md']) {
      await anas.client.readResource({ uri: address }).catch(() => undefined);
    }
    // Homing's own approval card is named as itself.
    await anas.client.readResource({ uri: 'ui://homing/approval.html' }).catch(() => undefined);
    await anas.close();
    const log = lines.mock.calls.map((call) => String(call.arguments[0]));
    lines.mock.restore();
    const asked = log.filter((line) => /^mcp: Claude (skills|resources)\//.test(line)).map((line) => line.replace(/, \d+ ms, [1-9]\d* bytes$/, ''));
    assert.deepEqual(
      asked.sort(),
      [
        'skills/list',
        ...Array(2).fill('skills/get skill'),
        ...Array(2).fill('resources/read skill'),
        ...Array(4).fill('resources/read resource'),
        'resources/read ui://homing/approval.html',
      ].map((what) => `mcp: Claude ${what}`).sort(),
      log.join('\n'),
    );
    assert.ok(log.every((line) => !new RegExp(`salary|raise|secret|SKILL\\.md|${report.pageId}`).test(line)), log.join('\n'));
  } finally {
    await logged.close();
  }
});
