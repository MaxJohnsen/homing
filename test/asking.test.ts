// What Homing asks in the conversation for each kind of proposal (spec §6): a plain choice is asked
// with the buttons of its card, word for word, and anything that needs more than a choice, can
// only be declined, or has nothing left to decide, isn't asked.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { questionOf } from '../src/asking.ts';

type Shown = Parameters<typeof questionOf>[0];
type ProposalData = Record<string, any>;

/** A proposal waiting for Ana in Acme, as its card shows it, with the parts of one kind. */
const proposal = (parts: Partial<ProposalData>): Shown =>
  ({
    id: crypto.randomUUID(), assistant: 'Claude', spaceId: crypto.randomUUID(), space: 'Acme', personal: false, within: null, kind: 'preference', text: null, rule: null,
    shared: true, onlyHere: false, state: 'open', request: null, why: null, decidedBy: null, withdrawnBy: null, movedTo: null, suggestion: null, member: null,
    publication: null, archive: null, conversion: null, move: null, task: null, page: null, send: null, run: null, include: null, included: null, plan: null, alreadyApplies: [],
    ...parts,
  }) as never;

const audience = { people: 3, above: false };
const member = (change: 'add' | 'make admin' | 'make member' | 'remove') => ({ action: 'members' as const, member: { change, name: 'Cara Lund', email: null, found: true, inSpace: change !== 'add', through: null, why: null } });
const page = (archived: boolean) => ({ id: crypto.randomUUID(), title: 'Old plans', archived, shared: true, stands: true, shown: 'p', asked: false, why: null });
const included = { open: true, space: { id: crypto.randomUUID(), name: 'Standards' }, rules: [{ kind: 'preference' as const, text: 'Use the house style', yours: false }], skill: null, current: true, shown: 'i' };
const sending = { outcome: null, endedAt: null, problem: null, shown: 's', from: 'ana@acme.no', personal: false, link: null };
const effects = {
  inside: 0, gain: [{ name: 'Ben Ek' }], lose: [], gainAbove: false, loseAbove: false, admins: [], notAdmins: [], rulesStart: [], rulesStop: [], skillsStart: [], skillsStop: [],
  archived: { now: false, after: false, with: null }, modelOff: { now: false, after: false },
};

const asked: Record<string, Partial<ProposalData>> = {
  'a new rule': { action: 'add', text: 'Write reports in Norwegian', shared: false, alreadyApplies: [{ kind: 'requirement', text: 'Answer within a day', from: 'Acme' }] },
  'a changed rule': { action: 'change', rule: { text: 'Write reports in English', current: true }, text: 'Write reports in Norwegian' },
  'a removed rule': { action: 'remove', kind: 'requirement', rule: { text: 'Answer within a day', current: true } },
  'a request to the admins': { action: 'add', text: 'Write reports in Norwegian', request: { yours: true, sent: false, by: null, why: 'Clients read Norwegian.', emailed: null, admins: ['Ben Ek'] } },
  'including rules': { action: 'include', included: 'rules', include: included },
  'including a skill': { action: 'include', included: 'skill', include: { ...included, space: null, rules: [], skill: { pageId: crypto.randomUUID(), name: 'invoice', description: 'Writes invoices', from: 'Standards' } } },
  'no longer including rules': { action: 'exclude', included: 'rules', include: included },
  'adding someone': member('add'),
  'making someone an admin': member('make admin'),
  'making an admin a member': member('make member'),
  'removing someone': member('remove'),
  'sharing an item': { action: 'publish', publication: { text: 'Gunnar wants it by Friday', page: 'Northwind', pageId: crypto.randomUUID(), hidden: [], hiddenUnseen: 0, copy: false, sharesTitle: false, sharedText: null, current: true, readFrom: 'mailbox', why: null, audience } },
  'sharing a task': { action: 'task', task: { title: 'Book the review', description: null, due: '2027-01-12', done: false, shared: false, shown: 't', why: null, audience } },
  'archiving a space': { action: 'archive', archive: { spaces: 2, private: false, archived: false, stands: true, asked: true, why: 'The project ended.' } },
  'archiving a page': { action: 'archive page', page: page(false) },
  'reopening a page': { action: 'reopen page', page: page(true) },
  'moving a space': { action: 'move', move: { from: { name: 'Clients', path: 'Minus 1 › Clients' }, into: { name: 'Archive', path: 'Minus 1 › Archive' }, effects, problem: null, shown: 'm', why: null } },
  'an email': {
    action: 'send',
    send: {
      ...sending, what: 'email', kind: 'reply', to: [{ name: 'Gunnar Lie', address: 'gunnar@northwind.no', outside: true }], cc: [], bcc: [], subject: 'Re: Budget 2027', text: 'Friday works.',
      quoting: { from: { name: 'Gunnar Lie', address: 'gunnar@northwind.no' }, at: '2026-12-01T09:00:00Z', subject: 'Budget 2027' }, attachments: [{ name: 'Budget 2027.xlsx', inline: false }, { name: null, inline: true }], draft: null,
    },
  },
  'an invitation': {
    action: 'send',
    send: {
      ...sending, what: 'invitation', subject: 'Workshop', start: '2027-01-12T09:00:00Z', end: '2027-01-12T10:00:00Z', allDay: false, days: null, zone: 'Europe/Oslo', where: 'Room 1', teams: true, organizer: null,
      attendees: [{ name: 'Ben Ek', address: 'ben@beta.test', outside: true }], optional: [], removed: [], rooms: [], text: 'The agenda follows.', changes: [], answer: null,
    },
  },
  'a message': {
    action: 'send',
    send: {
      ...sending, from: 'acme.slack.com', what: 'message', app: 'Slack', where: { sort: 'channel', name: 'acme-launch', private: true, shared: true }, people: 37,
      answers: { by: { name: 'Cara Lund', address: null }, at: '2026-12-04T13:02:00Z', edited: true, reply: false, text: 'Review moved to 19 December. …' }, goes: 'under it', text: 'Thanks Cara,\nthe 19th works.',
    },
  },
  'a direct message': {
    action: 'send',
    send: {
      ...sending, from: 'acme.slack.com', what: 'message', app: 'Slack', where: { sort: 'direct message', people: [{ name: 'Ben', address: null }] }, people: 2, answers: null, goes: 'conversation',
      person: { name: 'Ben', full: 'Ben Moe', title: 'Product designer', external: false, starts: true }, text: 'Hi Ben.',
    },
  },
  'a tool to run': { action: 'run', run: { tool: 'save_issue', service: 'Acme’s Linear', onlyReads: false, said: null, arguments: { team: 'WEB' }, removed: false, allowed: false, outcome: null, endedAt: null, result: null, shown: 'f' } },
};

/** Each kind's buttons on its card (web/src/lib/proposals.ts), in their order. */
const buttons: Record<keyof typeof asked, string[]> = {
  'a new rule': ['Add rule', 'Don’t add'],
  'a changed rule': ['Change rule', 'Don’t change'],
  'a removed rule': ['Remove rule', 'Keep it'],
  'a request to the admins': ['Send request', 'Don’t send'],
  'including rules': ['Include', 'Don’t include'],
  'including a skill': ['Include', 'Don’t include'],
  'no longer including rules': ['Stop including', 'Keep it'],
  'adding someone': ['Add', 'Don’t add'],
  'making someone an admin': ['Make admin', 'Keep as member'],
  'making an admin a member': ['Make member', 'Keep as admin'],
  'removing someone': ['Remove', 'Keep them'],
  'sharing an item': ['Share with Acme', 'Don’t share'],
  'sharing a task': ['Share with Acme', 'Don’t share'],
  'archiving a space': ['Archive', 'Keep it open'],
  'archiving a page': ['Archive', 'Keep it open'],
  'reopening a page': ['Reopen', 'Keep it archived'],
  'moving a space': ['Move', 'Keep it where it is'],
  'an email': ['Send', 'Don’t send'],
  'an invitation': ['Send', 'Don’t send'],
  'a message': ['Send', 'Don’t send'],
  'a direct message': ['Send', 'Don’t send'],
  'a tool to run': ['Run once', 'Always allow save_issue', 'Decline'],
};

test('each plain choice is asked with its card’s buttons, word for word', () => {
  for (const [kind, parts] of Object.entries(asked)) {
    const question = questionOf(proposal(parts), 'Europe/Oslo');
    assert.ok(question, kind);
    assert.deepEqual(question.choices.map((choice) => choice.title), buttons[kind], kind);
    assert.deepEqual(question.choices.map((choice) => choice.const), parts.run ? ['approve', 'always', 'reject'] : ['approve', 'reject'], kind);
  }
});

test('a question says what the decision page says: the question, who wants it and why, the exact change set apart, and what it means', () => {
  assert.equal(
    questionOf(proposal(asked['a request to the admins']), 'UTC')!.message,
    [
      'Ask the admins of Acme for this change?',
      'Claude wants to ask the admins of Acme to add a rule.',
      '“Clients read Norwegian.”',
      'Preference:\n> Write reports in Norwegian',
      'It applies to Acme and every space under it, including spaces you can’t open, and wherever its rules are included.',
      'Only the admins of Acme change its shared rules, so this asks them. Nothing changes until one of them approves it.',
    ].join('\n\n'),
  );
  // An invitation's time is in the person's own time zone, as its page shows it.
  const invitation = questionOf(proposal(asked['an invitation']), 'Europe/Oslo')!.message;
  assert.ok(invitation.startsWith('Send this invitation from ana@acme.no?\n\nClaude prepared it for you as an invitation to a new meeting.\n\n'), invitation);
  assert.ok(invitation.includes('\nWhen: Tue, Jan 12, 10:00 AM – 11:00 AM GMT+1\nWhere: Room 1\nTeams: With a Teams link\nTo: Ben Ek <ben@beta.test> (Outside acme.no)\n'), invitation);
  // A message says where it goes, about how many are in it, and the message it answers, in the person's own time zone.
  assert.equal(
    questionOf(proposal(asked['a message']), 'Europe/Oslo')!.message,
    [
      'Send this message as you in acme.slack.com?',
      'Claude wrote it for you as a reply.',
      'To: “acme-launch”, a private channel. About 40 people are in it, some from another organization.',
      'In answer to: Cara Lund, Dec 4, 2:02 PM, edited: “Review moved to 19 December. …”. It goes in the thread under it.',
      'Its text:\n> Thanks Cara,\n> the 19th works.',
      'It isn’t in Slack until you send it.',
      'Only you can send it, and Claude can’t do it for you. It goes once, exactly as shown.',
    ].join('\n\n'),
  );
  // A message to someone by their name says who, with their full name, title and workspace, and that it starts a conversation with them.
  assert.equal(
    questionOf(proposal(asked['a direct message']), 'UTC')!.message,
    [
      'Send this message as you in acme.slack.com?',
      'Claude wrote it for you as a new message.',
      'To: Ben (Ben Moe), Product designer, in acme.slack.com. You have no conversation with Ben yet: this starts one.',
      'Its text:\n> Hi Ben.',
      'It isn’t in Slack until you send it.',
      'Only you can send it, and Claude can’t do it for you. It goes once, exactly as shown.',
    ].join('\n\n'),
  );
  // A reply says what it quotes and takes along.
  const email = questionOf(proposal(asked['an email']), 'UTC')!.message;
  assert.ok(email.includes('Below it, the thread it answers, starting with Gunnar Lie’s email of December 1, 2026, “Budget 2027”.\n\nIt takes along Budget 2027.xlsx and an image in the text.'), email);
});

test('what needs more than a choice, can only be declined, or has nothing left to decide isn’t asked', () => {
  const notAsked: Record<string, Partial<ProposalData>> = {
    'a space to create': { action: 'space' },
    'sharing a space': { action: 'convert' },
    'a plan': { action: 'plan' },
    'an email nobody uses Homing with': { action: 'members', member: { change: 'add', name: null, email: 'gunnar@northwind.no', found: false } },
    'a tool its server changed since': { ...asked['a tool to run'], run: { ...asked['a tool to run'].run!, result: 'Its server changed save_issue since this was shown, so Homing won’t run it.' } },
    'an email that can’t go any more': { ...asked['an email'], send: { ...asked['an email'].send!, problem: 'It was changed in Outlook.' } },
    'a rule removed since': { action: 'change', rule: { text: 'Write reports in English', current: false }, text: 'Write reports in Norwegian' },
    'one decided already': { ...asked['a new rule'], state: 'approved' },
  };
  for (const [kind, parts] of Object.entries(notAsked)) assert.equal(questionOf(proposal(parts), 'UTC'), undefined, kind);
  // Nor is one with characters that hide or turn text around, which only the decision page can set apart.
  assert.equal(questionOf(proposal({ ...asked['a new rule'], text: 'Write reports in ‮Norwegian' }), 'UTC'), undefined);
});
