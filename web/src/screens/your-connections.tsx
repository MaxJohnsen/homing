import { useState, type ReactNode } from 'react';
import { Plus, Search } from 'lucide-react';
import { cn } from 'cn';
import { OnlyYou } from '@/components/only-you';
import { focusRing } from '@/components/screen';
import { ServiceMark } from '@/components/service-mark';
import { Button, buttonVariants } from '@/components/ui/button';
import { FieldError } from '@/components/ui/field';
import { listed, markedAs, nameOf, needsSaid, serviceOf, spaceNamed, type ConnectionNotice, type ListedData, type ServiceSignIn, type YourConnectionsData, type YoursData } from '@/lib/connections';
import { Link } from '@/lib/router';
import { Notice, notices, SignInAt } from '@/screens/connection-parts';

/** Signing in to one of your connections again, or letting Homing act with it: gone to the system's page, where you'll sign in first, or why not. */
export type SignInAgain = (connection: string, act: boolean) => Promise<{ signIn: ServiceSignIn } | { problem: string } | undefined>;

/** With more than this many, Connections groups them by kind, and a search and filters help find one. */
const many = 12;

/** How many services someone with nothing connected is offered first. */
const startsShown = 6;

/**
 * Connections: everything Homing reaches for you, such as your work mailbox or your team's issues.
 * It's yours alone, so nobody you share a space with sees them, or that they're there. What needs you
 * comes first, each with its one action. Past twelve, they're grouped by kind, with a search over
 * their names, services and spaces, and filters offering only the spaces and kinds you have. With
 * none, it offers the services to start with.
 */
export function YourConnections({ data, listing, notice, signInAgain, search: initial }: {
  data: YourConnectionsData;
  /** Homing's list, for the kinds' names and order, and for where to start. */
  listing?: ListedData;
  notice?: ConnectionNotice;
  signInAgain?: SignInAgain;
  /** A search and filters to start with. */
  search?: { words?: string; space?: string; kind?: string };
}) {
  const [words, setWords] = useState(initial?.words ?? '');
  const [space, setSpace] = useState(initial?.space ?? '');
  const [kind, setKind] = useState(initial?.kind ?? '');
  const { connections } = data;
  // Only a sign-in Homing couldn't match to one of yours lands here, so it can't name the service.
  const shown = notice === 'expired' ? notices('')[notice] : undefined;
  if (connections.length === 0) {
    const starts = (listing?.starts ?? []).map((id) => listing?.entries.find((entry) => entry.id === id)).filter((entry) => entry !== undefined).slice(0, startsShown);
    return (
      <>
        <Header meta="Nothing is connected yet. Connect what you work in, such as your mailbox or your team’s issues, and your assistant can reach it through Homing. What you connect is yours alone: nobody you share a space with sees it, or that it’s there." />
        {shown && <Notice shown={shown} />}
        {listing && (
          <section aria-labelledby="starts" className="flex flex-col gap-3">
            <h2 id="starts" className="text-lg leading-snug font-semibold tracking-[-0.01em]">Start with one of these</h2>
            <ul className={tiles}>
              {starts.map((entry) => (
                <li key={entry.id} className="min-w-0">
                  <Tile href={`/connections/add/${entry.id}`} mark={<ServiceMark provider={entry.connector} mark={entry.mark} name={entry.name} />} name={entry.name} line={entry.what} />
                </li>
              ))}
            </ul>
            <Link href="/connections/add" className={cn(buttonVariants({ size: 'lg' }), 'mt-3 h-11 w-full text-base sm:w-fit sm:px-5')}>
              See all {listing.entries.length} services
            </Link>
          </section>
        )}
      </>
    );
  }

  const needing = connections.filter((connection) => connection.needs);
  const crowded = connections.length > many;
  const query = words.trim().toLowerCase();
  const matching = connections.filter((connection) =>
    (!space || connection.places.some((place) => place.space.id === space))
    && (!kind || kindOf(connection, listing) === kind)
    && (!query || [nameOf(connection), serviceOf(connection), ...connection.places.map((place) => spaceNamed(place.space))].some((said) => said.toLowerCase().includes(query))),
  );
  // Only the spaces and kinds you have, in the order the sidebar and Homing's list have them.
  const spaces = [...new Map(connections.flatMap((connection) => connection.places.map((place) => [place.space.id, place.space] as const))).values()]
    .sort((a, b) => Number(b.personal) - Number(a.personal) || a.name.localeCompare(b.name));
  const groups = kindsOf(listing).map((one) => ({ ...one, connections: matching.filter((connection) => kindOf(connection, listing) === one.id) })).filter((group) => group.connections.length > 0);
  const kinds = kindsOf(listing).filter((one) => connections.some((connection) => kindOf(connection, listing) === one.id));
  const narrowed = Boolean(query || space || kind);
  return (
    <>
      <Header meta="What Homing reaches for you, such as your work mailbox or your team’s issues. They’re yours alone: nobody you share a space with sees them, or that they’re there." add />
      {shown && <Notice shown={shown} />}
      {needing.length > 0 && (
        <section aria-labelledby="needs-you" className="-mt-2 flex flex-col gap-3">
          <h2 id="needs-you" className="text-lg leading-snug font-semibold tracking-[-0.01em]">{needing.length === 1 ? '1 needs you' : `${needing.length} need you`}</h2>
          <ul className="flex flex-col gap-2">
            {needing.map((connection) => <NeedsYouRow key={connection.id} connection={connection} signInAgain={signInAgain} />)}
          </ul>
        </section>
      )}
      {crowded ? (
        <div className="flex flex-col gap-8">
          <div role="search" className="flex flex-wrap items-center gap-x-4 gap-y-3">
            <div className="relative w-full sm:w-auto sm:max-w-md sm:min-w-64 sm:flex-1">
              <Search aria-hidden="true" className="pointer-events-none absolute top-1/2 left-4 size-[18px] -translate-y-1/2 text-muted-foreground" />
              <input
                type="search"
                aria-label="Search your connections"
                placeholder={`Search your ${connections.length} connections`}
                value={words}
                onChange={(event) => setWords(event.target.value)}
                className={cn('h-11 w-full rounded-full bg-muted pr-4 pl-11 text-base outline-none placeholder:text-muted-foreground', focusRing)}
              />
            </div>
            <Filter label="Used in" value={space} options={[{ value: '', label: 'All spaces' }, ...spaces.map((one) => ({ value: one.id, label: one.personal ? 'Your personal space' : one.name }))]} onChange={setSpace} />
            {kinds.length > 1 && <Filter label="Kind" value={kind} options={[{ value: '', label: 'All kinds' }, ...kinds.map((one) => ({ value: one.id, label: one.name }))]} onChange={setKind} />}
          </div>
          {groups.map((group) => (
            <section key={group.id} aria-labelledby={`kind-${group.id}`} className="flex flex-col gap-3">
              <h2 id={`kind-${group.id}`} className="text-lg leading-snug font-semibold tracking-[-0.01em]">{group.name}</h2>
              <Tiles connections={group.connections} />
            </section>
          ))}
          {matching.length === 0 ? (
            <div className="flex flex-col items-start gap-3">
              <p className="text-base">{query ? `None of your connections matches “${words.trim()}”${space || kind ? ' with these filters' : ''}.` : 'None of your connections matches these filters.'}</p>
              <Button variant="outline" size="sm" onClick={() => { setWords(''); setSpace(''); setKind(''); }}>Clear</Button>
            </div>
          ) : (
            <p role="status" className="text-sm text-muted-foreground">
              {narrowed ? `Showing ${matching.length} of ${connections.length} connections.` : `Showing all ${connections.length} connections.`}
            </p>
          )}
        </div>
      ) : (
        <Tiles connections={connections} />
      )}
    </>
  );
}

/** A filter that offers only what you have, as wide as what it shows. */
function Filter({ label, value, options, onChange }: { label: string; value: string; options: { value: string; label: string }[]; onChange: (value: string) => void }) {
  return (
    <label className="flex items-center gap-2 text-sm text-muted-foreground">
      {label}
      <select
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className={cn('h-10 max-w-56 field-sizing-content rounded-full bg-muted pr-8 pl-4 text-sm font-semibold text-foreground', focusRing)}
      >
        {options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
      </select>
    </label>
  );
}

/** The page's title with "Only you", what it is, and Add a connection, its main action, which on a phone comes last. */
function Header({ meta, add = false }: { meta: string; add?: boolean }) {
  return (
    <header className="grid gap-x-6 gap-y-3 sm:grid-cols-[minmax(0,1fr)_auto]">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <h1 className="text-[34px] leading-[1.1] font-semibold tracking-[-0.02em]">Connections</h1>
        <OnlyYou />
      </div>
      {add && (
        <Link href="/connections/add" className={cn(buttonVariants({ size: 'lg' }), 'order-3 h-11 w-full text-base sm:order-none sm:w-auto sm:self-center sm:px-5')}>
          <Plus data-icon="inline-start" />Add a connection
        </Link>
      )}
      <p className="order-2 max-w-[65ch] text-base text-muted-foreground sm:order-none sm:col-span-2">{meta}</p>
    </header>
  );
}

/** Tiles fill the column, as many to a row as fit at 260 px or wider. */
export const tiles = 'grid grid-cols-[repeat(auto-fill,minmax(min(100%,260px),1fr))] gap-2';

function Tiles({ connections }: { connections: YourConnectionsData['connections'] }) {
  return (
    <ul className={tiles}>
      {connections.map((connection) => (
        <li key={connection.id} className="min-w-0">
          <Tile
            href={`/connections/${connection.id}`}
            mark={<ServiceMark provider={connection.provider} mark={connection.entry?.mark} name={markedAs(connection)} />}
            name={nameOf(connection)}
            line={whereUsed(connection)}
          />
        </li>
      ))}
    </ul>
  );
}

/** A connection, or a service to connect: its mark, its name and one line, opening its page. */
export function Tile({ href, mark, name, line }: { href: string; mark: ReactNode; name: string; line: ReactNode }) {
  return (
    <Link href={href} className={cn('flex min-h-16 items-center gap-3 rounded-[14px] bg-card px-3.5 py-3 transition-colors hover:bg-accent', focusRing)}>
      {mark}
      <span className="flex min-w-0 flex-col">
        <span className="truncate text-base font-semibold">{name}</span>
        <span className="truncate text-sm text-muted-foreground">{line}</span>
      </span>
    </Link>
  );
}

/** "Microsoft 365, in Acme and your personal space", or "In Acme" where the name says the service already. */
export function whereUsed(connection: YourConnectionsData['connections'][number]): string {
  const spaces = [...new Map(connection.places.map((place) => [place.space.id, spaceNamed(place.space)])).values()];
  const service = serviceOf(connection);
  const where = spaces.length ? `in ${listed(spaces)}` : 'not used in any space yet';
  return nameOf(connection) === service ? `${where[0].toUpperCase()}${where.slice(1)}` : `${service}, ${where}`;
}

/** Homing's kinds in order, with More, where anything Homing's list doesn't have goes, last. */
function kindsOf(listing: ListedData | undefined): { id: string; name: string }[] {
  const kinds = listing?.kinds ?? [];
  return kinds.some((one) => one.id === 'more') ? kinds : [...kinds, { id: 'more', name: 'More' }];
}

/** The kind a connection is grouped under: its own, or More when this Homing's list has no such kind. */
function kindOf(connection: YoursData, listing: ListedData | undefined): string {
  return listing?.kinds.some((one) => one.id === connection.kind) ? connection.kind : 'more';
}

/**
 * A connection that needs you: its mark and name, why in the destructive color, and its one action,
 * Sign in again, or Let Homing act for you. A service says where you'll sign in first.
 */
export function NeedsYouRow({ connection, signInAgain }: { connection: YoursData; signInAgain?: SignInAgain }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const [signIn, setSignIn] = useState<ServiceSignIn>();
  const acting = connection.needs === 'acting';
  const go = async () => {
    if (!signInAgain) return;
    setBusy(true);
    setProblem(undefined);
    const answer = await signInAgain(connection.id, acting);
    // On its way to the system's page, the row stays busy until it's gone.
    if (!answer) return;
    setBusy(false);
    if ('problem' in answer) setProblem(answer.problem);
    else setSignIn(answer.signIn);
  };
  return (
    <li className="flex flex-col gap-3 rounded-[14px] bg-card px-4 py-3.5">
      <div className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3.5 gap-y-2 sm:flex">
        <ServiceMark provider={connection.provider} mark={connection.entry?.mark} name={markedAs(connection)} />
        <div className="flex min-w-0 flex-col sm:flex-1">
          <Link href={`/connections/${connection.id}`} className={cn('w-fit max-w-full truncate rounded-sm text-base font-semibold hover:underline', focusRing)}>{nameOf(connection)}</Link>
          <span className="text-sm text-pretty text-destructive">{needsSaid(connection)}</span>
        </div>
        {!signIn && (
          <Button variant="outline" size="sm" className="col-start-2 justify-self-start" disabled={busy || !signInAgain} onClick={go}>
            {acting ? 'Let Homing act for you' : 'Sign in again'}
          </Button>
        )}
      </div>
      {signIn && <SignInAt signIn={signIn} server={connection.address} cancel={() => setSignIn(undefined)} />}
      {problem && <FieldError>{problem}</FieldError>}
    </li>
  );
}
