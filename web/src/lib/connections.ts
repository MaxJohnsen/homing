/** An account Homing signs in to for you, such as your work Microsoft 365. Never its credentials. */
export interface ConnectionData {
  id: string;
  /** The service's connector, such as microsoft or slack, and the service, such as "Microsoft 365". */
  provider?: string;
  service: string;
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
}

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

/** A space's Connections: yours there, and whether this Homing can connect Microsoft 365, and Slack. */
export interface SpaceConnectionsData {
  microsoft: boolean;
  slack?: boolean;
  /** Whether you look after this Homing, so you're told how to set it up. */
  looksAfter: boolean;
  places: PlaceData[];
}

/** One of your accounts, with the spaces it's used in. */
export interface AccountConnectionData extends ConnectionData {
  places: { id: string; space: { id: string; name: string; personal: boolean } }[];
}

export interface ConnectedAccountsData {
  microsoft: boolean;
  slack?: boolean;
  connections: AccountConnectionData[];
}

/** What happened when you came back from signing in with a service, such as Microsoft. */
export type ConnectionNotice = 'connected' | 'declined' | 'not-allowed' | 'expired' | 'failed' | 'unreachable' | 'no-mailbox' | 'another-account' | 'organization';

export const connectionNotices: ConnectionNotice[] = ['connected', 'declined', 'not-allowed', 'expired', 'failed', 'unreachable', 'no-mailbox', 'another-account', 'organization'];

/** The company whose page a service's sign-in is on, as people know it: Microsoft, or Slack. */
export const vendorOf = (provider?: string) => (provider === 'slack' ? 'Slack' : 'Microsoft');
