// Which moments of a Claude-tracked clip a person should look at. Shared by the browser and
// tools/assist-score.js. A run of unsure points gets one spot at its end (if the ring is
// still on the right player there, the run is fine) plus one every 3 seconds inside it.
const EVERY = 3000;
export function spotsToCheck(anchors) {
  const spots = [];
  for (let i = 0; i < anchors.length; i++) {
    if (!anchors[i].check) continue;
    let j = i;
    while (j + 1 < anchors.length && anchors[j + 1].check) j++;
    const run = anchors.slice(i, j + 1), picks = [run[run.length - 1].t];
    for (const a of run.slice().reverse()) if (picks[picks.length - 1] - a.t >= EVERY) picks.push(a.t);
    spots.push(...picks.reverse());
    i = j;
  }
  return spots;
}
