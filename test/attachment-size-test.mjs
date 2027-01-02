// Attachment sizes read B, KB or MB (public/js/app.js).
//
// The chips under a message rounded everything to whole kilobytes, so a small
// file read "0 KB" and a 3 MB one "3072 KB", while the rest of the app already
// had a formatter for it.
//
//   node test/attachment-size-test.mjs
import fs from 'node:fs';
import vm from 'node:vm';

const app = fs.readFileSync(new URL('../public/js/app.js', import.meta.url), 'utf8');

let pass = 0, fail = 0;
const eq = (got, want, m) => { if (got === want) { pass++; console.log('  ✓ ' + m); } else { fail++; console.log(`  ✗ ${m} — got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`); } };
const lift = (name) => new RegExp(`^function ${name}\\((?:.*\\}$|[\\s\\S]*?\\n\\})`, 'm').exec(app)?.[0] || '';

const ctx = vm.createContext({});
vm.runInContext(`${lift('fmtBytes')}\n${lift('attachSize')}`, ctx);

eq(ctx.attachSize(0), '0 B', 'an empty file');
eq(ctx.attachSize(undefined), '0 B', 'a size the server did not give');
eq(ctx.attachSize(312), '312 B', 'a small one is not "0 KB"');
eq(ctx.attachSize(48 * 1024), '48 KB', 'kilobytes as before');
eq(ctx.attachSize(3 * 1024 * 1024), '3.0 MB', 'megabytes');

const chips = app.split('\n').filter((l) => /class="attach-chip|attachmentsZipUrl|Download all'/.test(l) && /<small>/.test(l));
eq(chips.length, 3, 'three chips show a size: an attachment, a scheduled one, and "Download all"');
eq(chips.filter((l) => l.includes('attachSize(')).length, 3, 'and all three use it');

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
