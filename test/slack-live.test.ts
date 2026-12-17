// test/slack-live.ts asks real Slack what Homing relies on, with its maintainer's token, and must
// say only method names, counts, Slack's codes and yes or no. Here it asks the stand-in, which keeps
// Slack's side of the rules, so its answers are known, and nothing it prints may hold a name, an
// id, a word of a message or the token.

import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { readingScopes, scopes } from '../src/slack.ts';
import { askSlack, postToSlack, reading, searching } from './slack-live.ts';
import { searchMethod, SlackStandIn } from './slack.ts';

let slack: SlackStandIn;

before(async () => {
  slack = await new SlackStandIn().start();
});

after(() => slack.close());

test('the live check answers each question, and prints no name, id, word of a message or token', async () => {
  const workspace = slack.workspace('northwind');
  const [ana, cara, ben] = [slack.person(workspace, 'Ana Berg'), slack.person(workspace, 'Cara Lund'), slack.person(workspace, 'Ben Moe')];
  const channel = slack.channel(workspace, 'launch-plans', [ana, cara]);
  const words = ['Kickoff is on Monday', 'Budget approved', 'Vendor call moved', 'Draft ready', 'Room booked', 'Agenda attached', 'Slides are late', 'Lunch at noon', 'Testing starts', 'Notes from the sync', 'Read the plan'];
  const posted = words.map((text, n) => slack.post(channel, { user: n % 2 ? ana : cara, text }));
  const thread = posted[2];
  const answers = ['First reply here', 'Second reply here', 'Third reply here', 'Fourth reply here'];
  const replies = answers.map((text, n) => slack.post(channel, { user: ana, text, thread, broadcast: n === 3 }));
  const deleted = slack.post(channel, { user: cara, text: 'Gone soon' });
  slack.post(channel, { user: ana, text: 'Still here', thread: deleted });
  slack.remove(channel, deleted);
  slack.post(slack.direct(ana, cara), { user: cara, text: 'Private note' });
  // Her own answer to Ben, posted through an app, as Homing posts.
  slack.post(slack.direct(ana, ben), { user: ana, text: 'Sent through an app', more: { bot_id: 'B0HOMING01', app_id: 'A0HOMING01' } });
  const group = slack.group([ana, cara, ben]);
  slack.post(group, { user: ben, text: 'Group note' });
  // Ana saved a reply for later, with a time, and a message without one, and wrote a to-do of her own.
  slack.saveForLater(ana, channel, replies[0], { due: new Date(Date.now() + 86_400_000), title: 'Answer the reply' });
  slack.saveForLater(ana, channel, posted[0], { title: 'Plan the kickoff' });
  slack.writeToDo(ana, 'Book the room');
  const board = slack.channel(workspace, 'board-room', [ana, cara], { private: true });
  const numbers = slack.post(board, { user: cara, text: 'Quarterly numbers ready' });
  slack.share(channel, ana, board, numbers);
  const token = slack.tokenFor(ana);

  const lines: string[] = [];
  await askSlack(slack.url, token, (line) => lines.push(line));
  const said = lines.join('\n');
  for (const secret of [token, ana.id, cara.id, ben.id, workspace.id, workspace.domain, channel, group, board, 'Ana Berg', 'Cara Lund', 'Ben Moe', 'launch-plans', 'board-room', ...words, ...answers, 'Gone soon', 'Still here', 'Private note', 'Sent through an app', 'Group note', 'Quarterly numbers ready', numbers, 'Answer the reply', 'Plan the kickoff', 'Book the room', ...posted, ...replies]) {
    assert.ok(!said.includes(secret), `it printed ${secret}`);
  }
  for (const answer of [
    'auth.test answers ok: yes',
    'a user token, not a rotating one: yes',
    'the token holds every scope reading needs: yes',
    'the token holds the search scopes: yes; todos:read: yes; what acting asks for: yes; anything else: no',
    "a ts that isn't there, asked as latest: gives the nearest older message: yes; gives nothing: no",
    "a ts that isn't there, as both bounds: 0 messages",
    'ten quick conversations.history requests: 10 passed, 0 asked to wait',
    'a placeholder of a deleted message with replies: found, with fields hidden,latest_reply,reply_count,reply_users_count,subtype,text,thread_ts,ts,type,user; user is USLACKBOT: yes',
    'conversations.replies by the placeholder: the placeholder first: yes; its subtype tombstone there: yes; replies after it: 1',
    'users.info for 2 people: 2 answered; profile.display_name there: 2, empty: 0; real_name there: 0; profile.real_name there: 0; is_bot there: 2',
    'conversations.members for a group conversation: ok, 3 members; next_cursor set: no',
    'a latest with eight digits after the second: invalid_ts_latest',
    'history kept its pace while holding the search scopes: not checkable',
    'conversations.replies: the message that began it first: yes; oldest first: yes',
    'conversations.replies narrowed to one reply: 2 messages; the one that began it among them: yes; the reply: yes',
    "conversations.replies asked by a reply's ts: the whole thread: yes; the one that began it first: yes",
    "conversations.replies asked by a ts that isn't there: thread_not_found",
    'conversations.replies with limit 2: 2 messages; the one that began it among them: yes; it counts toward the limit: yes; next_cursor set: yes',
    "its next page: 2 messages; repeats the one that began it: no; its first reply is the one after the first page's: yes",
    'PR 5: history leaves the thread\'s replies out: yes; replies also sent to the channel in history: 1 of 1',
    'PR 5: a thread shows in history by when it began, not by its latest reply: yes',
    `${searchMethod}: ok, 2 messages; fields of the answer ok,response_metadata,results; of the results messages`,
    'its hits: 2; fields any has author_name,author_user_id,channel_id,channel_name,content,is_author_bot,message_ts,permalink,team_id; with channel_id and message_ts as Homing takes them: 2',
    'of them with author_name: 2; channel_name: 2; thread_ts: 0; is_author_bot: 2, true: 0; content: 2',
    "a thread_ts that isn't the message's own: 0; warnings: none",
    "of them by the token's own user, by author_user_id: 1",
    'its hits newest first, as sort timestamp and sort_dir desc ask: yes',
    "a reply's hit: found: yes; content is its text as history gives it: yes; carries its thread's ts: yes",
    'a message in a private channel: found: yes; content is its text as history gives it: yes; channel_name given: yes, looks like an id: no, is someone\'s id there: no, begins with mpdm-: no; channel_id begins with D: no',
    'a direct message: found: yes; content is its text as history gives it: yes; channel_name given: yes, looks like an id: yes, is someone\'s id there: yes, begins with mpdm-: no; channel_id begins with D: yes',
    'a group conversation: found: yes; content is its text as history gives it: yes; channel_name given: yes, looks like an id: no, is someone\'s id there: no, begins with mpdm-: yes; channel_id begins with D: no',
    'a message shared without a comment, by the words it shares: found: no',
    'users.conversations gives read state for direct messages: 0 of 2',
    'users.conversations for direct messages: is_open given: 0; priority given: 2, in 1 different values; latest given: 0; updated given: 0; is_user_deleted true: 0',
    'conversations.info for 2 direct messages: 2 answered; unread_count_display 2, unread_count 2, last_read 2, latest 2, with a ts 2; something unread in 1',
    'conversations.info for 1 group conversations: 1 answered; unread_count_display 0, unread_count 0, last_read 0, latest 0, with a ts 0; something unread in 0',
    'reading a direct message, and asking its read state, leaves its read mark where it was: yes',
    'direct messages whose newest message is yours: 1, with your read mark at it: 1; of those posted through an app: 1, with your read mark at it: 1',
    'todos.list: ok, fields of the answer ok,response_metadata,todos; 3 pending to-dos; by source_type: message 2, manual 1; statuses pending; next_cursor set: no',
    'todos.list: fields of a saved message channel_id,date_created,date_due,id,message_ts,permalink,source_type,status,title; date_due given: 1 of 2; a link naming its thread: 1',
    'users.list: 4 on its first page of 200; next_cursor set: no; you among them: yes',
    'users.list: deleted given: 4, true: 0; is_bot given: 4, true: 0; is_app_user true: 0; Slackbot listed: yes',
    'users.list: is_stranger true: 0; another team_id than yours: 0; enterprise_user given: 0; profile.title given: 0, not empty: 0',
    "users.conversations with direct messages: each says is_im: yes; each says who it's with: 2 of 2",
  ]) {
    assert.ok(said.includes(answer), `${answer}\n\n${said}`);
  }

  // A token with only what reading needs, as a sign-in from before Homing searched has, asks nothing of what it wasn't granted.
  assert.deepEqual([reading, [...reading, ...searching]], [readingScopes, scopes]);
  const narrow: string[] = [];
  await askSlack(slack.url, slack.tokenFor(ana, readingScopes), (line) => narrow.push(line));
  for (const answer of ['the token holds every scope reading needs: yes', 'the token holds the search scopes: no; todos:read: no; what acting asks for: no; anything else: no', `${searchMethod}: not granted`, 'todos.list: not granted']) {
    assert.ok(narrow.includes(answer), `${answer}\n\n${narrow.join('\n')}`);
  }
  // One with only some of searching's says which it lacks, as a sign-in Slack granted less would.
  const partly: string[] = [];
  await askSlack(slack.url, slack.tokenFor(ana, [...readingScopes, ...searching.filter((scope) => scope !== 'search:read.im')]), (line) => partly.push(line));
  for (const answer of ['the token holds the search scopes: no (missing search:read.im); todos:read: no; what acting asks for: no; anything else: no', `${searchMethod}: not granted`]) {
    assert.ok(partly.includes(answer), `${answer}\n\n${partly.join('\n')}`);
  }

  // A revoked token says which error Slack gives it, and asks nothing more.
  slack.revoke(ana);
  const revoked: string[] = [];
  await askSlack(slack.url, token, (line) => revoked.push(line));
  assert.equal(revoked[1], 'auth.test answers ok: no (token_revoked)');
  assert.equal(revoked.length, 3);
});

test('the live check’s posting part posts only in a channel with nobody else in it, says what Slack stored, and prints no word of it or id', async () => {
  const workspace = slack.workspace('posting');
  const [ana, cara] = [slack.person(workspace, 'Ana Berg'), slack.person(workspace, 'Cara Lund')];
  const token = slack.tokenFor(ana);
  const shared = slack.channel(workspace, 'shared', [ana, cara]);
  const lines: string[] = [];
  await postToSlack(slack.url, token, shared, (line) => lines.push(line));
  assert.deepEqual(lines, ['the channel has only you in it: no (more_members), so nothing was posted']);
  assert.deepEqual(slack.messagesIn(shared), []);
  const alone = slack.channel(workspace, 'alone', [ana]);
  lines.length = 0;
  await postToSlack(slack.url, token, alone, (line) => lines.push(line));
  const said = lines.join('\n');
  for (const secret of [token, ana.id, alone, workspace.id, 'Shipped', 'example.com', 'A reply']) assert.ok(!said.includes(secret), `it printed ${secret}`);
  for (const answer of [
    'the message has user: yes; bot_id: yes; app_id: yes; a subtype: no',
    '&amp; stored once: yes; a typed mention and <!channel> stay escaped: yes; a typed @channel stays plain: yes',
    'a bare link is stored as <link>: yes; as <link|link>: no; otherwise: no',
    'an emoji is stored as a :name:: yes; as it was sent: no',
    '4,000 characters as sent is one message: yes',
    "a reply sent with the first message's ts lands in its thread: yes",
  ]) assert.ok(lines.includes(answer), `${answer}\n\n${said}`);
});
