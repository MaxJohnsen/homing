// What a service's page says of its tools (docs/design.md, Connections): each choice counted, in the
// singular, for a server that marks none of its tools as only reading and for one that marks all; the
// question before Everything; the notice of tools that ask first again and what Allow all takes; and the
// counts under Set apart and a search. Pure logic, so it's tested case by case.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { againAsked, apartSaid, choiceSaid, countsOf, everythingAsked, introSaid, laterAsked, laterSaid, matchesSaid, named, noticedSaid, noticeOf, restSaid } from '../web/src/lib/service-tools.ts';

const tripletex = named('Tripletex');
const counts = (reads: number, changes: number, apart = 0) => ({ all: reads + changes, reads, changes, apart });

test('each choice says what it means, counted, as the server lists its tools', () => {
  const many = counts(71, 102);
  assert.equal(introSaid(many, tripletex), 'Tripletex lists 173 tools, and says itself which of them only read. One that asks you first reaches you in the conversation, where you run it once, always allow it or decline.');
  assert.equal(choiceSaid('nothing', many, tripletex, 'reads'), 'Every tool asks you first.');
  assert.equal(choiceSaid('reads', many, tripletex, 'reads'), 'The 71 tools Tripletex marks as only reading run without asking you. The 102 that change something, or that it doesn’t mark, ask you first.');
  assert.equal(choiceSaid('everything', many, tripletex, 'reads'), 'All 173 run without asking you, the 102 that change something too. Homing can’t undo what they do.');
});

test('a choice says it in the singular for one tool of a kind, and for a service with one tool', () => {
  assert.equal(introSaid(counts(1, 0), tripletex), 'Tripletex lists 1 tool, and says itself whether it only reads. One that asks you first reaches you in the conversation, where you run it once, always allow it or decline.');
  assert.equal(choiceSaid('reads', counts(1, 3), tripletex, 'nothing'), 'The one tool Tripletex marks as only reading runs without asking you. The 3 that change something, or that it doesn’t mark, ask you first.');
  assert.equal(choiceSaid('reads', counts(4, 1), tripletex, 'nothing'), 'The 4 tools Tripletex marks as only reading run without asking you. The one that changes something, or that it doesn’t mark, asks you first.');
  assert.equal(choiceSaid('everything', counts(4, 1), tripletex, 'nothing'), 'All 5 run without asking you, the one that changes something too. Homing can’t undo what they do.');
  assert.equal(choiceSaid('reads', counts(1, 0), tripletex, 'nothing'), 'Tripletex marks its one tool as only reading, so it runs without asking you.');
  assert.equal(choiceSaid('everything', counts(0, 1), tripletex, 'nothing'), 'Its one tool runs without asking you, though it changes something. Homing can’t undo what it does.');
});

test('a server that marks none of its tools as only reading, and one that marks all, say so', () => {
  assert.equal(choiceSaid('reads', counts(0, 14), named(null), 'nothing'), 'Its server marks none of its tools as only reading, so every tool asks you first.');
  assert.equal(choiceSaid('everything', counts(0, 14), named(null), 'nothing'), 'All 14 run without asking you, though its server marks none as only reading. Homing can’t undo what they do.');
  assert.equal(choiceSaid('reads', counts(4, 0), tripletex, 'nothing'), 'Tripletex marks all 4 of its tools as only reading, so they run without asking you.');
  assert.equal(choiceSaid('reads', counts(2, 3), named(null), 'nothing'), 'The 2 tools its server marks as only reading run without asking you. The 3 that change something, or that it doesn’t mark, ask you first.');
  assert.equal(choiceSaid('everything', counts(4, 0), tripletex, 'nothing'), 'All 4 run without asking you.');
});

test('while tools are set apart, each choice not made says they follow it too', () => {
  assert.equal(choiceSaid('nothing', counts(71, 102, 5), tripletex, 'reads'), 'Every tool asks you first. The 5 tools you set apart follow it too.');
  assert.equal(choiceSaid('everything', counts(71, 102, 1), tripletex, 'reads'), 'All 173 run without asking you, the 102 that change something too. Homing can’t undo what they do. The tool you set apart follows it too.');
  assert.equal(choiceSaid('reads', counts(71, 102, 5), tripletex, 'reads'), 'The 71 tools Tripletex marks as only reading run without asking you. The 102 that change something, or that it doesn’t mark, ask you first.');
});

test('Everything asks first, counting what changes something, and says what a later tool does', () => {
  assert.deepEqual(everythingAsked(counts(71, 102), tripletex, false), {
    question: 'Let all 173 run without asking you?',
    said: '102 of them change something in Tripletex, or Tripletex doesn’t say they only read. Your assistant can then run any of them whenever it decides to, as Tripletex lists them now, and Homing won’t ask you first or be able to undo what they do. A tool Tripletex adds or changes later still asks you first.',
    button: 'Allow all 173',
  });
  const both = everythingAsked(counts(1, 1), named(null), true);
  assert.deepEqual([both.question, both.button], ['Let both run without asking you?', 'Allow both']);
  assert.equal(both.said, 'One of them changes something there, or its server doesn’t say it only reads. Your assistant can then run any of them whenever it decides to, as its server lists them now, and Homing won’t ask you first or be able to undo what they do. A tool its server adds or changes later runs without asking you too.');
});

test('the tick box says what it does off and on, what it asks first, and what the server added or changed', () => {
  assert.equal(laterSaid(false, tripletex), 'Without this, a tool Tripletex adds, or changes after you allowed it, asks you first until you allow it.');
  assert.equal(laterSaid(true, tripletex), 'A tool Tripletex adds or changes runs without asking you where the choice above covers it. Homing says here what changed.');
  assert.equal(laterAsked('reads', tripletex).said, 'Now, a tool runs without asking you only while Tripletex lists it exactly as when you allowed it. With this, a tool Tripletex adds, rewords or gives new inputs runs without asking you too, where the choice above covers it: today, the tools it marks as only reading. Homing takes Tripletex’s word for which tools only read, and can’t check it. A tool you set apart keeps its own setting, and Homing says here what changed.');
  const what = (added: number, changed: number) => [...Array.from({ length: added }, () => ({ what: 'added' as const })), ...Array.from({ length: changed }, () => ({ what: 'changed' as const }))];
  assert.equal(noticedSaid(what(2, 5), 'December 12', tripletex), 'Tripletex added 2 tools and changed 5 in the last 30 days, the last on December 12. They follow the choice above.');
  assert.equal(noticedSaid(what(0, 3), 'December 12', tripletex), 'Tripletex changed 3 tools in the last 30 days, the last on December 12. They follow the choice above.');
  assert.equal(noticedSaid(what(1, 0), 'December 12', tripletex), 'Tripletex added 1 tool in the last 30 days, on December 12. It follows the choice above.');
});

test('the notice counts what changed and what was added, and Allow all again leaves out a tool that lost its mark', () => {
  const tool = (name: string, why: 'changed' | 'unmarked' | 'added' | null, onlyReads = true) => ({ name, why, onlyReads, apart: false });
  const changed = [tool('get_supplier_invoice', 'changed'), tool('get_reconciliation_pdf', 'unmarked', false), tool('search_ledger_postings', 'changed'), tool('clock_in', 'changed', false), tool('execute_hour_registration', 'changed', false), tool('get_invoice', null)];
  const notice = noticeOf(changed, tripletex);
  assert.equal(notice.said, 'Tripletex changed 5 tools since you allowed them, so they ask you first again.');
  assert.deepEqual([notice.allowAll, notice.again.map((one) => one.name)], ['Allow all 4 again', ['get_supplier_invoice', 'search_ledger_postings', 'clock_in', 'execute_hour_registration']]);
  assert.equal(notice.waiting.at(-1)!.name, 'get_reconciliation_pdf');
  assert.equal(notice.leftOut, 'Allowing all 4 again leaves out get_reconciliation_pdf. Always allow asks first, as for any tool that changes something.');
  assert.equal(againAsked(notice.again, tripletex, false).question, 'Let all 4 run without asking you again?');
  assert.ok(againAsked(notice.again, tripletex, false).said.startsWith('They changed since you allowed them. 2 of them change something in Tripletex, or Tripletex doesn’t say they only read.'));

  const one = noticeOf([tool('get_issue', 'changed')], named('Linear'));
  assert.deepEqual([one.said, one.allowAll, one.leftOut], ['Linear changed get_issue since you allowed it, so it asks you first again.', 'Allow again', undefined]);
  assert.equal(noticeOf([tool('get_issue', 'unmarked', false)], named('Linear')).allowAll, 'Always allow');
  const two = noticeOf([tool('save_comment', 'changed', false), tool('list_issues', 'unmarked', false)], named('Linear'));
  assert.deepEqual([two.allowAll, two.single?.name, two.leftOut], ['Allow save_comment again', 'save_comment', 'Allowing save_comment again leaves out list_issues. Always allow asks first, as for any tool that changes something.']);

  const added = noticeOf([tool('get_time_utilisation', 'added'), tool('list_open_timesheets', 'added'), ...changed.slice(2, 5)], tripletex);
  assert.deepEqual([added.said, added.allowAll], ['Tripletex added 2 tools, and changed 3 since you allowed them, so they ask you first.', 'Allow all 5']);
  assert.equal(againAsked(added.again, tripletex, true).question, 'Let all 5 run without asking you?');
  assert.deepEqual([noticeOf([tool('a', 'added'), tool('b', 'added')], tripletex).said, noticeOf([tool('a', 'added'), tool('b', 'added')], tripletex).allowAll], ['Tripletex added 2 tools, so they ask you first.', 'Allow both']);
  assert.equal(noticeOf([tool('a', null)], tripletex).waiting.length, 0);
});

test('Set apart, a search and a list count their tools, and the rest is a step away', () => {
  assert.deepEqual([apartSaid(0), apartSaid(1), apartSaid(5)], ['Every tool follows the choice above.', '1 tool doesn’t follow the choice above.', '5 tools don’t follow the choice above.']);
  assert.deepEqual([matchesSaid(0, 'payroll'), matchesSaid(1, 'payslip'), matchesSaid(8, 'payment')], ['No tool matches “payroll”.', '1 tool matches “payslip”.', '8 tools match “payment”.']);
  assert.deepEqual([restSaid(5, 71), restSaid(5, 10), restSaid(5, 8), restSaid(5, 6)], ['Show all 71', 'Show all 10', 'Show the other 3', 'Show the other one']);
  assert.deepEqual(countsOf([{ onlyReads: true, apart: true }, { onlyReads: false, apart: false }, { onlyReads: false, apart: true }]), { all: 3, reads: 1, changes: 2, apart: 2 });
});
