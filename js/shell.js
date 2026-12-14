// The shell: which screen is up, the Music · Plan · Focus switch, the chips that show the other
// modes, and the ambient screen.
//
// Views: login, music (#deck), plan (#plan), focus (#focus), ambient (#idle). The mode is the one
// of music, plan and focus the user last chose; it's kept per device (deck.mode) and is where the
// ambient screen goes back to when tapped.
//
// Ambient takes over when nobody has touched the screen, nothing has happened for
// DECK_CONFIG.IDLE_AFTER_PAUSE_MS, and the mode isn't busy (music playing in Music, a timer running
// in Focus, a sheet open). It drifts so no pixel stays lit in one place.
var Shell = (function () {
  var MODE_KEY = 'deck.mode';
  var MODES = ['music', 'plan', 'focus'];
  var SCREENS = { login: 'login', music: 'deck', plan: 'plan', focus: 'focus', ambient: 'idle' };
  var NAV_FADE_MS = 8000;

  var api = null;        // from deck.js: idleMs, onView, busy, ambientLines, chips, note
  var view = null;
  var mode = loadMode();
  var lastActive = Date.now();
  var lastTouch = Date.now();
  var musicOn = false;
  var lastMinute = -1, lastDrift = 0;

  function $(id) { return document.getElementById(id); }
  function toggle(el, cls, on) { el.classList[on ? 'add' : 'remove'](cls); }
  function pad2(n) { return (n < 10 ? '0' : '') + n; }

  function loadMode() {
    try { var m = localStorage.getItem(MODE_KEY); if (MODES.indexOf(m) > -1) return m; } catch (e) {}
    return 'music';
  }

  function show(v) {
    if (view === v) return;
    view = v;
    Object.keys(SCREENS).forEach(function (k) { toggle($(SCREENS[k]), 'hidden', k !== v); });
    var inMode = MODES.indexOf(v) > -1;
    toggle($('modes'), 'hidden', !inMode);
    toggle($('chips'), 'hidden', !inMode);
    toggle(document.body, 'in-mode', inMode);
    document.body.setAttribute('data-view', v);
    Array.prototype.forEach.call(document.querySelectorAll('[data-mode]'), function (b) {
      toggle(b, 'on', b.getAttribute('data-mode') === v);
    });
    if (v === 'ambient') tickAmbient(true);
    if (api) api.onView(v);
    paintChips();
  }

  function setMode(m) {
    if (MODES.indexOf(m) < 0) return;
    mode = m;
    try { localStorage.setItem(MODE_KEY, m); } catch (e) {}
    activity();
    show(m);
  }

  // Back from the ambient screen to the mode in use.
  function wake() {
    activity();
    if (view !== 'login') show(mode);
  }

  // Something happened that someone may want to look at: hold off the ambient screen.
  function activity() { lastActive = Date.now(); }

  function touched() {
    lastTouch = lastActive = Date.now();
    toggle($('modes'), 'faded', false);
  }

  // Music started or stopped. Starting wakes the Music mode; stopping starts the idle countdown.
  function music(playing) {
    if (playing === musicOn) return;
    musicOn = playing;
    activity();
    if (playing && view === 'ambient' && mode === 'music') show('music');
  }

  function tick(now) {
    if (!api || view === 'login' || view === null) return;
    if (MODES.indexOf(view) > -1) {
      if (now - lastTouch > NAV_FADE_MS) toggle($('modes'), 'faded', true);
      if (!api.busy(view) && now - lastActive > api.idleMs) show('ambient');
      paintChips();
    }
    if (view === 'ambient') tickAmbient(false);
  }

  // ---- chips: the other modes, at a glance ------------------------------------
  function setText(el, text) {
    if (el._v === text) return;
    el._v = text;
    el.textContent = text;
  }

  function paintChips() {
    if (!api || MODES.indexOf(view) < 0) return;
    var c = api.chips();
    var timer = view !== 'focus' ? c.timer : null;
    var song = view !== 'music' ? c.music : null;
    var n = String((timer ? 1 : 0) + (song ? 1 : 0));
    if (document.body.getAttribute('data-chips') !== n) document.body.setAttribute('data-chips', n);  // Plan makes room
    toggle($('chip-timer'), 'hidden', !timer);
    if (timer) {
      $('chip-timer').setAttribute('data-phase', timer.phase);
      setText($('chip-timer-label'), timer.label);
      setText($('chip-timer-time'), timer.time);
    }
    toggle($('chip-music'), 'hidden', !song);
    if (song) {
      setText($('chip-title'), song.title);
      setText($('chip-artist'), song.artist);
      toggle($('chip-music'), 'is-playing', song.playing);
      var art = $('chip-art');
      if (art._src !== song.art) {
        art._src = song.art;
        if (song.art) art.src = song.art; else art.removeAttribute('src');
      }
    }
  }

  // ---- ambient screen -----------------------------------------------------------
  function tickAmbient(force) {
    var now = new Date();
    if (force || now.getMinutes() !== lastMinute) {
      lastMinute = now.getMinutes();
      $('clock-time').textContent = ((now.getHours() % 12) || 12) + ':' + pad2(now.getMinutes());
      $('clock-date').textContent = now.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' });
      $('clock-note').textContent = api ? api.note() : '';
    }
    paintAmbientLines();
    // Drift a little every minute so no pixel stays lit in the same place.
    if (force || Date.now() - lastDrift > 60000) {
      lastDrift = Date.now();
      var x = Math.round((Math.random() - 0.5) * window.innerWidth * 0.36);
      var y = Math.round((Math.random() - 0.5) * window.innerHeight * 0.3);
      var clock = $('clock');
      clock.style.webkitTransform = clock.style.transform = 'translate(' + x + 'px,' + y + 'px)';
    }
  }

  function paintAmbientLines() {
    var lines = api ? api.ambientLines() : [];
    var box = $('clock-lines');
    var key = lines.map(function (l) { return l.kind + ':' + l.text; }).join('|');
    if (box._key === key) return;
    box._key = key;
    box.innerHTML = '';
    lines.forEach(function (l) {
      var row = document.createElement('div');
      row.className = 'clock-line clock-' + l.kind;
      row.textContent = l.text;
      box.appendChild(row);
    });
  }

  function init(a) {
    api = a;
    // Any touch counts as someone being here (capture, so a handler that stops it still counts).
    ['touchstart', 'mousedown'].forEach(function (type) {
      document.addEventListener(type, touched, true);
    });
    Array.prototype.forEach.call(document.querySelectorAll('[data-mode]'), function (b) {
      b.addEventListener('click', function () { setMode(b.getAttribute('data-mode')); });
    });
    $('idle').addEventListener('click', wake);
    $('chip-timer').addEventListener('click', function () { setMode('focus'); });
    $('chip-music').addEventListener('click', function (e) {
      if (e.target.closest && e.target.closest('.chip-play')) return;
      setMode('music');
    });
  }

  return {
    init: init,
    show: show,
    wake: wake,
    setMode: setMode,
    activity: activity,
    music: music,
    tick: tick,
    paintChips: paintChips,
    view: function () { return view; },
    mode: function () { return mode; }
  };
})();
