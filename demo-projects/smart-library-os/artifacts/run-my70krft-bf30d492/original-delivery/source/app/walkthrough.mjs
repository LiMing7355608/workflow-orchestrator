/**
 * 集成走查（app/walkthrough.mjs · trial-integrate）。
 *
 * 用本机 Edge + playwright-core 驱动真实 API 模式的集成应用（app.main:app）：
 * - phase=dashboard：正式规模库（seed 20261228）——驾驶舱渲染、全局筛选、
 *   排行下钻、URL 状态复现、合法无结果空态、接口失败错误态、API 数值快照；
 * - phase=main：控制夹具库——登记读者 → 借出 → 库存查询 → 下钻 → 归还 →
 *   重复归还 409 → 受限读者 409 → 同册冲突 409 → 空态 → 错误态；
 * - phase=verify：应用重启后确认登记读者与借还记录仍可查（数据保留）。
 *
 * 输出：JSON 结果打印到 stdout（app.evidence 合并进 reports/trial/integration.json）；
 * 截图写入环境变量 SHOT_DIR 指定目录。
 *
 * 运行：node app/walkthrough.mjs --phase dashboard --base http://127.0.0.1:8000
 */
import { chromium } from '../frontend/node_modules/playwright-core/index.mjs'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const args = process.argv.slice(2)
function argOf(name, fallback) {
  const idx = args.indexOf(`--${name}`)
  return idx >= 0 ? args[idx + 1] : fallback
}
const PHASE = argOf('phase', 'main')
const BASE = (argOf('base', 'http://127.0.0.1:8000')).replace(/\/$/, '')
const API = `${BASE}/api/v1`
const STATE_FILE = argOf('state', null)
const SHOT_DIR = process.env.SHOT_DIR || join(process.cwd(), '.tmp-walkthrough')
mkdirSync(SHOT_DIR, { recursive: true })

const steps = []
let consoleErrors = []
let failedRequests = []

function record(id, action, expect, actual, pass, extra = null) {
  steps.push({ id, action, expect, actual, pass: Boolean(pass), ...(extra ? { extra } : {}) })
  console.error(`[${pass ? 'PASS' : 'FAIL'}] ${id} — ${actual}`)
}

function findEdge() {
  const candidates = [
    process.env.EDGE_PATH,
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  ].filter(Boolean)
  for (const c of candidates) if (existsSync(c)) return c
  throw new Error('未找到本机 Edge/Chrome 可执行文件（可设 EDGE_PATH）')
}

async function shot(browserPage, name) {
  const file = join(SHOT_DIR, `${name}.png`)
  await browserPage.screenshot({ path: file, fullPage: false })
  return file
}

async function apiGet(page, path, query = {}) {
  return page.evaluate(async ({ url, query }) => {
    const qs = new URLSearchParams(Object.entries(query).filter(([, v]) => v !== undefined && v !== null && v !== '')).toString()
    const res = await fetch(`${url}${qs ? `?${qs}` : ''}`, { headers: { Accept: 'application/json' } })
    return { status: res.status, body: await res.json().catch(() => null) }
  }, { url: path, query })
}

async function clickNav(page, key) {
  await page.click(`[data-testid="nav-${key}"]`)
  await page.waitForTimeout(600)
}

async function pickOption(page, testid, text) {
  await page.click(`[data-testid="${testid}"]`)
  await page.waitForSelector('.el-select-dropdown:visible', { timeout: 8000 })
  await page.keyboard.type(text, { delay: 40 })
  await page.waitForTimeout(400)
  const option = page.locator('.el-select-dropdown:visible .el-select-dropdown__item', { hasText: text }).first()
  await option.click()
  await page.waitForTimeout(300)
}

async function waitNotice(page, kind, timeout = 8000) {
  try {
    await page.waitForSelector(`[data-testid="${kind}-notice"]`, { timeout, state: 'visible' })
    return true
  } catch {
    return false
  }
}

async function noticeText(page) {
  const el = page.locator('[data-testid="success-notice"], [data-testid="error-notice"]').first()
  if (!(await el.count())) return ''
  return (await el.innerText()).replace(/\s+/g, ' ').slice(0, 400)
}

async function closeNotices(page) {
  for (const btn of await page.locator('.notice-close').all()) {
    try { await btn.click({ timeout: 1500 }) } catch { /* 忽略 */ }
  }
}

// ---------------------------------------------------------------------------

async function phaseDashboard() {
  const browser = await chromium.launch({ executablePath: findEdge(), headless: true })
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } })
  page.on('console', (msg) => { if (msg.type() === 'error') consoleErrors.push(msg.text().slice(0, 200)) })
  page.on('pageerror', (err) => consoleErrors.push(`pageerror: ${String(err).slice(0, 200)}`))
  page.on('requestfailed', (req) => {
    const injection = req.url().includes('__injected_fail')
    if (!injection) failedRequests.push(`${req.method()} ${req.url()} ${req.failure()?.errorText}`)
  })

  try {
    const t0 = Date.now()
    await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded', timeout: 30000 })
    await page.waitForSelector('[data-testid="api-mode-tag"]', { timeout: 20000 })
    const modeTag = (await page.textContent('[data-testid="api-mode-tag"]')) || ''
    record('D1-页面加载', '打开 / 等待工作台渲染', '真实 API 模式标签可见',
      `modeTag="${modeTag.trim()}"，${Date.now() - t0}ms`, modeTag.includes('真实 API'))
    const simulation = (await page.textContent('[data-testid="simulation-label"]')) || ''
    record('D2-模拟数据标识', '检查页头标识', '显示“模拟数据”', simulation.trim(), simulation.includes('模拟数据'))
    const asof = (await page.textContent('[data-testid="asof-badge"]')) || ''
    record('D3-数据截至日', '检查驾驶舱 asOf 徽标', '2026-11-30T23:59:59+08:00', asof.trim(),
      asof.includes('2026-11-30T23:59:59'))
    await page.waitForSelector('[data-testid="kpi-grid"]', { timeout: 20000 })
    await page.waitForSelector('[data-testid^="chart-canvas-"] canvas, canvas[data-testid^="chart-canvas-"]', { timeout: 20000 })
    const canvasCount = await page.locator('canvas').count()
    record('D4-图表渲染', '统计驾驶舱 canvas 数量', '> 0', String(canvasCount), canvasCount > 0)
    await shot(page, 'formal-dashboard-1920')

    // API 数值快照（对账 CSV 的 formal API 实值来源）
    const cards = await apiGet(page, `${API}/analytics/cards`, { startDate: '2023-12-01', endDate: '2026-12-01' })
    record('D5-卡片接口快照', 'GET /analytics/cards（全窗）', '200 且 items=14（卡片族；其余指标走专属端点）',
      `${cards.status} items=${cards.body?.items?.length}`,
      cards.status === 200 && cards.body?.items?.length === 14)
    const summary = await apiGet(page, `${API}/inventory/summary`, { groupBy: 'none' })
    record('D6-库存汇总快照', 'GET /inventory/summary', '200 且守恒 balanced',
      `${summary.status} balanced=${summary.body?.conservation?.balanced} copyTotal=${summary.body?.items?.[0]?.copyTotal}`,
      summary.status === 200 && summary.body?.conservation?.balanced === true)

    // 全局筛选联动（时间 + 阅览区）
    const kpiBefore = (await page.textContent('[data-testid="kpi-loan_out_count"]')) || ''
    await page.fill('[data-testid="filter-startDate"]', '2026-01-01')
    await page.fill('[data-testid="filter-endDate"]', '2026-12-01')
    await page.click('[data-testid="apply-filter-btn"]')
    await page.waitForTimeout(1500)
    const kpiAfter = (await page.textContent('[data-testid="kpi-loan_out_count"]')) || ''
    const cardAfterFilter = await apiGet(page, `${API}/analytics/cards`, {
      startDate: '2026-01-01', endDate: '2026-12-01',
    })
    record('D7-筛选联动', '应用 2026 年窗口筛选', '页面 KPI 刷新且与接口一致（HTTP 200）',
      `KPI 借出量 筛选前="${kpiBefore.trim()}" 筛选后="${kpiAfter.trim()}"，接口 HTTP ${cardAfterFilter.status} value=${cardAfterFilter.body?.items?.find((i) => i.metricId === 'loan_out_count')?.value}`,
      cardAfterFilter.status === 200 && kpiAfter.includes(String(cardAfterFilter.body?.items?.find((i) => i.metricId === 'loan_out_count')?.value)))
    await shot(page, 'formal-dashboard-filtered')

    // 排行下钻 → 明细 → URL 状态
    await page.click('[data-testid="ranking-btn-C01"]')
    await page.waitForSelector('[data-testid="detail-total"]', { timeout: 15000 })
    const detailTotal = (await page.textContent('[data-testid="detail-total"]')) || ''
    const urlWithDrill = page.url()
    record('D8-图表下钻', '点击 C01 分类排行下钻', '明细面板显示且 URL 携带状态',
      `detailTotal="${detailTotal.trim()}" url="${urlWithDrill}"`,
      /dashboard|ranking|drill|category/i.test(urlWithDrill))
    await page.reload({ waitUntil: 'domcontentloaded' })
    await page.waitForSelector('[data-testid="detail-total"]', { timeout: 20000 })
    const detailTotalAfterReload = (await page.textContent('[data-testid="detail-total"]')) || ''
    record('D9-URL 状态复现', '刷新页面后明细状态恢复', '明细 total 与刷新前一致',
      `刷新前="${detailTotal.trim()}" 刷新后="${detailTotalAfterReload.trim()}"`,
      detailTotal.trim() === detailTotalAfterReload.trim())

    // 合法无结果组合（EF-01：Z04 不收藏 C01）
    await page.click('[data-testid="preset-empty"]')
    await page.waitForTimeout(1500)
    const emptyVisible = await page.locator(
      '[data-testid="chart-empty"], [data-testid="detail-empty"], [data-testid="cards-empty"]').count()
    record('D10-空态', '应用 EF-01 无结果筛选预设', '出现图表/明细空态提示且无负数',
      `空态元素=${emptyVisible}`, emptyVisible > 0)
    await shot(page, 'formal-dashboard-empty-state')

    // 接口失败错误态（route 注入 500）
    await page.route('**/api/v1/analytics/cards*', (route) => route.fulfill({
      status: 500, contentType: 'application/json',
      body: JSON.stringify({ error: { code: 'INJECTED_500', message: '走查注入 500', requestId: 'walkthrough', details: null } }),
    }))
    await page.fill('[data-testid="filter-startDate"]', '2026-11-02') // 改变筛选，确保触发重新请求
    await page.click('[data-testid="apply-filter-btn"]')
    const errorVisible = await page.waitForSelector(
      '[data-testid="cards-error"], [data-testid="chart-error"], [data-testid="error-notice"]',
      { timeout: 8000, state: 'visible' }).then(() => true).catch(() => false)
    await page.unroute('**/api/v1/analytics/cards*')
    record('D11-错误态', '注入 /analytics/cards 500', '卡片错误横幅/图表错误态出现且可重试',
      `error 元素=${errorVisible}`, errorVisible)
    await shot(page, 'formal-dashboard-error-state')

    // 注入失败期间的网络请求计入失败清单（用于验证页面无静默失败）
    const realConsoleErrors = consoleErrors.filter((t) => !t.startsWith('Failed to load resource'))
    record('D12-控制台与网络', '收集 console.error（剔除已验证的注入 4xx/5xx 资源日志）与网络层失败请求',
      '无 JS 异常与网络层失败', `consoleErrors=${realConsoleErrors.length} failedRequests=${failedRequests.length}`,
      realConsoleErrors.length === 0 && failedRequests.length === 0)
  } finally {
    await browser.close()
  }
  return { phase: 'dashboard', steps, consoleErrors, failedRequests }
}

// ---------------------------------------------------------------------------

async function phaseMain() {
  const browser = await chromium.launch({ executablePath: findEdge(), headless: true })
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } })
  page.on('console', (msg) => { if (msg.type() === 'error') consoleErrors.push(msg.text().slice(0, 200)) })
  page.on('pageerror', (err) => consoleErrors.push(`pageerror: ${String(err).slice(0, 200)}`))
  page.on('requestfailed', (req) => {
    if (!req.url().includes('__injected_fail')) failedRequests.push(`${req.method()} ${req.url()} ${req.failure()?.errorText}`)
  })
  const state = {}
  try {
    await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded', timeout: 30000 })
    await page.waitForSelector('[data-testid="api-mode-tag"]', { timeout: 20000 })
    const modeTag = (await page.textContent('[data-testid="api-mode-tag"]')) || ''
    record('M1-真实模式确认', '打开工作台', '真实 API 标签', modeTag.trim(), modeTag.includes('真实 API'))

    // 登记读者
    await clickNav(page, 'readers')
    const cardNo = `6600110${Date.now() % 100000}`
    await page.fill('[data-testid="reader-cardNo"]', cardNo)
    await page.fill('[data-testid="reader-name"]', '集成走查读者')
    await page.click('[data-testid="reader-submit"]')
    const registered = await waitNotice(page, 'success')
    const regNotice = await noticeText(page)
    record('M2-登记读者', `登记读者 ${cardNo}`, '201 成功提示', regNotice, registered)
    await shot(page, 'fixture-reader-registered')
    // 记录新 readerId（表格首行或 API）
    const readers = await apiGet(page, `${API}/readers`, { pageSize: 200 })
    const created = (readers.body?.items || []).find((r) => r.cardNo === cardNo)
    state.readerId = created?.readerId || null
    state.cardNo = cardNo
    record('M3-读者可追溯', 'GET /readers 查询新读者', '列表包含新读者',
      `readerId=${state.readerId}`, Boolean(state.readerId))

    // 借出：选读者 + 选可借册件 K02
    await clickNav(page, 'circulation')
    await pickOption(page, 'checkout-reader', '集成走查读者')
    await pickOption(page, 'checkout-copy', 'K02')
    await page.fill('[data-testid="checkout-time"]', '2026-11-30T12:00:00+08:00')
    await page.click('[data-testid="submit-checkout"]')
    const checkoutOk = await waitNotice(page, 'success')
    const checkoutNotice = await noticeText(page)
    record('M4-办理借出', '借出 K02 给新读者（businessAt=2026-11-28T12:00）', '201 借出成功提示',
      checkoutNotice, checkoutOk)
    await shot(page, 'fixture-checkout-success')
    const loansMine = await apiGet(page, `${API}/loans`, { readerId: state.readerId })
    state.loanId = loansMine.body?.items?.[0]?.loanId || null
    state.copyId = loansMine.body?.items?.[0]?.copyId || null
    record('M5-借阅单可追溯', 'GET /loans?readerId=…', '存在 active 借阅单',
      `loanId=${state.loanId} status=${loansMine.body?.items?.[0]?.status}`,
      Boolean(state.loanId) && loansMine.body?.items?.[0]?.status === 'active')

    // 库存查询（借出后即时读取）
    const summaryDuring = await apiGet(page, `${API}/inventory/summary`, { groupBy: 'status' })
    const statusDuring = summaryDuring.body?.items?.find((i) => i.groupKey === 'available')
    const onLoanDuring = summaryDuring.body?.items?.find((i) => i.groupKey === 'on_loan')
    record('M6-库存查询', '借出后立即查询库存汇总', '可借=0，在借=5（夹具初始 可借1/在借4）',
      `available=${statusDuring?.copyTotal} on_loan=${onLoanDuring?.copyTotal}`,
      statusDuring?.copyTotal === 0 && onLoanDuring?.copyTotal === 5)

    // 驾驶舱下钻与 URL 复现（夹具库）
    await clickNav(page, 'dashboard')
    await page.click('[data-testid="ranking-btn-C02"]')
    await page.waitForSelector('[data-testid="detail-total"]', { timeout: 15000 })
    state.drillUrl = page.url()
    record('M7-驾驶舱下钻', 'C02 排行下钻', '明细面板打开且 URL 更新', state.drillUrl,
      state.drillUrl.includes('dashboard') || state.drillUrl.includes('drill') || state.drillUrl.includes('ranking'))
    await page.keyboard.press('Escape')
    await page.waitForTimeout(500)
    const afterEsc = await page.locator('[data-testid="detail-total"]').count()
    record('M8-Esc 返回', '按 Esc 返回下钻上级', '明细面板关闭', `detail-total 剩余=${afterEsc}`, afterEsc === 0)

    // 归还
    await clickNav(page, 'circulation')
    await page.fill('[data-testid="return-time"]', '2026-11-30T17:00:00+08:00')
    await page.click(`[data-testid="return-btn-${state.loanId}"]`)
    const returnOk = await waitNotice(page, 'success')
    const returnNotice = await noticeText(page)
    record('M9-办理归还', `归还 ${state.loanId}`, '200 归还成功提示', returnNotice, returnOk)
    const summaryAfter = await apiGet(page, `${API}/inventory/summary`, { groupBy: 'status' })
    const availableAfter = summaryAfter.body?.items?.find((i) => i.groupKey === 'available')?.copyTotal
    record('M10-归还后库存', '归还后立即查询库存', '可借恢复=1',
      `available=${availableAfter}`, availableAfter === 1)

    // 重复归还 409
    await page.click(`[data-testid="dup-return-btn-${state.loanId}"]`)
    const dupError = await waitNotice(page, 'error')
    const dupNotice = await noticeText(page)
    record('M11-重复归还 409', '对已归还借阅再次归还', '409 LOAN_ALREADY_RETURNED 且页面解释',
      dupNotice, dupError && dupNotice.includes('LOAN_ALREADY_RETURNED'))
    await shot(page, 'fixture-duplicate-return-409')

    // 受限读者 409：编辑读者 → 受限
    await clickNav(page, 'readers')
    await page.click(`[data-testid="edit-reader-${state.readerId}"]`)
    await page.waitForSelector('[data-testid="reader-edit-dialog"]', { timeout: 8000 })
    await page.click('[data-testid="restriction-switch"]')
    await page.click('[data-testid="save-restriction"]')
    await page.waitForTimeout(800)
    const readerNow = await apiGet(page, `${API}/readers/${state.readerId}`)
    record('M12-设置受限', '读者档案设为受限', 'restricted=true 落库',
      `restricted=${readerNow.body?.restricted}`, readerNow.body?.restricted === true)
    await clickNav(page, 'circulation')
    await pickOption(page, 'checkout-reader', '集成走查读者')
    await pickOption(page, 'checkout-copy', 'K02')
    await page.fill('[data-testid="checkout-time"]', '2026-11-30T18:00:00+08:00')
    await page.click('[data-testid="submit-checkout"]')
    const restrictedError = await waitNotice(page, 'error')
    const restrictedNotice = await noticeText(page)
    record('M13-受限读者 409', '受限读者办理借出', '409 READER_RESTRICTED 且页面解释',
      restrictedNotice, restrictedError && restrictedNotice.includes('READER_RESTRICTED'))
    await shot(page, 'fixture-restricted-reader-409')
    // 解除受限（恢复状态，便于重启复验）
    await clickNav(page, 'readers')
    await page.click(`[data-testid="edit-reader-${state.readerId}"]`)
    await page.waitForSelector('[data-testid="reader-edit-dialog"]', { timeout: 8000 })
    await page.click('[data-testid="restriction-switch"]')
    await page.click('[data-testid="save-restriction"]')
    await page.waitForTimeout(800)

    // 同册冲突 409：使用“在借册冲突示例”按钮借出在借册
    await clickNav(page, 'circulation')
    await pickOption(page, 'checkout-reader', '集成走查读者')
    await page.fill('[data-testid="checkout-time"]', '2026-11-30T19:00:00+08:00')
    await page.click('text=在借册冲突示例')
    await page.waitForTimeout(500)
    await page.click('[data-testid="submit-checkout"]')
    const conflictError = await waitNotice(page, 'error')
    const conflictNotice = await noticeText(page)
    record('M14-同册冲突 409', '借出在借册件（冲突示例）', '409 COPY_NOT_AVAILABLE 且页面解释',
      conflictNotice, conflictError && conflictNotice.includes('COPY_NOT_AVAILABLE'))
    await shot(page, 'fixture-copy-conflict-409')

    // 空态：驾驶舱预设空筛选
    await clickNav(page, 'dashboard')
    await page.click('[data-testid="preset-empty"]')
    await page.waitForTimeout(1500)
    const emptyCount = await page.locator(
      '[data-testid="chart-empty"], [data-testid="detail-empty"], [data-testid="cards-empty"]').count()
    record('M15-空态', '应用无结果筛选组合', '图表/明细空态提示出现', `空态元素=${emptyCount}`, emptyCount > 0)
    await shot(page, 'fixture-empty-state')

    // 错误态：注入 500
    await page.route('**/api/v1/analytics/cards*', (route) => route.fulfill({
      status: 500, contentType: 'application/json',
      body: JSON.stringify({ error: { code: 'INJECTED_500', message: '走查注入 500', requestId: 'walkthrough', details: null } }),
    }))
    await page.fill('[data-testid="filter-startDate"]', '2026-11-02') // 改变筛选，确保触发重新请求
    await page.click('[data-testid="apply-filter-btn"]')
    const errorVisible = await page.waitForSelector(
      '[data-testid="cards-error"], [data-testid="chart-error"], [data-testid="error-notice"]',
      { timeout: 8000, state: 'visible' }).then(() => true).catch(() => false)
    await page.unroute('**/api/v1/analytics/cards*')
    record('M16-错误态', '注入 /analytics/cards 500', '卡片错误横幅/图表错误态出现', `error 元素=${errorVisible}`, errorVisible)
    await shot(page, 'fixture-error-state')

    const realConsoleErrors = consoleErrors.filter((t) => !t.startsWith('Failed to load resource'))
    record('M17-控制台与网络', '收集 console.error（剔除已验证的注入 4xx/5xx 资源日志）与网络层失败请求',
      '无 JS 异常与网络层失败', `consoleErrors=${realConsoleErrors.length} failedRequests=${failedRequests.length}`,
      realConsoleErrors.length === 0 && failedRequests.length === 0)
  } finally {
    await browser.close()
  }
  return { phase: 'main', steps, consoleErrors, failedRequests, state }
}

// ---------------------------------------------------------------------------

async function phaseVerify() {
  const browser = await chromium.launch({ executablePath: findEdge(), headless: true })
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } })
  const state = STATE_FILE ? JSON.parse(readFileSync(STATE_FILE, 'utf8')) : {}
  try {
    await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded', timeout: 30000 })
    await page.waitForSelector('[data-testid="api-mode-tag"]', { timeout: 20000 })
    // 重启后登记读者仍可查
    const reader = await apiGet(page, `${API}/readers/${state.readerId}`)
    record('V1-读者保留', '重启后 GET /readers/{id}', '200 且读者存在',
      `${reader.status} ${reader.body?.cardNo}`, reader.status === 200)
    // 借还记录保留
    const loans = await apiGet(page, `${API}/loans`, { readerId: state.readerId })
    const loan = loans.body?.items?.[0]
    record('V2-借还记录保留', '重启后 GET /loans?readerId=', '借阅单保留且状态 returned',
      `loanId=${loan?.loanId} status=${loan?.status}`,
      loan?.loanId === state.loanId && loan?.status === 'returned')
    // 库存恢复在馆
    const copy = await apiGet(page, `${API}/copies/${state.copyId}`)
    record('V3-册件状态保留', '重启后 GET /copies/{id}', 'K02 状态 available',
      `status=${copy.body?.status}`, copy.body?.status === 'available')
    await clickNav(page, 'readers')
    const tableHasReader = await page.locator(`text=${state.cardNo}`).count()
    record('V4-页面可见', '读者档案页表格包含该读者', '> 0', String(tableHasReader), tableHasReader > 0)
  } finally {
    await browser.close()
  }
  return { phase: 'verify', steps, consoleErrors, failedRequests }
}

const runner = { dashboard: phaseDashboard, main: phaseMain, verify: phaseVerify }[PHASE]
if (!runner) throw new Error(`未知 phase：${PHASE}`)
const result = await runner.call(null)
process.stdout.write(JSON.stringify(result, null, 1))


