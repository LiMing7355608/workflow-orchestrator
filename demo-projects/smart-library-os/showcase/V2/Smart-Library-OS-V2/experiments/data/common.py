"""数据实验共享常量、规范化哈希、环境信息与时间工具。

重要约定（与 contracts/trial/metrics.yaml、docs/trial/run-protocol.md 对齐）：
- 业务时区固定 Asia/Shanghai（+08:00），所有业务时间字符串形如
  ``YYYY-MM-DDTHH:MM:SS+08:00``；
- 数据时间窗（默认）2023-12-01T00:00:00+08:00 至 2026-11-30T23:59:59+08:00（含），
  统计区间左闭右开 [startDate, endDate)，endDate 默认且最大为 2026-12-01；
- 固定种子 20261228；生成器版本见 GENERATOR_VERSION。
- 本模块不读取机器时钟参与业务计算；``utc_now_iso`` 只用于报告元数据。
"""

from __future__ import annotations

import hashlib
import json
import os
import platform
import re
import sqlite3
import sys
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
SCHEMA_PATH = REPO_ROOT / "backend" / "trial_schema.sql"

EXPERIMENT_VERSION = "1.1.0-trial-data-exp"
# 1.1.0：对齐后端返工后的原型模型（reader_loan_span 触发器、daily_loan_agg 按日聚合、
# loan.returned_on_time 生成列），核心表哈希扩展为 9 张表（v2 规则）。
GENERATOR_VERSION = "1.1.0-trial-data-exp"

DEFAULT_SEED = 20261228
DEFAULT_SNAPSHOT_DATE = "2026-11-30"
DEFAULT_CUTOFF_AT = "2026-11-30T23:59:59+08:00"
DEFAULT_END_DATE = "2026-12-01"
WINDOW_START_DATE = "2023-12-01"
WINDOW_START_ISO = "2023-12-01T00:00:00+08:00"
TIMEZONE_NAME = "Asia/Shanghai"
BUSINESS_OFFSET = timedelta(hours=8)
DATA_LABEL = "模拟数据"
LOAN_PERIOD_DAYS = 14

FORMAL_SCALE = {"book": 10000, "copy": 50000, "reader": 20000, "loan": 300000}

COPY_STATUSES = ("available", "on_loan", "lost", "damaged", "withdrawn")
LOAN_STATUSES = ("active", "returned", "lost")
READER_TYPES = ("student", "staff", "public")

# 核心表及其主键列（复合主键按列顺序）、列顺序（列顺序是规范化哈希的一部分，不得随意改动）。
CORE_TABLES: dict[str, tuple[tuple[str, ...], tuple[str, ...]]] = {
    "zone": (("zone_id",), ("zone_id", "name")),
    "category": (("category_id",), ("category_id", "name", "parent_id")),
    "book": (
        ("book_id",),
        ("book_id", "isbn", "title", "author", "category_id", "publish_year", "created_at"),
    ),
    "copy": (
        ("copy_id",),
        ("copy_id", "book_id", "barcode", "zone_id", "status", "status_updated_at", "registered_at"),
    ),
    "reader": (
        ("reader_id",),
        (
            "reader_id",
            "card_no",
            "display_name",
            "reader_type",
            "loan_limit",
            "restricted",
            "restricted_reason",
            "registered_at",
        ),
    ),
    "loan": (
        ("loan_id",),
        (
            "loan_id",
            "reader_id",
            "copy_id",
            "book_id",
            "loan_at",
            "due_date",
            "returned_at",
            "status",
            "returned_on_time",
        ),
    ),
    "copy_status_history": (
        ("event_id",),
        (
            "event_id",
            "copy_id",
            "from_status",
            "to_status",
            "business_at",
            "cascaded_loan_id",
            "cascaded_loan_status",
            "reason",
        ),
    ),
    # 派生表：由事件顺序与聚合规则唯一决定，纳入内容哈希以证明跨环境一致（v2）。
    "reader_loan_span": (
        ("reader_id",),
        ("reader_id", "first_loan_at", "last_loan_at"),
    ),
    "daily_loan_agg": (
        ("day", "zone_id", "category_id", "reader_type"),
        ("day", "zone_id", "category_id", "reader_type",
         "loan_count", "return_count", "on_time_count", "overdue_count"),
    ),
}
CORE_TABLE_ORDER = (
    "zone",
    "category",
    "book",
    "copy",
    "reader",
    "loan",
    "copy_status_history",
    "reader_loan_span",
    "daily_loan_agg",
)
DERIVED_TABLES = ("reader_loan_span", "daily_loan_agg")

HASH_ALGORITHM = "sha256"
HASH_RULE = (
    "normalized-content-v2: 对 CORE_TABLE_ORDER 中 9 张表（zone/category/book/copy/reader/loan/"
    "copy_status_history/reader_loan_span/daily_loan_agg），按 CORE_TABLES 的主键列（复合主键逐列）"
    "COLLATE BINARY 升序读取，取 CORE_TABLES 定义的列顺序（含生成列 loan.returned_on_time）；"
    "表头写入 'table=<name>\\ncolumns=<c1,c2,...>\\n'，每行写入 canonical JSON 数组"
    "（ensure_ascii=True, separators=(',',':')，NULL→null，整数不加引号）加换行；"
    "末尾写入 'rows=<n>\\n'。每表摘要为 SHA-256 十六进制；总哈希为对 'normalized-content-v2\\n' "
    "与依次拼接的各表 '<table>:<sha256>\\n' 再做 SHA-256。dataset_meta / idempotency_record 不参与内容哈希。"
)

_TIMESTAMP_RE = re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+08:00$")


# ---------------------------------------------------------------------------
# 时间与输入解析
# ---------------------------------------------------------------------------


def parse_as_of(value: str) -> tuple[datetime, str]:
    """校验 as-of / cutoff 字符串（必须带 +08:00，秒精度），返回 (datetime, 规范化字符串)。"""
    if not isinstance(value, str) or not value.strip():
        raise ValueError("as-of 不能为空，须为带 +08:00 的 ISO 8601 业务时间")
    text = value.strip()
    try:
        parsed = datetime.fromisoformat(text)
    except ValueError as exc:
        raise ValueError(f"as-of 格式错误：{value!r}（{exc}）") from exc
    if parsed.tzinfo is None:
        raise ValueError("as-of 缺少时区，必须使用 +08:00")
    if parsed.utcoffset() != BUSINESS_OFFSET:
        raise ValueError("as-of 必须使用业务时区 +08:00（Asia/Shanghai）")
    if parsed.microsecond:
        raise ValueError("as-of 精度须到秒，不接受小数秒")
    normalized = parsed.strftime("%Y-%m-%dT%H:%M:%S+08:00")
    if parsed.date() < date.fromisoformat(WINDOW_START_DATE):
        raise ValueError(f"as-of 早于数据窗起点 {WINDOW_START_DATE}")
    return parsed, normalized


def end_date_for_snapshot(snapshot_date: str) -> str:
    """快照日次日（统计区间右开边界）。"""
    return (date.fromisoformat(snapshot_date) + timedelta(days=1)).isoformat()


def is_business_timestamp(value: object) -> bool:
    if not isinstance(value, str) or not _TIMESTAMP_RE.match(value):
        return False
    try:
        parsed = datetime.fromisoformat(value)
    except ValueError:
        return False
    return parsed.utcoffset() == BUSINESS_OFFSET


def utc_now_iso() -> str:
    """仅用于报告生成时间（不参与任何业务或数据计算）。"""
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def datetime_to_iso(dt: datetime) -> str:
    return dt.strftime("%Y-%m-%dT%H:%M:%S+08:00")


# ---------------------------------------------------------------------------
# 环境信息
# ---------------------------------------------------------------------------


def environment_info() -> dict:
    return {
        "python": sys.version.split()[0],
        "pythonImplementation": platform.python_implementation(),
        "pythonCompiler": platform.python_compiler(),
        "platform": platform.platform(),
        "system": platform.system(),
        "release": platform.release(),
        "machine": platform.machine(),
        "processor": platform.processor(),
        "cpuCount": os.cpu_count(),
        "sqlite": sqlite3.sqlite_version,
        "generatorVersion": GENERATOR_VERSION,
        "experimentVersion": EXPERIMENT_VERSION,
        "hashAlgorithm": HASH_ALGORITHM,
    }


# ---------------------------------------------------------------------------
# 规范化内容哈希
# ---------------------------------------------------------------------------


def _serialize_cell(value: object) -> object:
    if value is None or isinstance(value, (str, int, float, bool)):
        return value
    if isinstance(value, (bytes, bytearray, memoryview)):
        return bytes(value).hex()
    return str(value)


def normalized_table_hash(conn: sqlite3.Connection, table: str) -> dict:
    """按主键（复合主键逐列）升序与固定 JSON 序列化规则计算单表内容哈希。"""
    pk_columns, columns = CORE_TABLES[table]
    select_cols = ", ".join(columns)
    order_by = ", ".join(f'"{col}" COLLATE BINARY' for col in pk_columns)
    sql = f'SELECT {select_cols} FROM "{table}" ORDER BY {order_by}'
    digest = hashlib.sha256()
    digest.update(f"table={table}\ncolumns={','.join(columns)}\n".encode("ascii"))
    rows = 0
    for row in conn.execute(sql):
        payload = json.dumps(
            [_serialize_cell(cell) for cell in row], ensure_ascii=True, separators=(",", ":")
        )
        digest.update(payload.encode("ascii"))
        digest.update(b"\n")
        rows += 1
    digest.update(f"rows={rows}\n".encode("ascii"))
    return {"rows": rows, "sha256": digest.hexdigest()}


def normalized_content_hash(conn: sqlite3.Connection, tables: tuple[str, ...] = CORE_TABLE_ORDER) -> dict:
    """计算全部核心表的内容哈希与总哈希。"""
    per_table: dict[str, dict] = {}
    overall = hashlib.sha256()
    overall.update(b"normalized-content-v2\n")
    for table in tables:
        info = normalized_table_hash(conn, table)
        per_table[table] = info
        overall.update(f"{table}:{info['sha256']}\n".encode("ascii"))
    return {
        "algorithm": HASH_ALGORITHM,
        "rule": HASH_RULE,
        "tables": per_table,
        "contentHash": overall.hexdigest(),
    }


def table_counts(conn: sqlite3.Connection) -> dict[str, int]:
    names = [
        row[0]
        for row in conn.execute(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name"
        )
    ]
    return {name: conn.execute(f'SELECT COUNT(*) FROM "{name}"').fetchone()[0] for name in names}


def schema_statements() -> tuple[list[str], list[str]]:
    """读取原型 DDL，按 sqlite3.complete_statement 拆分为 (建表/触发器语句, 索引语句)。

    必须按完整语句边界拆分：触发器体（BEGIN ... END;）内部含分号，简单 split(';')
    会把 CREATE TRIGGER 截断。建表与触发器在批量装载前执行（触发器需在装载 loan 时生效），
    索引在数据装载后创建以加速批量写入并让部分唯一索引在装载时即校验。
    """
    sql = SCHEMA_PATH.read_text(encoding="utf-8")
    first_phase: list[str] = []
    index_statements: list[str] = []
    buffer: list[str] = []
    for raw_line in sql.splitlines(keepends=True):
        buffer.append(raw_line)
        candidate = "".join(buffer)
        if not sqlite3.complete_statement(candidate):
            continue
        # 去掉整行注释后保留 SQL 主体（去掉语句末尾分号）
        lines = [line for line in candidate.splitlines() if not line.strip().startswith("--")]
        stmt = "\n".join(lines).strip().rstrip(";").strip()
        buffer = []
        if not stmt:
            continue
        upper = stmt.upper()
        if upper.startswith("CREATE INDEX") or upper.startswith("CREATE UNIQUE INDEX"):
            index_statements.append(stmt)
        else:
            first_phase.append(stmt)
    leftover = "".join(buffer).strip()
    if leftover:
        raise ValueError(f"DDL 存在未闭合语句：{leftover[:120]!r}")
    return first_phase, index_statements


def populate_daily_loan_agg(conn: sqlite3.Connection) -> None:
    """按 backend.library._bump_daily_agg 的同一口径从明细重建 daily_loan_agg。

    口径：loan_count 按 loan_at 业务日；return_count / on_time_count / overdue_count 按
    returned_at 业务日（仅 status='returned' 且 returned_at 非空）；维度取册件阅览区、
    书目分类、读者当前类型（A-12：无类型变更）。只应在聚合表为空的全新库/夹具上调用。
    """
    conn.execute(
        "INSERT INTO daily_loan_agg (day, zone_id, category_id, reader_type,"
        " loan_count, return_count, on_time_count, overdue_count)"
        " SELECT substr(l.loan_at, 1, 10), c.zone_id, b.category_id, r.reader_type,"
        " COUNT(*), 0, 0, 0"
        " FROM loan l JOIN copy c ON c.copy_id = l.copy_id"
        " JOIN book b ON b.book_id = c.book_id JOIN reader r ON r.reader_id = l.reader_id"
        " GROUP BY 1, 2, 3, 4"
    )
    conn.execute(
        "INSERT INTO daily_loan_agg (day, zone_id, category_id, reader_type,"
        " loan_count, return_count, on_time_count, overdue_count)"
        " SELECT substr(l.returned_at, 1, 10), c.zone_id, b.category_id, r.reader_type,"
        " 0, COUNT(*), SUM(CASE WHEN date(l.returned_at, '+08:00') <= l.due_date THEN 1 ELSE 0 END),"
        " SUM(CASE WHEN date(l.returned_at, '+08:00') > l.due_date THEN 1 ELSE 0 END)"
        " FROM loan l JOIN copy c ON c.copy_id = l.copy_id"
        " JOIN book b ON b.book_id = c.book_id JOIN reader r ON r.reader_id = l.reader_id"
        " WHERE l.status = 'returned' AND l.returned_at IS NOT NULL"
        " GROUP BY 1, 2, 3, 4"
        " ON CONFLICT(day, zone_id, category_id, reader_type) DO UPDATE SET"
        " return_count = return_count + excluded.return_count,"
        " on_time_count = on_time_count + excluded.on_time_count,"
        " overdue_count = overdue_count + excluded.overdue_count"
    )


def connect_plain(db_path: str | Path) -> sqlite3.Connection:
    """用于批量装载/读取的连接（tuple 行，便于大表扫描）。"""
    conn = sqlite3.connect(str(db_path))
    return conn


def json_dump_atomic(path: str | Path, payload: object) -> Path:
    target = Path(path)
    target.parent.mkdir(parents=True, exist_ok=True)
    tmp = target.with_name(target.name + ".tmp")
    tmp.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    os.replace(tmp, target)
    return target


def read_dataset_meta(conn: sqlite3.Connection) -> dict[str, str]:
    try:
        return {row[0]: row[1] for row in conn.execute("SELECT key, value FROM dataset_meta")}
    except sqlite3.Error:
        return {}
