// Tracking with Claude: click the player once per clip, Claude follows them, and the few
// moments it wasn't sure of come back for a yes or a corrected click.
import { renderClips } from './clips.js';
import { $, video, overlay, wrap, state, clamp, toast, videoRect } from './core.js';
import { jobsSeen, jobsSynced, isActive, renderJobsPill } from './export.js';
import { drawOverlay, stepFrames } from './player.js';
import { exitReview } from './plays.js';
import { saveProject } from './project.js';
import { settings } from './settings.js';
import { spotsToCheck } from './spots.js';
import { drawTimeline } from './timeline.js';
import { exitTracking } from './tracking.js';

// state.assist: null, or { mode: 'pick', queue: [clip ids], total }
//                      or { mode: 'check', queue: [{ clipId, t }], total, fixed: Map(clip id → clicks) }
const HALF_SEC = () => Math.round(state.fps / 2);
const byId = id => state.clips.find(c => c.id === id);
const untracked = () => state.clips.filter(c => !c.trackJobId && !(c.anchors && c.anchors.length));
const allSpots = () => state.clips.flatMap(c => c.trackJobId ? [] : spotsToCheck(c.anchors || []).map(t => ({ clipId: c.id, t })));

export function renderAssistBar() {
  const n = untracked().length, spots = allSpots().length;
  $('assistTrackBtn').classList.toggle('hidden', !n);
  $('assistTrackBtn').textContent = `Track ${n} clip${n === 1 ? '' : 's'} with Claude`;
  $('assistCheckBtn').classList.toggle('hidden', !spots);
  $('assistCheckBtn').textContent = `Check ${spots} spot${spots === 1 ? '' : 's'}`;
}

// asked once per browser: stills of the clip leave this PC
function allowed() {
  if (localStorage.getItem('gr-claude-track') === 'ok') return true;
  if (!confirm('Claude will follow your player using still pictures from the clip. They are sent through your Claude Code login. The video stays on this PC.\n\nUse Claude for tracking?')) return false;
  localStorage.setItem('gr-claude-track', 'ok');
  return true;
}

// ---------- sending a clip to Claude --------------------------------------------------
export async function sendToClaude(c, clicks) {
  try {
    const res = await fetch('/api/track', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ videoPath: state.videoPath, ref: c.id, name: c.name, number: settings.number, clip: { inMs: c.inMs, outMs: c.outMs, clicks } }),
    }).then(r => r.json());
    if (res.error) throw new Error(res.error);
    c.clicks = clicks; c.trackJobId = res.jobId;
    if (!jobsSeen.has(res.jobId)) jobsSeen.set(res.jobId, { id: res.jobId, type: 'track', name: c.name, status: 'queued', progress: 0 });
    syncTrackJob(c); renderJobsPill();
  } catch (e) {
    c.status = '✗ ' + e.message; c.statusKind = 'err';
    renderClips();
  }
  saveProject();
}

// mirror a clip's tracking job onto its card, and take over the result when it's done
export function syncTrackJob(c) {
  if (!c.trackJobId) return;
  const j = jobsSeen.get(c.trackJobId);
  const set = (msg, kind) => { c.status = msg; c.statusKind = kind; renderClips(); };
  if (!j) {
    if (jobsSynced) { delete c.trackJobId; set('✗ Tracking was interrupted. Click the player again', 'err'); saveProject(); }
    return;
  }
  if (isActive(j)) return set(j.status === 'queued' ? '⏳ Waiting for Claude' : '⏳ Claude is following the player', 'busy');
  delete c.trackJobId;
  if (j.status === 'done') {
    c.anchors = j.result.anchors;
    const n = spotsToCheck(c.anchors).length;
    set(n ? `✓ Tracked. ${n} spot${n === 1 ? '' : 's'} to check` : '✓ Tracked', 'ok');
  } else if (j.status === 'cancelled') set('Tracking cancelled', '');
  else set('✗ ' + j.error, 'err');
  saveProject(); drawOverlay(); drawTimeline();
}

// ---------- modes ------------------------------------------------------------------------
function begin(assist) {
  exitTracking(true); exitReview(true); exitAssist(true);
  state.assist = assist;
  video.pause();
  wrap.classList.add('tracking');
  $('assistBanner').classList.remove('hidden');
  next();
}
export function exitAssist(silent) {
  if (!state.assist) return;
  state.assist = null;
  video.pause();
  wrap.classList.remove('tracking');
  $('assistBanner').classList.add('hidden');
  renderClips(); drawTimeline();
  if (!silent) toast('Stopped. Everything so far is saved');
}
$('assistTrackBtn').onclick = () => {
  if (allowed()) begin({ mode: 'pick', queue: untracked().map(c => c.id), total: untracked().length });
};
$('assistCheckBtn').onclick = () => begin({ mode: 'check', queue: allSpots(), total: allSpots().length, fixed: new Map() });

function next() {
  const a = state.assist, check = a.mode === 'check';
  while (a.queue.length && !byId(check ? a.queue[0].clipId : a.queue[0])) a.queue.shift(); // deleted meanwhile
  if (!a.queue.length) return finish();
  const c = byId(check ? a.queue[0].clipId : a.queue[0]);
  state.selectedId = c.id;
  video.pause();
  video.currentTime = (check ? a.queue[0].t : c.inMs) / 1000 + 0.001;
  $('assistCount').textContent = `${a.total - a.queue.length + 1} of ${a.total}`;
  $('assistAsk').textContent = check ? 'Is the ring on the right player?' : `Click the player's feet${c.label ? ` (${c.label})` : ''}`;
  $('assistHint').textContent = check ? 'If not, click the right player' : 'Hidden? Move with ← →';
  $('assistYes').classList.toggle('hidden', !check);
  $('assistSkip').classList.toggle('hidden', check);
  renderClips(); drawTimeline();
}
function finish() {
  const { mode, fixed } = state.assist;
  exitAssist(true);
  if (mode === 'pick') return toast('Claude is following your player. Check the spots it asks about when it\'s done', false, 5000);
  // a corrected click changes who is followed around it, so those clips go back with every click so far
  for (const [id, clicks] of fixed) { const c = byId(id); if (c) sendToClaude(c, clicks); }
  toast(fixed.size ? `Claude is redoing ${fixed.size} clip${fixed.size === 1 ? '' : 's'} with your corrections` : '✓ All spots checked', false, 4000);
}

export function assistYes() {
  const a = state.assist;
  if (!a || a.mode !== 'check') return;
  const { clipId, t } = a.queue.shift(), c = byId(clipId);
  // right here means right since the spot before it; clear those flags
  let i = c.anchors.findIndex(p => p.t === t);
  const prev = Math.max(-1, ...spotsToCheck(c.anchors).filter(s => s < t));
  for (; i >= 0 && c.anchors[i].check && c.anchors[i].t > prev; i--) delete c.anchors[i].check;
  if (!spotsToCheck(c.anchors).length) { c.status = '✓ Tracked and checked'; c.statusKind = 'ok'; }
  saveProject();
  next();
}
export function assistSkip() {
  if (!state.assist || state.assist.mode !== 'pick') return;
  state.assist.queue.shift();
  next();
}

overlay.addEventListener('click', e => {
  const a = state.assist;
  if (!a) return;
  const r = videoRect(), rect = wrap.getBoundingClientRect();
  const x = (e.clientX - rect.left - r.x) / r.w, y = (e.clientY - rect.top - r.y) / r.h;
  if (x < 0 || x > 1 || y < 0 || y > 1) return;
  const c = byId(a.mode === 'check' ? a.queue[0].clipId : a.queue[0]);
  const click = { t: clamp(Math.round(video.currentTime * 1000), c.inMs, c.outMs), x, y };
  if (a.mode === 'pick') {
    a.queue.shift();
    sendToClaude(c, [click]);
    return next();
  }
  const before = a.fixed.get(c.id) || c.clicks || [];
  a.fixed.set(c.id, [...before.filter(p => Math.abs(p.t - click.t) > 200), click].sort((p, q) => p.t - q.t));
  a.queue = a.queue.filter(q => q.clipId !== c.id); // the redo answers this clip's other spots
  next();
});

// from manual tracking: hand over the clicks placed so far
export function finishWithClaude() {
  const c = state.tracking && byId(state.tracking.clipId);
  if (!c) return;
  if (!c.anchors.length) return toast('Click the player at least once first', true);
  if (!allowed()) return;
  const clicks = c.anchors.map(({ t, x, y }) => ({ t, x, y }));
  exitTracking(true);
  sendToClaude(c, clicks);
}

export function assistKey(k, e) {
  if (k === 'escape') exitAssist();
  else if (k === 'y') assistYes();
  else if (k === 's') assistSkip();
  else if (k === 'arrowright' || k === 'arrowleft') stepFrames((k === 'arrowright' ? 1 : -1) * (e.shiftKey ? 1 : HALF_SEC()));
  else if (k === ' ') video.paused ? video.play() : video.pause();
  else return;
  e.preventDefault();
}
$('assistYes').onclick = assistYes;
$('assistSkip').onclick = assistSkip;
$('assistDone').onclick = () => exitAssist();
$('trackAssist').onclick = finishWithClaude;
