// Hmelj — "Unread first": which half of the list a row belongs to, and the one
// row that is allowed to stay where it is while it is being read.
//
// Pure functions over plain values, so the two cases that matter can be tested
// without a browser (test/unread-first-list-test.mjs).
//
// ── The one row that is held ──────────────────────────────────────────────
// The server orders a folder unread-first (cache.js#pageMessages), so a message
// read since the list was drawn belongs further down — with more than a page of
// unread mail, on a LATER page. Opening a message marks it read after a moment,
// and the next refresh of the list would then drop the message being read out
// from under the reader.
//
// Only the message OPEN in the reading pane is held against that, and only in
// the view it was opened from (folder, account, page, search and filters — see
// app.js#listView). Holding more than that cannot work: a row missing from a
// fresh page may have moved to a later page, or may have been deleted or moved
// on another device, and the page alone cannot tell which — so anything else
// that went missing has to go. The open message is the exception because the
// reader is looking at it; once it is closed, or another one is opened, or the
// list is refreshed by hand, it takes its real place like any other row.
const UnreadFirst = (() => {
  /** Is `key` the held row? `sticky` is {key, view} or null, recorded when an
   *  unread message was opened; `view` is the view on screen; `openKey` the
   *  message open in the reading pane now. */
  function isHeld(key, { sticky, view, openKey }) {
    return !!sticky && sticky.key === key && sticky.view === view && openKey === key;
  }

  /** Does this row go in the top half? */
  function inUnreadHalf(m, { isUnread, keyOf, ...held }) {
    return isUnread(m) || isHeld(keyOf(m), held);
  }

  /** Stable split of an already-sorted list: unread half, then read half, each
   *  keeping the order it came in. */
  function split(sorted, ctx) {
    const top = [];
    const rest = [];
    for (const m of sorted) (inUnreadHalf(m, ctx) ? top : rest).push(m);
    return [...top, ...rest];
  }

  /**
   * A fresh page from the server, with the held row carried over from the rows
   * on screen if the server put it somewhere else.
   *
   * `current` are the rows on screen and `currentView` the view THEY were
   * loaded for, which is not always the view on screen: right after a folder
   * switch the old folder's rows are still in place until the new page
   * arrives. Nothing is carried unless those rows, the new page and the held
   * row all belong to the same view.
   */
  function keepOpenRow(fresh, current, { keyOf, sticky, view, currentView, openKey }) {
    if (!isHeld(sticky?.key, { sticky, view, openKey })) return fresh;
    if (currentView !== view) return fresh;
    if (fresh.some((m) => keyOf(m) === sticky.key)) return fresh;
    const row = current.find((m) => keyOf(m) === sticky.key);
    // A conversation row is keyed by its newest message, so a reply arriving
    // (or the newest being deleted) gives the same conversation a new key. It
    // is on the page already; carrying the old row over would show it twice.
    const convo = row?.threadUids && row.threadId;
    if (convo && fresh.some((m) => m.threadUids && m.threadId === convo && m.account?.id === row.account?.id)) return fresh;
    return row ? [...fresh, row] : fresh;
  }

  return { isHeld, inUnreadHalf, split, keepOpenRow };
})();
window.UnreadFirst = UnreadFirst;
