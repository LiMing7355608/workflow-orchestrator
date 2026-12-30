# Smart Library OS · 试运行单进程集成应用（app/main.py）

把 `backend/main.py` 的 `/api/v1`（FastAPI + SQLite WAL）与 `frontend/dist` 的
**真实 API 模式**构建产物放进同一个进程：浏览器加载页面、页面直接请求同源
`/api/v1`，所有业务写入与统计读取来自同一个 SQLite 库（G-2/G-13/I-R4-2）。

- 应用入口：`app/main.py`（`app.main:app`）
- 页面入口：`http://127.0.0.1:8000/`（托管 `frontend/dist/index.html` 及 `/assets/*`）
- 接口入口：`http://127.0.0.1:8000/api/v1/...`（复用 `backend.main.create_app` 的全部路由、
  错误体、幂等语义；OpenAPI 文档在 `/api/v1/docs` 与 `/api/v1/openapi.json`）
- 仅绑定本机回环地址（由启动参数 `--host 127.0.0.1` 保证），不监听外部网卡。

## 1. 环境要求

- Python 3.11+（试运行在 3.13 实测；依赖见 `backend/requirements.txt`：fastapi、uvicorn、pydantic、PyYAML）
- Node.js ≥ 20.19 与 npm（仅构建前端时需要；运行应用不需要 Node）
- 前端依赖可离线安装：`npm --prefix frontend ci --offline`（npm 缓存已预置；无需外网）

## 2. 构建真实 API 模式的前端（仓库根目录执行）

页面源码不因切换接口而改动，仅通过 Vite 环境变量注入 API 基址（I-R2-4/I-R2-5）：

```powershell
npm --prefix frontend ci --offline          # 首次或 node_modules 缺失时
$env:VITE_API_MODE = "real"
$env:VITE_API_BASE = "/api/v1"              # 集成应用同源托管，无需跨端口
npm --prefix frontend run build             # 产物输出 frontend/dist/
```

校验：`frontend/dist/index.html` 存在，且 `frontend/dist/assets/*.js` 中
`API_BASE` 为 `/api/v1`、API 模式为 `real`（可 `Select-String -Path frontend\dist\assets\*.js -Pattern '"/api/v1"'`）。

## 3. 初始化试运行库

`app.main` 复用 `backend.library.ensure_database`。本轮在空路径和已有空 SQLite 文件两种
情形分别执行首启探针：

- 路径不存在时，后端直接建表并装载 `contracts/trial/metrics.yaml` 的 `controlDataset`
  控制夹具；不先创建空文件；
- 已存在的库不会被覆盖。已有空 SQLite 文件也不会自动装载夹具，属于无表数据库，
  首次 API 查询将失败；先删除该空文件或显式用种子生成器初始化，再启动服务；
- 本工作树的具体实测状态和 HTTP 证据记录在 `reports/trial/integration.json` 的
  `startup.freshDirectory` 与 `startup.preexistingEmptyDb`。不要把计划行为当成实测结论。

固定种子正式规模库（seed=20261228，10000 书目 / 50000 册件 / 20000 读者 / 300000 借阅）：

```powershell
python -m experiments.data.generate_trial --seed 20261228 `
    --as-of 2026-11-30T23:59:59+08:00 --output <试运行库路径>
```

## 4. 启动与复验命令

```powershell
# 默认库（不存在则自动装载控制夹具；已有空库不会被覆盖或补种）
python -m uvicorn app.main:app --host 127.0.0.1 --port 8000

# 指定试运行库（推荐：独立副本路径）
$env:LIBRARY_DB_PATH = "C:\...\trial-app.db"
python -m uvicorn app.main:app --host 127.0.0.1 --port 8000
```

环境变量：

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `LIBRARY_DB_PATH` | `data/library.db` | SQLite 单文件库路径；不存在时自动建库+夹具 |
| `APP_DIST_DIR` | `frontend/dist` | 前端构建产物目录（需含 `index.html`、`assets/`） |

启动后可观察的验收行为：

1. `GET http://127.0.0.1:8000/api/v1/health` → `200 {"status":"ok","contractVersion":"0.1.0-trial"}`；
2. `GET http://127.0.0.1:8000/` → 馆员工作台页面（驾驶舱持续显示“模拟数据”与服务端 `asOf`）；
3. 页面内依次完成：读者档案登记 → 借出（选读者+可借册件）→ 库存汇总（可借−1、在借+1，
   下一次查询即包含该事务，I-R4-2）→ 图表下钻明细 → 归还 → 册件恢复“在馆”；
4. 重启应用后上述登记与借还记录仍可查到（数据持久化于 `LIBRARY_DB_PATH`）；
5. 冲突与失败可见：受限读者借出 409、重复归还 409、同册抢借 409、
   越界业务时间 422，页面按稳定错误码解释原因且不产生新业务行。

## 5. 自动化复验（tests/trial_integration）

```powershell
# 契约复验（I-R2-4）：逐路径×方法比对 Mock 与真实 API + 注入变更演练
python -m pytest tests/trial_integration/test_contract.py -q

# 对账复验（I-R2-5/I-R4-2）：独立 SQL 复算 + 借还前后首查即时一致实验
python -m pytest tests/trial_integration/test_reconciliation.py -q
```

## 6. 集成证据再生成（reports/trial）

```powershell
python -m app.evidence   # 生成 reports/trial/integration.json 与 reports/trial/metric-reconciliation.csv
```

`app.evidence` 会以临时目录中的固定种子库独立副本启动本应用，测量启动耗时、
执行逐页接口覆盖、浏览器走查（playwright + 本机 Edge）、状态用例与即时一致实验，
并把结果写入 `reports/trial/integration.json`；指标对账 CSV 由固定抽样种子
（20261228）生成。

## 7. 已知边界

- 读者自助、预约、续借、罚金、支付、多角色登录均为排除项（I-R1-1），页面与接口均无入口；
- 逾期仅为派生标记，不改变读者状态；统计一律使用数据集绑定的
  `asOf=2026-11-30T23:59:59+08:00`，不读取机器时钟（I-R3-1/V-15）；
- Mock（frontend/mock）与真实 API 的契约复验结论见 `reports/trial/integration.json`
  的 `contractFindings`（含 Mock 相对契约的已知缺口清单）。
