# Agent 和模型的接入方式

## 先选接口类型

- **Agent CLI 或 SDK**：编排器启动本机客户端，在项目工作区执行；客户端必须已安装、按自身流程登录并具有适当权限。安装探测、可用模型和实际模型调用是三件不同的事。
- **云模型 API**：负责推理、规划、审查和输出文本，不等于可以直接运行本机工具或修改工程。在模型设置中选择预设，或填写自己的 OpenAI Chat Completions / Anthropic Messages 兼容接口。选择预设仅填表，需显式保存或测试；账户、额度、区域、模型可用性由提供商决定。

## 按协议区分流式能力

| 接入 | 公开输出来源 | 注意事项 |
| --- | --- | --- |
| Claude Code、Codex、DSH | SDK、Codex App Server 或 ACP 结构化事件 | 只显示公开文本和经过筛选的状态 |
| OpenCode、CodeBuddy、Qoder | 各客户端公开 JSON 事件 | 协议不同，不能把一种 JSONL 形状当作全部客户端的格式 |
| Gemini CLI、Qwen Code | 官方非交互 JSONL | 不启用绕过工具审批的启动参数 |
| Kimi Code CLI、GitHub Copilot CLI | 官方 ACP（JSON-RPC） | 需要本机受支持的客户端先完成登录；默认不替用户批准未授权的工具 |
| Kiro CLI 3.9.0+ | V3 ACP（JSON-RPC） | 默认停用，先在终端登录并测试。显式指定不信任工作区；不加载项目内的自定义 Agent 等配置，不代批授权。此设置不是文件系统沙箱。 |
| Trae、Z Code | 版本现有协议下的进程状态和可识别回复 | 不把聚合结果或普通终端输出冒充逐词流 |

连接更多模型时，可用当前 Agent CLI 自身的模型目录（例如 OpenCode 的提供商配置），或在本产品的 API 设置加兼容端点。云端预设与本机 CLI 不共享登录，也不会自动安装 CLI。对于仅有交互界面、不能可靠区分公开输出和工具数据的客户端，先不标为原生流式。

## 测试和诊断

1. 版本探测只证明客户端可运行，不证明订阅和密钥可用。
2. 观察公开回复、工具名称/状态和终态；缺少成功回执、断流、用户取消不可混成成功。
3. 正在运行但暂时无新输出只作为提示，不自动推断进程卡死。对短规划/API 调用仍按其执行策略处理。
4. JSONL、ACP 和 HTTP 回归均可用本地模拟协议；不要把本地测试绿灯当作每家真实模型已联通。

官方协议参考：
- [Gemini CLI Headless](https://github.com/google-gemini/gemini-cli/blob/main/docs/cli/headless.md) · [Qwen Code Headless](https://qwenlm.github.io/qwen-code-docs/en/users/features/headless/)
- [Kimi Code CLI ACP](https://moonshotai.github.io/kimi-code/en/reference/kimi-acp.html) · [GitHub Copilot CLI ACP](https://docs.github.com/en/copilot/reference/copilot-cli-reference/acp-server)
- [Kiro CLI ACP 启动参数](https://kiro.dev/docs/cli/reference/cli-commands/) · [工作区信任范围](https://kiro.dev/docs/cli/chat/permissions/)
- [更多模型 API 预设](model-provider-presets.md)
