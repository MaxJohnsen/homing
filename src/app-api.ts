import { createReadStream } from 'node:fs';
import { mkdir, rm } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { pipeline } from 'node:stream/promises';
import postgres from 'postgres';
import { hiddenMessage } from './bundle.ts';
import { entryOf, needsSetUp, resolve, serversOf, type Catalog, type Entry, type Server } from './catalog.ts';
import {
  abilitiesOf,
  addressedConnections,
  ConnectionUnusable,
  ConnectRefused,
  connectionsOf,
  doneIn,
  nameBeside,
  kindOf,
  needsOf,
  placesIn,
  registrationSealedFor,
  removeFrom,
  removePlace,
  renameConnection,
  revokeConnection,
  startConnecting,
  Unanswered,
  useIn,
  type Connection,
  type Done,
  type PlaceOfConnection,
  type Starting,
} from './connections.ts';
import type { Catalog as Offered, Connector, Connectors } from './connectors.ts';
import { AccessDenied, personOf, withPrincipal, type Session } from './db.ts';
import { exportSpace } from './export.ts';
import { ImportRefused, importProgressOf, importsAgain, importSpace, preview as previewUpload, previewed, previewProgressOf, receive, turnNow, uploadTime, workFolder } from './import.ts';
import { addInclude, addRule, editRule, includesIn, includesNotOpen, IncludeRefused, removeInclude, removeRule, rulesFor, type Inclusion, type RuleKind } from './guidance.ts';
import { archivePage, createPage, gather, historyOf, importedAuthor, lastMove, linksOf, overviewLength, overviewOf, pagesIn, publicationOf, publishItem, readItem, readPage, recentChanges, search, sourcesIn, sourceView, supersedeItem, TooLong, ungather, updateItem, writeItem, writeOverview, type Imported, type PageOrder } from './knowledge.ts';
import { modelName, modelProcessingOf, modelStatement, modelUsageOfEveryone, modelUseThisMonth, monthlyLimit, setModelProcessing, setMonthlyLimit } from './model.ts';
import { publicationData, requestsSent, shortAction, waitingFor } from './proposals.ts';
import { lookAtSends } from './sending.ts';
import { setSignature, signatureData, signatureOf, suggestSignature } from './signatures.ts';
import { includable, readSkill, skillsHere } from './skills.ts';
import { catalogFor, choiceOf, choices, choosePlace, conversationsFor, covers, entryName, grants, hides, listedOf, neverReadIn, noticedNow, oneLine, placesFor, placesToChoose, quoted, settling, standingOf, toolsWith, toolSaid, withoutHidden, type Place } from './places.ts';
import { sameServer, serviceAddress, shownAddress, tooOften } from './service.ts';
import { changeNeverRead } from './reading.ts';
import { accountFinder, isEmail, setTimeZone } from './people.ts';
import { conversionOf, makeCollaborative, movedFrom } from './share-space.ts';
import { addTask, changeTask, searchTasks, shareTask, TaskRefused, tasksIn, type Task } from './tasks.ts';
import { archiveSpace, changeMember, deleteSpace, deletionOf, listSpaces, newSpace, peopleNames, placeSpace, renameSpace, SpaceRefused, spaceView, type Space } from './spaces.ts';
import { json, readJson, type App } from './web.ts';
import { documentOf, documentText, newDocumentProblem, partsOf, passagePlace, problemSaid, removedIn, searchDocuments, setDocumentRemoved, versionsOf, type Document } from './documents.ts';

const uuid = '([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})';
/**
 * Who is exporting a space right now, until it has been made, checked and sent, or given up on,
 * and who is sending an export to import.
 */
const exporting = new Set<string>();
const uploading = new Set<string>();

/** How long an export may take to make and send before it's given up on. */
const exportTimeout = 30 * 60_000;
const tooBig = 'That space holds more than one export can, so Homing didn’t make it. Export the spaces in it one at a time.';
const tooSlowToCheck = 'Homing took too long to check that the export imports again, so it didn’t hand it out. Try again in a quiet moment.';
const kinds: RuleKind[] = ['requirement', 'preference'];
const orders: PageOrder[] = ['recent', 'name', 'match'];
/** The most a saved signature's request may be: its HTML and five images of 200 KB, in base64. */
const signatureBody = 1_536 * 1024;

/**
 * The endpoints of the app's own screens: spaces, exporting and importing them, what's waiting, knowledge, search, guidance, and looking after Homing. Each answers only
 * with what the signed-in person can open, and the database checks the same underneath. Returns
 * whether it answered.
 */
export async function handleAppApi(app: App, req: IncomingMessage, res: ServerResponse, path: string, headers: Headers): Promise<boolean> {
  const route = routeOf(req.method ?? 'GET', path);
  if (!route) return false;
  const session = await app.auth.api.getSession({ headers });
  if (!session) {
    json(res, 401, { message: 'Sign in first.' });
    return true;
  }
  const person = session.user.id;
  // Reading as the person, and writing as the person directly, never their assistant.
  const read = <T>(fn: (s: Session) => Promise<T>) => withPrincipal(app.sql, { person }, fn);
  const write = <T>(fn: (s: Session) => Promise<T>) => withPrincipal(app.sql, { person, direct: true }, fn);
  const noSpace = { message: 'There’s no space here that you can open.' };
  const noPage = { message: 'There’s no page here that you can open.' };
  const noItem = { message: 'There’s nothing here that you can change.' };
  const noRule = { message: 'There’s no rule here that you can change.' };
  const noConnection = { message: 'There’s no connection of yours here.' };
  const looksAfter = async () =>
    (await read((s) => s.tx<{ instanceAdmin: boolean }[]>`select instance_admin from people where id = ${person}::uuid`))[0]?.instanceAdmin ?? false;

  try {
    switch (route.name) {
      case 'spaces': {
        const spaces = await read(listSpaces);
        const open = new Set(spaces.map((space) => space.id));
        json(res, 200, {
          // A space whose parent the person can't open sits at the top for them, and the parent stays unnamed.
          spaces: spaces.map(({ id, name, parentId, closed, privateTo, admin, archived }) => ({
            id,
            name,
            parentId: parentId && open.has(parentId) ? parentId : null,
            closed,
            personal: privateTo !== null && parentId === null,
            private: privateTo !== null,
            admin,
            archived,
          })),
        });
        break;
      }

      case 'create space': {
        const body = await readJson(req);
        const who = body.who === 'just me' || body.who === 'with others' ? body.who : undefined;
        if (!who) return answer(res, 400, { field: 'who', message: 'Choose who the space is for.' });
        const parent = typeof body.in === 'string' && new RegExp(`^${uuid}$`, 'i').test(body.in) ? body.in.toLowerCase() : undefined;
        if (body.in !== undefined && body.in !== null && !parent) return answer(res, 400, { field: 'in', message: 'Choose where the space goes.' });
        const space = await write((s) => newSpace(s, { name: typeof body.name === 'string' ? body.name : '', who, in: parent, closed: body.closed === true }));
        json(res, 200, { id: space.id });
        break;
      }

      case 'add member': {
        const body = await readJson(req);
        const email = typeof body.email === 'string' ? body.email.trim() : '';
        if (!isEmail(email)) return answer(res, 400, { field: 'email', message: 'Write their email address.' });
        const space = await read((s) => spaceView(s, route.id));
        if (!space) return answer(res, 404, noSpace);
        if (!space.admin || space.privateTo) return answer(res, 403, { message: space.privateTo ? 'Spaces in your personal space are only yours. To add people, share the space first, from its Settings.' : `Only ${space.name}’s admins change who’s in it.` });
        // Signed in, an admin learns whether someone uses Homing with that email.
        const account = await accountFinder(app.authPool)(email);
        if (!account) {
          return answer(res, 400, { field: 'email', message: `No one uses Homing with ${email} yet. Once they’re invited to Homing, you can add them here.` });
        }
        await write((s) => changeMember(s, route.id, account.id, body.admin === true ? 'make admin' : 'add'));
        json(res, 200, { id: account.id, name: account.name });
        break;
      }

      case 'change member': {
        const body = await readJson(req);
        const change = (['make admin', 'make member', 'remove'] as const).find((candidate) => candidate === body.change);
        if (!change) return answer(res, 400, { message: 'Choose what changes.' });
        await write((s) => changeMember(s, route.id, route.person, change));
        json(res, 200, {});
        break;
      }

      case 'conversion': {
        // What sharing a space from your personal tree would do, for you to decide.
        const conversion = await read((s) => conversionOf(s, route.id));
        if (!conversion) return answer(res, 404, noSpace);
        json(res, 200, {
          rulesLeaving: conversion.rulesLeaving.map((rule) => ({ kind: rule.kind, text: rule.body, from: rule.spaceName, elsewhere: rule.elsewhere })),
          skillsLeaving: conversion.skillsLeaving,
          places: conversion.places,
          modelOff: conversion.modelOff,
        });
        break;
      }

      case 'convert space': {
        const body = await readJson(req);
        const rules = (['keep', 'share', 'drop'] as const).find((choice) => choice === body.rules);
        if (!rules) return answer(res, 400, { message: 'Choose what becomes of the rules that stop applying.' });
        const parent = typeof body.in === 'string' && new RegExp(`^${uuid}$`, 'i').test(body.in) ? body.in.toLowerCase() : undefined;
        if (body.in !== undefined && body.in !== null && !parent) return answer(res, 400, { field: 'in', message: 'Choose where the space goes.' });
        const space = await write((s) => makeCollaborative(s, route.id, { in: parent, closed: body.closed === true, rules }));
        json(res, 200, { id: space.id });
        break;
      }

      case 'tasks': {
        const found = await read(async (s) => {
          if (!(await spaceView(s, route.id))) return undefined;
          const { open, done } = await tasksIn(s, route.id);
          const names = await peopleNames(s, [...open, ...done].flatMap((task) => [task.assignee, task.doneBy, task.writtenBy]));
          return { open, done, names };
        });
        if (!found) return answer(res, 404, noSpace);
        const shape = (task: Task) => ({
          id: task.id,
          title: task.title,
          description: task.description,
          due: task.due,
          shared: task.privateTo === null,
          // Someone the reader can't see stays unnamed, and so does their id. Someone named in an import is nobody here.
          assignee: task.assignee
            ? { id: found.names.has(task.assignee) ? task.assignee : null, name: found.names.get(task.assignee) ?? null, you: task.assignee === person }
            : task.imported?.assignee ? { id: null, name: task.imported.assignee.name, you: false, imported: true } : null,
          done: task.doneAt && {
            at: task.doneAt,
            by: task.doneBy ? { name: found.names.get(task.doneBy) ?? null, you: task.doneBy === person } : task.imported?.doneBy ? { name: task.imported.doneBy.name, you: false, imported: true } : null,
          },
          // Who kept it, and the assistant that did it for them, so a shared task says whose assistant that was.
          ...authorOf(found.names, person, task.writtenBy, task.agent, task.imported),
        });
        json(res, 200, { open: found.open.map(shape), done: found.done.map(shape) });
        break;
      }

      case 'add task': {
        const body = await readJson(req);
        if (!(await read((s) => spaceView(s, route.id)))) return answer(res, 404, noSpace);
        const task = await write((s) =>
          addTask(s, {
            spaceId: route.id,
            title: typeof body.title === 'string' ? body.title : '',
            description: typeof body.description === 'string' ? body.description : undefined,
            due: typeof body.due === 'string' && body.due ? body.due : undefined,
            assignee: typeof body.assignee === 'string' && new RegExp(`^${uuid}$`, 'i').test(body.assignee) ? body.assignee : undefined,
            shared: body.shared === true,
          }),
        );
        json(res, 200, { id: task.id });
        break;
      }

      case 'change task': {
        const body = await readJson(req);
        const changed = await write((s) =>
          changeTask(s, route.id, {
            title: typeof body.title === 'string' ? body.title : undefined,
            description: typeof body.description === 'string' || body.description === null ? (body.description as string | null) : undefined,
            due: typeof body.due === 'string' && body.due ? body.due : body.due === null || body.due === '' ? null : undefined,
            assignee: typeof body.assignee === 'string' && new RegExp(`^${uuid}$`, 'i').test(body.assignee) ? body.assignee : body.assignee === null ? null : undefined,
            done: typeof body.done === 'boolean' ? body.done : undefined,
          }),
        );
        if (!changed) return answer(res, 404, { message: 'There’s no task here that you can change.' });
        json(res, 200, { id: changed.id });
        break;
      }

      case 'share task': {
        if (!(await write((s) => shareTask(s, route.id)))) return answer(res, 404, { message: 'There’s no task of yours here to share.' });
        json(res, 200, {});
        break;
      }

      case 'archive space': {
        const body = await readJson(req);
        if (typeof body.archived !== 'boolean') return answer(res, 400, { message: 'Archive it or reopen it.' });
        const space = await write((s) => archiveSpace(s, route.id, body.archived as boolean));
        json(res, 200, { id: space.id, archived: space.archived });
        break;
      }

      case 'deletion': {
        // What deleting the space would take with it, as the person sees it, or why it can't be deleted.
        const deletion = await read((s) => deletionOf(s, route.id));
        if (!deletion) return answer(res, 404, noSpace);
        json(res, 200, deletion);
        break;
      }

      case 'delete space': {
        // Only the person, directly, and the space it was in, when they can open that one.
        const { parentId } = await write((s) => deleteSpace(s, route.id));
        json(res, 200, { parentId });
        break;
      }

      case 'rename space': {
        const body = await readJson(req);
        const space = await write((s) => renameSpace(s, route.id, typeof body.name === 'string' ? body.name : ''));
        json(res, 200, { id: space.id, name: space.name });
        break;
      }

      case 'export': {
        // One at a time for each person, and only a few at once, until the work is done, whether the person waits for it or not.
        if (exporting.has(person) || exporting.size >= 2) return answer(res, 429, { message: 'Homing is making another export right now. Try again in a moment.' });
        exporting.add(person);
        const timeout = setTimeout(() => res.destroy(), exportTimeout);
        let file: string | undefined;
        try {
          await mkdir(workFolder, { recursive: true });
          // Everything the person sees in the space, read in one snapshot as them, into a file, a space at a time, while they wait for it.
          const exported = await withPrincipal(app.sql, { person }, (s) => exportSpace(s, route.id, app.url, workFolder, { gone: () => res.destroyed }), { snapshot: true });
          if (exported === 'gone') break;
          if (exported === 'too large') return answer(res, 413, { message: tooBig });
          if (!exported) return answer(res, 404, noSpace);
          file = exported.path;
          if (res.destroyed) break;
          // Read as an import would, so it's handed out only when it imports again.
          let again: Awaited<ReturnType<typeof importsAgain>>;
          try {
            again = await importsAgain(file);
          } catch (error) {
            if (!(error instanceof ImportRefused)) throw error;
            // Something Homing holds that an import refuses, which only says what's in their own export: said to them, never handed out.
            console.error('An export that wouldn’t import again:', error.message);
            const { hidden } = error;
            if (!hidden) return answer(res, 422, { message: `Something in that space keeps it from importing again, so Homing didn’t make the export. Importing it would say: ${error.message}` });
            // Their own they write again themselves, and what's shared only an admin of its space does.
            const theirs = !hidden.shared || (await read((s) => spaceView(s, hidden.space.id)))?.admin === true;
            return answer(res, 422, { message: hiddenMessage(hidden, theirs) });
          }
          if (again === 'too large') return answer(res, 413, { message: tooBig });
          if (again === 'too slow') return answer(res, 503, { message: tooSlowToCheck });
          if (res.destroyed) break;
          res.writeHead(200, {
            'content-type': 'application/zip',
            'content-length': exported.size,
            'content-disposition': `attachment; filename="${exported.filename}"`,
            'cache-control': 'no-store',
          });
          // Sent until it's all there, or the person goes away.
          await pipeline(createReadStream(exported.path), res).catch(() => {});
        } finally {
          clearTimeout(timeout);
          exporting.delete(person);
          if (file) await rm(file, { force: true });
        }
        break;
      }

      case 'import preview': {
        // An export from Homing, as the zip itself, onto disk. Each person sends one at a time, and a few people at once.
        if (uploading.has(person) || uploading.size >= 4) return answer(res, 429, { message: 'Homing is receiving other exports right now. Try again in a moment.' });
        uploading.add(person);
        const started = Date.now();
        let upload: Awaited<ReturnType<typeof receive>>;
        try {
          upload = await receive(req);
        } finally {
          uploading.delete(person);
        }
        // Nobody to answer.
        if (upload === 'gone') return true;
        if (typeof upload === 'string') {
          res.setHeader('connection', 'close');
          if (upload === 'too large') return answer(res, 413, { message: 'That file is larger than Homing imports, 2 GB. Exports from Homing never are.' });
          if (upload === 'not kept') return answer(res, 507, { message: 'Homing couldn’t keep that file on its disk, so it can’t import it. Whoever looks after this Homing can see why in its log.' });
          return answer(res, 408, { message: 'That file took too long to arrive. Try again on a steadier connection.' });
        }
        // Read one at a time on the whole instance, since reading a big export takes a lot of memory:
        // it waits its turn, within the time an upload has, unless the person goes away.
        const left = new AbortController();
        res.once('close', () => left.abort());
        // As the worker wrote it, so nothing large is built here.
        const shown = await previewUpload(person, upload, started + uploadTime, left.signal);
        if (shown === undefined) {
          if (res.destroyed) return true;
          return answer(res, 429, { message: 'Homing was reading other exports the whole time, so it didn’t read yours. Try again later.' });
        }
        res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(shown);
        break;
      }

      case 'import': {
        // Of what the person previewed, as that file: it's never sent twice.
        const params = new URL(req.url ?? '', app.url).searchParams;
        const hash = params.get('hash') ?? '';
        if (!previewed(person, hash)) return answer(res, 400, { message: 'That isn’t the export you looked at. Choose it again to see what it brings.' });
        const { name } = await write((s) => placeSpace(s, { name: params.get('name') ?? '', who: 'with others' }));
        // Imported in the background, one at a time on the whole instance, while the app shows how far it's got.
        const giveBack = turnNow();
        if (!giveBack) return answer(res, 429, { message: 'Homing is reading another export right now. Try again in a moment.' });
        importSpace(app.sql, person, hash, name).catch(() => {}).finally(giveBack);
        json(res, 202, { importing: true });
        break;
      }

      case 'import progress':
        json(res, 200, importProgressOf(person) ?? { state: 'none' });
        break;

      case 'preview progress':
        json(res, 200, previewProgressOf(person) ?? { state: 'none' });
        break;

      case 'space': {
        const found = await read(async (s) => {
          const view = await spaceView(s, route.id);
          return view && { ...view, movedFrom: await movedFrom(s, route.id), archive: await archiveOf(s, view), modelProcessing: await modelProcessingData(s, route.id, person) };
        });
        if (!found) return answer(res, 404, noSpace);
        const { id, name, parentId, closed, privateTo, admin, path: above, reachedFromAbove, members } = found;
        json(res, 200, {
          id,
          name,
          parentId,
          closed,
          personal: privateTo !== null && parentId === null,
          private: privateTo !== null,
          admin,
          path: above,
          reachedFromAbove,
          members: members.map((member) => ({ ...member, you: member.id === person })),
          // Where it was in your personal space before you shared it, which only you can open.
          movedFrom: found.movedFrom,
          archive: found.archive,
          modelProcessing: found.modelProcessing,
          model: modelStatement(app.model),
        });
        break;
      }

      case 'model processing': {
        const body = await readJson(req);
        if (typeof body.on !== 'boolean') return answer(res, 400, { message: 'Turn model processing on or off.' });
        const space = await read((s) => spaceView(s, route.id));
        if (!space) return answer(res, 404, noSpace);
        if (!space.admin) return answer(res, 403, { message: `Only ${space.name}’s admins turn model processing on or off.` });
        await write((s) => setModelProcessing(s, route.id, body.on as boolean));
        json(res, 200, { modelProcessing: await read((s) => modelProcessingData(s, route.id, person)) });
        break;
      }

      case 'model use': {
        // The person's own use of Homing's model this month, and the limit everyone here shares, without what anyone else spent.
        const found = await read(async (s) => ({ uses: await modelUseThisMonth(s), limit: await monthlyLimit(s), spaces: await listSpaces(s) }));
        const spaces = new Map(found.spaces.map((space) => [space.id, space]));
        json(res, 200, {
          model: modelStatement(app.model),
          limit: found.limit.limit,
          pausedAt: found.limit.pausedAt,
          uses: found.uses.map((use) => ({
            purpose: use.purpose,
            model: modelName(use.model),
            calls: use.calls,
            cost: use.cost,
            underWay: use.underWay,
            // Only the spaces the person can open now are named.
            spaces: use.spaces.flatMap((id) => {
              const space = spaces.get(id);
              return space ? [{ id, name: space.privateTo !== null && space.parentId === null ? 'your personal space' : space.name }] : [];
            }),
            elsewhere: use.spaces.filter((id) => !spaces.has(id)).length,
          })),
        });
        break;
      }

      case 'model limit': {
        if (!(await looksAfter())) return answer(res, 403, { message: 'Only whoever looks after Homing sets its limit.' });
        const body = await readJson(req);
        const limit = typeof body.limit === 'number' ? body.limit : typeof body.limit === 'string' ? Number(body.limit.replace(/^\$/, '').trim() || Number.NaN) : Number.NaN;
        if (!(Number.isFinite(limit) && limit >= 0 && limit <= 1_000_000)) return answer(res, 400, { field: 'limit', message: 'Write the limit in dollars, such as 20.' });
        await write((s) => setMonthlyLimit(s, Math.round(limit * 100) / 100));
        json(res, 200, {});
        break;
      }

      case 'time zone': {
        // The time zone the person's own browser says they're in, which a search by days takes as theirs.
        const body = await readJson(req);
        const zone = typeof body.timeZone === 'string' ? body.timeZone.trim() : '';
        if (!(await write((s) => setTimeZone(s, zone)))) return answer(res, 400, { message: 'That isn’t a time zone.' });
        json(res, 200, {});
        break;
      }

      case 'waiting': {
        // Home and the list of what waits: what the person took over ends first, within a few seconds, such as an email they
        // changed in Outlook, or a message they answered in the chat themselves.
        await lookAtSends(app, person);
        const { waiting, connections } = await read(async (s) => ({ waiting: await waitingFor(s), connections: await connectionsOf(s) }));
        json(res, 200, {
          // The person's connections that need them, as Homing knows without asking anyone, for the sidebar's count and Home.
          connections: connections.filter((connection) => needsOf(app.connectors, connection)).map((connection) => yoursData(app, connection)),
          waiting: waiting.map((item) => ({
            id: item.id,
            assistant: item.agent ?? 'Your assistant',
            spaceId: item.spaceId,
            space: item.space,
            personal: item.personal,
            within: item.within,
            action: shortAction[item.action],
            kind: item.kind,
            text: item.text,
            asked: item.asked,
            member: item.member,
            included: item.included,
            changes: item.changes,
            sends: item.sends,
            where: item.where,
            service: item.service,
            // For a request: who asked, unless it's the person, and whether it's sent.
            request: item.request ? { by: item.askedBy, yours: item.yours, sent: item.sent } : null,
            createdAt: item.createdAt,
          })),
        });
        break;
      }

      case 'requests': {
        const sent = await read(requestsSent);
        json(res, 200, {
          requests: sent.map((request) => ({
            id: request.id,
            space: request.space,
            within: request.within,
            action: shortAction[request.action],
            kind: request.kind,
            text: request.text,
            included: request.included,
            state: request.state,
            requestedAt: request.requestedAt,
            emailed: request.adminsEmailed,
            admins: request.admins,
            decidedBy: request.decider,
            withdrawnBy: request.state === 'withdrawn' ? request.decidedIn : null,
          })),
        });
        break;
      }

      case 'pages': {
        const query = new URL(req.url ?? '', 'http://homing').searchParams;
        const order = orders.find((candidate) => candidate === query.get('sort'));
        const offset = Number.parseInt(query.get('offset') ?? '0', 10);
        const collection = query.get('in');
        if (collection !== null && !new RegExp(`^${uuid}$`, 'i').test(collection)) return answer(res, 404, noPage);
        const found = await read(async (s) =>
          (await spaceView(s, route.id))
            ? pagesIn(s, route.id, {
                query: query.get('q')?.slice(0, 200) ?? undefined,
                type: query.get('type') || undefined,
                order,
                offset: clamp(offset),
                collections: query.get('collections') === '1',
                in: collection ?? undefined,
                archived: query.get('archived') === '1',
                countArchived: true,
              })
            : undefined,
        );
        if (!found) return answer(res, 404, noSpace);
        json(res, 200, found);
        break;
      }

      case 'page': {
        const found = await read(async (s) => {
          const page = await readPage(s, route.id);
          // Guidance and skills open as rules and skills, never as knowledge.
          if (!page || page.type === 'guidance' || page.type === 'skill' || page.type === 'overview') return undefined;
          const space = await spaceView(s, page.spaceId);
          if (!space) return undefined;
          const history = await historyOf(s, page.items.map((item) => item.id));
          const names = await peopleNames(s, [...[...page.items, ...history].map((entry) => entry.writtenBy), ...page.items.map((item) => item.publishedBy), page.archived?.by ?? null]);
          const links = await linksOf(s, page.id);
          const { total: gathers } = await pagesIn(s, page.spaceId, { in: page.id, limit: 1 });
          // Where the reader moved it from, which only they see, or that that space has since been deleted.
          const move = await lastMove(s, page.id);
          const from = move && (await listSpaces(s)).find((other) => other.id === move.movedFrom);
          const moved = move && {
            from: from ? { id: from.id, name: from.name, personal: from.privateTo !== null && from.parentId === null } : null,
            deleted: move.movedFrom === null,
            agent: move.agent,
            at: move.at,
          };
          return { page, space, history, names, links, gathers, moved };
        });
        if (!found) return answer(res, 404, noPage);
        const { page, space, history, names, links, gathers, moved } = found;
        const by = (writtenBy: string | null) => authorOf(names, person, writtenBy, null, null).by;
        json(res, 200, {
          id: page.id,
          title: page.title,
          type: page.type,
          shared: page.shared,
          updatedAt: page.updatedAt,
          // How many pages it gathers, the collections it's in, and the pages that mention it, as the reader sees them.
          gathers,
          collections: links.collections,
          mentionedOn: links.mentionedOn,
          // When it was archived and by whom, unless that's someone the reader doesn't share a space with.
          // Archived by someone else before the reader could see the page, since then, by nobody named.
          archived: page.archived && { at: page.archived.at, by: by(page.archived.by), since: page.archived.since },
          moved: moved ?? null,
          space: {
            id: space.id,
            name: space.name,
            personal: space.privateTo !== null && space.parentId === null,
            private: space.privateTo !== null,
            // How many people see what's shared there now, and whether people in a space above that the reader can't open do too.
            people: space.members.length,
            above: space.reachedFromAbove,
          },
          items: page.items.map((item) => ({
            id: item.id,
            text: item.body,
            shared: item.privateTo === null,
            ...authorOf(names, person, item.writtenBy, item.agent, item.imported, item.editAgent),
            writtenAt: item.updatedAt,
            // Who shared it from their own private side, and when, imported or not.
            sharedBy: item.privateTo !== null ? null : item.publishedBy ? by(item.publishedBy) : item.publishedAt && item.imported?.publishedBy ? { name: item.imported.publishedBy.name, you: false, imported: true } : null,
            sharedAt: item.privateTo === null ? item.publishedAt : null,
            sources: item.sources,
            readFrom: item.readFrom,
            // What it replaced, and so what others still see when it's your private update to something shared.
            replaced: item.replaced && { text: item.replaced.body, shared: item.replaced.shared, until: item.createdAt },
            // The others it replaced, when it replaced several with one.
            joined: item.joined.map((one) => ({ text: one.body })),
            earlier: history
              .filter((entry) => entry.itemId === item.id)
              .map((entry) => ({ text: entry.body, ...authorOf(names, person, entry.writtenBy, entry.agent, entry.imported, entry.editAgent), writtenAt: entry.writtenAt, until: entry.replacedAt })),
          })),
        });
        break;
      }

      case 'sources': {
        const query = new URL(req.url ?? '', 'http://homing').searchParams;
        const offset = Number.parseInt(query.get('offset') ?? '0', 10);
        const found = await read(async (s) =>
          (await spaceView(s, route.id))
            ? {
                ...(await sourcesIn(s, route.id, { query: query.get('q')?.slice(0, 200) ?? undefined, offset: clamp(offset), documents: query.get('type') === 'documents' })),
                // The person's own documents they removed, which only they put back.
                removed: (await removedIn(s, route.id)).map(documentData),
              }
            : undefined,
        );
        if (!found) return answer(res, 404, noSpace);
        json(res, 200, found);
        break;
      }

      case 'document link': {
        // A link to send a file to, as an assistant gets one: the app sends the file to it, the same path.
        const body = await readJson(req);
        const name = typeof body.name === 'string' ? body.name : '';
        const replaces = typeof body.replaces === 'string' && new RegExp(`^${uuid}$`, 'i').test(body.replaces) ? body.replaces.toLowerCase() : null;
        const found = await read(async (s) => {
          const space = await spaceView(s, route.id);
          if (!space) return undefined;
          const where = space.privateTo !== null && space.parentId === null ? 'your personal space' : space.name;
          return { where, problem: await newDocumentProblem(s, { spaceId: route.id, name, replaces }) };
        });
        if (!found) return answer(res, 404, noSpace);
        if (found.problem) return answer(res, found.problem.kind === 'space' ? 404 : 409, { message: problemSaid(found.problem, found.where, 'person') });
        const link = await app.uploads.issue({ person, space: route.id, name, replaces, agent: null });
        if (link === 'too many') return answer(res, 429, { message: problemSaid({ kind: 'links' }, found.where, 'person') });
        json(res, 200, { link: new URL(link).pathname });
        break;
      }

      case 'download': {
        // The file as it was sent, byte for byte, to its owner only.
        const found = await read(async (s) => {
          const document = await documentOf(s, route.id);
          return document && { document, text: (await documentText(s, route.id))! };
        });
        if (!found) return answer(res, 404, { message: 'There’s no document here that you can open.' });
        const bytes = Buffer.from(found.text, 'utf8');
        const ascii = found.document.name.replace(/[^\x20-\x7e]|["\\]/g, '_');
        res.writeHead(200, {
          'content-type': 'text/plain; charset=utf-8',
          'content-length': bytes.length,
          'content-disposition': `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(found.document.name)}`,
          'cache-control': 'no-store',
          'x-content-type-options': 'nosniff',
        });
        res.end(bytes);
        break;
      }

      case 'remove document':
      case 'restore document': {
        // Only the person, here: an assistant has no way to, and the database refuses one.
        const removing = route.name === 'remove document';
        const done = await write((s) => setDocumentRemoved(s, route.id, removing));
        if (done.outcome === 'none') return answer(res, 404, { message: 'There’s no document of yours here.' });
        if (done.outcome === 'replaced') return answer(res, 409, { message: 'Another version of it took its place since. Remove that one first.' });
        if (done.outcome === 'name') {
          return answer(res, 409, {
            message: removing
              ? `Removing it brings back the version before it, ${quoted(done.taken)}, and another document of yours here has that name now. Remove that one first.`
              : `Another document of yours here is called ${quoted(done.taken)} now. Remove that one first.`,
          });
        }
        json(res, 200, {});
        break;
      }

      case 'source': {
        const at = Number.parseInt(new URL(req.url ?? '', 'http://homing').searchParams.get('at') ?? '0', 10);
        const found = await read(async (s) => {
          const source = await sourceView(s, route.id);
          if (!source) return undefined;
          const space = await spaceView(s, source.spaceId);
          if (!space) return undefined;
          const names = await peopleNames(s, [source.writtenBy]);
          return { source, space, names, document: source.name === null ? null : await documentPart(s, route.id, Number.isFinite(at) ? at : 0), passage: await passageFrom(s, source) };
        });
        if (!found) return answer(res, 404, { message: 'There’s no source here that you can open.' });
        const { source, space, names } = found;
        // The pages it's used on, each with the items that rest on it.
        const pages = new Map<string, { id: string; title: string; items: { id: string; text: string; shared: boolean }[] }>();
        for (const use of source.uses) {
          const page = pages.get(use.pageId) ?? { id: use.pageId, title: use.title ?? 'Untitled', items: [] };
          page.items.push({ id: use.itemId, text: use.body, shared: use.privateTo === null });
          pages.set(use.pageId, page);
        }
        json(res, 200, {
          id: source.id,
          reference: source.reference,
          excerpt: source.excerpt,
          shared: source.privateTo === null,
          keptAt: source.createdAt,
          ...authorOf(names, person, source.writtenBy, source.agent, source.imported),
          readIn: source.readIn,
          readFrom: source.readFrom,
          name: source.name,
          passageOf: source.passageOf,
          space: { id: space.id, name: space.name, personal: space.privateTo !== null && space.parentId === null, private: space.privateTo !== null },
          pages: [...pages.values()],
          document: found.document,
          passage: found.passage,
        });
        break;
      }

      case 'gather':
      case 'ungather': {
        const body = await readJson(req);
        const pageId = typeof body.pageId === 'string' && new RegExp(`^${uuid}$`, 'i').test(body.pageId) ? body.pageId.toLowerCase() : undefined;
        if (!pageId) return answer(res, 404, noPage);
        const input = { collectionId: route.id, pageId, shared: body.shared === true };
        if (route.name === 'gather') {
          await write((s) => gather(s, input));
        } else if (!(await write((s) => ungather(s, input)))) {
          return answer(res, 404, noPage);
        }
        json(res, 200, {});
        break;
      }

      case 'search': {
        const query = (new URL(req.url ?? '', 'http://homing').searchParams.get('q') ?? '').slice(0, 200).trim();
        const { spaces, hits, tasks, documents } = await read(async (s) => ({
          spaces: await listSpaces(s),
          // The same search assistants get, as many results as a person would look through, of each kind.
          hits: query ? [...(await search(s, query, { limit: 200, only: 'content' })), ...(await search(s, query, { limit: 200, only: 'sources', documents: true }))] : [],
          tasks: query ? await searchTasks(s, query, { limit: 200 }) : [],
          documents: query ? await searchDocuments(s, query) : { found: [], total: 0 },
        }));
        const where = placeIn(spaces);
        const words = query.toLowerCase().split(/\s+/).filter(Boolean);
        const pages = new Map<string, unknown>();
        for (const hit of hits) {
          if (!hit.pageId || hit.pageType === 'guidance' || hit.pageType === 'skill' || pages.has(hit.pageId)) continue;
          // One row per page, with the best match on it.
          const overview = hit.pageType === 'overview';
          pages.set(hit.pageId, {
            id: hit.pageId,
            // A space's overview has no title of its own, and opens on the space.
            title: overview ? `Overview of ${where(hit.spaceId).name ?? 'a space above'}` : (hit.title ?? 'Untitled'),
            overview,
            type: hit.pageType,
            text: hit.kind === 'item' ? hit.text : null,
            onlyYou: hit.private,
            superseded: hit.superseded,
            archived: hit.archived,
            updatesShared: hit.updatesShared,
            space: where(hit.spaceId),
          });
        }
        json(res, 200, {
          spaces: words.length
            ? spaces.filter((space) => words.every((word) => space.name.toLowerCase().includes(word))).slice(0, 50).map((space) => ({ ...where(space.id), id: space.id }))
            : [],
          pages: [...pages.values()],
          rules: hits
            .filter((hit) => hit.pageType === 'guidance' && (hit.itemKind === 'requirement' || hit.itemKind === 'preference'))
            .map((hit) => ({ id: hit.id, text: hit.text, kind: hit.itemKind, onlyYou: hit.private, space: where(hit.spaceId) })),
          skills: hits
            .filter((hit) => hit.pageType === 'skill' && hit.pageId)
            .map((hit) => ({ id: hit.pageId, name: hit.title, onlyYou: hit.private, space: where(hit.spaceId) })),
          sources: hits
            .filter((hit) => hit.kind === 'source')
            .map((hit) => ({ id: hit.id, reference: hit.title, excerpt: hit.text, readFrom: hit.readFrom, passageOf: hit.passageOf, onlyYou: hit.private, space: where(hit.spaceId) })),
          // Best match first, open before done, as assistants find them.
          tasks: tasks.map((task) => ({ id: task.id, title: task.title, due: task.due, done: task.doneAt !== null, onlyYou: task.privateTo !== null, space: where(task.spaceId) })),
          // Inside your documents, each opening at the part where it matches.
          documents: documents.found.map((match) => ({ id: match.document.id, name: match.document.name, snippet: match.snippet, at: match.at, space: where(match.document.spaceId) })),
          moreDocuments: documents.total - documents.found.length,
        });
        break;
      }

      case 'changes': {
        const query = new URL(req.url ?? '', 'http://homing').searchParams;
        const limit = Math.min(50, Math.max(1, Number.parseInt(query.get('limit') ?? '50', 10) || 50));
        const { spaces, found, names } = await read(async (s) => {
          const spaces = await listSpaces(s);
          const found = await recentChanges(s, { offset: clamp(Number.parseInt(query.get('offset') ?? '0', 10)), limit, archived: query.get('archived') === '1', spaces });
          return { spaces, found, names: await peopleNames(s, found.changes.flatMap((change) => [change.writtenBy, change.publishedBy])) };
        });
        const where = placeIn(spaces);
        const archived = new Set(spaces.filter((space) => space.archived).map((space) => space.id));
        json(res, 200, {
          more: found.more,
          // Whether archived spaces and pages, left out, have changes to show on request.
          archived: found.archived,
          changes: found.changes.map((change) => ({
            itemId: change.itemId,
            pageId: change.pageId,
            title: change.overview ? 'Overview' : change.title,
            text: change.text,
            kind: change.kind,
            newPage: change.newPage,
            overview: change.overview,
            ...authorOf(names, person, change.writtenBy, change.agent, change.imported, change.editAgent),
            // Shared from someone's own side, the change is the sharing, so it says who shared it.
            sharedBy: change.publishedBy && change.publishedAt?.getTime() === change.at.getTime()
              ? { name: names.get(change.publishedBy) ?? null, you: change.publishedBy === person }
              : null,
            at: change.at,
            onlyYou: change.onlyYou,
            readFrom: change.readFrom,
            pageArchived: change.pageArchived,
            space: { ...where(change.spaceId), archived: archived.has(change.spaceId) },
          })),
        });
        break;
      }

      case 'overview': {
        const found = await read(async (s) => {
          const space = await spaceView(s, route.id);
          if (!space) return undefined;
          const overview = await overviewOf(s, route.id);
          const history = await historyOf(s, (overview?.items ?? []).map((item) => item.id));
          const names = await peopleNames(s, [...(overview?.items ?? []), ...history].map((entry) => entry.writtenBy));
          // The map beside it: what's active, its collections, recent decisions, what waits here, and the spaces inside.
          const [active, collections, decisions, waiting, spaces] = [
            await pagesIn(s, route.id, { limit: 8 }),
            await pagesIn(s, route.id, { collections: true, limit: 6 }),
            await pagesIn(s, route.id, { type: 'decision', limit: 3 }),
            (await waitingFor(s)).filter((item) => item.spaceId === route.id),
            (await listSpaces(s)).filter((other) => other.parentId === route.id),
          ];
          return { overview, history, names, active, collections, decisions, waiting, spaces };
        });
        if (!found) return answer(res, 404, noSpace);
        const { overview, history, names, active, collections, decisions, waiting, spaces } = found;
        json(res, 200, {
          overview: (overview?.items ?? []).map((item) => ({
            id: item.id,
            text: item.body,
            shared: item.privateTo === null,
            ...authorOf(names, person, item.writtenBy, item.agent, item.imported, item.editAgent),
            writtenAt: item.updatedAt,
            // Your own overview that explicitly replaces the shared one, which the others still see.
            replacesShared: item.privateTo !== null && item.replaced?.shared === true ? item.replaced.body : null,
            earlier: history
              .filter((entry) => entry.itemId === item.id)
              .map((entry) => ({ text: entry.body, ...authorOf(names, person, entry.writtenBy, entry.agent, entry.imported, entry.editAgent), writtenAt: entry.writtenAt, until: entry.replacedAt })),
          })),
          active: active.pages,
          pages: active.all,
          collections: collections.pages,
          decisions: decisions.pages,
          waiting: waiting.map((item) => ({ id: item.id, action: item.action, kind: item.kind, text: item.text, asked: item.asked, member: item.member, included: item.included, changes: item.changes, sends: item.sends, where: item.where, service: item.service, assistant: item.agent ?? 'Your assistant', request: item.request ? { by: item.askedBy, yours: item.yours, sent: item.sent } : null })),
          // Archived ones last, folded away as in the sidebar.
          spaces: [...spaces].sort((a, b) => Number(a.archived) - Number(b.archived)).map(({ id, name, closed, archived }) => ({ id, name, closed, archived })),
        });
        break;
      }

      case 'write overview': {
        const body = await readJson(req);
        const text = typeof body.text === 'string' ? body.text.trim() : '';
        if (!text || text.length > overviewLength) {
          return answer(res, 400, { field: 'text', message: text ? 'Keep the overview short, under 2,000 characters. Details belong on pages.' : 'Write where things stand.' });
        }
        if (!(await read((s) => spaceView(s, route.id)))) return answer(res, 404, noSpace);
        // One overview in particular, such as one whose earlier version is restored: a shared one is
        // corrected for everyone, or replaced for you by your own, and yours is corrected where it is.
        if (body.item !== undefined) {
          const target = typeof body.item === 'string' && new RegExp(`^${uuid}$`).test(body.item) ? body.item : undefined;
          const found = target && (await read(async (s) => (await overviewOf(s, route.id))?.items.find((item) => item.id === target)));
          if (!found) return answer(res, 404, noItem);
          const changed = found.privateTo === null && body.shared !== true
            ? await write((s) => supersedeItem(s, found.id, { body: text }))
            : await write((s) => updateItem(s, found.id, { body: text }));
          if (!changed) return answer(res, 404, noItem);
          json(res, 200, { id: changed.id });
          break;
        }
        const item = await write((s) => writeOverview(s, { spaceId: route.id, text, shared: body.shared === true }));
        json(res, 200, { id: item.id });
        break;
      }

      case 'add page': {
        const body = await readJson(req);
        const title = typeof body.title === 'string' ? body.title.trim() : '';
        const type = typeof body.type === 'string' ? body.type.trim().toLowerCase() : '';
        if (!title || title.length > 200) return answer(res, 400, { field: 'title', message: title ? 'Keep the title under 200 characters.' : 'Say what the page is about.' });
        if (type.length > 40) return answer(res, 400, { field: 'type', message: 'Keep the type to a word or two.' });
        if (type === 'guidance' || type === 'skill') return answer(res, 400, { field: 'type', message: 'Rules and skills are written under Guidance.' });
        if (type === 'overview') return answer(res, 400, { field: 'type', message: 'A space’s overview is written on its Overview.' });
        if (!(await read((s) => spaceView(s, route.id)))) return answer(res, 404, noSpace);
        const id = await write((s) => createPage(s, { spaceId: route.id, title, type: type || undefined, shared: body.shared === true }));
        json(res, 200, { id });
        break;
      }

      case 'add item': {
        const body = await readJson(req);
        const text = typeof body.text === 'string' ? body.text.trim() : '';
        if (!text || text.length > 20_000) return answer(res, 400, { field: 'text', message: text ? 'Keep it under 20,000 characters, or split it over more items.' : 'Write what you know.' });
        const page = await read((s) => readPage(s, route.id));
        if (!page || page.type === 'guidance' || page.type === 'skill' || page.type === 'overview') return answer(res, 404, noPage);
        // On a page only you can see, everything stays yours. Sharing it is publishing, which comes with approvals.
        if (body.shared === true && !page.shared) {
          return answer(res, 403, { message: 'Only you see this page, so what you add to it stays yours.' });
        }
        const item = await write((s) => writeItem(s, { pageId: route.id, body: text, shared: body.shared === true }));
        json(res, 200, { id: item.id });
        break;
      }

      case 'publication': {
        // What sharing one of your own items would do, before you share it.
        const found = await read(async (s) => {
          const publication = await publicationOf(s, route.id);
          const space = publication && (await spaceView(s, publication.item.spaceId));
          return publication && space && !space.privateTo ? publicationData(publication, { people: space.members.length, above: space.reachedFromAbove }) : undefined;
        });
        if (!found) return answer(res, 404, noItem);
        json(res, 200, found);
        break;
      }

      case 'archive page': {
        const body = await readJson(req);
        if (typeof body.archived !== 'boolean') return answer(res, 400, { message: 'Archive it or reopen it.' });
        const done = await write((s) => archivePage(s, route.id, body.archived as boolean));
        if (done === undefined) return answer(res, 404, noPage);
        if (done === 'reserved') return answer(res, 400, { message: 'Rules, skills and the overview aren’t archived.' });
        json(res, 200, { id: route.id, archived: body.archived });
        break;
      }

      case 'publish item': {
        const body = await readJson(req);
        // What was shown, and the space it was shown for.
        if (typeof body.shown !== 'string' || typeof body.space !== 'string' || !new RegExp(`^${uuid}$`, 'i').test(body.space)) return answer(res, 400, { message: 'Share what you were shown.' });
        const shared = await write((s) => publishItem(s, route.id, body.space as string, body.shown as string));
        if (!shared) return answer(res, 409, { message: 'This changed while you were reading. The page now shows it as it is.' });
        json(res, 200, { id: shared });
        break;
      }

      case 'correct item': {
        const body = await readJson(req);
        const text = typeof body.text === 'string' ? body.text.trim() : '';
        if (!text || text.length > 20_000) return answer(res, 400, { field: 'text', message: text ? 'Keep it under 20,000 characters.' : 'Write what it should say.' });
        const item = await read((s) => readItem(s, route.id));
        if (!item || item.kind !== 'text' || item.reachesDown) return answer(res, 404, noItem);
        if (item.replacedBy) return answer(res, 409, { message: 'This changed while you were reading. The page now shows it as it is.' });
        // A shared item is corrected for everyone, or replaced by your own version that only you see.
        const changed = item.privateTo === null && body.shared === false
          ? await write((s) => supersedeItem(s, route.id, { body: text }))
          : await write((s) => updateItem(s, route.id, { body: text }));
        if (!changed) return answer(res, 404, noItem);
        json(res, 200, { id: changed.id });
        break;
      }

      case 'rules': {
        const found = await read(async (s) => {
          if (!(await spaceView(s, route.id))) return undefined;
          const hidden = await notOpen(s, route.id, 'rules');
          return { rules: await rulesFor(s, route.id), includes: await includesIn(s, route.id), hidden };
        });
        if (!found) return answer(res, 404, noSpace);
        json(res, 200, {
          // In the order the assistant gets them, from least to most specific.
          rules: found.rules.map((rule) => ({
            id: rule.id,
            // A space above that the person can't open stays unnamed, and so does its id.
            spaceId: rule.spaceName === null && !rule.personal ? null : rule.spaceId,
            spaceName: rule.spaceName,
            personal: rule.personal,
            kind: rule.kind,
            text: rule.body,
            shared: rule.privateTo === null,
            onlyHere: rule.onlyHere,
            includedIn: inclusionData(rule.includedIn),
          })),
          // Other spaces' rules this space's guidance includes, even those with none yet.
          includes: [
            ...found.includes
              .filter((include) => !include.skill)
              .map((include) => ({ id: include.id, spaceId: include.from.id, spaceName: include.from.name, shared: include.privateTo === null, waiting: include.waiting })),
            // For an admin, what the space includes for everyone that they can't open: only that it's there.
            ...found.hidden,
          ],
        });
        break;
      }

      case 'includable': {
        // What the person could include here: other spaces they can open, and the skills in them.
        const found = await read(async (s) => ((await spaceView(s, route.id)) ? includable(s, route.id) : undefined));
        if (!found) return answer(res, 404, noSpace);
        json(res, 200, found);
        break;
      }

      case 'add include': {
        const body = await readJson(req);
        const id = (value: unknown) => (typeof value === 'string' && new RegExp(`^${uuid}$`, 'i').test(value) ? value.toLowerCase() : undefined);
        const [space, skill] = [id(body.space), id(body.skill)];
        if (!space === !skill) return answer(res, 400, { message: 'Choose a space or a skill to include.' });
        const include = await write((s) => addInclude(s, { spaceId: route.id, included: space ? { space } : { skill: skill! }, shared: body.shared === true }));
        json(res, 200, { id: include.id });
        break;
      }

      case 'remove include': {
        const body = await readJson(req);
        const space = typeof body.space === 'string' && new RegExp(`^${uuid}$`, 'i').test(body.space) ? body.space.toLowerCase() : undefined;
        const nothing = { message: 'There’s nothing included here that you can change.' };
        if (!space || !(await write((s) => removeInclude(s, route.id, space)))) return answer(res, 404, nothing);
        json(res, 200, {});
        break;
      }

      case 'add rule': {
        const body = await readJson(req);
        const kind = kinds.find((candidate) => candidate === body.kind);
        const text = typeof body.text === 'string' ? body.text.trim() : '';
        if (!kind) return answer(res, 400, { message: 'Choose a requirement or a preference.' });
        if (!text || text.length > 4000) return answer(res, 400, { field: 'text', message: text ? 'Keep a rule under 4,000 characters.' : 'Write the rule.' });
        const space = await read((s) => spaceView(s, route.id));
        if (!space) return answer(res, 404, noSpace);
        if (body.shared === true && !space.admin) return answer(res, 403, { message: `Only ${space.name}’s admins change its shared rules.` });
        const rule = await write((s) => addRule(s, { spaceId: route.id, kind, body: text, shared: body.shared === true, onlyHere: body.onlyHere === true }));
        json(res, 200, { id: rule.id });
        break;
      }

      case 'edit rule': {
        const body = await readJson(req);
        const text = typeof body.text === 'string' ? body.text.trim() : '';
        if (!text || text.length > 4000) return answer(res, 400, { field: 'text', message: text ? 'Keep a rule under 4,000 characters.' : 'Write the rule.' });
        const rule = await write((s) => editRule(s, route.id, text));
        if (!rule) return answer(res, 404, noRule);
        json(res, 200, { id: rule.id });
        break;
      }

      case 'remove rule': {
        if (!(await write((s) => removeRule(s, route.id)))) return answer(res, 404, noRule);
        json(res, 200, {});
        break;
      }

      case 'skills': {
        const found = await read(async (s) => ((await spaceView(s, route.id))
          ? { skills: await skillsHere(s, route.id), hidden: await notOpen(s, route.id, 'skill'), includes: await includesIn(s, route.id) }
          : undefined));
        if (!found) return answer(res, 404, noSpace);
        const { skills, hidden, includes } = found;
        json(res, 200, {
          // For an admin, the skills the space includes for everyone that they can't open: only that they're there.
          hidden,
          // The person's own includes of a skill, waiting while the space includes it for everyone.
          waiting: includes
            .filter((include) => include.waiting && include.skill)
            .map((include) => ({ id: include.id, name: include.skill!.name, spaceName: include.from.name })),
          skills: skills.map(({ pageId, name, description, spaceId, spaceName, privateTo, used, others, includedIn }) => ({
            id: pageId,
            name,
            description,
            spaceId: spaceName === null ? null : spaceId,
            spaceName,
            shared: privateTo === null,
            used,
            others: others.map((other) => ({ id: other.pageId, spaceName: other.spaceName })),
            includedIn: inclusionData(includedIn),
          })),
        });
        break;
      }

      case 'admin': {
        const [me] = await read((s) => s.tx<{ instanceAdmin: boolean }[]>`select instance_admin from people where id = ${person}::uuid`);
        if (!me?.instanceAdmin) return answer(res, 403, { message: 'Only whoever looks after Homing sees this.' });
        // Everyone with an account, from sign-in's own tables. Looking after Homing opens no spaces.
        const { rows } = await app.authPool.query<{ id: string; name: string; email: string; createdAt: Date }>(
          'select "id", "name", "email", "createdAt" as "createdAt" from auth."user" order by "createdAt"',
        );
        // What the model cost this month, person by person, never on what or where.
        const model = app.model && (await read(async (s) => ({ limit: await monthlyLimit(s), usage: await modelUsageOfEveryone(s) })));
        json(res, 200, {
          host: app.url.host,
          email: { sends: Boolean(app.mailer), from: app.mailer?.from ?? null },
          people: rows.map((row) => ({ name: row.name, email: row.email, joinedAt: row.createdAt, you: row.id === person })),
          model: model
            ? {
                ...modelStatement(app.model),
                limit: model.limit.limit,
                pausedAt: model.limit.pausedAt,
                // What the limit covers: what was spent, and the worst case of the calls under way.
                spent: model.usage.reduce((sum, row) => sum + row.cost, 0),
                underWay: model.usage.reduce((sum, row) => sum + row.underWay, 0),
                people: model.usage.map((row) => ({ name: row.name, calls: row.calls, cost: row.cost + row.underWay, you: row.personId === person })),
              }
            : null,
        });
        break;
      }

      case 'connections': {
        // The short list of the person's own connections used in the space, never anyone else's, each with what of it is used there.
        const found = await read(async (s) => ((await spaceView(s, route.id)) ? connectionsOf(s) : undefined));
        if (!found) return answer(res, 404, noSpace);
        const used = found.filter((connection) => connection.places.some((place) => place.spaceId === route.id));
        json(res, 200, {
          connections: used.map((connection) => ({
            ...yoursData(app, connection),
            // Its line in Homing's list, which a service that goes by the service's own name shows.
            what: entryOf(app.catalog, connection)?.what ?? null,
            // The kinds of place the person chooses there, such as repositories, which the row counts.
            chosen: chosenKinds(app.connectors.get(connection.provider)).map(({ kind, words }) => ({ kind, place: words.place, places: words.places })),
            places: byKind(app.connectors, connection).filter((place) => place.spaceId === route.id).map((place) => ({ id: place.id, kind: place.kind, name: place.name })),
          })),
        });
        break;
      }

      case 'places to choose':
      case 'choose place': {
        // One of the person's own accounts, and a space they can open, with the places of the kind already there.
        const here = await read(async (s) => {
          if (!(await spaceView(s, route.id))) return undefined;
          const connection = (await connectionsOf(s)).find((one) => one.id === route.connection);
          const added = (await placesIn(s, route.id)).filter((place) => place.connection.id === route.connection && place.kind === route.kind).map((place) => place.resource);
          return connection && { connector: app.connectors.get(connection.provider), added };
        });
        const nothing = { message: 'There’s nothing of yours to choose from here.' };
        if (!here?.connector || !chosenKinds(here.connector).some((chosen) => chosen.kind === route.kind)) return answer(res, 404, nothing);
        const { connector, added } = here;
        const body = route.name === 'choose place' ? await readJson(req) : {};
        if (route.name === 'choose place' && typeof body.resource !== 'string') return answer(res, 400, { field: 'resource', message: `Choose one of the ${connector.kinds[route.kind].words.places}.` });
        try {
          if (route.name === 'places to choose') {
            // What the account reaches now, as the system lists it, by name, each saying whether it's in this space already, and whether there are more than it lists at once.
            const found = await placesToChoose(app, { person }, route.connection, route.kind);
            if (!found) return answer(res, 404, nothing);
            const places = found.places.toSorted((a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }));
            json(res, 200, { places: places.map((place) => ({ ...place, added: added.includes(place.resource) })), cut: Boolean(found.cut) });
          } else {
            // Only one the account reaches now, as the system lists it, added on the person's private side of the space.
            const id = await choosePlace(app, { person, direct: true }, route.id, route.connection, route.kind, body.resource as string);
            if (!id) return answer(res, 404, { message: `That isn’t one of the ${connector.kinds[route.kind].words.places} you can add here. Choose again from the list.` });
            json(res, 200, { id });
          }
        } catch (error) {
          const refused = choosingRefused(connector, error);
          if (!refused) throw error;
          return answer(res, refused.status, refused.body);
        }
        break;
      }

      case 'conversations to choose': {
        // The conversations the person's own chat is in, as the system lists them now, by name, or those whose name holds the words
        // asked for, each saying whether it's on the never-read list.
        const place = await read(async (s) => (await placesFor(s, undefined, route.id))[0]);
        if (!place || !kindOf(app.connectors.get(place.connector), place.kind)?.neverRead?.conversations) return answer(res, 404, { message: 'There’s nothing of yours to choose from here.' });
        const words = (new URL(req.url ?? '', 'http://homing').searchParams.get('name') ?? '').slice(0, 200).trim();
        const found = await conversationsFor(app, { person }, place, words ? { matching: words } : undefined);
        if ('problem' in found) {
          json(res, 200, { problem: found.problem === 'needs attention' || found.problem === 'withdrawn' ? 'sign in' : 'unreachable' });
          break;
        }
        const listed = new Set(neverReadIn(app.connectors, place)?.flatMap((entry) => ('conversation' in entry ? [entry.conversation] : [])));
        const conversations = found.conversations.toSorted((a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }));
        json(res, 200, { conversations: conversations.map((one) => ({ conversation: one.id, name: one.name, listed: listed.has(one.id) })), cut: Boolean(found.cut) });
        break;
      }

      case 'never read': {
        // The person's own place, taking an entry off what's never read there, or adding one, as they do only here.
        const body = await readJson(req);
        if (body.change !== 'add' && body.change !== 'remove') return answer(res, 400, { message: 'Say whether to add it or take it off.' });
        const text = (value: unknown) => (typeof value === 'string' ? value : undefined);
        const entry: { sender?: string; folder?: string; conversation?: string; name?: string } = { sender: text(body.sender), folder: text(body.folder), conversation: text(body.conversation) };
        const ownPlace = async (s: Session) => {
          const [row] = await s.tx<{ space: string }[]>`select space_id as space from places where id = ${route.id}::uuid and removed_at is null`;
          const place = row && (await placesFor(s, row.space)).find((one) => one.place === route.id);
          return place && neverReadIn(app.connectors, place) ? place : undefined;
        };
        // A conversation is added as the system has it now, by its name there, never as the browser names it. To a list that takes
        // none, such as a mailbox's, or with something else, it goes on to be refused below, saying what the list takes.
        const place = body.change === 'add' && entry.conversation !== undefined && entry.sender === undefined && entry.folder === undefined ? await read(ownPlace) : undefined;
        if (place && kindOf(app.connectors.get(place.connector), place.kind)?.neverRead?.takes.includes('conversation')) {
          const found = await conversationsFor(app, { person }, place, { id: entry.conversation! });
          if ('problem' in found) return answer(res, 503, { message: 'Homing couldn’t reach the chat just now, so nothing changed. Try again in a moment.' });
          if (!found.conversations.length) return answer(res, 400, { field: 'entry', message: 'You’re not in that conversation any more, so nothing changed. Choose again from the list.' });
          entry.name = found.conversations[0].name;
        }
        const done = await write(async (s) => {
          const place = await ownPlace(s);
          return place && changeNeverRead(s, app.connectors, place, body.change === 'add', entry);
        });
        if (!done) return answer(res, 404, { message: 'There’s nothing of yours to change here.' });
        if ('refused' in done) return answer(res, 400, { field: 'entry', message: done.refused });
        json(res, 200, {});
        break;
      }

      case 'signature': {
        // A signature to suggest for the person's own mailbox, the one their newest sent emails share, or the one its own app keeps, read now, as they ask, and never kept.
        const suggestion = await suggestSignature(app, person, route.id);
        if (suggestion === undefined) return answer(res, 404, { message: 'There’s nothing of yours to change here.' });
        // Or why there's none, for the field to say.
        json(res, 200, 'none' in suggestion ? { suggestion: null, none: suggestion.none } : { suggestion: { ...signatureData(suggestion), left: suggestion.left } });
        break;
      }

      case 'set signature': {
        // The person's own mailbox, as they set its signature, only here: written as text, or a suggestion's HTML with its images.
        const body = await readJson(req, signatureBody);
        const images = Array.isArray(body.images) ? (body.images as { id: string; data: string }[]) : [];
        const saved = typeof body.text === 'string' ? { text: body.text } : typeof body.html === 'string' ? { html: body.html, images } : undefined;
        if (!saved) return answer(res, 400, { field: 'signature', message: 'Write the signature, or leave it empty for none.' });
        const done = await write((s) => setSignature(s, route.id, saved));
        if (!done) return answer(res, 404, { message: 'There’s nothing of yours to change here.' });
        if ('refused' in done) return answer(res, 400, { field: 'signature', message: done.refused });
        json(res, 200, { signature: done.saved && signatureData(done.saved) });
        break;
      }

      case 'tools':
      case 'accept tool':
      case 'choose tools':
      case 'follow later': {
        // One of the person's own services, in use, and what it can do as its server lists it now, as they look at it, search it,
        // choose what runs without asking, allow or take back tools, or let in tools it adds or changes later.
        const place = await read(async (s) => (await placesFor(s, undefined, route.id))[0]);
        if (!place || !kindOf(app.connectors.get(place.connector), place.kind)?.catalog) return answer(res, 404, { message: 'There’s no service of yours here.' });
        // The service by its name in Homing's list, or for one connected by address, its server.
        const service = entryOf(app.catalog, { provider: place.connector, tenant: place.tenant })?.name ?? 'Its server';

        if (route.name === 'tools') {
          const asked = new URL(req.url ?? '/', 'http://homing').searchParams;
          const query = asked.get('q');
          // Searching reads the list Homing holds, so typing doesn't count toward how often Homing asks, and nor does the page
          // looking again right after a change, which asked the server already; never fresh as well.
          const offered = await catalogFor(app, { person }, place, query === null ? { fresh: asked.has('fresh'), again: asked.has('again') && !asked.has('fresh') } : { again: true });
          if ('problem' in offered) {
            json(res, 200, offered.problem === 'busy' ? { problem: 'busy', minutes: minutesOf(offered.wait) } : { problem: offered.problem === 'needs attention' || offered.problem === 'withdrawn' ? 'sign in' : 'unreachable' });
            break;
          }
          if (query !== null) {
            json(res, 200, { names: toolsWith(offered.catalog.tools, query.slice(0, 200)).map((tool) => tool.name) });
            break;
          }
          // With later tools let in, as listing them noted what the server added or changed.
          json(res, 200, toolsData(place.later ? ((await read(async (s) => (await placesFor(s, undefined, route.id))[0])) ?? place) : place, offered.catalog));
          break;
        }

        if (route.name === 'choose tools') {
          const body = await readJson(req);
          const choice = choices.find((one) => one === body.choice);
          if (!choice) return answer(res, 400, { field: 'choice', message: 'Choose what runs without asking you.' });
          // Nothing asks the server nothing.
          if (choice === 'nothing') {
            await write((s) => s.tx`select choose_tools(${place.place}::uuid, 'nothing', '{}'::text[], '{}'::text[], '{}'::boolean[])`);
            json(res, 200, {});
            break;
          }
          if (typeof body.listed !== 'string') return answer(res, 400, { message: 'Say which of its tools this page showed.' });
          // The list asked fresh, so a choice takes exactly the tools the person was shown, or none.
          const offered = await catalogFor(app, { person }, place, { fresh: true });
          if ('problem' in offered) return answer(res, ...notChecked(offered, service, 'its tools'));
          if (listedOf(offered.catalog.tools) !== body.listed) {
            return answer(res, 409, { message: `${service} changed its tools since this page showed them, so nothing was allowed. This is the list as it is now.`, ...toolsData(place, offered.catalog) });
          }
          const covered = offered.catalog.tools.filter((tool) => covers(choice, tool));
          await write((s) => s.tx`
            select choose_tools(${place.place}::uuid, ${choice}, ${s.tx.array(covered.map((tool) => tool.name))}::text[],
              ${s.tx.array(covered.map((tool) => tool.fingerprint))}::text[], ${s.tx.array(covered.map((tool) => tool.onlyReads))}::boolean[])
          `);
          json(res, 200, {});
          break;
        }

        if (route.name === 'follow later') {
          const body = await readJson(req);
          if (typeof body.later !== 'boolean') return answer(res, 400, { field: 'later', message: 'Say whether tools it adds or changes later follow the choice.' });
          const nothingToFollow = { message: 'Nothing runs without asking you now, so there’s nothing for later tools to follow. Choose What only reads or Everything first.' };
          // Before the person first chooses, the choice the page showed is kept first, from the list Homing holds.
          let settle: ReturnType<typeof settling>;
          if (body.later && place.unasked === null) {
            const offered = await catalogFor(app, { person }, place, { again: true });
            if ('problem' in offered) return answer(res, ...notChecked(offered, service, 'its tools'));
            settle = settling(place, offered.catalog.tools);
          }
          if (body.later && (settle?.choice ?? place.unasked) === 'nothing') return answer(res, 409, nothingToFollow);
          try {
            await write(async (s) => {
              if (settle) await s.tx`select settle_choice(${place.place}::uuid, ${settle.choice}, ${s.tx.array(settle.asks)}::text[])`;
              await s.tx`select follow_later(${place.place}::uuid, ${body.later as boolean})`;
            });
          } catch (error) {
            // Nothing was chosen meanwhile.
            if (error instanceof postgres.PostgresError && error.code === '23514') return answer(res, 409, nothingToFollow);
            throw error;
          }
          json(res, 200, {});
          break;
        }

        // Allowing one that only reads, allowing one that changes something, or taking either back, for the tool exactly as the person was shown it;
        // or several at once, each as shown, all or none: with one runs for all, or each its own, as allowing again what changed of either kind
        // does. Allowing all of a service's tools of a kind names each, which for hundreds is more than most requests.
        const body = await readJson(req, 256 * 1024);
        const runsOf = (value: unknown) => (value === 'reads' || value === 'changes' ? value : value === null ? null : undefined);
        const several = Array.isArray(body.tools);
        const named = (several ? (body.tools as unknown[]) : [body]).map((one) => (one && typeof one === 'object' ? (one as Record<string, unknown>) : {}));
        const names = named.map((one) => one.tool);
        const fingerprints = named.map((one) => one.fingerprint);
        const each = named.map((one) => runsOf('runs' in one ? one.runs : body.runs));
        if (each.includes(undefined) || named.length === 0 || named.length > 1000 || !names.every((name) => typeof name === 'string') || !fingerprints.every((fingerprint) => typeof fingerprint === 'string') || new Set(names).size < names.length) {
          return answer(res, 400, { message: 'Say which tool, as it was shown, and whether it runs without asking you.' });
        }
        const allows = each.some((runs) => runs !== null);
        // Allowing asks the server for the list. Taking back doesn't need it, but the first change keeps the choice the page showed, from the
        // list as Homing holds it, uncounted; without one, the tool is taken back all the same.
        const offered = allows ? await catalogFor(app, { person }, place) : place.unasked === null ? await catalogFor(app, { person }, place, { again: true }) : undefined;
        if (allows && offered && 'problem' in offered && offered.problem === 'busy') {
          return answer(res, 429, { message: `Homing asked your services as often as it does in an hour, so it can’t check ${named.length === 1 ? 'that tool' : 'those tools'} now. Try again in ${minutesSaid(offered.wait)}.` });
        }
        const listed = offered && 'catalog' in offered ? offered.catalog.tools : [];
        const changed = named.some(({ tool: name, fingerprint }, at) => {
          const runs = each[at];
          if (runs === null) return false;
          const tool = listed.find((one) => one.name === name);
          return !tool || tool.fingerprint !== fingerprint || tool.onlyReads !== (runs === 'reads');
        });
        if (changed) {
          return answer(res, 409, {
            message: named.length === 1 ? 'That tool changed since this page showed it. Look at it again.' : 'Some of those tools changed since this page showed them. Look at them again.',
            ...(offered && 'catalog' in offered && toolsData(place, offered.catalog)),
          });
        }
        const settle = offered && 'catalog' in offered ? settling(place, offered.catalog.tools) : undefined;
        await write(async (s) => {
          if (settle) await s.tx`select settle_choice(${place.place}::uuid, ${settle.choice}, ${s.tx.array(settle.asks)}::text[])`;
          for (const runs of new Set(each)) {
            const of = (list: unknown[]) => list.filter((_, at) => each[at] === runs) as string[];
            await s.tx`select accept_tools(${place.place}::uuid, ${s.tx.array(of(names))}::text[], ${s.tx.array(of(fingerprints))}::text[], ${runs ?? null})`;
          }
        });
        json(res, 200, {});
        break;
      }

      case 'offer registration': {
        // An app the person set up, offered to one space others can open with them, or with none, no longer offered.
        const body = await readJson(req);
        const space = typeof body.space === 'string' && new RegExp(`^${uuid}$`, 'i').test(body.space) ? body.space.toLowerCase() : null;
        if (body.space !== null && !space) return answer(res, 404, noSpace);
        let offered: boolean;
        try {
          offered = (await write((s) => s.tx<{ offered: boolean }[]>`select offer_registration(${route.id}::uuid, ${space}::uuid) as offered`))[0].offered;
        } catch (error) {
          // A space the offer wouldn't hold in, as one that doesn't exist, and an app still waiting for its first sign-in.
          if (error instanceof postgres.PostgresError && error.code === '42501') return answer(res, 404, { message: 'There’s no space here that you can offer it to.' });
          if (error instanceof postgres.PostgresError && error.code === '23514') return answer(res, 409, { message: 'Sign in with it once first, so Homing knows its workspace.' });
          throw error;
        }
        if (!offered) return answer(res, 404, { message: 'There’s no app of yours here.' });
        json(res, 200, {});
        break;
      }

      case 'forget registration': {
        if (!(await write((s) => s.tx<{ forgot: boolean }[]>`select forget_registration(${route.id}::uuid) as forgot`))[0].forgot) {
          return answer(res, 404, { message: 'There’s no app of yours to forget here.' });
        }
        json(res, 200, {});
        break;
      }

      case 'remove place': {
        if (!(await write((s) => removePlace(s, route.id)))) return answer(res, 404, { message: 'There’s nothing of yours to remove here.' });
        json(res, 200, {});
        break;
      }

      case 'accounts': {
        const found = await read(async (s) => ({ connections: await connectionsOf(s), spaces: await listSpaces(s) }));
        const spaces = new Map(found.spaces.map((space) => [space.id, space]));
        json(res, 200, {
          connections: found.connections.map((connection) => ({
            ...yoursData(app, connection),
            // Where it's used, in the spaces the person can open.
            places: connection.places.flatMap(({ id, spaceId }) => {
              const space = spaces.get(spaceId);
              return space ? [{ id, space: { id: space.id, name: space.name, personal: space.privateTo !== null && space.parentId === null } }] : [];
            }),
          })),
        });
        break;
      }

      case 'revoke connection': {
        if (!(await write((s) => revokeConnection(s, route.id)))) return answer(res, 404, { message: 'There’s no account of yours to revoke here.' });
        json(res, 200, {});
        break;
      }

      case 'catalog': {
        // The services this Homing connects, each with the person's own connections under it, and with a space, whether each is used there.
        const space = new URL(req.url ?? '', 'http://homing').searchParams.get('space');
        if (space !== null && !new RegExp(`^${uuid}$`, 'i').test(space)) return answer(res, 404, noSpace);
        const found = await read(async (s) => (space && !(await spaceView(s, space.toLowerCase())) ? undefined : { connections: await connectionsOf(s), registrations: await registrationsOf(s, app.connectors) }));
        if (!found) return answer(res, 404, noSpace);
        json(res, 200, catalogData(app, found, space?.toLowerCase(), await looksAfter()));
        break;
      }

      case 'connection': {
        // One of the person's own connections, with its parts, each through one of its places, and where it's used.
        const found = await read(async (s) => {
          const [connection] = await connectionsOf(s, route.id);
          if (!connection) return undefined;
          const parts = await Promise.all(
            partsByKind(app.connectors, connection).map(async ({ kind, places }) => ({
              kind,
              places,
              done: await doneIn(s, places.map((place) => place.id)),
              // A mailbox's signature, which only its owner sees, here.
              signature: kind === 'mailbox' ? await signatureOf(s, places[0].id) : undefined,
            })),
          );
          return { connection, parts, spaces: await listSpaces(s), app: await appOf(s, app.connectors, connection) };
        });
        if (!found) return answer(res, 404, noConnection);
        json(res, 200, connectionPage(app, found));
        break;
      }

      case 'start connecting': {
        const body = await readJson(req);
        const started = await startFor(app, { person, session: session.session.id }, body);
        json(res, started.status, started.body);
        break;
      }

      case 'use connection': {
        // One of the person's own connections, used in each of the spaces they chose, without signing in again.
        const body = await readJson(req);
        const spaces = Array.isArray(body.spaces) ? [...new Set(body.spaces as unknown[])] : [];
        if (spaces.length === 0 || spaces.length > 100) return answer(res, 400, { field: 'spaces', message: 'Choose the spaces to use it in.' });
        if (!spaces.every((space) => typeof space === 'string' && new RegExp(`^${uuid}$`, 'i').test(space))) return answer(res, 404, noSpace);
        let used: Awaited<ReturnType<typeof useIn>>;
        try {
          used = await write((s) => useIn(s, app.connectors, route.id, (spaces as string[]).map((space) => space.toLowerCase())));
        } catch (error) {
          // A space the person can't open, as one that doesn't exist, and nothing changes.
          if (error instanceof postgres.PostgresError && error.code === '42501') return answer(res, 404, noSpace);
          throw error;
        }
        if (used === 'none') return answer(res, 404, noConnection);
        if (used === 'chosen') return answer(res, 409, { message: chosenSaid(app.connectors, (await read((s) => connectionsOf(s, route.id)))[0]) });
        json(res, 200, {});
        break;
      }

      case 'remove from space': {
        if (!(await write((s) => removeFrom(s, route.id, route.space)))) {
          const theirs = (await read((s) => connectionsOf(s, route.id))).length > 0;
          return answer(res, 404, theirs ? { message: 'It isn’t used in that space.' } : noConnection);
        }
        json(res, 200, {});
        break;
      }

      case 'rename connection': {
        const body = await readJson(req);
        const name = typeof body.name === 'string' ? body.name.trim() : '';
        const [connection] = await read((s) => connectionsOf(s, route.id));
        if (!connection) return answer(res, 404, noConnection);
        // Only a service goes by a name of the person's own: the others go by the system's name for the account.
        if (!app.connectors.get(connection.provider)?.auth.addressed) return answer(res, 409, { message: 'It goes by the name its system gives the account.' });
        const refused = nameRefused(name);
        if (refused) return answer(res, 400, { field: 'name', message: refused });
        let renamed: Awaited<ReturnType<typeof renameConnection>>;
        try {
          renamed = await write((s) => renameConnection(s, route.id, name));
        } catch (error) {
          // Disconnected meanwhile.
          if (error instanceof postgres.PostgresError && error.code === '42501') return answer(res, 404, noConnection);
          throw error;
        }
        if (renamed === 'taken') return answer(res, 409, { field: 'name', message: 'Another of yours at that server is called that. Give this one another name.' });
        json(res, 200, { name });
        break;
      }

      case 'disconnect': {
        if (!(await write((s) => revokeConnection(s, route.id)))) return answer(res, 404, noConnection);
        json(res, 200, {});
        break;
      }

      case 'skill': {
        const skill = await read((s) => readSkill(s, route.id));
        if (!skill) return answer(res, 404, { message: 'There’s no skill here that you can open.' });
        const { pageId, name, description, spaceId, spaceName, privateTo, instructions, files, replaces } = skill;
        json(res, 200, {
          id: pageId,
          name,
          description,
          // Only a space the person can open is named, and only then can they go there.
          spaceId: spaceName === null ? null : spaceId,
          spaceName,
          shared: privateTo === null,
          instructions,
          files,
          replaces: replaces.map((other) => ({ id: other.pageId, spaceName: other.spaceName })),
        });
        break;
      }
    }
  } catch (error) {
    if (error instanceof SpaceRefused) return answer(res, error.status, { field: error.field, message: error.message });
    if (error instanceof IncludeRefused) return answer(res, error.status, { message: error.message });
    if (error instanceof TaskRefused) return answer(res, 400, { field: error.field, message: error.message });
    if (error instanceof TooLong) return answer(res, 400, { field: 'text', message: error.message });
    if (error instanceof ImportRefused) return answer(res, 400, { field: error.field, message: error.message });
    if (error instanceof postgres.PostgresError && error.message === "that person can't be given this task") {
      return answer(res, 400, { field: 'assignee', message: 'They can’t open this space, so they can’t be given the task.' });
    }
    // Moved to another space since it was shown, so it's shared nowhere, and the page shows where it is now.
    if (error instanceof postgres.PostgresError && /^it's in .+ now$/s.test(error.message)) return answer(res, 409, { message: `${error.message[0].toUpperCase()}${error.message.slice(1)}.` });
    // The store refuses what the person may not do, such as a member changing a shared rule.
    if (error instanceof AccessDenied || (error instanceof postgres.PostgresError && error.code === '42501')) {
      return answer(res, 403, { message: error instanceof AccessDenied ? error.message : 'You can’t make that change here.' });
    }
    throw error;
  }
  return true;
}

/**
 * Where something is, for someone who can open these spaces: "your personal space", "Website in
 * Acme", or unnamed when it's in a space above that they can't open.
 */
function placeIn(spaces: Awaited<ReturnType<typeof listSpaces>>) {
  const byId = new Map(spaces.map((space) => [space.id, space]));
  const personal = (space: (typeof spaces)[number]) => space.privateTo !== null && space.parentId === null;
  return (spaceId: string) => {
    const space = byId.get(spaceId);
    if (!space) return { id: null, name: null, within: null };
    const above = space.parentId ? byId.get(space.parentId) : undefined;
    return {
      id: space.id,
      name: personal(space) ? 'your personal space' : space.name,
      within: above ? (personal(above) ? 'your personal space' : above.name) : null,
      private: space.privateTo !== null,
    };
  };
}

/** Where an included rule or skill is included, for the app: a space above the person can't open stays unnamed, and so does its id. */
function inclusionData(includedIn: Inclusion | null) {
  if (!includedIn) return null;
  return {
    id: includedIn.id,
    spaceId: includedIn.spaceName === null ? null : includedIn.spaceId,
    spaceName: includedIn.personal ? 'your personal space' : includedIn.spaceName,
    shared: includedIn.shared,
  };
}

/** For a space's admin, what it includes for everyone that they can't open, of one kind: who added it, and when. */
async function notOpen(s: Session, spaceId: string, kind: 'rules' | 'skill') {
  const hidden = (await includesNotOpen(s, spaceId)).filter((include) => include.kind === kind);
  const names = await peopleNames(s, hidden.map((include) => include.addedBy).filter((id) => id !== null));
  // Someone named in an import is nobody here, so they're said to be imported.
  const adder = (include: (typeof hidden)[number]) =>
    include.addedBy ? (names.get(include.addedBy) ?? null) : include.importedAdder ? `${include.importedAdder} (imported)` : null;
  return hidden.map((include) => ({ id: include.id, spaceId: null, spaceName: null, shared: true, addedBy: adder(include), addedAt: include.addedAt }));
}

/** Where in a long list to start: from the top, and never past what any list could hold. */
function clamp(offset: number): number {
  return Number.isFinite(offset) ? Math.min(Math.max(0, Math.floor(offset)), 1_000_000) : 0;
}

/**
 * Who wrote something, as the app shows it: you, someone by name, or nobody named when they're no
 * longer someone the reader shares a space with, and the agent that wrote it for them. What still
 * says what it said when it was imported shows who wrote it before, credited to nobody here.
 * Nobody at all when a space's routine wrote it. A person's own text that their assistant changed
 * for them stays theirs, and says which assistant.
 */
function authorOf(names: Map<string, string>, person: string, writtenBy: string | null, agent: string | null, imported: Imported | null, editAgent: string | null = null) {
  const before = importedAuthor(imported);
  const edited = before ? (before.by === 'person' ? before.agent : null) : editAgent;
  return {
    by: before ? (before.person ? { name: before.name, you: false, imported: true } : null) : writtenBy === null ? null : { name: names.get(writtenBy) ?? null, you: writtenBy === person },
    agent: before ? (before.by === 'person' ? null : before.agent) : agent,
    ...(edited && { editAgent: edited }),
  };
}

/** A connection as the app shows it to its owner: what it is, what Homing may do, and whether it works. Never its credentials. */
function connectionData(connectors: Connectors, connection: Connection) {
  const { id, provider, address, name, status, connectedAt, refreshedAt } = connection;
  const connector = connectors.get(provider);
  const service = connector?.name ?? provider;
  // Whose page signing in again is on, such as Microsoft's, or for a system named by its address, such as a service's MCP server, that address.
  const vendor = connector?.auth.addressed ? address : (connector?.vendor ?? service);
  // Whether Homing may act with it, or null where there's nothing more to allow.
  const acting = connector?.acting?.length ? connector.acting.every((scope) => connection.scopes.includes(scope)) : null;
  // What letting Homing act allows, said where the person lets it.
  const actingSaid = connector?.actingSaid ?? null;
  return { id, provider, service, vendor, address, name, can: abilitiesOf(connectors, connection), acting, actingSaid, status, connectedAt, refreshedAt };
}

/** Where a connection is in Homing's list: its entry, by its id, name and mark, and the kind it's grouped under, More for one under none, as one connected by address. */
function listedAs(catalog: Catalog, connection: Pick<Connection, 'provider' | 'tenant'>) {
  const entry = entryOf(catalog, connection);
  return { entry: entry ? { id: entry.id, name: entry.name, mark: entry.mark } : null, kind: entry?.kind ?? 'more' };
}

/** One of the person's connections as Connections lists it: what it is, where it's listed, and what it needs of them, if anything. */
function yoursData(app: App, connection: Connection & { places: PlaceOfConnection[] }) {
  return { ...connectionData(app.connectors, connection), ...listedAs(app.catalog, connection), needs: needsOf(app.connectors, connection) };
}

/** Why a name a person gives a service can't be its name, or undefined when it can: none, characters that hide text, or more than 80. */
function nameRefused(name: string): string | undefined {
  if (!name || hides(name) || /[\p{Cc}]/u.test(name)) return 'Give it a name, such as Acme’s Linear.';
  if (Array.from(name).length > 80) return 'Keep the name to 80 characters.';
  return undefined;
}

/** Why a connection isn't used in a space as a whole: the places of it a person chooses, such as repositories, or a system this Homing doesn't reach any more. */
function chosenSaid(connectors: Connectors, connection: Connection | undefined): string {
  const connector = connection && connectors.get(connection.provider);
  const kind = chosenKinds(connector)[0];
  return kind && connector ? `Choose the ${kind.words.places} to use in each space.` : 'This Homing isn’t set up to reach it any more.';
}

/** Why a value pasted from a system's own page can't be what it asks for: a hidden character or a space, or not its shape. */
function pastedRefused(value: string, { label, shape }: { label: string; shape: RegExp }, vendor: string, where: string): string | undefined {
  if (hides(value) || /[\p{Cc}\p{Z}]/u.test(value)) return `That has a hidden character or a space in it. Copy the ${label} from ${where} again.`;
  if (!shape.test(value)) return `That isn’t a ${label} from ${vendor}. Copy it from ${where}.`;
  return undefined;
}

/**
 * An app registration the person may sign in with, as their own choices list it: theirs, with the
 * space it's offered to while the offer holds, or while it doesn't, only that it's offered, and the
 * spaces they may offer it to; or one offered to them, with who offered it, on one line, and the
 * space. Never the client or the secret, nor who signed in with one.
 */
type Usable = {
  id: string;
  address: string | null;
  waiting: boolean;
  mine: boolean;
  by: string | null;
  offered: { id: string; name: string } | null;
  dormant: boolean;
  offerTo: { id: string; name: string }[];
};

/** The apps the person may sign in with at each system where each sets up their own, such as Slack, by the system's id: theirs first, then those offered to them. */
async function registrationsOf(s: Session, connectors: Connectors): Promise<Map<string, Usable[]>> {
  const where = [...connectors.values()].filter((connector) => connector.ready && connector.auth.byPerson);
  if (where.length === 0) return new Map();
  const spaces = (await s.tx<{ id: string; name: string }[]>`select id, name from spaces_to_offer_in()`).map((space) => ({ id: space.id, name: oneLine(space.name) }));
  const usable = async (connector: Connector): Promise<Usable[]> => {
    const rows = await s.tx<{ id: string; address: string | null; waiting: boolean; mine: boolean; offeredBy: string | null; offeredIn: string | null; spaceName: string | null; dormant: boolean }[]>`
      select id, address, waiting, mine, offered_by, offered_in, space_name, dormant from registrations_usable(${connector.id})
    `;
    return rows.map((row) => ({
      id: row.id,
      address: row.address,
      waiting: row.waiting,
      mine: row.mine,
      by: row.offeredBy === null ? null : oneLine(row.offeredBy),
      offered: row.offeredIn === null ? null : { id: row.offeredIn, name: oneLine(row.spaceName ?? '') },
      dormant: row.dormant,
      // An app is offered once its first sign-in showed its workspace, to one space at a time.
      offerTo: row.mine && !row.waiting ? spaces.filter((space) => space.id !== row.offeredIn) : [],
    }));
  };
  return new Map(await Promise.all(where.map(async (connector): Promise<[string, Usable[]]> => [connector.id, await usable(connector)])));
}

/**
 * What Homing's list offers on this Homing: its kinds that have a service listed here, and those
 * services, each with how it's reached here, its connector or its MCP servers, by region where it has
 * them, with the host each signs in at, and the person's own connections under it, with whether each
 * is used in the space, when one is named. Their connections under none listed here, such as one
 * connected by address, come apart. For a system where each person sets up the app Homing signs in
 * as, such as Slack, the apps they may sign in with, their own and those offered to them, and how to
 * set up another, in the system's words. Whoever looks after Homing is told which services show once
 * this Homing is set up for them.
 */
function catalogData(
  app: App,
  { connections, registrations }: { connections: (Connection & { places: PlaceOfConnection[] })[]; registrations: Map<string, Usable[]> },
  space: string | undefined,
  looksAfter: boolean,
) {
  const listed = app.catalog.entries.flatMap((entry) => {
    const resolved = resolve(entry, app.connectors);
    return resolved ? [{ entry, ...resolved }] : [];
  });
  const yours = (connection: (typeof connections)[number]) => ({
    id: connection.id,
    provider: connection.provider,
    name: connection.name,
    address: connection.address,
    needs: needsOf(app.connectors, connection),
    ...(space && { used: connection.places.some((place) => place.spaceId === space) }),
  });
  const under = new Map(connections.map((connection) => [connection.id, entryOf(app.catalog, connection)?.id]));
  return {
    kinds: app.catalog.kinds.filter((kind) => listed.some(({ entry }) => entry.kind === kind.id)),
    starts: app.catalog.starts.filter((id) => listed.some(({ entry }) => entry.id === id)),
    entries: listed.map(({ entry, connector, servers }) => ({
      id: entry.id,
      name: entry.name,
      kind: entry.kind,
      what: entry.what,
      does: entry.does ?? null,
      note: entry.note ?? null,
      mark: entry.mark,
      connector: connector.id,
      // Whose page signing in is on, such as Microsoft's, for what's said on coming back.
      vendor: connector.vendor,
      // Whether connecting can let Homing act for them too, which its first step offers.
      acting: Boolean(connector.acting?.length),
      // The kinds of place a person chooses there, such as repositories, so connecting it is choosing them instead of spaces.
      chosen: chosenKinds(connector).map(({ kind, words }) => ({ kind, place: words.place, places: words.places })),
      servers: servers.map((server) => ({ region: server.region ?? null, server: shownAddress(server.mcp), signIn: server.signIn })),
      yours: connections.filter((connection) => under.get(connection.id) === entry.id).map(yours),
      // Where each person sets up the app Homing signs in as: what one is made in, the apps they may sign in with, never a client
      // or a secret, and how to set up another, in the system's words.
      byPerson: connector.auth.byPerson
        ? {
            tenant: connector.auth.byPerson.tenant,
            registrations: registrations.get(connector.id) ?? [],
            setUp: { page: connector.auth.byPerson.page(app.url).toString(), clientId: connector.auth.byPerson.id.label, clientSecret: connector.auth.byPerson.secret.label, where: connector.auth.byPerson.where },
          }
        : null,
    })),
    others: connections.filter((connection) => !listed.some(({ entry }) => entry.id === under.get(connection.id))).map(yours),
    notSetUp: looksAfter ? app.catalog.entries.filter((entry) => needsSetUp(entry) && !entry.heldBack && !resolve(entry, app.connectors)).map((entry) => entry.name) : [],
  };
}

/** A connection's places in the order its connector has their kinds, such as its mailbox, then its calendar, and otherwise as they were added. */
function byKind(connectors: Connectors, connection: { provider: string; places: PlaceOfConnection[] }): PlaceOfConnection[] {
  const order = Object.keys(connectors.get(connection.provider)?.kinds ?? {});
  const at = (kind: string) => (order.includes(kind) ? order.indexOf(kind) : order.length);
  return connection.places.toSorted((a, b) => at(a.kind) - at(b.kind));
}

/** A connection's places by kind, each kind once, in the order its connector has them. */
function partsByKind(connectors: Connectors, connection: { provider: string; places: PlaceOfConnection[] }): { kind: string; places: PlaceOfConnection[] }[] {
  const places = byKind(connectors, connection);
  return [...new Set(places.map((place) => place.kind))].map((kind) => ({ kind, places: places.filter((place) => place.kind === kind) }));
}

/** The app signing in again would use for a connection: whether it's the person's own, who set it up when it isn't, and the space it's offered to. */
type AppOfConnection = { mine: boolean; by: string | null; offered: string | null };

/**
 * Where each person sets up the app Homing signs in as, such as Slack, the app signing in again would
 * use for a connection's workspace: the person's own first, else one offered to them, as Sign in again
 * chooses it, or null when none is left. Undefined for a system where nobody sets one up.
 */
async function appOf(s: Session, connectors: Connectors, connection: Pick<Connection, 'provider' | 'tenant'>): Promise<AppOfConnection | null | undefined> {
  if (!connectors.get(connection.provider)?.auth.byPerson) return undefined;
  const usable = await s.tx<{ tenant: string | null; mine: boolean; offeredBy: string | null; spaceName: string | null }[]>`
    select tenant, mine, offered_by, space_name from registrations_usable(${connection.provider})
  `;
  const found = usable.find((one) => one.tenant === connection.tenant);
  return found ? { mine: found.mine, by: found.offeredBy === null ? null : oneLine(found.offeredBy), offered: found.spaceName === null ? null : oneLine(found.spaceName) } : null;
}

/**
 * One connection's page, as its owner sees it: what it is, where it's listed, what it needs of them,
 * for a service its server's address, where each person sets up the app Homing signs in as, such as
 * Slack, its words for that app, the kinds of place they choose there, the spaces it's used in,
 * of those they can open, each with what's used there, and its parts by kind. Each part goes through
 * one of its places (via), for what belongs to the account and not the space, which the place's own
 * endpoints change: whether the system grants what it needs, how far its reading has come and what's
 * never read there, a mailbox's signature, and what Homing did through any of its places lately.
 */
function connectionPage(
  app: App,
  { connection, parts, spaces, app: signsInWith }: {
    connection: Connection & { places: PlaceOfConnection[] };
    parts: { kind: string; places: PlaceOfConnection[]; done: Done[]; signature?: Awaited<ReturnType<typeof signatureOf>> }[];
    spaces: Space[];
    app: AppOfConnection | null | undefined;
  },
) {
  const connector = app.connectors.get(connection.provider);
  const byPerson = connector?.auth.byPerson;
  return {
    ...yoursData(app, connection),
    server: connector?.auth.addressed ? shownAddress(connection.tenant) : null,
    // Where each person sets up the app Homing signs in as, such as Slack, its words, for what's said on coming back, and the app signing in
    // again would use, or null when none is left for its workspace.
    ...(byPerson && { byPerson: { tenant: byPerson.tenant, clientId: byPerson.id.label, clientSecret: byPerson.secret.label }, app: signsInWith ?? null }),
    chosen: chosenKinds(connector).map(({ kind, words, more }) => ({ kind, place: words.place, places: words.places, more: Boolean(more) })),
    spaces: spaces
      .filter((space) => connection.places.some((place) => place.spaceId === space.id))
      .map((space) => ({
        id: space.id,
        name: space.name,
        personal: space.privateTo !== null && space.parentId === null,
        places: byKind(app.connectors, connection).filter((place) => place.spaceId === space.id).map((place) => ({ id: place.id, kind: place.kind, name: place.name })),
      })),
    parts: parts.map(({ kind, places: [via], done, signature }) => ({
      kind,
      via: via.id,
      allowed: grants(connection, kindOf(connector, kind)?.needs),
      reading: via.began && { began: via.began, reached: via.reached },
      neverRead:
        neverReadIn(app.connectors, { connector: connection.provider, kind, neverRead: via.neverRead })?.map((entry) =>
          'standard' in entry
            ? { folder: entryName(app.connectors, { connector: connection.provider, kind }, entry) }
            : 'conversation' in entry ? { ...entry, name: entryName(app.connectors, { connector: connection.provider, kind }, entry) } : entry,
        ) ?? null,
      done,
      ...(kind === 'mailbox' && { signature: signature ? signatureData(signature) : null }),
    })),
  };
}

/**
 * Starts connecting, as the app asks: a service in Homing's list, by its id, with its region where it
 * has servers by region, whether to let Homing act for them too, another account where the person
 * has one already, and where each person sets up the app Homing signs in as, such as Slack, one of
 * theirs or the one they pasted just now; a server by its address and their name for it; or one of
 * their own connections again, with whether to let Homing act. In a space, if one is named, which it's then used
 * in at once. Answers with the system's page for this attempt, the host it's on, for a service its
 * server's address as it shows, and whether that host is the one Homing's list has for it, so the app
 * goes there at once only then, and otherwise shows the host first. Or, for a server the person has
 * a connection to, theirs there, unless they ask for another account; or, for an address in Homing's
 * list, that service, to start there instead.
 */
async function startFor(app: App, who: { person: string; session: string }, body: Record<string, unknown>): Promise<{ status: number; body: unknown }> {
  const read = <T>(fn: (s: Session) => Promise<T>) => withPrincipal(app.sql, { person: who.person }, fn);
  const id = (value: unknown) => (typeof value === 'string' && new RegExp(`^${uuid}$`, 'i').test(value) ? value.toLowerCase() : undefined);
  const noSpace = { status: 404, body: { message: 'There’s no space here that you can open.' } };
  const noConnection = { status: 404, body: { message: 'There’s no connection of yours here.' } };
  if (body.space !== undefined && body.space !== null && !id(body.space)) return noSpace;
  const space = id(body.space);
  if (space && !(await read((s) => spaceView(s, space)))) return noSpace;
  // Of a service's servers in Homing's list, the one at this address, however it's spelled.
  const listedAt = (address: string) =>
    app.catalog.entries
      .filter((entry) => resolve(entry, app.connectors)?.connector.auth.addressed)
      .flatMap((entry) => serversOf(entry).filter((server) => sameServer(server.mcp, address)).map((server) => ({ entry, server })))[0];

  /**
   * The attempt started, or why not: a server asked too often, one Homing can't connect, or the space.
   * A service's server shows by its address, and its page is as listed only where Homing's list has
   * that host for it; a system's own connector signs people in on its page, so the app goes at once.
   */
  const started = async (connector: Connector, starting: Starting, { field, server, listed }: { field?: string; server?: string; listed?: Server } = {}) => {
    if (connector.auth.addressed && !app.serviceLimit(who.person)) return { status: 429, body: { ...(field && { field }), message: tooOften } };
    let page: URL | undefined;
    try {
      page = await startConnecting(app, who, connector, { space, act: body.act === true, ...starting });
    } catch (error) {
      if (error instanceof ConnectRefused) return { status: 409, body: { ...(field && { field }), message: error.message } };
      throw error;
    }
    if (!page) return noSpace;
    const addressed = connector.auth.addressed === true;
    return { status: 200, body: { url: page.toString(), signInAt: page.host, server: addressed && server ? shownAddress(server) : null, asListed: !addressed || page.host === listed?.signIn } };
  };

  /**
   * For a system where each person sets up the app Homing signs in as, such as Slack: one of theirs
   * they chose, or one they set up just now, checked for its shape only and kept, its secret sealed
   * for them at once, so pasting it and signing in with it is one request. Or why not, about which field.
   */
  const ownApp = async (connector: Connector): Promise<{ registration?: string } | { status: number; body: { field: string; message: string } }> => {
    const byPerson = connector.auth.byPerson;
    if (!byPerson) return {};
    const chosen = id(body.registration);
    if (chosen || (body.clientId === undefined && body.clientSecret === undefined)) return { registration: chosen };
    // What a copy picks up around each, such as a line break, and nothing else.
    const pasted = (field: 'clientId' | 'clientSecret') => (typeof body[field] === 'string' ? body[field].replace(/^[ \t\r\n]+|[ \t\r\n]+$/g, '') : '');
    const [clientId, clientSecret] = [pasted('clientId'), pasted('clientSecret')];
    const refused = pastedRefused(clientId, byPerson.id, connector.vendor, byPerson.where);
    if (refused) return { status: 400, body: { field: 'clientId', message: refused } };
    const secretRefused = pastedRefused(clientSecret, byPerson.secret, connector.vendor, byPerson.where);
    if (secretRefused) return { status: 400, body: { field: 'clientSecret', message: secretRefused } };
    const sealed = app.vault.seal(clientSecret, registrationSealedFor(who.person, connector.id, clientId));
    const [{ kept }] = await withPrincipal(app.sql, { person: who.person, direct: true }, (s) => s.tx<{ kept: string }[]>`select keep_registration(${connector.id}, ${clientId}, ${sealed}) as kept`);
    return { registration: kept };
  };

  /**
   * A service, from Homing's list or by its address. One the person has there already is offered
   * instead, unless they ask for another account, whose name must differ from theirs there, and
   * which starts as the service's own until they give it one. Another account goes by the same
   * address as theirs.
   */
  const service = async (address: string, name: string | undefined, { entry, listed }: { entry?: Entry; listed?: Server }) => {
    const mine = await read(async (s) => (await addressedConnections(s, 'service')).filter((one) => sameServer(one.tenant, address)));
    if (mine.length > 0 && body.another !== true) return { status: 200, body: { existing: mine.map((one) => ({ id: one.id, name: one.name, address: shownAddress(one.tenant) })) } };
    const names = mine.map((one) => one.name);
    if (name !== undefined && names.includes(name)) return { status: 409, body: { field: 'name', message: 'Another of yours at that server is called that. Give this one another name.' } };
    const at = mine[0]?.tenant ?? address;
    return started(app.connectors.get('service')!, { entry: entry?.id, at, name: name ?? nameBeside(entry!.name, names), another: mine.length > 0 }, { field: entry ? undefined : 'address', server: at, listed });
  };

  if (typeof body.entry === 'string') {
    const entry = app.catalog.entries.find((one) => one.id === body.entry);
    const resolved = entry && resolve(entry, app.connectors);
    if (!entry || !resolved) return { status: 404, body: { message: 'That service isn’t one this Homing connects.' } };
    if (!resolved.connector.auth.addressed) {
      const own = await ownApp(resolved.connector);
      return 'status' in own ? own : started(resolved.connector, { entry: entry.id, ...own });
    }
    const server = resolved.servers.length === 1 ? resolved.servers[0] : resolved.servers.find((one) => one.region?.id === body.region);
    if (!server) return { status: 400, body: { field: 'region', message: `Choose where your ${entry.name} is hosted.` } };
    const name = typeof body.name === 'string' ? body.name.trim() : undefined;
    const refused = name === undefined ? undefined : nameRefused(name);
    if (refused) return { status: 400, body: { field: 'name', message: refused } };
    return service(server.mcp, name, { entry, listed: server });
  }
  if (typeof body.address === 'string') {
    const address = serviceAddress(body.address);
    if (!address) return { status: 400, body: { field: 'address', message: 'That isn’t a web address. Copy the address the service gives for its MCP server, such as https://mcp.linear.app/mcp.' } };
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    const refused = nameRefused(name);
    if (refused) return { status: 400, body: { field: 'name', message: refused } };
    // A server in Homing's list is connected from there, where Homing says what it is.
    const listed = listedAt(address);
    if (listed) return { status: 200, body: { entry: { id: listed.entry.id, name: listed.entry.name } } };
    return service(address, name, {});
  }
  const again = id(body.again);
  if (again) {
    const [connection] = await read((s) => connectionsOf(s, again));
    const connector = connection && app.connectors.get(connection.provider);
    if (!connection) return noConnection;
    if (!connector) return { status: 409, body: { message: 'This Homing isn’t set up to reach it any more.' } };
    return started(connector, { again }, { server: connection.tenant, listed: connector.auth.addressed ? listedAt(connection.tenant)?.server : undefined });
  }
  return { status: 400, body: { message: 'Choose a service to connect.' } };
}

/** The kinds of place a person chooses among those their account reaches, in a system this Homing is set up to reach. */
function chosenKinds(connector: Connector | undefined) {
  if (!connector?.ready) return [];
  return Object.entries(connector.kinds).flatMap(([kind, { discover, words, more }]) => (discover ? [{ kind, words, more }] : []));
}

/** How long until Homing asks a person's services again, in whole minutes, at least one. */
const minutesOf = (wait: number) => Math.max(1, Math.ceil(wait / 60_000));
const minutesSaid = (wait: number) => `${minutesOf(wait)} ${minutesOf(wait) === 1 ? 'minute' : 'minutes'}`;

/**
 * A service's tools as its page shows them: the choice it stands under and whether its owner chose it,
 * whether later tools are let in, what stands for the list as shown, each tool as its server lists it,
 * its description's start on one line, how it stands and why it asks first again, what Homing saw the
 * server add or change in the last 30 days, and how many tools Homing leaves out.
 */
function toolsData(place: Place, { tools, leftOut }: Offered) {
  const choice = choiceOf(place, tools);
  return {
    choice,
    chosen: place.unasked !== null,
    later: place.later,
    listed: listedOf(tools),
    tools: tools.map((tool) => {
      const { runs, apart, why } = standingOf(place, tool, choice);
      return {
        name: tool.name,
        said: toolSaid(tool),
        onlyReads: tool.onlyReads,
        fingerprint: tool.fingerprint,
        runs: runs ? (tool.onlyReads ? 'reads' : 'changes') : null,
        apart,
        why,
      };
    }),
    noticed: noticedNow(place, tools).map(({ name, what, at }) => ({ name, what, at })),
    leftOut,
  };
}

/** Why Homing couldn't check a service's tools to change what runs, so nothing changed: asked too often, signed out, or not reached. */
function notChecked(offered: { problem: string; wait?: number }, service: string, what: string): [number, { message: string }] {
  if (offered.problem === 'busy') return [429, { message: `Homing asked your services as often as it does in an hour, so it can’t check ${what} now. Try again in ${minutesSaid(offered.wait ?? 0)}.` }];
  if (offered.problem === 'needs attention' || offered.problem === 'withdrawn') return [409, { message: `Sign in to ${service} again first. Nothing changed.` }];
  return [503, { message: `Homing couldn’t reach ${service} just now, so nothing changed. Try again in a moment.` }];
}

/**
 * Why the system couldn't list or add a place the person chooses, for the app: the account needs them
 * to sign in again, this Homing isn't set up for the system any more, or the system didn't answer, with
 * how long it asked Homing to wait, didn't allow it, or refused. Undefined for anything else.
 */
function choosingRefused(connector: Connector, error: unknown): { status: number; body: { message: string; status?: string; retryAfter?: number } } | undefined {
  if (error instanceof ConnectionUnusable) {
    if (error.reason === 'gone') return { status: 404, body: { message: 'There’s nothing of yours to choose from here.' } };
    return error.reason === 'needs attention'
      ? { status: 409, body: { message: `Sign in to ${connector.name} again first.`, status: 'needs attention' } }
      : { status: 409, body: { message: `This Homing isn’t set up to reach ${connector.name} any more.`, status: 'not set up' } };
  }
  const meaning = error instanceof Unanswered ? 'try later' : connector.refused(error);
  if (!meaning) return undefined;
  if (meaning === 'try later') {
    const retryAfter = (error as { retryAfter?: number }).retryAfter;
    return { status: 503, body: { message: `${connector.vendor} didn’t answer. Try again ${retryAfter ? `in ${retryAfter} ${retryAfter === 1 ? 'second' : 'seconds'}` : 'in a moment'}.`, ...(retryAfter && { retryAfter }) } };
  }
  console.error(`connections: ${connector.vendor} refused listing what an account reaches (${error instanceof Error ? error.message : String(error)})`);
  if (meaning === 'not allowed') return { status: 403, body: { message: `${connector.vendor} didn’t allow Homing to list them.` } };
  return { status: 502, body: { message: `${connector.vendor} refused. Try again later.` } };
}

/** One of the person's documents as the app lists it. */
function documentData(document: Document) {
  return { id: document.id, name: document.name, bytes: document.bytes, createdAt: document.createdAt, agent: document.agent, removedAt: document.removedAt };
}

/**
 * A document as its source view shows it: a part at a time, the part holding the place asked for,
 * as the same stretches `read` gives assistants, run from its start. Its versions, and whether it's
 * current, removed or replaced. Never more of its text than one part.
 */
async function documentPart(s: Session, id: string, at: number) {
  const document = await documentOf(s, id);
  if (!document) return null;
  const text = (await documentText(s, id)) ?? '';
  const parts = partsOf(text);
  let index = 0;
  for (const [n, start] of parts.entries()) if (start <= Math.max(0, at)) index = n;
  const from = parts[index];
  const to = parts[index + 1] ?? text.length;
  return {
    name: document.name,
    bytes: document.bytes,
    length: text.length,
    current: document.current,
    removedAt: document.removedAt,
    // The kind of the person's own place Homing fetched it from, such as their mailbox.
    keptFrom: document.keptFrom,
    // Shown without what hides text or turns it around, as an assistant reads it.
    part: { index, count: parts.length, from, to, text: withoutHidden(text.slice(from, to).replace(/\r\n?/g, '\n')), previous: index > 0 ? parts[index - 1] : null, next: parts[index + 1] ?? null },
    versions: (await versionsOf(s, id)).map((version) => ({ ...documentData(version), current: version.current, here: version.id === id })),
  };
}

/** For a passage of one of the person's documents: which document, and where in it. */
async function passageFrom(s: Session, source: { reference: string | null; passageOf: string | null }) {
  const document = source.passageOf === null ? undefined : await documentOf(s, source.passageOf);
  return document ? { id: document.id, name: document.name, at: passagePlace(source.reference), removed: document.removedAt !== null } : null;
}

function answer(res: ServerResponse, status: number, body: unknown): true {
  json(res, status, body);
  return true;
}

type Route =
  | { name: 'spaces' | 'waiting' | 'admin' | 'requests' | 'search' | 'changes' | 'create space' | 'import' | 'import preview' | 'import progress' | 'preview progress' | 'accounts' | 'model use' | 'model limit' | 'time zone' | 'catalog' | 'start connecting' }
 | { name: 'change member'; id: string; person: string }
  | { name: 'places to choose' | 'choose place'; id: string; connection: string; kind: string }
  | { name: 'remove from space'; id: string; space: string }
  | { name: 'space' | 'rename space' | 'archive space' | 'deletion' | 'delete space' | 'model processing' | 'add member' | 'conversion' | 'convert space' | 'export' | 'tasks' | 'add task' | 'change task' | 'share task' | 'pages' | 'page' | 'sources' | 'source' | 'add page' | 'add item' | 'correct item' | 'publication' | 'publish item' | 'archive page' | 'gather' | 'ungather' | 'overview' | 'write overview' | 'rules' | 'add rule' | 'skills' | 'edit rule' | 'remove rule' | 'skill' | 'includable' | 'add include' | 'remove include' | 'connections' | 'remove place' | 'revoke connection' | 'connection' | 'use connection' | 'rename connection' | 'disconnect' | 'forget registration' | 'offer registration' | 'never read' | 'conversations to choose' | 'signature' | 'set signature' | 'tools' | 'accept tool' | 'choose tools' | 'follow later' | 'document link' | 'download' | 'remove document' | 'restore document'; id: string };

function routeOf(method: string, path: string): Route | undefined {
  const match = (pattern: string) => new RegExp(`^${pattern}$`, 'i').exec(path)?.[1]?.toLowerCase();
  if (method === 'GET') {
    if (path === '/api/spaces') return { name: 'spaces' };
    if (path === '/api/waiting') return { name: 'waiting' };
    if (path === '/api/admin') return { name: 'admin' };
    if (path === '/api/requests') return { name: 'requests' };
    if (path === '/api/search') return { name: 'search' };
    if (path === '/api/changes') return { name: 'changes' };
    if (path === '/api/import') return { name: 'import progress' };
    if (path === '/api/import/preview') return { name: 'preview progress' };
    if (path === '/api/connections') return { name: 'accounts' };
    if (path === '/api/catalog') return { name: 'catalog' };
    if (path === '/api/model') return { name: 'model use' };
    // The places of a kind an account of the person's reaches, to add one to a space.
    const choosing = new RegExp(`^/api/spaces/${uuid}/connections/${uuid}/([a-z][a-z0-9_]*)$`, 'i').exec(path);
    if (choosing) return { name: 'places to choose', id: choosing[1].toLowerCase(), connection: choosing[2].toLowerCase(), kind: choosing[3] };
    for (const [name, pattern] of [
      ['space', `/api/spaces/${uuid}`],
      ['pages', `/api/spaces/${uuid}/pages`],
      ['page', `/api/pages/${uuid}`],
      ['publication', `/api/items/${uuid}/publication`],
      ['sources', `/api/spaces/${uuid}/sources`],
      ['overview', `/api/spaces/${uuid}/overview`],
      ['conversion', `/api/spaces/${uuid}/conversion`],
      ['deletion', `/api/spaces/${uuid}/deletion`],
      ['export', `/api/spaces/${uuid}/export`],
      ['tasks', `/api/spaces/${uuid}/tasks`],
      ['source', `/api/sources/${uuid}`],
      ['download', `/api/sources/${uuid}/download`],
      ['rules', `/api/spaces/${uuid}/rules`],
      ['includable', `/api/spaces/${uuid}/includable`],
      ['skills', `/api/spaces/${uuid}/skills`],
      ['skill', `/api/skills/${uuid}`],
      ['connections', `/api/spaces/${uuid}/connections`],
      ['connection', `/api/connections/${uuid}`],
      ['signature', `/api/places/${uuid}/signature`],
      ['tools', `/api/places/${uuid}/tools`],
      ['conversations to choose', `/api/places/${uuid}/never-read`],
    ] as const) {
      const id = match(pattern);
      if (id) return { name, id };
    }
  }
  if (method === 'POST') {
    if (path === '/api/spaces') return { name: 'create space' };
    if (path === '/api/import') return { name: 'import' };
    if (path === '/api/import/preview') return { name: 'import preview' };
    if (path === '/api/admin/model-limit') return { name: 'model limit' };
    if (path === '/api/me/time-zone') return { name: 'time zone' };
    if (path === '/api/connections/start') return { name: 'start connecting' };
    // Stopping using one of the person's connections in a space.
    const removing = new RegExp(`^/api/connections/${uuid}/spaces/${uuid}/remove$`, 'i').exec(path);
    if (removing) return { name: 'remove from space', id: removing[1].toLowerCase(), space: removing[2].toLowerCase() };
    const member = new RegExp(`^/api/spaces/${uuid}/members/${uuid}$`, 'i').exec(path);
    if (member) return { name: 'change member', id: member[1].toLowerCase(), person: member[2].toLowerCase() };
    // Adding a place an account of the person's reaches to a space, such as a repository.
    const choosing = new RegExp(`^/api/spaces/${uuid}/connections/${uuid}/([a-z][a-z0-9_]*)$`, 'i').exec(path);
    if (choosing) return { name: 'choose place', id: choosing[1].toLowerCase(), connection: choosing[2].toLowerCase(), kind: choosing[3] };
    for (const [name, pattern] of [
      ['rename space', `/api/spaces/${uuid}`],
      ['archive space', `/api/spaces/${uuid}/archive`],
      ['delete space', `/api/spaces/${uuid}/delete`],
      ['model processing', `/api/spaces/${uuid}/model-processing`],
      ['add member', `/api/spaces/${uuid}/members`],
      ['convert space', `/api/spaces/${uuid}/conversion`],
      ['add task', `/api/spaces/${uuid}/tasks`],
      ['change task', `/api/tasks/${uuid}`],
      ['share task', `/api/tasks/${uuid}/share`],
      ['add page', `/api/spaces/${uuid}/pages`],
      ['write overview', `/api/spaces/${uuid}/overview`],
      ['add item', `/api/pages/${uuid}/items`],
      ['gather', `/api/pages/${uuid}/gather`],
      ['ungather', `/api/pages/${uuid}/gather/remove`],
      ['correct item', `/api/items/${uuid}`],
      ['publish item', `/api/items/${uuid}/publish`],
      ['archive page', `/api/pages/${uuid}/archive`],
      ['add rule', `/api/spaces/${uuid}/rules`],
      ['edit rule', `/api/rules/${uuid}`],
      ['remove rule', `/api/rules/${uuid}/remove`],
      ['add include', `/api/spaces/${uuid}/includes`],
      ['remove include', `/api/includes/${uuid}/remove`],
      ['remove place', `/api/places/${uuid}/remove`],
      ['never read', `/api/places/${uuid}/never-read`],
      ['set signature', `/api/places/${uuid}/signature`],
      ['accept tool', `/api/places/${uuid}/tools`],
      ['choose tools', `/api/places/${uuid}/tools/choice`],
      ['follow later', `/api/places/${uuid}/tools/later`],
      ['revoke connection', `/api/connections/${uuid}/revoke`],
      ['forget registration', `/api/registrations/${uuid}/forget`],
      ['offer registration', `/api/registrations/${uuid}/offer`],
      ['use connection', `/api/connections/${uuid}/spaces`],
      ['rename connection', `/api/connections/${uuid}/name`],
      ['disconnect', `/api/connections/${uuid}/disconnect`],
      ['document link', `/api/spaces/${uuid}/documents/link`],
      ['remove document', `/api/sources/${uuid}/remove`],
      ['restore document', `/api/sources/${uuid}/restore`],
    ] as const) {
      const id = match(pattern);
      if (id) return { name, id };
    }
  }
  return undefined;
}

/**
 * When a space was archived and by whom, or the space above it it was archived with. Someone the
 * reader can't see, or a space above they can't open, stays unnamed.
 */
async function archiveOf(s: Session, space: Space) {
  if (!space.archived) return null;
  if (space.archivedAt) {
    const [row] = await s.tx<{ archivedBy: string | null }[]>`select archived_by from spaces where id = ${space.id}::uuid`;
    const names = await peopleNames(s, [row?.archivedBy ?? null]);
    return { at: space.archivedAt, by: row?.archivedBy ? (names.get(row.archivedBy) ?? null) : null, you: row?.archivedBy === personOf(s.principal), with: null };
  }
  const above = (await listSpaces(s)).find((candidate) => candidate.id === space.archivedIn);
  return { at: above?.archivedAt ?? null, by: null, you: false, with: above ? { id: above.id, name: above.name } : null };
}

/**
 * Model processing in a space, as its settings show it: when it was turned off there and by whom,
 * or the space above it it's off in, named only when the reader can open that one too.
 */
async function modelProcessingData(s: Session, spaceId: string, person: string) {
  const found = await modelProcessingOf(s, spaceId);
  if (!found) return null;
  const names = await peopleNames(s, [found.offBy]);
  const above = found.offIn ? (await listSpaces(s)).find((candidate) => candidate.id === found.offIn) : undefined;
  return {
    on: found.on,
    offAt: found.offAt,
    offBy: found.offBy ? (names.get(found.offBy) ?? null) : null,
    you: found.offBy === person,
    offAbove: found.offAbove,
    offIn: above ? { id: above.id, name: above.name } : null,
  };
}
