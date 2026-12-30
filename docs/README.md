# 文档目录

所有课程文档按类型归档，代码相关的架构决策与接口说明也放在这里。

先读：[运行状态图、项目目录边界和复杂链路验收](architecture/workflow-lifecycle.md)；[实时反馈的来源、断线恢复与验收](architecture/live-agent-feedback.md)；[多 Agent 编排审查与验收](architecture/multi-agent-coordination-review.md)；[从任务跑完到交付可验](architecture/evidence-first-delivery.md)。

## 按操作查手册

- [安装、模型接入与打包](guide/setup.md)
- [方案、会议与工作流](guide/workflow.md)
- [监控、历史记录与中断恢复](guide/runtime.md)
- [验收、成果审查与交付](guide/delivery.md)
- [返回项目首页与手绘功能地图](../README.md#功能地图)

## 第二组课程工程文档 v0.2

[正文与附录索引](engineering/README.md) · [Word 修订版](engineering/final/第二组-工程文档-v0.2-Windows与macOS.docx) · [PDF 阅读版](engineering/final/第二组-工程文档-v0.2-Windows与macOS.pdf) · [待补材料](engineering/appendices/附录D-定稿前材料清单.md)

## 工程文档归档

| 目录 | 用途 | 命名建议 |
|---|---|---|
| `requirements/` | 需求确认工作流、需求清单、变更记录 | `需求名称-v1.5.md` |
| `design/` | 设计文档、架构决策（ADR）、接口设计 | `模块-主题.md` |
| `diagrams/` | 架构图、流程图、时序图源文件 | `图名.drawio` / `.png` |
| `meetings/` | 会议记录、讨论纪要 | `YYYY-MM-DD-主题.md` |
| `reports/` | 阶段报告、周报、实验报告 | `YYYY-MM-DD-阶段报告.md` |

约定：

- Markdown 使用 UTF-8、LF 换行。
- 二进制文档（PDF、图片）保留原始版本，不放代码仓库的构建产物。
- 产品指南统一使用仓库相对路径引用 `showcase/` 插图；归档文档也优先使用相对路径。
