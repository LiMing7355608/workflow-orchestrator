# 2026-12-31 本机复核摘录

主线 89ebf6a 加附录 G 所列本地差异。以下为隔离测试日志摘录，移除本机路径、终端控制字符和无关输出。工作台只查询状态，无真实模型调用。

## 初次递归测试

```text
packages/core test:       Tests  371 passed (371)
packages/web test:       Tests  851 passed (851)
tests test:       Tests  1 failed | 7 passed | 1 skipped (9)
```

## 规划包

```text
Tests  71 passed (71)
```

## Node 24 服务端

```text
✓ test/supervisor-commands.test.ts (31 tests) 3346ms
✓ test/project-workflow.test.ts (17 tests) 30973ms
✓ test/opencode-pm-trace.test.ts (7 tests) 981ms
✓ test/supervisor-cli.test.ts (47 tests) 205ms
✓ test/embedded-pm-routing.test.ts (5 tests) 2093ms
✓ test/utf8-replacement.test.ts (2 tests) 236ms
FAIL  test/delivery-actions.test.ts > 交付启动脚本识别与 npm 桌面打包策略 > 真实通过 npm + Electron 桌面壳将静态交付一键打包为可运行桌面程序
FAIL  test/run-native-continuity.test.ts > POST /resume resumes an interrupted legacy plan through the real API, with one saved draft, review still mandatory and zero model sends
Tests  2 failed | 987 passed | 17 skipped (1006)
```

## 跨包复测

```text
Tests  8 passed | 1 skipped (9)
```

## 七文件专项

```text
✓ test/run-native-continuity.test.ts (9 tests) 1235ms
✓ test/app-runtime-prepared.test.ts (9 tests) 562ms
✓ test/model-deadline.test.ts (1 test) 639ms
✓ test/portable-demo.test.ts (1 test) 80ms
✓ test/supervisor-cli.test.ts (47 tests) 38ms
✓ test/delivery-actions.test.ts (5 tests) 27248ms
✓ test/app-runtime-environment.test.ts (4 tests) 19ms
Tests  76 passed (76)
```

## 应用预览初测，保留失败

```text
✓ installs a Vite + FastAPI app, builds, serves and stops it  99550ms
FAIL  test/app-runtime-prepared.test.ts > recognises an authenticated nested native package and binds the exact manifest
FAIL  test/app-runtime-prepared.test.ts > an explicitly requested existing-process connection cannot launch anything if the original process is absent
FAIL  test/portable-demo.test.ts > portable path is opt-in, exact historical IDs, true downloadable bytes, query filtering; no historical mutations
Tests  3 failed | 30 passed | 3 skipped (36)
```
