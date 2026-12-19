import { api, ApiError } from '@/lib/api';

/** An account Homing signs in to for you, such as your work Microsoft 365. Never its credentials. */
export interface ConnectionData {
  id: string;
  /** The service's connector, such as microsoft or slack, the service, such as "Microsoft 365", and whose page signing in is on, such as Microsoft's. */
  provider?: string;
  service: string;
  vendor: string;
  /** The account's address and name, as the service gives them. */
  address: string;
  name: string | null;
  /** What Homing may do with it, such as "read mail". */
  can: string[];
  /** Whether you let Homing act for you with it, or null where there's nothing more to allow. */
  acting: boolean | null;
  /** What letting Homing act for you allows, in a sentence. */
  actingSaid?: string | null;
  status: 'connected' | 'needs attention';
  connectedAt: string;
  refreshedAt: string;
}

/** Something of yours connected in a space, such as your mailbox, only for you. */
export interface PlaceData {
  id: string;
  /** What kind of place it is, such as a mailbox. */
  kind: string;
  /** The name of a place you chose, as the service named it then, such as a repository's. */
  name?: string | null;
  addedAt: string;
  /** The other spaces you use the same account in. */
  elsewhere: { id: string; name: string; personal: boolean }[];
  connection: ConnectionData;
  /** Whether the service granted what Homing needs there, such as acting for a calendar. */
  allowed: boolean;
  /** For a place your assistant reads in order, such as a mailbox: from when, and how far it has come, or null before it begins. */
  reading?: { began: string; reached: string } | null;
  /** What Homing never reads there, for anyone, or null for a place without the list. */
  neverRead?: NeverReadData | null;
  /** What Homing did there for you lately, newest first. */
  done?: DoneData[];
  /** For a mailbox: the signature Homing adds below what it writes there, or null for none. */
  signature?: SignatureData | null;
}

/**
 * A mailbox's signature: its text, line by line, and unless it's plain text, its HTML, which shows
 * its images by their content ids, each with its type and bytes in base64.
 */
export interface SignatureData {
  text: string;
  html: string | null;
  images: { id: string; type: string; data: string }[];
}

/** What runs without asking in a service: nothing, what its server marks as only reading, or everything. */
export type ToolChoice = 'nothing' | 'reads' | 'everything';

/**
 * A tool of a service, as its MCP server lists it now: its name, the start of its description on one
 * line, the server's own mark that it only reads, what stands for it as it is now, whether it runs
 * without asking you, by its mark now, whether it's set apart from the choice, and why it asks you
 * first again: it changed since you allowed it, it lost its only-reads mark, or the server added it.
 */
export interface ServiceToolData {
  name: string;
  said: string;
  onlyReads: boolean;
  fingerprint: string;
  runs: 'reads' | 'changes' | null;
  apart: boolean;
  why: 'changed' | 'unmarked' | 'added' | null;
}

/**
 * What a service can do: the choice it stands under, and whether you made it or it fits what you
 * allowed before there was one, whether it covers tools the server adds or changes later, what stands
 * for the list as shown, its tools, what the server added or changed in the last 30 days, newest first,
 * and how many tools Homing leaves out.
 */
export interface ServiceTools {
  choice: ToolChoice;
  chosen: boolean;
  later: boolean;
  listed: string;
  tools: ServiceToolData[];
  noticed: { name: string; what: 'added' | 'changed'; at: string }[];
  leftOut: number;
}

/** What a service can do, or why Homing couldn't ask it, with how many minutes to wait when it asked your services as often as it does in an hour. */
export type ServiceToolsData = ServiceTools | { problem: 'sign in' | 'unreachable' } | { problem: 'busy'; minutes: number };

/** Why a change to what runs without asking didn't happen, and when a tool it took changed meanwhile, the list as it is now. */
export type ToolsRefused = { problem: string; now?: ServiceTools };

/**
 * What a service's page does with its tools, through one of its places: asks what it can do, finds
 * tools by words, chooses what runs without asking, lets that cover tools the server adds or changes
 * later, and allows or takes back tools, each as it was shown, all or none.
 */
export interface ServiceToolActions {
  /** Its tools; again, right after a change, from the list Homing holds, which doesn't count toward how often Homing asks. */
  tools: (placeId: string, again?: boolean) => Promise<ServiceToolsData>;
  find: (placeId: string, words: string) => Promise<string[] | { problem: string }>;
  choose: (placeId: string, choice: ToolChoice, listed: string) => Promise<ToolsRefused | undefined>;
  later: (placeId: string, later: boolean) => Promise<ToolsRefused | undefined>;
  allow: (placeId: string, tools: { tool: ServiceToolData; runs: ServiceToolData['runs'] }[]) => Promise<ToolsRefused | undefined>;
}

/** Why a request about tools was refused, with the list as it is now when Homing answered it. */
const refused = (error: unknown): ToolsRefused => {
  const now = error instanceof ApiError && error.status === 409 && error.body.tools ? (error.body as unknown as ServiceTools) : undefined;
  return { problem: error instanceof Error ? error.message : 'Something went wrong. Try again.', ...(now && { now }) };
};

/** A service's tools, asked of Homing. */
export const serviceToolActions: ServiceToolActions = {
  tools: async (placeId, again) => {
    try {
      return await api<ServiceToolsData>(`/api/places/${placeId}/tools${again ? '?again' : ''}`);
    } catch {
      return { problem: 'unreachable' };
    }
  },
  find: async (placeId, words) => {
    try {
      const found = await api<ServiceToolsData | { names: string[] }>(`/api/places/${placeId}/tools?${new URLSearchParams({ q: words })}`);
      return 'names' in found ? found.names : { problem: 'Homing couldn’t search its tools just now. Try again in a moment.' };
    } catch (error) {
      return { problem: error instanceof Error ? error.message : 'Something went wrong. Try again.' };
    }
  },
  choose: async (placeId, choice, listed) => {
    try {
      await api(`/api/places/${placeId}/tools/choice`, { choice, listed });
    } catch (error) {
      return refused(error);
    }
  },
  later: async (placeId, later) => {
    try {
      await api(`/api/places/${placeId}/tools/later`, { later });
    } catch (error) {
      return refused(error);
    }
  },
  allow: async (placeId, tools) => {
    try {
      await api(`/api/places/${placeId}/tools`, { tools: tools.map(({ tool, runs }) => ({ tool: tool.name, fingerprint: tool.fingerprint, runs })) });
    } catch (error) {
      return refused(error);
    }
  },
};

/** A signature Homing found in the emails you sent, and how many of its images it left out, by why: larger than 200 KB, past five, or not found in the email. */
export type SuggestedSignature = SignatureData & { left: { large: number; many: number; missing: number } };

/**
 * Why Homing suggests no signature: the emails you sent lately share no ending, or where the
 * mailbox's own app keeps your signature, as Gmail does, none is saved there; what was found is too
 * long for a signature; Homing couldn't read the mailbox just now; or the account needs signing in again.
 */
export type NoSignature = 'none shared' | 'none saved' | 'too long' | 'unreachable' | 'sign in';

/** A signature as you save it: written as text, or a suggestion's HTML with its images. */
export type SavedSignature = { text: string } | { html: string; images: { id: string; data: string }[] };

/**
 * Something Homing did in a place for you: the action, such as mail.move, or send for an email you
 * approved, the assistant it was for, when, and a link to it in the service's own app, if there is one.
 */
export interface DoneData {
  operation: string;
  agent: string | null;
  at: string;
  link: string | null;
}

/** One entry of what's never read: in a mailbox, a sender, by an address or a domain, or a folder, by name; in a chat, a conversation, by the system's id. */
export type NeverReadEntry = { sender: string } | { folder: string } | { conversation: string };

/**
 * What Homing never reads in a place, with who added each entry and when, beside those it starts
 * with: your assistant by name, or null for you. A conversation has its name as Homing read it.
 */
export type NeverReadData = (NeverReadEntry & { name?: string; by?: string | null; at?: string })[];

/** The conversations you're in at a chat, for its never-read list, by name, each saying whether it's on it, and whether there are more than Homing lists at once, or why Homing couldn't ask. */
export type ConversationsToChoose = { conversations: { conversation: string; name: string; listed: boolean }[]; cut: boolean } | { problem: 'sign in' | 'unreachable' };

/**
 * A service this Homing is set up to reach: its connector, its name, whose page signing in is on, and
 * the kinds of place you choose there among those your account reaches, such as repositories, with
 * whether you let Homing reach more of them on the service's own page.
 */
export interface ConnectorData {
  id: string;
  name: string;
  vendor: string;
  chosen: { kind: string; place: string; places: string; more: boolean }[];
}

/** A place your account reaches, for you to choose: by the service's id and name, and whether it's in the space already. */
export interface PlaceToChooseData {
  resource: string;
  name: string;
  added: boolean;
}

/** What a connection needs of you before Homing uses all of it: signing in again, letting Homing act again, or nothing. */
export type Needs = 'sign in' | 'acting' | null;

/**
 * One of your connections, as Connections lists it: what it is, its entry in Homing's list, by its id,
 * name and mark, or none for one connected by its address, the kind it's grouped under, and what it
 * needs of you.
 */
export interface YoursData extends ConnectionData {
  entry: { id: string; name: string; mark: string | null } | null;
  kind: string;
  needs: Needs;
}

/**
 * A space's Connections: yours used there, each with its line in Homing's list, the kinds of place
 * you choose there, such as repositories, and what of it is used there, such as its mailbox and calendar.
 */
export interface SpaceConnectionsData {
  connections: (YoursData & { what: string | null; chosen: { kind: string; place: string; places: string }[]; places: { id: string; kind: string; name: string | null }[] })[];
}

/** Your connections, each with the spaces it's used in, of those you can open. */
export interface YourConnectionsData {
  connections: (YoursData & { places: { id: string; space: { id: string; name: string; personal: boolean } }[] })[];
}

/**
 * Of Homing's list, what Your connections shows: its kinds in order, the services someone with
 * nothing connected starts with, and every service this Homing lists, each by its id, name, kind,
 * line and mark.
 */
export interface ListedData {
  kinds: { id: string; name: string }[];
  starts: string[];
  entries: { id: string; name: string; kind: string; what: string; mark: string | null; connector: string }[];
}

/**
 * One part of a connection, by its kind, such as its mailbox: one of its places to reach it through
 * (via), whether the system grants what it needs, how far reading has come, what's never read, what
 * Homing did through any of its places lately, and a mailbox's signature.
 */
export interface PartData {
  kind: string;
  via: string;
  allowed: boolean;
  reading: { began: string; reached: string } | null;
  neverRead: NeverReadData | null;
  done: DoneData[];
  signature?: SignatureData | null;
}

/**
 * One connection's page: what it is, for a service its server's address, the kinds of place you
 * choose there, such as repositories, the spaces it's used in with what of it is used in each, and its
 * parts, none while it's used in no space.
 */
export interface ConnectionPageData extends YoursData {
  server: string | null;
  chosen: ConnectorData['chosen'];
  /** For a service where you set up the app Homing signs in as, such as Slack, its words for what one is made in and what identifies it. */
  byPerson?: OwnAppWords;
  /**
   * There, the app signing in again would use for its workspace: whether it's yours, who set it up
   * when it isn't, and the space it's offered to, or null when none is left.
   */
  app?: { mine: boolean; by: string | null; offered: string | null } | null;
  spaces: { id: string; name: string; personal: boolean; places: { id: string; kind: string; name: string | null }[] }[];
  parts: PartData[];
}

/** Where a sign-in starts, as Homing answers: the system's page, its host, a service's server, and whether that host is the one Homing's list has. */
export interface Started {
  url: string;
  signInAt: string;
  server: string | null;
  asListed: boolean;
}

/**
 * Signs in to one of your connections again, or lets Homing act with it, on the system's own page.
 * Where the page is the one Homing expects, it goes at once; a service's server names its own, so
 * where you'll sign in is said first. Or why not.
 */
export async function signInAgain(connection: string, act = false): Promise<{ signIn: ServiceSignIn } | { problem: string } | undefined> {
  try {
    const started = await api<Started>('/api/connections/start', { again: connection, ...(act && { act }) });
    const go = () => location.assign(started.url);
    if (started.asListed && !started.server) {
      go();
      return undefined;
    }
    return { signIn: { at: started.signInAt, server: started.server ?? undefined, go } };
  } catch (error) {
    return { problem: error instanceof Error ? error.message : 'Something went wrong. Try again.' };
  }
}

/** At a service where you set up the app Homing signs in as, such as Slack, its words: what one is made in, such as a workspace, and what you copy back from it. */
export interface OwnAppWords {
  tenant: { one: string; many: string };
  clientId: string;
  clientSecret: string;
}

/**
 * What happened when you came back from signing in with a service, such as Microsoft, or from its
 * page where you let Homing reach more, such as GitHub's: more, or a request its owners approve.
 * With an app you set up, such as for Slack: an account in another workspace than the app's, or the
 * service not accepting the app. Or, once you chose where to use it, that it's used there, or used
 * nowhere yet.
 */
export type ConnectionNotice = 'connected' | 'declined' | 'not-allowed' | 'expired' | 'failed' | 'unreachable' | 'no-mailbox' | 'another-account' | 'another-workspace' | 'app' | 'organization' | 'more' | 'requested' | 'used' | 'unused';

export const connectionNotices: ConnectionNotice[] = ['connected', 'declined', 'not-allowed', 'expired', 'failed', 'unreachable', 'no-mailbox', 'another-account', 'another-workspace', 'app', 'organization', 'more', 'requested', 'used', 'unused'];

/** Where a service signs you in, as its MCP server names it, which Homing says before you go there: the page's host, and going there. */
export interface ServiceSignIn {
  at: string;
  /** The server's address as it shows, when Homing gave it. */
  server?: string;
  go: () => void;
}

/** "Acme", "Acme and Beta", "Acme, Beta and your personal space". */
export function listed(names: string[]): string {
  return names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : (names[0] ?? '');
}

/** A space as a sentence names it: by its name, or "your personal space". */
export const spaceNamed = (space: { name: string; personal: boolean }) => (space.personal ? 'your personal space' : space.name);

/** What a connection goes by: your name for a service, otherwise the address it reaches, such as a mailbox's. */
export const nameOf = (connection: Pick<ConnectionData, 'provider' | 'name' | 'address'>) => (connection.provider === 'service' ? (connection.name ?? connection.address) : connection.address);

/** The service a connection is, as Homing's list names it, or as Service for one connected by its address. */
export const serviceOf = (connection: Pick<YoursData, 'entry' | 'provider' | 'service'>) => connection.entry?.name ?? (connection.provider === 'service' ? 'Service' : connection.service);

/** The name a connection's mark stands for: its service in Homing's list, or for one connected by its address, your name for it. */
export const markedAs = (connection: Pick<YoursData, 'entry' | 'provider' | 'service' | 'name' | 'address'>) => connection.entry?.name ?? (connection.provider === 'service' ? nameOf(connection) : connection.service);

/** The app where you find a mailbox or a calendar yourself: Gmail or Google Calendar for Google's, Outlook for Microsoft's, or the service itself. */
export const appOf = (place: Pick<PlaceData, 'kind' | 'connection'>) =>
  place.connection.vendor === 'Google' ? (place.kind === 'calendar' ? 'Google Calendar' : 'Gmail') : place.connection.vendor === 'Microsoft' ? 'Outlook' : place.connection.service;

/** Who stopped letting Homing in: the vendor, such as Microsoft, a listed service by its name, or its server. */
const whoOf = (connection: Pick<YoursData, 'entry' | 'provider' | 'vendor'>) => (connection.provider === 'service' ? (connection.entry?.name ?? 'Its server') : connection.vendor);

/** Why a connection needs you, as Connections and Home say it, or nothing when it doesn't. */
export function needsSaid(connection: Pick<YoursData, 'entry' | 'provider' | 'vendor' | 'needs'>): string | undefined {
  if (connection.needs === 'sign in') return `${whoOf(connection)} stopped letting Homing in, so it isn’t used until you sign in again.`;
  if (connection.needs === 'acting') return `${whoOf(connection)} no longer lets Homing act for you, so its calendar isn’t used until you allow it again.`;
  return undefined;
}
