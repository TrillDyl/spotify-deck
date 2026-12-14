// Where Plan draws things, kept apart from the screen (js/plan.js) so it can be tested.
//
// The overlap rule (Dylan's requirement): a meeting at the same time as a block is drawn ON TOP of
// the block, a little inset, never squeezed into side-by-side columns. So a 10:00 meeting inside a
// 9–12 "Deep work" block sits over the block, and the block still shows down its left edge.
//
// Blocks are the bottom layer and other calendars' events the top one. Within a layer, items go by
// start, longer first. Each gets depth = 1 + the deepest already-placed item it overlaps (0 if
// none), which sets the inset and the stacking order. Two meetings that overlap each other cascade.
// When something covers the top of an item, its label moves down below it (labelAt).
var PlanLayout = (function () {
  var MIN = 60 * 1000;
  var DAY = 24 * 60 * MIN;
  var MIN_VISIBLE = 15 * MIN;  // a 5-minute event is still drawn (and overlaps) as 15 minutes
  var MAX_DEPTH = 4;           // insets stop growing here
  var LABEL_MS = 20 * MIN;     // room a label needs

  function dayStart(ms) {
    var d = new Date(ms);
    return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  }
  function addDays(ms, n) {
    var d = new Date(ms);
    return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n).getTime();
  }

  // Times snap to 15 minutes everywhere. Time zone offsets are whole quarter hours, so snapping in
  // UTC lands on local quarter hours too.
  function snap(ms, stepMin) {
    var step = (stepMin || 15) * MIN;
    return Math.round(ms / step) * step;
  }

  function overlaps(a, b) { return a.s < b.e && b.s < a.e; }

  function order(a, b) {
    return (b.ev.block ? 1 : 0) - (a.ev.block ? 1 : 0) || a.s - b.s || (b.e - b.s) - (a.e - a.s) ||
      (a.ev.id < b.ev.id ? -1 : a.ev.id > b.ev.id ? 1 : 0);
  }

  // How far down from its top an item is hidden by items drawn over it, in ms. A gap shorter than
  // a label (LABEL_MS) doesn't count: the label would only peek out between two cards.
  function coveredTop(it, placed) {
    var c = it.s, grew = true;
    while (grew) {
      grew = false;
      for (var i = 0; i < placed.length; i++) {
        var o = placed[i];
        if (o.depth > it.depth && o.s < c + LABEL_MS && o.e > c && overlaps(o, it)) { c = o.e; grew = true; }
      }
    }
    return Math.min(c, it.e) - it.s;
  }

  // events: [{ id, start, end, allDay, block }]. Returns, for the day that starts at day0:
  //   allDay: the all-day events touching it
  //   timed:  [{ ev, top, height, depth, labelAt }], top and height in minutes from midnight,
  //           clipped to the day, in drawing order (later ones on top). labelAt: minutes from the
  //           item's top to the first spot nothing covers.
  function layoutDay(events, day0) {
    var day1 = addDays(day0, 1);
    var allDay = [], items = [];
    events.forEach(function (ev) {
      if (ev.end <= day0 || ev.start >= day1) return;
      if (ev.allDay) { allDay.push(ev); return; }
      var s = Math.max(ev.start, day0), e = Math.min(Math.max(ev.end, ev.start + MIN_VISIBLE), day1);
      items.push({ ev: ev, s: s, e: e });
    });
    items.sort(order);
    var placed = [];
    items.forEach(function (it) {
      var depth = 0;
      placed.forEach(function (p) { if (overlaps(it, p) && p.depth + 1 > depth) depth = p.depth + 1; });
      it.depth = depth;
      placed.push(it);
    });
    return {
      allDay: allDay,
      timed: placed.map(function (it) {
        return { ev: it.ev, top: (it.s - day0) / MIN, height: (it.e - it.s) / MIN, depth: Math.min(it.depth, MAX_DEPTH),
          labelAt: coveredTop(it, placed) / MIN };
      })
    };
  }

  // What's on now and what's next, for the side panel, the ambient screen and nudges.
  //   block: the Deck block happening now (the latest-starting, if blocks overlap)
  //   event: another calendar's event happening now
  //   next:  the first timed item that starts after now
  function nowAndNext(events, now) {
    var r = { block: null, event: null, next: null };
    events.forEach(function (ev) {
      if (ev.allDay) return;
      if (ev.start <= now && now < ev.end) {
        var key = ev.block ? 'block' : 'event';
        if (!r[key] || ev.start > r[key].start) r[key] = ev;
      } else if (ev.start > now && (!r.next || ev.start < r.next.start || (ev.start === r.next.start && ev.block && !r.next.block))) {
        r.next = ev;
      }
    });
    return r;
  }

  // Focusing on a block runs until the block ends, or until the first meeting inside it starts.
  // Returns { at, meeting } (meeting is null when it's the block's own end).
  function focusUntil(block, events, now) {
    var best = { at: block.end, meeting: null };
    events.forEach(function (ev) {
      if (ev.block || ev.allDay || ev.free) return;
      if (ev.start > now && ev.start < best.at) best = { at: ev.start, meeting: ev };
    });
    return best;
  }

  return {
    MIN: MIN,
    DAY: DAY,
    dayStart: dayStart,
    addDays: addDays,
    snap: snap,
    layoutDay: layoutDay,
    nowAndNext: nowAndNext,
    focusUntil: focusUntil
  };
})();
