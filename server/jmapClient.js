// Hmelj — JMAP mail client (RFC 8620 core + RFC 8621 mail), mirroring
// imapClient.js's flat function-module shape so server/mailClient.js can
// dispatch to it transparently (see that file). Written for Stalwart, which
// serves IMAP and JMAP over the same store, but it speaks plain JMAP and
// nothing Stalwart-specific.
//
// Same three bridges graphClient.js builds, for the same reasons, plus one of
// its own:
//
//  - JMAP mailboxes are an id/parentId tree, not delimited paths. listFolders()
//    synthesizes {path, name, parent} records and keeps a path -> id map. The
//    paths are deliberately the SAME strings the server's IMAP shows — the
//    inbox is 'INBOX', a child of it is 'INBOX/Name', everything else is its
//    names joined with '/' — and NOT Graph's forced 'Sent'/'Trash' names.
//    That is what lets an IMAP account be switched to JMAP in place
//    (accounts.js#saveAccount): its stored Sent/Drafts/Trash/Junk/Archive
//    choices, hidden and muted folders, and every filter's target folder are
//    all paths, and they keep naming real folders afterwards.
//
//  - A message's `uid` here is its JMAP Email id, an opaque string. Unlike
//    Graph and EWS ids it SURVIVES a move (a JMAP email has a set of mailboxIds
//    and moving it just edits that set), so moveMessages' uidMap is the
//    identity and undo needs no lookup.
//
//  - No MIME parser here either: every email has a blobId whose download IS
//    the raw RFC822 message, so getMessage/getAttachment stay thin wrappers over
//    messageParse.js, and sending is upload-the-MIME + Email/import +
//    EmailSubmission — smtpClient.js's MailComposer output goes out unchanged.
//
//  - One protocol for everything: there is no SMTP side to configure. Sending,
//    the vacation responder (getOof/setOof) and push (openEventStream, for
//    idle.js) all go over the same authenticated HTTPS endpoint.
//
// Transport is node:http/https rather than global fetch, for two reasons: the
// "allow self-signed certificate" switch needs a per-request
// rejectUnauthorized (fetch has no option for it without undici's Agent, which
// is not a dependency here), and the push channel is a never-ending
// text/event-stream that has to be read as it arrives.
import http from 'node:http';
import https from 'node:https';
import { currentUser } from './session.js';
import { currentAccount } from './accounts.js';
import { sortFolderTree } from './folderTree.js';
import { parseMessage, parseHeadersBlock, parseAttachment } from './messageParse.js';
import { threadKeyFrom, normalizeId } from './threading.js';
import { store } from './store.js';
import { log } from './log.js';
import { parseSearchQuery } from './searchQuery.js';
import { isAllowedHost, allowedHosts } from './mailHosts.js';

const jlog = log.scope('jmap');

const REQUEST_TIMEOUT_MS = 30e3;   // matches the other three backends
const MAX_REDIRECTS = 5;
const CAP_CORE = 'urn:ietf:params:jmap:core';
const CAP_MAIL = 'urn:ietf:params:jmap:mail';
const CAP_SUBMISSION = 'urn:ietf:params:jmap:submission';
const CAP_VACATION = 'urn:ietf:params:jmap:vacationresponse';

function acctKey(acc) {
  return `${currentUser().userKey}:${acc.id}`;
}

// ---------- transport ----------

/**
 * One HTTP exchange. Follows redirects (/.well-known/jmap is a redirect on
 * Stalwart), but only re-sends the credential to the SAME origin — a redirect
 * elsewhere would otherwise hand the mailbox password to whoever it points at.
 *
 * `stream: true` resolves as soon as the response headers arrive, with the
 * live response object, for the event-source channel.
 */
function request(creds, method, url, { body = null, headers = {}, stream = false, timeout = REQUEST_TIMEOUT_MS } = {}, redirects = 0, origin = null) {
  return new Promise((resolve, reject) => {
    let u;
    try { u = new URL(url); } catch { reject(Object.assign(new Error(`Not a valid JMAP URL: ${url}`), { status: 400 })); return; }
    const firstOrigin = origin || u.origin;
    const lib = u.protocol === 'http:' ? http : https;
    const auth = u.origin === firstOrigin
      ? { Authorization: 'Basic ' + Buffer.from(`${creds.user}:${creds.pass || ''}`).toString('base64') }
      : {};
    const payload = body == null ? null : (Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body)));
    const req = lib.request(u, {
      method,
      headers: {
        Accept: stream ? 'text/event-stream' : 'application/json',
        ...auth,
        ...(payload ? { 'Content-Length': payload.length } : {}),
        ...headers,
      },
      rejectUnauthorized: creds.tlsRejectUnauthorized !== false,
      timeout: stream ? 0 : timeout,
    }, (res) => {
      const status = res.statusCode || 0;
      if (status >= 300 && status < 400 && res.headers.location) {
        res.resume();
        if (redirects >= MAX_REDIRECTS) { reject(new Error('Too many redirects from the JMAP server')); return; }
        const nextUrl = new URL(res.headers.location, u);
        const next = nextUrl.toString();
        // The credential already stays on the first origin (above), but the
        // connection itself must not leave ALLOWED_MAIL_HOSTS either: a
        // redirect is the server choosing where Hmelj connects, and 307/308
        // would carry the request body along (GHSA-rc78-49x7-r5jx).
        const firstHost = new URL(firstOrigin).hostname;
        if (nextUrl.hostname !== firstHost && !isAllowedHost(nextUrl.hostname)) {
          reject(Object.assign(new Error(`The JMAP server redirects to a host this Hmelj does not allow (${nextUrl.hostname}). Allowed: ${allowedHosts().join(', ')}`), { status: 400 }));
          return;
        }
        // 301/302/303 turn a POST into a GET per the usual browser rules;
        // 307/308 keep the method and body.
        const keep = status === 307 || status === 308;
        resolve(request(creds, keep ? method : 'GET', next, keep ? { body, headers, stream, timeout } : { headers, stream, timeout }, redirects + 1, firstOrigin));
        return;
      }
      if (stream && status >= 200 && status < 300) { resolve({ status, headers: res.headers, res }); return; }
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status, headers: res.headers, body: Buffer.concat(chunks) }));
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(Object.assign(new Error(`The JMAP server did not answer within ${Math.round(timeout / 1000)}s`), { status: 502 })));
    req.on('error', (e) => reject(describeNetworkError(e, u)));
    if (payload) req.write(payload);
    req.end();
  });
}

function describeNetworkError(e, u) {
  if (e.status) return e;
  const host = u?.host || 'the server';
  const code = e.code || '';
  let msg;
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') msg = `Cannot find ${host} — check the server address.`;
  else if (code === 'ECONNREFUSED') msg = `${host} refused the connection — check the address and port.`;
  else if (/CERT|SELF_SIGNED|UNABLE_TO_VERIFY/.test(code)) msg = `${host} presented a certificate that is not trusted (${code}). If this is your own server with a self-signed certificate, turn on "Allow self-signed certificate".`;
  else msg = `Cannot reach ${host}: ${e.message}`;
  return Object.assign(new Error(msg), { status: 502, code });
}

function jsonOf(r) {
  try { return r.body?.length ? JSON.parse(r.body.toString('utf8')) : null; } catch { return null; }
}

function httpError(r, what) {
  const json = jsonOf(r);
  const detail = json?.detail || json?.title || json?.type || r.body?.toString('utf8').slice(0, 300) || `HTTP ${r.status}`;
  if (r.status === 401 || r.status === 403) {
    return Object.assign(new Error(`The mail server rejected these credentials (${detail}). Check the username and password — an app password works too.`), { status: 400, authFailed: true });
  }
  if (r.status === 404) return Object.assign(new Error(`Not found on the mail server: ${what} (${detail})`), { status: 404, notFound: true });
  return Object.assign(new Error(`JMAP ${what} failed: HTTP ${r.status} — ${detail}`), { status: r.status >= 400 && r.status < 500 ? 400 : 502 });
}

// ---------- session ----------

const sessions = new Map(); // acctKey -> session record

/** Where the session resource lives. A bare server address gets the
 *  well-known path; a URL that already names a path (…/jmap/session) is used
 *  as given. */
function sessionUrlFor(base) {
  const raw = String(base || '').trim();
  if (!raw) throw Object.assign(new Error('The JMAP server address is empty'), { status: 400 });
  const u = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
  if (u.pathname === '/' || u.pathname === '') u.pathname = '/.well-known/jmap';
  return u.toString();
}

/** The host of a session URL, which is a TEMPLATE and so can't go through
 *  new URL() whole (see fetchSession). Only the scheme://authority prefix is
 *  parsed; '' when that prefix is not a plain URL — a placeholder in the host
 *  part, say — and the caller refuses it. */
function hostOfTemplate(t) {
  const m = /^(https?:\/\/[^/?#]*)/i.exec(t);
  if (!m || m[1].includes('{')) return '';
  try { return new URL(m[1] + '/').hostname; } catch { return ''; }
}

/**
 * ALLOWED_MAIL_HOSTS is checked for the address typed into the account form
 * (accounts.js#checkMailHosts), but the session resource then names the URLs
 * every later request goes to — with the mailbox password as Basic auth,
 * because each is a fresh request() and its own "first origin". An absolute
 * URL there may name any host, so each one must stay on the session's own
 * host (checked, or grandfathered, when the account was saved) or on the
 * list. Host only, like the list: port and path are not compared. With no
 * list nothing is refused. GHSA-rc78-49x7-r5jx.
 */
function checkSessionHosts(urls, sessionHost) {
  if (!allowedHosts()) return;
  for (const [field, u] of Object.entries(urls)) {
    if (!u) continue;
    const host = hostOfTemplate(u);
    if (host && (host === sessionHost || isAllowedHost(host))) continue;
    throw Object.assign(new Error(`The JMAP server sends requests to a host this Hmelj does not allow (${field} → ${host || u}). Allowed: ${allowedHosts().join(', ')}`), { status: 400 });
  }
}

async function fetchSession(creds) {
  const url = sessionUrlFor(creds.url);
  const r = await request(creds, 'GET', url);
  if (r.status !== 200) throw httpError(r, 'session');
  const s = jsonOf(r);
  if (!s?.apiUrl || !s?.capabilities) throw Object.assign(new Error(`${url} did not return a JMAP session. Is this the right server address?`), { status: 400 });
  const accountId = s.primaryAccounts?.[CAP_MAIL];
  if (!accountId) throw Object.assign(new Error('This JMAP server offers no mail account for these credentials.'), { status: 400 });
  // Session URLs may be relative to the session resource (RFC 8620 §2). They
  // are also RFC 6570 TEMPLATES ({accountId}, {blobId}, …), so they must not go
  // through new URL(): it percent-encodes the braces in the path, the
  // placeholders are then never filled in, and every download asks for a blob
  // literally called "{blobId}" — a 404 the reading pane reports as "no longer
  // on the server". Only the origin is borrowed; the rest is kept verbatim.
  const origin = new URL(url).origin;
  const abs = (x) => {
    const t = String(x || '');
    if (!t) return '';
    if (/^https?:\/\//i.test(t)) return t;
    return t.startsWith('/') ? origin + t : new URL('.', url).toString() + t;
  };
  const urls = {
    apiUrl: abs(s.apiUrl),
    downloadUrl: abs(s.downloadUrl),
    uploadUrl: abs(s.uploadUrl),
    eventSourceUrl: abs(s.eventSourceUrl),
  };
  checkSessionHosts(urls, new URL(url).hostname);
  const core = s.capabilities[CAP_CORE] || {};
  return {
    ...urls,
    accountId,
    capabilities: s.capabilities,
    accountCapabilities: s.accounts?.[accountId]?.accountCapabilities || {},
    username: s.username || creds.user,
    maxGet: Math.max(1, Number(core.maxObjectsInGet) || 500),
    maxSet: Math.max(1, Number(core.maxObjectsInSet) || 500),
    maxCalls: Math.max(1, Number(core.maxCallsInRequest) || 16),
    maxUpload: Number(core.maxSizeUpload) || 50e6,
  };
}

function credsOf(acc) {
  return acc.jmap;
}

async function session(acc = currentAccount(), { fresh = false } = {}) {
  const key = acctKey(acc);
  if (!fresh) {
    const hit = sessions.get(key);
    if (hit) return hit;
  }
  const s = await fetchSession(credsOf(acc));
  sessions.set(key, s);
  return s;
}

/** Drop everything cached for one account — used when its settings change. */
export function forgetAccount(userKey, accountId) {
  const key = `${userKey}:${accountId}`;
  sessions.delete(key);
  folderCache.delete(key);
  identityCache.delete(key);
  for (const k of sourceCache.keys()) if (k.startsWith(key + ':')) sourceCache.delete(k);
}

function usingFor(s) {
  return [CAP_CORE, CAP_MAIL, CAP_SUBMISSION, CAP_VACATION].filter((c) => c === CAP_CORE || s.capabilities[c]);
}

/**
 * One JMAP API request: an array of [method, args, callId] calls, answered in
 * order. `accountId` is filled in on every call that doesn't name one. A
 * method-level error comes back as ['error', {type}] — thrown here, with
 * `notFound` set for the not-found family so callers can treat a vanished
 * message the way the other backends do.
 *
 * A 401 or an unknown-account error drops the cached session and retries once:
 * the session can legitimately change under us (server restart, password
 * change on another device).
 */
async function jcall(calls, { acc = currentAccount(), retried = false } = {}) {
  const s = await session(acc);
  const methodCalls = calls.map(([name, args, id], i) => [name, { accountId: s.accountId, ...args }, id || `c${i}`]);
  const r = await request(credsOf(acc), 'POST', s.apiUrl, {
    body: { using: usingFor(s), methodCalls },
    headers: { 'Content-Type': 'application/json' },
  });
  if (r.status === 401 && !retried) {
    sessions.delete(acctKey(acc));
    return jcall(calls, { acc, retried: true });
  }
  if (r.status !== 200) throw httpError(r, calls.map((c) => c[0]).join(', '));
  const json = jsonOf(r);
  const out = [];
  for (const [name, args, id] of json?.methodResponses || []) {
    if (name === 'error') {
      if (args?.type === 'accountNotFound' && !retried) {
        sessions.delete(acctKey(acc));
        return jcall(calls, { acc, retried: true });
      }
      const call = calls.find((c, i) => (c[2] || `c${i}`) === id);
      const e = new Error(`JMAP ${call?.[0] || 'request'}: ${args?.type || 'error'}${args?.description ? ` — ${args.description}` : ''}`);
      e.jmapType = args?.type;
      e.status = 400;
      if (args?.type === 'notFound') e.notFound = true;
      throw e;
    }
    out.push({ name, args, id });
  }
  return out;
}

/** Shorthand: a single call, its arguments back. */
async function jone(name, args, opts) {
  const [r] = await jcall([[name, args, 'c0']], opts);
  return r?.args || {};
}

const chunk = (arr, n) => {
  const out = [];
  for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n));
  return out;
};

/**
 * The failures in a /set response that matter. A not-found on update/destroy
 * is not one of them: the message was already gone server-side, which is the
 * outcome the caller wanted anyway (the same tolerance graphClient's 404 and
 * ewsClient's checkResponseCodesAllowingGone have).
 */
function setFailures(args, what) {
  const bad = [];
  for (const kind of ['notCreated', 'notUpdated', 'notDestroyed']) {
    for (const [id, err] of Object.entries(args?.[kind] || {})) {
      if (kind !== 'notCreated' && err?.type === 'notFound') continue;
      bad.push(`${id}: ${err?.type || 'error'}${err?.description ? ` — ${err.description}` : ''}`);
    }
  }
  if (bad.length) {
    const e = new Error(`JMAP ${what} failed for ${bad.length} item(s): ${bad.slice(0, 3).join('; ')}`);
    e.status = 400;
    throw e;
  }
}

/** Email/set in chunks the server accepts. */
async function emailSet(args, what = 'Email/set') {
  const s = await session();
  if (args.update) {
    for (const part of chunk(Object.entries(args.update), s.maxSet)) {
      setFailures(await jone('Email/set', { update: Object.fromEntries(part) }), what);
    }
  }
  if (args.destroy) {
    for (const part of chunk(args.destroy, s.maxSet)) {
      setFailures(await jone('Email/set', { destroy: part }), what);
    }
  }
}

/** Email/get in chunks the server accepts. Missing ids simply don't come back. */
async function emailGet(ids, properties, extra = {}) {
  if (!ids.length) return [];
  const s = await session();
  const out = [];
  for (const part of chunk(ids, s.maxGet)) {
    const r = await jone('Email/get', { ids: part, properties, ...extra });
    out.push(...(r.list || []));
  }
  return out;
}

// ---------- folders ----------

const folderCache = new Map(); // acctKey -> { byPath: Map<path,id>, byId: Map<id,path>, roles: Map<role,path> }

const ROLE_SPECIAL_USE = {
  inbox: '\\Inbox', sent: '\\Sent', drafts: '\\Drafts', trash: '\\Trash',
  junk: '\\Junk', archive: '\\Archive', all: '\\All', flagged: '\\Flagged', important: '\\Important',
};

/**
 * Paths exactly as the server's own IMAP would list them — see the header for
 * why that matters. Exported for the test suite only.
 */
export function buildFolderPaths(mailboxes) {
  const byId = new Map(mailboxes.map((m) => [m.id, m]));
  const paths = new Map();
  function pathFor(id, guard = new Set()) {
    if (paths.has(id)) return paths.get(id);
    const m = byId.get(id);
    if (!m || guard.has(id)) return null; // orphaned parent, or a cycle — treat as top-level rather than loop
    guard.add(id);
    const own = m.role === 'inbox' ? 'INBOX' : (m.name || 'Untitled');
    const parentPath = m.parentId ? pathFor(m.parentId, guard) : null;
    const p = parentPath ? `${parentPath}/${own}` : own;
    paths.set(id, p);
    return p;
  }
  for (const m of mailboxes) pathFor(m.id);
  return paths;
}

const MAILBOX_PROPS = ['id', 'name', 'parentId', 'role', 'sortOrder', 'totalEmails', 'unreadEmails', 'isSubscribed'];

export async function listFolders() {
  const acc = currentAccount();
  const t0 = Date.now();
  const { list = [] } = await jone('Mailbox/get', { ids: null, properties: MAILBOX_PROPS });
  const paths = buildFolderPaths(list);
  const hidden = new Set(acc.hiddenFolders || []);
  const byPath = new Map();
  const byIdPath = new Map();
  const roles = new Map();
  const folders = list.map((m) => {
    const path = paths.get(m.id);
    byPath.set(path, m.id);
    byIdPath.set(m.id, path);
    if (m.role) roles.set(m.role, path);
    return {
      path,
      name: m.role === 'inbox' ? 'INBOX' : (m.name || 'Untitled'),
      delimiter: '/',
      parent: m.parentId ? paths.get(m.parentId) || null : null,
      specialUse: ROLE_SPECIAL_USE[m.role] || null,
      subscribed: m.isSubscribed !== false,
      hidden: hidden.has(path),
      total: Number(m.totalEmails) || 0,
      unseen: Number(m.unreadEmails) || 0,
    };
  });
  folderCache.set(acctKey(acc), { byPath, byId: byIdPath, roles });
  const result = sortFolderTree(folders);
  jlog.debug(`listFolders: ${result.length} folders (${Date.now() - t0}ms)`);
  return result;
}

async function folderEntry() {
  const acc = currentAccount();
  let entry = folderCache.get(acctKey(acc));
  if (!entry) { await listFolders(); entry = folderCache.get(acctKey(acc)); }
  return entry;
}

/** A Hmelj path back to a mailbox id; a fresh listing on a miss (first call
 *  this process, or a folder created since). */
async function resolveFolderId(path) {
  const acc = currentAccount();
  let entry = folderCache.get(acctKey(acc));
  if (!entry || !entry.byPath.has(path)) {
    await listFolders();
    entry = folderCache.get(acctKey(acc));
  }
  let id = entry?.byPath.get(path);
  // An IMAP account switched to JMAP in place keeps its filters and folder
  // settings, and those still name folders the way the OLD server spelled
  // them. Dovecot-style servers (Mailu) separate levels with a dot —
  // "INBOX.Shop" — while JMAP paths here use a slash, "INBOX/Shop", so every
  // filter move failed with "folder not found" after the switch. Only tried
  // when the exact path is missing, so a real folder with a dot in its name
  // still wins.
  if (!id && path.includes('.')) {
    const slashed = path.replaceAll('.', '/');
    id = entry?.byPath.get(slashed);
    if (id) jlog.warn(`folder "${path}" not found — using "${slashed}" (a path saved with the old server's "." separator)`);
  }
  if (!id) throw Object.assign(new Error(`Mailbox folder not found: ${path}`), { status: 404 });
  return id;
}

/** The mailbox with this role, or the account's own setting for it. */
async function roleFolderId(role, fallbackPath) {
  const entry = await folderEntry();
  const byRole = entry?.roles.get(role);
  if (byRole) return entry.byPath.get(byRole);
  if (fallbackPath) return resolveFolderId(fallbackPath).catch(() => null);
  return null;
}

function invalidateFolders(acc = currentAccount()) {
  folderCache.delete(acctKey(acc));
}

export async function folderStatus(path) {
  const id = await resolveFolderId(path);
  const { list = [] } = await jone('Mailbox/get', { ids: [id], properties: ['totalEmails', 'unreadEmails'] });
  const m = list[0] || {};
  return { total: Number(m.totalEmails) || 0, unseen: Number(m.unreadEmails) || 0 };
}

function splitPath(path) {
  const parts = String(path).split('/');
  const name = parts.pop();
  return { parentPath: parts.join('/'), name };
}

export async function createFolder(path) {
  const { parentPath, name } = splitPath(path);
  const parentId = parentPath ? await resolveFolderId(parentPath) : null;
  const r = await jone('Mailbox/set', { create: { f: { name, parentId } } });
  setFailures(r, 'Mailbox/set');
  invalidateFolders();
  return { path, created: true };
}

export async function deleteFolder(path) {
  const id = await resolveFolderId(path);
  // IMAP DELETE takes the folder's messages with it, and that is what the
  // Hmelj UI promises ("delete folder and its contents"); without this flag
  // JMAP refuses to destroy a mailbox that still holds mail.
  const r = await jone('Mailbox/set', { destroy: [id], onDestroyRemoveEmails: true });
  setFailures(r, 'Mailbox/set');
  invalidateFolders();
  return { ok: true };
}

export async function renameFolder(path, newPath) {
  const id = await resolveFolderId(path);
  const { parentPath, name } = splitPath(newPath);
  const parentId = parentPath ? await resolveFolderId(parentPath) : null;
  const r = await jone('Mailbox/set', { update: { [id]: { name, parentId } } });
  setFailures(r, 'Mailbox/set');
  invalidateFolders();
  return { ok: true, path: newPath };
}

/** Email ids matching a filter, newest first, up to `cap`. */
async function idsWhere(filter, { cap = 5000 } = {}) {
  const s = await session();
  const ids = [];
  const pageSize = Math.min(s.maxGet, 500);
  for (let position = 0; ids.length < cap; position += pageSize) {
    const r = await jone('Email/query', {
      filter, sort: [{ property: 'receivedAt', isAscending: false }],
      position, limit: Math.min(pageSize, cap - ids.length),
    });
    const got = r.ids || [];
    ids.push(...got);
    if (got.length < pageSize) break;
  }
  return ids.slice(0, cap);
}

export async function findOlderThan(path, before) {
  const inMailbox = await resolveFolderId(path);
  return idsWhere({ inMailbox, before: new Date(before).toISOString() });
}

export async function emptyFolder(path) {
  const ids = await idsWhere({ inMailbox: await resolveFolderId(path) });
  if (!ids.length) return { deleted: 0 };
  await hardDelete(path, ids);
  return { deleted: ids.length };
}

export async function markAllRead(path) {
  // Capped like the other backends: mark what can reasonably be marked now
  // rather than spend minutes paging first.
  const uids = await idsWhere({ inMailbox: await resolveFolderId(path), notKeyword: '$seen' }, { cap: 1000 });
  if (!uids.length) return { marked: 0, uids: [] };
  await setFlags(path, uids, { add: ['\\Seen'] });
  return { marked: uids.length, uids };
}

// ---------- search ----------

/**
 * searchQuery.js's +/-/"..."/field: syntax → a JMAP FilterOperator. The
 * unscoped fields deliberately EXCLUDE the body, exactly as imapClient.js's
 * termToSearchObject does: only an explicit body: term — or "search
 * everywhere" (fullText) — searches message text.
 */
function termToFilter({ field, text }, fullText = false) {
  const t = String(text || '').trim();
  if (!t) return null;
  if (field === 'has') return { hasAttachment: true };
  if (field === 'filetype') return { attachmentName: t.startsWith('.') ? t : `.${t}` };
  if (field === 'from' || field === 'to' || field === 'subject' || field === 'body') return { [field]: t };
  if (fullText) return { text: t };
  return { operator: 'OR', conditions: [{ subject: t }, { from: t }, { to: t }] };
}

export function buildJmapFilter(query, fullText = false) {
  const { required, excluded } = parseSearchQuery(query);
  const conditions = [
    ...required.map((t) => termToFilter(t, fullText)).filter(Boolean),
    ...excluded.map((t) => termToFilter(t, fullText)).filter(Boolean)
      .map((c) => ({ operator: 'NOT', conditions: [c] })),
  ];
  if (!conditions.length) return null;
  return conditions.length === 1 ? conditions[0] : { operator: 'AND', conditions };
}

// ---------- message list ----------

const EMAIL_PROPS = ['id', 'threadId', 'mailboxIds', 'keywords', 'size', 'receivedAt', 'sentAt',
  'subject', 'from', 'to', 'hasAttachment', 'messageId', 'attachments'];

const addr = (a) => (a ? { name: a.name || '', address: a.email || '' } : null);
const kw = (m, k) => !!m?.keywords?.[k];

/** Exported for the test suite only. */
export function toJmapEnvelope(m) {
  const names = (m.attachments || []).map((a) => a.name).filter(Boolean);
  const msgId = (m.messageId || [])[0];
  return {
    uid: m.id,
    subject: m.subject || '(no subject)',
    from: addr((m.from || [])[0]),
    to: (m.to || []).map(addr),
    // Date: header first, like imapClient.js; the server's arrival time when
    // there is none.
    date: m.sentAt || m.receivedAt || null,
    internalDate: m.receivedAt || null,
    seen: kw(m, '$seen'),
    flagged: kw(m, '$flagged'),
    answered: kw(m, '$answered'),
    forwarded: kw(m, '$forwarded'),
    deleted: false, // no per-message \Deleted in JMAP; being in Trash is the state
    draft: kw(m, '$draft'),
    size: Number(m.size) || 0,
    hasAttachment: !!m.hasAttachment || names.length > 0,
    attachmentNames: names.length ? ` ${names.join(' ')} ` : '',
    messageId: normalizeId(msgId),
    // JMAP threads server-side and hands back a stable threadId, which (like
    // Graph's conversationId) survives a changed subject and folder moves.
    threadKey: m.threadId ? threadKeyFrom({ conversationId: m.threadId }) : threadKeyFrom({ messageId: msgId ? `<${msgId}>` : '' }),
  };
}

/**
 * A page of a folder, newest first, in ONE request: Email/query with a
 * back-reference into Email/get. Search keeps date order and an exact total —
 * JMAP has no relevance-ordered search mode to work around, unlike Graph.
 */
export async function listMessages(path, { page = 1, pageSize = 50, query = '', unreadOnly = false, flaggedOnly = false, fullText = false } = {}) {
  const t0 = Date.now();
  const inMailbox = await resolveFolderId(path);
  const position = Math.max(0, (page - 1) * pageSize);
  const conditions = [{ inMailbox }];
  if (unreadOnly) conditions.push({ notKeyword: '$seen' });
  if (flaggedOnly) conditions.push({ hasKeyword: '$flagged' });
  const search = query ? buildJmapFilter(query, fullText) : null;
  if (search) conditions.push(search);
  const filter = conditions.length === 1 ? conditions[0] : { operator: 'AND', conditions };

  const [q, g] = await jcall([
    ['Email/query', {
      filter, sort: [{ property: 'receivedAt', isAscending: false }],
      position, limit: pageSize, calculateTotal: true,
    }, 'q'],
    ['Email/get', {
      '#ids': { resultOf: 'q', name: 'Email/query', path: '/ids' },
      properties: EMAIL_PROPS,
      bodyProperties: ['name'],
    }, 'g'],
  ]);
  const order = new Map((q.args.ids || []).map((id, i) => [id, i]));
  const messages = (g.args.list || [])
    .sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0))
    .map(toJmapEnvelope);
  const total = Number.isFinite(Number(q.args.total)) ? Number(q.args.total) : position + messages.length;

  // Same convention as the other backends: the Drafts folder IS draft-ness.
  if (path === currentAccount().draftsFolder) for (const m of messages) m.draft = true;

  jlog.debug(`listMessages ${path} page ${page}: ${messages.length}/${total} (${Date.now() - t0}ms)`);
  return { total, page, pageSize, messages };
}

// How many of the newest messages listNewMessages re-reads — the same window,
// and the same reasoning, as graphClient.js and ewsClient.js.
const RECENT_WINDOW_SIZE = 50;

/**
 * `sinceUid` is accepted for signature parity and ignored, as the other
 * string-id backends do: cache.getMaxUid() is MAX(CAST(uid AS INTEGER)), which
 * means nothing over JMAP ids. The newest window is re-read and
 * cache.upsertMessages() dedupes by primary key. JMAP's real answer is
 * Email/changes with a stored state string — a worthwhile follow-up, not
 * needed for the sync loop to be correct.
 */
export async function listNewMessages(path, _sinceUid) {
  const { messages } = await listMessages(path, { page: 1, pageSize: RECENT_WINDOW_SIZE });
  return messages;
}

/** Analytics full-folder scan, over this module's own paging. Unlike Graph,
 *  JMAP has real sizes, so size-based charts work. */
export async function scanMessages(path, { sinceUid = 0, batchSize = 250, onBatch } = {}) {
  let scanned = 0;
  let total = null;
  for (let page = 1; ; page++) {
    const res = await listMessages(path, { page, pageSize: batchSize });
    const items = res?.messages || [];
    if (total === null) total = res?.total ?? items.length;
    if (!items.length) break;
    const rows = items.map((m) => ({
      uid: m.uid,
      emailId: null,
      fromAddr: (m.from?.address || '').toLowerCase(),
      fromName: m.from?.name || '',
      subject: m.subject || '',
      date: m.date ? new Date(m.date).getTime() : 0,
      size: m.size || 0,
      seen: !!m.seen,
      bulk: false,
    }));
    scanned += rows.length;
    if (onBatch) await onBatch(rows, scanned, total);
    if (scanned >= total || items.length < batchSize) break;
  }
  return { scanned, total: total || scanned };
}

export async function refreshFlags(path, uids) {
  if (!uids.length) return [];
  // A message gone since the listing simply doesn't come back (JMAP lists it
  // under notFound) — the contract the other backends already have.
  const list = await emailGet(uids, ['id', 'keywords', 'mailboxIds']);
  const here = await resolveFolderId(path).catch(() => null);
  return list
    // Moved out of this folder since: as good as gone from it.
    .filter((m) => !here || m.mailboxIds?.[here])
    .map((m) => ({
      uid: m.id,
      seen: kw(m, '$seen'),
      flagged: kw(m, '$flagged'),
      answered: kw(m, '$answered'),
      forwarded: kw(m, '$forwarded'),
      deleted: false,
    }));
}

// ---------- single message ----------

// Same short-TTL cache graphClient.js keeps: a message with inline images asks
// for its source once per image.
const sourceCache = new Map(); // "userKey:accountId:path:uid" -> { source, flags, at }
const SOURCE_CACHE_TTL_MS = 5 * 60e3;
const SOURCE_CACHE_MAX = 30;

const KEYWORD_FLAG = {
  $seen: '\\Seen', $flagged: '\\Flagged', $answered: '\\Answered', $draft: '\\Draft',
  $forwarded: '$Forwarded', $mdnsent: '$MDNSent',
};
const FLAG_KEYWORD = Object.fromEntries(Object.entries(KEYWORD_FLAG).map(([k, f]) => [f.toLowerCase(), k]));

function flagsFromKeywords(keywords = {}) {
  return Object.keys(keywords).filter((k) => keywords[k]).map((k) => KEYWORD_FLAG[k] || k);
}

/** IMAP-style flag → JMAP keyword. \Deleted has no keyword: JMAP has no
 *  "deleted but still here" state. Exported for the test suite only. */
export function keywordFor(flag) {
  const f = String(flag || '');
  if (!f || f.toLowerCase() === '\\deleted' || f.toLowerCase() === '\\recent') return null;
  return FLAG_KEYWORD[f.toLowerCase()] || (f.startsWith('\\') ? null : f.toLowerCase());
}

function expandTemplate(tpl, vars) {
  return tpl.replace(/\{(\w+)\}/g, (_, k) => encodeURIComponent(vars[k] ?? ''));
}

async function downloadBlob(blobId, { type = 'message/rfc822', name = 'message.eml' } = {}) {
  const acc = currentAccount();
  const s = await session(acc);
  const url = expandTemplate(s.downloadUrl, { accountId: s.accountId, blobId, type, name });
  const r = await request(credsOf(acc), 'GET', url, { headers: { Accept: '*/*' } });
  if (r.status !== 200) throw httpError(r, 'download');
  return r.body;
}

async function uploadBlob(raw, type = 'message/rfc822') {
  const acc = currentAccount();
  const s = await session(acc);
  const buf = Buffer.from(raw);
  if (buf.length > s.maxUpload) throw Object.assign(new Error(`The message is larger than this server accepts (${Math.round(s.maxUpload / 1e6)} MB)`), { status: 400 });
  const url = expandTemplate(s.uploadUrl, { accountId: s.accountId });
  const r = await request(credsOf(acc), 'POST', url, { body: buf, headers: { 'Content-Type': type } });
  if (r.status !== 200 && r.status !== 201) throw httpError(r, 'upload');
  const json = jsonOf(r);
  if (!json?.blobId) throw new Error('The JMAP server accepted the upload but returned no blobId');
  return json.blobId;
}

export async function getMessageSource(path, uid) {
  const { userKey, accountId } = currentUser();
  const key = `${userKey}:${accountId}:${path}:${uid}`;
  const cached = sourceCache.get(key);
  if (cached && Date.now() - cached.at < SOURCE_CACHE_TTL_MS) return cached;

  const [m] = await emailGet([uid], ['id', 'blobId', 'keywords']);
  if (!m?.blobId) throw Object.assign(new Error('This message no longer exists on the server.'), { status: 404, notFound: true });
  const source = await downloadBlob(m.blobId);
  if (!source?.length) throw new Error('Message not found');
  const result = { source, flags: flagsFromKeywords(m.keywords) };

  sourceCache.set(key, { ...result, at: Date.now() });
  if (sourceCache.size > SOURCE_CACHE_MAX) {
    const oldestKey = [...sourceCache.entries()].reduce((a, b) => (b[1].at < a[1].at ? b : a))[0];
    sourceCache.delete(oldestKey);
  }
  return result;
}

export async function getMessage(path, uid) {
  const { source, flags } = await getMessageSource(path, uid);
  return { uid, ...(await parseMessage(source, flags, { authservId: currentAccount()?.authservId })) };
}

export async function getMessageHeaders(path, uid) {
  const { source } = await getMessageSource(path, uid);
  return parseHeadersBlock(source);
}

export async function getAttachment(path, uid, index) {
  const { source } = await getMessageSource(path, uid);
  return parseAttachment(source, index);
}

function invalidateSources(path, uids) {
  const { userKey, accountId } = currentUser();
  for (const uid of uids) sourceCache.delete(`${userKey}:${accountId}:${path}:${uid}`);
}

// ---------- mutations ----------

export async function setFlags(path, uids, { add = [], remove = [] } = {}) {
  if (!uids.length) return { ok: true };
  const patch = {};
  for (const f of add) { const k = keywordFor(f); if (k) patch[`keywords/${k}`] = true; }
  for (const f of remove) { const k = keywordFor(f); if (k) patch[`keywords/${k}`] = null; }
  if (!Object.keys(patch).length) {
    jlog.debug(`${path}: setFlags(${[...add, ...remove].join(',')}) has no JMAP keyword — ignored`);
    return { ok: true };
  }
  await emailSet({ update: Object.fromEntries(uids.map((id) => [id, patch])) });
  invalidateSources(path, uids);
  return { ok: true };
}

export async function moveMessages(path, uids, target) {
  if (!uids.length) return { ok: true };
  const from = await resolveFolderId(path);
  const to = await resolveFolderId(target);
  if (from === to) return { ok: true, destination: target, uidMap: null };
  await emailSet({ update: Object.fromEntries(uids.map((id) => [id, { [`mailboxIds/${from}`]: null, [`mailboxIds/${to}`]: true }])) });
  invalidateSources(path, uids);
  // A JMAP id survives the move, so the "new" uid in the destination is the
  // same one — which is all undo needs (see imapClient.js#uidMapOf).
  return { ok: true, destination: target, uidMap: Object.fromEntries(uids.map((u) => [u, u])) };
}

/** Copy = the same email in one more mailbox. JMAP stores it once; the cache
 *  lists it under both folders, as IMAP would. */
export async function copyMessages(path, uids, target) {
  if (!uids.length) return { ok: true };
  const to = await resolveFolderId(target);
  await emailSet({ update: Object.fromEntries(uids.map((id) => [id, { [`mailboxIds/${to}`]: true }])) });
  return { ok: true };
}

/**
 * Permanently remove from THIS folder. An email that is also in another
 * mailbox (copied there, or labelled on a server that does labels) only loses
 * this one — destroying it would silently take it out of the other folder too,
 * which an IMAP expunge never does.
 */
export async function hardDelete(path, uids) {
  if (!uids.length) return { ok: true };
  const here = await resolveFolderId(path);
  const list = await emailGet(uids, ['id', 'mailboxIds']);
  const destroy = [];
  const update = {};
  for (const m of list) {
    const others = Object.keys(m.mailboxIds || {}).filter((id) => id !== here && m.mailboxIds[id]);
    if (others.length) update[m.id] = { [`mailboxIds/${here}`]: null };
    else destroy.push(m.id);
  }
  if (Object.keys(update).length) await emailSet({ update });
  if (destroy.length) await emailSet({ destroy });
  invalidateSources(path, uids);
  return { ok: true };
}

/**
 * imapClient.js#deleteMessages' contract (deleteBehavior/markReadOnDelete,
 * {ok, mode, action} return), with the same gap Graph and EWS have: no 'flag'
 * mode, since JMAP has no in-place \Deleted state. Falls back to the move to
 * Trash, which relocates rather than silently doing nothing.
 */
export async function deleteMessages(path, uids) {
  const acc = currentAccount();
  const settings = store.getOwnerSettings();
  const mode = settings.deleteBehavior;
  if (!uids.length) return { ok: true, mode, action: 'expunged' };

  if (settings.markReadOnDelete) {
    await setFlags(path, uids, { add: ['\\Seen'] }).catch(() => {});
  }

  let action;
  let destination = null;
  let uidMap = null;
  if ((mode === 'trash' || mode === 'flag') && acc.trashFolder && path !== acc.trashFolder) {
    if (mode === 'flag') jlog.debug(`${path}: deleteBehavior 'flag' has no JMAP equivalent — moving to Trash instead`);
    const res = await moveMessages(path, uids, acc.trashFolder);
    action = 'moved';
    destination = acc.trashFolder;
    uidMap = res.uidMap;
  } else {
    await hardDelete(path, uids);
    action = 'expunged';
  }
  return { ok: true, mode, action, destination, uidMap };
}

// ---------- saving & sending raw messages ----------

/**
 * Save a raw message into a folder — drafts (index.js#saveDraft), snoozed
 * copies, anything that used IMAP APPEND. Upload the MIME, then Email/import.
 */
export async function appendMessage(path, raw, flags = []) {
  const mailboxId = await resolveFolderId(path);
  const blobId = await uploadBlob(raw);
  const keywords = {};
  for (const f of flags) { const k = keywordFor(f); if (k) keywords[k] = true; }
  const r = await jone('Email/import', { emails: { e: { blobId, mailboxIds: { [mailboxId]: true }, keywords } } });
  setFailures(r, 'Email/import');
  return { uid: r.created?.e?.id || null };
}

const identityCache = new Map(); // acctKey -> { list, at }
const IDENTITY_TTL_MS = 10 * 60e3;

async function identities() {
  const acc = currentAccount();
  const key = acctKey(acc);
  const hit = identityCache.get(key);
  if (hit && Date.now() - hit.at < IDENTITY_TTL_MS) return hit.list;
  const { list = [] } = await jone('Identity/get', { ids: null });
  identityCache.set(key, { list, at: Date.now() });
  return list;
}

/** The server identity to send as: the exact address, then a wildcard for
 *  its domain, then the account's own address, then whatever comes first.
 *  The server still decides whether the From header is allowed. Exported for
 *  the test suite only. */
export function pickIdentity(list, fromAddress, accountEmail = '') {
  const want = String(fromAddress || '').toLowerCase();
  const domain = want.split('@')[1] || '';
  const by = (pred) => list.find((i) => pred(String(i.email || '').toLowerCase()));
  return (want && by((e) => e === want))
    || (domain && by((e) => e === `*@${domain}`))
    || (accountEmail && by((e) => e === String(accountEmail).toLowerCase()))
    || list[0]
    || null;
}

function headerValue(raw, name) {
  const text = Buffer.from(raw).toString('binary');
  const end = text.search(/\r?\n\r?\n/);
  const head = (end === -1 ? text : text.slice(0, end)).replace(/\r?\n[ \t]+/g, ' ');
  const m = new RegExp(`^${name}:\\s*(.*)$`, 'im').exec(head);
  return m ? m[1].trim() : '';
}

function addressIn(headerText) {
  const m = /<([^<>@\s]+@[^<>\s]+)>/.exec(headerText) || /([^\s<>",;]+@[^\s<>",;]+)/.exec(headerText);
  return m ? m[1] : '';
}

function messageIdOf(raw) {
  const v = headerValue(raw, 'message-id');
  return v ? (/<[^>]+>/.exec(v)?.[0] || v) : null;
}

/**
 * Send a fully composed RFC822 message. One request does all of it:
 *   1. Email/import the MIME into Drafts ($draft, $seen),
 *   2. EmailSubmission/set with an explicit envelope — rcptTo carries Bcc,
 *      which MailComposer leaves out of the headers, so Bcc recipients get the
 *      message without the header ever existing,
 *   3. onSuccessUpdateEmail moves it Drafts → Sent and clears $draft.
 * If the submission is refused, the imported draft copy is destroyed again, so
 * a failed send leaves nothing behind in Sent or Drafts.
 *
 * `saveCopy: false` (read receipts — see smtpClient.js#sendRawMessage) destroys
 * the staged copy once it has gone out instead of filing it in Sent.
 */
export async function sendRaw(raw, { to = [], cc = [], bcc = [] } = {}, { saveCopy = true } = {}) {
  const acc = currentAccount();
  const mime = Buffer.from(raw);
  const fromAddr = addressIn(headerValue(mime, 'from')) || acc.email;
  const rcpt = [...new Set([...to, ...cc, ...bcc].map((a) => String(a?.address || '').trim()).filter(Boolean))];
  if (!rcpt.length) throw Object.assign(new Error('No recipients'), { status: 400 });

  const identity = pickIdentity(await identities(), fromAddr, acc.email);
  if (!identity) throw Object.assign(new Error('This JMAP account has no sending identity on the server.'), { status: 400 });

  const draftsId = await roleFolderId('drafts', acc.draftsFolder);
  const sentId = await roleFolderId('sent', acc.sentFolder);
  if (!draftsId) throw Object.assign(new Error('This account has no Drafts folder to stage the message in.'), { status: 400 });

  const blobId = await uploadBlob(mime);
  const onSuccess = { 'keywords/$draft': null };
  if (sentId && sentId !== draftsId) { onSuccess[`mailboxIds/${draftsId}`] = null; onSuccess[`mailboxIds/${sentId}`] = true; }

  const [imp, sub] = await jcall([
    ['Email/import', { emails: { m: { blobId, mailboxIds: { [draftsId]: true }, keywords: { $draft: true, $seen: true } } } }, 'i'],
    ['EmailSubmission/set', {
      create: {
        s: {
          identityId: identity.id,
          emailId: '#m',
          envelope: { mailFrom: { email: fromAddr }, rcptTo: rcpt.map((email) => ({ email })) },
        },
      },
      ...(saveCopy ? { onSuccessUpdateEmail: { '#s': onSuccess } } : { onSuccessDestroyEmail: ['#s'] }),
    }, 's'],
  ]);
  setFailures(imp.args, 'Email/import');
  const emailId = imp.args.created?.m?.id;
  const failed = sub.args.notCreated?.s;
  if (failed || !sub.args.created?.s) {
    if (emailId) await jone('Email/set', { destroy: [emailId] }).catch(() => {});
    const why = failed?.description || failed?.type || 'the server did not accept the submission';
    throw Object.assign(new Error(`The mail server refused to send this message: ${why}`), { status: 400 });
  }
  jlog.debug(`sent ${emailId} as ${identity.email} to ${rcpt.length} recipient(s)`);
  return { uid: messageIdOf(mime), emailId, accepted: rcpt };
}

// ---------- status, push, vacation, probe ----------

export async function imapStatus() {
  const acc = currentAccount();
  const host = (() => { try { return new URL(sessionUrlFor(acc.jmap?.url)).host; } catch { return acc.jmap?.url || ''; } })();
  try {
    await session(acc, { fresh: true });
    return { connected: true, user: acc.jmap?.user || acc.email, host };
  } catch (e) {
    return { connected: false, error: e.message, host };
  }
}

/** Inbox counts — what idle.js's JmapWatcher compares to tell new mail from a
 *  flag change. */
export async function folderCounts() {
  const id = await roleFolderId('inbox', 'INBOX');
  const { list = [] } = await jone('Mailbox/get', { ids: [id], properties: ['totalEmails', 'unreadEmails'] });
  return { total: Number(list[0]?.totalEmails) || 0, unseen: Number(list[0]?.unreadEmails) || 0 };
}

/**
 * The JMAP push channel (RFC 8620 §7.3): a text/event-stream that sends a
 * `state` event whenever anything in the account changes. Calls `onChange`
 * per event and `onClose(err)` once when the stream ends for any reason.
 * Returns a function that closes it. Must be called inside the account's
 * context (runAsAccount).
 */
export async function openEventStream({ onChange, onClose, pingSeconds = 60 }) {
  const acc = currentAccount();
  const s = await session(acc, { fresh: true });
  if (!s.eventSourceUrl) throw new Error('This JMAP server offers no push channel');
  const url = expandTemplate(s.eventSourceUrl, { types: 'Email,Mailbox', closeafter: 'no', ping: String(pingSeconds) });
  const r = await request(credsOf(acc), 'GET', url, { stream: true });
  if (!r.res) throw httpError(r, 'event source');
  const res = r.res;
  let buf = '';
  let closed = false;
  let lastByte = Date.now();
  // A silent stream is a dead one: the server pings every pingSeconds, so
  // three missed pings means the connection is gone without a FIN.
  const watchdog = setInterval(() => {
    if (Date.now() - lastByte > pingSeconds * 3e3) res.destroy(new Error('push channel went silent'));
  }, pingSeconds * 1e3);
  watchdog.unref?.();
  const finish = (err) => {
    if (closed) return;
    closed = true;
    clearInterval(watchdog);
    onClose?.(err || null);
  };
  res.setEncoding('utf8');
  res.on('data', (chunkText) => {
    lastByte = Date.now();
    buf += chunkText;
    let idx;
    while ((idx = buf.search(/\r?\n\r?\n/)) !== -1) {
      const block = buf.slice(0, idx);
      buf = buf.slice(idx).replace(/^\r?\n\r?\n/, '');
      let event = 'message';
      const data = [];
      for (const line of block.split(/\r?\n/)) {
        if (line.startsWith('event:')) event = line.slice(6).trim();
        else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
      }
      if (event === 'state' && data.length) {
        let payload = null;
        try { payload = JSON.parse(data.join('\n')); } catch { /* ignore a garbled event */ }
        onChange?.(payload);
      }
    }
  });
  res.on('end', () => finish(new Error('push channel closed by the server')));
  res.on('error', (e) => finish(e));
  res.on('close', () => finish(new Error('push channel closed')));
  // Closing goes through the same 'close' event, so onClose still fires once
  // and the watcher waiting on it can finish.
  return () => { res.destroy(); };
}

/** The server's vacation response — read back every time, since it can be
 *  changed in the server's own web interface. */
export async function getOof() {
  const r = await jone('VacationResponse/get', { ids: ['singleton'] });
  const v = r.list?.[0] || {};
  return {
    enabled: !!v.isEnabled,
    start: v.fromDate ? Date.parse(v.fromDate) : null,
    end: v.toDate ? Date.parse(v.toDate) : null,
    subject: v.subject || '',
    message: v.textBody || '',
  };
}

/** Write the form to the server, which then answers mail itself, Hmelj
 *  running or not. Null dates mean "from now" / "until switched off". */
export async function setOof({ enabled, start, end, subject, message }) {
  const r = await jone('VacationResponse/set', {
    update: {
      singleton: {
        isEnabled: !!enabled,
        fromDate: start ? new Date(start).toISOString().replace(/\.\d{3}Z$/, 'Z') : null,
        toDate: end ? new Date(end).toISOString().replace(/\.\d{3}Z$/, 'Z') : null,
        subject: subject || null,
        textBody: message || '',
        htmlBody: null,
      },
    },
  });
  setFailures(r, 'VacationResponse/set');
  return { ok: true };
}

/**
 * The account wizard's probe — standalone, taking bare credentials, because
 * at this point in saveAccount() there is no stored account yet (same shape
 * and reason as ewsClient.js#testConnection). Checks that sending is offered
 * too, and returns the special folders the server actually has, by role.
 */
export async function testConnection(creds) {
  const s = await fetchSession(creds);
  if (!s.capabilities[CAP_SUBMISSION]) {
    throw Object.assign(new Error('This JMAP server does not offer sending (urn:ietf:params:jmap:submission) for this account.'), { status: 400 });
  }
  const r = await request(creds, 'POST', s.apiUrl, {
    body: { using: [CAP_CORE, CAP_MAIL], methodCalls: [['Mailbox/get', { accountId: s.accountId, ids: null, properties: ['id', 'name', 'parentId', 'role'] }, 'm']] },
    headers: { 'Content-Type': 'application/json' },
  });
  if (r.status !== 200) throw httpError(r, 'Mailbox/get');
  const list = jsonOf(r)?.methodResponses?.[0]?.[1]?.list || [];
  const paths = buildFolderPaths(list);
  const byRole = (role) => { const m = list.find((x) => x.role === role); return m ? paths.get(m.id) : ''; };
  return {
    sentFolder: byRole('sent') || 'Sent',
    draftsFolder: byRole('drafts') || 'Drafts',
    trashFolder: byRole('trash') || 'Trash',
    junkFolder: byRole('junk') || '',
    archiveFolder: byRole('archive') || '',
  };
}
