import { useRef, useState, type FormEvent, type ReactNode } from 'react';
import { ArrowUpRight, ChevronRight, ExternalLink, Lock, Plug } from 'lucide-react';
import { cn } from 'cn';
import { RadioCards } from '@/components/radio-cards';
import { focusRing, wrapsLabel } from '@/components/screen';
import { ServiceMark } from '@/components/service-mark';
import { Button, buttonVariants } from '@/components/ui/button';
import { Field, FieldError, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import type { CatalogEntry, ListedYours, OwnApp, OwnApps, StartStep } from '@/lib/catalog';
import { nameOf, spaceNamed, type ConnectionNotice, type ServiceSignIn } from '@/lib/connections';
import { Link } from '@/lib/router';
import type { SpaceSummary } from '@/lib/spaces';
import type { StartedIn } from '@/screens/catalog';
import { Notice, notices, serviceNotices } from '@/screens/connection-parts';

/**
 * Starts connecting, with what the page chose: a region, whether to let Homing act, another account,
 * one of your apps there, by the workspace it's for, or one you just set up, or an address and your
 * name for it.
 */
export type Start = (body: Record<string, unknown>, at?: string) => Promise<StartStep>;

/** Forgets an app you set up at a service, such as Slack, or says why not. Connections made with it stay. */
export type Forget = (registration: string) => Promise<string | undefined>;

/** Offers an app you set up to a space, or with null, stops offering it, or says why not. Connections made with it stay. */
export type Offer = (registration: string, space: string | null) => Promise<string | undefined>;

/** In a sample, a row's question asked already: offering an app, or no longer. */
export type Asking = { app: string; asking: 'offer' | 'stop' };

/**
 * Connecting a service in Homing's list: a decision under its mark, "Connect Linear to Homing?", with
 * what your assistant can then do, where you'll sign in and through what, what the service asks of
 * you first, and "Only for me". A mailbox, Microsoft 365's or Google's, asks what Homing may do
 * there, a service with servers by region which is yours, and one where you set up the app Homing
 * signs in as, such as Slack, which of the apps you may use, yours or one offered to you, or to set
 * one up, and offering yours to a space. Yours there already are listed first, since this connects another.
 * When the service's server names another sign-in page than Homing's list has, nothing opens until
 * you've seen it. Back from the service with nothing connected, a line at the top says why.
 */
export function AddConnection({ entry, space, notice, at, start, forget, offer, you, spaces = [], initial, settingUp: initialSettingUp, asking }: {
  entry: CatalogEntry;
  space?: StartedIn;
  notice?: ConnectionNotice;
  /** With an app you may use, the workspace it's for, where the line said on coming back can name it. */
  at?: string;
  start?: Start;
  forget?: Forget;
  offer?: Offer;
  /** Your name, as those you offer an app to see it. */
  you?: string;
  /** Your spaces, for choosing which to offer an app to. */
  spaces?: SpaceSummary[];
  /** What starting came to, as a sample shows it. */
  initial?: StartStep;
  /** Setting up an app, open, with what's pasted, as a sample shows it. */
  settingUp?: { clientId: string; clientSecret: string };
  asking?: Asking;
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
  const own = entry.byPerson;
  const shown = notice && ((service && serviceNotices[notice]) || notices(service ? entry.name : entry.vendor, undefined, undefined, undefined, own ? { words: ownWords(own), at } : undefined)[notice]);
  const another = entry.yours.length > 0;
  const [setUp, setSetUp] = useState(initialSettingUp);
  const mailbox = mailboxes.includes(entry.connector);

  const go = async (chosen: Record<string, unknown> = {}, workspace?: string) => {
    if (!start) return;
    setBusy(true);
    setStep(undefined);
    const answer = await start({ entry: entry.id, ...(region && { region }), ...(act === 'act' && { act: true }), ...(service && another && { another: true }), ...chosen }, workspace);
    // On its way to the service's page, the page stays busy until it's gone.
    if ('going' in answer) return;
    setBusy(false);
    setStep(answer);
  };
  const moved = step && 'signIn' in step ? step.signIn : undefined;
  const problemOf = step && 'problem' in step ? step.problem : undefined;
  // What you pasted to set up an app is said under its field.
  const pasted = problemOf?.field === 'clientId' || problemOf?.field === 'clientSecret' ? problemOf : undefined;
  const problem = pasted ? undefined : problemOf?.message;
  const cancel = <Link href={`/connections/add${inSpace}`} className={cn(buttonVariants({ variant: 'outline', size: 'lg' }), 'h-11 text-base sm:px-5')}>Cancel</Link>;

  return (
    <Decision mark={<ServiceMark provider={entry.connector} mark={entry.mark} name={entry.name} size="lg" />} notice={shown && <Notice shown={shown} />}>
      <div className="flex flex-col gap-3">
        <h1 className="text-2xl font-semibold tracking-tight text-balance">Connect {entry.name} to Homing?</h1>
        <p className="text-base text-pretty">{whatThen(entry)}</p>
        {entry.note && <p className="text-base text-pretty">{entry.note}</p>}
      </div>
      {mailbox && (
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
      {own && (
        <OwnAppChoices
          entry={entry}
          own={own}
          busy={busy}
          signIn={(app) => go({ registration: app.id }, app.address ?? undefined)}
          forget={forget}
          offer={offer}
          you={you}
          spaces={spaces}
          asking={asking}
          setUp={setUp}
          open={() => setSetUp({ clientId: '', clientSecret: '' })}
          close={() => {
            setSetUp(undefined);
            setStep(undefined);
          }}
          change={setSetUp}
          submit={() => setUp && go({ clientId: setUp.clientId, clientSecret: setUp.clientSecret })}
          problem={pasted}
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
        {entry.connector === 'google' && <p className="text-sm text-pretty text-muted-foreground">If your organization uses Google Workspace, its admin may need to trust Homing first.</p>}
      </div>
      <OnlyForMe space={space} />
      {another && <YoursThere entry={entry} />}
      {moved ? (
        <SignInElsewhere signIn={moved} said={`${entry.name}’s server now says you sign in at`} cancel={() => setStep(undefined)} />
      ) : own ? (
        // Signing in with one of your apps is on its row; with one you set up here, it ends the steps.
        <Actions
          cancel={cancel}
          main={setUp && (
            <Button type="submit" form="own-app" size="lg" className={cn(wrapsLabel, 'min-h-11 text-base sm:px-5')} disabled={busy || !start || !setUp.clientId.trim() || !setUp.clientSecret.trim()}>
              Sign in at {entry.vendor}<ArrowUpRight data-icon="inline-end" />
            </Button>
          )}
        />
      ) : (
        <Actions
          cancel={cancel}
          main={
            <Button size="lg" className={cn(wrapsLabel, 'min-h-11 text-base sm:px-5')} disabled={busy || !start} onClick={() => go()}>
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

/** The connectors of a mailbox and its calendar, which ask what Homing may do there as you connect. */
const mailboxes = ['microsoft', 'google'];

/** What your assistant can then do there, as the decision says it. */
function whatThen(entry: CatalogEntry): string {
  if (mailboxes.includes(entry.connector)) return 'Your assistant can then learn from your mailbox when you ask it to. Choose what Homing may do there.';
  if (entry.connector === 'slack') return 'Homing may then search and read your messages when your assistant asks. It posts nothing until you let it act for you, and then only what you approve.';
  if (entry.chosen.length) return `Your assistant can then read the ${entry.chosen[0].places} you add, when it asks Homing to.`;
  if (entry.connector !== 'service') return `Your assistant can then use what ${entry.name} offers there.`;
  return `Your assistant can then use what ${entry.name} offers there${entry.does ? `, such as ${entry.does}` : ''}. Each thing it can do asks you first, in the conversation, until you allow it.`;
}

/** Where you'll sign in: a listed service's sign-in host, or a system's own page. */
function signInSaid(entry: CatalogEntry, host: string | undefined): ReactNode {
  if (entry.connector === 'service') {
    return <>You’ll sign in at <strong className="font-semibold">{host}</strong>, on {entry.name}’s own page. Homing never sees your password.</>;
  }
  const page = <strong className="font-semibold">{entry.vendor}’s own page</strong>;
  if (mailboxes.includes(entry.connector)) return <>You’ll sign in on {page}, with a work or personal account. Homing never sees your password.</>;
  if (entry.byPerson) return <>You’ll sign in on {page}, with an app made in your {entry.byPerson.tenant.one}. Homing never sees your password.</>;
  if (entry.chosen.length) return <>You’ll sign in on {page}, then add the {entry.chosen[0].places} Homing may read, each to the space it’s for. Homing never sees your password.</>;
  return <>You’ll sign in on {page}. Homing never sees your password.</>;
}

/** What comes after signing in: choosing the spaces, or for a service whose places you choose, choosing those. Started in a space, it's used there. */
function nextSaid(entry: CatalogEntry, space?: StartedIn): string {
  const here = space && spaceNamed(space);
  if (entry.chosen.length) return `Next, you add the ${entry.chosen[0].places} Homing may read${here ? ` in ${here}` : ''}.`;
  return here ? `It will be used in ${here}.` : 'Next, you choose the spaces to use it in.';
}

/** A service's words for the app you set up there, for what's said on coming back. */
const ownWords = (own: OwnApps) => ({ tenant: own.tenant, clientId: own.setUp.clientId, clientSecret: own.setUp.clientSecret });

/**
 * At a service where you set up the app Homing signs in as, such as Slack, the step before signing
 * in: the apps you may use there, each by the workspace it's for, yours first, with Sign in, and
 * yours with Forget and offering it to a space, or waiting for its first sign-in, then those offered
 * to you; and setting one up for another workspace, in three numbered steps opened in place: on the
 * service's own page, with everything filled in, in a new tab; copying back what identifies it,
 * which Homing checks only for its shape and keeps sealed; and signing in with it, the page's main
 * action, which saves it and goes there in one go. Every word is the service's own.
 */
function OwnAppChoices({ entry, own, busy, signIn, forget, offer, you, spaces, asking, setUp, open, close, change, submit, problem }: {
  entry: CatalogEntry;
  own: OwnApps;
  busy: boolean;
  signIn: (app: OwnApp) => void;
  forget?: Forget;
  offer?: Offer;
  you?: string;
  spaces: SpaceSummary[];
  asking?: Asking;
  setUp?: { clientId: string; clientSecret: string };
  open: () => void;
  close: () => void;
  change: (setUp: { clientId: string; clientSecret: string }) => void;
  submit: () => void;
  problem?: { field?: string; message: string };
}) {
  const opener = useRef<HTMLButtonElement>(null);
  const tenant = own.tenant.one;
  const title = `Set up ${entry.name} for ${own.registrations.length ? 'another' : 'a'} ${tenant}`;
  return (
    <div className="flex flex-col gap-3">
      {own.registrations.length > 0 && (
        <div role="group" aria-labelledby="own-apps" className="flex flex-col gap-2">
          <p id="own-apps" className="text-base font-semibold">{own.registrations.every((app) => app.mine) ? `Your ${entry.name} apps` : `${entry.name} apps you can use`}</p>
          <ul className="flex flex-col gap-2">
            {own.registrations.map((app) => (
              <OwnAppRow
                key={app.id}
                entry={entry}
                tenant={tenant}
                app={app}
                busy={busy}
                signIn={() => signIn(app)}
                forget={forget}
                offer={offer}
                you={you}
                spaces={spaces}
                initial={asking?.app === app.id ? asking.asking : undefined}
              />
            ))}
          </ul>
        </div>
      )}
      {setUp ? (
        <SetUpSteps
          entry={entry}
          own={own}
          title={title}
          busy={busy}
          setUp={setUp}
          change={change}
          submit={submit}
          problem={problem}
          cancel={() => {
            close();
            requestAnimationFrame(() => opener.current?.focus());
          }}
        />
      ) : (
        <Button ref={opener} variant="outline" size="lg" className={cn(wrapsLabel, 'min-h-11 w-full text-base sm:w-fit sm:px-5')} disabled={busy} onClick={open}>
          {title}
        </Button>
      )}
    </div>
  );
}

/**
 * An app you may use, by the workspace it's for. Yours, or waiting for its first sign-in, has Forget,
 * and once signed in, is offered to a space or may be. Offered while you can't open the space, or
 * it's archived, it says so without naming the space, and you may still stop offering it. Offering
 * it, no longer offering it and forgetting it each ask first, in place. One offered to you says who
 * offered it and what they may see in the service. Each has Sign in.
 */
function OwnAppRow({ entry, tenant, app, busy, signIn, forget, offer, you, spaces, initial }: {
  entry: CatalogEntry;
  tenant: string;
  app: OwnApp;
  busy: boolean;
  signIn: () => void;
  forget?: Forget;
  offer?: Offer;
  you?: string;
  spaces: SpaceSummary[];
  initial?: Asking['asking'];
}) {
  const [asking, setAsking] = useState<'forget' | Asking['asking'] | undefined>(initial);
  const [working, setWorking] = useState(false);
  const [problem, setProblem] = useState<string>();
  const opener = useRef<HTMLButtonElement>(null);
  const offerOpener = useRef<HTMLButtonElement>(null);
  const { address } = app;
  const stop = (from = opener) => {
    setAsking(undefined);
    requestAnimationFrame(() => from.current?.focus());
  };
  const act = async (done: Promise<string | undefined>, from = opener) => {
    setWorking(true);
    const answer = await done;
    // Done, the list was read again, and the row says how it stands now, or is gone.
    setWorking(false);
    setProblem(answer);
    stop(from);
  };
  const said = app.waiting
    ? `Waiting for your first sign-in. If your ${tenant} approves apps first, ${entry.vendor} sent its owners a request: sign in once they approve.`
    : app.mine
      ? `Set up by you. If you delete the app in ${entry.vendor}, forget it here too.`
      : `Offered to ${app.offered?.name}’s members by ${app.by}. ${entry.vendor} lets in only people in this ${tenant}, and ${app.by} may see there that you signed in with this app.`;
  const offered = app.offered !== null || app.dormant;
  const offering = app.mine && !app.waiting && offer && (offered || app.offerTo.length > 0);
  return (
    <li className="flex flex-col gap-3 rounded-xl bg-muted px-4 py-3">
      <div className="flex flex-wrap items-start gap-x-3 gap-y-2">
        <div className="flex min-w-0 flex-1 basis-56 flex-col gap-0.5">
          <span className="text-base font-semibold [overflow-wrap:anywhere]">{address ?? `Your ${entry.name} app`}</span>
          <span className="text-sm text-pretty text-muted-foreground [overflow-wrap:anywhere]">{said}</span>
        </div>
        {!asking && (
          <div className="flex gap-2">
            {app.mine && <Button ref={opener} variant="outline" size="sm" disabled={busy || working || !forget} onClick={() => setAsking('forget')}>Forget</Button>}
            <Button size="sm" className={cn(wrapsLabel, 'min-h-8 py-1')} disabled={busy || working} onClick={signIn}>Sign in<ArrowUpRight data-icon="inline-end" /></Button>
          </div>
        )}
      </div>
      {offering && !asking && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          {offered && (
            <span className="min-w-0 flex-1 basis-40 text-sm text-pretty [overflow-wrap:anywhere]">
              {app.offered ? `Offered to ${app.offered.name}’s members.` : 'Offered to a space, but not now: you can’t open it, it’s archived, or nobody else can open it.'}
            </span>
          )}
          <Button ref={offerOpener} variant="outline" size="sm" disabled={busy || working} onClick={() => setAsking(offered ? 'stop' : 'offer')}>
            {offered ? 'Stop offering' : 'Offer to a space…'}
          </Button>
        </div>
      )}
      {asking === 'offer' && offer && address && (
        <OfferAsked
          entry={entry}
          address={address}
          you={you}
          spaces={spaces}
          offerTo={app.offerTo}
          working={working}
          cancel={() => stop(offerOpener)}
          offer={(space) => act(offer(app.id, space), offerOpener)}
        />
      )}
      {asking === 'stop' && offer && offered && (
        <div role="group" aria-label={app.offered ? `Stop offering ${address} to ${app.offered.name}’s members` : `Stop offering ${address}`} className="flex flex-col gap-3 rounded-lg bg-card p-3">
          <p className="text-sm text-pretty [overflow-wrap:anywhere]">
            Homing stops offering it{app.offered && ` to ${app.offered.name}’s members`}. People who connected with it keep their connection. To end theirs, delete the app in {entry.vendor}, which ends yours too.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" size="sm" disabled={working} autoFocus onClick={() => stop(offerOpener)}>Keep offering</Button>
            <Button variant="destructive" size="sm" disabled={working} onClick={() => act(offer(app.id, null), offerOpener)}>Stop offering</Button>
          </div>
        </div>
      )}
      {asking === 'forget' && forget && (
        <div role="group" aria-label={`Forget ${address ?? `your ${entry.name} app`}`} className="flex flex-col gap-3 rounded-lg bg-card p-3">
          <p className="text-sm text-pretty">
            {address
              ? `Homing forgets the app for ${address}. Your connection made with it stays, and works until ${entry.vendor} stops it. To sign in there again, set up ${entry.name} for the ${tenant} again.`
              : `Homing forgets this app. To connect, set up ${entry.name} for your ${tenant} again.`}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" size="sm" disabled={working} autoFocus onClick={() => stop()}>Keep it</Button>
            <Button variant="destructive" size="sm" disabled={working} onClick={() => act(forget(app.id))}>Forget the app</Button>
          </div>
        </div>
      )}
      {problem && <FieldError>{problem}</FieldError>}
    </li>
  );
}

/**
 * Offering an app you set up, asked first, in place: which one space, when you may offer it to more
 * than one, each with where it sits, then what its members see and may do with it, and what they don't.
 */
function OfferAsked({ entry, address, you, spaces, offerTo, working, cancel, offer }: {
  entry: CatalogEntry;
  address: string;
  you?: string;
  spaces: SpaceSummary[];
  offerTo: { id: string; name: string }[];
  working: boolean;
  cancel: () => void;
  offer: (space: string) => void;
}) {
  const [chosen, setChosen] = useState<string | undefined>(offerTo.length === 1 ? offerTo[0].id : undefined);
  const space = offerTo.find((one) => one.id === chosen);
  // Where each sits, as the sidebar has it, when it's in a space you can open.
  const above = (id: string) => {
    const parent = spaces.find((summary) => summary.id === spaces.find((summary) => summary.id === id)?.parentId);
    return parent && `In ${parent.personal ? 'your personal space' : parent.name}`;
  };
  const question = space ? `Offer ${address} to ${space.name}’s members?` : `Offer ${address} to a space’s members?`;
  return (
    <div role="group" aria-label={question} className="flex flex-col gap-3 rounded-lg bg-card p-3">
      <p className="text-sm font-semibold [overflow-wrap:anywhere]">{question}</p>
      {offerTo.length > 1 && (
        <RadioCards
          label="The space to offer it to"
          surface="muted"
          stacked
          value={chosen}
          onChange={setChosen}
          disabled={working}
          options={offerTo.map((one) => ({ value: one.id, label: <span className="min-w-0 [overflow-wrap:anywhere]">{one.name}</span>, detail: above(one.id) }))}
        />
      )}
      <p className="text-sm text-pretty [overflow-wrap:anywhere]">
        Everyone who can open {space?.name ?? 'that space'}, now and later, sees “{address}, offered by {you ?? 'you'}” here and can connect their own {entry.name} with your app. {entry.vendor} lets in only people in {address}. They don’t see your connection or what Homing reads for you, and Homing never tells you who uses it.
      </p>
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" size="sm" disabled={working} autoFocus onClick={cancel}>Cancel</Button>
        <Button size="sm" className={cn(wrapsLabel, 'min-h-8 py-1')} disabled={working || !space} onClick={() => space && offer(space.id)}>
          {space ? `Offer to ${space.name}’s members` : 'Choose a space'}
        </Button>
      </div>
    </div>
  );
}

/** Setting up an app at the service, in three numbered steps, in place, the third the page's main action. */
function SetUpSteps({ entry, own, title, busy, setUp, change, submit, cancel, problem }: {
  entry: CatalogEntry;
  own: OwnApps;
  title: string;
  busy: boolean;
  setUp: { clientId: string; clientSecret: string };
  change: (setUp: { clientId: string; clientSecret: string }) => void;
  submit: () => void;
  cancel: () => void;
  problem?: { field?: string; message: string };
}) {
  const words = own.setUp;
  const step = 'flex size-6 shrink-0 items-center justify-center rounded-full bg-accent text-sm font-semibold text-primary-ink';
  const field = (name: 'clientId' | 'clientSecret') => ({
    id: `own-app-${name}`,
    invalid: problem?.field === name || undefined,
    said: problem?.field === name ? <FieldError id={`own-app-${name}-problem`}>{problem.message}</FieldError> : null,
    describedBy: problem?.field === name ? `own-app-${name}-problem` : undefined,
  });
  const [id, secret] = [field('clientId'), field('clientSecret')];
  return (
    <form
      id="own-app"
      role="group"
      aria-label={title}
      className="flex flex-col gap-5 rounded-xl bg-muted p-4"
      noValidate
      onSubmit={(event: FormEvent) => {
        event.preventDefault();
        submit();
      }}
    >
      <div className="flex items-start justify-between gap-2">
        <p className="min-w-0 text-base font-semibold">{title}</p>
        <Button type="button" variant="ghost" size="sm" className="-mt-0.5 shrink-0" disabled={busy} onClick={cancel}>Close</Button>
      </div>
      <ol className="flex flex-col gap-5">
        <li className="flex gap-3">
          <span aria-hidden="true" className={step}>1</span>
          <div className="flex min-w-0 flex-col gap-2">
            <span className="text-base font-semibold">Create the app in {entry.vendor}.</span>
            <span className="text-sm text-pretty text-muted-foreground">
              {entry.vendor} opens with everything filled in. Choose your {own.tenant.one} and press Create. You need to be a full member there, not a guest.
            </span>
            <a href={words.page} target="_blank" rel="noreferrer" className={cn('inline-flex w-fit items-center gap-1.5 rounded-sm text-base font-semibold text-primary-ink hover:underline', focusRing)}>
              Open {entry.vendor}<ExternalLink aria-hidden="true" className="size-4" />
            </a>
          </div>
        </li>
        <li className="flex gap-3">
          <span aria-hidden="true" className={step}>2</span>
          <div className="flex min-w-0 flex-1 flex-col gap-3">
            <span className="text-base font-semibold">Under {words.where}, copy these here.</span>
            <Field data-invalid={id.invalid}>
              <FieldLabel htmlFor={id.id}>{words.clientId}</FieldLabel>
              <Input id={id.id} autoComplete="off" spellCheck={false} className="h-11 bg-card" value={setUp.clientId} maxLength={200} onChange={(event) => change({ ...setUp, clientId: event.target.value })} aria-invalid={id.invalid} aria-describedby={id.describedBy} disabled={busy} />
              {id.said}
            </Field>
            <Field data-invalid={secret.invalid}>
              <FieldLabel htmlFor={secret.id}>{words.clientSecret}</FieldLabel>
              <Input id={secret.id} type="password" autoComplete="off" spellCheck={false} className="h-11 bg-card" value={setUp.clientSecret} maxLength={200} onChange={(event) => change({ ...setUp, clientSecret: event.target.value })} aria-invalid={secret.invalid} aria-describedby={secret.describedBy} disabled={busy} />
              {secret.said}
            </Field>
          </div>
        </li>
        <li className="flex gap-3">
          <span aria-hidden="true" className={step}>3</span>
          <div className="flex min-w-0 flex-col gap-0.5">
            <span className="text-base font-semibold">Sign in at {entry.vendor}.</span>
            <span className="text-sm text-pretty text-muted-foreground">Only you can use this app until you offer it to a space.</span>
          </div>
        </li>
      </ol>
    </form>
  );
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
