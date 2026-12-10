// Sending what the person approved (spec §6, guarantee 1): an email their
// assistant wrote as a draft in their own mailbox, or an invitation, a change
// or cancellation others get, or an answer, in their own calendar. A send
// proposal shows it to them exactly. Approving, on the card or the page,
// checks it can still go as shown, outside any transaction, then marks the
// proposal approved and sending, sends it once, outside any transaction, and
// records how that ended. Nothing is ever sent twice: when Homing can't tell
// whether it went, it looks once, and a send left unsettled is settled later
// the same way, never by sending.

import type { OutgoingEvent } from './calendar.ts';
import { ConnectionUnusable, kindOf, Unanswered, type Broker } from './connections.ts';
import type { Access, Sends, Sent } from './connectors.ts';
import { withPrincipal } from './db.ts';
import type { OutgoingMail } from './mail.ts';
import { asOwner, grants, placeById, problemOf, referenceTo, type Place } from './places.ts';
import { cantSend, readProposal, Undecidable, type Proposal, type ProposalView } from './proposals.ts';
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
    const [row] = await s.tx<(Pick<Proposal, 'id' | 'agent' | 'outcome' | 'outcomeAt' | 'result'> & { placeId: string; state: Proposal['state']; change: { mail?: OutgoingMail; event?: OutgoingEvent } })[]>`
      select id, place_id, agent, outcome, outcome_at, result, change,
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

/** Sending from a place, as its connector does it, or why Homing can't now, in words for the person. */
function sendingFrom(broker: Broker, place: Place & { removed: boolean }): { sends: Sends<Held> } | { problem: string } {
  const connector = broker.connectors.get(place.connector);
  const sends = kindOf(connector, place.kind)?.sends as Sends<Held> | undefined;
  const vendor = connector?.vendor ?? place.connector;
  if (place.removed) return { problem: `Your ${place.address} isn’t connected there any more, so nothing was sent. Connect it again, or do it yourself.` };
  if (!connector?.ready || !sends) return { problem: `This Homing isn’t set up to reach ${connector?.name ?? place.connector} any more, so nothing was sent.` };
  if (place.status === 'needs attention') return { problem: `Sign in to ${vendor} again in the space’s Connections first. Nothing was sent.` };
  if (!grants(place, sends.needs)) return { problem: `${vendor} hasn’t allowed Homing to send from ${place.address}. Let Homing act for you in the space’s Connections, then send it. Nothing was sent.` };
  return { sends };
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

/**
 * Approves sending what a send proposal holds, as the person, from its card or its page, and sends it
 * (spec §6). First, outside any transaction, Homing checks it can send from the place, and that it can
 * still go as it was shown: a draft changed, deleted or sent in Outlook since, or one Homing can't
 * check, an event changed or gone, or an invitation whose start passed, is never sent, and the
 * proposal stays open, saying why, to be declined. Then, in one transaction, the person's decision,
 * exactly as shown, marks it approved and sending. Then Homing sends it once, outside any
 * transaction, and records how it ended. 'not a send' for any other proposal, and undefined for none
 * of theirs.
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
  if (found.state !== 'open') throw new Undecidable('decided', 'This was already decided.');
  const cant = cantSend(found);
  if (cant) throw new Undecidable('changed', cant);
  if (decision.shown !== found.held.shown) throw new Undecidable('changed', 'This changed after you opened it. Check it again before sending it.');

  const why = await looking(broker, person, found.place, (sends, access) => sends.check(access, found.held, found.agent ?? 'your assistant'));
  if (typeof why === 'object') throw new Undecidable('changed', why.problem);
  if (why) {
    await withPrincipal(broker.sql, { person }, (s) => s.tx`
      update proposals set result = ${why} where id = ${proposalId}::uuid and state = 'open' and outcome is null and result is null
    `);
    throw new Undecidable('changed', why);
  }

  await withPrincipal(broker.sql, { person, direct: true }, async (s) => {
    const [row] = await s.tx<{ state: string; result: string | null; expired: boolean }[]>`
      select state, result, expires_at <= now() as expired from proposals where id = ${proposalId}::uuid and private_to = ${person}::uuid for update
    `;
    if (!row || row.state !== 'open' || row.expired || row.result) throw new Undecidable('decided', 'This was decided or changed meanwhile, so nothing was sent.');
    await s.tx`update proposals set state = 'approved', outcome = 'sending', decided_in = ${decision.decidedIn ?? null} where id = ${proposalId}::uuid`;
  });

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
