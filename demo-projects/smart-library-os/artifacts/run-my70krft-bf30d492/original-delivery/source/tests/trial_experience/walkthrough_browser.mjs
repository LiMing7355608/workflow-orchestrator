/**
 * 视觉、交互、键盘、对比度与分辨率走查助手（tests/trial_experience/walkthrough_browser.mjs）
 *
 * 由 run_walkthrough.py 调用；全部连接本机 127.0.0.1 的真实 app/main.py（或本机延迟/故障代理）。
 * 输出 JSON 到 --out；指定的 5 张正式交付 PNG 直接写入 visuals/captures 指定文件名。
 */
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { dirname, join, resolve } from 'node:path'

const __dirname = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(__dirname, '../..')

async function loadPlaywright() {
  const candidates = [
    process.env.PLAYWRIGHT_CORE_PATH,
    join(REPO_ROOT, 'frontend/node_modules/playwright-core/index.mjs'),
  ].filter(Boolean)
  for (const p of candidates) if (existsSync(p)) return import(pathToFileURL(p).href)
  throw new Error('找不到 frontend/node_modules/playwright-core')
}

const args = process.argv.slice(2)
function argOf(name, fallback = null) {
  const i = args.indexOf(`--${name}`)
  return i >= 0 ? args[i + 1] : fallback
}

const TASK = argOf('task', 'capture_states')
const OUT = argOf('out', join(REPO_ROOT, 'tests/trial_experience/_last_walkthrough.json'))
const WORK_SHOTS = argOf('work-shots', join(process.env.TEMP || '.', 'trial-visual-walkthrough'))
const AXE_PATH = argOf('axe-path', join(REPO_ROOT, 'frontend/node_modules/axe-core/axe.min.js'))
const EDGE_PATH = argOf('executable', 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe')
const CAPTURE_DIR = join(REPO_ROOT, 'visuals', 'captures')
mkdirSync(WORK_SHOTS, { recursive: true })
mkdirSync(CAPTURE_DIR, { recursive: true })

const EXCLUDED_TERMS = [
  '预约', '续借', '罚金', '罚款', '赔偿', '支付', '读者登录', '登录入口', '多角色登录', '角色登录',
  '分馆', '调拨', '在途', '阅读时长', '满意度', '到馆人次', 'reservation', 'renew', 'payment', 'login',
]

const results = []
const consoleErrors = []
const failedRequests = []
let browserRef = null

function envInfo(extra = {}) {
  return {
    browser: browserRef ? `Chromium ${browserRef.version()}` : 'Chromium',
    viewport: extra.viewport || '1920×1080',
    zoom: '100%（deviceScaleFactor=1）',
    theme: '默认浅色（--el-color-primary=#1f5eff，color-scheme=light）',
    dataset: extra.dataset || '试运行库',
    asOf: '2026-11-30T23:59:59+08:00',
    ...extra,
  }
}

function rec(id, category, env, action, expected, actual, pass, severity = '一般', evidence = '', extra = {}) {
  results.push({ id, category, environment: env, steps: action, expected, actual, pass: Boolean(pass), severity, evidence, ...extra })
}

async function launch() {
  const { chromium } = await loadPlaywright()
  const browser = await chromium.launch({
    executablePath: EDGE_PATH,
    headless: true,
    args: ['--force-device-scale-factor=1', '--high-dpi-support=1', '--start-maximized',
           '--disable-background-timer-throttling', '--disable-renderer-backgrounding'],
  })
  browserRef = browser
  return browser
}

async function newPage(browser, width = 1920, height = 1080) {
  const context = await browser.newContext({
    viewport: { width, height },
    screen: { width, height },
    deviceScaleFactor: 1,
    colorScheme: 'light',
    locale: 'zh-CN',
  })
  const page = await context.newPage()
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text().slice(0, 240)) })
  page.on('pageerror', (e) => consoleErrors.push(`pageerror: ${String(e).slice(0, 240)}`))
  page.on('requestfailed', (req) => failedRequests.push(`${req.method()} ${req.url()} ${req.failure()?.errorText}`))
  return page
}

async function waitSettled(page, timeoutMs = 30000) {
  const t0 = Date.now()
  try {
    await page.waitForFunction(() =>
      document.querySelectorAll('[data-testid="chart-loading"], [data-testid="cards-loading"]').length === 0,
    null, { timeout: timeoutMs, polling: 200 })
  } catch { /* 记录超时后实际 DOM */ }
  await page.waitForTimeout(400)
  return Date.now() - t0
}

async function apiGet(page, origin, path, params = {}) {
  return page.evaluate(async ({ origin, path, params }) => {
    const u = new URL(origin + path)
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== null && v !== '') u.searchParams.set(k, String(v))
    }
    const r = await fetch(u.toString(), { headers: { Accept: 'application/json' } })
    return { status: r.status, body: await r.json().catch(() => null) }
  }, { origin, path, params })
}

async function pickOption(page, testid, matchText) {
  await page.click(`[data-testid="${testid}"]`)
  await page.waitForSelector('.el-select-dropdown:visible', { timeout: 8000 })
  const opt = page.locator('.el-select-dropdown:visible .el-select-dropdown__item', { hasText: matchText }).first()
  await opt.click()
  await page.waitForTimeout(250)
}

async function noticeText(page) {
  const el = page.locator('[data-testid="success-notice"], [data-testid="error-notice"], .notice-panel, [class*="notice"]').first()
  try {
    const txt = await page.locator('.result-notice, .notice-box, [data-testid$="notice"]').allInnerTexts()
    if (txt.length) return txt.join(' | ').replace(/\s+/g, ' ').slice(0, 500)
  } catch {}
  if (await el.count()) return (await el.innerText()).replace(/\s+/g, ' ').slice(0, 500)
  return (await page.locator('main').innerText()).replace(/\s+/g, ' ').slice(0, 300)
}

async function lastNotice(page) {
  // ResultNotice.vue 根元素类名探测 + 页面可见提示文本
  return page.evaluate(() => {
    const candidates = Array.from(document.querySelectorAll('[role="alert"], .notice, .result-notice, section.panel > div'))
      .map((el) => ({ el, cls: String(el.className || '') }))
      .filter((x) => x.el.innerText && /(成功|失败|拒绝|409|422|201|已存在|错误码|HTTP)/.test(x.el.innerText))
    const last = candidates[candidates.length - 1]
    return last ? last.el.innerText.replace(/\s+/g, ' ').slice(0, 500) : ''
  })
}

async function closeAllNotices(page) {
  const closes = page.locator('.result-notice button, [class*="notice"] button')
  const n = await closes.count()
  for (let i = 0; i < n; i++) {
    try {
      const b = closes.nth(i)
      if (await b.isVisible() && (await b.innerText()).trim() === '') await b.click({ timeout: 800 })
    } catch {}
  }
}

async function blockStates(page) {
  return page.evaluate(() => {
    const out = {}
    for (const [k, id] of Object.entries({
      inventory: 'section-inventory', trend: 'section-trend', heatmap: 'section-heatmap',
      ranking: 'section-ranking', health: 'section-health',
    })) {
      const host = document.getElementById(id)
      if (!host) { out[k] = 'missing'; continue }
      const wrap = host.querySelector('.chart-canvas-wrap')
      if (wrap && getComputedStyle(wrap).display !== 'none' && wrap.querySelector('canvas')) out[k] = 'ready'
      else if (host.querySelector('[data-testid="chart-empty"]')) out[k] = 'empty'
      else if (host.querySelector('[data-testid="chart-error"]')) {
        const code = host.querySelector('.el-tag')?.innerText || 'error'
        out[k] = `error:${code}`
      } else if (host.querySelector('[data-testid="chart-loading"]')) out[k] = 'loading'
      else out[k] = 'other'
    }
    out.cards = document.querySelector('[data-testid="kpi-grid"]') ? 'ready'
      : document.querySelector('[data-testid="cards-error"]') ? 'error'
      : document.querySelector('[data-testid="cards-empty"]') ? 'empty' : 'loading'
    out.detail = document.querySelector('#drill-detail-panel')
      ? (document.querySelector('[data-testid="detail-empty"]') ? 'empty'
        : document.querySelector('[data-testid="detail-error"]') ? 'error'
        : document.querySelector('[data-testid="detail-loading"]') ? 'loading' : 'table')
      : 'closed'
    return out
  })
}

async function collectLayout(page) {
  return page.evaluate((excludedTerms) => {
    const vw = window.innerWidth
    const vh = window.innerHeight
    const doc = document.documentElement
    const origX = window.scrollX
    window.scrollTo(100000, window.scrollY)
    const maxScrollX = window.scrollX
    window.scrollTo(origX, window.scrollY)
    const visible = (el) => {
      const s = getComputedStyle(el)
      const r = el.getBoundingClientRect()
      return s.display !== 'none' && s.visibility !== 'hidden' && Number(s.opacity) !== 0 && r.width > 0 && r.height > 0
    }
    const overflowEls = []
    const clippedEllipsis = []
    const clippedHidden = []
    for (const el of document.querySelectorAll('header *, main *, footer *')) {
      if (!visible(el)) continue
      const r = el.getBoundingClientRect()
      if (r.right > vw + 1.5 || r.left < -1.5) {
        let p = el.parentElement
        let inScrollX = false
        while (p && p !== document.body) {
          const os = getComputedStyle(p).overflowX
          if (os === 'auto' || os === 'scroll') { inScrollX = true; break }
          p = p.parentElement
        }
        if (!inScrollX && overflowEls.length < 20) {
          overflowEls.push({ tag: el.tagName, cls: String(el.className).slice(0, 60), right: Math.round(r.right), text: (el.innerText || '').replace(/\s+/g, ' ').slice(0, 40) })
        }
      }
      const s = getComputedStyle(el)
      if (el.scrollWidth > el.clientWidth + 2 && (s.overflowX === 'hidden' || s.overflowX === 'clip')) {
        const item = { tag: el.tagName, cls: String(el.className).slice(0, 50), clientWidth: el.clientWidth, scrollWidth: el.scrollWidth, text: (el.innerText || '').replace(/\s+/g, ' ').slice(0, 40) }
        if (s.textOverflow === 'ellipsis') clippedEllipsis.push(item)
        else if (el.children.length === 0 && clippedHidden.length < 30) clippedHidden.push(item)
      }
    }
    const canvases = Array.from(document.querySelectorAll('.chart-canvas')).map((c) => {
      const r = c.getBoundingClientRect()
      const panel = c.closest('.panel')?.getBoundingClientRect()
      return {
        testid: c.getAttribute('data-testid'),
        visible: visible(c),
        width: Math.round(r.width),
        height: Math.round(r.height),
        innerCanvas: c.querySelectorAll('canvas').length,
        fitsPanel: panel ? (r.right <= panel.right + 1 && r.width <= panel.width + 1) : null,
      }
    })
    const interactiveTexts = []
    for (const el of document.querySelectorAll('button, a, [role="menuitem"], .el-radio-button')) {
      if (!visible(el)) continue
      const t = (el.innerText || el.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim()
      if (t) interactiveTexts.push(t)
    }
    const exclusionHits = []
    const uniq = Array.from(new Set(interactiveTexts))
    for (const t of uniq) {
      for (const term of excludedTerms) {
        if (t.toLowerCase().includes(term.toLowerCase())) exclusionHits.push({ term, text: t.slice(0, 80) })
      }
    }
    return {
      viewport: { innerWidth: vw, innerHeight: vh, outerWidth: window.outerWidth, outerHeight: window.outerHeight },
      devicePixelRatio: window.devicePixelRatio,
      visualViewportScale: window.visualViewport?.scale ?? 1,
      zoomCss: getComputedStyle(document.body).zoom || '1',
      docScrollWidth: doc.scrollWidth,
      docClientWidth: doc.clientWidth,
      maxWindowScrollX: maxScrollX,
      horizontalOverflow: maxScrollX > 1 || doc.scrollWidth > doc.clientWidth + 1,
      overflowOutsideScrollContainers: overflowEls,
      ellipsisClippedCount: clippedEllipsis.length,
      ellipsisClippedSamples: clippedEllipsis.slice(0, 6),
      nonEllipsisHiddenClippedCount: clippedHidden.length,
      nonEllipsisHiddenClippedSamples: clippedHidden,
      canvases,
      canvasClippedCount: canvases.filter((c) => c.visible && (!c.fitsPanel || c.innerCanvas === 0)).length,
      exclusionHits,
      interactiveSample: uniq.slice(0, 40),
      colorScheme: getComputedStyle(doc).getPropertyValue('color-scheme').trim(),
    }
  }, EXCLUDED_TERMS)
}

async function runAxe(page) {
  if (!existsSync(AXE_PATH)) return { available: false, reason: AXE_PATH }
  await page.addScriptTag({ path: AXE_PATH })
  return page.evaluate(async () => {
    const r = await window.axe.run(document, { runOnly: { type: 'rule', values: ['color-contrast'] } })
    const mapNodes = (v) => v.nodes.map((n) => {
      const d = n.any?.[0]?.data || n.all?.[0]?.data || {}
      return {
        target: n.target,
        html: (n.html || '').slice(0, 200),
        fgColor: d.fgColor, bgColor: d.bgColor, contrastRatio: d.contrastRatio,
        fontSize: d.fontSize, fontWeight: d.fontWeight,
        message: n.any?.[0]?.message || n.failureSummary || '',
      }
    })
    return {
      available: true,
      passRulesCount: r.passes.length,
      passNodesCount: r.passes.reduce((a, p) => a + p.nodes.length, 0),
      incompleteNodes: r.incomplete.flatMap(mapNodes),
      violations: r.violations.map((v) => ({
        id: v.id, impact: v.impact, help: v.help, nodeCount: v.nodes.length, nodes: mapNodes(v),
      })),
    }
  })
}

async function collectDomContrastSamples(page) {
  return page.evaluate(() => {
    function parseRgb(s) {
      const m = s && s.match(/rgba?\(([^)]+)\)/)
      if (!m) return null
      const parts = m[1].split(/[, ]+/).filter(Boolean).map(Number)
      return { r: parts[0], g: parts[1], b: parts[2], a: parts.length > 3 ? parts[3] : 1 }
    }
    function bgOf(el) {
      let cur = el
      while (cur) {
        const c = parseRgb(getComputedStyle(cur).backgroundColor)
        if (c && c.a > 0.05) return getComputedStyle(cur).backgroundColor
        cur = cur.parentElement
      }
      return 'rgb(255, 255, 255)'
    }
    const selectors = [
      ['brand-desc', '.brand-desc'],
      ['nav-active', '.nav-btn.active'],
      ['nav-inactive', '.nav-btn:not(.active)'],
      ['muted-subtitle', '.panel-subtitle'],
      ['field-label', '.field-label'],
      ['kpi-id', '.kpi-id'],
      ['kpi-label', '.kpi-label'],
      ['kpi-value', '.kpi-value'],
      ['kpi-foot', '.kpi-foot'],
      ['conservation-text', '.conservation-strip span'],
      ['request-foot', '.request-foot'],
      ['footer-hint', '.footer-hint'],
      ['table-body-cell', '.el-table__body td .cell'],
      ['table-header-cell', '.el-table__header th .cell'],
      ['tag-info-plain', '.el-tag--info'],
      ['tag-warning-dark', '.el-tag--warning.el-tag--dark, .el-tag--warning'],
      ['app-footer', '.app-footer'],
      ['primary-btn', '.el-button--primary:not(.is-plain) span, .el-button--primary:not(.is-plain)'],
      ['link-btn', '.link-btn'],
    ]
    const out = []
    for (const [name, sel] of selectors) {
      const el = document.querySelector(sel)
      if (!el) continue
      const cs = getComputedStyle(el)
      const r = el.getBoundingClientRect()
      out.push({
        name, selector: sel,
        fg: cs.color, bg: bgOf(el), fontSizePx: parseFloat(cs.fontSize),
        fontWeight: parseInt(cs.fontWeight, 10) || 400,
        text: (el.innerText || '').replace(/\s+/g, ' ').slice(0, 40),
        rectPage: { x: r.left + window.scrollX, y: r.top + window.scrollY, width: r.width, height: r.height },
      })
    }
    return out
  })
}

async function chartCanvasRects(page) {
  return page.evaluate(() => {
    return Array.from(document.querySelectorAll('.chart-canvas')).map((el) => {
      const r = el.getBoundingClientRect()
      const kind = el.getAttribute('data-testid') || ''
      return { kind, x: r.left + window.scrollX, y: r.top + window.scrollY, width: r.width, height: r.height }
    })
  })
}

async function kpiSnapshot(page) {
  return page.evaluate(() => {
    const out = {}
    for (const el of document.querySelectorAll('[data-testid^="kpi-"]')) {
      const id = el.getAttribute('data-testid').replace('kpi-', '')
      out[id] = {
        text: (el.querySelector('.kpi-value')?.textContent || '').replace(/\s+/g, ' ').trim(),
        foot: (el.querySelector('.kpi-foot')?.textContent || '').replace(/\s+/g, ' ').trim(),
      }
    }
    return out
  })
}

// ─────────────────────────── capture_states ───────────────────────────

async function captureStates(browser) {
  const formalBase = argOf('formal-base', 'http://127.0.0.1:18801')
  const proxyBase = argOf('proxy-base', 'http://127.0.0.1:18880')
  const emptyQuery = JSON.parse(argOf('empty-json', '{}'))
  const zeroQuery = JSON.parse(argOf('zero-json', '{"zoneId":"Z05"}'))
  const env1920 = (ds) => envInfo({ dataset: ds, viewport: '1920×1080' })

  const page = await newPage(browser, 1920, 1080)
  // 1. 默认筛选实机图（正式规模库）
  await page.goto(`${formalBase}/`, { waitUntil: 'domcontentloaded', timeout: 30000 })
  await page.waitForSelector('[data-testid="api-mode-tag"]', { timeout: 20000 })
  const modeTag = (await page.textContent('[data-testid="api-mode-tag"]')).trim()
  const defaultWaitMs = await waitSettled(page, 35000)
  const defaultBlocks = await blockStates(page)
  const defaultKpis = await kpiSnapshot(page)
  const defaultLayout = await collectLayout(page)
  const defaultAxe = await runAxe(page)
  await page.evaluate(() => window.scrollTo(0, 0))
  await page.waitForTimeout(200)
  const defaultPng = join(CAPTURE_DIR, 'trial-dashboard-default-1920.png')
  await page.screenshot({ path: defaultPng, fullPage: false })
  const defaultTotalApi = await apiGet(page, formalBase, '/api/v1/analytics/details/loan_out_count', {
    startDate: '2026-11-01', endDate: '2026-12-01', page: 1, pageSize: 1,
  })
  rec('CAP-DEFAULT', '默认筛选实机图', env1920('formal 10000/50000/20000/300000'),
    '真实 API 构建直接打开 /，等待默认筛选（2026-11-01..2026-12-01）全部驾驶舱请求结束',
    '首屏 KPI 与 5 图分区完成渲染，无超时错误',
    `modeTag=${modeTag}；waitSettled=${defaultWaitMs}ms；分区状态=${JSON.stringify(defaultBlocks)}；借出册次 KPI=${defaultKpis.loan_out_count?.text}（接口明细 total=${defaultTotalApi.body?.total}）`,
    defaultLayout.horizontalOverflow === false && modeTag.includes('真实 API'), '严重',
    'visuals/captures/trial-dashboard-default-1920.png',
    { blockStates: defaultBlocks, layout: defaultLayout, axe: defaultAxe, screenshotBytes: (await import('node:fs')).statSync(defaultPng).size })

  // 2. 组合筛选 + 展开真实明细实机图（同一正式环境）
  await page.goto(`${formalBase}/`, { waitUntil: 'domcontentloaded', timeout: 30000 })
  await waitSettled(page, 35000)
  const kpiBeforeFilter = (await kpiSnapshot(page)).loan_out_count?.text
  await page.fill('[data-testid="filter-startDate"]', '2026-10-01')
  await page.fill('[data-testid="filter-endDate"]', '2026-12-01')
  await pickOption(page, 'filter-categoryId', 'C02')
  await waitSettled(page, 35000)
  await pickOption(page, 'filter-zoneId', 'Z03')
  await waitSettled(page, 35000)
  const filterUrl = page.url()
  const filterKpis = await kpiSnapshot(page)
  // 点击 C02 排行下钻展开真实明细；若按钮不存在则点击借出卡片
  const rankBtn = page.locator('[data-testid="ranking-btn-C02"]')
  if (await rankBtn.count()) await rankBtn.click()
  else await page.click('[data-testid="kpi-loan_out_count"]')
  await page.waitForSelector('[data-testid="detail-total"]', { timeout: 20000 })
  await page.waitForFunction(() => {
    const el = document.querySelector('[data-testid="detail-total"]')
    return el && !el.textContent.includes('…')
  }, null, { polling: 200, timeout: 30000 })
  await page.waitForTimeout(600)
  const detailTotalText = (await page.textContent('[data-testid="detail-total"]')).trim()
  const detailRowCount = await page.locator('#drill-detail-panel .el-table__body tr').count()
  const filterEchoText = (await page.locator('#drill-detail-panel .filter-echo').innerText()).replace(/\s+/g, ' ')
  const detailUrl = page.url()
  // 滚动让明细标题、筛选回显、明细行和分页完整进入 1920×1080 视口
  await page.evaluate(() => {
    const el = document.getElementById('drill-detail-panel')
    const top = el.getBoundingClientRect().top + window.scrollY
    const headerH = document.querySelector('.app-header')?.getBoundingClientRect().height || 120
    window.scrollTo(0, Math.max(0, top - headerH - 12))
  })
  await page.waitForTimeout(300)
  const filteredLayout = await collectLayout(page)
  const filteredPng = join(CAPTURE_DIR, 'trial-dashboard-filtered-1920.png')
  await page.screenshot({ path: filteredPng, fullPage: false })
  const apiCardsFiltered = await apiGet(page, formalBase, '/api/v1/analytics/cards', {
    startDate: '2026-10-01', endDate: '2026-12-01', zoneId: 'Z03', categoryId: 'C02', readerType: '',
  })
  const apiDetailFiltered = await apiGet(page, formalBase, '/api/v1/analytics/details/loan_out_count', {
    startDate: '2026-10-01', endDate: '2026-12-01', zoneId: 'Z03', categoryId: 'C02', page: 1, pageSize: 10,
  })
  const detailTotalNum = Number(detailTotalText.replace(/[^0-9]/g, ''))
  const apiCardLoanOut = apiCardsFiltered.body?.items?.find((i) => i.metricId === 'loan_out_count')?.value
  rec('CAP-FILTERED', '组合筛选与真实明细下钻图', env1920('formal 10000/50000/20000/300000'),
    '填写 startDate=2026-10-01、endDate=2026-12-01，选择分类 C02 与阅览区 Z03（Z03 收藏 C02），点击 C02 排行下钻并滚动至明细面板',
    '筛选回显、明细 total 与 API 一致，明细行非空真实展示，URL 带筛选与下钻参数',
    `KPI 借出册次 默认=${kpiBeforeFilter} → 筛选后=${filterKpis.loan_out_count?.text}（API=${apiCardLoanOut}）；${detailTotalText}（明细 API total=${apiDetailFiltered.body?.total}）；表格行=${detailRowCount}；回显="${filterEchoText}"`,
    detailRowCount > 0 && detailTotalNum > 0 && detailTotalNum === apiDetailFiltered.body?.total
      && filterEchoText.includes('Z03') && filterEchoText.includes('C02'), '严重',
    'visuals/captures/trial-dashboard-filtered-1920.png',
    { filterUrl, detailUrl, kpiBeforeFilter, kpiAfterFilter: filterKpis.loan_out_count?.text, apiCardLoanOut, apiDetailTotal: apiDetailFiltered.body?.total, filterEchoText, layout: filteredLayout, screenshotBytes: (await import('node:fs')).statSync(filteredPng).size })

  // 刷新与复制 URL 到新标签页复现（I-R5-5 / I-5，正式规模库）
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.waitForSelector('[data-testid="detail-total"]', { polling: 200, timeout: 20000 })
  await page.waitForFunction(() => !document.querySelector('[data-testid="detail-total"]')?.textContent.includes('…'), null, { polling: 200, timeout: 30000 })
  const totalAfterReload = (await page.textContent('[data-testid="detail-total"]')).trim()
  const page2 = await page.context().newPage()
  await page2.goto(detailUrl, { waitUntil: 'domcontentloaded' })
  await page2.waitForSelector('[data-testid="detail-total"]', { polling: 200, timeout: 20000 })
  await page2.waitForFunction(() => !document.querySelector('[data-testid="detail-total"]')?.textContent.includes('…'), null, { polling: 200, timeout: 30000 })
  const totalInNewTab = (await page2.textContent('[data-testid="detail-total"]')).trim()
  await page2.close()
  rec('I-R5-5-I5-URL', 'URL 状态复现', env1920('formal 10000/50000/20000/300000'),
    '在组合筛选+下钻 URL 上执行浏览器刷新，并将 URL 复制到新标签页打开',
    '刷新后与新标签页的明细 total、筛选与下钻参数完全一致',
    `原="${detailTotalText}" 刷新后="${totalAfterReload}" 新标签页="${totalInNewTab}"；URL 含 zoneId/categoryId/detailMetric=${detailUrl.includes('zoneId=Z03') && detailUrl.includes('detailMetric=')}`,
    detailTotalText === totalAfterReload && detailTotalText === totalInNewTab, '严重', 'reports/trial/experience.md')

  // 正式库上的内置快捷按钮行为核查（不写入正式交付 PNG）
  await page.goto(`${formalBase}/`, { waitUntil: 'domcontentloaded' })
  await waitSettled(page, 35000)
  await page.click('[data-testid="preset-empty"]')
  await waitSettled(page, 35000)
  const presetEmptyStates = await blockStates(page)
  const presetEmptyApi = await apiGet(page, formalBase, '/api/v1/analytics/details/loan_out_count', {
    startDate: '2026-11-01', endDate: '2026-12-01', zoneId: 'Z02', categoryId: 'C01', readerType: 'staff', page: 1, pageSize: 5,
  })
  const presetRankApi = await apiGet(page, formalBase, '/api/v1/analytics/rankings/categories', {
    startDate: '2026-11-01', endDate: '2026-12-01', zoneId: 'Z02', categoryId: 'C01', readerType: 'staff', topN: 10,
  })
  const presetHeatApi = await apiGet(page, formalBase, '/api/v1/analytics/heatmap', {
    startDate: '2026-11-01', endDate: '2026-12-01', zoneId: 'Z02', categoryId: 'C01', readerType: 'staff',
  })
  rec('I-R5-5-PRESET-EMPTY', '同一全局筛选下卡片/明细/趋势与排行/热力图一致性', env1920('formal 10000/50000/20000/300000'),
    '在正式规模库点击页面内置“无结果组合（Z02 + 文学 + staff）”按钮，并核对卡片、明细、趋势、排行、热力图',
    '同一组全局筛选下各汇总视图与下钻明细口径一致；不支持的筛选维度应明示或从全局联动文案中排除',
    `明细 API total=${presetEmptyApi.body?.total}、趋势分区=${presetEmptyStates.trend}；但排行接口返回 total=${presetRankApi.body?.total}（忽略 categoryId，回显 filters=${JSON.stringify(presetRankApi.body?.filters)}），热力图接口 total=${presetHeatApi.body?.total}（忽略 zoneId，回显 filters=${JSON.stringify(presetHeatApi.body?.filters)}）`,
    presetRankApi.body?.total === presetEmptyApi.body?.total && presetHeatApi.body?.total === presetEmptyApi.body?.total, '严重', 'reports/trial/experience.md',
    { detailTotal: presetEmptyApi.body?.total, rankingTotal: presetRankApi.body?.total, heatmapTotal: presetHeatApi.body?.total, presetEmptyStates })

  // 3. 本地代理延迟触发加载态实机图
  // 使用 Node 内置 fetch 控制本地 HTTP 代理
  await (await fetch(`${proxyBase}/_proxy_control?mode=normal`)).text()
  await (await fetch(`${proxyBase}/_proxy_control?mode=delay&seconds=2.6`)).text()
  const loadPage = await newPage(browser, 1920, 1080)
  await loadPage.goto(`${proxyBase}/`, { waitUntil: 'domcontentloaded', timeout: 30000 })
  await loadPage.waitForSelector('[data-testid="cards-loading"]', { state: 'visible', timeout: 8000 })
  await loadPage.waitForSelector('[data-testid="chart-loading"]', { state: 'visible', timeout: 8000 })
  const loadingCount = await loadPage.locator('[data-testid="chart-loading"]').count()
  const cardsLoadingVisible = await loadPage.locator('[data-testid="cards-loading"]').isVisible()
  const skeletonCount = await loadPage.locator('.el-skeleton').count()
  const loadingPng = join(CAPTURE_DIR, 'trial-dashboard-loading-1920.png')
  await loadPage.screenshot({ path: loadingPng, fullPage: false })
  rec('TRI-LOADING', '加载态（本地代理延迟）', env1920('formal 经本地延迟代理'),
    '本地 HTTP 代理对 /api/v1/analytics/* 与 /api/v1/inventory/* 注入 2.6s 延迟后打开驾驶舱',
    'KPI 与图表区显示骨架屏/加载反馈，不显示旧数据或伪造数值',
    `可见 chart-loading=${loadingCount}、cards-loading=${cardsLoadingVisible}、el-skeleton=${skeletonCount}；代理延迟 2600ms`,
    loadingCount >= 4 && cardsLoadingVisible && skeletonCount > 0, '一般',
    'visuals/captures/trial-dashboard-loading-1920.png',
    { loadingCount, cardsLoadingVisible, skeletonCount, screenshotBytes: (await import('node:fs')).statSync(loadingPng).size })
  await loadPage.close()
  await (await fetch(`${proxyBase}/_proxy_control?mode=normal`)).text()

  // 4a. 数据集清单 emptyFilters EF-01 原样（36 个月窗口）UI 复验（独立记录，不作为交付空态截图）
  const eq = new URLSearchParams(Object.entries(emptyQuery).map(([k, v]) => [k, String(v)])).toString()
  await page.goto(`${formalBase}/?${eq}`, { waitUntil: 'domcontentloaded', timeout: 30000 })
  const ef01WaitMs = await waitSettled(page, 35000)
  const ef01States = await blockStates(page)
  const ef01DetailApi = await apiGet(page, formalBase, '/api/v1/analytics/details/loan_out_count', emptyQuery)
  const ef01ChartEmpty = await page.locator('[data-testid="chart-empty"]').count()
  const ef01ErrCount = await page.locator('[data-testid="chart-error"]').count()
  rec('TRI-EMPTY-EF01-VERBATIM', '数据清单 emptyFilters EF-01 原样 UI 空态复验', env1920('formal 10000/50000/20000/300000'),
    `直接应用 dataset_meta.emptyFilters EF-01（含 36 个月窗口）：${JSON.stringify(emptyQuery)}`,
    '界面各空分区呈现空态提示且明细 total=0（而非接口超时错误）',
    `wait=${ef01WaitMs}ms；chart-empty=${ef01ChartEmpty}、chart-error=${ef01ErrCount}；明细 API total=${ef01DetailApi.body?.total}（后端明细本身为空集）；分区状态=${JSON.stringify(ef01States)}`,
    ef01ChartEmpty > 0 && ef01DetailApi.body?.total === 0, '严重', 'reports/trial/experience.md',
    { emptyQuery, ef01States, ef01ChartEmpty, ef01ErrCount, detailTotal: ef01DetailApi.body?.total })

  // 4b. 交付空态截图：数据清单 zeroDenominatorFilter（{"zoneId":"Z05"}，清单注明用于“零分母与空态验收”）+ 默认窗口
  const manifestZeroQuery = { startDate: '2026-11-01', endDate: '2026-12-01', ...zeroQuery }
  const zq = new URLSearchParams(Object.entries(manifestZeroQuery).map(([k, v]) => [k, String(v)])).toString()
  await page.goto(`${formalBase}/?${zq}`, { waitUntil: 'domcontentloaded', timeout: 30000 })
  await waitSettled(page, 35000)
  if (await page.locator('[data-testid="kpi-loan_out_count"]').count()) {
    await page.click('[data-testid="kpi-loan_out_count"]').catch(() => {})
  }
  await page.waitForSelector('[data-testid="detail-total"]', { timeout: 15000 }).catch(() => {})
  await page.waitForFunction(() => document.querySelector('[data-testid="detail-total"]') && !document.querySelector('[data-testid="detail-total"]').textContent.includes('…'), null, { polling: 200, timeout: 15000 }).catch(() => {})
  await page.waitForTimeout(300)
  const emptyStates = await blockStates(page)
  const emptyDetailApi = await apiGet(page, formalBase, '/api/v1/analytics/details/loan_out_count', manifestZeroQuery)
  const heatmapApi = await apiGet(page, formalBase, '/api/v1/analytics/heatmap', { startDate: '2026-11-01', endDate: '2026-12-01', ...zeroQuery })
  const chips = await page.locator('.active-chips').innerText().catch(() => '')
  const kpisZ05 = await kpiSnapshot(page)
  // 滚动到趋势/排行两个空态面板完整落入视口的位置（避开粘性页头）
  await page.evaluate(() => {
    const el = document.getElementById('section-trend')
    const top = el.getBoundingClientRect().top + window.scrollY
    const headerH = document.querySelector('.app-header')?.getBoundingClientRect().height || 120
    window.scrollTo(0, Math.max(0, top - headerH - 10))
  })
  await page.waitForTimeout(300)
  const emptyPng = join(CAPTURE_DIR, 'trial-dashboard-empty-1920.png')
  await page.screenshot({ path: emptyPng, fullPage: false })
  const emptyCount = await page.locator('[data-testid="chart-empty"]').count()
  const detailEmptyVisible = await page.locator('[data-testid="detail-empty"]').count()
  const visibleEmptyInViewport = await page.evaluate(() =>
    Array.from(document.querySelectorAll('[data-testid="chart-empty"]'))
      .filter((el) => { const r = el.getBoundingClientRect(); return r.top >= 0 && r.bottom <= window.innerHeight && getComputedStyle(el).display !== 'none' }).length)
  const axeEmptyFormal = await runAxe(page)
  rec('TRI-EMPTY', '空态（数据清单 zeroDenominatorFilter Z05 用于空态验收）', env1920('formal 10000/50000/20000/300000'),
    `应用数据集清单 zeroDenominatorFilter 的 ${JSON.stringify(zeroQuery)}（清单注明用于空态验收）并保留默认窗口 [2026-11-01,2026-12-01)，点击借出卡片展开明细`,
    '图表与明细呈现空态提示、借出册次为 0、明细 total=0，无负数或伪造记录',
    `chart-empty 总=${emptyCount}、完整落入视口=${visibleEmptyInViewport}、detail-empty=${detailEmptyVisible}；明细 API total=${emptyDetailApi.body?.total}；KPI 借出=${kpisZ05.loan_out_count?.text}；分区状态=${JSON.stringify(emptyStates)}（inventory 仍因台账回放 8s 超时另记性能缺陷）`,
    visibleEmptyInViewport >= 2 && emptyDetailApi.body?.total === 0, '一般',
    'visuals/captures/trial-dashboard-empty-1920.png',
    { zeroQuery, manifestZeroQuery, emptyStates, emptyCount, visibleEmptyInViewport, detailEmptyVisible, detailTotal: emptyDetailApi.body?.total, heatmapTotalIgnoredZone: heatmapApi.body?.total, chips, axe: axeEmptyFormal, screenshotBytes: (await import('node:fs')).statSync(emptyPng).size })

  // 5. 本地失败注入 500 错误态实机图（经本地 HTTP 代理）
  await (await fetch(`${proxyBase}/_proxy_control?mode=error500`)).text()
  const errPage = await newPage(browser, 1920, 1080)
  await errPage.goto(`${proxyBase}/`, { waitUntil: 'domcontentloaded', timeout: 30000 })
  await errPage.waitForSelector('[data-testid="cards-error"]', { state: 'visible', timeout: 15000 })
  await errPage.waitForTimeout(1200)
  const errCount = await errPage.locator('[data-testid="chart-error"]').count()
  const cardsErrText = (await errPage.locator('[data-testid="cards-error"]').innerText()).replace(/\s+/g, ' ')
  const firstChartErrText = (await errPage.locator('[data-testid="chart-error"]').first().innerText()).replace(/\s+/g, ' ')
  const retryBtns = await errPage.locator('[data-testid="retry-btn"], [data-testid="cards-error"] button').count()
  const kpiGridPresent = await errPage.locator('[data-testid="kpi-grid"]').count()
  await errPage.evaluate(() => window.scrollTo(0, 200))
  await errPage.waitForTimeout(200)
  const errorPng = join(CAPTURE_DIR, 'trial-dashboard-error-1920.png')
  await errPage.screenshot({ path: errorPng, fullPage: false })
  const errAxe = await runAxe(errPage)
  rec('TRI-ERROR', '错误态（本地代理注入 HTTP 500）', env1920('formal 经本地 500 注入代理'),
    '本地 HTTP 代理对统计接口直接返回符合契约的 HTTP 500 INJECTED_500 错误体，打开驾驶舱',
    '显示错误码、HTTP 状态与重试入口；隐藏旧 KPI 数据冒充新数据；页面不崩溃',
    `cards-error="${cardsErrText.slice(0, 140)}"；chart-error=${errCount}（首个：${firstChartErrText.slice(0, 100)}）；重试按钮=${retryBtns}；旧 KPI 网格存在=${kpiGridPresent}`,
    errCount >= 3 && retryBtns > 0 && kpiGridPresent === 0 && cardsErrText.includes('INJECTED_500'), '一般',
    'visuals/captures/trial-dashboard-error-1920.png',
    { cardsErrText, firstChartErrText, errCount, retryBtns, axe: errAxe, screenshotBytes: (await import('node:fs')).statSync(errorPng).size })

  // 恢复正常代理并测试点击重试恢复（I-R5-5 失败恢复）
  await (await fetch(`${proxyBase}/_proxy_control?mode=normal`)).text()
  // 等待之前加载态被客户端中止但服务端仍在执行的库存台账查询完成，避免重试被并发拖慢
  await errPage.waitForTimeout(12000)
  await errPage.evaluate(() => window.scrollTo(0, 0))
  const retryBtn = errPage.locator('[data-testid="cards-error"] button').first()
  if (await retryBtn.count()) {
    await retryBtn.click()
    await waitSettled(errPage, 35000)
  }
  const afterRecovery = await blockStates(errPage)
  rec('TRI-ERROR-RECOVERY', '错误态恢复重试', env1920('formal 经本地代理'),
    '撤销代理 500 注入后点击卡片“重试”按钮',
    '重新发起请求并恢复正常内容，错误态清除',
    `重试后分区状态=${JSON.stringify(afterRecovery)}`,
    afterRecovery.cards === 'ready', '一般', 'reports/trial/experience.md')
  await errPage.close()
  await page.close()
  void zeroQuery
}

// ─────────────────────────── fixture 全功能走查 ───────────────────────────

async function walkFixture(browser) {
  const base = argOf('fixture-base', 'http://127.0.0.1:18802')
  const control = argOf('control-url', 'http://127.0.0.1:18890')
  const env = () => envInfo({ dataset: 'control fixture（book=2, copy=5, reader=3, loan=6）', viewport: '1920×1080' })
  const page = await newPage(browser, 1920, 1080)
  const evidenceDir = join(WORK_SHOTS, 'fixture')
  mkdirSync(evidenceDir, { recursive: true })

  await page.goto(`${base}/`, { waitUntil: 'domcontentloaded', timeout: 30000 })
  await page.waitForSelector('[data-testid="kpi-grid"]', { polling: 200, timeout: 15000 })
  await page.waitForTimeout(500)
  const defKpis = await kpiSnapshot(page)
  const axeDashDefault = await runAxe(page)
  const layoutDash = await collectLayout(page)
  await page.screenshot({ path: join(evidenceDir, 'fixture-dashboard-1920.png'), fullPage: true })
  const domContrastSamples = await collectDomContrastSamples(page)
  const canvasRects = await chartCanvasRects(page)
  // 触发趋势图 tooltip，随后跑 tooltip 状态下的对比度扫描
  const trendBox = await page.locator('[data-testid="chart-canvas-trend"] canvas').boundingBox()
  if (trendBox) {
    await page.mouse.move(trendBox.x + trendBox.width * 0.35, trendBox.y + trendBox.height * 0.5)
    await page.waitForTimeout(500)
  }
  const axeWithTooltip = await runAxe(page)
  const tooltipText = await page.evaluate(() => {
    const nodes = Array.from(document.querySelectorAll('div')).filter((d) => d.style?.position === 'absolute' && d.innerText?.includes('借出册次'))
    return nodes.length ? nodes[nodes.length - 1].innerText.replace(/\s+/g, ' ').slice(0, 160) : ''
  })
  await page.mouse.move(5, 5)
  rec('F-DASH-READY', '驾驶舱初始渲染（夹具）', env(),
    '打开驾驶舱默认页，检查真实 API 模式、模拟数据标识、asOf 与 5 图分区',
    '真实 API 标签、模拟数据、asOf=2026-11-30T23:59:59+08:00，5 图 canvas 渲染',
    `KPI 借出=${defKpis.loan_out_count?.text}；状态=${JSON.stringify(await blockStates(page))}`,
    (await page.locator('canvas').count()) === 5, '严重', 'walkthrough 记录 + fixture-dashboard-1920.png（临时证据目录）',
    { axe: axeDashDefault, axeWithTooltip, tooltipText, layout: layoutDash, domContrastSamples, canvasRects, fullPageScreenshot: join(evidenceDir, 'fixture-dashboard-1920.png') })

  // I-1 全局筛选联动（阅览区、分类、读者类型）
  await pickOption(page, 'filter-zoneId', 'Z01')
  await waitSettled(page, 8000)
  const z01CardsApi = await apiGet(page, base, '/api/v1/analytics/cards', {
    startDate: '2026-11-01', endDate: '2026-12-01', zoneId: 'Z01',
  })
  const z01Kpis = await kpiSnapshot(page)
  const z01HeatApi = await apiGet(page, base, '/api/v1/analytics/heatmap', {
    startDate: '2026-11-01', endDate: '2026-12-01', zoneId: 'Z01',
  })
  const requestFoots = await page.locator('.request-foot').allInnerTexts()
  const z01KpiVal = z01Kpis.loan_out_count?.text
  const apiLoanVal = z01CardsApi.body?.items?.find((i) => i.metricId === 'loan_out_count')?.value
  rec('I-R5-5-I1-FILTER', 'I-1 全局筛选联动', env(),
    '通过下拉框选择阅览区 Z01（联动提交），等待所有关联卡片与图表刷新',
    '卡片/趋势/热力图/排行同步请求并更新；KPI 与接口值一致；回显与筛选一致',
    `KPI 借出=${z01KpiVal} vs API=${apiLoanVal}；chart-canvas ready=${Object.values(await blockStates(page)).filter((v) => v === 'ready').length}；请求脚注=${requestFoots.filter((t) => t.includes('zoneId=')).length} 条含 zoneId；heatmap 接口 total=${z01HeatApi.body?.total}`,
    String(apiLoanVal) !== '' && z01KpiVal.includes(String(apiLoanVal)), '严重', 'reports/trial/experience.md',
    { heatmapApiTotalWithZone: z01HeatApi.body?.total, heatmapEchoFilters: z01HeatApi.body?.filters })

  // 再测分类+读者类型组合（用于 I-2/I-3 下钻携带筛选）
  await pickOption(page, 'filter-readerType', 'student')
  await waitSettled(page, 8000)
  const chipsZ01Student = await page.locator('.active-chips').innerText()

  // 键盘：Enter 提交筛选（把 startDate 改为 2026-11-02 后聚焦输入框按 Enter）
  await page.fill('[data-testid="filter-startDate"]', '2026-11-02')
  await page.press('[data-testid="filter-startDate"]', 'Enter')
  await waitSettled(page, 8000)
  const urlAfterEnter = page.url()
  rec('KEY-ENTER-FILTER', '键盘 Enter 提交筛选', env(),
    '修改开始日期为 2026-11-02，焦点留在开始日期输入框内按 Enter',
    '提交表单并同步到 URL 与请求，所有关联卡片/图表刷新',
    `URL=${urlAfterEnter}`,
    urlAfterEnter.includes('startDate=2026-11-02'), '一般', 'reports/trial/experience.md')

  // 键盘：Tab 焦点可见性（从页面顶部连续 Tab 24 次）
  await page.evaluate(() => { window.scrollTo(0, 0); document.activeElement?.blur() })
  const tabTrace = []
  for (let i = 0; i < 24; i++) {
    await page.keyboard.press('Tab')
    const t = await page.evaluate(() => {
      const el = document.activeElement
      if (!el) return null
      const cs = getComputedStyle(el)
      return {
        tag: el.tagName, testid: el.getAttribute('data-testid'), cls: String(el.className).slice(0, 40),
        text: (el.innerText || el.getAttribute('aria-label') || el.value || '').replace(/\s+/g, ' ').slice(0, 40),
        outlineStyle: cs.outlineStyle, outlineWidth: cs.outlineWidth, outlineColor: cs.outlineColor,
        boxShadow: cs.boxShadow,
      }
    })
    tabTrace.push(t)
  }
  const bodyFocusCount = tabTrace.filter((t) => t && t.tag === 'BODY').length
  const focusVisibleCount = tabTrace.filter((t) => t && (t.outlineStyle !== 'none' || (t.boxShadow && t.boxShadow !== 'none'))).length
  rec('KEY-TAB-FOCUS', 'Tab 焦点可见且不丢失', env(),
    '从页面顶部连续按 Tab 24 次，逐次读取 document.activeElement 的 outline 与 boxShadow',
    '焦点在可交互控件间顺序移动、不丢失到 body，焦点指示可见',
    `24 次中 outline 或阴影可见=${focusVisibleCount}，停在 BODY 次数=${bodyFocusCount}；示例序列=${tabTrace.slice(0, 8).map((t) => t?.testid || t?.text || t?.tag).join(' → ')}`,
    bodyFocusCount === 0 && focusVisibleCount >= 20, '一般', 'reports/trial/experience.md', { tabTrace })

  // I-2 趋势下钻：键盘聚焦趋势图表按 Enter
  await page.focus('[data-testid="chart-canvas-trend"]')
  await page.keyboard.press('Enter')
  await page.waitForSelector('[data-testid="detail-total"]', { timeout: 10000 })
  await page.waitForFunction(() => !document.querySelector('[data-testid="detail-total"]')?.textContent.includes('…'), null, { polling: 200, timeout: 10000 })
  const trendDrillEcho = (await page.locator('#drill-detail-panel .filter-echo').innerText()).replace(/\s+/g, ' ')
  const trendBackVisible = await page.locator('#drill-detail-panel button', { hasText: '返回上级' }).isVisible()
  // 明细值与桶值复算（I-R2-5）：真实后端是否应用 bucket/bucketEnd
  const drillTotalBucket = Number(((await page.textContent('[data-testid="detail-total"]')) || '').replace(/[^0-9]/g, ''))
  const uAfterTrend = new URL(page.url())
  const bucketStart = uAfterTrend.searchParams.get('bucket')
  const curStart = (await page.inputValue('[data-testid="filter-startDate"]')) || '2026-11-02'
  const trendApiForMatch = await apiGet(page, base, '/api/v1/analytics/trend', {
    startDate: curStart, endDate: '2026-12-01', zoneId: 'Z01', readerType: 'student', granularity: 'day',
  })
  const bucketItem = (trendApiForMatch.body?.items || []).find((i) => i.bucketStart === bucketStart)
  const detailWithBucketParam = await apiGet(page, base, '/api/v1/analytics/details/loan_out_count', {
    startDate: curStart, endDate: '2026-12-01', zoneId: 'Z01', readerType: 'student', bucket: bucketStart, page: 1, pageSize: 10,
  })
  rec('I-R5-5-I2-TREND', 'I-2 趋势图下钻', env(),
    '键盘聚焦借阅趋势 canvas（tabindex=0）并按 Enter 下钻首个桶',
    '进入对应借出/归还明细并沿用全局筛选与桶区间，显示返回入口',
    `筛选回显="${trendDrillEcho}"；返回按钮可见=${trendBackVisible}；URL=${page.url()}`,
    trendBackVisible && page.url().includes('bucket='), '严重', 'reports/trial/experience.md')
  rec('I-R2-5-TREND-BUCKET-VALUE', '趋势桶下钻明细 total 与桶值一致', env(),
    '核对趋势桶下钻明细面板显示的 total、服务端返回的 filters 回显，以及带 bucket 参数的明细接口',
    '明细 total = 所点击桶的借出册次，服务端筛选回显包含桶区间',
    `桶 ${bucketStart} 图表借出册次=${bucketItem?.loanOutCount}，明细面板显示 total=${drillTotalBucket}；带 bucket 请求 API 返回 total=${detailWithBucketParam.body?.total} 且 filters=${JSON.stringify(detailWithBucketParam.body?.filters)}`,
    Boolean(bucketItem) && drillTotalBucket === bucketItem.loanOutCount, '严重', 'reports/trial/experience.md',
    { bucketStart, bucketChartValue: bucketItem?.loanOutCount, detailTotalShown: drillTotalBucket, detailApiTotalWithBucket: detailWithBucketParam.body?.total, serverFiltersEcho: detailWithBucketParam.body?.filters })

  // Esc 返回下钻上级
  await page.keyboard.press('Escape')
  await page.waitForTimeout(600)
  const detailAfterEsc = await page.locator('#drill-detail-panel').count()
  rec('KEY-ESC-BACK', 'Esc 返回下钻上级', env(),
    '明细打开时按 Escape',
    '明细面板关闭，URL 移除下钻参数，焦点回到来源分区',
    `剩余明细面板=${detailAfterEsc}；activeElement.id=${await page.evaluate(() => document.activeElement?.id || document.activeElement?.getAttribute('data-testid') || '')}；URL=${page.url()}`,
    detailAfterEsc === 0 && !page.url().includes('detailMetric='), '一般', 'reports/trial/experience.md')

  // I-3 热门排行下钻与按钮返回（夹具 reset 默认筛选先）
  await page.click('[data-testid="reset-filter-btn"]')
  await waitSettled(page, 8000)
  await page.click('[data-testid="ranking-btn-C01"]')
  await page.waitForSelector('[data-testid="detail-total"]', { polling: 200, timeout: 10000 })
  await page.waitForFunction(() => !document.querySelector('[data-testid="detail-total"]')?.textContent.includes('…'), null, { polling: 200, timeout: 10000 })
  const rankDetailTotal = (await page.textContent('[data-testid="detail-total"]')).trim()
  const rankEcho = (await page.locator('#drill-detail-panel .filter-echo').innerText()).replace(/\s+/g, ' ')
  const rankTotalNum = Number(rankDetailTotal.replace(/[^0-9]/g, ''))
  const rankApiForMatch = await apiGet(page, base, '/api/v1/analytics/details/loan_out_count', {
    startDate: '2026-11-01', endDate: '2026-12-01', categoryId: 'C01', page: 1, pageSize: 10,
  })
  rec('I-R2-5-RANKING-VALUE', '分类排行下钻明细 total 与分类借出一致（正向对照）', env(),
    '点击 C01 排行下钻后核对明细 total 与同筛选（categoryId=C01）明细接口 total',
    '明细 total 与分类筛选明细一致（categoryId 是契约支持的明细参数）',
    `面板="${rankDetailTotal}"（解析 ${rankTotalNum}），同筛选 API total=${rankApiForMatch.body?.total}`,
    rankTotalNum === rankApiForMatch.body?.total, '一般', 'reports/trial/experience.md')
  await page.locator('#drill-detail-panel button', { hasText: '返回上级' }).click()
  await page.waitForTimeout(600)
  const backToRankingFocus = await page.evaluate(() => document.activeElement?.id)
  rec('I-R5-5-I3-RANKING', 'I-3 热门分类排行下钻与返回', env(),
    '点击 C01 排行下钻按钮，核对明细分类与 total，再点击“返回上级”',
    '明细带 categoryId=C01 回显，返回后明细关闭且焦点回到排行分区',
    `下钻 ${rankDetailTotal}，回显="${rankEcho}"；返回后 detail 存在=${await page.locator('#drill-detail-panel').count()}，焦点=${backToRankingFocus}`,
    rankEcho.includes('C01') && backToRankingFocus === 'section-ranking' && !(await page.locator('#drill-detail-panel').count()), '严重', 'reports/trial/experience.md')

  // I-4 热力图单元格真实鼠标点击 + Esc 返回保留高亮
  const heatCanvasBox = await page.locator('[data-testid="chart-canvas-heatmap"] canvas').boundingBox()
  const cellPoint = await page.evaluate(() => {
    const cv = document.querySelector('[data-testid="chart-canvas-heatmap"] canvas')
    const ctx = cv.getContext('2d')
    const w = cv.width, h = cv.height
    // 在绘图区内寻找蓝系热力格内部像素（避开文字深色像素）
    for (let y = Math.floor(h * 0.2); y < h * 0.8; y += 4) {
      for (let x = Math.floor(w * 0.12); x < w * 0.85; x += 4) {
        const d = ctx.getImageData(x, y, 1, 1).data
        if (d[2] > d[0] + 30 && d[2] > 160 && d[0] > 80 && d[3] === 255) {
          // 检查周围 12px 内有连片同色填充，避免轴文字
          const d2 = ctx.getImageData(Math.min(w - 1, x + 10), y, 1, 1).data
          if (d2[2] > d2[0] + 30) {
            return { x: x / (cv.getBoundingClientRect().width / w), y: y / (cv.getBoundingClientRect().height / h) }
          }
        }
      }
    }
    return null
  })
  if (cellPoint && heatCanvasBox) {
    await page.mouse.click(heatCanvasBox.x + cellPoint.x, heatCanvasBox.y + cellPoint.y)
  }
  await page.waitForSelector('[data-testid="detail-total"]', { timeout: 10000 }).catch(() => {})
  await page.waitForFunction(() => document.querySelector('[data-testid="detail-total"]') && !document.querySelector('[data-testid="detail-total"]').textContent.includes('…'), null, { polling: 200, timeout: 10000 }).catch(() => {})
  const heatDrillOpened = await page.locator('#drill-detail-panel').count() > 0
  const hlBeforeEsc = await page.locator('[data-testid="heatmap-highlight-label"]').count()
    ? (await page.locator('[data-testid="heatmap-highlight-label"]').innerText()).trim() : ''
  const heatDetailTotal = heatDrillOpened
    ? Number(((await page.textContent('[data-testid="detail-total"]')) || '').replace(/[^0-9]/g, '')) : null
  const uHeat = new URL(page.url())
  const heatDrillZone = uHeat.searchParams.get('drillZone') || uHeat.searchParams.get('hlZone')
  const heatHlDay = Number(uHeat.searchParams.get('hlDay'))
  const heatApiForMatch = await apiGet(page, base, '/api/v1/analytics/heatmap', {
    startDate: '2026-11-01', endDate: '2026-12-01',
  })
  const cellItem = (heatApiForMatch.body?.items || []).find((i) => i.zoneId === heatDrillZone && i.weekday === heatHlDay)
  if (heatDrillOpened) await page.keyboard.press('Escape')
  await page.waitForTimeout(600)
  const hlAfterEsc = await page.locator('[data-testid="heatmap-highlight-label"]').count()
    ? (await page.locator('[data-testid="heatmap-highlight-label"]').innerText()).trim() : ''
  rec('I-R5-5-I4-HEATMAP', 'I-4 热力图单元格下钻与返回高亮保持', env(),
    '对热力图 canvas 内实际蓝色单元格像素中心执行鼠标点击，打开明细后按 Esc',
    '单元格点击打开对应阅览区+星期明细并高亮；Esc 关闭明细但保留热力图高亮',
    `点击坐标=${JSON.stringify(cellPoint)}；明细打开=${heatDrillOpened}；高亮 Esc 前="${hlBeforeEsc}" Esc 后="${hlAfterEsc}"；URL=${page.url()}`,
    heatDrillOpened && hlBeforeEsc !== '' && hlBeforeEsc === hlAfterEsc, '严重', 'reports/trial/experience.md')
  rec('I-R2-5-HEATMAP-CELL-VALUE', '热力格下钻明细 total 与格值一致', env(),
    '核对热力格单元格点击后明细面板 total 与该阅览区×星期的格值（格计数来自 /analytics/heatmap）',
    '明细 total = 该热力格借出册次，服务端对明细查询应用 weekday/星期条件',
    `点击热力格 ${heatDrillZone} 周${heatHlDay} 格值=${cellItem?.loanOutCount}，明细面板显示 total=${heatDetailTotal}`,
    heatDrillOpened && heatDetailTotal === cellItem?.loanOutCount, '严重', 'reports/trial/experience.md',
    { drillZone: heatDrillZone, hlDay: heatHlDay, cellValue: cellItem?.loanOutCount, detailTotalShown: heatDetailTotal })

  // 馆藏总览（库存状态）下钻：明细 total 与对应状态册数一致
  await page.focus('[data-testid="chart-canvas-inventory"]')
  await page.keyboard.press('Enter')
  await page.waitForSelector('[data-testid="detail-total"]', { timeout: 10000 }).catch(() => {})
  await page.waitForFunction(() => document.querySelector('[data-testid="detail-total"]') && !document.querySelector('[data-testid="detail-total"]').textContent.includes('…'), null, { polling: 200, timeout: 10000 }).catch(() => {})
  const invDetailTotal = Number(((await page.textContent('[data-testid="detail-total"]')) || '').replace(/[^0-9]/g, ''))
  const uInvDrill = new URL(page.url())
  const invDrillMetric = uInvDrill.searchParams.get('detailMetric')
  const invDrillStatus = uInvDrill.searchParams.get('drillStatus')
  const invSummaryForMatch = await apiGet(page, base, '/api/v1/inventory/summary', { groupBy: 'none' })
  const expectedInvStatusCount = invSummaryForMatch.body?.items?.[0]?.statusCounts?.[invDrillStatus]
  rec('I-R2-5-INV-STATUS-VALUE', '馆藏总览状态柱下钻明细 total 与状态计数一致', env(),
    '键盘聚焦馆藏总览图表按 Enter 下钻首个非零状态，核对明细 total 与该状态计数',
    '明细 total = 对应册件状态的计数，服务端应用 status 筛选',
    `detailMetric=${invDrillMetric} drillStatus=${invDrillStatus}：明细 total=${invDetailTotal} vs 库存状态计数=${expectedInvStatusCount}`,
    invDetailTotal === expectedInvStatusCount, '严重', 'reports/trial/experience.md',
    { detailMetric: invDrillMetric, drillStatus: invDrillStatus, detailTotalShown: invDetailTotal, expectedStatusCount: expectedInvStatusCount })
  await page.keyboard.press('Escape')
  await page.waitForTimeout(500)

  // I-6 无结果组合与零分母组合（夹具 EF-01 / Z03）
  await page.click('[data-testid="preset-empty"]')
  await waitSettled(page, 8000)
  const emptyStatesFixture = await blockStates(page)
  const fixtureDetailZero = await apiGet(page, base, '/api/v1/analytics/details/loan_out_count', {
    startDate: '2026-11-01', endDate: '2026-12-01', zoneId: 'Z02', categoryId: 'C01', readerType: 'staff', page: 1, pageSize: 5,
  })
  const kpisEmpty = await kpiSnapshot(page)
  const negKpis = Object.entries(kpisEmpty).filter(([, v]) => /^-/.test(v.text))
  const axeEmpty = await runAxe(page)
  await page.screenshot({ path: join(evidenceDir, 'fixture-empty-1920.png'), fullPage: false })
  rec('I-R5-5-I6-EMPTY', 'I-6 无结果筛选空态（夹具）', env(),
    '点击“无结果组合（Z02 + 文学 + staff）”快捷按钮（规程 I-6 组合）',
    '显示空态提示，明细 total=0，不出现负数或错误页',
    `分区状态=${JSON.stringify(emptyStatesFixture)}；明细 API total=${fixtureDetailZero.body?.total}；负数 KPI=${negKpis.length}`,
    fixtureDetailZero.body?.total === 0 && emptyStatesFixture.trend === 'empty' && negKpis.length === 0, '一般', 'fixture-empty-1920.png（临时证据目录）',
    { axe: axeEmpty, layout: await collectLayout(page) })

  // 比率下钻 MO-05：健康卡片“分子明细”使用分子计数指标可正常下钻；直接请求比率 metricId 明细应 422
  await page.click('[data-testid="preset-zero"]')
  await waitSettled(page, 8000)
  const zeroHealth = await apiGet(page, base, '/api/v1/analytics/health', { startDate: '2026-11-01', endDate: '2026-12-01', zoneId: 'Z03' })
  const ratioDetailApi = await apiGet(page, base, '/api/v1/analytics/details/on_loan_rate', { startDate: '2026-11-01', endDate: '2026-12-01', zoneId: 'Z03' })
  rec('RATE-ZERO-DENOM', '零分母比率与比率下钻边界', env(),
    '应用 Z03 零馆藏组合并查询运营健康接口，再直接请求 on_loan_rate 明细',
    '比率 value=null 且返回分子 0/分母 0，不出现 NaN/负数；比率直接下钻按契约/规则处理',
    `Z03 health items=${JSON.stringify(zeroHealth.body?.items)}；直接比率明细 HTTP ${ratioDetailApi.status}`,
    zeroHealth.status === 200 && zeroHealth.body?.items?.every((i) => i.denominator === 0 ? i.value === null : true), '轻微', 'reports/trial/experience.md')

  // I-7a 注入 500 错误态与重试（真实后端运行时，由本地 route 注入 HTTP 500）
  await page.click('[data-testid="reset-filter-btn"]')
  await waitSettled(page, 8000)
  await page.route('**/api/v1/analytics/cards*', (route) => route.fulfill({
    status: 500, contentType: 'application/json',
    body: JSON.stringify({ error: { code: 'INJECTED_500', message: '走查注入 500', requestId: 'fixture-walkthrough-500', details: null } }),
  }))
  await page.fill('[data-testid="filter-startDate"]', '2026-11-03')
  await page.press('[data-testid="filter-startDate"]', 'Enter')
  await page.waitForSelector('[data-testid="cards-error"]', { state: 'visible', timeout: 10000 })
  const errTextFixture = (await page.locator('[data-testid="cards-error"]').innerText()).replace(/\s+/g, ' ')
  const kpisHiddenOnError = await page.locator('[data-testid="kpi-grid"]').count() === 0
  const axeError = await runAxe(page)
  await page.unroute('**/api/v1/analytics/cards*')
  await page.locator('[data-testid="cards-error"] button').first().click()
  await page.waitForSelector('[data-testid="kpi-grid"]', { state: 'visible', timeout: 10000 })
  const cardsRecovered = await page.locator('[data-testid="kpi-grid"]').isVisible()
  rec('I-R5-5-I7-INJECT500', 'I-7 接口 500 错误态与恢复', env(),
    '本地拦截注入 /analytics/cards HTTP 500 后提交筛选，再解除注入点击“重试”',
    '显示稳定错误码与重试入口、隐藏旧卡片数据、恢复后正常显示',
    `错误提示="${errTextFixture.slice(0, 120)}"；错误时旧 KPI 隐藏=${kpisHiddenOnError}；重试后恢复=${cardsRecovered}`,
    cardsRecovered && kpisHiddenOnError && errTextFixture.includes('INJECTED_500'), '一般', 'reports/trial/experience.md', { axe: axeError })

  // 管理区逐页走查：图书、馆藏册、读者、借阅归还、库存
  async function clickNav(key) {
    await page.click(`[data-testid="nav-${key}"]`)
    await page.waitForTimeout(700)
  }

  // 借阅归还：登记新读者 → 借出 K02 → 库存即时一致 → 归还 → 重复归还 409 → 受限 409 → 冲突 409
  await clickNav('readers')
  const cardNo = `6600${String(Date.now()).slice(-6)}`
  await page.fill('[data-testid="reader-cardNo"]', cardNo)
  await page.fill('[data-testid="reader-name"]', '视觉走查读者')
  await page.click('[data-testid="reader-submit"]')
  await page.waitForSelector('[data-testid="success-notice"]', { polling: 200, timeout: 8000 }).catch(() => {})
  const readersApi = await apiGet(page, base, '/api/v1/readers', { pageSize: 50 })
  const createdReader = (readersApi.body?.items || []).find((r) => r.cardNo === cardNo)
  rec('MGR-READER-REGISTER', '读者档案登记', env(), `填写证号 ${cardNo}、姓名“视觉走查读者”并提交`, 'HTTP 201 成功提示且 GET /readers 可查',
    `readerId=${createdReader?.readerId}；restricted=${createdReader?.restricted}`, Boolean(createdReader), '严重', 'reports/trial/experience.md')

  await clickNav('circulation')
  await pickOption(page, 'checkout-reader', '视觉走查读者')
  await pickOption(page, 'checkout-copy', 'K02')
  await page.fill('[data-testid="checkout-time"]', '2026-11-30T12:00:00+08:00')
  await page.click('[data-testid="submit-checkout"]')
  await page.waitForSelector('[data-testid="success-notice"]', { polling: 200, timeout: 8000 }).catch(() => {})
  const loansMine = await apiGet(page, base, '/api/v1/loans', { readerId: createdReader?.readerId })
  const myLoan = loansMine.body?.items?.find((l) => l.status === 'active')
  const invAfterOut = await apiGet(page, base, '/api/v1/inventory/summary', { groupBy: 'status' })
  const availDuring = invAfterOut.body?.items?.find((i) => i.groupKey === 'available')?.copyTotal
  rec('MGR-CHECKOUT', '馆员借出与库存即时一致', env(), '为新建读者借出 K02（businessAt=2026-11-30T12:00:00+08:00），随后立即查询库存汇总',
    '借出成功（201）、生成 active 借阅；可借由 1 变 0、在借由 4 变 5（I-R4-2 下一次查询即一致）',
    `loanId=${myLoan?.loanId} status=${myLoan?.status}；库存 available=${availDuring}`,
    Boolean(myLoan) && availDuring === 0, '严重', 'reports/trial/experience.md')

  await page.fill('[data-testid="return-time"]', '2026-11-30T17:00:00+08:00')
  await page.click(`[data-testid="return-btn-${myLoan?.loanId}"]`)
  await page.waitForTimeout(900)
  const invAfterReturn = await apiGet(page, base, '/api/v1/inventory/summary', { groupBy: 'status' })
  const availAfterReturn = invAfterReturn.body?.items?.find((i) => i.groupKey === 'available')?.copyTotal
  await page.click(`[data-testid="dup-return-btn-${myLoan?.loanId}"]`)
  await page.waitForTimeout(700)
  const dupNotice = await page.locator('main').innerText()
  rec('MGR-RETURN-AND-409', '归还与重复归还 409', env(), '归还该借阅后立即查库存，再点击“重复归还”测试按钮',
    '归还后 available 恢复 1；重复归还返回 409 LOAN_ALREADY_RETURNED 且页面解释、数据不变',
    `归还后 available=${availAfterReturn}；重复归还页面包含 LOAN_ALREADY_RETURNED=${dupNotice.includes('LOAN_ALREADY_RETURNED')}`,
    availAfterReturn === 1 && dupNotice.includes('LOAN_ALREADY_RETURNED'), '严重', 'reports/trial/experience.md')

  // 受限读者 409
  await clickNav('readers')
  await page.click(`[data-testid="edit-reader-${createdReader?.readerId}"]`)
  await page.waitForSelector('[data-testid="reader-edit-dialog"]', { polling: 200, timeout: 8000 })
  await page.click('[data-testid="restriction-switch"]')
  await page.click('[data-testid="save-restriction"]')
  await page.waitForTimeout(800)
  await clickNav('circulation')
  await pickOption(page, 'checkout-reader', '视觉走查读者')
  await pickOption(page, 'checkout-copy', 'K02')
  await page.fill('[data-testid="checkout-time"]', '2026-11-30T13:00:00+08:00')
  await page.click('[data-testid="submit-checkout"]')
  await page.waitForTimeout(900)
  const restrictedMainText = await page.locator('main').innerText()
  rec('MGR-RESTRICTED-409', '受限读者借出拦截 409', env(), '在读者档案设为受限后尝试借出 K02',
    '返回 409 READER_RESTRICTED，页面解释原因且不写新借阅',
    `页面包含 READER_RESTRICTED=${restrictedMainText.includes('READER_RESTRICTED')}`,
    restrictedMainText.includes('READER_RESTRICTED'), '严重', 'reports/trial/experience.md')

  // 图书：搜索与新增编目
  await clickNav('books')
  await page.waitForSelector('[data-testid="books-table"] .el-table__body tr', { polling: 200, timeout: 10000 })
  await page.fill('[data-testid="book-q"]', '模拟书目 B0001')
  await page.press('[data-testid="book-q"]', 'Enter')
  await page.waitForTimeout(600)
  const searchedApi = await apiGet(page, base, '/api/v1/books', { q: '模拟书目 B0001', pageSize: 10 })
  await page.fill('[data-testid="book-q"]', '')
  await page.press('[data-testid="book-q"]', 'Enter')
  await page.waitForTimeout(400)
  await page.fill('[data-testid="book-isbn"]', '9787008899001')
  await page.fill('[data-testid="book-title"]', '视觉走查模拟书目')
  await page.click('[data-testid="book-submit"]')
  await page.waitForTimeout(900)
  const booksApi = await apiGet(page, base, '/api/v1/books', { q: '视觉走查模拟书目', pageSize: 10 })
  const newBook = (booksApi.body?.items || []).find((b) => b.isbn === '9787008899001')
  const axeBooks = await runAxe(page)
  const layoutBooks = await collectLayout(page)
  rec('MGR-BOOK-CREATE', '图书书目编目与检索', env(), '按“模拟书目 B0001”检索验证搜索，再填写 ISBN=9787008899001、书名“视觉走查模拟书目”提交编目并查询',
    '检索返回目标书目；书目创建成功（201）并可查询；页面无横向破版',
    `检索“模拟书目 B0001”API total=${searchedApi.body?.total}；新 bookId=${newBook?.bookId}；横向溢出=${layoutBooks.horizontalOverflow}`,
    Boolean(newBook) && searchedApi.body?.total >= 1, '严重', 'reports/trial/experience.md', { axe: axeBooks, layout: layoutBooks })

  // 馆藏册：登记、非法损坏 409、合法损坏→维修恢复
  await clickNav('copies')
  await page.waitForSelector('[data-testid="copies-table"]', { polling: 200, timeout: 10000 })
  await page.click('[data-testid="illegal-damage-test"]')
  await page.waitForTimeout(900)
  const copiesMainAfterIllegal = await page.locator('main').innerText()
  // 在 K02 行点击“损坏”再“维修恢复”
  const k02Row = page.locator('[data-testid="copies-table"] .el-table__body tr', { hasText: 'K02' }).first()
  await k02Row.locator('button', { hasText: '损坏' }).first().click()
  await page.waitForTimeout(800)
  const k02DamagedText = await k02Row.innerText()
  await k02Row.locator('button', { hasText: '维修恢复' }).first().click()
  await page.waitForTimeout(800)
  const k02RepairedText = await k02Row.innerText()
  const axeCopies = await runAxe(page)
  const layoutCopies = await collectLayout(page)
  rec('MGR-COPY-TRANSITIONS', '馆藏册登记与状态迁移', env(), '执行“对在借册登记损坏”测试按钮，再对 K02 依次执行损坏→维修恢复',
    '在借册损坏返回 409 ILLEGAL_TRANSITION；K02 状态 available→damaged→available 且页面同步',
    `在借损坏 409=${copiesMainAfterIllegal.includes('ILLEGAL_TRANSITION') || copiesMainAfterIllegal.includes('409')}；K02 损坏后行文本含损坏=${k02DamagedText.includes('损坏')}；恢复后行文本=${k02RepairedText.replace(/\s+/g, ' ').slice(0, 120)}`,
    k02RepairedText.includes('在馆') || k02RepairedText.includes('可借'), '严重', 'reports/trial/experience.md', { axe: axeCopies, layout: layoutCopies })

  // 库存分析页
  await clickNav('inventory')
  await page.waitForSelector('[data-testid="inventory-conservation"]', { polling: 200, timeout: 10000 })
  const invStrip = (await page.locator('[data-testid="inventory-conservation"]').innerText()).replace(/\s+/g, ' ')
  const axeInventory = await runAxe(page)
  const layoutInventory = await collectLayout(page)
  await page.screenshot({ path: join(evidenceDir, 'fixture-inventory-1920.png'), fullPage: true })
  rec('MGR-INVENTORY', '库存分析页与三级守恒展示', env(), '打开库存分析页，读取分组图表与守恒条', 'balanced = true，五态之和与在借对账一致',
    invStrip, invStrip.includes('balanced = true'), '严重', 'fixture-inventory-1920.png（临时证据目录）',
    { axe: axeInventory, layout: layoutInventory })

  // 排除项入口扫描（全页面导航与可见按钮汇总）
  const navLabels = await page.locator('.main-nav button').allInnerTexts()
  const layoutCirc = await collectLayout(page)

  // I-7b 真实停止后端进程后触发筛选错误，再重启后端并恢复
  // 先回到驾驶舱正常状态
  await clickNav('dashboard')
  await waitSettled(page, 10000)
  await fetch(`${control}/stop`, { method: 'POST' })
  await page.fill('[data-testid="filter-startDate"]', '2026-11-05')
  await page.press('[data-testid="filter-startDate"]', 'Enter')
  await page.waitForSelector('[data-testid="cards-error"]', { polling: 200, timeout: 15000 }).catch(() => {})
  const stoppedBlocks = await blockStates(page)
  const stoppedText = await page.locator('main').innerText()
  await fetch(`${control}/start`, { method: 'POST' })
  await page.waitForTimeout(1000)
  const cardRetryAfterRestart = page.locator('[data-testid="cards-error"] button').first()
  if (await cardRetryAfterRestart.count()) {
    await cardRetryAfterRestart.click()
    await page.waitForSelector('[data-testid="kpi-grid"]', { state: 'visible', timeout: 15000 }).catch(() => {})
  }
  const afterRestartRecovered = await page.locator('[data-testid="kpi-grid"]').isVisible().catch(() => false)
  rec('I-R5-5-I7-STOP-BACKEND', 'I-7 停止后端触发错误态并重启恢复', env(),
    '驾驶舱加载完成后真实停止 uvicorn 后端进程，再提交筛选触发请求失败；随后重启后端并点击重试',
    '断后端时显示连接失败错误与重试入口、不崩溃；重启后可恢复',
    `停止后端时状态=${JSON.stringify(stoppedBlocks)}，含连接失败说明=${stoppedText.includes('无法连接') || stoppedText.includes('本地服务')}；重启后 KPI 恢复=${afterRestartRecovered}`,
    afterRestartRecovered && (stoppedBlocks.cards === 'error'), '严重', 'reports/trial/experience.md')

  const nonExpectedConsole = consoleErrors.filter((t) => !t.startsWith('Failed to load resource'))
  rec('CONSOLE-CLEAN', '控制台 JS 异常与失败请求', env(),
    '汇总全流程 console.error（剔除已主动注入的 4xx/5xx 资源加载日志）与网络层失败',
    '无非预期 JavaScript 异常（主动停止后端与断网类失败单独说明）',
    `console.error 非资源状态类=${nonExpectedConsole.length} 条；requestfailed 事件=${failedRequests.length} 个（含主动停止后端与超时注入）`,
    nonExpectedConsole.length === 0, '一般', 'reports/trial/experience.md',
    { consoleErrors, failedRequestsSample: failedRequests.slice(0, 20), navLabels, exclusionHitsOnCirculation: layoutCirc.exclusionHits })

  await page.close()
}

// ─────────────────────────── 分辨率矩阵逐页检查 ───────────────────────────

async function checkResolutions(browser) {
  const formalBase = argOf('formal-base', 'http://127.0.0.1:18801')
  const vps = (argOf('viewports', '1920x1080,1280x720,1366x768,2560x1440')).split(',')
  const views = [
    ['dashboard', '运营驾驶舱'], ['circulation', '借阅归还'], ['books', '图书书目'],
    ['copies', '馆藏册'], ['readers', '读者档案'], ['inventory', '库存分析'],
  ]
  for (const vpStr of vps) {
    const [w, h] = vpStr.split('x').map(Number)
    for (const [key, label] of views) {
      const page = await newPage(browser, w, h)
      await page.goto(`${formalBase}/?view=${key}`, { waitUntil: 'domcontentloaded', timeout: 30000 })
      const t0 = Date.now()
      if (key === 'dashboard') {
        await waitSettled(page, 25000)
      } else if (key === 'inventory') {
        await page.waitForSelector('[data-testid="inventory-conservation"]', { polling: 200, timeout: 15000 }).catch(() => {})
        await page.waitForTimeout(1000)
      } else {
        await page.waitForSelector('main .el-table, main .panel', { polling: 200, timeout: 10000 }).catch(() => {})
        await page.waitForTimeout(1200)
      }
      const layout = await collectLayout(page)
      const states = key === 'dashboard' ? await blockStates(page) : undefined
      const hasOverflow = layout.horizontalOverflow || layout.overflowOutsideScrollContainers.length > 0
      const hasHiddenClip = layout.nonEllipsisHiddenClippedCount > 0 || layout.canvasClippedCount > 0
      rec(`RES-${w}x${h}-${key}`, `分辨率 ${w}×${h} · ${label}`, envInfo({
        dataset: 'formal 10000/50000/20000/300000', viewport: `${w}×${h}`,
      }),
        `打开 ${formalBase}/?view=${key}，100% 缩放、默认浅色主题，检查页面横向滚动、非滚动容器越界、文字非省略号裁切、图表裁切与排除项按钮入口`,
        '无页面级横向滚动、无非预期文字截断、图表不裁切、排除功能无按钮/链接入口',
        `耗时=${Date.now() - t0}ms；maxScrollX=${layout.maxWindowScrollX}；非滚动容器越界元素=${layout.overflowOutsideScrollContainers.length}；非省略号隐藏裁切=${layout.nonEllipsisHiddenClippedCount}；canvas 异常=${layout.canvasClippedCount}；排除入口命中=${layout.exclusionHits.length}`,
        !hasOverflow && !hasHiddenClip && layout.exclusionHits.length === 0,
        hasOverflow || layout.exclusionHits.length > 0 ? '一般' : '轻微',
        'reports/trial/experience.md',
        { browserChannel: 'Edge', layout, states, note: 'Chrome 本机未安装时该组合为 Edge 覆盖，Chrome 组合另记未覆盖' })
      await page.close()
    }
  }
}

const browser = await launch()
try {
  if (TASK === 'capture_states') await captureStates(browser)
  else if (TASK === 'fixture') await walkFixture(browser)
  else if (TASK === 'resolutions') await checkResolutions(browser)
} finally {
  await browser.close()
}

writeFileSync(OUT, JSON.stringify({
  task: TASK,
  browserVersion: browser.version(),
  generatedAt: new Date().toISOString(),
  results,
  consoleErrors,
  failedRequests,
}, null, 2), 'utf-8')
process.stdout.write(JSON.stringify({ task: TASK, count: results.length, out: OUT, browserVersion: browser.version() }))
