# 网页 API：从添加接口到收到回复

[项目首页](../README.md) · [环境与打包](guide/setup.md) · [本机客户端](AGENT_INTEGRATION_MATRIX.md)

![模型接入分工：网页 API 负责文本，本机客户端按授权使用工程工具。](showcase/model-routing-guide.svg)

网页 API 适合需求访谈、会议、拆解和文本审查。即使它和某个 CLI 使用相同的模型名，也不会继承该客户端的登录状态、文件权限或会话。

## 第一次配置

打开「网页 API → 添加接口」。下面以一个兼容接口为例：

1. 选服务商预设，或用「手动配置」。先核对**接口协议、服务地址和账号所属区域**，再填密钥。预设只填表，不会替你联网验证、购买服务或保存密钥。
2. 填显示名称和服务地址。远程接口要求 HTTPS；本机 `localhost`、`127.0.0.1`、`[::1]` 可用 HTTP。地址里不能带用户名、密码、查询参数或片段，服务端也不跟随重定向。应使用控制台给的 API 基地址，不要填登录网页。
3. 点「读取模型」或直接填**模型 ID**。填写可供调用的标识，不是模型的展示昵称。网关没有模型目录时，手填仍可以继续。
4. 看清新请求的去向与计费方式后，再点「测试连接」。成功时核对模型、耗时和可能返回的请求 ID。**测试不会自动保存，保存接口也不会代为测试。**
5. 点「保存接口」，检查开关。回到新建运行、访谈或会议的模型选择处，确认角色使用的是刚保存的接口。需要修改项目文件的「实现」角色请选择有工具能力的客户端。

### 表单中的 8 项预设

下表逐项对应[预设源码](../packages/web/src/lib/provider-presets.ts)，链接通往表单内的厂商资料。**地址和模型名仅表示项目预填值**，不是实时可用性承诺。请按自己的区域、工作空间、套餐与授权替换。

| 服务商 | 预填的服务地址 | 预填模型或需补充的内容 |
| --- | --- | --- |
| [Google Gemini](https://ai.google.dev/gemini-api/docs/openai) | `https://generativelanguage.googleapis.com/v1beta/openai` | `gemini-4-hydrogen` |
| [Kimi 国际站](https://platform.kimi.ai/docs/get-your-api-key) | `https://api.moonshot.ai/v1` | `kimi-k3.1-pro`；不要混用不同站点的凭据 |
| [小米 MiMo](https://platform.xiaomimimo.com/docs/en-US/usage-guide/passing-back-reasoning_content) | `https://api.xiaomimimo.com/v1` | `mimo-v2.5-pro` |
| [DeepSeek](https://api-docs.deepseek.com/) | `https://api.deepseek.com` | `deepseek-flash` |
| [通义千问（阿里云百炼）](https://www.alibabacloud.com/help/en/model-studio/compatibility-of-openai-with-dashscope) | 留空，从控制台复制完整兼容地址 | `qwen-plus` |
| [GLM（Z.AI 国际站）](https://docs.z.ai/guides/overview/quick-start) | `https://api.z.ai/api/paas/v4` | `glm-5.4` |
| [MiniMax 国际站](https://platform.minimax.io/docs/api-reference/text-openai-api) | `https://api.minimax.io/v1` | `MiniMax-M4` |
| [OpenRouter](https://openrouter.ai/docs/api/api-reference/chat/create-a-chat-completion) | `https://openrouter.ai/api/v1` | 留空，需指定模型；注意聚合网关的转发路径 |

所有预设初始选择 OpenAI Chat Completions 和流式输出。手动配置也可以选择 Anthropic Messages。切换到另一份预设会重新填表，清除刚才输入的密钥；编辑已保存接口时不会把原密钥回填到输入框。

### 核对协议与参数

| 设置 | 当前适配器行为 |
| --- | --- |
| OpenAI Chat Completions | 在基地址后请求 `/chat/completions`；提供密钥时使用 Bearer 认证 |
| Anthropic Messages | 在基地址后请求 `/messages`；提供密钥时使用 `x-api-key` |
| 单次时限 | 正常接口配置默认 240 秒，可填 30–900 秒。某些工作流会另设调用时限 |
| 输出 Token 上限 | 可填 64–32,768。留空时，OpenAI 兼容路径不主动指定，Anthropic 路径默认传 8,192；供应商仍可有更低限制 |
| 流式输出 | 默认开启。网关返回普通完整回复或流式解析报错时，可关闭再测 |
| 默认模型的思考参数 | 优先读取服务商目录。只有明确知道网关规范时才手填格式与档位 ID；这不会让模型公开内部推理全文 |

服务端会去掉末尾的 `/models`、`/chat/completions` 或 `/messages`，对只填根地址的接口通常补 `/v1`；官方 DeepSeek 根地址例外。自建网关若使用其他路径前缀，应填写完整前缀。

手动档位只针对配置的**默认模型**。可按协议选 `reasoning_effort`、DeepSeek 的 `thinking` 与档位、Anthropic 的 `output_config.effort`，或网关的 `enable_thinking` 开关。开关只用 `off`、`on`。选手动格式时填写 1–12 个不同档位 ID，用逗号或空格分隔；服务商不支持时不要强填。

### 读取、测试与正式任务的区别

- **读取模型**会向目标接口请求 `/models`，整体限时 12 秒；Anthropic 目录按游标最多读取 10 页。若目录不可读而表单已提供默认模型和档位，可能只显示配置中的模型。此时不能把它当成厂商确认。
- **测试连接**会发送「请直接回复 OK。」这一短请求，可能计费。使用独立的 45 秒时限，向接口请求最多 256 个输出 Token；回复累计超过 2,048 个 UTF-16 代码单元会中止检查。通过表示成功读到非空正文，不要求逐字等于 OK，不证明正式任务的长上下文、档位或文件权限。
- **正式任务**使用所选角色和模型，还受全局并发与任务时限约束。排队中的请求先看「Agent 工作台 → 进行中的工作 → 全局模型并发」。真实失败时保留状态码、请求 ID 与调用时间，不把 API 密钥贴进事件说明。

## 密钥如何保存

- **Windows 桌面版**用当前 Windows 用户的 DPAPI 保护密钥。其他桌面系统依赖可用的系统密钥存储。保护范围是接口密钥，不代表日志、需求文本、整个目录或上游传输都被本地加密。
- **独立网页开发服务**没有桌面密钥代理。没有受保护记录时，新密钥可能以明文写进服务日志目录内的 `model-providers.json`。如果已有桌面保护的记录，不要尝试用网页服务绕过保护。长期密钥建议在桌面版配置。
- 原接口 ID、协议和规范化后的地址都匹配时，编辑时可留空沿用。更换地址或协议后要重新核对并输入新密钥；不能依赖旧服务的凭据。**不要用留空来撤销密钥。**
- 桌面版读取旧明文配置时会尝试原地迁移。无法解锁或保护不可用时，回到原桌面账号恢复系统保护，再重新录入；不要复制配置文件到公共位置。
- 临时不用可停用；「移除」后历史记录仍能读取，后续任务应重新选择接口。在工作台删除一条配置不会撤销服务商颁发的密钥。怀疑泄露时应在签发端撤销或轮换。

实现依据：[配置界面](../packages/web/src/components/agents/ModelProviderPanel.tsx) · [模型路由](../packages/server/src/model-routes.ts) · [请求和存储](../packages/server/src/model-providers.ts) · [桌面密钥代理](../apps/desktop/src/provider-key-broker.ts) · [Windows 当前用户保护](../apps/desktop/src/windows-provider-key.cs)
