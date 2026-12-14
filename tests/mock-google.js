// A fake Google Calendar for tests/mock.html, loaded after mock-spotify.js. Change GMOCK from the
// console to set up a situation.
//   GMOCK.events    calendar id → Google-shaped events
//   GMOCK.fail      function (method, path) → { status, body, hang, network } to break a call
//   GMOCK.log       every call made: 'PATCH /calendars/deck/events/b1'
//   ?nogoogle       start without a Google login (Plan shows Connect)
//   ?nudge          something starts in 100 s, so the nudge shows
(function () {
  var MIN = 60000;
  if (!/nogoogle/.test(location.search) && !localStorage.getItem('deck.g.tokens')) {
    localStorage.setItem('deck.g.tokens', JSON.stringify({ access_token: 'ga', refresh_token: 'gr', expires_at: Date.now() + 36e5, login_at: Date.now() }));
    localStorage.setItem('deck.g.secret', JSON.stringify('mock-secret'));
  }

  var now = new Date();
  var hour = new Date(now.getFullYear(), now.getMonth(), now.getDate(), now.getHours()).getTime();
  var day0 = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  function iso(ms) { return new Date(ms).toISOString(); }
  function date(ms) { var d = new Date(ms); return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2); }
  var seq = 0;
  function ev(id, title, s, e, over) {
    var x = { id: id, etag: '"e' + (++seq) + '"', summary: title, start: { dateTime: iso(s) }, end: { dateTime: iso(e) } };
    for (var k in over) x[k] = over[k];
    return x;
  }
  function block(id, title, s, e, colorId, preset) {
    return ev(id, title, s, e, { colorId: colorId, extendedProperties: { private: { deck: '1', deckPreset: preset } } });
  }
  var H = 60 * MIN, D = 24 * H;

  var G = window.GMOCK = {
    log: [], fail: null, delay: 80,
    calendars: [
      { id: 'me@example.com', summary: 'Dylan', primary: true, backgroundColor: '#7986cb', accessRole: 'owner', selected: true },
      { id: 'team', summary: 'Team', backgroundColor: '#33b679', accessRole: 'reader', selected: true },
      { id: 'hidden', summary: 'Hidden', backgroundColor: '#d50000', accessRole: 'reader', selected: false },
      { id: 'deck', summary: 'Deck', backgroundColor: '#039be5', accessRole: 'owner' }
    ],
    events: {
      deck: [
        block('b1', 'Deep work', hour - H, hour + 2 * H, '9', 'deep'),
        block('b2', 'Admin', hour + 3 * H, hour + 4.5 * H, '5', 'admin'),
        block('b3', 'Workout', hour + 6 * H, hour + 7 * H, '2', 'workout'),
        block('b4', 'Deep work', hour + D - 2 * H, hour + D + H, '9', 'deep'),
        block('b5', 'Learning', hour + D + 2 * H, hour + D + 3 * H, '3', 'learn')
      ],
      'me@example.com': [
        ev('m1', 'Standup', hour + 30 * MIN, hour + 45 * MIN),
        ev('m2', 'Design review', hour + 1 * H, hour + 2 * H),
        ev('m3', 'Sync with Alex', hour + 1.5 * H, hour + 2.25 * H),
        ev('m4', '1:1 with Sam', hour + 3.5 * H, hour + 4.25 * H),
        ev('m5', 'Declined thing', hour + 5 * H, hour + 6 * H, { attendees: [{ self: true, responseStatus: 'declined' }] }),
        ev('m6', 'Planning', hour + D, hour + D + H)
      ],
      team: [
        { id: 't1', etag: '"t1"', summary: 'Sprint 42', start: { date: date(day0) }, end: { date: date(day0 + 2 * D) } },
        ev('t2', 'Team lunch', hour + 2.5 * H, hour + 3.25 * H, { transparency: 'transparent' })
      ],
      hidden: [ev('h1', 'Should not show', hour, hour + H)]
    }
  };
  if (/nudge/.test(location.search)) G.events['me@example.com'].push(ev('m9', 'Quick call', Date.now() + 100 * 1000, Date.now() + 100 * 1000 + 15 * MIN));

  function find(cal, id) {
    var list = G.events[cal] || [];
    for (var i = 0; i < list.length; i++) if (list[i].id === id) return { list: list, i: i };
    return null;
  }

  function answer(method, path, q, body, headers) {
    var m;
    if (path === 'token') return { access_token: 'ga' + Date.now(), expires_in: 3600 };
    if (path === '/users/me/calendarList') return { items: G.calendars };
    if (path === '/calendars' && method === 'POST') {
      var c = { id: 'deck' + G.calendars.length, summary: body.summary, backgroundColor: '#039be5', accessRole: 'owner' };
      G.calendars.push(c);
      G.events[c.id] = [];
      return c;
    }
    if ((m = /^\/calendars\/([^/]+)\/events$/.exec(path))) {
      var cal = decodeURIComponent(m[1]);
      if (!G.events[cal]) return 404;
      if (method === 'GET') {
        var from = Date.parse(q.get('timeMin')), to = Date.parse(q.get('timeMax'));
        return { items: G.events[cal].filter(function (e) {
          var s = e.start.dateTime ? Date.parse(e.start.dateTime) : Date.parse(e.start.date + 'T00:00:00');
          var en = e.end.dateTime ? Date.parse(e.end.dateTime) : Date.parse(e.end.date + 'T00:00:00');
          return en > from && s < to;
        }) };
      }
      var made = JSON.parse(JSON.stringify(body));
      made.id = 'n' + (++seq);
      made.etag = '"e' + seq + '"';
      G.events[cal].push(made);
      return made;
    }
    if ((m = /^\/calendars\/([^/]+)\/events\/([^/]+)$/.exec(path))) {
      var f = find(decodeURIComponent(m[1]), decodeURIComponent(m[2]));
      if (!f) return 404;
      if (method === 'DELETE') { f.list.splice(f.i, 1); return null; }
      var cur = f.list[f.i];
      if (headers['If-Match'] && headers['If-Match'] !== cur.etag) return 412;
      for (var k in body) cur[k] = body[k];
      cur.etag = '"e' + (++seq) + '"';
      return cur;
    }
    return 404;
  }

  function reply(status, body) {
    return new Response(status === 204 ? null : JSON.stringify(body), { status: status });
  }
  var prev = window.fetch;
  window.fetch = function (url, o) {
    o = o || {};
    var u = new URL(url, location.href);
    if (!/googleapis\.com$/.test(u.hostname)) return prev(url, o);
    var method = o.method || 'GET';
    var path = u.hostname === 'oauth2.googleapis.com' ? 'token' : u.pathname.replace('/calendar/v3', '');
    G.log.push(method + ' ' + path);
    var bad = G.fail && G.fail(method, path);
    if (bad && bad.hang) return new Promise(function () {});
    var body = null;
    try { body = o.body && path !== 'token' ? JSON.parse(o.body) : null; } catch (e) {}
    var res = bad ? null : answer(method, path, u.searchParams, body, o.headers || {});
    res = typeof res === 'object' && res !== null ? JSON.parse(JSON.stringify(res)) : res;
    return new Promise(function (resolve, reject) {
      setTimeout(function () {
        if (bad && bad.network) return reject(new TypeError('network'));
        if (bad) return resolve(reply(bad.status, bad.body || {}));
        if (typeof res === 'number') return resolve(reply(res, { error: { code: res, message: 'mock' } }));
        resolve(res === null ? reply(204) : reply(200, res));
      }, (bad && bad.delay) || G.delay);
    });
  };
})();
