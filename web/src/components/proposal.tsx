import { ShareSpaceFields, type ShareChoice } from '@/components/share-space-fields';
import { Button } from '@/components/ui/button';
import { FieldError } from '@/components/ui/field';
import { CircleCheck, CircleSlash, Clock, Send } from 'lucide-react';
import { cn } from 'cn';
import { Fragment, type ReactNode } from 'react';
import { AlreadyApplies } from '@/components/already-applies';
import { OnlyYou } from '@/components/only-you';
import { ProposedChange } from '@/components/proposed-change';
import { RuleReach } from '@/components/rule-reach';
import { parentOf, SpaceFields, type SpaceDraft } from '@/components/space-fields';
import { Avatar, dateOf, focusRing } from '@/components/screen';
import { restsOn } from '@/lib/knowledge';
import { placeOf, precedenceOf, type IncludeData, type MoveData, type MovedRule, type PlanData, type PlanStepData, type ProposalData, type PublicationData, type EmailSendData, type EventSendData, type Recipient, type RunData, type SendData, type TaskShareData } from '@/lib/proposals';

/**
 * The exact change an assistant proposed, as the decision page and the card show it: a new rule
 * with where it applies and the rules already there, a change with the rule now above its new
 * wording, or a removal with where it stops applying.
 */
export function ProposalDetails({ proposal, onlyHere, onOnlyHereChange, draft, onDraftChange, problem, disabled, idPrefix, share, onShareChange }: {
  proposal: ProposalData;
  onlyHere: boolean;
  /** Left out where the reach is as asked, such as a request on its way to the admins. */
  onOnlyHereChange?: (value: boolean) => void;
  /** A suggested space as the person is setting it. */
  draft?: SpaceDraft;
  onDraftChange?: (draft: SpaceDraft) => void;
  problem?: { field?: string; message: string };
  disabled?: boolean;
  idPrefix: string;
  /** Sharing a space from the personal tree: where it goes and what becomes of its rules, as the person is setting them. */
  share?: ShareChoice;
  onShareChange?: (choice: ShareChoice) => void;
}) {
  const { action, kind, rule, shared, personal, space } = proposal;
  if (action === 'convert') {
    if (!proposal.conversion || !share || !onShareChange) return null;
    return (
      <>
        <p className="text-base">{space} is in your personal space, so only you have it. Shared, it leaves your personal space and you can add people. Everything in it stays only yours until you share it.</p>
        <ShareSpaceFields name={space} conversion={proposal.conversion} choice={share} onChange={onShareChange} disabled={disabled} idPrefix={`${idPrefix}-share`} />
        {/* A name that's taken where it would go is said here, as the other problems are under the buttons. */}
        {problem?.field === 'name' && <FieldError>{problem.message}</FieldError>}
      </>
    );
  }
  if (action === 'plan') return proposal.plan ? <PlanDetails proposal={proposal} plan={proposal.plan} idPrefix={idPrefix} /> : null;
  if (action === 'send') return proposal.send ? (proposal.send.what === 'email' ? <SendDetails send={proposal.send} assistant={proposal.assistant} /> : <EventSendDetails send={proposal.send} assistant={proposal.assistant} />) : null;
  if (action === 'run') return proposal.run ? <RunDetails run={proposal.run} assistant={proposal.assistant} /> : null;
  if (action === 'members') return proposal.member ? <MemberChangeDetails proposal={proposal} member={proposal.member} /> : null;
  if (action === 'publish') return proposal.publication ? <PublishDetails proposal={proposal} publication={proposal.publication} /> : null;
  if (action === 'task') return proposal.task ? <TaskShareDetails place={placeOf(proposal)} task={proposal.task} /> : null;
  if (action === 'archive') return proposal.archive ? <ArchiveDetails proposal={proposal} archive={proposal.archive} /> : null;
  if (action === 'move') return proposal.move ? <MoveDetails proposal={proposal} move={proposal.move} /> : null;
  if (action === 'archive page' || action === 'reopen page') return proposal.page?.title ? <PageArchiveDetails proposal={proposal} title={proposal.page.title} shared={proposal.page.shared} /> : null;
  if (action === 'include' || action === 'exclude') return proposal.include ? <IncludeDetails proposal={proposal} include={proposal.include} /> : null;
  if (action === 'space') {
    if (!draft || !onDraftChange || !proposal.suggestion) return null;
    // Who has the shared space it would go in, from Homing, since the card can't ask for it.
    const parent = parentOf(draft, proposal.suggestion.places);
    const audience = parent?.people !== undefined ? { people: parent.people, above: parent.above ?? false } : undefined;
    return <SpaceFields draft={draft} onChange={onDraftChange} places={proposal.suggestion.places} audience={audience} problem={problem} disabled={disabled} />;
  }
  if (action === 'add') {
    return (
      <>
        <ProposedChange kind={kind} text={proposal.text!} onlyYou={!shared} />
        <RuleReach
          id={`${idPrefix}-only-here`}
          space={space}
          shared={shared}
          personal={personal}
          onlyHere={onlyHere}
          onOnlyHereChange={onOnlyHereChange}
          disabled={disabled}
        />
        <AlreadyApplies rules={proposal.alreadyApplies} precedence={precedenceOf(proposal)} />
      </>
    );
  }
  return (
    <>
      {action === 'change' ? (
        <div className="flex flex-col gap-3">
          <ProposedChange kind={kind} text={rule!.text} label="Now" settled />
          <ProposedChange kind={kind} text={proposal.text!} label="Changed to" onlyYou={!shared} />
        </div>
      ) : (
        <ProposedChange kind={kind} text={rule!.text} onlyYou={!shared} />
      )}
      <RuleReach id={`${idPrefix}-only-here`} space={space} shared={shared} personal={personal} onlyHere={proposal.onlyHere} removing={action === 'remove'} />
    </>
  );
}

/** What was decided, greyed: the new rule or wording, or the rule as it was when it went. */
export function SettledChange({ proposal }: { proposal: ProposalData }) {
  const { action, kind, state, rule, suggestion, member } = proposal;
  if (action === 'plan') {
    return proposal.plan && (
      <ol aria-label="The changes" className="flex flex-col gap-2">
        {proposal.plan.create && (
          <li><ProposedChange kind="preference" label="New space" text={proposal.plan.create.name} settled /></li>
        )}
        {proposal.plan.steps.map((step, index) => <li key={index}><SettledStep step={step} /></li>)}
      </ol>
    );
  }
  if (action === 'members') return member && <Who member={member} settled />;
  if (action === 'send') return proposal.send && (proposal.send.what === 'email' ? <EmailShown send={proposal.send} settled /> : <EventShown send={proposal.send} settled />);
  if (action === 'run') return proposal.run && <RunShown run={proposal.run} settled />;
  if (action === 'publish') return proposal.publication && <ProposedChange kind="preference" label={`On ${proposal.publication.page}`} text={proposal.publication.text} settled />;
  if (action === 'task') return proposal.task && <ProposedChange kind="preference" label="Task" text={proposal.task.title} settled />;
  if (action === 'archive' || action === 'convert') return <ProposedChange kind="preference" label="Space" text={proposal.space} settled />;
  if (action === 'move') return proposal.move && <MoveShown move={proposal.move} settled />;
  if (action === 'archive page' || action === 'reopen page') return proposal.page?.title && <ProposedChange kind="preference" label="Page" text={proposal.page.title} settled />;
  if (action === 'include' || action === 'exclude') {
    const { include } = proposal;
    const name = include?.skill?.name ?? include?.space?.name;
    return name ? <ProposedChange kind="preference" label={include?.skill ? 'Skill' : 'Rules from'} text={name} settled /> : null;
  }
  if (action === 'space') {
    return suggestion && <p className="rounded-xl bg-muted px-4 py-3 text-base text-muted-foreground">{suggestion.created?.name ?? suggestion.name}</p>;
  }
  const shown = action === 'remove' || (state === 'open' && action !== 'add') ? rule?.text : proposal.text;
  if (!shown) return null;
  return <ProposedChange kind={kind} text={shown} label={action === 'change' && state === 'approved' ? 'Changed to' : undefined} settled />;
}

/** One change of a plan once it's decided, greyed. */
function SettledStep({ step }: { step: PlanStepData }) {
  if (step.member) return <Who member={step.member} settled />;
  if (step.item) return <ProposedChange kind="preference" label={`On ${step.item.page}`} text={step.item.text} settled />;
  if (step.task) return <ProposedChange kind="preference" label="Task" text={step.task.title} settled />;
  const text = step.rule?.text ?? step.rule?.now;
  if (step.rule && text) return <ProposedChange kind={step.rule.kind} label={step.action === 'change' ? 'Changed to' : undefined} text={text} settled />;
  return null;
}

/**
 * A plan: every change it makes, in order, each shown as its own decision would show it, more
 * briefly, with what it does. Then who will see what it shares, and the rules already there when it
 * adds one. A change that can't be made now says why, under it.
 */
function PlanDetails({ proposal, plan, idPrefix }: { proposal: ProposalData; plan: PlanData; idPrefix: string }) {
  const place = plan.create ? plan.create.name : placeOf(proposal);
  const shares = plan.steps.some((step) => step.action === 'publish' || step.action === 'task');
  const rules = plan.steps.flatMap((step) => (step.action === 'add' && step.rule ? [step.rule.kind] : []));
  return (
    <>
      <ol aria-label="The changes" className="flex flex-col gap-6">
        {plan.create && (
          <li className="flex flex-col gap-2">
            <ProposedChange kind="preference" label={`New space in ${plan.create.in ?? 'a shared space'}`} text={plan.create.name} />
            <p className="text-sm text-muted-foreground">
              {plan.create.in ? `Everyone in ${plan.create.in} has it: ${people(plan.create.people)} now${plan.create.above ? ', everyone who can open the space above it' : ''}, and anyone who joins later. ${plan.create.in}’s shared rules apply in it.` : 'Everyone in the space it goes in has it.'}
            </p>
            {plan.create.problem && <FieldError>{plan.create.problem}</FieldError>}
          </li>
        )}
        {plan.steps.map((step, index) => (
          <li key={index} className="flex flex-col gap-2">
            <PlanStep step={step} place={place} sees={plan.sees} personal={proposal.personal && !plan.create} id={`${idPrefix}-change-${index}`} />
            {step.problem && <FieldError>{step.problem}</FieldError>}
          </li>
        ))}
      </ol>
      {shares && <p className="text-base">{whoWillSeeShared(place, plan.audience)}</p>}
      {rules.length > 0 && (
        <AlreadyApplies
          rules={proposal.alreadyApplies}
          precedence={rules.includes('requirement') ? 'If a new requirement disagrees with another, your assistant stops and tells you.' : 'If a new rule disagrees with a requirement, the requirement wins.'}
        />
      )}
    </>
  );
}

/** One change in a plan, as its own decision would show it, more briefly. */
function PlanStep({ step, place, sees, personal, id }: { step: PlanStepData; place: string; sees: PlanData['sees']; personal: boolean; id: string }) {
  const gone = (what: string) => <p className="rounded-xl bg-muted px-4 py-3 text-base">{what}</p>;
  if (step.action === 'publish') {
    const { publication } = step;
    if (!publication) return step.item ? <ProposedChange kind="preference" label={`Share on ${step.item.page}`} text={step.item.text} /> : gone('Something to share that you can’t see anymore.');
    const sources = sourcesOf(publication);
    const notes = [
      sources && `Everyone will see what it says and that you shared it, but not ${sources}.`,
      publication.sharesTitle && `Only you have the page “${publication.page}”, so its title is shared too.`,
    ].filter(Boolean);
    return (
      <>
        {publication.sharedText !== null && publication.sharedText !== publication.text ? (
          <div className="flex flex-col gap-3">
            <ProposedChange kind="preference" label="Everyone sees now" text={publication.sharedText} settled />
            <ProposedChange kind="preference" label={`Changed to, on ${publication.page}`} text={publication.text} />
          </div>
        ) : (
          <ProposedChange kind="preference" label={`Share on ${publication.page}`} text={publication.text} />
        )}
        {notes.length > 0 && <p className="text-sm text-muted-foreground">{notes.join(' ')}</p>}
      </>
    );
  }
  if (step.action === 'task') {
    if (!step.task) return gone('A task you can’t see anymore.');
    const due = step.task.due ? `, due ${dateOf(new Date(`${step.task.due}T12:00:00`).toISOString())}` : '';
    return <ProposedChange kind="preference" label={`Share the task${due}`} text={step.task.description ? `${step.task.title}\n\n${step.task.description}` : step.task.title} />;
  }
  if (step.member) {
    const { member } = step;
    const label = { add: `Add to ${place}`, 'make admin': `Make an admin of ${place}`, 'make member': `Make a member of ${place}, not an admin`, remove: `Remove from ${place}` }[member.change];
    return (
      <>
        <p className="text-sm text-muted-foreground">{label}</p>
        <Who member={member} />
        {member.found !== false && <p className="text-base">{memberSees(member, place, sees)}</p>}
      </>
    );
  }
  const { rule } = step;
  const text = rule?.text ?? rule?.now;
  if (!rule || !text) return gone('A rule you can’t see anymore.');
  if (step.action === 'change') {
    return (
      <div className="flex flex-col gap-3">
        {rule.now && <ProposedChange kind={rule.kind} label={`${rule.kind === 'requirement' ? 'Requirement' : 'Preference'} now`} text={rule.now} settled />}
        <ProposedChange kind={rule.kind} label="Changed to" text={text} onlyYou={!rule.shared} />
      </div>
    );
  }
  return (
    <>
      <ProposedChange kind={rule.kind} label={`${step.action === 'add' ? 'Add' : 'Remove'} a ${rule.kind}`} text={text} onlyYou={!rule.shared} />
      <RuleReach id={id} space={place} shared={rule.shared} personal={personal} onlyHere={rule.onlyHere} removing={step.action === 'remove'} />
    </>
  );
}

/**
 * What a plan's change of members means for them: what someone it adds will see there, in numbers,
 * or what they keep or lose.
 */
function memberSees(member: NonNullable<PlanStepData['member']>, place: string, sees: PlanData['sees']): string {
  const who = member.name ?? member.email ?? 'They';
  const admin = member.change === 'make admin' ? ' As an admin, they also change its shared rules and who’s in it.' : '';
  if (member.change === 'make member') return `${who} keeps access, but no longer changes its shared rules or who’s in it.`;
  if (member.change === 'remove') return member.through ? `${who} will no longer be a member of ${place}, but still has access through ${member.through}.` : `${who} loses access to ${place} and the spaces in it.`;
  if (member.inSpace) return `${who} already sees ${place}.${admin}`;
  if (member.through) return `${who} already sees ${place} through ${member.through}.${admin}`;
  const parts = sees
    ? [
        sees.pages ? `${plural(sees.pages, 'shared page')}${sees.archived ? ` (and ${sees.archived} archived)` : ''}` : '',
        sees.tasks ? plural(sees.tasks, 'shared task') : '',
        sees.rules ? plural(sees.rules, 'rule') : '',
        ...(sees.included ?? []).map((included) => `${plural(included.rules, 'rule')} included from ${included.from}`),
        sees.spaces ? `the ${sees.spaces === 1 ? 'space' : `${sees.spaces} spaces`} in it that ${sees.spaces === 1 ? 'isn’t' : 'aren’t'} closed` : '',
      ].filter(Boolean)
    : [];
  if (!sees) return `${who} will see ${place}’s shared knowledge and rules, including what was shared before they joined.${admin}`;
  const listed = parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}` : parts[0];
  // What's included from spaces you can't open reaches them only if they can open those, which you can't know.
  const elsewhere = sees.elsewhere ? ' plus rules included from other spaces, if they can open them,' : '';
  return `${who} will see ${place}’s name${listed ? `, ${listed.startsWith('the ') ? '' : 'its '}${listed},` : ''}${elsewhere} and what’s shared there later.${admin}`;
}

/** "Everyone in Kitchen will see what’s shared: only you now, Jonas Berg from when you approve, and anyone who joins later." */
function whoWillSeeShared(place: string, audience: PlanData['audience']): string {
  const now = audience.people > 1 ? `${people(audience.people)} now` : 'only you now';
  const adding = audience.adding.length ? `, ${audience.adding.length > 1 ? `${audience.adding.slice(0, -1).join(', ')} and ${audience.adding.at(-1)}` : audience.adding[0]} from when you approve` : '';
  return `Everyone in ${place} will see what’s shared: ${now}${audience.above ? ', everyone who can open the space above it' : ''}${adding}, and anyone who joins later.`;
}

/** "1 other person", "4 other people": everyone with access but you. */
function people(withYou: number): string {
  const others = withYou - 1;
  return others <= 0 ? 'only you' : others === 1 ? '1 other person' : `${others.toLocaleString('en-US')} other people`;
}

const plural = (n: number, thing: string) => `${n} ${thing}${n === 1 ? '' : 's'}`;

/**
 * A change of who is in a space: who it's about, and what it shares or stops sharing with them. For
 * an email nobody uses Homing with, it says they need an invitation first.
 */
function MemberChangeDetails({ proposal, member }: { proposal: ProposalData; member: NonNullable<ProposalData['member']> }) {
  const place = placeOf(proposal);
  const who = member.name ?? member.email ?? 'They';
  const sees = `${who} will see ${place}’s shared knowledge and rules, including what was shared before they joined, and the spaces in it that aren’t closed.`;
  return (
    <>
      <Who member={member} />
      {member.found === false ? (
        <p className="rounded-xl bg-muted px-4 py-3 text-base">
          {member.email
            ? `No one uses Homing with ${member.email} yet. Once they’re invited to Homing, they can be added.`
            : `You no longer share a space with ${who}, so they can’t be added this way. Ask for their email instead.`}
        </p>
      ) : (
        <p className="text-base">
          {member.change === 'add'
            ? sees
            : member.change === 'make admin'
              ? member.inSpace
                ? `${who} already sees ${place}. As an admin, they also change its shared rules and who’s in it.`
                : `${sees} As an admin, they also change its shared rules and who’s in it.`
              : member.change === 'make member'
                ? `${who} keeps access, but no longer changes its shared rules or who’s in it.`
                : member.through
                  ? `${who} will no longer be a member of ${place}, but still has access through ${member.through}.`
                  : `${who} loses access to ${place} and the spaces in it at once.`}
        </p>
      )}
    </>
  );
}

/**
 * Sharing one of your private items: exactly what everyone in the space would see, on which page,
 * how many people that is, and what it rests on that they can't see, which stays yours.
 */
function PublishDetails({ proposal, publication }: { proposal: ProposalData; publication: NonNullable<ProposalData['publication']> }) {
  return <SharingDetails place={placeOf(proposal)} publication={publication} />;
}

/**
 * What sharing an item with a space does, wherever it's decided: exactly what everyone there would
 * see, how many people that is, whether it rests on what Homing read, and what it rests on that they won't see.
 */
export function SharingDetails({ place, publication }: { place: string; publication: PublicationData }) {
  const who = whoWillSee(place, publication.audience);
  const sources = sourceList(publication);
  const listed = sourcesOf(publication);
  const read = restsOn(publication.readFrom);
  return (
    <>
      {publication.sharedText !== null && publication.sharedText !== publication.text ? (
        <div className="flex flex-col gap-3">
          <ProposedChange kind="preference" label="Everyone sees now" text={publication.sharedText} settled />
          <ProposedChange kind="preference" label={`Changed to, on ${publication.page}`} text={publication.text} />
        </div>
      ) : (
        <ProposedChange kind="preference" label={`On ${publication.page}`} text={publication.text} />
      )}
      <p className="text-base">{who}{read && ` They’ll see that it ${read[0].toLowerCase()}${read.slice(1)}`}</p>
      {sources.length > 0 && (
        <p className="rounded-xl bg-muted px-4 py-3 text-base">
          It’s based on {listed}. Everyone in {place} will see what it says and that you shared it, but not {sources.length === 1 ? 'that source' : 'those sources'}.
        </p>
      )}
      {publication.sharesTitle && (
        <p className="text-base">Only you have the page “{publication.page}”, so its title is shared too. The rest of it stays yours.</p>
      )}
    </>
  );
}

/** What sharing an item rests on that its space can't see: your own sources, or another space's. */
function sourceList(publication: PublicationData): string[] {
  return [
    ...publication.hidden.map((source) => (source.space ? `information from ${source.space}` : `your source “${source.reference}”`)),
    ...(publication.hiddenUnseen > 0 ? [publication.hiddenUnseen === 1 ? 'a source you can no longer open' : `${publication.hiddenUnseen} sources you can no longer open`] : []),
    ...(publication.hiddenElsewhere ? [publication.hiddenElsewhere === 1 ? 'a source that didn’t come with the import' : `${publication.hiddenElsewhere} sources that didn’t come with the import`] : []),
  ];
}

/** "your source “Email from Gunnar” and information from Beta", or undefined when it rests on nothing hidden. */
function sourcesOf(publication: PublicationData): string | undefined {
  const sources = sourceList(publication);
  return sources.length > 1 ? `${sources.slice(0, -1).join(', ')} and ${sources.at(-1)}` : sources[0];
}

/** "Everyone in Acme will see it: 25 other people now, and anyone who joins later." */
function whoWillSee(place: string, audience: { people: number; above: boolean } | null): string {
  const others = audience ? audience.people - 1 : 0;
  const count = (n: number) => (n === 1 ? '1 other person' : `${n.toLocaleString('en-US')} other people`);
  return audience?.above
    ? `Everyone in ${place} will see it: ${others > 0 ? `${count(others)} now, ` : ''}everyone who can open the space above it, and anyone who joins later.`
    : `Everyone in ${place} will see it: ${others > 0 ? count(others) : 'only you'} now, and anyone who joins later.`;
}

/** Archiving a space: which, what goes with it, and what archiving does and doesn't do. */
function ArchiveDetails({ proposal, archive }: { proposal: ProposalData; archive: NonNullable<ProposalData['archive']> }) {
  const who = archive.private ? '' : ' for everyone there';
  const what =
    archive.spaces === 0
      ? `It leaves everyday context${who}, and stays searchable.`
      : `It and the ${archive.spaces === 1 ? 'space' : `${archive.spaces} spaces`} in it leave everyday context${who}, and stay searchable.`;
  return (
    <>
      <ProposedChange kind="preference" label="Space" text={proposal.space} />
      <p className="text-base">{what} Nothing is deleted, and you can reopen it in its Settings.</p>
    </>
  );
}

/**
 * Moving a space: from where to where, set apart, then what it changes, each said once: who gains
 * or loses it, by name and counted past a few, who becomes or stops being an admin of it through
 * where it goes, the rules and skills that start or stop applying there, by where they're set, and
 * whether it's archived or kept from Homing's model. One that changed since it was proposed says
 * what changed, and can only be kept where it is.
 */
function MoveDetails({ proposal, move }: { proposal: ProposalData; move: MoveData }) {
  const { effects } = move;
  const into = move.into.name;
  const reach = effects.inside ? ` and ${effects.inside === 1 ? 'a space' : `${effects.inside} spaces`} in it` : '';
  const above = (where: string) => `people in a space above ${where} that you can’t open`;
  const people = [
    (effects.gain.length > 0 || effects.gainAbove) && `${named(effects.gain, effects.gainAbove && above(into))} ${several(effects.gain, effects.gainAbove) ? 'gain' : 'gains'} access to it${reach}.`,
    (effects.lose.length > 0 || effects.loseAbove) && `${named(effects.lose, effects.loseAbove && above(move.from?.name ?? 'it'))} ${several(effects.lose, effects.loseAbove) ? 'lose' : 'loses'} access to it${reach}.`,
    effects.admins.length > 0 && `${named(effects.admins)} ${effects.admins.length > 1 ? 'become admins' : 'becomes an admin'} of it, through ${into}.`,
    effects.notAdmins.length > 0 && `${named(effects.notAdmins)} ${effects.notAdmins.length > 1 ? 'keep' : 'keeps'} access, but no longer as an admin.`,
  ].filter((line): line is string => Boolean(line));
  return (
    <>
      <p className="text-base">{proposal.assistant} proposed moving it, with everything in it.</p>
      <MoveShown move={move} />
      <ul className="flex flex-col gap-2 text-base">
        {people.length ? people.map((line) => <li key={line}>{line}</li>) : <li>Everyone who has it now keeps it, and nobody else gets it.</li>}
      </ul>
      <MovedRules title="These rules start applying in it and the spaces in it:" rules={effects.rulesStart} />
      <MovedRules title="These rules stop applying there:" rules={effects.rulesStop} />
      {effects.skillsStart.length > 0 && <p className="text-base">{skillsSaid(effects.skillsStart, 'start')}</p>}
      {effects.skillsStop.length > 0 && <p className="text-base">{skillsSaid(effects.skillsStop, 'stop')}</p>}
      {effects.archived.now && !effects.archived.after && (
        <p className="text-base">It’s archived with {effects.archived.with ?? 'the space above it'} now. In {into} it isn’t, so it comes back into everyday context.</p>
      )}
      {effects.modelOff.now ? (
        <p className="text-base">Model processing stays off in it.</p>
      ) : (
        effects.modelOff.after && <p className="text-base">Model processing is off in {into}, so it’s off in it too.</p>
      )}
      {move.problem && <p className="rounded-xl bg-muted px-4 py-3 text-base">{move.problem} It can only stay where it is now: ask {proposal.assistant} to propose it again if you still want it moved.</p>}
    </>
  );
}

/** Where a space moves from and to, each where it sits from the top, set apart as the change being decided, greyed once it's decided. */
function MoveShown({ move, settled = false }: { move: MoveData; settled?: boolean }) {
  const row = (label: string, value: string) => (
    <div className="flex gap-3">
      <dt className="w-10 shrink-0 pt-0.5 text-sm text-muted-foreground">{label}</dt>
      <dd className="min-w-0 text-lg leading-snug break-words">{value}</dd>
    </div>
  );
  return (
    <dl className={cn('flex flex-col gap-2 rounded-lg px-4 py-3.5', settled ? 'bg-muted text-muted-foreground' : 'bg-change')}>
      {row('From', move.from?.path ?? 'A space of its own')}
      {row('To', move.into.path)}
    </dl>
  );
}

/** Rules that start or stop applying where a space moves, each as written, with its kind and where it's set. */
function MovedRules({ title, rules }: { title: string; rules: MovedRule[] }) {
  if (!rules.length) return null;
  return (
    <div className="flex flex-col gap-3 rounded-xl bg-muted px-4 py-3">
      <p className="text-base">{title}</p>
      <ul className="flex flex-col gap-3">
        {rules.map((rule, index) => (
          <li key={index} className="flex flex-col gap-0.5">
            <span className="text-base whitespace-pre-line">{rule.text}</span>
            <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted-foreground">
              {rule.kind === 'requirement' ? 'Requirement' : 'Preference'}, from {rule.personal ? 'your personal space' : (rule.from ?? 'a space above')}
              {rule.included && `, included in ${rule.included}`}
              {!rule.shared && <OnlyYou />}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** "The skill invoice, from Standards, starts applying there." */
function skillsSaid(skills: MoveData['effects']['skillsStart'], change: 'start' | 'stop'): string {
  const each = skills.map((skill) => `${skill.name}, from ${skill.from ?? 'a space above'}${skill.included ? `, included in ${skill.included}` : ''}`);
  return skills.length === 1
    ? `The skill ${each[0]}, ${change}s applying there.`
    : `The skills ${each.slice(0, -1).join('; ')} and ${each.at(-1)} ${change} applying there.`;
}

/** "Cara Lund", "Cara Lund and Jonas Berg", or past a few, "Cara Lund, Jonas Berg, Tore Vik and 4 others", with someone unnamed last. */
function named(people: { name: string }[], unnamed: string | false = false): string {
  const names = people.map((one) => one.name);
  const parts = [...(names.length > 4 ? [...names.slice(0, 3), `${names.length - 3} others`] : names), ...(unnamed ? [unnamed] : [])];
  return parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}` : parts[0];
}

/** Whether a list of people, and those unnamed above, is more than one. */
const several = (people: unknown[], unnamed: boolean) => people.length + (unnamed ? 1 : 0) > 1;

/**
 * Archiving or reopening a page in a space others can open: which, and what it does. A page with
 * shared knowledge is seen by everyone in the space; otherwise it says only what's true for anyone,
 * and nothing about who else has something on it.
 */
function PageArchiveDetails({ proposal, title, shared }: { proposal: ProposalData; title: string; shared: boolean }) {
  const where = placeOf(proposal);
  const [who, list] = shared ? [`everyone in ${where}`, 'the list of pages'] : ['everyone who sees it', `the list of pages in ${where}`];
  return (
    <>
      <ProposedChange kind="preference" label="Page" text={title} />
      <p className="text-base">
        {proposal.action === 'archive page'
          ? `For ${who}, it leaves everyday context and ${list}, and stays searchable. Nothing is deleted, and it can be reopened on the page.`
          : `For ${who}, it comes back into everyday context and ${list}.`}
      </p>
    </>
  );
}

/**
 * Including another space's rules or a skill, or no longer: what it points to, set apart, where it
 * applies and who gets it, and what it brings in now. Someone who can't open what it points to
 * learns nothing of it, and can only decline.
 */
function IncludeDetails({ proposal, include }: { proposal: ProposalData; include: IncludeData }) {
  const place = placeOf(proposal);
  const removing = proposal.action === 'exclude';
  if (!include.open) {
    // An admin can stop including what they can't open, knowing only that it's there.
    if (removing && include.current) {
      return (
        <>
          <ProposedChange kind="preference" label="Stop including" text={proposal.included === 'skill' ? 'A skill from a space you can’t open' : 'Rules from a space you can’t open'} />
          <p className="text-sm text-muted-foreground">{proposal.included === 'skill' ? 'It stops' : 'They stop'} applying in {place} and the spaces under it, for everyone who doesn’t include {proposal.included === 'skill' ? 'it' : 'them'} for themselves.</p>
        </>
      );
    }
    return <p className="rounded-xl bg-muted px-4 py-3 text-base">It’s about guidance from a space you can’t open, so you can only decline it.</p>;
  }
  const from = include.space?.name ?? include.skill?.from ?? 'another space';
  const who = proposal.shared ? `everyone in ${place} who can open ${from}` : 'you';
  if (include.skill) {
    return (
      <>
        <ProposedChange kind="preference" label={removing ? 'Stop including the skill' : 'Include the skill'} text={include.skill.name} onlyYou={!proposal.shared} />
        {include.skill.description && <p className="text-base">{include.skill.description}</p>}
        <p className="text-sm text-muted-foreground">
          {removing
            ? `It stops applying in ${place} and the spaces under it, for ${proposal.shared ? 'everyone who doesn’t include it for themselves' : 'you'}.`
            : `It’s set in ${from}, and stays as it’s set there. It applies in ${place} and the spaces under it, for ${who}, unless a skill with its name is set closer.`}
        </p>
      </>
    );
  }
  return (
    <>
      <ProposedChange kind="preference" label={removing ? 'Stop including the rules from' : 'Include the rules from'} text={from} onlyYou={!proposal.shared} />
      <p className="text-sm text-muted-foreground">
        {removing
          ? `They stop applying in ${place} and the spaces under it, for ${proposal.shared ? 'everyone who doesn’t include them for themselves' : 'you'}.`
          : proposal.shared
            ? `In ${place} and the spaces under it, everyone who can open ${from} gets them, before ${place}’s own rules, and nobody else learns of them. They stay as they’re set in ${from}.`
            : `In ${place} and the spaces under it, you get them before ${place}’s own rules. They stay as they’re set in ${from}.`}
      </p>
      {!removing && (
        <div className="flex flex-col gap-3 rounded-xl bg-muted px-4 py-3">
          {include.rules.length ? (
            <>
              <p className="text-base">{include.rules.length === 1 ? 'The rule it brings in now:' : `The ${include.rules.length} rules it brings in now:`}</p>
              <ul className="flex flex-col gap-3">
                {include.rules.map((rule, index) => (
                  <li key={index} className="flex flex-col gap-0.5">
                    <span className="text-base whitespace-pre-line">{rule.text}</span>
                    <span className="flex items-center gap-2 text-sm text-muted-foreground">
                      {rule.kind === 'requirement' ? 'Requirement' : 'Preference'}
                      {rule.yours && <OnlyYou />}
                    </span>
                  </li>
                ))}
              </ul>
            </>
          ) : (
            <p className="text-base">{from} has no rules for other spaces yet. Any it gets later apply here too.</p>
          )}
        </div>
      )}
    </>
  );
}

/** Sharing one of your private tasks: the task as everyone in the space would see it, and who that is. */
function TaskShareDetails({ place, task }: { place: string; task: TaskShareData }) {
  const due = task.due ? `, due ${dateOf(new Date(`${task.due}T12:00:00`).toISOString())}` : '';
  return (
    <>
      <ProposedChange kind="preference" label={`Task${due}`} text={task.description ? `${task.title}\n\n${task.description}` : task.title} />
      <p className="text-base">{whoWillSee(place, task.audience)} Any of them can tick it off.</p>
    </>
  );
}

/** Who a change of members is about: their name and the email given, or just the email. */
function Who({ member, settled = false }: { member: NonNullable<ProposalData['member']>; settled?: boolean }) {
  const name = member.name ?? member.email ?? 'Someone';
  return (
    <div className={cn('flex items-center gap-3 rounded-xl px-4 py-3', settled ? 'bg-muted text-muted-foreground' : 'bg-change')}>
      {member.name && <Avatar name={member.name} className="size-10 bg-card text-sm" />}
      <div className="flex min-w-0 flex-col">
        <span className="truncate text-base font-semibold">{name}</span>
        {member.name && member.email && <span className="truncate text-sm text-muted-foreground">{member.email}</span>}
      </div>
    </div>
  );
}

/**
 * An email waiting for you to send it: who gets it, every one by their full address, since a name
 * can say anything, those outside the account's organization marked, then exactly what they'll read, and
 * that it's in your Drafts. One changed, deleted or sent in Outlook since says so, and can only be
 * declined.
 */
function SendDetails({ send, assistant }: { send: EmailSendData; assistant: string }) {
  const what = { new: 'a new email', reply: 'a reply', 'reply all': 'a reply to everyone on the email', forward: 'a forward' }[send.kind];
  return (
    <>
      <p className="text-base">{assistant} wrote it for you as {what}.</p>
      <EmailShown send={send} />
      {send.problem ? (
        <p className="rounded-xl bg-muted px-4 py-3 text-base">{send.problem}</p>
      ) : (
        <p className="text-sm text-muted-foreground">
          It’s in your Drafts too.{' '}
          {send.link && (
            <a href={send.link} target="_blank" rel="noreferrer" className={cn('rounded-sm font-semibold text-primary-ink hover:underline', focusRing)}>
              Open it in Outlook
            </a>
          )}
        </p>
      )}
    </>
  );
}

/**
 * An email as it would go, or went, greyed once it's decided: its recipients, then its subject and
 * text, set apart, with what it quotes and takes along. Every name, address, subject and file name
 * from outside is isolated, so none can turn the text around it.
 */
function EmailShown({ send, settled = false }: { send: EmailSendData; settled?: boolean }) {
  const lists = [['To', send.to], ['Cc', send.cc], ['Bcc', send.bcc]] as const;
  const label = send.personal ? 'Outside' : `Outside ${send.from.slice(send.from.lastIndexOf('@') + 1)}`;
  const { quoting } = send;
  return (
    <div className="flex flex-col gap-3">
      <dl className="flex flex-col gap-2">
        <div className="flex gap-3">
          <dt className="w-10 shrink-0 text-sm text-muted-foreground">From</dt>
          <dd className="min-w-0 text-base break-words"><bdi>{send.from}</bdi></dd>
        </div>
        {lists.filter(([, people]) => people.length > 0).map(([name, people]) => (
          <div key={name} className="flex gap-3">
            <dt className="w-10 shrink-0 text-sm text-muted-foreground">{name}</dt>
            <dd className="min-w-0">
              <ul className="flex flex-col gap-1">
                {people.map((person, index) => <RecipientLine key={index} person={person} label={label} />)}
              </ul>
            </dd>
          </div>
        ))}
      </dl>
      <figure className={cn('flex flex-col gap-1.5 rounded-lg px-4 py-3.5', settled ? 'bg-muted text-muted-foreground' : 'bg-change')}>
        <figcaption className="text-sm text-muted-foreground">Subject</figcaption>
        <p className="text-base font-semibold break-words">{send.subject ? <bdi>{send.subject}</bdi> : '(no subject)'}</p>
        {send.text && <blockquote className="mt-2 max-w-prose text-base leading-relaxed break-words whitespace-pre-line [unicode-bidi:isolate]">{send.text}</blockquote>}
        {quoting && (
          <p className="mt-2 text-sm text-muted-foreground">
            Below it, the thread it {send.kind === 'forward' ? 'forwards' : 'answers'}, starting with{' '}
            {quoting.from ? <><bdi>{quoting.from.name ?? quoting.from.address}</bdi>’s email</> : 'the email'}
            {quoting.at && ` of ${dateOf(quoting.at)}`}
            {quoting.subject && <>, “<bdi>{quoting.subject}</bdi>”</>}.
          </p>
        )}
        {send.attachments.length > 0 && (
          <p className="text-sm text-muted-foreground">
            It takes along {inList(takesAlong(send.attachments))}.
          </p>
        )}
      </figure>
    </div>
  );
}

/**
 * What an email takes along, as the card says it: each file by its name, isolated, or without one,
 * what it is, then how many images are in its text, never their names, which Outlook makes up.
 */
function takesAlong(attachments: EmailSendData['attachments']): ReactNode[] {
  const files = attachments.filter((one) => !one.inline).map((one, index) => (one.name ? <bdi key={index}>{one.name}</bdi> : 'a file without a name'));
  const images = attachments.filter((one) => one.inline).length;
  return images ? [...files, images === 1 ? 'an image in the text' : `${images} images in the text`] : files;
}

/** "a, b and c", of parts that may be elements. */
function inList(parts: ReactNode[]): ReactNode {
  return parts.map((part, index) => (
    <Fragment key={index}>
      {index === 0 ? '' : index === parts.length - 1 ? ' and ' : ', '}
      {part}
    </Fragment>
  ));
}

/**
 * The question a decision asks about what waits to be sent, every address in it isolated, and an
 * organizer by address, since a name can say anything: "Send this email from ana.berg@acme.no?",
 * "Decline this invitation from gunnar@northwind.no?"
 */
export function SendQuestion({ send }: { send: SendData }) {
  if (send.what === 'email') return <>Send this email from <bdi>{send.from}</bdi>?</>;
  if (send.what === 'invitation') return <>Send this invitation from <bdi>{send.from}</bdi>?</>;
  // A change that leaves people out reaches them too, even when nobody's invited any more.
  if (send.what === 'update') return send.removed.length ? <>Send this change to everyone it reaches?</> : <>Send this change to everyone invited?</>;
  if (send.what === 'cancellation') return <>Send this cancellation to everyone invited?</>;
  const answer = { accept: 'Accept', tentative: 'Tentatively accept', decline: 'Decline' }[send.answer ?? 'accept'];
  return send.organizer?.address ? <>{answer} this invitation from <bdi>{send.organizer.address}</bdi>?</> : <>{answer} this invitation?</>;
}

/** The question a decision asks about a call to one of your services: "Run save_issue in Acme’s Linear?" */
export function RunQuestion({ run }: { run: RunData }) {
  return <>Run {run.tool} in <bdi>{run.service}</bdi>?</>;
}

/**
 * A call to one of your services: who wants it, the arguments exactly as they'd go, set apart, the
 * start of what its server says the tool does, in its words, and what running it means. One whose
 * tool changed since, or whose service is no longer connected, says so, and can only be declined.
 */
function RunDetails({ run, assistant }: { run: RunData; assistant: string }) {
  const problem = run.removed ? `${run.service} isn’t connected there any more, so Homing can’t run it.` : run.result;
  return (
    <>
      <RunShown run={run} assistant={assistant} />
      {run.said && <p className="text-sm text-muted-foreground">In its server’s words: “<bdi>{run.said}</bdi>”</p>}
      {problem ? (
        <p className="rounded-xl bg-muted px-4 py-3 text-base">{problem}</p>
      ) : (
        <p className="text-base">
          {run.onlyReads ? 'Its server marks it as only reading, which is its word for it.' : <>It changes something in <bdi>{run.service}</bdi>, and Homing can’t undo it.</>}
        </p>
      )}
    </>
  );
}

/**
 * A call as it would run, or ran, greyed once it's decided: who wants it, then each argument on its
 * own line, by its name, a text as it is and anything else as formatted JSON, never cut, every name
 * and text isolated so none can turn the text around it.
 */
function RunShown({ run, assistant, settled = false }: { run: RunData; assistant?: string; settled?: boolean }) {
  const args = Object.entries(run.arguments);
  return (
    <div className="flex flex-col gap-3">
      <p className={cn(settled ? 'text-sm text-muted-foreground' : 'text-base')}>
        {settled ? <>{run.tool} in <bdi>{run.service}</bdi>{args.length ? ', with these arguments' : ', without arguments'}</> : `${assistant} wants to run it${args.length ? ' with these arguments.' : ', without arguments.'}`}
      </p>
      {args.length > 0 && (
        <dl aria-label="Its arguments" className={cn('flex flex-col gap-3 rounded-lg px-4 py-3.5', settled ? 'bg-muted text-muted-foreground' : 'bg-change')}>
          {args.map(([name, value]) => (
            <div key={name} className="flex min-w-0 flex-col gap-0.5">
              <dt className="text-sm text-muted-foreground [overflow-wrap:anywhere] [unicode-bidi:isolate]">{name}</dt>
              <dd className="min-w-0">
                {typeof value === 'string' && value !== '' ? (
                  <p className="max-w-prose text-base leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere] [unicode-bidi:isolate]">{value}</p>
                ) : (
                  <pre className="font-mono text-sm whitespace-pre-wrap [overflow-wrap:anywhere] [unicode-bidi:isolate]">{JSON.stringify(value, null, 2)}</pre>
                )}
              </dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  );
}

/**
 * Letting a tool that changes something run at once from now on asks first, in place, in the words
 * Connections uses for Allow, since it then runs without asking you.
 */
export function AllowFirst({ run, busy, onKeep, onAllow }: { run: RunData; busy: boolean; onKeep: () => void; onAllow: () => void }) {
  return (
    <div role="alertdialog" aria-label={`Let ${run.tool} run without asking you?`} className="flex flex-col gap-2 rounded-lg bg-muted p-3 text-sm">
      <p>
        <span className="font-semibold">Let {run.tool} run without asking you?</span>{' '}
        It changes something in <bdi>{run.service}</bdi>. Your assistant can then run it whenever it decides to, as the server lists it now, and Homing won’t ask you first or be able to undo it.
      </p>
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" size="sm" disabled={busy} autoFocus onClick={onKeep}>Keep asking</Button>
        <Button variant="destructive" size="sm" disabled={busy} onClick={onAllow}>Allow it</Button>
      </div>
    </div>
  );
}

/** What a change to a meeting changes, as the page says it. */
const changesSaid: Record<EventSendData['changes'][number], string> = { subject: 'its subject', time: 'when it is', where: 'where it is', teams: 'its Teams link', invited: 'who’s invited', text: 'its text' };

/**
 * What goes from your calendar once you send it: an invitation, a change or cancellation of a meeting
 * you organize, or your answer to an invitation. Then the event as it will be, everyone it reaches by
 * full address, those outside the account's organization marked, and the text that goes with it. One that
 * changed in Outlook since, or whose start passed, says so and can only be declined.
 */
function EventSendDetails({ send, assistant }: { send: EventSendData; assistant: string }) {
  const changes = send.changes.map((change) => changesSaid[change]);
  const what =
    send.what === 'invitation' ? 'an invitation to a new meeting'
    : send.what === 'update' ? `a change to a meeting you organize${changes.length ? `: it changes ${changes.length === 1 ? changes[0] : `${changes.slice(0, -1).join(', ')} and ${changes.at(-1)}`}` : ''}`
    : send.what === 'cancellation' ? 'cancelling a meeting you organize'
    : 'your answer to an invitation';
  return (
    <>
      <p className="text-base">{assistant} prepared it for you as {what}.</p>
      <EventShown send={send} />
      {send.problem ? (
        <p className="rounded-xl bg-muted px-4 py-3 text-base">{send.problem}</p>
      ) : (
        send.link && (
          <p className="text-sm text-muted-foreground">
            <a href={send.link} target="_blank" rel="noreferrer" className={cn('rounded-sm font-semibold text-primary-ink hover:underline', focusRing)}>
              Open it in Outlook
            </a>
          </p>
        )
      )}
    </>
  );
}

const dayAndTime = new Intl.DateTimeFormat('en-US', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const timeAndZone = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', timeZoneName: 'short' });
const wholeDay = new Intl.DateTimeFormat('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });

/**
 * When an event is, in your own time zone: "Tue, Jan 5, 10:00 AM – 11:00 AM GMT+1", or for one all day,
 * its days as its calendar has them: "Fri, Jan 8, 2027 – Sun, Jan 10, 2027".
 */
export function eventWhen(event: Pick<EventSendData, 'start' | 'end' | 'allDay' | 'days'>): string {
  if (!event.start) return 'At a time Homing couldn’t read';
  const [start, end] = [new Date(event.start), event.end ? new Date(event.end) : null];
  if (event.allDay) {
    // Its days as its own time zone has them, or without them, the nearest midnights in UTC.
    const dayLength = 24 * 60 * 60 * 1000;
    const first = event.days ? new Date(`${event.days.first}T00:00:00Z`) : new Date(Math.round(start.getTime() / dayLength) * dayLength);
    const last = event.days ? new Date(first.getTime() + (event.days.count - 1) * dayLength) : end ? new Date(Math.round(end.getTime() / dayLength) * dayLength - dayLength) : first;
    return last > first ? `${wholeDay.format(first)} – ${wholeDay.format(last)}, all day` : `${wholeDay.format(first)}, all day`;
  }
  if (!end) return dayAndTime.format(start);
  const sameDay = start.toDateString() === end.toDateString();
  return sameDay ? `${dayAndTime.format(start)} – ${timeAndZone.format(end)}` : `${dayAndTime.format(start)} – ${dayAndTime.format(end)} ${timeAndZone.formatToParts(end).find((part) => part.type === 'timeZoneName')?.value ?? ''}`.trim();
}

/**
 * An event as it would go, or went, greyed once it's decided: when, where, its rooms, its Teams link
 * and who it reaches, those a change no longer invites among them, then its subject and the text that
 * goes with it, set apart. Every name, address, subject and place from outside is isolated, so none
 * can turn the text around it.
 */
function EventShown({ send, settled = false }: { send: EventSendData; settled?: boolean }) {
  const label = send.personal ? 'Outside' : `Outside ${send.from.slice(send.from.lastIndexOf('@') + 1)}`;
  const row = (label: string, value: ReactNode) => (
    <div key={label} className="flex gap-3">
      <dt className="w-16 shrink-0 text-sm text-muted-foreground">{label}</dt>
      <dd className="min-w-0 text-base break-words">{value}</dd>
    </div>
  );
  const people = (list: Recipient[]) => (
    <ul className="flex flex-col gap-1">
      {list.map((person, index) => <RecipientLine key={index} person={person} label={label} />)}
    </ul>
  );
  return (
    <div className="flex flex-col gap-3">
      <dl className="flex flex-col gap-2">
        {row('From', <bdi>{send.from}</bdi>)}
        {send.what === 'answer' && send.organizer && row('To', people([send.organizer]))}
        {row('When', eventWhen(send))}
        {send.where && row('Where', <bdi>{send.where}</bdi>)}
        {send.rooms.length > 0 && row(send.rooms.length === 1 ? 'Room' : 'Rooms', people(send.rooms))}
        {row('Teams', send.teams ? 'With a Teams link' : 'No Teams link')}
        {send.attendees.length > 0 && row(send.what === 'invitation' ? 'To' : 'Invited', people(send.attendees))}
        {send.optional.length > 0 && row('Optional', people(send.optional))}
        {send.removed.length > 0 &&
          row(
            'No longer invited',
            <div className="flex flex-col gap-1">
              {people(send.removed)}
              <p className="text-sm text-muted-foreground">They’re told it’s cancelled for them.</p>
            </div>,
          )}
      </dl>
      <figure className={cn('flex flex-col gap-1.5 rounded-lg px-4 py-3.5', settled ? 'bg-muted text-muted-foreground' : 'bg-change')}>
        <figcaption className="text-sm text-muted-foreground">Subject</figcaption>
        <p className="text-base font-semibold break-words">{send.subject ? <bdi>{send.subject}</bdi> : '(no subject)'}</p>
        {send.text && <p className="mt-2 text-sm text-muted-foreground">{send.what === 'answer' ? 'Your message to its organizer' : send.what === 'cancellation' ? 'Your message to everyone invited' : 'Its text'}</p>}
        {send.text && <blockquote className="mt-2 max-w-prose text-base leading-relaxed break-words whitespace-pre-line [unicode-bidi:isolate]">{send.text}</blockquote>}
      </figure>
    </div>
  );
}

/** Someone an email goes to: their full address, with their name when it says more, each isolated, and a label when they're outside. */
function RecipientLine({ person, label }: { person: Recipient; label: string }) {
  const named = person.name && person.name !== person.address;
  return (
    <li className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-base break-words">
      {named && <bdi>{person.name}</bdi>}
      <span className={cn(named && 'text-muted-foreground')}>{named ? <>&lt;<bdi>{person.address}</bdi>&gt;</> : <bdi>{person.address}</bdi>}</span>
      {person.outside && <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-semibold whitespace-nowrap">{label}</span>}
    </li>
  );
}

/** The mark beside an outcome. */
export function OutcomeIcon({ kind, className }: { kind: 'approved' | 'rejected' | 'expired' | 'gone' | 'sent'; className?: string }) {
  const Icon = kind === 'approved' ? CircleCheck : kind === 'expired' ? Clock : kind === 'sent' ? Send : CircleSlash;
  return <Icon aria-hidden="true" className={cn('shrink-0', kind === 'approved' || kind === 'sent' ? 'text-primary' : 'text-muted-foreground', className)} />;
}
