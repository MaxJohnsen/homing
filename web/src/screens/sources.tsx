import { useEffect, useRef, useState } from 'react';
import { ChevronRight, ExternalLink, Lock } from 'lucide-react';
import { cn } from 'cn';
import { Markdown } from '@/components/markdown';
import { OnlyYou } from '@/components/only-you';
import { ago, count, dateOf, focusRing, ScreenHeader, Section, wrapsLabel } from '@/components/screen';
import { Button, buttonVariants } from '@/components/ui/button';
import { FieldError } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import {
  documentBytes,
  documentKinds,
  keptWords,
  nameIn,
  nameOf,
  placeOf,
  quotesEarlier,
  sizeOf,
  sourceName,
  type DocumentData,
  type DocumentSummary,
  type SourceData,
  type SourcesData,
  type SourceSummary,
} from '@/lib/knowledge';
import { Link, navigate } from '@/lib/router';
import type { SpaceData } from '@/lib/spaces';
import { Choose, Pager, pageSize, type PageFilters } from '@/screens/pages';

/** Adding, removing and putting back your documents. Each answers with what went wrong, or nothing when it's done. */
export interface DocumentActions {
  /** Sends the file to a link of its own, as an assistant does: the new document, or what went wrong. */
  add: (file: File, replaces?: string) => Promise<{ id: string } | { problem: string }>;
  remove: (id: string) => Promise<string | undefined>;
  restore: (id: string) => Promise<string | undefined>;
}

/**
 * What a space learned from: the sources it kept, newest first, searchable and fifty at a time.
 * Each says how many pages use it, and one that isn't on a page yet is still found by search. Your
 * documents list among them by name, and Add a document keeps a whole file, only for you.
 */
export function Sources({ space, data, filters, onFilters, actions, now }: {
  space: SpaceData;
  data?: SourcesData;
  filters: PageFilters;
  onFilters: (next: PageFilters) => void;
  actions?: DocumentActions;
  now?: Date;
}) {
  const [query, setQuery] = useState(filters.q);
  const [adding, setAdding] = useState(false);
  const sent = useRef(filters.q);
  useEffect(() => {
    if (filters.q !== sent.current) setQuery(filters.q);
    sent.current = filters.q;
  }, [filters.q]);
  useEffect(() => {
    if (query === sent.current) return;
    const timer = setTimeout(() => {
      sent.current = query;
      onFilters({ ...filters, q: query, from: 0 });
    }, 250);
    return () => clearTimeout(timer);
  }, [query, filters, onFilters]);

  if (!data) return null;
  const where = space.personal ? 'your personal space' : space.name;
  const form = adding && actions && <AddDocument space={space} add={actions.add} onCancel={() => setAdding(false)} />;
  const removed = data.removed ?? [];
  const removedList = removed.length > 0 && !filters.q.trim() && filters.from === 0 && actions && <Removed documents={removed} restore={actions.restore} />;
  if (data.all === 0) {
    return (
      <div className="flex flex-col gap-6">
        {form || (
          <div className="flex flex-col items-start gap-4">
            <p className="max-w-[65ch] text-base text-muted-foreground">
              No sources in {where} yet. When you or your assistant keep where something came from, such as an email or meeting notes, it shows up here.
              {actions && ' You can also add a document, such as a meeting’s transcript. Homing keeps the whole file, only for you.'}
            </p>
            {actions && <Button variant="outline" size="lg" onClick={() => setAdding(true)}>Add a document</Button>}
          </div>
        )}
        {removedList}
      </div>
    );
  }
  const documents = data.documents ?? 0;
  const onlyDocuments = filters.type === 'documents';
  const noun: [string, string] = onlyDocuments ? ['document', 'documents'] : ['source', 'sources'];
  return (
    <div className="flex flex-col gap-6">
      {form}
      <div className="flex flex-col gap-3">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
          <Input
            type="search"
            aria-label={`Search ${noun[1]} in ${space.name}`}
            placeholder={`Search ${count(onlyDocuments ? documents : data.all, ...noun)} in ${space.name}`}
            className="h-11 rounded-full border-0 bg-muted px-5 text-base sm:max-w-md"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          {actions && !adding && <Button variant="outline" size="lg" className="sm:ml-auto" onClick={() => setAdding(true)}>Add a document</Button>}
        </div>
        {/* Offered only when it would leave something out. */}
        {documents > 0 && (documents < data.all || onlyDocuments) && (
          <div>
            <Choose
              label="Show"
              value={onlyDocuments ? 'documents' : ''}
              onChange={(type) => onFilters({ ...filters, type, from: 0 })}
              options={[{ value: '', label: 'All sources' }, { value: 'documents', label: `Documents (${documents.toLocaleString('en-US')})` }]}
            />
          </div>
        )}
      </div>
      {data.sources.length > 0 ? (
        <div className="flex flex-col gap-4">
          <Pager total={data.total} from={filters.from} onChange={(from) => onFilters({ ...filters, from })} noun={noun} />
          <ul className="-mx-3 flex flex-col gap-1">
            {data.sources.map((source) => <SourceRow key={source.id} source={source} space={space} now={now} />)}
          </ul>
          {data.total > pageSize && <Pager total={data.total} from={filters.from} onChange={(from) => { onFilters({ ...filters, from }); scrollTo({ top: 0 }); }} noun={noun} />}
        </div>
      ) : (
        <p className="text-base text-muted-foreground">No {noun[1]} in {space.name} say “{filters.q.trim()}”.</p>
      )}
      {removedList}
    </div>
  );
}

function SourceRow({ source, space, now }: { source: SourceSummary; space: SpaceData; now?: Date }) {
  const used = source.pages === 0 ? 'not on a page yet' : `used on ${count(source.pages, 'page', 'pages')}`;
  // A document says how large it is and when it came, rather than how it starts.
  const document = Boolean(source.name);
  return (
    <li>
      <Link href={`/sources/${source.id}`} className={cn('group flex items-center gap-3 rounded-xl px-3 py-3 transition-colors hover:bg-muted', focusRing)}>
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="flex min-w-0 flex-wrap items-center gap-2 text-base leading-snug font-semibold">
            <span className="min-w-0 [overflow-wrap:anywhere]">{sourceName(source)}</span>
            {source.onlyYou && !space.private && <OnlyYou />}
          </span>
          {!document && <span className="line-clamp-2 text-sm text-muted-foreground">“{keptWords(source).replace(/\s+/g, ' ').trim()}”</span>}
          <span className="text-sm text-muted-foreground">
            {document ? `A document, ${sizeOf(source.bytes ?? 0)}, added ${ago(source.createdAt, now)}` : `Kept ${ago(source.createdAt, now)}, ${used}`}
          </span>
        </div>
        <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5" />
      </Link>
    </li>
  );
}

/** The documents you removed, out of search and your assistants' reach, with Put back. Only you see them. */
function Removed({ documents, restore }: { documents: DocumentSummary[]; restore: DocumentActions['restore'] }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  return (
    <Section title="Removed" description="Out of search and your assistants’ reach. They stay in Homing, and only you can put them back.">
      <ul className="-mx-3 flex flex-col gap-1">
        {documents.map((document) => (
          <li key={document.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2">
            <Link href={`/sources/${document.id}`} className={cn('flex min-w-0 flex-1 flex-col gap-1 rounded-sm', focusRing)}>
              <span className="text-base leading-snug font-semibold [overflow-wrap:anywhere]">{document.name}</span>
              <span className="text-sm text-muted-foreground">{sizeOf(document.bytes)}, removed on {dateOf(document.removedAt!)}</span>
            </Link>
            <Button variant="outline" size="sm" disabled={busy} onClick={async () => {
              setBusy(true);
              setProblem(await restore(document.id));
              setBusy(false);
            }}>Put back</Button>
          </li>
        ))}
      </ul>
      {problem && <FieldError>{problem}</FieldError>}
    </Section>
  );
}

/**
 * Choosing a file to keep whole, only for you: its name and size, and at once whether Homing keeps
 * it, before it's sent. It goes to a link of its own, the same way an assistant sends one.
 */
export function AddDocument({ space, add, onCancel, replaces }: {
  space: Pick<SpaceData, 'name' | 'personal' | 'private'>;
  add: DocumentActions['add'];
  onCancel: () => void;
  /** The document this is a newer version of. */
  replaces?: string;
}) {
  const [file, setFile] = useState<File>();
  const [problem, setProblem] = useState<string>();
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const where = space.personal ? 'your personal space' : space.name;

  const choose = async (chosen: File | undefined) => {
    setFile(chosen);
    setProblem(chosen && (await whyNot(chosen)));
  };
  const save = async () => {
    if (!file) return;
    setBusy(true);
    const answer = await add(file, replaces);
    setBusy(false);
    if ('problem' in answer) setProblem(answer.problem);
    else navigate(`/sources/${answer.id}`);
  };

  return (
    <Section
      title={replaces ? 'Add a newer version' : 'Add a document'}
      description={`A text file of up to 1 MB, such as a meeting’s transcript, as .txt, .md, .vtt or .srt. Homing keeps it whole, word for word.${replaces ? ' The earlier version stays, and opens from this one.' : ''}`}
      tone="raised"
    >
      <div className="flex flex-wrap items-center gap-3">
        <input ref={input} type="file" accept={documentKinds.join(',')} className="sr-only" tabIndex={-1} aria-hidden="true" onChange={(event) => void choose(event.target.files?.[0])} />
        <Button variant="outline" size="lg" disabled={busy} onClick={() => input.current?.click()}>{file ? 'Choose another' : 'Choose a file'}</Button>
        {file && <span className="min-w-0 text-base [overflow-wrap:anywhere]">{file.name}, <span className="text-muted-foreground">{sizeOf(file.size)}</span></span>}
      </div>
      {problem && <FieldError>{problem}</FieldError>}
      <div className="flex items-start gap-2 rounded-xl bg-private/40 px-4 py-3">
        <Lock aria-hidden="true" className="mt-1 size-4 shrink-0 text-private-foreground" />
        <p className="text-sm text-pretty">
          Only you see it.{space.private ? '' : ` Nobody else in ${where} can find it or see that it’s there.`} Your assistants can search and read it.
        </p>
      </div>
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:flex-wrap-reverse sm:justify-end">
        <Button variant="outline" size="lg" disabled={busy} onClick={onCancel}>Cancel</Button>
        <Button size="lg" disabled={busy || !file || Boolean(problem)} onClick={save}>{replaces ? 'Add newer version' : 'Add document'}</Button>
      </div>
    </Section>
  );
}

/** Why Homing won't keep a file as a document, said at once: too large, of a kind it doesn't keep, or not text in UTF-8. */
async function whyNot(file: File): Promise<string | undefined> {
  if (file.size > documentBytes) return 'That file is larger than Homing keeps as a document, 1 MB.';
  const dot = file.name.lastIndexOf('.');
  if (dot <= 0 || !documentKinds.includes(file.name.slice(dot).toLowerCase())) {
    return 'Homing keeps plain text for now: .txt, .md, .vtt and .srt files. PDF and Word files come later: until then, save its text as .txt.';
  }
  if (file.size === 0) return 'That file is empty.';
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer());
    if (text.includes('\0')) throw new Error('not text');
  } catch {
    return 'That isn’t plain text. Homing keeps text files in UTF-8 for now: save its text as .txt, as UTF-8.';
  }
  return undefined;
}

/**
 * One source, in a view of its own, because it's evidence and not a page: what Homing kept of it
 * and the pages that rest on it. The original stays where it lives, opened through your own access.
 * One of your documents is all there, a part at a time, and what was kept from one opens it there.
 */
export function Source({ source, actions }: { source: SourceData; actions?: DocumentActions }) {
  if (source.document) return <DocumentView source={source} document={source.document} actions={actions} />;
  const where = source.space.personal ? 'your personal space' : source.space.name;
  const kept = source.readIn
    ? `Homing read it in your ${placeOf(source.readFrom)} ${source.readIn}${source.agent ? ` when ${source.agent} saved it` : ''}`
    : source.agent
      ? `${source.agent} kept it${nameIn(source.by) ? ` for ${nameIn(source.by)}` : ''}`
      : source.by ? `${nameOf(source.by)} kept it` : 'Homing kept it';
  const who = source.space.private || !source.shared ? 'Only you have it.' : `Everyone in ${source.space.name} has it.`;
  const original = /^https?:\/\/\S+$/i.test(source.reference ?? '') ? source.reference! : undefined;
  const { passage } = source;
  return (
    <>
      <ScreenHeader
        title={sourceName(source)}
        aside={!source.shared && !source.space.private && <OnlyYou />}
        meta={
          <>
            A source in <SpaceLink space={source.space} where={where} />. {kept} on {dateOf(source.keptAt)}.
            {source.readIn && quotesEarlier(source.excerpt) ? ' The words it keeps are quoted in it from an earlier email, which Homing didn’t read.' : ''} {who}
          </>
        }
      />
      <Section title="What Homing kept of it" description="Only what may be kept. The rest stays where it came from." tone="raised" className="max-w-[44rem]">
        <blockquote className="max-w-[65ch] text-base leading-[1.65] whitespace-pre-line">{keptWords(source)}</blockquote>
        {passage && (
          <p className="text-base">
            From your document{' '}
            <Link href={`/sources/${passage.id}?at=${passage.at}`} className={cn('rounded-sm font-semibold text-primary-ink underline decoration-primary/30 underline-offset-[3px] [overflow-wrap:anywhere] hover:decoration-primary', focusRing)}>
              {passage.name}
            </Link>
            {passage.removed ? ', which you removed.' : '.'}
          </p>
        )}
        {original && (
          <a href={original} target="_blank" rel="noopener noreferrer nofollow" className={cn('flex w-fit items-center gap-1.5 rounded-sm text-base font-semibold text-primary-ink hover:underline', focusRing)}>
            Open the original
            <ExternalLink aria-hidden="true" className="size-4" />
          </a>
        )}
      </Section>
      <UsedOn source={source} />
    </>
  );
}

function SpaceLink({ space, where }: { space: SourceData['space']; where: string }) {
  return (
    <Link href={`/spaces/${space.id}/sources`} className={cn('rounded-sm text-primary-ink underline decoration-primary/30 underline-offset-[3px] hover:decoration-primary', focusRing)}>
      {where}
    </Link>
  );
}

/** The pages that rest on a source, or for a document, on what was kept from it. */
function UsedOn({ source, document = false }: { source: SourceData; document?: boolean }) {
  return (
    <Section
      title={source.pages.length ? `${document ? 'Cited' : 'Used'} on ${count(source.pages.length, 'page', 'pages')}` : document ? 'Not cited on a page yet' : 'Not on a page yet'}
      description={source.pages.length ? undefined : document ? 'When your assistant keeps something it says, the page shows here.' : 'Search still finds it, and a page can be built from it when the subject comes up again.'}
      className="max-w-[44rem]"
    >
      {source.pages.length > 0 && (
        <ul className="flex flex-col gap-4">
          {source.pages.map((page) => (
            <li key={page.id} className="flex flex-col gap-2">
              <Link href={`/pages/${page.id}`} className={cn('w-fit rounded-sm text-base font-semibold text-primary-ink underline decoration-primary/30 underline-offset-[3px] hover:decoration-primary', focusRing)}>
                {page.title}
              </Link>
              {page.items.map((item) => (
                <div key={item.id} className={cn('flex flex-col gap-2 rounded-xl px-4 py-3', !item.shared && !source.space.private ? 'bg-private/25' : 'bg-muted')}>
                  {!item.shared && !source.space.private && <OnlyYou className="self-start" />}
                  <Markdown text={item.text} />
                </div>
              ))}
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

/**
 * One of your documents: who added it and how, its text a part at a time, as your assistant reads
 * it, and Download, a newer version, its earlier ones, and Remove, for any version, which asks first.
 * A removed one says so, with Put back.
 */
function DocumentView({ source, document, actions }: { source: SourceData; document: DocumentData; actions?: DocumentActions }) {
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const opener = useRef<HTMLButtonElement>(null);
  const where = source.space.personal ? 'your personal space' : source.space.name;
  // Who added it and how: one Homing fetched from an email's attachment says where it came from instead.
  const added = document.keptFrom === 'mailbox' ? 'From an email in your mailbox, added' : source.agent ? `Added through ${source.agent}` : source.by?.you ? 'You added it' : 'Added';
  const newer = !document.current && !document.removedAt ? document.versions.find((version) => version.current) : undefined;
  const others = document.versions.filter((version) => !version.here);
  const { part } = document;
  const run = async (action: () => Promise<string | undefined>) => {
    setBusy(true);
    const said = await action();
    setBusy(false);
    setProblem(said);
    if (!said) setRemoving(false);
  };
  return (
    <>
      <ScreenHeader
        title={document.name}
        aside={!source.space.private && <OnlyYou />}
        meta={<>A document in <SpaceLink space={source.space} where={where} />, {sizeOf(document.bytes)}. {added} on {dateOf(source.keptAt)}.</>}
        below={
          document.removedAt ? (
            <p className="max-w-[65ch] text-base">You removed it on {dateOf(document.removedAt)}. It’s out of search and your assistants’ reach, and stays in Homing and in your exports.</p>
          ) : newer ? (
            <p className="max-w-[65ch] text-base">
              An earlier version.{' '}
              <Link href={`/sources/${newer.id}`} className={cn('rounded-sm font-semibold text-primary-ink underline decoration-primary/30 underline-offset-[3px] hover:decoration-primary', focusRing)}>
                The newer version
              </Link>{' '}
              is the one search finds.
            </p>
          ) : undefined
        }
      />
      {adding && actions && <AddDocument space={source.space} add={actions.add} replaces={source.id} onCancel={() => setAdding(false)} />}
      {actions && !adding && (
        <div className="flex flex-col gap-3">
          {!removing && (
            <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
              {document.removedAt && <Button size="lg" disabled={busy} onClick={() => run(() => actions.restore(source.id))}>Put back</Button>}
              <a href={`/api/sources/${source.id}/download`} download={document.name} className={cn(buttonVariants({ variant: 'outline', size: 'lg' }))}>Download</a>
              {document.current && <Button variant="outline" size="lg" onClick={() => setAdding(true)}>Add a newer version</Button>}
              {!document.removedAt && <Button ref={opener} variant="outline" size="lg" onClick={() => setRemoving(true)}>Remove</Button>}
            </div>
          )}
          {removing && (
            <div role="group" aria-label="Remove" className="flex max-w-[44rem] flex-col gap-3 rounded-xl bg-muted p-4">
              <p className="text-base">
                {document.current ? 'It leaves search and your assistants’ reach.' : 'It leaves your assistants’ reach.'} It stays in Homing and in your exports of {where}, and only you can put it back.
              </p>
              <div className="flex flex-wrap gap-2">
                <Button variant="outline" size="lg" disabled={busy} autoFocus onClick={() => {
                  setRemoving(false);
                  requestAnimationFrame(() => opener.current?.focus());
                }}>Keep it</Button>
                <Button variant="destructive" size="lg" className={cn(wrapsLabel, 'min-h-10')} disabled={busy} onClick={() => run(() => actions.remove(source.id))}>Remove</Button>
              </div>
            </div>
          )}
          {problem && <FieldError>{problem}</FieldError>}
        </div>
      )}
      {/* A part at a time, the way a long list pages: where you are, and the parts before and after, above and below it. */}
      <Section tone="raised" className="max-w-[44rem]">
        {part.count > 1 && <Parts id={source.id} part={part} />}
        <div className="max-w-[65ch] text-base leading-[1.65] whitespace-pre-wrap [overflow-wrap:anywhere]">{part.text}</div>
        {part.count > 1 && <Parts id={source.id} part={part} />}
      </Section>
      {others.length > 0 && (
        <Section title="Versions" className="max-w-[44rem]">
          <ul className="-mx-3 flex flex-col gap-1">
            {document.versions.map((version) => (
              <li key={version.id}>
                {version.here ? (
                  <div className="flex flex-col gap-1 px-3 py-2">
                    <span className="text-base font-semibold">This one</span>
                    <span className="text-sm text-muted-foreground">{versionSaid(version)}</span>
                  </div>
                ) : (
                  <Link href={`/sources/${version.id}`} className={cn('group flex items-center gap-3 rounded-xl px-3 py-2 transition-colors hover:bg-muted', focusRing)}>
                    <div className="flex min-w-0 flex-1 flex-col gap-1">
                      <span className="text-base font-semibold [overflow-wrap:anywhere]">{version.name}</span>
                      <span className="text-sm text-muted-foreground">{versionSaid(version)}</span>
                    </div>
                    <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5" />
                  </Link>
                )}
              </li>
            ))}
          </ul>
        </Section>
      )}
      <UsedOn source={source} document />
    </>
  );
}

/** "Added on November 4 through Claude, 84 KB. The current version." */
function versionSaid(version: DocumentData['versions'][number]): string {
  const state = version.removedAt ? ` Removed on ${dateOf(version.removedAt)}.` : version.current ? ' The current version.' : '';
  return `Added on ${dateOf(version.createdAt)}${version.agent ? ` through ${version.agent}` : ''}, ${sizeOf(version.bytes)}.${state}`;
}

/** "Part 4 of 9", with the parts before and after, as a long list pages. */
function Parts({ id, part }: { id: string; part: DocumentData['part'] }) {
  const go = (at: number) => {
    navigate(`/sources/${id}?at=${at}`);
    scrollTo({ top: 0 });
  };
  return (
    <nav aria-label="Parts of the document" className="flex flex-wrap items-center justify-between gap-3">
      <p className="text-sm text-muted-foreground" aria-live="polite">Part {part.index + 1} of {part.count}</p>
      <div className="flex gap-2">
        <button type="button" disabled={part.previous === null} onClick={() => go(part.previous!)} className={cn('rounded-full bg-secondary px-4 py-2 text-sm font-semibold disabled:opacity-40', focusRing)}>
          Previous
        </button>
        <button type="button" disabled={part.next === null} onClick={() => go(part.next!)} className={cn('rounded-full bg-secondary px-4 py-2 text-sm font-semibold disabled:opacity-40', focusRing)}>
          Next
        </button>
      </div>
    </nav>
  );
}
