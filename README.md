<div align="center">

<img src="public/icons/icon-mark-256.png" alt="" width="96" height="96">

# Hmelj

**A self-hosted, Gmail-style webmail client for any IMAP/SMTP server — plus Microsoft 365, Outlook.com and Exchange.**

[![License: AGPL v3](https://img.shields.io/badge/License-AGPL_v3-blue.svg)](LICENSE)
[![Docker image](https://img.shields.io/badge/ghcr.io-hmelj-2496ED?logo=docker&logoColor=white)](https://github.com/thehijacker/hmelj/pkgs/container/hmelj)
[![Documentation](https://img.shields.io/badge/docs-thehijacker.github.io%2Fhmelj-green)](https://thehijacker.github.io/hmelj/)

📖 **[Documentation](https://thehijacker.github.io/hmelj/)** · 🔒 [Privacy](https://thehijacker.github.io/hmelj/privacy.html) · 📦 [Releases](https://github.com/thehijacker/hmelj/releases)

</div>

---

Hmelj is a **universal, multi-account webmail client** you run yourself. Sign in with a Hmelj
account created on its own login page, then attach any number of mailboxes — a home IMAP
server, Gmail, GMX, a Microsoft 365 work account, an on-premises Exchange server — through an
in-app wizard. Read them one at a time, or all together in a unified **All inboxes** view
where every message carries a coloured chip of its source account.

One Node.js process, **no build step**, everything in one directory on your own server.
Mailbox passwords are encrypted at rest with AES-256-GCM. Nothing phones home.

> *Hmelj* is Slovenian for hops. The icon is a hop cone resting in an open envelope.

---

## Screenshots

| Inbox | All inboxes | Reading |
|:---:|:---:|:---:|
| ![Inbox](docs/screenshots/inbox.png) | ![All inboxes](docs/screenshots/unified.png) | ![Reading](docs/screenshots/reading.png) |
| **Conversation view** | **Composing** | **Search** |
| ![Conversation](docs/screenshots/conversation.png) | ![Compose](docs/screenshots/compose.png) | ![Search](docs/screenshots/search.png) |
| **Mailbox analytics** | **Settings** | **Dark theme** |
| ![Analytics](docs/screenshots/analytics.png) | ![Settings](docs/screenshots/settings-general.png) | ![Dark](docs/screenshots/dark.png) |
| **Calendar** | **Keyboard shortcuts** | **Snooze** |
| ![Calendar](docs/screenshots/calendar-month.png) | ![Shortcuts](docs/screenshots/shortcuts.png) | ![Snooze](docs/screenshots/snooze.png) |
| **Contact groups** | **A group in the composer** | **Saved-search counts** |
| ![Contact groups](docs/screenshots/contact-groups.png) | ![A group in the composer](docs/screenshots/compose-group.png) | ![Saved-search counts](docs/screenshots/saved-search-unread.png) |
| **Formatting** | **Signatures** | |
| ![Formatting](docs/screenshots/compose-toolbar.png) | ![Signatures](docs/screenshots/signatures.png) | |

> Every screenshot above is a blank placeholder for now — see
> [`docs/screenshots/README.md`](docs/screenshots/README.md) for what each one should show.

### Mobile

| List | Message | Compose | Menu |
|:---:|:---:|:---:|:---:|
| ![List](docs/screenshots/mobile/list.png) | ![Message](docs/screenshots/mobile/message.png) | ![Compose](docs/screenshots/mobile/compose.png) | ![Menu](docs/screenshots/mobile/menu.png) |

---

## Quick start

```bash
mkdir hmelj && cd hmelj
curl -O https://raw.githubusercontent.com/thehijacker/hmelj/main/docker-compose.yml
curl -o .env https://raw.githubusercontent.com/thehijacker/hmelj/main/.env.example
docker compose up -d
```

Open **http://localhost:3000** and sign up. The first account is automatically an admin.

> **Bind-mounting a host directory?** No preparation needed — the container takes ownership
> of `/data` at startup and then drops to an unprivileged user before running any app code.
> Set `PUID`/`PGID` if you want the files owned by a specific account instead of `1000:1000`.

Read `.env` through before you settle on it — every setting has a working default, but a few
are worth a decision. Then put Hmelj behind a reverse proxy with TLS: mailbox passwords travel
over this connection, and installing it as a PWA requires HTTPS.

📖 **[Full installation guide →](https://thehijacker.github.io/hmelj/#install)**

---

## Features

### Accounts
- **IMAP + SMTP** — any server, with TLS and self-signed-certificate options
- **Gmail** — an app password, or *Sign in with Google* (OAuth2 / XOAUTH2)
- **Microsoft 365 & Outlook.com** — OAuth sign-in, then Microsoft Graph rather than IMAP (which is off by default on personal accounts and cannot be turned on from here)
- **Exchange (EWS)** — on-premises Exchange over NTLM
- **JMAP** — Stalwart and other JMAP servers: reading, sending, push and out-of-office over one HTTPS connection; an existing IMAP account can be switched to JMAP in place
- **Multi-user** — separate Hmelj logins, each with their own mailboxes, settings and filters
- **Unified views** — merged Inbox and Sent, coloured per-account chips, per-account unread counts
- **Per-account monitoring** — IMAP IDLE for instant delivery, or a poll interval from 30 seconds to 15 minutes. Settings says whether a live account is *actually* connected, so a server that quietly refuses IDLE shows up as **live: reconnecting** rather than as mail that is mysteriously late
- **Account presets**, editable by an admin, that prefill the wizard for your own provider
- **Share an account** with another Hmelj user
- **Full-text index, per account** — turn searching inside messages on only for the mailboxes you actually search, with a size ceiling you set
- Connection tested, and special folders auto-detected, before anything is saved

### Reading
- **Conversation view** — a message and its replies as one row, opened as a stack
- **Reading pane** right, bottom, in a new window, or list-only
- **Sandboxed rendering** — HTML sanitised server-side, drawn in an isolated iframe, scripts never run
- **Readable in the dark theme** — mail that hard-codes black text on white is repaired by measuring each piece of text against what it actually sits on, and repainting only what genuinely fails
- **External-image policy** — always, trusted domains only, ask per message, or never; CSS `url()` follows the same rule, so a tracker cannot hide in a background
- **Collapsed quotes** — the reply you were sent, with the thread beneath it behind a ⋯
- **One-click unsubscribe** — RFC 8058 POST, `mailto:`, or the sender's page, with a footer-link fallback
- **Attachment preview** for images, PDF, audio and video, with a real progress bar and streaming video
- **Word and Excel previews** in the same overlay — `.docx` with its page layout, tables and images intact, `.xlsx/.xls/.csv/.ods` as a scrollable grid with a tab per sheet, `.doc` as text. Rendered in the browser by libraries served from your own instance, so nothing about an attachment reaches a CDN
- **Find in message** (Ctrl/Cmd+F), live match count, without modifying the message
- **Sender verification** — the SPF/DKIM/DMARC result your own server recorded: a quiet chip when the checks pass, a warning when a message claims a domain it may not use, or wears a contact's name over a different address. Mail nobody checked is left unmarked rather than treated as suspect
- **Tell the name check it is wrong** — a ticketing system that sends as *Name Surname &lt;service-desk@firma.si&gt;* is character for character the shape the spoofed-name warning exists to catch. **This sender is fine** adds that address to an allowlist and the warning stops, for that address only
- **Calendar invitations** — accept, tentative or decline, with or without a reply
- **Read receipts** — asked for and answered on your terms, never automatically
- **Print · View headers · Save as EML · Open in a new view**

### Composing
- **Rich HTML or plain text**, multiple **identities**, and **several signatures per identity** — pick which one a message uses while writing it
- **Replies use the identity the message was sent to**, and an identity can optionally name a **catch-all domain**: replies then go out from whichever address at it the mail arrived on, and you can type any address at it for a new message — for mail servers that allow it (not Gmail, Exchange or Microsoft 365)
- **Formatting** — font, size, text and highlight colour, bold/italic/underline/strikethrough, lists, links, quote, code block, indent, alignment, a horizontal rule, and an **emoji picker** that remembers what you use. The buttons light up for the formatting the cursor is inside
- **Scheduled sending** — queued on the server, retried with backoff, reschedulable
- **Undo send** — a window you choose (10 seconds by default). The wait is on the server, so closing the tab right after Send still honours it
- **Templates** — reusable snippets, inserted at the caret, above your signature, written with the composer's own formatting toolbar
- **Before it goes out** — three checks, each switchable: "you said it was attached, and nothing is", "you replied to one of nine", and "this one has no subject". The first reads English and Slovenian, including forms typed without šumniki, and reads only your own text — never the quoted original
- **Attachments** by button, by drag-and-drop, or by pasting — a screenshot pasted into the body goes inline, sent as a real embedded part rather than a `data:` URL that most webmail would strip
- **Draft autosave**, Cc/Bcc, read-receipt request, and a **priority** button whose arrow and colour say which of the three is set. The composer also remembers whether you keep it enlarged, and fills the screen on a phone
- **Out of office** — per account, with dates. Exchange and JMAP accounts use the server's own automatic replies (they keep going out while Hmelj is down); Gmail, IMAP and Microsoft 365 accounts are answered by Hmelj, once per sender, never to mailing lists or other robots
- **Follow-up reminders** — choose ⏰ when sending, and if nobody has answered in 1–7 days the message turns up under *Follow up* with a notification. Reminders still waiting are listed there too, and can be moved or cancelled. A reply clears it on its own; nothing is written into your mailbox
- **A reply you started is marked in the list** — the ✎ against a message you began answering and left, with *Continue* or *Discard* on its menu, so an unfinished reply is not something you have to remember on your own
- **Attachments stay in view** — the files on a message sit just above Send rather than under the quoted thread, so attaching one to a long reply is something you can see happened
- **Spell checking** as you type — Slovenian and English, detected automatically
- **Contact autocomplete**, learned from the mail you actually send

### Organising
- **Filters** — subject/from/to/content/size/date conditions; move, copy, redirect, auto-reply, delete, mark, star — yours, on your server, not pushed to the provider as Sieve. **Filter messages like this…** on any message opens a new filter already filled in from it
- **Filters survive downtime** — Hmelj remembers per folder how far its rules have got and works through whatever arrived while it was off, up to 30 days, without filing anything twice
- **Spam and Archive** in one gesture, with the return trip remembered per message
- **☀ Today** — one page with today's events, follow-ups that came due, snoozed mail coming back and the unread mail since midnight
- **📎 Attachments** — every attachment of the mail Hmelj has downloaded, by type (PDF, documents, spreadsheets, images…), sortable and searchable as you type, opening in the same viewer as the reading pane
- **Add to calendar** from any message — the event editor opens with the date and time the message mentions (English and Slovenian), its people as attendees, and a note of where it came from
- **Select mode** (Ctrl+click a row, Shift+click for a whole run, or select by read/unread/star, a page or the whole list), swipe gestures, right-click menus, undo on destructive actions — including deleting or moving a whole selection
- **Attachments** — preview overlay for images/PDF/audio/video and Word/Excel documents, or *Download all* as one zip
- **Search** with Gmail-style syntax — `from:`, `-word`, `"phrase"`, `is:starred`, `has:attachment` and `filetype:pdf` — cached-first with a one-click *Search everywhere*
- **Search inside messages** — an optional local full-text index, per account, that answers `body:` in milliseconds; accented and unaccented spellings match each other
- **Saved searches** — pin a question to the sidebar with its own unread count; opening one re-runs it, so it is never stale
- **Snooze** — the message really moves into a `Snoozed` folder and comes back when you asked, marked unread, optionally with a calendar reminder for the same moment. A missed wake-up still fires when the server is back
- **Keyboard shortcuts** — Gmail's letters (`j`/`k`, `r`, `e`, `s`, `z`, `c`, `/`) and Outlook's <kbd>Del</kbd>, <kbd>Ctrl+Q</kbd> and <kbd>Ctrl+U</kbd>; press `?` for the list
- **Mailbox analytics** — where the quota went, who sends the most, what is safe to delete (and it counts Gmail labels honestly)
- **Subscriptions** — every newsletter sender in one list, with how often they write and how much of it you read; unsubscribe, auto-archive or clear out what has piled up, per row
- **Subject rules** — shorten machine-generated subjects in the list and in notifications, without touching what is on the server
- **Folders** — full tree, hide per folder, unread counters, and **create, rename, delete, empty, mute or mark-read straight from a folder's right-click menu** in the sidebar. A new subfolder is nested with that account's own separator, not an assumed one
- **Archive by date** — *Archive before…* on any folder asks for a date, tells you how many messages that is, and then moves them. Or set **auto-archive** per account and mail older than N days leaves the Inbox once a day on its own, logged each time. Mail that arrived *on* the date you pick stays

### Calendar & contacts
- **Calendars from anywhere** — CalDAV, Google, Microsoft 365, Exchange, or one that lives in Hmelj itself, all in one month/week/day/agenda view
- **Create and edit** — repeats, all-day events, attendees, time-zone-correct display, and *Add to calendar* straight from a message
- **Reminders** delivered as push, whether or not Hmelj is open
- **Contacts** — address book, learned from the mail you actually send, sortable by name or address and filterable (*Without a name*, *Same name several addresses*, local vs synced) for going through it quickly, with vCard import, a direct pull from Microsoft or Exchange, and a **CSV importer you point at your own columns** — pick which is name, surname and e-mail over a live preview, so any company export goes in, not only a Google-shaped one
- **Contact groups** — name a set of addresses, then type that name into To, Cc or Bcc; Hmelj puts the people in when the message goes out. Backspace at a recipient boundary takes the whole name, group or person, the way Outlook does
- **Colours that mean something** — a colour per calendar and, over it, a colour per event, so one *Bins* calendar can carry paper in blue and plastic in yellow
- **Hmelj as a CalDAV/CardDAV server** — subscribe a phone or another app, with per-device app passwords and busy-only sharing. A password can be limited to **particular published collections**, so somebody can have the family calendar and nothing else; whatever you publish keeps its colours on the way out

### Notifications
- **Web Push (VAPID)** for browsers and PWAs, working with Hmelj fully closed
- **Android push** via Firebase, with *Mark as read* / *Delete* on the notification and an unread badge
- **Quiet hours** per account and per folder, with weekday selection and a holiday calendar
- **Mute a folder** for an hour, until morning, or until a time you pick
- **Per-device** — see and remove every registered device

### Running it
- **One container**, `linux/amd64` and `linux/arm64`, non-root, with a healthcheck
- **Everything in one volume** — accounts, settings, filters, cache, encryption key
- **Two-step verification**, optional and per user — a code from any authenticator app on top of your password, with ten one-time recovery codes. App passwords are deliberately exempt, so calendar and contacts clients keep working
- **Sign in with mailbox credentials** (optional) — for your own Postfix/Dovecot server: people sign in with their address and mailbox password, and their Hmelj user and mail account are created on the first sign-in, Roundcube-style. `ALLOWED_MAIL_HOSTS` limits which servers accounts may be added on
- **Admin panel** — users, sign-up control, OAuth clients, account presets, custom fonts
- **Per-user error log** in plain language, separate from server debug noise
- **Storage page** — what the server's own cache holds, by category and per account, with safe prunes for cached bodies and analytics
- **Instant cross-device sync** over Server-Sent Events
- **Export everything** — settings, identities, filters, saved searches, templates, contacts, contact groups and local calendars as one zip; mail as streamed mbox, one folder at a time, in the format Thunderbird imports
- **Works offline** — the mail you have read stays readable with no connection, and anything you do to it queues in an Outbox and goes out when the connection is back
- **PWA** install on desktop and mobile, plus a native Android APK
- **English and Slovenščina**

📖 **[Full documentation →](https://thehijacker.github.io/hmelj/)**

---

## Configuration

All configuration is environment variables; every one is optional.

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `3000` | Port to listen on |
| `HOST` | `0.0.0.0` | Bind address |
| `DATA_DIR` | `./data` (`/data` in Docker) | Where accounts, settings, filters and the cache live |
| `CACHE_DIR` | `DATA_DIR` | Where `cache.sqlite` lives. Point it at local disk if `DATA_DIR` is on a network mount — those writes are synchronous and can stall the process |
| `HMELJ_SECRET` | auto-generated | Key encrypting stored mailbox credentials. Unset, Hmelj writes `DATA_DIR/secret.key` instead. **Back it up.** |
| `ALLOW_SIGNUP` | `true` | Whether new users may register. The first user always can |
| `IMAP_LOGIN_HOST` (+ `_PORT`, `_SECURE`, `SMTP_LOGIN_*`, `IMAP_LOGIN_TLS_VERIFY`, `IMAP_LOGIN_USERNAME`, `IMAP_LOGIN_ADMINS`) | — | Sign in with mailbox credentials against this IMAP server; users and accounts are created on first sign-in. See `.env.example` |
| `ALLOWED_MAIL_HOSTS` | any (or the login server) | Comma-separated hosts users may add mail accounts on, `*.example.com` allowed, `*` = any |
| `SYNC_INTERVAL_MS` | `120000` | Default background poll interval, minimum 30000. Overridable per account |
| `CONTACT_SYNC_INTERVAL_MS` | `300000` | How often synced address books are checked, minimum 60000 |
| `CALENDAR_SYNC_INTERVAL_MS` | `300000` | How often synced calendars are checked, minimum 60000 |
| `CALENDAR_WINDOW_PAST_DAYS` | `120` | How far back Microsoft 365 / Exchange calendars are kept. CalDAV and Google are unaffected — they store the repeat rules, not expanded occurrences |
| `CALENDAR_WINDOW_FUTURE_DAYS` | `550` | The same, ahead |
| `CACHE_ENABLED` | `true` | Kill switch for the poller and the SQLite cache. `false` runs fully live |
| `ATTACHMENT_CACHE_MB` | `32` | RAM held aside for already-extracted attachment bytes. `0` disables it |
| `LOG` | `info` | `error` \| `warn` \| `info` \| `debug` |
| `HMELJ_PUBLIC_URL` | derived | Public base URL. Set it if a proxy rewrites the host — OAuth needs it, and it is also the CalDAV/CardDAV address Hmelj tells you to subscribe at |
| `TRUST_PROXY` | unset (trust no one) | Behind a reverse proxy, set it so each visitor's own address reaches the login lockout and the logs: `1` for one proxy hop, or the proxy's address/subnet (`172.18.0.1`, `loopback`). Never `true` — that lets any client pick its own address |
| `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` / `VAPID_SUBJECT` | — | Web Push. Generate with `npm run vapid-keys`; notifications stay off until set |
| `PUSH_TTL_SECONDS` | `900` | How long a push service may hold a notification for an unreachable device |
| `FCM_SERVICE_ACCOUNT_PATH` | `DATA_DIR/fcm-service-account.json` | Firebase key for Android app push |
| `MS_OAUTH_CLIENT_ID` / `MS_OAUTH_TENANT` | — | Microsoft OAuth client, if you would rather not use Settings → Admin |
| `GOOGLE_OAUTH_CLIENT_ID` / `GOOGLE_OAUTH_CLIENT_SECRET` | — | Google OAuth client, likewise |

`.env.example` is the same list with the reasoning attached.
📖 **[Environment variables →](https://thehijacker.github.io/hmelj/#env)**

---

## Setting up sign-in with Google or Microsoft

Both need an OAuth client you register yourself — free, a few minutes, and it stays yours.
Hmelj deliberately has no shared client to fall back on. The two providers want opposite
things, and getting that wrong is the most common way for this to fail:

- **Microsoft** — a **public client** (*Mobile and desktop applications* platform), client ID only, **no secret**.
- **Google** — a **Web application** client, which is confidential and **does** need its secret. Set the consent screen to *In production*, or Google expires the sign-in every 7 days.

📖 **[Google walkthrough →](https://thehijacker.github.io/hmelj/#gmail-client)** ·
**[Microsoft walkthrough →](https://thehijacker.github.io/hmelj/#ms-register)**

---

## Android app

A native shell around the same web app, for the one thing a PWA on Android cannot do: receive
push while it is closed. Android's WebView implements no Web Push API at all, on any version,
so the app relays through Firebase Cloud Messaging instead. It also adds notification action
buttons, a launcher unread badge, OAuth sign-in in a real browser tab, and attachment hand-off
to other apps.

Download the APK from [Releases](https://github.com/thehijacker/hmelj/releases).
Google Play distribution is planned but not live yet.

📖 **[Android app →](https://thehijacker.github.io/hmelj/#android)** ·
**[Building it →](https://thehijacker.github.io/hmelj/#building)**

---

## Building from source

```bash
git clone https://github.com/thehijacker/hmelj.git
cd hmelj
npm ci
cp .env.example .env
npm start          # → http://localhost:3000
npm test           # 55 suites, no framework, no network
```

There is no build step — `public/` is served exactly as it is on disk, so an edit shows up on
the next refresh.

To try it without a real mail server, `npm run mock` starts a local IMAP (`:1143`) and SMTP
(`:1025`) pair with sample messages; in the wizard use `127.0.0.1`, user `testuser`, password
`testpass`, TLS off, "allow self-signed" on.

**The icon is generated, not drawn.** `public/icons/icon.svg` (the app icon, on its blue
tile), `public/icons/icon-mark.svg` (the same artwork transparent, used as a logo on the
login card, in these docs and above) and the Android adaptive-icon foreground all come out of
one script, so the phone and the web cannot drift apart:

```bash
python3 scripts/gen-icon.py \
    public/icons/icon.svg \
    Android/app/src/main/res/drawable/ic_launcher_foreground.xml \
    public/icons/icon-mark.svg
cp public/icons/icon-mark.svg docs/icon-mark.svg   # GitHub Pages serves /docs only
npm i -D sharp && npm run icons                    # re-render the PNGs from icon.svg
```

**Node version** — 22 or newer. The Docker image and CI use 24 (supported until April
2028); 22 is supported too (until April 2027) — which is what OpenBSD and some LTS
distributions ship. On a platform without prebuilt `better-sqlite3` binaries (OpenBSD, for
one) `npm install` compiles it from source, so a C++ compiler and Python need to be there.

**Architecture** — `server/` is an Express app: `index.js` (routes and the HTML sanitiser),
`session.js` (users, sessions, per-request context), `accounts.js` (mail accounts, encrypted
credentials), `imapClient.js` / `graphClient.js` / `ewsClient.js` / `jmapClient.js` (the four backends behind
one interface in `mailClient.js`), `smtpClient.js`, `cache.js` (SQLite), `sync.js` (the
poller), `idle.js` (live watchers), `filters.js`, `push.js`, `oauth.js`, `calendar*.js` and
`dav/` (calendars, contacts, and Hmelj's own CalDAV/CardDAV server), `snooze.js`,
`scheduledSend.js`, `export.js`, and a handful of pure modules with their own tests —
`searchQuery.js`, `authResults.js`, `subjectRules.js`, `icalendar.js`, `vcard.js`.
`public/` is the vanilla-JS front end. `Android/` is the WebView shell.

Every module opens with a comment saying what it is for and which of its decisions are
load-bearing — why the search index is contentless, why a snooze queue lives in
`DATA_DIR` and a reminder ledger does not, why filters are not pushed to the server as
Sieve. The suite beside it in `test/` is the other half of that explanation: the tests
are written to be read, and several of them record the bug that produced them.

---

## Contributing

Issues and pull requests are welcome. Run `npm test` before opening one — the suites are plain
Node scripts with no framework, and they are fast.

Found a security problem? Please report it privately, not as an issue — see [SECURITY.md](SECURITY.md).

## License

[AGPL-3.0](LICENSE) © 2026 Andrej Kralj

If you run a modified Hmelj as a network service, the AGPL requires you to make your changes
available to its users.
