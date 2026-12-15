import { firstChoice, shareButton, shareOf, type ShareChoice } from '@/components/share-space-fields';
import { useState } from 'react';
import { cn } from 'cn';
import { AllowFirst, OutcomeIcon, ProposalDetails, RunQuestion, SendQuestion, SettledChange } from '@/components/proposal';
import { wrapsLabel } from '@/components/screen';
import { Button } from '@/components/ui/button';
import { FieldError } from '@/components/ui/field';
import { Wordmark } from '@/components/wordmark';
import { draftOf, spaceOf } from '@/components/space-fields';
import { alwaysButton, buttonsOf, changesIn, declineOnly, isSending, outcomeOf, placeOf, planBlocked, sendWordsOf, type ProposalData } from '@/lib/proposals';
import type { Decide } from '@/screens/confirm';

const status = { approved: 'Approved', rejected: 'Rejected', expired: 'Expired', gone: 'Nothing to decide', sent: 'Sent' };
const spaceStatus = { ...status, approved: 'Created', rejected: 'Not created' };
const shareStatus = { ...status, approved: 'Shared', rejected: 'Not shared' };
const archiveStatus = { ...status, approved: 'Archived', rejected: 'Kept open' };
const reopenStatus = { ...status, approved: 'Reopened', rejected: 'Kept archived' };
const moveStatus = { ...status, approved: 'Moved', rejected: 'Kept where it is' };
const planStatus = { ...status, rejected: 'Declined' };

/** Where sending what waits stands, in a word or two, one taken over as its kind says it. */
function sendStatus(proposal: ProposalData): string {
  if (proposal.state === 'expired') return 'Expired';
  if (proposal.state === 'withdrawn') return proposal.send?.replaced ? 'Replaced' : 'Withdrawn';
  if (proposal.state === 'taken over') return (proposal.send && sendWordsOf(proposal.send).takenOver?.(proposal.send).status) ?? 'Taken over';
  if (proposal.state === 'rejected' || proposal.send?.outcome === 'refused') return 'Not sent';
  if (!proposal.send) return 'Unclear';
  return proposal.send?.outcome === 'sending' ? 'Sending' : proposal.send?.outcome === 'unknown' ? 'Unclear' : 'Sent';
}

/** Where running a tool stands, in a word or two. */
function runStatus(proposal: ProposalData): string {
  if (proposal.state === 'expired') return 'Expired';
  if (proposal.state === 'withdrawn') return 'Withdrawn';
  if (proposal.state === 'rejected' || proposal.run?.outcome === 'refused') return 'Not run';
  return proposal.run?.outcome === 'sending' ? 'Running' : proposal.run?.outcome === 'unknown' ? 'Unclear' : 'Ran';
}

/** "Add Cara Lund to Acme?": a change of members as the card asks it. */
function memberQuestion(proposal: ProposalData, member: NonNullable<ProposalData['member']>): string {
  const who = member.name ?? member.email ?? 'them';
  const place = placeOf(proposal);
  return member.change === 'remove'
    ? `Remove ${who} from ${place}?`
    : member.change === 'make admin'
      ? `Make ${who} an admin of ${place}?`
      : member.change === 'make member'
        ? `Make ${who} a member of ${place}, not an admin?`
        : `Add ${who} to ${place}?`;
}

/** A change made without a decision, such as a new space: what was done, and where. */
export interface Done {
  heading: string;
  /** The space's name, which the assistant chose, so it's set apart from what Homing says. */
  name?: string;
  detail?: string;
  /** Where it opens in Homing. */
  link?: string;
}

/**
 * The approval shown inside the conversation. Same parts as the page, sized for a chat. A change
 * that needed no approval shows what was done instead.
 */
export function ApprovalCard({ proposal, done, newer, decide, onOpen, message: initialMessage }: {
  proposal?: ProposalData;
  done?: Done;
  /** For one a newer one for the same place replaced, where that one opens in Homing. */
  newer?: string;
  decide?: Decide;
  /** Opens a page of Homing's, outside the conversation. */
  onOpen?: (link: string) => void;
  message?: string;
}) {
  const [allowing, setAllowing] = useState(false);
  const [onlyHere, setOnlyHere] = useState(proposal?.onlyHere ?? false);
  const [draft, setDraft] = useState(() => (proposal?.suggestion ? draftOf(proposal.suggestion.places, proposal.suggestion) : undefined));
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<{ field?: string; message: string }>();
  const space = draft && proposal?.suggestion ? spaceOf(draft, proposal.suggestion.places) : undefined;
  const [choice, setChoice] = useState<ShareChoice>(firstChoice);
  // A message's text as you change it, once you chose Change.
  const [text, setText] = useState<string>();
  const outcome = proposal && outcomeOf(proposal);
  const sending = proposal ? isSending(proposal) : false;
  const buttons = proposal?.conversion
    ? { approve: shareButton(proposal.space, choice, proposal.conversion), reject: 'Keep it only mine' }
    : proposal && buttonsOf(proposal.action, sending, proposal.member?.change, placeOf(proposal), proposal.plan ? changesIn(proposal.plan) : 0);

  const choose = async (approve: boolean, always = false) => {
    if (!decide) return;
    setBusy(true);
    const answer = await decide(approve, onlyHere, approve ? space : undefined, approve && proposal?.conversion ? shareOf(choice, proposal.conversion) : undefined, always, approve ? text : undefined);
    setProblem(typeof answer === 'string' ? { message: answer } : answer);
    setAllowing(false);
    setBusy(false);
  };
  // Always allow runs one its server marks as only reading at once; for one that changes something it asks first.
  const always = () => (proposal?.run?.onlyReads ? choose(true, true) : setAllowing(true));

  if (done && !proposal) {
    return (
      <section aria-label="Done in Homing" className="flex flex-col gap-4 rounded-xl border bg-card p-4 text-card-foreground sm:p-5">
        <Wordmark className="text-sm text-foreground" />
        <div className="flex flex-col gap-3" role="status">
          <div className="flex items-start gap-2">
            <OutcomeIcon kind="approved" className="mt-0.5 size-5" />
            <div className="flex flex-col gap-0.5">
              <p className="text-base font-semibold">{done.heading}</p>
              {done.detail && <p className="text-sm text-muted-foreground">{done.detail}</p>}
            </div>
          </div>
          {done.name && <p className="rounded-xl bg-muted px-4 py-3 text-base break-words">{done.name}</p>}
        </div>
        {done.link && onOpen && (
          <div>
            <Button variant="outline" className="h-10 px-4" onClick={() => onOpen(done.link!)}>Open in Homing</Button>
          </div>
        )}
      </section>
    );
  }

  return (
    <section aria-label={proposal || !initialMessage ? 'Approve a change' : 'Homing'} className="flex flex-col gap-4 rounded-xl border bg-card p-4 text-card-foreground sm:p-5">
      <div className="flex items-center justify-between gap-3 text-sm text-muted-foreground">
        <Wordmark className="text-sm text-foreground" />
        {proposal && <span>{outcome ? (proposal.action === 'send' ? sendStatus(proposal) : proposal.action === 'run' ? runStatus(proposal) : proposal.action === 'space' ? spaceStatus[outcome.kind] : proposal.action === 'publish' || proposal.action === 'task' || proposal.action === 'convert' ? shareStatus[outcome.kind] : proposal.action === 'archive' || proposal.action === 'archive page' ? archiveStatus[outcome.kind] : proposal.action === 'reopen page' ? reopenStatus[outcome.kind] : proposal.action === 'move' ? moveStatus[outcome.kind] : proposal.action === 'plan' ? planStatus[outcome.kind] : status[outcome.kind]) : 'Waiting for you'}</span>}
      </div>

      {!proposal ? (
        // Before there's a proposal, the message comes from the card as it hears back from Homing.
        initialMessage ? <FieldError>{initialMessage}</FieldError> : <p className="text-sm text-muted-foreground">Getting the change from Homing…</p>
      ) : !outcome ? (
        <>
          <p className="text-base font-semibold">
            {proposal.action === 'send' && proposal.send
              ? <SendQuestion send={proposal.send} />
              : proposal.action === 'run' && proposal.run
              ? <RunQuestion run={proposal.run} />
              : proposal.action === 'plan' && proposal.plan
              ? proposal.plan.create
                ? `Create ${proposal.plan.create.name} in ${placeOf(proposal)} and make ${proposal.plan.steps.length === 1 ? 'this change' : `these ${proposal.plan.steps.length} changes`} in it?`
                : `Make these ${proposal.plan.steps.length} changes in ${placeOf(proposal)}?`
              : proposal.action === 'space'
              ? proposal.suggestion?.asked
                ? `Create this space in ${placeOf(proposal)}?`
                : `Create the space ${proposal.assistant} suggests?`
              : proposal.action === 'members' && proposal.member
              ? memberQuestion(proposal, proposal.member)
              : proposal.action === 'publish'
              ? `Share this with ${placeOf(proposal)}?`
              : proposal.action === 'task'
              ? `Share this task with ${placeOf(proposal)}?`
              : proposal.action === 'archive'
              ? `Archive ${placeOf(proposal)}?`
              : proposal.action === 'archive page'
              ? `Archive this page in ${placeOf(proposal)}?`
              : proposal.action === 'reopen page'
              ? `Reopen this page in ${placeOf(proposal)}?`
              : proposal.action === 'convert'
              ? `Share ${proposal.space} with others?`
              : proposal.action === 'move' && proposal.move
              ? `Move ${proposal.space} into ${proposal.move.into.name}?`
              : (proposal.action === 'include' || proposal.action === 'exclude') && !sending
              ? `${proposal.action === 'include' ? 'Include' : 'Stop including'} ${proposal.include?.skill ? `the skill ${proposal.include.skill.name}` : proposal.include?.space ? `the rules from ${proposal.include.space.name}` : proposal.included === 'skill' ? 'a skill' : 'rules from another space'} in ${placeOf(proposal)}?`
              : sending
              ? `Ask the admins of ${placeOf(proposal)} for this change?`
              : proposal.action === 'add'
                ? `Add this rule to ${placeOf(proposal)}?`
                : proposal.action === 'change'
                  ? `Change this ${proposal.kind} in ${placeOf(proposal)}?`
                  : `Remove this ${proposal.kind} from ${placeOf(proposal)}?`}
          </p>
          {(proposal.suggestion?.why ?? proposal.member?.why ?? proposal.publication?.why ?? proposal.task?.why ?? proposal.archive?.why ?? proposal.conversion?.why ?? proposal.page?.why ?? proposal.plan?.why ?? proposal.move?.why ?? proposal.why) && (
            <p className="text-sm text-muted-foreground">“{proposal.suggestion?.why ?? proposal.member?.why ?? proposal.publication?.why ?? proposal.task?.why ?? proposal.archive?.why ?? proposal.conversion?.why ?? proposal.page?.why ?? proposal.plan?.why ?? proposal.move?.why ?? proposal.why}”</p>
          )}
          <ProposalDetails
            proposal={proposal}
            onlyHere={onlyHere}
            onOnlyHereChange={sending ? undefined : setOnlyHere}
            draft={draft}
            onDraftChange={(next) => {
              setDraft(next);
              setProblem(undefined);
            }}
            problem={problem}
            disabled={busy}
            idPrefix="card"
            share={choice}
            onShareChange={setChoice}
            text={text}
            onTextChange={(next) => {
              setText(next);
              setProblem(undefined);
            }}
          />
          {sending && <p className="text-sm text-muted-foreground">Only its admins change its shared rules. Nothing changes until one of them approves it.</p>}
          {allowing && proposal.run ? (
            <AllowFirst run={proposal.run} busy={busy} onKeep={() => setAllowing(false)} onAllow={() => choose(true, true)} />
          ) : (
            <div className="flex flex-wrap gap-2">
              {!declineOnly(proposal) && (
                <Button className={cn(wrapsLabel, 'min-h-10 px-4')} disabled={busy || (proposal.action === 'space' && !space?.name)} onClick={() => choose(true)}>{buttons!.approve}</Button>
              )}
              {proposal.run && !declineOnly(proposal) && (
                <Button variant="outline" className={cn(wrapsLabel, 'min-h-10 px-4')} disabled={busy} onClick={always}>{alwaysButton(proposal.run)}</Button>
              )}
              <Button variant="outline" className="h-10 px-4" disabled={busy} onClick={() => choose(false)}>{buttons!.reject}</Button>
            </div>
          )}
          {/* Why a send can't go, or a tool can't run, is said once, above the buttons, where it stays. */}
          {problem && problem.field !== 'name' && problem.field !== 'text' && problem.message !== proposal.send?.problem && problem.message !== proposal.run?.result && <FieldError>{problem.message}</FieldError>}
          {proposal.plan && (
            <p className="text-sm text-muted-foreground">
              {planBlocked(proposal.plan)
                ? `A change can’t be made now, so this can’t be approved as it is. Ask ${proposal.assistant} to revise it, or decline it.`
                : `Approving makes them all at once, and none if one can’t be made then. To change something, ask ${proposal.assistant} to revise it.`}
            </p>
          )}
          {proposal.action === 'space' && !proposal.suggestion?.asked && (
            <p className="text-sm text-muted-foreground">If you don’t create it, {proposal.assistant} won’t suggest a space called {proposal.suggestion?.name} again.</p>
          )}
        </>
      ) : (
        <div className="flex flex-col gap-3" role="status">
          <div className="flex items-start gap-2">
            <OutcomeIcon kind={outcome.kind} className="mt-0.5 size-5" />
            <div className="flex flex-col gap-0.5">
              <p className="text-base font-semibold">{outcome.heading}</p>
              <p className="text-sm text-muted-foreground">{outcome.detail}</p>
            </div>
          </div>
          <SettledChange proposal={proposal} />
          {/* The new one is yours too, so it opens here. */}
          {proposal.send?.replaced && newer && onOpen && (
            <div>
              <Button variant="outline" className="h-10 px-4" onClick={() => onOpen(newer)}>Open the new one</Button>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
