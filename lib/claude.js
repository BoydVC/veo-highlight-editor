// One headless Claude Code call that can look at the pictures in a folder and nothing else.
// It runs only on the person's Claude subscription login: API keys are removed from the call,
// and any other kind of login is refused, so it can't run up API charges. Shared by the play
// finder and assisted tracking.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const MODEL = process.env.GAMEREELS_MODEL || 'claude-opus-5-6';

// runs a program to the end; rejects with "cancelled" if the signal fires
function run(cmd, args, { signal, cwd, input, env } = {}) {
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) return reject(new Error('cancelled'));
    const p = spawn(cmd, args, { cwd, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    const kill = () => p.kill();
    if (signal) signal.addEventListener('abort', kill, { once: true });
    let out = '', err = '';
    p.stdout.on('data', d => { out += d; });
    p.stderr.on('data', d => { err += d; });
    p.on('error', reject);
    p.on('close', code => {
      if (signal) signal.removeEventListener('abort', kill);
      if (signal && signal.aborted) return reject(new Error('cancelled'));
      resolve({ code, out, err });
    });
    p.stdin.on('error', () => { /* the process exited before reading its input */ });
    p.stdin.end(input || '');
  });
}

function claudePath() {
  const local = path.join(os.homedir(), '.local', 'bin', process.platform === 'win32' ? 'claude.exe' : 'claude');
  return process.env.GAMEREELS_CLAUDE || (fs.existsSync(local) ? local : 'claude');
}

// Every ANTHROPIC_* and CLAUDE* setting is dropped (keys, Bedrock/Vertex switches, another
// session's options) except the ones that locate a subscription login or Git Bash.
const KEEP = new Set(['CLAUDE_CONFIG_DIR', 'CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_CODE_GIT_BASH_PATH']);
const cleanEnv = () => Object.fromEntries(Object.entries(process.env)
  .filter(([k]) => KEEP.has(k.toUpperCase()) || !/^(ANTHROPIC_|CLAUDE)/i.test(k)));

// checked before every call: signing in differently later must not slip through
async function requireSubscription(bin, pre, signal) {
  const r = await run(bin, [...pre, 'auth', 'status'], { signal, env: cleanEnv() });
  let s = null;
  try { s = JSON.parse(r.out); } catch { /* an old version, or not signed in */ }
  if (!s || !s.loggedIn) throw new Error('Claude Code isn\'t signed in on this PC. Open a terminal, run "claude" and sign in with your Claude subscription');
  if (!s.subscriptionType || s.apiKeySource || s.apiProvider !== 'firstParty') {
    throw new Error('Claude Code is set up to bill an API account, so nothing was sent. Sign in with a Claude subscription to use this');
  }
}

// cwd is the folder of pictures and Read is the only tool, so that folder is all Claude can see.
// Resolves to { ...what the schema asks for, tokens }.
async function askClaude({ prompt, schema, cwd, signal, effort }) {
  let r;
  try {
    let bin = claudePath(), pre = [];
    if (bin.endsWith('.js')) { pre = [bin]; bin = process.execPath; } // the tests stand in for Claude with a script
    await requireSubscription(bin, pre, signal);
    r = await run(bin, [...pre, '-p', '--model', MODEL, '--output-format', 'json', '--json-schema', JSON.stringify(schema),
      ...(effort ? ['--effort', effort] : []),
      '--tools', 'Read', '--strict-mcp-config', '--setting-sources', '', '--disable-slash-commands', '--no-session-persistence',
      '--system-prompt', 'You review sports film from still pictures. You report only what is visible.'],
    { signal, cwd, input: prompt, env: cleanEnv() });
  } catch (e) {
    if (e.code === 'ENOENT') throw new Error('Claude Code is not installed on this PC, so Claude can\'t look at the film');
    throw e;
  }
  let j = null;
  try { j = JSON.parse(r.out); } catch { /* reported below */ }
  if (!j || j.is_error || !j.structured_output) {
    const why = (j && j.result) || r.err.trim().split('\n').pop() || `exit ${r.code}`;
    throw new Error('Claude could not read the film: ' + String(why).slice(0, 200));
  }
  const u = j.usage || {};
  const tokens = (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.output_tokens || 0);
  return { ...j.structured_output, tokens };
}

module.exports = { MODEL, run, askClaude };
