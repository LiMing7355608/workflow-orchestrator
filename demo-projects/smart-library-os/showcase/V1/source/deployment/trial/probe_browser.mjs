#!/usr/bin/env node
/**
 * Smart Library OS 试运行 · 浏览器断网访问与外链请求证据探针（deployment/trial）。
 *
 * 使用本机 Edge（playwright-core，无下载浏览器）以 headless、1920x1080 访问
 * 本机试运行应用，记录：
 * - 全部页面网络请求 / 响应 / 失败 / 控制台错误；
 * - 非回环主机请求：通过 Chromium host-resolver-rules（非回环域名解析失败）与
 *   context.route 主动中止并单独计数，证明页面只访问本机；
 * - 驾驶舱（真实 API 模式标签、“模拟数据”、数据截至日、KPI 与图表渲染）
 *   以及管理区各页面的加载情况。
 *
 * 运行（仓库根目录）：
 *   $env:NODE_PATH = "<repo>\frontend\node_modules"
 *   node deployment/trial/probe_browser.mjs --base http://127.0.0.1:8000 \
 *        --out <result.json> [--shots <screenshot-dir>]
 */

import { createRequire } from 'node:module'
import { mkdirSync, writeFileSync, existsSync } from 'node:fs'
import { dirname, join } from 'node:path'

const require = createRequire(import.meta.url)
const { chromium } = require('playwright-core')

function argOf(name, fallback = null) {
  const idx = process.argv.indexOf(`--${name}`)
  return idx >= 0 && idx + 1 < process.argv.length ? process.argv[idx + 1] : fallback
}

const BASE = argOf('base', 'http://127.0.0.1:8000').replace(/\/$/, '')
const OUT = argOf('out', null)
const SHOTS = argOf('shots', null)
const VIEWPORT = { width: 1920, height: 1080 }

const EDGE_CANDIDATES = [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
]

function findBrowser() {
  for (const candidate of EDGE_CANDIDATES) {
    if (existsSync(candidate)) return candidate
  }
  return null
}

function isLoopbackUrl(raw) {
  try {
    const u = new URL(raw)
    if (u.protocol === 'data:' || u.protocol === 'blob:' || u.protocol === 'about:') return true
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return true
    return ['127.0.0.1', 'localhost', '[::1]', '::1'].includes(u.hostname)
  } catch {
    return true
  }
}

const result = {
  schemaVersion: 1,
  kind: 'trial-offline-browser-probe',
  startedAt: new Date().toISOString(),
  baseUrl: BASE,
  viewport: VIEWPORT,
  browser: null,
  isolation: {
    hostResolverRules: 'MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost',
    routeGuard: 'non-loopback http(s) requests are aborted and recorded as blockedExternal',
  },
  pages: [],
  requests: [],
  responses: [],
  requestFailures: [],
  blockedExternalRequests: [],
  consoleMessages: [],
  pageErrors: [],
  checks: {},
  status: 'fail',
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

const executable = findBrowser()
if (!executable) {
  result.error = 'No local Edge/Chrome executable found'
  console.log(JSON.stringify(result, null, 1))
  process.exit(1)
}
result.browser = { executablePath: executable, engine: 'msedge/chromium via playwright-core', headless: true }

if (SHOTS) mkdirSync(SHOTS, { recursive: true })

const browser = await chromium.launch({
  executablePath: executable,
  headless: true,
  args: [
    '--disable-background-networking',
    '--disable-component-update',
    '--disable-sync',
    '--no-first-run',
    '--disable-features=Translate,OptimizationHints,MediaRouter,msEdgeIdentityFeature',
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost',
  ],
})

let exitCode = 0
try {
  const context = await browser.newContext({
    viewport: VIEWPORT,
    locale: 'zh-CN',
    serviceWorkers: 'block',
    offline: false,
  })
  await context.route('**/*', async (route) => {
    const req = route.request()
    const url = req.url()
    if (isLoopbackUrl(url)) {
      await route.continue()
    } else {
      result.blockedExternalRequests.push({ method: req.method(), url, resourceType: req.resourceType() })
      await route.abort('blockedbyclient')
    }
  })

  const page = await context.newPage()
  page.on('request', (req) => {
    result.requests.push({
      method: req.method(),
      url: req.url(),
      resourceType: req.resourceType(),
      loopback: isLoopbackUrl(req.url()),
      at: new Date().toISOString(),
    })
  })
  page.on('response', (res) => {
    result.responses.push({
      status: res.status(),
      url: res.url(),
      loopback: isLoopbackUrl(res.url()),
      contentType: res.headers()['content-type'] || null,
    })
  })
  page.on('requestfailed', (req) => {
    result.requestFailures.push({
      url: req.url(),
      loopback: isLoopbackUrl(req.url()),
      resourceType: req.resourceType(),
      errorText: req.failure()?.errorText || null,
    })
  })
  page.on('console', (msg) => {
    if (msg.type() === 'error' || msg.type() === 'warning') {
      result.consoleMessages.push({ type: msg.type(), text: msg.text(), location: msg.location() })
    }
  })
  page.on('pageerror', (err) => result.pageErrors.push(String(err)))

  const t0 = Date.now()
  const response = await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded', timeout: 30000 })
  result.initialNavigation = {
    status: response?.status() ?? null,
    ms: Date.now() - t0,
    url: page.url(),
  }
  await page.waitForSelector('[data-testid="api-mode-tag"]', { timeout: 30000 })
  await page.waitForSelector('[data-testid="asof-badge"]', { timeout: 30000 })
  await page.waitForSelector('[data-testid="kpi-grid"]', { timeout: 30000 })
  await sleep(1800)

  const snapshotPage = async (key) => {
    const info = await page.evaluate(() => {
      const text = (sel) => document.querySelector(sel)?.textContent?.trim() || null
      const activeNav = document.querySelector('.main-nav .nav-btn.active')?.textContent?.trim() || null
      const domResources = Array.from(document.querySelectorAll('script[src],link[href],img[src]'))
        .map((el) => el.getAttribute('src') || el.getAttribute('href'))
        .filter(Boolean)
      const resources = performance.getEntriesByType('resource').map((entry) => entry.name)
      return {
        title: document.title,
        url: location.href,
        search: location.search,
        online: navigator.onLine,
        activeNav,
        apiModeTag: text('[data-testid="api-mode-tag"]'),
        simulationLabel: text('[data-testid="simulation-label"]'),
        asofBadge: text('[data-testid="asof-badge"]'),
        kpiCount: document.querySelectorAll('[data-testid^="kpi-"]').length,
        canvasCount: document.querySelectorAll('canvas').length,
        chartContainers: document.querySelectorAll('.chart-canvas, .chart-host, [_echarts_instance_]').length,
        tableRowCount: document.querySelectorAll('.el-table__row').length,
        bodyTextHasSimulation: document.body.innerText.includes('模拟数据'),
        bodyTextHasCutoff: document.body.innerText.includes('2026-11-30T23:59:59+08:00'),
        horizontalOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
        domResources,
        performanceResources: resources,
        bodyTextLength: document.body.innerText.length,
      }
    })
    info.viewKey = key
    info.capturedAt = new Date().toISOString()
    return info
  }

  const dashboard = await snapshotPage('dashboard')
  result.pages.push(dashboard)
  if (SHOTS) {
    await page.screenshot({ path: join(SHOTS, 'offline-dashboard-1920x1080.png'), fullPage: false })
  }

  const navViews = [
    ['circulation', 'circulation'],
    ['books', 'books'],
    ['copies', 'copies'],
    ['readers', 'readers'],
    ['inventory', 'inventory'],
    ['dashboard', 'dashboard-return'],
  ]
  for (const [navKey, label] of navViews) {
    const locator = page.locator(`[data-testid="nav-${navKey}"]`)
    if ((await locator.count()) === 0) {
      result.pages.push({ viewKey: label, error: `nav-${navKey} not found` })
      continue
    }
    await locator.first().click()
    await sleep(1400)
    const snap = await snapshotPage(label)
    result.pages.push(snap)
  }
  await context.close()
} catch (error) {
  result.error = `${error?.name || 'Error'}: ${error?.message || error}`
  exitCode = 1
} finally {
  await browser.close()
}

const loopbackRequests = result.requests.filter((r) => r.loopback)
const nonLoopbackRequests = result.requests.filter((r) => !r.loopback)
const loopbackFailures = result.requestFailures.filter((r) => r.loopback)
const errorConsole = result.consoleMessages.filter((m) => m.type === 'error')
const apiRequests = result.requests.filter((r) => r.url.includes('/api/v1/'))
const viewKeys = new Set(result.pages.map((p) => p.viewKey))
const expectedViews = ['dashboard', 'circulation', 'books', 'copies', 'readers', 'inventory', 'dashboard-return']
const dashboardPage = result.pages.find((p) => p.viewKey === 'dashboard') || {}

result.summary = {
  totalRequests: result.requests.length,
  loopbackRequests: loopbackRequests.length,
  nonLoopbackRequests: nonLoopbackRequests.length,
  apiRequests: apiRequests.length,
  blockedExternalRequests: result.blockedExternalRequests.length,
  requestFailures: result.requestFailures.length,
  loopbackRequestFailures: loopbackFailures.length,
  consoleErrors: errorConsole.length,
  consoleWarnings: result.consoleMessages.filter((m) => m.type === 'warning').length,
  pageErrors: result.pageErrors.length,
  pagesVisited: result.pages.length,
  requestHosts: Array.from(new Set(result.requests.map((r) => {
    try { return new URL(r.url).host } catch { return 'non-url' }
  }))),
  apiPaths: Array.from(new Set(apiRequests.map((r) => {
    try { const u = new URL(r.url); return `${r.method} ${u.pathname}` } catch { return r.url }
  }))).sort(),
}
result.checks = {
  initialNavigation200: result.initialNavigation?.status === 200,
  realApiModeTag: typeof dashboardPage.apiModeTag === 'string' && dashboardPage.apiModeTag.includes('真实 API') && dashboardPage.apiModeTag.includes('/api/v1'),
  simulationLabelShown: typeof dashboardPage.simulationLabel === 'string' && dashboardPage.simulationLabel.includes('模拟数据'),
  cutoffShown: typeof dashboardPage.asofBadge === 'string' && dashboardPage.asofBadge.includes('2026-11-30T23:59:59+08:00'),
  kpiCardsRendered: (dashboardPage.kpiCount || 0) > 0,
  chartsRendered: (dashboardPage.canvasCount || 0) > 0,
  allViewsVisited: expectedViews.every((key) => viewKeys.has(key)),
  noNonLoopbackRequests: nonLoopbackRequests.length === 0,
  noBlockedExternalAttempts: result.blockedExternalRequests.length === 0,
  noLoopbackRequestFailures: loopbackFailures.length === 0,
  noConsoleErrors: errorConsole.length === 0,
  noPageErrors: result.pageErrors.length === 0,
  noHorizontalOverflowAt1920: result.pages.every((p) => !p.horizontalOverflow),
}
result.status = Object.values(result.checks).every(Boolean) ? 'pass' : 'fail'
result.finishedAt = new Date().toISOString()

if (OUT) {
  mkdirSync(dirname(OUT), { recursive: true })
  writeFileSync(OUT, JSON.stringify(result, null, 2), 'utf8')
}
console.log(JSON.stringify({ status: result.status, summary: result.summary, checks: result.checks, error: result.error || null }, null, 1))
process.exit(exitCode === 0 && result.status === 'pass' ? 0 : 1)
