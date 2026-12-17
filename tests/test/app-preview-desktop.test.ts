import { spawn } from 'node:child_process';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { expect, it } from 'vitest';
import { createTestRoot, demo, until } from './app-preview-fixture.js';

// Opt in with WORKFLOW_PREVIEW_EXE=<absolute installed exe> on Windows + Node 22+.
// No credentials, production project, browser launch, paid CLI calls or package installs.
const installed = process.env.WORKFLOW_PREVIEW_EXE;

async function connect(url: string) {
  const ws = new WebSocket(url);
  let seq = 0;
  const requests = new Map<number, (result: { result?: unknown; error?: { message: string } }) => void>();
  const contexts = new Map<number, string>();
  const errors: string[] = [];
  ws.addEventListener('message', event => {
    const msg = JSON.parse(String(event.data));
    if (msg.id) requests.get(msg.id)?.(msg);
    if (msg.method === 'Runtime.executionContextCreated') {
      const { id, origin, auxData } = msg.params.context;
      if (auxData?.isDefault) contexts.set(id, origin);
    }
    if (msg.method === 'Runtime.executionContextDestroyed') contexts.delete(msg.params.executionContextId);
    if (msg.method === 'Runtime.executionContextsCleared') contexts.clear();
    if (msg.method === 'Runtime.exceptionThrown') errors.push(msg.params.exceptionDetails.text);
  });
  await new Promise<void>((resolve, reject) => {
    ws.addEventListener('open', () => resolve(), { once: true });
    ws.addEventListener('error', () => reject(new Error('无法连接到测试窗口')), { once: true });
  });
  const call = <T = unknown>(method: string, params = {}) => new Promise<T>((ok, fail) => {
    const id = ++seq;
    const timeout = setTimeout(() => { requests.delete(id); fail(new Error(method + ' timed out')); }, 5000);
    requests.set(id, message => {
      requests.delete(id);
      clearTimeout(timeout);
      if (message.error) fail(new Error(message.error.message));
      else ok(message.result as T);
    });
    ws.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async <T = boolean>(expression: string, contextId?: number): Promise<T> => {
    const response = await call<{result: { value: T }; exceptionDetails?: {text: string}}>(
      'Runtime.evaluate', { expression, contextId, returnByValue: true, awaitPromise: true });
    if (response.exceptionDetails) throw new Error(response.exceptionDetails.text);
    return response.result.value;
  };
  const wait = (expr: string) => until(expr, async () => {
    try { return (await evaluate(expr)) ? true : undefined; }
    catch (error) {
      // Chromium can destroy the old document between Page.navigate and the first poll.
      if (error instanceof Error && /context.*destroyed|cannot find context/i.test(error.message)) return;
      throw error;
    }
  }, 15_000);
  async function click(selector: string) {
    const target = 'document.querySelector(' + JSON.stringify(selector) + ')';
    await wait(target + ' && !' + target + '.disabled');
    await evaluate(target + '.click()');
  }
  await call('Runtime.enable');
  return { call, evaluate, click, wait, contexts, errors, ws };
}

it.skipIf(!installed)('实装窗口：选记录、确认、签到交互、重启、停止、查看修复草稿及模型库', async () => {
  if (!installed || !isAbsolute(installed) || basename(installed).toLowerCase() !== 'workflow-orchestrator.exe')
    throw new Error('请指定本地已安装的工作台可执行文件。');
  const ctx = await createTestRoot();
  try {
    const ship = async (scenario: 'ready' | 'broken') => {
      const { app, publish } = await demo(ctx, scenario);
      try { return await publish(); } finally { await app.close(); }
    };
    const ready = await ship('ready');
    const broken = await ship('broken');
    const profile = join(ctx.root, 'profile');
    await mkdir(profile);
    const desktop = spawn(installed, ['--user-data-dir=' + profile, '--remote-debugging-address=127.0.0.1',
      '--remote-debugging-port=0'], { cwd: dirname(installed), windowsHide: true, stdio: 'ignore',
      env: { ...process.env, AGENT_DATA_DIR: ctx.data, AGENT_RUNNER: 'mock', AGENT_WORKSPACE: 'git' } });
    let driver: Awaited<ReturnType<typeof connect>> | undefined;
    let base: string | undefined;
    const exited = new Promise<boolean>(resolve => desktop.once('exit', () => resolve(true)));
    const observe = async (file: string) => (await readFile(file, 'utf8').catch(() => undefined)) || undefined;
    try {
      const info = await until('桌面服务', async () => {
        const raw = await observe(join(ctx.data, 'running.json'));
        return raw ? JSON.parse(raw) as {url: string; pid: number} : undefined;
      });
      expect(info.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
      base = info.url;
      console.log('隔离窗口与服务 PID', desktop.pid, info.pid);
      const port = (await until('调试端口', () => observe(join(profile, 'DevToolsActivePort')))).split(/\s+/)[0];
      expect(port).toMatch(/^\d+$/);
      const tab = await until('桌面首页', async () => {
        const targets = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json() as
          {type: string; url: string; webSocketDebuggerUrl: string}[];
        return targets.find(t => t.type === 'page' && t.url.startsWith(info.url + '/'));
      });
      driver = await connect(tab.webSocketDebuggerUrl);
      const { evaluate, click, wait, contexts, call } = driver;
      const capture = async (name: string) => {
        const folder = process.env.WORKFLOW_PREVIEW_EVIDENCE;
        if (!folder) return;
        if (!isAbsolute(folder) || !basename(folder).startsWith('preview-evidence-') || await realpath(folder) !== folder)
          throw new Error('请为本次截图指定独立的绝对目录 preview-evidence-*');
        await sleep(350);
        const { data } = await call<{ data: string }>('Page.captureScreenshot', { format: 'png' });
        await writeFile(join(folder, name + '.png'), Buffer.from(data, 'base64'), { flag: 'wx' });
      };
      const select = async (id: string) => {
        await wait(`!!document.querySelector('select[data-preview-run] option[value="${id}"]')`);
        await evaluate(`(()=>{const s=document.querySelector('select[data-preview-run]');
          s.value="${id}";s.dispatchEvent(new Event("change",{bubbles:true}))})()`);
        await wait(`location.search.includes("${id}") && !!document.querySelector('[data-app-state="idle"]')`);
      };
      const confirm = 'dialog[open] button[name="confirm-preview"]';
      const open = async (action: 'start' | 'restart') => {
        await click('[data-preview-action="' + action + '"]');
        await click(confirm);
      };
      await click('nav a[href="/preview"]');
      expect(await evaluate(`!document.querySelector('nav a[href="/deliveries"]')`)).toBe(true);
      await select(ready.id);
      await click('[data-preview-action="start"]');
      await wait(`!!document.querySelector('${confirm}')`);
      expect((await (await fetch(base + ready.url)).json() as {state: string}).state).toBe('idle');
      await click(confirm);
      await wait(`!!document.querySelector('[data-app-state="running"] iframe[data-live-preview]')`);
      await wait(`!!document.querySelector('[data-preview-console] [data-stream]')`);
      const first = await evaluate<string>('document.querySelector("iframe[data-live-preview]").src');
      expect(first).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/$/);
      expect(new URL(first).origin).not.toBe(base);
      const child = await until('内嵌签到页', async () =>
        [...contexts].find(([, origin]) => origin === new URL(first).origin)?.[0]);
      expect(await evaluate(`typeof window.orchestratorDesktop === 'undefined'`, child)).toBe(true);
      await until('签到交互就绪', async () => (await evaluate(`!!document.querySelector('button')?.onclick`, child)) || undefined);
      expect(await evaluate<string>(`document.querySelector('button').click();document.querySelector('output').value`, child)).toBe('1');
      await capture('running');
      const current = async () => (await fetch(info.url + ready.url)).json() as Promise<{
        sessionId?: string; state: string; url?: string;
      }>;
      const active = await current();
      expect(active.sessionId).toBeTruthy();
      await open('restart');
      const second = await until('切换到新会话', async () => {
        const next = await current();
        return next.state === 'running' && next.sessionId !== active.sessionId ? next.url : undefined;
      });
      await wait(`document.querySelector('[data-app-state="running"] iframe[data-live-preview]')?.src === "${second}"`);
      await click('[data-preview-action="stop"]');
      await wait(`!!document.querySelector('[data-app-state="stopped"]') && !document.querySelector('iframe[data-live-preview]')`);
      await click('a[data-preview-files]');
      await click('[data-delivery-item] > summary');
      await click('[data-delivery-item][open] [data-delivery-jump="workbench"]');
      await click('[data-artifact-path="checkin.js"]');
      await wait(`document.querySelector('[data-artifact-state="ready"]')?.textContent.includes("count.value")`);
      await select(broken.id);
      await open('start');
      await wait(`!!document.querySelector('[data-app-state="failed"] [data-preview-action="repair"]')`);
      await click('[data-preview-action="repair"]');
      await wait(`document.querySelector('[data-repair-dialog] textarea')?.value.includes("${broken.receipt.commit}")`);
      await capture('repair');
      await call('Page.navigate', { url: base + '/runs/' + ready.id + '?view=plan' });
      await click('[data-assignment-slot="I2"] > summary');
      await click('[data-assignment-slot="R1"] > summary');
      await wait(`document.querySelector('[data-assignment-slot="I2"]')?.textContent.includes("qa-alt") &&
        document.querySelector('[data-assignment-slot="R1"]')?.textContent.includes("qa-review")`);
      await call('Page.navigate', { url: base + '/new' });
      await click('[aria-label="模型分配方式"] button:last-child');
      await wait(`!!document.querySelector('[data-model-grant-editor]')`);

      expect(driver.errors).toEqual([]);
    } catch (e) {
      console.warn(await driver?.evaluate('document.body.innerText.slice(-900)').catch(() => undefined));
      throw e;
    } finally {
      if (driver) {
        await driver.call('Page.close').catch(() => {});
        driver.ws.close();
      }
      if (!await Promise.race([exited, sleep(9500, false)])) {
        desktop.kill();
        await Promise.race([exited, sleep(2000, false)]);
        throw new Error('隔离窗口未按时退出：' + desktop.pid);
      }
      if (base) await expect(fetch(base + '/api/health', { signal: AbortSignal.timeout(1000) })).rejects.toThrow();
    }
  } finally { await ctx.close(); }
}, 180_000);
