# 后端主链路审计与验收

本次从「收集需求、拆解与交叉核对、预览与批准、调度和 Agent 回传、核验以及交付」逐段审计。保留本机单进程架构，不引入外部编排服务，不执行用户项目中的脚本作为验收依据。

| 环节 | 审计发现 | 本次收敛 |
| --- | --- | --- |
| 方案收集与预览 | 只比对草案版本 ID 会把修改过但未重新预览的内容拿去冻结；覆盖旧草案后若日志写入失败，当前预览也会失联。 | 先持久化独立草案文件，再登记版本及内容 SHA-256。预览、重查和批准共用同一读取路径；下载已冻结草案时按冻结记录找回当时的版本。留有旧格式回退，仅限没有摘要的旧记录且版本匹配。 |
| Agent 拆解 | 重复依赖、没有实施节点的严格交付图、明确不具备工具的实施 Agent 可能产生不可执行计划。 | 在生成、变更和冻结的结构检查中拦截。交叉核对可见执行者和交付声明；一个超长节点不能把后续节点挤出核对。 |
| 工作流调度 | 单独停止节点后，迟到回执或尚未准入的调用可能与调度产生竞争；执行端意外抛错时，租约和运行事实可能不一致。 | 把停止与重新派发分开；被停止的工作不会凭迟到成功继续推进。异常落入节点失败事实；有明确的再次推进才能继续。 |
| Agent 回传 | 终态之后同批通知可能污染最终回传；Claude SDK 已上报的部分调用用量没有进入统一口径。 | 固定 Codex 终态边界；以 Claude 可归属的本次主循环用量为准，不补造续跑累计值、不估算缺失字段。 |
| 事件流 | 通知携带完整的原始事实，扩大重复转发；超出回放容量的单帧仍可进入实时发送队列。 | 实时通知仅保留路由所需字段及已有公开工具证据。超限以有游标的重置通知替代；断线后有限回放，超窗或重启则读持久状态。慢连接按即将加入的完整字节数限制队列。 |
| 核验与交付 | 交付库、依赖放行、运行状态、交接摘要曾用不同的通过条件，有提交和通过摘要不等于冻结规则有证据。 | 共用证据判据，核对固定提交、交付版本、清单与冻结规则。没有足够明细的旧记录不推断通过，可打开查阅而不改写历史日志。 |

## 一手依据与适用边界

- [LangGraph Persistence](https://docs.langchain.com/oss/python/langgraph/persistence) 与 [Temporal Workflow Execution](https://docs.temporal.io/workflow-execution)：以持久记录恢复，而非根据进程是否还活着推断执行成功。这里借鉴检查点、显式续跑和副作用归属，不宣称等价于它们的分布式保证。
- [WHATWG Server-Sent Events](https://html.spec.whatwg.org/multipage/server-sent-events.html)：浏览器重连携带 Last-Event-ID。Workbench 的 SSE 游标是进程内投递位置，不是全局持久消息编号。持久快照和只读 API 是跨重启恢复的依据。
- [GitHub Required Status Checks](https://docs.github.com/en/pull-requests/how-tos/merge-and-close-pull-requests/troubleshooting-required-status-checks) 与 [git cat-file](https://git-scm.com/docs/git-cat-file.html)：按精确提交判断证据；读固定对象，不把工作目录、别的版本或旧摘要当作当前验收。
- [Codex App Server](https://developers.openai.com/siwc/token-sharing-open-source/codex-app-server) 与 [Claude Agent SDK 使用指南](https://platform.claude.com/cookbook/claude-agent-sdk-04-migrating-from-openai-agents-sdk)：只纳入有明确协议边界的终态和用量，不读取内部思考。公共事件格式与日志事实分层。

## 验证口径

先重建 core、planner、server 再跑回归，避免服务器读到旧的工作区构建。端到端使用临时 Git 仓库、Fastify HTTP 入口与受控 Agent 替身；核对草案被拒、更换版本、并发批准、进程退出/重建、提交与验收规则匹配。测试不使用真实账号、真实项目目录或真实供应商模型。未证明任意非幂等外部程序在断电边界做到恰好一次，也不把数据规则通过表示为人工批准。
