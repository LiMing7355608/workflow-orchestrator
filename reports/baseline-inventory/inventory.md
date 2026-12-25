# F:\zhihu2\cankao 参考目录盘点报告（T1）

- 盘点时间：2026-12-24（本地会话）
- 盘点人：质量与验收工程师（T1 主责节点）
- 状态：**目录可读，但参考材料覆盖不足 + 本会话执行环境受限，基线未冻结，暂停并回报 PM**（依据任务验收步骤 1 的"文件缺失时暂停并回报，不自行编造基准"条款）。

## 1. 目录文件清单

F:\zhihu2\cankao 共 3 个顶层条目（无子目录级的多版本冲突；仅 1 个页面存档）：

| 条目 | 类型 | 说明 | SHA-256 |
|---|---|---|---|
| `首页 - 知乎.html` | HTML（浏览器"网页，全部"另存的主文件） | `saved from url=https://www.zhihu.com/`，桌面版首页（Topstory 信息流），light 主题，共 64 行超长行 | **未计算**（见 §4 环境限制） |
| `首页 - 知乎_files\` | 资源目录（约 60 个文件） | 8 个 CSS（8759/main/9536/Carousel/report_modals/navbar-messages/navbar-notifications/user-hover-card/font.min.css）、10+ JS（react、react-dom SSR 产物、main.app、lib-*.app、vendor 等，后缀 `.下载`）、约 35 张图片（v2-*.jpg/png/webp/qhd、logo、图标 png）、hm.js/aria.js/zap.js 统计与无障碍脚本 | **未计算** |
| `首页 - 知乎.pdf` | PDF（浏览器打印/另存为 PDF 的整页渲染） | 与 HTML 同源同页的整页渲染存档（本会话模型不支持 PDF 输入，内容未目验） | **未计算** |

修改时间与文件字节数：本会话 shell 工具不可用（见 §4），`Get-ChildItem` 无法执行，逐文件修改时间与字节数**待补**。目录列表本身已通过只读目录读取确认，条目名与数量如上，无凭空条目。

## 2. 页面覆盖核对（对照 T1 要求：登录、列表、详情、新建/编辑）

| 待复刻页面 | 参考材料 | 结论 |
|---|---|---|
| 列表页（信息流首页） | `首页 - 知乎.html` + `_files` + `.pdf` | **有**。已登录态桌面版信息流：顶部 AppHeader（高 62px，内容 max-width 1338px，页面 min-width 1175px）、主栏 + 侧栏布局。可映射为 /items 的唯一视觉候选基准。 |
| 登录页 | 无 | **缺失**。目录内无 /login 任何截图、存档或 PDF。 |
| 详情页 | 无 | **缺失**。无 /items/:id（问题页/question 页）存档。 |
| 新建 / 编辑表单页 | 无 | **缺失**。无提问/回答编辑页存档。 |
| 404 / 空态 / 错误态 | 无 | **缺失**。目录内未包含任何异常态参考。 |

`首页 - 知乎.html` 头部实测证据（只读提取，非编造）：
- `<title>首页 - 知乎</title>`，`saved from url=(0022)https://www.zhihu.com/`
- `<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1">`
- `body` 类 `Topstory-body`，`aria-basefontsize="15"`（基准字号 15px）
- AppHeader CSS：`min-width:1175px`，内层 `.css-lgijre{height:62px;max-width:1338px;padding:0 20px}`，主色 `#1772F6`，文字色 `#121212`
- @font-face 三个网络字体（ZHVipFont、HYRunYuan-65S、HYXuanSong65S，指向 unpkg.zhimg.com）→ **离线快照不含字体文件**，截字体一致性须由 capture 脚本自托管处理

## 3. 结论与待决

1. 目录可读、无多版本冲突；但**只覆盖 1 个页面**，登录/详情/表单/异常态参考缺失 → 按任务条款暂停，不编造基准。
2. 参考是"网页另存"而非带视口/DPR 标注的设计稿，**基准视口未标注** → 候选组合只能按 CSS 布局实测推断并标"候选，待签"（见 docs/acceptance-baseline.md）。
3. 快照资源目录不含字体文件且 CSS 指向线上 CDN → 严格离线渲染须在抓取脚本中固定字体策略，已写入脚本设计。
4. 需要 PM/人工补充：登录、详情、新建/编辑、404/空/错误态的参考截图或允许以候选基线派生（须书面裁决），并对候选视口组合签认。

## 4. 本会话执行环境限制（必须如实记录）

- shell 工具在本会话全部返回 exit code 5 且无输出（含 `Get-Location`、`cmd /c echo`），无法运行 PowerShell/Node；glob/grep（ripgrep）同样 code 5。只读目录/文件读取、write/edit 可用。
- 因此本次**无法**：计算 SHA-256、复制文件到 baseline/source/、运行 capture-baseline.mjs 截图。manifest 中所有哈希字段以 `null` + `"status":"pending-hash"` 记录，截图文件未生成（不伪造）。待 shell 恢复后由本脚本一键补齐。
