// Job queue. Work runs in lanes so one kind doesn't hold up another: exports and stitches
// one at a time (a full-frame encode already keeps every core busy), game scans one at a
// time, and tracking three at a time (it mostly waits on Claude). Progress is pushed to the
// browser over Server-Sent Events, and any job can be cancelled. Output is written as "<name>.part.mp4" and renamed
// once ffmpeg finishes, so a half-written or cancelled file never shows up in the
// Compilation Builder.
const fs = require('fs');

const jobs = new Map();      // id → job, kept for the session so a reloaded page can reattach
const queue = [];            // ids waiting to run
const LANES = { export: 1, scan: 1, track: 3 };
const running = new Map();   // job → its AbortController
const listeners = new Set(); // open SSE responses
let seq = 0;

const ACTIVE = new Set(['queued', 'running']);

// what the browser sees — the run closure (which holds the overlay PNGs) and paths stay here
function view(j) {
  const { id, type, name, file, status, progress, error, ref, captionFile } = j;
  const out = { id, type, name, file, status, progress, error, ref };
  if (captionFile) out.captionFile = captionFile;
  if (j.result) out.result = j.result;
  return out;
}

function send(res, event, data) {
  res.write((event ? `event: ${event}\n` : '') + `data: ${JSON.stringify(data)}\n\n`);
}

// progress ticks are throttled to ~4/s; status changes always go out
function update(job, patch, force) {
  Object.assign(job, patch);
  const now = Date.now();
  if (!force && now - (job.sentAt || 0) < 250) return;
  job.sentAt = now;
  for (const res of listeners) send(res, null, view(job));
}

// spec: { type: 'export'|'stitch', name, file (clips-relative, for display), outPath,
//         ref (opaque to the server — the browser uses it to find the clip),
//         run({ outPath, signal, onProgress }), lane?, key? }
// Without an outPath the job writes no file: what run() resolves to becomes job.result.
// The same output file (or key) can't be queued twice; asking again returns the live job.
function enqueue(spec) {
  for (const j of jobs.values()) {
    if ((spec.outPath ? j.outPath === spec.outPath : j.key === spec.key) && ACTIVE.has(j.status)) return j;
  }
  const job = { ...spec, id: Date.now().toString(36) + '-' + (++seq), status: 'queued', progress: 0, error: null };
  jobs.set(job.id, job);
  queue.push(job.id);
  update(job, {}, true);
  pump();
  return job;
}

const laneOf = job => job.lane || 'export';
function pump() {
  for (const lane of Object.keys(LANES)) {
    let busy = [...running.keys()].filter(j => laneOf(j) === lane).length;
    while (busy < LANES[lane]) {
      const i = queue.findIndex(id => laneOf(jobs.get(id)) === lane);
      if (i < 0) break;
      work(jobs.get(queue.splice(i, 1)[0]));
      busy++;
    }
  }
}

async function work(job) {
  const controller = new AbortController();
  running.set(job, controller);
  update(job, { status: 'running' }, true);
  const part = job.outPath && job.outPath.replace(/\.mp4$/i, '') + '.part.mp4';
  try {
    const result = await job.run({ outPath: part, signal: controller.signal, onProgress: p => update(job, { progress: p }) });
    if (!part) job.result = result;
    try {
      if (part) fs.renameSync(part, job.outPath);
    } catch (e) {
      throw new Error(`couldn't replace ${job.file} — is it open in a video player? (${e.code || e.message})`);
    }
    update(job, { status: 'done', progress: 1 }, true);
  } catch (e) {
    if (part) fs.rmSync(part, { force: true });
    if (controller.signal.aborted) {
      update(job, { status: 'cancelled' }, true);
    } else {
      console.error(job.type + ' failed:', e);
      update(job, { status: 'failed', error: String(e.message || e) }, true);
    }
  } finally {
    job.run = null; // drop the overlay PNGs
    running.delete(job);
    pump();
  }
}

function cancel(id) {
  const job = jobs.get(id);
  if (!job) return false;
  if (job.status === 'queued') {
    queue.splice(queue.indexOf(id), 1);
    job.run = null;
    update(job, { status: 'cancelled' }, true);
  } else if (running.has(job)) {
    running.get(job).abort();
  }
  return true;
}

const get = id => jobs.get(id) && view(jobs.get(id));

// SSE: a snapshot of every job first, then one message per change
function subscribe(req, res) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
  send(res, 'snapshot', [...jobs.values()].map(view));
  listeners.add(res);
  const ping = setInterval(() => res.write(': ping\n\n'), 25000);
  req.on('close', () => { clearInterval(ping); listeners.delete(res); });
}

module.exports = { enqueue, cancel, get, subscribe };
