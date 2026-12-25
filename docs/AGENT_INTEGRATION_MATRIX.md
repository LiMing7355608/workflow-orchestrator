# 本机客户端接入对照表

[项目首页](../README.md) · [启动与实操](guide/setup.md) · [网页 API 预设与密钥](model-provider-presets.md)

![本机 CLI 可按授权操作工程；网页 API 用于文字协作。](showcase/model-routing-guide.svg)

在「Agent 工作台 → 客户端」查本机程序，在「网页 API」管理远程或本机 HTTP 接口。两边各自配置凭据，最后在「新建运行 → 调整角色与模型」汇合。**本机**指客户端进程从本机启动，不表示模型在本机推理，也不保证离线可用。

### 在桌面端核对 DeepSeek Harness

1. 打开 **Agent 工作台 → 客户端**，找到 **DeepSeek Harness（ACP）**。若显示未安装，先在本机终端确认 `dsh --version` 可用，再点「重新探测」。
2. 启用客户端后，在 **新建运行** 里选好工程和 DeepSeek Harness。模型选择器会按该工程读取 ACP 公布的模型 ID 和所选模型的档位，不发送提示词，也不改变验证状态。遇到读取失败，可在选择器内刷新；同名不同来源的模型不能互换。
3. 需要验证真实模型回复时再点 **测试调用**。这一步会向当前默认模型发送一条短请求，可能计费；客户端回复通过才记为已验证。读到模型目录不代表账号、额度或远端推理已验证。
4. Windows 的 npm 版 DSH 需要系统 Node.js。桌面内置 Electron 可以运行工作台后端，但不能替它加载 DSH 的原生模块。若提示找不到系统 Node.js，确认终端中 `node --version` 可用、其安装目录在 PATH 中，然后完全退出并重新启动工作台。无需复制模型或申请新密钥。

## 18 个内置客户端预设

下表来自[本机预设](../packages/core/src/agents.ts)和[执行器路由](../packages/server/src/runners/routing.ts)，不是厂商实测榜单。「默认」指未保存过开关时的配置，已有设置优先。默认启用的 5 项也要逐一核对安装和登录。

| 客户端 | 查找的命令 | 默认 | 接入路径与核对要点 |
| --- | --- | --- | --- |
| Claude Code | `claude` | 开 | Claude Agent SDK；实际接入走 SDK，不要照着命令模板推断启动参数 |
| DeepSeek Harness（ACP） | `dsh` | 开 | `--profile acp`；目录采用 ACP，不是另一份 DSH SDK 客户端 |
| MiniMax Code（ACP） | `mcode` | 关 | 安装 `@minimax-ai/code`；`mcode acp`，模型使用客户端目录的精确 ID |
| Pi Agent（RPC） | `pi` | 关 | 安装 `@earendil-works/pi-coding-agent`；通过 RPC 读取并复验实际模型及档位；只开放文件工具，不运行 Shell、MCP 或扩展 |
| Codex CLI | `codex` | 开 | App Server 的线程与轮次事件；本路径不是一次性解析 `exec` 文本 |
| OpenCode | `opencode` | 开 | `run` 的 JSON 事件；读取模型时可受目标工作区配置影响 |
| Qoder CLI | `qoder` | 关 | 流式 JSON；会话按运行和节点派生，另见下文 |
| CodeBuddy CLI | `codebuddy` | 开 | 流式 JSON；内部标识为 `workbuddy`，要核对的是 `codebuddy` 命令 |
| Antigravity CLI（ACP） | `agy` | 关 | `agy acp`；工作台对识别到的低于 1.5.0 版本禁用测试按钮 |
| Junie CLI（ACP） | `junie` | 关 | `--acp true`；先在终端登录并检查已有允许列表 |
| Gemini CLI | `gemini` | 关 | 非交互流式 JSON；与 `agy` 是两个条目，不自动迁移账户或设置 |
| Qwen Code | `qwen` | 关 | 通过标准输入提交任务，使用默认审批模式解析流式 JSON |
| Kimi Code（ACP） | `kimi` | 关 | `kimi acp`；与网页 API 的 Kimi 预设分开 |
| GitHub Copilot CLI（ACP） | `copilot` | 关 | `--acp --stdio`；仅发现系统启动占位程序且无版本时仍显示未安装 |
| Kiro CLI（ACP） | `kiro-cli` | 关 | 预设要求 3.9.0+，选择 V3 与不信任工作区配置；这不等于文件系统隔离 |
| Mistral Vibe（ACP） | `vibe-acp` | 关 | 直接启动 `vibe-acp`；先核对该命令及本机已有工具授权 |
| Z Code | `zcode` | 关 | 读取聚合 JSON 结果，不作为逐段流式回复显示 |
| Trae CLI | `trae-cli` | 关 | 开源命令 `trae-cli`，不是 `traecli`；按纯文本取回最终回复 |

**选模型时**，Claude SDK、Codex App Server、ACP、OpenCode、CodeBuddy 和 Pi RPC 各走自己的目录读取路径。并非每个客户端都返回模型列表或思考档位；目录为空不代表订阅失效。可选模型以实际返回值和本地配置为准。

**选权限时**，先看卡片里的「命令、能力与权限」。同名权限档可能映射到不同客户端参数，例如 CodeBuddy 的非默认档可能跳过权限询问。ACP 接到交互授权请求会拒绝或取消，但客户端原有的自动设置、已信任目录和允许列表仍可能生效。前几个任务请使用独立的测试工程和最低必要权限。

## 如何读懂验证结果

| 操作 | 实际检查 | 没有证明的事 |
| --- | --- | --- |
| 重新探测 | 定位可执行文件，尝试读取版本；探测子命令通常以 5 秒为限 | 账号、套餐、具体模型、工程权限 |
| 测试调用 | 真实模式、临时目录、默认模型，要求回复 `WORKFLOW_OK`；调用时限 45 秒，可能计费 | 其他模型能用、能改文件、能跑完整项目 |
| 选择模型与档位 | 读取目录或使用客户端配置；角色选择器的目录可缓存 120 秒 | 任务已分配名额，或厂商一定接受该参数 |
| 执行任务 | 观察实际事件、文件差异、验收结果和对应版本 | 未上报的命令参数、终端全文或模型内部思考过程 |

「已验证」记录对应客户端标识与探测到的版本。版本变化后要重新核对；若一直识别不出版本，不能据此判定程序未换过。测试失败会清除该客户端的成功记录。模拟回放可把预设显示为就绪，但不执行真实客户端测试。

## 重跑、续接和对话是三件事

- **工作流重跑**会重新调度任务。先核对已有产物和回执，尤其是写文件之后发生中断的任务。
- **接回原生会话**还要核对适配器能力。实现或审查节点保留了同一客户端的原生会话标识，且该客户端启用又可用时，Claude Code、OpenCode 才有条件尝试接回；DeepSeek Harness 和 MiniMax Code 还要等 ACP 握手确认；Pi 当前只执行新会话。客户端拒绝或本机状态已丢失时不能保证成功。
- **特殊情况**：内置 Codex 配置走 App Server，但当前预设把执行续跑标记为关闭，不能仅凭底层有 `thread/resume` 就承诺自动续接。Qoder 使用派生会话标识，不等于在历史窗口找到了可确认归属的原生会话。
- **节点或角色问答**是单独一轮交流。停止问答不等于停止正在执行的节点；写给下次执行的备注也不会修改当前调用。

实现依据：[安装探测](../packages/server/src/probe.ts) · [连接测试](../packages/server/src/app.ts) · [模型目录](../packages/server/src/model-routes.ts) · [ACP 权限与握手](../packages/server/src/runners/acp.ts) · [会话解析](../packages/core/src/session.ts) · [窗口可用操作](../packages/server/src/session-controls.ts)

### 预设引用的协议文档

- [MiniMax Code](https://github.com/MiniMax-AI/minimax-code) · [Pi Agent RPC](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/rpc-commands.md) · [ACP 工具调用](https://agentclientprotocol.com/protocol/v1/tool-calls)

- [Antigravity CLI](https://antigravity.google/docs/cli/acp/) · [Junie CLI](https://junie.jetbrains.com/docs/junie-cli-acp.html) · [Mistral Vibe](https://github.com/mistralai/mistral-vibe/blob/main/docs/acp-setup.md)
- [Gemini CLI](https://geminicli.com/docs/cli/headless/) · [Qwen Code](https://qwenlm.github.io/qwen-code-docs/en/users/features/headless/)
- [Kimi Code](https://moonshotai.github.io/kimi-code/en/reference/kimi-acp) · [GitHub Copilot CLI](https://docs.github.com/en/copilot/reference/copilot-cli-reference/acp-server) · [Kiro CLI](https://kiro.dev/docs/cli/reference/cli-commands/)
