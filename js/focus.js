// Focus mode: the timer's screen, its chime, the focus log, and its links to the music.
// The rules live in js/timer.js; this keeps one DeckTimer object, saves it on every change, and
// works out what happened since the last tick from timestamps.
//
// Music (DeckMusic, from js/deck.js):
//   - starting focus plays the focus soundtrack, unless other music is already playing and
//     "If music's playing" is set to keep it
//   - when focus ends the music fades out, then pauses, keeps playing, or switches to the break
//     playlist (the Breaks setting)
//   - the next focus round brings the soundtrack back, or resumes what was paused
// The disc is two half-discs turned with transform, so the always-running animation stays on
// transform and opacity.
var Focus = (function () {
  var CFG_KEY = 'deck.focusCfg';
  var MUSIC_KEY = 'deck.focusMusic';
  var STALE_MS = 90 * 1000;  // older phase ends (found after a reload) are logged, but make no sound
  var PRESETS = { p25: [25, 5], p50: [50, 10], p90: [90, 20] };
  var TIMER_CHIPS = [5, 15, 30, 60];

  var api = null;    // from deck.js: toast, openSheet
  var timer = null;
  var cfg = null;    // { kind, focusMin, breakMin, rounds, timerMin, label }
  var music = null;  // { soundtrack, breaks: 'pause' | 'keep' | 'playlist', breakList, keep: true }
  var log = [];
  var ours = false;          // the deck started what's playing (soundtrack or break playlist)
  var blockSound = null;     // a Plan block's own soundtrack, while focusing on it
  var pausedByUs = false;    // the deck paused the music at the end of focus
  var statsKey = '', lastDrift = 0;

  function $(id) { return document.getElementById(id); }
  function toggle(el, cls, on) { el.classList[on ? 'add' : 'remove'](cls); }
  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  function minute() { return window.DECK_FAST_MINUTE || DECK_CONFIG.TIMER_MINUTE_MS || 60000; }

  function read(key, fallback) {
    try { var v = JSON.parse(localStorage.getItem(key)); return v && typeof v === 'object' ? v : fallback; } catch (e) { return fallback; }
  }
  function write(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) {}
  }

  // ---- setup ----------------------------------------------------------------
  function fromCfg() {
    var m = minute();
    return DeckTimer.create({
      kind: cfg.kind,
      focusMs: (cfg.kind === 'countdown' ? cfg.timerMin : cfg.focusMin) * m,
      breakMs: cfg.breakMin * m,
      longBreakMs: cfg.rounds >= 4 ? cfg.breakMin * 3 * m : 0,
      rounds: cfg.rounds,
      label: cfg.label
    });
  }

  function setCfg(changes) {
    Object.keys(changes).forEach(function (k) { cfg[k] = changes[k]; });
    write(CFG_KEY, cfg);
    if (!DeckTimer.busy(timer)) { timer = fromCfg(); save(); }
    render();
  }

  function save() { DeckTimer.save(timer); }

  // ---- time passing ---------------------------------------------------------
  function tick(now) {
    if (!timer) return;
    var r = DeckTimer.advance(timer, now);
    if (r.events.length) {
      timer = r.timer;
      save();
      r.events.forEach(function (ev) { onPhaseEnd(ev, now - ev.at < STALE_MS); });
    }
    if (Shell.view() === 'focus') render();
  }

  // ev: { from, to, focusMs, at }. live: it just happened, rather than while the deck was away.
  function onPhaseEnd(ev, live) {
    if (ev.focusMs) addLog(ev.focusMs, ev.at);
    Shell.activity();
    if (!live) return;
    flash(ev.to === 'focus' ? 'focus' : ev.to === 'done' ? 'done' : 'break');
    chime(ev.to === 'focus' ? 'up' : ev.to === 'done' ? 'done' : 'down');
    if (ev.from === 'focus') musicAtFocusEnd(ev.to);
    else if (ev.to === 'focus' && timer.running) musicAtFocusStart();
  }

  function addLog(ms, at) {
    log = DeckTimer.logAdd(log, { at: at, ms: ms, label: timer.label || '', blockId: timer.blockId }, Date.now());
    DeckTimer.saveLog(log);
    statsKey = '';
  }

  // ---- controls -------------------------------------------------------------
  function onMain() {
    unlockAudio();
    var now = Date.now();
    if (timer.running) {
      timer = DeckTimer.pause(timer, now);
    } else {
      var starting = timer.phase === 'ready' || timer.phase === 'done' || timer.waiting;
      if (timer.phase === 'done') { timer = fromCfg(); blockSound = null; }
      timer.label = cfg.label;
      timer = DeckTimer.start(timer, now);
      if (starting && timer.phase === 'focus') musicAtFocusStart();
    }
    save();
    Shell.activity();
    render();
  }

  function onStop() {
    var s = DeckTimer.stop(timer, Date.now());
    if (s.event) addLog(s.event.focusMs, s.event.at);
    timer = fromCfg();
    blockSound = null;
    save();
    render();
  }

  function onSkip() {
    unlockAudio();
    var s = DeckTimer.skip(timer, Date.now());
    if (!s.event) return;
    timer = s.timer;
    save();
    if (s.event.focusMs) addLog(s.event.focusMs, s.event.at);
    if (s.event.from === 'focus') musicAtFocusEnd(s.event.to);
    else if (timer.phase === 'focus' && timer.running) musicAtFocusStart();
    render();
  }

  function onPlus() {
    timer = DeckTimer.addTime(timer, 5 * minute(), Date.now());
    if (timer.phase === 'ready') setCfg(cfg.kind === 'countdown' ? { timerMin: cfg.timerMin + 5 } : { focusMin: cfg.focusMin + 5 });
    save();
    render();
  }

  // Focus on a Plan block (or until a meeting): one countdown that ends when the block does, or
  // when the first meeting inside it starts. b: { label, blockId, endsAt, until, soundtrack }
  function startBlock(b) {
    unlockAudio();
    var now = Date.now();
    if (DeckTimer.busy(timer)) {
      var s = DeckTimer.stop(timer, now);
      if (s.event) addLog(s.event.focusMs, s.event.at);
    }
    timer = DeckTimer.create({ kind: 'countdown', focusMs: Math.max(60000, b.endsAt - now), label: b.label, blockId: b.blockId, until: b.until || '' });
    timer = DeckTimer.start(timer, now);
    blockSound = b.soundtrack || null;
    save();
    musicAtFocusStart();
    Shell.activity();
    render();
  }

  // Focus time spent on a block so far, the running round included.
  function focusedOn(blockId) {
    var ms = DeckTimer.forBlock(log, blockId);
    if (timer && timer.blockId === blockId) ms += DeckTimer.focused(timer, Date.now());
    return ms;
  }

  // ---- music ----------------------------------------------------------------
  function musicAtFocusStart() {
    var M = window.DeckMusic;
    if (!M) return;
    var track = (timer && timer.blockId && blockSound) || music.soundtrack;
    var playing = M.playing();
    if (track) {
      if (M.context() === track.uri) { if (!playing) M.resume(); }
      else if (!playing || ours || !music.keep) M.playContext(track.uri, track.name);
      ours = true;
    } else if (pausedByUs && !playing) {
      M.resume();
    }
    pausedByUs = false;
  }

  function musicAtFocusEnd(to) {
    var M = window.DeckMusic;
    if (!M || !M.playing()) return;
    if (to !== 'done' && music.breaks === 'keep') return;
    if (to !== 'done' && music.breaks === 'playlist' && music.breakList) {
      M.fadeOut(music.breakList);
      ours = true;
      return;
    }
    M.fadeOut(null);
    pausedByUs = true;
  }

  // The Focus music sheet, and choosing its playlists (then back to the sheet).
  function openMusic() {
    paintMusic();
    api.openSheet('fmusic');
  }

  function saveMusic() {
    write(MUSIC_KEY, music);
    paintMusic();
  }

  function chooseSoundtrack() {
    Browse.choosePlaylist('Focus soundtrack', music.soundtrack, function (pl) {
      music.soundtrack = pl;
      saveMusic();
      openMusic();
    });
  }

  function chooseBreakList() {
    Browse.choosePlaylist('Break playlist', music.breakList, function (pl) {
      music.breakList = pl;
      music.breaks = pl ? 'playlist' : music.breaks === 'playlist' ? 'pause' : music.breaks;
      saveMusic();
      openMusic();
    });
  }

  function setBreaks(value) {
    if (value === 'playlist' && !music.breakList) return chooseBreakList();
    music.breaks = value;
    saveMusic();
  }

  // ---- chime ----------------------------------------------------------------
  // Web Audio only plays after a tap has unlocked it, so every tap on this screen unlocks it again
  // (Safari 12 can lose it between taps, WebKit bug 190410). The tones are made here, so nothing has
  // to load.
  var audio = null;
  function unlockAudio() {
    var Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    try {
      if (!audio) audio = new Ctx();
      if (audio.state === 'suspended' && audio.resume) audio.resume();
      var src = audio.createBufferSource();
      src.buffer = audio.createBuffer(1, 1, 22050);
      src.connect(audio.destination);
      src.start(0);
    } catch (e) {}
  }

  function chime(kind) {
    if (!audio) return;
    var notes = { down: [784, 523], up: [523, 784], done: [523, 659, 784] }[kind] || [659];
    try {
      var t0 = audio.currentTime + 0.05;
      notes.forEach(function (f, i) {
        var at = t0 + i * 0.32;
        [1, 2.01].forEach(function (mult, j) {
          var osc = audio.createOscillator();
          var gain = audio.createGain();
          osc.type = 'sine';
          osc.frequency.value = f * mult;
          gain.gain.setValueAtTime(0.0001, at);
          gain.gain.exponentialRampToValueAtTime(j ? 0.06 : 0.3, at + 0.02);
          gain.gain.exponentialRampToValueAtTime(0.0001, at + 1.6);
          osc.connect(gain);
          gain.connect(audio.destination);
          osc.start(at);
          osc.stop(at + 1.7);
        });
      });
    } catch (e) {}
  }

  // A few soft pulses of colour over the whole screen, so the change is seen without sound.
  function flash(kind) {
    var f = $('flash');
    f.setAttribute('data-kind', kind);
    toggle(f, 'on', false);
    void f.offsetWidth;  // restart the animation
    toggle(f, 'on', true);
  }

  // ---- drawing --------------------------------------------------------------
  function fmt(ms) {
    var s = Math.max(0, Math.ceil(ms / 1000));
    var h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60);
    return (h ? h + ':' + pad2(m) : m) + ':' + pad2(s % 60);
  }

  function clockAt(ms) {
    var d = new Date(ms);
    return ((d.getHours() % 12) || 12) + ':' + pad2(d.getMinutes());
  }

  function duration(ms) {
    var mins = Math.round(ms / 60000);
    if (mins < 60) return mins + ' min';
    return Math.floor(mins / 60) + ' h' + (mins % 60 ? ' ' + (mins % 60) + ' min' : '');
  }

  function phaseName(t) {
    if (t.phase === 'ready') return { cycles: 'Ready', countdown: 'Timer', stopwatch: 'Stopwatch' }[t.kind];
    if (t.phase === 'done') return 'Session done';
    if (t.phase === 'break') return 'Break';
    if (t.phase === 'longBreak') return 'Long break';
    return t.kind === 'stopwatch' ? 'Stopwatch' : 'Focus';
  }

  function chipInfo(now) {
    if (!DeckTimer.busy(timer)) return null;
    var t = timer;
    var time = t.kind === 'stopwatch' ? fmt(DeckTimer.elapsed(t, now)) : fmt(DeckTimer.left(t, now));
    var label = t.waiting ? 'Round ' + t.round : !t.running ? 'Paused' : phaseName(t);
    return { phase: t.phase, label: label, time: time, running: t.running };
  }

  function setText(id, text) {
    var e = $(id);
    if (e._v === text) return;
    e._v = text;
    e.textContent = text;
  }

  function turn(el, deg) { el.style.webkitTransform = el.style.transform = 'rotate(' + deg + 'deg)'; }

  // The disc: the coloured part is what's left, clockwise from 12 o'clock, like a Time Timer.
  function paintDisc(f) {
    var a = Math.max(0, Math.min(1, f)) * 360;
    toggle($('focus'), 'disc-empty', a < 0.5);  // the halves overlap by a pixel, which would show
    turn($('f-right'), Math.min(a, 180) - 180);
    turn($('f-left'), Math.max(a - 180, 0) - 180);
  }

  function render() {
    if (!timer) return;
    var now = Date.now(), t = timer, root = $('focus');
    var countdown = t.kind !== 'stopwatch';
    var started = t.phase !== 'ready' && t.phase !== 'done';
    root.setAttribute('data-phase', t.phase);
    root.setAttribute('data-kind', t.kind);
    toggle(root, 'is-running', t.running);
    toggle(root, 'is-started', started);
    toggle(root, 'is-waiting', t.waiting);

    paintDisc(t.phase === 'ready' ? 1 : t.phase === 'done' ? 0 : DeckTimer.remaining(t, now));
    setText('f-time', countdown ? fmt(t.phase === 'done' ? 0 : DeckTimer.left(t, now)) : fmt(DeckTimer.elapsed(t, now)));
    setText('f-phase', t.waiting ? 'Round ' + t.round + ' of ' + t.rounds : phaseName(t));
    var ends = '';
    if (t.running && countdown) ends = 'until ' + clockAt(t.endsAt);
    else if (started && !t.running && !t.waiting) ends = 'paused';
    setText('f-ends', ends);

    var finish = DeckTimer.finishAt(t, now);
    var plan = '';
    if (t.kind === 'cycles') {
      plan = t.rounds + ' × ' + Math.round(t.focusMs / minute()) + ' min' +
        (t.breakMs ? ' with ' + Math.round(t.breakMs / minute()) + ' min breaks' : '');
    } else if (t.kind === 'countdown') plan = duration(t.focusMs * 60000 / minute());
    else plan = 'Counts up until you stop it';
    if (t.until && t.phase !== 'done') plan += ' · ' + t.until;
    else if (finish && t.phase !== 'done') plan += ' · done by ' + clockAt(finish);
    setText('f-plan', plan);

    var main = t.running ? 'Pause' : t.waiting ? 'Start' : t.phase === 'done' ? 'Again'
      : started ? 'Resume' : 'Start';
    setText('f-main', main);
    toggle($('f-stop'), 'hidden', !started && t.phase !== 'done');
    toggle($('f-skip'), 'hidden', !countdown || !started);
    toggle($('f-plus'), 'hidden', !countdown || t.phase === 'done');

    paintRounds(t);
    paintSetup();
    paintMusic();
    paintStats(now);
    if (t.running && now - lastDrift > 60000) drift(now);
  }

  function paintRounds(t) {
    var box = $('f-rounds');
    var key = t.kind === 'cycles' ? t.rounds + ':' + t.round + ':' + t.phase : '';
    if (box._key === key) return;
    box._key = key;
    box.innerHTML = '';
    if (t.kind !== 'cycles') return;
    for (var i = 1; i <= t.rounds; i++) {
      var dot = document.createElement('i');
      var done = i < t.round || (i === t.round && (t.phase === 'break' || t.phase === 'longBreak' || t.phase === 'done'));
      dot.className = done ? 'done' : i === t.round && t.phase === 'focus' ? 'now' : '';
      box.appendChild(dot);
    }
  }

  function paintSetup() {
    Array.prototype.forEach.call(document.querySelectorAll('[data-fkind]'), function (b) {
      toggle(b, 'on', b.getAttribute('data-fkind') === cfg.kind);
    });
    Array.prototype.forEach.call(document.querySelectorAll('[data-fpreset]'), function (b) {
      var p = PRESETS[b.getAttribute('data-fpreset')];
      toggle(b, 'on', p[0] === cfg.focusMin && p[1] === cfg.breakMin);
    });
    Array.prototype.forEach.call(document.querySelectorAll('[data-fmins]'), function (b) {
      toggle(b, 'on', Number(b.getAttribute('data-fmins')) === cfg.timerMin);
    });
    setText('f-v-focus', String(cfg.focusMin));
    setText('f-v-break', String(cfg.breakMin));
    setText('f-v-rounds', String(cfg.rounds));
    setText('f-v-timer', duration(cfg.timerMin * 60000));
    var label = $('f-label');
    // While focusing on a Plan block, the block's name is the label.
    var shown = timer.blockId && DeckTimer.busy(timer) ? timer.label : cfg.label;
    if (document.activeElement !== label && label.value !== shown) label.value = shown;
  }

  function paintMusic() {
    setText('f-sound', music.soundtrack ? music.soundtrack.name : 'None');
    setText('f-breaklist', music.breakList ? music.breakList.name : 'None');
    setText('f-musicsum', (music.soundtrack ? music.soundtrack.name : 'No soundtrack') + ' · breaks ' +
      { pause: 'pause', keep: 'keep playing', playlist: 'play ' + (music.breakList ? music.breakList.name : 'a playlist') }[music.breaks]);
    Array.prototype.forEach.call(document.querySelectorAll('[data-fbreaks]'), function (b) {
      toggle(b, 'on', b.getAttribute('data-fbreaks') === music.breaks);
    });
    Array.prototype.forEach.call(document.querySelectorAll('[data-fkeep]'), function (b) {
      toggle(b, 'on', (b.getAttribute('data-fkeep') === 'keep') === !!music.keep);
    });
  }

  // Today's total and the last seven days, redrawn when the log or the day changes.
  function paintStats(now) {
    var days = DeckTimer.days(log, now, 7);
    var key = days.map(function (d) { return d.ms; }).join(',') + days[6].key;
    if (key === statsKey) return;
    statsKey = key;
    setText('f-today', days[6].ms ? duration(days[6].ms) : 'Nothing yet');
    var max = Math.max.apply(null, days.map(function (d) { return d.ms; }).concat([60 * 60000]));
    var bars = $('f-bars');
    bars.innerHTML = '';
    days.forEach(function (d, i) {
      var col = document.createElement('div');
      col.className = 'f-bar' + (i === 6 ? ' today' : '');
      var fill = document.createElement('i');
      fill.style.webkitTransform = fill.style.transform = 'scaleY(' + Math.max(0.03, d.ms / max).toFixed(3) + ')';
      col.appendChild(fill);
      var day = document.createElement('span');
      day.textContent = new Date(d.at).toLocaleDateString(undefined, { weekday: 'narrow' });
      col.appendChild(day);
      bars.appendChild(col);
    });
  }

  function drift(now) {
    lastDrift = now;
    var x = Math.round((Math.random() - 0.5) * 24), y = Math.round((Math.random() - 0.5) * 18);
    var w = $('f-wrap');
    w.style.webkitTransform = w.style.transform = 'translate(' + x + 'px,' + y + 'px)';
  }

  // ---- wiring ---------------------------------------------------------------
  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }

  function init(a) {
    api = a;
    cfg = read(CFG_KEY, {});
    cfg = {
      kind: cfg.kind || 'cycles',
      focusMin: cfg.focusMin || 25,
      breakMin: cfg.breakMin === undefined ? 5 : cfg.breakMin,
      rounds: cfg.rounds || 4,
      timerMin: cfg.timerMin || 30,
      label: cfg.label || ''
    };
    music = read(MUSIC_KEY, {});
    music = {
      soundtrack: music.soundtrack || null,
      breaks: music.breaks || 'pause',
      breakList: music.breakList || null,
      keep: music.keep !== false
    };
    log = DeckTimer.loadLog();
    timer = DeckTimer.load() || fromCfg();

    $('f-main').addEventListener('click', onMain);
    $('f-stop').addEventListener('click', onStop);
    $('f-skip').addEventListener('click', onSkip);
    $('f-plus').addEventListener('click', onPlus);
    $('f-soundbtn').addEventListener('click', chooseSoundtrack);
    $('focus').addEventListener('touchend', unlockAudio);

    function each(sel, fn) {
      Array.prototype.forEach.call(document.querySelectorAll(sel), function (b) {
        b.addEventListener('click', function () { fn(b); });
      });
    }
    each('[data-fkind]', function (b) { setCfg({ kind: b.getAttribute('data-fkind') }); });
    each('[data-fpreset]', function (b) {
      var p = PRESETS[b.getAttribute('data-fpreset')];
      setCfg({ focusMin: p[0], breakMin: p[1] });
    });
    each('[data-fmins]', function (b) { setCfg({ timerMin: Number(b.getAttribute('data-fmins')) }); });
    each('[data-fstep]', function (b) {
      var parts = b.getAttribute('data-fstep').split(':'), key = parts[0], d = Number(parts[1]);
      var limits = { focusMin: [5, 180], breakMin: [0, 60], rounds: [1, 12], timerMin: [5, 240] }[key];
      setCfg((function () { var o = {}; o[key] = clamp(cfg[key] + d, limits[0], limits[1]); return o; })());
    });
    each('[data-fbreaks]', function (b) { setBreaks(b.getAttribute('data-fbreaks')); });
    each('[data-fkeep]', function (b) {
      music.keep = b.getAttribute('data-fkeep') === 'keep';
      saveMusic();
    });
    $('f-musicbtn').addEventListener('click', openMusic);
    $('f-breakbtn').addEventListener('click', chooseBreakList);

    var label = $('f-label');
    label.addEventListener('input', function () {
      cfg.label = label.value.slice(0, 80);
      write(CFG_KEY, cfg);
      timer.label = cfg.label;
      save();
    });
    $('f-label-form').addEventListener('submit', function (e) { e.preventDefault(); label.blur(); });
    label.addEventListener('blur', function () { window.scrollTo(0, 0); });  // iOS 12 leaves the page pushed up

    tick(Date.now());  // catch up on anything that ended while the deck was away
    render();
  }

  return {
    init: init,
    tick: tick,
    render: render,
    chip: function () { return chipInfo(Date.now()); },
    busy: function () { return DeckTimer.busy(timer); },
    running: function () { return !!timer && timer.running; },
    startBlock: startBlock,
    blockId: function () { return DeckTimer.busy(timer) ? timer.blockId : null; },
    focusedOn: focusedOn,
    todayMs: function () { return DeckTimer.today(log, Date.now()) + (timer && timer.phase === 'focus' ? DeckTimer.focused(timer, Date.now()) : 0); }
  };
})();
