// JMAP session URLs, redirects and ALLOWED_MAIL_HOSTS (GHSA-rc78-49x7-r5jx).
//
// The account form's server address is checked against ALLOWED_MAIL_HOSTS, but
// the session resource then names apiUrl/downloadUrl/uploadUrl/eventSourceUrl,
// and every later request sends the mailbox credentials there; a redirect is
// likewise the server choosing where Hmelj connects. Pinned, end to end through
// the connection test, with ALLOWED_MAIL_HOSTS=127.0.0.1,localhost:
//  - session URLs on the session's own host (any port) or on a listed host work
//  - a session URL on any other host, or with a placeholder in its host part,
//    is refused with a 400 before a single request goes there
//  - a redirect to the same host or a listed host is followed (to another
//    origin without the password, so the mock answers 401 there)
//  - a redirect to any other host is refused with a 400, before connecting
//
// Hosts outside the list are names under .test (RFC 2606): a refusal must name
// them, while a DNS error would mean Hmelj had already tried to connect.
//
//   node test/jmap-session-hosts-test.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { startMockJmap } from './mock-jmap-server.js';

let pass = 0, fail = 0;
const ok = (c, m, e = '') => { if (c) { pass++; console.log('  ✓ ' + m); } else { fail++; console.log('  ✗ ' + m + (e ? ' — ' + e : '')); } };

// The mock reads this object on every session request, so each case below can
// point the session somewhere else.
const sessionOverride = {};
const mock = startMockJmap({ user: 'me@example.com', pass: 'secret', sessionOverride });
const base = await mock.start(); // http://127.0.0.1:<port>
const port = new URL(base).port;

// A server on the same host, another port, that only redirects: to wherever
// `redirectTo` says, keeping the path.
let redirectTo = '';
const redirector = http.createServer((req, res) => { res.writeHead(307, { Location: redirectTo + req.url }); res.end(); });
await new Promise((r) => redirector.listen(0, '127.0.0.1', r));
const redirectorBase = `http://127.0.0.1:${redirector.address().port}`;

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hmelj-jmaphosts-'));
Object.assign(process.env, { DATA_DIR: dir, CACHE_DIR: dir, CACHE_ENABLED: 'false', LOG: 'error', ALLOWED_MAIL_HOSTS: '127.0.0.1,localhost' });
const session = await import(new URL('../server/session.js', import.meta.url).href);
const accounts = await import(new URL('../server/accounts.js', import.meta.url).href);
const user = session.createUser('tester', 'local-pw');

/** The connection test against `url`, with the session URLs `override` names:
 *  null when it succeeds, else the error. */
async function connect(url, override = {}) {
  for (const k of Object.keys(sessionOverride)) delete sessionOverride[k];
  Object.assign(sessionOverride, override);
  return session.runAsUser(user, () => accounts.testConnection({ type: 'jmap', email: 'me@example.com', jmap: { url, user: 'me@example.com', pass: 'secret' } }))
    .then(() => null, (e) => e);
}
// The redirect target answered, and without the password (request() keeps it
// on the first origin): the mock's 401, not a host refusal or a network error.
const followedWithoutPassword = (err) => !!err && /rejected these credentials/.test(err.message);
const refused = (err, host) => !!err && err.status === 400 && /does not allow/.test(err.message) && err.message.includes(host);

console.log('session URLs');
let err = await connect(base);
ok(!err, 'relative session URLs work', err?.message);
err = await connect(base, { apiUrl: `http://localhost:${port}/jmap/api` });
ok(!err, 'apiUrl on another host that the list allows works', err?.message);
err = await connect(base, { eventSourceUrl: 'http://127.0.0.1:1/jmap/eventsource/?types={types}' });
ok(!err, 'a URL on the session\'s own host passes, whatever its port', err?.message);
err = await connect(base, { apiUrl: 'http://evil.test/jmap/api' });
ok(refused(err, 'apiUrl → evil.test'), 'apiUrl on a host outside the list is refused as a 400 naming field and host', err?.message);
err = await connect(base, { downloadUrl: 'http://cdn.evil.test/download/{accountId}/{blobId}/{name}?accept={type}' });
ok(refused(err, 'downloadUrl → cdn.evil.test'), 'so is a templated downloadUrl', err?.message);
err = await connect(base, { uploadUrl: 'http://{host}/upload/{accountId}/' });
ok(refused(err, 'uploadUrl'), 'a placeholder in the host part is refused', err?.message);

console.log('\nredirects');
// After a redirect the session's relative URLs would resolve against the
// redirector, so these sessions name the mock absolutely.
const absolute = (b) => ({ apiUrl: `${b}/jmap/api`, downloadUrl: `${b}/jmap/download/{accountId}/{blobId}/{name}?accept={type}`, uploadUrl: `${b}/jmap/upload/{accountId}/`, eventSourceUrl: `${b}/jmap/eventsource/` });
redirectTo = base;
err = await connect(redirectorBase, absolute(base));
ok(followedWithoutPassword(err), 'a redirect to the same host (another port) is followed, without the password', err?.message);
redirectTo = `http://localhost:${port}`;
err = await connect(redirectorBase, absolute(base));
ok(followedWithoutPassword(err), 'a redirect to a host the list allows is followed, without the password', err?.message);
redirectTo = 'http://evil.test';
err = await connect(redirectorBase, absolute(base));
ok(refused(err, 'evil.test'), 'a redirect to a host outside the list is refused as a 400, before connecting', err?.message);

mock.close();
redirector.close();
fs.rmSync(dir, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
