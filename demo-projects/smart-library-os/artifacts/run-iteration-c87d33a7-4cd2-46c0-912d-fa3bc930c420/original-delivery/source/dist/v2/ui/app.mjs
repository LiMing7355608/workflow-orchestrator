/* ===========================================================================
 * Smart Library OS V2 · 生产前端接入入口（integrate-app）
 * ---------------------------------------------------------------------------
 * 应用入口（可运行）：
 *   - 页面入口：v2/ui/app.html（静态外壳）+ 本模块装配六页；联调启动见
 *     v2/runtime/start.ps1（暂存目录把本页复制为根 index.html，并把整个
 *     v2/ui/** 置于同源路径 /v2/ui/**，由既有原生入口 app/main.py
 *     的 app.main:app 同进程托管 /api/v1 与页面）。
 *   - 六页工厂（全部复用已批准/已推广模块，不复制业务逻辑）：
 *       dashboard    ← v2/ui/dashboard.mjs      createDashboardPage
 *       circulation  ← v2/ui/circulation.mjs    createCirculationPage
 *       catalog      ← v2/ui/management/catalog.mjs   createCatalogPage
 *       copies       ← v2/ui/management/copies.mjs    createCopiesPage
 *       readers      ← v2/ui/management/readers.mjs   createReadersPage
 *       inventory    ← v2/ui/management/inventory.mjs createInventoryPage
 *   - 共享层：v2/ui/workbench.mjs（transport/三态/对话框/图表）+
 *     v2/ui/workbench.css（设计令牌）；管理页跨页跳转经 catalog.mjs 的
 *     registerManagementSwitcher 注册到本装配器的 switchPage(preset)。
 *
 * 路由与既有行为保留：
 *   - 规范参数 ?page=dashboard|circulation|catalog|copies|readers|inventory
 *     （默认 dashboard）；旧前端 ?view= 参数继续有效并映射
 *     （books→catalog，其余同名直达），切换时写回规范 ?page=。
 *   - 同源真实模式：api=auto 探测 /api/v1/health；api=real 强制真实接口；
 *     api=mock 仅零后端预览（内置基线模拟库 + 管理适配器），页头常驻标识，
 *     不冒充真实文件。fault=delay|empty|500|timeout 仅样稿模式三态注入。
 *   - 页头常驻：模拟数据标识、数据集截止 cutoffAt、契约版本、数据来源模式；
 *     meta 冷启动按预算重试 3 次（与样稿一致）。
 *
 * 可观察的验收行为：
 *   - 正式导航六页均可达（无禁用占位）；驾驶舱筛选下钻、借还四步办理、
 *     书目/馆藏册/读者检索与既有写操作、库存守恒与可追溯下钻按各页契约工作。
 *   - 排除范围不变：无续借、预约、读者自助、罚金赔偿、支付、跨馆、登录入口；
 *     子类下钻等待决能力不提前开放（各页脚注常驻说明）。
 * =========================================================================== */

import {
  createTransport,
  probeRealApi,
  createBaselineEngine,
  createDialogManager,
  explainErrorCode,
  toApiError,
} from './workbench.mjs';
import { createDashboardPage } from './dashboard.mjs';
import { createCirculationPage } from './circulation.mjs';
import {
  createCatalogPage,
  registerManagementSwitcher,
  withManagementAdapter,
} from './management/catalog.mjs';
import { createCopiesPage } from './management/copies.mjs';
import { createReadersPage } from './management/readers.mjs';
import { createInventoryPage } from './management/inventory.mjs';

/** 六页定义（顺序即正式导航顺序；key 为规范 ?page= 值）。 */
export const V2_PAGES = [
  { key: 'dashboard', label: '运营驾驶舱' },
  { key: 'circulation', label: '借阅归还' },
  { key: 'catalog', label: '图书书目' },
  { key: 'copies', label: '馆藏册' },
  { key: 'readers', label: '读者档案' },
  { key: 'inventory', label: '库存分析' },
];

export const V2_PAGE_KEYS = V2_PAGES.map((p) => p.key);

/** 旧前端 ?view= 参数映射（保留既有深链；books 为签收版书目页名）。 */
export const LEGACY_VIEW_MAP = {
  dashboard: 'dashboard',
  circulation: 'circulation',
  books: 'catalog',
  catalog: 'catalog',
  copies: 'copies',
  readers: 'readers',
  inventory: 'inventory',
};

/** 六页工厂装配表（签名统一：({root,transport,meta,dims,dialogs,preset}) => {mount,...}）。 */
export const V2_FACTORIES = {
  dashboard: createDashboardPage,
  circulation: createCirculationPage,
  catalog: createCatalogPage,
  copies: createCopiesPage,
  readers: createReadersPage,
  inventory: createInventoryPage,
};

/** 从 URLSearchParams 解析初始页：规范 ?page= 优先，旧 ?view= 次之，默认 dashboard。 */
export function resolveInitialPage(params) {
  const page = params.get('page');
  if (page && V2_PAGE_KEYS.includes(page)) return page;
  const view = params.get('view');
  if (view && LEGACY_VIEW_MAP[view]) return LEGACY_VIEW_MAP[view];
  return 'dashboard';
}

const FAULT_QUERIES = {
  delay: { __delay: '1400' },
  empty: { __empty: '1' },
  500: { __status: '500' },
  timeout: { __timeout: '1' },
};

/**
 * 装配并启动 V2 生产前端。浏览器中可直接 import 本模块触发自动启动
 * （页面存在 #main-content 时）；测试/嵌入场景可显式调用 bootV2App。
 * 返回 { switchPage, getCurrentPage, getTransport, getMeta, destroy }。
 */
export async function bootV2App(options = {}) {
  const doc = options.documentRef || (typeof document !== 'undefined' ? document : null);
  const win = options.windowRef || (typeof window !== 'undefined' ? window : null);
  if (!doc || !win) throw new Error('bootV2App 需要浏览器 document/window 环境');

  const mainEl = options.mainEl || doc.getElementById('main-content');
  if (!mainEl) throw new Error('未找到 #main-content 主内容容器');
  const dialogRoot = options.dialogRoot || doc.getElementById('dialog-root');
  const dialogs = createDialogManager(dialogRoot);
  const params = new URLSearchParams(win.location.search);
  const factories = options.factories || V2_FACTORIES;

  const apiParam = (params.get('api') || 'auto').toLowerCase();
  let mode = apiParam;
  if (mode === 'auto') mode = (await probeRealApi('/api/v1')) ? 'real' : 'mock';
  if (mode !== 'real' && mode !== 'mock') mode = 'mock';

  const faultParam = (params.get('fault') || '').toLowerCase();
  const faultQuery = FAULT_QUERIES[faultParam] || null;
  let transport;
  if (options.transport) {
    transport = options.transport;
  } else if (mode === 'mock') {
    const engine = createBaselineEngine();
    const engineForFault = faultQuery
      ? { handle: (ctx) => engine.handle({ ...ctx, query: { ...(ctx.query || {}), ...faultQuery } }) }
      : engine;
    transport = withManagementAdapter(
      createTransport({ mode, engine: engineForFault, base: '/api/v1' }),
    );
  } else {
    transport = createTransport({ mode: 'real', engine: null, base: '/api/v1' });
  }

  function setBadge(testId, text, className) {
    const node = doc.querySelector(`[data-testid="${testId}"]`);
    if (!node) return;
    node.textContent = text;
    if (className !== undefined) node.className = className;
  }
  const modeBadgeClass = mode === 'real' ? 'sl-badge sl-badge--mode' : 'sl-badge sl-badge--sim';
  const modeText = mode === 'real' ? '真实 API · /api/v1' : '样稿预览 · 内置基线快照';
  setBadge('api-mode-tag', modeText, modeBadgeClass);

  let currentPage = resolveInitialPage(params);

  // 基础清单（dataset/dimensions/health）：真实与样稿同契约路径；
  // 冷启动首查可能超时或 5xx，按预算重试最多 3 次（与双页样稿一致）。
  let meta = options.meta || null;
  let dims = options.dims || null;
  let health = null;
  let metaError = '';
  for (let attempt = 1; attempt <= 3 && !meta; attempt += 1) {
    try {
      const [ds, dim, h] = await Promise.all([
        transport.request('/meta/dataset'),
        transport.request('/meta/dimensions'),
        transport.request('/health'),
      ]);
      meta = ds.data;
      dims = dim.data;
      health = h.data;
    } catch (err) {
      meta = null;
      metaError = explainErrorCode(toApiError(err));
      if (attempt < 3) {
        setBadge('api-mode-tag', `${modeText}（基础清单重试 ${attempt}/2…）`, modeBadgeClass);
        await new Promise((r) => setTimeout(r, 1200));
      }
    }
  }
  if (meta) {
    setBadge('api-mode-tag', modeText, modeBadgeClass);
    setBadge('simulation-label', meta.dataLabel || '模拟数据', 'sl-badge sl-badge--sim');
    setBadge('cutoff-badge', `数据集截止 ${meta.cutoffAt}`, 'sl-badge sl-badge--cutoff');
    if (health && health.contractVersion) {
      setBadge('contract-badge', `契约 ${health.contractVersion} (DRAFT)`);
    }
    const label = (V2_PAGES.find((p) => p.key === currentPage) || {}).label || '';
    doc.title = `Smart Library OS V2 · ${meta.dataLabel || '模拟数据'} · 馆员工作台${label ? ` · ${label}` : ''}`;
    metaError = '';
  }
  if (metaError) {
    const strip = doc.createElement('div');
    strip.className = 'warn-strip';
    strip.setAttribute('role', 'alert');
    strip.setAttribute('data-testid', 'meta-error');
    strip.textContent = `基础清单加载失败：${metaError}`;
    mainEl.prepend(strip);
  }

  let pageInstance = null;
  let destroyed = false;
  const presetStore = {};

  function syncNav() {
    doc.querySelectorAll('.sl-nav-btn[data-page]').forEach((btn) => {
      if (btn.dataset.page === currentPage) btn.setAttribute('aria-current', 'page');
      else btn.removeAttribute('aria-current');
    });
  }

  async function switchPage(page, { preset = null, skipPush = false } = {}) {
    if (destroyed || !V2_PAGE_KEYS.includes(page)) return;
    currentPage = page;
    if (preset) presetStore[page] = preset;
    if (!skipPush) {
      const url = new URL(win.location.href);
      url.searchParams.set('page', page);
      url.searchParams.delete('view');
      win.history.pushState({ v2Page: page }, '', url.toString());
    }
    syncNav();
    if (pageInstance && pageInstance.destroy) pageInstance.destroy();
    mainEl.textContent = '';
    pageInstance = factories[page]({
      root: mainEl, transport, meta, dims, dialogs, preset: presetStore[page] || null,
    });
    await pageInstance.mount();
    const heading = doc.getElementById('page-heading');
    if (heading) heading.focus({ preventScroll: true });
  }

  // 管理页跨页跳转（书目→馆藏册、库存→馆藏册处置等）统一回本装配器。
  registerManagementSwitcher((pageKey, preset) => switchPage(pageKey, { preset }));

  function onPopState() {
    const next = resolveInitialPage(new URLSearchParams(win.location.search));
    if (next !== currentPage) switchPage(next, { skipPush: true });
  }
  win.addEventListener('popstate', onPopState);

  // 正式导航接线：静态外壳已含六页按钮；若外壳导航为空则动态补齐。
  const navButtons = [...doc.querySelectorAll('.sl-nav-btn[data-page]')];
  navButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      if (btn.dataset.page !== currentPage) switchPage(btn.dataset.page);
    });
  });

  const app = {
    switchPage,
    getCurrentPage: () => currentPage,
    getTransport: () => transport,
    getMeta: () => meta,
    getMode: () => mode,
    destroy() {
      destroyed = true;
      win.removeEventListener('popstate', onPopState);
      if (pageInstance && pageInstance.destroy) pageInstance.destroy();
    },
  };
  win.__SL_V2_APP__ = app;

  await switchPage(currentPage, { skipPush: true });
  return app;
}

/** 自动启动：仅当本模块作为页面脚本加载且外壳存在时（node 导入不触发）。 */
if (typeof document !== 'undefined' && typeof window !== 'undefined') {
  const boot = () => {
    if (document.getElementById('main-content') && !window.__SL_V2_APP__) {
      bootV2App().catch((err) => {
        const main = document.getElementById('main-content');
        if (main) {
          const strip = document.createElement('div');
          strip.className = 'warn-strip';
          strip.setAttribute('role', 'alert');
          strip.setAttribute('data-testid', 'boot-error');
          strip.textContent = `工作台启动失败：${err && err.message ? err.message : String(err)}`;
          main.prepend(strip);
        }
      });
    }
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot, { once: true });
  else boot();
}

export default bootV2App;
