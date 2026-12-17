# 构建与验收

在仓库根目录运行。已安装依赖时，先用 `corepack pnpm -r build` 更新跨包编译产物，再用 `corepack pnpm -r typecheck` 和 `corepack pnpm -r test` 验证类型与行为。

| 核验范围 | 建议入口 | 能核对什么 |
| --- | --- | --- |
| 核心与服务端 | `packages/core`、`packages/planner`、`packages/server`、`tests` 的测试 | 任务图投影、规划与调度、审批、历史恢复、事件流、交付验收；默认使用模拟执行 |
| 前端 | `corepack pnpm --filter @orchestrator/web test` | 首页、新建运行、运行记录、任务拆解、编排图、四泳道、事件流、监控、会议、方案中心、Agent 和模型设置的组件与数据状态 |
| Windows 桌面资源 | `node scripts/verify-desktop-resources.mjs "<安装目录>"` | 当前构建与安装包的启动动画、图标、密钥保护程序、主进程、预加载、网页和服务文件是否一致，运行依赖是否完整 |
| Windows 桌面交互 | `node scripts/verify-desktop-design.mjs "<exe 路径>" "<截图目录>" after` | 用安装的可执行文件及隔离数据，检查页面、图表、键盘操作、并行任务定位、错误与恢复路径，不读取正式运行数据 |
| 桌面依赖冻结 | `node --test apps/desktop/scripts/production-graph.test.mjs` | 防止打包载入外部依赖、错误 SDK 版本或缺失入口 |

只核对新建运行的 PM 选模：运行 `node scripts/verify-desktop-design.mjs "<exe 路径>" pm-only`。此项在 1360 和 960 像素窗口检查唯一入口，使用隔离回放校验授权后才能创建运行，不调用真实模型。

验证统一的 PM 对话：运行 `node scripts/verify-desktop-design.mjs "<exe 路径>" pm-dialogue`，检查 1360 和 920 像素窗口的 Agent 只读历史与任务转问。另用 `pm-meeting-trial` 从会议试运行入口开始，检查冻结分工、授权模型和禁止绕过 PM 的服务端边界。两项均为隔离回放。

用 `lop-motion` 在桌面程序检查加载中的 Lop、任务计数不虚增、真实完成目标之间的过渡帧，以及减少动态效果模式的即时到位。

验证运行与预览：在 Windows 用 `node scripts/verify-desktop-design.mjs "<exe 路径>" run-preview-live`，从真实桌面界面核对授权、归档版本、可点击的内嵌应用、控制台、重启和停止。用 PowerShell 设置 `$env:WORKFLOW_RUNTIME_DESKTOP_FULLSTACK="1"` 后运行同一命令，可另外核对真实 Vite 构建和内嵌页面点击后调用 FastAPI。全栈模式需要本机 Node.js + npm、Python 3，并从官方 npm / PyPI 源向隔离临时环境安装合成样例依赖；不使用正式交付数据。

独立的桌面交互验收脚本请使用 Node.js 22 或更新版本（推荐 24）；Windows 或 Ubuntu 的 CI 构建通过不等于做过桌面交互验收。

桌面资源校验应在同一次构建后运行。Windows 原生工具由编译器生成，重新编译会改变二进制哈希；用上次安装的二进制与本次构建直接比较，不能证明源码发生变化。

`launch.mjs` 用于本地启动，`benchmark-dispatch.mjs` 与 `benchmark-role-chat.mjs` 用于专项基准（`benchmark-role-chat.mjs` 仅针对保留旧角色写入界面的历史版本），`verify-snake-browser.mjs` 用于登记过的贪吃蛇交付包。自动验收不会替代真实供应商账号、系统环境差异和完整人工视觉审查。
