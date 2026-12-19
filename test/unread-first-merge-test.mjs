// "Unread first" across several cache groups (server/unifiedMerge.js).
//
//   node test/unread-first-merge-test.mjs
//
// The cache query already orders each group unread-first; this checks that the
// merge of several groups keeps that order instead of falling back to plain
// date order, and that it changes nothing when the setting is off.
import { mergeGroupResults } from '../server/unifiedMerge.js';

let pass = 0, fail = 0;
function ok(cond, name) {
  if (cond) { pass++; console.log(`  ✓ ${name}`); } else { fail++; console.log(`  ✗ ${name}`); }
}

const d = (h) => new Date(Date.UTC(2026, 11, 19, h)).toISOString();
const groupA = { total: 3, messages: [
  { uid: 'a1', date: d(9), seen: false },
  { uid: 'a2', date: d(12), seen: true },
  { uid: 'a3', date: d(7), seen: true },
] };
const groupB = { total: 3, messages: [
  { uid: 'b1', date: d(8), seen: false },
  { uid: 'b2', date: d(11), seen: true },
  // A conversation row: unread while any message in it is.
  { uid: 'b3', date: d(6), seen: true, threadUids: ['b3', 'b4'], threadUnseen: 1 },
] };

console.log('setting off');
const plain = mergeGroupResults([groupA, groupB], 1, 10).messages.map((m) => m.uid);
ok(plain.join() === 'a2,b2,a1,b1,a3,b3', 'plain date order, newest first');

console.log('\nsetting on');
const merged = mergeGroupResults([groupA, groupB], 1, 10, { unreadFirst: true });
const uids = merged.messages.map((m) => m.uid);
ok(uids.join() === 'a1,b1,b3,a2,b2,a3', 'unread from every group first, each half newest first');
ok(merged.total === 6, 'the total is the sum of the groups');
const page2 = mergeGroupResults([groupA, groupB], 2, 4, { unreadFirst: true }).messages.map((m) => m.uid);
ok(page2.join() === 'b2,a3', 'the second page continues the same order');

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
