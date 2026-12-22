// Tracking with Claude, end to end in Edge: real pictures, real queue, and a stand-in for
// Claude (it follows a straight line and is unsure of the middle until it gets a second click).
// Starts its own server on port 4243. Uses the synthetic "Test Game vs Skyhawks" and resets
// that game's project; don't run it at the same time as test-ui.js or test-review.js.
const { chromium } = require('playwright');
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const NAME = 'Test Game vs Skyhawks', BASE = 'http://localhost:4243';
const proj = path.join(__dirname, 'projects', NAME + '.json');
const fake = path.join(os.tmpdir(), 'gamereels-fake-claude.js');
fs.writeFileSync(fake, `
if (process.argv.includes('status')) { console.log(JSON.stringify({ loggedIn: true, subscriptionType: 'pro', apiProvider: 'firstParty' })); process.exit(); }
let s = ''; process.stdin.on('data', d => s += d).on('end', () => setTimeout(() => {
  const n = require('fs').readdirSync(process.cwd()).filter(f => /^p\\d+\\.jpg$/.test(f)).length;
  const marked = /In pictures? ([\\d, ]+) a yellow/.exec(s)[1].split(',').map(Number);
  const points = Array.from({ length: n }, (_, i) => ({ n: i + 1, x: 600 + 20 * i, y: 300, seen: true, sure: marked.length > 1 || i < 3 || i > 6 }));
  console.log(JSON.stringify({ is_error: false, structured_output: { points }, usage: { input_tokens: 5 }, number: /number is (\\w+)/.test(s) }));
}, 700));`);

(async () => {
  assert.ok(fs.existsSync(path.join(__dirname, 'games', NAME + '.mp4')), 'sample game missing: run node test-export.js once');
  const { spotsToCheck } = await import('./public/js/spots.js');
  const pts = (...flags) => flags.map((c, i) => ({ t: i * 500, ...(c ? { check: true } : {}) }));
  assert.deepStrictEqual(spotsToCheck(pts(0, 0, 0)), []);
  assert.deepStrictEqual(spotsToCheck(pts(0, 1, 1, 0, 1)), [1000, 2000], 'one spot at the end of each unsure run');
  assert.deepStrictEqual(spotsToCheck(pts(...Array(16).fill(1))), [1500, 4500, 7500], 'long runs get one every 3 s');

  const clip = (id, inMs, outMs, label) => ({ id, name: `${NAME} ${id}`, custom: true, inMs, outMs, label, anchors: [], exportedFile: null });
  fs.writeFileSync(proj, JSON.stringify({ clips: [clip('a', 2000, 7000, 'Goal'), clip('b', 10000, 15000, 'Draw Win'), clip('c', 20000, 24000, null)] }));
  const server = spawn(process.execPath, ['server.js'], { cwd: __dirname, env: { ...process.env, PORT: '4243', GAMEREELS_CLAUDE: fake }, stdio: 'ignore' });
  let browser;
  try {
    for (let i = 0; i < 60; i++) { if (await fetch(BASE + '/api/videos').then(r => r.ok, () => false)) break; await new Promise(r => setTimeout(r, 150)); }
    const post = b => fetch(BASE + '/api/track', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) });
    const videoPath = path.join(__dirname, 'games', NAME + '.mp4');
    for (const bad of [{ videoPath: 'C:/Windows/win.ini', clip: { inMs: 0, outMs: 1000, clicks: [{ t: 0, x: 0, y: 0 }] } }, { videoPath, clip: { inMs: 0, outMs: 1000, clicks: [] } },
      { videoPath, clip: { inMs: 0, outMs: 90000, clicks: [{ t: 0, x: 0, y: 0 }] } }, { videoPath, clip: { inMs: 0, outMs: 1000, clicks: [{ t: 0, x: 5, y: 0 }] } }]) assert.strictEqual((await post(bad)).status, 400);
    console.log('bad requests refused');

    browser = await chromium.launch({ channel: 'msedge', headless: true }).catch(() => chromium.launch({ headless: true }));
    const page = await browser.newPage({ viewport: { width: 1600, height: 950 } });
    const errors = [], asked = [];
    page.on('pageerror', e => errors.push(e.message));
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
    page.on('dialog', d => { asked.push(d.message()); d.accept(); });
    const text = s => page.$eval(s, e => e.textContent.trim());
    const hidden = s => page.waitForSelector(s + '.hidden', { state: 'attached' });
    const says = (sel, t) => page.waitForFunction(([s, x]) => document.querySelector(s).textContent.includes(x), [sel, t]);
    const clickAt = async fx => { const b = await (await page.$('#videoWrap')).boundingBox(); await page.mouse.click(b.x + b.width * fx, b.y + b.height * 0.5); };
    const saved = async () => { await page.waitForTimeout(1000); return JSON.parse(fs.readFileSync(proj, 'utf8')).clips; };
    await page.goto(BASE + '/?testRun=1');
    await page.waitForSelector('#videoSelect option:nth-child(2)', { state: 'attached' });
    await page.evaluate(n => { const s = document.getElementById('videoSelect'); s.value = [...s.options].find(o => o.textContent.startsWith(n)).value; s.dispatchEvent(new Event('change')); }, NAME);
    await says('#assistTrackBtn', 'Track 3 clips');
    await page.waitForFunction(() => document.getElementById('video').readyState >= 2);

    // one click each for two clips, skip the third
    await page.click('#assistTrackBtn');
    assert.match(asked[0], /still pictures/);
    await says('#assistCount', '1 of 3');
    await page.keyboard.press('ArrowRight'); // half a second in, as if she were hidden at the start
    await page.waitForTimeout(400);
    await clickAt(0.4);
    await says('#assistCount', '2 of 3');
    await page.screenshot({ path: '_assist.png' });
    await clickAt(0.4);
    await says('#assistCount', '3 of 3');
    await page.keyboard.press('s');
    await hidden('#assistBanner');
    await says('#assistCheckBtn', 'Check 2 spots');
    assert.strictEqual(await text('#assistTrackBtn'), 'Track 1 clip with Claude');
    let cs = await saved();
    assert.ok(Math.abs(cs[0].clicks[0].t - 2500) < 60, 'the arrow moved the click half a second in: ' + cs[0].clicks[0].t);
    assert.ok(cs[0].anchors.some(p => p.t === cs[0].clicks[0].t && p.x === cs[0].clicks[0].x), 'your own click is kept exactly');
    assert.ok(cs[0].anchors[0].t >= 2000 && cs[0].anchors[0].t < 2500, 'tracked back to the start of the clip');
    assert.ok(Math.abs(cs[0].anchors[2].y - (300 + 240) / 1080) < 0.001, 'picture pixels map back to the full frame');
    assert.strictEqual(asked.length, 1, 'permission is asked once');
    console.log('one click per clip ok:', cs[0].anchors.length, 'and', cs[1].anchors.length, 'points');

    // first spot is right, second is wrong and gets a corrected click
    await page.click('#assistCheckBtn');
    await says('#assistCount', '1 of 2');
    await page.keyboard.press('y');
    await says('#assistCount', '2 of 2');
    await clickAt(0.6);
    await hidden('#assistBanner');
    await page.waitForSelector('.clip[data-id=b] .status.busy');
    await page.waitForSelector('.clip[data-id=b] .status.ok');
    await hidden('#assistCheckBtn');
    cs = await saved();
    assert.ok(!cs[0].anchors.some(p => p.check), 'Yes clears the spot');
    assert.strictEqual(cs[1].clicks.length, 2, 'the redo had both clicks');
    assert.ok(cs[1].anchors.some(p => p.x === cs[1].clicks[1].x), 'the correction is on the track');
    console.log('check and correct ok');

    // T, two clicks, A hands over; Stop cancels
    await page.click('.clip[data-id=c] .thumb');
    await page.keyboard.press('t');
    await page.waitForSelector('#trackBanner:not(.hidden)');
    await clickAt(0.5); await page.waitForTimeout(300); await clickAt(0.5); await page.waitForTimeout(300);
    await page.keyboard.press('a');
    await hidden('#trackBanner');
    await page.waitForFunction(() => document.querySelector('.clip[data-id=c] [data-act=track]').textContent === 'Stop');
    await page.click('.clip[data-id=c] [data-act=track]');
    await says('.clip[data-id=c] .status', 'cancelled');
    assert.deepStrictEqual(errors, []);
    console.log('ASSIST TEST PASSED');
  } finally {
    if (browser) await browser.close();
    server.kill();
    fs.writeFileSync(proj, JSON.stringify({ clips: [] }));
  }
})().catch(e => { console.error('ASSIST TEST FAILED:', e.message); process.exit(1); });
