# Smart Library OS 前端试运行原型（Vue 3 + Vite + ECharts）

> 试运行草案实现，数据源与契约来自上游 `contracts/trial/openapi.yaml` 与 `contracts/trial/metrics.yaml`（控制夹具 `controlDataset`）。全部业务数据为模拟数据。

## 快速启动（在仓库根目录执行）

```bash
# 1. 安装依赖（联网开发环境）
npm --prefix frontend install
# 或者在本机 npm 缓存已备齐时离线安装：
# npm --prefix frontend ci --offline

# 2. 启动本地预览（默认在 Vite 进程内挂载 OpenAPI Mock 于同源 /api/v1）
npm --prefix frontend run dev
```

打开命令输出的回环地址（默认 `http://127.0.0.1:5173/`）即可：
- 在“运营驾驶舱”切换时间、阅览区、分类、读者类型筛选，查看库存、卡片、趋势、热力图、排行与运营健康，点击图表下钻分页明细，按 Esc 返回，刷新或复制 URL 复现状态；
- 用顶部“Mock 三态注入”体验本地延迟（加载态）、空集、HTTP 500 和超时（错误态）以及恢复；
- 在“借阅归还 / 图书书目 / 馆藏册 / 读者档案 / 库存分析”办理模拟业务并验证 409/422 冲突提示。

## 切换真实后端（不改页面代码）

PowerShell：

```powershell
$env:VITE_API_MODE = "real"
$env:VITE_API_BASE = "http://127.0.0.1:8000/api/v1"
npm --prefix frontend run dev
```

也可单独启动 OpenAPI Mock HTTP 服务：`npm --prefix frontend run mock`（绑定 `127.0.0.1:8000/api/v1`）。

## 常用脚本（`npm --prefix frontend run <script>`）

- `dev` / `build` / `preview`：Vite 开发、生产构建与构建产物预览（preview 默认也挂载 Mock）。
- `mock`：独立 Mock HTTP 服务。
- `typegen`：同时生成 OpenAPI TS 类型（`openapi-types.ts`）与运行时参数白名单/指标筛选适用性元数据（`openapi-meta.ts`）。
- `test:mock`：Mock 自测（官方 29 条 `controlExpectedByQuery`、144 组 RC-9 同筛选一致性、未声明参数 422、FILTER_NOT_APPLICABLE / METRIC_NOT_DRILLABLE、守恒/幂等/并发与故障注入）。
- `test:e2e`：使用本机 Edge + `playwright-core` 自动执行浏览器走查（含旧后端忽略下钻维度的模拟告警、服务端回显零混入、5xx 与客户端超时区分）、axe 对比度与四视口预检，证据输出到 `frontend/reports/trial/`。

## 目录说明

- `index.html` / `src/main.ts` / `src/App.vue`：入口与馆员壳层、导航、元信息。
- `src/api.ts`：契约类型请求、`VITE_API_MODE`/`VITE_API_BASE` 解析、筛选编码、超时与错误体处理、幂等键。
- `src/dashboard.ts`：URL 状态编解码、ECharts 配置与生命周期、三态状态机、键盘交互与历法日期计算。
- `src/components/`：驾驶舱、图表容器、明细分页面板、借还、书目、馆藏册、读者、库存视图。
- `mock/generate.mjs`：由原型 OpenAPI 与控制夹具生成响应的可编程 Mock 引擎（支持延迟/空集/500/超时注入与幂等语义）。
- `mock/server.mjs`：Node HTTP 与 Vite 中间件适配器。
- `interaction-trial.md` / `visual-trial.md`：逐图交互规格与复演记录、视觉规范与走查清单。
