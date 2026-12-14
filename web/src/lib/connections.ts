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

/**
 * A tool of a service, as its MCP server lists it now: its name, the start of its description on one
 * line, the server's own mark that it only reads, what stands for it as it is now, whether it runs at
 * once because you accepted it as only reading or allowed it though it changes something, how you
 * took it last, as it was then, and whether it changed since.
 */
export interface ServiceToolData {
  name: string;
  said: string;
  onlyReads: boolean;
  fingerprint: string;
  runs: 'reads' | 'changes' | null;
  accepted: 'reads' | 'changes' | null;
  changed: boolean;
}

/**
 * What a service can do, and how many tools its server lists that Homing leaves out, or why Homing
 * couldn't ask it, with how many minutes to wait when it asked your services as often as it does in an hour.
 */
export type ServiceToolsData = { tools: ServiceToolData[]; leftOut: number } | { problem: 'sign in' | 'unreachable' } | { problem: 'busy'; minutes: number };

/** A signature Homing found in the emails you sent, and how many of its images it left out, by why: larger than 200 KB, past five, or not found in the email. */
export type SuggestedSignature = SignatureData & { left: { large: number; many: number; missing: number } };

/**
 * Why Homing suggests no signature: the emails you sent lately share no ending, what they share is
 * too long for a signature, Homing couldn't read the mailbox just now, or the account needs signing in again.
 */
export type NoSignature = 'none shared' | 'too long' | 'unreachable' | 'sign in';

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

/** One entry of what's never read: a sender, by an address or a domain, or a folder, by name. */
export type NeverReadEntry = { sender: string } | { folder: string };

/** What Homing never reads in a place, with who added each entry and when, beside those it starts with: your assistant by name, or null for you. */
export type NeverReadData = (NeverReadEntry & { by?: string | null; at?: string })[];

/**
 * A service this Homing is set up to reach: its connector, its name, whose page signing in is on, and
 * the kinds of place you choose there among those your account reaches, such as repositories, with
 * whether you let Homing reach more of them on the service's own page. For one where each person sets
 * up the app Homing signs in as, such as Slack, what one is made in, such as a workspace, and in a
 * space, the apps you may sign in with and how to set up another.
 */
export interface ConnectorData {
  id: string;
  name: string;
  vendor: string;
  chosen: { kind: string; place: string; places: string; more: boolean }[];
  byPerson?: { tenant: { one: string; many: string }; registrations?: RegistrationData[]; setUp?: SetUpData };
}

/** An app you set up at a service, by the workspace a sign-in showed it's for, such as acme.slack.com, or waiting for its first sign-in. Never its Client ID or secret. */
export interface RegistrationData {
  id: string;
  address: string | null;
  waiting: boolean;
}

/**
 * Setting up an app at a service, in its words: its page with what to fill in already filled in, what
 * you copy back from it and where you find that there, and what Homing may then do.
 */
export interface SetUpData {
  page: string;
  clientId: string;
  clientSecret: string;
  where: string;
  may: string;
}

/** Why an app you set up wasn't saved, and about which field. */
export interface SetUpProblem {
  field?: 'clientId' | 'clientSecret';
  message: string;
}

/** One of your accounts that reaches places you choose, such as repositories, wherever it's used, and which kinds. */
export interface ChoosingData {
  connection: ConnectionData;
  kinds: string[];
}

/** A place your account reaches, for you to choose: by the service's id and name, and whether it's in the space already. */
export interface PlaceToChooseData {
  resource: string;
  name: string;
  added: boolean;
}

/** A space's Connections: yours there, what this Homing can connect, and your accounts that reach places you choose. */
export interface SpaceConnectionsData {
  microsoft: boolean;
  connectors: ConnectorData[];
  /** Whether you can connect another system here by its MCP server's address. */
  services?: boolean;
  /** Whether you look after this Homing, so you're told how to set it up. */
  looksAfter: boolean;
  places: PlaceData[];
  choosing: ChoosingData[];
}

/** One of your accounts, with the spaces it's used in. */
export interface AccountConnectionData extends ConnectionData {
  places: { id: string; space: { id: string; name: string; personal: boolean } }[];
}

export interface ConnectedAccountsData {
  microsoft: boolean;
  connectors: ConnectorData[];
  connections: AccountConnectionData[];
}

/**
 * What happened when you came back from signing in with a service, such as Microsoft, or from its
 * page where you let Homing reach more, such as GitHub's: more, or a request its owners approve. With
 * an app someone set up, such as for Slack: an account in another workspace than the app's, or the
 * service not accepting the app.
 */
export type ConnectionNotice = 'connected' | 'declined' | 'not-allowed' | 'expired' | 'failed' | 'unreachable' | 'no-mailbox' | 'another-account' | 'another-workspace' | 'app' | 'organization' | 'more' | 'requested';

export const connectionNotices: ConnectionNotice[] = ['connected', 'declined', 'not-allowed', 'expired', 'failed', 'unreachable', 'no-mailbox', 'another-account', 'another-workspace', 'app', 'organization', 'more', 'requested'];

/** Where a service signs you in, as its MCP server names it, which Homing says before you go there: the page's host, and going there. */
export interface ServiceSignIn {
  at: string;
  /** The server's address as it shows, when Homing gave it. */
  server?: string;
  go: () => void;
}

/** What asking to connect a service comes to: where you'll sign in, the service of yours at that address already, that it's added here, or why not, and about which field. */
export type ServiceStep =
  | { signIn: ServiceSignIn }
  | { existing: { id: string; name: string | null; address: string } }
  | { added: true }
  | { problem: { field?: string; message: string } };

/** Asks to connect a service in a space: by its MCP server's address and your name for it, one of yours used here as well, or signing in to one again. */
export async function askService(spaceId: string, ask: { address: string; name: string } | { use: string } | { again: string }): Promise<ServiceStep> {
  try {
    const answer = await api<{ url?: string; signInAt?: string; server?: string; existing?: { id: string; name: string | null; address: string } }>(`/api/spaces/${spaceId}/connections/service`, ask);
    if (answer.existing) return { existing: answer.existing };
    const url = answer.url;
    if (!url) return { added: true };
    const go = () => {
      try {
        sessionStorage.setItem('homing-connecting', 'service');
      } catch {
        // Without it, what happened is said in Microsoft's words.
      }
      location.assign(url);
    };
    return { signIn: { at: answer.signInAt ?? new URL(url).host, server: answer.server, go } };
  } catch (error) {
    return { problem: { field: error instanceof ApiError ? error.field : undefined, message: error instanceof Error ? error.message : 'Something went wrong. Try again.' } };
  }
}
