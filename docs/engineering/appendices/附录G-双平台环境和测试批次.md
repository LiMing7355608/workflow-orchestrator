# 附录G  双平台环境和测试批次

## G.1 运行条件与计数

2026 年 12 月 31 日，Mac Apple Silicon。主线 89ebf6a 加本地兼容差异，pnpm 10.15.0。早期全仓命令使用系统 Node 26，后续服务端以 Node 24.24.0 复测。自动化使用隔离副本。下表按通过、失败、跳过分别记录，未取得结果的作业不填零。[S17、S19]

|批次|执行范围|通过 / 失败 / 跳过|解释|
|---|---|---|---|
|M1|pnpm -r test 中的 core、web|371 / 0 / 0 及 851 / 0 / 0|同轮跨包 7 / 1 / 1|
|M2|planner 单包|71 / 0 / 0|只验证规划器|
|M3|server 单包|987 / 2 / 17|Node 24，保留首次两项失败|
|M4|server 指定七文件|76 / 0 / 0|含恢复与打包，不能与 M3 累加|
|M5|e2e 单包复测|8 / 0 / 1|规范测试根路径后执行|
|W1、U1|Windows 与 Ubuntu|待取得|同 SHA 的 CI 取证时排队|

## G.2 如何复跑专项

在隔离副本完成依赖安装与构建，核对 node -v、pnpm -v 及 opencode --version。在 packages/server 下执行 pnpm exec vitest run，参数使用下列七个 test/ 目录中的 .test.ts 文件，并设置 --minWorkers=1 --maxWorkers=2。

run-native-continuity、app-runtime-prepared、model-deadline、portable-demo、supervisor-cli、delivery-actions、app-runtime-environment 分别通过 9、9、1、1、47、5、4 项。详见随文证据摘录。

跳过项保留在分母中。外部依赖与平台不一致会改变可运行集合。Node 26 下的 HTTP 超时场景与 Node 24 下结果不同，尚未用单变量实验排除其他因素。

## G.3 跨平台能力矩阵

“声明”指源码或手册有对应路径。“本机”仅指这台 Apple Silicon 设备。Windows 和 Mac 主线均未在此次复核中取得完整同版实机验收记录。

|能力|Windows 主线|Mac 原始主线|Mac 本地修订|
|---|---|---|---|
|安装与构建|需 C# 助手编译器|Node 与 pnpm 脚本|安装、构建、类型检查通过|
|网页工作台|支持脚本启动|支持脚本启动|页面与健康接口 200|
|CLI 探测|需实际安装|受启动环境影响|OpenCode 1.19.6 就绪|
|模型调用|需授权和账号|需授权和账号|未发送真实模型请求|
|工作树|Git，关注短路径|Git，关注真实路径|隔离测试，跨机待核|
|应用预览|按项目配方|按项目配方|上轮 Vite、FastAPI 启停，见记录|
|静态成果打包|按平台打包|需发现 Node 和 npm|测试生成 .app、ZIP 并校验|
|历史浏览|启动脚本与命令|pnpm showcase|接口返回一会两运行|
|固定展示启动|仅该平台有入口|平台保护拒绝|保留拒绝，未模拟成功|

## G.4 本地变更清单

packages/server/src 下 app-runtime-environment.ts 增补 Homebrew 探测与链接解析，delivery-packager.ts 复用 npm 定位。环境测试增加外部链接样例。packages/server/vitest.config.ts 与 tests/test/run-lifecycle.test.ts 统一临时目录。两个 .command 脚本和本机工具链在仓库之外。本次文档提交不发布这些修改。
