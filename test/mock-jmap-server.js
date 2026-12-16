// Hmelj — a stand-in JMAP server (RFC 8620/8621), so server/jmapClient.js can
// be exercised end to end without a real Stalwart (and without network).
//
// It implements the subset jmapClient.js uses, and is strict where a real
// server is and a careless client would not notice:
//
//   - every request needs the Basic credential it was started with
//   - /.well-known/jmap is a 307 redirect to the session, as on Stalwart
//   - Email/get answers through a back-reference (#ids) the way JMAP defines it
//   - an email is ONE object with a set of mailboxIds — a "copy" adds a
//     mailbox, a "move" edits the set, and the id never changes
//   - EmailSubmission/set resolves '#creationId' references across methods and
//     applies onSuccessUpdateEmail / onSuccessDestroyEmail only on success
//
// Knobs (on the returned `state`):
//   rejectSubmission — the next EmailSubmission/set create fails (forbiddenFrom)
//   submissions      — every accepted submission: {identityId, envelope, mime}
//   pushState()      — send a `state` event to every open event-source stream
//   vacation         — the stored VacationResponse
import http from 'http';
import crypto from 'crypto';

const ACCOUNT = 'acc1';

function rfc822({ from = 'Ana <ana@example.com>', to = 'me@example.com', subject, date, body = 'Hello.', messageId }) {
  return Buffer.from([
    `From: ${from}`, `To: ${to}`, `Subject: ${subject}`, `Date: ${new Date(date).toUTCString()}`,
    `Message-ID: <${messageId}>`, 'MIME-Version: 1.0', 'Content-Type: text/plain; charset=utf-8', '', body, '',
  ].join('\r\n'));
}

function headerOf(raw, name) {
  const text = raw.toString('binary');
  const end = text.search(/\r?\n\r?\n/);
  const m = new RegExp(`^${name}:\\s*(.*)$`, 'im').exec(end === -1 ? text : text.slice(0, end));
  return m ? m[1].trim() : '';
}

function parseAddr(v) {
  const m = /^(?:"?([^"<]*?)"?\s*)?<([^>]+)>$/.exec(v.trim());
  return m ? { name: (m[1] || '').trim() || null, email: m[2] } : { name: null, email: v.trim() };
}

export function startMockJmap({ user = 'me@example.com', pass = 'secret', sessionOverride = {} } = {}) {
  const mailboxes = new Map([
    ['mb-inbox', { id: 'mb-inbox', name: 'Inbox', parentId: null, role: 'inbox', sortOrder: 1, isSubscribed: true }],
    ['mb-biblos', { id: 'mb-biblos', name: 'Biblos', parentId: 'mb-inbox', role: null, sortOrder: 2, isSubscribed: true }],
    ['mb-sent', { id: 'mb-sent', name: 'Sent Items', parentId: null, role: 'sent', sortOrder: 3, isSubscribed: true }],
    ['mb-drafts', { id: 'mb-drafts', name: 'Drafts', parentId: null, role: 'drafts', sortOrder: 4, isSubscribed: true }],
    ['mb-trash', { id: 'mb-trash', name: 'Deleted Items', parentId: null, role: 'trash', sortOrder: 5, isSubscribed: true }],
    ['mb-junk', { id: 'mb-junk', name: 'Junk Mail', parentId: null, role: 'junk', sortOrder: 6, isSubscribed: true }],
  ]);
  const blobs = new Map();
  const emails = new Map();
  let seq = 0;
  const newId = (p) => `${p}${(++seq).toString(36)}`;

  function addEmail(raw, mailboxIds, keywords = {}, receivedAt = new Date().toISOString(), threadId = null) {
    const blobId = newId('blob-');
    blobs.set(blobId, raw);
    const id = newId('e-');
    const from = headerOf(raw, 'from');
    const to = headerOf(raw, 'to');
    const msgId = headerOf(raw, 'message-id').replace(/[<>]/g, '');
    const date = headerOf(raw, 'date');
    emails.set(id, {
      id, blobId, threadId: threadId || newId('t-'), mailboxIds: { ...mailboxIds }, keywords: { ...keywords },
      size: raw.length, receivedAt, sentAt: date ? new Date(date).toISOString() : null,
      subject: headerOf(raw, 'subject'), from: from ? [parseAddr(from)] : [], to: to ? to.split(',').map(parseAddr) : [],
      messageId: msgId ? [msgId] : [], hasAttachment: false, attachments: [],
    });
    return id;
  }

  // Three inbox messages, newest first by receivedAt: m3, m2, m1.
  const t0 = Date.now();
  const seed = (n, subject, minutesAgo, keywords, thread) => addEmail(
    rfc822({ subject, date: t0 - minutesAgo * 60e3, messageId: `m${n}@example.com` }),
    { 'mb-inbox': true }, keywords, new Date(t0 - minutesAgo * 60e3).toISOString(), thread);
  const ids = {
    m1: seed(1, 'Invoice for March', 30, { $seen: true }, 't-shared'),
    m2: seed(2, 'Re: Invoice for March', 20, { $seen: true, $answered: true }, 't-shared'),
    m3: seed(3, 'Lunch tomorrow?', 10, {}),
  };

  const identities = [
    { id: 'id-me', name: 'Me', email: user },
    { id: 'id-wild', name: 'Anything', email: '*@example.org' },
  ];
  const state = {
    rejectSubmission: false, submissions: [], requests: [], ids, emails, mailboxes, blobs, streams: new Set(),
    vacation: { id: 'singleton', isEnabled: false, fromDate: null, toDate: null, subject: null, textBody: null, htmlBody: null },
    pushState() { for (const res of state.streams) res.write(`event: state\ndata: ${JSON.stringify({ '@type': 'StateChange', changed: { [ACCOUNT]: { Email: newId('s-') } } })}\n\n`); },
  };

  const pick = (obj, props) => (props ? Object.fromEntries(props.filter((p) => p in obj).map((p) => [p, obj[p]])) : { ...obj });

  function matches(e, f) {
    if (!f) return true;
    if (f.operator) {
      const r = f.conditions.map((c) => matches(e, c));
      return f.operator === 'AND' ? r.every(Boolean) : f.operator === 'OR' ? r.some(Boolean) : !r.some(Boolean);
    }
    if (f.inMailbox && !e.mailboxIds[f.inMailbox]) return false;
    if (f.notKeyword && e.keywords[f.notKeyword]) return false;
    if (f.hasKeyword && !e.keywords[f.hasKeyword]) return false;
    if (f.before && !(e.receivedAt < f.before)) return false;
    const has = (hay, needle) => String(hay || '').toLowerCase().includes(String(needle).toLowerCase());
    if (f.subject && !has(e.subject, f.subject)) return false;
    if (f.from && !e.from.some((a) => has(`${a.name} ${a.email}`, f.from))) return false;
    if (f.to && !e.to.some((a) => has(`${a.name} ${a.email}`, f.to))) return false;
    if (f.text && !has(`${e.subject} ${blobs.get(e.blobId)}`, f.text)) return false;
    if (f.body && !has(blobs.get(e.blobId), f.body)) return false;
    return true;
  }

  function applyPatch(e, patch) {
    for (const [k, v] of Object.entries(patch)) {
      const [root, key] = k.split('/');
      if (root === 'keywords' || root === 'mailboxIds') {
        if (v === null) delete e[root][key]; else e[root][key] = true;
      } else if (k === 'mailboxIds' || k === 'keywords') e[k] = { ...v };
    }
  }

  const created = new Map(); // '#creationId' -> real id, across one request

  const methods = {
    'Mailbox/get': (a) => ({ accountId: ACCOUNT, list: [...mailboxes.values()].filter((m) => !a.ids || a.ids.includes(m.id)).map((m) => {
      const inIt = [...emails.values()].filter((e) => e.mailboxIds[m.id]);
      return pick({ ...m, totalEmails: inIt.length, unreadEmails: inIt.filter((e) => !e.keywords.$seen).length }, a.properties);
    }), notFound: [] }),
    'Mailbox/set': (a) => {
      const out = { accountId: ACCOUNT, created: {}, updated: {}, destroyed: [] };
      for (const [cid, m] of Object.entries(a.create || {})) { const id = newId('mb-'); mailboxes.set(id, { id, sortOrder: 9, isSubscribed: true, role: null, ...m }); out.created[cid] = { id }; }
      for (const [id, p] of Object.entries(a.update || {})) { Object.assign(mailboxes.get(id), p); out.updated[id] = null; }
      for (const id of a.destroy || []) {
        for (const e of emails.values()) delete e.mailboxIds[id];
        mailboxes.delete(id); out.destroyed.push(id);
      }
      return out;
    },
    'Email/query': (a) => {
      let list = [...emails.values()].filter((e) => Object.keys(e.mailboxIds).length && matches(e, a.filter));
      list.sort((x, y) => (x.receivedAt < y.receivedAt ? 1 : -1));
      const pos = a.position || 0;
      return { accountId: ACCOUNT, ids: list.slice(pos, pos + (a.limit || 50)).map((e) => e.id), position: pos, ...(a.calculateTotal ? { total: list.length } : {}) };
    },
    'Email/get': (a) => {
      const want = a.ids || [];
      const found = want.filter((id) => emails.has(id));
      return { accountId: ACCOUNT, list: found.map((id) => pick(emails.get(id), a.properties)), notFound: want.filter((id) => !emails.has(id)) };
    },
    'Email/set': (a) => {
      const out = { accountId: ACCOUNT, updated: {}, destroyed: [], notUpdated: {}, notDestroyed: {} };
      for (const [id, patch] of Object.entries(a.update || {})) {
        const e = emails.get(id);
        if (!e) { out.notUpdated[id] = { type: 'notFound' }; continue; }
        applyPatch(e, patch); out.updated[id] = null;
      }
      for (const id of a.destroy || []) {
        if (emails.delete(id)) out.destroyed.push(id); else out.notDestroyed[id] = { type: 'notFound' };
      }
      return out;
    },
    'Email/import': (a) => {
      const out = { accountId: ACCOUNT, created: {}, notCreated: {} };
      for (const [cid, imp] of Object.entries(a.emails || {})) {
        const raw = blobs.get(imp.blobId);
        if (!raw) { out.notCreated[cid] = { type: 'blobNotFound' }; continue; }
        const id = addEmail(raw, imp.mailboxIds, imp.keywords);
        created.set(`#${cid}`, id);
        out.created[cid] = { id, blobId: emails.get(id).blobId, threadId: emails.get(id).threadId, size: raw.length };
      }
      return out;
    },
    'Identity/get': () => ({ accountId: ACCOUNT, list: identities, notFound: [] }),
    'EmailSubmission/set': (a) => {
      const out = { accountId: ACCOUNT, created: {}, notCreated: {} };
      for (const [cid, sub] of Object.entries(a.create || {})) {
        const emailId = created.get(sub.emailId) || sub.emailId;
        if (state.rejectSubmission) {
          state.rejectSubmission = false;
          out.notCreated[cid] = { type: 'forbiddenFrom', description: 'Sender address not allowed' };
          continue;
        }
        const e = emails.get(emailId);
        state.submissions.push({ identityId: sub.identityId, envelope: sub.envelope, mime: blobs.get(e.blobId).toString() });
        out.created[cid] = { id: newId('sub-') };
        const upd = a.onSuccessUpdateEmail?.[`#${cid}`];
        if (upd) applyPatch(e, upd);
        if ((a.onSuccessDestroyEmail || []).includes(`#${cid}`)) emails.delete(emailId);
      }
      return out;
    },
    'VacationResponse/get': () => ({ accountId: ACCOUNT, list: [{ ...state.vacation }], notFound: [] }),
    'VacationResponse/set': (a) => { Object.assign(state.vacation, a.update?.singleton || {}); return { accountId: ACCOUNT, updated: { singleton: null } }; },
  };

  function resolveRefs(args, results) {
    const out = {};
    for (const [k, v] of Object.entries(args)) {
      if (k.startsWith('#')) {
        const r = results.find((x) => x[2] === v.resultOf);
        out[k.slice(1)] = v.path === '/ids' ? r[1].ids : undefined;
      } else out[k] = v;
    }
    return out;
  }

  const expectedAuth = 'Basic ' + Buffer.from(`${user}:${pass}`).toString('base64');
  let base = '';

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, base);
    state.requests.push(`${req.method} ${url.pathname}`);
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      if (url.pathname === '/.well-known/jmap') { res.writeHead(307, { Location: '/jmap/session' }); res.end(); return; }
      if (req.headers.authorization !== expectedAuth) { res.writeHead(401, { 'Content-Type': 'application/problem+json' }); res.end(JSON.stringify({ type: 'about:blank', detail: 'Invalid credentials' })); return; }
      const json = (obj) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
      if (url.pathname === '/jmap/session') {
        json({
          capabilities: {
            'urn:ietf:params:jmap:core': { maxObjectsInGet: 2, maxObjectsInSet: 2, maxCallsInRequest: 16, maxSizeUpload: 50e6 },
            'urn:ietf:params:jmap:mail': {}, 'urn:ietf:params:jmap:submission': {}, 'urn:ietf:params:jmap:vacationresponse': {},
          },
          accounts: { [ACCOUNT]: { name: user, isPersonal: true, accountCapabilities: {} } },
          primaryAccounts: { 'urn:ietf:params:jmap:mail': ACCOUNT },
          username: user,
          apiUrl: '/jmap/api',
          downloadUrl: '/jmap/download/{accountId}/{blobId}/{name}?accept={type}',
          uploadUrl: '/jmap/upload/{accountId}/',
          eventSourceUrl: '/jmap/eventsource/?types={types}&closeafter={closeafter}&ping={ping}',
          state: 's0',
          // a test can point the session's URLs elsewhere (jmap-session-hosts-test)
          ...sessionOverride,
        });
        return;
      }
      if (url.pathname === '/jmap/api') {
        const { methodCalls } = JSON.parse(body.toString());
        created.clear();
        const results = [];
        for (const [name, args, id] of methodCalls) {
          const fn = methods[name];
          if (!fn) { results.push(['error', { type: 'unknownMethod' }, id]); continue; }
          results.push([name, fn(resolveRefs(args, results)), id]);
        }
        json({ methodResponses: results, sessionState: 's0' });
        return;
      }
      const dl = /^\/jmap\/download\/[^/]+\/([^/]+)\//.exec(url.pathname);
      if (dl) {
        const raw = blobs.get(decodeURIComponent(dl[1]));
        if (!raw) { res.writeHead(404); res.end(); return; }
        res.writeHead(200, { 'Content-Type': 'message/rfc822' }); res.end(raw); return;
      }
      if (url.pathname.startsWith('/jmap/upload/')) {
        const blobId = `blob-up-${crypto.randomBytes(4).toString('hex')}`;
        blobs.set(blobId, body);
        res.writeHead(201, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ accountId: ACCOUNT, blobId, type: req.headers['content-type'], size: body.length }));
        return;
      }
      if (url.pathname === '/jmap/eventsource/') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
        res.write(': connected\n\n');
        state.streams.add(res);
        // res, not req: a request's 'close' fires once its (empty) body is read.
        res.on('close', () => state.streams.delete(res));
        return;
      }
      res.writeHead(404); res.end();
    });
  });

  return {
    state,
    async start() {
      await new Promise((r) => server.listen(0, '127.0.0.1', r));
      base = `http://127.0.0.1:${server.address().port}`;
      return base;
    },
    close() { for (const s of state.streams) s.destroy(); server.closeAllConnections?.(); server.close(); },
  };
}
