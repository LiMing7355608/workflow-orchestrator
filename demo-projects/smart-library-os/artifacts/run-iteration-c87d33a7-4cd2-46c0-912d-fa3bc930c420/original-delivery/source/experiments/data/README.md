# experiments/data — 试运行数据实验（trial-data-experiments）

验证 I-R2-3 / I-R6-2（固定种子规模与跨环境复现）、I-R3-1（固定快照日/截止时刻/逾期口径）、
I-R1-1 / I-R3-2 / I-R3-4（五态库存、三态借阅、遗失联动、单馆多阅览区守恒）。

## 文件

| 文件 | 作用 |
| --- | --- |
| `generate_trial.py` | 固定种子顺序事件生成器（v1.1.0）：`python -m experiments.data.generate_trial --seed 20261228 --as-of 2026-11-30T23:59:59+08:00 --output <路径> [--force] [--json-out <清单>]`。按 `backend/trial_schema.sql`（11 表 + `trg_reader_loan_span` 触发器 + 22 索引）建表，默认生成 10000 书目 / 50000 册件 / 20000 读者 / 300000 借阅（另约 60 万条状态流水）；loan 插入触发 `reader_loan_span`，`daily_loan_agg` 按与后端 `_bump_daily_agg` 同口径重建，建索引后执行 `ANALYZE`。输出生成环境、核心表行数、规范化内容哈希（v2，9 张表，规则见 `common.HASH_RULE`）、空筛选与零分母清单。默认不覆盖已存在文件。归还时刻限制在 08:00–23:59:59（+08:00），避免 SQLite `date(returned_at)`（UTC）与业务日口径歧义（见报告 `upstreamFindings.UF-01`）。 |
| `check_invariants.py` | 不变量检查：`python -m experiments.data.check_invariants --db <路径> [--expect-formal] [--json-out <路径>]`。37 条规则（REF/DOM/TIM/ORD/QUOTA/ID/CNT/HIS/CON/AGG/REC）：引用、业务顺序、额度、模拟身份、状态流水回放、全馆/阅览区/分类/书目守恒、on_loan⇔active 双向、遗失级联、逾期不重复计库存、归还时刻不落 00:00–07:59 业务日歧义窗口（TIM-03）、`daily_loan_agg` 与 `reader_loan_span` 对明细重建一致（AGG-01/02），以及直接 SQL vs `backend.library.StatsService`（`metric_value` / `ratio` / `copy_status_counts` / 明细 `detail`）同库对账与后端 `conservation()`。 |
| `compare_candidates.py` | 隔离夹具对照：`python -m experiments.data.compare_candidates --formal-db <正式库> --work-dir <目录> [--json-out <路径>]`。含边界夹具（10 册/7 借阅）与库存夹具（7 册/4 借阅）+ 孤儿状态注入副本；内部以 `TRIAL_FAKE_NOW` 子进程伪设时钟（快照日前/当日/截止后/跨年）重算候选 A/B/C 与后端统计方法，并验证截止时刻 23:59:59 可借、次日 00:00:00 返回 422。 |
| `run_experiments.py` | 一键复跑：在两个干净临时目录并行生成两次 → 不变量检查 → 候选规则对照 → `backend.main:app` 读取核验（TestClient，含修订后 filterModel：无筛选全 OK、带时间窗/readerType 时逐条 FILTER_NOT_APPLICABLE、健康比率、明细 bucket 下钻、空筛选/零分母）→ 抽样并写出 `reports/trial/data-experiments.json`。 |
| `common.py` | 常量、规范化内容哈希（v2）、schema 完整语句拆分（支持触发器）、`populate_daily_loan_agg`、环境信息、原子 JSON 写入。 |

## 生成库供后端/集成读取

```powershell
python -m experiments.data.generate_trial --seed 20261228 --as-of 2026-11-30T23:59:59+08:00 --output data/library.db
$env:LIBRARY_DB_PATH = "data/library.db"
python -m uvicorn backend.main:app --host 127.0.0.1 --port 8000
```

生成库 `dataset_meta` 写入 `datasetId / dataLabel=模拟数据 / seed / generatorVersion / snapshotDate /
cutoffAt / asOf / timezone / scale=formal / windowStart / windowEndExclusive / counts / contentHash /
emptyFilters / zeroDenominatorFilter / hashRule / simulationStats`。库内同时含触发器维护的
`reader_loan_span` 与按明细重建的 `daily_loan_agg`，可直接被返工后的后端统计模块读取。
`backend.library` 的 `AS_OF` 常量为候选截止时刻 `2026-11-30T23:59:59+08:00`，用其他 `--as-of`
生成时同库对账将被跳过并在结果中注明原因。

## 证据与边界

- 生成库、夹具、伪时钟探针输出默认放在系统临时目录 `library-data-experiments/`（`run_a/`、`run_b/`、`compare_work/`），
  报告 `reports/trial/data-experiments.json` 记录路径、命令、版本、行数、哈希、规范化规则、抽样键、差异明细、
  边界实值、候选规则差异、孤儿注入命中规则、派生聚合核对值与待跨机复验记录。
- 跨机复现结论为 **pending**：需在客户确认的干净参考机（尚未提供）重跑生成器并比较
  `contentHash` 与 `tableHashes`（预期值写入报告 `pendingCrossMachine[PCM-01]`）。
- A-03/A-04/A-07/A-08 仍为试运行假设，报告只给出可复核的实值与候选差异，不代替人工裁决。
- 上游口径发现见报告 `upstreamFindings`：`UF-01`（SQLite `date()` UTC vs `+08:00` 业务日，数据侧已规避并建议后端修复）、
  `UF-02`（新增派生表与哈希 v2 升级）。
