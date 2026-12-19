import type { Recipient, Sending, SendWords } from './proposals.ts';

/**
 * What goes from your calendar once you send it: an invitation, a change or cancellation of a meeting
 * you organize, or your answer to one. The event as it will be, when in UTC, shown in your own time
 * zone, where, whether it has a Teams link, or from Google Calendar a Meet link, its organizer,
 * everyone it reaches by address, the text that goes with it, what a change changes, your answer,
 * and its calendar's own app.
 */
export interface EventSendData extends Sending {
  what: 'invitation' | 'update' | 'cancellation' | 'answer';
  subject: string | null;
  start: string | null;
  end: string | null;
  allDay: boolean;
  /** For all day, its first day, YYYY-MM-DD, and how many, as its own time zone has them. */
  days: { first: string; count: number } | null;
  /** Its own time zone, as the calendar names it. */
  zone: string | null;
  where: string | null;
  teams: boolean;
  /** From a calendar that makes Meet links rather than Teams ones, whether it has one. */
  meet?: boolean;
  /** The calendar's own app, such as Google Calendar. None for Outlook's, as every event proposed before Homing kept it is. */
  app?: string;
  organizer: Recipient | null;
  attendees: Recipient[];
  optional: Recipient[];
  /** For a change: those it no longer invites, who are told it's cancelled for them. */
  removed: Recipient[];
  /** The rooms booked for it, which aren't people invited. */
  rooms: Recipient[];
  text: string;
  /** For a change: what it changes. */
  changes: ('subject' | 'time' | 'where' | 'teams' | 'meet' | 'invited' | 'text')[];
  answer: 'accept' | 'tentative' | 'decline' | null;
}

/** How the card and the page word what goes from your calendar once you send it, in its own app's words. Nothing of it is anywhere before. */
export const eventSends: SendWords<EventSendData> = {
  sorts: { invitation: 'an invitation', update: 'a change to a meeting', cancellation: 'a cancellation', answer: 'an answer' },
  left: () => 'Nothing in your calendar changed.',
  went: (send) =>
    ({
      invitation: 'It’s in your calendar, and everyone invited got the invitation.',
      update: 'Your calendar has the change, and everyone invited got it.',
      cancellation: 'It’s gone from your calendar, and everyone invited was told.',
      answer: 'Your answer went to its organizer.',
    })[send.what],
  notSent: (send) => (send.app ? `${send.app} didn’t send it` : 'Microsoft didn’t send it'),
  lookIn: (send) => `your calendar in ${send.app ?? 'Outlook'}`,
  instead: (_send, assistant) => `Ask ${assistant} again`,
};
