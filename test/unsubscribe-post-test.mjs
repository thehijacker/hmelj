// The one-click unsubscribe POST: redirects and resolved addresses.
//
//   node test/unsubscribe-post-test.mjs
//
// server/unsubscribePost.js. Reported 2026-12-20: fetch() with
// redirect:'follow' checked only the first address, so a sender's public
// https server could redirect the POST to http://127.0.0.1 or the LAN. Every
// hop is now re-checked, and every name's resolved addresses are checked at
// connect time. No network needed: the redirect logic runs against a fake
// request, and the DNS guard against a fake resolver.
import { postOneClick, guardedLookup, MAX_REDIRECTS } from '../server/unsubscribePost.js';
import { ONE_CLICK_BODY } from '../server/unsubscribe.js';

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  ✓ ' + m); } else { fail++; console.log('  ✗ ' + m); } };
const refused = async (p) => { try { await p; return false; } catch (e) { return !!e.refused; } };

/** A fake server: a map of URL → { status, location }; records every request. */
function fake(routes) {
  const seen = [];
  const request = async (url, { method, body }) => {
    seen.push({ url, method, body });
    return routes[url] || { status: 200 };
  };
  return { seen, request };
}

console.log('redirects are re-checked');
{
  const { seen, request } = fake({ 'https://news.example.com/u': { status: 307, location: 'http://127.0.0.1:8080/admin' } });
  ok(await refused(postOneClick('https://news.example.com/u', { request })), '307 to http://127.0.0.1 is refused');
  ok(seen.length === 1, 'and the internal address is never requested');
}
{
  const { seen, request } = fake({ 'https://news.example.com/u': { status: 308, location: 'https://192.168.1.1/' } });
  ok(await refused(postOneClick('https://news.example.com/u', { request })) && seen.length === 1, 'nor an https address on the LAN');
}
{
  const { seen, request } = fake({ 'https://news.example.com/u': { status: 302, location: 'https://[::ffff:169.254.169.254]/latest' } });
  ok(await refused(postOneClick('https://news.example.com/u', { request })) && seen.length === 1, 'nor cloud metadata behind an IPv4-mapped address');
}
{
  const { seen, request } = fake({
    'https://news.example.com/u': { status: 307, location: '/v2/u' },
    'https://news.example.com/v2/u': { status: 200 },
  });
  const r = await postOneClick('https://news.example.com/u', { request });
  ok(r.status === 200 && r.url === 'https://news.example.com/v2/u', 'a public redirect is followed, relative ones included');
  ok(seen[1].method === 'POST' && seen[1].body === ONE_CLICK_BODY, '307 keeps the POST and its body');
}
{
  const { seen, request } = fake({ 'https://news.example.com/u': { status: 303, location: 'https://news.example.com/done' } });
  await postOneClick('https://news.example.com/u', { request });
  ok(seen[1].method === 'GET' && seen[1].body === undefined, '303 continues as a GET without the body');
}
{
  const routes = {};
  for (let i = 0; i <= MAX_REDIRECTS + 1; i++) routes[`https://news.example.com/${i}`] = { status: 302, location: `/${i + 1}` };
  const { seen, request } = fake(routes);
  ok(await refused(postOneClick('https://news.example.com/0', { request })), `more than ${MAX_REDIRECTS} redirects is refused`);
  ok(seen.length === MAX_REDIRECTS + 1, 'after exactly that many requests');
}
{
  const { request } = fake({ 'https://news.example.com/u': { status: 404 } });
  ok((await postOneClick('https://news.example.com/u', { request })).status === 404, 'a non-2xx is returned for the route to report');
}
ok(await refused(postOneClick('http://news.example.com/u', { request: fake({}).request })), 'a plain-http start is refused before any request');

console.log('\nwhat a name resolves to');
const resolver = (map) => (host, opts, cb) => cb(null, (map[host] || []).map((address) => ({ address, family: address.includes(':') ? 6 : 4 })));
const lookupOf = (map, host, opts = { all: true }) => new Promise((res) => guardedLookup(resolver(map))(host, opts, (err, a) => res({ err, a })));
{
  const map = { 'evil.example.com': ['127.0.0.1'], 'mixed.example.com': ['93.184.216.34', '10.0.0.7'], 'v6.example.com': ['::1'],
    'good.example.com': ['93.184.216.34', '2606:2800:220:1:248:1893:25c8:1946'], 'empty.example.com': [] };
  ok((await lookupOf(map, 'evil.example.com')).err?.refused, 'a public name pointing at 127.0.0.1 is refused');
  ok((await lookupOf(map, 'mixed.example.com')).err?.refused, 'one private address among public ones is enough to refuse');
  ok((await lookupOf(map, 'v6.example.com')).err?.refused, 'so is ::1');
  ok((await lookupOf(map, 'empty.example.com')).err?.refused, 'and a name with no address');
  const good = await lookupOf(map, 'good.example.com');
  ok(!good.err && good.a.length === 2, 'public addresses pass, all of them');
  const single = await lookupOf(map, 'good.example.com', {});
  ok(!single.err && single.a === '93.184.216.34', 'and the single-address form of lookup works too');
}
{
  // The real https request path, with the guard in place: it must stop at the
  // lookup, before any connection is opened.
  const lookup = guardedLookup(resolver({ 'evil.example.com': ['127.0.0.1'] }));
  ok(await refused(postOneClick('https://evil.example.com/u', { lookup, timeoutMs: 3000 })), 'the real request refuses it at connect time');
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
