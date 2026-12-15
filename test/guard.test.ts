// The guarded fetch (src/guard.ts), the whole floor for requests to an address someone else chose:
// which addresses count as public, and that a request keeps to what was checked. A name that also
// points inside is refused, a name that answers differently later is never asked again, the request
// goes only to the addresses checked, falling back among them, and an answer too large or too slow
// stops. The server it reaches is a local stand-in with the test-only authority's certificate.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:https';
import type { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';
import { guardedFetch, isPublic, Unguarded, type Guard } from '../src/guard.ts';
import { standInAuthority } from './service.ts';

test('only public addresses are public, in every form an address inside can take', () => {
  const public_ = ['8.8.8.8', '1.1.1.1', '2606:4700::1111', '2a00:1450:4001:80b::200e', '2001:4860:4860::8888', '3ffe::1'];
  const inside = [
    // Unspecified, loopback, private and shared (CGNAT).
    '0.0.0.0', '127.0.0.1', '127.255.255.254', '10.0.0.7', '172.16.0.1', '172.31.255.255', '192.168.1.1', '100.64.0.1', '100.127.255.255',
    // Link-local, with the cloud metadata address, and IETF's own.
    '169.254.0.1', '169.254.169.254', '192.0.0.1',
    // Documentation, benchmarking, 6to4 relay, multicast and reserved.
    '192.0.2.1', '198.51.100.1', '203.0.113.1', '198.18.0.1', '192.88.99.1', '224.0.0.1', '239.255.255.250', '240.0.0.1', '255.255.255.255',
    // IPv6: unspecified, loopback, unique local, link-local, site-local, multicast, documentation.
    '::', '::1', 'fc00::1', 'fd12:3456::1', 'fe80::1', 'fec0::1', 'ff02::1', '2001:db8::1', '3fff::1',
    // IPv4 mapped into IPv6, written either way, a public one too, and IPv4-translated (SIIT), each outside global unicast.
    '::ffff:127.0.0.1', '::ffff:7f00:1', '::ffff:a00:1', '::ffff:10.0.0.7', '::ffff:169.254.169.254', '::ffff:192.168.1.1', '::ffff:8.8.8.8',
    '::ffff:0:7f00:1', '::ffff:0:127.0.0.1', '::ffff:0:808:808',
    // IPv4-compatible, NAT64 (well-known and local), 6to4, Teredo, ORCHID and the discard prefix.
    '::127.0.0.1', '::a00:1', '64:ff9b::808:808', '64:ff9b::a00:1', '64:ff9b:1::1', '2002:808:808::1', '2002:a00:1::1', '2001::1', '2001:0:4136:e378::1', '2001:10::1', '100::1',
    // The segment-routing prefix, and anything else outside 2000::/3 that no list names.
    '5f00::1', '1fff:ffff::1', '4000::1', '8000::1', 'e000::1',
  ];
  assert.deepEqual(public_.filter((address) => !isPublic(address)), []);
  assert.deepEqual(inside.filter((address) => isPublic(address)), []);
  // Not an address at all.
  assert.equal(isPublic('example.com'), false);
});

let server: Server;
let port: number;
/** How many times the stand-in was asked, by path. */
const asked: string[] = [];

before(async () => {
  const tls = (name: string) => readFileSync(new URL(`./service-tls/${name}`, import.meta.url), 'utf8');
  server = createServer({ key: tls('key.pem'), cert: tls('cert.pem') }, (req, res) => {
    asked.push(req.url ?? '');
    if (req.url === '/ok') return res.writeHead(200, { 'content-type': 'text/plain' }).end('ok');
    if (req.url === '/large') return res.writeHead(200).end(Buffer.alloc(2 * 1024 * 1024 + 1, 'a'));
    if (req.url === '/most') return res.writeHead(200).end(Buffer.alloc(2 * 1024 * 1024, 'a'));
    // Answers at once, then keeps sending a little, never ending.
    if (req.url === '/dribble') {
      res.writeHead(200);
      const timer = setInterval(() => res.write('a'), 20);
      res.on('close', () => clearInterval(timer));
      return;
    }
    // Never answers.
    if (req.url === '/silent') return;
    res.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = (server.address() as AddressInfo).port;
});

after(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

/** A guard that resolves every name with lookup, reaches only loopback, and finds the stand-in on its port. */
const guardWith = (lookup: Guard['lookup'], more: Partial<Guard> = {}): Guard => ({
  lookup,
  reachable: (address) => address === '127.0.0.1' || address === '::1',
  port: () => port,
  ca: standInAuthority,
  ...more,
});

const refusal = async (fetching: Promise<Response>) => {
  try {
    const answer = await fetching;
    await answer.arrayBuffer();
  } catch (error) {
    return error instanceof Unguarded ? error.why : `not refused: ${String(error)}`;
  }
  return 'answered';
};

test('a name that resolves to a public address and a private one is refused, whichever comes first', async () => {
  for (const addresses of [
    [{ address: '127.0.0.1', family: 4 }, { address: '10.0.0.7', family: 4 }],
    [{ address: '10.0.0.7', family: 4 }, { address: '127.0.0.1', family: 4 }],
  ]) {
    const before = asked.length;
    assert.equal(await refusal(guardedFetch(guardWith(async () => addresses))('https://mixed.service.test/ok')), 'not public');
    assert.equal(asked.length, before);
  }
});

test('a name is resolved once: when it answers differently later, as in DNS rebinding, it isn’t asked again', async () => {
  let lookups = 0;
  // First the address that may be reached, then one inside.
  const rebinding = async () => [{ address: lookups++ === 0 ? '127.0.0.1' : '10.0.0.7', family: 4 }];
  const answer = await guardedFetch(guardWith(rebinding))('https://rebinding.service.test/ok');
  assert.deepEqual([answer.status, await answer.text(), lookups], [200, 'ok', 1]);
});

test('every address checked can be connected to, so Node falls back from one that doesn’t answer to the next', async () => {
  // Nothing listens on IPv6's loopback there, so the request goes on to IPv4's.
  const both = async () => [{ address: '::1', family: 6 }, { address: '127.0.0.1', family: 4 }];
  const answer = await guardedFetch(guardWith(both))('https://both.service.test/ok');
  assert.deepEqual([answer.status, await answer.text()], [200, 'ok']);
});

test('only https on its own port: plain http and another port are refused before anything is sent', async () => {
  const fetch = guardedFetch(guardWith(async () => [{ address: '127.0.0.1', family: 4 }]));
  const before = asked.length;
  for (const address of ['http://plain.service.test/ok', `https://port.service.test:${port}/ok`, 'https://port.service.test:8443/ok']) {
    assert.equal(await refusal(fetch(address)), 'not https', address);
  }
  assert.equal(asked.length, before);
  // The port https has anyway is its own.
  assert.equal((await fetch('https://default.service.test:443/ok')).status, 200);
});

test('an answer larger than 2 MB is refused as it’s read, and one of 2 MB is read whole', async () => {
  const fetch = guardedFetch(guardWith(async () => [{ address: '127.0.0.1', family: 4 }]));
  assert.equal(await refusal(fetch('https://large.service.test/large')), 'too large');
  assert.equal((await (await fetch('https://large.service.test/most')).arrayBuffer()).byteLength, 2 * 1024 * 1024);
});

test('a request that takes longer than its time, waiting for an answer or reading one that keeps coming, stops', async () => {
  const fetch = guardedFetch(guardWith(async () => [{ address: '127.0.0.1', family: 4 }], { time: 300 }));
  const began = performance.now();
  assert.equal(await refusal(fetch('https://slow.service.test/silent')), 'too slow');
  assert.equal(await refusal(fetch('https://slow.service.test/dribble')), 'too slow');
  assert.ok(performance.now() - began < 3000);
});
