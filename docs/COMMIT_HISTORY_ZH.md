# 中文提交记录

这份索引覆盖从 Windows CLI 接入修复（#10）到并行编排图的近期功能迭代。每条说明对应实际 Git 提交；没有独立提交的本地视觉试验不补造历史。已发布的哈希与 PR 引用保留不变。

## 本次与近期迭代

| 提交 | 中文描述 | 具体实现 |
| --- | --- | --- |
| [`698f4e9`](https://github.com/LiMing7355608/workflow-orchestrator/commit/698f4e95f85043713edc5b745ae633398765d94f) | 编排图：串行直连，并行任务独立并排 | 默认按真实依赖分层；一任务一卡，同层并行，真实分叉与汇合。选节点可追直接前置和下游，可切换查看全部依赖；另保留单列任务顺序视图。 |
| [`f61e0f8`](https://github.com/LiMing7355608/workflow-orchestrator/commit/f61e0f8c99d2ddced1f9b51e742d6fbaa7257413) | 规划：明确并行任务的拆分、依赖与汇合 | PM 输出显式前置与各自交付，汇合点只依赖确需消费的结果；不为了编号硬串行，也不省去有直接产物或证据需求的跨层依赖。 |
| [`fb26f73`](https://github.com/LiMing7355608/workflow-orchestrator/commit/fb26f73) | 重试原草案核对，统一调用可观测性 | 原草案可换审查 Agent 或模型单独重试，不重做 PM 拆解或自动派发；改进 CLI 超时判定、会议依据、可选会话清理、单轨监控和 Token 洞察。该提交的分层卡片视图后来被连线画布取代。 |
| [`f64329d`](https://github.com/LiMing7355608/workflow-orchestrator/commit/f64329d) | 优化桌面工作台，支持角色对话断线恢复 | 角色消息使用持久回执、流式正文和同请求去重；服务重启保留已落盘的未完成回复。整理失败定位、模型设置、验收及本地交付界面，补充 Gemini CLI Token 上报。 |
| [`4d3ad99`](https://github.com/LiMing7355608/workflow-orchestrator/commit/4d3ad99) | 将桌面工作台和角色对话恢复合入主分支（#29） | 这是主分支的合入提交，代码树与功能分支原提交 f64329d 相同；不是另做了一套功能。 |
| [`de66bd0`](https://github.com/LiMing7355608/workflow-orchestrator/commit/de66bd0) | 导出交接包，将复验绑定到发布版本（#28） | 交接补齐产物和验证凭证；归档校验和复验结果绑定提交及交付版本；改进编排图连线汇合和验收入口。 |
| [`73a7aa9`](https://github.com/LiMing7355608/workflow-orchestrator/commit/73a7aa9) | 预览已发布工作区，保存重试回执与轮次历史（#27） | 只读预览指定交付版本；按 Agent 能力展示会话控制；保存节点重试回执，查看轮次差异与会话恢复资格。 |
| [`9172880`](https://github.com/LiMing7355608/workflow-orchestrator/commit/9172880) | 增加交付审查、GitHub 检查回派与恢复保护（#26） | 查看交付差异、逐行记录审查意见；把 GitHub 检查关联到本地任务；恢复时避免重复派发或合并。GitHub 回派是历史能力，不代表此版仍保留该界面入口。 |
| [`aec6381`](https://github.com/LiMing7355608/workflow-orchestrator/commit/aec6381) | 升级实时监控，加入证据驱动的交付验收（#25） | 梳理 Agent、任务与交付的监控视图；加入可复用验收用例、字段验证、产物凭证、节点重试预览与交接。 |
| [`f369d86`](https://github.com/LiMing7355608/workflow-orchestrator/commit/f369d86) | 改善桌面监控、直播式反馈和断线恢复（#24） | 区分实时输出与回放，补齐对话和事件显示、角色调用时间线及断线刷新；优化 Windows 启动和导航。 |
| [`488298c`](https://github.com/LiMing7355608/workflow-orchestrator/commit/488298c) | 修复交付重试重复合并与目录误报（#22） | 导出失败后重试复用已有合并提交；项目目录移走时提示目录不可用，真正删除仍返回不存在。 |
| [`8460657`](https://github.com/LiMing7355608/workflow-orchestrator/commit/8460657) | 扩展 Agent 流式观测和模型预设（#23） | 补充多种 CLI、SDK 和网页 API 的公开活动解析；加入服务商接入预设与能力探测，不把私有思考内容当成可展示正文。 |
| [`cadb1c3`](https://github.com/LiMing7355608/workflow-orchestrator/commit/cadb1c3) | 恢复中断任务并交付可运行项目版本（#21） | 补齐中断、重跑、版本迭代、本地产物与运行入口；改进看板、任务详情和 Windows 回归。 |
| [`318f792`](https://github.com/LiMing7355608/workflow-orchestrator/commit/318f792) | 会议失败调用可单独重试并可提前交接（#19、#20） | 单次失败调用可在原会议内重试，不必重开整场；允许结束当前讨论后提前交接执行。 |
| [`10aa8ac`](https://github.com/LiMing7355608/workflow-orchestrator/commit/10aa8ac) | 升级桌面流程、交付检查与可复用模板（#18） | 补齐任务过程反馈、对话和验收，增加工作流模板；会议规格可交给运行，本地交付路径更清楚。 |
| [`19fe483`](https://github.com/LiMing7355608/workflow-orchestrator/commit/19fe483) | 修复会议持久化状态的回归等待（#17） | 测试等待已落盘的状态通知，不用瞬时 UI 或进程状态判断成功。仅测试修复。 |
| [`9154a9c`](https://github.com/LiMing7355608/workflow-orchestrator/commit/9154a9c) | 修复会议规格交接、调用超时与本地产物落盘（#16） | 把会议规格带入任务运行；调整 OpenCode 超时处理，明确新建运行的本地交付目录。 |
| [`85f308f`](https://github.com/LiMing7355608/workflow-orchestrator/commit/85f308f) | 定向收敛会议，交付开发计划并支持思考档位（#15） | 针对未决问题继续收敛；区分交付阻塞和后续验收；可单独补生成计划书，按模型能力配置思考深度。 |
| [`1240eb0`](https://github.com/LiMing7355608/workflow-orchestrator/commit/1240eb0) | 加入会议人工裁决并统一工作台设计（#14） | 为关键争议提供人工裁决入口；修复网页 API 回复展示，统一导航、表单和文字层级。 |
| [`b29067c`](https://github.com/LiMing7355608/workflow-orchestrator/commit/b29067c) | 修复 OpenCode 会话并统一会议工作区（#13） | 处理会议会话衔接，加入模型感知的思考深度控制，让长回复和评审在窄窗口仍可读。 |
| [`210a7a3`](https://github.com/LiMing7355608/workflow-orchestrator/commit/210a7a3) | 会议先拟角色再分配模型，交由主持判断收敛（#12） | 先确定分工，再为角色选择模型；主持按讨论进展判断是否结束，预算到期时取消进行中的调用。 |
| [`b91e9fc`](https://github.com/LiMing7355608/workflow-orchestrator/commit/b91e9fc) | 统一 Agent 与会议拓扑，加入提案复核（#11） | 统一监控节点、端口和运行角色的呈现；发现可选 CLI 模型，补充基于依据的提案复核。 |
| [`8d73eca`](https://github.com/LiMing7355608/workflow-orchestrator/commit/8d73eca) | 修复 Windows 的 OpenCode 与 CodeBuddy 接入（#10） | 探测 CLI 并核实是否可调用；区分启动诊断和实际模型回复。 |

## 后续提交约定

提交标题用中文写清「模块：用户能看到的变化」。正文说明改动行为、保留的约束，以及验证方式；实验稿和无独立提交的过程不写成已上线功能。
