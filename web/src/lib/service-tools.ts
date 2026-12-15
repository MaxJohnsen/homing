/** What runs without asking in a service, as ToolChoice in connections.ts has it. */
type ToolChoice = 'nothing' | 'reads' | 'everything';

/** What the sentences read of a tool, as ServiceToolData in connections.ts has it. */
interface ServiceToolData {
  name: string;
  onlyReads: boolean;
  apart: boolean;
  why: 'changed' | 'unmarked' | 'added' | null;
}

/**
 * A service as a sentence names it: by its name in Homing's list, such as Tripletex, or as its server
 * for one connected by its address, "Its server" at the start of a sentence and "its server" in one.
 */
export interface Named {
  Name: string;
  name: string;
  /** Where something changes, "in Tripletex", or "there" for its server. */
  there: string;
}

export const named = (service: string | null): Named => ({ Name: service ?? 'Its server', name: service ?? 'its server', there: service ? `in ${service}` : 'there' });

/** "1 tool", "173 tools". */
export const toolsCounted = (n: number) => `${n} ${n === 1 ? 'tool' : 'tools'}`;

/** Of how many, as a button or a question says it: "both", "all 173", or for one, "it". */
const allOf = (n: number) => (n === 1 ? 'it' : n === 2 ? 'both' : `all ${n}`);

/** How many tools a service lists, how many its server marks as only reading, how many change something, and how many you set apart. */
export function countsOf(tools: Pick<ServiceToolData, 'onlyReads' | 'apart'>[]) {
  const reads = tools.filter((tool) => tool.onlyReads).length;
  return { all: tools.length, reads, changes: tools.length - reads, apart: tools.filter((tool) => tool.apart).length };
}

export type Counts = ReturnType<typeof countsOf>;

/** What the part says first: how many tools the server lists, that it says itself which only read, and where one that asks you first reaches you. */
export function introSaid({ all }: Counts, { Name }: Named): string {
  return `${Name} lists ${toolsCounted(all)}, and says itself ${all === 1 ? 'whether it only reads' : 'which of them only read'}. One that asks you first reaches you in the conversation, where you run it once, always allow it or decline.`;
}

/**
 * What a choice means, counted, as its card says it, and for one you didn't choose while tools are set
 * apart, that they follow it too.
 */
export function choiceSaid(choice: ToolChoice, { all, reads, changes, apart }: Counts, { Name, name }: Named, current: ToolChoice): string {
  const follow = apart && choice !== current ? (apart === 1 ? ' The tool you set apart follows it too.' : ` The ${apart} tools you set apart follow it too.`) : '';
  if (choice === 'nothing') return `Every tool asks you first.${follow}`;
  if (choice === 'reads') {
    if (reads === 0) return `${Name} marks none of its tools as only reading, so every tool asks you first.${follow}`;
    if (changes === 0) return `${Name} marks ${all === 1 ? 'its one tool' : `all ${all} of its tools`} as only reading, so ${all === 1 ? 'it runs' : 'they run'} without asking you.${follow}`;
    const read = reads === 1 ? `The one tool ${name} marks as only reading runs` : `The ${reads} tools ${name} marks as only reading run`;
    const change = changes === 1 ? 'The one that changes something, or that it doesn’t mark, asks you first.' : `The ${changes} that change something, or that it doesn’t mark, ask you first.`;
    return `${read} without asking you. ${change}${follow}`;
  }
  if (all === 1) return `Its one tool runs without asking you${changes ? ', though it changes something. Homing can’t undo what it does.' : '.'}${follow}`;
  if (changes === 0) return `All ${all} run without asking you.${follow}`;
  if (reads === 0) return `All ${all} run without asking you, though ${name} marks none as only reading. Homing can’t undo what they do.${follow}`;
  return `All ${all} run without asking you, ${changes === 1 ? 'the one that changes something' : `the ${changes} that change something`} too. Homing can’t undo what they do.${follow}`;
}

/** Before Everything: the question, what it means, counted, and its button. */
export function everythingAsked({ all, changes }: Counts, { Name, name, there }: Named, later: boolean) {
  const them = all === 1 ? 'it' : 'them';
  const change =
    changes === 0 ? `${Name} marks ${all === 1 ? 'it' : 'each'} as only reading.`
    : changes === all ? `${all === 1 ? 'It changes' : 'Each changes'} something ${there}, or ${name} doesn’t say it only reads.`
    : changes === 1 ? `One of them changes something ${there}, or ${name} doesn’t say it only reads.`
    : `${changes} of them change something ${there}, or ${name} doesn’t say they only read.`;
  return {
    question: `Let ${all === 1 ? 'its one tool' : allOf(all)} run without asking you?`,
    said: `${change} Your assistant can then run ${all === 1 ? 'it' : 'any of them'} whenever it decides to, as ${name} lists ${them} now, and Homing won’t ask you first or be able to undo what ${all === 1 ? 'it does' : 'they do'}. ${laterStill(later, name)}`,
    button: `Allow ${allOf(all)}`,
  };
}

/** What happens to a tool the server adds or changes later, as a question ends. */
const laterStill = (later: boolean, name: string) => `A tool ${name} adds or changes later ${later ? 'runs without asking you too' : 'still asks you first'}.`;

/**
 * The tick box's line: what it means off, what it does on, and once the server added or changed
 * something, how much and when, which you see on request.
 */
export function laterSaid(later: boolean, { name }: Named): string {
  return later
    ? `A tool ${name} adds or changes runs without asking you where the choice above covers it. Homing says here what changed.`
    : `Without this, a tool ${name} adds, or changes after you allowed it, asks you first until you allow it.`;
}

/** What the server added or changed in the last 30 days, and when it last did, as the tick box says it once something did. */
export function noticedSaid(noticed: { what: 'added' | 'changed' }[], last: string, { Name }: Named): string {
  const added = noticed.filter((one) => one.what === 'added').length;
  const changed = noticed.length - added;
  const what = [added && `added ${toolsCounted(added)}`, changed && `changed ${added ? changed : toolsCounted(changed)}`].filter(Boolean).join(' and ');
  return `${Name} ${what} in the last 30 days, ${noticed.length === 1 ? 'on' : 'the last on'} ${last}. ${noticed.length === 1 ? 'It follows' : 'They follow'} the choice above.`;
}

/** Before the tick box turns on: the question, and what it means under the choice. */
export function laterAsked(choice: ToolChoice, { name }: Named) {
  const covers = choice === 'everything'
    ? 'runs without asking you too, since the choice above covers every tool, and so does one that loses its only-reads mark.'
    : `runs without asking you too, where the choice above covers it: today, the tools it marks as only reading. Homing takes ${name}’s word for which tools only read, and can’t check it.`;
  return {
    question: `Let what ${name} adds or changes later run without asking you too?`,
    said: `Now, a tool runs without asking you only while ${name} lists it exactly as when you allowed it. With this, a tool ${name} adds, rewords or gives new inputs ${covers} A tool you set apart keeps its own setting, and Homing says here what changed.`,
  };
}

/** How many tools don't follow the choice, as Set apart says it. */
export function apartSaid(apart: number): string {
  return apart === 0 ? 'Every tool follows the choice above.' : apart === 1 ? '1 tool doesn’t follow the choice above.' : `${apart} tools don’t follow the choice above.`;
}

/** How many tools a search found, as it says it. */
export function matchesSaid(found: number, words: string): string {
  return found === 0 ? `No tool matches “${words}”.` : `${toolsCounted(found)} ${found === 1 ? 'matches' : 'match'} “${words}”.`;
}

/** How many tools of a list show before the rest, on request. */
export const toolsAtFirst = 5;

/** The way to the rest of a list: "Show all 71", or past fewer than five, "Show the other 3". */
export function restSaid(shown: number, all: number): string {
  const rest = all - shown;
  return rest >= toolsAtFirst ? `Show all ${all}` : rest === 1 ? 'Show the other one' : `Show the other ${rest}`;
}

/**
 * Tools that ask you first again, as the notice above the parts says it: those the server changed
 * since you allowed them, one that lost its only-reads mark among them, and those it added where the
 * choice would let them run; what Allow all takes, every one but those that lost their mark, each as
 * its mark says; and its button.
 */
export function noticeOf<Tool extends Pick<ServiceToolData, 'name' | 'onlyReads' | 'why'>>(tools: Tool[], { Name }: Named) {
  // Those that lost their mark last, since Allow all leaves them out.
  const waiting = [...tools.filter((tool) => tool.why && tool.why !== 'unmarked'), ...tools.filter((tool) => tool.why === 'unmarked')];
  const added = waiting.filter((tool) => tool.why === 'added');
  const changed = waiting.length - added.length;
  const again = waiting.filter((tool) => tool.why !== 'unmarked');
  const unmarked = waiting.filter((tool) => tool.why === 'unmarked');
  const one = waiting.length === 1 ? waiting[0].name : undefined;
  const said = !waiting.length ? ''
    : !added.length ? (one ? `${Name} changed ${one} since you allowed it, so it asks you first again.` : `${Name} changed ${changed} tools since you allowed them, so they ask you first again.`)
    : !changed ? (one ? `${Name} added ${one}, so it asks you first.` : `${Name} added ${added.length} tools, so they ask you first.`)
    : `${Name} added ${toolsCounted(added.length)}, and changed ${changed} since you allowed ${changed === 1 ? 'it' : 'them'}, so they ask you first.`;
  const allowAll = waiting.length === 1 ? (waiting[0].why === 'changed' ? 'Allow again' : 'Always allow')
    : again.length ? `Allow ${again.length === 1 ? again[0].name : allOf(again.length)}${added.length ? '' : ' again'}`
    : undefined;
  const leftOut = again.length && unmarked.length
    ? `${allowAll?.replace(/^Allow/, 'Allowing')} leaves out ${listedNames(unmarked.map((tool) => tool.name))}. Always allow asks first, as for any tool that changes something.`
    : undefined;
  // The one tool the main action takes, which it asks about as any one tool, when it takes one.
  const single = waiting.length === 1 ? waiting[0] : again.length === 1 ? again[0] : undefined;
  return { waiting, again, single, said, allowAll, leftOut };
}

/** Before Allow all again takes a tool that changes something: the question and what it means, in the words Everything uses. */
export function againAsked(again: Pick<ServiceToolData, 'onlyReads' | 'why'>[], { Name, name, there }: Named, later: boolean) {
  const n = again.length;
  const changes = again.filter((tool) => !tool.onlyReads).length;
  const added = again.filter((tool) => tool.why === 'added').length;
  const why = added === n ? `${Name} added ${n === 1 ? 'it' : 'them'} after you chose.` : added ? `${Name} added ${added} and changed ${n - added} since you allowed them.` : 'They changed since you allowed them.';
  const change = changes === n ? `Each changes something ${there}, or ${name} doesn’t say it only reads.` : changes === 1 ? `One of them changes something ${there}, or ${name} doesn’t say it only reads.` : `${changes} of them change something ${there}, or ${name} doesn’t say they only read.`;
  return {
    question: `Let ${allOf(n)} run without asking you${added ? '' : ' again'}?`,
    said: `${why} ${change} Your assistant can then run any of them whenever it decides to, as ${name} lists them now, and Homing won’t ask you first or be able to undo what they do. ${laterStill(later, name)}`,
  };
}

/** "get_a", "get_a and get_b", "get_a, get_b and get_c". */
const listedNames = (names: string[]) => (names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0]);
