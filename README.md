# Workflow Orchestrator

![Lop 举着笔核对计算器：200 加 10%，要交付的是 220，不是 200.1。](docs/showcase/lop.svg)

**一款在本机运行的多 Agent 软件开发工作台。** 把想法交给不同角色讨论，确认任务图，再让编程 Agent 分头实现。你可以随时打开一个节点，查它在等谁、改了哪些文件，以及谁验收了哪个版本。

[快速开始](#快速开始) · [跟着做一个计算器](#跟着做一个计算器) · [接入模型](#接入模型) · [排查中断](#排查中断) · [开发与打包](#开发与打包)

## 两个都能启动的计算器，你会交付哪一个？

假设产品经理说：「商品 200 元，加收 10% 服务费。」用户在计算器里依次按下 **200 → + → 10 → % → =**。

| 交付包 | 进程退出码 | 屏幕读数 | 符合这条需求吗？ |
| :--- | :---: | ---: | :--- |
| A，把百分号换成小数 | 0 | 200.1 | 不符合。它算的是 200 + 0.1。 |
| B，以原价为基数计费 | 0 | 220 | 符合。服务费是 20 元。 |

这组对照来自仓库的[黑盒验收测试](packages/server/test/project-launch.test.ts)。**程序能启动、Agent 说完成、用户验收通过，是三件不同的事。** 这个项目把它们分开记录，让你可以沿着同一张图找到证据。

![Windows 桌面端任务图：百分比运算与数字键盘并行，交互和验证分支汇入审查与人工验收。](docs/showcase/graph.png)

*图中是 Windows 桌面端的隔离回放。任务、角色、时间和用量均为演示数据，和上面的黑盒测试是两套独立示例，不代表真实模型的性能。*

## 快速开始

准备 **Node.js 20+、Git、pnpm 10.15.0**。使用 Git 2.38 或更新版本更方便。已有源码可以跳过前两行；以下命令针对当前版本；如果正在预览功能分支，克隆后请先切换到对应分支。没有 pnpm 时，可先用已安装的 Corepack 执行 `corepack enable`，或自行安装对应版本的 pnpm。

```bash
git clone https://github.com/LiMing7355608/workflow-orchestrator.git
cd workflow-orchestrator
pnpm install --frozen-lockfile
pnpm demo
```

打开 [http://127.0.0.1:5173](http://127.0.0.1:5173)。首次启动需要构建，前端占用 `5173`，后端占用 `3000`。如果端口已占用，请先关闭相应实例。

- **先逛一圈**：演示模式使用模拟执行器，不需要给模拟 Agent 配置模型密钥。点右上角 **Lop → 新建运行** 看操作步骤。回放不会凭空生成上面那张计算器任务图。
- **想先验证 220**：在另一终端的仓库根目录运行下方测试。它使用两份本地测试包，不调用模型。输出里的 `intentionally-wrong` 应为 `verified: false`，`correct` 应为 `verified: true`。
- **准备接真实 Agent**：按 `Ctrl+C` 结束演示，按照[接入模型](#接入模型)准备客户端，再用 `pnpm local` 启动。真实请求可能计费，首次试运行建议选空目录。

```bash
pnpm --filter @orchestrator/server exec vitest run test/project-launch.test.ts -t "a black-box acceptance oracle"
```

> **目录要自己选。** 演示和真实模式的服务日志分别使用 `data/demo` 和 `data/local` 下的目录；它们不是默认交付目录。新建运行需要指定目标工程，除非启动环境已预设 `AGENT_TARGET_DIR`。请使用你有权限修改的目录；非 Git 工程可能会被初始化为 Git 仓库。

## 跟着做一个计算器

### 1 · 先把“算对”写清楚

在「新建运行」里粘贴这段需求。有明确规格就用「直接使用规格」；还在想功能边界，可以先做规格访谈。

> 做一个可离线打开的网页计算器。请交付 index.html、计算逻辑和自动化测试。加减百分数时，以第一个操作数为基数。验收时按键输入 200 + 10% 应得到 220，200 − 10% 应得到 180。再检查清空后能否从零重新计算。请写明如何运行测试。

如果团队对百分号有不同理解，先到「会议协作」让成员独立评审。打开争议的「查看依据」，核对发言和材料，再写下裁决。「议题背景」仅表示最初需求，不能当成新的实验证明。方案明确后，可用它新建运行。

### 2 · 让能并行的任务并行

PM 根据规格生成草案。确认前，检查每张卡片的负责人、写入路径、依赖和验收条件。上图里，计算逻辑与键盘可以分别做；接入按键前，两边要先完成。若两个角色都要改同一个文件，先调整分工，或让调度器等待写入冲突解除。

任务草案确认后才派发实现工作。运行中点「任务拆解」看等待原因；点「编排图」查上下游，双击节点打开详情。成功的流程还能另存为模板，复用任务结构，不带走旧审批、会话和工作目录。

### 3 · 看见谁在忙，也看见谁在等

![Agent 监控回放：从左侧成员定位中央任务，再检查右侧产物及尚未验证的项目。](docs/showcase/monitor.png)

读这张图可以从右边开始：**任务进度 6/6，交付验证却还有 4 项未验证。** 这正是需要继续核对的地方。顺着任务回看左侧 Agent，定位调用时间轴，再到事件流搜索相关任务或只看异常。顶部 Token 数字只汇总已上报的数据，缺失值不按零计算。

| 你想知道 | 打开这里 | 优先核对 |
| --- | --- | --- |
| 为什么任务没动？ | 任务拆解 → 队列 | 上游依赖、写入冲突、并发名额 |
| 这一轮改了什么？ | 节点详情 → 交付版本 | 发布提交、差异、之前的尝试 |
| 想让审查员再看一次？ | 角色对话 / 交付审查 | 说明具体版本、问题与预期结果；确认交接不等于已经修复 |
| 哪些事在等我？ | 全局待处理 | 草案、会议裁决、审批与验收问题 |

**右下角的 Lop 有话说。** 工作台内的小桌宠会提醒待办和已记录的任务调用失败。点提醒可以去看待处理事项或对应运行的事件流，气泡不展示原始日志。编辑内容、窗口太小或打开对话框时，它会让出位置。它只负责提醒，不会调用模型、代你审批或擅自重跑。

### 4 · 别用“文件存在”代替验收

先运行交付物，再检查行为。计算器要真正按键看结果；若交付的是 JSON 报表，则可以给「验收用例卡」配置字段类型、数组数量和整数合计。[这里有一份能照着复验的订单示例](docs/architecture/resources-and-recovery.md)。

审查和审批要对应当前发布的 Git 提交。改动后要复核新版本，不能拿旧截图给新版本当证明。运行结束后，从「查看交付」检查产物；严格交付流程要求相应版本的凭据，**不会据此替你把代码推到远端主分支**。

## 接入模型

| 手里有什么 | 在哪里设置 | 可以做什么 |
| --- | --- | --- |
| 本机已安装的编程客户端 | Agent 工作台 → 客户端 | 依客户端能力执行任务、写工作区、上报工具状态。先在终端登录，再探测、启用并测试调用。 |
| 服务地址、API 密钥、模型 ID | 模型设置 → 网页 API | 规格访谈、会议、规划和文本审查。支持 OpenAI Chat Completions 或 Anthropic Messages 兼容接口；单有一个聊天接口不会赋予本机写文件能力。 |

本机接入包括 Codex、Claude Code、OpenCode、CodeBuddy、Gemini CLI 等。不同客户端可提供的流式输出、会话恢复和思考深度不同，详见[接入能力矩阵](docs/AGENT_INTEGRATION_MATRIX.md)。只有一个可用客户端时，可以给不同角色分配同一客户端的不同会话。

<details>
<summary><strong>第一次接网页 API？展开看 Lop 的四步手册</strong></summary>

![Lop 操作手册：选择服务商、填写连接信息、指定默认模型、验证并保存。](docs/showcase/help.png)

Base URL 要填服务商文档给出的接口地址，不是聊天网页。测试连接可能计费；保存配置不等于测试通过。需要更换协议或服务地址时重新填写密钥。Windows 桌面版使用当前系统账户保护密钥，独立 Web 服务的存储方式不同，详见[桌面密钥说明](docs/architecture/desktop-provider-key-storage.md)。

</details>

## 排查中断

假设执行者已经写好了 `index.html`，但回执还没送到，CLI 就退出了。立刻重跑，可能覆盖刚才的工作。

1. **看事件**：在「事件流」搜索任务，核对进程退出、连接中断、主动停止或接口超时。没有公开输出不等于卡死，进程还在也不等于模型已交付。
2. **看文件**：对已记为失败的 Git 实现节点，点「核对失败节点 → 预览重跑」。预览只读检查声明范围内的产物，包括 Git 忽略项。未发现未提交变更时，也要检查文件是否已经提交。
3. **再决定**：存在冲突或无法完整核验时先处理原因，再刷新；文件变过就重新预览。旧任务可能没有声明范围。手动暂停后的「继续」和这里的单节点重跑是不同操作。

中断后先看「操作回执」，不要因为页面没收到响应就重复提交。更多边界见[调用存活判断](docs/architecture/agent-call-liveness.md)和[交付证据](docs/architecture/evidence-first-delivery.md)。

<details>
<summary><strong>数据和成品保存在什么地方？</strong></summary>

目标工程中的 `.workflow-orchestrator/` 用于保存项目运行记录；`workflow-output/<项目名>/` 存放可交付内容。按运行阶段，可能看到：

- **任务交付**：各节点成功发布的版本。
- **恢复草稿**：中断或失败后保留的待验收文件，不能直接当正式交付。
- **集成成品**：经审批、合并后的版本，例如 `V1/`。

历史项目可能沿用早期路径。删除运行前请阅读清理预览，确认是否还需要保留产物和本机会话。Git worktree 用于隔离不同改动，不是操作系统安全沙箱。

</details>

## 开发与打包

| 入口 | 实现 |
| --- | --- |
| [桌面壳](apps/desktop/) · [前端](packages/web/) | Electron、React、Vite 与 React Flow；桌面和浏览器共用主要工作流界面 |
| [本地服务](packages/server/) | Fastify 接收操作，SSE 推送公开事件；管理 Git 工作树、运行日志与交付 |
| [任务规划](packages/planner/) · [调度核心](packages/core/) | 校验任务图，按依赖和状态推进，处理审查、暂停与人工审批 |
| [集成测试](tests/) · [桌面验收](scripts/verify-desktop-design.mjs) | 跨包回归、隔离页面与窗口交互检查 |

```bash
pnpm build
pnpm typecheck
pnpm test
```

`pnpm dev` 同时启动前后端；`pnpm dev:web` 和 `pnpm dev:server` 可分开调试。只跑跨包测试用 `pnpm test:e2e`。构建依赖包后再进行类型检查，和[仓库 CI](.github/workflows/ci.yml)的顺序一致。

<details>
<summary><strong>Windows / macOS 桌面运行和打包</strong></summary>

在完成依赖安装与 `pnpm build` 后，运行 `pnpm desktop` 启动桌面开发版。运行 `pnpm desktop:make` 在 `apps/desktop/out/` 生成当前系统的本地包，首次可能需要联网下载 Electron。

Windows 更新安装目录前先退出应用。[同步脚本](scripts/sync-desktop.ps1)要求目标是仓库外的 `WorkflowOrchestrator-win32-x64` 目录；使用前先检查其备份和替换策略。

macOS 请用目标架构的 Node.js。遇到依赖通过 SSH 下载却没有 GitHub SSH 密钥时，可为这一次安装改用 HTTPS：

```sh
GIT_CONFIG_COUNT=1 \
GIT_CONFIG_KEY_0=url.https://github.com/.insteadOf \
GIT_CONFIG_VALUE_0=git@github.com: \
pnpm install --frozen-lockfile
```

本地测试包不等于已签名、公证的发行版。向其他 Mac 分发前还需处理 Apple 签名与公证。

</details>

### 继续了解

[第二组设计文档](docs/design/第二组设计文档.md) · [需求确认过程](docs/requirements/第二组-软件工程项目需求确认工作流.md) · [调度策略](docs/architecture/dispatch-and-comparison.md) · [桌面设计系统](docs/architecture/desktop-design-system.md) · [中文提交记录](docs/COMMIT_HISTORY_ZH.md)

协作请从 `feat/`、`fix/` 或 `docs/` 工作分支提交。说明改动解决的问题、复现步骤与测试结果。不要提交密钥、真实运行数据、工作树或构建产物。

<details>
<summary>设计参考与致谢</summary>

规格访谈参考 [grill-me](https://github.com/mattpocock/skills/blob/main/skills/productivity/grill-me/SKILL.md) 和 [grilling](https://github.com/mattpocock/skills/blob/main/skills/productivity/grilling/SKILL.md)。会议的独立评审、分歧处理和证据组织分别参考 [Agora](https://github.com/xbiba/agora)、[Consensus](https://github.com/hherb/consensus)、[Critical Debater](https://github.com/xwxga/critical-debater)。画布和依赖规则参考 [dsh Visual Workflow](https://github.com/GZX2211/dsh-Visual-Workflow) 和 [Argo Workflows](https://argo-workflows.readthedocs.io/en/latest/enhanced-depends-logic/)。

</details>
