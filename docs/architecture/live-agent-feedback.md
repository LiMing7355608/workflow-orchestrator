# Agent 实时反馈

用户界面里的「实时公开输出」和「完整记录」共用后端事实。前者把收到的新内容直接追加到已有记录，不用每个片段都重新读取运行快照。

| 信号 | 来源 | 展示条件 |
| --- | --- | --- |
| 模型公开输出 | 厂商正式回复或更新 | 保留原始换行，逐段追加 |
| 模型公开摘要 | 例如 Codex App Server 的 `item/reasoning/summaryTextDelta` | 只有上游显式提供才展示；不是模型内部思考 |
| 工具状态 | 显式的工具开始、完成或失败事件 | 同一次真实调用的开始与完成均存在时才能计算耗时；不公开原始入参或命令内容 |
| 进度与异常 | 运行器已确认的状态 | 等待首条公开正文、最近实际活动、错误分别展示；没有新事件不是失败 |

## 传输和恢复

运行 Agent → 标准化事件 → 日志落盘 → SSE → 界面。小批合并保留文字空格；SSE 带进程序号。短暂断线按游标补收；旧进程或超过缓存窗口，丢弃前端临时缓存并重拉持久快照。传输缓存限制为 1024 帧和 4 MiB。快照与流里的同一事实具有相同 ID，避免正常刷新重叠时重复。未检查的历史 `thinking` 不当作公开推理摘要；不重写原日志。

## 如何验证

```powershell
corepack pnpm -r build
corepack pnpm --filter @orchestrator/server exec vitest run test/run-event-replay.test.ts test/run-stop.test.ts
$env:WORKFLOW_TEST_CHROMIUM = "C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"
corepack pnpm --filter @orchestrator/server exec vitest run test/live-monitor-browser.test.ts
```

浏览器用例启动独立的生产 web 资源和真实 HTTP/SSE 服务，以确定性事件验证界面在运行未结束时已有更新，20 次事件到 DOM 的 P95 ≤ 200 ms，且没有因正文追加重新请求运行详情。这个数字不包含模型排队和提供商首字延迟；真实 CLI 的首条事件单独测量。
