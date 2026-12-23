// Hmelj — the one-click unsubscribe POST itself (RFC 8058).
//
// The only outbound HTTP request in Hmelj whose address comes out of a message,
// so it is made here, by hand, rather than with fetch():
//
// - Redirects are followed one at a time, and every hop goes through
//   isSafePostTarget() again. fetch()'s redirect:'follow' checked only the
//   first address: a sender's public https server could answer 307 to
//   http://127.0.0.1:8080/… and the POST went there, scheme downgrade and all.
// - Every connection checks the addresses the name RESOLVED to (guardedLookup),
//   at the moment it connects. Checking the name first and connecting after
//   would leave DNS free to answer differently the second time.
import https from 'https';
import dns from 'dns';
import { isSafePostTarget, isPrivateIP, ONE_CLICK_BODY } from './unsubscribe.js';

export const MAX_REDIRECTS = 3;

/** Thrown for any address Hmelj will not send to — the route answers 400. */
export class RefusedTarget extends Error {
  constructor(why) { super(`Unsubscribe address refused (${why})`); this.refused = true; }
}

/**
 * A `lookup` for https.request that refuses a name resolving to any private
 * address. ALL of them are checked, not just the one that would be used: a name
 * with one public and one private address is a name somebody pointed inside on
 * purpose. IP literals never come through here (Node skips lookup for them) —
 * isSafePostTarget() has already judged those.
 */
export function guardedLookup(resolve = dns.lookup) {
  return (hostname, options, cb) => {
    if (typeof options === 'function') { cb = options; options = {}; }
    resolve(hostname, { ...options, all: true }, (err, addresses) => {
      if (err) return cb(err);
      const list = Array.isArray(addresses) ? addresses : [];
      if (!list.length || list.some((a) => isPrivateIP(a.address))) {
        return cb(new RefusedTarget(`${hostname} points into a private network`));
      }
      if (options.all) return cb(null, list);
      return cb(null, list[0].address, list[0].family);
    });
  };
}

/** One request, nothing followed. Resolves { status, location }. */
function httpsOnce(url, { method, body, lookup, deadline }) {
  return new Promise((resolve, reject) => {
    const left = deadline - Date.now();
    if (left <= 0) return reject(new Error('Timed out'));
    const req = https.request(url, {
      method,
      lookup,
      agent: false, // no pooled socket from an earlier, differently-resolved request
      timeout: left,
      headers: body
        ? { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(body) }
        : {},
    }, (res) => {
      res.resume(); // the body is not needed, only the status
      resolve({ status: res.statusCode, location: res.headers.location || null });
    });
    req.on('timeout', () => req.destroy(new Error('Timed out')));
    req.on('error', reject);
    req.end(body);
  });
}

/**
 * The one-click POST to `url`, following at most MAX_REDIRECTS redirects, each
 * re-checked. Resolves { status, url } for the response that was not a
 * redirect; rejects with RefusedTarget when any hop is somewhere it must not go.
 *
 * A 303, or a 301/302 after a POST, continues as a GET without the body — what
 * browsers and fetch() do. A 307/308 keeps the POST.
 *
 * `request` is replaceable so the redirect logic can be tested without TLS.
 */
export async function postOneClick(url, { request = httpsOnce, lookup = guardedLookup(), timeoutMs = 15000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  let target = url;
  let method = 'POST';
  for (let hop = 0; ; hop++) {
    if (!isSafePostTarget(target)) throw new RefusedTarget(hop ? 'a redirect pointed somewhere unsafe' : 'not a public https address');
    const body = method === 'POST' ? ONE_CLICK_BODY : undefined;
    const r = await request(target, { method, body, lookup, deadline });
    if (r.status < 300 || r.status >= 400 || r.status === 304) return { status: r.status, url: target };
    if (!r.location) return { status: r.status, url: target };
    if (hop >= MAX_REDIRECTS) throw new RefusedTarget('too many redirects');
    try { target = new URL(r.location, target).href; } catch { throw new RefusedTarget('an unreadable redirect'); }
    if (r.status === 303 || ((r.status === 301 || r.status === 302) && method === 'POST')) method = 'GET';
  }
}
