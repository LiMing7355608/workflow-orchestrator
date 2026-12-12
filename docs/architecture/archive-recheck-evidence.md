# 归档数据复验的证据范围

在集成交付页点击「复验冻结规则」。系统在内存中核对 ZIP SHA-256，再从同一份字节读取规则指定的 JSON。没有匹配的归档、冻结规则或提交时，不发复验凭证。版本、提交、归档摘要或规则在复验途中变化时，要求使用新版本重新验证。

凭证 `workflow-archive-evidence/v1` 绑定交付修订、集成提交、ZIP SHA-256、冻结规则 SHA-256、计算时间和结果计数。可复制 JSON 做审阅附件，不包含原始文件内容、验收值、项目目录、操作者和密钥。它不是签名，也不运行程序、修改审批或代替功能测试。

## 与相关做法的分工

- [Vibe Kanban 的改动审阅](https://github.com/BloopAI/vibe-kanban/blob/main/docs/reviewing-code.mdx) 将代码差异和审阅纳入任务。这里解决接续的问题：审阅后，哪份交付归档按哪套数据规则重新计算过。
- [Sim 的部署快照](https://docs.sim.ai/workflows/deployment) 把草稿与发布版本分开。这里附加的是同一归档字节、规则和结果的对应关系。
- [Playwright Trace Viewer](https://playwright.dev/docs/trace-viewer) 对浏览器行为提供独立追踪。下一步可以绑定受控测试产生的行为证据；本次静态复验不宣称拥有这种证据。

以相同归档为例：其中总额是 220，按 220 规则通过，改用 219 规则失败。两次 ZIP 指纹相同、规则指纹不同；测试不运行任何交付脚本。
