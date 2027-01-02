// A mail wider than the phone wraps instead of running off the right edge
// (the relaxFixedWidths / fitLeftover block in public/js/messageFrame.js).
//
// The block runs inside the message frame, so it is lifted out of the page the
// module builds and run here against a few elements with a width, which is all
// it looks at. Whether a browser then lays the text out again is the browser's
// business; which elements are touched, and which are left alone, is ours.
//
//   node test/narrow-mail-test.mjs
import fs from 'node:fs';
import vm from 'node:vm';

const src = fs.readFileSync(new URL('../public/js/messageFrame.js', import.meta.url), 'utf8');
const from = src.indexOf('\nvar fit = 1;');
const block = from < 0 ? 'var fit = 1;' : src.slice(from, src.indexOf('\n})();', from) + 6);

let pass = 0, fail = 0;
const ok = (c, m, e = '') => { if (c) { pass++; console.log('  ✓ ' + m); } else { fail++; console.log('  ✗ ' + m + (e ? ' — ' + e : '')); } };

/** `wide` is what the element measures until its width is capped, `least` what
 *  its content needs even then. */
function el({ wide, least = 0, css = {}, cell = false, clip = false, parent = null }) {
  const set = {};
  return {
    set, parentElement: parent, least, clip,
    css: { display: 'block', minWidth: '0px', maxWidth: 'none', marginLeft: '0px', marginRight: '0px', overflowX: clip ? 'hidden' : 'visible', ...css },
    style: { setProperty: (k, v) => { set[k] = v; } },
    closest: () => (cell ? {} : null),
    get now() { return 'max-width' in set && (!cell || set.width) ? Math.max(least, Math.min(wide, frame.room)) : wide; },
    get offsetWidth() { return this.now; },
    getBoundingClientRect() { return { right: this.now }; },
  };
}
let frame;
function open(room, els) {
  const on = {};
  const body = {
    style: { zoom: '' }, scrollLeft: 0, querySelectorAll: () => els,
    get clientWidth() { return Math.round(frame.room / (+this.style.zoom || 1)); },
    get scrollWidth() { return Math.max(this.clientWidth, ...els.filter((e) => !e.parentElement?.clip).map((e) => e.now)); },
  };
  frame = { room, body };
  const ctx = vm.createContext({
    document: { body, documentElement: { get clientWidth() { return frame.room; } } },
    window: { addEventListener: (t, fn) => { on[t] = fn; } },
    getComputedStyle: (e) => e.css,
  });
  vm.runInContext(block, ctx);
  return { body, fit: () => ctx.fit, turn: (w) => { frame.room = w; on.resize?.(); } };
}

console.log('a notification mail with a minimum width');
{
  const wrapper = el({ wide: 508, css: { minWidth: '508px', maxWidth: '668px' } }), small = el({ wide: 120, css: { minWidth: '100px' } });
  const f = open(328, [wrapper, small]);
  ok(f.body.scrollWidth === 328, 'fits the phone', String(f.body.scrollWidth));
  ok(wrapper.set['min-width'] === 'min(508px, 100%)' && wrapper.set['max-width'] === 'min(668px, 100%)', 'with limits that still hold when it is turned', JSON.stringify(wrapper.set));
  ok(!Object.keys(small.set).length, 'what already fitted is not touched');
  ok(f.fit() === 1, 'and the text keeps its size');
}

console.log('a newsletter made of fixed tables');
{
  const table = el({ wide: 600, css: { display: 'table', marginLeft: '16px' } }), cell = el({ wide: 600, css: { display: 'table-cell' }, cell: true }), row = el({ wide: 600, css: { display: 'table-row' }, cell: true });
  const f = open(328, [table, cell, row]);
  ok(table.set.width === '100%' && table.set['margin-left'] === 'auto', 'the table gives way, its side margins with it');
  ok(cell.set.width === 'auto', 'so does the cell, where a percentage would cap nothing');
  ok(!Object.keys(row.set).length, 'rows are left to the table');
  void f;
}

console.log('what has to stay as it is');
{
  const strip = el({ wide: 1200, parent: { clip: true, css: { overflowX: 'hidden' } } });
  open(328, [strip]);
  ok(!Object.keys(strip.set).length, 'a carousel that cuts its own overflow');
  const data = el({ wide: 900, least: 900 });
  const f = open(328, [data]);
  ok(f.fit() === 1 && f.body.scrollWidth === 900, 'a data table that wide keeps its size and scrolls');
  const big = el({ wide: 1400 });
  open(1200, [big]);
  ok(!Object.keys(big.set).length, 'anything on a wide screen');
}

console.log('a little too wide whatever is done');
{
  const f = open(328, [el({ wide: 600, least: 359 })]);
  ok(f.fit() > 0.9 && f.fit() < 0.92, 'is zoomed out by that little', String(f.fit()));
  f.turn(700);
  ok(f.fit() === 1, 'and back to normal once there is room');
}

console.log('a frame that has no width yet');
{
  const wrapper = el({ wide: 508, css: { minWidth: '508px' } });
  const f = open(0, [wrapper]);
  ok(!Object.keys(wrapper.set).length, 'nothing is decided');
  f.turn(328);
  ok(f.body.scrollWidth === 328, 'it is done when the width comes');
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
