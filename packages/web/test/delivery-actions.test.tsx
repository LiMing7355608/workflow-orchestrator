import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  startDesktopPackage,
  startTerminalPreview,
  stopTerminalPreview,
  terminalPreviewUrl,
  type DeliveryActionsSnapshot,
} from '../src/lib/delivery-actions';
import { DeliveryActionsCard } from '../src/pages/DeliveryActionsCard';
import { isRuntime,type AppRuntime } from '../src/lib/app-runtime';

const runId = 'run-notes-1';
const revision = '545363e1-aab8-4735-84cc-d35a78f4d121';
const sessionId = '955363e1-aab8-4735-84cc-d35a78f4d117';
const jobId = '115363e1-aab8-4735-84cc-d35a78f4d118';

const baseSnapshot: DeliveryActionsSnapshot = {
  runId,
  revision,
  commit: 'b'.repeat(40),
  title: '苹果备忘录',
  directory: '/Users/mac/project/workflow-output/苹果备忘录/集成成品/V1',
  scripts: {
    mac: 'START-MAC.command',
    windows: 'START-WINDOWS.cmd',
    currentPlatform: 'darwin',
    currentScript: 'START-MAC.command',
    launcherMode: 'vite',
    hasScripts: true,
    canPreview: true,
  },
  terminal: {
    state: 'idle',
    logs: [],
  },
  packager: {
    supported: true,
    strategy: 'electron-wrapper',
    strategyLabel: 'npm + Electron 桌面壳一键打包',
    mode: 'vite',
    state: 'idle',
    logs: [],
  },
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('交付脚本运行预览与 npm 一键桌面打包界面', () => {
  it('展示双平台启动脚本、一键运行预览按钮与 npm 一键打包按钮', () => {
    const html = renderToStaticMarkup(<DeliveryActionsCard runId={runId} initialSnapshot={baseSnapshot} />);
    expect(html).toContain('START-MAC.command');
    expect(html).toContain('START-WINDOWS.cmd');
    expect(html).toContain('当前系统');
    expect(html).toContain('data-delivery-action="terminal-start"');
    expect(html).toContain('运行预览');
    expect(html).toContain('data-delivery-action="package"');
    expect(html).toContain('npm 一键打包桌面端');
    expect(html).toContain('data-delivery-action="open-folder"');
    expect(html).not.toContain('<iframe');
  });

  it('终端运行就绪后自动在 Web 界面内嵌实时预览并展示停止与浏览器打开按钮', () => {
    const running: DeliveryActionsSnapshot = {
      ...baseSnapshot,
      terminal: {
        state: 'running',
        sessionId,
        script: 'START-MAC.command',
        url: 'http://127.0.0.1:54322/',
        targetUrl: 'http://127.0.0.1:5173/',
        logs: [{ at: '2026-12-24T01:00:00.000Z', source: '工作台', text: '已接入 Web 实时预览。' }],
      },
    };
    const html = renderToStaticMarkup(<DeliveryActionsCard runId={runId} initialSnapshot={running} />);
    expect(html).toContain('data-delivery-action="terminal-stop"');
    expect(html).toContain('停止终端预览');
    expect(html).toContain('data-terminal-live-iframe');
    expect(html).toContain('src="http://127.0.0.1:54322/"');
    expect(html).toContain('sandbox="allow-scripts allow-forms allow-same-origin"');
    expect(html).toContain('data-delivery-action="terminal-open"');
    expect(html).toContain('已接入 Web 实时预览。');
  });

  it('桌面端打包完成后展示成品路径、启动桌面程序与打开安装包目录按钮', () => {
    const packaged: DeliveryActionsSnapshot = {
      ...baseSnapshot,
      packager: {
        ...baseSnapshot.packager,
        state: 'completed',
        jobId,
        outputDir: '/Users/mac/project/workflow-output/苹果备忘录/桌面安装包/desktop-1',
        artifactPath: '/Users/mac/project/workflow-output/苹果备忘录/桌面安装包/desktop-1/苹果备忘录.app',
        artifactKind: 'app',
        zipPath: '/Users/mac/project/workflow-output/苹果备忘录/桌面安装包/desktop-1/苹果备忘录-mac-arm64.zip',
        logs: [{ at: '2026-12-24T01:02:00.000Z', source: '打包', text: 'macOS 桌面程序打包完成' }],
      },
    };
    const html = renderToStaticMarkup(<DeliveryActionsCard runId={runId} initialSnapshot={packaged} />);
    expect(html).toContain('data-delivery-package-result');
    expect(html).toContain('data-delivery-action="launch-packaged"');
    expect(html).toContain('启动桌面程序');
    expect(html).toContain('data-delivery-action="open-package-folder"');
    expect(html).toContain('苹果备忘录.app');
    expect(html).toContain('苹果备忘录-mac-arm64.zip');
  });

  it('对纯文档交付诚实提示原因并禁用运行和打包按钮，同时保留打开目录入口', () => {
    const docsOnly: DeliveryActionsSnapshot = {
      ...baseSnapshot,
      scripts: {
        ...baseSnapshot.scripts,
        launcherMode: 'unsupported',
        canPreview: false,
        reason: '当前交付目录仅包含文档或未识别的入口，暂无法启动网页预览。',
      },
      packager: {
        supported: false,
        strategy: 'unsupported',
        strategyLabel: '暂不支持桌面打包',
        mode: 'unsupported',
        reason: '当前交付未包含可运行的应用入口。',
        state: 'idle',
        logs: [],
      },
    };
    const html = renderToStaticMarkup(<DeliveryActionsCard runId={runId} initialSnapshot={docsOnly} />);
    expect(html).toContain('仅包含文档');
    expect(html).toContain('data-delivery-action="open-folder"');
    expect(html).toMatch(/disabled=""[^>]*data-delivery-action="terminal-start"|data-delivery-action="terminal-start"[^>]*disabled=""/);
    expect(html).toMatch(/disabled=""[^>]*data-delivery-action="package"|data-delivery-action="package"[^>]*disabled=""/);
  });

  it('严格校验终端预览 URL 并发送正确的启动、停止与打包请求', async () => {
    expect(terminalPreviewUrl({ state: 'running', sessionId, url: 'http://127.0.0.1:54322/', logs: [] }, '54322')).toBeUndefined();
    expect(terminalPreviewUrl({ state: 'running', sessionId, url: 'http://example.com:54322/', logs: [] }, '5173')).toBeUndefined();
    expect(terminalPreviewUrl({ state: 'running', sessionId, url: 'http://127.0.0.1:54322/', logs: [] }, '5173')).toBe('http://127.0.0.1:54322/');

    const fetchMock = vi.fn(async () => Response.json(baseSnapshot, { status: 202 }));
    vi.stubGlobal('fetch', fetchMock);

    await startTerminalPreview(runId, revision);
    expect(fetchMock).toHaveBeenLastCalledWith(
      `/api/runs/${runId}/delivery-actions/terminal/start`,
      expect.objectContaining({ method: 'POST', body: JSON.stringify({ revision }) }),
    );

    await stopTerminalPreview(runId, sessionId);
    expect(fetchMock).toHaveBeenLastCalledWith(
      `/api/runs/${runId}/delivery-actions/terminal/stop`,
      expect.objectContaining({ method: 'POST', body: JSON.stringify({ sessionId }) }),
    );

    await startDesktopPackage(runId, revision);
    expect(fetchMock).toHaveBeenLastCalledWith(
      `/api/runs/${runId}/delivery-actions/package`,
      expect.objectContaining({ method: 'POST', body: JSON.stringify({ revision }) }),
    );
  });
});

describe('已核验本机运行包统一预览状态', () => {
  const sourceOnly: DeliveryActionsSnapshot={...baseSnapshot,
    scripts:{...baseSnapshot.scripts,launcherMode:'unsupported',canPreview:false,reason:'仅包含文档或未识别的入口'},
    packager:{...baseSnapshot.packager,supported:false,strategy:'unsupported',strategyLabel:'暂不支持桌面打包',reason:'未生成桌面包',mode:'unsupported'}};
  const managed: AppRuntime={runId,revision,commit:sourceOnly.commit,kind:'fullstack',
    preparedFingerprint:'c'.repeat(64),state:'running',sessionId,url:'http://127.0.0.1:54322/',blockers:[],commands:['start.bat'],requirements:[],logs:[]};
  const render=(runtimePlan?:AppRuntime)=>renderToStaticMarkup(<DeliveryActionsCard runId={runId} initialSnapshot={sourceOnly}
    runtimePlan={runtimePlan} onManagedPreview={()=>{}} />);
  it('matches current immutable delivery and displays verified running state with only a navigation action',()=>{
    const html=render(managed);
    expect(html).toContain('本机试运行包');expect(html).toContain('运行中');expect(html).toContain('查看实时预览');
    expect(html).toContain('data-delivery-action="managed-preview"');expect(html).not.toContain('data-delivery-action="terminal-start"');
    expect(html).not.toContain('未识别应用入口');expect(html).not.toContain('仅包含文档');
    expect(html).not.toContain('<iframe'); // one real application iframe remains owned by RuntimePanel
    expect(html).toMatch(/disabled=""[^>]*data-delivery-action="package"|data-delivery-action="package"[^>]*disabled=""/);
  });
  it('never reports an invalid session URL as running and mirrors stops or failures',()=>{
    expect(render({...managed,url:'http://example.com:54322/'})).toContain('地址待核对');
    expect(render({...managed,url:'http://example.com:54322/'})).not.toContain('查看实时预览');
    expect(render({...managed,state:'stopped'})).toContain('预览已停止');
    expect(render({...managed,state:'failed'})).toContain('启动异常');
    expect(render({...managed,state:'idle',blockers:['Python 不可用']})).toContain('环境未就绪');
  });
  it('leaves old classifier untouched when runtime or exact binding does not match',()=>{
    for(const plan of [undefined,{...managed,revision:'different'},{...managed,commit:'d'.repeat(40)},{...managed,runId:'other'},
      {...managed,preparedFingerprint:undefined},{...managed,preparedFingerprint:'invalid'}]){
      const html=render(plan);expect(html).toContain('未识别应用入口');expect(html).not.toContain('data-delivery-action="managed-preview"');
    }
    expect(isRuntime({...managed,preparedFingerprint:'bad'},runId)).toBe(false);expect(isRuntime(managed,runId)).toBe(true);
  });
});
