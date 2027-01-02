# 附录 E 来源与查询方法

2027 年 1 月 2 日核对 GitHub main，主线完整标识如下。Mac 本地差异另列，本版未修改业务代码。

`e90bf27d50964cb1a8b3076c5e5299b481fd150c`

|索引|检查位置或标识|可以回答的问题
|---|---|---
|S01、02|README、package.json、docs/requirements|入口与早期需求
|S03|packages/planner/src/validate.ts，validateDag|计划是否合法
|S04|core 的 pickBatch、planAdmission、replay|调度、写入冲突与恢复
|S05、06|server 的 app.ts、web 的 lib/api.ts|请求与前端操作
|S07、08|apps/desktop、docs/showcase 的巡点 DAG|桌面边界和教学例
|S09、10|test-records、作业 51909994852|旧版质量记录
|S11–13|Git 作者、PR、作业 50213259132|历史贡献与独立 Mac 分支
|S14、15|#84–88、portable-demo.ts、showcase-delivery.ts|档案边界与平台限制
|S16、17|controlledPmRunner、本地分批记录|恢复条件与专项复测
|S18|smart-library-os 的清单和两份详情|会议、决定和包摘要
|S19|作业 52801268571|原业务基线两平台最终失败
|S20|作业 53140687339|本版 Windows 与 Ubuntu 计数
|S21|#89、#90，作业 52808380897|修订和送审历史，#89 合并后 CI 失败

完整路径与固定链接见同名 Markdown。S01 至 S19 的历史资料保存在复核目录，旧记录中的等待状态已由本表更新。

[返回速览](../README.md) · [下一节　附录 F 调度推演与答辩路径](../附录/附录-F-调度推演与答辩路径.md)

- [package.json](https://github.com/LiMing7355608/workflow-orchestrator/blob/e90bf27d50964cb1a8b3076c5e5299b481fd150c/package.json)
- [scripts/launch.mjs](https://github.com/LiMing7355608/workflow-orchestrator/blob/e90bf27d50964cb1a8b3076c5e5299b481fd150c/scripts/launch.mjs)
- [packages/core/src/scheduler.ts](https://github.com/LiMing7355608/workflow-orchestrator/blob/e90bf27d50964cb1a8b3076c5e5299b481fd150c/packages/core/src/scheduler.ts)
- [packages/core/src/write-scope.ts](https://github.com/LiMing7355608/workflow-orchestrator/blob/e90bf27d50964cb1a8b3076c5e5299b481fd150c/packages/core/src/write-scope.ts)
- [packages/planner/src/validate.ts](https://github.com/LiMing7355608/workflow-orchestrator/blob/e90bf27d50964cb1a8b3076c5e5299b481fd150c/packages/planner/src/validate.ts)
- [packages/web/src/lib/api.ts](https://github.com/LiMing7355608/workflow-orchestrator/blob/e90bf27d50964cb1a8b3076c5e5299b481fd150c/packages/web/src/lib/api.ts)
- [packages/server/src/app.ts](https://github.com/LiMing7355608/workflow-orchestrator/blob/e90bf27d50964cb1a8b3076c5e5299b481fd150c/packages/server/src/app.ts)
- [packages/server/src/portable-demo.ts](https://github.com/LiMing7355608/workflow-orchestrator/blob/e90bf27d50964cb1a8b3076c5e5299b481fd150c/packages/server/src/portable-demo.ts)
- [packages/server/src/showcase-delivery.ts](https://github.com/LiMing7355608/workflow-orchestrator/blob/e90bf27d50964cb1a8b3076c5e5299b481fd150c/packages/server/src/showcase-delivery.ts)
- [packages/server/test/run-native-continuity.test.ts](https://github.com/LiMing7355608/workflow-orchestrator/blob/e90bf27d50964cb1a8b3076c5e5299b481fd150c/packages/server/test/run-native-continuity.test.ts)
- [apps/desktop/scripts/production-graph.test.mjs](https://github.com/LiMing7355608/workflow-orchestrator/blob/e90bf27d50964cb1a8b3076c5e5299b481fd150c/apps/desktop/scripts/production-graph.test.mjs)
- [tests/test/run-lifecycle.test.ts](https://github.com/LiMing7355608/workflow-orchestrator/blob/e90bf27d50964cb1a8b3076c5e5299b481fd150c/tests/test/run-lifecycle.test.ts)
- [.github/workflows/ci.yml](https://github.com/LiMing7355608/workflow-orchestrator/blob/e90bf27d50964cb1a8b3076c5e5299b481fd150c/.github/workflows/ci.yml)
- [demo-projects/smart-library-os/manifest.json](https://github.com/LiMing7355608/workflow-orchestrator/blob/e90bf27d50964cb1a8b3076c5e5299b481fd150c/demo-projects/smart-library-os/manifest.json)

[作业 51909994852](https://github.com/LiMing7355608/workflow-orchestrator/actions/runs/51909994852) · [作业 52801268571](https://github.com/LiMing7355608/workflow-orchestrator/actions/runs/52801268571) · [作业 52808380897](https://github.com/LiMing7355608/workflow-orchestrator/actions/runs/52808380897) · [作业 53140687339](https://github.com/LiMing7355608/workflow-orchestrator/actions/runs/53140687339)

[本轮日志摘要](../复核/CI摘要.md) · [本机分批记录](../复核/Mac分批记录.md)
