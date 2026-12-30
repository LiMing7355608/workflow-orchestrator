# 馆员界面视觉规范与试运行走查清单

> 状态：**试运行视觉基线与预检记录（返工修订轮次，非正式 T10 验收报告）**。
> 关联上游口径：人工裁决 G-8、`docs/trial/scope-and-decisions.md`（I-R2-6、R6-1、P-01、P-02、P-04、P-09、A-15、A-16）、`contracts/trial/openapi.yaml`（修订后 `x-filter-model`）与计划书 T6/T8/T10。
> **边界声明**：本节点只在本工作区开发机上完成 headless Edge 视觉预检。**正式干净 Windows 参考机、正式交付包、100% 缩放最大化窗口、Chrome/Edge 双浏览器矩阵与实机逐屏走查截图由后续集成验收节点（T10）采集判定。** 开发机预检结果不写成正式通过结论；本轮新增的“服务端不支持维度/明细不一致/客户端超时”提示块也已纳入样式与对比度检查。

---

## 1. 默认主题与待确认口径

| 项 | 试运行设定 | 状态与争议关联 |
| --- | --- | --- |
| **默认主题** | **浅色主题（Light）**：背景 `#eef2f8`，面板 `#ffffff`，主色 `#1f5eff`；告警/不支持提示块采用浅黄 `#fffaf0`（或 Element Plus warning 浅底）配深棕文字 | 上游未指定深浅色（P-09 / I-R2-6）。本原型显式锁定浅色并作为试运行默认主题，**待会签确认** |
| **缩放与窗口** | 目标 100% 缩放、最大化窗口；CSS 自适应 | 开发机 headless 用精确 viewport，不等于最大化窗口；正式 T10 在干净机执行 |
| **浏览器口径** | 本机 Edge `159.0.4402.78`（开发机预检）；本开发机未安装 Chrome | R6-1 与 G-8 口径差异待统一（P-04）；T10 记录验收当日精确版本 |
| **对比度门槛** | 正文 ≥ **4.5:1**；大字号（≥18pt 或 ≥14pt 加粗）≥ **3:1**；坐标轴、图例、提示框文字纳入检查 | G-8、I-R2-6 |
| **筛选重绘时间** | 汇总筛选 API p95 ≤ 500 ms；筛选到受影响图表完成重绘端到端 p95 ≤ **1 s**；首屏数据 p95 ≤ 2 s、首屏可交互 ≤ 3 s（P-10 待确认） | **图表交互 100 ms 不作为通过条件**（G-7）；客户端超时预算是故障检测上限而非性能通过标准（见 §4.4） |

---

## 2. 色板、排版与对比度核验

### 2.1 主要颜色令牌与 WCAG 对比度计算值

| 用途 | 前景 / 背景 | 对比度（按 WCAG 相对亮度公式计算） | 门槛判定 |
| --- | --- | --- | --- |
| 标题、主文本 | `#17233b` on `#ffffff` | **15.67:1** | ≥4.5 达标 |
| 正文常规文本 | `#26354d` on `#ffffff` | **12.36:1** | ≥4.5 达标 |
| 次级说明文字 | `#3f4f68` on `#ffffff` | **8.30:1** | ≥4.5 达标 |
| 输入框占位符 | `#53637b` on `#ffffff` | **6.11:1** | ≥4.5 达标 |
| 品牌主按钮（白字） | `#ffffff` on `#1f5eff` | **5.12:1** | ≥4.5 达标 |
| 主按钮 hover（白字） | `#ffffff` on `#1646c4` | **7.76:1** | ≥4.5 达标 |
| plain 主按钮文本 | `#1646c4` on `#eef3ff` | **6.98:1** | ≥4.5 达标 |
| 错误态正文 | `#b42318` on `#fff5f4` | **6.14:1** | ≥4.5 达标 |
| 错误标签 | `#b42318` on `#fdecea` | **5.75:1** | ≥4.5 达标 |
| 深色警告标签（白字） | `#ffffff` on `#9a5b00` | **5.43:1** | ≥4.5 达标 |
| 新增“不适用/不支持”提示块标题（`.na-state`） | `#5c4100` on `#fffaf0` | **9.13:1** | ≥4.5 达标 |
| 新增“不适用/未回显”正文提示（`.na-text`） | `#6b4e00` on `#ffffff`（或在回显条 `#f3f6fc` 上） | **7.74:1**（白底）/ **7.15:1**（回显条底） | ≥4.5 达标 |
| “不适用卡片”数值文字（`.kpi-na .na-value`） | `#4d4200` on `#fbfaf5` | **9.59:1** | ≥4.5 达标 |
| 告警区标题（Element Plus `el-alert--warning` 默认主题） | Element Plus warning 深色文本 | 由 §2.3 axe 全量扫描实测覆盖 | 本轮 axe 已验证无违规 |
| ECharts 轴/图例/visualMap 标签 | `#233047` on `#ffffff` | **13.25:1** | ≥4.5 达标 |
| 热力图最深色块文字 | `#17233b` on `#79adff` | **6.89:1** | ≥4.5 达标 |
| 热力图浅色块文字 | `#17233b` on `#f2f6fc` | **14.45:1** | ≥4.5 达标 |
| 键盘焦点轮廓 | `#b54708` on `#ffffff` | **5.43:1** | 非文本 ≥3 达标 |

### 2.2 新增/修订组件的视觉语义（本轮返工）

- **卡片“不适用”（`.kpi-na`）**：浅米色底、深棕数值文字显示“不适用”（绝不显示 `0`），下方文字列出 `FILTER_NOT_APPLICABLE` 与 `notApplicableFilters` 参数名；该卡片不是 `<button>`，Tab 不会误进入或误下钻。
- **服务端不支持提示（`.na-state` / `detail-unsupported-notice`）**：浅琥珀底 + 深棕标题 + 原因段落 + 错误码/请求号 mono 行 + “返回上级重新选择下钻”和“重试”两个按钮；不再用普通报错样式，也不显示数字 total。
- **一致性告警（`.consistency-alerts`）**：位于明细回显区下方、表格上方的 Element Plus `warning` 警告列表，标题直接点明“drill 回显缺失/不一致”“filters 回显未体现请求参数”或“明细 total（X）与参考值（Y）不一致”，正文说明修订后预期。即使下方展示服务端返回的表格，告警也常驻可见直到服务端结果一致。
- **超时错误态**：复用 `.na-state` 琥珀色样式（区别于红色 `server-5xx`），标题为“请求超过超时预算未返回（非后端 5xx）”，带独立的“超时预算 X ms / 已等待 Y ms”标签，视觉上一眼可区分“后端主动报错（红）”与“客户端超时（琥珀）”。
- **ECharts 提示框**：继续使用 Canvas `renderMode: 'richText'`（白底 `#ffffff`、文字 `#17233b`），避免 DOM tooltip 残留与溢出；因绘制在 canvas 上不被 DOM 版 axe 扫描，T10 人工复核须悬停截图取色。

### 2.3 对比度测量方法

1. **自动扫描**：正式交付包上用 axe DevTools 或 Lighthouse 对第 3 节全部关键视图（包括新出现的 `detail-consistency-warning` 告警状态、`detail-unsupported-notice` 状态、琥珀色超时错误块与 N/A 卡片）运行 color-contrast 规则。本节点开发机预检已用 `axe-core@4.10.3` 扫描 `dashboard`、`readers`、`reader-edit-dialog`、`circulation`、`books`、`copies`、`inventory` 7 个页面/弹窗，`color-contrast` 违规数均为 **0**（`reports/trial/visual/axe-contrast-dev.json`）。
2. **人工抽测**：对 ECharts 坐标轴刻度、图例、visualMap、热力格数字及 richText tooltip 用截图取色核对 ≥4.5:1；对大字号 KPI 数字核对 ≥3:1。
3. **三态与告警文本**：加载骨架文案、空态文案、422 不支持提示、total 不一致 warning 告警文字分别纳入扫描或人工色值核对。

---

## 3. 关键视图清单（“逐屏”范围）

| 编号 | 视图 / 画面 | 触发方式 | 开发机预检截图（`frontend/reports/trial/` 下） | T10 正式干净机实机图像状态 |
| --- | --- | --- | --- | --- |
| V-S01 | 驾驶舱默认全览（分组卡片、五分区、服务端 asOf） | `/` | `screenshots/00-dashboard-default-1920.png` | **待集成验收节点采集** |
| V-S02 | 全局筛选联动（含库存不适用参数说明条） | 选 `Z01`+`student` 等 | `screenshots/01-filter-zone-reader-linked.png` | 待采集 |
| V-S03 | 趋势下钻明细、服务端回显与 URL 复现 | 趋势桶 Enter/点击 → 刷新/新标签 | `screenshots/03-trend-drill-detail.png`、`02-url-restore-new-tab.png` | 待采集 |
| V-S04 | 排行下钻明细 | 点排行 C01（`total=4` 且 `expectTotal` 一致标签） | 复演可得（断言在 `walkthrough-results.json`） | 待采集 |
| V-S05 | 热力图精确下钻与返回高亮保持 | 点 `Z01 · 周五` 等单元格（格值 1 → 明细 1） | 复演可得 | 待采集 |
| V-S06 | 真实无结果筛选空态 | `Z02 + C01 + staff` 预设 | `screenshots/I-6-empty-state.png` | 待采集 |
| V-S07 | 加载态（1800 ms 本地延迟注入） | 故障下拉 `本地延迟` | `screenshots/loading-delay-state.png` | 待采集 |
| V-S08 | **后端 5xx 错误态（红色标识）** | 故障下拉 `HTTP 500` | `screenshots/I-7-http-500-error.png` | 待采集 |
| V-S09 | **客户端超时错误态（琥珀色标识，带预算）** | 故障下拉 `注入超时` | `screenshots/timeout-error-state.png` | 待采集 |
| V-S10 | **服务端忽略下钻维度 / total 不一致告警**（本轮新增） | 旧后端或代理改写明细响应（见 §4.3 触发方式） | `screenshots/rework-backend-mismatch-warning.png` | 正式环境若后端仍忽略参数会自然出现，待集成节点如实记录 |
| V-S11 | **服务端 422 FILTER_NOT_APPLICABLE 专用提示**（本轮新增） | 服务端拒绝不适用下钻参数 | `screenshots/rework-filter-not-applicable-notice.png` | 待采集 |
| V-S12 | 借阅归还表单与 409/422 冲突提示 | 导航“借阅归还” | `screenshots/circulation-conflicts.png` | 待采集 |
| V-S13 | 读者受限编辑与受限借出 409 | 导航“读者档案” → 编辑档案 → 试借出 | `screenshots/reader-restriction-409.png` | 待采集 |
| V-S14 | 馆藏册登记与非法状态迁移冲突 | 导航“馆藏册” | `screenshots/copies-register-transition-conflicts.png` | 待采集 |
| V-S15 | 图书编目、库存分析与排除项无入口 | 导航“图书书目 / 库存分析” | 由 `walkthrough-results.json` 断言覆盖 | 待采集 |

---

## 4. 正式走查矩阵与执行步骤

### 4.1 浏览器 × 分辨率矩阵（G-8）

- 环境：断网干净 Windows 10/11 x64 参考机（P-01 确认后）上的正式交付包构建，**不用 dev server 代替**；100% 缩放、最大化窗口、默认浅色主题（P-09 确认后）；记录 Chrome 与 Edge 精确版本号（P-04 口径统一后）。

| 分辨率 | Chrome 最新稳定版 | Edge 最新稳定版 | 开发机预检（仅 Edge headless viewport） |
| --- | --- | --- | --- |
| **1920×1080**（主基线） | **全量走查**（含 V-S10/V-S11 告警与支持态） | **全量走查** | `scrollWidth=1920=innerWidth` 通过；`visual/dashboard-1920x1080.png` |
| **1280×720** | **全量走查** | 缺陷项在 Edge 复验 | `scrollWidth=1280` 通过；`visual/dashboard-1280x720.png` |
| **1366×768** | **全量走查** | 缺陷项在 Edge 复验 | `scrollWidth=1366` 通过；`visual/dashboard-1366x768.png` |
| **2560×1440** | **全量走查** | 缺陷项在 Edge 复验 | `scrollWidth=2560` 通过；`visual/dashboard-2560x1440.png` |

判定：页面整体 `document.documentElement.scrollWidth <= window.innerWidth`（表格内部横向滚动允许）；无文字截断、图表裁切；新增的“不适用”卡片与告警文字在小视口自动换行不溢出。

### 4.2 图表三态标准触发与截图命名

| 状态 | 触发方法（正式交付包用回环代理注入延迟/失败，或停止后端进程） | 预期 | 文件名规则 |
| --- | --- | --- | --- |
| 加载态 | 本地代理对 `/api/v1/analytics/*` 与 `/api/v1/inventory/*` 注入 ≥1500 ms 延迟，切换全局筛选 | 骨架/旋转反馈可见，旧数据不冒充新数据；到达后替换完成 | `V-S01_loading_{browser}_{res}.png` |
| 空态 | 预置无结果组合 `zoneId=Z02&categoryId=C01&readerType=staff`；另测 `Z03` 零分母 | 空态文案、`total=0`、无负数与伪造 0 比率 | `V-S06_empty_...` |
| 错误态（5xx） | 停止后端或注入 HTTP 500/503 | **红色 5xx 标签**、错误码、requestId、重试按钮；无旧图；恢复后重试错误清除 | `V-S08_server5xx_...` |
| 超时（单列记录） | 代理挂起响应超过客户端超时预算 | **琥珀色客户端超时标签**与超时预算数值，不标为后端 5xx | `V-S09_clienttimeout_...` |

### 4.3 下钻不一致与“不支持”场景的复现与走查方法

- **在 Mock 中验证正常一致**：热力图 `Z01 × 周五`（格值 1）→ 明细 URL 带 `weekday=5&expectTotal=1`，请求 `.../details/loan_out_count?...&weekday=5` → `total=1`、`drill.weekday=5`、无告警。
- **模拟后端不支持/忽略维度（开发机预检脚本已实现）**：拦截 `/api/v1/analytics/details/loan_out_count` 返回无 `drill`、`filters.zoneId=null` 且 `total=8` 的响应 → 必须出现 `detail-consistency-warning` 告警，且 `server-filter-echo` 显示 `zoneId=null` 不含 `Z01`；改拦截为 HTTP 422 `FILTER_NOT_APPLICABLE` → 必须出现 `detail-unsupported-notice` 且 `total = …`。
- **正式环境判定**：若 T7 后端尚未实现契约下钻参数，正式走查出现上述告警属于**如实暴露后端缺陷（阻断对账通过，记入已知问题并交 trial-backend 返工）**，不得标记为“卡片、图表、明细一致通过”。

### 4.4 经协商的请求超时预算与性能测试关系（本轮按审查意见补充）

| 项目 | 约定值（试运行协商提案） | 说明与判定边界 |
| --- | --- | --- |
| 常规查询客户端超时预算 | **3000 ms**（`REQUEST_TIMEOUT_BUDGET_MS`） | 来源：环境变量 `VITE_REQUEST_TIMEOUT_MS` 可覆盖（有效范围 500–120000 ms），默认 3000。依据 G-7 首屏数据 p95 ≤ 2 s 目标预留 50% 余量作为超时故障检测上限 |
| 超时故障演练预算 | **2500 ms**（`TIMEOUT_FAULT_BUDGET_MS`） | 仅用于 `fault='timeout'` 注入演示，配合 Mock 默认 15 s 挂起，在 2.5 s 触发可观察的超时态 |
| 与性能验收门槛的关系 | 汇总 API p95 ≤ 500 ms、明细 API p95 ≤ 300 ms、首屏数据 p95 ≤ 2 s、筛选重绘 p95 ≤ 1 s | **超时预算是“未响应故障的判定线”，不是“达标线”**。请求在预算内返回只说明未超时，不代表 p95 达标；请求触发客户端超时说明超过了预算，可能是性能不达标、后端阻塞或故障注入挂起 |
| 正式报告记录规则 | 每条超时记录必须写明：超时预算（ms）、实测已等待时间（ms）、是否收到 HTTP 状态码（未收到则为 HTTP 0） | **不得把 `client-timeout` 记为后端 5xx 缺陷**；若超时发生在正式规模查询上，应同时关联 T8 性能压测结果（若实测 API p95 超 500 ms / 首屏超 2 s 则判性能不达标）；若要验证后端主动失败，使用停止后端或 HTTP 500 注入 |
| 会签状态 | 待产品、后端、前端、测试会签（关联 I-R2-3 / I-R4-2 / P-10） | 本数值为本节点为消除“8 s 超时混淆 5xx 与性能”而提出的可执行默认预算；会签调整数值时只需改环境变量或 `api.ts` 常量并在两份文档同步 |

### 4.5 筛选重绘端到端测量（正式结论留待参考机）

从筛选变更事件起至受影响图表 ECharts `finished` 事件止（含请求与重绘），按预热 2 轮、正式 3 轮、每轮 100 次记录原始样本，最近秩计算 p95 ≤ 1 s；与 API 汇总 p95 ≤ 500 ms 分开记录。**不把 100 ms 图表交互作为通过条件**。超时触发样本不得当作成功样本丢弃，须单独计数并说明。

### 4.6 键盘与断网检查

- 键盘：Tab 焦点可见（`#b54708` 3px 轮廓）且顺序不丢失；输入框 Enter 提交筛选；图表/按钮 Enter 下钻；Esc 返回上级（下拉展开时先关下拉）；焦点返回来源分区。
- 断网：物理断外网或防火墙仅放行回环（或 DevTools Request blocking 阻断外部域），避免单纯勾选 DevTools `Offline` 把 `127.0.0.1` 本地 API 一并拦截。Network 日志所有资源应为 `127.0.0.1`，无字体/图标/脚本外部请求。

---

## 5. 本地资源来源、构建命令与离线证据

### 5.1 本地资源来源

| 资源 | 锁定依赖 | 打包/加载方式 | 运行时外部请求 |
| --- | --- | --- | --- |
| Vue 运行时 | `vue@3.5.30` | Vite 本地 chunk `assets/vue-*.js` | 无 |
| UI 组件与样式 | `element-plus@2.14.10` | 本地 `element-plus/dist/index.css` 与组件 JS 打包 | 无 CDN |
| 图标 | `@element-plus/icons-vue@2.3.2` | 内联 SVG 组件 | 无 iconfont 字体文件请求 |
| 图表库 | `echarts@5.6.0`（`echarts/core` 按需引入 Line/Bar/Heatmap 等） | 本地 chunk `assets/echarts-*.js` | 无外部脚本或瓦片 |
| 字体 | **系统字体栈** `'Microsoft YaHei', 'PingFang SC', system-ui, sans-serif` | 直接调用操作系统字体 | **零字体网络请求** |
| 图标 favicon | `index.html` 内联 `data:image/svg+xml` | data URI | 无 `/favicon.ico` 外部请求 |
| 类型与契约元数据 | `openapi-typescript@7.13.0` + `scripts/generate-contract-meta.mjs` | 开发期生成 `src/generated/openapi-types.ts` 和 `openapi-meta.ts`（含 `OPENAPI_QUERY_PARAMS` 参数白名单与 `METRIC_META`） | 运行时不依赖契约文件路径或外网 |

### 5.2 构建命令与产物外部地址扫描（本轮返工后实测）

- 构建命令（`frontend` 目录）：`npm run build`（即 `vue-tsc --noEmit && vite build`）。
- 本节点实测产物（`dist/`）：
  - `index.html`（981 B）
  - `assets/index-CfBHrjm4.css`（约 379.2 kB，含 Element Plus 样式与自定义主题）
  - `assets/echarts-BKzmD5N_.js`（约 548.7 kB）
  - `assets/element-CHBToW_e.js`（约 929.2 kB）
  - `assets/index-49eM-0iN.js`（约 129.9 kB）与 `assets/vue-BRbI950F.js`（约 79.6 kB）
- 外部 URL 静态扫描（`reports/trial/visual/dist-url-scan.json`）：全部 `dist` `.js/.css/.html` 共 59 处 `https?://` 命中，去重后仅 4 个字符串：
  1. `http://www.w3.org/2000/svg`
  2. `http://www.w3.org/1999/xlink`
  3. `http://www.w3.org/1998/Math/MathML`
     （以上 3 个为 DOM `createElementNS` 必需的 **W3C XML 命名空间常量**，浏览器从不向其发起网络请求；建议 T10 规程明确豁免 XML namespace 字符串。）
  4. `https://github.com/ecomfe/zrender/blob/master/LICENSE.txt`（zrender **许可证注释**链接，符合“仅允许出现在许可证或注释中”）。
- 外部 CDN/字体/脚本/地图 URL：**0 个**。`vite preview` 浏览器实测所有非 `data:`/`blob:` 请求均为 `127.0.0.1` 回环（`externalRequests: []`）。

### 5.3 本地缓存离线安装与根目录启动复验（返工后新跑）

- 在全新临时目录复制最新 `package.json` 与 `package-lock.json`，将 registry 指向不可达回环 `http://127.0.0.1:9/`：
  - `npm ci --offline --cache <本机 npm 缓存> --no-audit --no-fund` → **退出码 0**（耗时约 18.9 s）；
  - 复制 `tsconfig.json`、`index.html`、`vite.config.ts`、`src/`、`mock/` 后执行 `npm run build` → **退出码 0**（约 19.0 s，离线编译了本轮最新类型与白名单代码）。
- 根目录运行 `npm --prefix frontend run dev` → 回环 `http://127.0.0.1:5173/` HTTP 200，`/api/v1/health` 返回 200 `status=ok`。
- 当前锁文件 SHA-256 与完整结果保存在 `frontend/reports/trial/cli-and-offline-cache.json`（sha256 `c6ba00c2…bfab`，完整值见 JSON 文件）。

---

## 6. 视觉与交互走查检查表（按 G-15 / I-R6-6 六要素记录）

正式报告每条记录包含：**环境、步骤、预期、实际、证据、严重级**。状态说明：`开发机预检通过`（仅开发机参考）与 `待 T10 正式执行` 分开标注，绝不混淆。

| 编号 | 检查项 | 触发/步骤 | 预期 | 本节点状态与证据 | T10 正式状态 |
| --- | --- | --- | --- | --- | --- |
| VC-01 | 默认主题与常驻标签 | 打开首页 | 浅色主题统一；“模拟数据”、数据截至日（服务端来源）常驻 | 开发机预检通过（`00-dashboard-default-1920.png`） | 待正式包执行 |
| VC-02 | Chrome 1920×1080 全量 | 4.1 矩阵 | 无破版/溢出/截断/裁切 | **未执行**（本机无 Chrome） | 待 T10 |
| VC-03 | Edge 1920×1080 正式包最大化全量 | 4.1 矩阵 | 同 VC-02，记录精确版本 | 仅 headless 视口预检通过，不代替正式项 | 待 T10 |
| VC-04 | 其余三视口 Chrome 全量、Edge 缺陷复验 | 4.1 矩阵 | 无横向溢出破版 | 三种视口 headless `scrollWidth == innerWidth` 通过（`viewport-precheck.json`） | 待 T10 |
| VC-05 | 加载态 | 注入本地延迟 | 骨架可见、旧数据不闪烁、响应后替换 | 开发机预检通过（`loading-delay-state.png`） | 待正式代理注入复核 |
| VC-06 | 空态（无结果筛选 / Z03 零分母 / 注入空集） | §4.2 | `total=0`、空态文案、比率不伪造 0 | 开发机预检通过（`I-6-empty-state.png`） | 待 T10 |
| VC-07 | 后端 5xx 错误态 | HTTP 500 注入或停后端（看返回状态） | 红色 `server-5xx` 标签、错误码/requestId、无旧图、重试恢复 | 开发机预检通过（`I-7-http-500-error.png`，全部错误块 `data-error-kind="server-5xx"`） | 待 T10（停真实后端复核） |
| VC-08 | 客户端超时区分展示 | 注入超时挂起 | 琥珀色 `client-timeout` 标签、超时预算与实际等待 ms、明示非 5xx、恢复后清除 | 开发机预检通过（`timeout-error-state.png`，实测预算 2500 ms/等待约 2508 ms） | 待 T10 |
| VC-09 | N/A 卡片与逐条目 `FILTER_NOT_APPLICABLE` | 选择 `readerType` 或查看时点卡/时点比率 | 不适用项显示“不适用”与参数名而非 0；可用项照常计算 | 开发机预检覆盖（`kpi` 与 health 渲染逻辑及自测通过） | 待 T10 截图 |
| VC-10 | **下钻只发送契约内参数** | 全程抓取浏览器 GET 请求 URL 对照 OpenAPI | 所有 query key 均在 OpenAPI 声明内；前端白名单拦截告警为 0 | 开发机预检通过（`undeclaredRequests=[]`、`apiContractWarnings=[]`） | 待 T7 集成复核 |
| VC-11 | **明细 total 与图表值一致 + 不一致时明确告警** | ①合规下钻核对 total==expectTotal；②模拟旧后端返回不一致 total | 合规时 total 相等无告警；不一致/未回显 drill 时出现 `detail-consistency-warning` 且不冒充一致 | 两种路径均在开发机通过（`rework-backend-mismatch-warning.png` 等） | 待与真实后端联调复核 |
| VC-12 | **筛选回显零本地混入 + 422 不支持提示** | ①模拟服务端 filters 回显 null；②模拟 422 FILTER_NOT_APPLICABLE | 回显区只显示响应值；422 显示 `detail-unsupported-notice` 且无数字 total | 开发机预检通过（`rework-filter-not-applicable-notice.png`） | 待 T7 集成复核 |
| VC-13 | axe 对比度自动扫描 | axe 扫描全部页面/弹窗 | 正文 4.5:1、大字号 3:1 违规为 0 | 开发机 7 个页面/弹窗违规 **0**（`visual/axe-contrast-dev.json`）；告警/不支持块色值理论对比度 ≥7.15:1，建议 T10 在触发状态下补扫 | 待 T10 |
| VC-14 | ECharts 文字/tooltip 人工抽测 | 悬停截图取色 | 轴/图例/visualMap/tooltip 文字 ≥4.5:1 | 理论色值计算达标（见 2.1）；canvas richText tooltip 需 T10 人工截图抽测 | 待 T10 |
| VC-15 | Tab / Enter / Esc 键盘操作 | 第 4.6 节步骤 | 焦点可见、Enter 提交与下钻、Esc 返回且保留下钻外筛选 | 开发机自动断言通过 | 待 T10 人工复验 |
| VC-16 | 排除项无入口 | 扫描导航、路由、按钮 | 排除功能 0 入口 | 开发机扫描 0 命中（`exclusion-scan.json`） | 待正式包复扫 |
| VC-17 | 筛选重绘 p95 与首屏性能 | 参考机压测 | p95 ≤1 s 等 G-7 阈值达标（原始样本齐备） | **未实测正式 p95**（开发机不作结论，A-16） | 待参考机确认后执行（P-01） |
| VC-18 | 断网资源加载与外部地址扫描 | 断外网打开 + 静态扫描 | 资源全本地、无外部失败；URL 扫描合规 | 开发机回环请求检查通过、`dist` 扫描已出报告（见 5.2） | 待干净机执行（I-R2-1） |

---

## 7. 遗留视觉与集成风险（移交集成验收节点）

1. **真实后端未完全实现修订契约**：审查发现集成后端仍存在首启失败、乱序状态破坏台账、性能严重超阈以及未实现 `metricIds/weekday/drill` 回显等契约字段的问题。在这些后端问题修复前，正式真实 API 模式下页面将出现 V-S10/V-S11 告警或性能超预算的客户端超时——**这是预期且必要的风险暴露，不应通过放宽前端断言或混入本地回显来“消掉”**。
2. **默认主题 P-09 与浏览器口径 P-04**：浅色默认主题待正式会签；Chrome 与 Edge 版本口径需统一。
3. **W3C XML namespace 字符串与严格 grep**：`dist` 中的 `http://www.w3.org/...` 是命名空间标识常量（非网络请求），建议验收脚本将其列入允许白名单或按注释/许可证同等级豁免，并以浏览器实际网络日志为准。
4. **ECharts richText tooltip 对比度**：canvas 绘制文本需 T10 人工截图抽测补足 axe 覆盖盲区。
