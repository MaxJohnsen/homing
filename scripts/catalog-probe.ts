// Asks every MCP server in Homing's catalog (src/catalog.json) again, with Homing's own checks for a
// server (probe, in src/service.ts): what starting to connect asks and checks, registering nowhere
// and signing in nowhere. A server Homing reaches as a client from its settings, such as Asana's,
// needs no more than that, and one that now takes Homing's document or lets it register shows as
// changed. Run it by hand, before a release and whenever an entry is added, never in
// CI, since it asks other people's servers. It prints each server, and why one failed, and exits
// with 1 when any did. An entry that fails twice, a week apart, leaves the list, and stays
// reachable by its address.
//
//   npm run catalog:probe                    every server
//   npm run catalog:probe -- linear notion   only those entries' servers
//   npm run catalog:probe -- --write         and keeps in the file where each signs in now and how
//                                            Homing is a client there, and, asking every server,
//                                            today's date

import { readFileSync, writeFileSync } from 'node:fs';
import { catalog, type Catalog } from '../src/catalog.ts';
import { Unguarded } from '../src/guard.ts';
import { probe, ServiceRefused, ServiceUnreachable } from '../src/service.ts';

const file = new URL('../src/catalog.json', import.meta.url);
const write = process.argv.includes('--write');
const only = process.argv.slice(2).filter((one) => !one.startsWith('--'));
const unknown = only.filter((id) => !catalog.entries.some((entry) => entry.id === id));
if (unknown.length > 0) {
  console.error(`Not in the catalog: ${unknown.join(', ')}`);
  process.exit(1);
}

// The file as written, which catalog.ts checked as it read it, so --write changes only what it found and keeps the rest as it is.
const kept = JSON.parse(readFileSync(file, 'utf8')) as Catalog;
const servers = kept.entries
  .filter((entry) => only.length === 0 || only.includes(entry.id))
  .flatMap((entry) => {
    const named = `${entry.id}${entry.heldBack ? ', held back' : ''}`;
    if ('regions' in entry) return entry.regions.map((region) => ({ named: `${named}, ${region.name}`, server: region }));
    return 'mcp' in entry ? [{ named, server: entry }] : [];
  });

// Homing's own address only keeps a server from naming a sign-in page on it.
const home = new URL(process.env.HOMING_URL ?? 'http://localhost');
const why = (error: unknown) =>
  error instanceof ServiceRefused ? error.code : error instanceof Unguarded ? error.why : error instanceof ServiceUnreachable ? 'didn’t answer' : String(error);

/** What each server answered, in the catalog's order, asked six at a time. */
const results: { failed?: string; changed: string[] }[] = [];
let next = 0;
await Promise.all(
  Array.from({ length: 6 }, async () => {
    while (next < servers.length) {
      const at = next++;
      const { server } = servers[at];
      try {
        const found = await probe(server.mcp, { home, given: server.client === 'settings' });
        const changed = [
          ...(found.signIn === server.signIn ? [] : [`signs in at ${found.signIn}, not ${server.signIn}`]),
          ...(found.client === server.client ? [] : [`takes Homing by ${found.client}, not ${server.client}`]),
        ];
        if (write) Object.assign(server, { signIn: found.signIn, client: found.client });
        results[at] = { changed };
      } catch (error) {
        results[at] = { failed: why(error), changed: [] };
      }
    }
  }),
);

for (const [at, { named, server }] of servers.entries()) {
  const { failed, changed } = results[at];
  console.log(`${failed ? 'fails ' : 'passes'} ${named}: ${server.mcp}${failed ? `, ${failed}` : ''}${changed.length > 0 ? `, ${changed.join(', ')}` : ''}`);
}
const failed = results.filter((one) => one.failed).length;
const changed = results.filter((one) => one.changed.length > 0).length;
console.log(`\n${servers.length - failed} of ${servers.length} servers pass, ${failed} fail, ${changed} changed${write ? ', kept in src/catalog.json' : ''}.`);
if (write) {
  if (only.length === 0) kept.probed = new Date().toISOString().slice(0, 10);
  writeFileSync(file, `${JSON.stringify(kept, null, 2)}\n`);
}
process.exitCode = failed > 0 ? 1 : 0;
