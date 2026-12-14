# Workflow Orchestrator

![Lop 核对巡点 App 的交付：同一张照片上传两次，服务端只保留一份附件。](docs/showcase/lop.svg)

**在本机把一个需求拆成能并行开发、能逐项验收的任务。** 在 Workflow Orchestrator 里，你和不同角色先约定验收标准，再让编程 Agent 分头实现。点开任务卡，看它在等谁、改了哪些文件、验证的是哪一版。

[快速开始](#快速开始) · [跟做巡点](#跟做巡点) · [接入模型](#接入模型) · [排查中断](#排查中断) · [开发与打包](#开发与打包)

## 一张照片传了两次，交班时应该看到几份？

巡检员走进地下机房，发现水管渗漏。他拍照、填单，按下提交，手机却断了网。回到地面，他又按了一次。**如果第一次上传已经成功，丢的只是回执呢？**

![巡点故事板：在地下二层给 SIM-07 记录渗漏，离线保存后排队，联网再核对回执。](docs/showcase/field.svg)

界面要告诉他照片还在不在，队列要记住这是同一次操作，服务端要认出重复请求。三个模块各自测试通过，拼在一起仍可能多出一张照片。这正是值得让多个 Agent 分工、再交叉审查的地方。

> **「巡点」是虚构的离线巡检 App 案例。** 手绘图展示预期行为，不是已交付产品的运行截图。你可以[复制完整需求与五个验收场景](docs/showcase/inspection-app-brief.md)，用合成数据和模拟接口尝试拆解。

## 快速开始

![安装依赖后，运行 pnpm demo，打开本机 5173 端口，点左侧栏底部的 Lop 看操作手册。](docs/showcase/start.svg)

准备 **Node.js 20+、Git、pnpm 10.15.0**。使用 Git 2.38 或更新版本更方便。已有源码可以跳过前两行；以下命令针对当前版本；如果正在预览功能分支，克隆后请先切换到对应分支。没有 pnpm 时，可先用已安装的 Corepack 执行 `corepack enable`，或自行安装对应版本的 pnpm。

```bash
git clone https://github.com/LiMing7355608/workflow-orchestrator.git
cd workflow-orchestrator
pnpm install --frozen-lockfile
pnpm demo
```

打开 [http://127.0.0.1:5173](http://127.0.0.1:5173)。首次启动需要构建，前端占用 `5173`，后端占用 `3000`。如果端口已占用，请先关闭相应实例。

- **先逛一圈**：演示使用模拟执行器，无需模型密钥。点左侧栏底部、组名旁的 Lop →「操作手册」，先看怎样发起运行。演示不会自动生成「巡点」App。
- **准备接真实 Agent**：按 `Ctrl+C` 结束演示，按照[接入模型](#接入模型)准备客户端，再用 `pnpm local` 启动。真实请求可能计费，首次试运行建议选空目录。

> **目录要自己选。** 演示和真实模式的服务日志分别使用 `data/demo` 和 `data/local` 下的目录；它们不是默认交付目录。新建运行需要指定目标工程，除非启动环境已预设 `AGENT_TARGET_DIR`。请使用你有权限修改的目录；非 Git 工程可能会被初始化为 Git 仓库。

## 跟做巡点

![产品与工程先约定：保存到手机不代表服务器已收到照片，只有回执匹配本次操作才显示已同步。](docs/showcase/decision.svg)

### 1 · 先商量：什么时候能说「已同步」？

在「新建运行」里选「直接使用规格」，粘贴[演示需求](docs/showcase/inspection-app-brief.md#可复制需求)。如果还没想好边界，可以先做规格访谈，或到「会议协作」让产品和工程角色分别给出判断：

- **产品**：换班的人看见「已同步」，就会以为后台已经收到照片。
- **工程**：写入本地只能说「已保存到本机」。发出请求后仍要等回执。
- **裁决**：只有拿到与这次操作对应的附件 ID 和回执，才能显示「已同步」。

这些是示范发言。实际讨论时，打开「查看依据」核对发言和材料，再写下裁决。议题背景只能说明当初想做什么，不能证明功能已实现。

### 2 · 一份契约，三条并行任务

![任务图示意：确定接口后并行实现现场端、草稿队列与模拟接口，汇合后联调、独立复验，再由人决定是否发布。](docs/showcase/parallel.svg)

[查看任务图 JSON](docs/showcase/inspection-app-dag.json)（结构示例，不是界面一键导入文件）。

确认 PM 草案前，先看三张任务卡能否各自开工。比如接口约定用 `OP-07` 标识一次上传操作，重试时沿用它。设备编号 `SIM-07` 不能替代操作 ID，否则下次巡检的新照片也可能被当成重复请求。

| 任务 | 交付内容 | 谁来检查边界 |
| --- | --- | --- |
| T1 · 状态契约 | 同步状态、操作 ID、版本和错误响应 | 人工确认范围后冻结接口 |
| T2 · 现场端 | 离线编辑、状态文案与冲突处理入口 | 队列负责人核对每次状态切换 |
| T3 · 草稿与队列 | 重启恢复、附件排队、操作 ID 持久化 | 接口负责人核对重试请求 |
| T4 · 模拟接口 | 去重、回执、版本冲突和会话失效 | 现场端负责人检查异常提示 |

T2、T3、T4 各写自己的文件和测试，共用契约只由一人维护。三条线汇合后，T5 串联回放，T6 由独立审查员复验，T7 交给人决定是否发布。确认草案后才派发实现任务，实际拆解可能与示意图不同。

### 3 · 看见谁在忙，也看见谁在等

如果现场端已完成，联调却一直没动，先在「编排图」里检查上游的队列和模拟接口。双击节点查看详情，从「Agent 监控」定位调用时间轴，再去事件流查异常。Token 只汇总已上报的值，缺失不按零算。

| 你想知道 | 打开这里 | 优先核对 |
| --- | --- | --- |
| 为什么任务没动？ | 任务拆解 → 队列 | 上游依赖、写入冲突、并发名额 |
| 这一轮改了什么？ | 节点详情 → 交付版本 | 发布提交、差异、之前的尝试 |
| 不记得交付在哪一次运行？ | 左栏 → 交付档案 | 按任务或提交定位当前已发布版本；过期或未核验的凭证不算通过 |
| 想让审查员再看一次？ | 角色对话 / 交付审查 | 说明具体版本、问题与预期结果；确认交接不等于已经修复 |
| 哪些事在等我？ | 全局待处理 | 草案、会议裁决、审批与验收问题 |

**看懂左侧栏底部的 Lop。** 它歪着头时，可能有件事在等你拍板。比如现场端已经开工，另一条任务却需要你确认接口。点开 Lop 看待办，别只盯着整次运行的「运行中」。

![Lop 动作示意：待机眨眼，运行扫视，待办歪头，失败探身，完成点头。](docs/showcase/expressions.svg)

遇到调用失败，点对应提醒进入那次运行的事件流；如果不熟悉操作，从同一个面板打开手册。动作只作提示，具体原因看记录。气泡不展示原始日志，编辑时不打扰，开启「减少动态效果」仍可看文字。Lop 不会代你审批、重跑或调用模型。

### 4 · 故意丢掉第一份回执

![时序示意：模拟接口已收到附件，首份回执丢失；用原操作 ID 重试，返回同一个附件 ID。人工验收仍需单独完成。](docs/showcase/acceptance.svg)

让模拟接口写入后丢掉响应。此时页面不应显示成功。再用相同操作 ID 补传，核对请求记录、附件表和界面：**两次请求，一份附件，同一个附件 ID。**

| 验收场景 | 复验时要看到什么 |
| --- | --- |
| 断网保存后重启 | 字段和示意图仍可编辑，状态为「已保存到本机」 |
| 恢复网络后补传 | 回执到达前保持待同步，之后可查附件 ID |
| 首份回执丢失 | 重试不新增附件，返回原附件 ID |
| 离线编辑版本 3，远端已到版本 4 | 不覆盖远端，保留草稿并提示冲突 |
| 模拟会话失效 | 队列保留，不误报成功，重新授权后才补传 |

这是给巡点原型的验收清单，不是工作台内置的五项测试。请把测试步骤、实际结果和候选提交一起交给审查员。**服务端回执说明它收到了附件，人工验收才决定这版 App 能否交付。**

**附件数等于 1，就能交付吗？** 还不能。假设首次上传成功，第二次请求却返回了错误，附件数仍然是 1。复验时还得比对两次操作的附件 ID，确认手机收到了回执、队列停止重试。

真实运行中，如果已冻结 JSON 验收规则，可以在「任务拆解」的「验收用例总览」里逐项查证：

- **未分配 / 归属不明**：先查哪张任务卡声明了对应文件。没有节点负责，或多张卡声明了同一路径，都要先理清分工。
- **凭证已过期**：提交或产物变了，重新核验当前版本。
- **本版通过**：这条数据规则通过了。断网、重启、补传等行为仍要单独测试。

审查和审批要对应当前发布的 Git 提交。改动后要复核新版本，不能拿旧截图给新版本当证明。运行结束后，从「查看交付」检查产物；严格交付流程要求相应版本的凭据，**不会据此替你把代码推到远端主分支**。

## 接入模型

![两条接入路径：本机 CLI 走客户端，按权限操作工程；网页 API 走模型设置，用于规划、会议和文本审查。](docs/showcase/models.svg)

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

![文件写完却没有收到回执：先查事件和操作回执，只读预览文件、核对提交；有冲突先处理，再决定是否重跑。](docs/showcase/interrupt.svg)

假设负责巡点现场端的 Agent 已经写好 `index.html`，但 CLI 在返回结果前退出了。这里缺的是 **Agent 的执行回执**，不是前面照片上传的回执。两者有一点相同：没收到回复，不能断定事情没做。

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

![先构建、检查类型、执行测试，再用 pnpm desktop:make 给当前系统打包，在 apps/desktop/out/ 查看产物。](docs/showcase/package.svg)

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
