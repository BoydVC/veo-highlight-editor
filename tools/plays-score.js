// Grades the play finder against the clips already made by hand: runs a real scan (it uses
// Claude) and reports how many of the hand-marked draws and goals it found.
//   node tools/plays-score.js [part of a game's file name]
// With --veo it grades Veo's own tags instead, which uses no Claude.
//   node tools/plays-score.js --veo [part of a game's file name]
const fs = require('fs');
const path = require('path');
const { findPlays } = require('../lib/plays');
const { probeMeta } = require('../lib/exporter');
const veo = require('../lib/veo');

const ROOT = path.join(__dirname, '..');
(async () => {
  const args = process.argv.slice(2), useVeo = args.includes('--veo');
  const want = (args.find(a => a !== '--veo') || '').toLowerCase();
  const tags = useVeo ? veo.readTags(path.join(ROOT, 'projects', 'veo-tags', 'veo-tags.json')) : [];
  const games = fs.readdirSync(path.join(ROOT, 'games')).filter(g => /\.(mp4|mov|m4v|mkv|webm)$/i.test(g) && !g.startsWith('Test') && g.toLowerCase().includes(want));
  for (const g of games) {
    const base = path.basename(g, path.extname(g)).replace(/[^\w\- ]+/g, '_');
    const pf = path.join(ROOT, 'projects', base + '.json');
    const clips = fs.existsSync(pf) ? JSON.parse(fs.readFileSync(pf, 'utf8')).clips || [] : [];
    const t0 = Date.now();
    const file = path.join(ROOT, 'games', g);
    let plays, tokens = 0;
    if (useVeo) {
      const game = veo.gameFor(tags, file, (await probeMeta(file)).duration);
      if (!game) { console.log(`\n${g}: no Veo tags`); continue; }
      plays = veo.playsFromTags(game);
    } else ({ plays, tokens } = await findPlays(file));
    console.log(`\n${g}: ${plays.length} plays in ${Math.round((Date.now() - t0) / 1000)} s, ${Math.round(tokens / 1000)}k tokens`);
    for (const label of ['Draw Win', 'Goal']) {
      const mine = clips.filter(c => c.label === label), listed = plays.filter(p => p.label === label);
      // found = the proposed clip covers at least half of the hand-made one
      const cover = c => Math.max(0, ...listed.map(p => (Math.min(p.outMs, c.outMs) - Math.max(p.inMs, c.inMs)) / Math.min(c.outMs - c.inMs, p.outMs - p.inMs)));
      const near = c => listed.some(p => p.t * 1000 >= c.inMs - 8000 && p.t * 1000 <= c.outMs + 3000);
      const missed = mine.filter(c => !near(c));
      console.log(`  ${label.padEnd(9)} found ${mine.length - missed.length} of ${mine.length} (listed ${listed.length}); clip lined up on ${mine.filter(c => cover(c) >= 0.5).length}` +
        (missed.length ? `; missed at ${missed.map(c => Math.round(c.inMs / 1000) + ' s').join(', ')}` : ''));
    }
  }
})().catch(e => { console.error(e.message); process.exit(1); });
