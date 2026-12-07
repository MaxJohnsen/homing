# Design

How Homing's screens look and behave. People work with Homing through their assistant, and use the app to explore, understand, correct and manage what Homing knows. Every screen follows this page.

## Principles

- Every element says something. If it doesn't, it goes.
- One job per page, with one obvious main action.
- Never more than needed, always enough to finish.
- The essentials come first, and details are there on request, but an important consequence is never hidden.
- A decision shows the exact change word for word, set apart from the rest, with who wants it and where it applies.
- Anything that shares or removes says what will happen before you confirm.
- Who sees something is never a guess. Every page says who sees it, and what's only yours carries a label.
- It works with nothing in it and with years of knowledge. An empty screen says how to start, and a long list pages, sorts and filters, offering only filters that match something.
- It works on a phone, with a keyboard and with a screen reader, to WCAG 2.2 AA.
- Quietly polished. The interface does the work, and illustrations give it character.

## Voice

Words on screens follow the repository's writing rules in [AGENTS.md](../AGENTS.md). They are also confident and considerate: not cute, and not technical unless they have to be.

- Explain what people can do, what will happen, and what matters to their decision. Leave out the machinery behind it.
- Everyday words: "Connect Claude to Homing?", never OAuth, scope or client.
- Say whether something is proposed, waiting for approval, or done.
- Answer the worry someone actually has, as "Being invited gives them no access to your spaces" does.

## Tagline

> **A home for everything worth knowing.**
> Homing brings together what you and your AI assistants learn, keeps it useful as life and work evolve, and lets you share it with the people who matter.

The headline never mentions AI, so the sentence under it goes with it wherever someone meets Homing for the first time.

## Logo

<img src="design/logo.svg" alt="The folded paper bird" width="96">

The mark is the folded paper bird: flat facets in two sages, with a peach beak. It's the pencil bird simplified so it holds up at 16 px and in a browser tab. The vector is [`docs/design/logo.svg`](design/logo.svg).

- Next to the name it sits at 1.4 times the text height, with "Homing" in Figtree semibold. That pair signs every page.
- The mark alone is for places where the name is already clear, such as the browser tab.
- On dark surfaces its facets lighten, through the `mark-light` and `mark-dark` tokens. Otherwise it is never recolored, stretched, outlined or rotated.
- The pencil bird is the mascot for drawings, and the mark is the signature. One doesn't replace the other.

## Look

Paper to read on, a linen shelf for your spaces, sage for what you can act on, and peach only for what's yours alone. Light only for now; dark mode comes later through the same tokens.

| Token | Value | Used for |
|---|---|---|
| `background` | `#F5F5F2` | The page, paper |
| `card` | `#FFFFFF` | What you read or act on, a step up from the page; fields and outline buttons |
| `muted` | `#EFEBE4` | A step down from the page, for quieter groups |
| `shelf` | `#EDE7DD` | The sidebar, linen |
| `foreground` | `#1F1C18` | Text |
| `muted-foreground` | `#5C554C` | Secondary text |
| `border` | `#E4DDD2` | Edges, only where a step in tone can't do it, such as the approval card on an assistant's own background |
| `input` | `#9B9083` | Field and checkbox edges, 3:1 against the card |
| `primary` | `#3E6B4D` | Sage, the main action, with white text |
| `primary-ink` | `#29513A` | Sage text on a sage tint |
| `accent` | `#E3EDE4` | A sage tint for what's selected or under the pointer |
| `private` | `#F8DFD1` on `#873C1F` | "Only you" |
| `change` | `#E3EDE4` | The exact change being decided |
| `wash` | `#E9A98F` | Peach, for small accents |

Surfaces differ by a step in tone, never by lines or shadows. Only what floats over the page, such as a menu or a dialog, casts a shadow. There are no labels above headings, and facts are said in a sentence, "Updated by Cara Lund on 14 October", never strung together with dots.

Figtree is the only typeface, and it ships with the app. A screen in the app has a 34 px title. A decision, and each page outside the app, has one heading at 24 px, because it is a sentence saying who wants what. Section headings and the exact change are 18 px, running text 16 px, secondary text 14 px, and small labels such as "Only you" 12 px. That is the whole scale. Hierarchy comes from it, two weights, regular and semibold, and the muted color, never from another size, capitals or letter-spacing. Running text is in full ink, and the muted color is for what's secondary. Corners start at 14 px, and buttons and fields are pills.

## Components

[shadcn/ui](https://ui.shadcn.com) in its Maia style, on [Base UI](https://base-ui.com), lives in `web/src/components/ui` and takes its colors from the tokens in `web/src/styles.css`. Add one with `npx shadcn@latest add <name>` from the repository root. Homing's own components sit next to it: the wordmark, the proposed change, "Only you", where a rule applies, and the rules that already apply.

- One primary button per view, for the main action. Everything else is an outline button. A list where each row is a decision of its own, such as what's waiting on Home, gives each row its own primary Review.
- Main buttons on pages are 44 px tall and fill the width on a phone, with the main action on top. A label with a long name in it, such as a space's, wraps inside the button instead of running past its edge, and a button too long to share its row takes a line of its own, the main action still on top.
- "Only you" is always a label. Color supports it but never carries it alone.
- Writing says who will see it before you save: "Only you", or "Everyone in Northwind", with how many people that is now and that anyone who joins later sees it too. New writing starts as only yours, and the button names who will see it, such as "Share with Northwind".
- A long list shows fifty at a time and says where you are: "Showing 1–50 of 1,240 pages".
- A settled decision keeps showing the change, greyed, so it's clear what happened.
- The change being decided is always shown in full, never cut short, because approving runs exactly what was shown. A short rule is set large; a longer one at reading size, keeping its line breaks.

## Layout

### The app

- A sidebar on the linen shelf holds the mark and name, search, Home with how many changes wait for you, and your spaces as a tree with your personal space first, with New space under them. Your name sits at the bottom and opens your account, Looking after Homing if you do, and signing out. On a phone the sidebar folds into a menu.
- With more than twelve spaces, the sidebar also shows the ones you opened lately and finds one by name, and the tree opens only along where you are.
- Archived spaces fold away at the end of the spaces they're in, under "Archived", and open while you're in one. A space says it's archived after where it sits, and its admins archive and reopen it at the end of Settings.
- Home leads with what needs you: at most three changes waiting, and the rest in a list grouped by space. Then what changed, each leading with the change itself, grouped by day, a few at a time with a way to all of them. What changed in archived spaces and on archived pages is left out, with a quiet way to include it that's offered only when there's something to show, and each change then says its space or page is archived. Your own requests come last. The sidebar lists your spaces, so Home doesn't; on a phone it shows the ones you opened lately.
- Someone who has just joined sees a welcome on Home instead, with the welcome drawing. It helps them connect an assistant first, then write something or start a space.
- A space says under its name where it sits and who it's shared with: "In Acme. Shared with its 4 members, not with everyone in Acme." Its parts are Overview, Knowledge, Guidance, Tasks, Members, Connections and Settings. For its admins, Settings starts with its name. Everyone who can open the space exports it there: it says what the zip holds, that what's only yours comes along, marked as yours, and nobody else's does, and that it imports into this Homing or a newer one, up to 2 GB at a time. While the zip is put together, it says a big space takes a little while. A space that holds more is refused before anything downloads, saying to export the spaces in it one at a time, and one holding something an import would refuse says what, such as a rule with a character nobody sees, and to retype it, or, when it's shared and you aren't an admin there, to ask one. For a space in your personal space, Settings also has Share with others: it asks where the space goes and who has access, says that everything in it stays yours until you share it, and lists the rules from your personal space that stop applying, to keep for yourself there, included from where they're set, add for everyone, or let go. When model processing is off in it, or above it there, it says it stays off. Then it opens the space's Members. A space you shared this way says in its Settings where it came from, to you only.
- On Members, admins add someone by email from "Add someone", saying first what they'll see. Each member's menu makes them an admin or a member, or removes them, and anyone can leave a space from their own. Each of these asks first, in place, saying what changes, including access someone keeps through a space above, and the list then says what was done. Someone with access through a space above is changed there.
- Starting a space asks its name and who it's for. Just for you, it goes in your personal space, where nobody else can ever be added. With others, it's a space of its own, or goes in a shared space you're an admin of, open to everyone there, with how many people that is, or only to the people you add. It says what that means before it's created, then opens the new space. Admins also start one from the space it goes in. Under it, New space offers to import a space's export instead.
- Importing a space asks for the export's zip with a button, Choose the zip, and shows the file's name and size once it's chosen, saying at once when it's larger than Homing imports. A big file shows how far it's got while it's sent and read, and says it waits its turn while Homing reads another export first. Then it says where the file says it came from, as what the file says, offers its name, lists the spaces it brings with what's in them, and says that only you will have it, what goes on its shared side and what's only yours, and that its authors come along by name, marked as imported. Its rules follow word for word, naming what they refer to, then what its spaces include from others, saying of those from outside the file that they won't apply, and its skills by name, before the main action, Import, and Cancel. A big import shows how far it's got, and that you can leave the page and it carries on; back on the page, it shows the import still under way, by its name, or why it failed. It then opens the new space, if you're still there. If it fails, it says why, and nothing of it is left; if Homing stopped on the way, it says the import stopped. If the file changed after it was shown, it says so, and nothing is imported. Wherever someone from an import is named, such as who wrote an item, it says "(imported)" after the name.
- Every space's Settings has Model processing, before Export. It says in a sentence what Homing sends to which provider, such as "Homing sends what it learns from in Acme to OpenRouter (Claude Sonnet 5.5, and Claude Haiku 5.5 for simple sorting) to understand it", what turning it off does, and that it doesn't change what your assistants can read. Its admins turn it off at once, or ask their assistant to, and turning it back on asks first, in place, saying what will be sent where. Off, it says when and by whom; off in a space above, it says which, linking to it when you can open it, or "a space above it", and its admins can keep it off here too, so it stays off when that space is turned on. Without a model, it says nothing is sent, and still lets admins turn it off, so it stays off if one is added.
- The overview is a map: what someone wrote about the space, its collections and what's active, with what's waiting there, recent decisions, what's next and the spaces inside it alongside. What someone wrote shows its earlier versions on request, with Restore, as an item does. On a phone, what's waiting comes first.
- Tasks lists what's open, soonest due first, each with a box to tick it off, who it's for and "Only you" for your own, then what was done lately. "Add a task" opens in place, with what needs doing, an optional due date and who sees it. Your own tasks can be shared with the space from their row.
- Knowledge has three views: pages, collections and sources. Pages can be searched within the space, filtered by the types that exist and sorted, and archived ones show on request.
- A page leads with what's known and says under its title who sees it. Something shared from someone's own side says who shared it and when. Each item opens, when you ask, to its sources, earlier versions and who wrote it. Your own text that your assistant changed says so, "You wrote this, and your assistant Claude changed it on 24 October", and each earlier version says until when, with the time when two share a day, and who changed it then, in three lines starting a little before where it differs from the version after it. An item your assistant wrote in place of several says so the same way, "Until November 28, it was 3 items:", with three lines of each. What rests on an email Homing read says so after who wrote it, whoever that was and whoever sees it: "Rests on an email Homing read: what was taken from it, not the email’s own words." What changed on Home says it the same way. Restore opens the whole version where you correct the item, to save it back as your own change. When sources disagree, the reading view says so. Your private update of a shared item stands in that item's place for you, with a note that others in Acme still see the earlier version: "Show what others see" opens it, and "Share this update" shares yours. Your own items offer "Share with Acme" in their details. Sharing opens in place with what the decision page shows, then the item joins the shared side; if its page moved meanwhile, nothing is shared and it says where it is: "It's in Acme now." Long pages can be searched within. The collections a page is in, and the pages that mention it, sit beside it. A page your assistant moved says so under its title, to you alone: "Moved here from Minus 1 by Claude on 18 November".
- Items are Markdown. Headings in them take the section size, and a picture shows as a link, because loading it would tell its site who reads the page.
- A collection is a page like any other, with the pages it gathers after its own knowledge.
- A source opens in a view of its own, because it's evidence, not a page: what Homing kept of it, the pages that use it, and the original, opened through your own access. An email Homing read in your mailbox is named by whose it is, "Gunnar Lie’s email", and says Homing read it there, and when your assistant saved it. Words it only quotes from an earlier email say so, since Homing didn't read that one.
- Guidance keeps rules and skills apart. Rules show what's set in this space, what reaches it from elsewhere and where from, and what applies only to you, with how they combine on request. A skill opens like a page: what it does, its instructions and files, and what it replaces.
- Rules also show, under "Included here", each space this one includes, with its rules as they are now and "Only you" on an include just for you; included rules from a space above say where they're set and where they're included. Anyone includes another space's rules for themselves, and admins for everyone, choosing from the spaces they can open, and Skills includes a single skill the same way. Stopping asks first, in place, saying where they stop applying. Your own include of what the space also includes for everyone shows as waiting, and can be stopped. Someone who can't open where it's set sees nothing of it, except the space's admins, who see "From a space you can't open", with who added it and when, and can stop including it.
- Search is on every screen and finds what assistants find: pages, tasks, sources, rules, skills and spaces, narrowed after searching.
- Looking after Homing is only for whoever does, from the menu under their name: inviting people first, then whether email works, Homing's model, and who uses this Homing. It says that looking after Homing gives no access to anyone's spaces.
- Homing's model there names the provider and its models in a sentence, says what learning cost this month against its limit, and lists what it cost person by person, never on what or where. When learning paused at the limit, it says so and when, and the button that changes the limit reads Raise and resume, and works with the limit as it is too. Without a model, it says Homing learns only through people's assistants, and links to how to set one up.
- Your account lists your connected assistants first, with the address for connecting another, then your connected accounts, then what Homing's model did for you this month, then how you sign in. Disconnecting an assistant, revoking an account and removing a passkey ask first, in place, and the last way to sign in can't be removed.
- What Homing's model did for you shows once Homing has a model: what it cost you this month, then a row for each purpose, model and set of spaces, such as "Understanding in Northwind" with its calls and cost, then the monthly limit everyone shares. When learning is paused at the limit, that comes first, saying whoever looks after Homing can raise it. Only you see it.
- Decisions open inside the app, as one centered column with a single heading that says who wants what, where. A suggested space is decided the same way, with the fields of New space and the assistant's reason, and so is a space the person asked for that others would see, which says why it waits. Once decided, it says where the space is and who has it. Home and the space's overview list both with what's waiting. Sharing something asks "Share this with Acme?" and shows exactly what everyone there would see, on which page, how many people that is, and what it rests on that they can't see, such as one of your emails or another client, which stays yours: they see the text and that you shared it, and what rests on an email Homing read says so: "They’ll see that it rests on an email Homing read: what was taken from it, not the email’s own words." A share Claude proposed ends if Claude moves its page first: "Claude moved its page to Acme before you decided it, so nothing was shared." Sharing an update of something shared shows what everyone sees now above what it changes to, and a page only you have says its title is shared too. The buttons are "Share with Acme" and "Don't share"; once shared, it says so and links to the page, where the item says who shared it and when, and its owner still sees their own sources, marked "Only you". A change of members asks it as a question, such as "Add Cara Lund to Acme?", with the assistant's reason, who it's about, and what it shares or stops sharing with them. For an email nobody uses Homing with, or someone the person no longer shares a space with, it says why it can't be approved, and offers only to decline. When an assistant proposes a rule change, its link opens the decision, after signing in if needed, with the assistant's reason, as every decision has. A new rule shows where it applies and the rules already there; a change shows the rule now above its new wording; a removal says where it stops applying. An include shows the space or skill it points to, set apart, with who gets it and the rules it brings in now; an admin who can't open it is told so and can only decline, though a request to stop including one they can't open, they can approve. If the rule changes while the page is open, approving shows it again instead. A member's change to shared rules comes as a request: they send it from the same page, which then says whose decision it waits for, and an admin sees who asked and why. A plan of several changes says how many in its heading, "Claude wants to make 5 changes in Kitchen renovation", shows them as the card does, and once approved, links to the space. An email to send asks "Send this email from ana.berg@acme.no?", says who wrote it and as what, "Claude wrote it for you as a reply", then From, To, Cc and Bcc, each recipient by full address after any name, those outside the account's domain labeled "Outside acme.no" (from a personal account, everyone but the account itself, labeled "Outside"), then the subject and text set apart, the thread it quotes, by whose email, when and its subject, and every attachment a forward takes along, by name, an image in the text without one as "an image in the text". Every name, address, subject and file name from outside is isolated, so none can turn the text around it. Under it: "It’s in your Drafts too", with Open it in Outlook. The buttons are Send and Don't send. One changed, deleted or sent in Outlook since says so, and offers only Don't send. Once decided, it says Sent and from where, or Not sent with why and that it's still in your Drafts, or, when Homing can't tell, to look in Sent Items. Home lists it as "Claude wants to send an email", with its subject. What goes from a calendar is decided the same way, with the same buttons. Its question says what it is: "Send this invitation from ana.berg@acme.no?", "Send this change to everyone invited?", "Send this cancellation to everyone invited?", or for an answer, "Decline this invitation from Gunnar Lie?". A line says what Claude prepared, and what a change changes, such as when it is. Then From, To for an answer's organizer, When, in the reader's own time zone, such as "Tue, Jan 12, 10:00 AM – 11:00 AM GMT+1", or its days, all day, Where, Teams, saying "With a Teams link" or "No Teams link", and To, or Invited for a meeting that exists, and Optional, everyone by full address, isolated, with those outside labeled as for an email, then the subject and the text that goes with it set apart, under what it is, such as "Your message to its organizer". An event in Outlook has Open it in Outlook. One that changed in Outlook since, or an invitation whose start passed, says so and offers only Don't send. Once sent, it says what happened, such as "It's in your calendar, and everyone invited got the invitation." Home lists it as "Claude wants to send an invitation", or a change to a meeting, a cancellation or an answer, with its subject.

#### Connections

- A space's Connections is where you connect something for that space, such as your work mailbox in your company's space. It lists yours there, never anyone else's, and the space's own once a space can have them, each account's places together, its mailbox first. Each one shows the service's mark, the address it reaches and "Only you". An account's first place says what it is and everything Homing may do with the account, such as "Microsoft 365 mailbox. Homing may read mail.", and when it was connected; another, such as its calendar, says what it is and when it was added: "Microsoft 365 calendar. Added on November 2." One the service stopped letting Homing into says so in the destructive color, with Sign in again. Remove from Acme asks first, in place, saying that Homing stops using that mailbox or calendar there, that the account stays connected, and naming the other spaces you use it in, until you revoke it in your account.
- An account Homing doesn't act for yet has "Let Homing act for you" under its first place, an outline button, with the line "Homing may then search and read your calendar, organize your mail and write drafts, and send mail and invitations only after you approve each one." It signs in again on Microsoft's page for the same account, asking for more. Allowed, the account's calendar shows as a place of its own wherever its mailbox is; not allowed, the line at the top says nothing changed and that the organization may approve apps first. A calendar Microsoft no longer lets Homing use, as after signing in again was allowed only to read, says in the destructive color "Microsoft no longer lets Homing act for you, so it isn’t used until you allow it again.", with Let Homing act for you beside Remove from Acme, as Sign in again is, and it isn't offered under the mailbox too.
- Your assistant learns from a mailbox when you ask it to, since Homing starts nothing itself, so the mailbox shows the sentence to say, set apart with Copy. Until reading begins: "Your assistant learns from this mailbox when you ask it to. To begin, give it this:", then "Learn from my mailbox ana.berg@acme.no in Homing, going back two years.", with how far back beside Copy, from three months to everything in it, which reads "from its beginning". The choice only shapes the sentence, and nothing is kept. Once reading has begun, it says in the same line how far it has come, "Your assistant has read it in order from January 1, 2025 up to March 14.", and under it the sentence that carries on, "Carry on learning from my mailbox ana.berg@acme.no in Homing.", which is also what to give a scheduled task in your assistant. Copy says Copied, and where the browser won't copy, it selects the sentence for you to copy. A mailbox that needs you to sign in again shows neither sentence.
- Under the sentence, in a muted group, Never read lists the folders and senders Homing doesn't read for anyone, starting with Junk Email, Deleted Items, Drafts and Outbox, and says that your assistant can add to it and only you can take something off. Each one added says, muted, who added it and when: "added by Claude, November 18", or by you. Each has a button to take it off, which asks first, in place, saying Homing then reads that mail again when your assistant asks for it. One field takes an address, a domain or a folder, with Add sender and Add folder beside it. Nothing more: your assistant does the reading.
- Under the list, Connect your mailbox says you sign in on Microsoft's own page with a work or personal account, and that Homing may then read your mail, and does more only once you let it act for you. "Only for me" sits in the private tint, saying nobody else in Acme can see it, what Homing reads from it, or that it's connected, and Connect Microsoft 365 carries Microsoft's mark. Coming back from Microsoft, a line at the top says what happened: connected, or why nothing was, such as that the organization approves apps first, or that signing in again brought back another account. Without Microsoft set up, whoever looks after Homing is told how to set it up, and everyone else that nothing can be connected yet.
- Under Never read, in a muted group, Done for you lately lists the last 20 things Homing did in the place, newest first, each in a sentence with when: "Claude moved an email", "Claude wrote a reply as a draft", or "Sent an email Claude wrote, once you approved it", and for a calendar, "Claude made an event", "Claude answered an invitation", or "Sent what Claude prepared, once you approved it", and Open in Outlook where there's something to open. It shows only once Homing has done something there.
- Your account's Connected accounts lists the accounts Homing signs in to for you, by address, with the spaces each is used in, linking to their Connections, and Revoke on its right, which asks first, in place: Homing deletes its sign-in and stops using it in those spaces at once, what it kept stays as it is, and to stop in one space only, remove it there instead. One that needs you says so, with Sign in again. It shows once you have an account connected, or Homing can connect one.
- Connected accounts stay apart from connected assistants: Claude reaching Homing isn't Homing reaching Outlook.
- Still to come: connecting for the space as well as for yourself, and starting in a conversation with your assistant, where you still sign in on the service's own page and decide any sharing in Homing.

### Outside the app

- The mark and name sit top left.
- Sign-in asks for the email first, then the passkey or password, and the email field offers saved passkeys directly. Every email gets the same next step, so the page never says whether an account exists. On a desktop the form is on the left and the illustration on the right, with the tagline; on a phone only the form shows, starting near the top.
- Joining has the same layout, with the welcome drawing. The setup link creates the first account, and an invite everyone else's: it says who sent it, starts with the address it was sent to, and offers a password instead of a passkey. A link that no longer works says what to do instead.
- "Can't sign in?" leads to a page that sends a sign-in link to a verified email, or, without email, says to ask whoever runs Homing. It reads the same whether or not the account exists.
- Connecting an assistant is a decision page: "Connect Claude to Homing?", the site it says it comes from, what it can read and save, that changing rules or sharing knowledge needs your approval, and Connect Claude or Cancel.
- Sign-in with Google or Microsoft uses the providers' own marks, as their guidelines ask.

## Illustrations

Every drawing says something about Homing, with the same few objects:

| Concept | Drawn as |
|---|---|
| An assistant | The paper bird, Homing's mascot. It carries what it learned to where it belongs |
| A space | A box on a shelf |
| Knowledge | Index cards |
| Only yours | A closed notebook |
| Rules | A note pinned to the wall |
| Kept current | An old date crossed out, with a new card beside it |

Drawings are scenes with people, in colored pencil, in sage, peach and warm grey, light and airy. They appear only on welcome, onboarding, success and empty pages, never on approvals or routine screens. They're drawn on pure white and shipped with a transparent background, so they sit on any surface without a box. No robots, brains, bees, hexagons or screens.

The bird always looks like its character sheet, [`docs/design/paper-bird.jpg`](design/paper-bird.jpg): sage wings, a peach beak and belly, a small dark eye, the same folds. Every drawing with the bird is generated with the sheet as a reference, in this style:

> Soft colored-pencil drawing with gentle visible pencil texture, rounded friendly shapes, a muted pastel palette of sage green, soft peach and warm gray, light and airy. Plenty of empty space, nothing cropped. Pure flat white background. No text, no logos, no screens.

On the sign-in page the bird flies in over the top right of the sign-in card, carrying a written note: knowledge brought to the person signing in.

## The approval card

Inside an assistant the approval card takes the host's colors, font and corners, and keeps sage for the main action. In a dark host the sage turns lighter and more saturated, so the main action never looks disabled. It shows the same parts as the decision page, sized for a chat, and is built as one self-contained HTML file.

- A change that needs no approval, such as a space only the person will have, which they asked their assistant for, shows what was done, with the space's name set apart, and opens it in Homing. A refused change says nothing changed.
- A space the assistant suggests on its own, or one the person asked for that others would see, shows the same fields as New space, already filled in, with the assistant's reason for a suggestion. The person can rename it, move it or change who has it before choosing Create space or Don't create, and a suggestion says first that the assistant won't suggest that name again if they don't. Once decided, it says what happened.
- A plan of several changes asks one question, such as "Make these 5 changes in Kitchen renovation?", or "Create Kitchen in Home and make these 2 changes in it?", with the assistant's reason. Then each change in order, as its own card would show it but briefer: the exact change set apart, under a short label saying what it does, such as "Share on Contractor quotes" or "Add to Kitchen renovation", with its consequence under it, such as what someone added will see there, counted: the space's name, its shared pages and tasks, its rules, and the rules it includes from elsewhere by where they're set, "1 rule included from Club". What it includes from spaces the person deciding can't open only says "plus rules included from other spaces, if they can open them", since what someone else can open is never shown. After the list it says who will see what's shared, and the rules already there when it adds one. The buttons are Approve all 5, or Approve both, and Decline, since it's approved as it is: to change something, the person asks the assistant to revise it. A change that can't be made now says why under it, and the plan can then only be declined. The decision page shows the same.
- Archiving a page in a space others can open, or reopening one, names the page set apart and says that it leaves, or comes back into, everyday context and the space's list of pages for everyone in the space when the page has shared knowledge, and otherwise for everyone who sees it, with the assistant's reason for a suggestion of its own. The buttons are Archive and Keep it open, or Reopen and Keep it archived. The decision page shows the same.
- An email to send, and an invitation, a change, a cancellation or an answer from a calendar, shows the same parts as its decision page, sized for a chat, and its corner says where it stands: Waiting for you, Sending, Sent, Not sent or Unclear.
- The assistant can draw the card again later, so it always shows how things stand now, and a decided change stays greyed with its outcome.
- Only assistants checked to keep the model from pressing its buttons show it, Claude first. The others give the person a link to the decision page.

## The landing page

homing.place introduces Homing to someone meeting it for the first time. It is a site of its own, never part of Homing, so a self-hosted Homing doesn't carry it.

It reads like a picture book, one chapter per idea.

- The cover and the ending are centered: the drawing, the title or closing line, and the way in. Everything between them sits in one column with one left edge for headings, text and product fragments. Nothing in a chapter is wider or narrower than that column.
- Each chapter has one picture, never two: a drawing centered above the column, or a product fragment below the text. They alternate down the page. All drawings share one maximum height, and none is cropped.
- Chapters alternate between the paper page and the muted band.
- Every drawing shows the one idea of its chapter: knowledge scattered and explained again, and one card shared while the notebook stays. The product fragments show spaces and who reaches them, and a rule waiting for a person to approve it. The bird opens the page flying home to its loft with a card, as a homing pigeon would, and ends it asleep in its box.
- Because it introduces rather than asks for a decision, its type is larger: the title, chapter headings, one larger line at 22 px, body text at 18 px and small notes at 15 px. Product fragments keep the app's own scale.

## Working on screens

`npm run dev:web` serves every screen with sample data, and its start page lists them, each state at its own address. The real pages come from Homing itself: run `npm run build:web`, then start the server. The landing page is `/landing` there, and `npm run build:site` builds homing.place as static files.

Each change to a screen follows this page and is looked at with an empty Homing and one with years of knowledge, on a desktop and a phone.
