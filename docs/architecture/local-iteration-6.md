# 第六轮本地对标：键盘输入、事件回放与重试证据

基线：`f3326f5`。先寻找能在既有入口触发、能写回归的差距。保留现有画布与审批边界，不修改默认调度，也不执行用户现有工作流。

## 本轮范围

| 缺口 | 官方依据与取舍 | 验收边界 |
|---|---|---|
| 角色对话和节点详情打开时，全局搜索仍可能叠到顶层；中文输入组词的 Escape 被误作关闭请求 | [W3C APG 模态对话框](https://www.w3.org/WAI/ARIA/apg/patterns/dialog-modal/)要求背景不可交互、焦点限制在模态内、关闭后返回合理位置；[UI Events 的键盘组合输入](https://www.w3.org/TR/uievents/#events-composition-key-events)区分输入法组合与普通按键。用同一判定处理本应用的模态和快捷键。 | 打开角色对话后焦点位于模态内；组合输入的 Escape 不关闭；Ctrl+K 不叠开；普通 Escape 关闭并回到触发按钮；关闭后 Ctrl+K 可用。 |
| 删除后，已有连接收得到移除通知，但断线端仍可能补收到内存缓冲中的旧运行事件 | [WHATWG SSE](https://html.spec.whatwg.org/multipage/server-sent-events.html#the-last-event-id-header)定义续传游标，不替应用决定已删除实体的保留规则。运行删除后应用只需要补送删除通知，其他运行按原序补送。进程重启或游标超窗仍从当前状态重读。 | 本地临时测试数据走正常创建、删除、断线重连路径；对照另一个运行的事件仍能补读。不把内存回放当磁盘事实。 |

## 优先级最高的下一处差距

- [n8n 执行记录](https://docs.n8n.io/workflows/executions/all-executions/)让用户区分以原工作流重试，或以当前流程和历史执行数据重试。本项目已有单节点重置预览、回执、Git 版本差异；下一步宜先做**只读重试对比**，明确旧尝试的输入、模型、依赖与当前配置的差异，确认后才执行，而不是加一个无条件重跑按钮。
- [LangGraph 持久化](https://docs.langchain.com/oss/python/langgraph/persistence)解释状态检查点；[AWS 官方工程指南：幂等重试](https://aws.amazon.com/builders-library/making-retries-safe-with-idempotent-APIs/)解释为什么重复请求不应重复产生副作用。本轮没有扩展恢复语义。下轮验收应覆盖：同一次确认重复点击只落一次回执；读历史输入或比较选项不会派发模型。
- [Playwright Trace Viewer](https://playwright.dev/docs/trace-viewer)能复查操作和结果。当前归档 JSON 断言不是行为验证；可在限定浏览器环境内，先把一条真实用户操作的验收证据绑定到不可变交付版本。没有运行就保持「未验证」，不改人工审批结果。

运行记录和日志是敏感材料；本轮回归仅使用隔离夹具。未测真实模型。

## 实测记录

- 修改前：Windows Electron 复现组合键误关闭；真实本地 HTTP 复现删除后仍收到旧运行事件。
- 修改后：全仓类型检查通过；前端 205、服务端 311、核心及规划与端到端合计 278 项通过，另有 1 项按配置跳过。
- Windows Electron 隔离回放 25 个场景通过（900、1100、1440px），含焦点、输入法组合状态、角色窗口以及节点窗口的快捷键隔离。组合状态由标准事件模拟，不等同于逐个系统输入法和读屏器认证。
- 实际本地断线重连校验了被删除运行的内容缺失、删除通知保留、另一运行的原事件编号和顺序，以及持久状态刷新。
