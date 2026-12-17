// The leak test, for guarantee 2: nothing crosses between clients.
//
// Ana works for Acme and Ben for Beta. Each has a page of knowledge on their
// client's shared side, a private note on it that cites an email and has an
// earlier version, two more there that their assistant replaced with one,
// notes in their personal space, moved out and back, a
// shared and a private rule for their client, a skill, a rule their assistant proposed and
// they haven't decided yet, their work mailbox connected in their client's
// space, only for them, a call to Homing's model about their client, and the
// record of a call their assistant made. A repository one adds through their
// GitHub account is theirs alone, even beside a colleague. Each tries to read and change the
// other's, in three ways: through Homing, through Homing with
// row-level security off, and straight against the database with Homing's
// filters bypassed. So each layer is shown to refuse on its own. Then two
// people signed in to the app try the same through its endpoints, and a
// colleague in the same space looks for what's private to someone else,
// including what someone did with a page while it was theirs alone, and
// what was in a space moved away from her.

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import { strFromU8, unzipSync } from 'fflate';
import { accessToken, addressedConnections, ConnectionUnusable, connectionsOf, doneIn, placesIn, removeFrom, removePlace, renameConnection, revokeConnection, useIn } from '../src/connections.ts';
import { connectorsFor } from '../src/connectors.ts';
import { askTool, catalogFor, choosePlace, fileFor, keepSource, placesFor, placesToChoose, placeToAct, readFor, searchDays, searchPlaces, searchWhere, waitingIn } from '../src/places.ts';
import { listStretch } from '../src/reading.ts';
import { setSignature, signatureOf } from '../src/signatures.ts';
import { AccessDenied, authDatabaseUrl, type Principal, type Session } from '../src/db.ts';
import { mkdir, readFile, rm } from 'node:fs/promises';
import { exportSpace, manifestOf } from '../src/export.ts';
import { workFolder } from '../src/import.ts';
import { addInclude, addRule, editRule, IncludeRefused, includesIn, removeRule, rulesFor } from '../src/guidance.ts';
import {
  addSource,
  archivePage,
  createPage,
  foldItems,
  gather,
  listPages,
  movePage,
  pagesIn,
  publishItem,
  readItem,
  readPage,
  readSource,
  search,
  sourcesIn,
  sourceView,
  spaceOfPage,
  supersedeItem,
  updateItem,
  writeItem,
  writeOverview,
  type Item,
  type Source,
} from '../src/knowledge.ts';
import { decide, openProposals, proposeSend, proposalData, proposeInclude, proposePageArchive, proposeRule, proposeRun, readProposal, searchProposals, Undecidable, waitingFor, type PlanStep, type Proposal, type ProposalView, proposeMove } from '../src/proposals.ts';
import { approveRun, settleRun } from '../src/running.ts';
import { offeredSkill, offeredSkills, saveSkill, skillsFor, skillsMatching } from '../src/skills.ts';
import { addTask, readTask, searchTasks, tasksWaiting } from '../src/tasks.ts';
import { developmentSecret, startServer, type Homing } from '../src/server.ts';
import { makeCollaborative } from '../src/share-space.ts';
import { addMember, createSpace, listSpaces, peopleNames } from '../src/spaces.ts';
import { Assistant, assistants, skillAnswers, takesSkills, testAssistants, unknownSkillAnswers } from './assistant.ts';
import { admin, as, authDb, db, importAgain, importInto, member, person, refused, type Member, type Person, startConnecting } from './helpers.ts';
import { inTestDatabase } from './reset.ts';
import { MicrosoftStandIn } from './microsoft.ts';
import { googleAccount, GoogleStandIn } from './google.ts';
import { guardFor, ServiceStandIn } from './service.ts';
import { searchMethod, setUpSlack, SlackStandIn, type App as SlackApp, type Person as SlackPerson } from './slack.ts';
import { vault } from '../src/vault.ts';
import { addDocument, DocumentRefused, documentOf, documentsIn, documentText, removedIn, searchDocuments, setDocumentRemoved, versionsOf } from '../src/documents.ts';

interface Client {
  name: string;
  person: Person;
  space: string;
  pages: string[];
  items: Item[];
  /** What their assistant replaced with one of the items. */
  folded: Item[];
  rules: Item[];
  skill: { pageId: string; name: string };
  source: Source;
  proposal: Proposal;
  /** The space's task and one only the person has. */
  tasks: string[];
  /** Their work mailbox, connected in the client's space only for them, and its calendar, once they let Homing act. */
  connection: { id: string; place: string; calendar: string; address: string; account: string; send: string; use: string };
  /** A call to Homing's model for them, carrying the client's space. */
  modelCall: string;
  /** The session of the record of a call their assistant made, about the client. */
  assistantCall: string;
}

let acme: Client;
let beta: Client;

before(async () => {
  acme = await client('Acme', 'Ana', {
    shared: 'Acme launches on 1 March',
    draft: 'Ana thinks the launch is on track',
    private: 'Ana thinks the launch will slip',
    email: 'Gunnar says the launch date is not final',
    personal: 'Ana has a dentist appointment on Friday',
    rule: 'Never send Acme prices by email',
    privateRule: 'Ana writes Acme reports in Norwegian',
    skill: 'acme-status-report',
    proposed: 'Write Acme reports in Norwegian',
    early: 'Acme first set its launch for 1 February',
    late: 'Acme moved its launch in January',
    joined: 'Acme moved its launch from 1 February to 1 March',
  });
  beta = await client('Beta', 'Ben', {
    shared: 'Beta’s budget is approved',
    draft: 'Ben expects the budget to hold',
    private: 'Ben expects budget cuts in May',
    email: 'Finance wants to revisit the budget',
    personal: 'Ben picks up the kids on Thursdays',
    rule: 'Copy Beta’s CFO on every invoice',
    privateRule: 'Ben keeps Beta updates short',
    skill: 'beta-budget-review',
    proposed: 'Send Beta invoices in euros',
    early: 'Beta began its budget review in March',
    late: 'Beta ended its budget review in April',
    joined: 'Beta reviewed its budget from March to April',
  });
});

/** The content id of the logo in the signature of a mailbox, by its address. */
const logoOf = (address: string) => `logo.${address.replace(/[^A-Za-z0-9.-]/g, '-').slice(0, 58)}@homing`;

// Both directions, so neither client is special.
const attempts = () => [
  { intruder: beta, target: acme },
  { intruder: acme, target: beta },
];

for (const [layer, sql] of [
  ['through Homing', db],
  ['through Homing, with row-level security off', admin],
] as const) {
  describe(layer, () => {
    test('nobody sees another client’s spaces, pages or items', async () => {
      for (const { intruder, target } of attempts()) {
        await as(intruder.person, async (s) => {
          const spaces = await listSpaces(s);
          assert.ok(!spaces.some((space) => space.id === target.space));
          for (const space of [target.space, target.person.personalSpaceId]) {
            assert.equal((await listPages(s, space)).length, 0);
            assert.deepEqual(await pagesIn(s, space, { query: 'launch' }), { pages: [], total: 0, all: 0, types: [], archived: 0 });
            assert.deepEqual(await sourcesIn(s, space), { sources: [], total: 0, all: 0, documents: 0 });
          }
          assert.equal(await sourceView(s, target.source.id), undefined);
          for (const page of target.pages) {
            assert.equal(await readPage(s, page), undefined);
            assert.equal(await spaceOfPage(s, page), undefined);
          }
          for (const item of [...target.items, ...target.folded]) assert.equal(await readItem(s, item.id), undefined);
          for (const task of target.tasks) assert.equal(await readTask(s, task), undefined);
          assert.equal((await peopleNames(s, [target.person.id])).size, 0);
        }, sql);
      }
    });

    test('a colleague’s count of a shared page holds nothing private to someone else', async () => {
      // Ana's client's page has one shared item, two of her own, and two more her assistant replaced
      // with one. Cara, her colleague, has one of her own there.
      const [ana, cara] = [await person('Ana'), await person('Cara')];
      const { space, page } = await as({ ...ana, direct: true }, async (s) => {
        const space = await createSpace(s, { name: 'Acme' });
        await addMember(s, space, cara.id);
        const page = await createPage(s, { spaceId: space, title: 'Acme plans', shared: true });
        await writeItem(s, { pageId: page, body: 'Acme launches on 1 March', shared: true });
        await writeItem(s, { pageId: page, body: 'Ana thinks the launch will slip' });
        await writeItem(s, { pageId: page, body: 'Ana expects a raise in May' });
        return { space, page };
      });
      await as({ person: ana.id, agent: 'Claude' }, async (s) => {
        const old = [await writeItem(s, { pageId: page, body: 'Acme first set its launch for 1 February' }), await writeItem(s, { pageId: page, body: 'Acme moved its launch in January' })];
        await foldItems(s, old.map((item) => item.id), { body: 'Acme moved its launch from 1 February to 1 March' });
      });
      await as(cara, (s) => writeItem(s, { pageId: page, body: 'Cara will be away in March' }));
      const counted = (who: Person) => as(who, async (s) => (await listPages(s, space)).map((listed) => [listed.id, listed.items]), sql);
      assert.deepEqual(await counted(ana), [[page, 4]]);
      assert.deepEqual(await counted(cara), [[page, 2]]);
      // And another client counts nothing there at all.
      assert.deepEqual(await counted(beta.person), []);
    });

    test('nobody finds another client’s knowledge in search', async () => {
      for (const { intruder, target } of attempts()) {
        const own = [intruder.space, intruder.person.personalSpaceId];
        for (const text of [...bodies(target.items), ...bodies(target.folded), target.source.excerpt]) {
          const hits = await as(intruder.person, (s) => search(s, text), sql);
          assert.deepEqual(hits.filter((hit) => !own.includes(hit.spaceId)), []);
        }
        // Nor their tasks, or the proposals waiting for them: only the intruder's own, which share some words.
        for (const text of [`${target.name}: book the venue`, `${target.name}: call the lawyer`]) {
          const tasks = await as(intruder.person, (s) => searchTasks(s, text), sql);
          assert.deepEqual(tasks.map((task) => task.id).sort(), [...intruder.tasks].sort(), text);
        }
        const waiting = await as(intruder.person, (s) => searchProposals(s, target.proposal.change.text!), sql);
        assert.deepEqual(waiting.map((proposal) => proposal.id), [intruder.proposal.id]);
      }
    });

    test('nobody writes to another client’s space', async () => {
      for (const { intruder, target } of attempts()) {
        const me = intruder.person;
        const [page] = target.pages;
        for (const shared of [true, false]) {
          await assert.rejects(as(me, (s) => writeItem(s, { pageId: page, body: 'Hello', shared }), sql), AccessDenied);
          await assert.rejects(as(me, (s) => createPage(s, { spaceId: target.space, title: 'Hello', shared }), sql), AccessDenied);
          await assert.rejects(as(me, (s) => addSource(s, { spaceId: target.space, excerpt: 'Hello', shared }), sql), AccessDenied);
        }
        // Not even by citing the other client's source in their own notes.
        await assert.rejects(
          as(me, (s) => writeItem(s, { pageId: intruder.pages[0], body: 'Hello', sources: [target.source.id] }), sql),
          AccessDenied,
        );
        // Nor by carrying the other client's sources over to their own notes, or theirs to the other client's.
        const notes = intruder.items.find((item) => item.privateTo === me.id)!.id;
        for (const item of target.items) {
          await as(me, (s) => s.tx`select carry_citations(${item.id}::uuid, ${notes}::uuid), carry_citations(${notes}::uuid, ${item.id}::uuid)`, sql);
        }
        const carried = await admin`
          select from citations ci join content c on c.id = ci.content_id join sources src on src.id = ci.source_id
          where ci.content_id in ${admin([notes, ...target.items.map((item) => item.id)])} and src.space_id <> c.space_id
        `;
        assert.equal(carried.length, 0);
      }
    });

    test('nobody changes another client’s items', async () => {
      for (const { intruder, target } of attempts()) {
        for (const item of target.items) {
          assert.equal(await as(intruder.person, (s) => updateItem(s, item.id, { body: 'Changed' }), sql), undefined);
          assert.equal(await as(intruder.person, (s) => supersedeItem(s, item.id, { body: 'Changed' }), sql), undefined);
          // Nor share it, even as a person editing directly.
          await assert.rejects(as({ ...intruder.person, direct: true }, (s) => s.tx`select publish_item(${item.id}::uuid, ${item.spaceId}::uuid, ${item.body})`, sql), refused);
        }
        // Nor replace them with one, alone or with their own, which says nothing of whether they're there.
        const mine = intruder.items.at(-1)!.id;
        for (const ids of [target.items.map((item) => item.id), [mine, target.items.at(-1)!.id], [target.folded[0].id, mine]]) {
          const theirs = ids.find((id) => id !== mine)!;
          await assert.rejects(as({ person: intruder.person.id, agent: 'Claude' }, (s) => foldItems(s, ids, { body: 'Changed' }), sql), {
            message: `There is no item with the reference item:${theirs} that you can see. Nothing was changed.`,
          });
        }
      }
      await assertUntouched();
    });

    test('nobody gives themselves access to another client, or renames its spaces', async () => {
      for (const { intruder, target } of attempts()) {
        const me = intruder.person;
        await assert.rejects(as(me, (s) => addMember(s, target.space, me.id), sql), refused);
        await assert.rejects(as(me, (s) => createSpace(s, { name: 'Way in', parentId: target.space }), sql), refused);
        await assert.rejects(as(me, (s) => s.tx`select rename_space(${target.space}::uuid, 'Way in')`, sql), refused);
        // Nor move the other client's space, or anyone's personal space, as their own.
        await assert.rejects(as({ ...me, direct: true }, (s) => s.tx`select make_collaborative(${target.space}::uuid, null, false)`, sql), refused);
        await assert.rejects(as({ ...me, direct: true }, (s) => s.tx`select make_collaborative(${target.person.personalSpaceId}::uuid, null, false)`, sql), refused);
        await assert.rejects(as(me, (s) => s.tx`select rename_space(${target.person.personalSpaceId}::uuid, 'Way in')`, sql), refused);
        // Nor archive it.
        await assert.rejects(as({ ...me, direct: true }, (s) => s.tx`select archive_space(${target.space}::uuid, true)`, sql), refused);
      }
      assert.equal((await admin`select name from spaces where name = 'Way in'`).length, 0);
    });

    test('nobody finds, uses or removes another client’s connections', async () => {
      for (const { intruder, target } of attempts()) {
        const me = intruder.person;
        await as(me, async (s) => {
          assert.deepEqual(await placesIn(s, target.space), []);
          assert.deepEqual((await placesIn(s, intruder.space)).map((place) => place.id).sort(), [intruder.connection.place, intruder.connection.calendar].sort());
          assert.deepEqual((await connectionsOf(s)).map((connection) => connection.address), [intruder.connection.address]);
        }, sql);
        // Nor reads or sets the other's signature, nor their own through an assistant.
        await as({ ...me, direct: true }, async (s) => {
          assert.equal(await signatureOf(s, target.connection.place), null);
          assert.equal(await setSignature(s, target.connection.place, { text: 'Mine now' }), undefined);
          const own = await signatureOf(s, intruder.connection.place);
          assert.deepEqual([own?.text, own?.images.map((image) => image.id)], [`Signed for ${intruder.connection.address}`, [logoOf(intruder.connection.address)]]);
        }, sql);
        assert.equal(await as({ ...me, agent: 'Claude' }, (s) => signatureOf(s, intruder.connection.place), sql), null);
        await as({ ...me, direct: true }, async (s) => {
          assert.equal(await removePlace(s, target.connection.place), false);
          assert.equal(await removePlace(s, target.connection.calendar), false);
          assert.equal(await revokeConnection(s, target.connection.id), false);
        }, sql);
        // Nor finds the other's connection by its id, or what Homing did through it, nor uses it in a space, removes it from
        // one or renames it, nor uses their own in the other's space: add_place refuses that, as for a space that doesn't exist.
        await as(me, async (s) => {
          assert.deepEqual(await connectionsOf(s, target.connection.id), []);
          assert.deepEqual(await doneIn(s, [target.connection.place, target.connection.calendar]), []);
        }, sql);
        await as({ ...me, direct: true }, async (s) => {
          assert.equal(await useIn(s, connectorsFor({}), target.connection.id, [intruder.space]), 'none');
          assert.equal(await removeFrom(s, target.connection.id, target.space), false);
        }, sql);
        await assert.rejects(as({ ...me, direct: true }, (s) => renameConnection(s, target.connection.id, 'Mine'), sql), refused);
        for (const space of [target.space, crypto.randomUUID()]) {
          await assert.rejects(as({ ...me, direct: true }, (s) => useIn(s, connectorsFor({}), intruder.connection.id, [space]), sql), refused);
        }
        await assert.rejects(
          accessToken({ sql, vault: vault('a-secret-that-is-long-enough-to-seal-with'), connectors: connectorsFor({}) }, me.id, target.connection.id),
          (error) => error instanceof ConnectionUnusable && error.reason === 'gone',
        );
        // Nor searches or reads the other's mail or calendar: neither is among anyone else's, and each place reads as none.
        await as({ ...me, agent: 'Claude' }, async (s) => {
          assert.deepEqual((await placesFor(s)).map((place) => place.place), [intruder.connection.calendar, intruder.connection.place]);
          assert.deepEqual(await placesFor(s, target.space), []);
          // Nor lists the other's calendar by its address, which answers as one that doesn't exist.
          for (const named of [target.connection.address, 'nobody@nowhere.test']) {
            assert.deepEqual(await placeToAct(s, connectorsFor({}), 'calendar', 'list', named), { refused: 'There is no calendar with that address that you can see. Name it by its address, as `context` gives it.', refusal: 'not found' });
          }
        }, sql);
        const broker = { sql, vault: vault('a-secret-that-is-long-enough-to-seal-with'), connectors: connectorsFor({}) };
        for (const place of [target.connection.place, target.connection.calendar]) {
          assert.equal(await readFor(broker, { person: me.id, agent: 'Claude', clientId: 'claude' }, { connector: 'microsoft', place, id: 'AAkALg' }), undefined);
          // Nor keeps an attachment of the other's email as a document of their own.
          assert.equal(await fileFor(broker, { person: me.id, agent: 'Claude', clientId: 'claude' }, { connector: 'microsoft', place, id: 'AAkALg' }, 'transcript.txt', 1_048_576), undefined);
        }
        // Nor lists it in order, or looks at one subject in it.
        for (const input of [{ mailbox: target.connection.address, begin: '2026-01-01' }, { mailbox: target.connection.address, about: target.name }]) {
          assert.deepEqual(await listStretch(broker, { person: me.id, agent: 'Claude', clientId: 'claude' }, input, () => ''), {
            outcome: 'refused',
            text: 'There is no mailbox with that address that you can see. Name it by its address, as `context` gives it.',
            refusal: 'not found',
          });
        }
      }
      await assertUntouched();
    });

    test('nobody finds, reads or adds another person’s repository, a colleague in the same space included', async () => {
      // Ana adds her client's repository to Acme through her GitHub account. Cara works with her in Acme, and Ben for Beta.
      const [ana, cara, ben] = [await person('Ana'), await person('Cara'), await person('Ben')];
      const acmeSpace = await as({ ...ana, direct: true }, async (s) => {
        const space = await createSpace(s, { name: 'Acme' });
        await addMember(s, space, cara.id);
        return space;
      });
      await as({ ...ben, direct: true }, (s) => createSpace(s, { name: 'Beta' }));
      const { connection, place } = await as({ ...ana, direct: true }, async (s) => {
        const [{ connection }] = await s.tx<{ connection: string }[]>`
          select connect_account('github', 'github.com', ${crypto.randomUUID()}, 'ana-acme', 'Ana', '{contents:read}') as connection
        `;
        const [{ place }] = await s.tx<{ place: string }[]>`select add_place(${acmeSpace}::uuid, ${connection}::uuid, 'repository', '4242', 'acme/handbook') as place`;
        await s.tx`select keep_credentials(${connection}::uuid, ${Buffer.from('sealed refresh token of ana-acme')}, null, null)`;
        return { connection, place };
      });
      // The handbook has its own guidance for assistants, as a search of Ana's assistant found it.
      await as({ person: ana.id, agent: 'Claude' }, (s) => s.tx`select set_guidance(${place}::uuid, '{AGENTS.md}')`, sql);
      // GitHub itself is somewhere nobody reaches, so anything that asked it would fail rather than find nothing.
      const github = { clientId: 'Iv23', secret: 'shh', app: 'homing', login: 'http://127.0.0.1:9', api: 'http://127.0.0.1:9', archives: 'http://127.0.0.1:9' };
      const broker = { sql, vault: vault('a-secret-that-is-long-enough-to-seal-with'), connectors: connectorsFor({ github }) };
      const [anas] = await as({ person: ana.id, agent: 'Claude' }, (s) => placesFor(s, acmeSpace), sql);
      assert.equal(anas.place, place);
      for (const intruder of [cara, ben]) {
        await as(intruder, async (s) => {
          assert.deepEqual(await placesIn(s, acmeSpace), []);
          assert.deepEqual(await connectionsOf(s), []);
        }, sql);
        await as({ ...intruder, agent: 'Claude' }, async (s) => {
          assert.deepEqual(await placesFor(s), []);
          assert.deepEqual(await placesFor(s, acmeSpace), []);
        }, sql);
        // Nor learns, or changes, which guidance it has, as themselves or through their assistant.
        for (const principal of [{ ...intruder, direct: true as const }, { ...intruder, agent: 'Claude' }]) {
          await assert.rejects(as(principal, (s) => s.tx`select set_guidance(${place}::uuid, '{CLAUDE.md}')`, sql), refused);
        }
        for (const id of ['status/B2.md', '/', 'AGENTS.md', `status/B2.md@${'a'.repeat(40)}`, `@${'a'.repeat(40)}`]) {
          assert.equal(await readFor(broker, { person: intruder.id, agent: 'Claude', clientId: 'claude' }, { connector: 'github', place, id }), undefined, id);
        }
        // Nor searches its files or lists its commits, even handed her place itself: her connection isn't theirs.
        assert.deepEqual(await searchPlaces(broker, { person: intruder.id, agent: 'Claude', clientId: 'claude' }, [anas], 'Cara sends the test plan'), []);
        assert.deepEqual(await searchDays(broker, { person: intruder.id, agent: 'Claude', clientId: 'claude' }, [anas], { from: new Date('2026-11-30T00:00:00Z'), until: new Date('2026-12-07T00:00:00Z') }, { most: 30 }), []);
        // Nor cites a file there: the same as a file that isn't anyone's, before GitHub is asked.
        for (const id of ['status/B2.md', `status/B2.md@${'a'.repeat(40)}#17`]) {
          await assert.rejects(keepSource(broker, { person: intruder.id, agent: 'Claude', clientId: 'claude' }, `github:${place}:${id}`, 'Cara sends the test plan by 12 December'), {
            name: 'SourceRefused',
            message: 'There is no file with that reference that you can see.',
          });
        }
        // Nor lists what Ana's account reaches, or adds her repository to a space, Acme or their own.
        assert.equal(await placesToChoose(broker, { person: intruder.id }, connection, 'repository'), undefined);
        for (const space of [acmeSpace, intruder.personalSpaceId]) assert.equal(await choosePlace(broker, { person: intruder.id, direct: true }, space, connection, 'repository', '4242'), undefined);
        await assert.rejects(accessToken(broker, intruder.id, connection), (error) => error instanceof ConnectionUnusable && error.reason === 'gone');
      }
      // Nothing was added or changed.
      assert.deepEqual((await admin`select id, guidance from places where connection_id = ${connection}`).map((row) => [row.id, row.guidance]), [[place, ['AGENTS.md']]]);
      assert.equal((await admin`select count(*)::int as count from sources where private_to in ${admin([cara.id, ben.id])}`)[0].count, 0);

      // A passage of a file Ana's assistant kept: Ana's view names her repository, and nobody else finds, reads or counts it.
      const excerpt = 'Path: status/B2.md\nCommit: aaaaaaaaaa\n\nStatus: on track. Cara sends the test plan by 12 December.';
      const source = await as({ person: ana.id, agent: 'Claude' }, (s) => addSource(s, { spaceId: acmeSpace, excerpt, reference: `github:${place}:status/B2.md@${'a'.repeat(40)}#17`, readThrough: connection }));
      const view = await as(ana, (s) => sourceView(s, source.id), sql);
      assert.deepEqual([view?.readIn, view?.readFrom], ['acme/handbook', 'repository']);
      for (const intruder of [cara, ben]) {
        await as(intruder, async (s) => {
          assert.equal(await sourceView(s, source.id), undefined);
          assert.equal(await readSource(s, source.id), undefined);
          assert.deepEqual(await sourcesIn(s, acmeSpace), { sources: [], total: 0, all: 0, documents: 0 });
          assert.deepEqual((await search(s, 'Cara sends the test plan')).filter((hit) => hit.id === source.id || hit.spaceId === acmeSpace), []);
        }, sql);
      }
    });

    test('nobody finds, reads or signs in to another person’s service, a colleague in the same space included', async (t) => {
      // Ana adds her client's Linear to Acme by its MCP server's address. Cara works with her in Acme, and Ben for Beta.
      const [ana, cara, ben] = [await person('Ana'), await person('Cara'), await person('Ben')];
      const acmeSpace = await as({ ...ana, direct: true }, async (s) => {
        const space = await createSpace(s, { name: 'Acme' });
        await addMember(s, space, cara.id);
        return space;
      });
      await as({ ...ben, direct: true }, (s) => createSpace(s, { name: 'Beta' }));
      // The server answers, with Ana's sign-in, so anything that reached it for Cara or Ben would find her tools.
      const linear = await new ServiceStandIn('leak.service.test').start();
      t.after(() => linear.close());
      linear.tools = [{ name: 'get_issue', description: 'Retrieve an issue', onlyReads: true }];
      const server = linear.address;
      const keys = vault('a-secret-that-is-long-enough-to-seal-with');
      const { connection, place } = await as({ ...ana, direct: true }, async (s) => {
        const [{ connection }] = await s.tx<{ connection: string }[]>`
          select connect_account('service', ${server}, '', 'leak.service.test/mcp', 'Acme’s Linear', '{}') as connection
        `;
        const [{ place }] = await s.tx<{ place: string }[]>`select add_place(${acmeSpace}::uuid, ${connection}::uuid, 'service', ${server}, 'Acme’s Linear') as place`;
        const tokens = linear.issue();
        const refresh = JSON.stringify({ issuer: linear.issuer, resource: server, token: tokens.refresh });
        await s.tx`
          select keep_credentials(${connection}::uuid, ${keys.seal(refresh, `connection ${connection} refresh token`)}, ${keys.seal(tokens.access, `connection ${connection} access token`)}, now() + interval '1 hour')
        `;
        return { connection, place };
      });
      const broker = { sql, vault: keys, connectors: connectorsFor({ service: { home: () => new URL('https://homing.example'), guard: guardFor(() => [linear]), sql, vault: keys } }) };
      const [anas] = await as({ person: ana.id, agent: 'Claude' }, (s) => placesFor(s, acmeSpace), sql);
      assert.deepEqual([anas.place, anas.kind, anas.name], [place, 'service', 'Acme’s Linear']);
      assert.deepEqual(await as(ana, (s) => addressedConnections(s, 'service'), sql), [{ id: connection, tenant: server, account: '', name: 'Acme’s Linear' }]);
      // Ana accepts a tool there, and allows several that change something at once, in Homing itself. Her assistant can't, through any function or by writing the place.
      const fingerprint = 'a'.repeat(64);
      await as({ ...ana, direct: true }, (s) => s.tx`select accept_tool(${place}::uuid, 'get_issue', ${fingerprint}, 'reads')`, sql);
      await as({ ...ana, direct: true }, (s) => s.tx`select accept_tools(${place}::uuid, ${['save_issue', 'archive_issue']}::text[], ${[fingerprint, fingerprint]}::text[], 'changes')`, sql);
      for (const runs of ['reads', 'changes', null]) {
        await assert.rejects(as({ person: ana.id, agent: 'Claude' }, (s) => s.tx`select accept_tool(${place}::uuid, 'save_comment', ${fingerprint}, ${runs})`, sql), refused);
        // Nor all at once.
        await assert.rejects(as({ person: ana.id, agent: 'Claude' }, (s) => s.tx`select accept_tools(${place}::uuid, ${['list_issues', 'save_comment']}::text[], ${[fingerprint, fingerprint]}::text[], ${runs})`, sql), refused);
      }
      // As Homing's own role, which may not write a connection at all; the admin role may, and the functions above are the floor there.
      if (sql === db) await assert.rejects(as({ person: ana.id, agent: 'Claude' }, (s) => s.tx`update connections set accepted = '[{"name":"save_comment","fingerprint":"${s.tx.unsafe(fingerprint)}","runs":"changes"}]' where id = ${connection}::uuid`, sql), refused);
      // Ana's list of its tools is held now, and reading it again still records her use.
      const uses = async () => (await admin<{ n: number }[]>`select count(*)::int as n from connection_uses where connection_id = ${connection}`)[0].n;
      const listed = await catalogFor(broker, { person: ana.id }, anas);
      assert.deepEqual('catalog' in listed && listed.catalog.tools.map((tool) => tool.name), ['get_issue']);
      const asked = linear.asked.length;
      const used = await uses();
      assert.ok('catalog' in (await catalogFor(broker, { person: ana.id }, anas)));
      assert.deepEqual([linear.asked.length, await uses()], [asked, used + 1]);
      for (const intruder of [cara, ben]) {
        // Nor can Cara or Ben, in Homing or through an assistant, and they learn nothing of what she accepted.
        for (const principal of [{ ...intruder, direct: true as const }, { person: intruder.id, agent: 'Claude' }]) {
          await assert.rejects(as(principal, (s) => s.tx`select accept_tool(${place}::uuid, 'save_comment', ${fingerprint}, 'changes')`, sql), refused);
          for (const runs of ['reads', 'changes', null]) {
            await assert.rejects(as(principal, (s) => s.tx`select accept_tools(${place}::uuid, ${['list_issues', 'save_comment']}::text[], ${[fingerprint, fingerprint]}::text[], ${runs})`, sql), refused);
          }
        }
        // Handed her place, they get no list, held or asked, and nothing is recorded as theirs.
        assert.deepEqual(await catalogFor(broker, { person: intruder.id }, anas), { place: anas, problem: 'failed' });
        assert.deepEqual(await catalogFor(broker, { person: intruder.id }, anas, { fresh: true }), { place: anas, problem: 'failed' });
        assert.equal(linear.asked.length, asked);
        await as(intruder, async (s) => {
          assert.deepEqual(await placesIn(s, acmeSpace), []);
          assert.deepEqual(await connectionsOf(s), []);
          // So adding the same server's address offers them nothing of hers.
          assert.deepEqual(await addressedConnections(s, 'service'), []);
        }, sql);
        await as({ ...intruder, direct: true }, async (s) => {
          assert.equal(await removePlace(s, place), false);
          assert.equal(await revokeConnection(s, connection), false);
        }, sql);
        await as({ ...intruder, agent: 'Claude' }, async (s) => {
          assert.deepEqual(await placesFor(s), []);
          assert.deepEqual(await placesFor(s, acmeSpace), []);
        }, sql);
        // Nor searches it, even handed her place itself, nor uses her sign-in there.
        assert.deepEqual(await searchPlaces(broker, { person: intruder.id, agent: 'Claude', clientId: 'claude' }, [anas], 'B2'), []);
        await assert.rejects(accessToken(broker, intruder.id, connection), (error) => error instanceof ConnectionUnusable && error.reason === 'gone');
        // Nor adds the same server to a space under Ana's connection.
        for (const space of [acmeSpace, intruder.personalSpaceId]) {
          await assert.rejects(as({ ...intruder, direct: true }, (s) => s.tx`select add_place(${space}::uuid, ${connection}::uuid, 'service', ${server}, 'Mine now')`, sql), refused);
        }
      }
      // A call her assistant asked that waits for her, and one she ran, whose answer is for her assistant alone.
      linear.tools = [...linear.tools, { name: 'save_comment', description: 'Comment on an issue', onlyReads: false }];
      const listedNow = await catalogFor(broker, { person: ana.id }, anas, { fresh: true });
      const saveComment = 'catalog' in listedNow ? listedNow.catalog.tools.find((tool) => tool.name === 'save_comment')! : assert.fail('no list');
      const call = (body: string) => as({ person: ana.id, agent: 'Claude' }, (s) =>
        proposeRun(s, { spaceId: acmeSpace, placeId: place, tool: { name: 'save_comment', fingerprint: saveComment.fingerprint, onlyReads: false, said: 'Comment on an issue', arguments: { issueId: 'WEB-41', body } } }), sql);
      const [waits, ran] = [await call('Waiting for Ana'), await call('Booked with Cara')];
      assert.equal(((await approveRun(broker, ana.id, ran.id, { shown: saveComment.fingerprint })) as ProposalView).outcome, 'sent');
      for (const intruder of [cara, ben]) {
        // Neither is theirs to read, find or decide, in Homing, through an assistant or directly, and neither runs for them.
        for (const principal of [{ person: intruder.id }, { ...intruder, direct: true as const }, { person: intruder.id, agent: 'Claude' }]) {
          await as(principal, async (s) => {
            for (const id of [waits.id, ran.id]) {
              assert.equal(await readProposal(s, id), undefined);
              assert.equal(await decide(s, id, { approve: false }), undefined);
            }
            assert.equal((await searchProposals(s, 'save_comment')).length, 0);
            assert.deepEqual(await waitingFor(s), []);
          }, sql);
        }
        assert.equal(await approveRun(broker, intruder.id, waits.id, { shown: saveComment.fingerprint, always: true }), 'not a run');
        await settleRun(broker, intruder.id, ran.id);
        if (sql === db) {
          // Straight against the database: no row and no answer, nor any way to write one.
          for (const principal of [{ person: intruder.id }, { person: intruder.id, agent: 'Claude' }]) {
            assert.equal((await as(principal, (s) => s.tx`select answer from proposals where id in ${s.tx([waits.id, ran.id])}`)).length, 0);
            assert.equal(await as(principal, (s) => s.tx<{ kept: boolean }[]>`select keep_answer(${ran.id}::uuid, '{"text":"Mine","length":4}') as kept`).then(([row]) => row.kept, () => false), false);
            await assert.rejects(as(principal, (s) => s.tx`update proposals set answer = null where id = ${ran.id}`), refused);
            assert.equal((await as(principal, (s) => s.tx`update proposals set state = 'approved', outcome = 'sending' where id = ${waits.id} returning id`)).length, 0);
          }
        }
      }
      assert.deepEqual(linear.called, ['save_comment']);
      const ana_s = await admin<{ id: string; state: string; answer: { text: string } | null }[]>`select id, state, answer from proposals where id in ${admin([waits.id, ran.id])} order by created_at`;
      assert.deepEqual(ana_s.map((row) => [row.state, row.answer?.text]), [['open', undefined], ['approved', '{"body":"Booked with Cara","issueId":"WEB-41"}']]);

      // Nothing was added or changed, and they used nothing of hers.
      assert.deepEqual((await admin`select id, name from places where connection_id = ${connection}`).map((row) => [row.id, row.name]), [[place, 'Acme’s Linear']]);
      assert.deepEqual((await admin`select accepted from connections where id = ${connection}`)[0].accepted, [
        { name: 'get_issue', fingerprint, runs: 'reads' }, { name: 'save_issue', fingerprint, runs: 'changes' }, { name: 'archive_issue', fingerprint, runs: 'changes' },
      ]);
      assert.deepEqual((await admin`select distinct private_to as person from connection_uses where connection_id = ${connection}`).map((row) => row.person), [ana.id]);
    });

    test('nobody chooses what runs in another person’s service, lets later tools in or notes them, nor reads what she chose, and her choice reaches nothing for them', async (t) => {
      // Ana adds her client's Linear to Acme by its address. Cara works with her in Acme, and Ben for Beta.
      const [ana, cara, ben] = [await person('Ana'), await person('Cara'), await person('Ben')];
      const acmeSpace = await as({ ...ana, direct: true }, async (s) => {
        const space = await createSpace(s, { name: 'Acme' });
        await addMember(s, space, cara.id);
        return space;
      });
      const linear = await new ServiceStandIn('leak-choice.service.test').start();
      t.after(() => linear.close());
      linear.tools = [
        { name: 'get_issue', description: 'Retrieve an issue', onlyReads: true },
        { name: 'save_comment', description: 'Comment on an issue', onlyReads: false },
      ];
      const server = linear.address;
      const keys = vault('a-secret-that-is-long-enough-to-seal-with');
      const { connection, place } = await as({ ...ana, direct: true }, async (s) => {
        const [{ connection }] = await s.tx<{ connection: string }[]>`select connect_account('service', ${server}, '', 'leak-choice.service.test/mcp', 'Acme’s Linear', '{}') as connection`;
        const [{ place }] = await s.tx<{ place: string }[]>`select add_place(${acmeSpace}::uuid, ${connection}::uuid, 'service', ${server}, 'Acme’s Linear') as place`;
        const tokens = linear.issue();
        const refresh = JSON.stringify({ issuer: linear.issuer, resource: server, token: tokens.refresh });
        await s.tx`
          select keep_credentials(${connection}::uuid, ${keys.seal(refresh, `connection ${connection} refresh token`)}, ${keys.seal(tokens.access, `connection ${connection} access token`)}, now() + interval '1 hour')
        `;
        return { connection, place };
      });
      const broker = { sql, vault: keys, connectors: connectorsFor({ service: { home: () => new URL('https://homing.example'), guard: guardFor(() => [linear]), sql, vault: keys } }) };
      const anas = async () => (await as({ person: ana.id }, (s) => placesFor(s, acmeSpace), sql))[0];
      const listed = await catalogFor(broker, { person: ana.id }, await anas(), { fresh: true });
      const [getIssue, saveComment] = 'catalog' in listed ? listed.catalog.tools : assert.fail('no list');
      const nowhere = crypto.randomUUID();
      // Each new function, for a place, as a principal: what it answers, or how it refuses.
      const calls = (at: string) => [
        (s: Session) => s.tx`select choose_tools(${at}::uuid, 'reads', ${[getIssue.name]}::text[], ${[getIssue.fingerprint]}::text[], ${s.tx.array([true])}::boolean[])`,
        (s: Session) => s.tx`select choose_tools(${at}::uuid, 'nothing', '{}'::text[], '{}'::text[], '{}'::boolean[])`,
        (s: Session) => s.tx`select follow_later(${at}::uuid, true)`,
        (s: Session) => s.tx`select settle_choice(${at}::uuid, 'everything', '{}'::text[])`,
        (s: Session) => s.tx`select notice_tools(${at}::uuid, ${[saveComment.name]}::text[], ${[saveComment.fingerprint]}::text[], ${['added']}::text[])`,
        (s: Session) => s.tx`select accept_tools(${at}::uuid, ${[saveComment.name]}::text[], ${[saveComment.fingerprint]}::text[], 'changes')`,
      ];
      const refusal = (principal: Principal, call: (s: Session) => Promise<unknown>) => as(principal, call, sql).then(() => 'done', (error: { code?: string; message?: string }) => `${error.code} ${error.message}`);

      // Her assistant can't choose, let later tools in, keep a choice or note a tool, through any function or by writing the connection.
      for (const call of calls(place)) assert.match(await refusal({ person: ana.id, agent: 'Claude' }, call), /^42501 /);
      if (sql === db) {
        for (const column of [sql`unasked = 'everything'`, sql`later = true`, sql`asks_first = '{}'`, sql`noticed = '[]'`]) {
          await assert.rejects(as({ person: ana.id, agent: 'Claude' }, (s) => s.tx`update connections set ${column} where id = ${connection}::uuid`, sql), refused);
        }
      }
      for (const intruder of [cara, ben]) {
        // Nor can Cara or Ben, in Homing or through an assistant: each refuses them as for a place that doesn't exist.
        for (const principal of [{ ...intruder, direct: true as const }, { person: intruder.id }, { person: intruder.id, agent: 'Claude' }]) {
          const theirs = calls(place);
          const none = calls(nowhere);
          for (let n = 0; n < theirs.length; n++) assert.equal(await refusal(principal, theirs[n]), await refusal(principal, none[n]), `${n}`);
        }
        // And read nothing of what she chose, through Homing or straight against the database.
        assert.deepEqual(await as({ person: intruder.id }, (s) => placesFor(s, acmeSpace), sql), []);
        if (sql === db) assert.deepEqual([...await as({ person: intruder.id }, (s) => s.tx`select unasked, later, asks_first, noticed from connections where id = ${connection}::uuid`, sql)], []);
      }
      assert.deepEqual((await admin`select unasked, later, accepted, asks_first, noticed from connections where id = ${connection}`)[0], { unasked: null, later: false, accepted: [], asksFirst: [], noticed: [] });

      // Ana chooses what only reads and lets later tools in. A note made for her, as Homing makes them, of a tool that changes something, makes nothing run.
      await as({ ...ana, direct: true }, (s) => s.tx`select choose_tools(${place}::uuid, 'reads', ${[getIssue.name]}::text[], ${[getIssue.fingerprint]}::text[], ${s.tx.array([true])}::boolean[])`, sql);
      await as({ ...ana, direct: true }, (s) => s.tx`select follow_later(${place}::uuid, true)`, sql);
      await as({ person: ana.id }, calls(place)[4], sql);
      const noted = await anas();
      assert.deepEqual([noted.noticed.map((one) => one.name), noted.accepted.map((one) => one.name), noted.asksFirst], [['save_comment'], ['get_issue'], []]);
      const claude = { person: ana.id, agent: 'Claude', clientId: 'claude' };
      assert.deepEqual(await askTool(broker, claude, noted, 'save_comment', {}).then((asked) => 'problem' in asked && asked.problem), 'changed');
      assert.deepEqual(linear.called, []);

      // Then everything, still with later tools let in: whatever Linear lists runs for her assistant, and nothing reaches Linear for Cara's or Ben's.
      await as({ ...ana, direct: true }, (s) => s.tx`select choose_tools(${place}::uuid, 'everything', ${[getIssue.name, saveComment.name]}::text[], ${[getIssue.fingerprint, saveComment.fingerprint]}::text[], ${s.tx.array([true, false])}::boolean[])`, sql);
      assert.equal((await anas()).later, true);
      linear.tools = [...linear.tools, { name: 'delete_issue', description: 'Delete an issue', onlyReads: false }];
      assert.ok('answer' in (await askTool(broker, claude, await anas(), 'delete_issue', {})));
      assert.deepEqual(linear.called, ['delete_issue']);
      const asked = linear.asked.length;
      for (const intruder of [cara, ben]) {
        const theirs = { person: intruder.id, agent: 'Claude', clientId: 'claude' };
        const handed = await anas();
        assert.deepEqual(await catalogFor(broker, theirs, handed, { fresh: true }), { place: handed, problem: 'failed' });
        assert.deepEqual(await askTool(broker, theirs, handed, 'delete_issue', {}), { place: handed, problem: 'failed' });
        assert.deepEqual(await askTool(broker, { person: intruder.id }, handed, 'get_issue', {}, { runs: () => true }), { place: handed, problem: 'failed' });
        assert.deepEqual(await as(theirs, (s) => placesFor(s), sql), []);
      }
      assert.deepEqual([linear.asked.length, linear.called], [asked, ['delete_issue']]);
      assert.deepEqual((await admin`select distinct private_to as person from connection_uses where connection_id = ${connection}`).map((row) => row.person), [ana.id]);
    });

    test('nobody sees or follows another client’s guidance', async () => {
      for (const { intruder, target } of attempts()) {
        await as(intruder.person, async (s) => {
          assert.deepEqual(bodies(await rulesFor(s, target.space)), []);
          assert.deepEqual(bodies(await rulesFor(s, intruder.space)), bodies(intruder.rules));
          assert.equal((await skillsFor(s, target.space)).length, 0);
          assert.deepEqual((await skillsFor(s, intruder.space)).map((skill) => skill.pageId), [intruder.skill.pageId]);
          assert.equal(await readPage(s, target.skill.pageId), undefined);
          // Nor as a skill of their assistant's own: theirs, Homing's for their mailbox, and Homing's that everyone gets.
          assert.deepEqual((await offeredSkills(s)).map((skill) => skill.name), [intruder.skill.name, 'learn-from-a-mailbox', 'onboard-a-project', 'organize-a-space']);
          assert.equal(await offeredSkill(s, target.skill.pageId), undefined);
          const found = await search(s, target.skill.name.replaceAll('-', ' '));
          assert.ok(found.every((hit) => hit.spaceId === intruder.space || hit.spaceId === intruder.person.personalSpaceId));
          const fitting = await skillsMatching(s, `${target.skill.name.replaceAll('-', ' ')} ${target.name}`, 20);
          assert.ok(fitting.every((skill) => skill.spaceId === intruder.space || skill.spaceId === intruder.person.personalSpaceId));
          assert.equal(await readProposal(s, target.proposal.id), undefined);
          assert.equal((await openProposals(s, target.space)).length, 0);
          for (const rule of target.rules) {
            assert.equal(await readItem(s, rule.id), undefined);
            const hits = await search(s, rule.body);
            assert.ok(hits.every((hit) => hit.spaceId === intruder.space || hit.spaceId === intruder.person.personalSpaceId));
          }
        }, sql);
      }
    });

    test('nobody changes another client’s guidance', async () => {
      for (const { intruder, target } of attempts()) {
        const me = { ...intruder.person, direct: true as const };
        const rule = { spaceId: target.space, kind: 'requirement', body: 'Hello' } as const;
        for (const shared of [true, false]) {
          await assert.rejects(as(me, (s) => addRule(s, { ...rule, shared }), sql), AccessDenied);
        }
        for (const { id } of target.rules) {
          assert.equal(await as(me, (s) => editRule(s, id, 'Changed'), sql), undefined);
          assert.equal(await as(me, (s) => removeRule(s, id), sql), false);
          // Nor through a proposal of their own, from their assistant.
          const assistant = { ...intruder.person, agent: 'Claude' };
          await assert.rejects(as(assistant, (s) => proposeRule(s, { action: 'remove rule', spaceId: target.space, ruleId: id }), sql), AccessDenied);
        }
        await assert.rejects(
          as({ ...intruder.person, agent: 'Claude' }, (s) => proposeRule(s, { action: 'add rule', spaceId: target.space, kind: 'requirement', text: 'Hello' }), sql),
          AccessDenied,
        );
        // And they can't decide the other client's proposal.
        assert.equal(await as(me, (s) => decide(s, target.proposal.id, { approve: true }), sql), undefined);
        const skill = [{ path: 'SKILL.md', body: '---\nname: hello\ndescription: Hello\n---\n' }];
        await assert.rejects(as(me, (s) => saveSkill(s, { spaceId: target.space, files: skill, shared: true }), sql), AccessDenied);
        // Nor include the other client's rules or skill in their own space, directly or through their assistant.
        for (const included of [{ space: target.space }, { skill: target.skill.pageId }]) {
          for (const shared of [true, false]) {
            await assert.rejects(as(me, (s) => addInclude(s, { spaceId: intruder.space, included, shared }), sql), IncludeRefused);
            await assert.rejects(
              as({ ...intruder.person, agent: 'Claude' }, (s) => proposeInclude(s, { action: 'add include', spaceId: intruder.space, included, shared }), sql),
              IncludeRefused,
            );
          }
        }
      }
      await assertUntouched();
    });
  });
}

describe('straight against the database', () => {
  test('each person reads only their own client’s rows', async () => {
    for (const { name, person, space, pages: ownPages, items, folded, rules: ownRules, skill, source, proposal, connection, modelCall, assistantCall } of [acme, beta]) {
      await as(person, async (s) => {
        const texts = await s.tx`select body from content where kind = 'text' order by created_at`;
        const removals = await s.tx`select supersedes, folded_into from content where kind = 'removed' and folded_into is not null`;
        const rules = await s.tx`select body from content where kind in ('requirement', 'preference') order by created_at`;
        const titles = await s.tx`select body from content where kind = 'title' order by created_at`;
        const sources = await s.tx`select excerpt from sources order by created_at`;
        const history = await s.tx`select body from revisions`;
        const citations = await s.tx`select source_id from citations`;
        const pages = await s.tx`select id from pages`;
        const spaces = await s.tx`select name from spaces order by created_at`;
        const people = await s.tx`select name from people`;
        const members = await s.tx`select distinct person_id from memberships`;
        const access = await s.tx`select distinct person_id from space_access`;
        const proposals = await s.tx`select change ->> 'text' as text from proposals where action <> 'send'`;
        const sends = await s.tx`select change -> 'mail' ->> 'text' as text, place_id from proposals where action = 'send'`;
        const done = await s.tx`select item, link from connection_uses where item is not null`;
        const tasks = await s.tx`select title from tasks order by created_at`;
        const connections = await s.tx`select address from connections`;
        const places = await s.tx`select space_id from places`;
        const uses = await s.tx`select connection_id from connection_uses`;
        const read = await s.tx`select read_through from sources where read_through is not null`;
        const audiences = await s.tx`select audience from sources where audience is not null`;
        const conversations = await s.tx`select conversation from sources where conversation is not null`;
        const readings = await s.tx`select account, never_read from readings`;
        const signatures = await s.tx`select text from signatures`;
        const signatureImages = await s.tx`select content_id from signature_images`;
        const modelCalls = await s.tx`select id, spaces from model_calls`;
        const moves = await s.tx`select page_id, moved_from from page_moves order by at`;
        const assistantCalls = await s.tx`select session, space_id from assistant_calls`;

        assert.deepEqual(texts.map((row) => row.body), bodies([...items, ...folded].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())));
        assert.deepEqual(removals.map((row) => [row.supersedes, row.foldedInto]), [[folded[1].id, items.at(-1)!.id]]);
        assert.deepEqual(rules.map((row) => row.body), bodies(ownRules));
        assert.deepEqual(titles.map((row) => row.body), [`${name} plans`, 'Notes', skill.name]);
        assert.deepEqual(sources.map((row) => row.excerpt), [source.excerpt, `From: Gunnar <gunnar@${connection.address.split('@')[1]}>`]);
        assert.equal(history.length, 1);
        assert.deepEqual(citations.map((row) => row.sourceId), [source.id]);
        assert.equal(pages.length, 4);
        assert.deepEqual(spaces.map((row) => row.name), ['Personal', name]);
        assert.deepEqual(people.map((row) => row.name), [person.name]);
        assert.deepEqual(members.map((row) => row.personId), [person.id]);
        assert.deepEqual(access.map((row) => row.personId), [person.id]);
        assert.deepEqual(proposals.map((row) => row.text), [proposal.change.text]);
        assert.deepEqual(tasks.map((row) => row.title), [`${name}: book the venue`, `${name}: call the lawyer`]);
        assert.deepEqual(connections.map((row) => row.address), [connection.address]);
        // Their mailbox and its calendar.
        assert.deepEqual(places.map((row) => row.spaceId), [space, space]);
        assert.deepEqual(uses.map((row) => row.connectionId), [connection.id, connection.id]);
        assert.deepEqual(sends.map((row) => [row.text, row.placeId]), [[`Our price for ${connection.address} is 900.`, connection.place]]);
        assert.deepEqual(done.map((row) => [row.item, row.link]), [[`AAkDraft${connection.address}`, `https://outlook.office365.com/owa/?ItemID=${connection.address}`]]);
        assert.deepEqual(read.map((row) => row.readThrough), [connection.id]);
        assert.deepEqual(audiences.map((row) => row.audience), [{ people: [{ name: person.name, address: connection.address }], more: 0 }]);
        assert.deepEqual(conversations.map((row) => row.conversation), [`AAQk${connection.address}`]);
        assert.deepEqual(readings.map((row) => [row.account, row.neverRead.map((entry: { sender?: string }) => entry.sender)]), [[connection.account, [undefined, `news@${connection.address.split('@')[1]}`]]]);
        assert.deepEqual(signatures.map((row) => row.text), [`Signed for ${connection.address}`]);
        assert.deepEqual(signatureImages.map((row) => row.contentId), [logoOf(connection.address)]);
        assert.deepEqual(modelCalls.map((row) => [row.id, row.spaces]), [[modelCall, [space]]]);
        assert.deepEqual(moves.map((row) => [row.pageId, row.movedFrom]), [[ownPages[1], person.personalSpaceId], [ownPages[1], space]]);
        assert.deepEqual(assistantCalls.map((row) => [row.session, row.spaceId]), [[assistantCall, space]]);
      });
      // Nobody reads credentials at all, not even their own: only the functions that use them do.
      await assert.rejects(as(person, (s) => s.tx`select * from credentials`), refused);
    }
  });

  test('a person’s time zone is theirs alone: only they set it, in the app, and nobody else reads it, not even a colleague in the same space', async () => {
    const [ana, cara] = [await person('Ana'), await person('Cara')];
    await as({ ...ana, direct: true }, async (s) => addMember(s, await createSpace(s, { name: 'Acme' }), cara.id));
    await as({ ...ana, direct: true }, (s) => s.tx`select set_time_zone('Europe/Oslo')`);
    const zoneOf = async (who: Person) => (await admin<{ timeZone: string | null }[]>`select time_zone from people where id = ${who.id}`)[0].timeZone;
    const ownZone = (who: Principal) => as(who, async (s) => (await s.tx<{ zone: string | null }[]>`select own_time_zone() as zone`)[0].zone);
    // Her assistant reads it, and nobody but Ana herself in the app changes it: not her assistant, not Ana other than directly, not Cara.
    assert.equal(await ownZone({ person: ana.id, agent: 'Claude' }), 'Europe/Oslo');
    for (const who of [{ person: ana.id, agent: 'Claude' }, { person: ana.id }, { person: ana.id, agent: 'Claude', direct: true as const }] as Principal[]) {
      await assert.rejects(as(who, (s) => s.tx`select set_time_zone('Asia/Tokyo')`), refused);
    }
    await as({ ...cara, direct: true }, (s) => s.tx`select set_time_zone('America/New_York')`);
    assert.deepEqual([await zoneOf(ana), await zoneOf(cara)], ['Europe/Oslo', 'America/New_York']);
    // Cara sees Ana's name, as they share a space, and never her time zone, nor does anyone else.
    for (const who of [cara, beta.person]) {
      assert.equal((await as(who, (s) => s.tx`select name from people`)).some((row) => row.name === 'Ana'), who === cara);
      assert.equal(await ownZone(who), who === cara ? 'America/New_York' : null);
      for (const query of [(s: Session) => s.tx`select time_zone from people`, (s: Session) => s.tx`select * from people`, (s: Session) => s.tx`update people set time_zone = 'UTC'`]) {
        await assert.rejects(as({ ...who, direct: true }, query), refused);
      }
    }
    assert.deepEqual([await zoneOf(ana), await zoneOf(cara)], ['Europe/Oslo', 'America/New_York']);
  });

  test('Homing’s registrations with servers are nobody’s: no person reads or writes them, and an assistant can’t use them at all', async () => {
    const ana = await person('Ana');
    const issuer = 'https://leak-registration.service.test';
    await admin`select keep_service_registration(${issuer}, 'homing-at-leak', 'client_secret_post', ${Buffer.from('sealed secret of homing-at-leak')}, null, null)`;
    const claude: Principal = { person: ana.id, agent: 'Claude' };
    for (const who of [ana, { ...ana, direct: true as const }, claude]) {
      await assert.rejects(as(who, (s) => s.tx`select * from registrations`), refused);
      await assert.rejects(as(who, (s) => s.tx`insert into registrations (provider, origin, tenant, client_id, auth_method) values ('service', 'homing', 'https://elsewhere.test', 'mine', 'none')`), refused);
      await assert.rejects(as(who, (s) => s.tx`update registrations set client_id = 'mine'`), refused);
    }
    // Only Homing itself uses them, never while an assistant acts: to read one, keep one or forget one.
    for (const query of [
      (s: Session) => s.tx`select * from service_registration(${issuer}, null)`,
      (s: Session) => s.tx`select keep_service_registration(${issuer}, 'mine', 'none', null, null, 'homing-at-leak')`,
      (s: Session) => s.tx`select forget_service_registration(${issuer}, 'homing-at-leak')`,
    ]) {
      await assert.rejects(as(claude, query), refused);
    }
    assert.deepEqual([...await admin<{ clientId: string; forgottenAt: Date | null }[]>`select client_id, forgotten_at from registrations where tenant = ${issuer}`], [{ clientId: 'homing-at-leak', forgottenAt: null }]);
  });

  test('nobody writes to another client’s space', async () => {
    for (const { intruder, target } of attempts()) {
      const me = intruder.person;
      const [page] = target.pages;
      const insert = (privateTo: string | null) =>
        as(me, (s) => s.tx`
          insert into content (space_id, page_id, private_to, body)
          values (${target.space}, ${page}, ${privateTo}, 'Hello')
        `);
      await assert.rejects(insert(null), refused); // the shared side
      await assert.rejects(insert(me.id), refused); // a private side of their own
      await assert.rejects(insert(target.person.id), refused); // the other person's private side

      await assert.rejects(as(me, (s) => s.tx`
        insert into sources (space_id, private_to, excerpt) values (${target.space}, ${me.id}, 'Hello')
      `), refused);
      await assert.rejects(as(me, (s) => s.tx`
        insert into pages (space_id) values (${target.space})
      `), refused);
      await assert.rejects(as(me, (s) => s.tx`
        insert into citations (content_id, source_id) values (${intruder.items[1].id}, ${target.source.id})
      `), refused);
      // Nor take one of theirs off their page by folding it into something, theirs or the intruder's own, nor fold their own into theirs.
      const [joined, folded] = [target.items.at(-1)!, target.folded[0]];
      for (const [supersedes, into, privateTo] of [[target.items[1].id, joined.id, me.id], [target.items[1].id, joined.id, target.person.id], [joined.id, joined.id, me.id]]) {
        await assert.rejects(as({ ...me, agent: 'Claude' }, (s) => s.tx`
          insert into content (space_id, page_id, private_to, kind, body, supersedes, folded_into)
          values (${target.space}, ${joined.pageId}, ${privateTo}, 'removed', '', ${supersedes}, ${into})
        `), refused);
      }
      const [ownJoined] = intruder.items.slice(-1);
      await assert.rejects(as({ ...me, agent: 'Claude' }, (s) => s.tx`
        insert into content (space_id, page_id, private_to, kind, body, supersedes, folded_into)
        values (${intruder.space}, ${ownJoined.pageId}, ${me.id}, 'removed', '', ${ownJoined.id}, ${folded.id})
      `), (error: { code?: string }) => ['42501', '23503'].includes(error.code ?? ''));

      // Nor a place there, on another's connection or their own, nor a connection or credentials of the other's.
      for (const connection of [target.connection.id, intruder.connection.id]) {
        await assert.rejects(as({ ...me, direct: true }, (s) => s.tx`
          insert into places (connection_id, space_id, private_to, kind, resource) values (${connection}, ${target.space}, ${me.id}, 'mailbox', 'x')
        `), refused);
      }
      // Nor connect an account or rename one but in Homing itself, never through an assistant, nor rename the other's there either.
      for (const principal of [{ ...me, agent: 'Claude' }, { ...me, direct: true as const, agent: 'Claude' }, me]) {
        await assert.rejects(as(principal, (s) => s.tx`select connect_account('microsoft', 't', 'a', 'x@x.test', null, '{Mail.Read}')`), refused);
        await assert.rejects(as(principal, (s) => s.tx`select rename_connection(${intruder.connection.id}::uuid, 'Mine')`), refused);
      }
      await assert.rejects(as({ ...me, direct: true }, (s) => s.tx`select rename_connection(${target.connection.id}::uuid, 'Mine')`), refused);
      // Nor add a place through the other's connection, even in their own space, or through their own in the other's space.
      await assert.rejects(as({ ...me, direct: true }, (s) => s.tx`select add_place(${intruder.space}::uuid, ${target.connection.id}::uuid, 'mailbox', 'x')`), refused);
      await assert.rejects(as({ ...me, direct: true }, (s) => s.tx`select add_place(${target.space}::uuid, ${intruder.connection.id}::uuid, 'mailbox', 'x')`), refused);
      await assert.rejects(as(me, (s) => s.tx`update connections set person_id = ${me.id} where id = ${target.connection.id}`), refused);
      await assert.rejects(as(me, (s) => s.tx`update places set private_to = ${me.id} where id = ${target.connection.place}`), refused);
      await assert.rejects(as(me, (s) => s.tx`update places set private_to = ${me.id} where id = ${target.connection.calendar}`), refused);
      await assert.rejects(as({ ...me, direct: true }, (s) => s.tx`select add_place(${intruder.space}::uuid, ${target.connection.id}::uuid, 'calendar', ${target.connection.account})`), refused);
      await assert.rejects(as(me, (s) => s.tx`insert into credentials (connection_id, refresh_token) values (${target.connection.id}, '\\x00')`), refused);
      await assert.rejects(as(me, (s) => s.tx`select keep_credentials(${target.connection.id}::uuid, '\\x00', null, null)`), refused);
      await assert.rejects(as(me, (s) => s.tx`select connection_needs_attention(${target.connection.id}::uuid, '\\x00')`), refused);
      await assert.rejects(as(me, (s) => s.tx`select keep_refreshed(${target.connection.id}::uuid, '\\x00', '\\x00', null, null)`), refused);
      assert.equal((await as(me, (s) => s.tx`select * from credentials_of(${target.connection.id}::uuid)`)).length, 0);
      // Nor record a use of the other's mailbox, or keep a source as read through it, or through their own in the other's space.
      await assert.rejects(as(me, (s) => s.tx`
        insert into connection_uses (connection_id, place_id, space_id, private_to, operation)
        values (${target.connection.id}, ${target.connection.place}, ${target.space}, ${me.id}, 'read')
      `), refused);
      await assert.rejects(as(me, (s) => s.tx`
        insert into sources (space_id, private_to, excerpt, read_through) values (${intruder.space}, ${me.id}, 'Hello', ${target.connection.id})
      `), refused);
      await assert.rejects(as(me, (s) => s.tx`
        insert into sources (space_id, private_to, excerpt, read_through) values (${target.space}, ${me.id}, 'Hello', ${intruder.connection.id})
      `), refused);
      // Nor record a conversation for a source Homing didn't read.
      await assert.rejects(as(me, (s) => s.tx`
        insert into sources (space_id, private_to, excerpt, conversation) values (${intruder.space}, ${me.id}, 'Hello', 'AAQk')
      `), refused);
      // Nor begin, move on or change what's never read in reading the other's mailbox, as them or their assistant, nor write the row itself.
      for (const principal of [{ ...me, direct: true as const }, { person: me.id, agent: 'Claude' }]) {
        await assert.rejects(as(principal, (s) => s.tx`select * from move_reading(${target.connection.place}::uuid, true, now(), now(), null, null, null)`), refused);
        await assert.rejects(as(principal, (s) => s.tx`select * from move_reading(${target.connection.place}::uuid, false, now(), now(), null, null, null)`), refused);
        await assert.rejects(as(principal, (s) => s.tx`select change_never_read(${target.connection.place}::uuid, false, ${s.tx.json({ sender: `news@${target.connection.address.split('@')[1]}` })}, '[]')`), refused);
        await assert.rejects(as(principal, (s) => s.tx`update readings set never_read = '[]' where account = ${target.connection.account}`), refused);
        await assert.rejects(as(principal, (s) => s.tx`insert into readings (private_to, provider, tenant, account, kind, resource) values (${target.person.id}, 'microsoft', 't', ${target.connection.account}, 'mailbox', 'x')`), refused);
        // Nor set or change the other's signature.
        await assert.rejects(as(principal, (s) => s.tx`select set_signature(${target.connection.place}::uuid, 'Mine now')`), refused);
        await assert.rejects(as(principal, (s) => s.tx`update signatures set text = 'Mine now' where account = ${target.connection.account}`), refused);
        await assert.rejects(as(principal, (s) => s.tx`insert into signatures (private_to, provider, tenant, account, kind, resource, text) values (${target.person.id}, 'microsoft', 't', ${target.connection.account}, 'mailbox', 'x', 'Mine')`), refused);
        // Nor its images.
        await assert.rejects(as(principal, (s) => s.tx`update signature_images set bytes = ${Buffer.from([0])} where account = ${target.connection.account}`), refused);
        await assert.rejects(as(principal, (s) => s.tx`delete from signature_images where account = ${target.connection.account}`), refused);
        await assert.rejects(as(principal, (s) => s.tx`
          insert into signature_images (private_to, provider, tenant, account, kind, resource, position, content_id, content_type, bytes)
          select private_to, provider, tenant, account, kind, resource, 2, 'mine@homing', 'image/png', ${Buffer.from([0x89, 0x50])} from signature_images where account = ${target.connection.account}
        `), refused);
      }

      // Nor propose sending from the other's mailbox, in either space, record how the other's send ended, or say what the other's use acted on.
      for (const space of [target.space, intruder.space]) {
        await assert.rejects(as({ ...me, agent: 'Claude' }, (s) => s.tx`
          insert into proposals (space_id, private_to, action, place_id, change) values (${space}, ${me.id}, 'send', ${target.connection.place}, '{}')
        `), refused);
      }
      for (const set of [{ outcome: 'sent' }, { result: 'Sent' }, { state: 'approved', outcome: 'sending' }]) {
        for (const principal of [me, { ...me, direct: true as const }]) {
          const changed = await as(principal, (s) => s.tx`update proposals set ${s.tx(set)} where id = ${target.connection.send} returning id`);
          assert.equal(changed.length, 0);
        }
      }
      assert.equal((await as(me, (s) => s.tx`update connection_uses set item = 'x', link = null where id = ${target.connection.use} returning id`)).length, 0);

      // Nor send the other client's space to Homing's model, settle the other's call, or turn
      // model processing on or off there, or see what anyone spent.
      for (const spaces of [[target.space], [intruder.space, target.space], [target.person.personalSpaceId]]) {
        await assert.rejects(as(me, (s) => s.tx`select * from reserve_model_call('sort', 'test/cheaper', ${s.tx.array(spaces)}::uuid[], 0)`), refused);
      }
      await assert.rejects(as(me, (s) => s.tx`
        insert into model_calls (person_id, purpose, model, spaces, reserved) values (${me.id}, 'sort', 'test/cheaper', ${s.tx.array([target.space])}::uuid[], 0)
      `), refused);
      assert.equal((await as(me, (s) => s.tx`select settle_model_call(${target.modelCall}::uuid, 'done', 0, 'provider', 0, 0) as settled`))[0].settled, false);
      await assert.rejects(as(me, (s) => s.tx`update model_calls set cost = 0 where id = ${target.modelCall}`), refused);
      for (const on of [false, true]) {
        await assert.rejects(as({ ...me, direct: true }, (s) => s.tx`select set_model_processing(${target.space}::uuid, ${on})`), refused);
      }
      assert.equal((await as(me, (s) => s.tx`select * from model_processing_of(${target.space}::uuid)`)).length, 0);
      await assert.rejects(as(me, (s) => s.tx`select * from model_usage_this_month()`), refused);

      // Nor a proposal there, for anyone.
      for (const privateTo of [me.id, target.person.id]) {
        await assert.rejects(as({ ...me, agent: 'Claude' }, (s) => s.tx`
          insert into proposals (space_id, private_to, action, change)
          values (${target.space}, ${privateTo}, 'add rule', ${s.tx.json({ kind: 'requirement', text: 'Hello', shared: true })})
        `), refused);
      }

      // Nor a task there, on any side, nor one given to the other person.
      for (const privateTo of [null, me.id, target.person.id]) {
        await assert.rejects(as({ ...me, direct: true }, (s) => s.tx`
          insert into tasks (space_id, private_to, title) values (${target.space}, ${privateTo}, 'Hello')
        `), refused);
      }
      await assert.rejects(as({ ...me, direct: true }, (s) => s.tx`
        insert into tasks (space_id, title, assignee) values (${intruder.space}, 'Hello', ${target.person.id})
      `), { code: '23514' });

      // Nor a proposal to share the other client's task, in either space.
      for (const space of [target.space, intruder.space]) {
        await assert.rejects(as({ ...me, agent: 'Claude' }, (s) => s.tx`
          insert into proposals (space_id, private_to, action, task_id, change)
          values (${space}, ${me.id}, 'share task', ${target.tasks[1]}, '{}')
        `), refused);
      }

      // Nor a proposal to archive the other client's page, in either space.
      for (const space of [target.space, intruder.space]) {
        await assert.rejects(as({ ...me, agent: 'Claude' }, (s) => s.tx`
          insert into proposals (space_id, private_to, action, page_id, change)
          values (${space}, ${me.id}, 'archive page', ${page}, '{}')
        `), refused);
      }

      // Nor include the other client's rules or skill in their own space, for anyone, nor propose it.
      for (const [column, id] of [['space_included', target.space], ['skill_included', target.skill.pageId]] as const) {
        for (const privateTo of [null, me.id]) {
          await assert.rejects(as({ ...me, direct: true }, (s) => s.tx`
            insert into includes (space_id, private_to, ${s.tx(column)}) values (${intruder.space}, ${privateTo}, ${id})
          `), refused);
        }
        // A proposal of their own to include it never gets to say what it would include.
        await assert.rejects(as({ ...me, agent: 'Claude' }, async (s) => {
          const [proposal] = await s.tx`
            insert into proposals (space_id, private_to, action, change)
            values (${intruder.space}, ${me.id}, 'add include', ${s.tx.json({ shared: false })})
            returning id
          `;
          await s.tx`insert into proposal_includes (proposal_id, ${s.tx(column)}) values (${proposal.id}, ${id})`;
        }), refused);
      }

      // Nor anything through an import, which writes only into spaces it makes: not a page, source or
      // task in the other client's space, nor an item, gathering or archive on one of their pages, nor
      // a citation, an earlier version or a share of what's theirs, whichever space the rows claim.
      const now = new Date().toISOString();
      const imported = (lists: (own: { space: string; page: string }) => Record<string, unknown[]>) => {
        const own = { space: crypto.randomUUID(), page: crypto.randomUUID() };
        return {
          from: { instance: 'https://elsewhere.test', exportedBy: 'Mallory', exportedAt: now, space: crypto.randomUUID() },
          spaces: [{ id: own.space, name: 'Imported', parent: null, closed: false, archivedAt: null, imported: {} }],
          pages: [{ id: own.page, space: own.space, type: null, createdAt: now, archivedAt: null, imported: {} }],
          items: [] as unknown[], citations: [] as unknown[], sources: [] as unknown[], revisions: [] as unknown[], gathered: [] as unknown[], pageArchives: [] as unknown[], tasks: [] as unknown[],
          ...lists(own),
        };
      };
      const item = (fields: Record<string, unknown>) => ({ id: crypto.randomUUID(), kind: 'text', path: null, body: 'Hello', private: false, supersedes: null, reachesDown: false, publishedFrom: null, publishedAt: null, createdAt: now, writtenAt: now, imported: {}, ...fields });
      const [theirs] = target.items;
      // Refused, or pointing to what isn't there as far as the keys go.
      const kept = (error: { code?: string }) => ['42501', '23503'].includes(error.code ?? '');
      // One that stays in its own spaces goes in, and is undone here.
      await assert.rejects(as({ ...me, direct: true }, async (s) => {
        const own = imported((space) => ({ items: [item({ page: space.page, space: space.space, kind: 'title' })] }));
        await importInto(s, own as never);
        throw new Error('undone');
      }), /undone/);
      for (const bundle of [
        imported(() => ({ pages: [{ id: crypto.randomUUID(), space: target.space, type: null, createdAt: now, archivedAt: null, imported: {} }] })),
        imported((own) => ({ items: [item({ page, space: own.space })] })),
        imported(() => ({ items: [item({ page, space: target.space })] })),
        imported((own) => ({ items: [item({ page, space: own.space, private: true })] })),
        imported((own) => ({ items: [item({ page: own.page, space: own.space, supersedes: theirs.id })] })),
        imported((own) => ({ items: [item({ page: own.page, space: own.space, publishedFrom: theirs.id })] })),
        imported((own) => {
          const kept = item({ page: own.page, space: own.space, private: true });
          return { items: [kept, item({ page: own.page, space: own.space, private: true, kind: 'removed', body: '', supersedes: kept.id, foldedInto: theirs.id })] };
        }),
        imported(() => ({ sources: [{ id: crypto.randomUUID(), space: target.space, private: false, reference: null, excerpt: 'Hello', createdAt: now, imported: {} }] })),
        imported(() => ({ tasks: [{ id: crypto.randomUUID(), space: target.space, private: false, title: 'Hello', description: null, due: null, doneAt: null, createdAt: now, updatedAt: now, imported: {} }] })),
        imported(() => ({ citations: [{ item: intruder.items[1].id, source: target.source.id }] })),
        imported((own) => ({ revisions: [{ item: theirs.id, space: own.space, private: false, body: 'Hello', writtenAt: now, replacedAt: now, imported: {} }] })),
        imported(() => ({ revisions: [{ item: theirs.id, space: target.space, private: false, body: 'Hello', writtenAt: now, replacedAt: now, imported: {} }] })),
        imported((own) => ({ gathered: [{ collection: own.page, page, space: own.space, private: false, createdAt: now, imported: {} }] })),
        imported(() => ({ gathered: [{ collection: page, page: theirs.pageId, space: target.space, private: false, createdAt: now, imported: {} }] })),
        imported(() => ({ pageArchives: [{ page, archived: true, at: now, imported: {} }] })),
        // Nor an include in their space, nor of their guidance, nor of anything the import didn't bring.
        imported((own) => ({ includes: [{ space: target.space, private: true, rules: own.space, skill: null, addedAt: now, imported: {} }] })),
        imported((own) => ({ includes: [{ space: own.space, private: true, rules: target.space, skill: null, addedAt: now, imported: {} }] })),
        imported((own) => ({ includes: [{ space: own.space, private: true, rules: null, skill: target.skill.pageId, addedAt: now, imported: {} }] })),
        imported((own) => ({ includes: [{ space: own.space, private: true, rules: intruder.space, skill: null, addedAt: now, imported: {} }] })),
        imported((own) => ({ includes: [{ space: own.space, private: true, rules: null, skill: intruder.skill.pageId, addedAt: now, imported: {} }] })),
      ]) {
        await assert.rejects(as({ ...me, direct: true }, (s) => importInto(s, bundle as never)), kept);
      }
      // Nor write into the other client's import under way, finish it or take it out.
      const theirs_ = await as({ ...target.person, direct: true }, async (s) => (await s.tx<{ id: string }[]>`select import_begin(${s.tx.json({
        from: { instance: 'https://elsewhere.test', exportedBy: 'Them', exportedAt: now, space: crypto.randomUUID() },
        spaces: [{ id: crypto.randomUUID(), name: 'Theirs, coming', parent: null, closed: false, archivedAt: null, imported: {} }],
      })}) as id`)[0].id);
      for (const call of [
        (s: Session) => s.tx`select import_load(${theirs_}::uuid, ${s.tx.json({ pages: [] })})`,
        (s: Session) => s.tx`select import_finish(${theirs_}::uuid, ${s.tx.json({ includes: [] })})`,
        (s: Session) => s.tx`select import_discard(${theirs_}::uuid, 5000)`,
      ]) {
        await assert.rejects(as({ ...me, direct: true }, call), refused);
      }
      // Nor see that it's under way, though they do, nor take it out as if it had stopped.
      const under = (who: Person) => as(who, async (s) => (await s.tx<{ n: number }[]>`select count(*)::int as n from importing`)[0].n);
      assert.equal(await under(me), 0);
      assert.equal(await under(target.person), 1);
      assert.equal((await as({ ...me, direct: true }, (s) => s.tx<{ done: boolean }[]>`select import_discard_stale(${theirs_}::uuid, 5000) as done`))[0].done, true);
      assert.equal(await under(target.person), 1);
      while (!(await as({ ...target.person, direct: true }, (s) => s.tx<{ done: boolean }[]>`select import_discard(${theirs_}::uuid, 5000) as done`))[0].done);
      // Nor on pages of theirs that anyone may write on, as far as the page goes: a page with
      // nothing on it yet, their overview, and two pages with titles, for a collection.
      const [empty, overview, first, second] = await admin<{ id: string }[]>`
        insert into pages (space_id, type) values (${target.space}, null), (${target.space}, 'overview'), (${target.space}, null), (${target.space}, null) returning id
      `;
      await admin`
        insert into content (page_id, space_id, kind, body, written_by)
        values (${first.id}, ${target.space}, 'title', 'First', ${target.person.id}), (${second.id}, ${target.space}, 'title', 'Second', ${target.person.id})
      `;
      for (const bundle of [
        imported(() => ({ items: [item({ page: empty.id, space: target.space })] })),
        imported(() => ({ items: [item({ page: overview.id, space: target.space })] })),
        imported(() => ({ gathered: [{ collection: first.id, page: second.id, space: target.space, private: true, createdAt: now, imported: {} }] })),
      ]) {
        await assert.rejects(as({ ...me, direct: true }, (s) => importInto(s, bundle as never)), refused);
      }
      await admin`delete from content where page_id in ${admin([first.id, second.id])}`;
      await admin`delete from pages where id in ${admin([empty.id, overview.id, first.id, second.id])}`;

      // Nor a rule on the other client's guidance page, editing directly.
      await assert.rejects(as(me, (s) => s.tx`select guidance_page(${target.space})`), refused);
      const [rule] = target.rules;
      await assert.rejects(as({ ...me, direct: true }, (s) => s.tx`
        insert into content (space_id, page_id, kind, body, reaches_down)
        values (${target.space}, ${rule.pageId}, 'requirement', 'Hello', true)
      `), refused);
    }
  });

  test('nobody changes or deletes another client’s items', async () => {
    for (const { intruder, target } of attempts()) {
      const ids = [...target.items, ...target.rules].map((item) => item.id);
      const changed = await as(intruder.person, (s) => s.tx`
        update content set body = 'Changed' where id in ${s.tx(ids)} returning id
      `);
      assert.equal(changed.length, 0);
      await assert.rejects(as(intruder.person, (s) => s.tx`delete from content where id in ${s.tx(ids)}`), refused);

      const decided = await as({ ...intruder.person, direct: true }, (s) => s.tx`
        update proposals set state = 'approved' where id = ${target.proposal.id} returning id
      `);
      assert.equal(decided.length, 0);
      await assert.rejects(as(intruder.person, (s) => s.tx`delete from proposals where id = ${target.proposal.id}`), refused);

      const ticked = await as({ ...intruder.person, direct: true }, (s) => s.tx`
        update tasks set title = 'Changed', done_at = now() where id in ${s.tx(target.tasks)} returning id
      `);
      assert.equal(ticked.length, 0);
      await assert.rejects(as(intruder.person, (s) => s.tx`delete from tasks where id in ${s.tx(target.tasks)}`), refused);
      for (const task of target.tasks) {
        await assert.rejects(as({ ...intruder.person, direct: true }, (s) => s.tx`select share_task(${task}::uuid)`), refused);
      }
    }
    await assertUntouched();
  });

  test('a plan naming another client’s item, task, rule or person shows none of it, and approving it changes nothing', async () => {
    for (const { intruder, target } of attempts()) {
      const steps: PlanStep[] = [
        { action: 'publish', item: target.items[1].id },
        { action: 'share task', task: target.tasks[1] },
        { action: 'change rule', rule: target.rules[0].id, text: 'Hello' },
        { action: 'change members', person: target.person.id, personName: 'Someone', member: 'add' },
      ];
      const theirs = new RegExp([...bodies(target.items), ...bodies(target.rules), `\\b${target.person.name}\\b`, target.name].join('|'));
      await assert.rejects(
        as({ ...intruder.person, direct: true }, async (s) => {
          // Made straight against the database, in their own space, so nothing checked what it names.
          const [{ id }] = await s.tx<{ id: string }[]>`
            insert into proposals (space_id, private_to, action, change) values (${intruder.space}, ${intruder.person.id}, 'plan', ${s.tx.json({ steps })}) returning id
          `;
          const view = (await readProposal(s, id))!;
          assert.deepEqual(view.plan!.steps.map((step) => [step.item, step.task, step.rule?.now, step.member?.found, step.problem !== null]), [
            [null, null, undefined, undefined, true],
            [null, null, undefined, undefined, true],
            [null, null, null, undefined, true],
            [null, null, undefined, false, true],
          ]);
          const titles = (await s.tx<{ title: string }[]>`select title from tasks where id = ${target.tasks[1]}::uuid`).map((row) => row.title);
          assert.deepEqual(titles, []);
          assert.doesNotMatch(JSON.stringify(proposalData(view)), theirs);
          await decide(s, id, { approve: true, shown: view.plan!.shown });
        }),
        Undecidable,
      );
    }
    await assertUntouched();
  });

  test('nobody gives themselves access to another client', async () => {
    for (const { intruder, target } of attempts()) {
      const me = intruder.person;
      await assert.rejects(as(me, (s) => s.tx`
        insert into memberships (space_id, person_id, role) values (${target.space}, ${me.id}, 'admin')
      `), refused);
      await assert.rejects(as(me, (s) => s.tx`
        insert into space_access (space_id, person_id, admin) values (${target.space}, ${me.id}, true)
      `), refused);
      await assert.rejects(as(me, (s) => s.tx`
        update spaces set parent_id = ${intruder.space} where id = ${target.space}
      `), refused);
      // Nor by moving one client's space into the other's, either way, even editing directly.
      for (const [space, into] of [[target.space, intruder.space], [intruder.space, target.space]]) {
        await assert.rejects(as({ ...me, direct: true }, (s) => s.tx`select move_space(${space}::uuid, ${into}::uuid)`), refused);
      }
    }
  });

  test('nobody deletes another client’s space, nor learns from trying whether it’s there', async () => {
    const nowhere = crypto.randomUUID();
    const tries = {
      delete: (s: Session, space: string) => s.tx`select delete_space(${space}::uuid)`,
      others: (s: Session, space: string) => s.tx`select space_others(${space}::uuid)`,
    };
    for (const { intruder, target } of attempts()) {
      for (const principal of [{ ...intruder.person, direct: true as const }, { person: intruder.person.id, agent: 'Claude' }]) {
        for (const [name, attempt] of Object.entries(tries)) {
          const outcome = (space: string) => as(principal, (s) => attempt(s, space)).then(() => 'done', (error: { code?: string; message: string }) => [error.code, error.message]);
          const theirs = await outcome(target.space);
          assert.deepEqual(theirs, await outcome(nowhere), `${intruder.name}: ${name}`);
          assert.equal(theirs[0], '42501', `${intruder.name}: ${name}`);
        }
      }
      assert.equal((await admin`select count(*)::int from spaces where id = ${target.space}`)[0].count, 1);
    }
    await assertUntouched();
  });

  test('nobody can put their own table in place of Homing’s', async () => {
    await assert.rejects(
      as(acme.person, (s) => s.tx`create temp table space_access (person_id uuid, space_id uuid, admin boolean)`),
      refused,
    );
  });

  test('sign-in and Homing can’t read each other’s tables', async () => {
    const [role] = await authDb`select rolsuper, rolbypassrls from pg_roles where rolname = current_user`;
    assert.deepEqual(role, { rolsuper: false, rolbypassrls: false });

    for (const { schema, name } of await admin`select schemaname as schema, tablename as name from pg_tables where schemaname in ('public', 'auth')`) {
      const sql = schema === 'public' ? authDb : db;
      await assert.rejects(sql.unsafe(`select * from ${schema}."${name}" limit 1`), refused, `${schema}.${name}`);
    }
    // Nor can sign-in use Homing's functions that change people, spaces or access.
    const usable = await admin`
      select proname from pg_proc
      where pronamespace = 'public'::regnamespace and prosecdef and prorettype <> 'trigger'::regtype
        and has_function_privilege('homing_auth', oid, 'execute')
    `;
    assert.deepEqual(usable.map((row) => row.proname), []);
  });

  test('nobody keeps a record of a call for someone else, and nobody changes or deletes one, not even their own', async () => {
    const call = (who: Person) => ({ private_to: who.id, at: new Date(), session: 'Way in', nth: 1, tool: 'search', ms: 1, bytes: 1, outcome: 'answered', asked: '{}', held: '{}' });
    for (const { intruder, target } of attempts()) {
      const me = intruder.person;
      // Not for the other client's person, as themselves or through their assistant, nor for themselves through an assistant.
      for (const who of [me, { ...me, direct: true as const }, { ...me, agent: 'Claude' }] as Principal[]) {
        await assert.rejects(as(who, (s) => s.tx`insert into assistant_calls ${s.tx(call(target.person))}`), refused);
      }
      await assert.rejects(as({ ...me, agent: 'Claude' }, (s) => s.tx`insert into assistant_calls ${s.tx(call(me))}`), refused);
      // Nor changes or deletes one, the other's or their own: Homing's role can't.
      for (const who of [me, { ...me, direct: true as const }] as Principal[]) {
        for (const owner of [target.person, me]) {
          await assert.rejects(as(who, (s) => s.tx`update assistant_calls set tool = 'act' where private_to = ${owner.id}`), refused);
          await assert.rejects(as(who, (s) => s.tx`delete from assistant_calls where private_to = ${owner.id}`), refused);
        }
      }
    }
    assert.equal((await admin`select from assistant_calls where session = 'Way in'`).length, 0);
    assert.deepEqual((await admin`select session from assistant_calls where private_to in ${admin([acme.person.id, beta.person.id])} order by session`).map((row) => row.session).sort(), [acme.assistantCall, beta.assistantCall].sort());
  });

  test('Homing’s role is restricted, and every table it can read is protected', async () => {
    const [role] = await db`select rolsuper, rolbypassrls from pg_roles where rolname = current_user`;
    assert.deepEqual(role, { rolsuper: false, rolbypassrls: false });

    const unprotected = await db`
      select relname from pg_class
      where relkind = 'r'
        and relnamespace = 'public'::regnamespace
        and has_any_column_privilege(current_user, oid, 'select')
        and not relrowsecurity
    `;
    assert.deepEqual(unprotected.map((row) => row.relname), []);
  });
});

async function client(
  name: string,
  personName: string,
  notes: {
    shared: string;
    draft: string;
    private: string;
    email: string;
    personal: string;
    rule: string;
    privateRule: string;
    skill: string;
    proposed: string;
    early: string;
    late: string;
    joined: string;
  },
): Promise<Client> {
  const p = await person(personName);
  const client = await as({ ...p, direct: true }, async (s) => {
    const space = await createSpace(s, { name });
    const page = await createPage(s, { spaceId: space, title: `${name} plans`, shared: true });
    const source = await addSource(s, { spaceId: space, reference: 'An email', excerpt: notes.email });
    const shared = await writeItem(s, { pageId: page, body: notes.shared, shared: true });
    const draft = await writeItem(s, { pageId: page, body: notes.draft, sources: [source.id] });
    const changed = await updateItem(s, draft.id, { body: notes.private });
    const personalPage = await createPage(s, { spaceId: p.personalSpaceId, title: 'Notes' });
    const personal = await writeItem(s, { pageId: personalPage, body: notes.personal });
    const rules = [
      await addRule(s, { spaceId: space, kind: 'requirement', body: notes.rule, shared: true }),
      await addRule(s, { spaceId: space, kind: 'preference', body: notes.privateRule }),
    ];
    const skillMd = `---\nname: ${notes.skill}\ndescription: How ${name} wants it done\n---\n\nSteps for ${notes.skill.replaceAll('-', ' ')}\n`;
    const skill = await saveSkill(s, { spaceId: space, files: [{ path: 'SKILL.md', body: skillMd }], shared: true });
    const tasks = [
      await addTask(s, { spaceId: space, title: `${name}: book the venue`, shared: true, assignee: p.id }),
      await addTask(s, { spaceId: space, title: `${name}: call the lawyer` }),
    ];
    return {
      name,
      person: p,
      space,
      pages: [page, personalPage],
      items: [shared, changed!, personal],
      rules,
      skill: { pageId: skill.pageId, name: skill.name },
      source,
      tasks: tasks.map((task) => task.id),
    };
  });
  // Their notes, moved into the client's space and back by their assistant, which is recorded for them alone.
  await as({ person: p.id, agent: 'Claude' }, async (s) => {
    for (const to of [client.space, p.personalSpaceId]) await movePage(s, client.pages[1], to);
  });
  const proposal = await as({ person: p.id, agent: 'Claude' }, (s) =>
    proposeRule(s, { action: 'add rule', spaceId: client.space, kind: 'preference', text: notes.proposed, shared: true }),
  );
  // Old detail on the client's page, which their assistant replaced with one item.
  const { folded, joined } = await as({ person: p.id, agent: 'Claude' }, async (s) => {
    const folded = [await writeItem(s, { pageId: client.pages[0], body: notes.early }), await writeItem(s, { pageId: client.pages[0], body: notes.late })];
    return { folded, joined: await foldItems(s, folded.map((item) => item.id), { body: notes.joined }) };
  });
  const connection = await mailbox(p, client.space, `${personName.toLowerCase()}@${name.toLowerCase()}.test`);
  // A call to Homing's model about the client, recorded and settled as Homing does around one.
  const modelCall = await as(p, async (s) => {
    const [{ call }] = await s.tx<{ call: string }[]>`select * from reserve_model_call('sort', 'test/cheaper', ${s.tx.array([client.space])}::uuid[], 0.001)`;
    await s.tx`select settle_model_call(${call}::uuid, 'done', 0.0002, 'provider', 900, 40)`;
    return call;
  });
  // The record of a call their assistant made in the client's space, kept as Homing keeps it, as the person.
  const assistantCall = crypto.randomUUID();
  await as(p, (s) => s.tx`
    insert into assistant_calls (private_to, at, session, nth, client, tool, space_id, ms, bytes, outcome, asked, held)
    values (${p.id}, now(), ${assistantCall}, 1, 'Claude', 'context', ${client.space}, 40, 900, 'answered', ${s.tx.json({ request: { chars: 20, words: 4 } })}, ${s.tx.json({ knowledge: 2 })})
  `);
  return { ...client, items: [...client.items, joined], folded, proposal, connection, modelCall, assistantCall };
}

/** Someone's work mailbox, connected in a space only for them, as signing in to Microsoft leaves it. */
async function mailbox(who: { id: string }, space: string, address: string) {
  return as({ person: who.id, direct: true }, async (s) => {
    const account = crypto.randomUUID();
    const [{ connectionId }] = await s.tx<{ connectionId: string }[]>`
      select connect_account('microsoft', ${crypto.randomUUID()}, ${account}, ${address}, null, ${s.tx.array(['User.Read', 'Mail.Read', 'Mail.ReadWrite', 'Mail.Send', 'Calendars.ReadWrite'])}::text[]) as connection_id
    `;
    const [{ placeId }] = await s.tx<{ placeId: string }[]>`select add_place(${space}::uuid, ${connectionId}::uuid, 'mailbox', ${account}) as place_id`;
    // They let Homing act for them, which brought their calendar.
    const [{ calendarId }] = await s.tx<{ calendarId: string }[]>`select add_place(${space}::uuid, ${connectionId}::uuid, 'calendar', ${account}) as calendar_id`;
    await s.tx`select keep_credentials(${connectionId}::uuid, ${Buffer.from(`sealed refresh token of ${address}`)}, null, null)`;
    // One search of it, as Homing records each use, and one email kept from it as read by Homing.
    await s.tx`
      insert into connection_uses (connection_id, place_id, space_id, private_to, operation, agent)
      values (${connectionId}, ${placeId}, ${space}, ${who.id}, 'search', 'Claude')
    `;
    // A draft Homing wrote there, recorded with the draft once Microsoft made it, which waits for them to send it.
    const use = crypto.randomUUID();
    await s.tx`
      insert into connection_uses (id, connection_id, place_id, space_id, private_to, operation, agent)
      values (${use}, ${connectionId}, ${placeId}, ${space}, ${who.id}, 'mail.reply', 'Claude')
    `;
    await s.tx`update connection_uses set item = ${`AAkDraft${address}`}, link = ${`https://outlook.office365.com/owa/?ItemID=${address}`} where id = ${use}`;
    const [{ send }] = await s.tx<{ send: string }[]>`
      insert into proposals (space_id, private_to, action, place_id, change)
      values (${space}, ${who.id}, 'send', ${placeId}, ${s.tx.json({ mail: { kind: 'reply', draft: `AAkDraft${address}`, shown: 'CQ', from: address, to: [{ name: 'Gunnar', address: `gunnar@${address.split('@')[1]}` }], cc: [], bcc: [], subject: `RE: ${address} prices`, text: `Our price for ${address} is 900.`, quoting: null, attachments: [], link: null } })})
      returning id as send
    `;
    const [{ name }] = await s.tx<{ name: string }[]>`select name from people where id = ${who.id}::uuid`;
    await s.tx`
      insert into sources (space_id, private_to, reference, excerpt, read_through, audience, conversation)
      values (${space}, ${who.id}, ${`microsoft:${placeId}:AAkALg`}, ${`From: Gunnar <gunnar@${address.split('@')[1]}>`}, ${connectionId}, ${s.tx.json({ people: [{ name, address }], more: 0 })}, ${`AAQk${address}`})
    `;
    // Reading it in order began a month ago, and one sender is never read there.
    const began = new Date(Math.floor((Date.now() - 30 * 24 * 60 * 60_000) / 1000) * 1000);
    await s.tx`select * from move_reading(${placeId}::uuid, true, ${began}, ${began}, ${crypto.randomUUID()}::uuid, ${new Date(began.getTime() + 60_000)}, null)`;
    await s.tx`select change_never_read(${placeId}::uuid, true, ${s.tx.json({ sender: `news@${address.split('@')[1]}` })}, '[{"standard": "junkemail"}]')`;
    // And a signature, which Homing adds below what it writes there.
    const logo = { id: logoOf(address), type: 'image/png', bytes: Buffer.from(`\x89PNG\r\n\x1a\n${address}`, 'latin1').toString('base64') };
    await s.tx`select set_signature(${placeId}::uuid, ${`Signed for ${address}`}, ${`<p>Signed for ${address}</p><img src="cid:${logo.id}">`}, ${s.tx.json([logo])})`;
    return { id: connectionId, place: placeId, calendar: calendarId, address, account, send, use };
  });
}

/** A new conversation in someone's assistant that takes skills from Homing, connected after they allowed it. */
async function withSkills(homing: Homing, who: Member, document = assistants.claude) {
  const assistant = new Assistant(homing.url, document);
  await assistant.connect(who.browser);
  return assistant.open(takesSkills);
}

describe('through the app’s endpoints', () => {
  let homing: Homing;
  let ana: SignedIn;
  let ben: SignedIn;

  // Signed in to the app this time, so each has an account of their own.
  const signedIn = async (name: string, rule: string) => {
    const who = await member(homing.url, name);
    const space = await as(who, (s) => createSpace(s, { name: `${name}’s client` }));
    const proposal = await as({ person: who.id, agent: 'Claude' }, (s) =>
      proposeRule(s, { action: 'add rule', spaceId: space, kind: 'preference', text: rule, shared: true }),
    );
    const { rule: ruleId, skill } = await as({ person: who.id, direct: true }, async (s) => ({
      rule: (await addRule(s, { spaceId: space, kind: 'requirement', body: `${name} never shares prices`, shared: true })).id,
      skill: (await saveSkill(s, { spaceId: space, files: [{ path: 'SKILL.md', body: `---\nname: ${name.toLowerCase()}-report\ndescription: ${name}’s weekly report\n---\n` }], shared: true })).pageId,
    }));
    // A shared page with a private item on it, and a page only they see.
    const pages = await as(who, async (s) => {
      const shared = await createPage(s, { spaceId: space, title: `${name}’s launch`, shared: true });
      const sharedSource = (await addSource(s, { spaceId: space, reference: `${name}’s plan`, excerpt: `${name} plans the launch for March`, shared: true })).id;
      const privateSource = (await addSource(s, { spaceId: space, reference: `${name}’s diary`, excerpt: `${name} fears the launch will slip` })).id;
      const sharedItem = (await writeItem(s, { pageId: shared, body: `${name} launches in March`, sources: [sharedSource], shared: true })).id;
      const privateItem = (await writeItem(s, { pageId: shared, body: `${name} worries the launch slips`, sources: [privateSource, sharedSource] })).id;
      const own = await createPage(s, { spaceId: space, title: `${name}’s salary talks` });
      await writeItem(s, { pageId: own, body: `${name} asks for a raise in December` });
      // A collection gathering the shared page for everyone, and the salary talks only for its owner.
      const collection = await createPage(s, { spaceId: space, title: `${name}’s 2027`, shared: true });
      await gather(s, { collectionId: collection, pageId: shared, shared: true });
      await gather(s, { collectionId: collection, pageId: own });
      // The space's overview, shared, and the owner's own version of it.
      await writeOverview(s, { spaceId: space, text: `${name}’s client is planning 2027`, shared: true });
      await writeOverview(s, { spaceId: space, text: `${name} keeps a secret overview` });
      return { shared, own, sharedItem, privateItem, sharedSource, privateSource, collection };
    });
    // Their work mailbox, connected in their client's space only for them, and a call to Homing's model about it.
    const connection = await mailbox(who, space, `${name.toLowerCase()}.mailbox@${name.toLowerCase()}-client.test`);
    await as(who, async (s) => {
      const [{ call }] = await s.tx<{ call: string }[]>`select * from reserve_model_call('sort', 'test/cheaper', ${s.tx.array([space])}::uuid[], 0.001)`;
      await s.tx`select settle_model_call(${call}::uuid, 'done', 0.0002, 'provider', 900, 40)`;
    });
    return { name, who, browser: who.browser, space, personalSpaceId: who.personalSpaceId, proposal, rule: ruleId, skill, pages, connection };
  };
  type SignedIn = Awaited<ReturnType<typeof signedIn>>;

  before(async () => {
    homing = await startServer(db, { port: 0, host: '127.0.0.1', authDatabase: inTestDatabase(authDatabaseUrl) });
    ana = await signedIn('Ana', 'Write Acme reports in Norwegian');
    ben = await signedIn('Ben', 'Send Beta invoices in euros');
  });

  after(() => homing.close());

  test('nobody sees or changes another client’s spaces, proposals or guidance', async () => {
    for (const [intruder, target] of [[ben, ana], [ana, ben]]) {
      const { browser } = intruder;
      const seen: unknown[] = [];
      const get = async (path: string) => {
        const response = await browser.json(path);
        seen.push(response.body);
        return response;
      };

      const spaces = (await get('/api/spaces')).body.spaces as { id: string }[];
      assert.deepEqual(spaces.map((space) => space.id).sort(), [intruder.space, intruder.personalSpaceId].sort());
      for (const space of [target.space, target.personalSpaceId]) assert.equal((await get(`/api/spaces/${space}`)).status, 404);
      const waiting = (await get('/api/waiting')).body.waiting as { id: string }[];
      assert.deepEqual(waiting.map((item) => item.id), [intruder.proposal.id, intruder.connection.send]);
      for (const proposal of [target.proposal.id, target.connection.send]) {
        assert.equal((await get(`/api/proposals/${proposal}`)).status, 404);
        const decided = await browser.json(`/api/proposals/${proposal}/decide`, { approve: true, shown: 'CQ' });
        assert.equal(decided.status, 404);
        seen.push(decided.body);
      }
      for (const space of [target.space, target.personalSpaceId]) {
        assert.equal((await get(`/api/spaces/${space}/rules`)).status, 404);
        assert.equal((await get(`/api/spaces/${space}/skills`)).status, 404);
        assert.equal((await get(`/api/spaces/${space}/pages`)).status, 404);
        assert.equal((await get(`/api/spaces/${space}/pages?q=launch`)).status, 404);
        assert.equal((await get(`/api/spaces/${space}/sources?q=launch`)).status, 404);
        assert.equal((await get(`/api/spaces/${space}/export`)).status, 404);
        assert.equal((await get(`/api/spaces/${space}/connections`)).status, 404);
      }
      // Their connected accounts are their own, and only theirs.
      assert.deepEqual(((await get('/api/connections')).body.connections as { id: string }[]).map((connection) => connection.id), [intruder.connection.id]);
      for (const page of [target.pages.shared, target.pages.own]) assert.equal((await get(`/api/pages/${page}`)).status, 404);
      for (const source of [target.pages.sharedSource, target.pages.privateSource]) assert.equal((await get(`/api/sources/${source}`)).status, 404);
      // Nor the other client's overview.
      assert.equal((await get(`/api/spaces/${target.space}/overview`)).status, 404);
      assert.equal((await get(`/api/spaces/${target.space}/tasks`)).status, 404);
      const overwritten = await browser.json(`/api/spaces/${target.space}/overview`, { text: 'Hello', shared: true });
      assert.equal(overwritten.status, 404);
      seen.push(overwritten.body);
      // What changed shows only the intruder's own.
      const recent = (await get('/api/changes')).body.changes as { space: { id: string | null } }[];
      assert.ok(recent.every((change) => change.space.id === intruder.space || change.space.id === intruder.personalSpaceId));
      // Searching for anything of the other client's finds nothing.
      for (const query of ['launch', 'salary', 'raise', 'diary', 'plan', target.name, `${target.name.toLowerCase()}-report`, 'prices']) {
        const found = (await get(`/api/search?q=${encodeURIComponent(query)}`)).body;
        const spaces = [found.pages, found.sources, found.rules, found.skills, found.tasks].flat().map((hit: { space: { id: string | null } }) => hit.space.id);
        assert.ok(spaces.every((id) => id === intruder.space || id === intruder.personalSpaceId), query);
        assert.ok(found.spaces.every((space: { id: string }) => space.id === intruder.space || space.id === intruder.personalSpaceId), query);
      }
      // Nor what the other client's collection gathers, even asked about from their own space.
      assert.equal((await get(`/api/spaces/${target.space}/pages?in=${target.pages.collection}`)).status, 404);
      assert.deepEqual((await get(`/api/spaces/${intruder.space}/pages?in=${target.pages.collection}`)).body.pages, []);
      const gatherings = await as(intruder.who, (s) => s.tx`select collection_id from gathered`);
      assert.ok(gatherings.every((row) => row.collectionId === intruder.pages.collection));
      await assert.rejects(
        as(intruder.who, (s) => s.tx`insert into gathered (collection_id, page_id, space_id) values (${target.pages.collection}, ${target.pages.own}, ${target.space})`),
        refused,
      );
      assert.equal((await get(`/api/skills/${target.skill}`)).status, 404);
      // Neither looks after Homing, so neither sees who else uses it.
      assert.equal((await get('/api/admin')).status, 403);
      // Nor can they change the other client's guidance or knowledge through the app.
      for (const [path, body] of [
        [`/api/spaces/${target.space}/rules`, { kind: 'requirement', text: 'Hello', shared: true }],
        [`/api/spaces/${target.space}/rules`, { kind: 'requirement', text: 'Hello' }],
        [`/api/rules/${target.rule}`, { text: 'Changed' }],
        [`/api/rules/${target.rule}/remove`, {}],
        [`/api/spaces/${target.space}/pages`, { title: 'Hello', shared: true }],
        [`/api/spaces/${target.personalSpaceId}/pages`, { title: 'Hello' }],
        [`/api/pages/${target.pages.shared}/items`, { text: 'Hello', shared: true }],
        [`/api/pages/${target.pages.own}/items`, { text: 'Hello' }],
        [`/api/items/${target.pages.sharedItem}`, { text: 'Changed', shared: true }],
        [`/api/items/${target.pages.sharedItem}`, { text: 'Changed', shared: false }],
        [`/api/items/${target.pages.privateItem}`, { text: 'Changed' }],
        [`/api/pages/${target.pages.collection}/gather`, { pageId: target.pages.own }],
        [`/api/pages/${target.pages.collection}/gather/remove`, { pageId: target.pages.shared, shared: true }],
        [`/api/pages/${intruder.pages.collection}/gather`, { pageId: target.pages.shared }],
        [`/api/spaces`, { name: 'Hello', who: 'with others', in: target.space }],
        [`/api/spaces`, { name: 'Hello', who: 'just me', in: target.personalSpaceId }],
        [`/api/spaces/${target.space}`, { name: 'Hello' }],
        [`/api/spaces/${target.space}/members`, { email: 'nobody@example.test' }],
        [`/api/spaces/${target.space}/tasks`, { title: 'Hello', shared: true }],
        [`/api/spaces/${target.space}/tasks`, { title: 'Hello' }],
        [`/api/spaces/${target.space}/members/${target.who.id}`, { change: 'remove' }],
        [`/api/spaces/${target.personalSpaceId}`, { name: 'Hello' }],
        [`/api/spaces/${target.space}/archive`, { archived: true }],
        [`/api/pages/${target.pages.shared}/archive`, { archived: true }],
        [`/api/pages/${target.pages.own}/archive`, { archived: true }],
        [`/api/spaces/${target.personalSpaceId}/archive`, { archived: true }],
        [`/api/places/${target.connection.place}/remove`, {}],
        [`/api/places/${target.connection.place}/never-read`, { change: 'remove', sender: `news@${target.connection.address.split('@')[1]}` }],
        [`/api/connections/${target.connection.id}/revoke`, {}],
        [`/api/connections/start`, { entry: 'microsoft-365', space: target.space }],
        [`/api/connections/start`, { again: target.connection.id }],
        [`/api/spaces/${target.space}/model-processing`, { on: false }],
        [`/api/spaces/${target.personalSpaceId}/model-processing`, { on: false }],
        [`/api/admin/model-limit`, { limit: 1000 }],
      ] as const) {
        const changed = await browser.json(path, body);
        assert.ok([403, 404].includes(changed.status), path);
        seen.push(changed.body);
      }
      // The other client's spaces keep their names, stay open, and nothing was created in them.
      assert.equal((await admin`select name from spaces where name = 'Hello' or parent_id = ${target.space}`).length, 0);
      assert.equal((await admin`select id from spaces where archived_at is not null and id in (${target.space}, ${target.personalSpaceId})`).length, 0);
      assert.equal((await admin`select id from pages where archived_at is not null and id in (${target.pages.shared}, ${target.pages.own})`).length, 0);
      assert.equal((await admin`select id from spaces where model_off_at is not null and id in (${target.space}, ${target.personalSpaceId})`).length, 0);
      // What Homing's model did is each person's own.
      const used = (await get('/api/model')).body.uses as { spaces: { id: string }[] }[];
      assert.ok(used.every((use) => use.spaces.every((space) => space.id === intruder.space)));

      // Nothing they got back names the other client, what it asked for, its guidance or its mailbox.
      assert.doesNotMatch(JSON.stringify(seen), new RegExp(`${target.name}|${target.proposal.change.text}|${target.name.toLowerCase()}-report|${target.connection.address}|${target.connection.id}`));
    }
    const proposals = await admin`select state from proposals where id in ${admin([ana.proposal.id, ben.proposal.id])}`;
    assert.deepEqual(proposals.map((row) => row.state), ['open', 'open']);
    const connections = await admin`
      select c.revoked_at, p.removed_at from connections c join places p on p.connection_id = c.id
      where c.id in ${admin([ana.connection.id, ben.connection.id])}
    `;
    // Each one's mailbox and calendar, still in use.
    assert.deepEqual(connections.map((row) => [row.revokedAt, row.removedAt]), [[null, null], [null, null], [null, null], [null, null]]);
    const kept = await admin`
      select body from content
      where id in ${admin([ana.rule, ben.rule])} and not exists (select from content r where r.supersedes = content.id)
      order by body
    `;
    assert.deepEqual(kept.map((row) => row.body), ['Ana never shares prices', 'Ben never shares prices']);
    const spaces = [ana.space, ana.personalSpaceId, ben.space, ben.personalSpaceId];
    const written = await admin`select count(*)::int as count from content where body in ('Hello', 'Changed') and space_id in ${admin(spaces)}`;
    assert.equal(written[0].count, 0);
    const gathered = await admin`select collection_id, page_id, private_to is null as shared from gathered where space_id in ${admin(spaces)} order by created_at`;
    assert.deepEqual(gathered.map((row) => [row.collectionId, row.pageId, row.shared]), [
      [ana.pages.collection, ana.pages.shared, true],
      [ana.pages.collection, ana.pages.own, false],
      [ben.pages.collection, ben.pages.shared, true],
      [ben.pages.collection, ben.pages.own, false],
    ]);
  });

  test('nobody deletes another client’s space, nor learns from what deleting it would take whether it’s there', async () => {
    const nowhere = crypto.randomUUID();
    for (const [intruder, target] of [[ben, ana], [ana, ben]]) {
      for (const [path, body] of [['deletion', undefined], ['delete', {}]] as const) {
        const theirs = await intruder.browser.json(`/api/spaces/${target.space}/${path}`, body);
        assert.equal(theirs.status, 404, `${intruder.name}: ${path}`);
        assert.deepEqual(theirs.body, (await intruder.browser.json(`/api/spaces/${nowhere}/${path}`, body)).body, `${intruder.name}: ${path}`);
      }
      assert.equal((await target.browser.json(`/api/spaces/${target.space}`)).status, 200);
    }
  });

  test('nobody finds, renames, uses, removes or disconnects another client’s connection, nor uses their own where they can’t open, and Homing’s list and what waits hold only their own', async () => {
    // Each one's mailbox needs them, so what waits has one to show.
    const both = [ana.connection.id, ben.connection.id];
    await admin`update connections set status = 'needs attention' where id in ${admin(both)}`;
    try {
      for (const [intruder, target] of [[ben, ana], [ana, ben]]) {
        const seen: unknown[] = [];
        // Asked of the other's, the answer is the same as for something that doesn't exist.
        const same = async ([path, body]: [string, Record<string, unknown>?], [nowhere, nothing]: [string, Record<string, unknown>?]) => {
          const tried = await intruder.browser.json(path, body);
          const missing = await intruder.browser.json(nowhere, nothing);
          assert.deepEqual([tried.status, tried.body], [missing.status, missing.body], path);
          assert.equal(tried.status, 404, path);
          seen.push(tried.body);
        };
        const theirs = target.connection.id;
        const nobodys = crypto.randomUUID();
        await same([`/api/connections/${theirs}`], [`/api/connections/${nobodys}`]);
        await same([`/api/connections/${theirs}/name`, { name: 'Mine' }], [`/api/connections/${nobodys}/name`, { name: 'Mine' }]);
        for (const space of [intruder.space, target.space]) {
          await same([`/api/connections/${theirs}/spaces`, { spaces: [space] }], [`/api/connections/${nobodys}/spaces`, { spaces: [space] }]);
          await same([`/api/connections/${theirs}/spaces/${space}/remove`, {}], [`/api/connections/${nobodys}/spaces/${space}/remove`, {}]);
        }
        await same([`/api/connections/${theirs}/disconnect`, {}], [`/api/connections/${nobodys}/disconnect`, {}]);
        await same(['/api/connections/start', { again: theirs }], ['/api/connections/start', { again: nobodys }]);
        // Their own, in the other's space, as in one that doesn't exist; and the same for starting there, or Homing's list for it.
        await same([`/api/connections/${intruder.connection.id}/spaces`, { spaces: [target.space] }], [`/api/connections/${intruder.connection.id}/spaces`, { spaces: [nobodys] }]);
        await same([`/api/connections/${intruder.connection.id}/spaces/${target.space}/remove`, {}], [`/api/connections/${intruder.connection.id}/spaces/${nobodys}/remove`, {}]);
        await same(['/api/connections/start', { entry: 'linear', space: target.space }], ['/api/connections/start', { entry: 'linear', space: nobodys }]);
        await same([`/api/catalog?space=${target.space}`], [`/api/catalog?space=${nobodys}`]);
        // Homing's list, their connections and what waits name only their own.
        const listed = (await intruder.browser.json('/api/catalog')).body;
        const yours = [...listed.entries.flatMap((entry: { yours: { id: string }[] }) => entry.yours), ...listed.others].map((one: { id: string }) => one.id);
        assert.deepEqual(yours, [intruder.connection.id]);
        const waiting = (await intruder.browser.json('/api/waiting')).body;
        assert.deepEqual(waiting.connections.map((one: { id: string; needs: string }) => [one.id, one.needs]), [[intruder.connection.id, 'sign in']]);
        const own = (await intruder.browser.json(`/api/connections/${intruder.connection.id}`)).body;
        assert.deepEqual(own.spaces.map((space: { id: string }) => space.id), [intruder.space]);
        seen.push(listed, waiting, own, (await intruder.browser.json('/api/connections')).body);
        assert.doesNotMatch(JSON.stringify(seen), new RegExp(`${target.connection.address}|${target.connection.id}|${target.connection.place}|${target.connection.calendar}|${target.space}`));
      }
      // Nothing of either changed: still connected, by the same name, used where it was.
      const after = await admin`select c.id, c.name, c.revoked_at, p.space_id, p.removed_at from connections c join places p on p.connection_id = c.id where c.id in ${admin(both)} order by c.connected_at, p.kind`;
      assert.deepEqual(after.map((row) => [row.id, row.name, row.revokedAt, row.spaceId, row.removedAt]), [
        [ana.connection.id, null, null, ana.space, null],
        [ana.connection.id, null, null, ana.space, null],
        [ben.connection.id, null, null, ben.space, null],
        [ben.connection.id, null, null, ben.space, null],
      ]);
    } finally {
      await admin`update connections set status = 'connected' where id in ${admin(both)}`;
    }
  });

  test('a colleague in the same space finds nothing private to someone else', async () => {
    // Cara works with Ana on her client, so she sees its shared side, and only that.
    const cara = await member(homing.url, 'Cara');
    await as(ana.who, (s) => addMember(s, ana.space, cara.id));
    // Ana uses the app in Auckland, which Homing keeps for her assistant alone.
    assert.equal((await ana.browser.json('/api/me/time-zone', { timeZone: 'Pacific/Auckland' })).status, 200);
    const seen: unknown[] = [];
    const get = async (path: string) => {
      const response = await cara.browser.json(path);
      assert.equal(response.status, path.includes(ana.pages.own) ? 404 : 200, path);
      seen.push(response.body);
      return response.body;
    };
    for (const query of ['', '?q=salary', '?q=raise', '?q=worries', '?q=launch', '?sort=name', '?sort=match&q=Ana']) {
      const found = await get(`/api/spaces/${ana.space}/pages${query}`);
      assert.ok(!found.pages.some((page: { id: string }) => page.id === ana.pages.own), query);
      // Two shared pages: the launch, and the collection gathering it.
      assert.ok(found.all <= 2 && found.total <= 2, query);
    }
    await get(`/api/pages/${ana.pages.own}`);
    // Ana's diary isn't among the sources, in the list, the count or a search, nor on its own.
    for (const query of ['', '?q=fears', '?q=diary', '?q=launch']) {
      const found = await get(`/api/spaces/${ana.space}/sources${query}`);
      assert.deepEqual(found.sources.map((source: { id: string }) => source.id).filter((id: string) => id !== ana.pages.sharedSource), [], query);
      assert.equal(found.all, 1, query);
    }
    assert.equal((await cara.browser.json(`/api/sources/${ana.pages.privateSource}`)).status, 404);
    // The plan they share shows only the item Cara sees resting on it.
    const plan = await get(`/api/sources/${ana.pages.sharedSource}`);
    assert.deepEqual(plan.pages.map((page: { items: { text: string }[] }) => page.items.map((item) => item.text)), [['Ana launches in March']]);
    const listed = await get(`/api/spaces/${ana.space}/sources`);
    assert.equal(listed.sources[0].pages, 1);
    // Ana's collection gathers only the shared page for Cara, in its list, its count and on the page.
    const gathered = await get(`/api/spaces/${ana.space}/pages?in=${ana.pages.collection}`);
    assert.deepEqual(gathered.pages.map((page: { id: string }) => page.id), [ana.pages.shared]);
    assert.equal(gathered.total, 1);
    const collections = await get(`/api/spaces/${ana.space}/pages?collections=1`);
    assert.deepEqual(collections.pages.map((page: { gathers: number }) => page.gathers), [1]);
    assert.equal((await get(`/api/pages/${ana.pages.collection}`)).gathers, 1);
    // What changed shows Cara Ana's shared launch, and nothing she keeps to herself.
    await get('/api/changes');
    // Ana's mailbox, connected in the space they share, isn't there for Cara: not listed, not counted, not hers to remove.
    assert.deepEqual((await get(`/api/spaces/${ana.space}/connections`)).connections, []);
    assert.deepEqual((await get('/api/connections')).connections, []);
    for (const path of [`/api/places/${ana.connection.place}/remove`, `/api/places/${ana.connection.calendar}/remove`, `/api/connections/${ana.connection.id}/revoke`, `/api/connections/${ana.connection.id}/disconnect`, `/api/connections/${ana.connection.id}/spaces/${ana.space}/remove`]) {
      const answer = await cara.browser.json(path, {});
      assert.equal(answer.status, 404, path);
      seen.push(answer.body);
    }
    // Nor its page, nor using it in the space they share, nor renaming it, nor finding it in Homing's list for that space or among what waits.
    for (const [path, body] of [[`/api/connections/${ana.connection.id}`], [`/api/connections/${ana.connection.id}/spaces`, { spaces: [ana.space] }], [`/api/connections/${ana.connection.id}/name`, { name: 'Mine' }]] as const) {
      const answer = await cara.browser.json(path, body);
      assert.equal(answer.status, 404, path);
      seen.push(answer.body);
    }
    const offered = await get(`/api/catalog?space=${ana.space}`);
    assert.deepEqual([...offered.entries.flatMap((entry: { yours: unknown[] }) => entry.yours), ...offered.others], []);
    assert.deepEqual((await get('/api/waiting')).connections, []);
    for (const query of [ana.connection.address, 'mailbox', 'calendar', 'Microsoft']) await get(`/api/search?q=${encodeURIComponent(query)}`);
    assert.doesNotMatch(JSON.stringify(seen), new RegExp(`${ana.connection.address}|${ana.connection.id}|${ana.connection.place}|${ana.connection.calendar}`));
    // The overview Cara sees is the shared one, and Ana's own stays hers.
    assert.deepEqual((await get(`/api/spaces/${ana.space}/overview`)).overview.map((item: { text: string }) => item.text), ['Ana’s client is planning 2027']);
    // Search finds Ana's shared launch for Cara, and nothing she keeps to herself.
    for (const query of ['launch', 'salary', 'raise', 'worries', 'fears', 'diary']) await get(`/api/search?q=${query}`);
    const shared = await get(`/api/pages/${ana.pages.shared}`);
    assert.deepEqual(shared.items.map((item: { text: string }) => item.text), ['Ana launches in March']);
    // Even when the page last changed comes only from what Cara can see.
    const [{ latest }] = await admin`select max(updated_at) as latest from content where page_id = ${ana.pages.shared} and private_to is null`;
    assert.equal(new Date(shared.updatedAt).getTime(), latest.getTime());
    await get('/api/me');
    await get(`/api/spaces/${ana.space}`);
    assert.doesNotMatch(JSON.stringify(seen), /salary|raise|worries|fears|diary|secret|Auckland/);
    // Her export of the space holds what she sees, and nothing Ana keeps to herself.
    const exported = await cara.browser.fetch(`/api/spaces/${ana.space}/export`);
    assert.equal(exported.status, 200);
    const files = Object.entries(unzipSync(new Uint8Array(await exported.arrayBuffer()))).map(([path, bytes]) => `${path}\n${strFromU8(bytes)}`).join('\n');
    assert.match(files, /Ana launches in March/);
    assert.doesNotMatch(files, /salary|raise|worries|fears|diary|secret/);
    for (const id of [ana.pages.own, ana.pages.privateItem, ana.pages.privateSource]) assert.ok(!files.includes(id), id);
    // Nor can she write on what's only Ana's.
    for (const [path, body] of [
      [`/api/pages/${ana.pages.own}/items`, { text: 'Hello' }],
      [`/api/items/${ana.pages.privateItem}`, { text: 'Changed' }],
    ] as const) {
      const answer = await cara.browser.json(path, body);
      assert.equal(answer.status, 404, path);
      assert.doesNotMatch(JSON.stringify(answer.body), /salary|raise|worries|fears|diary/);
    }
  });
});

describe('through a service’s page', () => {
  // Ana connects her client's Linear in Acme. Cara works with her in Acme, and Ben for Beta. Each of them has an assistant.
  let homing: Homing;
  let linear: ServiceStandIn;

  before(async () => {
    linear = await new ServiceStandIn('leak-page.service.test').start();
    homing = await startServer(db, { port: 0, host: '127.0.0.1', authDatabase: inTestDatabase(authDatabaseUrl), microsoft: null, guard: guardFor(() => [linear]), ...testAssistants });
  });

  after(async () => {
    await homing.close();
    await linear.close();
  });

  test('nobody looks at, searches, chooses, allows or lets in another person’s service’s tools, and with hers all let in, nothing reaches it for them', async () => {
    linear.tools = [
      { name: 'get_issue', description: 'Retrieve an issue', onlyReads: true },
      { name: 'save_comment', description: 'Comment on an issue', onlyReads: false },
    ];
    const [ana, cara, ben] = [await member(homing.url, 'Ana'), await member(homing.url, 'Cara'), await member(homing.url, 'Ben')];
    const acme = await as(ana, async (s) => {
      const space = await createSpace(s, { name: 'Acme' });
      await addMember(s, space, cara.id);
      return space;
    });
    await as(ben, (s) => createSpace(s, { name: 'Beta' }));
    const started = await startConnecting(ana, '', acme, { address: linear.address, name: 'Acme’s Linear' });
    const callback = new URL(await linear.signIn(started.body.url as string));
    await ana.browser.fetch(callback.pathname + callback.search);
    const [{ place }] = await admin<{ place: string }[]>`select p.id as place from places p join connections c on c.id = p.connection_id where c.person_id = ${ana.id}`;
    const shown = (await ana.browser.json(`/api/places/${place}/tools`)).body;
    const [getIssue] = shown.tools as { name: string; fingerprint: string }[];
    const nowhere = crypto.randomUUID();
    const assistantOf = async (who: Member) => {
      const assistant = new Assistant(homing.url);
      await assistant.connect(who.browser);
      return assistant.open();
    };
    const [anas, caras, bens] = [await assistantOf(ana), await assistantOf(cara), await assistantOf(ben)];

    // Every way the page asks, for her service, answers them as for a place that doesn't exist.
    const tried = async (who: Member) => {
      const seen: unknown[] = [];
      for (const [path, body] of [
        ['tools'], ['tools?fresh'], ['tools?q=issue'],
        ['tools', { tool: 'get_issue', fingerprint: getIssue.fingerprint, runs: 'reads' }],
        ['tools', { tool: 'get_issue', fingerprint: getIssue.fingerprint, runs: null }],
        ['tools', { tools: [{ tool: 'get_issue', fingerprint: getIssue.fingerprint }], runs: 'reads' }],
        ['tools/choice', { choice: 'everything', listed: shown.listed }],
        ['tools/choice', { choice: 'nothing' }],
        ['tools/later', { later: true }],
        ['tools/later', { later: false }],
      ] as const) {
        const theirs = await who.browser.json(`/api/places/${place}/${path}`, body);
        const none = await who.browser.json(`/api/places/${nowhere}/${path}`, body);
        assert.deepEqual([theirs.status, theirs.body], [none.status, none.body], path);
        assert.equal(theirs.status, 404, path);
        seen.push(theirs.body);
      }
      return seen;
    };
    // And every way an assistant asks, for her service and its tools.
    const asked = async (claude: Awaited<ReturnType<typeof assistantOf>>) => {
      const seen: unknown[] = [];
      for (const at of [place, nowhere]) {
        seen.push(
          await claude.call('read', { ref: `place:${at}` }),
          await claude.call('read', { ref: `service:${at}:get_issue`, input: { id: 'WEB-41' } }),
          await claude.call('read', { ref: `service:${at}:delete_issue`, input: { id: 'WEB-41' } }),
          await claude.call('act', { action: 'service.run', input: { tool: `service:${at}:save_comment`, input: { id: 'WEB-41' } } }),
          await claude.call('search', { place: `place:${at}`, query: 'issue' }),
        );
      }
      assert.deepEqual(seen.slice(0, 5), seen.slice(5));
      assert.ok(seen.every((one) => (one as { failed: boolean }).failed));
      return seen;
    };

    linear.reset();
    const before = await Promise.all([tried(cara), tried(ben), asked(caras), asked(bens)]);
    assert.deepEqual(linear.asked, []);

    // Ana chooses Everything and lets in what Linear adds or changes later, and Linear adds a tool: it runs for her assistant.
    assert.equal((await ana.browser.json(`/api/places/${place}/tools/choice`, { choice: 'everything', listed: shown.listed })).status, 200);
    assert.equal((await ana.browser.json(`/api/places/${place}/tools/later`, { later: true })).status, 200);
    linear.tools = [...linear.tools, { name: 'delete_issue', description: 'Delete an issue', onlyReads: false }];
    assert.ok((await anas.call('read', { ref: `service:${place}:delete_issue`, input: { id: 'WEB-41' } })).text.startsWith('# Answer from'));

    // For Cara and Ben, nothing changed, and nothing reaches Linear.
    linear.reset();
    const after = await Promise.all([tried(cara), tried(ben), asked(caras), asked(bens)]);
    assert.deepEqual(after, before);
    assert.deepEqual(linear.asked, []);
    assert.doesNotMatch(JSON.stringify([before, after]), new RegExp(`${place}|Acme’s Linear|get_issue|delete_issue|leak-page`));
    const [row] = await admin`select c.unasked, c.later from connections c join places p on p.connection_id = c.id where p.id = ${place}`;
    assert.deepEqual(row, { unasked: 'everything', later: true });
    await Promise.all([anas.close(), caras.close(), bens.close()]);
  });
});

describe('through an include', () => {
  let homing: Homing;
  let ana: Member, ben: Member, cara: Member;
  let acme: string, lounge: string, rule: string, invoice: string, office: string;
  // What Ben must never learn: Acme's rules and skill, and that the lounge includes them.
  const secret = /Acme|acme-invoice|prices|Norwegian/;

  before(async () => {
    homing = await startServer(db, { port: 0, host: '127.0.0.1', authDatabase: inTestDatabase(authDatabaseUrl), ...testAssistants });
    [ana, ben, cara] = [await member(homing.url, 'Ana'), await member(homing.url, 'Ben'), await member(homing.url, 'Cara')];
    // Ana's client Acme, which Ben can't open, and a lounge they share, whose guidance includes
    // Acme's rules, first for Ana and then for everyone, and Acme's skill.
    ({ acme, lounge, rule, invoice } = await as({ person: ana.id, direct: true }, async (s) => {
      const acme = await createSpace(s, { name: 'Acme' });
      const rule = await addRule(s, { spaceId: acme, kind: 'requirement', body: 'Never send Acme prices by email', shared: true });
      await addRule(s, { spaceId: acme, kind: 'preference', body: 'Ana writes Acme reports in Norwegian' });
      const skill = await saveSkill(s, { spaceId: acme, files: [{ path: 'SKILL.md', body: '---\nname: acme-invoice\ndescription: How Acme wants invoices\n---\n' }], shared: true });
      const lounge = await createSpace(s, { name: 'Lounge' });
      await addMember(s, lounge, ben.id);
      await addRule(s, { spaceId: lounge, kind: 'preference', body: 'Keep lounge notes short', shared: true });
      await addInclude(s, { spaceId: lounge, included: { space: acme } });
      await addInclude(s, { spaceId: lounge, included: { space: acme }, shared: true });
      await addInclude(s, { spaceId: lounge, included: { skill: skill.pageId }, shared: true });
      return { acme, lounge, rule: rule.id, invoice: skill.pageId };
    }));
    // An office Ana shares with Cara, whose guidance includes, only for Ana, a studio they can both open.
    office = await as({ person: ana.id, direct: true }, async (s) => {
      const studio = await createSpace(s, { name: 'Studio' });
      await addMember(s, studio, cara.id);
      const office = await createSpace(s, { name: 'Office' });
      await addMember(s, office, cara.id);
      await addInclude(s, { spaceId: office, included: { space: studio } });
      return office;
    });
  });

  after(() => homing.close());

  test('someone who can’t open the included space gets nothing through it, through Homing', async () => {
    for (const sql of [db, admin]) {
      await as(ben, async (s) => {
        assert.deepEqual(bodies(await rulesFor(s, lounge)), ['Keep lounge notes short']);
        assert.deepEqual(await skillsFor(s, lounge), []);
        assert.deepEqual(await includesIn(s, lounge), []);
        for (const text of ['prices', 'Norwegian', 'invoice', 'acme']) {
          assert.equal((await search(s, text)).length, 0, text);
          assert.equal((await search(s, text, { spaceId: lounge })).length, 0, text);
        }
        assert.equal(await readItem(s, rule), undefined);
      }, sql);
      // Ana, who can open Acme, gets it there.
      assert.deepEqual(bodies(await as(ana, (s) => rulesFor(s, lounge), sql)), ['Never send Acme prices by email', 'Ana writes Acme reports in Norwegian', 'Keep lounge notes short']);
    }
  });

  test('nor through his assistant or the app', async () => {
    const claude = new Assistant(homing.url, assistants.claude);
    await claude.connect(ben.browser);
    const chat = await claude.open();
    const [{ guidance }] = await admin`select id as guidance from pages where space_id = ${lounge} and type = 'guidance'`;
    const answers = [
      await chat.call('context', { request: 'Send the invoice', space: `space:${lounge}` }),
      await chat.call('search', { query: 'prices invoice Norwegian' }),
      await chat.call('search', { query: 'prices invoice Norwegian', space: `space:${lounge}` }),
      await chat.call('read', { ref: `page:${guidance}` }),
      await chat.call('read', { ref: `item:${rule}` }),
      await chat.call('act', { action: 'guidance.propose', input: { space: `space:${lounge}`, change: 'include', include: `space:${acme}` } }),
      await chat.call('act', { action: 'guidance.propose', input: { space: `space:${lounge}`, change: 'stop including', include: `space:${acme}` } }),
    ];
    assert.match(answers[0].text, /Keep lounge notes short/);
    assert.deepEqual(answers.slice(4).map((answer) => answer.failed), [true, true, true]);
    for (const answer of answers) assert.doesNotMatch(answer.text, secret);

    const seen = [];
    for (const path of [`/api/spaces/${lounge}/rules`, `/api/spaces/${lounge}/skills`, `/api/spaces/${lounge}/includable`, '/api/waiting', '/api/search?q=prices', '/api/search?q=invoice']) {
      const { status, body } = await ben.browser.json(path);
      assert.equal(status, 200, path);
      seen.push(body);
    }
    assert.deepEqual(seen[0].includes, []);
    assert.doesNotMatch(JSON.stringify(seen), secret);
    const [include] = await admin`select id from includes where space_id = ${lounge} and private_to is null and space_included = ${acme}`;
    assert.equal((await ben.browser.json(`/api/includes/${include.id}/remove`, { space: lounge })).status, 404);
    assert.equal((await ben.browser.json(`/api/spaces/${lounge}/includes`, { space: acme })).status, 404);
  });

  test('nor as a skill of his assistant’s own', async () => {
    // Ben's Claude is connected already, so it's his other assistant.
    const [anas, bens] = [await withSkills(homing, ana), await withSkills(homing, ben, assistants.chatgpt)];
    // Ana gets Acme's skill once, though it applies in Acme and in the lounge, and each gets Homing's that everyone gets.
    const homings = (await bens.skills.list()).skills.map((skill) => skill.uri);
    assert.deepEqual(homings.map((address) => address.split('/')[3]), ['onboard-a-project', 'organize-a-space']);
    assert.deepEqual((await anas.skills.list()).skills.map((skill) => skill.uri), [`skill://${invoice}/acme-invoice/SKILL.md`, ...homings]);
    const seen: unknown[] = [await bens.skills.list()];
    const address = `skill://${invoice}/acme-invoice/SKILL.md`;
    const answers = await skillAnswers(bens, address);
    assert.deepEqual(answers, await unknownSkillAnswers(bens, address));
    seen.push(answers);
    assert.doesNotMatch(JSON.stringify(seen), secret);
    for (const chat of [anas, bens]) await chat.close();
  });

  test('nor through an export, nor anything of someone else’s own include', async () => {
    const holds = async (who: Member, space: string, sql: typeof db) => {
      const manifest = (await as(who, (s) => manifestOf(s, space, homing.url), sql))!;
      await mkdir(workFolder, { recursive: true });
      const exported = await as(who, (s) => exportSpace(s, space, homing.url, workFolder), sql);
      assert.ok(exported && typeof exported === 'object');
      const zip = await readFile(exported.path);
      await rm(exported.path);
      return { manifest, text: Object.values(unzipSync(zip)).map((file) => strFromU8(file)).join('\n') };
    };
    // Ana's own in the office she shares with Cara: an item, a source, a task, and what she wrote
    // before she shared something, which stays hers.
    await as({ person: ana.id, direct: true }, async (s) => {
      const page = await createPage(s, { spaceId: office, title: 'Office plan', shared: true });
      await writeItem(s, { pageId: page, body: 'Ana’s own office note' });
      await addSource(s, { spaceId: office, excerpt: 'Ana’s own office source', reference: 'Ana’s own reference' });
      await addTask(s, { spaceId: office, title: 'Ana’s own office task' });
      const draft = await writeItem(s, { pageId: page, body: 'Ana’s own first draft' });
      await updateItem(s, draft.id, { body: 'The office opens in May.' });
      await publishItem(s, draft.id, draft.spaceId, 'The office opens in May.');
    });
    for (const sql of [db, admin]) {
      // Ben's export of the lounge holds nothing of Acme, nor that the lounge includes it.
      const lounged = await holds(ben, lounge, sql);
      assert.deepEqual(lounged.manifest.includes, []);
      assert.doesNotMatch(lounged.text, secret);
      // Cara can open the studio, but Ana's own include of it in the office isn't hers to export, nor a sign of it.
      const officed = await holds(cara, office, sql);
      assert.deepEqual(officed.manifest.includes, []);
      assert.doesNotMatch(officed.text, /Studio/);
      // Nor is anything else of Ana's own there, with the database's own checks or without them.
      assert.match(officed.text, /The office opens in May/);
      assert.doesNotMatch(officed.text, /Ana’s own/);
      // Ana's own export has it, as hers.
      assert.deepEqual((await holds(ana, office, sql)).manifest.includes.map((include) => [include.visibility, include.elsewhere?.space]), [['private', 'Studio']]);
    }
  });

  test('nor straight against the database', async () => {
    await as(ben, async (s) => {
      assert.equal((await s.tx`select * from includes`).length, 0);
      assert.deepEqual((await s.tx`select body from content where kind <> 'removed'`).map((row) => row.body), ['Keep lounge notes short']);
      // Asking whether he could open Acme says only no.
      assert.deepEqual([...(await s.tx`select include_open(${acme}::uuid, null) as open`)], [{ open: false }]);
    });
    // He can't remove or delete what he can't see, even editing directly.
    assert.equal((await as({ person: ben.id, direct: true }, (s) => s.tx`update includes set removed_at = now() where space_id = ${lounge} returning id`)).length, 0);
    await assert.rejects(as(ben, (s) => s.tx`delete from includes where space_id = ${lounge}`), refused);
    assert.equal((await admin`select count(*)::int as count from includes where space_id = ${lounge} and removed_at is null`)[0].count, 2);
  });
});

describe('through the skills an assistant gets', () => {
  let homing: Homing;

  before(async () => {
    homing = await startServer(db, { port: 0, host: '127.0.0.1', authDatabase: inTestDatabase(authDatabaseUrl), ...testAssistants });
  });

  after(() => homing.close());

  test('each assistant gets only its person’s skills, and anyone else’s answers as a skill that isn’t there', async () => {
    const [ana, cara, ben] = [await member(homing.url, 'Ana'), await member(homing.url, 'Cara'), await member(homing.url, 'Ben')];
    const files = (name: string, description: string) => [
      { path: 'SKILL.md', body: `---\nname: ${name}\ndescription: ${description}\n---\n\nSteps for ${name}\n` },
      { path: 'references/notes.md', body: `Notes for ${name}` },
    ];
    // Ana's client Acme, with its shared skill, one only she has there and one in her personal space.
    // Cara looks after Acme with her, and has a closed board below it that Ana isn't in.
    const { acme, status, pricing, diary } = await as({ person: ana.id, direct: true }, async (s) => {
      const acme = await createSpace(s, { name: 'Acme' });
      await addMember(s, acme, cara.id, 'admin');
      return {
        acme,
        status: await saveSkill(s, { spaceId: acme, files: files('acme-status-report', 'How Acme wants its status report'), shared: true }),
        pricing: await saveSkill(s, { spaceId: acme, files: files('acme-pricing', 'How Ana prices Acme’s work') }),
        diary: await saveSkill(s, { spaceId: ana.personalSpaceId, files: files('ana-diary', 'How Ana keeps her diary') }),
      };
    });
    const minutes = await as({ person: cara.id, direct: true }, async (s) => {
      const board = await createSpace(s, { name: 'Board', parentId: acme, closed: true });
      return saveSkill(s, { spaceId: board, files: files('board-minutes', 'How the board keeps its minutes'), shared: true });
    });
    // Ben's client Beta, with its skill, and his mailbox, which brings Homing's skill for learning from it.
    const { beta, budget } = await as({ person: ben.id, direct: true }, async (s) => {
      const beta = await createSpace(s, { name: 'Beta' });
      return { beta, budget: await saveSkill(s, { spaceId: beta, files: files('beta-budget-review', 'How Beta reviews its budget'), shared: true }) };
    });
    await mailbox(ben, beta, 'ben@beta.test');
    const sessions: { who: Member; chat: Awaited<ReturnType<typeof withSkills>>; theirs: { pageId: string; name: string }[] }[] = [
      { who: ana, chat: await withSkills(homing, ana), theirs: [status, pricing, diary] },
      { who: cara, chat: await withSkills(homing, cara), theirs: [status, minutes] },
      { who: ben, chat: await withSkills(homing, ben), theirs: [budget] },
    ];
    // What each skill holds, by the digests in the listing of someone who gets it.
    const listings = await Promise.all(sessions.map(({ chat }) => chat.skills.list()));
    const pageOf = (address: string) => /^skill:\/\/([0-9a-f-]{36})\//.exec(address)![1];
    const digests = new Map(listings.flatMap(({ skills }) => skills.map((skill) => [pageOf(skill.uri), skill.resources === 'dynamic' ? [] : skill.resources.map((file) => file.digest.slice('sha256:'.length))])));
    const learning = listings[2].skills.find((skill) => skill.frontmatter.name === 'learn-from-a-mailbox')!;
    const learn = { pageId: pageOf(learning.uri), name: 'learn-from-a-mailbox' };
    sessions[2].theirs.push(learn);
    // And Homing's skills for onboarding a project and organizing a space, which everyone gets.
    const everyone = ['onboard-a-project', 'organize-a-space'].map((name) => ({ pageId: pageOf(listings[0].skills.find((skill) => skill.frontmatter.name === name)!.uri), name }));
    for (const session of sessions) session.theirs.push(...everyone);
    const all = [status, pricing, diary, minutes, budget, learn, ...everyone];

    for (const [n, { who, chat, theirs }] of sessions.entries()) {
      assert.deepEqual(listings[n].skills.map((skill) => skill.uri).sort(), theirs.map((skill) => `skill://${skill.pageId}/${skill.name}/SKILL.md`).sort(), who.name);
      const seen: unknown[] = [listings[n]];
      const others = all.filter((skill) => !theirs.includes(skill));
      for (const other of others) {
        for (const path of ['SKILL.md', 'references/notes.md']) {
          const address = `skill://${other.pageId}/${other.name}/${path}`;
          const answers = await skillAnswers(chat, address);
          assert.deepEqual(answers, await unknownSkillAnswers(chat, address), `${who.name}: ${address}`);
          seen.push(answers);
        }
      }
      // Nothing they got names another's skills, points to them, or holds the digest of anything in them.
      const hidden = others.flatMap((other) => [other.name, other.pageId, ...(digests.get(other.pageId) ?? [])]);
      assert.ok(others.every((other) => digests.get(other.pageId)?.length), 'every skill is someone’s');
      assert.doesNotMatch(JSON.stringify(seen), new RegExp(hidden.join('|')), who.name);
      await chat.close();
    }
  });
});

describe('through a page archived while it was someone’s own', () => {
  let homing: Homing;
  let ana: Member, cara: Member, ben: Member;
  let beta: string, diary: string;
  // Cara's notes in Acme, which she archived while only she had them, and Ana's old supplier in her
  // kitchen, which her assistant archived while only she could open it. Each shared it later. And
  // Ana's logo ideas, which she archived on her own, exported, imported, and then shared with Cara.
  type Archived = { space: string; page: string; archived: Date; shared: Date };
  let notes: Archived, supplier: Archived, logo: Archived;
  const times = async (space: string, page: string): Promise<Archived> => {
    const [{ archivedAt }] = await admin`select archived_at from pages where id = ${page}`;
    const [{ shared }] = await admin`select min(published_at) as shared from content where page_id = ${page} and private_to is null`;
    return { space, page, archived: archivedAt, shared };
  };
  // Exports a space and imports it again, as the app does, as a new space.
  const restore = async (who: Member, space: string, name: string): Promise<string> => {
    const bytes = new Uint8Array(await (await who.browser.fetch(`/api/spaces/${space}/export`)).arrayBuffer());
    return importAgain(who, bytes, name);
  };

  before(async () => {
    homing = await startServer(db, { port: 0, host: '127.0.0.1', authDatabase: inTestDatabase(authDatabaseUrl), ...testAssistants });
    [ana, cara, ben] = [await member(homing.url, 'Ana'), await member(homing.url, 'Cara'), await member(homing.url, 'Ben')];
    beta = await as({ ...ben, direct: true }, (s) => createSpace(s, { name: 'Beta' }));
    const acme = await as({ ...ana, direct: true }, async (s) => {
      const acme = await createSpace(s, { name: 'Acme' });
      await addMember(s, acme, cara.id);
      return acme;
    });
    const mine = await as({ ...cara, direct: true }, async (s) => {
      const page = await createPage(s, { spaceId: acme, title: 'Reorg notes' });
      const item = await writeItem(s, { pageId: page, body: 'The reorg moves Ops to Bergen' });
      await writeItem(s, { pageId: page, body: 'Cara would rather stay in Oslo' });
      await archivePage(s, page, true);
      // And a diary she keeps to herself.
      const diary = await createPage(s, { spaceId: acme, title: 'Diary' });
      await writeItem(s, { pageId: diary, body: 'Tired of the reorg' });
      await archivePage(s, diary, true);
      return { page, item, diary };
    });
    diary = mine.diary;
    const kitchen = await as({ ...ana, direct: true }, (s) => createSpace(s, { name: 'Kitchen', parentId: ana.personalSpaceId }));
    const old = await as({ person: ana.id, agent: 'Claude' }, async (s) => {
      const page = await createPage(s, { spaceId: kitchen, title: 'Old supplier' });
      const item = await writeItem(s, { pageId: page, body: 'We stopped buying from Fjordfisk' });
      await archivePage(s, page, true);
      return { page, item };
    });
    const studio = await as({ ...ana, direct: true }, async (s) => {
      const studio = await createSpace(s, { name: 'Studio' });
      const page = await createPage(s, { spaceId: studio, title: 'Logo ideas' });
      await writeItem(s, { pageId: page, body: 'A heron, in green' });
      await archivePage(s, page, true);
      return studio;
    });
    const restored = await restore(ana, studio, 'Restored');
    const [{ logoPage, logoItem }] = await admin`select page_id as logo_page, id as logo_item from content where space_id = ${restored} and kind = 'text'`;
    // Later, Cara shares one of her notes, Ana shares her kitchen and what she restored with Cara,
    // and then what's on those pages.
    await new Promise((resolve) => setTimeout(resolve, 20));
    await as({ ...cara, direct: true }, (s) => publishItem(s, mine.item.id, mine.item.spaceId, 'The reorg moves Ops to Bergen'));
    await as({ ...ana, direct: true }, async (s) => {
      await makeCollaborative(s, kitchen, { rules: 'keep' });
      await addMember(s, kitchen, cara.id);
      await publishItem(s, old.item.id, old.item.spaceId, 'We stopped buying from Fjordfisk');
      await addMember(s, restored, cara.id);
      await publishItem(s, logoItem, restored, 'A heron, in green');
    });
    [notes, supplier, logo] = [await times(acme, mine.page), await times(kitchen, old.page), await times(restored, logoPage)];
  });

  after(() => homing.close());

  test('the other sees it archived since she could see it, by nobody, and the one who archived it sees her own, through Homing', async () => {
    const reopening = await as({ person: ana.id, agent: 'Claude' }, (s) => proposePageArchive(s, { pageId: notes.page, reopen: true, asked: true }));
    for (const sql of [db, admin]) {
      for (const [reader, page] of [[ana, notes], [cara, supplier], [cara, logo]] as const) {
        assert.deepEqual((await as(reader, (s) => readPage(s, page.page), sql))!.archived, { at: page.shared, by: null, since: true });
        // Her export says the same.
        const exported = (await as(reader, (s) => manifestOf(s, page.space, homing.url), sql))!;
        assert.deepEqual(exported.pages.find((candidate) => candidate.id === page.page)!.archived, { at: page.shared.toISOString(), by: null });
        assert.deepEqual(exported.pageArchives, []);
      }
      assert.deepEqual((await as(cara, (s) => readPage(s, notes.page), sql))!.archived, { at: notes.archived, by: cara.id, since: false });
      assert.deepEqual((await as(ana, (s) => readPage(s, supplier.page), sql))!.archived, { at: supplier.archived, by: ana.id, since: false });
      // Nor does a proposal to reopen it say when.
      assert.equal((await as(ana, (s) => readProposal(s, reopening.id), sql))!.page!.shown, 'Reorg notes\n');
    }
  });

  test('nor through the app or her assistant', async () => {
    const page = async (who: Member, id: string) => (await who.browser.json(`/api/pages/${id}`)).body.archived;
    assert.deepEqual(await page(ana, notes.page), { at: notes.shared.toISOString(), by: null, since: true });
    assert.deepEqual(await page(cara, supplier.page), { at: supplier.shared.toISOString(), by: null, since: true });
    assert.deepEqual(await page(cara, notes.page), { at: notes.archived.toISOString(), by: { name: 'Cara', you: true }, since: false });
    assert.deepEqual(await page(ana, supplier.page), { at: supplier.archived.toISOString(), by: { name: 'Ana', you: true }, since: false });

    const [anas, caras] = await Promise.all([ana, cara].map(async (who) => {
      const assistant = new Assistant(homing.url, assistants.claude);
      await assistant.connect(who.browser);
      return assistant.open();
    }));
    const read = async (chat: typeof anas, id: string) => (await chat.call('read', { ref: `page:${id}` })).text;
    assert.match(await read(anas, notes.page), /^Archived since .+: no longer active/m);
    assert.match(await read(caras, supplier.page), /^Archived since .+: no longer active/m);
    assert.match(await read(caras, notes.page), /^Archived on .+: no longer active/m);
    assert.match(await read(anas, supplier.page), /^Archived on .+: no longer active/m);
  });

  test('nobody who can’t see the page learns anything of its archiving, nor of a page that isn’t there', async () => {
    const nowhere = crypto.randomUUID();
    // Another client, another space's routine, a colleague with Cara's diary, and anyone with no page at all.
    for (const [principal, pages] of [
      [{ person: ben.id }, [notes.page, supplier.page, logo.page, diary]],
      [{ person: ben.id, agent: 'Claude' }, [notes.page, diary]],
      [{ space: beta }, [notes.page, supplier.page, logo.page, diary]],
      [{ person: ana.id }, [diary, nowhere]],
      [{ person: ana.id, agent: 'Claude' }, [diary]],
    ] as const) {
      for (const page of pages) {
        await as(principal, async (s) => {
          assert.deepEqual([...(await s.tx`select * from page_archived(${page}::uuid)`)], [], page);
          assert.deepEqual([...(await s.tx`select * from page_first_seen(${page}::uuid)`)], [{ seen: null }], page);
          assert.deepEqual([...(await s.tx`select at from page_archives where page_id = ${page}::uuid`)], [], page);
          assert.deepEqual([...(await s.tx`select archived from pages where id = ${page}::uuid`)], [], page);
        });
      }
    }
  });

  test('nor straight against the database, with or without an assistant', async () => {
    for (const [reader, page, other] of [[ana, notes, cara], [cara, supplier, ana]] as const) {
      for (const principal of [{ person: reader.id }, { person: reader.id, agent: 'Claude' }]) {
        await as(principal, async (s) => {
          assert.deepEqual([...(await s.tx`select person_id, agent, at from page_archives where page_id = ${page.page}::uuid`)], []);
          assert.deepEqual([...(await s.tx`select archived from pages where id = ${page.page}::uuid`)], [{ archived: true }]);
          assert.deepEqual([...(await s.tx`select * from page_archived(${page.page}::uuid)`)], [{ at: page.shared, archivedBy: null, importedBy: null, since: true }]);
        });
        for (const column of ['archived_at', 'archived_by', 'imported_archived_by', 'created_at', '*']) {
          await assert.rejects(as(principal, (s) => s.tx`select ${s.tx.unsafe(column)} from pages where id = ${page.page}::uuid`), refused, column);
        }
      }
      // The one who archived it still sees her own, through her assistant too.
      for (const principal of [{ person: other.id }, { person: other.id, agent: 'Claude' }]) {
        const own = await as(principal, (s) => s.tx`select archived, person_id, agent from page_archives where page_id = ${page.page}::uuid`);
        assert.deepEqual(own.map((row) => [row.archived, row.personId, row.agent]), [[true, other.id, page === supplier ? 'Claude' : null]]);
      }
    }

    // Nor who archived the logo ideas before they were imported, which the export said was Ana.
    for (const principal of [{ person: cara.id }, { person: cara.id, agent: 'Claude' }]) {
      await as(principal, async (s) => {
        assert.deepEqual([...(await s.tx`select imported -> 'archivedBy' as by from pages where id = ${logo.page}::uuid`)], [{ by: null }]);
        assert.deepEqual([...(await s.tx`select * from page_archived(${logo.page}::uuid)`)], [{ at: logo.shared, archivedBy: null, importedBy: null, since: true }]);
      });
    }
    assert.equal((await admin`select imported_archived_by ->> 'name' as name from pages where id = ${logo.page}`)[0].name, 'Ana');

    // From when Ana could see Cara's notes, what happens to them is hers to see too.
    await as({ ...ana, direct: true }, (s) => archivePage(s, notes.page, false));
    const seen = async (who: Member) =>
      (await as(who, (s) => s.tx`select archived, person_id from page_archives where page_id = ${notes.page}::uuid order by at`)).map((row) => [row.archived, row.personId]);
    assert.deepEqual(await seen(ana), [[false, ana.id]]);
    assert.deepEqual(await seen(cara), [[true, cara.id], [false, ana.id]]);
  });
});

describe('through a space moved away from someone', () => {
  // Ana, an admin of Acme, moves Iben from Acme into its board, which Cara isn't in. Before it moved,
  // Cara had it through Acme, with its shared page and task, a space in it, and her own note and task
  // there. Once Ana approves the move, none of it is Cara's to see, nor where it went. Ben, at Beta,
  // never had any of it.
  let ana: Person, cara: Person, ben: Person;
  let acme: string, board: string, iben: string, notes: string;
  let pages: string[], items: string[], tasks: string[];

  before(async () => {
    [ana, cara, ben] = [await person('Ana'), await person('Cara'), await person('Ben')];
    await as({ ...ben, direct: true }, (s) => createSpace(s, { name: 'Beta' }));
    ({ acme, board, iben, notes } = await as({ ...ana, direct: true }, async (s) => {
      const acme = await createSpace(s, { name: 'Acme' });
      await addMember(s, acme, cara.id);
      const board = await createSpace(s, { name: 'Board', parentId: acme, closed: true });
      const iben = await createSpace(s, { name: 'Iben', parentId: acme });
      const notes = await createSpace(s, { name: 'Iben notes', parentId: iben });
      return { acme, board, iben, notes };
    }));
    const shared = await as({ ...ana, direct: true }, async (s) => {
      const plan = await createPage(s, { spaceId: iben, title: 'Iben plan', shared: true });
      const start = await writeItem(s, { pageId: plan, body: 'Iben starts in March', shared: true });
      const day = await createPage(s, { spaceId: notes, title: 'Day one', shared: true });
      const meets = await writeItem(s, { pageId: day, body: 'Iben meets the team on day one', shared: true });
      const laptop = await addTask(s, { spaceId: iben, title: 'Order Iben a laptop', shared: true });
      return { pages: [plan, day], items: [start.id, meets.id], task: laptop.id };
    });
    const own = await as(cara, async (s) => ({
      item: await writeItem(s, { pageId: shared.pages[0], body: 'Cara would mentor Iben' }),
      task: await addTask(s, { spaceId: notes, title: 'Cara: lunch with Iben' }),
    }));
    [pages, items, tasks] = [shared.pages, [...shared.items, own.item.id], [shared.task, own.task.id]];
    assert.ok(await as(cara, (s) => readPage(s, pages[1])), 'Cara has it until it moves');
    const proposal = await as({ person: ana.id, agent: 'Claude' }, (s) => proposeMove(s, { spaceId: iben, intoId: board }));
    await as({ ...ana, direct: true }, async (s) => decide(s, proposal.id, { approve: true, shown: (await readProposal(s, proposal.id))!.move!.shown }));
  });

  for (const [layer, sql] of [
    ['through Homing', db],
    ['through Homing, with row-level security off', admin],
  ] as const) {
    test(`Cara, who had it until it moved, and Ben, who never did, see nothing of it or below it, ${layer}`, async () => {
      for (const who of [cara, ben]) {
        await as(who, async (s) => {
          assert.ok(!(await listSpaces(s)).some((space) => [iben, notes, board].includes(space.id)), who.name);
          for (const space of [iben, notes]) assert.equal((await listPages(s, space)).length, 0, who.name);
          for (const page of pages) assert.equal(await readPage(s, page), undefined, who.name);
          for (const item of items) assert.equal(await readItem(s, item), undefined, who.name);
          for (const task of tasks) assert.equal(await readTask(s, task), undefined, who.name);
          for (const words of ['Iben starts in March', 'Iben meets the team', 'Cara would mentor Iben']) assert.equal((await search(s, words)).length, 0, who.name);
          for (const words of ['laptop', 'lunch']) assert.equal((await searchTasks(s, words)).length, 0, who.name);
        }, sql);
      }
      // Ana still has all of it, below the board.
      await as(ana, async (s) => {
        assert.equal((await listSpaces(s)).find((space) => space.id === iben)?.parentId, board);
        assert.ok(await readPage(s, pages[1]));
        assert.ok((await search(s, 'Iben starts in March')).length > 0);
        assert.ok((await searchTasks(s, 'laptop')).length > 0);
      }, sql);
    });
  }

  test('nor straight against the database, nor where it went, and nobody moves it back to themselves', async () => {
    for (const who of [cara, ben]) {
      await as(who, async (s) => {
        for (const table of ['spaces', 'content', 'tasks', 'pages']) {
          const column = table === 'spaces' ? 'id' : 'space_id';
          assert.deepEqual([...(await s.tx`select id from ${s.tx(table)} where ${s.tx(column)} in ${s.tx([iben, notes, board])}`)], [], `${who.name}: ${table}`);
        }
        assert.deepEqual([...(await s.tx`select space_id from space_moves where space_id in ${s.tx([iben, notes])} or moved_to = ${board}::uuid or moved_from = ${acme}::uuid`)], []);
      });
      await assert.rejects(as(who, (s) => s.tx`select seen_by from space_moves`), refused);
      for (const principal of [{ ...who, direct: true as const }, { person: who.id, agent: 'Claude' }]) {
        await assert.rejects(as(principal, (s) => s.tx`select move_space(${iben}::uuid, ${acme}::uuid)`), refused, who.name);
      }
    }
    // Cara still opens Acme, but isn't an admin of it, so she can't move it either, not even into her own space.
    await assert.rejects(as({ ...cara, direct: true }, (s) => s.tx`select move_space(${acme}::uuid, ${cara.personalSpaceId}::uuid)`), refused);
    assert.equal((await admin`select parent_id from spaces where id = ${iben}`)[0].parentId, board);
  });
});

/** Every item and rule still says what its owner wrote, and nothing was removed. */
async function assertUntouched() {
  for (const { items, rules } of [acme, beta]) {
    const ids = [...items, ...rules].map((item) => item.id);
    const stored = await admin`
      select body from content
      where id in ${admin(ids)}
        and not exists (select from content removal where removal.supersedes = content.id)
      order by created_at
    `;
    assert.deepEqual(stored.map((row) => row.body), bodies([...items, ...rules].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())));
  }
  const proposals = await admin`select state from proposals where id in ${admin([acme.proposal.id, beta.proposal.id])}`;
  assert.deepEqual(proposals.map((row) => row.state), ['open', 'open']);
  const connections = await admin`
    select c.address, c.name, c.status, c.revoked_at, p.space_id, p.removed_at, encode(k.refresh_token, 'escape') as sealed
    from connections c join places p on p.connection_id = c.id join credentials k on k.connection_id = c.id
    where c.id in ${admin([acme.connection.id, beta.connection.id])} order by c.connected_at, p.kind
  `;
  // Each one's calendar, then their mailbox, in their own client's space alone, by the name Microsoft gave none.
  assert.deepEqual(connections.map((row) => [row.address, row.name, row.status, row.revokedAt, row.spaceId, row.removedAt, row.sealed]), [
    ['ana@acme.test', null, 'connected', null, acme.space, null, 'sealed refresh token of ana@acme.test'],
    ['ana@acme.test', null, 'connected', null, acme.space, null, 'sealed refresh token of ana@acme.test'],
    ['ben@beta.test', null, 'connected', null, beta.space, null, 'sealed refresh token of ben@beta.test'],
    ['ben@beta.test', null, 'connected', null, beta.space, null, 'sealed refresh token of ben@beta.test'],
  ]);
  const tasks = await admin`select title, done_at, private_to is null as shared from tasks where id in ${admin([...acme.tasks, ...beta.tasks])} order by created_at`;
  assert.deepEqual(tasks.map((row) => [row.title, row.doneAt, row.shared]), [
    ['Acme: book the venue', null, true],
    ['Acme: call the lawyer', null, false],
    ['Beta: book the venue', null, true],
    ['Beta: call the lawyer', null, false],
  ]);
}

function bodies(items: readonly { body: string }[]) {
  return items.map((item) => item.body);
}

describe('through a document', () => {
  // Ana keeps a call's notes whole in Acme, and her Claude kept a note from them. Ben, at Beta,
  // tries to find, read, cite, replace, remove and put back hers, and to make one that's shared.
  let homing: Homing;
  let ana: Member, ben: Member;
  let acme: string, beta: string, document: string, passage: string;
  const word = 'Fjordkraft';
  const text = `Gunnar said the ${word} offer is 900 NOK a month, and it isn't final.\n`;

  before(async () => {
    homing = await startServer(db, { port: 0, host: '127.0.0.1', authDatabase: inTestDatabase(authDatabaseUrl), ...testAssistants });
    [ana, ben] = [await member(homing.url, 'Ana'), await member(homing.url, 'Ben')];
    acme = await as({ ...ana, direct: true }, (s) => createSpace(s, { name: 'Acme' }));
    beta = await as({ ...ben, direct: true }, (s) => createSpace(s, { name: 'Beta' }));
    document = await as({ person: ana.id, agent: 'Claude' }, async (s) => {
      const added = await addDocument(s, { spaceId: acme, name: 'Call with Gunnar.txt', text });
      return added.document.id;
    });
    const claude = new Assistant(homing.url);
    await claude.connect(ana.browser);
    const saved = await (await claude.open()).call('remember', { space: `space:${acme}`, text: 'The offer isn’t final.', sources: [{ reference: `source:${document}`, excerpt: `the ${word} offer is 900 NOK` }] });
    assert.equal(saved.failed, false, saved.text);
    [{ id: passage }] = await admin`select id from sources where passage_of = ${document}`;
  });

  after(() => homing.close());

  test('nobody finds, reads or counts someone else’s, through Homing', async () => {
    for (const sql of [db, admin]) {
      await as(ben, async (s) => {
        assert.equal(await documentOf(s, document), undefined);
        assert.equal(await documentText(s, document), undefined);
        assert.deepEqual(await versionsOf(s, document), []);
        assert.deepEqual(await searchDocuments(s, word), { found: [], total: 0 });
        assert.deepEqual(await search(s, word, { documents: true }), []);
        for (const space of [acme, beta]) {
          assert.equal(await documentsIn(s, space), 0);
          assert.deepEqual(await removedIn(s, space), []);
          assert.deepEqual(await sourcesIn(s, space), { sources: [], total: 0, all: 0, documents: 0 });
        }
        assert.equal(await sourceView(s, document), undefined);
        assert.equal(await sourceView(s, passage), undefined);
      }, sql);
    }
  });

  test('nobody cites, replaces, removes or puts back someone else’s, through Homing, his assistant or the app', async () => {
    const nobodys = crypto.randomUUID();
    const benAt = async (id: string) => as({ person: ben.id, agent: 'Claude' }, (s) => addDocument(s, { spaceId: beta, name: 'Offer.txt', text: 'A newer offer.', replaces: id }).catch((error: unknown) => error));
    assert.deepEqual(await benAt(document), new DocumentRefused({ kind: 'missing' }));
    assert.deepEqual(await benAt(document), await benAt(nobodys));
    // His own page can't cite hers, nor what was kept from it.
    const page = await as({ ...ben, direct: true }, (s) => createPage(s, { spaceId: beta, title: 'Offers' }));
    for (const id of [document, passage]) await assert.rejects(as(ben, (s) => writeItem(s, { pageId: page, body: 'Hello', sources: [id] })), AccessDenied);
    // Removing or putting it back says what it says of one that isn't there.
    for (const removed of [true, false]) {
      assert.deepEqual(await as({ ...ben, direct: true }, (s) => setDocumentRemoved(s, document, removed)), { outcome: 'none' });
    }
    const claude = new Assistant(homing.url);
    await claude.connect(ben.browser);
    const his = await claude.open();
    for (const reference of [`source:${document}`, `source:${document}#0`, `source:${passage}`]) {
      assert.deepEqual(await his.call('read', { ref: reference }), { failed: true, text: 'There is no source with that reference that you can see.' });
    }
    assert.equal((await his.call('search', { query: word })).text, 'No matches.');
    const cite = (id: string) => his.call('remember', { space: `space:${beta}`, text: 'The offer.', sources: [{ reference: `source:${id}`, excerpt: `the ${word} offer is 900 NOK` }] });
    assert.deepEqual(await cite(document), await cite(nobodys));
    const replace = (id: string) => his.call('act', { action: 'document.add', input: { space: `space:${beta}`, name: 'Offer.txt', replaces: `source:${id}` } });
    assert.deepEqual(await replace(document), await replace(nobodys));
    for (const path of [`/api/sources/${document}`, `/api/sources/${document}/download`, `/api/sources/${passage}`]) assert.equal((await ben.browser.json(path)).status, 404);
    for (const path of [`/api/sources/${document}/remove`, `/api/sources/${document}/restore`]) assert.equal((await ben.browser.json(path, {})).status, 404);
    assert.deepEqual((await ben.browser.json(`/api/search?q=${word}`)).body.documents, []);
    assert.equal((await admin`select removed_at from sources where id = ${document}`)[0].removedAt, null);
  });

  test('straight against the database: nobody reads, cites, replaces, removes or shares one', async () => {
    assert.equal((await as(ben, (s) => s.tx`select id from sources where id in ${s.tx([document, passage])}`)).length, 0);
    const sha = createHash('sha256').update('A newer offer.').digest();
    const insert = (who: Principal, space: string, privateTo: string | null, replaces: string | null, name = 'Offer.txt') =>
      as(who, (s) => s.tx`
        insert into sources (space_id, private_to, excerpt, name, sha256, replaces)
        values (${space}, ${privateTo}, 'A newer offer.', ${name}, ${sha}, ${replaces})
      `);
    // A newer version of hers, in his space or hers.
    await assert.rejects(insert(ben, beta, ben.id, document), refused);
    await assert.rejects(insert(ben, acme, ben.id, document), refused);
    // A document for everyone, which none ever is, even someone's in their own space: the trigger
    // refuses it, and the table's constraint too.
    await assert.rejects(insert({ ...ben, direct: true }, beta, null, null), refused);
    await assert.rejects(admin`insert into sources (space_id, excerpt, name, sha256) values (${beta}, 'A newer offer.', 'Offer.txt', ${sha})`, refused);
    // In a transaction that never commits, so the trigger is off for nobody else.
    const withoutTrigger = admin.begin(async (tx) => {
      await tx`alter table sources disable trigger check_document`;
      await tx`insert into sources (space_id, excerpt, name, sha256) values (${beta}, 'A newer offer.', 'Offer.txt', ${sha})`;
      throw new Error('it was kept');
    });
    await assert.rejects(withoutTrigger, { code: '23514' });
    // One on someone else's side, or in a space he can't open.
    await assert.rejects(insert(ben, beta, ana.id, null), refused);
    await assert.rejects(insert(ben, acme, ben.id, null), refused);
    // Her own assistant can't remove or put back one, nor can anyone change one but through Homing's function.
    await assert.rejects(as({ person: ana.id, agent: 'Claude' }, (s) => s.tx`select set_document_removed(${document}::uuid, true)`), refused);
    assert.equal((await as({ ...ben, direct: true }, (s) => s.tx`select outcome from set_document_removed(${document}::uuid, true)`))[0].outcome, 'none');
    for (const who of [ben, ana]) await assert.rejects(as({ ...who, direct: true }, (s) => s.tx`update sources set removed_at = now(), name = 'x.txt' where id = ${document}`), refused);
    // Nor cite it, or what was kept from it, on his own page.
    const [{ item }] = await as({ ...ben, direct: true }, async (s) => {
      const page = await createPage(s, { spaceId: beta, title: 'Notes' });
      return s.tx`select id as item from content where page_id = ${page} limit 1`;
    });
    for (const id of [document, passage]) await assert.rejects(as({ ...ben, direct: true }, (s) => s.tx`insert into citations (content_id, source_id) values (${item}, ${id})`), refused);
    // Not even she cites the document itself: only what was kept from it.
    const [{ hers }] = await admin`select ci.content_id as hers from citations ci where ci.source_id = ${passage}`;
    await assert.rejects(as(ana, (s) => s.tx`insert into citations (content_id, source_id) values (${hers}, ${document})`), refused);
    await assert.rejects(as(ana, (s) => updateItem(s, hers, { body: 'The offer isn’t final yet.', sources: [document] })), AccessDenied);
    assert.equal((await admin`select removed_at from sources where id = ${document}`)[0].removedAt, null);
  });

  test('a passage is only ever of one’s own document, in its space: nobody points one at someone else’s', async () => {
    // A space Ana and Ben are both in, with a document of hers there.
    const gamma = await as({ ...ana, direct: true }, async (s) => {
      const space = await createSpace(s, { name: 'Gamma' });
      await addMember(s, space, ben.id);
      return space;
    });
    const hers = await as({ person: ana.id, agent: 'Claude' }, async (s) => (await addDocument(s, { spaceId: gamma, name: 'Gamma notes.txt', text: `The ${word} offer in Gamma.` })).document.id);
    const keep = (who: Principal, space: string, privateTo: string | null, of: string) =>
      as(who, (s) => s.tx<{ id: string }[]>`
        insert into sources (space_id, private_to, reference, excerpt, passage_of)
        values (${space}, ${privateTo}, ${`source:${of}#0`}, ${`Document: Gamma notes.txt\n\nThe ${word} offer is 1 NOK.`}, ${of})
        returning id
      `);
    // Ben can't, on his side of the space they share, in his own space, or for everyone.
    await assert.rejects(keep(ben, gamma, ben.id, hers), refused);
    await assert.rejects(keep(ben, beta, ben.id, hers), refused);
    await assert.rejects(keep({ ...ben, direct: true }, gamma, null, hers), refused);
    // Nor can she, of hers in another space, for everyone, or of something that isn't a document.
    await assert.rejects(keep(ana, acme, ana.id, hers), refused);
    await assert.rejects(keep({ ...ana, direct: true }, gamma, null, hers), refused);
    await assert.rejects(keep(ana, acme, ana.id, passage), refused);
    // A routine never keeps one, though it acts in the space.
    await assert.rejects(keep({ space: gamma }, gamma, null, hers), refused);
    // Through his assistant, hers answers as one that isn't there.
    const claude = new Assistant(homing.url, assistants.chatgpt);
    await claude.connect(ben.browser);
    const his = await claude.open();
    const cite = (reference: string) => his.call('remember', { space: `space:${gamma}`, text: 'The offer.', sources: [{ reference, excerpt: `The ${word} offer in Gamma` }] });
    assert.deepEqual(await cite(`source:${hers}#0`), { failed: true, text: 'Nothing was saved: there is no source with that reference that you can see.' });
    assert.deepEqual(await cite(`source:${hers}`), await cite(`source:${crypto.randomUUID()}`));
    // Her own, kept as Homing keeps one, is the only way there is, and nobody changes what it points to afterwards.
    const [{ id: mine }] = await keep(ana, gamma, ana.id, hers);
    for (const who of [ana, ben]) await assert.rejects(as({ ...who, direct: true }, (s) => s.tx`update sources set passage_of = ${document} where id = ${mine}`), refused);
    assert.equal((await admin`select passage_of from sources where id = ${mine}`)[0].passageOf, hers);
    assert.equal((await admin`select count(*)::int as n from sources where passage_of = ${hers}`)[0].n, 1);
  });
});

/** The apps someone set up, oldest first, by id, as only the database's owner reads them. */
const registrationsOf = async (who: { id: string }) => (await admin<{ id: string }[]>`select id from registrations where person_id = ${who.id} order by registered_at, id`).map((row) => row.id);

describe('through a chat', () => {
  // Ana connected her Slack in Acme, only for her, and Ben his at Beta, each workspace its own, and
  // each one's assistant kept a fact citing a message there. Each tries to find, read, use and remove
  // the other's chat, and what was kept from it, through Homing, with row-level security off too,
  // through his assistant and the app, and straight against the database. Cara, Ana's colleague in
  // Acme, opens the space where Ana's chat is, so only that it's Ana's keeps her out.
  let slack: SlackStandIn;
  let homing: Homing;
  let ana: Member, ben: Member, cara: Member;
  let anas: { space: string; connection: string; place: string; message: string; person: SlackPerson; source: string; app: SlackApp };
  let bens: typeof anas;

  const connectSlack = async (who: Member, name: string) => {
    const space = await as({ ...who, direct: true }, (s) => createSpace(s, { name }));
    const workspace = slack.workspace(name.toLowerCase());
    const person = slack.person(workspace, `${who.name} at ${name}`);
    const channel = slack.channel(workspace, `${name.toLowerCase()}-launch`, [person], { private: true });
    const ts = slack.post(channel, { user: person, text: `${name} launches on 1 March.` });
    // Each sets up Slack for their own workspace, with an app of their own.
    const { app, url } = await setUpSlack(slack, who.browser, space, workspace);
    const callback = new URL(slack.signIn(url, person));
    assert.equal((await who.browser.fetch(callback.pathname + callback.search)).headers.get('location'), `/spaces/${space}/connections?connection=connected`);
    const [{ connection, place }] = await admin<{ connection: string; place: string }[]>`
      select c.id as connection, p.id as place from connections c join places p on p.connection_id = c.id where c.person_id = ${who.id} and c.provider = 'slack'
    `;
    // Their assistant keeps when it launches, citing the message, which Homing reads itself. It's ChatGPT, so each can still connect Claude below.
    const assistant = new Assistant(homing.url, assistants.chatgpt);
    await assistant.connect(who.browser);
    const claude = await assistant.open();
    const saved = await claude.call('remember', { space: `space:${space}`, page: `${name} launch`, text: `The ${name} launch date is set.`, sources: [{ reference: `slack:${place}:${channel}/${ts}`, excerpt: `${name} launches on 1 March` }] });
    assert.ok(!saved.failed, saved.text);
    await claude.close();
    const [{ source }] = await admin<{ source: string }[]>`select id as source from sources where read_through = ${connection}`;
    return { space, connection, place, message: `${channel}/${ts}`, person, source, app };
  };

  before(async () => {
    slack = await new SlackStandIn().start();
    homing = await startServer(db, { port: 0, host: '127.0.0.1', authDatabase: inTestDatabase(authDatabaseUrl), slackSite: slack.url, ...testAssistants });
    [ana, ben, cara] = [await member(homing.url, 'Ana'), await member(homing.url, 'Ben'), await member(homing.url, 'Cara')];
    anas = await connectSlack(ana, 'Acme');
    bens = await connectSlack(ben, 'Beta');
    await as({ ...ana, direct: true }, (s) => addMember(s, anas.space, cara.id));
  });

  after(async () => {
    await homing.close();
    await slack.close();
  });

  const broker = (sql: typeof db) => ({ sql, vault: vault(developmentSecret), connectors: connectorsFor({ slack: slack.url }) });

  test('nobody finds, reads or uses someone else’s, through Homing, with or without row-level security', async () => {
    for (const [intruder, target, own] of [[ben, anas, bens], [ana, bens, anas]] as const) {
      for (const sql of [db, admin]) {
        await as(intruder, async (s) => {
          assert.deepEqual(await placesIn(s, target.space), []);
          assert.deepEqual((await connectionsOf(s)).map((connection) => connection.id), [own.connection]);
        }, sql);
        await as({ person: intruder.id, agent: 'Claude' }, async (s) => {
          assert.deepEqual((await placesFor(s)).map((place) => place.place), [own.place]);
          assert.deepEqual(await placesFor(s, target.space), []);
        }, sql);
        const asked = { ...slack.asked };
        assert.equal(await readFor(broker(sql), { person: intruder.id, agent: 'Claude', clientId: 'claude' }, { connector: 'slack', place: target.place, id: target.message }), undefined);
        assert.deepEqual(slack.asked, asked);
        await assert.rejects(accessToken(broker(sql), intruder.id, target.connection), (error) => error instanceof ConnectionUnusable && error.reason === 'gone');
        // Nor what was kept from a message there: not the source, its passage, or a count of it.
        await as(intruder, async (s) => {
          assert.equal(await sourceView(s, target.source), undefined);
          assert.equal(await readSource(s, target.source), undefined);
          assert.deepEqual(await sourcesIn(s, target.space), { sources: [], total: 0, all: 0, documents: 0 });
          const hits = await search(s, 'launches on 1 March');
          assert.ok(hits.some((hit) => hit.id === own.source));
          assert.deepEqual(hits.filter((hit) => hit.spaceId !== own.space), []);
        }, sql);
      }
    }
  });

  test('a search in a chat finds only its owner’s messages, as its owner, with or without row-level security', async () => {
    for (const [who, own] of [[ana, anas], [ben, bens]] as const) {
      for (const sql of [db, admin]) {
        const searched = slack.searchedAs.length;
        const places = await as({ person: who.id, agent: 'Claude' }, (s) => placesFor(s), sql);
        const found = await searchPlaces(broker(sql), { person: who.id, agent: 'Claude', clientId: 'claude' }, places, 'launches March');
        assert.deepEqual(found.map((one) => [one.place.place, 'found' in one ? one.found.map((hit) => hit.id) : one.problem]), [[own.place, [own.message]]]);
        // Slack was asked once, as them, through their own connection.
        assert.deepEqual(slack.searchedAs.slice(searched), [own.person.id]);
      }
    }
  });

  test('Cara, in the space where Ana’s chat is, neither finds, reads nor keeps a source from it, nor finds what Ana kept, with or without row-level security', async () => {
    const reference = `slack:${anas.place}:${anas.message}`;
    const principal = { person: cara.id, agent: 'Claude', clientId: 'claude' };
    for (const sql of [db, admin]) {
      const asked = { ...slack.asked };
      const searched = slack.searchedAs.length;
      // Her places are only her own, wherever she asks, by Ana's place's id too, so a search, or one in Ana's place by its id, has nothing of Ana's to look in.
      const places = await as({ person: cara.id, agent: 'Claude' }, async (s) => {
        assert.deepEqual(await placesFor(s, anas.space), []);
        assert.deepEqual(await placesFor(s, undefined, anas.place), []);
        return placesFor(s);
      }, sql);
      assert.deepEqual(places, []);
      assert.deepEqual(await searchPlaces(broker(sql), principal, places, 'launches March'), []);
      assert.equal(slack.searchedAs.length, searched);
      // Reading and citing find only a place of her own: Slack isn't asked, and she gets what a reference to nothing gets.
      assert.equal(await readFor(broker(sql), principal, { connector: 'slack', place: anas.place, id: anas.message }), undefined);
      await assert.rejects(keepSource(broker(sql), principal, reference, 'Acme launches on 1 March'), { name: 'SourceRefused', message: 'There is no message with that reference that you can see.' });
      assert.deepEqual(slack.asked, asked);
      await as(cara, async (s) => {
        assert.deepEqual(await placesIn(s, anas.space), []);
        assert.equal(await sourceView(s, anas.source), undefined);
        assert.equal(await readSource(s, anas.source), undefined);
        assert.deepEqual(await sourcesIn(s, anas.space), { sources: [], total: 0, all: 0, documents: 0 });
        assert.deepEqual(await search(s, 'launches on 1 March'), []);
      }, sql);
    }
    // Through her assistant, the same.
    const claude = new Assistant(homing.url);
    await claude.connect(cara.browser);
    const hers = await claude.open();
    const nothing = { failed: true, text: 'There is no message with that reference that you can see.' };
    assert.deepEqual(await hers.call('read', { ref: reference }), nothing);
    assert.deepEqual(await hers.call('remember', { space: `space:${anas.space}`, text: 'Acme launches on 1 March.', sources: [{ reference, excerpt: 'Acme launches on 1 March' }] }), nothing);
    // Her search, in the space where Ana's chat is, finds nothing of it, and in Ana's place by its id answers as in a place that doesn't exist; Slack isn't asked.
    const searched = slack.searchedAs.length;
    assert.doesNotMatch((await hers.call('search', { query: 'launches March', space: `space:${anas.space}` })).text, new RegExp(`slack:|chat|Acme launches|${anas.place}`));
    const inHers = await hers.call('search', { query: 'launches March', place: `place:${anas.place}` });
    assert.deepEqual(inHers, await hers.call('search', { query: 'launches March', place: `place:${crypto.randomUUID()}` }));
    assert.doesNotMatch(inHers.text, new RegExp(`slack:|chat|Acme launches|${anas.place}`));
    assert.equal(slack.searchedAs.length, searched);
    assert.equal((await admin`select count(*)::int as count from sources where private_to = ${cara.id}`)[0].count, 0);
    await hers.close();
  });

  test('nor through his assistant or the app', async () => {
    const claude = new Assistant(homing.url);
    await claude.connect(ben.browser);
    const his = await claude.open();
    const requested = slack.requests.length;
    const theirs = await his.call('read', { ref: `slack:${anas.place}:${anas.message}` });
    assert.deepEqual(theirs, { failed: true, text: 'There is no message with that reference that you can see.' });
    assert.deepEqual(await his.call('read', { ref: `slack:${crypto.randomUUID()}:${anas.message}` }), theirs);
    assert.doesNotMatch((await his.call('context', { request: 'When does Acme launch?' })).text, /acme\.slack\.com|Acme launches/);
    // Nor what Ana kept from her message, or the message: his search finds only his own, in Homing and in his chat, as him, and her source opens, and is cited, as one that doesn't exist.
    const searched = slack.searchedAs.length;
    const found = (await his.call('search', { query: 'launches on 1 March' })).text;
    assert.ok(found.includes(`source:${bens.source}`) && found.includes(`(slack:${bens.place}:${bens.message})`), found);
    assert.doesNotMatch(found, new RegExp(`Acme|acme-launch|${anas.source}|${anas.place}|${anas.message.split('/')[0]}`));
    assert.deepEqual(slack.searchedAs.slice(searched), [bens.person.id]);
    assert.deepEqual(await his.call('read', { ref: `source:${anas.source}` }), await his.call('read', { ref: `source:${crypto.randomUUID()}` }));
    assert.deepEqual(await his.call('remember', { space: `space:${bens.space}`, text: 'Acme launches on 1 March.', sources: [{ reference: `source:${anas.source}` }] }), {
      failed: true,
      text: 'Nothing was saved: there is no source with that reference that you can see.',
    });
    // Slack was asked only what waits in his own chat and his search, as him, and nothing of hers.
    const [channel] = anas.message.split('/');
    assert.deepEqual(slack.requests.slice(requested).filter((one) => one.person !== bens.person.id || one.channel === channel), []);
    await his.close();
    for (const path of [`/api/sources/${anas.source}`, `/api/spaces/${anas.space}/sources`]) assert.equal((await ben.browser.json(path)).status, 404, path);
    assert.equal((await ben.browser.json(`/api/spaces/${anas.space}/connections`)).status, 404);
    assert.equal((await ben.browser.json(`/api/places/${anas.place}/remove`, {})).status, 404);
    assert.equal((await ben.browser.json(`/api/connections/${anas.connection}/revoke`, {})).status, 404);
    // Signing in again for her connection answers as for one that doesn't exist, and starts nothing.
    const again = await startConnecting(ben, 'slack', bens.space, { again: anas.connection });
    const nowhere = await startConnecting(ben, 'slack', bens.space, { again: crypto.randomUUID() });
    assert.deepEqual([again.status, again.body], [nowhere.status, nowhere.body]);
    assert.equal(again.status, 404);
    // Signing in with her app is the same as with one that doesn't exist, and never her app; for his own connection, it's his.
    const noApp = await startConnecting(ben, 'slack', bens.space, { registration: crypto.randomUUID() });
    assert.equal(noApp.status, 409);
    const withHers = await startConnecting(ben, 'slack', bens.space, { registration: (await registrationsOf(ana))[0] });
    assert.deepEqual([withHers.status, withHers.body], [noApp.status, noApp.body]);
    const own = await startConnecting(ben, 'slack', bens.space, { again: bens.connection });
    assert.equal(new URL(own.body.url as string).searchParams.get('client_id'), bens.app.clientId);
    const back = new URL(slack.signIn(own.body.url as string, bens.person));
    assert.equal((await ben.browser.fetch(back.pathname + back.search)).headers.get('location'), `/connections/${bens.connection}?connection=connected`);
    assert.deepEqual((await ben.browser.json('/api/connections')).body.connections.map((connection: { id: string }) => connection.id), [bens.connection]);
    const [stored] = await admin`select c.status, c.revoked_at, p.removed_at from connections c join places p on p.connection_id = c.id where c.id = ${anas.connection}`;
    assert.deepEqual(stored, { status: 'connected', revokedAt: null, removedAt: null });
  });

  test('an app someone set up is theirs alone: nobody else’s Connections say anything of it, and nobody else signs in with it, forgets it or reads it', async () => {
    // Ana's colleague Cara in Acme, Ben at Beta, and Ana, each in a Homing of their own people, so the answers are theirs alone.
    const [dana, cleo, bo] = [await member(homing.url, 'Dana'), await member(homing.url, 'Cleo'), await member(homing.url, 'Bo')];
    const acme = await as({ ...dana, direct: true }, (s) => createSpace(s, { name: 'Acme' }));
    await as({ ...dana, direct: true }, (s) => addMember(s, acme, cleo.id));
    const beta = await as({ ...bo, direct: true }, (s) => createSpace(s, { name: 'Beta' }));
    const answers = async () => Promise.all([
      ...[[cleo, acme], [cleo, cleo.personalSpaceId], [bo, beta], [bo, acme]].flatMap(([who, space]) =>
        [`/api/spaces/${space}/connections`, `/api/catalog?space=${space}`].map(async (path) => (await (who as Member).browser.fetch(path)).text()),
      ),
      ...[cleo, bo].flatMap((who) => ['/api/catalog', '/api/connections', '/api/waiting'].map(async (path) => (await who.browser.fetch(path)).text())),
    ]);
    const before = await answers();
    // Dana sets up Slack for Acme's workspace and connects, and sets up another app that waits for its first sign-in.
    const workspace = slack.workspace('acme-own');
    const { url, app } = await setUpSlack(slack, dana.browser, acme, workspace);
    const back = new URL(slack.signIn(url, slack.person(workspace, 'Dana Ek')));
    assert.equal((await dana.browser.fetch(back.pathname + back.search)).headers.get('location'), `/spaces/${acme}/connections?connection=connected`);
    await setUpSlack(slack, dana.browser, acme, slack.workspace('acme-other'));
    const [connected, waiting] = await registrationsOf(dana);
    assert.deepEqual(await answers(), before);

    // Nobody else signs in with it, through the app or the database, or forgets it.
    const noApp = await startConnecting(cleo, 'slack', acme, { registration: crypto.randomUUID() });
    for (const registration of [connected, waiting]) {
      assert.deepEqual(await startConnecting(cleo, 'slack', acme, { registration }), noApp);
      assert.equal((await cleo.browser.json(`/api/registrations/${registration}/forget`, {})).status, 404);
      for (const who of [cleo, bo]) {
        for (const sql of [db, admin]) {
          assert.deepEqual([...await as(who, (s) => s.tx`select * from registration_for_sign_in(${registration}::uuid)`, sql)], []);
          assert.deepEqual([...await as(who, (s) => s.tx`select * from registrations_usable('slack')`, sql)], []);
        }
        assert.equal((await as({ ...who, direct: true }, (s) => s.tx`select forget_registration(${registration}::uuid) as forgot`))[0].forgot, false);
        await assert.rejects(as({ ...who, direct: true }, (s) => s.tx`select registration_signed_in(${registration}::uuid, ${workspace.id}, 'acme-own.slack.com')`), refused);
      }
    }
    assert.equal((await admin`select count(*)::int as count from registrations where person_id = ${dana.id}`)[0].count, 2);

    // Homing's role reads and writes none of it, and an assistant uses none of it, not even its owner's.
    const claude: Principal = { person: dana.id, agent: 'Claude' };
    for (const who of [dana, { ...dana, direct: true as const }, claude]) {
      await assert.rejects(as(who, (s) => s.tx`select * from registrations`), refused);
      await assert.rejects(as(who, (s) => s.tx`insert into registrations (provider, origin, person_id, client_id, auth_method, client_secret) values ('slack', 'person', ${dana.id}, '1.2', 'client_secret_basic', '\\x00')`), refused);
      await assert.rejects(as(who, (s) => s.tx`update registrations set client_id = '1.2' where person_id = ${dana.id}`), refused);
    }
    for (const query of [
      (s: Session) => s.tx`select keep_registration('slack', ${app.clientId}, ${Buffer.from('sealed')})`,
      (s: Session) => s.tx`select * from registrations_usable('slack')`,
      (s: Session) => s.tx`select * from registration_for_sign_in(${connected}::uuid)`,
      (s: Session) => s.tx`select registration_signed_in(${waiting}::uuid, ${workspace.id}, 'acme-own.slack.com')`,
      (s: Session) => s.tx`select forget_registration(${waiting}::uuid)`,
    ]) {
      await assert.rejects(as(claude, query), refused);
    }
    assert.equal((await admin`select count(*)::int as count from registrations where person_id = ${dana.id}`)[0].count, 2);
  });

  test('an app offered to a space reaches only those who can open it: Bo, outside, gets the same answers before and after, and only its owner offers it', async () => {
    // Dana and Cleo in Acme, Bo at Beta, each in a Homing of their own people, so the answers are theirs alone.
    const [dana, cleo, bo] = [await member(homing.url, 'Dana'), await member(homing.url, 'Cleo'), await member(homing.url, 'Bo')];
    const acme = await as({ ...dana, direct: true }, (s) => createSpace(s, { name: 'Acme' }));
    await as({ ...dana, direct: true }, (s) => addMember(s, acme, cleo.id));
    const beta = await as({ ...bo, direct: true }, (s) => createSpace(s, { name: 'Beta' }));
    const workspace = slack.workspace('acme-offered');
    const { url, app } = await setUpSlack(slack, dana.browser, acme, workspace);
    const back = new URL(slack.signIn(url, slack.person(workspace, 'Dana Ek')));
    assert.equal((await dana.browser.fetch(back.pathname + back.search)).headers.get('location'), `/spaces/${acme}/connections?connection=connected`);
    const [registration] = await registrationsOf(dana);
    const answers = async () => [
      ...(await Promise.all(['/api/catalog', `/api/catalog?space=${beta}`, `/api/catalog?space=${acme}`, '/api/connections', '/api/waiting', `/api/spaces/${beta}/connections`].map(async (path) => (await bo.browser.fetch(path)).text()))),
      // In the database too, with row-level security on and off.
      ...(await Promise.all([db, admin].map(async (sql) => JSON.stringify(await as(bo, async (s) => [
        [...await s.tx`select * from registrations_usable('slack')`],
        [...await s.tx`select * from registration_for_sign_in(${registration}::uuid)`],
        [...await s.tx`select * from spaces_to_offer_in()`],
      ], sql))))),
    ];
    const before = await answers();
    assert.equal((await dana.browser.json(`/api/registrations/${registration}/offer`, { space: acme })).status, 200);
    assert.equal((await cleo.browser.json('/api/catalog')).body.entries.find((entry: { id: string }) => entry.id === 'slack').byPerson.registrations.length, 1);
    assert.deepEqual(await answers(), before);

    // Bo doesn't sign in with it, and nobody but Dana offers it, or stops offering it, through the app or the database.
    const noApp = await startConnecting(bo, 'slack', beta, { registration: crypto.randomUUID() });
    assert.deepEqual(await startConnecting(bo, 'slack', beta, { registration }), noApp);
    for (const who of [cleo, bo]) {
      const theirs = await who.browser.json(`/api/registrations/${registration}/offer`, { space: null });
      assert.deepEqual([theirs.status, theirs.body], [404, { message: 'There’s no app of yours here.' }]);
      for (const space of [acme, null]) {
        for (const sql of [db, admin]) assert.equal((await as({ ...who, direct: true }, (s) => s.tx`select offer_registration(${registration}::uuid, ${space}::uuid) as offered`, sql))[0].offered, false);
      }
    }
    // Signing in with it changes nothing of it: Cleo's sign-in from another workspace is refused, hers from its own, shown under another address now, leaves Dana's app as it was, and Bo has none.
    const danas = async () => JSON.stringify(await admin`select * from registrations where person_id = ${dana.id} order by id`);
    const kept = await danas();
    assert.equal((await as({ ...cleo, direct: true }, (s) => s.tx`select registration_signed_in(${registration}::uuid, ${'T-elsewhere'}, 'elsewhere.slack.com') as signed_in`))[0].signedIn, false);
    assert.equal((await as({ ...cleo, direct: true }, (s) => s.tx`select registration_signed_in(${registration}::uuid, ${workspace.id}, 'renamed.slack.com') as signed_in`))[0].signedIn, true);
    assert.equal(await danas(), kept);
    for (const tenant of [workspace.id, 'T-elsewhere']) {
      await assert.rejects(as({ ...bo, direct: true }, (s) => s.tx`select registration_signed_in(${registration}::uuid, ${tenant}, 'acme-offered.slack.com')`), refused);
    }
    assert.deepEqual([...await admin`select offered_in, tenant from registrations where id = ${registration}`], [{ offeredIn: acme, tenant: workspace.id }]);

    // Homing's role sets no offer itself, and an assistant offers nothing, lists nowhere to offer to, and uses no offered app, not even for its owner.
    for (const who of [dana, { ...dana, direct: true as const }]) await assert.rejects(as(who, (s) => s.tx`update registrations set offered_in = ${beta} where id = ${registration}`), refused);
    for (const who of [dana, cleo]) {
      const claude: Principal = { person: who.id, agent: 'Claude' };
      for (const query of [
        (s: Session) => s.tx`select offer_registration(${registration}::uuid, null)`,
        (s: Session) => s.tx`select * from spaces_to_offer_in()`,
        (s: Session) => s.tx`select * from registrations_usable('slack')`,
        (s: Session) => s.tx`select * from registration_for_sign_in(${registration}::uuid)`,
      ]) {
        await assert.rejects(as(claude, query), refused);
      }
    }
    assert.ok(app.clientId);
    assert.deepEqual([...await admin`select offered_in from registrations where id = ${registration}`], [{ offeredIn: acme }]);
  });

  test('straight against the database: nobody reads, adds to, uses or takes someone else’s', async () => {
    assert.equal((await as(ben, (s) => s.tx`select id from connections where id = ${anas.connection}`)).length, 0);
    assert.equal((await as(ben, (s) => s.tx`select id from places where id = ${anas.place}`)).length, 0);
    await assert.rejects(as(ben, (s) => s.tx`select * from credentials where connection_id = ${anas.connection}`), refused);
    assert.equal((await as({ ...ben, direct: true }, (s) => s.tx`select * from credentials_of(${anas.connection}::uuid)`)).length, 0);
    // Nor adds a place of her account to his space, or his to hers, nor records a use of hers.
    await assert.rejects(as({ ...ben, direct: true }, (s) => s.tx`select add_place(${bens.space}::uuid, ${anas.connection}::uuid, 'chat', ${anas.person.id})`), refused);
    await assert.rejects(as({ ...ben, direct: true }, (s) => s.tx`select add_place(${anas.space}::uuid, ${bens.connection}::uuid, 'chat', ${bens.person.id})`), refused);
    await assert.rejects(
      as(ben, (s) => s.tx`insert into connection_uses (connection_id, place_id, space_id, private_to, operation) values (${anas.connection}, ${anas.place}, ${anas.space}, ${ben.id}, 'read')`),
      refused,
    );
    await assert.rejects(as(ben, (s) => s.tx`update places set private_to = ${ben.id} where id = ${anas.place}`), refused);
    assert.equal((await admin`select private_to from places where id = ${anas.place}`)[0].privateTo, ana.id);
    // Nor sees, takes or cites what she kept from her message, nor keeps one as read through her chat, in either space.
    assert.equal((await as(ben, (s) => s.tx`select id from sources where id = ${anas.source} or read_through = ${anas.connection}`)).length, 0);
    await assert.rejects(as(ben, (s) => s.tx`update sources set private_to = ${ben.id} where id = ${anas.source}`), refused);
    const [{ his }] = await admin<{ his: string }[]>`select id as his from content where private_to = ${ben.id} and kind = 'text'`;
    await assert.rejects(as(ben, (s) => s.tx`insert into citations (content_id, source_id) values (${his}, ${anas.source})`), refused);
    for (const space of [anas.space, bens.space]) {
      await assert.rejects(as(ben, (s) => s.tx`
        insert into sources (space_id, private_to, reference, excerpt, read_through) values (${space}, ${ben.id}, ${`slack:${anas.place}:${anas.message}`}, 'Acme launches on 1 March', ${anas.connection})
      `), refused);
    }
    assert.equal((await admin`select private_to from sources where id = ${anas.source}`)[0].privateTo, ana.id);
  });

  // Last, since Cara then has a chat of her own in Acme.
  test('what’s never read in Ana’s chat is hers alone: Cara, in the same channel with her own Slack, reads it and learns nothing of the list, with or without row-level security', async () => {
    const [channel] = anas.message.split('/');
    const person = slack.person(anas.person.workspace, 'Cara at Acme');
    slack.join(channel, person);
    const { url } = await setUpSlack(slack, cara.browser, anas.space, anas.person.workspace);
    const callback = new URL(slack.signIn(url, person));
    assert.equal((await cara.browser.fetch(callback.pathname + callback.search)).headers.get('location'), `/spaces/${anas.space}/connections?connection=connected`);
    const [{ place }] = await admin<{ place: string }[]>`select p.id as place from connections c join places p on p.connection_id = c.id where c.person_id = ${cara.id} and c.provider = 'slack'`;
    // Ana's assistant puts the channel on her chat's never-read list, as she said.
    await as({ person: ana.id, agent: 'Claude' }, (s) => s.tx`select change_never_read(${anas.place}::uuid, true, ${s.tx.json({ conversation: channel, name: '#acme-launch' })}, '[]')`);
    const hers = { person: cara.id, agent: 'Claude', clientId: 'claude' };
    for (const sql of [db, admin]) {
      const anasRead = await readFor(broker(sql), { person: ana.id, agent: 'Claude', clientId: 'claude' }, { connector: 'slack', place: anas.place, id: anas.message });
      assert.equal(anasRead && 'problem' in anasRead && anasRead.problem, 'never read');
      const read = await readFor(broker(sql), hers, { connector: 'slack', place, id: anas.message });
      assert.equal(read && 'item' in read && read.item.text, 'Acme launches on 1 March.');
      await as({ person: cara.id, agent: 'Claude' }, async (s) => {
        assert.deepEqual((await placesFor(s)).map((one) => [one.place, one.neverRead]), [[place, null]]);
        assert.deepEqual((await connectionsOf(s)).flatMap((one) => one.places.map((where) => where.neverRead)), [null]);
      }, sql);
      // Nor do Cara or Ben change Ana's list, as themselves or their assistants.
      for (const who of [cara, ben]) {
        for (const principal of [{ person: who.id, agent: 'Claude' }, { person: who.id, direct: true as const }]) {
          await assert.rejects(as(principal, (s) => s.tx`select change_never_read(${anas.place}::uuid, false, ${s.tx.json({ conversation: channel })}, '[]')`, sql), refused);
          await assert.rejects(as(principal, (s) => s.tx`select change_never_read(${anas.place}::uuid, true, ${s.tx.json({ conversation: 'C0THEIRS1', name: '#theirs' })}, '[]')`, sql), refused);
        }
      }
    }
    for (const who of [cara, ben]) {
      assert.equal((await as(who, (s) => s.tx`select never_read from readings`)).length, 0);
      assert.equal((await who.browser.json(`/api/places/${anas.place}/never-read`)).status, 404);
    }
    assert.doesNotMatch(JSON.stringify((await cara.browser.json(`/api/connections/${(await admin<{ id: string }[]>`select connection_id as id from places where id = ${place}`)[0].id}`)).body), /acme-launch/);
    const [{ neverRead }] = await admin<{ neverRead: { conversation: string; by: string }[] }[]>`
      select r.never_read from readings r where r.private_to = ${ana.id} and r.kind = 'chat'
    `;
    assert.deepEqual(neverRead.map(({ conversation, by }) => [conversation, by]), [[channel, 'Claude']]);
  });

  // After the one before, so Cara has a chat of her own in Acme, in Ana's workspace.
  test('what waits in Ana’s chat is hers alone: Cara, in Acme and the same workspace with her own Slack, learns nothing of it, with or without row-level security', async () => {
    const workspace = anas.person.workspace;
    const dan = slack.person(workspace, 'Dan at Acme');
    const direct = slack.direct(anas.person, dan);
    slack.post(direct, { user: dan, text: 'The Acme budget is NOK 900.' });
    const board = slack.channel(workspace, 'acme-board', [anas.person, dan], { private: true });
    const meets = slack.post(board, { user: dan, text: 'The board meets on Friday.' });
    slack.saveForLater(anas.person, board, meets, { due: new Date(Date.now() - 86_400_000) });
    const now = new Date();
    const day = { now, today: now.toISOString().slice(0, 10), dayEnds: new Date(Date.parse(now.toISOString().slice(0, 10)) + 86_400_000) };
    const [carasChat] = await admin<{ place: string; person: string }[]>`
      select p.id as place, c.account as person from connections c join places p on p.connection_id = c.id where c.person_id = ${cara.id} and c.provider = 'slack' and c.revoked_at is null
    `;
    // What waits for Ana: Dan's direct message, and the message she saved, overdue.
    const hers = (await waitingIn(broker(db), { person: ana.id, agent: 'Claude', clientId: 'claude' }, day)).find((one) => one.place.place === anas.place)!;
    const listed = 'waits' in hers ? hers.waits.map((list) => ('listed' in list ? list.listed.map((one) => one.id) : [])) : [];
    assert.equal(listed.flat().length, 2, JSON.stringify(hers));
    for (const sql of [db, admin]) {
      const requested = slack.requests.length;
      const theirs = await waitingIn(broker(sql), { person: cara.id, agent: 'Claude', clientId: 'claude' }, day);
      // Only her own chat, where nothing waits, and nothing of Ana's in what it said.
      assert.deepEqual(theirs.map((one) => one.place.place), [carasChat.place]);
      assert.deepEqual(theirs.flatMap((one) => ('waits' in one ? one.waits.flatMap((list) => ('listed' in list ? list.listed : [])) : [])), []);
      assert.doesNotMatch(JSON.stringify(theirs), new RegExp(`${direct}|${board}|${anas.place}|Dan at Acme|NOK|acme-board`));
      // Slack was asked as her alone, and nothing about Ana's conversations.
      const asked = slack.requests.slice(requested);
      assert.ok(asked.length > 0);
      assert.deepEqual(asked.filter((one) => one.person !== carasChat.person || one.channel === direct || one.channel === board), []);
    }
    // Through her assistant, in Acme and without a space, nothing waits for her. It's ChatGPT, as she connected Claude above.
    const assistant = new Assistant(homing.url, assistants.chatgpt);
    await assistant.connect(cara.browser);
    const carasClaude = await assistant.open();
    for (const input of [{ request: 'What is waiting for me?', space: `space:${anas.space}` }, { request: 'What is waiting for me?' }]) {
      const text = (await carasClaude.call('context', input)).text;
      const section = text.slice(text.indexOf('## Waiting for the user')).split('\n\n## ')[0];
      assert.equal(section, '## Waiting for the user\nNothing waits for the user now.', JSON.stringify(input));
      assert.doesNotMatch(text, /Dan at Acme|NOK 900|acme-board|overdue|\d+ unread/);
    }
    await carasClaude.close();
  });
});

describe('through a list by where', () => {
  // Ana connected her work mailbox in Acme, only for her. Cara, her colleague, opens Acme; Ben works
  // for Beta. Neither has a mailbox. Each asks for "the inbox", and for Ana's by its place, a folder
  // of hers, words and days, through Homing, with row-level security off too, and through their
  // assistants: neither learns anything of Ana's inbox, and Microsoft is asked nothing for them.
  let microsoft: MicrosoftStandIn;
  let homing: Homing;
  let ana: Member, ben: Member, cara: Member;
  let acmeSpace: string;
  let anas: { address: string; mailbox: string; offer: string };

  before(async () => {
    microsoft = await new MicrosoftStandIn().start();
    homing = await startServer(db, { port: 0, host: '127.0.0.1', authDatabase: inTestDatabase(authDatabaseUrl), microsoft: microsoft.settings(), ...testAssistants });
    [ana, ben, cara] = [await member(homing.url, 'Ana'), await member(homing.url, 'Ben'), await member(homing.url, 'Cara')];
    acmeSpace = await as({ ...ana, direct: true }, async (s) => {
      const space = await createSpace(s, { name: 'Acme' });
      await addMember(s, space, cara.id);
      return space;
    });
    await as({ ...ben, direct: true }, (s) => createSpace(s, { name: 'Beta' }));
    const account = { tenant: '7d2b1c9e-0000-4000-8000-0000000ac3e0', oid: crypto.randomUUID(), address: `ana.${crypto.randomUUID().slice(0, 8)}@acme.test`, name: 'Ana Berg' };
    const started = await startConnecting(ana, 'microsoft-365', acmeSpace);
    const callback = new URL(microsoft.signIn(started.body.url as string, account));
    assert.equal((await ana.browser.fetch(callback.pathname + callback.search)).headers.get('location'), `/spaces/${acmeSpace}/connections?connection=connected`);
    const [{ mailbox }] = await admin<{ mailbox: string }[]>`select p.id as mailbox from places p join connections c on c.id = p.connection_id where c.person_id = ${ana.id} and p.kind = 'mailbox'`;
    const offer = microsoft.deliver(account, { from: { name: 'Gunnar Lie', address: 'gunnar@northwind.test' }, to: [{ name: account.name, address: account.address }], subject: 'Acme offer for phase 2', html: '<p>Acme pays NOK 900.</p>', at: new Date(Date.now() - 60 * 60_000) });
    microsoft.deliver(account, { from: { name: 'Gunnar Lie', address: 'gunnar@northwind.test' }, subject: 'Acme kickoff', html: '<p>Kickoff.</p>', at: new Date(Date.now() - 2 * 60 * 60_000), folder: 'Clients/Acme' });
    anas = { address: account.address, mailbox, offer };
  });

  after(async () => {
    await homing.close();
    await microsoft.close();
  });

  const broker = (sql: typeof db) => ({ sql, vault: vault(developmentSecret), connectors: connectorsFor({ microsoft: microsoft.settings() }) });

  test('nobody lists someone else’s inbox by where, through Homing, with or without row-level security', async () => {
    // Ana's mailbox as she has it, which only she may list.
    const [hers] = await as({ person: ana.id, agent: 'Claude' }, (s) => placesFor(s, undefined, anas.mailbox));
    assert.equal(hers?.place, anas.mailbox);
    for (const intruder of [cara, ben]) {
      for (const sql of [db, admin]) {
        const principal = { person: intruder.id, agent: 'Claude', clientId: 'claude' };
        const asked = microsoft.asked.graph;
        // Only the person's own places answer a list by where: everywhere, in Acme, and by the place's own id.
        const places = await as(principal, async (s) => [...(await placesFor(s)), ...(await placesFor(s, acmeSpace)), ...(await placesFor(s, undefined, anas.mailbox))], sql);
        assert.deepEqual(places, []);
        assert.deepEqual(await searchWhere(broker(sql), principal, places, 'inbox', { until: new Date() }, { most: 100 }), []);
        // Even handed Ana's own place, Homing lists nothing of it for them, by a part, a folder, words or days.
        for (const [where, window, words] of [['inbox', { until: new Date() }], ['Clients/Acme', { until: new Date() }, 'kickoff'], ['inbox', { from: new Date(Date.now() - 86_400_000), until: new Date() }]] as const) {
          assert.deepEqual(await searchWhere(broker(sql), principal, [hers], where, window, { words, most: 100 }), [], where);
        }
        assert.equal(microsoft.asked.graph, asked);
        assert.equal((await admin`select from connection_uses where place_id = ${anas.mailbox} and private_to = ${intruder.id}`).length, 0);
      }
    }
  });

  test('nor through their assistants, which learn nothing of Ana’s inbox, and Microsoft is asked nothing for them', async () => {
    // Ana's own assistant lists it.
    const own = new Assistant(homing.url);
    await own.connect(ana.browser);
    const hers = await own.open();
    assert.ok((await hers.call('search', { in: 'inbox' })).text.includes(anas.offer));
    await hers.close();
    for (const intruder of [cara, ben]) {
      const assistant = new Assistant(homing.url);
      await assistant.connect(intruder.browser);
      const theirs = await assistant.open();
      const asked = microsoft.asked.graph;
      const none = 'The user has no mailbox connected to Homing that this search reaches.';
      for (const input of [{ in: 'inbox' }, { in: 'inbox', space: `space:${acmeSpace}` }, { in: 'Clients/Acme', query: 'kickoff' }, { in: 'inbox', from: new Date().toISOString().slice(0, 10) }]) {
        const found = await theirs.call('search', input);
        assert.equal(found.text.split('\n\n').at(-1), none, JSON.stringify(input));
        for (const hers of [anas.address, anas.mailbox, anas.offer, 'Acme offer', 'Acme kickoff', 'Gunnar']) assert.ok(!found.text.includes(hers), `${hers}\n${found.text}`);
      }
      assert.deepEqual(await theirs.call('search', { in: 'inbox', place: `place:${anas.mailbox}` }), await theirs.call('search', { in: 'inbox', place: `place:${crypto.randomUUID()}` }));
      assert.equal(microsoft.asked.graph, asked, 'Microsoft wasn’t asked anything');
      await theirs.close();
    }
  });
});

describe('through a Google mailbox', () => {
  // Ana connected her work Gmail in Acme, only for her; Cara, her colleague, opens Acme, and Ben
  // works for Beta, where he connected his own. Each searches Ana's mailbox, reads her email and
  // keeps its attachment, by her place and her email's reference, through Homing, with row-level
  // security off too, and through their assistants: neither gets anything of Ana's mail, and Google
  // is asked nothing of Ana's mailbox for them.
  let google: GoogleStandIn;
  let homing: Homing;
  let ana: Member, ben: Member, cara: Member;
  let acmeSpace: string;
  const anasAccount = googleAccount('Ana', 'acme.test');
  let anas: { mailbox: string; offer: string };

  before(async () => {
    google = await new GoogleStandIn().start();
    homing = await startServer(db, { port: 0, host: '127.0.0.1', authDatabase: inTestDatabase(authDatabaseUrl), microsoft: null, google: google.settings(), ...testAssistants });
    [ana, ben, cara] = [await member(homing.url, 'Ana'), await member(homing.url, 'Ben'), await member(homing.url, 'Cara')];
    acmeSpace = await as({ ...ana, direct: true }, async (s) => {
      const space = await createSpace(s, { name: 'Acme' });
      await addMember(s, space, cara.id);
      return space;
    });
    const betaSpace = await as({ ...ben, direct: true }, (s) => createSpace(s, { name: 'Beta' }));
    const bensAccount = googleAccount('Ben', 'beta.test');
    for (const [who, space, account] of [[ana, acmeSpace, anasAccount], [ben, betaSpace, bensAccount]] as const) {
      const started = await startConnecting(who, 'google', space);
      const callback = new URL(google.signIn(started.body.url as string, account));
      assert.equal((await who.browser.fetch(callback.pathname + callback.search)).headers.get('location'), `/spaces/${space}/connections?connection=connected`);
    }
    const [{ mailbox }] = await admin<{ mailbox: string }[]>`select p.id as mailbox from places p join connections c on c.id = p.connection_id where c.person_id = ${ana.id} and p.kind = 'mailbox'`;
    const gunnar = { name: 'Gunnar Lie', address: 'gunnar@northwind.test' };
    const offer = google.deliver(anasAccount, { from: gunnar, to: [{ name: anasAccount.name, address: anasAccount.address }], subject: 'Acme offer for phase 2', text: 'Acme pays NOK 900.', at: new Date(Date.now() - 60 * 60_000), attachments: [{ name: 'offer.txt', content: 'Acme pays NOK 900.', type: 'text/plain' }] });
    // From someone else, as what waits in Ben's own inbox shows in his context, and nothing of Gunnar's may.
    google.deliver(bensAccount, { from: { name: 'Per Olsen', address: 'per@fabrikam.test' }, to: [{ name: bensAccount.name, address: bensAccount.address }], subject: 'Beta offer', text: 'Beta pays NOK 700.', at: new Date() });
    anas = { mailbox, offer };
  });

  after(async () => {
    await homing.close();
    await google.close();
  });

  const broker = (sql: typeof db) => ({ sql, vault: vault(developmentSecret), connectors: connectorsFor({ google: google.settings() }) });

  test('nobody searches, reads or keeps from someone else’s Gmail, through Homing, with or without row-level security', async () => {
    // Ana's mailbox as she has it, which only she may search.
    const [hers] = await as({ person: ana.id, agent: 'Claude' }, (s) => placesFor(s, undefined, anas.mailbox));
    assert.equal(hers?.place, anas.mailbox);
    for (const intruder of [cara, ben]) {
      for (const sql of [db, admin]) {
        const principal = { person: intruder.id, agent: 'Claude', clientId: 'claude' };
        const asked = google.callsOf(anasAccount).length;
        // Only the person's own places: everywhere, in Acme, and by Ana's place's own id.
        const places = await as(principal, async (s) => [...(await placesFor(s)), ...(await placesFor(s, acmeSpace)), ...(await placesFor(s, undefined, anas.mailbox))], sql);
        assert.ok(places.every((place) => place.place !== anas.mailbox));
        // Even handed Ana's own place, Homing searches nothing of it for them, reads nothing and keeps nothing.
        assert.deepEqual(await searchPlaces(broker(sql), principal, [hers], 'Acme offer'), []);
        assert.equal(await readFor(broker(sql), principal, { connector: 'google', place: anas.mailbox, id: anas.offer }), undefined);
        assert.equal(await fileFor(broker(sql), principal, { connector: 'google', place: anas.mailbox, id: anas.offer }, 'offer.txt', 1_048_576), undefined);
        assert.equal(google.callsOf(anasAccount).length, asked);
        assert.equal((await admin`select from connection_uses where place_id = ${anas.mailbox} and private_to = ${intruder.id}`).length, 0);
      }
    }
  });

  test('nor through their assistants, which learn nothing of Ana’s mail, and Google is asked nothing of it for them', async () => {
    const own = new Assistant(homing.url);
    await own.connect(ana.browser);
    const hers = await own.open();
    const reference = `google:${anas.mailbox}:${anas.offer}`;
    assert.ok((await hers.call('search', { query: 'Acme offer' })).text.includes(reference));
    await hers.close();
    for (const intruder of [cara, ben]) {
      const assistant = new Assistant(homing.url);
      await assistant.connect(intruder.browser);
      const theirs = await assistant.open();
      const asked = google.callsOf(anasAccount).length;
      const elsewhere = `google:${crypto.randomUUID()}:${anas.offer}`;
      const found = await theirs.call('search', { query: 'Acme offer' });
      const keep = (email: string) => theirs.call('act', { action: 'document.keep', input: { email, attachment: 'offer.txt', space: `space:${acmeSpace}` } });
      assert.deepEqual(await theirs.call('read', { ref: reference }), await theirs.call('read', { ref: elsewhere }));
      assert.deepEqual(await keep(reference), await keep(elsewhere));
      const context = await theirs.call('context', { request: 'Acme offer' });
      for (const said of [found.text, context.text, (await theirs.call('read', { ref: reference })).text]) {
        for (const what of [anasAccount.address, anas.mailbox, anas.offer, 'NOK 900', 'Gunnar']) assert.ok(!said.includes(what), `${what}\n${said}`);
      }
      assert.equal(google.callsOf(anasAccount).length, asked, 'Google wasn’t asked anything of Ana’s mailbox');
      await theirs.close();
    }
  });
});

describe('through what waits', () => {
  // Ana connected her work mailbox and calendar in Acme, only for her. A task of her own is due
  // yesterday there, a shared one there is given to her for today, and a rule her assistant proposed
  // waits for her. Her inbox has an email and her calendar a meeting today and an invitation. Cara,
  // her colleague, opens Acme and sees the shared task; Ben works for Beta. Neither has a place. What
  // waits for each of them, through Homing, with row-level security off too, and through their
  // assistants, holds nothing of Ana's, and Microsoft is asked nothing for them.
  let microsoft: MicrosoftStandIn;
  let homing: Homing;
  let ana: Member, ben: Member, cara: Member;
  let acmeSpace: string;
  let anas: { address: string; places: string[]; tasks: string[]; proposal: string; said: string[] };
  const now = new Date();
  const day = { now, today: now.toISOString().slice(0, 10), dayEnds: new Date(Date.parse(now.toISOString().slice(0, 10)) + 86_400_000) };

  before(async () => {
    microsoft = await new MicrosoftStandIn().start();
    homing = await startServer(db, { port: 0, host: '127.0.0.1', authDatabase: inTestDatabase(authDatabaseUrl), microsoft: microsoft.settings(), ...testAssistants });
    [ana, ben, cara] = [await member(homing.url, 'Ana'), await member(homing.url, 'Ben'), await member(homing.url, 'Cara')];
    acmeSpace = await as({ ...ana, direct: true }, async (s) => {
      const space = await createSpace(s, { name: 'Acme' });
      await addMember(s, space, cara.id);
      return space;
    });
    await as({ ...ben, direct: true }, (s) => createSpace(s, { name: 'Beta' }));
    const account = { tenant: '7d2b1c9e-0000-4000-8000-0000000ac3e0', oid: crypto.randomUUID(), address: `ana.${crypto.randomUUID().slice(0, 8)}@acme.test`, name: 'Ana Berg' };
    for (const body of [{}, { act: true }]) {
      const [connection] = await admin<{ id: string }[]>`select id from connections where person_id = ${ana.id} and revoked_at is null`;
      const started = await startConnecting(ana, 'microsoft-365', acmeSpace, connection ? { ...body, again: connection.id } : body);
      const callback = new URL(microsoft.signIn(started.body.url as string, account));
      await ana.browser.fetch(callback.pathname + callback.search);
    }
    const places = (await admin<{ id: string }[]>`select p.id from places p join connections c on c.id = p.connection_id where c.person_id = ${ana.id} order by p.kind`).map((place) => place.id);
    assert.equal(places.length, 2);
    const me = { name: account.name, address: account.address };
    const gunnar = { name: 'Gunnar Lie', address: 'gunnar@northwind.test' };
    microsoft.deliver(account, { from: gunnar, to: [me], subject: 'Acme offer for phase 2', html: '<p>Acme pays NOK 900.</p>', at: new Date(now.getTime() - 60 * 60_000) });
    microsoft.schedule(account, { subject: 'Acme board meeting', start: new Date(now.getTime() - 10 * 60_000), end: new Date(now.getTime() + 20 * 60_000), organizer: me });
    microsoft.schedule(account, { subject: 'Acme steering group', start: new Date(now.getTime() + 2 * 86_400_000), end: new Date(now.getTime() + 2 * 86_400_000 + 3_600_000), organizer: gunnar, attendees: [{ ...me, answer: 'none' }], answer: 'notResponded' });
    const yesterday = new Date(Date.parse(day.today) - 86_400_000).toISOString().slice(0, 10);
    const own = await as({ person: ana.id, agent: 'Claude' }, (s) => addTask(s, { spaceId: acmeSpace, title: 'Renew the Acme contract', due: yesterday }));
    const given = await as({ person: ana.id, direct: true }, (s) => addTask(s, { spaceId: acmeSpace, title: 'Book the Acme kickoff room', due: day.today, assignee: ana.id, shared: true }));
    const proposal = await as({ person: ana.id, agent: 'Claude' }, (s) => proposeRule(s, { action: 'add rule', spaceId: acmeSpace, kind: 'preference', text: 'Write Acme reports in Norwegian' }));
    anas = {
      address: account.address,
      places,
      tasks: [own.id, given.id],
      proposal: proposal.id,
      said: ['Renew the Acme contract', 'Book the Acme kickoff room', 'Acme offer', 'Gunnar', 'Acme board meeting', 'Acme steering group', account.address, 'Mailbox', 'Calendar', 'Tasks:', 'Decisions:', 'email', 'event', 'invitation', own.id, given.id, proposal.id, ...places],
    };
  });

  after(async () => {
    await homing.close();
    await microsoft.close();
  });

  const broker = (sql: typeof db) => ({ sql, vault: vault(developmentSecret), connectors: connectorsFor({ microsoft: microsoft.settings() }) });

  test('nobody learns what waits for someone else, through Homing, with or without row-level security', async () => {
    // What waits for Ana, as she has it: her places, her two tasks and her proposal.
    const hers = { person: ana.id, agent: 'Claude', clientId: 'claude' };
    assert.deepEqual((await waitingIn(broker(db), hers, day)).map((one) => one.place.place).sort(), [...anas.places].sort());
    assert.deepEqual((await as(hers, (s) => tasksWaiting(s, day.today, 10))).tasks.map((task) => task.id).sort(), [...anas.tasks].sort());
    assert.deepEqual((await as(hers, waitingFor)).map((one) => one.id), [anas.proposal]);
    for (const intruder of [cara, ben]) {
      for (const sql of [db, admin]) {
        const principal = { person: intruder.id, agent: 'Claude', clientId: 'claude' };
        const asked = microsoft.asked.graph;
        // Only the person's own places are asked: none of Ana's is among theirs, everywhere or in Acme.
        assert.deepEqual(await as(principal, async (s) => [...(await placesFor(s)), ...(await placesFor(s, acmeSpace))], sql), []);
        assert.deepEqual(await waitingIn(broker(sql), principal, day), []);
        assert.equal(microsoft.asked.graph, asked, 'Microsoft wasn’t asked anything');
        assert.equal((await admin`select from connection_uses where private_to = ${intruder.id}`).length, 0);
        // Not her tasks, not even the shared one Cara can see in Acme, since it's given to Ana, and not her proposal.
        assert.deepEqual(await as(principal, (s) => tasksWaiting(s, day.today, 10), sql), { tasks: [], count: 0 });
        assert.deepEqual(await as(principal, waitingFor, sql), []);
      }
    }
  });

  test('nor through their assistants: what waits for Cara in Acme, and for Ben, has none of Ana’s titles, subjects or counts', async () => {
    const own = new Assistant(homing.url);
    await own.connect(ana.browser);
    const hers = await own.open();
    const section = (text: string) => text.slice(text.indexOf('## Waiting for the user')).split('\n\n## ')[0];
    const herSection = section((await hers.call('context', { request: 'What is waiting for me?', space: `space:${acmeSpace}` })).text);
    for (const one of ['Renew the Acme contract', 'Book the Acme kickoff room', '"Acme offer for phase 2"', '"Acme board meeting"', '"Acme steering group"']) assert.ok(herSection.includes(one), `${one}\n${herSection}`);
    await hers.close();
    for (const intruder of [cara, ben]) {
      const assistant = new Assistant(homing.url);
      await assistant.connect(intruder.browser);
      const theirs = await assistant.open();
      const asked = microsoft.asked.graph;
      for (const input of [{ request: 'What is waiting for me?' }, ...(intruder === cara ? [{ request: 'What is waiting for me?', space: `space:${acmeSpace}` }] : [])]) {
        const answer = await theirs.call('context', input);
        assert.equal(section(answer.text), '## Waiting for the user\nNothing waits for the user now.', JSON.stringify(input));
        // Cara sees the shared task in Acme's own tasks, but it's Ana's to do, so it isn't among what waits for her.
        for (const said of anas.said) assert.ok(!section(answer.text).includes(said), `${said}\n${answer.text}`);
      }
      assert.equal(microsoft.asked.graph, asked, 'Microsoft wasn’t asked anything');
      await theirs.close();
    }
  });
});

describe('a message to send through a chat', () => {
  // Ana let Homing act for her in Slack, and her assistant writes a reply to Cara's message in
  // acme-launch, which waits for Ana, and then she sends it. Cara, in Acme and in the same channel,
  // with her own Slack connected in Acme, and Ben, at Beta, see nothing of it before, meanwhile or
  // after, through their assistants, the app or the database, and nobody but Ana sends it. Once it's
  // sent, it's in Slack, where Cara's own search finds it, as Slack itself shows it to her.
  let slack: SlackStandIn;
  let homing: Homing;
  let ana: Member, cara: Member, ben: Member;
  let acme: string, beta: string;
  let anas: { connection: string; place: string };
  let caras: { connection: string; place: string };
  let channel: string, review: string;
  let inSlack: { ana: SlackPerson; cara: SlackPerson };

  /** Someone sets up Slack for the workspace in a space and connects their account, letting Homing act for them if told. */
  const connectSlack = async (who: Member, space: string, person: SlackPerson, act: boolean) => {
    const { url } = await setUpSlack(slack, who.browser, space, person.workspace);
    const back = new URL(slack.signIn(url, person));
    assert.equal((await who.browser.fetch(back.pathname + back.search)).headers.get('location'), `/spaces/${space}/connections?connection=connected`);
    const [{ connection, place }] = await admin<{ connection: string; place: string }[]>`
      select c.id as connection, p.id as place from connections c join places p on p.connection_id = c.id where c.person_id = ${who.id} and c.provider = 'slack' and c.revoked_at is null
    `;
    if (act) {
      const started = await startConnecting(who, 'slack', space, { again: connection, act: true });
      const again = new URL(slack.signIn(started.body.url as string, person));
      assert.equal((await who.browser.fetch(again.pathname + again.search)).headers.get('location'), `/connections/${connection}?connection=connected`);
    }
    return { connection, place };
  };

  before(async () => {
    slack = await new SlackStandIn().start();
    homing = await startServer(db, { port: 0, host: '127.0.0.1', authDatabase: inTestDatabase(authDatabaseUrl), slackSite: slack.url, cardClients: [assistants.claude.client_id], ...testAssistants });
    [ana, cara, ben] = [await member(homing.url, 'Ana'), await member(homing.url, 'Cara'), await member(homing.url, 'Ben')];
    acme = await as({ ...ana, direct: true }, (s) => createSpace(s, { name: 'Acme' }));
    await as({ ...ana, direct: true }, (s) => addMember(s, acme, cara.id));
    beta = await as({ ...ben, direct: true }, (s) => createSpace(s, { name: 'Beta' }));
    const workspace = slack.workspace('acme-send');
    const people = { ana: slack.person(workspace, 'Ana Berg'), cara: slack.person(workspace, 'Cara Lund') };
    inSlack = people;
    channel = slack.channel(workspace, 'acme-launch', [people.ana, people.cara], { private: true });
    review = slack.post(channel, { user: people.cara, text: 'Review moved to Thursday.' });
    anas = await connectSlack(ana, acme, people.ana, true);
    caras = await connectSlack(cara, acme, people.cara, false);
    // Cara's search asks her Slack each time, more often than Slack's ten a minute: Slack always answers here, so its silence never hides a difference.
    slack.limits[searchMethod] = 1000;
  });

  after(async () => {
    await homing.close();
    await slack.close();
  });

  /**
   * Ana reads her message by its id, and while it waits finds it by its words and among what waits,
   * through Homing, with row-level security on and off; Cara and Ben, and their assistants, find none
   * of it, ever.
   */
  const onlyAnas = async (id: string, waits: boolean) => {
    for (const sql of [db, admin]) {
      const hers = { person: ana.id, agent: 'Claude', clientId: 'claude' };
      assert.equal((await as(hers, (s) => readProposal(s, id), sql))?.id, id);
      assert.deepEqual((await as(hers, (s) => searchProposals(s, 'Thursday works'), sql)).map((one) => one.id), waits ? [id] : []);
      assert.deepEqual((await as(hers, waitingFor, sql)).map((one) => one.id), waits ? [id] : []);
      assert.deepEqual((await as(hers, (s) => openProposals(s, acme), sql)).map((one) => one.id), waits ? [id] : []);
      for (const who of [cara, ben]) {
        for (const principal of [{ person: who.id }, { person: who.id, agent: 'Claude', clientId: 'claude' }]) {
          const said = `${who === cara ? 'Cara' : 'Ben'}${principal.agent ? '’s assistant' : ''}, ${sql === admin ? 'without' : 'with'} row-level security`;
          assert.equal(await as(principal, (s) => readProposal(s, id), sql), undefined, said);
          assert.deepEqual([...(await as(principal, (s) => searchProposals(s, 'Thursday works'), sql))], [], said);
          assert.deepEqual([...(await as(principal, waitingFor, sql))], [], said);
          assert.deepEqual([...(await as(principal, (s) => openProposals(s, who === cara ? acme : beta), sql))], [], said);
        }
      }
    }
  };

  // Each person's assistant, connected once, as allowing one again ends its earlier sign-in.
  const signedIn = new Map<string, Assistant>();
  const open = async (who: Member) => {
    if (!signedIn.has(who.id)) {
      const assistant = new Assistant(homing.url, assistants.claude);
      await assistant.connect(who.browser);
      signedIn.set(who.id, assistant);
    }
    return signedIn.get(who.id)!.open();
  };
  type Session = Awaited<ReturnType<typeof open>>;

  /** What Cara and Ben get from `context`, `search`, Home, Connections and the space. */
  const answersOf = async (who: Member, space: string, assistant: Session) => [
    (await assistant.call('context', { request: 'What did Ana tell Cara about Thursday?', space: `space:${space}` })).text,
    (await assistant.call('search', { query: 'Thursday works' })).text,
    ...(await Promise.all(['/api/waiting', '/api/connections', `/api/spaces/${space}/connections`, `/api/spaces/${space}`].map(async (path) => (await who.browser.fetch(path)).text()))),
  ];

  /**
   * Cara's and Ben's answers, with what Cara's search found live in her own Slack apart: Homing's
   * answers, and the lines of the messages her Slack found, newest first. Slack answered, every time.
   */
  const apart = ([carasAnswers, bensAnswers]: string[][]) => {
    const search = carasAnswers[1];
    const at = search.search(/\n\n(## Messages in|Nothing in) the user's chat acme-send\.slack\.com/);
    assert.ok(at > 0, search);
    const chat = search.slice(at + 2).split('\n');
    return { answers: [[carasAnswers[0], search.slice(0, at), ...carasAnswers.slice(2)], bensAnswers], chat: chat.filter((line) => line.startsWith('- ')) };
  };
  type Apart = ReturnType<typeof apart>;

  /**
   * Once Ana's message is in Slack, Homing's answers to Cara and Ben are as before, and Cara's Slack
   * finds one message more, the newest, as Slack shows it to her: Ana's, where it went, with the text
   * that went, by the reference of the message Slack keeps.
   */
  const sentShows = (now: Apart, before: Apart, conversation: string, where: string, text: string) => {
    assert.deepEqual(now.answers, before.answers);
    const posted = slack.messagesIn(conversation).at(-1)!;
    assert.deepEqual([posted.user, posted.text], [inSlack.ana.id, text]);
    const thread = typeof posted.thread_ts === 'string' && posted.thread_ts !== posted.ts ? `${posted.thread_ts}/` : '';
    assert.match(now.chat[0] ?? '', /^- \d{4}-\d\d-\d\d \d\d:\d\d, /);
    assert.equal(now.chat[0].replace(/^- [^,]+, /, ''), `"Ana Berg" in ${where}: "${text}" (slack:${caras.place}:${conversation}/${thread}${posted.ts})`);
    assert.deepEqual(now.chat.slice(1), before.chat);
  };

  test('Cara and Ben get the same answers before Ana’s message, while it waits and after she sends it, and nobody but Ana sends it', async () => {
    const [claude, carasClaude, bensClaude] = [await open(ana), await open(cara), await open(ben)];
    const answers = async () => apart([await answersOf(cara, acme, carasClaude), await answersOf(ben, beta, bensClaude)]);
    const before = await answers();

    const proposed = await claude.call('act', { action: 'message.send', input: { to: `slack:${anas.place}:${channel}/${review}`, text: 'Thursday works for me.' } });
    const id = /proposal:([0-9a-f-]{36})/.exec(proposed.text)![1];
    assert.deepEqual(await answers(), before);
    await onlyAnas(id, true);

    // Neither reads, decides or withdraws it by its id, through their assistant or the app, any more than one that doesn't exist.
    const nobody = crypto.randomUUID();
    for (const [who, theirs] of [[cara, carasClaude], [ben, bensClaude]] as const) {
      assert.deepEqual(await theirs.call('read', { ref: `proposal:${id}` }), await theirs.call('read', { ref: `proposal:${nobody}` }));
      const withdrawn = await theirs.call('act', { action: 'proposal.withdraw', input: { proposal: `proposal:${id}` } });
      assert.deepEqual(withdrawn, await theirs.call('act', { action: 'proposal.withdraw', input: { proposal: `proposal:${nobody}` } }));
      for (const path of [`/api/proposals/${id}`, `/api/proposals/${id}/decide`]) {
        const tried = await who.browser.json(path, path.endsWith('decide') ? { approve: true } : undefined);
        const none = await who.browser.json(path.replace(id, nobody), path.endsWith('decide') ? { approve: true } : undefined);
        assert.deepEqual([tried.status, tried.body], [none.status, none.body], path);
      }
      // homing_app, as them or their assistant, selects no row of it.
      for (const principal of [{ person: who.id }, { person: who.id, agent: 'Claude' }]) {
        assert.deepEqual([...(await as(principal, (s) => s.tx`select id from proposals where id = ${id}`))], []);
      }
    }
    // Cara's assistant can't propose a message from Ana's chat, though it's in Acme, where Cara is.
    const held = (await admin<{ change: { message: object } }[]>`select change from proposals where id = ${id}`)[0].change.message;
    await assert.rejects(as({ person: cara.id, agent: 'Claude' }, (s) => proposeSend(s, { spaceId: acme, placeId: anas.place, message: held as never })), { message: "that place isn't yours in this space" });
    // Nor does Ana's own assistant approve it, or mark it sending, past the card.
    await assert.rejects(as({ person: ana.id, agent: 'Claude' }, (s) => s.tx`update proposals set state = 'approved', outcome = 'sending' where id = ${id}`), refused);
    assert.equal((await admin<{ state: string }[]>`select state from proposals where id = ${id}`)[0].state, 'open');
    assert.equal(slack.asked['chat.postMessage'] ?? 0, 0);

    // Ana sends it, on her own page, once.
    const page = await ana.browser.json(`/api/proposals/${id}`);
    const sent = await ana.browser.json(`/api/proposals/${id}/decide`, { approve: true, shown: page.body.proposal.send.shown });
    assert.equal(sent.status, 200, JSON.stringify(sent.body));
    assert.equal(slack.asked['chat.postMessage'], 1);
    sentShows(await answers(), before, channel, '"acme-launch"', 'Thursday works for me.');
    await onlyAnas(id, false);
  });

  test('Cara and Ben learn nothing of Ana’s message ending, or of what Cara wrote there since, and neither can end it', async () => {
    const [claude, carasClaude, bensClaude] = [await open(ana), await open(cara), await open(ben)];
    const answers = async () => apart([await answersOf(cara, acme, carasClaude), await answersOf(ben, beta, bensClaude)]);
    const before = await answers();

    const proposed = await claude.call('act', { action: 'message.send', input: { to: `slack:${anas.place}:${channel}/${review}`, text: 'Thursday works, again.' } });
    const id = /proposal:([0-9a-f-]{36})/.exec(proposed.text)![1];
    // Cara writes in the thread: Ana's card says so, and Cara's and Ben's answers don't change.
    slack.post(channel, { user: inSlack.cara, text: 'Thursday it is.', thread: review });
    const card = (await ana.browser.json(`/api/proposals/${id}`)).body.proposal;
    assert.equal(card.send.since.count, 1);
    assert.deepEqual(await answers(), before);
    // Neither ends it, through their assistant or as themselves: with row-level security no row of it is theirs to change, and
    // without it, only Homing, for Ana, ends it.
    for (const who of [cara, ben]) {
      for (const principal of [{ person: who.id }, { person: who.id, agent: 'Claude' }]) {
        const takeOver = (sql: typeof db) => as(principal, (s) => s.tx`update proposals set state = 'taken over', draft = 'sent' where id = ${id}`, sql);
        assert.equal((await takeOver(db)).count, 0);
        await assert.rejects(takeOver(admin), refused);
      }
    }
    assert.equal((await admin<{ state: string }[]>`select state from proposals where id = ${id}`)[0].state, 'open');
    // Ana writes there herself: her own look ends it, and Cara's and Ben's answers still don't change.
    slack.post(channel, { user: inSlack.ana, text: 'Done it myself.', thread: review });
    assert.equal((await ana.browser.json(`/api/proposals/${id}`)).body.proposal.state, 'taken over');
    assert.deepEqual(await answers(), before);
    await onlyAnas(id, false);
  });

  test('Cara and Ben learn nothing of Ana’s message replaced, or of the text she changed it to, and neither can change or replace it', async () => {
    const [claude, carasClaude, bensClaude] = [await open(ana), await open(cara), await open(ben)];
    const answers = async () => apart([await answersOf(cara, acme, carasClaude), await answersOf(ben, beta, bensClaude)]);
    const before = await answers();

    const first = /proposal:([0-9a-f-]{36})/.exec((await claude.call('act', { action: 'message.send', input: { to: `slack:${anas.place}:${channel}/${review}`, text: 'Thursday works, first.' } })).text)![1];
    const id = /proposal:([0-9a-f-]{36})/.exec((await claude.call('act', { action: 'message.send', input: { to: `slack:${anas.place}:${channel}/${review}`, text: 'Thursday works, second.' } })).text)![1];
    assert.equal((await admin<{ replacedBy: string }[]>`select replaced_by from proposals where id = ${first}`)[0].replacedBy, id);
    assert.deepEqual(await answers(), before);
    await onlyAnas(id, true);
    // Neither changes what it says nor replaces it, through their assistant or as themselves: with row-level security no row of
    // it is theirs, and without it, the triggers refuse them.
    for (const who of [cara, ben]) {
      for (const principal of [{ person: who.id }, { person: who.id, direct: true as const }, { person: who.id, agent: 'Claude' }]) {
        const change = (sql: typeof db) => as(principal, (s) => s.tx`update proposals set revised = 'Not Thursday.' where id = ${id}`, sql);
        const replace = (sql: typeof db) => as(principal, (s) => s.tx`update proposals set state = 'withdrawn', replaced_by = ${first} where id = ${id}`, sql);
        assert.equal((await change(db)).count, 0);
        assert.equal((await replace(db)).count, 0);
        await assert.rejects(change(admin), refused);
        await assert.rejects(replace(admin), refused);
      }
    }
    // Ana changes it on her own page, and sends it once.
    const page = await ana.browser.json(`/api/proposals/${id}`);
    const sent = await ana.browser.json(`/api/proposals/${id}/decide`, { approve: true, shown: page.body.proposal.send.shown, text: 'Thursday works, as Ana wrote it.' });
    assert.equal(sent.status, 200, JSON.stringify(sent.body));
    assert.equal(sent.body.proposal.send.revised, 'Thursday works, as Ana wrote it.');
    // Only the text that went is in Slack: what her assistant wrote, first and second, never is.
    sentShows(await answers(), before, channel, '"acme-launch"', 'Thursday works, as Ana wrote it.');
    await onlyAnas(id, false);
    for (const who of [cara, ben]) assert.equal((await who.browser.json(`/api/proposals/${id}`)).status, 404);
  });

  test('Cara and Ben get the same answers before Ana’s message to Cara by her name starts a direct message, while it waits and after she sends it', async () => {
    const [claude, carasClaude, bensClaude] = [await open(ana), await open(cara), await open(ben)];
    const answersOf = async (who: Member, space: string, assistant: typeof claude) => [
      (await assistant.call('context', { request: 'What did Ana write to Cara?', space: `space:${space}` })).text,
      (await assistant.call('search', { query: 'Thursday works' })).text,
      ...(await Promise.all(['/api/waiting', '/api/connections', `/api/spaces/${space}/connections`, `/api/spaces/${space}`].map(async (path) => (await who.browser.fetch(path)).text()))),
    ];
    const answers = async () => apart([await answersOf(cara, acme, carasClaude), await answersOf(ben, beta, bensClaude)]);
    const before = await answers();
    const opened = slack.asked['conversations.open'] ?? 0;

    const proposed = await claude.call('act', { action: 'message.send', input: { to: 'Cara Lund', text: 'Thursday works, between us.' } });
    const id = /proposal:([0-9a-f-]{36})/.exec(proposed.text)![1];
    assert.deepEqual(await answers(), before);
    await onlyAnas(id, true);
    for (const [who, theirs] of [[cara, carasClaude], [ben, bensClaude]] as const) {
      assert.deepEqual(await theirs.call('read', { ref: `proposal:${id}` }), await theirs.call('read', { ref: `proposal:${crypto.randomUUID()}` }));
      const tried = await who.browser.json(`/api/proposals/${id}`);
      assert.equal(tried.status, 404);
    }
    assert.equal(slack.asked['conversations.open'] ?? 0, opened);
    // Cara's assistant can't propose Ana's message to her from Ana's chat, nor Ana's own assistant approve it past the card.
    const held = (await admin<{ change: { message: object } }[]>`select change from proposals where id = ${id}`)[0].change.message;
    await assert.rejects(as({ person: cara.id, agent: 'Claude' }, (s) => proposeSend(s, { spaceId: acme, placeId: anas.place, message: held as never })), { message: "that place isn't yours in this space" });
    await assert.rejects(as({ person: ana.id, agent: 'Claude' }, (s) => s.tx`update proposals set state = 'approved', outcome = 'sending' where id = ${id}`), refused);

    const page = await ana.browser.json(`/api/proposals/${id}`);
    const sent = await ana.browser.json(`/api/proposals/${id}/decide`, { approve: true, shown: page.body.proposal.send.shown });
    assert.equal(sent.status, 200, JSON.stringify(sent.body));
    assert.equal(slack.asked['conversations.open'], opened + 1);
    // Ana's message is now a direct message in Cara's own Slack, which Slack marks unread for her, so her own chat says so, as
    // Slack shows her, from her own connection. Once she reads it in Slack, Homing's answers are as they were before, and her
    // own Slack finds Ana's message.
    const theirs = (await carasClaude.call('context', { request: 'What did Ana write to Cara?', space: `space:${acme}` })).text;
    assert.match(theirs, /\n- Chat acme-send\.slack\.com in Acme: 1 direct message with something unread: .+ from "Ana Berg", 1 unread\. /);
    assert.doesNotMatch(theirs, /Thursday works/);
    slack.markRead(slack.directBetween(inSlack.ana, inSlack.cara)!, inSlack.cara);
    sentShows(await answers(), before, slack.directBetween(inSlack.ana, inSlack.cara)!, 'a direct message', 'Thursday works, between us.');
    await onlyAnas(id, false);
    for (const one of [claude, carasClaude, bensClaude]) await one.close();
  });
});
