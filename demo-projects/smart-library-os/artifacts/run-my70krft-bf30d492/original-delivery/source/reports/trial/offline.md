# 试运行报告 · Windows 本地启动、离线依赖与备份回退

> 生成时间：2026-12-29T15:25:55.943+08:00 ｜ 节点：`trial-offline` ｜ 驱动：`python deployment/trial/offline_drill.py`
> 结构化原始证据：`reports/trial/offline-inventory.json`（所有请求、扫描匹配定位、日志摘录、哈希与逐项清单）
> 复演手册：`deployment/trial/runbook.md` ｜ 证据留存目录：`deployment/trial/evidence/` 与 `<TEMP>/opencode/trial-offline-evidence/`

## 1. 结论摘要

- **试运行链路结论：`pass`**（24/24 项检查通过；总耗时 63502.8 ms）。
- 本轮演练开始 2026-12-29T15:24:52.441+08:00，报告生成 2026-12-29T15:25:55.943+08:00；运行环境为构建机/开发机，非客户确认的参考机，性能与正式视觉结论不在本轮范围。
- **I-R2-1（阻断）仍为待验**：本次在本机 Windows 11（已装 Python 3.13.9、Node、Docker CLI、Edge 159）上，仅用本地运行时、锁定依赖、真实模式构建产物和控制夹具完成新目录启动、借还持久化、空目录初始化、断网浏览器访问与静态外链扫描；**未**在未安装 Python/Docker 的断网干净机上复验（见第 7 节）。
- **I-R6-6 交付物齐套未通过（正式口径）**：试运行脚本/手册/证据已落盘，但正式交付清单 45 项中正式已存在 0 项、仅试运行等价 1 项、缺失 44 项；每项解除条件见第 6 节与 `offline-inventory.json → deliverableChecklist`。
- 借还与库存一致性：夹具库 `K02` 经 `R01` 借出（`L0007`，201）→ `stop.bat` 强制停止 → 重启（`existing-preserved`）仍为 `active` → 归还（200，`available`）；随后 WAL 在线备份包含新借出 `L0008`；候选 v2 启动失败现场保留；上一版 + 备份恢复后行数/摘要一致并再次完成一次借出+归还。

| 检查项 | 结果 | 关键数据 |
| --- | --- | --- |
| environmentCollected | PASS | null |
| npmCiOffline | PASS | {"skipped": true} |
| frontendBuild | PASS | {"durationMs": 18074.4} |
| realApiModeBuildMarkers | PASS | null |
| staging | PASS | null |
| offlineLaunchFirstHealthyUnder60s | PASS | {"healthMs": 2238.2, "indexStatus": 200} |
| fixtureInitialization | PASS | {"datasetId": "trial-fixture-control-v1", "counts": {"book": 2, "copy": 5, "reader": 3, "loan": 6}, "dbMode": "initialized-from-fixture"} |
| loopbackOnlyListen | PASS | ["TCP 127.0.0.1:8000 0.0.0.0:0 LISTENING 14440"] |
| borrowCommitted | PASS | {"loanId": "L0007", "copyStatusAfter": "on_loan", "loanResponse": {"loanId": "L0007", "readerId": "R01", "copyId": "K02", "bookId": "B0001", "loanAt": "2026-11-30T11:00:00+08:00", "dueDate": "2026-12-14", "returnedAt": null, "status": "active"}} |
| stopAfterBorrow | PASS | {"returncode": 0, "stdout": "[stop] stopped process 14440"} |
| restartPersistence | PASS | {"dbMode": "existing-preserved", "persistedLoan": {"loanId": "L0007", "readerId": "R01", "copyId": "K02", "bookId": "B0001", "loanAt": "2026-11-30T11:00:00+08:00", "dueDate": "2026-12-14", "returnedAt": null, "status": "active"}, "counts": {"book": 2, "copy":  |
| returnCommitted | PASS | {"returnStatus": 200, "loanBody": {"loanId": "L0007", "readerId": "R01", "copyId": "K02", "bookId": "B0001", "loanAt": "2026-11-30T11:00:00+08:00", "dueDate": "2026-12-14", "returnedAt": "2026-11-30T12:00:00+08:00", "status": "returned"}, "copyStatus": "availa |
| browserProbe | PASS | {"summary": {"totalRequests": 37, "loopbackRequests": 37, "nonLoopbackRequests": 0, "apiRequests": 31, "blockedExternalRequests": 0, "requestFailures": 0, "loopbackRequestFailures": 0, "consoleErrors": 0, "consoleWarnings": 0, "pageErrors": 0, "pagesVisited":  |
| walConsistentBackup | PASS | {"walPresent": true, "walBytes": 111272, "counts": {"book": 2, "copy": 5, "reader": 3, "loan": 8, "copy_status_history": 11, "idempotency_record": 3, "dataset_meta": 9}, "backupSha256": "f8fb833090dc385094b1120d944beac800752e6dffdb5d844ce7fe04e893a993"} |
| stopAfterBackup | PASS | {"returncode": 0, "portClosed": true, "postStopSnapshotEqualsBackup": true, "postStopCounts": {"book": 2, "copy": 5, "reader": 3, "loan": 8, "copy_status_history": 11, "idempotency_record": 3, "dataset_meta": 9}} |
| freshEmptyDirInit | PASS | {"healthMs": 2258.6, "dbMode": "initialized-from-fixture", "counts": {"book": 2, "copy": 5, "reader": 3, "loan": 6, "copy_status_history": 8, "idempotency_record": 0, "dataset_meta": 9}, "releaseV1Unaffected": true} |
| candidateFailurePreserved | PASS | {"exitCode": 4, "errorCode": "STATIC_ARTIFACT_MISSING", "dbUnchanged": true, "portListening": false} |
| restoreGuardrailsRefused | PASS | null |
| restoreFromBackup | PASS | {"counts": {"book": 2, "copy": 5, "reader": 3, "loan": 8, "copy_status_history": 11, "idempotency_record": 3, "dataset_meta": 9}, "journalMode": "wal", "checks": {"integrityCheck": "ok", "countsMatch": true, "digestsMatch": true, "metaMatch": true, "openLoansM |
| rollbackHealthyAndDataRestored | PASS | {"health": 200, "verifyStatus": "ok", "dbMode": "existing-preserved", "L0007": "returned", "L0008": "active", "copyK02": "on_loan"} |
| rollbackBorrowReturnAfterRestore | PASS | {"returnL0008": 200, "borrow": "L0009", "borrowStatus": 201, "returnL0009": 200, "copyK02": "available"} |
| rollbackEvidenceWritten | PASS | null |
| staticScanRepo | PASS | {"matches": 71, "byClassification": {"license-or-comment": 1, "xml-namespace": 59, "loopback": 8, "loopback-template": 1, "comment": 2}, "violations": 0} |
| staticScanPackage | PASS | {"matches": 66, "byClassification": {"license-or-comment": 1, "xml-namespace": 59, "loopback": 5, "loopback-template": 1}, "violations": 0} |

## 2. 环境与本地资源

| 项 | 值 |
| --- | --- |
| 操作系统 | Microsoft Windows 11 家庭版 中文版（版本 10.0.26300，64 位） |
| CPU / 内存 | AMD Ryzen 7 8845H w/ Radeon 780M Graphics，8 核 / 16 逻辑处理器；物理内存 23.3 GiB（运行演练时可用 8.3 GiB） |
| 系统预装 Python | 是：Python 3.13.9（`python`，sqlite 3.51.0）；内置便携运行时 `runtime/python/python.exe` 存在=False |
| Node / npm | Node v24.18.0（@node-runtime\node.EXE）；npm 11.16.0；npm 缓存目录 `@home\AppData\Local\npm-cache` |
| Docker | 检测到 CLI：Docker version 29.7.2, build a7dcaa6（C:\Program Files\Docker\Docker\resources\bin\docker.EXE）；试运行应用不调用 Docker |
| 浏览器 | 159.0.4402.78（C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe），headless 自动化探针 |
| Git | c01e62a565a54a30e1632212f5e9f88f175645c8（dirty=True） |

**运行资源与依赖版本/校验值/许可证**（完整逐包列表与哈希见 `offline-inventory.json → pythonDependencies / npmDependencies / buildArtifacts`）：

| 类别 | 名称 | 版本 | 许可证 | SHA-256 |
| --- | --- | --- | --- | --- |
| Python 直接依赖（锁定） | fastapi | 0.166.0 | MIT | — |
| Python 直接依赖（锁定） | httpx | 0.28.1 | BSD-3-Clause | — |
| Python 直接依赖（锁定） | pyyaml | 6.0.3 | MIT | — |
| Python 直接依赖（锁定） | pytest | 8.4.2 | MIT | — |
| Python 直接依赖（锁定） | uvicorn | 0.56.0 | BSD-3-Clause | — |
| Python 运行时传递依赖 | pydantic | 2.12.4 | MIT | — |
| Python 运行时传递依赖 | pydantic_core | 2.41.5 | MIT | — |
| Python 运行时传递依赖 | starlette | 1.10.0 | BSD-3-Clause | — |
| Python 运行时传递依赖 | anyio | 4.10.0 | MIT | — |
| Python 运行时传递依赖 | h11 | 0.16.0 | MIT | — |
| Python 运行时传递依赖 | click | 8.2.1 | BSD-3-Clause | — |
| Python 运行时传递依赖 | typing_extensions | 4.15.0 | PSF-2.0 | — |
| Python 运行时传递依赖 | annotated_types | 0.6.0 | MIT License | — |
| Python 运行时传递依赖 | typing_inspection | 0.4.2 | MIT | — |
| Python 运行时传递依赖 | idna | 3.11 | BSD-3-Clause | — |
| Python 运行时传递依赖 | sniffio | 1.3.0 | MIT OR Apache-2.0 | — |
| Python 运行时传递依赖 | httpcore | 1.0.9 | BSD-3-Clause | — |
| Python 运行时传递依赖 | certifi | 2025.11.12 | MPL-2.0 | — |
| Python 运行时传递依赖 | iniconfig | 2.1.0 | MIT | — |
| Python 运行时传递依赖 | packaging | 25.0 | Apache Software License | — |
| Python 运行时传递依赖 | pluggy | 1.5.0 | MIT | — |
| Python 锁定文件 | backend/requirements.txt | 5 项全部满足=True | — | 73dcc96904b10a483083e115295c096bb92d3044907565b4edf12292c2664d49 |

| 类别 | 名称 | 许可证/版本 | 校验值（integrity/SHA-256） | SHA-256 |
| --- | --- | --- | --- | --- |
| npm 生产依赖（打入 dist） | @element-plus/icons-vue @ 2.3.2 | MIT | sha512-OzIuTaIfC8QXEPmJvB4Y4kw34rSXdCJzxcD1kFStBvr8b… |
| npm 生产依赖（打入 dist） | dayjs @ 1.11.23 | MIT | sha512-QDTCU0M0MxR3hQfnlDJfwekQiaanm1ubOD231u73WBckQ… |
| npm 生产依赖（打入 dist） | echarts @ 5.6.0 | Apache-2.0 | sha512-oTbVTsXfKuEhxftHqL5xprgLoc0k7uScAwtryCgWF6hPY… |
| npm 生产依赖（打入 dist） | element-plus @ 2.14.10 | MIT | sha512-L1a9UR+xlIWt0jnybHZhRAwT3aH8CXl3bl4GjIB0N4Umj… |
| npm 生产依赖（打入 dist） | lodash-es @ 4.18.1 | MIT | sha512-J8xewKD/Gk22OZbhpOVSwcs60zhd95ESDwezOFuA3/099… |
| npm 生产依赖（打入 dist） | vue @ 3.5.30 | MIT | sha512-hTHLc6VNZyzzEH/l7PFGjpcTvUgiaPK5mdLkbjrTeWSRc… |
| npm 生产依赖（打入 dist） | zrender @ 5.6.1 | BSD-3-Clause | sha512-OFXkDJKcrlx5su2XbzJvj/34Q3m6PvyCZkVPHGYpcCJ52… |
| npm 锁文件 | frontend/package-lock.json | lockfileVersion=3 | 生产依赖 48 个 | c6ba00c205d1a58768747a7f743f2bab27a13dddf4cf18e40cad3ff903c8bfab |
| npm 锁文件 | frontend/package.json |  |  | 6824beb13da63cd8840a454b70affb9065d56b7d833e78e1bafdbee0af9779c8 |

构建产物（真实 API 模式，`VITE_API_MODE=real`、`VITE_API_BASE=/api/v1`）与关键源/锁/契约文件哈希：

| 构建产物 | 字节 | SHA-256 |
| --- | --- | --- |
| frontend/dist/assets/echarts-BKzmD5N_.js | 548685 | 0fdf272d8d74ac4a1c9303179c2f56836d075d22a1733da80462f840302213eb |
| frontend/dist/assets/element-CHBToW_e.js | 929197 | 3731d974377b314fec9c44d0a1698b02a063e96b24fa5be1fb1f763ef49875be |
| frontend/dist/assets/index-B0brZc6l.js | 128515 | 08776a804ac67e6105d372d0ac1ee3ff541182c7b8853f72fc6399a68a7bc5ed |
| frontend/dist/assets/index-CfBHrjm4.css | 379189 | bc6e5463150a583a0d044fc49ff3ab62e2a460be606bb0a3300579e51a478ecb |
| frontend/dist/assets/vue-BRbI950F.js | 79558 | 64680ed0e5546c6fe93530dddaa3582955fdae2a5f8929f664a8d7f9718c499b |
| frontend/dist/index.html | 981 | 34519e0a6a95c7c26b1f2d24fa1fa8843ffd659aedd8f0ba2f6be583a65ed902 |

| 关键源/锁/契约文件 | 字节 | SHA-256 |
| --- | --- | --- |
| backend/requirements.txt | 80 | 73dcc96904b10a483083e115295c096bb92d3044907565b4edf12292c2664d49 |
| frontend/package-lock.json | 76301 | c6ba00c205d1a58768747a7f743f2bab27a13dddf4cf18e40cad3ff903c8bfab |
| frontend/package.json | 1042 | 6824beb13da63cd8840a454b70affb9065d56b7d833e78e1bafdbee0af9779c8 |
| contracts/trial/openapi.yaml | 62442 | c83ed81c46ae4aab77102aaba5adbfb2b7618ee4b7b0d12a51c6d9a3a589a37c |
| contracts/trial/metrics.yaml | 37878 | 32b83e38f9bc389f8642ad2b9b366cf545dd488218a9f8bb6d2dee075b8287ca |
| backend/trial_schema.sql | 9959 | 3be524d7346240fc87902e097e6641a75ac237344cbb76707c1a8f4a326b1f06 |
| backend/seed_trial.py | 14674 | ee88ca939e5102547168d5a38587e4d58976aa94a55682e6b35d91ee62fdd683 |
| experiments/data/generate_trial.py | 55105 | ce97f664088ba43c9dc1dec5a051477725bd9d160b79d105d77e265bdaf9c275 |

试运行部署目录（`stage_package.py` 全新组装）：`release-v1` 与 `fresh-init` 各 46 个文件 / 3152433 字节；`package-manifest.json` SHA-256 = `def4b03c46a286bcb597dc24cc9acd7fe72c6f4b3c43c37c37fa9aaa42b5e58d`；根目录 `start.bat`=True、`stop.bat`=True。

构建命令（离线驱动记录）：

```powershell
npm --prefix frontend ci --offline
$env:VITE_API_MODE = 'real'; $env:VITE_API_BASE = '/api/v1'; npm --prefix frontend run build
python deployment/trial/stage_package.py --dest <NEW_DIR>
```

- `npm ci --offline`：退出码 skipped，耗时 — ms（仅使用本机 npm 缓存，不访问 registry）。
- 前端构建：退出码 0，耗时 18074.4 ms；真实模式标记 apiBaseV1=True、realMode=True。

## 3. I-R2-1 离线启动、初始化、持久化（新目录 `release-v1`）

### 3.1 启动命令与环境隔离

```powershell
cd <TEMP>/release-v1
$env:LIBRARY_PYTHON = 'python'   # 本机运行时；未设置时依次尝试 runtime\python\python.exe、PATH python
$env:LIBRARY_NO_BROWSER = '1'
$env:HTTP_PROXY = $env:HTTPS_PROXY = $env:ALL_PROXY = 'http://127.0.0.1:9'  # 不可达代理：外网调用会失败
$env:NO_PROXY = '127.0.0.1,localhost'
.\start.bat
```

`start.bat` 解析应用根目录并选择运行时，随后调用 `deployment/trial/launch.py --app-root ... --db <root>\data\library.db --host 127.0.0.1 --port 8000`；`launch.py` 依次校验 Python 版本、`backend/requirements.txt` 锁定依赖、`frontend/dist` 真实模式产物与夹具资源，再决定“夹具初始化”或“已有库保持”，最后以单进程 uvicorn 启动 `app.main:app`。服务只监听回环地址（`netstat` 证据见下）。

### 3.2 启动记录与健康响应

| 步骤 | 目录 | 健康 200 耗时(ms) | 首页状态 | 首页字节 | 数据库模式 | launch 状态 | 监听地址 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| release-v1-start1-fixture-init | <TEMP>\release-v1 | 2238.2 | 200 | 964 | initialized-from-fixture | ready | TCP 127.0.0.1:8000 0.0.0.0:0 LISTENING 14440 |
| release-v1-start2-existing-preserved | <TEMP>\release-v1 | 1630.6 | 200 | 964 | existing-preserved | ready | TCP 127.0.0.1:8000 0.0.0.0:0 LISTENING 46108 |

首次启动 `GET /api/v1/health` → `200 {"status": "ok", "contractVersion": "0.1.0-trial"}`（从进程启动计 2238.2 ms，目标 ≤ 60000 ms）；`GET /` → 200，964 字节。
夹具初始化：`GET /api/v1/meta/dataset` → `datasetId=trial-fixture-control-v1`，`seed=20261228`，`snapshotDate=2026-11-30`，`cutoffAt=2026-11-30T23:59:59+08:00`，`counts={"book": 2, "copy": 5, "reader": 3, "loan": 6}`（`dbMode=initialized-from-fixture`）。

首次启动 `logs/launch.log` 摘录：

```text
2026-12-29T15:25:19.772+08:00 [INFO] 启动试运行应用：appRoot=@workspace\ai工作流\workflow-orchestrator-dev\.tmp\test3-audit\host-trial-034dc6-temp\opencode\trial-offline-evidence\release-v1 db=@workspace\ai工作流\workflow-orchestrator-dev\.tmp\test3-audit\host-trial-034dc6-temp\opencode\trial-offline-evidence\release-v1\data\library.db bind=127.0.0.1:8000
2026-12-29T15:25:19.774+08:00 [INFO] Python 3.13.9 @ python (sqlite 3.51.0)
2026-12-29T15:25:20.325+08:00 [INFO] 依赖校验通过：fastapi==0.166.0, httpx==0.28.1, pyyaml==6.0.3, pytest==8.4.2, uvicorn==0.56.0
2026-12-29T15:25:20.339+08:00 [INFO] 静态产物校验通过：5 个资源文件，API=/api/v1 real 模式
2026-12-29T15:25:20.535+08:00 [INFO] 运行库不存在 → 已从控制夹具初始化：@workspace\ai工作流\workflow-orchestrator-dev\.tmp\test3-audit\host-trial-034dc6-temp\opencode\trial-offline-evidence\release-v1\data\library.db counts={'book': 2, 'copy': 5, 'reader': 3, 'loan': 6, 'copy_status_history': 8, 'idempotency_record': 0} datasetId=trial-fixture-control-v1
2026-12-29T15:25:22.451+08:00 [INFO] READY http://127.0.0.1:8000/ health=2670.2ms page=2674.8ms body={"status":"ok","contractVersion":"0.1.0-trial"}
```

### 3.3 借出 → 停止 → 重启（持久化）→ 归还

| 阶段 | 标签 | 请求 | Idempotency-Key | 请求体 | 状态 | 耗时(ms) | 响应摘要 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| before-borrow | copy-before-borrow | GET /api/v1/copies/K02 |  |  | 200 | 22.6 | {"status": "available", "copyId": "K02"} |
| before-borrow | inventory-before-borrow | GET /api/v1/inventory/summary |  |  | 200 | 33.4 | {"items": 1, "statusCounts": {"available": 1, "on_loan": 4, "lost": 0, "damaged": 0, "withdrawn": 0}} |
| before-borrow | cards-before-borrow | GET /api/v1/analytics/cards |  |  | 200 | 136.6 | items=14 |
| borrow | borrow-R01-K02 | POST /api/v1/loans | trial-offline-borrow-0001 | {"readerId": "R01", "copyId": "K02", "businessAt": "2026-11-30T11:00:00+08:00"} | 201 | 38.3 | {"loanId": "L0007", "status": "active", "readerId": "R01", "copyId": "K02", "returnedAt": null} |
| borrow | copy-after-borrow | GET /api/v1/copies/K02 |  |  | 200 | 23.9 | {"status": "on_loan", "copyId": "K02"} |
| borrow | inventory-after-borrow | GET /api/v1/inventory/summary |  |  | 200 | 8.8 | {"items": 1, "statusCounts": {"available": 0, "on_loan": 5, "lost": 0, "damaged": 0, "withdrawn": 0}} |
| borrow | cards-after-borrow | GET /api/v1/analytics/cards |  |  | 200 | 10.2 | items=14 |
| after-restart | persisted-loans-R01 | GET /api/v1/loans?readerId=R01&pageSize=20 |  |  | 200 | 10.3 | items=4 |
| after-restart | persisted-copy-K02 | GET /api/v1/copies/K02 |  |  | 200 | 8.6 | {"status": "on_loan", "copyId": "K02"} |
| return | return-L0007 | POST /api/v1/loans/L0007/return | trial-offline-return-0001 | {"businessAt": "2026-11-30T12:00:00+08:00"} | 200 | 32.2 | {"loanId": "L0007", "status": "returned", "readerId": "R01", "copyId": "K02", "returnedAt": "2026-11-30T12:00:00+08:00"} |
| return | copy-after-return | GET /api/v1/copies/K02 |  |  | 200 | 24.2 | {"status": "available", "copyId": "K02"} |
| return | inventory-after-return | GET /api/v1/inventory/summary |  |  | 200 | 18.2 | {"items": 1, "statusCounts": {"available": 1, "on_loan": 4, "lost": 0, "damaged": 0, "withdrawn": 0}} |
| return | cards-after-return | GET /api/v1/analytics/cards |  |  | 200 | 134.1 | items=14 |
| wal-backup-borrow | borrow-R02-K02-wal | POST /api/v1/loans | trial-offline-borrow-0002 | {"readerId": "R02", "copyId": "K02", "businessAt": "2026-11-30T13:00:00+08:00"} | 201 | 12.2 | {"loanId": "L0008", "status": "active", "readerId": "R02", "copyId": "K02", "returnedAt": null} |

- `stop.bat`（借出后）：`[stop] stopped process 14440`，退出码 0，端口关闭=True；停止后库内 `loan=7`、`openLoans=5`。
- 重启后 `launchState.dbMode=existing-preserved`，`GET /api/v1/loans?readerId=R01` 仍返回 `L0007 active`，`K02 on_loan`；重启前后 `businessDigest` 相同=True（`e67f65d6127af561e89ea800160747e57637a1293322221fc89c0c263ed05899`）。
- 归还后 `L0007 status=returned`、`K02 status=available`；此后 `stop.bat`（备份前）：`[stop] stopped process 46108`，退出码 0，端口关闭=True，停止后快照摘要与备份一致=True。
- 库存汇总变化（`/api/v1/inventory/summary`）：借出前 `{"available": 1, "on_loan": 4, "lost": 0, "damaged": 0, "withdrawn": 0}` → 借出后 `{"available": 0, "on_loan": 5, "lost": 0, "damaged": 0, "withdrawn": 0}` → 归还后 `{"available": 1, "on_loan": 4, "lost": 0, "damaged": 0, "withdrawn": 0}`。

### 3.4 独立空目录 `fresh-init` 首次初始化

- 全新组装目录 `<TEMP>\fresh-init`（无 `data/`、`logs/`）执行 `start.bat`：健康 200 耗时 2258.6 ms，`dbMode=initialized-from-fixture`，`counts={"book": 2, "copy": 5, "reader": 3, "loan": 6, "copy_status_history": 8, "idempotency_record": 0, "dataset_meta": 9}`，`journalMode=wal`；与 `release-v1` 首次夹具摘要一致=True；`release-v1` 数据库未被触动=True；`stop.bat` 退出码 0。

## 4. 断网访问、浏览器网络日志与外链扫描

### 4.1 静态扫描（运行资源与契约）

命令：`python deployment/trial/scan_offline.py --root <repo>`（证据 `deployment/trial/evidence/browser/static-scan-repo.json`、`static-scan-package.json`）。仓库扫描 24 个文件 / 2630230 字节，`https?://` 匹配 71 处：`{"license-or-comment": 1, "xml-namespace": 59, "loopback": 8, "loopback-template": 1, "comment": 2}`；外部加载写法（sink）0 处；违规 0。部署包扫描 22 个文件 / 66 处匹配：`{"license-or-comment": 1, "xml-namespace": 59, "loopback": 5, "loopback-template": 1}`，违规 0。

判定规则：`license-or-comment`/`comment`（许可证/版权注释）、`xml-namespace`（W3C XML 命名空间标识符，不发起请求）、`loopback`/`loopback-template`（本机回环地址或启动器回环模板）允许；任何未分类外部地址或外部加载写法即失败。`frontend/dist/index.html` 引用仅 `data:` 图标与 `/assets/*` 本地资源。

所有 `https?://` 匹配定位（仓库扫描，按文件分组；完整上下文见 `offline-inventory.json → staticScan.repo.urlMatches.matches`）：

| 文件 | 匹配数 | 定位（行:列 [分类] URL） |
| --- | --- | --- |
| app/evidence.py | 1 | L47:C13 [loopback] http://127.0.0.1:8000 |
| app/main.py | 2 | L17:C5 [loopback] http://127.0.0.1:8000/; L18:C5 [loopback] http://127.0.0.1:8000/api/v1/health |
| backend/devserver.py | 1 | L45:C18 [loopback] http://127.0.0.1:{self.port}/api/v1 |
| contracts/trial/openapi.yaml | 1 | L45:C10 [loopback] http://127.0.0.1:8000/api/v1 |
| deployment/trial/launch.py | 1 | L428:C18 [loopback-template] http://{self.host}:{self.port} |
| deployment/trial/offline_drill.py | 4 | L56:C15 [loopback] http://127.0.0.1:9; L867:C65 [loopback] http://127.0.0.1:9; L972:C110 [comment] http://127.0.0.1:8000; L1505:C80 [comment] http://{HOST}:{PORT} |
| deployment/trial/scan_offline.py | 1 | L83:C28 [xml-namespace] http://www.w3.org/ |
| deployment/trial/start.bat | 1 | L53:C22 [loopback] http://127.0.0.1:%LIBRARY_PORT%/ |
| frontend/dist/assets/echarts-BKzmD5N_.js | 1 | L22:C3 [license-or-comment] https://github.com/ecomfe/zrender/blob/master/LICENSE.txt |
| frontend/dist/assets/element-CHBToW_e.js | 51 | L8:C23437 [xml-namespace] http://www.w3.org/2000/svg; L8:C23830 [xml-namespace] http://www.w3.org/2000/svg; L8:C24228 [xml-namespace] http://www.w3.org/2000/svg; L8:C24619 [xml-namespace] http://www.w3.org/2000/svg; L8:C25005 [xml-namespace] http://www.w3.org/2000/svg; L8:C25388 [xml-namespace] http://www.w3.org/2000/svg; L8:C26029 [xml-namespace] http://www.w3.org/2000/svg; L8:C26748 [xml-namespace] http://www.w3.org/2000/svg; L8:C26961 [xml-namespace] http://www.w3.org/2000/svg; L8:C27167 [xml-namespace] http://www.w3.org/2000/svg; L8:C27490 [xml-namespace] http://www.w3.org/2000/svg; L8:C27876 [xml-namespace] http://www.w3.org/2000/svg; L8:C28333 [xml-namespace] http://www.w3.org/2000/svg; L8:C28797 [xml-namespace] http://www.w3.org/2000/svg; L8:C29318 [xml-namespace] http://www.w3.org/2000/svg; L8:C29787 [xml-namespace] http://www.w3.org/2000/svg; L8:C30239 [xml-namespace] http://www.w3.org/2000/svg; L8:C30813 [xml-namespace] http://www.w3.org/2000/svg; L8:C31396 [xml-namespace] http://www.w3.org/2000/svg; L8:C31987 [xml-namespace] http://www.w3.org/2000/svg; L8:C32571 [xml-namespace] http://www.w3.org/2000/svg; L8:C33087 [xml-namespace] http://www.w3.org/2000/svg; L8:C33476 [xml-namespace] http://www.w3.org/2000/svg; L8:C33952 [xml-namespace] http://www.w3.org/2000/svg; L8:C35330 [xml-namespace] http://www.w3.org/2000/svg; L8:C36139 [xml-namespace] http://www.w3.org/2000/svg; L8:C37040 [xml-namespace] http://www.w3.org/2000/svg; L8:C37282 [xml-namespace] http://www.w3.org/2000/svg; L8:C37601 [xml-namespace] http://www.w3.org/2000/svg; L8:C38058 [xml-namespace] http://www.w3.org/2000/svg; L8:C38529 [xml-namespace] http://www.w3.org/2000/svg; L8:C38834 [xml-namespace] http://www.w3.org/2000/svg; L8:C39946 [xml-namespace] http://www.w3.org/2000/svg; L8:C40511 [xml-namespace] http://www.w3.org/2000/svg; L8:C40933 [xml-namespace] http://www.w3.org/2000/svg; L8:C41359 [xml-namespace] http://www.w3.org/2000/svg; L8:C42376 [xml-namespace] http://www.w3.org/2000/svg; L8:C42714 [xml-namespace] http://www.w3.org/2000/svg; L8:C43009 [xml-namespace] http://www.w3.org/2000/svg; L8:C43317 [xml-namespace] http://www.w3.org/2000/svg; L8:C43885 [xml-namespace] http://www.w3.org/2000/svg; L8:C44646 [xml-namespace] http://www.w3.org/2000/svg; L8:C45023 [xml-namespace] http://www.w3.org/2000/svg; L8:C45373 [xml-namespace] http://www.w3.org/2000/svg; L8:C45789 [xml-namespace] http://www.w3.org/2000/svg; L8:C46353 [xml-namespace] http://www.w3.org/2000/svg; L8:C46758 [xml-namespace] http://www.w3.org/2000/svg; L8:C47196 [xml-namespace] http://www.w3.org/2000/svg; L32:C63327 [xml-namespace] http://www.w3.org/2000/svg; L57:C162149 [xml-namespace] http://www.w3.org/2000/svg; L57:C162192 [xml-namespace] http://www.w3.org/1999/xlink |
| frontend/dist/assets/index-CfBHrjm4.css | 3 | L1:C252415 [xml-namespace] http://www.w3.org/2000/svg; L1:C252752 [xml-namespace] http://www.w3.org/2000/svg; L1:C253218 [xml-namespace] http://www.w3.org/2000/svg |
| frontend/dist/assets/vue-BRbI950F.js | 3 | L17:C161 [xml-namespace] http://www.w3.org/2000/svg; L17:C193 [xml-namespace] http://www.w3.org/1998/Math/MathML; L17:C6214 [xml-namespace] http://www.w3.org/1999/xlink |
| frontend/dist/index.html | 1 | L9:C46 [xml-namespace] http://www.w3.org/2000/svg |

### 4.2 浏览器网络日志（headless Edge，非回环请求拦截）

命令：`$env:NODE_PATH='<repo>\frontend\node_modules'; node deployment/trial/probe_browser.mjs --base http://127.0.0.1:8000 --out <browser.json> --shots <shots>`。隔离参数：`--disable-background-networking --disable-component-update --disable-sync --host-resolver-rules="MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost"`；`context.route` 对非回环 `http(s)` 请求 `abort` 并计数（应用进程同时处于不可达代理环境）。

- 浏览器：159.0.4402.78（C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe），1920×1080；总请求 37（回环 37，非回环 0，API 31），被拦截外部请求 0，请求失败 0，控制台错误 0，页面异常 0；请求主机：`["127.0.0.1:8000"]`。
- 结果：`status=pass`；检查项 `{"initialNavigation200": true, "realApiModeTag": true, "simulationLabelShown": true, "cutoffShown": true, "kpiCardsRendered": true, "chartsRendered": true, "allViewsVisited": true, "noNonLoopbackRequests": true, "noBlockedExternalAttempts": true, "noLoopbackRequestFailures": true, "noConsoleErrors": true, "noPageErrors": true, "noHorizontalOverflowAt1920": true}`。
- 页面快照（驾驶舱页头 API 模式标签/模拟数据标签/截止时间）：`真实 API · /api/v1` ｜ `模拟数据` ｜ `数据截至 2026-11-30T23:59:59+08:00`；驾驶舱 KPI 卡片 13 个、canvas 5 个。
- 截图证据：`deployment/trial/evidence/browser/offline-dashboard-1920x1080.png`（166932 字节，SHA-256 `6bc645f1b5dbfa5639fe12531ff72aa322f71b0e116fc20e8ee3bf11a2116a47`）。

| 视图 | 高亮导航 | KPI 卡片 | 图表 canvas | 表格行 | 横向溢出 | 正文长度 |
| --- | --- | --- | --- | --- | --- | --- |
| dashboard | 运营驾驶舱 | 13 | 5 | 0 | False | 3006 |
| circulation | 借阅归还 | 0 | 0 | 14 | False | 1720 |
| books | 图书书目 | 0 | 0 | 2 | False | 669 |
| copies | 馆藏册 | 0 | 0 | 5 | False | 1012 |
| readers | 读者档案 | 0 | 0 | 3 | False | 801 |
| inventory | 库存分析 | 0 | 1 | 3 | False | 757 |
| dashboard-return | 运营驾驶舱 | 13 | 5 | 0 | False | 3006 |

请求的 API 路径（全部 `GET 127.0.0.1:8000`）：`GET /api/v1/analytics/cards`, `GET /api/v1/analytics/health`, `GET /api/v1/analytics/heatmap`, `GET /api/v1/analytics/rankings/categories`, `GET /api/v1/analytics/trend`, `GET /api/v1/books`, `GET /api/v1/copies`, `GET /api/v1/health`, `GET /api/v1/inventory/summary`, `GET /api/v1/loans`, `GET /api/v1/meta/dataset`, `GET /api/v1/meta/dimensions`, `GET /api/v1/readers`。完整逐条请求/响应/失败列表见 `offline-inventory.json → browserProbe.result.requests/responses`。

## 5. 备份与回退演练

### 5.1 WAL 库一致性备份

- 备份时源库状态：`journalMode=wal`，`-wal` 存在=True，`-wal` 字节=111272；服务运行中先提交一笔新借出 `L0008`（`R02` 借 `K02`，HTTP 201），并保持一个读事务使 WAL 不触发清理。
- 命令：`python deployment/trial/backup_restore.py backup --db <release-v1>/data/library.db --out <TEMP>/drill/backups/library-pre-release.db`（SQLite `Connection.backup()` 在线备份 API，目标库 `journal_mode=DELETE` 单文件）。
- 结果：`status=ok`，备份大小 208896 字节，备份 SHA-256 `f8fb833090dc385094b1120d944beac800752e6dffdb5d844ce7fe04e893a993`；源库 `sha256=3cb99295aedc6ad85320612df66cf5855c681a36f889c0f0c9716cdd66cf902f`（WAL 模式下主文件哈希不含 WAL 帧，内容以摘要为准）。
- 核心行数：`{"book": 2, "copy": 5, "reader": 3, "loan": 8, "copy_status_history": 11, "idempotency_record": 3, "dataset_meta": 9}`；`businessDigest=ee8f4f094f993087a7629d01cf87e85dd7186618aa3550079d1e78f305c61a29`；校验：`{"integrityCheck": "ok", "countsMatch": true, "digestsMatch": true, "metaMatch": true, "openLoansMatch": true, "businessDigestMatch": true, "mismatchedTables": [], "expectedCounts": {"book": 2, "copy": 5, "reader": 3, "loan": 8, "copy_status_history": 11, "idempotency_record": 3, "dataset_meta": 9}, "actualCounts": {"book": 2, "copy": 5, "reader": 3, "loan": 8, "copy_status_history": 11, "idempotency_record": 3, "dataset_meta": 9}}`。
- 清单证据副本：`deployment/trial/evidence/rollback-drill/library-pre-release.db.manifest.json`；完整备份文件保留在 `<TEMP>/drill/backups/`。

### 5.2 候选版本启动失败（保留失败库与日志）

- 候选目录：`<TEMP>\drill\release-v2-candidate`（复制上一版可运行目录与发布前库）；制造缺陷：`removed frontend/dist/index.html`。
- 执行 `cmd /c start.bat`：退出码 4；端口监听=[]；`startup-failure.log` 记录 `errorCode=STATIC_ARTIFACT_MISSING`、`exitCode=4`。
- 失败库保留：`<TEMP>\drill\release-v2-candidate\data\library.db`，行数 `{"book": 2, "copy": 5, "reader": 3, "loan": 8, "copy_status_history": 11, "idempotency_record": 3, "dataset_meta": 9}`，启动前后 SHA-256 均为 `3a6c2d82d0221d50763b8cc0f6f36f965227e60aad88221584de4c223421f4f2`（未改动=True，`businessDigest` 未变）。
- 保留日志：`deployment/trial/evidence/rollback-drill/candidate-startup-failure.log`、`candidate-last-start.json`、`candidate-launch.log`、`candidate-console.log`；摘要 `failed-db-summary.json`。

候选控制台摘录：

```text
...
launch] 启动试运行应用：appRoot=@workspace\ai工作流\workflow-orchestrator-dev\.tmp\test3-audit\host-trial-034dc6-temp\opencode\trial-offline-evidence\drill\release-v2-candidate db=@workspace\ai工作流\workflow-orchestrator-dev\.tmp\test3-audit\host-trial-034dc6-temp\opencode\trial-offline-evidence\drill\release-v2-candidate\data\library.db bind=127.0.0.1:8000
[launch] Python 3.13.9 @ python (sqlite 3.51.0)
[launch] 依赖校验通过：fastapi==0.166.0, httpx==0.28.1, pyyaml==6.0.3, pytest==8.4.2, uvicorn==0.56.0
[launch] FAIL STATIC_ARTIFACT_MISSING: 缺少前端构建产物 @workspace\ai工作流\workflow-orchestrator-dev\.tmp\test3-audit\host-trial-034dc6-temp\opencode\trial-offline-evidence\drill\release-v2-candidate\frontend\dist\index.html；请先按 runbook 以 VITE_API_MODE=real VITE_API_BASE=/api/v1 构建 frontend/dist
[launch] STARTUP FAILED [STATIC_ARTIFACT_MISSING] 缺少前端构建产物 @workspace\ai工作流\workflow-orchestrator-dev\.tmp\test3-audit\host-trial-034dc6-temp\opencode\trial-offline-evidence\drill\release-v2-candidate\frontend\dist\index.html；请先按 runbook 以 VITE_API_MODE=real VITE_API_BASE=/api/v1 构建 frontend/dist
[start] launch failed with exit code 4
[start] see "@workspace\ai工作流\workflow-orchestrator-dev\.tmp\test3-audit\host-trial-034dc6-temp\opencode\trial-offline-evidence\drill\release-v2-candidate\logs\launch.log" and "@workspace\ai工作流\workflow-orchestrator-dev\.tmp\test3-audit\host-trial-034dc6-temp\opencode\trial-offline-evidence\drill\release-v2-candidate\logs\startup-failure.log"
```

### 5.3 上一版程序 + 发布前备份回退

- 保护规则负向验证：错误 `--confirm-drill-target` → 退出码 2（拒绝且未创建目标）；目标=备份来源库 → 退出码 2（拒绝：`backup source`），全部拒绝=True。
- 命令：`python deployment/trial/backup_restore.py restore --backup <...>/library-pre-release.db --target <TEMP>/drill/rollback-v1/data/library.db --confirm-drill-target <同目标> --report <...>/rollback-restore-report.json`。
- 恢复结果：`status=ok`，目标 `journalMode=wal`（恢复后切回 WAL），`checks={"integrityCheck": "ok", "countsMatch": true, "digestsMatch": true, "metaMatch": true, "openLoansMatch": true, "businessDigestMatch": true, "rawSha256EqualsBackup": false}`；恢复报告副本 `deployment/trial/evidence/rollback-drill/rollback-restore-report.json`。

- 回退副本启动：`start.bat` → 健康 200 耗时 2233.5 ms，`dbMode=existing-preserved`；`backup_restore.py verify` → `status=ok`，`comparison={"countsMatch": true, "digestsMatch": true, "metaMatch": true, "openLoansMatch": true, "businessDigestMatch": true, "mismatchedTables": [], "expectedCounts": {"book": 2, "copy": 5, "reader": 3, "loan": 8, "copy_status_history": 11, "idempotency_record": 3, "dataset_meta": 9}, "actualCounts": {"book": 2, "copy": 5, "reader": 3, "loan": 8, "copy_status_history": 11, "idempotency_record": 3, "dataset_meta": 9}}`。
- 恢复后业务记录核对：`L0007 status=returned`（2026-11-30T12:00:00+08:00）；`L0008 status=active`（2026-11-30T13:00:00+08:00）；`K02 status=on_loan`。
- 行数与摘要核对：备份 `{"book": 2, "copy": 5, "reader": 3, "loan": 8, "copy_status_history": 11, "idempotency_record": 3, "dataset_meta": 9}` == 恢复 `{"book": 2, "copy": 5, "reader": 3, "loan": 8, "copy_status_history": 11, "idempotency_record": 3, "dataset_meta": 9}`；`businessDigest` 备份=`ee8f4f094f993087a7629d01cf87e85dd7186618aa3550079d1e78f305c61a29`，恢复=`ee8f4f094f993087a7629d01cf87e85dd7186618aa3550079d1e78f305c61a29`（一致=True）。

回退后健康检查 + 借还复验（`/api/v1/health` 200）：

| 动作 | 请求 | 请求体 | 状态 | 响应 |
| --- | --- | --- | --- | --- |
| 归还备份时在借 L0008 | POST /api/v1/loans/L0008/return | {"businessAt": "2026-11-30T14:00:00+08:00"} | 200 | {"loanId": "L0008", "readerId": "R02", "copyId": "K02", "bookId": "B0001", "loanAt": "2026-11-30T13:00:00+08:00", "dueDate": "2026-12-14", "returnedAt": "2026-11-30T14:00:00+08:00", "status": "returned"} |
| 借出 R03/K02（新单 L0009） | POST /api/v1/loans | {"readerId": "R03", "copyId": "K02", "businessAt": "2026-11-30T15:00:00+08:00"} | 201 | {"loanId": "L0009", "readerId": "R03", "copyId": "K02", "bookId": "B0001", "loanAt": "2026-11-30T15:00:00+08:00", "dueDate": "2026-12-14", "returnedAt": null, "status": "active"} |
| 归还 L0009 | POST /api/v1/loans/L0009/return | {"businessAt": "2026-11-30T16:00:00+08:00"} | 200 | {"loanId": "L0009", "readerId": "R03", "copyId": "K02", "bookId": "B0001", "loanAt": "2026-11-30T15:00:00+08:00", "dueDate": "2026-12-14", "returnedAt": "2026-11-30T16:00:00+08:00", "status": "returned"} |

- 复验后最终行数：`{"book": 2, "copy": 5, "reader": 3, "loan": 9, "copy_status_history": 14, "idempotency_record": 6, "dataset_meta": 9}`，`openLoans=4`，`K02=available`；证据副本 `deployment/trial/evidence/rollback-drill/rollback-verification.json`。

### 5.4 证据文件（deployment/trial/evidence）

| 证据文件 | 字节 | SHA-256 |
| --- | --- | --- |
| deployment/trial/evidence/rollback-drill/candidate-console.log | 2162 | a1aeb07ea594d5a7834d913485edde3bde7aeb1e0bb25c9122957166f75eb84b |
| deployment/trial/evidence/rollback-drill/candidate-last-start.json | 4098 | 51bc8b425f006a13118bd83541c361a868548bbabb851631f7acc86f9dd082e8 |
| deployment/trial/evidence/rollback-drill/candidate-launch.log | 1038 | 56898e12296c86efaf90ad0a72a7505680eb26f40f58ea4565b30093bfa2c721 |
| deployment/trial/evidence/rollback-drill/candidate-startup-failure.log | 2749 | ddc6c0076f8f9f193b6c4855a08e46c4ff12849b279008a11fadc6cec056c96e |
| deployment/trial/evidence/rollback-drill/failed-db-summary.json | 1866 | 749155418107c78c24a42290040a4760ff15f61177e9a14189241f55a6b16436 |
| deployment/trial/evidence/rollback-drill/library-pre-release.db.manifest.json | 4684 | 1544912deee692377d4674d96a838ad548e7c4e606d60825c7e21bf007d2350d |
| deployment/trial/evidence/rollback-drill/rollback-restore-report.json | 3708 | cfb266d569bbe17d5b2e36a8a6b6e2c73490dd766f2b4e4bdd9bec5480664f4d |
| deployment/trial/evidence/rollback-drill/rollback-verification.json | 22240 | a23217a51f8a6dd9736d89426967222c78ba269456c05cf3f8499df727f82b06 |
| deployment/trial/evidence/browser/browser-probe.json | 40909 | 537c3cfa4a691e10156f75e363347dca44cdb07a8ab7eb3a9fc02583d7387f08 |
| deployment/trial/evidence/browser/offline-dashboard-1920x1080.png | 166932 | 6bc645f1b5dbfa5639fe12531ff72aa322f71b0e116fc20e8ee3bf11a2116a47 |
| deployment/trial/evidence/browser/static-scan-package.json | 41339 | ef155958c11b2497fe7df02ff9a6b71899f523f0730d1ad9ff269f53544516fe |
| deployment/trial/evidence/browser/static-scan-repo.json | 44102 | 90aafa9b13aa94086402f06c1f0519bb5f121ab15366c65b58da3893f3f4e1bb |

## 6. I-R6-6 交付物齐套核对

按计划书 T9/T10 与交付清单逐项核对（`offline-inventory.json → deliverableChecklist`）：共 45 项，正式已存在 0 项、仅试运行等价 1 项、缺失 44 项。下列为正式路径；试运行等价路径以 `docs/trial/`、`contracts/trial/`、`experiments/data/`、`reports/trial/`、`deployment/trial/` 为准。

| 任务 | 正式交付件 | 状态 | 试运行等价物 | 解除条件 |
| --- | --- | --- | --- | --- |
| T1 | `docs/product-scope.md` | missing | `docs/trial/scope-and-decisions.md` | 将 docs/trial/scope-and-decisions.md 按人工裁决冻结为正式范围矩阵与页面清单 |
| T1 | `docs/metric-dictionary-v1.0.0.md` | missing | `contracts/trial/metrics.yaml` | 由 metrics.yaml 生成正式 v1.0.0 字典文档并补齐单位/舍入/图表映射会签 |
| T1 | `docs/performance-acceptance.md` | missing | `docs/trial/run-protocol.md` | 按确认的四核/8GB/SSD 参考机与固定数据规模冻结唯一性能门槛与统计方法 |
| T1 | `docs/visual-acceptance-matrix.md` | missing | `frontend/visual-trial.md` | 统一 R6-1 浏览器口径并冻结 Chrome/Edge 精确版本、分辨率、三态与对比度测量矩阵 |
| T1 | `docs/acceptance-traceability.csv` | missing | `docs/trial/traceability.csv` | 将试运行追踪矩阵扩展为覆盖正式 T1-T10 追踪矩阵并会签 |
| T1 | `docs/release-criteria.md` | missing | — | 编写正式放行门槛（阻断缺陷为零、性能/视觉/干净机实测） |
| T2 | `docs/architecture.md` | missing | `app/README.md`, `frontend/README.md` | 汇总试运行架构决策为正式架构文档并冻结 |
| T2 | `openapi/v1.0.0.yaml` | missing | `contracts/trial/openapi.yaml` | 解决集成发现的 7 条会签缺口（MO-01..09）并会签冻结为 v1.0.0 |
| T2 | `mock/` | missing | `frontend/mock/` | 由正式 OpenAPI 生成 Mock 并移入正式目录，保持与真实 API 同一契约测试 |
| T2 | `tests/contract/` | missing | `tests/trial_integration/test_contract.py` | 将试运行契约测试扩展为覆盖正式 OpenAPI 全部路径×方法的正式契约套件 |
| T2 | `docs/contract-change-policy.md` | missing | — | 编写破坏性契约变更升版与会签流程 |
| T3 | `db/migrations/001_init.sql` | missing | `backend/trial_schema.sql` | 将试运行建表脚本整理为正式迁移链并验证空库/重复迁移 |
| T3 | `docs/database-schema.md` | missing | `backend/trial_schema.sql` | 编写正式表结构、约束与状态迁移说明 |
| T3 | `docs/data-dictionary.md` | missing | — | 编写正式字段、枚举、索引与时间字段数据字典 |
| T3 | `tests/database/test_constraints.py` | missing | `tests/trial_core/test_library.py` | 将约束/守恒用例整理为正式数据库测试目录 |
| T4 | `scripts/generate_data.py` | missing | `experiments/data/generate_trial.py` | 按正式命名提供固定种子 20261228 生成器并输出正式规模（10000/50000/20000/300000） |
| T4 | `data/library.seed.db` | missing | — | 生成并随包交付正式种子库（试运行仅用 5 册控制夹具） |
| T4 | `docs/dataset-manifest.md` | missing | `contracts/trial/metrics.yaml` | 生成正式数据集清单（snapshotDate/cutoffAt/时区/版本/种子/精确行数/空结果组合） |
| T4 | `reports/data-quality.md` | missing | `reports/trial/data-experiments.json` | 以固定种子正式规模运行数据质量报告并归档守恒/哈希/时间顺序结果 |
| T5 | `src/backend/` | missing | `backend/`, `app/main.py` | 按正式目录结构迁入后端源码并补齐 daily_aggregate 事务内维护（若采用） |
| T5 | `tests/api/` | missing | `tests/trial_integration/`, `backend/trial_evidence.py` | 将试运行接口/证据测试整理为正式 tests/api 套件 |
| T5 | `tests/domain/` | missing | `tests/trial_core/test_library.py` | 将试运行领域规则测试整理为正式 tests/domain 套件 |
| T5 | `docs/statistical-queries.md` | missing | `reports/trial/metric-reconciliation.csv` | 编写正式指标 SQL/口径说明并对账 |
| T6 | `src/frontend/` | missing | `frontend/src/` | 按正式目录结构迁入前端源码并补齐子类下钻与正式交互规格 |
| T6 | `docs/visual-spec.md` | missing | `frontend/visual-trial.md` | 将视觉试运行规范升级为正式视觉规范并会签 |
| T6 | `docs/visual-walkthrough-checklist.md` | missing | `frontend/visual-trial.md` | 编写正式逐屏视觉走查清单（触发方法/预期/证据位） |
| T6 | `docs/interaction-spec.md` | missing | `frontend/interaction-trial.md` | 将试运行交互规格补齐正式全部图表下钻/URL 状态并会签 |
| T6 | `tests/frontend/` | missing | `frontend/scripts/walkthrough.mjs`, `tests/trial_integration/` | 整理正式前端测试目录与三态/键盘/对比度用例 |
| T7 | `reports/integration.md` | missing | `reports/trial/integration.json` | 编写正式逐页真实 API 联调报告（含 7 条契约缺口关闭证据） |
| T7 | `reports/metric-reconciliation.md` | missing | `reports/trial/metric-reconciliation.csv` | 编写正式 ≥10 指标 SQL/页面/明细对账报告 |
| T7 | `reports/contract-test-results.xml` | missing | `reports/trial/integration.json` | 以 JUnit XML 输出正式契约测试结果 |
| T8 | `reports/test-report.md` | missing | `reports/trial/offline.md`, `reports/trial/integration.json`, `reports/trial/backend.json`, `reports/trial/data-experiments.json`, `deployment/trial/evidence/` | 按六要素汇总正式测试报告（环境/步骤/预期/实际/证据/严重级） |
| T8 | `reports/performance-report.md` | missing | — | 在确认的四核/8GB/SSD 参考机按固定轮次压测并归档原始样本与 p95 |
| T8 | `reports/visual-precheck.md` | missing | `frontend/visual-trial.md`, `frontend/reports/trial/` | 完成正式视觉预检记录，正式结论留待 T10 |
| T8 | `tests/` | present-trial-only | `tests/trial_core/`, `tests/trial_integration/` | 现有 tests/ 仅含试运行测试；补齐正式 T8 单元/接口/端到端/性能测试 |
| T9 | `dist/library-offline-windows-x64.zip` | missing | `deployment/trial/stage_package.py` | 取得可再分发 Windows x64 Python 3.11 运行时与离线安装物后打包并签名校验 |
| T9 | `scripts/start.bat` | missing | `deployment/trial/start.bat` | 将试运行启动脚本移入正式 scripts/ 并指向内置运行时 |
| T9 | `scripts/stop.bat` | missing | `deployment/trial/stop.bat` | 将试运行停止脚本移入正式 scripts/ |
| T9 | `scripts/backup_restore.py` | missing | `deployment/trial/backup_restore.py` | 将试运行备份/恢复工具移入正式 scripts/ 并完成正式包演练 |
| T9 | `docs/deployment-windows.md` | missing | `deployment/trial/runbook.md` | 基于 runbook 与内置运行时编写正式 Windows 离线部署文档并在干净机复验 |
| T9 | `docs/release-rollback.md` | missing | `deployment/trial/runbook.md` | 编写正式发布/回退文档并纳入正式包演练证据 |
| T9 | `dist/delivery-manifest.json` | missing | `package-manifest.json (staged)` | 正式打包后生成含运行时/数据库版本/许可证/逐文件 SHA-256 的交付清单 |
| T10 | `reports/clean-machine-acceptance.md` | missing | `reports/trial/offline.md` | 客户确认断网 Windows 10/11 x64 干净机、硬件与验收人员后执行并签收 |
| T10 | `docs/handover.md` | missing | — | 在齐套交付件与最终验收完成后编写交接清单 |
| T10 | `docs/known-issues.md` | missing | `reports/trial/offline-inventory.json`（缺） | 汇总正式已知问题与客户书面接受的规避方案 |

本次试运行交付文件：

| 文件 | 存在 | 字节 | SHA-256 |
| --- | --- | --- | --- |
| `deployment/trial/start.bat` | True | 2403 | 3f7d4386bd5d7341cbcefef2c395f0d2230aceb28239aedf4fdeb76e05161300 |
| `deployment/trial/stop.bat` | True | 1960 | 040468bc3b672b2c0d684acff6f8b3b8934c1fd58f0f00f6e534c5d32081eca6 |
| `deployment/trial/launch.py` | True | 26498 | f2d9f4b931b59ef9d6464b9841cdcfdce6999b8cbe04f5546b0a2049de4d2fc8 |
| `deployment/trial/backup_restore.py` | True | 25957 | 1a1b0aa94b15bfeae35154486a3325a924a7fda95713618aa1be7cd9d1c352b5 |
| `deployment/trial/runbook.md` | True | 22995 | cafb9c3e0c574f4674df703daf98907e3301f3f738674cb056ffd541db294422 |
| `deployment/trial/offline_drill.py` | True | 131971 | f1efbc907e82770e0705ec63b1f1735f16161bebf517cdd6e725f92b037ed572 |
| `deployment/trial/scan_offline.py` | True | 11417 | 0c588985fc08344afaabfaaeac9d435f7cc0b6da456a445449be6a50c1d2bba1 |
| `deployment/trial/probe_browser.mjs` | True | 11650 | 5bd665b395b6dda9863839cf922a590eeca6bf327889a900f4da142a142ca6dc |
| `deployment/trial/stage_package.py` | True | 6965 | d0cc7d0f0ccca93bae6666e446b130270a0ca938163790d69aebe3dd3108d4e9 |
| `reports/trial/offline.md` | True | —（本轮生成） | （本报告自身，哈希见 offline-inventory.json） |
| `reports/trial/offline-inventory.json` | True | —（本轮生成） | （本清单自身，哈希由外部核验计算） |

## 7. 正式离线包输入缺口与待验条件（I-R2-1 / I-R6-6）

| 待验/缺口 | 当前状态 | 解除条件 |
| --- | --- | --- |
| I-R2-1 断网干净 Windows 10/11 x64（未装 Python/Docker） | **待验**：本次为本机 Windows 11 + 已装 Python 3.13.9/Node/Docker CLI 的显式环境隔离演练 | 客户确认并提供干净机与验收人员；内置 `runtime/python/python.exe`（可再分发 Python 3.11 x64）；随包离线安装物（wheelhouse 或锁定 site-packages）；在未装 Python/Docker 的断网新目录仅用交付包完成启动、页面、借还与重启 |
| 内置运行时 | **缺失**：`runtime/python/python.exe` 不存在，使用 `python` 3.13.9 | 提供可再分发 Windows x64 Python 3.11 运行时并纳入包与清单哈希 |
| 离线 Python 安装物 | **缺失**：`backend/requirements.txt` 锁定版本且本机已满足；pip 缓存无可离线安装 wheelhouse | 联网构建机下载 win_amd64/cp311 wheels 至 `dist/wheelhouse` 或打包已安装 `site-packages`，断网验证安装 |
| 正式种子库 | **缺失**：默认仅 5 册控制夹具（2 书目/3 读者/6 借阅）；生成器可产出 10000/50000/20000/300000 | 生成并随包交付 `data/library.seed.db`、`scripts/generate_data.py`、`docs/dataset-manifest.md`、`reports/data-quality.md` |
| 正式离线包 | **缺失**：`dist/library-offline-windows-x64.zip`、`dist/delivery-manifest.json` | 满足运行时/离线安装物/种子库后打包，写入运行时与数据库版本、许可证、逐文件 SHA-256，并在干净机复验 |
| I-R6-6 正式交付物齐套 | **未通过（试运行口径部分满足）**：45 项中 44 项正式缺失、1 项仅试运行（`tests/`） | 逐项补齐第 6 节缺失项并保留六要素测试记录；部署文档原样执行可启动且无手工修正 |
| R6-1 浏览器口径 | **未统一** | 对齐“Chromium 内核最新两个大版本”与“Chrome/Edge 最新稳定版”的最终口径并记录实测精确版本 |
| PCM-01..03 / 工期预算负责人 | **待客户确认** | 客户确认干净机提供方、四核/8GB/SSD 硬件、验收人员；计划不编造日期、费用或姓名 |

正式缺项逐条解除条件见第 6 节表格；本报告不将计划阈值写成实测成绩，也不宣称 I-R2-1 环境验收通过。

## 8. 测试记录（环境 / 步骤 / 预期 / 实际 / 证据 / 严重级）

| 编号/用例 | 环境 | 步骤 | 预期 | 实际 | 证据 | 严重级 |
| --- | --- | --- | --- | --- | --- | --- |
| R-01 离线依赖重建 | Windows 11 10.0.26300 x64；8 核/23.3 GiB；Python 3.13.9（Anaconda）；Node v24.18.0；Edge 159.0.4402.78 headless；夹具库；外网经不可达代理+域名解析屏蔽+路由拦截 | `npm --prefix frontend ci --offline`；真实模式 `npm run build` | 离线安装成功，产物含 `/api/v1` 与 real 标记 | npm ci rc=skipped；build rc=0；dist 6 文件 | `offline-inventory.json → npmOfflineInstall/frontendBuild/buildArtifacts`；本报告 §2 | 一般（若失败则阻断试运行） |
| R-02 新目录 start.bat 首次启动 | Windows 11 10.0.26300 x64；8 核/23.3 GiB；Python 3.13.9（Anaconda）；Node v24.18.0；Edge 159.0.4402.78 headless；夹具库；外网经不可达代理+域名解析屏蔽+路由拦截 | 解压/组装全新 `release-v1` 目录，隔离外网环境运行 `.\start.bat` | 无运行库时从控制夹具初始化；60 秒内 `/api/v1/health`=200、`/`=200；仅监听 127.0.0.1:8000 | 健康 2238.2 ms；`/` 200；夹具计数 {"book": 2, "copy": 5, "reader": 3, "loan": 6}；监听 TCP 127.0.0.1:8000 0.0.0.0:0 LISTENING 14440 | `logs/launch.log`、`logs/last-start.json`（副本见 §3.2 与 inventory.offlineLaunch） | 阻断 |
| R-03 借出并重启持久化 | Windows 11 10.0.26300 x64；8 核/23.3 GiB；Python 3.13.9（Anaconda）；Node v24.18.0；Edge 159.0.4402.78 headless；夹具库；外网经不可达代理+域名解析屏蔽+路由拦截 | POST /api/v1/loans 借出 R01/K02 → `stop.bat` → 重启 `start.bat` → 查询借阅与册件 | 借出 201 生成 L0007，K02=on_loan；重启后仍存在且库为 existing-preserved；摘要不变 | 借出 True；持久化 True；重启后 loan=7、businessDigest 未变 | `offline-inventory.json → offlineLaunch.steps/starts` | 阻断 |
| R-04 归还与即时一致 | Windows 11 10.0.26300 x64；8 核/23.3 GiB；Python 3.13.9（Anaconda）；Node v24.18.0；Edge 159.0.4402.78 headless；夹具库；外网经不可达代理+域名解析屏蔽+路由拦截 | POST /api/v1/loans/L0007/return → GET /copies/K02、/inventory/summary | 归还 200 returned；K02 available；库存汇总下一次查询即反映 | 归还 True；归还后 statusCounts {"available": 1, "on_loan": 4, "lost": 0, "damaged": 0, "withdrawn": 0} | `offline-inventory.json → offlineLaunch.steps/inventoryTransitions` | 阻断 |
| R-05 全新空目录初始化 | Windows 11 10.0.26300 x64；8 核/23.3 GiB；Python 3.13.9（Anaconda）；Node v24.18.0；Edge 159.0.4402.78 headless；夹具库；外网经不可达代理+域名解析屏蔽+路由拦截 | 组装第二个全新目录 `fresh-init`（无 data/logs）运行 `start.bat` | 缺失运行库时初始化；核心行数与夹具一致；不影响 `release-v1` 库 | 健康 2258.6 ms；dbMode=initialized-from-fixture；release-v1 未受影响=True | `offline-inventory.json → offlineLaunch.freshInit`；`<TEMP>/fresh-init/logs/*` | 阻断 |
| R-06 断网浏览器访问与外部请求 | Windows 11 10.0.26300 x64；8 核/23.3 GiB；Python 3.13.9（Anaconda）；Node v24.18.0；Edge 159.0.4402.78 headless；夹具库；外网经不可达代理+域名解析屏蔽+路由拦截 | headless Edge 1920×1080 访问驾驶舱与管理区；host-resolver 屏蔽非回环域名 + 路由拦截；记录全部请求 | 页面/图表渲染正常；请求只走 127.0.0.1；非回环请求 0、外链 0、控制台错误 0 | 请求 37（回环 37）、非回环 0、blocked 0、consoleErrors 0；views=7 | `deployment/trial/evidence/browser/browser-probe.json`、`offline-dashboard-1920x1080.png`；本报告 §4.2 | 阻断 |
| R-07 静态外链扫描 | Windows 11 10.0.26300 x64；8 核/23.3 GiB；Python 3.13.9（Anaconda）；Node v24.18.0；Edge 159.0.4402.78 headless；夹具库；外网经不可达代理+域名解析屏蔽+路由拦截 | `python deployment/trial/scan_offline.py --root <repo>` 及对 `release-v1` 扫描 | `https?://` 仅许可证/注释/XML 命名空间/回环；外部加载写法 0 | 仓库 71 处匹配（{"license-or-comment": 1, "xml-namespace": 59, "loopback": 8, "loopback-template": 1, "comment": 2}），sink 0，违规 0；包 66 处匹配，违规 0 | `deployment/trial/evidence/browser/static-scan-repo.json`、`static-scan-package.json`；本报告 §4.1 | 阻断 |
| R-08 WAL 一致性备份 | Windows 11 10.0.26300 x64；8 核/23.3 GiB；Python 3.13.9（Anaconda）；Node v24.18.0；Edge 159.0.4402.78 headless；夹具库；外网经不可达代理+域名解析屏蔽+路由拦截 | 运行中 + 读事务保持 WAL；提交 L0008 后执行 `backup_restore.py backup` | 备份为单文件且与源库行数/逐表摘要/元数据一致；记录 WAL 状态 | walPresent=True、walBytes=111272；备份 SHA-256 f8fb833090dc385094b1120d944beac800752e6dffdb5d844ce7fe04e893a993；verification 全 true | `deployment/trial/evidence/rollback-drill/library-pre-release.db.manifest.json`；本报告 §5.1 | 阻断 |
| R-09 候选版本启动失败与现场保留 | Windows 11 10.0.26300 x64；8 核/23.3 GiB；Python 3.13.9（Anaconda）；Node v24.18.0；Edge 159.0.4402.78 headless；夹具库；外网经不可达代理+域名解析屏蔽+路由拦截 | 候选 v2 目录删除 `frontend/dist/index.html` 后执行 `start.bat` | 启动失败返回非零；不监听端口；失败库与日志保留且库未被修改 | 退出码 4；errorCode=STATIC_ARTIFACT_MISSING；监听=[]；失败库未改动=True | `deployment/trial/evidence/rollback-drill/candidate-*.log/json`、`failed-db-summary.json`；本报告 §5.2 | 阻断 |
| R-10 上一版 + 备份回退与借还复验 | Windows 11 10.0.26300 x64；8 核/23.3 GiB；Python 3.13.9（Anaconda）；Node v24.18.0；Edge 159.0.4402.78 headless；夹具库；外网经不可达代理+域名解析屏蔽+路由拦截 | `restore`（显式确认目标）→ 启动上一版 → `health` → `verify` → 归还 L0008 + 借出/归还 L0009 | 恢复拒绝非确认目标/来源库覆盖；恢复后健康 200、行数与摘要等于备份；业务记录保留；新借还成功 | 负向退出码 2/2；verify=ok；恢复行数 {"book": 2, "copy": 5, "reader": 3, "loan": 8, "copy_status_history": 11, "idempotency_record": 3, "dataset_meta": 9}；复验后 loan=9 | `deployment/trial/evidence/rollback-drill/rollback-verification.json`、`rollback-restore-report.json`；本报告 §5.3 | 阻断 |
| R-11 正式环境/交付物齐套（I-R2-1 / I-R6-6） | Windows 11 10.0.26300 x64；8 核/23.3 GiB；Python 3.13.9（Anaconda）；Node v24.18.0；Edge 159.0.4402.78 headless；夹具库；外网经不可达代理+域名解析屏蔽+路由拦截（非客户确认的断网干净机） | 核对内置运行时、离线安装物、正式种子库、离线包与 45 项正式交付件 | 客户确认的干净机无 Python/Docker 仅用包启动；正式交付件齐套 | 未满足：内置运行时缺失（使用本机 Python 3.13.9）；pip wheelhouse 缺失；正式种子库/离线包/44 项正式文档报告缺失 | `offline-inventory.json → deliverableChecklist/formalGaps`；本报告 §6–7 | 阻断（正式放行） |

### 失败与修正记录

1. **候选 v2 启动失败（预期失败，现场已保留）**：`STATIC_ARTIFACT_MISSING`，退出码 4，未监听 8000，失败库 SHA-256 前后一致；日志见 §5.2 与 `deployment/trial/evidence/rollback-drill/`。
2. **保护规则拒绝（预期失败）**：`restore` 对不匹配的 `--confirm-drill-target` 与“目标=备份来源库”均返回退出码 2 并拒绝执行（见 §5.3）。
3. **正式缺项导致放行失败（未关闭）**：I-R2-1 干净机未测、内置运行时/离线安装物/正式种子库/离线包与正式文档缺失；按第 7 节解除条件处理，不得以本试运行结果替代。
4. **演练驱动开发期修正（非产品缺陷，已复跑通过）**：① `netstat` 输出被截断导致监听地址提取为空，已改为独立解析；② 备份清单使用 `dataset` 字段而比较函数只读 `meta`，已兼容两者；③ 证据复制自同名文件触发 Windows 文件占用，已改为原地记录哈希。

## 9. 已知限制


## 10. 复现

```powershell
python deployment/trial/offline_drill.py            # 完整演练（含 npm ci --offline 与真实模式构建）
python deployment/trial/scan_offline.py --root .   # 仅静态扫描
```

驱动按 `deployment/trial/runbook.md` 执行；中间目录与失败库/日志保留在 `<TEMP>/opencode/trial-offline-evidence/`，关键证据副本落盘 `deployment/trial/evidence/`，结构化结果写入 `reports/trial/offline-inventory.json`。

本轮由主机独立复验并回填真实证据，使用集成版本 034dc6a6 和本节点 738b5b88 的部署脚本，运行参数为 --skip-npm-ci，复用前端依赖，未验证全新离线安装。受限执行器的依赖缺失单独记录，不能覆盖本次实测。
