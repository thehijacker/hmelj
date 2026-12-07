// Fork patch: "Same server as IMAP" must not send SMTP to the IMAP port, and an
// SMTP connection failure must not be reported as rejected credentials.
//
// The end-to-end half reproduces the original report: SMTP pointed at an IMAP
// server answers with an IMAP greeting, nodemailer says "Invalid greeting", and
// upstream told the user their password was wrong.
//
//   node test/smtp-same-server-test.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import hoodiecrow from 'hoodiecrow-imap';
import { SMTPServer } from 'smtp-server';

const freePort = () => new Promise((resolve) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => resolve(p)); }); });
const imapPort = await freePort();
const smtpPort = await freePort();

const imap = hoodiecrow({
  plugins: ['SPECIAL-USE'],
  users: { 'ana@example.com': { password: 'right-pw' } },
  storage: { INBOX: { messages: [] }, '': { separator: '/', folders: { Sent: { 'special-use': '\\Sent' } } } },
});
await new Promise((r) => imap.listen(imapPort, r));
const smtp = new SMTPServer({
  secure: false, authOptional: false, allowInsecureAuth: true, disabledCommands: ['STARTTLS'],
  onAuth: (a, s, cb) => (a.password === 'right-pw' ? cb(null, { user: a.username }) : cb(new Error('Invalid username or password'))),
});
await new Promise((r) => smtp.listen(smtpPort, '127.0.0.1', r));

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hmelj-smtp-same-'));
Object.assign(process.env, { DATA_DIR: dir, CACHE_DIR: dir, CACHE_ENABLED: 'false', LOG: 'error' });
const session = await import(new URL('../server/session.js', import.meta.url).href);
const accounts = await import(new URL('../server/accounts.js', import.meta.url).href);

let pass = 0, fail = 0;
const ok = (c, m, e = '') => { if (c) { pass++; console.log('  ✓ ' + m); } else { fail++; console.log('  ✗ ' + m + (e ? ' — ' + e : '')); } };
const user = { id: 'u1', username: 'tester' };
const imapIn = { host: '127.0.0.1', port: imapPort, secure: false, user: 'ana@example.com', pass: 'right-pw' };
const test = (smtpIn, pass = 'right-pw') => session.runAsUser(user, () =>
  accounts.testConnection({ email: 'ana@example.com', imap: { ...imapIn, pass }, smtp: { sameCredentials: true, ...smtpIn } }));
const failure = async (p) => { try { await p; return null; } catch (e) { return e.message; } };

console.log('sameServerSmtp');
ok(JSON.stringify(accounts.sameServerSmtp({ host: 'mail.x', port: 993, secure: true })) === JSON.stringify({ host: 'mail.x', port: 465, secure: true }),
  'IMAP 993 with TLS → SMTP same host, 465, implicit TLS (never the IMAP port)');
ok(accounts.sameServerSmtp({ host: 'mail.x', port: 143, secure: false }).port === 587,
  'IMAP without TLS → SMTP submission port 587');

console.log('testConnection');
const ok1 = await failure(test({ sameServer: false, host: '127.0.0.1', port: smtpPort, secure: false }));
ok(ok1 === null, 'a working IMAP + SMTP pair passes', ok1 || '');
const wrongPort = await failure(test({ sameServer: false, host: '127.0.0.1', port: imapPort, secure: false }));
ok(wrongPort && /Invalid greeting/.test(wrongPort), 'SMTP aimed at the IMAP server fails with the greeting error', wrongPort || 'passed?!');
ok(wrongPort && !/rejected these credentials/.test(wrongPort), '… and does NOT blame the credentials', wrongPort || '');
const badPw = await failure(session.runAsUser(user, () => accounts.testConnection({
  email: 'ana@example.com', imap: imapIn, smtp: { sameServer: false, sameCredentials: false, host: '127.0.0.1', port: smtpPort, secure: false, user: 'ana@example.com', pass: 'wrong-pw' },
})));
ok(badPw && /rejected these credentials/.test(badPw), 'a real SMTP AUTH rejection is still reported as credentials', badPw || 'passed?!');

imap.close?.(); smtp.close();
fs.rmSync(dir, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
