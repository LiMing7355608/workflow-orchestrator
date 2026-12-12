# 调用观测与草案确认

## 从等待到实际发出

- 「等待模型名额」来自 ModelPool 的排队状态。还没进入适配器、就被取消的请求不属于模型调用，不能增加 Token 上报覆盖率的分母。
- 进入执行适配器后才开始记录调用。这是本机发起尝试的证据，不是远端服务器已接收或开始推理的证明。模型、节点与交付各有自己的结果。
- 断线和重启恢复时优先按已有调用记录核对。沿既有发布检查点继续保存或验证文件，不产生新模型调用，不能改写此前的模型结果。旧运行如果没有足以确认的调用证据，不根据交付结果补造。
- Token 仍只统计实际回报量；没有回报不解释为零，本次不做费用估算。

## HTTP 协议结束

OpenAI Chat Completions 的明确正常结果是 `stop`；部分兼容流只提供 `[DONE]`，保持兼容，但不能覆盖已收到的异常原因。Anthropic 流需要 `end_turn` 或 `stop_sequence` 及 `message_stop`。非流式响应要有协议上的正常结束原因。截断、工具请求、拒绝/过滤、暂停、未知原因不是完成，不自动续接或执行工具。可见的部分正文和已回报用量可以保留，不作为通过依据。

## 草案核对的范围

核对记录绑定实际送给 Agent 的 JSON 快照 SHA-256，以及纳入、遗漏的节点 ID。省略整项时显示「部分核对 n/N」，可展开遗漏任务；仅节录说明时明确标明节录。模型返回的反馈不得绑到未送入的节点。草案原文不会因检查预算而改写，用户仍须人工确认才能派发。这一版不自动分批加付费调用。

## 复查

- `pnpm --filter @orchestrator/server exec vitest run test/agent-admission.test.ts test/model-providers.test.ts test/plan-review-coverage.test.ts`
- `node scripts/verify-desktop-design.mjs <独立Windows候选.exe> <截图目录> after`
