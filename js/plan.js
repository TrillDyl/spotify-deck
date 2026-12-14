// Plan mode: time blocking on Google Calendar. Data in js/plan-store.js, placement in
// js/plan-layout.js (where the overlap rule lives).
//
// - Day, 3 days or Week. A timeline with a now line; all-day events in a strip above it.
// - Blocks (the Deck calendar) are tinted bands; events from other calendars are solid cards drawn
//   on top of the blocks they fall in. Only blocks can be changed here.
// - Tap an empty slot: a new block. Hold (300 ms) and drag on an empty slot: draw one. Hold a block
//   and drag: move it. Drag its bottom edge: change its length. Tap a block: edit it. Everything
//   snaps to 15 minutes.
// - The side panel: what's on now (with Focus on this), what's next, and today's totals.
// - A nudge banner shows on every screen 2 minutes before a block or meeting starts.
var Plan = (function () {
  var VIEW_KEY = 'deck.planDays';
  var MIN = 60 * 1000, HOUR = 60 * MIN;
  var LONG_PRESS_MS = 300, SLOP = 10;
  // Presets: a name, a Google colour and an optional soundtrack. Edited in Settings → Block presets
  // and kept per device in deck.presets. Blocks remember their preset's id.
  var PRESETS_KEY = 'deck.presets', MAX_PRESETS = 8;
  var DEFAULT_PRESETS = [
    { id: 'deep', name: 'Deep work', colorId: '9' },
    { id: 'admin', name: 'Admin', colorId: '5' },
    { id: 'meet', name: 'Meetings', colorId: '7' },
    { id: 'learn', name: 'Learning', colorId: '3' },
    { id: 'workout', name: 'Workout', colorId: '2' },
    { id: 'break', name: 'Break', colorId: '10' }
  ];
  var PRESETS = loadPresets();
  var LENGTHS = [30, 60, 90, 120];

  var C = DECK_CONFIG;
  var api = null;           // from deck.js: toast, openSheet, closeSheets, bumpSheetTimer, onIOS
  var days = loadDays();
  var anchor = 0;           // the first day shown (local midnight)
  var follow = true;        // anchor follows today (unless someone moved away from it)
  var dirty = true, lastMinute = -1, scrolledFor = '';
  var lastSync = 0, rangeKey = '';
  var drag = null, press = null;
  var draft = null;         // the block being made or edited in the sheet
  var shownEvent = null;    // the event in the info sheet
  var nudged = {}, nudge = null;
  var faded = {};           // meetings the music has already faded for
  var resetArmed = false;
  var deleteArmed = false;

  // ---- small helpers ----------------------------------------------------------
  function $(id) { return document.getElementById(id); }
  function toggle(el, cls, on) { el.classList[on ? 'add' : 'remove'](cls); }
  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  }
  function setText(id, text) {
    var e = $(id);
    if (e._v !== text) { e._v = text; e.textContent = text; }
  }
  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
  function L() { return PlanLayout; }
  function today() { return L().dayStart(Date.now()); }

  function loadDays() {
    try { var d = Number(localStorage.getItem(VIEW_KEY)); if (d === 1 || d === 3 || d === 7) return d; } catch (e) {}
    return 1;
  }

  // 9:30, or 9:30 PM with the half of the day.
  function clock(ms, ampm) {
    var d = new Date(ms), h = d.getHours();
    return ((h % 12) || 12) + ':' + pad2(d.getMinutes()) + (ampm ? (h < 12 ? ' AM' : ' PM') : '');
  }
  function span(s, e) { return clock(s) + ' – ' + clock(e, true); }
  function dur(ms) {
    var m = Math.round(ms / MIN);
    if (m < 60) return m + ' min';
    return Math.floor(m / 60) + ' h' + (m % 60 ? ' ' + (m % 60) + ' min' : '');
  }
  function hourLabel(h) { return h === 0 ? '' : ((h % 12) || 12) + (h < 12 ? ' AM' : ' PM'); }

  function rgb(hex) {
    var m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex || '');
    return m ? [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)] : [3, 155, 229];
  }
  function rgba(hex, a) { var c = rgb(hex); return 'rgba(' + c[0] + ',' + c[1] + ',' + c[2] + ',' + a + ')'; }
  // Solid cards: the colour a little darker, so white text reads on light colours like Banana.
  function solid(hex) { var c = rgb(hex); return 'rgb(' + Math.round(c[0] * 0.72) + ',' + Math.round(c[1] * 0.72) + ',' + Math.round(c[2] * 0.72) + ')'; }

  function loadPresets() {
    var p = null;
    try { p = JSON.parse(localStorage.getItem(PRESETS_KEY)); } catch (e) {}
    p = (p || []).filter(function (x) { return x && x.id && x.name && PlanStore.COLORS[x.colorId]; });
    return p.length ? p.slice(0, MAX_PRESETS) : DEFAULT_PRESETS.map(function (x) { return Object.assign({}, x); });
  }
  function savePresets() {
    try { localStorage.setItem(PRESETS_KEY, JSON.stringify(PRESETS)); } catch (e) {}
    paintPresetChips();
  }

  function presetOf(id) { return PRESETS.filter(function (p) { return p.id === id; })[0] || null; }

  // Week view starts on Monday; the others start today.
  function anchorFor(d) {
    var t = today();
    if (d !== 7) return t;
    var wd = (new Date(t).getDay() + 6) % 7;
    return L().addDays(t, -wd);
  }

  function shown() { return { from: anchor, to: L().addDays(anchor, days) }; }

  // What to fetch: what's on screen, plus yesterday to a week ahead (the panel, nudges, ambient).
  function syncRange() {
    var s = shown(), t = today();
    return { from: Math.min(s.from, L().addDays(t, -1)), to: Math.max(s.to, L().addDays(t, 8)) };
  }

  function connected() { return DeckGoogle.status() === 'ok'; }

  // ---- rendering ----------------------------------------------------------------
  function render(force) {
    if (!api) return;
    if (Shell.view() !== 'plan' && !force) { dirty = true; return; }
    if (drag) { dirty = true; return; }
    dirty = false;
    if (follow && anchor !== anchorFor(days)) anchor = anchorFor(days);

    var st = DeckGoogle.status();
    toggle($('p-wrap'), 'hidden', st !== 'ok');
    toggle($('p-connect'), 'hidden', st === 'ok');
    if (st !== 'ok') { paintConnect(st); return; }

    paintHead();
    var evs = PlanStore.between(anchor, L().addDays(anchor, days));
    paintDays(evs);
    paintCols(evs);
    paintSide();
    scrollToNow();
  }

  function paintHead() {
    var a = new Date(anchor), last = new Date(L().addDays(anchor, days - 1));
    if (days === 1) {
      setText('p-title', a.toLocaleDateString(undefined, { weekday: 'long' }));
      setText('p-sub', a.toLocaleDateString(undefined, { month: 'long', day: 'numeric' }) + (anchor === today() ? ' · Today' : ''));
    } else {
      setText('p-title', a.toLocaleDateString(undefined, a.getFullYear() === new Date().getFullYear() ? { month: 'long' } : { month: 'short', year: 'numeric' }));
      setText('p-sub', a.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) + ' – ' +
        last.toLocaleDateString(undefined, a.getMonth() === last.getMonth() ? { day: 'numeric' } : { month: 'short', day: 'numeric' }));
    }
    Array.prototype.forEach.call(document.querySelectorAll('[data-pdays]'), function (b) {
      toggle(b, 'on', Number(b.getAttribute('data-pdays')) === days);
    });
    toggle($('p-today'), 'on', anchor === anchorFor(days));
    $('p-wrap').setAttribute('data-days', String(days));
  }

  // Day names (when there's more than one day) and all-day events.
  function paintDays(evs) {
    var row = $('p-days'), any = false;
    row.innerHTML = '';
    for (var i = 0; i < days; i++) {
      var day0 = L().addDays(anchor, i), cell = el('div', 'p-day');
      if (days > 1) {
        var d = new Date(day0);
        var head = el('div', 'p-day-head' + (day0 === today() ? ' today' : ''));
        head.appendChild(el('span', 'p-day-name', d.toLocaleDateString(undefined, { weekday: 'short' })));
        head.appendChild(el('b', 'p-day-num', String(d.getDate())));
        cell.appendChild(head);
        any = true;
      }
      var lay = L().layoutDay(evs, day0);
      lay.allDay.slice(0, 2).forEach(function (ev) {
        var pill = el('div', 'p-allday', ev.title);
        pill.style.background = solid(ev.color);
        pill.setAttribute('data-id', ev.id);
        cell.appendChild(pill);
        any = true;
      });
      if (lay.allDay.length > 2) cell.appendChild(el('div', 'p-allday more', '+' + (lay.allDay.length - 2) + ' more'));
      row.appendChild(cell);
    }
    toggle(row, 'hidden', !any);
  }

  function paintCols(evs) {
    var cols = $('p-cols');
    cols.innerHTML = '';
    var step = days === 1 ? 7 : days === 3 ? 10 : 14;  // the inset per level of overlap, in %
    var focusing = Focus.blockId();
    var minPx = ($('p-grid').offsetHeight || 0) / 1440;
    for (var i = 0; i < days; i++) {
      var day0 = L().addDays(anchor, i), col = el('div', 'p-col');
      col.setAttribute('data-i', String(i));
      L().layoutDay(evs, day0).timed.forEach(function (t) { col.appendChild(itemEl(t, step, focusing, minPx)); });
      if (day0 === today()) {
        var line = el('div', 'p-nowline');
        line.id = 'p-nowline';
        col.appendChild(line);
        col.className += ' today';
      }
      cols.appendChild(col);
    }
    paintNowLine();
  }

  function itemEl(t, step, focusing, minPx) {
    var ev = t.ev;
    var d = el('div', 'p-item ' + (ev.block ? 'p-block' : 'p-event') + (t.height < 40 ? ' short' : '') +
      (ev.local ? ' unsent' : '') + (focusing && focusing === ev.id ? ' focusing' : ''));
    d.setAttribute('data-id', ev.id);
    d.style.top = (t.top / 14.4) + '%';
    d.style.height = (t.height / 14.4) + '%';
    d.style.left = (t.depth * step) + '%';
    d.style.zIndex = String(2 + t.depth);
    if (ev.block) {
      d.style.background = rgba(ev.color, 0.26);
      d.style.borderLeftColor = ev.color;
    } else {
      d.style.background = solid(ev.color);
    }
    var text = el('div', 'p-item-text');
    // Something drawn over the top of this item: put the label below it, or leave it out.
    if (t.labelAt > 0) {
      if (t.height - t.labelAt < 15) text.className += ' hidden';
      else {
        if (t.height - t.labelAt < 40) d.className += ' short';
        text.style.marginTop = Math.round(t.labelAt * minPx) + 'px';
      }
    }
    text.appendChild(el('b', 'p-item-title', ev.title));
    text.appendChild(el('span', 'p-item-time', span(ev.start, ev.end)));
    d.appendChild(text);
    if (ev.block) {
      var spent = Focus.focusedOn(ev.id);
      if (spent >= MIN) {
        text.appendChild(el('span', 'p-item-focus', dur(spent) + ' focused'));
        var bar = el('i', 'p-item-bar');
        var f = clamp(spent / Math.max(MIN, ev.end - ev.start), 0, 1);
        bar.style.webkitTransform = bar.style.transform = 'scaleX(' + f + ')';
        bar.style.background = ev.color;
        d.appendChild(bar);
      }
      d.appendChild(el('div', 'p-handle'));
    }
    return d;
  }

  function paintNowLine() {
    var line = $('p-nowline');
    if (!line) return;
    var now = Date.now();
    line.style.top = ((now - today()) / MIN / 14.4) + '%';
  }

  // Show the current hour (or the morning) when a day range first appears.
  function scrollToNow() {
    var key = anchor + ':' + days;
    if (scrolledFor === key) return;
    scrolledFor = key;
    var sc = $('p-scroll'), h = $('p-grid').offsetHeight;
    if (!h) { scrolledFor = ''; return; }
    var s = shown(), now = Date.now();
    var mins = now >= s.from && now < s.to ? (now - today()) / MIN - 90 : 7 * 60;
    sc.scrollTop = Math.max(0, mins / 1440 * h);
  }

  // ---- side panel -------------------------------------------------------------
  function paintSide() {
    var now = Date.now(), t0 = today();
    var around = PlanStore.between(now - L().DAY, now + 2 * L().DAY);
    var nn = L().nowAndNext(around, now);
    var b = nn.block;

    setText('p-now-kicker', b || nn.event ? 'Now' : 'Now · free');
    if (b) {
      setText('p-now-title', b.title);
      setText('p-now-sub', span(b.start, b.end) + ' · ' + dur(b.end - now) + ' left');
      var bar = $('p-now-bar');
      bar.style.background = b.color;
      var f = clamp((now - b.start) / Math.max(MIN, b.end - b.start), 0, 1);
      bar.style.webkitTransform = bar.style.transform = 'scaleX(' + f + ')';
      var spent = Focus.focusedOn(b.id);
      setText('p-now-extra', (nn.event ? 'Also now: ' + nn.event.title + ' until ' + clock(nn.event.end, true) + '. ' : '') +
        (spent >= MIN ? dur(spent) + ' focused on it.' : ''));
      setText('p-now-btn', Focus.blockId() === b.id ? 'Open the timer' : 'Focus on this');
    } else if (nn.event) {
      setText('p-now-title', nn.event.title);
      setText('p-now-sub', 'Until ' + clock(nn.event.end, true));
      setText('p-now-extra', '');
      setText('p-now-btn', 'Plan a block');
    } else {
      setText('p-now-title', 'Nothing planned');
      setText('p-now-sub', 'Plan the next hour?');
      setText('p-now-extra', '');
      setText('p-now-btn', 'Plan a block');
    }
    toggle($('p-now-track'), 'hidden', !b);
    $('p-now-btn').setAttribute('data-act', b ? 'focus' : 'plan');

    var n = nn.next;
    if (n) {
      var inMs = n.start - now;
      var when = inMs < 60 * MIN ? 'in ' + dur(Math.max(MIN, inMs)) :
        L().dayStart(n.start) === t0 ? 'at ' + clock(n.start, true) :
        L().dayStart(n.start) === L().addDays(t0, 1) ? 'tomorrow ' + clock(n.start, true) :
        new Date(n.start).toLocaleDateString(undefined, { weekday: 'short' }) + ' ' + clock(n.start, true);
      setText('p-next-kicker', 'Next · ' + when);
      setText('p-next-title', n.title);
      setText('p-next-sub', span(n.start, n.end));
      $('p-next-dot').style.background = n.color;
    } else {
      setText('p-next-kicker', 'Next');
      setText('p-next-title', 'Nothing else coming up');
      setText('p-next-sub', '');
      $('p-next-dot').style.background = 'transparent';
    }
    $('p-next').setAttribute('data-id', n ? n.id : '');

    var planned = 0;
    PlanStore.between(t0, L().addDays(t0, 1)).forEach(function (ev) {
      if (ev.block && !ev.allDay) planned += Math.min(ev.end, L().addDays(t0, 1)) - Math.max(ev.start, t0);
    });
    setText('p-planned', planned ? dur(planned) : '0 min');
    setText('p-focused', dur(Focus.todayMs()));
    paintSync();
  }

  function paintSync() {
    var s = PlanStore.status(), st = DeckGoogle.status(), text;
    if (st === 'ended') text = 'Google login ended. Pair again from your Mac.';
    else if (s.error === 'offline') text = 'Offline' + (s.pending ? ' · ' + s.pending + (s.pending === 1 ? ' change' : ' changes') + ' waiting' : '');
    else if (s.error === 'conflict') text = 'Changed in Google meanwhile, so Google’s version was kept.';
    else if (s.error === 'rejected') text = 'Google refused a change. Showing Google’s version.';
    else if (s.pending) text = 'Saving ' + s.pending + (s.pending === 1 ? ' change…' : ' changes…');
    else if (!s.syncedAt) text = 'Loading your calendar…';
    else text = 'Synced with Google ' + ago(s.syncedAt);
    setText('p-sync', text);
  }

  function ago(ms) {
    var s = (Date.now() - ms) / 1000;
    return s < 90 ? 'just now' : s < 5400 ? Math.round(s / 60) + ' min ago' : Math.round(s / 3600) + ' h ago';
  }

  // ---- not connected ---------------------------------------------------------------
  function paintConnect(st) {
    var ios = api.onIOS;
    setText('pc-title', st === 'ended' ? 'Google Calendar needs you again' : 'Connect Google Calendar');
    setText('pc-text', ios
      ? 'Plan shows your Google Calendar. Connect it on your Mac: open the deck there, go to Plan and connect. ' +
        'Then, on the Mac, hold the top-left corner for 2 seconds and choose Send login to iPad.'
      : st === 'ended'
        ? 'Google ended the login (or the client secret changed). Connect again, then send the login to the iPad.'
        : 'Plan puts your time blocks in a calendar called Deck, in your Google account, and shows your other calendars around them.');
    toggle($('pc-form'), 'hidden', ios);
    toggle($('pc-fine'), 'hidden', ios);
    $('pc-secret').placeholder = DeckGoogle.hasSecret() ? 'Client secret (saved; paste to change)' : 'Client secret, from Google’s JSON file';
  }

  function onConnect(e) {
    e.preventDefault();
    var input = $('pc-secret'), sec = input.value.trim();
    if (!sec && !DeckGoogle.hasSecret()) { api.toast('Paste the client secret first'); return; }
    input.value = '';
    input.blur();
    DeckGoogle.login(sec || null);
  }

  // ---- gestures on the timeline ----------------------------------------------------
  function point(e) {
    var t = e.touches && e.touches.length ? e.touches[0] : e.changedTouches && e.changedTouches.length ? e.changedTouches[0] : e;
    return { x: t.clientX, y: t.clientY };
  }
  function closest(node, cls) {
    while (node && node !== document) {
      if (node.classList && node.classList.contains(cls)) return node;
      node = node.parentNode;
    }
    return null;
  }

  // The time under a point: { day0, t } (t not snapped).
  function timeAt(p) {
    var r = $('p-cols').getBoundingClientRect();
    var i = clamp(Math.floor((p.x - r.left) / (r.width / days)), 0, days - 1);
    var day0 = L().addDays(anchor, i);
    var mins = clamp((p.y - r.top) / r.height * 1440, 0, 1440);
    var d = new Date(day0);
    return { day0: day0, i: i, t: new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, Math.round(mins)).getTime() };
  }

  var lastTouchAt = 0;
  function fromMouse(e) { return /^mouse/.test(e.type); }
  function ghostMouse(e) { return fromMouse(e) && Date.now() - lastTouchAt < 800; }  // the mouse events a tap makes

  function onDown(e) {
    if (ghostMouse(e) || (fromMouse(e) && e.button)) return;
    if (!fromMouse(e)) lastTouchAt = Date.now();
    if (e.touches && e.touches.length > 1) { cancel(); return; }
    var p = point(e);
    var item = closest(e.target, 'p-item');
    var ev = item ? PlanStore.byId(item.getAttribute('data-id')) : null;
    press = { x: p.x, y: p.y, at: Date.now(), ev: ev, item: item, moved: false };
    if (fromMouse(e)) {
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    }
    if (ev && ev.block && closest(e.target, 'p-handle')) {
      e.preventDefault();  // dragging the edge never scrolls
      begin('resize', p);
      return;
    }
    var mine = press;
    press.timer = setTimeout(function () {
      if (press === mine && !mine.moved) begin(ev ? (ev.block ? 'move' : 'info') : 'draw', { x: mine.x, y: mine.y });
    }, LONG_PRESS_MS);
  }

  function onMove(e) {
    if (ghostMouse(e)) return;
    var p = point(e);
    if (drag) {
      e.preventDefault();
      drag.last = p;
      update(p);
      autoScroll(p);
      return;
    }
    if (press && (Math.abs(p.x - press.x) > SLOP || Math.abs(p.y - press.y) > SLOP)) {
      press.moved = true;  // a scroll, not a press
      clearTimeout(press.timer);
    }
  }

  function onUp(e) {
    if (fromMouse(e)) {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      if (ghostMouse(e)) return;
    }
    if (drag) {
      if (e.cancelable) e.preventDefault();
      finish();
      press = null;
      return;
    }
    if (!press) return;
    clearTimeout(press.timer);
    var pr = press;
    press = null;
    if (pr.moved || pr.done) return;
    if (e.cancelable) e.preventDefault();  // no click after: the tap is handled here
    tap(pr);
  }

  function cancel() {
    if (press) clearTimeout(press.timer);
    press = null;
    if (drag) {
      if (drag.mode === 'draw' && drag.el.parentNode) drag.el.parentNode.removeChild(drag.el);
      drag = null;
      stopScroll();
      render(true);
    }
  }

  function tap(pr) {
    if (pr.ev) return pr.ev.block ? openEdit(pr.ev) : openEvent(pr.ev);
    var t = timeAt({ x: pr.x, y: pr.y }).t;
    var start = Math.floor(t / (15 * MIN)) * 15 * MIN;
    openCreate(start, start + HOUR);
  }

  function begin(mode, p) {
    var pr = press;
    if (pr) pr.done = true;
    if (mode === 'info') { openEvent(pr.ev); return; }
    var t = timeAt(p);
    drag = { mode: mode, ev: pr.ev, el: pr.item, last: p };
    if (mode === 'draw') {
      var a = Math.floor(t.t / (15 * MIN)) * 15 * MIN;
      drag.anchor = a;
      drag.s = a;
      drag.e = a + 30 * MIN;
      var g = el('div', 'p-item p-block p-ghost');
      var c = (PlanStore.COLORS[PRESETS[0].colorId]);
      g.style.background = rgba(c, 0.35);
      g.style.borderLeftColor = c;
      g.appendChild(el('div', 'p-item-text'));
      $('p-cols').children[t.i].appendChild(g);
      drag.el = g;
    } else {
      drag.s = pr.ev.start;
      drag.e = pr.ev.end;
      // Where the finger is on the block, so it doesn't jump when the drag starts.
      drag.offset = mode === 'resize' ? t.t - pr.ev.end : t.t - pr.ev.start;
    }
    toggle(drag.el, 'lifted', true);
    drag.el.style.left = '0';
    drag.el.style.zIndex = '50';
    var bubble = el('div', 'p-drag-time');
    drag.el.appendChild(bubble);
    drag.bubble = bubble;
    toggle($('p-cols'), 'dragging', true);
    update(p);
  }

  function update(p) {
    var t = timeAt(p), q = 15 * MIN, d = drag;
    if (d.mode === 'move') {
      var len = d.ev.end - d.ev.start;
      var s = L().snap(t.t - d.offset);
      s = clamp(s, t.day0, L().addDays(t.day0, 1) - len);
      d.s = s;
      d.e = s + len;
      var col = $('p-cols').children[t.i];
      if (d.el.parentNode !== col) col.appendChild(d.el);
    } else if (d.mode === 'resize') {
      d.e = clamp(L().snap(t.t - d.offset), d.s + q, L().addDays(L().dayStart(d.s), 1));
    } else {
      var day0 = L().dayStart(d.anchor);
      var b = clamp(L().snap(t.t), day0, L().addDays(day0, 1));
      d.s = Math.min(d.anchor, b);
      d.e = Math.max(d.anchor + q, b);
      if (b < d.anchor) d.e = d.anchor + q;
    }
    var top = (d.s - L().dayStart(d.s)) / MIN, h = (d.e - d.s) / MIN;
    d.el.style.top = (top / 14.4) + '%';
    d.el.style.height = (h / 14.4) + '%';
    d.bubble.textContent = span(d.s, d.e) + ' · ' + dur(d.e - d.s);
  }

  // Near the top or bottom while dragging: scroll the timeline.
  var scrollTimer = null, scrollV = 0;
  function autoScroll(p) {
    var r = $('p-scroll').getBoundingClientRect(), zone = r.height * 0.12;
    scrollV = p.y < r.top + zone ? -Math.ceil((r.top + zone - p.y) / 4) : p.y > r.bottom - zone ? Math.ceil((p.y - r.bottom + zone) / 4) : 0;
    if (scrollV && !scrollTimer) {
      scrollTimer = setInterval(function () {
        if (!drag || !scrollV) return stopScroll();
        $('p-scroll').scrollTop += scrollV;
        update(drag.last);
      }, 30);
    }
  }
  function stopScroll() { clearInterval(scrollTimer); scrollTimer = null; scrollV = 0; }

  function finish() {
    var d = drag;
    drag = null;
    stopScroll();
    toggle($('p-cols'), 'dragging', false);
    if (d.mode === 'draw') {
      if (d.el.parentNode) d.el.parentNode.removeChild(d.el);
      openCreate(d.s, d.e);
    } else if (d.s !== d.ev.start || d.e !== d.ev.end) {
      PlanStore.update(d.ev.id, { start: d.s, end: d.e });
    }
    render(true);
  }

  // ---- the block sheet ----------------------------------------------------------
  function openCreate(start, end) {
    if (!connected()) { api.toast('Connect Google Calendar first'); return; }
    draft = { id: null, title: '', preset: PRESETS[0].id, colorId: PRESETS[0].colorId, start: start, end: end, repeat: '', sound: PRESETS[0].sound || null };
    $('pb-name').value = '';
    paintDraft();
    api.openSheet('pblock');
  }

  function openEdit(ev) {
    var p = presetOf(ev.preset);
    draft = { id: ev.id, title: ev.title, preset: ev.preset, colorId: ev.colorId || (p ? p.colorId : ''),
      start: ev.start, end: ev.end, repeat: '', sound: ev.sound, recurring: ev.recurring };
    $('pb-name').value = p && ev.title === p.name ? '' : ev.title;
    paintDraft();
    api.openSheet('pblock');
  }

  function reopenDraft() {
    paintDraft();
    api.openSheet('pblock');
  }

  function paintDraft() {
    var d = draft, p = presetOf(d.preset);
    deleteArmed = false;
    setText('pb-head', d.id ? 'Edit block' : 'New block');
    setText('pb-when', new Date(d.start).toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' }));
    $('pb-name').placeholder = p ? p.name : 'What’s this block for?';
    Array.prototype.forEach.call(document.querySelectorAll('[data-pbpreset]'), function (b) {
      toggle(b, 'on', b.getAttribute('data-pbpreset') === d.preset);
    });
    setText('pb-start', clock(d.start, true));
    setText('pb-end', clock(d.end, true));
    setText('pb-len', dur(d.end - d.start));
    Array.prototype.forEach.call(document.querySelectorAll('[data-pblen]'), function (b) {
      toggle(b, 'on', Number(b.getAttribute('data-pblen')) * MIN === d.end - d.start);
    });
    Array.prototype.forEach.call(document.querySelectorAll('[data-pbrep]'), function (b) {
      toggle(b, 'on', b.getAttribute('data-pbrep') === d.repeat);
    });
    toggle($('pb-repeat-row'), 'hidden', !!d.id);
    setText('pb-recurring', d.recurring ? 'This block repeats. Changes here apply to this day only.' : '');
    setText('pb-soundval', d.sound ? d.sound.name : 'Focus soundtrack');
    toggle($('pb-delete'), 'hidden', !d.id);
    setText('pb-delete', 'Delete block');
    toggle($('pb-focus'), 'hidden', !d.id || d.end <= Date.now());
    setText('pb-save', d.id ? 'Save' : 'Add block');
  }

  function draftTitle() {
    var p = presetOf(draft.preset);
    return $('pb-name').value.trim().slice(0, 80) || (p ? p.name : 'Block');
  }

  function stepDraft(key, delta) {
    var d = draft, q = delta * MIN;
    var day0 = L().dayStart(d.start), day1 = L().addDays(day0, 1);
    if (key === 'start') {
      var len = d.end - d.start;
      d.start = clamp(d.start + q, day0, day1 - len);
      d.end = d.start + len;
    } else {
      d.end = clamp(d.end + q, d.start + 15 * MIN, day1);
    }
    paintDraft();
  }

  function saveDraft() {
    var d = draft;
    if (!d) return null;
    var changes = { title: draftTitle(), start: d.start, end: d.end, preset: d.preset, colorId: d.colorId, sound: d.sound };
    var ev = d.id ? PlanStore.update(d.id, changes) : PlanStore.create(Object.assign({ repeat: d.repeat }, changes));
    draft = null;
    api.closeSheets();
    render(true);
    return ev;
  }

  function onDelete() {
    if (!deleteArmed) { deleteArmed = true; setText('pb-delete', 'Tap again to delete'); return; }
    PlanStore.remove(draft.id);
    draft = null;
    api.closeSheets();
    render(true);
  }

  // ---- the event sheet (other calendars: read-only) ----------------------------------
  function openEvent(ev) {
    shownEvent = ev;
    var cal = PlanStore.calendars().filter(function (c) { return c.id === ev.cal; })[0];
    setText('pe-title', ev.title);
    setText('pe-when', ev.allDay
      ? new Date(ev.start).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' }) + ' · all day'
      : new Date(ev.start).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' }) + ' · ' + span(ev.start, ev.end));
    setText('pe-cal', cal ? cal.name : '');
    $('pe-dot').style.background = ev.color;
    toggle($('pe-focus'), 'hidden', ev.allDay || ev.start <= Date.now());
    setText('pe-focus', 'Focus until it starts (' + clock(ev.start, true) + ')');
    api.openSheet('pevent');
  }

  // ---- focus ------------------------------------------------------------------------
  function focusOn(block) {
    var now = Date.now();
    if (Focus.blockId() === block.id) { Shell.setMode('focus'); return; }
    var u = L().focusUntil(block, PlanStore.between(now, block.end), now);
    Focus.startBlock({
      label: block.title,
      blockId: block.id,
      endsAt: u.at,
      until: u.meeting ? 'until ' + u.meeting.title + ' at ' + clock(u.at, true) : 'until the block ends at ' + clock(u.at, true),
      soundtrack: block.sound || (presetOf(block.preset) || {}).sound || null
    });
    Shell.setMode('focus');
  }

  function focusBefore(ev) {
    Focus.startBlock({ label: '', blockId: null, endsAt: ev.start, until: 'until ' + ev.title + ' at ' + clock(ev.start, true) });
    Shell.setMode('focus');
  }

  // ---- presets -------------------------------------------------------------------------
  function paintPresetChips() {
    var box = $('pb-presets');
    if (!box) return;
    box.innerHTML = '';
    PRESETS.forEach(function (p) {
      var b = el('button', 'p-preset');
      b.setAttribute('data-pbpreset', p.id);
      var dot = el('i', 'p-dot');
      dot.style.background = PlanStore.COLORS[p.colorId];
      b.appendChild(dot);
      b.appendChild(el('span', '', p.name));
      b.addEventListener('click', function () {
        // The preset's soundtrack comes along, unless the block has one of its own.
        var old = presetOf(draft.preset);
        if (!draft.sound || (old && old.sound && draft.sound.uri === old.sound.uri)) draft.sound = p.sound || null;
        draft.preset = p.id;
        draft.colorId = p.colorId;
        paintDraft();
      });
      box.appendChild(b);
    });
  }

  function openPresets() {
    resetArmed = false;
    paintPresets();
    api.openSheet('ppresets');
    $('pp-list').parentNode.scrollTop = 0;
  }

  function paintPresets() {
    var ul = $('pp-list');
    ul.innerHTML = '';
    PRESETS.forEach(function (p) {
      var li = el('li', 'pp-row');
      var color = el('button', 'pp-color');
      color.setAttribute('aria-label', 'Change colour');
      var dot = el('i', 'p-dot');
      dot.style.background = PlanStore.COLORS[p.colorId];
      color.appendChild(dot);
      color.addEventListener('click', function () {
        p.colorId = String(Number(p.colorId) % 11 + 1);
        dot.style.background = PlanStore.COLORS[p.colorId];
        savePresets();
      });
      var name = el('input', 'p-input pp-name');
      name.type = 'text';
      name.maxLength = 40;
      name.value = p.name;
      name.setAttribute('autocomplete', 'off');
      name.setAttribute('autocorrect', 'off');
      name.addEventListener('input', function () {
        api.bumpSheetTimer();
        var v = name.value.trim();
        if (v) { p.name = v; savePresets(); }
      });
      name.addEventListener('blur', function () {
        if (!name.value.trim()) name.value = p.name;
        window.scrollTo(0, 0);
      });
      var sound = el('button', 'pp-sound', p.sound ? p.sound.name : 'No soundtrack');
      sound.addEventListener('click', function () {
        Browse.choosePlaylist(p.name + ' soundtrack', p.sound || null, function (pl) {
          p.sound = pl;
          savePresets();
          openPresets();
        });
      });
      li.appendChild(color);
      li.appendChild(name);
      li.appendChild(sound);
      if (PRESETS.length > 1) {
        var del = el('button', 'ctl pp-del');
        del.setAttribute('aria-label', 'Remove ' + p.name);
        del.innerHTML = '<svg viewBox="0 0 24 24"><path d="M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z"/></svg>';
        del.addEventListener('click', function () {
          PRESETS.splice(PRESETS.indexOf(p), 1);
          savePresets();
          paintPresets();
        });
        li.appendChild(del);
      }
      ul.appendChild(li);
    });
    toggle($('pp-add'), 'hidden', PRESETS.length >= MAX_PRESETS);
    setText('pp-reset', resetArmed ? 'Tap again to reset' : 'Back to the defaults');
  }

  function addPreset() {
    if (PRESETS.length >= MAX_PRESETS) return;
    var used = PRESETS.map(function (p) { return p.colorId; });
    var free = Object.keys(PlanStore.COLORS).filter(function (c) { return used.indexOf(c) < 0; })[0] || '1';
    PRESETS.push({ id: 'p' + Date.now().toString(36), name: 'New preset', colorId: free });
    savePresets();
    paintPresets();
    var inputs = document.querySelectorAll('#pp-list .pp-name');
    var last = inputs[inputs.length - 1];
    if (last) { last.focus(); last.select(); }
  }

  function resetPresets() {
    if (!resetArmed) { resetArmed = true; paintPresets(); return; }
    resetArmed = false;
    PRESETS = DEFAULT_PRESETS.map(function (x) { return Object.assign({}, x); });
    try { localStorage.removeItem(PRESETS_KEY); } catch (e) {}
    paintPresetChips();
    paintPresets();
  }

  // ---- a meeting starting fades the music (Settings → When a meeting starts) -----------
  function checkMeetingFade(now) {
    if (!api.setting || api.setting('meetFade') !== 1 || !window.DeckMusic || !DeckMusic.playing()) return;
    var starting = PlanStore.between(now - MIN, now + 1000).filter(function (ev) {
      return !ev.block && !ev.allDay && !ev.free && ev.start <= now && now - ev.start < MIN && !faded[ev.id + ev.start];
    });
    if (!starting.length) return;
    starting.forEach(function (ev) { faded[ev.id + ev.start] = true; });
    DeckMusic.fadeOut(null);
    api.toast(starting[0].title + ' is starting, so the music is fading out');
  }

  // ---- nudges -------------------------------------------------------------------------
  function checkNudge(now) {
    if (nudge && now > nudge.hideAt) hideNudge();
    if (nudge || Shell.view() === 'login') return;
    var soon = PlanStore.between(now, now + C.NUDGE_BEFORE_MS).filter(function (ev) {
      return !ev.allDay && !ev.free && ev.start > now && ev.start <= now + C.NUDGE_BEFORE_MS &&
        !nudged[ev.id + ev.start] && Focus.blockId() !== ev.id;
    });
    if (!soon.length) return;
    soon.sort(function (a, b) { return a.start - b.start || (b.block ? 1 : 0) - (a.block ? 1 : 0); });
    var ev = soon[0];
    soon.forEach(function (e) { if (e.start === ev.start) nudged[e.id + e.start] = true; });
    nudge = { ev: ev, hideAt: ev.start + MIN };
    setText('nudge-text', ev.title + ' starts at ' + clock(ev.start, true));
    $('nudge-dot').style.background = ev.color;
    toggle($('nudge-focus'), 'hidden', !ev.block);
    toggle($('nudge'), 'hidden', false);
    toggle(document.body, 'has-nudge', true);
  }

  function hideNudge() {
    nudge = null;
    toggle($('nudge'), 'hidden', true);
    toggle(document.body, 'has-nudge', false);
  }

  // ---- time passing ------------------------------------------------------------------
  function tick(now) {
    if (!api) return;
    if (connected()) {
      var view = Shell.view();
      var every = view === 'plan' || view === 'ambient' ? C.PLAN_SYNC_MS : C.PLAN_SYNC_IDLE_MS;
      var r = syncRange(), key = r.from + ':' + r.to;
      if (PlanStore.wantsSync() || key !== rangeKey || now - lastSync > every) {
        lastSync = now;
        rangeKey = key;
        PlanStore.sync(r.from, r.to);
      }
      PlanStore.flush(now);
      checkNudge(now);
      checkMeetingFade(now);
    }
    var minute = Math.floor(now / MIN);
    if (Shell.view() === 'plan' && (dirty || minute !== lastMinute)) {
      lastMinute = minute;
      render();
    }
  }

  // The ambient clock's lines: the block on now, and what's next.
  function ambientLines() {
    if (!connected()) return [];
    var now = Date.now(), lines = [];
    var nn = L().nowAndNext(PlanStore.between(now - L().DAY, now + L().DAY), now);
    if (nn.block) lines.push({ kind: 'plan', text: nn.block.title + ' · until ' + clock(nn.block.end, true) });
    if (nn.next && nn.next.start - now < 3 * HOUR) lines.push({ kind: 'plan', text: 'Next: ' + nn.next.title + ' at ' + clock(nn.next.start, true) });
    return lines;
  }

  // ---- setup ---------------------------------------------------------------------------
  function setDays(d) {
    days = d;
    try { localStorage.setItem(VIEW_KEY, String(d)); } catch (e) {}
    follow = true;
    anchor = anchorFor(d);
    render(true);
  }

  function go(dir) {
    if (!dir) { follow = true; anchor = anchorFor(days); }
    else { follow = false; anchor = L().addDays(anchor, dir * days); }
    if (anchor === anchorFor(days)) follow = true;
    render(true);
  }

  function each(sel, fn) {
    Array.prototype.forEach.call(document.querySelectorAll(sel), function (b) {
      b.addEventListener('click', function () { fn(b); });
    });
  }

  function init(a) {
    api = a;
    anchor = anchorFor(days);
    PlanStore.init(GCal, function () {
      dirty = true;
      if (Shell.view() === 'plan' && !drag) render();
    }, api.toast);

    var cols = $('p-cols');
    cols.addEventListener('touchstart', onDown);
    cols.addEventListener('touchmove', onMove, { passive: false });
    cols.addEventListener('touchend', onUp);
    cols.addEventListener('touchcancel', cancel);
    cols.addEventListener('mousedown', onDown);
    $('p-days').addEventListener('click', function (e) {
      var pill = closest(e.target, 'p-allday');
      var ev = pill && PlanStore.byId(pill.getAttribute('data-id'));
      if (ev) ev.block ? openEdit(ev) : openEvent(ev);
    });

    // Hour labels, made once.
    var hours = $('p-hours');
    for (var h = 1; h < 24; h++) {
      var lab = el('span', 'p-hour', hourLabel(h));
      lab.style.top = (h / 24 * 100) + '%';
      hours.appendChild(lab);
    }

    each('[data-pdays]', function (b) { setDays(Number(b.getAttribute('data-pdays'))); });
    each('[data-pnav]', function (b) { go(Number(b.getAttribute('data-pnav'))); });
    $('p-now-btn').addEventListener('click', function () {
      var now = Date.now(), nn = L().nowAndNext(PlanStore.between(now - L().DAY, now + L().DAY), now);
      if (this.getAttribute('data-act') === 'focus' && nn.block) return focusOn(nn.block);
      var s = Math.ceil(now / (15 * MIN)) * 15 * MIN;
      openCreate(s, s + HOUR);
    });
    $('p-next').addEventListener('click', function () {
      var ev = PlanStore.byId(this.getAttribute('data-id'));
      if (ev) ev.block ? openEdit(ev) : openEvent(ev);
    });
    $('pc-form').addEventListener('submit', onConnect);

    // The block sheet.
    paintPresetChips();
    each('[data-pbstep]', function (b) {
      var parts = b.getAttribute('data-pbstep').split(':');
      stepDraft(parts[0], Number(parts[1]));
    });
    each('[data-pblen]', function (b) {
      draft.end = Math.min(draft.start + Number(b.getAttribute('data-pblen')) * MIN, L().addDays(L().dayStart(draft.start), 1));
      paintDraft();
    });
    each('[data-pbrep]', function (b) { draft.repeat = b.getAttribute('data-pbrep'); paintDraft(); });
    $('pb-sound').addEventListener('click', function () {
      var keep = draft;
      Browse.choosePlaylist('Block soundtrack', draft.sound, function (pl) {
        draft = keep;
        draft.sound = pl;
        reopenDraft();
      });
    });
    $('pb-save').addEventListener('click', saveDraft);
    $('presets-btn').addEventListener('click', openPresets);
    $('pp-add').addEventListener('click', addPreset);
    $('pp-reset').addEventListener('click', resetPresets);
    $('pb-form').addEventListener('submit', function (e) { e.preventDefault(); $('pb-name').blur(); });
    $('pb-name').addEventListener('input', function () { api.bumpSheetTimer(); });
    $('pb-name').addEventListener('blur', function () { window.scrollTo(0, 0); });
    $('pc-secret').addEventListener('blur', function () { window.scrollTo(0, 0); });
    $('pb-delete').addEventListener('click', onDelete);
    $('pb-focus').addEventListener('click', function () {
      var ev = saveDraft();
      if (ev) focusOn(ev);
    });
    $('pe-focus').addEventListener('click', function () {
      var ev = shownEvent;
      api.closeSheets();
      if (ev) focusBefore(ev);
    });

    // The nudge banner.
    $('nudge-focus').addEventListener('click', function () {
      var ev = nudge && nudge.ev;
      hideNudge();
      if (ev) focusOn(PlanStore.byId(ev.id) || ev);
    });
    $('nudge-close').addEventListener('click', hideNudge);

    window.addEventListener('online', function () { lastSync = 0; });
  }

  return {
    init: init,
    tick: tick,
    render: function () { render(true); },
    busy: function () { return !!drag || !!press; },
    ambientLines: ambientLines,
    status: function () {
      var s = PlanStore.status();
      return { google: DeckGoogle.status(), syncedAt: s.syncedAt, pending: s.pending, error: s.error };
    }
  };
})();
