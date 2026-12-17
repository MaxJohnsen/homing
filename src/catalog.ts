// The catalog: the services Homing offers by name, kept in catalog.json, by kind, each with
// a line on what's there and how it's reached: a connector in Homing's own code (native), the
// service's own MCP server (mcp, or one for each region), or both. Each address comes from the
// vendor's own documentation and passed Homing's own checks for a server (probe, in service.ts),
// which `npm run catalog:probe` asks again by hand, never in CI, since it asks other people's
// servers. An entry also keeps the host its sign-in page was on then, and how Homing is a client
// there: by its client metadata document, by registering, or, where the server takes neither, as
// the client whoever runs a Homing registered there by hand and gave it in its settings. On a given
// Homing an entry resolves to its connector where this Homing is set up for it, otherwise to its MCP
// server through the service connector, where this Homing can be a client there, and otherwise isn't
// listed, so nothing is offered that can't work here. One held back, until a real sign-in shows it
// works, isn't listed either.

import { readFileSync } from 'node:fs';
import * as z from 'zod';
import type { Connector, Connectors } from './connectors.ts';
import { sameServer } from './service.ts';

/**
 * How Homing is a client of a server's authorization server, as probe found it: by its client
 * metadata document, by registering, or as the client a Homing's settings give for it.
 */
const client = z.enum(['metadata-document', 'registration', 'settings']);

/** One MCP server of a service: its address, the host its sign-in page was on when it was probed, and how Homing is a client there. */
const server = { mcp: z.string(), signIn: z.string(), client };
const oneServer = z.object(server);

/** What every entry has. */
const common = {
  id: z.string(),
  name: z.string(),
  kind: z.string(),
  what: z.string(),
  does: z.string().optional(),
  native: z.string().optional(),
  docs: z.string().nullable(),
  mark: z.string().nullable(),
  note: z.string().optional(),
  heldBack: z.string().optional(),
};

/**
 * A service in the catalog: one MCP server, one for each region, which the person chooses, or only
 * a connector of Homing's own. Its name, its line (what), what its server lets an assistant do,
 * which finishes "such as …" (does), what it asks of the person first (note), where its address
 * came from (docs), its mark, by Simple Icons' name for it or Homing's own, or none, and why it's
 * held back, if it is.
 */
const entry = z.union([
  z.strictObject({ ...common, does: z.string(), ...server }),
  z.strictObject({ ...common, does: z.string(), regions: z.array(z.strictObject({ id: z.string(), name: z.string(), ...server })).min(2) }),
  z.strictObject({ ...common, native: z.string() }),
]);

const file = z.strictObject({
  /** When its addresses were last asked, by catalog:probe. */
  probed: z.iso.date(),
  /** The kinds, in the order they show. */
  kinds: z.array(z.strictObject({ id: z.string(), name: z.string() })),
  /** The services someone with nothing connected yet is offered first, in order, of those this Homing lists. */
  starts: z.array(z.string()),
  entries: z.array(entry),
});

export type Entry = z.infer<typeof entry>;
export type Catalog = z.infer<typeof file>;

/** One of an entry's MCP servers, with its region where it has them. */
export type Server = z.infer<typeof oneServer> & { region?: { id: string; name: string } };

/** The catalog as catalog.json has it, checked as it's read. */
export const catalog: Catalog = file.parse(JSON.parse(readFileSync(new URL('./catalog.json', import.meta.url), 'utf8')));

/** An entry's MCP servers, one for each region where it has them, or none for one reached only by its connector. */
export function serversOf(entry: Entry): Server[] {
  if ('regions' in entry) return entry.regions.map(({ id, name, ...one }) => ({ ...one, region: { id, name } }));
  if ('mcp' in entry) return [{ mcp: entry.mcp, signIn: entry.signIn, client: entry.client }];
  return [];
}

/**
 * How an entry is reached on this Homing, or undefined when it isn't listed here: its own connector,
 * where it names one this Homing is set up for (ready), or else the service connector at its MCP
 * servers, where it has them, each reached as a client from the settings only where this Homing's
 * give one for the entry (given). One held back isn't listed anywhere.
 */
export function resolve(entry: Entry, connectors: Connectors): { connector: Connector; servers: Server[] } | undefined {
  if (entry.heldBack) return undefined;
  const native = entry.native ? connectors.get(entry.native) : undefined;
  if (native?.ready) return { connector: native, servers: [] };
  const service = connectors.get('service');
  const servers = serversOf(entry).filter((server) => server.client !== 'settings' || service?.auth.given?.has(entry.id));
  return servers.length > 0 && service?.ready ? { connector: service, servers } : undefined;
}

/** Whether an entry needs this Homing set up for it: a connector of Homing's own, or a server reached only as a client from the settings. */
export const needsSetUp = (entry: Entry): boolean => Boolean(entry.native) || serversOf(entry).some((server) => server.client === 'settings');

/**
 * The entry a connection is under, listed on this Homing or not: the one naming its connector, or,
 * for one through the service connector, the one whose MCP server it reaches, however its address is
 * spelled. So a connection made through a service's MCP server stays under its entry after Homing
 * gains a connector for it.
 */
export function entryOf(catalog: Catalog, connection: { provider: string; tenant: string }): Entry | undefined {
  if (connection.provider !== 'service') return catalog.entries.find((one) => one.native === connection.provider);
  return catalog.entries.find((one) => serversOf(one).some((server) => sameServer(server.mcp, connection.tenant)));
}
