# 附录 I 常用接口与副作用

以下路径均相对 /api。真实工作台与历史服务的同名操作有不同限制。失败响应须结合当前运行状态解释。[S05、S06、S15、S16]

|动作|请求|判据与副作用
|---|---|---
|查健康状态|GET health|读取服务和恢复统计，不执行任务
|查本机客户端|GET agents?scope=local|返回版本与可用性，不等于模型成功回复
|批准草案|POST runs/:id/plan-review/approve|核对 revision，过期或暂停时拒绝
|恢复运行|POST runs/:id/resume|受理后继续检查，可出现 plan.failed
|预览重试|GET runs/:id/nodes/:nodeId/retry-preview|读取确认令牌，不执行重跑
|重试失败节点|POST runs/:id/retry-failed|选定节点需匹配令牌，格式非法返回 400
|查询历史|GET portable-demo|返回只读标识、会议及运行
|下载制品|GET portable-demo/file|按 path 核对允许公开的文件

历史服务对原运行恢复和继续会议等写操作返回 403。展示程序的启停另有受限入口。复验拒绝路径请使用 portable-demo.test.ts 中的隔离样本，避免向用户的真实任务提交写请求。

## 如何定位处理代码

从 packages/web/src/lib/api.ts 找到前端动作，在 packages/server/src/app.ts 查找对应路由。若端口属于历史服务，则改查 portable-demo.ts 的请求限制和清单映射。

[返回速览](../README.md)
