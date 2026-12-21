// Play finder: turns a full game into timestamped contact sheets (one small still every
// 4 s), has Claude read them through the Claude Code CLI on this PC, and returns the draws
// and goals it saw. Only the stills are sent; the video never leaves the PC. It uses the
// person's own Claude Code login, so there is no API key here.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const ffmpegPath = require('ffmpeg-static');
const { probeMeta } = require('./exporter');

const STEP = 4;            // seconds between stills
const COLS = 4, ROWS = 6;  // per sheet
const CHUNK = 960;         // seconds of game per Claude call
const OVERLAP = 96;        // extra film per call: a goal is confirmed by the draw after it
const PARALLEL = 3;
const MODEL = process.env.GAMEREELS_MODEL || 'claude-opus-5-6';

// clip window around the reported moment, from how the 39 hand-made clips sat around it
const WINDOW = { draw: [1, 12], goal: [-10, 6] };
const LABEL = { draw: 'Draw Win', goal: 'Goal' };
const MERGE = { draw: 12, goal: 15 }; // two reports closer than this are one play

const SCHEMA = {
  type: 'object', required: ['draws', 'goals'], additionalProperties: false,
  properties: Object.fromEntries(['draws', 'goals'].map(k => [k, {
    type: 'array',
    items: { type: 'object', required: ['t', 'sure'], additionalProperties: false, properties: { t: { type: 'number' }, sure: { type: 'boolean' } } },
  }])),
};

function promptFor(files) {
  return `These contact sheets show part of a girls' lacrosse game filmed from midfield. Read every one with the Read tool, several per message: ${files.join(', ')}.
Each sheet has ${COLS * ROWS} tiles, ${STEP} seconds apart, left to right then top to bottom. The yellow number on a tile is the game time in seconds.

Find:
1. draws: two players face each other at the exact middle of the large center circle with a referee beside them, a pair of players at each side of the circle, everyone else spread out and still. A draw starts each half and follows every goal. t is the last set-up tile before the players break and run. If they reset and set up again, report only the final set-up.
2. goals: play is near one net, then everyone stops, players gather or walk back to midfield, and a draw follows within about 20 to 60 seconds. t is your best estimate of the shot, not the later draw. If the draw that follows is past the last tile, still report the goal.

Set sure to false when you had to guess. Report only what you saw, and do not pad the lists. Empty lists are fine.`;
}

function run(cmd, args, { signal, cwd, input } = {}) {
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) return reject(new Error('cancelled'));
    const p = spawn(cmd, args, { cwd, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    const kill = () => p.kill();
    if (signal) signal.addEventListener('abort', kill, { once: true });
    let out = '', err = '';
    p.stdout.on('data', d => { out += d; });
    p.stderr.on('data', d => { err += d; });
    p.on('error', reject);
    p.on('close', code => {
      if (signal) signal.removeEventListener('abort', kill);
      if (signal && signal.aborted) return reject(new Error('cancelled'));
      resolve({ code, out, err });
    });
    p.stdin.on('error', () => { /* the process exited before reading its input */ });
    p.stdin.end(input || '');
  });
}

function claudePath() {
  const local = path.join(os.homedir(), '.local', 'bin', process.platform === 'win32' ? 'claude.exe' : 'claude');
  return process.env.GAMEREELS_CLAUDE || (fs.existsSync(local) ? local : 'claude');
}

// cwd is the folder of sheets and Read is the only tool, so that folder is all Claude can see
async function askClaude(files, { signal, cwd }) {
  let r;
  try {
    r = await run(claudePath(), ['-p', '--model', MODEL, '--output-format', 'json', '--json-schema', JSON.stringify(SCHEMA),
      '--tools', 'Read', '--strict-mcp-config', '--setting-sources', '', '--disable-slash-commands', '--no-session-persistence',
      '--system-prompt', 'You review sports film from contact sheets. You report only what is visible.'],
    { signal, cwd, input: promptFor(files) });
  } catch (e) {
    if (e.code === 'ENOENT') throw new Error('Claude Code is not installed on this PC, so plays can\'t be found automatically');
    throw e;
  }
  let j = null;
  try { j = JSON.parse(r.out); } catch { /* reported below */ }
  if (!j || j.is_error || !j.structured_output) {
    const why = (j && j.result) || r.err.trim().split('\n').pop() || `exit ${r.code}`;
    throw new Error('Claude could not read the game: ' + String(why).slice(0, 200));
  }
  const u = j.usage || {};
  const tokens = (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.output_tokens || 0);
  return { ...j.structured_output, tokens };
}

async function makeSheets(videoPath, start, len, dir, signal) {
  const n = String(start).padStart(5, '0');
  const font = process.platform === 'win32' ? "fontfile='/Windows/Fonts/arialbd.ttf':" : '';
  const vf = `fps=1/${STEP}:round=down,crop=iw:ih*0.704:0:ih*0.222,scale=480:-2,` +
    `drawtext=${font}text='%{eif\\:n*${STEP}+${start}\\:d}s':x=4:y=4:fontsize=22:fontcolor=yellow:box=1:boxcolor=black@0.7,tile=${COLS}x${ROWS}`;
  const r = await run(ffmpegPath, ['-v', 'error', '-y', '-ss', String(start), '-t', String(len), '-i', videoPath,
    '-an', '-vf', vf, '-q:v', '3', path.join(dir, `s${n}_%02d.jpg`)], { signal });
  if (r.code !== 0) throw new Error('could not read the video: ' + r.err.trim().split('\n').pop());
  return fs.readdirSync(dir).filter(f => f.startsWith(`s${n}_`)).sort();
}

// chunk results → one sorted list. Each chunk only answers for its own CHUNK seconds, so
// the overlap can't report a play twice; near-duplicates at a seam are merged.
function mergePlays(parts, duration) {
  const items = [];
  for (const type of ['draw', 'goal']) {
    const all = parts.flatMap(p => (p.found[type + 's'] || [])
      .filter(x => Number.isFinite(x.t) && x.t >= p.start && x.t < p.start + CHUNK && x.t <= duration))
      .sort((a, b) => a.t - b.t);
    let last = null;
    for (const x of all) {
      if (last && x.t - last.t < MERGE[type]) { last.sure = last.sure || x.sure; continue; }
      items.push(last = { type, t: Math.round(x.t), sure: !!x.sure });
    }
  }
  const ms = s => Math.round(Math.min(Math.max(s, 0), duration) * 1000);
  return items.sort((a, b) => a.t - b.t).map(x => ({
    id: x.type[0] + x.t, type: x.type, label: LABEL[x.type], t: x.t, sure: x.sure,
    inMs: ms(x.t + WINDOW[x.type][0]), outMs: ms(x.t + WINDOW[x.type][1]),
  })).filter(x => x.outMs - x.inMs >= 1000);
}

// opts.ask is swapped out by the tests
async function findPlays(videoPath, { signal, onProgress = () => {}, ask = askClaude } = {}) {
  const { duration } = await probeMeta(videoPath);
  const starts = [];
  for (let s = 0; s < duration; s += CHUNK) starts.push(s);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gr-plays-'));
  const parts = [];
  let steps = 0, tokens = 0;
  const tick = () => onProgress(++steps / (starts.length * 2));
  try {
    const todo = starts.slice();
    const worker = async () => {
      while (todo.length) {
        const start = todo.shift();
        const sub = path.join(dir, String(start));
        fs.mkdirSync(sub);
        const files = await makeSheets(videoPath, start, Math.min(CHUNK + OVERLAP, duration - start), sub, signal);
        tick();
        const found = files.length ? await ask(files, { signal, cwd: sub }) : { draws: [], goals: [] };
        tokens += found.tokens || 0;
        parts.push({ start, found });
        tick();
      }
    };
    // allSettled, not all: every child process must be finished with the folder before it's removed
    const done = await Promise.allSettled(Array.from({ length: Math.min(PARALLEL, starts.length) }, worker));
    const bad = done.find(d => d.status === 'rejected');
    if (bad) throw bad.reason;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
  return { model: MODEL, tokens, plays: mergePlays(parts, duration) };
}

module.exports = { findPlays, mergePlays, CHUNK };
