import listingFile from '../../src/catalog.json';
import type { CatalogData, CatalogEntry } from '@/lib/catalog';
import type { ConnectionData, ConnectionPageData, ConnectorData, DoneData, ListedData, PlaceToChooseData, ServiceToolData, ServiceTools, SignatureData, SpaceConnectionsData, SuggestedSignature, YourConnectionsData, YoursData } from '@/lib/connections';
import type { AccountData } from '@/screens/account';
import type { ChangeData, OverviewData, PageData, PagesData, SourceData, SourcesData } from '@/lib/knowledge';
import type { SearchData } from '@/lib/search';
import type { AdminData } from '@/screens/admin';
import type { EmailSendData, EventSendData, MessageSendData, ProposalData, RequestData, RunData, WaitingData } from '@/lib/proposals';
import type { ModelProcessingData, ModelSpendingData, ModelStatement, ModelUseData } from '@/lib/model';
import type { DeletionData, SpaceData, SpaceSummary } from '@/lib/spaces';
import type { IncludableData, IncludeSummary, RuleData, SkillData, SkillSummary, WaitingSkill } from '@/lib/guidance';

// Claude proposes a preference for Acme, where two rules already apply.
export const proposal: ProposalData = {
  id: 'sample',
  assistant: 'Claude',
  space: 'Acme',
  personal: false,
  action: 'add',
  kind: 'preference',
  text: 'Write status reports in Norwegian.',
  rule: null,
  shared: true,
  onlyHere: false,
  state: 'open',
  why: 'Gunnar asked for Norwegian at the steering group.',
  alreadyApplies: [
    { kind: 'preference', text: 'Write reports in English.', from: 'your personal space' },
    { kind: 'requirement', text: 'Never name other clients in documents for Acme.', from: 'Acme' },
  ],
};

// A longer rule, to check that every screen shows it in full and stays readable.
export const longProposal: ProposalData = {
  ...proposal,
  kind: 'requirement',
  text: [
    'Weekly status reports for Acme follow this structure:',
    '',
    '1. What was done this week, in at most three points.',
    '2. What happens next week, each with a date.',
    '3. Risks, each with an owner and what we are doing about it.',
    '',
    'Write them in Norwegian, keep them under one page, and send them to Gunnar before 15:00 on Fridays.',
  ].join('\n'),
};

// A rule only for Ana, in her personal space.
export const personalProposal: ProposalData = {
  ...proposal,
  space: 'Personal',
  personal: true,
  text: 'Keep answers short unless I ask for detail.',
  shared: false,
  alreadyApplies: [],
};

// Claude proposes new wording for one of Acme's rules, and removing another.
export const changeProposal: ProposalData = {
  ...proposal,
  action: 'change',
  text: 'Write status reports in Norwegian, and the summary in English.',
  rule: { text: 'Write status reports in Norwegian.', current: true },
  alreadyApplies: [],
};

export const removeProposal: ProposalData = {
  ...proposal,
  action: 'remove',
  kind: 'requirement',
  text: null,
  rule: { text: 'Never name other clients in documents for Acme.', current: true },
  alreadyApplies: [],
};

// Ana's account, with a passkey on her laptop and one on her phone, and Claude connected.
export const sampleAccount: AccountData = {
  name: 'Ana Berg',
  email: 'ana@acme.no',
  emailVerified: true,
  canEmail: true,
  instanceAdmin: false,
  passwords: true,
  password: false,
  passkeys: [
    { id: 'mac', name: 'Mac', createdAt: '2026-10-14T09:12:00Z' },
    { id: 'iphone', name: 'iPhone', createdAt: '2026-10-15T18:40:00Z' },
  ],
  assistants: [
    { clientId: 'https://claude.ai/oauth/mcp-oauth-client-metadata', name: 'Claude', connectedAt: '2026-10-14T09:20:00Z' },
    { clientId: 'https://chatgpt.com/oauth/client-metadata.json', name: 'ChatGPT', connectedAt: '2026-10-15T08:05:00Z' },
  ],
  mcpUrl: 'https://homing.acme.no/mcp',
};

// GitHub, whose repositories you choose, as a connection's page has it.
const githubSetUp: Pick<ConnectorData, 'chosen'> = { chosen: [{ kind: 'repository', place: 'repository', places: 'repositories', more: true }] };

/** The signature the emails Ana sent lately share, Acme's logo beside her name, which Homing suggests for her mailbox. */
export const sampleSignature: SuggestedSignature = {
  text: 'Med vennlig hilsen\nAna Berg\nProject manager, Acme AS\nacme.no',
  html: '<div><p style="margin: 0"><span style="color: #1F3864">Med vennlig hilsen</span></p><table><tr><td style="padding: 0cm 5.4pt 0cm 0cm"><img width="56" height="56" src="cid:logo@acme"></td>'
    + '<td><b><span style="color: #1F3864">Ana Berg</span></b><br>Project manager, Acme AS<br><a href="https://acme.no">acme.no</a></td></tr></table></div>',
  images: [{ id: 'logo@acme', type: 'image/png', data: 'iVBORw0KGgoAAAANSUhEUgAAADgAAAA4CAYAAACohjseAAAA/UlEQVR42u3awQ3DMAwDwGzSNTpQ91/BffXRAm1lg6IpUwL8ChLkwk9g8xpjXCev1Iff7o8RWWWAURATLAXLgErCkFBpGAJaBreKLANbhZbEzSDL4qLI0rgI0hdYBfcPeQTuF9IPWBX3DUkFvmYbkPB104GfSHp67BTp6bFT3JIeM8UGZuGykW/AHemxUtyaHiPFBiJxkWsNVABGAAxkA7NwLCQNODPSQNTAgSikEhD+L4qeEkDGvRQg4gXRSOiWRdZI7MlkDxS4glQDQvdFWQMFTvZbpIB9NmFzfNYnvKcAjy8hWNRILIpAFlUumzKeRZ3SphBrU2m2KaUrrifcOyyRTw9FXwAAAABJRU5ErkJggg==' }],
  left: { large: 0, many: 0, missing: 0 },
};

/** A signature whose logo is at an address on the web, as signature tools keep one, with a banner Homing left out as too large. */
export const sampleWebSignature: SuggestedSignature = {
  text: 'Med vennlig hilsen\nAna Berg\nProject manager, Acme AS\nacme.no',
  html: '<div><p style="margin: 0"><span style="color: #1F3864">Med vennlig hilsen</span></p><table><tr><td style="padding: 0cm 5.4pt 0cm 0cm; vertical-align: top"><img width="56" height="56" src="https://cdn.acme.no/logo.png"></td>'
    + '<td style="vertical-align: top"><p style="margin: 0"><b><span style="color: #1F3864">Ana Berg</span></b></p><p style="margin: 0">Project manager, Acme AS</p><p style="margin: 0"><a href="https://acme.no">acme.no</a></p></td></tr></table></div>',
  images: [],
  left: { large: 1, many: 0, missing: 0 },
};

/** A signature Ana wrote as text. */
export const samplePlainSignature: SignatureData = { text: 'Ana Berg\nProject manager, Acme AS\n+47 912 34 567', html: null, images: [] };

// The repositories her account reaches, by name: a few, with the handbook once it's added, and many.
export const sampleRepositories: PlaceToChooseData[] = ['acme/handbook', 'acme/infrastructure', 'acme/website', 'northwind/b2-integration'].map((name, index) => ({ resource: String(4100 + index), name, added: false }));
export const manyRepositories: PlaceToChooseData[] = [
  'analytics', 'android', 'api', 'billing', 'brand', 'careers', 'checkout', 'cli', 'cms', 'data-pipeline', 'design-system', 'docs', 'email-templates', 'forms', 'handbook', 'helm-charts', 'infrastructure', 'intranet', 'ios',
  'landing', 'legal', 'monitoring', 'notifications', 'onboarding', 'payments', 'platform', 'pricing', 'reports', 'search', 'security', 'status', 'terraform', 'website',
].flatMap((name) => [`acme/${name}`, `northwind/${name}`]).sort().map((name, index) => ({ resource: String(5000 + index), name, added: name === 'acme/handbook' }));

// Ana's spaces: her personal one with a kitchen renovation, Acme where she works, with a closed
// client space and an open website project, and her family.
export const sampleSpaces: SpaceSummary[] = [
  { id: 'acme', name: 'Acme', parentId: null, closed: false, personal: false, private: false, admin: true },
  { id: 'personal', name: 'Personal', parentId: null, closed: false, personal: true, private: true, admin: true },
  { id: 'northwind', name: 'Northwind', parentId: 'acme', closed: true, personal: false, private: false, admin: true },
  { id: 'website', name: 'Website', parentId: 'acme', closed: false, personal: false, private: false, admin: false },
  { id: 'rebrand', name: 'Rebrand 2025', parentId: 'acme', closed: false, personal: false, private: false, admin: true, archived: true },
  { id: 'kitchen', name: 'Kitchen renovation', parentId: 'personal', closed: false, personal: false, private: true, admin: true },
  { id: 'family', name: 'Berg family', parentId: null, closed: false, personal: false, private: false, admin: false },
];

const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

export const sampleWaiting: WaitingData[] = [
  { id: 'w1', assistant: 'Claude', spaceId: 'northwind', space: 'Northwind', personal: false, action: 'add', kind: 'requirement', text: 'Send Northwind prices only through their procurement portal, never by email.', createdAt: minutesAgo(130) },
  { id: 'w2', assistant: 'ChatGPT', spaceId: 'personal', space: 'Personal', personal: true, action: 'change', kind: 'preference', text: 'Keep answers short, with the most important point first.', createdAt: minutesAgo(25) },
  { id: 'w6', assistant: 'Claude', spaceId: 'northwind', space: 'Northwind', within: 'Acme', personal: false, action: 'add', kind: 'requirement', text: 'Copy the CFO on every invoice to Northwind.', request: { by: 'Cara Lund', yours: false, sent: true }, createdAt: minutesAgo(10) },
];

export const manyWaiting: WaitingData[] = [
  ...sampleWaiting,
  { id: 'w3', assistant: 'Claude', spaceId: 'acme', space: 'Acme', personal: false, action: 'remove', kind: 'preference', text: 'Write status reports in Norwegian.', createdAt: minutesAgo(60 * 20) },
  { id: 'w4', assistant: 'Claude', spaceId: 'acme', space: 'Acme', personal: false, action: 'add', kind: 'preference', text: 'Name files with the date first, like 2026-10-19 Status.', createdAt: minutesAgo(60 * 30) },
  { id: 'w5', assistant: 'Claude', spaceId: 'website', space: 'Website', personal: false, action: 'add', kind: 'requirement', text: 'Check every page with a screen reader before it goes live.', createdAt: minutesAgo(60 * 50) },
  { id: 'w7', assistant: 'Claude', spaceId: 'kitchen', space: 'Kitchen renovation', personal: false, action: 'plan', kind: 'preference', text: null, changes: 5, createdAt: minutesAgo(60 * 52) },
  { id: 'w8', assistant: 'Claude', spaceId: 'acme', space: 'Acme', personal: false, action: 'plan', kind: 'preference', text: 'Intranet', changes: 2, createdAt: minutesAgo(60 * 54) },
];

const ana = { id: 'ana', name: 'Ana Berg', you: true };

// Acme's Homing learns through OpenRouter, with Ana's company paying for it.
export const sampleModel: ModelStatement = { provider: 'OpenRouter', capable: 'Claude Sonnet 5.5', cheaper: 'Claude Haiku 5.5' };
const modelOn: ModelProcessingData = { on: true, offAt: null, offBy: null, you: false, offAbove: false, offIn: null };
export const sampleModelOff: ModelProcessingData = { on: false, offAt: '2026-10-21T10:15:00Z', offBy: 'Ana Berg', you: true, offAbove: false, offIn: null };
export const sampleModelOffAbove: ModelProcessingData = { on: false, offAt: null, offBy: null, you: false, offAbove: true, offIn: { id: 'acme', name: 'Acme' } };
export const sampleModelKeptOff: ModelProcessingData = { ...sampleModelOffAbove, offAt: '2026-10-24T09:20:00Z', offBy: 'Ana Berg', you: true };

/** What deleting the archived Rebrand 2025 takes, when only Ana can open it, and when others can. */
export const sampleDeletion: DeletionData = {
  refused: null,
  spaces: 2,
  pages: 14,
  documents: 3,
  tasks: 5,
  includedIn: [{ id: 'acme', name: 'Acme' }, { id: 'personal', name: 'your personal space' }],
  citedElsewhere: 4,
};
export const sampleDeletionRefused: DeletionData = {
  ...sampleDeletion,
  refused: 'Others can open Rebrand 2025 or a space in it, and have their own private side there, so it can’t be deleted.',
};

export const sampleSpace: Record<'closed' | 'open' | 'root' | 'personal' | 'kitchen' | 'fromAbove', SpaceData> = {
  closed: {
    ...sampleSpaces[2],
    modelProcessing: modelOn,
    model: sampleModel,
    path: [{ id: 'acme', name: 'Acme' }],
    reachedFromAbove: false,
    members: [
      { ...ana, admin: true, member: true, through: null },
      { id: 'gunnar', name: 'Gunnar Holm', admin: false, member: true, through: null, you: false },
    ],
  },
  open: {
    ...sampleSpaces[3],
    modelProcessing: modelOn,
    model: sampleModel,
    path: [{ id: 'acme', name: 'Acme' }],
    reachedFromAbove: false,
    members: [
      { ...ana, admin: true, member: false, through: 'Acme' },
      { id: 'cara', name: 'Cara Lund', admin: false, member: true, through: 'Acme', you: false },
      { id: 'eli', name: 'Eli Sand', admin: false, member: true, through: null, you: false },
      { id: 'jon', name: 'Jon Dahl', admin: false, member: false, through: 'Acme', you: false },
    ],
  },
  root: {
    ...sampleSpaces[0],
    path: [],
    reachedFromAbove: false,
    members: [
      { ...ana, admin: true, member: true, through: null },
      { id: 'cara', name: 'Cara Lund', admin: false, member: true, through: null, you: false },
      { id: 'jon', name: 'Jon Dahl', admin: true, member: true, through: null, you: false },
    ],
  },
  personal: { ...sampleSpaces[1], modelProcessing: modelOn, model: sampleModel, path: [], reachedFromAbove: false, members: [] },
  kitchen: { ...sampleSpaces[4], modelProcessing: modelOn, model: sampleModel, path: [{ id: 'personal', name: 'Personal' }], reachedFromAbove: false, members: [] },
  fromAbove: {
    ...sampleSpaces[3],
    parentId: null,
    admin: false,
    path: [],
    reachedFromAbove: true,
    members: [
      { id: 'cara', name: 'Cara Lund', admin: true, member: true, through: null, you: false },
      { id: 'eli', name: 'Eli Sand', admin: false, member: true, through: null, you: true },
    ],
  },
};

// The rules Ana's assistant gets in Northwind, from least to most specific, as the server lists them.
// Acme includes the company's security rules for everyone, and Northwind includes Standards for
// everyone and Ana's own writing rules for her.
export const sampleRules: RuleData[] = [
  { id: 'r1', spaceId: 'personal', spaceName: 'Personal', personal: true, kind: 'preference', text: 'Keep answers short, with the most important point first.', shared: false, onlyHere: false },
  { id: 'r8', spaceId: 'security', spaceName: 'Security', personal: false, kind: 'requirement', text: 'Lock your screen when you leave your desk.', shared: true, onlyHere: false, includedIn: { id: 'i0', spaceId: 'acme', spaceName: 'Acme', shared: true } },
  { id: 'r2', spaceId: 'acme', spaceName: 'Acme', personal: false, kind: 'requirement', text: 'Never name other clients in documents for a client.', shared: true, onlyHere: false },
  { id: 'r3', spaceId: 'acme', spaceName: 'Acme', personal: false, kind: 'preference', text: 'Write status reports in English.', shared: true, onlyHere: false },
  { id: 'r4', spaceId: 'acme', spaceName: 'Acme', personal: false, kind: 'preference', text: 'Put the date first in file names.', shared: false, onlyHere: false },
  { id: 'r9', spaceId: 'standards', spaceName: 'Standards', personal: false, kind: 'preference', text: 'Write dates as 1 March 2027.', shared: true, onlyHere: false, includedIn: { id: 'i1', spaceId: 'northwind', spaceName: 'Northwind', shared: true } },
  { id: 'r10', spaceId: 'standards', spaceName: 'Standards', personal: false, kind: 'requirement', text: 'Send invoices only from the finance system.', shared: true, onlyHere: false, includedIn: { id: 'i1', spaceId: 'northwind', spaceName: 'Northwind', shared: true } },
  { id: 'r11', spaceId: 'writing', spaceName: 'Writing', personal: false, kind: 'preference', text: 'Use plain words, and explain any term the reader may not know.', shared: false, onlyHere: false, includedIn: { id: 'i2', spaceId: 'northwind', spaceName: 'Northwind', shared: false } },
  { id: 'r5', spaceId: 'northwind', spaceName: 'Northwind', personal: false, kind: 'requirement', text: 'Send Northwind prices only through their procurement portal, never by email.', shared: true, onlyHere: false },
  { id: 'r6', spaceId: 'northwind', spaceName: 'Northwind', personal: false, kind: 'preference', text: 'Write Northwind’s status reports in Norwegian.', shared: true, onlyHere: true },
  { id: 'r7', spaceId: 'northwind', spaceName: 'Northwind', personal: false, kind: 'preference', text: 'Call Gunnar before sending anything big.', shared: false, onlyHere: false },
];

// What Northwind includes, as its Rules lists them: Standards for everyone, and Ana's writing rules for her.
export const sampleIncludes: IncludeSummary[] = [
  { id: 'i1', spaceId: 'standards', spaceName: 'Standards', shared: true },
  { id: 'i2', spaceId: 'writing', spaceName: 'Writing', shared: false },
  { id: 'i4', spaceId: null, spaceName: null, shared: true, addedBy: 'Jon Dahl', addedAt: '2026-10-12T10:00:00+02:00' },
  { id: 'i6', spaceId: 'standards', spaceName: 'Standards', shared: false, waiting: true },
];

// Ana's own include of a skill Northwind also includes for everyone.
export const sampleWaitingSkills: WaitingSkill[] = [{ id: 'i7', name: 'invoice', spaceName: 'Standards' }];

// A skill Northwind includes for everyone that Ana, an admin, can't open.
export const sampleHiddenSkills: IncludeSummary[] = [{ id: 'i5', spaceId: null, spaceName: null, shared: true, addedBy: 'Jon Dahl', addedAt: '2026-10-12T10:00:00+02:00' }];

// What Ana could include in Northwind.
export const sampleIncludable: IncludableData = {
  spaces: [
    { id: 'security', name: 'Security', label: 'Security', onlyYours: false },
    { id: 'website', name: 'Website', label: 'Website, in Acme', onlyYours: false },
    { id: 'writing', name: 'Writing', label: 'Writing, in your personal space', onlyYours: true },
  ],
  skills: [
    { id: 's4', name: 'invoice', description: 'How invoices go out from the finance system.', from: 'Standards', onlyYours: false },
    { id: 's5', name: 'blog-post', description: 'Ana’s way of drafting a blog post.', from: 'Writing, in your personal space', onlyYours: true },
  ],
};

export const sampleSkills: SkillSummary[] = [
  { id: 's1', name: 'estimate', description: 'Estimates work in days, with a range and what it depends on.', spaceId: 'acme', spaceName: 'Acme', shared: true, used: true, others: [] },
  { id: 's4', name: 'invoice', description: 'How invoices go out from the finance system.', spaceId: 'standards', spaceName: 'Standards', shared: true, used: true, others: [], includedIn: { id: 'i3', spaceId: 'northwind', spaceName: 'Northwind', shared: true } },
  { id: 's2', name: 'status-report', description: 'The weekly status report for Northwind, in their template and in Norwegian.', spaceId: 'northwind', spaceName: 'Northwind', shared: true, used: true, others: [{ id: 's3', spaceName: 'Acme' }] },
  { id: 's3', name: 'status-report', description: 'The weekly status report Acme sends every client.', spaceId: 'acme', spaceName: 'Acme', shared: true, used: false, others: [{ id: 's2', spaceName: 'Northwind' }] },
];

export const sampleSkill: SkillData = {
  id: 's2',
  name: 'status-report',
  description: 'The weekly status report for Northwind, in their template and in Norwegian.',
  spaceId: 'northwind',
  spaceName: 'Northwind',
  shared: true,
  instructions: 'Write the report every Friday from what happened this week.\n\n1. What was done, in at most three points.\n2. What is next, with dates.\n3. Risks, each with who owns it.\n\nUse the template in template.md, and write it in Norwegian.',
  files: [{ path: 'template.md', body: '# Statusrapport uke {uke}\n\n## Gjort\n\n## Neste\n\n## Risiko\n' }],
  replaces: [{ id: 's3', spaceName: 'Acme' }],
};

// Years in: about a hundred spaces, most of them Acme's clients and their projects.
const clientNames = ['Northwind', 'Fjord Bank', 'Nordlys Energi', 'Havbris', 'Polar Freight', 'Granitt Bygg', 'Skog & Co', 'Bølge Media', 'Elv Health', 'Furu Retail', 'Isbre Insurance', 'Lynx Logistics', 'Mjøsa Foods', 'Nesna Shipping', 'Oslo Opera', 'Pine Analytics', 'Ravn Security', 'Solberg Hotels', 'Tinde Outdoor', 'Utsikt Travel', 'Vann Utilities', 'Westfjord Fisheries', 'Yr Weather', 'Zenit Telecom', 'Aurora Pharma', 'Birk Schools', 'Corvus Air', 'Dovre Rail', 'Eik Furniture', 'Fonn Water', 'Gran Paper', 'Hav Aquaculture', 'Ild Foods', 'Jotun Paints', 'Kyst Bank', 'Lomen Hydro', 'Myra Farms', 'Norne Mining', 'Odda Steel'];
export const manySpaces: SpaceSummary[] = [
  ...sampleSpaces.filter((space) => space.id !== 'northwind' && space.id !== 'website'),
  ...clientNames.flatMap((name, index): SpaceSummary[] => [
    { id: `client-${index}`, name, parentId: 'acme', closed: index % 3 === 0, personal: false, private: false, admin: true },
    ...['Website', 'Data platform', 'Brand refresh'].slice(0, index % 4).map((project) => ({
      id: `client-${index}-${project}`, name: project, parentId: `client-${index}`, closed: false, personal: false, private: false, admin: true,
    })),
  ]),
];

// What Homing's model did for Ana this month.
export const sampleModelUse: ModelUseData = {
  model: sampleModel,
  limit: 20,
  pausedAt: null,
  uses: [
    { purpose: 'understand', model: 'Claude Sonnet 5.5', calls: 212, cost: 3.1874, underWay: 0.0408, spaces: [{ id: 'northwind', name: 'Northwind' }], elsewhere: 0 },
    { purpose: 'upkeep', model: 'Claude Sonnet 5.5', calls: 38, cost: 0.6112, underWay: 0, spaces: [{ id: 'acme', name: 'Acme' }, { id: 'northwind', name: 'Northwind' }], elsewhere: 0 },
    { purpose: 'sort', model: 'Claude Haiku 5.5', calls: 940, cost: 0.2216, underWay: 0, spaces: [{ id: 'personal', name: 'your personal space' }], elsewhere: 1 },
  ],
};

// What it cost Acme's Homing this month, for Ana, who looks after it.
export const sampleModelSpending: ModelSpendingData = {
  ...sampleModel,
  limit: 20,
  pausedAt: null,
  spent: 7.4111,
  underWay: 0.0408,
  people: [
    { name: 'Ana Berg', calls: 1190, cost: 4.061, you: true },
    { name: 'Cara Lund', calls: 702, cost: 2.9031, you: false },
    { name: 'Jon Dahl', calls: 61, cost: 0.4878, you: false },
  ],
};

// Ana looks after Acme's Homing.
export const sampleAdmin: AdminData = {
  host: 'homing.acme.no',
  email: { sends: true, from: 'Homing <homing@acme.no>' },
  people: [
    { name: 'Ana Berg', email: 'ana@acme.no', joinedAt: '2026-10-14T09:00:00Z', you: true },
    { name: 'Cara Lund', email: 'cara@acme.no', joinedAt: '2026-10-15T08:30:00Z', you: false },
    { name: 'Jon Dahl', email: 'jon@acme.no', joinedAt: '2026-10-15T11:10:00Z', you: false },
    { name: 'Eli Sand', email: 'eli@sand.studio', joinedAt: '2026-10-17T14:45:00Z', you: false },
  ],
  model: sampleModelSpending,
};

// Cara asks Claude for a rule in Northwind, a client space only its admins change the rules of.
export const requestProposal: ProposalData = {
  ...proposal,
  why: null,
  space: 'Northwind',
  within: 'Acme',
  kind: 'requirement',
  text: 'Copy the CFO on every invoice to Northwind.',
  request: { by: null, yours: true, why: 'Their CFO asked for it at Monday’s meeting.', sent: false, admins: ['Ana Berg', 'Jon Dahl'] },
  alreadyApplies: [{ kind: 'requirement', text: 'Send Northwind prices only through their procurement portal.', from: 'Northwind' }],
};

// Claude proposes including the company's Standards in Acme, for everyone there.
export const includeProposal: ProposalData = {
  ...proposal,
  action: 'include',
  included: 'rules',
  text: null,
  shared: true,
  alreadyApplies: [],
  include: {
    open: true,
    space: { id: 'standards', name: 'Standards' },
    rules: [
      { kind: 'requirement', text: 'Send invoices only from the finance system.', yours: false },
      { kind: 'preference', text: 'Write dates as 1 March 2027.', yours: false },
      { kind: 'preference', text: 'Ana signs off with her first name.', yours: true },
    ],
    skill: null,
    current: true,
    shown: 'sample',
  },
};

// Claude proposes including a skill from Standards in Acme.
export const includeSkillProposal: ProposalData = {
  ...includeProposal,
  included: 'skill',
  include: { ...includeProposal.include!, space: null, rules: [], skill: { pageId: 's4', name: 'invoice', description: 'How invoices go out from the finance system.', from: 'Standards' } },
};

// Claude proposes no longer including Standards in Acme.
export const excludeProposal: ProposalData = { ...includeProposal, action: 'exclude' };

// Cara asks to stop including a space Jon, an admin, can't open: he learns nothing of it, and can approve it.
export const closedExcludeProposal: ProposalData = {
  ...includeProposal,
  action: 'exclude',
  state: 'requested',
  request: { by: 'Cara Lund', yours: false, why: 'Those rules don’t fit this client.', sent: true, admins: ['Ana Berg', 'Jon Dahl'] },
  why: null,
  include: { open: false, space: null, rules: [], skill: null, current: true, shown: 'include:sample' },
};

// Cara asks to include a space Jon, an admin, can't open: he learns nothing of it, and can only decline.
export const closedIncludeProposal: ProposalData = {
  ...includeProposal,
  state: 'requested',
  request: { by: 'Cara Lund', yours: false, why: 'Clients get the same rules as us.', sent: true, admins: ['Ana Berg', 'Jon Dahl'] },
  why: null,
  include: { open: false, space: null, rules: [], skill: null, current: true, shown: '' },
};

// Requests Ana sent to admins of spaces she's a member of.
export const sampleRequests: RequestData[] = [
  { id: 'r1', space: 'Website', within: 'Fonn Water', action: 'add', kind: 'requirement', text: 'Check every page with a screen reader before it goes live.', state: 'requested', requestedAt: minutesAgo(90), emailed: true, admins: ['Jon Dahl', 'Mia Bakke'], decidedBy: null },
  { id: 'r2', space: 'Berg family', within: null, action: 'change', kind: 'preference', text: 'Plan holidays a year ahead.', state: 'approved', requestedAt: minutesAgo(60 * 30), emailed: true, admins: ['Ola Berg'], decidedBy: 'Ola Berg' },
];

const daysAgo = (days: number, hours = 0) => new Date(Date.now() - days * 86_400_000 - hours * 3_600_000).toISOString();

/** Northwind's pages, as Ana sees them. */
export const samplePages: PagesData = {
  total: 1240,
  all: 1240,
  types: [
    { type: 'meeting', count: 412 },
    { type: 'person', count: 268 },
    { type: 'decision', count: 151 },
    { type: 'project', count: 37 },
  ],
  pages: [
    { id: '7d1c2a40-0000-4000-8000-000000000001', type: 'project', title: 'Website relaunch', excerpt: 'Northwind’s public website is being rebuilt with a new design system and a **booking flow**, so customers can book service appointments online.', updatedAt: daysAgo(0, 5), onlyYou: false, gathers: 3 },
    { id: '7d1c2a40-0000-4000-8000-000000000002', type: 'person', title: 'Gunnar Holm', excerpt: 'Head of digital at Northwind, and our main contact for the relaunch.', updatedAt: daysAgo(0, 9), onlyYou: false, gathers: 0 },
    { id: '7d1c2a40-0000-4000-8000-000000000003', type: null, title: 'Pricing thoughts before the renewal', excerpt: 'They will push for a lower day rate. Start at 1,450 and settle at 1,350 at the lowest.', updatedAt: daysAgo(1), onlyYou: true, gathers: 0 },
    { id: '7d1c2a40-0000-4000-8000-000000000004', type: 'decision', title: 'Launch moved to November 14', excerpt: 'Decided at the steering group: the launch moves two weeks, to November 14, so the booking flow can be tested properly.', updatedAt: daysAgo(3), onlyYou: false, gathers: 0 },
    { id: '7d1c2a40-0000-4000-8000-000000000005', type: 'meeting', title: 'Steering group, October 9', excerpt: '- Design is signed off\n- Content is late\n- Next meeting October 23', updatedAt: daysAgo(11), onlyYou: false, gathers: 0 },
    { id: '7d1c2a40-0000-4000-8000-000000000006', type: 'person', title: 'Marte Lunde', excerpt: 'Marte works on the payment provider at Northwind.', updatedAt: daysAgo(40), onlyYou: false, gathers: 0 },
  ],
};

/** An item Ana's assistant wrote in place of three from the project's first months, which say only what still explains today. */
export const sampleJoined: PageData['items'][number] = {
  id: 'item-joined', text: 'The relaunch started in April 2025, after a survey where 62% of readers couldn’t find what they looked for. Acme won the work in May, and design began in June.',
  shared: false, by: { name: 'Ana Berg', you: true }, agent: 'Claude', writtenAt: daysAgo(0, 1),
  sources: [{ id: 'source-5', reference: 'Email from Gunnar Holm, April 3, 2025', excerpt: 'The survey is clear: 62% couldn’t find what they were looking for. We’re rebuilding the site this year.' }],
  replaced: { text: 'Northwind decided to rebuild its website in April 2025, after a reader survey: 62% said they couldn’t find what they were looking for.', shared: false, until: daysAgo(0, 1) },
  joined: [
    { text: 'Northwind asked three agencies to pitch for the relaunch in April 2025. Acme pitched on April 28, with Cara and Jon.' },
    { text: 'Acme won the relaunch on May 12, 2025, and design started in June with a workshop in Bergen.' },
  ],
  earlier: [],
};

/** A page with a little of everything: an update only Ana sees, a correction, sources and Markdown. */
export const samplePage: PageData = {
  id: '7d1c2a40-0000-4000-8000-000000000001',
  title: 'Website relaunch',
  type: 'project',
  shared: true,
  updatedAt: daysAgo(0, 5),
  gathers: 3,
  collections: [{ id: '7d1c2a40-0000-4000-8000-000000000010', title: '2026 renewal', shared: true }, { id: '7d1c2a40-0000-4000-8000-000000000011', title: 'Things to raise with Gunnar', shared: false }],
  mentionedOn: [{ id: '7d1c2a40-0000-4000-8000-000000000005', title: 'Steering group, October 9' }],
  space: { id: 'northwind', name: 'Northwind', personal: false, private: false, people: 4, above: false },
  items: [
    {
      id: 'item-1', text: 'Northwind’s public website is being rebuilt with a new design system and a **booking flow**, so customers can book service appointments online. Acme designs and builds it; Northwind’s own team writes the content.',
      shared: true, by: { name: 'Cara Lund', you: false }, agent: 'Claude', writtenAt: daysAgo(30),
      sources: [{ id: 'source-1', reference: 'Kickoff deck, September 2', excerpt: 'Goal: customers book service appointments online. Acme: design and build. Northwind: content.' }],
      replaced: null, earlier: [],
    },
    {
      id: 'item-2', text: 'The launch is planned for **November 20**.',
      shared: false, by: { name: 'Ana Berg', you: true }, agent: null, writtenAt: daysAgo(0, 5),
      sources: [{ id: 'source-2', reference: 'Call with Gunnar, October 16', excerpt: 'Gunnar wants another week for content. New launch date November 20, but he hasn’t told his team yet.' }],
      replaced: { text: 'The launch is planned for **November 14**.', shared: true, until: daysAgo(0, 5) }, earlier: [],
    },
    {
      id: 'item-3', text: 'Status: design is signed off and development is under way.',
      shared: true, by: { name: 'Gunnar Holm', you: false }, agent: null, writtenAt: daysAgo(4),
      sources: [], replaced: null,
      earlier: [{ text: 'Status: design is waiting for sign-off.', by: { name: 'Gunnar Holm', you: false }, agent: null, writtenAt: daysAgo(20), until: daysAgo(4) }],
    },
    {
      id: 'item-4', text: '## Who does what\n\n- **Gunnar Holm** leads the project at Northwind. See [Gunnar Holm](page:7d1c2a40-0000-4000-8000-000000000002).\n- Cara Lund runs design at Acme.\n- Jon Dahl builds the booking flow.',
      shared: true, by: { name: 'Cara Lund', you: false }, agent: null, writtenAt: daysAgo(12),
      sources: [], replaced: null, earlier: [],
    },
    {
      id: 'item-5', text: 'Gunnar wants a call before anything about scope goes in writing.',
      shared: false, by: { name: 'Ana Berg', you: true }, agent: 'Claude', writtenAt: daysAgo(2),
      sources: [{ id: 'source-3', reference: 'Teams chat with Gunnar', excerpt: 'Can we talk before you send anything on scope? I’d rather not have it in writing yet.' }],
      replaced: null, earlier: [],
    },
    {
      id: 'item-6', text: '## Before the steering group\n\nAsk Gunnar whether the booking texts can wait until after the launch. Bring the budget for the second phase, and the hosting quote.',
      shared: false, by: { name: 'Ana Berg', you: true }, agent: null, editAgent: 'Claude', writtenAt: daysAgo(0, 2),
      sources: [], replaced: null,
      earlier: [
        { text: '## Before the steering group\n\nAsk Gunnar about the booking texts.', by: { name: 'Ana Berg', you: true }, agent: null, writtenAt: daysAgo(9), until: daysAgo(6) },
        { text: '## Before the steering group\n\nAsk Gunnar whether the booking texts can wait until after the launch. Bring the budget for the second phase.', by: { name: 'Ana Berg', you: true }, agent: null, writtenAt: daysAgo(6), until: daysAgo(0, 2) },
      ],
    },
  ],
};

/** Northwind's sources, as Ana sees them, with two documents of her own and one she removed. */
export const sampleSources: SourcesData = {
  total: 12_400,
  all: 12_400,
  documents: 2,
  removed: [{ id: 'document-3', name: 'Old minutes.txt', bytes: 4_210, createdAt: daysAgo(30), agent: null, removedAt: daysAgo(2) }],
  sources: [
    { id: 'document-1', reference: null, excerpt: 'WEBVTT', createdAt: daysAgo(0, 2), onlyYou: true, readFrom: null, pages: 1, name: '2026-11-03 Steering group.vtt', bytes: 84_211 },
    { id: 'document-2', reference: null, excerpt: 'Interview', createdAt: daysAgo(6), onlyYou: true, readFrom: null, pages: 0, name: 'Interview with Marte.md', bytes: 12_800 },
    { id: 'source-2', reference: 'Call with Gunnar, October 16', excerpt: 'Gunnar wants another week for content. New launch date November 20, but he hasn’t told his team yet.', createdAt: daysAgo(0, 5), onlyYou: true, readFrom: null, pages: 1 },
    { id: 'source-4', reference: 'Steering group notes, October 9', excerpt: 'Design is signed off. Content is late, and Northwind’s team asks for help with the booking texts.', createdAt: daysAgo(11), onlyYou: false, readFrom: null, pages: 0 },
    { id: 'source-1', reference: 'Kickoff deck, September 2', excerpt: 'Goal: customers book service appointments online. Acme: design and build. Northwind: content.', createdAt: daysAgo(48), onlyYou: false, pages: 2, readFrom: null },
  ],
};

/** A source a page rests on, with an item only Ana sees using it too. */
export const sampleSource: SourceData = {
  id: 'source-1',
  reference: 'Kickoff deck, September 2',
  excerpt: 'Goal: customers book service appointments online.\nAcme: design and build.\nNorthwind: content, and the booking texts.',
  shared: true,
  keptAt: daysAgo(48),
  by: { name: 'Cara Lund', you: false },
  agent: 'Claude',
  readIn: null,
  readFrom: null,
  space: { id: 'northwind', name: 'Northwind', personal: false, private: false },
  pages: [
    { id: samplePage.id, title: 'Website relaunch', items: [{ id: 'item-1', text: samplePage.items[0].text, shared: true }] },
    { id: '7d1c2a40-0000-4000-8000-000000000003', title: 'Pricing thoughts before the renewal', items: [{ id: 'item-9', text: 'The booking flow is the part they care most about, so it carries the price.', shared: false }] },
  ],
};

/** A transcript Ana keeps whole in Northwind, its fourth part of nine, a newer version of the one before. */
export const sampleDocument: SourceData = {
  id: 'document-1',
  reference: null,
  excerpt: 'WEBVTT',
  name: '2026-11-03 Steering group.vtt',
  shared: false,
  keptAt: daysAgo(0, 2),
  by: { name: 'Ana Berg', you: true },
  agent: 'Claude',
  readIn: null,
  readFrom: null,
  space: { id: 'northwind', name: 'Northwind', personal: false, private: false },
  pages: [{ id: samplePage.id, title: 'Website relaunch', items: [{ id: 'item-7', text: 'The launch may slip a week: Gunnar wants more time for content.', shared: false }] }],
  document: {
    name: '2026-11-03 Steering group.vtt',
    bytes: 84_211,
    length: 84_211,
    current: true,
    removedAt: null,
    keptFrom: null,
    part: {
      index: 3,
      count: 9,
      from: 29_480,
      to: 39_402,
      previous: 19_610,
      next: 39_402,
      text: [
        '00:31:02.000 --> 00:31:09.000',
        'Kari: So the design is signed off, and the developers start on Monday.',
        '',
        '00:31:10.000 --> 00:31:21.000',
        'Gunnar: I want another week for content. The texts for the booking flow are late, and Marte is away until Thursday.',
        '',
        '00:31:22.000 --> 00:31:30.000',
        'Ola: Then we move the launch to November 20, and tell the users in the weekly update.',
      ].join('\n'),
    },
    versions: [
      { id: 'document-0', name: '2026-11-03 Steering group.vtt', bytes: 80_102, createdAt: daysAgo(1), agent: 'Claude', removedAt: null, current: false, here: false },
      { id: 'document-1', name: '2026-11-03 Steering group.vtt', bytes: 84_211, createdAt: daysAgo(0, 2), agent: 'Claude', removedAt: null, current: true, here: true },
    ],
  },
  passage: null,
};

/** What Ana's assistant kept from the transcript, citing where Gunnar asked for another week. */
export const samplePassage: SourceData = {
  id: 'passage-1',
  reference: 'source:7d1c2a40-0000-4000-8000-0000000000d1#29480',
  excerpt: 'Document: 2026-11-03 Steering group.vtt\n\n00:31:10.000 --> 00:31:21.000 Gunnar: I want another week for content. The texts for the booking flow are late, and Marte is away until Thursday.',
  shared: false,
  keptAt: daysAgo(0, 1),
  by: { name: 'Ana Berg', you: true },
  agent: 'Claude',
  readIn: null,
  readFrom: null,
  space: { id: 'northwind', name: 'Northwind', personal: false, private: false },
  pages: [{ id: samplePage.id, title: 'Website relaunch', items: [{ id: 'item-7', text: 'The launch may slip a week: Gunnar wants more time for content.', shared: false }] }],
  passage: { id: 'document-1', name: '2026-11-03 Steering group.vtt', at: 29_480, removed: false },
  passageOf: '7d1c2a40-0000-4000-8000-0000000000d1',
};

/** What Ana's assistant kept from Cara's message in the launch channel, which Homing read in Ana's chat. */
export const sampleMessage: SourceData = {
  id: 'message-1',
  reference: 'slack:7d1c2a40-0000-4000-8000-0000000000c1:C07A1B2C3/1796389320.000100',
  excerpt: 'From: "Cara Lund"\nDate: 2026-12-04 14:02 UTC\nIn the private channel: "acme-launch"\n\nReview moved to 19 December. @Ben Moe can’t make the 12th, and the test plan isn’t done.',
  shared: false,
  keptAt: daysAgo(0, 1),
  by: { name: 'Ana Berg', you: true },
  agent: 'Claude',
  readIn: 'acme.slack.com',
  readFrom: 'chat',
  space: { id: 'northwind', name: 'Northwind', personal: false, private: false },
  pages: [{ id: samplePage.id, title: 'Website relaunch', items: [{ id: 'item-8', text: 'The review moved to 19 December, since Ben can’t make the 12th.', shared: false }] }],
};

/** What Ana's assistant kept from the B2 status card in the handbook, which Homing read in her repository. */
export const sampleFile: SourceData = {
  id: 'file-1',
  reference: 'github:7d1c2a40-0000-4000-8000-0000000000e1:status/B2.md@4f2a9c1e07b3d8a6f5e4c3b2a1908f7e6d5c4b3a#18',
  excerpt: 'Path: status/B2.md\nCommit: 4f2a9c1e07\n\nStatus: on track. Cara sends the test plan by 12 December, and the review moved to 19 December.',
  shared: false,
  keptAt: daysAgo(0, 1),
  by: { name: 'Ana Berg', you: true },
  agent: 'Claude',
  readIn: 'acme/handbook',
  readFrom: 'repository',
  space: { id: 'northwind', name: 'Northwind', personal: false, private: false },
  pages: [{ id: samplePage.id, title: 'Website relaunch', items: [{ id: 'item-10', text: 'Cara sends the B2 test plan by 12 December.', shared: false }] }],
};

/** The pages the sample collection gathers. */
export const sampleGathered: PagesData = {
  total: 3,
  all: 1180,
  types: [],
  pages: [
    { id: '7d1c2a40-0000-4000-8000-000000000004', type: 'decision', title: 'Launch moved to November 14', excerpt: 'Decided at the steering group: the launch moves two weeks, to November 14.', updatedAt: daysAgo(3), onlyYou: false, gathers: 0, gatheredShared: true },
    { id: '7d1c2a40-0000-4000-8000-000000000003', type: null, title: 'Pricing thoughts before the renewal', excerpt: 'They will push for a lower day rate.', updatedAt: daysAgo(1), onlyYou: true, gathers: 0, gatheredShared: false },
    { id: '7d1c2a40-0000-4000-8000-000000000005', type: 'meeting', title: 'Steering group, October 9', excerpt: '- Design is signed off\n- Content is late', updatedAt: daysAgo(11), onlyYou: false, gathers: 0, gatheredShared: true },
  ],
};

/** What a search for "launch" finds for Ana. */
export const sampleSearch: SearchData = {
  spaces: [{ id: 'website', name: 'Website', within: 'Acme' }],
  pages: [
    { id: samplePage.id, title: 'Website relaunch', type: 'project', text: 'The launch is planned for **November 20**.', onlyYou: true, superseded: false, updatesShared: true, space: { id: 'northwind', name: 'Northwind', within: 'Acme' } },
    { id: '7d1c2a40-0000-4000-8000-000000000004', title: 'Launch moved to November 14', type: 'decision', text: null, onlyYou: false, superseded: false, updatesShared: false, space: { id: 'northwind', name: 'Northwind', within: 'Acme' } },
  ],
  rules: [{ id: 'rule-1', text: 'Never announce a launch date before the client does.', kind: 'requirement', onlyYou: false, space: { id: 'acme', name: 'Acme', within: null } }],
  skills: [{ id: 'skill-1', name: 'launch-checklist', onlyYou: false, space: { id: 'acme', name: 'Acme', within: null } }],
  sources: [{ id: 'source-2', reference: 'Call with Gunnar, October 16', excerpt: 'New launch date November 20, but he hasn’t told his team yet.', readFrom: null, onlyYou: true, space: { id: 'northwind', name: 'Northwind', within: 'Acme' } }],
  documents: [{ id: 'document-1', name: '2026-11-03 Steering group.vtt', snippet: '… Ola: Then we move the launch to November 20, and tell the users in the weekly update. …', at: 31_102, space: { id: 'northwind', name: 'Northwind', within: 'Acme' } }],
  tasks: [
    { id: 't5', title: 'Book the venue for the launch', due: '2026-11-03', done: false, onlyYou: false, space: { id: 'northwind', name: 'Northwind', within: 'Acme' } },
    { id: 't6', title: 'Draft the launch plan', due: null, done: true, onlyYou: false, space: { id: 'northwind', name: 'Northwind', within: 'Acme' } },
  ],
};

/** What changed lately in Ana's spaces. */
export const sampleChanges: ChangeData[] = [
  { itemId: 'c1', pageId: '7d1c2a40-0000-4000-8000-000000000002', title: 'Gunnar Holm', text: 'Becomes CTO on November 1. Marte takes over day-to-day content questions.', kind: 'added', newPage: false, by: { name: 'Cara Lund', you: false }, agent: 'Claude', at: daysAgo(0, 3), onlyYou: false, space: { id: 'northwind', name: 'Northwind', within: 'Acme' } },
  { itemId: 'c2', pageId: '7d1c2a40-0000-4000-8000-000000000004', title: 'Launch moved to November 14', text: 'Decided at the steering group on October 9: the launch moves from November 1 to November 14, so the booking flow gets two more weeks of testing.', kind: 'added', newPage: true, by: { name: 'Ana Berg', you: true }, agent: 'Claude', at: daysAgo(1), onlyYou: false, space: { id: 'northwind', name: 'Northwind', within: 'Acme' } },
  { itemId: 'c3', pageId: '7d1c2a40-0000-4000-8000-000000000001', title: 'Website relaunch', text: 'The launch is planned for **November 20**.', kind: 'updated', newPage: false, by: { name: 'Ana Berg', you: true }, agent: null, at: daysAgo(1, 4), onlyYou: true, space: { id: 'northwind', name: 'Northwind', within: 'Acme' } },
  { itemId: 'c4', pageId: '7d1c2a40-0000-4000-8000-000000000006', title: 'Fjord Bank app', text: 'Version 3.2 goes to the App Store on October 28.', kind: 'corrected', newPage: false, by: { name: 'Tore Vik', you: false }, agent: null, at: daysAgo(4), onlyYou: false, space: { id: 'fjord', name: 'Fjord Bank', within: null } },
];

/** What changed with archived spaces and pages included: a late note in a finished project, and one on an archived page. */
export const sampleChangesWithArchived: ChangeData[] = [
  sampleChanges[0],
  { itemId: 'c6', pageId: '7d1c2a40-0000-4000-8000-000000000008', title: 'Old print vendor', text: 'Trykkeriet AS closed in 2026.', kind: 'added', newPage: false, by: { name: 'Cara Lund', you: false }, agent: null, at: daysAgo(0, 5), onlyYou: false, pageArchived: true, space: { id: 'acme', name: 'Acme', within: null } },
  { itemId: 'c5', pageId: '7d1c2a40-0000-4000-8000-000000000007', title: 'Wrap-up', text: 'Final invoice paid on October 12. Nothing left open.', kind: 'added', newPage: false, by: { name: 'Tore Vik', you: false }, agent: null, at: daysAgo(0, 6), onlyYou: false, space: { id: 'summer', name: 'Summer campaign', within: 'Acme', archived: true } },
  ...sampleChanges.slice(1),
];

/** Northwind at a glance, with Ana's own overview over the shared one. */
export const sampleOverview: OverviewData = {
  overview: [
    { id: 'o1', text: 'Northwind’s website relaunch is in testing. The launch moved to **November 20**, and Gunnar wants to talk before anything about scope goes in writing.', shared: false, by: { name: 'Ana Berg', you: true }, agent: 'Claude', writtenAt: daysAgo(0, 4), replacesShared: 'Northwind’s website relaunch is in testing. The launch is planned for November 14.' },
  ],
  active: samplePages.pages.slice(0, 4),
  pages: 1240,
  collections: samplePages.pages.filter((page) => page.gathers > 0),
  decisions: samplePages.pages.filter((page) => page.type === 'decision'),
  waiting: [{ id: 'w1', action: 'add rule', kind: 'requirement', text: 'Copy the CFO on every invoice to Northwind.', assistant: 'Claude', request: { by: 'Cara Lund', yours: false, sent: true } }],
  spaces: [{ id: 'website', name: 'Website', closed: false }, { id: 'app', name: 'Booking app', closed: true }],
};

/** A space Claude suggests on its own, for the person to change and create, or decline. */
export const suggestedSpace: ProposalData = {
  ...proposal,
  why: null,
  id: 'suggested-space',
  space: 'Personal',
  personal: true,
  action: 'space',
  text: null,
  shared: false,
  alreadyApplies: [],
  suggestion: {
    name: 'Home renovation',
    who: 'just me',
    in: null,
    closed: false,
    asked: false,
    why: 'You’ve been planning the kitchen and bathroom across several conversations. A space keeps the quotes, dates and decisions together.',
    places: [
      { id: 'personal', label: 'Your personal space', name: 'Personal', mine: true, personal: true },
      { id: 'kitchen', label: 'Kitchen, in your personal space', name: 'Kitchen', mine: true, personal: false },
      { id: 'acme', label: 'Acme', name: 'Acme', mine: false, personal: false },
      { id: 'northwind', label: 'Northwind, in Acme', name: 'Northwind', mine: false, personal: false },
    ],
    created: null,
  },
};

/** Claude proposes adding someone to Acme, by name. */
export const memberProposal: ProposalData = {
  ...proposal,
  why: null,
  id: 'member',
  action: 'members',
  text: null,
  alreadyApplies: [],
  member: { change: 'add', name: 'Cara Lund', email: 'cara@acme.example', found: true },
};

/** Claude proposes sharing something Ana learned from an email with everyone in Acme. */
export const publishProposal: ProposalData = {
  ...proposal,
  why: null,
  id: 'publish',
  action: 'publish',
  text: null,
  alreadyApplies: [],
  publication: {
    text: 'The launch moves to 14 November, in Oslo. Gunnar confirmed the venue on Friday.',
    page: 'Website launch',
    pageId: 'launch',
    hidden: [{ space: null, reference: 'Email from Gunnar, Re: launch' }],
    hiddenUnseen: 0,
    copy: true,
    sharesTitle: false,
    sharedText: null,
    current: true,
    why: 'Cara plans the launch too.',
    audience: { people: 5, above: false },
  },
};

/** Claude proposes sharing Ana's kitchen renovation with others, at her request. */
export const convertProposal: ProposalData = {
  ...proposal,
  why: null,
  id: 'convert',
  action: 'convert',
  space: 'Kitchen renovation',
  personal: false,
  within: 'your personal space',
  text: null,
  alreadyApplies: [],
  conversion: {
    rulesLeaving: [
      { kind: 'requirement', text: 'Get three quotes for anything over 50,000.', from: 'Berg family', elsewhere: true },
      { kind: 'preference', text: 'Keep answers short, with the most important point first.', from: 'Home' },
    ],
    skillsLeaving: [],
    places: [{ id: 'family', name: 'Berg family', label: 'Berg family', people: 4, above: false }],
    why: 'Jonas should see the quotes and the plan too.',
  },
};

/** Claude suggests archiving Acme's finished rebrand. */
export const archiveProposal: ProposalData = {
  ...proposal,
  why: null,
  id: 'archive',
  action: 'archive',
  space: 'Rebrand 2025',
  within: 'Acme',
  text: null,
  alreadyApplies: [],
  archive: { spaces: 2, private: false, archived: false, why: 'The new brand launched on 1 October, and nothing has happened there since.' },
};

/**
 * Claude proposes moving a client's space out of Clients into AI-transformasjon, a closer team: the
 * people there gain it, Cara loses it, and other rules apply.
 */
export const moveProposal: ProposalData = {
  ...proposal,
  why: null,
  id: 'move',
  spaceId: 'iben',
  action: 'move',
  space: 'Iben / Storheil Agency',
  within: 'Clients',
  text: null,
  alreadyApplies: [],
  move: {
    from: { name: 'Clients', path: 'Minus 1 › Clients' },
    into: { name: 'AI-transformasjon', path: 'Minus 1 › AI-transformasjon' },
    effects: {
      inside: 2,
      gain: [{ name: 'Jonas Berg' }, { name: 'Marte Lunde' }, { name: 'Tore Vik' }, { name: 'Ida Hansen' }, { name: 'Ola Nordmann' }, { name: 'Kari Dahl' }],
      lose: [{ name: 'Cara Lund' }],
      gainAbove: false,
      loseAbove: false,
      admins: [{ name: 'Jonas Berg' }],
      notAdmins: [],
      rulesStart: [
        { kind: 'requirement', text: 'Never paste client data into a model Homing doesn’t run.', from: 'AI-transformasjon', personal: false, included: null, shared: true },
        { kind: 'preference', text: 'Write workshop notes in Norwegian.', from: 'Standards', personal: false, included: 'AI-transformasjon', shared: true },
      ],
      rulesStop: [{ kind: 'preference', text: 'Log every client meeting in the CRM.', from: 'Clients', personal: false, included: null, shared: true }],
      skillsStart: [{ name: 'workshop-report', from: 'AI-transformasjon', included: null, shared: true }],
      skillsStop: [],
      archived: { now: false, after: false, with: null },
      modelOff: { now: false, after: false },
    },
    problem: null,
    shown: '{}',
    why: 'Iben is part of the AI programme now.',
  },
};

/** The same move once Jonas left AI-transformasjon, so it can only be declined. */
export const changedMoveProposal: ProposalData = {
  ...moveProposal,
  move: {
    ...moveProposal.move!,
    effects: { ...moveProposal.move!.effects, gain: moveProposal.move!.effects.gain.slice(1), admins: [] },
    problem: 'Since this was proposed, who gains access and who becomes or stops being an admin of it changed.',
  },
};

/** Claude suggests archiving a page others in Acme see, which waits for Ana. */
export const pageArchiveProposal: ProposalData = {
  ...proposal,
  why: null,
  id: 'page-archive',
  action: 'archive page',
  space: 'Acme',
  within: null,
  text: null,
  alreadyApplies: [],
  page: {
    id: '7d1c2a40-0000-4000-8000-000000000006',
    title: 'Old print vendor',
    archived: false,
    shared: true,
    stands: true,
    shown: 'Old print vendor\n',
    asked: false,
    why: 'Trykkeriet AS closed in 2026, and the brochures moved to Grafisk Hus.',
  },
};

/** Claude proposes sharing one of Ana's tasks with everyone in Acme. */
export const taskProposal: ProposalData = {
  ...proposal,
  why: null,
  id: 'task',
  action: 'task',
  text: null,
  alreadyApplies: [],
  task: {
    title: 'Book the venue for the launch',
    description: 'Two options: Hotel Bristol or the Opera foyer.',
    due: '2026-11-03',
    done: false,
    shared: false,
    shown: 'Book the venue for the launch\n2026-11-03\nTwo options: Hotel Bristol or the Opera foyer.',
    why: 'Cara can pick it up if I don’t get to it.',
    audience: { people: 5, above: false },
  },
};

/**
 * The kitchen story: Ana asked Claude to set up the kitchen renovation, put what they know in it
 * and add Jonas. The space is hers alone so far, so Claude created it at once and kept what it knew
 * there; the rest waits for her as one plan.
 */
export const planProposal: ProposalData = {
  ...proposal,
  why: null,
  id: 'plan',
  action: 'plan',
  space: 'Kitchen renovation',
  text: null,
  alreadyApplies: [{ kind: 'preference', text: 'Write in Norwegian.', from: 'your personal space' }],
  plan: {
    create: null,
    space: 'Kitchen renovation',
    spaceId: 'kitchen',
    steps: [
      {
        action: 'publish',
        publication: {
          text: 'Byggmester AS quoted NOK 180,000 for the whole kitchen, including demolition.',
          page: 'Contractor quotes',
          pageId: 'quotes',
          hidden: [{ space: null, reference: 'Email from Byggmester AS, 3 October' }],
          hiddenUnseen: 0,
          copy: true,
          sharesTitle: true,
          sharedText: null,
          current: true,
          why: null,
          audience: null,
        },
        item: { text: 'Byggmester AS quoted NOK 180,000 for the whole kitchen, including demolition.', page: 'Contractor quotes', pageId: 'quotes' },
        task: null,
        member: null,
        rule: null,
        problem: null,
      },
      {
        action: 'publish',
        publication: {
          text: 'Demolition starts 2 November, and the new kitchen is in by 20 December.',
          page: 'Timeline',
          pageId: 'timeline',
          hidden: [],
          hiddenUnseen: 0,
          copy: false,
          sharesTitle: true,
          sharedText: null,
          current: true,
          why: null,
          audience: null,
        },
        item: { text: 'Demolition starts 2 November, and the new kitchen is in by 20 December.', page: 'Timeline', pageId: 'timeline' },
        task: null,
        member: null,
        rule: null,
        problem: null,
      },
      { action: 'task', publication: null, item: null, task: { title: 'Order the tiles', description: null, due: '2026-11-10' }, member: null, rule: null, problem: null },
      { action: 'members', publication: null, item: null, task: null, member: { change: 'add', name: 'Jonas Holm', email: null, found: true, inSpace: false, through: null }, rule: null, problem: null },
      { action: 'add', publication: null, item: null, task: null, member: null, rule: { kind: 'requirement', text: 'Get every quote in writing.', now: null, shared: true, onlyHere: false }, problem: null },
    ],
    audience: { people: 1, above: false, adding: ['Jonas Holm'] },
    sees: { pages: 2, archived: 0, tasks: 1, rules: 1, included: [{ from: 'Home', rules: 1 }], elsewhere: true, spaces: 0 },
    why: 'Jonas is helping with the kitchen.',
    shown: '[]',
  },
};

/** A plan that creates a space everyone in Home would see, with a rule and Jonas in it. */
export const newSpacePlanProposal: ProposalData = {
  ...planProposal,
  id: 'plan-new',
  space: 'Home',
  alreadyApplies: [],
  plan: {
    ...planProposal.plan!,
    create: { name: 'Kitchen', in: 'Home', people: 3, above: false, problem: null },
    space: 'Kitchen',
    spaceId: null,
    steps: [planProposal.plan!.steps[4], planProposal.plan!.steps[3]],
    audience: { people: 3, above: false, adding: ['Jonas Holm'] },
    sees: { pages: 0, archived: 0, tasks: 0, rules: 2, spaces: 0 },
    why: null,
  },
};

/** The kitchen plan after Ana shared the quote herself, so it can't be approved as it is. */
export const blockedPlanProposal: ProposalData = {
  ...planProposal,
  id: 'plan-blocked',
  plan: {
    ...planProposal.plan!,
    steps: [{ ...planProposal.plan!.steps[0], publication: null, problem: 'It’s shared already.' }, ...planProposal.plan!.steps.slice(1)],
  },
};

/** A space's tasks: Ana's own and the space's, open and done lately. */
export const sampleTasks = {
  open: [
    { id: 't1', title: 'Send Gunnar the revised budget', description: null, due: '2026-10-17', shared: true, assignee: { id: 'ana', name: 'Ana Berg', you: true }, done: null, agent: null },
    { id: 't2', title: 'Book the venue for the launch', description: 'Two options: Hotel Bristol or the Opera foyer.', due: '2026-11-03', shared: true, assignee: { id: 'cara', name: 'Cara Lund', you: false }, done: null, by: { name: 'Cara Lund', you: false }, agent: 'Claude' },
    { id: 't3', title: 'Follow up with Jon about the contract', description: null, due: null, shared: false, assignee: null, done: null, by: { name: 'Ana Berg', you: true }, agent: 'Claude' },
  ],
  done: [{ id: 't4', title: 'Draft the launch plan', description: null, due: '2026-10-10', shared: true, assignee: null, done: { at: '2026-10-12T10:00:00+02:00', by: { name: 'Cara Lund', you: false } }, agent: null }],
};

// Claude wrote Ana a reply to Gunnar, copied to Cara, for her to send from her work mailbox.
export const sendProposal: ProposalData = {
  id: 'send-1',
  assistant: 'Claude',
  spaceId: 'acme',
  space: 'Acme',
  personal: false,
  within: null,
  action: 'send',
  kind: 'preference',
  text: null,
  rule: null,
  shared: false,
  onlyHere: false,
  state: 'open',
  alreadyApplies: [],
  send: {
    what: 'email',
    kind: 'reply all',
    from: 'ana.berg@acme.no',
    personal: false,
    to: [{ name: 'Gunnar Lie', address: 'gunnar@northwind.no', outside: true }],
    cc: [{ name: 'Cara Lund', address: 'cara.lund@acme.no', outside: false }, { name: 'ben@beta.no', address: 'ben@beta.no', outside: true }],
    bcc: [],
    subject: 'RE: Northwind budget 2027',
    text: 'Hi Gunnar,\n\nFriday works for us. We’ll keep the budget at NOK 2 million unless the board says otherwise.\n\nBest,\nAna',
    quoting: { from: { name: 'Gunnar Lie', address: 'gunnar@northwind.no' }, at: '2026-12-01T09:00:00Z', subject: 'Northwind budget 2027' },
    attachments: [],
    link: 'https://outlook.office365.com/owa/?ItemID=sample',
    outcome: null,
    endedAt: null,
    problem: null,
    shown: 'CQAAAB',
    draft: null,
  },
};

const sampleEmail = sendProposal.send as EmailSendData;

// A new email with what Homing lays out: bold words, a list and a table, as its draft has them.
const run = (text: string, bold?: true) => ({ text, ...(bold && { bold }) });
export const laidOutSendProposal: ProposalData = {
  ...sendProposal,
  id: 'send-laid-out',
  send: {
    ...sampleEmail,
    kind: 'new',
    cc: [],
    subject: 'Prices for December',
    quoting: null,
    text: 'Hi Gunnar,\n\nHere are the **prices** you asked for.\n\n- Diesel follows the index, with the winter premium from November 1\n- HVO has no CO2 tax\n\n| Product | Index | Premium | Total, kr/l |\n|---|--:|--:|--:|\n| HVO | 6,12 | 5,52 | 15,35 |\n| Diesel | 6,12 | 0,34 | 15,31 |\n| **Gasoline 95** | 5,80 | | **15,55** |\n\nBest regards\n\nAna Berg\nAcme AS',
    blocks: [
      { line: [run('Hi Gunnar,')] },
      { line: [] },
      { line: [run('Here are the '), run('prices', true), run(' you asked for.')] },
      { line: [] },
      { list: { ordered: false, start: 1, items: [{ runs: [run('Diesel follows the index, with the winter premium from November 1')] }, { runs: [run('HVO has no CO2 tax')] }] } },
      { line: [] },
      {
        table: {
          head: [[run('Product')], [run('Index')], [run('Premium')], [run('Total, kr/l')]],
          align: [null, 'right', 'right', 'right'],
          rows: [
            [[run('HVO')], [run('6,12')], [run('5,52')], [run('15,35')]],
            [[run('Diesel')], [run('6,12')], [run('0,34')], [run('15,31')]],
            [[run('Gasoline 95', true)], [run('5,80')], [], [run('15,55', true)]],
          ],
        },
      },
      { line: [] },
      { line: [run('Best regards')] },
      { line: [] },
      { line: [run('Ana Berg')] },
      { line: [run('Acme AS')] },
    ],
  } as EmailSendData,
};

// The same, once Ana changed it in Outlook, which made it hers, once she sent it from Outlook herself, and once she sent it here.
export const changedSendProposal: ProposalData = { ...sendProposal, state: 'taken over', send: { ...sampleEmail, draft: 'kept' } };
export const sentFromOutlookProposal: ProposalData = { ...sendProposal, state: 'taken over', send: { ...sampleEmail, draft: 'sent' } };
export const sentProposal: ProposalData = { ...sendProposal, state: 'approved', send: { ...sampleEmail, outcome: 'sent', endedAt: '2026-12-07T14:02:00+01:00' } };

// Claude wrote Ana a reply to the kitchen fitter from her personal Gmail, where everyone else is outside; and how it ends in Gmail's
// words: changed there, which made it hers, gone from Drafts there, sent or deleted, and not sent, which deletes its draft for good.
const sampleGmail: EmailSendData = {
  ...sampleEmail,
  kind: 'reply',
  from: 'ana.berg@gmail.com',
  personal: true,
  to: [{ name: 'Ola Nordmann', address: 'ola@kjokkenhuset.no', outside: true }],
  cc: [],
  subject: 'Re: Quote for the kitchen',
  text: 'Hi Ola,\n\nThanks, the quote looks good. Can you start on January 11?\n\nBest,\nAna',
  quoting: { from: { name: 'Ola Nordmann', address: 'ola@kjokkenhuset.no' }, at: '2026-12-02T08:30:00Z', subject: 'Quote for the kitchen' },
  link: 'https://mail.google.com/mail/?authuser=ana.berg@gmail.com#drafts',
  app: 'Gmail',
  shown: 'r-5367958493047234561',
};
export const gmailSendProposal: ProposalData = { ...sendProposal, id: 'send-gmail', spaceId: 'kitchen', space: 'Kitchen renovation', within: 'your personal space', send: sampleGmail };
export const changedGmailProposal: ProposalData = { ...gmailSendProposal, state: 'taken over', send: { ...sampleGmail, draft: 'kept' } };
export const goneGmailProposal: ProposalData = { ...gmailSendProposal, state: 'taken over', send: { ...sampleGmail, draft: 'gone' } };
export const declinedGmailProposal: ProposalData = { ...gmailSendProposal, state: 'rejected', send: { ...sampleGmail, draft: 'discarded' } };
// Claude wrote a reply to Cara's message in acme-launch for Ana to send in Slack; one in the channel itself; and how sending each ended.
const sampleSlackSend: MessageSendData = {
  what: 'message',
  from: 'acme.slack.com',
  personal: false,
  link: null,
  app: 'Slack',
  where: { sort: 'channel', name: 'acme-launch', private: true, shared: true },
  people: 38,
  answers: { by: { name: 'Cara Lund', address: null }, at: '2026-12-04T13:02:00Z', edited: true, reply: false, text: 'Review moved to 19 December. Ben can’t make the 12th, and the test plan isn’t done, so I’ve asked QA to …' },
  goes: 'under it',
  person: null,
  text: 'Thanks Cara, the 19th works for me. I’ll move the room booking, and *I’ll* tell Gunnar it’s a week later.',
  outcome: null,
  endedAt: null,
  problem: null,
  shown: 'c0ffee12',
  draft: null,
};
// A day after it was proposed, which is tomorrow at 2:10 PM wherever the sample is looked at.
const tomorrowAt = new Date();
tomorrowAt.setDate(tomorrowAt.getDate() + 1);
tomorrowAt.setHours(14, 10, 0, 0);
export const messageProposal: ProposalData = { ...sendProposal, id: 'send-message', expiresAt: tomorrowAt.toISOString(), send: sampleSlackSend };
// The same, while Ben and Cara wrote in the thread since; once it ended because Ana wrote there herself, or Cara changed her message; and once it expired.
export const sinceMessageProposal: ProposalData = { ...messageProposal, send: { ...sampleSlackSend, since: { count: 2, more: false, latest: { by: { name: 'Ben Moe', address: null }, at: '2026-12-04T13:32:00Z' } } } };
export const answeredMessageProposal: ProposalData = { ...messageProposal, state: 'taken over', send: { ...sampleSlackSend, draft: 'sent' } };
export const changedMessageProposal: ProposalData = { ...messageProposal, state: 'taken over', send: { ...sampleSlackSend, draft: 'kept' } };
export const expiredMessageProposal: ProposalData = { ...messageProposal, state: 'expired' };
export const channelMessageProposal: ProposalData = {
  ...messageProposal,
  send: { ...sampleSlackSend, where: { sort: 'channel', name: 'design-reviews', private: false, shared: false }, people: 12, answers: null, goes: 'conversation', text: 'Design review for the Northwind site moves to Thursday 19 December, 10:00.\n\nSame room, same agenda.' },
};
// Claude wrote Ben a message, in the first conversation Ana has with him in Slack.
export const directMessageProposal: ProposalData = {
  ...messageProposal,
  id: 'send-direct-message',
  send: {
    ...sampleSlackSend,
    where: { sort: 'direct message', people: [{ name: 'Ben', address: null }] },
    people: 2,
    answers: null,
    goes: 'conversation',
    person: { name: 'Ben', full: 'Ben Moe', title: 'Product designer', external: false, starts: true },
    text: 'Hi Ben, the Northwind design review moved to Thursday 19 December, 10:00. Could you bring the new checkout flow?',
  },
};
export const sentMessageProposal: ProposalData = { ...messageProposal, state: 'approved', send: { ...sampleSlackSend, outcome: 'sent', endedAt: '2026-12-04T14:10:00+01:00' } };
// Claude wrote a new one for the same thread, which replaced this one.
export const replacedMessageProposal: ProposalData = { ...messageProposal, state: 'withdrawn', withdrawnBy: 'Claude', send: { ...sampleSlackSend, replaced: '7d1c9a52-3e8b-4f06-9b2a-5c4e8f1d0a63' } };

/** Why a message's text Ana changed on the sample can't go, as Homing says it: hidden characters, or longer than one message. */
export function sampleTextRefused(text: string): string | undefined {
  if (!text.trim()) return 'There’s nothing to send: the text is empty. Nothing was sent.';
  if (/[\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/.test(text)) return 'The text has characters that hide or turn text around, so it could say something other than what you see. Type it again without them. Nothing was sent.';
  if (text.replace(/[&<>]/g, '&amp;').length > 4000) return 'The text is longer than one message: at most 4,000 characters, where &, < and > count as several. Make it shorter. Nothing was sent.';
  return undefined;
}
export const refusedMessageProposal: ProposalData = { ...messageProposal, state: 'approved', send: { ...sampleSlackSend, outcome: 'refused', endedAt: '2026-12-04T14:10:00+01:00', problem: 'the thread is locked' } };
export const unclearMessageProposal: ProposalData = { ...messageProposal, state: 'approved', send: { ...sampleSlackSend, outcome: 'unknown', endedAt: '2026-12-04T14:10:00+01:00' } };

// Claude asks to run save_issue in Ana's Linear, which changes something there and which she hasn't allowed.
export const runProposal: ProposalData = {
  id: 'run-1',
  assistant: 'Claude',
  spaceId: 'acme',
  space: 'Acme',
  personal: false,
  within: null,
  action: 'run',
  kind: 'preference',
  text: null,
  rule: null,
  shared: false,
  onlyHere: false,
  state: 'open',
  alreadyApplies: [],
  run: {
    tool: 'save_issue',
    service: 'Acme’s Linear',
    onlyReads: false,
    said: 'Create or update an issue in a team, with its title, description, labels and who it’s for',
    arguments: {
      team: 'WEB',
      title: 'Book the design review with Cara',
      description: 'Cara has Thursday and Friday afternoon free.\n\nAsk Gunnar which suits Northwind better, then send the invitation.',
      labels: ['review', 'Q1'],
      priority: 2,
      assignee: { email: 'ana.berg@acme.no' },
    },
    removed: false,
    allowed: false,
    outcome: null,
    endedAt: null,
    result: null,
    shown: '5d2c1e0b4a3f9e8d7c6b5a4f3e2d1c0b9a8f7e6d5c4b3a291807f6e5d4c3b2a1',
  },
};

const sampleRun = runProposal.run as RunData;

// One its server marks as only reading, which she hasn't allowed; the call once she ran it, and allowed it from then on; declined; and one whose server changed it since.
export const readsRunProposal: ProposalData = {
  ...runProposal,
  id: 'run-2',
  run: { ...sampleRun, tool: 'get_issue', onlyReads: true, said: 'Retrieve an issue by its identifier, with its status, assignee and due date', arguments: { id: 'WEB-41' } },
};
export const ranProposal: ProposalData = { ...runProposal, state: 'approved', run: { ...sampleRun, outcome: 'sent', endedAt: '2026-12-14T10:12:00+01:00', allowed: true } };
export const declinedRunProposal: ProposalData = { ...runProposal, state: 'rejected' };
export const changedRunProposal: ProposalData = { ...runProposal, run: { ...sampleRun, result: 'Its server changed save_issue since this was shown, so Homing won’t run it.' } };

// A call whose arguments hold a list of groups, as sending a document to be signed does.
export const nestedRunProposal: ProposalData = {
  ...runProposal,
  id: 'run-nested',
  run: {
    ...sampleRun,
    tool: 'send_document_for_signing',
    service: 'Acme’s portal',
    said: 'Sends a document’s current version to be signed with BankID, as “Send for signing” on its page does.',
    arguments: {
      signers: [
        { name: 'Gunnar Lie', email: 'gunnar@northwind.no', party: 'counterparty' },
        { name: 'Ana Berg', email: 'ana.berg@acme.no', party: 'acme', employeeId: 3 },
      ],
      documentId: 30,
      remind: { after: 3, times: 2, copy: ['cara.lund@acme.no'] },
      confirmed: false,
    },
  },
};

export const forwardProposal: ProposalData = {
  ...sendProposal,
  send: { ...sampleEmail, kind: 'forward', to: [{ name: 'ben@beta.no', address: 'ben@beta.no', outside: true }], cc: [], subject: 'FW: Northwind budget 2027', text: 'For your review.', attachments: [{ name: 'Budget 2027.xlsx', inline: false }, { name: null, inline: true }, { name: null, inline: true }] },
};

// What Homing did with Ana's mailbox and calendar lately, the 20 it keeps: Claude filed, flagged and wrote for her, and she sent what she approved.
const inOutlook = 'https://outlook.office365.com/owa/?ItemID=sample';
const mailboxDone: DoneData[] = [
  { operation: 'discard', agent: 'Claude', at: '2026-12-07T14:20:00+01:00', link: inOutlook },
  { operation: 'send', agent: 'Claude', at: '2026-12-07T14:02:00+01:00', link: null },
  { operation: 'mail.reply', agent: 'Claude', at: '2026-12-07T13:58:00+01:00', link: inOutlook },
  { operation: 'mail.mark', agent: 'Claude', at: '2026-12-07T13:51:00+01:00', link: inOutlook },
  { operation: 'mail.move', agent: 'Claude', at: '2026-12-07T13:50:00+01:00', link: inOutlook },
  { operation: 'mail.move', agent: 'Claude', at: '2026-12-07T13:49:00+01:00', link: inOutlook },
  { operation: 'send', agent: 'Claude', at: '2026-12-06T16:31:00+01:00', link: null },
  { operation: 'mail.forward', agent: 'Claude', at: '2026-12-06T16:24:00+01:00', link: inOutlook },
  { operation: 'mail.reply', agent: 'Claude', at: '2026-12-06T11:12:00+01:00', link: inOutlook },
  { operation: 'mail.mark', agent: 'Claude', at: '2026-12-06T09:05:00+01:00', link: inOutlook },
  { operation: 'mail.move', agent: 'Claude', at: '2026-12-06T09:04:00+01:00', link: inOutlook },
  { operation: 'mail.move', agent: 'Claude', at: '2026-12-06T09:04:00+01:00', link: inOutlook },
  { operation: 'discard', agent: 'Claude', at: '2026-12-05T17:40:00+01:00', link: inOutlook },
  { operation: 'mail.send', agent: 'Claude', at: '2026-12-05T15:18:00+01:00', link: inOutlook },
  { operation: 'send', agent: 'Claude Code', at: '2026-12-05T10:47:00+01:00', link: null },
  { operation: 'mail.reply', agent: 'Claude Code', at: '2026-12-05T10:41:00+01:00', link: inOutlook },
  { operation: 'mail.mark', agent: 'Claude', at: '2026-12-04T14:22:00+01:00', link: inOutlook },
  { operation: 'mail.move', agent: 'Claude', at: '2026-12-04T14:21:00+01:00', link: inOutlook },
  { operation: 'mail.reply', agent: 'Claude', at: '2026-12-04T08:56:00+01:00', link: inOutlook },
  { operation: 'mail.move', agent: 'Claude', at: '2026-12-03T19:30:00+01:00', link: inOutlook },
];
const calendarDone: DoneData[] = [
  { operation: 'send', agent: 'Claude', at: '2026-12-07T15:10:00+01:00', link: 'https://outlook.office365.com/calendar/item/sample' },
  { operation: 'calendar.respond', agent: 'Claude', at: '2026-12-07T15:02:00+01:00', link: 'https://outlook.office365.com/calendar/item/sample' },
  { operation: 'calendar.create', agent: 'Claude', at: '2026-12-07T14:40:00+01:00', link: 'https://outlook.office365.com/calendar/item/sample' },
];

// What Homing did with Ana's personal Gmail and its calendar lately: a draft not sent is deleted, so it opens nowhere.
const inGmail = 'https://mail.google.com/mail/?authuser=ana.berg@gmail.com#all/18c4f2a9b7e3d150';
const gmailDone: DoneData[] = [
  { operation: 'discard', agent: 'Claude', at: '2026-12-09T18:20:00+01:00', link: null },
  { operation: 'send', agent: 'Claude', at: '2026-12-09T18:02:00+01:00', link: inGmail },
  { operation: 'mail.reply', agent: 'Claude', at: '2026-12-09T17:58:00+01:00', link: 'https://mail.google.com/mail/?authuser=ana.berg@gmail.com#drafts' },
  { operation: 'mail.mark', agent: 'Claude', at: '2026-12-09T17:51:00+01:00', link: inGmail },
  { operation: 'mail.move', agent: 'Claude', at: '2026-12-09T17:50:00+01:00', link: inGmail },
];
const googleCalendarDone: DoneData[] = [
  { operation: 'send', agent: 'Claude', at: '2026-12-09T19:10:00+01:00', link: 'https://www.google.com/calendar/event?eid=sample' },
  { operation: 'calendar.create', agent: 'Claude', at: '2026-12-09T18:40:00+01:00', link: 'https://www.google.com/calendar/event?eid=sample' },
];

// Claude proposed a Teams meeting with Ben, outside Acme, and Cara, for Ana to send from her calendar.
const sampleInvitation: EventSendData = {
  what: 'invitation',
  from: 'ana.berg@acme.no',
  personal: false,
  subject: 'Workshop planning',
  start: '2027-01-12T09:00:00Z',
  end: '2027-01-12T10:00:00Z',
  allDay: false,
  days: null,
  zone: 'Europe/Oslo',
  where: 'Meeting room 4',
  teams: true,
  organizer: { name: null, address: 'ana.berg@acme.no', outside: false },
  attendees: [{ name: null, address: 'ben@beta.no', outside: true }, { name: null, address: 'cara.lund@acme.no', outside: false }],
  optional: [{ name: null, address: 'gunnar@northwind.no', outside: true }],
  removed: [],
  rooms: [],
  text: 'Hi both,\n\nLet’s plan the January workshop: agenda, who presents, and the room.\n\nAna',
  changes: [],
  answer: null,
  link: null,
  outcome: null,
  endedAt: null,
  problem: null,
  shown: 'f3a1c2d4',
};
export const invitationProposal: ProposalData = { ...sendProposal, id: 'send-2', send: sampleInvitation };
export const passedInvitationProposal: ProposalData = { ...invitationProposal, send: { ...sampleInvitation, problem: 'Its start passed before you approved it, so Homing didn’t make it, and nobody was invited.' } };
export const sentInvitationProposal: ProposalData = { ...invitationProposal, state: 'approved', send: { ...sampleInvitation, outcome: 'sent', endedAt: '2026-12-07T15:10:00+01:00' } };
export const declineProposal: ProposalData = {
  ...sendProposal,
  id: 'send-3',
  send: {
    ...sampleInvitation,
    what: 'answer',
    subject: 'Northwind budget review',
    start: '2027-01-05T10:00:00Z',
    end: '2027-01-05T11:00:00Z',
    where: 'Northwind, floor 3',
    teams: false,
    organizer: { name: 'Gunnar Lie', address: 'gunnar@northwind.no', outside: true },
    attendees: [],
    optional: [],
    text: 'Sorry Gunnar, I’m away that week. Cara will join for Acme.',
    answer: 'decline',
    link: 'https://outlook.office365.com/calendar/item/sample',
  },
};
export const updateProposal: ProposalData = {
  ...invitationProposal,
  id: 'send-4',
  // Moved to the afternoon, without Gunnar, in the room it had booked.
  send: {
    ...sampleInvitation,
    what: 'update',
    start: '2027-01-12T13:00:00Z',
    end: '2027-01-12T14:00:00Z',
    where: 'Meeting room 4',
    optional: [],
    removed: [{ name: null, address: 'gunnar@northwind.no', outside: true }],
    rooms: [{ name: 'Meeting room 4', address: 'room4@acme.no', outside: false }],
    text: '',
    changes: ['time', 'invited'],
    link: 'https://outlook.office365.com/calendar/item/sample',
  },
};
export const cancelProposal: ProposalData = {
  ...invitationProposal,
  id: 'send-5',
  send: { ...sampleInvitation, what: 'cancellation', text: 'We’ll plan it by email instead.', link: 'https://outlook.office365.com/calendar/item/sample' },
};

// Claude proposed a Meet call with the kitchen fitter from Ana's personal Google Calendar, which makes Meet links for personal
// accounts too; and moving it, which takes its Meet link away.
const sampleMeetInvitation: EventSendData = {
  ...sampleInvitation,
  from: 'ana.berg@gmail.com',
  personal: true,
  subject: 'Kitchen: going through the drawings',
  start: '2027-01-08T15:00:00Z',
  end: '2027-01-08T15:30:00Z',
  where: null,
  teams: false,
  meet: true,
  app: 'Google Calendar',
  organizer: { name: null, address: 'ana.berg@gmail.com', outside: false },
  attendees: [{ name: null, address: 'ola@kjokkenhuset.no', outside: true }],
  optional: [],
  text: 'Hi Ola,\n\nLet’s go through the drawings before you start.\n\nAna',
  shown: 'homing7c1e4b2a9d3f',
};
export const meetInvitationProposal: ProposalData = { ...gmailSendProposal, id: 'send-meet', send: sampleMeetInvitation };
export const meetUpdateProposal: ProposalData = {
  ...meetInvitationProposal,
  id: 'send-meet-update',
  send: { ...sampleMeetInvitation, what: 'update', start: '2027-01-08T16:00:00Z', end: '2027-01-08T16:30:00Z', meet: false, where: 'Kjøkkenhuset, Storgata 12', text: '', changes: ['time', 'where', 'meet'], link: 'https://www.google.com/calendar/event?eid=sample' },
};

/** A tool as a sample lists it: asking you first, following the choice, unless more says otherwise. */
const tool = (name: string, onlyReads: boolean, said: string, more: Partial<ServiceToolData> = {}): ServiceToolData => ({ name, said, onlyReads, fingerprint: `${name}-1`, runs: null, apart: false, why: null, ...more });

/** What a sample's tools stand under, and its tools. */
const toolsOf = (choice: ServiceTools['choice'], tools: ServiceToolData[], more: Partial<ServiceTools> = {}): ServiceTools => ({ choice, chosen: true, later: false, listed: 'sample', tools, noticed: [], leftOut: 0, ...more });

// What Acme's Linear can do, just connected: ten tools, five its server marks as only reading, nothing allowed, and one it leaves out.
export const sampleServiceTools: ServiceTools = toolsOf('nothing', [
  tool('list_issues', true, 'List issues in the user’s Linear workspace, newest first, filtered by team, assignee, state or words'),
  tool('get_issue', true, 'Retrieve an issue by its identifier, with its status, assignee and due date'),
  tool('list_comments', true, 'List comments for a specific Linear issue'),
  tool('save_issue', false, 'Create or update a Linear issue. If `id` is given, the issue is updated'),
  tool('save_comment', false, 'Create or update a comment on a Linear issue'),
  tool('list_teams', true, 'List the teams in the workspace, with their keys'),
  tool('list_projects', true, 'List projects, newest first, filtered by team or state'),
  tool('save_project', false, 'Create or update a project, and notify its members'),
  tool('delete_attachment', false, 'Delete an attachment by its identifier'),
  tool('archive_issue', false, 'Archive an issue'),
], { leftOut: 1 });

// An accounting system's server, as Tripletex's lists its tools: 71 it marks as only reading and 102 that change something, in its own words where they show.
const tripletexSaid: Record<string, string> = {
  get_my_payslip: 'Get one of your own payslips, with its lines and totals',
  search_my_payslips: 'Search your own payslips by year and month',
  get_supplier_invoice: 'Get one supplier invoice, with its lines, attachments and approval history',
  search_ledger_postings: 'Search postings in the ledger by account, period, voucher or amount',
  get_reconciliation_pdf: 'Make the bank reconciliation of a period as a PDF, and file it',
  search_outgoing_payments: 'Search outgoing payments by supplier, date, status or amount',
  list_payment_types: 'List the payment types set up for the company',
  get_outgoing_payment_status_log: 'Get the status log of an outgoing payment',
  preview_payment_moves: 'Show what moving payments between invoices would change, without moving them',
  send_invoice: 'Send an invoice to its customer by email, EHF or post',
  execute_hour_registration: 'Log hours on a project and activity, for yourself or for an employee you manage',
  clock_in: 'Start the time clock, on a project and activity if given',
  clock_out: 'Stop the time clock, and log the hours',
  register_invoice_payment: 'Register a payment on an invoice, in full or in part',
  add_supplier_invoice_payment: 'Add a payment to a supplier invoice and send it to the bank for approval',
  move_payments: 'Move payments from one invoice to another',
  undo_payment_moves: 'Undo a move of payments between invoices',
  delete_voucher: 'Delete a voucher that isn’t posted yet',
};
const tripletexReads = [
  'get_my_payslip', 'search_my_payslips', 'get_supplier_invoice', 'search_ledger_postings', 'get_reconciliation_pdf', 'search_outgoing_payments', 'list_payment_types', 'get_outgoing_payment_status_log', 'preview_payment_moves',
  'get_absence_quota', 'get_accounting_period_status', 'get_accounting_settings', 'get_activities_for_project', 'get_amelding_status', 'get_balance_reconciliation', 'get_balance_sheet', 'get_bank_balance_forecast',
  'get_bank_reconciliation_periods', 'get_bank_statements', 'get_change_log', 'get_customer', 'get_customer_ledger', 'get_employee', 'get_employee_hourly_rates', 'get_exchange_rate', 'get_expense', 'get_holiday_balance',
  'get_invoice', 'get_invoice_pdf_url', 'get_month_overview', 'get_offer', 'get_order', 'get_project', 'get_project_budget', 'get_reminder', 'get_salary_run', 'get_supplier', 'get_supplier_ledger', 'get_vat_return_overview',
  'get_voucher', 'get_week_status', 'get_year_end_status', 'list_suppliers', 'list_unapproved_hours', 'list_voucher_inbox', 'list_pending_vouchers', 'list_open_timesheets', 'list_holiday_requests', 'list_company_holidays',
  'list_direct_reports', 'search_accounts', 'search_customers', 'search_departments', 'search_employees', 'search_expenses', 'search_hour_entries', 'search_invoices', 'search_offers', 'search_open_postings', 'search_orders',
  'search_products', 'search_projects', 'search_supplier_invoices', 'search_suppliers', 'search_vouchers', 'search_vat_types', 'fetch_report', 'summarize_ledger', 'lookup_company_in_brreg', 'get_current_clock_status', 'get_time_utilisation',
];
const tripletexChanges = [
  'send_invoice', 'execute_hour_registration', 'clock_in', 'clock_out', 'register_invoice_payment', 'add_supplier_invoice_payment', 'move_payments', 'undo_payment_moves', 'delete_voucher',
  'add_accommodation_line', 'add_expense_lines', 'add_mileage_line', 'add_per_diem_line', 'approve_expense', 'approve_incoming_invoice', 'approve_month', 'approve_week', 'close_postings', 'complete_month', 'complete_salary_run',
  'complete_week', 'copy_expense', 'copy_invoice', 'copy_project', 'create_department', 'create_employee', 'create_expense', 'create_salary_run', 'create_travel_expense', 'create_voucher', 'credit_invoice', 'delete_customer',
  'delete_expense', 'delete_hours', 'delete_order', 'delete_supplier', 'execute_customer', 'execute_contact', 'execute_employee', 'execute_employment', 'execute_order', 'execute_product', 'execute_project_activity',
  'execute_project_budget', 'execute_project_participant', 'execute_supplier', 'invoice_order', 'post_supplier_invoice', 'register_absence', 'register_supplier_invoice', 'reject_expense', 'reject_incoming_invoice', 'reopen_month',
  'reopen_week', 'reverse_voucher', 'send_invoice_reminder', 'send_amelding', 'send_chat_message', 'set_month_payout', 'submit_expense', 'transition_offer_to_order', 'unapprove_expense', 'update_customers', 'update_department',
  'update_expense', 'update_suppliers', 'update_voucher', 'upload_expense_receipt', 'withdraw_expense', 'create_bank_match', 'delete_bank_match', 'close_bank_reconciliation_period', 'start_bank_reconciliation_period',
  'add_reconciliation_comment', 'resolve_discrepancy', 'create_vat_return_draft', 'order_taxcards', 'add_company_holidays', 'delete_company_holidays', 'create_accounting_dimension', 'update_accounting_dimension',
  'execute_project_order_line', 'execute_holiday_request', 'execute_offer', 'set_employee_roles', 'set_employee_access', 'manage_voucher_inbox_item', 'send_voucher_to_ledger', 'post_bank_adjustments', 'correct_vat_postings',
  'update_result_budget', 'execute_wage_type_registration', 'delete_wage_type_registration', 'update_expense_line', 'remove_expense_line', 'update_mileage_line', 'update_per_diem_line', 'convert_expense', 'change_posting_dimensions',
  'create_expense_voucher', 'approve_subscription_invoice', 'execute_salary_lines',
];
/** Tripletex's 173 tools under a choice, each as it stands: those that run without asking you, by their mark, and how some stand otherwise. */
function tripletexTools(choice: ServiceTools['choice'], stands: Record<string, Partial<ServiceToolData>> = {}, more: Partial<ServiceTools> = {}): ServiceTools {
  const said = (name: string) => tripletexSaid[name] ?? `${name[0].toUpperCase()}${name.slice(1).replace(/_/g, ' ')}`;
  const covered = (onlyReads: boolean) => choice === 'everything' || (choice === 'reads' && onlyReads);
  return toolsOf(choice, [
    ...tripletexReads.map((name) => tool(name, true, said(name), { runs: covered(true) ? 'reads' : null, ...stands[name] })),
    ...tripletexChanges.map((name) => tool(name, false, said(name), { runs: covered(false) ? 'changes' : null, ...stands[name] })),
  ], { leftOut: 2, ...more });
}
const takenBack = { runs: null, apart: true } as const;
const allowedApart = { runs: 'changes', apart: true } as const;
const changedSince = { runs: null, why: 'changed', fingerprint: 'changed' } as const;

// Tripletex under What only reads, with two that only read taken back and three that change something allowed.
export const tripletexReading = tripletexTools('reads', {
  get_my_payslip: takenBack, search_my_payslips: takenBack, execute_hour_registration: allowedApart, clock_in: allowedApart, clock_out: allowedApart,
});
// The same under Nothing, and under Everything with two taken back.
export const tripletexNothing = tripletexTools('nothing');
export const tripletexEverything = tripletexTools('everything', { send_invoice: takenBack, delete_voucher: takenBack });
// With what Tripletex adds or changes later let in: what it added and changed in the last 30 days, each as it lists it now.
export const tripletexLaterOn = tripletexTools('reads', { get_my_payslip: takenBack, search_my_payslips: takenBack }, {
  later: true,
  noticed: [
    { name: 'get_time_utilisation', what: 'added', at: '2026-12-12T14:20:00+01:00' },
    { name: 'get_supplier_invoice', what: 'changed', at: '2026-12-12T14:20:00+01:00' },
    { name: 'search_ledger_postings', what: 'changed', at: '2026-12-09T08:05:00+01:00' },
    { name: 'list_open_timesheets', what: 'added', at: '2026-12-02T10:40:00+01:00' },
    { name: 'get_invoice', what: 'changed', at: '2026-11-30T16:12:00+01:00' },
    { name: 'get_customer', what: 'changed', at: '2026-11-27T09:30:00+01:00' },
    { name: 'search_projects', what: 'changed', at: '2026-11-21T11:00:00+01:00' },
  ],
});
// Tripletex changed four tools Ana allowed, and get_reconciliation_pdf lost its only-reads mark.
export const tripletexChanged = tripletexTools('reads', {
  get_my_payslip: takenBack, search_my_payslips: takenBack, get_supplier_invoice: changedSince, search_ledger_postings: changedSince,
  execute_hour_registration: changedSince, clock_in: changedSince, get_reconciliation_pdf: { onlyReads: false, runs: null, why: 'unmarked', fingerprint: 'changed' },
});
// Tripletex added two tools What only reads covers, and changed four Ana allowed.
export const tripletexAdded = tripletexTools('reads', {
  get_my_payslip: takenBack, search_my_payslips: takenBack, get_time_utilisation: { runs: null, why: 'added' }, list_open_timesheets: { runs: null, why: 'added' },
  get_supplier_invoice: changedSince, search_ledger_postings: changedSince, execute_hour_registration: changedSince, clock_in: changedSince,
});
// Before Ana first chose, as #221 left her: 30 tools that only read allowed one by one, so the choice that fits is Nothing, with them set apart.
export const tripletexBeforeChoosing = tripletexTools('nothing', Object.fromEntries(tripletexReads.slice(0, 30).map((name) => [name, { runs: 'reads', apart: true } as const])), { chosen: false });
// A server that marks none of its 14 tools as only reading.
export const unmarkedServiceTools: ServiceTools = toolsOf('nothing', [
  'search_pages', 'get_page', 'list_spaces', 'get_space', 'list_recent', 'get_attachment', 'list_comments', 'create_page', 'update_page', 'move_page', 'archive_page', 'add_comment', 'add_label', 'remove_label',
].map((name) => tool(name, false, `${name[0].toUpperCase()}${name.slice(1).replace(/_/g, ' ')} in the wiki`)));

// Homing's list, as a Homing set up for Microsoft 365, Slack and GitHub lists it: every service not held back.
type ListedFile = (typeof listingFile.entries)[number] & { native?: string; heldBack?: string; mcp?: string; regions?: { mcp: string }[] };
const listedEntries = (listingFile.entries as ListedFile[]).filter((entry) => !entry.heldBack);
export const sampleListing: ListedData = {
  kinds: listingFile.kinds,
  starts: listingFile.starts,
  entries: listedEntries.map((entry) => ({ id: entry.id, name: entry.name, kind: entry.kind, what: entry.what, mark: entry.mark, connector: entry.native ?? 'service' })),
};

const spaceOf = (id: string) => {
  const space = sampleSpaces.find((one) => one.id === id)!;
  return { id: space.id, name: space.name, personal: space.personal };
};
const connectors: Record<string, Pick<ConnectionData, 'service' | 'vendor' | 'can' | 'acting' | 'actingSaid'>> = {
  microsoft: {
    service: 'Microsoft 365', vendor: 'Microsoft', can: ['read mail', 'organize mail and write drafts', 'send mail and invitations you approve', 'read and change your calendar'], acting: true,
    actingSaid: 'Homing may then search and read your calendar, organize your mail and write drafts, and send mail and invitations only after you approve each one.',
  },
  google: {
    service: 'Google', vendor: 'Google', can: ['read mail', 'organize mail and write drafts', 'send mail and invitations you approve', 'read and change your calendar'], acting: true,
    actingSaid: 'Homing may then search and read your calendar, organize your mail and write drafts, and send mail and invitations only after you approve each one.',
  },
  slack: { service: 'Slack', vendor: 'Slack', can: ['read messages', 'search messages'], acting: false, actingSaid: 'Homing may then send messages as you, only after you approve each one.' },
  github: { service: 'GitHub', vendor: 'GitHub', can: ['read the repositories you add'], acting: null },
  service: { service: 'MCP server', vendor: 'its MCP server', can: [], acting: null },
};

/** One of Ana's connections, as Connections lists it: a service in Homing's list, the address it reaches or her name for it, and the spaces it's used in. */
function yours(entryId: string, name: string | null, used: string[], more: Partial<YoursData> = {}, at = '2026-11-18T10:05:00+01:00'): YourConnectionsData['connections'][number] {
  const entry = listedEntries.find((one) => one.id === entryId)!;
  const provider = entry.native ?? 'service';
  const server = (entry.mcp ?? entry.regions?.[0].mcp ?? '').replace(/^https:\/\//, '');
  return {
    id: `${entryId}-${(name ?? entry.name).toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
    provider,
    ...connectors[provider],
    address: provider === 'service' ? server : (name ?? entry.name),
    name: provider === 'service' ? (name ?? entry.name) : 'Ana Berg',
    status: more.needs === 'sign in' ? 'needs attention' : 'connected',
    connectedAt: at,
    refreshedAt: at,
    entry: { id: entry.id, name: entry.name, mark: entry.mark },
    kind: entry.kind,
    needs: null,
    places: used.map((space, index) => ({ id: `${entryId}-${space}-${index}`, space: spaceOf(space) })),
    ...more,
  };
}

// Ana's work mailbox, Acme's Slack and Acme's Linear.
export const sampleYours: YourConnectionsData = {
  connections: [
    yours('microsoft-365', 'ana.berg@acme.no', ['acme', 'personal'], {}, '2026-10-24T09:30:00+02:00'),
    yours('slack', 'acme.slack.com', ['acme', 'website'], {}, '2026-12-04T10:15:00+01:00'),
    yours('linear', 'Acme’s Linear', ['acme', 'website']),
  ],
};

// The same, after Microsoft stopped letting Homing act for her and Linear stopped letting Homing in.
export const sampleYoursNeedingYou: YourConnectionsData = {
  connections: [
    { ...sampleYours.connections[0], acting: false, can: ['read mail'], needs: 'acting' },
    sampleYours.connections[1],
    { ...sampleYours.connections[2], status: 'needs attention', needs: 'sign in' },
  ],
};

// Years in: 54 connections, over three mailboxes, two Slack workspaces, two GitHub accounts and the services her clients use.
export const manyYours: YourConnectionsData = {
  connections: [
    yours('microsoft-365', 'ana.berg@acme.no', ['acme', 'personal']),
    yours('microsoft-365', 'ana.berg@outlook.com', ['kitchen'], { needs: 'sign in' }),
    yours('microsoft-365', 'ana@northwind.no', ['northwind'], { needs: 'acting', acting: false, can: ['read mail'] }),
    yours('slack', 'acme.slack.com', ['acme', 'website']),
    yours('slack', 'northwind.slack.com', ['northwind']),
    yours('granola', null, ['acme', 'northwind']),
    yours('fireflies', null, ['acme']),
    yours('linear', 'Acme’s Linear', ['acme', 'website']),
    yours('linear', 'Northwind’s Linear', ['northwind']),
    yours('monday', null, ['acme']),
    yours('todoist', null, ['personal']),
    yours('airtable', null, ['website']),
    yours('basecamp', 'Berg family Basecamp', ['family']),
    yours('shortcut', null, ['northwind']),
    yours('notion', 'Acme’s Notion', ['acme', 'website']),
    yours('notion', 'Our family Notion', ['family']),
    yours('guru', null, ['acme']),
    yours('gamma', null, ['website']),
    yours('superhuman-docs', null, ['acme']),
    yours('attio', null, ['acme']),
    yours('pipedrive', null, ['website']),
    yours('close', null, ['northwind']),
    yours('apollo', null, ['acme']),
    yours('intercom', null, ['acme']),
    yours('help-scout', 'Northwind’s Help Scout', ['northwind']),
    yours('plain', null, ['website']),
    yours('tripletex', 'Acme’s Tripletex', ['acme']),
    yours('tripletex', 'Northwind’s Tripletex', ['northwind']),
    yours('mercury', null, ['acme']),
    yours('spiris', null, ['personal']),
    yours('dinero', null, ['family']),
    yours('stripe', null, ['acme', 'website']),
    yours('mollie', null, ['website']),
    yours('figma', null, ['acme', 'website', 'northwind']),
    yours('miro', null, ['acme', 'northwind']),
    yours('lucid', null, ['acme']),
    yours('webflow', null, ['website']),
    yours('framer', null, ['website']),
    yours('mailchimp', null, ['acme']),
    yours('klaviyo', null, ['website']),
    yours('buffer', null, ['website']),
    yours('github', 'ana-berg', ['acme', 'website']),
    yours('github', 'northwind-dev', ['northwind']),
    yours('sentry', null, ['acme', 'website']),
    yours('netlify', null, ['northwind']),
    yours('cloudflare', null, ['website']),
    yours('supabase', null, ['website']),
    yours('railway', null, ['acme']),
    yours('neon', null, []),
    yours('posthog', null, ['website']),
    yours('amplitude', null, ['acme']),
    yours('egnyte', null, ['acme']),
    yours('calendly', null, ['personal']),
    yours('cal-com', null, ['acme']),
  ],
};

/** One connection's page: one of Ana's connections, where it's used and what of it, and its parts. */
// Slack's own choices: the app Ana set up for acme.slack.com, which she may offer to three spaces, and how to set up another, in Slack's words.
const slackManifest = 'display_information:\n  name: Homing\n  description: Lets my own assistant read Slack as me, and send what I approve, through Homing at homing.acme.no.\n';
export const sampleOwnApps = {
  tenant: { one: 'workspace', many: 'workspaces' },
  registrations: [{ id: 'app-acme', address: 'acme.slack.com', waiting: false, mine: true, by: null, offered: null, dormant: false, offerTo: [{ id: 'acme', name: 'Acme' }, { id: 'website', name: 'Website' }, { id: 'family', name: 'Berg family' }] }],
  setUp: { page: `https://api.slack.com/apps?new_app=1&manifest_yaml=${encodeURIComponent(slackManifest)}`, clientId: 'Client ID', clientSecret: 'Client Secret', where: 'Basic Information, App Credentials' },
};

function page(connection: YoursData, spaces: ConnectionPageData['spaces'], parts: ConnectionPageData['parts'], more: Partial<ConnectionPageData> = {}): ConnectionPageData {
  return { ...connection, server: connection.provider === 'service' ? connection.address : null, chosen: [], spaces, parts, ...more };
}
const usedFor = (space: string, kinds: string[], names: (string | null)[] = kinds.map(() => null)) => ({ ...spaceOf(space), places: kinds.map((kind, index) => ({ id: `${kind}-${space}-${index}`, kind, name: names[index] })) });
const standardFolders = [{ folder: 'Junk Email' }, { folder: 'Deleted Items' }, { folder: 'Drafts' }, { folder: 'Outbox' }];

// Ana's work mailbox, which Homing acts for, used with its calendar in Acme and on its own in her personal space.
export const sampleMailboxPage: ConnectionPageData = page(
  { ...sampleYours.connections[0], name: 'Ana Berg' },
  [usedFor('acme', ['mailbox', 'calendar']), usedFor('personal', ['mailbox'])],
  [
    {
      kind: 'mailbox', via: 'mailbox-acme', allowed: true,
      reading: { began: '2025-01-01T00:00:00Z', reached: '2025-03-14T10:42:07Z' },
      neverRead: [...standardFolders, { folder: 'Private', by: 'Claude', at: '2026-11-18T09:12:00Z' }, { sender: 'hr@acme.no', by: null, at: '2026-11-20T16:40:00Z' }, { sender: 'dnb.no' }],
      done: mailboxDone,
      signature: samplePlainSignature,
    },
    { kind: 'calendar', via: 'calendar-acme', allowed: true, reading: null, neverRead: null, done: calendarDone },
  ],
);

// The same mailbox before Ana let Homing act for her: it only reads, so it has no calendar and no signature.
export const sampleReadingPage: ConnectionPageData = {
  ...sampleMailboxPage,
  acting: false,
  can: ['read mail'],
  spaces: [usedFor('acme', ['mailbox']), usedFor('personal', ['mailbox'])],
  parts: [{ ...sampleMailboxPage.parts[0], reading: null, neverRead: standardFolders, done: [], signature: null }],
};

// After Microsoft stopped letting Homing act and Ana signed in again only to read: its calendar stays, unused.
export const sampleActingLostPage: ConnectionPageData = {
  ...sampleMailboxPage,
  acting: false,
  can: ['read mail'],
  needs: 'acting',
  parts: [sampleMailboxPage.parts[0], { ...sampleMailboxPage.parts[1], allowed: false }],
};

// After Microsoft stopped letting Homing in.
export const sampleMailboxNeedsYouPage: ConnectionPageData = { ...sampleMailboxPage, status: 'needs attention', needs: 'sign in' };

// Connected, and used in no space yet.
export const sampleUnusedPage: ConnectionPageData = { ...sampleMailboxPage, spaces: [], parts: [] };

// Ana's personal Gmail, which Homing acts for, used with its calendar in her personal space and on its own in Berg family.
export const sampleGmailPage: ConnectionPageData = page(
  { ...yours('google', 'ana.berg@gmail.com', ['personal', 'family'], {}, '2026-12-09T16:30:00+01:00') },
  [usedFor('personal', ['mailbox', 'calendar']), usedFor('family', ['mailbox'])],
  [
    {
      kind: 'mailbox', via: 'mailbox-personal', allowed: true,
      reading: { began: '2024-01-01T00:00:00Z', reached: '2024-05-20T18:12:44Z' },
      neverRead: [{ folder: 'Spam' }, { folder: 'Trash' }, { folder: 'Drafts' }, { folder: 'Health', by: null, at: '2026-12-10T08:15:00Z' }],
      done: gmailDone,
      signature: null,
    },
    { kind: 'calendar', via: 'calendar-personal', allowed: true, reading: null, neverRead: null, done: googleCalendarDone },
  ],
);

// After Google stopped letting Homing in.
export const sampleGmailNeedsYouPage: ConnectionPageData = { ...sampleGmailPage, status: 'needs attention', needs: 'sign in' };

/** Conversations sorted as Homing's server sorts them: by name, case and accents aside. */
const byName = <T extends { name: string }>(conversations: T[]) => conversations.toSorted((a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }));

// The conversations she's in on Acme's Slack, for its never-read list.
export const sampleConversations = byName([
  { conversation: 'C07GEN', name: '#general', listed: false },
  { conversation: 'C07HR', name: '#acme-hr', listed: true },
  { conversation: 'C07LAUNCH', name: '#acme-launch', listed: false },
  { conversation: 'D07BEN', name: 'Ben Moe', listed: true },
  { conversation: 'D07CARA', name: 'Cara Lund', listed: false },
  { conversation: 'G07TEAM', name: 'Ben Moe, Cara Lund', listed: false },
]);

// Hundreds of conversations in a large workspace, more than Homing could name at once.
export const manyConversations = byName([
  ...sampleConversations,
  ...['design', 'eng', 'finance', 'growth', 'legal', 'marketing', 'ops', 'product', 'sales', 'support'].flatMap((team) =>
    ['', '-alerts', '-standup', '-random', '-hiring', '-oncall', '-releases', '-reviews', '-ideas', '-help', '-oslo', '-bergen', '-london', '-berlin', '-ny'].map((part) => `#${team}${part}`),
  ).map((name, at) => ({ conversation: `C08${at}`, name, listed: false })),
  ...['Dag', 'Eva', 'Finn', 'Gro', 'Hege', 'Ivar', 'Jon', 'Kari', 'Lars', 'Mona', 'Nils', 'Ola', 'Per', 'Randi', 'Siri', 'Tor'].flatMap((first) =>
    ['Lie', 'Berg', 'Dahl', 'Haug', 'Moen'].map((last) => `${first} ${last}`),
  ).map((name, at) => ({ conversation: `D08${at}`, name, listed: false })),
]);

// Acme's Slack, which reads her messages in Acme and Website, signed in with the app she set up and offers to Acme's members.
export const sampleSlackPage: ConnectionPageData = page(
  sampleYours.connections[1],
  [usedFor('acme', ['chat']), usedFor('website', ['chat'])],
  [{ kind: 'chat', via: 'chat-acme', allowed: true, reading: null, neverRead: [{ conversation: 'C07HR', name: '#acme-hr', by: 'Claude', at: '2026-11-18T09:12:00Z' }, { conversation: 'D07BEN', name: 'Ben Moe', by: null, at: '2026-11-20T16:40:00Z' }], done: [] }],
  { byPerson: { tenant: sampleOwnApps.tenant, clientId: 'Client ID', clientSecret: 'Client Secret' }, app: { mine: true, by: null, offered: 'Acme' } },
);

// The same Slack, signed in with the app Cara set up for acme.slack.com and offers to Acme's members.
export const sampleOfferedSlackPage: ConnectionPageData = { ...sampleSlackPage, app: { mine: false, by: 'Cara Lund', offered: 'Acme' } };

// The same Slack, once the app it was connected with is gone.
export const sampleNoAppSlackPage: ConnectionPageData = { ...sampleSlackPage, app: null };

// Acme's Linear, through Linear's own server, in Acme and Website.
export const sampleServicePage: ConnectionPageData = page(
  { ...sampleYours.connections[2], address: 'mcp.linear.app/mcp' },
  [usedFor('acme', ['service']), usedFor('website', ['service'])],
  [{ kind: 'service', via: 'service-acme', allowed: true, reading: null, neverRead: null, done: [] }],
  { server: 'mcp.linear.app/mcp' },
);

// Acme's Linear, just connected and used in Acme.
export const sampleNewServicePage: ConnectionPageData = { ...sampleServicePage, connectedAt: '2026-12-15T10:05:00+01:00', spaces: [usedFor('acme', ['service'])] };

// Acme's Tripletex, through Tripletex's own server, in Acme and Website.
export const sampleTripletexPage: ConnectionPageData = page(
  { ...manyYours.connections.find((one) => one.entry?.id === 'tripletex')!, address: 'mcp.tripletex.no' },
  [usedFor('acme', ['service']), usedFor('website', ['service'])],
  [{ kind: 'service', via: 'service-tripletex', allowed: true, reading: null, neverRead: null, done: [] }],
  { server: 'mcp.tripletex.no' },
);

// A wiki Ana connected by the address of its MCP server, which isn't in Homing's list.
export const sampleByAddressPage: ConnectionPageData = {
  ...sampleServicePage,
  id: 'service-wiki',
  name: 'Acme’s wiki',
  address: 'mcp.wiki.acme.no/mcp',
  server: 'mcp.wiki.acme.no/mcp',
  entry: null,
  kind: 'more',
  spaces: [usedFor('acme', ['service'])],
  connectedAt: '2026-12-12T10:05:00+01:00',
};

// Ana's GitHub account, with two repositories in Acme and one in Website.
export const sampleGitHubPage: ConnectionPageData = page(
  { ...yours('github', 'ana-berg', ['acme', 'website'], {}, '2026-12-09T14:20:00+01:00') },
  [usedFor('acme', ['repository', 'repository'], ['acme/handbook', 'acme/infrastructure']), usedFor('website', ['repository'], ['acme/website'])],
  [{ kind: 'repository', via: 'repository-acme-0', allowed: true, reading: null, neverRead: null, done: [] }],
  { chosen: githubSetUp.chosen },
);

// Homing's list as the catalog shows it, with Ana's connections under each: two mailboxes, her
// Slack, two Linears, her Notion, Tripletex, Stripe, Figma and GitHub, and a wiki by its address.
const vendors: Record<string, string> = { microsoft: 'Microsoft', google: 'Google', slack: 'Slack', github: 'GitHub' };
const actingConnectors = ['microsoft', 'google'];
const catalogEntry = (entry: ListedFile & { does?: string; note?: string; regions?: { id: string; name: string; mcp: string; signIn: string }[]; signIn?: string }): CatalogEntry => ({
  id: entry.id,
  name: entry.name,
  kind: entry.kind,
  what: entry.what,
  does: entry.does ?? null,
  note: entry.note ?? null,
  mark: entry.mark,
  connector: entry.native ?? 'service',
  vendor: entry.native ? vendors[entry.native] : 'its MCP server',
  acting: actingConnectors.includes(entry.native ?? ''),
  chosen: entry.native === 'github' ? [{ kind: 'repository', place: 'repository', places: 'repositories' }] : [],
  servers: entry.native
    ? []
    : entry.regions
      ? entry.regions.map((region) => ({ region: { id: region.id, name: region.name }, server: region.mcp.replace(/^https:\/\//, ''), signIn: region.signIn }))
      : [{ region: null, server: (entry.mcp ?? '').replace(/^https:\/\//, ''), signIn: entry.signIn ?? '' }],
  yours: [],
  byPerson: entry.native === 'slack' ? sampleOwnApps : null,
});
const yoursIn = (provider: string, address: string, name: string | null, used = false, id = `${provider}-${address}`) => ({ id, provider, address, name, needs: null, used });
const catalogYours: Record<string, ReturnType<typeof yoursIn>[]> = {
  'microsoft-365': [yoursIn('microsoft', 'ana.berg@acme.no', 'Ana Berg', true), yoursIn('microsoft', 'ana.berg@outlook.com', 'Ana Berg')],
  slack: [yoursIn('slack', 'acme.slack.com', 'Ana Berg', true)],
  linear: [yoursIn('service', 'mcp.linear.app/mcp', 'Acme’s Linear', true, 'linear-acme-s-linear'), yoursIn('service', 'mcp.linear.app/mcp', 'Northwind’s Linear', false, 'linear-northwind-s-linear')],
  notion: [yoursIn('service', 'mcp.notion.com/mcp', 'Our family Notion')],
  tripletex: [yoursIn('service', 'mcp.tripletex.no/mcp', 'Acme’s Tripletex', true)],
  stripe: [yoursIn('service', 'mcp.stripe.com', 'Stripe', true)],
  figma: [yoursIn('service', 'mcp.figma.com/mcp', 'Figma', false)],
  github: [yoursIn('github', 'ana-berg', 'Ana Berg', false, 'github-ana-berg')],
};
export const sampleCatalog: CatalogData = {
  kinds: listingFile.kinds.filter((kind) => listedEntries.some((entry) => entry.kind === kind.id)),
  starts: listingFile.starts,
  entries: listedEntries.map((entry) => ({ ...catalogEntry(entry), yours: (catalogYours[entry.id] ?? []).map(({ used: _, ...one }) => one) })),
  others: [],
  notSetUp: [],
};

// The same, started from Acme's Connections: which of hers are used there already.
export const sampleCatalogInAcme: CatalogData = {
  ...sampleCatalog,
  entries: listedEntries.map((entry) => ({ ...catalogEntry(entry), yours: catalogYours[entry.id] ?? [] })),
  others: [yoursIn('service', 'mcp.wiki.acme.no/mcp', 'Acme’s wiki', false)],
};

// On a Homing not set up for Microsoft 365, Google or GitHub, as whoever looks after it sees it. Slack needs nothing set up.
export const sampleCatalogNothingNative: CatalogData = {
  ...sampleCatalog,
  entries: sampleCatalog.entries.filter((entry) => ['service', 'slack'].includes(entry.connector)).map((entry) => ({ ...entry, yours: [], ...(entry.byPerson && { byPerson: { ...entry.byPerson, registrations: [] } }) })),
  starts: sampleCatalog.starts.filter((id) => !['microsoft-365', 'google', 'github'].includes(id)),
  notSetUp: ['Microsoft 365', 'Google', 'GitHub'],
};

/** A service in the catalog, by its id. */
export const listedEntry = (id: string) => sampleCatalog.entries.find((entry) => entry.id === id)!;

// Linear, just connected and used in no space yet, for choosing where.
export const sampleWhereLinear: ConnectionPageData = page({ ...yours('linear', 'Linear', []), connectedAt: '2026-12-14T10:05:00+01:00' }, [], [], { server: 'mcp.linear.app/mcp' });

// Ana's work mailbox, just connected, for choosing where.
export const sampleWhereMailbox: ConnectionPageData = page({ ...yours('microsoft-365', 'ana.berg@acme.no', []), acting: false, can: ['read mail'] }, [], []);

// A space's Connections: hers used in Acme, each with what of it is used there.
const usedHere = (connection: YourConnectionsData['connections'][number], space: string, kinds: string[], names: (string | null)[] = kinds.map(() => null)): SpaceConnectionsData['connections'][number] => {
  const { places: _, ...rest } = connection;
  const entry = listedEntries.find((one) => one.id === connection.entry?.id);
  return {
    ...rest,
    what: entry?.what ?? null,
    chosen: connection.provider === 'github' ? [{ kind: 'repository', place: 'repository', places: 'repositories' }] : [],
    places: kinds.map((kind, index) => ({ id: `${connection.id}-${space}-${index}`, kind, name: names[index] })),
  };
};
const kindsOf = (connection: YourConnectionsData['connections'][number]) =>
  connection.provider === 'microsoft' || connection.provider === 'google' ? ['mailbox', 'calendar'] : connection.provider === 'slack' ? ['chat'] : connection.provider === 'github' ? ['repository'] : ['service'];
const repositories = ['acme/handbook', 'acme/infrastructure', 'acme/website', 'acme/design-system', 'acme/terraform'];

// Ana's mailbox, Acme's Slack and Acme's Linear, in Acme.
export const sampleSpaceConnections: SpaceConnectionsData = {
  connections: sampleYours.connections.map((connection) => usedHere(connection, 'acme', kindsOf(connection))),
};

// Years in: the 25 of hers used in Acme, one of which needs her.
export const manySpaceConnections: SpaceConnectionsData = {
  connections: manyYours.connections
    .filter((connection) => connection.places.some((place) => place.space.id === 'acme'))
    .map((connection) => (connection.provider === 'github'
      ? usedHere(connection, 'acme', repositories.map(() => 'repository'), repositories)
      : usedHere({ ...connection, ...(connection.entry?.id === 'monday' && { status: 'needs attention' as const, needs: 'sign in' as const }) }, 'acme', kindsOf(connection)))),
};

// Her personal space: her own mailbox and her to-do list.
export const personalSpaceConnections: SpaceConnectionsData = {
  connections: [
    usedHere(yours('microsoft-365', 'ana.berg@outlook.com', ['personal'], { acting: false, can: ['read mail'] }), 'personal', ['mailbox']),
    usedHere(yours('todoist', null, ['personal']), 'personal', ['service']),
  ],
};
