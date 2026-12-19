import { cn } from 'cn';
import type { ReactNode } from 'react';
import type { SendView } from '@/components/proposal';
import { RecipientLine } from '@/components/recipient-line';
import { focusRing } from '@/components/screen';
import type { EventSendData, Recipient } from '@/lib/proposals';

/** What a change to a meeting changes, as the page says it. */
const changesSaid: Record<EventSendData['changes'][number], string> = { subject: 'its subject', time: 'when it is', where: 'where it is', teams: 'its Teams link', meet: 'its Meet link', invited: 'who’s invited', text: 'its text' };

/**
 * What goes from your calendar once you send it: an invitation, a change or cancellation of a meeting
 * you organize, or your answer to an invitation. Then the event as it will be, everyone it reaches by
 * full address, those outside the account's organization marked, and the text that goes with it. One that
 * changed in its calendar's app since, or whose start passed, says so and can only be declined.
 */
function EventSendDetails({ send, assistant }: { send: EventSendData; assistant: string }) {
  const changes = send.changes.map((change) => changesSaid[change]);
  const what =
    send.what === 'invitation' ? 'an invitation to a new meeting'
    : send.what === 'update' ? `a change to a meeting you organize${changes.length ? `: it changes ${changes.length === 1 ? changes[0] : `${changes.slice(0, -1).join(', ')} and ${changes.at(-1)}`}` : ''}`
    : send.what === 'cancellation' ? 'cancelling a meeting you organize'
    : 'your answer to an invitation';
  return (
    <>
      <p className="text-base">{assistant} prepared it for you as {what}.</p>
      <EventShown send={send} />
      {send.problem ? (
        <p className="rounded-xl bg-muted px-4 py-3 text-base">{send.problem}</p>
      ) : (
        send.link && (
          <p className="text-sm text-muted-foreground">
            <a href={send.link} target="_blank" rel="noreferrer" className={cn('rounded-sm font-semibold text-primary-ink hover:underline', focusRing)}>
              Open it in {send.app ?? 'Outlook'}
            </a>
          </p>
        )
      )}
    </>
  );
}

const dayAndTime = new Intl.DateTimeFormat('en-US', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const timeAndZone = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', timeZoneName: 'short' });
const wholeDay = new Intl.DateTimeFormat('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });

/**
 * When an event is, in your own time zone: "Tue, Jan 5, 10:00 AM – 11:00 AM GMT+1", or for one all day,
 * its days as its calendar has them: "Fri, Jan 8, 2027 – Sun, Jan 10, 2027".
 */
export function eventWhen(event: Pick<EventSendData, 'start' | 'end' | 'allDay' | 'days'>): string {
  if (!event.start) return 'At a time Homing couldn’t read';
  const [start, end] = [new Date(event.start), event.end ? new Date(event.end) : null];
  if (event.allDay) {
    // Its days as its own time zone has them, or without them, the nearest midnights in UTC.
    const dayLength = 24 * 60 * 60 * 1000;
    const first = event.days ? new Date(`${event.days.first}T00:00:00Z`) : new Date(Math.round(start.getTime() / dayLength) * dayLength);
    const last = event.days ? new Date(first.getTime() + (event.days.count - 1) * dayLength) : end ? new Date(Math.round(end.getTime() / dayLength) * dayLength - dayLength) : first;
    return last > first ? `${wholeDay.format(first)} – ${wholeDay.format(last)}, all day` : `${wholeDay.format(first)}, all day`;
  }
  if (!end) return dayAndTime.format(start);
  const sameDay = start.toDateString() === end.toDateString();
  return sameDay ? `${dayAndTime.format(start)} – ${timeAndZone.format(end)}` : `${dayAndTime.format(start)} – ${dayAndTime.format(end)} ${timeAndZone.formatToParts(end).find((part) => part.type === 'timeZoneName')?.value ?? ''}`.trim();
}

/**
 * An event as it would go, or went, greyed once it's decided: when, where, its rooms, its Teams link,
 * or from Google Calendar its Meet link, and who it reaches, those a change no longer invites among them, then its subject and the text that
 * goes with it, set apart. Every name, address, subject and place from outside is isolated, so none
 * can turn the text around it.
 */
function EventShown({ send, settled = false }: { send: EventSendData; settled?: boolean }) {
  const label = send.personal ? 'Outside' : `Outside ${send.from.slice(send.from.lastIndexOf('@') + 1)}`;
  const row = (label: string, value: ReactNode) => (
    <div key={label} className="flex gap-3">
      <dt className="w-16 shrink-0 text-sm text-muted-foreground">{label}</dt>
      <dd className="min-w-0 text-base break-words">{value}</dd>
    </div>
  );
  const people = (list: Recipient[]) => (
    <ul className="flex flex-col gap-1">
      {list.map((person, index) => <RecipientLine key={index} person={person} label={label} />)}
    </ul>
  );
  return (
    <div className="flex flex-col gap-3">
      <dl className="flex flex-col gap-2">
        {row('From', <bdi>{send.from}</bdi>)}
        {send.what === 'answer' && send.organizer && row('To', people([send.organizer]))}
        {row('When', eventWhen(send))}
        {send.where && row('Where', <bdi>{send.where}</bdi>)}
        {send.rooms.length > 0 && row(send.rooms.length === 1 ? 'Room' : 'Rooms', people(send.rooms))}
        {send.meet === undefined ? row('Teams', send.teams ? 'With a Teams link' : 'No Teams link') : row('Meet', send.meet ? 'With a Meet link' : 'No Meet link')}
        {send.attendees.length > 0 && row(send.what === 'invitation' ? 'To' : 'Invited', people(send.attendees))}
        {send.optional.length > 0 && row('Optional', people(send.optional))}
        {send.removed.length > 0 &&
          row(
            'No longer invited',
            <div className="flex flex-col gap-1">
              {people(send.removed)}
              <p className="text-sm text-muted-foreground">They’re told it’s cancelled for them.</p>
            </div>,
          )}
      </dl>
      <figure className={cn('flex flex-col gap-1.5 rounded-lg px-4 py-3.5', settled ? 'bg-muted text-muted-foreground' : 'bg-change')}>
        <figcaption className="text-sm text-muted-foreground">Subject</figcaption>
        <p className="text-base font-semibold break-words">{send.subject ? <bdi>{send.subject}</bdi> : '(no subject)'}</p>
        {send.text && <p className="mt-2 text-sm text-muted-foreground">{send.what === 'answer' ? 'Your message to its organizer' : send.what === 'cancellation' ? 'Your message to everyone invited' : 'Its text'}</p>}
        {send.text && <blockquote className="mt-2 max-w-prose text-base leading-relaxed break-words whitespace-pre-line [unicode-bidi:isolate]">{send.text}</blockquote>}
      </figure>
    </div>
  );
}

/**
 * The question deciding what goes from your calendar asks, an organizer by address, isolated, since a
 * name can say anything: "Decline this invitation from gunnar@northwind.no?"
 */
function EventQuestion({ send }: { send: EventSendData }) {
  if (send.what === 'invitation') return <>Send this invitation from <bdi>{send.from}</bdi>?</>;
  // A change that leaves people out reaches them too, even when nobody's invited any more.
  if (send.what === 'update') return send.removed.length ? <>Send this change to everyone it reaches?</> : <>Send this change to everyone invited?</>;
  if (send.what === 'cancellation') return <>Send this cancellation to everyone invited?</>;
  const answer = { accept: 'Accept', tentative: 'Tentatively accept', decline: 'Decline' }[send.answer ?? 'accept'];
  return send.organizer?.address ? <>{answer} this invitation from <bdi>{send.organizer.address}</bdi>?</> : <>{answer} this invitation?</>;
}

/** How the card and the page show what goes from your calendar once you send it. */
export const eventView: SendView<EventSendData> = { Details: EventSendDetails, Shown: EventShown, Question: EventQuestion };
