# Security policy

## Reporting a vulnerability

Please **do not open a public issue** for a security problem. Report it privately through
GitHub instead:

**[Report a vulnerability](https://github.com/thehijacker/hmelj/security/advisories/new)**
(the repository's *Security* tab → *Report a vulnerability*)

Only you and the maintainer can see the report. It helps to include:

- what an attacker can do, and what they need first (an account on the instance, a
  message delivered to a user, network access to the server…)
- the steps or a request that shows it, and the Hmelj version or commit
- the relevant settings, if any (`TRUST_PROXY`, `IMAP_LOGIN_HOST`, `ALLOWED_MAIL_HOSTS`,
  a reverse proxy in front)
- a suggested fix, if you have one

Hmelj is maintained by one person in their own time, so there is no guaranteed response
time. You will get a reply as soon as possible, and you will hear when a fix is released.
Unless you'd rather stay anonymous, you will be credited in the advisory and the changelog.

## Supported versions

Fixes go into the latest release only. Upgrade by pulling the newest image
(`ghcr.io/thehijacker/hmelj:latest`) or the newest tag.

## What is in scope

Hmelj holds mail credentials and OAuth tokens and renders mail from strangers. Some examples of
what counts:

- getting around sign-in, two-factor authentication or the login lockout
- one Hmelj user reading or changing another user's mail, accounts, calendars or contacts,
  beyond what was shared with them
- script running from a received message (XSS in the message view, attachments or
  calendar invitations)
- getting the server to connect to hosts it should not (SSRF), for example around
  `ALLOWED_MAIL_HOSTS`
- stored credentials or tokens leaking through the API, the logs or the cache

## What is not

- Instances configured against the documentation, for example `TRUST_PROXY=true`, or
  Hmelj exposed over plain HTTP without a TLS proxy in front
- Problems in a mail server, identity provider or browser that Hmelj only talks to
- Reports from automated scanners that do not show an actual impact
