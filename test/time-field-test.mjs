// Time fields that follow Settings › Time format (public/js/timeField.js).
//
//   node test/time-field-test.mjs
//
// <input type="time"> and datetime-local show the clock the way the BROWSER's
// language does, whatever Hmelj is set to. These fields are plain text, shown
// and read by the setting.
import fs from 'fs';
import vm from 'vm';

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  ✓ ' + m); } else { fail++; console.log('  ✗ ' + m); } };

const fields = {};
const listeners = {};
const ctx = {
  state: { settings: { timeFormat: '24' } },
  window: {},
  CSS: { escape: (s) => s },
  document: {
    addEventListener: (t, f) => { listeners[t] = f; },
    querySelector: (sel) => fields[sel.slice(1)] || null,
  },
};
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(new URL('../public/js/timeField.js', import.meta.url), 'utf8'), ctx);
const T = ctx.window.TimeField;

console.log('reading what was typed');
for (const [typed, want] of [['14:30', '14:30'], ['1430', '14:30'], ['930', '09:30'], ['9', '09:00'], ['9:5', '09:05'],
  ['14.30', '14:30'], ['2:30 PM', '14:30'], ['2:30pm', '14:30'], ['2 pm', '14:00'], ['12 am', '00:00'], ['12:15 PM', '12:15'],
  ['2:30 p.m.', '14:30'], ['', ''], ['  ', '']]) {
  ok(T.parse(typed) === want, `"${typed}" → "${want}"`);
}
for (const bad of ['25:00', '12:60', '13 pm', '0 am', 'noon', '1:2:3', '123456']) ok(T.parse(bad) === null, `"${bad}" is not a time`);

console.log('\nshown by the setting');
ok(T.format('14:30') === '14:30' && T.format('09:05') === '09:05', '24-hour');
ctx.state.settings.timeFormat = '12';
ok(T.format('14:30') === '2:30 PM' && T.format('00:10') === '12:10 AM' && T.format('12:00') === '12:00 PM', '12-hour');
ok(/placeholder="2:30 PM" value="9:00 AM"/.test(T.html('09:00')), 'the field is drawn in the setting, placeholder included');
ctx.state.settings.timeFormat = '24';
ok(/placeholder="14:30" value="09:00"/.test(T.html('09:00')), 'and in 24-hour');

console.log('\nleaving the field rewrites it, or marks it');
{
  const cls = new Set();
  const el = { value: '1430', matches: () => true, classList: { toggle: (c, on) => (on ? cls.add(c) : cls.delete(c)) }, setAttribute() {} };
  listeners.focusout({ target: el });
  ok(el.value === '14:30' && !cls.has('invalid'), '1430 becomes 14:30');
  el.value = '29:99';
  listeners.focusout({ target: el });
  ok(el.value === '29:99' && cls.has('invalid'), 'nonsense is left as typed and marked');
}

console.log('\na dialog does not close on a time it cannot read');
{
  const mk = (value, extra = {}) => ({ value, hidden: false, disabled: false, classList: { add() {} }, setAttribute() {}, focus() {}, select() {}, ...extra });
  const press = (fields, ev = {}) => {
    const modal = { querySelectorAll: () => fields };
    let stopped = false;
    listeners.click({ type: 'click', target: { closest: (s) => (s === '.dialog' ? modal : s.includes('[data-value="ok"]') ? {} : null) },
      preventDefault() {}, stopImmediatePropagation() { stopped = true; }, ...ev });
    return stopped;
  };
  ok(press([mk('25:00')]), 'OK with "25:00" is held back');
  ok(!press([mk('14:30'), mk('')]), 'a readable or empty time lets it through');
  ok(!press([mk('zz', { hidden: true })]), 'a hidden field (all-day event) does not count');
}

console.log('\na date and a time, read as one instant');
{
  const html = T.dateTimeHtml('x', new Date(2026, 11, 24, 18, 5).getTime());
  ok(html.includes('id="x-date" value="2026-12-24"') && html.includes('value="18:05"'), 'drawn from an instant');
  ok(T.dateTimeHtml('y', null).includes('id="y-date" value=""'), 'null leaves both empty');
  fields['x-date'] = { value: '2026-12-24' }; fields['x-time'] = { value: '6:05 pm' };
  ok(T.readDateTime('x') === new Date(2026, 11, 24, 18, 5).getTime(), 'read back in local time');
  fields['x-time'] = { value: '' };
  ok(T.readDateTime('x') === new Date(2026, 11, 24).getTime(), 'a date with no time is midnight');
  fields['x-date'] = { value: '' };
  ok(T.readDateTime('x') === null, 'both empty is "not set"');
  fields['x-time'] = { value: '10:00' };
  ok(Number.isNaN(T.readDateTime('x')), 'a time with no date cannot be read');
  fields['x-date'] = { value: '2026-12-24' }; fields['x-time'] = { value: '99' };
  ok(Number.isNaN(T.readDateTime('x')), 'nor can a bad time');
}

console.log('\nnothing still uses the browser\'s own time pickers');
{
  const dir = new URL('../public/js/', import.meta.url);
  const left = fs.readdirSync(dir).filter((f) => f.endsWith('.js'))
    .filter((f) => /type="(time|datetime-local)"|type = '(time|datetime-local)'|'datetime-local'/.test(
      fs.readFileSync(new URL(f, dir), 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '')));
  ok(!left.length, left.length ? `still there: ${left.join(', ')}` : 'none left');
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
