# 编排器权限与端到端验收

本机单进程架构能完成从需求到本地交付的主链路。以服务端事件、独立工作区的提交和实际文件判定进度。模型说“已完成”不能触发签收。

## 谁能做什么

| 阶段 | 主编排器与服务端 | 必须保留的边界 |
| --- | --- | --- |
| 规划 | 拆解需求、检查任务图、通知草案就绪 | 未冻结的草案不能派发 |
| 执行 | 监听节点与进程事件，按依赖、并发限制和文件占用派发。可改图、挂起、释放、向支持在途指令的客户端发消息 | 已锁定的任务、冲突写入和越权扩大节点范围不能直接改。受监督运行的用户指令交给编排器 |
| 故障 | 主编排器通过宿主工具检查和编辑项目文本，服务核对现场，安排一次有记录的救援重跑 | 不能丢弃未发布产物、跳过审查或把人工驳回当通过。重跑使用固定基线，只带入命中分工的补丁 |
| 审查 | 核对独立审查工作区的分支、上游树及工作区状态，偏离即拒绝裁决 | Git 检查能发现残留改动及改树提交，不能证明进程从未短暂写入、访问其他目录或改动忽略文件 |
| 交付 | 集成已发布提交，导出本地目录和 ZIP。下载可绑定 revision，签收前核对已记录文件与归档 | 人工签收、批准新范围和续版仍由用户决定。无摘要的旧归档不会被当成已通过摘要验证 |

主编排器拥有项目内最高的自动调度权限。OpenCode 的原生通道只允许受限检查，写入经宿主的 `project.edit_file` 完成。已有目标须是单链接 UTF-8 常规文件，最大 16 MiB，替换内容需唯一匹配。受保护路径、符号链接、并发占用、停机、暂停、等待签收和已完成状态均受检查。执行角色使用独立 Git worktree 和会话，默认仍以同一本机账户运行。不要将这套机制用于互不信任的租户。

## 监控与排障

`GET /api/runs/:id/supervisor` 的 `oversight` 提供阶段、暂停和完成标志、占用中的节点、失败节点、未决审批、监督回合及集成版本。活动节点包含工作区准备与发布阶段。判断两个 CLI 是否真的并行，还应核对两段 `node.started` 到 `node.completed` 的交集和会话。项目编辑显示 `host-checked` 代表可提出请求，每次写入仍需重新校验。集成信息中的 `archiveRecorded` 仅说明有归档凭据。

1. 监控回执覆盖规划、发布、审查、审批、合并、归档与签收。完整事件在项目日志中，可用请求编号关联工具和决策。事件触发诊断，无需为每条进度调用模型。
2. 故障定位按 `node.failed`、工具回执、`supervisor.command`、第二次 `node.started`、`node.published` 逐项核对。原生工具的读操作与宿主的写操作分别记录。
3. 核对合并提交、交付版本和 ZIP 摘要。签收及下载会重新读取有凭据的 ZIP，增加一次顺序读取。目录检查验证可见清单中的文件存在与大小，大项目最多列出 100 项。整包摘要覆盖 ZIP，不证明本地目录逐字节相同。
4. 当前进程内待应用的重跑补丁不跨进程持久化。若写入后、重跑准备前异常退出，先核对项目文件、分支与回执。不要根据一条写入回执判定重跑已经成功。

## 可重复验证

在仓库根目录先执行 `corepack pnpm -r build`。以下命令会调用本机已登录的 OpenCode，消耗模型额度。把最后一个参数替换为实际可用的模型 ID。每次创建独立临时仓库，脚本仅在该仓库内扮演草案批准人、验收人和签收人。不会自动执行生成项目的启动脚本。

```powershell
node --import tsx packages/server/scripts/verify-live-supervision.mjs --live plan opencode-go/deepseek-v4.1-flash
node --import tsx packages/server/scripts/verify-live-supervision.mjs --live repair opencode-go/deepseek-v4.1-flash
node --import tsx packages/server/scripts/verify-live-supervision.mjs --live parallel opencode-go/deepseek-v4.1-flash
```

| 实测场景 | 验收方式 |
| --- | --- |
| 从需求生成离线计数器 | 真实规划、交叉检查、实现和审查。比对集成提交、本地 HTML、ZIP 和交接清单。页面行为需独立运行验证 |
| 固定任务图的配置错误 | 植入端口 8088，首次执行不产出凭证。查到 PM 的编辑和重跑收据后，核对集成的配置及凭证均为 8080 |
| 双节点并行 | 检查两条独立提交各自只修改指定文件，两个执行会话与审查会话互异，角色消息旁路返回 409，联合交付两份文件 |

每条链路检查重启后的交付及下载字节。通过时在打印的临时目录保存 `proof.json` 和 `result.zip`。失败时保留临时项目用于定位。不要公开整个项目日志，其中可能包含模型输出和本机路径。会议移交、驳回返工、取消、重启与版本迭代另有集成测试，见 `pm-meeting-continuity.test.ts` 与 `complex-version-lifecycle.test.ts`。

## 对照依据

- [Argo Workflows 的产物交接](https://argo-workflows.readthedocs.io/en/latest/walk-through/artifacts/)将上下游输入输出显式关联。本项目把节点发布提交与重跑补丁范围分开核验。
- [GitHub Actions 的下载摘要校验](https://docs.github.com/en/actions/how-tos/writing-workflows/choosing-what-your-workflow-does/storing-and-sharing-data-from-a-workflow#validating-artifacts)提供归档校验的参照。本项目对不匹配的有凭据归档拒绝下载和签收。
- [LangGraph 持久化](https://docs.langchain.com/oss/python/langgraph/persistence)提供检查点与恢复的对照。本项目验证了已交付状态的日志重放，仍有进程内补丁交接窗口。
- [Temporal 的失败处理](https://docs.temporal.io/develop/python/failure-detection)区分超时和重试。这里按客户端配置限定监督回合，重跑次数由独立的救援记录约束。
