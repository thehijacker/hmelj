// Hmelj — one-click unsubscribe (RFC 2369's List-Unsubscribe, RFC 8058's
// one-click POST).
//
// A newsletter says how to leave it in a header:
//
//   List-Unsubscribe: <https://host/u/abc>, <mailto:leave@host?subject=unsub>
//   List-Unsubscribe-Post: List-Unsubscribe=One-Click
//
// The second header is the one that makes it ONE click: it promises the URL
// accepts a POST and will unsubscribe on the spot, with no landing page and no
// confirmation form. Without it, an https link is just a link — it may lead to
// a page that asks which lists, or (with some senders) to a page that needs a
// login. So the two are offered differently: a one-click header is sent for
// you, anything else is opened for you to finish.
//
// ── What this deliberately does NOT do ───────────────────────────────────────
// It never unsubscribes automatically, and never on merely opening a message.
// Unsubscribing tells the sender the address is live and read — which for
// genuine mail is fine and for spam is exactly what the sender wants to learn.
// That is a decision for the person reading, so this is always a button, and
// the reading pane says where the request will go before it goes.
//
// No imports, nothing here does I/O: same reasoning as searchQuery.js and
// threading.js, and it is what makes the parsing testable (see
// test/unsubscribe-test.mjs).

/* ── Where a server-side POST must never go ─────────────────────────────────
 *
 * Address RANGES, not a regex over the text: the regex this replaced let
 * 0.0.0.0, [::], [::ffff:127.0.0.1] (IPv4-mapped — the URL parser even
 * rewrites it to [::ffff:7f00:1]), 100.64.0.0/10, fe80::/10 and fc00::/7
 * through. The URL parser already normalises the odd IPv4 spellings (127.1,
 * 0x7f000001, 2130706433 all arrive as 127.0.0.1), so dotted-decimal is the only
 * IPv4 form to read. Anything that LOOKS like an IP but cannot be read is
 * treated as private: failing closed costs one unsubscribe, failing open is
 * the bug. The same test is applied to what a name RESOLVES to, at connect time
 * (unsubscribePost.js), because a public name can point anywhere. */

function parseIPv4(s) {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(s);
  if (!m) return null;
  const o = m.slice(1).map(Number);
  return o.every((n) => n <= 255) ? o : null;
}

function privateIPv4([a, b, c]) {
  return a === 0 || a === 10 || a === 127 || a >= 224 // this network, private, loopback, multicast + reserved
    || (a === 100 && b >= 64 && b <= 127) // carrier-grade NAT
    || (a === 169 && b === 254) // link-local, cloud metadata
    || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168)
    || (a === 192 && b === 0 && (c === 0 || c === 2)) // IETF assignments, documentation
    || (a === 198 && (b === 18 || b === 19)) // benchmarking
    || (a === 198 && b === 51 && c === 100) || (a === 203 && b === 0 && c === 113); // documentation
}

/** Eight 16-bit groups, or null. Accepts '::' and a dotted IPv4 tail. */
function parseIPv6(raw) {
  const s = raw.toLowerCase().split('%')[0];
  const halves = s.split('::');
  if (halves.length > 2) return null;
  const read = (part) => {
    if (!part) return [];
    const out = [];
    const items = part.split(':');
    for (let i = 0; i < items.length; i++) {
      if (i === items.length - 1 && items[i].includes('.')) {
        const v4 = parseIPv4(items[i]);
        if (!v4) return null;
        out.push((v4[0] << 8) | v4[1], (v4[2] << 8) | v4[3]);
      } else if (/^[0-9a-f]{1,4}$/.test(items[i])) out.push(parseInt(items[i], 16));
      else return null;
    }
    return out;
  };
  const head = read(halves[0]);
  const tail = halves.length === 2 ? read(halves[1]) : [];
  if (!head || !tail) return null;
  if (halves.length === 1) return head.length === 8 ? head : null;
  if (head.length + tail.length > 7) return null;
  return [...head, ...Array(8 - head.length - tail.length).fill(0), ...tail];
}

function privateIPv6(g) {
  const v4 = (hi, lo) => privateIPv4([hi >> 8, hi & 255, lo >> 8, lo & 255]);
  const zeros = (n) => g.slice(0, n).every((x) => x === 0);
  if (zeros(8) || (zeros(7) && g[7] === 1)) return true; // :: and ::1
  if (zeros(5) && g[5] === 0xffff) return v4(g[6], g[7]); // ::ffff:a.b.c.d, IPv4-mapped
  if (zeros(6)) return true; // ::a.b.c.d, the deprecated IPv4-compatible form
  if (g[0] === 0x64 && g[1] === 0xff9b) return g[2] !== 0 || v4(g[6], g[7]); // NAT64
  if (g[0] === 0x2002) return v4(g[1], g[2]); // 6to4 carries an IPv4 address
  if (g[0] === 0x2001 && g[1] < 0x200) return true; // 2001::/23 IETF, Teredo included
  if (g[0] === 0x2001 && g[1] === 0xdb8) return true; // documentation
  if (g[0] === 0x100 && zeros(4)) return true; // 100::/64 discard
  return (g[0] & 0xfe00) === 0xfc00 // unique local
    || (g[0] & 0xffc0) === 0xfe80 || (g[0] & 0xffc0) === 0xfec0 // link-local, old site-local
    || (g[0] & 0xff00) === 0xff00; // multicast
}

/** An IP address (no brackets) this server must not be sent to. Not an IP at
 *  all counts as private too — callers ask this about resolved addresses. */
export function isPrivateIP(ip) {
  const s = String(ip || '');
  if (s.includes(':')) {
    const g = parseIPv6(s);
    return !g || privateIPv6(g);
  }
  const v4 = parseIPv4(s);
  return !v4 || privateIPv4(v4);
}

/** A URL hostname (as `new URL().hostname` gives it) that is private on its
 *  face. A name that passes still has to RESOLVE somewhere public. A name with
 *  no dot is refused too: "router" or "nas" is resolved through the server's
 *  own search domain, i.e. inside its network. */
export function isPrivateHost(hostname) {
  const h = String(hostname || '').toLowerCase().replace(/\.$/, '');
  if (!h) return true;
  if (h.startsWith('[')) return h.endsWith(']') ? isPrivateIP(h.slice(1, -1)) : true;
  if (h.includes(':')) return isPrivateIP(h);
  if (/^[\d.]+$/.test(h)) return isPrivateIP(h); // all digits and dots: an address, readable or not
  if (!h.includes('.')) return true;
  return /(^|\.)(localhost|local|internal|lan|home\.arpa)$/.test(h);
}

/**
 * Is this a URL the SERVER may POST to on the user's behalf?
 *
 * The one-click flow is the only thing in Hmelj that makes an outbound HTTP
 * request to an address chosen by a message, so it gets the strictest reading:
 * https only (a plaintext unsubscribe carries an identifying token in the
 * clear), and never a host inside this machine's own network — otherwise a
 * crafted newsletter could use the mail server as a proxy into whatever it can
 * reach. This is the check on the URL as written; unsubscribePost.js repeats
 * it on every redirect and checks what each name resolves to.
 */
export function isSafePostTarget(url) {
  let u;
  try { u = new URL(url); } catch { return false; }
  if (u.protocol !== 'https:') return false;
  if (u.username || u.password) return false;
  return !isPrivateHost(u.hostname);
}

/** `mailto:` target split into what actually has to be sent. */
export function parseMailto(value) {
  let u;
  try { u = new URL(value); } catch { return null; }
  if (u.protocol !== 'mailto:') return null;
  const to = decodeURIComponent(u.pathname || '').trim();
  if (!to || !to.includes('@')) return null;
  const q = u.searchParams;
  // Senders overwhelmingly want a specific subject or body — some mailing-list
  // managers key the unsubscribe entirely off one of them.
  return { to, subject: q.get('subject') || 'unsubscribe', body: q.get('body') || 'unsubscribe' };
}

/**
 * The raw value of one header, straight out of mailparser's `headerLines`.
 *
 * NOT `parsed.headers.get('list-unsubscribe')` — that key does not exist.
 * mailparser folds every `List-*` header into a single `list` object
 * (`{ unsubscribe: { url, mail }, 'unsubscribe-post': { name } }`), so reading
 * it by name silently returns undefined and the whole feature does nothing.
 * That is exactly how the read-receipt banner shipped broken too: assuming
 * mailparser's shape instead of checking it.
 *
 * The raw line is the better source anyway. mailparser's `list.unsubscribe`
 * drops the mailto's query string, and some list managers unsubscribe you only
 * if the mail carries the exact `?subject=` they asked for.
 *
 * Folding is undone here (a continuation line begins with whitespace), and
 * repeated headers are joined — both are legal and both occur.
 */
export function rawHeaderValue(headerLines, name) {
  const want = String(name).toLowerCase();
  return (headerLines || [])
    .filter((l) => String(l.key).toLowerCase() === want)
    .map((l) => String(l.line).slice(String(l.line).indexOf(':') + 1).replace(/\r?\n\s+/g, ' ').trim())
    .filter(Boolean)
    .join(', ');
}

/**
 * What a message offers as ways to unsubscribe.
 *
 * Returns null when there is nothing usable — no header, or a header naming
 * only schemes this refuses to touch. Anything that isn't https/http/mailto is
 * dropped without comment: `javascript:` and `data:` in a header from a
 * stranger have exactly one purpose.
 */
export function parseListUnsubscribe(header, postHeader) {
  const raw = typeof header === 'string' ? header : (header?.text || '');
  if (!raw) return null;
  const targets = [...raw.matchAll(/<([^>]+)>/g)].map((m) => m[1].trim());
  // A sender that forgot the angle brackets still meant a URL.
  if (!targets.length && /^\s*(https?|mailto):/i.test(raw)) targets.push(raw.trim());

  let http = null, mailto = null;
  for (const t of targets) {
    if (/^https?:/i.test(t) && !http) http = t;
    // Validated, not just recognised: `mailto:` followed by something that
    // isn't an address is not a way to unsubscribe, and offering a button that
    // can only fail is worse than offering none.
    else if (/^mailto:/i.test(t) && !mailto && parseMailto(t)) mailto = t;
  }
  if (!http && !mailto) return null;

  // RFC 8058: the POST is only allowed — and only meaningful — when the sender
  // says so in this exact form.
  const postRaw = typeof postHeader === 'string' ? postHeader : (postHeader?.text || '');
  const oneClick = /List-Unsubscribe\s*=\s*One-Click/i.test(postRaw || '') && !!http && isSafePostTarget(http);

  // 'post' — sent for you, RFC 8058 one-click.
  // 'mail' — an unsubscribe mail sent for you.
  // 'open' — a page opened for you to finish yourself.
  //
  // In that order of preference, which is also what Gmail does. A mailto is
  // preferred over an ordinary link because it finishes without leaving the
  // app and without the user having to do anything else — a plain https
  // unsubscribe link is as likely to be a preferences page behind a login as
  // it is to be a one-step confirmation. The one-click POST beats both: the
  // sender has explicitly promised it needs nothing more.
  const method = oneClick ? 'post' : (mailto ? 'mail' : 'open');
  let host = '';
  if (http) { try { host = new URL(http).hostname; } catch { /* keep '' */ } }
  return {
    http,
    mailto,
    oneClick,
    method,
    // Where the request will actually go, for the reading pane to say out loud
    // BEFORE anything is sent — the address for a mail, the host for the other
    // two. Naming the mailto while POSTing somewhere else would be a lie.
    label: method === 'mail' ? (parseMailto(mailto)?.to || '') : host,
  };
}

/** The body RFC 8058 requires; a bare constant, but the spec is exact about it. */
export const ONE_CLICK_BODY = 'List-Unsubscribe=One-Click';

// ── The fallback: the link at the bottom of the message ──────────────────────
//
// Plenty of real newsletters publish no List-Unsubscribe header at all and put
// the only way out in the footer — measured on a live mailbox, one sender had
// 305 messages and not one header, while another carried it on 9 of 23
// campaigns. Refusing to help there would make the button look broken on
// exactly the mail people most want rid of.
//
// This is a GUESS, and treated as one: a body link is only ever OPENED in the
// browser, never POSTed to and never mailed. The worst case is a page that
// turns out to be "manage preferences", which is a page the user asked to see.

const LINK_TEXT = /\b(unsubscribe|unsubscribing|opt[-\s]?out|odjav\w*|odhlásit|abmelden|abbestellen|se\s+d[ée]sabonner|d[ée]sabonnement|cancella(re)?\s+iscrizione|disiscriv\w*|darse\s+de\s+baja)\b/i;
const LINK_HREF = /(unsubscribe|unsub|opt[-_]?out|odjava|odjavi|abmeld|desabon|d%C3%A9sabon)/i;

/**
 * The most likely "unsubscribe" link in a message body.
 *
 * Scored rather than first-match: link TEXT saying it is worth more than a URL
 * merely containing the word, since tracking URLs are full of stray words. Ties
 * go to the last one in the document — an unsubscribe link lives in the footer,
 * under everything else.
 *
 * `anchors` is [{ href, text }]; the caller does the parsing (server/index.js
 * already has the message's HTML parsed at that point).
 */
export function pickUnsubscribeAnchor(anchors) {
  let best = null, bestScore = 0;
  for (const a of anchors || []) {
    const href = String(a.href || '').trim();
    if (!/^https?:\/\//i.test(href)) continue; // a body link is only ever opened; nothing else is a link
    const text = String(a.text || '').replace(/\s+/g, ' ').trim();
    let score = 0;
    if (LINK_TEXT.test(text)) score = 2;
    else if (LINK_HREF.test(href)) score = 1;
    // >= so a later candidate of equal score wins: the footer, not the header.
    if (score && score >= bestScore) { best = href; bestScore = score; }
  }
  if (!best) return null;
  let host = '';
  try { host = new URL(best).hostname; } catch { return null; }
  return {
    http: best,
    mailto: null,
    oneClick: false,
    method: 'open',
    label: host,
    // What separates this from a header: the sender did not say this is how to
    // leave, we worked it out. The reading pane says so.
    source: 'body',
  };
}
