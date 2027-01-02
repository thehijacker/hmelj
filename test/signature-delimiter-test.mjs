// The "-- " line above a signature is added once (public/js/compose.js).
//
// A new account starts with the signature "-- <br>Name" (server/accounts.js),
// and the composer puts a "-- " line above every signature by default — so
// every message from a new account read "--", "--", then the name.
//
//   node test/signature-delimiter-test.mjs
import fs from 'node:fs';
import vm from 'node:vm';

const src = fs.readFileSync(new URL('../public/js/compose.js', import.meta.url), 'utf8');
const accounts = fs.readFileSync(new URL('../server/accounts.js', import.meta.url), 'utf8');

let pass = 0, fail = 0;
const ok = (c, m, e = '') => { if (c) { pass++; console.log('  ✓ ' + m); } else { fail++; console.log('  ✗ ' + m + (e ? ' — ' + e : '')); } };

/** A function of the module, by name: up to the first line closing it at its
 *  own indentation. Top-level functions have none, the module's have two. */
const lift = (text, name) => {
  const m = new RegExp(`^( *)function ${name}\\([\\s\\S]*?\\n\\1\\}`, 'm').exec(text);
  return m ? m[0] : '';
};

const ctx = vm.createContext({ SIGNATURE_WRAP: 'wrap', chosenSignatureId: null, escHtml: (s) => s });
vm.runInContext([
  lift(src, 'hasDelimiter'), lift(src, 'signatureFor'), lift(src, 'signatureHtml'), lift(accounts, 'defaultSignature'),
].join('\n'), ctx);
// signatureFor decides WHICH signature; here there is only ever one.
ctx.signatureFor = (id) => ({ html: id.sig });
const delimiters = (sig, extra = {}) => (ctx.signatureHtml({ sig, ...extra }, 'new').match(/--/g) || []).length;

console.log('a new account');
ok(delimiters(ctx.defaultSignature('Ana Novak')) === 1, 'its starting signature gets one delimiter, not two');

console.log('a signature that has its own');
for (const sig of ['-- <br>Ana', '--<br/>Ana', '<div>-- </div><div>Ana</div>', '<p>--&nbsp;</p><p>Ana</p>', '-- \nAna', '<div><span>-- <br></span>Ana</div>']) {
  ok(delimiters(sig) === 1, JSON.stringify(sig));
}

console.log('a signature that does not');
ok(delimiters('<p>Ana</p>') === 1, 'still gets one');
ok(delimiters('Ana -- Sales') === 2, 'dashes further on are part of the text, not a delimiter');
ok(delimiters('-- Ana --') === 3, 'nor is a line that only starts with them');
ok(delimiters('<p>Ana</p>', { signatureDelimiter: false }) === 0, 'and the per-identity opt-out still works');

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
