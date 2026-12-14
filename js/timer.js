// Focus timer rules, kept apart from the screen (js/focus.js) so they can be tested.
//
// A timer is a plain object, saved in localStorage as deck.timer. Everything is worked out from
// timestamps, never by counting ticks, so it keeps time across the daily reload, a relaunch or a
// tick old Safari skipped. Kinds:
//   cycles     focus and break rounds (a long break every longEvery rounds)
//   countdown  one focus period, e.g. "until this block ends"
//   stopwatch  counts up
// Phases: ready (set up, not started), focus, break, longBreak, done.
// A focus phase that follows a break waits for a tap (waiting: true) unless autoFocus is on, so the
// next round only starts once someone is back at the desk.
var DeckTimer = (function () {
  var KEY = 'deck.timer';
  var LOG_KEY = 'deck.focusLog';
  var DAY_MS = 24 * 60 * 60 * 1000;
  var LOG_DAYS = 90;
  var LOG_MAX = 3000;

  function copy(t) {
    var c = {};
    Object.keys(t).forEach(function (k) { c[k] = t[k]; });
    return c;
  }

  // cfg: { kind, focusMs, breakMs, longBreakMs, rounds, longEvery, autoFocus, label, blockId, until }
  function create(cfg) {
    var kind = cfg.kind === 'countdown' || cfg.kind === 'stopwatch' ? cfg.kind : 'cycles';
    var focusMs = Math.max(1000, cfg.focusMs || 25 * 60000);
    return {
      kind: kind,
      focusMs: focusMs,
      breakMs: kind === 'cycles' ? Math.max(0, cfg.breakMs === undefined ? 5 * 60000 : cfg.breakMs) : 0,
      longBreakMs: kind === 'cycles' ? Math.max(0, cfg.longBreakMs || 0) : 0,
      rounds: kind === 'cycles' ? Math.max(1, cfg.rounds || 4) : 1,
      longEvery: Math.max(1, cfg.longEvery || 4),
      autoFocus: !!cfg.autoFocus,
      label: cfg.label || '',
      blockId: cfg.blockId || null,
      until: cfg.until || '',    // why a countdown ends when it does, e.g. "Standup at 2:00"
      phase: 'ready',
      round: 1,
      running: false,
      waiting: false,
      endsAt: 0,                 // while a countdown phase runs
      leftMs: kind === 'stopwatch' ? 0 : focusMs,  // while it doesn't
      phaseMs: kind === 'stopwatch' ? 0 : focusMs, // the phase's whole length, extra time included
      phaseAt: 0,                // when the current phase began
      elapsedMs: 0,              // stopwatch: time counted before the last start
      startedAt: 0               // stopwatch: when it last started
    };
  }

  function isCountdown(t) { return t.kind !== 'stopwatch'; }

  function left(t, now) {
    if (!isCountdown(t)) return 0;
    return t.running ? Math.max(0, t.endsAt - now) : t.leftMs;
  }

  function elapsed(t, now) {
    if (isCountdown(t)) return t.phaseMs - left(t, now);
    return t.elapsedMs + (t.running ? now - t.startedAt : 0);
  }

  // Focus time done so far in the current phase.
  function focused(t, now) {
    if (!isCountdown(t)) return elapsed(t, now);
    return t.phase === 'focus' ? Math.max(0, elapsed(t, now)) : 0;
  }

  // How much of the phase is left, 1 → 0. A stopwatch goes round once an hour, 0 → 1.
  function remaining(t, now) {
    if (!isCountdown(t)) return (elapsed(t, now) % 3600000) / 3600000;
    return t.phaseMs ? Math.max(0, Math.min(1, left(t, now) / t.phaseMs)) : 0;
  }

  function busy(t) { return !!t && (t.running || t.phase === 'focus' || t.phase === 'break' || t.phase === 'longBreak'); }

  // The phase after this one, and how long it is.
  function following(t) {
    if (t.phase === 'focus' || t.phase === 'ready') {
      if (t.round >= t.rounds) return { phase: 'done', ms: 0, round: t.round };
      var long = t.longBreakMs > 0 && t.round % t.longEvery === 0;
      var ms = long ? t.longBreakMs : t.breakMs;
      if (!ms) return { phase: 'focus', ms: t.focusMs, round: t.round + 1 };
      return { phase: long ? 'longBreak' : 'break', ms: ms, round: t.round };
    }
    return { phase: 'focus', ms: t.focusMs, round: t.round + 1 };
  }

  // Enter the next phase at time `at`. run: whether it starts counting straight away.
  function enter(t, at, run) {
    var f = following(t);
    var n = copy(t);
    n.phase = f.phase;
    n.round = f.round;
    n.phaseMs = f.ms;
    n.phaseAt = at;
    n.waiting = false;
    if (f.phase === 'done') {
      n.running = false;
      n.leftMs = 0;
      return n;
    }
    if (run === undefined) run = f.phase !== 'focus' || t.autoFocus;
    n.running = run;
    n.waiting = !run;
    if (run) n.endsAt = at + f.ms;
    else n.leftMs = f.ms;
    return n;
  }

  // Start a ready (or finished) timer, or carry on a paused one.
  function start(t, now) {
    var n = t.phase === 'done' ? create(t) : copy(t);
    if (n.running) return n;
    if (n.phase === 'ready') { n.phase = 'focus'; n.phaseAt = now; }
    n.running = true;
    n.waiting = false;
    if (isCountdown(n)) n.endsAt = now + n.leftMs;
    else n.startedAt = now;
    return n;
  }

  function pause(t, now) {
    if (!t.running) return t;
    var n = copy(t);
    if (isCountdown(n)) n.leftMs = Math.max(0, n.endsAt - now);
    else n.elapsedMs += now - n.startedAt;
    n.running = false;
    return n;
  }

  function addTime(t, ms, now) {
    if (!isCountdown(t) || t.phase === 'done') return t;
    var n = copy(t);
    n.phaseMs += ms;
    if (n.running) n.endsAt += ms;
    else n.leftMs += ms;
    if (n.phase === 'ready') n.focusMs = n.phaseMs;
    return n;
  }

  // Phases that ran out by `now`. events: { from, to, round, at, focusMs } for each one, oldest
  // first; focusMs is the focus time it completed.
  function advance(t, now) {
    var events = [];
    var n = t;
    while (n.running && isCountdown(n) && now >= n.endsAt) {
      var at = n.endsAt;
      var from = n.phase;
      var done = from === 'focus' ? n.phaseMs : 0;
      n = enter(n, at);
      events.push({ from: from, to: n.phase, round: n.round, at: at, focusMs: done });
    }
    return { timer: n, events: events };
  }

  // Finish the current phase now. A skipped break starts the next focus straight away (whoever
  // skipped it is here).
  function skip(t, now) {
    if (!isCountdown(t) || t.phase === 'ready' || t.phase === 'done') return { timer: t, event: null };
    var from = t.phase;
    var ev = { from: from, at: now, focusMs: focused(t, now) };
    var n = enter(t, now, from === 'focus' ? undefined : true);
    ev.to = n.phase;
    ev.round = n.round;
    return { timer: n, event: ev };
  }

  // Stop altogether. event: the focus time it ends, if any.
  function stop(t, now) {
    var ms = t.phase === 'ready' ? 0 : focused(t, now);
    var fresh = create(t);
    return { timer: fresh, event: ms > 0 ? { from: t.phase, to: 'ready', at: now, focusMs: ms } : null };
  }

  // When the whole session would end if nobody paused it (breaks included; focus rounds that wait
  // for a tap are counted as starting at once). null for a stopwatch.
  function finishAt(t, now) {
    if (!isCountdown(t) || t.phase === 'done') return null;
    var end = now + left(t, now);
    var n = t;
    for (var guard = 0; guard < 100; guard++) {
      var f = following(n);
      if (f.phase === 'done') return end;
      end += f.ms;
      n = { phase: f.phase, round: f.round, rounds: n.rounds, longEvery: n.longEvery, longBreakMs: n.longBreakMs, breakMs: n.breakMs, focusMs: n.focusMs };
    }
    return end;
  }

  // ---- the focus log ----------------------------------------------------------
  // entries: { at, ms, label, blockId }, oldest first.
  function dayKey(ms) {
    var d = new Date(ms);
    return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate();
  }

  function logAdd(log, entry, now) {
    var cutoff = now - LOG_DAYS * DAY_MS;
    var out = log.filter(function (e) { return e.at >= cutoff; });
    if (entry && entry.ms >= 1000) out.push(entry);
    return out.length > LOG_MAX ? out.slice(out.length - LOG_MAX) : out;
  }

  // Focus time on each of the last `days` days, oldest first: [{ key, at, ms }].
  function days(log, now, n) {
    var out = [], index = {};
    var d = new Date(now);
    d.setHours(12, 0, 0, 0);  // noon, so stepping back a day never trips over a clock change
    for (var i = n - 1; i >= 0; i--) {
      var at = d.getTime() - i * DAY_MS;
      var row = { key: dayKey(at), at: at, ms: 0 };
      index[row.key] = row;
      out.push(row);
    }
    log.forEach(function (e) {
      var row = index[dayKey(e.at)];
      if (row) row.ms += e.ms;
    });
    return out;
  }

  function today(log, now) { return days(log, now, 1)[0].ms; }

  function forBlock(log, blockId) {
    return log.reduce(function (sum, e) { return e.blockId === blockId ? sum + e.ms : sum; }, 0);
  }

  // ---- storage ------------------------------------------------------------------
  function read(key, fallback) {
    try { var v = JSON.parse(localStorage.getItem(key)); return v === null ? fallback : v; } catch (e) { return fallback; }
  }
  function write(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) {}
  }

  return {
    create: create,
    start: start,
    pause: pause,
    addTime: addTime,
    advance: advance,
    skip: skip,
    stop: stop,
    left: left,
    elapsed: elapsed,
    focused: focused,
    remaining: remaining,
    busy: busy,
    finishAt: finishAt,
    logAdd: logAdd,
    days: days,
    today: today,
    forBlock: forBlock,
    load: function () { return read(KEY, null); },
    save: function (t) { write(KEY, t); },
    loadLog: function () { return read(LOG_KEY, []); },
    saveLog: function (log) { write(LOG_KEY, log); }
  };
})();
