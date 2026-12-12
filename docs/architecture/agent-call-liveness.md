# Agent 调用、进展和交付的判定

三者是不同事实，不能共用一个成功标记：

1. **调用是否仍在运行**：本地 CLI 的子进程是否退出、是否超时或被取消。有进程不代表模型还在推进。
2. **有没有可见的任务进展**：优先使用 Agent 已公开的结构化正文、工具事件和终结信号。没有新信号只说明暂未观测到进展，不推断模型思考内容。
3. **交付是否有效**：对本轮产物实际执行结构校验。PM 写出有效任务图只能进入核对，不能当成审查、人工确认或最终交付。

对标：

- [Orca：Agent 状态接入](https://github.com/stablyai/orca/blob/main/src/main/agent-hooks/README.md)。Agent hooks 优先；支持的 Agent 可用终端的 OSC 7501 状态作为补充。CodeBuddy 在其表中使用 hooks，不靠终端标题判完成。
- [T3 Code：Orchestration V2](https://github.com/pingdotgg/t3code/blob/main/docs/orchestration-v2/README.md)。会话状态可以先回到 idle；以 provider 的轮次终结事件为准，不把 idle 当作轮次完成。
- [Temporal：活动失败检测](https://docs.temporal.io/encyclopedia/detecting-activity-failures)。有无进展的等待预算与整个活动的执行上限分别控制。

本项目 headless CodeBuddy 读取自己启动的子进程及流式 JSON。工具输入、私有思考、空行和心跳不作为有用的进展。使用现有调用日志展示公开输出及最近活动，无需安装终端 hook，也不扫描其他进程。CLI 失败但已写出有效任务图时，继续核对并保留原始调用结论；无产物或校验失败才需要重拆。

CodeBuddy PM 当前保留 300 秒无有效进展时限。看到结构化公开正文或明确工具生命周期时，可以使用额外的 60 秒，总上限 360 秒；不按心跳延长。其余内置 CLI 按各自协议结算，使用同一套界面判定，但不共用这些时限。Gemini 服务提示和 OpenCode 未知工具状态不作任务进展。仅提供最终结果的工具，不伪造实时进展。

草案交叉核对是独立调用，不等于 PM 拆解成功、节点通过或最终交付。支持识别公开进展的 JSONL CLI 使用最多 180 秒的公开进展等待预算；可确认的公开回复或工具生命周期允许在 240 秒硬上限内继续。个别客户端设置更短的调用时限仍优先。只有 session ID、工具挂起、私有思考、Token 用量或心跳不延长等待；只有通过结构校验的核对结论才标为核对完成。超时会记录等待超时或总时限，草案保持待人工核对；不自动重跑或替换模型。
