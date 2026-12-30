"""候选规则对照实验（trial-data-experiments）。

在隔离 SQLite 夹具上比较：
1. 时间边界与逾期定义（I-R3-1、A-07、A-08）：
   - 候选 A（采用）：绑定 snapshotDate=2026-11-30、cutoffAt=2026-11-30T23:59:59+08:00；
     在借逾期 = active 且 due_date < snapshotDate；历史逾期归还 = returned 且归还业务日期 > due_date
     且 returned_at <= cutoffAt；逾期天数 = snapshotDate - due_date（下限 0，仅 >0 时计）。
   - 候选 B（对照，未采用）：due_date <= snapshotDate 即逾期（等日到期也计入，天数 0）。
   - 候选 C（对照，拒绝）：以机器当日（today）为逾期参考日，不绑定数据集截止时刻。
   用 4 个伪时钟（快照日前一天、当天、截止后、跨年）分别重算边界夹具与正式库，验证候选 A 对
   伪时钟不变、等日不逾期、前日计 1 天；并覆盖月末借出次月归还、截止时刻最后一秒可借、
   截止时刻后一秒返回 422 BUSINESS_TIME_OUT_OF_RANGE。
2. 库存状态候选规则（I-R1-1、I-R3-2、I-R3-4、A-03、A-04、BR-3..BR-7）：
   - INV-A（采用）：五态 available/on_loan/lost/damaged/withdrawn + 借阅三态 active/returned/lost；
     遗失同事务关闭 active 借阅；逾期仅为 active 子集，不单列库存状态；单馆多阅览区。
   - INV-B（对照，未采用）：六态草案（含 on_hold 与预约）；与排除预约冲突且域不一致。
   - INV-C（对照，拒绝）：把 overdue 当作独立库存状态（五态之和 ≠ 总册数，或在借重复计数）。
   - INV-D（对照，拒绝）：遗失只改册件不关闭 active 借阅（违反在借双向一一对应）。
   另执行后端真实迁移探针、数据库约束探针，以及注入孤儿状态验证 check_invariants 能报差异。

CLI：
    python -m experiments.data.compare_candidates --formal-db <正式库> --work-dir <目录> [--json-out <路径>]
内部伪时钟模式（由父进程通过环境变量 TRIAL_FAKE_NOW 调用）：
    python -m experiments.data.compare_candidates --clock-probe --db <库> --out <文件>
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import shutil
import sqlite3
import subprocess
import sys
import time as _time_mod
from pathlib import Path

from experiments.data import check_invariants, common

# 伪时钟在导入 backend.library 之前安装（见文件末尾 main 与 run_* 调用）。
_FAKE_CLOCK_INFO: dict | None = None


def install_fake_clock(iso_string: str) -> dict:
    """伪设系统时钟（datetime.datetime.now/today/utcnow、datetime.date.today、time.time）。"""
    global _FAKE_CLOCK_INFO
    fixed = dt.datetime.fromisoformat(iso_string)
    if fixed.tzinfo is None:
        raise ValueError("伪时钟必须带 +08:00")
    real_datetime = dt.datetime
    real_date = dt.date

    class FakeDateTime(real_datetime):
        @classmethod
        def now(cls, tz=None):
            if tz is None:
                return fixed.replace(tzinfo=None)
            return fixed.astimezone(tz)

        @classmethod
        def today(cls):
            return fixed.replace(tzinfo=None)

        @classmethod
        def utcnow(cls):
            return fixed.astimezone(dt.timezone.utc).replace(tzinfo=None)

    class FakeDate(real_date):
        @classmethod
        def today(cls):
            return real_date(fixed.year, fixed.month, fixed.day)

    dt.datetime = FakeDateTime
    dt.date = FakeDate
    epoch = fixed.timestamp()
    _time_mod.time = lambda: epoch
    _time_mod.time_ns = lambda: int(epoch * 1_000_000_000)
    _FAKE_CLOCK_INFO = {
        "fakeNow": iso_string,
        "today": real_date(fixed.year, fixed.month, fixed.day).isoformat(),
    }
    return _FAKE_CLOCK_INFO


if os.environ.get("TRIAL_FAKE_NOW"):
    install_fake_clock(os.environ["TRIAL_FAKE_NOW"])

SNAPSHOT = common.DEFAULT_SNAPSHOT_DATE
CUTOFF = common.DEFAULT_CUTOFF_AT
END_EXCL = "2026-12-01"
WINDOW_START = common.WINDOW_START_ISO
FAKE_CLOCKS = [
    ("C-1", "2026-11-29T12:00:00+08:00", "快照日前一天"),
    ("C-2", "2026-11-30T12:00:00+08:00", "快照日当天"),
    ("C-3", "2026-12-01T00:00:05+08:00", "截止时刻之后（次日零点后 5 秒）"),
    ("C-4", "2027-01-02T09:00:00+08:00", "跨年"),
]


# ---------------------------------------------------------------------------
# 隔离夹具定义
# ---------------------------------------------------------------------------


def _base_meta(dataset_id: str, scale: str = "fixture") -> dict:
    return {
        "datasetId": dataset_id,
        "dataLabel": common.DATA_LABEL,
        "seed": str(common.DEFAULT_SEED),
        "generatorVersion": "fixture-v1",
        "snapshotDate": SNAPSHOT,
        "cutoffAt": CUTOFF,
        "asOf": CUTOFF,
        "timezone": common.TIMEZONE_NAME,
        "scale": scale,
        "windowStart": WINDOW_START,
        "windowEndExclusive": f"{END_EXCL}T00:00:00+08:00",
    }


def time_boundary_fixture_spec() -> dict:
    """时间边界夹具：10 册覆盖五态，7 笔借阅覆盖三态与全部日期边界。"""
    t = lambda s: s  # 时间字符串带 +08:00
    zones = [("ZA", "边界阅览区"), ("ZB", "无馆藏区")]
    categories = [("CA", "文学", None), ("CB", "科技", None)]
    books = [
        ("BA1", "9787000000001", "模拟文学·边界样本（一）", "模拟作者0001", "CA", 2020, "2026-01-01T09:00:00+08:00"),
        ("BA2", "9787000000002", "模拟科技·边界样本（二）", "模拟作者0002", "CB", 2021, "2026-01-01T09:00:00+08:00"),
        ("BB1", "9787000000003", "模拟科技·边界样本（三）", "模拟作者0003", "CB", 2022, "2026-01-01T09:00:00+08:00"),
    ]
    readers = [
        ("RA1", "620000000001", "模拟读者RA1", "student", 5, 0, None, "2026-01-05T09:00:00+08:00"),
        ("RA2", "620000000002", "模拟读者RA2", "staff", 5, 0, None, "2026-01-05T09:05:00+08:00"),
        ("RA3", "620000000003", "模拟读者RA3", "public", 2, 0, None, "2026-09-01T09:00:00+08:00"),
    ]
    reg = "2026-01-10T09:00:00+08:00"
    copies = [
        ("KA1", "BA1", "3100000000001", "ZA", "available", "2026-11-10T09:00:00+08:00", reg),
        ("KA2", "BA1", "3100000000002", "ZA", "on_loan", "2026-11-16T10:00:00+08:00", reg),
        ("KA3", "BA1", "3100000000003", "ZA", "on_loan", "2026-11-15T09:00:00+08:00", reg),
        ("KA4", "BA2", "3100000000004", "ZA", "available", "2026-11-03T10:00:00+08:00", reg),
        ("KA5", "BA2", "3100000000005", "ZA", "on_loan", "2026-09-10T10:00:00+08:00", reg),
        ("KA6", "BA2", "3100000000006", "ZA", "available", "2026-11-02T09:00:00+08:00", reg),
        ("KA7", "BA2", "3100000000007", "ZA", "lost", "2026-10-12T11:00:00+08:00", reg),
        ("KA8", "BA1", "3100000000008", "ZA", "damaged", "2026-11-10T10:00:00+08:00", reg),
        ("KA9", "BA1", "3100000000009", "ZA", "withdrawn", "2026-11-12T10:00:00+08:00", reg),
        ("KA10", "BB1", "3100000000010", "ZA", "available", "2026-11-05T09:00:00+08:00", "2026-11-05T09:00:00+08:00"),
    ]
    loans = [
        ("L0001", "RA1", "KA1", "BA1", "2026-11-03T10:00:00+08:00", "2026-11-17", "2026-11-10T09:00:00+08:00", "returned"),
        ("L0002", "RA2", "KA2", "BA1", "2026-11-16T10:00:00+08:00", "2026-11-30", None, "active"),
        ("L0003", "RA1", "KA3", "BA1", "2026-11-15T09:00:00+08:00", "2026-11-29", None, "active"),
        ("L0004", "RA3", "KA4", "BA2", "2026-10-18T09:00:00+08:00", "2026-11-01", "2026-11-03T10:00:00+08:00", "returned"),
        ("L0005", "RA2", "KA5", "BA2", "2026-09-10T10:00:00+08:00", "2026-09-24", None, "active"),
        ("L0006", "RA3", "KA6", "BA2", "2026-10-28T15:00:00+08:00", "2026-11-11", "2026-11-02T09:00:00+08:00", "returned"),
        ("L0007", "RA1", "KA7", "BA2", "2026-10-05T10:00:00+08:00", "2026-10-19", None, "lost"),
    ]
    # (copy_id, from_status, to_status, business_at, cascaded_loan_id, cascaded_loan_status, reason)
    history = [
        ("KA1", "available", "on_loan", "2026-11-03T10:00:00+08:00", "L0001", "active", None),
        ("KA1", "on_loan", "available", "2026-11-10T09:00:00+08:00", "L0001", "returned", None),
        ("KA2", "available", "on_loan", "2026-11-16T10:00:00+08:00", "L0002", "active", None),
        ("KA3", "available", "on_loan", "2026-11-15T09:00:00+08:00", "L0003", "active", None),
        ("KA4", "available", "on_loan", "2026-10-18T09:00:00+08:00", "L0004", "active", None),
        ("KA4", "on_loan", "available", "2026-11-03T10:00:00+08:00", "L0004", "returned", None),
        ("KA5", "available", "on_loan", "2026-09-10T10:00:00+08:00", "L0005", "active", None),
        ("KA6", "available", "on_loan", "2026-10-28T15:00:00+08:00", "L0006", "active", None),
        ("KA6", "on_loan", "available", "2026-11-02T09:00:00+08:00", "L0006", "returned", None),
        ("KA7", "available", "on_loan", "2026-10-05T10:00:00+08:00", "L0007", "active", None),
        ("KA7", "on_loan", "lost", "2026-10-12T11:00:00+08:00", "L0007", "lost", "读者报失，馆员登记遗失"),
        ("KA8", "available", "damaged", "2026-11-10T10:00:00+08:00", None, None, "馆员登记损坏"),
        ("KA9", "available", "withdrawn", "2026-11-12T10:00:00+08:00", None, None, "馆员注销（剔旧下架）"),
    ]
    return {
        "meta": _base_meta("trial-data-boundary-fixture-v1"),
        "zones": zones, "categories": categories, "books": books, "readers": readers,
        "copies": copies, "loans": loans, "history": history,
    }


def inventory_fixture_spec() -> dict:
    """库存状态夹具：7 册覆盖五态（available 2/on_loan 2/lost 1/damaged 1/withdrawn 1），4 笔借阅覆盖三态。"""
    zones = [("ZA", "一层借阅区"), ("ZB", "二层阅览区"), ("ZC", "无馆藏区")]
    categories = [("CA", "文学", None), ("CB", "科技", None)]
    books = [
        ("BA1", "9787000000011", "模拟文学·馆藏样本（一）", "模拟作者0011", "CA", 2020, "2026-01-01T09:00:00+08:00"),
        ("BA2", "9787000000012", "模拟科技·馆藏样本（二）", "模拟作者0012", "CB", 2021, "2026-01-01T09:00:00+08:00"),
    ]
    readers = [
        ("RA1", "620000000011", "模拟读者RA1", "student", 5, 0, None, "2026-01-05T09:00:00+08:00"),
        ("RA2", "620000000012", "模拟读者RA2", "staff", 5, 0, None, "2026-01-05T09:05:00+08:00"),
        ("RA3", "620000000013", "模拟读者RA3", "public", 3, 0, None, "2026-01-05T09:10:00+08:00"),
    ]
    reg = "2026-01-10T09:00:00+08:00"
    copies = [
        ("KA1", "BA1", "3100000000011", "ZA", "available", "2026-11-10T09:00:00+08:00", reg),
        ("KA2", "BA1", "3100000000012", "ZA", "on_loan", "2026-11-21T10:00:00+08:00", reg),
        ("KA3", "BA2", "3100000000013", "ZA", "on_loan", "2026-11-06T10:00:00+08:00", reg),
        ("KA4", "BA2", "3100000000014", "ZB", "lost", "2026-11-08T10:00:00+08:00", reg),
        ("KA5", "BA1", "3100000000015", "ZB", "damaged", "2026-11-12T09:00:00+08:00", reg),
        ("KA6", "BA2", "3100000000016", "ZB", "withdrawn", "2026-11-14T09:00:00+08:00", reg),
        ("KA7", "BA1", "3100000000017", "ZA", "available", reg, reg),
    ]
    loans = [
        ("L0001", "RA1", "KA1", "BA1", "2026-11-01T10:00:00+08:00", "2026-11-15", "2026-11-10T09:00:00+08:00", "returned"),
        ("L0002", "RA2", "KA2", "BA1", "2026-11-21T10:00:00+08:00", "2026-12-05", None, "active"),
        ("L0003", "RA1", "KA3", "BA2", "2026-11-06T10:00:00+08:00", "2026-11-20", None, "active"),
        ("L0004", "RA3", "KA4", "BA2", "2026-11-02T10:00:00+08:00", "2026-11-16", None, "lost"),
    ]
    history = [
        ("KA1", "available", "on_loan", "2026-11-01T10:00:00+08:00", "L0001", "active", None),
        ("KA1", "on_loan", "available", "2026-11-10T09:00:00+08:00", "L0001", "returned", None),
        ("KA2", "available", "on_loan", "2026-11-21T10:00:00+08:00", "L0002", "active", None),
        ("KA3", "available", "on_loan", "2026-11-06T10:00:00+08:00", "L0003", "active", None),
        ("KA4", "available", "on_loan", "2026-11-02T10:00:00+08:00", "L0004", "active", None),
        ("KA4", "on_loan", "lost", "2026-11-08T10:00:00+08:00", "L0004", "lost", "读者报失，馆员登记遗失"),
        ("KA5", "available", "damaged", "2026-11-12T09:00:00+08:00", None, None, "馆员登记损坏"),
        ("KA6", "available", "withdrawn", "2026-11-14T09:00:00+08:00", None, None, "馆员注销（剔旧下架）"),
    ]
    return {
        "meta": _base_meta("trial-data-inventory-fixture-v1"),
        "zones": zones, "categories": categories, "books": books, "readers": readers,
        "copies": copies, "loans": loans, "history": history,
    }


def fixture_to_dict(spec: dict) -> dict:
    """把夹具定义转为可写入报告的 JSON 结构（保留完整夹具）。"""
    def rows(columns, items):
        return [dict(zip(columns, item)) for item in items]
    return {
        "meta": spec["meta"],
        "zones": rows(["zoneId", "name"], spec["zones"]),
        "categories": rows(["categoryId", "name", "parentId"], spec["categories"]),
        "books": rows(["bookId", "isbn", "title", "author", "categoryId", "publishYear", "createdAt"], spec["books"]),
        "readers": rows(
            ["readerId", "cardNo", "displayName", "readerType", "loanLimit", "restricted",
             "restrictedReason", "registeredAt"], spec["readers"]
        ),
        "copies": rows(
            ["copyId", "bookId", "barcode", "zoneId", "status", "statusUpdatedAt", "registeredAt"], spec["copies"]
        ),
        "loans": rows(
            ["loanId", "readerId", "copyId", "bookId", "loanAt", "dueDate", "returnedAt", "status"],
            spec["loans"],
        ),
        "history": rows(
            ["copyId", "fromStatus", "toStatus", "businessAt", "cascadedLoanId",
             "cascadedLoanStatus", "reason"], spec["history"]
        ),
    }


def build_fixture_db(path: Path, spec: dict) -> Path:
    from backend import library  # 延迟导入，确保伪时钟已安装

    path = Path(path)
    if path.exists():
        path.unlink()
    library.init_db(path)
    conn = library.connect(path)
    try:
        with library.write_transaction(conn):
            conn.executemany("INSERT INTO zone (zone_id, name) VALUES (?, ?)", spec["zones"])
            conn.executemany(
                "INSERT INTO category (category_id, name, parent_id) VALUES (?, ?, ?)", spec["categories"]
            )
            conn.executemany(
                "INSERT INTO book (book_id, isbn, title, author, category_id, publish_year, created_at)"
                " VALUES (?, ?, ?, ?, ?, ?, ?)",
                spec["books"],
            )
            conn.executemany(
                "INSERT INTO reader (reader_id, card_no, display_name, reader_type, loan_limit, restricted,"
                " restricted_reason, registered_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                spec["readers"],
            )
            conn.executemany(
                "INSERT INTO copy (copy_id, book_id, barcode, zone_id, status, status_updated_at, registered_at)"
                " VALUES (?, ?, ?, ?, ?, ?, ?)",
                spec["copies"],
            )
            conn.executemany(
                "INSERT INTO loan (loan_id, reader_id, copy_id, book_id, loan_at, due_date, returned_at, status)"
                " VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                spec["loans"],
            )
            # 与生成器/启动装载器一致：reader_loan_span 由触发器随 loan 插入维护；
            # daily_loan_agg 按明细重建（backend.library._bump_daily_agg 同口径）。
            common.populate_daily_loan_agg(conn)
            events = sorted(spec["history"], key=lambda e: (e[3], e[0], e[1], e[2]))
            for index, event in enumerate(events, start=1):
                conn.execute(
                    "INSERT INTO copy_status_history (event_id, copy_id, from_status, to_status, business_at,"
                    " cascaded_loan_id, cascaded_loan_status, reason) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                    (f"H{index:06d}", *event),
                )
            conn.executemany(
                "INSERT OR REPLACE INTO dataset_meta (key, value) VALUES (?, ?)", sorted(spec["meta"].items())
            )
            conn.execute("ANALYZE")
    finally:
        conn.close()
    return path


def _scratch_copy(source: Path, target: Path) -> Path:
    if target.exists():
        target.unlink()
    shutil.copyfile(source, target)
    return target


def _compact_invariants(result: dict) -> dict:
    """精简不变量结果，保留判定、失败规则与关键差值与细节。"""
    return {
        "ok": result["ok"],
        "summary": result["summary"],
        "failedRuleIds": result["summary"]["failedRuleIds"],
        "checks": [
            {
                "ruleId": c["ruleId"],
                "passed": c["passed"],
                "diff": c["diff"],
                "expected": c["expected"],
                "actual": c["actual"],
            }
            for c in result["checks"]
            if not c["passed"] or c["ruleId"] in ("CON-01", "CON-02", "CON-07", "CON-08", "AGG-01", "AGG-02")
        ],
        "conservation": result["conservation"],
        "derivedAggregates": result.get("derivedAggregates"),
        "reconciliation": {
            "comparisons": result["reconciliation"].get("comparisons"),
            "mismatchCount": result["reconciliation"].get("mismatchCount"),
            "skipped": result["reconciliation"].get("skipped"),
            "backendConservation": result["reconciliation"].get("backendConservation"),
            "queries": [
                {
                    "name": q["name"],
                    "comparisonCount": q["comparisonCount"],
                    "mismatchCount": q["mismatchCount"],
                }
                for q in result["reconciliation"].get("queries", [])
            ],
        },
        "counts": result["counts"],
        "metricsSnapshot": result["metricsSnapshot"],
    }


# ---------------------------------------------------------------------------
# 由 backend.library 执行真实写操作（隔离副本上）
# ---------------------------------------------------------------------------


def _backend_call(conn, *, method: str, path_template: str, idem_key: str, payload: dict, execute) -> dict:
    from backend import library

    try:
        status, body, replayed = library.run_idempotent(
            conn, method=method, path_template=path_template, idem_key=idem_key,
            request_payload=payload, execute=execute, request_id="EXP-CANDIDATES",
        )
        return {"status": status, "body": body, "replayed": replayed, "error": None}
    except library.ApiError as exc:
        return {
            "status": exc.status,
            "error": exc.code,
            "details": getattr(exc, "details", None),
            "body": getattr(exc, "stored_body", None) or None,
        }


def _call_checkout(conn, reader_id: str, copy_id: str, business_at: str, key: str) -> dict:
    from backend import library

    payload = {"readerId": reader_id, "copyId": copy_id, "businessAt": business_at}
    return _backend_call(
        conn, method="POST", path_template="/api/v1/loans", idem_key=key, payload=payload,
        execute=lambda: library.checkout(conn, payload),
    )


def _call_return(conn, loan_id: str, business_at: str, key: str) -> dict:
    from backend import library

    payload = {"businessAt": business_at}
    return _backend_call(
        conn, method="POST", path_template="/api/v1/loans/{loanId}/return", idem_key=key,
        payload={"loanId": loan_id, **payload},
        execute=lambda: library.return_loan(conn, loan_id, payload),
    )


def _call_transition(conn, copy_id: str, action: str, business_at: str, key: str) -> dict:
    from backend import library

    payload = {"action": action, "businessAt": business_at, "reason": "候选规则探针"}
    return _backend_call(
        conn, method="POST", path_template="/api/v1/copies/{copyId}/transitions", idem_key=key,
        payload={"copyId": copy_id, **payload},
        execute=lambda: library.transition_copy(conn, copy_id, payload),
    )


def _db_snapshot(db_path: Path, copy_ids: list[str] | None = None) -> dict:
    conn = sqlite3.connect(str(db_path))
    try:
        out = {
            "loans": conn.execute("SELECT COUNT(*) FROM loan").fetchone()[0],
            "copies": conn.execute("SELECT COUNT(*) FROM copy").fetchone()[0],
            "history": conn.execute("SELECT COUNT(*) FROM copy_status_history").fetchone()[0],
            "idempotency": conn.execute("SELECT COUNT(*) FROM idempotency_record").fetchone()[0],
        }
        if copy_ids:
            out["copyStatus"] = {
                row[0]: row[1]
                for row in conn.execute(
                    f"SELECT copy_id, status FROM copy WHERE copy_id IN ({','.join('?' * len(copy_ids))})",
                    copy_ids,
                )
            }
        out["latestLoan"] = conn.execute(
            "SELECT loan_id, reader_id, copy_id, loan_at, due_date, returned_at, status "
            "FROM loan ORDER BY loan_id DESC LIMIT 1"
        ).fetchone()
        return out
    finally:
        conn.close()


# ---------------------------------------------------------------------------
# 伪时钟探针（子进程中运行，TRIAL_FAKE_NOW 已生效）
# ---------------------------------------------------------------------------


def _scalar(conn: sqlite3.Connection, sql: str, params: tuple = ()) -> int:
    return int(conn.execute(sql, params).fetchone()[0])


def clock_probe(db_path: Path) -> dict:
    """计算候选 A/B/C 与后端 StatsService 对同一库的逾期/窗口指标。"""
    from backend import library  # 延迟导入，确保伪时钟已安装

    db_path = Path(db_path)
    conn = sqlite3.connect(str(db_path))
    try:
        meta = common.read_dataset_meta(conn)
        snapshot = meta.get("snapshotDate", SNAPSHOT)
        cutoff = meta.get("cutoffAt", CUTOFF)
        month_start = f"{snapshot[:8]}01"
        end_default = common.end_date_for_snapshot(snapshot)
        query = {"startDate": month_start, "endDate": end_default}
        direct_a = check_invariants.direct_sql_metrics(conn, query, snapshot, cutoff)
        today = dt.date.today().isoformat()
        machine_now = dt.datetime.now().isoformat(timespec="seconds")

        def overdue_counts(sql_where: str, params: dict) -> dict:
            return {
                "loans": _scalar(
                    conn,
                    f"SELECT COUNT(DISTINCT l.loan_id) FROM loan l JOIN copy c ON c.copy_id=l.copy_id "
                    f"JOIN book b ON b.book_id=c.book_id JOIN reader r ON r.reader_id=l.reader_id WHERE {sql_where}",
                    params,
                ),
                "readers": _scalar(
                    conn,
                    f"SELECT COUNT(DISTINCT l.reader_id) FROM loan l JOIN copy c ON c.copy_id=l.copy_id "
                    f"JOIN book b ON b.book_id=c.book_id JOIN reader r ON r.reader_id=l.reader_id WHERE {sql_where}",
                    params,
                ),
            }

        due_on_snapshot_active = _scalar(
            conn,
            "SELECT COUNT(*) FROM loan WHERE status='active' AND due_date = ? AND loan_at <= ?",
            (snapshot, cutoff),
        )
        due_prev_active = _scalar(
            conn,
            "SELECT COUNT(*) FROM loan WHERE status='active' AND due_date = date(?, '-1 day') AND loan_at <= ?",
            (snapshot, cutoff),
        )
        candidate_a_overdue = overdue_counts(
            "l.status='active' AND l.due_date < :snapshotDate AND l.loan_at <= :asOf",
            {"snapshotDate": snapshot, "asOf": cutoff},
        )
        candidate_b_overdue = overdue_counts(
            "l.status='active' AND l.due_date <= :snapshotDate AND l.loan_at <= :asOf",
            {"snapshotDate": snapshot, "asOf": cutoff},
        )
        # 候选 C：不绑定快照日，以机器当日为参考日（伪时钟可使其漂移）
        candidate_c_overdue = overdue_counts(
            "l.status='active' AND l.due_date < :today AND l.loan_at <= :asOf",
            {"today": today, "asOf": cutoff},
        )
        candidate_c_cutoff_today = overdue_counts(
            "l.status='active' AND l.due_date < :today",
            {"today": today},
        )
    finally:
        conn.close()

    bconn = library.connect(db_path)
    try:
        svc = library.StatsService(bconn)
        sf = library.parse_stats_filter(month_start, end_default)
        drill = library.parse_drill_filter()
        # 直接使用统计模块各指标计算方法（与卡片/健康/明细端点共用同一实现）；
        # 不通过复合端点 cards，因为契约 filterModel 会把不适用于时点指标的时间窗参数
        # 标为 FILTER_NOT_APPLICABLE（value=null），不等于数据口径不一致。
        backend = {
            "copy_total": svc.metric_value("copy_total", sf),
            "copy_status_count": svc.copy_status_counts(sf),
            "on_loan_copy_count": svc.metric_value("on_loan_copy_count", sf),
            "open_loan_count": svc.metric_value("open_loan_count", sf),
            "overdue_open_loan_count": svc.metric_value("overdue_open_loan_count", sf),
            "overdue_open_reader_count": svc.metric_value("overdue_open_reader_count", sf),
            "overdue_returned_count": svc.metric_value("overdue_returned_count", sf),
            "returned_on_time_count": svc.metric_value("returned_on_time_count", sf),
            "return_count": svc.metric_value("return_count", sf),
            "loan_out_count": svc.metric_value("loan_out_count", sf),
            "active_reader_count": svc.metric_value("active_reader_count", sf),
            "damaged_event_count": svc.metric_value("damaged_event_count", sf),
            "lost_event_count": svc.metric_value("lost_event_count", sf),
        }
        for mid in ("on_loan_rate", "overdue_open_rate", "return_on_time_rate", "loans_per_active_reader"):
            ratio = svc.ratio(mid, sf)
            backend[mid] = {
                "value": ratio["value"],
                "numerator": ratio["numerator"],
                "denominator": ratio["denominator"],
            }
        detail = svc.detail("overdue_open_loan_count", sf, drill, 1, 5)
        detail_probe = {
            "total": detail["total"],
            "items": [
                {
                    "loanId": item.get("loanId"),
                    "dueDate": item.get("dueDate"),
                    "overdueDays": item.get("overdueDays"),
                }
                for item in detail["items"][:5]
            ],
        }
        conservation = svc.conservation()
    finally:
        bconn.close()

    adopted_a = {
        "snapshotDate": snapshot,
        "cutoffAt": cutoff,
        "window": query,
        "directSql": direct_a,
        "overdueOpen": candidate_a_overdue,
        "dueOnSnapshotActive": due_on_snapshot_active,
        "duePrevDayActive": due_prev_active,
    }
    return {
        "db": str(db_path.resolve()),
        "dbName": db_path.name,
        "fakeClockInstalled": _FAKE_CLOCK_INFO,
        "machineToday": today,
        "machineNow": machine_now,
        "adoptedA": adopted_a,
        "candidateBInclusiveDue": {
            "rule": "active AND due_date <= snapshotDate",
            "overdueOpen": candidate_b_overdue,
            "deltaLoansVsAdoptedA": candidate_b_overdue["loans"] - candidate_a_overdue["loans"],
            "deltaReadersVsAdoptedA": candidate_b_overdue["readers"] - candidate_a_overdue["readers"],
        },
        "candidateCMachineToday": {
            "rule": "active AND due_date < today（参考日取机器当日，不绑定快照日）",
            "today": today,
            "overdueOpen": candidate_c_overdue,
            "overdueOpenNoCutoff": candidate_c_cutoff_today,
            "deltaLoansVsAdoptedA": candidate_c_overdue["loans"] - candidate_a_overdue["loans"],
        },
        "backendStatsService": {"metrics": backend, "detailOverdueOpen": detail_probe, "conservation": conservation},
    }


# ---------------------------------------------------------------------------
# 时间规则实验
# ---------------------------------------------------------------------------


def _time_fixture_boundary_analysis(fixture_db: Path) -> dict:
    from backend import library

    conn = library.connect(fixture_db)
    try:
        svc = library.StatsService(conn)
        f_oct = library.parse_stats_filter("2026-10-01", "2026-11-01")
        f_nov = library.parse_stats_filter("2026-11-01", "2026-12-01")
        f_full = library.parse_stats_filter(common.WINDOW_START_DATE, "2026-12-01")

        def window_stats(f):
            return {
                "loanOutCount": svc.loan_out_count(f),
                "returnCount": svc.return_count(f),
                "returnedOnTimeCount": svc.returned_on_time_count(f),
                "overdueReturnedCount": svc.overdue_returned_count(f),
                "loanOutLoanIds": [item["loanId"] for item in svc.detail("loan_out_count", f, drill, 1, 50)["items"]],
                "returnLoanIds": [item["loanId"] for item in svc.detail("return_count", f, drill, 1, 50)["items"]],
            }

        drill = library.parse_drill_filter()
        detail_overdue = svc.detail("overdue_open_loan_count", f_nov, drill, 1, 50)
        overdue_items = [
            {"loanId": it["loanId"], "dueDate": it["dueDate"], "overdueDays": it["overdueDays"],
             "copyId": it["copyId"], "readerId": it["readerId"]}
            for it in detail_overdue["items"]
        ]
        nov_metrics: dict[str, dict] = {}
        for mid in ("loan_out_count", "return_count", "returned_on_time_count",
                    "overdue_returned_count", "overdue_open_loan_count",
                    "overdue_open_reader_count", "open_loan_count", "on_loan_copy_count",
                    "copy_total"):
            nov_metrics[mid] = {"value": svc.metric_value(mid, f_nov),
                                "numerator": None, "denominator": None}
        for mid in ("overdue_open_rate", "return_on_time_rate"):
            ratio = svc.ratio(mid, f_nov)
            nov_metrics[mid] = {"value": ratio["value"], "numerator": ratio["numerator"],
                                "denominator": ratio["denominator"]}
        return {
            "overdueOpenDetail": {"total": detail_overdue["total"], "items": overdue_items},
            "dueOnSnapshotActiveLoans": [
                {"loanId": r[0], "dueDate": r[1]}
                for r in conn.execute(
                    "SELECT loan_id, due_date FROM loan WHERE status='active' AND due_date = ? ORDER BY loan_id",
                    (SNAPSHOT,),
                )
            ],
            "duePrevDayActiveLoans": [
                {"loanId": r[0], "dueDate": r[1]}
                for r in conn.execute(
                    "SELECT loan_id, due_date FROM loan WHERE status='active' AND due_date = date(?, '-1 day') "
                    "ORDER BY loan_id",
                    (SNAPSHOT,),
                )
            ],
            "windows": {
                "2026-10": window_stats(f_oct),
                "2026-11": window_stats(f_nov),
                "full36m": window_stats(f_full),
            },
            "novMetrics": nov_metrics,
        }
    finally:
        conn.close()


def _cutoff_runtime_tests(fixture_db: Path, work_dir: Path) -> dict:
    from backend import library

    results: dict = {}
    db_accept = _scratch_copy(fixture_db, work_dir / "time_cutoff_accept.db")
    conn = library.connect(db_accept)
    try:
        before = _db_snapshot(db_accept, ["KA10"])
        before_idem = before["idempotency"]
        resp = _call_checkout(conn, "RA3", "KA10", CUTOFF, "exp-cutoff-accept-1")
        after = _db_snapshot(db_accept, ["KA10"])
        history_row = conn.execute(
            "SELECT event_id, from_status, to_status, business_at, cascaded_loan_id, cascaded_loan_status "
            "FROM copy_status_history WHERE copy_id='KA10' ORDER BY business_at DESC LIMIT 1"
        ).fetchone()
        svc = library.StatsService(conn)
        f_nov = library.parse_stats_filter("2026-11-01", "2026-12-01")
        drill = library.parse_drill_filter()
        metrics_after = {
            "loan_out_count": svc.loan_out_count(f_nov),
            "open_loan_count": svc.open_loan_count(f_nov),
            "on_loan_copy_count": svc.on_loan_copy_count(f_nov),
            "overdue_open_loan_count": svc.overdue_open_loan_count(f_nov),
            "active_reader_count": svc.active_reader_count(f_nov),
        }
        detail_after = svc.detail("loan_out_count", f_nov, drill, 1, 10)
        latest = after["latestLoan"]
        results["cutoffMomentAccepted"] = {
            "description": "businessAt = 2026-11-30T23:59:59+08:00（截止时刻最后一秒）借出 RA3→KA10",
            "request": {"readerId": "RA3", "copyId": "KA10", "businessAt": CUTOFF},
            "expected": {"status": 201, "dueDate": "2026-12-14", "copyStatusAfter": "on_loan",
                         "loanCountBefore": before["loans"], "loanCountAfter": before["loans"] + 1},
            "response": resp,
            "before": before,
            "after": after,
            "latestLoanRow": list(latest) if latest else None,
            "latestHistoryRow": list(history_row) if history_row else None,
            "metricsAfter": metrics_after,
            "detailLoanOutTotalAfter": detail_after["total"],
            "detailLoanOutFirstLoanIdsAfter": [it["loanId"] for it in detail_after["items"][:3]],
            "passed": (
                resp.get("status") == 201
                and resp.get("body", {}).get("dueDate") == "2026-12-14"
                and resp.get("body", {}).get("loanAt") == CUTOFF
                and after["copyStatus"].get("KA10") == "on_loan"
                and after["loans"] == before["loans"] + 1
                and after["history"] == before["history"] + 1
                and after["idempotency"] == before_idem + 1
                and metrics_after["loan_out_count"] == 4
                and detail_after["total"] == 4
                and metrics_after["open_loan_count"] == 4
                and metrics_after["on_loan_copy_count"] == 4
                and metrics_after["overdue_open_loan_count"] == 2
            ),
        }
    finally:
        conn.close()

    db_reject = _scratch_copy(fixture_db, work_dir / "time_cutoff_reject.db")
    conn = library.connect(db_reject)
    try:
        before = _db_snapshot(db_reject, ["KA10"])
        resp = _call_checkout(conn, "RA3", "KA10", "2026-12-01T00:00:00+08:00", "exp-cutoff-reject-1")
        after = _db_snapshot(db_reject, ["KA10"])
        # 同幂等键重试仍应 422（422 不持久化，不返回首次成功）
        retry = _call_checkout(conn, "RA3", "KA10", "2026-12-01T00:00:00+08:00", "exp-cutoff-reject-1")
        after_retry = _db_snapshot(db_reject, ["KA10"])
        results["afterCutoffRejected"] = {
            "description": "businessAt = 2026-12-01T00:00:00+08:00（截止时刻后一秒）借出 RA3→KA10",
            "request": {"readerId": "RA3", "copyId": "KA10", "businessAt": "2026-12-01T00:00:00+08:00"},
            "expected": {"status": 422, "error": "BUSINESS_TIME_OUT_OF_RANGE", "dataUnchanged": True,
                         "idempotencyRecorded": False},
            "response": resp,
            "retrySameKeyResponse": retry,
            "before": before,
            "after": after,
            "afterRetry": after_retry,
            "passed": (
                resp.get("status") == 422
                and resp.get("error") == "BUSINESS_TIME_OUT_OF_RANGE"
                and retry.get("status") == 422
                and retry.get("error") == "BUSINESS_TIME_OUT_OF_RANGE"
                and before == after == after_retry
                and after["loans"] == before["loans"]
                and after["copyStatus"].get("KA10") == "available"
                and after["idempotency"] == before["idempotency"]
            ),
        }
    finally:
        conn.close()
    return results


def _run_clock_probe_child(db_path: Path, fake_now: str | None, out_path: Path) -> dict:
    env = os.environ.copy()
    env["PYTHONPATH"] = str(common.REPO_ROOT) + os.pathsep + env.get("PYTHONPATH", "")
    if fake_now:
        env["TRIAL_FAKE_NOW"] = fake_now
    else:
        env.pop("TRIAL_FAKE_NOW", None)
    cmd = [
        sys.executable, "-m", "experiments.data.compare_candidates",
        "--clock-probe", "--db", str(db_path), "--out", str(out_path),
    ]
    completed = subprocess.run(
        cmd, cwd=str(common.REPO_ROOT), env=env, capture_output=True, text=True, timeout=300,
    )
    if completed.returncode != 0:
        raise RuntimeError(
            f"伪时钟子进程失败（fake_now={fake_now}）：rc={completed.returncode} "
            f"stdout={completed.stdout[-500:]} stderr={completed.stderr[-1000:]}"
        )
    return json.loads(Path(out_path).read_text(encoding="utf-8"))


def run_clock_experiments(formal_db: Path, work_dir: Path) -> dict:
    work_dir = Path(work_dir)
    fixture_spec = time_boundary_fixture_spec()
    fixture_db = build_fixture_db(work_dir / "time_boundary_fixture.db", fixture_spec)
    fixture_inv = check_invariants.run_invariant_checks(fixture_db, expect_formal=False, reconcile_backend=True)
    boundary = _time_fixture_boundary_analysis(fixture_db)
    cutoff_tests = _cutoff_runtime_tests(fixture_db, work_dir)

    probe_runs: dict[str, list[dict]] = {"boundaryFixture": [], "formalDatabase": []}
    targets = [
        ("boundaryFixture", fixture_db, FAKE_CLOCKS),
        ("formalDatabase", Path(formal_db), [FAKE_CLOCKS[0], FAKE_CLOCKS[2], FAKE_CLOCKS[3]]),
    ]
    for label, db, clocks in targets:
        for clock_id, fake_now, desc in clocks:
            out_file = work_dir / f"clock_probe_{label}_{clock_id}.json"
            probe = _run_clock_probe_child(db, fake_now, out_file)
            probe["clockId"] = clock_id
            probe["clockDescription"] = desc
            probe_runs[label].append(probe)

    def compare_invariance(label: str) -> dict:
        runs = probe_runs[label]
        signatures = []
        for run in runs:
            signatures.append(
                {
                    "adoptedA": run["adoptedA"],
                    "backendStatsService": run["backendStatsService"],
                }
            )
        base = signatures[0]
        diffs = [
            {"clockId": runs[i]["clockId"], "different": signatures[i] != base}
            for i in range(1, len(signatures))
        ]
        invariant = all(not d["different"] for d in diffs)
        clock_effect = [
            {
                "clockId": run["clockId"],
                "fakeNow": run["fakeClockInstalled"]["fakeNow"] if run["fakeClockInstalled"] else None,
                "machineToday": run["machineToday"],
                "machineNow": run["machineNow"],
                "candidateA_overdueOpenLoans": run["adoptedA"]["overdueOpen"]["loans"],
                "candidateA_overdueOpenReaders": run["adoptedA"]["overdueOpen"]["readers"],
                "candidateB_overdueOpenLoans": run["candidateBInclusiveDue"]["overdueOpen"]["loans"],
                "candidateC_overdueOpenLoans": run["candidateCMachineToday"]["overdueOpen"]["loans"],
                "candidateC_today": run["candidateCMachineToday"]["today"],
                "candidateA_loanOutMonth": run["adoptedA"]["directSql"]["loan_out_count"],
                "candidateA_returnMonth": run["adoptedA"]["directSql"]["return_count"],
                "candidateA_overdueReturnedMonth": run["adoptedA"]["directSql"]["overdue_returned_count"],
                "candidateA_backendOverdueOpen": run["backendStatsService"]["metrics"]["overdue_open_loan_count"],
                "candidateA_backendOverdueOpenRate": run["backendStatsService"]["metrics"]["overdue_open_rate"],
            }
            for run in runs
        ]
        clock_applied_ok = True
        for run in runs:
            inst = run["fakeClockInstalled"]
            if not inst:
                clock_applied_ok = False
                continue
            expected_day = inst["fakeNow"][:10]
            if run["machineToday"] != expected_day or not run["machineNow"].startswith(inst["fakeNow"][:13]):
                clock_applied_ok = False
        candidate_c_values = [row["candidateC_overdueOpenLoans"] for row in clock_effect]
        return {
            "identicalAcrossFakeClocks": invariant and clock_applied_ok,
            "clockAppliedCorrectly": clock_applied_ok,
            "comparisons": diffs,
            "candidateAStable": len({(row["candidateA_overdueOpenLoans"], row["candidateA_overdueOpenReaders"])
                                      for row in clock_effect}) == 1,
            "candidateBStableWithFixedSnapshot": len({row["candidateB_overdueOpenLoans"] for row in clock_effect}) == 1,
            "candidateCDriftsAcrossClocks": len(set(candidate_c_values)) > 1,
            "candidateCMachineTodayValues": clock_effect,
        }

    invariance = {
        "boundaryFixture": compare_invariance("boundaryFixture"),
        "formalDatabase": compare_invariance("formalDatabase"),
    }

    formal_first = probe_runs["formalDatabase"][0]
    fixture_first = probe_runs["boundaryFixture"][0]
    candidate_rules = [
        {
            "id": "TIME-A",
            "name": "固定快照日 + 截止时刻；在借逾期 due_date < snapshotDate；历史逾期归还按归还业务日期 > due_date 且 <= cutoffAt",
            "adopted": True,
            "basis": "G-11、I-R3-1、A-07、A-08（试运行假设，待人工确认）",
            "clockInvariant": bool(
                invariance["boundaryFixture"]["identicalAcrossFakeClocks"]
                and invariance["formalDatabase"]["identicalAcrossFakeClocks"]
            ),
            "fixtureFacts": {
                "overdueOpenLoans": boundary["overdueOpenDetail"]["total"],
                "overdueOpenItems": boundary["overdueOpenDetail"]["items"],
                "dueOnSnapshotActive": boundary["dueOnSnapshotActiveLoans"],
                "duePrevDayActive": boundary["duePrevDayActiveLoans"],
            },
            "formalFacts": {
                "overdueOpenLoans": formal_first["adoptedA"]["directSql"]["overdue_open_loan_count"],
                "overdueOpenReaders": formal_first["adoptedA"]["directSql"]["overdue_open_reader_count"],
                "overdueReturnedMonthWindow": formal_first["adoptedA"]["directSql"]["overdue_returned_count"],
                "dueOnSnapshotActive": formal_first["adoptedA"]["dueOnSnapshotActive"],
                "duePrevDayActive": formal_first["adoptedA"]["duePrevDayActive"],
                "backendOverdueOpen": formal_first["backendStatsService"]["metrics"]["overdue_open_loan_count"],
                "backendOverdueOpenRate": formal_first["backendStatsService"]["metrics"]["overdue_open_rate"],
                "backendDetailOverdueOpen": formal_first["backendStatsService"]["detailOverdueOpen"],
            },
        },
        {
            "id": "TIME-B",
            "name": "对照：due_date <= snapshotDate 即计逾期（到期日等于快照日也计入）",
            "adopted": False,
            "reasonRejected": "与 A-08 边界“到期日等于快照日不计逾期；前一日计 1 天”冲突；等日到期会被计为逾期 0 天",
            "fixtureDifference": {
                "adoptedAOverdueOpenLoans": fixture_first["adoptedA"]["overdueOpen"]["loans"],
                "candidateBOverdueOpenLoans": fixture_first["candidateBInclusiveDue"]["overdueOpen"]["loans"],
                "deltaLoans": fixture_first["candidateBInclusiveDue"]["deltaLoansVsAdoptedA"],
                "deltaReaders": fixture_first["candidateBInclusiveDue"]["deltaReadersVsAdoptedA"],
                "dueOnSnapshotActiveCount": fixture_first["adoptedA"]["dueOnSnapshotActive"],
            },
            "formalDifference": {
                "adoptedAOverdueOpenLoans": formal_first["adoptedA"]["overdueOpen"]["loans"],
                "candidateBOverdueOpenLoans": formal_first["candidateBInclusiveDue"]["overdueOpen"]["loans"],
                "deltaLoans": formal_first["candidateBInclusiveDue"]["deltaLoansVsAdoptedA"],
                "dueOnSnapshotActiveCount": formal_first["adoptedA"]["dueOnSnapshotActive"],
            },
        },
        {
            "id": "TIME-C",
            "name": "对照：以机器当日 today 作为逾期参考日（不绑定快照日）",
            "adopted": False,
            "reasonRejected": "结果随运行机器日期漂移；I-R3-1 要求同一数据集在任意系统日期结果一致（阻断项）",
            "fixtureDrift": invariance["boundaryFixture"]["candidateCMachineTodayValues"],
            "formalDrift": invariance["formalDatabase"]["candidateCMachineTodayValues"],
        },
    ]

    boundary_cases = [
        {
            "caseId": "BC-01",
            "name": "到期日等于快照日（2026-11-30）：不计在借逾期",
            "fixtureLoan": "L0002（active，due_date=2026-11-30）",
            "expected": "不在 overdue_open_loan_count 明细中；overdueDays 不计；candidate B 将其计入（delta=1）",
            "actual": {
                "inAdoptedDetail": any(it["loanId"] == "L0002" for it in boundary["overdueOpenDetail"]["items"]),
                "dueOnSnapshotActive": boundary["dueOnSnapshotActiveLoans"],
                "candidateBDelta": fixture_first["candidateBInclusiveDue"]["deltaLoansVsAdoptedA"],
                "formalDueOnSnapshotActive": formal_first["adoptedA"]["dueOnSnapshotActive"],
            },
            "passed": (
                not any(it["loanId"] == "L0002" for it in boundary["overdueOpenDetail"]["items"])
                and fixture_first["candidateBInclusiveDue"]["deltaLoansVsAdoptedA"]
                == len(boundary["dueOnSnapshotActiveLoans"])
            ),
        },
        {
            "caseId": "BC-02",
            "name": "到期日等于快照日前一日（2026-11-29）：计 1 天",
            "fixtureLoan": "L0003（active，due_date=2026-11-29）",
            "expected": "在 overdue_open_loan_count 明细中，overdueDays=1",
            "actual": next(
                (it for it in boundary["overdueOpenDetail"]["items"] if it["loanId"] == "L0003"), None
            ),
            "passed": any(
                it["loanId"] == "L0003" and it["overdueDays"] == 1
                for it in boundary["overdueOpenDetail"]["items"]
            ),
        },
        {
            "caseId": "BC-03",
            "name": "长期在借逾期天数（2026-09-24 到期）：快照日 2026-11-30 时为 67 天",
            "fixtureLoan": "L0005（active，due_date=2026-09-24）",
            "expected": "在明细中，overdueDays=67；时点指标忽略窗口（10 月/11 月窗口均为 2 笔）",
            "actual": next(
                (it for it in boundary["overdueOpenDetail"]["items"] if it["loanId"] == "L0005"), None
            ),
            "passed": any(
                it["loanId"] == "L0005" and it["overdueDays"] == 67
                for it in boundary["overdueOpenDetail"]["items"]
            ),
        },
        {
            "caseId": "BC-04",
            "name": "月末借出、次月归还（2026-10-28 借，2026-11-02 还，到期 2026-11-11）：按业务日期归属窗口",
            "fixtureLoan": "L0006（on-time returned；L0004 为 10 月借 11 月逾期归还）",
            "expected": {
                "2026-10": "loanOut 含 L0006，returnCount 不含 L0006（=0）",
                "2026-11": "returnCount 含 L0006 且计按期；L0004 计入逾期归还 1 笔",
            },
            "actual": {
                "october": boundary["windows"]["2026-10"],
                "november": boundary["windows"]["2026-11"],
            },
            "passed": (
                "L0006" in boundary["windows"]["2026-10"]["loanOutLoanIds"]
                and "L0006" not in boundary["windows"]["2026-10"]["returnLoanIds"]
                and boundary["windows"]["2026-10"]["returnCount"] == 0
                and "L0006" in boundary["windows"]["2026-11"]["returnLoanIds"]
                and boundary["windows"]["2026-11"]["returnCount"] == 3
                and boundary["windows"]["2026-11"]["returnedOnTimeCount"] == 2
                and boundary["windows"]["2026-11"]["overdueReturnedCount"] == 1
                and "L0004" in boundary["windows"]["2026-11"]["returnLoanIds"]
            ),
        },
        {
            "caseId": "BC-05",
            "name": "截止时刻 2026-11-30T23:59:59+08:00 借出成功；到期日=借出日+14天=2026-12-14",
            "fixtureLoan": "运行时新增 L0008（RA3→KA10）",
            "expected": "HTTP 201，loanAt=cutoffAt，dueDate=2026-12-14，册件 on_loan，历史流水追加，幂等记录 1 条",
            "actual": cutoff_tests["cutoffMomentAccepted"]["response"],
            "details": {
                "latestLoanRow": cutoff_tests["cutoffMomentAccepted"]["latestLoanRow"],
                "latestHistoryRow": cutoff_tests["cutoffMomentAccepted"]["latestHistoryRow"],
                "before": cutoff_tests["cutoffMomentAccepted"]["before"],
                "after": cutoff_tests["cutoffMomentAccepted"]["after"],
                "metricsAfter": cutoff_tests["cutoffMomentAccepted"]["metricsAfter"],
            },
            "passed": cutoff_tests["cutoffMomentAccepted"]["passed"],
        },
        {
            "caseId": "BC-06",
            "name": "截止时刻后一秒 2026-12-01T00:00:00+08:00：拒绝且不写入",
            "fixtureLoan": "运行时请求 RA3→KA10（时间越界，先于册件校验）",
            "expected": "HTTP 422 BUSINESS_TIME_OUT_OF_RANGE；数据与幂等记录均不变；同幂等键重试仍 422",
            "actual": cutoff_tests["afterCutoffRejected"]["response"],
            "details": {
                "retrySameKey": cutoff_tests["afterCutoffRejected"]["retrySameKeyResponse"],
                "before": cutoff_tests["afterCutoffRejected"]["before"],
                "after": cutoff_tests["afterCutoffRejected"]["after"],
            },
            "passed": cutoff_tests["afterCutoffRejected"]["passed"],
        },
    ]

    return {
        "fixture": {
            "path": str(fixture_db.resolve()),
            "definition": fixture_to_dict(fixture_spec),
            "baselineInvariants": _compact_invariants(fixture_inv),
        },
        "fakeClocks": [{"id": cid, "fakeNow": ts, "description": desc} for cid, ts, desc in FAKE_CLOCKS],
        "clockInvariance": invariance,
        "focusedProbeRuns": {
            label: [
                {
                    "clockId": run["clockId"],
                    "clockDescription": run["clockDescription"],
                    "fakeClockInstalled": run["fakeClockInstalled"],
                    "machineToday": run["machineToday"],
                    "machineNow": run["machineNow"],
                    "adoptedAOverdueOpen": run["adoptedA"]["overdueOpen"],
                    "adoptedADueOnSnapshotActive": run["adoptedA"]["dueOnSnapshotActive"],
                    "adoptedADuePrevDayActive": run["adoptedA"]["duePrevDayActive"],
                    "candidateBOverdueOpen": run["candidateBInclusiveDue"]["overdueOpen"],
                    "candidateCMachineToday": run["candidateCMachineToday"],
                    "backendOverdueOpen": run["backendStatsService"]["metrics"]["overdue_open_loan_count"],
                    "backendOverdueOpenRate": run["backendStatsService"]["metrics"]["overdue_open_rate"],
                    "backendOverdueReturned": run["backendStatsService"]["metrics"]["overdue_returned_count"],
                    "backendDetailOverdueOpen": run["backendStatsService"]["detailOverdueOpen"],
                    "backendConservation": run["backendStatsService"]["conservation"],
                }
                for run in runs
            ]
            for label, runs in probe_runs.items()
        },
        "boundaryFixtureAnalysis": boundary,
        "cutoffRuntimeTests": cutoff_tests,
        "candidateRules": candidate_rules,
        "boundaryCases": boundary_cases,
        "pendingDecisions": [
            "A-07/A-08：快照日 2026-11-30 与截止时刻 2026-11-30T23:59:59+08:00 目前是【试运行假设】，需人工确认后冻结（I-R3-1）。",
            "到期判定按业务日期 due_date < snapshotDate（等日不逾期、前日计 1 天），不是按 due_at 精确时刻；若改为精确时刻口径需重新裁决并重跑 BC-01/BC-02。",
            "截止时刻 23:59:59 之后是否允许“业务日终后补录”（当前 A-05 为拒绝，422 BUSINESS_TIME_OUT_OF_RANGE）；补录窗口未裁决。",
            "历史逾期归还按 returned_at 的业务日期（+08:00）与 due_date 比较，并限定 returned_at <= cutoffAt；是否按天/按小时计逾期天数未裁决。",
            "候选 C（机器当日）被拒绝：若任何实现读取机器时钟，伪时钟重算结果会漂移，应判阻断缺陷（I-R3-1、V-06、V-15）。",
        ],
    }


# ---------------------------------------------------------------------------
# 库存候选规则实验
# ---------------------------------------------------------------------------


def _compare_rule_checks(inv: dict, rule_id: str) -> dict | None:
    for check in inv["checks"]:
        if check["ruleId"] == rule_id:
            return {
                "ruleId": check["ruleId"],
                "passed": check["passed"],
                "diff": check["diff"],
                "actual": check["actual"],
                "details": check.get("details"),
            }
    return None


def _apply_sql(db_path: Path, statements: list[str], *, foreign_keys: bool = True,
               ignore_checks: bool = False) -> None:
    conn = sqlite3.connect(str(db_path))
    try:
        conn.execute(f"PRAGMA foreign_keys = {'ON' if foreign_keys else 'OFF'}")
        if ignore_checks:
            conn.execute("PRAGMA ignore_check_constraints = ON")
        for sql in statements:
            conn.execute(sql)
        conn.commit()
    finally:
        conn.close()


def _run_inventory_experiments(work_dir: Path, fixture_db: Path, fixture_spec: dict,
                               baseline_inv: dict) -> dict:
    from backend import library

    conservation = baseline_inv["conservation"]
    counts = baseline_inv["counts"]
    status_counts = baseline_inv["metricsSnapshot"]["statusCounts"]
    active_loans = baseline_inv["metricsSnapshot"]["activeLoans"]
    on_loan_copies = baseline_inv["metricsSnapshot"]["onLoanCopies"]
    overdue_open = baseline_inv["metricsSnapshot"]["overdueOpenLoans"]

    # ---------------- 后端真实状态迁移探针 ----------------
    probes: list[dict] = []

    # P-01：遗失在借册件 → 同事务关闭 active 借阅
    lost_db = _scratch_copy(fixture_db, work_dir / "inv_probe_lost_cascade.db")
    conn = library.connect(lost_db)
    try:
        before = _db_snapshot(lost_db, ["KA2"])
        resp = _call_transition(conn, "KA2", "lost", "2026-11-25T10:00:00+08:00", "exp-inv-lost-1")
        ka2 = conn.execute("SELECT status FROM copy WHERE copy_id='KA2'").fetchone()[0]
        loan = conn.execute("SELECT status, returned_at FROM loan WHERE loan_id='L0002'").fetchone()
        casc = conn.execute(
            "SELECT from_status, to_status, cascaded_loan_id, cascaded_loan_status, business_at "
            "FROM copy_status_history WHERE copy_id='KA2' ORDER BY business_at DESC LIMIT 1"
        ).fetchone()
        after = _db_snapshot(lost_db, ["KA2"])
        probes.append(
            {
                "probeId": "P-01",
                "name": "遗失联动：对 active 借阅 L0002 的册件 KA2 执行 lost（BR-3）",
                "expected": {"status": 200, "copyStatus": "lost", "loanStatus": "lost", "returnedAt": None,
                             "cascade": ["on_loan", "lost", "L0002", "lost", "2026-11-25T10:00:00+08:00"]},
                "response": resp,
                "actual": {
                    "copyStatus": ka2,
                    "loanStatus": loan[0],
                    "loanReturnedAt": loan[1],
                    "cascadeEvent": list(casc) if casc else None,
                    "before": before,
                    "after": after,
                },
                "passed": (
                    resp.get("status") == 200
                    and ka2 == "lost"
                    and loan[0] == "lost"
                    and loan[1] is None
                    and casc is not None
                    and list(casc) == ["on_loan", "lost", "L0002", "lost", "2026-11-25T10:00:00+08:00"]
                ),
            }
        )
    finally:
        conn.close()
    lost_inv = check_invariants.run_invariant_checks(lost_db, expect_formal=False, reconcile_backend=True)
    probes[-1]["invariantsAfter"] = {
        "ok": lost_inv["ok"],
        "failedRuleIds": lost_inv["summary"]["failedRuleIds"],
        "balanced": lost_inv["conservation"]["balanced"],
        "statusCounts": lost_inv["conservation"]["statusCounts"],
        "openLoanCount": lost_inv["conservation"]["openLoanCount"],
        "onLoanCopyCount": lost_inv["conservation"]["onLoanCopyCount"],
        "lost": lost_inv["conservation"]["lost"],
    }
    probes[-1]["passed"] = bool(probes[-1]["passed"] and lost_inv["ok"])

    # P-02：非法迁移矩阵 + 合法损坏/维修/注销
    trans_db = _scratch_copy(fixture_db, work_dir / "inv_probe_transitions.db")
    conn = library.connect(trans_db)
    try:
        steps = [
            ("P-02-1", "KA2", "damage", "在借册件登记损坏：BR-4 只允许 available", 409, "ILLEGAL_TRANSITION", "on_loan"),
            ("P-02-2", "KA2", "withdraw", "在借册件注销：BR-6 仅允许 available/lost/damaged", 409, "ILLEGAL_TRANSITION", "on_loan"),
            ("P-02-3", "KA1", "repair", "available 册件维修恢复：BR-5 仅允许 damaged→available", 409, "ILLEGAL_TRANSITION", "available"),
            ("P-02-4", "KA7", "damage", "available 册件损坏登记：合法 available→damaged", 200, None, "damaged"),
            ("P-02-5", "KA7", "repair", "damaged 册件维修恢复：合法 damaged→available", 200, None, "available"),
            ("P-02-6", "KA7", "withdraw", "available 册件注销：合法 available→withdrawn", 200, None, "withdrawn"),
            ("P-02-7", "KA7", "damage", "已注销册件损坏登记：注销后不可恢复/迁移", 409, "ILLEGAL_TRANSITION", "withdrawn"),
            ("P-02-8", "KA7", "repair", "已注销册件维修恢复：注销后不可恢复", 409, "ILLEGAL_TRANSITION", "withdrawn"),
            ("P-02-9", "KA7", "lost", "已注销册件遗失登记：非法来源状态", 409, "ILLEGAL_TRANSITION", "withdrawn"),
            ("P-02-10", "KA5", "withdraw", "damaged 册件注销：合法 damaged→withdrawn", 200, None, "withdrawn"),
        ]
        history_before = _db_snapshot(trans_db)["history"]
        for idx, (pid, copy_id, action, desc, exp_status, exp_error, exp_state) in enumerate(steps, start=1):
            business_at = f"2026-11-25T11:{idx:02d}:00+08:00"
            resp = _call_transition(conn, copy_id, action, business_at, f"exp-inv-{pid}")
            state = conn.execute("SELECT status FROM copy WHERE copy_id=?", (copy_id,)).fetchone()[0]
            actual_ok = (
                resp.get("status") == exp_status
                and (exp_error is None or resp.get("error") == exp_error)
                and state == exp_state
            )
            probes.append(
                {
                    "probeId": pid,
                    "name": desc,
                    "request": {"copyId": copy_id, "action": action, "businessAt": business_at},
                    "expected": {"status": exp_status, "error": exp_error, "copyStatusAfter": exp_state},
                    "actual": {"status": resp.get("status"), "error": resp.get("error"), "copyStatusAfter": state},
                    "passed": actual_ok,
                }
            )
        history_after = _db_snapshot(trans_db)["history"]
        legal_count = sum(1 for s in steps if s[4] == 200)
        trans_inv = check_invariants.run_invariant_checks(trans_db, expect_formal=False, reconcile_backend=True)
        probes.append(
            {
                "probeId": "P-02-summary",
                "name": "合法迁移（4 次：损坏/维修/注销/损坏注销）各追加 1 条状态流水；之后不变量仍通过",
                "expected": {"historyDelta": legal_count, "invariantsOk": True},
                "actual": {"historyBefore": history_before, "historyAfter": history_after,
                           "historyDelta": history_after - history_before,
                           "invariantsOk": trans_inv["ok"],
                           "failedRuleIds": trans_inv["summary"]["failedRuleIds"]},
                "passed": history_after - history_before == legal_count and trans_inv["ok"],
            }
        )
    finally:
        conn.close()

    # P-03：归还后登记损坏；重复归还 409 且数据不变
    ret_db = _scratch_copy(fixture_db, work_dir / "inv_probe_return_damage.db")
    conn = library.connect(ret_db)
    try:
        r1 = _call_return(conn, "L0002", "2026-11-25T11:00:00+08:00", "exp-inv-return-1")
        s1 = conn.execute("SELECT status FROM copy WHERE copy_id='KA2'").fetchone()[0]
        d1 = _call_transition(conn, "KA2", "damage", "2026-11-25T12:00:00+08:00", "exp-inv-damage-after-return")
        s2 = conn.execute("SELECT status FROM copy WHERE copy_id='KA2'").fetchone()[0]
        snap_before_dup = _db_snapshot(ret_db, ["KA2"])
        dup_return = _call_return(conn, "L0002", "2026-11-25T13:00:00+08:00", "exp-inv-return-dup")
        dup_retry = _call_return(conn, "L0002", "2026-11-25T13:00:00+08:00", "exp-inv-return-dup")
        snap_after_dup = _db_snapshot(ret_db, ["KA2"])
        inv_after = check_invariants.run_invariant_checks(ret_db, expect_formal=False, reconcile_backend=True)
        business_before = {k: v for k, v in snap_before_dup.items() if k != "idempotency"}
        business_after = {k: v for k, v in snap_after_dup.items() if k != "idempotency"}
        retry_body = dup_retry.get("body")
        retry_error_code = (
            retry_body.get("error", {}).get("code") if isinstance(retry_body, dict) else dup_retry.get("error")
        )
        probes.append(
            {
                "probeId": "P-03",
                "name": "归还后登记损坏（BR-4/BR-7）+ 重复归还 409（业务数据不变，仅按 A-10 持久化 409 幂等响应；同键重试重放）",
                "expected": {"returnStatus": 200, "copyAfterReturn": "available",
                             "damageStatus": 200, "copyAfterDamage": "damaged",
                             "duplicateReturnStatus": 409, "duplicateReturnError": "LOAN_ALREADY_RETURNED",
                             "sameKeyRetryReplayed": True, "sameKeyRetryStatus": 409,
                             "businessDataUnchangedAfterDuplicate": True,
                             "idempotencyDelta": 1, "invariantsOk": True},
                "actual": {
                    "returnResponse": r1, "copyAfterReturn": s1,
                    "damageResponse": d1, "copyAfterDamage": s2,
                    "duplicateReturnResponse": dup_return,
                    "duplicateReturnSameKeyRetry": dup_retry,
                    "beforeDuplicate": snap_before_dup, "afterDuplicate": snap_after_dup,
                    "businessDataUnchanged": business_before == business_after,
                    "idempotencyDelta": snap_after_dup["idempotency"] - snap_before_dup["idempotency"],
                    "invariantsOk": inv_after["ok"],
                    "failedRuleIds": inv_after["summary"]["failedRuleIds"],
                },
                "passed": (
                    r1.get("status") == 200 and s1 == "available"
                    and d1.get("status") == 200 and s2 == "damaged"
                    and dup_return.get("status") == 409 and dup_return.get("error") == "LOAN_ALREADY_RETURNED"
                    and dup_retry.get("status") == 409 and dup_retry.get("replayed") is True
                    and retry_error_code == "LOAN_ALREADY_RETURNED"
                    and business_before == business_after
                    and snap_after_dup["idempotency"] - snap_before_dup["idempotency"] == 1
                    and inv_after["ok"]
                ),
            }
        )
    finally:
        conn.close()

    # ---------------- 孤儿注入：检测必须报差异 ----------------
    injections = [
        {
            "id": "ORPHAN-1",
            "name": "孤儿在借册件：available 且无 active 借阅的 KA7 直接改为 on_loan",
            "statements": [
                "UPDATE copy SET status='on_loan', status_updated_at='2026-11-26T09:00:00+08:00' WHERE copy_id='KA7'"
            ],
            "expectedFailedRules": ["HIS-02", "CON-01", "CON-02", "CON-03", "CON-04", "CON-05"],
        },
        {
            "id": "ORPHAN-2",
            "name": "孤儿 active 借阅：active 借阅 L0002 的册件 KA2 改为 available（在借不在册）",
            "statements": [
                "UPDATE copy SET status='available', status_updated_at='2026-11-26T09:00:00+08:00' WHERE copy_id='KA2'"
            ],
            "expectedFailedRules": ["HIS-02", "HIS-03", "CON-01", "CON-02", "CON-03", "CON-04", "CON-05"],
        },
        {
            "id": "ORPHAN-3",
            "name": "绕过 CHECK 注入非法库存状态 overdue（把逾期当作独立库存槽位）",
            "statements": ["UPDATE copy SET status='overdue', status_updated_at='2026-11-26T09:00:00+08:00' WHERE copy_id='KA3'"],
            "ignoreChecks": True,
            "expectedFailedRules": ["DOM-01", "HIS-02", "CON-01", "CON-02", "CON-03", "CON-04", "CON-05", "CON-08"],
        },
        {
            "id": "ORPHAN-4",
            "name": "绕过外键注入孤立书目引用：KA7.book_id 指向不存在的 B999999",
            "statements": ["UPDATE copy SET book_id='B999999' WHERE copy_id='KA7'"],
            "foreignKeys": False,
            "expectedFailedRules": ["REF-01"],
        },
        {
            "id": "ORPHAN-5",
            "name": "手工追加非法状态迁移流水：KA1 追加 on_loan→damaged（绕过状态机且破坏链）",
            "statements": [
                "INSERT INTO copy_status_history (event_id, copy_id, from_status, to_status, business_at,"
                " cascaded_loan_id, cascaded_loan_status, reason) VALUES "
                "('H999999','KA1','on_loan','damaged','2026-11-26T09:00:00+08:00',NULL,NULL,'注入非法迁移')"
            ],
            "expectedFailedRules": ["HIS-01", "HIS-02", "CON-01"],
        },
        {
            "id": "ORPHAN-6",
            "name": "遗失未关闭 active 借阅：KA2 改为 lost 但 L0002 仍 active（候选 INV-D）",
            "statements": [
                "UPDATE copy SET status='lost', status_updated_at='2026-11-26T09:00:00+08:00' WHERE copy_id='KA2'"
            ],
            "expectedFailedRules": ["HIS-02", "HIS-03", "CON-01", "CON-02", "CON-03", "CON-04", "CON-05", "CON-07"],
        },
        {
            "id": "ORPHAN-7",
            "name": "六态草案 on_hold 注入：绕过 CHECK 把 KA7 设为 on_hold（证明与五态域冲突）",
            "statements": ["UPDATE copy SET status='on_hold', status_updated_at='2026-11-26T09:00:00+08:00' WHERE copy_id='KA7'"],
            "ignoreChecks": True,
            "expectedFailedRules": ["DOM-01", "HIS-02", "CON-01", "CON-03", "CON-04", "CON-05", "CON-08"],
        },
    ]
    orphan_results: list[dict] = []
    for inj in injections:
        path = _scratch_copy(fixture_db, work_dir / f"inv_inject_{inj['id'].lower()}.db")
        _apply_sql(
            path, inj["statements"],
            foreign_keys=inj.get("foreignKeys", True),
            ignore_checks=inj.get("ignoreChecks", False),
        )
        res = check_invariants.run_invariant_checks(path, expect_formal=False, reconcile_backend=False)
        failed_ids = res["summary"]["failedRuleIds"]
        key_checks = [
            {
                "ruleId": c["ruleId"],
                "diff": c["diff"],
                "actual": c["actual"] if c["ruleId"] in ("CON-01", "CON-02", "CON-07", "CON-08", "DOM-01", "REF-01", "REF-02") else None,
            }
            for c in res["checks"]
            if not c["passed"]
        ]
        expected_hit = all(rule in failed_ids for rule in inj["expectedFailedRules"])
        orphan_results.append(
            {
                "id": inj["id"],
                "name": inj["name"],
                "injectedStatements": inj["statements"],
                "detectorOk": res["ok"],
                "failedRuleIds": failed_ids,
                "expectedFailedRules": inj["expectedFailedRules"],
                "expectedRulesAllHit": expected_hit,
                "detectedAsExpected": (not res["ok"]) and expected_hit,
                "failedChecks": key_checks,
                "conservationAfter": {
                    "copyTotal": res["conservation"]["copyTotal"],
                    "sumOfStatuses": res["conservation"]["sumOfStatuses"],
                    "openLoanCount": res["conservation"]["openLoanCount"],
                    "onLoanCopyCount": res["conservation"]["onLoanCopyCount"],
                    "balanced": res["conservation"]["balanced"],
                },
            }
        )

    # ---------------- 数据库约束探针 ----------------
    constraint_db = _scratch_copy(fixture_db, work_dir / "inv_constraint_probes.db")
    constraint_probes: list[dict] = []
    conn = sqlite3.connect(str(constraint_db))
    conn.execute("PRAGMA foreign_keys = ON")
    try:
        statements = [
            (
                "DB-01",
                "同一册写入第二条 active 借阅（KA3 已有 L0003）",
                "INSERT INTO loan (loan_id, reader_id, copy_id, book_id, loan_at, due_date, returned_at, status) "
                "VALUES ('L9001','RA2','KA3','BA2','2026-11-28T10:00:00+08:00','2026-12-12',NULL,'active')",
                "UNIQUE",
            ),
            (
                "DB-02",
                "写入非法册件状态 overdue（CHECK 枚举）",
                "UPDATE copy SET status='overdue' WHERE copy_id='KA7'",
                "CHECK",
            ),
            (
                "DB-03",
                "归还时间早于借出时间（L0003：loan_at 11-06，returned_at 改 11-01）",
                "UPDATE loan SET status='returned', returned_at='2026-11-01T00:00:00+08:00' WHERE loan_id='L0003'",
                "CHECK",
            ),
            (
                "DB-04",
                "条码重复（KA7.barcode 改为 KA1.barcode）",
                "UPDATE copy SET barcode='3100000000011' WHERE copy_id='KA7'",
                "UNIQUE",
            ),
        ]
        for pid, name, sql, keyword in statements:
            before = conn.execute("SELECT COUNT(*) FROM copy").fetchone()[0]
            try:
                conn.execute(sql)
                conn.commit()
                error = None
                blocked = False
            except sqlite3.IntegrityError as exc:
                conn.rollback()
                error = str(exc)
                blocked = keyword in str(exc).upper()
            constraint_probes.append(
                {
                    "probeId": pid,
                    "name": name,
                    "sql": sql,
                    "expected": f"IntegrityError 包含 {keyword}",
                    "actualError": error,
                    "blockedByConstraint": blocked,
                    "passed": blocked,
                }
            )
    finally:
        conn.close()

    # ---------------- 候选规则对照 ----------------
    candidate_rules = [
        {
            "id": "INV-A",
            "name": "五态册件（available/on_loan/lost/damaged/withdrawn）+ 三态借阅（active/returned/lost）；遗失同事务级联；逾期为 active 子集；单馆多阅览区",
            "adopted": True,
            "basis": "G-12、G-5、A-03、A-04、BR-1..BR-7（试运行假设，待人工确认）",
            "fixtureResult": {
                "copyTotal": conservation["copyTotal"],
                "statusCounts": conservation["statusCounts"],
                "sumOfStatuses": conservation["sumOfStatuses"],
                "openLoanCount": conservation["openLoanCount"],
                "onLoanCopyCount": conservation["onLoanCopyCount"],
                "overdueOpenLoans": conservation["overdue"]["overdueOpenLoans"],
                "overdueOpenCountedInOnLoan": conservation["overdue"]["overdueOpenOnLoanCopies"],
                "lost": conservation["lost"],
                "groups": {
                    "zone": conservation["zone"],
                    "category": conservation["category"],
                    "book": conservation["book"],
                },
                "balanced": conservation["balanced"],
                "baselineInvariantsOk": baseline_inv["ok"],
                "baselineFailedRuleIds": baseline_inv["summary"]["failedRuleIds"],
                "reconciliationMismatches": baseline_inv["reconciliation"].get("mismatchCount"),
            },
        },
        {
            "id": "INV-B",
            "name": "对照：六态草案（含 on_hold 与预约/保留槽位，数据模型草案）",
            "adopted": False,
            "reasonRejected": "预约已在 I-R1-1/G-4 排除；on_hold 与 reservation 表无契约槽位，六态守恒式在五态 DDL 下无对应槽位",
            "differences": [
                "册件状态域由 5 态变为 6 态，与 backend/trial_schema.sql 的 CHECK 及 OpenAPI 枚举不一致",
                "守恒式需新增 on_hold 槽位与“on_hold 册件必须绑定等待中预约”的派生规则",
                "预约、续借已被人工裁决排除，引入 on_hold 会重新打开排除功能",
            ],
            "evidence": "见孤儿注入 ORPHAN-7：在五态模型下 on_hold 被 DOM-01（枚举域）与 HIS-02/CON 系列检出为差异",
        },
        {
            "id": "INV-C",
            "name": "对照：把 overdue 作为独立库存状态（或在借与逾期各计一次）",
            "adopted": False,
            "reasonRejected": "违反 G-12/I-R3-2：逾期只是在借借阅的派生子集，不单列库存状态",
            "hypotheticalOnFixture": {
                "copyTotal": conservation["copyTotal"],
                "onLoanCopies": conservation["onLoanCopyCount"],
                "overdueOpenLoans": conservation["overdue"]["overdueOpenLoans"],
                "ifOverdueMovedOutOfOnLoan": {
                    "fiveStateSum": conservation["sumOfStatuses"] - conservation["overdue"]["overdueOpenLoans"],
                    "diffVsCopyTotal": -conservation["overdue"]["overdueOpenLoans"],
                    "note": "逾期 active 借阅的册件被改记为 overdue 状态，五态之和比总册数少 overdue 册数",
                },
                "ifCountedInBothOnLoanAndOverdue": {
                    "overCount": conservation["overdue"]["overdueOpenLoans"],
                    "note": "同一册在 on_loan 与 overdue 各计一次，库存总数虚增",
                },
            },
            "evidence": "见孤儿注入 ORPHAN-3：注入 copy.status='overdue' 后 DOM-01/CON-01/CON-02/CON-08 报差异",
        },
        {
            "id": "INV-D",
            "name": "对照：遗失只改册件状态为 lost，不关闭 active 借阅",
            "adopted": False,
            "reasonRejected": "违反 BR-3 与 CON-02 双向一一对应：active 借阅仍占用册件状态而册件已非 on_loan",
            "evidence": "见孤儿注入 ORPHAN-6：检测失败规则见该条目 failedRuleIds 与 CON-07/CON-02 差值",
        },
    ]

    return {
        "fixture": {
            "path": str(fixture_db.resolve()),
            "definition": fixture_to_dict(fixture_spec),
            "baselineInvariants": _compact_invariants(baseline_inv),
        },
        "candidateRules": candidate_rules,
        "transitionProbes": probes,
        "orphanInjections": orphan_results,
        "dbConstraintProbes": constraint_probes,
        "pendingDecisions": [
            "A-03/A-04：五态册件与三态借阅为【试运行假设】；人工裁决只列“库存调整（遗失、损坏、维修恢复、注销）”必做，未逐态确认枚举与合法迁移，需签字冻结。",
            "on_hold / 预约保留槽位与“维修中”独立状态暂缓；若确认六态模型须同步修改 DDL、OpenAPI 与守恒式并重跑本夹具。",
            "遗失册件是否允许恢复（当前 BR-6：lost 不可恢复，只能注销）；损坏登记是否允许对已归还册件（当前仅 available）需人工确认。",
            "逾期不自动改变读者受限状态（BR-1、BR-2：受限由馆员设置），需人工确认；读者受限时间点历史未建模（当前仅记录当前受限位）。",
            "单馆多阅览区（G-5）已裁决；本夹具以 ZA/ZB/ZC 三个馆内阅览区复核分组守恒，不引入分馆/调拨/在途。",
        ],
    }


def _run_orphan_detector_selfcheck(fixture_db: Path, work_dir: Path, orphan_results: list[dict]) -> dict:
    """对父进程自身不变量检测器做一次对照：基线 ok=true，注入后 ok=false。"""
    baseline_path = work_dir / "inv_detector_baseline.db"
    _scratch_copy(fixture_db, baseline_path)
    baseline = check_invariants.run_invariant_checks(baseline_path, expect_formal=False, reconcile_backend=False)
    return {
        "baselineOk": baseline["ok"],
        "baselineFailedRuleIds": baseline["summary"]["failedRuleIds"],
        "anyInjectionDetected": any(r["detectedAsExpected"] for r in orphan_results),
        "allInjectionsDetectedAsExpected": all(r["detectedAsExpected"] for r in orphan_results),
    }


def run_inventory_experiments(work_dir: Path) -> dict:
    work_dir = Path(work_dir)
    spec = inventory_fixture_spec()
    fixture_db = build_fixture_db(work_dir / "inventory_states_fixture.db", spec)
    baseline_inv = check_invariants.run_invariant_checks(fixture_db, expect_formal=False, reconcile_backend=True)
    result = _run_inventory_experiments(work_dir, fixture_db, spec, baseline_inv)
    result["detectorSelfCheck"] = _run_orphan_detector_selfcheck(fixture_db, work_dir, result["orphanInjections"])
    return result


# ---------------------------------------------------------------------------
# 总入口与 CLI
# ---------------------------------------------------------------------------


def run_candidate_comparisons(formal_db: Path, work_dir: Path) -> dict:
    work_dir = Path(work_dir)
    work_dir.mkdir(parents=True, exist_ok=True)
    clock_result = run_clock_experiments(formal_db, work_dir)
    inventory_result = run_inventory_experiments(work_dir)
    return {"timeRules": clock_result, "inventoryRules": inventory_result}


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="候选规则对照实验（时间边界 / 逾期定义 / 五态库存 / 遗失联动）")
    parser.add_argument("--clock-probe", action="store_true", help="内部模式：在伪时钟下输出探针 JSON")
    parser.add_argument("--db", default=None, help="--clock-probe 的数据库路径")
    parser.add_argument("--out", default=None, help="--clock-probe 的输出文件")
    parser.add_argument("--formal-db", default=None, help="正式库路径（父模式）")
    parser.add_argument("--work-dir", default=None, help="隔离夹具与中间产物目录（父模式）")
    parser.add_argument("--json-out", default=None, help="可选：将完整对照结果写入该 JSON 文件（父模式）")
    args = parser.parse_args(argv)

    if args.clock_probe:
        if not args.db or not args.out:
            print(json.dumps({"ok": False, "error": "--clock-probe 需要 --db 与 --out"}, ensure_ascii=True))
            return 2
        result = clock_probe(Path(args.db))
        common.json_dump_atomic(args.out, result)
        print(json.dumps({"ok": True, "out": args.out, "today": result["machineToday"]}, ensure_ascii=True))
        return 0

    if not args.formal_db or not args.work_dir:
        parser.error("父模式需要 --formal-db 与 --work-dir")
    result = run_candidate_comparisons(Path(args.formal_db), Path(args.work_dir))
    if args.json_out:
        common.json_dump_atomic(args.json_out, result)
    summary = {
        "ok": True,
        "clockInvariant": bool(
            result["timeRules"]["clockInvariance"]["boundaryFixture"]["identicalAcrossFakeClocks"]
            and result["timeRules"]["clockInvariance"]["formalDatabase"]["identicalAcrossFakeClocks"]
        ),
        "boundaryCasesPassed": sum(1 for c in result["timeRules"]["boundaryCases"] if c["passed"]),
        "boundaryCasesTotal": len(result["timeRules"]["boundaryCases"]),
        "transitionProbesPassed": sum(1 for p in result["inventoryRules"]["transitionProbes"] if p["passed"]),
        "transitionProbesTotal": len(result["inventoryRules"]["transitionProbes"]),
        "orphanInjectionsDetected": sum(
            1 for r in result["inventoryRules"]["orphanInjections"] if r["detectedAsExpected"]
        ),
        "orphanInjectionsTotal": len(result["inventoryRules"]["orphanInjections"]),
        "dbConstraintProbesPassed": sum(
            1 for p in result["inventoryRules"]["dbConstraintProbes"] if p["passed"]
        ),
    }
    print(json.dumps(summary, ensure_ascii=True))
    return 0


if __name__ == "__main__":
    sys.exit(main())
