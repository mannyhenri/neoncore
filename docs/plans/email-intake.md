# Email intake

A mailbox whose mail becomes work. Send a message to it, and the subject says where it goes:

| Subject | What happens |
|---|---|
| `Interlag Bug: the page does not save` | A bug in **Bug Triage**, in Interlag's repository. It is triaged like a Jira bug. |
| `Interlag Feature: export to PDF` | A feature at the **end of Interlag's feature list** — added, **not started**. `Task:` and `Feature request:` mean the same. |
| a reply on either thread | Kept with the bug or the feature. A bug that was waiting for the reporter is triaged again. |
| anything else | Not guessed. It waits in **Settings → Email** to be filed by hand, or dismissed. |

The body of the mail is the description. Files sent with it are kept: for a bug they are saved on the
NeonCore machine and their paths are in the report; for a feature they become the feature's files.

## Reading the subject (`server/src/lib/mail/subject.ts`)

`<project> <Bug|Feature|Task|Feature request><: or a dash> <title>`, in any letter case, after any
`Re:` / `Fwd:`. The project is found by, in this order:

1. another name given to it in Settings → Email ("GL" → Gridlight AI),
2. its exact name,
3. the only project whose name starts that way (3 letters or more),
4. the only project within two slips of the keyboard (5 letters or more): "Interlal" → Interlag.

When two projects fit ("Gridlight" → Gridlight AI and Gridlight Work) nothing is filed — give one of
them another name. A wrong guess would put a bug in front of the wrong repository's cartridge.

## What goes back to the sender

All of it is a reply on the sender's own thread, and all of it can be turned off ("Answer the sender"):

- **Bug** — everything Bug Triage tells a reporter (received, questions, duplicate, works as
  intended, could not reproduce, solution found, fixed), with the reference `MAIL-<n>`. The link to
  the pull request is never mailed. "Solution found" is held until a person approves it, as for any
  outside reporter.
- **Feature** — one line: added to the list of the project, not started.
- **Not recognised** — how to write the subject, with the project names. Once a day per sender.

Nothing is ever mailed to a machine (`Auto-Submitted`, `Precedence: bulk`, a mailing list, a
`no-reply@` sender): its bug is still filed, silently. Out-of-office replies and bounces are left
alone, and so is NeonCore's own mail (it carries `X-NeonCore`).

## Who may write

Anyone — by decision. Whatever lands in the inbox is feed for the board. What that means:

- A message is **data**. Its words reach a cartridge only inside the fenced, untrusted report Bug
  Triage already uses for Jira, and a fix still needs a person's approval for an outside reporter.
- A feature is only **added to a list**. Nothing starts until a person starts it.
- The how-to reply tells any sender the names of the live projects. Turn "Answer the sender" off if
  that matters.
- Spam with a matching subject would be filed. The first defence is the mailbox's own spam filter
  (only the INBOX is read).

## Setting it up (Gmail / Google Workspace)

1. In the Google account of the mailbox: turn on 2-step verification, then create an **app password**.
   (IMAP must be allowed for the account in Workspace.)
2. Put it in `server/.env` on the NeonCore machine: `MAIL_INTAKE_PASSWORD=<the app password>`, and
   restart the server. NeonCore's data keeps only the **name** of that variable; the password is
   never stored, returned by the API, or typed in the dashboard.
3. Settings → Email: the address, "Read this mailbox", Save.

The **first visit files nothing**: it notes where the inbox ends, so mail already there is not turned
into bugs. Every later visit (every 60 seconds by default) takes what arrived since, at most 50
messages at a time, and marks them read. Another IMAP/SMTP server can be named under "Mail server".

## Where things are

| | |
|---|---|
| `server/src/lib/mail/subject.ts` | reading a subject line |
| `server/src/lib/mail/transport.ts` | IMAP + SMTP, and parsing a raw message; everything on the network is behind `MailTransport` |
| `server/src/lib/mail/intake.ts` | settings, a visit, what a message becomes, replies, filing by hand |
| `server/src/routes/mail.ts` | `/api/mail` |
| `mail_messages` (table) | every message in and out, and what became of it; a Message-ID is filed once |
| `server/mail-files/<n>/` | the files that came with message `n` (`NEONCORE_MAIL_FILES_DIR` to move them) |
| Bug Triage | an email bug is an issue with origin `email`, key `MAIL-<n>`, under the source "Email — <address>" (no Jira). "Check the mailbox now" on the Triage page visits the mailbox. |
| `dashboard/src/components/MailIntakeSettings.tsx` | Settings → Email |

Tests: `server/test/mail-intake.test.ts` (a played mailbox handing real RFC 822 text to the real
parser, the real bug pipeline and feature list) and
`dashboard/src/components/__tests__/MailIntakeSettings.test.tsx`.
