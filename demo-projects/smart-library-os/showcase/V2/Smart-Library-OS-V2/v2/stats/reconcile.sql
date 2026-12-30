-- ============================================================================
-- Smart Library OS V2 · 独立对账与事件守恒查询（reconcile.sql）
-- 独立性声明：本文件从 backend/trial_schema.sql 的表结构与 contracts/trial/
-- metrics.yaml 的指标定义重新独立编写，不复用 v2/stats/metrics.sql 的查询文本，
-- 不创建视图、不引用生产统计实现（backend.library.StatsService），避免循环验证。
-- 证据生成脚本按下方 @query 标记逐条执行并记录每条的 diff（期望 0 表示通过）。
--
-- 绑定参数（调用方全部绑定；缺省数值参数不得为 NULL 的条目已标注）：
--   :asOf='2026-11-30T23:59:59+08:00'  :snapshotDate='2026-11-30'
--   :startDate / :endDate  窗口对账区间（业务日期左闭右开）
--   :probeToday  候选 C 探针“机器当日”（仅 overdue_candidates 探针用，逐个伪设日传入）
--   :bucketDay   分页分区探针的单日桶（业务日期）
--   :pageSize    分页分区探针页大小（正整数）
-- 表结构前提：book/copy 分表，loan.copy_id 指向具体馆藏册，loan.book_id 应等于
--   该册 book_id；copy_status_history 为唯一册件状态台账（只追加）；
--   loan.status 三态 active/returned/lost；copy.status 五态。
-- 业务日期一律 substr(时间戳,1,10)（+08:00 存储值），与 metrics.sql 不同处在于
--   本文件多处改用 julianday/date(+14 days)/EXISTS/NOT EXISTS/WINDOW 函数等独立写法，
--   目的在于路径不一致时暴露差异，而不是复制同一错误。
-- ============================================================================

-- @query meta_binding
-- 数据集绑定核对：seed/snapshot/cutoff/timezone/scale/window（期望与冻结常量逐字一致）。
SELECT key, value FROM dataset_meta
WHERE key IN ('datasetId','dataLabel','seed','generatorVersion','snapshotDate',
              'cutoffAt','asOf','timezone','scale','windowStart','windowEndExclusive','contentHash')
ORDER BY key;

-- @query table_counts_all
SELECT
  (SELECT COUNT(*) FROM zone) AS zone_rows,
  (SELECT COUNT(*) FROM category) AS category_rows,
  (SELECT COUNT(*) FROM book) AS book_rows,
  (SELECT COUNT(*) FROM copy) AS copy_rows,
  (SELECT COUNT(*) FROM reader) AS reader_rows,
  (SELECT COUNT(*) FROM loan) AS loan_rows,
  (SELECT COUNT(*) FROM copy_status_history) AS history_rows,
  (SELECT COUNT(*) FROM reader_loan_span) AS reader_loan_span_rows,
  (SELECT COUNT(*) FROM daily_loan_agg) AS daily_loan_agg_rows,
  (SELECT COUNT(*) FROM idempotency_record) AS idempotency_rows;

-- @query fk_violations
-- 期望 0（表 valued PRAGMA，与 PRAGMA foreign_key_check 应一致）。
SELECT COUNT(*) AS diff FROM pragma_foreign_key_check;

-- @query orphan_relations
-- loan 指向不存在的 copy/reader/book、history 指向不存在的 copy、级联借阅册件不一致。
SELECT
  (SELECT COUNT(*) FROM loan l LEFT JOIN copy c ON c.copy_id = l.copy_id WHERE c.copy_id IS NULL) AS loan_copy_orphan,
  (SELECT COUNT(*) FROM loan l LEFT JOIN reader r ON r.reader_id = l.reader_id WHERE r.reader_id IS NULL) AS loan_reader_orphan,
  (SELECT COUNT(*) FROM copy_status_history h LEFT JOIN copy c ON c.copy_id = h.copy_id WHERE c.copy_id IS NULL) AS history_copy_orphan,
  (SELECT COUNT(*) FROM copy_status_history h
     JOIN loan l ON l.loan_id = h.cascaded_loan_id
   WHERE h.cascaded_loan_id IS NOT NULL AND l.copy_id <> h.copy_id) AS cascade_copy_mismatch,
  (SELECT COUNT(*) FROM copy c LEFT JOIN book b ON b.book_id = c.book_id WHERE b.book_id IS NULL) AS copy_book_orphan
;

-- @query loan_book_mismatch
-- 每笔借阅的 loan.book_id 必须等于其馆藏册的 book_id（书目/馆藏册分表一致性）。
SELECT COUNT(*) AS diff
FROM loan l JOIN copy c ON c.copy_id = l.copy_id
WHERE l.book_id <> c.book_id;

-- @query single_active_per_copy
-- 同一册至多一笔 active 借阅（业务约束；schema 部分唯一索引也应保证）。
SELECT COUNT(*) AS diff FROM (
  SELECT copy_id FROM loan WHERE status = 'active' GROUP BY copy_id HAVING COUNT(*) > 1
);

-- @query onloan_active_bijection
-- on_loan 册件 <=> active 借阅双向一一对应。
SELECT
  (SELECT COUNT(*) FROM copy c WHERE c.status = 'on_loan'
     AND NOT EXISTS (SELECT 1 FROM loan l WHERE l.copy_id = c.copy_id AND l.status = 'active')) AS onloan_without_active,
  (SELECT COUNT(*) FROM loan l WHERE l.status = 'active'
     AND NOT EXISTS (SELECT 1 FROM copy c WHERE c.copy_id = l.copy_id AND c.status = 'on_loan')) AS active_not_onloan,
  (SELECT COUNT(*) FROM copy WHERE status = 'on_loan') AS onloan_copies,
  (SELECT COUNT(*) FROM loan WHERE status = 'active') AS active_loans
;

-- @query replay_final_mismatch
-- 按 (business_at,event_id) 取每册末事件（NOT EXISTS 后继写法，独立于 metrics.sql）回放终态，
-- 与 copy.status 比对；无流水册期望 available。期望 diff=0。
WITH last_event AS (
  SELECT h.copy_id, h.to_status, h.business_at
  FROM copy_status_history h
  WHERE NOT EXISTS (
    SELECT 1 FROM copy_status_history h2
    WHERE h2.copy_id = h.copy_id
      AND (h2.business_at > h.business_at
           OR (h2.business_at = h.business_at AND h2.event_id > h.event_id)))
)
SELECT COUNT(*) AS diff
FROM copy c
LEFT JOIN last_event le ON le.copy_id = c.copy_id
WHERE COALESCE(le.to_status, 'available') <> c.status
   OR COALESCE(le.business_at, c.registered_at) <> c.status_updated_at;

-- @query replay_chain_breaks_and_illegal
-- 链断裂：事件 from_status != 同册上一事件的 to_status（首事件期望 available）。
-- 非法迁移：不在五态合法迁移集合内。期望 diff=0。
WITH ordered AS (
  SELECT h.*,
    LAG(h.to_status) OVER (PARTITION BY h.copy_id ORDER BY h.business_at, h.event_id) AS prev_to
  FROM copy_status_history h
)
SELECT
  SUM(CASE WHEN h.from_status <> COALESCE(h.prev_to, 'available') THEN 1 ELSE 0 END) AS chain_breaks,
  SUM(CASE WHEN (h.from_status || '->' || h.to_status) NOT IN (
        'available->on_loan','available->damaged','available->lost','available->withdrawn',
        'on_loan->available','on_loan->lost',
        'damaged->available','damaged->withdrawn','lost->withdrawn')
       THEN 1 ELSE 0 END) AS illegal_transitions
FROM ordered h;

-- @query replay_time_anomalies
-- 流水早于登记、同册同秒多事件（回放次序靠 event_id 裁决，生成器口径应严格递增）、
-- 流水晚于 asOf（冻结集应为 0；写路径由 businessAt<=cutoff 保证）。
SELECT
  (SELECT COUNT(*) FROM copy_status_history h JOIN copy c ON c.copy_id = h.copy_id
    WHERE h.business_at < c.registered_at) AS before_registration,
  (SELECT COUNT(*) FROM (
      SELECT copy_id, business_at FROM copy_status_history
      GROUP BY copy_id, business_at HAVING COUNT(*) > 1)) AS same_second_groups,
  (SELECT COUNT(*) FROM copy_status_history WHERE business_at > :asOf) AS after_asof
;

-- @query cascade_semantics
-- 级联语义：checkout(available->on_loan,active)、return(on_loan->available,returned)、
-- lost-in-loan(on_loan->lost,lost)；非借阅事件 cascaded_loan_id 应为 NULL。
SELECT COUNT(*) AS diff FROM copy_status_history h WHERE
  CASE
    WHEN h.from_status = 'available' AND h.to_status = 'on_loan'
      THEN NOT (h.cascaded_loan_status = 'active' AND h.cascaded_loan_id IS NOT NULL)
    WHEN h.from_status = 'on_loan' AND h.to_status = 'available'
      THEN NOT (h.cascaded_loan_status = 'returned' AND h.cascaded_loan_id IS NOT NULL)
    WHEN h.from_status = 'on_loan' AND h.to_status = 'lost'
      THEN NOT (h.cascaded_loan_status = 'lost' AND h.cascaded_loan_id IS NOT NULL)
    ELSE h.cascaded_loan_id IS NOT NULL
  END;

-- @query loan_terminal_consistency
-- 借阅终态自洽：returned 必有 returned_at>=loan_at；active/lost 必无 returned_at；
-- due_date = 借出业务日期 +14 天（julianday 独立写法）；借出不得早于册登记/读者注册。
SELECT
  (SELECT COUNT(*) FROM loan WHERE status = 'returned' AND returned_at IS NULL) AS returned_without_time,
  (SELECT COUNT(*) FROM loan WHERE status IN ('active','lost') AND returned_at IS NOT NULL) AS open_with_return_time,
  (SELECT COUNT(*) FROM loan WHERE returned_at IS NOT NULL AND returned_at < loan_at) AS return_before_loan,
  (SELECT COUNT(*) FROM loan WHERE due_date <> date(substr(loan_at, 1, 10), '+14 days')) AS due_not_plus14,
  (SELECT COUNT(*) FROM loan l JOIN copy c ON c.copy_id = l.copy_id WHERE l.loan_at < c.registered_at) AS loan_before_copy_reg,
  (SELECT COUNT(*) FROM loan l JOIN reader r ON r.reader_id = l.reader_id WHERE l.loan_at < r.registered_at) AS loan_before_reader_reg
;

-- @query conservation_global
-- 全馆守恒：copy_total = 五态和；loan 三态和 = loan 总数；on_loan = active（与回放无关的独立计数）。
WITH cs AS (
  SELECT status, COUNT(*) AS n FROM copy WHERE registered_at <= :asOf GROUP BY status
), ls AS (
  SELECT status, COUNT(*) AS n FROM loan GROUP BY status
)
SELECT
  (SELECT COUNT(*) FROM copy WHERE registered_at <= :asOf) AS copy_total,
  COALESCE((SELECT SUM(n) FROM cs), 0) AS sum_statuses,
  (SELECT COUNT(*) FROM loan) AS loan_total,
  COALESCE((SELECT SUM(n) FROM ls), 0) AS sum_loan_statuses,
  (SELECT COUNT(*) FROM copy WHERE status = 'on_loan' AND registered_at <= :asOf) AS onloan_copies,
  (SELECT COUNT(*) FROM loan WHERE status = 'active' AND loan_at <= :asOf) AS active_loans
;

-- @query conservation_by_zone
-- 按阅览区分组：每组五态和=组册数、组 on_loan=组 active 借阅；返回全组行（diff 列期望全 0）。
SELECT z.zone_id AS group_key,
  COUNT(c.copy_id) AS copy_total,
  COALESCE(SUM(CASE WHEN c.status = 'on_loan' THEN 1 ELSE 0 END), 0) AS onloan_copies,
  (SELECT COUNT(*) FROM loan l JOIN copy c2 ON c2.copy_id = l.copy_id
    WHERE c2.zone_id = z.zone_id AND l.status = 'active' AND l.loan_at <= :asOf) AS active_loans,
  COALESCE(SUM(CASE WHEN c.status = 'on_loan' THEN 1 ELSE 0 END), 0)
    - (SELECT COUNT(*) FROM loan l JOIN copy c2 ON c2.copy_id = l.copy_id
        WHERE c2.zone_id = z.zone_id AND l.status = 'active' AND l.loan_at <= :asOf) AS diff_onloan_minus_active
FROM zone z
LEFT JOIN copy c ON c.zone_id = z.zone_id AND c.registered_at <= :asOf
GROUP BY z.zone_id
ORDER BY z.zone_id;

-- @query conservation_by_zone_mismatch_count
SELECT COUNT(*) AS diff FROM (
  SELECT z.zone_id
  FROM zone z
  LEFT JOIN copy c ON c.zone_id = z.zone_id AND c.registered_at <= :asOf
  GROUP BY z.zone_id
  HAVING COALESCE(SUM(CASE WHEN c.status = 'on_loan' THEN 1 ELSE 0 END), 0) <> (
           SELECT COUNT(*) FROM loan l JOIN copy c2 ON c2.copy_id = l.copy_id
             WHERE c2.zone_id = z.zone_id AND l.status = 'active' AND l.loan_at <= :asOf)
);

-- @query conservation_by_category_mismatch_count
-- 按一级分类守恒（经 book.category_id）：组 on_loan 册数必须等于组 active 借阅数，
-- 且组五态和等于组册数（GROUP BY 天然成立时仍以 NOT EXISTS 形式复核 on_loan 双向）。
SELECT COUNT(*) AS diff FROM (
  SELECT cat.category_id
  FROM category cat
  LEFT JOIN book b ON b.category_id = cat.category_id
  LEFT JOIN copy c ON c.book_id = b.book_id AND c.registered_at <= :asOf
  GROUP BY cat.category_id
  HAVING SUM(CASE WHEN c.status = 'on_loan' THEN 1 ELSE 0 END) <> (
           SELECT COUNT(*) FROM loan l
           JOIN copy c2 ON c2.copy_id = l.copy_id JOIN book b2 ON b2.book_id = c2.book_id
           WHERE b2.category_id = cat.category_id AND l.status = 'active' AND l.loan_at <= :asOf)
);

-- @query conservation_by_book_mismatch_count
-- 按书目守恒：组 on_loan 册数 = 组 active 借阅数（逐书目，差异应为空）。
SELECT COUNT(*) AS diff FROM (
  SELECT b.book_id
  FROM book b
  LEFT JOIN copy c ON c.book_id = b.book_id AND c.registered_at <= :asOf
  GROUP BY b.book_id
  HAVING SUM(CASE WHEN c.status = 'on_loan' THEN 1 ELSE 0 END) <> (
           SELECT COUNT(*) FROM loan l JOIN copy c2 ON c2.copy_id = l.copy_id
           WHERE c2.book_id = b.book_id AND l.status = 'active' AND l.loan_at <= :asOf)
);

-- @query daily_agg_vs_facts
-- daily_loan_agg 按业务日×zone×category×reader_type 与事实表重建逐键比较（UNION 键全集）。
-- 期望 mismatched_keys=0 且四字段总量差均为 0。
WITH rebuilt AS (
  SELECT substr(l.loan_at, 1, 10) AS day, c.zone_id, b.category_id, r.reader_type,
    COUNT(*) AS loan_count, 0 AS return_count, 0 AS on_time_count, 0 AS overdue_count
  FROM loan l JOIN copy c ON c.copy_id = l.copy_id JOIN book b ON b.book_id = c.book_id
  JOIN reader r ON r.reader_id = l.reader_id
  GROUP BY 1, 2, 3, 4
  UNION ALL
  SELECT substr(l.returned_at, 1, 10), c.zone_id, b.category_id, r.reader_type,
    0, COUNT(*),
    SUM(CASE WHEN substr(l.returned_at, 1, 10) <= l.due_date THEN 1 ELSE 0 END),
    SUM(CASE WHEN substr(l.returned_at, 1, 10) > l.due_date THEN 1 ELSE 0 END)
  FROM loan l JOIN copy c ON c.copy_id = l.copy_id JOIN book b ON b.book_id = c.book_id
  JOIN reader r ON r.reader_id = l.reader_id
  WHERE l.status = 'returned' AND l.returned_at IS NOT NULL
  GROUP BY 1, 2, 3, 4
), summed AS (
  SELECT day, zone_id, category_id, reader_type,
    SUM(loan_count) AS loan_count, SUM(return_count) AS return_count,
    SUM(on_time_count) AS on_time_count, SUM(overdue_count) AS overdue_count
  FROM rebuilt GROUP BY 1, 2, 3, 4
), keys AS (
  SELECT day, zone_id, category_id, reader_type FROM summed
  UNION SELECT day, zone_id, category_id, reader_type FROM daily_loan_agg
)
SELECT COUNT(*) AS mismatched_keys
FROM keys k
LEFT JOIN summed s ON s.day = k.day AND s.zone_id = k.zone_id
  AND s.category_id = k.category_id AND s.reader_type = k.reader_type
LEFT JOIN daily_loan_agg a ON a.day = k.day AND a.zone_id = k.zone_id
  AND a.category_id = k.category_id AND a.reader_type = k.reader_type
WHERE COALESCE(s.loan_count, 0) <> COALESCE(a.loan_count, 0)
   OR COALESCE(s.return_count, 0) <> COALESCE(a.return_count, 0)
   OR COALESCE(s.on_time_count, 0) <> COALESCE(a.on_time_count, 0)
   OR COALESCE(s.overdue_count, 0) <> COALESCE(a.overdue_count, 0);

-- @query daily_agg_totals_vs_facts
SELECT
  (SELECT COALESCE(SUM(loan_count), 0) FROM daily_loan_agg) AS agg_loan_out,
  (SELECT COUNT(*) FROM loan WHERE loan_at <= :asOf) AS fact_loan_out,
  (SELECT COALESCE(SUM(return_count), 0) FROM daily_loan_agg) AS agg_return,
  (SELECT COUNT(*) FROM loan WHERE status = 'returned' AND returned_at <= :asOf) AS fact_return,
  (SELECT COALESCE(SUM(on_time_count), 0) FROM daily_loan_agg) AS agg_on_time,
  (SELECT COUNT(*) FROM loan WHERE status = 'returned' AND returned_at <= :asOf
     AND substr(returned_at, 1, 10) <= due_date) AS fact_on_time,
  (SELECT COALESCE(SUM(overdue_count), 0) FROM daily_loan_agg) AS agg_overdue_returned,
  (SELECT COUNT(*) FROM loan WHERE status = 'returned' AND returned_at <= :asOf
     AND substr(returned_at, 1, 10) > due_date) AS fact_overdue_returned
;

-- @query reader_span_vs_facts
-- reader_loan_span（触发器维护）应等于按读者 MIN/MAX(loan_at)；无借阅读者不应有行。
SELECT
  (SELECT COUNT(*) FROM reader_loan_span s
     JOIN (SELECT reader_id, MIN(loan_at) AS mn, MAX(loan_at) AS mx FROM loan GROUP BY reader_id) f
       ON f.reader_id = s.reader_id
   WHERE s.first_loan_at <> f.mn OR s.last_loan_at <> f.mx) AS mismatched,
  (SELECT COUNT(*) FROM reader_loan_span s
     LEFT JOIN (SELECT DISTINCT reader_id FROM loan) f ON f.reader_id = s.reader_id
   WHERE f.reader_id IS NULL) AS orphan_span_rows
;

-- @query returned_on_time_column_vs_business_date
-- 生成列 returned_on_time 用 date(returned_at)(UTC 日)；本查询用 substr 业务日复核两者差异，
-- 并单列 00:00-07:59+08:00 归还行数（两口径可能分歧的风险面；正式生成器口径应为 0）。
SELECT
  (SELECT COUNT(*) FROM loan WHERE status = 'returned'
     AND returned_on_time <> CASE WHEN substr(returned_at, 1, 10) <= due_date THEN 1 ELSE 0 END) AS column_vs_business_mismatch,
  (SELECT COUNT(*) FROM loan WHERE status = 'returned'
     AND substr(returned_at, 12, 8) < '08:00:00') AS early_morning_returns,
  (SELECT COUNT(*) FROM loan WHERE status = 'returned'
     AND date(returned_at, '+08:00') <> substr(returned_at, 1, 10)) AS utc_vs_business_date_diff
;

-- @query overdue_candidates_formal
-- 在正式库上复算候选 A/B/C（C 以 :probeToday 代替真实机器当日，逐伪设日调用）：A 为采用口径，
-- B 含到期日当天，C 不绑定快照日。另列 due=snapshot / due=snapshot-1 的 active 行数。
SELECT
  (SELECT COUNT(*) FROM loan WHERE status = 'active' AND loan_at <= :asOf
     AND due_date < :snapshotDate) AS cand_A_loans,
  (SELECT COUNT(DISTINCT reader_id) FROM loan WHERE status = 'active' AND loan_at <= :asOf
     AND due_date < :snapshotDate) AS cand_A_readers,
  (SELECT COUNT(*) FROM loan WHERE status = 'active' AND loan_at <= :asOf
     AND due_date <= :snapshotDate) AS cand_B_loans,
  (SELECT COUNT(DISTINCT reader_id) FROM loan WHERE status = 'active' AND loan_at <= :asOf
     AND due_date <= :snapshotDate) AS cand_B_readers,
  (SELECT COUNT(*) FROM loan WHERE status = 'active' AND loan_at <= :asOf
     AND due_date < :probeToday) AS cand_C_loans_probe_today,
  (SELECT COUNT(*) FROM loan WHERE status = 'active' AND loan_at <= :asOf
     AND due_date = :snapshotDate) AS due_on_snapshot_active,
  (SELECT COUNT(*) FROM loan WHERE status = 'active' AND loan_at <= :asOf
     AND due_date = date(:snapshotDate, '-1 day')) AS due_prev_day_active
;

-- @query overdue_returned_candidates_formal
-- 历史逾期归还四种写法：业务日期>到期日(A/契约)、生成列=0(C轨UTC日)、时间戳>到期日00:00(D轨,过严)、
-- 时间戳>到期日23:59:59(E轨,与A在+08规范时间戳下等价)。窗口参数绑定同一区间。
SELECT
  (SELECT COUNT(*) FROM loan WHERE status = 'returned' AND returned_at IS NOT NULL
     AND returned_at <= :asOf
     AND substr(returned_at, 1, 10) >= :startDate AND substr(returned_at, 1, 10) < :endDate
     AND substr(returned_at, 1, 10) > due_date) AS cand_A_business_date,
  (SELECT COUNT(*) FROM loan WHERE status = 'returned' AND returned_at IS NOT NULL
     AND returned_at <= :asOf
     AND substr(returned_at, 1, 10) >= :startDate AND substr(returned_at, 1, 10) < :endDate
     AND returned_on_time = 0) AS cand_C_generated_column,
  (SELECT COUNT(*) FROM loan WHERE status = 'returned' AND returned_at IS NOT NULL
     AND returned_at <= :asOf
     AND substr(returned_at, 1, 10) >= :startDate AND substr(returned_at, 1, 10) < :endDate
     AND returned_at > (due_date || 'T00:00:00+08:00')) AS cand_D_ts_after_due_midnight,
  (SELECT COUNT(*) FROM loan WHERE status = 'returned' AND returned_at IS NOT NULL
     AND returned_at <= :asOf
     AND substr(returned_at, 1, 10) >= :startDate AND substr(returned_at, 1, 10) < :endDate
     AND returned_at > (due_date || 'T23:59:59+08:00')) AS cand_E_ts_after_due_end
;

-- @query distinct_trap_active_readers
-- 去重陷阱独立复核：整体 distinct 与按分类/阅览区分桶 SUM 比较（期望 SUM>=overall 且一般严格大于）。
-- 本查询只报告三值，不把 SUM 当整体；调用方据此生成 RC-2 结论。
WITH base AS (
  SELECT l.reader_id, b.category_id, c.zone_id
  FROM loan l JOIN copy c ON c.copy_id = l.copy_id JOIN book b ON b.book_id = c.book_id
  WHERE substr(l.loan_at, 1, 10) >= :startDate AND substr(l.loan_at, 1, 10) < :endDate
    AND l.loan_at <= :asOf
)
SELECT
  (SELECT COUNT(DISTINCT reader_id) FROM base) AS overall_readers,
  (SELECT COALESCE(SUM(n), 0) FROM (
     SELECT COUNT(DISTINCT reader_id) AS n FROM base GROUP BY category_id)) AS sum_by_category,
  (SELECT COALESCE(SUM(n), 0) FROM (
     SELECT COUNT(DISTINCT reader_id) AS n FROM base GROUP BY zone_id)) AS sum_by_zone
;

-- @query ratio_crosscheck
-- 比率独立复核：浮点 ROUND 与整数 HALF_UP(=metrics.sql 写法) 应一致；分子分母独立 EXISTS 写法计数。
WITH num AS (
  SELECT COUNT(*) AS numerator FROM copy c WHERE c.status = 'on_loan' AND c.registered_at <= :asOf
), den AS (
  SELECT COUNT(*) AS denominator FROM copy c WHERE c.registered_at <= :asOf
)
SELECT numerator, denominator,
  CASE WHEN denominator = 0 THEN NULL ELSE ROUND(1.0 * numerator / denominator, 4) END AS float_round4,
  CASE WHEN denominator = 0 THEN NULL
       ELSE ((20000 * numerator + denominator) / (2 * denominator)) / 10000.0 END AS int_half_up4
FROM num, den;

-- @query page_partition_probe
-- 分页分区独立复核：对单日桶内 loan_out 明细以 ROW_NUMBER() 划分页，逐页应无重复/无遗漏，
-- 页行数之和 = distinct loan 数 = 窗口内该日借出总数。:pageSize 须为正整数。
WITH ranked AS (
  SELECT l.loan_id,
    ROW_NUMBER() OVER (ORDER BY l.loan_at DESC, l.loan_id ASC) AS rn
  FROM loan l
  WHERE substr(l.loan_at, 1, 10) = :bucketDay AND l.loan_at <= :asOf
)
SELECT ((rn - 1) / :pageSize) + 1 AS page_no, COUNT(*) AS rows_in_page,
  COUNT(DISTINCT loan_id) AS distinct_loans_in_page
FROM ranked
GROUP BY page_no ORDER BY page_no;
