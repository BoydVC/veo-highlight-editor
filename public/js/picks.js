// Which exported clips the Compilation Builder starts with: only the open game's, in the applied
// shape, listed first. The rest stay in the list, unchecked. No DOM here, so Node can test it.
import { shapeOf } from './presets.js';

// "Reels/Game 01 Goal [9x16].mp4" → "Game 01 Goal": the same clip in any shape
const stem = file => file.split('/').pop().replace(/( \[(9x16|1x1)\])?\.mp4$/i, '');

export function startingPicks(files, { clips = [], videoName = null, ratio = null } = {}) {
  const exported = clips.map(c => c.exportedFile).filter(Boolean);
  const order = new Map(exported.map((f, i) => [stem(f), i])); // clip-list order, not export time
  const base = videoName && videoName.replace(/ {2,}/g, ' ') + ' ';
  const named = f => base && stem(f.name).startsWith(base) && /^\d\d\b/.test(stem(f.name).slice(base.length));

  const gameClips = list => {
    const mine = list.filter(f => order.has(stem(f.name)));
    if (mine.length && mine.length >= order.size) return mine.sort((a, b) => order.get(stem(a.name)) - order.get(stem(b.name)));
    // Nothing recorded, or a recorded file isn't there (exported again under another number):
    // take everything with the game's automatic names, "<game> 01 Goal", in name order.
    return list.filter(f => mine.includes(f) || named(f)).sort((a, b) => stem(a.name).localeCompare(stem(b.name)));
  };
  const shaped = gameClips(files.filter(f => shapeOf(f.width, f.height) === ratio));
  // nothing in this shape: what was exported last
  const picked = shaped.length ? shaped : gameClips(files.filter(f => exported.includes(f.name)));
  return [...picked.map(f => ({ ...f, checked: true })),
    ...files.filter(f => !picked.includes(f)).map(f => ({ ...f, checked: false }))];
}
