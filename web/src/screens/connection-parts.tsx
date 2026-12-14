import { useEffect, useRef, useState, type ReactNode } from 'react';
import { cn } from 'cn';
import { Check, Copy, Hash, Plug, X } from 'lucide-react';
import { readingMarked, readingTools } from '@/lib/service-tools';
import { GitHubLogo, MicrosoftLogo } from '@/components/provider-logos';
import { dateOf, focusRing, timeOf } from '@/components/screen';
import { Button } from '@/components/ui/button';
import { FieldError } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import type { ConnectionData, ConnectorData, DoneData, NeverReadData, NeverReadEntry, NoSignature, PlaceData, PlaceToChooseData, ServiceToolData, ServiceToolsData, SignatureData, SuggestedSignature } from '@/lib/connections';
import type { SpaceData } from '@/lib/spaces';
import type { ConnectionActions } from '@/screens/connections';

/** Where you set out to let Homing reach more of a kind of place at a service, such as installing GitHub's app on more repositories, and come back to this space. */
export const moreAddress = (provider: string, space: SpaceData, kind: string) => `/connections/${provider}/more?${new URLSearchParams({ space: space.id, kind })}`;

/** A link in a sentence, such as to let Homing into more repositories. */
export const inlineLink = cn('rounded-sm font-semibold text-primary-ink hover:underline', focusRing);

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
export function AskToLearn({ place }: { place: PlaceData }) {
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
export function NeverRead({ place, list, change }: { place: PlaceData; list: NeverReadData; change?: ConnectionActions['neverRead'] }) {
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
export function Signature({ place, actions }: { place: PlaceData; actions?: ConnectionActions }) {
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
export function ServiceTools({ place, actions }: { place: PlaceData; actions: ConnectionActions }) {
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
          {group('changes', 'Change something', 'These change something there, or the server doesn’t say they only read. Your assistant asks you each time it wants to run one, unless you allow it.', shown.tools.filter((tool) => !tool.onlyReads))}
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
export function DoneLately({ place, done }: { place: PlaceData; done: DoneData[] }) {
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

/** How many places to choose from show at once, and from how many on a filter is offered. */
const choicesShown = 50;
const filterFrom = 10;

/**
 * Adding places of one kind from one of your accounts, such as its repositories: what it reaches now,
 * by name, on request, with those already here marked, a filter when the list is long, and where on
 * the service's own page you let Homing reach more. One the service stopped letting Homing into asks
 * you to sign in again first.
 */
export function ChooseFrom({ space, account, kind, open, requested, actions }: { space: SpaceData; account: ConnectionData; kind: ConnectorData['chosen'][number]; open: boolean; requested: boolean; actions?: ConnectionActions }) {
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
export function ServiceMark({ provider }: { provider?: string }) {
  if (provider === undefined || provider === 'microsoft') return <MicrosoftLogo />;
  if (provider === 'github') return <GitHubLogo />;
  if (provider === 'slack') return <Hash aria-hidden="true" className="size-4 text-muted-foreground" />;
  return <Plug aria-hidden="true" className="size-4 text-muted-foreground" />;
}
