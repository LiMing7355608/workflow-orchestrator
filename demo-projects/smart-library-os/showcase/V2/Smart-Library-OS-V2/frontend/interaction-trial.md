# 馆员界面与驾驶舱试运行交互规格与走查记录

> 状态：**试运行草案（TRIAL DRAFT，返工修订轮次）**。对应契约：`contracts/trial/openapi.yaml`（`0.1.0-trial`，`x-status: DRAFT`，已纳入修订后的筛选模型 `x-filter-model`）与 `contracts/trial/metrics.yaml`（`1.0.0-trial`）。
> 本文记录原型的交互规则、**审查发现问题的返工处理（现状 vs 修订后预期）**、可复演步骤与本节点在开发机上执行的预检证据。**它不是正式 v1.0.0 冻结规范，也不代表真实后端或干净机正式验收已通过。**
> 正式干净机实机截图由集成验收节点按 `docs/trial/run-protocol.md` 采集；文中标注“本节点实测”的结果均来自开发机 Edge `159.0.4402.78`（headless，`playwright-core` 驱动）。

---

## 0. 应用入口、启动方式与真实接口切换

| 项 | 内容 |
| --- | --- |
| 页面入口 | `frontend/index.html` → `/src/main.ts` → `frontend/src/App.vue` |
| 标准启动（仓库根目录） | `npm --prefix frontend run dev`（离线缓存环境先执行 `npm --prefix frontend ci --offline`） |
| 命令输出回环地址 | 默认 `http://127.0.0.1:5173/`（端口占用时 Vite 自动顺延，以命令输出 `Local:` 回环地址为准；只绑定 `127.0.0.1`） |
| Mock 挂载方式 | 默认 `VITE_API_MODE=mock`（或未设置）时，`vite.config.ts` 在 dev 与 preview 进程内挂载 `/api/v1` Mock 中间件，页面与 Mock 同源 |
| 独立 Mock 服务 | `npm --prefix frontend run mock` → 绑定 `http://127.0.0.1:8000/api/v1`。Mock 自带测试端点（不属于业务契约，不出现在导航中）：`POST /api/v1/__mock/reset`（重置控制夹具与故障配置）、`POST /api/v1/__mock/fault`（设置全局延迟/空集/500/超时注入） |
| 切换真实 API（不改页面源码） | PowerShell：`$env:VITE_API_MODE="real"; $env:VITE_API_BASE="http://127.0.0.1:8000/api/v1"; npm --prefix frontend run dev`。若后端与前端同源托管静态产物（如 `app.main` 托管 `dist`），构建时设 `VITE_API_MODE=real VITE_API_BASE=/api/v1` 即可 |
| 类型与契约元数据 | `npm --prefix frontend run typegen`：先用 `openapi-typescript` 从 OpenAPI 生成 `src/generated/openapi-types.ts`，再由 `scripts/generate-contract-meta.mjs` 从 OpenAPI 和 `metrics.yaml` 生成 `src/generated/openapi-meta.ts`（端点 query 参数白名单 `OPENAPI_QUERY_PARAMS` 与指标筛选适用性/可下钻性 `METRIC_META`） |

**本节点实测（见 `frontend/reports/trial/cli-and-offline-cache.json`）**：
- 根目录执行 `npm --prefix frontend run dev` → 输出 `Local: http://127.0.0.1:5173/`，首页 HTTP 200 且含 `id="app"` 挂载节点；`/api/v1/health` 返回 `status=ok, contractVersion=0.1.0-trial`；`/api/v1/meta/dataset` 返回 `snapshotDate=2026-11-30`、`cutoffAt=2026-11-30T23:59:59+08:00`、`dataLabel=模拟数据`。
- 以 `VITE_API_MODE=real`、`VITE_API_BASE=http://127.0.0.1:18080/api/v1`（指向独立 HTTP 服务）启动前端、不改源码：顶部标签切换为 `真实 API` 并显示目标基址，页面直接请求该 HTTP 地址（证据：`screenshots/real-api-config-switch.png`）。

---

## 0.1 审查定点返工：逐条处理结果与“现状 vs 修订后预期”

本轮审查意见针对 `trial-frontend` 指出：下钻发送当时契约外的 `weekday` 参数、真实 API 忽略 `weekday` 返回整窗 total（审查记录“单元格 1 → 明细 8”；另一正式规模场景 `weekday=2&bucket=2026-11-01` 返回整窗 total=1675）、筛选回显混入本地 state、8 s 客户端超时把后端性能不足呈现为无法区分的 `REQUEST_TIMEOUT` 错误态。逐条返工如下：

| 审查问题 | 返工前现状（用户路径可复现） | 本轮修订后的前端行为 | 修订后预期（按契约与集成后端对齐程度区分） |
| --- | --- | --- | --- |
| **1. 下钻发送契约外参数 / 后端忽略下钻维度导致 total 不一致** | 旧契约 `/analytics/details/{metricId}` 未声明 `weekday/bucket/status`，前端直接把 `weekday` 拼入请求；真实 API（`backend/main.py` 旧实现）未声明该参数，FastAPI 静默忽略，返回整窗 total（夹具 6、正式库审查实测 8 或 1675 等），页面把它当成正常下钻结果显示，无任何提示 | ① 上游契约已补声明 `bucket/bucketEnd/weekday/status` 及全部全局参数；前端在 `src/api.ts` 的 `buildUrl()` 中通过 **由 OpenAPI 自动生成的 `OPENAPI_QUERY_PARAMS` 白名单**过滤每一个请求的 query，未声明参数一律拦截且不发到网络（并打印开发告警）；② `buildDetailQuery` 只放契约声明且经 `METRIC_META.filters` 判定对目标指标适用的参数（例如时点指标明细不带 `startDate/endDate`）；③ 每次下钻在 URL 记录所点图表/卡片的 `expectTotal`（仅浏览器状态，**永不发送到后端**），响应回来后核对：服务端 `drill` 是否回显请求的 `bucket/bucketEnd/weekday/status`、`filters` 是否回显请求的全局筛选、`total` 是否等于 `expectTotal` | **契约内合规后端预期**：下钻 URL 只含契约参数；例如热力图 `Z01 × 周五`（夹具格值 1）请求 `GET /api/v1/analytics/details/loan_out_count?page=1&pageSize=10&startDate=2026-11-01&endDate=2026-12-01&zoneId=Z01&weekday=5`，返回 `drill.weekday=5`、`total=1`，与格值严格相等。**若后端尚未实现某维度（忽略 `weekday`、不返回 `drill` 或回显不一致）或返回 `total≠expectTotal`**：页面在明细顶部弹出黄色告警区（`data-testid="detail-consistency-warning"`），逐项写明“请求值 vs 服务端回显值”“明细 total（X）与参考值（Y）不一致”，并明确写明“当前 total 不能视为已按该维度过滤，请勿据此对账通过”，绝不静默冒充一致 |
| **2. 服务端不支持某维度时展示不一致 total** | 旧后端对部分指标或参数返回 422 `VALIDATION_ERROR` 或静默忽略；前端只展示通用报错或照抄不一致 total | ① 收到 HTTP 422 `FILTER_NOT_APPLICABLE` 或 `METRIC_NOT_DRILLABLE` 时，渲染专门的浅黄提示块 `data-testid="detail-unsupported-notice"`，标题直接写明“服务端不支持该筛选/下钻维度（FILTER_NOT_APPLICABLE）”或“该指标不支持明细下钻”，并展示 `explainError` 详细原因与 `code/HTTP 422/requestId`；此时明细数据为 `null`，`total` 标签显示 `total = …`（**不展示任何伪造或不一致的明细数字**）；② 对不适用维度前端主动按契约分区规避（见 §1.3）：库存汇总不传窗口与 `readerType`；非下钻指标（`category_loan_count` 和所有比率指标）不直接下钻，而是映射到契约允许的分子/借出指标 | 前端已发送的参数本身适用且被契约声明；若服务端仍按契约返回 422 `FILTER_NOT_APPLICABLE`（例如前后端指标目录版本不一致），页面清晰告知是哪个参数不适用，而不是显示一个错误的 total |
| **3. 筛选回显混入本地 state** | `DetailPanel.vue` 在“服务端筛选回显”区域内拼接了本地 `state.bucket`、`state.hlDay`（weekday）、`state.drillStatus` 等 chip，造成“服务端已确认这些筛选”的假象 | `DetailPanel.vue` 的回显区域改为两个严格独立的数据源：① `data-testid="server-filter-echo"` 只执行 `Object.entries(detail.data.filters)`，完全来自服务端响应 `filters`；② `data-testid="server-drill-echo"` 只执行 `Object.entries(detail.data.drill)`（若服务端响应无 `drill` 字段则明确提示“服务端响应未包含 drill 字段”，不补本地值）。本地请求的参数只出现在底部 `实际请求 URL` 和独立的“前端参考对照”标签/告警里，**绝不进入回显区** | 即使后端返回 `filters.zoneId=null` 而浏览器发了 `zoneId=Z01`，回显区也如实显示 `zoneId=null`，不一致由旁边的告警解释，绝不把本地值写进回显冒充服务端确认 |
| **4. 8 s 客户端超时混淆后端故障与性能不足** | `api.ts` 默认超时 8000 ms，超时后统一按错误态显示，未说明超时不代表服务端返回了 5xx；审查实测正式规模库存汇总 10.4~11.7 s 时 8 s 超时导致库存区显示 `REQUEST_TIMEOUT` 且守恒条不出现 | ① 制定并导出明确的**客户端超时预算**（见 §5.1 与 `visual-trial.md` §4.4）：常规查询默认 **3000 ms**（可用环境变量 `VITE_REQUEST_TIMEOUT_MS` 在 500~120000 ms 间配置），超时故障注入演练专用预算 **2500 ms**；② `ApiError` 记录 `kind` 与 `timeoutBudgetMs / elapsedMs`，`getErrorCategory()` 把错误分为 `server-5xx`、`client-timeout`、`network-unreachable`、`filter-na`、`not-drillable` 等互斥类别，错误块写入 `data-error-kind` 并展示对应颜色标签；③ 文案严格区分：**后端 5xx**＝已收到 HTTP 5xx 响应（附服务端 `requestId`）；**客户端超时**＝超过预算未收到任何 HTTP 响应（可能是后端聚合慢/性能不足、阻塞或注入挂起，建议对照后端耗时日志，**明示绝非 5xx 响应**）；**网络不可达**＝未建立连接（后端未启动/被重置） | 超时不再与“后端 5xx 失败”混淆；当后端性能未达标（如库存汇总 >3 s 预算）时，页面会显示“超过超时预算未返回（疑似性能不足或挂起）”并附预算和已等待毫秒数，而不是报告为后端返回了错误。性能是否达标仍由参考机性能测试判定，超时预算本身不是性能通过标准 |

> **当前集成后端真实状态声明（2026-12-29 上游审查记录，超出本节点 `frontend/**` 修改权限）**：
> - `trial-backend` 与集成 `app.main` 在审查中仍存在：新目录首启 `FileExistsError` 崩溃（`ensure_database` 与 `seed_database` 冲突）、乱序 `businessAt` 的 `lost` 写入导致台账回放与库存守恒不一致（`conservation.balanced=false`）、正式规模接口严重超性能阈（cards ~4.6 s、inventory ~10.4–11.7 s、明细 ~350 ms），以及后端实现未完全跟进修订后的 OpenAPI（如旧 `backend/main.py` 未声明 `metricIds/zoneId/categoryId/weekday` 参数、明细响应缺 `drill`、卡片响应缺 `status/notApplicableFilters` 等新字段）。
> - 因此，在上述后端问题修复并重新集成前，真实 API 模式下前端**预期会出现**上述“服务端不支持（422/未回显 drill）”或“total 不一致/回显不一致”告警，或性能超预算触发的“客户端超时（疑似性能不足）”提示。这属于**如实暴露后端与契约的差距**，而非前端对账通过。只有在支持修订后筛选模型的后端上，才会达到“下钻 total 与所点图表值严格相等、零告警”的预期。本节点已用“契约生成 Mock + 模拟旧后端拦截响应”分别验证了两种路径（见 §8）。

---

## 1. 范围保留、假设与待决争议

### 1.1 争议编号与处理

| 争议编号 | 原型中的处理与限制 | 正式解除条件（沿用上游台账） |
| --- | --- | --- |
| **I-R2-1**（阻断） | 页面与 Mock 全部本地运行；未构建含 Python 运行时的离线包，未做断网干净机验收。 | 参考机与离线包条件满足后执行 V-07~V-11。 |
| **I-R1-1 / P-06** | 仅 6 个馆员视图；遗失、损坏、维修恢复、注销与读者受限标为待验证规则 BR-1~BR-7。 | 人工逐条签字确认处置流程。 |
| **I-R3-2 / A-03、A-04 / P-12** | 五态与借阅三态为假设；Mock 对状态迁移额外做 `businessAt` 单调性保护（早于该册最近流水返回 422 `VALIDATION_ERROR`），确保 `copy_status_history` 可顺序回放与册状态一致。 | 状态模型签字合并。 |
| **I-R3-1 / A-05、A-07、A-08 / P-05** | 快照日 `2026-11-30`、截止时刻 `2026-11-30T23:59:59+08:00`；`businessAt` 必填不读机器时钟；`asOf` 来自服务端。 | 人工确认快照日与两类逾期口径。 |
| **I-R2-3 / A-16 / P-01、P-10** | 默认用控制夹具（A-02）；开发机预检不作正式性能结论。请求超时预算（默认 3000 ms）为客户端故障检测预算而非性能通过标准（关联 §4 超时预算说明）。 | 正式规模与四核/8GB/SSD 参考机确认。 |
| **I-R2-4 / P-08** | OpenAPI 仍为 DRAFT；Mock 与类型/参数白名单均由同一 OpenAPI 与 `metrics.yaml` 生成；Mock 对未声明 query 参数返回 422 `VALIDATION_ERROR`（不静默忽略）。 | 五方会签与全路径契约测试。 |
| **I-R2-5 / A-09 / P-07** | 卡片/比率 label、unit、status、value、total、numerator、denominator 均取服务端响应；前端不做业务公式计算、不对分桶求和。 | 指标字典会签与 SQL 直查对账。 |
| **I-R2-6 / R6-1 / P-04、P-09** | 试运行暂定浅色主题；本开发机无 Chrome，未执行正式双浏览器矩阵。 | 浏览器口径统一与视觉规范会签。 |
| **I-R3-4、I-R4-2、I-R5-5、I-R6-2、I-R6-6** | 单馆多阅览区；借还后立即重查；逐图交互与 URL 规则在本文冻结为试运行规格；Mock 非正式 SQLite 种子生成器；记录按六要素组织。 | 见上游 `scope-and-decisions.md` 与 `traceability.csv`。 |

### 1.2 暂缓项与范围外能力（不作为可办理业务出现）

- **子类下钻（A-14 / X-07）**：分类维度仍只有一级分类（无层级子类数据），只做“一级分类 → `loan_out_count` 明细”。`category_loan_count` 在 `metrics.yaml` 中 `drillable: false` 且指定 `drillTarget: loan_out_count`，前端不请求它的明细。
- **比率指标直接下钻**：`on_loan_rate`、`overdue_open_rate`、`return_on_time_rate`、`loans_per_active_reader` 均 `drillable: false`，服务端对 `/analytics/details/{ratioId}` 返回 422 `METRIC_NOT_DRILLABLE`。前端只下钻其分子指标（使用 `METRIC_META.numeratorMetric` 自动映射，例如 `on_loan_rate` → `on_loan_copy_count`，`return_on_time_rate` → `returned_on_time_count`），并以服务端返回的 `numerator` 作为 `expectTotal` 核对。
- **读者档案通用资料编辑**：契约只有 `PUT /readers/{readerId}/restriction`（受限状态、原因、`businessAt`），没有通用资料 `PATCH`，前端档案编辑严格限于受限档案，并在弹窗中说明。
- **排除项入口**：读者自助、预约、续借、罚金、赔偿、支付、登录、分馆、调拨、在途、阅读时长、满意度、到馆人次均无路由、菜单或按钮（详见 §7 扫描）。

### 1.3 修订后契约的参数模型与前端适配（替换上一版“契约外扩展”说明）

上游契约已按 `metrics.yaml#filterModel` 修订，前端严格按此执行：

1. **参数声明位置**（由 `scripts/generate-contract-meta.mjs` 从 `openapi.yaml` 提取为 `OPENAPI_QUERY_PARAMS`）：
   - 所有分析端点（`cards`、`trend`、`heatmap`、`rankings/categories`、`health`、`details`、`inventory/summary`）均声明全部 5 个全局参数 `startDate, endDate, zoneId, categoryId, readerType`。
   - **仅** `/analytics/details/{metricId}` 额外声明 4 个下钻参数 `bucket, bucketEnd, weekday`（integer 1..7）`status`（CopyStatus 枚举）。
   - 复合端点 `cards`、`health` 额外声明 `metricIds`（逗号分隔指标 ID）。
   - 端点专有参数：`trend.granularity`（day/month）、`rankings.topN`（1..50）、`inventory.groupBy`、各列表分页参数。
2. **“只发送声明参数”的双重保证**：
   - 网络层兜底：`api.ts` 的 `buildUrl()` 先调用 `filterDeclaredQuery(path, query)`，按 URL 匹配 OpenAPI 模板（如 `/analytics/details/{metricId}`）只保留该模板声明过的 query key，其余键直接丢弃且不会出现在请求 URL 上；若调用方误传，记录 `console.warn`（走查脚本断言零告警）。
   - 页面层主动只构造适用参数：按 `metrics.yaml` 规则，“不适用不等于忽略”——单指标端点传入不适用参数会整体 422 `FILTER_NOT_APPLICABLE`，因此前端**主动不向端点发送不适用的参数**，而不是发出去再触发 422：
     - `/inventory/summary`（单指标时点 `copy_status_count`）：只发送 `zoneId`、`categoryId`、`groupBy`（`buildStockInventoryQuery`），不发送 `startDate/endDate/readerType`。
     - `/analytics/trend`、`/analytics/heatmap`、`/analytics/rankings/categories`（指标 `filters` 对全部 5 个全局参数均为 `true`）：通过 `buildFlowQuery` 发送全部非空全局参数（`heatmap` 的 `zoneId`、`ranking` 的 `categoryId` 均为契约内参数且必须作为 WHERE 生效）。
     - `/analytics/details/{metricId}`（`buildDetailQuery`）：仅当 `METRIC_META[metricId].filters[dim]` 为 `true` 时才附带对应 `startDate/endDate/zoneId/categoryId/readerType`，下钻参数 `bucket/bucketEnd/weekday/status` 同样只在对应维度 `filters` 为 `true` 时附带。例如下钻 `overdue_open_loan_count`（时点）时即使全局选了窗口，也不向明细接口发送窗口参数。
3. **复合端点逐条目 `FILTER_NOT_APPLICABLE` 与分组调用**：
   - `cards`、`health` 传入不适用参数不会整体 422，而是逐条目返回 `status='FILTER_NOT_APPLICABLE'`、`errorCode='FILTER_NOT_APPLICABLE'`、`value/total=null`、`notApplicableFilters=[...]`。前端卡片渲染为“不适用”卡片（`data-item-status="FILTER_NOT_APPLICABLE"`，显示“不适用”和具体参数名，**不显示 0**、不可点击下钻）。
   - 为避免默认窗口下把时点卡片/时点比率全部刷成“不适用”，前端遵循 `metrics.yaml#dashboardComposition` 用 `metricIds` 分组调用复合端点：
     - 卡片 3 个并行请求（全部指向 `/analytics/cards`，均只带 `metricIds` 与适用参数）：
       1. 时点组 `metricIds=copy_total,on_loan_copy_count,open_loan_count,overdue_open_loan_count,overdue_open_reader_count`：只带 `zoneId/categoryId/readerType`（不带窗口），故 `readerType` 选中时 `copy_total` 按契约逐条显示“不适用”，其余时点卡正常计算。
       2. 窗口组 `metricIds=loan_out_count,return_count,overdue_returned_count,returned_on_time_count,active_reader_count,loans_per_active_reader`：带全部非空全局筛选（含窗口）。
       3. 读者档案组 `metricIds=reader_type_count`：只带 `readerType`（阅览区/分类/窗口不适用该指标，故不传）。
     - 运营健康 2 个并行请求（指向 `/analytics/health`）：
       1. 时点比率组 `metricIds=on_loan_rate,overdue_open_rate`：带 `zoneId/categoryId/readerType` 不带窗口（`on_loan_rate` 在选 `readerType` 时逐条显示“不适用”，符合契约 `readerType` 对分母 `copy_total` 不适用的规则）。
       2. 窗口比率组 `metricIds=return_on_time_rate`：带全部非空全局筛选。
     - 分组响应仅合并服务端返回的 `items`（按 `metricId` 去重、保持原对象不改字段），两组 `metricVersion`/`asOf` 同源一致，请求 URL 全部展示在对应区块底部。
4. **未声明参数校验**：Mock 服务端同样执行契约 `undeclaredParameter` 规则——除 Mock 测试专用的 `__*` 故障参数外，收到端点未声明 query 参数返回 **422 `VALIDATION_ERROR`**（`details.field` 指明参数名），证明前端在 Mock 与真实模式下都不会靠“后端忽略”蒙混过关。

---

## 2. 全局状态、URL 参数与筛选联动

### 2.1 URL 参数表（`src/dashboard.ts`）

使用 `history.pushState` 写入 URL，监听 `popstate` 支持浏览器前进/后退；刷新、复制到新标签页均通过 `parseDashboardState` 完整恢复。默认值为 `startDate=2026-11-01`、`endDate=2026-12-01`、`granularity=day`、`groupBy=none`、`page=1`、`pageSize=10`、`view=dashboard`、`fault=none`，默认值在 URL 中省略。

| 参数 | 默认值 | 取值与作用 | 是否发送到后端 API |
| --- | --- | --- | --- |
| `view` | `dashboard` | 白名单 6 视图：`dashboard/circulation/books/copies/readers/inventory` | 否（决定页面挂载） |
| `startDate` / `endDate` | `2026-11-01` / `2026-12-01` | 左闭右开时间窗；空串表示未指定（endDate 服务端默认 `2026-12-01`，最大 `2026-12-01`） | 仅向适用该窗口的端点/指标发送 |
| `zoneId` / `categoryId` / `readerType` | 空 | 阅览区、一级分类、读者类型（`student/staff/public`） | 仅向适用该维度的端点/指标发送 |
| `granularity` | `day` | `day` 或 `month`，趋势分桶粒度 | 是（`trend.granularity`） |
| `groupBy` | `none` | 库存分组 `none/zone/category`（库存分析管理页另支持 `status`） | 是（`inventory.groupBy`） |
| `fault` | `none` | `none/delay/empty/500/timeout`（仅 Mock 转换为 `__delay` 等 Mock 参数） | 仅 Mock 模式转为 Mock `__*` 参数 |
| `hlZone` / `hlDay` | 空 / `null` | 热力图视觉高亮单元格（返回上级后保持，I-4） | `hlDay` 不直接作 API 参数（见 `drillWeekday`） |
| `drillWeekday` | `null` | 当前明细下钻请求的 ISO 星期（1..7），独立于高亮状态 | 映射为明细声明参数 `weekday`（仅对支持 weekday 的指标） |
| `detailMetric` / `drillSource` | 空 | 明细 metricId 与来源（`card/trend/heatmap/ranking/inventory/health`） | `detailMetric` 作路径参数；`drillSource` 不上送 |
| `drillLabel` | 空 | 明细标题展示文本 | 否 |
| `drillCategory` / `drillZone` | 空 | 下钻对明细的维度覆盖（仅作用于明细，不篡改全局筛选栏） | 按指标适用性映射为明细 `categoryId` / `zoneId` |
| `drillStatus` | 空 | 库存状态筛选下钻状态 | 按指标适用性映射为明细 `status` |
| `bucket` / `bucketEnd` | 空 | 趋势桶子区间（月桶带 `bucketEnd` 次月起点；日桶用 `bucket` 当日） | 按指标适用性映射为明细 `bucket` / `bucketEnd` |
| **`expectTotal`** | `null` | **前端记录的被点图表/卡片参考值**（来自所点响应值，用于刷新与跨标签后仍能核对 total 一致性） | **永不发送到 API**（由白名单与显式构造双重保证） |
| `page` / `pageSize` | `1` / `10` | 明细分页参数 | 是（明细 `page`、`pageSize`） |

**示例可复现 URL**（点击夹具热力图 `Z01 · 周五` 格值 1 的实际地址）：
```
/?hlZone=Z01&hlDay=5&drillWeekday=5&expectTotal=1&detailMetric=loan_out_count&drillSource=heatmap&drillLabel=...&drillZone=Z01
```
浏览器实际发出的明细请求为（注意 `hlDay`、`expectTotal`、`drillSource`、`drillLabel`、`view` 均不上送）：
```
GET /api/v1/analytics/details/loan_out_count?page=1&pageSize=10&startDate=2026-11-01&endDate=2026-12-01&zoneId=Z01&weekday=5
```

### 2.2 联动批次与回显来源

- `startDate/endDate/zoneId/categoryId/readerType/granularity/groupBy/fault` 任一变化时，`DashboardView` 的同一 watcher 同时触发库存汇总、3 组卡片、趋势、热力图、排行和 2 组健康的并行请求。库存请求虽不携带不适用的窗口/读者类型参数，但每次筛选变更都会重新发出（区域/分类参数随筛选改变），并在库存区底部显示“时点库存未携带不适用参数”的说明条。
- 页面“模拟数据”标签来自卡片 `dataLabel`（回退 `/meta/dataset.dataLabel`），数据截至日来自卡片/库存响应 `asOf` 或 `/meta/dataset.cutoffAt`，指标版本来自响应 `metricVersion`，均不使用浏览器当前时间。
- 明细中的“服务端筛选回显”与“服务端下钻回显”只来自服务端响应对象 `filters` 与 `drill`，本地请求参数与参考值只用于一致性比对和单独标注的参考标签。

---

## 3. 逐图交互规格表

每张 ECharts 图都支持：**鼠标点击图形下钻**、**聚焦图表容器按 Enter 下钻默认项**；热力图与排行底部另提供原生 `<button>` 快捷列表供键盘 Tab 精确选择非零单元格/具体分类。

| 图表 / 区块 | 请求与 metricId | 联动维度与契约处理 | 下钻路径（只发送声明且适用参数） | 返回层级与返回后状态 | 专有 URL 参数 | 三态触发要点 | 键盘行为 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| **指标卡片区**（12 张卡片，按时点/窗口/档案分组请求 `/analytics/cards`） | `/analytics/cards?metricIds=...` | 时点组不传窗口；`readerType` 对 `copy_total` 等逐条目由服务端返回 `FILTER_NOT_APPLICABLE` | 仅当 `card.status !== 'FILTER_NOT_APPLICABLE'` 且 `METRIC_META[card.metricId].drillable` 为 `true` 时渲染为按钮；点击后 `detailMetric=card.metricId`，`expectTotal=card.total`（卡片服务端明细行数参考值）。比率卡 `loans_per_active_reader` 不可直接下钻 | 返回 `section-cards`，保留全部全局筛选 | `detailMetric`、`drillSource=card`、`drillLabel`、`expectTotal`、`page`、`pageSize` | 加载骨架；注入空集时显示卡片空态；500/超时显示带 `data-error-kind` 的错误条与重试按钮，不显示旧卡片值 | 原生 `<button>`，Tab 聚焦 Enter 点击 |
| **分区一：馆藏总览** | `/inventory/summary`（仅带 `zoneId/categoryId/groupBy`） | `zoneId/categoryId` 生效；窗口与 `readerType` 对时点库存汇总不适用（不发送，显示说明条；在借卡片按契约处理 `readerType`） | 点击状态柱条/分组段：`on_loan` 状态下钻 `on_loan_copy_count`（不带 `status` 参数，因该指标 `status` 不适用），其他状态（如 `available`）下钻 `copy_status_count` 带 `status`；分组柱按 `groupBy` 附加 `drillZone`/`drillCategory`；`expectTotal` 取所点柱值 `params.value` | 返回 `section-inventory`，保留筛选与 `groupBy` | `detailMetric`、`drillSource=inventory`、`drillStatus`（或空）、`drillZone`/`drillCategory`（分组时）、`expectTotal` | 分组计数全为 0（如 Z03）显示库存空态；注入空集/500/延迟/超时同全局三态 | 聚焦图表按 Enter 下钻首个非零状态（`on_loan` 优先映射在借册明细） |
| **分区二：借阅趋势** | `/analytics/trend`（5 个全局参数全适用 + `granularity`），响应含完整桶序列与 `totals` | 5 个全局筛选全部生效 | 点击借出系列桶（系列 0）→ `loan_out_count` 明细，传 `bucket=bucketStart`（月桶另传 `bucketEnd=次月 1 日`）；点击归还系列桶（系列 1）→ `return_count` 明细；`expectTotal` 取该点 `loanOutCount` 或 `returnCount` | 返回 `section-trend`，保留全局筛选与粒度 | `detailMetric`、`drillSource=trend`、`bucket`、`bucketEnd`（月桶）、`expectTotal` | `totals.loanOutCount` 与 `totals.returnCount` 全 0 或 items 为空时显示空态（不显示全 0 假趋势线） | 聚焦图表 Enter 下钻首个 `loanOutCount>0` 桶 |
| **分区三：阅览区 × 星期热力图** | `/analytics/heatmap`（5 个全局参数全适用且 `zoneId` 已声明并作为 WHERE 生效） | 5 个全局筛选全部生效 | 点击单元格（或下方非零格 `<button>`）→ `loan_out_count` 明细，传 `zoneId=drillZone` 与 `weekday=drillWeekday`（契约声明参数）；`expectTotal` 取该格 `loanOutCount` | 返回 `section-heatmap`，**保留 `hlZone/hlDay` 红框高亮**（I-4）；可在热力图底部点“清除高亮” | `detailMetric=loan_out_count`、`drillSource=heatmap`、`drillZone`、`drillWeekday`、`hlZone`、`hlDay`、`expectTotal` | 单元格为空/全 0 或注入空集显示热力空态 | 聚焦图表 Enter 下钻第一个非零格；底部 `<button>` 可 Tab+Enter 精确选格 |
| **分区四：热门分类排行** | `/analytics/rankings/categories`（5 个全局参数全适用，`categoryId` 已声明且生效） | 5 个全局筛选全部生效（若全局已选 `categoryId` 则排行只显示该类一行） | 点击柱条或“第 N 名”按钮 → 下钻 `loan_out_count` 明细并传 `categoryId=drillCategory`（`drillCategory` 不污染全局筛选栏），`expectTotal` 取该行 `loanOutCount` | 返回 `section-ranking`，排行恢复原有多行展示 | `detailMetric=loan_out_count`、`drillSource=ranking`、`drillCategory`、`expectTotal` | 无借出分类时 `items=[]` 空态 | 聚焦图表 Enter 下钻第 1 名；分类 `<button>` 可 Tab+Enter |
| **分区五：运营健康比率** | `/analytics/health` 分组调用（时点组 `on_loan_rate,overdue_open_rate` 不带窗口；窗口组 `return_on_time_rate` 带窗口） | 时点比率按 asOf（`on_loan_rate` 遇 `readerType` 显示“不适用”）；窗口比率按窗口 | 不直接下钻比率（契约 `METRIC_NOT_DRILLABLE`）；点击“分子明细”或柱子 → 下钻 `METRIC_META[id].numeratorMetric`（`on_loan_copy_count` / `overdue_open_loan_count` / `returned_on_time_count`），`expectTotal` 取服务端 `numerator` | 返回 `section-health`，保留筛选 | `detailMetric=<分子id>`、`drillSource=health`、`expectTotal` | 当所有比率项均为 `FILTER_NOT_APPLICABLE` 或分母为 0（如 Z03）时显示健康空态并解释原因；部分不适用时仅绘制有效比率柱并在底部列出各不适用项参数名 | 聚焦图表 Enter 下钻首个有效比率的分子 |
| **明细分页下钻面板** | `GET /analytics/details/{metricId}` | 全局筛选按指标适用性发送 + `bucket/weekday/status` 按适用性发送 | 下钻深度为 1 层；翻页改 `page/pageSize` 重新请求并写回 URL | 按“返回上级 (Esc)”或全局 Esc → 清除下钻与 `expectTotal`/`drillWeekday` 参数，保留全局筛选与热力高亮，焦点移回来源分区容器 | `page`、`pageSize` | 明细 `total=0`（且无一致性告警）显示“空明细：total = 0”；`FILTER_NOT_APPLICABLE/METRIC_NOT_DRILLABLE` 显示专用“不支持”提示且无数字 total；200 但回显/total 不一致时显示黄色告警区但如实保留服务端数据展示；加载/5xx/超时按各自类别显示 | 分页控件原生 Tab/Enter；Esc 返回上级（下拉展开时先关下拉） |

---

## 4. 指标口径与一致性在前端的安全边界

1. 卡片 `value/total/numerator/denominator`、健康 `value/numerator/denominator`、排行 `total`、热力 `total`、库存 `statusCounts/conservation` 均直接来自服务端响应；比率只在显示时格式化为百分比。
2. 去重指标不做分桶求和；比率指标不做跨桶平均或求和；`FILTER_NOT_APPLICABLE` 条目绝不写成 0，也不隐藏（显示具体 `notApplicableFilters` 参数名）。
3. `expectTotal` 只是前端把**用户刚点击的那个响应值**暂存在 URL 中用于核对响应一致性，**不参与计算业务指标**，也不作为修改明细 total 的依据（页面明细 total 始终显示服务端返回值，不一致时加告警）。
4. 明细排序由服务端按 `metrics.yaml#detailSort` 执行；Mock 使用与 SQLite/Python 一致的字节序字符串升序（`<`/`>` 比较而非 `localeCompare`）和稳定主键次序（修复 MO-09 字典序不一致问题）；Mock 返回的 Loan 对象完整包含 required 字段 `bookId`（修复 MO-01）。

---

## 5. 三态触发、超时预算与恢复操作手册

### 5.1 经协商提案的请求超时预算（与 `visual-trial.md` §4.4 一致）

| 预算项 | 数值 | 来源/配置 | 用途与边界说明 |
| --- | --- | --- | --- |
| **常规 API 查询客户端超时预算** `REQUEST_TIMEOUT_BUDGET_MS` | **默认 3000 ms**（合法范围 500–120000 ms） | 构建/启动环境变量 `VITE_REQUEST_TIMEOUT_MS`（例如 `VITE_REQUEST_TIMEOUT_MS=6000`），未设置时取 3000 ms | 设计依据：G-7 正式性能目标为汇总筛选 p95≤500 ms、明细 p95≤300 ms、首屏数据 p95≤2 s；3 s 为首屏数据目标提供 50% 余量，作为交互查询“长时间未响应”的故障检测上限。**它不是性能通过阈值，也不替代参考机 p95 压测**。当前正式规模后端若存在 4–12 s 慢查询，会按此预算触发“客户端超时（疑似性能不足）”，这属于如实暴露性能不达标 |
| **超时故障注入演练预算** `TIMEOUT_FAULT_BUDGET_MS` | **2500 ms**（常量） | `api.ts` 中当请求带 `fault='timeout'` 时自动采用 | 仅为让走查人员在 2.5 s 左右看到超时态而设（Mock 服务端挂起默认 15 s），UI 选项文案已标明“2.5s 后客户端中止” |

> 会签状态：该预算数值是本节点针对审查意见提出的**试运行协商提案**（会签关联方：产品、后端、前端、测试，关联争议 I-R2-3、I-R4-2、I-R2-6 与待确认项 P-10），在正式契约冻结前请会签确认或调整。预算本身可通过环境变量调整而无需改代码。

### 5.2 三类“失败/未成功”的区别展示（`getErrorCategory` + `explainError`）

| 类别 `data-error-kind` | 触发条件 | 页面标签与颜色 | 关键文案要点（必须可区分） |
| --- | --- | --- | --- |
| `server-5xx` | 收到 HTTP 状态码 ≥500 的响应（后端返回 `INTERNAL_ERROR` 或 Mock 注入 `MOCK_INJECTED_ERROR`） | 红色标签：`后端 5xx 错误响应（已收到 HTTP 响应）` | “已收到后端返回的 HTTP 5xx 错误响应（服务端明确报告失败，非客户端超时）”，展示服务端 `requestId`，恢复后点重试清除 |
| `client-timeout` | 超过超时预算未收到响应，客户端 `AbortController` 中止（`code=REQUEST_TIMEOUT`，`HTTP 0`） | 琥珀色标签：`客户端超时超预算（未收到 HTTP 响应，疑似性能不足或挂起）` + 独立标签显示 `超时预算 X ms / 已等待 Y ms` | 明示“未收到服务端任何 HTTP 状态码，绝非 HTTP 5xx 响应”；列出三种可能（后端聚合/查询性能不足、请求阻塞、注入超时延迟），说明仅凭客户端超时无法二选一，需对照后端日志 |
| `network-unreachable` | fetch 直接拒绝（连接被拒绝/重置、服务未启动，`code=NETWORK_UNREACHABLE`） | `网络/连接不可达（服务未启动或连接被重置）` | 说明未收到任何 HTTP 响应、属连接层失败，提示启动本地服务或检查 `VITE_API_BASE` |
| `filter-na` / `not-drillable` | 服务端返回 422 `FILTER_NOT_APPLICABLE` / `METRIC_NOT_DRILLABLE` | 浅黄色专用提示块（明细为 `detail-unsupported-notice`），不是红色崩溃报错 | 明确哪一项参数不适用或指标不可下钻，说明契约“不适用不等于忽略”，不展示可误解的明细 total |

### 5.3 三态手工复演步骤

| 状态 | 页面操作（推荐） | 直接请求/curl 验证 | 预期表现 | 恢复与预期 |
| --- | --- | --- | --- | --- |
| **加载态** | 顶部 Mock 注入下拉选 `本地延迟 1800ms（加载态）` | `GET /api/v1/analytics/trend?__delay=1800` | 约 1.8 s 内显示骨架、`正在加载` 和旋转图标；旧图表数据清空不闪烁；`__delay` 是 Mock 故障参数（真实模式不加） | 切回 `正常响应（不注入）`，全部区块恢复 ready |
| **空数据态（业务筛选）** | 点击预设按钮 `无结果组合（Z02 + 文学 + staff）`；或 `零分母阅览区（Z03）` | `GET /api/v1/analytics/details/loan_out_count?startDate=2026-11-01&endDate=2026-12-01&zoneId=Z02&categoryId=C01&readerType=staff` | 返回 **HTTP 200、`total=0`、`items=[]`**；趋势/热力图/排行显示空态；点借出卡片明细显示 `total = 0` 与“空明细：total = 0”（无告警）；Z03 显示库存/健康分母为 0 空态与卡片 0 | 点 `恢复默认` 恢复默认筛选 |
| **空集注入态** | 故障下拉选 `注入空集（空态）` | `GET /api/v1/analytics/cards?__empty=1` | 图表与卡片显示注入空集空态 | 切回 `正常响应` 自动重查恢复 |
| **HTTP 500 错误态（UI 注入）** | 故障下拉选 `注入 HTTP 500（错误态）` | `GET /api/v1/analytics/heatmap?__status=500` | 错误块 `data-error-kind="server-5xx"`，显示红色 5xx 标签、`MOCK_INJECTED_ERROR`、`HTTP 500`、requestId；canvas 隐藏不显示旧图 | 切回 `正常响应` 后错误全部消失 |
| **HTTP 500 后端级注入 + 重试按钮** | 控制台 `fetch('/api/v1/__mock/fault',{method:'POST',body:JSON.stringify({status:500})})`，点“手动重试”；再设 `status:0`，点图表内 `重试请求` | 独立 `npm run mock` 服务可直接停止进程（产生 `network-unreachable`）再重启后点重试 | 故障时错误；后端恢复后不改筛选点重试，整页恢复 | 已自动化验证通过 |
| **超时错误态** | 故障下拉选 `注入超时（2.5s 后客户端中止）` | `GET /api/v1/analytics/cards?__timeout=1`（默认挂起 15 s，支持 `__timeoutDelay` 指定挂起毫秒数） | 约 2.5 s 后出现 `data-error-kind="client-timeout"` 提示块，显示 `超时预算 2500 ms`、实际已等待毫秒（如约 2508 ms）和“非后端 5xx”说明 | 切回 `正常响应` 后错误全部消失 |

---

## 6. 键盘与焦点行为规范

| 操作 | 实现与预期 |
| --- | --- |
| **Tab 焦点可见** | 全局 `:focus-visible` 3px `#b54708` 轮廓；左上角 `跳转到主内容` skip-link；所有原生按钮、输入、下拉、分页和图表容器（`tabindex="0"`）均可 Tab 到达 |
| **Enter 提交筛选** | 全局筛选为原生 `<form @submit.prevent="submitFilters">`，在起止日期输入框中按 Enter 提交筛选并刷新整批图表；下拉内 Enter 由 Element Plus 处理选值 |
| **Enter 触发下钻** | 图表容器聚焦后按 Enter 下钻默认目标；卡片按钮、分类按钮、热力格快捷按钮均为原生 `<button>`，Enter 原生触发 |
| **Esc 返回下钻上级** | `attachDashboardKeyboard`（`src/dashboard.ts`）监听全局 keydown：仅在下钻打开且没有 Element Plus 下拉框展开时触发，清除下钻与 `expectTotal` 参数（保留全局筛选与热力高亮），pushState 更新 URL 并把焦点移回来源分区（`section-cards/section-trend/...`） |
| **数据截至日来源** | 页面顶部 `数据截至 ...` 与 `asOf` 标签均读取服务端响应（`/meta/dataset.cutoffAt` 或分析响应 `asOf`），前端业务代码无 `Date.now()` / `new Date()`（V-15 自动扫描 0 命中） |

---

## 7. 业务管理表单与冲突验证矩阵

导航固定 6 项：`运营驾驶舱`、`借阅归还`、`图书书目`、`馆藏册`、`读者档案`、`库存分析`。

写请求统一由 `api.ts` 添加 `Idempotency-Key`（默认 `crypto.randomUUID()`，或表单指定键）和 `Content-Type: application/json`；非 2xx 响应统一解析 `Error` 体为 `ApiError`，`ResultNotice.vue` 展示稳定 `error.code`、HTTP 状态、`requestId`、幂等键与中文原因提示。

| 页面 / 表单 | 接口 | 正常路径（本节点实测） | 冲突 / 越界路径与预期 | 实测结果与证据 |
| --- | --- | --- | --- | --- |
| **办理借出** | `POST /loans` | R03 借 K02（`2026-11-30T12:00:00+08:00`）→ 201 返回含 `bookId` 的 Loan；立即查 `/inventory/summary` 由 available 1 / on_loan 4 变为 **0 / 5** | 同幂等键重放 → 同单返回并带 `Idempotent-Replayed: true`、总数不变；同键异请求 → **409 `IDEMPOTENCY_KEY_CONFLICT`**；在借册冲突 → 409 `COPY_NOT_AVAILABLE`；受限读者 → 409 `READER_RESTRICTED`；时间 `2026-12-01T00:00:00+08:00` → **422 `BUSINESS_TIME_OUT_OF_RANGE`** | 全部通过；`screenshots/circulation-conflicts.png` |
| **并发抢借同一册** | 2 个不同幂等键并发 `POST /loans` | 点击 `并发抢借同一册测试` | 恰好 1 个 201 + 1 个 409 `COPY_NOT_AVAILABLE`，库存守恒保持 true | 通过（UI 结果文本断言“1 个成功”） |
| **归还与重复归还** | `POST /loans/{loanId}/return` | 对 active 借阅点“归还” → 200 `returned`、册件 `available` | 在已归还表点“再次归还” → **409 `LOAN_ALREADY_RETURNED`** 且数据不变；越界归还时间 → 422 | 通过 |
| **读者档案编辑（受限）** | `PUT /readers/{readerId}/restriction` | 弹窗改受限开关、原因、`businessAt` → 200 更新列表 | 将 R03 设受限后点行内“试借出（受限拦截）” → **409 `READER_RESTRICTED`**；解除后恢复。R03 初始有逾期在借 L0004 但 `restricted=false`（验证逾期不自动受限 BR-1） | 通过；`screenshots/reader-restriction-409.png` |
| **读者注册** | `POST /readers` | 唯一证号/模拟姓名/类型/上限/时间 → 201 | 重复证号 → **409 `READER_CARD_DUPLICATE`** | 通过 |
| **馆藏册登记与状态处置** | `POST /copies`；`POST /copies/{copyId}/transitions` | 唯一条码登记 → 201 `available`；状态迁移合法时 200 返回 `historyEntry`（遗失级联 `cascadedLoanId` 与 `cascadedLoanStatus`） | 重复条码 → 409 `COPY_BARCODE_DUPLICATE`；对在借册点“试损坏”或“对在借册登记损坏” → **409 `ILLEGAL_TRANSITION`** | 通过；`screenshots/copies-register-transition-conflicts.png` |
| **书目编目** | `POST /books` | 唯一 ISBN 编目 → 201 | 重复 ISBN → **409 `BOOK_ISBN_DUPLICATE`** | 通过 |
| **库存分析页** | `GET /inventory/summary` | 分组切换、五态表与 `balanced=true` 守恒条 | 管理页自身只传 `zoneId/categoryId/groupBy`，不会触发不适用 422 | 通过 |

---

## 8. 本节点已执行的走查证据（返工后轮次，开发机预检）

### 8.1 执行环境与命令

- OS：Windows 开发机；Node `v24.18.0`，npm `11.16.0`。
- 浏览器：**Microsoft Edge `159.0.4402.78`**（headless，`playwright-core@1.49.1`；本机未安装 Chrome，正式 Chrome/Edge 矩阵未执行）。
- 数据集：控制夹具 `fixture`（`asOf=2026-11-30T23:59:59+08:00`，`metricVersion=1.0.0-trial`）。
- 执行过的命令与结果：
  1. `python contracts/trial/check_contracts.py --evidence-ref 70fc2c6` → **退出码 0**（`errors: []`，结构 185、筛选模型 73、控制查询 29、扫描组合 144 / 断言 1188、`openapi-spec-validator: passed`）。注：不带 `--evidence-ref` 时脚本按当前隔离工作树核对追踪矩阵证据路径，会提示其它后端/集成/部署节点文件不在本前端分支工作树（属于跨节点分支隔离现象，非本节点文件缺失）。
  2. `npm run typegen` → 重新生成 `openapi-types.ts` 与 `openapi-meta.ts`。
  3. `npm run test:mock` → **7 大组断言在直连引擎与独立 HTTP 服务上全部通过**：覆盖官方 **29 条 `controlExpectedByQuery`**、**144 组 RC-9 同筛选组合（>600 项一致性断言）**、未声明参数 422、`FILTER_NOT_APPLICABLE` / `METRIC_NOT_DRILLABLE`、Loan.bookId、`filters/drill` 回显、借还/幂等/并发/乱序保护/守恒、受限与唯一性、四类故障注入。
  4. `npm run build` → `vue-tsc --noEmit && vite build` 通过（含新契约类型）。
  5. `npm run test:e2e`（`scripts/walkthrough.mjs`，使用本机 Edge）→ **dev 42 项 + preview 4 项 = 46 项检查全部通过，失败 0 项，未捕获 JS 异常 0，外部网络请求 0**。
  6. 离线缓存安装复验 → 干净临时目录、registry 指向不可达回环 `http://127.0.0.1:9/` 下 `npm ci --offline` 退出码 **0**，随后离线 `npm run build` 退出码 **0**；锁文件 SHA-256 见 `cli-and-offline-cache.json`。

### 8.2 针对审查问题的实测断言明细（原始 JSON 摘录）

以下断言结果可直接在 `frontend/reports/trial/walkthrough-results.json` 的 `devSuite.checks` 中检索：

1. **合规 Mock 下热力图下钻精确一致**
   - 打开 `Z01 × 周二`（默认第一个非零格，格值 1）后 URL 含 `drillWeekday=2&expectTotal=1&drillZone=Z01`；实际明细请求为 `/api/v1/analytics/details/loan_out_count?page=1&pageSize=10&startDate=2026-11-01&endDate=2026-12-01&zoneId=Z01&weekday=2`（**无契约外参数**）；`detail-total = 1`，`detail-consistency-warning` 数量为 **0**，服务端 drill 回显 `weekday=2`。
   - 单独打开 `Z01 × 周五`（`Z01-5`）→ 实际明细请求末条为 `.../details/loan_out_count?page=1&pageSize=10&startDate=2026-11-01&endDate=2026-12-01&zoneId=Z01&weekday=5`，`total = 1`。
2. **模拟“旧后端忽略 weekday 且 total 不一致”（Playwright route 注入）**
   - 注入响应：HTTP 200，`total: 8`，`filters: {startDate:'2026-11-01', endDate:'2026-12-01', zoneId:null, categoryId:null, readerType:null}`，无 `drill` 字段。
   - 实测页面结果（`pass: true`）：
     - `server-filter-echo` 实际文本为 `startDate=2026-11-01 / endDate=2026-12-01 / zoneId=null / categoryId=null / readerType=null` —— **含 `zoneId=null` 且不含本地请求的 `Z01`**（零混入）；
     - `detail-consistency-warning` 区域同时显示 **3 条明确告警**：①“服务端未确认按请求的下钻维度过滤（drill 回显缺失或不一致）：weekday 请求 5，服务端回显 null”；②“服务端 filters 回显未体现已发送的筛选参数：zoneId 请求 Z01，响应 filters 为 null”；③“明细 total（8）与所点图表/卡片参考值（1）不一致”（`expectTotal=1` 随刷新从 URL 恢复并生效）。
     - 证据截图：`screenshots/rework-backend-mismatch-warning.png`。
3. **模拟“服务端 422 FILTER_NOT_APPLICABLE”**
   - 实测出现 `detail-unsupported-notice` 专用提示块（含 `FILTER_NOT_APPLICABLE` 说明和 `requestId: review-sim-422`），`detail-total` 标签为 `total = …`（未展示不一致数字）。
   - 证据截图：`screenshots/rework-filter-not-applicable-notice.png`。
4. **恢复真实 Mock**
   - 取消拦截并刷新后，`detail-consistency-warning` 数量为 **0**，`total` 恢复为 `1`（与格值一致）。
5. **超时 vs 5xx 区分**
   - `fault=timeout` 时所有图表错误块带 `data-error-kind="client-timeout"`（实测 5 个），文案含“非后端 5xx”“绝非 HTTP 5xx 响应”和 `超时预算 2500 ms`（实测 `已等待 2508 ms`）；切回正常响应后错误归零。
   - 常规默认预算 `REQUEST_TIMEOUT_BUDGET_MS` 实测为 `3000`（ms）。
6. **全量请求白名单审计**
   - 走查脚本读取上游 `openapi.yaml` 核对全程浏览器发出的所有 GET 请求 URL：不在声明列表中的参数请求数 `undeclaredRequests = []`，前端白名单拦截告警 `apiContractWarnings = []`。

### 8.3 排除项入口扫描（V-14 前端部分）

自动扫描导航菜单（`运营驾驶舱`、`借阅归还`、`图书书目`、`馆藏册`、`读者档案`、`库存分析`）与页面全部 `<button>` 文案，对以下词命中 **0**：预约、续借、罚金、赔偿、支付、登录、分馆、调拨、在途、阅读时长、满意度、到馆人次、读者自助。路由 `view` 参数采用白名单解析，未知值回落 `dashboard`。
原始文件：`frontend/reports/trial/exclusion-scan.json`、`walkthrough-results.json`、`browser-requests.json`。
