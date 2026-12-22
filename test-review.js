// Drives the play review screen in Edge with a made-up scan result: keep, skip, undo,
// keep with another label, moved in-point, stop and resume. Never calls Claude.
// Uses the synthetic "Test Game vs Skyhawks" (test-export.js makes it if it's missing) and
// resets that game's own project; run it before or after test-ui.js, not at the same time.
const { chromium } = require('playwright');
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const NAME = 'Test Game vs Skyhawks';
const proj = ext => path.join(__dirname, 'projects', NAME + ext);
const play = (id, type, label, t, inMs, outMs, sure = true) => ({ id, type, label, t, sure, inMs, outMs });

(async () => {
  assert.ok(fs.existsSync(path.join(__dirname, 'games', NAME + '.mp4')), 'sample game missing: run node test-export.js once');
  fs.writeFileSync(proj('.json'), JSON.stringify({ clips: [] }));
  fs.writeFileSync(proj('.plays.json'), JSON.stringify({ plays: [
    play('d3', 'draw', 'Draw Win', 3, 4000, 9000), play('g12', 'goal', 'Goal', 12, 8000, 14000, false),
    play('d20', 'draw', 'Draw Win', 20, 21000, 27000), play('g33', 'goal', 'Goal', 33, 28000, 38000),
  ] }));

  const browser = await chromium.launch({ channel: 'msedge', headless: true }).catch(() => chromium.launch({ headless: true }));
  const page = await browser.newPage({ viewport: { width: 1600, height: 950 } });
  const errors = [], scans = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  // the scan request is answered here, so no real scan can start
  await page.route('**/api/plays', r => { scans.push(r.request().postDataJSON()); r.fulfill({ json: { jobId: 'fake' } }); });

  const text = s => page.$eval(s, e => e.textContent.trim());
  const labels = () => page.$$eval('.clip .badge-label', e => e.map(x => x.textContent));
  const showing = (label, n) => page.waitForFunction(([l, c]) => document.getElementById('reviewLabel').textContent === l
    && document.getElementById('reviewCount').textContent.startsWith(c), [label, n]);
  const open = async () => {
    await page.goto('http://localhost:4242/?testRun=1');
    await page.waitForSelector('#videoSelect option:nth-child(2)', { state: 'attached' });
    await page.evaluate(n => {
      const s = document.getElementById('videoSelect');
      s.value = [...s.options].find(o => o.textContent.startsWith(n)).value;
      s.dispatchEvent(new Event('change'));
    }, NAME);
    await page.waitForFunction(() => document.getElementById('video').readyState >= 2
      && /Review|Find/.test(document.getElementById('findPlaysBtn').textContent)
      && !document.getElementById('findPlaysBtn').classList.contains('hidden'));
  };

  try {
    await open();
    assert.strictEqual(await text('#findPlaysBtn'), 'Review 4 Plays');
    await page.click('#findPlaysBtn');
    await showing('Draw Win', '1 of 4');
    await page.waitForFunction(() => document.getElementById('video').currentTime >= 4);
    assert.strictEqual(await page.$eval('#video', v => v.playbackRate), 2, 'review plays at 2x');

    await page.keyboard.press('y');
    await showing('Goal?', '2 of 4');
    assert.deepStrictEqual(await labels(), ['Draw Win'], 'Y makes a labeled clip');
    await page.keyboard.press('n');
    await showing('Draw Win', '3 of 4');
    assert.strictEqual((await labels()).length, 1, 'N makes nothing');
    await page.screenshot({ path: '_review.png' });

    await page.keyboard.press('u'); await showing('Goal?', '2 of 4');
    await page.keyboard.press('u'); await showing('Draw Win', '1 of 4');
    assert.deepStrictEqual(await labels(), [], 'undo takes the clip back');
    await page.keyboard.press('y'); await showing('Goal?', '2 of 4');
    await page.keyboard.press('2'); await showing('Draw Win', '3 of 4');
    assert.deepStrictEqual(await labels(), ['Draw Win', 'Assist'], 'a number key keeps with that label');
    console.log('keep, skip, undo and relabel ok');

    await page.keyboard.press('Space'); // pause, move the start, keep
    await page.evaluate(() => { document.getElementById('video').currentTime = 23; });
    await page.waitForTimeout(400);
    await page.keyboard.press('i');
    await page.keyboard.press('y');
    await showing('Goal', '4 of 4');
    await page.keyboard.press('Escape');
    await page.waitForSelector('#reviewBanner.hidden', { state: 'attached' });
    assert.strictEqual(await text('#findPlaysBtn'), 'Review 1 Play');
    await page.waitForTimeout(1000); // autosave
    const saved = JSON.parse(fs.readFileSync(proj('.json'), 'utf8'));
    assert.ok(Math.abs(saved.clips[2].inMs - 23000) < 100, 'I moves where the clip starts: ' + saved.clips[2].inMs);
    assert.deepStrictEqual(saved.playReview, { d3: 'yes', g12: 'yes', d20: 'yes' });

    await open(); // stop, come back later
    assert.strictEqual(await text('#findPlaysBtn'), 'Review 1 Play', 'answers survive a reload');
    await page.click('#findPlaysBtn');
    await showing('Goal', '4 of 4');
    await page.click('#reviewNo');
    await page.waitForSelector('#reviewBanner.hidden', { state: 'attached' });
    assert.strictEqual(await text('#findPlaysBtn'), 'Find Plays');
    assert.strictEqual((await page.$$('.clip')).length, 3);
    console.log('moved start, stop and resume ok');

    assert.strictEqual(scans.length, 0, 'nothing is sent without asking');
    await page.click('#findPlaysBtn');
    assert.match(await text('#playsDlg'), /sent to Claude/);
    await page.click('#playsCancel');
    assert.strictEqual(scans.length, 0, 'Cancel sends nothing');
    await page.click('#findPlaysBtn');
    await page.click('#playsStart');
    await page.waitForFunction(() => /Finding plays/.test(document.getElementById('toast').textContent));
    assert.strictEqual(scans.length, 1);
    assert.ok(scans[0].videoPath.endsWith(NAME + '.mp4'));

    // a game with Veo tags: ready to review at once, Claude only as a second look. The three
    // clips made above stay, so the play one of them already covers isn't asked about again.
    let answer = { sources: { veo: true, claude: false }, plays: [
      { ...play('vd3', 'draw', 'Draw Win', 3, 4000, 9000), from: 'Veo' },
      { ...play('vg33', 'goal', 'Goal', 33, 28000, 38000), from: 'Veo' }] };
    await page.route('**/api/plays?*', r => r.fulfill({ json: answer }));
    await open();
    assert.strictEqual(await text('#findPlaysBtn'), 'Review 1 Play', 'already clipped by hand: not asked again');
    await page.click('#findPlaysBtn');
    await showing('Goal', '1 of 1');
    assert.match(await text('#reviewTime'), /Veo$/, 'shows where the play came from');
    await page.keyboard.press('n');
    await page.waitForSelector('#reviewBanner.hidden', { state: 'attached' });
    assert.strictEqual(await text('#findPlaysBtn'), 'Find Missed Plays');
    await page.click('#findPlaysBtn');
    assert.match(await text('#playsIntro'), /Veo's own tags gave the 2 draws and goals/);
    assert.match(await text('#playsDlg'), /sent to Claude/);
    await page.click('#playsCancel');
    assert.strictEqual(scans.length, 1, 'Veo tags alone never start a scan');
    await page.waitForTimeout(1000); // autosave
    // after the scan: a play Claude also found keeps its answer, a new one is added
    answer = { sources: { veo: true, claude: true }, plays: [
      { ...answer.plays[0], also: 'd4', both: true }, { ...play('g15', 'goal', 'Goal', 15, 12000, 20000), from: 'Claude' },
      { ...answer.plays[1], also: 'g36', both: true }] };
    await open();
    assert.strictEqual(await text('#findPlaysBtn'), 'Review 1 Play');
    await page.click('#findPlaysBtn');
    await showing('Goal', '2 of 2');
    assert.match(await text('#reviewTime'), /Claude$/);
    await page.keyboard.press('Escape');
    console.log('Veo tags with Claude as a second look ok');
    assert.deepStrictEqual(errors, []);
    console.log('REVIEW TEST PASSED');
  } finally {
    await browser.close();
    fs.writeFileSync(proj('.plays.json'), JSON.stringify({ plays: null })); // leave the sample game unscanned
  }
})().catch(e => { console.error('REVIEW TEST FAILED:', e.message); process.exit(1); });
