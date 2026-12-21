// Grades assisted tracking against clips tracked by hand: gives it only the first click of
// each clip (or one click every N seconds) and measures how far it lands from all the others.
// --fix adds the person: every spot it asks about is looked at, wrong ones get one corrected
// click, and those clips are redone. --label Goal grades only that kind of clip.
//   node tools/assist-score.js [--fix] [--label Goal] [--clips 12] [--every 0] [--at start|middle] [--effort medium]
const fs = require('fs');
const path = require('path');
const { assistTrack } = require('../lib/assist');

const ROOT = path.join(__dirname, '..');
const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > -1 ? process.argv[i + 1] : d; };
const ON = 40; // px at 1080p: inside the foot circle

(async () => {
  const { splineAt } = await import('../public/js/spline.js');
  const { spotsToCheck } = await import('../public/js/spots.js');
  const fix = process.argv.includes('--fix'), label = arg('label', '');
  let all = [];
  for (const g of fs.readdirSync(path.join(ROOT, 'games')).filter(f => /\.mp4$/i.test(f) && !f.startsWith('Test'))) {
    const pf = path.join(ROOT, 'projects', path.basename(g, '.mp4').replace(/[^\w\- ]+/g, '_') + '.json');
    if (fs.existsSync(pf)) for (const c of JSON.parse(fs.readFileSync(pf, 'utf8')).clips || []) if ((c.anchors || []).length >= 12) all.push({ g, c });
  }
  // a fixed shuffle, so two runs grade the same clips
  let seed = 7; const rnd = () => (seed = seed * 16807 % 2147483647) / 2147483647;
  for (let i = all.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [all[i], all[j]] = [all[j], all[i]]; }
  if (label) all = all.filter(x => x.c.label === label);
  const list = all.slice(+arg('skip', 0), +arg('skip', 0) + +arg('clips', 12)), every = +arg('every', 0) * 1000;
  const tot = { on: 0, n: 0, sureOn: 0, sureN: 0, tokens: 0, err: [], spots: 0, fixes: 0 };
  const work = list.slice(), lines = [];
  await Promise.all([0, 1, 2, 3].map(async () => {
    while (work.length) {
      const { g, c } = work.shift(), a = c.anchors.slice().sort((p, q) => p.t - q.t);
      const seedClick = arg('at', 'start') === 'middle' ? a[a.length >> 1] : a[0];
      const clicks = [seedClick];
      if (every) for (const p of a) if (p.t - clicks[clicks.length - 1].t >= every) clicks.push(p);
      const t0 = Date.now();
      let r;
      let looked = 0, fixed = 0;
      const go = anchors => assistTrack({ videoPath: path.join(ROOT, 'games', g), inMs: c.inMs, outMs: c.outMs, anchors, number: arg('number', '') }, { effort: arg('effort') });
      const off = (t, an) => { const q = splineAt(an, t), p = splineAt(a, t); return Math.hypot((q.x - p.x) * 1920, (q.y - p.y) * 1080); };
      try {
        r = await go(clicks);
        for (let round = 0; fix && round < 2; round++) {
          const spots = spotsToCheck(r.anchors).filter(t => t >= a[0].t && t <= a[a.length - 1].t);
          looked += spots.length;
          const bad = spots.find(t => off(t, r.anchors) >= ON);
          if (bad === undefined) break;
          clicks.push({ t: bad, ...splineAt(a, bad) }); fixed++;
          const spent = r.tokens; r = await go(clicks); r.tokens += spent;
        }
      }
      catch (e) { lines.push(`${c.label} FAILED ${e.message}`); continue; }
      const e = a.map(p => { const q = splineAt(r.anchors, p.t); return Math.hypot((q.x - p.x) * 1920, (q.y - p.y) * 1080); });
      // is the point nearest in time to each click one Claude was sure of?
      const sure = a.map(p => !r.anchors.reduce((b, q) => Math.abs(q.t - p.t) < Math.abs(b.t - p.t) ? q : b).check);
      const on = e.filter(x => x < ON).length, lost = e.findIndex(x => x >= 80);
      tot.spots += looked; tot.fixes += fixed;
      tot.on += on; tot.n += e.length; tot.tokens += r.tokens; tot.err.push(...e);
      e.forEach((x, i) => { if (sure[i]) { tot.sureN++; if (x < ON) tot.sureOn++; } });
      lines.push(`${g.slice(0, 34).padEnd(34)} ${(c.label || '-').padEnd(11)} ${((c.outMs - c.inMs) / 1000).toFixed(0).padStart(3)} s  on ${String(Math.round(100 * on / e.length)).padStart(3)}%  sure ${String(Math.round(100 * sure.filter(Boolean).length / sure.length)).padStart(3)}%  ` +
        `${lost < 0 ? 'never lost' : 'lost at ' + ((a[lost].t - c.inMs) / 1000).toFixed(1) + ' s'}  ${Math.round((Date.now() - t0) / 1000)} s ${Math.round(r.tokens / 1000)}k${fix ? `  looked at ${looked}, corrected ${fixed}` : ''}`);
    }
  }));
  console.log(lines.join('\n'));
  tot.err.sort((p, q) => p - q);
  console.log(`\nOn the player ${(100 * tot.on / tot.n).toFixed(0)}% of ${tot.n} clicks (median ${tot.err[tot.err.length >> 1].toFixed(0)} px off). ` +
    `When it said it was sure (${(100 * tot.sureN / tot.n).toFixed(0)}% of the time): ${(100 * tot.sureOn / tot.sureN).toFixed(0)}%. ${Math.round(tot.tokens / list.length / 1000)}k tokens a clip.` + (fix ? ` ${tot.spots} spots looked at and ${tot.fixes} corrected in ${list.length} clips.` : ''));
})().catch(e => { console.error(e); process.exit(1); });
