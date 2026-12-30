/**
 * Mock 引擎契约与指标目录自测（直接对 createMockEngine 与独立 HTTP 服务执行）。
 * 覆盖：
 * 1) metrics.yaml 中全部 29 条 controlExpectedByQuery 期望值；
 * 2) RC-9 同一 WHERE 的 144 组筛选扫描（卡片/趋势/热力图/排行/库存/明细一致）；
 * 3) 未声明参数 422、FILTER_NOT_APPLICABLE、METRIC_NOT_DRILLABLE、Loan.bookId、filters/drill 回显；
 * 4) 借还/状态迁移/幂等/并发/守恒台账可回放与四类故障注入。
 *
 * 运行：npm --prefix frontend run test:mock
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import YAML from 'yaml'
import { createMockEngine } from './generate.mjs'
import { createMockHttpServer } from './server.mjs'

const mt = YAML.parse(readFileSync(new URL('../../contracts/trial/metrics.yaml', import.meta.url), 'utf8'))
const DAY_MS = 86_400_000
const DEFAULT_END = '2026-12-01'

function directClient(engine) {
  return async function call(method, path, { query = {}, body, key, headers = {} } = {}) {
    const allHeaders = { ...headers }
    if (key !== undefined) allHeaders['Idempotency-Key'] = key
    return engine.handle({ method, path, query, body, headers: allHeaders })
  }
}

function httpClient(baseUrl) {
  return async function call(method, path, { query = {}, body, key, headers = {} } = {}) {
    const u = new URL(`${baseUrl}${path}`)
    for (const [k, v] of Object.entries(query)) {
      if (v !== undefined && v !== null) u.searchParams.set(k, String(v))
    }
    const h = { 'Content-Type': 'application/json', ...headers }
    if (key !== undefined) h['Idempotency-Key'] = key
    const res = await fetch(u, {
      method,
      headers: h,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    })
    const json = await res.json()
    const outHeaders = {}
    res.headers.forEach((v, k) => { outHeaders[k] = v })
    return { status: res.status, headers: outHeaders, body: json }
  }
}

async function checkControlQuery(call, q) {
  const p = q.params || {}
  let path = ''
  if (q.endpoint === 'cards') path = '/analytics/cards'
  else if (q.endpoint === 'health') path = '/analytics/health'
  else if (q.endpoint === 'trend') path = '/analytics/trend'
  else if (q.endpoint === 'heatmap') path = '/analytics/heatmap'
  else if (q.endpoint === 'ranking') path = '/analytics/rankings/categories'
  else if (q.endpoint === 'inventory') path = '/inventory/summary'
  else path = `/analytics/details/${q.metricId}`
  const res = await call('get', path, { query: p })
  const exp = q.expect || {}
  if ('httpStatus' in exp) {
    assert.equal(res.status, exp.httpStatus, `${q.name}: http status, body=${JSON.stringify(res.body)}`)
    assert.equal(res.body.error?.code, exp.errorCode, `${q.name}: error code`)
    return
  }
  assert.equal(res.status, 200, `${q.name}: expected 200, got ${res.status} ${JSON.stringify(res.body)}`)
  const b = res.body
  if (exp.items) {
    for (const [mid, want] of Object.entries(exp.items)) {
      const got = (b.items || []).find((i) => i.metricId === mid)
      assert.ok(got, `${q.name}: missing item ${mid}`)
      for (const [k, v] of Object.entries(want)) {
        if (k === 'value' && v !== null) assert.ok(Math.abs(Number(got[k]) - Number(v)) < 1e-9, `${q.name}: ${mid}.value ${got[k]} != ${v}`)
        else if (k === 'notApplicableFilters') assert.deepEqual([...(got[k] || [])].sort(), [...v].sort(), `${q.name}: ${mid}.notApplicableFilters`)
        else assert.deepEqual(got[k], v, `${q.name}: ${mid}.${k} got ${JSON.stringify(got[k])} want ${JSON.stringify(v)}`)
      }
    }
  }
  if (exp.totals) {
    for (const [k, v] of Object.entries(exp.totals)) assert.equal(b.totals[k], v, `${q.name}: totals.${k}`)
  }
  if (exp.buckets) {
    assert.equal(b.items.length, exp.buckets.length, `${q.name}: buckets length`)
    exp.buckets.forEach((w, i) => {
      for (const [k, v] of Object.entries(w)) assert.equal(b.items[i][k], v, `${q.name}: bucket[${i}].${k}`)
    })
  }
  if (exp.cells) {
    const gotCells = Object.fromEntries((b.items || []).map((c) => [`${c.zoneId}-${c.weekday}`, c.loanOutCount]))
    assert.deepEqual(gotCells, exp.cells, `${q.name}: heatmap cells`)
  }
  if (exp.total !== undefined) assert.equal(b.total, exp.total, `${q.name}: total`)
  if (exp.rows) assert.deepEqual((b.items || []).map((r) => [r.categoryId, r.loanOutCount]), exp.rows, `${q.name}: ranking rows`)
  if (exp.groups) {
    for (const [gk, want] of Object.entries(exp.groups)) {
      const got = (b.items || []).find((i) => i.groupKey === gk)
      assert.ok(got, `${q.name}: missing group ${gk}`)
      if ('copyTotal' in want) assert.equal(got.copyTotal, want.copyTotal, `${q.name}: group ${gk}.copyTotal`)
      for (const [s, n] of Object.entries(want.statusCounts || {})) {
        assert.equal(got.statusCounts[s], n, `${q.name}: group ${gk}.${s}`)
      }
    }
  }
  if (exp.firstIds) {
    const ids = (b.items || []).map((r) => r.loanId || r.copyId || r.readerId)
    assert.deepEqual(ids.slice(0, exp.firstIds.length), exp.firstIds, `${q.name}: firstIds`)
  }
}

function addDays(day, n) {
  const z0 = Math.round(Date.parse(`${day}T00:00:00Z`) / DAY_MS) + n + 719468
  const era = Math.floor(z0 / 146097)
  const doe = z0 - era * 146097
  const yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365)
  const yy = yoe + era * 400
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100))
  const mp = Math.floor((5 * doy + 2) / 153)
  const d = doy - Math.floor((153 * mp + 2) / 5) + 1
  const m = mp + (mp < 10 ? 3 : -9)
  return `${String(yy + (m <= 2 ? 1 : 0)).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`
}

export async function runSelftest(call) {
  const results = []
  const check = async (name, fn) => {
    await fn()
    results.push({ name, pass: true })
  }
  const G = (p, q = {}) => call('get', p, { query: q })
  const W = (m, p, body, key = 'selftest-key-0001', extra = {}) => call(m, p, { body, key, ...extra })

  await check('29 条 controlExpectedByQuery 官方期望值逐条通过', async () => {
    for (const q of mt.controlExpectedByQuery) {
      await checkControlQuery(call, q)
    }
  })

  await check('RC-9 同筛选扫描：flow 卡片 / 趋势 / 热力图 / 排行 / 明细一致（144 组组合子集全量核对）', async () => {
    const windows = [[null, null], ['2026-11-01', '2026-12-01'], ['2026-11-02', '2026-12-01']]
    let combos = 0
    let assertions = 0
    const getCard = (body, mid) => body.items.find((i) => i.metricId === mid)
    for (const zone of [null, 'Z01', 'Z02', 'Z03']) {
      for (const cat of [null, 'C01', 'C02']) {
        for (const rt of [null, 'student', 'staff', 'public']) {
          for (const [ws, we] of windows) {
            combos++
            const flow = {}
            if (zone) flow.zoneId = zone
            if (cat) flow.categoryId = cat
            if (rt) flow.readerType = rt
            if (ws) flow.startDate = ws
            if (we) flow.endDate = we
            const stock = { ...flow }
            delete stock.startDate
            delete stock.endDate

            const cardsRes = await G('/analytics/cards', { ...flow, metricIds: 'loan_out_count,active_reader_count' })
            const loanVal = getCard(cardsRes.body, 'loan_out_count').value
            const actVal = getCard(cardsRes.body, 'active_reader_count').value

            const [t, h, r, d1, d2] = await Promise.all([
              G('/analytics/trend', { ...flow, granularity: 'month' }),
              G('/analytics/heatmap', flow),
              G('/analytics/rankings/categories', { ...flow, topN: 50 }),
              G('/analytics/details/loan_out_count', { ...flow, pageSize: 200 }),
              G('/analytics/details/active_reader_count', { ...flow, pageSize: 200 }),
            ])
            assert.equal(t.body.totals.loanOutCount, loanVal, `trend loan != card ${JSON.stringify(flow)}`)
            assert.equal(h.body.total, loanVal, `heatmap total != card`)
            assert.equal(r.body.total, loanVal, `ranking total != card`)
            assert.equal(d1.body.total, loanVal, `detail loan total != card`)
            assert.equal(d2.body.total, actVal, `detail active_reader total != card`)
            assertions += 5

            if (rt === null) {
              const sc = await G('/analytics/cards', { ...stock, metricIds: 'copy_total' })
              const ct = getCard(sc.body, 'copy_total').value
              const inv = await G('/inventory/summary', { ...stock, groupBy: 'zone' })
              const detCopy = await G('/analytics/details/copy_total', { ...stock, pageSize: 200 })
              assert.equal(detCopy.body.total, ct)
              const allBucket = inv.body.items.find((i) => i.groupKey === 'all')
              // groupBy=zone 保留全部阅览区分桶，其合计等于库存卡片
              assert.equal(inv.body.items.reduce((s, i) => s + i.copyTotal, 0), ct)
              assert.ok(allBucket === undefined || inv.body.groupBy === 'none')
              assert.equal(inv.body.conservation.balanced, true)
              assertions += 3
            }
          }
        }
      }
    }
    assert.equal(combos, 144)
    assert.ok(assertions > 600)
  })

  await check('契约错误语义：未声明参数 422、FILTER_NOT_APPLICABLE、METRIC_NOT_DRILLABLE、Loan.bookId、回显结构', async () => {
    const undeclared = await G('/analytics/cards', { weekday: 2 })
    assert.equal(undeclared.status, 422)
    assert.equal(undeclared.body.error.code, 'VALIDATION_ERROR')

    const invRt = await G('/inventory/summary', { readerType: 'staff' })
    assert.equal(invRt.status, 422)
    assert.equal(invRt.body.error.code, 'FILTER_NOT_APPLICABLE')

    const ratioDetail = await G('/analytics/details/on_loan_rate')
    assert.equal(ratioDetail.status, 422)
    assert.equal(ratioDetail.body.error.code, 'METRIC_NOT_DRILLABLE')

    const catRankDetail = await G('/analytics/details/category_loan_count')
    assert.equal(catRankDetail.status, 422)
    assert.equal(catRankDetail.body.error.code, 'METRIC_NOT_DRILLABLE')

    const naDetail = await G('/analytics/details/copy_total', { readerType: 'student' })
    assert.equal(naDetail.status, 422)
    assert.equal(naDetail.body.error.code, 'FILTER_NOT_APPLICABLE')

    const loans = await G('/loans', { pageSize: 50 })
    assert.equal(loans.status, 200)
    for (const l of loans.body.items) assert.ok(typeof l.bookId === 'string' && l.bookId.length > 0, 'Loan.bookId 必填')

    const det = await G('/analytics/details/loan_out_count', {
      startDate: '2026-11-01', endDate: '2026-12-01', zoneId: 'Z01', weekday: 5, bucket: '2026-11-01', bucketEnd: '2026-11-10',
    })
    assert.equal(det.status, 200)
    assert.deepEqual(det.body.filters, { startDate: '2026-11-01', endDate: '2026-12-01', zoneId: 'Z01', categoryId: null, readerType: null })
    assert.deepEqual(det.body.drill, { bucket: '2026-11-01', bucketEnd: '2026-11-10', weekday: 5, status: null })
  })

  await check('负向对照：时间越界、快照超界、重复归还、在借册借出、分页与 404', async () => {
    const nc1 = await W('POST', '/loans', { readerId: 'R03', copyId: 'K02', businessAt: '2026-12-01T00:00:00+08:00' }, 'neg-time-key-1')
    assert.equal(nc1.status, 422)
    assert.equal(nc1.body.error.code, 'BUSINESS_TIME_OUT_OF_RANGE')

    const nc2 = await G('/analytics/cards', { endDate: '2026-12-02' })
    assert.equal(nc2.status, 422)
    assert.equal(nc2.body.error.code, 'SNAPSHOT_RANGE_EXCEEDED')

    const nc3 = await W('POST', '/loans/L0002/return', { businessAt: '2026-11-30T10:00:00+08:00' }, 'dup-return-key-1')
    assert.equal(nc3.status, 409)
    assert.equal(nc3.body.error.code, 'LOAN_ALREADY_RETURNED')

    const nc4 = await W('POST', '/loans', { readerId: 'R03', copyId: 'K01', businessAt: '2026-11-30T10:00:00+08:00' }, 'copy-busy-key-1')
    assert.equal(nc4.status, 409)
    assert.equal(nc4.body.error.code, 'COPY_NOT_AVAILABLE')

    const noKey = await call('post', '/loans', { body: { readerId: 'R03', copyId: 'K02', businessAt: '2026-11-30T10:00:00+08:00' } })
    assert.equal(noKey.status, 422)

    const badPage = await G('/books', { pageSize: 201 })
    assert.equal(badPage.status, 422)
    const nf = await G('/copies/K9999')
    assert.equal(nf.status, 404)
  })

  await check('借还即时一致、幂等重放/异体/在途、并发抢借与乱序拒绝保护台账回放', async () => {
    const nc5 = await W('POST', '/loans', { readerId: 'R03', copyId: 'K02', businessAt: '2026-11-30T10:00:00+08:00' }, 'positive-checkout-1')
    assert.equal(nc5.status, 201)
    assert.equal(nc5.body.bookId, 'B0001')
    const newLoanId = nc5.body.loanId

    const cardsStock = await G('/analytics/cards', { metricIds: 'on_loan_copy_count,open_loan_count,copy_total' })
    const m = Object.fromEntries(cardsStock.body.items.map((i) => [i.metricId, i]))
    assert.equal(m.on_loan_copy_count.value, 5)
    assert.equal(m.open_loan_count.value, 5)
    assert.equal(m.copy_total.value, 5)

    const replay = await W('POST', '/loans', { readerId: 'R03', copyId: 'K02', businessAt: '2026-11-30T10:00:00+08:00' }, 'positive-checkout-1')
    assert.equal(replay.status, 201)
    assert.equal(replay.headers['idempotent-replayed'], 'true')
    assert.equal(replay.body.loanId, newLoanId)

    const conflict = await W('POST', '/loans', { readerId: 'R01', copyId: 'K02', businessAt: '2026-11-30T10:00:00+08:00' }, 'positive-checkout-1')
    assert.equal(conflict.status, 409)
    assert.equal(conflict.body.error.code, 'IDEMPOTENCY_KEY_CONFLICT')

    // 乱序状态迁移（businessAt 早于该册最近流水）→ 422 拒绝，防止台账回放失配
    const outOfOrder = await W('POST', '/copies/K02/transitions', { action: 'lost', businessAt: '2026-11-05T10:00:00+08:00' }, 'out-of-order-lost-1')
    assert.equal(outOfOrder.status, 422)
    const k02After = await G('/copies/K02')
    assert.equal(k02After.body.status, 'on_loan')

    // 合法遗失：2026-11-30T11:00 晚于 K01 最近事件 11-27 → lost 级联 L0006 为 lost
    const lost = await W('POST', '/copies/K01/transitions', { action: 'lost', businessAt: '2026-11-30T11:00:00+08:00' }, 'lost-k01-valid-01')
    assert.equal(lost.status, 200)
    assert.equal(lost.body.historyEntry.cascadedLoanId, 'L0006')
    assert.equal(lost.body.historyEntry.cascadedLoanStatus, 'lost')
    assert.equal(lost.body.historyEntry.cascadedLoanStatus !== undefined, true)

    // 新登记两册并发抢借与幂等在途
    const reg1 = await W('POST', '/copies', { bookId: 'B0001', barcode: '310000099001', zoneId: 'Z01', businessAt: '2026-11-30T11:10:00+08:00' }, 'reg-race-copy-001')
    const c1 = reg1.body.copyId
    const [a, b] = await Promise.all([
      W('POST', '/loans', { readerId: 'R02', copyId: c1, businessAt: '2026-11-30T11:20:00+08:00' }, 'inflight-shared-key-1', { query: { __writeDelay: 100 } }),
      W('POST', '/loans', { readerId: 'R02', copyId: c1, businessAt: '2026-11-30T11:20:00+08:00' }, 'inflight-shared-key-1', { query: { __writeDelay: 100 } }),
    ])
    assert.deepEqual([a.status, b.status].sort((x, y) => x - y), [201, 409])
    assert.equal((a.status === 409 ? a : b).body.error.code, 'IDEMPOTENCY_IN_PROGRESS')

    const reg2 = await W('POST', '/copies', { bookId: 'B0001', barcode: '310000099002', zoneId: 'Z02', businessAt: '2026-11-30T11:15:00+08:00' }, 'reg-race-copy-002')
    const c2 = reg2.body.copyId
    const [r1, r2] = await Promise.all([
      W('POST', '/loans', { readerId: 'R01', copyId: c2, businessAt: '2026-11-30T11:30:00+08:00' }, 'race-key-a-000001'),
      W('POST', '/loans', { readerId: 'R02', copyId: c2, businessAt: '2026-11-30T11:30:00+08:00' }, 'race-key-b-000001'),
    ])
    assert.deepEqual([r1.status, r2.status].sort((x, y) => x - y), [201, 409])
    assert.equal((r1.status === 409 ? r1 : r2).body.error.code, 'COPY_NOT_AVAILABLE')

    const sum = await G('/inventory/summary')
    assert.equal(sum.body.conservation.balanced, true)
  })

  await check('读者受限、逾期不自动受限与档案接口', async () => {
    const r03 = (await G('/readers/R03')).body
    assert.equal(r03.restricted, false)
    await W('PUT', '/readers/R03/restriction', { restricted: true, reason: '测试', businessAt: '2026-11-30T12:00:00+08:00' }, 'restr-put-key-001')
    const avail = (await G('/copies', { status: 'available', pageSize: 1 })).body.items[0]
    if (avail) {
      const denied = await W('POST', '/loans', { readerId: 'R03', copyId: avail.copyId, businessAt: '2026-11-30T12:05:00+08:00' }, 'restricted-loan-001')
      assert.equal(denied.status, 409)
      assert.equal(denied.body.error.code, 'READER_RESTRICTED')
    }
    await W('PUT', '/readers/R03/restriction', { restricted: false, reason: null, businessAt: '2026-11-30T12:10:00+08:00' }, 'restr-put-key-002')
  })

  await check('唯一性约束与故障注入（延迟/空集/HTTP500/超时）', async () => {
    const books = (await G('/books')).body.items
    const dupBook = await W('POST', '/books', { isbn: books[0].isbn, title: '重复', author: '模拟', categoryId: 'C01', publishYear: 2020 }, 'dup-book-key-001')
    assert.equal(dupBook.status, 409)
    assert.equal(dupBook.body.error.code, 'BOOK_ISBN_DUPLICATE')

    const t0 = performance.now()
    await G('/analytics/trend', { __delay: 100 })
    assert.ok(performance.now() - t0 >= 80)

    const emptyCards = await G('/analytics/cards', { __empty: '1' })
    assert.equal(emptyCards.status, 200)
    assert.deepEqual(emptyCards.body.items, [])
    const emptyDetail = await G('/analytics/details/loan_out_count', { __empty: '1', weekday: 5 })
    assert.equal(emptyDetail.body.total, 0)
    assert.equal(emptyDetail.body.drill.weekday, 5)

    const err500 = await G('/analytics/heatmap', { __status: 500 })
    assert.equal(err500.status, 500)
    assert.equal(err500.body.error.code, 'MOCK_INJECTED_ERROR')

    const server = createMockHttpServer()
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    try {
      const port = server.address().port
      const tStart = performance.now()
      await assert.rejects(
        fetch(`http://127.0.0.1:${port}/api/v1/analytics/cards?__timeout=1&__timeoutDelay=1000`, {
          signal: AbortSignal.timeout(80),
        }),
        /TimeoutError|AbortError/,
      )
      assert.ok(performance.now() - tStart < 600)
    } finally {
      server.close()
    }
  })

  return { passed: results.length, results }
}

if (process.argv[1] && process.argv[1].endsWith('selftest.mjs')) {
  const args = process.argv.slice(2)
  const urlIdx = args.indexOf('--url')
  if (urlIdx >= 0) {
    const base = args[urlIdx + 1].replace(/\/$/, '')
    const r = await runSelftest(httpClient(base))
    console.log(JSON.stringify({ mode: 'http', base, passed: r.passed, names: r.results.map((x) => x.name) }, null, 2))
  } else {
    const engine = createMockEngine()
    const r1 = await runSelftest(directClient(engine))
    console.log(JSON.stringify({ mode: 'direct', passed: r1.passed, names: r1.results.map((x) => x.name) }, null, 2))

    const server = createMockHttpServer({ port: 0 })
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    const addr = server.address()
    try {
      const r2 = await runSelftest(httpClient(`http://127.0.0.1:${addr.port}/api/v1`))
      console.log(JSON.stringify({ mode: 'http-ephemeral', port: addr.port, passed: r2.passed }, null, 2))
    } finally {
      server.close()
    }
  }
}
