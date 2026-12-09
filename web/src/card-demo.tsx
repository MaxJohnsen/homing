import { StrictMode, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ApprovalCard } from '@/approval-card';
import { demoHosts, hostBackground } from '@/demo-hosts';
import { longProposal, memberProposal, proposal as sample, publishProposal, requestProposal, suggestedSpace, taskProposal, archiveProposal, convertProposal, pageArchiveProposal, includeProposal, planProposal, blockedPlanProposal, sendProposal, changedSendProposal, invitationProposal, declineProposal, updateProposal } from '@/sample';
import './card.css';

// The approval card outside an assistant, for working on it, never in the card itself: ?host= shows
// it with a host's approximate styles, deciding on sample data, ?sample=long a longer rule, and
// ?sample=request a request to a space's admins. The app's /card-preview shows it in frames.
const params = new URLSearchParams(location.search);
const host = params.get('host') && demoHosts[params.get('host')!] ? params.get('host')! : 'claude-light';
const demo = demoHosts[host];

/** The card deciding on sample data, or showing a change made without a decision. */
function Preview() {
  const [shown, setShown] = useState(
    params.get('sample') === 'long' ? longProposal : params.get('sample') === 'request' ? requestProposal : params.get('sample') === 'space' ? suggestedSpace : params.get('sample') === 'members' ? memberProposal : params.get('sample') === 'publish' ? publishProposal : params.get('sample') === 'task' ? taskProposal : params.get('sample') === 'archive' ? archiveProposal : params.get('sample') === 'convert' ? convertProposal : params.get('sample') === 'page-archive' ? pageArchiveProposal : params.get('sample') === 'include' ? includeProposal : params.get('sample') === 'plan' ? planProposal : params.get('sample') === 'plan-blocked' ? blockedPlanProposal : params.get('sample') === 'send' || params.get('sample') === 'send-changed' ? sendProposal : params.get('sample') === 'invitation' ? invitationProposal : params.get('sample') === 'decline' ? declineProposal : params.get('sample') === 'update' ? updateProposal : sample,
  );
  const sending = Boolean(shown.request && !shown.request.sent);
  if (params.get('sample') === 'done') {
    return <ApprovalCard done={{ heading: 'Space created', name: 'Globex', detail: 'A space of its own. Only you have it so far.', link: '/' }} onOpen={() => {}} />;
  }
  if (params.get('sample') === 'refused') return <ApprovalCard message="Nothing changed in Homing." />;
  return (
    <ApprovalCard
      proposal={shown}
      decide={async (approve) => {
        // Send on the changed sample answers as Homing does when the draft changed in Outlook meanwhile.
        if (approve && params.get('sample') === 'send-changed' && !shown.send?.problem) {
          setShown(changedSendProposal);
          return changedSendProposal.send?.problem ?? undefined;
        }
        // Not sending an email moves its draft to Deleted Items, as Homing does.
        const send = !approve && shown.send?.what === 'email' ? { send: { ...shown.send, draft: 'discarded' as const } } : {};
        setShown(sending && approve ? { ...shown, state: 'requested', request: { ...shown.request!, sent: true } } : { ...shown, state: approve ? 'approved' : 'rejected', ...send });
      }}
    />
  );
}

const root = document.documentElement;
for (const [name, value] of Object.entries(demo.variables)) root.style.setProperty(name, value);
root.dataset.theme = demo.theme;
document.body.style.background = hostBackground[host];

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <div className="p-3">
      <Preview />
    </div>
  </StrictMode>,
);
