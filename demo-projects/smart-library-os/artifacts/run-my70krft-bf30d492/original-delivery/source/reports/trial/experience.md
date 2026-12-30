# Smart Library OS 试运行视觉、交互与性能证据报告（experience.md）

> 报告节点：`trial-visual-performance`（仅新增/修改本节点授权路径）。历史证据生成时间：2026-12-28；重跑核对记录：2026-12-29。
> **性质声明**：本报告为**开发机上的试运行实测证据（非正式参考）**，不是生产验收通过证明（A-16）。
> 本机 CPU 8 物理核/16 逻辑线程、内存 23.26 GB，**不是**客户确认的四核 / 8 GB 内存参考机；未在断网干净
> Windows 10/11 x64 机器上运行正式交付包；浏览器走查使用 headless 精确视口，且本机未安装 Chrome。
> 计划书与争议中的性能/视觉阈值在下文作为**对照标尺**记录，不把阈值写成已通过成绩。

## 重跑核对（2026-12-29）

本轮先检查了指定交付路径，五张截图、测量脚本、走查清单、报告和 CSV 均已存在。历史 CSV 与截图没有被本轮重跑覆盖；它们对应 2026-12-28 的运行证据，不能表述为本轮重新采集。

本轮以当前数据生成器生成了完整正式规模库，行数为 book=10000、copy=50000、reader=20000、loan=300000、copy_status_history=599844，规范化哈希为 `125105c56d8585d16d518c5f8275e89c1eca594417082db824d7ddff4a9cb604`。这与 2026-12-29 上游数据实验报告一致；历史正文第 3 节中的 `85d16e19…` 是旧生成器版本哈希，不能代表当前上游库。

本轮真实应用复测未能开始：当前 Python 3.13 环境没有 `uvicorn` 或 `fastapi`（测量脚本在启动 `app.main:app` 子进程时以退出码 1 结束，错误为 `No module named uvicorn`）。尝试按 `app/README.md` 重新构建真实模式前端时，Vite 因 `frontend/node_modules` 联接目标不可写，在写入 `.vite-temp/vite.config.ts.timestamp-*.mjs` 时返回 `EPERM`。因此本轮没有 API 请求样本、浏览器事件或新截图；CSV 与 PNG 保留为历史证据，没有伪造或用替代图填补。Chrome 也未发现可执行文件。需在具备后端依赖和可写前端依赖的环境中，按 `tests/trial_experience/walkthrough.md` 的命令重跑；Chrome 1920×1080 和其余 Chrome 视口仍未覆盖，正式参考机及正式包复验也仍待完成。

---

## 1. 总体结论摘要

| 维度 | 本次实测结论 | 正式放行状态 |
| --- | --- | --- |
| 汇总筛选 API（G-7 p95≤500 ms） | 固定组合中的热力图聚合查询热缓存 p95=369.09 ms（300 正式样本，数值≤500）；但 KPI 汇总 `/analytics/cards` 诊断 p95=5699.70 ms（超阈值约 11 倍，诊断协议非 100/轮），冷缓存热力图 p95=527.95 ms（>500 补充记录） | **未整体达标**：局部查询达标、KPI 汇总严重超标；参考机未复验 |
| 明细分页 API（p95≤300 ms） | 热缓存 p95=488.08 ms、冷缓存 p95=466.49 ms（各 300 正式样本，协议完整） | **未达标**（阈值 300 ms） |
| 冷缓存首屏数据（p95≤2 s） | 代理测量 p95=8295.60 ms（KPI+全部 5 分区离开加载态）；即便按较宽口径 KPI+4 图 canvas 就绪 p95 也达 8046.90 ms；15/15 正式样本库存总览为超时错误 | **未达标**（且正式样本每轮 5 次 <100 次，协议偏离另记） |
| 首屏可交互（≤3 s） | 可交互代理指标 p95=8387.50 ms（非 Lighthouse TTI；同样因库存 8s 超时收敛在约 8.3s） | **未达标**（代理口径与小样本协议均须正式复验） |
| 筛选重绘端到端（p95≤1 s） | p95=8100.80 ms（8.1s 主要为库存接口前端 8s 超时截断；不含库存的 4 图 canvas 就绪里程碑 p95 仍达 4056.2 ms；10/15 样本 KPI 卡片也进入错误态） | **未达标**（严重偏离 1 s，且非全部图表成功重绘） |
| 四并发稳定性 | 正式 300 请求 300×HTTP 200，成功率 100%，无 5xx 与超时 | 稳定性通过（仅稳定性口径；不作单用户 p95 判定） |
| 三态与下钻/键盘（I-R5-5） | 本地代理延迟、清单空态组合、本地代理 500 与真实停服均能触发对应界面；Tab/Enter/Esc 键盘检查通过；但**下钻明细与桶/格/状态值不一致**、全局筛选维度被部分图表忽略、清单 EF-01 原样参数在 UI 超时而非空态 | **不予通过**（I-R5-5 / I-R2-5 一致性缺陷未修复） |
| 对比度（正文 4.5:1，大字号 3:1） | 9 次 axe-core 扫描中 1 次发现真实违规：hover 态“恢复默认”文字比值 4.44:1；DOM 抽样 17/17 通过；ECharts 声明色对与文字核心像素抽样均≥6.89:1 | **有 1 处 4.44:1 对比度未达标需修复**（另有 incomplete 项需正式走查复核） |
| 布局/分辨率与排除入口 | Edge 四种分辨率×6 页（24 组合）无页面横向溢出、无图表裁切、无经复测确认的文字截断；排除入口 0 命中；构建无外部 CDN/字体请求 | 布局与排除入口在 Edge 已覆盖组合符合；**Chrome 全部 4 个视口组合未覆盖** |

**阻断缺陷（守恒破坏/外部请求/时钟依赖）在本次已测范围内未观察到**（库存 `balanced=true`、借还事务即时一致、统计绑定固定 `asOf`、构建资源本地打包），但存在多项**严重缺陷与正式环境缺口**，试运行原型不具备正式验收放行条件。

---

## 2. 操作环境、精确版本与构建（环境要素）

| 项目 | 实测记录 |
| --- | --- |
| 操作系统 | Windows 11（10.0.26300，build 26300，x64） |
| CPU | AMD Ryzen 7 8845H w/ Radeon 780M Graphics；物理核 8、逻辑处理器 16（基频/最大标称 3.80 GHz）——**非四核参考** |
| 内存 | 23.26 GB（23,263,558,656 B 量级换算值见脚本 `memoryTotalGB`）——**非 8 GB 参考** |
| 磁盘 | KINGSTON OM8PGP41024N-A0，NVMe，Windows `MediaType = SSD` |
| Python / 运行时 | Python 3.13.9（CPython，MSC v.1929 64 bit），非计划书生产目标 Python 3.11（规程 A-01 允许试运行开发环境） |
| SQLite / WAL | SQLite `3.51.0`（后端每请求新建连接，开启 `foreign_keys`、`busy_timeout=10000`、WAL、`synchronous=NORMAL`） |
| Web 框架 | FastAPI `0.166.0`、uvicorn `0.56.0`；Node `v24.18.0`（仅构建与 Playwright 驱动，运行时不依赖 Node） |
| 应用入口与绑定 | `app/main.py`（`app.main:app`），`python -m uvicorn app.main:app --host 127.0.0.1 --port <port>`；仅绑定回环 `127.0.0.1`，API 为同源 `/api/v1` |
| Edge 精确版本 | 可执行文件 `C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe`，文件 ProductVersion = **159.0.4402.78**；Playwright `browser.version()` = **159.0.4402.78**（全部截图、性能、走查任务一致） |
| Chrome 精确版本 | **未安装**：以下路径均不存在，且 `PATH` 中无 `chrome`/`google-chrome`：`C:\Program Files\Google\Chrome\Application\chrome.exe、C:\Program Files (x86)\Google\Chrome\Application\chrome.exe、@home\AppData\Local\Google\Chrome\Application\chrome.exe`；本节点不将 Chromium 的 Edge 冒充 Chrome |
| 前端构建 | 按 `app/README.md` 执行：`VITE_API_MODE=real`、`VITE_API_BASE=/api/v1` → `npm --prefix frontend run build`（Vite 6.4.3，`vue-tsc` 通过）；`frontend/dist/index.html` SHA-256 = `8574c5c0e3c92e7035e19a3f6e7e6b0cf14264ab0e241036005437166b034217`；JS 含 `/api/v1`，浏览器标签显示 `真实 API · /api/v1` |
| 视口 / 缩放 / 窗口 / 主题 | `viewport` 与 `screen` 设为精确目标尺寸，`deviceScaleFactor=1`（`window.devicePixelRatio=1`、`visualViewport.scale=1`、CSS zoom 1，即 100% 缩放）；启动参数含 `--start-maximized`、`--force-device-scale-factor=1`；默认浅色主题（`color-scheme: light`，`--el-color-primary=#1f5eff`）。注意：headless 下 `window.outerWidth/outerHeight` 仍是浏览器默认外框值（非屏幕最大化外框），本次以精确 inner viewport 作为视口等效条件；正式有头最大化窗口（含边框后视口小于物理屏）留待 T10 |
| 依赖资源来源 | 构建与测试工具复用本工作区及相邻工作区已离线缓存的 `node_modules`（`frontend/node_modules` 为本地目录联接，不参与 git 跟踪；构建写入被 `.gitignore` 忽略的 `frontend/dist`） |

---

## 3. 数据集、规范化哈希与可复现启动

### 3.1 正式规模原型库

| 项目 | 值 |
| --- | --- |
| `datasetId` / 规模标识 | `trial-formal-20261228` / `scale=formal` |
| 生成器与命令 | `experiments.data.generate_trial`（`generatorVersion=1.0.0-trial-data-exp`，SplitMix64 PRNG）；`python -m experiments.data.generate_trial --seed 20261228 --as-of 2026-11-30T23:59:59+08:00 --output <独立路径>` |
| 种子 / 快照日 / 截止与 asOf / 时区 | `seed=20261228`；`snapshotDate=2026-11-30`；`cutoffAt=asOf=2026-11-30T23:59:59+08:00`；`Asia/Shanghai` |
| 时间窗 | `2023-12-01`（含）至 `2026-12-01`（不含）业务日，36 个完整月（1096 天） |
| 核心表行数 | `book=10000`、`copy=50000`、`reader=20000`、`loan=300000`；另 `copy_status_history=599839`、`category=12`、`zone=5`（其中 Z05 为 0 馆藏研讨区） |
| 规范化内容哈希 | `normalized-content-v1` 复算 = `85d16e1965e63bee44f4b4eccaadd04d6e0a96b453f17bef9a4e5f4e0973937f`；与 `dataset_meta.contentHash` 一致 = True；与上游 `reports/trial/data-experiments.json` 哈希一致 = True |
| 文件 SHA-256 / 大小 | `c1e77b49e80290b51d75eb51689d89ec65d48e02b6c2a9a821f3c0c8b75b611b` / `231,616,512 B`（约 220.85 MiB） |
| 本节点生成情况 | 生成器在本节点会话内执行一次（生成器自报 `durationSeconds=65.028`），输出至本节点独立临时目录 `formal-seed-20261228.db`；性能与走查脚本均现场用 `experiments.data.common.normalized_content_hash` 重新计算规范化哈希核对（非仅信元数据），每次测量均克隆该库的独立副本 |

**数据清单空筛选相关字段**（来自正式库 `dataset_meta`）：
- `emptyFilters`：`EF-01` = `{startDate:'2023-12-01', endDate:'2026-12-01', zoneId:'Z04', categoryId:'C01', readerType:'student'}`（Z04 不收藏 C01，SQL 验证借出与馆藏为 0）；`EF-02` 的阅览区为 `Z05`。
- `zeroDenominatorFilter`：`query={"zoneId":"Z05"}`，`note="零馆藏阅览区用于零分母（比率 value=null）与空态验收"`。交付空态截图采用该清单 `zoneId=Z05` 配默认月窗（见 5.2），并单独保留 `EF-01` 原样 UI 诊断结果（5.2 与 VP-05）。
- 正式库阅览区与分类存在业务映射约束（不是笛卡尔积全有货）：`Z01→C01/C04/C11`，`Z02→C03/C05/C12`，`Z03→C02/C06/C07/C10`（`Z03` 馆藏 `14,774` 册），`Z04→C08/C09`，`Z05` 无馆藏（0 册）。组合筛选选值必须遵循该映射（组合筛选截图选 `Z03+C02`）。

### 3.2 控制夹具库

由 `backend.seed_trial.seed_database` 在新路径生成，行数为 `book=2、copy=5、reader=3、loan=6`，`datasetId=trial-fixture-control-v1`。本节点所有借出/归还/登记/状态迁移破坏性写入均在**临时独立夹具副本**上执行；另有 pristine 对照副本核对基线。业务与走查脚本不修改仓库内数据库。

---

## 4. 性能实测（I-R2-3 / G-7）

### 4.1 命令、协议与固定查询组合

实际执行命令（仓库根目录，完整日志写入 `@home\AppData\Local\Temp\opencode\trial-visual-performance` 下 `measure-run2.log` 与 `performance-summary.json`）：

```powershell
python -B tests/trial_experience/measure.py --browser-samples-per-round 5 `
  --output-csv reports/trial/performance-samples.csv `
  --work-dir @home\AppData\Local\Temp\opencode\trial-visual-performance
```

- 入口：真实 `app.main:app` 子进程（`python -m uvicorn app.main:app --host 127.0.0.1 --port 18765 --access-log`），静态页来自真实模式 `frontend/dist`。
- 单机单用户：API 单客户端顺序请求；浏览器单页面顺序操作。四并发仅作稳定性补充（`ThreadPoolExecutor(max_workers=4)`）。
- 正式 API 组严格执行：**预热 2 轮（每轮 100）+ 正式 3 轮（每轮 100）**，热/冷缓存各自独立执行；p95 只取 `roundType=formal` 的 300 个样本，按升序**最近秩** `sorted[ceil(0.95*N)-1]` 计算。
- **协议偏离与诊断样本（不标正式协议通过）**：浏览器首屏/筛选重绘正式轮次为 **每轮 5 次**（预热 2×5、正式 3×5，共 15 个正式样本），CSV `protocolComplete=false`；`/analytics/cards` 因单次约 5.6s 另作诊断探针（预热 2×3、正式 3×5，共 15 个正式样本），同样 `protocolComplete=false`。
- 跨样本防污染：每次浏览器加载/筛选结束后读取 uvicorn 访问日志文件大小，直到连续 1.5s 无增长才启动下一样本——因为前端 8s 客户端中止后，服务端 `inventory_summary` 的 SQL 仍继续执行约数秒，若不等待会造成服务端请求堆叠污染后续样本。样本内则保留真实并发，不串行化首屏的 6 个并发 API。

| 组 ID | 固定查询 / 触发 | 阈值对照 | 预热轮（正式组样本数） | 正式轮（每轮样本数） | 正式总样本数 | `protocolComplete` |
| --- | --- | --- | --- | --- | --- | --- |
| `summary_filter` | `GET /api/v1/analytics/heatmap?startDate=2026-11-01&endDate=2026-12-01`（汇总筛选热力图聚合） | 汇总 p95≤500 ms | 2（100/轮） | 3（100/轮） | 300/缓存态 | true |
| `detail_pagination` | `GET /api/v1/analytics/details/loan_out_count?startDate=2026-11-01&endDate=2026-12-01&page=1&pageSize=20` | 分页 p95≤300 ms | 2（100/轮） | 3（100/轮） | 300/缓存态 | true |
| `summary_cards_diag` | `GET /api/v1/analytics/cards?startDate=2026-11-01&endDate=2026-12-01` | 参考 500 ms | 2（3/轮） | 3（5/轮） | 15/缓存态 | false（诊断） |
| `first_screen_cold_data` | 浏览器 `GET /`（默认 `2026-11-01..2026-12-01`），KPI+5 图分区全部离开加载态 | 冷首屏数据 p95≤2 s | 2（5/轮） | 3（5/轮） | 15 | false |
| `first_screen_interactive` | 同上加载后全部离开加载态再稳定 80ms（可交互代理） | 可交互≤3 s | 同上同源样本 | 同上 | 15 | false |
| `filter_repaint_e2e` | 页面内改 `startDate` 轮换 `2026-10-15/2026-11-10/2026-09-20` 并 `form.requestSubmit()` 到 `loading=0`+60ms | 筛选重绘 p95≤1 s | 2（5/轮） | 3（5/轮） | 15 | false |
| `concurrency4_stability` | 4 线程并发请求上述 `loan_out_count` 明细分页（页码 1..5 轮换） | 仅稳定性 | 2（100/轮） | 3（100/轮） | 300 | true |

### 4.2 冷/热缓存定义与测量口径（必须随结果阅读）

- **API warm**：同一 uvicorn 进程与同一数据库副本连续运行，预热 2 轮后正式 3 轮；后端 `library.connect` 每个请求新建 SQLite 连接（每请求 SQLite 页缓存本身是新的，默认约 2MB），而 OS 文件页缓存为热。
- **API cold**：每一轮（含预热轮）**重启 uvicorn 进程**并把种子库复制为一个**全新磁盘文件**（新 NTFS 文件使轮起点 OS 文件页缓存未预热），然后在该进程内顺序请求。轮内 `sampleIndex=1` 最冷，后续样本随读取逐渐命中 OS 缓存，因此 cold 组 p95 是“每轮新进程+新文件起步后 100 次混合请求”的 p95，而非 100 次全部 OS 冷读；CSV 以 `sampleIndex` 保留顺序，并额外给出正式轮第 1 个样本的统计（见下）。
- **浏览器 cold**：每轮新 uvicorn 进程 + 新数据库文件副本；每个样本使用全新 `browserContext` 并通过 CDP `Network.setCacheDisabled(true)` 强制禁用 HTTP 缓存（静态 JS/CSS 也重新下载）。浏览器性能结果全部跑在 `Edge 159.0.4402.78` 上。
- **浏览器计时方式**：首屏采用 Node 端 80ms CDP `Runtime.evaluate` 轮询页面 `performance.now()`（相对导航起点），避免 `requestAnimationFrame` 在部分无头页面中被节流导致里程碑停摆（小样本预试曾因此丢样本，已改用同步求值并全量重测）。首屏可交互未使用 Lighthouse TTI，而是“全部加载指示消失后 80ms 稳定窗口”的**代理指标**；同时保留 `kpi`、`fourChartsPlusKpi`（KPI 数字+≥4 个非库存图 canvas 可见）、`allSettled` 等分项里程碑在 CSV `extraJson` 中。
- **筛选重绘端到端定义**：在页面上下文内以 `performance.now()` 记 t0，`form.requestSubmit()` 提交真实表单后，轮询至 `chart-loading` 与 `cards-loading` 数量归零且间隔 60ms（Vue 更新与 `EChartController.setOption(..., lazyUpdate:false)` 在 Vue flush 中同步执行）后读 `performance.now()-t0`。注意：当某分区失败进入 `error`（如 8s 超时）时同样会退出 loading，故本报告同时列出各分区最终状态，**不将错误态当作成功重绘**。

### 4.3 原始样本统计与最近秩 p95（实测值）

| 指标组 | 缓存 | 正式 N | min | p50 | **p95（最近秩）** | max | 3 个正式轮各自 p95 | 对照阈值与数值判定 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `summary_filter`（热力图聚合） | warm | 300 | 268.27 | 317.79 | **369.09** | 662.29 | 313.49 / 385.63 / 350.80 | ≤500 ms → **数值达标**（非参考机） |
| `summary_filter`（热力图聚合） | cold | 300 | 282.53 | 347.88 | **527.95** | 726.65 | 341.51 / 531.74 / 535.94 | 冷缓存补充记录（>500） |
| `detail_pagination` | warm | 300 | 432.80 | 463.26 | **488.08** | 825.79 | 495.70 / 480.21 / 485.41 | ≤300 ms → **未达标** |
| `detail_pagination` | cold | 300 | 416.02 | 446.68 | **466.49** | 2124.67 | 467.11 / 466.04 / 465.51 | 冷缓存亦超 300 ms |
| `summary_cards_diag`（KPI 卡片） | warm | 15（诊断） | 5501.47 | 5612.27 | **5699.70** | 5699.70 | 5668.46 / 5663.29 / 5699.70 | 参考 500 ms → 超约 11.4 倍（非正式协议） |
| `summary_cards_diag`（KPI 卡片） | cold | 15（诊断） | 5366.17 | 5530.32 | **5685.53** | 5685.53 | 5685.53 / 5533.06 / 5588.37 | 同上 |
| `first_screen_cold_data`（全部离开加载态） | cold | 15（5/轮） | 8166.50 | 8207.10 | **8295.60** | 8295.60 | 每轮 5 样本最近秩均为 max（≈8.2–8.3s） | ≤2 s → **未达标**（协议样本数不足） |
| 　└ 同批加载较宽里程碑 `fourChartsPlusKpi` | cold | 15 | 7278.8 | — | **8046.90** | 8046.9 | — | 即便不含超时库存图也远超 2 s |
| `first_screen_interactive`（可交互代理） | cold | 15（5/轮） | 8248.80 | 8293.90 | **8387.50** | 8387.50 | 每轮最近秩≈max | ≤3 s → **未达标**（代理口径） |
| `filter_repaint_e2e`（全部退出加载态） | warm | 15（5/轮） | 8082.20 | 8092.30 | **8100.80** | 8100.80 | 8100.80 / 8098.30 / 8100.00 | ≤1 s → **未达标**（且为超时收敛） |
| 　└ 同次筛选 ≥4 图 canvas 可见里程碑 | warm | 15 | 2759.1 | — | **4056.20** | 4056.2 | — | 仅 4 图路径亦超 1 s |

冷缓存正式轮每轮第 1 个样本（`sampleIndex=1`，轮起点最冷）参考：
- `summary_filter`：三轮分别为 `288.30 / 304.83 / 507.74 ms`（第 3 轮第 1 个样本 507.74 ms 超过 500 ms）；
- `detail_pagination`：`453.12 / 456.31 / 477.95 ms`；
- `summary_cards_diag`：`5366.17 / 5588.37 / 5673.18 ms`。

浏览器样本分区最终状态构成（关键事实）：
- 冷首屏 15 个正式样本中：**15/15 `inventory=error`（`REQUEST_TIMEOUT`）**；`cards` 11 个 `ready`、**4 个 `error`**；`trend/heatmap/ranking/health` 均为 `ready`；`allFiveCharts` 里程碑在所有样本中均为 `null`（从未 5 图全部就绪）。
- 筛选重绘 15 个正式样本中：**15/15 `inventory=error`**；其中 **10 个 `cards=error`、5 个 `cards=ready`**。所谓 ~8.10s 的“重绘完成”主要是库存（与部分卡片）在 8.0s 被前端超时中止进入错误横幅的时间，**不是全部受影响图表成功绘制完成的端到端时间**。真实服务端全部完成只会更慢（库存单独服务端实测约 10.9s）。
- `detail_pagination` 冷缓存 max 出现 2124.67 ms 离群样本（所有 300 样本 HTTP 200 成功，无 5xx）；明细热/冷 p50 约 450ms、p95 约 466–488ms，整体分布已高于 300ms 门槛，非个别离群造成。

### 4.4 五项阈值对照与四并发稳定性

| 唯一验收指标（G-7） | 正式口径样本协议 | 本次实测值 | 单项判定 | 正式适用性 |
| --- | --- | --- | --- | --- |
| 汇总筛选 p95≤500 ms | 预热2+正式3×100 | 热力图查询热缓存 **369.09 ms**（达标）；冷缓存 527.95 ms；但核心 KPI 汇总 `/cards` 诊断 **5699.70 ms** 且浏览器内多次超 8s 超时 | **部分查询达标、整体未达标** | 非四核/8GB 参考机；`/cards` 为诊断小样本 |
| 明细分页 p95≤300 ms | 预热2+正式3×100 | 热缓存 **488.08 ms**（超 62.7%） | **未达标** | 非参考机（样本协议完整） |
| 冷缓存首屏数据 p95≤2 s | 预热2+正式3×100 | **8295.60 ms**（较宽口径 8046.90 ms），且 15/15 库存图超时失败 | **未达标** | 非参考机，且正式样本仅 5/轮（协议偏离） |
| 首屏可交互≤3 s | 同上；TTI 口径未定 | 代理指标 **8387.50 ms** | **未达标**（代理口径） | 非参考机、协议偏离、未用 Lighthouse TTI；3s 阈值本身仍待 I-R2-3 确认 |
| 筛选重绘端到端 p95≤1 s | 预热2+正式3×100 | **8100.80 ms**（4 图里程碑 4056.20 ms） | **未达标** | 非参考机、协议偏离；10/15 卡片亦错误 |

四并发稳定性（`concurrency4_stability`）：预热 2×100 + 正式 3×100，4 并发请求明细分页固定组合。正式 300 个请求 **300 个 HTTP 200（成功率 100%）**，无 5xx、无超时异常、服务进程未崩溃，**稳定性检查通过**；其响应耗时 `min=348.79 / p50=486.89 / p95=582.63 / max=619.68 ms` 仅作稳定性附带记录，不与单用户阈值混比。

### 4.5 慢查询与超时根因（独立无负载诊断）

浏览器与压测全部结束后、无任何并发请求时，在正式库副本上用 `StatsService` 直接计时与 `EXPLAIN QUERY PLAN`（结果在 `rootCauseProfile`）：

| 服务层调用（默认 11 月窗口，顺序执行） | 实测耗时（ms） |
| --- | --- |
| `conservation()`（台账回放校验） | **10600.3** |
| `inventory_summary(groupBy='none')` | **10898.8**（内部必调 `conservation()`，另加载 5 万行 copy 在 Python 分组） |
| `cards()`（19 卡片全量计算） | **4632.5** |
| `detail('loan_out_count', page=1, pageSize=20)` | **370.3**（服务层直接调用，HTTP 端到端约 463–488 ms） |
| 卡片子项示例：`return_count` / `returned_on_time_count` / `copy_status_counts` / `copy_total` | 486.1 / 373.3 / 382.3 / 339.9 |

`conservation()`（`backend/library.py:1211-1247`）执行：
`SELECT copy_id, to_status ... WHERE business_at = (SELECT MAX(business_at) FROM copy_status_history h2 WHERE h2.copy_id=h.copy_id AND h2.business_at<=:asOf)`。
其执行计划为：`SCAN h`（外层全扫约 60 万行状态流水）+ 每行一次 `CORRELATED SCALAR SUBQUERY`（内层用 `idx_history_copy (copy_id, business_at)` 索引查找 MAX）。虽然建有 `(copy_id,business_at)` 索引，外层 60 万行相关子查询与 Python 字典构造仍耗时约 **10.6 秒**。

前端 `frontend/src/api.ts:124` 的 `DEFAULT_TIMEOUT_MS` 默认为 **8000 ms**（`VITE_REQUEST_TIMEOUT_MS` 可配），`runLoadable` 在失败时清空 `data` 并转 `error`。因此正式规模库每次打开驾驶舱或提交全局筛选时，前端并行发出 6 个统计请求，`/inventory/summary` 因 10s+ 台账回放在 8s 必被中止为 `REQUEST_TIMEOUT`，并在后台继续占用服务端线程池与磁盘 IO；`cards` 内部又重复调用 `on_loan_copy_count`、`copy_total` 等函数计算比率（`library.py:1251-1269`），串行执行 20 余条全量/区间 COUNT+JOIN SQL，在并发竞争下部分请求超过 8s 也转为错误。试运行未实现 `daily_aggregate`（I-R4-2 已知边界），统计直接扫事实表，符合“即时一致”方向但尚未做查询优化与聚合降维。

---

## 5. 视觉走查与三态（I-R2-6）

### 5.1 浏览器×分辨率覆盖矩阵

| 组合 | Chrome（最新稳定版） | Edge（精确版本 **159.0.4402.78**） | 说明 |
| --- | --- | --- | --- |
| 1920×1080 | **未覆盖（本机未安装 Chrome）** | 全量走查：5 张实机图、管理闭环、I-R5-5、键盘、三态、对比度、排除入口 | Edge 精确版本已记录；未宣称双浏览器通过 |
| 1280×720 | **未覆盖** | 全 6 页布局/滚动/截断/裁切/排除入口 + 缺陷 Edge 复测（含 circulation 复测） | 属 Chrome 缺失情况下的 Edge 补充覆盖 |
| 1366×768 | **未覆盖** | 全 6 页布局/滚动/截断/裁切/排除入口 | 同上 |
| 2560×1440 | **未覆盖** | 全 6 页布局/滚动/截断/裁切/排除入口 | 同上 |

未覆盖组合清单（共 4 项 Chrome 组合，按规则 1920 应双浏览器全量、其余三档应 Chrome 全量）：
1. Chrome @ 1920×1080 全量走查；2. Chrome @ 1280×720 全量走查；3. Chrome @ 1366×768 全量走查；4. Chrome @ 2560×1440 全量走查。
本机 Chrome 搜索路径：`C:\Program Files\Google\Chrome\Application\chrome.exe；C:\Program Files (x86)\Google\Chrome\Application\chrome.exe；@home\AppData\Local\Google\Chrome\Application\chrome.exe` 均不存在。正式 T10 须在装有验收当日 Chrome 与 Edge 的断网干净机上补齐并记录当日精确版本；`R6-1`（Chromium 最新两个大版本）与 `G-8`（最新稳定版）的版本口径仍需客户统一。

### 5.2 五张指定实机截图与默认/筛选比较

| 交付文件 | 文件大小 | 像素尺寸 | 实测内容与人工核对结论 |
| --- | --- | --- | --- |
| `visuals/captures/trial-dashboard-default-1920.png` | 196,819 B（0.188 MiB） | 1920×1080 | 默认筛选 `2026-11-01..2026-12-01` 首屏实机图：19 个 KPI 卡正常渲染（借出 10038 册），趋势图可见，**馆藏总览分区显示 `REQUEST_TIMEOUT` 错误红框**（未隐藏该真实异常） |
| `visuals/captures/trial-dashboard-filtered-1920.png` | 131,000 B（0.125 MiB） | 1920×1080 | 同环境组合筛选 `[2026-10-01,2026-12-01)` + `Z03` + `C02` 并点开 C02 排行下钻：明细 `total=4003`、10 行真实借阅记录、筛选回显 Z03/C02、分页“共 4003 条”，上方为同筛选运营健康图 |
| `visuals/captures/trial-dashboard-loading-1920.png` | 122,121 B（0.116 MiB） | 1920×1080 | 本地代理 2.6s 延迟下：KPI 骨架屏（3 条骨架块）与 4 个及以上分区“正在加载…”指示器同时可见，无伪造数值 |
| `visuals/captures/trial-dashboard-empty-1920.png` | 147,520 B（0.141 MiB） | 1920×1080 | 数据清单 `zeroDenominatorFilter` `Z05` 空态组合：借阅趋势与热门分类排行两个完整空态卡（含“当前筛选无数据（空态）”、恢复默认筛选/重新查询按钮）在视口内完整可见；同时如实保留库存超时红框与热力图忽略 zoneId 的真实画面 |
| `visuals/captures/trial-dashboard-error-1920.png` | 141,680 B（0.135 MiB） | 1920×1080 | 本地代理注入 HTTP 500 `INJECTED_500`：KPI 错误横幅与 5 个图表错误面板均显示稳定 code、`HTTP 500`、`requestId` 与重试按钮，旧 KPI 全部隐藏 |

五张图片均小于 4 MiB（最大 192.2 KiB），均为真实浏览器 `fullPage:false` 视口截图（未用合成图/替代图），由 Pillow 复核尺寸为精确 1920×1080（截图元数据及浏览器 viewport 设置）。加载态与错误态通过本机独立 HTTP 反向代理（`127.0.0.1`）触发：延迟代理日志记录 6 个统计请求在 2.6s 延迟后转发上游；其中 6 个 `INJECTED_500` 请求由代理直接返回 HTTP 500。延迟组代理日志里出现的 502 状态是前端在 8s 超时中止后代理向已关闭客户端连接写响应失败所致（非后端返回 502），如实说明以免误读。

**默认筛选 vs 组合筛选+真实明细对比**（同一正式规模库、同一 Edge、同一 1920×1080 视口）：

| 指标/状态 | 默认筛选（`[2026-11-01,2026-12-01)`，全部维度） | 组合筛选（`[2026-10-01,2026-12-01)` + `zoneId=Z03` + `categoryId=C02`） |
| --- | --- | --- |
| 借出册次 KPI `loan_out_count` | **10038 册次**（API 同值 10038） | **4003 册次**（API 同值 4003，变化 −6035） |
| 点击下钻项 | 未展开明细（截图顶部展示 KPI 与首行分区） | 点击 `ranking-btn-C02`（热门分类：计算机与信息技术） |
| 明细面板 `total` / 明细 API `total` | 初始关闭（API 明细同默认筛选 total=10038） | 页面显示 **total = 4003**，明细 API total = **4003**（差值 0） |
| 表格可见行与内容 | — | **10 行真实借阅记录**（如 `L299998`、`K014055`、`Z03`、`C02`、借出时间 `2026-11-30T21:35:29+08:00` 等），分页显示“共 4003 条” |
| 筛选回显（服务端部分） | `filters` 回显默认起止日期、zone/category 为全部 | `区间 [2026-10-01, 2026-12-01） 阅览区=Z03 分类=C02 读者类型=全部`（服务端返回字段） |
| URL 与状态复现 | 默认 URL `/` | 含 `startDate/endDate/zoneId=Z03/categoryId=C02/detailMetric/drillSource/drillCategory=C02`；刷新后 total=`4003`、新标签页打开 URL total=`4003`（一致） |
| 页面分区状态（复拍时） | `inventory` 超时错误，其余 4 图与卡片 ready | 截图位置显示运营健康比率（在借率 10.20% 810/7939 等）与明细；`inventory` 同样存在超时问题 |

**三态与故障恢复实测汇总**：

| 状态 | 触发方法（全部真实本机运行） | 实测结果 | 判定 |
| --- | --- | --- | --- |
| 加载态 | 本地 HTTP 代理对 `/api/v1/analytics/*` 与 `/api/v1/inventory/*` 注入 **2.6s 延迟**，浏览器打开 `http://127.0.0.1:18882/` | 在响应返回前 `chart-loading=5`、`cards-loading` 可见、`el-skeleton=6`；显示“正在加载…”与“筛选条件已提交，等待本地 API 响应”，不展示伪造 KPI 数值 | 符合加载反馈预期 |
| 空态（交付截图） | 数据清单 `zeroDenominatorFilter` `zoneId=Z05`（清单注明用于空态验收）+ 默认窗口 `2026-11-01..2026-12-01`，点击 `loan_out_count` 卡片展开明细 | 页内 `chart-empty=3`（趋势、排行、健康），完整落入截图视口 2 个，另有 `detail-empty=1`；明细 API `total=0`、KPI 借出 `0 册次`、无负数。截图同时暴露 `inventory` 超时错误与热力图忽略 `Z05` 仍展示其他阅览区借出格（见 VP-01、VP-04） | 空态本身可见且 `total=0`；整页存在并发缺陷另记 |
| 空态（清单 `EF-01` 原样诊断） | 原样 URL 参数 `startDate=2023-12-01&endDate=2026-12-01&zoneId=Z04&categoryId=C01&readerType=student` | 后端明细 API 返回 `total=0`，但浏览器 8.52s 后 **`chart-empty=0`、`chart-error=4`、`cards=error`**（inventory/trend/heatmap/health 超时、cards 超时），仅 `ranking` ready（且排行忽略 `categoryId`） | **未通过**（清单长窗口参数在正式库 UI 触发超时而非空态，VP-05） |
| 错误态（500） | 本地代理对统计接口直接返回契约体 `HTTP 500 / code=INJECTED_500 / requestId=local-proxy-injected-500` | `cards-error` 可见且含 `INJECTED_500`，`chart-error=5`，重试按钮 6 个，旧 `kpi-grid` 不存在（不拿旧数据冒充新数据），页面结构完整未崩溃 | 通过 |
| 错误恢复（500） | 撤销代理 500 注入后点击卡片“重试” | 卡片恢复 `ready`，4 个非库存图 `ready`（库存仍因自身慢查询超时，证明恢复的是卡片请求本身） | 卡片恢复通过 |
| 错误态（真实停服） | 夹具驾驶舱加载后通过测试控制端真实停止 uvicorn 进程，再改日期提交筛选 | 各分区与卡片进入 `error`（`NETWORK_UNREACHABLE`），显示“无法连接本地服务”说明与重试入口；重启后端并点击重试后 KPI 恢复可见 | 通过 |
| 超时（非主动注入） | 正式库默认慢查询自然触发前端 8s 超时 | 表现为 `code: REQUEST_TIMEOUT / HTTP 0 / requestId: client-timeout` 与通用“注入超时或网络缓慢”提示文案；页面把真实性能慢查询显示成疑似“故障注入超时”提示，易误导走查人员 | 文案需区分真实超时与注入（并入 VP-01/VP-09） |

### 5.3 对比度审计（axe-core 全量规则 + DOM 抽样 + ECharts 文字像素抽样）

方法说明：正式环境要求的 axe DevTools 浏览器扩展或 Lighthouse 未安装，本次使用同源开源 `axe-core`（本地 `frontend/node_modules/axe-core/axe.min.js`）注入页面执行 `color-contrast` 规则全量扫描，再用计算样式 WCAG 相对亮度公式抽样与 canvas 截图像素抽样补足 axe 读不到 canvas 文字的部分。**工具差异列入正式复验缺口**。

1. **axe-core `color-contrast` 扫描结果**：共 9 次有效扫描（正式默认、正式空态、正式 500 错误态、夹具默认、夹具空态、夹具注入 500 态、图书编目、馆藏册、库存分析页）。其中 **8 次违规节点为 0**；**1 次发现 1 个违规节点**：

| 状态 | 选择器与文本 | fg / bg | 实测比值 | 字号/字重 | 阈值 | 结论 |
| --- | --- | --- | --- | --- | --- | --- |
| 夹具注入 500 测试流程中（点击相关控件后按钮处于悬停/激活样式） | `button[data-testid="reset-filter-btn"] > span`（“恢复默认”） | `#1f5eff` on `#e9efff` | **4.44:1** | 10.5pt（14px）/ normal（正文标准 4.5） | 4.5:1 | **未达标**（VP-07，差 0.06） |

2. **axe `incomplete`（自动判定背景不完整）项与人工复核**：
   - 驾驶舱各状态各有 3–4 个 incomplete：3 个是下拉占位符（如“全部阅览区”）因 Element Plus 输入层叠被 axe 判“被其他元素遮挡”，其样式色 `--el-text-color-placeholder=#53637b` 在白底 `#ffffff` 上人工公式复算为 **6.107:1（通过 4.5）**；另 1 个是 `守恒 通过` 成功 tag 文本，实测对应 DOM 抽样绿色文本 `#0d7a4f` on `#e8f6ef` 比值 **4.819:1（通过）**。
   - 表格类页面（编目、馆藏册、库存分析）分别产生 **30、50、26** 个 incomplete（Element Plus 表格固定列/层叠背景导致），本次**未逐一对全部 incomplete 表格节点做人工测色**，已在第 8 节列为正式 T10 走查复核项（这些表格页 axe 违规节点数为 0）。

3. **DOM 计算样式人工公式抽样**（在驾驶舱默认态提取 17 个代表元素的前景/有效背景/字号字重，按 WCAG 相对亮度公式计算）：

| 抽样项 | 选择器 | 字号/字重 | 字号类别 | 前景 / 背景 | 实测比值 | 阈值 | 结论 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| brand-desc | `.brand-desc` | 12px / 400 | 正文 | rgb(63, 79, 104) on rgb(255, 255, 255) | 8.302:1 | ≥4.5:1 | 通过 |
| nav-active | `.nav-btn.active` | 14px / 600 | 正文 | rgb(22, 70, 196) on rgb(233, 239, 255) | 6.743:1 | ≥4.5:1 | 通过 |
| nav-inactive | `.nav-btn:not(.active)` | 14px / 600 | 正文 | rgb(38, 53, 77) on rgb(255, 255, 255) | 12.362:1 | ≥4.5:1 | 通过 |
| muted-subtitle | `.panel-subtitle` | 12px / 400 | 正文 | rgb(63, 79, 104) on rgb(255, 255, 255) | 8.302:1 | ≥4.5:1 | 通过 |
| field-label | `.field-label` | 12px / 600 | 正文 | rgb(38, 53, 77) on rgb(255, 255, 255) | 12.362:1 | ≥4.5:1 | 通过 |
| kpi-id | `.kpi-id` | 11px / 400 | 正文 | rgb(63, 79, 104) on rgb(255, 255, 255) | 8.302:1 | ≥4.5:1 | 通过 |
| kpi-label | `.kpi-label` | 13px / 600 | 正文 | rgb(23, 35, 59) on rgb(255, 255, 255) | 15.672:1 | ≥4.5:1 | 通过 |
| kpi-value | `.kpi-value` | 26px / 800 | 大字号 | rgb(18, 37, 74) on rgb(255, 255, 255) | 15.116:1 | ≥3.0:1 | 通过 |
| kpi-foot | `.kpi-foot` | 11px / 400 | 正文 | rgb(63, 79, 104) on rgb(255, 255, 255) | 8.302:1 | ≥4.5:1 | 通过 |
| conservation-text | `.conservation-strip span` | 12px / 400 | 正文 | rgb(13, 122, 79) on rgb(232, 246, 239) | 4.819:1 | ≥4.5:1 | 通过 |
| request-foot | `.request-foot` | 11px / 400 | 正文 | rgb(63, 79, 104) on rgb(255, 255, 255) | 8.302:1 | ≥4.5:1 | 通过 |
| footer-hint | `.footer-hint` | 12px / 400 | 正文 | rgb(63, 79, 104) on rgb(255, 255, 255) | 8.302:1 | ≥4.5:1 | 通过 |
| tag-info-plain | `.el-tag--info` | 12px / 400 | 正文 | rgb(63, 79, 104) on rgb(255, 255, 255) | 8.302:1 | ≥4.5:1 | 通过 |
| tag-warning-dark | `.el-tag--warning.el-tag--dark, .el-tag--warning` | 12px / 400 | 正文 | rgb(255, 255, 255) on rgb(154, 91, 0) | 5.426:1 | ≥4.5:1 | 通过 |
| app-footer | `.app-footer` | 12px / 400 | 正文 | rgb(63, 79, 104) on rgb(230, 236, 246) | 6.994:1 | ≥4.5:1 | 通过 |
| primary-btn | `.el-button--primary:not(.is-plain) span, .el-button--primary:not(.is-plain)` | 14px / 500 | 正文 | rgb(255, 255, 255) on rgb(31, 94, 255) | 5.118:1 | ≥4.5:1 | 通过 |
| link-btn | `.link-btn` | 12px / 400 | 正文 | rgb(22, 70, 196) on rgb(255, 255, 255) | 7.757:1 | ≥4.5:1 | 通过 |

- 正文最小值出现在 `conservation-text`（绿色说明文字 `rgb(13,122,79)` on `rgb(232,246,239)`）= **4.819:1 ≥ 4.5:1**；其余正文样本均 ≥5.1:1。
- 大字号样本 `kpi-value`（26px、weight 800，属大字号，阈值 3:1）比值 = **15.116:1 ≥ 3:1**。

4. **ECharts 图表文字（坐标轴、图例、提示框、热力格）对比度**：
   - **声明色对计算**（与 `frontend/src/dashboard.ts` 中 `TEXT_DARK='#233047'`、tooltip `#17233b`、热力色阶逐项一致）全部通过，最差值为热力格文字 `#17233b` 在最深蓝格 `#79adff` 上 = **6.891:1（≥4.5:1）**：

| 图表文字类型 | 前景色 | 背景色 | 声明比值 | 阈值 | 结论 |
| --- | --- | --- | --- | --- | --- |
| 坐标轴标签/图例文字 | #233047 | #ffffff | 13.247:1 | ≥4.5:1 | 通过 |
| 提示框 tooltip 文字 | #17233b | #ffffff | 15.672:1 | ≥4.5:1 | 通过 |
| 热力格数值文字·最浅格 | #17233b | #f2f6fc | 14.45:1 | ≥4.5:1 | 通过 |
| 热力格数值文字·浅格 | #17233b | #d6e6ff | 12.404:1 | ≥4.5:1 | 通过 |
| 热力格数值文字·中格 | #17233b | #a9ccff | 9.528:1 | ≥4.5:1 | 通过 |
| 热力格数值文字·最深格 | #17233b | #79adff | 6.891:1 | ≥4.5:1 | 通过 |

   - **截图文字核心像素抽样（人工抽样复核的实测校核）**：在夹具全图渲染的 1920 宽全页截图中，对各图 canvas 内颜色距离声明文字色 ≤14 的文字核心像素进行统计，并取实际格底像素复算：

| 图表 canvas | 目标文字 RGB | 匹配核心像素数 | 抽样文字均值 RGB | 对白底比值 | 对局部格底比值 |
| --- | --- | --- | --- | --- | --- |
| chart-canvas-inventory | [35, 48, 71] | 327 | [35, 48, 71] | 13.247:1 | — |
| chart-canvas-trend | [35, 48, 71] | 391 | [35, 48, 71] | 13.247:1 | — |
| chart-canvas-heatmap | [23, 35, 59] | 12 | [23, 35, 59] | 15.672:1 | 6.891 |
| chart-canvas-heatmap | [35, 48, 71] | 1075 | [35, 48, 72] | 13.226:1 | 5.816 |
| chart-canvas-ranking | [35, 48, 71] | 189 | [35, 48, 71] | 13.247:1 | — |
| chart-canvas-health | [35, 48, 71] | 486 | [35, 48, 71] | 13.247:1 | — |

   - 说明方法自检：本节点先用“整张 canvas 最暗 1.5% 像素中位数”做像素抽样时，库存/趋势/排行图把大面积蓝色/绿色**柱线填充色**（如 `#0072b2`/`#009e73`）当成暗像素、热力图把抗锯齿过渡色混入中位数，曾得到 4.09/3.42 的假失败；改用按声明文字色匹配的**文字核心像素**后（上表），5 图文字像素均真实落在 `#233047`/`#17233b`（比值 13.25 或格底 6.89），因此判定 ECharts 文字对比度**通过**；粗糙分位法的原始记录保留在临时目录审计 JSON 中供追溯，不作为文字失败证据。
   - 提示框 `tooltip` 配置 `renderMode:'richText'`，文字声明色 `#17233b` on `#ffffff` = 15.672:1；本次未对浮出态 tooltip 做逐像素截图单独裁剪测量，列为小项复验说明（声明值与代码常量一致）。

### 5.4 四分辨率逐页布局、截断、裁切与排除入口

检查方法（Edge `159.0.4402.78`，100% 缩放、浅色主题，正式规模库）：
- 检测横向溢出：先把 `window.scrollTo(100000, ...)` 滚到最右读取 `maxWindowScrollX`，再比较 `documentElement.scrollWidth > clientWidth`——避免 `html,body{overflow-x:hidden}` 和 `.app-shell{overflow-x:clip}` 把溢出藏起来却看不到滚动条的情况；
- 检查非滚动容器（无 `overflow-x:auto/scroll` 祖先）子元素的 `getBoundingClientRect().right > innerWidth+1.5`；
- 分别统计 `textOverflow:ellipsis` 省略（Element Plus 表格 `show-overflow-tooltip` 设计行为）与**非省略号无提示隐藏截断**；
- 检查每个 `.chart-canvas` 是否可见、含 canvas 子节点且未超出所属 `.panel` 边界。

汇总（24 个组合全部实测；`RES-...` 编号后缀为页面 key：`dashboard` 运营驾驶舱、`circulation` 借阅归还、`books` 图书书目、`copies` 馆藏册、`readers` 读者档案、`inventory` 库存分析）：

| 视口 | 页面 key | 最大横向滚动 px | 非滚动容器越界数 | 非省略号隐藏标记初值 | 省略号单元格数（带 tooltip 设计） | 图表 canvas 裁切异常 | 排除入口命中 | 结论 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1920×1080 | dashboard | 0 | 0 | 0 | 0 | 0 | 0 | 布局通过 |
| 1920×1080 | circulation | 0 | 0 | 0 | 0 | 0 | 0 | 布局通过 |
| 1920×1080 | books | 0 | 0 | 0 | 0 | 0 | 0 | 布局通过 |
| 1920×1080 | copies | 0 | 0 | 0 | 0 | 0 | 0 | 布局通过 |
| 1920×1080 | readers | 0 | 0 | 0 | 0 | 0 | 0 | 布局通过 |
| 1920×1080 | inventory | 0 | 0 | 0 | 0 | 0 | 0 | 布局通过 |
| 1280×720 | dashboard | 0 | 0 | 0 | 1 | 0 | 0 | 布局通过 |
| 1280×720 | circulation | 0 | 0 | 1 | 0 | 0 | 0 | 初判 1 个 INPUT 差异→Edge 复测 0（非缺陷） |
| 1280×720 | books | 0 | 0 | 0 | 10 | 0 | 0 | 布局通过 |
| 1280×720 | copies | 0 | 0 | 0 | 0 | 0 | 0 | 布局通过 |
| 1280×720 | readers | 0 | 0 | 0 | 0 | 0 | 0 | 布局通过 |
| 1280×720 | inventory | 0 | 0 | 0 | 0 | 0 | 0 | 布局通过 |
| 1366×768 | dashboard | 0 | 0 | 0 | 0 | 0 | 0 | 布局通过 |
| 1366×768 | circulation | 0 | 0 | 0 | 0 | 0 | 0 | 布局通过 |
| 1366×768 | books | 0 | 0 | 0 | 8 | 0 | 0 | 布局通过 |
| 1366×768 | copies | 0 | 0 | 0 | 0 | 0 | 0 | 布局通过 |
| 1366×768 | readers | 0 | 0 | 0 | 0 | 0 | 0 | 布局通过 |
| 1366×768 | inventory | 0 | 0 | 0 | 0 | 0 | 0 | 布局通过 |
| 2560×1440 | dashboard | 0 | 0 | 0 | 0 | 0 | 0 | 布局通过 |
| 2560×1440 | circulation | 0 | 0 | 0 | 0 | 0 | 0 | 布局通过 |
| 2560×1440 | books | 0 | 0 | 0 | 0 | 0 | 0 | 布局通过 |
| 2560×1440 | copies | 0 | 0 | 0 | 0 | 0 | 0 | 布局通过 |
| 2560×1440 | readers | 0 | 0 | 0 | 0 | 0 | 0 | 布局通过 |
| 2560×1440 | inventory | 0 | 0 | 0 | 0 | 0 | 0 | 布局通过 |

- 对初判唯一非 0 的 `1280×720 circulation`（1 个 `<input class="el-input__inner">` 的 `clientWidth=314 / scrollWidth=317`）已在 Edge 中重新完整加载稳定后**复测**：输入框超限列表 `[]`、非输入叶节点非省略号隐藏截断 `[]`、`maxScrollX=0`，**复测结论为非布局缺陷**（输入框自身内部文本滚动属性在加载间隙的 3px 差异，不是文字截断）。
- 1280 与 1366 下 `books` 分别有 10、8 个省略号表格单元格，属于 `show-overflow-tooltip` 设计内省略（鼠标悬停有完整提示），非不可读截断。
- 重要范围限定：上述布局检查针对“页面当前渲染出的 DOM 状态”。正式库 `dashboard` 与 `inventory` 页在 8s 慢查询超时时渲染的是**超时错误面板**（布局本身不破版，但业务数据未展示）；管理列表页在正式库能加载分页表格。浏览器控制台在 24 次分辨率加载中 `console.error` 非资源状态类为 0；8 次 `requestfailed` 事件均为本地慢库存请求被前端 8s 主动中止（全部指向 `127.0.0.1`）。

### 5.5 排除功能入口与离线资源静态扫描

- **OpenAPI 路径扫描**：`contracts/trial/openapi.yaml` 共 20 条路径，检索 `reservation|renew|payment|penalty|fine|login|auth|branch|transfer|booking` 命中 **0**；未创建预约/续借/分馆/调拨接口。
- **页面可见交互入口扫描**：对导航按钮、可见 `button`、`a`、`[role=menuitem]`、单选按钮文本检索预约、续借、罚金、罚款、赔偿、支付、读者登录/多角色登录、分馆、调拨、在途、阅读时长、满意度、到馆人次及英文对应词，在 24 个分辨率页面组合与驾驶舱走查中命中均为 **0**。
  - 页面中有一个默认折叠的 `<details>`（`试运行边界、假设与待决争议台账`），展开后的说明文字提到“费用与赔偿结算、身份认证类入口、跨馆与调拨业务”作为**排除范围说明**；折叠状态下不可见，且不属于可点击业务入口，不计入排除入口命中。
- **构建产物 `https?://` 扫描**（`frontend/dist` 内 js/css/html）：
  - 非 `w3.org` 命名空间的命中只有 **1 条**：`echarts-BKzmD5N_.js` 中的 `https://github.com/ecomfe/zrender/blob/master/LICENSE.txt`，上下文确认位于 `/* ... */` **许可证注释**内，符合“仅许可证或注释”口径。
  - 其余命中全部为 `http://www.w3.org/2000/svg`、`http://www.w3.org/1999/xlink`、`http://www.w3.org/1998/Math/MathML`（Vue/Element Plus 的 SVG 属性 `xmlns` 字符串、CSS 内联 `data:image/svg+xml` 的 `xmlns` 属性、HTML favicon data URI）。这些字符串是 XML 命名空间标识符而非网络地址，浏览器不会因此发起 HTTP 请求。
  - **口径提示**：若按“源码 grep `http(s)://` 不得出现在注释与许可证之外”的最字面规则执行，`xmlns` 字符串会命中非注释位置（I-R2-1 验收文字的字面歧义）。建议架构/测试会签明确豁免 XML 命名空间标识符并以浏览器实际外部请求为零作为判据；运行时资源本身已全部本地化（字体栈使用本机系统字体 Microsoft YaHei/系统字体回退，无网络字体文件）。断网干净机“禁用网络后全部页面与控制台请求无外部失败”的正式验证本次未在干净机执行（缺口留待 I-R2-1/T10）。

---

## 6. 交互、下钻、键盘与管理闭环（I-R5-5 / I-R2-5 / I-R4-2）

### 6.1 规程 I-1~I-7 与 URL/下钻路径

| 规程项 | 输入与操作 | 预期 | 实测结果 | 判定 |
| --- | --- | --- | --- | --- |
| I-1 筛选联动 | 夹具选 `zoneId=Z01`（并后续叠加 `student`、Enter 改日期） | 卡片、趋势、热力图、排行、健康同步刷新且与接口一致 | 卡片 KPI 借出=4 与 `/analytics/cards` API=4 一致，6 个加载目标离开 loading，5 条图表请求脚注 URL 含 `zoneId`；但热力图接口忽略 `zoneId`（传 `Z01` 仍返回全部阅览区数据 total=6，回显 `filters.zoneId=null`） | 卡片/趋势刷新一致；全局维度适用范围存在跨图不一致（VP-04） |
| I-2 趋势下钻 | 聚焦趋势 canvas 按 Enter 下钻桶 `2026-11-03`（当前筛选 `startDate=2026-11-02, zoneId=Z01, readerType=student`） | 明细沿用筛选与桶区间、显示返回、total 与桶值一致 | 面板打开、URL 带 `bucket=2026-11-03`、`detailMetric=loan_out_count`、显示“返回上级”；但**桶图表值=1，明细面板 total=2**（服务端 filters 回显无 `bucket`） | **未通过**（桶区间未传入服务端明细，VP-03） |
| I-3 分类排行下钻与返回 | 点击 `ranking-btn-C01` → 点击“返回上级” | 进入分类 C01 明细、total 一致、返回排行上级 | 下钻 `total=4`，同筛选 `categoryId=C01` API total=4（差值 0）；返回后明细关闭，`document.activeElement.id='section-ranking'` | **通过**（一级分类维度在明细接口受支持） |
| I-4 热力图单元格下钻与返回高亮 | 从热力图 canvas 像素定位蓝色单元格中心（`Z02` 周5）真实鼠标点击 → Esc | 明细为该格借出数；Esc 返回上级且高亮保留 | 明细打开且 `drillZone=Z02, hlDay=5`；Esc 后明细关闭，高亮“二层期刊区 · 星期5”保持；但**格值=1，明细面板 total=2** | 高亮/返回机制通过；明细数值**不一致**（VP-03） |
| I-5 URL 复现 | 正式库 `2026-10-01..12-01 + Z03 + C02` 下钻 URL：刷新页面、复制到新标签页 | 筛选与下钻状态、total 完全复现 | 原/刷新后/新标签页 `total` 均为 **4003**，URL 筛选与下钻参数完整 | **通过** |
| I-6 无结果组合与零分母 | 正式清单 Z05、正式按钮预设 `Z02+C01+staff`、清单 `EF-01` 原样、夹具 `Z02+C01+staff`、零分母 `Z03`（夹具） | 空态提示、明细 `total=0`、无负数；零分母 `value=null` | 明细 `total=0` 在合法空组合均成立；夹具 `Z02+C01+staff` 下 `trend=empty` 且无负数 KPI，但排行/热力图仍非空（与全局 `categoryId/zoneId` 被忽略同源）；零分母 `Z03`（夹具）三个比率均 `value=null, numerator=0, denominator=0`，直接请求 `on_loan_rate` 明细返回 **HTTP 422**（比率不支持明细下钻，与集成报告 MO-05 已知缺口一致）；清单 `EF-01` 原样 UI 全超时（VP-05） | 空集与零分母后端语义正确；UI 空态与跨图一致性未通过 |
| I-7 失败提示与恢复 | 本地代理 500、页面 route 500、真实停止后端进程 | 错误提示+重试、页面不崩溃、不显示旧数据、恢复后重试成功 | 三种失败均显示稳定码（`INJECTED_500` / `NETWORK_UNREACHABLE`）与重试按钮，旧 KPI 隐藏；500 恢复后卡片与 4 图恢复 ready；停服重启后卡片重试恢复 | **通过** |

子类→册件下钻按试运行暂缓项 `A-14` 未实现（页面在分区四副标题与说明区明确标注“试运行暂不做子类下钻，A-14”），故子类下钻不作通过判定，列入待决台账。

### 6.2 键盘操作

| 检查项 | 操作 | 实测结果 | 判定 |
| --- | --- | --- | --- |
| Tab 焦点可见且不丢失 | 顶部连续按 Tab 24 次，读取 `activeElement` 的 `outline`/`boxShadow` | 24/24 有可见 outline 或阴影（`:focus-visible` 为 `3px solid #b54708`），停在 `BODY` 次数 = **0**；顺序依次经过输入框、`应用筛选`、`恢复默认`、`无结果组合` 等控件 | 通过 |
| Enter 提交筛选 | 修改 `filter-startDate` 为 `2026-11-02` 后焦点留在输入框按 Enter | URL 变为 `?startDate=2026-11-02&zoneId=Z01&readerType=student` 并触发刷新 | 通过 |
| Enter 图表下钻 | 聚焦 `chart-canvas-trend`、`chart-canvas-inventory` 后按 Enter | 分别打开对应趋势桶明细和库存首个非零状态明细（`.chart-canvas` 均有 `tabindex=0`、`role=button` 与中文 `aria-label`） | 下钻机制通过（库存明细数值问题见 VP-03） |
| Esc 返回下钻上级 | 明细打开按 Esc / 点击“返回上级 (Esc)” | 明细关闭、URL 去除 `detailMetric` 等下钻参数，焦点分别恢复到 `section-trend` / `section-ranking`；热力图场景保留 `hlZone/hlDay` 高亮 | 通过 |

### 6.3 管理区业务闭环与状态守恒（控制夹具独立副本）

| 用例 | 输入/操作 | 预期 | 实测结果 | 判定 |
| --- | --- | --- | --- | --- |
| 读者登记与检索 | 证号 `6600xxxxxx`、姓名“视觉走查读者”提交 | 201 并可在 `GET /readers` 查到 | 新读者 `readerId=R0004`，初始 `restricted=false` | 通过 |
| 借出与即时一致（I-R4-2） | 新读者借 `K02`（`businessAt=2026-11-30T12:00:00+08:00`），成功后立即查库存 | 生成 active 借阅，册与库存立即变化，无需补偿任务 | 借阅 `L0007 status=active`；立即查 `/inventory/summary` 得 `available=0`（基线 1）、在借 4→5 | 通过 |
| 归还与重复归还 409 | `2026-11-30T17:00:00+08:00` 归还，再点重复归还 | 册回在馆、库存恢复；重复归还拒绝且数据不变 | 归还后 `available=1`；重复归还页面显示 `LOAN_ALREADY_RETURNED` / HTTP 409 与“数据未变更” | 通过 |
| 受限读者借出 409 | 读者档案编辑打开受限开关保存，再借 `K02` | 409 `READER_RESTRICTED`、数据不变 | 页面提示含 `READER_RESTRICTED`（及“逾期不自动限制读者”说明） | 通过 |
| 图书检索与新增编目 | 检索“模拟书目 B0001”；提交 ISBN `9787008899001`、书名“视觉走查模拟书目” | 检索准确、新书目 201 | 检索 API `total=1`；新书目 `bookId=B0003` 可查询 | 通过 |
| 非法与合法损坏/维修恢复 | 点“对在借册登记损坏”；对 `K02` 点“损坏”→“维修恢复” | 在借损坏 409；`available→damaged→available` | 在借损坏被拒绝并显示 409；K02 状态行依次变为“损坏”再回到“在馆可借” | 通过（BR-4/BR-5 规则待签字） |
| 遗失级联终结未结借阅（补测） | 对 `on_loan` 的 `K01` 点击“遗失” | `K01→lost` 同事务将未结借阅改 `lost` | 提示“状态迁移成功：K01（on_loan → lost）…已在同一事务内终结未结借阅 L0006（状态 lost）”；API 确认 `L0006` 为 `lost`、无残留 active | 通过（BR-3 / A-04 规则待签字；不产生赔偿金/罚金记录） |
| 注销与守恒（补测） | 对 `available` 的 `K02` 点击“注销” | `K02→withdrawn` 且库存守恒 | 提示“K02（available → withdrawn）”；API 库存守恒 `copyTotal=5 = sumOfStatuses=5`、`openLoanCount=3 = onLoanCopyCount=3`、`balanced=true` | 通过（BR-6 规则待签字） |
| 库存分析页守恒展示 | 打开“库存分析” | 守恒条显示 `balanced=true` 与三级对应关系 | 文本为 `balanced = true 册件总数 5 / 五态之和 5 · 未结借阅 4 / 在借册 4`（借还测试阶段） | 通过 |

控制台与网络汇总：走查中非资源状态类的 JS `console.error` / `pageerror` 为 **0**；出现的 `Failed to load resource: 500/409/422` 与 `ERR_CONNECTION_REFUSED` 均一一对应本次主动注入的 500、冲突用例、比率明细 422 探针和主动停止后端测试。整个走查浏览器请求均发往 `127.0.0.1`，无外部域名请求。

---

## 7. 缺陷与未达标项登记（含严重级）

> 严重级口径按 `docs/trial/run-protocol.md` §7.3：阻断（守恒破坏/断网功能失效/外部请求/时钟漂移）、
> 严重（契约/口径不一致且有规避或性能严重超标、核心验收项失败）、一般、轻微。以下缺陷均为本节点实测观察，
> 不把计划阈值或未执行项写成已通过。

### 7.1 汇总表

| 缺陷 ID | 标题 | 严重级 | 关联争议/编号 | 关键实测证据 | 对正式放行的影响 |
| --- | --- | --- | --- | --- | --- |
| VP-01 | 库存守恒台账回放 SQL 约 10.6–11s，默认首屏与每次筛选的馆藏总览固定触发前端 8s 超时错误；KPI 卡片并发下亦多次超时 | 严重 | I-R2-3、I-R5-5（I-7/I-1）、I-R4-2 | `conservation=10600ms`；首屏 15/15 `inventory=error`、4/15 `cards=error`；筛选重绘 10/15 `cards=error`；`trial-dashboard-default-1920.png` 可见库存红框 `REQUEST_TIMEOUT` | 核心驾驶舱分区在正式库默认可用性失败；严重性能不达标 |
| VP-02 | 明细分页 p95 超 300ms；冷首屏/可交互/筛选重绘远超阈值，且浏览器慢指标正式样本每轮仅 5 次未达 100 次协议 | 严重 | I-R2-3、G-7、A-16 | 分页热 p95=488.08ms；冷首屏 8295.6ms；可交互 8387.5ms；筛选重绘 8100.8ms（4 图 4056.2ms）；KPI `/cards` 诊断 5699.7ms | 性能基线未通过，不得以开发机结果放行 |
| VP-03 | 下钻扩展筛选参数 `bucket/bucketEnd/weekday/status` 未在 OpenAPI/后端明细接口支持，明细 total 与桶/格/状态计数不一致；前端把本地 `state.*` 拼进“服务端筛选回显”栏 | 严重 | I-R2-5（G-10）、I-R5-5（I-2/I-4）、I-R2-4 | 趋势桶值 1 vs 明细 total 2；热力格值 1 vs 明细 total 2；`available` 状态计数 1 vs 明细 total 5（返回全部 5 册） | 图表与下钻明细对账不一致（违反卡片/图表/明细同口径裁决），必须修复契约与实现 |
| VP-04 | 同一全局筛选在卡片/趋势/明细与排行/热力图口径不一致：`ranking` 后端忽略 `categoryId`，`heatmap` 忽略 `zoneId`，`inventory` 忽略时间与读者类型，而筛选栏文案声称全部维度同时作用于全部图表 | 严重 | I-R5-5（I-1/I-6）、I-R2-5、I-R2-4 | 同 `Z02+C01+staff` 筛选：明细 total=0、趋势 `empty`，但排行接口 `total=334`（回显 `categoryId:null`）、热力图接口 `total=429`（回显 `zoneId:null`）；空态截图中 `Z05` 热力图仍显示其他区数据 | 全局筛选承诺与图表口径冲突；须契约+UI 同步明确适用范围或实现联动 |
| VP-05 | 数据集清单 `emptyFilters.EF-01` 原样参数（36 个月窗口）在正式库 UI 无法触发空态，全部受超时干扰 | 严重 | I-R2-6、I-R5-5（I-6）、I-R2-3 | EF-01 原样：`chart-empty=0`、`chart-error=4`、`cards=error`，而后端明细 API `total=0` | 用清单标准参数做空态验收会失败；与 VP-01 根因相关但单列记录验收场景缺口 |
| VP-06 | “零分母阅览区（Z03 无馆藏）”快捷按钮硬编码夹具说明，在正式库 Z03 实际有 14774 册（真正无馆藏区为 Z05） | 一般 | I-R5-5、I-R3-4、数据清单绑定 | SQL/明细接口 `copy_total`：`zoneId=Z03` 在正式库 `total=14774`，`Z05` 为 `0` | 点击“零分母”按钮在正式库不会得到零分母比率，误导验收人员 |
| VP-07 | 按钮 hover/激活背景态文字对比度 4.44:1 < 4.5:1 | 一般（轻微数值差） | I-R2-6（G-8） | axe-core：`reset-filter-btn > span`（恢复默认）`#1f5eff` on `#e9efff` = 4.44，14px normal | 违反 4.5:1 硬阈值，需调深文字或 hover 文字色 |
| VP-08 | 非比率非下钻 KPI 卡片脚注统一显示“去重指标 · 禁止分桶求和”，把可加计数指标（如损坏/遗失事件次数）也标为去重；部分长标签换行使同行 KPI 数值高低不齐 | 轻微 | I-R2-5（展示层口径标注） | `trial-dashboard-default-1920.png`：`damaged_event_count` 33 次、`lost_event_count` 15 次下方均显示“去重指标 · 禁止分桶求和”；`overdue_returned_count` 标签两行 | 不改变数值，但误导指标可加性理解 |
| VP-09 | 超时错误提示文案把真实业务慢查询超时也描述成“已注入超时或网络缓慢”；`.app-header` 的 `position:sticky` 受 `.app-shell{overflow-x:clip}` 影响未在长滚动截图中吸顶 | 轻微 | I-R2-6（错误提示可理解性） | `trial-dashboard-default-1920.png` 红框显示“（已注入超时或网络缓慢）”但本次未做任何超时注入 | 误导馆员以为处于故障注入模式 |

### 7.2 关键代码级根因与修复方向（供后续任务修复）

1. **VP-03 下钻参数断层（证据确凿）**：
   - 前端 `frontend/src/dashboard.ts:199-214`（`buildDetailQuery`）会发送 `bucket`、`bucketEnd`（仅月粒度非空，日粒度 `bucketEnd=''`）、`weekday`（热力图 `drillSource`）与 `status`（库存 `drillStatus`）。
   - `contracts/trial/openapi.yaml` 中 `/analytics/details/{metricId}` 的参数仅为 `metricId, StartDate, EndDate, ZoneId, CategoryId, ReaderType, Page, PageSize`；`backend/main.py:510-523`（`analytics_details`）同样只接收这些参数。FastAPI 默认忽略多余 query 参数（不返回 422），`StatsService._detail_spec` 的 WHERE 自然不含桶/星期/册状态条件。
   - 前端 `frontend/src/components/DetailPanel.vue:22-32` 的 `<div class="filter-echo">` 标签写“服务端筛选回显：”，第 25–28 行读 `detail.data.filters`（真服务端回显），但第 29–31 行却把本地 `state.bucket`、`state.hlDay`、`state.drillStatus` 追加在同一回显条内，使用户误以为服务端已回显并应用了这些条件。
   - 另外 `inventory` 下钻非 `on_loan` 状态统一用 `detailMetric='copy_status_count'`（`dashboard.ts:578`），后端对 `copy_status_count` 明细不按 `status` 过滤，故 `available` 显示全部 5 册。
   - **修复方向**：五方会签把桶区间（或规范化的 `loanAt`/`returnedAt` 下界与上界）、`weekday`（或明确 ISO 星期的日期表达式）、`status` 加入 OpenAPI `/analytics/details` 契约与后端 `_detail_spec` WHERE，并与 `metricId` 口径共用同一 WHERE（I-R2-5 RC-6）；`filters` 回显由服务端原样返回被接受的参数；前端只展示服务端回显字段，未生效维度禁止放在“服务端筛选回显”标签下；修复后重跑本报告三个数值断言用例（期望桶值=明细 total、格值=明细 total、状态数=明细 total）。
2. **VP-04 全局筛选维度不一致**：
   - `backend/main.py:456` 热力图 `parse_stats_filter(startDate, endDate, None, categoryId, readerType)` 将 `zoneId` 写死 `None`；`:477` 排行将 `categoryId` 写死 `None`；`:399` 库存 `inventory_summary` 只传 `zoneId, categoryId`（忽略时间与 `readerType`，库存属时点口径本可在文案说明，但全局筛选文案 `DashboardView.vue:8` 与分组 chip 未作区分）。
   - OpenAPI 对应接口参数列表本身也不含这些维度，前端 `api.ts:138-149` 却把非空维度统一 `encodeFilters` 发出（请求 URL 带上了 `zoneId=Z05`，服务端 `filters` 回显却是 `zoneId:null`，实测截图 `trial-dashboard-empty-1920.png` 左下请求脚注即可直接看到这一现象）。
   - **修复方向**：契约会签统一每张图的适用筛选维度矩阵；若某图适用 `zoneId`/`categoryId`，补进 OpenAPI 与后端 WHERE；若按设计不适用（如时点库存不受窗口影响），前端不得把被忽略维度显示为作用于该图的筛选 chip，且全局说明文案应精确列出“适用全部筛选的图”与“仅适用部分维度的图”。按钮“零分母阅览区”与“无结果组合”应从数据集元数据/清单动态读取（正式 Z05、夹具 Z03），消除 VP-06 硬编码。
3. **VP-01/VP-02 性能根因修复方向**：消除 `conservation()` 对 60 万行历史流水的逐行相关子查询（可改为按 `copy_id` 分组取最大事件 id/时间的单次聚合 JOIN 或窗口函数，且仅在需要时执行、结果缓存到只读校验而非每次库存查询内联回放 5 万册字典）；为 `cards()` 消除重复计算的时点指标（`on_loan_rate`、`overdue_open_rate` 内部重复查 `on_loan_copy_count`/`copy_total`）；为归还时间窗口和状态查询补齐复合索引/覆盖索引或按日聚合表（同事务维护保证 I-R4-2 即时一致）；在客户四核/8GB 参考机上按 100 次/轮复测。超时提示文案（VP-09）应在非 Mock 真实模式下区分“请求超时”与“本地故障注入”。

### 7.3 测试脚本自身的修正与透明记录（非被测产品缺陷）

为保证证据可信度，记录本次采集过程中发现并修正的**测量脚本输入/实现问题**：
1. 首轮组合筛选截图曾选 `startDate=2026-10-01, zoneId=Z01, categoryId=C02`：因正式库 Z01 不收藏 C02，该组合恰好是空组合，拍出 `total=0` 不符合“展开真实明细”要求。核对正式库 `zone×category` 分布后改为 Z03 收藏 C02 的 `Z03+C02` 并重拍，现 PNG 为 `total=4003` 的 10 行真实明细。首轮 JSON 保留在临时目录 `walkthrough-summary.json` 的 archive 中。
2. 首轮正式空态截图曾用 `emptyFilters.EF-01` 原样 36 月窗口，结果全部分区超时、0 个空态元素。本次将 `EF-01` 原样保留为独立诊断失败用例（`TRI-EMPTY-EF01-VERBATIM`），交付 PNG 改用同一数据清单中明确标注“用于零分母与空态验收”的 `zeroDenominatorFilter`（`zoneId=Z05`），得到 3 个真实空态面板与 `total=0` 明细，未删除任何失败记录。
3. 小样本试测时浏览器首屏里程碑曾放在页面内 rAF 循环中，部分页面因 rAF 节流 60s 未回调导致脚本抛错；已改为 CDP 同步 `evaluate` 轮询并重跑了全部正式测量（首轮失败的 API 部分也已完整重跑，不是新旧数据拼接）。正式 CSV 来自同一次完整无异常的 `measure.py` 运行（退出码 0）。
4. 初版整画布“最暗 1.5% 像素”对比度抽样误把柱线填充色当文字，改用文字核心像素色匹配后复测通过（原始两种输出均保留在临时审计文件）。

---

## 8. 正式复验缺口与待决条件（不编造资源、日期或人员）

| 关联争议/条件编号 | 未决内容 | 本次状态 | 解除与复验要求 |
| --- | --- | --- | --- |
| I-R2-1（阻断） | 断网 Windows 10/11 x64 干净参考机由谁提供、是否未装 Python/Docker；交付包内置运行时；验收人员 | 未提供、未确认；本机为开发机，未跑正式交付包 zip 与断网启动 | 客户确认参考机提供方与 Windows 具体版本；在干净机执行 `start.bat` 60s 健康、断网 DevTools 网络面板与静态扫描；明确 `xmlns` 豁免口径 |
| I-R2-3 / A-16 | 四核 CPU、8 GB 内存、SSD 参考硬件确认；首屏可交互≤3s 是否独立保留（人工裁决未单列）；并发定义；p95 协议 | 本机 8 核/23.26GB，不符参考硬件；浏览器组正式样本 5/轮而非 100/轮；`/cards` 仅诊断小样本 | 在客户确认的参考机运行：`python tests/trial_experience/measure.py --samples-per-round 100 --browser-samples-per-round 100 --work-dir <新目录>`，使浏览器正式轮也满 100 样本；对 KPI 汇总 `/cards` 同样执行满 100 样本正式组（当前 measure.py 中 `summary_filter` 固定查询为热力图聚合；若契约会签指定 `/cards` 为汇总正式代表查询，应调整 `summary_filter` 的固定 path 为 `/analytics/cards` 后重跑） |
| I-R2-6 / G-8 / R6-1 | Chrome 未安装；有头最大化窗口与系统缩放、验收当日精确版本；默认浅色/深色定案（P-09）；正式视觉规范文档 `docs/visual-spec.md` 会签；axe DevTools 或 Lighthouse 正式扫描 | Edge 已覆盖 4 视口布局+1920 全量；Chrome 4 个组合全部未覆盖；headless 视口替代有头最大化；使用本地 axe-core 而非浏览器扩展；表格页 axe incomplete 未逐一人工测色 | 在装有验收当日 Chrome/Edge 的干净机补齐 Chrome 4 视口与 1920 双浏览器全量；用 axe DevTools/Lighthouse 复扫并人工复核全部 incomplete（含表格层叠、tooltip 浮出态）；统一 R6-1 与 G-8 浏览器版本口径；修复 VP-07 4.44 对比度后复验 |
| I-R5-5 / G-16 / I-R2-5 | 交互规格文档会签；每图下钻路径、返回层级、筛选联动范围冻结；VP-03/VP-04 修复后复验 | 机制性下钻/返回/URL/键盘通过，但数值一致性与全局筛选适用范围未通过 | 先完成 OpenAPI、Mock 与后端对 `bucket/weekday/status/zoneId/categoryId` 的契约对齐，再按本报告用例重测三类下钻数值相等与跨图一致；A-14 子类下钻是否继续暂缓需产品确认 |
| I-R2-4 | OpenAPI、指标字典、Mock 五方会签；破坏性变更流程；`MO-01/02/04/05/06/08/09` 已知契约缺口 | 上游 `reports/trial/integration.json` 已记录 7 项契约发现；本节点复现 MO-05（比率明细 422 vs Mock 200 的口径差异）相关行为，未改契约 | 契约会签同步修改 OpenAPI、Mock、后端与前端并全量跑同一契约测试；详见上游 `integration.json` `contractFindings` |
| I-R1-1 / P-06、I-R3-2 / A-03/A-04 | 五态三态合并假设、BR-1~BR-7（逾期派生、受限、遗失级联、损坏仅限在馆、维修恢复、注销限制）人工逐项签字 | 原型按草案实现并通过 UI 实测，规则本身仍标“待验证” | 客户/业务负责人签字确认范围矩阵与状态迁移矩阵后冻结 |
| I-R3-1 / A-05 | 快照日 2026-11-30、cutoff `23:59:59+08:00`、截止后回补录入是否允许 | 试运行按固定 asOf 执行，界面展示来自服务端 `cutoffAt`；本次未重跑伪时钟测试（由数据实验节点覆盖） | 人工确认快照日与回补策略；正式测试保留伪系统时钟一致性测试 |
| I-R6-2 / I-R6-6 | 跨机两次生成规范化哈希一致性；交付包齐套；测试报告六要素齐套 | 本节点复算本机哈希与 `dataset_meta` 及上游报告一致；本报告附六要素用例表；跨机复现未执行 | 在干净参考机重新生成并比对 `85d16e1965e63bee44f4b4eccaadd04d6e0a96b453f17bef9a4e5f4e0973937f`；按交付清单核对齐套件 |
| 工期、预算、实名负责人、验收人员 | 会议材料未提供 | 本报告只使用脚本与角色标签，不编造人名、日期或费用 | 由客户补齐后再排期与签署放行单 |

---

## 9. 交付文件与脚本索引（仅本节点授权范围）

- `tests/trial_experience/measure.py`：性能测量主脚本（真实 `app/main.py`、冷热缓存、最近秩 p95、checkpoint、CSV 与汇总 JSON 输出）。
- `tests/trial_experience/browser_perf.mjs`：首屏与筛选重绘浏览器测量助手（被 `measure.py` 调用）。
- `tests/trial_experience/walkthrough.md`：按 `app/README.md` 启动真实模式的完整走查规程（输入、操作、预期、证据、争议待决表）。
- `tests/trial_experience/walkthrough_browser.mjs`、`run_walkthrough.py`：五张 PNG、管理闭环、交互/键盘、三态代理、对比度与四分辨率采集脚本（当前代码已包含 `Z03+C02` 非空筛选与清单 `zeroDenominatorFilter` 空态截图逻辑；`rerun_capture.py` 记录了对这两张截图的单独复跑与合并汇总方式）。
- `tests/trial_experience/digest.py`、`build_report.py`：结果汇总与本报告生成工具。
- `reports/trial/performance-samples.csv`：原始测量样本 2617 行数据（UTF-8 BOM，约 1.48 MiB），含 `metricGroup、query、cacheState、roundType、roundIndex、sampleIndex、sampleValueMs、thresholdMs、groupFormalNearestRankP95Ms、protocolComplete、concurrency、httpStatus、extraJson` 等列。`groupFormalNearestRankP95Ms` 填在该组 `roundType=formal` 行上；`filter_repaint_e2e` 为页面级指标，其 `httpStatus/success` 留空，分区结果见 `extraJson.blockStates`。
- `reports/trial/experience.md`：本报告。
- 五张指定截图（`visuals/captures/`）：见 5.2 表。其他过程截图、数据库副本、JSON 日志均保存在仓库外临时目录 `@home\AppData\Local\Temp\opencode\trial-visual-performance`，不污染交付路径。

---

## 10. 六要素用例明细附录（I-R6-6 / G-15）

环境列统一包含：浏览器精确版本、视口、缩放/主题、`asOf=2026-11-30T23:59:59+08:00` 与数据集类型。下表由自动化结果直接生成；“不符合预期”行即第 7 节缺陷或性能未达标对应证据。

| 用例 ID | 环境 | 步骤 | 预期 | 实际 | 证据 | 严重级 | 判定 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| CAP-DEFAULT | Chromium 159.0.4402.78 / 1920×1080 / formal 10000/50000/20000/300000 / zoom 100%（deviceScaleFactor=1） / asOf 2026-11-30T23:59:59+08:00 | 真实 API 构建直接打开 /，等待默认筛选（2026-11-01..2026-12-01）全部驾驶舱请求结束 | 首屏 KPI 与 5 图分区完成渲染，无超时错误 | modeTag=真实 API · /api/v1；waitSettled=7300ms；分区状态={"inventory":"error:code: REQUEST_TIMEOUT","trend":"ready","heatmap":"ready","ranking":"ready","health":"ready","cards":"ready","detail":"closed"}；借出册次 KPI=10038 册次（接口明细 total=10038） | visuals/captures/trial-dashboard-default-1920.png | 严重 | 符合预期（检查项通过） |
| CAP-FILTERED | Chromium 159.0.4402.78 / 1920×1080 / formal 10000/50000/20000/300000 / zoom 100%（deviceScaleFactor=1） / asOf 2026-11-30T23:59:59+08:00 | 填写 startDate=2026-10-01、endDate=2026-12-01，选择分类 C02 与阅览区 Z03（Z03 收藏 C02），点击 C02 排行下钻并滚动至明细面板 | 筛选回显、明细 total 与 API 一致，明细行非空真实展示，URL 带筛选与下钻参数 | KPI 借出册次 默认=10038 册次 → 筛选后=4003 册次（API=4003）；total = 4003（明细 API total=4003）；表格行=10；回显="服务端筛选回显： 区间 [2026-10-01, 2026-12-01） 阅览区=Z03 分类=C02 读者类型=全部" | visuals/captures/trial-dashboard-filtered-1920.png | 严重 | 符合预期（检查项通过） |
| I-R5-5-I5-URL | Chromium 159.0.4402.78 / 1920×1080 / formal 10000/50000/20000/300000 / zoom 100%（deviceScaleFactor=1） / asOf 2026-11-30T23:59:59+08:00 | 在组合筛选+下钻 URL 上执行浏览器刷新，并将 URL 复制到新标签页打开 | 刷新后与新标签页的明细 total、筛选与下钻参数完全一致 | 原="total = 4003" 刷新后="total = 4003" 新标签页="total = 4003"；URL 含 zoneId/categoryId/detailMetric=true | reports/trial/experience.md | 严重 | 符合预期（检查项通过） |
| I-R5-5-PRESET-EMPTY | Chromium 159.0.4402.78 / 1920×1080 / formal 10000/50000/20000/300000 / zoom 100%（deviceScaleFactor=1） / asOf 2026-11-30T23:59:59+08:00 | 在正式规模库点击页面内置“无结果组合（Z02 + 文学 + staff）”按钮，并核对卡片、明细、趋势、排行、热力图 | 同一组全局筛选下各汇总视图与下钻明细口径一致；不支持的筛选维度应明示或从全局联动文案中排除 | 明细 API total=0、趋势分区=empty；但排行接口返回 total=334（忽略 categoryId，回显 filters={"startDate":"2026-11-01","endDate":"2026-12-01","zoneId":"Z02","categoryId":null,"readerType":"staff"}），热力图接口 total=429（忽略 zoneId，回显 filters={"startDate":"2026-11-01","endDate":"2026-12-01","zoneId":null,"categoryId":"C01","readerType":"staff"}） | reports/trial/experience.md | 严重 | 不符合预期（记缺陷/未通过） |
| TRI-LOADING | Chromium 159.0.4402.78 / 1920×1080 / formal 经本地延迟代理 / zoom 100%（deviceScaleFactor=1） / asOf 2026-11-30T23:59:59+08:00 | 本地 HTTP 代理对 /api/v1/analytics/* 与 /api/v1/inventory/* 注入 2.6s 延迟后打开驾驶舱 | KPI 与图表区显示骨架屏/加载反馈，不显示旧数据或伪造数值 | 可见 chart-loading=5、cards-loading=true、el-skeleton=6；代理延迟 2600ms | visuals/captures/trial-dashboard-loading-1920.png | 一般 | 符合预期（检查项通过） |
| TRI-EMPTY-EF01-VERBATIM | Chromium 159.0.4402.78 / 1920×1080 / formal 10000/50000/20000/300000 / zoom 100%（deviceScaleFactor=1） / asOf 2026-11-30T23:59:59+08:00 | 直接应用 dataset_meta.emptyFilters EF-01（含 36 个月窗口）：{"categoryId":"C01","endDate":"2026-12-01","readerType":"student","startDate":"2023-12-01","zoneId":"Z04"} | 界面各空分区呈现空态提示且明细 total=0（而非接口超时错误） | wait=8523ms；chart-empty=0、chart-error=4；明细 API total=0（后端明细本身为空集）；分区状态={"inventory":"error:code: REQUEST_TIMEOUT","trend":"error:code: REQUEST_TIMEOUT","heatmap":"error:code: REQUEST_TIMEOUT","ranking":"ready","health":"error:code: REQUEST_TIMEOUT","cards":"error","detail":"closed"} | reports/trial/experience.md | 严重 | 不符合预期（记缺陷/未通过） |
| TRI-EMPTY | Chromium 159.0.4402.78 / 1920×1080 / formal 10000/50000/20000/300000 / zoom 100%（deviceScaleFactor=1） / asOf 2026-11-30T23:59:59+08:00 | 应用数据集清单 zeroDenominatorFilter 的 {"zoneId":"Z05"}（清单注明用于空态验收）并保留默认窗口 [2026-11-01,2026-12-01)，点击借出卡片展开明细 | 图表与明细呈现空态提示、借出册次为 0、明细 total=0，无负数或伪造记录 | chart-empty 总=3、完整落入视口=2、detail-empty=1；明细 API total=0；KPI 借出=0 册次；分区状态={"inventory":"error:code: REQUEST_TIMEOUT","trend":"empty","heatmap":"ready","ranking":"empty","health":"empty","cards":"ready","detail":"empty"}（inventory 仍因台账回放 8s 超时另记性能缺陷） | visuals/captures/trial-dashboard-empty-1920.png | 一般 | 符合预期（检查项通过） |
| TRI-ERROR | Chromium 159.0.4402.78 / 1920×1080 / formal 经本地 500 注入代理 / zoom 100%（deviceScaleFactor=1） / asOf 2026-11-30T23:59:59+08:00 | 本地 HTTP 代理对统计接口直接返回符合契约的 HTTP 500 INJECTED_500 错误体，打开驾驶舱 | 显示错误码、HTTP 状态与重试入口；隐藏旧 KPI 数据冒充新数据；页面不崩溃 | cards-error="指标卡片加载失败（INJECTED_500） 服务端返回失败响应（错误态演示）。恢复请求后点击重试即可清除。 重试"；chart-error=5（首个：加载失败，已隐藏旧图表数据 服务端返回失败响应（错误态演示）。恢复请求后点击重试即可清除。 code: INJECTED_500 HTTP 500 requestId: local-proxy-inj）；重试按钮=6；旧 KPI 网格存在=0 | visuals/captures/trial-dashboard-error-1920.png | 一般 | 符合预期（检查项通过） |
| TRI-ERROR-RECOVERY | Chromium 159.0.4402.78 / 1920×1080 / formal 经本地代理 / zoom 100%（deviceScaleFactor=1） / asOf 2026-11-30T23:59:59+08:00 | 撤销代理 500 注入后点击卡片“重试”按钮 | 重新发起请求并恢复正常内容，错误态清除 | 重试后分区状态={"inventory":"error:code: REQUEST_TIMEOUT","trend":"ready","heatmap":"ready","ranking":"ready","health":"ready","cards":"ready","detail":"closed"} | reports/trial/experience.md | 一般 | 符合预期（检查项通过） |
| F-DASH-READY | Chromium 159.0.4402.78 / 1920×1080 / control fixture（book=2, copy=5, reader=3, loan=6） / zoom 100%（deviceScaleFactor=1） / asOf 2026-11-30T23:59:59+08:00 | 打开驾驶舱默认页，检查真实 API 模式、模拟数据标识、asOf 与 5 图分区 | 真实 API 标签、模拟数据、asOf=2026-11-30T23:59:59+08:00，5 图 canvas 渲染 | KPI 借出=6 册次；状态={"inventory":"ready","trend":"ready","heatmap":"ready","ranking":"ready","health":"ready","cards":"ready","detail":"closed"} | walkthrough 记录 + fixture-dashboard-1920.png（临时证据目录） | 严重 | 符合预期（检查项通过） |
| I-R5-5-I1-FILTER | Chromium 159.0.4402.78 / 1920×1080 / control fixture（book=2, copy=5, reader=3, loan=6） / zoom 100%（deviceScaleFactor=1） / asOf 2026-11-30T23:59:59+08:00 | 通过下拉框选择阅览区 Z01（联动提交），等待所有关联卡片与图表刷新 | 卡片/趋势/热力图/排行同步请求并更新；KPI 与接口值一致；回显与筛选一致 | KPI 借出=4 册次 vs API=4；chart-canvas ready=6；请求脚注=5 条含 zoneId；heatmap 接口 total=6 | reports/trial/experience.md | 严重 | 符合预期（检查项通过） |
| KEY-ENTER-FILTER | Chromium 159.0.4402.78 / 1920×1080 / control fixture（book=2, copy=5, reader=3, loan=6） / zoom 100%（deviceScaleFactor=1） / asOf 2026-11-30T23:59:59+08:00 | 修改开始日期为 2026-11-02，焦点留在开始日期输入框内按 Enter | 提交表单并同步到 URL 与请求，所有关联卡片/图表刷新 | URL=http://127.0.0.1:18802/?startDate=2026-11-02&zoneId=Z01&readerType=student | reports/trial/experience.md | 一般 | 符合预期（检查项通过） |
| KEY-TAB-FOCUS | Chromium 159.0.4402.78 / 1920×1080 / control fixture（book=2, copy=5, reader=3, loan=6） / zoom 100%（deviceScaleFactor=1） / asOf 2026-11-30T23:59:59+08:00 | 从页面顶部连续按 Tab 24 次，逐次读取 document.activeElement 的 outline 与 boxShadow | 焦点在可交互控件间顺序移动、不丢失到 body，焦点指示可见 | 24 次中 outline 或阴影可见=24，停在 BODY 次数=0；示例序列=filter-endDate → INPUT → INPUT → INPUT → apply-filter-btn → reset-filter-btn → preset-empty → preset-zero | reports/trial/experience.md | 一般 | 符合预期（检查项通过） |
| I-R5-5-I2-TREND | Chromium 159.0.4402.78 / 1920×1080 / control fixture（book=2, copy=5, reader=3, loan=6） / zoom 100%（deviceScaleFactor=1） / asOf 2026-11-30T23:59:59+08:00 | 键盘聚焦借阅趋势 canvas（tabindex=0）并按 Enter 下钻首个桶 | 进入对应借出/归还明细并沿用全局筛选与桶区间，显示返回入口 | 筛选回显="服务端筛选回显： 区间 [2026-11-02, 2026-12-01） 阅览区=Z01 分类=全部 读者类型=student 桶起点=2026-11-03"；返回按钮可见=true；URL=http://127.0.0.1:18802/?startDate=2026-11-02&zoneId=Z01&readerType=student&detailMetric=loan_out_count&drillSource=trend&drillLabel=%E5%80%9F%E5%87%BA%E8%B6%8B%E5%8A%BF%E6%A1%B6+2026-11-03%EF%BC%88%E6%97%A5%EF%BC%89&bucket=2026-11-03 | reports/trial/experience.md | 严重 | 符合预期（检查项通过） |
| I-R2-5-TREND-BUCKET-VALUE | Chromium 159.0.4402.78 / 1920×1080 / control fixture（book=2, copy=5, reader=3, loan=6） / zoom 100%（deviceScaleFactor=1） / asOf 2026-11-30T23:59:59+08:00 | 核对趋势桶下钻明细面板显示的 total、服务端返回的 filters 回显，以及带 bucket 参数的明细接口 | 明细 total = 所点击桶的借出册次，服务端筛选回显包含桶区间 | 桶 2026-11-03 图表借出册次=1，明细面板显示 total=2；带 bucket 请求 API 返回 total=2 且 filters={"startDate":"2026-11-02","endDate":"2026-12-01","zoneId":"Z01","categoryId":null,"readerType":"student"} | reports/trial/experience.md | 严重 | 不符合预期（记缺陷/未通过） |
| KEY-ESC-BACK | Chromium 159.0.4402.78 / 1920×1080 / control fixture（book=2, copy=5, reader=3, loan=6） / zoom 100%（deviceScaleFactor=1） / asOf 2026-11-30T23:59:59+08:00 | 明细打开时按 Escape | 明细面板关闭，URL 移除下钻参数，焦点回到来源分区 | 剩余明细面板=0；activeElement.id=section-trend；URL=http://127.0.0.1:18802/?startDate=2026-11-02&zoneId=Z01&readerType=student | reports/trial/experience.md | 一般 | 符合预期（检查项通过） |
| I-R2-5-RANKING-VALUE | Chromium 159.0.4402.78 / 1920×1080 / control fixture（book=2, copy=5, reader=3, loan=6） / zoom 100%（deviceScaleFactor=1） / asOf 2026-11-30T23:59:59+08:00 | 点击 C01 排行下钻后核对明细 total 与同筛选（categoryId=C01）明细接口 total | 明细 total 与分类筛选明细一致（categoryId 是契约支持的明细参数） | 面板="total = 4"（解析 4），同筛选 API total=4 | reports/trial/experience.md | 一般 | 符合预期（检查项通过） |
| I-R5-5-I3-RANKING | Chromium 159.0.4402.78 / 1920×1080 / control fixture（book=2, copy=5, reader=3, loan=6） / zoom 100%（deviceScaleFactor=1） / asOf 2026-11-30T23:59:59+08:00 | 点击 C01 排行下钻按钮，核对明细分类与 total，再点击“返回上级” | 明细带 categoryId=C01 回显，返回后明细关闭且焦点回到排行分区 | 下钻 total = 4，回显="服务端筛选回显： 区间 [2026-11-01, 2026-12-01） 阅览区=全部 分类=C01 读者类型=全部"；返回后 detail 存在=0，焦点=section-ranking | reports/trial/experience.md | 严重 | 符合预期（检查项通过） |
| I-R5-5-I4-HEATMAP | Chromium 159.0.4402.78 / 1920×1080 / control fixture（book=2, copy=5, reader=3, loan=6） / zoom 100%（deviceScaleFactor=1） / asOf 2026-11-30T23:59:59+08:00 | 对热力图 canvas 内实际蓝色单元格像素中心执行鼠标点击，打开明细后按 Esc | 单元格点击打开对应阅览区+星期明细并高亮；Esc 关闭明细但保留热力图高亮 | 点击坐标={"x":586,"y":84}；明细打开=true；高亮 Esc 前="二层期刊区 · 星期5" Esc 后="二层期刊区 · 星期5"；URL=http://127.0.0.1:18802/?hlZone=Z02&hlDay=5 | reports/trial/experience.md | 严重 | 符合预期（检查项通过） |
| I-R2-5-HEATMAP-CELL-VALUE | Chromium 159.0.4402.78 / 1920×1080 / control fixture（book=2, copy=5, reader=3, loan=6） / zoom 100%（deviceScaleFactor=1） / asOf 2026-11-30T23:59:59+08:00 | 核对热力格单元格点击后明细面板 total 与该阅览区×星期的格值（格计数来自 /analytics/heatmap） | 明细 total = 该热力格借出册次，服务端对明细查询应用 weekday/星期条件 | 点击热力格 Z02 周5 格值=1，明细面板显示 total=2 | reports/trial/experience.md | 严重 | 不符合预期（记缺陷/未通过） |
| I-R2-5-INV-STATUS-VALUE | Chromium 159.0.4402.78 / 1920×1080 / control fixture（book=2, copy=5, reader=3, loan=6） / zoom 100%（deviceScaleFactor=1） / asOf 2026-11-30T23:59:59+08:00 | 键盘聚焦馆藏总览图表按 Enter 下钻首个非零状态，核对明细 total 与该状态计数 | 明细 total = 对应册件状态的计数，服务端应用 status 筛选 | detailMetric=copy_status_count drillStatus=available：明细 total=5 vs 库存状态计数=1 | reports/trial/experience.md | 严重 | 不符合预期（记缺陷/未通过） |
| I-R5-5-I6-EMPTY | Chromium 159.0.4402.78 / 1920×1080 / control fixture（book=2, copy=5, reader=3, loan=6） / zoom 100%（deviceScaleFactor=1） / asOf 2026-11-30T23:59:59+08:00 | 点击“无结果组合（Z02 + 文学 + staff）”快捷按钮（规程 I-6 组合） | 显示空态提示，明细 total=0，不出现负数或错误页 | 分区状态={"inventory":"ready","trend":"empty","heatmap":"ready","ranking":"ready","health":"ready","cards":"ready","detail":"closed"}；明细 API total=0；负数 KPI=0 | fixture-empty-1920.png（临时证据目录） | 一般 | 符合预期（检查项通过） |
| RATE-ZERO-DENOM | Chromium 159.0.4402.78 / 1920×1080 / control fixture（book=2, copy=5, reader=3, loan=6） / zoom 100%（deviceScaleFactor=1） / asOf 2026-11-30T23:59:59+08:00 | 应用 Z03 零馆藏组合并查询运营健康接口，再直接请求 on_loan_rate 明细 | 比率 value=null 且返回分子 0/分母 0，不出现 NaN/负数；比率直接下钻按契约/规则处理 | Z03 health items=[{"metricId":"on_loan_rate","value":null,"numerator":0,"denominator":0},{"metricId":"overdue_open_rate","value":null,"numerator":0,"denominator":0},{"metricId":"return_on_time_rate","value":null,"numerator":0,"denominator":0}]；直接比率明细 HTTP 422 | reports/trial/experience.md | 轻微 | 符合预期（检查项通过） |
| I-R5-5-I7-INJECT500 | Chromium 159.0.4402.78 / 1920×1080 / control fixture（book=2, copy=5, reader=3, loan=6） / zoom 100%（deviceScaleFactor=1） / asOf 2026-11-30T23:59:59+08:00 | 本地拦截注入 /analytics/cards HTTP 500 后提交筛选，再解除注入点击“重试” | 显示稳定错误码与重试入口、隐藏旧卡片数据、恢复后正常显示 | 错误提示="指标卡片加载失败（INJECTED_500） 服务端返回失败响应（错误态演示）。恢复请求后点击重试即可清除。 重试"；错误时旧 KPI 隐藏=true；重试后恢复=true | reports/trial/experience.md | 一般 | 符合预期（检查项通过） |
| MGR-READER-REGISTER | Chromium 159.0.4402.78 / 1920×1080 / control fixture（book=2, copy=5, reader=3, loan=6） / zoom 100%（deviceScaleFactor=1） / asOf 2026-11-30T23:59:59+08:00 | 填写证号 6600117157、姓名“视觉走查读者”并提交 | HTTP 201 成功提示且 GET /readers 可查 | readerId=R0004；restricted=false | reports/trial/experience.md | 严重 | 符合预期（检查项通过） |
| MGR-CHECKOUT | Chromium 159.0.4402.78 / 1920×1080 / control fixture（book=2, copy=5, reader=3, loan=6） / zoom 100%（deviceScaleFactor=1） / asOf 2026-11-30T23:59:59+08:00 | 为新建读者借出 K02（businessAt=2026-11-30T12:00:00+08:00），随后立即查询库存汇总 | 借出成功（201）、生成 active 借阅；可借由 1 变 0、在借由 4 变 5（I-R4-2 下一次查询即一致） | loanId=L0007 status=active；库存 available=0 | reports/trial/experience.md | 严重 | 符合预期（检查项通过） |
| MGR-RETURN-AND-409 | Chromium 159.0.4402.78 / 1920×1080 / control fixture（book=2, copy=5, reader=3, loan=6） / zoom 100%（deviceScaleFactor=1） / asOf 2026-11-30T23:59:59+08:00 | 归还该借阅后立即查库存，再点击“重复归还”测试按钮 | 归还后 available 恢复 1；重复归还返回 409 LOAN_ALREADY_RETURNED 且页面解释、数据不变 | 归还后 available=1；重复归还页面包含 LOAN_ALREADY_RETURNED=true | reports/trial/experience.md | 严重 | 符合预期（检查项通过） |
| MGR-RESTRICTED-409 | Chromium 159.0.4402.78 / 1920×1080 / control fixture（book=2, copy=5, reader=3, loan=6） / zoom 100%（deviceScaleFactor=1） / asOf 2026-11-30T23:59:59+08:00 | 在读者档案设为受限后尝试借出 K02 | 返回 409 READER_RESTRICTED，页面解释原因且不写新借阅 | 页面包含 READER_RESTRICTED=true | reports/trial/experience.md | 严重 | 符合预期（检查项通过） |
| MGR-BOOK-CREATE | Chromium 159.0.4402.78 / 1920×1080 / control fixture（book=2, copy=5, reader=3, loan=6） / zoom 100%（deviceScaleFactor=1） / asOf 2026-11-30T23:59:59+08:00 | 按“模拟书目 B0001”检索验证搜索，再填写 ISBN=9787008899001、书名“视觉走查模拟书目”提交编目并查询 | 检索返回目标书目；书目创建成功（201）并可查询；页面无横向破版 | 检索“模拟书目 B0001”API total=1；新 bookId=B0003；横向溢出=false | reports/trial/experience.md | 严重 | 符合预期（检查项通过） |
| MGR-COPY-TRANSITIONS | Chromium 159.0.4402.78 / 1920×1080 / control fixture（book=2, copy=5, reader=3, loan=6） / zoom 100%（deviceScaleFactor=1） / asOf 2026-11-30T23:59:59+08:00 | 执行“对在借册登记损坏”测试按钮，再对 K02 依次执行损坏→维修恢复 | 在借册损坏返回 409 ILLEGAL_TRANSITION；K02 状态 available→damaged→available 且页面同步 | 在借损坏 409=true；K02 损坏后行文本含损坏=true；恢复后行文本=K02 3100000000002 B0001 Z01 在馆可借 损坏 遗失 注销 | reports/trial/experience.md | 严重 | 符合预期（检查项通过） |
| MGR-INVENTORY | Chromium 159.0.4402.78 / 1920×1080 / control fixture（book=2, copy=5, reader=3, loan=6） / zoom 100%（deviceScaleFactor=1） / asOf 2026-11-30T23:59:59+08:00 | 打开库存分析页，读取分组图表与守恒条 | balanced = true，五态之和与在借对账一致 | balanced = true 册件总数 5 / 五态之和 5 · 未结借阅 4 / 在借册 4 | fixture-inventory-1920.png（临时证据目录） | 严重 | 符合预期（检查项通过） |
| I-R5-5-I7-STOP-BACKEND | Chromium 159.0.4402.78 / 1920×1080 / control fixture（book=2, copy=5, reader=3, loan=6） / zoom 100%（deviceScaleFactor=1） / asOf 2026-11-30T23:59:59+08:00 | 驾驶舱加载完成后真实停止 uvicorn 后端进程，再提交筛选触发请求失败；随后重启后端并点击重试 | 断后端时显示连接失败错误与重试入口、不崩溃；重启后可恢复 | 停止后端时状态={"inventory":"error:code: NETWORK_UNREACHABLE","trend":"error:code: NETWORK_UNREACHABLE","heatmap":"error:code: NETWORK_UNREACHABLE","ranking":"error:code: NETWORK_UNREACHABLE","health":"error:code: NETWORK_UNREACHABLE","cards":"error","detail":"closed"}，含连接失败说明=true；重启后 KPI 恢复=true | reports/trial/experience.md | 严重 | 符合预期（检查项通过） |
| CONSOLE-CLEAN | Chromium 159.0.4402.78 / 1920×1080 / control fixture（book=2, copy=5, reader=3, loan=6） / zoom 100%（deviceScaleFactor=1） / asOf 2026-11-30T23:59:59+08:00 | 汇总全流程 console.error（剔除已主动注入的 4xx/5xx 资源加载日志）与网络层失败 | 无非预期 JavaScript 异常（主动停止后端与断网类失败单独说明） | console.error 非资源状态类=0 条；requestfailed 事件=6 个（含主动停止后端与超时注入） | reports/trial/experience.md | 一般 | 符合预期（检查项通过） |
| RES-1920x1080-dashboard | Chromium 159.0.4402.78 / 1920×1080 / formal 10000/50000/20000/300000 / zoom 100%（deviceScaleFactor=1） / asOf 2026-11-30T23:59:59+08:00 | 打开 http://127.0.0.1:18801/?view=dashboard，100% 缩放、默认浅色主题，检查页面横向滚动、非滚动容器越界、文字非省略号裁切、图表裁切与排除项按钮入口 | 无页面级横向滚动、无非预期文字截断、图表不裁切、排除功能无按钮/链接入口 | 耗时=8396ms；maxScrollX=0；非滚动容器越界元素=0；非省略号隐藏裁切=0；canvas 异常=0；排除入口命中=0 | reports/trial/experience.md | 轻微 | 符合预期（检查项通过） |
| RES-1920x1080-circulation | Chromium 159.0.4402.78 / 1920×1080 / formal 10000/50000/20000/300000 / zoom 100%（deviceScaleFactor=1） / asOf 2026-11-30T23:59:59+08:00 | 打开 http://127.0.0.1:18801/?view=circulation，100% 缩放、默认浅色主题，检查页面横向滚动、非滚动容器越界、文字非省略号裁切、图表裁切与排除项按钮入口 | 无页面级横向滚动、无非预期文字截断、图表不裁切、排除功能无按钮/链接入口 | 耗时=1302ms；maxScrollX=0；非滚动容器越界元素=0；非省略号隐藏裁切=0；canvas 异常=0；排除入口命中=0 | reports/trial/experience.md | 轻微 | 符合预期（检查项通过） |
| RES-1920x1080-books | Chromium 159.0.4402.78 / 1920×1080 / formal 10000/50000/20000/300000 / zoom 100%（deviceScaleFactor=1） / asOf 2026-11-30T23:59:59+08:00 | 打开 http://127.0.0.1:18801/?view=books，100% 缩放、默认浅色主题，检查页面横向滚动、非滚动容器越界、文字非省略号裁切、图表裁切与排除项按钮入口 | 无页面级横向滚动、无非预期文字截断、图表不裁切、排除功能无按钮/链接入口 | 耗时=1314ms；maxScrollX=0；非滚动容器越界元素=0；非省略号隐藏裁切=0；canvas 异常=0；排除入口命中=0 | reports/trial/experience.md | 轻微 | 符合预期（检查项通过） |
| RES-1920x1080-copies | Chromium 159.0.4402.78 / 1920×1080 / formal 10000/50000/20000/300000 / zoom 100%（deviceScaleFactor=1） / asOf 2026-11-30T23:59:59+08:00 | 打开 http://127.0.0.1:18801/?view=copies，100% 缩放、默认浅色主题，检查页面横向滚动、非滚动容器越界、文字非省略号裁切、图表裁切与排除项按钮入口 | 无页面级横向滚动、无非预期文字截断、图表不裁切、排除功能无按钮/链接入口 | 耗时=1370ms；maxScrollX=0；非滚动容器越界元素=0；非省略号隐藏裁切=0；canvas 异常=0；排除入口命中=0 | reports/trial/experience.md | 轻微 | 符合预期（检查项通过） |
| RES-1920x1080-readers | Chromium 159.0.4402.78 / 1920×1080 / formal 10000/50000/20000/300000 / zoom 100%（deviceScaleFactor=1） / asOf 2026-11-30T23:59:59+08:00 | 打开 http://127.0.0.1:18801/?view=readers，100% 缩放、默认浅色主题，检查页面横向滚动、非滚动容器越界、文字非省略号裁切、图表裁切与排除项按钮入口 | 无页面级横向滚动、无非预期文字截断、图表不裁切、排除功能无按钮/链接入口 | 耗时=1309ms；maxScrollX=0；非滚动容器越界元素=0；非省略号隐藏裁切=0；canvas 异常=0；排除入口命中=0 | reports/trial/experience.md | 轻微 | 符合预期（检查项通过） |
| RES-1920x1080-inventory | Chromium 159.0.4402.78 / 1920×1080 / formal 10000/50000/20000/300000 / zoom 100%（deviceScaleFactor=1） / asOf 2026-11-30T23:59:59+08:00 | 打开 http://127.0.0.1:18801/?view=inventory，100% 缩放、默认浅色主题，检查页面横向滚动、非滚动容器越界、文字非省略号裁切、图表裁切与排除项按钮入口 | 无页面级横向滚动、无非预期文字截断、图表不裁切、排除功能无按钮/链接入口 | 耗时=16032ms；maxScrollX=0；非滚动容器越界元素=0；非省略号隐藏裁切=0；canvas 异常=0；排除入口命中=0 | reports/trial/experience.md | 轻微 | 符合预期（检查项通过） |
| RES-1280x720-dashboard | Chromium 159.0.4402.78 / 1280×720 / formal 10000/50000/20000/300000 / zoom 100%（deviceScaleFactor=1） / asOf 2026-11-30T23:59:59+08:00 | 打开 http://127.0.0.1:18801/?view=dashboard，100% 缩放、默认浅色主题，检查页面横向滚动、非滚动容器越界、文字非省略号裁切、图表裁切与排除项按钮入口 | 无页面级横向滚动、无非预期文字截断、图表不裁切、排除功能无按钮/链接入口 | 耗时=8353ms；maxScrollX=0；非滚动容器越界元素=0；非省略号隐藏裁切=0；canvas 异常=0；排除入口命中=0 | reports/trial/experience.md | 轻微 | 符合预期（检查项通过） |
| RES-1280x720-circulation（初判项） | Chromium 159.0.4402.78 / 1280×720 / formal 10000/50000/20000/300000 / zoom 100%（deviceScaleFactor=1） / asOf 2026-11-30T23:59:59+08:00 | 打开 http://127.0.0.1:18801/?view=circulation，100% 缩放、默认浅色主题，检查页面横向滚动、非滚动容器越界、文字非省略号裁切、图表裁切与排除项按钮入口 | 无页面级横向滚动、无非预期文字截断、图表不裁切、排除功能无按钮/链接入口 | 耗时=1297ms；maxScrollX=0；非滚动容器越界元素=0；非省略号隐藏裁切=1；canvas 异常=0；排除入口命中=0 | reports/trial/experience.md | 轻微 | 初判未过 → Edge 复测不成立（非布局缺陷，详见 5.4） |
| RES-1280x720-books | Chromium 159.0.4402.78 / 1280×720 / formal 10000/50000/20000/300000 / zoom 100%（deviceScaleFactor=1） / asOf 2026-11-30T23:59:59+08:00 | 打开 http://127.0.0.1:18801/?view=books，100% 缩放、默认浅色主题，检查页面横向滚动、非滚动容器越界、文字非省略号裁切、图表裁切与排除项按钮入口 | 无页面级横向滚动、无非预期文字截断、图表不裁切、排除功能无按钮/链接入口 | 耗时=1329ms；maxScrollX=0；非滚动容器越界元素=0；非省略号隐藏裁切=0；canvas 异常=0；排除入口命中=0 | reports/trial/experience.md | 轻微 | 符合预期（检查项通过） |
| RES-1280x720-copies | Chromium 159.0.4402.78 / 1280×720 / formal 10000/50000/20000/300000 / zoom 100%（deviceScaleFactor=1） / asOf 2026-11-30T23:59:59+08:00 | 打开 http://127.0.0.1:18801/?view=copies，100% 缩放、默认浅色主题，检查页面横向滚动、非滚动容器越界、文字非省略号裁切、图表裁切与排除项按钮入口 | 无页面级横向滚动、无非预期文字截断、图表不裁切、排除功能无按钮/链接入口 | 耗时=1378ms；maxScrollX=0；非滚动容器越界元素=0；非省略号隐藏裁切=0；canvas 异常=0；排除入口命中=0 | reports/trial/experience.md | 轻微 | 符合预期（检查项通过） |
| RES-1280x720-readers | Chromium 159.0.4402.78 / 1280×720 / formal 10000/50000/20000/300000 / zoom 100%（deviceScaleFactor=1） / asOf 2026-11-30T23:59:59+08:00 | 打开 http://127.0.0.1:18801/?view=readers，100% 缩放、默认浅色主题，检查页面横向滚动、非滚动容器越界、文字非省略号裁切、图表裁切与排除项按钮入口 | 无页面级横向滚动、无非预期文字截断、图表不裁切、排除功能无按钮/链接入口 | 耗时=1310ms；maxScrollX=0；非滚动容器越界元素=0；非省略号隐藏裁切=0；canvas 异常=0；排除入口命中=0 | reports/trial/experience.md | 轻微 | 符合预期（检查项通过） |
| RES-1280x720-inventory | Chromium 159.0.4402.78 / 1280×720 / formal 10000/50000/20000/300000 / zoom 100%（deviceScaleFactor=1） / asOf 2026-11-30T23:59:59+08:00 | 打开 http://127.0.0.1:18801/?view=inventory，100% 缩放、默认浅色主题，检查页面横向滚动、非滚动容器越界、文字非省略号裁切、图表裁切与排除项按钮入口 | 无页面级横向滚动、无非预期文字截断、图表不裁切、排除功能无按钮/链接入口 | 耗时=16027ms；maxScrollX=0；非滚动容器越界元素=0；非省略号隐藏裁切=0；canvas 异常=0；排除入口命中=0 | reports/trial/experience.md | 轻微 | 符合预期（检查项通过） |
| RES-1366x768-dashboard | Chromium 159.0.4402.78 / 1366×768 / formal 10000/50000/20000/300000 / zoom 100%（deviceScaleFactor=1） / asOf 2026-11-30T23:59:59+08:00 | 打开 http://127.0.0.1:18801/?view=dashboard，100% 缩放、默认浅色主题，检查页面横向滚动、非滚动容器越界、文字非省略号裁切、图表裁切与排除项按钮入口 | 无页面级横向滚动、无非预期文字截断、图表不裁切、排除功能无按钮/链接入口 | 耗时=8344ms；maxScrollX=0；非滚动容器越界元素=0；非省略号隐藏裁切=0；canvas 异常=0；排除入口命中=0 | reports/trial/experience.md | 轻微 | 符合预期（检查项通过） |
| RES-1366x768-circulation | Chromium 159.0.4402.78 / 1366×768 / formal 10000/50000/20000/300000 / zoom 100%（deviceScaleFactor=1） / asOf 2026-11-30T23:59:59+08:00 | 打开 http://127.0.0.1:18801/?view=circulation，100% 缩放、默认浅色主题，检查页面横向滚动、非滚动容器越界、文字非省略号裁切、图表裁切与排除项按钮入口 | 无页面级横向滚动、无非预期文字截断、图表不裁切、排除功能无按钮/链接入口 | 耗时=1300ms；maxScrollX=0；非滚动容器越界元素=0；非省略号隐藏裁切=0；canvas 异常=0；排除入口命中=0 | reports/trial/experience.md | 轻微 | 符合预期（检查项通过） |
| RES-1366x768-books | Chromium 159.0.4402.78 / 1366×768 / formal 10000/50000/20000/300000 / zoom 100%（deviceScaleFactor=1） / asOf 2026-11-30T23:59:59+08:00 | 打开 http://127.0.0.1:18801/?view=books，100% 缩放、默认浅色主题，检查页面横向滚动、非滚动容器越界、文字非省略号裁切、图表裁切与排除项按钮入口 | 无页面级横向滚动、无非预期文字截断、图表不裁切、排除功能无按钮/链接入口 | 耗时=1315ms；maxScrollX=0；非滚动容器越界元素=0；非省略号隐藏裁切=0；canvas 异常=0；排除入口命中=0 | reports/trial/experience.md | 轻微 | 符合预期（检查项通过） |
| RES-1366x768-copies | Chromium 159.0.4402.78 / 1366×768 / formal 10000/50000/20000/300000 / zoom 100%（deviceScaleFactor=1） / asOf 2026-11-30T23:59:59+08:00 | 打开 http://127.0.0.1:18801/?view=copies，100% 缩放、默认浅色主题，检查页面横向滚动、非滚动容器越界、文字非省略号裁切、图表裁切与排除项按钮入口 | 无页面级横向滚动、无非预期文字截断、图表不裁切、排除功能无按钮/链接入口 | 耗时=1360ms；maxScrollX=0；非滚动容器越界元素=0；非省略号隐藏裁切=0；canvas 异常=0；排除入口命中=0 | reports/trial/experience.md | 轻微 | 符合预期（检查项通过） |
| RES-1366x768-readers | Chromium 159.0.4402.78 / 1366×768 / formal 10000/50000/20000/300000 / zoom 100%（deviceScaleFactor=1） / asOf 2026-11-30T23:59:59+08:00 | 打开 http://127.0.0.1:18801/?view=readers，100% 缩放、默认浅色主题，检查页面横向滚动、非滚动容器越界、文字非省略号裁切、图表裁切与排除项按钮入口 | 无页面级横向滚动、无非预期文字截断、图表不裁切、排除功能无按钮/链接入口 | 耗时=1275ms；maxScrollX=0；非滚动容器越界元素=0；非省略号隐藏裁切=0；canvas 异常=0；排除入口命中=0 | reports/trial/experience.md | 轻微 | 符合预期（检查项通过） |
| RES-1366x768-inventory | Chromium 159.0.4402.78 / 1366×768 / formal 10000/50000/20000/300000 / zoom 100%（deviceScaleFactor=1） / asOf 2026-11-30T23:59:59+08:00 | 打开 http://127.0.0.1:18801/?view=inventory，100% 缩放、默认浅色主题，检查页面横向滚动、非滚动容器越界、文字非省略号裁切、图表裁切与排除项按钮入口 | 无页面级横向滚动、无非预期文字截断、图表不裁切、排除功能无按钮/链接入口 | 耗时=16033ms；maxScrollX=0；非滚动容器越界元素=0；非省略号隐藏裁切=0；canvas 异常=0；排除入口命中=0 | reports/trial/experience.md | 轻微 | 符合预期（检查项通过） |
| RES-2560x1440-dashboard | Chromium 159.0.4402.78 / 2560×1440 / formal 10000/50000/20000/300000 / zoom 100%（deviceScaleFactor=1） / asOf 2026-11-30T23:59:59+08:00 | 打开 http://127.0.0.1:18801/?view=dashboard，100% 缩放、默认浅色主题，检查页面横向滚动、非滚动容器越界、文字非省略号裁切、图表裁切与排除项按钮入口 | 无页面级横向滚动、无非预期文字截断、图表不裁切、排除功能无按钮/链接入口 | 耗时=8341ms；maxScrollX=0；非滚动容器越界元素=0；非省略号隐藏裁切=0；canvas 异常=0；排除入口命中=0 | reports/trial/experience.md | 轻微 | 符合预期（检查项通过） |
| RES-2560x1440-circulation | Chromium 159.0.4402.78 / 2560×1440 / formal 10000/50000/20000/300000 / zoom 100%（deviceScaleFactor=1） / asOf 2026-11-30T23:59:59+08:00 | 打开 http://127.0.0.1:18801/?view=circulation，100% 缩放、默认浅色主题，检查页面横向滚动、非滚动容器越界、文字非省略号裁切、图表裁切与排除项按钮入口 | 无页面级横向滚动、无非预期文字截断、图表不裁切、排除功能无按钮/链接入口 | 耗时=1290ms；maxScrollX=0；非滚动容器越界元素=0；非省略号隐藏裁切=0；canvas 异常=0；排除入口命中=0 | reports/trial/experience.md | 轻微 | 符合预期（检查项通过） |
| RES-2560x1440-books | Chromium 159.0.4402.78 / 2560×1440 / formal 10000/50000/20000/300000 / zoom 100%（deviceScaleFactor=1） / asOf 2026-11-30T23:59:59+08:00 | 打开 http://127.0.0.1:18801/?view=books，100% 缩放、默认浅色主题，检查页面横向滚动、非滚动容器越界、文字非省略号裁切、图表裁切与排除项按钮入口 | 无页面级横向滚动、无非预期文字截断、图表不裁切、排除功能无按钮/链接入口 | 耗时=1312ms；maxScrollX=0；非滚动容器越界元素=0；非省略号隐藏裁切=0；canvas 异常=0；排除入口命中=0 | reports/trial/experience.md | 轻微 | 符合预期（检查项通过） |
| RES-2560x1440-copies | Chromium 159.0.4402.78 / 2560×1440 / formal 10000/50000/20000/300000 / zoom 100%（deviceScaleFactor=1） / asOf 2026-11-30T23:59:59+08:00 | 打开 http://127.0.0.1:18801/?view=copies，100% 缩放、默认浅色主题，检查页面横向滚动、非滚动容器越界、文字非省略号裁切、图表裁切与排除项按钮入口 | 无页面级横向滚动、无非预期文字截断、图表不裁切、排除功能无按钮/链接入口 | 耗时=1371ms；maxScrollX=0；非滚动容器越界元素=0；非省略号隐藏裁切=0；canvas 异常=0；排除入口命中=0 | reports/trial/experience.md | 轻微 | 符合预期（检查项通过） |
| RES-2560x1440-readers | Chromium 159.0.4402.78 / 2560×1440 / formal 10000/50000/20000/300000 / zoom 100%（deviceScaleFactor=1） / asOf 2026-11-30T23:59:59+08:00 | 打开 http://127.0.0.1:18801/?view=readers，100% 缩放、默认浅色主题，检查页面横向滚动、非滚动容器越界、文字非省略号裁切、图表裁切与排除项按钮入口 | 无页面级横向滚动、无非预期文字截断、图表不裁切、排除功能无按钮/链接入口 | 耗时=1303ms；maxScrollX=0；非滚动容器越界元素=0；非省略号隐藏裁切=0；canvas 异常=0；排除入口命中=0 | reports/trial/experience.md | 轻微 | 符合预期（检查项通过） |
| RES-2560x1440-inventory | Chromium 159.0.4402.78 / 2560×1440 / formal 10000/50000/20000/300000 / zoom 100%（deviceScaleFactor=1） / asOf 2026-11-30T23:59:59+08:00 | 打开 http://127.0.0.1:18801/?view=inventory，100% 缩放、默认浅色主题，检查页面横向滚动、非滚动容器越界、文字非省略号裁切、图表裁切与排除项按钮入口 | 无页面级横向滚动、无非预期文字截断、图表不裁切、排除功能无按钮/链接入口 | 耗时=16030ms；maxScrollX=0；非滚动容器越界元素=0；非省略号隐藏裁切=0；canvas 异常=0；排除入口命中=0 | reports/trial/experience.md | 轻微 | 符合预期（检查项通过） |
| MGR-LOST-CASCADE-UI | Edge 159.0.4402.78 / 1920×1080 / 全新控制夹具副本 / 100% / asOf 2026-11-30T23:59:59+08:00 | 在“馆藏册”页对 on_loan 的 K01 点击“遗失”按钮，随后查询 /loans?copyId=K01 与 /inventory/summary | K01→lost 且同事务终结未结借阅为 lost，库存守恒 balanced=true | 状态迁移成功：K01（on_loan → lost） × 已在同一事务内终结未结借阅 L0006（状态 lost）。 Idempotency-Key: transition-a2462533-11ef-46a7-8da4-e0055bab4e21 eventId: H0009 businessAt: 2026-11-30T16:00:00+08:00；API K01 借阅状态=[{"loanId": "L0006", "status": "lost"}, {"loanId": "L0001", "status": "returned"}]；守恒={"copyTotal": 5, "sumOfStatuses": 5, "openLoanCount": 3, "onLoanCopyCount": 3, "balanced": true} | walkthrough 临时记录 lost-withdraw-and-versions.json | 严重 | 符合预期（本节点补测通过；BR-3 规则本身仍待签字） |
| MGR-WITHDRAW-UI | Edge 159.0.4402.78 / 1920×1080 / 同上 | 对在馆 K02 点击“注销”并查询库存守恒 | K02→withdrawn 且守恒不被破坏 | 状态迁移成功：K02（available → withdrawn） × 状态流水已记录，库存汇总即时更新。 Idempotency-Key: transition-312d196e-6db0-4b21-930f-0007e7c026a2 eventId: H0010 businessAt: 2026-11-30T16:00:00+08:00；注销后五态 K01=lost、K02=withdrawn，balanced=True | walkthrough 临时记录 lost-withdraw-and-versions.json | 严重 | 符合预期（本节点补测通过；BR-6 待签字） |
| CONTRAST-GLYPH-PIXEL | Edge 159.0.4402.78 / 1920×1080 / 夹具全图表渲染截图 Pillow 像素抽样 | 对各图 canvas 内与声明文字色距离≤14 的文字核心像素求均值，与背景白或邻近热力格底色复算 WCAG 比值 | 正文≥4.5:1，大字号≥3:1 | chart-canvas-inventory(目标色[35, 48, 71]): 像素数327, 均值[35, 48, 71], 白底比值13.247；chart-canvas-trend(目标色[35, 48, 71]): 像素数391, 均值[35, 48, 71], 白底比值13.247；chart-canvas-heatmap(目标色[23, 35, 59]): 像素数12, 均值[23, 35, 59], 白底比值15.672, 格底比值6.891；chart-canvas-heatmap(目标色[35, 48, 71]): 像素数1075, 均值[35, 48, 72], 白底比值13.226, 格底比值5.816；chart-canvas-ranking(目标色[35, 48, 71]): 像素数189, 均值[35, 48, 71], 白底比值13.247；chart-canvas-health(目标色[35, 48, 71]): 像素数486, 均值[35, 48, 71], 白底比值13.247 | contrast-and-layout-recheck.json | 一般 | 符合预期（全部≥4.5） |
| LAYOUT-1280-RECHECK | Edge 159.0.4402.78 / 1280×720 / 正式库 circulation / 100% | 页面完整加载并稳定 1.5s 后重新扫描输入框与全部非输入叶节点的非省略号隐藏截断，并滚到最右测 maxScrollX | 无输入截断标记残留、无非省略号文字截断、无横向滚动 | {"inputs": [], "nonInputClip": [], "maxScrollX": 0} | contrast-and-layout-recheck.json | 轻微 | 初判未过 → 复测通过（原标记非缺陷） |
