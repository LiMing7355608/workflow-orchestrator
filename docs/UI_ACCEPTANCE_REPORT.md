# Multi-Agent 平台 UI 验收报告

日期 2026-12-08。基线为 PR #13 合并后的 Windows 安装版。本轮在日常安装目录以隔离数据重新启动 Electron Chromium。记录了真实页面截图、键盘输入、浏览器错误、会议状态、方案文件与 HTTP 请求。完整会议使用可控上游响应复测，端砚模型另行真实调用。

## 八项整改与加权评分

分数为本次验收评分。仓库未提供既定权重，沿用 [审计报告约定](UI_AUDIT_REPORT.md) 的 A–H 权重。总分为各维度分数乘对应权重之和，P0 单独核查。

| 维度 | 权重 | 整改前 | 整改后 | 通过依据和剩余限制 |
| --- | ---: | ---: | ---: | --- |
| A 视觉层级 | 12% | 76 | 95 | 实际展开长段主持判断。标题、段落、列表和复核立场清楚。无标点的历史长文主要依靠可展开阅读区 |
| B 导航与信息架构 | 10% | 78 | 95 | 方案中心与模型设置独立入口。可从方案列表跳转到会议裁决、候选提案和交付；窄屏导航保留文字 |
| C 组件体系 | 13% | 76 | 93 | 共享全局颜色、字号间距、按钮、标签、弹窗和状态。模型删除弹窗验证退出焦点。复杂图编辑器仍受其专用库样式控制 |
| D 模型配置 | 15% | 74 | 92 | 目录读取和真实短回复可以单独执行。超时、Token 上限和流式开关有服务端效力。跨供应商货币/墨点预算没有统一计费协议 |
| E Agent 状态 | 10% | 77 | 91 | 讨论、复核、等待、完成与失败来自实际调用。格式失败、流中断及已取消分开显示。尚无独立的调研或质询调度事件 |
| F 会议交互 | 20% | 67 | 96 | 两轮真实界面操作与可控服务响应完成 13 次阶段记录。修复一条格式错误，人工逐项提交，下一轮读取裁决并落盘方案 |
| G 动画 | 5% | 87 | 95 | 运行连线由 1.65 秒降为 3.6 秒，取消流程节点反复扫光，并检查系统低动效设置 |
| H 响应式与无障碍 | 15% | 78 | 94 | 1500、860、520、375 px 布局及无页面横向溢出。验证 Tab、方向键和 Escape，并调整了低强调度文字的对比度。尚未进行全量读屏实机审查 |
| 加权总分 | 100% | **75.05** | **93.94** | 已测核心路径无未解决 P0 |

## 截图对照

从隔离的课表演示项目采集。讨论前后使用相同的长段主持判断。其余截图覆盖相同页面任务。截图已压缩，测试数据不含用户密钥或真实会议正文。

| 操作 | 整改前 | 整改后 |
| --- | --- | --- |
| 工作台 | [概览](ui-audit-screens/before-home.webp) | [概览与分组导航](ui-audit-screens/after-home.webp) |
| 查看 Agent 活动 | [原 Agent 管理](ui-audit-screens/before-agent.webp) | [Agent 工作台](ui-audit-screens/after-agent.webp) |
| 阅读会议发言 | [长段主持回复](ui-audit-screens/before-discussion.webp) | [消息分层与缩略](ui-audit-screens/after-discussion.webp) · [展开正文](ui-audit-screens/after-discussion-expanded.webp) |
| 配置 API | [原接口表单](ui-audit-screens/before-model.webp) | [模型设置及测试回执](ui-audit-screens/after-model.webp) · [确认弹窗](ui-audit-screens/after-dialog.webp) |
| 比较方案和交付 | [原方案复核](ui-audit-screens/before-review.webp) | [轮次对比](ui-audit-screens/after-review.webp) · [方案中心](ui-audit-screens/after-proposal-center.webp) · [最终方案](ui-audit-screens/after-deliverable.webp) |
| 跟踪历史 | [原会议历史](ui-audit-screens/before-history.webp) | [会议与裁决状态](ui-audit-screens/after-history.webp) |
| 审批与编排 | 会议中的待决事项原本写在发言里 | [人工裁决](ui-audit-screens/after-adjudication.webp) · [375 px 布局](ui-audit-screens/after-adjudication-mobile.webp) · [协作编排](ui-audit-screens/after-flow.webp) |

![新版人工裁决窗口](ui-audit-screens/after-adjudication.webp)

## 测试结果

| 结果 | 检查项 | 实测 |
| --- | --- | --- |
| 通过 | 本地构建、类型和回归 | Web 34、Core 186、端到端 3、Planner 32、Server 156，共 411 项。含退出、重新启动、审查和隔离工作区 |
| 通过 | 安装版浏览器端到端 | 两轮会议、13 条阶段记录、一次格式纠正；推荐可编辑，全部问题答完后提交；第二轮复核收到人工回答并保存 `solution.md` |
| 通过 | 多路径与响应式 | 全局导航、Agent 工作台、会议室、历史、方案中心、模型设置、表单、原生弹窗。375、520、860、1500 px；浏览器未记录未处理的组件异常 |
| 通过 | 网页 API 协议回归 | 本地上游延迟发送用量数据，客户端等待 HTTP 收尾；缺结束标记和输出截断分类，非流式行为与 Token 上限生效 |
| 复测通过 | 真实书生·端砚 | 已配置协议与地址读取到 10 个模型，包含 `deepseek-v4.1-flash-1017`。前一轮检查返回 HTTP 429。日常安装版复测中流式短回复 9.302 秒，非流式 7.299 秒，均返回请求 ID。单次短回复覆盖鉴权和生成路径，完整端砚长会议尚无新的实跑记录 |
| 未进行 | 全量读屏实机审查和端砚负载测试 | 当前证据覆盖 Chromium 键盘、视觉与结构检查，端砚覆盖已授权的短回复和模型目录 |

## 性能与业务影响

首页入口 JavaScript 从 912,339 降至 851,882 字节，使用相同 gzip 算法压缩由 278,003 降至 263,827 字节，约减少 5.1%。会议、方案与设置在访问对应路由时再加载。体积比较来自实际产物。未测设备级启动时间。

人工裁决写入会议记录，并作为人工约束交给现有复核机制。未答完时可保存供阅读的阶段方案；继续新一轮、采纳进规格或以结果启动开发都需要先完成裁决。模型回复修整最多追加一次调用，计入当前讨论预算。传输断开不自动重发。未改变主流程的任务图、Git 工作区、节点审批与交付机制。

[端砚 API 协议与配置](https://discovery.intern-ai.org.cn/token-plan/home?dockey=07-agent-tools.md) · [端砚使用量与限额](https://discovery.intern-ai.org.cn/token-plan/home)
