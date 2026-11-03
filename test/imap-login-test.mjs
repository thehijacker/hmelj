// Sign in with mailbox credentials (server/imapLogin.js), end to end against a
// throwaway IMAP + SMTP server on random local ports.
//
// Pinned: a wrong password creates nothing; the first right one creates the
// Hmelj user AND the mail account; a later sign-in with a changed password
// updates the stored copy; a local user of the same name is never taken over;
// IMAP_LOGIN_ADMINS promotes; and a mailbox user has no local password at all.
//
//   node test/imap-login-test.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import hoodiecrow from 'hoodiecrow-imap';
import { SMTPServer } from 'smtp-server';

const freePort = () => new Promise((resolve) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => resolve(p)); }); });
const imapPort = await freePort();
const smtpPort = await freePort();

const users = { 'ana@example.com': { password: 'first-pw' }, 'boss@example.com': { password: 'boss-pw' }, 'admin@example.com': { password: 'mailbox-pw' } };
const imap = hoodiecrow({
  plugins: ['SPECIAL-USE'],
  users,
  storage: { INBOX: { messages: [] }, '': { separator: '/', folders: { Sent: { 'special-use': '\\Sent' }, Drafts: { 'special-use': '\\Drafts' }, Trash: { 'special-use': '\\Trash' }, Archive: {} } } },
});
await new Promise((r) => imap.listen(imapPort, r));
const smtp = new SMTPServer({ secure: false, authOptional: false, allowInsecureAuth: true, disabledCommands: ['STARTTLS'], onAuth: (a, s, cb) => cb(null, { user: a.username }) });
await new Promise((r) => smtp.listen(smtpPort, '127.0.0.1', r));

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hmelj-il-'));
Object.assign(process.env, {
  DATA_DIR: dir, CACHE_DIR: dir, CACHE_ENABLED: 'false', LOG: 'error',
  IMAP_LOGIN_HOST: '127.0.0.1', IMAP_LOGIN_PORT: String(imapPort), IMAP_LOGIN_SECURE: 'false',
  SMTP_LOGIN_PORT: String(smtpPort), SMTP_LOGIN_SECURE: 'false', IMAP_LOGIN_ADMINS: 'boss@example.com',
});
const session = await import(new URL('../server/session.js', import.meta.url).href);
const imapLogin = await import(new URL('../server/imapLogin.js', import.meta.url).href);
const accounts = await import(new URL('../server/accounts.js', import.meta.url).href);
const { config } = await import(new URL('../server/config.js', import.meta.url).href);

let pass = 0, fail = 0;
const ok = (c, m, e = '') => { if (c) { pass++; console.log('  ✓ ' + m); } else { fail++; console.log('  ✗ ' + m + (e ? ' — ' + e : '')); } };
const accountsOf = (u) => session.runAsUser(u, () => accounts.listOwnedAccounts());

console.log('configuration');
ok(imapLogin.enabled(), 'IMAP_LOGIN_HOST turns the mode on');
ok(JSON.stringify(config.allowedMailHosts) === '["127.0.0.1"]', 'and, with ALLOWED_MAIL_HOSTS unset, limits new accounts to that server');

console.log('\na local admin is made first, the ordinary way');
const admin = session.createUser('admin@example.com', 'local-admin-pw');
ok(admin.isAdmin && !session.isMailboxUser(admin), 'the first user is a local admin');

console.log('\nwrong password');
ok(await imapLogin.signIn('ana@example.com', 'nope') === null, 'refused');
ok(session.findUser('ana@example.com') === null, 'and no user was created for it');
ok(await imapLogin.signIn('not-an-address', 'x') === null, 'a name that is not an address is not tried at all');

console.log('\nfirst sign-in');
const ana = await imapLogin.signIn('Ana@Example.com', 'first-pw');
ok(ana && ana.username === 'ana@example.com', 'signs in, as the lower-cased address');
ok(session.isMailboxUser(ana), 'as a mailbox user');
ok(!ana.isAdmin, 'not an admin (the instance already has one, and she is not listed)');
ok(session.verifyUser('ana@example.com', 'first-pw') === null, 'there is no local password to sign in with');
const [acc] = accountsOf(ana);
ok(accountsOf(ana).length === 1 && acc.email === 'ana@example.com', 'her mail account was created');
ok(acc.imap.host === '127.0.0.1' && acc.imap.port === imapPort && acc.smtp.port === smtpPort, 'on the configured IMAP and SMTP servers');
ok(acc.sentFolder === 'Sent' && acc.archiveFolder === 'Archive', 'with the special folders found on the server');

console.log('\nlater sign-ins');
ok((await imapLogin.signIn('ana@example.com', 'first-pw'))?.id === ana.id, 'the same user again');
ok(accountsOf(ana).length === 1, 'and no second account');
users['ana@example.com'].password = 'changed-pw';
ok(await imapLogin.signIn('ana@example.com', 'first-pw') === null, 'the old password no longer works once the server changed it');
ok((await imapLogin.signIn('ana@example.com', 'changed-pw'))?.id === ana.id, 'the new one does');
const stored = session.runAsUser(ana, () => accounts.getAccount(acc.id));
ok(stored.imap.pass === 'changed-pw', 'and the stored password was updated to match, so sync keeps working');

console.log('\nlocal users are never taken over');
ok(await imapLogin.signIn('admin@example.com', 'mailbox-pw') === null, 'a mailbox login for a LOCAL user\'s name is not this function\'s to answer');
ok(session.verifyUser('admin@example.com', 'local-admin-pw')?.id === admin.id, 'the local admin still signs in with their own password');

console.log('\nadmins by address');
const boss = await imapLogin.signIn('boss@example.com', 'boss-pw');
ok(boss?.isAdmin, 'an address in IMAP_LOGIN_ADMINS is an admin');

console.log('\nasking for the password again (2FA routes)');
ok(await imapLogin.checkOwnPassword(session.findUser('ana@example.com'), 'changed-pw', session.verifyUser), 'a mailbox user is checked by the mail server');
ok(!await imapLogin.checkOwnPassword(session.findUser('ana@example.com'), 'first-pw', session.verifyUser), 'and a wrong one fails');
ok(await imapLogin.checkOwnPassword(admin, 'local-admin-pw', session.verifyUser), 'a local user by their own password');

console.log('\nwhat a mailbox user cannot change here');
let threw = false; try { session.changePassword(ana.id, 'x', 'whatever-new'); } catch (e) { threw = /mailbox password/.test(e.message); }
ok(threw, 'their password (it is the mailbox\'s)');
threw = false; try { session.renameUser(ana.id, 'someone-else'); } catch (e) { threw = /e-mail address/.test(e.message); }
ok(threw, 'their username (it is the address)');
ok(session.listUsers().find((u) => u.id === ana.id).auth === 'imap', 'the admin list shows how they sign in');

imap.close?.(); smtp.close();
fs.rmSync(dir, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
