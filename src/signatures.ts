// A signature for each of the person's mailboxes, kept in Homing (spec §6),
// since Microsoft gives no way to Outlook's own. The person sets it in the
// app, and Homing adds it below the text it writes in that mailbox. Only the
// person reads or sets it, never their assistant: row-level security shows it
// only to the person without one, and only they set it, directly.

import { kindOf, type Broker } from './connections.ts';
import { personOf, withPrincipal, type Session } from './db.ts';
import { hides } from './framing.ts';
import { signatureIn, signatureLength } from './mail.ts';
import { asOwner, grants, placesFor, problemOf, type Place } from './places.ts';

/** The person's own place by its id, with what its kind does, or undefined. */
async function placeOf(s: Session, placeId: string): Promise<Place | undefined> {
  const [row] = await s.tx<{ space: string }[]>`select space_id as space from places where id = ${placeId}::uuid and removed_at is null`;
  return row && (await placesFor(s, row.space, placeId)).find((one) => one.place === placeId);
}

/**
 * The signature of one of the person's places, by its id, or null: theirs only, for the person
 * themselves, never through an assistant, whatever row-level security does.
 */
export async function signatureOf(s: Session, placeId: string): Promise<string | null> {
  const person = personOf(s.principal);
  if (!person || s.principal.agent) return null;
  const [row] = await s.tx<{ text: string }[]>`
    select g.text from places p
    join connections c on c.id = p.connection_id
    join signatures g on (g.private_to, g.provider, g.tenant, g.account, g.kind, g.resource) = (p.private_to, c.provider, c.tenant, c.account, p.kind, p.resource)
    where p.id = ${placeId}::uuid and p.private_to = ${person}::uuid and c.person_id = ${person}::uuid and g.private_to = ${person}::uuid
  `;
  return row?.text ?? null;
}

/**
 * Sets the signature of one of the person's mailboxes, as they do in the app, or takes it away when
 * it's empty: plain text, its lines as written without the spaces that end them. Undefined when
 * there's no such mailbox of theirs, or why it isn't kept.
 */
export async function setSignature(s: Session, placeId: string, text: string): Promise<{ saved: string | null } | { refused: string } | undefined> {
  const place = await placeOf(s, placeId);
  if (!place || place.kind !== 'mailbox') return undefined;
  const signature = text.replace(/\r\n?/g, '\n').split('\n').map((line) => line.trimEnd()).join('\n').trim();
  if (hides(signature)) return { refused: 'That has characters that hide or turn text around. Write it again without them.' };
  if (signature.length > signatureLength) return { refused: `A signature is at most ${signatureLength.toLocaleString('en-US')} characters.` };
  await s.tx`select set_signature(${placeId}::uuid, ${signature || null})`;
  return { saved: signature || null };
}

/**
 * A signature to suggest for one of the person's mailboxes, from the end of their latest sent email,
 * read once, as the person, when they open the field, never kept. Null when nothing sensible is
 * found, or when Homing can't read the mailbox now; undefined when there's no such mailbox of theirs.
 */
export async function suggestSignature(broker: Broker, person: string, placeId: string): Promise<string | null | undefined> {
  const place = await withPrincipal(broker.sql, { person }, (s) => placeOf(s, placeId));
  if (!place || place.kind !== 'mailbox') return undefined;
  const connector = broker.connectors.get(place.connector);
  const kind = kindOf(connector, place.kind);
  if (!connector?.ready || !kind?.lastSent || place.status === 'needs attention' || !grants(place, kind.needs)) return null;
  try {
    const text = await asOwner(broker, connector, { person }, place, 'read', AbortSignal.timeout(10_000), (access) => kind.lastSent!(access));
    const found = text && signatureIn(text);
    return found && !hides(found) ? found : null;
  } catch (error) {
    // Said in the journal as reading would say it; the field is empty all the same.
    problemOf(connector, place, error);
    return null;
  }
}
