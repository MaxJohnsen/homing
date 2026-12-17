// Asks real Slack, read-only, what Homing's Slack connector and its stand-in rely on, the questions
// of issue #192's "To confirm against Slack before merging". Its maintainer runs it once, with a
// user token from the Install App page of a Slack app made from the page Homing's Connections opens,
// which holds every scope of its manifest, so it also asks what later pull requests need:
//
//   SLACK_LIVE_TOKEN=xoxp-… node test/slack-live.ts
//
// or with the token in ~/.config/homing/slack-live.token. Run it again after removing the app in
// Slack, with the same token, to see which error a revoked token gets. It prints method names,
// counts, Slack's error codes and field names, and yes or no: never what a message says, a name,
// an id or the token. It only reads: it calls no method that writes, marks something read or joins,
// unless SLACK_LIVE_POST_CHANNEL names a channel with only its maintainer in it, where it also posts
// what sending a message relies on (postToSlack).
// Whether a local install may use http://localhost isn't something the API says: try it on the
// app's OAuth & Permissions page.

import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

/** A message as Slack gives it. */
type Raw = Record<string, unknown> & { ts: string };

/** The user scopes connecting asks for, reading's and searching's, as src/slack.ts has them; the manifest holds more, for later pull requests. */
export const reading = ['channels:history', 'groups:history', 'im:history', 'mpim:history', 'channels:read', 'groups:read', 'im:read', 'mpim:read', 'users:read'];
export const searching = ['search:read.public', 'search:read.private', 'search:read.im', 'search:read.mpim'];
/** What letting Homing act asks for, as src/slack.ts has them. */
const acting = ['chat:write', 'im:write'];

/** Which of two ts comes first. */
const order = (a: string, b: string) => {
  const [as, af] = a.split('.');
  const [bs, bf] = b.split('.');
  return as.length - bs.length || (as < bs ? -1 : as > bs ? 1 : 0) || (af < bf ? -1 : af > bf ? 1 : 0);
};

const yes = (value: boolean) => (value ? 'yes' : 'no');
/** Only what Slack's codes and field names are made of. */
const code = (value: unknown) => String(value).replace(/[^\w.:-]/g, '').slice(0, 60);
const keysOf = (value: unknown) => (typeof value === 'object' && value !== null ? Object.keys(value).map(code).sort().join(',') : 'none');

/**
 * Asks Slack at site, as the token's user, and says each answer with say, one line at a time. The
 * questions go by the pull request each gates.
 */
export async function askSlack(site: string, token: string, say: (line: string) => void): Promise<void> {
  const asked: Record<string, number> = {};
  const ask = async (method: string, args: Record<string, string> = {}): Promise<{ status: number; body: Record<string, unknown>; scopes: string[] }> => {
    asked[method] = (asked[method] ?? 0) + 1;
    const response = await fetch(new URL(`/api/${method}`, site), {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(args),
      signal: AbortSignal.timeout(15_000),
    });
    const text = await response.text();
    let body: Record<string, unknown> = {};
    try {
      body = JSON.parse(text);
    } catch {
      body = { ok: false, error: `http_${response.status}_not_json` };
    }
    return { status: response.status, body, scopes: (response.headers.get('x-oauth-scopes') ?? '').split(/\s*,\s*/).filter(Boolean) };
  };
  const failed = (answer: { status: number; body: Record<string, unknown> }) => `${answer.status === 200 ? '' : `HTTP ${answer.status}, `}${code(answer.body.error ?? 'no error given')}`;
  const messagesOf = (body: Record<string, unknown>): Raw[] => (Array.isArray(body.messages) ? (body.messages as Raw[]) : []);
  const cursorOf = (body: Record<string, unknown>) => {
    const cursor = (body.response_metadata as { next_cursor?: unknown } | undefined)?.next_cursor;
    return typeof cursor === 'string' && cursor ? cursor : undefined;
  };

  say('# PR 1: connecting and reading');
  const who = await ask('auth.test');
  say(`auth.test answers ok: ${yes(who.body.ok === true)}${who.body.ok === true ? '' : ` (${failed(who)})`}`);
  if (who.body.ok !== true) {
    say('Stopping: the token doesn’t work. Run again with a working one; this error is what a revoked token gets, if the app was removed.');
    return;
  }
  say(`a user token, not a rotating one: ${yes(token.startsWith('xoxp-'))}`);
  const missing = reading.filter((scope) => !who.scopes.includes(scope));
  say(`the token holds every scope reading needs: ${yes(missing.length === 0)}${missing.length ? ` (missing ${missing.join(', ')})` : ''}`);
  const searches = searching.every((scope) => who.scopes.includes(scope));
  // Only some of them would leave the person told to connect again after every sign-in.
  const lacking = searching.filter((scope) => !who.scopes.includes(scope));
  const todos = who.scopes.includes('todos:read');
  say(
    `the token holds the search scopes: ${yes(searches)}${lacking.length && lacking.length < searching.length ? ` (missing ${lacking.join(', ')})` : ''}; ` +
      `todos:read: ${yes(todos)}; what acting asks for: ${yes(acting.every((scope) => who.scopes.includes(scope)))}; ` +
      `anything else: ${yes(who.scopes.some((scope) => ![...reading, ...searching, ...acting, 'todos:read'].includes(scope)))}`,
  );

  // The conversations the person is in, a page of 200 at a time, following the cursor, ten pages at most.
  const conversations: Record<string, unknown>[] = [];
  let cursor: string | undefined;
  let pages = 0;
  let emptyWithCursor = false;
  let lastEnds = 'not reached';
  let hasMore = false;
  do {
    const page = await ask('users.conversations', { types: 'public_channel,private_channel,mpim,im', limit: '200', exclude_archived: 'true', ...(cursor && { cursor }) });
    if (page.body.ok !== true) {
      say(`users.conversations: ${failed(page)}`);
      break;
    }
    const channels = Array.isArray(page.body.channels) ? (page.body.channels as Record<string, unknown>[]) : [];
    conversations.push(...channels);
    hasMore ||= 'has_more' in page.body;
    cursor = cursorOf(page.body);
    if (!channels.length && cursor) emptyWithCursor = true;
    if (!cursor) lastEnds = (page.body.response_metadata as { next_cursor?: unknown } | undefined)?.next_cursor === '' ? 'an empty next_cursor' : 'no response_metadata';
  } while (cursor && ++pages < 10);
  const sorts = { public: 0, private: 0, im: 0, mpim: 0, shared: 0 };
  for (const one of conversations) {
    if (one.is_im === true) sorts.im++;
    else if (one.is_mpim === true) sorts.mpim++;
    else if (one.is_private === true) sorts.private++;
    else sorts.public++;
    if (one.is_ext_shared === true) sorts.shared++;
  }
  say(`users.conversations: ${conversations.length} conversations, ${sorts.public} public channels, ${sorts.private} private, ${sorts.im} direct messages, ${sorts.mpim} group conversations, ${sorts.shared} shared with another organization`);
  say(`users.conversations: a page empty with a cursor still set: ${yes(emptyWithCursor)}; the last page ends with ${lastEnds}; has_more given: ${yes(hasMore)}`);

  // The channels, with a page of their history each, the busiest first.
  const channels = conversations.filter((one) => one.is_im !== true && one.is_mpim !== true).slice(0, 15);
  const histories: { id: string; messages: Raw[]; next?: string; body: Record<string, unknown> }[] = [];
  for (const channel of channels) {
    const page = await ask('conversations.history', { channel: String(channel.id), limit: '200' });
    if (page.body.ok === true) histories.push({ id: String(channel.id), messages: messagesOf(page.body), next: cursorOf(page.body), body: page.body });
  }
  histories.sort((a, b) => b.messages.length - a.messages.length);
  const busiest = histories[0];
  if (!busiest || busiest.messages.length < 2) {
    say('Stopping: no channel the person is in has two messages to ask about.');
    return;
  }
  say(`conversations.history: the busiest of ${histories.length} channels gave ${busiest.messages.length} on its first page of 200; newest first: ${yes(busiest.messages.every((one, at, all) => at === 0 || order(all[at - 1].ts, one.ts) > 0))}`);
  const last = histories.find((history) => !history.next);
  say(`conversations.history: its last page has response_metadata: ${last ? yes('response_metadata' in last.body) : 'no channel ends on its first page'}`);

  // Ten quick requests, one after another.
  const quick = [];
  for (let n = 0; n < 10; n++) quick.push(await ask('conversations.history', { channel: busiest.id, limit: '200' }));
  const passed = quick.filter((answer) => answer.body.ok === true).length;
  const most = Math.max(...quick.map((answer) => messagesOf(answer.body).length));
  say(`ten quick conversations.history requests: ${passed} passed, ${quick.filter((answer) => answer.status === 429).length} asked to wait; the most a page held: ${most}${most < 200 && busiest.next ? ' (fewer than 200 while there were more)' : ''}`);

  // A ts that isn't there, between two messages in different seconds.
  const pair = busiest.messages.findIndex((one, at, all) => at + 1 < all.length && one.ts.split('.')[0] !== all[at + 1].ts.split('.')[0]);
  if (pair >= 0) {
    const [newer, older] = [busiest.messages[pair], busiest.messages[pair + 1]];
    const missing = `${older.ts.split('.')[0]}.999999`;
    if (order(missing, newer.ts) < 0 && order(missing, older.ts) > 0) {
      const nearest = await ask('conversations.history', { channel: busiest.id, latest: missing, inclusive: 'true', limit: '1' });
      const [got] = messagesOf(nearest.body);
      say(`a ts that isn't there, asked as latest: ${nearest.body.ok === true ? `gives the nearest older message: ${yes(got?.ts === older.ts)}; gives nothing: ${yes(!got)}` : failed(nearest)}`);
      const bounded = await ask('conversations.history', { channel: busiest.id, oldest: missing, latest: missing, inclusive: 'true', limit: '1' });
      say(`a ts that isn't there, as both bounds: ${bounded.body.ok === true ? `${messagesOf(bounded.body).length} messages` : failed(bounded)}`);
      const one = await ask('conversations.history', { channel: busiest.id, latest: older.ts, inclusive: 'true', limit: '1' });
      say(`a ts that's there, asked as latest: gives that message: ${yes(messagesOf(one.body)[0]?.ts === older.ts)}`);
      const longer = await ask('conversations.history', { channel: busiest.id, latest: `${older.ts.split('.')[0]}.12345678`, inclusive: 'true', limit: '1' });
      say(`a latest with eight digits after the second: ${longer.body.ok === true ? `ok, ${messagesOf(longer.body).length} messages` : failed(longer)}`);
    } else say('a ts that isn’t there: no gap between two messages to ask about');
  } else say('a ts that isn’t there: no two messages in different seconds to ask about');

  // Subtypes, and the placeholder of a deleted message with replies.
  const all = histories.flatMap((history) => history.messages);
  const subtypes = new Map<string, number>();
  for (const one of all) subtypes.set(code(one.subtype ?? 'none'), (subtypes.get(code(one.subtype ?? 'none')) ?? 0) + 1);
  say(`subtypes in ${all.length} messages: ${[...subtypes].map(([name, count]) => `${name} ${count}`).join(', ')}`);
  say(`messages without text: ${all.filter((one) => typeof one.text !== 'string' || !one.text).length}; without user: ${all.filter((one) => typeof one.user !== 'string').length}; with bot_id and a user: ${all.filter((one) => typeof one.bot_id === 'string' && typeof one.user === 'string').length}; edited: ${all.filter((one) => one.edited).length}`);
  const placeholder = all.find((one) => one.subtype === 'tombstone');
  say(`a placeholder of a deleted message with replies: ${placeholder ? `found, with fields ${keysOf(placeholder)}; user is USLACKBOT: ${yes(placeholder.user === 'USLACKBOT')}` : 'none found; delete a message with replies in a test channel and run again'}`);
  if (placeholder) {
    const where = histories.find((history) => history.messages.includes(placeholder))!;
    const thread = await ask('conversations.replies', { channel: where.id, ts: placeholder.ts, limit: '100' });
    const [first] = messagesOf(thread.body);
    say(`conversations.replies by the placeholder: ${thread.body.ok === true ? `the placeholder first: ${yes(first?.ts === placeholder.ts)}; its subtype tombstone there: ${yes(first?.subtype === 'tombstone')}; replies after it: ${messagesOf(thread.body).length - 1}` : failed(thread)}`);
  }

  // People as users.info gives them: the token's own, and those who wrote the first messages.
  const authors = [...new Set([String(who.body.user_id), ...all.map((one) => one.user).filter((user): user is string => typeof user === 'string' && user !== 'USLACKBOT')])].slice(0, 6);
  const fields = { answered: 0, display: 0, emptyDisplay: 0, real: 0, profileReal: 0, bot: 0 };
  const refusedPeople = new Map<string, number>();
  for (const author of authors) {
    const answer = await ask('users.info', { user: author });
    const user = answer.body.user as Record<string, unknown> | undefined;
    if (answer.body.ok !== true || typeof user !== 'object' || user === null) {
      refusedPeople.set(failed(answer), (refusedPeople.get(failed(answer)) ?? 0) + 1);
      continue;
    }
    const profile = (typeof user.profile === 'object' && user.profile !== null ? user.profile : {}) as Record<string, unknown>;
    fields.answered++;
    if ('display_name' in profile) fields.display++;
    if (profile.display_name === '') fields.emptyDisplay++;
    if ('real_name' in user) fields.real++;
    if ('real_name' in profile) fields.profileReal++;
    if ('is_bot' in user) fields.bot++;
  }
  say(
    `users.info for ${authors.length} people: ${fields.answered} answered${[...refusedPeople].map(([error, count]) => `, ${count} ${error}`).join('')}; ` +
      `profile.display_name there: ${fields.display}, empty: ${fields.emptyDisplay}; real_name there: ${fields.real}; profile.real_name there: ${fields.profileReal}; is_bot there: ${fields.bot}`,
  );
  const group = conversations.find((one) => one.is_mpim === true);
  if (group) {
    const members = await ask('conversations.members', { channel: String(group.id), limit: '20' });
    say(`conversations.members for a group conversation: ${members.body.ok === true ? `ok, ${Array.isArray(members.body.members) ? members.body.members.length : 'no'} members; next_cursor set: ${yes(cursorOf(members.body) !== undefined)}` : failed(members)}`);
  } else say('conversations.members for a group conversation: no group conversation to ask about');

  // A thread with three replies or more, and one of its replies, for PR 2 to look for.
  const threadIn = histories.find((history) => history.messages.some((one) => Number(one.reply_count) >= 3));
  const parent = threadIn?.messages.find((one) => Number(one.reply_count) >= 3);
  let aReply: { channel: string; message: Raw; thread: string } | undefined;
  if (threadIn && parent) {
    const whole = await ask('conversations.replies', { channel: threadIn.id, ts: parent.ts, limit: '1000' });
    const thread = messagesOf(whole.body);
    say(`conversations.replies: the message that began it first: ${yes(thread[0]?.ts === parent.ts)}; oldest first: ${yes(thread.every((one, at) => at === 0 || order(thread[at - 1].ts, one.ts) < 0))}; its last page has response_metadata: ${yes('response_metadata' in whole.body)}`);
    const replies = thread.filter((one) => one.ts !== parent.ts);
    const reply = replies.find((one) => typeof one.text === 'string' && one.subtype === undefined);
    if (reply) aReply = { channel: threadIn.id, message: reply, thread: parent.ts };
    if (replies.length >= 2) {
      const second = replies[1];
      const narrowed = await ask('conversations.replies', { channel: threadIn.id, ts: parent.ts, oldest: second.ts, latest: second.ts, inclusive: 'true' });
      const got = messagesOf(narrowed.body);
      say(`conversations.replies narrowed to one reply: ${got.length} messages; the one that began it among them: ${yes(got.some((one) => one.ts === parent.ts))}; the reply: ${yes(got.some((one) => one.ts === second.ts))}`);
      const from = messagesOf((await ask('conversations.replies', { channel: threadIn.id, ts: parent.ts, oldest: second.ts, inclusive: 'true', limit: '100' })).body);
      say(`conversations.replies from one reply on: the one that began it first: ${yes(from[0]?.ts === parent.ts)}; that reply first after it: ${yes(from.find((one) => one.ts !== parent.ts)?.ts === second.ts)}`);
      // PR 3: a look at what came in a thread since a message was proposed asks from the newest there then, without it, and
      // takes anything but the thread's first message first as no answer, so a no here means every such look says Slack didn't answer.
      const without = messagesOf((await ask('conversations.replies', { channel: threadIn.id, ts: parent.ts, oldest: second.ts, limit: '100' })).body);
      const past = messagesOf((await ask('conversations.replies', { channel: threadIn.id, ts: parent.ts, oldest: replies.at(-1)!.ts, limit: '100' })).body);
      say(`PR 3: conversations.replies with oldest, without it: the one that began it first: ${yes(without[0]?.ts === parent.ts)}; from its newest reply, with nothing newer: the one that began it first: ${yes(past[0]?.ts === parent.ts)}, and only it: ${yes(past.length === 1)}`);
      const byReply = messagesOf((await ask('conversations.replies', { channel: threadIn.id, ts: second.ts, limit: '1000' })).body);
      say(`conversations.replies asked by a reply's ts: the whole thread: ${yes(byReply.length === thread.length)}; the one that began it first: ${yes(byReply[0]?.ts === parent.ts)}`);
      const known = new Set([...thread, ...threadIn.messages].map((one) => one.ts));
      const absent = `${parent.ts.split('.')[0]}.999999`;
      if (!known.has(absent)) {
        const nothing = await ask('conversations.replies', { channel: threadIn.id, ts: absent, limit: '100' });
        say(`conversations.replies asked by a ts that isn't there: ${nothing.body.ok === true ? `ok, ${messagesOf(nothing.body).length} messages` : failed(nothing)}`);
      }
      // A short page of the thread, and the one after it.
      const short = await ask('conversations.replies', { channel: threadIn.id, ts: parent.ts, limit: '2' });
      const page = messagesOf(short.body);
      const after = cursorOf(short.body);
      const shortReplies = page.filter((one) => one.ts !== parent.ts);
      say(`conversations.replies with limit 2: ${page.length} messages; the one that began it among them: ${yes(page.some((one) => one.ts === parent.ts))}; it counts toward the limit: ${yes(shortReplies.length < 2)}; next_cursor set: ${yes(after !== undefined)}`);
      if (after) {
        const nextPage = messagesOf((await ask('conversations.replies', { channel: threadIn.id, ts: parent.ts, limit: '2', cursor: after })).body);
        const following = replies[replies.findIndex((one) => one.ts === shortReplies.at(-1)?.ts) + 1];
        say(`its next page: ${nextPage.length} messages; repeats the one that began it: ${yes(nextPage.some((one) => one.ts === parent.ts))}; its first reply is the one after the first page's: ${yes(nextPage.find((one) => one.ts !== parent.ts)?.ts === following?.ts)}`);
      }
      const missingReply = `${second.ts.split('.')[0]}.999999`;
      if (order(missingReply, second.ts) > 0 && (!replies[2] || order(missingReply, replies[2].ts) < 0)) {
        const nearest = await ask('conversations.replies', { channel: threadIn.id, ts: parent.ts, oldest: missingReply, inclusive: 'true', limit: '100' });
        say(`conversations.replies from a ts that isn't there: ${nearest.body.ok === true ? `the next reply after it first: ${yes(messagesOf(nearest.body).find((one) => one.ts !== parent.ts)?.ts === replies[2]?.ts)}` : failed(nearest)}`);
      }
      // PR 5: replies aren't in history, except one also sent to the channel.
      const inHistory = new Set(threadIn.messages.map((one) => one.ts));
      say(`PR 5: history leaves the thread's replies out: ${yes(replies.filter((one) => one.subtype !== 'thread_broadcast').every((one) => !inHistory.has(one.ts)))}; replies also sent to the channel in history: ${replies.filter((one) => one.subtype === 'thread_broadcast' && inHistory.has(one.ts)).length} of ${replies.filter((one) => one.subtype === 'thread_broadcast').length}`);
      const latest = replies.at(-1)!;
      if (latest.ts.split('.')[0] !== parent.ts.split('.')[0]) {
        const after = await ask('conversations.history', { channel: threadIn.id, oldest: `${Number(parent.ts.split('.')[0]) + 1}.000000`, latest: latest.ts, inclusive: 'true', limit: '200' });
        say(`PR 5: a thread shows in history by when it began, not by its latest reply: ${yes(!messagesOf(after.body).some((one) => one.ts === parent.ts))}`);
      }
    }
  } else say('conversations.replies: no thread with three replies or more in the channels asked about');

  // PR 8: history with only a start.
  if (busiest.messages.length >= 8) {
    const start = busiest.messages[busiest.messages.length - 2];
    const forward = messagesOf((await ask('conversations.history', { channel: busiest.id, oldest: start.ts, limit: '3' })).body);
    say(`PR 8: history with only oldest gives the messages just after it: ${yes(forward.length > 0 && forward.every((one) => busiest.messages.findIndex((other) => other.ts === one.ts) >= busiest.messages.length - 5))}; the newest instead: ${yes(forward[0]?.ts === busiest.messages[0].ts)}`);
  }

  say('# PR 2: finding by words');
  if (searches) {
    // As src/slack.ts asks: every sort of conversation, apps' messages too, newest first, by keyword alone. Six searches, within Slack's ten a minute.
    const search = (query: string) =>
      ask('assistant.search.context', {
        query,
        content_types: 'messages',
        channel_types: 'public_channel,private_channel,mpim,im',
        include_bots: 'true',
        sort: 'timestamp',
        sort_dir: 'desc',
        disable_semantic_search: 'true',
        limit: '20',
      });
    const hitsOf = (body: Record<string, unknown>): Record<string, unknown>[] => {
      const results = (body.results as { messages?: unknown } | undefined)?.messages;
      return Array.isArray(results) ? results.filter((one): one is Record<string, unknown> => typeof one === 'object' && one !== null) : [];
    };
    const broad = await search('the');
    const hits = hitsOf(broad.body);
    const results = (broad.body.results as { messages?: unknown } | undefined)?.messages;
    say(`assistant.search.context: ${broad.body.ok === true ? `ok, ${Array.isArray(results) ? results.length : 'no'} messages; fields of the answer ${keysOf(broad.body)}; of the results ${keysOf(broad.body.results)}` : failed(broad)}`);
    if (broad.body.ok === true) {
      const fields = [...new Set(hits.flatMap((hit) => Object.keys(hit).map(code)))].sort();
      const count = (field: string) => hits.filter((hit) => hit[field] !== undefined && hit[field] !== null && hit[field] !== '').length;
      const taken = hits.filter((hit) => typeof hit.channel_id === 'string' && /^[A-Z][A-Z0-9]{1,40}$/.test(hit.channel_id) && typeof hit.message_ts === 'string' && /^\d{1,12}\.\d{1,8}$/.test(hit.message_ts)).length;
      say(`its hits: ${hits.length}; fields any has ${fields.join(',') || 'none'}; with channel_id and message_ts as Homing takes them: ${taken}`);
      say(`of them with author_name: ${count('author_name')}; channel_name: ${count('channel_name')}; thread_ts: ${count('thread_ts')}; is_author_bot: ${count('is_author_bot')}, true: ${hits.filter((hit) => hit.is_author_bot === true).length}; content: ${count('content')}`);
      say(`a thread_ts that isn't the message's own: ${hits.filter((hit) => typeof hit.thread_ts === 'string' && hit.thread_ts !== hit.message_ts).length}; warnings: ${code([broad.body.warning, ...(((broad.body.response_metadata as { warnings?: unknown[] } | undefined)?.warnings) ?? [])].filter(Boolean).join(',')) || 'none'}`);
      // Homing calls the token's own user the user by this id, with nothing else asked.
      say(`of them by the token's own user, by author_user_id: ${hits.filter((hit) => hit.author_user_id === who.body.user_id).length}`);
      const stamps = hits.map((hit) => hit.message_ts).filter((ts): ts is string => typeof ts === 'string' && /^\d{1,12}\.\d{1,8}$/.test(ts));
      say(`its hits newest first, as sort timestamp and sort_dir desc ask: ${stamps.length < 2 ? 'not checkable, with fewer than two' : yes(stamps.every((ts, at) => at === 0 || order(stamps[at - 1], ts) >= 0))}`);
    }
    // A message's own words as a query: its longest few, which go only to Slack, and are never printed.
    const wordsOf = (raw: Raw) => [...new Set(String(raw.text ?? '').replace(/<[^>]*>/g, ' ').split(/[^\p{L}\p{N}]+/u).filter((word) => word.length >= 4))].sort((a, b) => b.length - a.length).slice(0, 3);
    const look = async (what: string, channel: string, raw: Raw | undefined, also: (hit: Record<string, unknown>) => string = () => '') => {
      const words = raw ? wordsOf(raw) : [];
      if (!raw || !words.length) return say(`${what}: none to look for`);
      const answer = await search(words.join(' '));
      if (answer.body.ok !== true) return say(`${what}: ${failed(answer)}`);
      const hit = hitsOf(answer.body).find((one) => one.channel_id === channel && one.message_ts === raw.ts);
      say(`${what}: found: ${yes(Boolean(hit))}${hit ? `; content is its text as history gives it: ${yes(hit.content === raw.text)}${also(hit)}` : ''}`);
    };
    const shape = (hit: Record<string, unknown>, people: string[]) => {
      const others = [...people, String(hit.author_user_id)];
      const name = hit.channel_name;
      const given = typeof name === 'string' && name !== '';
      return `; channel_name given: ${yes(given)}${given ? `, looks like an id: ${yes(/^[A-Z][A-Z0-9]{6,40}$/.test(name))}, is someone's id there: ${yes(others.includes(name))}, begins with mpdm-: ${yes(name.startsWith('mpdm-'))}` : ''}; channel_id begins with D: ${yes(String(hit.channel_id).startsWith('D'))}`;
    };
    const firstWithText = async (conversation: Record<string, unknown> | undefined) =>
      conversation ? messagesOf((await ask('conversations.history', { channel: String(conversation.id), limit: '20' })).body).find((one) => typeof one.text === 'string' && one.text.trim()) : undefined;
    await look("a reply's hit", aReply?.channel ?? '', aReply?.message, (hit) => `; carries its thread's ts: ${yes(hit.thread_ts === aReply?.thread)}`);
    const closed = conversations.find((one) => one.is_private === true && one.is_im !== true && one.is_mpim !== true && histories.some((history) => history.id === one.id && history.messages.some((raw) => typeof raw.text === 'string' && raw.text.trim())));
    await look('a message in a private channel', String(closed?.id ?? ''), histories.find((history) => history.id === closed?.id)?.messages.find((raw) => typeof raw.text === 'string' && raw.text.trim()), (hit) => shape(hit, []));
    const direct = conversations.find((one) => one.is_im === true);
    await look('a direct message', String(direct?.id ?? ''), await firstWithText(direct), (hit) => shape(hit, [String(direct?.user ?? ''), String(who.body.user_id)]));
    const groupConversation = conversations.find((one) => one.is_mpim === true);
    await look('a group conversation', String(groupConversation?.id ?? ''), await firstWithText(groupConversation), (hit) => shape(hit, [String(who.body.user_id)]));
    // A message shared without a comment, looked for by the words it shares: whether its hit shows them as its own.
    const shared = all.find((raw) => !String(raw.text ?? '').trim() && Array.isArray(raw.attachments) && raw.attachments.some((one: { is_share?: unknown }) => one?.is_share === true));
    const sharedIn = histories.find((history) => shared && history.messages.includes(shared));
    const sharedText = (shared?.attachments as { text?: unknown }[] | undefined)?.find((one) => typeof one.text === 'string')?.text;
    await look('a message shared without a comment, by the words it shares', sharedIn?.id ?? '', shared && { ...shared, text: sharedText }, (hit) => `; its hit shows words: ${yes(typeof hit.content === 'string' && hit.content.trim() !== '')}`);
    say(`history kept its pace while holding the search scopes: ${passed < 10 || (most <= 100 && busiest.next) ? 'no' : most > 100 ? 'yes' : 'not checkable, as no channel asked about has more than 100 messages'}`);
  } else say('assistant.search.context: not granted');

  say('# PR 7: what waits');
  // Whether a list gives every direct message's read state at once, which would make what waits one request: users.conversations, which
  // Homing lists them with, and conversations.list, whose page says unread counts come "for DM conversations only".
  const directs = conversations.filter((one) => one.is_im === true);
  const groups = conversations.filter((one) => one.is_mpim === true);
  const given = (all: Record<string, unknown>[], field: string) => all.filter((one) => field in one).length;
  say(`users.conversations gives read state for direct messages: ${directs.filter((one) => 'last_read' in one || 'unread_count' in one).length} of ${directs.length}`);
  const priorities = new Set(directs.map((one) => one.priority).filter((value) => typeof value === 'number'));
  say(`users.conversations for direct messages: is_open given: ${given(directs, 'is_open')}; priority given: ${given(directs, 'priority')}, in ${priorities.size} different values; latest given: ${given(directs, 'latest')}; updated given: ${given(directs, 'updated')}; is_user_deleted true: ${directs.filter((one) => one.is_user_deleted === true).length}`);
  const everyDirect = await ask('conversations.list', { types: 'im,mpim', exclude_archived: 'true', limit: '200' });
  if (everyDirect.body.ok === true) {
    const all = Array.isArray(everyDirect.body.channels) ? (everyDirect.body.channels as Record<string, unknown>[]) : [];
    const ims = all.filter((one) => one.is_im === true);
    say(`conversations.list gives read state for direct messages: unread_count_display ${given(ims, 'unread_count_display')} of ${ims.length}; last_read ${given(ims, 'last_read')}; latest ${given(ims, 'latest')}; for group conversations: unread_count_display ${given(all.filter((one) => one.is_mpim === true), 'unread_count_display')} of ${all.filter((one) => one.is_mpim === true).length}`);
  } else say(`conversations.list: ${failed(everyDirect)}`);
  // What conversations.info gives of each, which is what Homing asks, one at a time.
  const stateOf = async (sample: Record<string, unknown>[]) => {
    const fields = { answered: 0, display: 0, count: 0, lastRead: 0, latest: 0, latestTs: 0, unread: 0 };
    for (const one of sample) {
      const info = await ask('conversations.info', { channel: String(one.id) });
      const channel = (info.body.channel ?? {}) as Record<string, unknown>;
      if (info.body.ok !== true) continue;
      fields.answered++;
      if ('unread_count_display' in channel) fields.display++;
      if ('unread_count' in channel) fields.count++;
      if ('last_read' in channel) fields.lastRead++;
      if ('latest' in channel) fields.latest++;
      if (typeof (channel.latest as { ts?: unknown } | null)?.ts === 'string') fields.latestTs++;
      if (typeof channel.unread_count_display === 'number' && channel.unread_count_display > 0) fields.unread++;
    }
    return `${fields.answered} answered; unread_count_display ${fields.display}, unread_count ${fields.count}, last_read ${fields.lastRead}, latest ${fields.latest}, with a ts ${fields.latestTs}; something unread in ${fields.unread}`;
  };
  say(`conversations.info for ${Math.min(5, directs.length)} direct messages: ${await stateOf(directs.slice(0, 5))}`);
  say(`conversations.info for ${Math.min(3, groups.length)} group conversations: ${await stateOf(groups.slice(0, 3))}`);
  if (directs[0]) {
    const markOf = async () => ((await ask('conversations.info', { channel: String(directs[0].id) })).body.channel as Record<string, unknown> | undefined)?.last_read;
    const before = await markOf();
    await ask('conversations.history', { channel: String(directs[0].id), limit: '5' });
    const after = await markOf();
    say(`reading a direct message, and asking its read state, leaves its read mark where it was: ${yes(before === after)}`);
  }
  // Whether a message the person posts moves their read mark, as the stand-in has it, so their own newest message never shows as
  // unread where Slack gives no count: of up to 20 direct messages, those whose newest message is their own, how many have the read
  // mark at it, and of those posted through an app, as Homing posts with a user token, the same.
  const own = { newest: 0, marked: 0, app: 0, appMarked: 0 };
  for (const one of directs.slice(0, 20)) {
    const info = await ask('conversations.info', { channel: String(one.id) });
    const channel = (info.body.channel ?? {}) as Record<string, unknown>;
    const latest = channel.latest as Record<string, unknown> | null | undefined;
    if (info.body.ok !== true || typeof latest?.ts !== 'string' || latest.user !== who.body.user_id || typeof channel.last_read !== 'string') continue;
    const marked = order(channel.last_read, latest.ts) >= 0;
    const app = typeof latest.app_id === 'string' || typeof latest.bot_id === 'string';
    own.newest++;
    own.marked += marked ? 1 : 0;
    own.app += app ? 1 : 0;
    own.appMarked += app && marked ? 1 : 0;
  }
  say(`direct messages whose newest message is yours: ${own.newest}, with your read mark at it: ${own.marked}; of those posted through an app: ${own.app}, with your read mark at it: ${own.appMarked}`);
  if (todos) {
    const saved = await ask('todos.list', { status: 'pending', sort_by: 'date_due', sort_direction: 'asc', limit: '50' });
    if (saved.body.ok === true) {
      const all = Array.isArray(saved.body.todos) ? (saved.body.todos as Record<string, unknown>[]) : [];
      const sources = new Map<string, number>();
      for (const one of all) sources.set(code(one.source_type ?? 'none'), (sources.get(code(one.source_type ?? 'none')) ?? 0) + 1);
      const messages = all.filter((one) => one.source_type === 'message');
      const threaded = messages.filter((one) => typeof one.permalink === 'string' && one.permalink.includes('thread_ts=')).length;
      const statuses = [...new Set(all.map((one) => code(one.status ?? 'none')))].sort().join(',') || 'none';
      say(`todos.list: ok, fields of the answer ${keysOf(saved.body)}; ${all.length} pending to-dos; by source_type: ${[...sources].map(([name, count]) => `${name} ${count}`).join(', ') || 'none'}; statuses ${statuses}; next_cursor set: ${yes(cursorOf(saved.body) !== undefined)}`);
      say(`todos.list: fields of a saved message ${keysOf(messages[0])}; date_due given: ${messages.filter((one) => typeof one.date_due === 'number').length} of ${messages.length}; a link naming its thread: ${threaded}`);
    } else say(`todos.list: ${failed(saved)}`);
  } else say('todos.list: not granted');

  say('# PR 6: a direct message with someone by their name');
  const listed = await ask('users.list', { limit: '200' });
  if (listed.body.ok === true) {
    const members = Array.isArray(listed.body.members) ? (listed.body.members as Record<string, unknown>[]) : [];
    const count = (test: (member: Record<string, unknown>) => boolean) => members.filter(test).length;
    const mine = members.find((member) => member.id === who.body.user_id);
    const profileOf = (member: Record<string, unknown>) => (typeof member.profile === 'object' && member.profile !== null ? member.profile : {}) as Record<string, unknown>;
    say(`users.list: ${members.length} on its first page of 200; next_cursor set: ${yes(cursorOf(listed.body) !== undefined)}; you among them: ${yes(Boolean(mine))}`);
    say(`users.list: deleted given: ${count((member) => typeof member.deleted === 'boolean')}, true: ${count((member) => member.deleted === true)}; is_bot given: ${count((member) => typeof member.is_bot === 'boolean')}, true: ${count((member) => member.is_bot === true)}; is_app_user true: ${count((member) => member.is_app_user === true)}; Slackbot listed: ${yes(members.some((member) => member.id === 'USLACKBOT'))}`);
    say(`users.list: is_stranger true: ${count((member) => member.is_stranger === true)}; another team_id than yours: ${count((member) => typeof member.team_id === 'string' && member.team_id !== mine?.team_id)}; enterprise_user given: ${count((member) => typeof member.enterprise_user === 'object')}; profile.title given: ${count((member) => typeof profileOf(member).title === 'string')}, not empty: ${count((member) => typeof profileOf(member).title === 'string' && profileOf(member).title !== '')}`);
  } else say(`users.list: ${failed(listed)}`);
  const ims = conversations.filter((one) => one.is_im === true);
  say(`users.conversations with direct messages: each says is_im: ${yes(ims.every((one) => one.is_im === true))}; each says who it's with: ${ims.filter((one) => typeof one.user === 'string').length} of ${ims.length}`);

  say(`# Asked: ${Object.entries(asked).map(([method, count]) => `${method} ${count}`).join(', ')}`);
}

/**
 * Posts, as the token's user, in a channel with nobody else in it, what sending a message the person
 * approved relies on (issue #192, piece two, PR 2), and says each answer with say: the fields of what
 * a post comes back as, whether &amp; is stored once, how a bare link and an emoji are stored, whether
 * a typed @channel stays plain text, whether 4,000 characters as sent is one message, and whether a
 * reply sent with the first message's ts lands in its thread. It posts five messages there, a second
 * apart, and prints only field names and yes or no, never what it posted or an id.
 */
export async function postToSlack(site: string, token: string, channel: string, say: (line: string) => void): Promise<void> {
  const ask = async (method: string, args: Record<string, string>): Promise<Record<string, unknown>> => {
    const response = await fetch(new URL(`/api/${method}`, site), {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(args),
      signal: AbortSignal.timeout(15_000),
    });
    try {
      return JSON.parse(await response.text()) as Record<string, unknown>;
    } catch {
      return { ok: false, error: `http_${response.status}_not_json` };
    }
  };
  const members = await ask('conversations.members', { channel, limit: '10' });
  if (!Array.isArray(members.members) || members.members.length !== 1) {
    say(`the channel has only you in it: no (${code(members.error ?? 'more_members')}), so nothing was posted`);
    return;
  }
  // Escaped as Homing escapes it, a second apart, as Slack takes one post a second in a channel.
  const escaped = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const post = async (text: string, thread?: string) => {
    const answer = await ask('chat.postMessage', { channel, text: escaped(text), ...(thread && { thread_ts: thread }) });
    await new Promise((resolve) => setTimeout(resolve, 1_100));
    return answer;
  };
  const stored = (answer: Record<string, unknown>) => String((answer.message as { text?: unknown } | undefined)?.text ?? '');
  const first = await post('Q&A <@U00000000> and <!channel> @channel');
  say(`chat.postMessage: ${first.ok === true ? `ok, fields of the answer ${keysOf(first)}; of its message ${keysOf(first.message)}` : code(first.error)}`);
  const message = (first.message ?? {}) as Record<string, unknown>;
  say(`the message has user: ${yes(typeof message.user === 'string')}; bot_id: ${yes(typeof message.bot_id === 'string')}; app_id: ${yes(typeof message.app_id === 'string')}; a subtype: ${yes('subtype' in message)}`);
  say(`&amp; stored once: ${yes(stored(first).startsWith('Q&amp;A '))}; a typed mention and <!channel> stay escaped: ${yes(stored(first).includes('&lt;@U00000000&gt;') && stored(first).includes('&lt;!channel&gt;'))}; a typed @channel stays plain: ${yes(stored(first).endsWith(' @channel'))}`);
  const link = await post('see https://example.com/a?b=1&c=2');
  const wrapped = 'see <https://example.com/a?b=1&amp;c=2>';
  const labeled = 'see <https://example.com/a?b=1&amp;c=2|https://example.com/a?b=1&amp;c=2>';
  say(`a bare link is stored as <link>: ${yes(stored(link) === wrapped)}; as <link|link>: ${yes(stored(link) === labeled)}; otherwise: ${yes(stored(link) !== wrapped && stored(link) !== labeled)}`);
  const emoji = await post('Shipped 🎉');
  say(`an emoji is stored as a :name:: ${yes(/^Shipped :[a-z0-9_+'-]+:$/.test(stored(emoji)))}; as it was sent: ${yes(stored(emoji) === 'Shipped 🎉')}`);
  const long = await post('x'.repeat(4_000));
  const latest = await ask('conversations.history', { channel, limit: '3' });
  const since = Array.isArray(latest.messages) && typeof long.ts === 'string' ? (latest.messages as Raw[]).filter((one) => order(one.ts, long.ts as string) >= 0).length : 0;
  say(`4,000 characters as sent is one message: ${yes(long.ok === true && since === 1 && stored(long).length === 4_000)}`);
  if (typeof first.ts === 'string') {
    const reply = await post('A reply', first.ts);
    say(`a reply sent with the first message's ts lands in its thread: ${yes((reply.message as { thread_ts?: unknown } | undefined)?.thread_ts === first.ts)}`);
  }
}

if (import.meta.main) {
  const token = process.env.SLACK_LIVE_TOKEN?.trim() || (await readFile(join(homedir(), '.config/homing/slack-live.token'), 'utf8').catch(() => '')).trim();
  if (!token) {
    console.error('Give a user token as SLACK_LIVE_TOKEN, or in ~/.config/homing/slack-live.token.');
    process.exit(1);
  }
  await askSlack('https://slack.com', token, (line) => console.log(line));
  // Posting, by hand, only in a channel with nobody else in it, by its id.
  const channel = process.env.SLACK_LIVE_POST_CHANNEL?.trim();
  if (channel) await postToSlack('https://slack.com', token, channel, (line) => console.log(line));
}
