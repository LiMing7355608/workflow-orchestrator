# Smart Library OS V2 · 展示优化版（后续独立改进）

来源：冻结候选包 SHA256 f1fbd296054f8579d2020d5be01886e915a99427d5e923c255793a8161c7a910。此目录不属于原项目运行记录，未被原审查模型重新验收。所有业务数据均为固定种子的模拟数据，由本机真实 FastAPI 与 SQLite 提供。启动：双击 start.bat（端口 8012，可设置 LIBRARY_PORT）；首次运行自动生成独立固定种子模拟数据库（1万书目、5万馆藏、2万读者、30万笔借阅，本机约40秒，之后持久化复用）。暂停：关闭本应用命令窗口或用 stop.bat。保留原候选范围与运行记录，不将演示版作为正式验收证据。

---

# Smart Library OS V2 离线候选包（真实模式）· README

> 版本绑定：Smart Library OS V2 优化迭代 `run-iteration-c87d33a7-4cd2-46c0-912d-fa3bc930c420` · 节点 `offline-candidate`（开发机候选预检版，含 integrate-app 返工提交 `9f4304583f9b5c0b57cf69133398b69e95c14ba2`）。
> 本包是**版本绑定的离线候选包**：来源提交工作树 + 签收基线 `9e4436c7449a070970e912cc75a1566fa5f29751`（交付 `d830be47-71d5-4745-a61a-5ee64ce9dab6`）+ 已集成上游节点交付（含 integrate-app 带维度无窗聚合慢路径返工）。候选 zip 的 SHA-256、包内逐文件哈希、构建输入与许可证清单以同目录 `manifest.json`、包内 `PACKAGE-MANIFEST.json` 为准。
>
> 证据边界：本包及随附证据来自**开发机**（Windows 11 x64、AMD Ryzen 7 8845H、8 核/16 线程、23.3 GB 内存，非四核/8 GB 参考机）。断网干净机、参考机正式性能与独立验收回执**尚未完成**，见第 11 节缺陷与未关闭项；不得把本包开发机预检当作正式放行结论。
>
> 浏览器矩阵口径（本轮验收）：100% 缩放、默认浅色主题，Microsoft Edge `159.0.4402.78` 在 `1920×1080`、`1280×720`、`1366×768`、`2560×1440` 四档视口 × 六页逐屏实测并截图（24 张 PNG，单图 < 4 MiB）；本机物理显示 1463×914，四档为 headless 视口模拟（非 OS 最大化物理窗口，见 GAP-MAXIMIZED）。

---

## 1. 包内结构与入口

| 路径 | 说明 |
| --- | --- |
| `start.bat` | **应用启动入口**：定位应用根目录 → 选择本地 Python → 运行 `deployment/candidate/launch.py` → 同源单进程 `app.main:app`（`uvicorn`，仅绑定 `127.0.0.1`） |
| `stop.bat` | 停止入口：按 `logs/app.pid` 校验命令行后仅停止本候选包的启动进程 |
| `recover.ps1` | **离线恢复入口**：对一致性备份在独立目录执行恢复，校验数据并报告失败库与日志位置 |
| `deployment/candidate/launch.py` | 启动器源码：Python/依赖/静态产物自检、数据库初始化与异常旧库保护、日志落盘、仅回环绑定 |
| `deployment/candidate/restage.py` | 从源码离线重建 `dist/`（V2 生产前端无需打包器；同包复建记录见 `verification-evidence.zip#reproducibility/`） |
| `deployment/candidate/scan_resources.py` | 运行资源外部地址/字体/遥测静态扫描 |
| `deployment/trial/backup_restore.py` | SQLite 在线一致性备份 / 恢复 / 校验工具（`backup`/`verify`/`restore`/`inspect`） |
| `app/main.py` | 应用入口（FastAPI）：同进程复用 `backend.main` 的 `/api/v1` 路由，并托管 `dist/` 静态资源与 SPA 兜底 |
| `backend/` | 业务与统计源码（`main.py`、`library.py`、`seed_trial.py`、`trial_schema.sql`、`requirements.txt`；含返工后的缓存/索引/热力图聚合实现） |
| `v2/ui/` | V2 馆员工作台生产前端源码（`app.html` 外壳、`app.mjs` 六页装配、`dashboard.mjs`、`circulation.mjs`、`management/*.mjs`、`workbench.mjs`、`workbench.css`；纯 ES Module + 静态 CSS，系统字体，无网络资源） |
| `dist/` | 已构建运行产物：`index.html`（= `v2/ui/app.html`）+ `v2/ui/**` + `assets/**`（legacy Vue 真实模式构建）+ `legacy-vue-index.html` |
| `v2/service/`、`v2/stats/` | 独立 SQL：借还事务脚本 `lending.sql`、统一指标 `metrics.sql`、独立对账 `reconcile.sql` |
| `v2/runtime/`、`tests/`、`contracts/`、`docs/`、`experiments/data/` | 联调校验脚本（含组合矩阵复测）、契约（OpenAPI/metrics）、文档、数据生成器与测试源码 |
| `frontend/` | 完整前端源码（Vue 3 + Vite 真实模式，`frontend/dist` 为从当前源码离线重建产物；legacy 入口保留） |
| `licenses/` | 第三方许可证原文与 `THIRD-PARTY-NOTICES.md`、`licenses-index.json` |
| `PACKAGE-MANIFEST.json` | 包内逐文件大小与 SHA-256（不含自身） |

数据与日志目录 `data/`、`logs/` 不随包携带：首次启动自动创建并初始化控制夹具；`logs/` 记录启动与错误日志（访问日志关闭）。
启动/重建/扫描脚本（`start.bat`、`stop.bat`、`recover.ps1`、`deployment/candidate/*`）随 ZIP 交付；因本轮节点仓库独占写入范围不含这些路径，它们不出现在仓库源码树中，其哈希已锁定在 `manifest.json` 的 `buildInputs` 与包内 `PACKAGE-MANIFEST.json`（如需纳入仓库源码树需人工决定新增写入路径）。解包副本内运行 `restage.py` 可逐字节复建 `dist/`（同包复建证据见 `verification-evidence.zip#reproducibility/`）。

---

## 2. 运行环境要求（诚实边界）

- **操作系统**：Windows 10/11 x64（本包仅在 Windows 11 x64 开发机验证）。
- **Python 运行时**：Python 3.11+（实测 3.13.9，CPython 自带 SQLite 3.51.0），并预装 `backend/requirements.txt` 锁定依赖：
  `fastapi==0.166.0`、`uvicorn==0.56.0`、`PyYAML==6.0.3`、`httpx==0.28.1`、`pytest==8.4.2`（pytest 仅验证用）。
  启动器按 `%LIBRARY_PYTHON%` → `<包根>\runtime\python\python.exe` → `PATH` 上的 `python` 依次选择。
- **缺项（BIZ-01 / OFF-01 / I-R2-1）**：**本候选包未内置便携 Python 运行时**，因此"无预装 Python 的断网干净机仅解压即启"尚未成立，仍待正式离线打包/参考机复验；包内运行资源（V2 脚本、样式、legacy 构建产物、许可证）已齐套且无外部地址。
- **Node.js**：仅用于源码重建 legacy Vue（`npm ci --offline` + `npm run build`，需 Node ≥ 20.19 与本地 npm 缓存/`node_modules`）与 Playwright 辅助校验；**运行本包不需要 Node**。

---

## 3. 干净机解包、核对与断网启动（开发机实测命令）

### 3.1 解包与逐项核对

```powershell
# 1) 解包到全新目录（例如 D:\slos-v2）
Expand-Archive -LiteralPath .\Smart-Library-OS-V2-offline.zip -DestinationPath D:\slos-v2 -Force
cd D:\slos-v2\Smart-Library-OS-V2

# 2) 核对候选 zip 哈希（与 v2/release/manifest.json 的 sha256 比对）
Get-FileHash ..\..\Smart-Library-OS-V2-offline.zip -Algorithm SHA256

# 3) 核对包内每个文件的大小与 SHA-256（与 PACKAGE-MANIFEST.json 逐项比对，退出码 0 表示全部一致）
python -c "import hashlib,json,pathlib,sys; m=json.loads(pathlib.Path('PACKAGE-MANIFEST.json').read_text(encoding='utf-8')); bad=[f['path'] for f in m['files'] if not pathlib.Path(f['path']).is_file() or hashlib.sha256(pathlib.Path(f['path']).read_bytes()).hexdigest()!=f['sha256']]; print('files',len(m['files']),'mismatch',len(bad)); sys.exit(1 if bad else 0)"

# 4) 本地资源静态扫描（外部 URL/网络字体/外部加载写法应为 0 违规）
python deployment\candidate\scan_resources.py --root .
```

### 3.2 断网环境启动（代理黑洞模拟断网；真实断网干净机仍待验收）

```powershell
$env:HTTP_PROXY = 'http://127.0.0.1:9'; $env:HTTPS_PROXY = 'http://127.0.0.1:9'; $env:ALL_PROXY = 'http://127.0.0.1:9'
$env:NO_PROXY = '127.0.0.1,localhost'
$env:LIBRARY_NO_BROWSER = '1'          # 可选：不自动打开浏览器
# 如需指定 Python： $env:LIBRARY_PYTHON = 'python'
# 可选： $env:LIBRARY_DB_PATH = 'D:\slos-v2\data\library.db' ; $env:LIBRARY_PORT = '8000'

.\start.bat
```

启动器行为（实测）：校验 Python 与依赖 → 校验 `dist/`（V2 外壳 + 9 个模块 + legacy 资源）→ 数据库不存在则从 `contracts/trial/metrics.yaml` 控制夹具初始化（`backend.seed_trial`）→ 仅绑定 `127.0.0.1:8000` → 就绪后写 `logs/last-start.json`（`status=ready`、`firstHealthyMs`）与 `logs/app.pid`。首次健康实测约 2 秒（60 秒门槛内），`GET /` 返回 200 且含六页正式导航。

### 3.3 访问与可观察验收行为

- 浏览器打开 `http://127.0.0.1:8000/`（默认驾驶舱；`?page=dashboard|circulation|catalog|copies|readers|inventory`；旧深链 `?view=books` 映射到书目）。
- 健康检查：`GET http://127.0.0.1:8000/api/v1/health` → `200 {"status":"ok","contractVersion":"0.1.0-trial"}`。
- 六页主流程（真实模式，同源 `/api/v1`）：页头常驻「模拟数据 / 数据集截止 2026-11-30T23:59:59+08:00 / 契约 0.1.0-trial (DRAFT) / 真实 API · /api/v1」；驾驶舱 KPI/趋势/热力/排行/健康与下钻对话框；借还工作台（选读者/册件/业务时间 → 确认借出 → 重放/冲突/超截止 → 归还/重复归还回执）；书目/馆藏册/读者/库存检索、筛选、分页、写操作与下钻；排除入口（续借/预约/读者自助/罚金赔偿/支付/跨馆/登录）不在导航与按钮中。
- 停止：`.\stop.bat`（非交互时在另一终端执行）；实测停止后端口关闭，重启后数据保留。
- 日志：`logs/launch.log`（步骤）、`logs/server.log`（仅生命周期与错误；访问日志关闭避免持久化请求查询串）、`logs/last-start.json`、`logs/startup-failure.log`（失败时）。

---

## 4. 准备模拟数据

### 4.1 控制夹具（默认，启动时自动初始化或手动重建）

```powershell
# 删除现有库后运行 start.bat 即自动初始化；也可手动生成：
python -m backend.seed_trial --output data\fixture.db
# 预期：book=2, copy=5, reader=3, loan=6, copy_status_history=8, datasetId=trial-fixture-control-v1
```

### 4.2 正式规模模拟数据（固定种子，36 个月窗口，四类规模）

```powershell
python -m experiments.data.generate_trial --seed 20261228 --as-of 2026-11-30T23:59:59+08:00 `
  --output data\formal.db --json-out data\formal-manifest.json
# 预期冻结计数：book=10000, copy=50000, reader=20000, loan=300000；
# 36 个月窗口 [2023-12-01, 2026-12-01)，1096 天；contentHash=125105c56d8585d16d518c5f8275e89c1eca594417082db824d7ddff4a9cb604
python -m experiments.data.check_invariants --db data\formal.db --expect-formal
$env:LIBRARY_DB_PATH = (Resolve-Path data\formal.db).Path
.\start.bat
```

也可直接把既有正式库副本设为 `LIBRARY_DB_PATH`（不会覆盖或改写已有库；首次连接自动切 WAL 并做守恒台账预热）。独立 SQL 对账可用 `v2/stats/metrics.sql`、`v2/stats/reconcile.sql`（`-- @query` 分块，绑定 `asOf=2026-11-30T23:59:59+08:00` 等参数）。

### 4.3 契约与测试（开发/验收机器）

```powershell
python -m pytest tests\trial_core\test_library.py tests\trial_integration\test_reconciliation.py -q
python contracts\trial\check_contracts.py --evidence-ref 70fc2c6   # 完整追溯需仓库证据树，包内只含契约与校验器
```

---

## 5. 一致性备份（WAL 在线备份）

服务运行中（或停止后）均可执行；备份产物为单文件（`journal_mode=DELETE`），并生成清单（SHA-256、核心表行数、逐表内容摘要、dataset_meta 快照）：

```powershell
python deployment\trial\backup_restore.py backup --db data\library.db --out backups\library-pre-upgrade.db
python deployment\trial\backup_restore.py verify --db backups\library-pre-upgrade.db --manifest backups\library-pre-upgrade.db.manifest.json
```

## 6. 升级（独立目录，保留旧数据）

V1 → V2 升级使用独立目录与新目录副本（实测使用 V1 签收阶段的离线包生成的数据备份）：

```powershell
# 1) 旧版本（V1）在自身目录运行并办理业务；用其备份工具生成一致性备份（或在旧版本停止后拷贝其 data\library.db）
# 2) 在独立目录准备 V2 数据（不要直接指向 V1 的运行目录）
New-Item -ItemType Directory -Force ..\upgrade\data | Out-Null
Copy-Item backups\library-pre-upgrade.db ..\upgrade\data\library.db
# 3) 启动 V2 候选包（独立进程/端口），观察 existing-preserved 与数据未丢失
$env:LIBRARY_DB_PATH = (Resolve-Path ..\upgrade\data\library.db).Path
$env:LIBRARY_PORT = '8000'
.\start.bat
# 4) 校验：logs\last-start.json 的 dbMode=existing-preserved、datasetId 与行数保留；GET /api/v1/loans 可见旧借阅；新建册件/借出/归还成功
```

## 7. 失败回退（独立目录 + 一致性备份 + 失败库/日志保留）

```powershell
# 在包根执行恢复：恢复到新的独立目录 .\rollback，保留失败库副本与日志，并生成 recovery-report.json
powershell -NoProfile -ExecutionPolicy Bypass -File .\recover.ps1 `
  -Backup .\backups\library-pre-upgrade.db `
  -Dest .\rollback `
  -FailedDb .\data\library.db `
  -PackageRoot .

# 恢复报告： rollback\recovery-report.json（status=ok 时退出码 0；守卫拒绝退出码 2；校验失败退出码 3）
# 恢复结果： rollback\data\library.db（quick_check=ok、counts/digests/meta/openLoans 与备份清单一致，切回 WAL）
# 现场保留： rollback\failed-library\library.db（失败库只读副本，原失败库字节未变）；rollback\preserved-logs\（launch.log/server.log/startup-failure.log/last-start.json）

# 在恢复库上启动（独立进程）并验证健康、旧数据可查、可再次借还
$env:LIBRARY_DB_PATH = (Resolve-Path .\rollback\data\library.db).Path
.\start.bat
```

`recover.ps1` 守卫：目标已存在、目标位于 `contracts/.git/node_modules/frontend/backend/app` 等受保护目录、目标等于包根、备份清单或 SHA-256 不符时拒绝恢复（退出码 2/3），不会覆盖任何现有库。

## 8. 权限边界、日志脱敏与来源约束（如实记录）

- **监听**：`launch.py` 显式拒绝非 `127.0.0.1` 主机；实测监听均为 `TCP 127.0.0.1:<port> LISTENING`，无 `0.0.0.0`。
- **单馆员单操作员**：无多账号、无登录入口；**回环地址不是身份认证**，不限制本机其他进程访问 `/api/v1`。
- **写请求来源限制（缺项 OFF-03）**：后端未实现 `Origin`/`Host` 写来源校验；带外源 `Origin/Referer` 的写请求仍按普通业务请求处理（实测返回业务码而非来源拒绝）。登记为未关闭项，本候选包未修改后端语义。
- **文件权限**：`data/`、`logs/` 下的库与日志文件继承解包目录/临时目录 ACL（开发机为当前用户完全控制 + SYSTEM + Administrators + 沙箱组继承）；应用层无额外 ACL 加固，建议解包到仅当前用户可访问的目录。
- **日志脱敏**：启动器关闭 uvicorn 访问日志（不落盘请求路径/查询串/请求体），仅记录生命周期与错误；`launch.log`/`startup-failure.log` 对疑似 `cardNo/displayName/Idempotency-Key/Authorization` 键值做 `[REDACTED]` 替换。实测日志扫描无敏感键值、无访问日志行。

## 9. 源码重建方式（离线）

V2 生产前端（`v2/ui/**`）为纯 ES Module + 静态 CSS，**无需构建工具**，从源码重建 `dist/` 只需 Python 标准库：

```powershell
python deployment\candidate\restage.py --root .
# 重建 dist\index.html <- v2/ui/app.html；dist\v2\ui\** <- v2/ui/**；
#      dist\assets\** 与 legacy-vue-index.html <- frontend/dist（若已构建 legacy）
```

legacy Vue（`frontend/`）重建（需要 Node ≥ 20.19 与本地 npm 缓存/node_modules；无网络时用 `--offline`）：

```powershell
npm --prefix frontend ci --offline
$env:VITE_API_MODE = 'real'; $env:VITE_API_BASE = '/api/v1'; npm --prefix frontend run build
python deployment\candidate\restage.py --root .
```

同包复建实测（`verification-evidence.zip#reproducibility/same-package-rebuild.json`）：解包副本运行 `restage.py` 后 `dist/` 18 个文件与包内构建产物逐字节一致；legacy Vue 从包内源码离线重建产物与 `frontend/dist` 哈希一致。

## 10. 包内校验脚本（真实模式，开发/验收机器）

```powershell
# 真实 HTTP 借还重放 + 跨层幂等 + 正式规模读性能/对账 + 组合矩阵（有窗/无窗 × 有维度/无维度）+ 异常旧库探测
python v2\runtime\verify_integration.py --formal-src data\formal.db --work-dir ..\verify-work --out ..\verify-integration.json
```

`v2/runtime/browser_check.mjs` 为可选的 Edge headless 六页检查（需 Node + `playwright-core` 位于 `frontend/node_modules` 或 `NODE_PATH`）。

---

## 11. 已知缺陷与未关闭项（如实记录，未标通过）

| 编号 | 类别 | 现象（同包同数据实测） | 影响/状态 |
| --- | --- | --- | --- |
| VIS-D1 | 视觉/文字截断 | 驾驶舱 KPI 卡片英文指标键 `.kpi-key` 使用 `text-overflow: ellipsis` 且无 `title`/完整文本：Edge 1920×1080 6 项截断（如 `overdue_open_reader_count` 176px→124px），1280/1366/2560 与 1024×640 小视口、200% 缩放模拟（960×540@DPR2）同样出现截断；中文标签与数值完整 | 未修复；登记为候选缺陷，待设计确认是否接受或修复 |
| FUNC-D1 | 驾驶舱筛选（键盘/鼠标默认提交） | `workbench.mjs` 的 `el()` 跳过 `value=""` 属性，驾驶舱筛选下拉"全部阅览区/全部分类/全部读者类型"的选项 value 缺失（实际 value 退化为选项文字，属性不存在）；按 Enter 或"应用筛选"默认提交发送 `zoneId=全部阅览区&categoryId=全部分类&readerType=全部读者类型`，服务端返回 422 `VALIDATION_ERROR`（5 个请求），4 个分区显示错误态，状态行仍显示"筛选已应用"；显式把三级下拉都选为真实值后可成功；"清除筛选"可恢复。管理页选项由不同辅助函数构建（`hasValueAttr=true`），默认应用无 422 | **未修复（阻断级，影响驾驶舱默认筛选与键盘 Enter 提交）**；上游 UI 尚未修复，等待原审批人确认影响范围 |
| ACC-D1 | 无障碍/表单朗读 | 借还页 `checkout-reader`、`checkout-copy` 两个下拉与 `checkout-key`、`return-time` 两个输入无可访问名称（axe `label`/`select-name` critical，Edge 1920/1280/1366 复现） | 未修复；屏幕阅读器无法读出这些字段用途 |
| ACC-D2（更正） | 无障碍/朗读 | **全局通知已可朗读**：`createNotice` 为成功/信息通知设置 `role="status"`、为错误通知设置 `role="alert"`（动态插入 `circulation-notice` 容器并把焦点移到通知标题 `.notice-title`），实测借出成功/错误通知均可被朗读；**但行内字段错误单独复验未通过**：`.inline-err[data-err="time"]`/`[data-err="return-time"]`（及管理页同类行内错误）为普通 `<p>`，无 `role`/`aria-live`，对应输入无 `aria-invalid`/`aria-describedby`，行内错误文本变化不被单独播报（仅由全局通知兜底宣布） | 全局通知通过；行内错误播报未修复（低/中严重级），复验见 `verification-evidence.zip#accessibility/` 与 `#edge/defect-retest.json` |
| ACC-D3 | 小视口/高缩放 | 驾驶舱 `.kpi-key` 在 1024×640 小视口截断 4 项，200% 缩放模拟（960×540 CSS 视口 @DPR2）同样截断 4 项；页面无横向溢出、其余五页通过 | 未修复（补充场景缺陷） |
| A11Y-CONTRAST | 对比度扫描 | axe `color-contrast` 违规 0（六页）；gradient 背景导致 incomplete 节点（dashboard/inventory 等），计算样式抽样关键文本通过 | 仍待干净机 axe DevTools/Lighthouse 全量 + 人工复核关闭 VIS-02 |
| GAP-PY-RUNTIME | 离线齐套 | 未内置便携 Python 运行时；依赖宿主 Python 3.11+ 与锁定包 | 待正式离线打包（BIZ-01/OFF-01/I-R2-1） |
| GAP-ORIGIN | 权限/来源 | 写请求无 Origin/Host 来源限制（见第 8 节） | 待后端升版/会签处理（OFF-03） |
| GAP-REF | 正式性能 | 未在确认的四核/8 GB/SSD 参考机按 3 轮×100 全协议复验；浏览器慢指标开发机约 5 样本/轮；integrate-app 返工后的组合矩阵复测仍为开发机预检 | 待参考机与验收人（PERF-02/03、OFF-06） |
| GAP-MAXIMIZED | 视觉口径 | 开发机物理显示 1463×914，四档视口为 Edge headless viewport 模拟（100% 缩放、默认浅色主题、DPR1），非 OS 最大化物理窗口 | 逐屏记录已标注；待真实最大化窗口/参考机复测 |
| GAP-REPO-SCRIPTS | 交付位置 | `start.bat`、`stop.bat`、`recover.ps1`、`deployment/candidate/*` 仅随 ZIP 与证据交付（仓库独占写入范围不含这些路径）；其哈希已登记于 manifest 构建输入与包内 `PACKAGE-MANIFEST.json`，解包副本同包复建 `dist/` 逐字节一致。如需将其纳入仓库源码树需人工决定 | 未新增仓库写入路径；信息登记 |

integrate-app 返工（提交 `9f4304583f9b5c0b57cf69133398b69e95c14ba2`）已修复带维度无窗聚合慢路径（`cache_size=-32000`、`open_loan_count` 走 `idx_loan_active_due` 部分索引、`active_reader_count` 带 zone/category 维度时统一 `INDEXED BY idx_loan_copy` 计划、`heatmap` 改走 `daily_loan_agg` 聚合）。本包对同一正式库按有窗/无窗 × 有维度/无维度组合复测（`performance-samples.csv` 的 `aggregation_combos` 行、`verification-evidence.zip#http/` 组合矩阵与 `#performance/performance-summary.json`）；具体数值与门槛对照以该同包实测证据为准（开发机预检，参考机正式结论仍待）。

更完整的逐屏记录、原始性能样本、离线演练与可定位验证证据见仓库交付物：`v2/evidence/candidate/visual-matrix.json`、`performance-samples.csv`、`offline-rehearsal.json`、`verification-evidence.zip`（含索引 `index.json`）。

## 12. 版本与许可证

- 包内逐文件哈希：`PACKAGE-MANIFEST.json`；候选 zip 哈希、构建输入、源版本（签收基线/上游提交含 integrate-app 返工提交）、数据版本（`trial-formal-20261228`，seed 20261228，asOf 2026-11-30T23:59:59+08:00，contentHash `125105c5…`）、许可证清单：同目录 `manifest.json`。
- 第三方许可证原文：`licenses/python/**`（fastapi、uvicorn、pydantic、starlette 等发行包 LICENSE/NOTICE）、`licenses/npm/**`（vue、element-plus、echarts、zrender、dayjs、lodash-es、@element-plus/icons-vue）；汇总见 `licenses/THIRD-PARTY-NOTICES.md`。Python 解释器不在包内分发（PSF-2.0，宿主提供）。
