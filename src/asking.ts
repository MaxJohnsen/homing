// Asking the person in the conversation (spec §6): where their client puts a question before them
// and keeps its model from answering it, a proposal that's a plain choice is asked during the call
// that made it, as an MCP form, in the words of its decision page and the buttons of its card. The
// call ends with the question, and the client calls again with the person's answer, carrying the
// state Homing gave it, which Homing signs and checks, since it comes back through the client.

import { createHash, createHmac, hkdfSync, timingSafeEqual } from 'node:crypto';
import { hides } from './framing.ts';
import type { proposalData } from './proposals.ts';

/** A proposal as its decision page and card show it. */
type Shown = ReturnType<typeof proposalData>;

/** One answer the person can give: deciding it, always allowing a tool and running it, or not. */
export interface Choice {
  const: 'approve' | 'always' | 'reject';
  title: string;
}

/** What Homing asks: the decision page in words, and the card's buttons as the choices. */
export interface Question {
  message: string;
  choices: Choice[];
}

/** The form a question is asked with: one field, the person's choice. */
export function formOf(question: Question) {
  return {
    type: 'object' as const,
    properties: { decision: { type: 'string' as const, title: 'Your decision', oneOf: question.choices } },
    required: ['decision'],
  };
}

/**
 * The question for a proposal that waits for the person and is a plain choice, or undefined for one
 * that needs more than a choice, such as a space they can change before creating it, a plan, or
 * sharing a space, for one they can only decline, and for one with nothing left to decide. Times are
 * in their own time zone, and a question with characters that hide or turn text around isn't asked,
 * since only the decision page can set them apart.
 */
export function questionOf(proposal: Shown, zone: string): Question | undefined {
  if (proposal.state !== 'open' || ['space', 'convert', 'plan'].includes(proposal.action) || declineOnly(proposal) || isGone(proposal)) return undefined;
  const choices = choicesOf(proposal);
  const parts = [questionLine(proposal), ...wanted(proposal), ...detailsOf(proposal, zone), footerOf(proposal)].filter((part): part is string => Boolean(part));
  const message = parts.join('\n\n');
  return hides(message) ? undefined : { message, choices };
}

/** What deciding checks the proposal against, as its card sends it: the rule, the text or task shared, what an include brings in, and the rest by their own. */
export function shownOf(proposal: Shown): string | undefined {
  return (
    proposal.rule?.text ??
    proposal.publication?.text ??
    proposal.task?.shown ??
    proposal.include?.shown ??
    (proposal.archive ? String(proposal.archive.spaces) : undefined) ??
    proposal.page?.shown ??
    proposal.move?.shown ??
    proposal.send?.shown ??
    proposal.run?.shown
  );
}

/** "Acme", "Website in Northwind", or "your personal space". */
const placeOf = (proposal: Shown) => (proposal.personal ? 'your personal space' : proposal.within ? `${proposal.space} in ${proposal.within}` : proposal.space);

/** Whether this is a request the person hasn't sent yet, so deciding it means sending it to the space's admins. */
const sending = (proposal: Shown) => Boolean(proposal.request?.yours && !proposal.request.sent);

/** Whether the person can only decline it, as its card offers only Decline. */
function declineOnly(proposal: Shown): boolean {
  if (proposal.member?.found === false) return true;
  if (proposal.move?.problem) return true;
  if (proposal.send?.problem) return true;
  if (proposal.run && (proposal.run.result || proposal.run.removed)) return true;
  return proposal.include?.open === false && !(proposal.action === 'exclude' && proposal.include.current);
}

/** Whether what it was about changed or went before anyone decided, so there's nothing to decide. */
function isGone(proposal: Shown): boolean {
  if (proposal.action === 'include') return false;
  if (proposal.action === 'exclude') return Boolean(proposal.include?.open) && !proposal.include?.current;
  if (proposal.action === 'archive page' || proposal.action === 'reopen page') {
    return !proposal.page?.title || proposal.page.archived === (proposal.action === 'archive page') || !proposal.page.stands;
  }
  if (proposal.action === 'archive') return Boolean(proposal.archive?.archived || proposal.archive?.stands === false);
  if (proposal.action === 'publish') return !proposal.publication?.current;
  if (proposal.action === 'task') return !proposal.task || proposal.task.shared || proposal.task.done;
  return (proposal.action === 'change' || proposal.action === 'remove') && !proposal.rule?.current;
}

/** The card's buttons, in its order: the main action, Always allow for a tool, and not deciding it. */
function choicesOf(proposal: Shown): Choice[] {
  const two = (approve: string, reject: string): Choice[] => [{ const: 'approve', title: approve }, { const: 'reject', title: reject }];
  if (sending(proposal)) return two('Send request', 'Don’t send');
  switch (proposal.action) {
    case 'send':
      return two('Send', 'Don’t send');
    case 'run':
      return [{ const: 'approve', title: 'Run once' }, { const: 'always', title: `Always allow ${proposal.run!.tool}` }, { const: 'reject', title: 'Decline' }];
    case 'publish':
    case 'task':
      return two(`Share with ${placeOf(proposal)}`, 'Don’t share');
    case 'members':
      return {
        remove: two('Remove', 'Keep them'),
        'make admin': two('Make admin', 'Keep as member'),
        'make member': two('Make member', 'Keep as admin'),
        add: two('Add', 'Don’t add'),
      }[proposal.member!.change];
    case 'archive':
    case 'archive page':
      return two('Archive', 'Keep it open');
    case 'reopen page':
      return two('Reopen', 'Keep it archived');
    case 'move':
      return two('Move', 'Keep it where it is');
    case 'include':
      return two('Include', 'Don’t include');
    case 'exclude':
      return two('Stop including', 'Keep it');
    case 'add':
      return two('Add rule', 'Don’t add');
    case 'change':
      return two('Change rule', 'Don’t change');
    default:
      return two('Remove rule', 'Keep it');
  }
}

/** The question, as the card asks it: "Run save_issue in Acme’s Linear?" */
function questionLine(proposal: Shown): string {
  const place = placeOf(proposal);
  const { send, run, member, move, include } = proposal;
  if (send) {
    if (send.what === 'email') return `Send this email from ${send.from}?`;
    if (send.what === 'invitation') return `Send this invitation from ${send.from}?`;
    if (send.what === 'update') return send.removed.length ? 'Send this change to everyone it reaches?' : 'Send this change to everyone invited?';
    if (send.what === 'cancellation') return 'Send this cancellation to everyone invited?';
    const answer = { accept: 'Accept', tentative: 'Tentatively accept', decline: 'Decline' }[send.answer ?? 'accept'];
    return send.organizer?.address ? `${answer} this invitation from ${send.organizer.address}?` : `${answer} this invitation?`;
  }
  if (run) return `Run ${run.tool} in ${run.service}?`;
  if (member) {
    const who = member.name ?? member.email ?? 'them';
    return {
      remove: `Remove ${who} from ${place}?`,
      'make admin': `Make ${who} an admin of ${place}?`,
      'make member': `Make ${who} a member of ${place}, not an admin?`,
      add: `Add ${who} to ${place}?`,
    }[member.change];
  }
  if (move) return `Move ${proposal.space} into ${move.into.name}?`;
  switch (proposal.action) {
    case 'publish':
      return `Share this with ${place}?`;
    case 'task':
      return `Share this task with ${place}?`;
    case 'archive':
      return `Archive ${place}?`;
    case 'archive page':
      return `Archive this page in ${place}?`;
    case 'reopen page':
      return `Reopen this page in ${place}?`;
  }
  if (sending(proposal)) return `Ask the admins of ${place} for this change?`;
  if (proposal.action === 'include' || proposal.action === 'exclude') {
    const what = include?.skill ? `the skill ${include.skill.name}` : include?.space ? `the rules from ${include.space.name}` : proposal.included === 'skill' ? 'a skill' : 'rules from another space';
    return `${proposal.action === 'include' ? 'Include' : 'Stop including'} ${what} in ${place}?`;
  }
  if (proposal.action === 'add') return `Add this rule to ${place}?`;
  return proposal.action === 'change' ? `Change this ${proposal.kind} in ${place}?` : `Remove this ${proposal.kind} from ${place}?`;
}

/** Who wants it, as the decision page's heading says it, and why, in the assistant's words. Sending, running and moving say who in their details. */
function wanted(proposal: Shown): string[] {
  const why = proposal.request?.why ?? proposal.member?.why ?? proposal.publication?.why ?? proposal.task?.why ?? proposal.archive?.why ?? proposal.page?.why ?? proposal.move?.why ?? proposal.why;
  const who = proposal.send || proposal.run || proposal.move ? undefined : `${wantsTo(proposal)}.`;
  return [who, why ? `“${why}”` : undefined].filter((line): line is string => Boolean(line));
}

/** "Claude wants to add a rule to Acme", or to ask its admins to. */
function wantsTo(proposal: Shown): string {
  const { assistant, action, kind } = proposal;
  const place = placeOf(proposal);
  if (action === 'publish') return `${assistant} wants to share this with ${place}`;
  if (action === 'task') return `${assistant} wants to share a task with ${place}`;
  // Whether the user asked is only the assistant's word, so it's said as the assistant's wish.
  if (action === 'archive') return proposal.archive?.asked ? `${assistant} wants to archive ${place}` : `${assistant} suggests archiving ${place}`;
  if (action === 'reopen page') return `${assistant} wants to reopen a page in ${place}`;
  if (action === 'archive page') return proposal.page?.asked ? `${assistant} wants to archive a page in ${place}` : `${assistant} suggests archiving a page in ${place}`;
  if (action === 'members') {
    const person = proposal.member?.name ?? proposal.member?.email ?? 'someone';
    return {
      remove: `${assistant} wants to remove ${person} from ${place}`,
      'make admin': `${assistant} wants to make ${person} an admin of ${place}`,
      'make member': `${assistant} wants ${person} to be a member of ${place}, not an admin`,
      add: `${assistant} wants to add ${person} to ${place}`,
    }[proposal.member!.change];
  }
  const thing = proposal.included === 'skill' ? 'a skill' : 'rules from another space';
  const what = action === 'include' ? `include ${thing}` : action === 'exclude' ? `stop including ${thing}` : action === 'add' ? 'add a rule' : action === 'change' ? `change a ${kind}` : `remove a ${kind}`;
  if (proposal.request) return `${assistant} wants to ask the admins of ${place} to ${what}`;
  return `${assistant} wants to ${what} ${action === 'add' ? 'to' : action === 'remove' ? 'from' : 'in'} ${place}`;
}

/** Text from elsewhere, set apart from Homing's own words, every line of it, never cut: the exact change. */
function setApart(label: string, text: string): string {
  return `${label}:\n${text.replace(/\r\n?/g, '\n').split('\n').map((line) => (line ? `> ${line}` : '>')).join('\n')}`;
}

/** "a, b and c". */
const inList = (parts: string[]) => (parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}` : (parts[0] ?? ''));

const plural = (n: number, thing: string) => `${n} ${thing}${n === 1 ? '' : 's'}`;

/** The exact change and what it means, as the decision page shows it. */
function detailsOf(proposal: Shown, zone: string): string[] {
  const place = placeOf(proposal);
  const { assistant, send, run, member, publication, task, archive, move, page, include } = proposal;
  if (send) return send.what === 'email' ? emailDetails(send, assistant) : eventDetails(send, assistant, zone);
  if (run) return runDetails(run, assistant);
  if (member) {
    const who = member.name ?? member.email ?? 'They';
    const sees = `${who} will see ${place}’s shared knowledge and rules, including what was shared before they joined, and the spaces in it that aren’t closed.`;
    const what = {
      add: sees,
      'make admin': member.inSpace ? `${who} already sees ${place}. As an admin, they also change its shared rules and who’s in it.` : `${sees} As an admin, they also change its shared rules and who’s in it.`,
      'make member': `${who} keeps access, but no longer changes its shared rules or who’s in it.`,
      remove: member.through ? `${who} will no longer be a member of ${place}, but still has access through ${member.through}.` : `${who} loses access to ${place} and the spaces in it at once.`,
    }[member.change];
    return [`Who: ${member.name && member.email ? `${member.name} <${member.email}>` : (member.name ?? member.email ?? 'Someone')}`, what];
  }
  if (publication) return sharingDetails(place, publication);
  if (task) {
    const due = task.due ? `, due ${dayOf(task.due)}` : '';
    return [setApart(`Task${due}`, task.description ? `${task.title}\n\n${task.description}` : task.title), `${whoWillSee(place, task.audience)} Any of them can tick it off.`];
  }
  if (archive) {
    const who = archive.private ? '' : ' for everyone there';
    const what = archive.spaces === 0
      ? `It leaves everyday context${who}, and stays searchable.`
      : `It and the ${archive.spaces === 1 ? 'space' : `${archive.spaces} spaces`} in it leave everyday context${who}, and stay searchable.`;
    return [setApart('Space', proposal.space), `${what} Nothing is deleted, and you can reopen it in its Settings.`];
  }
  if (move) return moveDetails(proposal, move);
  if (page?.title) {
    const [who, list] = page.shared ? [`everyone in ${place}`, 'the list of pages'] : ['everyone who sees it', `the list of pages in ${place}`];
    return [
      setApart('Page', page.title),
      proposal.action === 'archive page'
        ? `For ${who}, it leaves everyday context and ${list}, and stays searchable. Nothing is deleted, and it can be reopened on the page.`
        : `For ${who}, it comes back into everyday context and ${list}.`,
    ];
  }
  if (include) return includeDetails(proposal, include);
  const reach = reachOf(proposal);
  const only = proposal.shared ? '' : ', only you';
  const label = proposal.kind === 'requirement' ? 'Requirement' : 'Preference';
  if (proposal.action === 'add') {
    const applies = proposal.alreadyApplies.length
      ? [
          `${proposal.alreadyApplies.length === 1 ? '1 rule already applies here' : `${proposal.alreadyApplies.length} rules already apply here`}:\n` +
            proposal.alreadyApplies.map((rule) => `- ${rule.text} (${rule.kind === 'requirement' ? 'Requirement' : 'Preference'}, from ${rule.from})`).join('\n') +
            `\n${proposal.kind === 'requirement' ? 'If it disagrees with another requirement, your assistant stops and tells you.' : 'If it disagrees with a requirement, the requirement wins.'}`,
        ]
      : [];
    return [setApart(`${label}${only}`, proposal.text!), reach, ...applies];
  }
  if (proposal.action === 'change') return [setApart('Now', proposal.rule!.text), setApart(`Changed to${only}`, proposal.text!), reach];
  return [setApart(`${label}${only}`, proposal.rule!.text), reach];
}

/** Where a rule applies, or stops applying, as the decision page says it. */
function reachOf(proposal: Shown): string {
  const { space, shared, personal, onlyHere } = proposal;
  if (proposal.action === 'remove') {
    if (personal) return onlyHere ? 'It stops applying in your personal space.' : 'It stops following you into the spaces you work in.';
    if (shared) return onlyHere ? `It stops applying in ${space}.` : `It stops applying in ${space} and every space under it, including spaces you can’t open, and wherever its rules are included.`;
    return onlyHere ? `It stops applying to you in ${space}.` : `It stops applying to you in ${space}, the spaces under it, and wherever its rules are included.`;
  }
  if (personal) return onlyHere ? 'It applies only in your personal space, not in the spaces under it.' : 'It follows you into every space you work in.';
  if (shared) return onlyHere ? `It applies only in ${space}, not in the spaces under it or where its rules are included.` : `It applies to ${space} and every space under it, including spaces you can’t open, and wherever its rules are included.`;
  return onlyHere ? `It applies to you only in ${space}, not in the spaces under it or where its rules are included.` : `It applies to you in ${space}, every space under it, and wherever its rules are included.`;
}

/** The decision page's last line: who alone can decide it, and what deciding does. */
function footerOf(proposal: Shown): string {
  const { assistant, action } = proposal;
  if (action === 'send') return `Only you can send it, and ${assistant} can’t do it for you. It goes once, exactly as shown.`;
  if (action === 'run') return `Only you can run it, and ${assistant} can’t do it for you. It runs once, exactly as shown.`;
  if (action === 'publish' || action === 'task') return `Only you can share it. ${assistant} can’t do it for you, and until you do, it stays only yours.`;
  if (sending(proposal)) return `Only the admins of ${placeOf(proposal)} change its shared rules, so this asks them. Nothing changes until one of them approves it.`;
  return `Only you can approve this. ${assistant} can’t do it for you.`;
}

type EmailSend = Extract<NonNullable<Shown['send']>, { what: 'email' }>;
type EventSend = Exclude<NonNullable<Shown['send']>, EmailSend>;
type Recipient = EmailSend['to'][number];

/** Someone it goes to: their full address, with their name when it says more, and whether they're outside. */
function recipient(person: Recipient, outside: string): string {
  const named = person.name && person.name !== person.address;
  return `${named ? `${person.name} <${person.address}>` : person.address}${person.outside ? ` (${outside})` : ''}`;
}

/** "Outside acme.no", or from a personal account, "Outside". */
const outsideOf = (send: { personal: boolean; from: string }) => (send.personal ? 'Outside' : `Outside ${send.from.slice(send.from.lastIndexOf('@') + 1)}`);

function emailDetails(send: EmailSend, assistant: string): string[] {
  const what = { new: 'a new email', reply: 'a reply', 'reply all': 'a reply to everyone on the email', forward: 'a forward' }[send.kind];
  const outside = outsideOf(send);
  const lists = ([['To', send.to], ['Cc', send.cc], ['Bcc', send.bcc]] as const).filter(([, people]) => people.length > 0);
  const files = send.attachments.filter((one) => !one.inline).map((one) => one.name ?? 'a file without a name');
  const images = send.attachments.filter((one) => one.inline).length;
  const along = images ? [...files, images === 1 ? 'an image in the text' : `${images} images in the text`] : files;
  const { quoting } = send;
  const quoted = quoting
    ? `Below it, the thread it ${send.kind === 'forward' ? 'forwards' : 'answers'}, starting with ${quoting.from ? `${quoting.from.name ?? quoting.from.address}’s email` : 'the email'}` +
      `${quoting.at ? ` of ${dayOf(quoting.at)}` : ''}${quoting.subject ? `, “${quoting.subject}”` : ''}.`
    : undefined;
  return [
    `${assistant} wrote it for you as ${what}.`,
    [`From: ${send.from}`, ...lists.flatMap(([name, people]) => people.map((person) => `${name}: ${recipient(person, outside)}`))].join('\n'),
    `Subject: ${send.subject ?? '(no subject)'}`,
    send.text ? setApart('Its text', send.text) : undefined,
    quoted,
    along.length ? `It takes along ${inList(along)}.` : undefined,
    'It’s in your Drafts too.',
  ].filter((part): part is string => Boolean(part));
}

/** What a change to a meeting changes, as the page says it. */
const changesSaid = { subject: 'its subject', time: 'when it is', where: 'where it is', teams: 'its Teams link', invited: 'who’s invited', text: 'its text' } as const;

function eventDetails(send: EventSend, assistant: string, zone: string): string[] {
  const changes = send.changes.map((change) => changesSaid[change]);
  const what =
    send.what === 'invitation' ? 'an invitation to a new meeting'
    : send.what === 'update' ? `a change to a meeting you organize${changes.length ? `: it changes ${inList(changes)}` : ''}`
    : send.what === 'cancellation' ? 'cancelling a meeting you organize'
    : 'your answer to an invitation';
  const outside = outsideOf(send);
  const rows = [
    `From: ${send.from}`,
    ...(send.what === 'answer' && send.organizer ? [`To: ${recipient(send.organizer, outside)}`] : []),
    `When: ${eventWhen(send, zone)}`,
    ...(send.where ? [`Where: ${send.where}`] : []),
    ...send.rooms.map((room) => `${send.rooms.length === 1 ? 'Room' : 'Rooms'}: ${recipient(room, outside)}`),
    `Teams: ${send.teams ? 'With a Teams link' : 'No Teams link'}`,
    ...send.attendees.map((person) => `${send.what === 'invitation' ? 'To' : 'Invited'}: ${recipient(person, outside)}`),
    ...send.optional.map((person) => `Optional: ${recipient(person, outside)}`),
    ...send.removed.map((person) => `No longer invited: ${recipient(person, outside)}`),
  ];
  return [
    `${assistant} prepared it for you as ${what}.`,
    rows.join('\n'),
    send.removed.length ? 'Those no longer invited are told it’s cancelled for them.' : undefined,
    `Subject: ${send.subject ?? '(no subject)'}`,
    send.text ? setApart(send.what === 'answer' ? 'Your message to its organizer' : send.what === 'cancellation' ? 'Your message to everyone invited' : 'Its text', send.text) : undefined,
  ].filter((part): part is string => Boolean(part));
}

/**
 * When an event is, in the person's own time zone, as the decision page says it: "Tue, Jan 12,
 * 10:00 AM – 11:00 AM GMT+1", or for one all day, its days as its calendar has them.
 */
function eventWhen(event: Pick<EventSend, 'start' | 'end' | 'allDay' | 'days'>, zone: string): string {
  if (!event.start) return 'At a time Homing couldn’t read';
  const dayAndTime = new Intl.DateTimeFormat('en-US', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: zone });
  const timeAndZone = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', timeZoneName: 'short', timeZone: zone });
  const wholeDay = new Intl.DateTimeFormat('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
  const dayIn = new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit', timeZone: zone });
  const [start, end] = [new Date(event.start), event.end ? new Date(event.end) : null];
  if (event.allDay) {
    const dayLength = 24 * 60 * 60 * 1000;
    const first = event.days ? new Date(`${event.days.first}T00:00:00Z`) : new Date(Math.round(start.getTime() / dayLength) * dayLength);
    const last = event.days ? new Date(first.getTime() + (event.days.count - 1) * dayLength) : end ? new Date(Math.round(end.getTime() / dayLength) * dayLength - dayLength) : first;
    return last > first ? `${wholeDay.format(first)} – ${wholeDay.format(last)}, all day` : `${wholeDay.format(first)}, all day`;
  }
  if (!end) return dayAndTime.format(start);
  const zoneName = timeAndZone.formatToParts(end).find((part) => part.type === 'timeZoneName')?.value ?? '';
  return dayIn.format(start) === dayIn.format(end) ? `${dayAndTime.format(start)} – ${timeAndZone.format(end)}` : `${dayAndTime.format(start)} – ${dayAndTime.format(end)} ${zoneName}`.trim();
}

/** "January 12, 2027", from a day or a moment. */
function dayOf(at: string): string {
  return new Intl.DateTimeFormat('en-US', { dateStyle: 'long', timeZone: 'UTC' }).format(new Date(/^\d{4}-\d{2}-\d{2}$/.test(at) ? `${at}T12:00:00Z` : at));
}

function runDetails(run: NonNullable<Shown['run']>, assistant: string): string[] {
  const args = Object.entries(run.arguments);
  const shown = args.map(([name, value]) => {
    const text = typeof value === 'string' && value !== '' ? value : JSON.stringify(value, null, 2);
    return text.includes('\n') ? setApart(name, text) : `${name}: ${text}`;
  });
  return [
    `${assistant} wants to run it${args.length ? ' with these arguments.' : ', without arguments.'}`,
    ...(shown.length ? [shown.join('\n')] : []),
    ...(run.said ? [`In its server’s words: “${run.said}”`] : []),
    run.onlyReads
      ? 'Its server marks it as only reading, which is its word for it.'
      : `It changes something in ${run.service}, and Homing can’t undo it. If you always allow ${run.tool}, your assistant can then run it whenever it decides to, ` +
        'as the server lists it now, and Homing won’t ask you first or be able to undo it.',
  ];
}

/** "Everyone in Acme will see it: 25 other people now, and anyone who joins later." */
function whoWillSee(place: string, audience: { people: number; above: boolean } | null): string {
  const others = audience ? audience.people - 1 : 0;
  const count = (n: number) => (n === 1 ? '1 other person' : `${n.toLocaleString('en-US')} other people`);
  return audience?.above
    ? `Everyone in ${place} will see it: ${others > 0 ? `${count(others)} now, ` : ''}everyone who can open the space above it, and anyone who joins later.`
    : `Everyone in ${place} will see it: ${others > 0 ? count(others) : 'only you'} now, and anyone who joins later.`;
}

function sharingDetails(place: string, publication: NonNullable<Shown['publication']>): string[] {
  const sources = [
    ...publication.hidden.map((source) => (source.space ? `information from ${source.space}` : `your source “${source.reference}”`)),
    ...(publication.hiddenUnseen > 0 ? [publication.hiddenUnseen === 1 ? 'a source you can no longer open' : `${publication.hiddenUnseen} sources you can no longer open`] : []),
    ...(publication.hiddenElsewhere ? [publication.hiddenElsewhere === 1 ? 'a source that didn’t come with the import' : `${publication.hiddenElsewhere} sources that didn’t come with the import`] : []),
  ];
  const kind = { mailbox: ['an email', 'the email’s'], chat: ['a message', 'the message’s'], repository: ['a file', 'the file’s'] }[publication.readFrom ?? ''] ?? ['something', 'its'];
  const read = publication.readFrom == null ? '' : ` They’ll see that it rests on ${kind[0]} Homing read: what was taken from it, not ${kind[1]} own words.`;
  return [
    ...(publication.sharedText !== null && publication.sharedText !== publication.text
      ? [setApart('Everyone sees now', publication.sharedText), setApart(`Changed to, on ${publication.page}`, publication.text)]
      : [setApart(`On ${publication.page}`, publication.text)]),
    `${whoWillSee(place, publication.audience)}${read}`,
    ...(sources.length ? [`It’s based on ${inList(sources)}. Everyone in ${place} will see what it says and that you shared it, but not ${sources.length === 1 ? 'that source' : 'those sources'}.`] : []),
    ...(publication.sharesTitle ? [`Only you have the page “${publication.page}”, so its title is shared too. The rest of it stays yours.`] : []),
  ];
}

function moveDetails(proposal: Shown, move: NonNullable<Shown['move']>): string[] {
  const { effects } = move;
  const into = move.into.name;
  const reach = effects.inside ? ` and ${effects.inside === 1 ? 'a space' : `${effects.inside} spaces`} in it` : '';
  const above = (where: string) => `people in a space above ${where} that you can’t open`;
  const named = (people: { name: string }[], unnamed: string | false = false) => {
    const names = people.map((one) => one.name);
    return inList([...(names.length > 4 ? [...names.slice(0, 3), `${names.length - 3} others`] : names), ...(unnamed ? [unnamed] : [])]);
  };
  const several = (people: unknown[], unnamed: boolean) => people.length + (unnamed ? 1 : 0) > 1;
  const people = [
    (effects.gain.length > 0 || effects.gainAbove) && `${named(effects.gain, effects.gainAbove && above(into))} ${several(effects.gain, effects.gainAbove) ? 'gain' : 'gains'} access to it${reach}.`,
    (effects.lose.length > 0 || effects.loseAbove) && `${named(effects.lose, effects.loseAbove && above(move.from?.name ?? 'it'))} ${several(effects.lose, effects.loseAbove) ? 'lose' : 'loses'} access to it${reach}.`,
    effects.admins.length > 0 && `${named(effects.admins)} ${effects.admins.length > 1 ? 'become admins' : 'becomes an admin'} of it, through ${into}.`,
    effects.notAdmins.length > 0 && `${named(effects.notAdmins)} ${effects.notAdmins.length > 1 ? 'keep' : 'keeps'} access, but no longer as an admin.`,
  ].filter((line): line is string => Boolean(line));
  const rules = (title: string, list: typeof effects.rulesStart) =>
    list.length
      ? `${title}\n${list
          .map((rule) => `- ${rule.text} (${rule.kind === 'requirement' ? 'Requirement' : 'Preference'}, from ${rule.personal ? 'your personal space' : (rule.from ?? 'a space above')}${rule.included ? `, included in ${rule.included}` : ''}${rule.shared ? '' : ', only you'})`)
          .join('\n')}`
      : undefined;
  const skills = (list: typeof effects.skillsStart, change: 'start' | 'stop') => {
    if (!list.length) return undefined;
    const each = list.map((skill) => `${skill.name}, from ${skill.from ?? 'a space above'}${skill.included ? `, included in ${skill.included}` : ''}`);
    return list.length === 1 ? `The skill ${each[0]}, ${change}s applying there.` : `The skills ${each.slice(0, -1).join('; ')} and ${each.at(-1)} ${change} applying there.`;
  };
  return [
    `${proposal.assistant} proposed moving it, with everything in it.`,
    `From: ${move.from?.path ?? 'A space of its own'}\nTo: ${move.into.path}`,
    (people.length ? people : ['Everyone who has it now keeps it, and nobody else gets it.']).join('\n'),
    rules('These rules start applying in it and the spaces in it:', effects.rulesStart),
    rules('These rules stop applying there:', effects.rulesStop),
    skills(effects.skillsStart, 'start'),
    skills(effects.skillsStop, 'stop'),
    effects.archived.now && !effects.archived.after ? `It’s archived with ${effects.archived.with ?? 'the space above it'} now. In ${into} it isn’t, so it comes back into everyday context.` : undefined,
    effects.modelOff.now ? 'Model processing stays off in it.' : effects.modelOff.after ? `Model processing is off in ${into}, so it’s off in it too.` : undefined,
  ].filter((part): part is string => Boolean(part));
}

function includeDetails(proposal: Shown, include: NonNullable<Shown['include']>): string[] {
  const place = placeOf(proposal);
  const removing = proposal.action === 'exclude';
  const only = proposal.shared ? '' : ', only you';
  if (!include.open) {
    // An admin can stop including what they can't open, knowing only that it's there.
    return [
      setApart('Stop including', proposal.included === 'skill' ? 'A skill from a space you can’t open' : 'Rules from a space you can’t open'),
      `${proposal.included === 'skill' ? 'It stops' : 'They stop'} applying in ${place} and the spaces under it, for everyone who doesn’t include ${proposal.included === 'skill' ? 'it' : 'them'} for themselves.`,
    ];
  }
  const from = include.space?.name ?? include.skill?.from ?? 'another space';
  if (include.skill) {
    return [
      setApart(`${removing ? 'Stop including the skill' : 'Include the skill'}${only}`, include.skill.name),
      ...(include.skill.description ? [include.skill.description] : []),
      removing
        ? `It stops applying in ${place} and the spaces under it, for ${proposal.shared ? 'everyone who doesn’t include it for themselves' : 'you'}.`
        : `It’s set in ${from}, and stays as it’s set there. It applies in ${place} and the spaces under it, for ${proposal.shared ? `everyone in ${place} who can open ${from}` : 'you'}, unless a skill with its name is set closer.`,
    ];
  }
  const brings = include.rules.length
    ? `${include.rules.length === 1 ? 'The rule it brings in now:' : `The ${include.rules.length} rules it brings in now:`}\n` +
      include.rules.map((rule) => `- ${rule.text} (${rule.kind === 'requirement' ? 'Requirement' : 'Preference'}${rule.yours ? ', only you' : ''})`).join('\n')
    : `${from} has no rules for other spaces yet. Any it gets later apply here too.`;
  return [
    setApart(`${removing ? 'Stop including the rules from' : 'Include the rules from'}${only}`, from),
    removing
      ? `They stop applying in ${place} and the spaces under it, for ${proposal.shared ? 'everyone who doesn’t include them for themselves' : 'you'}.`
      : proposal.shared
        ? `In ${place} and the spaces under it, everyone who can open ${from} gets them, before ${place}’s own rules, and nobody else learns of them. They stay as they’re set in ${from}.`
        : `In ${place} and the spaces under it, you get them before ${place}’s own rules. They stay as they’re set in ${from}.`,
    ...(removing ? [] : [brings]),
  ];
}

/** What Homing keeps of a question in the state it gives the client: whose, which call and proposal, what it said, and until when. */
export interface Asked {
  proposal: string;
  person: string;
  client: string;
  /** A digest of the call that asked, which the client calls again with the answer. */
  call: string;
  /** A digest of what the question said. */
  said: string;
}

/** How long the person has to answer, as long as the SDK waits for a person: after that, the proposal still waits at its link. */
const answerWithin = 10 * 60;

/** A digest of a text, to keep in the state without the text. */
export const digest = (text: string) => createHash('sha256').update(text).digest('base64url');

/**
 * Signs and opens the state a question gives the client, under a key derived from Homing's secret for
 * this alone (spec: basic/patterns/mrtr, server requirements 4 and 5). Opening gives what was asked,
 * and whether the time to answer is over, or undefined for state Homing didn't sign as it is.
 */
export function questionState(secret: string) {
  const key = Buffer.from(hkdfSync('sha256', secret, 'homing', 'homing questions, version 1', 32));
  const mac = (body: string) => createHmac('sha256', key).update(body).digest();
  return {
    sign(asked: Asked): string {
      const body = Buffer.from(JSON.stringify({ ...asked, until: Math.floor(Date.now() / 1000) + answerWithin })).toString('base64url');
      return `v1.${body}.${mac(body).toString('base64url')}`;
    },
    open(state: string): (Asked & { late: boolean }) | undefined {
      const [version, body, signature, ...rest] = state.split('.');
      if (version !== 'v1' || !body || !signature || rest.length) return undefined;
      const given = Buffer.from(signature, 'base64url');
      const expected = mac(body);
      if (given.length !== expected.length || !timingSafeEqual(given, expected)) return undefined;
      try {
        const { until, ...asked } = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as Asked & { until: number };
        return { ...asked, late: Math.floor(Date.now() / 1000) > until };
      } catch {
        return undefined;
      }
    },
  };
}

export type QuestionState = ReturnType<typeof questionState>;
