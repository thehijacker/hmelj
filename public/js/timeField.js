// Hmelj — time fields that follow Settings › General › Time format.
//
// <input type="time"> and type="datetime-local" draw the clock the way the
// BROWSER's language does: an English browser shows AM/PM whatever Hmelj is
// set to, a Slovenian one never does. So a time is typed into a plain text
// field instead, shown as 14:30 or 2:30 PM by the setting, and read back as
// 'HH:MM'. Dates keep the browser's own <input type="date">, which is fine to
// read either way and brings its calendar popup with it.
//
// Lenient on the way in: 1430, 14.30, 9, 9:5, 2:30pm, 2 PM all read. In
// 12-hour mode a time typed without AM/PM is read as written (3:00 is 03:00);
// leaving the field rewrites it in the set format, so what was understood is
// on screen before anything is saved.
const TimeField = (() => {
  const twelve = () => (typeof state !== 'undefined' && state.settings?.timeFormat === '12');
  const pad = (n) => String(n).padStart(2, '0');
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

  /** 'HH:MM' from whatever was typed; '' for an empty field; null when it is
   *  not a time. */
  function parse(text) {
    const s = String(text ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
    if (!s) return '';
    const m = /^(\d{1,2})(?:[:.h ]?(\d{2}))?\s*([ap])?\.?\s*m?\.?$/.exec(s)
      || /^(\d{1,2})[:.](\d{1})\s*([ap])?\.?\s*m?\.?$/.exec(s);
    if (!m) return null;
    let h = +m[1];
    const min = m[2] === undefined ? 0 : +m[2];
    if (m[3]) {
      if (h < 1 || h > 12) return null;
      h = (h % 12) + (m[3] === 'p' ? 12 : 0);
    }
    if (h > 23 || min > 59) return null;
    return `${pad(h)}:${pad(min)}`;
  }

  /** 'HH:MM' as the setting shows it. */
  function format(hhmm) {
    const m = /^(\d{2}):(\d{2})$/.exec(hhmm || '');
    if (!m) return '';
    if (!twelve()) return hhmm;
    const h = +m[1];
    return `${h % 12 || 12}:${m[2]} ${h < 12 ? 'AM' : 'PM'}`;
  }

  /** A time field. `value` is 'HH:MM' or ''; `attrs` is extra markup
   *  (id, class, disabled…) written into the tag as given. */
  function html(value = '', attrs = '') {
    const ph = twelve() ? '2:30 PM' : '14:30';
    return `<input type="text" data-hm-time inputmode="text" autocomplete="off" spellcheck="false" size="8"
      placeholder="${ph}" value="${esc(format(value))}" ${attrs}>`;
  }

  /** The field's time as 'HH:MM', '' when empty, null when unreadable. */
  const read = (el) => parse(el?.value);

  /** Date + time for one instant: ids `${id}-date` and `${id}-time`. `ms` null
   *  leaves both empty. */
  function dateTimeHtml(id, ms, { dateAttrs = '', timeAttrs = '' } = {}) {
    let day = '', time = '';
    if (ms != null && Number.isFinite(+ms)) {
      const d = new Date(+ms);
      day = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
      time = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
    }
    return `<span class="hm-datetime"><input type="date" id="${esc(id)}-date" value="${day}" ${dateAttrs}>${
      html(time, `id="${esc(id)}-time" ${timeAttrs}`)}</span>`;
  }

  /** The instant in a dateTimeHtml pair: epoch ms, null when both are empty,
   *  NaN when it cannot be read (a date with no time counts as midnight). */
  function readDateTime(id, root = document) {
    const day = root.querySelector(`#${CSS.escape(id)}-date`)?.value || '';
    const time = read(root.querySelector(`#${CSS.escape(id)}-time`));
    if (!day && !time) return null;
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
    if (!m || time === null) return NaN;
    const [hh, mm] = (time || '00:00').split(':').map(Number);
    return new Date(+m[1], +m[2] - 1, +m[3], hh, mm).getTime();
  }

  // Bound once for the whole page, so a field in any dialog drawn later gets it
  // without each caller remembering to.
  document.addEventListener('focusout', (e) => {
    const el = e.target;
    if (!el?.matches?.('input[data-hm-time]')) return;
    const t = parse(el.value);
    el.classList.toggle('invalid', t === null);
    el.setAttribute('aria-invalid', String(t === null));
    if (t) el.value = format(t);
  });
  // A dialog's OK (button or Enter) with a time it cannot read stays open, the
  // field marked and focused. Without this the caller's "not a valid date"
  // toast came AFTER the dialog had closed — and in the event editor that
  // threw away the title, the attendees and the notes over one typo. Capture
  // phase on the document, so it runs before dialog.js's own handlers.
  const blockBadTime = (e) => {
    const modal = e.target?.closest?.('.dialog');
    if (!modal) return;
    const isOk = e.type === 'click'
      ? !!e.target.closest('.dialog-buttons [data-value="ok"]')
      : e.key === 'Enter' && e.target.tagName !== 'TEXTAREA' && !e.target.closest('.dialog-buttons');
    if (!isOk) return;
    const bad = [...modal.querySelectorAll('input[data-hm-time]')]
      .find((el) => !el.hidden && !el.disabled && parse(el.value) === null);
    if (!bad) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    bad.classList.add('invalid');
    bad.setAttribute('aria-invalid', 'true');
    bad.focus();
    bad.select?.();
  };
  document.addEventListener('click', blockBadTime, true);
  document.addEventListener('keydown', blockBadTime, true);
  document.addEventListener('input', (e) => {
    if (e.target?.matches?.('input[data-hm-time].invalid') && parse(e.target.value) !== null) {
      e.target.classList.remove('invalid');
      e.target.setAttribute('aria-invalid', 'false');
    }
  });

  return { parse, format, html, read, dateTimeHtml, readDateTime };
})();
window.TimeField = TimeField;
