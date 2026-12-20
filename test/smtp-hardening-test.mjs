// Outgoing mail: signature images and the SMTP connection.
//
//   node test/smtp-hardening-test.mjs
//
// - An image in a signature is stored as a data: URL. Gmail and Outlook drop
//   those, so every path that builds a message turns them into inline parts
//   (smtpClient.js#embedDataImages, run by lockDown).
// - STARTTLS is required on submission ports, and the timeouts are short enough
//   that Send does not hang on a dead server (smtpConnection.js).
import { buildRaw, embedDataImages } from '../server/smtpClient.js';
import { smtpConnection } from '../server/smtpConnection.js';
import { simpleParser } from 'mailparser';

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  ✓ ' + m); } else { fail++; console.log('  ✗ ' + m); } };

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

console.log('a data: image in the HTML goes out as an inline part');
{
  const html = `<p>Hi</p><div class="signature"><img alt="logo" src="data:image/png;base64,${PNG}"></div>`
    + `<blockquote><img src='data:image/png;base64,${PNG}'></blockquote>`
    + '<img src="https://example.com/a.png"><img src="data:text/html;base64,PGI+">';
  const raw = await buildRaw({ from: 'a@example.com', to: 'b@example.com', subject: 't', html, text: 'Hi',
    attachments: [{ filename: 'f.txt', content: Buffer.from('x') }] });
  const m = await simpleParser(raw, { keepCidLinks: true });
  const inline = m.attachments.filter((a) => a.cid);
  ok(!/data:image/.test(m.html), 'no data: image is left in the HTML');
  ok(inline.length === 1 && inline[0].contentType === 'image/png' && inline[0].contentDisposition === 'inline',
    'the same image twice becomes ONE inline part');
  ok((m.html.match(new RegExp(`cid:${inline[0]?.cid}`, 'g')) || []).length === 2, 'and both places point at it');
  ok(m.attachments.some((a) => a.filename === 'f.txt' && !a.cid), 'an ordinary attachment is untouched');
  ok(m.html.includes('https://example.com/a.png'), 'a remote image is left as it is');
  ok(m.html.includes('data:text/html'), 'and so is anything that is not an image');
  ok(embedDataImages('<p>no images</p>') === null && embedDataImages(null) === null, 'nothing to do is nothing done');
}

console.log('\nthe SMTP connection');
{
  ok(smtpConnection('smtp.example.com', 587, false).requireTLS === true, 'submission on 587 must use STARTTLS');
  ok(smtpConnection('smtp.example.com', 465, true).requireTLS === false, '465 is TLS from the start, nothing to require');
  ok(smtpConnection('mx.example.com', 25, false).requireTLS === false, 'port 25 stays as it was');
  ok(smtpConnection('localhost', 587, false).requireTLS === false
    && smtpConnection('127.0.0.1', 2525, false).requireTLS === false, 'and so does a relay on this machine');
  const c = smtpConnection('smtp.example.com', 587, false);
  ok(c.connectionTimeout <= 30000 && c.greetingTimeout <= 30000 && c.socketTimeout <= 120000, 'timeouts are seconds, not minutes');
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
