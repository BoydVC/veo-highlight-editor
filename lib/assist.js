// Assisted tracking: the person clicks the player once (or a few times) and Claude finds the
// same player in a still every half second. Returns anchors in the project's own format.
const fs = require('fs');
const os = require('os');
const path = require('path');
const ffmpegPath = require('ffmpeg-static');
const { probeMeta } = require('./exporter');
const { MODEL, run, askClaude } = require('./claude');

const STEP_SEC = 0.5;
// the strip of the frame that holds the field; full width at full resolution
const CROP_Y = 0.222, CROP_H = 0.704;

const SCHEMA = {
  type: 'object', required: ['points'], additionalProperties: false,
  properties: { points: { type: 'array', items: {
    type: 'object', required: ['n', 'x', 'y', 'seen', 'sure'], additionalProperties: false,
    properties: { n: { type: 'integer' }, x: { type: 'number' }, y: { type: 'number' }, seen: { type: 'boolean' }, sure: { type: 'boolean' } },
  } } },
};

function promptFor({ files, w, h, marked, step, number }) {
  return `These ${files.length} pictures are one continuous stretch of a girls' lacrosse game, ${step.toFixed(2)} seconds apart, in order: ${files.join(', ')}. Read all of them with the Read tool, many per message. Each is ${w} x ${h} pixels, and the yellow number at the top left is its picture number. The camera pans and zooms, so everyone shifts between pictures even when standing still.

Follow ONE player through all of them. In picture${marked.length > 1 ? 's' : ''} ${marked.join(', ')} a yellow triangle labeled HER points up at that player's feet; the player stands directly above its tip.${number ? ` The jersey number is ${number}; use it when you can read it.` : ''}

Work outward from each marked picture one picture at a time. Use team color, hair, sleeves, socks, stick, running direction, and where the player is relative to field lines and to the players nearby. When players cross or bunch up, look at the pictures before and after, and work out who came out on which side.

For every picture give n, and x and y of the point on the ground midway between the player's feet, in pixels of the full ${w} x ${h} picture. seen is false when the player is hidden or out of the picture; then give your best estimate of where the player is. sure is false when the player could be someone else, including every picture after a crossing you could not resolve.`;
}

// pictures on a half-second grid that passes exactly through the first click
async function makeFrames({ videoPath, inMs, outMs, anchors, width, height, fps, dir, signal }) {
  const every = Math.max(1, Math.round(fps * STEP_SEC)), stepMs = every / fps * 1000;
  const first = anchors[0].t - Math.floor((anchors[0].t - inMs) / stepMs + 1e-6) * stepMs;
  const count = Math.floor((outMs - first) / stepMs + 1e-6) + 1;
  const times = Array.from({ length: count }, (_, i) => first + i * stepMs);
  const y0 = Math.round(height * CROP_Y / 2) * 2, h = Math.round(height * CROP_H / 2) * 2;
  const font = process.platform === 'win32' ? "fontfile='/Windows/Fonts/arialbd.ttf':" : '';
  const size = Math.round(height / 36);
  const marks = new Map();
  for (const a of anchors) {
    const i = Math.round((a.t - first) / stepMs);
    if (i >= 0 && i < count && Math.abs(times[i] - a.t) <= stepMs / 2 + 1) marks.set(i, a);
  }
  const text = (t, x, y, extra) => `drawtext=${font}text='${t}':x=${x}:y=${y}:fontsize=${size}:fontcolor=yellow:borderw=3:bordercolor=black${extra}`;
  const vf = [`select='not(mod(n\\,${every}))'`, `crop=iw:${h}:0:${y0}`, text('%{eif\\:n+1\\:d}', 10, 8, '')];
  for (const [i, a] of marks) {
    const x = Math.round(a.x * width), y = Math.round(a.y * height) - y0;
    vf.push(text('\u25B2', `${x}-tw/2`, y + 4, `:enable='eq(n,${i})'`), text('HER', `${x}-tw/2`, y + 6 + size, `:enable='eq(n,${i})'`));
  }
  const r = await run(ffmpegPath, ['-v', 'error', '-y', '-ss', (Math.max(0, first - 500 / fps) / 1000).toFixed(4), '-i', videoPath, '-an',
    '-vf', vf.join(','), '-fps_mode', 'passthrough', '-frames:v', String(count), '-q:v', '2', path.join(dir, 'p%02d.jpg')], { signal });
  if (r.code !== 0) throw new Error('could not read the video: ' + r.err.trim().split('\n').pop());
  const files = fs.readdirSync(dir).filter(f => /^p\d+\.jpg$/.test(f)).sort();
  return { files, times, y0, h, stepMs, marked: [...marks.keys()].map(i => i + 1).sort((a, b) => a - b) };
}

async function assistTrack({ videoPath, inMs, outMs, anchors, number }, { signal, ask = askClaude, effort, onFrames } = {}) {
  const { width, height, fps } = await probeMeta(videoPath);
  const clicks = anchors.slice().sort((a, b) => a.t - b.t);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gr-track-'));
  try {
    const f = await makeFrames({ videoPath, inMs, outMs, anchors: clicks, width, height, fps, dir, signal });
    if (onFrames) onFrames(dir, f);
    const { points, tokens } = await ask({ prompt: promptFor({ files: f.files, w: width, h: f.h, marked: f.marked, step: f.stepMs / 1000, number }), schema: SCHEMA, cwd: dir, signal, effort });
    const got = new Map(); // one point per picture
    for (const p of points) if (p.n >= 1 && p.n <= f.files.length && Number.isFinite(p.x) && Number.isFinite(p.y)) got.set(p.n, p);
    const out = [...got.values()].sort((a, b) => a.n - b.n).map(p => ({
      t: Math.round(f.times[p.n - 1]),
      x: Math.min(1, Math.max(0, p.x / width)), y: Math.min(1, Math.max(0, (p.y + f.y0) / height)),
      ...(p.seen && p.sure ? {} : { check: true }),
    }));
    if (out.length < f.files.length * 0.6) throw new Error('Claude lost the player in this clip. Add a click or two and try again');
    // the person's own clicks win over anything Claude said for the same moment
    const merged = out.filter(p => !clicks.some(c => Math.abs(c.t - p.t) <= f.stepMs / 2));
    merged.push(...clicks.map(({ t, x, y }) => ({ t, x, y })));
    return { anchors: merged.sort((a, b) => a.t - b.t), model: MODEL, tokens };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

module.exports = { assistTrack };
