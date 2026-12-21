// One headless Claude Code call that can look at the pictures in a folder and nothing else.
// It uses the person's own Claude Code login, so there is no API key here. Shared by the
// play finder and assisted tracking.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const MODEL = process.env.GAMEREELS_MODEL || 'claude-opus-5-6';

// runs a program to the end; rejects with "cancelled" if the signal fires
function run(cmd, args, { signal, cwd, input } = {}) {
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) return reject(new Error('cancelled'));
    const p = spawn(cmd, args, { cwd, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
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

// cwd is the folder of pictures and Read is the only tool, so that folder is all Claude can see.
// Resolves to { ...what the schema asks for, tokens }.
async function askClaude({ prompt, schema, cwd, signal, effort }) {
  let r;
  try {
    const bin = claudePath(), script = bin.endsWith('.js'); // the tests stand in for Claude with a script
    r = await run(script ? process.execPath : bin, [...(script ? [bin] : []), '-p', '--model', MODEL, '--output-format', 'json', '--json-schema', JSON.stringify(schema),
      ...(effort ? ['--effort', effort] : []),
      '--tools', 'Read', '--strict-mcp-config', '--setting-sources', '', '--disable-slash-commands', '--no-session-persistence',
      '--system-prompt', 'You review sports film from still pictures. You report only what is visible.'],
    { signal, cwd, input: prompt });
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
