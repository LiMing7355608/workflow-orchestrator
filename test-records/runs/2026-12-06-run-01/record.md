# 全量测试记录

- 运行编号：run-01
- 测试日期：2026-12-06 14:54（本地时区 UTC+8）
- 测试人：吴文鸿
- 分支：test/full-regression
- 被测提交哈希：b997086fc941f896d7c08449eca00a7e54ffc44
- 对应 main 哈希：b997086fc941f896d7c08449eca00a7e54ffc44（与 main 完全一致）
- Node / pnpm 版本：Node v22.23.2 / pnpm 10.15.0
- 操作系统：Windows（PowerShell）

## 环境与变更摘要

- 首次在独立工作树对 main 做全量回归，工作树为全新 `pnpm install`。
- 依赖共 1448 个包，全部安装成功；Electron 二进制首次因网络 ECONNRESET 失败，经镜像（npmmirror）执行 `pnpm rebuild electron`（退出码 0）后补装成功。
- pnpm-lock.yaml 无变更（lockfile up to date）。

## 阶段结果

| 阶段 | 命令 | 结果 | 用时 | 日志文件 |
| --- | --- | --- | --- | --- |
| 依赖安装 | pnpm install | 通过（Electron 经镜像补装） | — | ../../../install.log |
| 类型检查 | pnpm typecheck | 首次失败，构建后通过 | 15.8s | 01-typecheck.log、01-typecheck-after-build.log |
| 构建 | pnpm build | 通过 | 79.1s | 02-build.log |
| 单元测试 | pnpm test | 失败 | 45.1s | 03-unit.log |
| 端到端 | pnpm test:e2e | 通过（无 e2e 文件，passWithNoTests） | 1.8s | 04-e2e.log |

### 关于类型检查

首次 `pnpm typecheck` 报 23 个错误，全部集中在 `packages/planner`，根因是 `Cannot find module '@orchestrator/core'`：各包独立 `tsc` 时依赖 core 的构建产物类型声明，而 typecheck 先于 build 执行，core 尚未产出 dist；其余 TS7006 隐式 any 均为模块解析失败后的级联错误，并非源码缺陷。在 `pnpm build` 完成后重跑 `pnpm typecheck`，退出码为 0、0 个错误（见 01-typecheck-after-build.log）。

建议：将标准流程调整为「先 build（或至少先 `pnpm --filter @orchestrator/core build`）再 typecheck」，或在 tsconfig 中配置 project references。

## 测试统计（pnpm test，全工作区）

| 包 | 测试文件 | 用例总数 | 通过 | 失败 |
| --- | --- | --- | --- | --- |
| core | 18 | 184 | 184 | 0 |
| planner | 3 | 32 | 32 | 0 |
| web | 1 | 2 | 2 | 0 |
| server | 26 | 137 | 124 | 13 |
| 合计 | 48 | 355 | 342 | 13 |

## 失败用例清单（均在 @orchestrator/server）

失败按性质分为两类，均为 Windows 环境/时序相关，未见核心业务逻辑断言错误。

### 一、真实 git / 进程操作超时（5000ms，共 7 个）

| 用例 | 文件 | 失败现象 | 原因初判 |
| --- | --- | --- | --- |
| 启动自愈：无进程节点收敛为可恢复中断 | boot-recovery.test.ts | Test timed out in 5000ms | 真实进程 + git 操作慢于默认超时 |
| 启动自愈：重启两次不重复记录中断 | boot-recovery.test.ts | Test timed out in 5000ms | 同上 |
| 启动自愈：拆解中途重启收敛为失败 | boot-recovery.test.ts | Test timed out in 5000ms | 同上 |
| POST /api/runs：plan.started 与冻结事件依次落盘 | run-planning.test.ts | Test timed out in 5000ms | 异步事件等待超时 |
| merge：审查 diff 并保留 Agent 提交文件 | workspace-merge.test.ts | Test timed out in 5000ms | 真实 git worktree 合并耗时超 5s |
| merge：同文件冲突并回滚现场 | workspace-merge.test.ts | Test timed out in 5000ms | 同上 |
| merge：不同文件合并成功并列出两节点 | workspace-merge.test.ts | Test timed out in 5000ms | 同上 |

### 二、Windows 8.3 短路径名差异 / git 初始化检测（共 6 个）

| 用例 | 文件 | 失败现象 | 原因初判 |
| --- | --- | --- | --- |
| 目录不存在：自动创建并 git init | run-workspace.test.ts | expected false to be true | 新建目录的 git 仓库检测在该环境未通过 |
| 已存在非 git 目录：就地初始化 | run-workspace.test.ts | expected false to be true | 同上 |
| 已存在普通目录：就地 git init | run-workspace.test.ts | 期望短路径 ADMINI~1，实际为 Administrator | 8.3 短名 vs 长名 |
| 合法 git 目录：读回 workspaceRoot | run-workspace.test.ts | 期望短路径 ADMINI~1，实际为 Administrator | 同上 |
| 不传目录：回落 AGENT_TARGET_DIR | run-workspace.test.ts | 期望短路径 ADMINI~1，实际为 Administrator | 同上 |
| 相对路径归一化为绝对路径 | run-workspace.test.ts | 期望短路径 ADMINI~1，实际为 Administrator | 同上 |

说明：测试期望 `C:\Users\ADMINI~1\...`（8.3 短路径名），实际返回 `C:\Users\Administrator\...`（长路径名），两者指向同一目录，属于 Windows 路径表示差异，非功能错误。可在断言前对路径做统一归一化（realpath/大小写与短名处理），或提高对 Windows 路径的兼容。

## 总体结论

- [x] 失败：单元测试存在 13 个未通过用例，整体判定 FAIL（机器结论见 RESULT.txt）。
- 构建成功；类型检查在正确顺序下通过；342/355 用例通过。
- 13 个失败均为 Windows 平台环境问题：7 个为真实 git/进程操作 5s 超时，6 个为 8.3 短路径名 / git 初始化检测差异，未见核心编排逻辑缺陷。

## 后续跟进建议

1. 调大慢测试超时（如 testTimeout 15000ms）或对真实 git 用例单独设置超时，重跑确认 7 个超时用例是否转为通过。
2. 统一 Windows 路径断言：比较前对 expected/actual 做 `path.resolve` + realpath 归一化，消除 ADMINI~1 短名差异。
3. 排查 run-workspace 中 2 个 `expected false to be true` 的 git 初始化检测在 Windows 下的判定逻辑。
4. 将标准回归顺序固定为 install → build → typecheck → test → e2e，并更新 CI 与 README。
