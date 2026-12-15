/** What Connections reads of a tool to tell whether it only reads, runs at once, or changed since you accepted it. */
type Taken = { onlyReads: boolean; runs: string | null; changed: boolean };

/**
 * A service's tools that its server marks as only reading, and of those, the ones Accept all takes:
 * those you never accepted, never one the server changed since you did, which you read again on its
 * own row; and the ones Take back all takes back: those that run at once.
 */
export function readingTools<Tool extends Taken>(tools: Tool[]) {
  const reads = tools.filter((tool) => tool.onlyReads);
  return { reads, waiting: reads.filter((tool) => tool.runs === null && !tool.changed), running: reads.filter((tool) => tool.runs !== null) };
}

/** How many of its tools the server marks as only reading, as Connections says it: "120 of its 363 tools", "its one tool", "all 4 of its tools". */
export function readingMarked(reads: number, all: number): string {
  return reads < all ? `${reads} of its ${all} ${all === 1 ? 'tool' : 'tools'}` : all === 1 ? 'its one tool' : `all ${all} of its tools`;
}
