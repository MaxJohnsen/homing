/** What Connections reads of a tool to tell whether it only reads, runs without asking you, or changed since you allowed it. */
type Taken = { onlyReads: boolean; runs: string | null; changed: boolean };

/**
 * A group of a service's tools, those that changed since you allowed them first, and what its buttons
 * take: Allow all again, those that changed; Allow all, those you never allowed; and Take back all,
 * those that run without asking you.
 */
const takenAll = <Tool extends Taken>(tools: Tool[]) => {
  const changed = tools.filter((tool) => tool.changed);
  return {
    listed: [...changed, ...tools.filter((tool) => !tool.changed)],
    changed,
    waiting: tools.filter((tool) => tool.runs === null && !tool.changed),
    running: tools.filter((tool) => tool.runs !== null),
  };
};

/** A service's tools that its server marks as only reading, and what each of its buttons takes of them. */
export function readingTools<Tool extends Taken>(tools: Tool[]) {
  const { listed, ...taken } = takenAll(tools.filter((tool) => tool.onlyReads));
  return { reads: listed, ...taken };
}

/** A service's tools that change something, or that its server doesn't say only read, and what each of its buttons takes of them. */
export function changingTools<Tool extends Taken>(tools: Tool[]) {
  const { listed, ...taken } = takenAll(tools.filter((tool) => !tool.onlyReads));
  return { changing: listed, ...taken };
}

/** How many of its tools the server marks as only reading, as Connections says it: "120 of its 363 tools", "its one tool", "all 4 of its tools". */
export function readingMarked(reads: number, all: number): string {
  return reads < all ? `${reads} of its ${all} ${all === 1 ? 'tool' : 'tools'}` : all === 1 ? 'its one tool' : `all ${all} of its tools`;
}
