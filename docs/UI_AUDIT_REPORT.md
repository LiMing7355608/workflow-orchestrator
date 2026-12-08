# Multi-Agent 平台 UI 审计报告

基线为 GitHub `b29067c`（PR #13 已合入）及本机同版本日常可执行文件。2026-12-08 在 Electron Chromium 中启动基线，以隔离数据目录创建课表演示会议。检查工作台、新建运行、配置表单、三栏讨论、两版方案区、编排图、会议与运行记录。使用 1500、860、520、375 像素视口。正常回放截图用于对照页面，真实故障以用户提供的截图、原会议日志和安装版实现交叉核对。

## 审计矩阵

| 维度 | 当前实现 | 发现的问题及影响 | 等级 | 整改与验证 | 代码位置 |
| --- | --- | --- | --- | --- | --- |
| A 视觉层级 | React、Tailwind、Lucide，工位和会议共用 PageHeading，消息使用 Markdown | 主持判断直接渲染为整段，长复核与短通知使用同样版式。难找结论和待答项 | P1 | 主持结论、行动项和待答题分层。Markdown 保留列表、分段和原文。用长中文、表格、代码块回归 | `packages/web/src/pages/MeetingsPage.tsx`；`components/ui/MarkdownDocument.tsx`；`styles.css` |
| B 导航与信息架构 | BrowserRouter，侧栏五项，方案嵌在会议页，接口嵌在 Agent 标签页 | 找交付和接口需先记页面。375px 时五个导航的可见文字全为空，键盘与触屏识别依赖图标 | P1 | 分出可直达的方案中心和模型设置。会议、运行历史沿用原路由，窄窗口仍显示入口标签，验证导航返回 | `packages/web/src/app/App.tsx`；`components/layout/Sidebar.tsx`；`Topbar.tsx` |
| C 组件与令牌 | Button、Badge、Card、WorkspaceTabs 和原生确认框已复用。全局 CSS 含部分 @theme 和独立表单样式 | 控件高度、禁用指示、滚动面和空状态各页各自定义，错误信息在密集内容中不突出 | P2 | 统一输入、状态、搜索、菜单、提示和空态，补齐文字、间距、边框、动效和浮层令牌。原生键盘交互继续复用 | `packages/web/src/styles.css`；`components/ui`；`components/agents/ModelProviderPanel.tsx` |
| D 表单与模型 | 支持实时模型目录、模型档位、调用次数及会话分钟数，HTTP 接口只用 SSE | 界面可列出模型，却没有真正验证指定协议和模型的回复。Web API 每请求硬限 180 秒且错误原因模糊 | P1 | 通过可选超时、输出 Token 上限、串流方式和短回复检查诊断。金额不作为控制项，因当前跨供应商无统一精确计价 | `packages/web/src/components/agents/ModelProviderPanel.tsx`；`components/meetings/MeetingEditor.tsx`；`packages/server/src/model-providers.ts` |
| E Agent 状态 | 来自实际活动区间、阶段、ReasoningReceipt 和 SSE 刷新 | 同一个点覆盖独立发言、复核、等待。格式失败与上游请求失败同称“调用失败”，处理方式难判断 | P1 | 由实际阶段映射角色状态，显示原因和恢复方式。不同失败原因分别断言，历史数据兼容 | `packages/web/src/components/meetings/MeetingWorkspacePanels.tsx`；`meeting-timeline.ts`；`packages/server/src/text-turn.ts` |
| F 会议与裁决 | 三栏、发言过滤、暂停、打断、复核票、引用和最终方案均已存在 | 主持询问混在长文，继续讨论可以绕过未答项。非 OpenCode 成员收到回复后格式不符直接失败，核心轮次有漏票风险 | P0 | 主持结构化拆题，人工裁决置于会议标签，推荐可编辑，提交后作为下一轮证据。增加安全的格式纠正及可恢复中断回归 | `packages/server/src/meetings.ts`；`meeting-review.ts`；`packages/web/src/pages/MeetingsPage.tsx` |
| G 动画 | 节点和运行连线有动态反馈，已有 reduced-motion 规则 | 编排画布仍有大背景渐变和重复扫光，注意力偏离状态 | P2 | 以纯色层和状态文字为主，保留运行中的低幅虚线；核验低动效首选项 | `packages/web/src/styles.css`；`components/monitor/monitor.css` |
| H 响应式与无障碍 | 会议 3→2→1 列，按钮可见焦点，标签支持方向键，原生删除弹窗 | 长文卡、窄屏列表、焦点与移动导航仍需分级。部分表单标签与控件未关联 | P1 | 375/520/860/1500 像素，检查零页面横溢出、区域滚动、标签键盘、表单名称、弹窗 Escape 与焦点归位 | `packages/web/src/components/ui/Workspace.tsx`；`Field.tsx`；`components/layout/AppShell.tsx`；`styles.css` |

矩阵代码位置的省略路径均相对 `packages/web/src/` 或同行完整路径所在包。整改前后截图见 [视觉验收报告](UI_ACCEPTANCE_REPORT.md)。

## 故障复核

- 成员格式失败。12:38:46 的本机记录确认“后端与数据合规负责人”调用结束，会议收到内容却找不到合法的 `text` 字段。旧版只允许持有原生会话 ID 的 OpenCode 纠正 JSON。
- 端砚接入。已保存的 OpenAI Chat Completions、`https://discovery-api.intern-ai.org.cn/v1` 和模型 `deepseek-v4.1-flash-1017` 与当次请求一致。第二轮复核于 180 秒超时，另一逻辑轮次包含较长调用并记录超时。截图约 76.238 秒的请求按模型、开始时间和时长对应本地 12:48:37.660–12:49:53.989，**本地已保存复核**，旧接口读到 `[DONE]` 便主动取消响应体。服务商没有可供回查的同一请求 ID，提前断开是吻合代码路径的解释。之后同轮另外三条复核为中断，不能据此归因到端砚。 [端砚官方接入](https://discovery.intern-ai.org.cn/token-plan/home?dockey=07-agent-tools.md)

## 分级与评分方法

P0 为核心流程受阻，P1 为主要流程明显受损，P2 为可操作但视觉或交互质量下降，P3 为细节问题。仓库没有既定评分权重。按本任务的整改优先级和业务风险采用 A 12%、B 10%、C 13%、D 15%、E 10%、F 20%、G 5%、H 15%。各维度从 0 到 100 评分并加权，P0 单独作为验收门槛。
