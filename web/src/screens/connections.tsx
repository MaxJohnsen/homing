import { Fragment, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { cn } from 'cn';
import { Lock } from 'lucide-react';
import { OnlyYou } from '@/components/only-you';
import { MicrosoftLogo } from '@/components/provider-logos';
import { dateOf, focusRing, Section, wrapsLabel } from '@/components/screen';
import { Button } from '@/components/ui/button';
import { Field, FieldError, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import type { AccountConnectionData, ChoosingData, ConnectedAccountsData, ConnectionData, ConnectionNotice, ConnectorData, NeverReadEntry, NoSignature, PlaceData, PlaceToChooseData, SavedSignature, ServiceSignIn, ServiceStep, ServiceToolData, ServiceToolsData, SpaceConnectionsData, SuggestedSignature } from '@/lib/connections';
import { Link } from '@/lib/router';
import type { SpaceData } from '@/lib/spaces';
import { AskToLearn, ChooseFrom, DoneLately, inlineLink, moreAddress, NeverRead, ServiceMark, ServiceTools, Signature } from '@/screens/connection-parts';

/** What a space's Connections does. Each resolves to a message to show, or nothing when it worked. */
export interface ConnectionActions {
  /** Sends you to the service's page, such as Microsoft's, to sign in, or to sign in again for a connection of yours, or to let Homing act for you with it. */
  connect: (again?: string, act?: boolean, service?: string) => Promise<string | undefined>;
  /**
   * Asks to connect a service here: by the address of its MCP server and your name for it, which
   * comes to where you'll sign in, or the service of yours there already; one of yours added here
   * too; or signing in to one again. Or why not, and about which field.
   */
  service: (ask: { address: string; name: string } | { use: string } | { again: string }) => Promise<ServiceStep>;
  /** Stops using something of yours in this space. The account stays connected. */
  remove: (placeId: string) => Promise<string | undefined>;
  /** Adds a sender or a folder to what Homing never reads there, or takes one off. */
  neverRead: (placeId: string, change: 'add' | 'remove', entry: NeverReadEntry) => Promise<string | undefined>;
  /** A signature to suggest for a mailbox of yours, the one the emails you sent lately share, read now and never kept, or why there's none. */
  suggestSignature: (placeId: string) => Promise<SuggestedSignature | { none: NoSignature }>;
  /** Saves the signature Homing adds below what it writes in a mailbox of yours, or with none, takes it away. */
  signature: (placeId: string, saved: SavedSignature) => Promise<string | undefined>;
  /** What one of your services can do, as its MCP server lists it now, or why Homing couldn't ask it. */
  tools: (placeId: string) => Promise<ServiceToolsData>;
  /** Accepts tools that only read, allows one that changes something, or takes them back, each as it was shown, or says why not. */
  acceptTools: (placeId: string, tools: ServiceToolData[], runs: ServiceToolData['runs']) => Promise<string | undefined>;
  /** The places of a kind one of your accounts reaches, such as its repositories, by name, each saying whether it's in this space already, and whether there are more than Homing lists at once, or why the service couldn't list them. */
  toChoose: (connectionId: string, kind: string) => Promise<{ places: PlaceToChooseData[]; cut?: boolean } | { problem: string }>;
  /** Adds one of them to this space, only for you. */
  choose: (connectionId: string, kind: string, resource: string) => Promise<string | undefined>;
}

const deploymentGuide = 'https://github.com/MaxJohnsen/homing/blob/main/docs/deployment.md#microsoft-365';

/**
 * Said once, after coming back from the service's page, such as Microsoft's, which may be one whose
 * places you choose next, such as repositories, with where you let Homing reach more of them.
 */
const notices = (vendor: string, chosen?: string, more?: string): Record<ConnectionNotice, { text: ReactNode; problem: boolean }> => ({
  connected: { text: chosen ? `Connected. Only you see it. Now choose the ${chosen} Homing may read here.` : 'Connected. Only you see it.', problem: false },
  declined: {
    text: vendor === 'Slack'
      ? 'Nothing was connected, because Slack didn’t let Homing in. If your workspace approves apps first, ask its owners to approve Homing.'
      : vendor === 'Microsoft'
        ? 'Nothing was connected, because Microsoft didn’t let Homing in. If your organization approves apps first, ask its IT admin to approve Homing.'
        : `Nothing was connected, because ${vendor} didn’t let Homing in.`,
    problem: true,
  },
  'not-allowed': { text: 'Nothing changed, because Microsoft didn’t let Homing act for you. If your organization approves apps first, ask its IT admin to approve what Homing asks for.', problem: true },
  expired: { text: 'That sign-in expired, so nothing was connected. Try again.', problem: true },
  failed: { text: `${vendor} didn’t connect the account, so nothing changed. Try again, and if it keeps happening, tell whoever looks after Homing.`, problem: true },
  unreachable: { text: `Homing couldn’t reach ${vendor}, so nothing was connected. Try again in a moment.`, problem: true },
  'no-mailbox': { text: 'That account has no mailbox Homing can read, so nothing was connected. Sign in with the account you use for email.', problem: true },
  'another-account': { text: `You signed in with another ${vendor} account, so nothing changed. Sign in again with the account that needs you.`, problem: true },
  organization: { text: 'Slack installed Homing for a whole Enterprise organization, which Homing doesn’t take, so nothing was connected. Connect your account in one workspace.', problem: true },
  more: { text: `Back from ${vendor}. Choose the ${chosen} Homing may read here.`, problem: false },
  requested: {
    text: (
      <>
        {vendor} asked the organization’s owners to let Homing in, since one of them has to approve it first. Once they do, its {chosen} show here. Meanwhile, you can{' '}
        {more ? <a href={more} className={inlineLink}>let Homing into your own account’s {chosen}</a> : `let Homing into your own account’s ${chosen}`}.
      </>
    ),
    problem: false,
  },
});

/** What's said after coming back from a service's own page, where it differs from the rest: the service isn't Homing's to vouch for. */
const serviceNotices: Partial<Record<ConnectionNotice, { text: ReactNode; problem: boolean }>> = {
  connected: { text: 'Connected. Only you see it.', problem: false },
  declined: { text: 'Nothing was connected, because the service didn’t let Homing in.', problem: true },
  failed: { text: 'The service didn’t connect, so nothing changed. Try again, and if it keeps happening, check the address with whoever runs the service.', problem: true },
  unreachable: { text: 'Homing couldn’t reach the service, so nothing was connected. Try again in a moment.', problem: true },
};

/** Notices that open the places to choose, such as repositories, since choosing is what comes next. */
const choosingNext: (ConnectionNotice | undefined)[] = ['connected', 'more', 'requested'];

/**
 * A space's Connections: what Homing can reach for you there, such as your work mailbox, and
 * connecting it. What you connect is only yours, even in a space others share, so nobody else
 * sees it here, or that it's there.
 */
export function Connections({ space, data, notice, from, actions }: { space: SpaceData; data: SpaceConnectionsData; notice?: ConnectionNotice; from?: string; actions?: ConnectionActions }) {
  // Said in the words of the service the person went to, or when the browser didn't keep which, the one where you let Homing reach more, or Microsoft's.
  const went = data.connectors.find((connector) => connector.id === from) ?? (notice === 'more' || notice === 'requested' ? data.connectors.find((connector) => connector.chosen.some((kind) => kind.more)) : undefined);
  const reached = went?.chosen.find((kind) => kind.more);
  const shown = notice && ((from === 'service' && serviceNotices[notice]) || notices(went?.vendor ?? 'Microsoft', went?.chosen.length ? placesOf(went) : undefined, went && reached ? moreAddress(went.id, space, reached.kind) : undefined)[notice]);
  return (
    <div className="flex max-w-2xl flex-col gap-10">
      <Section
        title="Connections"
        description={space.private
          ? `What Homing can reach for you in ${space.personal ? 'your personal space' : space.name}, such as your mailbox. Only you see it.`
          : `What Homing can reach for you in ${space.name}, such as your work mailbox. What you connect is only yours: others in ${space.name} don’t see it, or that it’s there.`}
      >
        {shown && (shown.problem ? <FieldError className="text-base">{shown.text}</FieldError> : <p role="status" className="text-base">{shown.text}</p>)}
        {data.places.length > 0 && (
          <ul className="flex flex-col gap-2">
            {data.places.map((place, index) => {
              const first = data.places.findIndex((other) => other.connection.id === place.connection.id) === index;
              // Acting is offered once for each account: beside a place that lost it, or else under its first.
              const lost = data.places.some((other) => other.connection.id === place.connection.id && notAllowed(other));
              const offer = first && !lost && place.connection.acting === false && place.connection.status === 'connected';
              return <PlaceRow key={place.id} space={space} place={place} first={first} offer={offer} actions={actions} />;
            })}
          </ul>
        )}
      </Section>
      {data.connectors.map((connector) =>
        connector.id === 'microsoft' ? <Connect key={connector.id} space={space} first={!data.places.some((place) => place.kind === 'mailbox')} connect={actions?.connect} />
        : connector.id === 'slack' ? <ConnectSlack key={connector.id} space={space} connect={actions?.connect} />
        : connector.chosen.length > 0 && (
          <ChoosePlaces
            key={connector.id}
            space={space}
            connector={connector}
            accounts={data.choosing.filter((account) => account.connection.provider === connector.id)}
            open={choosingNext.includes(notice) && went?.id === connector.id}
            requested={notice === 'requested' && went?.id === connector.id}
            actions={actions}
          />
        ),
      )}
      {data.services && <AddService space={space} first={!data.places.some((place) => place.kind === 'service')} ask={actions?.service} />}
      {data.connectors.length === 0 && (!data.services || data.looksAfter) && <NotSetUp looksAfter={data.looksAfter} services={Boolean(data.services)} />}
    </div>
  );
}

/** A place the service doesn't let Homing use any more, such as a calendar once acting was withdrawn, while its account still works. */
const notAllowed = (place: PlaceData) => !place.allowed && place.connection.status === 'connected';

/**
 * A place of yours in the space, such as your mailbox or your calendar. The first of an account's
 * says what Homing may do with it, and one of them offers to let Homing act: one that lost it, beside
 * removing it, or else the first, with what that allows.
 */
function PlaceRow({ space, place, first, offer, actions }: { space: SpaceData; place: PlaceData; first: boolean; offer: boolean; actions?: ConnectionActions }) {
  const { connection } = place;
  const here = space.personal ? 'your personal space' : space.name;
  const [removing, setRemoving] = useState(false);
  const [problem, setProblem] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [signIn, setSignIn] = useState<ServiceSignIn>();
  const opener = useRef<HTMLButtonElement>(null);
  const run = async (action: () => Promise<string | undefined>) => {
    setBusy(true);
    const answer = await action();
    setBusy(false);
    setProblem(answer);
    return answer;
  };
  // A service says where you'll sign in before you go.
  const signInAgain = () => run(async () => {
    if (place.kind !== 'service') return actions?.connect(connection.id, false, connection.provider);
    const step = await actions?.service({ again: connection.id });
    if (step && 'signIn' in step) setSignIn(step.signIn);
    return step && 'problem' in step ? step.problem.message : undefined;
  });
  const elsewhere = listed(place.elsewhere.map((other) => (other.personal ? 'your personal space' : other.name)));
  return (
    <li className="flex flex-col gap-3 rounded-xl bg-card px-4 py-3">
      <div className="flex items-start gap-3">
        <span className="pt-1"><ServiceMark provider={connection.provider} /></span>
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="min-w-0 text-base font-semibold [overflow-wrap:anywhere]">{place.name ?? connection.address}</span>
            <OnlyYou />
          </div>
          <span className="text-sm text-pretty text-muted-foreground">
            {place.kind === 'service'
              ? `Service, through its MCP server at ${connection.address}. Connected on ${dateOf(connection.connectedAt)}.`
              : place.name
              ? `${connection.service} ${place.kind}, through your account ${connection.address}.${first ? mayDo(connection) : ''} Added on ${dateOf(place.addedAt)}.`
              : first ? `${whatItIs(place)} Connected on ${dateOf(connection.connectedAt)}.` : `${connection.service} ${place.kind}. Added on ${dateOf(place.addedAt)}.`}
            {place.reading && ` Your assistant has read it in order from ${dateOf(place.reading.began)} up to ${dateOf(place.reading.reached)}.`}
          </span>
        </div>
      </div>
      {offer && actions && (
        <div className="flex flex-col items-start gap-1.5">
          <Button variant="outline" size="sm" disabled={busy} onClick={() => run(() => actions.connect(connection.id, true))}>Let Homing act for you</Button>
          <p className="text-sm text-pretty text-muted-foreground">
            Homing may then search and read your calendar, organize your mail and write drafts, and send mail and invitations only after you approve each one.
          </p>
        </div>
      )}
      {place.kind === 'mailbox' && connection.status === 'connected' && <AskToLearn place={place} />}
      {place.kind === 'service' && connection.status === 'connected' && actions && <ServiceTools place={place} actions={actions} />}
      {place.neverRead && <NeverRead place={place} list={place.neverRead} change={actions?.neverRead} />}
      {/* Only once you let Homing act for you there, since before that it writes no mail there. */}
      {place.signature !== undefined && connection.status === 'connected' && connection.acting === true && <Signature place={place} actions={actions} />}
      {place.done && place.done.length > 0 && <DoneLately place={place} done={place.done} />}
      {connection.status === 'needs attention' && (
        <p className="text-sm text-destructive">{connection.vendor} stopped letting Homing in, so it isn’t used until you sign in again.</p>
      )}
      {notAllowed(place) && (
        <p className="text-sm text-destructive">Microsoft no longer lets Homing act for you, so it isn’t used until you allow it again.</p>
      )}
      {signIn && <SignInAt signIn={signIn} server={connection.address} cancel={() => setSignIn(undefined)} />}
      {actions && !removing && !signIn && (
        <div className="flex flex-wrap gap-2">
          {connection.status === 'needs attention' && (
            <Button variant="outline" size="sm" disabled={busy} onClick={signInAgain}>Sign in again</Button>
          )}
          {notAllowed(place) && (
            <Button variant="outline" size="sm" disabled={busy} onClick={() => run(() => actions.connect(connection.id, true))}>Let Homing act for you</Button>
          )}
          <Button ref={opener} variant="outline" size="sm" className={cn(wrapsLabel, 'min-h-8 py-1')} onClick={() => setRemoving(true)}>Remove from {here}</Button>
        </div>
      )}
      {actions && removing && (
        <div role="group" aria-label={`Remove from ${here}`} className="flex flex-col gap-3 rounded-lg bg-muted p-3">
          <p className="text-sm">
            Homing stops using the {place.kind} {place.name ?? `of ${connection.address}`} in {here}. The account stays connected{place.elsewhere.length > 0 && `, and in use in ${elsewhere},`} until you revoke it in{' '}
            <Link href="/account" className={cn('rounded-sm underline underline-offset-[3px]', focusRing)}>your account</Link>.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" size="sm" disabled={busy} autoFocus onClick={() => {
              setRemoving(false);
              requestAnimationFrame(() => opener.current?.focus());
            }}>Keep it</Button>
            <Button variant="destructive" size="sm" className={cn(wrapsLabel, 'min-h-8 py-1')} disabled={busy} onClick={() => run(() => actions.remove(place.id))}>Remove from {here}</Button>
          </div>
        </div>
      )}
      {problem && <FieldError>{problem}</FieldError>}
    </li>
  );
}

/** "Microsoft 365 mailbox. Homing may read mail.", with everything Homing may do with the account. */
function whatItIs(place: PlaceData): string {
  return `${place.connection.service} ${place.kind}.${mayDo(place.connection)}`;
}

/** " Homing may read mail.", with everything Homing may do with the account, or nothing when there's nothing to say. */
function mayDo({ can }: ConnectionData): string {
  // What Homing may do has "and" in it, so the last joins with a comma too.
  const may = can.length > 2 ? `${can.slice(0, -1).join(', ')}, and ${can.at(-1)}` : listed(can);
  return can.length ? ` Homing may ${may}.` : '';
}

/** "Acme", "Acme and Beta", "Acme, Beta and your personal space". */
function listed(names: string[]): string {
  return names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : (names[0] ?? '');
}

/** Connecting a Microsoft 365 or Outlook.com mailbox here, only for you, on Microsoft's own page. */
function Connect({ space, first, connect }: { space: SpaceData; first: boolean; connect?: ConnectionActions['connect'] }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const go = async () => {
    if (!connect) return;
    setBusy(true);
    setProblem(undefined);
    const answer = await connect();
    // On its way to Microsoft, the page stays busy until it's gone.
    if (answer) {
      setProblem(answer);
      setBusy(false);
    }
  };
  return (
    <Section
      title={first ? 'Connect your mailbox' : 'Connect another mailbox'}
      tone="raised"
      description="Sign in on Microsoft’s own page, with a work or personal account. Homing may then read your mail, and does more only once you let it act for you."
    >
      <div className="flex flex-col gap-0.5 rounded-xl bg-private/40 px-4 py-3">
        <span className="flex items-center gap-2 text-base font-semibold">
          <Lock aria-hidden="true" className="size-4 text-private-foreground" />
          Only for me
        </span>
        <span className="pl-6 text-sm text-muted-foreground">
          {space.private ? 'Nobody else can see it.' : `Nobody else in ${space.name} can see it, what Homing reads from it, or that it’s connected.`}
        </span>
      </div>
      <div>
        <Button variant="outline" size="lg" className="h-11 w-full text-base sm:w-auto sm:px-5" disabled={busy} onClick={go}>
          <MicrosoftLogo />Connect Microsoft 365
        </Button>
      </div>
      {busy && !problem && <p role="status" className="text-sm text-muted-foreground">Opening Microsoft’s sign-in…</p>}
      {problem && <FieldError>{problem}</FieldError>}
    </Section>
  );
}

/**
 * Connecting your Slack account here, only for you, on Slack's own page: your chat, which Homing reads
 * when your assistant asks.
 */
function ConnectSlack({ space, connect }: { space: SpaceData; connect?: ConnectionActions['connect'] }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const go = async () => {
    if (!connect) return;
    setBusy(true);
    setProblem(undefined);
    const answer = await connect(undefined, false, 'slack');
    // On its way to Slack, the page stays busy until it's gone.
    if (answer) {
      setProblem(answer);
      setBusy(false);
    }
  };
  return (
    <Section title="Connect Slack" tone="raised" description="Sign in on Slack’s own page, in the workspace this Homing’s Slack app is for. Homing may then read your messages when your assistant asks, and posts nothing.">
      <div className="flex flex-col gap-0.5 rounded-xl bg-private/40 px-4 py-3">
        <span className="flex items-center gap-2 text-base font-semibold">
          <Lock aria-hidden="true" className="size-4 text-private-foreground" />
          Only for me
        </span>
        <span className="pl-6 text-sm text-muted-foreground">
          {space.private ? 'Nobody else can see it.' : `Nobody else in ${space.name} can see it, what Homing reads from it, or that it’s connected.`}
        </span>
      </div>
      <div>
        <Button variant="outline" size="lg" className="h-11 w-full text-base sm:w-auto sm:px-5" disabled={busy} onClick={go}>
          <ServiceMark provider="slack" />Connect Slack
        </Button>
      </div>
      {busy && !problem && <p role="status" className="text-sm text-muted-foreground">Opening Slack’s sign-in…</p>}
      {problem && <FieldError>{problem}</FieldError>}
    </Section>
  );
}

/**
 * Connecting another system here, only for you, by the address of its MCP server, such as Linear's,
 * and your own name for it, then signing in on its own page. Whoever runs the server sees what your
 * assistant asks it, which it says before you go, and before you go, where you'll sign in. A server
 * you connected already is offered instead, to add here as well or to sign in to again.
 */
function AddService({ space, first, ask }: { space: SpaceData; first: boolean; ask?: ConnectionActions['service'] }) {
  const [address, setAddress] = useState('');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<{ field?: string; message: string }>();
  const [step, setStep] = useState<ServiceStep>();
  const asking = async (what: Parameters<ConnectionActions['service']>[0]) => {
    if (!ask) return;
    setBusy(true);
    setProblem(undefined);
    const answer = await ask(what);
    setBusy(false);
    if ('problem' in answer) setProblem(answer.problem);
    else if ('added' in answer) {
      setStep(undefined);
      setAddress('');
      setName('');
    } else setStep(answer);
  };
  const go = (event: FormEvent) => {
    event.preventDefault();
    void asking({ address, name });
  };
  const existing = step && 'existing' in step ? step.existing : undefined;
  return (
    <Section
      title={first ? 'Connect a service' : 'Connect another service'}
      tone="raised"
      description="Connect another system, such as Linear, Notion or Tripletex, by the address of its MCP server, then sign in on its own page. Whoever runs that server sees everything your assistant asks it through Homing, so connect only a server you trust with that."
    >
      <div className="flex flex-col gap-0.5 rounded-xl bg-private/40 px-4 py-3">
        <span className="flex items-center gap-2 text-base font-semibold">
          <Lock aria-hidden="true" className="size-4 text-private-foreground" />
          Only for me
        </span>
        <span className="pl-6 text-sm text-muted-foreground">
          {space.private ? 'Nobody else can see it.' : `Nobody else in ${space.name} can see it, what Homing reads from it, or that it’s connected.`}
        </span>
      </div>
      <form className="flex flex-col gap-4" onSubmit={go} noValidate>
        <Field data-invalid={problem?.field === 'address' || undefined}>
          <FieldLabel htmlFor="service-address">Address of its MCP server</FieldLabel>
          <Input id="service-address" type="url" inputMode="url" autoComplete="off" spellCheck={false} className="h-11" value={address} maxLength={500} placeholder="https://mcp.linear.app/mcp" onChange={(event) => setAddress(event.target.value)} aria-invalid={problem?.field === 'address' || undefined} disabled={busy || Boolean(step)} />
        </Field>
        <Field data-invalid={problem?.field === 'name' || undefined}>
          <FieldLabel htmlFor="service-name">Your name for it</FieldLabel>
          <Input id="service-name" autoComplete="off" className="h-11" value={name} maxLength={80} placeholder={space.personal ? 'My Linear' : `${space.name}’s Linear`} onChange={(event) => setName(event.target.value)} aria-invalid={problem?.field === 'name' || undefined} disabled={busy || Boolean(step)} />
        </Field>
        {!step && (
          <div>
            <Button type="submit" variant="outline" size="lg" className="h-11 w-full text-base sm:w-auto sm:px-5" disabled={busy || !address.trim() || !name.trim()}>
              <ServiceMark provider="service" />Connect service
            </Button>
          </div>
        )}
      </form>
      {step && 'signIn' in step && <SignInAt signIn={step.signIn} server={address} cancel={() => setStep(undefined)} />}
      {existing && (
        <div role="group" aria-label={`${existing.name ?? existing.address}, connected already`} className="flex flex-col gap-3 rounded-lg bg-muted p-3">
          <p className="text-sm text-pretty">
            You connected {existing.name ?? 'a service'} through its MCP server at {existing.address} already. Add it here too, without signing in again, or sign in to it again.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" size="sm" disabled={busy} onClick={() => setStep(undefined)}>Cancel</Button>
            <Button variant="outline" size="sm" disabled={busy} onClick={() => void asking({ again: existing.id })}>Sign in again</Button>
            <Button size="sm" className={cn(wrapsLabel, 'min-h-8 py-1')} disabled={busy} autoFocus onClick={() => void asking({ use: existing.id })}>Add it here</Button>
          </div>
        </div>
      )}
      {problem && <FieldError>{problem.message}</FieldError>}
    </Section>
  );
}

/**
 * Where a service signs you in, said before you go there: its MCP server names the page, so a server
 * you didn't mean could name someone else's.
 */
function SignInAt({ signIn, server, cancel }: { signIn: ServiceSignIn; server: string; cancel: () => void }) {
  const [going, setGoing] = useState(false);
  return (
    <div role="group" aria-label={`Sign in at ${signIn.at}`} className="flex flex-col gap-3 rounded-lg bg-muted p-3">
      <p className="text-sm text-pretty [overflow-wrap:anywhere]">You’ll sign in at {signIn.at}, which {signIn.server ?? server} names as its sign-in.</p>
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" size="sm" disabled={going} onClick={cancel}>Cancel</Button>
        <Button size="sm" className={cn(wrapsLabel, 'min-h-8 py-1')} disabled={going} autoFocus onClick={() => {
          setGoing(true);
          signIn.go();
        }}>Sign in at {signIn.at}</Button>
      </div>
    </div>
  );
}

/** What you choose at a service, as Homing words it: "repositories". */
const placesOf = (connector: ConnectorData) => listed(connector.chosen.map((kind) => kind.places));

/**
 * A service whose places you choose among those your account reaches, such as GitHub's repositories:
 * connecting your account there, only for you, on the service's own page, then adding them to this
 * space from each of your accounts there, now or any time later.
 */
function ChoosePlaces({ space, connector, accounts, open, requested, actions }: { space: SpaceData; connector: ConnectorData; accounts: ChoosingData[]; open: boolean; requested: boolean; actions?: ConnectionActions }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const places = placesOf(connector);
  const go = async () => {
    if (!actions) return;
    setBusy(true);
    setProblem(undefined);
    const answer = await actions.connect(undefined, false, connector.id);
    // On its way to the service, the page stays busy until it's gone.
    if (answer) {
      setProblem(answer);
      setBusy(false);
    }
  };
  const nobody = space.private
    ? 'Nobody else can see them.'
    : `Nobody else in ${space.name} can see the ${places} you add, what Homing reads from them, or that they’re there.`;
  return (
    <Section
      title={accounts.length ? `Add ${places} from ${connector.name}` : `Connect ${connector.name}`}
      tone="raised"
      description={accounts.length
        ? `Homing reads the ones you add as they are on ${connector.vendor}, when your assistant asks.`
        : `Sign in on ${connector.vendor}’s own page, then add the ${places} Homing may read here, from those your account reaches. Homing reads them when your assistant asks.`}
    >
      <div className="flex flex-col gap-0.5 rounded-xl bg-private/40 px-4 py-3">
        <span className="flex items-center gap-2 text-base font-semibold">
          <Lock aria-hidden="true" className="size-4 text-private-foreground" />
          Only for me
        </span>
        <span className="pl-6 text-sm text-muted-foreground">{nobody}</span>
      </div>
      {accounts.flatMap(({ connection, kinds }) =>
        connector.chosen
          .filter((kind) => kinds.includes(kind.kind))
          .map((kind) => <ChooseFrom key={`${connection.id} ${kind.kind}`} space={space} account={connection} kind={kind} open={open} requested={requested} actions={actions} />),
      )}
      <div>
        {accounts.length ? (
          <Button variant="outline" size="sm" disabled={busy} onClick={go}>Connect another {connector.name} account</Button>
        ) : (
          <Button variant="outline" size="lg" className="h-11 w-full text-base sm:w-auto sm:px-5" disabled={busy} onClick={go}>
            <ServiceMark provider={connector.id} />Connect {connector.name}
          </Button>
        )}
      </div>
      {busy && !problem && <p role="status" className="text-sm text-muted-foreground">Opening {connector.vendor}’s sign-in…</p>}
      {problem && <FieldError>{problem}</FieldError>}
    </Section>
  );
}

/** Without Microsoft set up, whoever looks after Homing learns how, and nobody is offered what can't work. */
function NotSetUp({ looksAfter, services }: { looksAfter: boolean; services: boolean }) {
  if (!looksAfter) {
    return <p className="text-base">Nothing can be connected on this Homing yet. Whoever looks after it can set up Microsoft 365.</p>;
  }
  return (
    <Section title="Microsoft 365 isn’t set up yet" tone="raised" description={`To let people connect their Microsoft 365 or Outlook.com mailbox, register this Homing with Microsoft and add its settings. Until then, ${services ? 'people can connect only a service, by its MCP server' : 'nobody can connect anything here'}.`}>
      <a href={deploymentGuide} target="_blank" rel="noreferrer" className={cn('w-fit rounded-sm text-base font-semibold text-primary-ink hover:underline', focusRing)}>
        How to set it up
      </a>
    </Section>
  );
}

/** What your account's Connected accounts does. Each resolves to a message to show, or nothing when it worked. */
export interface AccountConnectionActions {
  /** Deletes Homing's sign-in for the account, and stops everything relying on it at once. */
  revoke: (id: string) => Promise<string | undefined>;
  /** Signs in again for the account, from a space it's used in, on its service's page. */
  signInAgain: (spaceId: string, id: string, service?: string) => Promise<string | undefined>;
  /** For a service, where you'll sign in again, which it says before you go, or why not. */
  serviceAgain: (spaceId: string, id: string) => Promise<ServiceStep>;
}

/**
 * The accounts Homing signs in to for you, such as your work Microsoft 365, and where each is
 * used. Revoking one stops it everywhere; removing it from one space is done in that space.
 */
export function ConnectedAccounts({ data, expired, actions }: { data: ConnectedAccountsData; expired?: boolean; actions?: AccountConnectionActions }) {
  return (
    <section aria-labelledby="accounts-heading" className="flex flex-col gap-4 rounded-2xl bg-card px-6 py-5 sm:px-8 sm:py-6">
      <div className="flex flex-col gap-1">
        <h2 id="accounts-heading" className="text-lg font-semibold tracking-tight">Connected accounts</h2>
        <p className="text-base text-muted-foreground">Accounts Homing signs in to for you, such as your work Microsoft 365. Only you see them.</p>
      </div>
      {expired && <FieldError className="text-base">That sign-in didn’t finish, so nothing was connected. Start again from the space’s Connections.</FieldError>}
      {data.connections.length === 0 ? (
        <p className="text-base">None yet. You connect one in a space, from its Connections, such as your work mailbox in your company’s space.</p>
      ) : (
        <ul className="flex flex-col gap-2">
          {data.connections.map((connection) => <AccountRow key={connection.id} connection={connection} actions={actions} />)}
        </ul>
      )}
    </section>
  );
}

function AccountRow({ connection, actions }: { connection: AccountConnectionData; actions?: AccountConnectionActions }) {
  const [revoking, setRevoking] = useState(false);
  const [problem, setProblem] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [signIn, setSignIn] = useState<ServiceSignIn>();
  const opener = useRef<HTMLButtonElement>(null);
  const run = async (action: () => Promise<string | undefined>) => {
    setBusy(true);
    const answer = await action();
    setBusy(false);
    setProblem(answer);
  };
  const spaces = connection.places.map((place) => place.space);
  // A service says where you'll sign in before you go.
  const signInAgain = (space: string) => run(async () => {
    if (connection.provider !== 'service') return actions?.signInAgain(space, connection.id, connection.provider);
    const step = await actions?.serviceAgain(space, connection.id);
    if (step && 'signIn' in step) setSignIn(step.signIn);
    return step && 'problem' in step ? step.problem.message : undefined;
  });
  const named = (space: { name: string; personal: boolean }) => (space.personal ? 'your personal space' : space.name);
  return (
    <li className="flex flex-col gap-3 rounded-xl bg-muted px-4 py-3">
      <div className="flex items-center gap-3">
        <ServiceMark provider={connection.provider} />
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="text-base font-semibold [overflow-wrap:anywhere]">{connection.provider === 'service' ? (connection.name ?? connection.address) : connection.address}</span>
          <span className="text-sm text-pretty text-muted-foreground">
            {connection.provider === 'service' ? `Service, through its MCP server at ${connection.address}` : connection.service}.{' '}
            {spaces.length === 0 ? 'Not used in any space now.' : (
              <>
                Used in{' '}
                {spaces.map((space, index) => (
                  <Fragment key={space.id}>
                    {index > 0 && (index === spaces.length - 1 ? ' and ' : ', ')}
                    <Link href={`/spaces/${space.id}/connections`} className={cn('rounded-sm text-primary-ink underline decoration-primary/30 underline-offset-[3px] hover:decoration-primary', focusRing)}>
                      {named(space)}
                    </Link>
                  </Fragment>
                ))}
                .
              </>
            )}
          </span>
        </div>
        {actions && !revoking && <Button ref={opener} variant="outline" size="sm" onClick={() => setRevoking(true)}>Revoke</Button>}
      </div>
      {connection.status === 'needs attention' && (
        <div className="flex flex-col items-start gap-2">
          <p className="text-sm text-destructive">
            {connection.vendor} stopped letting Homing in, so it isn’t used until you sign in again{spaces.length === 0 ? ', from a space’s Connections' : ''}.
          </p>
          {actions && spaces.length > 0 && !signIn && (
            <Button variant="outline" size="sm" disabled={busy} onClick={() => signInAgain(spaces[0].id)}>Sign in again</Button>
          )}
          {signIn && <SignInAt signIn={signIn} server={connection.address} cancel={() => setSignIn(undefined)} />}
        </div>
      )}
      {actions && revoking && (
        <div role="group" aria-label={`Revoke ${connection.address}`} className="flex flex-col gap-3 rounded-lg bg-card p-3">
          <p className="text-sm">
            {spaces.length === 0
              ? `Homing deletes its sign-in for ${connection.address}, so it can’t be used any more.`
              : spaces.length === 1
                ? `Homing deletes its sign-in for ${connection.address} and stops using it in ${named(spaces[0])} at once.`
                : `Homing deletes its sign-in for ${connection.address} and stops using it at once, in ${listed(spaces.map(named))}.`}{' '}
            What it already kept stays, and who sees it doesn’t change.
            {spaces.length > 0 && ' To stop using it in one space only, remove it from that space’s Connections instead.'}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" size="sm" disabled={busy} autoFocus onClick={() => {
              setRevoking(false);
              requestAnimationFrame(() => opener.current?.focus());
            }}>Keep it</Button>
            <Button variant="destructive" size="sm" disabled={busy} onClick={() => run(() => actions.revoke(connection.id))}>Revoke</Button>
          </div>
        </div>
      )}
      {problem && <FieldError>{problem}</FieldError>}
    </li>
  );
}
