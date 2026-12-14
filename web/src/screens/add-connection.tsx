import { useState, type FormEvent, type ReactNode } from 'react';
import { ArrowUpRight, ChevronRight, Lock, Plug } from 'lucide-react';
import { cn } from 'cn';
import { RadioCards } from '@/components/radio-cards';
import { focusRing, wrapsLabel } from '@/components/screen';
import { ServiceMark } from '@/components/service-mark';
import { Button, buttonVariants } from '@/components/ui/button';
import { Field, FieldError, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import type { CatalogEntry, ListedYours, StartStep } from '@/lib/catalog';
import { nameOf, spaceNamed, type ConnectionNotice, type ServiceSignIn } from '@/lib/connections';
import { Link } from '@/lib/router';
import type { StartedIn } from '@/screens/catalog';
import { Notice, notices, serviceNotices } from '@/screens/connection-parts';

/** Starts connecting, with what the page chose: a region, whether to let Homing act, another account, or an address and your name for it. */
export type Start = (body: Record<string, unknown>) => Promise<StartStep>;

/**
 * Connecting a service in Homing's list: a decision under its mark, "Connect Linear to Homing?", with
 * what your assistant can then do, where you'll sign in and through what, what the service asks of
 * you first, and "Only for me". Microsoft 365 asks what Homing may do there, and a service with
 * servers by region which is yours. Yours there already are listed first, since this connects
 * another. When the service's server names another sign-in page than Homing's list has, nothing
 * opens until you've seen it. Back from the service with nothing connected, a line at the top says why.
 */
export function AddConnection({ entry, space, notice, start, initial }: {
  entry: CatalogEntry;
  space?: StartedIn;
  notice?: ConnectionNotice;
  start?: Start;
  /** What starting came to, as a sample shows it. */
  initial?: StartStep;
}) {
  const regions = entry.servers.filter((server) => server.region);
  const [region, setRegion] = useState(regions[0]?.region?.id);
  const [act, setAct] = useState<'read' | 'act'>('read');
  const [busy, setBusy] = useState(false);
  const [step, setStep] = useState<StartStep | undefined>(initial);
  const service = entry.connector === 'service';
  const server = entry.servers.find((one) => !one.region || one.region.id === region) ?? entry.servers[0];
  const host = server?.server.split('/')[0];
  const inSpace = space ? `?space=${space.id}` : '';
  const shown = notice && ((service && serviceNotices[notice]) || notices(service ? entry.name : entry.vendor)[notice]);
  const another = entry.yours.length > 0;

  const go = async () => {
    if (!start) return;
    setBusy(true);
    setStep(undefined);
    const answer = await start({ entry: entry.id, ...(region && { region }), ...(act === 'act' && { act: true }), ...(service && another && { another: true }) });
    // On its way to the service's page, the page stays busy until it's gone.
    if ('going' in answer) return;
    setBusy(false);
    setStep(answer);
  };
  const moved = step && 'signIn' in step ? step.signIn : undefined;
  const problem = step && 'problem' in step ? step.problem.message : undefined;

  return (
    <Decision mark={<ServiceMark provider={entry.connector} mark={entry.mark} name={entry.name} size="lg" />} notice={shown && <Notice shown={shown} />}>
      <div className="flex flex-col gap-3">
        <h1 className="text-2xl font-semibold tracking-tight text-balance">Connect {entry.name} to Homing?</h1>
        <p className="text-base text-pretty">{whatThen(entry)}</p>
        {entry.note && <p className="text-base text-pretty">{entry.note}</p>}
      </div>
      {entry.connector === 'microsoft' && (
        <RadioCards
          label="What Homing may do there"
          surface="muted"
          value={act}
          onChange={setAct}
          disabled={busy}
          options={[
            { value: 'read', label: 'Only read my mail', detail: 'Homing reads your mail, and changes nothing.' },
            { value: 'act', label: 'Also act for me', detail: 'Homing may also read and change your calendar, organize your mail and write drafts, and send mail and invitations only after you approve each one.' },
          ]}
        />
      )}
      {regions.length > 0 && (
        <div className="flex flex-col gap-3">
          <p id="region" className="text-base font-semibold">Where is your {entry.name} hosted?</p>
          <RadioCards
            labelledBy="region"
            surface="muted"
            value={region}
            onChange={setRegion}
            disabled={busy}
            options={regions.map((one) => ({ value: one.region!.id, label: one.region!.name, detail: one.server.split('/')[0] }))}
          />
        </div>
      )}
      <div className="flex flex-col gap-2 rounded-xl bg-muted p-4">
        <p className="text-base text-pretty [overflow-wrap:anywhere]">{signInSaid(entry, server?.signIn)}</p>
        {service && host && <p className="text-sm text-pretty text-muted-foreground">Homing reaches {entry.name} through {entry.name}’s own server, at {host}. {entry.name} sees everything your assistant asks it there.</p>}
        {entry.connector === 'microsoft' && <p className="text-sm text-pretty text-muted-foreground">If your organization approves apps first, its IT admin may need to approve Homing.</p>}
      </div>
      <OnlyForMe space={space} />
      {another && <YoursThere entry={entry} />}
      {moved ? (
        <SignInElsewhere signIn={moved} said={`${entry.name}’s server now says you sign in at`} cancel={() => setStep(undefined)} />
      ) : (
        <Actions
          cancel={<Link href={`/connections/add${inSpace}`} className={cn(buttonVariants({ variant: 'outline', size: 'lg' }), 'h-11 text-base sm:px-5')}>Cancel</Link>}
          main={
            <Button size="lg" className={cn(wrapsLabel, 'min-h-11 text-base sm:px-5')} disabled={busy || !start} onClick={go}>
              Sign in at {service ? server?.signIn : entry.vendor}<ArrowUpRight data-icon="inline-end" />
            </Button>
          }
        />
      )}
      {busy && <p role="status" className="sr-only">Opening {service ? server?.signIn : `${entry.vendor}’s`} sign-in…</p>}
      {problem && <FieldError>{problem}</FieldError>}
      <p className="text-sm text-pretty text-muted-foreground">{nextSaid(entry, space)}</p>
    </Decision>
  );
}

/** What your assistant can then do there, as the decision says it. */
function whatThen(entry: CatalogEntry): string {
  if (entry.connector === 'microsoft') return 'Your assistant can then learn from your mailbox when you ask it to. Choose what Homing may do there.';
  if (entry.connector === 'slack') return 'Homing may then read your messages when your assistant asks, and posts nothing.';
  if (entry.chosen.length) return `Your assistant can then read the ${entry.chosen[0].places} you add, when it asks Homing to.`;
  if (entry.connector !== 'service') return `Your assistant can then use what ${entry.name} offers there.`;
  return `Your assistant can then use what ${entry.name} offers there${entry.does ? `, such as ${entry.does}` : ''}. Each thing it can do asks you first, in the conversation, until you let it run at once.`;
}

/** Where you'll sign in: a listed service's sign-in host, or a system's own page. */
function signInSaid(entry: CatalogEntry, host: string | undefined): ReactNode {
  if (entry.connector === 'service') {
    return <>You’ll sign in at <strong className="font-semibold">{host}</strong>, on {entry.name}’s own page. Homing never sees your password.</>;
  }
  const page = <strong className="font-semibold">{entry.vendor}’s own page</strong>;
  if (entry.connector === 'microsoft') return <>You’ll sign in on {page}, with a work or personal account. Homing never sees your password.</>;
  if (entry.connector === 'slack') return <>You’ll sign in on {page}, in the workspace this Homing’s Slack app is for. Homing never sees your password.</>;
  if (entry.chosen.length) return <>You’ll sign in on {page}, then add the {entry.chosen[0].places} Homing may read, each to the space it’s for. Homing never sees your password.</>;
  return <>You’ll sign in on {page}. Homing never sees your password.</>;
}

/** What comes after signing in: choosing the spaces, or for a service whose places you choose, choosing those. Started in a space, it's used there. */
function nextSaid(entry: CatalogEntry, space?: StartedIn): string {
  const here = space && spaceNamed(space);
  if (entry.chosen.length) return `Next, you add the ${entry.chosen[0].places} Homing may read${here ? ` in ${here}` : ''}.`;
  return here ? `It will be used in ${here}.` : 'Next, you choose the spaces to use it in.';
}

/** Yours at the service already, each opening its page, above saying this connects another. */
function YoursThere({ entry }: { entry: CatalogEntry }) {
  return (
    <div role="group" aria-labelledby="yours-there" className="flex flex-col gap-2">
      <p id="yours-there" className="text-base font-semibold">Yours already</p>
      <ul className="flex flex-col gap-1.5">
        {entry.yours.map((one) => (
          <li key={one.id}>
            <Link href={`/connections/${one.id}`} className={cn('flex min-h-11 items-center gap-3 rounded-lg bg-muted px-3 py-2 hover:bg-accent', focusRing)}>
              <span className="min-w-0 flex-1 truncate text-base">{nameOf(one)}</span>
              <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
            </Link>
          </li>
        ))}
      </ul>
      <p className="text-sm text-pretty text-muted-foreground">Signing in here connects another {entry.name} account.</p>
    </div>
  );
}

/**
 * Connecting any other service by the address of its MCP server and your name for it, only for you.
 * Whoever runs the server sees what your assistant asks it, which it says first. What Homing can't
 * connect is said under the fields before anything opens; then, before you go, where you'll sign
 * in. A server you have already offers yours, to use here or open, or to connect another account
 * there. An address in Homing's list opens that service instead.
 */
export function ConnectByAddress({ space, start, use, onListed, initial }: {
  space?: StartedIn;
  start?: Start;
  /** Uses one of yours in the space you started in, or says why not. */
  use?: (connection: ListedYours) => Promise<string | undefined>;
  /** Opens the service in Homing's list the address is. */
  onListed?: (entry: string) => void;
  /** What the fields hold, and what starting came to, as a sample shows it. */
  initial?: { address?: string; name?: string; step?: StartStep };
}) {
  const [address, setAddress] = useState(initial?.address ?? '');
  const [name, setName] = useState(initial?.name ?? '');
  const [busy, setBusy] = useState(false);
  const [step, setStep] = useState<StartStep | undefined>(initial?.step);
  const inSpace = space ? `?space=${space.id}` : '';
  const ask = async (another = false) => {
    if (!start) return;
    setBusy(true);
    const answer = await start({ address, name, ...(another && { another: true }) });
    setBusy(false);
    if ('entry' in answer) return onListed?.(answer.entry.id);
    setStep(answer);
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void ask();
  };
  const problem = step && 'problem' in step ? step.problem : undefined;
  const signIn = step && 'signIn' in step ? step.signIn : undefined;
  const existing = step && 'existing' in step ? step.existing : undefined;
  const asked = Boolean(signIn || existing);
  const cancel = <Link href={`/connections/add${inSpace}`} className={cn(buttonVariants({ variant: 'outline', size: 'lg' }), 'h-11 text-base sm:px-5')}>Cancel</Link>;

  return (
    <Decision mark={<span aria-hidden="true" className="flex size-12 items-center justify-center rounded-[14px] bg-background"><Plug className="size-6 text-muted-foreground" /></span>}>
      <div className="flex flex-col gap-3">
        <h1 className="text-2xl font-semibold tracking-tight text-balance">Connect a service by its address</h1>
        <p className="text-base text-pretty">
          Connect any service that has an MCP server of its own, then sign in on its own page. Whoever runs that server sees everything your assistant asks it through Homing, so connect only one you trust with that.
        </p>
      </div>
      <form id="by-address" className="flex flex-col gap-4" onSubmit={submit} noValidate>
        <Field data-invalid={problem?.field === 'address' || undefined}>
          <FieldLabel htmlFor="service-address">Address of its MCP server</FieldLabel>
          <Input id="service-address" type="url" inputMode="url" autoComplete="off" spellCheck={false} className="h-11" value={address} maxLength={500} placeholder="https://mcp.example.com/mcp" onChange={(event) => setAddress(event.target.value)} aria-invalid={problem?.field === 'address' || undefined} disabled={busy || asked} />
          {problem?.field === 'address' && <FieldError>{problem.message}</FieldError>}
        </Field>
        <Field data-invalid={problem?.field === 'name' || undefined}>
          <FieldLabel htmlFor="service-name">Your name for it</FieldLabel>
          <Input id="service-name" autoComplete="off" className="h-11" value={name} maxLength={80} placeholder={space && !space.private ? `${space.name}’s wiki` : 'My team’s wiki'} onChange={(event) => setName(event.target.value)} aria-invalid={problem?.field === 'name' || undefined} disabled={busy || asked} />
          {problem?.field === 'name' && <FieldError>{problem.message}</FieldError>}
        </Field>
      </form>
      <OnlyForMe space={space} />
      {signIn ? (
        <SignInElsewhere signIn={signIn} said="You’ll sign in at" by={signIn.server ?? address} cancel={() => setStep(undefined)} />
      ) : existing ? (
        <Existing existing={existing} space={space} use={use} busy={busy} another={() => void ask(true)} cancel={() => setStep(undefined)} />
      ) : (
        <Actions
          cancel={cancel}
          main={<Button type="submit" form="by-address" size="lg" className="h-11 text-base sm:px-5" disabled={busy || !address.trim() || !name.trim() || !start}>Continue</Button>}
        />
      )}
      {problem && !problem.field && <FieldError>{problem.message}</FieldError>}
      {!asked && <p className="text-sm text-pretty text-muted-foreground">{space ? `It will be used in ${spaceNamed(space)}.` : 'Next, you choose the spaces to use it in.'}</p>}
    </Decision>
  );
}

/** Yours at a server you named already: each opens its page, or in a space is used there; or another account there. */
function Existing({ existing, space, use, busy, another, cancel }: {
  existing: { id: string; name: string | null; address: string }[];
  space?: StartedIn;
  use?: (connection: ListedYours) => Promise<string | undefined>;
  busy: boolean;
  another: () => void;
  cancel: () => void;
}) {
  const [problem, setProblem] = useState<string>();
  const [using, setUsing] = useState(false);
  const first = existing[0];
  return (
    <div role="group" aria-label="Connected already" className="flex flex-col gap-3 rounded-xl bg-muted p-4">
      <p className="text-base text-pretty [overflow-wrap:anywhere]">
        {existing.length === 1
          ? `You connected ${first.name ?? 'a service'} through its MCP server at ${first.address} already.`
          : `You connected ${existing.length} services through the MCP server at ${first.address} already.`}
        {space ? ` Use ${existing.length === 1 ? 'it' : 'one'} in ${spaceNamed(space)} too, without signing in again, or connect another account there.` : ' Open yours, or connect another account there.'}
      </p>
      <ul className="flex flex-col gap-1.5">
        {existing.map((one) => (
          <li key={one.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg bg-card py-1.5 pr-1.5 pl-3">
            <Link href={`/connections/${one.id}`} className={cn('min-w-0 flex-1 truncate rounded-sm text-base font-semibold hover:underline', focusRing)}>{one.name ?? one.address}</Link>
            {space && use && (
              <Button size="sm" className={cn(wrapsLabel, 'min-h-8 py-1')} disabled={busy || using} onClick={async () => {
                setUsing(true);
                const answer = await use({ id: one.id, provider: 'service', name: one.name, address: one.address, needs: null, used: false });
                if (!answer) return;
                setUsing(false);
                setProblem(answer);
              }}>Use in {spaceNamed(space)}</Button>
            )}
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" size="sm" disabled={busy || using} onClick={cancel}>Cancel</Button>
        <Button variant="outline" size="sm" disabled={busy || using} onClick={another}>Connect another account there</Button>
      </div>
      {problem && <FieldError>{problem}</FieldError>}
    </div>
  );
}

/**
 * Where you'll sign in, said before you go: for an address, the page its server names, and for a
 * listed service whose server names another page than Homing's list has, that one. Nothing opens
 * until you choose to sign in there.
 */
function SignInElsewhere({ signIn, said, by, cancel }: { signIn: ServiceSignIn; said: string; by?: string; cancel: () => void }) {
  const [going, setGoing] = useState(false);
  return (
    <div role="group" aria-label={`Sign in at ${signIn.at}`} className="flex flex-col gap-4 rounded-xl bg-muted p-4">
      <p className="text-base text-pretty [overflow-wrap:anywhere]">
        {said} <strong className="font-semibold">{signIn.at}</strong>{by ? `, which ${by} names as its sign-in` : ''}.
      </p>
      <Actions
        cancel={<Button variant="outline" size="lg" className="h-11 text-base sm:px-5" disabled={going} onClick={cancel}>Cancel</Button>}
        main={
          <Button size="lg" className={cn(wrapsLabel, 'min-h-11 text-base sm:px-5')} disabled={going} autoFocus onClick={() => {
            setGoing(true);
            signIn.go();
          }}>Sign in at {signIn.at}<ArrowUpRight data-icon="inline-end" /></Button>
        }
      />
    </div>
  );
}

/** A decision page's column: the line said on coming back, then the card with the service's mark. */
export function Decision({ mark, notice, children }: { mark: ReactNode; notice?: ReactNode; children: ReactNode }) {
  return (
    <div className="mx-auto flex w-full max-w-xl flex-col gap-4">
      {notice}
      <div className="flex flex-col gap-6 rounded-2xl bg-card p-6 sm:p-8">
        {mark}
        {children}
      </div>
    </div>
  );
}

/** Cancel and the main action: side by side at the end, and on a phone the width of the page, the main action on top. */
export function Actions({ cancel, main }: { cancel: ReactNode; main: ReactNode }) {
  return (
    <div className="flex flex-col-reverse gap-2 sm:flex-row sm:flex-wrap sm:justify-end [&>*]:w-full sm:[&>*]:w-auto">
      {cancel}
      {main}
    </div>
  );
}

/** "Only for me", in the private tint: who can't see it, everyone you share a space with, or everyone in the space it's for. */
export function OnlyForMe({ space, spaces }: { space?: StartedIn; /** The shared spaces it's used in, by name. */ spaces?: string }) {
  const nobody = spaces
    ? `Nobody in ${spaces} can see it, what Homing reads from it, or that it’s connected.`
    : space && !space.private
      ? `Nobody else in ${space.name} can see it, what Homing reads from it, or that it’s connected.`
      : 'Nobody you share a space with can see it, what Homing reads from it, or that it’s connected.';
  return (
    <div className="flex gap-3 rounded-xl bg-private/40 px-4 py-3">
      <Lock aria-hidden="true" className="mt-1 size-4 shrink-0 text-private-foreground" />
      <div className="flex flex-col gap-0.5">
        <span className="text-base font-semibold">Only for me</span>
        <span className="text-sm text-pretty text-muted-foreground">{nobody}</span>
      </div>
    </div>
  );
}
