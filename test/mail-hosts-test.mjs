// ALLOWED_MAIL_HOSTS (server/mailHosts.js).
//
//   node test/mail-hosts-test.mjs
import { isAllowedHost, hostOfUrl } from '../server/mailHosts.js';

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  ✓ ' + m); } else { fail++; console.log('  ✗ ' + m); } };

console.log('no list: anything goes (today\'s behaviour)');
ok(isAllowedHost('imap.gmail.com', null), 'null list');
ok(isAllowedHost('10.0.0.5', []), 'empty list');

const L = ['mail.example.com', '*.example.org', '192.168.1.10'];
console.log('\nwith a list');
ok(isAllowedHost('mail.example.com', L), 'an exact host');
ok(isAllowedHost('MAIL.Example.COM.', L), 'case and a trailing dot do not matter');
ok(!isAllowedHost('example.com', L), 'the parent domain of an exact entry is not allowed');
ok(!isAllowedHost('smtp.example.com', L), 'nor a sibling');
ok(isAllowedHost('imap.example.org', L) && isAllowedHost('a.b.example.org', L), 'a wildcard covers names under it');
ok(!isAllowedHost('example.org', L), 'but not the bare domain itself');
ok(!isAllowedHost('evil-example.org', L) && !isAllowedHost('example.org.evil.com', L), 'and not look-alikes');
ok(isAllowedHost('192.168.1.10', L), 'an IP only when listed exactly');
ok(!isAllowedHost('192.168.1.11', L) && !isAllowedHost('127.0.0.1', L), 'any other address is refused');
ok(!isAllowedHost('', L), 'no host at all is refused');

console.log('\nExchange URLs');
ok(hostOfUrl('https://mail.example.com/EWS/Exchange.asmx') === 'mail.example.com', 'the host of an EWS URL');
ok(hostOfUrl('not a url') === '', 'a non-URL has no host');

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
