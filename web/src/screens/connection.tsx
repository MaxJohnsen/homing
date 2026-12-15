import { useRef, useState, type ReactNode } from 'react';
import { Check, ChevronDown, ChevronLeft, ChevronRight, Plus } from 'lucide-react';
import { cn } from 'cn';
import { OnlyYou } from '@/components/only-you';
import { dateOf, focusRing, wrapsLabel } from '@/components/screen';
import { ServiceMark } from '@/components/service-mark';
import { SpacePicker } from '@/components/space-picker';
import { Button } from '@/components/ui/button';
import { Field, FieldError, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { listed, markedAs, nameOf, needsSaid, spaceNamed, type ConnectionNotice, type ConnectionPageData, type PartData, type PlaceData, type ServiceSignIn } from '@/lib/connections';
import { Link } from '@/lib/router';
import type { SpaceSummary } from '@/lib/spaces';
import { AskToLearn, ChooseFrom, choosingNext, DoneLately, NeverRead, NeverReadChat, Notice, notices, serviceNotices, ServiceTools, Signature, SignInAt, type PartActions } from '@/screens/connection-parts';
import type { SignInAgain } from '@/screens/your-connections';

/** What one connection's page does. Each resolves to a message to show, or nothing when it worked. */
export interface ConnectionPageActions {
  /** What its parts do, through one of its places. */
  parts: PartActions;
  /** Listing and adding places of a kind you choose, such as repositories, for one space. */
  choosing: (space: string) => Pick<PartActions, 'toChoose' | 'choose'>;
  /** Uses it in more spaces, without signing in again. */
  use: (spaces: string[]) => Promise<string | undefined>;
  /** Stops using it in one space. It stays connected. */
  removeFrom: (space: string) => Promise<string | undefined>;
  /** Stops using one place of it, such as a repository, in its space. */
  removePlace: (place: string) => Promise<string | undefined>;
  /** Your name for a service, or why not, and about which field. */
  rename: (name: string) => Promise<{ field?: string; message: string } | undefined>;
  /** Deletes its sign-in, and stops it everywhere at once. */
  disconnect: () => Promise<string | undefined>;
  signInAgain: (act: boolean) => ReturnType<SignInAgain>;
}

/** The kinds of place, as a connection's page says them. */
const kindSaid: Record<string, string> = { mailbox: 'mailbox', calendar: 'calendar', chat: 'chat', service: 'service', repository: 'repositories' };

/**
 * One connection's own page: what it is and when it was connected, its parts in the main column,
 * and beside them, or above them on a narrower screen, what Homing may do with it, the spaces it's
 * used in, signing in again for a service, and Disconnect, last. One that needs you says why under its
 * name, with its one action as the page's main action, and shows no part that would ask the service.
 * One used in no space has no parts, and is used in one from here.
 */
export function Connection({ data, spaces, notice, choose, part, actions, disconnecting = false, allowingAll }: {
  data: ConnectionPageData;
  /** Your spaces, as the sidebar has them. */
  spaces: SpaceSummary[];
  /** What happened on the system's page, said once. */
  notice?: ConnectionNotice;
  /** The space to choose places for, such as repositories, back from the system's page. */
  choose?: string;
  /** The part shown first, such as calendar. */
  part?: string;
  actions?: ConnectionPageActions;
  /** Asking whether to disconnect it, as a sample shows. */
  disconnecting?: boolean;
  /** Asking whether to allow all of a service's tools that change something, or all of those that changed since you allowed them again, as a sample shows. */
  allowingAll?: 'all' | 'again';
}) {
  const kinds = data.parts.map((one) => one.kind);
  const [current, setCurrent] = useState(part && kinds.includes(part) ? part : kinds[0]);
  const chosen = data.chosen[0];
  const service = data.provider === 'service';
  const named = nameOf(data);
  const signsIn = data.needs === 'sign in';
  const connected = data.status === 'connected';
  // What it is, such as "Microsoft 365 mailbox and calendar", or for a service, through which server.
  const what = service
    ? data.entry ? `${data.entry.name}, through its own server at ${data.server?.split('/')[0]}` : `Service, through its MCP server at ${data.server ?? data.address}`
    : `${data.service} ${chosen || kinds.length === 0 ? 'account' : listed(kinds.map((kind) => kindSaid[kind] ?? kind))}`;
  const trip = (space?: string) =>
    chosen?.more && data.provider ? `/connections/${data.provider}/more?${new URLSearchParams({ connection: data.id, kind: chosen.kind, ...(space && { space }) })}` : undefined;
  // Signing in again with an app you set up, such as for Slack, uses yours for its workspace, which the line can name.
  const own = data.byPerson && { words: data.byPerson, at: data.address };
  const shown = notice && ((service && serviceNotices[notice]) || notices(service ? (data.entry?.name ?? 'the service') : data.vendor, chosen?.places, trip(choose), listed(data.spaces.map(spaceNamed)), own)[notice]);
  const show = (kind: string) => {
    setCurrent(kind);
    // The address keeps the part, so the back button and a reload show it again.
    const address = new URL(location.href);
    if (kind === kinds[0]) address.searchParams.delete('part');
    else address.searchParams.set('part', kind);
    history.replaceState(null, '', address);
  };

  const placeOf = (one: PartData): PlaceData => ({
    id: one.via, kind: one.kind, name: null, addedAt: data.connectedAt, elsewhere: [], connection: data, allowed: one.allowed,
    reading: one.reading, neverRead: one.neverRead, done: one.done, signature: one.signature,
  });
  const partShown = data.parts.find((one) => one.kind === current);

  return (
    <>
      <div className="flex flex-col gap-4">
        <Link href="/connections" className={cn('-ml-1 flex w-fit items-center gap-1 rounded-sm px-1 text-sm font-semibold text-muted-foreground hover:text-foreground', focusRing)}>
          <ChevronLeft aria-hidden="true" className="size-4" />Connections
        </Link>
        <header className="flex flex-col gap-4 sm:flex-row sm:items-start">
          <ServiceMark provider={data.provider} mark={data.entry?.mark} name={markedAs(data)} size="lg" on="page" />
          <div className="flex min-w-0 flex-col gap-1">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <h1 className="min-w-0 text-[34px] leading-[1.1] font-semibold tracking-[-0.02em] [overflow-wrap:anywhere]">{named}</h1>
              <OnlyYou />
            </div>
            <p className="max-w-[65ch] text-base text-muted-foreground [overflow-wrap:anywhere]">{what}. Connected on {dateOf(data.connectedAt)}.</p>
            {data.needs && <p className="max-w-[65ch] text-base text-destructive">{needsSaid(data)}</p>}
            {service && !data.needs && actions && <Rename name={named} rename={actions.rename} />}
            {data.needs && actions && <MainSignIn act={data.needs === 'acting'} server={data.address} signInAgain={actions.signInAgain} />}
          </div>
        </header>
        {shown && <Notice shown={shown} />}
        {kinds.includes('mailbox') && kinds.includes('calendar') && (
          <div role="group" aria-label="Parts" className="mt-2 flex w-fit gap-1 rounded-full bg-muted p-1">
            {data.parts.map((one) => (
              <button
                key={one.kind}
                type="button"
                aria-pressed={current === one.kind}
                onClick={() => show(one.kind)}
                className={cn('rounded-full px-4 py-1.5 text-sm font-semibold text-muted-foreground transition-colors hover:text-foreground', focusRing, current === one.kind && 'bg-card text-foreground')}
              >
                {one.kind === 'mailbox' ? 'Mailbox' : 'Calendar'}
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="flex flex-col gap-4 min-[1180px]:grid min-[1180px]:grid-cols-[minmax(0,1fr)_300px] min-[1180px]:items-start min-[1180px]:gap-6">
        <div className="order-2 flex min-w-0 flex-col gap-4 min-[1180px]:order-none">
          {chosen ? (
            <Chosen data={data} spaces={spaces} kind={chosen} choose={choose} landed={choose !== undefined || (notice !== undefined && choosingNext.includes(notice))} requested={notice === 'requested'} trip={trip} actions={actions} />
          ) : data.spaces.length === 0 ? (
            <Unused data={data} spaces={spaces} actions={actions} />
          ) : partShown && (
            <Parts data={data} part={partShown} place={placeOf(partShown)} connected={connected} signsIn={signsIn} actions={actions?.parts} allowingAll={allowingAll} />
          )}
        </div>
        <div className="contents min-[1180px]:flex min-[1180px]:flex-col min-[1180px]:gap-4">
          {data.can.length > 0 && (
            <Group title="What Homing may do" className="order-1 min-[1180px]:order-none">
              <ul className="flex flex-col gap-1.5 text-sm">
                {data.can.map((can) => (
                  <li key={can} className="flex items-start gap-2.5">
                    <Check aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-primary" />
                    {can[0].toUpperCase() + can.slice(1)}
                  </li>
                ))}
              </ul>
              {data.acting === false && connected && !data.needs && actions && <LetAct said={data.actingSaid} act={() => actions.signInAgain(true)} />}
            </Group>
          )}
          {data.spaces.length > 0 && <UsedIn data={data} spaces={spaces} actions={actions} />}
          {service && (
            <Group title="Signing in" className="order-1 min-[1180px]:order-none">
              <p className="text-sm text-pretty text-muted-foreground">
                Sign in again to change what {data.entry?.name ?? 'its server'} lets Homing do. If you sign in as someone else there, this becomes {data.entry ? `their ${data.entry.name}` : 'theirs'}, and Homing can’t tell.
              </p>
              {!data.needs && actions && <SignInAgainButton server={data.address} signInAgain={() => actions.signInAgain(false)} />}
            </Group>
          )}
          <Disconnect data={data} disconnect={actions?.disconnect} asking={disconnecting} />
        </div>
      </div>
    </>
  );
}

/** A part of the connection, on a card of its own under its name. On a phone, one that folds is a line saying how it stands, which opens in place. */
function Card({ title, fold, children, id }: { title: string; fold?: string; children: ReactNode; id: string }) {
  const [open, setOpen] = useState(false);
  const heading = 'text-lg leading-snug font-semibold tracking-[-0.01em]';
  return (
    <section aria-labelledby={`${id}-title`} className="flex flex-col gap-4 rounded-[18px] bg-card px-4 py-5 sm:p-6">
      {fold === undefined ? (
        <h2 id={`${id}-title`} className={heading}>{title}</h2>
      ) : (
        <>
          <h2 id={`${id}-title`} className={cn(heading, 'hidden md:block')}>{title}</h2>
          <h2 className="-my-1 md:hidden">
            <button
              type="button"
              aria-expanded={open}
              aria-controls={`${id}-body`}
              onClick={() => setOpen(!open)}
              className={cn('-mx-1 flex w-[calc(100%+0.5rem)] items-center gap-3 rounded-lg px-1 py-1 text-left', focusRing)}
            >
              {/* How it stands goes under the name where the two don't fit on one line. */}
              <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-3">
                <span className={heading}>{title}</span>
                {!open && <span className="text-sm text-muted-foreground">{fold}</span>}
              </span>
              {open ? <ChevronDown aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" /> : <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />}
            </button>
          </h2>
        </>
      )}
      <div id={`${id}-body`} className={cn('flex-col gap-4', fold === undefined || open ? 'flex' : 'hidden md:flex')}>{children}</div>
    </section>
  );
}

/** One of the groups beside the parts, such as Used in. */
function Group({ title, className, children }: { title: string; className?: string; children: ReactNode }) {
  const id = `group-${title.toLowerCase().replace(/[^a-z]+/g, '-')}`;
  return (
    <section aria-labelledby={id} className={cn('flex flex-col gap-3 rounded-[14px] bg-card p-5', className)}>
      <h2 id={id} className="text-base font-semibold">{title}</h2>
      {children}
    </section>
  );
}

/** The parts of an account Homing uses in your spaces, such as a mailbox's: each a card, in the order of what you do with them. */
function Parts({ data, part, place, connected, signsIn, actions, allowingAll }: { data: ConnectionPageData; part: PartData; place: PlaceData; connected: boolean; signsIn: boolean; actions?: PartActions; allowingAll?: 'all' | 'again' }) {
  const id = `part-${part.kind}`;
  const done = part.done.length > 0 && (
    <Card id={`${id}-done`} title="Done for you lately" fold={`The last on ${dateOf(part.done[0].at)}`}>
      <DoneLately place={place} done={part.done} />
    </Card>
  );
  if (part.kind === 'mailbox') {
    const folders = part.neverRead?.filter((one) => 'folder' in one).length ?? 0;
    const senders = part.neverRead?.filter((one) => 'sender' in one).length ?? 0;
    return (
      <>
        {connected && (
          <Card id={`${id}-learning`} title="Learning">
            <AskToLearn place={place} />
          </Card>
        )}
        {part.neverRead && (
          <Card id={`${id}-never`} title="Never read" fold={[folders && `${folders} ${folders === 1 ? 'folder' : 'folders'}`, senders && `${senders} ${senders === 1 ? 'sender' : 'senders'}`].filter(Boolean).join(' and ') || 'Nothing'}>
            <NeverRead place={place} list={part.neverRead} change={actions?.neverRead} />
          </Card>
        )}
        {/* Only once you let Homing act for you there, since before that it writes no mail there. */}
        {part.signature !== undefined && connected && data.acting === true && (
          <Card id={`${id}-signature`} title="Signature" fold={part.signature ? 'Saved' : 'None yet'}>
            <Signature place={place} actions={actions} />
          </Card>
        )}
        {done}
      </>
    );
  }
  if (part.kind === 'calendar') {
    return (
      <>
        <Card id={id} title="Calendar">
          {part.allowed ? (
            <p className="max-w-[65ch] text-base text-pretty">Your assistant searches and reads this calendar, makes and changes events there, and sends invitations, changes and answers only after you approve each one.</p>
          ) : (
            <p className="max-w-[65ch] text-base text-pretty text-destructive">{data.vendor} no longer lets Homing act for you, so it isn’t used until you allow it again.</p>
          )}
        </Card>
        {done}
      </>
    );
  }
  if (part.kind === 'service') {
    return (
      <Card id={id} title="What it can do">
        {signsIn || !actions ? (
          <p className="text-base">Homing asks {data.entry?.name ?? 'its server'} what it can do once you sign in again.</p>
        ) : (
          <ServiceTools place={place} service={data.entry?.name ?? null} actions={actions} allowingAll={allowingAll} />
        )}
      </Card>
    );
  }
  if (part.kind === 'chat') {
    const conversations = part.neverRead?.length ?? 0;
    return (
      <>
        <Card id={id} title="Messages">
          <p className="max-w-[65ch] text-base text-pretty">
            {data.acting
              ? 'Your assistant reads your messages here when it asks Homing to, and writes messages that Homing sends as you only after you approve each one.'
              : 'Your assistant reads your messages here when it asks Homing to. Homing posts nothing.'}
          </p>
        </Card>
        {part.neverRead && (
          <Card id={`${id}-never`} title="Never read" fold={conversations ? `${conversations} ${conversations === 1 ? 'conversation' : 'conversations'}` : 'Nothing'}>
            <NeverReadChat place={place} account={data} list={part.neverRead} actions={actions} />
          </Card>
        )}
        {done}
      </>
    );
  }
  return done || null;
}

/**
 * The places you choose at a service, such as GitHub's repositories, in the spaces they're for: a
 * group for each, with its own and Remove on each, and Add repositories, which lists what the account
 * reaches. Adding to another space asks which first. Back from the service's page, the list opens by
 * itself for the space you started in, or asks which.
 */
function Chosen({ data, spaces, kind, choose, landed, requested, trip, actions }: {
  data: ConnectionPageData;
  spaces: SpaceSummary[];
  kind: ConnectionPageData['chosen'][number];
  choose?: string;
  landed: boolean;
  requested: boolean;
  trip: (space?: string) => string | undefined;
  actions?: ConnectionPageActions;
}) {
  const used = data.spaces.filter((space) => space.places.some((place) => place.kind === kind.kind));
  // A space you're adding to that has none yet, which shows as a group of its own.
  const [adding, setAdding] = useState(() => (landed && choose && !used.some((space) => space.id === choose) ? choose : undefined));
  const [asking, setAsking] = useState(landed && !choose);
  const usable = data.status === 'connected';
  const byId = new Map(spaces.map((space) => [space.id, space]));
  const pending = adding && !used.some((space) => space.id === adding) && byId.get(adding);
  const groups = [...used.map((space) => ({ id: space.id, name: space.name, personal: space.personal, places: space.places.filter((place) => place.kind === kind.kind) })),
    ...(pending ? [{ id: pending.id, name: pending.name, personal: pending.personal, places: [] }] : [])];
  return (
    <Card id="chosen" title={kind.places[0].toUpperCase() + kind.places.slice(1)}>
      <p className="max-w-[65ch] text-base text-pretty">Homing reads only the {kind.places} you add, each in the space it’s for.</p>
      {groups.map((space) => (
        <div key={space.id} role="group" aria-labelledby={`chosen-${space.id}`} className="flex flex-col gap-3 rounded-[14px] bg-muted p-3 sm:p-4">
          <h3 id={`chosen-${space.id}`} className="text-base font-semibold">In {spaceNamed(space)}</h3>
          {space.places.length > 0 && (
            <ul className="flex flex-col gap-1.5">
              {space.places.map((place) => <ChosenRow key={place.id} name={place.name ?? kind.place} space={spaceNamed(space)} remove={actions && (() => actions.removePlace(place.id))} />)}
            </ul>
          )}
          {usable && (
            <ChooseFrom
              space={space}
              account={data}
              kind={kind}
              open={landed && choose === space.id}
              requested={requested}
              trip={trip(space.id)}
              actions={actions && { ...actions.parts, ...actions.choosing(space.id) }}
            />
          )}
        </div>
      ))}
      {usable && actions && spaces.some((space) => !space.archived && !groups.some((group) => group.id === space.id)) && (asking ? (
        <ChooseSpace
          spaces={spaces}
          leaveOut={groups.map((space) => space.id)}
          question={`Which space are the ${kind.places} for?`}
          onChoose={(space) => {
            setAdding(space);
            setAsking(false);
          }}
          cancel={() => setAsking(false)}
        />
      ) : (
        <Button variant="outline" size="sm" className="self-start" onClick={() => setAsking(true)}>
          <Plus data-icon="inline-start" />{groups.length ? `Add ${kind.places} to another space` : `Add ${kind.places} to a space`}
        </Button>
      ))}
    </Card>
  );
}

/** A place you chose, such as a repository, with Remove, which asks first. */
function ChosenRow({ name, space, remove }: { name: string; space: string; remove?: () => Promise<string | undefined> }) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  return (
    <li className="flex flex-col gap-2 rounded-lg bg-card py-1 pr-1 pl-3">
      <div className="flex min-h-8 items-center gap-3">
        <span className="min-w-0 flex-1 text-sm [overflow-wrap:anywhere]">{name}</span>
        {remove && !asking && <Button variant="outline" size="sm" aria-label={`Remove ${name} from ${space}`} onClick={() => setAsking(true)}>Remove</Button>}
      </div>
      {remove && asking && (
        <div role="group" aria-label={`Remove ${name} from ${space}?`} className="mr-2 mb-2 flex flex-col gap-2 rounded-lg bg-muted p-3 text-sm">
          <p className="text-pretty">Homing stops reading {name} in {space}. You can add it again at any time.</p>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" size="sm" disabled={busy} autoFocus onClick={() => setAsking(false)}>Keep it</Button>
            <Button variant="destructive" size="sm" className={cn(wrapsLabel, 'min-h-8 py-1')} disabled={busy} onClick={async () => {
              setBusy(true);
              const answer = await remove();
              setBusy(false);
              setProblem(answer);
              if (!answer) setAsking(false);
            }}>Remove from {space}</Button>
          </div>
          {problem && <FieldError>{problem}</FieldError>}
        </div>
      )}
    </li>
  );
}

/** Asks which one space something is for, as a short list of your spaces, each a button. */
function ChooseSpace({ spaces, leaveOut, question, onChoose, cancel }: { spaces: SpaceSummary[]; leaveOut: string[]; question: string; onChoose: (space: string) => void; cancel: () => void }) {
  const [chosen, setChosen] = useState<string[]>([]);
  return (
    <div role="group" aria-label={question} className="flex flex-col gap-3 rounded-[14px] bg-muted p-3 sm:p-4">
      <p className="text-base font-semibold">{question}</p>
      <SpacePicker spaces={spaces} leaveOut={leaveOut} chosen={chosen} onChange={(next) => setChosen(next.slice(-1))} label={question} />
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" size="sm" onClick={cancel}>Cancel</Button>
        <Button size="sm" className={cn(wrapsLabel, 'min-h-8 py-1')} disabled={chosen.length === 0} onClick={() => onChoose(chosen[0])}>
          {chosen.length ? `Continue in ${spaceNamed(spaceOf(spaces, chosen[0]))}` : 'Choose a space'}
        </Button>
      </div>
    </div>
  );
}

const spaceOf = (spaces: SpaceSummary[], id: string) => spaces.find((space) => space.id === id) ?? { name: 'that space', personal: false };

/** A connection used in no space says so, with using it in one as the page's main action. */
function Unused({ data, spaces, actions }: { data: ConnectionPageData; spaces: SpaceSummary[]; actions?: ConnectionPageActions }) {
  const [choosing, setChoosing] = useState(false);
  return (
    <section aria-label="Where it’s used" className="flex flex-col items-start gap-4 rounded-[18px] bg-card px-4 py-5 sm:p-6">
      <p className="max-w-[65ch] text-base text-pretty">It isn’t used in any space yet, so your assistant can’t reach it.</p>
      {actions && (choosing ? (
        <UseIn spaces={spaces} leaveOut={[]} use={actions.use} done={() => setChoosing(false)} />
      ) : (
        <Button size="lg" className="h-11 w-full text-base sm:w-auto sm:px-5" disabled={data.status !== 'connected'} onClick={() => setChoosing(true)}>Use it in a space</Button>
      ))}
    </section>
  );
}

/** The spaces to tick, and using it in those, which needs no signing in. */
function UseIn({ spaces, leaveOut, use, done }: { spaces: SpaceSummary[]; leaveOut: string[]; use: ConnectionPageActions['use']; done: () => void }) {
  const [chosen, setChosen] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const names = chosen.map((id) => spaceNamed(spaceOf(spaces, id)));
  const offered = spaces.some((space) => !space.archived && !leaveOut.includes(space.id));
  if (!offered) {
    return (
      <div className="flex flex-col items-start gap-2">
        <p className="text-sm text-muted-foreground">It’s used in every space you have.</p>
        <Button variant="outline" size="sm" onClick={done}>Close</Button>
      </div>
    );
  }
  return (
    <div className="flex w-full flex-col gap-3">
      <SpacePicker spaces={spaces} leaveOut={leaveOut} chosen={chosen} onChange={setChosen} label="Spaces to use it in" />
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" size="sm" disabled={busy} onClick={done}>Cancel</Button>
        <Button size="sm" className={cn(wrapsLabel, 'min-h-8 py-1')} disabled={busy || chosen.length === 0} onClick={async () => {
          setBusy(true);
          const answer = await use(chosen);
          setBusy(false);
          setProblem(answer);
          if (!answer) done();
        }}>
          {names.length ? `Use it in ${listed(names)}` : 'Choose the spaces'}
        </Button>
      </div>
      {problem && <FieldError>{problem}</FieldError>}
    </div>
  );
}

/**
 * The spaces it's used in, each with what of it is used there, such as "Mailbox and calendar", or
 * where the space sits, and Remove, which asks first, then using it in another space.
 */
function UsedIn({ data, spaces, actions }: { data: ConnectionPageData; spaces: SpaceSummary[]; actions?: ConnectionPageActions }) {
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const opener = useRef<HTMLButtonElement>(null);
  const byId = new Map(spaces.map((space) => [space.id, space]));
  const chosen = data.chosen[0];
  const what = (space: ConnectionPageData['spaces'][number]) => {
    if (chosen) {
      const count = space.places.filter((place) => place.kind === chosen.kind).length;
      return `${count} ${count === 1 ? chosen.place : chosen.places}`;
    }
    // An account with places of more than one kind says which it is used for there; a service, where the space sits.
    if (data.provider === 'microsoft') {
      const kinds = [...new Set(space.places.map((place) => kindSaid[place.kind] ?? place.kind))];
      const said = listed(kinds);
      return said[0].toUpperCase() + said.slice(1);
    }
    const above = byId.get(byId.get(space.id)?.parentId ?? '');
    return above ? `In ${spaceNamed(above)}` : undefined;
  };
  return (
    <Group title="Used in" className="order-1 min-[1180px]:order-none">
      <ul className="flex flex-col gap-2">
        {data.spaces.map((space) => {
          const here = spaceNamed(space);
          const others = data.spaces.filter((other) => other.id !== space.id).map(spaceNamed);
          const line = what(space);
          return (
            <li key={space.id} className="flex flex-col gap-2">
              <div className="flex min-h-10 items-center gap-3">
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="text-base font-semibold [overflow-wrap:anywhere]">{here[0].toUpperCase() + here.slice(1)}</span>
                  {line && <span className="text-sm text-muted-foreground">{line}</span>}
                </span>
                {actions && removing !== space.id && (
                  <Button variant="outline" size="sm" aria-label={`Remove from ${here}`} onClick={() => { setProblem(undefined); setRemoving(space.id); }}>Remove</Button>
                )}
              </div>
              {actions && removing === space.id && (
                <div role="group" aria-label={`Remove from ${here}?`} className="flex flex-col gap-2 rounded-lg bg-muted p-3 text-sm">
                  <p className="text-pretty">Homing stops using it in {here}. It stays connected{others.length ? `, and in use in ${listed(others)}` : ''}.</p>
                  <div className="flex flex-wrap gap-2">
                    <Button variant="outline" size="sm" disabled={busy} autoFocus onClick={() => setRemoving(undefined)}>Keep it</Button>
                    <Button variant="destructive" size="sm" className={cn(wrapsLabel, 'min-h-8 py-1')} disabled={busy} onClick={async () => {
                      setBusy(true);
                      const answer = await actions.removeFrom(space.id);
                      setBusy(false);
                      setProblem(answer);
                      if (!answer) setRemoving(undefined);
                    }}>Remove from {here}</Button>
                  </div>
                  {problem && <FieldError>{problem}</FieldError>}
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {/* What you choose at a service, such as repositories, is added to a space beside the list instead. */}
      {actions && !chosen && (adding ? (
        <UseIn spaces={spaces} leaveOut={data.spaces.map((space) => space.id)} use={actions.use} done={() => {
          setAdding(false);
          requestAnimationFrame(() => opener.current?.focus());
        }} />
      ) : (
        <Button ref={opener} variant="outline" size="sm" className="self-start" disabled={data.status !== 'connected'} onClick={() => setAdding(true)}>
          <Plus data-icon="inline-start" />Use it in another space
        </Button>
      ))}
      <p className="text-sm text-pretty text-muted-foreground">Your assistant reaches it when it works in these spaces.</p>
    </Group>
  );
}

/** Letting Homing act for you with an account that only reads, on its system's page for the same account, saying what that allows. */
function LetAct({ said, act }: { said?: string | null; act: () => ReturnType<SignInAgain> }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  return (
    <div className="flex flex-col items-start gap-1.5">
      <Button variant="outline" size="sm" disabled={busy} onClick={async () => {
        setBusy(true);
        const answer = await act();
        if (!answer) return;
        setBusy(false);
        if ('problem' in answer) setProblem(answer.problem);
      }}>Let Homing act for you</Button>
      {said && <p className="text-sm text-pretty text-muted-foreground">{said}</p>}
      {problem && <FieldError>{problem}</FieldError>}
    </div>
  );
}

/** Signing in again, which for a service says where you'll sign in first. */
function SignInAgainButton({ server, signInAgain }: { server: string; signInAgain: () => ReturnType<SignInAgain> }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const [signIn, setSignIn] = useState<ServiceSignIn>();
  if (signIn) return <SignInAt signIn={signIn} server={server} cancel={() => setSignIn(undefined)} />;
  return (
    <>
      <Button variant="outline" size="sm" className="self-start" disabled={busy} onClick={async () => {
        setBusy(true);
        setProblem(undefined);
        const answer = await signInAgain();
        if (!answer) return;
        setBusy(false);
        if ('problem' in answer) setProblem(answer.problem);
        else setSignIn(answer.signIn);
      }}>Sign in again</Button>
      {problem && <FieldError>{problem}</FieldError>}
    </>
  );
}

/** What a connection that needs you asks of you, as the page's main action: Sign in again, or Let Homing act for you. */
function MainSignIn({ act, server, signInAgain }: { act: boolean; server: string; signInAgain: ConnectionPageActions['signInAgain'] }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const [signIn, setSignIn] = useState<ServiceSignIn>();
  return (
    <div className="mt-3 flex flex-col items-stretch gap-2 sm:items-start">
      {signIn ? (
        <SignInAt signIn={signIn} server={server} cancel={() => setSignIn(undefined)} />
      ) : (
        <Button size="lg" className="h-11 text-base sm:px-5" disabled={busy} onClick={async () => {
          setBusy(true);
          setProblem(undefined);
          const answer = await signInAgain(act);
          if (!answer) return;
          setBusy(false);
          if ('problem' in answer) setProblem(answer.problem);
          else setSignIn(answer.signIn);
        }}>
          {act ? 'Let Homing act for you' : 'Sign in again'}
        </Button>
      )}
      {problem && <FieldError>{problem}</FieldError>}
    </div>
  );
}

/** Your name for a service, changed in place. */
function Rename({ name, rename }: { name: string; rename: ConnectionPageActions['rename'] }) {
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState(name);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<{ field?: string; message: string }>();
  const opener = useRef<HTMLButtonElement>(null);
  const close = () => {
    setOpen(false);
    setProblem(undefined);
    requestAnimationFrame(() => opener.current?.focus());
  };
  if (!open) {
    return <Button ref={opener} variant="outline" size="sm" className="mt-2 self-start" onClick={() => { setTyped(name); setOpen(true); }}>Rename</Button>;
  }
  return (
    <form
      className="mt-3 flex w-full max-w-md flex-col gap-3"
      onSubmit={async (event) => {
        event.preventDefault();
        setBusy(true);
        const answer = await rename(typed.trim());
        setBusy(false);
        setProblem(answer);
        if (!answer) close();
      }}
    >
      <Field data-invalid={Boolean(problem) || undefined}>
        <FieldLabel htmlFor="connection-name">Your name for it</FieldLabel>
        <Input id="connection-name" autoComplete="off" autoFocus className="h-11" value={typed} maxLength={80} onChange={(event) => setTyped(event.target.value)} aria-invalid={Boolean(problem) || undefined} disabled={busy} />
        {problem && <FieldError>{problem.message}</FieldError>}
      </Field>
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" size="sm" disabled={busy} onClick={close}>Cancel</Button>
        <Button type="submit" size="sm" disabled={busy || !typed.trim() || typed.trim() === name}>Save name</Button>
      </div>
    </form>
  );
}

/** Disconnecting, which asks first, in place, and says what it stops. */
function Disconnect({ data, disconnect, asking: initial }: { data: ConnectionPageData; disconnect?: ConnectionPageActions['disconnect']; asking: boolean }) {
  const [asking, setAsking] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const opener = useRef<HTMLButtonElement>(null);
  const where = data.spaces.map(spaceNamed);
  return (
    <Group title="Disconnect" className="order-3 min-[1180px]:order-none">
      <p className="text-sm text-pretty text-muted-foreground">
        {where.length ? `Homing deletes its sign-in and stops using it in ${listed(where)} at once.` : 'Homing deletes its sign-in.'} What it kept stays as it is.
      </p>
      {asking ? (
        <div role="group" aria-label={`Disconnect ${nameOf(data)}?`} className="flex flex-col gap-2 rounded-lg bg-muted p-3 text-sm">
          <p className="font-semibold [overflow-wrap:anywhere]">Disconnect {nameOf(data)}?</p>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" size="sm" disabled={busy} autoFocus onClick={() => {
              setAsking(false);
              requestAnimationFrame(() => opener.current?.focus());
            }}>Keep it</Button>
            <Button variant="destructive" size="sm" disabled={busy || !disconnect} onClick={async () => {
              if (!disconnect) return;
              setBusy(true);
              const answer = await disconnect();
              setBusy(false);
              setProblem(answer);
            }}>Disconnect it</Button>
          </div>
          {problem && <FieldError>{problem}</FieldError>}
        </div>
      ) : (
        <Button ref={opener} variant="outline" size="sm" className="self-start text-destructive hover:text-destructive" onClick={() => setAsking(true)}>Disconnect it</Button>
      )}
    </Group>
  );
}
