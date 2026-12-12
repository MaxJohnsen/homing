// Requests to an address someone else chose, such as a service's MCP server a person added by its
// address, and every address its metadata names (spec §7). Homing's server makes them, so nothing
// they reach may be inside the network it runs in. One fetch does every such request: HTTPS only,
// the host resolved once, refused if any address it resolves to is loopback, private, link-local or
// otherwise not public, the connection made to the address that was checked, and no redirect
// followed. It's the whole floor for these requests, so nothing reaches an outside address another
// way.

import { lookup as resolve } from 'node:dns/promises';
import { request } from 'node:https';
import { BlockList, isIP, type LookupFunction } from 'node:net';

/**
 * How the fetch finds and checks addresses. Homing uses the system's resolver and takes only public
 * addresses; tests give their own resolver, the one address their stand-in listens on, and its
 * certificate.
 */
export interface Guard {
  /** Every address a host resolves to. */
  lookup?: (host: string) => Promise<{ address: string; family: number }[]>;
  /** Whether Homing may connect to an address and port. By default, any public address. */
  reachable?: (address: string, port: number) => boolean;
  /** Certificates to trust instead of the system's, in PEM, for tests' stand-ins. */
  ca?: string;
}

/** A request the guard refused before anything was sent, or a redirect it didn't follow, saying which in plain words. */
export class Unguarded extends Error {
  override name = 'Unguarded';
  readonly why: 'not https' | 'not public' | 'redirect' | 'not found' | 'too large';
  constructor(why: Unguarded['why']) {
    super(`Homing didn't make a request to an address someone else chose: ${why}.`);
    this.why = why;
  }
}

/**
 * Addresses that aren't public: unspecified, loopback, private, shared, link-local, documentation,
 * benchmarking, multicast and reserved ranges, and IPv6 forms that carry an IPv4 address inside,
 * which are refused whole rather than unwrapped.
 */
const notPublic = new BlockList();
for (const [network, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
] as const) notPublic.addSubnet(network, prefix, 'ipv4');
for (const [network, prefix] of [
  ['::', 128], ['::1', 128], ['::ffff:0:0', 96], ['::', 96], ['64:ff9b::', 96], ['64:ff9b:1::', 48], ['100::', 64], ['2001::', 23],
  ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20], ['5f00::', 16], ['fc00::', 7], ['fe80::', 10], ['fec0::', 10], ['ff00::', 8],
] as const) notPublic.addSubnet(network, prefix, 'ipv6');

/** Whether an address is public, which is the only kind Homing reaches at an address someone else chose. */
export function isPublic(address: string): boolean {
  const family = isIP(address);
  return family !== 0 && !notPublic.check(address, family === 4 ? 'ipv4' : 'ipv6');
}

/** How long a request may take, answer included, unless its signal says otherwise sooner. */
const requestTime = 10_000;
/** The most of an answer read, in bytes. */
const answerMost = 2 * 1024 * 1024;

/**
 * A fetch that keeps to the guard: only https, to a host whose every address is reachable, connected
 * to the address that was checked, with the certificate checked for the host. A redirect isn't
 * followed: it fails, as does an answer larger than 2 MB, while it's read.
 */
export function guardedFetch(guard: Guard = {}): (input: string | URL | Request, init?: RequestInit) => Promise<Response> {
  const lookup = guard.lookup ?? ((host: string) => resolve(host, { all: true, verbatim: true }));
  const reachable = guard.reachable ?? ((address: string) => isPublic(address));
  return async (input, init) => {
    const asked = new Request(input, init);
    const url = new URL(asked.url);
    if (url.protocol !== 'https:' || url.username || url.password) throw new Unguarded('not https');
    const host = url.hostname.replace(/^\[(.*)\]$/, '$1');
    const port = Number(url.port || 443);
    let addresses: { address: string; family: number }[];
    try {
      addresses = isIP(host) ? [{ address: host, family: isIP(host) }] : await lookup(host);
    } catch {
      throw new Unguarded('not found');
    }
    // Every address the name resolves to, so a name that also points inside is refused whatever the order.
    if (addresses.length === 0) throw new Unguarded('not found');
    if (!addresses.every(({ address }) => reachable(address, port))) throw new Unguarded('not public');
    const [checked] = addresses;
    const pinned: LookupFunction = (_name, options, done) => {
      if ((options as { all?: boolean }).all) (done as (error: null, all: { address: string; family: number }[]) => void)(null, [checked]);
      else done(null, checked.address, checked.family);
    };
    const body = asked.body ? Buffer.from(await asked.arrayBuffer()) : undefined;
    const headers: Record<string, string> = {};
    asked.headers.forEach((value, name) => {
      headers[name] = value;
    });
    if (body) headers['content-length'] = String(body.length);
    const signal = AbortSignal.any([AbortSignal.timeout(requestTime), ...(init?.signal ? [init.signal] : [])]);
    return new Promise<Response>((answer, fail) => {
      const sent = request(url, { method: asked.method, headers, lookup: pinned, servername: isIP(host) ? undefined : host, ca: guard.ca, signal, agent: false }, (got) => {
        const status = got.statusCode ?? 0;
        if (status >= 300 && status < 400) {
          got.resume();
          return fail(new Unguarded('redirect'));
        }
        // The answer as a web stream, read up to the most Homing reads, which stops asking once it's cancelled.
        let read = 0;
        let done = false;
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            const end = (error?: unknown) => {
              if (done) return;
              done = true;
              if (error) controller.error(error);
              else controller.close();
            };
            got.on('data', (chunk: Buffer) => {
              if (done) return;
              read += chunk.length;
              if (read > answerMost) {
                end(new Unguarded('too large'));
                got.destroy();
              } else controller.enqueue(new Uint8Array(chunk));
            });
            got.on('end', () => end());
            got.on('error', (error) => end(error));
          },
          cancel() {
            done = true;
            got.destroy();
          },
        });
        const replied = new Headers();
        for (const [name, value] of Object.entries(got.headers)) {
          for (const one of Array.isArray(value) ? value : value === undefined ? [] : [value]) replied.append(name, one);
        }
        const empty = status === 204 || status === 304 || asked.method === 'HEAD';
        if (empty) got.resume();
        answer(new Response(empty ? null : stream, { status: status < 200 || status > 599 ? 502 : status, headers: replied }));
      });
      sent.on('error', fail);
      sent.end(body);
    });
  };
}
