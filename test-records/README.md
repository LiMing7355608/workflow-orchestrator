# 全量测试工作树（test-records）

本工作树专门用于对 `main` 分支进行全量功能测试与回归验证，并在此目录留存测试记录，不与开发分支混用。

## 工作树信息

- 工作树路径：`D:\homework\软件工程\workflow-orchestrator-test`
- 测试分支：`test/full-regression`（基于 `main` 创建）
- 主仓库路径：`D:\homework\软件工程\workflow-orchestrator`
- 包管理器：pnpm（见 `packageManager` 字段），Node >= 20

## 全量测试流程

每次回归按以下顺序执行，任一阶段失败都应记录并停止后续阶段（或在记录中标注）：

```powershell
# 0. 同步主分支最新代码（在本工作树）
git fetch origin
git merge --ff-only origin/main

# 1. 安装 / 校正依赖
pnpm install

# 2. 全量构建（必须先于类型检查：跨包解析的是 dist 里的类型声明）
pnpm build

# 3. 类型检查
pnpm typecheck

# 4. 单元测试（递归 core / planner / server / web 各包）
pnpm test

# 5. 端到端测试（tests 包，当前无测试文件时 passWithNoTests）
pnpm test:e2e
```

## 记录约定

- 每次运行在 `runs/` 下新建一个目录，命名格式：`YYYY-MM-DD-run-NN`（如 `2026-12-06-run-01`）。
- 目录内包含：
  - `record.md`：按 `../TEMPLATE.md` 填写的结论性记录；
  - `01-typecheck.log`、`02-build.log`、`03-unit.log`、`04-e2e.log`：各阶段原始输出；
  - 必要时附 `notes.md` 记录复现步骤、截图或临时排查信息。
- 记录需写明提交哈希、测试人、结论（通过 / 失败）、失败用例清单与跟进问题。
- 测试记录随 `test/full-regression` 分支提交保存，不直接提交到 `main`。

## 常用命令

```powershell
# 查看本仓库所有工作树
git worktree list

# 运行单个包的测试（示例：core）
pnpm --filter @orchestrator/core test

# 运行单个测试文件
pnpm --filter @orchestrator/core exec vitest run test/voting.test.ts
```
