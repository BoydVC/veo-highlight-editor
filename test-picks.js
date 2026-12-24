// Which clips the Compilation Builder starts with (public/js/picks.js). No server needed.
const assert = require('assert');

(async () => {
  const { startingPicks } = await import('./public/js/picks.js');
  const v = name => ({ name: `Reels/${name} [9x16].mp4`, width: 1080, height: 1920 });
  const w = name => ({ name: `YouTube/${name}.mp4`, width: 1920, height: 1080 });
  const files = [v('Game A 01 Goal'), w('Game A 01 Goal'), { name: 'Game B reel.mp4', width: 1080, height: 1920 },
    v('Game B 01 Goal'), v('Game B 02 Steal'), w('Game B 01 Goal'), v('Game B2 01 Goal')];
  const clips = names => names.map(f => ({ exportedFile: f && f.name }));
  const checked = o => startingPicks(files, o).filter(f => f.checked).map(f => f.name);

  const b = clips([v('Game B 02 Steal'), v('Game B 01 Goal'), null]);
  const all = startingPicks(files, { clips: b, videoName: 'Game B', ratio: '9:16' });
  assert.deepStrictEqual(all.slice(0, 2).map(f => f.name), [v('Game B 02 Steal').name, v('Game B 01 Goal').name], 'on top, in clip-list order');
  assert.strictEqual(all.filter(f => f.checked).length, 2, 'nothing else is checked');
  assert.strictEqual(all.length, files.length, 'the other games stay in the list');
  assert.deepStrictEqual(checked({ clips: b, videoName: 'Game B', ratio: '16:9' }), [w('Game B 01 Goal').name], 'the applied shape wins over the last export');
  assert.deepStrictEqual(checked({ clips: b, videoName: 'Game B', ratio: '1:1' }), [v('Game B 02 Steal').name, v('Game B 01 Goal').name], 'none in that shape: the last exports');
  assert.deepStrictEqual(checked({ clips: clips([null]), videoName: 'Game B', ratio: '9:16' }), [v('Game B 01 Goal').name, v('Game B 02 Steal').name], 'falls back to the game name, without its reels or a similar name');
  assert.deepStrictEqual(checked({ clips: clips([v('Game B 01 Goal'), v('Game B 02 Goal')]), videoName: 'Game B', ratio: '9:16' }), [v('Game B 01 Goal').name, v('Game B 02 Steal').name], 'a recorded file is gone: every clip of the game');
  assert.deepStrictEqual(checked({ clips: clips([v('Game A 01 Goal')]), videoName: 'Renamed', ratio: '9:16' }), [v('Game A 01 Goal').name], 'a renamed game keeps its clips');
  assert.deepStrictEqual(checked({ clips: [], videoName: 'Game C', ratio: '9:16' }), [], 'a game with no exports');
  assert.deepStrictEqual(checked({}), [], 'no game open');
  console.log('PICK TESTS PASSED');
})().catch(e => { console.error('PICK TESTS FAILED:', e.message); process.exit(1); });
