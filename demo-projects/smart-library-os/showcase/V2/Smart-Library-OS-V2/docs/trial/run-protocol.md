# 试运行规程（Run Protocol）

> 状态：TRIAL DRAFT。本文件规定试运行的技术栈、启动前置、数据与时钟参数、验证矩阵、证据路径和判定方法。
> 证据状态以 `docs/trial/traceability.csv` 的 `evidence_status` 与 `pending_evidence` 为准。证据路径以上游汇总提交 `70fc2c6` 的文件树为准（见第 7 节）。
> 争议依据见 `docs/trial/scope-and-decisions.md`。

---

## 1. 技术栈（试运行）

| 层 | 选型 | 依据 |
| --- | --- | --- |
| 后端 | Python 3.11 目标，FastAPI，单进程模块化单体，同时托管静态页面与 `/api/v1` | 计划书 §3、T2 |
| 数据库 | SQLite 单文件，WAL 模式；运行时库 `data/library.db`，种子库 `data/library.seed.db` | 计划书 §3、T3 |
| 前端 | Vue 3、Vite、TypeScript、Element Plus；图表使用本地 Apache ECharts | 计划书 §3、T6 |
| 契约 | `contracts/trial/openapi.yaml`（OpenAPI 3.0.3，草案）；指标目录 `contracts/trial/metrics.yaml` | 计划书 T2；议题 I-R2-4 |
| 绑定地址 | `127.0.0.1:8000`，禁止绑定 `0.0.0.0` | G-2、A-01 |
| 运行时（正式） | 交付包内置 Windows x64 Python 3.11 运行时与锁定依赖，不依赖系统 Python 或 Docker | G-1 |
| 试运行开发环境 | 开发机已有的 Python 运行；本节点的契约校验脚本在 Python 3.13 下运行 | A-01，不代表正式运行时 |

**节点标签（仅用于追踪，不对应任何会议角色或执行 Agent）**

| 标签 | 含义 |
| --- | --- |
| IMPL-SPEC | 规则、契约与指标草案（本节点） |
| IMPL-DATA | 数据库迁移、约束与控制夹具加载 |
| IMPL-BE | 后端业务事务与统计接口 |
| IMPL-FE | 前端管理页面与驾驶舱 |
| IMPL-INT | 契约测试、集成与对账 |
| IMPL-OPS | 打包、启动脚本、备份与回退 |
| EXP-CONTRACT / EXP-DB / EXP-API / EXP-METRIC / EXP-CLOCK / EXP-OFFLINE / EXP-PERF / EXP-VISUAL / EXP-CLEAN / EXP-REPORT | 对应第 6 节的验证矩阵 |

---

## 2. 启动前置（试运行）

| 步骤 | 内容 | 预期 | 状态（截至 70fc2c6） |
| --- | --- | --- | --- |
| P-1 | 检出仓库，确认 `contracts/trial/` 与 `docs/trial/` 存在 | 交付文件存在 | 已完成 |
| P-2 | 依赖安装（锁定版本）；后端依赖见 `backend/requirements.txt` | 无报错 | 已完成（开发机） |
| P-3 | 初始化空库并执行 DDL（`backend/trial_schema.sql`） | 迁移可重复执行 | 已完成（开发机）；正式迁移 `db/migrations/001_init.sql` 未生成 |
| P-4 | 加载控制夹具（`backend/seed_trial.py`，数据源为 `controlDataset`） | 各表行数与第 4.2 节一致 | 已完成（开发机） |
| P-5 | 启动服务，绑定 `127.0.0.1:8000`（`app/main.py`） | 进程正常，无外部监听 | 部分：全新目录首启失败（`ensure_database` 与 `seed_database` 冲突，review 复验，待 trial-backend 返工） |
| P-6 | `GET /api/v1/health` | HTTP 200，`status: ok` | 已完成（开发机，已有库） |
| P-7 | `GET /api/v1/meta/dataset` | `asOf` 与 `snapshotDate` 与第 4.1 节一致 | 已完成（开发机） |

---

## 3. 契约检查（`contracts/trial/check_contracts.py`）

运行方式：`python contracts/trial/check_contracts.py`；需要核对证据路径时加 `--evidence-ref 70fc2c6`。退出码 0 表示全部检查通过。

检查分为五组：

1. **结构**：两个 YAML 文件可解析；OpenAPI 中所有 `$ref` 可解析；每条路径的路径参数已声明；每个写操作要求 `Idempotency-Key`；`MetricId` 枚举与指标目录一致；错误码清单含 `FILTER_NOT_APPLICABLE`、`METRIC_NOT_DRILLABLE`、`SNAPSHOT_RANGE_EXCEEDED`；若安装了 `openapi-spec-validator`，执行其官方结构校验。
2. **筛选模型**：每个指标逐项声明五个全局筛选与三个下钻维度（`window`、`zoneId`、`categoryId`、`readerType`、`bucket`、`weekday`、`status`）的适用情况；比率指标的适用情况等于分子与分母的交集；可下钻指标具备 `details` 指标族；所有分析端点声明全部全局参数，明细端点声明下钻参数，卡片与健康端点声明 `metricIds`；响应 schema 含 `status`、`errorCode`、`notApplicableFilters`、`totals`、`drill` 等必需字段；五个驾驶舱分区引用的指标与端点存在。
3. **控制查询**：`metrics.yaml#controlExpectedByQuery` 的 29 条查询在参考模型上逐条执行，比对期望值，包括状态码与错误码。覆盖：时点与窗口卡片、逐条目不适用、零分母、趋势、热力图（含 `zoneId` 生效）、排行（含 `categoryId` 生效）、库存分组、明细分页与下钻、空结果、边界窗口、截止日后区间、去重陷阱。
4. **同一 WHERE 扫描（RC-9）**：阅览区 4 种取值（含空）× 分类 3 种 × 读者类型 4 种 × 时间窗口 3 种，共 144 组；每组比对卡片、趋势、热力图、排行、明细与库存汇总的整体值，共 1188 项断言。
5. **证据路径**：`docs/trial/traceability.csv` 的 `evidence_path` 中每个路径（去掉 `#` 片段，目录以 `/` 结尾按前缀匹配）必须存在于指定树中；`evidence_path` 不得包含"未生成"字样；每行必须有 `evidence_status`。

**本节点执行结果（2026-12-29）**

- 结构、筛选模型、控制查询与同一 WHERE 扫描：`errors` 为空。
- 检查计数：结构 185；筛选模型 73；控制查询 29；扫描组合 144；扫描断言 1188。
- `openapi-spec-validator`：`passed`。
- 证据路径（`--evidence-ref 70fc2c6`）：70 行，`errors` 为空。
- 突变测试：在副本中让排行忽略 `categoryId`、热力图忽略 `zoneId`，检查报告 157 条错误，说明检查能够捕获这两类缺陷。

**检查的边界**：第 3 组与第 4 组验证的是契约语义与参考模型，不证明实现正确。实现侧的同一断言集证据见追踪矩阵 B-39、B-41，目前未通过（见第 6 节）。

---

## 4. 数据与时钟参数

### 4.1 时间参数（G-11、A-07）

| 参数 | 取值 |
| --- | --- |
| 快照日 `snapshotDate` | 2026-11-30 |
| 截止时刻 `cutoffAt` | 2026-11-30T23:59:59+08:00 |
| 绑定 `asOf` | 同截止时刻 |
| 业务时区 | Asia/Shanghai |
| 统计区间 | 左闭右开 `[startDate, endDate)`；`endDate` 省略时为 2026-12-01；最大为 2026-12-01 |
| 数据时间窗（正式） | 2023-12-01 至 2026-11-30，共 36 个完整月 |

### 4.2 数据规模参数

| 数据集 | 用途 | 书目 | 馆藏册 | 读者 | 借阅 | 阅览区 | 分类 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `fixture`（控制夹具） | 契约语义、守恒、复算（A-02） | 2 | 5 | 3 | 6 | 3（含 1 个无馆藏区） | 2 |
| `formal`（正式） | 性能与对账（G-6） | 10000 | 50000 | 20000 | 300000 | 待确认 | 待确认 |

- 控制夹具的完整数据在 `contracts/trial/metrics.yaml` 的 `controlDataset` 中，是唯一的数据源，任何实现都不得另行手写替代。
- 正式数据由生成器产生，固定种子 20261228。试运行数据实验（`experiments/data/`）已生成一次种子库，内容哈希 `85d16e1965e63bee44f4b4eccaadd04d6e0a96b453f17bef9a4e5f4e0973937f`（开发机）。跨机比较未执行（P-01）。
- 所有正式数据行标注为"模拟数据"（`dataLabel`），读者标识为模拟标识，不含真实个人信息。

### 4.3 时钟参数（I-R3-1、V-06）

验证时将系统时钟伪设为以下四个时间点，每次都运行全部 `controlExpectedByQuery` 查询：

| 编号 | 伪设系统时间（+08:00） | 说明 |
| --- | --- | --- |
| C-1 | 2026-11-29T12:00:00 | 快照日前一天 |
| C-2 | 2026-11-30T12:00:00 | 快照日当天 |
| C-3 | 2026-12-01T00:00:05 | 快照日之后，越过截止时刻 |
| C-4 | 2027-01-02T09:00:00 | 跨年 |

判定：四次结果逐字段相等。若结果随系统时间变化，判为阻断缺陷。

边界用例（与时钟无关，同样必须通过）：
- `due_date` 等于 2026-11-30 时不计在借逾期；等于 2026-11-29 时计 1 天。
- `businessAt` 为 2026-11-30T23:59:59+08:00 时可以借出；为 2026-12-01T00:00:00+08:00 时返回 422。
- 2026-11-01T09:00:00+08:00 的借出在 `startDate=2026-11-01` 时计入，在 `startDate=2026-11-02` 时不计入。

---

## 5. 最小交互清单（G-16、V-13）

以下 7 条为试运行的交互验收清单，每条须逐条演示并留存截图或录屏。

| 编号 | 操作 | 预期 |
| --- | --- | --- |
| I-1 | 修改任一全局筛选（时间、阅览区、分类、读者类型） | 卡片、趋势、热力图、排行同时刷新，与 `metrics.yaml` 中该筛选的期望值一致；不适用的条目显示"不适用"而非数值 |
| I-2 | 点击趋势的某个桶 | 进入借出明细，沿用当前筛选并叠加桶区间；明细 total 等于该桶值；页面显示"返回" |
| I-3 | 点击热门分类某一行 | 进入该分类的借出明细；明细 total 等于该行计数；按 Esc 或"返回"回到排行 |
| I-4 | 点击热力图某个阅览区与星期单元格 | 进入对应明细，total 等于该格值；返回后热力图高亮保持 |
| I-5 | 复制 URL 到新标签页，或刷新页面 | 筛选与下钻状态完全复现 |
| I-6 | 使用无结果组合（`zoneId=Z02&categoryId=C01&readerType=staff`） | 显示空态提示，明细 total 为 0，不出现错误 |
| I-7 | 停止后端或注入 500 响应 | 显示错误态提示与重试入口；页面不崩溃；不显示旧数据冒充新数据；超时须与性能不足区分展示 |

键盘操作（V-13 附加）：Tab 焦点可见且不丢失；Enter 提交筛选；Esc 返回下钻上级。

加载态：使用本地代理为接口注入延迟，显示加载反馈，直到数据返回。

子类下钻不在本清单内（A-14）。

---

## 6. 验证矩阵

状态以上游汇总提交的证据为准。取值：`已执行`（本节点或上游有可复核的结果文件）、`部分`（有证据但未覆盖全部要求或存在未闭合的缺陷）、`待实现`、`暂缓`（依赖已确认的环境或裁决）。

| 编号 | 验证项 | 输入 | 操作 | 预期 | 计划证据路径 | 判定方法 | 状态（截至 70fc2c6） | 关联争议 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| V-01 | 契约结构与示例 | `openapi.yaml`、`metrics.yaml` | 运行 `check_contracts.py` | 无错误 | `contracts/trial/check_contracts.py` 标准输出 | 退出码为 0 | 已执行（本节点） | I-R2-4 |
| V-02 | 契约语义测试（Mock 与真实 API 共用） | 同一份 OpenAPI | 分别对 Mock 与真实 API 执行每个操作的契约测试 | 每个操作都有用例并全部通过 | `tests/trial_integration/test_contract.py`；`reports/trial/integration.json` | 每个路径均有用例 | 部分：Mock 缺口 MO-01、MO-02、MO-09 未修复；全路径覆盖清单未生成 | I-R2-4 |
| V-03 | 指标夹具复算 | `controlDataset` 与 `controlExpectedByQuery` | 对夹具执行直查，比对期望值 | 计数差值为 0；比率严格相等 | 参考模型：`check_contracts.py`；SQL 直查：`reports/trial/metric-reconciliation.csv`（仅卡片 130 行） | 逐项相等 | 部分：参考模型已通过；实现侧跨图与明细对账未生成 | I-R2-5、I-R3-1 |
| V-04 | 守恒与状态迁移 | 夹具与 BR-1 至 BR-7 | DDL 约束探针；合法与非法迁移 | 同一册最多一笔未结借阅；守恒式成立；非法迁移 409 且数据不变 | `reports/trial/data-experiments.json`（守恒、库存迁移、孤儿注入）；`tests/trial_core/test_library.py` | 逐项断言 | 部分：`lost` 乱序 businessAt 导致台账回放失配（阻断，B-09） | I-R3-2、I-R1-1 |
| V-05 | 并发、幂等与即时一致 | 夹具；两个并发请求 | (a) 同册并发借出；(b) 同键重放；(c) 同键异请求；(d) 重复归还；(e) 借还后立即查询 | (a) 一个 201、一个 409；(b) 首次结果并带重放标记；(c) 409；(d) 409 且数据不变；(e) 即时一致 | `reports/trial/backend.json`（S25–S35） | 逐步断言 | 部分：(a)–(d) 已记录；(e) 的下钻一致性未闭合 | I-R4-2、I-R1-1 |
| V-06 | 时钟伪设 | 第 4.3 节四个时间点 | 每个时间点运行全部控制查询 | 四次结果逐字段相等 | `reports/trial/data-experiments.json#clockBoundaries` | 比对四次输出 | 部分：边界用例已记录；四个伪设时钟点的运行结果未生成 | I-R3-1 |
| V-07 | 外部地址与断网加载 | 构建产物与运行页面 | 静态扫描 `https?://`；断网打开全部页面 | 扫描命中仅许可证或注释；断网页面正常 | `deployment/trial/evidence/browser/` | 扫描命中清单 | 部分：开发机回环与静态扫描；断网干净机未执行（P-01） | I-R2-1 |
| V-08 | 启动、重启与重建 | 空目录 | 启动；完成借还；停止；重启；删除运行时库后启动 | 60 秒内返回 200；重启后数据保留；仅删库后重建 | `reports/trial/offline.md`；`deployment/trial/evidence/rollback-drill/candidate-last-start.json` | 逐步断言 | 部分：开发机冷启动约 2.25 s；全新目录首启失败待修复（P-5） | I-R2-1、G-1 |
| V-09 | 视觉预检 | 1920×1080 等四种视口 | Edge 截图；三态触发；对比度扫描 | 三态可见；正文 4.5:1、大字号 3:1；无横向滚动 | `frontend/reports/trial/visual/`；`frontend/reports/trial/screenshots/` | 人工与自动扫描结论 | 部分：Edge 四视口截图已生成；Chrome 未安装；对比度 4.44:1 违规待修复 | I-R2-6 |
| V-10 | 性能（正式） | 正式规模数据；参考机 | 固定接口与查询组合；预热 2 轮；正式 3 轮；每组每轮 100 次 | 汇总 p95≤500 ms；明细 p95≤300 ms；首屏数据 p95≤2 s；首屏可交互≤3 s；筛选重绘 p95≤1 s | `reports/trial/performance-samples.csv`（开发机，非正式） | p95 最近秩，附原始样本 | 部分：开发机样本超阈（库存与明细）；参考机未执行 | I-R2-3、I-R2-6 |
| V-11 | 干净机验收 | 干净 Windows 参考机 | 解压离线包；断网启动；借还与重启 | 同 V-07、V-08 | `reports/trial/clean-machine-acceptance.md` | 同 V-07、V-08 | 暂缓（P-01、P-02） | I-R2-1 |
| V-12 | 数据跨环境复现 | 同一种子与截止时刻 | 两个干净目录各生成一次；比较规范化哈希；跨机比较 | 哈希一致；行数一致；对账差异为 0 | `reports/trial/data-experiments.json`（种子哈希、`pendingCrossMachine`） | 哈希与对账差异比对 | 部分：开发机哈希已记录；跨机未执行 | I-R6-2 |
| V-13 | 交互规格 | 第 5 节七条清单 | 逐条演示，留存截图 | 全部通过 | `frontend/reports/trial/walkthrough-results.json`；`frontend/reports/trial/screenshots/` | 清单逐条勾选 | 部分：键盘与 Esc 通过；I-2、I-3、I-4 下钻因参数缺陷不一致（B-41） | I-R5-5 |
| V-14 | 排除项入口 | 路由、菜单、OpenAPI 路径 | 检索预约、续借、罚金、支付、登录、分馆、调拨、在途、阅读时长、满意度、到馆人次 | 无对应入口 | `frontend/reports/trial/exclusion-scan.json` | 命中为零 | 已执行（上游） | I-R1-1、I-R3-4 |
| V-15 | 时间来源静态扫描 | 业务与服务代码 | 检索 `CURRENT_DATE`、`NOW()`、`datetime.now`、`Date.now`、`new Date()` | 统计与业务路径无命中 | `tests/trial_core/`（含 `test_no_machine_time_calls_in_business_code`）；独立扫描产物未生成 | 命中为零 | 部分：测试存在；独立扫描产物未生成 | I-R3-1 |
| V-16 | 追踪完整性 | `traceability.csv` | `check_contracts.py --evidence-ref 70fc2c6` | 证据路径全部存在；未产出的标注为未生成 | `docs/trial/traceability.csv` | 脚本检查 | 已执行（本节点）：70 行，无错误 | I-R6-6 |

---

## 7. 原始证据与判定方法

### 7.1 证据路径约定

- 证据以 `docs/trial/traceability.csv` 为准：`evidence_path` 只列实际存在的文件（在汇总提交 `70fc2c6` 中）；未产出的证据写入 `pending_evidence`，并标注"未生成（待下一节点）"与解除条件。
- 第 6 节"计划证据路径"列为计划位置；其中未在 `70fc2c6` 中出现的路径均视为未生成，不得当作已存在的证据引用。
- 每项证据须包含：执行时间、运行环境（OS、浏览器精确版本、运行时版本、数据库版本）、命令或脚本、原始输出。
- 截图文件名包含验证编号与状态，例如 `I-7-http-500-error.png`。

### 7.2 测试记录六要素（G-15）

每条测试记录都必须包含以下六项，缺任一项判为文档缺陷：

1. 环境：OS、浏览器与精确版本、分辨率、运行时版本、数据集类型（fixture 或 formal）、asOf。
2. 步骤：可重复执行的操作序列。
3. 预期：引用 `metrics.yaml` 或 `openapi.yaml` 中的具体值或状态码。
4. 实际：原始输出的摘要。
5. 证据：截图、日志或脚本输出的路径。
6. 严重级：阻断、严重、一般、轻微。

### 7.3 判定规则

- 阻断：数据不一致；借还守恒被破坏；断网下功能失效；外部请求出现在运行路径中；时间依赖于机器时钟；下钻明细与被点图表值不一致。出现任一项即不放行。
- 严重：契约与实现不一致但有规避方案；性能超标但未阻断使用。须列入已知问题，并由客户书面接受。
- 一般与轻微：记录并跟踪，不阻断放行。
- 性能与视觉结论只能来自已确认的参考环境。开发机结果只能作参考，必须标注"非正式"（A-16）。
- 未实测不得标记通过；计划阈值不得写成实测成绩。

---

## 8. 放行与解除条件

### 8.1 试运行（本轮）

- 必须满足：V-01 与 V-16 已执行并通过；五个交付文件存在且可解析；`docs/trial/scope-and-decisions.md` 中每条争议均有解除条件；`traceability.csv` 中每个 T1–T10 条目均有映射，且未生成的证据均已显式标注。
- 当前状态：上述条件已满足。实现侧仍存在阻断与严重缺陷（见第 6 节与 `traceability.csv` 的 B-09、B-39、B-40、B-41），本轮不宣称试运行通过。

### 8.2 生产（不在本轮）

- V-01 至 V-16 均按第 7.3 节判定为通过；或阻断缺陷为零，严重缺陷已由客户书面接受。
- 争议台账中的解除条件全部满足（尤其是 I-R2-1、I-R2-3 的参考机条件，I-R2-4 的五方会签，I-R2-5 的生产字典会签，I-R2-6 的视觉规范与走查清单）。
- 参考机提供方、硬件、验收人员、工期、预算、实名负责人全部确认。以上项目目前均为待确认。

---

## 9. 文件清单

| 路径 | 说明 | 状态 |
| --- | --- | --- |
| `docs/trial/scope-and-decisions.md` | 范围、假设、争议台账、解除条件 | 已交付 |
| `docs/trial/traceability.csv` | T1–T10 与可见行为的映射，含证据状态 | 已交付 |
| `docs/trial/run-protocol.md` | 本文件 | 已交付 |
| `contracts/trial/openapi.yaml` | 原型 OpenAPI 草案（DRAFT），含筛选适用性规则 `x-filter-model` | 已交付 |
| `contracts/trial/metrics.yaml` | 原型指标目录、筛选适用性、驾驶舱分区、控制夹具与复算规则（DRAFT_TRIAL） | 已交付 |
| `contracts/trial/check_contracts.py` | 契约结构、筛选模型、控制查询、同一 WHERE 扫描与证据路径检查 | 已交付 |
