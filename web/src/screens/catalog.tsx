import { useState } from 'react';
import { Check, ChevronLeft, Plug, Search } from 'lucide-react';
import { cn } from 'cn';
import { focusRing } from '@/components/screen';
import { ServiceMark } from '@/components/service-mark';
import { Button, buttonVariants } from '@/components/ui/button';
import { FieldError } from '@/components/ui/field';
import type { CatalogData, CatalogEntry, ListedYours } from '@/lib/catalog';
import { listed, nameOf, spaceNamed } from '@/lib/connections';
import { Link } from '@/lib/router';
import { Tile, tiles } from '@/screens/your-connections';

const deploymentGuide = 'https://github.com/MaxJohnsen/homing/blob/main/docs/deployment.md';

/** The space you started in, when you came from its Connections. */
export type StartedIn = { id: string; name: string; personal: boolean; private: boolean };

/**
 * Add a connection: the services this Homing can connect, as tiles grouped by kind, each with a line
 * on what's there, or that you have it already. A field searches them, and a row of kinds narrows
 * them. Started from a space, yours that aren't used there yet come first, to use there without
 * signing in again. Any other service is connected by the address of its MCP server, last.
 */
export function Catalog({ data, space, use, search: initial }: {
  data: CatalogData;
  space?: StartedIn;
  /** Uses one of yours in the space you started in, or says why not. */
  use?: (connection: ListedYours) => Promise<string | undefined>;
  /** A search and kind to start with. */
  search?: { words?: string; kind?: string };
}) {
  const [words, setWords] = useState(initial?.words ?? '');
  const [kind, setKind] = useState(initial?.kind ?? '');
  const query = words.trim().toLowerCase();
  const inSpace = space ? `?space=${space.id}` : '';
  const matching = data.entries.filter((entry) => (!kind || entry.kind === kind) && (!query || [entry.name, entry.what].some((said) => said.toLowerCase().includes(query))));
  const groups = data.kinds.map((one) => ({ ...one, entries: matching.filter((entry) => entry.kind === one.id) })).filter((group) => group.entries.length > 0);
  // Yours not used in the space yet, each with the service it's under, if any.
  const yours = space
    ? [...data.entries.flatMap((entry) => entry.yours.map((one) => ({ one, entry }))), ...data.others.map((one) => ({ one, entry: undefined }))].filter(({ one }) => one.used === false)
    : [];
  const here = space ? spaceNamed(space) : undefined;

  return (
    <>
      <header className="flex flex-col gap-4">
        <Link href={space ? `/spaces/${space.id}/connections` : '/connections'} className={cn('-ml-1 flex w-fit items-center gap-1 rounded-sm px-1 text-sm font-semibold text-muted-foreground hover:text-foreground', focusRing)}>
          <ChevronLeft aria-hidden="true" className="size-4" />{space ? (space.personal ? 'Your personal space' : space.name) : 'Connections'}
        </Link>
        <div className="flex flex-col gap-2">
          <h1 className="text-[34px] leading-[1.1] font-semibold tracking-[-0.02em]">Add a connection</h1>
          <p className="max-w-[65ch] text-base text-muted-foreground">
            Choose what Homing should reach for you{here ? ` in ${here}` : ''}. You sign in on the service’s own page, and what you connect is yours alone.
          </p>
        </div>
      </header>

      {space && yours.length > 0 && (
        <section aria-labelledby="yours-already" className="flex flex-col gap-3">
          <div className="flex flex-col gap-1">
            <h2 id="yours-already" className="text-lg leading-snug font-semibold tracking-[-0.01em]">Yours already</h2>
            <p className="max-w-[65ch] text-sm text-muted-foreground">Use one you have in {here} too, without signing in again.</p>
          </div>
          <ul className="flex flex-col gap-2">
            {yours.map(({ one, entry }) => <YoursRow key={one.id} one={one} entry={entry} space={space} use={use} />)}
          </ul>
        </section>
      )}

      <div className="flex flex-col gap-8">
        <div className="flex min-w-0 flex-col gap-3">
          <div role="search" className="relative w-full sm:max-w-md">
            <Search aria-hidden="true" className="pointer-events-none absolute top-1/2 left-4 size-[18px] -translate-y-1/2 text-muted-foreground" />
            <input
              type="search"
              aria-label="Search the services"
              placeholder={`Search ${data.entries.length} services`}
              value={words}
              onChange={(event) => setWords(event.target.value)}
              className={cn('h-11 w-full rounded-full bg-card pr-4 pl-11 text-base outline-none placeholder:text-muted-foreground', focusRing)}
            />
          </div>
          {data.kinds.length > 1 && (
            <div role="group" aria-label="Kinds" className="-mx-4 flex gap-1.5 overflow-x-auto px-4 pb-1 sm:mx-0 sm:flex-wrap sm:overflow-visible sm:px-0 sm:pb-0">
              {[{ id: '', name: 'All' }, ...data.kinds].map((one) => (
                <button
                  key={one.id}
                  type="button"
                  aria-pressed={kind === one.id}
                  onClick={() => setKind(one.id)}
                  className={cn('shrink-0 rounded-full px-3.5 py-1.5 text-sm font-semibold whitespace-nowrap transition-colors', focusRing, kind === one.id ? 'bg-accent text-primary-ink' : 'bg-muted text-muted-foreground hover:text-foreground')}
                >
                  {one.name}
                </button>
              ))}
            </div>
          )}
        </div>

        {groups.map((group) => (
          <section key={group.id} aria-labelledby={`kind-${group.id}`} className="flex flex-col gap-3">
            <h2 id={`kind-${group.id}`} className="text-lg leading-snug font-semibold tracking-[-0.01em]">{group.name}</h2>
            <ul className={tiles}>
              {group.entries.map((entry) => (
                <li key={entry.id} className="min-w-0">
                  <Tile href={`/connections/add/${entry.id}${inSpace}`} mark={<ServiceMark provider={entry.connector} mark={entry.mark} name={entry.name} />} name={entry.name} line={<Yours entry={entry} />} />
                </li>
              ))}
            </ul>
          </section>
        ))}

        {matching.length === 0 && (
          <p role="status" className="max-w-[65ch] text-base">
            Nothing here matches{query ? ` “${words.trim()}”` : ''}. If it has an MCP server of its own, connect it by its address.
          </p>
        )}

        {data.notSetUp.length > 0 && (
          <p className="max-w-[65ch] text-sm text-muted-foreground">
            {listed(data.notSetUp)} show here once this Homing is set up for them.{' '}
            <a href={deploymentGuide} target="_blank" rel="noreferrer" className={cn('rounded-sm font-semibold text-primary-ink hover:underline', focusRing)}>How to set them up</a>
          </p>
        )}

        <section aria-labelledby="not-listed" className="flex flex-col gap-3 rounded-[18px] bg-muted p-4 sm:flex-row sm:items-center sm:gap-6 sm:p-5">
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <h2 id="not-listed" className="text-base font-semibold">Not listed?</h2>
            <p className="max-w-[65ch] text-sm text-pretty text-muted-foreground">
              Connect any service by the address of its MCP server. Whoever runs that server sees everything your assistant asks it through Homing, so connect only one you trust with that.
            </p>
          </div>
          <Link href={`/connections/add/address${inSpace}`} className={cn(buttonVariants({ variant: 'outline', size: 'sm' }), 'self-start sm:self-center')}>
            <Plug data-icon="inline-start" />Connect by its address
          </Link>
        </section>
      </div>
    </>
  );
}

/** A service's line: what's there, or that you have it already, and how many. */
function Yours({ entry }: { entry: CatalogEntry }) {
  if (entry.yours.length === 0) return <>{entry.what}</>;
  return (
    <span className="flex items-center gap-1 font-semibold text-primary-ink">
      <Check aria-hidden="true" className="size-3.5 shrink-0" />
      {entry.yours.length === 1 ? 'Connected' : `${entry.yours.length} connected`}
    </span>
  );
}

/**
 * One of yours not used in the space yet: its mark, its name and its service, and Use in Acme, which
 * needs no signing in. One whose places you choose, such as GitHub's repositories, opens its page to
 * choose them there.
 */
function YoursRow({ one, entry, space, use }: { one: ListedYours; entry?: CatalogEntry; space: StartedIn; use?: (connection: ListedYours) => Promise<string | undefined> }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const name = nameOf(one);
  const here = spaceNamed(space);
  const label = `Use in ${space.personal ? 'your personal space' : space.name}`;
  return (
    <li className="flex flex-col gap-2 rounded-[14px] bg-card px-3.5 py-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <ServiceMark provider={one.provider} mark={entry?.mark} name={entry?.name ?? name} />
        <span className="flex min-w-0 flex-1 basis-40 flex-col">
          <Link href={`/connections/${one.id}`} className={cn('w-fit max-w-full truncate rounded-sm text-base font-semibold hover:underline', focusRing)}>{name}</Link>
          <span className="truncate text-sm text-muted-foreground">{entry ? (name === entry.name ? entry.what : entry.name) : 'Service'}</span>
        </span>
        {entry?.chosen.length ? (
          <Link href={`/connections/${one.id}?choose=${space.id}`} className={cn(buttonVariants({ variant: 'outline', size: 'sm' }), 'ml-12 sm:ml-0')}>
            Add {entry.chosen[0].places} in {here}
          </Link>
        ) : (
          <Button variant="outline" size="sm" className="ml-12 sm:ml-0" disabled={busy || !use || one.needs === 'sign in'} onClick={async () => {
            if (!use) return;
            setBusy(true);
            const answer = await use(one);
            if (!answer) return;
            setBusy(false);
            setProblem(answer);
          }}>{label}</Button>
        )}
      </div>
      {problem && <FieldError>{problem}</FieldError>}
    </li>
  );
}
