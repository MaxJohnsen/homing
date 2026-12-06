// How big a page is (spec §9). An assistant learning from a mailbox kept adding to a page it couldn't
// see the size of, so wherever Homing lists a space's pages to an assistant, each says how many items
// it holds for the person: the current ones they see, shared and their own, as `read` shows them.
// Ana and Cara work in Acme: each counts what's shared and what's their own, never the other's.

import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { authDatabaseUrl } from '../src/db.ts';
import { addSource, createPage, supersedeItem, writeItem } from '../src/knowledge.ts';
import { startServer, type Homing } from '../src/server.ts';
import { addMember, createSpace } from '../src/spaces.ts';
import { Assistant, assistants, testAssistants } from './assistant.ts';
import { as, db, member, share, type Member } from './helpers.ts';
import { inTestDatabase } from './reset.ts';

let homing: Homing;

before(async () => {
  homing = await startServer(db, { port: 0, host: '127.0.0.1', authDatabase: inTestDatabase(authDatabaseUrl), ...testAssistants });
});

after(() => homing.close());

async function assistantOf(who: Member) {
  const assistant = new Assistant(homing.url, assistants.claude);
  await assistant.connect(who.browser);
  return assistant.open();
}

const savedAs = (answer: { text: string; failed: boolean }) => {
  assert.ok(!answer.failed, answer.text);
  return /as item:([0-9a-f-]{36})/.exec(answer.text)![1];
};

test('the pages listed to an assistant say how many items each holds, as its person sees them', async () => {
  const [ana, cara] = [await member(homing.url, 'Ana'), await member(homing.url, 'Cara')];
  const { acme, course, salary, shared } = await as(ana, async (s) => {
    const acme = await createSpace(s, { name: 'Acme' });
    await addMember(s, acme, cara.id);
    const course = await createPage(s, { spaceId: acme, title: 'Course of things', shared: true });
    const shared = [];
    for (const body of ['Acme began working with Northwind in 2021.', 'The first contract was signed in March 2022.', 'Northwind renewed in 2024.']) {
      shared.push((await writeItem(s, { pageId: course, body, shared: true })).id);
    }
    // Ana's own update of one of them stands in its place for her, so it counts once.
    await supersedeItem(s, shared[2], { body: 'Northwind renewed for three years in 2024.' });
    const salary = await createPage(s, { spaceId: acme, title: 'Salary talks' });
    await writeItem(s, { pageId: salary, body: 'Ana asks for a raise in May.' });
    return { acme, course, salary, shared };
  });
  const [claude, carasClaude] = [await assistantOf(ana), await assistantOf(cara)];

  // Her assistant adds four items of her own, then replaces three of them with one: the three leave the
  // page, and the marks that remove them aren't items.
  const write = async (text: string) => savedAs(await claude.call('remember', { space: `space:${acme}`, page: `page:${course}`, text }));
  const told = [await write('In 2022 Acme ran the pilot in Bergen.'), await write('The pilot ended in June 2022.'), await write('Northwind praised the pilot.')];
  await write('Acme and Northwind meet every spring.');
  savedAs(await claude.call('remember', { replaces: told.map((item) => `item:${item}`), text: 'Acme ran the pilot in Bergen until June 2022, and Northwind praised it.' }));
  // One she shares resting on her own email is shared as a copy, which shows for it from then on, so
  // it counts once for her too.
  const contact = await as(ana, async (s) => {
    const email = await addSource(s, { spaceId: acme, reference: 'An email', excerpt: 'Gunnar Lie is your contact at Northwind.' });
    return (await writeItem(s, { pageId: course, body: 'Northwind’s contact is Gunnar Lie.', sources: [email.id] })).id;
  });
  assert.notEqual(await share(ana, contact), contact);
  // And Cara keeps a note of her own there, which Ana doesn't see.
  await as(cara, (s) => writeItem(s, { pageId: course, body: 'Cara thinks Gunnar may leave Northwind.' }));

  const listed = async (chat: typeof claude, tool: 'context' | 'read') =>
    (await (tool === 'context' ? chat.call('context', { request: 'Northwind', space: `space:${acme}` }) : chat.call('read', { ref: `space:${acme}` }))).text.split('\n');
  for (const tool of ['context', 'read'] as const) {
    const forAna = await listed(claude, tool);
    // The four shared, the folded one, the one left over, and nothing of Cara's.
    assert.ok(forAna.includes(`- Course of things, page:${course}, 6 items`), forAna.join('\n'));
    assert.ok(forAna.includes(`- Salary talks, page:${salary}, 1 item`), forAna.join('\n'));
    const forCara = await listed(carasClaude, tool);
    // The four shared, as they were before Ana's update, and her own.
    assert.ok(forCara.includes(`- Course of things, page:${course}, 5 items`), forCara.join('\n'));
    assert.ok(!forCara.some((line) => line.includes('Salary talks')), forCara.join('\n'));
  }

  // Each is the number of items reading the page shows them.
  for (const [chat, count] of [[claude, 6], [carasClaude, 5]] as const) {
    const read = (await chat.call('read', { ref: `page:${course}` })).text;
    assert.equal(read.split('\n').filter((line) => line.startsWith('- ')).length, count, read);
  }
  assert.ok((await carasClaude.call('read', { ref: `item:${shared[2]}` })).text.startsWith('Northwind renewed in 2024.'));
  await claude.close();
  await carasClaude.close();
});
