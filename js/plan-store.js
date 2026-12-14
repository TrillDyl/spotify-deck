// Plan's data: the calendars, a cache of their events, and an outbox of edits still to send.
//
// - The cache (deck.plan) covers the days Plan can show, so Plan opens instantly and works offline.
// - Edits change the cache at once and go into the outbox (deck.plan.outbox), which is sent one
//   edit at a time, in order, and retried with backoff when the network or Google fails.
// - Patches carry the event's etag. If it changed elsewhere (412), Google's version wins.
// - Blocks are events in a calendar of the deck's own called "Deck", tagged
//   extendedProperties.private.deck = '1' (plus deckPreset and deckSound).
var PlanStore = (function () {
  var KEY = 'deck.plan';
  var OUTBOX_KEY = 'deck.plan.outbox';
  var CALS_EVERY_MS = 6 * 60 * 60 * 1000;
  var BACKOFF_FIRST_MS = 5000, BACKOFF_MAX_MS = 5 * 60 * 1000;
  var DECK_NAME = 'Deck';
  var MAX_CALENDARS = 10;
  // Google's event colours (colorId 1–11), so blocks look the same here and in Google Calendar.
  var COLORS = { 1: '#7986cb', 2: '#33b679', 3: '#8e24aa', 4: '#e67c73', 5: '#f6bf26', 6: '#f4511e',
    7: '#039be5', 8: '#616161', 9: '#3f51b5', 10: '#0b8043', 11: '#d50000' };
  var RRULES = { daily: 'RRULE:FREQ=DAILY', weekdays: 'RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR', weekly: 'RRULE:FREQ=WEEKLY' };

  var api = null;
  var onChange = function () {};
  var notice = function () {};  // a message for the person at the deck
  var data = null;    // { cals, deckCal, events, from, to, syncedAt, calsAt, error }
  var outbox = [];    // [{ kind, key|id, cal, body, etag, tries, nextAt, sending }]
  var syncing = null, flushing = false, seq = 0;
  var needSync = false;  // something changed in Google because of us: fetch again soon

  function read(key, fallback) {
    try { var v = JSON.parse(localStorage.getItem(key)); return v || fallback; } catch (e) { return fallback; }
  }
  function write(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) {}
  }
  function save() {
    write(KEY, data);
    write(OUTBOX_KEY, outbox.map(function (op) {
      var c = {};
      Object.keys(op).forEach(function (k) { if (k !== 'sending') c[k] = op[k]; });
      return c;
    }));
  }
  function changed() { save(); onChange(); }

  function timeZone() {
    try { return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined; } catch (e) { return undefined; }
  }

  // ---- Google's events → the deck's -----------------------------------------
  function parseTime(t) {
    if (!t) return NaN;
    if (t.dateTime) return Date.parse(t.dateTime);
    var m = /^(\d{4})-(\d\d)-(\d\d)$/.exec(t.date || '');
    return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getTime() : NaN;
  }

  // null for what Plan doesn't show: cancelled, declined, and Google's "working location" markers.
  function normalize(raw, cal) {
    if (!raw || raw.status === 'cancelled' || raw.eventType === 'workingLocation') return null;
    var me = (raw.attendees || []).filter(function (a) { return a.self; })[0];
    if (me && me.responseStatus === 'declined') return null;
    var start = parseTime(raw.start), end = parseTime(raw.end);
    if (isNaN(start) || isNaN(end)) return null;
    var priv = (raw.extendedProperties && raw.extendedProperties.private) || {};
    var sound = null;
    try { sound = priv.deckSound ? JSON.parse(priv.deckSound) : null; } catch (e) {}
    return {
      id: raw.id,
      cal: cal.id,
      title: raw.summary || (cal.deck ? 'Block' : '(No title)'),
      start: start,
      end: Math.max(end, start),
      allDay: !raw.start.dateTime,
      block: !!cal.deck,
      preset: priv.deckPreset || '',
      sound: sound,
      colorId: raw.colorId || '',
      color: COLORS[raw.colorId] || cal.color || '#039be5',
      free: raw.transparency === 'transparent',
      recurring: !!raw.recurringEventId,
      etag: raw.etag || ''
    };
  }

  // The deck's block → the body Google wants.
  function toGoogle(b) {
    var tz = timeZone(), body = {};
    if ('title' in b) body.summary = b.title;
    if ('start' in b) body.start = { dateTime: new Date(b.start).toISOString(), timeZone: tz };
    if ('end' in b) body.end = { dateTime: new Date(b.end).toISOString(), timeZone: tz };
    if ('colorId' in b) body.colorId = b.colorId || null;
    if ('preset' in b || 'sound' in b) {
      var priv = { deck: '1' };
      if ('preset' in b) priv.deckPreset = b.preset || '';
      if ('sound' in b) priv.deckSound = b.sound ? JSON.stringify({ uri: b.sound.uri, name: b.sound.name }) : '';
      body.extendedProperties = { private: priv };
    }
    if (b.repeat && RRULES[b.repeat]) body.recurrence = [RRULES[b.repeat]];
    return body;
  }

  // ---- reading ----------------------------------------------------------------
  function between(from, to) {
    return data.events.filter(function (ev) { return ev.end > from && ev.start < to; });
  }

  function byId(id) {
    for (var i = 0; i < data.events.length; i++) if (data.events[i].id === id) return data.events[i];
    return null;
  }

  function status() {
    return {
      connected: !!api && DeckGoogle.status() === 'ok',
      syncedAt: data.syncedAt || 0,
      pending: outbox.length,
      error: data.error || '',
      hasDeckCal: !!data.deckCal
    };
  }

  // ---- syncing ------------------------------------------------------------------
  function shownCalendars(list) {
    var cals = [];
    list.forEach(function (c) {
      if (c.id === data.deckCal) return;
      if (c.hidden || c.selected === false) return;
      cals.push({ id: c.id, name: c.summaryOverride || c.summary || '', color: c.backgroundColor || '', primary: !!c.primary });
    });
    cals.sort(function (a, b) { return (b.primary ? 1 : 0) - (a.primary ? 1 : 0); });
    return cals.slice(0, MAX_CALENDARS);
  }

  // The Deck calendar: the one saved here, or one called Deck that we own, or a new one.
  function ensureCalendars(list) {
    if (!data.deckCal || !list.some(function (c) { return c.id === data.deckCal; })) {
      var found = list.filter(function (c) { return (c.summary === DECK_NAME) && c.accessRole === 'owner'; })[0];
      data.deckCal = found ? found.id : '';
    }
    var deckColor = '#039be5';
    list.forEach(function (c) { if (c.id === data.deckCal && c.backgroundColor) deckColor = c.backgroundColor; });
    var ready = data.deckCal ? Promise.resolve() : api.createCalendar(DECK_NAME, timeZone()).then(function (c) {
      data.deckCal = c.id;
      DeckLog.add('google', 'Made the Deck calendar');
    });
    return ready.then(function () {
      data.cals = [{ id: data.deckCal, name: DECK_NAME, color: deckColor, deck: true }].concat(shownCalendars(list));
      data.calsAt = Date.now();
    });
  }

  // Fetch the calendars (every few hours) and every event in [from, to).
  function sync(from, to) {
    if (!api || DeckGoogle.status() !== 'ok') return Promise.resolve(false);
    if (syncing) return syncing;
    var now = Date.now();
    var cals = data.cals && data.cals.length && now - data.calsAt < CALS_EVERY_MS
      ? Promise.resolve() : api.listCalendars().then(ensureCalendars);
    syncing = cals.then(function () {
      return Promise.all(data.cals.map(function (c) {
        return api.listEvents(c.id, from, to).then(function (items) {
          return items.map(function (raw) { return normalize(raw, c); }).filter(Boolean);
        }, function (err) {
          if (err.status === 404 && c.deck) data.calsAt = 0;  // the Deck calendar was deleted: find or make it again
          return null;  // keep what's cached for this calendar
        });
      }));
    }).then(function (perCal) {
      merge(perCal, from, to);
      data.syncedAt = Date.now();
      data.error = '';
      changed();
      return true;
    }, function (err) {
      data.error = err && err.status === 0 ? 'offline' : 'error';
      changed();
      return false;
    }).then(function (ok) {
      syncing = null;
      flush(Date.now());
      return ok;
    });
    return syncing;
  }

  // Replace the cached events of each fetched calendar, keeping edits that haven't been sent yet.
  function merge(perCal, from, to) {
    var pending = {}, deleted = {};
    outbox.forEach(function (op) {
      if (op.kind === 'delete') deleted[op.id] = true;
      else pending[op.kind === 'insert' ? op.key : op.id] = true;
    });
    var fetched = {};
    data.cals.forEach(function (c, i) { if (perCal[i]) fetched[c.id] = perCal[i]; });
    var keep = data.events.filter(function (ev) {
      if (pending[ev.id]) return true;
      if (!fetched[ev.cal]) return ev.end > from && ev.start < to;
      return false;
    });
    var kept = {};
    keep.forEach(function (ev) { kept[ev.id] = true; });
    Object.keys(fetched).forEach(function (cal) {
      fetched[cal].forEach(function (ev) { if (!kept[ev.id] && !deleted[ev.id]) keep.push(ev); });
    });
    data.events = keep;
    data.from = from;
    data.to = to;
  }

  // ---- editing ------------------------------------------------------------------
  // b: { title, start, end, preset, colorId, sound, repeat }. Returns the new block.
  function create(b) {
    var key = 'local-' + Date.now().toString(36) + '-' + (++seq);
    var ev = {
      id: key, cal: data.deckCal || '', title: b.title || 'Block', start: b.start, end: b.end, allDay: false,
      block: true, preset: b.preset || '', sound: b.sound || null, colorId: b.colorId || '',
      color: COLORS[b.colorId] || '#039be5', free: false, recurring: !!(b.repeat && RRULES[b.repeat]), etag: '', local: true
    };
    data.events.push(ev);
    outbox.push({ kind: 'insert', key: key, body: toGoogle({ title: ev.title, start: b.start, end: b.end, colorId: b.colorId, preset: b.preset, sound: b.sound, repeat: b.repeat }), tries: 0, nextAt: 0 });
    changed();
    flush(Date.now());
    return ev;
  }

  // changes: any of title, start, end, preset, colorId, sound.
  function update(id, changes) {
    var ev = byId(id);
    if (!ev || !ev.block) return null;
    Object.keys(changes).forEach(function (k) { ev[k] = changes[k]; });
    if ('colorId' in changes) ev.color = COLORS[changes.colorId] || '#039be5';
    var body = toGoogle(changes);
    var waiting = outbox.filter(function (op) { return !op.sending && (op.key === id || op.id === id) && op.kind !== 'delete'; })[0];
    if (waiting) {
      Object.keys(body).forEach(function (k) { waiting.body[k] = body[k]; });
    } else {
      outbox.push({ kind: 'patch', id: id, cal: ev.cal, body: body, etag: ev.etag, tries: 0, nextAt: 0 });
    }
    changed();
    flush(Date.now());
    return ev;
  }

  function remove(id) {
    var ev = byId(id);
    if (!ev || !ev.block) return;
    data.events = data.events.filter(function (e) { return e !== ev; });
    var insertWaiting = outbox.some(function (op) { return op.kind === 'insert' && op.key === id && !op.sending; });
    outbox = outbox.filter(function (op) { return op.sending || (op.key !== id && op.id !== id); });
    if (!insertWaiting) outbox.push({ kind: 'delete', id: id, cal: ev.cal, etag: ev.etag, tries: 0, nextAt: 0 });
    changed();
    flush(Date.now());
  }

  // ---- sending ------------------------------------------------------------------
  function send(op) {
    if (op.kind === 'insert') return api.insertEvent(data.deckCal, op.body);
    if (op.kind === 'patch') return api.patchEvent(op.cal || data.deckCal, op.id, op.body, op.etag);
    return api.deleteEvent(op.cal || data.deckCal, op.id);
  }

  // Sends the outbox in order, one edit at a time, until it's empty or something has to wait.
  function flush(now) {
    if (flushing || !api || !outbox.length || DeckGoogle.status() !== 'ok') return Promise.resolve();
    var op = outbox[0];
    if (op.nextAt > now) return Promise.resolve();
    if (!data.deckCal) { sync(data.from || now, data.to || now + PlanLayout.DAY); return Promise.resolve(); }
    flushing = true;
    op.sending = true;
    return send(op).then(function (res) {
      done(op);
      if (data.error === 'offline') data.error = '';
      if (op.kind === 'insert' && res && res.id) {
        var ev = byId(op.key);
        if (ev) { ev.id = res.id; ev.etag = res.etag || ''; ev.cal = data.deckCal; ev.local = false; }
        outbox.forEach(function (o) { if (o.id === op.key) { o.id = res.id; o.etag = res.etag || ''; } });
        if (op.body.recurrence) needSync = true;  // Google makes the repeats: fetch them
      } else if (op.kind === 'patch' && res) {
        var p = byId(op.id);
        if (p) p.etag = res.etag || p.etag;
        outbox.forEach(function (o) { if (o.id === op.id && o !== op) o.etag = res.etag || o.etag; });
      }
      return true;
    }, function (err) {
      op.sending = false;
      var s = err.status;
      if (s === 0 || s === 429 || s >= 500 || err.code === 'network') {
        op.tries++;
        op.nextAt = Date.now() + Math.min(BACKOFF_MAX_MS, BACKOFF_FIRST_MS * Math.pow(2, op.tries - 1));
        if (s === 0) data.error = 'offline';
        return false;
      }
      if (err.code === 'logged_out' || err.code === 'bad_secret') return false;
      // 412: changed in Google since we read it. 404/410: already gone. Anything else won't work
      // by trying again. Drop it; the next sync brings back Google's version.
      done(op);
      if (s !== 404 && s !== 410) {
        data.error = s === 412 ? 'conflict' : 'rejected';
        needSync = true;
        notice(s === 412 ? 'That block changed in Google Calendar meanwhile, so Google’s version was kept'
          : 'Google didn’t accept that change');
      }
      return true;
    }).then(function (more) {
      flushing = false;
      changed();
      if (more) return flush(Date.now());
    });
  }

  function done(op) {
    outbox = outbox.filter(function (o) { return o !== op; });
  }

  // ---- setup ----------------------------------------------------------------------
  function init(a, change, tell) {
    api = a;
    onChange = change || function () {};
    notice = tell || function () {};
    data = read(KEY, {});
    data = {
      cals: data.cals || [], deckCal: data.deckCal || '', events: data.events || [],
      from: data.from || 0, to: data.to || 0, syncedAt: data.syncedAt || 0, calsAt: data.calsAt || 0, error: ''
    };
    outbox = read(OUTBOX_KEY, []);
  }

  // Forget everything (Google disconnected).
  function clear() {
    data = { cals: [], deckCal: '', events: [], from: 0, to: 0, syncedAt: 0, calsAt: 0, error: '' };
    outbox = [];
    changed();
  }

  return {
    COLORS: COLORS,
    init: init,
    clear: clear,
    sync: sync,
    flush: flush,
    between: between,
    byId: byId,
    calendars: function () { return data.cals; },
    status: status,
    wantsSync: function () { var w = needSync; needSync = false; return w; },
    create: create,
    update: update,
    remove: remove,
    _normalize: normalize,
    _toGoogle: toGoogle,
    _outbox: function () { return outbox; }
  };
})();
