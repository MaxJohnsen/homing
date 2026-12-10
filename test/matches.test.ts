// Finding words in texts Homing holds in memory, such as a repository's files (spec §7): by search's
// own rule for words, each weighing as much as it's rare among the texts, and once more in a text's
// name or headings, then by how close together they come, then by name. Each match says where it is
// in the text as it is, so a reference opens there, whatever lower case or line endings do to it.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bestMatches, type Named } from '../src/matches.ts';

/** The names of the texts that match, best first. */
const names = (texts: Named[], query: string, most = 5) => bestMatches(texts, query, most).matches.map(({ index }) => texts[index].name);

test('a rare word outweighs common ones, so a question finds the text it is about first', () => {
  // Eight meeting notes ask "what is … of …", and two of them ask about another status.
  const meeting = (n: number) => ({
    name: `notes/meeting-${n}.md`,
    text: `# Meeting ${n}\n\nWhat is the plan for the rest of the quarter? Most of it is agreed.${n <= 2 ? ' What is the status of the budget? It is on hold.' : ''}\n`,
  });
  const corpus = [
    ...Array.from({ length: 8 }, (_, n) => meeting(n + 1)),
    { name: 'status/B2.md', text: '# B2 Integration\n\nStatus: on track. Cara sends the test plan by 12 December.\n' },
    { name: 'tasks.md', text: '# Tasks\n\n- B2: book the review with Cara.\n' },
  ];
  // The notes have five of the words, the card three, but B2 and status are the rare ones.
  assert.deepEqual(names(corpus, 'what is the status of B2', 3), ['status/B2.md', 'notes/meeting-1.md', 'notes/meeting-2.md']);
  // Of words equally rare, a text with more of them comes first.
  assert.deepEqual(names([{ name: 'a.md', text: 'alpha' }, { name: 'b.md', text: 'alpha beta' }, { name: 'c.md', text: 'beta' }], 'alpha beta', 1), ['b.md']);
});

test('a phrase comes before texts that merely hold all its words', () => {
  const texts = [
    { name: 'a.md', text: 'The plan for Friday: we test the new release.' },
    { name: 'b.md', text: `The rollout plan is ready. ${'More words here. '.repeat(30)}We test it on Friday.` },
    { name: 'z.md', text: 'Cara sends the test plan by 12 December.' },
  ];
  assert.deepEqual(names(texts, 'the test plan'), ['z.md', 'a.md', 'b.md']);
});

test('a word in a text’s name or a heading weighs once more, so the file named for a question comes first', () => {
  // "owns" is rarer than any word the plan has, but not than its words in its path and heading too.
  const corpus = [
    { name: 'plans/test-plan.md', text: '# Test plan for B2\n\nOwner: Cara. It covers the integration end to end.\n' },
    { name: 'notes/steering.md', text: '# Steering\n\nBen owns the next test of the backups.\n' },
    { name: 'notes/retro.md', text: '# Retro\n\nThe load test went well.\n' },
    ...Array.from({ length: 3 }, (_, n) => ({ name: `notes/weekly-${n + 1}.md`, text: `# Weekly ${n + 1}\n\nThe plan for the week was agreed.\n` })),
    ...Array.from({ length: 6 }, (_, n) => ({ name: `notes/standup-${n + 1}.md`, text: `# Standup ${n + 1}\n\nThe team met and shared updates.\n` })),
  ];
  assert.deepEqual(names(corpus, 'who owns the test plan', 2), ['plans/test-plan.md', 'notes/steering.md']);
  // As close: the one whose heading has both words, then the one whose path has one.
  const close = [
    { name: 'a.md', text: '  budget review\n' },
    { name: 'b.md', text: '# budget review\n' },
    { name: 'aa/notes.md', text: '  budget review\n' },
    { name: 'zz/budget.md', text: '  budget review\n' },
  ];
  assert.deepEqual(names(close, 'budget review'), ['b.md', 'zz/budget.md', 'a.md', 'aa/notes.md']);
});

test('texts that weigh the same rank by how close their words come, then by name', () => {
  // Closer comes first, whatever the names say.
  assert.deepEqual(names([{ name: 'a.md', text: 'budget and then much later the review' }, { name: 'z.md', text: 'budget review' }], 'budget review'), ['z.md', 'a.md']);
  assert.deepEqual(names([{ name: 'b.md', text: 'budget review' }, { name: 'a.md', text: 'budget review' }], 'budget review'), ['a.md', 'b.md']);
});

test('short words match only whole, longer ones by how a word starts, and never inside a word', () => {
  const texts = [
    { name: 'island.md', text: 'This island has no harbor.' },
    { name: 'plans.md', text: 'The planning starts Monday.' },
    { name: 'airplane.md', text: 'An airplane hangar.' },
  ];
  assert.deepEqual(names(texts, 'is'), []);
  assert.deepEqual(names(texts, 'plan'), ['plans.md']);
  // Where a short word is whole, the match is there, not in a word that starts with it.
  const [whole] = bestMatches([{ name: 'a.md', text: 'This island is far.' }], 'is', 5).matches;
  assert.equal(whole.at, 'This island '.length);
});

test('a match says where it is in the text as it is, whatever lower case, line endings and a byte order mark do', () => {
  // İ is one character, and two in lower case, so places in the lower-case copy run ahead of the text's, here by 600.
  const turkish = `${'İstanbul İzmir İnegöl\n'.repeat(200)}The B2 review is in İzmir.\n`;
  const crlf = `﻿# Notes\r\n\r\n${'A line about something else entirely.\r\n'.repeat(60)}The B2 review moved to Friday.\r\n`;
  for (const text of [turkish, crlf]) {
    const [match] = bestMatches([{ name: 'notes.md', text }], 'B2 review', 5).matches;
    assert.equal(text.slice(match.at, match.at + 'B2 review'.length), 'B2 review');
    // Where to read from is a line's start, about 1,000 characters before it, which opens with the match in it.
    assert.ok(match.from > 0 && match.from <= match.at && match.at - match.from <= 1_000 && text[match.from - 1] === '\n', `${match.from} ${match.at}`);
    assert.ok(match.snippet.includes('B2 review'), match.snippet);
  }
});

test('five show, and it says how many match in all', () => {
  const texts = Array.from({ length: 8 }, (_, n) => ({ name: `animals/${n}.md`, text: `An okapi, number ${n}.` }));
  const { matches, total } = bestMatches(texts, 'okapi', 5);
  assert.equal(matches.length, 5);
  assert.equal(total, 8);
});
