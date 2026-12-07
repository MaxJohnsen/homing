// Sending an email the person approved (spec §6, guarantee 1). Their
// assistant wrote it as a draft in their own mailbox, and a send proposal
// shows it to them exactly. Approving, on the card or the page, checks the
// draft first, outside any transaction, then marks the proposal approved and
// sending, sends the draft once, outside any transaction, and records how
// that ended. Nothing is ever sent twice: when Homing can't tell whether it
// was sent, it reads the draft back once, by the id it keeps once sent, and
// a send left unsettled is settled later the same way, never by sending.

import { ConnectionUnusable, kindOf, Unanswered, type Broker } from './connections.ts';
import type { Sends } from './connectors.ts';
import { withPrincipal } from './db.ts';
import type { OutgoingMail } from './mail.ts';
import { asOwner, grants, placeById, problemOf, referenceTo, type Place } from './places.ts';
import { readProposal, Undecidable, type Proposal, type ProposalView } from './proposals.ts';
import { accessibleSpaces } from './spaces.ts';

/** How long checking a draft may take, and sending it. */
const checkTimeLimit = 15_000;
const sendTimeLimit = 30_000;
/** How long a send may stay unsettled before Homing checks how it ended, and how long a draft may stay a draft after it was approved before it counts as not sent. */
const settleAfter = 2 * 60_000;
const giveUpAfter = 60 * 60_000;

/** How a send ended: sent, with the sent email's reference, refused, with why, or unknown. */
type Ended = { outcome: 'sent'; result: string } | { outcome: 'refused'; result: string } | { outcome: 'unknown'; result: null };

/** The person's own send proposal, as it stands, with the place its draft is in, or undefined. */
async function sendOf(broker: Broker, person: string, proposalId: string) {
  return withPrincipal(broker.sql, { person }, async (s) => {
    const [row] = await s.tx<(Pick<Proposal, 'id' | 'agent' | 'outcome' | 'outcomeAt' | 'result'> & { placeId: string; state: Proposal['state']; change: { mail: OutgoingMail } })[]>`
      select id, place_id, agent, outcome, outcome_at, result, change,
             case when state = 'open' and expires_at <= now() then 'expired' else state end as state
      from proposals
      where id = ${proposalId}::uuid and action = 'send' and private_to = ${person}::uuid and space_id in (${accessibleSpaces(s)})
    `;
    if (!row) return undefined;
    const place = await placeById(s, row.placeId);
    return place && { ...row, mail: row.change.mail, place };
  });
}

/** Sending from a place, as its connector does it, or why Homing can't now, in words for the person. */
function sendingFrom(broker: Broker, place: Place & { removed: boolean }): { sends: Sends } | { problem: string } {
  const connector = broker.connectors.get(place.connector);
  const sends = kindOf(connector, place.kind)?.sends;
  const vendor = connector?.vendor ?? place.connector;
  if (place.removed) return { problem: `Your ${place.address} isn’t connected there any more, so nothing was sent. Connect it again, or send the draft yourself.` };
  if (!connector?.ready || !sends) return { problem: `This Homing isn’t set up to reach ${connector?.name ?? place.connector} any more, so nothing was sent.` };
  if (place.status === 'needs attention') return { problem: `Sign in to ${vendor} again in the space’s Connections first. Nothing was sent.` };
  if (!grants(place, sends.needs)) return { problem: `${vendor} hasn’t allowed Homing to send from ${place.address}. Let Homing act for you in the space’s Connections, then send it. Nothing was sent.` };
  return { sends };
}

/** The draft as it is now, read as the person, or why Homing can't tell. */
async function draftNow(broker: Broker, person: string, place: Place & { removed: boolean }, draft: string): Promise<Awaited<ReturnType<Sends['check']>> | { problem: string }> {
  const from = sendingFrom(broker, place);
  if ('problem' in from) return from;
  const connector = broker.connectors.get(place.connector)!;
  try {
    return await asOwner(broker, connector, { person }, place, 'read', AbortSignal.timeout(checkTimeLimit), (access) => from.sends.check(access, draft));
  } catch (error) {
    const problem = problemOf(connector, place, error);
    if (problem === 'withdrawn') return { problem: `${connector.vendor} no longer lets Homing send from ${place.address}. Let Homing act for you again in the space’s Connections. Nothing was sent.` };
    if (problem === 'needs attention') return { problem: `Sign in to ${connector.vendor} again in the space’s Connections first. Nothing was sent.` };
    return { problem: `${connector.vendor} didn’t answer, so nothing was sent. Try again in a moment.` };
  }
}

/**
 * Approves sending an email, as the person, from its card or its page, and sends it (spec §6). First,
 * outside any transaction, Homing checks it can send from the place and reads the draft back: one
 * changed, deleted or sent in Outlook since it was shown is never sent, and the proposal stays open,
 * saying why, to be declined. Then, in one transaction, the person's decision, exactly as shown,
 * marks it approved and sending. Then Homing sends the draft once, outside any transaction, and
 * records how it ended. 'not a send' for any other proposal, and undefined for none of theirs.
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
  if (found.result) throw new Undecidable('changed', found.result);
  if (decision.shown !== found.mail.changeKey) throw new Undecidable('changed', 'This changed after you opened it. Check it again before sending it.');

  const now = await draftNow(broker, person, found.place, found.mail.draft);
  if (now && 'problem' in now) throw new Undecidable('changed', now.problem);
  const assistant = found.agent ?? 'your assistant';
  const why = !now
    ? 'It was deleted in Outlook, so there’s nothing to send.'
    : !now.draft
      ? 'It was sent from Outlook already, so Homing won’t send it again.'
      : now.changeKey !== found.mail.changeKey
        ? `It was changed in Outlook after ${assistant} wrote it, so Homing won’t send it. Send it from Outlook if you want it to go as it is now.`
        : undefined;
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
 * Sends the draft once, as the person, recorded as a use of its place for the assistant that wrote
 * it. When the system refused, it wasn't sent, and why is said in plain words. When it didn't
 * answer, Homing reads the draft back once: no longer a draft means it went, and otherwise it can't
 * tell, which it says. Never sent again either way.
 */
async function send(broker: Broker, person: string, found: NonNullable<Awaited<ReturnType<typeof sendOf>>>): Promise<Ended> {
  const { place, mail } = found;
  const from = sendingFrom(broker, place);
  if ('problem' in from) return { outcome: 'refused', result: 'Homing couldn’t send from the account any more' };
  const connector = broker.connectors.get(place.connector)!;
  try {
    await asOwner(broker, connector, { person }, place, 'send', AbortSignal.timeout(sendTimeLimit), async (access) => {
      await from.sends.send(access, mail.draft);
      await access.acted(mail.draft);
    }, found.agent ?? undefined);
    return { outcome: 'sent', result: referenceTo(place, mail.draft) };
  } catch (error) {
    // Without a token, nothing was asked of the system.
    if (error instanceof ConnectionUnusable) return { outcome: 'refused', result: error.reason === 'needs attention' ? 'the account needs its owner to sign in again' : 'Homing couldn’t send from the account any more' };
    if (error instanceof Unanswered) return { outcome: 'refused', result: `${connector.vendor} didn’t answer in time` };
    const why = from.sends.refusal(error);
    if (why) return { outcome: 'refused', result: why };
    const now = await draftNow(broker, person, place, mail.draft);
    return now && !('problem' in now) && !now.draft ? { outcome: 'sent', result: referenceTo(place, mail.draft) } : { outcome: 'unknown', result: null };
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
 * been so for a while, by reading the draft back, never by sending it: no longer a draft means it
 * went, and gone means Homing can't tell. A draft still in the Drafts folder an hour after it was
 * approved wasn't sent; a draft anywhere else then, such as in the Outbox, may still go, so Homing
 * can't tell. Called wherever its outcome is shown: its card, its page, and `read`.
 */
export async function settleSend(broker: Broker, person: string, proposalId: string): Promise<void> {
  const found = await sendOf(broker, person, proposalId);
  if (!found || found.outcome !== 'sending' || !found.outcomeAt || Date.now() - found.outcomeAt.getTime() < settleAfter) return;
  const now = await draftNow(broker, person, found.place, found.mail.draft);
  if (now && 'problem' in now) return;
  const ended: Ended | undefined = !now
    ? { outcome: 'unknown', result: null }
    : !now.draft
      ? { outcome: 'sent', result: referenceTo(found.place, found.mail.draft) }
      : Date.now() - found.outcomeAt.getTime() <= giveUpAfter
        ? undefined
        : now.inDrafts
          ? { outcome: 'refused', result: 'it was still in your Drafts an hour after you approved it, so Homing didn’t send it' }
          : { outcome: 'unknown', result: null };
  if (ended) await record(broker, person, proposalId, ended);
}
