-- ============================================================================
-- Smart Library OS V2 · 统一指标查询（metrics.sql）
-- 状态：V2 候选源码，供已登记后端入口接入；不是已部署的运行时代码本身。
-- 已登记入口：app/main.py（uvicorn app.main:app）-> backend/main.py:create_app
--   -> backend/library.py:StatsService（/api/v1/analytics/*、/inventory/summary）。
-- 接入方式（由集成节点执行，本节点不改 backend/frontend）：
--   后端按下方 @query 标记拆分语句，用命名参数绑定同一组请求参数后执行；
--   卡片(cards)、健康(health)、趋势(trend)、热力图(heatmap)、排行(rankings)、
--   库存(inventory)与明细(details)必须共用同一组绑定值、同一 asOf、同一
--   metricVersion（1.0.0-trial）、同一稳定排序，禁止各端点自带常量或机器时钟。
-- 应用入口（保持不变）：app/main.py + frontend/index.html（真实模式构建）。
-- 启动：python -m uvicorn app.main:app --host 127.0.0.1 --port 8000
--   （LIBRARY_DB_PATH 指向模拟库、APP_DIST_DIR 指向真实模式 dist 时同源提供页面）。
-- ============================================================================
-- 绑定参数（每次请求全部绑定，缺省传 NULL；$: 前缀为 SQLite 命名参数）
--   :asOf         数据集绑定截止时刻，冻结值 2026-11-30T23:59:59+08:00
--   :snapshotDate 快照日 2026-11-30（仅逾期在借口径使用）
--   :startDate    窗口起点（业务日期 YYYY-MM-DD，可 NULL=不设下限）
--   :endDate      窗口右开终点（业务日期，NULL 由调用方按契约填 2026-12-01）
--   :zoneId / :categoryId / :readerType   维度筛选（可 NULL）
--   :bucket / :bucketEnd / :weekday / :status  明细下钻（可 NULL）
--   :topN         排行条数（1..50）；:page / :pageSize  明细分分页（1 起，默认 50，上限 200）
-- 禁止在本文件使用任何机器时钟函数（数据库当前日期函数、运行期 now 等）（I-R3-1/G-11）。
--
-- 统一谓词（与 contracts/trial/metrics.yaml predicates 对齐，由实现逐字复用）：
--   * 业务日期一律取 substr(时间戳,1,10)（存储值已是 +08:00 规范化字符串），
--     不使用 date(时间戳)（UTC 日）判定归还是否逾期，避免 00:00-07:59+08:00 漂移。
--   * 窗口指标：业务日期 ∈ [startDate,endDate) ∩ [bucket,bucketEnd)（各参数 NULL 时不设界）
--     且事件时间戳 <= :asOf。时点指标/stock：只用 <= :asOf，不接受窗口参数（见适用性）。
--   * zoneId -> copy.zone_id；categoryId -> book.category_id（经 copy.book_id）；
--     readerType -> reader.reader_type（借阅类经 loan.reader_id；on_loan_copy_count 经该册
--     唯一 active 借阅读者判定）。全部 AND 组合。
--   * weekday：((CAST(strftime('%w', 业务日期) AS INTEGER)+6)%7+1)，周一=1..周日=7。
--   * 本文件只查事实表 loan/copy/book/reader/copy_status_history/zone/category，
--     不读派生表 daily_loan_agg / reader_loan_span，不读生成列 loan.returned_on_time；
--     派生表与事实表的一致性由 reconcile.sql 独立对账，避免循环验证。
--
-- 适用性（调用方必须先按此判定；不适用时不得把参数静默丢弃）：
--   单指标端点传不适用参数 -> 422 FILTER_NOT_APPLICABLE；cards/health 复合端点逐条目
--   返回 status=FILTER_NOT_APPLICABLE（value/numerator/denominator/total=null）。
--   copy_total/copy_status_count:      window=F zone=T category=T reader=F bucket=F weekday=F status=T
--   on_loan_copy_count/open_loan_count/overdue_open_loan_count/overdue_open_reader_count:
--                                      window=F zone/category/reader=T bucket/weekday/status=F
--   loan_out_count/return_count/returned_on_time_count/overdue_returned_count/
--   active_reader_count:               window=T zone/category/reader=T bucket/weekday=T status=F
--   reader_type_count:                 window=F zone=F category=F reader=T bucket/weekday/status=F
--   category_loan_count(排行):         window=T zone/category/reader=T bucket/weekday/status=F
--   damaged_event_count/lost_event_count: window=T zone/category=T reader=F bucket/weekday=T status=F
--   on_loan_rate:                      window=F zone/category=T reader=F（比率取分子分母交集）
--   overdue_open_rate:                 window=F zone/category/reader=T
--   return_on_time_rate/loans_per_active_reader: window=T zone/category/reader=T bucket/weekday=T
--   比率与 category_loan_count 不可下钻（422 METRIC_NOT_DRILLABLE；排行下钻目标=loan_out_count）。
--
-- 空值约定：计数无匹配返回 0；比率分母为 0 返回 value=NULL 且 numerator/denominator 为实际计数；
--   趋势 SQL 只返回有数据桶，完整零桶序列由调用方在同一窗口内补 0（合计必须等于卡片值）。
-- 比率舍入：4 位小数 HALF_UP，以整数算术 floor((20000*num+den)/(2*den))/10000.0 精确实现
--   （正数比率；避免浮点 ROUND 的表示误差），展示层不得再改底层值。
-- 逾期口径（A-08 试运行候选，与签收后端一致，P-05 裁决前不写成正式语义）：
--   在借逾期 overdue_open_* = active 且 due_date < :snapshotDate 且 loan_at <= :asOf；
--   历史逾期归还 = returned 且业务日期(returned_at) > due_date 且 returned_at <= :asOf。
--   候选 B（含到期日当天）/候选 C（机器当日）等替代规则只留在 overdue-candidates.json 证据中，
--   本文件不实现、任何端点不得暴露（见 v2/evidence/data/overdue-candidates.json）。
-- 分页：明细 ORDER BY 按指标 detailSort 且末尾追加主键 ASC；total 查询与明细查询除
--   LIMIT/OFFSET 外必须使用完全相同的绑定参数。翻页由 (:page-1)*:pageSize 偏移实现。
-- ============================================================================

-- @query applicability_matrix
-- 返回 19 个指标逐参数适用性（1=适用），供调用方判定 FILTER_NOT_APPLICABLE。
WITH m(metric_id, window_ok, zone_ok, category_ok, reader_ok, bucket_ok, weekday_ok, status_ok, drillable) AS (VALUES
  ('copy_total',               0,1,1,0, 0,0,1, 1),
  ('copy_status_count',        0,1,1,0, 0,0,1, 1),
  ('on_loan_copy_count',       0,1,1,1, 0,0,0, 1),
  ('open_loan_count',          0,1,1,1, 0,0,0, 1),
  ('loan_out_count',           1,1,1,1, 1,1,0, 1),
  ('return_count',             1,1,1,1, 1,1,0, 1),
  ('returned_on_time_count',   1,1,1,1, 1,1,0, 1),
  ('overdue_returned_count',   1,1,1,1, 1,1,0, 1),
  ('overdue_open_loan_count',  0,1,1,1, 0,0,0, 1),
  ('overdue_open_reader_count',0,1,1,1, 0,0,0, 1),
  ('active_reader_count',      1,1,1,1, 1,1,0, 1),
  ('reader_type_count',        0,0,0,1, 0,0,0, 1),
  ('category_loan_count',      1,1,1,1, 0,0,0, 0),
  ('damaged_event_count',      1,1,1,0, 1,1,0, 1),
  ('lost_event_count',         1,1,1,0, 1,1,0, 1),
  ('on_loan_rate',             0,1,1,0, 0,0,0, 0),
  ('overdue_open_rate',        0,1,1,1, 0,0,0, 0),
  ('return_on_time_rate',      1,1,1,1, 1,1,0, 0),
  ('loans_per_active_reader',  1,1,1,1, 1,1,0, 0)
)
SELECT metric_id, window_ok, zone_ok, category_ok, reader_ok, bucket_ok, weekday_ok, status_ok, drillable
FROM m
ORDER BY metric_id;

-- @query copy_total_card
-- 时点存量：registered_at <= asOf 的馆藏册数（status 下钻仅明细使用；卡片不传 status）。
SELECT COUNT(*) AS value
FROM copy c
JOIN book b ON b.book_id = c.book_id
WHERE c.registered_at <= :asOf
  AND (:zoneId IS NULL OR c.zone_id = :zoneId)
  AND (:categoryId IS NULL OR b.category_id = :categoryId);

-- @query copy_status_counts_card
-- 时点五态分布；VALUES 全集左连接保证五态恒返回（含 0），调用方不得另行补造。
WITH types(status) AS (VALUES ('available'), ('on_loan'), ('lost'), ('damaged'), ('withdrawn'))
SELECT s.status AS status, COUNT(c.copy_id) AS value
FROM types s
LEFT JOIN copy c ON c.status = s.status
  AND c.registered_at <= :asOf
  AND (:zoneId IS NULL OR c.zone_id = :zoneId)
  AND (:categoryId IS NULL OR EXISTS (
        SELECT 1 FROM book b WHERE b.book_id = c.book_id AND b.category_id = :categoryId))
GROUP BY s.status
ORDER BY s.status;

-- @query on_loan_copy_count_card
-- 时点在借册数：copy.status='on_loan'；readerType 经该册 active 借阅读者判定（EXISTS 防重复计）。
SELECT COUNT(*) AS value
FROM copy c
JOIN book b ON b.book_id = c.book_id
WHERE c.status = 'on_loan'
  AND c.registered_at <= :asOf
  AND (:zoneId IS NULL OR c.zone_id = :zoneId)
  AND (:categoryId IS NULL OR b.category_id = :categoryId)
  AND (:readerType IS NULL OR EXISTS (
        SELECT 1 FROM loan l JOIN reader r ON r.reader_id = l.reader_id
        WHERE l.copy_id = c.copy_id AND l.status = 'active' AND r.reader_type = :readerType));

-- @query open_loan_count_card
SELECT COUNT(DISTINCT l.loan_id) AS value
FROM loan l
JOIN copy c ON c.copy_id = l.copy_id
JOIN book b ON b.book_id = c.book_id
JOIN reader r ON r.reader_id = l.reader_id
WHERE l.status = 'active'
  AND l.loan_at <= :asOf
  AND (:zoneId IS NULL OR c.zone_id = :zoneId)
  AND (:categoryId IS NULL OR b.category_id = :categoryId)
  AND (:readerType IS NULL OR r.reader_type = :readerType);

-- @query overdue_open_loan_count_card
-- 候选 A-08（试运行）：到期日严格早于快照日；到期日等于快照日不计，前一日计 1 天。
SELECT COUNT(DISTINCT l.loan_id) AS value
FROM loan l
JOIN copy c ON c.copy_id = l.copy_id
JOIN book b ON b.book_id = c.book_id
JOIN reader r ON r.reader_id = l.reader_id
WHERE l.status = 'active'
  AND l.due_date < :snapshotDate
  AND l.loan_at <= :asOf
  AND (:zoneId IS NULL OR c.zone_id = :zoneId)
  AND (:categoryId IS NULL OR b.category_id = :categoryId)
  AND (:readerType IS NULL OR r.reader_type = :readerType);

-- @query overdue_open_reader_count_card
-- 去重指标：整体 COUNT(DISTINCT reader_id)；禁止用分阅览区分桶之和代替整体（RC-2）。
SELECT COUNT(DISTINCT l.reader_id) AS value
FROM loan l
JOIN copy c ON c.copy_id = l.copy_id
JOIN book b ON b.book_id = c.book_id
JOIN reader r ON r.reader_id = l.reader_id
WHERE l.status = 'active'
  AND l.due_date < :snapshotDate
  AND l.loan_at <= :asOf
  AND (:zoneId IS NULL OR c.zone_id = :zoneId)
  AND (:categoryId IS NULL OR b.category_id = :categoryId)
  AND (:readerType IS NULL OR r.reader_type = :readerType);

-- @query loan_out_count_card
SELECT COUNT(DISTINCT l.loan_id) AS value
FROM loan l
JOIN copy c ON c.copy_id = l.copy_id
JOIN book b ON b.book_id = c.book_id
JOIN reader r ON r.reader_id = l.reader_id
WHERE (substr(l.loan_at, 1, 10) >= :startDate OR :startDate IS NULL)
  AND substr(l.loan_at, 1, 10) < :endDate
  AND (substr(l.loan_at, 1, 10) >= :bucket OR :bucket IS NULL)
  AND (substr(l.loan_at, 1, 10) < :bucketEnd OR :bucketEnd IS NULL)
  AND l.loan_at <= :asOf
  AND (:weekday IS NULL OR ((CAST(strftime('%w', substr(l.loan_at, 1, 10)) AS INTEGER) + 6) % 7 + 1) = :weekday)
  AND (:zoneId IS NULL OR c.zone_id = :zoneId)
  AND (:categoryId IS NULL OR b.category_id = :categoryId)
  AND (:readerType IS NULL OR r.reader_type = :readerType);

-- @query return_count_card
SELECT COUNT(DISTINCT l.loan_id) AS value
FROM loan l
JOIN copy c ON c.copy_id = l.copy_id
JOIN book b ON b.book_id = c.book_id
JOIN reader r ON r.reader_id = l.reader_id
WHERE l.status = 'returned' AND l.returned_at IS NOT NULL
  AND (substr(l.returned_at, 1, 10) >= :startDate OR :startDate IS NULL)
  AND substr(l.returned_at, 1, 10) < :endDate
  AND (substr(l.returned_at, 1, 10) >= :bucket OR :bucket IS NULL)
  AND (substr(l.returned_at, 1, 10) < :bucketEnd OR :bucketEnd IS NULL)
  AND l.returned_at <= :asOf
  AND (:weekday IS NULL OR ((CAST(strftime('%w', substr(l.returned_at, 1, 10)) AS INTEGER) + 6) % 7 + 1) = :weekday)
  AND (:zoneId IS NULL OR c.zone_id = :zoneId)
  AND (:categoryId IS NULL OR b.category_id = :categoryId)
  AND (:readerType IS NULL OR r.reader_type = :readerType);

-- @query returned_on_time_count_card
-- 按业务日期判定（substr），不读生成列 returned_on_time（其 date() 为 UTC 日，见 reconcile 对账）。
SELECT COUNT(DISTINCT l.loan_id) AS value
FROM loan l
JOIN copy c ON c.copy_id = l.copy_id
JOIN book b ON b.book_id = c.book_id
JOIN reader r ON r.reader_id = l.reader_id
WHERE l.status = 'returned' AND l.returned_at IS NOT NULL
  AND substr(l.returned_at, 1, 10) <= l.due_date
  AND (substr(l.returned_at, 1, 10) >= :startDate OR :startDate IS NULL)
  AND substr(l.returned_at, 1, 10) < :endDate
  AND (substr(l.returned_at, 1, 10) >= :bucket OR :bucket IS NULL)
  AND (substr(l.returned_at, 1, 10) < :bucketEnd OR :bucketEnd IS NULL)
  AND l.returned_at <= :asOf
  AND (:weekday IS NULL OR ((CAST(strftime('%w', substr(l.returned_at, 1, 10)) AS INTEGER) + 6) % 7 + 1) = :weekday)
  AND (:zoneId IS NULL OR c.zone_id = :zoneId)
  AND (:categoryId IS NULL OR b.category_id = :categoryId)
  AND (:readerType IS NULL OR r.reader_type = :readerType);

-- @query overdue_returned_count_card
-- 历史逾期归还（与在借逾期不同指标、不同名）：归还业务日期严格晚于到期日。
SELECT COUNT(DISTINCT l.loan_id) AS value
FROM loan l
JOIN copy c ON c.copy_id = l.copy_id
JOIN book b ON b.book_id = c.book_id
JOIN reader r ON r.reader_id = l.reader_id
WHERE l.status = 'returned' AND l.returned_at IS NOT NULL
  AND substr(l.returned_at, 1, 10) > l.due_date
  AND (substr(l.returned_at, 1, 10) >= :startDate OR :startDate IS NULL)
  AND substr(l.returned_at, 1, 10) < :endDate
  AND (substr(l.returned_at, 1, 10) >= :bucket OR :bucket IS NULL)
  AND (substr(l.returned_at, 1, 10) < :bucketEnd OR :bucketEnd IS NULL)
  AND l.returned_at <= :asOf
  AND (:weekday IS NULL OR ((CAST(strftime('%w', substr(l.returned_at, 1, 10)) AS INTEGER) + 6) % 7 + 1) = :weekday)
  AND (:zoneId IS NULL OR c.zone_id = :zoneId)
  AND (:categoryId IS NULL OR b.category_id = :categoryId)
  AND (:readerType IS NULL OR r.reader_type = :readerType);

-- @query active_reader_count_card
-- 去重指标：窗口内借出过的人数；分桶之和通常大于整体，整体必须整表 COUNT(DISTINCT)。
SELECT COUNT(DISTINCT l.reader_id) AS value
FROM loan l
JOIN copy c ON c.copy_id = l.copy_id
JOIN book b ON b.book_id = c.book_id
JOIN reader r ON r.reader_id = l.reader_id
WHERE (substr(l.loan_at, 1, 10) >= :startDate OR :startDate IS NULL)
  AND substr(l.loan_at, 1, 10) < :endDate
  AND (substr(l.loan_at, 1, 10) >= :bucket OR :bucket IS NULL)
  AND (substr(l.loan_at, 1, 10) < :bucketEnd OR :bucketEnd IS NULL)
  AND l.loan_at <= :asOf
  AND (:weekday IS NULL OR ((CAST(strftime('%w', substr(l.loan_at, 1, 10)) AS INTEGER) + 6) % 7 + 1) = :weekday)
  AND (:zoneId IS NULL OR c.zone_id = :zoneId)
  AND (:categoryId IS NULL OR b.category_id = :categoryId)
  AND (:readerType IS NULL OR r.reader_type = :readerType);

-- @query reader_type_counts_card
-- 档案人数（时点）：只适用 readerType；zoneId/categoryId/window 不适用（调用方判定）。
WITH types(reader_type) AS (VALUES ('student'), ('staff'), ('public'))
SELECT t.reader_type AS reader_type, COUNT(r.reader_id) AS value
FROM types t
LEFT JOIN reader r ON r.reader_type = t.reader_type
  AND r.registered_at <= :asOf
  AND (:readerType IS NULL OR r.reader_type = :readerType)
GROUP BY t.reader_type
ORDER BY t.reader_type;

-- @query damaged_event_count_card
SELECT COUNT(DISTINCT h.event_id) AS value
FROM copy_status_history h
JOIN copy c ON c.copy_id = h.copy_id
JOIN book b ON b.book_id = c.book_id
WHERE h.to_status = 'damaged'
  AND (substr(h.business_at, 1, 10) >= :startDate OR :startDate IS NULL)
  AND substr(h.business_at, 1, 10) < :endDate
  AND (substr(h.business_at, 1, 10) >= :bucket OR :bucket IS NULL)
  AND (substr(h.business_at, 1, 10) < :bucketEnd OR :bucketEnd IS NULL)
  AND h.business_at <= :asOf
  AND (:weekday IS NULL OR ((CAST(strftime('%w', substr(h.business_at, 1, 10)) AS INTEGER) + 6) % 7 + 1) = :weekday)
  AND (:zoneId IS NULL OR c.zone_id = :zoneId)
  AND (:categoryId IS NULL OR b.category_id = :categoryId);

-- @query lost_event_count_card
SELECT COUNT(DISTINCT h.event_id) AS value
FROM copy_status_history h
JOIN copy c ON c.copy_id = h.copy_id
JOIN book b ON b.book_id = c.book_id
WHERE h.to_status = 'lost'
  AND (substr(h.business_at, 1, 10) >= :startDate OR :startDate IS NULL)
  AND substr(h.business_at, 1, 10) < :endDate
  AND (substr(h.business_at, 1, 10) >= :bucket OR :bucket IS NULL)
  AND (substr(h.business_at, 1, 10) < :bucketEnd OR :bucketEnd IS NULL)
  AND h.business_at <= :asOf
  AND (:weekday IS NULL OR ((CAST(strftime('%w', substr(h.business_at, 1, 10)) AS INTEGER) + 6) % 7 + 1) = :weekday)
  AND (:zoneId IS NULL OR c.zone_id = :zoneId)
  AND (:categoryId IS NULL OR b.category_id = :categoryId);

-- @query on_loan_rate_health
-- 分子 on_loan_copy_count / 分母 copy_total，同一 asOf 与同一筛选；分母 0 时 value=NULL。
WITH num AS (
  SELECT COUNT(*) AS numerator FROM copy c JOIN book b ON b.book_id = c.book_id
  WHERE c.status = 'on_loan' AND c.registered_at <= :asOf
    AND (:zoneId IS NULL OR c.zone_id = :zoneId)
    AND (:categoryId IS NULL OR b.category_id = :categoryId)
), den AS (
  SELECT COUNT(*) AS denominator FROM copy c JOIN book b ON b.book_id = c.book_id
  WHERE c.registered_at <= :asOf
    AND (:zoneId IS NULL OR c.zone_id = :zoneId)
    AND (:categoryId IS NULL OR b.category_id = :categoryId)
)
SELECT numerator, denominator,
  CASE WHEN denominator = 0 THEN NULL
       ELSE ((20000 * numerator + denominator) / (2 * denominator)) / 10000.0 END AS value
FROM num, den;

-- @query overdue_open_rate_health
WITH num AS (
  SELECT COUNT(DISTINCT l.loan_id) AS numerator
  FROM loan l JOIN copy c ON c.copy_id = l.copy_id JOIN book b ON b.book_id = c.book_id
  JOIN reader r ON r.reader_id = l.reader_id
  WHERE l.status = 'active' AND l.due_date < :snapshotDate AND l.loan_at <= :asOf
    AND (:zoneId IS NULL OR c.zone_id = :zoneId)
    AND (:categoryId IS NULL OR b.category_id = :categoryId)
    AND (:readerType IS NULL OR r.reader_type = :readerType)
), den AS (
  SELECT COUNT(*) AS denominator FROM copy c JOIN book b ON b.book_id = c.book_id
  WHERE c.status = 'on_loan' AND c.registered_at <= :asOf
    AND (:zoneId IS NULL OR c.zone_id = :zoneId)
    AND (:categoryId IS NULL OR b.category_id = :categoryId)
    AND (:readerType IS NULL OR EXISTS (
          SELECT 1 FROM loan l JOIN reader r ON r.reader_id = l.reader_id
          WHERE l.copy_id = c.copy_id AND l.status = 'active' AND r.reader_type = :readerType))
)
SELECT numerator, denominator,
  CASE WHEN denominator = 0 THEN NULL
       ELSE ((20000 * numerator + denominator) / (2 * denominator)) / 10000.0 END AS value
FROM num, den;

-- @query return_on_time_rate_health
WITH num AS (
  SELECT COUNT(DISTINCT l.loan_id) AS numerator
  FROM loan l JOIN copy c ON c.copy_id = l.copy_id JOIN book b ON b.book_id = c.book_id
  JOIN reader r ON r.reader_id = l.reader_id
  WHERE l.status = 'returned' AND l.returned_at IS NOT NULL
    AND substr(l.returned_at, 1, 10) <= l.due_date
    AND (substr(l.returned_at, 1, 10) >= :startDate OR :startDate IS NULL)
    AND substr(l.returned_at, 1, 10) < :endDate
    AND l.returned_at <= :asOf
    AND (:zoneId IS NULL OR c.zone_id = :zoneId)
    AND (:categoryId IS NULL OR b.category_id = :categoryId)
    AND (:readerType IS NULL OR r.reader_type = :readerType)
), den AS (
  SELECT COUNT(DISTINCT l.loan_id) AS denominator
  FROM loan l JOIN copy c ON c.copy_id = l.copy_id JOIN book b ON b.book_id = c.book_id
  JOIN reader r ON r.reader_id = l.reader_id
  WHERE l.status = 'returned' AND l.returned_at IS NOT NULL
    AND (substr(l.returned_at, 1, 10) >= :startDate OR :startDate IS NULL)
    AND substr(l.returned_at, 1, 10) < :endDate
    AND l.returned_at <= :asOf
    AND (:zoneId IS NULL OR c.zone_id = :zoneId)
    AND (:categoryId IS NULL OR b.category_id = :categoryId)
    AND (:readerType IS NULL OR r.reader_type = :readerType)
)
SELECT numerator, denominator,
  CASE WHEN denominator = 0 THEN NULL
       ELSE ((20000 * numerator + denominator) / (2 * denominator)) / 10000.0 END AS value
FROM num, den;

-- @query loans_per_active_reader_card
WITH num AS (
  SELECT COUNT(DISTINCT l.loan_id) AS numerator
  FROM loan l JOIN copy c ON c.copy_id = l.copy_id JOIN book b ON b.book_id = c.book_id
  JOIN reader r ON r.reader_id = l.reader_id
  WHERE (substr(l.loan_at, 1, 10) >= :startDate OR :startDate IS NULL)
    AND substr(l.loan_at, 1, 10) < :endDate AND l.loan_at <= :asOf
    AND (:zoneId IS NULL OR c.zone_id = :zoneId)
    AND (:categoryId IS NULL OR b.category_id = :categoryId)
    AND (:readerType IS NULL OR r.reader_type = :readerType)
), den AS (
  SELECT COUNT(DISTINCT l.reader_id) AS denominator
  FROM loan l JOIN copy c ON c.copy_id = l.copy_id JOIN book b ON b.book_id = c.book_id
  JOIN reader r ON r.reader_id = l.reader_id
  WHERE (substr(l.loan_at, 1, 10) >= :startDate OR :startDate IS NULL)
    AND substr(l.loan_at, 1, 10) < :endDate AND l.loan_at <= :asOf
    AND (:zoneId IS NULL OR c.zone_id = :zoneId)
    AND (:categoryId IS NULL OR b.category_id = :categoryId)
    AND (:readerType IS NULL OR r.reader_type = :readerType)
)
SELECT numerator, denominator,
  CASE WHEN denominator = 0 THEN NULL
       ELSE ((20000 * numerator + denominator) / (2 * denominator)) / 10000.0 END AS value
FROM num, den;

-- @query trend_loan_out_buckets_month
-- 月桶：bucketStart 为当月 1 日；无数据桶不返回（调用方补 0 到完整月序列）。
SELECT (substr(l.loan_at, 1, 7) || '-01') AS bucketStart, COUNT(DISTINCT l.loan_id) AS loanOutCount
FROM loan l
JOIN copy c ON c.copy_id = l.copy_id
JOIN book b ON b.book_id = c.book_id
JOIN reader r ON r.reader_id = l.reader_id
WHERE (substr(l.loan_at, 1, 10) >= :startDate OR :startDate IS NULL)
  AND substr(l.loan_at, 1, 10) < :endDate AND l.loan_at <= :asOf
  AND (:zoneId IS NULL OR c.zone_id = :zoneId)
  AND (:categoryId IS NULL OR b.category_id = :categoryId)
  AND (:readerType IS NULL OR r.reader_type = :readerType)
GROUP BY bucketStart ORDER BY bucketStart;

-- @query trend_loan_out_buckets_day
SELECT substr(l.loan_at, 1, 10) AS bucketStart, COUNT(DISTINCT l.loan_id) AS loanOutCount
FROM loan l
JOIN copy c ON c.copy_id = l.copy_id
JOIN book b ON b.book_id = c.book_id
JOIN reader r ON r.reader_id = l.reader_id
WHERE (substr(l.loan_at, 1, 10) >= :startDate OR :startDate IS NULL)
  AND substr(l.loan_at, 1, 10) < :endDate AND l.loan_at <= :asOf
  AND (:zoneId IS NULL OR c.zone_id = :zoneId)
  AND (:categoryId IS NULL OR b.category_id = :categoryId)
  AND (:readerType IS NULL OR r.reader_type = :readerType)
GROUP BY bucketStart ORDER BY bucketStart;

-- @query trend_return_buckets_month
SELECT (substr(l.returned_at, 1, 7) || '-01') AS bucketStart, COUNT(DISTINCT l.loan_id) AS returnCount
FROM loan l
JOIN copy c ON c.copy_id = l.copy_id
JOIN book b ON b.book_id = c.book_id
JOIN reader r ON r.reader_id = l.reader_id
WHERE l.status = 'returned' AND l.returned_at IS NOT NULL
  AND (substr(l.returned_at, 1, 10) >= :startDate OR :startDate IS NULL)
  AND substr(l.returned_at, 1, 10) < :endDate AND l.returned_at <= :asOf
  AND (:zoneId IS NULL OR c.zone_id = :zoneId)
  AND (:categoryId IS NULL OR b.category_id = :categoryId)
  AND (:readerType IS NULL OR r.reader_type = :readerType)
GROUP BY bucketStart ORDER BY bucketStart;

-- @query trend_return_buckets_day
SELECT substr(l.returned_at, 1, 10) AS bucketStart, COUNT(DISTINCT l.loan_id) AS returnCount
FROM loan l
JOIN copy c ON c.copy_id = l.copy_id
JOIN book b ON b.book_id = c.book_id
JOIN reader r ON r.reader_id = l.reader_id
WHERE l.status = 'returned' AND l.returned_at IS NOT NULL
  AND (substr(l.returned_at, 1, 10) >= :startDate OR :startDate IS NULL)
  AND substr(l.returned_at, 1, 10) < :endDate AND l.returned_at <= :asOf
  AND (:zoneId IS NULL OR c.zone_id = :zoneId)
  AND (:categoryId IS NULL OR b.category_id = :categoryId)
  AND (:readerType IS NULL OR r.reader_type = :readerType)
GROUP BY bucketStart ORDER BY bucketStart;

-- @query heatmap_cells
-- 阅览区 × ISO 星期（business date）；格子合计必须等于同筛选 loan_out_count 卡片值。
SELECT c.zone_id AS zoneId,
  ((CAST(strftime('%w', substr(l.loan_at, 1, 10)) AS INTEGER) + 6) % 7 + 1) AS weekday,
  COUNT(DISTINCT l.loan_id) AS loanOutCount
FROM loan l
JOIN copy c ON c.copy_id = l.copy_id
JOIN book b ON b.book_id = c.book_id
JOIN reader r ON r.reader_id = l.reader_id
WHERE (substr(l.loan_at, 1, 10) >= :startDate OR :startDate IS NULL)
  AND substr(l.loan_at, 1, 10) < :endDate AND l.loan_at <= :asOf
  AND (:zoneId IS NULL OR c.zone_id = :zoneId)
  AND (:categoryId IS NULL OR b.category_id = :categoryId)
  AND (:readerType IS NULL OR r.reader_type = :readerType)
GROUP BY zoneId, weekday ORDER BY zoneId, weekday;

-- @query category_ranking
-- 排序 loanOutCount DESC, categoryId ASC（并列裁决）；:categoryId 生效时仅返回该行。
SELECT b.category_id AS categoryId, cat.name AS categoryName,
  COUNT(DISTINCT l.loan_id) AS loanOutCount
FROM loan l
JOIN copy c ON c.copy_id = l.copy_id
JOIN book b ON b.book_id = c.book_id
JOIN category cat ON cat.category_id = b.category_id
JOIN reader r ON r.reader_id = l.reader_id
WHERE (substr(l.loan_at, 1, 10) >= :startDate OR :startDate IS NULL)
  AND substr(l.loan_at, 1, 10) < :endDate AND l.loan_at <= :asOf
  AND (:zoneId IS NULL OR c.zone_id = :zoneId)
  AND (:categoryId IS NULL OR b.category_id = :categoryId)
  AND (:readerType IS NULL OR r.reader_type = :readerType)
GROUP BY b.category_id, cat.name
ORDER BY loanOutCount DESC, b.category_id ASC
LIMIT :topN;

-- @query category_ranking_total
-- 截断前合计：与 loan_out_count_card 在同一筛选下完全相同（含 categoryId 已生效口径）。
SELECT COUNT(DISTINCT l.loan_id) AS value
FROM loan l
JOIN copy c ON c.copy_id = l.copy_id
JOIN book b ON b.book_id = c.book_id
JOIN reader r ON r.reader_id = l.reader_id
WHERE (substr(l.loan_at, 1, 10) >= :startDate OR :startDate IS NULL)
  AND substr(l.loan_at, 1, 10) < :endDate AND l.loan_at <= :asOf
  AND (:zoneId IS NULL OR c.zone_id = :zoneId)
  AND (:categoryId IS NULL OR b.category_id = :categoryId)
  AND (:readerType IS NULL OR r.reader_type = :readerType);

-- @query inventory_by_zone
-- 时点库存（groupBy=zone）：zone 全集左连接，零馆藏区也返回一行五态 0；筛选生效时仍返回全组键
-- （调用方按契约展示筛选后组；组内计数受 zone/category 筛选约束）。
SELECT z.zone_id AS groupKey, z.name AS groupLabel,
  COUNT(c.copy_id) AS copyTotal,
  COALESCE(SUM(CASE WHEN c.status = 'available' THEN 1 ELSE 0 END), 0) AS available,
  COALESCE(SUM(CASE WHEN c.status = 'on_loan' THEN 1 ELSE 0 END), 0) AS on_loan,
  COALESCE(SUM(CASE WHEN c.status = 'lost' THEN 1 ELSE 0 END), 0) AS lost,
  COALESCE(SUM(CASE WHEN c.status = 'damaged' THEN 1 ELSE 0 END), 0) AS damaged,
  COALESCE(SUM(CASE WHEN c.status = 'withdrawn' THEN 1 ELSE 0 END), 0) AS withdrawn
FROM zone z
LEFT JOIN copy c ON c.zone_id = z.zone_id AND c.registered_at <= :asOf
  AND (:zoneId IS NULL OR c.zone_id = :zoneId)
  AND (:categoryId IS NULL OR EXISTS (
        SELECT 1 FROM book b WHERE b.book_id = c.book_id AND b.category_id = :categoryId))
GROUP BY z.zone_id, z.name ORDER BY z.zone_id;

-- @query inventory_by_category
SELECT cat.category_id AS groupKey, cat.name AS groupLabel,
  COUNT(c.copy_id) AS copyTotal,
  COALESCE(SUM(CASE WHEN c.status = 'available' THEN 1 ELSE 0 END), 0) AS available,
  COALESCE(SUM(CASE WHEN c.status = 'on_loan' THEN 1 ELSE 0 END), 0) AS on_loan,
  COALESCE(SUM(CASE WHEN c.status = 'lost' THEN 1 ELSE 0 END), 0) AS lost,
  COALESCE(SUM(CASE WHEN c.status = 'damaged' THEN 1 ELSE 0 END), 0) AS damaged,
  COALESCE(SUM(CASE WHEN c.status = 'withdrawn' THEN 1 ELSE 0 END), 0) AS withdrawn
FROM category cat
LEFT JOIN book b ON b.category_id = cat.category_id
LEFT JOIN copy c ON c.book_id = b.book_id AND c.registered_at <= :asOf
  AND (:zoneId IS NULL OR c.zone_id = :zoneId)
  AND (:categoryId IS NULL OR b.category_id = :categoryId)
GROUP BY cat.category_id, cat.name ORDER BY cat.category_id;

-- @query inventory_by_status
SELECT s.status AS groupKey, s.status AS groupLabel,
  COUNT(c.copy_id) AS copyTotal,
  COALESCE(SUM(CASE WHEN c.status = 'available' THEN 1 ELSE 0 END), 0) AS available,
  COALESCE(SUM(CASE WHEN c.status = 'on_loan' THEN 1 ELSE 0 END), 0) AS on_loan,
  COALESCE(SUM(CASE WHEN c.status = 'lost' THEN 1 ELSE 0 END), 0) AS lost,
  COALESCE(SUM(CASE WHEN c.status = 'damaged' THEN 1 ELSE 0 END), 0) AS damaged,
  COALESCE(SUM(CASE WHEN c.status = 'withdrawn' THEN 1 ELSE 0 END), 0) AS withdrawn
FROM (SELECT 'available' AS status UNION ALL SELECT 'on_loan' UNION ALL SELECT 'lost' UNION ALL SELECT 'damaged' UNION ALL SELECT 'withdrawn') AS s
LEFT JOIN copy c ON c.status = s.status AND c.registered_at <= :asOf
  AND (:zoneId IS NULL OR c.zone_id = :zoneId)
  AND (:categoryId IS NULL OR EXISTS (
        SELECT 1 FROM book b WHERE b.book_id = c.book_id AND b.category_id = :categoryId))
GROUP BY s.status ORDER BY s.status;

-- @query inventory_total
SELECT COUNT(*) AS copyTotal,
  COALESCE(SUM(CASE WHEN c.status = 'available' THEN 1 ELSE 0 END), 0) AS available,
  COALESCE(SUM(CASE WHEN c.status = 'on_loan' THEN 1 ELSE 0 END), 0) AS on_loan,
  COALESCE(SUM(CASE WHEN c.status = 'lost' THEN 1 ELSE 0 END), 0) AS lost,
  COALESCE(SUM(CASE WHEN c.status = 'damaged' THEN 1 ELSE 0 END), 0) AS damaged,
  COALESCE(SUM(CASE WHEN c.status = 'withdrawn' THEN 1 ELSE 0 END), 0) AS withdrawn
FROM copy c
WHERE c.registered_at <= :asOf
  AND (:zoneId IS NULL OR c.zone_id = :zoneId)
  AND (:categoryId IS NULL OR EXISTS (
        SELECT 1 FROM book b WHERE b.book_id = c.book_id AND b.category_id = :categoryId));

-- ============================================================================
-- 明细下钻（details）：每指标一对查询。_total 与明细除 LIMIT/OFFSET 外谓词逐字相同；
-- total 必须等于对应卡片值（同一筛选、同一 asOf、同一 metricVersion）。不可下钻指标
-- （4 个比率 + category_loan_count）不在本节：调用方返回 422 METRIC_NOT_DRILLABLE，
-- category_loan_count 的下钻目标为 loan_out_count 并携带同一筛选。
-- ============================================================================

-- @query copy_total_detail
SELECT c.copy_id AS copyId, c.book_id AS bookId, c.zone_id AS zoneId,
  b.category_id AS categoryId, c.status AS status
FROM copy c JOIN book b ON b.book_id = c.book_id
WHERE c.registered_at <= :asOf
  AND (:zoneId IS NULL OR c.zone_id = :zoneId)
  AND (:categoryId IS NULL OR b.category_id = :categoryId)
  AND (:status IS NULL OR c.status = :status)
ORDER BY c.copy_id ASC
LIMIT :pageSize OFFSET ((:page - 1) * :pageSize);

-- @query copy_total_detail_total
SELECT COUNT(*) AS total
FROM copy c JOIN book b ON b.book_id = c.book_id
WHERE c.registered_at <= :asOf
  AND (:zoneId IS NULL OR c.zone_id = :zoneId)
  AND (:categoryId IS NULL OR b.category_id = :categoryId)
  AND (:status IS NULL OR c.status = :status);

-- @query copy_status_count_detail
-- 与 copy_total_detail 共用同一谓词（status 为下钻参数）；total 为筛选状态下的册数。
SELECT c.copy_id AS copyId, c.book_id AS bookId, c.zone_id AS zoneId,
  b.category_id AS categoryId, c.status AS status
FROM copy c JOIN book b ON b.book_id = c.book_id
WHERE c.registered_at <= :asOf
  AND (:zoneId IS NULL OR c.zone_id = :zoneId)
  AND (:categoryId IS NULL OR b.category_id = :categoryId)
  AND (:status IS NULL OR c.status = :status)
ORDER BY c.copy_id ASC
LIMIT :pageSize OFFSET ((:page - 1) * :pageSize);

-- @query copy_status_count_detail_total
SELECT COUNT(*) AS total
FROM copy c JOIN book b ON b.book_id = c.book_id
WHERE c.registered_at <= :asOf
  AND (:zoneId IS NULL OR c.zone_id = :zoneId)
  AND (:categoryId IS NULL OR b.category_id = :categoryId)
  AND (:status IS NULL OR c.status = :status);

-- @query on_loan_copy_count_detail
SELECT c.copy_id AS copyId, l.loan_id AS loanId, l.reader_id AS readerId,
  c.zone_id AS zoneId, b.category_id AS categoryId
FROM copy c
JOIN loan l ON l.copy_id = c.copy_id AND l.status = 'active'
JOIN reader r ON r.reader_id = l.reader_id
JOIN book b ON b.book_id = c.book_id
WHERE c.status = 'on_loan' AND c.registered_at <= :asOf
  AND (:zoneId IS NULL OR c.zone_id = :zoneId)
  AND (:categoryId IS NULL OR b.category_id = :categoryId)
  AND (:readerType IS NULL OR r.reader_type = :readerType)
ORDER BY c.copy_id ASC
LIMIT :pageSize OFFSET ((:page - 1) * :pageSize);

-- @query on_loan_copy_count_detail_total
SELECT COUNT(*) AS total
FROM copy c
JOIN loan l ON l.copy_id = c.copy_id AND l.status = 'active'
JOIN reader r ON r.reader_id = l.reader_id
JOIN book b ON b.book_id = c.book_id
WHERE c.status = 'on_loan' AND c.registered_at <= :asOf
  AND (:zoneId IS NULL OR c.zone_id = :zoneId)
  AND (:categoryId IS NULL OR b.category_id = :categoryId)
  AND (:readerType IS NULL OR r.reader_type = :readerType);

-- @query open_loan_count_detail
SELECT l.loan_id AS loanId, l.loan_at AS loanAt, l.due_date AS dueDate,
  l.copy_id AS copyId, l.reader_id AS readerId, c.zone_id AS zoneId, b.category_id AS categoryId
FROM loan l
JOIN copy c ON c.copy_id = l.copy_id
JOIN book b ON b.book_id = c.book_id
JOIN reader r ON r.reader_id = l.reader_id
WHERE l.status = 'active' AND l.loan_at <= :asOf
  AND (:zoneId IS NULL OR c.zone_id = :zoneId)
  AND (:categoryId IS NULL OR b.category_id = :categoryId)
  AND (:readerType IS NULL OR r.reader_type = :readerType)
ORDER BY l.loan_at DESC, l.loan_id ASC
LIMIT :pageSize OFFSET ((:page - 1) * :pageSize);

-- @query open_loan_count_detail_total
SELECT COUNT(DISTINCT l.loan_id) AS total
FROM loan l
JOIN copy c ON c.copy_id = l.copy_id
JOIN book b ON b.book_id = c.book_id
JOIN reader r ON r.reader_id = l.reader_id
WHERE l.status = 'active' AND l.loan_at <= :asOf
  AND (:zoneId IS NULL OR c.zone_id = :zoneId)
  AND (:categoryId IS NULL OR b.category_id = :categoryId)
  AND (:readerType IS NULL OR r.reader_type = :readerType);

-- @query loan_out_count_detail
SELECT l.loan_id AS loanId, l.loan_at AS loanAt, l.copy_id AS copyId,
  l.reader_id AS readerId, c.zone_id AS zoneId, b.category_id AS categoryId
FROM loan l
JOIN copy c ON c.copy_id = l.copy_id
JOIN book b ON b.book_id = c.book_id
JOIN reader r ON r.reader_id = l.reader_id
WHERE (substr(l.loan_at, 1, 10) >= :startDate OR :startDate IS NULL)
  AND substr(l.loan_at, 1, 10) < :endDate
  AND (substr(l.loan_at, 1, 10) >= :bucket OR :bucket IS NULL)
  AND (substr(l.loan_at, 1, 10) < :bucketEnd OR :bucketEnd IS NULL)
  AND l.loan_at <= :asOf
  AND (:weekday IS NULL OR ((CAST(strftime('%w', substr(l.loan_at, 1, 10)) AS INTEGER) + 6) % 7 + 1) = :weekday)
  AND (:zoneId IS NULL OR c.zone_id = :zoneId)
  AND (:categoryId IS NULL OR b.category_id = :categoryId)
  AND (:readerType IS NULL OR r.reader_type = :readerType)
ORDER BY l.loan_at DESC, l.loan_id ASC
LIMIT :pageSize OFFSET ((:page - 1) * :pageSize);

-- @query loan_out_count_detail_total
SELECT COUNT(DISTINCT l.loan_id) AS total
FROM loan l
JOIN copy c ON c.copy_id = l.copy_id
JOIN book b ON b.book_id = c.book_id
JOIN reader r ON r.reader_id = l.reader_id
WHERE (substr(l.loan_at, 1, 10) >= :startDate OR :startDate IS NULL)
  AND substr(l.loan_at, 1, 10) < :endDate
  AND (substr(l.loan_at, 1, 10) >= :bucket OR :bucket IS NULL)
  AND (substr(l.loan_at, 1, 10) < :bucketEnd OR :bucketEnd IS NULL)
  AND l.loan_at <= :asOf
  AND (:weekday IS NULL OR ((CAST(strftime('%w', substr(l.loan_at, 1, 10)) AS INTEGER) + 6) % 7 + 1) = :weekday)
  AND (:zoneId IS NULL OR c.zone_id = :zoneId)
  AND (:categoryId IS NULL OR b.category_id = :categoryId)
  AND (:readerType IS NULL OR r.reader_type = :readerType);

-- @query return_count_detail
SELECT l.loan_id AS loanId, l.returned_at AS returnedAt, l.due_date AS dueDate,
  l.copy_id AS copyId, l.reader_id AS readerId
FROM loan l
JOIN copy c ON c.copy_id = l.copy_id
JOIN book b ON b.book_id = c.book_id
JOIN reader r ON r.reader_id = l.reader_id
WHERE l.status = 'returned' AND l.returned_at IS NOT NULL
  AND (substr(l.returned_at, 1, 10) >= :startDate OR :startDate IS NULL)
  AND substr(l.returned_at, 1, 10) < :endDate
  AND (substr(l.returned_at, 1, 10) >= :bucket OR :bucket IS NULL)
  AND (substr(l.returned_at, 1, 10) < :bucketEnd OR :bucketEnd IS NULL)
  AND l.returned_at <= :asOf
  AND (:weekday IS NULL OR ((CAST(strftime('%w', substr(l.returned_at, 1, 10)) AS INTEGER) + 6) % 7 + 1) = :weekday)
  AND (:zoneId IS NULL OR c.zone_id = :zoneId)
  AND (:categoryId IS NULL OR b.category_id = :categoryId)
  AND (:readerType IS NULL OR r.reader_type = :readerType)
ORDER BY l.returned_at DESC, l.loan_id ASC
LIMIT :pageSize OFFSET ((:page - 1) * :pageSize);

-- @query return_count_detail_total
SELECT COUNT(DISTINCT l.loan_id) AS total
FROM loan l
JOIN copy c ON c.copy_id = l.copy_id
JOIN book b ON b.book_id = c.book_id
JOIN reader r ON r.reader_id = l.reader_id
WHERE l.status = 'returned' AND l.returned_at IS NOT NULL
  AND (substr(l.returned_at, 1, 10) >= :startDate OR :startDate IS NULL)
  AND substr(l.returned_at, 1, 10) < :endDate
  AND (substr(l.returned_at, 1, 10) >= :bucket OR :bucket IS NULL)
  AND (substr(l.returned_at, 1, 10) < :bucketEnd OR :bucketEnd IS NULL)
  AND l.returned_at <= :asOf
  AND (:weekday IS NULL OR ((CAST(strftime('%w', substr(l.returned_at, 1, 10)) AS INTEGER) + 6) % 7 + 1) = :weekday)
  AND (:zoneId IS NULL OR c.zone_id = :zoneId)
  AND (:categoryId IS NULL OR b.category_id = :categoryId)
  AND (:readerType IS NULL OR r.reader_type = :readerType);

-- @query returned_on_time_count_detail
SELECT l.loan_id AS loanId, l.returned_at AS returnedAt, l.due_date AS dueDate,
  l.copy_id AS copyId, l.reader_id AS readerId
FROM loan l
JOIN copy c ON c.copy_id = l.copy_id
JOIN book b ON b.book_id = c.book_id
JOIN reader r ON r.reader_id = l.reader_id
WHERE l.status = 'returned' AND l.returned_at IS NOT NULL
  AND substr(l.returned_at, 1, 10) <= l.due_date
  AND (substr(l.returned_at, 1, 10) >= :startDate OR :startDate IS NULL)
  AND substr(l.returned_at, 1, 10) < :endDate
  AND (substr(l.returned_at, 1, 10) >= :bucket OR :bucket IS NULL)
  AND (substr(l.returned_at, 1, 10) < :bucketEnd OR :bucketEnd IS NULL)
  AND l.returned_at <= :asOf
  AND (:weekday IS NULL OR ((CAST(strftime('%w', substr(l.returned_at, 1, 10)) AS INTEGER) + 6) % 7 + 1) = :weekday)
  AND (:zoneId IS NULL OR c.zone_id = :zoneId)
  AND (:categoryId IS NULL OR b.category_id = :categoryId)
  AND (:readerType IS NULL OR r.reader_type = :readerType)
ORDER BY l.returned_at DESC, l.loan_id ASC
LIMIT :pageSize OFFSET ((:page - 1) * :pageSize);

-- @query returned_on_time_count_detail_total
SELECT COUNT(DISTINCT l.loan_id) AS total
FROM loan l
JOIN copy c ON c.copy_id = l.copy_id
JOIN book b ON b.book_id = c.book_id
JOIN reader r ON r.reader_id = l.reader_id
WHERE l.status = 'returned' AND l.returned_at IS NOT NULL
  AND substr(l.returned_at, 1, 10) <= l.due_date
  AND (substr(l.returned_at, 1, 10) >= :startDate OR :startDate IS NULL)
  AND substr(l.returned_at, 1, 10) < :endDate
  AND (substr(l.returned_at, 1, 10) >= :bucket OR :bucket IS NULL)
  AND (substr(l.returned_at, 1, 10) < :bucketEnd OR :bucketEnd IS NULL)
  AND l.returned_at <= :asOf
  AND (:weekday IS NULL OR ((CAST(strftime('%w', substr(l.returned_at, 1, 10)) AS INTEGER) + 6) % 7 + 1) = :weekday)
  AND (:zoneId IS NULL OR c.zone_id = :zoneId)
  AND (:categoryId IS NULL OR b.category_id = :categoryId)
  AND (:readerType IS NULL OR r.reader_type = :readerType);

-- @query overdue_returned_count_detail
SELECT l.loan_id AS loanId, l.returned_at AS returnedAt, l.due_date AS dueDate,
  l.copy_id AS copyId, l.reader_id AS readerId
FROM loan l
JOIN copy c ON c.copy_id = l.copy_id
JOIN book b ON b.book_id = c.book_id
JOIN reader r ON r.reader_id = l.reader_id
WHERE l.status = 'returned' AND l.returned_at IS NOT NULL
  AND substr(l.returned_at, 1, 10) > l.due_date
  AND (substr(l.returned_at, 1, 10) >= :startDate OR :startDate IS NULL)
  AND substr(l.returned_at, 1, 10) < :endDate
  AND (substr(l.returned_at, 1, 10) >= :bucket OR :bucket IS NULL)
  AND (substr(l.returned_at, 1, 10) < :bucketEnd OR :bucketEnd IS NULL)
  AND l.returned_at <= :asOf
  AND (:weekday IS NULL OR ((CAST(strftime('%w', substr(l.returned_at, 1, 10)) AS INTEGER) + 6) % 7 + 1) = :weekday)
  AND (:zoneId IS NULL OR c.zone_id = :zoneId)
  AND (:categoryId IS NULL OR b.category_id = :categoryId)
  AND (:readerType IS NULL OR r.reader_type = :readerType)
ORDER BY l.returned_at DESC, l.loan_id ASC
LIMIT :pageSize OFFSET ((:page - 1) * :pageSize);

-- @query overdue_returned_count_detail_total
SELECT COUNT(DISTINCT l.loan_id) AS total
FROM loan l
JOIN copy c ON c.copy_id = l.copy_id
JOIN book b ON b.book_id = c.book_id
JOIN reader r ON r.reader_id = l.reader_id
WHERE l.status = 'returned' AND l.returned_at IS NOT NULL
  AND substr(l.returned_at, 1, 10) > l.due_date
  AND (substr(l.returned_at, 1, 10) >= :startDate OR :startDate IS NULL)
  AND substr(l.returned_at, 1, 10) < :endDate
  AND (substr(l.returned_at, 1, 10) >= :bucket OR :bucket IS NULL)
  AND (substr(l.returned_at, 1, 10) < :bucketEnd OR :bucketEnd IS NULL)
  AND l.returned_at <= :asOf
  AND (:weekday IS NULL OR ((CAST(strftime('%w', substr(l.returned_at, 1, 10)) AS INTEGER) + 6) % 7 + 1) = :weekday)
  AND (:zoneId IS NULL OR c.zone_id = :zoneId)
  AND (:categoryId IS NULL OR b.category_id = :categoryId)
  AND (:readerType IS NULL OR r.reader_type = :readerType);

-- @query overdue_open_loan_count_detail
-- overdueDays = 快照日 - 到期日（仅到期日<快照日时计入，下限 0 由谓词保证）。
SELECT l.loan_id AS loanId, l.due_date AS dueDate,
  CAST(julianday(:snapshotDate) - julianday(l.due_date) AS INTEGER) AS overdueDays,
  l.copy_id AS copyId, l.reader_id AS readerId, c.zone_id AS zoneId, b.category_id AS categoryId
FROM loan l
JOIN copy c ON c.copy_id = l.copy_id
JOIN book b ON b.book_id = c.book_id
JOIN reader r ON r.reader_id = l.reader_id
WHERE l.status = 'active' AND l.due_date < :snapshotDate AND l.loan_at <= :asOf
  AND (:zoneId IS NULL OR c.zone_id = :zoneId)
  AND (:categoryId IS NULL OR b.category_id = :categoryId)
  AND (:readerType IS NULL OR r.reader_type = :readerType)
ORDER BY overdueDays DESC, l.loan_id ASC
LIMIT :pageSize OFFSET ((:page - 1) * :pageSize);

-- @query overdue_open_loan_count_detail_total
SELECT COUNT(DISTINCT l.loan_id) AS total
FROM loan l
JOIN copy c ON c.copy_id = l.copy_id
JOIN book b ON b.book_id = c.book_id
JOIN reader r ON r.reader_id = l.reader_id
WHERE l.status = 'active' AND l.due_date < :snapshotDate AND l.loan_at <= :asOf
  AND (:zoneId IS NULL OR c.zone_id = :zoneId)
  AND (:categoryId IS NULL OR b.category_id = :categoryId)
  AND (:readerType IS NULL OR r.reader_type = :readerType);

-- @query overdue_open_reader_count_detail
SELECT DISTINCT r.reader_id AS readerId, r.reader_type AS readerType
FROM loan l
JOIN reader r ON r.reader_id = l.reader_id
JOIN copy c ON c.copy_id = l.copy_id
JOIN book b ON b.book_id = c.book_id
WHERE l.status = 'active' AND l.due_date < :snapshotDate AND l.loan_at <= :asOf
  AND (:zoneId IS NULL OR c.zone_id = :zoneId)
  AND (:categoryId IS NULL OR b.category_id = :categoryId)
  AND (:readerType IS NULL OR r.reader_type = :readerType)
ORDER BY r.reader_id ASC
LIMIT :pageSize OFFSET ((:page - 1) * :pageSize);

-- @query overdue_open_reader_count_detail_total
SELECT COUNT(DISTINCT l.reader_id) AS total
FROM loan l
JOIN copy c ON c.copy_id = l.copy_id
JOIN book b ON b.book_id = c.book_id
JOIN reader r ON r.reader_id = l.reader_id
WHERE l.status = 'active' AND l.due_date < :snapshotDate AND l.loan_at <= :asOf
  AND (:zoneId IS NULL OR c.zone_id = :zoneId)
  AND (:categoryId IS NULL OR b.category_id = :categoryId)
  AND (:readerType IS NULL OR r.reader_type = :readerType);

-- @query active_reader_count_detail
SELECT DISTINCT r.reader_id AS readerId, r.reader_type AS readerType
FROM loan l
JOIN reader r ON r.reader_id = l.reader_id
JOIN copy c ON c.copy_id = l.copy_id
JOIN book b ON b.book_id = c.book_id
WHERE (substr(l.loan_at, 1, 10) >= :startDate OR :startDate IS NULL)
  AND substr(l.loan_at, 1, 10) < :endDate
  AND (substr(l.loan_at, 1, 10) >= :bucket OR :bucket IS NULL)
  AND (substr(l.loan_at, 1, 10) < :bucketEnd OR :bucketEnd IS NULL)
  AND l.loan_at <= :asOf
  AND (:weekday IS NULL OR ((CAST(strftime('%w', substr(l.loan_at, 1, 10)) AS INTEGER) + 6) % 7 + 1) = :weekday)
  AND (:zoneId IS NULL OR c.zone_id = :zoneId)
  AND (:categoryId IS NULL OR b.category_id = :categoryId)
  AND (:readerType IS NULL OR r.reader_type = :readerType)
ORDER BY r.reader_id ASC
LIMIT :pageSize OFFSET ((:page - 1) * :pageSize);

-- @query active_reader_count_detail_total
SELECT COUNT(DISTINCT l.reader_id) AS total
FROM loan l
JOIN copy c ON c.copy_id = l.copy_id
JOIN book b ON b.book_id = c.book_id
JOIN reader r ON r.reader_id = l.reader_id
WHERE (substr(l.loan_at, 1, 10) >= :startDate OR :startDate IS NULL)
  AND substr(l.loan_at, 1, 10) < :endDate
  AND (substr(l.loan_at, 1, 10) >= :bucket OR :bucket IS NULL)
  AND (substr(l.loan_at, 1, 10) < :bucketEnd OR :bucketEnd IS NULL)
  AND l.loan_at <= :asOf
  AND (:weekday IS NULL OR ((CAST(strftime('%w', substr(l.loan_at, 1, 10)) AS INTEGER) + 6) % 7 + 1) = :weekday)
  AND (:zoneId IS NULL OR c.zone_id = :zoneId)
  AND (:categoryId IS NULL OR b.category_id = :categoryId)
  AND (:readerType IS NULL OR r.reader_type = :readerType);

-- @query reader_type_count_detail
SELECT r.reader_id AS readerId, r.reader_type AS readerType, r.registered_at AS registeredAt
FROM reader r
WHERE r.registered_at <= :asOf
  AND (:readerType IS NULL OR r.reader_type = :readerType)
ORDER BY r.reader_id ASC
LIMIT :pageSize OFFSET ((:page - 1) * :pageSize);

-- @query reader_type_count_detail_total
SELECT COUNT(*) AS total
FROM reader r
WHERE r.registered_at <= :asOf
  AND (:readerType IS NULL OR r.reader_type = :readerType);

-- @query damaged_event_count_detail
SELECT h.event_id AS eventId, h.copy_id AS copyId, h.business_at AS businessAt,
  c.zone_id AS zoneId, b.category_id AS categoryId, h.reason AS reason
FROM copy_status_history h
JOIN copy c ON c.copy_id = h.copy_id
JOIN book b ON b.book_id = c.book_id
WHERE h.to_status = 'damaged'
  AND (substr(h.business_at, 1, 10) >= :startDate OR :startDate IS NULL)
  AND substr(h.business_at, 1, 10) < :endDate
  AND (substr(h.business_at, 1, 10) >= :bucket OR :bucket IS NULL)
  AND (substr(h.business_at, 1, 10) < :bucketEnd OR :bucketEnd IS NULL)
  AND h.business_at <= :asOf
  AND (:weekday IS NULL OR ((CAST(strftime('%w', substr(h.business_at, 1, 10)) AS INTEGER) + 6) % 7 + 1) = :weekday)
  AND (:zoneId IS NULL OR c.zone_id = :zoneId)
  AND (:categoryId IS NULL OR b.category_id = :categoryId)
ORDER BY h.business_at DESC, h.event_id ASC
LIMIT :pageSize OFFSET ((:page - 1) * :pageSize);

-- @query damaged_event_count_detail_total
SELECT COUNT(DISTINCT h.event_id) AS total
FROM copy_status_history h
JOIN copy c ON c.copy_id = h.copy_id
JOIN book b ON b.book_id = c.book_id
WHERE h.to_status = 'damaged'
  AND (substr(h.business_at, 1, 10) >= :startDate OR :startDate IS NULL)
  AND substr(h.business_at, 1, 10) < :endDate
  AND (substr(h.business_at, 1, 10) >= :bucket OR :bucket IS NULL)
  AND (substr(h.business_at, 1, 10) < :bucketEnd OR :bucketEnd IS NULL)
  AND h.business_at <= :asOf
  AND (:weekday IS NULL OR ((CAST(strftime('%w', substr(h.business_at, 1, 10)) AS INTEGER) + 6) % 7 + 1) = :weekday)
  AND (:zoneId IS NULL OR c.zone_id = :zoneId)
  AND (:categoryId IS NULL OR b.category_id = :categoryId);

-- @query lost_event_count_detail
SELECT h.event_id AS eventId, h.copy_id AS copyId, h.business_at AS businessAt,
  c.zone_id AS zoneId, b.category_id AS categoryId, h.reason AS reason
FROM copy_status_history h
JOIN copy c ON c.copy_id = h.copy_id
JOIN book b ON b.book_id = c.book_id
WHERE h.to_status = 'lost'
  AND (substr(h.business_at, 1, 10) >= :startDate OR :startDate IS NULL)
  AND substr(h.business_at, 1, 10) < :endDate
  AND (substr(h.business_at, 1, 10) >= :bucket OR :bucket IS NULL)
  AND (substr(h.business_at, 1, 10) < :bucketEnd OR :bucketEnd IS NULL)
  AND h.business_at <= :asOf
  AND (:weekday IS NULL OR ((CAST(strftime('%w', substr(h.business_at, 1, 10)) AS INTEGER) + 6) % 7 + 1) = :weekday)
  AND (:zoneId IS NULL OR c.zone_id = :zoneId)
  AND (:categoryId IS NULL OR b.category_id = :categoryId)
ORDER BY h.business_at DESC, h.event_id ASC
LIMIT :pageSize OFFSET ((:page - 1) * :pageSize);

-- @query lost_event_count_detail_total
SELECT COUNT(DISTINCT h.event_id) AS total
FROM copy_status_history h
JOIN copy c ON c.copy_id = h.copy_id
JOIN book b ON b.book_id = c.book_id
WHERE h.to_status = 'lost'
  AND (substr(h.business_at, 1, 10) >= :startDate OR :startDate IS NULL)
  AND substr(h.business_at, 1, 10) < :endDate
  AND (substr(h.business_at, 1, 10) >= :bucket OR :bucket IS NULL)
  AND (substr(h.business_at, 1, 10) < :bucketEnd OR :bucketEnd IS NULL)
  AND h.business_at <= :asOf
  AND (:weekday IS NULL OR ((CAST(strftime('%w', substr(h.business_at, 1, 10)) AS INTEGER) + 6) % 7 + 1) = :weekday)
  AND (:zoneId IS NULL OR c.zone_id = :zoneId)
  AND (:categoryId IS NULL OR b.category_id = :categoryId);
