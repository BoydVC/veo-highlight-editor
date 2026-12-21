// Play finder client: starts the scan, then walks through what it found one play at a time.
// Keep makes a normal labeled clip; answers are saved with the project, so a review can be
// stopped and picked up later.
import { createClip, renderClips, renameAuto } from './clips.js';
import { $, video, state, fmtTime, toast } from './core.js';
import { jobsSeen, isActive, renderJobsPill } from './export.js';
import { restoreSpeed } from './player.js';
import { saveProject } from './project.js';
import { drawTimeline } from './timeline.js';
import { exitAssist } from './assist.js';
import { exitTracking } from './tracking.js';

const REVIEW_SPEED = 2;
// Goals are timed from the players' reaction, sometimes 10 s late, so start watching earlier
// than the proposed clip. Press I at the real start if the shot comes before the green line.
const LEAD_MS = { goal: 8000 };
const watchFrom = p => Math.max(0, Math.min(p.inMs, state.inMs ?? p.inMs) - (LEAD_MS[p.type] || 0)) / 1000;
const undo = []; // { play, clipId } for each answer given in this sitting

function pending() { return (state.plays || []).filter(p => !state.playReview[p.id]); }
function scanJob() { return [...jobsSeen.values()].find(j => j.type === 'plays' && j.ref === state.videoPath && isActive(j)); }

export async function loadPlays() {
  const path = state.videoPath;
  const res = await fetch('/api/plays?video=' + encodeURIComponent(path)).then(r => r.json()).catch(() => ({ plays: null }));
  if (path !== state.videoPath) return; // another game was opened meanwhile
  state.plays = res.plays;
  renderFindButton(); drawTimeline();
}

export function renderFindButton() {
  const b = $('findPlaysBtn'), left = pending().length;
  b.classList.toggle('hidden', !state.videoPath);
  b.classList.toggle('todo', left > 0);
  b.disabled = !!scanJob();
  b.textContent = scanJob() ? 'Finding Plays…' : left ? `Review ${left} Play${left === 1 ? '' : 's'}` : 'Find Plays';
}

export function onPlaysJob(j) {
  if (j.ref !== state.videoPath) {
    if (j.status === 'done') toast(`✓ Plays found in ${j.name}. Open that game to review them`, false, 6000);
    return;
  }
  renderFindButton();
  if (j.status === 'failed') toast('✗ ' + j.error, true, 8000);
  if (j.status === 'done') {
    loadPlays().then(() => toast(state.plays && state.plays.length
      ? `✓ Found ${state.plays.length} plays. Press Review to go through them`
      : 'No draws or goals found in this game', false, 6000));
  }
}

$('findPlaysBtn').onclick = () => {
  if (pending().length) return startReview();
  $('playsDlg').showModal();
};
$('playsCancel').onclick = () => $('playsDlg').close();
$('playsStart').onclick = async () => {
  $('playsDlg').close();
  const res = await fetch('/api/plays', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ videoPath: state.videoPath }),
  }).then(r => r.json()).catch(e => ({ error: e.message }));
  if (res.error) return toast('✗ ' + res.error, true, 6000);
  renderFindButton(); renderJobsPill();
  toast('Finding plays. You can keep working, progress is in the top bar', false, 4000);
};

// ---------- review ----------------------------------------------------------------
function startReview() {
  exitTracking(true);
  exitAssist(true);
  undo.length = 0;
  show(pending()[0]);
}

// the play loops at 2x between its in and out marks until it's answered; I / O move the marks
function show(play) {
  if (!play) {
    exitReview(true);
    return toast('✓ All plays reviewed. Next: Track with Claude, above the clip list', false, 5000);
  }
  state.reviewing = play;
  state.inMs = play.inMs; state.outMs = play.outMs;
  const total = state.plays.length;
  $('reviewCount').textContent = `${total - pending().length + 1} of ${total}`;
  $('reviewLabel').textContent = play.label + (play.sure ? '' : '?');
  $('reviewTime').textContent = fmtTime(play.t, false);
  $('reviewBack').disabled = !undo.length;
  $('reviewBanner').classList.remove('hidden');
  video.currentTime = watchFrom(play);
  video.playbackRate = REVIEW_SPEED; // not setSpeed(): the saved scanning speed comes back afterwards
  $('speed').value = String(REVIEW_SPEED);
  video.play().catch(() => { /* still loading; Space starts it */ });
  renderFindButton(); drawTimeline();
}
video.addEventListener('timeupdate', () => {
  const p = state.reviewing;
  if (p && !video.paused && state.outMs != null && video.currentTime * 1000 >= Math.max(state.outMs, p.outMs)) {
    video.currentTime = watchFrom(p);
  }
});

function answer(play, verdict, clipId) {
  state.playReview[play.id] = verdict;
  undo.push({ play, clipId });
  saveProject();
  show(pending()[0]);
}
export function keepPlay(label) {
  const p = state.reviewing;
  if (!p) return;
  // setting In past Out (or the reverse) clears the other mark; fall back to the found one
  if (state.inMs == null) state.inMs = Math.min(p.inMs, state.outMs - 1000);
  if (state.outMs == null) state.outMs = Math.max(p.outMs, state.inMs + 1000);
  const clip = createClip(typeof label === 'string' ? label : p.label);
  toast(`✓ Kept as ${clip.label}`, false, 1200);
  answer(p, 'yes', clip.id);
}
export function skipPlay() { if (state.reviewing) answer(state.reviewing, 'no'); }
export function prevPlay() {
  const last = undo.pop();
  if (!last) return;
  delete state.playReview[last.play.id];
  if (last.clipId) { // take back the clip it made
    state.clips = state.clips.filter(c => c.id !== last.clipId);
    if (state.selectedId === last.clipId) state.selectedId = state.clips[0] ? state.clips[0].id : null;
    renameAuto(); renderClips();
  }
  saveProject();
  show(last.play);
}
export function exitReview(silent) {
  if (!state.reviewing) return;
  state.reviewing = null;
  state.inMs = state.outMs = null;
  $('reviewBanner').classList.add('hidden');
  video.pause();
  video.playbackRate = 1; $('speed').value = '1';
  restoreSpeed();
  renderFindButton(); drawTimeline();
  if (!silent && pending().length) toast(`${pending().length} plays left. Your answers are saved`);
}
$('reviewYes').onclick = () => keepPlay();
$('reviewNo').onclick = () => skipPlay();
$('reviewBack').onclick = () => prevPlay();
$('reviewDone').onclick = () => exitReview();
