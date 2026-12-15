import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { McpUiHostContext } from '@modelcontextprotocol/ext-apps';
import { ApprovalCard, type Done } from '@/approval-card';
import { applyDocumentTheme, applyHostFonts, applyHostStyleVariables, Host } from '@/host';
import type { ProposalData } from '@/lib/proposals';
import './card.css';

// Inside Claude, the card shows the proposal the assistant just made and lets the person decide
// it, or shows nothing for an answer that has none, such as filing an email. It reaches Homing only
// through the assistant, with tools the model can't see. Outside an assistant, the dev server's
// /card-preview shows it as built, on sample data.

// For one a newer one replaced, where that one opens in Homing.
type Shown = { proposal?: ProposalData; newer?: string };

const app = new Host();
let connecting: Promise<void> | undefined;

function Card() {
  const [proposal, setProposal] = useState<ProposalData>();
  const [newer, setNewer] = useState<string>();
  const [message, setMessage] = useState<string>();
  const [done, setDone] = useState<Done>();
  // An answer with nothing for the card, such as filing an email, shows no card at all.
  const [nothing, setNothing] = useState(false);

  useEffect(() => {
    // The host can draw the card again later, so it always asks Homing how things stand now.
    app.ontoolresult = async (result) => {
      const { proposal: id, done, quiet } = (result.structuredContent ?? {}) as { proposal?: string; done?: Done; quiet?: boolean };
      // What a service's tool answered is for the assistant to tell, whether it worked or not.
      if (quiet) return void setNothing(true);
      // A change that needed no decision, such as a new space, shows what was done. A refused one, that nothing changed.
      if (done) setDone(done);
      if (!id && !done) {
        if (result.isError) setMessage('Nothing changed in Homing.');
        else setNothing(true);
      }
      if (!id) return;
      const shown = await app.callServerTool({ name: 'approval', arguments: { proposal: id } }).catch(() => undefined);
      const current = (shown?.structuredContent as Shown | undefined)?.proposal;
      setNewer((shown?.structuredContent as Shown | undefined)?.newer);
      if (current) setProposal(current);
      else setMessage('Homing couldn’t show this change. Ask for the link to it instead.');
    };
    app.onhostcontextchanged = applyHost;
    connecting ??= app.connect().then(() => applyHost(app.getHostContext()));
  }, []);

  if (nothing) return null;
  return (
    <div className="p-3">
      <ApprovalCard
        key={proposal?.id}
        proposal={proposal}
        done={done}
        newer={newer}
        onOpen={(link) => void app.openLink({ url: link }).catch(() => {})}
        message={message}
        decide={async (approve, onlyHere, space, share, always, text) => {
          if (!proposal) return;
          const result = await app
            .callServerTool({ name: 'decide', arguments: { proposal: proposal.id, approve, onlyHere, shown: proposal.rule?.text ?? proposal.publication?.text ?? proposal.task?.shown ?? proposal.include?.shown ?? (proposal.archive ? String(proposal.archive.spaces) : proposal.conversion?.shown) ?? proposal.page?.shown ?? proposal.plan?.shown ?? proposal.move?.shown ?? proposal.send?.shown ?? proposal.run?.shown, ...(space && { space }), ...(share && { share }), ...(always && { always }), ...(text !== undefined && { text }) } })
            .catch(() => undefined);
          if (!result) return 'Homing couldn’t be reached. Try again.';
          const decided = (result.structuredContent as Shown | undefined)?.proposal;
          if (decided) setProposal(decided);
          setNewer((result.structuredContent as Shown | undefined)?.newer);
          // A text you set that can't go is said under its field.
          const field = (result.structuredContent as { field?: string } | undefined)?.field;
          if (result.isError) return { field, message: result.content.map((block) => (block.type === 'text' ? block.text : '')).join(' ') };
          // So the assistant knows without asking. Hosts that don't take it lose nothing.
          app
            .updateModelContext({
              content: [{
                type: 'text',
                text: proposal.action === 'space'
                  ? `The user ${approve ? 'created the space from' : 'declined'} proposal:${proposal.id} in Homing's card.`
                  : proposal.action === 'send'
                    ? `The user ${approve ? 'pressed Send on' : 'decided not to send'} proposal:${proposal.id} in Homing's card. \`read\` it to learn how it ended.`
                    : proposal.action === 'run'
                      ? approve
                        ? `The user ran proposal:${proposal.id} in Homing's card${always ? ', and allowed its tool, so it runs without asking from now on' : ''}. \`read\` it to learn how it ended and what the service answered.`
                        : `The user decided not to run proposal:${proposal.id} in Homing's card.`
                      : `The user ${approve ? 'approved' : 'rejected'} proposal:${proposal.id} in Homing's card.`,
              }],
            })
            .catch(() => {});
        }}
      />
    </div>
  );
}

function applyHost(context: McpUiHostContext) {
  if (context.theme) applyDocumentTheme(context.theme);
  if (context.styles?.variables) applyHostStyleVariables(context.styles.variables);
  if (context.styles?.css?.fonts) applyHostFonts(context.styles.css.fonts);
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Card />
  </StrictMode>,
);
