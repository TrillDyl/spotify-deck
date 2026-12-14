const test = require('node:test');
const assert = require('node:assert');
const { load, never, START } = require('./helpers');

const T = load(['js/timer.js'], { fetch: never }).DeckTimer;
const MIN = 60000;
const plain = (o) => JSON.parse(JSON.stringify(o));
const cycles = (extra) => T.create(Object.assign({ kind: 'cycles', focusMs: 25 * MIN, breakMs: 5 * MIN, rounds: 2 }, extra));

test('a countdown counts down from the timestamp, not ticks', () => {
  let t = T.start(T.create({ kind: 'countdown', focusMs: 10 * MIN }), START);
  assert.equal(t.phase, 'focus');
  assert.equal(T.left(t, START + 4 * MIN), 6 * MIN);
  assert.equal(T.remaining(t, START + 5 * MIN), 0.5);
  const r = T.advance(t, START + 11 * MIN);
  assert.equal(r.timer.phase, 'done');
  assert.deepEqual(plain(r.events), [{ from: 'focus', to: 'done', round: 1, at: START + 10 * MIN, focusMs: 10 * MIN }]);
});

test('pause and resume keep the time left', () => {
  let t = T.start(T.create({ kind: 'countdown', focusMs: 10 * MIN }), START);
  t = T.pause(t, START + 3 * MIN);
  assert.equal(T.left(t, START + 60 * MIN), 7 * MIN);   // paused: time stands still
  t = T.start(t, START + 60 * MIN);
  assert.equal(T.left(t, START + 62 * MIN), 5 * MIN);
});

test('surviving a reload: the saved object carries on', () => {
  const t = T.start(cycles(), START);
  const reloaded = plain(t);  // what localStorage gives back
  assert.equal(T.left(reloaded, START + 20 * MIN), 5 * MIN);
});

test('cycles: focus, break, then the next focus waits for a tap', () => {
  let t = T.start(cycles(), START);
  let r = T.advance(t, START + 26 * MIN);
  assert.equal(r.timer.phase, 'break');
  assert.ok(r.timer.running);
  assert.equal(T.left(r.timer, START + 26 * MIN), 4 * MIN);
  r = T.advance(r.timer, START + 40 * MIN);
  assert.equal(r.timer.phase, 'focus');
  assert.equal(r.timer.round, 2);
  assert.ok(r.timer.waiting);
  assert.ok(!r.timer.running);
  assert.equal(T.left(r.timer, START + 90 * MIN), 25 * MIN);  // hasn't started without a tap
});

test('cycles with autoFocus run straight through, catching up several phases at once', () => {
  const t = T.start(cycles({ autoFocus: true }), START);
  const r = T.advance(t, START + 60 * MIN);
  assert.equal(r.timer.phase, 'done');
  assert.deepEqual(r.events.map((e) => e.from + '>' + e.to), ['focus>break', 'break>focus', 'focus>done']);
  assert.equal(r.events.reduce((s, e) => s + e.focusMs, 0), 50 * MIN);
});

test('a long break every longEvery rounds', () => {
  let t = T.start(T.create({ kind: 'cycles', focusMs: 10 * MIN, breakMs: 2 * MIN, longBreakMs: 15 * MIN, rounds: 4, longEvery: 2, autoFocus: true }), START);
  const r = T.advance(t, START + 10 * MIN + 2 * MIN + 10 * MIN);
  assert.equal(r.timer.phase, 'longBreak');
  assert.equal(r.timer.phaseMs, 15 * MIN);
});

test('+5 min lengthens the phase', () => {
  let t = T.start(T.create({ kind: 'countdown', focusMs: 10 * MIN }), START);
  t = T.addTime(t, 5 * MIN, START + MIN);
  assert.equal(T.left(t, START + MIN), 14 * MIN);
  assert.equal(T.advance(t, START + 14 * MIN).timer.phase, 'focus');
  assert.equal(T.advance(t, START + 15 * MIN).events[0].focusMs, 15 * MIN);
});

test('skipping focus logs what was done; skipping a break starts focus at once', () => {
  let t = T.start(cycles(), START);
  let s = T.skip(t, START + 10 * MIN);
  assert.equal(s.event.focusMs, 10 * MIN);
  assert.equal(s.timer.phase, 'break');
  s = T.skip(s.timer, START + 11 * MIN);
  assert.equal(s.timer.phase, 'focus');
  assert.ok(s.timer.running);
  assert.equal(s.timer.round, 2);
});

test('stop returns the focus time to log and resets', () => {
  const t = T.start(cycles(), START);
  const s = T.stop(t, START + 7 * MIN);
  assert.equal(s.event.focusMs, 7 * MIN);
  assert.equal(s.timer.phase, 'ready');
  assert.equal(T.stop(s.timer, START + 8 * MIN).event, null);
});

test('stopwatch counts up', () => {
  let t = T.start(T.create({ kind: 'stopwatch' }), START);
  t = T.pause(t, START + 3 * MIN);
  t = T.start(t, START + 10 * MIN);
  assert.equal(T.elapsed(t, START + 12 * MIN), 5 * MIN);
  assert.equal(T.advance(t, START + 999 * MIN).events.length, 0);
  assert.equal(T.stop(t, START + 12 * MIN).event.focusMs, 5 * MIN);
});

test('finishAt adds the remaining phases', () => {
  const t = T.create({ kind: 'cycles', focusMs: 25 * MIN, breakMs: 5 * MIN, rounds: 4 });
  assert.equal(T.finishAt(t, START), START + 4 * 25 * MIN + 3 * 5 * MIN);
  assert.equal(T.finishAt(T.create({ kind: 'stopwatch' }), START), null);
});

test('the log: totals per day, per block, and pruning after 90 days', () => {
  const DAY = 24 * 60 * MIN;
  let log = [];
  log = T.logAdd(log, { at: START - 100 * DAY, ms: MIN }, START - 100 * DAY);
  log = T.logAdd(log, { at: START - DAY, ms: 30 * MIN, blockId: 'b1' }, START);
  log = T.logAdd(log, { at: START, ms: 20 * MIN, blockId: 'b1' }, START);
  log = T.logAdd(log, { at: START, ms: 500 }, START);  // under a second isn't worth keeping
  assert.equal(log.length, 2);
  assert.equal(T.today(log, START), 20 * MIN);
  assert.deepEqual(T.days(log, START, 3).map((d) => d.ms), [0, 30 * MIN, 20 * MIN]);
  assert.equal(T.forBlock(log, 'b1'), 50 * MIN);
});
