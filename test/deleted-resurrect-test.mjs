// Hmelj — a message deleted while a sync was in flight must stay deleted.
//
// The bug this pins down: sync.js#pollFolder fetches a folder's listing first
// and upserts it afterwards. A delete that landed in between removed the row,
// and the upsert put it straight back from the older listing: the message
// reappeared in the list and was reported as new mail (a second
// notification) until the next full scan pruned it.
//
// Asserted against the real cache in server/cache.js.
//
//   node test/deleted-resurrect-test.mjs
import fs from 'fs';
import os from 'os';
import path from 'path';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'hmelj-resurrect-'));
process.env.DATA_DIR = TMP;
process.env.CACHE_DIR = TMP;
process.env.HMELJ_SECRET = 'test-secret-not-a-real-one';
process.env.LOG = process.env.LOG || 'warn';

const cache = await import('../server/cache.js');

let pass = 0, fail = 0;
const ok = (c, m, e = '') => { if (c) { pass++; console.log('  ✓ ' + m); } else { fail++; console.log('  ✗ ' + m + (e ? ' — ' + e : '')); } };
const eq = (got, want, m) => ok(JSON.stringify(got) === JSON.stringify(want), m, `got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);

const UK = 'tester-abc';
const ACC = 'acc-1';
const msg = (uid) => ({
  uid, subject: `Message ${uid}`, from: { name: 'Sender', address: 'sender@example.test' },
  to: [{ name: '', address: 'me@example.test' }], date: new Date(2026, 0, uid).toISOString(),
  size: 1000, seen: false,
});
const cached = () => cache.getCachedUids(UK, ACC, 'INBOX').map(String).sort();

console.log('initial sync');
eq(cache.upsertMessages(UK, ACC, 'INBOX', '\\Inbox', [msg(1), msg(2), msg(3)], { fetchedAt: Date.now() }),
  [1, 2, 3], 'all three are new');

console.log('a listing fetched BEFORE the delete lands after it');
const fetchedAt = Date.now();
await new Promise((r) => setTimeout(r, 5));
cache.removeMessages(UK, ACC, 'INBOX', [2]); // the delete route
const fresh = cache.upsertMessages(UK, ACC, 'INBOX', '\\Inbox', [msg(1), msg(2), msg(3), msg(4)], { fetchedAt });
eq(cached(), ['1', '3', '4'], 'the deleted message is not put back');
eq(fresh, [4], 'and is not reported as new mail; real new mail still is');

console.log('a listing fetched AFTER the delete');
await new Promise((r) => setTimeout(r, 5));
// Cannot happen with a real server (the message is gone), but proves the
// tombstone only rejects listings older than the removal.
cache.upsertMessages(UK, ACC, 'INBOX', '\\Inbox', [msg(2)], { fetchedAt: Date.now() });
eq(cached(), ['1', '2', '3', '4'], 'a newer listing is taken as is');

console.log('callers that pass no fetchedAt are unaffected');
cache.removeMessages(UK, ACC, 'INBOX', [3]);
cache.upsertMessages(UK, ACC, 'INBOX', '\\Inbox', [msg(3)]);
ok(cached().includes('3'), 'upsert without fetchedAt behaves as before');

console.log('tombstones are per folder');
const t0 = Date.now();
await new Promise((r) => setTimeout(r, 5));
cache.removeMessages(UK, ACC, 'INBOX', [1]);
cache.upsertMessages(UK, ACC, 'Archive', null, [msg(1)], { fetchedAt: t0 });
ok(cache.getCachedUids(UK, ACC, 'Archive').map(String).includes('1'), 'same uid in another folder is still stored');

fs.rmSync(TMP, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
