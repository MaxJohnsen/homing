import { useState } from 'react';
import { Plus, Search } from 'lucide-react';
import { cn } from 'cn';
import { OnlyYou } from '@/components/only-you';
import { focusRing } from '@/components/screen';
import { ServiceMark } from '@/components/service-mark';
import { buttonVariants } from '@/components/ui/button';
import { listed, markedAs, nameOf, type SpaceConnectionsData } from '@/lib/connections';
import { Link } from '@/lib/router';
import type { SpaceData } from '@/lib/spaces';
import { inlineLink } from '@/screens/connection-parts';
import { NeedsYouRow, Tile, tiles, type SignInAgain } from '@/screens/your-connections';

/** With more than this many, a filter by name helps find one. */
const many = 12;

type Row = SpaceConnectionsData['connections'][number];

/**
 * A space's Connections: the short list of yours that Homing reaches when your assistant works there,
 * each with what of it is used there, opening the connection's page, those that need you first.
 * Nobody else in the space sees them, or that they're there. Use a connection here opens the list of
 * services with this space chosen, and Connections is where you look after them all.
 */
export function Connections({ space, data, notice, signInAgain, filter: initial = '' }: {
  space: SpaceData;
  data: SpaceConnectionsData;
  /** What was said on coming back, such as that Linear is connected and used here. */
  notice?: string;
  signInAgain?: SignInAgain;
  /** A filter by name to start with. */
  filter?: string;
}) {
  const [filter, setFilter] = useState(initial);
  const here = space.personal ? 'your personal space' : space.name;
  const { connections } = data;
  const needing = connections.filter((connection) => connection.needs);
  const rest = connections.filter((connection) => !connection.needs);
  const words = filter.trim().toLowerCase();
  const shown = words ? rest.filter((connection) => [nameOf(connection), lineOf(connection)].some((said) => said.toLowerCase().includes(words))) : rest;
  const use = (
    <Link href={`/connections/add?space=${space.id}`} className={cn(buttonVariants({ variant: connections.length ? 'outline' : 'default' }), 'h-11 w-full text-base sm:h-9 sm:w-auto sm:text-sm')}>
      <Plus data-icon="inline-start" />Use a connection here
    </Link>
  );
  const others = space.private ? '' : ` Others in ${space.name} don’t see ${connections.length === 1 ? 'it, or that it’s here' : 'them, or that they’re here'}.`;

  return (
    <div className="flex flex-col gap-6">
      <header className="grid gap-x-6 gap-y-3 sm:grid-cols-[minmax(0,1fr)_auto]">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <h2 className="text-lg leading-snug font-semibold tracking-[-0.01em]">Yours in {here}</h2>
          <OnlyYou />
        </div>
        <div className="order-3 sm:order-none sm:row-span-2 sm:self-start">{use}</div>
        <p className="order-2 max-w-[65ch] text-sm text-pretty text-muted-foreground sm:order-none">
          {connections.length === 0
            ? `Nothing of yours is used in ${here} yet. Use a connection here, such as your work mailbox, and your assistant can reach it when it works in ${here}.${space.private ? '' : ` Others in ${space.name} don’t see it, or that it’s here.`}`
            : connections.length === 1
              ? `The one of your connections that Homing reaches when your assistant works in ${here}.${others}`
              : `The ${connections.length} of your connections that Homing reaches when your assistant works in ${here}.${others}`}
        </p>
      </header>
      {notice && <p role="status" className="text-base">{notice}</p>}
      {needing.length > 0 && (
        <ul aria-label="Need you" className="flex flex-col gap-2">
          {needing.map((connection) => <NeedsYouRow key={connection.id} connection={connection} signInAgain={signInAgain} />)}
        </ul>
      )}
      {rest.length > many && (
        <div role="search" className="relative w-full sm:max-w-md">
          <Search aria-hidden="true" className="pointer-events-none absolute top-1/2 left-4 size-[18px] -translate-y-1/2 text-muted-foreground" />
          <input
            type="search"
            aria-label={`Find one of yours in ${here}`}
            placeholder="Filter by name"
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
            className={cn('h-11 w-full rounded-full bg-muted pr-4 pl-11 text-base outline-none placeholder:text-muted-foreground', focusRing)}
          />
        </div>
      )}
      {shown.length > 0 && (
        <ul className={tiles}>
          {shown.map((connection) => (
            <li key={connection.id} className="min-w-0">
              <Tile href={`/connections/${connection.id}`} mark={<ServiceMark provider={connection.provider} mark={connection.entry?.mark} name={markedAs(connection)} />} name={nameOf(connection)} line={lineOf(connection)} />
            </li>
          ))}
        </ul>
      )}
      {words && shown.length === 0 && <p role="status" className="text-base">None of yours here has “{filter.trim()}” in its name.</p>}
      {connections.length > 0 && (
        <p className="text-sm text-muted-foreground">
          You look after all your connections, in every space, under <Link href="/connections" className={inlineLink}>Connections</Link>.
        </p>
      )}
    </div>
  );
}

/**
 * What of a connection is used in the space, as its row says it: "Microsoft 365 mailbox and
 * calendar", "GitHub, 5 repositories", or for a service, the service, or its line in Homing's list
 * where it goes by the service's own name.
 */
export function lineOf(connection: Row): string {
  const service = connection.entry?.name ?? (connection.provider === 'service' ? 'Service' : connection.service);
  const chosen = connection.chosen[0];
  if (chosen) {
    const count = connection.places.filter((place) => place.kind === chosen.kind).length;
    return `${service}, ${count} ${count === 1 ? chosen.place : chosen.places}`;
  }
  if (connection.provider === 'service') return nameOf(connection) === service && connection.what ? connection.what : service;
  if (connection.provider === 'microsoft' || connection.provider === 'google') return `${service} ${listed([...new Set(connection.places.map((place) => place.kind))])}`;
  return service;
}
