import { cn } from 'cn';
import { Fragment, type ReactNode } from 'react';
import type { SendView } from '@/components/proposal';
import { RecipientLine } from '@/components/recipient-line';
import { dateOf, focusRing } from '@/components/screen';
import type { MailBlock, MailList, MailRun } from '@/lib/mail';
import type { EmailSendData } from '@/lib/proposals';

/**
 * An email waiting for you to send it: who gets it, every one by their full address, since a name
 * can say anything, those outside the account's organization marked, then exactly what they'll read, and
 * that it's in your Drafts. One changed, deleted or sent in its mail app since says so, and can only
 * be declined.
 */
function EmailSendDetails({ send, assistant }: { send: EmailSendData; assistant: string }) {
  const what = { new: 'a new email', reply: 'a reply', 'reply all': 'a reply to everyone on the email', forward: 'a forward' }[send.kind];
  return (
    <>
      <p className="text-base">{assistant} wrote it for you as {what}.</p>
      <EmailShown send={send} />
      {send.problem ? (
        <p className="rounded-xl bg-muted px-4 py-3 text-base">{send.problem}</p>
      ) : (
        <p className="text-sm text-muted-foreground">
          It’s in your Drafts too.{' '}
          {send.link && (
            <a href={send.link} target="_blank" rel="noreferrer" className={cn('rounded-sm font-semibold text-primary-ink hover:underline', focusRing)}>
              Open it in {send.app ?? 'Outlook'}
            </a>
          )}
        </p>
      )}
    </>
  );
}

/**
 * An email as it would go, or went, greyed once it's decided: its recipients, then its subject and
 * text, set apart, with what it quotes and takes along. Every name, address, subject and file name
 * from outside is isolated, so none can turn the text around it.
 */
function EmailShown({ send, settled = false }: { send: EmailSendData; settled?: boolean }) {
  const lists = [['To', send.to], ['Cc', send.cc], ['Bcc', send.bcc]] as const;
  const label = send.personal ? 'Outside' : `Outside ${send.from.slice(send.from.lastIndexOf('@') + 1)}`;
  const { quoting } = send;
  return (
    <div className="flex flex-col gap-3">
      <dl className="flex flex-col gap-2">
        <div className="flex gap-3">
          <dt className="w-10 shrink-0 text-sm text-muted-foreground">From</dt>
          <dd className="min-w-0 text-base break-words"><bdi>{send.from}</bdi></dd>
        </div>
        {lists.filter(([, people]) => people.length > 0).map(([name, people]) => (
          <div key={name} className="flex gap-3">
            <dt className="w-10 shrink-0 text-sm text-muted-foreground">{name}</dt>
            <dd className="min-w-0">
              <ul className="flex flex-col gap-1">
                {people.map((person, index) => <RecipientLine key={index} person={person} label={label} />)}
              </ul>
            </dd>
          </div>
        ))}
      </dl>
      <figure className={cn('flex flex-col gap-1.5 rounded-lg px-4 py-3.5', settled ? 'bg-muted text-muted-foreground' : 'bg-change')}>
        <figcaption className="text-sm text-muted-foreground">Subject</figcaption>
        <p className="text-base font-semibold break-words">{send.subject ? <bdi>{send.subject}</bdi> : '(no subject)'}</p>
        {send.blocks?.length ? (
          <blockquote className="mt-2 max-w-prose text-base leading-relaxed break-words [unicode-bidi:isolate]">
            {send.blocks.map((block, index) => <Block key={index} block={block} />)}
          </blockquote>
        ) : (
          send.text && <blockquote className="mt-2 max-w-prose text-base leading-relaxed break-words whitespace-pre-line [unicode-bidi:isolate]">{send.text}</blockquote>
        )}
        {quoting && (
          <p className="mt-2 text-sm text-muted-foreground">
            Below it, the thread it {send.kind === 'forward' ? 'forwards' : 'answers'}, starting with{' '}
            {quoting.from ? <><bdi>{quoting.from.name ?? quoting.from.address}</bdi>’s email</> : 'the email'}
            {quoting.at && ` of ${dateOf(quoting.at)}`}
            {quoting.subject && <>, “<bdi>{quoting.subject}</bdi>”</>}.
          </p>
        )}
        {send.attachments.length > 0 && (
          <p className="text-sm text-muted-foreground">
            It takes along {inList(takesAlong(send.attachments))}.
          </p>
        )}
      </figure>
    </div>
  );
}

/** A line's runs, what's bold or italic as the email has it. */
function Runs({ runs }: { runs: MailRun[] }) {
  return runs.map((run, index) => {
    const text = run.italic ? <i>{run.text}</i> : run.text;
    return <Fragment key={index}>{run.bold ? <b>{text}</b> : text}</Fragment>;
  });
}

/** A list as the email has it, with its bullets or its numbers, and the lists inside its items. */
function ListShown({ list }: { list: MailList }) {
  const items = list.items.map((item, index) => (
    <li key={index}>
      <Runs runs={item.runs} />
      {item.list && <ListShown list={item.list} />}
    </li>
  ));
  return list.ordered ? <ol start={list.start} className="list-decimal pl-6">{items}</ol> : <ul className="list-disc pl-6">{items}</ul>;
}

/**
 * One part of an email's text, laid out as its draft is: a line, an empty one as tall as a line, a
 * list, or a table with a line around every cell, which scrolls sideways when it's wider than the card.
 */
function Block({ block }: { block: MailBlock }) {
  if ('line' in block) return <p>{block.line.length ? <Runs runs={block.line} /> : '\u00a0'}</p>;
  if ('list' in block) return <ListShown list={block.list} />;
  const { head, align, rows } = block.table;
  return (
    <div className="overflow-x-auto">
      <table className="text-sm">
        <tbody>
          {[head, ...rows].map((row, index) => {
            // The first row is the heading.
            const Cell = index ? 'td' : 'th';
            return (
              <tr key={index}>
                {row.map((runs, column) => (
                  <Cell key={column} className="border border-input px-2 py-1 align-top" style={{ textAlign: align[column] ?? 'left' }}>
                    <Runs runs={runs} />
                  </Cell>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/**
 * What an email takes along, as the card says it: each file by its name, isolated, or without one,
 * what it is, then how many images are in its text, never their names, which a mail app makes up.
 */
function takesAlong(attachments: EmailSendData['attachments']): ReactNode[] {
  const files = attachments.filter((one) => !one.inline).map((one, index) => (one.name ? <bdi key={index}>{one.name}</bdi> : 'a file without a name'));
  const images = attachments.filter((one) => one.inline).length;
  return images ? [...files, images === 1 ? 'an image in the text' : `${images} images in the text`] : files;
}

/** "a, b and c", of parts that may be elements. */
function inList(parts: ReactNode[]): ReactNode {
  return parts.map((part, index) => (
    <Fragment key={index}>
      {index === 0 ? '' : index === parts.length - 1 ? ' and ' : ', '}
      {part}
    </Fragment>
  ));
}

/** The question deciding an email asks, its address isolated: "Send this email from ana.berg@acme.no?" */
function EmailQuestion({ send }: { send: EmailSendData }) {
  return <>Send this email from <bdi>{send.from}</bdi>?</>;
}

/** How the card and the page show an email waiting for you to send it. */
export const emailView: SendView<EmailSendData> = { Details: EmailSendDetails, Shown: EmailShown, Question: EmailQuestion };
