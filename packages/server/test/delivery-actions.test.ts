import { execFileSync, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { prepareLauncher } from '../src/project-launch.js';
import { inspectPackageStrategy, packageDeliveryDesktopApp, resolveNpmNetworkEnv } from '../src/delivery-packager.js';
import { inspectDeliveryScripts, registerDeliveryActions, type DeliveryActionsSnapshot } from '../src/delivery-actions.js';
import { initializeResultName, projectOutputPath } from '../src/project-files.js';
import type { RunStore } from '../src/store.js';

const temps: string[] = [];
async function makeTemp(prefix = 'workflow-delivery-actions-') {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

afterEach(async () => {
  for (const dir of temps.splice(0)) {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});

const hasLocalElectronTools = (() => {
  if (process.env.ELECTRON_SKIP_BINARY_DOWNLOAD === '1') return false;
  try {
    const req = createRequire(resolve(process.cwd(), '../../package.json'));
    req.resolve('@electron/packager');
    req.resolve('electron');
    return true;
  } catch {
    return false;
  }
})();

function createMockStore(root: string, runId: string, revision: string, title: string): RunStore {
  const commit = 'a'.repeat(40);
  const store = {
    snapshot: {
      runs: {
        [runId]: {
          id: runId,
          title,
          nodes: {
            'merge-1': {
              id: 'merge-1',
              action: 'merge',
              finishedAt: '2026-12-24T01:00:00.000Z',
              mergedBranch: 'main',
              mergeReceipt: { commit },
              delivery: {
                revision,
                storage: 'project',
                files: [],
                fileCount: 1,
                removed: [],
              },
            },
          },
        },
      },
    },
    projectWorkspace: (id: string) => (id === runId ? root : undefined),
    wasDeleted: () => false,
    isUnavailable: () => false,
    recoveryIssue: () => undefined,
  };
  return store as unknown as RunStore;
}

describe('交付启动脚本识别与 npm 桌面打包策略', () => {
  it('自动检测存活系统代理覆盖过期 ~/.npmrc，并在无可用代理时清除死代理回退直连', async () => {
    const withLiveSystemProxy = await resolveNpmNetworkEnv({
      env: {},
      npmrcText: 'proxy=http://127.0.0.1:7892\nhttps-proxy=http://127.0.0.1:7892\n',
      systemProxy: 'http://127.0.0.1:7897',
      probeProxy: async (url) => url.endsWith(':7897'),
    });
    expect(withLiveSystemProxy.npm_config_proxy).toBe('http://127.0.0.1:7897');
    expect(withLiveSystemProxy.HTTPS_PROXY).toBe('http://127.0.0.1:7897');

    const withDeadNpmrcOnly = await resolveNpmNetworkEnv({
      env: {},
      npmrcText: 'proxy=http://127.0.0.1:7892\nhttps-proxy=http://127.0.0.1:7892\n',
      systemProxy: '',
      probeProxy: async () => false,
    });
    expect(withDeadNpmrcOnly.npm_config_proxy).toBe('');
    expect(withDeadNpmrcOnly.npm_config_https_proxy).toBe('');
  });

  it('识别 Vite、Node、FastAPI、静态页与纯文档交付，并区分打包策略', async () => {
    const viteDir = await makeTemp();
    await writeFile(join(viteDir, 'index.html'), '<!doctype html><h1>Vite</h1>');
    await writeFile(join(viteDir, 'package.json'), JSON.stringify({ devDependencies: { vite: '^6.0.0' } }));
    const viteMeta = await prepareLauncher(viteDir, 'Vite Demo', 'v1');
    expect(viteMeta.mode).toBe('vite');
    const viteScripts = await inspectDeliveryScripts(viteDir);
    expect(viteScripts.mac).toBe('START-MAC.command');
    expect(viteScripts.windows).toBe('START-WINDOWS.cmd');
    expect(viteScripts.canPreview).toBe(true);
    const vitePack = await inspectPackageStrategy(viteDir);
    expect(vitePack.supported).toBe(true);
    expect(vitePack.strategy).toBe('electron-wrapper');

    const desktopProjectDir = await makeTemp();
    await writeFile(
      join(desktopProjectDir, 'package.json'),
      JSON.stringify({
        name: 'my-desktop-app',
        scripts: { 'desktop:make': 'node build.mjs' },
        devDependencies: { electron: '^38.0.0' },
      }),
    );
    const desktopPack = await inspectPackageStrategy(desktopProjectDir);
    expect(desktopPack.supported).toBe(true);
    expect(desktopPack.strategy).toBe('project-script');
    expect(desktopPack.detectedScript).toBe('desktop:make');

    const docsOnlyDir = await makeTemp();
    await mkdir(join(docsOnlyDir, 'planning'));
    await writeFile(join(docsOnlyDir, 'planning', '01-scope.md'), '# Only Docs\n');
    const docsMeta = await prepareLauncher(docsOnlyDir, 'Docs Only', 'v1');
    expect(docsMeta.mode).toBe('unsupported');
    const docsScripts = await inspectDeliveryScripts(docsOnlyDir);
    expect(docsScripts.hasScripts).toBe(true);
    expect(docsScripts.canPreview).toBe(false);
    expect(docsScripts.reason).toContain('文档');
    const docsPack = await inspectPackageStrategy(docsOnlyDir);
    expect(docsPack.supported).toBe(false);
    expect(docsPack.strategy).toBe('unsupported');
  });

  it('点击运行预览通过真实启动脚本拉起服务、接入同源 Web 预览代理并可干净停止', async () => {
    const workspace = await makeTemp('workflow-term-ws-');
    const runId = 'run-term-demo';
    const revision = randomUUID();
    await initializeResultName(workspace, runId, revision, 1);
    const deliveryDir = await projectOutputPath(workspace, runId, 'result', revision);
    await mkdir(deliveryDir, { recursive: true });
    await writeFile(
      join(deliveryDir, 'index.html'),
      '<!doctype html><html><head><title>Apple Notes Demo</title></head><body><h1>Real Terminal Preview</h1></body></html>',
    );
    await prepareLauncher(deliveryDir, '苹果备忘录预览', 'v1');

    const app = Fastify();
    const spawnedChildren: ReturnType<typeof spawn>[] = [];
    const openedFolders: string[] = [];
    const { isDeliveryActionActive } = registerDeliveryActions(app, createMockStore(workspace, runId, revision, '苹果备忘录预览'), {
      openTerminal: async ({ wrapperPath, deliveryDir: cwd }) => {
        const child =
          process.platform === 'win32'
            ? spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/c', wrapperPath], { cwd, stdio: 'ignore', windowsHide: true })
            : spawn('/bin/sh', [wrapperPath], { cwd, stdio: 'ignore' });
        spawnedChildren.push(child);
      },
      openFolder: async (p) => {
        openedFolders.push(p);
      },
    });

    try {
      const origin = 'http://127.0.0.1:3000';
      const initial = await app.inject({
        method: 'GET',
        url: `/api/runs/${runId}/delivery-actions`,
        headers: { host: '127.0.0.1:3000', origin },
      });
      expect(initial.statusCode).toBe(200);
      const snap0 = initial.json<DeliveryActionsSnapshot>();
      expect(snap0.scripts.mac).toBe('START-MAC.command');
      expect(snap0.scripts.windows).toBe('START-WINDOWS.cmd');
      expect(snap0.scripts.canPreview).toBe(true);
      expect(snap0.packager.supported).toBe(true);

      const startRes = await app.inject({
        method: 'POST',
        url: `/api/runs/${runId}/delivery-actions/terminal/start`,
        headers: { host: '127.0.0.1:3000', origin },
        payload: { revision },
      });
      expect(startRes.statusCode).toBe(202);
      expect(isDeliveryActionActive(runId)).toBe(true);

      let runningSnap: DeliveryActionsSnapshot | undefined;
      for (let i = 0; i < 40; i++) {
        const poll = await app.inject({
          method: 'GET',
          url: `/api/runs/${runId}/delivery-actions`,
          headers: { host: '127.0.0.1:3000', origin },
        });
        const body = poll.json<DeliveryActionsSnapshot>();
        if (body.terminal.state === 'running' && body.terminal.url) {
          runningSnap = body;
          break;
        }
        if (body.terminal.state === 'failed') {
          throw new Error('Terminal preview failed: ' + JSON.stringify(body.terminal));
        }
        await new Promise((r) => setTimeout(r, 250));
      }

      expect(runningSnap?.terminal.state).toBe('running');
      expect(runningSnap?.terminal.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/$/);

      const pageRes = await fetch(runningSnap!.terminal.url!);
      expect(pageRes.status).toBe(200);
      expect(pageRes.headers.get('content-security-policy')).toContain('frame-ancestors ' + origin);
      const html = await pageRes.text();
      expect(html).toContain('Real Terminal Preview');

      const openRes = await app.inject({
        method: 'POST',
        url: `/api/runs/${runId}/delivery-actions/open-folder`,
        headers: { host: '127.0.0.1:3000', origin },
        payload: { revision, target: 'delivery' },
      });
      expect(openRes.statusCode).toBe(200);
      expect(openedFolders).toEqual([deliveryDir]);

      const stopRes = await app.inject({
        method: 'POST',
        url: `/api/runs/${runId}/delivery-actions/terminal/stop`,
        headers: { host: '127.0.0.1:3000', origin },
        payload: { sessionId: runningSnap!.terminal.sessionId },
      });
      expect(stopRes.statusCode).toBe(200);
      expect(stopRes.json<DeliveryActionsSnapshot>().terminal.state).toBe('stopped');
      expect(isDeliveryActionActive(runId)).toBe(false);
    } finally {
      await app.close();
      for (const c of spawnedChildren) {
        if (c.exitCode === null) c.kill('SIGKILL');
      }
    }
  }, 30_000);

  it('通过项目自带 npm 桌面打包脚本执行真实一键打包并输出产物', async () => {
    const workspace = await makeTemp('workflow-pack-script-');
    const runId = 'run-pack-script';
    const revision = randomUUID();
    await initializeResultName(workspace, runId, revision, 1);
    const deliveryDir = await projectOutputPath(workspace, runId, 'result', revision);
    await mkdir(deliveryDir, { recursive: true });
    await writeFile(
      join(deliveryDir, 'build-desktop.mjs'),
      [
        "import { mkdirSync, writeFileSync } from 'node:fs';",
        "mkdirSync('out', { recursive: true });",
        "writeFileSync('out/demo-desktop.zip', 'PK-MOCK-DESKTOP');",
        "console.log('PROJECT_SCRIPT_PACK_OK');",
      ].join('\n'),
    );
    await writeFile(
      join(deliveryDir, 'package.json'),
      JSON.stringify({
        name: 'custom-desktop-demo',
        version: '1.0.0',
        scripts: { 'desktop:make': 'node build-desktop.mjs' },
        devDependencies: {},
      }),
    );
    await prepareLauncher(deliveryDir, '自定义桌面包', 'v1');

    const launched: string[] = [];
    const app = Fastify();
    registerDeliveryActions(app, createMockStore(workspace, runId, revision, '自定义桌面包'), {
      launchPackaged: async (p) => {
        launched.push(p);
      },
    });

    try {
      const headers = { host: '127.0.0.1:3000', origin: 'http://127.0.0.1:3000' };
      const trigger = await app.inject({
        method: 'POST',
        url: `/api/runs/${runId}/delivery-actions/package`,
        headers,
        payload: { revision },
      });
      expect(trigger.statusCode).toBe(202);

      let doneSnap: DeliveryActionsSnapshot | undefined;
      for (let i = 0; i < 80; i++) {
        const poll = await app.inject({
          method: 'GET',
          url: `/api/runs/${runId}/delivery-actions`,
          headers,
        });
        const body = poll.json<DeliveryActionsSnapshot>();
        if (body.packager.state === 'completed' || body.packager.state === 'failed') {
          doneSnap = body;
          break;
        }
        await new Promise((r) => setTimeout(r, 250));
      }

      expect(doneSnap?.packager.state, JSON.stringify(doneSnap?.packager)).toBe('completed');
      expect(doneSnap?.packager.strategy).toBe('project-script');
      expect(doneSnap?.packager.artifactPath).toBeTruthy();
      expect(existsSync(doneSnap!.packager.artifactPath!)).toBe(true);

      const launchRes = await app.inject({
        method: 'POST',
        url: `/api/runs/${runId}/delivery-actions/launch-packaged`,
        headers,
        payload: { revision, jobId: doneSnap!.packager.jobId },
      });
      expect(launchRes.statusCode).toBe(200);
      expect(launched).toEqual([doneSnap!.packager.artifactPath!]);
    } finally {
      await app.close();
    }
  }, 45_000);

  it.skipIf(!hasLocalElectronTools)('真实通过 npm + Electron 桌面壳将静态交付一键打包为可运行桌面程序', async () => {
    const deliveryDir = await makeTemp('workflow-static-src-');
    const outputBase = await makeTemp('workflow-desktop-out-');
    await writeFile(
      join(deliveryDir, 'index.html'),
      '<!doctype html><html><head><title>Mini Notes</title></head><body><h1>Packaged Notes</h1></body></html>',
    );
    await prepareLauncher(deliveryDir, 'Mini Notes', 'v1');

    const logs: string[] = [];
    const controller = new AbortController();
    const result = await packageDeliveryDesktopApp({
      deliveryDir,
      outputBaseDir: outputBase,
      title: 'Mini Notes',
      revision: randomUUID(),
      signal: controller.signal,
      onLog: (src, line) => logs.push(`${src}: ${line}`),
    });

    expect(result.strategy).toBe('electron-wrapper');
    expect(existsSync(result.artifactPath)).toBe(true);
    if (process.platform === 'darwin') {
      expect(result.artifactKind).toBe('app');
      expect(result.artifactPath.endsWith('.app')).toBe(true);
      expect(result.zipPath && existsSync(result.zipPath)).toBe(true);
      execFileSync('codesign', ['--verify', '--strict', result.artifactPath], { timeout: 30_000 });
    }
  }, 180_000);
});
