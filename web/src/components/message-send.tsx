import { cn } from 'cn';
import { Fragment, type ReactNode } from 'react';
import type { SendView } from '@/components/proposal';
import { expiresSaid, personOf, sinceSaid, type ChatPerson } from '@/lib/chat';
import type { MessageSendData } from '@/lib/proposals';

const when = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

/**
 * A message waiting for you to send it: who wrote it as what, where it goes, the message it answers,
 * and exactly what it says, then what others wrote there since, if Homing found any, and that it
 * isn't in the chat until you send it, and when it expires, in your own time zone. One that can't go
 * any more says why, and can only be declined.
 */
function MessageSendDetails({ send, assistant, expiresAt }: { send: MessageSendData; assistant: string; expiresAt?: string }) {
  return (
    <>
      <p className="text-base">{assistant} wrote it for you as {send.answers ? 'a reply' : 'a new message'}.</p>
      <MessageShown send={send} />
      {send.problem ? (
        <p className="rounded-xl bg-muted px-4 py-3 text-base">{send.problem}</p>
      ) : (
        <div className="flex flex-col gap-2">
          {send.since && <Since since={send.since} />}
          <p className="text-sm text-muted-foreground">
            It isn’t in <bdi>{send.app}</bdi> until you send it.{expiresAt && ` It expires ${expiresSaid(new Date(expiresAt))}.`}
          </p>
        </div>
      )}
    </>
  );
}

/** What others wrote where it goes since it was proposed, the newest by name, isolated, and when, in your own time zone. Nothing it holds back. */
function Since({ since }: { since: NonNullable<MessageSendData['since']> }) {
  const { many, latest, at } = sinceSaid(since);
  return (
    <p className="text-base">
      {many}, the latest from <bdi>{latest}</bdi> {at}.
    </p>
  );
}

/** "Cara Lund and Ben Moe", each name isolated. */
function people(list: ChatPerson[]): ReactNode {
  if (!list.length) return 'nobody else';
  return list.map((person, index) => (
    <Fragment key={index}>
      {index === 0 ? '' : index === list.length - 1 ? ' and ' : ', '}
      <bdi>{personOf(person)}</bdi>
    </Fragment>
  ));
}

/** How many are in a channel, about, and whether some are from another organization: "About 40 people are in it, some from another organization." */
function peopleIn(send: MessageSendData): string {
  const shared = send.where.sort === 'channel' && send.where.shared;
  const others = shared ? ', some from another organization' : '';
  if (send.people === null) return shared ? 'Some people in it are from another organization.' : '';
  if (send.people <= 1) return `Only you are in it${others}.`;
  return send.people <= 20 ? `${send.people} people are in it${others}.` : `About ${(Math.round(send.people / 10) * 10).toLocaleString('en-US')} people are in it${others}.`;
}

/** Where in the conversation it goes. */
function goes(send: MessageSendData): string {
  if (send.goes === 'under it') return 'It goes in the thread under it.';
  if (send.goes === 'its thread') return 'It goes in its thread.';
  return send.where.sort === 'channel' ? 'It goes in the channel, not in a thread.' : 'It goes in the conversation, not in a thread.';
}

/**
 * A message as it would go, or went, greyed once it's decided: where it goes, by name, what sort of
 * conversation that is and about how many are in it, the message it answers, by who wrote it, when, in
 * your own time zone, and its opening, and where in that it goes, then its text, set apart, every
 * space as it goes. Every name and word from outside is isolated, so none can turn the text around it.
 */
function MessageShown({ send, settled = false }: { send: MessageSendData; settled?: boolean }) {
  const { where, answers } = send;
  const count = peopleIn(send);
  return (
    <div className="flex flex-col gap-3">
      <dl className="flex flex-col gap-3">
        <div className="flex flex-col gap-0.5">
          <dt className="text-sm text-muted-foreground">To</dt>
          <dd className="min-w-0 text-base break-words">
            {send.person ? (
              <PersonShown send={send} person={send.person} />
            ) : where.sort === 'channel' ? (
              <>{where.name === null ? 'A channel without a name' : <>“<bdi>{where.name}</bdi>”, a {where.private ? 'private ' : ''}channel</>}.{count && ` ${count}`}</>
            ) : (
              <>Your {where.sort} with {people(where.people)}.</>
            )}
          </dd>
        </div>
        {answers && (
          <div className="flex flex-col gap-0.5">
            <dt className="text-sm text-muted-foreground">In answer to</dt>
            <dd className="min-w-0 text-base break-words">
              <bdi>{personOf(answers.by)}</bdi>
              {answers.at && `, ${when.format(new Date(answers.at))}`}
              {answers.edited && ', edited'}: {answers.text ? <>“<bdi>{answers.text}</bdi>”</> : 'without text'}
            </dd>
          </div>
        )}
      </dl>
      {!send.person && <p className="text-sm text-muted-foreground">{goes(send)}</p>}
      <figure className={cn('flex flex-col gap-1.5 rounded-lg px-4 py-3.5', settled ? 'bg-muted text-muted-foreground' : 'bg-change')}>
        <figcaption className="text-sm text-muted-foreground">Its text</figcaption>
        <blockquote className="max-w-prose text-base leading-relaxed break-words whitespace-pre-wrap [unicode-bidi:isolate]">{send.text}</blockquote>
      </figure>
    </div>
  );
}

/**
 * Someone a message goes to by their name, with their full name where it's another, each word from
 * outside isolated: "Ben (Ben Moe), Designer, in acme.slack.com. You have no conversation with Ben
 * yet: this starts one.", or "Your direct message with Ben Moe, Designer, from another organization."
 */
function PersonShown({ send, person }: { send: MessageSendData; person: NonNullable<MessageSendData['person']> }) {
  const who = (
    <>
      <bdi>{person.name}</bdi>
      {person.full && <> (<bdi>{person.full}</bdi>)</>}
      {person.title && <>, <bdi>{person.title}</bdi></>}
      {person.external ? ', from another organization' : <>, in <bdi>{send.from}</bdi></>}
    </>
  );
  return person.starts ? (
    <>{who}. You have no conversation with <bdi>{person.name}</bdi> yet: this starts one.</>
  ) : (
    <>Your direct message with {who}.</>
  );
}

/** The question deciding a message asks, its chat isolated: "Send this message as you in acme.slack.com?" */
function MessageQuestion({ send }: { send: MessageSendData }) {
  return <>Send this message as you in <bdi>{send.from}</bdi>?</>;
}

/** How the card and the page show a message waiting for you to send it. */
export const messageView: SendView<MessageSendData> = { Details: MessageSendDetails, Shown: MessageShown, Question: MessageQuestion };
