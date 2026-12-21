// Play finder tests with a stand-in for Claude: chunking, merging, sheets, cancel, cleanup.
// No server and no Claude usage. tools/plays-score.js is the real accuracy check.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { findPlays, mergePlays, CHUNK } = require('./lib/plays');

const leftovers = () => fs.readdirSync(os.tmpdir()).filter(f => f.startsWith('gr-plays-'));

(async () => {
  // merging: seams, near-duplicates, junk, and the edges of the game
  const at = (t, sure = true) => ({ t, sure });
  const plays = mergePlays([
    { start: 0, found: { draws: [at(40), at(44), at(CHUNK + 5)], goals: [at(3), at(500, false)] } },
    { start: CHUNK, found: { draws: [at(CHUNK + 5), at(99999), at(NaN), at(10)], goals: [] } },
  ], 2000);
  assert.deepStrictEqual(plays.map(p => p.id), ['g3', 'd40', 'g500', 'd' + (CHUNK + 5)], 'each play listed once, in order');
  assert.strictEqual(plays[0].inMs, 0, 'a clip never starts before the game');
  assert.strictEqual(plays[2].sure, false);
  assert.ok(plays.every(p => p.outMs > p.inMs));
  console.log('merge ok:', plays.map(p => p.id).join(' '));

  // a real pass over a generated 20-minute video: two chunks, readable sheets, tidy afterwards
  const before = leftovers();
  const vid = path.join(os.tmpdir(), `gr-test-${process.pid}.mp4`);
  execFileSync(require('ffmpeg-static'), ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=5', '-t', '1200', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', vid]);
  try {
    const calls = [], ticks = [];
    const r = await findPlays(vid, {
      onProgress: p => ticks.push(p),
      ask: async (files, { cwd }) => {
        calls.push(files.length);
        for (const f of files) assert.ok(fs.statSync(path.join(cwd, f)).size > 1000, 'sheet is a real picture');
        return { draws: [at(100), at(1100)], goals: [], tokens: 5 };
      },
    });
    assert.deepStrictEqual(calls.sort((a, b) => a - b), [3, 11], 'sheets per chunk (96 s each)');
    assert.deepStrictEqual(r.plays.map(p => p.t), [100, 1100]);
    assert.strictEqual(r.tokens, 10);
    assert.strictEqual(ticks[ticks.length - 1], 1, 'progress ends at 100%');
    console.log('scan ok: sheets', calls.join('+'), 'progress steps', ticks.length);

    await assert.rejects(findPlays(vid, { ask: async () => { throw new Error('no login'); } }), /no login/);
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 60);
    await assert.rejects(findPlays(vid, { signal: ac.signal, ask: async () => ({ draws: [], goals: [] }) }), /cancelled/);
    assert.deepStrictEqual(leftovers(), before, 'temporary pictures are removed after success, failure and cancel');
    console.log('failure, cancel and cleanup ok');

    process.env.GAMEREELS_CLAUDE = path.join(os.tmpdir(), 'no-such-claude.exe');
    await assert.rejects(findPlays(vid), /Claude Code is not installed/);
    console.log('missing Claude Code is explained');
  } finally { fs.rmSync(vid, { force: true }); }
  console.log('PLAY FINDER TESTS PASSED');
})().catch(e => { console.error('PLAY FINDER TEST FAILED:', e); process.exit(1); });
