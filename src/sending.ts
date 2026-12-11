// Sending what the person approved (spec §6, guarantee 1): an email their
// assistant wrote as a draft in their own mailbox, or an invitation, a change
// or cancellation others get, or an answer, in their own calendar. A send
// proposal shows it to them exactly. Approving, on the card or the page,
// checks it can still go as shown, outside any transaction, then marks the
// proposal approved and sending, sends it once, outside any transaction, and
// records how that ended. Nothing is ever sent twice: when Homing can't tell
// whether it went, it looks once, and a send left unsettled is settled later
// the same way, never by sending. A send that ends without going leaves no
// draft of Homing's behind, and an email the person took over in Outlook ends,
// its draft left to them.

import postgres from 'postgres';
import type { OutgoingEvent } from './calendar.ts';
import { ConnectionUnusable, kindOf, Unanswered, type Broker } from './connections.ts';
import type { Access, Sends, Sent, Taken } from './connectors.ts';
import { withPrincipal } from './db.ts';
import type { OutgoingMail } from './mail.ts';
import { asOwner, grants, placeById, problemOf, referenceTo, type Place, type Problem } from './places.ts';
import { cantSend, draftMissing, readProposal, Undecidable, type Proposal, type ProposalView } from './proposals.ts';
import { accessibleSpaces } from './spaces.ts';

/** How long checking what waits may take, and sending it. */
const checkTimeLimit = 15_000;
const sendTimeLimit = 30_000;
/** How long a send may stay unsettled before Homing looks how it ended, and how long it may not show after it was approved before it counts as not sent. */
const settleAfter = 2 * 60_000;
const giveUpAfter = 60 * 60_000;

/** What a send proposal holds, with what approving it is checked against: an email's draft, or what goes from a calendar. */
type Held = OutgoingMail | OutgoingEvent;

/** How a send ended: sent, with the reference of what it sent or changed, unless its id names nothing, refused, with why, or unknown. */
type Ended = { outcome: 'sent'; result: string | null } | { outcome: 'refused'; result: string } | { outcome: 'unknown'; result: null };

/** That it was sent, with the reference of what it sent or changed, or none when the system gave no id that names it. */
const sentFrom = (place: Place, { id }: Sent): Ended => ({ outcome: 'sent', result: id === null ? null : referenceTo(place, id) });

/** The person's own send proposal, as it stands, with what it holds and the place it goes from, or undefined. */
async function sendOf(broker: Broker, person: string, proposalId: string) {
  return withPrincipal(broker.sql, { person }, async (s) => {
    const [row] = await s.tx<(Pick<Proposal, 'id' | 'agent' | 'outcome' | 'outcomeAt' | 'result' | 'draft'> & { placeId: string; state: Proposal['state']; change: { mail?: OutgoingMail; event?: OutgoingEvent } })[]>`
      select id, place_id, agent, outcome, outcome_at, result, draft, change,
             case when state = 'open' and expires_at <= now() then 'expired' else state end as state
      from proposals
      where id = ${proposalId}::uuid and action = 'send' and private_to = ${person}::uuid and space_id in (${accessibleSpaces(s)})
    `;
    const held: Held | undefined = row?.change.mail ?? row?.change.event;
    if (!row || !held) return undefined;
    const place = await placeById(s, row.placeId);
    return place && { ...row, held, place };
  });
}

type Found = NonNullable<Awaited<ReturnType<typeof sendOf>>>;

/** What a place does for what waits there, as its connector does it, or why Homing can't use it now. */
function sendsIn(broker: Broker, place: Place & { removed: boolean }): { sends: Sends<Held> } | { unusable: 'removed' | 'not set up' | 'needs attention' | 'not allowed' } {
  const connector = broker.connectors.get(place.connector);
  const sends = kindOf(connector, place.kind)?.sends as Sends<Held> | undefined;
  if (place.removed) return { unusable: 'removed' };
  if (!connector?.ready || !sends) return { unusable: 'not set up' };
  if (place.status === 'needs attention') return { unusable: 'needs attention' };
  if (!grants(place, sends.needs)) return { unusable: 'not allowed' };
  return { sends };
}

/** Sending from a place, as its connector does it, or why Homing can't now, in words for the person. */
function sendingFrom(broker: Broker, place: Place & { removed: boolean }): { sends: Sends<Held> } | { problem: string } {
  const from = sendsIn(broker, place);
  if ('sends' in from) return from;
  const connector = broker.connectors.get(place.connector);
  const vendor = connector?.vendor ?? place.connector;
  return {
    problem: {
      removed: `Your ${place.address} isn’t connected there any more, so nothing was sent. Connect it again, or do it yourself.`,
      'not set up': `This Homing isn’t set up to reach ${connector?.name ?? place.connector} any more, so nothing was sent.`,
      'needs attention': `Sign in to ${vendor} again in the space’s Connections first. Nothing was sent.`,
      'not allowed': `${vendor} hasn’t allowed Homing to send from ${place.address}. Let Homing act for you in the space’s Connections, then send it. Nothing was sent.`,
    }[from.unusable],
  };
}

/** Looks in the place as the person, within the time checking has, never changing anything, or says why Homing can't. */
async function looking<T>(broker: Broker, person: string, place: Place & { removed: boolean }, fn: (sends: Sends<Held>, access: Access) => Promise<T>): Promise<T | { problem: string }> {
  const from = sendingFrom(broker, place);
  if ('problem' in from) return from;
  const connector = broker.connectors.get(place.connector)!;
  try {
    return await asOwner(broker, connector, { person }, place, 'read', AbortSignal.timeout(checkTimeLimit), (access) => fn(from.sends, access));
  } catch (error) {
    const problem = problemOf(connector, place, error);
    if (problem === 'withdrawn') return { problem: `${connector.vendor} no longer lets Homing send from ${place.address}. Let Homing act for you again in the space’s Connections. Nothing was sent.` };
    if (problem === 'needs attention') return { problem: `Sign in to ${connector.vendor} again in the space’s Connections first. Nothing was sent.` };
    return { problem: `${connector.vendor} didn’t answer, so nothing was sent. Try again in a moment.` };
  }
}

/** Whether what waits went, by looking, or { problem } when Homing couldn't look. */
const wentNow = (broker: Broker, person: string, found: Found) => looking(broker, person, found.place, (sends, access) => sends.went(access, found.held));

const isSent = (went: Sent | { waiting: string | null } | undefined | { problem: string }): went is Sent => typeof went === 'object' && 'id' in went;

/** What the person is told when Homing couldn't check or record their decision now, as when the database was busy: nothing was sent. */
const unanswered = (error: unknown): never => {
  if (error instanceof postgres.PostgresError) {
    console.error(error);
    throw new Undecidable('changed', 'Homing couldn’t check it just now, so nothing was sent. Try again in a moment.');
  }
  throw error;
};

/** What the person is told when they press Send on an email whose draft Microsoft doesn't have just now. */
const missingSaid = `${draftMissing} Nothing was sent.`;

/** What the person is told when they press Send on an email they took over in Outlook meanwhile. */
const takenSaid: Record<Taken, string> = {
  sent: 'It was sent from Outlook, not by Homing, so Homing won’t send it again.',
  kept: 'It was changed in Outlook, so the draft is yours now, and Homing won’t send it.',
  gone: 'Its draft was deleted or moved in Outlook, so there’s nothing to send.',
};

/**
 * Approves sending what a send proposal holds, as the person, from its card or its page, and sends it
 * (spec §6). First, outside any transaction, Homing checks it can send from the place, and that it can
 * still go as it was shown: a draft the person took over in Outlook since, sent, changed, deleted or
 * moved there, is never sent, and its proposal ends so; one Homing can't check, an event changed or
 * gone, or an invitation whose start passed, is never sent either, and the proposal stays open,
 * saying why, to be declined. Then, in one transaction, the person's decision, exactly as shown,
 * marks it approved and sending. Then Homing sends it once, outside any transaction, and records how
 * it ended. 'not a send' for any other proposal, and undefined for none of theirs.
 */
export async function approveSend(
  broker: Broker,
  person: string,
  proposalId: string,
  decision: { shown?: string; decidedIn?: string },
): Promise<ProposalView | undefined | 'not a send'> {
  const found = await sendOf(broker, person, proposalId);
  if (!found) return 'not a send';
  if (found.state === 'expired') throw new Undecidable('expired', 'This expired, so nothing was sent.');
  if (found.state === 'withdrawn') throw new Undecidable('decided', 'It was withdrawn, so nothing was sent.');
  if (found.state === 'taken over' && found.draft && found.draft !== 'discarded') throw new Undecidable('decided', takenSaid[found.draft]);
  if (found.state !== 'open') throw new Undecidable('decided', 'This was already decided.');
  // A draft missing at the last look is looked for again below.
  const cant = cantSend({ ...found, missingSince: null });
  if (cant) throw new Undecidable('changed', cant);
  if (decision.shown !== found.held.shown) throw new Undecidable('changed', 'This changed after you opened it. Check it again before sending it.');

  if (takesOver(broker, found.place)) {
    // A look of its own, never one under way, which may have looked before the person last changed it.
    const taken = await lookOnce(broker, person, found).catch(unanswered);
    if (typeof taken === 'object') throw new Undecidable('changed', taken.problem);
    if (taken === 'missing') throw new Undecidable('changed', missingSaid);
    if (taken) throw new Undecidable('decided', takenSaid[taken]);
  } else {
    const why = await looking(broker, person, found.place, async (sends, access) => sends.check?.(access, found.held, found.agent ?? 'your assistant'));
    if (typeof why === 'object') throw new Undecidable('changed', why.problem);
    if (why) {
      await withPrincipal(broker.sql, { person }, (s) => s.tx`
        update proposals set result = ${why} where id = ${proposalId}::uuid and state = 'open' and outcome is null and result is null
      `);
      throw new Undecidable('changed', why);
    }
  }

  await withPrincipal(broker.sql, { person, direct: true }, async (s) => {
    const [row] = await s.tx<{ state: string; result: string | null; expired: boolean; missing: boolean }[]>`
      select state, result, expires_at <= now() as expired, missing_since is not null as missing from proposals where id = ${proposalId}::uuid and private_to = ${person}::uuid for update
    `;
    if (!row || row.state !== 'open' || row.expired || row.result || row.missing) throw new Undecidable('decided', 'This was decided or changed meanwhile, so nothing was sent.');
    await s.tx`update proposals set state = 'approved', outcome = 'sending', decided_in = ${decision.decidedIn ?? null} where id = ${proposalId}::uuid`;
  }).catch(unanswered);

  await record(broker, person, proposalId, await send(broker, person, found));
  return withPrincipal(broker.sql, { person }, (s) => readProposal(s, proposalId));
}

/**
 * Sends it once, as the person, recorded as a use of its place for the assistant that proposed it,
 * with what it sent or changed. When the system refused, it wasn't sent, and why is said in plain
 * words. When it didn't answer, Homing looks once: shown there means it went, and otherwise it can't
 * tell, which it says. Never sent again either way.
 */
async function send(broker: Broker, person: string, found: Found): Promise<Ended> {
  const { place, held } = found;
  const from = sendingFrom(broker, place);
  if ('problem' in from) return { outcome: 'refused', result: 'Homing couldn’t send from the account any more' };
  const connector = broker.connectors.get(place.connector)!;
  try {
    const sent = await asOwner(broker, connector, { person }, place, 'send', AbortSignal.timeout(sendTimeLimit), async (access) => {
      const done = await from.sends.send(access, held);
      if (done.id !== null) await access.acted(done.id, done.link);
      return done;
    }, found.agent ?? undefined);
    return sentFrom(place, sent);
  } catch (error) {
    // Without a token, nothing was asked of the system.
    if (error instanceof ConnectionUnusable) return { outcome: 'refused', result: error.reason === 'needs attention' ? 'the account needs its owner to sign in again' : 'Homing couldn’t send from the account any more' };
    if (error instanceof Unanswered) return { outcome: 'refused', result: `${connector.vendor} didn’t answer in time` };
    const why = from.sends.refusal(error);
    if (why) return { outcome: 'refused', result: why };
    const went = await wentNow(broker, person, found);
    return isSent(went) ? sentFrom(place, went) : { outcome: 'unknown', result: null };
  }
}

/** Records how a send ended, as Homing acts for the person, once: only while it's still sending. */
async function record(broker: Broker, person: string, proposalId: string, ended: Ended): Promise<void> {
  await withPrincipal(broker.sql, { person }, (s) => s.tx`
    update proposals set outcome = ${ended.outcome}, result = ${ended.result} where id = ${proposalId}::uuid and outcome = 'sending'
  `);
}

/**
 * Settles a send left sending, such as when Homing stopped between approving and sending, once it's
 * been so for a while, by looking, never by sending: shown there means it went, and gone means Homing
 * can't tell. Not there an hour after it was approved means it wasn't sent, such as a draft still in
 * the Drafts folder, unless it may still go, such as a draft in the Outbox, so Homing can't tell.
 * Called wherever its outcome is shown: its card, its page, and `read`.
 */
export async function settleSend(broker: Broker, person: string, proposalId: string): Promise<void> {
  const found = await sendOf(broker, person, proposalId);
  if (!found || found.outcome !== 'sending' || !found.outcomeAt || Date.now() - found.outcomeAt.getTime() < settleAfter) return;
  const went = await wentNow(broker, person, found);
  if (went && 'problem' in went) return;
  const ended: Ended | undefined = isSent(went)
    ? sentFrom(found.place, went)
    : went === undefined
      ? { outcome: 'unknown', result: null }
      : Date.now() - found.outcomeAt.getTime() <= giveUpAfter
        ? undefined
        : went.waiting
          ? { outcome: 'refused', result: went.waiting }
          : { outcome: 'unknown', result: null };
  if (ended) await record(broker, person, proposalId, ended);
}

/** Whether what waits in a place is a draft its owner can take over in the system's own app, such as an email. */
function takesOver(broker: Broker, place: Place): boolean {
  return Boolean(kindOf(broker.connectors.get(place.connector), place.kind)?.sends?.taken);
}

/** What a look found: how the person took the draft over, that it's missing for now, or nothing, or why Homing couldn't look. */
type Seen = Taken | 'missing' | undefined | { problem: string };

/** How long a draft may be missing before Homing ends its send as deleted or moved: longer than sending one takes. */
const missingFor = '10 minutes';
/** How long recording what a look found waits for the proposal's lock, which discarding its draft may hold while it asks the system. */
const recordWait = 2_000;

/**
 * Looks once whether the person took over in Outlook the draft a send proposal holds, while it waits,
 * and if so ends it so, recording what Homing found: sent from Outlook or on its way, changed there,
 * or deleted or moved out of Drafts. Homing only looks, as the person, with nothing of the database
 * held meanwhile, and never moves, deletes or sends such a draft. Then, briefly, under the
 * proposal's own lock, which discarding a draft takes too, it reads that the send still waits and
 * records what it found, so a send approved meanwhile is never ended. A draft Graph doesn't have,
 * as while it's being sent, ends as deleted or moved only once it's been missing for a while, and
 * until then the proposal says Homing couldn't find it. Ending it is Homing's own record, for the
 * person, never through an assistant. What it found, or { problem } when Homing couldn't look.
 */
async function lookOnce(broker: Broker, person: string, found: Found): Promise<Seen> {
  const seen = await looking(broker, person, found.place, async (sends, access) => sends.taken?.(access, found.held));
  if (typeof seen === 'object') return seen;
  return withPrincipal(broker.sql, { person }, async (s) => {
    await s.tx`select set_config('lock_timeout', ${`${recordWait}ms`}, true), pg_advisory_xact_lock(hashtextextended(${`homing.draft ${found.id}`}, 0))`;
    const [now] = await s.tx<{ state: string; draft: Taken | null; waits: boolean; missing: boolean; longMissing: boolean }[]>`
      select state, draft, state = 'open' and expires_at > now() and outcome is null as waits,
             missing_since is not null as missing, missing_since <= now() - ${missingFor}::interval as long_missing
      from proposals where id = ${found.id}::uuid
    `;
    if (!now?.waits) return now?.state === 'taken over' ? (now.draft ?? undefined) : undefined;
    const taken = seen === 'missing' ? (now.longMissing ? 'gone' : undefined) : seen;
    if (taken) {
      await s.tx`update proposals set state = 'taken over', draft = ${taken} where id = ${found.id}::uuid`;
      return taken;
    }
    // Missing for now, or found again.
    if ((seen === 'missing') !== now.missing) await s.tx`update proposals set missing_since = ${seen === 'missing' ? new Date() : null} where id = ${found.id}::uuid`;
    return seen;
  });
}

/** Looks under way, by proposal, so the lists and pages that ask meanwhile share one rather than asking again. */
const looks = new Map<string, Promise<Seen>>();

/** A look at the send, or the one already under way. Never throws. */
function sharedLook(broker: Broker, person: string, found: Found): Promise<Seen> {
  const going = looks.get(found.id);
  if (going) return going;
  const look = lookOnce(broker, person, found)
    .catch((error: unknown) => (console.error(error), undefined))
    .finally(() => looks.get(found.id) === look && looks.delete(found.id));
  looks.set(found.id, look);
  return look;
}

/** How long the person opening a send, or the app listing what waits for them, waits for Homing to look whether they took it over. */
const lookWait = 3_000;

/** Resolves with what work gave within so many milliseconds, or with undefined after that, while it goes on. */
async function within<T>(work: Promise<T>, ms: number): Promise<T | undefined> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<undefined>((resolve) => (timer = setTimeout(() => resolve(undefined), ms)));
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Where the person or Homing looks at an email of theirs that waits to be sent, such as its card, its
 * page or an assistant's `read` of it: whether they took it over in Outlook, which ends it (spec §6).
 * Waits at most lookWait for all of it, and the look goes on after that. Never throws.
 */
export async function lookAtSend(broker: Broker, person: string, proposalId: string): Promise<void> {
  const look = async () => {
    const found = await sendOf(broker, person, proposalId);
    if (!found || found.state !== 'open' || found.outcome !== null || !found.held.shown || !takesOver(broker, found.place)) return;
    await sharedLook(broker, person, found);
  };
  await within(look().catch((error: unknown) => void console.error(error)), lookWait);
}

/** How many of the person's emails that wait one look at what waits for them looks at, the newest, and how many of those at once, within what Outlook takes for one mailbox. */
const lookMost = 5;
const lookAtOnce = 3;

/**
 * Where what waits for the person is listed, such as Home, the list of what waits, and `context`:
 * whether they took over in Outlook any of their own emails that wait to be sent, the newest few,
 * which ends those (spec §6). Looks at a few at a time, as the person, sharing any look already
 * under way, and waits at most so long for all of it; the looks go on after that. Never throws, and
 * asks nothing of any system when nothing of the person's waits so.
 */
export async function lookAtSends(broker: Broker, person: string, wait = lookWait): Promise<void> {
  const look = async () => {
    const ids = await withPrincipal(broker.sql, { person }, (s) => s.tx<{ id: string }[]>`
      select id from proposals
      where private_to = ${person}::uuid and space_id in (${accessibleSpaces(s)}) and action = 'send' and state = 'open' and expires_at > now()
        and outcome is null and change -> 'mail' ? 'shown'
      order by created_at desc
      limit ${lookMost}
    `);
    let next = 0;
    const one = async (): Promise<void> => {
      for (let at = next++; at < ids.length; at = next++) {
        const found = await sendOf(broker, person, ids[at].id).catch((error: unknown) => void console.error(error));
        if (found && takesOver(broker, found.place)) await sharedLook(broker, person, found);
      }
    };
    await Promise.all(Array.from({ length: Math.min(lookAtOnce, ids.length) }, one));
  };
  await within(look().catch((error: unknown) => void console.error(error)), wait);
}

/** How long someone deciding or withdrawing waits for Homing to move a draft, which goes on after that within the time checking has. */
export const discardWait = 5_000;

/** Why Homing hasn't moved a draft whose send won't go, in the place it's in: slow, when it didn't within discardWait. */
export interface Undiscarded {
  place: Place;
  problem: Problem | 'removed';
}

/**
 * Leaves no draft of Homing's behind once a send ended without going, withdrawn, declined or
 * expired (spec §6): its draft goes to Deleted Items, where the person can get it back, while it's
 * still a draft as Homing wrote it, never one they changed or sent, as the person, recorded as a use
 * of its place for the assistant that wrote it, and what became of it is recorded once. Called only
 * where someone acts or the person looks, outside the transaction that ended it: declining on the
 * card or the page, withdrawing, and the person opening its card or its page, never an assistant
 * reading it. Nothing for what waits without a draft, such as an invitation.
 *
 * One look acts at a time, under a lock of the proposal's own, and another waits for it and finds
 * what it recorded. Undefined once that's recorded or there's nothing to do, or why it isn't yet:
 * when it takes longer than discardWait, it goes on, and the answer goes without it.
 */
export async function discardUnsent(broker: Broker, person: string, proposalId: string): Promise<Undiscarded | undefined> {
  const found = await sendOf(broker, person, proposalId);
  if (!found || found.draft !== null || !(found.state === 'rejected' || found.state === 'withdrawn' || found.state === 'expired')) return undefined;
  const { place } = found;
  const connector = broker.connectors.get(place.connector);
  if (!connector || !kindOf(connector, place.kind)?.sends?.discard) return undefined;
  const from = sendsIn(broker, place);
  if ('unusable' in from) return { place, problem: from.unusable };
  const work = withPrincipal(broker.sql, { person }, async (s) => {
    await s.tx`select set_config('lock_timeout', ${`${checkTimeLimit}ms`}, true), pg_advisory_xact_lock(hashtextextended(${`homing.draft ${found.id}`}, 0))`;
    const [now] = await s.tx<{ draft: string | null }[]>`select draft from proposals where id = ${found.id}::uuid`;
    if (now?.draft) return undefined;
    const left = await asOwner(broker, connector, { person }, place, 'discard', AbortSignal.timeout(checkTimeLimit), (access) => from.sends.discard!(access, found.held), found.agent ?? undefined);
    await s.tx`update proposals set draft = ${left} where id = ${found.id}::uuid and draft is null`;
    return undefined;
  }).catch((error: unknown): Undiscarded => {
    const problem = problemOf(connector, place, error);
    return { place, problem: problem === 'gone' ? 'failed' : problem };
  });
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<Undiscarded>((resolve) => (timer = setTimeout(() => resolve({ place, problem: 'slow' }), discardWait)));
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}
