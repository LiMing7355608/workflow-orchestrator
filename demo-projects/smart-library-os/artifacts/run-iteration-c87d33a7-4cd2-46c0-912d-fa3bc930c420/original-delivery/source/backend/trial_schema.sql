-- 试运行原型 SQLite 模型（TRIAL DRAFT，对应 backend/trial_schema.sql）
-- 状态模型采用试运行假设 A-03（册件五态）与 A-04（借阅三态），
-- 详见 docs/trial/scope-and-decisions.md 第 3 节与 I-R3-2 争议台账。
-- 约束要点（计划书 T3 / 议题 I-R3-2）：
--   1) book 与 copy 分表，借阅关联具体馆藏册；
--   2) 同一册任一时刻至多一笔 active 借阅（部分唯一索引 uq_loan_active_per_copy）；
--   3) 不设可直接加减的冗余库存数量，库存由 copy.status 与 loan 对账推导；
--   4) copy_status_history 是唯一册件状态台账（不可变，只追加）；
--   5) 归还不得早于借出（loan 表 CHECK）。
-- 本脚本可重复执行（IF NOT EXISTS），满足规程 P-3“迁移可重复执行”。

CREATE TABLE IF NOT EXISTS dataset_meta (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

-- 单馆多阅览区（G-5）：阅览区是唯一馆内维度；不建分馆、调拨、在途、预约表（G-4、I-R3-4）
CREATE TABLE IF NOT EXISTS zone (
    zone_id TEXT PRIMARY KEY,
    name    TEXT NOT NULL
);

-- 一级分类；parent_id 预留层级（子类下钻在试运行中延后，A-14）
CREATE TABLE IF NOT EXISTS category (
    category_id TEXT PRIMARY KEY,
    name        TEXT NOT NULL,
    parent_id   TEXT REFERENCES category (category_id)
);

CREATE TABLE IF NOT EXISTS book (
    book_id      TEXT PRIMARY KEY,
    isbn         TEXT NOT NULL UNIQUE,
    title        TEXT NOT NULL,
    author       TEXT NOT NULL DEFAULT '',
    category_id  TEXT NOT NULL REFERENCES category (category_id),
    publish_year INTEGER NOT NULL CHECK (publish_year BETWEEN 1900 AND 2026),
    created_at   TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS copy (
    copy_id           TEXT PRIMARY KEY,
    book_id           TEXT NOT NULL REFERENCES book (book_id),
    barcode           TEXT NOT NULL UNIQUE,
    zone_id           TEXT NOT NULL REFERENCES zone (zone_id),
    status            TEXT NOT NULL CHECK (status IN ('available', 'on_loan', 'lost', 'damaged', 'withdrawn')),
    status_updated_at TEXT NOT NULL,
    registered_at     TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS reader (
    reader_id        TEXT PRIMARY KEY,
    card_no          TEXT NOT NULL UNIQUE,
    display_name     TEXT NOT NULL,
    reader_type      TEXT NOT NULL CHECK (reader_type IN ('student', 'staff', 'public')),
    loan_limit       INTEGER NOT NULL CHECK (loan_limit >= 0),
    restricted       INTEGER NOT NULL DEFAULT 0 CHECK (restricted IN (0, 1)),
    restricted_reason TEXT,
    registered_at    TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS loan (
    loan_id     TEXT PRIMARY KEY,
    reader_id   TEXT NOT NULL REFERENCES reader (reader_id),
    copy_id     TEXT NOT NULL REFERENCES copy (copy_id),
    book_id     TEXT NOT NULL REFERENCES book (book_id),
    loan_at     TEXT NOT NULL,
    due_date    TEXT NOT NULL CHECK (due_date > substr(loan_at, 1, 10)),
    returned_at TEXT,
    status      TEXT NOT NULL CHECK (status IN ('active', 'returned', 'lost')),
    returned_on_time INTEGER GENERATED ALWAYS AS (
        CASE WHEN returned_at IS NULL THEN NULL
             WHEN date(returned_at) <= due_date THEN 1 ELSE 0 END) VIRTUAL,
    CHECK (status != 'returned' OR returned_at IS NOT NULL),
    CHECK (status != 'active' OR returned_at IS NULL),
    CHECK (status != 'lost' OR returned_at IS NULL),
    CHECK (returned_at IS NULL OR returned_at >= loan_at)
);

-- Legacy first/latest loan metadata, retained for compatibility with existing trial databases.
-- A reader's span crossing a selected period does not imply any borrowing inside it.
-- Windowed active-reader metrics use the loan facts and the covering index below.
CREATE TABLE IF NOT EXISTS reader_loan_span (
    reader_id     TEXT PRIMARY KEY REFERENCES reader (reader_id),
    first_loan_at TEXT NOT NULL,
    last_loan_at  TEXT NOT NULL
);

CREATE TRIGGER IF NOT EXISTS trg_reader_loan_span AFTER INSERT ON loan
BEGIN
    INSERT INTO reader_loan_span (reader_id, first_loan_at, last_loan_at)
    VALUES (NEW.reader_id, NEW.loan_at, NEW.loan_at)
    ON CONFLICT (reader_id) DO UPDATE SET
        first_loan_at = MIN(first_loan_at, excluded.first_loan_at),
        last_loan_at = MAX(last_loan_at, excluded.last_loan_at);
END;

-- 按日聚合（计划书 T3/T5：写事务内同步更新，可按明细重建，支撑任意窗口汇总）。
-- 口径：借出按 loan_at 业务日、归还按 returned_at 业务日；维度取写发生时的
-- 册件阅览区 / 书目分类 / 读者当前类型（A-12：试运行无类型变更接口，口径一致）。
-- 明细（含 weekday/bucket 下钻）仍走事实表，聚合仅服务窗口计数与趋势/排行。
CREATE TABLE IF NOT EXISTS daily_loan_agg (
    day           TEXT NOT NULL,
    zone_id       TEXT NOT NULL,
    category_id   TEXT NOT NULL,
    reader_type   TEXT NOT NULL,
    loan_count    INTEGER NOT NULL DEFAULT 0,
    return_count  INTEGER NOT NULL DEFAULT 0,
    on_time_count INTEGER NOT NULL DEFAULT 0,
    overdue_count INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (day, zone_id, category_id, reader_type)
) WITHOUT ROWID;  -- 聚簇索引即整表：窗口 SUM 全部索引内完成（正式规模压测依据）

-- 同一册任一时刻至多一笔未结借阅（G-12 / I-R3-2 的可证伪约束）
CREATE UNIQUE INDEX IF NOT EXISTS uq_loan_active_per_copy
    ON loan (copy_id)
    WHERE status = 'active';

-- 唯一册件状态台账（A-03/I-R3-2：合并后的单一台账，只追加、不修改）
CREATE TABLE IF NOT EXISTS copy_status_history (
    event_id             TEXT PRIMARY KEY,
    copy_id              TEXT NOT NULL REFERENCES copy (copy_id),
    from_status          TEXT NOT NULL CHECK (from_status IN ('available', 'on_loan', 'lost', 'damaged', 'withdrawn')),
    to_status            TEXT NOT NULL CHECK (to_status IN ('available', 'on_loan', 'lost', 'damaged', 'withdrawn')),
    business_at          TEXT NOT NULL,
    cascaded_loan_id     TEXT,
    cascaded_loan_status TEXT CHECK (cascaded_loan_status IS NULL OR cascaded_loan_status IN ('active', 'returned', 'lost')),
    reason               TEXT
);

-- 幂等记录（A-10）：作用域 (HTTP 方法, 路径模板, Idempotency-Key)；
-- 2xx 与 409 结果持久化并可重放，422 与 404 不持久化。
-- created_at 绑定数据集 asOf（试运行不读取机器时钟，I-R3-1 / V-15）。
CREATE TABLE IF NOT EXISTS idempotency_record (
    scope         TEXT NOT NULL,
    idem_key      TEXT NOT NULL,
    request_hash  TEXT NOT NULL,
    status_code   INTEGER NOT NULL,
    response_body TEXT NOT NULL,
    created_at    TEXT NOT NULL,
    PRIMARY KEY (scope, idem_key)
);

-- 统计与筛选所需索引（时间、读者、册件、分类、阅览区）
CREATE INDEX IF NOT EXISTS idx_loan_loan_at       ON loan (loan_at);
CREATE INDEX IF NOT EXISTS idx_loan_returned_at   ON loan (returned_at);
-- 覆盖索引：窗口计数与活跃读者去重可仅扫索引（正式规模 30 万借阅压测依据）
CREATE INDEX IF NOT EXISTS idx_loan_loan_at_reader     ON loan (loan_at, reader_id);
CREATE INDEX IF NOT EXISTS idx_loan_returned_at_reader ON loan (returned_at, reader_id);
-- 归还侧计数（按期/逾期经 returned_on_time 生成列，索引内可判定，免全行回表）。
-- 注意：不加 WHERE 部分索引——参数化的 returned_at 边界无法向 SQLite 证明
-- "returned_at IS NOT NULL"，部分索引会被弃用（正式规模压测实测）。
CREATE INDEX IF NOT EXISTS idx_loan_return_flags ON loan (returned_at, status, returned_on_time);
-- 逾期在借：仅 active；含 loan_at（asOf 上界索引内可判定）与 reader_id（去重计数）
CREATE INDEX IF NOT EXISTS idx_loan_active_due ON loan (due_date, loan_at, reader_id)
    WHERE status = 'active';
-- 明细分页：loanAt DESC, loanId ASC 稳定排序可直接走索引（避免整窗排序）
CREATE INDEX IF NOT EXISTS idx_loan_page_loan_at ON loan (loan_at DESC, loan_id ASC);
CREATE INDEX IF NOT EXISTS idx_loan_page_returned ON loan (returned_at DESC, loan_id ASC);
-- 馆藏册覆盖索引：registered_at 为前导列（时点统计统一带 registered_at <= asOf 上界，
-- 全列覆盖使状态计数、在借计数、状态下钻与库存汇总免回表；正式规模压测依据）
CREATE INDEX IF NOT EXISTS idx_copy_cover ON copy (registered_at, status, copy_id,
                                                    zone_id, book_id, status_updated_at);
-- 分类筛选经 book → copy 方向过滤馆藏册
CREATE INDEX IF NOT EXISTS idx_copy_book ON copy (book_id);
CREATE INDEX IF NOT EXISTS idx_loan_reader        ON loan (reader_id, loan_at);
-- 台账回放探测与按册事件读取的覆盖索引（末事件 to_status 索引内可判定）
CREATE INDEX IF NOT EXISTS idx_history_replay ON copy_status_history (copy_id, business_at,
                                                                        event_id, to_status);
CREATE INDEX IF NOT EXISTS idx_loan_copy          ON loan (copy_id, loan_at);
CREATE INDEX IF NOT EXISTS idx_loan_status        ON loan (status, loan_at);
CREATE INDEX IF NOT EXISTS idx_loan_due           ON loan (due_date);
CREATE INDEX IF NOT EXISTS idx_copy_zone          ON copy (zone_id, status);
CREATE INDEX IF NOT EXISTS idx_copy_registered    ON copy (registered_at);
CREATE INDEX IF NOT EXISTS idx_book_category      ON book (category_id);
CREATE INDEX IF NOT EXISTS idx_reader_type        ON reader (reader_type, registered_at);
CREATE INDEX IF NOT EXISTS idx_history_copy       ON copy_status_history (copy_id, business_at);
CREATE INDEX IF NOT EXISTS idx_history_status     ON copy_status_history (to_status, business_at);
