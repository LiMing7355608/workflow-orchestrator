# [主线自动测试 53140687339](https://github.com/LiMing7355608/workflow-orchestrator/actions/runs/53140687339)

仅保留失败用例名称和各包计数。

```text
(ubuntu-latest) packages/core test:       Tests  371 passed (371)
(ubuntu-latest) tests test:       Tests  8 passed | 1 skipped (9)
(ubuntu-latest) packages/web test:       Tests  851 passed (851)
(ubuntu-latest) packages/planner test:       Tests  71 passed (71)
(ubuntu-latest) packages/server test:  FAIL  test/run-native-continuity.test.ts > POST /resume resumes an interrupted legacy plan through the real API, with one saved draft, review still mandatory and zero model sends
(ubuntu-latest) packages/server test:       Tests  1 failed | 987 passed | 17 skipped (1005)
(windows-latest) packages/core test:       Tests  371 passed (371)
(windows-latest) packages/web test:       Tests  851 passed (851)
(windows-latest) tests test:       Tests  8 passed | 1 skipped (9)
(windows-latest) packages/planner test:       Tests  71 passed (71)
(windows-latest) packages/server test:  FAIL  test/app-runtime-prepared.test.ts > recognises an authenticated nested native package and binds the exact manifest
(windows-latest) packages/server test:  FAIL  test/app-runtime-prepared.test.ts > an explicitly requested existing-process connection cannot launch anything if the original process is absent
(windows-latest) packages/server test:  FAIL  test/pm-meeting-continuity.test.ts > keeps the trial plan and independent model grants through replanning and restart, never imports the meeting roster
(windows-latest) packages/server test:  FAIL  test/portable-demo.test.ts > portable path is opt-in, exact historical IDs, true downloadable bytes, query filtering; no historical mutations
(windows-latest) packages/server test:  FAIL  test/run-native-continuity.test.ts > POST /resume resumes an interrupted legacy plan through the real API, with one saved draft, review still mandatory and zero model sends
(windows-latest) packages/server test:  FAIL  test/supervisor-tools.test.ts > recoverable supervisor project deletion > pins the observed bytes, current grant and committed recovery; reports actual success and preserves raw evidence
(windows-latest) packages/server test:       Tests  6 failed | 982 passed | 17 skipped (1005)
```
