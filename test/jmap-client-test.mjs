// JMAP accounts (server/jmapClient.js), end to end against test/mock-jmap-server.js.
//
// Pinned:
//  - folder paths are the ones the server's IMAP shows (INBOX, INBOX/Child,
//    "Sent Items"), which is what makes switching an IMAP account in place safe
//  - listing order, totals, keyword → flag mapping, the server's threadId
//  - search maps onto JMAP filters; flags map onto keywords
//  - a move keeps the id; a hard delete of a message that is also in another
//    folder only takes it out of this one
//  - sending: Bcc only in the envelope, the copy lands in Sent (not Drafts),
//    and a refused submission leaves nothing behind
//  - the vacation responder round-trips; the push channel delivers
//  - switching an IMAP account to JMAP keeps its id and identity, reuses the
//    stored password, and wipes only that account's cache
//
//   node test/jmap-client-test.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startMockJmap } from './mock-jmap-server.js';

const mock = startMockJmap({ user: 'me@example.com', pass: 'secret' });
const base = await mock.start();
const S = mock.state;

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hmelj-jmap-'));
Object.assign(process.env, { DATA_DIR: dir, CACHE_DIR: dir, CACHE_ENABLED: 'true', LOG: 'error' });
const session = await import(new URL('../server/session.js', import.meta.url).href);
const accounts = await import(new URL('../server/accounts.js', import.meta.url).href);
const jmap = await import(new URL('../server/jmapClient.js', import.meta.url).href);
const cache = await import(new URL('../server/cache.js', import.meta.url).href);
const { store } = await import(new URL('../server/store.js', import.meta.url).href);

let pass = 0, fail = 0;
const ok = (c, m, e = '') => { if (c) { pass++; console.log('  ✓ ' + m); } else { fail++; console.log('  ✗ ' + m + (e ? ' — ' + e : '')); } };
const failure = async (p) => { try { await p; return null; } catch (e) { return e.message; } };

console.log('pure helpers');
const paths = jmap.buildFolderPaths([
  { id: 'i', name: 'Inbox', role: 'inbox' }, { id: 'c', name: 'Biblos', parentId: 'i' },
  { id: 's', name: 'Sent Items', role: 'sent' }, { id: 'x', name: 'Deep', parentId: 'c' },
]);
ok(paths.get('i') === 'INBOX', 'the inbox is INBOX, whatever the server names it');
ok(paths.get('c') === 'INBOX/Biblos' && paths.get('x') === 'INBOX/Biblos/Deep', 'its children are INBOX/… like the IMAP view');
ok(paths.get('s') === 'Sent Items', 'other folders keep their real names');
ok(jmap.keywordFor('\\Seen') === '$seen' && jmap.keywordFor('$Forwarded') === '$forwarded' && jmap.keywordFor('\\Deleted') === null,
  'IMAP flags map onto JMAP keywords; \\Deleted has none');
const ids = [{ id: 'a', email: 'me@example.com' }, { id: 'w', email: '*@example.org' }];
ok(jmap.pickIdentity(ids, 'ME@example.com').id === 'a', 'identity: exact address, any case');
ok(jmap.pickIdentity(ids, 'sales@example.org').id === 'w', 'identity: a domain wildcard');
ok(jmap.pickIdentity(ids, 'x@elsewhere.net', 'me@example.com').id === 'a', 'identity: falls back to the account address');
const f = jmap.buildJmapFilter('from:ana -subject:spam lunch');
ok(JSON.stringify(f) === JSON.stringify({ operator: 'AND', conditions: [
  { from: 'ana' }, { operator: 'OR', conditions: [{ subject: 'lunch' }, { from: 'lunch' }, { to: 'lunch' }] },
  { operator: 'NOT', conditions: [{ subject: 'spam' }] }] }), 'search syntax becomes a JMAP filter (no body unless asked)');
ok(JSON.stringify(jmap.buildJmapFilter('lunch', true)) === '{"text":"lunch"}', '"search everywhere" uses the full-text filter');

const user = session.createUser('tester', 'local-pw');
const asUser = (fn) => session.runAsUser(user, fn);

console.log('\naccount + connection test');
const badPw = await failure(asUser(() => accounts.testConnection({ type: 'jmap', email: 'me@example.com', jmap: { url: base, user: 'me@example.com', pass: 'wrong' } })));
ok(badPw && /rejected these credentials/.test(badPw), 'a wrong password is reported as credentials', badPw || 'passed?!');
const probe = await asUser(() => accounts.testConnection({ type: 'jmap', email: 'me@example.com', jmap: { url: base, user: 'me@example.com', pass: 'secret' } }));
ok(probe.sentFolder === 'Sent Items' && probe.trashFolder === 'Deleted Items' && probe.junkFolder === 'Junk Mail', 'special folders are found by role, under their IMAP names', JSON.stringify(probe));
const acc = await asUser(() => accounts.saveAccount({ type: 'jmap', email: 'me@example.com', label: 'Home', jmap: { url: base, user: 'me@example.com', pass: 'secret' }, ...probe }));
ok(acc.type === 'jmap' && acc.jmap.url === base && !('pass' in acc.jmap), 'saved, and the listing carries no password');
const run = (fn) => session.runAsAccount(user, acc.id, fn);

console.log('\nfolders and listing');
const folders = await run(() => jmap.listFolders());
ok(folders.some((x) => x.path === 'INBOX' && x.specialUse === '\\Inbox' && x.total === 3 && x.unseen === 1), 'INBOX with its counts');
ok(folders.some((x) => x.path === 'INBOX/Biblos' && x.parent === 'INBOX'), 'a child of the inbox');
const page = await run(() => jmap.listMessages('INBOX', { page: 1, pageSize: 2 }));
ok(page.total === 3 && page.messages.length === 2, 'a page and the exact total');
ok(page.messages[0].uid === S.ids.m3 && page.messages[1].uid === S.ids.m2, 'newest first');
const m2 = page.messages[1];
ok(m2.seen && m2.answered && !m2.flagged && m2.size > 0, 'keywords become flags, with a real size');
ok(m2.threadKey === 'c:t-shared' && m2.messageId === 'm2@example.com', "threads come from the server's threadId");
const unread = await run(() => jmap.listMessages('INBOX', { unreadOnly: true }));
ok(unread.total === 1 && unread.messages[0].uid === S.ids.m3, 'unread only');
const found = await run(() => jmap.listMessages('INBOX', { query: 'subject:invoice' }));
ok(found.total === 2, 'a subject search');

console.log('\nreading');
const msg = await run(() => jmap.getMessage('INBOX', S.ids.m3));
ok(msg.subject === 'Lunch tomorrow?' && /Hello/.test(msg.text || ''), 'the raw message is downloaded and parsed');

console.log('\nchanges');
await run(() => jmap.setFlags('INBOX', [S.ids.m3], { add: ['\\Seen', '\\Flagged'] }));
ok(S.emails.get(S.ids.m3).keywords.$seen && S.emails.get(S.ids.m3).keywords.$flagged, 'setFlags writes keywords');
const flags = await run(() => jmap.refreshFlags('INBOX', [S.ids.m1, S.ids.m2, S.ids.m3, 'e-gone']));
ok(flags.length === 3 && flags.find((r) => r.uid === S.ids.m3).flagged, 'refreshFlags across chunked gets; a vanished id is simply absent');
const mv = await run(() => jmap.moveMessages('INBOX', [S.ids.m1], 'INBOX/Biblos'));
ok(mv.uidMap[S.ids.m1] === S.ids.m1 && S.emails.get(S.ids.m1).mailboxIds['mb-biblos'] && !S.emails.get(S.ids.m1).mailboxIds['mb-inbox'], 'a move keeps the id');
await run(() => jmap.copyMessages('INBOX/Biblos', [S.ids.m1], 'INBOX'));
await run(() => jmap.hardDelete('INBOX', [S.ids.m1]));
ok(S.emails.has(S.ids.m1) && S.emails.get(S.ids.m1).mailboxIds['mb-biblos'], 'hard delete of a copy leaves the other folder alone');
const del = await run(() => jmap.deleteMessages('INBOX/Biblos', [S.ids.m1]));
ok(del.action === 'moved' && S.emails.get(S.ids.m1)?.mailboxIds['mb-trash'], 'delete moves to the trash folder', JSON.stringify(del));
const draft = await run(() => jmap.appendMessage('Drafts', Buffer.from('Subject: draft\r\n\r\nx\r\n'), ['\\Draft', '\\Seen']));
ok(draft.uid && S.emails.get(draft.uid).mailboxIds['mb-drafts'] && S.emails.get(draft.uid).keywords.$draft, 'appendMessage imports into the folder with keywords');

console.log('\nsending');
const mime = Buffer.from('From: Me <me@example.com>\r\nTo: ana@example.com\r\nSubject: Hi\r\nMessage-ID: <out1@example.com>\r\n\r\nHi Ana\r\n');
const sent = await run(() => jmap.sendRaw(mime, { to: [{ address: 'ana@example.com' }], cc: [], bcc: [{ address: 'secret@example.net' }] }));
const sub = S.submissions.at(-1);
ok(sub.identityId === 'id-me' && sub.envelope.mailFrom.email === 'me@example.com', 'sent as the matching identity');
ok(sub.envelope.rcptTo.map((r) => r.email).sort().join() === 'ana@example.com,secret@example.net', 'Bcc travels in the envelope…');
ok(!/^bcc:/im.test(sub.mime), '…and never as a header');
const sentEmail = S.emails.get(sent.emailId);
ok(sentEmail?.mailboxIds['mb-sent'] && !sentEmail.mailboxIds['mb-drafts'] && !sentEmail.keywords.$draft, 'the copy lands in Sent, not Drafts');
ok(sent.uid === '<out1@example.com>', 'the Message-ID is returned');
const before = S.emails.size;
S.rejectSubmission = true;
const refused = await failure(run(() => jmap.sendRaw(mime, { to: [{ address: 'ana@example.com' }] })));
ok(refused && /refused to send/.test(refused) && /Sender address not allowed/.test(refused), 'a refused submission is reported with the reason', refused || 'sent?!');
ok(S.emails.size === before, 'and leaves nothing behind');
await run(() => jmap.sendRaw(mime, { to: [{ address: 'ana@example.com' }] }, { saveCopy: false }));
ok(S.emails.size === before, 'a receipt (saveCopy:false) is not filed anywhere');

console.log('\nout of office');
await run(() => jmap.setOof({ enabled: true, start: Date.UTC(2026, 11, 20), end: null, subject: 'Away', message: 'Back in January.' }));
ok(S.vacation.isEnabled && S.vacation.fromDate === '2026-12-20T00:00:00Z' && S.vacation.toDate === null, 'written to the server');
const oof = await run(() => jmap.getOof());
ok(oof.enabled && oof.subject === 'Away' && oof.message === 'Back in January.', 'and read back');

console.log('\npush');
const got = await new Promise((resolve) => {
  let close;
  const timer = setTimeout(() => { close?.(); resolve(false); }, 3000);
  run(() => jmap.openEventStream({
    onChange: () => { clearTimeout(timer); close?.(); resolve(true); },
    onClose: () => {},
  })).then((c) => { close = c; setTimeout(() => S.pushState(), 50); });
});
ok(got, 'a state event arrives over the event source');

console.log('\nswitching an IMAP account to JMAP in place');
const imapAcc = await asUser(() => accounts.saveAccount({
  type: 'imap', email: 'me@example.com', label: 'Was IMAP',
  imap: { host: '127.0.0.1', port: 1, secure: false, user: 'me@example.com', pass: 'secret' },
  smtp: { sameServer: true, sameCredentials: true }, sentFolder: 'Sent Items',
}));
const uKey = session.userKey(user.username);
cache.upsertFolders(uKey, imapAcc.id, [{ path: 'INBOX', name: 'INBOX', delimiter: '/', parent: null, specialUse: '\\Inbox', total: 1, unseen: 0 }]);
cache.upsertFolders(uKey, acc.id, [{ path: 'INBOX', name: 'INBOX', delimiter: '/', parent: null, specialUse: '\\Inbox', total: 1, unseen: 0 }]);
const testedBlank = await asUser(() => accounts.testConnection({ id: imapAcc.id, type: 'jmap', email: 'me@example.com', jmap: { url: base, user: 'me@example.com', pass: '' } }));
ok(testedBlank.ok, 'the switch tests with the stored IMAP password when the field is blank');
const switched = await asUser(() => accounts.saveAccount({ type: 'jmap', email: 'me@example.com', label: 'Was IMAP', jmap: { url: base, user: 'me@example.com', pass: '' } }, imapAcc.id));
ok(switched.id === imapAcc.id && switched.type === 'jmap' && switched.sentFolder === 'Sent Items', 'same id, now JMAP, folder settings kept');
ok(asUser(() => accounts.getAccount(imapAcc.id)).jmap.pass === 'secret', 'the IMAP password carried over');
ok(asUser(() => store.getIdentities()).some((i) => i.accountId === imapAcc.id), 'its identity is still there');
ok(cache.getFolders(uKey, imapAcc.id).length === 0, "its cache was wiped (IMAP uids mean nothing over JMAP)");
ok(cache.getFolders(uKey, acc.id).length === 1, "and no other account's cache was touched");
const back = await asUser(() => accounts.saveAccount({
  type: 'imap', email: 'me@example.com', label: 'Was IMAP',
  imap: { host: '127.0.0.1', port: 1, secure: false, user: 'me@example.com', pass: '' }, smtp: { sameServer: true, sameCredentials: true },
}, imapAcc.id));
ok(back.type === 'imap' && asUser(() => accounts.getAccount(imapAcc.id)).imap.pass === 'secret', 'and back to IMAP, keeping the password');

mock.close();
fs.rmSync(dir, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
