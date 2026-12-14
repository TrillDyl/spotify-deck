// Plan: Google login, the overlap layout, and the calendar store's outbox.
const test = require('node:test');
const assert = require('node:assert');
const { START, load, response, watch, never } = require('./helpers');

const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const G = ['js/config.js', 'js/log.js', 'js/auth.js', 'js/google.js'];
const ALL = G.concat(['js/gcal.js', 'js/plan-layout.js', 'js/plan-store.js']);
const gTokens = (over) => Object.assign({ access_token: 'gacc', refresh_token: 'gref', expires_at: START + HOUR, login_at: START }, over);
const body = (call) => new URLSearchParams(call.opts.body);

// ---- Google login ---------------------------------------------------------------
test('google: a refresh sends the client secret and keeps the refresh token', async () => {
  const c = load(G, {
    store: { 'deck.g.tokens': gTokens({ expires_at: START + MIN }), 'deck.g.secret': 'shh' },
    fetch: async () => response(200, { access_token: 'gnew', expires_in: 3600 })
  });
  const w = watch(c.DeckGoogle.getAccessToken());
  await c.clock.advance(0);
  assert.equal(w.value, 'gnew');
  const b = body(c.calls[0]);
  assert.equal(c.calls[0].url, 'https://oauth2.googleapis.com/token');
  assert.equal(b.get('grant_type'), 'refresh_token');
  assert.equal(b.get('client_secret'), 'shh');
  assert.equal(b.get('client_id'), c.DECK_CONFIG.GOOGLE_CLIENT_ID);
  assert.equal(c.stored('deck.g.tokens').refresh_token, 'gref');
});

test('google: invalid_grant ends the login once the access token runs out', async () => {
  const c = load(G, {
    store: { 'deck.g.tokens': gTokens({ expires_at: START + MIN }), 'deck.g.secret': 'shh' },
    fetch: async () => response(400, { error: 'invalid_grant' })
  });
  const w = watch(c.DeckGoogle.getAccessToken());
  await c.clock.advance(0);
  assert.equal(w.value, 'gacc', 'still usable for a minute');
  assert.equal(c.DeckGoogle.status(), 'ok');
  await c.clock.advance(2 * MIN);
  assert.equal(c.DeckGoogle.status(), 'ended');
  const w2 = watch(c.DeckGoogle.getAccessToken());
  await c.clock.advance(0);
  assert.equal(w2.state, 'rejected');
  assert.equal(c.calls.length, 1, 'never retried');
});

test('google: a network failure keeps the login', async () => {
  const c = load(G, { store: { 'deck.g.tokens': gTokens({ expires_at: 0 }), 'deck.g.secret': 'shh' }, fetch: never });
  const w = watch(c.DeckGoogle.getAccessToken());
  await c.clock.advance(31 * 1000);
  assert.equal(w.state, 'rejected');
  assert.equal(c.DeckGoogle.status(), 'ok');
});

test('google: the callback swaps the code with the verifier and secret', async () => {
  const c = load(G, {
    search: '?state=st&code=abc&scope=https://www.googleapis.com/auth/calendar.app.created',
    store: { 'deck.g.pkce': { verifier: 'ver', state: 'st' }, 'deck.g.secret': 'shh' },
    fetch: async () => response(200, { access_token: 'g1', refresh_token: 'r1', expires_in: 3600 })
  });
  const w = watch(c.DeckGoogle.handleCallback());
  await c.clock.advance(0);
  assert.equal(w.value, 'connected');
  const b = body(c.calls[0]);
  assert.equal(b.get('code'), 'abc');
  assert.equal(b.get('code_verifier'), 'ver');
  assert.equal(b.get('client_secret'), 'shh');
  assert.equal(c.stored('deck.g.tokens').refresh_token, 'r1');
});

test('google: leaves Spotify’s callback alone', async () => {
  const c = load(G, { search: '?state=sp&code=abc', store: { 'deck.g.pkce': { verifier: 'v', state: 'other' } }, fetch: never });
  const w = watch(c.DeckGoogle.handleCallback());
  await c.clock.advance(0);
  assert.equal(w.value, null);
  assert.equal(c.calls.length, 0);
});

test('google: pairing carries the token and secret, once', () => {
  const mac = load(G, { store: { 'deck.g.tokens': gTokens(), 'deck.g.secret': 'sec ret' }, fetch: never });
  const suffix = mac.DeckGoogle.pairSuffix();
  assert.equal(suffix, '&g=gref&gs=sec%20ret');
  const hash = '#pair=sp&since=123' + suffix;
  const ipad = load(G, { hash, fetch: never });
  assert.equal(ipad.DeckGoogle.importPairing(), true);
  assert.equal(ipad.stored('deck.g.tokens').refresh_token, 'gref');
  assert.equal(ipad.stored('deck.g.tokens').login_at, 123);
  assert.equal(ipad.stored('deck.g.secret'), 'sec ret');
  ipad.localStorage.removeItem('deck.g.tokens');
  assert.equal(ipad.DeckGoogle.importPairing(), false, 'the same link again is ignored');
});

// ---- the overlap layout --------------------------------------------------------
function L() { return load(['js/plan-layout.js'], { fetch: never }).PlanLayout; }
function at(h, m) { const d = new Date(START); return new Date(d.getFullYear(), d.getMonth(), d.getDate(), h, m || 0).getTime(); }
function ev(id, h1, h2, block) { return { id, start: at(Math.floor(h1), (h1 % 1) * 60), end: at(Math.floor(h2), (h2 % 1) * 60), block: !!block }; }
const depths = (out) => Object.fromEntries(out.timed.map((t) => [t.ev.id, t.depth]));

test('layout: a meeting inside a block is drawn on top of it, not beside it', () => {
  const P = L();
  const out = P.layoutDay([ev('meet', 10, 10.5), ev('deep', 9, 12, true)], P.dayStart(at(12)));
  assert.deepEqual(depths(out), { deep: 0, meet: 1 });
  assert.deepEqual(out.timed.map((t) => t.ev.id), ['deep', 'meet'], 'the meeting is drawn after (over) the block');
  assert.equal(out.timed[0].top, 9 * 60);
  assert.equal(out.timed[0].height, 3 * 60);
});

test('layout: overlapping meetings inside a block cascade', () => {
  const P = L();
  const out = P.layoutDay([ev('deep', 9, 12, true), ev('a', 10, 11), ev('b', 10.5, 11.5), ev('c', 11.5, 12)], P.dayStart(at(12)));
  assert.deepEqual(depths(out), { deep: 0, a: 1, b: 2, c: 1 });
});

test('layout: same start puts the longer one underneath, and a block under a meeting', () => {
  const P = L();
  let out = P.layoutDay([ev('short', 9, 10), ev('long', 9, 12)], P.dayStart(at(12)));
  assert.deepEqual(depths(out), { long: 0, short: 1 });
  out = P.layoutDay([ev('meet', 9, 10), ev('blk', 9, 10, true)], P.dayStart(at(12)));
  assert.deepEqual(depths(out), { blk: 0, meet: 1 });
});

test('layout: a meeting that only partly overlaps a block is still drawn over it', () => {
  const P = L();
  const out = P.layoutDay([ev('lunch', 12.5, 13.25), ev('admin', 13, 14.5, true)], P.dayStart(at(12)));
  assert.deepEqual(depths(out), { admin: 0, lunch: 1 });
  const admin = out.timed.find((t) => t.ev.id === 'admin');
  assert.equal(admin.labelAt, 15, 'the block’s label moves below the lunch');
  assert.equal(out.timed.find((t) => t.ev.id === 'lunch').labelAt, 0);
});

test('layout: a label moves below a chain of meetings at the top of a block', () => {
  const P = L();
  const out = P.layoutDay([ev('deep', 9, 12, true), ev('a', 9, 9.5), ev('b', 9.5, 10), ev('c', 11, 11.5)], P.dayStart(at(12)));
  assert.equal(out.timed.find((t) => t.ev.id === 'deep').labelAt, 60);
  const tight = P.layoutDay([ev('admin', 13, 14.5, true), ev('lunch', 12.5, 13.25), ev('one', 13.5, 14.25)], P.dayStart(at(12)));
  assert.equal(tight.timed.find((t) => t.ev.id === 'admin').labelAt, 75, 'a 15-minute gap is too small for the label');
});

test('layout: back-to-back items don’t overlap; never deeper than the one it covers +1', () => {
  const P = L();
  const out = P.layoutDay([ev('a', 9, 10), ev('b', 10, 11), ev('c', 9, 9.5)], P.dayStart(at(12)));
  assert.deepEqual(depths(out), { a: 0, b: 0, c: 1 });
});

test('layout: clips to the day, keeps short events visible, and lists all-day ones apart', () => {
  const P = L();
  const day = P.dayStart(at(12));
  const late = { id: 'late', start: day - 2 * HOUR, end: day + HOUR };
  const tiny = { id: 'tiny', start: at(14), end: at(14, 5) };
  const allDay = { id: 'bday', start: day, end: day + P.DAY, allDay: true };
  const out = P.layoutDay([late, tiny, allDay], day);
  assert.deepEqual(out.allDay.map((e) => e.id), ['bday']);
  const late1 = out.timed.find((t) => t.ev.id === 'late');
  assert.equal(late1.top, 0);
  assert.equal(late1.height, 60);
  assert.equal(out.timed.find((t) => t.ev.id === 'tiny').height, 15);
});

test('layout: snaps to quarter hours', () => {
  const P = L();
  assert.equal(P.snap(at(9, 7)), at(9, 0));
  assert.equal(P.snap(at(9, 8)), at(9, 15));
});

test('focus on a block ends at the first meeting inside it', () => {
  const P = L();
  const deep = ev('deep', 9, 12, true);
  const list = [deep, ev('standup', 10, 10.25), ev('lunch', 12, 13), { id: 'free', start: at(9, 30), end: at(10), free: true }];
  let u = P.focusUntil(deep, list, at(9, 5));
  assert.equal(u.at, at(10));
  assert.equal(u.meeting.id, 'standup');
  u = P.focusUntil(deep, list, at(10, 20));
  assert.equal(u.at, at(12));
  assert.equal(u.meeting, null);
  const nn = P.nowAndNext(list, at(10, 5));
  assert.equal(nn.block.id, 'deep');
  assert.equal(nn.event.id, 'standup');
  assert.equal(nn.next.id, 'lunch');
});

// ---- the store -------------------------------------------------------------------
function fakeApi(over) {
  const api = {
    calls: [],
    cals: [{ id: 'primary', summary: 'Me', primary: true, backgroundColor: '#123456', accessRole: 'owner' }],
    events: { primary: [], deck: [] },
    listCalendars: async () => { api.calls.push('listCalendars'); return api.cals; },
    createCalendar: async (name) => { api.calls.push('createCalendar ' + name); api.cals.push({ id: 'deck', summary: name, accessRole: 'owner' }); return { id: 'deck' }; },
    listEvents: async (cal) => { api.calls.push('listEvents ' + cal); return api.events[cal] || []; },
    insertEvent: async (cal, b) => { api.calls.push('insert ' + cal + ' ' + b.summary); return { id: 'g1', etag: 'e1' }; },
    patchEvent: async (cal, id, b, etag) => { api.calls.push('patch ' + id + ' ' + etag + ' ' + JSON.stringify(b)); return { id, etag: 'e2' }; },
    deleteEvent: async (cal, id) => { api.calls.push('delete ' + id); return null; }
  };
  return Object.assign(api, over || {});
}
function store(api, extra) {
  const c = load(ALL, { store: Object.assign({ 'deck.g.tokens': gTokens(), 'deck.g.secret': 's' }, extra || {}), fetch: never });
  c.PlanStore.init(api, () => {});
  return c;
}
const raw = (id, h1, h2, over) => Object.assign({ id, etag: 'e0', summary: id, start: { dateTime: new Date(at(h1)).toISOString() }, end: { dateTime: new Date(at(h2)).toISOString() } }, over || {});

test('store: first sync makes the Deck calendar and reads every shown calendar', async () => {
  const api = fakeApi();
  api.events.primary = [raw('standup', 10, 11), raw('gone', 11, 12, { status: 'cancelled' }),
    raw('nope', 13, 14, { attendees: [{ self: true, responseStatus: 'declined' }] }),
    { id: 'bday', summary: 'Birthday', start: { date: '2026-11-24' }, end: { date: '2026-11-25' } }];
  api.events.deck = [raw('deep', 9, 12, { colorId: '7', extendedProperties: { private: { deck: '1', deckPreset: 'deep' } } })];
  const c = store(api);
  await c.PlanStore.sync(at(0), at(23));
  assert.deepEqual(api.calls.slice(0, 2), ['listCalendars', 'createCalendar Deck']);
  const evs = c.PlanStore.between(at(0), at(23));
  assert.deepEqual(evs.map((e) => e.id).sort(), ['bday', 'deep', 'standup']);
  const deep = c.PlanStore.byId('deep');
  assert.equal(deep.block, true);
  assert.equal(deep.preset, 'deep');
  assert.equal(deep.color, '#039be5');
  const bday = c.PlanStore.byId('bday');
  assert.equal(bday.allDay, true);
  assert.equal(bday.start, new Date(2026, 10, 24).getTime(), 'all-day dates are local midnight');
  assert.equal(c.PlanStore.byId('standup').color, '#123456');
});

test('store: a new block shows at once, then takes Google’s id', async () => {
  const api = fakeApi();
  const c = store(api, { 'deck.plan': { deckCal: 'deck', cals: [{ id: 'deck', deck: true }], calsAt: START, events: [] } });
  const b = c.PlanStore.create({ title: 'Deep work', start: at(9), end: at(11), colorId: '7', preset: 'deep' });
  assert.ok(c.PlanStore.byId(b.id), 'drawn straight away');
  await c.clock.advance(0);
  assert.equal(api.calls[0], 'insert deck Deep work');
  assert.equal(c.PlanStore.byId('g1').title, 'Deep work');
  assert.equal(c.PlanStore._outbox().length, 0);
});

test('store: edits to an unsent block fold into its insert; deleting it sends nothing', async () => {
  const api = fakeApi({ insertEvent: () => never() });
  const c = store(api, { 'deck.plan': { deckCal: 'deck', cals: [{ id: 'deck', deck: true }], calsAt: START, events: [] } });
  c.DeckGoogle.status = () => 'none';  // offline-ish: nothing sends yet
  const b = c.PlanStore.create({ title: 'A', start: at(9), end: at(10) });
  c.PlanStore.update(b.id, { title: 'B', end: at(11) });
  assert.equal(c.PlanStore._outbox().length, 1);
  assert.equal(c.PlanStore._outbox()[0].body.summary, 'B');
  c.PlanStore.remove(b.id);
  assert.equal(c.PlanStore._outbox().length, 0);
});

test('store: a patch carries the etag; a 412 drops it and asks for a sync', async () => {
  const api = fakeApi({ patchEvent: async () => { const e = new Error('x'); e.status = 412; throw e; } });
  const deep = { id: 'deep', cal: 'deck', title: 'Deep', start: at(9), end: at(12), block: true, etag: 'e0' };
  const c = store(api, { 'deck.plan': { deckCal: 'deck', cals: [{ id: 'deck', deck: true }], calsAt: START, events: [deep] } });
  c.PlanStore.update('deep', { start: at(10), end: at(13) });
  await c.clock.advance(0);
  assert.equal(c.PlanStore._outbox().length, 0);
  assert.equal(c.PlanStore.status().error, 'conflict');
  assert.equal(c.PlanStore.wantsSync(), true);
});

test('store: a network failure keeps the edit and backs off', async () => {
  let fail = true;
  const api = fakeApi({ deleteEvent: async () => { if (fail) { const e = new Error('net'); e.status = 0; throw e; } api.calls.push('delete ok'); } });
  const deep = { id: 'deep', cal: 'deck', title: 'Deep', start: at(9), end: at(12), block: true, etag: 'e0' };
  const c = store(api, { 'deck.plan': { deckCal: 'deck', cals: [{ id: 'deck', deck: true }], calsAt: START, events: [deep] } });
  c.PlanStore.remove('deep');
  await c.clock.advance(0);
  assert.equal(c.PlanStore._outbox().length, 1);
  assert.equal(c.PlanStore.byId('deep'), null, 'gone from the screen already');
  fail = false;
  await c.PlanStore.flush(c.Date.now() + 1000);
  assert.equal(c.PlanStore._outbox().length, 1, 'waits out the backoff');
  await c.clock.advance(6000);
  await c.PlanStore.flush(c.Date.now());
  assert.equal(c.PlanStore._outbox().length, 0);
});

test('store: a sync keeps unsent edits and doesn’t bring back deleted blocks', async () => {
  const api = fakeApi({ patchEvent: () => never(), deleteEvent: () => never() });
  api.cals.push({ id: 'deck', summary: 'Deck', accessRole: 'owner' });
  api.events.deck = [raw('a', 9, 10), raw('b', 11, 12)];
  const c = store(api, { 'deck.plan': { deckCal: 'deck', cals: [{ id: 'deck', deck: true }], calsAt: START,
    events: [{ id: 'a', cal: 'deck', title: 'a', start: at(9), end: at(10), block: true }, { id: 'b', cal: 'deck', title: 'b', start: at(11), end: at(12), block: true }] } });
  c.PlanStore.update('a', { title: 'renamed' });
  c.PlanStore.remove('b');
  await c.PlanStore.sync(at(0), at(23));
  assert.equal(c.PlanStore.byId('a').title, 'renamed');
  assert.equal(c.PlanStore.byId('b'), null);
});

test('store: blocks are tagged for the deck in Google', () => {
  const c = store(fakeApi());
  const b = c.PlanStore._toGoogle({ title: 'Deep', start: at(9), end: at(10), colorId: '7', preset: 'deep', sound: { uri: 'spotify:playlist:x', name: 'X' }, repeat: 'weekdays' });
  assert.equal(b.extendedProperties.private.deck, '1');
  assert.equal(b.extendedProperties.private.deckPreset, 'deep');
  assert.equal(JSON.parse(b.extendedProperties.private.deckSound).uri, 'spotify:playlist:x');
  assert.deepEqual(b.recurrence, ['RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR']);
  assert.equal(b.start.dateTime, new Date(at(9)).toISOString());
});
