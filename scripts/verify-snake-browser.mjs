import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstat, mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const rule = 'snake-browser-wall-v1';
const files = {
  'index.html': 'text/html; charset=utf-8',
  'styles.css': 'text/css; charset=utf-8',
  'main.js': 'text/javascript; charset=utf-8',
  'game.js': 'text/javascript; charset=utf-8',
  'renderer.js': 'text/javascript; charset=utf-8',
};
class BehaviorMismatch extends Error {}
const requireBehavior = (condition, description) => {
  if (!condition) throw new BehaviorMismatch(description);
};

async function snapshot(root) {
  const entries = new Map();
  for (const name of Object.keys(files)) {
    const p = join(root, name);
    const stat = await lstat(p);
    if (!stat.isFile() || stat.size < 1 || stat.size > 1024 * 1024 || dirname(await realpath(p)) !== root) {
      throw new Error('Expected a regular project file: ' + name);
    }
    const data = await readFile(p);
    if (!data.length || data.length > 1024 * 1024) throw new Error('Invalid file size: ' + name);
    entries.set(name, data);
  }
  return entries;
}

function fingerprint(entries) {
  const individual = Object.fromEntries([...entries].map(([name, data]) =>
    [name, createHash('sha256').update(data).digest('hex')]));
  return createHash('sha256').update(JSON.stringify(individual)).digest('hex');
}

async function until(op, timeout = 8000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const result = await op();
    if (result) return result;
    await sleep(50);
  }
  throw new Error('Browser startup or page readiness timed out');
}

// The test owns time and food placement, not the game or its DOM.
function installProbe() {
  let frames = [], now = 1, seed = true;
  const harness = {
    advance(n) {
      for (let i = 0; i < n; i++) {
        const current = frames;
        frames = [];
        for (const fn of current) fn(now);
        now += 120;
      }
    },
  };
  window.requestAnimationFrame = fn => frames.push(fn);
  Math.random = () => { if (seed) { seed = false; return 208.5 / 397; } return 0; };
  Object.defineProperty(window, '__workflowProbe', { value: harness });
}

async function inspect(browser, entries, checks) {
  const probePath = '__workflow-trusted-probe.js';
  const rawHtml = entries.get('index.html').toString('utf8');
  if (!/<head(?:\s[^>]*)?>/i.test(rawHtml)) throw new Error('Project index requires a head element');
  const html = rawHtml.replace(/<head(?:\s[^>]*)?>/i, head => head + '<script src="/' + probePath + '"></script>');
  const probe = '(' + installProbe.toString() + ')();';
  const server = createServer((request, response) => {
    const key = request.url === '/' ? 'index.html' : request.url?.slice(1);
    const data = key === probePath ? probe : key === 'index.html' ? html : entries.get(key);
    if (!data || request.method !== 'GET') { response.writeHead(404).end(); return; }
    response.writeHead(200, {
      'Content-Type': key === probePath ? files['main.js'] : files[key], 'x-content-type-options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self'; img-src 'self' data:; connect-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'",
    }).end(data);
  });
  const tempBase = await realpath(tmpdir());
  const profile = await mkdtemp(join(tempBase, 'workflow-snake-browser-'));
  let child, socket, onExit;
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject).listen(0, '127.0.0.1', resolve);
    });
    const origin = 'http://127.0.0.1:' + server.address().port;
    child = spawn(browser, ['--headless=new', '--no-first-run', '--disable-background-networking',
      '--remote-debugging-port=0', '--remote-debugging-address=127.0.0.1',
      '--user-data-dir=' + profile, 'about:blank'], { windowsHide: true, stdio: 'ignore' });
    let spawnError;
    child.on('error', error => { spawnError = error; });
    onExit = new Promise(resolve => child.once('close', resolve));
    const page = await until(async () => {
      if (spawnError || child.exitCode !== null) throw spawnError ?? new Error('Browser exited before startup');
      try {
        const [port] = (await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split(/\s+/);
        if (!/^\d+$/.test(port)) return;
        const response = await fetch('http://127.0.0.1:' + port + '/json/list', { signal: AbortSignal.timeout(700) });
        return (await response.json()).find(tab => tab.type === 'page' && tab.url === 'about:blank');
      } catch { return undefined; }
    });
    socket = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Browser control connection timed out')), 3000);
      socket.addEventListener('open', () => { clearTimeout(timer); resolve(); }, { once: true });
      socket.addEventListener('error', () => { clearTimeout(timer); reject(new Error('Cannot control browser')); }, { once: true });
    });
    const pending = new Map();
    let sequence = 0;
    socket.addEventListener('message', ({ data }) => {
      const message = JSON.parse(data);
      pending.get(message.id)?.(message);
    });
    function call(method, params = {}) {
      const id = ++sequence;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id); reject(new Error('Browser command timed out: ' + method));
        }, 3000);
        pending.set(id, reply => {
          clearTimeout(timer); pending.delete(id);
          if (reply.error) reject(new Error(reply.error.message)); else resolve(reply.result);
        });
        socket.send(JSON.stringify({ id, method, params }));
      });
    }
    const evaluate = async expression => {
      const result = await call('Runtime.evaluate', { expression, returnByValue: true });
      if (result.exceptionDetails) throw new Error('Could not observe the browser page: ' + String(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text).split('\n')[0]);
      return result.result.value;
    };
    const navigation = await call('Page.navigate', { url: origin + '/' });
    if (navigation.errorText) throw new Error(navigation.errorText);
    await until(async () => evaluate('document.body?.dataset.ready === "1"'));
    const read = () => evaluate('({over: !document.querySelector("#game-over").hidden, score: document.querySelector("#score").textContent.trim()})');
    const record = async (name, expected) => {
      const actual = await read();
      const passed = actual.over === expected.over && actual.score === expected.score;
      checks.push({ name, expected, actual, status: passed ? 'passed' : 'failed' });
      requireBehavior(passed, name);
    };
    await record('starts with zero points and no end overlay', { over: false, score: '0' });
    await evaluate('window.__workflowProbe.advance(2)');
    await record('eats deterministic food before reaching the wall', { over: false, score: '10' });
    await evaluate('window.__workflowProbe.advance(9)');
    await record('shows game over at the wall and keeps the earned points', { over: true, score: '10' });
    await call('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowUp', code: 'ArrowUp' });
    await call('Input.dispatchKeyEvent', { type: 'keyUp', key: 'ArrowUp', code: 'ArrowUp' });
    await evaluate('window.__workflowProbe.advance(30)');
    await record('later frames and a direction key do not change the score', { over: true, score: '10' });
    await evaluate('document.querySelector("#restart").click()');
    await record('restart clears the end state and score', { over: false, score: '0' });
    socket.send(JSON.stringify({ id: ++sequence, method: 'Browser.close' }));
  } finally {
    if (socket?.readyState === WebSocket.OPEN) {
      try { socket.send(JSON.stringify({ id: -1, method: 'Browser.close' })); } catch {}
    }
    socket?.close();
    if (child && (await Promise.race([onExit.then(() => true), sleep(1200, false)])) === false) {
      child.kill();
      await Promise.race([onExit, sleep(1200)]);
    }
    server.closeAllConnections();
    if (server.listening) await new Promise(resolve => server.close(resolve));
    if (dirname(profile) === tempBase && await realpath(profile).catch(() => '') === profile) {
      await rm(profile, { recursive: true, force: true, maxRetries: 3, retryDelay: 80 }).catch(() => {});
    }
  }
}

async function report(browser, entries, variant) {
  const receipt = { rule, variant, snapshotSha256: fingerprint(entries), allFilesNonempty: true, status: 'passed', checks: [] };
  try { await inspect(browser, entries, receipt.checks); }
  catch (error) {
    receipt.status = error instanceof BehaviorMismatch ? 'failed' : 'unavailable';
    receipt.reason = error.message;
  }
  return receipt;
}

try {
  const [input, browser, flag, ...extra] = process.argv.slice(2);
  if (!input || !browser || !isAbsolute(browser) || extra.length || (flag && flag !== '--control-pair')) {
    throw new Error('Usage: node scripts/verify-snake-browser.mjs <trusted extracted project> <absolute Chrome/Edge executable> [--control-pair]');
  }
  if (typeof WebSocket !== 'function') throw new Error('The browser verifier requires Node.js 22 or later');
  const entries = await snapshot(await realpath(input));
  const original = await report(browser, entries, 'original');
  const receipts = [original];
  if (flag) {
    const altered = new Map(entries);
    const game = altered.get('game.js').toString('utf8');
    const wallCheck = /(\/\/ 撞墙\r?\n[ \t]+if \([^\r\n]+\) \{\r?\n[ \t]+)state\.status = 'over';(\r?\n[ \t]+return state;)/;
    const changed = game.replace(wallCheck, "$1state.status = 'running';$2");
    if (game === changed) throw new Error('Original wall-collision control does not match this case');
    altered.set('game.js', Buffer.from(changed));
    receipts.push(await report(browser, altered, 'intentionally-no-wall-end'));
  }
  console.log(JSON.stringify(receipts, null, 2));
  process.exitCode = receipts.some(x => x.status === 'unavailable') ? 2 :
    original.status !== 'passed' || (flag && (receipts[1].status !== 'failed' ||
      receipts[1].checks.at(-1)?.name !== 'shows game over at the wall and keeps the earned points')) ? 1 : 0;
} catch (error) {
  console.error(JSON.stringify({ rule, status: 'unavailable', reason: error.message }));
  process.exitCode = 2;
}
