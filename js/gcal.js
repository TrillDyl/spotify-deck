// Thin Google Calendar API wrapper for Plan. Errors carry .status (0 = network) and .reason.
// Retries once after a 401 with a fresh token; backing off after 429s and 5xx is left to the
// caller (js/plan-store.js), which keeps everything it wants to send in an outbox anyway.
var GCal = (function () {
  var BASE = 'https://www.googleapis.com/calendar/v3';
  var TIMEOUT_MS = 20000;
  // Only what Plan draws: the A7 has little memory, and Google sends a lot by default.
  var EVENT_FIELDS = 'items(id,etag,status,summary,start,end,colorId,extendedProperties,recurringEventId,' +
    'transparency,eventType,attendees(self,responseStatus)),nextPageToken';

  function gError(status, message, reason) {
    var e = new Error(message || ('HTTP ' + status));
    e.status = status;
    e.reason = reason || '';
    return e;
  }

  function query(params) {
    var parts = [];
    Object.keys(params).forEach(function (k) {
      if (params[k] !== undefined && params[k] !== null) parts.push(encodeURIComponent(k) + '=' + encodeURIComponent(params[k]));
    });
    return parts.length ? '?' + parts.join('&') : '';
  }

  function request(method, path, body, extraHeaders, retried) {
    return DeckGoogle.getAccessToken().then(function (token) {
      var opts = { method: method, headers: { Authorization: 'Bearer ' + token }, cache: 'no-store' };
      Object.keys(extraHeaders || {}).forEach(function (h) { opts.headers[h] = extraHeaders[h]; });
      if (body) {
        opts.headers['Content-Type'] = 'application/json';
        opts.body = JSON.stringify(body);
      }
      var answer = fetch(BASE + path, opts).then(function (res) {
        return res.text().then(function (text) { return { res: res, text: text }; });
      }).catch(function () { throw gError(0, 'network'); });
      return new Promise(function (resolve, reject) {
        var t = setTimeout(function () { reject(gError(0, 'timeout')); }, TIMEOUT_MS);
        answer.then(function (v) { clearTimeout(t); resolve(v); }, function (e) { clearTimeout(t); reject(e); });
      });
    }).then(function (r) {
      var res = r.res, data = null;
      if (res.status === 401 && !retried) {
        return DeckGoogle.forceRefresh().then(function () { return request(method, path, body, extraHeaders, true); });
      }
      try { data = r.text ? JSON.parse(r.text) : null; } catch (e) {}
      if (!res.ok) {
        var info = (data && data.error) || {};
        var reason = info.errors && info.errors[0] ? info.errors[0].reason : info.status;
        // Google says "rate limit" with a 403 too.
        var status = res.status === 403 && /rateLimit/i.test(reason || '') ? 429 : res.status;
        if (res.status !== 404 && res.status !== 410) DeckLog.add('google', method + ' ' + path.split('?')[0].slice(0, 60) + ' ' + res.status + ' ' + (reason || ''));
        throw gError(status, info.message, reason);
      }
      return data;
    }, function (err) {
      if (err && err.status === 0) DeckLog.add('network', 'Google ' + method + ': ' + err.message);
      throw err;
    });
  }

  function cal(id) { return '/calendars/' + encodeURIComponent(id); }

  function listCalendars() {
    return request('GET', '/users/me/calendarList' + query({
      maxResults: 100,
      fields: 'items(id,summary,summaryOverride,backgroundColor,primary,selected,accessRole,hidden)'
    })).then(function (d) { return (d && d.items) || []; });
  }

  function createCalendar(name, timeZone) {
    return request('POST', '/calendars', { summary: name, timeZone: timeZone });
  }

  // Every event that touches [fromMs, toMs), with repeating ones expanded. Follows nextPageToken.
  function listEvents(calId, fromMs, toMs) {
    var items = [];
    function page(token) {
      return request('GET', cal(calId) + '/events' + query({
        singleEvents: 'true',
        orderBy: 'startTime',
        timeMin: new Date(fromMs).toISOString(),
        timeMax: new Date(toMs).toISOString(),
        maxResults: 250,
        pageToken: token,
        fields: EVENT_FIELDS
      })).then(function (d) {
        items = items.concat((d && d.items) || []);
        return d && d.nextPageToken && items.length < 1000 ? page(d.nextPageToken) : items;
      });
    }
    return page(null);
  }

  function insertEvent(calId, event) {
    return request('POST', cal(calId) + '/events', event);
  }

  // If-Match: Google refuses (412) when the event changed since it was read, so an edit made on
  // the phone isn't silently undone by an older one queued here.
  function patchEvent(calId, id, patch, etag) {
    return request('PATCH', cal(calId) + '/events/' + encodeURIComponent(id), patch, etag ? { 'If-Match': etag } : null);
  }

  function deleteEvent(calId, id) {
    return request('DELETE', cal(calId) + '/events/' + encodeURIComponent(id));
  }

  return {
    listCalendars: listCalendars,
    createCalendar: createCalendar,
    listEvents: listEvents,
    insertEvent: insertEvent,
    patchEvent: patchEvent,
    deleteEvent: deleteEvent
  };
})();
