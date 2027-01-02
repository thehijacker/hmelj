// Tapping a notification opens what it is about (public/sw.js + public/js/app.js).
//
// On a phone it often opened the inbox instead. Two reasons, one on each side:
//
//   - the service worker posts the tap to the window it finds, but a background
//     app is frozen or thrown away and comes back by reloading, so the message
//     reaches nobody. It is now also left in Cache Storage for the page;
//   - a tap that starts the app was given 300 ms. On a slower connection the
//     settings were not there yet and nothing opened, or boot() then put
//     another account on screen. It now waits for boot() itself.
//
// Both real files are run, against stand-ins for the browser's side.
//
//   node test/notification-tap-test.mjs
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const root = path.join(path.dirname(new URL(import.meta.url).pathname), '..');
const read = (f) => fs.readFileSync(path.join(root, 'public', f), 'utf8');

let pass = 0, fail = 0;
const ok = (c, m, e = '') => { if (c) { pass++; console.log('  ✓ ' + m); } else { fail++; console.log('  ✗ ' + m + (e ? ' — ' + e : '')); } };
const eq = (a, b, m) => ok(JSON.stringify(a) === JSON.stringify(b), m, `got ${JSON.stringify(a)}`);
const settle = () => new Promise((r) => setTimeout(r, 30));

/** Cache Storage, shared by the worker and the page like the real one. */
function cacheStorage() {
  const all = new Map();
  return {
    async open(name) {
      if (!all.has(name)) all.set(name, new Map());
      const c = all.get(name);
      return {
        put: async (k, r) => { c.set(k, await r.text()); },
        match: async (k) => (c.has(k) ? new Response(c.get(k)) : undefined),
        delete: async (k) => c.delete(k),
        addAll: async () => {},
      };
    },
    keys: async () => [...all.keys()],
    delete: async (k) => all.delete(k),
  };
}

/** sw.js, with one window open or none. Returns what it did. */
function worker(caches, { windowOpen }) {
  const did = { posted: [], opened: [], focused: 0 };
  const on = {};
  const client = { postMessage: (m) => did.posted.push(m), focus: async () => { did.focused++; } };
  const self = {
    addEventListener: (type, fn) => { on[type] = fn; },
    skipWaiting: async () => {}, registration: {}, location: { origin: 'https://mail.test' },
    clients: {
      matchAll: async () => (windowOpen ? [client] : []),
      openWindow: async (url) => { did.opened.push(url); }, claim: async () => {},
    },
  };
  const ctx = vm.createContext({ self, caches, Response, URL, URLSearchParams, console, navigator: {}, setTimeout, clearTimeout, fetch: async () => new Response('{}') });
  vm.runInContext(read('sw.js'), ctx, { filename: 'sw.js' });
  const fire = async (type, event) => { let wait; on[type]({ ...event, waitUntil: (p) => { wait = p; } }); await wait; };
  did.tap = (data) => fire('notificationclick', { action: '', notification: { data, close() {} } });
  did.activate = () => fire('activate', {});
  return did;
}

/** app.js, stopped inside boot() until `up()`. Records where a tap leads. */
function page(caches, { search = '', hidden = false } = {}) {
  const noop = () => {};
  const el = () => new Proxy({}, {
    get: (t, k) => (k in t ? t[k] : (t[k] = ['style', 'dataset', 'classList'].includes(k) ? el() : noop)),
    set: (t, k, v) => ((t[k] = v), true),
  });
  const on = {}, app = { hidden };
  let up;
  const ctx = {
    console: { ...console, debug: noop, error: noop }, caches, Response,
    setTimeout, clearTimeout, setInterval: noop, clearInterval: noop, queueMicrotask,
    addEventListener: noop, removeEventListener: noop, requestAnimationFrame: noop,
    fetch: () => Promise.reject(new Error('offline in test')),
    location: { pathname: '/', hash: '', href: '/', search, replace: noop },
    navigator: { serviceWorker: { addEventListener: (type, fn) => { on[type] = fn; } }, userAgent: 'test' },
    localStorage: { getItem: () => null, setItem: noop, removeItem: noop },
    focus: noop, EventSource: function () { return new Proxy({}, { get: () => noop }); },
    matchMedia: () => ({ matches: false, addEventListener: noop, addListener: noop }),
    CSS: { escape: (s) => s }, URLSearchParams, URL, Blob: function () {}, Image: function () {},
    // boot() asks for the session first; with none to be had it stops there,
    // which is one of the early exits a tap must not wait on for ever.
    Connection: new Proxy({ session: () => new Promise((r) => { up = () => r(null); }), isOnline: () => true }, { get: (t, k) => t[k] || noop }),
    Offline: new Proxy({ cachedSession: async () => null }, { get: (t, k) => t[k] || noop }),
    Outbox: new Proxy({}, { get: () => noop }),
  };
  ctx.window = ctx; ctx.self = ctx;
  ctx.document = {
    hidden: false, getElementById: () => el(), querySelector: (s) => (s === '#app' ? app : el()), querySelectorAll: () => [],
    createElement: () => el(), addEventListener: (type, fn) => { (on[type] ||= []).push?.(fn); },
    body: el(), documentElement: el(), head: el(), readyState: 'complete',
  };
  vm.createContext(ctx);
  for (const f of ['i18n.js', 'api.js', 'dialog.js', 'app.js']) {
    try { vm.runInContext(read('js/' + f), ctx, { filename: f }); } catch (e) { if (f === 'app.js') throw e; }
  }
  // What app.js's other visibilitychange listeners look at.
  vm.runInContext('state.settings = { keepScreenOn: false };', ctx);
  const went = [];
  ctx.switchAccount = async () => {};
  ctx.openFolder = (f) => { went.push(f); };
  ctx.openMessage = (m) => { went.push([m.account.id, m.folder, m.uid]); };
  return { went, up: () => up(), message: (data) => on.message({ data }), visible: () => on.visibilitychange.forEach((fn) => fn()), tapped: (d) => ctx.onCodexaPushTapped(d) };
}

const MAIL = { accountId: 'acc1', folder: 'INBOX', uid: 42 };

console.log('an open window that hears the message');
{
  const caches = cacheStorage(), sw = worker(caches, { windowOpen: true });
  await sw.tap(MAIL);
  ok(sw.posted.length === 1 && sw.focused === 1 && !sw.opened.length, 'is told and focused, no second one is opened');
  const p = page(caches);
  p.up(); await settle();
  p.went.length = 0;
  const again = worker(caches, { windowOpen: true });
  await again.tap({ ...MAIL, uid: 43 });
  p.message(again.posted[0]); p.visible(); await settle();
  eq(p.went, [['acc1', 'INBOX', 43]], 'opens the mail once, though the tap reaches it twice');
  const reloaded = page(caches);
  reloaded.up(); await settle();
  eq(reloaded.went, [], 'and a reload afterwards does not open it again');
}

console.log('a window that was thrown away in the background');
{
  const caches = cacheStorage(), sw = worker(caches, { windowOpen: true });
  await sw.tap(MAIL); // the message goes to a page that no longer exists
  const p = page(caches);
  await settle();
  eq(p.went, [], 'nothing opens while the app is still starting');
  p.up(); await settle();
  eq(p.went, [['acc1', 'INBOX', 42]], 'then it opens the mail that was tapped');
}
for (const [kind, name] of [['calendar', 'a calendar reminder'], ['followup', 'a follow-up reminder']]) {
  const caches = cacheStorage(), sw = worker(caches, { windowOpen: true });
  await sw.tap({ kind, uid: 'event-1' });
  const p = page(caches);
  p.up(); await settle();
  ok(p.went.length === 1 && typeof p.went[0] === 'string', `the same goes for ${name}`, JSON.stringify(p.went));
}

console.log('no window at all');
{
  const caches = cacheStorage(), sw = worker(caches, { windowOpen: false });
  await sw.tap(MAIL);
  eq(sw.opened, ['/?msgAccount=acc1&msgFolder=INBOX&msgUid=42'], 'one is opened on the mail');
  const p = page(caches, { search: sw.opened[0].slice(1) });
  await new Promise((r) => setTimeout(r, 400));
  eq(p.went, [], 'however long the app takes to start');
  p.up(); await settle();
  eq(p.went, [['acc1', 'INBOX', 42]], 'it opens it once, with the uid as a number');
}

console.log('the rest');
{
  const caches = cacheStorage(), sw = worker(caches, { windowOpen: true });
  await sw.tap(MAIL);
  await sw.activate();
  ok((await caches.keys()).includes('hmelj-pending-tap'), 'an app update does not throw the waiting tap away');
  const login = page(caches, { hidden: true });
  login.up(); await settle();
  eq(login.went, [], 'nothing is opened behind the login page');
}
{
  const caches = cacheStorage();
  await (await caches.open('hmelj-pending-tap')).put('/__pending-tap', new Response(JSON.stringify({ ...MAIL, at: Date.now() - 10 * 60 * 1000, tapId: 'old' })));
  const p = page(caches);
  p.up(); await settle();
  eq(p.went, [], 'a tap from ten minutes ago is forgotten');
}
{
  const p = page(cacheStorage());
  p.tapped(JSON.stringify(MAIL));
  await settle();
  eq(p.went, [], 'the Android app\'s own notifications wait for the start too');
  p.up(); await settle();
  eq(p.went, [['acc1', 'INBOX', 42]], 'and then open the mail');
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
