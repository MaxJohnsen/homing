import { Fragment, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { cn } from 'cn';
import { Check, Copy, ExternalLink, Hash, Lock, Plug, X } from 'lucide-react';
import { OnlyYou } from '@/components/only-you';
import { readingMarked, readingTools } from '@/lib/service-tools';
import { GitHubLogo, MicrosoftLogo } from '@/components/provider-logos';
import { dateOf, focusRing, Section, timeOf, wrapsLabel } from '@/components/screen';
import { Button } from '@/components/ui/button';
import { Field, FieldError, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import type { AccountConnectionData, ChoosingData, ConnectedAccountsData, ConnectionData, ConnectionNotice, ConnectorData, DoneData, NeverReadData, NeverReadEntry, NoSignature, PlaceData, PlaceToChooseData, RegistrationData, SavedSignature, ServiceSignIn, ServiceStep, ServiceToolData, ServiceToolsData, SetUpProblem, SignatureData, SpaceConnectionsData, SuggestedSignature } from '@/lib/connections';
import { Link } from '@/lib/router';
import type { SpaceData } from '@/lib/spaces';

/** What a space's Connections does. Each resolves to a message to show, or nothing when it worked. */
export interface ConnectionActions {
  /** Sends you to the service's page, such as Microsoft's, to sign in, or to sign in again for a connection of yours, or to let Homing act for you with it. */
  connect: (again?: string, act?: boolean, service?: string) => Promise<string | undefined>;
  /**
   * At a service where you set up the app Homing signs in as, such as Slack: sends you to sign in with
   * one of yours, by the workspace it's for, or keeps one you just set up from what you copied there
   * and sends you to sign in with it, in one go. Or why not, and about which field.
   */
  ownApp: (service: string, ask: { registration: string; at: string | null } | { clientId: string; clientSecret: string }) => Promise<SetUpProblem | undefined>;
  /** Forgets an app you set up. Connections made with it stay. */
  forget: (registrationId: string) => Promise<string | undefined>;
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

/** Where you set out to let Homing reach more of a kind of place at a service, such as installing GitHub's app on more repositories, and come back to this space. */
const moreAddress = (provider: string, space: SpaceData, kind: string) => `/connections/${provider}/more?${new URLSearchParams({ space: space.id, kind })}`;

/** A link in a sentence, such as to let Homing into more repositories. */
const inlineLink = cn('rounded-sm font-semibold text-primary-ink hover:underline', focusRing);

/**
 * Said once, after coming back from the service's page, such as Microsoft's, which may be one whose
 * places you choose next, such as repositories, with where you let Homing reach more of them, or one
 * where you set up the app, such as Slack, in its words, with the workspace it's for, where known.
 */
const notices = (vendor: string, chosen?: string, more?: string, own?: { connector: ConnectorData; at?: string }): Record<ConnectionNotice, { text: ReactNode; problem: boolean }> => ({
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
  'another-workspace': {
    text: `Nothing was connected: the ${vendor} account you signed in with isn’t in ${own?.at ?? `the ${own?.connector.byPerson?.tenant.one ?? 'workspace'} the app was made in`}.`,
    problem: true,
  },
  app: {
    text: `${vendor} didn’t accept the app’s ${own?.connector.byPerson?.setUp?.clientId ?? 'Client ID'}, ${own?.connector.byPerson?.setUp?.clientSecret ?? 'Client Secret'} or settings, so nothing was connected. Whoever set it up can paste them again.`,
    problem: true,
  },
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
export function Connections({ space, data, notice, from, at, actions }: { space: SpaceData; data: SpaceConnectionsData; notice?: ConnectionNotice; from?: string; at?: string; actions?: ConnectionActions }) {
  // Said in the words of the service the person went to, or when the browser didn't keep which, the one where you let Homing reach more, or set up the app, or Microsoft's.
  const went = data.connectors.find((connector) => connector.id === from)
    ?? (notice === 'more' || notice === 'requested' ? data.connectors.find((connector) => connector.chosen.some((kind) => kind.more)) : undefined)
    ?? (notice === 'another-workspace' || notice === 'app' ? data.connectors.find((connector) => connector.byPerson) : undefined);
  const reached = went?.chosen.find((kind) => kind.more);
  const shown = notice && ((from === 'service' && serviceNotices[notice]) || notices(
    went?.vendor ?? 'Microsoft',
    went?.chosen.length ? placesOf(went) : undefined,
    went && reached ? moreAddress(went.id, space, reached.kind) : undefined,
    went?.byPerson ? { connector: went, at } : undefined,
  )[notice]);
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
        : connector.byPerson?.setUp ? <ConnectOwnApp key={connector.id} space={space} connector={connector} actions={actions} />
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
      {(data.looksAfter || (data.connectors.length === 0 && !data.services)) && (
        <NotSetUp looksAfter={data.looksAfter} others={[...data.connectors.map((connector) => connector.name), ...(data.services ? ['a service by its MCP server'] : [])]} />
      )}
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

/** How far back the sentence asks your assistant to read. The choice only shapes the sentence: nothing is sent or kept. */
const periods = [
  { value: 'three months', label: 'Three months', words: 'going back three months' },
  { value: 'one year', label: 'One year', words: 'going back a year' },
  { value: 'two years', label: 'Two years', words: 'going back two years' },
  { value: 'five years', label: 'Five years', words: 'going back five years' },
  { value: 'everything', label: 'Everything in it', words: 'from its beginning' },
];

/**
 * Your assistant learns from a mailbox when you ask it to, since Homing starts nothing itself: the
 * sentence to give it, with how far back to read, and once reading has begun, the one that carries on,
 * which a scheduled task in your assistant can give it too.
 */
function AskToLearn({ place }: { place: PlaceData }) {
  const [back, setBack] = useState('two years');
  const { address } = place.connection;
  const id = `learn-${place.id}`;
  if (place.reading) {
    return (
      <div className="flex flex-col gap-2">
        <p className="text-sm text-pretty text-muted-foreground">To carry on, give your assistant this, now or in a scheduled task:</p>
        <CopySentence sentence={`Carry on learning from my mailbox ${address} in Homing.`} />
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-2">
      <p className="text-sm text-pretty text-muted-foreground">Your assistant learns from this mailbox when you ask it to. To begin, give it this:</p>
      <CopySentence sentence={`Learn from my mailbox ${address} in Homing, ${periods.find((period) => period.value === back)?.words}.`}>
        <label htmlFor={id} className="sr-only">How far back</label>
        <select
          id={id}
          value={back}
          onChange={(event) => setBack(event.target.value)}
          className={cn('h-8 field-sizing-content rounded-full border border-border bg-card pr-7 pl-3 text-sm font-semibold text-foreground', focusRing)}
        >
          {periods.map((period) => <option key={period.value} value={period.value}>{period.label}</option>)}
        </select>
      </CopySentence>
    </div>
  );
}

/** A sentence to give your assistant, and Copy. Where the browser won't copy it, it's selected for you to copy yourself. */
function CopySentence({ sentence, children }: { sentence: string; children?: ReactNode }) {
  const text = useRef<HTMLParagraphElement>(null);
  const [copied, setCopied] = useState<string>();
  const [selected, setSelected] = useState<string>();
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(sentence);
      setSelected(undefined);
      setCopied(sentence);
      setTimeout(() => setCopied(undefined), 2000);
    } catch {
      const range = document.createRange();
      range.selectNodeContents(text.current!);
      getSelection()?.removeAllRanges();
      getSelection()?.addRange(range);
      setSelected(sentence);
    }
  };
  return (
    <div className="flex flex-col gap-1">
      <div className="flex flex-wrap items-center gap-2 rounded-lg bg-muted py-1.5 pr-1.5 pl-4">
        <p ref={text} className="min-w-[min(100%,12rem)] flex-1 py-1 text-sm [overflow-wrap:anywhere]">{sentence}</p>
        <div className="ml-auto flex items-center gap-2">
          {children}
          <Button variant="outline" size="sm" onClick={copy} aria-live="polite">
            {copied === sentence ? <Check data-icon="inline-start" /> : <Copy data-icon="inline-start" />}
            {copied === sentence ? 'Copied' : 'Copy'}
          </Button>
        </div>
      </div>
      {selected === sentence && <p role="status" className="pl-4 text-sm text-muted-foreground">It’s selected for you to copy.</p>}
    </div>
  );
}

/**
 * What Homing never reads in a mailbox, for anyone: senders and folders, each with who added it and
 * when, beside those it starts with, and each of which you can take off, which asks first, and a
 * field to add one. Your assistant can add to it; only you take something off.
 */
function NeverRead({ place, list, change }: { place: PlaceData; list: NeverReadData; change?: ConnectionActions['neverRead'] }) {
  const [entry, setEntry] = useState('');
  const [taking, setTaking] = useState<NeverReadEntry>();
  const [problem, setProblem] = useState<string>();
  const [busy, setBusy] = useState(false);
  const run = async (how: 'add' | 'remove', what: NeverReadEntry) => {
    if (!change) return;
    setBusy(true);
    const answer = await change(place.id, how, what);
    setBusy(false);
    setProblem(answer);
    if (!answer) {
      setTaking(undefined);
      if (how === 'add') setEntry('');
    }
  };
  const named = (what: NeverReadEntry) => ('sender' in what ? what.sender : what.folder);
  const chips = (entries: NeverReadData) =>
    entries.map((one) => (
      <li key={'sender' in one ? `sender ${one.sender}` : `folder ${one.folder}`} className="flex items-center gap-0.5 rounded-2xl bg-card py-0.5 pr-0.5 pl-2.5 text-sm">
        <span className="min-w-0 [overflow-wrap:anywhere]">
          {named(one)}
          {one.at && <span className="text-muted-foreground"> added by {one.by ?? 'you'}, {dateOf(one.at)}</span>}
        </span>
        {change && (
          <Button variant="ghost" size="icon-xs" aria-label={`Take ${named(one)} off the list`} className="text-muted-foreground" disabled={busy} onClick={() => setTaking('sender' in one ? { sender: one.sender } : { folder: one.folder })}>
            <X />
          </Button>
        )}
      </li>
    ));
  const folders = list.filter((one) => 'folder' in one);
  const senders = list.filter((one) => 'sender' in one);
  const id = `never-read-${place.id}`;
  return (
    <div role="group" aria-labelledby={`${id}-title`} className="flex flex-col gap-3 rounded-lg bg-muted p-3">
      <div className="flex flex-col gap-0.5">
        <span id={`${id}-title`} className="text-sm font-semibold">Never read</span>
        <span className="text-sm text-pretty text-muted-foreground">
          Homing doesn’t read mail from or to these senders, or in these folders and the folders in them, for anyone. Your assistant can add to the list; only you can take something off.
        </span>
      </div>
      <div className="flex flex-col gap-2 text-sm">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-muted-foreground">Folders:</span>
          {folders.length ? <ul className="flex flex-wrap gap-1.5">{chips(folders)}</ul> : <span>none</span>}
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-muted-foreground">Senders:</span>
          {senders.length ? <ul className="flex flex-wrap gap-1.5">{chips(senders)}</ul> : <span>none</span>}
        </div>
      </div>
      {taking && change && (
        <div role="alertdialog" aria-label={`Take ${named(taking)} off the list?`} className="flex flex-col gap-2 rounded-lg bg-card p-3 text-sm">
          <p>
            <span className="font-semibold">Take {named(taking)} off the list?</span>{' '}
            {'sender' in taking ? 'Homing then reads mail from and to it again' : 'Homing then reads mail in it again'}, when your assistant asks for it.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" size="sm" disabled={busy} autoFocus onClick={() => setTaking(undefined)}>Keep it</Button>
            <Button variant="destructive" size="sm" disabled={busy} onClick={() => run('remove', taking)}>Take it off</Button>
          </div>
        </div>
      )}
      {change && (
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
          <label htmlFor={`${id}-entry`} className="sr-only">An address, a domain or a folder</label>
          <Input id={`${id}-entry`} value={entry} maxLength={254} onChange={(event) => setEntry(event.target.value)} placeholder="An address, a domain or a folder" disabled={busy} className="sm:flex-1" />
          <div className="flex gap-2">
            <Button type="button" variant="outline" size="sm" disabled={busy || !entry.trim()} onClick={() => run('add', { sender: entry })}>Add sender</Button>
            <Button type="button" variant="outline" size="sm" disabled={busy || !entry.trim()} onClick={() => run('add', { folder: entry })}>Add folder</Button>
          </div>
        </div>
      )}
      {problem && <FieldError>{problem}</FieldError>}
    </div>
  );
}

/**
 * A signature as it shows in your emails: its HTML, its images shown from what Homing keeps, or its
 * text as written. Its HTML is only what Homing keeps of a signature, so nothing in it runs or
 * fetches anything, and its links don't lead away from here. Within it, in the font Homing writes
 * mail in, the page's own styles give way to the browser's, as in an email, and an image the email
 * shows from the web, which the app never loads, is a small box saying where it's from.
 */
function SignatureShown({ signature, id }: { signature: SignatureData; id?: string }) {
  if (!signature.html) return <p id={id} className="rounded-lg bg-card p-3 text-sm whitespace-pre-line [overflow-wrap:anywhere]">{signature.text}</p>;
  const images = new Map(signature.images.map((image) => [image.id, image]));
  const html = signature.html
    .replace(/src="cid:([^"]*)"/g, (whole, contentId: string) => {
      const image = images.get(contentId);
      return image ? `src="data:${image.type};base64,${image.data}"` : whole;
    })
    .replace(/<img [^>]*src="https:\/\/([^/"?#:]*)[^"]*"[^>]*>/g, (whole, host: string) =>
      `<span style="display: inline-block; border: 1px dashed currentColor; border-radius: 4px; padding: 0 4px; opacity: 0.7">Image from ${host}</span>`);
  return (
    <div
      id={id}
      role="img"
      aria-label={`Your signature: ${signature.text.replace(/\n/g, ', ')}`}
      className="max-w-full overflow-x-auto rounded-lg bg-card p-3 text-sm [overflow-wrap:anywhere] [&_*]:[all:revert] [&_a]:pointer-events-none [&_img]:max-w-none"
      // The font Homing writes mail in.
      style={{ fontFamily: 'Aptos, Calibri, Arial, Helvetica, sans-serif' }}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}

/** What a field holds while you change the signature: one Homing found, as HTML with its images, or text you write. */
type Editing = { found: SignatureData } | { text: string };

/** Says which images of a signature Homing found it left out, and why. */
function leftOut({ large, many, missing }: SuggestedSignature['left']): string {
  const images = (count: number) => (count === 1 ? 'an image' : `${count} images`);
  return [
    large ? `Homing left out ${images(large)} larger than 200 KB.` : '',
    many ? `A signature keeps up to five images, so Homing left out ${many === 1 ? 'one' : many}.` : '',
    missing ? `Homing couldn’t find ${images(missing)} in the email${missing === 1 ? ', so it’s' : ', so they’re'} left out.` : '',
  ].filter(Boolean).join(' ');
}

/** Why Homing suggests no signature, as the field says it. */
const noSignature: Record<NoSignature, string> = {
  'none shared': 'Homing found no signature the emails you sent lately share. Write yours here.',
  'too long': 'What the emails you sent lately end with is too long to suggest as a signature. Write yours here.',
  unreachable: 'Homing couldn’t read your mailbox just now. Write yours here, or try again in a moment.',
  'sign in': 'Homing needs you to sign in to Microsoft again before it can look. Write yours here.',
};

/**
 * The signature Homing adds below every email it writes in a mailbox, since it can't use the one in
 * Outlook: what's saved, as it shows in your emails, and a field to change it. Opened without one,
 * it holds the signature the emails you sent lately share, images and all, read then, and kept only
 * once you save it. Changing a saved one can ask for that again. Edited as text, it's plain text.
 */
function Signature({ place, actions }: { place: PlaceData; actions?: ConnectionActions }) {
  const saved = place.signature ?? null;
  const [editing, setEditing] = useState<Editing>();
  const [hint, setHint] = useState<string>();
  const [problem, setProblem] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [suggested, setSuggested] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  const id = `signature-${place.id}`;
  const suggest = async () => {
    if (!actions) return;
    setProblem(undefined);
    setBusy(true);
    setHint('Looking for the signature in the emails you sent lately…');
    const found = await actions.suggestSignature(place.id);
    setBusy(false);
    // Asking again helps only when Homing couldn't read the mailbox.
    setSuggested(!('none' in found && found.none === 'unreachable'));
    if ('none' in found) {
      setEditing({ text: '' });
      setHint(noSignature[found.none]);
      return;
    }
    setEditing(found.html ? { found } : { text: found.text });
    setHint(['A suggestion from the end of the emails you sent lately. Check it, then save it.', leftOut(found.left)].filter(Boolean).join(' '));
  };
  const open = async () => {
    setProblem(undefined);
    setSuggested(false);
    if (saved) {
      setEditing(saved.html ? { found: saved } : { text: saved.text });
      setHint(undefined);
      return;
    }
    if (!actions) return setEditing({ text: '' });
    await suggest();
  };
  const asText = () => {
    if (!editing || !('found' in editing)) return;
    setEditing({ text: editing.found.text });
    setHint('As text, it’s plain text, without its images and formatting.');
  };
  const close = () => {
    setEditing(undefined);
    setProblem(undefined);
    setHint(undefined);
    requestAnimationFrame(() => opener.current?.focus());
  };
  const save = async () => {
    if (!actions || !editing) return;
    setBusy(true);
    const answer = await actions.signature(place.id, 'found' in editing ? { html: editing.found.html!, images: editing.found.images.map(({ id, data }) => ({ id, data })) } : { text: editing.text });
    setBusy(false);
    setProblem(answer);
    if (!answer) close();
  };
  const empty = editing !== undefined && 'text' in editing && !editing.text.trim();
  const unchanged = editing !== undefined && ('found' in editing ? editing.found === saved : saved?.html === null && editing.text.trim() === saved.text) || (empty && !saved);
  return (
    <div role="group" aria-labelledby={`${id}-title`} className="flex flex-col gap-3 rounded-lg bg-muted p-3">
      <div className="flex flex-col gap-0.5">
        <span id={`${id}-title`} className="text-sm font-semibold">Signature</span>
        <span className="text-sm text-pretty text-muted-foreground">
          Homing adds it below every email it writes here, since it can’t use your signature in Outlook. Only you can change it, not your assistant.
        </span>
      </div>
      {editing === undefined && busy ? (
        <p role="status" className="text-sm text-muted-foreground">{hint}</p>
      ) : editing !== undefined ? (
        <div className="flex flex-col gap-2">
          {'found' in editing ? (
            <SignatureShown signature={editing.found} id={`${id}-shown`} />
          ) : (
            <>
              <label htmlFor={`${id}-text`} className="sr-only">Signature</label>
              <Textarea
                id={`${id}-text`}
                value={editing.text}
                onChange={(event) => setEditing({ text: event.target.value })}
                rows={4}
                maxLength={1000}
                autoFocus
                disabled={busy}
                aria-describedby={hint ? `${id}-hint` : undefined}
                placeholder="Your name, and whatever else goes below your emails"
                className="text-sm"
              />
            </>
          )}
          {hint && <p id={`${id}-hint`} role="status" className="text-sm text-pretty text-muted-foreground">{hint}</p>}
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" size="sm" disabled={busy} onClick={close}>Cancel</Button>
            {'found' in editing && <Button variant="outline" size="sm" disabled={busy} onClick={asText}>Edit as text</Button>}
            {actions && !suggested && <Button variant="outline" size="sm" disabled={busy} onClick={suggest}>Suggest again from what I’ve sent</Button>}
            <Button size="sm" disabled={busy || unchanged} onClick={save}>{!empty || !saved ? 'Save signature' : 'Save without a signature'}</Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-col items-start gap-2">
          {saved ? <SignatureShown signature={saved} /> : <p className="text-sm">None yet, so Homing adds none.</p>}
          {actions && <Button ref={opener} variant="outline" size="sm" onClick={open}>{saved ? 'Change' : 'Add signature'}</Button>}
        </div>
      )}
      {problem && <FieldError>{problem}</FieldError>}
    </div>
  );
}

/** What each action Homing does in a place is, after who did it: "moved an email". */
const doneSaid: Record<string, string> = {
  'mail.move': 'moved an email',
  'mail.mark': 'marked an email',
  'mail.send': 'wrote an email as a draft',
  'mail.reply': 'wrote a reply as a draft',
  'mail.forward': 'wrote a forward as a draft',
  'calendar.create': 'made an event',
  'calendar.update': 'changed an event',
  'calendar.cancel': 'deleted an event',
  'calendar.respond': 'answered an invitation',
};

/** How many tools of each kind a service shows before Show all. */
const toolsAtFirst = 20;

/**
 * What a service can do, as its MCP server lists it now, asked when the card shows: its tools that
 * only read, as the server marks them, and those that change something, each with the start of what
 * the server says it does, quoted. You accept one that only reads, or all of them at once, and allow
 * one that changes something, one at a time, which asks first, since it then runs without asking you.
 * A tool the server changed since waits again until you accept it as it is now.
 */
function ServiceTools({ place, actions }: { place: PlaceData; actions: ConnectionActions }) {
  const [shown, setShown] = useState<ServiceToolsData>();
  const [allowing, setAllowing] = useState<ServiceToolData>();
  const [all, setAll] = useState<Record<string, boolean>>({});
  const [problem, setProblem] = useState<string>();
  const [busy, setBusy] = useState(false);
  const look = async () => {
    setShown(undefined);
    setShown(await actions.tools(place.id));
  };
  useEffect(() => {
    let current = true;
    void actions.tools(place.id).then((found) => current && setShown(found));
    return () => {
      current = false;
    };
  }, [actions, place.id]);
  const take = async (tools: ServiceToolData[], runs: ServiceToolData['runs']) => {
    setBusy(true);
    const answer = await actions.acceptTools(place.id, tools, runs);
    setProblem(answer);
    if (!answer) {
      setAllowing(undefined);
      setShown(await actions.tools(place.id));
    }
    setBusy(false);
  };
  const id = `tools-${place.id}`;
  const service = place.name ?? place.connection.address;
  const { reads, waiting, running } = readingTools(shown && 'tools' in shown ? shown.tools : []);
  const row = (tool: ServiceToolData) => {
    const runs = tool.runs !== null;
    // Changed since you took it as it's marked now: Accept again or Allow again. One that lost its mark since you accepted it is Allow, which asks first.
    const again = tool.changed && tool.accepted === (tool.onlyReads ? 'reads' : 'changes');
    return (
      <li key={tool.name} className="flex flex-col gap-2 rounded-lg bg-card p-3">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
          <div className="flex min-w-0 flex-col gap-0.5 text-sm">
            <span className="font-semibold [overflow-wrap:anywhere]">{tool.name}</span>
            {tool.said && <span className="text-pretty text-muted-foreground [overflow-wrap:anywhere]">“{tool.said}”</span>}
            {runs && <span>Runs at once{tool.onlyReads ? '' : ', without asking you'}.</span>}
            {tool.changed && <span className="text-destructive">The server changed it since you {tool.accepted === 'changes' ? 'allowed' : 'accepted'} it, so it waits for you.</span>}
          </div>
          <Button
            variant="outline"
            size="sm"
            className="shrink-0 self-start"
            disabled={busy}
            aria-label={`${runs ? 'Take back' : tool.onlyReads ? 'Accept' : 'Allow'} ${tool.name}`}
            onClick={() => (runs ? take([tool], null) : tool.onlyReads ? take([tool], 'reads') : setAllowing(tool))}
          >
            {runs ? 'Take back' : `${tool.onlyReads ? 'Accept' : 'Allow'}${again ? ' again' : ''}`}
          </Button>
        </div>
        {allowing?.name === tool.name && (
          <div role="alertdialog" aria-label={`Let ${tool.name} run without asking you?`} className="flex flex-col gap-2 rounded-lg bg-muted p-3 text-sm">
            <p>
              <span className="font-semibold">Let {tool.name} run without asking you?</span>{' '}
              It changes something in {service}. Your assistant can then run it whenever it decides to, as the server lists it now, and Homing won’t ask you first or be able to undo it.
            </p>
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" size="sm" disabled={busy} autoFocus onClick={() => setAllowing(undefined)}>Keep it waiting</Button>
              <Button variant="destructive" size="sm" disabled={busy} onClick={() => take([tool], 'changes')}>Allow it</Button>
            </div>
          </div>
        )}
      </li>
    );
  };
  const group = (key: string, title: string, said: string, tools: ServiceToolData[], controls?: ReactNode) => {
    if (tools.length === 0) return null;
    const listed = all[key] ? tools : tools.slice(0, toolsAtFirst);
    return (
      <div className="flex flex-col gap-2">
        <div className="flex flex-col gap-0.5 text-sm">
          <span className="font-semibold">{title}, {tools.length}</span>
          <span className="text-pretty text-muted-foreground">{said}</span>
        </div>
        {controls}
        <ul className="flex flex-col gap-1.5">{listed.map(row)}</ul>
        {listed.length < tools.length && (
          <Button variant="ghost" size="sm" className="self-start" onClick={() => setAll({ ...all, [key]: true })}>Show all {tools.length}</Button>
        )}
      </div>
    );
  };
  return (
    <div role="group" aria-labelledby={`${id}-title`} className="flex flex-col gap-3 rounded-lg bg-muted p-3">
      <div className="flex flex-col gap-0.5">
        <span id={`${id}-title`} className="text-sm font-semibold">What it can do</span>
        <span className="text-sm text-pretty text-muted-foreground">
          Its server lists these tools, in its own words. Your assistant runs one at once only once you accept it here, and only while the server lists it as it is now. Anything else waits for you.
        </span>
      </div>
      {!shown ? (
        <p className="text-sm text-muted-foreground">Asking its server what it can do…</p>
      ) : 'problem' in shown ? (
        <div className="flex flex-col items-start gap-2">
          <p className="text-sm">
            {shown.problem === 'sign in'
              ? 'Homing needs you to sign in to it again before it can ask.'
              : shown.problem === 'busy'
                ? `Homing asked your services as often as it does in an hour. Try again in ${shown.minutes} ${shown.minutes === 1 ? 'minute' : 'minutes'}.`
                : 'Homing couldn’t reach its server just now.'}
          </p>
          {shown.problem === 'unreachable' && <Button variant="outline" size="sm" onClick={look}>Try again</Button>}
        </div>
      ) : shown.tools.length === 0 && !shown.leftOut ? (
        <p className="text-sm">Its server lists no tools.</p>
      ) : (
        <>
          {group('reads', 'Only read', `The server marks ${readingMarked(reads.length, shown.tools.length)} as only reading, which is its word for them. Accept those your assistant may use without asking.`, reads, (waiting.length > 1 || running.length > 1) && (
            <div className="flex flex-wrap gap-2">
              {waiting.length > 1 && <Button variant="outline" size="sm" disabled={busy} onClick={() => take(waiting, 'reads')}>Accept all {waiting.length} that only read</Button>}
              {running.length > 1 && <Button variant="outline" size="sm" disabled={busy} onClick={() => take(running, null)}>Take back all</Button>}
            </div>
          ))}
          {group('changes', 'Change something', 'These change something there, or the server doesn’t say they only read. Your assistant can’t use them through Homing yet, unless you allow one.', shown.tools.filter((tool) => !tool.onlyReads))}
          {shown.leftOut > 0 && <p className="text-sm text-muted-foreground">It lists {shown.leftOut} more that Homing leaves out, since their names, inputs or descriptions aren’t ones Homing takes, or two tools share a name.</p>}
        </>
      )}
      {problem && <FieldError>{problem}</FieldError>}
    </div>
  );
}

/**
 * What Homing did in a place for you lately, newest first: who it was for and what, when, and where
 * it opens in the service's own app. What you approved sending says it was sent, and a draft that
 * wasn't sent, that Homing moved it to Deleted Items.
 */
function DoneLately({ place, done }: { place: PlaceData; done: DoneData[] }) {
  const id = `done-${place.id}`;
  return (
    <div role="group" aria-labelledby={id} className="flex flex-col gap-2 rounded-lg bg-muted p-3">
      <span id={id} className="text-sm font-semibold">Done for you lately</span>
      <ul className="flex flex-col gap-1.5 text-sm">
        {done.map((one, index) => (
          <li key={index} className="flex flex-wrap items-baseline gap-x-2">
            <span>
              {one.operation === 'send'
                ? place.kind === 'calendar'
                  ? `Sent what ${one.agent ?? 'your assistant'} prepared, once you approved it`
                  : `Sent an email ${one.agent ?? 'your assistant'} wrote, once you approved it`
                : one.operation === 'discard'
                  ? `Moved a draft ${one.agent ?? 'your assistant'} wrote to Deleted Items, as it wasn’t sent`
                  : `${one.agent ?? 'Your assistant'} ${doneSaid[one.operation] ?? 'acted'}`}
              <span className="text-muted-foreground">, {dateOf(one.at)} at {timeOf(one.at)}</span>
            </span>
            {one.link && (
              <a href={one.link} target="_blank" rel="noreferrer" className={cn('rounded-sm font-semibold text-primary-ink hover:underline', focusRing)}>
                Open in Outlook
              </a>
            )}
          </li>
        ))}
      </ul>
    </div>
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

/** "Only for me" in the private tint, saying who can't see what you connect here. */
function OnlyForMe({ space, nobody }: { space: SpaceData; nobody?: string }) {
  return (
    <div className="flex flex-col gap-0.5 rounded-xl bg-private/40 px-4 py-3">
      <span className="flex items-center gap-2 text-base font-semibold">
        <Lock aria-hidden="true" className="size-4 text-private-foreground" />
        Only for me
      </span>
      <span className="pl-6 text-sm text-muted-foreground">
        {nobody ?? (space.private ? 'Nobody else can see it.' : `Nobody else in ${space.name} can see it, what Homing reads from it, or that it’s connected.`)}
      </span>
    </div>
  );
}

/**
 * Connecting your account at a service where each person sets up the app Homing signs in as, such as
 * Slack, only for you: the apps you set up, each by the workspace it's for, and setting one up for
 * another workspace, in three steps opened in place, on the service's own page and here, ending on
 * its sign-in page. Every word is the service's own.
 */
function ConnectOwnApp({ space, connector, actions }: { space: SpaceData; connector: ConnectorData; actions?: ConnectionActions }) {
  const { tenant, registrations = [], setUp } = connector.byPerson!;
  const [open, setOpen] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  const title = `Set up ${connector.name} for ${registrations.length ? 'another' : 'a'} ${tenant.one}`;
  return (
    <Section title={`Connect ${connector.name}`} tone="raised" description={`Sign in on ${connector.vendor}’s own page with an app made for your ${tenant.one}. ${setUp!.may}`}>
      <OnlyForMe space={space} />
      {registrations.length > 0 && (
        <ul className="flex flex-col gap-2">
          {registrations.map((registration) => <OwnApp key={registration.id} connector={connector} registration={registration} actions={actions} />)}
        </ul>
      )}
      {!open && (
        <div>
          <Button ref={opener} variant="outline" size="lg" className={cn(wrapsLabel, 'min-h-11 w-full text-base sm:w-auto sm:px-5')} onClick={() => setOpen(true)}>
            {title}
          </Button>
        </div>
      )}
      {open && (
        <SetUpSteps
          connector={connector}
          title={title}
          go={actions?.ownApp}
          cancel={() => {
            setOpen(false);
            requestAnimationFrame(() => opener.current?.focus());
          }}
        />
      )}
    </Section>
  );
}

/**
 * An app you set up, by the workspace it's for, with Connect, or waiting for its first sign-in, with
 * Sign in. Forgetting it asks first, in place, saying your connection stays.
 */
function OwnApp({ connector, registration, actions }: { connector: ConnectorData; registration: RegistrationData; actions?: ConnectionActions }) {
  const [forgetting, setForgetting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const opener = useRef<HTMLButtonElement>(null);
  const { address } = registration;
  const which = address ?? `your new ${connector.name} app`;
  const go = async () => {
    if (!actions) return;
    setBusy(true);
    setProblem(undefined);
    const answer = await actions.ownApp(connector.id, { registration: registration.id, at: address });
    // On its way to the service, the row stays busy until it's gone.
    if (answer) {
      setProblem(answer.message);
      setBusy(false);
    }
  };
  const forget = async () => {
    if (!actions) return;
    setBusy(true);
    const answer = await actions.forget(registration.id);
    setBusy(false);
    setProblem(answer);
  };
  return (
    <li className="flex flex-col gap-3 rounded-xl bg-muted px-4 py-3">
      <div className="flex items-start gap-3">
        <span className="pt-1"><ServiceMark provider={connector.id} /></span>
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="min-w-0 text-base font-semibold [overflow-wrap:anywhere]">{address ?? `Your ${connector.name} app`}</span>
          <span className="text-sm text-pretty text-muted-foreground">
            {registration.waiting
              ? `Waiting for your first sign-in. If your ${connector.byPerson!.tenant.one} approves apps first, ${connector.vendor} sent its owners a request: sign in once they approve.`
              : `Set up by you. If you delete the app in ${connector.vendor}, forget it here too.`}
          </span>
        </div>
      </div>
      {actions && !forgetting && (
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" size="sm" disabled={busy} onClick={go}>{registration.waiting ? `Sign in to ${connector.name}` : 'Connect'}</Button>
          <Button ref={opener} variant="outline" size="sm" disabled={busy} onClick={() => setForgetting(true)}>Forget</Button>
        </div>
      )}
      {actions && forgetting && (
        <div role="group" aria-label={`Forget ${which}`} className="flex flex-col gap-3 rounded-lg bg-card p-3">
          <p className="text-sm text-pretty">
            {address
              ? `Homing forgets the app for ${address}. Your connection made with it stays, and works until ${connector.vendor} stops it. To sign in there again, set up ${connector.name} for the ${connector.byPerson!.tenant.one} again.`
              : `Homing forgets this app. To connect, set up ${connector.name} for your ${connector.byPerson!.tenant.one} again.`}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" size="sm" disabled={busy} autoFocus onClick={() => {
              setForgetting(false);
              requestAnimationFrame(() => opener.current?.focus());
            }}>Keep it</Button>
            <Button variant="destructive" size="sm" disabled={busy} onClick={forget}>Forget the app</Button>
          </div>
        </div>
      )}
      {busy && !problem && !forgetting && <p role="status" className="text-sm text-muted-foreground">Opening {connector.vendor}’s sign-in…</p>}
      {problem && <FieldError>{problem}</FieldError>}
    </li>
  );
}

/**
 * Setting up an app at the service, in three numbered steps: creating it on the service's own page,
 * with everything filled in, in a new tab; copying back what identifies it, which Homing checks only
 * for its shape and keeps sealed; and signing in with it, which saves it and goes there in one go.
 */
function SetUpSteps({ connector, title, go, cancel }: { connector: ConnectorData; title: string; go?: ConnectionActions['ownApp']; cancel: () => void }) {
  const setUp = connector.byPerson!.setUp!;
  const tenant = connector.byPerson!.tenant.one;
  const [clientId, setClientId] = useState('');
  const [clientSecret, setClientSecret] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<SetUpProblem>();
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!go) return;
    setBusy(true);
    setProblem(undefined);
    const answer = await go(connector.id, { clientId, clientSecret });
    // On its way to the service, the steps stay busy until the page is gone.
    if (answer) {
      setProblem(answer);
      setBusy(false);
    }
  };
  const step = 'flex size-6 shrink-0 items-center justify-center rounded-full bg-accent text-sm font-semibold text-primary-ink';
  return (
    <form role="group" aria-label={title} className="flex flex-col gap-5 rounded-xl bg-muted p-4" onSubmit={submit} noValidate>
      <ol className="flex flex-col gap-5">
        <li className="flex gap-3">
          <span aria-hidden="true" className={step}>1</span>
          <div className="flex min-w-0 flex-col gap-2">
            <span className="text-base font-semibold">Create the app in {connector.vendor}.</span>
            <span className="text-sm text-pretty text-muted-foreground">
              {connector.vendor} opens with everything filled in. Choose your {tenant} and press Create. You need to be a full member there, not a guest.
            </span>
            <a href={setUp.page} target="_blank" rel="noreferrer" className={cn('inline-flex w-fit items-center gap-1.5', inlineLink)}>
              Open {connector.vendor}<ExternalLink aria-hidden="true" className="size-4" />
            </a>
          </div>
        </li>
        <li className="flex gap-3">
          <span aria-hidden="true" className={step}>2</span>
          <div className="flex min-w-0 flex-1 flex-col gap-3">
            <span className="text-base font-semibold">Under {setUp.where}, copy these here.</span>
            <Field data-invalid={problem?.field === 'clientId' || undefined}>
              <FieldLabel htmlFor={`${connector.id}-client-id`}>{setUp.clientId}</FieldLabel>
              <Input id={`${connector.id}-client-id`} autoComplete="off" spellCheck={false} className="h-11" value={clientId} maxLength={200} onChange={(event) => setClientId(event.target.value)} aria-invalid={problem?.field === 'clientId' || undefined} aria-describedby={problem?.field === 'clientId' ? `${connector.id}-client-id-problem` : undefined} disabled={busy} />
              {problem?.field === 'clientId' && <FieldError id={`${connector.id}-client-id-problem`}>{problem.message}</FieldError>}
            </Field>
            <Field data-invalid={problem?.field === 'clientSecret' || undefined}>
              <FieldLabel htmlFor={`${connector.id}-client-secret`}>{setUp.clientSecret}</FieldLabel>
              <Input id={`${connector.id}-client-secret`} type="password" autoComplete="off" spellCheck={false} className="h-11" value={clientSecret} maxLength={200} onChange={(event) => setClientSecret(event.target.value)} aria-invalid={problem?.field === 'clientSecret' || undefined} aria-describedby={problem?.field === 'clientSecret' ? `${connector.id}-client-secret-problem` : undefined} disabled={busy} />
              {problem?.field === 'clientSecret' && <FieldError id={`${connector.id}-client-secret-problem`}>{problem.message}</FieldError>}
            </Field>
          </div>
        </li>
        <li className="flex gap-3">
          <span aria-hidden="true" className={step}>3</span>
          <div className="flex min-w-0 flex-col gap-2">
            <span className="text-base font-semibold">Sign in to {connector.name}.</span>
            <span className="text-sm text-pretty text-muted-foreground">Only you can use this app.</span>
          </div>
        </li>
      </ol>
      <div className="flex flex-col gap-2 sm:flex-row-reverse sm:justify-end">
        <Button type="submit" size="lg" className="h-11 w-full text-base sm:w-auto sm:px-5" disabled={busy || !clientId.trim() || !clientSecret.trim()}>
          Sign in to {connector.name}
        </Button>
        <Button type="button" variant="outline" size="lg" className="h-11 w-full text-base sm:w-auto sm:px-5" disabled={busy} onClick={cancel}>Cancel</Button>
      </div>
      {busy && !problem && <p role="status" className="text-sm text-muted-foreground">Opening {connector.vendor}’s sign-in…</p>}
      {problem && !problem.field && <FieldError>{problem.message}</FieldError>}
    </form>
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

/** How many places to choose from show at once, and from how many on a filter is offered. */
const choicesShown = 50;
const filterFrom = 10;

/**
 * Adding places of one kind from one of your accounts, such as its repositories: what it reaches now,
 * by name, on request, with those already here marked, a filter when the list is long, and where on
 * the service's own page you let Homing reach more. One the service stopped letting Homing into asks
 * you to sign in again first.
 */
function ChooseFrom({ space, account, kind, open, requested, actions }: { space: SpaceData; account: ConnectionData; kind: ConnectorData['chosen'][number]; open: boolean; requested: boolean; actions?: ConnectionActions }) {
  const here = space.personal ? 'your personal space' : space.name;
  const [list, setList] = useState<PlaceToChooseData[]>();
  const [cut, setCut] = useState(false);
  const [asking, setAsking] = useState(false);
  const [problem, setProblem] = useState<string>();
  const [filter, setFilter] = useState('');
  const [shown, setShown] = useState(choicesShown);
  const [adding, setAdding] = useState<string>();
  const [added, setAdded] = useState<string>();
  const [refused, setRefused] = useState<{ resource: string; text: string }>();
  const [busy, setBusy] = useState(false);
  const [signInProblem, setSignInProblem] = useState<string>();
  const opened = useRef<HTMLDivElement>(null);
  const usable = account.status === 'connected';
  const look = async (focus: boolean) => {
    if (!actions) return;
    setAsking(true);
    setProblem(undefined);
    const answer = await actions.toChoose(account.id, kind.kind);
    setAsking(false);
    if ('problem' in answer) return setProblem(answer.problem);
    setList(answer.places);
    setCut(Boolean(answer.cut));
    // Whoever asked for the list lands on it; just back from connecting, it's brought into view.
    requestAnimationFrame(() => (focus ? opened.current?.focus() : opened.current?.scrollIntoView({ block: 'center' })));
  };
  // Just back from connecting, the list is what comes next.
  useEffect(() => {
    if (open && usable) void look(false);
  }, []);
  const add = async (place: PlaceToChooseData) => {
    if (!actions) return;
    setAdding(place.resource);
    setRefused(undefined);
    const answer = await actions.choose(account.id, kind.kind, place.resource);
    setAdding(undefined);
    if (answer) return setRefused({ resource: place.resource, text: answer });
    setList((now) => now?.map((one) => (one.resource === place.resource ? { ...one, added: true } : one)));
    setAdded(place.name);
  };
  const signIn = async () => {
    if (!actions) return;
    setBusy(true);
    const answer = await actions.connect(account.id, false, account.provider);
    if (answer) {
      setSignInProblem(answer);
      setBusy(false);
    }
  };
  const words = filter.trim().toLowerCase();
  const matching = list?.filter((place) => place.name.toLowerCase().includes(words)) ?? [];
  const id = `choose-${account.id}-${kind.kind}`;
  // To the service's page and back, where the list opens again by itself.
  const more = kind.more && account.provider && (
    <a href={moreAddress(account.provider, space, kind.kind)} className={inlineLink}>
      {cut ? `let Homing into fewer ${kind.places} on ${account.vendor}` : list?.length ? `Let Homing into more ${kind.places} on ${account.vendor}` : `Let Homing into ${kind.places} on ${account.vendor}`}
    </a>
  );
  return (
    <div role="group" aria-labelledby={`${id}-account`} className="flex flex-col gap-3 rounded-xl bg-muted px-4 py-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <ServiceMark provider={account.provider} />
        <span id={`${id}-account`} className="min-w-0 flex-1 text-base font-semibold [overflow-wrap:anywhere]">{account.address}</span>
        {usable && !list && !problem && actions && (
          <Button variant="outline" size="sm" disabled={asking} onClick={() => look(true)}>Choose {kind.places}</Button>
        )}
      </div>
      {!usable && (
        <div className="flex flex-col items-start gap-2">
          <p className="text-sm text-destructive">{account.vendor} stopped letting Homing in, so you can’t add {kind.places} from it until you sign in again.</p>
          {actions && <Button variant="outline" size="sm" disabled={busy} onClick={signIn}>Sign in again</Button>}
          {signInProblem && <FieldError>{signInProblem}</FieldError>}
        </div>
      )}
      {asking && <p role="status" className="text-sm text-muted-foreground">Asking {account.vendor} for the {kind.places} {account.address} reaches…</p>}
      {problem && !asking && usable && (
        <div className="flex flex-col items-start gap-2">
          <FieldError>{problem}</FieldError>
          <Button variant="outline" size="sm" onClick={() => look(true)}>Try again</Button>
        </div>
      )}
      {usable && list && list.length === 0 && !asking && (
        <div ref={opened} tabIndex={-1} className="flex flex-col items-start gap-2 rounded-sm outline-none">
          <p className="text-sm text-pretty">There are no {kind.places} to add yet: on {account.vendor}, Homing isn’t let into any that {account.address} can read.</p>
          {/* Just back from asking an organization's owners, the line at the top says they approve it. */}
          {more && <p className="text-sm text-pretty text-muted-foreground">{more}.{!requested && ' In an organization, its owners may need to approve it first.'}</p>}
          <Button variant="outline" size="sm" onClick={() => look(true)}>Look again</Button>
        </div>
      )}
      {usable && list && list.length > 0 && (
        <div ref={opened} tabIndex={-1} aria-label={`The ${kind.places} ${account.address} reaches`} className="flex flex-col gap-2 rounded-sm outline-none">
          {/* More than one answer lists: the list says so, and how to find one that isn't in it. */}
          {cut && (
            <p className="text-sm text-pretty text-muted-foreground">
              {account.address} reaches more {kind.places} than Homing lists at once, so these are {list.length.toLocaleString('en-US')} of them. Filter by name to find yours{more ? <>, and if it isn’t among them, {more}</> : ''}.
            </p>
          )}
          {list.length > filterFrom && (
            <>
              <label htmlFor={`${id}-filter`} className="sr-only">Filter the {kind.places} by name</label>
              <Input id={`${id}-filter`} type="search" value={filter} onChange={(event) => { setFilter(event.target.value); setShown(choicesShown); }} placeholder="Filter by name" />
            </>
          )}
          {matching.length === 0 ? (
            <p className="text-sm">None of them has “{filter.trim()}” in its name.</p>
          ) : (
            <ul className="flex flex-col gap-1.5">
              {matching.slice(0, shown).map((place) => (
                <li key={place.resource} className="flex flex-col gap-1 rounded-lg bg-card py-1 pr-1 pl-3">
                  <div className="flex min-h-8 items-center gap-3">
                    <span className="min-w-0 flex-1 text-sm [overflow-wrap:anywhere]">{place.name}</span>
                    {place.added ? (
                      <span className="flex items-center gap-1 pr-2 text-sm text-muted-foreground">
                        <Check aria-hidden="true" className="size-4" />Added
                      </span>
                    ) : (
                      <Button variant="outline" size="sm" aria-label={`Add ${place.name} to ${here}`} disabled={adding !== undefined} onClick={() => add(place)}>Add</Button>
                    )}
                  </div>
                  {refused?.resource === place.resource && <FieldError className="pb-1">{refused.text}</FieldError>}
                </li>
              ))}
            </ul>
          )}
          {matching.length > shown && (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
              <p className="text-sm text-muted-foreground">Showing 1–{shown} of {matching.length.toLocaleString('en-US')} {kind.places}.</p>
              <Button variant="outline" size="sm" onClick={() => setShown(shown + choicesShown)}>Show {Math.min(choicesShown, matching.length - shown)} more</Button>
            </div>
          )}
          {more && !cut && <p className="text-sm text-pretty text-muted-foreground">Not in the list? {more}.</p>}
          <p role="status" className="sr-only">{added && `${added} is added to ${here}, only for you.`}</p>
        </div>
      )}
    </div>
  );
}

/** The service's mark beside what's connected: Microsoft's and GitHub's own, for Slack a plain sign of a channel, and for any other a plain sign of a connection, until its own is added. */
function ServiceMark({ provider }: { provider?: string }) {
  if (provider === undefined || provider === 'microsoft') return <MicrosoftLogo />;
  if (provider === 'github') return <GitHubLogo />;
  if (provider === 'slack') return <Hash aria-hidden="true" className="size-4 text-muted-foreground" />;
  return <Plug aria-hidden="true" className="size-4 text-muted-foreground" />;
}

/**
 * Without Microsoft set up, whoever looks after Homing learns how, with what people can connect until
 * then, such as Slack, and nobody is offered what can't work.
 */
function NotSetUp({ looksAfter, others }: { looksAfter: boolean; others: string[] }) {
  if (!looksAfter) {
    return <p className="text-base">Nothing can be connected on this Homing yet. Whoever looks after it can set up Microsoft 365.</p>;
  }
  return (
    <Section title="Microsoft 365 isn’t set up yet" tone="raised" description={`To let people connect their Microsoft 365 or Outlook.com mailbox, register this Homing with Microsoft and add its settings. Until then, ${others.length ? `people can connect only ${listed(others)}` : 'nobody can connect anything here'}.`}>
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
