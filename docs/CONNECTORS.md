# Connectors

A connector is a service a tool may read from or act on: your mail, your
calendar, a chat channel, a JSON feed, or any MCP server. Tools never call a
connector themselves. A recipe can only *propose* calls, one per row of a
table, and the broker makes each call only when:

1. the approved version holds a grant naming that **exact operation**
   (`calendar.create`, not "the calendar");
2. the call's arguments satisfy the operation's own JSON Schema;
3. the run proposes no more calls than the grant allows (50 by default; a run
   over the limit makes **none**);
4. the same event hasn't already made the same call (the effect key is
   `tool | program hash | event | operation | arguments`).

Every call, refusal and failure leaves a receipt on the tool's Access tab.
Reads work the same way: a slot bound to `mail.messages` can read that and
nothing else.

## What's included

| connector | reads | acts | reaches | setup |
| --- | --- | --- | --- | --- |
| Notifications | `notify.history` | `notify.send` | nothing (this computer) | always on |
| Mail (folder) | `mail.messages` | `mail.draft` (saves `.eml` drafts; never sends) | nothing | a folder of `.eml` files, a Maildir, or `.mbox` exports |
| Calendar (file) | `calendar.events` | `calendar.create`, `calendar.update` | nothing | an `.ics` file (export from Google, Apple or Outlook) |
| Slack / Discord | — | `chat.post` | the webhook's host only | an incoming-webhook URL |
| HTTP JSON source | `<id>.rows` | — | that URL's host only | an `https://` URL that returns JSON |
| MCP server | read-only tools | every other tool | that server's host only (or loopback) | a Streamable HTTP URL |
| Gmail | `gmail.messages` | `gmail.draft`, optional `gmail.send` | `gmail.googleapis.com`, `oauth2.googleapis.com` | your own Google OAuth client |
| Google Calendar | `gcal.events` | `gcal.create`, `gcal.update` | `www.googleapis.com`, `oauth2.googleapis.com` | your own Google OAuth client |

The local connectors (notifications, mail folder, calendar file) need no
account and no network. FORGE ships no credentials for anything.

## Set up

Open **Connectors** in FORGE, fill in what you use, and save. The page lists
every operation, what it can touch, whether it can be undone, and which hosts
it may reach. It also shows how many requests have left the computer, and
for which connector.

### Google (Gmail, Calendar)

1. In Google Cloud Console create an OAuth client of type **Desktop app**
   and add the redirect `http://127.0.0.1:3110/api/connectors/google`.
2. Paste its client id and secret on the Connectors page and save.
3. Click **Sign in with Google**. FORGE asks for read-only Gmail, drafts
   (compose) and calendar events. The refresh token is stored only in the
   local database (`.forge/forge.db`).

Sending email is off unless you tick it; even then, every tool that sends
needs its own approval of `gmail.send`, shown as "can't be undone".

### MCP servers

FORGE connects as an MCP *client* to the URL you give. Each tool becomes an
operation. A tool marked `readOnlyHint` with no required arguments is a
read, and every other tool is a write that needs its own grant. Its traffic
goes through the same egress check as everything else.

## Monitors

"Tell me once when…", "notify me about new…" and "every 15 minutes"
become two things:

- the recipe step `{"op":"unseen","by":["id"]}`, which keeps only rows this
  tool hasn't handled before. Its memory advances only after every call in
  the run succeeded, so a failed notification is retried next time;
- a proposed schedule, parsed by rule from the request and shown with the
  approval; it runs only if you keep it.

The scheduler fires each tick through the broker with its own event key, so
a repeated tick never acts twice.

## Writing your own connector

Implement `Connector` (`src/server/connectors/types.ts`): `info()` returns
the descriptor (operations, permissions, side effects, egress hosts),
`read()` returns rows, and `write()` carries out one call. Register it on the
`ConnectorHub`. `FixtureConnector` is a complete example driven purely by
data. The evaluation uses it.
