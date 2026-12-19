// A signature for each of the person's mailboxes, kept in Homing (spec §6),
// since Microsoft gives no way to Outlook's own, and Gmail adds none to mail
// written through its API. Homing suggests the one the person's sent emails
// share, or Gmail's own, formatting and images included, the person
// saves it, or writes their own as text, in the app, and Homing adds it below
// the text it writes in that mailbox. Only the person reads or sets it, never
// their assistant: row-level security shows it and its images only to the
// person without one, and only they set it, directly.

import { randomBytes } from 'node:crypto';
import { kindOf, timeLimit, type Broker } from './connections.ts';
import { personOf, withPrincipal, type Session } from './db.ts';
import { hides } from './framing.ts';
import { imageTypeOf, signatureHtmlLength, signatureImages, signatureLength, type NoSignature, type Signature, type SignatureImage, type SignatureSuggested } from './mail.ts';
import { asOwner, grants, placesFor, problemOf, type Place } from './places.ts';
import { signatureOfHtml } from './signature-html.ts';

/** A signature as the app has it: its images' bytes in base64. */
export type SignatureData = { text: string; html: string | null; images: { id: string; type: string; data: string }[] };

/** A signature as the app has it. */
export const signatureData = (signature: Signature): SignatureData => ({
  text: signature.text,
  html: signature.html,
  images: signature.images.map((image) => ({ id: image.id, type: image.type, data: image.bytes.toString('base64') })),
});

/** The person's own place by its id, with what its kind does, or undefined. */
async function placeOf(s: Session, placeId: string): Promise<Place | undefined> {
  const [row] = await s.tx<{ space: string }[]>`select space_id as space from places where id = ${placeId}::uuid and removed_at is null`;
  return row && (await placesFor(s, row.space, placeId)).find((one) => one.place === placeId);
}

/**
 * The signature of one of the person's places, by its id, with its images, or null: theirs only,
 * for the person themselves, never through an assistant, whatever row-level security does.
 */
export async function signatureOf(s: Session, placeId: string): Promise<Signature | null> {
  const person = personOf(s.principal);
  if (!person || s.principal.agent) return null;
  const [row] = await s.tx<{ text: string; html: string | null; images: { id: string; type: string; bytes: string }[] }[]>`
    select g.text, g.html, coalesce((
      select json_agg(json_build_object('id', i.content_id, 'type', i.content_type, 'bytes', encode(i.bytes, 'base64')) order by i.position)
      from signature_images i
      where (i.private_to, i.provider, i.tenant, i.account, i.kind, i.resource) = (g.private_to, g.provider, g.tenant, g.account, g.kind, g.resource)
    ), '[]') as images
    from places p
    join connections c on c.id = p.connection_id
    join signatures g on (g.private_to, g.provider, g.tenant, g.account, g.kind, g.resource) = (p.private_to, c.provider, c.tenant, c.account, p.kind, p.resource)
    where p.id = ${placeId}::uuid and p.private_to = ${person}::uuid and c.person_id = ${person}::uuid and g.private_to = ${person}::uuid
  `;
  return row ? { text: row.text, html: row.html, images: row.images.map((image) => ({ id: image.id, type: image.type, bytes: Buffer.from(image.bytes, 'base64') })) } : null;
}

/** A signature as the person saves it: written as text, or the HTML of a suggestion, with the images it shows, by their content ids, in base64. */
export type SignatureSaved = { text: string } | { html: string; images: { id: string; data: string }[] };

/**
 * Sets the signature of one of the person's mailboxes, as they do in the app, or takes it away when
 * it's empty. Text is kept as written, its lines without the spaces that end them. HTML is kept only
 * as far as a signature keeps it, its text read from it, with only the images it shows, each PNG,
 * JPEG or GIF by its bytes, of at most 200 KB, five at most, under content ids of Homing's own, so
 * none is the same as one in an email it quotes. Undefined when there's no such mailbox of theirs,
 * or why it isn't kept.
 */
export async function setSignature(s: Session, placeId: string, saved: SignatureSaved): Promise<{ saved: Signature | null } | { refused: string } | undefined> {
  const place = await placeOf(s, placeId);
  if (!place || place.kind !== 'mailbox') return undefined;
  let signature: Signature;
  if ('text' in saved) {
    signature = { text: saved.text.replace(/\r\n?/g, '\n').split('\n').map((line) => line.trimEnd()).join('\n').trim(), html: null, images: [] };
    if (hides(signature.text)) return { refused: 'That has characters that hide or turn text around. Write it again without them.' };
  } else {
    const given = new Map<string, SignatureImage>();
    for (const image of saved.images) {
      const bytes = typeof image.data === 'string' && /^[A-Za-z0-9+/]*={0,2}$/.test(image.data) ? Buffer.from(image.data, 'base64') : Buffer.alloc(0);
      const type = imageTypeOf(bytes);
      if (typeof image.id !== 'string' || !type || bytes.length > signatureImages.bytes) {
        return { refused: `Each image in a signature is a PNG, JPEG or GIF of at most ${signatureImages.bytes / 1024} KB.` };
      }
      given.set(image.id.toLowerCase(), { id: `signature${given.size + 1}.${randomBytes(6).toString('hex')}@homing`, type, bytes });
    }
    const shown: SignatureImage[] = [];
    const found = signatureOfHtml(saved.html, (id) => {
      const image = given.get(id.toLowerCase());
      if (!image) return null;
      if (!shown.includes(image)) shown.push(image);
      return `cid:${image.id}`;
    });
    if (shown.length > signatureImages.most) return { refused: `A signature shows at most ${signatureImages.most} images.` };
    if (found.html.length > signatureHtmlLength) return { refused: 'That signature is longer than Homing keeps. Edit it as text instead.' };
    if (!found.text) return { refused: 'A signature needs some text, such as your name.' };
    signature = { text: found.text, html: found.html, images: shown };
  }
  if (signature.text.length > signatureLength) return { refused: `A signature is at most ${signatureLength.toLocaleString('en-US')} characters.` };
  if (!signature.text) {
    await s.tx`select set_signature(${placeId}::uuid, null)`;
    return { saved: null };
  }
  const images = signature.images.map((image) => ({ id: image.id, type: image.type, bytes: image.bytes.toString('base64') }));
  await s.tx`select set_signature(${placeId}::uuid, ${signature.text}, ${signature.html}, ${s.tx.json(images)})`;
  return { saved: signature };
}

/**
 * A signature to suggest for one of the person's mailboxes, the one their newest sent emails share,
 * or the one the mailbox's own app keeps, such as Gmail's, read as the person when they ask for it,
 * never kept, or why there's none: they share none, or none is saved there, what was found is too
 * long for a signature, Homing can't read the mailbox now, or the account needs signing in again.
 * Undefined when there's no such mailbox of theirs.
 */
export async function suggestSignature(broker: Broker, person: string, placeId: string): Promise<SignatureSuggested | { none: NoSignature } | undefined> {
  const place = await withPrincipal(broker.sql, { person }, (s) => placeOf(s, placeId));
  if (!place || place.kind !== 'mailbox') return undefined;
  const connector = broker.connectors.get(place.connector);
  const kind = kindOf(connector, place.kind);
  if (!connector?.ready || !kind?.signature) return { none: 'unreachable' };
  if (place.status === 'needs attention' || !grants(place, kind.needs)) return { none: 'sign in' };
  try {
    const found = await asOwner(broker, connector, { person }, place, 'read', timeLimit(15_000), (access) => kind.signature!(access));
    return typeof found === 'string' ? { none: found } : found.text ? found : { none: 'none shared' };
  } catch (error) {
    // Said in the journal as reading would say it.
    const problem = problemOf(connector, place, error);
    return { none: problem === 'needs attention' || problem === 'withdrawn' ? 'sign in' : 'unreachable' };
  }
}
