# 功能性测试评审：缺陷与优化建议

- 评审日期：2026-12-06
- 评审对象：main 分支提交 `b997086`（工作树 workflow-orchestrator-test，分支 test/full-regression）
- 依据：run-01、run-02 全量测试日志 + 相关源码人工复核
- 结论概览：核心编排逻辑稳定，未发现确定性的核心业务功能错误；发现 1 个真实功能缺陷、1 个 Windows 可移植性问题，以及一组测试 flaky / 流程问题。

## 一、总体数据

| 包 | 用例 | 结果 | 稳定性 |
| --- | --- | --- | --- |
| core | 184 | 全部通过 | 稳定 |
| planner | 32 | 全部通过 | 稳定 |
| web | 2 | 全部通过 | 稳定 |
| server | 137 | run-01 失败 13 / run-02 失败 15 | 失败数波动，存在 flaky |

core/planner/web 共 218 个用例两轮均稳定通过，说明规划、归约、投票、解析等核心逻辑功能正确。问题全部集中在 server 包的环境交互层（git 检测、路径、异步时序）。

## 二、真实功能缺陷

### 缺陷 1：`isGitWorkTree` 会被上层 git 仓库误导，跳过必要的就地初始化（中高优先级）

证据链：

1. 源码 `packages/server/src/workspace.ts` 的 `isGitWorkTree` 仅依据 `git rev-parse --is-inside-work-tree` 返回是否为 `true`。
2. git 会从目标目录向上遍历父目录。实测在一个普通临时目录
   `C:\Users\Administrator\AppData\Local\Temp\plain-xxxx` 中执行：
   - `git rev-parse --is-inside-work-tree` 返回 `true`
   - `git rev-parse --show-toplevel` 返回 `C:/Users/Administrator`
3. 原因是用户主目录 `C:\Users\Administrator` 自身存在 `.git`（创建时间为今天 15:39:23）。
4. 于是 `app.ts` 第 811 行 `if (workspaceMode === 'git' && !(await isGitWorkTree(root)))` 条件不成立，**跳过了对普通目录的 `git init`**，但接口仍返回 201。
5. 直接表现为 run-workspace 两个确定性失败：`已存在但不是 git 的目录：就地初始化`、`已存在的普通目录：就地 git init`，断言 `existsSync(join(dir,'.git'))` 为 true 却得到 false（两轮均稳定复现，非 flaky）。

影响：当用户选择的目标目录位于某个上层 git 仓库（用户家目录、磁盘根、父工程仓库）之内时，系统误判其"已是仓库"而不就地初始化，节点 worktree/分支可能被错误地建到上层仓库，污染无关仓库，且实际行为与"在该目录初始化"的预期不符。

修复建议：

- 取仓库根并与目标目录比较，只有"目标目录自身就是仓库根"才算已初始化：

```ts
const top = await gitRun(['rev-parse', '--show-toplevel'], dir);
// 将 top 与 await realpath(dir) 做归一化后比较
return top.ok && path.resolve(top.stdout.trim()) === await realpath(dir);
```

- 若检测到上层仓库但目标目录并非仓库根，应明确区分两种处理：就地 `git init`，或返回带明确文案的提示（"该目录位于上层仓库 X 内"），而不是静默跳过。
- 同步排查 `C:\Users\Administrator\.git` 的来源（今天 15:39 新建），确认是否为测试过程中在错误工作目录执行 `git init` 的副作用；该目录是否保留需用户确认，不要擅自删除。

## 三、可移植性 / 一致性问题

### 问题 2：同一目录在不同环节路径表示不一致（Windows 8.3 短名，中优先级）

- `checkWorkspaceRoot` 返回 `realpath(root)`（app.ts 799、834 行），在 Windows 上展开为长路径 `C:\Users\Administrator\...`；
- 而测试侧 `os.tmpdir()` 与 `resolve()` 保留了环境变量 TEMP 中的 8.3 短名 `C:\Users\ADMINI~1\...`；
- 两者字符串不等，导致 run-workspace 中 4 个路径断言失败。两路径实际指向同一目录，功能本身未出错，但暴露出系统对"路径身份"没有统一归一化。

风险：任何依赖字符串比较路径的逻辑（锁、目录去重、app.ts 1757 行的 realpath 校验、knownProjects 集合）在 Windows 下都可能因短名/长名、大小写、斜杠差异而失效或重复。

修复建议：在系统边界统一一个 `normalizePath()`（realpath + `path.resolve` + 大小写归一），所有写入事实、比较、锁键、集合 key 都走同一函数；测试断言也对两侧做归一化后再比较。

## 四、测试 flaky 与健壮性

### 问题 3：真实 git / 进程用例默认 5s 超时，失败数随负载波动（中优先级）

- run-01 失败 13、run-02 失败 15，新增/消失的用例（node-control、run-planning、boot-recovery、workspace-merge）报错全部是 `Test timed out in 5000ms`。
- 这些用例要做真实 `git worktree add`、`merge`、进程启停，在负载较高或磁盘较慢时极易超过 5s，属于测试配置问题而非产品逻辑错误。

修复建议：

- 对涉及真实 git/进程的用例单独设置更宽松超时（如 15000–20000ms），或在 vitest 配置中按标签调整 `testTimeout`；
- 全面用"轮询到终态"替代固定睡眠（项目里 `waitForStatus` 已是正确范式，应推广）；
- 在 CI 上对 git 用例增加重试（retry）但保留首次失败日志，避免 flaky 掩盖真实回归。

### 问题 4：产品代码存在硬编码短超时（低优先级，建议排查）

- app.ts 第 1134 行对探测命令设置 `timeout: 4000`。慢机器/被杀软扫描时可能误判超时。建议将这类超时提取为可配置常量并适当放宽，同时区分"超时"与"真失败"的返回语义。

## 五、工程流程问题

### 问题 5：`pnpm typecheck` 依赖 core 已先构建

- run-01 首次 typecheck 报 23 个错误，根因是 planner 找不到 `@orchestrator/core` 的构建产物类型；build 后重跑即 0 错误（run-02 typecheck 直接通过）。
- 建议：在 tsconfig 中配置 TypeScript project references，或固定脚本顺序（先 build 再 typecheck），并在 CI/README 中写明，避免"干净环境下 typecheck 直接失败"。

## 六、优先级清单

| 优先级 | 事项 | 类型 |
| --- | --- | --- |
| P1 | 修复 isGitWorkTree 上层仓库误判（show-toplevel 比较） | 真实功能缺陷 |
| P1 | 排查并确认 home 目录 .git 来源 | 环境/潜在副作用 |
| P2 | 统一 Windows 路径归一化，消除短名/长名不一致 | 可移植性 |
| P2 | 放宽并分类真实 git/进程用例超时，治理 flaky | 测试健壮性 |
| P3 | 硬编码超时可配置化 | 健壮性 |
| P3 | 配置 project references / 固定 typecheck 顺序 | 工程流程 |

## 七、结论

系统的核心功能（图规划、节点调度、投票、事件归约、审查与中断恢复的逻辑层）经两轮回归表现正确且稳定。当前最需要处理的是 `isGitWorkTree` 在上层仓库场景下的误判——这是唯一确认的真实功能缺陷；其次是 Windows 路径归一化与测试超时 flaky。修复 P1/P2 后，建议再跑一轮全量回归确认 server 包用例稳定通过。
