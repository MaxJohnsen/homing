import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { cn } from 'cn';
import { Plus, Search, X } from 'lucide-react';
import { dateOf, focusRing } from '@/components/screen';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { FieldError } from '@/components/ui/field';
import type { ServiceToolActions, ServiceToolData, ServiceTools as Listed, ServiceToolsData, ToolChoice } from '@/lib/connections';
import {
  againAsked, apartSaid, choiceSaid, countsOf, everythingAsked, introSaid, laterAsked, laterSaid, matchesSaid, named, noticedSaid, noticeOf, restSaid,
  toolsAtFirst, toolsCounted, type Counts, type Named,
} from '@/lib/service-tools';

/** A link in a sentence or under a list, such as "See all 173 tools". */
const linkLike = cn('w-fit rounded-sm text-sm font-semibold text-primary-ink hover:underline', focusRing);

/** The button that lets something run without asking you, in the destructive color, as each question ends. */
const letRun = 'bg-destructive text-white hover:bg-destructive/90 focus-visible:border-destructive focus-visible:ring-destructive/30';

/** A question's buttons: full width on a phone. */
const askButton = 'h-11 text-base sm:h-9 sm:text-sm';

/** The notice's buttons: full width on a phone. */
const noticeButton = 'h-11 w-full px-4 text-base sm:h-9 sm:w-auto sm:px-3.5 sm:text-sm';

/** Where a tool shows: in the notice, Set apart, what a search found, every tool, or what the server added or changed. */
type List = 'notice' | 'apart' | 'found' | 'all' | 'noticed';

/** Where a problem shows: by the choice, the tick box, the notice, or a tool in one of the lists, by its name. */
type At = 'choice' | 'later' | 'notice' | `${List} ${string}`;

/** Which question is open: before Everything, before the tick box turns on, before Allow all again, or before one tool, where it shows, runs without asking you. */
type Asking = { what: 'everything' } | { what: 'later' } | { what: 'again' } | { what: 'tool'; at: At };

/** How a service's tools show at first, as a sample shows them: a question open, a search, the list opened, the notice or what changed opened, or a list that changed meanwhile. */
export interface ToolsShowing {
  asking?: Asking;
  words?: string;
  all?: boolean;
  notice?: boolean;
  noticed?: boolean;
  stale?: boolean;
}

/**
 * A service's tools, asked once when its page shows, since the notice above the parts and the part
 * both need them, and what changes them. A change shows the list as it is after it; one the server's
 * list changed under shows the list as it is now, and says nothing was allowed.
 */
export function useServiceTools(placeId: string | undefined, actions: ServiceToolActions | undefined, showing: ToolsShowing = {}) {
  const [shown, setShown] = useState<ServiceToolsData>();
  const [stale, setStale] = useState<'part' | 'notice' | undefined>(showing.stale ? 'part' : undefined);
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState<Asking | undefined>(showing.asking);
  const [pending, setPending] = useState<ToolChoice>();
  const [problem, setProblem] = useState<{ at: At; text: string }>();
  // Where focus lands when what had it goes, such as a row that no longer stands apart.
  const landing = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!placeId || !actions) return;
    let current = true;
    void actions.tools(placeId).then((found) => current && setShown(found));
    return () => {
      current = false;
    };
  }, [placeId, actions]);
  const change = async (at: At, run: () => Promise<{ problem: string; now?: Listed } | undefined>) => {
    if (!placeId || !actions) return;
    setBusy(true);
    setProblem(undefined);
    const refused = await run();
    if (!refused) {
      setStale(undefined);
      setAsking(undefined);
      setShown(await actions.tools(placeId, true));
    } else if (refused.now) {
      setStale(at === 'notice' ? 'notice' : 'part');
      setAsking(undefined);
      setShown(refused.now);
    } else {
      setProblem({ at, text: refused.problem });
    }
    setBusy(false);
    setPending(undefined);
    requestAnimationFrame(() => {
      if (!document.activeElement || document.activeElement === document.body) landing.current?.focus();
    });
  };
  const listed = shown && 'tools' in shown ? shown : undefined;
  return {
    shown,
    listed,
    stale,
    busy,
    asking,
    ask: (question?: Asking) => {
      setProblem(undefined);
      setAsking(question);
    },
    pending,
    problemAt: (at: At) => (problem?.at === at ? problem.text : undefined),
    landing,
    showing,
    look: async () => {
      if (!placeId || !actions) return;
      setShown(undefined);
      setShown(await actions.tools(placeId));
    },
    choose: (choice: ToolChoice) => {
      setPending(choice);
      return change('choice', () => actions!.choose(placeId!, choice, listed!.listed));
    },
    follow: (later: boolean) => change('later', () => actions!.later(placeId!, later)),
    allow: (at: At, tools: { tool: ServiceToolData; runs: ServiceToolData['runs'] }[]) => change(at, () => actions!.allow(placeId!, tools)),
    find: (words: string) => (placeId && actions ? actions.find(placeId, words) : Promise.resolve([] as string[])),
  };
}

export type ToolsState = ReturnType<typeof useServiceTools>;

/** What allowing a tool takes, by its mark now: taking back one that runs, or allowing it as only reading, or as changing something, which asks first. */
function actionOf(tool: ServiceToolData) {
  if (tool.runs) return { label: 'Take back', runs: null, asks: false };
  return { label: tool.why === 'changed' ? 'Allow again' : 'Always allow', runs: tool.onlyReads ? ('reads' as const) : ('changes' as const), asks: !tool.onlyReads };
}

/**
 * Tools that ask you first again, as one notice above the parts: what the server changed since you
 * allowed it, and what it added where the choice would let it run. Shut, it says how many, with See
 * what changed and Allow all again, the main action; opened, each as the server lists it now. One that
 * lost its only-reads mark is allowed only on its own, as changing something, and Allow all again
 * leaves it out and says so. Allowing any that change something asks first, in place.
 */
export function ToolsNotice({ state, service }: { state: ToolsState; service: string | null }) {
  const [open, setOpen] = useState(Boolean(state.showing.notice));
  const toggle = useRef<HTMLButtonElement>(null);
  const listed = state.listed;
  if (!listed) return null;
  const words = named(service);
  const { waiting, again, single, said, allowAll, leftOut } = noticeOf(listed.tools, words);
  if (!waiting.length) return null;
  const asking = state.asking?.what === 'again';
  const one = waiting.length === 1;
  const allowAgain = () => {
    if (single && !single.onlyReads) return state.ask({ what: 'tool', at: 'notice' });
    if (again.some((tool) => !tool.onlyReads)) return state.ask({ what: 'again' });
    void state.allow('notice', again.map((tool) => ({ tool, runs: tool.onlyReads ? 'reads' : 'changes' })));
  };
  const asked = againAsked(again, words, listed.later);
  const question = single && state.asking?.what === 'tool' && state.asking.at === 'notice' ? (
    <ToolAsked tool={single} words={words} state={state} at="notice" tone="muted" />
  ) : asking && (
    <Ask question={asked.question} said={asked.said} label={allowAll ?? ''} busy={state.busy} tone="muted" problem={state.problemAt('notice')} keep={() => state.ask()}
      go={() => state.allow('notice', again.map((tool) => ({ tool, runs: tool.onlyReads ? 'reads' : 'changes' })))} />
  );
  const buttons = (
    <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
      {allowAll && <Button className={cn(noticeButton, !open && 'sm:order-last')} disabled={state.busy} onClick={allowAgain}>{allowAll}</Button>}
      <Button variant="outline" className={cn(noticeButton, 'aria-expanded:bg-card')} ref={toggle} aria-expanded={open} onClick={() => {
        setOpen(!open);
        requestAnimationFrame(() => toggle.current?.focus());
      }}>
        {open ? 'Hide what changed' : 'See what changed'}
      </Button>
    </div>
  );
  const stale = state.stale === 'notice' && <p role="alert" className="text-base text-pretty text-destructive">{staleSaid(words)}</p>;
  // A question says its own problem.
  const problem = !question && state.problemAt('notice') && <FieldError>{state.problemAt('notice')}</FieldError>;
  if (!open) {
    return (
      <section aria-label="Tools that ask you first again" className={cn('flex flex-col gap-4 rounded-[18px] bg-card px-4 py-5 sm:px-6', !question && 'sm:flex-row sm:items-center sm:gap-6 sm:py-[18px] sm:pr-5')}>
        <div className="flex min-w-0 flex-1 flex-col gap-2">
          {stale}
          <p className="max-w-[65ch] text-base text-pretty text-destructive">{said}</p>
          {problem}
        </div>
        {question || buttons}
      </section>
    );
  }
  return (
    <section aria-label="Tools that ask you first again" className="flex flex-col gap-4 rounded-[18px] bg-card px-4 py-5 sm:p-6">
      <div className="flex flex-col gap-1">
        {stale}
        <p className="max-w-[65ch] text-base text-pretty text-destructive">{said}</p>
        <p className="text-sm text-muted-foreground">Each is shown as {words.name} lists it now.</p>
      </div>
      <ul className="flex flex-col gap-1.5">
        {waiting.map((tool) => (
          <ToolRow key={tool.name} tool={tool} state={state} words={words} list="notice" stands={false} plain={one}
            line={tool.why === 'unmarked' && <span className="text-sm text-pretty">{words.Name} no longer marks it as only reading, so it counts as changing something now.</span>} />
        ))}
      </ul>
      {question || buttons}
      {problem}
      {leftOut && <p className="max-w-[65ch] text-sm text-pretty text-muted-foreground">{leftOut}</p>}
    </section>
  );
}

/** That a list changed under a choice or a button, so nothing was allowed, and what shows is the list as it is now. */
const staleSaid = ({ Name }: Named) => `${Name} changed its tools since this page showed them, so nothing was allowed. This is the list as it is now.`;

/**
 * What a service can do, the part of its page: how many tools its server lists, then one choice of
 * what runs without asking you, the tick box that lets it cover tools the server adds or changes later,
 * and Set apart, the tools that don't follow the choice, with a search past twelve tools and every
 * tool on request. Asking its server, a server it couldn't reach, or asking too often, says so, and
 * shows no settings.
 */
export function ServiceTools({ state, service }: { state: ToolsState; service: string | null }) {
  const words = named(service);
  const { shown, listed } = state;
  if (!shown) {
    return (
      <div className="flex flex-col gap-4">
        <p role="status" className="text-base">Asking {words.name} what it can do…</p>
        {[0, 1, 2].map((one) => <div key={one} aria-hidden="true" className="h-[76px] rounded-[14px] bg-muted" />)}
      </div>
    );
  }
  if (!listed) {
    const problem = 'problem' in shown ? shown : undefined;
    return (
      <div className="flex flex-col items-start gap-4">
        <p className="max-w-[65ch] text-base text-pretty">
          {problem?.problem === 'sign in'
            ? 'Homing needs you to sign in to it again before it can ask.'
            : problem?.problem === 'busy'
              ? `Homing asked your services what they can do as often as it does in an hour. Try again in ${problem.minutes} ${problem.minutes === 1 ? 'minute' : 'minutes'}. What you allowed stays as it was.`
              : `Homing couldn’t reach ${words.name} just now, so it can’t show what it can do. What you allowed stays as it was.`}
        </p>
        {problem?.problem === 'unreachable' && <Button variant="outline" size="sm" onClick={state.look}>Try again</Button>}
      </div>
    );
  }
  const counts = countsOf(listed.tools);
  const leftOut = listed.leftOut > 0 && (
    <p className="max-w-[65ch] text-sm text-pretty text-muted-foreground">
      It lists {listed.leftOut} more that Homing leaves out, since their names, inputs or descriptions aren’t ones Homing takes, or two tools share a name.
    </p>
  );
  if (counts.all === 0) {
    return (
      <div className="flex flex-col gap-4">
        <p className="max-w-[65ch] text-base text-pretty">Its server lists no tools now, so there’s nothing for your assistant to run. If it should list some, sign in again, or ask whoever runs it.</p>
        {leftOut}
      </div>
    );
  }
  const choice = state.pending ?? listed.choice;
  return (
    <div className="flex flex-col gap-4">
      {/* The notice says it for its own buttons, while it shows. */}
      {state.stale && (state.stale === 'part' || !noticeOf(listed.tools, words).waiting.length) && <p role="alert" className="max-w-[65ch] text-base text-pretty text-destructive">{staleSaid(words)}</p>}
      <p ref={state.landing as RefObject<HTMLParagraphElement>} tabIndex={-1} className="max-w-[65ch] text-base text-pretty outline-none">{introSaid(counts, words)}</p>
      <Choice state={state} listed={listed} counts={counts} words={words} choice={choice} />
      {choice !== 'nothing' && <Later state={state} listed={listed} words={words} choice={choice} />}
      <SetApart state={state} listed={listed} counts={counts} words={words} />
      {leftOut}
    </div>
  );
}

/**
 * What runs without asking you, as three cards with a radio button, each saying what it means,
 * counted. Nothing and What only reads take effect at once; Everything asks first, in place under its
 * card.
 */
function Choice({ state, listed, counts, words, choice }: { state: ToolsState; listed: Listed; counts: Counts; words: Named; choice: ToolChoice }) {
  const asking = state.asking?.what === 'everything';
  const asked = everythingAsked(counts, words, listed.later);
  const options: { value: ToolChoice; label: string }[] = [
    { value: 'nothing', label: 'Nothing' },
    { value: 'reads', label: 'What only reads' },
    { value: 'everything', label: 'Everything' },
  ];
  const pick = (value: ToolChoice) => {
    if (state.busy || value === choice) return;
    if (value === 'everything') return state.ask({ what: 'everything' });
    state.ask();
    void state.choose(value);
  };
  return (
    <div className="flex flex-col gap-2">
      <h3 id="tools-choice" className="text-base font-semibold">What runs without asking you</h3>
      <div role="radiogroup" aria-labelledby="tools-choice" className="flex flex-col gap-2">
        {options.map((option) => {
          const on = option.value === choice;
          return (
            <div key={option.value} className={cn('rounded-[14px] transition-colors has-[input:focus-visible]:ring-[3px] has-[input:focus-visible]:ring-ring', on ? 'bg-accent' : 'bg-muted hover:bg-secondary')}>
              <label className="flex cursor-pointer items-start gap-3.5 px-4 py-3.5">
                <input
                  type="radio"
                  name="tools-choice"
                  value={option.value}
                  checked={on}
                  onChange={() => pick(option.value)}
                  aria-describedby={`tools-choice-${option.value}`}
                  className="mt-1 size-4 shrink-0 cursor-pointer appearance-none rounded-full border-2 border-input bg-card outline-none checked:border-[5px] checked:border-primary"
                />
                <span className="flex min-w-0 flex-col gap-1">
                  <span className="text-base leading-6 font-semibold">{option.label}</span>
                  <span id={`tools-choice-${option.value}`} className={cn('text-sm text-pretty', !on && 'text-muted-foreground')}>{choiceSaid(option.value, counts, words, choice)}</span>
                </span>
              </label>
              {option.value === 'everything' && asking && (
                <div className="-mt-0.5 px-4 pb-4">
                  <Ask question={asked.question} said={asked.said} label={asked.button} busy={state.busy} keep={() => state.ask()} go={() => state.choose('everything')} />
                </div>
              )}
            </div>
          );
        })}
      </div>
      {state.problemAt('choice') && <FieldError>{state.problemAt('choice')}</FieldError>}
    </div>
  );
}

/**
 * The tick box that lets the choice cover tools the server adds or changes later. Off at first, it
 * asks first, in place, before it turns on; off again at once. On, it says what the server added or
 * changed in the last 30 days, each with when, on request.
 */
function Later({ state, listed, words, choice }: { state: ToolsState; listed: Listed; words: Named; choice: ToolChoice }) {
  const [open, setOpen] = useState(Boolean(state.showing.noticed));
  const [all, setAll] = useState(false);
  const asking = state.asking?.what === 'later';
  const asked = laterAsked(choice, words);
  const noticed = listed.later ? listed.noticed : [];
  const byName = new Map(listed.tools.map((tool) => [tool.name, tool]));
  return (
    <div className="flex flex-col gap-3">
      <label className="flex cursor-pointer items-start gap-3">
        <Checkbox
          className="mt-[3px] size-[18px] rounded-[5px] bg-card"
          checked={listed.later}
          onCheckedChange={(checked) => !state.busy && (checked ? state.ask({ what: 'later' }) : void state.follow(false))}
          aria-describedby="tools-later-said"
        />
        <span className="flex min-w-0 flex-col">
          <span className="text-base font-semibold">Also tools {words.name} adds or changes later</span>
          <span id="tools-later-said" className="text-sm text-pretty text-muted-foreground">{laterSaid(listed.later, words)}</span>
        </span>
      </label>
      {asking && (
        <Ask question={asked.question} said={asked.said} label="Let them run" busy={state.busy} tone="muted" keep={() => state.ask()} go={() => state.follow(true)} />
      )}
      {noticed.length > 0 && (
        <div className="flex flex-col gap-2 pl-[30px]">
          <p className="max-w-[65ch] text-sm text-pretty">
            {noticedSaid(noticed, dateOf(noticed[0].at), words)}{' '}
            <button type="button" className={cn(linkLike, 'inline')} aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Hide them' : 'See them'}</button>
          </p>
          {open && (
            <ul className="flex flex-col gap-1.5">
              {(all ? noticed : noticed.slice(0, toolsAtFirst)).map((one) => {
                const tool = byName.get(one.name);
                return tool && (
                  <ToolRow key={tool.name} tool={tool} state={state} words={words} list="noticed"
                    line={<span className="text-sm text-muted-foreground">{one.what === 'added' ? 'Added' : 'Changed'} on {dateOf(one.at)}</span>} />
                );
              })}
            </ul>
          )}
          {open && !all && noticed.length > toolsAtFirst && <button type="button" className={linkLike} onClick={() => setAll(true)}>{restSaid(toolsAtFirst, noticed.length)}</button>}
        </div>
      )}
      {state.problemAt('later') && <FieldError>{state.problemAt('later')}</FieldError>}
    </div>
  );
}

/** From how many tools Set a tool apart offers a search. */
const searchFrom = 12;

/**
 * The tools that don't follow the choice, each with its kind, how it stands and the one action that
 * puts it back with the others, five then all on request; then, past twelve tools, Set a tool apart,
 * a search, and See all, every tool under Only read and Change something.
 */
function SetApart({ state, listed, counts, words }: { state: ToolsState; listed: Listed; counts: Counts; words: Named }) {
  const [all, setAll] = useState(false);
  const [mode, setMode] = useState<'search' | 'all' | undefined>(state.showing.words !== undefined ? 'search' : state.showing.all ? 'all' : undefined);
  // Focus follows what opens and closes: the search's field, the heading of every tool, or the button that opened either.
  const searching = useRef<HTMLButtonElement>(null);
  const seeing = useRef<HTMLButtonElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const apart = listed.tools.filter((tool) => tool.apart);
  const shown = all ? apart : apart.slice(0, toolsAtFirst);
  const show = (next: typeof mode) => {
    const was = mode;
    setMode(next);
    requestAnimationFrame(() => (next === 'all' ? heading.current?.focus() : next === undefined && (was === 'all' ? seeing : searching).current?.focus()));
  };
  const close = () => show(undefined);
  const toolbar = (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
      {counts.all > searchFrom && (
        <Button ref={searching} variant="outline" size="sm" onClick={() => show('search')}><Plus data-icon="inline-start" />Set a tool apart</Button>
      )}
      {mode === 'all' ? (
        <button type="button" className={linkLike} onClick={close}>Hide its tools</button>
      ) : (
        <button ref={seeing} type="button" className={linkLike} onClick={() => show('all')}>See all {toolsCounted(counts.all)}</button>
      )}
    </div>
  );
  return (
    <>
      <section aria-labelledby="tools-apart" className="flex flex-col gap-3">
        <div className="flex flex-col gap-1">
          <h3 id="tools-apart" className="text-base font-semibold">Set apart</h3>
          <p className="text-sm text-pretty text-muted-foreground">{apartSaid(apart.length)}</p>
        </div>
        {apart.length > 0 && (
          <ul className="flex flex-col gap-1.5">
            {shown.map((tool) => (
              <ToolRow key={tool.name} tool={tool} state={state} words={words} list="apart" kind />
            ))}
          </ul>
        )}
        {shown.length < apart.length && <button type="button" className={linkLike} onClick={() => setAll(true)}>{restSaid(shown.length, apart.length)}</button>}
        {mode === 'search' ? <Find state={state} listed={listed} counts={counts} words={words} close={close} /> : mode === undefined && toolbar}
      </section>
      {mode === 'all' && (
        <section aria-labelledby="tools-all" className="flex flex-col gap-3">
          <div className="flex flex-col gap-1">
            <h3 ref={heading} id="tools-all" tabIndex={-1} className="text-base font-semibold outline-none">Its {toolsCounted(counts.all)}</h3>
            <p className="text-sm text-pretty text-muted-foreground">Each in {words.name}’s own words. Always allow or Take back sets one apart from the choice above.</p>
          </div>
          <Kinds tools={listed.tools} state={state} words={words} list="all" />
          {toolbar}
        </section>
      )}
    </>
  );
}

/**
 * Finding a tool to set apart: a field that searches the service's tools by name and by what the
 * server says each does, a moment after you stop typing, and what it found under Only read and Change
 * something. Escape or the cross closes it.
 */
function Find({ state, listed, counts, words, close }: { state: ToolsState; listed: Listed; counts: Counts; words: Named; close: () => void }) {
  const [typed, setTyped] = useState(state.showing.words ?? '');
  const [found, setFound] = useState<{ words: string; names: string[] } | { words: string; problem: string }>();
  const query = typed.trim();
  useEffect(() => {
    if (!query) return setFound(undefined);
    let current = true;
    const waiting = setTimeout(() => {
      void state.find(query).then((answer) => current && setFound(Array.isArray(answer) ? { words: query, names: answer } : { words: query, problem: answer.problem }));
    }, 250);
    return () => {
      current = false;
      clearTimeout(waiting);
    };
  }, [query]);
  const byName = new Map(listed.tools.map((tool) => [tool.name, tool]));
  const tools = found && 'names' in found ? found.names.map((name) => byName.get(name)).filter((tool) => tool !== undefined) : [];
  return (
    <div className="flex flex-col gap-3">
      <div role="search" className="relative">
        <Search aria-hidden="true" className="pointer-events-none absolute top-1/2 left-4 size-[18px] -translate-y-1/2 text-muted-foreground" />
        <input
          type="search"
          autoFocus
          aria-label={`Search its ${toolsCounted(counts.all)}`}
          placeholder={`Search its ${toolsCounted(counts.all)}`}
          value={typed}
          onChange={(event) => setTyped(event.target.value)}
          onKeyDown={(event) => event.key === 'Escape' && close()}
          maxLength={200}
          className={cn('h-11 w-full rounded-full bg-muted pr-12 pl-11 text-base outline-none placeholder:text-muted-foreground [&::-webkit-search-cancel-button]:appearance-none', focusRing)}
        />
        <Button variant="ghost" size="icon-sm" aria-label="Close the search" className="absolute top-1/2 right-1.5 -translate-y-1/2 text-muted-foreground" onClick={close}><X /></Button>
      </div>
      {found && 'problem' in found && <FieldError>{found.problem}</FieldError>}
      {found && 'names' in found && (
        <>
          <p role="status" className="text-sm text-muted-foreground">{matchesSaid(tools.length, found.words)}</p>
          <Kinds key={found.words} tools={tools} state={state} words={words} list="found" />
        </>
      )}
    </div>
  );
}

/** Tools under Only read and Change something, five of each, then the rest on request. */
function Kinds({ tools, state, words, list }: { tools: ServiceToolData[]; state: ToolsState; words: Named; list: List }) {
  const [all, setAll] = useState<Record<string, boolean>>({});
  const kinds = [
    { key: 'reads', title: 'Only read', tools: tools.filter((tool) => tool.onlyReads) },
    { key: 'changes', title: 'Change something', tools: tools.filter((tool) => !tool.onlyReads) },
  ].filter((kind) => kind.tools.length > 0);
  return <div className="mt-1 flex flex-col gap-5">{kinds.map((kind) => {
    const shown = all[kind.key] ? kind.tools : kind.tools.slice(0, toolsAtFirst);
    return (
      <div key={kind.key} role="group" aria-labelledby={`tools-kind-${kind.key}`} className="flex flex-col gap-2">
        <p id={`tools-kind-${kind.key}`} className="text-sm">
          <span className="font-semibold">{kind.title}</span> <span className="text-muted-foreground">{toolsCounted(kind.tools.length)}</span>
        </p>
        <ul className="flex flex-col gap-1.5">
          {shown.map((tool) => (
            <ToolRow key={tool.name} tool={tool} state={state} words={words} list={list}
              line={tool.why === 'changed' ? <span className="text-sm text-pretty text-destructive">Changed since you allowed it, so it asks you first again.</span>
                : tool.why === 'unmarked' ? <span className="text-sm text-pretty text-destructive">{words.Name} no longer marks it as only reading, so it counts as changing something now.</span> : undefined} />
          ))}
        </ul>
        {shown.length < kind.tools.length && <button type="button" className={linkLike} onClick={() => setAll({ ...all, [kind.key]: true })}>{restSaid(shown.length, kind.tools.length)}</button>}
      </div>
    );
  })}</div>;
}

/**
 * One tool: its name, and its kind or the start of its description quoted, how it stands and its one
 * action, which flips it. Allowing one that changes something asks first, in place under the row.
 */
function ToolRow({ tool, state, words, list, kind = false, stands = true, plain = false, line }: {
  tool: ServiceToolData;
  state: ToolsState;
  words: Named;
  list: List;
  /** Its kind in place of its description, as Set apart has it. */
  kind?: boolean;
  /** How it stands, as every list but the notice says it. */
  stands?: boolean;
  /** No action of its own, as the notice's one tool, whose main action is its own. */
  plain?: boolean;
  line?: ReactNode;
}) {
  const action = actionOf(tool);
  const at: At = `${list} ${tool.name}`;
  const asking = state.asking?.what === 'tool' && state.asking.at === at;
  const runs = tool.runs !== null;
  return (
    <li className={cn('flex flex-col gap-2.5 rounded-xl bg-background pl-3.5', kind ? 'py-1.5 pr-1.5' : 'py-2.5 pr-2.5', kind && 'max-sm:py-2.5 max-sm:pr-2.5')}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 sm:flex-nowrap">
        <div className="flex min-w-0 basis-full flex-col sm:flex-1 sm:basis-auto">
          <span className="truncate text-base font-semibold" title={tool.name}>{tool.name}</span>
          {kind ? (
            <span className="text-sm text-muted-foreground">{tool.onlyReads ? 'Only reads' : 'Changes something'}</span>
          ) : tool.said && (
            <span className="line-clamp-2 text-sm text-pretty text-muted-foreground" title={tool.said}>“{tool.said}”</span>
          )}
          {line}
        </div>
        {stands && <span className={cn('shrink-0 text-sm whitespace-nowrap', !runs && 'text-muted-foreground')}>{runs ? 'Runs without asking you' : 'Asks you first'}</span>}
        {!plain && !asking && (
          <Button
            variant="outline"
            size="sm"
            className="ml-auto shrink-0"
            disabled={state.busy}
            aria-label={`${action.label} ${tool.name}`}
            onClick={() => (action.asks ? state.ask({ what: 'tool', at }) : void state.allow(at, [{ tool, runs: action.runs }]))}
          >
            {action.label}
          </Button>
        )}
      </div>
      {!plain && asking && <ToolAsked tool={tool} words={words} state={state} at={at} />}
      {!plain && !asking && state.problemAt(at) && <FieldError>{state.problemAt(at)}</FieldError>}
    </li>
  );
}

/** Before one tool that changes something runs without asking you, in the words Connections settled for it. */
function ToolAsked({ tool, words, state, at, tone = 'card' }: { tool: ServiceToolData; words: Named; state: ToolsState; at: At; tone?: 'card' | 'muted' }) {
  return (
    <Ask
      question={`Let ${tool.name} run without asking you?`}
      said={`It changes something ${words.there}. Your assistant can then run it whenever it decides to, as the server lists it now, and Homing won’t ask you first or be able to undo it.`}
      label="Allow it"
      busy={state.busy}
      tone={tone}
      problem={state.problemAt(at)}
      keep={() => state.ask()}
      go={() => state.allow(at, [{ tool, runs: 'changes' }])}
    />
  );
}

/** A question before something runs without asking you, asked in place, with Keep asking first. */
function Ask({ question, said, label, busy, keep, go, tone = 'card', problem }: {
  question: string;
  said: string;
  label: string;
  busy: boolean;
  keep: () => void;
  go: () => void;
  tone?: 'card' | 'muted';
  problem?: string;
}) {
  return (
    <div role="alertdialog" aria-label={question} className={cn('flex flex-col gap-3 rounded-xl p-4', tone === 'card' ? 'bg-card' : 'bg-muted')}>
      <div className="flex flex-col gap-1">
        <p className="text-base font-semibold text-pretty">{question}</p>
        <p className="max-w-[65ch] text-sm text-pretty">{said}</p>
      </div>
      <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
        <Button variant="outline" className={askButton} disabled={busy} autoFocus onClick={keep}>Keep asking</Button>
        <Button variant="destructive" className={cn(askButton, letRun)} disabled={busy} onClick={go}>{label}</Button>
      </div>
      {problem && <FieldError>{problem}</FieldError>}
    </div>
  );
}

/**
 * Where a tool that asks you first reaches you: a small picture of the card in the conversation, by
 * the connection's name and its first tool that changes something, with plain bars for the
 * arguments, hidden from screen readers.
 */
export function AskedFirst({ state, connection }: { state: ToolsState; connection: string }) {
  const tools = state.listed?.tools ?? [];
  const tool = (tools.find((one) => !one.onlyReads && one.why !== 'unmarked') ?? tools[0])?.name;
  const pill = 'inline-flex h-[26px] items-center rounded-full border px-2 text-xs font-semibold whitespace-nowrap';
  return (
    <>
      <p className="text-sm text-pretty text-muted-foreground">Your assistant stops, and you see exactly what it wants to run. In Claude, it’s a card like this in the conversation:</p>
      <div aria-hidden="true" className="flex flex-col gap-2.5 rounded-[14px] bg-background p-3.5">
        <p className="text-sm font-semibold text-pretty [overflow-wrap:anywhere]">
          Run {tool ?? <span className="inline-block h-2 w-16 rounded-full bg-foreground/15 align-middle" />} in {connection}?
        </p>
        <div className="flex flex-col gap-2 rounded-[10px] bg-change px-2.5 py-2.5">
          {[['w-9', 'w-28'], ['w-12', 'w-16']].map(([label, value]) => (
            <div key={label} className="flex items-center gap-2.5">
              <span className={cn('h-1.5 shrink-0 rounded-full bg-foreground/20', label)} />
              <span className={cn('h-1.5 rounded-full bg-foreground/40', value)} />
            </div>
          ))}
        </div>
        <div className="flex flex-wrap gap-1">
          <span className={cn(pill, 'border-transparent bg-primary text-primary-foreground')}>Run once</span>
          <span className={cn(pill, 'border-border bg-card')}>Always allow</span>
          <span className={cn(pill, 'border-border bg-card')}>Decline</span>
        </div>
      </div>
      <p className="text-sm text-pretty text-muted-foreground">Other assistants ask the same question in the conversation, or give you a link to it in Homing.</p>
    </>
  );
}
