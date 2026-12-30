# Smart Library OS 试运行视觉、交互与性能走查清单（walkthrough.md）

> 状态：可执行走查规程。实测结果、缺陷与正式复验缺口见 `reports/trial/experience.md`；
> 性能原始样本见 `reports/trial/performance-samples.csv`。本文件不将阈值写成已通过成绩。
> 关联争议/假设：`I-R2-6`、`I-R5-5`、`I-R2-3`、`I-R2-1`、`I-R1-1`、`I-R2-4`、`I-R2-5`、`I-R3-1`、
> `I-R3-2`、`I-R4-2`、`I-R6-2`、`I-R6-6`；试运行假设 `A-03/A-04/A-08/A-09/A-12/A-13/A-14/A-16`；
> 口径冲突 `R6-1`（Chromium 最新两大版本）vs `G-8`（Chrome/Edge 最新稳定版）。

---

## 1. 按 app/README.md 启动真实模式应用

以下命令均在仓库根目录的 PowerShell 中执行。为保证种子模板不被走查写入修改，运行时使用独立数据库副本。

### 1.1 构建真实 API 模式前端（仅通过环境配置切换，不改页面源码）

```powershell
npm --prefix frontend ci --offline          # 首次或 node_modules 缺失时（离线缓存）
$env:VITE_API_MODE = "real"
$env:VITE_API_BASE = "/api/v1"
npm --prefix frontend run build             # 输出 frontend/dist
```

校验：`frontend/dist/index.html` 存在；`frontend/dist/assets/*.js` 含 `"/api/v1"`；
构建产物中 `https?://` 仅允许出现在许可证或注释（`http://www.w3.org/2000/svg` 等 XML 命名空间字符串
不产生网络请求，但应列入扫描清单说明）。

### 1.2 准备数据库副本

正式规模原型库（seed=20261228，36 个月，10000 书目 / 50000 册件 / 20000 读者 / 300000 借阅）：

```powershell
python -m experiments.data.generate_trial --seed 20261228 `
  --as-of 2026-11-30T23:59:59+08:00 `
  --output "$env:TEMP\trial-formal-seed.db"
Copy-Item "$env:TEMP\trial-formal-seed.db" "$env:TEMP\trial-walk-formal.db" -Force
```

控制夹具库（用于读者登记→借出→归还→409 冲突→状态迁移等完整手工闭环；正式库不适合破坏性逐笔预期核对）：
由后端夹具装载器生成独立副本：

```powershell
python -c "from pathlib import Path; from backend.seed_trial import seed_database; seed_database(Path.home().joinpath('AppData/Local/Temp/trial-walk-fixture.db'))"
```

### 1.3 启动单进程真实应用

```powershell
$env:LIBRARY_DB_PATH = "$env:TEMP\trial-walk-formal.db"   # 走管理闭环时改为 trial-walk-fixture.db
$env:APP_DIST_DIR = "frontend/dist"
python -m uvicorn app.main:app --host 127.0.0.1 --port 8000
```

启动后可观察行为：
1. `http://127.0.0.1:8000/api/v1/health` → HTTP 200，`{"status":"ok","contractVersion":"0.1.0-trial"}`；
2. `http://127.0.0.1:8000/` → 右上角标签为 `真实 API · /api/v1`，页头显示 `模拟数据` 与
   `数据截至 2026-11-30T23:59:59+08:00`（或夹具同值）；
3. 服务仅绑定 `127.0.0.1`，不监听外部网卡；刷新任意非 `/api/` 前端状态 URL 返回应用页面。

---

## 2. 环境、浏览器与视觉基线规则（I-R2-6）

| 项目 | 走查要求 | 记录方式 |
| --- | --- | --- |
| 浏览器 | 1920×1080：Chrome 与 Edge 最新稳定版全量走查；其余三种视口在 Chrome 全量走查、缺陷在 Edge 复验 | 报告中填写精确版本号（如 Edge `159.x.xxxx.xx`），并记录 R6-1 与 G-8 口径差异 |
| 视口矩阵 | 1920×1080、1280×720、1366×768、2560×1440 | 逐页记录 `innerWidth/innerHeight`、横向滚动、越界、截断、裁切截图/数值 |
| 缩放与窗口 | 100% 缩放（`devicePixelRatio=1`、`visualViewport.scale=1`）、最大化窗口、默认主题（原型暂定浅色 `color-scheme: light`，正式深浅色选型 P-09 待确认） | headless 自动化使用精确 `viewport=screen` + `--force-device-scale-factor=1` + `--start-maximized` 作为最大化等效视口；正式 T10 须在断网干净机以真实有头最大化窗口复核并记录物理缩放 |
| 主题与颜色 | 正文对比度 ≥4.5:1，大字号（≥24px 或 ≥18.66px 且字重≥700，即 WCAG ≥18pt / ≥14pt bold）≥3:1；ECharts 坐标轴、图例、提示框与热力格文字纳入 | axe-core `color-contrast` 全量扫描 + 计算样式抽样 + canvas 截图像素抽样测量；注意 axe 无法自动读取 canvas 像素 |
| 排除项 | 读者自助、预约、续借、罚金、遗失赔偿、支付、多角色/读者登录、多分馆、调拨、在途、跨馆汇总不得出现菜单、按钮或链接入口；阅读时长、满意度、到馆人次不展示 | 扫描可见交互控件文本与链接（不以折叠 `<details>` 内的排除说明文字误判为入口），并扫描 OpenAPI 路径 |

---

## 3. 自动化与手工复演入口

### 3.1 一键测量与采集脚本

```powershell
# 1) API、冷/热缓存、首屏与筛选重绘测量（默认正式 API 组每轮 100 次、预热 2 轮正式 3 轮）
#    浏览器慢指标在开发机默认每轮 5 次（避免 8s 客户端超时级联耗时数小时）；
#    正式参考机复验必须显式传 100，见报告“正式复验缺口”。
python tests/trial_experience/measure.py `
  --samples-per-round 100 --browser-samples-per-round 5 `
  --work-dir "$env:TEMP\opencode\trial-visual-performance"

# 正式参考机全样本量复验：
python tests/trial_experience/measure.py `
  --samples-per-round 100 --browser-samples-per-round 100 `
  --work-dir <独立目录>

# 2) 五张指定截图、I-R5-5、管理闭环、键盘、三态、对比度、四分辨率走查
python tests/trial_experience/run_walkthrough.py
```

`run_walkthrough.py` 自动在 `18801` 启动正式库副本、在 `18802` 启动夹具副本、在 `18880` 启动本机
HTTP 延迟/故障代理（控制端点 `/_proxy_control?mode=normal|delay|error500&seconds=2.6`）、在 `18890`
提供测试停止/启动夹具后端接口，全部仅绑定 `127.0.0.1`。所有临时数据库与非交付截图写入仓库外临时目录。

### 3.2 手工代理三态触发方法

- **加载态（本地延迟）**：浏览器打开本地延迟代理地址（或本地代理工具将 `/api/v1/analytics/*`、
  `/api/v1/inventory/*` 延迟 2.0–2.6 秒转发至 `127.0.0.1:8000`）。页面加载后 1 秒内观察 KPI 骨架屏
  与各图 `正在加载…` 提示，2.6 秒延迟结束后自动恢复图表。
- **空态（数据清单）**：正式规模库可读取 `dataset_meta.emptyFilters` 中的 `EF-01`
  （`startDate=2023-12-01&endDate=2026-12-01&zoneId=Z04&categoryId=C01&readerType=student`）做原样诊断；
  清单另有 `zeroDenominatorFilter`（`{"zoneId":"Z05"}`，清单 note 明确“用于零分母与空态验收”），在默认月窗下触发 `Z05` 空分区与 `total=0` 明细。夹具库使用页面按钮 `无结果组合（Z02 + 文学 + staff）`
  或 URL `zoneId=Z02&categoryId=C01&readerType=staff`（规程 I-6）。零分母另用 `zoneId=Z05`（正式）
  或 `Z03`（夹具）。
- **错误态（500 / 停止后端 / 超时）**：
  - 本地代理注入 HTTP 500：返回契约错误体 `{"error":{"code":"INJECTED_500","message":...,"requestId":...,"details":null}}`；
  - 或真实停止后端进程（页面已加载后停服，再提交筛选），页面应报 `NETWORK_UNREACHABLE` 并给出重试入口；
  - 超时：本地代理延迟超过前端 `VITE_REQUEST_TIMEOUT_MS`（默认 8000ms）时客户端中止并显示 `REQUEST_TIMEOUT`；
    注意区分“主动注入的超时”与“真实业务请求过慢触发 8s 超时”（后者在正式库默认首屏即出现，详见报告缺陷）。

---

## 4. 逐项走查用例（输入、操作、预期、证据）

每条记录归档六要素（`I-R6-6`）：环境、步骤、预期、实际、证据、严重级；严重级分阻断/严重/一般/轻微。

### 4.1 管理区页面

| 编号 | 输入 | 操作 | 预期结果 | 证据位置 | 严重级判定 |
| --- | --- | --- | --- | --- | --- |
| M-01 图书书目 | 关键词 `文学` 或 ISBN；新 ISBN `9787008899001`、书名 `视觉走查模拟书目`、作者 `模拟作者`、分类 `C01`、出版年 `2024` | 进入“图书书目”，检索、填表提交编目；再用“填入已有 ISBN”测重复 409 | 列表正常返回；新书目 201 且可检索；重复 ISBN 提示 `409 BOOK_ISBN_DUPLICATE` | `experience.md` + 管理页截图 | 阻断（核心写入失败）/ 严重 |
| M-02 馆藏册入藏 | 书目 `B0001`、唯一条码 `31009990099`、阅览区 `Z01`、业务时间 `2026-11-30T12:30:00+08:00` | 进入“馆藏册”提交登记；再用“填入已有条码”测 409 | 新册以 `available` 状态入藏并返回 201；条码重复 409 `COPY_BARCODE_DUPLICATE` | `experience.md` | 阻断 / 严重 |
| M-03 库存状态迁移 | 册 `K02`（在馆）、`K01`（在借） | 对在借册点“损坏”（预期拒绝）；对在馆册依次点“损坏”→“维修恢复”；可选：对在借册点“遗失”验证级联终结未结借阅 | 在借册损坏 409 `ILLEGAL_TRANSITION`；`available→damaged→available` 成功且状态流水记录；遗失时册件 `lost` 与 active 借阅 `lost` 同事务落账（BR-3~BR-6，规则本身仍待人工签字 A-03/P-06） | `experience.md`、库存 API 复核 | 阻断（守恒破坏） |
| M-04 读者档案与受限 | 新证号（如 `66001123`）、姓名 `视觉走查读者`、类型 `student`、上限 `5`、业务时间 `2026-11-30T11:00:00+08:00` | 进入“读者档案”提交登记；点击该行“编辑”切换“受限”开关保存，再解除 | 登记 201；受限保存后接口 `restricted=true`；操作不读机器时钟 | `experience.md` | 严重 |
| M-05 借出与即时库存 | 读者 `视觉走查读者`、可借册 `K02`、借出时间 `2026-11-30T12:00:00+08:00` | 进入“借阅归还”选择读者与册件提交借出；立即查库存汇总与驾驶舱 | 返回 201 `active` 借阅；册 `K02` 变 `on_loan`；夹具初始可借 1→0、在借 4→5，下一次查询立即一致（I-R4-2） | `experience.md` | 阻断 |
| M-06 归还与重复归还 | 上一步借阅单 `loanId`、归还时间 `2026-11-30T17:00:00+08:00` | 填写归还时间点击归还；再点“重复归还”测试 | 归还后 `K02` 恢复 `available`、库存回到基线；重复归还 409 `LOAN_ALREADY_RETURNED` 且页面显示原因、数据不变 | `experience.md` | 阻断 |
| M-07 受限读者借出 | 已设为受限的读者 + 可借册 `K02` | 在“借阅归还”提交借出 | 返回 409 `READER_RESTRICTED`，页面解释“馆员设置的受限状态、逾期不自动限制读者”，无新借阅行 | `experience.md` | 严重 |
| M-08 同册冲突与幂等 | 已在借册（冲突示例按钮）；相同 `Idempotency-Key` 重放 | 使用页面“在借册冲突示例”与“幂等重放”控件 | 同册抢借仅一单成功、另一 409 `COPY_NOT_AVAILABLE`；同键同请求重放返回首次结果且 `Idempotent-Replayed: true`（A-10） | `experience.md` | 阻断 / 严重 |
| M-09 库存分析页 | 默认分组 `groupBy=zone`，切换 `status/category`、阅览区与分类筛选 | 进入“库存分析”查看守恒条、图表与分组明细表 | `balanced = true`，册件总数=五态之和，未结借阅=在借册；筛选后分组刷新 | `experience.md` | 严重 |
| M-10 排除入口与外部请求 | 全部 6 个页面菜单、按钮、链接、OpenAPI 路径；DevTools 网络面板 | 逐页扫描排除词；断网（浏览器禁用网络仅保留回环或本机防火墙隔离外部）打开全部页面 | 无预约/续借/罚金/赔偿/支付/登录/分馆/调拨/在途入口；无外部 http(s) 资源请求失败，图表本地化渲染 | `experience.md` 静态扫描与网络日志 | 阻断（外部依赖或排除功能入口） |

### 4.2 驾驶舱、筛选联动与下钻（I-R5-5 / run-protocol §5）

URL 参数约定：`view`、`startDate`、`endDate`、`zoneId`、`categoryId`、`readerType`、`granularity`、
`groupBy`、`hlZone`、`hlDay`、`detailMetric`、`drillSource`、`drillCategory`、`drillZone`、
`drillStatus`、`bucket`、`bucketEnd`、`page`、`pageSize`。默认 `startDate=2026-11-01`、`endDate=2026-12-01`。

| 编号 | 输入 | 操作 | 预期结果 | 证据位置 | 严重级 |
| --- | --- | --- | --- | --- | --- |
| I-1 筛选联动 | 时间 `[2026-10-01, 2026-12-01)`、`zoneId=Z01`、`categoryId=C02`、`readerType=student` | 修改起止日期并依次选择下拉筛选；记录卡片值与 API 值、各图请求 URL 与 `filters` 回显 | 关联卡片、趋势、热力图、排行、健康同步刷新，KPI 与 `/analytics/cards` 一致，明细回显一致；任何被忽略的维度必须在界面与契约明示 | `experience.md`、`trial-dashboard-filtered-1920.png` | 严重 |
| I-2 趋势下钻 | 趋势图首个非零月/日桶 | 鼠标点击趋势线数据点或聚焦趋势 canvas 按 Enter | 打开借出明细，携带 `bucket`/`bucketEnd` 与全局筛选，服务端筛选回显一致，显示“返回上级” | `experience.md` | 严重 |
| I-3 分类排行下钻 | 分类 `C01`（正式库按当前筛选非空项） | 点击排行 chip 或图表分类条 → 点“返回上级” | 进入该分类借出明细（`drillCategory=C01`），返回后关闭明细、焦点回排行分区 | `experience.md` | 一般 |
| I-4 热力图下钻 | 某阅览区×ISO 星期非零单元格 | 点击热力图单元格（或单元格快捷 chip）→ 按 Esc | 明细带对应 `weekday`/`hlDay` 与 `drillZone`；Esc 返回后明细关闭且热力图高亮保留 | `experience.md` | 一般 |
| I-5 URL 复现 | 含筛选+下钻+分页的完整 URL | 浏览器刷新；复制 URL 到新标签页；浏览器前进/后退 | 筛选 chip、下钻面板、`total`、页码与 URL 参数一致 | `experience.md`、`trial-dashboard-filtered-1920.png` 的 URL 记录 | 严重 |
| I-6 空数据组合 | 正式清单 `emptyFilters.EF-01`（36 个月原样，诊断用）；正式清单 `zeroDenominatorFilter`（`{"zoneId":"Z05"}`，清单注明用于“零分母与空态验收”，交付空态截图用 `Z05`+默认月窗）；夹具 `Z02+C01+staff` | 输入组合筛选并观察各分区与下钻 `total` | 空分区显示空态提示，明细 `total=0` 且 HTTP 200，无负数；零分母比率 `value=null` 且分子/分母为 0；若长窗口原样参数触发 8s 超时而非空态，必须另记缺陷、不得拿其它筛选截图冒充通过 | `trial-dashboard-empty-1920.png`、EF-01 原样诊断记录、夹具空态记录 | 严重（若把错误/超时当空态或反之） |
| I-7 错误态 | 本地代理 500；停止后端进程 | 触发失败后观察提示、旧数据隐藏与重试；恢复正常后点重试 | 显示错误码、HTTP 状态、`requestId` 与重试按钮；错误期间不展示旧 KPI/图表冒充新数据；恢复后重试成功；注意默认前端 8s 超时是否把正常慢请求误转为错误态 | `trial-dashboard-error-1920.png`、`experience.md` | 严重 |
| 加载态 | 本地代理延迟 2.6s | 打开驾驶舱观察 1 秒内的反馈 | KPI 骨架屏与 ≥4 个图表“正在加载…”可见，无伪造数值或负数 | `trial-dashboard-loading-1920.png` | 一般 |
| 下钻范围边界 | 子类下钻（`parentId`） | 检查分类树是否有二级入口 | 试运行按 `A-14` 暂缓子类→册件下钻，页面应如实提示而非提供假入口 | `experience.md` | 轻微（已知暂缓项） |

### 4.3 键盘操作（I-R2-6）

| 编号 | 输入 | 操作 | 预期结果 | 证据 |
| --- | --- | --- | --- | --- |
| KEY-1 Tab 顺序与焦点 | 键盘 Tab 连续 20+ 次（含对话框打开后） | 从页面顶部开始按 Tab，观察焦点环与 `document.activeElement` | 焦点在链接、导航、筛选、按钮、图表间可见移动，不丢失到不可见区域；焦点环 `:focus-visible` 对比清晰；对话框内无焦点丢失 | `experience.md` Tab trace |
| KEY-2 Enter 提交筛选 | 输入框内修改 `startDate`（如 `2026-11-02`）后按 Enter | 不点击鼠标，直接 Enter | 表单提交、URL 同步更新并触发新查询 | `experience.md` |
| KEY-3 Enter 图表下钻 | 聚焦 `.chart-canvas`（`tabindex=0`）后按 Enter | 分别测试趋势、库存、热力图、排行、健康图表 | 触发与点击等价的下钻或首个有效项下钻 | `experience.md` |
| KEY-4 Esc 返回上级 | 明细面板打开时按 Esc | 观察明细关闭、URL 清理与焦点恢复 | 明细关闭、筛选保留，焦点回到来源分区（若焦点恢复失败记录缺陷） | `experience.md` |

### 4.4 三态与四分辨率矩阵记录要求

- **逐屏清单**：驾驶舱（含五个分区、卡片、下钻明细）+ 业务管理 5 页（借阅归还、图书书目、馆藏册、
  读者档案、库存分析）。三态至少各留一张代表实机图，其余分区状态在报告中以表格列出。
- **分辨率**：1920×1080（Chrome+Edge 全量）、1280×720 / 1366×768 / 2560×1440（Chrome 全量，缺陷在
  Edge 复验）。本开发机若缺 Chrome，则：
  1. 在 Edge 完成 1920×1080 全量与其余三视口的补充走查；
  2. 报告显式列出所有未执行的 Chrome 组合，不将 Edge 结果冒充 Chrome 通过；
  3. 记录 Chrome 缺失证据（搜索路径、`where chrome` 结果）与在装有 Chrome 的干净机上的复演命令。
- **横向溢出特别检查**：原型 CSS 在 `html, body` 设置了 `overflow-x: hidden`、`.app-shell` 设置了
  `overflow-x: clip`，仅看浏览器是否出现横向滚动条会漏检内容被裁掉。必须同时检查：
  - 最大 `window.scrollX`（滚到最右后的偏移）；
  - 非滚动容器（无 `overflow-x:auto/scroll` 祖先）内元素的 `getBoundingClientRect().right > innerWidth`；
  - 区分表格自身横向滚动（`.el-table` 内部设计行为）与整页破版；
  - 区分带省略号+悬浮提示（`show-overflow-tooltip`）与无提示直接隐藏的文字截断；
  - 图表 canvas 是否存在且宽度高度 >0、未超出面板边界。

### 4.5 对比度走查方法

1. **自动全量扫描**：在页面与三态稳定后注入本地 `axe-core/axe.min.js`，执行
   `axe.run(document, { runOnly: { type: 'rule', values: ['color-contrast'] } })`，保存 `violations`
   （含 axe 计算的 fgColor、bgColor、contrastRatio、fontSize）与 `incomplete`（背景不可自动判定项需人工复核）。
2. **人工/像素抽样**：
   - 正文：抽样页头副标题、muted 说明、筛选标签、KPI 编号/标签/脚注、表格正文与表头、底部说明等；
   - 组件：主按钮（白字/品牌底色）、链接按钮、状态标签（浅色/深色 tag）；
   - ECharts：坐标轴标签与图例（声明色 `#233047` 于 `#ffffff`）、提示框（`#17233b` 于 `#ffffff`）、
     热力格数值文字（`#17233b` 于四档色阶 `#f2f6fc/#d6e6ff/#a9ccff/#79adff`，检查最深格最差比值），
     并从 canvas 截图中抽样文字核心像素 RGB 与相邻底色像素 RGB 复算比值；
   - 大字号阈值 3:1，其余正文阈值 4.5:1；任一低于阈值记录为缺陷并给出页面、选择器、比值与建议修正色。

### 4.6 性能与筛选重绘检查步骤（I-R2-3）

1. 确认数据集为正式规模原型库（行数 10000/50000/20000/300000，`seed=20261228`，
   `asOf=2026-11-30T23:59:59+08:00`），规范化内容哈希与 `dataset_meta.contentHash` 一致。
2. 记录机器 CPU 型号/物理核数、内存总量、SSD 类型、OS 版本、Python 版本、SQLite 版本、浏览器精确版本；
   核对是否为客户确认的四核、8 GB 内存、SSD 参考机——不符则全部结果标注“非正式参考”（A-16）。
3. 运行 `tests/trial_experience/measure.py`：固定查询组合、单机单用户、预热 2 轮、正式 3 轮、
   每组每轮 100 次，冷、热缓存分组；p95 按正式样本升序最近秩 `ceil(0.95*N)` 计算；四并发只记录成功率、
   5xx、超时与吞吐稳定性。
4. 逐项对照唯一阈值：
   - 汇总筛选 API p95 ≤ 500 ms；
   - 明细分页 p95 ≤ 300 ms；
   - 冷缓存首屏数据 p95 ≤ 2 s；
   - 首屏可交互 ≤ 3 s（明确所采用的测量定义）；
   - 筛选变更到受影响图表完成重绘端到端 p95 ≤ 1 s（100 ms 图表交互不作为通过条件）。
5. 未测、样本量不足或阈值未达标的项目逐项写明“未测/未达标/非正式环境”，不得改写为通过；正式结论留待
   客户确认的四核/8GB/SSD 参考机与 T10 正式交付包复验。

---

## 5. 待决条件与暂缓项（走查签字前不得忽略）

| 编号/条件 | 当前状态 | 对本次走查结论的影响 |
| --- | --- | --- |
| I-R2-1 干净 Windows 10/11 x64 参考机（无预装 Python/Docker）提供方、断网环境、验收人员 | 待客户确认 | 本机为开发机；断网干净机解压启动、60s 健康、跨机哈希复现留待 T9/T10 |
| I-R2-3 四核/8 GB/SSD 参考硬件确认；首屏可交互≤3s 是否独立保留；并发定义 | 硬件待确认；首屏 3s 计划书保留但人工裁决未单列 | 开发机实测仅作参考，正式 p95 结论必须在参考机按 100 次/轮复跑 |
| I-R2-6 默认主题深浅色最终选定（P-09 暂定浅色）；`docs/visual-spec.md` 正式会签；`R6-1` 与 `G-8` 浏览器口径统一 | 待确认 | 本次按浅色主题、G-8 Chrome/Edge 最新稳定版执行并记录精确版本 |
| I-R5-5 / A-14 交互规格会签与子类下钻暂缓 | 子类下钻暂缓；交互规格未五方会签 | 一级分类→借出明细已测；子类→册件下钻不作通过结论 |
| I-R1-1 / P-06、I-R3-2 / A-03/A-04：五态三态合并、遗失/损坏/维修/注销业务规则 BR-1~BR-7 | 试运行假设待人工逐项签字 | 页面状态入口按草案验证，不代表最终业务规则已裁决 |
| I-R3-1 / A-05：快照日 `2026-11-30`、截止 `23:59:59+08:00`、回补录入限制 | 待确认 | 本走查业务时间均显式提交且不晚于 cutoffAt |
| I-R2-4 / I-R2-5：OpenAPI 与指标字典五方会签、A-09 比率 4 位精度、MO-05 等契约缺口 | 待会签（见 `reports/trial/integration.json`） | 比率直接下钻 422、全局筛选在部分接口的适用性差异须契约同步确认 |
| 工期、预算、实名负责人 | 未提供 | 本文件与报告不编造日期、费用或人员姓名 |
