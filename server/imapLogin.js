// Hmelj — sign in with mailbox credentials (IMAP_LOGIN_HOST and friends).
//
// For a mail server whose mailboxes already exist: a person types their
// address and mailbox password on the login page, the configured IMAP server
// says yes or no, and on the first yes their Hmelj user and mail account are
// made for them — no sign-up, no account wizard. Roundcube's model. Off unless
// IMAP_LOGIN_HOST is set (server/config.js#readImapLogin).
//
// ── What does not change ────────────────────────────────────────────────────
// Local users. A user created the ordinary way signs in with their Hmelj
// password exactly as before, even when this mode is on, and a mailbox login
// never takes over an existing local user of the same name — so an instance's
// local admin can always get in, whatever the mail server is doing.
//
// ── The password ────────────────────────────────────────────────────────────
// A mailbox user has no Hmelj password (session.js#createMailboxUser): every
// login is checked by the mail server. The mail account stores the password,
// as every IMAP account in Hmelj does, so the background sync can use it — and
// a login with a password that differs from the stored one updates it, which
// is how a password changed on the mail server stops breaking sync: at the
// next sign-in, not by editing the account.
import { ImapFlow } from 'imapflow';
import { config } from './config.js';
import { log } from './log.js';
import { findUser, createMailboxUser, promoteToAdmin, isMailboxUser, runAsUser, userKey } from './session.js';
import * as accounts from './accounts.js';
import * as sync from './sync.js';

const ilog = log.scope('imap-login');

export const enabled = () => !!config.imapLogin;

/** The login name the mail server expects for an address. */
function loginNameFor(email) {
  const c = config.imapLogin;
  return c?.username === 'local' ? String(email).split('@')[0] : String(email);
}

const normEmail = (s) => String(s ?? '').trim().toLowerCase();
const looksLikeEmail = (s) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s);

/**
 * One connect + logout against the configured server: does this address and
 * password open the mailbox? `false` for a wrong password and for a server
 * that cannot be reached — a login form has one honest answer to give either
 * way, and the difference goes to the log.
 */
export async function verifyMailboxLogin(email, password) {
  const c = config.imapLogin;
  if (!c || !email || !password) return false;
  const client = new ImapFlow({
    host: c.host,
    port: c.port,
    secure: c.secure,
    auth: { user: loginNameFor(email), pass: String(password) },
    logger: false,
    tls: { rejectUnauthorized: c.tlsVerify },
    socketTimeout: 15000,
    connectionTimeout: 15000,
  });
  // imapflow reports a dropped socket as an 'error' event; without a listener
  // that would be an uncaught exception for what is just a failed login.
  client.on('error', () => {});
  try {
    await client.connect();
    await client.logout().catch(() => {});
    return true;
  } catch (e) {
    if (e?.authenticationFailed || /auth|login|credential|password/i.test(e?.responseText || e?.message || '')) {
      ilog.debug(`Mailbox login refused for ${email}`);
    } else {
      ilog.warn(`Could not reach ${c.host}:${c.port} to check a login:`, e?.message || e);
    }
    return false;
  } finally {
    try { client.close(); } catch { /* already closed */ }
  }
}

/** The account-wizard input for this address on the configured server. */
export function accountInputFor(email, password) {
  const c = config.imapLogin;
  return {
    type: 'imap',
    email,
    label: email,
    imap: { host: c.host, port: c.port, secure: c.secure, user: loginNameFor(email), pass: password, tlsRejectUnauthorized: c.tlsVerify },
    smtp: { sameServer: false, sameCredentials: true, host: c.smtpHost, port: c.smtpPort, secure: c.smtpSecure },
  };
}

/** The host a JMAP account's server address names, lowercased. */
function jmapHostOf(url) {
  const raw = String(url || '').trim();
  try { return new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`).hostname.toLowerCase(); } catch { return ''; }
}

/** The user's account on the configured server, if they still have it — over
 *  IMAP, or switched to JMAP on the same host (Settings › Accounts), which is
 *  still the same mailbox and must not get a second account next to it. */
function ownAccountOnServer(email) {
  const c = config.imapLogin;
  const host = c.host.toLowerCase();
  return accounts.listOwnedAccounts().find((a) => normEmail(a.email) === email && (
    (a.type === 'imap' && !a.oauth && String(a.imap?.host || '').toLowerCase() === host)
    || (a.type === 'jmap' && jmapHostOf(a.jmap?.url) === host)));
}

/** Make the account (discovering its special folders the way the wizard does),
 *  or bring its stored password up to date. Runs as the user. */
async function ensureAccount(email, password) {
  const existing = ownAccountOnServer(email);
  if (existing) {
    const full = accounts.getAccount(existing.id);
    if (existing.type === 'jmap') {
      // Same login, other protocol: only the password is brought up to date —
      // re-saving the IMAP input here would switch the account back to IMAP.
      if (full?.jmap?.pass === password) return;
      accounts.saveAccount({ type: 'jmap', email: existing.email, label: existing.label, jmap: { ...existing.jmap, pass: password } }, existing.id);
      ilog.info(`${email}: stored mailbox password updated`);
      return;
    }
    if (full?.imap?.pass === password) return;
    accounts.saveAccount({ ...accountInputFor(email, password), label: existing.label }, existing.id);
    ilog.info(`${email}: stored mailbox password updated`);
    return;
  }
  let special = {};
  try {
    const r = await accounts.testConnection(accountInputFor(email, password));
    special = {
      sentFolder: r.sentFolder, draftsFolder: r.draftsFolder, trashFolder: r.trashFolder,
      junkFolder: r.junkFolder, archiveFolder: r.archiveFolder,
    };
  } catch (e) {
    // The mailbox opened a moment ago, so this is SMTP (or the folder list)
    // misbehaving. Better an account with the default folder names, which the
    // user can correct in Settings › Folders, than no way in at all.
    ilog.warn(`${email}: account created without checking SMTP/folders — ${e.message}`);
  }
  accounts.saveAccount({ ...accountInputFor(email, password), ...special });
  ilog.info(`${email}: mail account created on first sign-in`);
}

/**
 * The whole sign-in: the Hmelj user for this address and password, or null.
 * Never returns a LOCAL user — the caller has already given those their own
 * password check, and an address that matches one is not this function's to
 * answer for.
 */
export async function signIn(username, password) {
  if (!enabled()) return null;
  const email = normEmail(username);
  if (!looksLikeEmail(email)) return null;
  const existing = findUser(email);
  if (existing && !isMailboxUser(existing)) return null;
  if (existing?.disabled) return null;
  if (!await verifyMailboxLogin(email, password)) return null;

  const listedAdmin = config.imapLogin.admins.includes(email);
  const user = existing || createMailboxUser(email, { admin: listedAdmin });
  if (!existing) ilog.info(`New mailbox user ${email}${user.isAdmin ? ' (admin)' : ''}`);
  else if (listedAdmin && !existing.isAdmin) promoteToAdmin(existing.id);

  try {
    await runAsUser(user, () => ensureAccount(email, password));
    sync.reschedule();
  } catch (e) {
    // Signing in still succeeds: the account can be added by hand, and the
    // next sign-in tries again.
    ilog.warn(`${email}: could not set up the mail account — ${e.message}`);
  }
  return findUser(email);
}

/**
 * "Is this the user's own password?" — for the routes that ask again before
 * something sensitive (turning off two-step verification, new recovery codes).
 * A mailbox user's password is the mailbox's, so the mail server answers.
 */
export async function checkOwnPassword(user, password, verifyLocal) {
  if (!user) return false;
  if (isMailboxUser(user)) return verifyMailboxLogin(user.username, password);
  return !!verifyLocal(user.username, password);
}

export const __test = { loginNameFor, ownAccountOnServer, userKey };
