// Finding someone by the email they sign in with. Emails live with sign-in,
// apart from Homing's own tables, so only the server's sign-in connection
// reads them, and only for a person who is signed in: an assistant never
// learns whether an email has an account (spec §1, #31). And the person's own
// time zone, as the app last saw it, which only they and their assistant read.

import type { Pool } from 'pg';
import { canonicalZone } from './calendar.ts';
import type { Session } from './db.ts';

/** Someone with an account, found by their email. */
export interface Account {
  id: string;
  name: string;
  email: string;
}

/** Finds people by the emails they sign in with. */
export type FindAccount = (email: string) => Promise<Account | undefined>;

/**
 * The account with this email, if there is one and the email is proven theirs: someone who joins
 * can type any address, and only an invite sent to it verifies it (spec §4: an email is a strong
 * signal, not proof). Emails match whatever their case.
 */
export function accountFinder(authPool: Pool): FindAccount {
  return async (email) => {
    const { rows } = await authPool.query<Account>('select "id", "name", "email" from auth."user" where lower("email") = lower($1) and "emailVerified"', [email.trim()]);
    return rows[0];
  };
}

// One plain address, as sign-in and invites take it.
const emailPattern = /^[^\s@<>()[\]\\,;:"]+@[^\s@<>()[\]\\,;:"]+\.[^\s@<>()[\]\\,;:"]+$/;

/** Whether the text is an email address rather than a name. */
export function isEmail(text: string): boolean {
  return emailPattern.test(text.trim()) && text.trim().length <= 254;
}

/** The person's own time zone, by its canonical IANA name, as the app last saw it, or undefined when it hasn't. */
export async function ownTimeZone(s: Session): Promise<string | undefined> {
  const [{ zone }] = await s.tx<{ zone: string | null }[]>`select own_time_zone() as zone`;
  return zone === null ? undefined : canonicalZone(zone);
}

/**
 * Keeps the time zone the person's own browser says they're in, as they use the app, by its
 * canonical name, and only when it changed. Only the person, directly, which the database checks.
 * Whether it's one.
 */
export async function setTimeZone(s: Session, zone: string): Promise<boolean> {
  const canonical = zone.length > 64 ? undefined : canonicalZone(zone);
  if (!canonical) return false;
  await s.tx`select set_time_zone(${canonical})`;
  return true;
}
