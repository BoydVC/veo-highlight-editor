// Which found plays still need an answer. Shared by the review screen and the timeline.
import { state } from './core.js';

export const answered = p => state.playReview[p.id] || state.playReview[p.also];
// already clipped by hand: a clip with the same label covers at least half of the play
const clipped = p => state.clips.some(c => c.label === p.label
  && Math.min(c.outMs, p.outMs) - Math.max(c.inMs, p.inMs) >= Math.min(c.outMs - c.inMs, p.outMs - p.inMs) / 2);
export const pending = () => (state.plays || []).filter(p => !answered(p) && !clipped(p));
