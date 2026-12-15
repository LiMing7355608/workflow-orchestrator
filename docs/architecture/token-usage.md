# 运行级 Token 用量

入口：打开一条运行 → **Agent 监控 → 上下文洞察 / Token 用量明细**。这里统计当前运行，不是全局会话 dashboard。总览只合计能确认总量的调用，并展示覆盖数；输入、输出的比例仅在两者覆盖全部已跟踪调用时呈现。缓存和推理是独立明细，不能与总量重复相加。布局参考 [dsh-context](https://github.com/bowenliang123/dsh-context)，不沿用字符推算或成本估算。明细记录 Agent、节点、执行轮次、模型（缺少回报时只注明配置值）、输入／输出／缓存／推理和总量。标为「—」的字段没有证据，不是数字零。此功能不估价、不接账单，也不会自动停止工作流。

## 数据路径与计数边界

- OpenCode：适配器读取有稳定 part ID 的 `step_finish`。同一个 ID 重发不是第二次消费。如果步骤无法可靠识别，不用其他步骤凑完整总量。
- Claude Agent SDK：仅记新会话首个顶层 `result.usage` 的主循环，不累加中间消息、子 Agent 或会话累计值。完整输入为未缓存输入加缓存读、写；缓存字段缺失则不推导输入与总量。续跑不计入本次用量，崩溃错误的全零回报也留空；失败时非零回报可能是部分数据。口径见 [Claude Agent SDK](https://code.claude.com/docs/en/agent-sdk/cost-tracking) 和 [提示缓存](https://platform.claude.com/docs/en/build-with-claude/prompt-caching)。
- CodeBuddy：读取 CLI 最终结果的 `usage`，同一进程的累计回报只计一次。缺少总量时保留它确实报告的拆分字段。
- Gemini CLI：只读取终态 `result.stats` 的汇总数字，缓存是拆分项，不与总量相加；只有一个实际回报模型时显示该名称。没有总量就留空，不从输入／输出倒推。字段见 [Gemini CLI 官方实现](https://github.com/google-gemini/gemini-cli/blob/main/packages/core/src/output/stream-json-formatter.ts)。
- DeepSeek Harness SDK：记录已提交的 assistant step 结构化计数，按 step 去重；总量没有明确回报则留空。ACP 的上下文占用表示当前窗口大小，不能汇进逐调用用量。
- 网页 API：读取 OpenAI 兼容或 Anthropic 格式的响应。流式累计字段按最新快照合并，不相加；对 OpenAI 官方端点请求携带用量，第三方兼容端点保留原请求形态，统计其主动返回的字段。无流式用量回报时可在服务支持的情况下关闭流式再试。不同协议的缓存及推理字段不重复计入总量。
- 每次实际执行分配新的调用 ID，开始与结算按同一 ID 写入已有运行事件日志，重读日志或网络重连是覆盖记录，重试则是另一条记录。生硬崩溃后只保留尚未结算的记录，不猜测未收到的 Token。
- 目前仅运行内的调用进入此面板。独立会议和设计规格访谈尚未纳入；其他客户端与老版本历史没有结构化用量就不追补。运行概览中的快捷摘要最多带回 200 条；详情通过分页接口读取，默认每页 50 条、上限 100 条。详情小计按当前筛选条件下所有匹配记录计算，不只统计当前页。

## 可重复检查

`pnpm --filter @orchestrator/server exec vitest run test/token-usage.test.ts test/model-providers.test.ts test/spawn-public.test.ts test/resume.test.ts test/native-streaming.test.ts`

`pnpm --filter @orchestrator/web test`

测试使用隔离事件或本地回环接口，不需要密钥或真实付费账号。校验指标为正确归属、同一调用不重复、独立重试、真实零与缺报的区别、重新加载后数据一致。
