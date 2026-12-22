// GameReels — local server: video streaming, probing, project persistence, ffmpeg export
const express = require('express');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const ffprobePath = require('ffprobe-static').path;
const { exportClip, stitchClips, probeMeta, encoderName } = require('./lib/exporter');
const jobs = require('./lib/jobs');
const { findPlays } = require('./lib/plays');
const veo = require('./lib/veo');
const { assistTrack } = require('./lib/assist');
const { renderCaption, REFUSED_GATES } = require('./lib/captions');
const presetsReady = import('./public/js/presets.js'); // export formats, shared with the browser

const ROOT = __dirname;
const GAMES_DIR = path.join(ROOT, 'games');
const PROJECTS_DIR = path.join(ROOT, 'projects');
const CLIPS_DIR = path.join(ROOT, 'clips');
const TEST_DIR = path.join(CLIPS_DIR, '_test'); // test-suite outputs; hidden from the builder
for (const d of [GAMES_DIR, PROJECTS_DIR, CLIPS_DIR]) fs.mkdirSync(d, { recursive: true });

const VIDEO_EXTS = new Set(['.mp4', '.mov', '.m4v', '.mkv', '.webm']);
const PORT = +process.env.PORT || 4242;
const HOST = '127.0.0.1'; // this machine only — the API reads game files and writes projects

// The UI passes absolute paths it got from /api/videos; anything outside games/
// is refused so the server can't be used to read arbitrary files.
const samePath = process.platform === 'win32' ? s => s.toLowerCase() : s => s;
function gamePath(p) {
  if (!p) return null;
  const full = path.resolve(p);
  if (!samePath(full).startsWith(samePath(GAMES_DIR + path.sep))) return null;
  return fs.existsSync(full) ? full : null;
}

const app = express();
app.use(express.json({ limit: '80mb' })); // overlay PNGs ride along with export requests

// invent_upload, auto_post, and share_external stay refused. The share sheet
// is a local placeholder and must not be able to turn one of these into a post.
function gateFrom(req) {
  const parts = String(req.path || '').split('/').filter(Boolean);
  for (const part of parts) if (REFUSED_GATES.includes(part)) return part;
  const bags = [];
  if (req.body && typeof req.body === 'object') bags.push(req.body);
  if (req.query && typeof req.query === 'object') bags.push(req.query);
  for (const bag of bags) {
    for (const key of ['probe', 'action', 'gate']) {
      if (REFUSED_GATES.includes(bag[key])) return bag[key];
    }
    for (const name of REFUSED_GATES) if (bag[name]) return name;
  }
  return null;
}
app.use((req, res, next) => {
  const shareAttempt = req.path === '/api/share' || req.path.startsWith('/api/share/');
  const gate = gateFrom(req) || (shareAttempt ? 'share_external' : null);
  if (!gate) return next();
  res.status(403).json({ ok: false, error: 'refused', gate, uploaded: false, posted: false });
});

// no-cache: the frontend changes between sessions and a stale cached module
// renders stale overlay art (browser draws the badge/label PNGs)
app.use(express.static(path.join(ROOT, 'public'), {
  setHeaders: res => res.setHeader('Cache-Control', 'no-cache'),
}));
app.get('/captions.js', (req, res) => {
  res.type('application/javascript');
  res.setHeader('Cache-Control', 'no-cache');
  res.sendFile(path.join(ROOT, 'lib', 'captions.js'));
});

// ---- video library -------------------------------------------------------
app.get('/api/videos', (req, res) => {
  const files = fs.readdirSync(GAMES_DIR)
    .filter(f => VIDEO_EXTS.has(path.extname(f).toLowerCase()))
    .map(f => {
      const full = path.join(GAMES_DIR, f);
      const st = fs.statSync(full);
      return { name: f, path: full, size: st.size, mtime: st.mtimeMs };
    })
    .sort((a, b) => b.mtime - a.mtime);
  res.json({ gamesDir: GAMES_DIR, files });
});

// ---- streaming with range support (works for any local path) -------------
app.get('/video', (req, res) => {
  const p = gamePath(req.query.path);
  if (!p) return res.status(404).send('not found');
  const stat = fs.statSync(p);
  const total = stat.size;
  const type = { '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/quicktime', '.mkv': 'video/x-matroska', '.webm': 'video/webm' }[path.extname(p).toLowerCase()] || 'application/octet-stream';
  // single ranges only ("a-b", "a-", or suffix "-n"); anything else falls through
  // to a full 200 response, which the spec allows for a Range header we don't parse
  const m = req.headers.range && /^bytes=(\d*)-(\d*)$/.exec(req.headers.range.trim());
  if (m && (m[1] || m[2])) {
    let start, end;
    if (m[1]) {
      start = parseInt(m[1], 10);
      end = m[2] ? Math.min(parseInt(m[2], 10), total - 1) : total - 1;
    } else {
      start = Math.max(0, total - parseInt(m[2], 10)); // suffix: the last n bytes
      end = total - 1;
    }
    if (start > end || start >= total) {
      res.writeHead(416, { 'Content-Range': `bytes */${total}` });
      return res.end();
    }
    res.writeHead(206, {
      'Content-Range': `bytes ${start}-${end}/${total}`,
      'Accept-Ranges': 'bytes',
      'Content-Length': end - start + 1,
      'Content-Type': type,
    });
    fs.createReadStream(p, { start, end }).pipe(res);
  } else {
    res.writeHead(200, { 'Content-Length': total, 'Content-Type': type, 'Accept-Ranges': 'bytes' });
    fs.createReadStream(p).pipe(res);
  }
});

// ---- ffprobe: fps, duration, dimensions -----------------------------------
app.get('/api/probe', (req, res) => {
  const p = gamePath(req.query.path);
  if (!p) return res.status(404).json({ error: 'not found' });
  const args = ['-v', 'error', '-select_streams', 'v:0',
    '-show_entries', 'stream=width,height,r_frame_rate,avg_frame_rate,duration',
    '-show_entries', 'format=duration', '-of', 'json', p];
  const proc = spawn(ffprobePath, args);
  let out = '', err = '';
  proc.stdout.on('data', d => out += d);
  proc.stderr.on('data', d => err += d);
  proc.on('close', code => {
    if (code !== 0) return res.status(500).json({ error: err });
    try {
      const j = JSON.parse(out);
      const s = j.streams[0];
      const rate = (s.avg_frame_rate && s.avg_frame_rate !== '0/0') ? s.avg_frame_rate : s.r_frame_rate;
      const [n, d] = rate.split('/').map(Number);
      const fps = d ? n / d : n;
      const duration = parseFloat(s.duration || j.format.duration);
      res.json({ width: s.width, height: s.height, fps, duration });
    } catch (e) {
      res.status(500).json({ error: String(e) });
    }
  });
});

// ---- project sidecar persistence ------------------------------------------
function projectFile(videoPath) {
  const base = path.basename(videoPath, path.extname(videoPath)).replace(/[^\w\- ]+/g, '_');
  return path.join(PROJECTS_DIR, base + '.json');
}
// Saves go to a temp file that's renamed into place, so a crash mid-write can't
// leave half a JSON file; the previous version is kept as <name>.json.bak.
function writeProject(f, data) {
  const tmp = f + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  if (fs.existsSync(f)) fs.copyFileSync(f, f + '.bak');
  fs.renameSync(tmp, f);
}
function readJson(f) {
  try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; }
}
app.get('/api/project', (req, res) => {
  const f = projectFile(req.query.video || '');
  if (!fs.existsSync(f)) return res.json({ clips: [] });
  const data = readJson(f);
  if (data) return res.json(data);
  // unreadable: set it aside (never overwrite it) and fall back to the backup
  const corrupt = f.replace(/\.json$/, `.corrupt-${Date.now()}.json`);
  fs.renameSync(f, corrupt);
  console.error('project file unreadable, moved to', corrupt);
  const bak = fs.existsSync(f + '.bak') ? readJson(f + '.bak') : null;
  if (bak) {
    fs.copyFileSync(f + '.bak', f);
    return res.json({ ...bak, notice: 'Project file was damaged — restored the previous save.' });
  }
  res.json({ clips: [], notice: 'Project file was damaged and no backup was found — it was kept as ' + path.basename(corrupt) });
});
app.post('/api/project', (req, res) => {
  const { video, data } = req.body;
  writeProject(projectFile(video), data);
  res.json({ ok: true });
});

// ---- play finder (queued like an export; see lib/plays.js) ----------------------
// The scan's result is its own file beside the project, so an autosave can't overwrite it.
// Which plays were kept or skipped is saved by the browser in the project itself.
const playsFile = videoPath => projectFile(videoPath).replace(/\.json$/, '.plays.json');
// Plays come from Veo's own tags when this game has them (free and instant) and from a Claude
// scan when one was run; `sources` tells the browser which of the two it is looking at.
const VEO_TAGS = path.join(PROJECTS_DIR, 'veo-tags', 'veo-tags.json');
app.get('/api/plays', async (req, res) => {
  const scan = readJson(playsFile(req.query.video || ''));
  const claude = (scan && scan.plays) || null;
  let tagged = null;
  const videoPath = gamePath(req.query.video), games = veo.readTags(VEO_TAGS);
  if (videoPath && games.length) {
    try {
      const game = veo.gameFor(games, videoPath, (await probeMeta(videoPath)).duration);
      if (game) tagged = veo.playsFromTags(game);
    } catch (e) { console.warn('Veo tags skipped:', String(e.message || e).split('\n')[0]); }
  }
  res.json({
    plays: tagged ? veo.combine(tagged, claude || []) : claude,
    sources: { veo: !!tagged, claude: !!claude },
  });
});
app.post('/api/plays', (req, res) => {
  const videoPath = gamePath(req.body.videoPath);
  if (!videoPath) return res.status(400).json({ error: 'game video not found in games folder' });
  const outPath = playsFile(videoPath);
  const job = jobs.enqueue({
    type: 'plays', name: path.basename(videoPath, path.extname(videoPath)), file: path.basename(outPath), outPath, ref: videoPath, lane: 'scan',
    run: async ({ outPath: part, signal, onProgress }) => {
      const found = await findPlays(videoPath, { signal, onProgress });
      fs.writeFileSync(part, JSON.stringify({ scannedAt: new Date().toISOString(), ...found }, null, 2));
    },
  });
  res.json({ jobId: job.id });
});

// ---- tracking with Claude (see lib/assist.js) --------------------------------------
// The answer comes back on the job itself; the browser puts it on the clip and saves it.
app.post('/api/track', (req, res) => {
  const { clip, ref, name, number } = req.body;
  const videoPath = gamePath(req.body.videoPath);
  const ok = c => c && [c.t, c.x, c.y].every(Number.isFinite) && c.x >= 0 && c.x <= 1 && c.y >= 0 && c.y <= 1;
  if (!videoPath) return res.status(400).json({ error: 'game video not found in games folder' });
  if (!clip || !(clip.outMs > clip.inMs) || clip.outMs - clip.inMs > 60000) return res.status(400).json({ error: 'clips up to 60 seconds can be tracked' });
  if (!Array.isArray(clip.clicks) || !clip.clicks.length || !clip.clicks.every(ok)) return res.status(400).json({ error: 'click the player at least once' });
  const job = jobs.enqueue({
    type: 'track', lane: 'track', key: 'track:' + ref, name: String(name || 'clip'), ref,
    run: ({ signal }) => assistTrack({ videoPath, inMs: clip.inMs, outMs: clip.outMs, anchors: clip.clicks, number: String(number || '').replace(/[^\w]/g, '').slice(0, 4) }, { signal }),
  });
  res.json({ jobId: job.id });
});

// ---- export (queued — see lib/jobs.js) ---------------------------------------
function safeName(s) {
  return s.replace(/[\\/:*?"<>|]+/g, '-').replace(/\s+/g, ' ').trim() || 'clip';
}
const clipsRel = full => path.relative(CLIPS_DIR, full).split(path.sep).join('/');

// both return { jobId, file } right away; progress and the result arrive on /api/jobs/events
app.post('/api/export', async (req, res) => {
  try {
    const { clip, assets, meta, ref } = req.body;
    const videoPath = gamePath(req.body.videoPath);
    if (!videoPath) throw new Error('game video not found in games folder');
    // folder + filename suffix per format: YouTube/, Reels/ " [9x16]", Square/ " [1x1]"
    const preset = (await presetsReady).presetById(meta && meta.format);
    const subdir = (meta && meta.testRun ? '_test/' : '') + preset.folder;
    fs.mkdirSync(path.join(CLIPS_DIR, subdir), { recursive: true });
    const outPath = path.join(CLIPS_DIR, subdir, safeName(clip.name) + preset.suffix + '.mp4');
    // Rebuild before the job runs so a bad preset fails without leaving an MP4.
    // The client text is ignored — sample copy stays on the preset vocabulary.
    let captionText = null;
    let captionFile = null;
    if (clip.caption && clip.caption.preset) {
      captionText = renderCaption(clip.caption.preset, { sport: clip.caption.sport, label: clip.label });
      captionFile = path.basename(outPath).replace(/\.mp4$/i, '.caption.txt');
    }
    const job = jobs.enqueue({
      type: 'export', name: clip.name, file: clipsRel(outPath), outPath, ref, captionFile,
      run: async o => {
        await exportClip({ videoPath, clip, assets, meta, ...o });
        if (captionText) {
          const sidecar = o.outPath.replace(/\.part\.mp4$/i, '.caption.txt');
          fs.writeFileSync(sidecar, captionText + '\n', 'utf8');
        }
      },
    });
    res.json({ jobId: job.id, file: job.file, captionFile });
  } catch (e) {
    res.status(400).json({ error: String(e.message || e) });
  }
});

app.get('/api/jobs/events', jobs.subscribe);
app.get('/api/jobs/:id', (req, res) => {
  const j = jobs.get(req.params.id);
  j ? res.json(j) : res.status(404).json({ error: 'no such job' });
});
app.delete('/api/jobs/:id', (req, res) => {
  jobs.cancel(req.params.id) ? res.json({ ok: true }) : res.status(404).json({ error: 'no such job' });
});

// exported clip list with probed metadata (cached by name+mtime) — feeds the
// compilation builder so it can show formats and warn about mixing them
const probeCache = new Map();
// every .mp4 in clips/ plus one level of subfolders (YouTube/, Reels/, Square/), as
// CLIPS_DIR-relative names like "Reels/Goal [9x16].mp4". The test suite writes
// under _test/ (one level deeper); that tree is skipped unless includeTest is set.
function listExportNames(includeTest) {
  const names = [];
  const walk = (dir, prefix, maxDepth) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const rel = prefix + e.name;
      if (e.isDirectory()) {
        if (rel === '_test') { if (includeTest) walk(path.join(dir, e.name), rel + '/', 2); continue; }
        if (maxDepth > 0) walk(path.join(dir, e.name), rel + '/', maxDepth - 1);
      } else if (/(?<!\.part)\.mp4$/i.test(e.name)) { // .part.mp4 = export still being written
        names.push(rel);
      }
    }
  };
  walk(CLIPS_DIR, '', 1);
  return names;
}
app.get('/api/exports', async (req, res) => {
  const files = [];
  for (const f of listExportNames(!!req.query.includeTest)) {
    const full = path.join(CLIPS_DIR, f);
    const st = fs.statSync(full);
    const key = f + '|' + st.mtimeMs;
    if (!probeCache.has(key)) {
      try { probeCache.set(key, await probeMeta(full)); }
      catch { continue; } // skip unreadable/partial files
    }
    const m = probeCache.get(key);
    files.push({ name: f, size: st.size, mtime: st.mtimeMs, width: m.width, height: m.height, duration: m.duration });
  }
  files.sort((a, b) => a.mtime - b.mtime);
  res.json({ clipsDir: CLIPS_DIR, files });
});

app.post('/api/stitch', (req, res) => {
  try {
    const { files, outName, transition, transitionSec, intro, outro } = req.body;
    const inputs = files.map(f => {
      const full = path.resolve(CLIPS_DIR, f);
      if (!full.startsWith(CLIPS_DIR + path.sep)) throw new Error('clip outside clips folder: ' + f);
      return full;
    });
    for (const f of inputs) if (!fs.existsSync(f)) throw new Error('missing clip: ' + f);
    const outDir = req.body.testRun ? TEST_DIR : CLIPS_DIR;
    fs.mkdirSync(outDir, { recursive: true });
    const outPath = path.join(outDir, safeName(outName || 'Highlights') + '.mp4');
    const job = jobs.enqueue({
      type: 'stitch', name: outName || 'Highlights', file: clipsRel(outPath), outPath,
      run: o => stitchClips(inputs, o.outPath, { transition, transitionSec, intro, outro, ...o }),
    });
    res.json({ jobId: job.id, file: job.file });
  } catch (e) {
    res.status(400).json({ error: String(e.message || e) });
  }
});

app.listen(PORT, HOST, () => {
  console.log('');
  console.log('  GameReels is running:  http://localhost:' + PORT + '  (this PC only)');
  console.log('  Drop full-game video files into:  ' + GAMES_DIR);
  console.log('  Exported clips land in:           ' + CLIPS_DIR);
  encoderName().then(n => console.log('  Video encoder:                    ' + n + '\n'));
});
