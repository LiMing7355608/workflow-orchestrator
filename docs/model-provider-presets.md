# 云模型接口和本地 CLI 是两种接入方式

在「模型设置 → 添加接口」选择下列预设，地址、协议和示例模型会填入表单。此时不联网，也不会加载已有密钥。预设仅用于新建接口；切换预设会清空新表单中的密钥。点击保存并不验证账户是否开通，读取模型目录和短回复测试均需手动执行。实际调用通常需要该服务商、区域及账户对应的 API Key，可能产生费用；不需要这些服务可以不配置。示例模型 ID 均可替换，以本人账户可用目录为准。

| 服务商 | Base URL | 模型示例与官方依据 |
| --- | --- | --- |
| Google Gemini | https://generativelanguage.googleapis.com/v1beta/openai | [gemini-4-hydrogen](https://ai.google.dev/gemini-api/docs/openai) |
| Kimi 国际站 | https://api.moonshot.ai/v1 | [kimi-k3.1-pro](https://platform.kimi.ai/docs/get-your-api-key) |
| 小米 MiMo | https://api.xiaomimimo.com/v1 | [mimo-v2.5-pro](https://platform.xiaomimimo.com/docs/en-US/usage-guide/passing-back-reasoning_content) |

所有预设使用现有 OpenAI Chat Completions 流式文本适配器，不启用工具，不发送额外的思考档位，不把接口伪装为可运行的本机程序。可用于需求访谈、会议、拆解或文本审查；需要修改工程文件的实现角色仍应选择有工程工具的本地 CLI。Kimi 中国站与国际站凭据不要混用；不同地区或订阅计划使用对应官方文档给出的地址。

本次核对前，CLI 注册表列有 Claude Code、DeepSeek Harness (ACP)、Codex CLI、OpenCode、Qoder CLI、CodeBuddy CLI、Z Code、Trae CLI。「已注册」并非已经安装，也不代表实际登录或调用成功。本表中的云 API 不依赖这些 CLI 的安装或登录。


### 其他可选 API

| 服务商 | 使用说明 |
| --- | --- |
| [DeepSeek](https://api-docs.deepseek.com/) | 官方根地址（不自动追加 /v1），示例 deepseek-flash。 |
| [阿里云百炼 Qwen](https://www.alibabacloud.com/help/en/model-studio/compatibility-of-openai-with-dashscope) | 示例 qwen-plus；新版按地域与工作空间分配 Base URL，从个人控制台复制完整兼容地址。未填前不能测试或保存。 |
| [GLM / Z.AI](https://docs.z.ai/guides/overview/quick-start) | 国际站标准 API 账户，示例 glm-5.4。Coding Plan 与中国站的密钥、地址不能直接套用。 |
| [MiniMax](https://platform.minimax.io/docs/api-reference/text-openai-api) | 国际站标准 API，示例 MiniMax-M4；订阅与本地客户端不等价。 |
| [OpenRouter](https://openrouter.ai/docs/api/api-reference/chat/create-a-chat-completion) | 聚合网关，不设默认模型；手选账户可用模型并确认数据路由和计费。请求经过第三方供应商。 |

这些预设不会替换已有自定义地址或自动继承其他服务的密钥；可继续手动配置其他兼容接口。未经真实账户调用的服务仅验证了配置与协议适配，不代表账户已经连通。
