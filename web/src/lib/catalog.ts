import { api, ApiError } from '@/lib/api';
import type { Needs, OwnAppWords, ServiceSignIn, Started } from '@/lib/connections';

/** One of your connections under a service in Homing's list: what it goes by, what it needs of you, and in a space, whether it's used there. */
export interface ListedYours {
  id: string;
  provider: string;
  name: string | null;
  address: string;
  needs: Needs;
  used?: boolean;
}

/**
 * An app you may sign in with at a service, by the workspace a sign-in showed it's for, such as
 * acme.slack.com: one you set up, or waiting for its first sign-in, with the space it's offered to,
 * if any, or while the offer doesn't hold, that it's offered (`dormant`), without the space, and
 * those you may offer it to; or one offered to you, with who offered it and the space. Never its
 * Client ID or secret.
 */
export interface OwnApp {
  id: string;
  address: string | null;
  waiting: boolean;
  mine: boolean;
  by: string | null;
  offered: { id: string; name: string } | null;
  dormant: boolean;
  offerTo: { id: string; name: string }[];
}

/**
 * At a service where each person sets up the app Homing signs in as, such as Slack, your apps there,
 * and setting up another in its words: its page with what to fill in already filled in, what you copy
 * back from it and where you find that there.
 */
export interface OwnApps {
  tenant: OwnAppWords['tenant'];
  registrations: OwnApp[];
  setUp: { page: string; clientId: string; clientSecret: string; where: string };
}

/**
 * A service in Homing's list, as this Homing reaches it: its line, what its server lets your
 * assistant do, what it asks of you first, its mark, its connector, whose page signing in is on,
 * whether connecting can let Homing act for you too, the kinds of place you choose there instead of
 * spaces, such as repositories, its servers, one for each region where it has them, each with the
 * host its sign-in page is on, yours there, and where you set up the app Homing signs in as, your
 * apps there.
 */
export interface CatalogEntry {
  id: string;
  name: string;
  kind: string;
  what: string;
  does: string | null;
  note: string | null;
  mark: string | null;
  connector: string;
  vendor: string;
  acting: boolean;
  chosen: { kind: string; place: string; places: string }[];
  servers: { region: { id: string; name: string } | null; server: string; signIn: string }[];
  yours: ListedYours[];
  byPerson: OwnApps | null;
}

/**
 * Homing's list on this Homing: its kinds that have a service here, where someone with nothing
 * connected starts, the services, yours under none of them, such as one connected by its address,
 * and for whoever looks after Homing, the services that show once it's set up for them.
 */
export interface CatalogData {
  kinds: { id: string; name: string }[];
  starts: string[];
  entries: CatalogEntry[];
  others: ListedYours[];
  notSetUp: string[];
}

/** What you were connecting when you left for the service's page, so what happened is said in its name when you're back. */
export const connectingKey = 'homing-connecting';
/** With an app you set up, such as for Slack, the workspace it's for, where known, so the line can name it. */
const connectingAtKey = 'homing-connecting-at';

/** Remembers what you're connecting, and with an app you set up, its workspace, for the line said when you're back. */
export function rememberConnecting(name: string, at?: string) {
  try {
    sessionStorage.setItem(connectingKey, name);
    if (at) sessionStorage.setItem(connectingAtKey, at);
    else sessionStorage.removeItem(connectingAtKey);
  } catch {
    // Without it, the line says "It" for the service.
  }
}

/** The workspace of the app you went to sign in with, said once. */
export function recallConnectingAt(): string | undefined {
  try {
    const at = sessionStorage.getItem(connectingAtKey) ?? undefined;
    sessionStorage.removeItem(connectingAtKey);
    return at;
  } catch {
    return undefined;
  }
}

/** What you were connecting, said once. */
export function recallConnecting(): string | undefined {
  try {
    const name = sessionStorage.getItem(connectingKey) ?? undefined;
    sessionStorage.removeItem(connectingKey);
    return name;
  } catch {
    return undefined;
  }
}

/**
 * What starting to connect comes to: on its way to the service's page, where you'll sign in first,
 * yours at that server already, the service in Homing's list an address is, or why not, and about
 * which field.
 */
export type StartStep =
  | { going: true }
  | { signIn: ServiceSignIn }
  | { existing: { id: string; name: string | null; address: string }[] }
  | { entry: { id: string; name: string } }
  | { problem: { field?: string; message: string } };

/**
 * Starts connecting: a service in Homing's list, by its id, region and whether to let Homing act, or
 * where you set up the app Homing signs in as, one you may use, by the workspace it's for, or one you
 * just set up, or a server by its address and your name for it, in a space if you started in one. A
 * listed service goes to its page at once when its server names the sign-in Homing's list has, which
 * the page said already; otherwise, as for an address, where you'll sign in is said first.
 */
export async function startConnecting(body: Record<string, unknown>, name: string, at?: string): Promise<StartStep> {
  try {
    const answer = await api<Started | { existing: { id: string; name: string | null; address: string }[] } | { entry: { id: string; name: string } }>('/api/connections/start', body);
    if ('existing' in answer) return { existing: answer.existing };
    if ('entry' in answer) return { entry: answer.entry };
    const go = () => {
      rememberConnecting(name, at);
      location.assign(answer.url);
    };
    if (answer.asListed) {
      go();
      return { going: true };
    }
    return { signIn: { at: answer.signInAt, server: answer.server ?? undefined, go } };
  } catch (error) {
    return { problem: { field: error instanceof ApiError ? error.field : undefined, message: error instanceof Error ? error.message : 'Something went wrong. Try again.' } };
  }
}
