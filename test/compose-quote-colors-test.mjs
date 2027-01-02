// A quoted mail and the signature stay readable in the composer, and leave as they came
// (public/js/compose.js#markUnreadableText / stripQuoteMarks).
//
// The quote carries its sender's colours, usually color:#000, and the editor
// showed them as they are: black on near-black in the dark theme. Unreadable
// text is now MARKED and painted in the theme's colour by app.css.
//
// The half that matters most is the other one: this HTML is going to be sent.
// A theme colour that left with it would be light grey on the recipient's
// white page, and nothing on this side would show it.
//
// Runs on a small stand-in for the DOM: elements with a colour, a background
// and a parent, which is all the two functions look at.
//
//   node test/compose-quote-colors-test.mjs
import fs from 'node:fs';
import vm from 'node:vm';

const src = fs.readFileSync(new URL('../public/js/compose.js', import.meta.url), 'utf8');
const css = fs.readFileSync(new URL('../public/css/app.css', import.meta.url), 'utf8');

let pass = 0, fail = 0;
const ok = (c, m, e = '') => { if (c) { pass++; console.log('  ✓ ' + m); } else { fail++; console.log('  ✗ ' + m + (e ? ' — ' + e : '')); } };
const lift = (name) => new RegExp(`^  function ${name}\\([\\s\\S]*?\\n  \\}`, 'm').exec(src)?.[0] || '';

const MARK = 'data-hmelj-fg';
const FOREIGN = 'blockquote, blockquote *, .signature-wrap, .signature-wrap *';
const CLEAR = 'rgba(0, 0, 0, 0)', BLACK = 'rgb(0, 0, 0)', WHITE = 'rgb(255, 255, 255)';
const DARK = { bg: 'rgb(27, 31, 36)', fg: 'rgb(227, 230, 234)' };
const LIGHT = { bg: WHITE, fg: 'rgb(31, 35, 40)' };
let theme = DARK;

/** An element. No colour of its own = its parent's, like the real thing. */
function node({ color, bg = CLEAR, text = true, style = null, quote = false, signature = false } = {}, ...children) {
  const n = {
    color, bg, attrs: {}, children, parentElement: null, quote, signature,
    childNodes: text ? [{ nodeType: 3, nodeValue: 'text' }] : [],
    getAttribute: (k) => (k === 'style' ? (style && Object.entries(style).map(([a, b]) => `${a}: ${b};`).join(' ')) : n.attrs[k] ?? null),
    removeAttribute: (k) => { if (k === 'style') style = null; else delete n.attrs[k]; },
    toggleAttribute: (k, on) => { if (on) n.attrs[k] = ''; else delete n.attrs[k]; },
    style: {
      getPropertyValue: (p) => style?.[p] || '',
      removeProperty: (p) => { delete style[p]; },
    },
    all: () => children.flatMap((c) => [c, ...c.all()]),
    querySelectorAll: (sel) => {
      if (sel === FOREIGN) return n.all().filter((x) => { for (let p = x; p; p = p.parentElement) if (p.quote || p.signature) return true; return false; });
      if (sel === `[${MARK}]`) return n.all().filter((x) => MARK in x.attrs);
      if (sel === '[style*="text-fill-color"]') return n.all().filter((x) => /text-fill-color/.test(x.getAttribute('style') || ''));
      throw new Error(`this test does not know the selector ${sel}`);
    },
  };
  for (const c of children) c.parentElement = n;
  return n;
}
const colorOf = (n) => n.color || (n.parentElement ? colorOf(n.parentElement) : theme.fg);
const ctx = vm.createContext({
  getComputedStyle: (n) => ({
    color: colorOf(n),
    backgroundColor: n.isWindow ? theme.bg : n.bg,
    webkitTextFillColor: MARK in n.attrs ? theme.fg : colorOf(n),
  }),
});
vm.runInContext(`const SIGNATURE_WRAP = 'signature-wrap'; ${/const FOREIGN_TEXT = .*/.exec(src)?.[0] || ''}
const QUOTE_FG = '${MARK}'; const quotePaint = new Set();\n${lift('markUnreadableText')}\n${lift('stripQuoteMarks')}`, ctx);

/** An editor holding what is given, inside a compose window. */
function editor(...content) {
  const ed = node({ text: false }, ...content);
  Object.assign(node({ text: false }, ed), { isWindow: true });
  return ed;
}
const marked = (n) => MARK in n.attrs;

console.log('dark theme');
const black = node({ color: BLACK }), plain = node(), red = node({ color: 'rgb(255, 107, 96)' });
const label = node({ bg: WHITE }), around = node({ color: BLACK }, label), empty = node({ color: BLACK, text: false });
const typed = node({ color: BLACK });
const ed = editor(typed, node({ quote: true, text: false }, black, plain, red, around, empty));
ctx.markUnreadableText(ed);
ok(marked(black), 'black text in the quote is marked');
ok(!marked(plain), 'text without a colour already has the theme\'s');
ok(!marked(red), 'a colour that can be read is left alone');
ok(marked(around) && !marked(label), 'so is a label on its own white background, inside black text that is not');
ok(!marked(empty), 'an element without text of its own is not touched');
ok(!marked(typed), 'nor is anything typed here — that colour was picked from the toolbar');

console.log('a signature');
{
  const grey = node({ color: 'rgb(51, 51, 51)' });
  ctx.markUnreadableText(editor(node({ signature: true, text: false }, grey)));
  ok(marked(grey), 'dark grey, made for a white page, is marked like a quote');
  ok(/insertedSignatureNode = host\.lastElementChild;\s*markUnreadableText\(ed\)/.test(src), 'also when it is put in after the message opened');
}

console.log('the theme changes while writing');
theme = LIGHT;
ctx.markUnreadableText(ed);
ok(!marked(black), 'black on white needs no help');
const pale = node({ color: 'rgb(250, 250, 250)' });
ctx.markUnreadableText(editor(node({ quote: true, text: false }, pale)));
ok(marked(pale), 'and white text in the light theme does');

console.log('what is sent');
theme = DARK;
ctx.markUnreadableText(ed);
const merged = node({ style: { color: BLACK, '-webkit-text-fill-color': DARK.fg, 'caret-color': DARK.fg } });
const only = node({ style: { '-webkit-text-fill-color': DARK.fg } });
const theirs = node({ style: { color: BLACK, '-webkit-text-fill-color': 'rgb(200, 0, 0)' } });
const out = editor(node({ quote: true, text: false }, black, merged, only, theirs));
ctx.stripQuoteMarks(out);
ok(!marked(black), 'no mark');
ok(merged.getAttribute('style') === `color: ${BLACK};`, 'nor the theme\'s colour the browser wrote while merging two paragraphs', merged.getAttribute('style'));
ok(only.getAttribute('style') === null, 'without leaving an empty style behind');
ok(theirs.getAttribute('style').includes('rgb(200, 0, 0)'), 'but a mail that uses the property itself keeps it');

console.log('wiring');
ok(/function getBody\(\)[\s\S]{0,700}cloneNode\(true\);\s*stripQuoteMarks\(out\)/.test(src), 'getBody() strips the copy it hands to send and autosave');
ok(!/\[data-hmelj-fg\][^{]*\{[^}]*[{;\s]color:/.test(css), 'app.css never sets color itself, which would reach the children and the copied text');
ok(css.indexOf('[data-hmelj-fg] *') < css.indexOf('[data-hmelj-fg] {'), 'the rule that stops at the marked element comes first, so a marked child still wins');

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
