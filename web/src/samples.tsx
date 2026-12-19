import { useState, type ReactNode } from 'react';
import { Shell } from '@/components/app-shell';
import { LoadFailed } from '@/components/screen';
import { Wordmark } from '@/components/wordmark';
import type { ProposalData } from '@/lib/proposals';
import type { RuleActions } from '@/lib/guidance';
import type { Route } from '@/lib/router';
import type { SpaceData } from '@/lib/spaces';
import { gmailSendProposal, changedGmailProposal, goneGmailProposal, declinedGmailProposal, meetInvitationProposal, meetUpdateProposal, sampleGmailPage, sampleGmailNeedsYouPage, laidOutSendProposal, nestedRunProposal, messageProposal, replacedMessageProposal, sampleTextRefused, sinceMessageProposal, answeredMessageProposal, changedMessageProposal, expiredMessageProposal, channelMessageProposal, sentMessageProposal, refusedMessageProposal, unclearMessageProposal, samplePlainSignature, sampleSignature, sampleWebSignature, cancelProposal, changedRunProposal, declinedRunProposal, ranProposal, readsRunProposal, runProposal, changedSendProposal, sentFromOutlookProposal, declineProposal, forwardProposal, invitationProposal, passedInvitationProposal, sendProposal, sentInvitationProposal, sentProposal, updateProposal, sampleRepositories, sampleServiceTools, tripletexReading, tripletexNothing, tripletexEverything, tripletexLaterOn, tripletexChanged, tripletexAdded, tripletexBeforeChoosing, unmarkedServiceTools, manyRepositories, sampleListing, sampleCatalog, sampleCatalogInAcme, sampleCatalogNothingNative, listedEntry, sampleWhereLinear, sampleWhereMailbox, sampleSpaceConnections, manySpaceConnections, personalSpaceConnections, sampleYours, sampleYoursNeedingYou, manyYours, sampleMailboxPage, sampleReadingPage, sampleActingLostPage, sampleMailboxNeedsYouPage, sampleUnusedPage, sampleSlackPage, sampleOfferedSlackPage, sampleNoAppSlackPage, sampleServicePage, sampleNewServicePage, sampleTripletexPage, sampleByAddressPage, sampleGitHubPage, sampleOwnApps, sampleModelKeptOff, sampleModelOff, sampleModelOffAbove, sampleModelSpending, sampleModelUse, sampleConversations, manyConversations, directMessageProposal } from '@/sample';
import { sampleChanges, sampleDeletion, sampleDeletionRefused, sampleChangesWithArchived, sampleOverview, sampleGathered, sampleSearch, sampleJoined, samplePage, samplePages, sampleSource, sampleSources, sampleDocument, samplePassage, sampleMessage, sampleFile, changeProposal, longProposal, requestProposal, includeProposal, includeSkillProposal, excludeProposal, closedIncludeProposal, closedExcludeProposal, sampleHiddenSkills, sampleWaitingSkills, sampleIncludes, sampleIncludable, sampleRequests, manySpaces, sampleAdmin, manyWaiting, personalProposal, proposal, removeProposal, sampleAccount, sampleRules, sampleSkill, sampleSkills, sampleSpace, sampleSpaces, sampleWaiting, suggestedSpace, memberProposal, publishProposal, sampleTasks, taskProposal, archiveProposal, convertProposal, pageArchiveProposal, planProposal, newSpacePlanProposal, blockedPlanProposal, moveProposal, changedMoveProposal } from '@/sample';
import { Account } from '@/screens/account';
import { Admin, type MakeInvite } from '@/screens/admin';
import { CardPreview } from '@/screens/card-preview';
import { Confirm } from '@/screens/confirm';
import { Connect } from '@/screens/connect';
import { Home } from '@/screens/home';
import { Join } from '@/screens/join';
import { Landing } from '@/screens/landing';
import { Recover } from '@/screens/recover';
import { SignIn } from '@/screens/sign-in';
import { Rules, Skills } from '@/screens/guidance';
import { Page } from '@/screens/page';
import { Pages, type PageFilters } from '@/screens/pages';
import { Changes } from '@/screens/changes';
import { Overview } from '@/screens/overview';
import { Search } from '@/screens/search';
import { Source, Sources, type DocumentActions } from '@/screens/sources';
import type { SearchKind } from '@/lib/search';
import { Skill } from '@/screens/skill';
import { NewSpace, type CreateSpace } from '@/screens/new-space';
import { Tasks } from '@/screens/tasks';
import { ImportSpace, type ImportActions, type ImportPreviewData } from '@/screens/import-space';
import { Members, Space, SpaceSettings, type MemberActions, type ShareSpaceActions } from '@/screens/space';
import { Connection, type ConnectionPageActions } from '@/screens/connection';
import { Connections } from '@/screens/connections';
import { YourConnections } from '@/screens/your-connections';
import { Catalog, type StartedIn } from '@/screens/catalog';
import { AddConnection, ConnectByAddress, type Asking, type Start } from '@/screens/add-connection';
import { Where } from '@/screens/where';
import type { CatalogEntry, OwnApp, StartStep } from '@/lib/catalog';
import type { ConnectionNotice, ConnectionPageData, PlaceToChooseData, ServiceToolActions, ServiceToolsData, ConversationsToChoose } from '@/lib/connections';
import type { PartActions } from '@/screens/connection-parts';
import type { ToolsShowing } from '@/screens/service-tools';
import { Waiting } from '@/screens/waiting';

// Every screen with sample data, for `npm run dev:web`. Each state has its own address for review.
const screens: Record<string, { label: string; render: () => ReactNode }> = {
  '/landing': { label: 'Landing page', render: () => <Landing /> },
  '/sign-in': { label: 'Sign in', render: () => <SignIn /> },
  '/sign-in/providers': { label: 'Sign in, with Google and Microsoft set up', render: () => <SignIn providers={['google', 'microsoft']} /> },
  '/sign-in/connect': { label: 'Sign in to connect Claude', render: () => <SignIn connecting="Claude" /> },
  '/sign-in/passkey': { label: 'Sign in: passkey', render: () => <SignIn initial="passkey" email="ana@acme.no" /> },
  '/sign-in/password': { label: 'Sign in: password', render: () => <SignIn initial="password" email="ana@acme.no" /> },
  '/sign-in/wrong': { label: 'Sign in: wrong password', render: () => <SignIn initial="wrong" email="ana@acme.no" /> },
  '/setup': { label: 'Create the first account', render: () => <Join state={{ step: 'form', kind: 'setup' }} /> },
  '/setup/expired': { label: 'Setup link expired', render: () => <Join state={{ step: 'expired', kind: 'setup' }} /> },
  '/join': { label: 'Join with an invite', render: () => <Join state={{ step: 'form', kind: 'invite', invitedBy: 'Max Aasbø', email: 'ana@acme.no', passwords: true }} /> },
  '/join/taken': { label: 'Join: email already has an account', render: () => <Join state={{ step: 'form', kind: 'invite' }} problem={{ field: 'email', message: 'There is already an account with this email. Sign in instead.' }} /> },
  '/join/expired': { label: 'Invite expired', render: () => <Join state={{ step: 'expired', kind: 'invite' }} /> },
  '/join/signed-in': { label: 'Invite opened while signed in', render: () => <Join state={{ step: 'signed-in', email: 'ana@acme.no' }} /> },
  '/home': { label: 'Home, with changes waiting and your requests', render: () => <InApp waiting={3}><Home data={{ name: 'Ana Berg', waiting: sampleWaiting, assistants: 2, mcpUrl: sampleAccount.mcpUrl, requests: sampleRequests, changes: sampleChanges.slice(0, 3), moreChanges: true }} /></InApp> },
  '/home/many': { label: 'Home, with more waiting than it shows', render: () => <InApp waiting={5}><Home data={{ name: 'Ana Berg', waiting: manyWaiting, assistants: 2, mcpUrl: sampleAccount.mcpUrl }} /></InApp> },
  '/home/quiet': { label: 'Home on a quiet day: what changed', render: () => <InApp waiting={0}><Home data={{ name: 'Ana Berg', waiting: [], assistants: 2, mcpUrl: sampleAccount.mcpUrl, changes: sampleChanges, moreChanges: true }} /></InApp> },
  '/home/nothing': { label: 'Home, with nothing waiting and nothing changed', render: () => <InApp waiting={0}><Home data={{ name: 'Ana Berg', waiting: [], assistants: 2, mcpUrl: sampleAccount.mcpUrl }} /></InApp> },
  '/home/archived': { label: 'Home, with what changed in archived spaces and pages left out', render: () => <InApp waiting={0}><Home data={{ name: 'Ana Berg', waiting: [], assistants: 2, mcpUrl: sampleAccount.mcpUrl, changes: sampleChanges.slice(0, 3), archivedChanges: true }} onArchived={() => {}} /></InApp> },
  '/home/archived/only': { label: 'Home, with changes only in archived spaces and pages', render: () => <InApp waiting={0}><Home data={{ name: 'Ana Berg', waiting: [], assistants: 2, mcpUrl: sampleAccount.mcpUrl, archivedChanges: true }} onArchived={() => {}} /></InApp> },
  '/home/archived/included': { label: 'Home, with what changed in archived spaces and pages included', render: () => <InApp waiting={0}><Home data={{ name: 'Ana Berg', waiting: [], assistants: 2, mcpUrl: sampleAccount.mcpUrl, changes: sampleChangesWithArchived, moreChanges: true, withArchived: true }} onArchived={() => {}} /></InApp> },
  '/home/archived/waiting': { label: 'Home, with changes waiting and what’s archived left out', render: () => <InApp waiting={3}><Home data={{ name: 'Ana Berg', waiting: sampleWaiting, assistants: 2, mcpUrl: sampleAccount.mcpUrl, changes: sampleChanges.slice(0, 3), moreChanges: true, archivedChanges: true }} onArchived={() => {}} /></InApp> },
  '/home/archived/waiting-only': { label: 'Home, with changes waiting and everything else that changed archived', render: () => <InApp waiting={3}><Home data={{ name: 'Ana Berg', waiting: sampleWaiting, assistants: 2, mcpUrl: sampleAccount.mcpUrl, changes: [], archivedChanges: true }} onArchived={() => {}} /></InApp> },
  '/changes': { label: 'Everything that changed', render: () => <InApp route={{ name: 'changes' }}><Changes changes={sampleChanges} more from={0} onFrom={() => {}} archived onArchived={() => {}} /></InApp> },
  '/changes/archived': { label: 'Everything that changed, with archived spaces and pages', render: () => <InApp route={{ name: 'changes' }}><Changes changes={sampleChangesWithArchived} more from={0} onFrom={() => {}} withArchived onArchived={() => {}} /></InApp> },
  '/home/not-emailed': { label: 'Home, with a request the admins weren’t emailed about', render: () => <InApp waiting={0}><Home data={{ name: 'Ana Berg', waiting: [], assistants: 2, mcpUrl: sampleAccount.mcpUrl, requests: [{ ...sampleRequests[0], emailed: false }] }} /></InApp> },
  '/home/new': { label: 'Home, just joined', render: () => <InApp waiting={0} spaces={sampleSpaces.filter((space) => space.personal)}><Home data={{ name: 'Ana Berg', waiting: [], assistants: 0, mcpUrl: sampleAccount.mcpUrl }} /></InApp> },
  '/home/many-spaces': { label: 'Years in, with a hundred spaces', render: () => <InApp waiting={30} spaces={manySpaces} recent={recentMany}><Home data={{ name: 'Ana Berg', waiting: manyWaiting, assistants: 2, mcpUrl: sampleAccount.mcpUrl }} recent={recentMany.map((id) => manySpaces.find((space) => space.id === id)!)} /></InApp> },
  '/spaces/many': { label: 'A space deep among a hundred', render: () => <InApp waiting={30} spaces={manySpaces} recent={recentMany} spaceId="client-14-Data platform"><Space space={{ ...sampleSpace.root, id: 'client-14-Data platform', name: 'Data platform', parentId: 'client-14', path: [{ id: 'acme', name: 'Acme' }, { id: 'client-14', name: 'Oslo Opera' }] }} view="members"><Members space={sampleSpace.root} /></Space></InApp> },
  '/waiting': { label: 'Everything waiting, by space', render: () => <InApp waiting={5} route={{ name: 'waiting' }}><Waiting waiting={manyWaiting} /></InApp> },
  '/spaces/overview': { label: 'A space’s overview, with your own over the shared one', render: () => <InApp spaceId="northwind"><Space space={sampleSpace.closed} view="overview"><Overview space={sampleSpace.closed} data={sampleOverview} write={notSaved} /></Space></InApp> },
  '/spaces/overview/none': { label: 'A space nobody has written an overview for', render: () => <InApp spaceId="acme"><Space space={sampleSpace.root} view="overview"><Overview space={sampleSpace.root} data={{ ...sampleOverview, overview: [], waiting: [], spaces: [] }} write={notSaved} /></Space></InApp> },
  '/spaces/overview/empty': { label: 'A new, empty space', render: () => <InApp spaceId="acme"><Space space={sampleSpace.root} view="overview"><Overview space={sampleSpace.root} data={{ overview: [], active: [], pages: 0, collections: [], decisions: [], waiting: [], spaces: [] }} write={notSaved} /></Space></InApp> },
  '/spaces/pages': { label: 'A space’s pages, years in', render: () => <InApp spaceId="northwind"><Space space={sampleSpace.closed} view="pages"><SamplePages data={{ ...samplePages, archived: 12 }} /></Space></InApp> },
  '/spaces/pages/archived': { label: 'A space’s archived pages', render: () => <InApp spaceId="northwind"><Space space={sampleSpace.closed} view="pages"><SamplePages filters={{ q: '', type: '', from: 0, archived: true }} /></Space></InApp> },
  '/spaces/pages/few': { label: 'A space with three pages', render: () => <InApp spaceId="website"><Space space={sampleSpace.open} view="pages"><SamplePages space={sampleSpace.open} data={{ ...samplePages, pages: samplePages.pages.slice(0, 3), total: 3, all: 3, types: [{ type: 'project', count: 1 }, { type: 'person', count: 1 }] }} /></Space></InApp> },
  '/spaces/pages/search': { label: 'Searching a space’s pages, with nothing found', render: () => <InApp spaceId="northwind"><Space space={sampleSpace.closed} view="pages"><SamplePages data={{ ...samplePages, pages: [], total: 0 }} filters={{ q: 'sauna', type: '', from: 0 }} /></Space></InApp> },
  '/spaces/pages/empty': { label: 'A space with no pages yet', render: () => <InApp spaceId="acme"><Space space={sampleSpace.root} view="pages"><SamplePages space={sampleSpace.root} data={{ pages: [], total: 0, all: 0, types: [] }} /></Space></InApp> },
  '/search': { label: 'Search, everything that matches', render: () => <InApp route={{ name: 'search' }}><SampleSearch /></InApp> },
  '/search/none': { label: 'Search, with nothing found', render: () => <InApp route={{ name: 'search' }}><Search data={{ spaces: [], pages: [], rules: [], skills: [], sources: [], tasks: [] }} query="sauna" kind="all" from={0} onKind={() => {}} onFrom={() => {}} /></InApp> },
  '/load-failed': { label: 'Something that didn’t load', render: () => <InApp spaceId="northwind"><Space space={sampleSpace.closed} view="pages"><LoadFailed paths={[]} /></Space></InApp> },
  '/spaces/sources': { label: 'A space’s sources', render: () => <InApp spaceId="northwind"><Space space={sampleSpace.closed} view="sources"><SampleSources /></Space></InApp> },
  '/spaces/sources/empty': { label: 'A space with no sources yet', render: () => <InApp spaceId="acme"><Space space={sampleSpace.root} view="sources"><Sources space={sampleSpace.root} data={{ sources: [], total: 0, all: 0 }} filters={{ q: '', type: '', from: 0 }} onFilters={() => {}} /></Space></InApp> },
  '/source': { label: 'A source, and the pages using it', render: () => <InApp spaceId="northwind"><Source source={sampleSource} /></InApp> },
  '/source/document': { label: 'A document you keep, a part at a time', render: () => <InApp spaceId="northwind"><Source source={sampleDocument} actions={sampleDocumentActions} /></InApp> },
  '/source/document/email': { label: 'A document kept from an email’s attachment', render: () => <InApp spaceId="northwind"><Source source={{ ...sampleDocument, document: { ...sampleDocument.document!, name: '2026-12-08 Arbeidsmøte 13.txt', keptFrom: 'mailbox' } }} actions={sampleDocumentActions} /></InApp> },
  '/source/document/removed': { label: 'A document you removed', render: () => <InApp spaceId="northwind"><Source source={{ ...sampleDocument, document: { ...sampleDocument.document!, current: false, removedAt: new Date(Date.now() - 2 * 86_400_000).toISOString() } }} actions={sampleDocumentActions} /></InApp> },
  '/source/passage': { label: 'What was kept from a document', render: () => <InApp spaceId="northwind"><Source source={samplePassage} /></InApp> },
  '/source/message': { label: 'A message Homing read in your chat', render: () => <InApp spaceId="northwind"><Source source={sampleMessage} /></InApp> },
  '/source/file': { label: 'A passage of a file Homing read in your repository', render: () => <InApp spaceId="northwind"><Source source={sampleFile} /></InApp> },
  '/source/unused': { label: 'A source not on a page yet', render: () => <InApp spaceId="northwind"><Source source={{ ...sampleSource, reference: 'https://northwind.example/notes/steering-october-9', shared: false, by: { name: 'Ana Berg', you: true }, agent: null, pages: [] }} /></InApp> },
  '/page': { label: 'A collection, with an update only you see', render: () => <InApp spaceId="northwind"><Page page={samplePage} actions={samplePageActions} gathered={sampleGathered} /></InApp> },
  '/page/archived': { label: 'An archived page', render: () => <InApp spaceId="northwind"><Page page={{ ...samplePage, gathers: 0, archived: { at: '2026-09-30T14:00:00+02:00', by: { name: 'Cara Lund', you: false }, since: false } }} actions={samplePageActions} /></InApp> },
  '/page/archived-since': { label: 'A page archived before you could see it', render: () => <InApp spaceId="northwind"><Page page={{ ...samplePage, gathers: 0, archived: { at: '2026-10-02T09:30:00+02:00', by: null, since: true } }} actions={samplePageActions} /></InApp> },
  '/page/plain': { label: 'A page in no collection', render: () => <InApp spaceId="northwind"><Page page={{ ...samplePage, gathers: 0, collections: [], mentionedOn: [] }} actions={samplePageActions} /></InApp> },
  '/page/joined': { label: 'A page where your assistant replaced several items with one', render: () => <InApp spaceId="northwind"><Page page={{ ...samplePage, gathers: 0, collections: [], mentionedOn: [], items: [sampleJoined, ...samplePage.items.slice(1)] }} actions={samplePageActions} /></InApp> },
  '/spaces/collections': { label: 'A space’s collections', render: () => <InApp spaceId="northwind"><Space space={sampleSpace.closed} view="collections"><Pages space={sampleSpace.closed} data={{ ...samplePages, total: 1, all: 1, types: [], pages: samplePages.pages.filter((page) => page.gathers > 0) }} filters={{ q: '', type: '', from: 0 }} onFilters={() => {}} collections /></Space></InApp> },
  '/spaces/collections/empty': { label: 'A space with no collections yet', render: () => <InApp spaceId="northwind"><Space space={sampleSpace.closed} view="collections"><Pages space={sampleSpace.closed} data={{ pages: [], total: 0, all: 0, types: [] }} filters={{ q: '', type: '', from: 0 }} onFilters={() => {}} collections /></Space></InApp> },
  '/page/long': { label: 'A long page, searchable within', render: () => <InApp spaceId="northwind"><Page page={{ ...samplePage, title: 'Meeting notes, all of 2026', type: 'meeting', items: Array.from({ length: 16 }, (_, index) => ({ ...samplePage.items[index % 5], id: `item-${index}` })) }} /></InApp> },
  '/page/personal': { label: 'A page in your personal space', render: () => <InApp spaceId="kitchen"><Page page={{ ...samplePage, title: 'Kitchen quotes', type: null, shared: false, space: { id: 'kitchen', name: 'Kitchen renovation', personal: false, private: true, people: 1, above: false }, items: samplePage.items.filter((item) => !item.shared).map((item) => ({ ...item, replaced: null })) }} /></InApp> },
  '/page/empty': { label: 'A page with nothing on it yet', render: () => <InApp spaceId="northwind"><Page page={{ ...samplePage, title: 'Marte Lunde', type: 'person', items: [] }} actions={samplePageActions} /></InApp> },
  '/spaces/rules': { label: 'A space’s rules, as an admin', render: () => <InApp spaceId="northwind"><Space space={sampleSpace.closed} view="rules"><Rules space={sampleSpace.closed} rules={sampleRules} includes={sampleIncludes} includable={sampleIncludable} actions={sampleRuleActions} /></Space></InApp> },
  '/spaces/rules/member': { label: 'A space’s rules, as a member', render: () => <InApp spaceId="website"><Space space={sampleSpace.open} view="rules"><Rules space={sampleSpace.open} rules={sampleRules.filter((rule) => rule.spaceId !== 'northwind' && rule.includedIn?.spaceId !== 'northwind').map((rule) => ({ ...rule, spaceId: rule.spaceId === 'acme' && !rule.shared ? 'website' : rule.spaceId }))} includable={sampleIncludable} actions={sampleRuleActions} /></Space></InApp> },
  '/spaces/rules/from-above': { label: 'Rules from a space you can’t open', render: () => <InApp spaceId="website"><Space space={sampleSpace.fromAbove} view="rules"><Rules space={sampleSpace.fromAbove} rules={sampleRules.filter((rule) => rule.spaceId === 'acme' && rule.shared).map((rule) => ({ ...rule, spaceName: null }))} actions={sampleRuleActions} /></Space></InApp> },
  '/spaces/rules/personal': { label: 'Your personal rules', render: () => <InApp spaceId="personal"><Space space={sampleSpace.personal} view="rules"><Rules space={sampleSpace.personal} rules={sampleRules.filter((rule) => rule.personal)} actions={sampleRuleActions} /></Space></InApp> },
  '/spaces/rules/new': { label: 'Rules in a new space', render: () => <InApp spaceId="acme"><Space space={sampleSpace.root} view="rules"><Rules space={sampleSpace.root} rules={[]} actions={sampleRuleActions} /></Space></InApp> },
  '/spaces/skills': { label: 'A space’s skills', render: () => <InApp spaceId="northwind"><Space space={sampleSpace.closed} view="skills"><Skills space={sampleSpace.closed} skills={sampleSkills} hidden={sampleHiddenSkills} waiting={sampleWaitingSkills} includable={sampleIncludable} actions={sampleRuleActions} /></Space></InApp> },
  '/skill': { label: 'A skill', render: () => <InApp spaceId="northwind"><Skill skill={sampleSkill} /></InApp> },
  '/spaces/tasks': { label: 'A space’s tasks', render: () => <InApp spaceId="northwind"><Space space={sampleSpace.closed} view="tasks"><Tasks space={sampleSpace.closed} data={sampleTasks} actions={{ add: notSaved, done: notSaved, share: notSaved }} now={new Date('2026-10-20T10:00:00+02:00')} /></Space></InApp> },
  '/spaces/tasks/empty': { label: 'A space with no tasks', render: () => <InApp spaceId="acme"><Space space={sampleSpace.root} view="tasks"><Tasks space={sampleSpace.root} data={{ open: [], done: [] }} actions={{ add: notSaved, done: notSaved, share: notSaved }} /></Space></InApp> },
  '/connections': { label: 'Your connections: a mailbox, Slack and Linear', render: () => <InApp route={{ name: 'connections' }}><YourConnections data={sampleYours} listing={sampleListing} signInAgain={sampleSignInAgain} /></InApp> },
  '/connections/empty': { label: 'Your connections, with nothing connected yet', render: () => <InApp route={{ name: 'connections' }}><YourConnections data={{ connections: [] }} listing={sampleListing} /></InApp> },
  '/connections/many': { label: 'Your connections, years in: 54, two of which need you', render: () => <InApp route={{ name: 'connections' }} needs={2}><YourConnections data={manyYours} listing={sampleListing} signInAgain={sampleSignInAgain} /></InApp> },
  '/connections/needs-you': { label: 'Your connections, with two that need you', render: () => <InApp route={{ name: 'connections' }} needs={2}><YourConnections data={sampleYoursNeedingYou} listing={sampleListing} signInAgain={sampleSignInAgain} /></InApp> },
  '/connections/search-none': { label: 'Searching your connections, with nothing found', render: () => <InApp route={{ name: 'connections' }} needs={2}><YourConnections data={manyYours} listing={sampleListing} signInAgain={sampleSignInAgain} search={{ words: 'jira' }} /></InApp> },
  '/connections/back-expired': { label: 'Your connections, back from a sign-in that expired', render: () => <InApp route={{ name: 'connections' }}><YourConnections data={sampleYours} listing={sampleListing} notice="expired" /></InApp> },
  '/connections/mailbox': { label: 'A mailbox and its calendar, which Homing acts for', render: () => <SampleConnection data={sampleMailboxPage} /> },
  '/connections/mailbox/calendar': { label: 'A mailbox’s calendar', render: () => <SampleConnection data={sampleMailboxPage} part="calendar" /> },
  '/connections/mailbox/reading': { label: 'A mailbox Homing only reads, not acting yet', render: () => <SampleConnection data={sampleReadingPage} /> },
  '/connections/mailbox/acting-lost': { label: 'A mailbox whose calendar Microsoft no longer lets Homing use', render: () => <SampleConnection data={sampleActingLostPage} part="calendar" needs={1} /> },
  '/connections/mailbox/needs-you': { label: 'A mailbox Microsoft stopped letting Homing into', render: () => <SampleConnection data={sampleMailboxNeedsYouPage} needs={1} /> },
  '/connections/mailbox/unused': { label: 'A mailbox used in no space yet', render: () => <SampleConnection data={sampleUnusedPage} /> },
  '/connections/mailbox/disconnecting': { label: 'Disconnecting a mailbox, which asks first', render: () => <SampleConnection data={sampleMailboxPage} disconnecting /> },
  '/connections/mailbox/connected': { label: 'A mailbox, just after signing in again', render: () => <SampleConnection data={sampleMailboxPage} notice="connected" /> },
  '/connections/mailbox/done': { label: 'Done for you lately, all 20 it keeps', render: () => <SampleConnection data={sampleMailboxPage} allDone /> },
  '/connections/mailbox/signature': { label: 'A mailbox without a signature, whose field suggests the one its sent emails share', render: () => <SampleConnection data={withSignature(null)} /> },
  '/connections/mailbox/signature/web': { label: 'A suggestion with a logo from the web, and an image Homing left out', render: () => <SampleConnection data={withSignature(null)} actions={{ ...sampleConnectionPageActions(), parts: { ...sampleConnectionActions, suggestSignature: async () => sampleWebSignature } }} /> },
  '/connections/mailbox/signature/too-long': { label: 'A mailbox whose sent emails end with more than a signature', render: () => <SampleConnection data={withSignature(null)} actions={{ ...sampleConnectionPageActions(), parts: { ...sampleConnectionActions, suggestSignature: async () => ({ none: 'too long' as const }) } }} /> },
  '/connections/mailbox/signature/saved': { label: 'A mailbox with its signature saved, logo and all', render: () => <SampleConnection data={withSignature(sampleSignature)} /> },
  '/connections/mailbox/signature/text': { label: 'A mailbox with a signature written as text', render: () => <SampleConnection data={withSignature(samplePlainSignature)} /> },
  '/connections/mailbox/signature/none': { label: 'A mailbox whose sent emails share no signature to suggest', render: () => <SampleConnection data={withSignature(null)} actions={{ ...sampleConnectionPageActions(), parts: { ...sampleConnectionActions, suggestSignature: async () => ({ none: 'none shared' as const }) } }} /> },
  '/connections/gmail': { label: 'A Gmail mailbox and its Google Calendar, which Homing acts for', render: () => <SampleConnection data={sampleGmailPage} /> },
  '/connections/gmail/calendar': { label: 'A Gmail mailbox’s Google Calendar', render: () => <SampleConnection data={sampleGmailPage} part="calendar" /> },
  '/connections/gmail/needs-you': { label: 'A Gmail mailbox Google stopped letting Homing into', render: () => <SampleConnection data={sampleGmailNeedsYouPage} needs={1} /> },
  '/connections/gmail/not-allowed': { label: 'A Gmail mailbox Homing only reads, back from Google not letting Homing act', render: () => <SampleConnection data={gmailReading} notice="not-allowed" /> },
  '/connections/gmail/signature/none': { label: 'A Gmail mailbox with no signature saved in Gmail to suggest', render: () => <SampleConnection data={sampleGmailPage} actions={{ ...sampleConnectionPageActions(), parts: { ...sampleConnectionActions, suggestSignature: async () => ({ none: 'none saved' as const }) } }} /> },
  '/connections/slack': { label: 'Your Slack, with two conversations never read, signed in with your own app, offered to Acme', render: () => <SampleConnection data={sampleSlackPage} /> },
  '/connections/slack/never-read-many': {
    label: 'Your Slack, in hundreds of conversations, more than Homing could name at once',
    render: () => <SampleConnection data={sampleSlackPage} actions={{ ...sampleConnectionPageActions(), parts: { ...sampleConnectionActions, conversations: (_place, words) => conversationsNamed(manyConversations, true, words) } }} />,
  },
  '/connections/slack/never-read-empty': { label: 'Your Slack, with nothing on its never-read list', render: () => <SampleConnection data={{ ...sampleSlackPage, parts: [{ ...sampleSlackPage.parts[0], neverRead: [] }] }} /> },
  '/connections/slack/offered': { label: 'Your Slack, signed in with an app offered to you', render: () => <SampleConnection data={sampleOfferedSlackPage} /> },
  '/connections/slack/no-app': { label: 'Your Slack, with no app left for its workspace', render: () => <SampleConnection data={sampleNoAppSlackPage} /> },
  '/connections/service': { label: 'A service just connected, with ten tools and nothing running without asking', render: () => <SampleConnection data={sampleNewServicePage} notice="used" actions={serviceSample('new', sampleServiceTools)} /> },
  '/connections/service/all': { label: 'A service’s ten tools, opened with See all', render: () => <SampleConnection data={sampleNewServicePage} notice="used" actions={serviceSample('new', sampleServiceTools)} showing={{ all: true }} /> },
  '/connections/service/many': { label: 'A service with 173 tools under What only reads, with five set apart', render: () => <SampleConnection data={sampleTripletexPage} actions={serviceSample('reading', tripletexReading)} /> },
  '/connections/service/many/nothing': { label: 'A service with 173 tools under Nothing, with none set apart', render: () => <SampleConnection data={sampleTripletexPage} actions={serviceSample('nothing', tripletexNothing)} /> },
  '/connections/service/many/everything': { label: 'A service with 173 tools under Everything, with two taken back', render: () => <SampleConnection data={sampleTripletexPage} actions={serviceSample('everything', tripletexEverything)} /> },
  '/connections/service/many/confirm': { label: 'Choosing Everything, which asks first', render: () => <SampleConnection data={sampleTripletexPage} actions={serviceSample('reading', tripletexReading)} showing={{ asking: { what: 'everything' } }} /> },
  '/connections/service/many/later': { label: 'Letting the choice cover tools the server adds or changes later, which asks first', render: () => <SampleConnection data={sampleTripletexPage} actions={serviceSample('reading', tripletexReading)} showing={{ asking: { what: 'later' } }} /> },
  '/connections/service/many/later-on': { label: 'Later tools let in, with what the server added and changed, and when', render: () => <SampleConnection data={sampleTripletexPage} actions={serviceSample('later-on', tripletexLaterOn)} showing={{ noticed: true }} /> },
  '/connections/service/many/changed': { label: 'Tools the server changed since you allowed them, as one notice', render: () => <SampleConnection data={sampleTripletexPage} actions={serviceSample('changed', tripletexChanged)} /> },
  '/connections/service/many/changed/open': { label: 'The notice opened, with one tool that lost its only-reads mark', render: () => <SampleConnection data={sampleTripletexPage} actions={serviceSample('changed', tripletexChanged)} showing={{ notice: true }} /> },
  '/connections/service/many/added': { label: 'Tools the server added and changed, with Allow all asking first', render: () => <SampleConnection data={sampleTripletexPage} actions={serviceSample('added', tripletexAdded)} showing={{ asking: { what: 'again' } }} /> },
  '/connections/service/many/search': { label: 'Setting a tool apart: searching a service’s tools', render: () => <SampleConnection data={sampleTripletexPage} actions={serviceSample('reading', tripletexReading)} showing={{ words: 'payment' }} /> },
  '/connections/service/many/search-none': { label: 'A search of a service’s tools that finds nothing', render: () => <SampleConnection data={sampleTripletexPage} actions={serviceSample('reading', tripletexReading)} showing={{ words: 'payroll' }} /> },
  '/connections/service/many/allow': { label: 'Always allow on a tool that changes something, which asks first', render: () => <SampleConnection data={sampleTripletexPage} actions={serviceSample('reading', tripletexReading)} showing={{ words: 'send', asking: { what: 'tool', at: 'found send_invoice' } }} /> },
  '/connections/service/many/set-apart': { label: 'Before a first choice: tools allowed one by one, set apart under Nothing', render: () => <SampleConnection data={sampleTripletexPage} actions={serviceSample('before', tripletexBeforeChoosing)} /> },
  '/connections/service/loading': { label: 'A service’s page asking its server what it can do', render: () => <SampleConnection data={sampleTripletexPage} actions={serviceSample('loading', 'never')} /> },
  '/connections/service/unreachable': { label: 'A service Homing couldn’t reach', render: () => <SampleConnection data={sampleTripletexPage} actions={serviceSample('unreachable', { problem: 'unreachable' })} /> },
  '/connections/service/busy': { label: 'A service Homing asked as often as it does in an hour', render: () => <SampleConnection data={sampleTripletexPage} actions={serviceSample('busy', { problem: 'busy', minutes: 12 })} /> },
  '/connections/service/no-tools': { label: 'A service whose server lists no tools', render: () => <SampleConnection data={sampleTripletexPage} actions={serviceSample('none', { ...tripletexNothing, tools: [], leftOut: 0 })} /> },
  '/connections/service/no-marks': { label: 'A server that marks none of its tools as only reading', render: () => <SampleConnection data={sampleByAddressPage} actions={serviceSample('unmarked', unmarkedServiceTools)} /> },
  '/connections/service/stale': { label: 'A service whose tools changed while its page was open', render: () => <SampleConnection data={sampleTripletexPage} actions={serviceSample('reading', tripletexReading)} showing={{ stale: true }} /> },
  '/connections/service/by-address': { label: 'A service connected by the address of its MCP server', render: () => <SampleConnection data={sampleByAddressPage} /> },
  '/connections/service/needs-you': { label: 'A service that needs you to sign in', render: () => <SampleConnection data={{ ...sampleServicePage, status: 'needs attention', needs: 'sign in' }} needs={1} /> },
  '/connections/github': { label: 'A GitHub account, with repositories in two spaces', render: () => <SampleConnection data={sampleGitHubPage} /> },
  '/connections/github/choosing': { label: 'Back from GitHub, choosing repositories for Acme', render: () => <SampleConnection data={sampleGitHubPage} notice="connected" choose="acme" actions={sampleConnectionPageActions({ places: sampleRepositoriesInAcme })} /> },
  '/connections/github/which': { label: 'Back from GitHub, asking which space the repositories are for', render: () => <SampleConnection data={sampleGitHubPage} notice="connected" /> },
  '/connections/github/many': { label: 'Choosing among many repositories, with a filter', render: () => <SampleConnection data={sampleGitHubPage} choose="acme" actions={sampleConnectionPageActions({ places: manyRepositories })} /> },
  '/connections/github/cut': { label: 'Choosing among more repositories than Homing lists at once', render: () => <SampleConnection data={sampleGitHubPage} choose="acme" actions={sampleConnectionPageActions({ places: manyRepositories, cut: true })} /> },
  '/connections/github/none': { label: 'A GitHub account that reaches no repositories Homing may read', render: () => <SampleConnection data={sampleGitHubPage} choose="acme" actions={sampleConnectionPageActions({ places: [] })} /> },
  '/connections/github/more': { label: 'Back from letting Homing into more repositories on GitHub', render: () => <SampleConnection data={sampleGitHubPage} notice="more" choose="acme" actions={sampleConnectionPageActions({ places: sampleRepositoriesInAcme })} /> },
  '/connections/github/requested': { label: 'Back from GitHub, where installing became a request to the organization’s owners', render: () => <SampleConnection data={sampleGitHubPage} notice="requested" choose="acme" actions={sampleConnectionPageActions({ places: [] })} /> },
  '/connections/github/unanswered': { label: 'GitHub not answering, with how long to wait', render: () => <SampleConnection data={sampleGitHubPage} choose="acme" actions={sampleConnectionPageActions({ problem: 'GitHub didn’t answer. Try again in 30 seconds.' })} /> },
  '/connections/github/removing': { label: 'GitHub, Remove from Acme asking first', render: () => <SampleConnection data={sampleGitHubPage} removingFrom="acme" /> },
  '/connections/github/needs-you': { label: 'GitHub stopped letting Homing in', render: () => <SampleConnection data={{ ...sampleGitHubPage, status: 'needs attention', needs: 'sign in' }} needs={1} /> },
  '/home/connection-needs-you': { label: 'Home, with changes waiting and connections that need you', render: () => <InApp waiting={3} needs={2}><Home data={{ name: 'Ana Berg', waiting: sampleWaiting, assistants: 2, mcpUrl: sampleAccount.mcpUrl, changes: sampleChanges.slice(0, 3), moreChanges: true, connections: sampleYoursNeedingYou.connections.filter((connection) => connection.needs) }} signInAgain={sampleSignInAgain} /></InApp> },
  '/connections/add': { label: 'Add a connection: the services this Homing can connect', render: () => <InApp route={{ name: 'catalog' }}><Catalog data={sampleCatalog} /></InApp> },
  '/connections/add/in-space': { label: 'Add a connection, started in Acme, with yours already first', render: () => <InApp route={{ name: 'catalog' }}><Catalog data={sampleCatalogInAcme} space={acme} use={notUsed} /></InApp> },
  '/connections/add/search-none': { label: 'Add a connection, with a search that finds nothing', render: () => <InApp route={{ name: 'catalog' }}><Catalog data={sampleCatalog} search={{ words: 'jira' }} /></InApp> },
  '/connections/add/nothing-native': { label: 'Add a connection on a Homing not set up for Microsoft 365, Google or GitHub, for whoever looks after it', render: () => <InApp route={{ name: 'catalog' }} looksAfterHoming><Catalog data={sampleCatalogNothingNative} /></InApp> },
  '/connections/add/nothing-native/member': { label: 'The same, for everyone else', render: () => <InApp route={{ name: 'catalog' }}><Catalog data={{ ...sampleCatalogNothingNative, notSetUp: [] }} /></InApp> },
  '/connections/add/linear': { label: 'Connect Linear to Homing?', render: () => <SampleAdd entry={{ ...listedEntry('linear'), yours: [] }} /> },
  '/connections/add/linear/yours': { label: 'Connect Linear, with two of yours there already', render: () => <SampleAdd entry={listedEntry('linear')} /> },
  '/connections/add/linear/in-space': { label: 'Connect Linear, started in Acme', render: () => <SampleAdd entry={{ ...listedEntry('linear'), yours: [] }} space={acme} /> },
  '/connections/add/linear/moved': { label: 'Connect Linear, whose server now names another sign-in', render: () => <SampleAdd entry={{ ...listedEntry('linear'), yours: [] }} initial={{ signIn: { at: 'auth.linear.app', server: 'mcp.linear.app/mcp', go: () => {} } }} /> },
  '/connections/add/tripletex': { label: 'Connect Tripletex, which asks something of you first', render: () => <SampleAdd entry={{ ...listedEntry('tripletex'), yours: [] }} /> },
  '/connections/add/intercom': { label: 'Connect Intercom, with servers by region', render: () => <SampleAdd entry={listedEntry('intercom')} /> },
  '/connections/add/microsoft': { label: 'Connect Microsoft 365, choosing what Homing may do', render: () => <SampleAdd entry={{ ...listedEntry('microsoft-365'), yours: [] }} /> },
  '/connections/add/microsoft/declined': { label: 'Back from Microsoft, not allowed', render: () => <SampleAdd entry={{ ...listedEntry('microsoft-365'), yours: [] }} notice="declined" /> },
  '/connections/add/google': { label: 'Connect Google, choosing what Homing may do', render: () => <SampleAdd entry={{ ...listedEntry('google'), yours: [] }} /> },
  '/connections/add/google/declined': { label: 'Back from Google, not allowed to read mail', render: () => <SampleAdd entry={{ ...listedEntry('google'), yours: [] }} notice="declined" /> },
  '/connections/add/slack': { label: 'Connect Slack, with no app of yours yet', render: () => <SampleAdd entry={slackWith([], false)} /> },
  '/connections/add/slack/set-up': { label: 'Connect Slack: setting it up for a workspace, in three steps', render: () => <SampleAdd entry={slackWith([], false)} settingUp={{ clientId: '', clientSecret: '' }} /> },
  '/connections/add/slack/wrong-paste': { label: 'Connect Slack: a Client ID that isn’t one', render: () => <SampleAdd entry={slackWith([], false)} settingUp={{ clientId: 'A07HOMING', clientSecret: 'f3b1c9d2e8a74f5b9c0d1e2f3a4b5c6d' }} initial={{ problem: { field: 'clientId', message: 'That isn’t a Client ID from Slack. Copy it from Basic Information, App Credentials.' } }} /> },
  '/connections/add/slack/waiting': { label: 'Connect Slack: an app waiting for its first sign-in', render: () => <SampleAdd entry={slackWith([{ id: 'app-new', address: null, waiting: true, mine: true, by: null, offered: null, dormant: false, offerTo: [] }], false)} /> },
  '/connections/add/slack/yours': { label: 'Connect Slack: your app for acme.slack.com, ready to sign in', render: () => <SampleAdd entry={listedEntry('slack')} /> },
  '/connections/add/slack/offered': { label: 'Connect Slack: your app, and one offered to you', render: () => <SampleAdd entry={slackWith([anasSlackApp(), carasSlackApp])} /> },
  '/connections/add/slack/offer': { label: 'Connect Slack: offering your app, asked first', render: () => <SampleAdd entry={slackWith([anasSlackApp(), carasSlackApp])} asking={{ app: 'app-acme', asking: 'offer' }} /> },
  '/connections/add/slack/offered-yours': { label: 'Connect Slack: your app, offered to Acme’s members', render: () => <SampleAdd entry={slackWith([anasSlackApp({ id: 'acme', name: 'Acme' })])} /> },
  '/connections/add/slack/offered-not-now': { label: 'Connect Slack: your app, offered to a space you can’t open now', render: () => <SampleAdd entry={slackWith([anasSlackApp(null, true)])} /> },
  '/connections/add/slack/stop-offering': { label: 'Connect Slack: no longer offering your app, asked first', render: () => <SampleAdd entry={slackWith([anasSlackApp({ id: 'acme', name: 'Acme' })])} asking={{ app: 'app-acme', asking: 'stop' }} /> },
  '/connections/add/slack/another-workspace': { label: 'Back from Slack, signed in to another workspace than the app’s', render: () => <SampleAdd entry={listedEntry('slack')} notice="another-workspace" at="acme.slack.com" /> },
  '/connections/add/slack/app': { label: 'Back from Slack, which didn’t accept the app', render: () => <SampleAdd entry={listedEntry('slack')} notice="app" /> },
  '/connections/add/github': { label: 'Connect GitHub', render: () => <SampleAdd entry={listedEntry('github')} /> },
  '/connections/add/address': { label: 'Connect a service by its address', render: () => <InApp route={{ name: 'add connection', id: 'address' }}><ConnectByAddress start={sampleStart} /></InApp> },
  '/connections/add/address/sign-in': { label: 'Connecting by its address: where you’ll sign in', render: () => <InApp route={{ name: 'add connection', id: 'address' }}><ConnectByAddress start={sampleStart} initial={{ address: 'https://mcp.wiki.acme.no/mcp', name: 'Acme’s wiki', step: { signIn: { at: 'auth.wiki.acme.no', server: 'mcp.wiki.acme.no/mcp', go: () => {} } } }} /></InApp> },
  '/connections/add/address/refused': { label: 'Connecting by its address: a server Homing can’t connect', render: () => <InApp route={{ name: 'add connection', id: 'address' }}><ConnectByAddress start={sampleStart} initial={{ address: 'http://wiki.acme.no:8080/mcp', name: 'Acme’s wiki', step: { problem: { field: 'address', message: 'Homing connects only to an address that starts with https:// and has no port number.' } } }} /></InApp> },
  '/connections/add/address/yours': { label: 'Connecting by its address: one you have there already', render: () => <InApp route={{ name: 'add connection', id: 'address' }}><ConnectByAddress space={acme} start={sampleStart} use={notUsed} initial={{ address: 'https://mcp.wiki.acme.no/mcp', name: 'Wiki', step: { existing: [{ id: 'service-wiki', name: 'Acme’s wiki', address: 'mcp.wiki.acme.no/mcp' }] } }} /></InApp> },
  '/connections/where': { label: 'Linear is connected: where should your assistant use it?', render: () => <InApp route={{ name: 'where', id: 'linear' }}><Where data={sampleWhereLinear} spaces={sampleSpaces} place={notPlaced} /></InApp> },
  '/connections/where/microsoft': { label: 'A mailbox is connected: where should your assistant use it?', render: () => <InApp route={{ name: 'where', id: 'mailbox' }}><Where data={sampleWhereMailbox} spaces={sampleSpaces} place={notPlaced} /></InApp> },
  '/connections/where/many-spaces': { label: 'Choosing where, among a hundred spaces', render: () => <InApp route={{ name: 'where', id: 'linear' }} spaces={manySpaces}><Where data={sampleWhereLinear} spaces={manySpaces} place={notPlaced} /></InApp> },
  '/connections/where/personal': { label: 'Choosing where, with only your personal space', render: () => <InApp route={{ name: 'where', id: 'linear' }} spaces={sampleSpaces.filter((space) => space.personal)}><Where data={sampleWhereLinear} spaces={sampleSpaces.filter((space) => space.personal)} place={notPlaced} /></InApp> },
  '/spaces/connections': { label: 'A space’s connections: yours used there', render: () => <InApp spaceId="acme"><Space space={sampleSpace.root} view="connections"><Connections space={sampleSpace.root} data={sampleSpaceConnections} signInAgain={sampleSignInAgain} /></Space></InApp> },
  '/spaces/connections/empty': { label: 'A space where nothing of yours is used yet', render: () => <InApp spaceId="acme"><Space space={sampleSpace.root} view="connections"><Connections space={sampleSpace.root} data={{ connections: [] }} /></Space></InApp> },
  '/spaces/connections/many': { label: 'A space where 25 of yours are used, one of which needs you', render: () => <InApp spaceId="acme" needs={1}><Space space={sampleSpace.root} view="connections"><Connections space={sampleSpace.root} data={manySpaceConnections} signInAgain={sampleSignInAgain} /></Space></InApp> },
  '/spaces/connections/personal': { label: 'Your personal space’s connections', render: () => <InApp spaceId="personal"><Space space={sampleSpace.personal} view="connections"><Connections space={sampleSpace.personal} data={personalSpaceConnections} /></Space></InApp> },
  '/spaces/connections/connected': { label: 'A space’s connections, back from connecting Linear there', render: () => <InApp spaceId="acme"><Space space={sampleSpace.root} view="connections"><Connections space={sampleSpace.root} data={sampleSpaceConnections} notice="Linear is connected, and your assistant uses it in Acme." /></Space></InApp> },
  '/spaces/closed': { label: 'A closed space’s members', render: () => <InApp spaceId="northwind"><Space space={sampleSpace.closed} view="members"><Members space={sampleSpace.closed} /></Space></InApp> },
  '/spaces/open': { label: 'Members of a space open to everyone above it', render: () => <InApp spaceId="website"><Space space={sampleSpace.open} view="members"><Members space={sampleSpace.open} /></Space></InApp> },
  '/spaces/root': { label: 'Members of a space at the top, as its admin', render: () => <InApp spaceId="acme"><Space space={sampleSpace.root} view="members"><Members space={sampleSpace.root} actions={sampleMemberActions} /></Space></InApp> },
  '/spaces/kitchen': { label: 'A space in your personal space', render: () => <InApp spaceId="kitchen"><Space space={sampleSpace.kitchen} view="rules"><Rules space={sampleSpace.kitchen} rules={sampleRules.filter((rule) => rule.personal)} actions={sampleRuleActions} /></Space></InApp> },
  '/spaces/new': { label: 'Starting a space', render: () => <InApp route={{ name: 'new space' }}><NewSpace spaces={sampleSpaces} create={notCreated} onCreated={() => {}} onCancel={() => {}} /></InApp> },
  '/spaces/import': { label: 'Importing a space', render: () => <InApp route={{ name: 'import space' }}><ImportSpace actions={sampleImport} onImported={() => {}} onCancel={() => {}} /></InApp> },
  '/spaces/import/preview': { label: 'Importing a space, what it brings', render: () => <InApp route={{ name: 'import space' }}><ImportSpace actions={sampleImport} onImported={() => {}} onCancel={() => {}} shown={sampleImportPreview} /></InApp> },
  '/spaces/import/sending': { label: 'Importing a space, while the file is sent', render: () => <InApp route={{ name: 'import space' }}><ImportSpace actions={sampleImport} onImported={() => {}} onCancel={() => {}} underWay={{ doing: 'sending', fraction: 0.42, file: new File([new Uint8Array(10)], 'northwind-2026-10-18.zip') }} /></InApp> },
  '/spaces/import/waiting': { label: 'Importing a space, waiting its turn to be read', render: () => <InApp route={{ name: 'import space' }}><ImportSpace actions={sampleImport} onImported={() => {}} onCancel={() => {}} underWay={{ doing: 'waiting', fraction: 0, file: new File([new Uint8Array(10)], 'northwind-2026-10-18.zip') }} /></InApp> },
  '/spaces/import/returning': { label: 'Importing a space, back while it runs', render: () => <InApp route={{ name: 'import space' }}><ImportSpace actions={{ ...sampleImport, progress: async () => ({ state: 'importing', name: 'Northwind', done: 63, total: 100 }) }} onImported={() => {}} onCancel={() => {}} /></InApp> },
  '/spaces/import/failed': { label: 'Importing a space, back after it failed', render: () => <InApp route={{ name: 'import space' }}><ImportSpace actions={{ ...sampleImport, progress: async () => ({ state: 'failed', message: 'The import stopped before it was done, so nothing of it was kept. Try again.' }) }} onImported={() => {}} onCancel={() => {}} /></InApp> },
  '/spaces/import/importing': { label: 'Importing a space, under way', render: () => <InApp route={{ name: 'import space' }}><ImportSpace actions={sampleImport} onImported={() => {}} onCancel={() => {}} shown={sampleImportPreview} underWay={{ doing: 'importing', fraction: 0.63, file: new File([new Uint8Array(10)], 'northwind-2026-10-18.zip') }} /></InApp> },
  '/spaces/new/in': { label: 'Starting a space in Acme', render: () => <InApp route={{ name: 'new space' }}><NewSpace spaces={sampleSpaces} start="acme" create={notCreated} onCreated={() => {}} onCancel={() => {}} /></InApp> },
  '/spaces/settings/personal': { label: 'Sharing a space from your personal space', render: () => <InApp spaceId="kitchen"><Space space={sampleSpace.kitchen} view="settings"><SpaceSettings space={sampleSpace.kitchen} rename={async () => 'Samples don’t save anything.'} share={sampleShareSpace} /></Space></InApp> },
  '/spaces/settings': { label: 'A space’s settings, for its admins', render: () => <InApp spaceId="northwind"><Space space={sampleSpace.closed} view="settings"><SpaceSettings space={sampleSpace.closed} rename={async () => 'Samples don’t save anything.'} archive={async () => 'Samples don’t save anything.'} modelProcessing={async () => 'Samples don’t save anything.'} /></Space></InApp> },
  '/spaces/settings/model-off': { label: 'A space’s settings, with model processing off', render: () => <InApp spaceId="northwind"><Space space={sampleSpace.closed} view="settings"><SpaceSettings space={{ ...sampleSpace.closed, modelProcessing: sampleModelOff }} rename={async () => 'Samples don’t save anything.'} archive={async () => 'Samples don’t save anything.'} modelProcessing={async () => 'Samples don’t save anything.'} /></Space></InApp> },
  '/spaces/settings/model-off-above': { label: 'A space’s settings, with model processing off in the space above', render: () => <InApp spaceId="website"><Space space={sampleSpace.open} view="settings"><SpaceSettings space={{ ...sampleSpace.open, admin: true, modelProcessing: sampleModelOffAbove }} modelProcessing={async () => 'Samples don’t save anything.'} /></Space></InApp> },
  '/spaces/settings/model-kept-off': { label: 'A space’s settings, with model processing kept off there and off above', render: () => <InApp spaceId="website"><Space space={sampleSpace.open} view="settings"><SpaceSettings space={{ ...sampleSpace.open, admin: true, modelProcessing: sampleModelKeptOff }} modelProcessing={async () => 'Samples don’t save anything.'} /></Space></InApp> },
  '/spaces/settings/no-model': { label: 'A space’s settings, on a Homing without a model', render: () => <InApp spaceId="northwind"><Space space={sampleSpace.closed} view="settings"><SpaceSettings space={{ ...sampleSpace.closed, model: null }} modelProcessing={async () => 'Samples don’t save anything.'} /></Space></InApp> },
  '/spaces/settings/member': { label: 'A space’s settings, for a member', render: () => <InApp spaceId="website"><Space space={sampleSpace.open} view="settings"><SpaceSettings space={sampleSpace.open} /></Space></InApp> },
  '/spaces/settings/own': { label: 'Your personal space’s settings', render: () => <InApp spaceId="personal"><Space space={sampleSpace.personal} view="settings"><SpaceSettings space={sampleSpace.personal} /></Space></InApp> },
  '/spaces/settings/archived': {
    label: 'An archived space’s settings',
    render: () => {
      const space = { ...sampleSpace.closed, id: 'rebrand', name: 'Rebrand 2025', archived: true, archive: { at: '2026-09-30T14:00:00+02:00', by: 'Cara Lund', you: false, with: null } };
      return <InApp spaceId="rebrand"><Space space={space} view="settings"><SpaceSettings space={space} rename={async () => 'Samples don’t save anything.'} archive={async () => 'Samples don’t save anything.'} deletion={{ takes: sampleDeletionRefused, remove: async () => 'Samples don’t save anything.' }} /></Space></InApp>;
    },
  },
  '/spaces/settings/archived/only-you': {
    label: 'An archived space’s settings, when only you can open it, to delete it',
    render: () => {
      const space = { ...sampleSpace.closed, id: 'rebrand', name: 'Rebrand 2025', archived: true, members: [sampleSpace.closed.members[0]], archive: { at: '2026-09-30T14:00:00+02:00', by: null, you: true, with: null } };
      return <InApp spaceId="rebrand"><Space space={space} view="settings"><SpaceSettings space={space} rename={async () => 'Samples don’t save anything.'} archive={async () => 'Samples don’t save anything.'} deletion={{ takes: sampleDeletion, remove: async () => 'Samples don’t save anything.' }} /></Space></InApp>;
    },
  },
  '/spaces/from-above': { label: 'Members of a space whose parent you can’t open', render: () => <InApp spaceId="website"><Space space={sampleSpace.fromAbove} view="members"><Members space={sampleSpace.fromAbove} /></Space></InApp> },
  '/account': { label: 'Your account', render: () => <InApp route={{ name: 'account' }}><Account account={sampleAccount} model={sampleModelUse} /></InApp> },
  '/account/model-paused': { label: 'Your account, with learning paused at the limit', render: () => <InApp route={{ name: 'account' }}><Account account={sampleAccount} model={{ ...sampleModelUse, pausedAt: '2026-10-23T16:40:00Z' }} /></InApp> },
  '/account/model-unused': { label: 'Your account, before Homing’s model did anything for you', render: () => <InApp route={{ name: 'account' }}><Account account={sampleAccount} model={{ ...sampleModelUse, uses: [] }} /></InApp> },
  '/account/admin': { label: 'Your account, looking after Homing', render: () => <InApp route={{ name: 'account' }} looksAfterHoming><Account account={{ ...sampleAccount, instanceAdmin: true }} /></InApp> },
  '/admin': { label: 'Looking after Homing', render: () => <InApp route={{ name: 'admin' }} looksAfterHoming><Admin data={sampleAdmin} invite={sampleInvite} setModelLimit={async () => 'Samples don’t save anything.'} /></InApp> },
  '/admin/model-paused': { label: 'Looking after Homing, with learning paused at the limit', render: () => <InApp route={{ name: 'admin' }} looksAfterHoming><Admin data={{ ...sampleAdmin, model: { ...sampleModelSpending, spent: 19.9874, underWay: 0, pausedAt: '2026-10-23T16:40:00Z', people: [{ name: 'Ana Berg', calls: 3104, cost: 11.2043, you: true }, { name: 'Cara Lund', calls: 2210, cost: 8.2953, you: false }, { name: 'Jon Dahl', calls: 61, cost: 0.4878, you: false }] } }} invite={sampleInvite} setModelLimit={async () => 'Samples don’t save anything.'} /></InApp> },
  '/admin/no-model': { label: 'Looking after Homing, without a model', render: () => <InApp route={{ name: 'admin' }} looksAfterHoming><Admin data={{ ...sampleAdmin, model: null }} invite={sampleInvite} /></InApp> },
  '/admin/no-email': { label: 'Looking after Homing, without email', render: () => <InApp route={{ name: 'admin' }} looksAfterHoming><Admin data={{ ...sampleAdmin, email: { sends: false, from: null } }} invite={sampleInvite} /></InApp> },
  '/account/password': { label: 'Your account, with a password', render: () => <InApp route={{ name: 'account' }}><Account account={{ ...sampleAccount, password: true, passkeys: [] }} /></InApp> },
  '/account/recovered': { label: 'Signed in with a sign-in link', render: () => <InApp route={{ name: 'account' }}><Account account={sampleAccount} notice="recovered" /></InApp> },
  '/recover': { label: 'Can’t sign in', render: () => <Recover recovery="email" /> },
  '/recover/sent': { label: 'Can’t sign in: link sent', render: () => <Recover recovery="email" initial="sent" /> },
  '/recover/operator': { label: 'Can’t sign in, without email', render: () => <Recover recovery="operator" /> },
  '/connect': { label: 'Claude wants to use Homing as you', render: () => <Connect assistant={{ name: 'Claude', site: 'claude.ai' }} person="Ana Berg" /> },
  '/confirm': { label: 'Confirm a rule', render: () => <SampleConfirm proposal={proposal} /> },
  '/confirm/long': { label: 'Confirm a longer rule', render: () => <SampleConfirm proposal={longProposal} /> },
  '/confirm/private': { label: 'Confirm a rule only for you', render: () => <SampleConfirm proposal={{ ...proposal, shared: false }} /> },
  '/confirm/personal': { label: 'Confirm a rule in your personal space', render: () => <SampleConfirm proposal={personalProposal} /> },
  '/confirm/change': { label: 'Confirm changing a rule', render: () => <SampleConfirm proposal={changeProposal} /> },
  '/confirm/remove': { label: 'Confirm removing a rule', render: () => <SampleConfirm proposal={removeProposal} /> },
  '/confirm/send': { label: 'Confirm sending a reply Claude wrote', render: () => <SampleConfirm proposal={sendProposal} /> },
  '/confirm/send/laid-out': { label: 'Confirm sending an email with bold words, a list and a table', render: () => <SampleConfirm proposal={laidOutSendProposal} /> },
  '/confirm/send/forward': { label: 'Confirm sending a forward, with what it takes along', render: () => <SampleConfirm proposal={forwardProposal} /> },
  '/confirm/send/changed': { label: 'A draft changed in Outlook, which made it yours, found as you press Send', render: () => <SampleConfirm proposal={changedSendProposal} message="It was changed in Outlook, so the draft is yours now, and Homing won’t send it." /> },
  '/confirm/send/sent-from-outlook': { label: 'An email sent from Outlook while it waited', render: () => <SampleConfirm proposal={sentFromOutlookProposal} /> },
  '/confirm/send/sent': { label: 'An email sent', render: () => <SampleConfirm proposal={sentProposal} /> },
  '/confirm/send/gmail': { label: 'Confirm sending a reply Claude wrote in Gmail, from a personal account', render: () => <SampleConfirm proposal={gmailSendProposal} /> },
  '/confirm/send/gmail/changed': { label: 'A Gmail draft changed in Gmail while it waited, which made it yours', render: () => <SampleConfirm proposal={changedGmailProposal} /> },
  '/confirm/send/gmail/gone': { label: 'A Gmail draft gone from Gmail while it waited, sent or deleted there', render: () => <SampleConfirm proposal={goneGmailProposal} /> },
  '/confirm/send/gmail/declined': { label: 'A Gmail email you didn’t send, whose draft Homing deleted', render: () => <SampleConfirm proposal={declinedGmailProposal} /> },
  '/confirm/run': { label: 'Confirm running a tool Claude asked for, which changes something', render: () => <SampleConfirm proposal={runProposal} /> },
  '/confirm/run/nested': { label: 'Confirm running a tool whose arguments hold a list of people', render: () => <SampleConfirm proposal={nestedRunProposal} /> },
  '/confirm/run/reads': { label: 'Confirm running a tool its server marks as only reading', render: () => <SampleConfirm proposal={readsRunProposal} /> },
  '/confirm/run/allow': { label: 'Always allowing a tool that changes something, which asks first', render: () => <SampleConfirm proposal={runProposal} allowing /> },
  '/confirm/run/ran': { label: 'A tool run, and allowed from then on', render: () => <SampleConfirm proposal={ranProposal} /> },
  '/confirm/run/declined': { label: 'A tool you declined to run', render: () => <SampleConfirm proposal={declinedRunProposal} /> },
  '/confirm/run/changed': { label: 'A tool its server changed since it was shown, which can only be declined', render: () => <SampleConfirm proposal={changedRunProposal} /> },
  '/confirm/message': { label: 'Confirm sending a reply in a Slack thread Claude wrote', render: () => <SampleConfirm proposal={messageProposal} /> },
  '/confirm/message/channel': { label: 'Confirm sending a message in a Slack channel', render: () => <SampleConfirm proposal={channelMessageProposal} /> },
  '/confirm/message/direct': { label: 'Confirm starting a direct message in Slack with someone', render: () => <SampleConfirm proposal={directMessageProposal} /> },
  '/confirm/message/sent': { label: 'A message sent in Slack', render: () => <SampleConfirm proposal={sentMessageProposal} /> },
  '/confirm/message/refused': { label: 'A message Slack refused', render: () => <SampleConfirm proposal={refusedMessageProposal} /> },
  '/confirm/message/unclear': { label: 'A message Homing can’t tell went', render: () => <SampleConfirm proposal={unclearMessageProposal} /> },
  '/confirm/message/since': { label: 'A message waiting while others wrote in its thread', render: () => <SampleConfirm proposal={sinceMessageProposal} /> },
  '/confirm/message/answered': { label: 'A message that ended because you wrote there yourself', render: () => <SampleConfirm proposal={answeredMessageProposal} /> },
  '/confirm/message/changed': { label: 'A message that ended because the message it answers changed', render: () => <SampleConfirm proposal={changedMessageProposal} /> },
  '/confirm/message/expired': { label: 'A message nobody sent within a day', render: () => <SampleConfirm proposal={expiredMessageProposal} /> },
  '/confirm/message/replaced': { label: 'A message Claude replaced with a new one for the same place', render: () => <SampleConfirm proposal={replacedMessageProposal} /> },
  '/confirm/invitation': { label: 'Confirm sending a Teams meeting Claude prepared', render: () => <SampleConfirm proposal={invitationProposal} /> },
  '/confirm/invitation/passed': { label: 'An invitation whose start passed, which can only be declined', render: () => <SampleConfirm proposal={passedInvitationProposal} /> },
  '/confirm/invitation/sent': { label: 'An invitation sent', render: () => <SampleConfirm proposal={sentInvitationProposal} /> },
  '/confirm/invitation/update': { label: 'Confirm moving a meeting', render: () => <SampleConfirm proposal={updateProposal} /> },
  '/confirm/invitation/cancel': { label: 'Confirm cancelling a meeting', render: () => <SampleConfirm proposal={cancelProposal} /> },
  '/confirm/invitation/decline': { label: 'Confirm declining an invitation with a message', render: () => <SampleConfirm proposal={declineProposal} /> },
  '/confirm/invitation/meet': { label: 'Confirm sending a Meet call Claude prepared in Google Calendar, from a personal account', render: () => <SampleConfirm proposal={meetInvitationProposal} /> },
  '/confirm/invitation/meet-update': { label: 'Confirm moving a Google Calendar meeting, which takes its Meet link away', render: () => <SampleConfirm proposal={meetUpdateProposal} /> },
  '/confirm/changed': { label: 'Confirm: the rule changed meanwhile', render: () => <SampleConfirm proposal={changeProposal} message="This rule changed after you opened this page. Check the change again." /> },
  '/confirm/added': { label: 'Rule added', render: () => <SampleConfirm proposal={{ ...proposal, state: 'approved' }} /> },
  '/confirm/declined': { label: 'Rule not added', render: () => <SampleConfirm proposal={{ ...proposal, state: 'rejected' }} /> },
  '/confirm/include': { label: 'Confirm including another space’s rules', render: () => <SampleConfirm proposal={includeProposal} /> },
  '/confirm/include/skill': { label: 'Confirm including a skill', render: () => <SampleConfirm proposal={includeSkillProposal} /> },
  '/confirm/include/stop': { label: 'Confirm no longer including a space’s rules', render: () => <SampleConfirm proposal={excludeProposal} /> },
  '/confirm/include/closed': { label: 'A member’s include, for an admin who can’t open it', render: () => <SampleConfirm proposal={closedIncludeProposal} /> },
  '/confirm/include/stop/closed': { label: 'A member asks to stop including what an admin can’t open', render: () => <SampleConfirm proposal={closedExcludeProposal} /> },
  '/confirm/include/added': { label: 'Rules included', render: () => <SampleConfirm proposal={{ ...includeProposal, state: 'approved' }} /> },
  '/confirm/space': { label: 'Confirm a space Claude suggests', render: () => <SampleConfirm proposal={suggestedSpace} /> },
  '/confirm/space/asked': { label: 'Confirm a space you asked for that others would see', render: () => <SampleConfirm proposal={{ ...suggestedSpace, suggestion: { ...suggestedSpace.suggestion!, name: 'Intranet', who: 'with others', in: 'acme', asked: true, why: null } }} /> },
  '/confirm/space/created': { label: 'Suggested space created', render: () => <SampleConfirm proposal={{ ...suggestedSpace, state: 'approved', suggestion: { ...suggestedSpace.suggestion!, created: { id: 'kitchen', name: 'Home renovation', where: 'In your personal space. Only you have it.' } } }} /> },
  '/confirm/space/declined': { label: 'Suggested space declined', render: () => <SampleConfirm proposal={{ ...suggestedSpace, state: 'rejected' }} /> },
  '/confirm/publish': { label: 'Confirm sharing something with a space', render: () => <SampleConfirm proposal={publishProposal} /> },
  '/confirm/publish/beta': { label: 'Confirm sharing what rests on another client', render: () => <SampleConfirm proposal={{ ...publishProposal, publication: { ...publishProposal.publication!, hidden: [{ space: 'Beta', reference: null }], why: null } }} /> },
  '/confirm/publish/shared': { label: 'Shared with a space', render: () => <SampleConfirm proposal={{ ...publishProposal, state: 'approved' }} /> },
  '/confirm/convert': { label: 'Confirm sharing a space from your personal space', render: () => <SampleConfirm proposal={convertProposal} /> },
  '/confirm/archive': { label: 'Confirm archiving a space Claude suggests', render: () => <SampleConfirm proposal={archiveProposal} /> },
  '/confirm/move': { label: 'Confirm moving a space others have into another', render: () => <SampleConfirm proposal={moveProposal} /> },
  '/confirm/move/changed': { label: 'A move that changed since it was proposed, which can only be declined', render: () => <SampleConfirm proposal={changedMoveProposal} /> },
  '/confirm/move/done': { label: 'A space moved', render: () => <SampleConfirm proposal={{ ...moveProposal, state: 'approved' }} /> },
  '/confirm/move/kept': { label: 'A space kept where it is', render: () => <SampleConfirm proposal={{ ...moveProposal, state: 'rejected' }} /> },
  '/confirm/archive/done': { label: 'A space archived from a suggestion', render: () => <SampleConfirm proposal={{ ...archiveProposal, spaceId: 'rebrand', state: 'approved' }} /> },
  '/confirm/page-archive': { label: 'Confirm archiving a page others see, as Claude suggests', render: () => <SampleConfirm proposal={pageArchiveProposal} /> },
  '/confirm/page-archive/asked': { label: 'Confirm archiving a page others see, as you asked', render: () => <SampleConfirm proposal={{ ...pageArchiveProposal, page: { ...pageArchiveProposal.page!, asked: true, why: null } }} /> },
  '/confirm/page-archive/reopen': { label: 'Confirm reopening a page others see', render: () => <SampleConfirm proposal={{ ...pageArchiveProposal, action: 'reopen page', page: { ...pageArchiveProposal.page!, archived: true, asked: true, why: null } }} /> },
  '/confirm/page-archive/done': { label: 'A page archived from a suggestion', render: () => <SampleConfirm proposal={{ ...pageArchiveProposal, state: 'approved', page: { ...pageArchiveProposal.page!, archived: true } }} /> },
  '/confirm/page-archive/kept': { label: 'A page kept open', render: () => <SampleConfirm proposal={{ ...pageArchiveProposal, state: 'rejected' }} /> },
  '/confirm/page-archive/gone': { label: 'A page archived before deciding', render: () => <SampleConfirm proposal={{ ...pageArchiveProposal, page: { ...pageArchiveProposal.page!, archived: true } }} /> },
  '/confirm/task': { label: 'Confirm sharing a task with a space', render: () => <SampleConfirm proposal={taskProposal} /> },
  '/confirm/task/shared': { label: 'A task shared with a space', render: () => <SampleConfirm proposal={{ ...taskProposal, spaceId: 'acme', state: 'approved' }} /> },
  '/confirm/members': { label: 'Confirm adding someone to a space', render: () => <SampleConfirm proposal={memberProposal} /> },
  '/confirm/members/unknown': { label: 'Confirm adding an email nobody uses Homing with', render: () => <SampleConfirm proposal={{ ...memberProposal, member: { change: 'add', name: null, email: 'jon@northwind.example', found: false } }} /> },
  '/confirm/members/admin': { label: 'Confirm making someone an admin', render: () => <SampleConfirm proposal={{ ...memberProposal, member: { ...memberProposal.member!, change: 'make admin' } }} /> },
  '/confirm/members/remove': { label: 'Confirm removing someone from a space', render: () => <SampleConfirm proposal={{ ...memberProposal, member: { ...memberProposal.member!, change: 'remove' } }} /> },
  '/confirm/members/added': { label: 'Someone added', render: () => <SampleConfirm proposal={{ ...memberProposal, state: 'approved' }} /> },
  '/confirm/plan': { label: 'Confirm a plan: what goes in a space, someone to add and a rule', render: () => <SampleConfirm proposal={planProposal} /> },
  '/confirm/plan/new-space': { label: 'Confirm a plan that creates a space others would see', render: () => <SampleConfirm proposal={newSpacePlanProposal} /> },
  '/confirm/plan/blocked': { label: 'A plan with a change that can’t be made now', render: () => <SampleConfirm proposal={blockedPlanProposal} /> },
  '/confirm/plan/approved': { label: 'A plan approved', render: () => <SampleConfirm proposal={{ ...planProposal, state: 'approved' }} /> },
  '/confirm/removed': { label: 'Rule removed', render: () => <SampleConfirm proposal={{ ...removeProposal, state: 'approved', rule: { ...removeProposal.rule!, current: false } }} /> },
  '/confirm/expired': { label: 'Request expired', render: () => <SampleConfirm proposal={{ ...proposal, state: 'expired' }} /> },
  '/confirm/gone': { label: 'Rule removed before deciding', render: () => <SampleConfirm proposal={{ ...changeProposal, rule: { ...changeProposal.rule!, current: false } }} /> },
  '/card-preview': { label: 'Approval card in Claude and ChatGPT', render: () => <CardPreview /> },
  '/confirm/request': { label: 'Send a request to a space’s admins', render: () => <SampleConfirm proposal={requestProposal} /> },
  '/confirm/request/sent': { label: 'A request you sent, waiting for the admins', render: () => <SampleConfirm proposal={{ ...requestProposal, state: 'requested', request: { ...requestProposal.request!, sent: true } }} /> },
  '/confirm/request/not-emailed': { label: 'A request you sent, that the admins weren’t emailed about', render: () => <SampleConfirm proposal={{ ...requestProposal, state: 'requested', request: { ...requestProposal.request!, sent: true, emailed: false } }} /> },
  '/confirm/request/admin': { label: 'A member’s request, for an admin to decide', render: () => <SampleConfirm proposal={{ ...requestProposal, state: 'requested', request: { ...requestProposal.request!, by: 'Cara Lund', yours: false, sent: true } }} /> },
  '/confirm/request/unnamed': { label: 'A request from a member you share no space with', render: () => <SampleConfirm proposal={{ ...requestProposal, state: 'requested', request: { ...requestProposal.request!, by: null, yours: false, sent: true } }} /> },
  '/confirm/request/approved': { label: 'Your request, approved by an admin', render: () => <SampleConfirm proposal={{ ...requestProposal, state: 'approved', decidedBy: 'Jon Dahl', request: { ...requestProposal.request!, sent: true } }} /> },
  '/confirm/request/not-sent': { label: 'A request you didn’t send', render: () => <SampleConfirm proposal={{ ...requestProposal, state: 'rejected' }} /> },
  '/card-preview/request': { label: 'Approval card for a request', render: () => <CardPreview sample="request" /> },
  '/card-preview/long': { label: 'Approval card with a longer rule', render: () => <CardPreview sample="long" /> },
  '/card-preview/publish': { label: 'The card for sharing something', render: () => <CardPreview sample="publish" /> },
  '/card-preview/convert': { label: 'The card for sharing a space from your personal space', render: () => <CardPreview sample="convert" /> },
  '/card-preview/include': { label: 'The card for including another space’s rules', render: () => <CardPreview sample="include" /> },
  '/card-preview/archive': { label: 'The card for archiving a space', render: () => <CardPreview sample="archive" /> },
  '/card-preview/move': { label: 'The card for moving a space', render: () => <CardPreview sample="move" /> },
  '/card-preview/move-changed': { label: 'The card for a move that changed since it was proposed', render: () => <CardPreview sample="move-changed" /> },
  '/card-preview/page-archive': { label: 'The card for archiving a page others see', render: () => <CardPreview sample="page-archive" /> },
  '/card-preview/task': { label: 'The card for sharing a task', render: () => <CardPreview sample="task" /> },
  '/card-preview/members': { label: 'The card for adding someone to a space', render: () => <CardPreview sample="members" /> },
  '/card-preview/plan': { label: 'The card for a plan of several changes', render: () => <CardPreview sample="plan" /> },
  '/card-preview/plan-blocked': { label: 'The card for a plan with a change that can’t be made now', render: () => <CardPreview sample="plan-blocked" /> },
  '/card-preview/space': { label: 'The card for a space Claude suggests', render: () => <CardPreview sample="space" /> },
  '/card-preview/done': { label: 'The card after a change that needed no approval', render: () => <CardPreview sample="done" /> },
  '/card-preview/refused': { label: 'The card when Homing refused a change', render: () => <CardPreview sample="refused" /> },
  '/card-preview/send': { label: 'The card for sending an email', render: () => <CardPreview sample="send" /> },
  '/card-preview/send-laid-out': { label: 'The card for an email with bold words, a list and a table', render: () => <CardPreview sample="send-laid-out" /> },
  '/card-preview/send-changed': { label: 'The card for an email changed in Outlook, found as you press Send', render: () => <CardPreview sample="send-changed" /> },
  '/card-preview/send-gmail': { label: 'The card for sending a reply from Gmail', render: () => <CardPreview sample="send-gmail" /> },
  '/card-preview/send-gmail-gone': { label: 'The card for a Gmail draft gone from Gmail while it waited', render: () => <CardPreview sample="send-gmail-gone" /> },
  '/card-preview/message': { label: 'The card for sending a reply in a Slack thread', render: () => <CardPreview sample="message" /> },
  '/card-preview/message-channel': { label: 'The card for sending a message in a Slack channel', render: () => <CardPreview sample="message-channel" /> },
  '/card-preview/message-direct': { label: 'The card for starting a direct message in Slack', render: () => <CardPreview sample="message-direct" /> },
  '/card-preview/message-sent': { label: 'The card for a message sent in Slack', render: () => <CardPreview sample="message-sent" /> },
  '/card-preview/message-refused': { label: 'The card for a message Slack refused', render: () => <CardPreview sample="message-refused" /> },
  '/card-preview/message-unclear': { label: 'The card for a message Homing can’t tell went', render: () => <CardPreview sample="message-unclear" /> },
  '/card-preview/message-since': { label: 'The card for a message while others wrote in its thread', render: () => <CardPreview sample="message-since" /> },
  '/card-preview/message-answered': { label: 'The card for a message that ended because you wrote there yourself', render: () => <CardPreview sample="message-answered" /> },
  '/card-preview/message-changed': { label: 'The card for a message that ended because the message it answers changed', render: () => <CardPreview sample="message-changed" /> },
  '/card-preview/message-expired': { label: 'The card for a message nobody sent within a day', render: () => <CardPreview sample="message-expired" /> },
  '/card-preview/message-replaced': { label: 'The card for a message Claude replaced with a new one for the same place', render: () => <CardPreview sample="message-replaced" /> },
  '/card-preview/invitation': { label: 'The card for sending an invitation', render: () => <CardPreview sample="invitation" /> },
  '/card-preview/invitation-meet': { label: 'The card for sending a Meet call from Google Calendar', render: () => <CardPreview sample="invitation-meet" /> },
  '/card-preview/update': { label: 'The card for sending a change to a meeting', render: () => <CardPreview sample="update" /> },
  '/card-preview/decline': { label: 'The card for declining an invitation', render: () => <CardPreview sample="decline" /> },
  '/card-preview/run': { label: 'The card for running a tool that changes something', render: () => <CardPreview sample="run" /> },
  '/card-preview/run-nested': { label: 'The card for running a tool whose arguments hold a list of people', render: () => <CardPreview sample="run-nested" /> },
  '/card-preview/run-reads': { label: 'The card for running a tool its server marks as only reading', render: () => <CardPreview sample="run-reads" /> },
  '/card-preview/run-allow': { label: 'The card asking first about always allowing a tool', render: () => <CardPreview sample="run-allow" /> },
  '/card-preview/run-ran': { label: 'The card for a tool run, and allowed from then on', render: () => <CardPreview sample="run-ran" /> },
  '/card-preview/run-declined': { label: 'The card for a tool you declined to run', render: () => <CardPreview sample="run-declined" /> },
  '/card-preview/run-changed': { label: 'The card for a tool its server changed since it was shown', render: () => <CardPreview sample="run-changed" /> },
};

/** The decision page, deciding on the sample instead of the server. */
function SampleConfirm({ proposal, message, allowing }: { proposal: ProposalData; message?: string; allowing?: boolean }) {
  const [shown, setShown] = useState(proposal);
  return (
    <InApp route={{ name: 'proposal', id: 'sample' }}>
      <Confirm
        proposal={shown}
        message={message}
        allowing={allowing}
        withdraw={async () => void setShown({ ...shown, state: 'withdrawn' })}
        decide={async (approve, onlyHere, _space, _share, always, text) => {
          // A text changed so it can't go is refused under its field, as Homing does.
          const refused = approve && text !== undefined ? sampleTextRefused(text) : undefined;
          if (refused) return { field: 'text', message: refused };
          if (approve && shown.request && !shown.request.sent) setShown({ ...shown, state: 'requested', request: { ...shown.request, sent: true } });
          else if (shown.run) setShown({ ...shown, state: approve ? 'approved' : 'rejected', run: { ...shown.run, outcome: approve ? 'sent' : null, allowed: Boolean(always) } });
          else setShown({ ...shown, onlyHere, state: approve ? 'approved' : 'rejected', rule: shown.rule && { ...shown.rule, current: shown.action !== 'remove' } });
          return undefined;
        }}
      />
    </InApp>
  );
}

/** Inviting on the sample makes a link that leads nowhere, or says it was sent. */
const sampleInvite: MakeInvite = async (email) =>
  email ? { to: email, expiresAt: '2026-10-26T10:00:00Z', emailed: true } : { link: 'https://homing.acme.no/join#sample', expiresAt: '2026-10-26T10:00:00Z', emailed: false };

/** The spaces Ana opened lately, among a hundred. */
const recentMany = ['client-0', 'client-14-Data platform', 'client-5', 'family'];

/** Changing rules on the sample does nothing, so the forms can be tried. */
const sampleRuleActions: RuleActions = { add: async () => undefined, edit: async () => undefined, remove: async () => undefined, include: async () => undefined, stopIncluding: async () => undefined };

/** A screen inside the app, with Ana's spaces on the shelf. */
/** Sharing a space from your personal tree, in samples: what it would do, and nothing done. */
const sampleShareSpace: ShareSpaceActions = {
  conversion: async () => ({
    rulesLeaving: [{ kind: 'preference', text: 'Keep renovation notes in Norwegian.', from: 'Home' }, { kind: 'requirement', text: 'Get three quotes for anything over 50,000.', from: 'Berg family', elsewhere: true }],
    skillsLeaving: [{ name: 'Quote checker', from: 'Home' }],
    places: [{ id: 'acme', name: 'Acme', label: 'Acme', people: 5, above: false }],
  }),
  convert: async () => 'Samples don’t share anything.',
};

/** Samples change nobody's access, and say so. */
const sampleMemberActions: MemberActions = {
  add: async () => ({ problem: 'Samples don’t add anyone.' }),
  change: async () => 'Samples don’t change anyone’s access.',
};

/** Samples show the form, and say so when asked to create something. */
const notCreated: CreateSpace = async () => ({ problem: 'Samples don’t create spaces.' });

/**
 * A service's tools in samples: listed a moment later, as its server would, or never, found by words
 * as Homing finds them, best first, and nothing saved.
 */
function toolsSample(answer: ServiceToolsData | 'never'): ServiceToolActions {
  const refused = async () => ({ problem: 'Samples don’t save anything.' });
  return {
    tools: () => new Promise((resolve) => void (answer !== 'never' && setTimeout(() => resolve(answer), 400))),
    find: async (_place, words) => {
      if (answer === 'never' || !('tools' in answer)) return [];
      const asked = words.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
      return answer.tools
        .map((tool) => ({ name: tool.name, score: asked.reduce((sum, word) => sum + (tool.name.toLowerCase().includes(word) ? 2 : 0) + (tool.said.toLowerCase().includes(word) ? 1 : 0), 0) }))
        .filter((one) => one.score > 0)
        .sort((a, b) => b.score - a.score)
        .map((one) => one.name);
    },
    choose: refused,
    later: refused,
    allow: refused,
  };
}

/** A service's page in samples, by what its tools show, the same for as long as it shows, so its tools are asked once. */
const servicePages = new Map<string, ConnectionPageActions>();
const serviceSample = (key: string, answer: ServiceToolsData | 'never') => {
  if (!servicePages.has(key)) servicePages.set(key, sampleConnectionPageActions(undefined, toolsSample(answer)));
  return servicePages.get(key)!;
};

const sampleConnectionActions: PartActions = {
  connect: async () => 'Samples don’t connect anything.',
  neverRead: async () => 'Samples don’t save anything.',
  conversations: (_place, words) => conversationsNamed(sampleConversations, false, words),
  suggestSignature: () => new Promise((resolve) => setTimeout(() => resolve(sampleSignature), 600)),
  signature: async () => 'Samples don’t save anything.',
  tools: toolsSample(sampleServiceTools),
  toChoose: async () => ({ places: sampleRepositories }),
  choose: async () => 'Samples don’t save anything.',
};

/** The same, with what a service answers when asked for the places an account reaches, a moment later, as it would. */
const choosingFrom = (answer: { places: PlaceToChooseData[]; cut?: boolean } | { problem: string }): PartActions => ({
  ...sampleConnectionActions,
  toChoose: () => new Promise((resolve) => setTimeout(() => resolve(answer), 600)),
});

/** Signing in again from a sample says where you'd sign in, for a service, and goes nowhere. */
const sampleSignInAgain = async (connection: string) =>
  connection.startsWith('linear') ? { signIn: { at: 'linear.app', server: 'mcp.linear.app/mcp', go: () => {} } } : { problem: 'Samples don’t connect anything.' };

/** One connection's page, in samples: its parts as a space's Connections has them, and nothing saved. */
const sampleConnectionPageActions = (answer: Parameters<typeof choosingFrom>[0] = { places: sampleRepositoriesInAcme }, tools = sampleConnectionActions.tools): ConnectionPageActions => ({
  parts: { ...sampleConnectionActions, tools },
  choosing: () => ({ toChoose: choosingFrom(answer).toChoose, choose: async () => 'Samples don’t save anything.' }),
  use: async () => 'Samples don’t save anything.',
  removeFrom: async () => 'Samples don’t save anything.',
  removePlace: async () => 'Samples don’t save anything.',
  rename: async () => ({ message: 'Samples don’t save anything.' }),
  disconnect: async () => 'Samples don’t save anything.',
  signInAgain: () => sampleSignInAgain('linear'),
});

/** The conversations Ana is in, or those whose name holds the words, as Slack answers a moment later, and whether Homing couldn't list them all. */
const conversationsNamed = (conversations: typeof sampleConversations, cut: boolean, words?: string) =>
  new Promise<ConversationsToChoose>((resolve) => setTimeout(() => resolve({ conversations: conversations.filter((one) => one.name.toLowerCase().includes(words?.toLowerCase() ?? '')), cut }), 400));

/** The repositories Ana's account reaches, with those already in Acme marked. */
const sampleRepositoriesInAcme = sampleRepositories.map((place) => ({ ...place, added: ['acme/handbook', 'acme/infrastructure'].includes(place.name) }));

/** Ana's mailbox, with a signature saved, or none yet. */
const withSignature = (signature: ConnectionPageData['parts'][number]['signature']): ConnectionPageData => ({ ...sampleMailboxPage, parts: [{ ...sampleMailboxPage.parts[0], signature }, sampleMailboxPage.parts[1]] });

/** Ana's Gmail before she let Homing act for her: it only reads, so it has no calendar and no signature. */
const gmailReading: ConnectionPageData = {
  ...sampleGmailPage,
  acting: false,
  can: ['read mail'],
  spaces: sampleGmailPage.spaces.map((space) => ({ ...space, places: space.places.filter((place) => place.kind === 'mailbox') })),
  parts: [{ ...sampleGmailPage.parts[0], done: [], signature: null }],
};

/** Acme, as the space adding a connection started in. */
const acme: StartedIn = { id: 'acme', name: 'Acme', personal: false, private: false };

/** Using one of yours in a space, in samples, saves nothing. */
const notUsed = async () => 'Samples don’t save anything.';
const notPlaced = async () => ({ message: 'Samples don’t save anything.' });

/**
 * Starting to connect from a sample says where you'd sign in for an address, finds Linear's in
 * Homing's list, and otherwise goes nowhere.
 */
const sampleStart: Start = async (body): Promise<StartStep> => {
  if (typeof body.address === 'string') {
    if (body.address.includes('mcp.linear.app')) return { problem: { message: 'Linear is in Homing’s list, which samples don’t open.' } };
    return { signIn: { at: 'auth.wiki.acme.no', server: 'mcp.wiki.acme.no/mcp', go: () => {} } };
  }
  return { problem: { message: 'Samples don’t connect anything.' } };
};

/** Connecting one service in Homing's list, in the app, with Connections current in the sidebar. */
function SampleAdd({ entry, space, notice, at, initial, settingUp, asking }: {
  entry: CatalogEntry;
  space?: StartedIn;
  notice?: ConnectionNotice;
  at?: string;
  initial?: StartStep;
  settingUp?: { clientId: string; clientSecret: string };
  asking?: Asking;
}) {
  return (
    <InApp route={{ name: 'add connection', id: entry.id }}>
      <AddConnection
        entry={entry}
        space={space}
        notice={notice}
        at={at}
        start={sampleStart}
        forget={async () => 'Samples don’t forget anything.'}
        offer={async () => 'Samples don’t offer anything.'}
        you="Ana Berg"
        spaces={sampleSpaces}
        initial={initial}
        settingUp={settingUp}
        asking={asking}
      />
    </InApp>
  );
}

/** Ana's app for acme.slack.com, offered to a space or not, or offered to one where the offer doesn't hold now. */
const anasSlackApp = (offered: OwnApp['offered'] = null, dormant = false): OwnApp => ({ ...sampleOwnApps.registrations[0], offered, dormant, offerTo: sampleOwnApps.registrations[0].offerTo.filter((space) => space.id !== offered?.id) });

/** Cara's app for northwind-ops.slack.com, which she offered to Northwind's members. */
const carasSlackApp: OwnApp = { id: 'app-northwind', address: 'northwind-ops.slack.com', waiting: false, mine: false, by: 'Cara Lund', offered: { id: 'northwind', name: 'Northwind' }, dormant: false, offerTo: [] };

/** Slack in Homing's list, with these apps you may use, and your connection there or none. */
function slackWith(registrations: OwnApp[], yours = true): CatalogEntry {
  const entry = listedEntry('slack');
  return { ...entry, yours: yours ? entry.yours : [], byPerson: { ...entry.byPerson!, registrations } };
}

/** One connection's page in the app, with Connections current in the sidebar. */
function SampleConnection({ data, notice, choose, part, actions = sampleConnectionPageActions(), disconnecting, showing, allDone, removingFrom, needs = 0 }: {
  data: ConnectionPageData;
  notice?: ConnectionNotice;
  choose?: string;
  part?: string;
  actions?: ConnectionPageActions;
  disconnecting?: boolean;
  showing?: ToolsShowing;
  allDone?: boolean;
  removingFrom?: string;
  needs?: number;
}) {
  return (
    <InApp route={{ name: 'connection', id: data.id }} needs={needs}>
      <Connection data={data} spaces={sampleSpaces} notice={notice} choose={choose} part={part} actions={actions} disconnecting={disconnecting} showing={showing} allDone={allDone} removingFrom={removingFrom} />
    </InApp>
  );
}

function InApp({ children, route = { name: 'home' }, spaceId, waiting = 2, needs = 0, spaces = sampleSpaces, recent = [], looksAfterHoming = false }: {
  children: ReactNode;
  looksAfterHoming?: boolean;
  route?: Route;
  spaceId?: string;
  waiting?: number;
  needs?: number;
  spaces?: typeof sampleSpaces;
  recent?: string[];
}) {
  return (
    <Shell person={{ name: 'Ana Berg', instanceAdmin: looksAfterHoming }} spaces={spaces} waiting={waiting} needs={needs} recent={recent} route={spaceId ? { name: 'space', id: spaceId } : route} spaceId={spaceId} onSignOut={() => undefined}>
      {children}
    </Shell>
  );
}

export function Samples() {
  const screen = screens[location.pathname.replace(/\/$/, '')];
  if (screen) return screen.render();
  return (
    <main className="mx-auto flex w-full max-w-md flex-col gap-6 px-4 py-12">
      <Wordmark className="text-lg" />
      <h1 className="text-2xl font-semibold tracking-tight">Screens</h1>
      <ul className="flex flex-col divide-y rounded-xl border bg-card">
        {Object.entries(screens).map(([path, item]) => (
          <li key={path}>
            <a href={path} className="flex items-center justify-between gap-3 px-4 py-3 text-base hover:bg-accent focus-visible:bg-accent focus-visible:outline-none">
              {item.label}
              <span className="text-xs text-muted-foreground">{path}</span>
            </a>
          </li>
        ))}
      </ul>
    </main>
  );
}

function SamplePages({ space = sampleSpace.closed, data = samplePages, filters: initial = { q: '', type: '', from: 0 } }: { space?: SpaceData; data?: typeof samplePages; filters?: PageFilters }) {
  const [filters, setFilters] = useState(initial);
  return <Pages space={space} data={data} filters={filters} onFilters={setFilters} create={async () => ({ problem: 'Sample screens don’t save anything.' })} />;
}

// Writing on the sample screens only says it isn't saved.
const notSaved = async () => 'Sample screens don’t save anything.';
const samplePageActions = {
  add: notSaved,
  correct: notSaved,
  gather: notSaved,
  ungather: notSaved,
  join: notSaved,
  leave: notSaved,
  publication: async () => publishProposal.publication!,
  archive: notSaved,
  publish: notSaved,
  find: async (query: string, collections?: boolean) => (collections ? samplePages.pages.filter((page) => page.gathers > 0) : samplePages.pages).filter((page) => page.title.toLowerCase().includes(query.toLowerCase())),
};

function SampleSources() {
  const [filters, setFilters] = useState<PageFilters>({ q: '', type: '', from: 0 });
  return <Sources space={sampleSpace.closed} data={sampleSources} filters={filters} onFilters={setFilters} actions={sampleDocumentActions} />;
}

/** Nothing is sent from the samples: adding says why it can't here. */
const sampleDocumentActions: DocumentActions = {
  add: async () => ({ problem: 'Samples don’t keep files.' }),
  remove: async () => undefined,
  restore: async () => undefined,
};

function SampleSearch() {
  const [kind, setKind] = useState<SearchKind>('all');
  return <Search data={sampleSearch} query="launch" kind={kind} from={0} onKind={setKind} onFrom={() => {}} />;
}

const sampleImportPreview: ImportPreviewData = {
  name: 'Northwind',
  from: { instance: 'https://homing.acme.example', exportedBy: 'Cara Lund', exportedAt: '2026-10-18T14:00:00Z' },
  spaces: [
    { name: 'Northwind', depth: 0, closed: false, archived: false, pages: 214, sources: 1_380, tasks: 12 },
    { name: 'Website', depth: 1, closed: false, archived: false, pages: 38, sources: 97, tasks: 4 },
    { name: 'Contracts', depth: 1, closed: true, archived: false, pages: 9, sources: 31, tasks: 0 },
    { name: 'Rebrand 2025', depth: 1, closed: false, archived: true, pages: 22, sources: 64, tasks: 0 },
  ],
  shared: 1_906,
  private: 41,
  rules: [
    { space: 'Northwind', kind: 'requirement', text: 'Write dates as YYYY-MM-DD.', onlyHere: false, private: false },
    { space: 'Northwind', kind: 'preference', text: 'Status reports go to Gunnar on Fridays, in Norwegian.', onlyHere: false, private: false },
    { space: 'Northwind', kind: 'requirement', text: 'Quote prices from page “Price list 2026”, never from memory.', onlyHere: false, private: false },
    { space: 'Contracts', kind: 'requirement', text: 'Never quote prices before legal has looked at them.', onlyHere: true, private: false },
    { space: 'Northwind', kind: 'preference', text: 'Keep my notes short.', onlyHere: false, private: true },
  ],
  skills: [{ space: 'Northwind', name: 'status-report', private: false }],
  includes: [
    { space: 'Website', kind: 'rules', from: 'Contracts', skill: null, private: false, waiting: false, inFile: true },
    { space: 'Northwind', kind: 'rules', from: 'Standards', skill: null, private: false, waiting: false, inFile: false },
    { space: 'Contracts', kind: 'skill', from: 'Team handbook', skill: 'invoice-check', private: true, waiting: false, inFile: false },
  ],
  hash: '',
};

const sampleImport: ImportActions = {
  preview: async () => ({ preview: sampleImportPreview }),
  import: async () => ({ problem: 'Samples don’t save anything.' }),
  progress: async () => ({ state: 'none' }),
  reading: async () => ({ state: 'none' }),
};
