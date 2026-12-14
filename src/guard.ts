// Requests to an address someone else chose, such as a service's MCP server a person added by its
// address, and every address its metadata names (spec §7). Homing's server makes them, so nothing
// they reach may be inside the network it runs in. One fetch does every such request: HTTPS on its
// usual port only, the host resolved once, refused if any address it resolves to is loopback,
// private, link-local or otherwise not public, the connection made to the addresses that were
// checked, and no redirect followed. Each says it comes from Homing, the same from every Homing, and
// nothing about the person or the install. It's the whole floor for these requests, so nothing
// reaches an outside address another way.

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
  /** The port a host is reached on, since every address asked is on https's own: 443, but for tests' stand-ins. */
  port?: (host: string) => number;
  /** Certificates to trust instead of the system's, in PEM, for tests' stand-ins. */
  ca?: string;
  /** How long a request may take, answer included, in milliseconds, and the most of an answer read, in bytes, shorter in tests. */
  time?: number;
  most?: number;
}

/** A request the guard refused before anything was sent, or a redirect it didn't follow, saying which in plain words. */
export class Unguarded extends Error {
  override name = 'Unguarded';
  readonly why: 'not https' | 'not public' | 'redirect' | 'not found' | 'too large' | 'too slow';
  constructor(why: Unguarded['why']) {
    super(`Homing didn't make a request to an address someone else chose: ${why}.`);
    this.why = why;
  }
}

/**
 * IPv4 addresses that aren't public: unspecified, loopback, private, shared, link-local,
 * documentation, benchmarking, multicast and reserved ranges.
 */
const notPublic = new BlockList();
for (const [network, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
] as const) notPublic.addSubnet(network, prefix, 'ipv4');

/**
 * Public IPv6 addresses: global unicast, 2000::/3, and nothing outside it, so loopback, unique local,
 * link-local, multicast and every form that carries an IPv4 address there, mapped, compatible or
 * translated, aren't. Within it, the ranges that aren't public either: IETF protocol assignments with
 * Teredo, documentation and 6to4.
 */
const globalUnicast = new BlockList();
globalUnicast.addSubnet('2000::', 3, 'ipv6');
const notPublicWithin = new BlockList();
for (const [network, prefix] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]] as const) notPublicWithin.addSubnet(network, prefix, 'ipv6');

/** Whether an address is public, which is the only kind Homing reaches at an address someone else chose. */
export function isPublic(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return !notPublic.check(address, 'ipv4');
  return family === 6 && globalUnicast.check(address, 'ipv6') && !notPublicWithin.check(address, 'ipv6');
}

/**
 * What every request says it is, unless its caller says otherwise, since some servers refuse a
 * request that names nothing: Homing, and where to read about it.
 */
const userAgent = 'Homing (+https://homing.place)';

/** How long a request may take, answer included, unless its signal says otherwise sooner. */
const requestTime = 10_000;
/** The most of an answer read, in bytes. */
const answerMost = 2 * 1024 * 1024;

/**
 * A fetch that keeps to the guard: only https on its usual port, to a host whose every address is
 * reachable, connected to those addresses, as Node picks among them, with the certificate checked
 * for the host, saying it's Homing. A redirect isn't followed: it fails, as does an answer larger
 * than 2 MB, while it's read, and a request with its answer that takes more than ten seconds.
 */
export function guardedFetch(guard: Guard = {}): (input: string | URL | Request, init?: RequestInit) => Promise<Response> {
  const lookup = guard.lookup ?? ((host: string) => resolve(host, { all: true, verbatim: true }));
  const reachable = guard.reachable ?? ((address: string) => isPublic(address));
  const most = guard.most ?? answerMost;
  return async (input, init) => {
    const asked = new Request(input, init);
    const url = new URL(asked.url);
    // An address with a port of its own isn't on https's, which is the only one Homing asks. Request refuses one with an account in it.
    if (url.protocol !== 'https:' || url.port) throw new Unguarded('not https');
    const host = url.hostname.replace(/^\[(.*)\]$/, '$1');
    const port = guard.port?.(host) ?? 443;
    let addresses: { address: string; family: number }[];
    try {
      addresses = isIP(host) ? [{ address: host, family: isIP(host) }] : await lookup(host);
    } catch {
      throw new Unguarded('not found');
    }
    // Every address the name resolves to, so a name that also points inside is refused whatever the order.
    if (addresses.length === 0) throw new Unguarded('not found');
    if (!addresses.every(({ address }) => reachable(address, port))) throw new Unguarded('not public');
    // The addresses checked, and no others, whatever the name resolves to by the time Node connects.
    const checked = addresses.map(({ address, family }) => ({ address, family }));
    const pinned: LookupFunction = (_name, options, done) => {
      if ((options as { all?: boolean }).all) (done as (error: null, all: { address: string; family: number }[]) => void)(null, checked);
      else done(null, checked[0].address, checked[0].family);
    };
    const body = asked.body ? Buffer.from(await asked.arrayBuffer()) : undefined;
    const headers: Record<string, string> = { 'user-agent': userAgent };
    asked.headers.forEach((value, name) => {
      headers[name] = value;
    });
    if (body) headers['content-length'] = String(body.length);
    const late = AbortSignal.timeout(guard.time ?? requestTime);
    const signal = AbortSignal.any([late, ...(init?.signal ? [init.signal] : [])]);
    // Past the time limit, a request, or an answer being read, fails as too slow.
    const why = (error: unknown) => (late.aborted ? new Unguarded('too slow') : error);
    return new Promise<Response>((answer, fail) => {
      const sent = request(url, { method: asked.method, headers, port, lookup: pinned, servername: isIP(host) ? undefined : host, ca: guard.ca, signal, agent: false }, (got) => {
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
              if (read > most) {
                end(new Unguarded('too large'));
                got.destroy();
              } else controller.enqueue(new Uint8Array(chunk));
            });
            got.on('end', () => end());
            got.on('error', (error) => end(why(error)));
            // An answer still coming when the time is up stops there.
            got.on('aborted', () => end(why(new Error('The answer stopped.'))));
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
      sent.on('error', (error) => fail(why(error)));
      sent.end(body);
    });
  };
}
