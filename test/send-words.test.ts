// How the card, the page and the question in the conversation word what waits to be sent (spec §6):
// each kind in its own words, an email in its mail app's words for where its draft is, Outlook's or
// Gmail's, and what goes from a calendar in the calendar's, so the code every send shares names no system. Ana's email to Gunnar, and her invitation, read
// word for word the same however they ended.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { questionOf } from '../src/asking.ts';

type Said = { kind: string; heading: string; detail: string } | undefined;

/** The app's own words, loaded as Node runs them. Its imports take the app's settings, so `tsc -p web` checks it, not this file. */
const { outcomeOf, sendWordsOf, wantsTo }: {
  outcomeOf(proposal: object): Said;
  sendWordsOf(send: object): { takenOver?(send: object): { status: string; detail: string }; lookIn(send: object): string; instead(send: object, assistant: string): string };
  wantsTo(proposal: object): string;
} = await import(new URL('../web/src/lib/proposals.ts', import.meta.url).href);

const sending = { outcome: null, endedAt: null, problem: null, shown: 'fingerprint', from: 'ana.berg@acme.test', personal: false, link: null };

const email = {
  ...sending,
  what: 'email',
  kind: 'new',
  to: [{ name: 'Gunnar Lie', address: 'gunnar@northwind.test', outside: true }],
  cc: [],
  bcc: [],
  subject: 'Offer for phase 2',
  text: 'Hi Gunnar,\n\nHere is our offer.',
  quoting: null,
  attachments: [],
  draft: null,
};

const invitation = {
  ...sending,
  what: 'invitation',
  subject: 'Workshop planning',
  start: '2027-01-12T08:00:00Z',
  end: '2027-01-12T09:00:00Z',
  allDay: false,
  days: null,
  zone: 'Europe/Oslo',
  where: 'Northwind, floor 3',
  teams: true,
  organizer: null,
  attendees: [{ name: 'Gunnar Lie', address: 'gunnar@northwind.test', outside: true }],
  optional: [],
  removed: [],
  rooms: [],
  text: '',
  changes: [],
  answer: null,
};

const message = {
  ...sending,
  from: 'acme.slack.com',
  what: 'message',
  app: 'Slack',
  where: { sort: 'channel', name: 'acme-launch', private: true, shared: false },
  people: 12,
  answers: { by: { name: 'Cara Lund', address: null }, at: '2026-12-04T13:02:00Z', edited: false, reply: false, text: 'Review moved to 19 December.' },
  goes: 'under it',
  text: 'Thanks Cara.',
};

/** Ana's proposal to send it, as the card and the page have it, in a state. */
const proposal = (send: object, state: string, more: object = {}) => ({
  id: crypto.randomUUID(),
  assistant: 'Claude',
  space: 'Acme',
  personal: false,
  within: null,
  action: 'send',
  kind: 'preference',
  text: null,
  rule: null,
  shared: false,
  onlyHere: false,
  state,
  alreadyApplies: [],
  send,
  ...more,
});

test('an email reads as before on the card and the page, however it ended, in Outlook’s words for where its draft is', () => {
  const cases: [string, object, Said][] = [
    ['sent', proposal({ ...email, outcome: 'sent' }, 'approved'), { kind: 'sent', heading: 'Sent', detail: 'It went from ana.berg@acme.test, and it’s in your Sent Items.' }],
    ['refused', proposal({ ...email, outcome: 'refused', problem: 'Microsoft doesn’t let the account send more mail for now' }, 'approved'), { kind: 'rejected', heading: 'Not sent', detail: 'Microsoft doesn’t let the account send more mail for now. It’s still in your Drafts.' }],
    ['refused, saying nothing', proposal({ ...email, outcome: 'refused' }, 'approved'), { kind: 'rejected', heading: 'Not sent', detail: 'Microsoft didn’t send it. It’s still in your Drafts.' }],
    ['unknown', proposal({ ...email, outcome: 'unknown' }, 'approved'), { kind: 'gone', heading: 'Homing can’t tell whether it was sent', detail: 'Look in your Sent Items in Outlook. Homing won’t send it again.' }],
    ['sending', proposal({ ...email, outcome: 'sending' }, 'approved'), { kind: 'sent', heading: 'Sending', detail: 'Homing is sending it from ana.berg@acme.test.' }],
    ['declined, draft discarded', proposal({ ...email, draft: 'discarded' }, 'rejected'), { kind: 'rejected', heading: 'Not sent', detail: 'Nothing was sent. Its draft is in your Deleted Items, where you can get it back.' }],
    ['declined, draft kept', proposal({ ...email, draft: 'kept' }, 'rejected'), { kind: 'rejected', heading: 'Not sent', detail: 'Nothing was sent. Homing left its draft as it is, since it was changed in Outlook.' }],
    ['declined, draft gone', proposal({ ...email, draft: 'gone' }, 'rejected'), { kind: 'rejected', heading: 'Not sent', detail: 'Nothing was sent. Its draft was deleted or moved in Outlook.' }],
    ['declined, draft sent', proposal({ ...email, draft: 'sent' }, 'rejected'), { kind: 'rejected', heading: 'Sent from Outlook', detail: 'It was sent from Outlook already, not by Homing.' }],
    ['expired', proposal(email, 'expired'), { kind: 'expired', heading: 'This expired', detail: 'Nothing was sent. It’s still in your Drafts.' }],
    ['expired, draft sent', proposal({ ...email, draft: 'sent' }, 'expired'), { kind: 'expired', heading: 'Sent from Outlook', detail: 'It was sent from Outlook already, not by Homing.' }],
    ['withdrawn', proposal({ ...email, draft: 'discarded' }, 'withdrawn', { withdrawnBy: 'Claude' }), { kind: 'gone', heading: 'Withdrawn', detail: 'Claude withdrew it, so nothing was sent. Its draft is in your Deleted Items, where you can get it back.' }],
    ['withdrawn, draft sent', proposal({ ...email, draft: 'sent' }, 'withdrawn', { withdrawnBy: 'Claude' }), { kind: 'gone', heading: 'Sent from Outlook', detail: 'Claude withdrew it. It was sent from Outlook already, not by Homing.' }],
    ['taken over, sent', proposal({ ...email, draft: 'sent' }, 'taken over'), { kind: 'gone', heading: 'Sent from Outlook', detail: 'It was sent from Outlook, not by Homing.' }],
    ['taken over, changed', proposal({ ...email, draft: 'kept' }, 'taken over'), { kind: 'gone', heading: 'Taken over in Outlook', detail: 'It was changed in Outlook, so the draft is yours now, and Homing won’t send it.' }],
    ['taken over, deleted', proposal({ ...email, draft: 'gone' }, 'taken over'), { kind: 'gone', heading: 'Taken over in Outlook', detail: 'Its draft was deleted or moved in Outlook, so Homing won’t send it.' }],
    ['waiting', proposal(email, 'open'), undefined],
  ];
  for (const [name, shown, said] of cases) assert.deepEqual(outcomeOf(shown), said, name);
  assert.equal(wantsTo(proposal(email, 'open')), 'Claude wants to send an email');
});

test('what goes from a calendar reads as before on the card and the page, and leaves nothing behind when it doesn’t go', () => {
  const sent = (what: string) => outcomeOf(proposal({ ...invitation, what, outcome: 'sent' }, 'approved'))?.detail;
  assert.deepEqual(['invitation', 'update', 'cancellation', 'answer'].map(sent), [
    'It’s in your calendar, and everyone invited got the invitation.',
    'Your calendar has the change, and everyone invited got it.',
    'It’s gone from your calendar, and everyone invited was told.',
    'Your answer went to its organizer.',
  ]);
  const cases: [string, object, Said][] = [
    ['refused', proposal({ ...invitation, outcome: 'refused', problem: 'Microsoft refused it' }, 'approved'), { kind: 'rejected', heading: 'Not sent', detail: 'Microsoft refused it. Nothing in your calendar changed.' }],
    ['unknown', proposal({ ...invitation, outcome: 'unknown' }, 'approved'), { kind: 'gone', heading: 'Homing can’t tell whether it was sent', detail: 'Look in your calendar in Outlook. Homing won’t send it again.' }],
    ['declined', proposal(invitation, 'rejected'), { kind: 'rejected', heading: 'Not sent', detail: 'Nothing was sent. Nothing in your calendar changed.' }],
    ['expired', proposal(invitation, 'expired'), { kind: 'expired', heading: 'This expired', detail: 'Nothing was sent. Nothing in your calendar changed.' }],
    ['withdrawn', proposal(invitation, 'withdrawn'), { kind: 'gone', heading: 'Withdrawn', detail: 'You withdrew it, so nothing was sent. Nothing in your calendar changed.' }],
  ];
  for (const [name, shown, said] of cases) assert.deepEqual(outcomeOf(shown), said, name);
  assert.deepEqual(
    ['invitation', 'update', 'cancellation', 'answer'].map((what) => wantsTo(proposal({ ...invitation, what }, 'open'))),
    ['Claude wants to send an invitation', 'Claude wants to send a change to a meeting', 'Claude wants to send a cancellation', 'Claude wants to send an answer'],
  );
});

test('a message reads in a chat’s words: where it went, and where to look when Homing can’t tell', () => {
  const direct = { ...message, where: { sort: 'direct message', people: [{ name: 'Cara Lund', address: null }] }, answers: null, goes: 'conversation' };
  const cases: [string, object, Said][] = [
    ['sent in a thread', proposal({ ...message, outcome: 'sent' }, 'approved'), { kind: 'sent', heading: 'Sent', detail: 'Sent to acme-launch, in Cara Lund’s thread.' }],
    ['sent in its thread', proposal({ ...message, goes: 'its thread', answers: { ...message.answers, reply: true }, outcome: 'sent' }, 'approved'), { kind: 'sent', heading: 'Sent', detail: 'Sent to acme-launch, in the thread of Cara Lund’s message.' }],
    ['sent in a direct message', proposal({ ...direct, outcome: 'sent' }, 'approved'), { kind: 'sent', heading: 'Sent', detail: 'Sent to your direct message with Cara Lund.' }],
    ['refused', proposal({ ...message, outcome: 'refused', problem: 'the channel is archived' }, 'approved'), { kind: 'rejected', heading: 'Not sent', detail: 'The channel is archived. It isn’t in Slack.' }],
    ['unknown', proposal({ ...message, outcome: 'unknown' }, 'approved'), { kind: 'gone', heading: 'Homing can’t tell whether it was sent', detail: 'Look in acme-launch in Slack. Homing won’t send it again.' }],
    ['declined', proposal(message, 'rejected'), { kind: 'rejected', heading: 'Not sent', detail: 'Nothing was sent. It isn’t in Slack.' }],
    ['waiting', proposal(message, 'open'), undefined],
  ];
  for (const [name, shown, said] of cases) assert.deepEqual(outcomeOf(shown), said, name);
  assert.equal(wantsTo(proposal(message, 'open')), 'Claude wants to send a message in acme-launch');
  assert.equal(wantsTo(proposal(direct, 'open')), 'Claude wants to send a message to Cara Lund');
  assert.equal(sendWordsOf(direct).lookIn(direct), 'your direct message with Cara Lund in Slack');
  assert.equal(sendWordsOf(message).instead(message, 'Claude'), 'Ask Claude again');
});

test('the card’s word for a taken-over email, and what to do instead, are each kind’s own', () => {
  const status = (draft: string) => sendWordsOf({ ...email, draft }).takenOver?.({ ...email, draft }).status;
  assert.deepEqual(['sent', 'kept', 'gone'].map(status), ['Sent from Outlook', 'Taken over', 'Taken over']);
  assert.equal(sendWordsOf(invitation).takenOver, undefined);
  assert.equal(sendWordsOf(email).instead(email, 'Claude'), 'Send it from Outlook');
  assert.equal(sendWordsOf(invitation).instead(invitation, 'Claude'), 'Ask Claude again');
  assert.equal(sendWordsOf(email).lookIn(email), 'your Sent Items in Outlook');
  assert.equal(sendWordsOf(invitation).lookIn(invitation), 'your calendar in Outlook');
});

test('an email from Gmail, and what goes from Google Calendar, read in their own app’s words', () => {
  const gmail = { ...email, app: 'Gmail' };
  const taken = (draft: string) => sendWordsOf({ ...gmail, draft }).takenOver?.({ ...gmail, draft });
  assert.deepEqual(['sent', 'kept', 'gone'].map((draft) => taken(draft)?.status), ['Sent from Gmail', 'Taken over', 'Taken over']);
  // Gmail doesn't show whether a draft gone from Drafts was sent or deleted, so Homing says it can't tell.
  assert.equal(taken('gone')?.detail, 'Its draft is gone from Gmail: you sent or deleted it there, and Homing can’t tell which, so it won’t send it.');
  assert.equal(sendWordsOf(gmail).instead(gmail, 'Claude'), 'Send it from Gmail');
  assert.equal(sendWordsOf(gmail).lookIn(gmail), 'your Sent mail in Gmail');
  // Gmail keeps no deleted draft, so one Homing didn't send is deleted for good, its text kept in Homing.
  assert.deepEqual(outcomeOf(proposal({ ...gmail, draft: 'discarded' }, 'rejected')), {
    kind: 'rejected', heading: 'Not sent', detail: 'Nothing was sent. Homing deleted its draft in Gmail, where it can’t be got back. Its text stays in Homing.',
  });
  const google = { ...invitation, app: 'Google Calendar', meet: true };
  assert.equal(sendWordsOf(google).lookIn(google), 'your calendar in Google Calendar');
  assert.deepEqual(outcomeOf(proposal({ ...google, outcome: 'refused' }, 'approved')), { kind: 'rejected', heading: 'Not sent', detail: 'Google Calendar didn’t send it. Nothing in your calendar changed.' });
});

test('a send that ended never reads as waiting, even taken over without its kind’s words or holding no kind the app knows', () => {
  const ended = { kind: 'gone', heading: 'Taken over', detail: 'Homing won’t send it.' };
  assert.deepEqual(outcomeOf(proposal({ ...invitation, outcome: null }, 'taken over')), ended);
  assert.deepEqual(outcomeOf(proposal(null as unknown as object, 'taken over')), ended);
  assert.deepEqual(outcomeOf(proposal(null as unknown as object, 'approved')), { kind: 'gone', heading: 'Approved', detail: 'Homing can’t show how sending it ended.' });
  assert.deepEqual(outcomeOf(proposal(null as unknown as object, 'rejected')), { kind: 'rejected', heading: 'Not sent', detail: 'Nothing was sent.' });
  assert.deepEqual(outcomeOf(proposal(null as unknown as object, 'expired')), { kind: 'expired', heading: 'This expired', detail: 'Nothing was sent.' });
  assert.equal(outcomeOf(proposal(null as unknown as object, 'open')), undefined);
});

test('the question asked in the conversation is each kind’s own, and a send holding no kind Homing knows isn’t asked', () => {
  const asked = (send: object | null) => questionOf(proposal(send as object, 'open', { request: null, member: null, run: null, include: null }) as never, 'Europe/Oslo');
  assert.ok(asked(email)!.message.startsWith('Send this email from ana.berg@acme.test?\n\nClaude wrote it for you as a new email.\n\n'));
  assert.ok(asked(email)!.message.includes('\n\nIt’s in your Drafts too.\n\n'));
  assert.ok(asked(invitation)!.message.includes('\nWhen: Tue, Jan 12, 9:00 AM – 10:00 AM GMT+1\nWhere: Northwind, floor 3\nTeams: With a Teams link\nTo: Gunnar Lie <gunnar@northwind.test> (Outside acme.test)\n'));
  assert.equal(asked(null), undefined);
  assert.equal(asked({ ...sending, what: 'note' }), undefined);
});
