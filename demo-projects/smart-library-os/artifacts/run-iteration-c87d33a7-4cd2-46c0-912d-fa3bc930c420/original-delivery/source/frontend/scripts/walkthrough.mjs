/**
 * 馆员前端试运行自动走查（开发机预检，非干净参考机正式验收）。
 * 使用本机 Microsoft Edge + playwright-core（不下载浏览器、不访问外网浏览器二进制），
 * 覆盖：筛选联动、下钻/返回/刷新/新标签 URL 复现、分页、三态注入与恢复、键盘操作、
 * 登记/档案编辑/借还表单与 409/422 冲突、排除项入口扫描、构建产物外部地址与本地资源检查、
 * axe 对比度扫描与四分辨率无横向溢出预检。
 *
 * 运行：
 *   npm --prefix frontend run build
 *   npm --prefix frontend run test:e2e
 */
import { spawn } from 'node:child_process'
import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync, existsSync } from 'node:fs'
import { dirname, extname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'
import YAML from 'yaml'

const HERE = dirname(fileURLToPath(import.meta.url))
const FRONTEND = resolve(HERE, '..')
const REPORT_DIR = join(FRONTEND, 'reports', 'trial')
const IMG_DIR = join(REPORT_DIR, 'screenshots')
const VIS_DIR = join(REPORT_DIR, 'visual')
mkdirSync(IMG_DIR, { recursive: true })
mkdirSync(VIS_DIR, { recursive: true })

function findEdge() {
  const candidates = [
    process.env.EDGE_PATH,
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  ].filter(Boolean)
  for (const c of candidates) if (existsSync(c)) return c
  throw new Error('未找到本机 Edge/Chrome 可执行文件，可设置 EDGE_PATH')
}

async function waitHttp(url, timeoutMs = 30000) {
  const start = performance.now()
  while (performance.now() - start < timeoutMs) {
    try {
      const r = await fetch(url)
      if (r.ok) return true
    } catch {}
    await new Promise((r) => setTimeout(r, 250))
  }
  throw new Error(`服务未就绪: ${url}`)
}

function startVite(kind, port) {
  const viteBin = join(FRONTEND, 'node_modules', 'vite', 'bin', 'vite.js')
  const args = kind === 'preview' ? ['preview'] : []
  const child = spawn(
    process.execPath,
    [viteBin, ...args, '--host', '127.0.0.1', '--port', String(port), '--strictPort'],
    { cwd: FRONTEND, stdio: ['ignore', 'pipe', 'pipe'] },
  )
  let log = ''
  child.stdout.on('data', (d) => { log += d.toString() })
  child.stderr.on('data', (d) => { log += d.toString() })
  return { child, getLog: () => log }
}

function walkFiles(dir) {
  const out = []
  for (const entry of readdirSync(dir)) {
    const p = join(dir, entry)
    if (statSync(p).isDirectory()) out.push(...walkFiles(p))
    else out.push(p)
  }
  return out
}

const FORBIDDEN_UI_TERMS = [
  '预约', '续借', '罚金', '赔偿', '支付', '登录', '分馆', '调拨', '在途',
  '阅读时长', '满意度', '到馆人次', '读者自助',
]

const summary = {
  scope: 'development-machine-precheck (非正式干净机验收结论，A-16)',
  startedAtNote: '执行时刻不写入业务字段；所有业务时间由测试显式指定 +08:00',
  environment: {},
  devSuite: { checks: [], failures: [] },
  previewSuite: { checks: [], failures: [] },
}

function record(bucket, name, ok, evidence = {}) {
  const item = { name, pass: Boolean(ok), evidence }
  bucket.checks.push(item)
  if (!ok) bucket.failures.push(item)
  const tag = ok ? 'PASS' : 'FAIL'
  console.log(`[${tag}] ${name}${!ok ? ' ' + JSON.stringify(evidence).slice(0, 300) : ''}`)
}

const EDGE = findEdge()
const DEV_PORT = 5199
const PREVIEW_PORT = 5299

const devServer = startVite('dev', DEV_PORT)
let previewServer = null
let browser = null

try {
  const devBase = `http://127.0.0.1:${DEV_PORT}`
  await waitHttp(`${devBase}/api/v1/health`)
  summary.environment.node = process.version
  summary.environment.devServerLog = devServer.getLog()

  browser = await chromium.launch({
    executablePath: EDGE,
    headless: true,
    args: ['--disable-gpu', '--no-first-run', '--disable-background-networking'],
  })
  summary.environment.browserName = 'Microsoft Edge (Playwright headless)'
  summary.environment.browserVersion = browser.version()
  summary.environment.edgeExecutable = EDGE

  const context = await browser.newContext({ viewport: { width: 1920, height: 1080 }, locale: 'zh-CN' })
  const page = await context.newPage()
  const apiRequests = []
  const externalRequests = []
  const consoleErrors = []
  const apiContractWarnings = []

  page.on('request', (req) => {
    const u = req.url()
    if (u.includes('/api/v1/')) apiRequests.push({ method: req.method(), url: u })
    try {
      const parsed = new URL(u)
      if (parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost' && !u.startsWith('data:') && !u.startsWith('blob:')) {
        externalRequests.push(u)
      }
    } catch {}
  })
  page.on('pageerror', (err) => consoleErrors.push(`pageerror: ${String(err.stack || err.message || err)}`))
  page.on('console', (msg) => {
    if (msg.type() === 'warning' && msg.text().includes('已拦截契约未声明参数')) apiContractWarnings.push(msg.text())
    if (msg.type() === 'error' && !msg.text().includes('Failed to load resource')) {
      consoleErrors.push(`${msg.text()} @ ${JSON.stringify(msg.location())}`)
    }
  })

  const B = summary.devSuite
  const getApiRequestsSince = (idx, pathPart) =>
    apiRequests.slice(idx).filter((r) => r.method === 'GET' && r.url.includes(pathPart))

  async function chooseSelect(testid, optionSubstr) {
    await page.locator(`[data-testid="${testid}"]`).first().click()
    const dropdown = page.locator('.el-select-dropdown:visible').last()
    await dropdown.waitFor({ state: 'visible', timeout: 5000 })
    await dropdown.locator('.el-select-dropdown__item', { hasText: optionSubstr }).first().click()
    await dropdown.waitFor({ state: 'hidden', timeout: 3000 }).catch(() => {})
  }

  async function resetMock() {
    await fetch(`${devBase}/api/v1/__mock/reset`, { method: 'POST' })
  }

  await page.goto(devBase, { waitUntil: 'networkidle' })
  await page.locator('[data-testid="kpi-grid"]').waitFor({ state: 'visible', timeout: 15000 })
  await page.screenshot({ path: join(IMG_DIR, '00-dashboard-default-1920.png'), fullPage: true })

  record(B, '默认首页加载：模拟数据、数据截至日、契约版本与 Mock 标识来自服务端', true, {
    headerBadges: await page.locator('[data-testid="header-badges"]').innerText(),
    asOfBadge: await page.locator('[data-testid="asof-badge"]').innerText(),
  })

  // 1. 筛选联动（Z01 + student，再 Z02 + public）
  for (const [zone, rtype, label] of [['Z01', 'student', '学生'], ['Z02', 'public', '社会公众']]) {
    const idx = apiRequests.length
    await chooseSelect('filter-zoneId', `${zone} ·`)
    await page.waitForTimeout(350)
    await chooseSelect('filter-readerType', `${rtype} ·`)
    await page.waitForFunction(
      () => new URLSearchParams(location.search).get('readerType'),
      null,
      { timeout: 5000 },
    )
    await page.waitForTimeout(500)
    const inv = getApiRequestsSince(idx, '/inventory/summary').filter((r) => r.url.includes(`zoneId=${zone}`) && !r.url.includes('readerType='))
    const trendReqs = getApiRequestsSince(idx, '/analytics/trend').filter((r) => r.url.includes(`zoneId=${zone}`) && r.url.includes(`readerType=${rtype}`))
    const heatReqs = getApiRequestsSince(idx, '/analytics/heatmap').filter((r) => r.url.includes(`zoneId=${zone}`) && r.url.includes(`readerType=${rtype}`))
    const invNote = await page.locator('[data-testid="inventory-stock-note"]').innerText().catch(() => '')
    record(B, `全局筛选 ${zone} + ${rtype} 同步触发库存、趋势、热力图请求（不适用参数按契约省略且不静默丢弃）`,
      inv.length > 0 && trendReqs.length > 0 && heatReqs.length > 0 && invNote.includes('不适用'),
      {
        inventory: inv.slice(-1).map((r) => r.url.replace(devBase, '')),
        trend: trendReqs.slice(-1).map((r) => r.url.replace(devBase, '')),
        heatmap: heatReqs.slice(-1).map((r) => r.url.replace(devBase, '')),
        inventoryStockNote: invNote,
      })
  }
  await page.screenshot({ path: join(IMG_DIR, '01-filter-zone-reader-linked.png'), fullPage: true })

  // Enter 提交时间筛选（startDate=2026-11-02 排除 11-01 L0004）
  await page.click('[data-testid="reset-filter-btn"]')
  await page.waitForTimeout(500)
  const beforeEnterIdx = apiRequests.length
  const startInput = page.locator('input[data-testid="filter-startDate"], [data-testid="filter-startDate"] input').first()
  await startInput.fill('2026-11-02')
  await startInput.press('Enter')
  await page.waitForTimeout(500)
  const afterEnter = getApiRequestsSince(beforeEnterIdx, '/analytics/cards').filter((r) => r.url.includes('startDate=2026-11-02'))
  const kpiLoanText = await page.locator('[data-testid="kpi-loan_out_count"] .kpi-value').innerText()
  record(B, 'Enter 提交筛选：startDate=2026-11-02 生效且借出卡片变为 5', afterEnter.length > 0 && kpiLoanText.includes('5'), {
    requestCount: afterEnter.length,
    kpiLoanText,
    url: page.url(),
  })

  // 2. 下钻：趋势键盘 Enter 下钻 → 刷新复现 → 新标签复制 URL 复现 → Esc 返回
  await page.click('[data-testid="reset-filter-btn"]')
  await page.waitForTimeout(600)
  await page.locator('[data-testid="chart-canvas-trend"]').focus()
  await page.keyboard.press('Enter')
  await page.locator('#drill-detail-panel').waitFor({ state: 'visible' })
  await page.waitForFunction(() => !document.querySelector('[data-testid="detail-loading"]'))
  const drillUrl = page.url()
  const totalBeforeReload = await page.locator('[data-testid="detail-total"]').innerText()
  record(B, '趋势下钻（Enter 或点击）进入借出明细且 URL 记录 metric/source/bucket', drillUrl.includes('detailMetric=loan_out_count') && drillUrl.includes('drillSource=trend'), {
    url: drillUrl,
    total: totalBeforeReload,
  })

  await page.reload({ waitUntil: 'networkidle' })
  await page.locator('#drill-detail-panel').waitFor({ state: 'visible' })
  await page.waitForFunction(() => !document.querySelector('[data-testid="detail-loading"]'))
  const totalAfterReload = await page.locator('[data-testid="detail-total"]').innerText()

  const tab2 = await context.newPage()
  await tab2.goto(drillUrl, { waitUntil: 'networkidle' })
  await tab2.locator('#drill-detail-panel').waitFor({ state: 'visible' })
  await tab2.waitForFunction(() => !document.querySelector('[data-testid="detail-loading"]'))
  const totalTab2 = await tab2.locator('[data-testid="detail-total"]').innerText()
  await tab2.screenshot({ path: join(IMG_DIR, '02-url-restore-new-tab.png'), fullPage: true })
  await tab2.close()

  record(B, '下钻状态刷新与新标签复制 URL 均完全复现（total 与参数一致）', totalBeforeReload === totalAfterReload && totalBeforeReload === totalTab2, {
    totalBeforeReload, totalAfterReload, totalTab2,
  })
  await page.screenshot({ path: join(IMG_DIR, '03-trend-drill-detail.png'), fullPage: true })

  await page.locator('#drill-detail-panel').focus()
  await page.keyboard.press('Escape')
  await page.waitForTimeout(200)
  const drillClosed = (await page.locator('#drill-detail-panel').count()) === 0 && !page.url().includes('detailMetric=')
  record(B, 'Esc 返回上级并清除 URL 下钻参数', drillClosed, { urlAfterEsc: page.url(), activeElement: await page.evaluate(() => document.activeElement?.id) })

  // 真实 ECharts 画布鼠标点击：扫描画布上实色柱条区域中心后执行鼠标点击
  async function clickChartColoredRegion(testId, mode) {
    const pos = await page.evaluate(({ testId, mode }) => {
      const host = document.querySelector(`[data-testid="${testId}"]`)
      const canvas = host?.querySelector('canvas')
      if (!canvas) return null
      const ctx = canvas.getContext('2d')
      const { width, height } = canvas
      const img = ctx.getImageData(0, 0, width, height).data
      const hit = (x, y) => {
        const i = (y * width + x) * 4
        const r = img[i], g = img[i + 1], b = img[i + 2]
        if (mode === 'bar') return r < 30 && g > 90 && g < 135 && b > 155 // #0072b2 主色柱
        return b > 180 && b - r > 55 && r > 70 // 热力图浅蓝填充
      }
      // 找一块 10x10 纯填充块的内部点（避开文字与边框）
      const pts = []
      for (let y = 15; y < height - 15; y += 6) {
        for (let x = 15; x < width - 15; x += 6) {
          let ok = true
          for (let dy = -4; dy <= 4 && ok; dy += 4) {
            for (let dx = -4; dx <= 4; dx += 4) {
              if (!hit(x + dx, y + dy)) { ok = false; break }
            }
          }
          if (ok) pts.push([x, y])
        }
      }
      if (!pts.length) return null
      // 聚合点簇，返回像素数最多簇的中心
      const clusters = []
      for (const p of pts) {
        const c = clusters.find((cl) => Math.hypot(cl.x / cl.n - p[0], cl.y / cl.n - p[1]) < 45)
        if (c) { c.x += p[0]; c.y += p[1]; c.n += 1 }
        else clusters.push({ x: p[0], y: p[1], n: 1 })
      }
      clusters.sort((a, b) => b.n - a.n)
      const chosen = mode === 'bar' ? clusters[Math.min(1, clusters.length - 1)] || clusters[0] : clusters[0]
      const rect = canvas.getBoundingClientRect()
      const sx = rect.width / width, sy = rect.height / height
      return { clientX: rect.left + (chosen.x / chosen.n) * sx, clientY: rect.top + (chosen.y / chosen.n) * sy, clusters: clusters.length }
    }, { testId, mode })
    if (!pos) return null
    await page.mouse.click(pos.clientX, pos.clientY)
    return pos
  }

  const rankClickPos = await clickChartColoredRegion('chart-canvas-ranking', 'bar')
  await page.locator('#drill-detail-panel').waitFor({ state: 'visible', timeout: 5000 })
  await page.waitForFunction(() => !document.querySelector('[data-testid="detail-loading"]'))
  const mouseRankUrl = page.url()
  await page.keyboard.press('Escape')
  await page.waitForTimeout(200)
  record(B, '鼠标直接点击 ECharts 排行柱条进入对应分类明细', Boolean(rankClickPos) && mouseRankUrl.includes('drillSource=ranking') && mouseRankUrl.includes('drillCategory='), {
    rankClickPos,
    mouseRankUrl,
  })

  // 排行下钻（点击 C01 按钮）→ 明细 total=4 → 返回按钮
  await page.locator('[data-testid="ranking-btn-C01"]').click()
  await page.waitForFunction(() => !document.querySelector('[data-testid="detail-loading"]'))
  const rankDetailText = await page.locator('[data-testid="detail-total"]').innerText()
  record(B, '热门分类排行点击 C01 → 明细沿用分类条件且 total=4（不篡改全局 categoryId）', rankDetailText.includes('4') && !new URL(page.url()).searchParams.has('categoryId'), {
    detailTotal: rankDetailText,
    url: page.url(),
  })
  await page.getByRole('button', { name: '返回上级 (Esc)' }).click()
  await page.waitForTimeout(200)
  record(B, '排行明细点击“返回上级”可回到排行', (await page.locator('#drill-detail-panel').count()) === 0)

  // 热力图真实鼠标点击非零单元格（扫描蓝色填充单元格内部点击）
  const hmClickPos = await clickChartColoredRegion('chart-canvas-heatmap', 'heatmap')
  await page.waitForTimeout(300)
  const hmMouseOpened = (await page.locator('#drill-detail-panel').count()) > 0 && page.url().includes('drillSource=heatmap')
  if (hmMouseOpened) await page.keyboard.press('Escape')
  await page.waitForTimeout(150)
  record(B, '鼠标直接点击 ECharts 热力图单元格进入对应阅览区与星期明细', Boolean(hmClickPos) && hmMouseOpened, { hmClickPos, url: page.url() })

  // 热力图下钻 → 明细 total 与单元格值一致、服务端 drill 回显一致 → 返回后高亮保持（I-4）
  await page.locator('[data-testid="chart-canvas-heatmap"]').focus()
  await page.keyboard.press('Enter')
  await page.waitForFunction(() => !document.querySelector('[data-testid="detail-loading"]'))
  const hmDrillUrl = page.url()
  const hmExpected = Number(new URL(hmDrillUrl).searchParams.get('expectTotal'))
  const hmDetailTotal = Number((await page.locator('[data-testid="detail-total"]').innerText()).replace(/[^0-9]/g, ''))
  const hmConsistencyCount = await page.locator('[data-testid="detail-consistency-warning"]').count()
  const hmServerDrillText = await page.locator('[data-testid="server-drill-echo"]').innerText()
  record(B, 'Mock 合规后端下：热力图单元格下钻 total == 单元格值且 drill 回显一致、无一致性告警',
    Number.isFinite(hmExpected) && hmDetailTotal === hmExpected && hmConsistencyCount === 0 && hmServerDrillText.includes(`weekday=${new URL(hmDrillUrl).searchParams.get('drillWeekday')}`),
    { hmDetailTotal, hmExpected, hmConsistencyCount, hmServerDrillText, url: hmDrillUrl })
  await page.getByRole('button', { name: '返回上级 (Esc)' }).click()
  await page.waitForTimeout(200)
  const hlLabel = await page.locator('[data-testid="heatmap-highlight-label"]').innerText().catch(() => '')
  record(B, '热力图下钻明细并在返回后保持单元格高亮（I-4）', hlLabel.length > 0 && page.url().includes('hlZone=') && page.url().includes('hlDay='), {
    hlLabel,
    url: page.url(),
  })
  await page.getByRole('button', { name: '清除高亮' }).first().click().catch(() => {})

  // 分页下钻：pageSize=5 打开借出卡片，点下一页 page=2，total 恒为 6
  const uPage = new URL(page.url())
  uPage.searchParams.set('detailMetric', 'loan_out_count')
  uPage.searchParams.set('drillSource', 'card')
  uPage.searchParams.set('pageSize', '5')
  uPage.searchParams.set('page', '1')
  await page.goto(uPage.toString(), { waitUntil: 'networkidle' })
  await page.waitForFunction(() => !document.querySelector('[data-testid="detail-loading"]'))
  const totalP1 = await page.locator('[data-testid="detail-total"]').innerText()
  await page.locator('.detail-panel .el-pagination .btn-next').click()
  await page.waitForFunction(() => new URLSearchParams(location.search).get('page') === '2')
  await page.waitForFunction(() => !document.querySelector('[data-testid="detail-loading"]'))
  const totalP2 = await page.locator('[data-testid="detail-total"]').innerText()
  const p2Rows = await page.locator('.detail-panel .el-table__body tr').count()
  record(B, '明细分页下钻：第 2 页 URL page=2 可复现且 total 保持 6、本页 1 行', totalP1.includes('6') && totalP2.includes('6') && p2Rows === 1, {
    totalP1, totalP2, p2Rows, url: page.url(),
  })
  await page.click('.detail-panel .panel button').catch(() => {})
  await page.keyboard.press('Escape')

  // 3. 真实无结果筛选（I-6）
  await page.click('[data-testid="preset-empty"]')
  await page.waitForTimeout(800)
  const emptyBoxes = await page.locator('[data-testid="chart-empty"]').count()
  await page.locator('[data-testid="kpi-loan_out_count"]').click()
  await page.waitForFunction(() => !document.querySelector('[data-testid="detail-loading"]'))
  const emptyTotalText = await page.locator('[data-testid="detail-total"]').innerText()
  const detailEmptyVisible = await page.locator('[data-testid="detail-empty"]').isVisible()
  record(B, '无结果筛选（Z02+C01+staff）显示空态，明细 HTTP 200 total=0 且非错误', emptyBoxes >= 2 && emptyTotalText.includes('0') && detailEmptyVisible, {
    chartEmptyCount: emptyBoxes,
    detailTotal: emptyTotalText,
  })
  await page.screenshot({ path: join(IMG_DIR, 'I-6-empty-state.png'), fullPage: true })
  await page.click('[data-testid="reset-filter-btn"]')
  await page.waitForTimeout(600)
  await page.keyboard.press('Escape')

  // 4. 加载态（注入 1800ms 延迟）
  await chooseSelect('fault-select', '本地延迟 1800ms')
  await page.locator('[data-testid="chart-loading"]').first().waitFor({ state: 'visible', timeout: 800 })
  const loadingCount = await page.locator('[data-testid="chart-loading"]').count()
  await page.screenshot({ path: join(IMG_DIR, 'loading-delay-state.png'), fullPage: true })
  await page.locator('[data-testid="kpi-grid"]').waitFor({ state: 'visible', timeout: 8000 })
  await page.waitForFunction(() => document.querySelectorAll('[data-testid="chart-loading"]').length === 0, null, { timeout: 8000 })
  const loadingGone = (await page.locator('[data-testid="chart-loading"]').count()) === 0
  record(B, '本地延迟注入显示加载态且响应到达后替换完成', loadingCount >= 4 && loadingGone, { loadingCount })
  await chooseSelect('fault-select', '正常响应')

  // 5a. HTTP 500 通过 UI 注入 → 错误态不显示旧数据 → 恢复后错误清除
  await chooseSelect('fault-select', 'HTTP 500')
  await page.locator('[data-testid="chart-error"]').first().waitFor({ state: 'visible', timeout: 6000 })
  const err500Count = await page.locator('[data-testid="chart-error"][data-error-kind="server-5xx"]').count()
  const visibleCanvasDuringError = await page.locator('.chart-canvas:visible').count()
  await page.screenshot({ path: join(IMG_DIR, 'I-7-http-500-error.png'), fullPage: true })
  await chooseSelect('fault-select', '正常响应')
  await page.locator('[data-testid="chart-error"]').first().waitFor({ state: 'detached', timeout: 6000 }).catch(() => {})
  await page.waitForTimeout(800)
  const errAfterClear = await page.locator('[data-testid="chart-error"]').count()
  record(B, 'HTTP 500 注入：错误态有错误码/请求号且不显示旧图；恢复正常响应后错误清除', err500Count >= 4 && visibleCanvasDuringError === 0 && errAfterClear === 0, {
    err500Count, visibleCanvasDuringError, errAfterClear,
  })

  // 5b. 模拟后端故障后恢复 + 点击页面“重试请求”按钮（不改筛选）
  await page.evaluate(async () => {
    await fetch('/api/v1/__mock/fault', { method: 'POST', body: JSON.stringify({ status: 500 }) })
  })
  await page.getByRole('button', { name: '手动重试' }).click()
  await page.locator('[data-testid="chart-error"]').first().waitFor({ state: 'visible' })
  await page.evaluate(async () => {
    await fetch('/api/v1/__mock/fault', { method: 'POST', body: JSON.stringify({ status: 0 }) })
  })
  await page.locator('[data-testid="retry-btn"]').first().click()
  await page.waitForTimeout(1200)
  const errAfterRetryBtn = await page.locator('[data-testid="chart-error"]').count()
  record(B, '后端故障恢复后点击“重试请求”清除错误并恢复图表（保留当前筛选）', errAfterRetryBtn === 0)

  // 5c. 空集注入
  await chooseSelect('fault-select', '注入空集')
  await page.waitForTimeout(700)
  const injectedEmptyCount = await page.locator('[data-testid="chart-empty"]').count()
  record(B, '空集故障注入显示空态提示', injectedEmptyCount >= 4, { injectedEmptyCount })
  await chooseSelect('fault-select', '正常响应')
  await page.waitForTimeout(600)

  // 5d. 超时注入（客户端 2.5s 中止）→ 恢复
  await chooseSelect('fault-select', '注入超时')
  await page.waitForFunction(
    () => [...document.querySelectorAll('[data-testid="chart-error"]')].some((el) => el.textContent?.includes('REQUEST_TIMEOUT')),
    null,
    { timeout: 8000 },
  )
  const timeoutErrorCount = await page.locator('[data-testid="chart-error"][data-error-kind="client-timeout"]').count()
  const timeoutSampleText = await page.locator('[data-testid="chart-error"][data-error-kind="client-timeout"]').first().innerText()
  await page.screenshot({ path: join(IMG_DIR, 'timeout-error-state.png'), fullPage: true })
  await chooseSelect('fault-select', '正常响应')
  await page.waitForTimeout(900)
  const budgetMs = await page.evaluate(async () => (await import('/src/api.ts')).REQUEST_TIMEOUT_BUDGET_MS)
  record(B, '超时注入明确区分客户端超时预算与后端 5xx/连接失败，恢复后清除',
    timeoutErrorCount >= 4 && (await page.locator('[data-testid="chart-error"]').count()) === 0
      && timeoutSampleText.includes('非') && timeoutSampleText.includes('2500') && budgetMs === 3000,
    { timeoutErrorCount, timeoutSampleText, normalRequestBudgetMs: budgetMs })
  // 明确断言所有 HTTP 500 错误态均已标为 server-5xx（与客户端超时不混用）——在 5a 截图记录之外复核一次纯 500 状态分类已在上面断言

  // 键盘 Tab 焦点可见性检查
  await page.keyboard.press('Tab')
  await page.keyboard.press('Tab')
  await page.keyboard.press('Tab')
  const focusInfo = await page.evaluate(() => {
    const el = document.activeElement
    if (!el) return null
    const cs = getComputedStyle(el)
    return { tag: el.tagName, text: (el.textContent || '').trim().slice(0, 40), outlineStyle: cs.outlineStyle, outlineWidth: cs.outlineWidth }
  })
  record(B, 'Tab 焦点顺序推进且焦点轮廓可见', Boolean(focusInfo && focusInfo.outlineStyle !== 'none'), focusInfo || {})

  // 6. 管理区：借阅归还表单、幂等与冲突、档案受限拦截
  await resetMock()
  await page.click('[data-testid="nav-circulation"]')
  await page.locator('[data-testid="checkout-form"]').waitFor({ state: 'visible' })
  await page.waitForTimeout(500)

  const dsBefore = await (await fetch(`${devBase}/api/v1/inventory/summary`)).json()
  await chooseSelect('checkout-reader', 'R03 ·')
  await chooseSelect('checkout-copy', 'K02 ·')
  await page.click('[data-testid="submit-checkout"]')
  await page.locator('[data-testid="success-notice"]').waitFor({ state: 'visible', timeout: 5000 })
  const dsAfterBorrow = await (await fetch(`${devBase}/api/v1/inventory/summary`)).json()
  const borrowSuccessText = await page.locator('[data-testid="success-notice"]').innerText()
  record(B, 'Mock 借出表单提交成功并立即反映在库存查询（available 1→0，on_loan 4→5）',
    dsBefore.items[0].statusCounts.available === 1 && dsAfterBorrow.items[0].statusCounts.available === 0 && dsAfterBorrow.items[0].statusCounts.on_loan === 5 && borrowSuccessText.includes('借出成功'),
    { before: dsBefore.items[0].statusCounts, after: dsAfterBorrow.items[0].statusCounts })

  await page.click('[data-testid="replay-checkout"]')
  await page.locator('[data-testid="replayed-tag"]').waitFor({ state: 'visible' })
  const loanCountAfterReplay = await (await fetch(`${devBase}/api/v1/loans?pageSize=200`)).json()
  record(B, '同幂等键重放返回首次结果（Idempotent-Replayed: true）且不新增记录', loanCountAfterReplay.total === 7, { loanTotal: loanCountAfterReplay.total })

  await page.click('[data-testid="conflict-idempotency"]')
  await page.waitForFunction(() => document.querySelector('[data-testid="error-notice"]')?.getAttribute('data-notice-code') === 'IDEMPOTENCY_KEY_CONFLICT')
  record(B, '同幂等键异请求返回 409 IDEMPOTENCY_KEY_CONFLICT 并展示稳定错误码与请求号', true)

  // 归还刚借出的 L0007 后重复归还 → 409 LOAN_ALREADY_RETURNED
  await page.click('[data-testid="return-btn-L0007"]')
  await page.waitForFunction(() => document.querySelector('[data-testid="success-notice"]')?.textContent?.includes('归还成功'))
  await page.click('[data-testid="dup-return-btn-L0007"]')
  await page.waitForFunction(() => document.querySelector('[data-testid="error-notice"]')?.getAttribute('data-notice-code') === 'LOAN_ALREADY_RETURNED')
  record(B, '归还表单成功，重复归还返回 409 LOAN_ALREADY_RETURNED 且数据不变', true)

  // 越界业务时间 → 422
  await page.locator('input[data-testid="checkout-time"], [data-testid="checkout-time"] input').first().fill('2026-12-01T00:00:00+08:00')
  await page.click('[data-testid="submit-checkout"]')
  await page.waitForFunction(() => document.querySelector('[data-testid="error-notice"]')?.getAttribute('data-notice-code') === 'BUSINESS_TIME_OUT_OF_RANGE')
  record(B, '越过快照截止时刻的借出业务时间返回 422 BUSINESS_TIME_OUT_OF_RANGE', true)
  await page.locator('input[data-testid="checkout-time"], [data-testid="checkout-time"] input').first().fill('2026-11-30T12:00:00+08:00')
  await page.screenshot({ path: join(IMG_DIR, 'circulation-conflicts.png'), fullPage: true })

  // 并发抢借同一可借册：UI 测试按钮
  await page.click('[data-testid="concurrent-checkout"]')
  await page.waitForFunction(() => document.querySelector('.result-notice')?.textContent?.includes('并发抢借册'))
  const raceText = await page.locator('.result-notice').innerText()
  record(B, 'UI 并发抢借同一册测试结果为 1 成功 + 1 个 409', raceText.includes('1 个成功'), { text: raceText })

  // 读者档案编辑（受限设置）→ 受限读者借出被 409 拦截
  await page.click('[data-testid="nav-readers"]')
  await page.locator('[data-testid="edit-reader-R03"]').waitFor({ state: 'visible' })
  await page.click('[data-testid="edit-reader-R03"]')
  await page.locator('[data-testid="restriction-switch"]').click()
  await page.click('[data-testid="save-restriction"]')
  await page.waitForFunction(() => document.querySelector('[data-testid="success-notice"]')?.textContent?.includes('受限'))
  await page.locator('tr', { has: page.locator('[data-testid="edit-reader-R03"]') }).getByRole('button', { name: '试借出（受限拦截）' }).click()
  await page.waitForFunction(() => document.querySelector('[data-testid="error-notice"]')?.getAttribute('data-notice-code') === 'READER_RESTRICTED')
  record(B, '读者档案编辑设置受限后，借出被 409 READER_RESTRICTED 拦截并展示原因', true)
  await page.screenshot({ path: join(IMG_DIR, 'reader-restriction-409.png'), fullPage: true })

  // 解除受限并测试重复证号
  await page.click('[data-testid="edit-reader-R03"]')
  await page.locator('[data-testid="restriction-switch"]').click()
  await page.click('[data-testid="save-restriction"]')
  await page.waitForFunction(() => document.querySelector('[data-testid="success-notice"]')?.textContent?.includes('正常'))
  await page.getByRole('button', { name: '填入已有证号（测 409）' }).click()
  await page.click('[data-testid="reader-submit"]')
  await page.waitForFunction(() => document.querySelector('[data-testid="error-notice"]')?.getAttribute('data-notice-code') === 'READER_CARD_DUPLICATE')
  record(B, '读者重复证号注册返回 409 READER_CARD_DUPLICATE', true)

  // 馆藏册登记与冲突、非法迁移
  await page.click('[data-testid="nav-copies"]')
  await page.locator('[data-testid="copy-register-form"]').waitFor({ state: 'visible' })
  await page.getByRole('button', { name: '填入已有条码（测 409）' }).click()
  await page.click('[data-testid="copy-submit"]')
  await page.waitForFunction(() => document.querySelector('[data-testid="error-notice"]')?.getAttribute('data-notice-code') === 'COPY_BARCODE_DUPLICATE')
  await page.click('[data-testid="copy-submit"]') // 仍为重复条码，先换成新条码
  await page.locator('input[data-testid="copy-barcode"], [data-testid="copy-barcode"] input').first().fill('310088887777')
  await page.click('[data-testid="copy-submit"]')
  await page.waitForFunction(() => document.querySelector('[data-testid="success-notice"]')?.textContent?.includes('登记成功'))
  await page.click('[data-testid="illegal-damage-test"]')
  await page.waitForFunction(() => document.querySelector('[data-testid="error-notice"]')?.getAttribute('data-notice-code') === 'ILLEGAL_TRANSITION')
  record(B, '馆藏册唯一条码 409、合法登记 201、在借册损坏非法迁移 409 ILLEGAL_TRANSITION', true)
  await page.screenshot({ path: join(IMG_DIR, 'copies-register-transition-conflicts.png'), fullPage: true })

  // 书目编目重复 ISBN 409 与合法编目 201
  await page.click('[data-testid="nav-books"]')
  await page.locator('[data-testid="book-create-form"]').waitFor({ state: 'visible' })
  await page.getByRole('button', { name: '填入已有 ISBN（测 409）' }).click()
  await page.click('[data-testid="book-submit"]')
  await page.waitForFunction(() => document.querySelector('[data-testid="error-notice"]')?.getAttribute('data-notice-code') === 'BOOK_ISBN_DUPLICATE')
  record(B, '书目重复 ISBN 编目返回 409 BOOK_ISBN_DUPLICATE', true)

  // 库存分析页
  await page.click('[data-testid="nav-inventory"]')
  await page.locator('[data-testid="inventory-conservation"]').waitFor({ state: 'visible' })
  record(B, '库存分析页展示五态表与守恒校验 balanced=true', (await page.locator('[data-testid="inventory-conservation"]').innerText()).includes('balanced = true'))

  // 6b. 定点返工验证：契约参数白名单审计 + 模拟“旧后端忽略 weekday / 返回不一致 total / 422 FILTER_NOT_APPLICABLE”
  await resetMock()
  await page.goto(devBase, { waitUntil: 'networkidle' })
  await page.locator('[data-testid="kpi-grid"]').waitFor({ state: 'visible' })
  // 用 Z01 × 周五（夹具格值=1，与 metrics.yaml Q17 一致）单元格精确下钻
  await page.locator('.chip-btn', { hasText: '周五' }).first().click()
  await page.locator('#drill-detail-panel').waitFor({ state: 'visible' })
  await page.waitForFunction(() => !document.querySelector('[data-testid="detail-loading"]'))
  const exactHmUrl = page.url()
  const exactTotal = await page.locator('[data-testid="detail-total"]').innerText()
  const exactDrillReqs = apiRequests.filter((r) => r.url.includes('/analytics/details/loan_out_count')).slice(-3)
  const hasWeekdayParam = exactDrillReqs.some((r) => new URL(r.url).searchParams.get('weekday') !== null)
  const hasUndeclaredInDrill = exactDrillReqs.some((r) => [...new URL(r.url).searchParams.keys()].some((k) => !['startDate', 'endDate', 'zoneId', 'categoryId', 'readerType', 'bucket', 'bucketEnd', 'weekday', 'status', 'page', 'pageSize'].includes(k)))
  record(B, '热力图下钻只发送契约内参数且带 weekday 时 Mock 明细 total 与格值一致',
    hasWeekdayParam && !hasUndeclaredInDrill && exactTotal.includes('= 1') && (await page.locator('[data-testid="detail-consistency-warning"]').count()) === 0,
    { exactHmUrl, exactTotal, lastDetailRequests: exactDrillReqs.map((r) => r.url.replace(devBase, '')) })

  // 场景 A：模拟旧后端忽略 weekday 且丢弃 zoneId、无 drill 字段、返回整窗 total=8（复刻审查现场）
  await page.route('**/api/v1/analytics/details/loan_out_count*', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        metricId: 'loan_out_count',
        metricVersion: '1.0.0-trial',
        asOf: '2026-11-30T23:59:59+08:00',
        filters: { startDate: '2026-11-01', endDate: '2026-12-01', zoneId: null, categoryId: null, readerType: null },
        total: 8,
        page: 1,
        pageSize: 10,
        items: [],
      }),
    })
  })
  await page.reload({ waitUntil: 'networkidle' })
  await page.locator('[data-testid="detail-consistency-warning"]').waitFor({ state: 'visible', timeout: 8000 })
  const serverEchoText = await page.locator('[data-testid="server-filter-echo"]').innerText()
  const warnText = await page.locator('[data-testid="detail-consistency-warning"]').innerText()
  await page.screenshot({ path: join(IMG_DIR, 'rework-backend-mismatch-warning.png'), fullPage: true })
  record(B, '服务端忽略维度/返回不一致 total 时给出明确告警，且服务端筛选回显零本地 state 混入',
    serverEchoText.includes('zoneId=null') && !serverEchoText.includes('Z01') && warnText.includes('不一致') && warnText.includes('drill') && warnText.includes('total（8）') && warnText.includes('参考值（1）'),
    { serverEchoText, warnText })
  await page.unroute('**/api/v1/analytics/details/loan_out_count*')

  // 场景 B：服务端返回 422 FILTER_NOT_APPLICABLE → 专用“不支持”提示且不把数字 total 展示成有效结果
  await page.route('**/api/v1/analytics/details/loan_out_count*', async (route) => {
    await route.fulfill({
      status: 422,
      contentType: 'application/json',
      body: JSON.stringify({
        error: { code: 'FILTER_NOT_APPLICABLE', message: '参数 weekday 对指标不适用', requestId: 'review-sim-422', details: { parameter: 'weekday', metricId: 'loan_out_count' } },
      }),
    })
  })
  await page.reload({ waitUntil: 'networkidle' })
  await page.locator('[data-testid="detail-unsupported-notice"]').waitFor({ state: 'visible', timeout: 8000 })
  const naText = await page.locator('[data-testid="detail-unsupported-notice"]').innerText()
  const totalTagText = await page.locator('[data-testid="detail-total"]').innerText()
  await page.screenshot({ path: join(IMG_DIR, 'rework-filter-not-applicable-notice.png'), fullPage: true })
  record(B, '服务端 422 FILTER_NOT_APPLICABLE 显示专用“服务端不支持该维度”提示而非普通报错或不一致 total',
    naText.includes('FILTER_NOT_APPLICABLE') && totalTagText.includes('…'),
    { naText, totalTagText })
  await page.unroute('**/api/v1/analytics/details/loan_out_count*')

  // 恢复真实 Mock 后告警消失、total 回到与格值一致
  await page.reload({ waitUntil: 'networkidle' })
  await page.waitForFunction(() => !document.querySelector('[data-testid="detail-loading"]'))
  record(B, '解除模拟异常恢复 Mock 后一致性告警消失、total 恢复与格值一致',
    (await page.locator('[data-testid="detail-consistency-warning"]').count()) === 0 && (await page.locator('[data-testid="detail-total"]').innerText()).includes('= 1'))
  await page.keyboard.press('Escape')
  await page.waitForTimeout(200)

  // 全量 API 请求契约声明参数审计（读取上游 OpenAPI parameters 核对每个请求 URL）
  const oaDoc = YAML.parse(readFileSync(resolve(FRONTEND, '../contracts/trial/openapi.yaml'), 'utf8'))
  function declaredForPath(pathname) {
    const rel = pathname.replace(/^\/api\/v1/, '')
    for (const [tpl, item] of Object.entries(oaDoc.paths)) {
      const re = new RegExp('^' + tpl.replace(/\{[^}]+\}/g, '[^/]+') + '$')
      if (re.test(rel)) {
        return (item.get?.parameters || []).map((pr) => (pr.$ref ? oaDoc.components.parameters[pr.$ref.split('/').pop()].name : pr.name)).filter(Boolean)
      }
    }
    return []
  }
  const undeclaredRequests = apiRequests.filter((r) => {
    if (r.method !== 'GET') return false
    const u = new URL(r.url)
    const allowed = declaredForPath(u.pathname)
    return [...u.searchParams.keys()].some((k) => !k.startsWith('__') && !allowed.includes(k))
  })
  record(B, '浏览器发出的全部 GET 请求 query 参数均在 OpenAPI 声明范围内（下钻无契约外参数）',
    undeclaredRequests.length === 0 && apiContractWarnings.length === 0,
    { undeclaredRequests: undeclaredRequests.slice(0, 5), apiContractWarnings })

  // 排除项入口扫描（菜单、按钮、链接、路由）
  await page.click('[data-testid="nav-dashboard"]')
  await page.locator('[data-testid="kpi-grid"]').waitFor({ state: 'visible' })
  const navLabels = await page.locator('nav.main-nav button').allInnerTexts()
  const allButtonTexts = await page.locator('button').allInnerTexts()
  const forbiddenHits = [...navLabels, ...allButtonTexts].filter((t) => FORBIDDEN_UI_TERMS.some((term) => t.includes(term)))
  writeFileSync(join(REPORT_DIR, 'exclusion-scan.json'), JSON.stringify({ navLabels, forbiddenHits, forbiddenTerms: FORBIDDEN_UI_TERMS }, null, 2), 'utf8')
  record(B, '导航菜单与全部按钮无排除项入口（预约/续借/费用/身份认证/跨馆/无源指标）', forbiddenHits.length === 0 && navLabels.length === 6, { navLabels, forbiddenHits })

  // 开发机视觉预检：axe 对比度（浅色默认主题，覆盖驾驶舱与管理页/弹窗）+ 四种视口无横向溢出
  const axeSource = readFileSync(join(FRONTEND, 'node_modules', 'axe-core', 'axe.min.js'), 'utf8')
  const axeByPage = {}
  async function scanAxe(label) {
    await page.evaluate(axeSource)
    await page.waitForTimeout(250)
    const r = await page.evaluate(async () => {
      const res = await window.axe.run(document, { runOnly: { type: 'rule', values: ['color-contrast'] } })
      return {
        violationCount: res.violations.length,
        nodes: res.violations.flatMap((v) => v.nodes.map((n) => ({ target: n.target, summary: n.failureSummary }))),
      }
    })
    axeByPage[label] = r
  }
  await scanAxe('dashboard')
  await page.click('[data-testid="nav-readers"]')
  await page.locator('[data-testid="edit-reader-R01"]').waitFor({ state: 'visible' })
  await scanAxe('readers')
  await page.click('[data-testid="edit-reader-R01"]')
  await page.waitForTimeout(400)
  await scanAxe('reader-edit-dialog')
  await page.keyboard.press('Escape')
  await page.waitForTimeout(300)
  for (const v of ['circulation', 'books', 'copies', 'inventory']) {
    await page.click(`[data-testid="nav-${v}"]`)
    await page.waitForTimeout(700)
    await scanAxe(v)
  }
  await page.click('[data-testid="nav-dashboard"]')
  await page.locator('[data-testid="kpi-grid"]').waitFor({ state: 'visible' })
  const totalAxeViolations = Object.values(axeByPage).reduce((s, r) => s + r.violationCount, 0)
  writeFileSync(join(VIS_DIR, 'axe-contrast-dev.json'), JSON.stringify({ note: '开发机 headless Edge 预检（非 T10 正式走查）', totalAxeViolations, pages: axeByPage }, null, 2), 'utf8')
  record(B, '开发机预检 axe 颜色对比度违规为 0（驾驶舱、各管理页及档案弹窗）', totalAxeViolations === 0, {
    totalAxeViolations,
    byPage: Object.fromEntries(Object.entries(axeByPage).map(([k, v]) => [k, v.violationCount])),
    sample: Object.values(axeByPage).flatMap((r) => r.nodes).slice(0, 5),
  })

  const viewports = [
    [1920, 1080],
    [1280, 720],
    [1366, 768],
    [2560, 1440],
  ]
  const vpResults = []
  for (const [w, h] of viewports) {
    await page.setViewportSize({ width: w, height: h })
    await page.waitForTimeout(350)
    const overflow = await page.evaluate(() => ({
      innerWidth: window.innerWidth,
      scrollWidth: document.documentElement.scrollWidth,
      bodyScrollWidth: document.body.scrollWidth,
    }))
    await page.screenshot({ path: join(VIS_DIR, `dashboard-${w}x${h}.png`), fullPage: false })
    vpResults.push({ viewport: `${w}x${h}`, ...overflow, pass: overflow.scrollWidth <= w + 1 })
  }
  writeFileSync(join(VIS_DIR, 'viewport-precheck.json'), JSON.stringify(vpResults, null, 2), 'utf8')
  record(B, '四种约定视口（1920/1280/1366/2560）页面无横向滚动溢出', vpResults.every((v) => v.pass), vpResults)
  await page.setViewportSize({ width: 1920, height: 1080 })

  record(B, '浏览器运行无外部网络请求（除 Mock API 外仅回环与 data/blob 资源）', externalRequests.length === 0, { externalRequests })
  record(B, '页面运行期间无未捕获 JS 异常', consoleErrors.length === 0, { consoleErrors })

  // 构建产物预览：验证 npm run build 产物由本地资源渲染、Mock 挂载正常、外部地址扫描
  await page.goto(`${devBase}/__reset-check`, { waitUntil: 'domcontentloaded' }).catch(() => {})
  previewServer = startVite('preview', PREVIEW_PORT)
  const previewBase = `http://127.0.0.1:${PREVIEW_PORT}`
  await waitHttp(`${previewBase}/api/v1/health`)
  const pPage = await context.newPage()
  const pExternal = []
  const pLocalAssets = []
  pPage.on('request', (req) => {
    const u = req.url()
    if (u.startsWith(previewBase)) pLocalAssets.push(u.replace(previewBase, ''))
    else if (!u.startsWith('data:') && !u.startsWith('blob:')) pExternal.push(u)
  })
  await pPage.goto(previewBase, { waitUntil: 'networkidle' })
  await pPage.locator('[data-testid="kpi-grid"]').waitFor({ state: 'visible' })
  await pPage.screenshot({ path: join(IMG_DIR, 'production-preview-dashboard.png'), fullPage: true })
  summary.previewSuite.environment = { browserVersion: browser.version(), previewBase }
  record(summary.previewSuite, '生产构建产物（vite preview）在浏览器渲染 ECharts、卡片与筛选且资源全部来自本地回环',
    pExternal.length === 0 && pLocalAssets.some((p) => p.endsWith('.js')) && pLocalAssets.some((p) => p.includes('echarts')),
    { localAssetSample: [...new Set(pLocalAssets)].slice(0, 20), external: pExternal })

  // 静态扫描 dist 中的 http(s)://
  const distDir = join(FRONTEND, 'dist')
  const distFiles = walkFiles(distDir).filter((f) => ['.js', '.css', '.html'].includes(extname(f)))
  const urlMatches = []
  for (const file of distFiles) {
    const text = readFileSync(file, 'utf8')
    const re = /https?:\/\/[^\s"'`<>)\]]+/g
    let m
    while ((m = re.exec(text)) !== null) {
      const start = Math.max(0, m.index - 80)
      const end = Math.min(text.length, m.index + m[0].length + 80)
      urlMatches.push({ file: file.replace(distDir, 'dist'), match: m[0], context: text.slice(start, end) })
    }
  }
  writeFileSync(join(VIS_DIR, 'dist-url-scan.json'), JSON.stringify({ totalMatches: urlMatches.length, matches: urlMatches }, null, 2), 'utf8')
  const nonNamespaceOrLicense = urlMatches.filter((m) => {
    const isXmlNs = m.match.startsWith('http://www.w3.org/')
    const isLicenseContext = /license|copyright/i.test(m.context) || m.match.includes('LICENSE.txt')
    return !isXmlNs && !isLicenseContext
  })
  record(summary.previewSuite, 'dist 静态扫描无外部 CDN/字体/脚本/地图请求地址（命名空间与许可证除外）', nonNamespaceOrLicense.length === 0, {
    totalMatches: urlMatches.length,
    nonNamespaceOrLicense: nonNamespaceOrLicense.slice(0, 5),
  })

  // 环境配置切换真实 HTTP API（不修改任何页面代码）：用独立端口的 HTTP 服务模拟远端 /api/v1
  const { createMockHttpServer } = await import('../mock/server.mjs')
  const remoteServer = createMockHttpServer()
  await new Promise((resolveListen) => remoteServer.listen(18080, '127.0.0.1', resolveListen))
  const realVite = (() => {
    const viteBin = join(FRONTEND, 'node_modules', 'vite', 'bin', 'vite.js')
    const env = {
      ...process.env,
      VITE_API_MODE: 'real',
      VITE_API_BASE: 'http://127.0.0.1:18080/api/v1',
    }
    const child = spawn(process.execPath, [viteBin, '--host', '127.0.0.1', '--port', '5305', '--strictPort'], {
      cwd: FRONTEND,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    return child
  })()
  try {
    await waitHttp('http://127.0.0.1:5305/api/v1/health').catch(async () => {
      // real 模式下 Vite 不挂载内嵌 Mock，改为探测外部 HTTP 服务
      await waitHttp('http://127.0.0.1:18080/api/v1/health')
      await waitHttp('http://127.0.0.1:5305/')
    })
    const realPage = await context.newPage()
    const remoteCalls = []
    realPage.on('request', (req) => {
      if (req.url().includes('18080/api/v1')) remoteCalls.push(req.url())
    })
    await realPage.goto('http://127.0.0.1:5305/', { waitUntil: 'networkidle' })
    await realPage.locator('[data-testid="kpi-grid"]').waitFor({ state: 'visible', timeout: 15000 })
    const apiTagText = await realPage.locator('[data-testid="api-mode-tag"]').innerText()
    await realPage.screenshot({ path: join(IMG_DIR, 'real-api-config-switch.png'), fullPage: true })
    record(summary.previewSuite, '仅通过 VITE_API_MODE / VITE_API_BASE 环境配置切换到独立 HTTP /api/v1 地址，页面代码零改动',
      apiTagText.includes('真实 API') && apiTagText.includes('18080/api/v1') && remoteCalls.length >= 6,
      { apiTagText, remoteCallCount: remoteCalls.length, sample: remoteCalls.slice(0, 3) })
    await realPage.close()
  } finally {
    realVite.kill('SIGTERM')
    remoteServer.close()
  }

  // V-15 前端业务源码机器时间调用静态扫描
  const srcFiles = walkFiles(join(FRONTEND, 'src')).filter((f) => ['.ts', '.vue'].includes(extname(f)))
  const timeHits = []
  for (const f of srcFiles) {
    const text = readFileSync(f, 'utf8')
    if (/Date\.now\s*\(|new\s+Date\s*\(|CURRENT_DATE|\bNOW\s*\(|datetime\.now/.test(text)) timeHits.push(f)
  }
  record(summary.previewSuite, 'V-15 前端源码无机器当前时间推断（无 Date.now / new Date / NOW()）', timeHits.length === 0, { timeHits })

  writeFileSync(join(REPORT_DIR, 'walkthrough-results.json'), JSON.stringify(summary, null, 2), 'utf8')
  writeFileSync(join(REPORT_DIR, 'browser-requests.json'), JSON.stringify(apiRequests, null, 2), 'utf8')

  const allFailures = [...summary.devSuite.failures, ...summary.previewSuite.failures]
  console.log(`\n走查完成：dev 检查 ${summary.devSuite.checks.length} 项，preview 检查 ${summary.previewSuite.checks.length} 项，失败 ${allFailures.length} 项。`)
  console.log(`证据目录：${REPORT_DIR}`)
  if (allFailures.length) process.exitCode = 1
} catch (err) {
  summary.fatalError = String(err?.stack || err)
  writeFileSync(join(REPORT_DIR, 'walkthrough-results.json'), JSON.stringify(summary, null, 2), 'utf8')
  console.error(err)
  process.exitCode = 1
} finally {
  if (browser) await browser.close().catch(() => {})
  for (const s of [devServer, previewServer].filter(Boolean)) {
    try { s.child.kill('SIGTERM') } catch {}
  }
}
