/**
 * 浏览器性能采集助手（tests/trial_experience/browser_perf.mjs）
 *
 * 配合 measure.py 使用真实 app/main.py（单进程 FastAPI + 真实构建静态页 + 同源 /api/v1）。
 * 模式：
 *   first-screen   首屏加载：测量 KPI 数值、非库存 4 图渲染、全部分区离开加载态、可交互代理时间
 *   filter-repaint 筛选变更到受影响图表完成重绘的端到端时间（页面内 performance.now() 计时）
 *
 * 仅使用本机浏览器（Edge / Chrome 由 --executable 指定），不访问任何外部网络。
 */
import { existsSync, readFileSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { dirname, join, resolve } from 'node:path'

const __dirname = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(__dirname, '../..')

function loadPlaywright() {
  const candidates = [
    process.env.PLAYWRIGHT_CORE_PATH,
    join(REPO_ROOT, 'frontend/node_modules/playwright-core/index.mjs'),
    join(REPO_ROOT, 'frontend/node_modules/playwright-core/index.js'),
  ].filter(Boolean)
  for (const p of candidates) {
    if (existsSync(p)) return import(pathToFileURL(p).href)
  }
  const require = createRequire(import.meta.url)
  return import(pathToFileURL(require.resolve('playwright-core')).href)
}

const args = process.argv.slice(2)
function argOf(name, fallback = null) {
  const i = args.indexOf(`--${name}`)
  return i >= 0 ? args[i + 1] : fallback
}

const MODE = argOf('mode', 'filter-repaint')
const BASE = (argOf('base', 'http://127.0.0.1:8000')).replace(/\/$/, '')
const CACHE = argOf('cache', 'warm')
const SAMPLES = Number(argOf('samples', '5'))
const ROUND_INDEX = Number(argOf('round', '1'))
const ROUND_TYPE = argOf('round-type', 'formal')
const EXECUTABLE = argOf('executable', 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe')
const LOG_FILE = argOf('log-file', '')
const GROUP = argOf('group', MODE)
const TARGET_SAMPLES_PER_ROUND = Number(argOf('target-samples', '100'))

async function waitLogQuiet(timeoutMs = 60000, quietMs = 1500) {
  if (!LOG_FILE || !existsSync(LOG_FILE)) return
  const t0 = Date.now()
  let lastSize = statSync(LOG_FILE).size
  let lastChange = Date.now()
  while (Date.now() - t0 < timeoutMs) {
    await new Promise((r) => setTimeout(r, 250))
    const size = statSync(LOG_FILE).size
    if (size !== lastSize) {
      lastSize = size
      lastChange = Date.now()
    } else if (Date.now() - lastChange >= quietMs) {
      return
    }
  }
}

// 首屏 DOM 快照（在页面上下文同步执行，使用 performance.now() 相对导航起点，不依赖 rAF 调度）。
const FS_SNAPSHOT_FN = () => {
  function blockState(id) {
    const host = document.getElementById(id)
    if (!host) return 'missing'
    const wrap = host.querySelector('.chart-canvas-wrap')
    if (wrap && getComputedStyle(wrap).display !== 'none' && wrap.querySelector('canvas')) return 'ready'
    if (host.querySelector('[data-testid="chart-empty"]')) return 'empty'
    if (host.querySelector('[data-testid="chart-error"]')) return 'error'
    if (host.querySelector('[data-testid="chart-loading"]')) return 'loading'
    return 'other'
  }
  const now = performance.now()
  const kpi = document.querySelector('[data-testid="kpi-loan_out_count"] .kpi-value')
  const kpiVal = kpi && /\d/.test(kpi.textContent || '')
  const readyWraps = Array.from(document.querySelectorAll('.chart-canvas-wrap'))
    .filter((el) => getComputedStyle(el).display !== 'none' && el.querySelector('canvas')).length
  const loading = document.querySelectorAll('[data-testid="chart-loading"], [data-testid="cards-loading"]').length
  const n = performance.getEntriesByType('navigation')[0]
  return {
    now, kpiVal, readyWraps, loading,
    blockStates: {
      inventory: blockState('section-inventory'), trend: blockState('section-trend'),
      heatmap: blockState('section-heatmap'), ranking: blockState('section-ranking'),
      health: blockState('section-health'),
      cards: document.querySelector('[data-testid="kpi-grid"]') ? 'ready'
        : (document.querySelector('[data-testid="cards-error"]') ? 'error'
          : (document.querySelector('[data-testid="cards-loading"]') ? 'loading' : 'other')),
    },
    nav: n ? { domContentLoaded: n.domContentLoadedEventEnd, loadEvent: n.loadEventEnd } : null,
  }
}

async function runFirstScreen(browser) {
  const out = []
  for (let i = 0; i < SAMPLES; i++) {
    const context = await browser.newContext({
      viewport: { width: 1920, height: 1080 },
      screen: { width: 1920, height: 1080 },
      deviceScaleFactor: 1,
      colorScheme: 'light',
      serviceWorkers: 'block',
    })
    const page = await context.newPage()
    if (CACHE === 'cold') {
      const cdp = await context.newCDPSession(page)
      await cdp.send('Network.enable')
      await cdp.send('Network.setCacheDisabled', { cacheDisabled: true })
    }
    const apiResponses = []
    page.on('response', (res) => {
      if (res.url().includes('/api/v1/')) {
        apiResponses.push({ path: new URL(res.url()).pathname + new URL(res.url()).search, status: res.status() })
      }
    })
    const t0 = Date.now()
    await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded', timeout: 45000 })
    await page.bringToFront().catch(() => {})
    let kpiMs = null, anyChartMs = null, fourChartsReadyMs = null, allReadyChartsMs = null
    let settledMs = null, blockStates = null, nav = null, startedLoading = false
    const deadline = Date.now() + 30000
    while (Date.now() < deadline) {
      const s = await page.evaluate(FS_SNAPSHOT_FN).catch(() => null)
      if (s) {
        nav = s.nav || nav
        if (s.loading > 0) startedLoading = true
        if (kpiMs === null && s.kpiVal) kpiMs = s.now
        if (anyChartMs === null && s.readyWraps >= 1) anyChartMs = s.now
        if (fourChartsReadyMs === null && s.readyWraps >= 4) fourChartsReadyMs = s.now
        if (allReadyChartsMs === null && s.readyWraps >= 5) allReadyChartsMs = s.now
        if (startedLoading && s.loading === 0) {
          settledMs = s.now
          blockStates = s.blockStates
          break
        }
      }
      await new Promise((r) => setTimeout(r, 80))
    }
    // 可交互代理：全部离开加载态后给 Vue nextTick 与 ECharts 同步绘制 80ms 稳定窗口，再记录页面时钟
    let interactiveMs = settledMs
    if (settledMs !== null) {
      await new Promise((r) => setTimeout(r, 80))
      const after = await page.evaluate(() => performance.now()).catch(() => settledMs + 80)
      interactiveMs = after
    } else {
      // 兜底：绝不让样本因空值中断整批测量；用页面当前时钟记录并标记 measureTimeout
      settledMs = await page.evaluate(() => performance.now()).catch(() => 30000)
      interactiveMs = settledMs
      blockStates = blockStates || { measureTimeout: true }
    }
    const lenientDataMs = (kpiMs !== null && fourChartsReadyMs !== null)
      ? Math.max(kpiMs, fourChartsReadyMs) : null
    out.push({
      metricGroup: GROUP,
      query: `浏览器首屏 GET ${BASE}/（默认筛选 startDate=2026-11-01 endDate=2026-12-01）`,
      cacheState: CACHE,
      roundType: ROUND_TYPE,
      roundIndex: ROUND_INDEX,
      sampleIndex: i + 1,
      sampleValueMs: settledMs,
      interactiveMs,
      extra: {
        milestonesMs: {
          kpi: kpiMs, anyChart: anyChartMs, fourChartsPlusKpi: lenientDataMs,
          allFiveCharts: allReadyChartsMs, allSettled: settledMs, interactiveProxy: interactiveMs,
        },
        navigationTiming: nav, blockStates,
        measureTimeout: Boolean(blockStates && blockStates.measureTimeout),
        wallMs: Date.now() - t0, httpCacheDisabled: CACHE === 'cold', freshBrowserContext: true,
        apiResponseCount: apiResponses.length,
        milestoneMethod: 'Node 端 80ms CDP Runtime.evaluate 轮询页面 performance.now()（不受 rAF 后台节流影响）',
      },
    })
    await context.close()
    await waitLogQuiet()
  }
  return out
}

async function runFilterRepaint(browser) {
  const out = []
  const context = await browser.newContext({
    viewport: { width: 1920, height: 1080 },
    screen: { width: 1920, height: 1080 },
    deviceScaleFactor: 1,
    colorScheme: 'light',
  })
  const page = await context.newPage()
  await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded', timeout: 60000 })
  await page.bringToFront().catch(() => {})
  await page.waitForFunction(() =>
    document.querySelectorAll('[data-testid="chart-loading"], [data-testid="cards-loading"]').length === 0,
  null, { timeout: 35000, polling: 200 })
  await waitLogQuiet()

  const planRaw = argOf('rounds-plan', null)
  const plan = planRaw
    ? JSON.parse(planRaw)
    : [{ roundType: ROUND_TYPE, roundIndex: ROUND_INDEX, samples: SAMPLES }]
  const candidates = ['2026-10-15', '2026-11-10', '2026-09-20']
  let stepCounter = 0
  for (const step of plan) {
    for (let i = 0; i < step.samples; i++) {
    const rIdx = Number(step.roundIndex)
    // 严格轮换到与当前不同的日期，确保每次都真实触发筛选请求而非同值无操作
    const target = candidates[stepCounter % candidates.length]
    stepCounter += 1
    const result = await page.evaluate(async (targetStart) => {
      const input = document.querySelector('[data-testid="filter-startDate"]')
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
      setter.call(input, targetStart)
      input.dispatchEvent(new Event('input', { bubbles: true }))
      const form = document.querySelector('[data-testid="global-filter-form"]')
      const t0 = performance.now()
      let kpiUpdatedMs = null
      let fourChartsReadyMs = null
      let loadingSeen = false
      const beforeKpi = document.querySelector('[data-testid="kpi-loan_out_count"] .kpi-value')?.textContent || ''
      form.requestSubmit()

      return await new Promise((resolve) => {
        const startUrl = location.href
        function tick() {
          const now = performance.now()
          const loading = document.querySelectorAll('[data-testid="chart-loading"], [data-testid="cards-loading"]').length
          if (loading > 0) loadingSeen = true
          const readyWraps = Array.from(document.querySelectorAll('.chart-canvas-wrap'))
            .filter((el) => getComputedStyle(el).display !== 'none' && el.querySelector('canvas')).length
          const kpiText = document.querySelector('[data-testid="kpi-loan_out_count"] .kpi-value')?.textContent || ''
          if (kpiUpdatedMs === null && readyWraps >= 1 && kpiText !== '' && loading < 2) {
            // KPI 已随新请求更新（或新值相同但非加载态）
          }
          if (fourChartsReadyMs === null && readyWraps >= 4) fourChartsReadyMs = now - t0
          if (now - t0 > 40 && (loadingSeen || location.href !== startUrl) && loading === 0) {
            // ECharts setOption(lazyUpdate=false) 在 Vue flush 中同步执行；再用 60ms 定时器确保收尾（不依赖 rAF）
            setTimeout(() => {
                const elapsed = performance.now() - t0
                const sections = {
                  inventory: 'section-inventory', trend: 'section-trend', heatmap: 'section-heatmap',
                  ranking: 'section-ranking', health: 'section-health',
                }
                const blockStates = {}
                for (const [k, id] of Object.entries(sections)) {
                  const host = document.getElementById(id)
                  const wrap = host?.querySelector('.chart-canvas-wrap')
                  if (wrap && getComputedStyle(wrap).display !== 'none' && wrap.querySelector('canvas')) blockStates[k] = 'ready'
                  else if (host?.querySelector('[data-testid="chart-empty"]')) blockStates[k] = 'empty'
                  else if (host?.querySelector('[data-testid="chart-error"]')) blockStates[k] = 'error'
                  else blockStates[k] = 'other'
                }
                blockStates.cards = document.querySelector('[data-testid="kpi-grid"]') ? 'ready'
                  : (document.querySelector('[data-testid="cards-error"]') ? 'error' : 'other')
                resolve({
                  elapsedMs: elapsed,
                  fourChartsPlusKpiMs: fourChartsReadyMs,
                  allReadyChartCount: readyWraps,
                  blockStates,
                  url: location.href,
                  kpiBefore: beforeKpi,
                  kpiAfter: kpiText,
                })
            }, 60)
            return
          }
          if (now - t0 > 25000) {
            resolve({ elapsedMs: now - t0, timeout: true, blockStates: {}, url: location.href })
            return
          }
          setTimeout(tick, 20)
        }
        setTimeout(tick, 10)
      })
    }, target)

    out.push({
      metricGroup: GROUP,
      query: `筛选 startDate 变更为 ${target}（其他默认：endDate=2026-12-01）到受影响图表重绘完成`,
      cacheState: CACHE,
      roundType: step.roundType,
      roundIndex: rIdx,
      sampleIndex: i + 1,
      sampleValueMs: result.elapsedMs,
      interactiveMs: null,
      extra: {
        targetStartDate: target,
        allReadyChartCount: result.allReadyChartCount,
        blockStates: result.blockStates,
        fourChartsPlusKpiMs: result.fourChartsPlusKpiMs,
        timeout: Boolean(result.timeout),
        url: result.url,
        timingMethod: '页面内 performance.now()，form.requestSubmit() 后 loading=0 加 60ms 稳定窗口结束',
      },
    })
    await waitLogQuiet()
    }
  }
  await context.close()
  return out
}

const { chromium } = await loadPlaywright()
const browser = await chromium.launch({
  executablePath: EXECUTABLE,
  headless: true,
  args: ['--force-device-scale-factor=1', '--start-maximized', '--disable-background-timer-throttling',
         '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows'],
})

try {
  const samples = MODE === 'first-screen' ? await runFirstScreen(browser) : await runFilterRepaint(browser)
  process.stdout.write(JSON.stringify({
    browserVersion: browser.version(),
    mode: MODE,
    cacheState: CACHE,
    roundType: ROUND_TYPE,
    roundIndex: ROUND_INDEX,
    samples,
  }))
} finally {
  await browser.close()
}
