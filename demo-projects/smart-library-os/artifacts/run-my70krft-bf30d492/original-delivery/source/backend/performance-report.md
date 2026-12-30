# 试运行性能复验报告（正式规模 · 开发机参考值）

> 状态：TRIAL REFERENCE（A-16）。本报告为**开发机参考值**，不作验收依据；参考机
> （四核 / 8 GB 内存 / SSD，I-R2-3 / P-01）未确认前不产生正式性能结论。
> 对应返工项：trial-backend「正式规模数据集下汇总类接口严重超阈」。
> 原始样本：`backend/perf_trial.json`（每组 300 个正式样本，逐样本记录）。
> 生成方式：`python -m backend.perf_trial benchmark --db <正式库路径> --report backend/perf_trial.json`

## 1. 数据集（本轮自行生成，可复现）

| 项 | 值 |
| --- | --- |
| 生成器 | `backend/perf_trial.py`（`python -m backend.perf_trial generate --output <路径>`） |
| 种子 | 20261228（固定） |
| 规模 | 书目 10000 / 馆藏册 50000 / 读者 20000 / 借阅 300000（计划书 G-6） |
| 状态流水 | 592,371 条（借出 + 归还/遗失事件回放，事件按册有序） |
| 时间窗 | 2023-12-01 至 2026-11-30（36 个完整月，业务时间带 +08:00，不越过截止时刻） |
| datasetId | trial-formal-perf-v1，scale=formal，snapshotDate=2026-11-30 |
| 守恒 | copyTotal=50000=sumOfStatuses；openLoanCount=8129=onLoanCopyCount；balanced=true |
| 生成耗时 | ~217 s（含索引构建与 ANALYZE） |

约束与夹具一致：同册任一时刻至多一笔 active 借阅（部分唯一索引）、读者并发借阅
不超上限、借出不早于登记/注册、归还不早于借出、台账按册可回放。

## 2. 压测协议（计划书 T8 / run-protocol §6 V-10）

- 单本机用户，HTTP 回环（127.0.0.1 临时端口），httpx 同连接顺序请求；
- 每组**预热 2 轮 + 正式 3 轮，每轮 100 次**；
- p95 按**正式样本（n=300）升序最近秩**计算（`ceil(0.95×n)=第 285 个`）；
- 记录每组全部原始样本、p50 / p95 / max / mean（见 perf.json）。

## 3. 结果（本轮实测，开发机）

判定阈值（G-7 / I-R2-3）：汇总筛选类 p95 ≤ 500 ms；明细分页 p95 ≤ 300 ms。

| 查询组 | p50 (ms) | **p95 (ms)** | max (ms) | 阈值 | 判定 |
| --- | ---: | ---: | ---: | ---: | --- |
| cards_full（不传窗口） | 198.2 | **212.6** | 231.0 | 500 | ✅ |
| cards_window（2026-11） | 31.1 | **43.2** | 189.5 | 500 | ✅ |
| cards_stock（时点族） | 61.2 | **71.1** | 84.1 | 500 | ✅ |
| inventory_none（全馆守恒） | 194.4 | **218.2** | 470.9 | 500 | ✅ |
| inventory_zone（groupBy=zone） | 250.4 | **276.4** | 524.7 | 500 | ✅ |
| details_window（2026-11 分页） | 15.9 | **32.3** | 62.9 | 300 | ✅ |
| details_full（全窗分页） | 89.5 | **100.0** | 423.8 | 300 | ✅ |
| details_copy（状态下钻） | 40.5 | **50.4** | 194.7 | 300 | ✅ |
| trend_window | 10.8 | **24.0** | 29.1 | 500 | ✅ |
| trend_full（36 个月桶） | 140.8 | **155.9** | 178.7 | 500 | ✅ |
| heatmap_window | 287.1 | **307.1** | 520.3 | 500 | ✅ |
| ranking_window | 15.4 | **31.4** | 35.7 | 500 | ✅ |
| health_window | 9.9 | **22.5** | 27.7 | 500 | ✅ |

**结论（参考值）**：13 组全部达标；汇总类最差 p95 = 307.1 ms（heatmap_window），
明细分页最差 p95 = 100.0 ms（details_full）。对比返工前实测（cards ≈ 4640/4583 ms、
inventory ≈ 11720/10407 ms、details 366/350 ms、trend_full 曾达 12.8 s），
汇总类改善约 15~40 倍，明细改善约 3~7 倍。

## 4. 优化措施（与本次返工项对应）

1. **动态 JOIN**：统计 SQL 按筛选条件决定是否连接维表；无筛选时只扫事实表
   （此前每个窗口指标都做 loan⋈copy⋈book⋈reader 四表连接，300k 行 ×4 表是
   cards 超阈的主因之一）。
2. **覆盖/部分索引**（trial_schema.sql）：
   - `idx_loan_loan_at_reader (loan_at, reader_id)`、`idx_loan_returned_at_reader`、
     `idx_loan_return_flags (returned_at, status, returned_on_time)`——归还侧计数
     与 `returned_on_time` 生成列判定全部索引内完成（此前 `date(returned_at)×due_date`
     与 status 判定逐行回表，289k 行 ≈ 350-480 ms）；
   - `idx_loan_active_due (due_date, loan_at, reader_id) WHERE active`——逾期计数
     73 ms → 2.7 ms；
   - `idx_copy_cover (registered_at, status, copy_id, zone_id, book_id, status_updated_at)`——
     库存汇总 / 状态计数 / 状态下钻免回表（此前 50k 册逐行回表 ≈ 370-430 ms）；
   - `idx_history_replay (copy_id, business_at, event_id, to_status)`——台账末事件
     判定索引内完成；
   - `idx_loan_page_loan_at / idx_loan_page_returned (…DESC, loan_id ASC)`——明细分页
     稳定排序直接走索引，避免整窗排序；
   - 部分索引不带参数化 WHERE 谓词（SQLite 无法从参数化比较证明 NULL 语义，
     实测会导致覆盖索引被弃用，改用全量索引）。
3. **按日聚合 `daily_loan_agg`（WITHOUT ROWID）**：借出/归还计数按
   业务日 × 阅览区 × 分类 × 读者类型物化，借出、归还、按期/逾期归还四个窗口
   计数以及趋势分桶、分类排行改为聚合求和；**与业务写同一事务增量维护**
   （INSERT 分支同样携带增量——曾因 INSERT 恒为 0 丢失首笔计数，已修复并补回归测试
   `test_daily_agg_follows_write_transactions`），可按明细重建（RC-1/RC-5）。
   weekday 下钻仍走事实表（聚合粒度不含星期）。
4. **active_reader 快速路径**：`reader_loan_span`（触发器增量维护 first/last loan_at）
   使「读者在窗口内有借阅」判定等价于 `last_loan_at >= start AND first_loan_at < end`
   （RC-2 语义等价），去重计数不再全窗 DISTINCT；带维度筛选时回退事实表查询。
5. **守恒校验改为增量维护**（审查意见「库存守恒回放不得成为首屏瓶颈」）：
   - 写路径每笔迁移/借还后在同事务内断言「台账回放末状态 == copy.status」
     （`_assert_ledger_replay`，单册索引查询）；
   - 读路径按「最新事件序号」缓存校验结果（进程内、跨连接共享，序号变化即重验），
     复验仅执行两次每册索引探测（无晚于 status_updated_at 的事件；末事件 to_status
     == copy.status），不再做全量台账回放（全量回放曾达 ~10 s）；
   - 口径说明：计数项（copyTotal/openLoanCount/onLoanCopyCount）始终实时聚合，
     仅台账一致性探针按序号增量缓存；任何直接 SQL 写入事件都会改变序号并触发重验。
6. **ANALYZE**：种子与正式生成器在装载后执行（正式规模下无统计信息时查询计划器
   会弃用覆盖索引，实测是 trend/return 侧慢查询的直接原因）。
7. **单次扫描组合取值**：cards 的四个窗口计数一次聚合扫描取回；
   loans_per_active_reader 复用已算分子/分母（此前重复全窗计算）。

## 5. 已知边界（如实记录）

- 本报告全部样本来自开发机（非参考机），按 A-16 仅作参考；正式结论须在确认的
  四核 / 8 GB / SSD 参考机上按同一脚本与协议复测（P-01 / V-10）。
- `heatmap_window` p95 = 307 ms，为全部组中最差；其查询按事实表逐行计算
  阅览区 × 星期（窗口 ~10k 行），若参考机上超阈，可按日聚合扩展星期维度后复测。
- `details_full`（不传窗口的全窗明细分页）p95 = 100 ms；`details_window` p95 = 32 ms。
- 伪设系统时钟的四组对照（V-06）与浏览器首屏指标（首屏数据 ≤2 s、可交互 ≤3 s、
  筛选重绘 ≤1 s）不在本节点范围，留待相应实验节点。
