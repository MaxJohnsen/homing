# Running Homing

How to run your own Homing. It is one Docker image next to PostgreSQL, started with Docker Compose. How it works inside is in the [architecture](architecture.md).

## Start it

You need Docker and a copy of this repository. Compose builds the image from it.

```sh
echo "HOMING_SECRET=$(openssl rand -base64 32)" >> .env
docker compose up -d --build
docker compose logs homing
```

The log shows a link for creating the first account. It works once, for an hour; restart Homing for a new one. That account looks after this Homing: it invites the people who use it, but gets no access to their spaces. Your account page then shows the address to add to your assistants as a connector.

Keep the secret. It signs sessions, protects the keys that sign assistants' tokens, and seals the sign-ins of connected accounts, such as people's Microsoft 365, Google or Slack, and the Slack apps people set up. Changing it signs everyone out, stops assistants from getting new tokens, and makes each connected account need its owner to sign in again, and each Slack app to be pasted again.

The log also shows what assistants ask Homing for, how long each answer took and how large it was, such as `mcp: Claude tools/call act, 420 ms, 2310 bytes`, but never what they send or get. What they read, other than Homing's own approval card, shows only as `skill` or `resource`, since an address can hold a skill's name or a file's path.

## Memory

Homing reads an email's attachment in a process of its own, two at once at most. One usually takes 120 to 350 MB for a second or less, and never more than 1 GB. Homing itself holds at most four files of up to 20 MB meanwhile, each about four times that for a moment while it arrives. Leave room for that beside the rest of Homing. Only Linux holds it to that, so run Homing in its container if it's open to others.

## HTTPS

Claude.ai and ChatGPT reach Homing at a public HTTPS address, and passkeys need HTTPS everywhere but localhost. Put Homing behind a reverse proxy that handles HTTPS, such as Caddy, and set `HOMING_URL` to the address people use. Compose publishes Homing only on this machine, at `127.0.0.1:4100`, for the proxy to forward to.

Then set `HOMING_TRUSTED_PROXIES` to the proxy's address, so sign-in's rate limits count each client by its own address. A proxy on the same machine reaches Homing through Docker's network, which `172.16.0.0/12` usually covers.

The proxy has to let a request body of 1 MB through, so people and their assistants can send a document to Homing: nginx allows exactly that by default (`client_max_body_size 1m`), and Caddy has no limit unless you set one. Importing a space's export takes up to 2 GB. A document is sent to a link that works once, so a used one in the proxy's access log is of no use to anyone, but keep that log as private as Homing's own.

## Settings

Put them in `.env`, next to `compose.yaml`.

| Setting | What it does |
|---|---|
| `HOMING_URL` | Where people and assistants reach Homing, such as `https://homing.example.com`. Passkeys belong to its host name. Defaults to `http://localhost:4100` |
| `HOMING_SECRET` | Required: at least 32 random characters. Homing won't start without it, unless it listens only on localhost, as `npm test` does |
| `HOMING_TRUSTED_PROXIES` | The reverse proxies in front of Homing, as addresses or ranges. Only they can say who a client is, with `X-Forwarded-For` |
| `HOMING_ASSISTANT_SITES` | The sites whose assistants may connect, by the host of their client metadata document. Defaults to `claude.ai,chatgpt.com`; `*` allows any |
| `HOMING_PASSWORDS` | `off` turns off signing in with a password. Passkeys always work |
| `ASSISTANT_CALLS` | What Homing keeps of each call an assistant makes: `shape`, the default, without a word of what was asked or answered; `full`, with them; or `off`, nothing. See [The record of assistants' calls](#the-record-of-assistants-calls) |
| `SMTP_URL` | For sending invites and sign-in links by email, such as `smtps://user:password@smtp.example.com`. Without it, Homing sends no email |
| `HOMING_EMAIL_FROM` | Who Homing's email comes from, such as `Homing <homing@example.com>` |
| `MICROSOFT_CLIENT_ID` | Lets people connect their Microsoft 365 or Outlook.com mailbox: the application (client) ID of this Homing's app registration. See [Microsoft 365](#microsoft-365) |
| `MICROSOFT_TENANT` | Which Microsoft accounts may connect: `common`, the default, for work and personal accounts; `organizations` for work accounts only; or one organization's directory (tenant) ID |
| `MICROSOFT_CERTIFICATE` | The app's certificate and its private key, in one PEM file: the file's path as Homing sees it, or the PEM itself, with `\n` for line breaks |
| `MICROSOFT_CLIENT_SECRET` | A client secret, instead of a certificate, if you can't use one |
| `GOOGLE_CLIENT_ID` | Lets people connect their Gmail and Google Calendar, work or personal: the client ID of this Homing's OAuth client in Google Cloud. See [Google](#google) |
| `GOOGLE_CLIENT_SECRET` | The OAuth client's secret |
| `GITHUB_CLIENT_ID` | Lets people add GitHub repositories to a space: the client ID of this Homing's GitHub App. See [GitHub](#github) |
| `GITHUB_CLIENT_SECRET` | A client secret the GitHub App generated |
| `GITHUB_APP` | The GitHub App's name, as in `github.com/apps/<name>`, for the link where people install it |
| `ASANA_CLIENT_ID` | Lets people connect Asana: the client ID of this Homing's MCP app at Asana. See [Asana](#asana) |
| `ASANA_CLIENT_SECRET` | The MCP app's client secret |
| `MODEL_API_KEY` | Gives Homing a model of its own, for learning in the background: your API key at the provider. See [A model](#a-model) |
| `MODEL_API_URL` | The provider's OpenAI-compatible API. Without it, Homing uses OpenRouter's, `https://openrouter.ai/api/v1`, and takes only an OpenRouter key |
| `MODEL_DEFAULT` | The model for understanding and upkeep. On OpenRouter it defaults to `anthropic/claude-sonnet-5.5`; elsewhere it's required |
| `MODEL_CHEAPER` | The model for simple sorting. On OpenRouter it defaults to `anthropic/claude-haiku-5.5`; elsewhere to `MODEL_DEFAULT` |
| `MODEL_PRICES` | Prices for models Homing doesn't know, in dollars per million tokens in and out, each with any dearer prices from so many tokens on, such as `gpt-6.1-sol=2/10,4/15@272000,gpt-6-luna=0.1/0.5` |

## The record of assistants' calls

Homing keeps a record of each call an assistant makes, so you can see how assistants use it: which tool and action, how long it took and how large the answer was, how it ended, which inputs were given and how long each was, and how much the answer held, such as how many emails a search found. By default it keeps none of the words asked or answered. Each record is its person's own, and goes after 90 days. They're in the `assistant_calls` table, which the admin role reads, such as with `docker compose exec db psql -U homing`.

`ASSISTANT_CALLS=full` keeps what assistants ask, and Homing's answers, with each call, for 30 days; the rest of the record stays its 90. Those answers hold what assistants read through Homing, such as the text of emails and their attachments, and passages of documents, which Homing otherwise reads live and doesn't keep. It's for a Homing you run for yourself, or for developing Homing, not for one that holds other people's mail. Homing says in its log when it starts that it's on. `ASSISTANT_CALLS=off` keeps no record at all. Homing won't start with anything else, and says so.

To see what a session asked and got, newest first:

```sh
docker compose exec db psql -U homing -c "select at, session, nth, tool, action, request, left(answer, 2000) as answer from assistant_calls where at > now() - interval '1 day' order by at desc"
```

Going back from `full` to `shape` or `off` leaves the requests and answers already kept until they're 30 days old. To clear them now:

```sh
docker compose exec db psql -U homing -c "update assistant_calls set request = null, answer = null, cut_from = null where request is not null or answer is not null"
```

A record keeps at most 16 KB of the shape of what was asked; a larger one is kept as how large it was. With `full`, the request and the answer are each cut at 200 KB, and `cut_from` says the full size of each one that was cut. Records not yet written when Homing stops, as in a restart or an update, are lost.

## Microsoft 365

People connect their mailbox from Connections, signing in on Microsoft's own page. For that, your Homing needs an app registration of its own in Microsoft Entra ID. It asks only for delegated permissions: Homing works as the person who connected it, in their own mailbox and calendar, nobody else's. Connecting asks only to read their mail. Homing asks to act only when a person allows it, with "Let Homing act for you", and sends nothing until they approve it.

That approval is enforced by Homing, not by Microsoft: once someone lets Homing act, Microsoft lets Homing's app registration organize, send and delete in their mailbox and change their calendar. Whoever controls your Homing's server, its secrets or its database could therefore send mail and invitations, or delete, as them. Keep operator access as tight as the mail itself. In Claude.ai, Send on the card rests, as every decision there does, on Claude keeping the card's buttons from the model; other assistants give the person a link to Homing's own page instead. Homing sends a draft or an invitation once and never repeats a send, except once after Microsoft refused the request's token as invalid (`401 InvalidAuthenticationToken`), which it renews first; Microsoft didn't take that request, so nothing goes twice.

1. In the [Microsoft Entra admin center](https://entra.microsoft.com), under App registrations, choose New registration.
   - **Name:** Homing, or what people know your Homing as. They see it on Microsoft's page.
   - **Supported account types:** "Accounts in any organizational directory and personal Microsoft accounts" lets anyone connect a work or personal account, and goes with `MICROSOFT_TENANT=common`. "Accounts in any organizational directory" takes work accounts only (`organizations`), and "this organizational directory only" your own organization's (its directory ID).
   - **Redirect URI:** platform Web, your `HOMING_URL` followed by `/connections/microsoft/callback`, such as `https://homing.example.com/connections/microsoft/callback`. A local install uses `http://localhost:4100/connections/microsoft/callback`.
2. Under API permissions, add Microsoft Graph's delegated permissions `openid`, `profile`, `email`, `offline_access`, `User.Read` and `Mail.Read`, which connecting asks for, and `Mail.ReadWrite`, `Mail.Send` and `Calendars.ReadWrite`, which Homing asks for together when someone lets it act for them. No application permissions.
3. Make a certificate, and upload `certificate.pem` under Certificates & secrets. It holds no key. Keep `microsoft.pem` on the server alone, owned by user 1000, which Homing runs as in its container, and readable only by it.

   ```sh
   openssl req -x509 -newkey rsa:2048 -nodes -days 730 -subj "/CN=Homing" -keyout key.pem -out certificate.pem
   cat key.pem certificate.pem > microsoft.pem && rm key.pem && chmod 600 microsoft.pem
   sudo chown 1000:1000 microsoft.pem
   ```

   Before it expires, upload a new one beside it, then switch Homing to it. From a month before, Homing warns in its log when it starts. A client secret works too, but a certificate's key never leaves your server.
4. Set the application (client) ID from the registration's overview, and the certificate, in `.env`, and mount the file in a `compose.override.yaml` next to `compose.yaml`:

   ```sh
   MICROSOFT_CLIENT_ID=00000000-0000-0000-0000-000000000000
   MICROSOFT_TENANT=common
   MICROSOFT_CERTIFICATE=/run/homing/microsoft.pem
   ```

   ```yaml
   services:
     homing:
       volumes:
         - ./microsoft.pem:/run/homing/microsoft.pem:ro
   ```

   Then `docker compose up -d`. Homing won't start with a Microsoft setting it can't use, and says which.

Without these settings, Microsoft 365 isn't in Homing's list of services, and whoever looks after Homing is told at its end that it shows once Homing is set up for it.

### For an organization

An organization decides in its own Entra ID who may connect, under Enterprise applications, where Homing appears once someone there has signed in to it.

- **Admin consent.** Many organizations let people allow only apps from verified publishers, so their admin approves Homing first, for everyone there. An admin connects their own mailbox and ticks "Consent on behalf of your organization" on Microsoft's page, or, under Enterprise applications, opens Homing and chooses Permissions, then "Grant admin consent". An organization that granted admin consent before Homing could act grants it again for the three new permissions; until then, Microsoft turns people away when they let Homing act, and Homing tells them nothing changed.
- **Assignment required.** To let only some people connect, open Homing under Enterprise applications, set "Assignment required?" to Yes in its Properties, and add those people or their groups under Users and groups. Microsoft turns everyone else away on its own page.

Microsoft limits how often an app may ask about one mailbox, and how many requests it has open at once. Homing asks at most 40 times for one stretch of a mailbox in order, a search or an email, at most four at once, and when Microsoft says to wait, the assistant is told for how long; nothing is lost. Homing also reads a mailbox's folders, under the same `Mail.Read`, and remembers them in memory for ten minutes, so a folder renamed or moved in Outlook shows in Homing within that time. A calendar's agenda takes at most 40 requests too, for at most 200 events, and a search of it uses Microsoft's Search API, which searches work and school accounts only.

Revoking an account in Homing deletes Homing's sign-in for it. Someone who also wants to withdraw their consent on Microsoft's side does it at [My Apps](https://myapps.microsoft.com) for a work account, or at [account.live.com/consent/Manage](https://account.live.com/consent/Manage) for a personal one. An organization that deletes or disables Homing under its Enterprise applications, or withdraws its consent, stops it for everyone there: each of their connections needs attention the next time Homing uses it. If Microsoft instead refuses Homing itself, as with a certificate or secret it doesn't know, nobody's connection is marked: the log says which setting to check.

## Google

People connect their Gmail and Google Calendar from Connections, signing in on Google's own page, with a work or personal account. For that, your Homing needs an OAuth client of its own in a Google Cloud project. Homing works as the person who connected it, in their own mailbox and calendar, nobody else's. Connecting asks only to read their mail. Homing asks to act only when a person allows it, with "Let Homing act for you", and sends nothing until they approve it.

That approval is enforced by Homing, not by Google: once someone lets Homing act, Google lets Homing's client organize, write, send and delete in their mailbox and change their calendar. Whoever controls your Homing's server, its secrets or its database could therefore send mail and invitations, or delete, as them. Keep operator access as tight as the mail itself. Homing sends a draft or an invitation once and never repeats a send.

1. In the [Google Cloud console](https://console.cloud.google.com), create a project for Homing, and under APIs & Services, enable the Gmail API and the Google Calendar API.
2. Under Google Auth Platform, choose Get started. Give the app its name, Homing or what people know your Homing as, which people see on Google's page, and a support email. Then choose its [audience](https://support.google.com/cloud/answer/15549945): Internal for the people of your own Google Workspace organization, which needs the project to belong to it, or External for anyone with a Google account, work or personal, with the limits below.
3. Under Data Access, add the scopes `openid`, `email` and `profile`, which Google lists as `userinfo.email` and `userinfo.profile`, and `https://www.googleapis.com/auth/gmail.readonly`, which connecting asks for, and `https://www.googleapis.com/auth/gmail.modify`, `https://www.googleapis.com/auth/calendar.events` and `https://www.googleapis.com/auth/calendar.events.freebusy`, which Homing asks for together when someone lets it act for them.
4. Under Clients, create an OAuth client of the type Web application, with the authorized redirect URI your `HOMING_URL` followed by `/connections/google/callback`, such as `https://homing.example.com/connections/google/callback`. A local install uses `http://localhost:4100/connections/google/callback`. Copy the client secret when the client is made: Google [shows it only then](https://support.google.com/cloud/answer/15549257#client-id-secret).
5. Set the client ID and the secret in `.env`. Then `docker compose up -d`. Homing won't start with a client ID and no secret, and says so.

   ```sh
   GOOGLE_CLIENT_ID=1234567890-abc123def456.apps.googleusercontent.com
   GOOGLE_CLIENT_SECRET=your-client-secret
   ```

   To change the secret, [add a new one](https://support.google.com/cloud/answer/15549257#rotating-secrets) beside the old, set it and restart Homing, then disable the old one.

Without these settings, Google isn't in Homing's list of services, and whoever looks after Homing is told at its end that it shows once Homing is set up for it.

### Verification

Gmail's scopes are [restricted](https://developers.google.com/workspace/gmail/api/auth/scopes), so an External app is limited until Google has verified it.

- **Testing.** A new External app is in Testing: only the test users you list, up to 100, can connect, Google warns them first, and each sign-in [ends after seven days](https://support.google.com/cloud/answer/15549945), so the connection then needs its owner to sign in again. Publish the app under Audience once it works.
- **Published, not verified.** People see Google's [unverified app](https://support.google.com/cloud/answer/7454865) warning before its consent page, and at most 100 people can ever connect, over the project's whole life.
- **Verified.** Verification for restricted scopes includes a [security assessment](https://developers.google.com/identity/protocols/oauth2/production-readiness/restricted-scope-verification) by an assessor Google approves, repeated every year.
- **Internal.** An Internal app [needs none of this](https://support.google.com/cloud/answer/13464323): no warning, no cap and no seven-day limit, for your organization's accounts only.

### For an organization

- **Trusting Homing.** A Workspace admin decides which apps reach the organization's data in the Admin console, under Security, Access and data control, [API controls](https://knowledge.workspace.google.com/admin/apps/control-which-apps-access-google-workspace-data): they find Homing by its client ID and make it Trusted, Limited or Blocked. Where Gmail or Calendar is a restricted service there, only a trusted app reaches it, and where apps nobody configured are turned away, nobody can connect Homing until the admin trusts it. An Internal app reaches a restricted service only once the admin trusts it, or trusts internal apps.
- **What a blocked person sees.** Google's own page says the app is blocked, or shows the admin's own message, and nothing is connected. Where the admin allows it, they can ask the admin for access.
- **Stopping.** An admin who blocks Homing, or restricts a service it uses without trusting it, stops it for everyone there. A restricted service [ends Homing's sign-ins](https://developers.google.com/identity/protocols/oauth2#expiration), so each connection needs attention the next time Homing uses it.

Google gives each person 6,000 quota units a minute in the [Gmail API](https://developers.google.com/workspace/gmail/api/reference/quota), where listing emails costs 5 and reading a conversation 40, and 600 requests a minute in the [Calendar API](https://developers.google.com/workspace/calendar/api/guides/quota), and a project, for everyone together, 1,200,000 units and 10,000 requests a minute. Homing asks Gmail at most 40 times for one use of a mailbox, a batch counting once, and spends at most 4,000 units, so one stretch of mail history fetches at most about 100 conversations, and the next carries on where it stopped. A calendar's agenda takes at most 40 requests, for at most 200 events. Filing or marking many emails at once takes a few batches, not a request for each email. Homing counts, in memory, what each account spent in the last minute and keeps within nine tenths of Google's limit: past it, it waits up to 10 seconds, or tells the assistant how many seconds until there's room. When Google says to wait, or refuses for the minute without saying how long, the assistant is told for how long too; nothing is lost. Each time Google refuses or doesn't answer, or Homing holds back, the log says so in one line, such as `google: Gmail refused for quota (429 rateLimitExceeded), asked to wait 37 seconds`, at most once a minute for an account. Homing remembers a mailbox's labels in memory for ten minutes, so a label renamed in Gmail shows in Homing within that time.

Revoking an account in Homing deletes Homing's sign-in for it. Someone who also wants to withdraw Homing's access on Google's side does it on their Google Account's [linked apps page](https://support.google.com/accounts/answer/13533235), under Access to your Google Account. Google [ends a sign-in](https://developers.google.com/identity/protocols/oauth2#expiration) on its own when the person withdraws access or changes their password, when it went unused for six months, after 100 later sign-ins of the same account to this Homing, since Google keeps only the newest 100, and in Testing after seven days; the connection then needs attention the next time Homing uses it. If Google instead refuses Homing itself, as with a secret it doesn't know, nobody's connection is marked: the log says which settings to check. Google [deletes an OAuth client](https://support.google.com/cloud/answer/15549257#unused-client-deletion) nobody signed in with for six months, and it can be restored within 30 days.

Google's terms bind whoever runs a Homing that connects Google accounts. From 1 February 2027, its [Workspace AI Tools Addendum](https://workspace.google.com/terms/ai-tools) asks a tool that is or is driven by an AI agent to reach Gmail and Google Calendar through Google's own MCP servers, and Google [holds one that calls the APIs directly](https://developers.google.com/workspace/guides/quota-usage-tiers) to the standard quotas; an organization's own internal use isn't asked to switch. Homing calls the Gmail and Calendar APIs directly. Before you connect accounts outside your own organization, read the addendum and Google's [API Services User Data Policy](https://developers.google.com/terms/api-services-user-data-policy).

## Slack

Nothing to set up. People set up Slack for their own workspace when they add Slack in Connections: Homing opens Slack's page for creating an app, filled in for this Homing, and they paste back its Client ID and Client Secret, which Homing keeps sealed. An app is for one workspace, the one it was made in, since Slack limits an app outside the workspace it was made in to one request a minute. Its owner can offer it to a space, so colleagues there connect with it without making their own. `HOMING_URL` must be the address people reach Homing at: it's the app's redirect address, and the app's description names its host, so a workspace's owners see which Homing it's for.

Homing uses the app as the person who connected: it searches and reads what they can read, when their assistant asks, and keeps only the passages they cite. The app has no bot and receives no events. Its manifest holds every permission Homing's Slack support will use, and Homing asks each person only for what they allow: connecting asks for reading and searching messages, and people's names, and for seeing what they saved for later (`todos:read`), which a workspace without saved items doesn't need, and Let Homing act for you asks for posting as them (`chat:write`) and opening a direct message with someone (`im:write`), which Homing asks Slack for only as the person sends a message to someone by their name. Someone who connected before Homing searched, or whom Slack granted less, is asked to connect Slack again, under Add a connection, signing in with the app they use for that workspace, to let Homing search, which adds what's missing. Once someone lets it act, the app can post as them, and Homing posts only each message they approved, once. That is Homing's own rule, not Slack's: whoever controls the server could post as anyone who let it act.

An app made before Homing could send lacks those two permissions, and Slack adds a permission to an app only when its owner changes the app. Its owner opens [their apps in Slack](https://api.slack.com/apps), chooses Homing, then App Manifest, adds `chat:write` and `im:write` under `oauth_config`, `scopes`, `user`, saves, and then lets Homing act for them in Connections. Someone using an app offered to them asks its owner to add them first.

Whoever creates an app accepts Slack's terms for it, including its [Developer Policy](https://docs.slack.dev/developer-policy), which asks for data "stored and served using strong encryption" and deleted within 14 business days after someone removes the app. Offering an app to a space extends that to everyone who connects with it. As whoever runs Homing, keep the database on an encrypted disk.

`SLACK_CLIENT_ID` and `SLACK_CLIENT_SECRET` aren't used any more, and Homing says so when it starts. Connections made with them keep working. To sign in again, set up the same app in Connections, with its Client ID and Client Secret.

### For a workspace

- **Who can set up and connect.** A full member of the workspace sets up an app there, and only they can use it until they offer it to a space. Everyone who can open that space can then connect with it, as long as Slack lets them into the workspace; anyone else sets up their own. A guest can't: Slack lets guests authorize no app. Homing doesn't take an install for a whole Enterprise organization.
- **Approval.** Where the workspace approves apps first, a person's first sign-in becomes a request to its owners, listing the permissions Homing asks for, and the app waits under Slack in Add a connection until they approve it. Then the person signs in without pasting anything again. Slack shows a banner that the app isn't reviewed by Slack.
- **Stopping.** An owner removes the app, or a person removes it under their own apps in Slack or deletes it, and each connection made with it needs attention the next time Homing uses it. Homing also asks Slack once a day whether each sign-in still works. Revoking an account in Homing deletes Homing's sign-in, and forgetting an app deletes the Client ID and Client Secret Homing kept. Neither removes the app in Slack, and no longer offering one leaves those who connected with it connected: to end their connections too, delete the app in Slack. A secret regenerated in Slack is refused at the next sign-in, until the person pastes it again.
- **What Homing keeps.** Each app's Client ID and its Client Secret, sealed, each person's sign-in, sealed, and the passages people cite, on their private side, with who wrote each, when and where. Homing doesn't yet delete what was kept from Slack once someone removes the app, so that's yours to do. It remembers the names of people and conversations it read, in memory, for ten minutes. Nothing a search finds is kept: Slack's [guide to its search](https://docs.slack.dev/apis/web-api/real-time-search-api) forbids storing or copying what it returns, so on a Homing with Slack connected, leave `ASSISTANT_CALLS` at `shape` or `off`, since `full` keeps the answers that show what a search found, and don't keep the full text of answers anywhere else either.
- **What waits.** Every `context` asks Slack what waits for the person: the list of their direct messages, the read state of the first 15 of them, one request each, since no list gives it, their saved messages, and the names it shows, about 20 to 30 requests for someone with 30 direct messages, fewer once it remembers the names. Homing never marks anything read. A connection made before Homing asked for `todos:read` shows saved messages once its owner signs in to Slack again from Connections.
- **Limits.** Slack counts its limits for each method, app and workspace, so everyone in a workspace who signs in with the same app shares them: about 50 requests a minute for reading a conversation's history, or for `conversations.info`, which reading a message, sending one and what waits all use. What waits takes at most 15 of those `conversations.info` a minute for the whole workspace, so reading and sending keep the rest, and once Slack asks Homing to wait for a method, what waits asks nothing of it until then, for anyone there; past either, `context` says it didn't get through the direct messages this time. Its search allows 10 a minute for each person, and once Slack asks someone to wait before searching again, their searches ask nothing until then, saying how long. Homing asks at most 40 times for one message and its thread, or for what waits, and once for a search, and says when Slack asks it to wait.

Slack's terms count an app that connects to a paid product as commercially distributed, which belongs in its Marketplace. If you charge for your Homing, read [them](https://slack.com/terms-of-service/api) first.

## GitHub

People connect a GitHub account from Connections and add repositories to the spaces they're for. For that, your Homing needs a GitHub App of its own. Homing uses it as the person who connected: it reaches only repositories the app was installed on, and of those only what that person can read on GitHub. It asks GitHub for files when their assistant asks. It never clones a repository, runs anything from it or keeps its files, beyond holding their text in memory for a while to search them (below).

1. On GitHub, under Settings, Developer settings, GitHub Apps, choose New GitHub App.
   - **Name:** Homing, or what people know your Homing as.
   - **Homepage URL:** your `HOMING_URL`.
   - **Callback URL:** your `HOMING_URL` followed by `/connections/github/callback`, such as `https://homing.example.com/connections/github/callback`. Leave "Expire user authorization tokens" on: Homing doesn't take a token that never expires. Leave "Request user authorization (OAuth) during installation" and "Enable Device Flow" off: connecting starts in Homing, which signs people in itself.
   - **Setup URL:** your `HOMING_URL` followed by `/connections/github/setup`, such as `https://homing.example.com/connections/github/setup`. Turn "Redirect on update" on.
   - **Webhook:** turn "Active" off.
   - **Repository permissions:** Contents, read-only. GitHub adds Metadata, read-only. Nothing for organizations or accounts.
   - **Where can it be installed:** "Any account" if people will add repositories of other organizations, such as a client's. Otherwise "Only on this account".

   Someone who connects GitHub and whose account the app reaches nothing of yet goes on from signing in to the app's install page, and the Setup URL brings them back to the space they came from, as does letting Homing into more repositories later. The redirect on update brings back someone who only changed which repositories it reaches. An app you made before Homing had this route still has your `HOMING_URL` as its Setup URL: change it to the address above.
2. Generate a client secret, and set the client ID, the secret and the app's name in `.env`. Then `docker compose up -d`. Homing won't start with only some of the three, and says so.

   ```sh
   GITHUB_CLIENT_ID=Iv23liExampleClientId
   GITHUB_CLIENT_SECRET=0123456789abcdef0123456789abcdef01234567
   GITHUB_APP=homing-example
   ```

Without these settings, nothing about GitHub shows in Homing.

### For an organization

- **Installing.** An organization's owner installs the app and chooses which repositories it reaches. [A repository's admin can install it](https://docs.github.com/en/apps/using-github-apps/installing-a-github-app-from-a-third-party) for repositories they administer, since the app asks for no organization permissions, unless the owners turned that off. Anyone else who tries [sends the owners a request](https://docs.github.com/en/apps/using-github-apps/requesting-a-github-app-from-your-organization-owner), and Homing tells them an owner has to approve it.
- **What the owner approves.** Reading the contents and metadata of the chosen repositories. Nothing is written.
- **Stopping.** The owner uninstalls the app or takes a repository out, and Homing can't reach it from the next use. A person withdraws their own consent under Settings, Applications, Authorized GitHub Apps; their connection then needs them to sign in again.

GitHub allows each person 5,000 requests an hour, shared with their other tools. Reading a file asks twice, once for the newest commit and once for the file, and once at a commit. A search asks once, which GitHub doesn't count while nothing changed, and after each push downloads the repository's archive, from `codeload.github.com`, once. Listing commits by days asks once for each 100 it looks through, up to three times, and once more for each commit it shows, at most 30. When GitHub says to wait, the assistant is told for how long.

To search, Homing holds a repository's text in memory for ten minutes after its last use, once for each person who connected it, never on disk: at most 8 MB of text a repository, and 48 MB in all as it costs in memory, where a file with a character outside Latin-1 takes two bytes a character. A full memory takes about 50 MB of heap. A load also holds the repository's archive, up to 32 MB, until it's read, and four at most run at once, so loading can add up to 130 MB for a moment. Plan for about 180 MB beside the rest of Homing. A repository with more text, an archive over 32 MB, counting files Homing never reads such as images, or more than 200,000 files says which to the assistant, and its files are still read.

## Asana

People connect Asana from Homing's list, through Asana's own MCP server, and sign in on Asana's page. Asana's server takes only an app made by hand in its developer console, so your Homing needs one of its own there, which everyone who connects Asana signs in through.

1. In Asana's [developer console](https://app.asana.com/0/my-apps), choose "Create new app", give it a name, such as Homing or what people know your Homing as, and choose "Asana MCP" as its type, not "API app" or "External MCP". People see the name on Asana's page.
2. Under OAuth, add the redirect URL: your `HOMING_URL` followed by `/connections/service/callback`, such as `https://homing.example.com/connections/service/callback`. It must match exactly.
3. Under Manage distribution, choose "Any workspace", or the workspaces whose people may connect, and save.
4. Set the app's client ID and client secret in `.env`. Then `docker compose up -d`. Homing won't start with only one of the two, and says so.

   ```sh
   ASANA_CLIENT_ID=1200000000000000
   ASANA_CLIENT_SECRET=0123456789abcdef0123456789abcdef
   ```

Without these settings, Asana isn't in Homing's list of services, and whoever looks after Homing is told at its end that it shows once Homing is set up for it. Homing keeps the secret in its settings only, sends it only to Asana's token endpoint, and signs people in through the app only at Asana's own server. If Asana refuses the app, as after its secret was reset or the app deleted, nobody's connection is marked: the log names the two settings to check. With another app, each connection made with the old one needs its owner to sign in again.

## Other services

People can connect any system that has its own MCP server, such as Linear, Notion or Tripletex, from Connections: from Homing's list of services, or by the server's address. Nothing needs setting up, but for Asana (above), and there's no setting to limit it. Homing's server then makes the requests to that server, as the person who connected it, and whoever runs that server sees every question their assistant asks it through Homing, which Homing tells them before they sign in.

- **The list of services.** Microsoft 365, Google, GitHub and Asana show in it only once this Homing is set up for them, above. Slack and the others need nothing.
- **How Homing introduces itself.** Homing serves a small document about itself at `HOMING_URL/oauth/client.json`, which the server reads while someone signs in there. So `HOMING_URL` must be a public HTTPS address, as it must for Claude.ai and ChatGPT. Each request Homing makes to a service's server says it comes from Homing, with `User-Agent: Homing (+https://homing.place)`, and nothing about the person or your Homing.
- **A server that takes only apps registered with it,** and lets apps register themselves, gets one registration from your Homing, made when the first person connects to it and used by everyone after. A server that takes only apps registered in advance, such as Slack's, can't be connected: Homing says so when someone tries. Asana's is connected with the app you set up for it, above.
- **A server that forgets your Homing's registration,** and says so only on its own sign-in page, keeps sending people to an error there. Delete the rows in `registrations` whose `tenant` is its issuer, such as with `docker compose exec db psql -U homing`, and the next person who signs in there registers Homing again.
- **A server whose organization approves clients,** such as [Atlassian's](https://support.atlassian.com/security-and-access-policies/docs/available-atlassian-rovo-mcp-server-domains/), needs its admin to add your `HOMING_URL` to the domains allowed there.
- **Your network.** Homing asks only public HTTPS addresses on the usual port, 443, for the server itself and every address it names for signing in, never one inside your network, and follows no redirect. A server on your own network, or on another port, can't be connected. Each person can have Homing try to connect servers ten times an hour, adding services or signing in to them again, and ask each of their services 600 times an hour, lists and calls together.

## A model

Homing works without a model: people's assistants keep its knowledge up to date, and learn from a connected mailbox by reading it in order. A model of its own is for work Homing does by itself, such as upkeep, which isn't built yet. You bring the key, and pay the provider for what Homing uses, within a monthly limit you set. Homing speaks the OpenAI-compatible API that OpenRouter, OpenAI and local servers such as Ollama offer.

The simplest is OpenRouter, where Homing knows which models to use and what they cost:

```sh
MODEL_API_KEY=sk-or-v1-...
```

Elsewhere, name the models and their prices, so Homing can keep to the limit. It never calls a model whose price it doesn't know. A price is dollars per million tokens in and out; where the provider charges more for a long request, add the dearer prices and where they start, after the model's own, such as `4/15@272000` for $4 and $15 from 272,000 tokens in. Leaving that out would count long calls as cheaper than they are.

```sh
# OpenAI
MODEL_API_URL=https://api.openai.com/v1
MODEL_API_KEY=sk-proj-...
MODEL_DEFAULT=gpt-6.1-sol
MODEL_CHEAPER=gpt-6-luna
MODEL_PRICES=gpt-6.1-sol=2/10,4/15@272000,gpt-6-luna=0.1/0.5,0.2/0.75@272000

# Ollama, on this machine or as a Compose service called ollama
MODEL_API_URL=http://ollama:11434/v1
MODEL_DEFAULT=llama3.3:70b
MODEL_PRICES=llama3.3:70b=0/0
```

The address must use https, unless the model server is on this machine or your own network. Then `docker compose up -d`. Homing won't start with a model setting it can't use, and says which.

- **The limit.** Learning may spend $10 a month to begin with. Change it under Looking after Homing, which also shows what was spent this month, person by person. Before each call Homing reserves what it could cost at most, and pauses learning when what was spent and the next call could pass the limit; calls under way only hold the next one back until they're done. Raising the limit, or saving it as it is, resumes learning. Set a spending limit at the provider as well, as a second guard.
- **What's sent.** What Homing learns from goes to the provider, with your key. A space's admins can turn model processing off in its settings, or ask their assistant to, and then nothing in that space, or the spaces in it, is sent. Using a provider's API means your content leaves your server, even though Homing runs on it; only a model on your own network keeps it there.
- **The log** says when a call failed, with the provider's status, and when learning paused, never what was sent, what came back, or the key.

## Updating

```sh
git pull
docker compose up -d --build
```

Migrations run before the server starts. Back up the database and `.env` together, since a restored database needs the same secret. A space someone deletes stays in your backups until they rotate out. Homing's own skills, such as the one for learning from a mailbox, are in the image and apply once it starts again, with nothing to migrate.

If you ran Homing from main while it learned from mailboxes on its own, updating removes that. The migration drops the learning runs, what they processed and their maps, and the proposals to start or extend learning or to set a map, decided or not. The notes learning wrote stay, and so do the model calls it made, which all count toward this month's limit now. Nothing else changes.

Claude.ai keeps the list of Homing's tools it got when someone connected it. After an update that changes the tools, such as one that adds the approval card or the mailbox's actions in `act`, people disconnect Homing in Claude.ai's connector settings and connect it again.

## When someone can't sign in

With email, "Can't sign in?" on the sign-in page sends a one-time link to the person's verified address. Without email, you give them one. It works once, for 15 minutes, and only signs them in, so they can add a new passkey:

```sh
docker compose exec homing node src/cli.ts sign-in-link ana@example.com
```
