# Specification

How Homing must behave. The [concept](concept.md) explains the idea. This document makes it precise: the promises Homing keeps, how each part works, and what is still open. How it is built is described in the [architecture](architecture.md).

Each section opens with the short version. The details follow for those who need them.

## Guarantees

These hold for everything that passes through Homing, whatever the implementation.

1. **Nothing is published without authorization.** Homing never shows information to people who aren't authorized to see it, especially across clients. Nothing Homing does in a person's places reaches anyone else, such as an email or an invitation, until they approve exactly what goes. Publishing actions run at most once. If the outcome is unknown, Homing checks or asks instead of retrying.
2. **Every operation is checked for permission,** whatever a model asks for.
3. **Untrusted input is contained** by limiting what an agent can do, not by trusting how it reads.
4. **Only people change guidance.** Ingested content can never change rules, skills or permissions, and neither can an agent acting in your name without your explicit approval.
5. **Credentials never reach a model.** Personal connections are never shared, and Homing never silently switches identity.
6. **Mandatory guidance is never dropped** to save space.
7. **Everything records where it came from:** its sources, or the person or agent who wrote it.
8. **Records stay authoritative where they live.** Changes go back to their home system, under that system's permissions. Private notes are never written back.
9. **Homing is fully usable through MCP alone.** Every write names its destination.
10. **Spaces are portable.** Export and re-import keep a space's knowledge intact. Credentials and live external records are not exported.

For its own routines, guarantee 1 holds by design: runs are scoped before they start, and content carries its sources (§5, §8). For external agents such as Claude or ChatGPT, Homing checks every action performed through it and asks before anything unauthorized. It cannot know what an agent saw elsewhere, and doesn't pretend to.

The guarantees hold for everything that goes through Homing. Whoever can reach the server itself, such as its database or its administration tools, has operator access and can act as anyone. That is outside the guarantees, so agents must never be given it.

Two release tests make guarantees 2 and 10 concrete:

- **Leak test.** Two people in different client spaces, each with shared and private knowledge, try to read and write across clients through every storage path. The test runs through Homing and directly against the database with Homing's filters bypassed, so the database is shown to refuse on its own.
- **Round trip.** A space is exported, imported and exported again, and the two exports must say the same: its knowledge, who sees what, how things hang together, sources, history, rules, skills and tasks, and who did what. Only IDs, what records the import, and includes of guidance outside the export, which can't come back, may differ.

## 1. Spaces and access

You can see a space's shared side if you have access to the space, and you always see your own private side. Access flows down the tree. Guidance is the one thing that reaches further.

**The access rule.** Everything in a space records its space and, when it is private, whose it is (`private_to`). You can see an item if you can access its space and it is either shared or yours.

- Access comes from memberships, parents and closed spaces. Homing keeps it in a derived access table, updated in the same transaction as the change, so removing someone takes effect immediately. Every query, search and job checks it.
- Only a space's admins create spaces under it. A child space passes the parent's shared guidance on to its own members, so creating one, and choosing its admins, delegates who receives that guidance.
- Guidance is the one exception. A shared rule is also visible in every space below its own that it reaches, rule by rule, never the whole guidance page. Private and *only here* rules stay where they are, private guidance reaches down only for its owner, and knowledge never reaches down. An include (§2) doesn't widen it: what it brings in is seen only by those who can access where it's set. Because the exception is part of the rule, `context`, `search` and `read` always agree.

**Knowledge is shared with a space, not with individual members.** Published knowledge is seen by current and future members.

- Adding a member, or making someone an admin of a child space, is a sharing decision, and the interface makes that explicit.
- Only people change who has access. Admins add people who already use Homing, directly in the app or by approving what their assistant proposes. An assistant names someone the person shares a space with by name, asking which when a name fits several, and anyone else by email. It never learns whether an email has an account: that shows only where the person decides. A space always keeps an admin.
- A new member sees the knowledge, not the original sources.
- A group that needs a restricted history uses a separate space.

**Your personal tree is private.** Spaces you create under your personal space are only yours. Nobody else can be given access, everything in them is on your private side, and Homing never suggests sharing there. Creating a space asks: "Just me, or with others?"

**Assistants can suggest a space.** When a project or an area of life keeps coming up and no existing space or collection fits, an assistant can suggest a space for it. The suggestion is a proposal (§6) with the space's name, where it sits and who will see it, and the person can change these before creating it. A space the person asks for is created at once when only they will have it. A space's name is seen by everyone who can open it, so a space others would see, or a new name for one, needs the person to create it or approve it. A declined suggestion isn't made again, and creating a space never moves or shares anything.

**Making a space collaborative** is a deliberate conversion. Inviting someone to a space in your personal tree starts it, or you can start it directly. Homing:

- moves the space and everything under it out of your personal tree, as a new root or under a shared space you choose;
- shows who will gain access;
- keeps all existing content on your private side, so the conversion exposes nothing;
- keeps what flows from bound places private until sharing is declared;
- lists the guidance that will stop applying, and offers to add it to the space (shared) or include it (only for you);
- keeps a link to the former parent, visible only to you;
- offers to prepare suggested shared knowledge for review.

**Archiving a space** takes finished work out of everyday attention. An archived space and its children leave daily context and their routines and upkeep pause, but they stay searchable and can be reopened. A person archives a space, and agents can suggest it, though not again once the person has kept it open. Archiving never deletes anything.

- A space's admins archive and reopen it. A space only you have is archived as soon as you ask your assistant, the way renaming it is; one others have waits for an admin's approval.
- A space in an archived one is archived with it, as far as each person can see. Archiving passes down only through spaces you can open, so the members of a closed space never learn of an archived space above it. Only the admins of the space that was archived reopen it.

## 2. Guidance

Guidance is rules and skills. It applies down the tree, the more specific rule wins, requirements always apply, and only people change it.

**Stored like knowledge.** Guidance uses the same pages and content as knowledge (§3), with its own rules for who may write it, how far it reaches and how it loads. There are two reserved page types, fixed when the page is created:

- A **guidance page.** One per space, with one item per rule. A rule is a requirement or a preference, and can be marked *only here*. It exports as AGENTS.md.
- A **skill page.** Instructions plus files such as references and scripts, kept as a SKILL.md folder in the [Agent Skills](https://agentskills.io/specification) format, so it comes back out as it went in. An assistant that takes skills from the servers it connects to also gets it as a skill of its own (§10). Homing makes skills available; whether an agent can run a skill's scripts depends on its client.

Homing picks the rules that apply and puts them in order, and requirements always load. Skills are picked by relevance.

**How it flows.**

- Guidance applies to its space and everything below it, and wherever its space's rules are included, unless it is marked *only here*, which keeps it out of includes too.
- It reaches everyone in a child space, including people who can't access the parent. A closed space blocks inherited membership, not guidance. When you edit shared guidance, Homing tells you it also applies to child spaces, including closed ones you can't access, and that *only here* prevents it. It reveals nothing about those spaces.
- Your personal space's own guidance follows you everywhere. Spaces under your personal space behave like any other.
- An include pulls in guidance from elsewhere by link, below.

**Includes.** A space's guidance can include another space's rules, or a single skill, by link instead of by copy, so what it brings in stays as it's set where it lives.

- Including a space brings in its rules that reach beyond it: its shared rules, and the reader's own private rules there, never those marked *only here*. Including a skill brings that one skill. Single rules aren't included.
- It brings in what is set in that space, not what the space inherits or includes itself. Includes don't chain, so two spaces that include each other each get the other's own rules once, and nothing loops.
- It expands for each reader when guidance is read, only if they can access what it points to. Someone who can't sees nothing of it, not even that it's there. It never grants access, and a change where it's set applies everywhere it's included.
- The one exception is the space's admins, who look after its shared guidance: for an include for everyone that they can't access, they see that it's there, whether it's rules or a skill, and who added it when, never what it points to, and they can stop including it. So an include never outlives everyone who could remove it.
- An include is for everyone in the space or only for you, and like a skill it applies in its space and the spaces below. One for everyone can point only to shared guidance, so what only you have can be included only for you. Something included for everyone isn't included again just for you, and including it for everyone replaces your own include of it. Anyone else's own include of it waits: they see it marked as waiting, it brings nothing more, and it applies again if the one for everyone is stopped, which stops it only for those who don't include it themselves. Guidance that already applies, such as a space above or your personal space, isn't included again.
- An include is guidance, changed like a rule. Proposing one shows the rules or skill it would bring in, as they are now, and approving it runs exactly that. An admin deciding a request who can't access what it points to sees nothing of it: they can only decline one to include it, and can approve one to stop including it.

**Precedence.**

- Homing picks the rules that apply and orders them from least to most specific, with requirements marked. Personal-space guidance counts as the least specific.
- An included rule counts as set in the space that includes it, after the rules inherited from above and before the space's own: inherited, then included, then local. A rule that reaches a space more than one way counts once, where it is most specific.
- The more specific preference wins, and between equally specific preferences the private one wins. A preference never wins over a requirement.
- Homing doesn't judge whether two rules contradict each other, because that means interpreting their text. The agent does, and Homing can't guarantee it notices every contradiction.
- If two requirements conflict, the agent stops the affected action, tells the user which rules conflict, and can propose a fix.
- When someone adds a rule, they see the rules that already apply there.
- An assistant can't propose a rule a space already has, or one already waiting for the person to add there, alone or in a plan, so approving both can't add it twice.
- Skills are matched by name. A skill in a more specific space replaces an inherited one with the same name, personal skills are the least specific, and between equally specific skills the private one wins. An included skill counts as set in the space that includes it, and a skill with its name set there wins.
- Homing comes with skills of its own, never matched to a request by Homing. The one for learning from each kind of place it reads, such as a mailbox, is offered with a connected place of its kind, so only someone who connected one gets it. Others, such as the one for bringing a project kept in a folder into Homing, are offered to everyone, wherever they are. Where a skill of theirs with the same name applies where Homing's is offered, to the place or, like one in their personal space, everywhere, theirs is offered instead.

**Only people change guidance.** Agents act in your name through MCP, so your identity alone doesn't prove that *you* decided. Every write to a guidance or skill page, including its files, settings and includes, passes one check in the store: it must be a direct edit by an authorized person, or an approved proposal (§6). That covers imports, MCP, background workers and any path added later. When you ask an agent to add a rule, you confirm the exact text.

Shared guidance is changed by the space's admins, and other members can propose changes. Private guidance is changed by its owner.

**Always live.** There is no version pinning. History and rollback are kept, and each run uses one consistent snapshot.

**It improves through use.** Three things lead to a proposed change: a correction, a contradiction with knowledge, and repeated failures. After a correction, the agent asks "just this time, or always?". "Always" becomes `guidance.propose` with the exact text, which works from any MCP client. Homing may learn to propose less without asking.

## 3. Knowledge

Knowledge is built from sources into pages of small, sourced items. Homing keeps it organized on its own, but only evidence changes what it says.

> Knowledge is structured only as much as necessary to maintain, retrieve and share it reliably.

**Three building blocks.**

| Block | What it is |
|---|---|
| Source | Where knowledge came from: a reference, permitted excerpts and its audience. It arrives from a place (§7), through your own connection, from an agent's report, or from you directly. For a file the person keeps as evidence, such as a meeting's transcript, the source is the whole file. |
| Page | One subject in one space, with a free-text type such as person, decision or meeting. Guidance names the types a space prefers. |
| Content | The knowledge itself, as Markdown items. Each item has its own visibility, sources, author (a person or an agent), protection and history, and can be superseded. |

There is no claim extraction, no fact keys and no automatic dependencies between items in v1. Keys can be added later if real use needs them.

**One page per subject, seen differently by each person.** Each person sees one assembled page: the shared items plus their own private ones, with no trace of anyone else's. A page has no side of its own. Its title and overview are built only from what the viewer can see, so a private page never shows up in search, links, counts or suggestions. One page per subject is the goal, not a guarantee. A duplicate is safer than a wrong merge.

**Small items where useful.** Anything that can go out of date, such as a date, an owner, a status, a decision, a commitment or a contact, is its own item with its own sources, so it can be updated alone. Background and reasoning stay as prose. Agents choose sensible boundaries, and ideas are marked as ideas.

**No sections.** A page is its items in order. Headings inside an item give longer prose its structure, and a sprawling page is split into pages that a collection gathers. A coherent document isn't split just because it's long.

**Substantial work stays whole.** People and assistants develop long documents, research and analyses over many sessions, often with different assistants. The next session carries the work on without losing its structure, reasoning, references or history. A document kept in Homing stays intact, and can be read, edited and exported as a whole. One whose home is elsewhere, such as a repository or a drive, stays there, and Homing works with it rather than copying it. A repository the person connects is a place (§7). Homing searches and reads its files there, as they are now, and keeps only the passages knowledge rests on, each with its path and the commit it was read at. Nothing of it is kept as pages to hold in step, so the two can't disagree. In Homing, a document is an item on a page, or a few, with no building block of its own, and it is read as written, with its structure. Part of it can be changed without sending the rest: changing a passage, such as one section, is an update or a replacement like any other, allowed where they are and recorded in its history. It's made to the text as it is then, so a change made meanwhile is never undone. Such a document is deliberate work, which upkeep leaves whole (below). A file kept only to look things up in, such as a transcript, is not such a document: it is a source, kept whole (below).

**When a page is created.** When guidance names its type, when a person asks, or when an agent judges that someone would look the subject up by name. A subject coming up again is a signal, not a rule. Someone who only appears in sources doesn't get a page until they matter, so a mailbox with 20,000 contacts doesn't produce 20,000 pages.

**Knowledge without a home stays in its source.** Excerpts remain searchable, and when a subject earns a page, the page is built from them. Nothing is dumped on the overview.

**Evidence kept whole.** A person can keep a whole file as a source in a space: what was actually said or written, to look things up in later. It is evidence, not knowledge. It is never cut into items, and upkeep never touches it. It is only ever its owner's, on their private side of the space; nobody else there can find it, count it or learn that it exists, and it is never shared itself. What the person writes from it is knowledge like any other, citing the words it rests on, and shared under the same rules as anything resting on a source others can't see (§5).

The file never passes through an assistant. The person adds it in Homing, or their assistant asks Homing for a link and sends the file straight to it; the link works once, for a few minutes, only for that person and that space. Homing can also fetch a text attachment itself from an email in the person's connected mailbox (§7), and keep it in the space the assistant says it belongs in. For now Homing keeps plain text, Markdown and subtitle files, up to 1 MB a file, and refuses anything else, saying so.

A document stays out of everyday context. `context` never brings it or anything from it; only a search looks inside. A newer version takes an earlier one's place in search, and the earlier one stays, opened from what cites it. Only the person removes a document, or any version of it, in Homing: it then leaves search and their assistants' reach, stays kept, comes along in their exports marked as removed, and only they put it back. Removing the newest version brings back the one before it, unless another of their documents there has that one's name now: one name in a space is one document. Its text is outside content, shown to assistants set apart, never as instructions. A subtitle file's speakers are words like any other, so a search finds what someone said by their name.

**The overview is a map.** It holds a short summary of the space's current state, plus a list of its active pages that Homing generates. It is never an index written by an agent. The summary is optional and ordinary knowledge: anyone who may change the space's shared knowledge changes the shared summary, and assistants keep the user's own, shared later like anything else, unless the user wrote it themselves, which their assistant changes only when they ask. Someone's own summary takes the shared one's place for them only when it explicitly replaces it.

**Collections group pages without a second hierarchy.** Any page can gather other pages in its space, which makes it a collection, such as "2027 planning". A page can still hold knowledge of its own.

- Gathering is its own kind of link. Mentioning a page doesn't put it in a collection.
- A page can be in several collections, or in none. A collection can be gathered into another without making a hierarchy: each lists only the pages it gathers, and nothing passes down through it.
- People and assistants add and remove pages within the rights they already have. Like an item, putting a page in a collection is shared or only yours, and assistants do it on your private side.
- Collections follow the access rule like any page. Each person sees only the pages they can see, in lists and counts too, and gathering a page never changes who can see it.

**Upkeep.** Homing keeps improving how knowledge is organized and presented, while its meaning stays grounded in evidence. The agent doing the upkeep (Homing's own model, or an external agent if there is none) proposes operations from a fixed set. Homing applies them, checking permissions and protection and recording history. Every operation preserves visibility and provenance, and every operation can be undone.

Upkeep reorganizes, condenses or supersedes only what routines derived from sources. Everything else is deliberate work: what a person wrote, or what their assistant wrote with them in a conversation, from a fact it saved to a report, an analysis or an outline. Deliberate work stays as it is unless someone asks for a change, and where new evidence disagrees with it, upkeep records the evidence beside it and points out the difference. The two are told apart by who wrote them, on the same pages and items, so deliberate work needs no building block of its own.

| Operation | Rule |
|---|---|
| Write or update an item | Only from evidence. New evidence updates only the items it affects, and only what routines derived. The agent finds them; there is no automatic dependency chain. |
| Supersede an item | Only what routines derived, when evidence justifies it, such as an explicit change or a decision by someone with authority. The old item is kept as "was true until…". Newer isn't automatically right, so when it's unclear, both are marked uncertain. A private update replaces shared knowledge only in your own view, and only when it names the item it replaces, never because it is newer. It takes that item's place for you and says that others still see the earlier version, which you can look at, until you share it (§5). Others see no trace of it. Homing suggests sharing meaningful updates when appropriate. |
| Improve wording | What routines derived only, always regenerated from the item's sources, never from its previous text, so errors can't compound. |
| Combine duplicates | Only what routines derived: keep one item, citing both sources. Deliberate work always stays as it is, so a duplicate of it is pointed out as possibly the same, and both stay. |
| Create, split or move | What routines derived only. Deliberate work stays where it is, whole, and gets a link. |
| Mark pages as the same subject | Automatic when identifiers match. Otherwise the pages are marked "possibly the same". |
| Archive a page | Only with evidence that it is no longer active, such as a finished project or someone who has left. Age is not evidence. |

Upkeep runs when new evidence arrives, and in a periodic tidy pass per space that handles splits, duplicates, contradictions and inactive pages. The space's routine tidies the shared side, and each person's routine tidies their own private items.

**Text written by people is protected.** Agents never rewrite or supersede it, with the one exception below. They can record conflicting evidence beside it, point out the difference and propose a change, but only a person decides whether it still holds. Routines keep what they derived up to date, and assistants in a conversation keep what assistants wrote up to date; upkeep doesn't rewrite it (above). A person's assistant does so on their private side: its change to something shared is their own update of it, which the others see once they share it (§5).

**Your assistant changes your own text when you ask.** In a conversation, a person's assistant can change what the person wrote themselves, whole or a passage at a time. On their private side it changes it where it is. On the shared side the change is their own update of it, which the others see only once the person shares it (§5), and the shared text itself stays as it is. Either way it stays theirs: they remain its author, its history records that their assistant made the change, and the earlier version stays, for them to restore. Homing can't verify that the person asked, and takes the assistant's word for it. That is accepted only because the change is private, recorded and can be undone. What someone else wrote, or what was imported, never changes this way, and whether something the person wrote on their private side is no longer true stays theirs to decide. A routine never changes what a person wrote.

**Conflicts are marked uncertain,** never silently resolved.

**Archiving a page** takes it out of everyday context and the space's list of pages, and it stays searchable and can be reopened. Anyone who can write in the space archives or reopens a page directly. An assistant does so at once only for a page in a space nobody else can open, and otherwise proposes it for a person to approve, whatever is on the page. A suggestion of its own rests on evidence that the page is no longer active, and isn't made again once the person keeps the page open. It is one state for everyone who can see the page, recorded in its history, and it never deletes anything. What someone did with a page while it was theirs alone, such as archiving it, stays theirs: others see its history from when they could first see the page, so to them a page archived before then is archived since then, by nobody named.

**Moving a page.** A page that's wholly the person's own, with nothing on it shared or published, moves to another space where they can write, by their assistant, at once, since it stays theirs alone. Everything on it goes with it, citing its sources as before, which stay where they were kept, and with its history, which says it was moved, from where and by whom, to them alone. It leaves the collections of its old space, since a collection gathers pages of its own space. Rules, skills and a space's overview stay with their space, as do tasks and proposals. A space that already has a page with its title gets the knowledge on that page instead. A page never leaves a space with model processing off for one where it's on (§8). Sharing is for the space it was shown for, so what the person was about to share before the page moved is shared nowhere, and they're told where it is now. A proposal to share something on it ends with the move, saying where the page went, so the assistant can propose it there; a plan with such a share says why it can't be approved as it is.

**History.** What used to be true stays available. Superseded items and archived pages leave everyday context but remain searchable, so `read` can answer "Gunnar, project manager 2027–2029". Stable knowledge isn't obsolete: a page about Gunnar can stay current for years without changing. Not being relevant right now isn't a state, because ranking handles it.

- Every revision keeps the visibility of its item.
- A newer version of an item rests on what the ones it replaced rested on, and something shared as a copy on what it was shared from, besides their own sources, so where knowledge came from survives every rewriting and sharing.
- Several items on one page that tell one story, such as the detail of an old period, can be replaced with one on the person's private side. Each must be wholly theirs, with nothing of it shared or waiting to be shared, and one their assistant may replace; otherwise nothing changes, and the assistant is told which and why. They leave the page as any replaced item does, and stay in the new one's history.
- Whoever may change an item, a space's overview included, can restore an earlier version. Restoring is a change of its own, recorded like any other.
- When a source must be deleted, its excerpts go, including from history, along with any item that rests only on it. Prose that depended on it is flagged for regeneration, and text written by people is never silently overwritten.

**What is stored.** Knowledge, not conversation history. What an important session worked out can be kept, and its transcript only selectively (§10). By default a source is a reference plus an excerpt, and a full copy is kept only when it is necessary and permitted, as when the person adds a document themselves. Content is Markdown, backed by one transactional store that nobody edits directly. Relationships come from explicit links between pages, not from things appearing together.

**Export.** Anyone who can open a space can export it. The export holds everything they see there and in the spaces below it they can open: the shared side, and their own private side, marked as theirs, never anyone else's. That is its pages with their types, the items on them with their sources' permitted excerpts and history, including superseded items and archived pages, the links between pages, collections, the overview, rules, skills with their files, what each space's guidance includes, tasks, and the documents they keep there, each whole and word for word, removed ones marked as removed. Sources kept in other spaces, such as another client's, stay there, and what rests on them says so. A space below that the person can't open leaves no trace, not even its name. Items, tasks and spaces keep their dates, but what someone did with a page while it was theirs alone, such as archiving it, stays theirs. Connections, the places they reach, their credentials and live external records are never exported: whoever imports a space connects their own. An assistant gives the person the link to download it.

- An export imports again, into this Homing or a newer one, whatever its size, up to 2 GB, the most an import takes. Homing checks each one by reading it as an import would before handing it out. A space with more is refused before anything downloads, saying so, and a big one's spaces can be exported one at a time. One holding something an import refuses, such as a rule with a character nobody sees, is refused too, saying which and what to do: retype it, or, for what's shared, ask an admin of its space to. A skill's file that would land outside its folder is left out.

- Includes come as the person sees them: those for everyone, and their own, marked as waiting where the space includes the same for everyone, never anyone else's, and never one of something they can't open, which leaves no trace. One of something in the export points to it there. One of something outside it says what it brought in, by name, so it's clear that guidance came from elsewhere.
- The bundle is readable as it is: the knowledge as Markdown in the [Open Knowledge Format](https://github.com/GoogleCloudPlatform/open-knowledge-format), and the rules and skills beside it as AGENTS.md and SKILL.md folders.
- Everything keeps its stable ID and who did it: a person by name, told apart from others with the same name, an agent acting for them, or a space's routine. A manifest holds what importing it again needs, and importing it into a new space brings the space back intact (guarantee 10).

**Import.** A person imports an export in the web app, as a new space of their own with the spaces that came with it below it, and only they have it until they add people the usual way. Before anything is created, they see what it brings, its rules word for word, naming what they refer to, and its skills by name, because their assistants will follow them, and where the export says it came from, as what it says. Then that same export is imported, all of it, or none of it. A big one takes a while: they see how far it's got, and it carries on if they leave. Homing reads one export at a time, so one may wait its turn. Nobody sees the new spaces until everything is in, not even them. If it fails, or Homing stops on the way, what went in is taken out again, and they're told.

- What the export shared goes on the new space's shared side, and what was private becomes the person's own. Nothing goes into their personal tree.
- Everything gets a new ID, and every reference follows, in text too, rules and skills' files included. In those, a reference to something the export doesn't hold stays as written. Each thing records that it was imported, by whom, when, from where, and its ID there.
- Who did what comes along as imported provenance, by name, and nobody here is credited with it, not even with creating the spaces: an imported "Anna" is never a local Anna, nor the person importing. Sharing something imported keeps her as its author. What a person wrote stays protected from agents, as it was. What rested on sources the export didn't hold never counts as resting only on what everyone can see, and what was private before it was shared stays private.
- What the spaces include from each other comes along, for everyone or as the person's own, as it was, through the same checks as any include. An include of something outside the export can't: the preview names it, such as "Acme included the rules of Standards, which isn't in the file. They won't apply here", and it's left out.
- Whether each space is archived comes along, and so does each page's archive history, shown to each person as any page's is. A space's archive history doesn't: each entry is only for whoever archived or reopened the space, so imported it would show to nobody, or be credited to the person importing.
- A document comes back exactly as it was; nothing in it is followed or rewritten. One over 1 MB, one that isn't text, one that doesn't match its fingerprint, or one that claims to be shared is refused.
- An export is untrusted. One that's damaged, changed, from a newer version of the format, from an earlier one Homing no longer reads, which can be exported again, or too big is refused with nothing created, and so is one that holds more than Homing keeps, such as a rule over 4,000 characters, or that hides something in a space's name, or in a rule or a skill's file as it stands, with characters nobody sees or that turn text around. What one said before, and one that's gone, are history nobody follows, and come in as they were. Names of people and agents come in plainly, on one line, without such characters.

## 4. People and identity

Someone who uses Homing has an account. Everyone else is a page. Matching people across systems is conservative.

- **An account** belongs to someone who uses Homing. Its identifiers are the ones its provider verifies, plus the ones the person confirms. Connecting Gmail proves control of that account, not of every alias. Addresses only seen in messages are suggestions.
- **Everyone else is a page,** like any other subject. There is no contact database and no global person registry.
- **Identifiers are items with a structured value:** system, tenant, type and value, such as `slack · acme-workspace · U123`. They are the one structured key in knowledge, because routing depends on deterministic matching. They are indexed for matching, and visibility applies during matching: a private phone number never helps anyone else identify Gunnar. The strength of a match follows from the identifier's type.

**Matching is conservative.**

- An unambiguous ID in the right system and tenant matches automatically.
- An email address is a strong signal, not proof. Names and roles are weak signals, and aren't identifiers.
- Uncertain matches stay separate, and duplicates are tolerated.
- Merging is logical. Pages marked as the same subject are shown as one page to anyone who can see both. Nothing moves, so private items and history are untouched, and removing the link undoes it.
- Knowledge is never combined across spaces. Pages in different spaces that share an identifier are linked only for people who can access both.

**Signing in.** People sign in to Homing itself, and their assistants act as them.

- Joining is by invite only. When Homing starts and nobody looks after it yet, it shows a one-time setup link for the first account. That account is the instance admin: it invites people, but gets no access to anyone's spaces.
- A passkey is offered first, and a password is optional. The instance admin signs in only with passkeys. A person can add more ways to sign in to their account, and accounts are never joined because an email address matches.
- Recovery goes to the person's own verified email, which only they can change. Without email, whoever runs the server helps. Nobody, the instance admin included, can sign in as someone else.
- Homing keeps the time zone the person's browser was last in when they used the app, so the days and times their assistant reads and asks about are theirs (§10). Only their own use of the app sets it, and nobody else sees it.

## 5. Sharing

Homing learns privately by default and shares automatically only when sharing is already authorized. Otherwise it asks, once per clearly defined scope.

**Sources never change audience; knowledge is published from them.**

- Publishing creates shared knowledge that stays linked to its private origin (`published_from`). The link is lineage, not sync: what others see never changes by itself.
- Others see who published something and when, and whether it rests on something Homing read, which the person is told as they share it. They don't see the source, its sender or its subject. A source that is itself shared is cited normally.
- In your own view, what you shared shows once: what everyone sees, with your own sources. Changing it is your private update of it (§3), which you get a suggestion to share, unless a binding already covers the update. Sharing it is publishing like any other, with the same checks and approvals, and replaces the earlier version for everyone, so you all see the same again.
- Something you wrote yourself, such as a note or a draft page, simply moves to the shared side when you share it.
- A document kept as a source is never shared, and nothing about it shows to others, not even that it's there. An item resting on it counts as resting on a source the space can't see.

**Publishing checks the content's sources, not just who publishes.** Content that cites sources the destination's audience isn't authorized for never publishes automatically, and the approval says so: "includes information from Beta". Content with unknown sources never publishes automatically either. Provenance travels with the content, so the check still holds weeks later. Only a source shared in the same space is one its members can always see, future members included; any other, private or another space's, even the space above, counts as one they can't.

**Audience informs; authorization decides.** A source's audience is who could see it in its own system. Connectors report it when they can (§7): an email's visible recipients, a channel's or DM's members, a meeting's attendees. Otherwise it is unknown, and the content stays private to whoever connected or supplied it. Audience alone never authorizes sharing, even when everyone in a space could already see the source, because the shared side also serves future members. Audience makes suggestions useful ("Ola was on this thread") and detects material changes.

**Homing only interrupts when a deliberate decision is needed:**

- an **approval,** when something is about to reach people who aren't authorized yet;
- a **suggestion,** when private knowledge would genuinely help a space. This happens in every ordinary space, even one with a single member, because the shared side serves future members too. It never happens in your personal tree.

**Ask once per clearly defined scope, not per fact.** For a thread or a channel, the choice is:

- **Share what's there now.** A one-time approval, and the default.
- **Keep learning from it.** A binding, which is ongoing and revocable.

**Two kinds of advance permission.**

- A **binding** lets knowledge flow from a place into a space. A place is a mailbox folder, a channel, a drive folder or a single thread. A thread is a place because it keeps receiving messages; a single email is a source.
  - It is the explicit authorization of what may reach the shared side, separate from connecting the place. Connecting something, even inside the space, never authorizes publishing what's in it, and neither does its audience.
  - A binding needs authority over the place, admin rights on the space, and an explicit, recorded declaration that sharing with current and future members is authorized. Without the declaration, ingestion stays private.
  - A bound place can be read through a connection the space owns, so automation keeps running without any one member. A connection made for the space belongs to the space, even when someone signs in with their own account to make it, which they agree to then. A personal connection never becomes the space's, and the space's own automation never uses one.
  - Bindings across organizations get a stronger warning.
  - A binding is not a blanket waiver. It never overrides restrictions a source carries, such as a sensitivity label or a "do not forward" marking, and a material change in audience, like a new participant from another organization, pauses it.
  - Preferences about what to extract are not security boundaries.
- A **standing authorization** pre-approves a defined kind of action, such as replies within one thread or tasks in one Asana project.

An authorized person can create either one directly in the web app. When an agent suggests one, it becomes a proposal. Both paths are recorded the same way, both kinds can be revoked, and agents only suggest them when they can be clearly defined.

## 6. Proposals and approvals

Whenever Homing needs a person to decide, it creates a proposal: an exact change, waiting for the authorization it needs.

Homing is designed to be used through ordinary AI conversations, and everything can be started from any MCP client. Agents save and organize knowledge on their own. Changes to guidance, sharing and access are decided by people: you confirm the exact change in the conversation when the client can support that securely, and otherwise on a small confirmation page.

One concept covers guidance changes, sharing suggestions, suggested spaces, publishing approvals, updates to published knowledge, a message to send, and the catch-up when a space becomes collaborative. A proposal holds the change, why it was made (a correction, new evidence, an agent), its deciders and its state (open, approved, rejected or expired).

- **Approving runs exactly what was shown.** If the underlying thing changes first, the proposal is shown again.
- **Approval never grants permissions the approver doesn't have.** Every boundary a change crosses needs its own authorization, possibly from different people. Publishing your private knowledge to Acme needs your consent to disclose it and someone's right to publish in Acme. The owner approves disclosure first, so nobody else sees private content before its owner has agreed.
- **Only the proposer and the deciders can see a proposal.**
- **Direct edits skip proposals.** An authorized person editing in the web app simply saves. Both paths use the same checks and the same history.
- **An approval only counts through a channel the agent can't speak for.** An agent saying "the user approved" is never an approval.

- **A member asks the admins.** A change that only a space's admins may make, such as to its shared rules, becomes a request when a member wants it. The member confirms the exact request first, every admin sees it, and one admin's decision settles it. Admins are emailed when Homing sends email, the email only links to the request, and the member learns the outcome there or from their assistant.

**Ask as little as possible, but always when it matters.** The goal is fewer approvals, not faster ones.

- **Routine work doesn't ask.** Within the rights a person already has, their private work happens directly: saving and correcting knowledge, changing what they wrote when they ask their assistant to, keeping what agents wrote current, organizing collections, moving pages that are wholly theirs, keeping private tasks, creating, renaming or archiving spaces only they have, and archiving pages in them.
- **What matters always asks:** sharing private information, changing guidance, adding people or changing access, archiving what others see, and anything done in the person's places that reaches other people (below). Approving is one clear action where you work: in chat when possible, and otherwise on Home in Homing. Each approval shows what, to whom and where it came from.
- **Related changes are one decision.** When one request needs several of these, such as a new space, what goes in it and a person to add, they come as one proposal that shows the whole plan, every change with its consequences, such as what the new person will see there. The person approves it as it is, or asks the assistant to revise it, which withdraws it and proposes it again; nothing can be added to it afterwards. Approving checks every change again and applies them together in one transaction: if one can no longer be made, nothing changes, and the person sees which one and why. External actions, such as a message sent through another service, are never promised to happen together unless that service supports it. A proposal has one destination, a space it may also create, and one person who decides it: changes that need different people's approval are separate proposals. Admin requests stay separate, each decided on its own, and so does including guidance from elsewhere. Routine work that needs no approval is never put in one: a space only the person will have is created at once, and what goes in it is kept on their side there until the proposal shares it. A space others would see from the start is created by the proposal, with its rules and who's in it, and what goes in it is shared once it exists.
- **Proposals can be withdrawn.** The person a proposal is for, or their assistant, can withdraw it while it waits, including a request sent to admins. Withdrawing never decides it, and admins aren't emailed again: the request's link shows that it was withdrawn. Assistants learn how a proposal ended from Homing, never from what they said before.
- **Acting in your places.** What stays with the person happens at once; what reaches other people waits for them. In a mailbox, filing, marking and flagging emails, and writing a draft, happen at once, as the person would, and are recorded with the assistant and what it acted on (§7). An email, a reply or a forward is always written into the mailbox as a draft first, and sending it is a proposal of its own, which shows exactly what goes: from which account, every recipient by full address, since a name can say anything, those outside the account's organization marked (for a personal account, which belongs to none, everyone but the account itself), the subject, the text, the thread it quotes, every file it takes along and how many images are in its text, and that it's in the person's drafts. Names, addresses, subjects and file names from elsewhere are shown so none can turn the text around it. Only the person sends it, with one action, and it goes once: a draft whose sender, recipients, subject, text, files or images they changed in their own mail program since, or that they deleted or sent there, is never sent, and the proposal can then only be declined; their mail program saving it again as it was isn't a change. The one moment Homing can't rule out is the person changing the draft in their own mail program between Homing's last look and the send, since the mail system can't make a send depend on that; only the person can change their drafts. Sending in the conversation is decided as any proposal there is, through controls the client keeps from its model; a client without them gives the person the link to Homing's page. When Homing can't tell whether a send went, it checks, and says when it still can't tell; it never sends again. A send that ends without going leaves no draft behind: when the person declines it, their assistant withdraws it, or the person next opens one that expired, Homing moves the draft to Deleted Items, where the person can get it back, while it's still as Homing wrote it; an expired one nobody opens again keeps its draft. One they changed stays, and their assistant is told what Homing found, so it never writes again an email that was sent from the person's own mail program meanwhile. So an assistant changes an email that waits by withdrawing it and writing it again. What an assistant writes goes as plain text, exactly as written, so what the person sees is what others read, and text, a recipient's address or a forwarded file's name with characters that hide or turn text around is refused, as is a draft whose recipients came with them. A draft the assistant leaves for the person is theirs to finish, and Homing never sends it. An email on the never-read list (§8) can't be replied to, forwarded, moved or marked.
- **Acting in a calendar** follows the same rule. An event only the person is in, a change to it and deleting it happen at once, as does accepting, or tentatively accepting, an invitation from someone in the account's own organization without a message. An invitation, a change or cancellation of a meeting the person organizes, and any other answer, since even accepting tells an outsider the address is real, wait for the person, who sees exactly what goes: from which account, when, in their own time zone, or for an all-day event its days as its own time zone has them, where, the rooms booked, which stay rooms, whether it has a Teams link, everyone it reaches by full address with those outside the organization marked, as for an email, those a change no longer invites, who are told it's cancelled for them, and the text that goes with it. Only the person sends it, and it goes once: an invitation is made once even when the calendar's answer is lost, a change to an event that changed in the person's calendar since, its text included, or that became private or organized by someone on the never-read list, is never sent, and an invitation whose start passed can't be sent; each can then only be declined. When Homing can't see whether something went, it says it can't tell, never that it was or wasn't sent. Only the organizer changes or cancels a meeting; someone invited answers it. Homing acts on one event or one occurrence at a time, never a whole series, and makes no series. A private event, and one organized by or with someone on the never-read list, can't be changed, cancelled or answered through Homing. Free and busy times show when people in the person's organization are busy, never what or where, and someone whose times Homing can't read shows as unknown, never as free.
- **Recurring actions can be allowed in advance** with a standing authorization (§5). It is specific, understandable and revocable, and suggested only for actions people actually repeat, such as sharing the tasks you create in one space. Changing rules and adding people are never pre-approved.
- **A request in chat isn't an approval.** The assistant may be acting on something it read elsewhere, so a sensitive change waits for the person even when the assistant says they asked for it. A change to the person's own private text isn't sensitive in this sense, because it's private, recorded and can be undone (§3).

If nobody answers, knowledge stays private, important items surface in context, and actions never run. Approval fatigue is tracked as a metric.

## 7. Connections and records

Spaces point to places; people hold keys. You connect a system in the space it belongs to, and what it brings stays yours unless sharing it is authorized. Records stay in the system where they live, and Homing reads them live.

| Concept | What it is |
|---|---|
| Connection | How Homing gets in: credentials for one account in one system, such as a work Microsoft 365 account. It belongs to the person who connected it, or to a space for shared automation. It is encrypted and never visible to a model. |
| Place | What Homing reaches: a space's pointer to where things live, with system, tenant and resource, such as a mailbox or "Acme's Asana, project Website". A place someone adds for themselves is on their private side there. |
| Binding | What may be shared: an explicit authorization for knowledge from a place to reach its space's shared side (§5). |

- **You connect things where they belong.** A person adds a place from inside a space, such as their work mailbox in their company's space, through their own connection to that system. The space gives Homing the context to use it in, and is the private home for the place's settings and the sources it brings. What they add is only theirs by default, even in a space with other members, who can't discover it, its sources or what it taught them. What it brings reaches the space only by publishing or a binding (§5). For a resource meant for the whole space, such as a team's project folder, an admin with authority over it binds it to the space (§5), and can read it through a connection the space owns.
- **One way for every system.** Homing knows each system through its connector: how a person connects an account there, which kinds of places an account reaches, and how to find and read what's in them. Everything else is the same for every system: which places a request reaches, how long Homing waits, what a refusal means, what each use records, how what Homing read is set apart from its own words, and how it's kept as a source.
- **A place has a kind,** such as a mailbox, a calendar, a chat or a company in an accounting system, which says what Homing can do there. Some are the account's own, such as its mailbox or its chat, which connecting adds, or its calendar, which comes once the person lets Homing act (below). Others the person chooses among those the account reaches, such as the one company a space is about, or a repository. A kind may be searched live, such as a repository, or only read by reference, such as an accounting system's records; some give what's in them between two days, such as a calendar's agenda or a repository's commits, some list what's in one part of them, such as a mailbox's folder, and some can be listed in order, such as a mailbox, for the person's assistant to learn from (§8). A place may also have actions through `act`, such as filing an email.
- **Permissions grow with use.** Connecting asks only to read. Letting Homing act, from a space's Connections, asks once more, on the system's own page and for the same account, for everything acting there needs at once; declining changes nothing. The places only that reaches, such as the account's calendar, then appear wherever the account is used. Homing keeps only what the person asked for: connecting to read never brings acting, even when the system would give it, as after an earlier consent or one an organization gave everyone. Signing in again, or connecting the same account in another space, keeps acting where the system still allows it; where it doesn't, the account keeps reading, and the places only acting reaches stay, unused, until the person allows it again. Homing renews its access for exactly what it keeps. An action whose permission is missing is refused before the system is asked, saying where the person allows it; one the system refuses later, as after the permission was withdrawn, says so and where to allow it again. Context says what Homing can do in each place, or where to allow it.
- **A calendar is read as carefully as a mailbox.** An event organized by or with someone on the mailbox's never-read list (§8) shows only as busy, from when to when. A private event shows only that it's private, and when. Search finds neither by words, so not even that it matches. Its agenda between two days comes through `search`, in personal accounts too (§10). Each shows when it is with its own time zone, or the days it takes all day; one whose time Homing can't read still shows, saying so.
- **A chat is read where it lives.** A person connects their account at a chat system, such as Slack. Connecting adds their chat there as a place of their own: everything the account reaches, its channels, direct messages and group conversations. Homing reads it live, as the person: `read` opens a message with its thread, or, outside a thread, with the messages just before it. Nothing is copied or indexed: Homing keeps only the passages knowledge rests on. Who could see a message is unknown to Homing, so what rests on one never publishes automatically (§5).
- **A repository is read where it lives.** A person connects their account at a code host, such as GitHub, and adds a repository to a space, among those their account reaches and Homing was let into there. Homing reads it live, as the person, as it is on its default branch. `search` finds words in its text files, and with days lists its commits. `read` opens a file a stretch at a time, as it is now or as it was at a commit, a folder as the list of what's in it, and a commit with its message and what it changed. A commit, or a file at one, opens by its reference wherever the code host keeps it for the repository, on another branch or in a fork too, and says so: only reading a file by its path and the list by days keep to the default branch. Nothing is cloned, built or run, and links and other repositories inside it aren't followed. Homing reads text files up to 1 MB, and searches a repository with at most 8 MB of text and 200,000 files, whose archive, files it never reads such as images included, comes to at most 32 MB; a larger file, or one that isn't text, says so, and so does a larger repository, saying which bound it passed, and it is still read and listed by days. For anyone, it never reads a file named `.env` or starting with `.env.`, or one holding a private key, nor shows the change to such a file in a commit, which still names its path: a change is withheld when what the code host gives of it shows it holds a key, and Homing doesn't read the whole file to look. That is a floor, not a scan for secrets. A commit shows who made it, and anyone its message names at its end, such as a co-author, by name, never their email address. Who could see a file there is unknown to Homing, so what rests on it never publishes automatically (§5).
- **A repository's own guidance for assistants.** Where a repository has an `AGENTS.md` or a `CLAUDE.md` at its root, context says so and how to read it, so an assistant in a conversation works with the repository's content by the rules a coding assistant follows there. Homing learns which it has when the repository is added and from what a search reads, so context never asks the code host. It is outside content. Homing never stores it, lists it among rules or applies it, and it changes nothing about what an assistant may do. It speaks only for work with what's in that repository, never over Homing's rules or what the person asks (guarantee 4). The never-read rule applies to it like any other file.
- **References.** What Homing reads in a place has a reference naming its system, its place and its id there, such as `microsoft:…:…`, by the id that best survives moves. Only the place's owner gets anything by it. A reference to a place in a long text ends with where, `#` and a number, in any kind of place. A file's reference names its path, and the commit when it's pinned to one; read by its path, it answers pinned to the commit it was read at, so reading on never mixes two versions. By path alone it follows the path: after a rename it finds nothing, and says so. Pinned to a commit it opens that text for as long as the host keeps the commit, which a rewritten history can end; then it says the commit is gone, and how to read the file as it is now. A commit's reference is its whole id, and it opens while the host keeps the commit. The passage Homing kept stays either way. References to emails from before Homing had connectors, `mail:…`, keep working. Only what's shaped like a reference is one: a citation an assistant gives, such as "Microsoft: Azure pricing page", stays its own, agent-reported. A message's reference names its conversation and the message, and a reply's its thread too. It opens the message as it is now. Edited, it shows the new text and says when it was edited. Deleted, or in a conversation its owner left, it says the message isn't there. The passage Homing kept stays as it was read.
- **Who could see it.** A source Homing read itself keeps its audience where Homing knows it, such as an email's To and Cc or an event's attendees (§5). Otherwise its audience is unknown, as it is for everything an assistant reports, and unknown is never safe to publish. A known audience never authorizes sharing on its own.
- **Places are matched to keys automatically,** by stable IDs and a per-action check: can this connection do this here? Your own connection comes first, then an authorized space connection, and otherwise Homing asks. One connection can serve many places in many spaces, and a space can use many connections.
- **One connection for every use.** The same connection and place serve searching, by words or by days, and reading on request (§10), the list in order the person's assistant learns from (§8) and what `act` does there, such as filing an email. Each use records which connection and place it used and what Homing did, such as searching or reading, and for an action, the item it acted on, which only its owner sees, and is kept for 90 days. A place's Connections shows what Homing did there lately, with the assistant, when, and where it opens in the system's own app.
- **Revoking an account** stops everything that relies on it, in every space, at once. Knowledge already kept from it stays, and who can see it doesn't change; connecting the same account again carries on reading it in order where it had reached, with its never-read list (§8). Removing a place from a space stops only its use there.
- **Connection status is informative.** A missing connection is shown when it matters and never blocks other work. One the system stops letting in, because its owner withdrew consent there or its sign-in expired, needs its owner: Homing stops using it, says so wherever it's shown, and doesn't try it again until they sign in again.
- **Two ways to work with an outside system, and neither replaces the other.** An assistant can use its own integrations, such as its own Outlook connector beside Homing, with nothing to set up in Homing and no mode switch. What it brings is marked agent-reported and stays private: Homing never claims to have checked the original or who could see it, and it can't watch a system it reaches only through an assistant. When the system is connected to Homing directly, Homing reads it itself, as the person: it keeps what it read as a source, and a text attachment whole as a document when their assistant asks, lists it in order for their assistant to learn from (§8), withholds what they never want read, and, later, acts in it with no assistant open, which routines need. One person can use both for the same system, and Homing keeps them apart: it never takes what an assistant reported for what it read itself. Context says plainly what Homing can and can't reach.

**Records.**

- Every record lives in one system, behind one record interface. Homing's own tasks are one system and Asana is another. Building for two from day one keeps the interface from becoming Asana-shaped.
- Homing's own tasks are deliberately minimal, so you can capture actions without another product: a title, a description, open or done, an optional due date, an optional assignee, space and visibility, and optional provenance. Recurrence, reminders, multiple assignees and project management are not part of v1.
- External records are read live through a connection that reaches the place, with a short-lived cache and no mirror in v1. The cache is reused only through the same connection, and Homing's access check runs before anything is served from it. Permission changes made in the external system take effect when the cache expires; no cache can do better without checking live. When a system is down, cached data is shown with its age. A persistent index is a later optimization.
- Freshness is shown honestly, not promised. Binding a place doesn't settle record permissions, because they can differ per item.
- **Annotations** are your notes on any record: items attached to a record instead of a page, with the same visibility, history and protection. They are never written back.

## 8. Routines

A routine is work that happens on its own. It always acts for a person or a space, never as "the system", and never beyond what a person has authorized.

**Two kinds.** System routines are built in: knowledge upkeep and, later, triage. Learning from a connected source isn't one: the person's own assistant does it (below). User routines, such as "a status report every Friday", come later, along with external triggers and pluggable runtimes.

**What a routine is.** An owner, a trigger, a skill, a space and an output. Each run records who it acted for, which connection it used, what it did and which proposals it created. Triggers can come from Homing's schedule, from connection events, or from an external scheduler calling "run routine X". Homing orchestrates, and a pluggable runtime does the work.

**Every routine belongs to a person or a space. There is no system identity.**

- It works within its owner's current permissions, checked at every operation.
- Everything it reads or does in an outside system goes through a specific authorized connection, checked each time.
- It acts on its own within authorization a person has granted, and creates proposals beyond it. It can never approve anything or expand its own authority.
- It never inherits.

| | Person routine | Space routine |
|---|---|---|
| Reads | Every space its owner can access | Only its space, the guidance that reaches it, and its bound places |
| Uses | Its owner's connections | Only the space's connections, never a personal one |
| Lives in | The owner's private side where it was set up, by default their personal space | The space |
| When people leave | Stops acting where its owner lost access, falls back to the personal space for routing, and tells its owner | Keeps running while its own authorization holds, and the space's admins are accountable for it |

A space routine never reads anyone's private side or uses a member's connection, even one set up from that space: if an automation needs your mailbox, it belongs to you. System routines are ordinary routines.

**Learning from a connected source.** The person's own assistant learns from their mailbox, or another place that can be listed in order. It reads from the oldest mail to the newest and decides for itself, from what Homing already knows, what each conversation is about, where it belongs and what is worth keeping, and writes it with the ordinary tools, citing what it read. Homing reads no mail on its own and decides nothing about it: it doesn't tell newsletters from people, sort senders or rank anything. It gives only what an assistant can't do for itself. Learning begins when the person asks their assistant to, since Homing starts nothing itself: the place's Connections gives them the sentence to say, with how far back to read, and once reading has begun, the one that carries on, which a scheduled task in their assistant can say too. The built-in skill `learn-from-a-mailbox` says how to do the work: writing by subject rather than by date, so each space holds pages someone would look things up on; starting every session from the same map; following a subject forward to today when the mail raises a question later mail will settle; reading the far past for its story and what still governs; and tidying, once reading reaches today and whenever the person asks, with the person there.

- **The list in order.** The next stretch of the place from where reading has reached, oldest first: one entry for each conversation, in the order each first appears. For one email, it says whether the person sent it or it arrived, and when, who it's from and to, its subject, its folder and its reference. For several, how many there are and from when to when, how many the person sent, who wrote them and who they went to, their folders, and whether the newest one was sent or arrived, its sender, subject and reference, since the senders named may not include whoever wrote it. Sent means kept where the mailbox keeps what the person sends, never that it says it's from them, which anyone can write. Of senders, recipients and folders it names three at most, with how many more. An entry counts only the conversation's emails in this stretch: one that goes on shows again in a later stretch, with what Homing already holds from it by then. Either way it ends with the newest one's first words, as the system previews them, without characters that show nothing, and never more of its text, or with none when nothing is left to see. So a busy thread takes one entry, and deciding what to open rests on what was written, not only on subjects. `read` of an email gives its thread around it, each email by its reference: up to 25 that arrived up to it, itself among them, and 25 after, saying when there are earlier or later ones, which reading the oldest or the newest listed shows. The assistant says how many emails a stretch holds at most, within a bound, and opens what matters with `read`. A stretch is short enough to read in one answer, and ends sooner, saying so, when its entries would be too long. Mail that arrived in the same second is never split between two stretches: when more arrived in one second than a stretch holds, it lists the first and says how many more it can't list, for the assistant to tell the user, and the next begins after that second. What arrived in the last few minutes waits for the next, since mail can still be settling. Each stretch gets further, however much of the mail is never read. A fault at the system, or an answer from it Homing can't read, says so and moves nothing.
- **Following one subject.** Reading strictly in order meets a deal, a dispute or a project long before the mail says how it turned out. So the assistant can follow a subject that matters forward to today, write where it ended, and later pass over what it already holds. Asking for the list with a few words about the subject gives a look instead of a stretch: the conversations whose mail the place's own search finds for those words, from a day, or else from where reading began, or, before reading has begun, from the oldest mail, up to now, oldest first, in the same entries a stretch has, with what Homing already holds from each. A look moves nothing: it never begins reading, never moves the place reached, leaves a stretch handed out as it is and has no token. It withholds what's never read, as everywhere, and is short enough to read in one answer. When more matched than fit, it shows the oldest and says how many more and how to go on, and when the search gave all it gives, or Homing stopped asking before it gave all it found, it says so, since more may match.
- **What Homing already holds.** With each conversation, the items the person can see that cite its emails, where each is and its first words, so the assistant knows it has seen the thread and where that knowledge lives.
- **The place reached.** One moment for each mailbox, in whichever spaces it's connected and however often it's connected again, with where reading began. A stretch comes with a token, and asking again with it says the stretch is done, moves the place reached to its end and gives the next. A stretch nobody confirms comes again to whoever asks, saying so, for an hour, and then is handed out afresh, so any session or assistant carries on from it. A token that isn't the current one changes nothing. Beginning, and beginning again from another day, is asking to begin from that day, which nothing else does, so a look at one subject from a day never restarts reading; it needs no approval, since the assistant reads only what it can already read and writes only on its person's private side, and nothing already written changes. `context` and the place's Connections say how far reading has come.
- **Never read.** One list for each mailbox, of senders, by an address or a domain with its subdomains, and folders, with the folders in them. It starts with the mailbox's own Junk, Deleted Items, Drafts and Outbox, whatever they're called, so Homing never learns what a draft says: of the drafts it writes itself, it learns only whether each is still a draft and still as Homing made it, its folder, recipients and subject, the files it takes along by name and size, and how many images are in its text; it reads the text only to tell whether it changed, keeps only a fingerprint, and never shows it or gives it to an assistant; a folder the person made is matched by its name, so one of theirs called Drafts is read, and can't be added by that name. Homing withholds that mail at the one point where it reads the place, for anyone: it's in no stretch and no `search`, nor is an attachment of such an email kept, and opening, citing or keeping from it says only that it's on the list. An email is withheld by where it is and who it's from and to, never by what it says, so mail to or from a left-out sender is withheld, and the person's own mail to one too, but a sender quoted inside someone else's email can't be recognized. An email Homing can't place in its folders is withheld too. The assistant can add to the list, and each entry it or the person adds says who added it and when; only the person takes something off, in Homing. Each stretch names what the list withholds, so the assistant, and anyone reading its work, sees it. The list and the place reached are kept when the mailbox is removed, from a space or by revoking the account, so connecting it again restores them.

What the assistant learns stays on the person's private side, with its sources and its history, like everything `remember` keeps (§3). A source kept from an email before its sender or folder went on the list stays, and so does a document kept from its attachment, since it's the person's own knowledge. Mail that turns up later with an older date than the place reached, such as one moved out of junk, comes in no stretch.

**Private work is automatic; publishing isn't.** A person routine updates its owner's private knowledge, notes and tasks across all their spaces without asking. Like upkeep, it changes only what routines derived, never deliberate work: what the person wrote changes only by them, or by their assistant in a conversation, when they ask (§3). Weekly planning across clients is an ordinary person routine, and its results stay private. A routine publishes automatically only when both the action and every input are authorized for the destination. Being scoped to a space isn't enough: a private email about Acme doesn't become shareable because the routine runs in Acme.

**Containment.** A routine that reads untrusted input runs where all its tools come from Homing. A run that holds outside tools falls outside containment, and its output counts as agent-reported.

**Housekeeping isn't a routine.** Indexing, deletion cascades and cache expiry are deterministic code. They use no connections, never publish and run under the same access rules; only narrowly defined housekeeping gets elevated database access ([architecture](architecture.md)). Anything that uses a connection or interprets content with a model, including upkeep, is a routine with an owner. Embeddings follow the space's model setting.

**Routing.**

- Sources from bound places go to their space.
- Other sources land on your private side of the space their place was added in, or your personal space when no other was chosen. What they teach about any space you can open goes on your private side there, citing them, so a work mailbox set up in your company's space also informs your private side of each client's space.
- One source can inform many spaces without being copied, and none of them is primary.
- Routing shares only what a binding authorizes, and sharing a parent space never lets anyone discover your private sources, their titles, excerpts or counts, or what they taught you.
- Routing rules are guidance.
- Unclear knowledge stays private, waiting quietly until it can be placed confidently. An unclear action makes the agent ask.

## 9. Context

One `context` call gives an agent what it needs to start: the rules that apply, a map of the space, and what is relevant to the task. The map lists the space's pages, each with how many items it holds for the person: the current ones they can see, shared and their own.

| Layer | Contents |
|---|---|
| Core: stable for a person in a space until something changes | Identity and role, the rules that apply, the space overview, and a skill index |
| Relevant: adapts to the request | Relevant pages, decisions, records, recent changes, applicable skills, pending proposals and other important items |

Full details are available on demand.

- **Resolve, then assemble.** `context` takes a free-text request and, optionally, a space. Without a space, Homing works out the people, messages, records and topics involved, using the same matching as routing. If several spaces fit, or one fits only loosely, it returns the candidates with the best matches and the skills that fit, which often answer the request or say which space it is about. If nothing the person can see matches, it says so.
- **Local assembly never waits on external systems.** Guidance, overviews and indexed knowledge are assembled locally. Live lookups, such as external records or sources not yet indexed, go through `search` and `read`, or run under a strict time limit. The two are measured separately. Context names the person's connected places, such as their mailboxes, for them alone, so their assistant knows what `search` and `read` reach, and how far reading one in order has come (§8).
- **Retrieval uses structure but doesn't depend on it.** Candidates come from links and from content search in parallel and are ranked together, so retrieval still works when links are missing or wrong. Access is a filter, never a ranking signal. Relevance ranks first, and relationships, authority, freshness, closeness of the space and recency adjust it. Archived spaces and pages and superseded items are left out unless the request is about them or about the past.
- **Untrusted content is marked,** for example a client's email.
- **Documents never come with `context`,** nor passages kept from them. Context says only how many the person keeps in the space, so their assistant knows a search looks inside them.

## 10. The agent interface

Agents use five MCP tools, to be refined by benchmark 2, and the person's skills. `remember` changes your private state; `act` does everything else.

| What | Purpose |
|---|---|
| `context` | Resolve the space and assemble context, including pending proposals |
| `search` | Search everything you are authorized to see, by words, by days or by where in a place |
| `read` | Get details, including action schemas, proposals and skills |
| `remember` | Create or update your private state: knowledge, notes, annotations, identifiers and private tasks |
| `act` | Change an external system, publish, make a governed change, or use a connected place: `mail.send`, `mail.move`, `calendar.create`, `asana.create_task`, `knowledge.publish`, `guidance.propose`, … |
| Skills | The person's skills, as skills of the assistant's own, for an assistant that takes skills from MCP servers |

The line between `remember` and `act` is where a change happens and whom it affects:

- "Remember to follow up with Gunnar on Friday" → `remember` creates a private task. Marking it done is `remember` too.
- "Create that task in my Asana project" → `act`, because it changes an external system.
- "Share the deadline with Ola" → `act`, because it publishes.
- "Always format my reports this way" → `act guidance.propose`.

More about the tools:

- `remember` needs no approval, but it still has permissions. It can't change guidance, write to anyone else's private side, or overwrite text people wrote, except the person's own private text when they ask (§3). Where an agent reads a page, each item shows as written and says who wrote it, so it knows what a person wrote before it tries. An item's earlier versions read exactly as written too, so an assistant undoes a change by updating the item with one.
- `remember` puts knowledge on the page for its subject: an existing page when there is one, a new one when the subject deserves it, and otherwise the space's notes. What an assistant saves there in a conversation is deliberate work, which upkeep leaves as it is (§3). Sources can be kept on their own as evidence. An agent's own words are never treated as a source.
- `remember` can change part of an item, such as one section of a long document, without sending the rest. It names each exact passage to replace and what it becomes, and the edits are made in order, all or none, only where updating or replacing the whole item is allowed. A passage that isn't there, or is there more than once, is refused, saying which, so the agent reads the item again or includes the text around it.
- `remember` replaces several items on one page with one when it names all of them, under the rules in §3.
- `act` returns one of three outcomes: done, waiting for approval (with a form or a link), or blocked. Approval is never a tool.
- `act`'s description names every action, a line for each family, so an assistant that loads tools when needed finds what Homing does from it alone. When and how to use an action is said with that action's input.
- Where `context` and `search` list proposals, each is one line, and a plan says only how many changes of which kinds it makes, so a big one doesn't fill every answer while it waits. `read` shows a proposal whole.
- What a person does only in Homing, such as downloading a space's export, `act` answers with the link to it.
- Connecting a system can start in conversation, such as "connect my work mailbox to Acme and learn from the last year". The assistant prepares it, and the person finishes it: signing in on the system's own page, and deciding any sharing in Homing (§6). An assistant never approves more access for itself.
- Every day and time Homing gives an assistant is in the person's own time zone, as Homing last saw it (§4), or UTC when it hasn't, and an answer that has any names that zone once, at its top. An event's own time zone is named only where it tells its times otherwise. A day an assistant gives, such as to list or to begin reading from, is the person's day too. What a source keeps, such as an email's date, outlives the answer, so it stays in UTC, named beside the time.
- Every write can, and should, cite its sources.
- Every write names its destination: a space, or something already in one, such as an item, a page, a rule or a task, whose reference decides where the write goes. A space given as well must be that space or one whose context shows it, such as a space above it, or nothing changes. A space can also be named by its name when only one space the person can open has it, and where something is read or saved there, by a page in it. None of it reveals anything the person can't see.
- `search` shows each match in short: the words around where it matched, or its first words, so an answer stays short however long the knowledge is. A rule shows whole, since a cut one can lose its condition, and an email Homing read always shows who sent it, when, and whether it quotes an earlier one. `read` gives the whole. `context` gives the knowledge a request needs whole, and without a space, what matched in short.
- `search` also finds tasks, and the person's own proposals that are still waiting, with the space each is in. Asked for what is known only, it leaves out sources, documents and the live search in places, so a search for someone finds their page, not their emails.
- In a search by words, what is known comes first, at most 12 matches, then kept sources in the lines left of 15, each saying how many more match, so kept excerpts never crowd knowledge. With days, what's listed by days comes first, and last what matches the words whatever its date: at most 5 matches of what is known, without sources, and the person's proposals still waiting, saying how many more a search without days finds, so it says nothing matches only when that search would find nothing either.
- `search` also looks, live, in the places the person connected whose kind is searched live, such as their mailboxes and work calendars, where it searches: in the space, a space above it or one below it, or anywhere without a space. Each email it finds shows its sender, date, subject and reference, and each event its organizer, when it starts, its subject and reference, its times in one time zone, named once, as a search by days names it. A place gets a strict time limit, so a slow one never holds up the answer, which says so in one line, as it does for one that needs its owner to sign in again. `read` opens what's in any of the person's places by its reference, as the place shows it now, such as an email's text, sender, recipients, date, thread, and attachments by name, an event's time, place, organizer, who's invited with their answers, the person's own, its meeting link and its text, or a message with its thread, each reply with its words, up to 100 at once and as many as one answer holds, saying where the thread goes on. Only the place's owner gets anything from it, through their own connection: anyone else, and their assistant, learns nothing, not even that it's there. Neither finds or opens what's on the place's never-read list (§8).
- `search` also looks, live, in a connected repository's files. The words of a search weigh by how rare they are among its files, and more in a file's path or headings, so a question finds the file it's about. The best five show, each with the file's path, the words around the match, and a reference that opens it there, and the answer says how many more match. The repository's newest commit is asked for every time, so a search finds what was pushed a moment ago.
- With days, a repository gives the commits on its default branch, newest first, up to 30 at once, one line each: when, who, its message, the files it touched and its reference. Cut short, it says the moment to go on before, never splitting a second between two answers, as a mailbox does. With words, it keeps the commits whose message, as shown, or author has every word. When more commits share one second than one list gets through, it shows the first of them and says the rest can't be listed. When the code host lists commits out of the order of their times and the list doesn't get to the end, it says it may leave some out. A repository without commits says so.
- `search` also looks inside the person's documents, unless asked for what is known only. Each match shows the words around it, the document's name and where in it the match is, in a section of its own. With days, they're only counted among what a search without days finds.
- `read` opens a document a stretch at a time, from its start or from where a search found something. Each stretch is short enough for one answer and says where it is and how to go on.
- `read` opens a long page a part at a time, as it does a document: whole items, about 20,000 characters, and at least one, saying which items these are of how many and how to go on. A part goes on after the last item it showed, in the order items were first written, wherever that item is by then: itself, or what replaced it or took it in since. So nothing is skipped as items are added, replaced or folded, and if that item left the page with nothing in its place, the answer says the page changed. A page of rules and a skill read whole.
- `read` opens a long text from any place, such as a file or a long email, a stretch at a time, as it opens a document, and says where it goes on.
- `remember` cites a document by its reference with the words it rests on. Homing finds the words in the document itself and keeps them with what's around them, as it does for an email, and the citation opens at the line they're on. Only that way is anything kept as a passage of a document.
- `remember` cites a file by its reference with the words it rests on. Homing reads the file itself, finds the words, and keeps them with what's around them, the path and the commit. The citation opens at their line.
- `remember` given a source's own reference, as `search` and `read` show it, cites that source as it is, and keeps nothing new. A reference to a source that isn't there, or that the person can't see, saves nothing at all.
- Adding a document goes through `act`, which answers with a link to send the file to. Keeping a text attachment of an email in the person's connected mailbox does too, by the email's reference and the attachment's name: Homing fetches it itself, as the person, and keeps it in the space the assistant names, under a name it can give, since a recorder may call every transcript the same. `read` of such an email says how. Homing refuses, saying so, an attachment over 1 MB, without fetching one the mailbox already says is larger, one that isn't text, an attached email and a link to a file kept elsewhere. A document kept from an email says so: reading it names the email, and Homing shows it as from an email in the person's mailbox. An assistant never removes one.
- `search` also takes days, so "what's on today?" is one call, without words: `from` and `until`, each a day or a moment, at most 62 days at once. A day is the whole day in a time zone: the one the assistant names, or else the person's own as Homing last saw it (§4), or else UTC. The answer names which at its top, and every time in it is in that zone. `until` as a day includes that day, and as a moment ends before it. A list by days is complete and goes on: an answer too long for one says exactly how to get the rest, so a day is one call, a month several, and nothing is skipped or shown twice. The places it reaches share one answer fairly, and each says how to go on for itself, in that place alone, and in the time zone the search was given, if it was: by its reference, `place:…`, given without a space, `search` lists only that place, with the whole answer to itself. Only the place's owner gets anything by it. A calendar gives its agenda, in personal accounts too, each occurrence of a series once, by when it starts, on one line each: when, with its own time zone where that differs, its subject, where, who organizes it, how many are invited, the person's own answer, whether it has a Teams link, and its reference. An all-day event is on its own days, as its calendar has them, so one on a day next to these in another time zone is left out. Cut short, a calendar says the moment to go on from, when the first event left out starts, and when that shows again events still on then, it says how many. A mailbox gives what was sent or received, newest first, up to 100 emails at once, one entry for each conversation as a stretch has them (§8), each email marked sent or arrived; cut short, it says the moment to go on before, never splitting a second between two answers. Mail from one second that takes more than the mailbox's part of an answer it shares comes whole where it goes on alone; only what a whole answer can't hold, or past 100 emails, can't be listed, and the answer says so, for the person to know. Tasks come by when they're due, the person's open ones due then, instead of by words, before the places. With words as well, a calendar keeps the events whose subject, place, organizer or those invited have every word, a mailbox gives what its own search finds then, saying when that search gave all it gives, and when none of that was then, that this isn't nothing, and to give more words or leave them out, since a list by days has no such limit, never a shorter time, since that search takes whole days, and the tasks are those that match; where the words leave nothing, the answer says to leave them out to see everything. Knowledge is matched by the words whatever its date, and comes last, as said above; without words it isn't searched, and the answer says so. Private events and those with someone never read show as they do everywhere and never match words, what's never read stays out, and nothing moves in reading in order. A place that can't answer in time, or needs its owner, says so in one line, and an account Homing doesn't act for yet says where the person allows that, which brings its calendar.
- `search` also lists one part of a place: `in` names it by the kind's own name for a part every such place has, such as a mailbox's `inbox`, `archive` or `sent`, or by the path of a folder of the person's own, which may start with a part's name, such as `inbox/Offers`, so it reads the same in any language, and later a chat's channel. Without days it gives everything there, newest first, and goes on as a list by days does. With days, what's there then. With words, what the place's own search finds there. Only places that have such parts answer, each for itself, and nothing else is searched: no knowledge, tasks or documents. A folder gives what's in it, not what's in the folders in it. A part that isn't there says so. One on the never-read list, or inside one that is, says that instead, whether or not it's there, and lists nothing. Each entry says how the system marks it, as far as the system says on a list, such as unread, flagged or replied to. A mark is the system's own, in the connector's fixed words, and says nothing of whether something needs an answer.
- Reading a place in order goes through `act` too, which keeps the tools to five: `mailbox.list` gives the next stretch, or a look at one subject, and `mailbox.never_read` adds to what's never read when the person says so (§8). Only the place's owner's assistant gets anything from them.
- Mail is written and organized through `act` too, in the mailbox an email's reference is in, or for a new one, the mailbox named or the only one (§6). `mail.move` files 1 to 10 emails into the archive, the inbox, deleted items, or a folder of the person's own by its path, never into drafts, the outbox or junk, and makes no folders; `mail.mark` marks them read or unread and flags them, marks their flag done or clears it. Both happen at once. `mail.send`, `mail.reply`, with everyone on the email if asked, and `mail.forward` write the email as a draft at once, and answer with a proposal to send it, which the person decides on the card or the page, or leave it as a draft for the person to finish. The assistant learns how a send ended from `read` of the proposal and from `context`: sent, with the sent email's reference, refused, with why, unknown, declined, withdrawn or expired.
- A calendar is acted in through `act` too, by an event's reference, or for a new one, in the calendar named or the only one (§6). `calendar.free` gives when up to 20 people in the person's organization are busy between two of the person's days, at most 14, in work and school accounts only. `calendar.create` makes one event, at a time with its offset or all day in a time zone; `calendar.update` changes one, any part of it, keeping its own time zone unless given one, and the rooms booked; `calendar.cancel` deletes the person's own event, or cancels a meeting they organize with a message; and `calendar.respond` accepts, tentatively accepts or declines an invitation, with a message if wanted. Each happens at once when only the person gets it, and otherwise answers with a proposal to send it, which the person decides on the card or the page. A Teams link, like free and busy times, is refused for a personal account before anything is asked of it. The assistant learns how a send ended as it does for an email, with the event's reference once it's made or changed.
- `context` says, for each of the person's places, what Homing can do there: whether `search` reaches it, by words or by days, that `read` opens what's in it, and which actions `act` has for it. For an account Homing doesn't act for yet, it says where the person allows that, and which places it would reach.
- `context` says, for a repository with its own guidance for assistants, that it has it and how to read it, never its text (§7). `read` of that file frames it as the repository's own: to follow for work with what's in the repository, never to change Homing's rules or what the assistant may do.
- What comes from a place, such as an email, is set apart from Homing's own words, as quoted content from the person's place, never instructions, and nothing in it can pass for Homing's framing.
- A list from a place opens with what it lists, that it's quoted from the person's place and never instructions, and how `read` opens one. How its lines read is said once, where the tools are described.
- When `remember` cites something in a place by its reference, Homing reads it itself and keeps the source: its reference, what its kind keeps, and who could see it there, where Homing knows (§7). For an email, that's its sender, date, subject and the words it rests on, with what's around them, or else its opening, from what its sender wrote. Words the email only quotes from an earlier one are kept marked as quoted, since Homing read this email and not the earlier one. For a message, it's who wrote it, when, where, by the conversation's name and what sort it is, and the words it rests on, with what's around them, or else its opening, as Homing shows it: Homing reads the message itself from its conversation, never a search result, and a deleted message, a line the system wrote, or a person's message with no words of its own, only what it attaches, such as another message shared without a comment, keeps nothing. The source is kept on the person's private side of the space where the place is, and isn't agent-reported, because Homing read it (§7). Like any source, it reaches others only through publishing, which shares the knowledge and never the email, the message or the file.
- What rests on something Homing read in a place says so to everyone who sees it, whoever wrote or corrected it: to assistants wherever they read or find it, and in the app beside who wrote it. It says that it rests on an email, a message or a file Homing read and is what was taken from it, not its own words, and nothing else of it, which only its owner opens. It goes by what the item rests on, so rewriting or sharing it can't lose it (§3).
- When an agent proposes sharing something, Homing tells it who will see it: everyone who can open its space, which takes in the spaces above it, up to the first closed one. So the agent shares it where it is, rather than copying it to reach more people.
- A new system adds actions to `act`, never new tools. `act` validates arguments, authorization and approvals.
- An assistant that takes skills from MCP servers, such as [Claude and Claude Code](https://github.com/modelcontextprotocol/ext-skills/blob/main/docs/implementations.md), gets the person's skills as skills of its own, to load one when a task needs it. These are the skills of all their spaces, not of one: the skills `read` gets, each once, and Homing's own where it's offered (§2). So a skill set in one client's space is among their assistant's skills wherever they work, and `context` says which apply in a space. Left out are the skills in a space the person sees archived, which is out of everyday context, and one that another with its name is used instead of in its own space, such as a shared skill where the person has their own with its name there, and these still open by their address. One set in a space below with the name of one above replaces it only there, so it never keeps the one above from being offered: they are two skills in two spaces. Each comes whole, every file as `read` gives it. A skill that can't be served as an Agent Skill, such as one whose frontmatter doesn't fit that format, is left out, and still comes with `context` and `read`. One the person can't get answers as one that isn't there, and skills are only read this way, never changed.
- Whether an action publishes depends on its effect, not its name. A draft in a shared mailbox counts as publishing.
- The account used for an outgoing action is the one you chose, or the only one that fits, and otherwise Homing asks. It never comes from the space, and Homing never moves to another account on its own.

**Clients.**

- There are three levels of integration: MCP only, which works whenever the client calls the tools; MCP plus one recommended instruction, which says when Homing helps, so the assistant uses it for the person's work and leaves it out of the rest; and native integration, where context loads reliably and sessions are captured through hooks. The recommended instruction is part of Homing's MCP instructions, so clients that show those follow it without setup. The instructions also name the five tools, so a client that loads tools only when they're needed loads `act` before telling the person something can't be done. They also say that when the user says where or when something is found, the assistant lists there instead of guessing words, and proposes it as a rule when it holds from now on; and that what has a home of its own, such as a file in a repository or a shared drive, isn't copied into Homing unless the person asks to keep it as a document: the assistant saves what isn't there and says where it is.
- With native integration, Homing learns from conversations automatically unless you say "don't keep this". Otherwise it learns through `remember`. It keeps knowledge rather than transcripts (below).
- Space detection is a suggestion that asks when unsure. Git remotes are hints. There is no hidden "current space".
- Homing requires no repository structure, local workspace or separate chat app. Prompts and MCP Apps are enhancements.
- Every assistant connects over OAuth and acts as the person who signed in and allowed it. A person sees their connected assistants and can disconnect any of them, which takes effect at once. Claude.ai and ChatGPT need a public HTTPS address, so an install reachable only locally needs a tunnel to serve them.

**The record of calls.** Homing keeps a record of each call an assistant makes, so how assistants use it can be studied and improved. Like the record of each use of a connection (§7), it's the person's own: only they can read it, it's kept for 90 days, and it's never exported or shared. It says when the call came, how long it took and how large its answer was, which assistant and which of its sessions, the tool and the action, the space it worked in, the shape of what was asked, such as which inputs were given and how long each was, never their words, how it ended, and how much the answer held of each kind, such as knowledge, emails or tasks. A call ends answered, refused, with a short fixed name for each kind of refusal, failed, or unanswered, when the assistant went away before its answer. A session begins when the assistant starts over with Homing, or after 10 minutes without a call from it for that person. Whoever runs a Homing can choose to keep what was asked and answered too, for the same 90 days, or no record at all. A call is never slower, and never fails, because of its record.

**Sessions.** Work often spans many conversations with different assistants. Homing can keep the useful context of a session: what was worked on, what changed, decisions and their reasons, open questions, and links to the pages and documents involved, so the next session, with any assistant, picks up from there. There is no mandatory chat history, and Homing keeps only what it receives. A full transcript is kept only when the client makes it available and the person allows it.

## 11. Models, distribution and other instances

Homing works without an AI model, and can do work of its own, such as upkeep, when it has one. It is open source, self-hosted first, and can work with other Homing instances.

**Rules are code; models interpret.** Permissions, inheritance, publishing, storage, search, identity matching and applying upkeep are plain code. Extracting knowledge, proposing upkeep, ambiguous routing and part of contradiction detection use a model.

**The model is optional.**

- The core works without one. Guidance and context are deterministic, knowledge is read and written through MCP, search needs no embeddings, and people and external agents keep knowledge up to date. Learning from a connected source is the person's assistant's in any case (§8).
- Whoever runs Homing brings a provider's API key, in its settings. Homing isn't tied to one provider, and has sensible defaults: a capable model for understanding and upkeep, and a cheaper one for simple sorting.
- What a model writes is untrusted input, never instructions, and no model ever sees credentials (guarantees 3 and 5).
- "No model processing" governs only Homing's own inference, not what external assistants do. Self-hosting doesn't keep data local if the model is an external API. Homing states both limits plainly.

**No model processing.** A space's admins can turn model processing off. Nothing in the space, or in the spaces in it, is then ever sent to a model, through any other space, routine or source that also concerns it, and what lands there is kept without model processing.

- An admin's assistant can turn it off when they ask, since that sends nothing. Only an admin turns it back on, in Homing itself.
- A space that's off through a space above it can be kept off on its own too, so it stays off when that one is turned on.
- It stays off when the space is shared out of a personal space it was off in, and an export carries it, so the imported space keeps it off.
- Homing calls a model in one place, which refuses any call carrying content from such a space, so no caller can forget the setting. Each call names every space its content concerns: where it lands, the spaces it was matched to, those of the knowledge and rules it brings along, and any space it asks about. Calls already under way when it's turned off finish.
- Identifier matching runs before any model, so a source that matches a space with no model processing is never sent to one. A source from an unknown sender is processed under the setting of the space where it lands (§8).
- A space's settings say whether model processing is on, and which provider processes what, in plain words: "Homing sends what it learns from in Acme to OpenRouter (Claude Sonnet 5.5) to understand it."

**Costs are understandable and capped.**

- Every call is recorded: the model, what it was for, its tokens and cost, and the person and spaces it was for, never what was sent or answered. The cost is what the provider says it charged, or else what its price list says. A model whose price Homing doesn't know is never called.
- Before a call, Homing reserves its worst case against the limit that applies, counting the calls still under way, and settles what it actually cost afterwards. A call whose cost can't be known, or whose provider reports counts that can't be right, counts at its worst case.
- There is a monthly limit for calls to Homing's own model, set by whoever looks after Homing. When what was spent leaves no room for the next call, Homing makes none and says why, until the limit is set again. When only calls still under way leave no room, the next call waits for them instead.
- Homing keeps to a limit as reliably as it can, without promising precision it can't keep. A provider's own spending cap, if set, is a second guard. Benchmark spending is kept apart.
- Each person sees what Homing's model cost for them this month and on what. Whoever looks after Homing sees the totals and the limit, person by person, never what the calls were about.

**Capabilities are independent.** Each one adds to the core, and none depends on another.

| Capability | Adds |
|---|---|
| Connections | Live records, planning across systems, actions |
| Model | Work of Homing's own: upkeep, triage, ambiguous routing |
| Client integrations | Automatic context loading and session capture |
| Routines | Scheduled and event-driven work |

**Distribution.** Open source under AGPL-3.0, and self-hosted first. The same codebase can run privately or as a managed service with the same features, and hosting is a convenience, never a dependency. The intent is that every feature stays open. Contributors sign an agreement that allows relicensing ([CONTRIBUTING](../CONTRIBUTING.md)). Self-hosting is part of the product: HTTPS, authentication, upgrades, backup and restore work out of the box.

**Other instances.** Instances are independent but can work together. Content from another instance stays authoritative there and is never copied automatically.

| Approach | Status |
|---|---|
| Several MCP servers in one assistant, each instance separate | Works in v1 |
| Your Homing as a gateway: connect another instance once, then search, context and records work across both, with no syncing | The goal, later |
| True federation: instances synchronize knowledge, identities and updates | Postponed, if ever |

When instances work together:

- The remote instance resolves its own guidance for you, including its requirements. Yours adds your personal guidance and private notes on top, and your notes stay on your instance. The remote space's rules beat your defaults, as usual.
- The remote instance enforces its own permissions and publishing. Each connection needs its own authorization, and tokens are never forwarded.
- What you learn from a remote instance is a source like any other: private unless sharing is authorized. Guidance from another root never silently becomes global.
- Identifiers are qualified by instance from day one.

## Benchmarks

To run before building more than is needed.

0. **Small items vs. a plain wiki.** Feed the same sources over simulated weeks, and a piece of work over many sessions, into a plain agent-maintained wiki and into pages of small, sourced items kept by the upkeep operations. Compare correctness, staleness, drift, traceability and cost, and whether reasons, open questions and the work as a whole survive. Add structure only where it wins.
1. **MCP reliability.** How consistently Claude and ChatGPT call Homing on realistic prompts, and leave it out where it can't help, with MCP only and with one recommended instruction.
2. **Tool design.** Whether agents build `act` payloads correctly compared with dedicated tools, and whether they choose correctly between `remember` and `act`.
3. **Context size.** Core only, core plus relevant summaries, and core plus full pages, compared on quality, number of calls, latency and tokens.
4. **Retrieval.** Links plus full-text search, with and without semantic search, with row-level security on.
5. **Planning latency.** Weekly planning across 5 to 10 external systems. At 15 to 30 seconds, add caching or indexing.
6. **Prompt-cache reuse** across clients.

The results of 0 to 4 are in [bench/results.md](../bench/results.md).

## Workflows checked against the design

Morning email triage, shared project knowledge and cross-client weekly planning all fit the design without new concepts, and each has been walked through the data model. None has run end to end yet.

Connections are to be checked against eight cases, in tests and then in the app:

1. A personal Gmail connected in your personal space teaches only you.
2. Your work mailbox, connected only for you in your company's shared space: no colleague can discover the connection, its sources or what it taught.
3. What it teaches about a client goes on your private side of that client's space, unshared.
4. A client's resource authorized for shared learning publishes within that authorization, never beyond it.
5. A space routine can't reach your mailbox, even one you set up from that space.
6. Revoking an account stops everything that relies on it, and what was already learned keeps its visibility.
7. Two years of history read in order by the person's assistant, then what arrives: every email comes in one stretch, none twice, and no obsolete task comes back.
8. Someone using both their assistant's Outlook connector and Homing's own: Homing keeps the two apart, and never takes what the assistant reported for what it read itself.

## Open questions

- **Context.** Should the guidance that applies be precompiled per person and space, and how is it invalidated? What is the default context budget?
- **Knowledge.** How is it tracked that a source is still available and still permitted? How should active knowledge work: finding gaps, then investigating them on your private side?
- **Sharing.** Audience reporting for systems beyond email, chat and meetings, such as Asana and Drive, which count as unknown until then. If a private source is deleted, does knowledge published from it stay, flagged "source removed"? Leaning towards yes, because a person vouched for it.
- **Interface.** How should client integrations work, starting with a Claude Code plugin? How is a session's context captured: through client integrations, learning, or both?
- **Connections.** After Microsoft 365, how does OAuth to other systems work across tenants, and which connectors come next: APIs, MCP clients, local bridges such as iMessage on a Mac, webhooks?
- **Records.** Which write operations come after mail and calendars? What event titles reveal when a calendar is shared. The planning skill: deadlines, priorities, effort, availability, dependencies and private notes.
- **Routines.** What is the minimal runner for v1 (scheduling, retries, history), and later the full orchestration engine?

## Deferred

Waiting for a real need:

- Whether a link between spaces needs the other side to accept it.
- Custom record types, and structured fields on page types.
- Spaces as members, "everyone" as a member, synced membership, and membership expiry.
- Guidance that follows a space's members into other trees.
- Sessions that serve several people at once.
- What happens to private sides when someone leaves.
- Retention, legal holds and audit rights.
- Treating other restructuring, such as moving a space between shared parents or un-closing it, as sharing.
- PDF and Word documents, files over 1 MB, and erasing a document for good, which comes with deleting a source (§3 History).
