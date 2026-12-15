/** What Connections reads of a tool to tell whether it only reads, runs at once, or changed since you accepted it. */
type Taken = { onlyReads: boolean; runs: string | null; changed: boolean };

/**
 * Of a group of a service's tools, the ones its button to take all takes: those you never accepted or
 * allowed, never one the server changed since you did, which you read again on its own row; and the
 * ones Take back all takes back: those that run at once.
 */
const takenAll = <Tool extends Taken>(tools: Tool[]) => ({
  waiting: tools.filter((tool) => tool.runs === null && !tool.changed),
  running: tools.filter((tool) => tool.runs !== null),
});

/** A service's tools that its server marks as only reading, and those Accept all and Take back all take of them. */
export function readingTools<Tool extends Taken>(tools: Tool[]) {
  const reads = tools.filter((tool) => tool.onlyReads);
  return { reads, ...takenAll(reads) };
}

/** A service's tools that change something, or that its server doesn't say only read, and those Allow all and Take back all take of them. */
export function changingTools<Tool extends Taken>(tools: Tool[]) {
  const changing = tools.filter((tool) => !tool.onlyReads);
  return { changing, ...takenAll(changing) };
}

/** How many of its tools the server marks as only reading, as Connections says it: "120 of its 363 tools", "its one tool", "all 4 of its tools". */
export function readingMarked(reads: number, all: number): string {
  return reads < all ? `${reads} of its ${all} ${all === 1 ? 'tool' : 'tools'}` : all === 1 ? 'its one tool' : `all ${all} of its tools`;
}
