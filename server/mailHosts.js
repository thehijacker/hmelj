// Hmelj — which mail servers users may add (ALLOWED_MAIL_HOSTS).
//
// Adding a mail account makes the server open a connection to whatever host
// and port the form names. On an instance only you use that is a feature; on
// a public one it lets any user point the server at machines on its own
// network. With a list configured, adding or editing an account checks every
// host the server would connect to — IMAP, SMTP, an Exchange URL — against it.
//
// Not checked: Microsoft 365 and Google sign-in. Their endpoints are fixed and
// come from OAuth providers an admin configured, not from a form. And existing
// accounts are never stopped — the check runs when an account is added or
// changed, not on every sync.
import { config } from './config.js';

const clean = (h) => String(h ?? '').trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');

/** Does `host` match one entry: exact, or `*.example.com` for any name under
 *  example.com (not example.com itself — list both if both are meant). */
function matches(host, entry) {
  const e = clean(entry);
  if (!e) return false;
  if (e.startsWith('*.')) {
    const base = e.slice(2);
    return host.length > base.length + 1 && host.endsWith('.' + base);
  }
  return host === e;
}

/** `list` null or empty means no restriction. Pure, for the tests. */
export function isAllowedHost(host, list = config.allowedMailHosts) {
  if (!list || !list.length) return true;
  const h = clean(host);
  return !!h && list.some((e) => matches(h, e));
}

/** Throws a 400 naming the hosts that are allowed. */
export function assertAllowedHost(host, list = config.allowedMailHosts) {
  if (isAllowedHost(host, list)) return;
  throw Object.assign(new Error(`This Hmelj only allows mail accounts on: ${list.join(', ')}`), { status: 400 });
}

/** The host part of an Exchange URL, '' if it is not a URL. */
export function hostOfUrl(url) {
  try { return new URL(String(url)).hostname; } catch { return ''; }
}

/** What the wizard shows: the list, or null for "any server". */
export function allowedHosts() {
  return config.allowedMailHosts && config.allowedMailHosts.length ? [...config.allowedMailHosts] : null;
}
