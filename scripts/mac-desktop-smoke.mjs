import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

assert.equal(process.platform, 'darwin');
const bin = resolve('apps/desktop/out/WorkflowOrchestrator-darwin-' + process.arch,
  'WorkflowOrchestrator.app/Contents/MacOS/workflow-orchestrator');
const root = await mkdtemp(join(tmpdir(), '工作台 smoke '));
const data = join(root, 'data');
const ui = join(root, 'ui');
const cli = process.env.SMOKE_OPENCODE;
await mkdir(ui);
if (cli) await writeFile(join(ui, 'opencode-path.txt'), cli);
const child = spawn(bin, ['--user-data-dir=' + ui], {
  stdio: 'inherit',
  env: { ...process.env, AGENT_DATA_DIR: data, AGENT_RUNNER: 'real',
    WORKFLOW_OPENCODE_BIN: undefined, PATH: '/usr/bin:/bin:/usr/sbin:/sbin' },
});
const closed = new Promise(resolve => child.once('exit', resolve));
let url;
async function json(path) {
  const response = await fetch(url + path, { signal: AbortSignal.timeout(5000) });
  assert.equal(response.status, 200);
  return response.json();
}
try {
  for (let i = 0; i < 120 && child.exitCode === null; i++) {
    await delay(500);
    const file = await readFile(join(data, 'running.json'), 'utf8').catch(() => '');
    if (!file) continue;
    const state = JSON.parse(file);
    assert.equal(state.url, 'http://127.0.0.1:' + state.port);
    url = state.url;
    break;
  }
  assert.ok(url, 'Desktop backend did not start');
  assert.equal((await fetch(url, { signal: AbortSignal.timeout(5000) })).status, 200);
  assert.equal((await json('/api/health')).ok, true);
  const agents = await json('/api/agents?scope=local');
  assert.ok(agents.some(a => a.id === 'opencode'));
  if (cli) assert.ok(agents.some(a => a.id === 'opencode' && ['installed', 'ready'].includes(a.availability)));
} finally {
  child.kill('SIGTERM');
  const timer = setTimeout(() => child.kill('SIGKILL'), 10000);
  await closed;
  clearTimeout(timer);
  if (url) {
    let released = false;
    for (let i = 0; i < 40; i++) {
      await delay(250);
      try { await fetch(url, { signal: AbortSignal.timeout(1000) }); }
      catch (error) {
        if (error.cause?.code === 'ECONNREFUSED') { released = true; break; }
      }
    }
    assert.ok(released, 'Desktop backend still listening');
  }
  await rm(root, { recursive: true, force: true, maxRetries: 3 });
}
console.log('macOS desktop smoke passed');
