// Claude calls run on a subscription login only. Uses a stand-in for Claude; no usage.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { askClaude } = require('./lib/claude');

const fake = path.join(os.tmpdir(), 'gamereels-fake-login.js');
fs.writeFileSync(fake, `
const seen = Object.keys(process.env).filter(k => /^(ANTHROPIC|CLAUDE)/i.test(k)).sort();
if (process.argv.includes('status')) console.log(process.env.TEST_LOGIN);
else console.log(JSON.stringify({ structured_output: { seen }, usage: {} }));`);
process.env.GAMEREELS_CLAUDE = fake;
const ask = login => { process.env.TEST_LOGIN = JSON.stringify(login); return askClaude({ prompt: 'x', schema: {}, cwd: os.tmpdir() }); };
const plan = { loggedIn: true, authMethod: 'claude.ai', apiProvider: 'firstParty', subscriptionType: 'team' };

(async () => {
  for (const k of Object.keys(process.env)) if (/^(ANTHROPIC|CLAUDE)/i.test(k)) delete process.env[k];
  Object.assign(process.env, { ANTHROPIC_API_KEY: 'dummy', ANTHROPIC_AUTH_TOKEN: 'dummy', CLAUDE_CODE_USE_BEDROCK: '1', CLAUDE_EFFORT: 'max', CLAUDE_CONFIG_DIR: 'x' });
  assert.deepStrictEqual((await ask(plan)).seen, ['CLAUDE_CONFIG_DIR'], 'keys and billing switches never reach Claude');
  await assert.rejects(ask({ loggedIn: false }), /isn't signed in/);
  await assert.rejects(ask({ loggedIn: true, authMethod: 'console', apiProvider: 'firstParty' }), /bill an API account/);
  await assert.rejects(ask({ ...plan, apiKeySource: 'apiKeyHelper' }), /bill an API account/);
  await assert.rejects(ask({ loggedIn: true, authMethod: 'third_party', apiProvider: 'bedrock' }), /bill an API account/);
  process.env.TEST_LOGIN = 'garbage';
  await assert.rejects(askClaude({ prompt: 'x', schema: {}, cwd: os.tmpdir() }), /signed in/);
  console.log('SUBSCRIPTION-ONLY TESTS PASSED');
})().catch(e => { console.error('SUBSCRIPTION-ONLY TEST FAILED:', e.message); process.exit(1); });
