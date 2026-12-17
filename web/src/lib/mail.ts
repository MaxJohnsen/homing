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
  /**
   * Once it won't be sent: its draft discarded to Deleted Items, kept as it was changed in Outlook, sent from Outlook or on its way, or deleted or moved out of Drafts, or null while it's still in Drafts.
   * Taken over in Outlook: sent from there, changed and left in Drafts, or deleted or moved out of Drafts.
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

/** Where an email's draft is once Homing sent nothing, as Homing found it. */
const draftLeft: Record<NonNullable<EmailSendData['draft']>, string> = {
  discarded: 'Its draft is in your Deleted Items, where you can get it back.',
  kept: 'Homing left its draft as it is, since it was changed in Outlook.',
  sent: 'It was sent from Outlook already, not by Homing.',
  gone: 'Its draft was deleted or moved in Outlook.',
};

/** How the card and the page word an email waiting for you to send it, in Outlook's own words for where its draft is. */
export const emailSends: SendWords<EmailSendData> = {
  sorts: { email: 'an email' },
  left: (send) => (send.draft ? draftLeft[send.draft] : 'It’s still in your Drafts.'),
  // Taken over in Outlook while it waited: yours from then on, as Homing found it.
  takenOver: (send) =>
    send.draft === 'sent'
      ? { status: 'Sent from Outlook', heading: 'Sent from Outlook', detail: 'It was sent from Outlook, not by Homing.' }
      : send.draft === 'kept'
        ? { status: 'Taken over', heading: 'Taken over in Outlook', detail: 'It was changed in Outlook, so the draft is yours now, and Homing won’t send it.' }
        : { status: 'Taken over', heading: 'Taken over in Outlook', detail: 'Its draft was deleted or moved in Outlook, so Homing won’t send it.' },
  // Sent from Outlook all the same, as Homing found once it ended.
  sentAnyway: (send) => (send.draft === 'sent' ? { heading: 'Sent from Outlook', detail: draftLeft.sent } : undefined),
  went: (send) => `It went from ${send.from}, and it’s in your Sent Items.`,
  notSent: 'Microsoft didn’t send it',
  lookIn: () => 'your Sent Items in Outlook',
  instead: () => 'Send it from Outlook',
};
