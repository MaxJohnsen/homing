import { useRef, useState, type ReactNode } from 'react';
import { Check, ChevronDown, ChevronLeft, ChevronRight, Plus } from 'lucide-react';
import { cn } from 'cn';
import { OnlyYou } from '@/components/only-you';
import { dateOf, focusRing, wrapsLabel } from '@/components/screen';
import { ServiceMark } from '@/components/service-mark';
import { SpacePicker } from '@/components/space-picker';
import { Button, buttonVariants } from '@/components/ui/button';
import { Field, FieldError, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { listed, markedAs, nameOf, needsSaid, spaceNamed, type ConnectionNotice, type ConnectionPageData, type PartData, type PlaceData, type ServiceSignIn } from '@/lib/connections';
import { Link } from '@/lib/router';
import type { SpaceSummary } from '@/lib/spaces';
import { AskToLearn, ChooseFrom, choosingNext, DoneLately, inlineLink, NeverRead, notices, serviceNotices, Signature, SignInAt, type PartActions, NeverReadChat } from '@/screens/connection-parts';
import { AskedFirst, ServiceTools, ToolsNotice, useServiceTools, type ToolsShowing, type ToolsState } from '@/screens/service-tools';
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
 * What Homing may do, as its line on a phone says it: "read and act for you", the one thing it does
 * where that's short, such as "read mail", or "read only".
 */
function mayDoSaid({ can, acting }: Pick<ConnectionPageData, 'can' | 'acting'>): string {
  if (acting) return 'read and act for you';
  if (can.length === 1 && can[0].split(' ').length <= 2) return can[0];
  return can.every((one) => one.startsWith('read')) ? 'read only' : listed(can);
}

/**
 * One connection's own page: what it is and when it was connected, what needs you, a service's tools
 * that ask you first again, or what just happened, above its parts, and the parts in the main column.
 * Beside them, or after them on a narrower screen, are for a service where a tool that asks you first
 * reaches you, what Homing may do with it, the spaces it's used in, signing in again for a service,
 * and Disconnect, last. One that needs you shows no part that would ask the service. One
 * used in no space has no parts, and is used in one from here. One whose places you choose, such as
 * GitHub's repositories, has no Used in, since its groups say where it's used.
 */
export function Connection({ data, spaces, notice, choose, part, actions, disconnecting = false, showing, allDone = false, removingFrom }: {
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
  /** How a service's tools show at first, such as with a question open, as a sample shows them. */
  showing?: ToolsShowing;
  /** Done for you lately opened to all it keeps, as a sample shows. */
  allDone?: boolean;
  /** Asking whether to stop reading what you chose in a space, by its id, as a sample shows. */
  removingFrom?: string;
}) {
  const kinds = data.parts.map((one) => one.kind);
  const [current, setCurrent] = useState(part && kinds.includes(part) ? part : kinds[0]);
  const [renaming, setRenaming] = useState(false);
  const renameLink = useRef<HTMLButtonElement>(null);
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
  // A service's tools, asked once here, since the notice above the parts and the part both show them; not while it needs you to sign in.
  const servicePlace = service && !data.needs ? data.parts.find((one) => one.kind === 'service')?.via : undefined;
  const tools = useServiceTools(servicePlace, actions?.parts.tools, showing);
  // Beside the parts on a wide screen; after them, two by two, on a narrower one, and a line each on a phone.
  const side = 'md:mb-4 md:break-inside-avoid min-[73.75rem]:mb-0';

  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-col gap-4">
        <Link href="/connections" className={cn('-ml-1 flex w-fit items-center gap-1 rounded-sm px-1 text-sm font-semibold text-muted-foreground hover:text-foreground', focusRing)}>
          <ChevronLeft aria-hidden="true" className="size-4" />Connections
        </Link>
        <header className="flex flex-col gap-3 sm:flex-row sm:items-start sm:gap-4">
          <ServiceMark provider={data.provider} mark={data.entry?.mark} name={markedAs(data)} size="lg" on="page" />
          <div className="flex min-w-0 flex-col gap-1">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <h1 className="min-w-0 text-[34px] leading-[1.1] font-semibold tracking-[-0.02em] [overflow-wrap:anywhere]">{named}</h1>
              <OnlyYou />
            </div>
            <p className="max-w-[65ch] text-base text-pretty text-muted-foreground [overflow-wrap:anywhere]">
              {what}. Connected on {dateOf(data.connectedAt)}.
              {service && !data.needs && actions && !renaming && (
                <>
                  {' '}
                  <button ref={renameLink} type="button" className={cn(inlineLink, 'whitespace-nowrap')} onClick={() => setRenaming(true)}>Rename</button>
                </>
              )}
            </p>
            {renaming && actions && (
              <Rename name={named} rename={actions.rename} close={() => {
                setRenaming(false);
                requestAnimationFrame(() => renameLink.current?.focus());
              }} />
            )}
          </div>
        </header>
      </div>
      {data.needs && <NeedsYou data={data} signInAgain={actions?.signInAgain} />}
      {servicePlace && <ToolsNotice state={tools} service={data.entry?.name ?? null} />}
      {shown && <Said shown={shown} />}
      {kinds.includes('mailbox') && kinds.includes('calendar') && (
        <div role="group" aria-label="Parts" className="-my-2 flex w-fit gap-1 rounded-full bg-muted p-1">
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

      <div className="flex flex-col gap-2 md:gap-4 min-[73.75rem]:grid min-[73.75rem]:grid-cols-[minmax(0,1fr)_300px] min-[73.75rem]:items-start min-[73.75rem]:gap-6">
        <div className="flex min-w-0 flex-col gap-2 md:gap-4">
          {chosen ? (
            <Chosen data={data} spaces={spaces} kind={chosen} choose={choose} landed={choose !== undefined || (notice !== undefined && choosingNext.includes(notice))} requested={notice === 'requested'} trip={trip} actions={actions} removingFrom={removingFrom} />
          ) : data.spaces.length === 0 ? (
            <Unused data={data} spaces={spaces} actions={actions} />
          ) : partShown && (
            <Parts data={data} part={partShown} place={placeOf(partShown)} connected={connected} signsIn={signsIn} actions={actions} tools={tools} allDone={allDone} />
          )}
        </div>
        <div className="flex flex-col gap-2 md:block md:columns-2 md:gap-4 min-[73.75rem]:flex min-[73.75rem]:columns-auto min-[73.75rem]:gap-4">
          {service && data.spaces.length > 0 && (
            <Card id="group-asks-first" title="When a tool asks you first" fold="" side className={side}>
              <AskedFirst state={tools} connection={named} />
            </Card>
          )}
          {data.can.length > 0 && (
            <Card id="group-may-do" title="What Homing may do" fold={mayDoSaid(data)} side className={side}>
              <ul className="flex flex-col text-sm">
                {data.can.map((can) => (
                  <li key={can} className="flex items-start gap-2.5 py-0.75">
                    <Check aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-primary" />
                    {can[0].toUpperCase() + can.slice(1)}
                  </li>
                ))}
              </ul>
              {data.acting === false && connected && !data.needs && actions && <LetAct said={data.actingSaid} act={() => actions.signInAgain(true)} />}
            </Card>
          )}
          {data.spaces.length > 0 && !chosen && <UsedIn data={data} spaces={spaces} actions={actions} className={side} />}
          {service && (
            <Card id="group-signing-in" title="Signing in" fold="" side className={side}>
              <p className="text-sm text-pretty text-muted-foreground">
                Sign in again to change what {data.entry?.name ?? 'its server'} lets Homing do. If you sign in as someone else there, this becomes {data.entry ? `their ${data.entry.name}` : 'theirs'}, and Homing can’t tell.
              </p>
              {!data.needs && actions && <SignInAgainButton server={data.address} signInAgain={() => actions.signInAgain(false)} />}
            </Card>
          )}
          <Disconnect data={data} disconnect={actions?.disconnect} asking={disconnecting} className={side} />
        </div>
      </div>
    </div>
  );
}

/**
 * A part of the connection, or one of the groups beside its parts, on a card of its own under its
 * name. On a phone, one that folds is a line saying how it stands, after its name, which opens in place.
 */
function Card({ id, title, fold, side = false, open: opened = false, className, children }: {
  id: string;
  title: string;
  /** How it stands where it folds on a phone, such as "5 folders and 2 senders", or "" to say nothing more. */
  fold?: string;
  /** One of the groups beside the parts, a step smaller. */
  side?: boolean;
  /** Opened on a phone at first. */
  open?: boolean;
  className?: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(opened);
  const folds = fold !== undefined;
  const heading = side ? 'text-base font-semibold' : 'text-lg leading-snug font-semibold tracking-[-0.01em]';
  return (
    <section
      aria-labelledby={`${id}-title`}
      className={cn('flex flex-col rounded-[18px] bg-card', side ? 'gap-3 p-5' : 'gap-4 px-4 py-5 sm:p-6', folds && 'max-md:gap-0 max-md:rounded-[14px] max-md:p-0', className)}
    >
      <h2 id={`${id}-title`} className={cn(heading, folds && 'max-md:hidden')}>{title}</h2>
      {folds && (
        <h2 className="md:hidden">
          <button
            type="button"
            aria-expanded={open}
            aria-controls={`${id}-body`}
            onClick={() => setOpen(!open)}
            className={cn('flex min-h-[52px] w-full items-center gap-3 rounded-[14px] px-4 py-3.5 text-left', focusRing)}
          >
            <span className="min-w-0 flex-1">
              <span className="text-base font-semibold">{title}</span>
              {!open && fold && <span className="text-sm text-muted-foreground">, {fold}</span>}
            </span>
            {open ? <ChevronDown aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" /> : <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />}
          </button>
        </h2>
      )}
      <div id={`${id}-body`} className={cn('flex-col', side ? 'gap-3' : 'gap-4', !folds || open ? 'flex' : 'hidden md:flex', folds && 'max-md:px-4 max-md:pb-5')}>{children}</div>
    </section>
  );
}

/** What needs you, above the parts: why, in the destructive color, and its one action, which for a service says where you'll sign in first. */
function NeedsYou({ data, signInAgain }: { data: ConnectionPageData; signInAgain?: ConnectionPageActions['signInAgain'] }) {
  const act = data.needs === 'acting';
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const [signIn, setSignIn] = useState<ServiceSignIn>();
  return (
    <div className={cn('flex flex-col gap-4 rounded-[18px] bg-card px-4 py-5 sm:px-6', !signIn && 'sm:flex-row sm:items-center sm:gap-6 sm:py-[18px] sm:pr-5')}>
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <p className="max-w-[65ch] text-base text-pretty text-destructive">{needsSaid(data)}</p>
        {problem && <FieldError>{problem}</FieldError>}
      </div>
      {signInAgain && (signIn ? (
        <SignInAt signIn={signIn} server={data.address} cancel={() => setSignIn(undefined)} />
      ) : (
        <Button size="lg" className="h-11 w-full text-base sm:w-auto sm:px-5" disabled={busy} onClick={async () => {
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
      ))}
    </div>
  );
}

/** What happened on coming back, said once above the parts: one line with a check, or in the destructive color when nothing happened. */
function Said({ shown }: { shown: { text: ReactNode; problem: boolean } }) {
  if (shown.problem) return <p role="alert" className="-my-2 max-w-[65ch] text-base text-pretty text-destructive">{shown.text}</p>;
  return (
    <p role="status" className="-my-2 flex max-w-[65ch] items-start gap-2.5 text-base text-pretty">
      <Check aria-hidden="true" className="mt-1 size-4 shrink-0 text-primary" />
      <span className="min-w-0">{shown.text}</span>
    </p>
  );
}

/** The parts of an account Homing uses in your spaces, such as a mailbox's: each a card, in the order of what you do with them. */
function Parts({ data, part, place, connected, signsIn, actions, tools, allDone }: {
  data: ConnectionPageData;
  part: PartData;
  place: PlaceData;
  connected: boolean;
  signsIn: boolean;
  actions?: ConnectionPageActions;
  tools: ToolsState;
  allDone: boolean;
}) {
  const id = `part-${part.kind}`;
  const done = part.done.length > 0 && (
    <Card id={`${id}-done`} title="Done for you lately" fold={`the last on ${dateOf(part.done[0].at)}`} open={allDone}>
      <DoneLately place={place} done={part.done} all={allDone} />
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
          <Card id={`${id}-never`} title="Never read" fold={[folders && `${folders} ${folders === 1 ? 'folder' : 'folders'}`, senders && `${senders} ${senders === 1 ? 'sender' : 'senders'}`].filter(Boolean).join(' and ') || 'nothing'}>
            <NeverRead place={place} list={part.neverRead} change={actions?.parts.neverRead} />
          </Card>
        )}
        {/* Only once you let Homing act for you there, since before that it writes no mail there. */}
        {part.signature !== undefined && connected && data.acting === true && (
          <Card id={`${id}-signature`} title="Signature" fold={part.signature ? 'saved' : 'none yet'}>
            <Signature place={place} actions={actions?.parts} />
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
            <p className="max-w-[65ch] text-base text-pretty text-muted-foreground">Your assistant can’t use this calendar now. Homing still reads your mail.</p>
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
          <ServiceTools state={tools} service={data.entry?.name ?? null} />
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
              ? 'Your assistant reads your messages here when it asks Homing to: in the channels and direct messages you’re in, as you. It writes messages that Homing sends as you only after you approve each one.'
              : 'Your assistant reads your messages here when it asks Homing to: in the channels and direct messages you’re in, as you. Homing posts nothing.'}
          </p>
        </Card>
        {part.neverRead && (
          <Card id={`${id}-never`} title="Never read" fold={conversations ? `${conversations} ${conversations === 1 ? 'conversation' : 'conversations'}` : 'nothing'}>
            <NeverReadChat place={place} account={data} list={part.neverRead} actions={actions?.parts} />
          </Card>
        )}
        {data.app !== undefined && <OwnApp data={data} actions={actions} />}
        {done}
      </>
    );
  }
  return done || null;
}

/**
 * Where you set up the app Homing signs in as, such as Slack: the app you sign in with, yours or one
 * offered to you, who else uses it, and what ends if it's deleted, with Sign in again and the way to
 * your apps under Add a connection. With none left for the workspace, setting it up again.
 */
function OwnApp({ data, actions }: { data: ConnectionPageData; actions?: ConnectionPageActions }) {
  const { app, address: at } = data;
  const vendor = data.service;
  const apps = `/connections/add/${data.entry?.id ?? data.provider}`;
  const outline = cn(buttonVariants({ variant: 'outline', size: 'sm' }), 'self-start');
  const said = !app
    ? undefined
    : app.mine
      ? `You sign in with the ${vendor} app you set up for ${at}. ${app.offered ? `It’s offered to ${app.offered}’s members, who connect their own ${vendor} with it.` : 'Only you sign in with it.'}`
      : `You sign in with the ${vendor} app ${app.by ?? 'someone'} set up for ${at}${app.offered ? ` and offers to ${app.offered}’s members` : ''}.`;
  const ends = !app ? undefined : app.mine ? `If you delete the app in ${vendor}, this connection ends${app.offered ? ', and theirs too' : ''}.` : `If ${app.by ?? 'they'} deletes it in ${vendor}, this connection ends.`;
  return (
    <Card id="own-app" title={`Your ${vendor} app`}>
      {app ? (
        <>
          <p className="max-w-[65ch] text-base text-pretty">{said}</p>
          <p className="max-w-[65ch] text-sm text-pretty text-muted-foreground">{ends}</p>
          {!data.needs && actions ? (
            <SignInAgainButton server={data.address} signInAgain={() => actions.signInAgain(false)}>
              <Link href={apps} className={outline}>See your {vendor} apps</Link>
            </SignInAgainButton>
          ) : (
            <Link href={apps} className={outline}>See your {vendor} apps</Link>
          )}
        </>
      ) : (
        <>
          <p className="max-w-[65ch] text-base text-pretty">
            The {vendor} app this was connected with isn’t here any more, so it works until {vendor} stops it. To sign in again, set {vendor} up for {at} again.
          </p>
          <Link href={apps} className={outline}>Set up {vendor}</Link>
        </>
      )}
    </Card>
  );
}

/**
 * The places you choose at a service, such as GitHub's repositories, in the spaces they're for: a
 * group for each, with how many, its own and Remove on each, Add repositories, which lists what the
 * account reaches, and Remove from the space, which asks first. Adding to another space asks which
 * first. Back from the service's page, the list opens by itself for the space you started in, or asks which.
 */
function Chosen({ data, spaces, kind, choose, landed, requested, trip, actions, removingFrom }: {
  data: ConnectionPageData;
  spaces: SpaceSummary[];
  kind: ConnectionPageData['chosen'][number];
  choose?: string;
  landed: boolean;
  requested: boolean;
  trip: (space?: string) => string | undefined;
  actions?: ConnectionPageActions;
  removingFrom?: string;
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
      <p className="max-w-[65ch] text-base text-pretty">Homing reads only the {kind.places} you add, each in the space it’s for. Your assistant reaches them when it works in that space.</p>
      {groups.map((space) => {
        const here = spaceNamed(space);
        const count = space.places.length;
        const removeFrom = count > 0 && actions && (
          <RemoveFrom
            space={here}
            what={count === 1 ? (space.places[0].name ?? kind.place) : `these ${count} ${kind.places}`}
            vendor={data.vendor}
            others={groups.filter((other) => other.id !== space.id && other.places.length > 0).map(spaceNamed)}
            asking={removingFrom === space.id}
            remove={() => actions.removeFrom(space.id)}
          />
        );
        return (
          <div key={space.id} role="group" aria-labelledby={`chosen-${space.id}`} className="flex flex-col gap-3 rounded-[14px] bg-muted p-3.5 sm:p-4">
            <div className="flex flex-wrap items-baseline gap-x-2">
              <h3 id={`chosen-${space.id}`} className="text-base font-semibold">In {here}</h3>
              {count > 0 && <span className="text-sm text-muted-foreground">{count} {count === 1 ? kind.place : kind.places}</span>}
            </div>
            {count > 0 && (
              <ul className="flex flex-col gap-1.5">
                {space.places.map((place) => <ChosenRow key={place.id} name={place.name ?? kind.place} space={here} remove={actions && (() => actions.removePlace(place.id))} />)}
              </ul>
            )}
            {usable ? (
              <ChooseFrom
                space={space}
                account={data}
                kind={kind}
                open={landed && choose === space.id}
                requested={requested}
                trip={trip(space.id)}
                actions={actions && { ...actions.parts, ...actions.choosing(space.id) }}
                beside={removeFrom}
              />
            ) : removeFrom}
          </div>
        );
      })}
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
    <li className="flex flex-col gap-2 rounded-xl bg-card py-1.5 pr-1.5 pl-3.5">
      <div className="flex min-h-8 items-center gap-3">
        <span className="min-w-0 flex-1 text-base [overflow-wrap:anywhere]">{name}</span>
        {remove && !asking && <Button variant="outline" size="sm" aria-label={`Remove ${name} from ${space}`} onClick={() => setAsking(true)}>Remove</Button>}
      </div>
      {remove && asking && (
        <div role="group" aria-label={`Remove ${name} from ${space}?`} className="mr-0.5 mb-1.5 flex flex-col gap-2 rounded-lg bg-muted p-3 text-sm">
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

/** Stops reading what you chose in a space, such as its repositories, which asks first, in place, and says the account stays connected. */
function RemoveFrom({ space, what, vendor, others, asking: initial, remove }: {
  space: string;
  /** What it stops reading: one by name, or "these 2 repositories". */
  what: string;
  vendor: string;
  /** The other spaces it's used in. */
  others: string[];
  asking: boolean;
  remove: () => Promise<string | undefined>;
}) {
  const [asking, setAsking] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const opener = useRef<HTMLButtonElement>(null);
  if (!asking) {
    return (
      <button ref={opener} type="button" className={cn(inlineLink, 'w-fit text-sm')} onClick={() => { setProblem(undefined); setAsking(true); }}>
        Remove from {space}
      </button>
    );
  }
  return (
    <div role="group" aria-label={`Remove from ${space}?`} className="flex basis-full flex-col gap-2 rounded-lg bg-card p-3 text-sm">
      <p className="text-pretty">Homing stops reading {what} in {space}. {vendor} stays connected{others.length ? `, and in use in ${listed(others)}` : ''}.</p>
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" size="sm" disabled={busy} autoFocus onClick={() => {
          setAsking(false);
          requestAnimationFrame(() => opener.current?.focus());
        }}>Keep it</Button>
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
  );
}

/** Asks which one space something is for, as a short list of your spaces, each a button. */
function ChooseSpace({ spaces, leaveOut, question, onChoose, cancel }: { spaces: SpaceSummary[]; leaveOut: string[]; question: string; onChoose: (space: string) => void; cancel: () => void }) {
  const [chosen, setChosen] = useState<string[]>([]);
  return (
    <div role="group" aria-label={question} className="flex flex-col gap-3 rounded-[14px] bg-muted p-3.5 sm:p-4">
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
function UsedIn({ data, spaces, actions, className }: { data: ConnectionPageData; spaces: SpaceSummary[]; actions?: ConnectionPageActions; className?: string }) {
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const opener = useRef<HTMLButtonElement>(null);
  const byId = new Map(spaces.map((space) => [space.id, space]));
  const what = (space: ConnectionPageData['spaces'][number]) => {
    // An account with places of more than one kind says which it is used for there; a service, where the space sits.
    if (data.provider === 'microsoft' || data.provider === 'google') {
      const said = listed([...new Set(space.places.map((place) => kindSaid[place.kind] ?? place.kind))]);
      return said[0].toUpperCase() + said.slice(1);
    }
    const above = byId.get(byId.get(space.id)?.parentId ?? '');
    return above ? `In ${spaceNamed(above)}` : undefined;
  };
  return (
    <Card id="group-used-in" title="Used in" fold={listed(data.spaces.map(spaceNamed))} side className={className}>
      <ul className="flex flex-col gap-1">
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
      {actions && (adding ? (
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
    </Card>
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

/** Signing in again, which for a service says where you'll sign in first, with any buttons beside it. */
function SignInAgainButton({ server, signInAgain, children }: { server: string; signInAgain: () => ReturnType<SignInAgain>; children?: ReactNode }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const [signIn, setSignIn] = useState<ServiceSignIn>();
  if (signIn) return <SignInAt signIn={signIn} server={server} cancel={() => setSignIn(undefined)} />;
  return (
    <div className="flex flex-col items-start gap-2">
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" size="sm" disabled={busy} onClick={async () => {
          setBusy(true);
          setProblem(undefined);
          const answer = await signInAgain();
          if (!answer) return;
          setBusy(false);
          if ('problem' in answer) setProblem(answer.problem);
          else setSignIn(answer.signIn);
        }}>Sign in again</Button>
        {children}
      </div>
      {problem && <FieldError>{problem}</FieldError>}
    </div>
  );
}

/** Your name for a service, changed in place under the line Rename ends. */
function Rename({ name, rename, close }: { name: string; rename: ConnectionPageActions['rename']; close: () => void }) {
  const [typed, setTyped] = useState(name);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<{ field?: string; message: string }>();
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
function Disconnect({ data, disconnect, asking: initial, className }: { data: ConnectionPageData; disconnect?: ConnectionPageActions['disconnect']; asking: boolean; className?: string }) {
  const [asking, setAsking] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const opener = useRef<HTMLButtonElement>(null);
  const where = data.spaces.map(spaceNamed);
  return (
    <Card id="group-disconnect" title="Disconnect" fold="" side open={initial} className={className}>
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
    </Card>
  );
}
