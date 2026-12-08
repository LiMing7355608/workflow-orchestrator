# Workflow Orchestrator 设计系统

浅色底配清晰内容面。深蓝用于主操作、选中与焦点。风险、失败、成功、复核由语义状态色表达，并辅以文字。列表保留操作密度，集中阅读的正文给出更宽行距。

## 令牌

| 类型 | 约定 | 用法 |
| --- | --- | --- |
| 颜色 | canvas、shell、surface、subtle、line、ink、muted、passive、accent | 页面层级、边界、正文、辅助文字、主交互 |
| 状态 | success、warning、danger、review、accent 及对应 soft 表面 | 同一状态在成员、列表、会议和通知中使用同组颜色 |
| 字体 | 系统中文/英文字体，代码和时间可使用等宽；普通正文阅读优先 | 页面标题、区块标题、标签、元数据和 Markdown 标题分层 |
| 间距 | 4、8、12、16、24、32 px | 4/8 为组内，12/16 为内容间距，24/32 用于主布局 |
| 圆角 | 小 6、中 8、大 12 px | 状态和控件、卡片和对话框 |
| 边框与阴影 | 1 px 标准分隔，焦点独立描边，阴影留给浮层 | 表面靠底色与分界建立层级 |
| 动效 | 140 ms 反馈、220 ms 过渡；运行流动独立 | 系统减少动态效果设置必须生效 |
| 层级 | 全局栏、导航、跳转、Toast、原生模态层 | 减少粘性和浮层叠压 |
| 断点 | 紧凑导航、底部导航、双列/三列内容和单列会议 | 内容优先。表格和长文本在区域内滚动 |

## 组件契约

- Button、链接、输入和原生选择使用共同的边框、触碰高度和焦点。按钮状态包含默认、悬停、焦点、禁用，忙时透出状态。字段错误随控件显示。
- Tabs 支持左右键、Home、End，活动项与所控面板绑定。Disclosure 使用原生 details。二次确认使用原生 dialog，Escape 退出并将焦点归还入口。
- Badge 与 Agent 状态同时提供文字与颜色。Thinking、Discussing、Reviewing、Waiting、Blocked 等状态只从实际调度或配置得出。Researching 与 Challenging 需要业务事件支持。
- 表格与历史记录优先显示名称和状态，其余字段可折行。Notice 支持信息、成功、警告、错误和忙碌。无结果时明确反馈筛选或数据状态。
- 对直接阅读的会议文字保留 Markdown 结构。长说明或诊断放入可展开区域。原始记录与下载沿用已存内容。
- 模型设置把地址、协议、默认模型留在基础区。超时、输出 Token 上限和串流模式放在高级区。固定轮次与实际模型调用／时间预算在会议配置中体现。思考强度按实际公布的模型能力显示。

## 页面与交互

工作台聚焦开始任务与运行状态。Agent 工作台呈现实际活动和可用客户端。会议室的成员、讨论、证据三个区域独立滚动，在窄屏顺序重排。主持人把未决的业务问题逐项交到人工裁决，同一组独立问题可以一起作答。推荐仅帮助填写，可编辑后确认。方案中心只展示真实会议提案或交付，并提供到原会议的深链接。模型设置提供鉴权、目录和最短真实回复检查。

焦点、对比度、重排和反馈参考 [Apple HIG Accessibility](https://developer.apple.com/design/human-interface-guidelines/accessibility) 和 [WCAG 2.2](https://www.w3.org/TR/WCAG22/)。裁决拆题参考 [grill-me](https://github.com/mattpocock/skills/blob/main/skills/productivity/grill-me/SKILL.md)。
