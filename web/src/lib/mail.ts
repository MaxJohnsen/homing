import type { Recipient, Sending, SendWords } from './proposals.ts';

/**
 * An email waiting for you to send it, as the decision page and the card show it: what it is, the
 * account it goes from, every recipient by address, its subject and text, the email it quotes and
 * the attachments it takes along, where its draft opens, and how sending it ended.
 */
export interface EmailSendData extends Sending {
  what: 'email';
  kind: 'new' | 'reply' | 'reply all' | 'forward';
  to: Recipient[];
  cc: Recipient[];
  bcc: Recipient[];
  subject: string | null;
  text: string;
  /** How its text is laid out in its draft: lines, lists and tables. None for an email written before Homing laid text out, which shows as its text. */
  blocks?: MailBlock[] | null;
  quoting: { from: { name: string | null; address: string | null } | null; at: string | null; subject: string | null } | null;
  /** What it takes along: its files, each by its name if it has one, and the images in its text, which have none. */
  attachments: { name: string | null; inline: boolean }[];
  /** The mailbox's own app, where its draft is, such as Gmail. None for Outlook's, as every email proposed before Homing kept it is. */
  app?: string;
  /**
   * Once it won't be sent: its draft discarded, to Deleted Items in Outlook or for good in Gmail, kept as it was changed in its app, sent from there or on its way, or gone from Drafts, or null while it's still in Drafts.
   * Taken over in its app: sent from there, changed and left in Drafts, or gone from Drafts.
   */
  draft: 'discarded' | 'kept' | 'sent' | 'gone' | null;
}

/** A stretch of a line of an email's text: its text, and whether it's bold or italic. */
export interface MailRun {
  text: string;
  bold?: true;
  italic?: true;
}

/** A list in an email's text: bullets, or numbers from its first, each item with the list inside it, if it has one. */
export interface MailList {
  ordered: boolean;
  start: number;
  items: { runs: MailRun[]; list?: MailList }[];
}

/** One part of an email's text, top to bottom: a line, empty when it has no runs, a list, or a table with how each column lines up. */
export type MailBlock =
  | { line: MailRun[] }
  | { list: MailList }
  | { table: { head: MailRun[][]; align: ('left' | 'center' | 'right' | null)[]; rows: MailRun[][][] } };

/** The mailbox's own app, where an email's draft is: Gmail, or Outlook for one that names none. */
const appOf = (send: EmailSendData) => send.app ?? 'Outlook';

/**
 * Where an email's draft is once Homing sent nothing, as Homing found it, in its app's own words.
 * Outlook keeps a draft Homing discards in Deleted Items, and one gone from Drafts there was deleted
 * or moved. Gmail keeps no deleted draft, and one gone from Drafts there was sent or deleted, which
 * Homing can't tell apart.
 */
function draftLeft(send: EmailSendData, draft: NonNullable<EmailSendData['draft']>): string {
  const app = appOf(send);
  if (draft === 'kept') return `Homing left its draft as it is, since it was changed in ${app}.`;
  if (draft === 'sent') return `It was sent from ${app} already, not by Homing.`;
  if (app === 'Gmail') return draft === 'discarded' ? 'Homing deleted its draft in Gmail, where it can’t be got back. Its text stays in Homing.' : 'Its draft is gone from Gmail: you sent or deleted it there, and Homing can’t tell which.';
  return draft === 'discarded' ? 'Its draft is in your Deleted Items, where you can get it back.' : `Its draft was deleted or moved in ${app}.`;
}

/** How the card and the page word an email waiting for you to send it, in its mail app's own words for where its draft is. */
export const emailSends: SendWords<EmailSendData> = {
  sorts: { email: 'an email' },
  left: (send) => (send.draft ? draftLeft(send, send.draft) : 'It’s still in your Drafts.'),
  // Taken over in its app while it waited: yours from then on, as Homing found it.
  takenOver: (send) => {
    const app = appOf(send);
    if (send.draft === 'sent') return { status: `Sent from ${app}`, heading: `Sent from ${app}`, detail: `It was sent from ${app}, not by Homing.` };
    if (send.draft === 'kept') return { status: 'Taken over', heading: `Taken over in ${app}`, detail: `It was changed in ${app}, so the draft is yours now, and Homing won’t send it.` };
    const gone = app === 'Gmail' ? 'Its draft is gone from Gmail: you sent or deleted it there, and Homing can’t tell which, so it won’t send it.' : `Its draft was deleted or moved in ${app}, so Homing won’t send it.`;
    return { status: 'Taken over', heading: `Taken over in ${app}`, detail: gone };
  },
  // Sent from its app all the same, as Homing found once it ended.
  sentAnyway: (send) => (send.draft === 'sent' ? { heading: `Sent from ${appOf(send)}`, detail: draftLeft(send, 'sent') } : undefined),
  went: (send) => `It went from ${send.from}, and it’s in your ${send.app === 'Gmail' ? 'Sent mail' : 'Sent Items'}.`,
  notSent: (send) => (send.app ? `${send.app} didn’t send it` : 'Microsoft didn’t send it'),
  lookIn: (send) => (send.app === 'Gmail' ? 'your Sent mail in Gmail' : `your Sent Items in ${appOf(send)}`),
  instead: (send) => `Send it from ${appOf(send)}`,
};
