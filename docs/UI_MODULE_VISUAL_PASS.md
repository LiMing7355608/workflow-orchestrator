# 前端逐模块设计检查

目标：保留现有界面风格，并让用户在不同功能里一眼读懂当前状态、下一步操作与失败原因。动效传递变化，不替代文字或真实运行状态。

| 页面或模块 | 首屏优先看什么 | 动效与回归要点 |
| --- | --- | --- |
| 工作台 / 运行记录 | 需要处理的任务、最新运行、可恢复规格 | 概览应能定位相应记录；空列表区别未创建与筛选无结果；排序后顺序可验证 |
| 新建运行 / 模板 | 规格来源、目标目录、角色、草案确认 | 缺条件提示靠近创建按钮；模板不继承旧会话和审批；没有无意触发模型 |
| 编排图 / 任务详情 | 当前节点、真实依赖、失败和审批 | 已选节点可定位；日志更新不会重置视角；暂停视觉动效不暂停任务 |
| 计划 / 日志 / 协作黑板 / 交付 | 草案版本、失败原因、已落盘的文件 | 不用动画表示尚未发生的结果；可从任务导航到验收与交付证据 |
| Agent 监控 | 正在执行的角色、处理卡点、时间轴 | 动效只强调活动路径；窄屏提供可读的时间列表；连续更新不打断焦点 |
| 会议协作 | 议题、角色、证据、裁决和报告 | 快速切页不重播整场会议动效；失败、等待和完成文字可读；操作保留键盘入口 |
| Agent 客户端 / 模型设置 | 已安装与已验证的区别、连接步骤 | 将命令/权限移入可展开区；只有真实回复才显示接口测试通过；密钥仍用隐藏输入 |
| 方案中心 | 待裁决、待更新、未交付、有交付 | 用互斥状态分类，直接进入相关会议页；区分暂时读取失败与真实空状态 |

## 采用的设计原则

- [Apple HIG / Motion](https://developer.apple.com/design/human-interface-guidelines/motion)：动效用于空间关系、状态变化和反馈。保留系统减少动态效果选项。
- [Microsoft Fluent 2 / Motion](https://fluent2.microsoft.design/motion) 与 [Material 3 / Motion](https://m3.material.io/styles/motion/overview)：局部操作使用较短动效，面板切换更克制，避免持续装饰性动画。
- [Vercel Web Interface Guidelines](https://github.com/vercel-labs/web-interface-guidelines/blob/main/command.md) 与 [Frontend Design Skill](https://github.com/anthropics/skills/blob/main/skills/frontend-design/SKILL.md)：状态清晰、键盘可达、布局有明确阅读顺序。不引入新动画库或复制设计系统。
- [React Flow / Performance](https://reactflow.dev/learn/advanced-use/performance)：实时事件与几何布局分开，不让日志驱动整张任务图重绘。

验证口径：构建和类型检查通过后，从原桌面入口验证；使用隔离数据与模拟 Agent 检查宽窄窗口、减少动态效果、可操作状态。浏览器检查不等价于帧率基准或真实模型联调。

## 交互专项验收

- 导航分隔线用鼠标拖动或键盘调整，记住用户最后的宽度；窄窗口由响应式布局接管，不把主体挤出屏幕。
- 从运行记录进入回复，可分别查看公开进展、最后输出和最终回复。保留段落、可展开全文和复制原文，不根据耗时或状态推测模型内部过程。
- 监控只让真实活动的连接流动；等待依赖、静默、失败等状态用文字加图形区分。泳道用于比对时间，列表用于阅读与定位记录。
- 验收覆盖 Windows Electron、鼠标和键盘、窄窗口、减少动态效果。模拟数据用于确认交互，不代表真实模型输出或性能基准。

分隔线交互参考 [WAI-ARIA Window Splitter](https://www.w3.org/WAI/ARIA/apg/patterns/windowsplitter/)；动画继续按上面的 Apple 和 Fluent 2 规范处理。

## 流程与管理分层

- 主导航先展示工作流程与编排，Agent 客户端和模型配置放在管理区。右上角保留一个工作区身份，不重复展示简称头像；实时数据状态独立表达。
- 监控借鉴 [Datadog Trace View](https://docs.datadoghq.com/tracing/trace_explorer/trace_view/) 的时间区间与详情对照，以及 [Argo 的 DAG](https://argo-workflows.readthedocs.io/en/latest/walk-through/dag/) 对依赖和并行的区分。只表示运行记录支持的状态和耗时。
- 拆解、验收、会议决策用同一原则：把可以执行、仍需证据和等待人工确认分开。视图分析不替代调度规则，也不把待裁决写成已通过。
- 品牌使用可缩放矢量标记，启动面板用一个小状态环显示真实本地等待；工作台一就绪就切换，不强制停留，也不显示伪造百分比。参考 [Apple HIG：启动](https://developer.apple.com/design/human-interface-guidelines/launching) 的快速进入原则。
