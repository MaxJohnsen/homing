// The catalog (src/catalog.json): the services Homing offers by name. `npm run catalog:probe` asks
// their servers with Homing's own checks, by hand; here, without asking anyone, every entry has a
// kind, a line, a mark the app has or none, and an address Homing takes or a connector in Homing's
// code, under an id no other entry or address of Connections has, and one reached only as a client
// from Homing's settings names settings Homing reads. On a given Homing an entry resolves to Homing's
// own connector only where this Homing is set up for it, to its MCP server otherwise, as a client
// from the settings only where they give one, and isn't listed with neither, or while it's held back.
// Ledger, the test connector, stands for a connector Homing gains for a service it already lists.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getDomain } from 'tldts';
import { catalog, resolve, serversOf, type Entry } from '../src/catalog.ts';
import { connectorsFor } from '../src/connectors.ts';
import { developmentSecret } from '../src/server.ts';
import { clientSettings, sameServer, serviceAddress } from '../src/service.ts';
import { vault } from '../src/vault.ts';
import { marks, ownMarks } from '../web/src/lib/marks.ts';
import { db } from './helpers.ts';
import { Ledger } from './ledger.ts';

const service = { home: () => new URL('https://homing.example'), sql: db, vault: vault(developmentSecret) };
/** A Homing set up for Microsoft 365, Google, GitHub and Asana, and one set up for none. Slack needs nothing set up, since each person sets up its app. */
const setUp = connectorsFor({
  microsoft: { clientId: 'homing', tenant: 'common', credential: { secret: 'secret' }, login: 'https://login.microsoftonline.com', graph: 'https://graph.microsoft.com' },
  google: { clientId: 'homing', secret: 'secret', accounts: 'https://accounts.google.com', token: 'https://oauth2.googleapis.com', userinfo: 'https://openidconnect.googleapis.com', api: 'https://gmail.googleapis.com', calendar: 'https://www.googleapis.com' },
  github: { clientId: 'homing', secret: 'secret', app: 'homing', login: 'https://github.com', api: 'https://api.github.com', archives: 'https://codeload.github.com' },
  service: {
    ...service,
    clients: [{ entry: 'asana', server: 'https://mcp.asana.com/v2/mcp', issuer: 'https://app.asana.com', id: '1200000000000001', secret: 'secret', method: 'client_secret_post', settings: ['ASANA_CLIENT_ID', 'ASANA_CLIENT_SECRET'] }],
  },
});
const bare = connectorsFor({ service });

const entry = (id: string) => catalog.entries.find((one) => one.id === id)!;
/** How an entry is reached: its connector, and the address of each of its servers, by region where it has them. */
const reached = (one: Entry, connectors = setUp) => {
  const resolved = resolve(one, connectors);
  return resolved && [resolved.connector.id, resolved.servers.map((server) => (server.region ? `${server.region.id} ${server.mcp}` : server.mcp))];
};

test('every service in the catalog has a kind, a line and an address Homing takes, or a connector of Homing’s own, and no two share an id', () => {
  const ids = catalog.entries.map((one) => one.id);
  assert.deepEqual(ids.filter((id, at) => ids.indexOf(id) !== at), []);
  // An id names the entry's own page under /connections/add, beside the addresses Connections has there.
  assert.deepEqual(ids.filter((id) => !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(id) || ['address', 'more', 'callback', 'setup'].includes(id)), []);
  const kinds = catalog.kinds.map((kind) => kind.id);
  assert.equal(new Set(kinds).size, kinds.length);
  assert.deepEqual(catalog.starts.filter((id) => !ids.includes(id)), []);

  const line = /^[^\p{Cc}\n]{1,100}$/u;
  for (const one of catalog.entries) {
    assert.ok(kinds.includes(one.kind), `${one.id}: ${one.kind}`);
    for (const said of [one.name, one.what, one.does ?? 'none']) assert.match(said, line, one.id);
    assert.ok(!one.what.endsWith('.') && !one.does?.endsWith('.'), one.id);
    assert.ok(one.note === undefined || one.note.endsWith('.'), one.id);
    // A mark the app has: one Homing ships itself, or one npm run marks wrote from Simple Icons.
    assert.ok(one.mark === null || ownMarks.includes(one.mark) || Object.hasOwn(marks, one.mark), `${one.id}: no mark ${one.mark}`);
    assert.ok(one.docs === null || new URL(one.docs).protocol === 'https:', one.id);
    if (one.native) assert.ok(setUp.has(one.native), `${one.id}: no connector ${one.native}`);
    const servers = serversOf(one);
    assert.ok(one.native || servers.length > 0, one.id);
    // An address Homing takes as a person would give it, https on its usual port, and the host of a sign-in page on a site of its own.
    for (const server of servers) {
      assert.equal(serviceAddress(server.mcp), server.mcp, one.id);
      assert.deepEqual([new URL(server.mcp).protocol, new URL(server.mcp).port], ['https:', ''], one.id);
      assert.equal(new URL(`https://${server.signIn}`).host, server.signIn, one.id);
      assert.notEqual(getDomain(server.signIn, { allowPrivateDomains: true }), null, one.id);
      // Reached only as a client from Homing's settings: settings Homing reads give one for it, for this server.
      assert.ok(server.client !== 'settings' || clientSettings.some((setting) => setting.entry === one.id && sameServer(setting.server, server.mcp)), one.id);
    }
    const regions = servers.flatMap((server) => (server.region ? [server.region.id] : []));
    assert.equal(new Set(regions).size, regions.length, one.id);
  }
});

test('someone with nothing connected is offered the two mailboxes and calendars first, Microsoft 365, then Google', () => {
  assert.deepEqual(catalog.starts.slice(0, 2), ['microsoft-365', 'google']);
});

test('a service resolves to Homing’s own connector only on a Homing set up for it, to its MCP server otherwise, and isn’t listed when it has neither', () => {
  // Set up for them, Microsoft 365, Google and GitHub are each reached by Homing's own connector, as Slack is; Linear by its server, and Intercom by its region's.
  assert.deepEqual(['microsoft-365', 'google', 'slack', 'github'].map((id) => reached(entry(id))), [['microsoft', []], ['google', []], ['slack', []], ['github', []]]);
  assert.deepEqual(reached(entry('linear')), ['service', ['https://mcp.linear.app/mcp']]);
  assert.deepEqual(reached(entry('intercom')), ['service', ['us https://mcp.intercom.com/mcp', 'eu https://mcp.eu.intercom.com/mcp']]);

  // On a Homing set up for none of them, the three aren't listed, as nothing is offered that can't work, while Slack and Linear still are.
  assert.deepEqual(['microsoft-365', 'google', 'slack', 'github'].map((id) => reached(entry(id), bare)), [undefined, undefined, ['slack', []], undefined]);
  assert.deepEqual(reached(entry('linear'), bare), ['service', ['https://mcp.linear.app/mcp']]);

  // Asana's server takes only a client registered there by hand: it's listed where this Homing's settings give one, and nowhere else.
  assert.deepEqual(reached(entry('asana')), ['service', ['https://mcp.asana.com/v2/mcp']]);
  assert.equal(reached(entry('asana'), bare), undefined);

  // One held back until a real sign-in shows it works isn't listed anywhere.
  assert.equal(reached(entry('clickup')), undefined);

  // A service Homing gains a connector of its own for is reached through it where this Homing is set up for it, and through its server elsewhere.
  const ledger: Entry = {
    id: 'ledger', name: 'Ledger', kind: 'finance', what: 'Companies and invoices', does: 'reading your invoices', native: 'ledger',
    mcp: 'https://mcp.ledger.test/mcp', signIn: 'ledger.test', client: 'metadata-document', docs: null, mark: null,
  };
  assert.deepEqual(reached(ledger, connectorsFor({ service }, [new Ledger().connector])), ['ledger', []]);
  for (const connectors of [connectorsFor({ service }, [new Ledger({ ready: false }).connector]), bare]) {
    assert.deepEqual(reached(ledger, connectors), ['service', ['https://mcp.ledger.test/mcp']]);
  }
  // With neither a connector this Homing is set up for nor a server of its own, it isn't listed.
  const connectorOnly: Entry = { id: 'ledger', name: 'Ledger', kind: 'finance', what: 'Companies and invoices', native: 'ledger', docs: null, mark: null };
  assert.equal(reached(connectorOnly, bare), undefined);
});
