import { useEffect, useRef, useState } from 'react';
import { Wordmark } from '@/components/wordmark';
import { demoHosts, hostBackground } from '@/demo-hosts';
import type { ProposalData } from '@/lib/proposals';
import { gmailSendProposal, goneGmailProposal, meetInvitationProposal, laidOutSendProposal, nestedRunProposal, replacedMessageProposal, sampleTextRefused, answeredMessageProposal, changedMessageProposal, expiredMessageProposal, sinceMessageProposal, channelMessageProposal, messageProposal, refusedMessageProposal, sentMessageProposal, unclearMessageProposal, archiveProposal, blockedPlanProposal, changedRunProposal, changedSendProposal, convertProposal, declinedRunProposal, declineProposal, includeProposal, invitationProposal, longProposal, memberProposal, pageArchiveProposal, planProposal, proposal, publishProposal, ranProposal, readsRunProposal, requestProposal, runProposal, sendProposal, suggestedSpace, taskProposal, updateProposal, changedMoveProposal, moveProposal, directMessageProposal } from '@/sample';
type Sample = 'long' | 'request' | 'space' | 'members' | 'publish' | 'task' | 'archive' | 'convert' | 'page-archive' | 'include' | 'plan' | 'plan-blocked' | 'send' | 'send-laid-out' | 'send-changed' | 'send-gmail' | 'send-gmail-gone' | 'invitation' | 'invitation-meet' | 'decline' | 'update' | 'run' | 'run-nested' | 'run-reads' | 'run-allow' | 'run-ran' | 'run-declined' | 'run-changed' | 'done' | 'refused' | 'move' | 'move-changed' | 'message' | 'message-channel' | 'message-sent' | 'message-refused' | 'message-unclear' | 'message-since' | 'message-answered' | 'message-changed' | 'message-expired' | 'message-direct' | 'message-replaced';

/** What each sample decides on. Done and refused decide nothing. */
const samples: Record<Exclude<Sample, 'done' | 'refused'>, ProposalData> = {
  long: longProposal,
  request: requestProposal,
  space: suggestedSpace,
  members: memberProposal,
  publish: publishProposal,
  task: taskProposal,
  archive: archiveProposal,
  move: moveProposal,
  'move-changed': changedMoveProposal,
  convert: convertProposal,
  'page-archive': pageArchiveProposal,
  include: includeProposal,
  plan: planProposal,
  'plan-blocked': blockedPlanProposal,
  send: sendProposal,
  'send-laid-out': laidOutSendProposal,
  'send-changed': sendProposal,
  'send-gmail': gmailSendProposal,
  'send-gmail-gone': goneGmailProposal,
  invitation: invitationProposal,
  'invitation-meet': meetInvitationProposal,
  decline: declineProposal,
  update: updateProposal,
  run: runProposal,
  'run-nested': nestedRunProposal,
  'run-reads': readsRunProposal,
  'run-allow': runProposal,
  'run-ran': ranProposal,
  'run-declined': declinedRunProposal,
  'run-changed': changedRunProposal,
  message: messageProposal,
  'message-channel': channelMessageProposal,
  'message-direct': directMessageProposal,
  'message-sent': sentMessageProposal,
  'message-refused': refusedMessageProposal,
  'message-unclear': unclearMessageProposal,
  'message-since': sinceMessageProposal,
  'message-answered': answeredMessageProposal,
  'message-changed': changedMessageProposal,
  'message-expired': expiredMessageProposal,
  'message-replaced': replacedMessageProposal,
};

/**
 * The card as Homing serves it, deciding on sample data, in frames styled like the assistants it
 * runs in. Only the dev server has it, which serves the card `npm run build:web` built, so what's
 * looked at here is what ships: its script, with Preact, and its trimmed styles.
 */
export function CardPreview({ sample }: { sample?: Sample }) {
  return (
    <main className="mx-auto flex w-full max-w-6xl flex-col gap-6 px-4 py-10">
      <div className="flex flex-col gap-1">
        <Wordmark />
        <h1 className="text-2xl font-semibold tracking-tight">Approval card</h1>
        <p className="max-w-prose text-sm text-muted-foreground">
          The card takes the host’s colors, font and corners. These frames use approximate host styles; a real conversation sends its own.
        </p>
      </div>
      <div className="grid items-start gap-5 md:grid-cols-3">
        {Object.entries(demoHosts).map(([key, host]) => (
          <figure key={key} className="flex min-w-0 flex-col gap-2">
            <figcaption className="text-sm text-muted-foreground">{host.label}</figcaption>
            <div className="overflow-hidden rounded-xl border" style={{ background: hostBackground[key] }}>
              <Framed host={key} sample={sample} />
            </div>
          </figure>
        ))}
      </div>
    </main>
  );
}

interface Message {
  jsonrpc: '2.0';
  id?: number | string;
  method?: string;
  params?: Record<string, unknown>;
  result?: unknown;
}

/**
 * One frame of the built card, with this page as its host: it speaks the host's side of MCP Apps
 * as an assistant does, gives the card a host's approximate styles, and answers the card's tools
 * from sample data, as Homing would.
 */
function Framed({ host, sample }: { host: string; sample?: Sample }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState<number>();
  const { label, theme, variables } = demoHosts[host];

  useEffect(() => {
    if (!frame.current) return;
    let shown = sample && sample !== 'done' && sample !== 'refused' ? samples[sample] : proposal;
    const post = (message: Omit<Message, 'jsonrpc'>) => frame.current?.contentWindow?.postMessage({ jsonrpc: '2.0', ...message }, '*');
    const asked = (name: unknown, args: Record<string, unknown>) => {
      // One a newer one replaced opens that one, as Homing gives where.
      if (name === 'approval') return { content: [], structuredContent: { proposal: shown, ...(shown.send?.replaced && { newer: `/proposals/${shown.send.replaced}` }) } };
      // Send on the changed sample answers as Homing does when the draft changed in Outlook meanwhile, which made it Ana's.
      if (args.approve && sample === 'send-changed' && shown.state === 'open') {
        shown = changedSendProposal;
        return { isError: true, content: [{ type: 'text', text: 'It was changed in Outlook, so the draft is yours now, and Homing won’t send it.' }], structuredContent: { proposal: shown } };
      }
      // A text changed so it can't go is refused under its field, as Homing does.
      const refused = args.approve && typeof args.text === 'string' ? sampleTextRefused(args.text) : undefined;
      if (refused) return { isError: true, content: [{ type: 'text', text: refused }], structuredContent: { proposal: shown, field: 'text' } };
      // Not sending an email moves its draft to Deleted Items, as Homing does, and running a tool runs it, allowing it from then on if asked.
      const sending = Boolean(shown.request && !shown.request.sent);
      const send = !args.approve && shown.send?.what === 'email' ? { send: { ...shown.send, draft: 'discarded' as const } } : {};
      const run = shown.run ? { run: { ...shown.run, outcome: args.approve ? ('sent' as const) : null, allowed: args.always === true } } : {};
      shown = sending && args.approve ? { ...shown, state: 'requested', request: { ...shown.request!, sent: true } } : { ...shown, state: args.approve ? 'approved' : 'rejected', ...send, ...run };
      return { content: [], structuredContent: { proposal: shown } };
    };
    const receive = (event: MessageEvent) => {
      const message = event.data as Message | null;
      if (event.source !== frame.current?.contentWindow || message?.jsonrpc !== '2.0') return;
      const params = message.params ?? {};
      if (message.method === 'ui/initialize') {
        post({ id: message.id, result: { protocolVersion: params.protocolVersion, hostInfo: { name: label, version: '1' }, hostCapabilities: {}, hostContext: { theme, styles: { variables } } } });
      } else if (message.method === 'ui/notifications/initialized') {
        // What the assistant's call gave: a proposal to decide, a change made without one, or a refusal.
        const result = sample === 'done'
          ? { content: [], structuredContent: { done: { heading: 'Space created', name: 'Globex', detail: 'A space of its own. Only you have it so far.', link: '/' } } }
          : sample === 'refused'
            ? { isError: true, content: [{ type: 'text', text: 'Nothing changed in Homing.' }] }
            : { content: [], structuredContent: { proposal: shown.id } };
        post({ method: 'ui/notifications/tool-result', params: result });
      } else if (message.method === 'ui/notifications/size-changed') {
        if (typeof params.height === 'number') setHeight(params.height);
      } else if (message.id !== undefined) {
        if (message.method === 'tools/call') post({ id: message.id, result: asked(params.name, (params.arguments ?? {}) as Record<string, unknown>) });
        else {
          if (message.method === 'ui/open-link' && typeof params.url === 'string') window.open(params.url, '_blank', 'noopener');
          post({ id: message.id, result: {} });
        }
      }
    };
    window.addEventListener('message', receive);
    // Loaded only once the page listens, so it hears the card's first word.
    frame.current.src = '/card/card.html';
    // Asking first about always allowing a tool shows as when the person presses Always allow, in the card as built.
    const pressing = sample === 'run-allow'
      ? setInterval(() => {
          const button = [...(frame.current?.contentDocument?.querySelectorAll('button') ?? [])].find((one) => one.textContent?.startsWith('Always allow'));
          if (button) {
            button.click();
            clearInterval(pressing);
          }
        }, 50)
      : undefined;
    return () => {
      clearInterval(pressing);
      window.removeEventListener('message', receive);
    };
  }, [label, theme, variables, sample]);

  // The host draws the conversation behind the card, in its own light or dark.
  return <iframe ref={frame} title={`Approval card in ${label}`} className="block min-h-40 w-full border-0" style={{ height, colorScheme: theme }} />;
}
