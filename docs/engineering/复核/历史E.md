> v0.2 原始索引，章节号和状态仅代表旧版。当前结果见 [v0.3](../README.md)。

# 附录E  资料来源与复核索引

## E.1 版本与资料边界

S01–S13 保留 2026 年 12 月 26 日的历史索引，源码为 ecc25e4。S14–S19 按 2026 年 12 月 31 日的 89ebf6a 与本机记录补录。固定链接见 Markdown。

|编号|代表材料|能支持的判断及限制|
|---|---|---|
|S01|环境与入口|工具版本、命令及参数，不能证明已部署|
|S02|初始需求及设计|五阶段、节点及设计取舍，属于历史意图|
|S03|任务规划|解析及 validateDag 校验规则|
|S04|内核与日志|readyNodes、planAdmission、replay 等规则|
|S05|请求与执行|接口契约、轮次决策、目录探测|
|S06|页面与交付|事件订阅、快照、交付版本检查|
|S07|桌面端|进程职责和凭据保护，不证明签名有效|
|S08|巡点样例|示例输入与三项测试，不证明真机行为|
|S09|历史质量记录|旧版问题和命令退出码|
|S10|基线自动测试|运行 51909994852，按平台分别统计|
|S11|版本历史|按提交作者归并，未统计工时|
|S12|协作记录|取样截止 #83。PR 状态可随时间变化|
|S13|Mac 分支回归|旧运行 50213259132。另参考本地《macOS适配报告》，未附原件|

## E.2 复查方法

以固定版本执行 git shortlog -sn --no-merges，按账号映射核对同人异名。查看 Actions 中各平台的测试汇总和失败明细；按用例文件与断言对照，重跑时另记运行编号。正式归档应保存脱敏后的日志摘要和执行环境。

### S01　环境与入口

- [README.md](https://github.com/LiMing7355608/workflow-orchestrator/blob/ecc25e44ead1a46d493a1956d190b0ae8b1d5310/README.md)
- [docs/guide/setup.md](https://github.com/LiMing7355608/workflow-orchestrator/blob/ecc25e44ead1a46d493a1956d190b0ae8b1d5310/docs/guide/setup.md)
- [scripts/launch.mjs](https://github.com/LiMing7355608/workflow-orchestrator/blob/ecc25e44ead1a46d493a1956d190b0ae8b1d5310/scripts/launch.mjs)
- [package.json](https://github.com/LiMing7355608/workflow-orchestrator/blob/ecc25e44ead1a46d493a1956d190b0ae8b1d5310/package.json)
- [.github/workflows/ci.yml](https://github.com/LiMing7355608/workflow-orchestrator/blob/ecc25e44ead1a46d493a1956d190b0ae8b1d5310/.github/workflows/ci.yml)

### S02　初始需求及设计

- [docs/requirements/第二组-软件工程项目需求确认工作流.md](https://github.com/LiMing7355608/workflow-orchestrator/blob/ecc25e44ead1a46d493a1956d190b0ae8b1d5310/docs/requirements/第二组-软件工程项目需求确认工作流.md)
- [docs/design/第二组设计文档.md](https://github.com/LiMing7355608/workflow-orchestrator/blob/ecc25e44ead1a46d493a1956d190b0ae8b1d5310/docs/design/第二组设计文档.md)

### S03　任务规划

- [packages/planner/src/generate.ts](https://github.com/LiMing7355608/workflow-orchestrator/blob/ecc25e44ead1a46d493a1956d190b0ae8b1d5310/packages/planner/src/generate.ts)
- [packages/planner/src/validate.ts](https://github.com/LiMing7355608/workflow-orchestrator/blob/ecc25e44ead1a46d493a1956d190b0ae8b1d5310/packages/planner/src/validate.ts)
- [packages/planner/src/schema.ts](https://github.com/LiMing7355608/workflow-orchestrator/blob/ecc25e44ead1a46d493a1956d190b0ae8b1d5310/packages/planner/src/schema.ts)

### S04　内核与日志

- [packages/core/src/scheduler.ts](https://github.com/LiMing7355608/workflow-orchestrator/blob/ecc25e44ead1a46d493a1956d190b0ae8b1d5310/packages/core/src/scheduler.ts)
- [packages/core/src/write-scope.ts](https://github.com/LiMing7355608/workflow-orchestrator/blob/ecc25e44ead1a46d493a1956d190b0ae8b1d5310/packages/core/src/write-scope.ts)
- [packages/core/src/derive.ts](https://github.com/LiMing7355608/workflow-orchestrator/blob/ecc25e44ead1a46d493a1956d190b0ae8b1d5310/packages/core/src/derive.ts)
- [packages/core/src/journal.ts](https://github.com/LiMing7355608/workflow-orchestrator/blob/ecc25e44ead1a46d493a1956d190b0ae8b1d5310/packages/core/src/journal.ts)
- [packages/core/src/event-log.ts](https://github.com/LiMing7355608/workflow-orchestrator/blob/ecc25e44ead1a46d493a1956d190b0ae8b1d5310/packages/core/src/event-log.ts)
- [packages/core/src/supervision.ts](https://github.com/LiMing7355608/workflow-orchestrator/blob/ecc25e44ead1a46d493a1956d190b0ae8b1d5310/packages/core/src/supervision.ts)
- [packages/core/src/types.ts](https://github.com/LiMing7355608/workflow-orchestrator/blob/ecc25e44ead1a46d493a1956d190b0ae8b1d5310/packages/core/src/types.ts)
- [packages/core/src/artifact-gate.ts](https://github.com/LiMing7355608/workflow-orchestrator/blob/ecc25e44ead1a46d493a1956d190b0ae8b1d5310/packages/core/src/artifact-gate.ts)

### S05　请求与执行

- [packages/server/src/app.ts](https://github.com/LiMing7355608/workflow-orchestrator/blob/ecc25e44ead1a46d493a1956d190b0ae8b1d5310/packages/server/src/app.ts)
- [packages/server/src/meeting-routes.ts](https://github.com/LiMing7355608/workflow-orchestrator/blob/ecc25e44ead1a46d493a1956d190b0ae8b1d5310/packages/server/src/meeting-routes.ts)
- [packages/server/src/meetings.ts](https://github.com/LiMing7355608/workflow-orchestrator/blob/ecc25e44ead1a46d493a1956d190b0ae8b1d5310/packages/server/src/meetings.ts)
- [packages/server/src/workspace.ts](https://github.com/LiMing7355608/workflow-orchestrator/blob/ecc25e44ead1a46d493a1956d190b0ae8b1d5310/packages/server/src/workspace.ts)
- [packages/server/src/probe.ts](https://github.com/LiMing7355608/workflow-orchestrator/blob/ecc25e44ead1a46d493a1956d190b0ae8b1d5310/packages/server/src/probe.ts)

### S06　页面与交付

- [packages/web/src/lib/api.ts](https://github.com/LiMing7355608/workflow-orchestrator/blob/ecc25e44ead1a46d493a1956d190b0ae8b1d5310/packages/web/src/lib/api.ts)
- [packages/server/src/delivery-actions.ts](https://github.com/LiMing7355608/workflow-orchestrator/blob/ecc25e44ead1a46d493a1956d190b0ae8b1d5310/packages/server/src/delivery-actions.ts)
- [packages/server/src/delivery-identity.ts](https://github.com/LiMing7355608/workflow-orchestrator/blob/ecc25e44ead1a46d493a1956d190b0ae8b1d5310/packages/server/src/delivery-identity.ts)

### S07　桌面端

- [apps/desktop/src/main.ts](https://github.com/LiMing7355608/workflow-orchestrator/blob/ecc25e44ead1a46d493a1956d190b0ae8b1d5310/apps/desktop/src/main.ts)
- [apps/desktop/src/provider-key-broker.ts](https://github.com/LiMing7355608/workflow-orchestrator/blob/ecc25e44ead1a46d493a1956d190b0ae8b1d5310/apps/desktop/src/provider-key-broker.ts)
- [apps/desktop/scripts/package.mjs](https://github.com/LiMing7355608/workflow-orchestrator/blob/ecc25e44ead1a46d493a1956d190b0ae8b1d5310/apps/desktop/scripts/package.mjs)

### S08　巡点样例

- [docs/showcase/inspection-app-brief.md](https://github.com/LiMing7355608/workflow-orchestrator/blob/ecc25e44ead1a46d493a1956d190b0ae8b1d5310/docs/showcase/inspection-app-brief.md)
- [docs/showcase/inspection-app-dag.json](https://github.com/LiMing7355608/workflow-orchestrator/blob/ecc25e44ead1a46d493a1956d190b0ae8b1d5310/docs/showcase/inspection-app-dag.json)
- [packages/planner/test/showcase-inspection.test.ts](https://github.com/LiMing7355608/workflow-orchestrator/blob/ecc25e44ead1a46d493a1956d190b0ae8b1d5310/packages/planner/test/showcase-inspection.test.ts)

### S09　历史质量记录

- [test-records/TEST-PLAN.md](https://github.com/LiMing7355608/workflow-orchestrator/blob/ecc25e44ead1a46d493a1956d190b0ae8b1d5310/test-records/TEST-PLAN.md)
- [test-records/functional-review-2026-12-06.md](https://github.com/LiMing7355608/workflow-orchestrator/blob/ecc25e44ead1a46d493a1956d190b0ae8b1d5310/test-records/functional-review-2026-12-06.md)
- [test-records/runs/2026-12-06-run-01/summary.csv](https://github.com/LiMing7355608/workflow-orchestrator/blob/ecc25e44ead1a46d493a1956d190b0ae8b1d5310/test-records/runs/2026-12-06-run-01/summary.csv)
- [test-records/runs/2026-12-06-run-02/summary.csv](https://github.com/LiMing7355608/workflow-orchestrator/blob/ecc25e44ead1a46d493a1956d190b0ae8b1d5310/test-records/runs/2026-12-06-run-02/summary.csv)
- [test-records/runs/2026-12-06-run-03/summary.csv](https://github.com/LiMing7355608/workflow-orchestrator/blob/ecc25e44ead1a46d493a1956d190b0ae8b1d5310/test-records/runs/2026-12-06-run-03/summary.csv)

### S10　基线自动测试

- [基线自动测试](https://github.com/LiMing7355608/workflow-orchestrator/actions/runs/51909994852)

### S11　版本历史

- [版本历史](https://github.com/LiMing7355608/workflow-orchestrator/commits/ecc25e44ead1a46d493a1956d190b0ae8b1d5310)

### S12　协作记录

- [协作记录](https://github.com/LiMing7355608/workflow-orchestrator/pulls?q=is%3Apr+is%3Aclosed)

### S13　Mac 分支回归

- [Mac 分支回归](https://github.com/LiMing7355608/workflow-orchestrator/actions/runs/50213259132)

## E.3 代表性 PR 索引

|PR|作者账号|合并目标|主题|
|---|---|---|---|
|[#3](https://github.com/LiMing7355608/workflow-orchestrator/pull/3)|zwang818|main|feat: 完善真实 Agent 编排和实时规划输出|
|[#4](https://github.com/LiMing7355608/workflow-orchestrator/pull/4)|zwang818|main|fix: tighten packaged app startup and request handling|
|[#9](https://github.com/LiMing7355608/workflow-orchestrator/pull/9)|whwu-yuwan|main|test: 补充端到端冒烟与前端逻辑用例，建立全量回归流程与测试记录|
|[#19](https://github.com/LiMing7355608/workflow-orchestrator/pull/19)|zwang818|main|会议协作支持单独重试失败调用|
|[#20](https://github.com/LiMing7355608/workflow-orchestrator/pull/20)|zwang818|fix/meeting-turn-retry|会议可提前结束并开始执行|
|[#22](https://github.com/LiMing7355608/workflow-orchestrator/pull/22)|jjjiang77|main|修复交付重试重复合并及运行目录误报|
|[#56](https://github.com/LiMing7355608/workflow-orchestrator/pull/56)|zwang818|main|修复嵌套项目交付，完善 macOS 和会议协作体验|
|[#58](https://github.com/LiMing7355608/workflow-orchestrator/pull/58)|zwang818|main|按 CLI、模型与思考档位区分 Agent 监控、时间轴和编排图|
|[#60](https://github.com/LiMing7355608/workflow-orchestrator/pull/60)|dankingzzzing|feat/pm-model-only|为 Agent 集群任务列表加入四行滚动与折叠|
|[#65](https://github.com/LiMing7355608/workflow-orchestrator/pull/65)|jjjiang77|已关闭，未合并|fix(macOS) 支持 Homebrew 的 Node 与 npm 跨目录链接|
|[#66](https://github.com/LiMing7355608/workflow-orchestrator/pull/66)|jjjiang77|已关闭，未合并|fix(macOS) 统一 OpenCode 探测与执行路径并增加原生选择菜单|
|[#67](https://github.com/LiMing7355608/workflow-orchestrator/pull/67)|jjjiang77|已关闭，未合并|fix(macOS) 恢复工作台窗口并提示目录权限和加密状态|
|[#68](https://github.com/LiMing7355608/workflow-orchestrator/pull/68)|jjjiang77|已关闭，未合并|build(macOS) 增加原生图标和可选的签名公证流程|
|[#69](https://github.com/LiMing7355608/workflow-orchestrator/pull/69)|jjjiang77|已关闭，未合并|test(macOS) 增加一键部署回归和桌面启动退出检查|
|[#70](https://github.com/LiMing7355608/workflow-orchestrator/pull/70)|jjjiang77|已关闭，未合并|ci(macOS) 在 Apple runner 自动执行部署和桌面回归|
|[#76](https://github.com/LiMing7355608/workflow-orchestrator/pull/76)|zwang818|main|完善交付运行预览：支持终端脚本运行内嵌预览及 npm 一键打包桌面端|
|[#78](https://github.com/LiMing7355608/workflow-orchestrator/pull/78)|zwang818|main|修复 npm 桌面打包代理自愈与 @electron/packager v20 解析，修正 URL 日志误脱敏|
|[#80](https://github.com/LiMing7355608/workflow-orchestrator/pull/80)|dankingzzzing|main|内嵌 PM 运行监督，统一节点意见入口并修复 DeepSeek 桌面同步|
|[#81](https://github.com/LiMing7355608/workflow-orchestrator/pull/81)|dankingzzzing|main|完善 Agent 工作台、交付视觉反馈与 Git 工作区管理|
|[#82](https://github.com/LiMing7355608/workflow-orchestrator/pull/82)|dankingzzzing|main|精简新建运行与 Agent 模型入口，统一会议角色图标|
|[#83](https://github.com/LiMing7355608/workflow-orchestrator/pull/83)|LiMing7355608|main|feat(pm): dispatch_node 启动命令与受限恢复路径|

## E.4 本版复核入口

|索引|证据|用途和边界|
|---|---|---|
|S14|#84、#86、#85、#87、#88 与对应提交|区分功能开发、文档合入与合并人|
|S15|portable-demo.ts、showcase-delivery.ts 及测试|只读规则、例外与平台条件|
|S16|app.ts、api.ts、iteration-review.ts、run-native-continuity.test.ts|接入、重试令牌、身份绑定|
|S17|附录 G、证据摘录和本地差异清单|Mac 分批运行，未作为官方 CI|
|S18|Smart Library OS 清单、详情、来源映射及附录 H|历史事实和公开副本校验|
|S19|Actions 52801268571 与 ci.yml|平台与排队快照，不能判为成功|

- S14　[app.ts](https://github.com/LiMing7355608/workflow-orchestrator/blob/89ebf6a6bafbde728169b3e39f81a5e27153f266/packages/server/src/app.ts)、[AgentsPage.tsx](https://github.com/LiMing7355608/workflow-orchestrator/blob/89ebf6a6bafbde728169b3e39f81a5e27153f266/packages/web/src/pages/AgentsPage.tsx)

- S15　[portable-demo.ts](https://github.com/LiMing7355608/workflow-orchestrator/blob/89ebf6a6bafbde728169b3e39f81a5e27153f266/packages/server/src/portable-demo.ts)、[showcase-delivery.ts](https://github.com/LiMing7355608/workflow-orchestrator/blob/89ebf6a6bafbde728169b3e39f81a5e27153f266/packages/server/src/showcase-delivery.ts)、[portable-demo.test.ts](https://github.com/LiMing7355608/workflow-orchestrator/blob/89ebf6a6bafbde728169b3e39f81a5e27153f266/packages/server/test/portable-demo.test.ts)

- S16　[api.ts](https://github.com/LiMing7355608/workflow-orchestrator/blob/89ebf6a6bafbde728169b3e39f81a5e27153f266/packages/web/src/lib/api.ts)、[iteration-review.ts](https://github.com/LiMing7355608/workflow-orchestrator/blob/89ebf6a6bafbde728169b3e39f81a5e27153f266/packages/web/src/lib/iteration-review.ts)、[run-native-continuity.test.ts](https://github.com/LiMing7355608/workflow-orchestrator/blob/89ebf6a6bafbde728169b3e39f81a5e27153f266/packages/server/test/run-native-continuity.test.ts)

- S18　[manifest.json](https://github.com/LiMing7355608/workflow-orchestrator/blob/89ebf6a6bafbde728169b3e39f81a5e27153f266/demo-projects/smart-library-os/manifest.json)、[provenance.json](https://github.com/LiMing7355608/workflow-orchestrator/blob/89ebf6a6bafbde728169b3e39f81a5e27153f266/demo-projects/smart-library-os/provenance.json)、[redactions.json](https://github.com/LiMing7355608/workflow-orchestrator/blob/89ebf6a6bafbde728169b3e39f81a5e27153f266/demo-projects/smart-library-os/redactions.json)、[artifact-index.json](https://github.com/LiMing7355608/workflow-orchestrator/blob/89ebf6a6bafbde728169b3e39f81a5e27153f266/demo-projects/smart-library-os/artifact-index.json)、[detail.json](https://github.com/LiMing7355608/workflow-orchestrator/blob/89ebf6a6bafbde728169b3e39f81a5e27153f266/demo-projects/smart-library-os/runs/run-iteration-c87d33a7-4cd2-46c0-912d-fa3bc930c420/detail.json)

- S19　[ci.yml](https://github.com/LiMing7355608/workflow-orchestrator/blob/89ebf6a6bafbde728169b3e39f81a5e27153f266/.github/workflows/ci.yml)

- S14　[#84](https://github.com/LiMing7355608/workflow-orchestrator/pull/84)、[#85](https://github.com/LiMing7355608/workflow-orchestrator/pull/85)、[#86](https://github.com/LiMing7355608/workflow-orchestrator/pull/86)、[#87](https://github.com/LiMing7355608/workflow-orchestrator/pull/87)、[#88](https://github.com/LiMing7355608/workflow-orchestrator/pull/88)
- S17　[测试记录](Mac分批记录.md)
- S19　[主线作业](https://github.com/LiMing7355608/workflow-orchestrator/actions/runs/52801268571)
