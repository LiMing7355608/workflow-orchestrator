# baseline/pages · 页面快照（T1）

状态：**未生成，待抓取**。本会话 shell 工具不可用（exit code 5），无法运行 Playwright；
且参考目录 F:\zhihu2\cankao 中**只有列表页（首页信息流）一个页面的参考材料**。

| 页面 | 命名规则 | 状态 |
|---|---|---|
| items（列表页，参考=知乎首页） | baseline/pages/items/desktop-viewport.png + desktop-fullpage.png + dom-metrics.json | 待 `node scripts/capture-baseline.mjs --capture --only items` |
| login（登录页） | 同上 | **无法生成**：无参考材料，已上报 PM（见 baseline/source/manifest-sources.md 缺失项） |
| item-detail（详情页） | 同上 | **无法生成**：无参考材料 |
| item-form（新建/编辑表单页） | 同上 | **无法生成**：无参考材料 |

dom-metrics.json 生成后包含：视口与 DPR、文档 scrollWidth/scrollHeight、关键节点（.AppHeader 等）的
getBoundingClientRect 与计算样式、页面字体族清单、图片清单及各自来源哈希（见 scripts/capture-baseline.mjs）。

依 T1 条款：在参考材料补齐或人工书面授权"以首页风格派生"之前，login/item-detail/item-form 的
视觉验收状态为"未验证"，不得编造截图或度量值。
