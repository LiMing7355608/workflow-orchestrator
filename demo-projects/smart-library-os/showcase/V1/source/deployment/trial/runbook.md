# Smart Library OS 试运行 · 本地启动、离线依赖与备份回退手册

> 适用范围：`trial-offline` 试运行验证（I-R2-1、I-R6-6 的可执行证据）。
> 本手册只用**本地资源**执行：不联网安装、不拉取镜像、不下载浏览器。它证明
> 离线启动链路、资源本地化、持久化与备份回退流程**可复演**；**不等于**正式
> 干净机验收通过（见第 9、10 节待验项与缺口）。

## 0. 一次性结论与边界

| 项目 | 试运行已具备 | 正式放行仍需 |
| --- | --- | --- |
| 程序入口 | `app/main.py`（`app.main:app`，单进程同时托管 `/api/v1` 与 `frontend/dist`） | — |
| 启动/停止 | `deployment/trial/start.bat`、`stop.bat`、`launch.py`（仅绑 `127.0.0.1:8000`） | `runtime/python/python.exe` 内置 Python 3.11 x64 运行时 |
| 数据库 | 空库从 `contracts/trial/metrics.yaml` 控制夹具初始化；已有库只读校验、不覆盖 | 正式种子模板 `data/library.seed.db` 打包 |
| 前端产物 | `frontend/dist`（真实 API 模式：`VITE_API_MODE=real`、`VITE_API_BASE=/api/v1`），依赖本地打包 | 正式构建产物随离线包 `dist/library-offline-windows-x64.zip` 发布 |
| 离线依赖 | `backend/requirements.txt` 已锁定并逐项校验版本；npm 缓存可离线 `npm ci --offline` 重建构建环境 | 随包离线安装物（wheelhouse / 完整 `site-packages`）；不能依赖本机已装 Python 包 |
| 备份/回退 | `deployment/trial/backup_restore.py`：SQLite 在线备份 API、清单校验、显式确认的演练恢复 | 正式发布/回退脚本与 `docs/release-rollback.md` |
| 冷启动健康 | 新目录 `start.bat` → `/api/v1/health` 200、`/` 200，目标 60 秒内 | 干净 Windows 10/11 x64（未装 Python/Docker）复验 |

**试运行使用本机 Python 3.13.9（Anaconda，`python`）作为本地运行时**；
`start.bat` 的运行时选择顺序：`%LIBRARY_PYTHON%` → `<app-root>\runtime\python\python.exe` →
`PATH` 上的 `python`。因此，本机没有 `runtime/` 也能启动，但**未安装 Python 的干净机
不能**仅靠本试运行包启动——这是正式离线包的首要输入缺口（I-R2-1 保持待验）。

## 1. 目录与资源

试运行包目录（由 `stage_package.py` 组装或按同结构手工复制）：

```
<package>/
  start.bat                      # 根目录副本（也可运行 deployment\trial\start.bat）
  stop.bat
  RUNBOOK.md                     # 本文件副本
  package-manifest.json          # 组装时生成：每个文件的 SHA-256/字节数
  app/                           # main.py（入口）、README.md
  backend/                       # main.py、library.py、seed_trial.py、trial_schema.sql、requirements.txt 等
  contracts/trial/               # openapi.yaml、metrics.yaml（控制夹具唯一来源）、check_contracts.py
  experiments/data/              # 固定种子生成器 generate_trial.py 等（仅复现正式数据时需要）
  frontend/dist/                 # 真实 API 模式静态构建产物（运行必需）
  frontend/package.json|package-lock.json
  docs/trial/                    # 范围与争议台账、规程、追踪矩阵
  deployment/trial/              # start.bat、stop.bat、launch.py、backup_restore.py、scan_offline.py、probe_browser.mjs 等
```

运行时会创建（不随包分发，不覆盖）：

```
<package>/data/library.db (+ -wal/-shm)   # 运行时库，首次缺失时从控制夹具初始化
<package>/logs/launch.log                 # 启动器步骤日志
<package>/logs/server.log                 # uvicorn 访问/错误日志
<package>/logs/last-start.json            # 最近一次启动状态、耗时、库信息、错误码
<package>/logs/startup-failure.log        # 启动失败的结构化记录（保留失败现场）
<package>/logs/app.pid                    # 当前服务进程号（stop.bat 使用）
```

## 2. 准备本地资源（仅开发机/构建机，需要 Node 与 npm 缓存）

```powershell
# 仓库根目录。前端依赖离线安装（npm 缓存已在本机预置；不访问 registry）
npm --prefix frontend ci --offline

# 真实 API 模式构建（页面源码不因切换接口而修改）
$env:VITE_API_MODE = "real"
$env:VITE_API_BASE = "/api/v1"
npm --prefix frontend run build

# 校验锁定 Python 依赖已在本机运行时中（启动器也会在启动前逐项校验）
python -c "import fastapi, uvicorn, pydantic, yaml; print(fastapi.__version__)"

# 可选：核对契约（不联网）
python contracts/trial/check_contracts.py
```

Python 运行时依赖见 `backend/requirements.txt`（`fastapi==0.166.0`、`uvicorn==0.56.0`、
`PyYAML==6.0.3`，测试用 `httpx==0.28.1`、`pytest==8.4.2`）；`pydantic` 由 FastAPI 带入
（本机实测 `2.12.4`）。`launch.py` 会逐个 `importlib.metadata.version()` 对照锁定版本，
缺失或不符直接退出码 3，不进入服务启动。

## 3. 组装全新部署目录

```powershell
# 仓库根目录；<NEW_DIR> 必须是全新目录（--force 才会覆盖已有目录）
python deployment/trial/stage_package.py --dest <NEW_DIR>
```

`stage_package.py` 只复制清单内文件（不复制 `node_modules`、`logs`、`data`、`__pycache__`），
并在 `<NEW_DIR>/package-manifest.json` 写出逐文件 SHA-256。后续所有步骤都在 `<NEW_DIR>`
中执行（`cd <NEW_DIR>`）。

手工等价复制清单：`app/{main.py,README.md}`、`backend/{*.py,*.sql,requirements.txt}`、
`contracts/trial/*`、`experiments/data/*`、`docs/trial/*`、`deployment/trial/{start.bat,stop.bat,launch.py,backup_restore.py,runbook.md,scan_offline.py,probe_browser.mjs,stage_package.py}`、
`frontend/dist/**`、`frontend/{package.json,package-lock.json,README.md,interaction-trial.md,visual-trial.md}`，
并把 `deployment/trial/{start.bat,stop.bat,runbook.md}` 复制为根目录 `start.bat`、`stop.bat`、`RUNBOOK.md`。

## 4. 初始化、启动、停止与重启

### 4.1 首次启动（无运行库 → 控制夹具初始化）

```powershell
cd <NEW_DIR>
# 可选：显式指定本机运行时（不设置则优先 runtime\python\python.exe，其次 PATH 上的 python）
$env:LIBRARY_PYTHON = "python"
# 可选：自动化时禁止自动打开浏览器
$env:LIBRARY_NO_BROWSER = "1"
.\start.bat
```

预期（逐条可观察）：

1. 控制台打印 `[start] appRoot=... db=... runtime=... binding http://127.0.0.1:8000/`；
2. `logs/launch.log` 依次记录：Python 版本 → 依赖校验通过 → 静态产物校验通过 →
   `运行库不存在 → 已从控制夹具初始化`（`counts={'book':2,'copy':5,'reader':3,'loan':6,...}`、
   `datasetId=trial-fixture-control-v1`）→ uvicorn 启动 → `READY ...`；
3. `logs/last-start.json` 的 `status="ready"`，含 `firstHealthyMs`、`pageMs`、`dbMode`、
   `database.counts`、`checks`；
4. `GET http://127.0.0.1:8000/api/v1/health` → `200 {"status":"ok","contractVersion":"0.1.0-trial"}`；
5. `GET http://127.0.0.1:8000/` → `200`（`frontend/dist/index.html`，页头显示
   “模拟数据”、数据截至 `2026-11-30T23:59:59+08:00`、“真实 API · /api/v1”）；
6. 服务只监听 `127.0.0.1:8000`（`netstat -ano -p TCP | findstr :8000` 仅见回环监听）。

目标：首次健康响应在 60 秒内。若失败，`logs/startup-failure.log` 记录失败码：
`PYTHON_VERSION`(2)、`DEPENDENCY_MISMATCH`(3)、`STATIC_ARTIFACT_MISSING/INVALID/NOT_REAL_MODE/EXTERNAL`(4)、
`PORT_IN_USE`(5)、`FIXTURE_SOURCE_MISSING/INIT_FAILED/INIT_INVALID` 或 `EXISTING_DB_INVALID`(6)、
`UNEXPECTED_ERROR`(7)。

### 4.2 停止与重启（已有库必须保持持久化）

另开一个终端（或 `Ctrl+C` 正常停止后）：

```powershell
cd <NEW_DIR>
.\stop.bat
```

`stop.bat` 从 `logs/app.pid` 读取进程号，PowerShell 校验命令行包含 `launch.py` 后
`Stop-Process -Force`，删除 pid 文件并返回 0；已停止时返回 0 且提示没有 pid 文件。
强制停止是 WAL 场景下的崩溃模拟：已提交事务必须在重启后完整保留。

```powershell
.\start.bat
```

第二次启动预期：`logs/launch.log` 出现 `检测到已有数据库，保持持久化不覆盖`，
`last-start.json` 的 `dbMode="existing-preserved"`，行数包含此前新增的借阅/归还流水，
**不会**回到夹具初始行数。只有显式删除 `data\library.db`（及 `-wal/-shm`）后再次启动，
才会重新初始化。

### 4.3 在全新空目录验证初始化

重复第 3 节到另一个全新目录 `<NEW_DIR_2>`（不带 `data/`、`logs/`），启动后确认
`dbMode="initialized-from-fixture"`、核心行数为夹具值，并确认 `<NEW_DIR>` 的库未被改动。
这同时验证“缺失运行库才初始化、已有库不覆盖”。

## 5. 借出 / 归还与持久化验证（真实 API）

夹具初始：读者 `R01/R02/R03`，可借册件 `K02`（其余 `K01/K03/K04/K05` 在借）。
业务截止时刻固定为 `2026-11-30T23:59:59+08:00`；`businessAt` 必须在截止时刻内且不早于
读者/册件登记时间，否则 422。

```powershell
$h = @{ "Idempotency-Key" = "trial-offline-borrow-0001" }
$body = @{ readerId = "R01"; copyId = "K02"; businessAt = "2026-11-30T09:00:00+08:00" } | ConvertTo-Json
$loan = Invoke-RestMethod -Method Post -Uri http://127.0.0.1:8000/api/v1/loans -Headers $h -ContentType "application/json" -Body $body
$loan.loanId   # 预期 L0007，status=active；K02 status=on_loan

# 归还（Idempotency-Key 至少 8 字符；businessAt 不早于 loanAt）
$rh = @{ "Idempotency-Key" = "trial-offline-return-0001" }
$rbody = @{ businessAt = "2026-11-30T10:00:00+08:00" } | ConvertTo-Json
Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:8000/api/v1/loans/$($loan.loanId)/return" -Headers $rh -ContentType "application/json" -Body $rbody
# 预期 status=returned；K02 status=available；/api/v1/inventory/summary 下一次查询即时反映变化
```

页面路径同样可验证：`借阅归还` 页选择读者与可借册件 → 提交借出 → 库存汇总可借 −1 / 在借 +1
→ `借阅归还` 归还 → 册件恢复在馆。停止并重启后：

- `GET /api/v1/loans?readerId=R01&pageSize=20` 仍能查到新借阅单（`returned`）；
- `GET /api/v1/copies/K02` 仍为 `available`；
- `data/library.db` 的行数/摘要与重启前一致（`backup_restore.py inspect --db data\library.db`）。

## 6. 断网访问、外链扫描与浏览器请求证据

### 6.1 静态扫描（任何机器可执行）

```powershell
# 仓库根目录或部署包根目录均可
python deployment\trial\scan_offline.py --root <REPO_OR_PACKAGE_ROOT> --out scan.json
```

扫描范围：`frontend/dist/**`、`app/*.py`、`backend/*.py|*.sql`、`deployment/trial/*.py|*.bat`、
`contracts/trial/openapi.yaml`。判定：`https?://` 匹配仅允许
`license-or-comment`（许可证/版权注释）、`xml-namespace`（`http://www.w3.org/...` XML 命名空间标识符）、
`loopback`/`loopback-template`（本机回环地址或启动器回环模板）；外部加载写法
（`src/href=http(s)`、`url(http)`、`@import http`、`fetch(http)`、`WebSocket/EventSource/sendBeacon`、
远程 `import`）必须为 0。`status="pass"` 才视为通过。

### 6.2 浏览器网络日志（本机 Edge + playwright-core，不下载浏览器）

```powershell
# 仓库根目录（需要 frontend/node_modules；npm ci --offline 后已存在）
$env:NODE_PATH = "<REPO>\frontend\node_modules"
node deployment\trial\probe_browser.mjs --base http://127.0.0.1:8000 --out browser.json --shots <shots-dir>
```

探针行为：headless Edge 159、1920×1080；启动参数含 `--disable-background-networking`
与 `--host-resolver-rules="MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost"`（非回环域名
解析失败）；`context.route` 对所有非回环 `http(s)` 请求主动 `abort` 并记录。逐页访问
驾驶舱与 `借阅归还 / 图书编目 / 馆藏册 / 读者档案 / 库存分析`，记录全部请求 URL、响应状态、
失败、控制台错误与页面渲染检查。`status="pass"` 要求：初始导航 200、真实 API 模式标签、
“模拟数据”、数据截至日、KPI 与图表 canvas > 0、全部视图访问、非回环请求 0、被拦截外链 0、
回环请求失败 0、控制台 error 0、页面异常 0、1920 宽度无横向溢出。

人工复核可在 Edge DevTools → Network 勾选 *Disable cache* / 断开外网后刷新页面，确认
所有请求均为 `127.0.0.1:8000` 的 `/assets/*` 与 `/api/v1/*`。离线网络隔离若在主机层
（防火墙/断网）执行，须在正式干净机走查中记录；试运行以 host-resolver-rules + 路由拦截
+ 环境代理指向不可达端口（应用进程 `HTTP_PROXY/HTTPS_PROXY=http://127.0.0.1:9`、
`NO_PROXY=127.0.0.1,localhost`）模拟。

## 7. 备份与回退演练

### 7.1 一致性备份（WAL 库，含已提交业务）

```powershell
cd <NEW_DIR>
# 建议先完成一次借还（或至少一笔借出），保持服务运行或停止均可；脚本使用 sqlite3 在线备份 API
python deployment\trial\backup_restore.py backup --db data\library.db --out <DRILL_DIR>\backups\library-pre-release.db
```

产物：`library-pre-release.db`（单文件，`journal_mode=DELETE`）与
`library-pre-release.db.manifest.json`（备份 SHA-256、大小、核心表行数、
`tableDigests`、`businessDigest`、`dataset_meta`、源库 `journalMode=wal`、`walPresent/walBytes`、
备份前后对比 `verification` 全部为 true）。`backup` 校验源库为试运行库
（`dataset_meta.datasetId` 以 `trial` 开头），否则拒绝。

### 7.2 制造候选版本启动失败并保留现场

```powershell
# 1) 复制上一版可运行目录为候选目录，并复制备份时的 data\library.db 作为候选库
#    （不要复制 logs，以便得到干净的失败日志）
Copy-Item -Recurse <NEW_DIR> <DRILL_DIR>\release-v2-candidate   # 或重新 stage 后放入 data\library.db
# 2) 制造一个真实打包缺陷：缺失前端构建入口（也可删除某个 /assets 文件或写入非真实模式构建）
Remove-Item <DRILL_DIR>\release-v2-candidate\frontend\dist\index.html
# 3) 启动候选（设置 LIBRARY_NO_BROWSER=1 避免打开浏览器；端口需空闲）
cd <DRILL_DIR>\release-v2-candidate
$env:LIBRARY_PYTHON = "python"; $env:LIBRARY_NO_BROWSER = "1"
.\start.bat
echo "exit=$LASTEXITCODE"   # 预期 4（STATIC_ARTIFACT_MISSING），服务未启动，8000 无监听
```

预期现场：`release-v2-candidate\logs\startup-failure.log` 有 `errorCode="STATIC_ARTIFACT_MISSING"`；
`logs\last-start.json` 为 `status="failed"`；`release-v2-candidate\data\library.db`
（失败库）原样保留，SHA-256 与启动前一致；8000 端口无监听，不影响上一版目录。
**保留失败库与日志，不得删除或覆盖。**

### 7.3 用上一版程序 + 发布前备份回退

```powershell
# 1) 还原上一版程序目录（不含 data/logs），例如重新 stage 到 <DRILL_DIR>\rollback-v1
python deployment\trial\stage_package.py --dest <DRILL_DIR>\rollback-v1
# 2) 用备份显式恢复到上一版目录的库路径（必须带 --confirm-drill-target 且与 --target 完全一致）
python deployment\trial\backup_restore.py restore `
  --backup <DRILL_DIR>\backups\library-pre-release.db `
  --target <DRILL_DIR>\rollback-v1\data\library.db `
  --confirm-drill-target <DRILL_DIR>\rollback-v1\data\library.db `
  --report <DRILL_DIR>\rollback-restore-report.json
# 3) 启动上一版并核对健康、核心行数与业务记录
cd <DRILL_DIR>\rollback-v1
.\start.bat
# 另开终端：
Invoke-RestMethod http://127.0.0.1:8000/api/v1/health
python deployment\trial\backup_restore.py verify --db data\library.db --manifest <DRILL_DIR>\backups\library-pre-release.db.manifest.json
```

`restore` 的保护规则：缺少/不匹配 `--confirm-drill-target` → 退出码 2；目标是备份来源库本身
→ 拒绝；目标或备份不是试运行库（`datasetId` 不以 `trial` 开头）→ 拒绝；目标路径包含
`contracts/.git/node_modules/frontend/backend/app` → 拒绝。恢复先写临时文件、核对行数与摘要，
一致后才原子替换，并把目标库切回 `journal_mode=wal`（因此恢复后原始文件 SHA-256 可与备份
不同，核对以行数/逐表摘要/`businessDigest` 为准）。

回退后业务核对：`backup_restore.py verify` 返回 `status="ok"`，核心行数与
`businessDigest` 等于备份清单；查询备份时的新增借阅单仍在；随后执行一次新的借出+归还
（例如先归还备份时仍 active 的借阅，再以 `R03`/`K02` 办理一次借出与归还），确认
`/api/v1/health` 200、借还成功、库存/明细即时一致。最后 `stop.bat` 停止所有实例。

## 8. 自动化证据与报告复现

```powershell
# 仓库根目录；驱动完整演练并写出 reports/trial/offline-inventory.json（及中间日志到临时目录）
python deployment\trial\offline_drill.py
```

`offline_drill.py` 按本手册执行：环境采集 → 离线 `npm ci --offline` 与前端构建校验 →
两次独立 `stage_package`（release-v1 与 fresh-init）→ 隔离外网环境启动 `start.bat`、
记录健康/页面/夹具/耗时 → 借出、停止、重启、归还、持久化验证 → 浏览器探针 → 静态扫描 →
全新空目录初始化 → WAL 库一致性备份 → 候选 v2 启动失败现场保留 → 上一版 + 备份恢复与
健康/借还复验 → 清单与正式缺项盘点。驱动同时生成 `reports/trial/offline.md` 与
`reports/trial/offline-inventory.json`（两者时间、耗时与哈希一致），失败目录、失败库与
日志副本保留在 `deployment/trial/evidence/rollback-drill/`、`deployment/trial/evidence/browser/`
（同时临时目录 `<TEMP>/opencode/trial-offline-evidence/` 保留完整现场）。

## 9. 交付物齐套核对（I-R6-6）

按计划书 T9/T10 与交付清单逐项核对试运行仓库现状（自动结果见
`reports/trial/offline-inventory.json` 的 `deliverableChecklist`）：

- **已有**：源码（`app/`、`backend/`、`frontend/src`、`experiments/`）、控制夹具
  （`contracts/trial/metrics.yaml` + `backend/seed_trial.py`）、固定种子生成器
  （`experiments/data/generate_trial.py`，非计划书命名的 `scripts/generate_data.py`）、
  锁定依赖（`backend/requirements.txt`、`frontend/package-lock.json`）、OpenAPI
  （`contracts/trial/openapi.yaml`）、指标字典（`contracts/trial/metrics.yaml`）、
  范围/规程/追踪矩阵（`docs/trial/`）、交互与视觉试运行文档
  （`frontend/interaction-trial.md`、`frontend/visual-trial.md`）、试运行测试与报告
  （`tests/trial_core`、`tests/trial_integration`、`reports/trial/*.json`、
  `reports/trial/metric-reconciliation.csv`）、部署脚本与手册（本目录）。
- **正式缺项**（每项附解除条件，详见 offline-inventory.json）：正式指标字典
  `docs/metric-dictionary-v1.0.0.md`、正式 OpenAPI `openapi/v1.0.0.yaml`、正式数据库
  迁移 `db/migrations/001_init.sql`、正式种子库 `data/library.seed.db` 与
  `scripts/generate_data.py`、正式部署文档 `docs/deployment-windows.md`、回退文档
  `docs/release-rollback.md`、离线包 `dist/library-offline-windows-x64.zip` 与
  `dist/delivery-manifest.json`、正式测试/性能/视觉报告与已知问题/交接清单等。
  试运行同名能力以 `docs/trial/`、`contracts/trial/`、`experiments/data/`、
  `reports/trial/` 与 `deployment/trial/` 替代，**不能**当作正式交付件签收。

## 10. 正式离线包输入缺口（I-R2-1 待验）

1. **内置运行时**：需取得可再分发的 Windows x64 Python 3.11 便携运行时并放入
   `runtime/python/`（或等价内置位置）；目前使用本机已装 Python 3.13.9，干净机（未装
   Python/Docker）无法启动。
2. **离线安装物**：`backend/requirements.txt` 已锁定版本，但本机 pip 缓存未持有可离线安装的
   wheelhouse；需在联网构建机 `pip download -r backend/requirements.txt --only-binary=:all:
   --platform win_amd64 --python-version 3.11 -d dist/wheelhouse`，并在断网新目录仅用包内文件
   验证安装；或随内置运行时直接携带已安装 `site-packages` 并由清单校验哈希。
3. **干净 Windows 10/11 x64 参考机与验收人员未确认**（PCM-01..03）；本机 Windows 11 +
   Python 3.13 + Anaconda 的结果只作试运行证据，不替代正式参考机/性能/视觉放行。
4. **正式种子库与数据规模**：试运行默认用 5 册夹具；正式包需包含固定种子
   `20261228` 的 `data/library.seed.db`（10000/50000/20000/300000）及数据集清单。
5. **正式发布包/校验**：`dist/library-offline-windows-x64.zip`、`dist/delivery-manifest.json`
   尚不存在；需在满足第 1–4 项后打包并记录运行时/数据库版本、许可证与逐文件 SHA-256。
6. **正式部署/回退/交接文档与测试报告**：见第 9 节缺项；`runbook.md` 仅覆盖试运行。
7. **浏览器版本口径**：R6-1“Chromium 最新两个大版本”与人工裁决“Chrome/Edge 最新稳定版”
   未统一；试运行探针使用本机 Edge 159 headless，仅作证据，不构成正式视觉走查结论。

## 11. 故障排查

| 现象 | 退出码/位置 | 处理 |
| --- | --- | --- |
| `[start] python runtime not found` | 9009（start.bat） | 设置 `LIBRARY_PYTHON` 指向本地 Python 3.11+ 或提供 `runtime\python\python.exe` |
| `DEPENDENCY_MISMATCH` | 3，`logs/startup-failure.log` | 按 `backend/requirements.txt` 核对已装版本；离线环境用包内安装物补齐 |
| `STATIC_ARTIFACT_MISSING` / `NOT_REAL_MODE` | 4 | 以 `VITE_API_MODE=real VITE_API_BASE=/api/v1` 重新构建 `frontend/dist` 或补齐产物 |
| `PORT_IN_USE` | 5 | 先运行 `stop.bat`；确认 8000 未被其他程序占用 |
| `EXISTING_DB_INVALID` | 6 | 不覆盖已有库；先备份并检查 `data\library.db`，或显式改用其他 `LIBRARY_DB_PATH` |
| 启动后打不开页面 | `logs/server.log`、`logs/last-start.json` | 查看 uvicorn 错误；确认 `/api/v1/health` 与 `data\library.db` 状态 |
| 恢复被拒绝 | 2，stderr JSON | 检查 `--confirm-drill-target` 是否与 `--target` 完全一致、目标是否为独立试运行副本 |

所有脚本均不访问网络；如需进一步确认，可将进程环境变量 `HTTP_PROXY/HTTPS_PROXY/ALL_PROXY`
设为不可达地址（如 `http://127.0.0.1:9`）并设置 `NO_PROXY=127.0.0.1,localhost` 后重跑。
