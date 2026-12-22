// Veo's own event tags as a source of plays. The tags are read once from the club's Veo pages
// into projects/veo-tags/veo-tags.json: { games: [{ date, durationSec, events: [{ t, type }] }] },
// where t is the second Veo's clip starts. Nothing here goes online or uses Claude.
const fs = require('fs');
const path = require('path');

const TYPES = { 'Faceoff/Draw': 'draw', Goal: 'goal' };
const LABEL = { draw: 'Draw Win', goal: 'Goal' };
// clip window around Veo's time, from how 28 hand-made draw and goal clips sat around it
const WINDOW = { draw: [3, 14], goal: [-3, 10] };
// A Claude play this many seconds before/after a Veo one is the same play. On three games
// scanned both ways the gap was -3 to 3 s for draws and 0 to 8 s for goals.
const SAME = { draw: [-8, 8], goal: [-6, 14] };
const MERGE = 12; // two Veo tags of one type closer than this are one play

function readTags(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')).games || []; } catch { return []; }
}

const datesIn = name => name.match(/(?<!\d)20\d\d-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])(?!\d)/g) || [];

// A game file is matched by its length, plus the date when the file name has one. No match, or
// more than one, means no tags: showing another game's plays would be worse than showing none.
function gameFor(games, videoPath, duration) {
  const dates = datesIn(path.basename(videoPath));
  const hits = games.filter(g => Math.abs(g.durationSec - duration) < 1.5 && (!dates.length || dates.includes(g.date)));
  return hits.length === 1 ? hits[0] : null;
}

function playsFromTags(game) {
  const ms = s => Math.round(Math.min(Math.max(s, 0), game.durationSec) * 1000);
  const last = {}, plays = [];
  for (const e of game.events.slice().sort((a, b) => a.t - b.t)) {
    const type = TYPES[e.type];
    if (!type || !Number.isFinite(e.t) || (type in last && e.t - last[type] < MERGE)) continue;
    last[type] = e.t;
    const [a, b] = WINDOW[type];
    const p = { id: 'v' + type[0] + e.t, type, label: LABEL[type], t: e.t, sure: true, from: 'Veo', inMs: ms(e.t + a), outMs: ms(e.t + b) };
    if (p.outMs - p.inMs >= 1000) plays.push(p);
  }
  return plays;
}

// Veo's plays, plus whatever Claude found that Veo didn't tag. A play both found keeps Veo's
// time and remembers Claude's id in `also`, so an answer given to either one counts.
function combine(veo, claude) {
  const out = veo.map(p => ({ ...p })), taken = new Set();
  for (const c of claude) {
    const twin = out.filter(p => p.from === 'Veo' && p.type === c.type && !taken.has(p.id)
      && c.t - p.t >= SAME[p.type][0] && c.t - p.t <= SAME[p.type][1])
      .sort((a, b) => Math.abs(c.t - a.t) - Math.abs(c.t - b.t))[0];
    if (twin) { taken.add(twin.id); twin.also = c.id; twin.both = true; }
    else out.push({ ...c, from: 'Claude' });
  }
  return out.sort((a, b) => a.t - b.t);
}

module.exports = { readTags, gameFor, playsFromTags, combine };
