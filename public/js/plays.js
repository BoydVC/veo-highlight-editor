// Play finder client: plays come from Veo's own tags when the game has them, and from a Claude
// scan on request. Then it walks through them one play at a time.
// Keep makes a normal labeled clip; answers are saved with the project, so a review can be
// stopped and picked up later.
import { createClip, renderClips, renameAuto } from './clips.js';
import { $, video, state, fmtTime, toast } from './core.js';
import { jobsSeen, isActive, renderJobsPill } from './export.js';
import { restoreSpeed } from './player.js';
import { answered, pending } from './playlist.js';
import { saveProject } from './project.js';
import { drawTimeline } from './timeline.js';
import { exitAssist } from './assist.js';
import { exitTracking } from './tracking.js';

const REVIEW_SPEED = 2;
// Goals are timed from the players' reaction, sometimes 10 s late, so start watching earlier
// than the proposed clip. Press I at the real start if the shot comes before the green line.
// Veo's goal times are closer, so those need less.
const leadMs = p => p.type !== 'goal' ? 0 : p.from === 'Veo' ? 4000 : 8000;
const watchFrom = p => Math.max(0, Math.min(p.inMs, state.inMs ?? p.inMs) - leadMs(p)) / 1000;
const undo = []; // { play, clipId } for each answer given in this sitting

// Veo's tags are in, and Claude hasn't been asked for a second look
const veoOnly = () => state.playSources.veo && !state.playSources.claude;
function scanJob() { return [...jobsSeen.values()].find(j => j.type === 'plays' && j.ref === state.videoPath && isActive(j)); }

export async function loadPlays() {
  const path = state.videoPath;
  const res = await fetch('/api/plays?video=' + encodeURIComponent(path)).then(r => r.json()).catch(() => ({ plays: null }));
  if (path !== state.videoPath) return; // another game was opened meanwhile
  state.plays = res.plays;
  state.playSources = res.sources || {};
  renderFindButton(); drawTimeline();
}

export function renderFindButton() {
  const b = $('findPlaysBtn'), left = pending().length;
  b.classList.toggle('hidden', !state.videoPath);
  b.classList.toggle('todo', left > 0);
  b.disabled = !!scanJob();
  b.textContent = scanJob() ? 'Finding Plays…' : left ? `Review ${left} Play${left === 1 ? '' : 's'}` : veoOnly() ? 'Find Missed Plays' : 'Find Plays';
}

export function onPlaysJob(j) {
  if (j.ref !== state.videoPath) {
    if (j.status === 'done') toast(`✓ Plays found in ${j.name}. Open that game to review them`, false, 6000);
    return;
  }
  renderFindButton();
  if (j.status === 'failed') toast('✗ ' + j.error, true, 8000);
  if (j.status === 'done') {
    loadPlays().then(() => {
      const extra = (state.plays || []).filter(p => p.from === 'Claude').length;
      toast(state.playSources.veo
        ? (extra ? `✓ Claude found ${extra} play${extra === 1 ? '' : 's'} that Veo didn't tag. Press Review to check` : '✓ Claude found nothing that Veo missed')
        : state.plays && state.plays.length
          ? `✓ Found ${state.plays.length} plays. Press Review to go through them`
          : 'No draws or goals found in this game', false, 6000);
    });
  }
}

$('findPlaysBtn').onclick = () => {
  if (pending().length) return startReview();
  $('playsIntro').textContent = veoOnly()
    ? `Veo's own tags gave the ${state.plays.length} draws and goals for this game. Claude can look through the whole game for any that Veo missed, usually in 1 to 3 minutes. Only new plays are added to your review.`
    : 'Claude looks through the whole game and lists the draws and goals, usually in 1 to 3 minutes. You then keep or skip each one.';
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
  const done = state.plays.filter(answered).length;
  $('reviewCount').textContent = `${done + 1} of ${done + pending().length}`;
  $('reviewLabel').textContent = play.label + (play.sure ? '' : '?');
  $('reviewTime').textContent = fmtTime(play.t, false) + (play.both ? ' · Veo and Claude' : play.from ? ' · ' + play.from : '');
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
  delete state.playReview[last.play.id]; delete state.playReview[last.play.also];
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
