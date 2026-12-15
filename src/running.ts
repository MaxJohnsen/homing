// Running a call to the person's service that they decided (spec §7, guarantee 1): a tool their
// assistant asked, which doesn't run at once, waits for them as a proposal of exactly that call.
// Running it, once or always, on the card or the page, asks the server's list fresh and runs the
// call as the person, through the same gate and bounds as an assistant's own call, only while the
// server lists the tool exactly as they were shown it. At that moment, in one transaction, their
// decision marks the proposal approved and running, and Always allow accepts the tool as Connections
// does; then the call goes, once. How it ended is recorded once, with what the server answered, for
// the assistant to read. Nothing runs twice: when Homing can't tell whether the call ran, it says so,
// and never runs it again, and a run left unrecorded is settled the same way.

import postgres from 'postgres';
import type { Broker } from './connections.ts';
import type { Tool } from './connectors.ts';
import { withPrincipal } from './db.ts';
import { withoutHidden } from './framing.ts';
import { askTool, placeById, type Asked } from './places.ts';
import { readProposal, Undecidable, type Proposal, type ProposalView, type ToolRun } from './proposals.ts';
import { accessibleSpaces } from './spaces.ts';

/** How much of what a server answered is kept for the assistant, as `read` with input shows it, and of what it said as it refused. */
const answerKept = 20_000;
const refusalKept = 2_000;
/** How long a run may stay unrecorded before Homing says it can't tell whether it ran: longer than a call takes. */
const settleAfter = '2 minutes';

/** How a run ended: ran, refused, or Homing can't tell; what came of it, in words for the person; and what the server answered. */
interface Ended {
  outcome: 'sent' | 'refused' | 'unknown';
  result: string | null;
  answer?: { text: string; length: number; failed?: boolean };
}

/** The person's own tool to run, as it stands, with the call it holds and the service it's for, or undefined. */
async function runOf(broker: Broker, person: string, proposalId: string) {
  return withPrincipal(broker.sql, { person }, async (s) => {
    const [row] = await s.tx<(Pick<Proposal, 'id' | 'agent' | 'result'> & { placeId: string; state: Proposal['state']; change: { tool?: ToolRun } })[]>`
      select id, place_id, agent, result, change,
             case when state = 'open' and expires_at <= now() then 'expired' else state end as state
      from proposals
      where id = ${proposalId}::uuid and action = 'run tool' and private_to = ${person}::uuid and space_id in (${accessibleSpaces(s)})
    `;
    const tool = row?.change.tool;
    if (!row || !tool) return undefined;
    const place = await placeById(s, row.placeId);
    return place && { ...row, tool, place };
  });
}

/** What the person is told when Homing couldn't check or record their decision now, as when the database was busy: nothing ran. */
const unanswered = (error: unknown): never => {
  if (error instanceof postgres.PostgresError) {
    console.error(error);
    throw new Undecidable('changed', 'Homing couldn’t check it just now, so nothing ran. Try again in a moment.');
  }
  throw error;
};

/**
 * Runs the call a proposal holds, as the person, from its card or its page, once (spec §7). It
 * must still wait, and be what they were shown. Homing asks the server's list fresh and, only while
 * the tool is listed exactly as it was, records their decision, with Always allow accepting the tool
 * as Connections would, then calls it, and records how it ended. A tool the server changed or no
 * longer lists runs nothing, and its proposal stays, saying so, to be declined. 'not a run' for any
 * other proposal.
 */
export async function approveRun(
  broker: Broker,
  person: string,
  proposalId: string,
  decision: { shown?: string; always?: boolean; decidedIn?: string },
): Promise<ProposalView | undefined | 'not a run'> {
  const found = await runOf(broker, person, proposalId);
  if (!found) return 'not a run';
  const { tool: held, place } = found;
  const service = place.name ?? place.address;
  if (found.state === 'expired') throw new Undecidable('expired', 'This expired, so nothing ran.');
  if (found.state === 'withdrawn') throw new Undecidable('decided', 'It was withdrawn, so nothing ran.');
  if (found.state !== 'open') throw new Undecidable('decided', 'This was already decided.');
  if (found.result) throw new Undecidable('changed', found.result);
  if (decision.shown !== held.fingerprint) throw new Undecidable('changed', 'This changed after you opened it. Check it again before running it.');
  if (place.removed) throw new Undecidable('changed', `${service} isn’t connected there any more, so nothing ran.`);

  // The decision is made as the server lists the tool now, in the same session as the call, and only for the tool as it was shown.
  let decided = false;
  let refusal: unknown;
  const runs = async (tool: Tool) => {
    if (tool.fingerprint !== held.fingerprint) return false;
    try {
      await withPrincipal(broker.sql, { person, direct: true }, async (s) => {
        const [row] = await s.tx<{ state: string; result: string | null; expired: boolean }[]>`
          select state, result, expires_at <= now() as expired from proposals where id = ${proposalId}::uuid and private_to = ${person}::uuid for update
        `;
        if (!row || row.state !== 'open' || row.expired || row.result) throw new Undecidable('decided', 'This was decided or changed meanwhile, so nothing ran.');
        if (decision.always) await s.tx`select accept_tool(${place.place}::uuid, ${held.name}, ${held.fingerprint}, ${held.onlyReads ? 'reads' : 'changes'})`;
        await s.tx`update proposals set state = 'approved', outcome = 'sending', decided_in = ${decision.decidedIn ?? null} where id = ${proposalId}::uuid`;
      });
    } catch (error) {
      refusal = error;
      return false;
    }
    decided = true;
    return true;
  };
  const asked = await askTool(broker, { person }, place, held.name, held.arguments, { runs, agent: found.agent ?? undefined });
  if (refusal) unanswered(refusal);

  if (!decided) {
    if ('problem' in asked && (asked.problem === 'changed' || asked.problem === 'not listed')) {
      const why = asked.problem === 'changed'
        ? `Its server changed ${held.name} since this was shown, so Homing won’t run it.`
        : `Its server no longer lists ${held.name}, so Homing won’t run it.`;
      await withPrincipal(broker.sql, { person }, (s) => s.tx`
        update proposals set result = ${why} where id = ${proposalId}::uuid and state = 'open' and outcome is null and result is null
      `).catch(unanswered);
      throw new Undecidable('changed', why);
    }
    throw new Undecidable('changed', notRun(service, asked));
  }
  await record(broker, person, proposalId, endedOf(asked));
  return withPrincipal(broker.sql, { person }, (s) => readProposal(s, proposalId));
}

/** Why Homing didn't run it, before it asked the server anything for the call: it ran nothing, and the person can try again. */
function notRun(service: string, asked: Asked): string {
  if (!('problem' in asked)) return `${service} didn’t answer, so nothing ran. Try again in a moment.`;
  if (asked.problem === 'busy') {
    const minutes = Math.max(1, Math.ceil(asked.wait / 60_000));
    return `Homing asked your services as often as it does in an hour, so it didn’t ask ${service} now. Try again in ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}. Nothing ran.`;
  }
  if (asked.problem === 'needs attention' || asked.problem === 'withdrawn') return `Sign in to ${service} again in Connections, in Homing, first. Nothing ran.`;
  if (asked.problem === 'not set up') return `This Homing isn’t set up to reach ${service} any more, so nothing ran.`;
  return `${service} didn’t answer, so nothing ran. Try again in a moment.`;
}

/**
 * How a call that went ended: ran, with what the server answered, or said it failed, or an answer
 * too large to show; refused, with what it said, or as it asked for input Homing doesn't give; or,
 * for anything else, such as no answer in time, that Homing can't tell.
 */
function endedOf(asked: Asked): Ended {
  // What the assistant is shown, without what hides or turns text around, and how long it was.
  const kept = (text: string, most: number) => ({ text: withoutHidden(text.slice(0, most).replace(/\r\n?/g, '\n')), length: text.length });
  if ('answer' in asked) {
    if ('refused' in asked.answer) return { outcome: 'refused', result: 'its server refused that input', answer: kept(asked.answer.refused, refusalKept) };
    return { outcome: 'sent', result: asked.answer.failed ? 'its server said the call failed' : null, answer: { ...kept(asked.answer.text, answerKept), failed: asked.answer.failed } };
  }
  if (asked.problem === 'too large') return { outcome: 'sent', result: 'it answered with more than Homing reads, 1 MB, so there’s no answer to show' };
  if (asked.problem === 'input required') return { outcome: 'refused', result: 'it asked for more input, which Homing doesn’t give, so the call ended there' };
  return { outcome: 'unknown', result: null };
}

/** Records how a run ended, as Homing acts for the person, once: only while it's still running, with what the server answered. */
async function record(broker: Broker, person: string, proposalId: string, ended: Ended): Promise<void> {
  await withPrincipal(broker.sql, { person }, async (s) => {
    const [row] = await s.tx`update proposals set outcome = ${ended.outcome}, result = ${ended.result} where id = ${proposalId}::uuid and outcome = 'sending' returning id`;
    if (row && ended.answer) await s.tx`select keep_answer(${proposalId}::uuid, ${s.tx.json(ended.answer)})`;
  });
}

/**
 * Settles a run left running, such as when Homing stopped between deciding and recording, once it's
 * been so longer than a call takes: Homing can't tell whether it ran, and never runs it again.
 * Called wherever its outcome is shown: its card, its page, and `read`.
 */
export async function settleRun(broker: Broker, person: string, proposalId: string): Promise<void> {
  await withPrincipal(broker.sql, { person }, (s) => s.tx`
    update proposals set outcome = 'unknown'
    where id = ${proposalId}::uuid and private_to = ${person}::uuid and action = 'run tool' and outcome = 'sending' and outcome_at < now() - ${settleAfter}::interval
  `);
}
