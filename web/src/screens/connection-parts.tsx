import { useEffect, useRef, useState, type ReactNode } from 'react';
import { cn } from 'cn';
import { Check, Copy, Plus, X } from 'lucide-react';
import { changingTools, readingMarked, readingTools } from '@/lib/service-tools';
import { dateOf, focusRing, timeOf, wrapsLabel } from '@/components/screen';
import { Button } from '@/components/ui/button';
import { FieldError } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import type { ConnectionData, ConnectionNotice, ConnectorData, ConversationsToChoose, DoneData, NeverReadData, NeverReadEntry, NoSignature, OwnAppWords, PlaceData, PlaceToChooseData, SavedSignature, ServiceSignIn, ServiceToolData, ServiceToolsData, SignatureData, SuggestedSignature } from '@/lib/connections';
import type { SpaceData } from '@/lib/spaces';

/**
 * What a connection's parts do on its page, through one of its places. Each resolves to a message to
 * show, or nothing when it worked.
 */
export interface PartActions {
  /** Sends you to the service's page, such as Microsoft's, to sign in, or to sign in again for a connection of yours, or to let Homing act for you with it. */
  connect: (again?: string, act?: boolean, service?: string) => Promise<string | undefined>;
  /** Adds a sender, a folder or a conversation to what Homing never reads there, or takes one off. */
  neverRead: (placeId: string, change: 'add' | 'remove', entry: NeverReadEntry) => Promise<string | undefined>;
  /** The conversations you're in at a chat of yours, by name, or those whose name holds the words given, for its never-read list, or why Homing couldn't ask. */
  conversations: (placeId: string, words?: string) => Promise<ConversationsToChoose>;
  /** A signature to suggest for a mailbox of yours, the one the emails you sent lately share, read now and never kept, or why there's none. */
  suggestSignature: (placeId: string) => Promise<SuggestedSignature | { none: NoSignature }>;
  /** Saves the signature Homing adds below what it writes in a mailbox of yours, or with none, takes it away. */
  signature: (placeId: string, saved: SavedSignature) => Promise<string | undefined>;
  /** What one of your services can do, as its MCP server lists it now, or why Homing couldn't ask it. */
  tools: (placeId: string) => Promise<ServiceToolsData>;
  /** Allows tools that only read or that change something, or takes them back, each as it was shown, or says why not. */
  acceptTools: (placeId: string, tools: ServiceToolData[], runs: ServiceToolData['runs']) => Promise<string | undefined>;
  /** The places of a kind one of your accounts reaches, such as its repositories, by name, each saying whether it's in this space already, and whether there are more than Homing lists at once, or why the service couldn't list them. */
  toChoose: (connectionId: string, kind: string) => Promise<{ places: PlaceToChooseData[]; cut?: boolean } | { problem: string }>;
  /** Adds one of them to this space, only for you. */
  choose: (connectionId: string, kind: string, resource: string) => Promise<string | undefined>;
}

/** A link in a sentence, such as to let Homing into more repositories. */
export const inlineLink = cn('rounded-sm font-semibold text-primary-ink hover:underline', focusRing);

/**
 * Said once, after coming back from the service's page, such as Microsoft's, which may be one whose
 * places you choose next, such as repositories, with where you let Homing reach more of them, or one
 * where you set up the app, such as Slack, in its words, with the workspace it's for where known, or
 * after choosing the spaces it's used in, which it names.
 */
export const notices = (vendor: string, chosen?: string, more?: string, where?: string, own?: { words?: OwnAppWords; at?: string }): Record<ConnectionNotice, { text: ReactNode; problem: boolean }> => ({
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
    text: `Nothing was connected: the ${vendor} account you signed in with isn’t in ${own?.at ?? `the ${own?.words?.tenant.one ?? 'workspace'} the app was made in`}.`,
    problem: true,
  },
  app: {
    text: `${vendor} didn’t accept the app’s ${own?.words?.clientId ?? 'Client ID'}, ${own?.words?.clientSecret ?? 'Client Secret'} or settings, so nothing was connected. Whoever set it up can paste them again.`,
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
  used: { text: where ? `Your assistant now uses it in ${where}.` : 'It’s connected, and not used in any space yet.', problem: false },
  unused: { text: 'It’s connected, and not used in any space yet.', problem: false },
});

/** What's said after coming back from a service's own page, where it differs from the rest: the service isn't Homing's to vouch for. */
export const serviceNotices: Partial<Record<ConnectionNotice, { text: ReactNode; problem: boolean }>> = {
  connected: { text: 'Connected. Only you see it.', problem: false },
  declined: { text: 'Nothing was connected, because the service didn’t let Homing in.', problem: true },
  failed: { text: 'The service didn’t connect, so nothing changed. Try again, and if it keeps happening, check the address with whoever runs the service.', problem: true },
  unreachable: { text: 'Homing couldn’t reach the service, so nothing was connected. Try again in a moment.', problem: true },
};

/** Notices that open the places to choose, such as repositories, since choosing is what comes next. */
export const choosingNext: (ConnectionNotice | undefined)[] = ['connected', 'more', 'requested'];

/** The line said on coming back, in the destructive color when nothing happened. */
export function Notice({ shown }: { shown: { text: ReactNode; problem: boolean } }) {
  return shown.problem ? <FieldError className="text-base">{shown.text}</FieldError> : <p role="status" className="text-base">{shown.text}</p>;
}

/**
 * Where a service signs you in, said before you go there: its MCP server names the page, so a server
 * you didn't mean could name someone else's.
 */
export function SignInAt({ signIn, server, cancel }: { signIn: ServiceSignIn; server: string; cancel: () => void }) {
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
 * sentence to give it, with how far back to read, and once reading has begun, how far it has come and
 * the sentence that carries on, which a scheduled task in your assistant can give it too.
 */
export function AskToLearn({ place }: { place: PlaceData }) {
  const [back, setBack] = useState('two years');
  const { address } = place.connection;
  const id = `learn-${place.id}`;
  if (place.reading) {
    return (
      <div className="flex flex-col gap-3">
        <p className="text-base text-pretty">
          Your assistant has read it in order from {dateOf(place.reading.began)} up to {dateOf(place.reading.reached)}. To carry on, give your assistant this, now or in a scheduled task:
        </p>
        <CopySentence sentence={`Carry on learning from my mailbox ${address} in Homing.`} />
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-3">
      <p className="text-base text-pretty">Your assistant learns from this mailbox when you ask it to. To begin, give it this:</p>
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

/** An entry of the never-read list as you see it: a sender, a folder, or a conversation by its name. */
const entryNamed = (what: NeverReadData[number]) => ('sender' in what ? what.sender : 'folder' in what ? what.folder : (what.name ?? what.conversation));

/** Only what names an entry, which taking it off sends. */
const entryOnly = (what: NeverReadData[number]): NeverReadEntry => ('sender' in what ? { sender: what.sender } : 'folder' in what ? { folder: what.folder } : { conversation: what.conversation });

/** Entries of the never-read list, each with who added it and when, and a button to take it off, which asks first. */
function NeverReadChips({ label, entries, busy, take }: { label: string; entries: NeverReadData; busy: boolean; take?: (entry: NeverReadData[number]) => void }) {
  return (
    <ul className="flex flex-wrap gap-1.5" aria-label={label}>
      {entries.map((one) => (
        <li key={JSON.stringify(entryOnly(one))} className="flex items-center gap-0.5 rounded-2xl bg-muted py-0.5 pr-0.5 pl-2.5 text-sm">
          <span className="min-w-0 [overflow-wrap:anywhere]">
            {entryNamed(one)}
            {one.at && <span className="text-muted-foreground"> added by {one.by ?? 'you'}, {dateOf(one.at)}</span>}
          </span>
          {take && (
            <Button variant="ghost" size="icon-xs" aria-label={`Take ${entryNamed(one)} off the list`} className="text-muted-foreground" disabled={busy} onClick={() => take(one)}>
              <X />
            </Button>
          )}
        </li>
      ))}
    </ul>
  );
}

/** Asks, in place, before an entry comes off the never-read list, saying what Homing then reads again. */
function TakingOff({ entry, again, busy, keep, takeOff }: { entry: NeverReadData[number]; again: string; busy: boolean; keep: () => void; takeOff: () => void }) {
  return (
    <div role="alertdialog" aria-label={`Take ${entryNamed(entry)} off the list?`} className="flex flex-col gap-2 rounded-lg bg-muted p-3 text-sm">
      <p>
        <span className="font-semibold">Take {entryNamed(entry)} off the list?</span> {again}, when your assistant asks for it.
      </p>
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" size="sm" disabled={busy} autoFocus onClick={keep}>Keep it</Button>
        <Button variant="destructive" size="sm" disabled={busy} onClick={takeOff}>Take it off</Button>
      </div>
    </div>
  );
}

/**
 * What Homing never reads in a mailbox, for anyone: senders and folders, each with who added it and
 * when, beside those it starts with, and each of which you can take off, which asks first, and a
 * field to add one. Your assistant can add to it; only you take something off.
 */
export function NeverRead({ place, list, change }: { place: PlaceData; list: NeverReadData; change?: PartActions['neverRead'] }) {
  const [entry, setEntry] = useState('');
  const [taking, setTaking] = useState<NeverReadData[number]>();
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
  const folders = list.filter((one) => 'folder' in one);
  const senders = list.filter((one) => 'sender' in one);
  const id = `never-read-${place.id}`;
  const said = 'Homing doesn’t read mail from or to these senders, or in these folders and the folders in them, for anyone. Your assistant can add to the list; only you can take something off.';
  return (
    <div className="flex flex-col gap-4">
      <p className="max-w-[65ch] text-sm text-pretty text-muted-foreground">{said}</p>
      <div className="flex flex-col gap-4 text-sm">
        {([['Folders', folders], ['Senders', senders]] as const).map(([label, entries]) => (
          <div key={label} className="flex flex-col flex-wrap items-start gap-2">
            <span className="text-muted-foreground">{label}</span>
            {entries.length ? <NeverReadChips label={label} entries={entries} busy={busy} take={change && setTaking} /> : <span>none</span>}
          </div>
        ))}
      </div>
      {taking && change && (
        <TakingOff
          entry={taking}
          again={'sender' in taking ? 'Homing then reads mail from and to it again' : 'Homing then reads mail in it again'}
          busy={busy}
          keep={() => setTaking(undefined)}
          takeOff={() => run('remove', entryOnly(taking))}
        />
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
 * What Homing never reads in a chat, for anyone: conversations, each by its name with who added it
 * and when, and each of which you can take off, which asks first. Add a conversation asks the chat
 * for those you're in and lists them by name, those on the list already marked, with a search by name
 * once there are many, or when Homing couldn't list them all, which asks the chat again for those
 * whose name holds the words. Your assistant can add to it; only you take something off.
 */
export function NeverReadChat({ place, account, list, actions }: { place: PlaceData; account: ConnectionData; list: NeverReadData; actions?: Pick<PartActions, 'neverRead' | 'conversations'> }) {
  type Choices = Extract<ConversationsToChoose, { conversations: unknown }>;
  const [taking, setTaking] = useState<NeverReadData[number]>();
  const [problem, setProblem] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [choices, setChoices] = useState<Choices>();
  const [asking, setAsking] = useState(false);
  const [askProblem, setAskProblem] = useState<string>();
  const [search, setSearch] = useState('');
  // What the chat answered for the words searched last, and whether it's still being asked.
  const [found, setFound] = useState<Choices & { words: string }>();
  const [searchProblem, setSearchProblem] = useState<string>();
  const [shown, setShown] = useState(choicesShown);
  const [added, setAdded] = useState<string>();
  const opened = useRef<HTMLDivElement>(null);
  const change = actions?.neverRead;
  const problemSaid = (answer: { problem: 'sign in' | 'unreachable' }) =>
    answer.problem === 'sign in' ? `${account.vendor} needs you to sign in again before Homing can list your conversations.` : `Homing couldn’t reach ${account.vendor} just now. Try again in a moment.`;
  const marked = (conversation: string, listed: boolean) => {
    const mark = <T extends Choices>(now: T | undefined) => now && { ...now, conversations: now.conversations.map((one) => (one.conversation === conversation ? { ...one, listed } : one)) };
    setChoices(mark);
    setFound(mark);
  };
  const takeOff = async (what: NeverReadData[number]) => {
    if (!change) return;
    setBusy(true);
    const answer = await change(place.id, 'remove', entryOnly(what));
    setBusy(false);
    setProblem(answer);
    if (answer) return;
    setTaking(undefined);
    if ('conversation' in what) marked(what.conversation, false);
  };
  const look = async () => {
    if (!actions) return;
    setAsking(true);
    setAskProblem(undefined);
    const answer = await actions.conversations(place.id);
    setAsking(false);
    if ('problem' in answer) return setAskProblem(problemSaid(answer));
    setChoices(answer);
    requestAnimationFrame(() => opened.current?.focus());
  };
  // A moment after you stop typing, the chat is asked for the conversations whose name holds the words.
  const words = search.trim();
  useEffect(() => {
    if (!words || !actions) return;
    let current = true;
    const asked = setTimeout(async () => {
      const answer = await actions.conversations(place.id, words);
      if (!current) return;
      if ('problem' in answer) return setSearchProblem(problemSaid(answer));
      setSearchProblem(undefined);
      setFound({ ...answer, words });
    }, searchAfter);
    return () => {
      current = false;
      clearTimeout(asked);
    };
  }, [words]);
  const add = async (one: { conversation: string; name: string }) => {
    if (!change) return;
    setBusy(true);
    const answer = await change(place.id, 'add', { conversation: one.conversation });
    setBusy(false);
    setProblem(answer);
    if (answer) return;
    marked(one.conversation, true);
    setAdded(one.name);
  };
  // Until the chat answers for the words, those already listed whose name holds them.
  const answered = words && found?.words === words ? found : undefined;
  const lower = words.toLowerCase();
  const matching = answered?.conversations ?? choices?.conversations.filter((one) => one.name.toLowerCase().includes(lower)) ?? [];
  const searching = Boolean(words) && !answered && !searchProblem;
  const cut = (answered ?? choices)?.cut;
  const id = `never-read-${place.id}`;
  const usable = account.status === 'connected';
  return (
    <div className="flex flex-col gap-4">
      <p className="max-w-[65ch] text-sm text-pretty text-muted-foreground">
        Homing doesn’t read messages in these conversations, for anyone, nor what a message elsewhere shares from them. Your assistant can add to the list; only you can take something off.
      </p>
      <div className="flex flex-col flex-wrap items-start gap-2 text-sm">
        <span className="text-muted-foreground">Conversations</span>
        {list.length ? <NeverReadChips label="Conversations" entries={list} busy={busy} take={change && setTaking} /> : <span>none</span>}
      </div>
      {taking && change && <TakingOff entry={taking} again="Homing then reads messages in it again" busy={busy} keep={() => setTaking(undefined)} takeOff={() => takeOff(taking)} />}
      {problem && <FieldError>{problem}</FieldError>}
      {usable && actions && !choices && !askProblem && (
        <Button variant="outline" size="sm" className="self-start" disabled={asking} onClick={look}>Add a conversation</Button>
      )}
      {asking && <p role="status" className="text-sm text-muted-foreground">Asking {account.vendor} for the conversations you’re in…</p>}
      {askProblem && !asking && (
        <div className="flex flex-col items-start gap-2">
          <FieldError>{askProblem}</FieldError>
          <Button variant="outline" size="sm" onClick={look}>Try again</Button>
        </div>
      )}
      {choices && !asking && (
        <div ref={opened} tabIndex={-1} aria-label="The conversations you’re in" className="flex flex-col gap-2 rounded-sm outline-none">
          <p className="text-sm text-muted-foreground">{choices.conversations.length || choices.cut ? `The conversations you’re in on ${account.vendor}:` : `You’re in no conversations on ${account.vendor} that Homing could list.`}</p>
          {cut && (
            <p className="text-sm text-pretty text-muted-foreground">
              Homing couldn’t list every conversation you’re in: there are more than it lists at once, or it couldn’t name them all just now. Search by name to find yours. Your assistant can always add one by the reference of a message in it.
            </p>
          )}
          {(choices.conversations.length > filterFrom || choices.cut) && (
            <>
              <label htmlFor={`${id}-search`} className="sr-only">Search the conversations you’re in by name</label>
              <Input id={`${id}-search`} type="search" value={search} onChange={(event) => { setSearch(event.target.value); setShown(choicesShown); }} placeholder="Search by name" />
            </>
          )}
          <p role="status" className="text-sm text-muted-foreground empty:hidden">{searching ? `Asking ${account.vendor} for those with “${words}” in their name…` : ''}</p>
          {searchProblem && words && <FieldError>{searchProblem}</FieldError>}
          {words && matching.length === 0 && !searching ? (
            <p className="text-sm">None you’re in has “{words}” in its name.</p>
          ) : (
            <ul className="flex flex-col gap-1.5">
              {matching.slice(0, shown).map((one) => (
                <li key={one.conversation} className="flex min-h-8 items-center gap-3 rounded-lg bg-muted py-1 pr-1 pl-3">
                  <span className="min-w-0 flex-1 text-sm [overflow-wrap:anywhere]">{one.name}</span>
                  {one.listed ? (
                    <span className="flex items-center gap-1 pr-2 text-sm text-muted-foreground">
                      <Check aria-hidden="true" className="size-4" />On the list
                    </span>
                  ) : (
                    <Button variant="outline" size="sm" aria-label={`Add ${one.name} to the list`} disabled={busy} onClick={() => add(one)}>Add</Button>
                  )}
                </li>
              ))}
            </ul>
          )}
          {matching.length > shown && (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
              <p className="text-sm text-muted-foreground">Showing 1–{shown} of {matching.length.toLocaleString('en-US')} conversations.</p>
              <Button variant="outline" size="sm" onClick={() => setShown(shown + choicesShown)}>Show {Math.min(choicesShown, matching.length - shown)} more</Button>
            </div>
          )}
          <p role="status" className="sr-only">{added && `${added} is on the list. Homing doesn’t read it any more.`}</p>
        </div>
      )}
    </div>
  );
}

/** How long after you stop typing a search asks the chat, in milliseconds. */
const searchAfter = 300;

/**
 * A signature as it shows in your emails: its HTML, its images shown from what Homing keeps, or its
 * text as written. Its HTML is only what Homing keeps of a signature, so nothing in it runs or
 * fetches anything, and its links don't lead away from here. Within it, in the font Homing writes
 * mail in, the page's own styles give way to the browser's, as in an email, and an image the email
 * shows from the web, which the app never loads, is a small box saying where it's from.
 */
function SignatureShown({ signature, id }: { signature: SignatureData; id?: string }) {
  // A step away from the card it sits on, in the page's tone.
  const tone = 'bg-background';
  if (!signature.html) return <p id={id} className={cn('rounded-lg p-3 text-sm whitespace-pre-line [overflow-wrap:anywhere]', tone)}>{signature.text}</p>;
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
      className={cn('max-w-full overflow-x-auto rounded-lg p-3 text-sm [overflow-wrap:anywhere] [&_*]:[all:revert] [&_a]:pointer-events-none [&_img]:max-w-none', tone)}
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
export function Signature({ place, actions }: { place: PlaceData; actions?: PartActions }) {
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
  const said = 'Homing adds it below every email it writes here, since it can’t use your signature in Outlook. Only you can change it, not your assistant.';
  return (
    <div className="flex flex-col gap-4">
      <p className="max-w-[65ch] text-sm text-pretty text-muted-foreground">{said}</p>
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
        <div className="flex flex-col items-stretch gap-2">
          {saved ? <SignatureShown signature={saved} /> : <p className="text-sm">None yet, so Homing adds none.</p>}
          {actions && <Button ref={opener} variant="outline" size="sm" className="self-start" onClick={open}>{saved ? 'Change' : 'Add signature'}</Button>}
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

/** How many tools of each kind a service shows before Show all, after those that changed since you allowed them, which always show. */
const toolsAtFirst = 5;

/** "1 runs", "3 run": how many tools do something, as the tools' parts say it. */
const runCount = (n: number) => `${n} ${n === 1 ? 'runs' : 'run'}`;

/** Those a button allows, of how many in its group: "all 102", "both", or "the other 3" beside others there. */
const allOf = (n: number, of: number) => (n < of ? `the other ${n}` : n === 2 ? 'both' : `all ${n}`);

/**
 * What a service can do, as its MCP server lists it now, asked when the part shows: its tools that
 * only read, as the server marks them, and those that change something, each with the start of what
 * the server says it does, quoted, and how it stands, those the server changed since you allowed them
 * first. You allow one that only reads, or several in one go, at once; allowing one that changes
 * something, or several in one go, asks first, since they then run without asking you. Any other asks
 * you first, in the conversation. The service goes by its name, or as "its server" for one connected
 * by its address.
 */
export function ServiceTools({ place, service, actions, allowingAll: asked }: {
  place: PlaceData;
  service: string | null;
  actions: PartActions;
  /** Asking whether to allow all that change something, or all of those that changed since you allowed them again, as a sample shows. */
  allowingAll?: 'all' | 'again';
}) {
  const [shown, setShown] = useState<ServiceToolsData>();
  const [allowing, setAllowing] = useState<ServiceToolData>();
  const [allowingAll, setAllowingAll] = useState(asked);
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
      setAllowingAll(undefined);
      setShown(await actions.tools(place.id));
    } else if (tools.length > 1) {
      // None of them was taken, such as one that changed since the page showed it: the list as it is now, when Homing can ask.
      setAllowingAll(undefined);
      const now = await actions.tools(place.id);
      if ('tools' in now) setShown(now);
    }
    setBusy(false);
  };
  const id = `tools-${place.id}`;
  const Named = service ?? 'Its server';
  const named = service ?? 'its server';
  const there = service ? `in ${service}` : 'there';
  const tools = shown && 'tools' in shown ? shown.tools : [];
  const { reads, changed: readsChanged, waiting, running } = readingTools(tools);
  const { changing, changed: changingChanged, waiting: unallowed, running: allowed } = changingTools(tools);
  const allUnallowed = allOf(unallowed.length, changing.length);
  const allChanged = allOf(changingChanged.length, changingChanged.length);
  const row = (tool: ServiceToolData) => {
    const runs = tool.runs !== null;
    // One that lost its only-reads mark since you allowed it is in Change something now, so allowing it again asks first.
    const action = runs ? 'Take back' : tool.changed ? 'Allow again' : 'Always allow';
    return (
      <li key={tool.name} className="flex flex-col gap-2 rounded-xl bg-card py-2.5 pr-2.5 pl-3.5">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 sm:flex-nowrap">
          <div className="flex min-w-0 basis-full flex-col sm:basis-auto sm:flex-1">
            <span className="text-base font-semibold [overflow-wrap:anywhere]">{tool.name}</span>
            {tool.said && <span className="truncate text-sm text-muted-foreground" title={tool.said}>“{tool.said}”</span>}
            {tool.changed && <span className="text-sm text-pretty text-destructive">Changed since you allowed it, so it asks you first again.</span>}
          </div>
          <span className={cn('text-sm whitespace-nowrap', !runs && 'text-muted-foreground')}>{runs ? 'Runs without asking you' : 'Asks you first'}</span>
          <Button
            variant="outline"
            size="sm"
            className="ml-auto shrink-0"
            disabled={busy}
            aria-label={`${action} ${tool.name}`}
            onClick={() => (runs ? take([tool], null) : tool.onlyReads ? take([tool], 'reads') : (setAllowing(tool), setAllowingAll(undefined)))}
          >
            {action}
          </Button>
        </div>
        {allowing?.name === tool.name && (
          <div role="alertdialog" aria-label={`Let ${tool.name} run without asking you?`} className="flex flex-col gap-2 rounded-lg bg-muted p-3 text-sm">
            <p className="text-pretty">
              <span className="font-semibold">Let {tool.name} run without asking you?</span>{' '}
              It changes something {there}. Your assistant can then run it whenever it decides to, as the server lists it now, and Homing won’t ask you first or be able to undo it.
            </p>
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" size="sm" disabled={busy} autoFocus onClick={() => setAllowing(undefined)}>Keep asking</Button>
              <Button variant="destructive" size="sm" disabled={busy} onClick={() => take([tool], 'changes')}>Allow it</Button>
            </div>
          </div>
        )}
      </li>
    );
  };
  // A group lists those that changed since you allowed them first, all of them, under how many and what allows them again.
  const group = (key: string, title: string, said: string, list: ServiceToolData[], controls: ReactNode, changed: ServiceToolData[], again: ReactNode) => {
    if (list.length === 0) return null;
    const rest = list.slice(changed.length);
    const listed = all[key] ? rest : rest.slice(0, toolsAtFirst);
    return (
      <div role="group" aria-labelledby={`${id}-${key}`} className="flex flex-col gap-3 rounded-[14px] bg-muted p-3 sm:p-4">
        <div className="flex flex-col items-start gap-2">
          <div className="flex flex-col text-sm">
            <span id={`${id}-${key}`} className="text-base font-semibold">{title}, {list.length}</span>
            <span className="text-pretty text-muted-foreground">{said}</span>
          </div>
          {controls}
        </div>
        {changed.length > 0 && (
          <div className="flex flex-col items-start gap-2">
            <span className="text-sm">{changed.length} changed since you allowed {changed.length === 1 ? 'it' : 'them'}.</span>
            {again}
            <ul aria-label={`Changed since you allowed ${changed.length === 1 ? 'it' : 'them'}`} className="flex flex-col gap-1.5 self-stretch">{changed.map(row)}</ul>
          </div>
        )}
        {listed.length > 0 && <ul className="flex flex-col gap-1.5">{listed.map(row)}</ul>}
        {listed.length < rest.length && (
          <Button variant="ghost" size="sm" className="-ml-3 self-start text-primary-ink" onClick={() => setAll({ ...all, [key]: true })}>Show all {list.length}</Button>
        )}
      </div>
    );
  };
  return (
    <div className="flex flex-col gap-4">
      {!shown ? (
        <p role="status" className="text-sm text-muted-foreground">Asking {named} what it can do…</p>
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
      ) : tools.length === 0 && !shown.leftOut ? (
        <p className="text-sm">{Named} lists no tools.</p>
      ) : (
        <>
          <p className="max-w-[65ch] text-base text-pretty">
            {Named} lists {tools.length === 1 ? '1 tool' : `${tools.length} tools`}, in its own words. Your assistant runs one without asking you only if you allowed it, and only while {named} lists it as it is now. Any other asks you first, in the conversation, where you run it once, always allow it or decline.
          </p>
          {group('reads', 'Only read', `${Named} marks ${readingMarked(reads.length, tools.length)} as only reading, which is its word for them.${running.length ? ` ${runCount(running.length)} without asking you.` : ''}`, reads, (waiting.length > 1 || running.length > 1) && (
            <div className="flex flex-wrap gap-2">
              {waiting.length > 1 && <Button variant="outline" size="sm" disabled={busy} onClick={() => take(waiting, 'reads')}>Allow {allOf(waiting.length, reads.length)}</Button>}
              {running.length > 1 && <Button variant="outline" size="sm" disabled={busy} onClick={() => take(running, null)}>Take back all</Button>}
            </div>
          ), readsChanged, readsChanged.length > 1 && (
            <Button variant="outline" size="sm" disabled={busy} onClick={() => take(readsChanged, 'reads')}>Allow {allOf(readsChanged.length, readsChanged.length)} again</Button>
          ))}
          {group('changes', 'Change something', `These change something ${there}, or ${named} doesn’t say they only read.${allowed.length ? ` ${runCount(allowed.length)} without asking you.` : ''}`, changing, (unallowed.length > 1 || allowed.length > 1) && (
            <>
              <div className="flex flex-wrap gap-2">
                {unallowed.length > 1 && <Button variant="outline" size="sm" disabled={busy} onClick={() => (setAllowingAll('all'), setAllowing(undefined))}>Allow {allUnallowed}</Button>}
                {allowed.length > 1 && <Button variant="outline" size="sm" disabled={busy} onClick={() => take(allowed, null)}>Take back all</Button>}
              </div>
              {allowingAll === 'all' && unallowed.length > 1 && (
                <div role="alertdialog" aria-label={`Let ${allUnallowed} run without asking you?`} className="flex flex-col gap-2 self-stretch rounded-lg bg-card p-3 text-sm">
                  <p className="max-w-[65ch] text-pretty">
                    <span className="font-semibold">Let {allUnallowed} run without asking you?</span>{' '}
                    Each changes something {there}, or {named} doesn’t say it only reads. Your assistant can then run any of them whenever it decides to, as the server lists them now, and Homing won’t ask you first or be able to undo what they do. A tool the server adds or changes later still asks you first.
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <Button variant="outline" size="sm" disabled={busy} autoFocus onClick={() => setAllowingAll(undefined)}>Keep asking</Button>
                    <Button variant="destructive" size="sm" disabled={busy} onClick={() => take(unallowed, 'changes')}>Allow {allUnallowed}</Button>
                  </div>
                </div>
              )}
            </>
          ), changingChanged, changingChanged.length > 1 && (
            <>
              <Button variant="outline" size="sm" disabled={busy} onClick={() => (setAllowingAll('again'), setAllowing(undefined))}>Allow {allChanged} again</Button>
              {allowingAll === 'again' && (
                <div role="alertdialog" aria-label={`Let ${allChanged} run without asking you again?`} className="flex flex-col gap-2 self-stretch rounded-lg bg-card p-3 text-sm">
                  <p className="max-w-[65ch] text-pretty">
                    <span className="font-semibold">Let {allChanged} run without asking you again?</span>{' '}
                    They changed since you allowed them. Each changes something {there}, or {named} doesn’t say it only reads. Your assistant can then run any of them whenever it decides to, as the server lists them now, and Homing won’t ask you first or be able to undo what they do. A tool the server adds or changes later still asks you first.
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <Button variant="outline" size="sm" disabled={busy} autoFocus onClick={() => setAllowingAll(undefined)}>Keep asking</Button>
                    <Button variant="destructive" size="sm" disabled={busy} onClick={() => take(changingChanged, 'changes')}>Allow {allChanged} again</Button>
                  </div>
                </div>
              )}
            </>
          ))}
          {shown.leftOut > 0 && <p className="text-sm text-muted-foreground">It lists {shown.leftOut} more that Homing leaves out, since their names, inputs or descriptions aren’t ones Homing takes, or two tools share a name.</p>}
        </>
      )}
      {problem && <FieldError>{problem}</FieldError>}
    </div>
  );
}

/** How many of what Homing did lately show before Show all. */
const doneAtFirst = 5;

/**
 * What Homing did in a place for you lately, newest first, in three columns: who it was for and what,
 * when, and where it opens in the service's own app. What you approved sending says it was sent, and
 * a draft that wasn't sent, that Homing moved it to Deleted Items. It shows five, then all it keeps on
 * request. On a phone, when and the link go under the sentence.
 */
export function DoneLately({ place, done, all: opened = false }: { place: PlaceData; done: DoneData[]; all?: boolean }) {
  const [all, setAll] = useState(opened);
  const next = useRef<HTMLLIElement>(null);
  const shown = all ? done : done.slice(0, doneAtFirst);
  return (
    <div className="flex flex-col items-start gap-2">
      <ul className="grid w-full grid-cols-[minmax(0,1fr)_auto_auto] gap-x-5 text-base">
        {shown.map((one, index) => (
          <li
            key={index}
            ref={index === doneAtFirst ? next : undefined}
            tabIndex={index === doneAtFirst ? -1 : undefined}
            className="col-span-3 grid grid-cols-subgrid items-baseline py-2 outline-none max-md:flex max-md:flex-wrap max-md:gap-x-3 max-md:gap-y-0.5"
          >
            <span className="text-pretty max-md:basis-full">
              {one.operation === 'send'
                ? place.kind === 'calendar'
                  ? `Sent what ${one.agent ?? 'your assistant'} prepared, once you approved it`
                  : `Sent an email ${one.agent ?? 'your assistant'} wrote, once you approved it`
                : one.operation === 'discard'
                  ? `Moved a draft ${one.agent ?? 'your assistant'} wrote to Deleted Items, as it wasn’t sent`
                  : `${one.agent ?? 'Your assistant'} ${doneSaid[one.operation] ?? 'acted'}`}
            </span>
            <span className="text-sm whitespace-nowrap text-muted-foreground">{dateOf(one.at)} at {timeOf(one.at)}</span>
            <span>
              {one.link && (
                <a href={one.link} target="_blank" rel="noreferrer" className={cn('rounded-sm text-sm font-semibold whitespace-nowrap text-primary-ink hover:underline', focusRing)}>
                  Open in Outlook
                </a>
              )}
            </span>
          </li>
        ))}
      </ul>
      {shown.length < done.length && (
        <button type="button" className={cn(inlineLink, 'text-sm')} onClick={() => {
          setAll(true);
          requestAnimationFrame(() => next.current?.focus());
        }}>
          Show all {done.length}
        </button>
      )}
    </div>
  );
}

/** How many places to choose from show at once, and from how many on a filter is offered. */
const choicesShown = 50;
const filterFrom = 10;

/**
 * Adding places of one kind from one of your accounts to a space, such as its repositories, inside
 * the space's group on the account's page: what it reaches now, by name, on request, with those already
 * there marked, a filter when the list is long, and where on the service's own page you let Homing
 * reach more (trip). One the service stopped letting Homing into asks you to sign in again first.
 * Whatever goes beside Add, such as Remove from the space, follows the list while it's open.
 */
export function ChooseFrom({ space, account, kind, open, requested, trip, actions, beside }: {
  space: Pick<SpaceData, 'id' | 'name' | 'personal'>;
  account: ConnectionData;
  kind: ConnectorData['chosen'][number];
  open: boolean;
  requested: boolean;
  trip?: string;
  actions?: PartActions;
  beside?: ReactNode;
}) {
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
  const more = trip && (
    <a href={trip} className={inlineLink}>
      {cut ? `let Homing into fewer ${kind.places} on ${account.vendor}` : list?.length ? `Let Homing into more ${kind.places} on ${account.vendor}` : `Let Homing into ${kind.places} on ${account.vendor}`}
    </a>
  );
  const adds = usable && !list && !problem && actions;
  return (
    <div className="flex flex-col gap-3">
      {adds && (
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
          <Button variant="outline" size="sm" disabled={asking} onClick={() => look(true)}><Plus data-icon="inline-start" />Add {kind.places}</Button>
          {beside}
        </div>
      )}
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
          {/* Beside the ones a space has already, the list says what it is. */}
          <p className="text-sm text-muted-foreground">The {kind.places} {account.address} reaches on {account.vendor}:</p>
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
                <li key={place.resource} className="flex flex-col gap-1 rounded-xl bg-card py-1.5 pr-1.5 pl-3.5">
                  <div className="flex min-h-8 items-center gap-3">
                    <span className="min-w-0 flex-1 text-base [overflow-wrap:anywhere]">{place.name}</span>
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
      {!adds && beside}
    </div>
  );
}
