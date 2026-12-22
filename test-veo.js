// Veo tags as plays: matching a file to its game, clip windows, merging with a Claude scan.
// No server and no Claude usage. tools/plays-score.js --veo is the real accuracy check.
const assert = require('assert');
const os = require('os');
const path = require('path');
const { readTags, gameFor, playsFromTags, combine } = require('./lib/veo');

const ev = (t, type) => ({ t, type });
const game = (date, durationSec, events = []) => ({ date, durationSec, events });

// matching
const games = [game('2026-05-01', 1200.4), game('2026-05-01', 1500), game('2026-05-02', 1201), game('2026-05-03', 1500.6)];
const find = (name, d) => games.indexOf(gameFor(games, path.join('games', name), d));
assert.strictEqual(find('ours-2031-vs-them-2031-2026-05-01.mp4', 1200.5), 0, 'date and length');
assert.strictEqual(find('match-2026-05-02 (3).mp4', 1200.5), 2, 'the date separates games of the same length');
assert.strictEqual(find('match-2026-05-09.mp4', 1200.5), -1, 'the wrong date is never a match');
assert.strictEqual(find('match-2026-05-01.mp4', 1300), -1, 'a different length is never a match');
assert.strictEqual(find('some game.mp4', 1500.3), -1, 'two possible games: use neither');
assert.strictEqual(gameFor([games[0]], 'some game.mp4', 1200), games[0], 'no date in the name: length alone will do if only one fits');
assert.deepStrictEqual(readTags(path.join(os.tmpdir(), 'no-such-tags.json')), [], 'no tag file is fine');
console.log('game matching ok');

// tags to plays
const plays = playsFromTags(game('2026-05-01', 300, [
  ev(100, 'Goal'), ev(99, 'Shot'), ev(1, 'Goal'), ev(40, 'Faceoff/Draw'), ev(45, 'Faceoff/Draw'), ev(41, 'Quarter start'),
  ev(104, 'Faceoff/Draw'), ev(299.5, 'Faceoff/Draw'), ev(NaN, 'Goal'),
]));
assert.deepStrictEqual(plays.map(p => p.id), ['vg1', 'vd40', 'vg100', 'vd104'], 'draws and goals only, in order, repeats merged, nothing past the end');
assert.strictEqual(plays[0].inMs, 0, 'a clip never starts before the game');
assert.deepStrictEqual([plays[1].inMs, plays[1].outMs, plays[1].label], [43000, 54000, 'Draw Win']);
assert.deepStrictEqual([plays[2].inMs, plays[2].outMs, plays[2].label], [97000, 110000, 'Goal']);
console.log('tags to plays ok');

// Claude as the second look
const c = (id, type, t) => ({ id, type, t, label: 'x', sure: true, inMs: t * 1000, outMs: t * 1000 + 9000 });
const both = combine(plays, [c('d42', 'draw', 42), c('g107', 'goal', 107), c('g112', 'goal', 112), c('d180', 'draw', 180), c('g41', 'goal', 41)]);
assert.deepStrictEqual(both.map(p => p.id), ['vg1', 'vd40', 'g41', 'vg100', 'vd104', 'g112', 'd180'], 'only plays Veo lacks are added');
const g100 = both.find(p => p.id === 'vg100');
assert.deepStrictEqual([g100.also, g100.both, g100.inMs, g100.from], ['g107', true, 97000, 'Veo'], "a play both found keeps Veo's time");
assert.strictEqual(both.find(p => p.id === 'd180').from, 'Claude');
assert.ok(!('also' in plays[2]), 'the input is left alone');
assert.deepStrictEqual(combine(plays, []).map(p => p.id), plays.map(p => p.id));
console.log('VEO TAG TESTS PASSED');
