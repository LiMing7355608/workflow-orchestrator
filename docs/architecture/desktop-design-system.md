# Workflow Orchestrator · 桌面设计系统

只调整桌面表现层。保留现有路由、调度、模型权限、验收判定和本地文件交付。黑白镂空应用图标不变。

## 审查与设计决策

| 旧界面的问题 | 实施原则 |
|---|---|
| 工作台一打开先被整幅待确认卡截断 | 主要区域先看最近运行；状态分布和确认事项同列，真实行动入口保留。 |
| 团队状态、链路状态和调用次数容易混看 | 监控分成运行指标、协作拓扑、调用时间轴和阶段证据。成功率不等于交付验收。 |
| 编排节点紧挨，曲线走向和箭头不易分辨 | 增加层间和列间留白，扩大方向标记；保留原依赖和确定性的交叉压缩。只共享确有相同依赖集合的汇流线。 |
| 会议的讨论、裁决和依据争抢焦点 | 群聊仍为主区，决策摘要把争议证据和下一步分栏；不隐藏人工裁决。 |
| 网页 API 和本机执行客户机看起来像一类设置 | 在模型设置明确区分网页 API、执行角色与思考深度，保留到本机 Agent 的跳转。 |

参考：[Apple HIG · Materials](https://developer.apple.com/design/human-interface-guidelines/materials)（浮在内容之上的控件材质）、[Linear · UI refresh](https://linear.app/changelog/2026-03-12-ui-refresh)（导航退居背景）、[Vercel · Geist Typography](https://vercel.com/geist/typography)（区分标题、正文与数据层级）。这里是 Windows/Electron 上的视觉实现，不调用 Apple 原生 Liquid Glass。

## Design Tokens

源文件：`packages/web/src/styles/tokens.css`，用 `desktop-material.css` 声明适用范围。

| 维度 | 值与使用 |
|---|---|
| 画布 / 导航 / 内容 | `#f6f7fa` / `#f8f9fc` / `#fff`，蓝紫环境色仅约 5.5–6% |
| 正文 / 辅助 / 主要操作 | `#182235` / `#505e73` / `#274875`；边界 `#dce3eb` |
| 状态 | 正常、待确认、失败、复核分别用语义色，并保留文字或形状，不仅靠颜色 |
| 圆角 | 控件 8px，普通卡片 14px，画布外壳和浮层 20px |
| 阴影 | 卡片 0 1px 2px / 5%；浮层 0 12px 34px / 9%；不在内容区叠多层重影 |
| 材质 | 导航、工具、弹窗许可 84% 浅底 / 12px 模糊 / 轻饱和；正文、表格和图节点不模糊；禁用透明与高对比环境退回实色 |
| 字体 | Segoe UI / 微软雅黑等系统字体；面板标题 15px、正文 13px、标签/注释 11–12px，关键数字 22px 等宽数字样式；代码和模型参数沿用 monospace |
| 间距 | 4 / 8 / 12 / 16 / 24 / 32px；图节点同一层的额外间距 48px，相邻层额外 62px |
| 动效 | 140ms 控件反馈，200ms 面板淡入；数据刷新不重放动画；现有连线动画只标记真实活动；遵从减少动态效果偏好 |

## 角色对话补充规范

- 角色导航在左，窄桌面从左侧拉出。选中态保留描边和文字对比；目录与聊天正文分层，不把玻璃效果铺到正文。
- 聊天正文使用实色。普通 Agent 消息不再包报告卡，结构化审查保留分组和复制；初始 Markdown 规格折叠为可展开的独立条目。
- 左栏只放角色和可读模型名，绑定详情随当前角色显示。ACP 模型复合 ID 仅在显示层解析，配置和发送路由保留原值。
- 监控删除重复的 Markdown 标题；指标保留计算口径供悬停和辅助技术读取，Token 覆盖率仍可在用量明细内查看。

## 指标口径

- 执行中：当前未跳过的 running 调用。无数据不是 0。
- 调用成功率：完成 ÷（完成 + 失败），不计运行中、中断、跳过。
- 执行时长：有效起止时间的中位数，注明样本数；忽略非法时间或负时长。
- Token／成本：时间轴上的平台文本用量不是跨 CLI 可汇总的账单。没有结构化可比数据时显示「—」，不写假零、不按默认价估算。
- 知识库、实验记录没有在本轮创建占位入口；目前只统一既有的方案、运行和验收证据路径。

## 本轮变更文件

- 全局材质和 Token：`packages/web/src/styles.css`、`packages/web/src/styles/tokens.css`、`packages/web/src/styles/desktop-material.css`
- 导航与工作台：`components/layout/Sidebar.tsx`、`pages/HomePage.tsx`、`components/home/WorkbenchInbox.tsx`
- 图与监控：`components/run/WorkflowCanvas.tsx`、`components/monitor/RunMonitor.tsx`、`components/monitor/MonitorMetrics.tsx`、`lib/operation-metrics.ts`
- 会议和设置：`components/meetings/MeetingDecisionDesk.tsx`、`pages/ModelSettingsPage.tsx`
- 指标测试：`packages/web/test/operation-metrics.test.ts`

上表中简写源码路径均相对于 `packages/web/src/`。其他已有本地改动不属于本次专项。

连线验收过程中额外改动：'components/monitor/monitor-atlas.css'、'MonitorConnections.tsx'、'MonitorOutlets.tsx'。窄窗将产物区移到下方时，隐藏不再有物理连线的空端口，并用向下跳转箭头表示真实入口。更窄的单列使用列表关系，不画跨卡片叠线。

## 验收记录

| 检查 | 结果 |
|---|---|
| 构建与类型 | 全仓构建及类型检查通过；最终前端构建通过。 |
| 前端 | 45 个测试文件，155 项通过。覆盖键盘标签、图路由、监控端口、指标分母、项目入口等。 |
| 服务端 | 57 个文件、242 项通过；1 项按配置跳过。覆盖真实 Git 合并/回滚、断线恢复、继续去重、会议裁决和本地交付。 |
| Windows Electron | 双版本截图基线和新版共 14 种页／场景，每种检查 1440、1100、900px 三档；含 6 节点分支汇流，以及会议、方案、Agent、运行、模型、四泳道和事件。 |
| 桌面实机交互 | 编排缩放、键盘快速跳转及关闭、会议标签切换、监控窄窗出口、减少动效与减少透明度。 |
| 对照包 | 17 对 PNG（14 对主视图 + 3 对窄窗），打开 HTML 可逐屏翻阅。 |

复验：'node scripts/verify-desktop-design.mjs <Windows 桌面 EXE 绝对路径> <截图目录> after'。脚本创建独立临时工作区和回放数据，不使用真实模型或现有运行数据；不需要配置 API 密钥。

## 尚未覆盖

- 没有对所有供应商执行真实 API／CLI 冒烟；本轮不新增计费采集。没有测量不同 DPI 或保证最差帧率，不以截图代替性能验证。
- 不新增知识库与实验记录模块；当前方案、历史运行与验收记录已统一使用同一桌面视觉体系。
- 仍有构建主 JS 分块体积警告，本轮未扩大到打包拆分重构。
- 复杂图中完全不能消除的交叉仍可能出现；精确依赖不能为消除交叉而改写。
- 未做移动端专项验收，未推送 GitHub。
