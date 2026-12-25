# baseline/source · 来源快照清单（T1）

- 目标：把 F:\zhihu2\cankao 中选中的基准文件复制为只读离线快照并记录 SHA-256。
- 状态：**部分受阻**。本会话 shell 不可用，无法执行复制与哈希计算；本文件先固化盘点清单、选中理由与待办。**未复制前，像素对比一律直接引用下表"来源路径"，不得引用线上页面。**

## 选中的基准文件（候选，待签）

| # | 来源路径（只读，勿改动） | 用途 | 对应待复刻页面 | SHA-256 |
|---|---|---|---|---|
| 1 | `F:\zhihu2\cankao\首页 - 知乎.html` | 首页（信息流）整页 DOM + 全部内联 CSS/SSR 结构，桌面版已登录态 | /items 列表页 | 待计算（pending-hash） |
| 2 | `F:\zhihu2\cankao\首页 - 知乎_files\`（约 60 个资源：8 CSS、JS、35 图片） | 页面完整外链资源，保证离线可渲染 | /items 列表页 | 待计算（逐文件清单见 manifest.json，本次因工具受限未填） |
| 3 | `F:\zhihu2\cankao\首页 - 知乎.pdf` | 同页整页渲染存档，作为人工盲审的"看着像"参照 | /items 列表页 | 待计算（pending-hash） |

选择理由：人工裁决 I-R1-1 / I-R1-2 明确基准来源为 `F:\zhihu2\cankao`（"按这个看"）。目录内唯一可用页面为知乎桌面版首页，对应任务范围的列表页；HTML+资源目录构成可离线打开的完整存档，PDF 作为人工目视副本。其余无其他候选文件，不存在版本冲突。

## 缺失项（暂停上报，不编造）

- 登录页、详情页、新建/编辑表单页、404/空态/错误态：**目录内无任何参考材料**。对应 baseline/pages 下的 login、item-detail、item-form 快照无法生成，需人工补充参考或书面授权以首页风格派生，否则相关页面的视觉验收标记为"未验证"。

## 复制与冻结待办（shell 恢复后执行）

1. `robocopy "F:\zhihu2\cankao" baseline\source\ /E`（保留只读属性）
2. `node scripts\capture-baseline.mjs --verify` 重算全部 SHA-256 并回填 baseline/manifest.json
3. 对 baseline/source\ 整目录设只读（`attrib +R /S /D`）
