-- Smart Library OS V2 · 借还读写语句目录（v2/service/lending.sql）
-- =====================================================================
-- 适用基线: 签收提交 9e4436c7449a070970e912cc75a1566fa5f29751
--           (run-my70krft-bf30d492 / d830be47-71d5-4745-a61a-5ee64ce9dab6)
-- 冻结依据: contracts/trial/openapi.yaml (DRAFT 0.1.0-trial, x-idempotency-test-protocol)
--           contracts/trial/metrics.yaml#controlDataset (trial-fixture-control-v1)
--           backend/trial_schema.sql (五态册件 A-03 / 三态借阅 A-04)
--           backend/library.py: checkout() / return_loan() / run_idempotent()
--
-- 加载约定（集成节点必须按此约定接入，不得整文件 executescript）:
--   1. 前置: 先在目标库执行 backend/trial_schema.sql 建表（含部分唯一索引
--      uq_loan_active_per_copy、CHECK、外键与触发器）。本文件第 0 节的
--      CREATE INDEX IF NOT EXISTS 只是重复执行的保险，不替代建表。
--   2. 本文件是以 "-- @statement <name>" 分隔的命名语句目录，语句内
--      :name 为 SQLite 命名绑定参数（Python sqlite3 风格）。执行器须按
--      标记拆分、逐条绑定参数执行；严禁用 executescript 整文件执行
--      （含未绑定参数的语句会报错），也严禁用字符串拼接注入参数值。
--   3. 连接须与原生路径一致: PRAGMA foreign_keys=ON, busy_timeout=10000,
--      journal_mode=WAL（见 backend.library.connect）。本文件不写 PRAGMA，
--      避免在已打开事务内静默无效。
--   4. 事务边界（保留原生语义，不得放宽）:
--        BEGIN IMMEDIATE                                  -- 串行化并发写者
--          ... idem.lookup / guards / writes ...
--        COMMIT   成功(2xx)或无变更的回放
--        ROLLBACK 任一异常/守卫不通过/故障注入点 -> 四类记录全部不变
--      业务 409 的持久化是例外: 先 ROLLBACK 业务变更，再以新的小事务
--      BEGIN IMMEDIATE ... COMMIT 只写 idempotency.insert 一行
--      （error.code 对应的 409 错误体含本次 requestId）。
--      422 与 404 不写幂等记录（A-10 persistence）。
--   5. 时间: 所有 businessAt 由调用方先按 normalize_business_time 归一
--      为 "YYYY-MM-DDTHH:MM:SS+08:00" 且 <= cutoffAt
--      (2026-11-30T23:59:59+08:00)，再以 :business_at 绑定。本文件不读
--      机器时钟，不使用 CURRENT_DATE/NOW()/datetime('now')。
--   6. ID 生成: :next_loan_id / :next_event_id 由调用方按
--      idgen.next_loan_id / idgen.next_history_event_id 在同一写事务内
--      先查后插（与 backend.library._next_id 同口径，见第 3 节）。禁止
--      在事务外预生成后跨事务复用。
--
-- 借出（checkout）语句顺序与守卫裁决表（与 backend.library.checkout 一致）:
--   S0 idem.lookup            命中且 hash 同 -> 重放首次响应 (Idempotent-Replayed: true)
--                               命中且 hash 异 -> 409 IDEMPOTENCY_KEY_CONFLICT, 无写入
--   S1 checkout.get_reader    无行 -> 404 NOT_FOUND {resource:reader}
--      checkout.get_copy      无行 -> 404 NOT_FOUND {resource:copy}
--   S2 checkout.guard_reader_registered / guard_copy_registered
--                               business_at < registered_at -> 422 VALIDATION_ERROR
--      checkout.last_event_at business_at < max(business_at) ->
--                               422 BUSINESS_TIME_OUT_OF_ORDER
--                               （注: 该码见 baseline-contract.json 的差异登记
--                                D-01，openapi.yaml x-error-codes 未列其名）
--   S3 checkout.reader_restricted  =1 -> 409 READER_RESTRICTED（持久化 409）
--      checkout.copy_status       !=available -> 409 COPY_NOT_AVAILABLE
--      checkout.reader_active_count >= loan_limit -> 409 READER_LIMIT_REACHED
--   S4 idgen.next_loan_id -> checkout.insert_loan
--      【故障注入点 F1: checkout.after_loan_insert —— 此后任一失败整体回滚】
--      checkout.update_copy_on_loan (守卫 UPDATE, changes!=1 -> 回滚按 409 处理)
--      history.next_event_id -> checkout.insert_history
--      verify.ledger_replay_copy  replayed != copy.status -> 回滚(内部错误)
--      daily_agg.bump (loan_count+1)
--      【故障注入点 F2: checkout.before_commit —— 同一回滚边界】
--   S5 idem.insert (status_code=201, response_body=首次响应) 后 COMMIT
--   结构兜底: 同册第二笔 active 会先被部分唯一索引拒绝
--             (sqlite3.IntegrityError)，执行器必须回滚并映射为
--             409 COPY_NOT_AVAILABLE，不得裸 500。串行化下第二笔通常在
--             S3 已读到 on_loan 而提前拒绝，唯一索引是第二道防线。
--
-- 归还（return）语句顺序与守卫裁决表（与 backend.library.return_loan 一致）:
--   S0 idem.lookup（作用域 POST /api/v1/loans/{loanId}/return，请求哈希含 loanId）
--   S1 return.get_loan        无行 -> 404 NOT_FOUND {resource:loan}
--   S2 return.guard_loan_at   business_at < loan_at -> 422 BUSINESS_TIME_OUT_OF_ORDER
--      checkout.last_event_at business_at < 该册最近事件时间 -> 同上 422
--   S3 return.loan_status     returned -> 409 LOAN_ALREADY_RETURNED（持久化 409）
--                               lost     -> 409 ILLEGAL_TRANSITION（持久化 409）
--   S4 return.update_loan_returned (守卫 UPDATE ... AND status='active',
--      changes!=1 -> 回滚, 按 S3 当前状态映射 409)
--      【故障注入点 F3: return.before_commit —— 此后失败整体回滚】
--      return.update_copy_available
--      checkout.insert_history (cascaded_loan_status=returned)
--      verify.ledger_replay_copy, daily_agg.bump (return_count+1 及
--      on_time_count+1 或 overdue_count+1, 由 :v_on_time/:v_overdue 二选一)
--   S5 idem.insert (200) 后 COMMIT；重复归还的 409 按上文例外持久化，
--      其重放返回首次 409 错误体（requestId 为首次请求号）。
--
-- 同册并发 vs 同书目不同册:
--   同册: BEGIN IMMEDIATE 串行化后，后到者在 S3 读到 on_loan -> 409，
--         或在 S4 撞部分唯一索引 -> 409；至多一笔 201。
--   同书目不同册: 两册各自 available，各自 copy_id 的部分唯一索引互不
--         影响，两笔均可 201；不得按 book_id 串行化或拒绝。
--
-- 基线差异警示 D-02（集成前必读，见 v2/evidence/service/baseline-contract.json）:
--   签收基线 HTTP 路径实际落库的 scope 为双前缀
--   "POST POST /api/v1/loans"（_IDEMPOTENT_SCOPES 已含方法, run_idempotent
--   又拼接一次方法）。本文件定义的规范作用域为单前缀
--   "POST /api/v1/loans"（与 openapi.yaml 的 (方法, 路径模板) 三元组一致）。
--   过渡期规则: 在 HTTP 库上执行本文件语句时, idem.lookup 须先按规范
--   作用域查、未命中再按双前缀遗留作用域查（命中即按重放/冲突处理）,
--   idem.insert 在修复落地前写“执行器当前主用作用域”并在交付说明中
--   登记; 集成节点修复双前缀并迁移/兼容旧行后, 统一为规范单前缀。
--   禁止不做兼容直接切规范作用域: 旧幂等行将查不到, 重放退化为重复借出。
--
-- 参数词表:
--   :scope ("POST /api/v1/loans" | "POST /api/v1/loans/{loanId}/return"; 过渡期兼容见上)
--   :idem_key, :request_hash (规范化请求体 JSON 的 SHA-256, 与原生一致),
--   :status_code, :response_body (JSON 文本), :created_at (= asOf 绑定值)
--   :reader_id, :copy_id, :loan_id, :book_id, :event_id
--   :business_at, :due_date (= business_at 日期 +14 天)
--   :from_status, :to_status, :cascaded_loan_id, :cascaded_loan_status
--   :day (business_at 前 10 位), :zone_id, :category_id, :reader_type
--   :v_loan_count, :v_return_count, :v_on_time_count, :v_overdue_count
-- =====================================================================

-- ---------------------------------------------------------------------
-- 0. 结构保险（与 backend/trial_schema.sql 同定义，可重复执行）
-- ---------------------------------------------------------------------

-- @statement schema.ensure_active_unique_index
CREATE UNIQUE INDEX IF NOT EXISTS uq_loan_active_per_copy
    ON loan (copy_id)
    WHERE status = 'active';

-- ---------------------------------------------------------------------
-- 1. 幂等记录（A-10: 作用域 (方法, 路径模板, Idempotency-Key) 的主键）
-- ---------------------------------------------------------------------

-- @statement idem.lookup
SELECT request_hash, status_code, response_body
FROM idempotency_record
WHERE scope = :scope AND idem_key = :idem_key;

-- @statement idem.insert
INSERT INTO idempotency_record (scope, idem_key, request_hash, status_code, response_body, created_at)
VALUES (:scope, :idem_key, :request_hash, :status_code, :response_body, :created_at);

-- ---------------------------------------------------------------------
-- 2. 借出/归还读取与守卫查询
-- ---------------------------------------------------------------------

-- @statement checkout.get_reader
SELECT reader_id, card_no, display_name, reader_type, loan_limit,
       restricted, restricted_reason, registered_at
FROM reader
WHERE reader_id = :reader_id;

-- @statement checkout.get_copy
SELECT copy_id, book_id, barcode, zone_id, status, status_updated_at, registered_at
FROM copy
WHERE copy_id = :copy_id;

-- @statement checkout.guard_reader_registered
-- 返回 1 表示 business_at 不早于读者注册时间（A-06）
SELECT (:business_at >= :reader_registered_at) AS ok;

-- @statement checkout.guard_copy_registered
-- 返回 1 表示 business_at 不早于馆藏册登记时间（A-06）
SELECT (:business_at >= :copy_registered_at) AS ok;

-- @statement checkout.last_event_at
-- 该册最近一次状态事件时间（台账顺序约束）；无事件返回 NULL（登记即起点）
SELECT MAX(business_at) AS last_event_at
FROM copy_status_history
WHERE copy_id = :copy_id;

-- @statement checkout.reader_active_count
SELECT COUNT(*) AS active_loans
FROM loan
WHERE reader_id = :reader_id AND status = 'active';

-- @statement checkout.active_loan_for_copy
-- 该册当前未结借阅（S3/诊断用；至多一行, 由部分唯一索引保证）
SELECT loan_id, reader_id, copy_id, book_id, loan_at, due_date, status
FROM loan
WHERE copy_id = :copy_id AND status = 'active';

-- @statement return.get_loan
SELECT loan_id, reader_id, copy_id, book_id, loan_at, due_date, returned_at, status
FROM loan
WHERE loan_id = :loan_id;

-- @statement return.guard_loan_at
-- 返回 1 表示 business_at 不早于借出时间
SELECT (:business_at >= :loan_at) AS ok;

-- ---------------------------------------------------------------------
-- 3. ID 生成（仅在 BEGIN IMMEDIATE 事务内先查后插，与原生 _next_id 同口径）
-- ---------------------------------------------------------------------

-- @statement idgen.next_loan_id
SELECT 'L' || printf('%04d', COALESCE(MAX(CAST(substr(loan_id, 2) AS INTEGER)), 0) + 1) AS next_id
FROM loan
WHERE loan_id LIKE 'L%';

-- @statement idgen.next_history_event_id
SELECT 'H' || printf('%04d', COALESCE(MAX(CAST(substr(event_id, 2) AS INTEGER)), 0) + 1) AS next_id
FROM copy_status_history
WHERE event_id LIKE 'H%';

-- ---------------------------------------------------------------------
-- 4. 借出写入（守卫 UPDATE 的 changes 必须由执行器核对，!=1 即回滚）
-- ---------------------------------------------------------------------

-- @statement checkout.insert_loan
INSERT INTO loan (loan_id, reader_id, copy_id, book_id, loan_at, due_date, returned_at, status)
VALUES (:loan_id, :reader_id, :copy_id, :book_id, :business_at, :due_date, NULL, 'active');

-- @statement checkout.update_copy_on_loan
-- 守卫更新: 仅当册件仍为 available 才置为 on_loan（changes 应为 1）
UPDATE copy
SET status = 'on_loan', status_updated_at = :business_at
WHERE copy_id = :copy_id AND status = 'available';

-- @statement checkout.insert_history
INSERT INTO copy_status_history (event_id, copy_id, from_status, to_status, business_at,
                                 cascaded_loan_id, cascaded_loan_status, reason)
VALUES (:event_id, :copy_id, :from_status, :to_status, :business_at,
        :cascaded_loan_id, :cascaded_loan_status, NULL);

-- @statement checkout.get_loan_by_id
SELECT loan_id, reader_id, copy_id, book_id, loan_at, due_date, returned_at, status
FROM loan
WHERE loan_id = :loan_id;

-- ---------------------------------------------------------------------
-- 5. 归还写入（守卫 UPDATE 的 changes 必须由执行器核对，!=1 即回滚）
-- ---------------------------------------------------------------------

-- @statement return.update_loan_returned
-- 守卫更新: 仅 active 借阅可归还（changes 应为 1; returned/lost 均不命中）
UPDATE loan
SET status = 'returned', returned_at = :business_at
WHERE loan_id = :loan_id AND status = 'active';

-- @statement return.update_copy_available
-- 守卫更新: 仅当册件仍为 on_loan 才置为 available（changes 应为 1）
UPDATE copy
SET status = 'available', status_updated_at = :business_at
WHERE copy_id = :copy_id AND status = 'on_loan';

-- ---------------------------------------------------------------------
-- 6. 按日聚合增量（与业务写同一事务, 可按明细重建; 四个增量参数二选一非零）
-- ---------------------------------------------------------------------

-- @statement daily_agg.bump
INSERT INTO daily_loan_agg (day, zone_id, category_id, reader_type,
                            loan_count, return_count, on_time_count, overdue_count)
VALUES (:day, :zone_id, :category_id, :reader_type,
        :v_loan_count, :v_return_count, :v_on_time_count, :v_overdue_count)
ON CONFLICT (day, zone_id, category_id, reader_type) DO UPDATE SET
    loan_count    = loan_count + excluded.loan_count,
    return_count  = return_count + excluded.return_count,
    on_time_count = on_time_count + excluded.on_time_count,
    overdue_count = overdue_count + excluded.overdue_count;

-- ---------------------------------------------------------------------
-- 7. 台账回放断言（写路径最后一步; replayed 与 copy.status 不等即回滚）
-- ---------------------------------------------------------------------

-- @statement verify.ledger_replay_copy
SELECT (SELECT status FROM copy WHERE copy_id = :copy_id) AS copy_status,
       (SELECT to_status FROM copy_status_history h
         WHERE h.copy_id = :copy_id
           AND h.business_at = (SELECT MAX(business_at) FROM copy_status_history h2
                                 WHERE h2.copy_id = :copy_id)
         ORDER BY h.event_id DESC LIMIT 1) AS replayed;

-- ---------------------------------------------------------------------
-- 8. 快照与对账只读语句（复演/验收用, 不参与写事务裁决）
-- ---------------------------------------------------------------------

-- @statement snapshot.counts
-- 四类记录计数: 借阅 / 册件 / 状态流水 / 幂等, 附按日聚合行数
SELECT 'loan' AS record, COUNT(*) AS n FROM loan
UNION ALL SELECT 'copy', COUNT(*) FROM copy
UNION ALL SELECT 'copy_status_history', COUNT(*) FROM copy_status_history
UNION ALL SELECT 'idempotency_record', COUNT(*) FROM idempotency_record
UNION ALL SELECT 'daily_loan_agg', COUNT(*) FROM daily_loan_agg;

-- @statement snapshot.copy_status
SELECT copy_id, book_id, status, status_updated_at FROM copy WHERE copy_id = :copy_id;

-- @statement snapshot.history_for_copy
SELECT event_id, copy_id, from_status, to_status, business_at,
       cascaded_loan_id, cascaded_loan_status
FROM copy_status_history
WHERE copy_id = :copy_id
ORDER BY business_at ASC, event_id ASC;

-- @statement snapshot.idempotency_get
SELECT scope, idem_key, request_hash, status_code, response_body, created_at
FROM idempotency_record
WHERE scope = :scope AND idem_key = :idem_key;

-- @statement snapshot.daily_agg_row
SELECT day, zone_id, category_id, reader_type,
       loan_count, return_count, on_time_count, overdue_count
FROM daily_loan_agg
WHERE day = :day AND zone_id = :zone_id AND category_id = :category_id AND reader_type = :reader_type;

-- @statement snapshot.active_per_copy_violations
-- 应恒为空: 任一册件至多一笔 active 借阅（部分唯一索引的只读复核）
SELECT copy_id, COUNT(*) AS active_loans
FROM loan
WHERE status = 'active'
GROUP BY copy_id
HAVING COUNT(*) > 1;

-- @statement snapshot.conservation
SELECT (SELECT COUNT(*) FROM copy) AS copy_total,
       (SELECT COUNT(*) FROM copy WHERE status = 'on_loan') AS on_loan_copy_count,
       (SELECT COUNT(*) FROM loan WHERE status = 'active') AS open_loan_count;
