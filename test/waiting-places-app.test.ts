// What waits in places of a kind besides a mailbox and a calendar (spec §9), through Ledger made to
// say what waits in a company: its places are asked all at once, so two late ones hold the answer up
// no longer than one; an answer Homing can't frame, such as one with a time that isn't one, is that
// place's alone, and says only that something went wrong there; and however many places a person
// has, the section never takes more than 3,000 characters.

import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { connectorsFor } from '../src/connectors.ts';
import { authDatabaseUrl } from '../src/db.ts';
import { choosePlace } from '../src/places.ts';
import { developmentSecret, startServer, type Homing } from '../src/server.ts';
import { createSpace } from '../src/spaces.ts';
import { addTask } from '../src/tasks.ts';
import { vault } from '../src/vault.ts';
import { Assistant, testAssistants } from './assistant.ts';
import { admin, as, db, member, type Member, startConnecting, listingWith } from './helpers.ts';
import { Ledger } from './ledger.ts';
import { inTestDatabase } from './reset.ts';

let ledger: Ledger;
let homing: Homing;

before(async () => {
  ledger = new Ledger({ waiting: true });
  homing = await startServer(db, { port: 0, host: '127.0.0.1', authDatabase: inTestDatabase(authDatabaseUrl), connectors: [ledger.connector], catalog: listingWith({ id: 'ledger', name: 'Ledger' }), ...testAssistants });
});

after(() => homing.close());

/** Ana in Acme, with a task due today, and her Ledger account, which reaches these companies, each chosen in Acme. Her assistant, and the companies' ids and places. */
async function world(companies: string[]) {
  const ana = await member(homing.url, 'Ana');
  const acme = await as(ana, (s) => createSpace(s, { name: 'Acme' }));
  await as({ person: ana.id, direct: true }, (s) => addTask(s, { spaceId: acme, title: 'Book the kickoff room', due: new Date().toISOString().slice(0, 10) }));
  const account = ledger.account(ana.name, companies);
  const places = await connectLedger(ana, acme, account);
  const assistant = new Assistant(homing.url);
  await assistant.connect(ana.browser);
  return { ana, acme, companies: account.companies.map((company, at) => ({ id: company.id, place: places[at] })), claude: await assistant.open() };
}

/** Someone connects their Ledger account in a space and chooses each company it reaches there. Their places, in the companies' order. */
async function connectLedger(who: Member, space: string, account: ReturnType<Ledger['account']>): Promise<string[]> {
  const started = await startConnecting(who, 'ledger', space);
  const callback = new URL(ledger.signIn(started.body.url as string, account));
  await who.browser.fetch(callback.pathname + callback.search);
  const [{ id }] = await admin<{ id: string }[]>`select id from connections where person_id = ${who.id} and account = ${account.id} and revoked_at is null`;
  const broker = { sql: db, vault: vault(developmentSecret), connectors: connectorsFor({}, [ledger.connector]) };
  const places: string[] = [];
  for (const company of account.companies) places.push((await choosePlace(broker, { person: who.id, direct: true }, space, id, 'company', company.id))!);
  return places;
}

/** The section of a `context` answer saying what waits for the user. */
function waitingIn(text: string): string {
  const at = text.indexOf('## Waiting for the user');
  assert.ok(at >= 0, text);
  const end = text.indexOf('\n\n## ', at);
  return text.slice(at, end < 0 ? undefined : end);
}

/** An invoice waiting for approval, as Ledger lists it. */
const invoice = (number: string, at = new Date()) => ({ id: number, title: number, at, author: { name: 'Beta Billing', address: 'billing@beta.test' }, audience: 'unknown', preview: '', where: null, marks: ['overdue'] });
const toApprove = { one: 'invoice to approve', many: 'invoices to approve' };

test('places are asked all at once: two that are late hold context up no longer than one, each with its line', async () => {
  const { acme, companies, claude } = await world(['Acme AS', 'Acme Holding']);
  for (const company of companies) ledger.waits.set(company.id, () => new Promise((resolve) => setTimeout(() => resolve([]), 6_000)));
  const began = performance.now();
  const answer = await claude.call('context', { request: 'What is waiting for me?', space: `space:${acme}` });
  const took = performance.now() - began;
  assert.ok(took < 3_000, `${Math.round(took)} ms`);
  const section = waitingIn(answer.text);
  for (const [name, { place }] of [['Acme AS', companies[0]], ['Acme Holding', companies[1]]] as const) {
    assert.ok(section.includes(`\n- Company "${name}" in Acme didn't answer within 2.5 seconds, so this leaves it out: \`search\` with \`place\` set to place:${place} reaches it with more time.`), section);
  }
  await claude.close();
});

test("an answer Homing can't frame is that place's alone: it says something went wrong there, and the rest comes whole", async () => {
  const { acme, companies, claude } = await world(['Acme AS', 'Acme Holding', 'Acme Invest']);
  // One gives an invoice whose time isn't one, one a list that doesn't say what it is, and one answers as it should, with an invoice
  // without a number, which shows no empty quotes.
  ledger.waits.set(companies[0].id, async () => [{ what: toApprove, listed: [invoice('INV-1', new Date('soon'))], more: false, rest: {} }]);
  ledger.waits.set(companies[1].id, async () => [{ listed: [invoice('INV-2')], more: false, rest: {} }]);
  ledger.waits.set(companies[2].id, async () => [{ what: toApprove, listed: [invoice('INV-3'), { ...invoice('INV-4'), title: null }], more: false, rest: {} }]);
  const answer = await claude.call('context', { request: 'What is waiting for me?', space: `space:${acme}` });
  assert.ok(!answer.failed, answer.text);
  const section = waitingIn(answer.text);
  for (const name of ['Acme AS', 'Acme Holding']) {
    assert.ok(section.includes(`\n- Something went wrong searching the user's company "${name}", so this leaves it out. Try again later.`), section);
  }
  assert.match(section, /\n- Company "Acme Invest" in Acme: 2 invoices to approve, 2 overdue: today \d\d:\d\d from "Beta Billing" <billing@beta\.test>, "INV-3", overdue; today \d\d:\d\d from "Beta Billing" <billing@beta\.test>, without a number, overdue\.$/);
  assert.match(section, /\n- Tasks: 1 due today or overdue: Book the kickoff room /);
  assert.doesNotMatch(answer.text, /Invalid time value|Cannot read properties|undefined/);
  assert.match(answer.text, /^# Acme\n[\s\S]*\n## Open tasks\n[\s\S]*\n## Pages\n/);
  await claude.close();
});

test('the section never takes more than 3,000 characters: past that, places that fit give counts only, and the rest are counted on a last line', async () => {
  const names = Array.from({ length: 10 }, (_, at) => `Acme ${at + 1} ${'Holding '.repeat(10).trim()}`);
  const { acme, companies, claude } = await world(names);
  const page = Array.from({ length: 25 }, (_, at) => invoice(`INV-${String(at).padStart(4, '0')} ${'for the kickoff '.repeat(6).trim()}`));
  for (const company of companies) ledger.waits.set(company.id, async () => [{ what: toApprove, listed: page, more: true, rest: { in: 'approvals' } }]);
  const section = waitingIn((await claude.call('context', { request: 'What is waiting for me?', space: `space:${acme}` })).text);
  assert.ok(section.length <= 3_000, `${section.length} characters\n${section}`);
  const shown = section.split('\n').filter((line) => line.startsWith('- Company '));
  const left = /\n- (\d+) more of the user's places are left out, to keep this short: `search` without `place` reaches them too\.$/.exec(section);
  assert.ok(left && shown.length + Number(left[1]) === 10, section);
  assert.ok(shown.every((line) => line.includes(': 25 or more invoices to approve; the newest 25 have 25 overdue. `search` with `in` set to approvals ')), section);
  await claude.close();
});
