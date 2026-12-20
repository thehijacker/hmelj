// "Unread first" in the list: which half a row goes in, and the one row held
// in place while it is read (public/js/unreadFirst.js).
//
//   node test/unread-first-list-test.mjs
//
// The two cases from the review of the first version, which held every row
// that had been unread when the list was drawn:
//   - an unread message deleted on another device came back on the next
//     refresh, because a missing row looked the same as a row moved to a later
//     page;
//   - right after a folder switch the old folder's rows were still on screen,
//     and could be carried into the new folder's list.
import fs from 'fs';
import vm from 'vm';

const src = fs.readFileSync(new URL('../public/js/unreadFirst.js', import.meta.url), 'utf8');
const ctx = vm.createContext({ window: {} });
vm.runInContext(src, ctx);
const U = ctx.window.UnreadFirst;

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  ✓ ' + m); } else { fail++; console.log('  ✗ ' + m); } };

const keyOf = (m) => m.k;
const isUnread = (m) => !m.seen;
const keys = (list) => list.map(keyOf).join(',');
const INBOX = 'acc\u0000INBOX\u00001';
const OTHER = 'acc\u0000Work\u00001';

console.log('split');
{
  const list = [{ k: 'a', seen: true }, { k: 'b', seen: false }, { k: 'c', seen: true }, { k: 'd', seen: false }];
  ok(keys(U.split(list, { isUnread, keyOf, sticky: null, view: INBOX, openKey: null })) === 'b,d,a,c',
    'unread first, each half in the order given');
  const sticky = { key: 'a', view: INBOX };
  ok(keys(U.split(list, { isUnread, keyOf, sticky, view: INBOX, openKey: 'a' })) === 'a,b,d,c',
    'the open message, read since it was opened, stays in the unread half');
  ok(keys(U.split(list, { isUnread, keyOf, sticky, view: INBOX, openKey: null })) === 'b,d,a,c',
    '…and takes its real place once it is closed');
  ok(keys(U.split(list, { isUnread, keyOf, sticky, view: OTHER, openKey: 'a' })) === 'b,d,a,c',
    '…and is not held in any other view');
}

console.log('\nkeepOpenRow — a message deleted elsewhere is not brought back');
{
  // On screen: x (open, now read) and y (unread). On another device y is
  // deleted and the server moves x to a later page: the fresh page has neither.
  const current = [{ k: 'x', seen: true }, { k: 'y', seen: false }, { k: 'z', seen: false }];
  const fresh = [{ k: 'z', seen: false }];
  const sticky = { key: 'x', view: INBOX };
  const out = U.keepOpenRow(fresh, current, { keyOf, sticky, view: INBOX, currentView: INBOX, openKey: 'x' });
  ok(keys(out) === 'z,x', 'the open message is kept, the deleted one is not');
  const closed = U.keepOpenRow(fresh, current, { keyOf, sticky, view: INBOX, currentView: INBOX, openKey: null });
  ok(keys(closed) === 'z', 'nothing is kept once the message is closed');
  const none = U.keepOpenRow(fresh, current, { keyOf, sticky: null, view: INBOX, currentView: INBOX, openKey: 'x' });
  ok(keys(none) === 'z', 'nothing is kept after a manual refresh (no held row)');
  const there = U.keepOpenRow([{ k: 'x', seen: true }, ...fresh], current, { keyOf, sticky, view: INBOX, currentView: INBOX, openKey: 'x' });
  ok(keys(there) === 'x,z', 'a row the server still returns is not added twice');
}

console.log('\nkeepOpenRow — an open conversation that gains a reply is not shown twice');
{
  const current = [{ k: 10, threadId: 'T', threadUids: [8, 10], threadUnseen: 0 }, { k: 9, threadId: 'S', threadUids: [9] }];
  const held = { keyOf, sticky: { key: 10, view: INBOX }, view: INBOX, currentView: INBOX, openKey: 10 };
  const replied = U.keepOpenRow([{ k: 11, threadId: 'T', threadUids: [8, 10, 11] }, { k: 9, threadId: 'S', threadUids: [9] }], current, held);
  ok(keys(replied) === '11,9', 'the conversation appears once, under its new newest message');
  const moved = U.keepOpenRow([{ k: 9, threadId: 'S', threadUids: [9] }], current, held);
  ok(keys(moved) === '9,10', 'and is still kept when the server moved it to another page');
}

console.log('\nkeepOpenRow — rows from the previous view are never carried over');
{
  // Switched from INBOX to Work: the inbox rows are still on screen when
  // Work's first page arrives, and the open message is an inbox one.
  const current = [{ k: 'x', seen: true }, { k: 'y', seen: false }];
  const fresh = [{ k: 'w1', seen: false }];
  const sticky = { key: 'x', view: INBOX };
  const out = U.keepOpenRow(fresh, current, { keyOf, sticky, view: OTHER, currentView: INBOX, openKey: 'x' });
  ok(keys(out) === 'w1', 'the new folder gets only its own rows');
  // Even a held row recorded for the new view is not taken from rows loaded
  // for another one.
  const sticky2 = { key: 'x', view: OTHER };
  const out2 = U.keepOpenRow(fresh, current, { keyOf, sticky: sticky2, view: OTHER, currentView: INBOX, openKey: 'x' });
  ok(keys(out2) === 'w1', 'rows loaded for another view are never the source');
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
