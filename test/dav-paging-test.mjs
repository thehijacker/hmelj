// sync-collection paging (server/dav/sync.js), over HTTP against the mock server.
//
// Google answers a sync-collection in pages of about 250 items and marks a cut
// with "507 Insufficient Storage" on the collection itself (RFC 6578 §3.6).
// Reading only the first page — and trusting it as the whole collection — left
// big calendars and address books silently holding their first 250 items, and
// the matching ctag kept every later poll from asking for the rest.
//
// The address book is used for most of this because its store is the simplest
// to look into; calendars go through the same syncCollection, and the last
// group checks one end to end.
//
//   node test/dav-paging-test.mjs
import fs from 'fs';
import os from 'os';
import path from 'path';

// Before ANY import that reaches config.js — see contact-sync-test.mjs.
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'hmelj-dav-paging-'));
process.env.DATA_DIR = TMP;
process.env.CACHE_DIR = TMP;
process.env.HMELJ_SECRET = 'test-secret-not-a-real-one';
process.env.LOG = process.env.LOG || 'error';

const { startMockDav } = await import('./mock-dav-server.js');
const sources = await import('../server/contactSources.js');
const contacts = await import('../server/contactsSync/index.js');
const calendarStore = await import('../server/calendarStore.js');
const calendars = await import('../server/calendar/index.js');
const cache = await import('../server/cache.js');
const { runAsUser, userKey } = await import('../server/session.js');

let pass = 0, fail = 0;
const ok = (c, m, e = '') => { if (c) { pass++; console.log('  ✓ ' + m); } else { fail++; console.log('  ✗ ' + m + (e ? ' — ' + e : '')); } };

const USER = { id: 'u1', username: 'tester' };
const uKey = userKey(USER.username);
const as = (fn) => runAsUser(USER, fn);

const mock = await startMockDav(3900 + (process.pid % 90));
const BOOK = '/dav/books/default/';
const CAL = '/dav/cals/work/';
const card = (n) => `BEGIN:VCARD\r\nVERSION:3.0\r\nUID:p${n}\r\nFN:Person ${n}\r\nEMAIL:p${n}@example.com\r\nEND:VCARD\r\n`;
const event = (n) => `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//t//EN\r\nBEGIN:VEVENT\r\nUID:ev${n}\r\nSUMMARY:Event ${n}\r\nDTSTART:20260901T070000Z\r\nDURATION:PT1H\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n`;
const reports = () => mock.state.requests.filter((r) => r.method === 'REPORT').length;

try {
  const { items } = mock.state;
  for (const href of [...items.keys()]) items.delete(href);
  for (let n = 0; n < 620; n++) {
    items.set(`${BOOK}p${n}.vcf`, { etag: `"p${n}-1"`, data: card(n) });
    items.set(`${CAL}ev${n}.ics`, { etag: `"ev${n}-1"`, data: event(n) });
  }
  mock.state.pageSize = 250;

  const login = { url: mock.url, username: mock.username, password: mock.password, direction: 'two-way' };
  let src = as(() => sources.saveSource({ kind: 'carddav', label: 'Book', ...login }));
  const found = await as(() => contacts.discoverFor(uKey, sources.rawSourceFor(uKey, src.id)));
  src = as(() => sources.saveSource({
    ...src, homeUrl: found.homeUrl,
    books: found.collections.map((c) => ({ ...c, enabled: c.displayName === 'Personal contacts' })),
  }, src.id));
  const bookId = src.books.find((b) => b.enabled).id;
  const held = () => Object.keys(sources.readBookFor(uKey, src.id, bookId).cards || {});
  const book = () => sources.rawSourceFor(uKey, src.id).books.find((b) => b.id === bookId);
  const sync = async () => (await as(() => contacts.syncSourceFor(uKey, src.id))).books[0];

  console.log('a first sync follows every page');
  let r = await sync();
  ok(held().length === 620, 'all 620 contacts, not just the first page', `${held().length} held`);
  ok(!held().includes(BOOK), 'the "there is more" marker is not taken for a contact');
  let before = reports();
  r = await sync();
  ok(r.unchanged && reports() === before, 'and a quiet poll afterwards asks for no listing at all');

  console.log('a delta can be paged too');
  for (let n = 0; n < 300; n++) mock.mutate(`${BOOK}p${n}.vcf`, card(n).replace('Person', 'Renamed'));
  mock.remove(`${BOOK}p600.vcf`); // the last change, so it is announced on page 2
  r = await sync();
  ok(r.updated === 300, 'changes on both pages are applied', JSON.stringify(r));
  ok(r.removed === 1 && !held().includes(`${BOOK}p600.vcf`), 'and so is a deletion announced on the second');
  ok(held().length === 619, 'and nothing else is touched', `${held().length} held`);

  console.log('a book synced before paging is repaired by itself');
  {
    // What an earlier version left: one page of contacts, an unmarked token,
    // and the ctag that makes every poll say "unchanged".
    const stored = sources.readBookFor(uKey, src.id, bookId);
    sources.writeBookFor(uKey, src.id, bookId, { ...stored, cards: Object.fromEntries(Object.entries(stored.cards).slice(0, 250)) });
    sources.updateSyncStateFor(uKey, src.id, bookId, { ctag: mock.state.ctag[BOOK], syncToken: 'first;at=250' });
  }
  ok(held().length === 250, 'starting from 250');
  r = await sync();
  ok(held().length === 619 && r.added === 369, 'the missing ones arrive on the next poll', JSON.stringify(r));
  before = reports();
  r = await sync();
  ok(r.unchanged && reports() === before, 'once — the poll after that is quiet again');

  console.log('a server that cuts the answer and gives no way to continue');
  mock.state.stuckPage = true;
  sources.updateSyncStateFor(uKey, src.id, bookId, { ctag: '', syncToken: '' });
  r = await sync();
  ok(held().length === 619 && r.removed === 0, 'deletes nothing: one page is not the whole book', `${held().length} held, ${JSON.stringify(r)}`);
  mock.state.stuckPage = false;

  console.log('a download that fails during a full read');
  sources.updateSyncStateFor(uKey, src.id, bookId, { ctag: '', syncToken: '' });
  mock.state.failMultiget = 1;
  r = await sync();
  ok(held().length === 619 && r.removed === 0, 'leaves the contacts it could not fetch as they were', `${held().length} held, ${JSON.stringify(r)}`);

  console.log('an expired token still means "start over"');
  mock.mutate(`${BOOK}p1.vcf`, card(1));
  mock.state.expireToken = 1;
  r = await sync();
  ok(held().length === 619 && book().syncToken, 'and the re-read follows the pages as well', `${held().length} held`);

  console.log('calendars, end to end');
  {
    let cal = as(() => calendarStore.saveSource({ kind: 'caldav', label: 'Cal', ...login }));
    const seen = await as(() => calendars.discoverFor(uKey, calendarStore.rawSourceFor(uKey, cal.id)));
    cal = as(() => calendarStore.saveSource({
      ...cal, homeUrl: seen.homeUrl, calendars: seen.collections.map((c) => ({ ...c, enabled: true })),
    }, cal.id));
    const work = cal.calendars.find((c) => c.displayName === 'Work');
    const count = () => cache.calendarEventCount(uKey, cal.id, work.id);
    await as(() => calendars.syncSourceFor(uKey, cal.id));
    ok(count() === 620, 'all 620 events', String(count()));
    calendarStore.updateSyncStateFor(uKey, cal.id, work.id, { ctag: '', syncToken: '' });
    mock.state.failMultiget = 1;
    await as(() => calendars.syncSourceFor(uKey, cal.id));
    ok(count() === 620, 'and a failed download during a full read deletes none of them', String(count()));
  }
} finally {
  await mock.stop();
  fs.rmSync(TMP, { recursive: true, force: true });
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
