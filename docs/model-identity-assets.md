# 模型卡片标识与素材来源

核验日期：2026-12-27。模型卡片从实际调用回执或配置里的完整模型 ID 提取**名称**，不验证运行网关背后的实际模型、厂商认证或账号权限。接入客户端与连接渠道仍单独显示在下方“来源”行。Workflow Orchestrator 为独立产品，与厂商不存在本页面所暗示的合作、赞助或背书。

优先级（最新用户要求）：官方模型家族品牌图 → 厂商公开模型组织头像 → 本地识别图案。具体版本名称保持准确，但同一模型家族统一品牌识别，不再按版本显示独立模型文档图。无匹配模型名称时不根据 CLI 名称猜测。只用完整原图和本地文件，素材不执行代码、不热链、不改变请求参数。鼠标提示明确区别模型图、家族图与厂商头像；缺图及强制高对比模式回退到独立字符或通用图形。

本轮为用户要求的本机描述性模型识别，使用厂商自己公开发布的身份资料图，不代表取得全部品牌、版权或再分发许可。所有商标、图形归原权利人；向公众发布或商业发行该版本前须重新核对各权利人具体使用许可。不要用于项目自身 Logo、宣传背书或商标注册。

## 当前 GPT、Claude、Gemini 家族官方品牌图

按用户提供的白色 OpenAI Blossom / 深炭灰背景参考，所有 GPT 版本统一使用官方白色 Blossom（包括 Luna、Astra、Sol、Terra 等），只在名称行展示具体型号，与底部 Codex / OpenCode / DeepSeek Harness 等真实 CLI 标识独立。

| 家族 | 原始文件及官方来源 | 尺寸 / 字节 | SHA-256 |
|---|---|---|---|
| GPT | OpenAI [官方品牌档案](https://openai.com/brand/) [ZIP](https://cdn.openai.com/brand/openai-logos.zip)，内部 OpenAI-logos/SVGs/OAI_OpenAI-Blossom_White.svg，原样保存 openai-blossom-white.svg | 716×716 / 2415 | 01d158767c4eec0e47bd617e67759c33da0accd1438be1a8d29dfdb99ce87285 |
| Claude | Anthropic [官方新闻页媒体包](https://www.anthropic.com/news)，[ZIP](https://assets.claude.com/ae59ca4ca194dac9c9dc3bc78c5829468cb0e8af.zip) 内 Anthropic media resources/Anthropic logos/Claude logos/3 Claude Spark/SVG/Claude Spark - Clay.svg，原样保存 claude-official-spark.svg | 94×94 / 2580 | 6d53db4be375e899c937c26cf16684a80d6e869b1928d72b37748bef2560e219 |
| Gemini | Google [官方品牌资料页](https://knowledge.workspace.google.com/admin/getting-started/brand-your-internal-communications-with-google-workspace)，原图 [Gemini SVG](https://knowledge.workspace.google.com/static/images/icons/product/gemini.svg)，原样保存 gemini-official-brand.svg | 192×192 / 252572 | 9a29ed5bb1428a000d4b3fa551c6f9fd4201684b46c55de140931d0632517d31 |

保留完整官方原图、原比例及颜色，无 SVG 脚本、外部引用或后续网络请求，Gemini 原图内部嵌入 PNG 数据自包含。OpenAI 使用炭灰色底板和原始白色稿，完整比例缩放透明画布使小尺寸清晰；不修改图案路径、不滤镜变色、不裁剪。Claude 不再使用 Anthropic 字母组织头像；Gemini 不再使用通用 Google G，采用对应产品官方星彩标。本次仅用于用户本机准确识别，公开再分发品牌资产权限未核实，不声称取得厂商授权。

## 旧 GPT 模型资料图（保留来源审计，不再参与显示）

以下均来自 OpenAI [官方模型目录](https://developers.openai.com/api/docs/models) 的同名原始 PNG；原文件 128×128，不裁剪、重绘、变色或替换其它模型。此前用于精确版本 ID；现用户要求家族统一品牌，因此下列素材保持存档但不再参与任何活跃显示。参见 [OpenAI 品牌指南](https://openai.com/brand/)；模型资料图用于本地描述性识别，独立公开再分发授权未核实。

| 原始文件 (位于 public/model-marks) | 官方原图 | 字节数 | SHA-256 |
|---|---|---:|---|
| gpt-6-luna.png | [原图](https://developers.openai.com/images/api/models/icons/gpt-6-luna.png) | 23024 | `c4efda73566d8656d013d0f29c0d5e337298eb636a4834773e1305239098befd` |
| gpt-6-astra.png | [原图](https://developers.openai.com/images/api/models/icons/gpt-6-astra.png) | 27083 | `f445f49e52366ca3de6ba5b989c3caa35cd4331d17390dc702ea83c1f3f36a82` |
| gpt-6-sol.png | [原图](https://developers.openai.com/images/api/models/icons/gpt-6-sol.png) | 29466 | `66037b5d678ab60bcb2c203c8ffe02d1105fc93074b47dcdcf1f1fb559e83013` |
| gpt-6.1-sol.png | [原图](https://developers.openai.com/images/api/models/icons/gpt-6.1-sol.png) | 26146 | `efe5892df69860f2d44a97920c5e7bd797ddf1f92b23f31a224538bd2698f576` |
| gpt-6.1-terra.png | [原图](https://developers.openai.com/images/api/models/icons/gpt-6.1-terra.png) | 10584 | `16af77612c26d31d39308bbb5ee99c47d4fc45d953a170fbab4ae7472c5e37c3` |
| gpt-6.2-astra.png | [原图](https://developers.openai.com/images/api/models/icons/gpt-6.2-astra.png) | 18631 | `7895bda92c3333c51c0f6b3111844393eea92327a842154f88c32553c3b3cbbb` |
| gpt-6.2-sol.png | [原图](https://developers.openai.com/images/api/models/icons/gpt-6.2-sol.png) | 18147 | `6847194d5d911e4937fa5fb20727fa66ed9138a128597fa592a8bd4d1c21eb0a` |
| gpt-6.3-astra.png | [原图](https://developers.openai.com/images/api/models/icons/gpt-6.3-astra.png) | 27407 | `e65688fb62828ace64442e09a696648e5e951c2ade763c9f115dc365bde92716` |

## 官方公开模型家族图

| 家族 | 原始文件和出处 | Git blob | SHA-256 |
|---|---|---|---|
| DeepSeek | [deepseek-official-icon.svg](https://github.com/deepseek-ai/awesome-deepseek-integration/blob/main/docs/_logo%20svg/ICON.svg) | `2e4650aee9fd05f4681c426cdb74ee2aeff1fb07` | `b15083e3cbb398bd35619b758c43adc0a632efccc7e2d69f2481a860862910fe` |
| Kimi | [kimi-official-k-light.svg](https://github.com/MoonshotAI/Branding-Guide/blob/main/scenarios/04-k-only/k-only-light.svg) | `209edf3b9dac622a13ecb3f9facf27029e941745` | `937616746780d0c7c4bda92820db39f503f6a3e9b7cfebe438a5fb61b62d3991` |
| Qwen | [qwen-official-icon.svg](https://github.com/QwenLM/Qwen-MM-Plugins/blob/main/src/capabilities/video-edit/skill/assets/images/qwen-icon.svg) | `945da628057c3d24380130e826ed4a2cadd02e82` | `5bd37a2a98f32c73b133d64abe10962141a9555905c8e1d9b826e0b18d9e4d5e` |
| GLM | [glm-official-logo.svg](https://github.com/zai-org/GLM-4.5/blob/main/resources/logo.svg) | `3c9d247911fc31d2e29ef4f40c017c16d78d7a38` | `e60742a0b37f805e654249dedb7b6ca11c785a60a2dd9ae33864668dce217693` |

- DeepSeek：[官方品牌指南](https://github.com/deepseek-ai/awesome-deepseek-integration/blob/main/docs/_logo%20svg/guidelines.md) 允许实际集成的必要描述性展示。保留原始 2009 字节。
- Kimi：[Moonshot 官方 Branding Guide](https://github.com/MoonshotAI/Branding-Guide/blob/main/index.html) 提供 light/mono 等下载场景，本地浅色面板使用原样 K-only light 图，黑色 K、蓝色点，保留原始 24×25 比例；不是 K3 的专属图。
- Qwen：[Qwen-MM-Plugins Apache-2.0 许可](https://github.com/QwenLM/Qwen-MM-Plugins/blob/main/LICENSE)；上游公开项目中的原样蓝色 Qwen 图标，233×236 viewBox。另见 [Qwen 官方 Hub 对相同上游图标来源的声明](https://github.com/QwenLM/qwen-mm-plugins-hub/blob/main/THIRD_PARTY_NOTICES.md)。
- GLM：GLM-4.5 与 [GLM-5 官方模型仓库](https://github.com/zai-org/GLM-5/blob/main/resources/logo.svg) 发布的是相同 blob；采用原样完整 30×30 viewBox。[GLM-4.5 Apache-2.0 许可](https://github.com/zai-org/GLM-4.5/blob/main/LICENSE)。
- Qwen 和 GLM 版权归原权利人，Apache-2.0 项目的许可原文已随资源本地保留于 `licenses/qwen-apache-license.txt` 与 `licenses/glm-apache-license.txt`；第 6 节的来源说明例外不是厂商品牌授权。三份 SVG 已检查不含脚本、外部引用、事件处理器或 foreignObject。

## 厂商公开资料头像（非专属模型标）

这些是官方模型/开发者 GitHub 组织直接展示的完整公开头像，均为原样 200×200 PNG/JPEG，用真实厂商身份帮助辨别同一个 CLI 中的不同模型。不是独立模型 Logo、不是第三方绘制/CLI Logo，也不是经厂商审批的商标使用方案。不给图片套品牌字、剪裁、描摹或滤镜；标记为“官方组织公开头像（非模型专属图标）”。

| 厂商 / 名称范围 | 公开组织及头像原始文件 | 文件大小 | SHA-256 |
|---|---|---:|---|
| Meta / Muse Ember / Wonder / Spark / Glimmer | [官方组织](https://github.com/meta-models) · [meta-models-profile.png](https://avatars.githubusercontent.com/u/284106491?s=200&v=4) | 7948 | `b9f2f020f4afb26a8f2ef7e2c4552735d91731b129514f9ffcc95eda3cc3b565` |
| MiniMax / MiniMax M 系列 | [官方组织](https://github.com/MiniMax-AI) · [minimax-models-profile.jpg](https://avatars.githubusercontent.com/u/194880281?s=200&v=4) | 6139 | `05f6002860dd8a9f8b36d3118a672e4dedbdb7b66dca3bec22d39fba47186b21` |
| Anthropic / Claude（旧，未启用） | [官方组织](https://github.com/anthropics) · [anthropic-profile.png](https://avatars.githubusercontent.com/u/76263028?s=200&v=4) | 4668 | `27ae44d58321e6842de4d3b36bc2a197e1acf3faa39287286bab257d695fa003` |
| Google / Gemini（旧，未启用） | [官方组织](https://github.com/google-gemini) · [google-gemini-profile.jpg](https://avatars.githubusercontent.com/u/161781182?s=200&v=4) | 3559 | `b221b3f1df8546b4ce0dafd24a990fedb735dc9cdcefad79a1cf40b32a88e1ac` |
| OpenAI / 旧厂商头像（未启用） | [官方组织](https://github.com/openai) · [openai-profile.png](https://avatars.githubusercontent.com/u/14957082?s=200&v=4) | 4174 | `a4c36896a019505b19414a21f1c2faa1cbfad20af7df81ad09769040d395a9a5` |

- Muse Ember 1.1 来自 Meta，准确来源见 [Meta 官方模型页](https://dev.meta.ai/models/muse-ember) 与 [模型 ID 列表](https://dev.meta.ai/docs/models)，而不是 OpenCode 或 Llama。Meta 官方页面链接该模型组织。没有查明独立 Muse Ember glyph，故使用 Meta 公共模型组织头像，不称 Muse 专属图。
- MiniMax 官方 [M4 发布页](https://www.minimax.io/blog/m4) 的宽幅电影宣传图不适合小型模型卡片，因此使用官方模型组织头像而不是裁剪发布图或 MiniMax Code 标识。
- Claude 的公司来源为 Anthropic；Gemini 的真实模型组织来源为 Google，不混同 Gemini CLI 或第三方路由。Google Helium 及其他模型 ID 参见 [Gemini 官方 API 目录](https://ai.google.dev/gemini-api/docs/models)。
- 厂商品牌使用和服务条款：[Meta 品牌资源](https://www.meta.com/brand/resources/meta/company-brand/) 及 [API Terms 第7节](https://dev.meta.ai/legal/terms-of-service)、[Anthropic 商标指南](https://www.anthropic.com/legal/trademark-guidelines)、[Google 品牌资源](https://about.google/brand-resource-center/guidance/) 及 [Product icons 指南](https://partnermarketinghub.withgoogle.com/brands/google/branding-guidelines/how-to-show-googles-brand/)、[MiniMax Open Platform Terms IX](https://platform.minimax.io/protocol/terms-of-service)。这些条款限定商标授权及品牌使用；本轮是用户明确指定的本地模型资料识别，未宣称已获得厂商许可，公开发行前应按上述要求重新审查。
- 不明确的自定义别名仍显示本地中性标识，不冒充厂商官方标识。HY 的明确数字型号现在已核对腾讯混元官方来源并补全，见下节。

不改变既有 CLI 标识、自有 Lop 吉祥物和角色职业图标。

底部来源行与上方模型标识分层：根据实际执行回执或已配置的客户端 ID 使用项目既有本地 /logos/ 资源；CodeBuddy 历史 ID codebuddy 对应目录中的 workbuddy。不将模型 ID 或提供商名称用作客户端查找键，未知 API/缺失客户端使用中性连接标。图标仅辅助阅读，完整模型 ID、来源文本保持原样，无网络资源加载。


## Optical sizing calibration / 图标光学尺寸校准

The nine verified family/developer assets retain their original bytes and
aspect ratios; there is no redrawing, recoloring, or substitution of a CLI
symbol. A single model-mark frame defines the nominal square size and 26%
corner radius for each surface's density. The CLI remains an independent
13 px source-row icon; the role icon remains independent.

A 512×512 Chromium canvas audit measured actual foreground ink (alpha
coverage for transparent SVGs, white waveform/wordmark for MiniMax, and
blue infinity for Meta), preserving native proportions. The original
OpenAI Blossom is a pure-white hollow path on transparent canvas. Its
visible width/height is only 49.6% of the native image. The CSS charcoal
frame is not part of the asset and contains no Windows shortcut arrow.
The common clip rounds only empty or baked profile-background corners,
never the glyph or wordmark.

| Family | Original maximum ink span | CSS image box scale relative to the inner frame |
|---|---:|---:|
| GPT | 49.6% | 154% |
| MiniMax | 75.4% | 100% |
| Muse / Meta | 67.0% | 112% |
| DeepSeek | 100.0% | 74% |
| Claude | 99.6% | 76% |
| Gemini | 93.0% | 81% |
| Kimi | 95.9% | 79% |
| Qwen | 91.2% | 83% |
| GLM | 90.2% | 83% |

The production-browser tests measure the resulting visible long axis
against the common inner frame (72–79% tolerance), center the ink within
3.2%, and assert that recognizable pixels never cross the common rounded
boundary. The GPT test also verifies the source's actual pure-white
pixels and substantial hollow negative space. Manufacturer profiles
retain exact backgrounds and original full marks.


## 2026-12-27 模型图标库补全：Grok、腾讯混元 / HY、Mistral、Llama

本次仅扩展显示层，不修改 CLI、模型配置、连接、授权或服务实现。明确的型号 ID
（例如 opencode-go/grok-4.7）仍逐字保留在原始回执和详情中；卡片名称为
Grok 4.7。裸 flash / auto / grok / grok-build / 未知别名不冒认为实际模型。
Mistral Vibe 是客户端，不从其名称自动推断模型。HY4Flash 的紧凑拼写亦受支持。

| 家族及出处 | 实际内置的第一方原始文件 | SHA-256 |
|---|---|---|
| Grok，官方 [Grok 4.7 API 型号](https://docs.grok.com/developers/models/grok-4.7)，[产品官网](https://grok.com/product/download) 及 [官方开发文档](https://docs.grok.com/grok/overview) | [官方文档直接发布的 512×512 PNG](https://docs.grok.com/_next/static/media/icon.1vank6ubchqwu.png?dpl=4b21af98f6b6b7c7770db02c17414a30d60d8631)；26,839 B，grok-official-product-icon.png | bca19b268b0d98ec419c55a0a7cde8d2cfb0ac7fd5f7e1884b016ab4d513b037 |
| 腾讯混元 HY，[Hy4 flash 官方研究](https://hy.tencent.com/research/hy4-flash)、[Hy4.1 flash 官方仓库](https://github.com/Tencent-Hunyuan/Hy4.1-flash) | 官方页面直链 [logo.svg](https://cdn-front.hy.tencent.com/logo.svg)；31×30，2,853 B，hy-official-logo.svg | 564d1900032b018e8ffb4760608aa913a30d5a1717a6c1e72472395dfdd47e71 |
| Mistral / Devstral / Ministral 等，[官方品牌](https://mistral.ai/brand/) 与 [官方模型目录](https://docs.mistral.ai/models) | [官网同源品牌资源 PNG](https://mistral.ai/cms-media/api/documents/file/Mistral-Icon-Gradient-RGB.png)；648×648 透明 PNG，2,659 B，mistral-official-gradient-icon.png | e3426d84d7b2665ea6842aa39c62d25c11c046ce0a1ebd5faabf4683df5199ba |
| Meta Llama，[Meta 官方模型仓库](https://github.com/meta-llama/llama-models) | 复用此前核实的 Meta 官方组织头像 meta-models-profile.png（厂商标识，不声称 Llama 专用 Logo） | b9f2f020f4afb26a8f2ef7e2c4552735d91731b129514f9ffcc95eda3cc3b565 |

Grok 的产品官网与开发文档还直接发布了同一原始 favicon SVG（9,758 B，
SHA-256 c3db0dfaf760b702b8490c6cbefe07fd8bfe00db43cae6a0acccf768f44d6179）。
该 SVG 含 foreignObject，未内置；改选官方直接提供的安全 PNG 原件。
图形为真实当代白色斜线圆环，黑色圆角底为原图内容，不声称无底透明图，也不抠图。
当前 [开发方品牌规则](https://spacexsi.com/legal/brand-guidelines) 和
[公开品牌包](https://spacexsi.com/images/brand/spacex-logos-svg.zip) 的包内仅
SpaceXSI 公司符号与字标，无单独 Grok Logo；历史 xAI 官方资产包于核查时返回 403。
因此准确标为产品网站/官方文档发布的原始产品应用图标，不称品牌包专属商标授权。
Mistral 官网的原始品牌下载 CDN 直连返回 403，同一官网的公开 media 路径返回 200；
其品牌指南明确禁止在图标上加框、彩底、重新配色，故标识放在原色白色留白中，
无可见边框；水印变体降级到中性本地识别，不降透明度或修改该官方图形。

所有新增文件均于 2026-12-27 自第一方公开 HTTPS 来源核对，不运行远程图片请求；
保持原始文件字节、颜色和纵横比，只做客户端容器的视觉比例布局。Grok 原始白色墨迹
约 77.1% 画布，图像盒设为内框 98%；HY 原始图形约占满画布，78%；Mistral 原图
最大墨迹 86.4%，88%；Llama 与原 Meta 头像使用同一 112% 校准。
公开下载不等于无条件再分发商标权限；均只作实际模型名称的描述性识别，
不代表厂家合作、背书或授权。对外发布须复核当时的品牌约定。
