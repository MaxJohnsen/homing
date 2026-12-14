// What keeping app registrations in one table does to Homing's own registrations with servers made
// before it, on a live Homing: each comes out of service_registration as it went in, its sealed
// secret byte for byte, and a sign-in with one that has a secret still works, without registering
// again. The server is a stand-in (test/service.ts).

import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { readdir } from 'node:fs/promises';
import { after, before, test } from 'node:test';
import { connectorsFor, type Connector } from '../src/connectors.ts';
import { connect } from '../src/db.ts';
import { developmentSecret } from '../src/server.ts';
import { serviceCallback } from '../src/service.ts';
import { vault } from '../src/vault.ts';
import { freshDatabase, migrateAlone } from './reset.ts';
import { guardFor, ServiceStandIn } from './service.ts';

let urls: Awaited<ReturnType<typeof freshDatabase>>;
let app: ReturnType<typeof connect>, admin: ReturnType<typeof connect>;
let miro: ServiceStandIn;
let service: Connector;
const home = new URL('https://homing.test/');
const redirectUri = new URL(serviceCallback, home).toString();
const publicIssuer = 'https://public-registration.service.test';

type Registration = { clientId: string; authMethod: string; clientSecret: Uint8Array | null; secretExpiresAt: Date | null; forgotten: boolean };
/** What Homing gets for each registration, by the issuer and, where named, the client: before the migration, then after. */
let asked: [string, string | null][];
let kept: (Registration | undefined)[];

const registration = async (issuer: string, client: string | null) =>
  (await app<Registration[]>`select * from service_registration(${issuer}, ${client})`)[0];

/** Signs in at the stand-in as Homing does, to the code redeemed. */
async function signIn() {
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const asked = await service.auth!.signIn({ redirectUri, state: 'state', challenge, nonce: '', scopes: [], at: miro.address });
  assert.ok(!(asked instanceof URL));
  const back = new URL(await miro.signIn(asked.page.toString()));
  return service.auth!.redeem({ code: back.searchParams.get('code')!, verifier, redirectUri, nonce: '', scopes: [], at: miro.address, issuer: back.searchParams.get('iss'), kept: asked.kept });
}

before(async () => {
  const next = (await readdir('migrations')).find((file) => /^\d{4}_registrations\.sql$/.test(file))!;
  urls = await freshDatabase('registrations', { before: next });
  app = connect(urls.app);
  admin = connect(urls.admin);
  miro = await new ServiceStandIn('migrated-registration.service.test').start();
  Object.assign(miro, { registeredOnly: true, registers: true, issuesSecret: 'client_secret_basic' });
  service = connectorsFor({ service: { home: () => home, guard: guardFor(() => [miro]), sql: app, vault: vault(developmentSecret) } }).get('service')!;

  // Homing registered with Miro, which insists on a secret, when Ana signed in there.
  await signIn();
  // An older one there the server had forgotten, and a public one with another server.
  await admin`
    insert into service_registrations (issuer, client_id, auth_method, client_secret, secret_expires_at, registered_at, forgotten_at)
    values (${miro.issuer}, 'forgotten-at-miro', 'client_secret_post', ${Buffer.from('sealed secret of forgotten-at-miro')}, now() + interval '30 days', now() - interval '2 days', now() - interval '1 day'),
           (${publicIssuer}, 'public-at-elsewhere', 'none', null, null, now() - interval '3 days', null)
  `;
  const [client] = miro.clientsRegistered;
  asked = [[miro.issuer, null], [miro.issuer, client], [miro.issuer, 'forgotten-at-miro'], [publicIssuer, null], [publicIssuer, 'public-at-elsewhere']];
  kept = await Promise.all(asked.map(([issuer, client]) => registration(issuer, client)));
  await migrateAlone(urls.admin, urls.app, urls.auth);
});

after(async () => {
  await miro.close();
  await app.end();
  await admin.end();
});

test('each registration comes out as it went in, its sealed secret byte for byte', async () => {
  const [client] = miro.clientsRegistered;
  assert.equal(kept[0]?.clientId, client);
  assert.equal(kept[0]?.authMethod, 'client_secret_basic');
  assert.ok(kept[0]?.clientSecret);
  assert.equal(kept[2]?.forgotten, true);
  assert.equal(kept[3]?.authMethod, 'none');
  assert.deepEqual(await Promise.all(asked.map(([issuer, client]) => registration(issuer, client))), kept);
  assert.equal((await admin`select to_regclass('service_registrations') as old`)[0].old, null);
  assert.deepEqual(
    [...await admin`select provider, origin, person_id, tenant, client_id from registrations order by registered_at`],
    [
      { provider: 'service', origin: 'homing', personId: null, tenant: publicIssuer, clientId: 'public-at-elsewhere' },
      { provider: 'service', origin: 'homing', personId: null, tenant: miro.issuer, clientId: 'forgotten-at-miro' },
      { provider: 'service', origin: 'homing', personId: null, tenant: miro.issuer, clientId: client },
    ],
  );
});

test('a sign-in with the registration that has a secret still works, without registering again', async () => {
  const [client] = miro.clientsRegistered;
  miro.registers = false;
  const grant = await signIn();
  assert.equal(miro.lastSignIn!.get('client_id'), client);
  assert.ok(miro.issued.includes(grant.tokens.access));
  assert.equal(miro.registrations.length, 1);
});
