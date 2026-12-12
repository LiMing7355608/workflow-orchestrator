# Workflow Orchestrator

Workflow Orchestrator 是第二组开发的通用、可定制软件工程工作流原型。输入产品想法或设计规格，设计 Agent 可逐轮澄清需求，PM Agent 将规格拆成带依赖、交付路径和验收条件的开发任务。编排器校验后生成可视化 DAG（有向无环图），用节点表示任务，用连线表示执行依赖。

**需求访谈 → PM 任务拆解 → 编排图与人工确认 → 实现、审查和交付**

已有明确规格时可以直接进入 PM 拆解。确认任务草案后，执行 Agent 在各自的 Git 工作区中完成任务，经过审查和审批后集成交付。

- 设计基线：[docs/design/第二组设计文档.md](docs/design/第二组设计文档.md)
- 需求确认过程：[docs/requirements/第二组-软件工程项目需求确认工作流.md](docs/requirements/第二组-软件工程项目需求确认工作流.md)

- 迭代记录：[中文提交记录](docs/COMMIT_HISTORY_ZH.md)

## 目录结构

```text
.
├── apps/desktop/      # Electron 桌面端与打包脚本
├── packages/
│   ├── core/          # 图调度、节点状态机、事件总线、worktree 管理
│   ├── planner/       # Planner 调用与 DAG schema 校验
│   ├── server/        # Fastify HTTP 服务、SSE、REST
│   └── web/           # React + React Flow 监督看板
├── tests/             # 跨包端到端测试（vitest）
├── docs/
│   ├── requirements/  # 需求确认工作流与需求材料
│   ├── design/        # 设计文档与架构决策
│   ├── diagrams/      # 架构图、流程图源文件
│   ├── meetings/      # 会议记录
│   └── reports/       # 阶段报告、周报
├── scripts/           # 演示、数据初始化等辅助脚本
├── data/              # 本地开发与回放数据（不入库）
└── .github/workflows/ # CI
```

每个 package 内部统一为 `src/`（源码）+ `test/`（单元测试）。

## 从想法到任务图

- **规格访谈**在「新建运行」中进行。填入产品想法和目标目录，选择设计 Agent 和模型，再逐轮回答带建议的问题。切换页面后，可从「运行记录」继续未完成的访谈。遇到需要讨论的规格问题，可以发起多 Agent 会议并将方案纳入访谈。生成的规格可直接排版阅读、看源文或下载 Markdown。检查规格后，点击「确认规格并开始拆解」。已有规格可选「直接使用规格」。访谈方式参考 [grill-me](https://github.com/mattpocock/skills/blob/main/skills/productivity/grill-me/SKILL.md) 和 [grilling](https://github.com/mattpocock/skills/blob/main/skills/productivity/grilling/SKILL.md)。
- **PM 拆解与核对**生成交付路径、验收条件和任务依赖。确认草案前可进入「临时编辑」，拖拽卡片调整画布位置，修改任务名称、说明和依赖。保存后校验结构和依赖，提交确认后才派发。DeepSeek Harness 在规划时直接回复任务图 JSON，由编排器校验和保存。重试原因可在事件流中查看。
- **模型并发与交付验收**在「Agent 工作台 → 全局模型并发」设置跨运行的调用上限。在「新建运行 → 验收用例卡」核对 JSON 路径、数组数量及整数合计。服务在实现节点发布 Git 提交后意外退出时，可在检查点校验通过后接着交付。详见[配置与复验示例](docs/architecture/resources-and-recovery.md)。
- **调度队列**在确认前预览首批可派发任务。运行时到「任务拆解」查看谁正在占用名额、哪个路径有写入冲突、哪些任务需要等到下一批。点任务名可定位节点。独立实现任务释放名额后，编排器会重新检查依赖，提前启动符合条件的任务。详见[调度设计、项目对比与复现实验](docs/architecture/dispatch-and-comparison.md)。
- **流程对话**分为总控与产品经理、工程师、审查员三个角色。可查看角色调用和回复，并把建议带到总控发送。总控用于补充要求、重新拆解及调整尚未开始的任务。节点详情提供时间线、交付与控制操作。
- 「任务拆解」可按依赖层展开，查看计划文件、验收条件和已落盘的文件。「编排图」支持定位正在执行或待审批的节点，放大、缩小、全屏以及在画布上展开卡片。活动连线关联真实执行状态，节点显示开始、结束和停止时间。
- **运行监控**位于单次运行的「Agent 监控」页。左侧 Agent 的任务行与中央同一任务的端口对应。中央产物汇总和任务报告各有一个出口，连到右侧落盘产物和报告。活动调用的虚线缓慢流动，悬停任务可突出关联。底部时间轴按 Agent 展示调用、审批等待与异常。总控对话、运行概览与协作黑板可从监控页顶部打开。
- **协作黑板**用于查看和发布项目决定。实现和审查 Agent 在开始执行时取得最近的共享消息和自己的续跑摘要，可以用 `BLACKBOARD:` 在最终答复中分享决定、问题或结果。续跑摘要按运行、Agent 工具和节点分开。
- **Agent 工作台**汇总进行中的任务和客户端。在「模型设置」可接入 OpenAI Chat Completions 或 Anthropic Messages 接口，读取模型目录并发送独立的短回复检查。高级参数控制单次时限、输出 Token 上限和流式输出。自定义接口可用于规格访谈、会议、任务拆解和文本审查。 模型设置含 Gemini、Kimi、MiMo、DeepSeek、百炼 Qwen、GLM、MiniMax 和 OpenRouter 的可选预设；[Agent 接入与流式能力](docs/AGENT_INTEGRATION_MATRIX.md)列出本机客户端和接口的区别。
- Windows 桌面版可以检测 OpenCode Desktop 内置的 CLI。腾讯客户端在「Agent 工作台 → 客户端」显示为 **CodeBuddy CLI**，安装 `@tencent-ai/codebuddy-code` 后用 `codebuddy` 的 `/login` 登录。「仅安装」表示已发现 CLI，点击「测试调用」收到模型回复后会显示「可直接调用」。进入管理页或点击「重新探测」会读取当前版本。版本变化后可重新测试。启用开关会应用到新建运行和会议的 Agent 选择。 [OpenCode CLI 文档](https://opencode.ai/docs/cli/commands/) · [CodeBuddy CLI 安装](https://www.codebuddy.cn/docs/cli/installation)
- OpenCode 和 CodeBuddy CLI 的模型选择器读取本机模型目录，支持刷新、搜索和填写模型 ID。OpenCode 会读取所选项目可用的提供商和模型，CodeBuddy 会读取当前 CLI 支持的模型。
- **运行记录**可单独删除规格访谈聊天，也可删除运行及其产物。删除时会同步清理编排器记录的受支持本地 CLI 会话。运行中的任务需要先停止，访谈可以在删除时取消当前轮。会议列表、会议详情和访谈的关联会议区可删除会议记录、发言与方案文件。

运行记录位于目标工程的 `.workflow-orchestrator/`。新运行的产物自动保存到目标工程的 `workflow-output/<项目名>/`，同名项目自动区分。历史运行沿用原目录。两个目录都由 Git 本地忽略规则排除。

- `runs/<运行 ID>/` 下有访谈记录、确认规格 `spec.md`、任务草案 `plan-draft.json`、确认后的任务图 `plan.json`、事件日志、节点 diff 和 `memory/`。交付文件按运行保存到 `workflow-output/` 下。新运行中，节点已完成的文件在 `任务交付/<节点名>/<版本>/`，失败或中断后已写出的待验收文件在 `恢复草稿/<节点名>/<版本>/`，审批合并后的成品在 `集成成品/V1/` 等版本目录。目录可以在「任务拆解」中直接查看或复制，ZIP 可另行下载。
- **自动分配角色**由主持模型拟定角色定位、职责和人格提示词，预留客户端和模型。用户可以逐个配置 CLI、接口和模型，也可以将同一模型分配给多个角色。每个角色有独立会话和工作目录。
- **思考深度**从选定模型的能力读取。支持 Codex 原生档位、OpenCode 变体、CodeBuddy 会话档位、DeepSeek ACP 协商设置以及 Claude Code SDK 报告的档位。自定义 API 可读取供应商声明的档位。仅提供对话接口的服务可在「模型设置 → 高级参数」为指定模型配置档位和请求格式。可固定深度或由系统自适应选择，自动模式下 Agent 可针对具体难点申请一次升档，调用记录会显示档位和依据。
- **会议研判**按独立评审、关键争议、方案修订、差异复验和交付判定推进。成员先依据同一材料分别评审，主持人归并重合意见。一次研判集中调查最多四项关键争议，优先处理阻断项，差异复验只检查关联任务。后续研判可复用无关争议的复验结果。交付依据是任务的验收步骤、证据以及关键争议的处理情况。会议没有总时长和总调用次数限制，人工可暂停、继续或补充要求。本机 CLI、ACP 和 SDK 的实现任务跟随实际进程或会话：监听可公开的事件；超过默认五分钟未见进展只提示检查，不因静默自动停止。只能在结束时输出的客户端会明确标注。进程退出、用户停止和服务返回超时分别记录；规划、审查和单次 API 请求仍按各自的配置处理。
- **会议工作区**把成员状态、讨论时间线和议题证据放在同一页。正文按 Markdown 阅读，长回复可展开。选中成员后可邀请定向回答。格式错误有一次定向修复机会，时间线区分格式问题、接口超时、断开和主动中断。
- **人工裁决**在专用标签页展示待确认问题、依据和可编辑的推荐。存在阻断项时按现有材料落盘有条件方案，并保留受影响的任务。补充裁决后可继续研判相关争议。达到交接条件的方案可在会议详情或规格访谈中采纳。
- `meetings/<会议 ID>/solution.md` 是可独立阅读的完整方案，包含范围、流程、实现步骤、交付文件、依赖、验收操作及预期结果。点击「用方案新建运行」可带入完整规格、预填目录，并按需要选择独立的实验目录。仍有待确认条件时，可用当前规格试运行，由 PM 先拆出可验证的实验，确认任务草案后再派发。正文纳入 PM 的 `spec.md`，结构化任务与证据保存在 `meeting-handoff.json`。

会议的独立评审参考 [Agora 的独立核对](https://github.com/xbiba/agora)，关键分歧的分流参考 [Consensus 的 Double Crux](https://github.com/hherb/consensus)，争议证据账本参考 [Critical Debater](https://github.com/xwxga/critical-debater)。复核依据来自会议议题、用户提供的材料、人工裁决和角色评审。

### 复用工作流模板

运行完成后，在运行详情点「另存为工作流模板」。模板是本地独立的结构快照，保存任务标题、说明、依赖、工程相对交付文件和验收条件，不携带旧运行目录、Agent、审批、会话或执行记录。在「新建运行 → 工作流模板」选用，填写本次目标，重新选择目录和角色；系统直接生成可编辑草案，不会先调用 Agent。确认草案后才执行，不会改变源运行或模板。想更新模板，完成新运行后另存一份。

### 交付按版本核验

实现节点成功发布后，事件记录确切的 Git 提交；审查、人工审批和审批转交都保留各自核对的上游提交。节点详情的「交付版本凭据」可以看清所验收的版本。严格交付流程若发现当前实现缺少对应版本的审查或审批，合并前会明确阻断。执行与合并在更新工作区前也会比对已发布提交，不会把变更后的分支引用误当成此前核对的版本。旧历史缺少凭据时仍可读取；不补写不存在的历史证据。

设计参考 [dsh Visual Workflow](https://github.com/GZX2211/dsh-Visual-Workflow) 的画布与运行事实联动、[Argo Workflows](https://argo-workflows.readthedocs.io/en/latest/enhanced-depends-logic/) 的显式依赖条件。这里把通用工作流的检查落实到代码交付的 Git 版本，不迁移现有调度引擎。通过审查和审批证明的是「谁确认了哪个版本」，不替代项目测试本身。

工作台、配置、会议和历史共用设计令牌和基础控件。窄窗口使用带文字的导航，长发言、评审和时间轴可在各自区域滚动。见 [设计系统](docs/DESIGN_SYSTEM.md) · [审计报告](docs/UI_AUDIT_REPORT.md) · [整改日志](docs/UI_REDESIGN_CHANGELOG.md) · [浏览器验收和截图](docs/UI_ACCEPTANCE_REPORT.md)。
- `worktrees/<运行 ID>/` 下是实际执行目录和集成工作区。显式配置的 `AGENT_WORKTREE_DIR` 有优先级。
- 应用的数据根保存运行位置索引，早期版本的旧日志仍可读取。删除运行会清理本轮创建的文件和工作区，并保留已并入正式分支的代码和在其他工作区签出的分支。

## 技术栈

| 层 | 选型 |
|---|---|
| 运行时 | Node.js 20+、pnpm workspace |
| 语言 | TypeScript 5.x（严格模式） |
| 后端 | Fastify、Zod、SSE |
| 持久化 | 分片 JSONL 事件日志与 Git 产物 |
| 进程与 Git | Node.js child_process、Git 2.38+ |
| 前端 | React 18 + Vite、React Flow、Zustand、Tailwind CSS |
| 测试 | Vitest |

## 快速开始

需要 Node.js 20 及以上、Git 2.38 及以上，以及项目声明的 pnpm 版本。安装并登录本地 CLI Agent，例如 Codex CLI，然后启动编排器。

```bash
corepack enable
pnpm install --frozen-lockfile
pnpm local
```

打开 [本地看板](http://localhost:5173)，点击「新建运行」，输入需求并选择目标仓库和执行 Agent。服务会探测 PATH 中的 CLI，macOS 也可以使用 ChatGPT 应用自带的 Codex CLI。只有一个 Agent 时，规划、实现和审查可以使用同一个 CLI 的不同会话。

实现节点在独立的 Git worktree 内写入文件。审批和合并完成后，请查看运行详情中的 `run/<运行ID>` 分支。默认目标仓库是 `data/local/project`，可在新建运行页面改为本机项目路径。后端端口为 3000，前端端口为 5173。

`pnpm demo` 启动回放模式，使用单独的 `data/demo`。

## 常用命令

| 命令 | 说明 |
|---|---|
| `pnpm local` | 构建并启动真实 Agent 模式，数据保存在 `data/local` |
| `pnpm demo` | 构建并启动回放演示，演示数据放在 `data/demo` |
| `pnpm dev` | 并行启动 API 服务与前端 |
| `pnpm dev:server` | 只启动后端（tsx watch） |
| `pnpm dev:web` | 只启动前端（Vite） |
| `pnpm build` | 构建全部 package |
| `pnpm typecheck` | 全仓库类型检查 |
| `pnpm test` | 运行各 package 单元测试与 `tests/` 集成测试 |
| `pnpm test:e2e` | 只运行 `tests/` 端到端测试 |

### Windows 本机桌面同步

在仓库根目录运行以下命令，构建并更新日常使用的桌面目录。关闭该目录里运行的应用后再同步。

```powershell
.\scripts\sync-desktop.ps1 -Destination 'D:\projects\WorkflowOrchestrator-win32-x64'
```

脚本暂存并校验新包，替换安装目录时会保留上一版作为备份。本机设置和运行索引默认位于用户目录的 `.workflow-orchestrator`，工程产物各自保存在运行选择的目标目录。

### macOS 桌面打包

在目标架构的 Mac 上使用 Node.js 20 和 pnpm 10.15.0。Apple Silicon 使用 arm64 版 Node，Intel Mac 使用 x64 版。

```sh
GIT_CONFIG_COUNT=1 \
GIT_CONFIG_KEY_0=url.https://github.com/.insteadOf \
GIT_CONFIG_VALUE_0=git@github.com: \
pnpm install --frozen-lockfile

pnpm desktop:make
```

临时 Git 配置让锁文件中的 Electron 依赖通过 HTTPS 下载。首次打包需要联网下载 Electron。产物位于 `apps/desktop/out/`，包含按架构命名的目录和 `WorkflowOrchestrator-mac-<arch>.zip`。解压 ZIP 后可在本机打开 `WorkflowOrchestrator.app`。

此命令生成本地测试包。面向其他 Mac 分发时，需要另做 Developer ID 签名与 Apple 公证。应用内运行真实 Agent 还需要在本机安装并配置对应 CLI。


## 协作约定

- 分支：`feat/<主题>`、`fix/<主题>`、`docs/<主题>`，不直接改 `main`。
- 提交信息建议使用 Conventional Commits：`feat(core): 调度就绪集合`。
- 运行期产物一律不提交：`node_modules/`、`dist/`、`data/`、`.worktrees/`（历史遗留）、`.env`。
- 新增设计决策写入 `docs/design/`，新增需求材料写入 `docs/requirements/`。

## 当前进度

本地原型已贯通需求访谈、会议协作、任务图规划、依赖调度、Git 工作区隔离、审查回修、人工审批、分支合并和运行恢复。运行详情通过 SSE（服务端事件流）实时更新。
