"""试运行数据不变量检查（trial-data-experiments）。

用法（仓库根目录）::

    python -m experiments.data.check_invariants --db <SQLite 路径> [--expect-formal] [--json-out <路径>]

检查范围（规则编号稳定，供 compare_candidates 与报告引用）：
- REF-01..03  外键引用、关系一致（借阅书目=册件书目、级联同册）、业务键唯一（同一册至多一笔 active）；
- DOM-01..03  册件五态、借阅三态、读者类型/受限位、出版年枚举域；
- TIM-01..03  业务时间戳格式（+08:00）、数据窗边界、归还时刻不在 00:00–07:59（规避 UTC/业务日歧义）；
- ORD-01..06  注册前借出、归还早于借出、到期日 +14 天、同册不重叠/同秒衔接、流水时间严格递增；
- QUOTA-01..03 读者同时未结借阅数全程 ≤ loan_limit、当前上限、受限读者无新增借阅；
- ID-01       无真实个人信息（“模拟”命名 + 身份证号/手机号模式扫描）；
- CNT-01..02  正式规模精确行数与 36 个月窗口/固定种子（--expect-formal 时）；
- HIS-01..04  状态流水回放（合法五态迁移、回放末状态=copy.status、级联语义、借阅⇔流水一一对应）；
- CON-01..08  全馆/阅览区/分类/书目守恒（库存由事件回放核对，不从图表反推）、on_loan⇔active 双向、
               借阅三态守恒、遗失同事务关闭 active、逾期不重复计库存；
- AGG-01..02  派生聚合表与明细重建一致：daily_loan_agg 四计数逐键逐字段一致；
               reader_loan_span（触发器维护）等于按读者 MIN/MAX(loan_at)；
- REC-01..02  同库对账：直接 SQL 复算 vs backend.library.StatsService（指标计算方法 metric_value /
               ratio / copy_status_counts 与明细 detail；三组查询的指标、比率分子分母、明细 total 与
               首页 loanId）及后端 conservation()。

退出码：0 全部通过；1 存在失败检查；2 参数/运行错误。
"""

from __future__ import annotations

import argparse
import json
import re
import sqlite3
import sys
from datetime import date, timedelta
from decimal import ROUND_HALF_UP, Decimal
from pathlib import Path

from experiments.data import common

LEGAL_TRANSITIONS = frozenset(
    {
        ("available", "on_loan"),
        ("available", "damaged"),
        ("available", "lost"),
        ("available", "withdrawn"),
        ("on_loan", "available"),
        ("on_loan", "lost"),
        ("damaged", "available"),
        ("damaged", "withdrawn"),
        ("lost", "withdrawn"),
    }
)

_ID_RE = re.compile(r"(?<!\d)\d{17}[\dXx](?!\d)")
_PHONE_RE = re.compile(r"(?<!\d)1[3-9]\d{9}(?!\d)")
_TS_GLOB = "[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9]+08:00"
_DATE_GLOB = "[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]"


def round4(numerator: int, denominator: int) -> float | None:
    if denominator == 0:
        return None
    value = Decimal(numerator) / Decimal(denominator)
    return float(value.quantize(Decimal("0.0001"), rounding=ROUND_HALF_UP))


class _Checks:
    def __init__(self, max_examples: int = 20) -> None:
        self.items: list[dict] = []
        self.max_examples = max_examples

    def add(
        self,
        rule_id: str,
        name: str,
        actual,
        expected,
        diff,
        passed: bool | None = None,
        details: dict | None = None,
    ) -> None:
        if passed is None:
            passed = diff == 0
        item = {
            "ruleId": rule_id,
            "name": name,
            "expected": expected,
            "actual": actual,
            "diff": diff,
            "passed": bool(passed),
        }
        if details:
            item["details"] = details
        self.items.append(item)

    def skip(self, rule_id: str, name: str, reason: str) -> None:
        self.items.append(
            {
                "ruleId": rule_id,
                "name": name,
                "expected": "已执行",
                "actual": "skipped",
                "diff": None,
                "passed": True,
                "skipped": True,
                "details": {"reason": reason},
            }
        )

    def examples(self, items: list) -> list:
        return items[: self.max_examples]


# ---------------------------------------------------------------------------
# 直接 SQL 指标（按 contracts/trial/metrics.yaml 复算，用于同库对账）
# ---------------------------------------------------------------------------


def _loan_join_sql(f: dict, time_col: str, as_of: str, snapshot_date: str, *, window: bool,
                   extra_cond: str = "", with_reader_type: bool = True) -> tuple[str, dict]:
    clauses: list[str] = []
    params: dict = {"asOf": as_of, "snapshotDate": snapshot_date}
    if window:
        clauses.append(f"{time_col} >= :startDate")
        clauses.append(f"{time_col} < :endDate")
        params["startDate"] = f["startDate"]
        params["endDate"] = f["endDate"]
    clauses.append(f"{time_col} <= :asOf")
    if f.get("zoneId"):
        clauses.append("c.zone_id = :zoneId")
        params["zoneId"] = f["zoneId"]
    if f.get("categoryId"):
        clauses.append("b.category_id = :categoryId")
        params["categoryId"] = f["categoryId"]
    if with_reader_type and f.get("readerType"):
        clauses.append("r.reader_type = :readerType")
        params["readerType"] = f["readerType"]
    if extra_cond:
        clauses.append(extra_cond)
    return " AND ".join(clauses), params


def direct_sql_metrics(conn: sqlite3.Connection, query: dict, snapshot_date: str, as_of: str) -> dict:
    """按指标字典定义直接执行 SQL 复算全部对照指标。"""
    q = {
        "startDate": query.get("startDate") or common.WINDOW_START_DATE,
        "endDate": query.get("endDate") or common.end_date_for_snapshot(snapshot_date),
        "zoneId": query.get("zoneId"),
        "categoryId": query.get("categoryId"),
        "readerType": query.get("readerType"),
    }
    join = (
        "FROM loan l JOIN copy c ON c.copy_id = l.copy_id "
        "JOIN book b ON b.book_id = c.book_id JOIN reader r ON r.reader_id = l.reader_id"
    )
    copy_clauses = ["c.registered_at <= :asOf"]
    copy_params: dict = {"asOf": as_of, "snapshotDate": snapshot_date}
    if q["zoneId"]:
        copy_clauses.append("c.zone_id = :zoneId")
        copy_params["zoneId"] = q["zoneId"]
    if q["categoryId"]:
        copy_clauses.append("b.category_id = :categoryId")
        copy_params["categoryId"] = q["categoryId"]
    copy_where = " AND ".join(copy_clauses)
    copy_join = "FROM copy c JOIN book b ON b.book_id = c.book_id"

    def scalar(sql: str, params: dict) -> int:
        return int(conn.execute(sql, params).fetchone()[0])

    out: dict = {}
    out["copy_total"] = scalar(f"SELECT COUNT(*) {copy_join} WHERE {copy_where}", copy_params)
    status_counts = {s: 0 for s in common.COPY_STATUSES}
    for row in conn.execute(
        f"SELECT c.status, COUNT(*) {copy_join} WHERE {copy_where} GROUP BY c.status", copy_params
    ):
        status_counts[row[0]] = int(row[1])
    out["copy_status_count"] = status_counts
    if q["readerType"]:
        # 契约 filterModel：on_loan_copy_count 适用 readerType（经该册唯一 active 借阅的读者当前类型判定）
        d_clauses = ["c.status = 'on_loan'", "c.registered_at <= :asOf", "l.status = 'active'",
                     "r.reader_type = :readerType"]
        d_params: dict = {"asOf": as_of, "readerType": q["readerType"]}
        if q["zoneId"]:
            d_clauses.append("c.zone_id = :zoneId")
            d_params["zoneId"] = q["zoneId"]
        if q["categoryId"]:
            d_clauses.append("b.category_id = :categoryId")
            d_params["categoryId"] = q["categoryId"]
        out["on_loan_copy_count"] = scalar(
            "SELECT COUNT(*) FROM copy c JOIN book b ON b.book_id = c.book_id "
            "JOIN loan l ON l.copy_id = c.copy_id AND l.status = 'active' "
            "JOIN reader r ON r.reader_id = l.reader_id "
            f"WHERE {' AND '.join(d_clauses)}",
            d_params,
        )
    else:
        out["on_loan_copy_count"] = status_counts.get("on_loan", 0)

    where, params = _loan_join_sql(q, "l.loan_at", as_of, snapshot_date, window=False)
    out["open_loan_count"] = scalar(
        f"SELECT COUNT(DISTINCT l.loan_id) {join} WHERE l.status = 'active' AND {where}", params
    )
    out["overdue_open_loan_count"] = scalar(
        f"SELECT COUNT(DISTINCT l.loan_id) {join} WHERE l.status = 'active' "
        f"AND l.due_date < :snapshotDate AND {where}",
        params,
    )
    out["overdue_open_reader_count"] = scalar(
        f"SELECT COUNT(DISTINCT l.reader_id) {join} WHERE l.status = 'active' "
        f"AND l.due_date < :snapshotDate AND {where}",
        params,
    )

    where, params = _loan_join_sql(q, "l.loan_at", as_of, snapshot_date, window=True)
    out["loan_out_count"] = scalar(f"SELECT COUNT(DISTINCT l.loan_id) {join} WHERE {where}", params)
    out["active_reader_count"] = scalar(
        f"SELECT COUNT(DISTINCT l.reader_id) {join} WHERE {where}", params
    )

    where, params = _loan_join_sql(
        q, "l.returned_at", as_of, snapshot_date, window=True, extra_cond="l.status = 'returned'"
    )
    out["return_count"] = scalar(f"SELECT COUNT(DISTINCT l.loan_id) {join} WHERE {where}", params)
    where_ontime, params_ontime = _loan_join_sql(
        q, "l.returned_at", as_of, snapshot_date, window=True,
        extra_cond="l.status = 'returned' AND date(l.returned_at, '+08:00') <= l.due_date",
    )
    out["returned_on_time_count"] = scalar(
        f"SELECT COUNT(DISTINCT l.loan_id) {join} WHERE {where_ontime}", params_ontime
    )
    where_overdue, params_overdue = _loan_join_sql(
        q, "l.returned_at", as_of, snapshot_date, window=True,
        extra_cond="l.status = 'returned' AND date(l.returned_at, '+08:00') > l.due_date",
    )
    out["overdue_returned_count"] = scalar(
        f"SELECT COUNT(DISTINCT l.loan_id) {join} WHERE {where_overdue}", params_overdue
    )

    # 事件类指标（损坏/遗失登记），与后端一致：仅 zone/category 参与筛选
    for metric_id, to_status in (("damaged_event_count", "damaged"), ("lost_event_count", "lost")):
        clauses = [
            "h.business_at >= :startDate",
            "h.business_at < :endDate",
            "h.business_at <= :asOf",
            "h.to_status = :toStatus",
        ]
        ev_params: dict = {
            "startDate": q["startDate"],
            "endDate": q["endDate"],
            "asOf": as_of,
            "toStatus": to_status,
        }
        if q["zoneId"]:
            clauses.append("c.zone_id = :zoneId")
            ev_params["zoneId"] = q["zoneId"]
        if q["categoryId"]:
            clauses.append("b.category_id = :categoryId")
            ev_params["categoryId"] = q["categoryId"]
        sql = (
            "SELECT COUNT(DISTINCT h.event_id) FROM copy_status_history h "
            "JOIN copy c ON c.copy_id = h.copy_id JOIN book b ON b.book_id = c.book_id "
            f"WHERE {' AND '.join(clauses)}"
        )
        out[metric_id] = scalar(sql, ev_params)

    out["on_loan_rate"] = {
        "value": round4(out["on_loan_copy_count"], out["copy_total"]),
        "numerator": out["on_loan_copy_count"],
        "denominator": out["copy_total"],
    }
    out["overdue_open_rate"] = {
        "value": round4(out["overdue_open_loan_count"], out["on_loan_copy_count"]),
        "numerator": out["overdue_open_loan_count"],
        "denominator": out["on_loan_copy_count"],
    }
    out["return_on_time_rate"] = {
        "value": round4(out["returned_on_time_count"], out["return_count"]),
        "numerator": out["returned_on_time_count"],
        "denominator": out["return_count"],
    }
    out["loans_per_active_reader"] = {
        "value": round4(out["loan_out_count"], out["active_reader_count"]),
        "numerator": out["loan_out_count"],
        "denominator": out["active_reader_count"],
    }

    # 明细 total 与首页 loanId（RC-6）
    detail_probe = {}
    for metric_id in ("loan_out_count", "overdue_open_loan_count", "return_count"):
        if metric_id == "loan_out_count":
            where_d, params_d = _loan_join_sql(q, "l.loan_at", as_of, snapshot_date, window=True)
            cond = where_d
            order = "l.loan_at DESC, l.loan_id ASC"
        elif metric_id == "overdue_open_loan_count":
            where_d, params_d = _loan_join_sql(q, "l.loan_at", as_of, snapshot_date, window=False)
            cond = f"l.status = 'active' AND l.due_date < :snapshotDate AND {where_d}"
            order = (
                "CAST(julianday(:snapshotDate) - julianday(l.due_date) AS INTEGER) DESC, l.loan_id ASC"
            )
        else:
            where_d, params_d = _loan_join_sql(
                q, "l.returned_at", as_of, snapshot_date, window=True,
                extra_cond="l.status = 'returned'",
            )
            cond = where_d
            order = "l.returned_at DESC, l.loan_id ASC"
        total = scalar(f"SELECT COUNT(DISTINCT l.loan_id) {join} WHERE {cond}", params_d)
        first_ids = [
            row[0]
            for row in conn.execute(
                f"SELECT l.loan_id {join} WHERE {cond} ORDER BY {order} LIMIT 5", params_d
            )
        ]
        detail_probe[metric_id] = {"total": total, "firstLoanIds": first_ids}
    out["_detail"] = detail_probe
    return out


# ---------------------------------------------------------------------------
# 主检查函数
# ---------------------------------------------------------------------------


def run_invariant_checks(
    db_path: str | Path,
    *,
    expect_formal: bool = False,
    expected_counts: dict | None = None,
    reconcile_backend: bool = True,
    max_examples: int = 20,
    snapshot_date: str | None = None,
    cutoff_at: str | None = None,
    window_start_iso: str | None = None,
) -> dict:
    db_path = Path(db_path)
    if not db_path.exists():
        raise FileNotFoundError(f"数据库不存在：{db_path}")
    conn = sqlite3.connect(str(db_path))
    checks = _Checks(max_examples=max_examples)
    try:
        meta = common.read_dataset_meta(conn)
        snapshot = snapshot_date or meta.get("snapshotDate") or common.DEFAULT_SNAPSHOT_DATE
        cutoff = cutoff_at or meta.get("cutoffAt") or common.DEFAULT_CUTOFF_AT
        window_start = window_start_iso or meta.get("windowStart") or common.WINDOW_START_ISO
        counts = common.table_counts(conn)

        def scalar(sql: str, params: dict | tuple = ()) -> int:
            return int(conn.execute(sql, params).fetchone()[0])

        def rows(sql: str, params: dict | tuple = ()) -> list:
            return conn.execute(sql, params).fetchall()

        # ---------------- 基础表加载（一次读取，Python 内复用） ----------------
        book_rows = rows("SELECT book_id, category_id, created_at FROM book")
        book_category = {r[0]: r[1] for r in book_rows}
        book_created = {r[0]: r[2] for r in book_rows}
        reader_rows = rows("SELECT reader_id, registered_at, loan_limit, restricted FROM reader")
        reader_reg = {r[0]: r[1] for r in reader_rows}
        reader_limit = {r[0]: int(r[2]) for r in reader_rows}
        copy_rows = rows(
            "SELECT copy_id, book_id, zone_id, status, status_updated_at, registered_at FROM copy"
        )
        copy_meta = {r[0]: r for r in copy_rows}
        loan_rows = rows(
            "SELECT loan_id, reader_id, copy_id, book_id, loan_at, due_date, returned_at, status FROM loan"
        )
        loan_copy_map = {r[0]: r[2] for r in loan_rows}
        loan_status_map = {r[0]: r[7] for r in loan_rows}
        active_copies = {r[2] for r in loan_rows if r[7] == "active"}
        lost_event_time = {
            r[0]: r[1]
            for r in rows(
                "SELECT cascaded_loan_id, business_at FROM copy_status_history "
                "WHERE cascaded_loan_status = 'lost' AND to_status = 'lost' AND cascaded_loan_id IS NOT NULL"
            )
        }

        # ---------------- 状态流水回放（唯一册件台账） ----------------
        replay_state: dict[str, str] = {}
        replay_last_at: dict[str, str] = {}
        cascade_events: dict[str, list[dict]] = {}
        illegal_transition = chain_break = non_increasing = 0
        history_before_reg = orphan_history_copy = orphan_hist_loan = cascade_copy_mismatch = 0
        lost_in_loan_events = lost_available_events = lost_to_withdrawn = lost_event_cascade_bad = 0
        lost_event_cascade_bad = 0
        his_examples: list[dict] = []
        event_count = 0
        for (
            copy_id,
            event_id,
            from_st,
            to_st,
            business_at,
            casc_loan,
            casc_status,
        ) in conn.execute(
            "SELECT copy_id, event_id, from_status, to_status, business_at, cascaded_loan_id, "
            "cascaded_loan_status FROM copy_status_history ORDER BY copy_id, business_at, event_id"
        ):
            event_count += 1
            copy_info = copy_meta.get(copy_id)
            if copy_info is None:
                orphan_history_copy += 1
            elif business_at < copy_info[5]:
                history_before_reg += 1
            prev_state = replay_state.get(copy_id, "available")
            prev_at = replay_last_at.get(copy_id)
            if prev_at is not None and business_at <= prev_at:
                non_increasing += 1
            if from_st != prev_state:
                chain_break += 1
                if len(his_examples) < max_examples:
                    his_examples.append(
                        {"type": "chain", "copyId": copy_id, "eventId": event_id,
                         "expectedFrom": prev_state, "fromStatus": from_st}
                    )
            if (from_st, to_st) not in LEGAL_TRANSITIONS:
                illegal_transition += 1
                if len(his_examples) < max_examples:
                    his_examples.append(
                        {"type": "transition", "copyId": copy_id, "eventId": event_id,
                         "fromStatus": from_st, "toStatus": to_st}
                    )
            replay_state[copy_id] = to_st
            replay_last_at[copy_id] = business_at
            if from_st == "available" and to_st == "lost":
                lost_available_events += 1
            if from_st == "on_loan" and to_st == "lost":
                lost_in_loan_events += 1
                if not (casc_loan and casc_status == "lost" and loan_status_map.get(casc_loan) == "lost"):
                    lost_event_cascade_bad += 1
            if from_st == "lost" and to_st == "withdrawn":
                lost_to_withdrawn += 1
            if casc_loan:
                if casc_loan not in loan_status_map:
                    orphan_hist_loan += 1
                elif loan_copy_map.get(casc_loan) != copy_id:
                    cascade_copy_mismatch += 1
                cascade_events.setdefault(casc_loan, []).append(
                    {
                        "eventId": event_id,
                        "copyId": copy_id,
                        "fromStatus": from_st,
                        "toStatus": to_st,
                        "cascadedStatus": casc_status,
                        "businessAt": business_at,
                    }
                )

        table_status_counts = {s: 0 for s in common.COPY_STATUSES}
        replay_status_counts = {s: 0 for s in common.COPY_STATUSES}
        final_mismatch = updated_mismatch = 0
        replay_examples: list[dict] = []
        for copy_id, _book_id, _zone_id, status, updated_at, registered_at in copy_rows:
            if status in table_status_counts:
                table_status_counts[status] += 1
            replayed = replay_state.get(copy_id, "available")
            if replayed in replay_status_counts:
                replay_status_counts[replayed] += 1
            expected_updated = replay_last_at.get(copy_id, registered_at)
            if replayed != status:
                final_mismatch += 1
                if len(replay_examples) < max_examples:
                    replay_examples.append({"copyId": copy_id, "declared": status, "replayed": replayed})
            if expected_updated != updated_at:
                updated_mismatch += 1
                if len(replay_examples) < max_examples:
                    replay_examples.append(
                        {"copyId": copy_id, "declaredUpdatedAt": updated_at,
                         "replayedUpdatedAt": expected_updated}
                    )
        copy_total = len(copy_rows)
        sum_statuses = sum(table_status_counts.values()) + sum(v for _, v in _status_other(conn))

        # ---------------- 借阅表单次扫描：顺序、到期、额度事件、逾期 ----------------
        loan_status_counts = {"active": 0, "returned": 0, "lost": 0}
        before_reg = early_return = zero_gap_return = due_bad = bad_flag = 0
        ontime = overdue_ret = overdue_returned = 0
        overdue_open_loans = overdue_on_loan_join = overdue_lost_loans = 0
        overdue_open_reader_set: set[str] = set()
        lost_loan_copy_bad = 0
        early_morning_returns = 0
        min_return_time = None
        due_cache: dict[str, str] = {}
        per_reader: dict[str, list[tuple[str, int]]] = {}
        for loan_id, reader_id, copy_id, book_id, loan_at, due_date, returned_at, status in loan_rows:
            c = copy_meta.get(copy_id)
            reg_reader = reader_reg.get(reader_id)
            if (
                c is None
                or loan_at < c[5]
                or (reg_reader is not None and loan_at < reg_reader)
                or loan_at < book_created.get(book_id, "")
            ):
                before_reg += 1
            if returned_at is not None:
                if returned_at < loan_at:
                    early_return += 1
                elif returned_at == loan_at:
                    zero_gap_return += 1
                return_time = returned_at[11:19]
                if min_return_time is None or return_time < min_return_time:
                    min_return_time = return_time
                if return_time < "08:00:00":
                    early_morning_returns += 1
            day_key = loan_at[:10]
            exp_due = due_cache.get(day_key)
            if exp_due is None:
                exp_due = (date.fromisoformat(day_key) + timedelta(days=common.LOAN_PERIOD_DAYS)).isoformat()
                due_cache[day_key] = exp_due
            if due_date != exp_due:
                due_bad += 1
            loan_status_counts[status] = loan_status_counts.get(status, 0) + 1
            per_reader.setdefault(reader_id, []).append((loan_at, 1))
            if status == "returned":
                if returned_at is None:
                    bad_flag += 1
                else:
                    per_reader[reader_id].append((returned_at, -1))
                    if returned_at[:10] <= due_date:
                        ontime += 1
                    else:
                        overdue_ret += 1
                        if returned_at <= cutoff:
                            overdue_returned += 1
            else:
                if returned_at is not None:
                    bad_flag += 1
                if status == "lost":
                    loss_time = lost_event_time.get(loan_id)
                    if loss_time is not None:
                        per_reader[reader_id].append((loss_time, -1))
            if status == "active" and due_date < snapshot and loan_at <= cutoff:
                overdue_open_loans += 1
                overdue_open_reader_set.add(reader_id)
                if c is not None and c[3] == "on_loan":
                    overdue_on_loan_join += 1
            if status == "lost":
                if due_date < snapshot and loan_at <= cutoff:
                    overdue_lost_loans += 1
                if c is not None and c[3] not in ("lost", "withdrawn"):
                    lost_loan_copy_bad += 1

        # 同册借阅顺序：按 (copy_id, loan_at, loan_id) 排序后单趟比较
        sorted_loans = sorted(loan_rows, key=lambda r: (r[2], r[4], r[0]))
        overlap_rows: list[tuple] = []
        tie_rows: list[tuple] = []
        prev_loan = None
        for cur in sorted_loans:
            if prev_loan is not None and prev_loan[2] == cur[2]:
                if prev_loan[7] != "returned" or cur[4] < prev_loan[6]:
                    overlap_rows.append(
                        (cur[2], cur[0], cur[4], prev_loan[0], prev_loan[4], prev_loan[6], prev_loan[7])
                    )
                elif cur[4] == prev_loan[6]:
                    tie_rows.append((cur[2], cur[0], cur[4], prev_loan[0]))
            prev_loan = cur
        del sorted_loans

        # 读者额度事件扫描
        quota_violation_events = quota_violation_readers = max_active_overall = max_excess = 0
        quota_examples: list[dict] = []
        for reader_id, events in per_reader.items():
            events.sort(key=lambda item: (item[0], item[1]))  # 同一秒先归还(-1)再借出(+1)
            active = 0
            limit = reader_limit.get(reader_id, 0)
            reader_max = 0
            reader_exceeded = False
            for ts, delta in events:
                active += delta
                if active > reader_max:
                    reader_max = active
                if active > limit:
                    quota_violation_events += 1
                    if not reader_exceeded:
                        reader_exceeded = True
                        quota_violation_readers += 1
                        if len(quota_examples) < max_examples:
                            quota_examples.append(
                                {"readerId": reader_id, "at": ts, "active": active, "loanLimit": limit}
                            )
                    if active - limit > max_excess:
                        max_excess = active - limit
            if reader_max > max_active_overall:
                max_active_overall = reader_max
        del per_reader

        # 分组 active 借阅计数（与回放后的 on_loan 计数对账）
        active_by_zone: dict[str, int] = {}
        active_by_cat: dict[str, int] = {}
        active_by_book: dict[str, int] = {}
        active_not_on_loan = 0
        for loan in loan_rows:
            if loan[7] != "active":
                continue
            c = copy_meta.get(loan[2])
            if c is None or c[3] != "on_loan":
                active_not_on_loan += 1
            if c is not None:
                active_by_zone[c[2]] = active_by_zone.get(c[2], 0) + 1
                active_by_book[c[1]] = active_by_book.get(c[1], 0) + 1
                cat = book_category.get(c[1])
                if cat is not None:
                    active_by_cat[cat] = active_by_cat.get(cat, 0) + 1
        active_total = loan_status_counts.get("active", 0)
        on_loan_total = table_status_counts.get("on_loan", 0)
        on_loan_without_active = sum(
            1 for cid, c in copy_meta.items() if c[3] == "on_loan" and cid not in active_copies
        )
        lost_with_active = sum(
            1 for cid, c in copy_meta.items() if c[3] == "lost" and cid in active_copies
        )

        # ---------------- REF：引用与唯一性 ----------------
        fk_rows = rows("PRAGMA foreign_key_check")
        checks.add(
            "REF-01",
            "外键引用完整性（PRAGMA foreign_key_check）",
            len(fk_rows),
            0,
            len(fk_rows),
            details={"violations": checks.examples(fk_rows)},
        )

        loan_book_mismatch = sum(
            1 for loan in loan_rows if loan[2] in copy_meta and loan[3] != copy_meta[loan[2]][1]
        )
        rel_total = (
            orphan_hist_loan + loan_book_mismatch + cascade_copy_mismatch + orphan_history_copy
        )
        checks.add(
            "REF-02",
            "关系一致性（借阅书目=册件书目、级联借阅存在且同册、流水册件存在）",
            rel_total,
            0,
            rel_total,
            details={
                "orphanHistoryLoan": orphan_hist_loan,
                "loanBookMismatch": loan_book_mismatch,
                "cascadeCopyMismatch": cascade_copy_mismatch,
                "orphanHistoryCopy": orphan_history_copy,
            },
        )

        dup_isbn = scalar("SELECT COUNT(*) FROM (SELECT isbn FROM book GROUP BY isbn HAVING COUNT(*) > 1)")
        dup_barcode = scalar(
            "SELECT COUNT(*) FROM (SELECT barcode FROM copy GROUP BY barcode HAVING COUNT(*) > 1)"
        )
        dup_card = scalar(
            "SELECT COUNT(*) FROM (SELECT card_no FROM reader GROUP BY card_no HAVING COUNT(*) > 1)"
        )
        active_per_copy: dict[str, int] = {}
        for loan in loan_rows:
            if loan[7] == "active":
                active_per_copy[loan[2]] = active_per_copy.get(loan[2], 0) + 1
        dup_active = sum(1 for n in active_per_copy.values() if n > 1)
        dup_total = dup_isbn + dup_barcode + dup_card + dup_active
        checks.add(
            "REF-03",
            "业务键唯一（ISBN、条码、读者证、同一册至多一笔 active 借阅）",
            dup_total,
            0,
            dup_total,
            details={
                "duplicateIsbn": dup_isbn,
                "duplicateBarcode": dup_barcode,
                "duplicateCardNo": dup_card,
                "multipleActiveLoansPerCopy": dup_active,
            },
        )

        # ---------------- DOM：枚举域与取值约束 ----------------
        inv_copy_status = scalar(
            "SELECT COUNT(*) FROM copy WHERE status IS NULL OR status NOT IN "
            "('available','on_loan','lost','damaged','withdrawn')"
        )
        checks.add("DOM-01", "册件状态枚举域（五态）", inv_copy_status, 0, inv_copy_status)

        inv_history = scalar(
            "SELECT COUNT(*) FROM copy_status_history WHERE from_status NOT IN "
            "('available','on_loan','lost','damaged','withdrawn') OR to_status NOT IN "
            "('available','on_loan','lost','damaged','withdrawn') OR "
            "(cascaded_loan_status IS NOT NULL AND cascaded_loan_status NOT IN ('active','returned','lost'))"
        )
        checks.add("DOM-02", "状态流水枚举域（册件五态 / 级联借阅三态）", inv_history, 0, inv_history)

        inv_loan = sum(1 for loan in loan_rows if loan[7] not in common.LOAN_STATUSES)
        inv_reader = scalar(
            "SELECT COUNT(*) FROM reader WHERE reader_type NOT IN ('student','staff','public') "
            "OR restricted NOT IN (0, 1) OR loan_limit < 0"
        )
        inv_book = scalar("SELECT COUNT(*) FROM book WHERE publish_year NOT BETWEEN 1900 AND 2026")
        dom4 = inv_loan + inv_reader + inv_book
        checks.add(
            "DOM-03",
            "借阅三态 / 读者类型与受限位 / 出版年取值域",
            dom4,
            0,
            dom4,
            details={"invalidLoanStatus": inv_loan, "invalidReader": inv_reader, "invalidBook": inv_book},
        )

        # ---------------- TIM：时间戳格式与数据窗 ----------------
        ts_columns = [
            ("book", "created_at", False),
            ("copy", "status_updated_at", False),
            ("copy", "registered_at", False),
            ("reader", "registered_at", False),
            ("loan", "loan_at", False),
            ("loan", "returned_at", True),
            ("copy_status_history", "business_at", False),
        ]
        fmt_bad: dict[str, int] = {}
        for table, col, nullable in ts_columns:
            extra = "" if not nullable else f"{col} IS NOT NULL AND "
            bad = scalar(
                f"SELECT COUNT(*) FROM {table} WHERE {extra}"
                f"NOT ({col} GLOB '{_TS_GLOB}' AND date(substr({col},1,10)) IS NOT NULL)"
            )
            if bad:
                fmt_bad[f"{table}.{col}"] = bad
        bad_due = scalar(
            f"SELECT COUNT(*) FROM loan WHERE NOT (due_date GLOB '{_DATE_GLOB}' AND date(due_date) IS NOT NULL)"
        )
        if bad_due:
            fmt_bad["loan.due_date"] = bad_due
        fmt_total = sum(fmt_bad.values())
        checks.add(
            "TIM-01",
            "业务时间戳格式（YYYY-MM-DDTHH:MM:SS+08:00，秒精度，+08:00 业务时区）",
            fmt_total,
            0,
            fmt_total,
            details={"invalidByColumn": fmt_bad},
        )

        out_of_window = (
            sum(1 for loan in loan_rows if loan[4] < window_start or loan[4] > cutoff)
            + sum(
                1 for loan in loan_rows
                if loan[6] is not None and (loan[6] < loan[4] or loan[6] > cutoff)
            )
            + scalar(
                f"SELECT COUNT(*) FROM copy_status_history WHERE business_at < '{window_start}' "
                f"OR business_at > '{cutoff}'"
            )
            + sum(
                1 for c in copy_rows
                if c[5] < window_start or c[5] > cutoff or c[4] < window_start or c[4] > cutoff
            )
            + sum(1 for r in reader_reg.values() if r < window_start or r > cutoff)
            + sum(1 for t in book_created.values() if t < window_start or t > cutoff)
        )
        checks.add(
            "TIM-02",
            "数据窗边界（2023-12-01T00:00:00+08:00 至截止时刻，含边界）",
            out_of_window,
            0,
            out_of_window,
            details={"windowStart": window_start, "cutoffAt": cutoff},
        )
        checks.add(
            "TIM-03",
            "归还业务时刻不落在 00:00:00–07:59:59+08:00（规避 SQLite date() UTC 与业务日口径歧义，见报告 UF-01）",
            early_morning_returns,
            0,
            early_morning_returns,
            details={"earlyMorningReturns": early_morning_returns, "minReturnTime": min_return_time,
                     "rule": "returned_at 的时间部分 >= 08:00:00；此时 date(returned_at) 与 date(returned_at,'+08:00') 同为业务日"},
        )

        # ---------------- ORD：业务顺序 ----------------
        checks.add(
            "ORD-01",
            "注册前借出（借出不得早于读者注册、册件登记或书目建目）",
            before_reg,
            0,
            before_reg,
        )
        checks.add(
            "ORD-02",
            "归还早于借出（returned_at < loan_at）",
            early_return,
            0,
            early_return,
            details={"zeroGapReturns": zero_gap_return},
        )
        checks.add(
            "ORD-03",
            "到期日规则（due_date = 借出业务日期 + 14 天）",
            due_bad,
            0,
            due_bad,
        )
        checks.add(
            "ORD-04",
            "同册借阅不重叠（上一笔必须 returned 且下一笔 loan_at 不早于 returned_at）",
            len(overlap_rows),
            0,
            len(overlap_rows),
            details={
                "columns": ["copyId", "loanId", "loanAt", "prevLoanId", "prevLoanAt", "prevReturnedAt", "prevStatus"],
                "examples": checks.examples(overlap_rows),
            },
        )
        checks.add(
            "ORD-05",
            "同册前后借阅不共享同一秒（保证状态流水时间严格递增）",
            len(tie_rows),
            0,
            len(tie_rows),
            details={"columns": ["copyId", "loanId", "loanAt", "prevLoanId"], "examples": checks.examples(tie_rows)},
        )
        ord6 = history_before_reg + non_increasing
        checks.add(
            "ORD-06",
            "流水业务时间不早于册件登记且同册严格递增",
            ord6,
            0,
            ord6,
            details={"historyBeforeRegistration": history_before_reg, "historyNonIncreasing": non_increasing},
        )

        # ---------------- QUOTA：额度与受限 ----------------
        checks.add(
            "QUOTA-01",
            "读者同时未结借阅数全程不超过 loan_limit（事件扫描）",
            quota_violation_events,
            0,
            quota_violation_events,
            details={
                "violationReaders": quota_violation_readers,
                "maxSimultaneousActive": max_active_overall,
                "maxExcess": max_excess,
                "examples": quota_examples,
            },
        )
        current_active_by_reader: dict[str, int] = {}
        for loan in loan_rows:
            if loan[7] == "active":
                current_active_by_reader[loan[1]] = current_active_by_reader.get(loan[1], 0) + 1
        current_over_limit = sum(
            1 for rid, n in current_active_by_reader.items() if n > reader_limit.get(rid, 0)
        )
        checks.add(
            "QUOTA-02",
            "当前在借数量不超过读者可借上限",
            current_over_limit,
            0,
            current_over_limit,
        )
        restricted_ids = {r[0] for r in reader_rows if int(r[3]) == 1}
        restricted_loans = sum(1 for loan in loan_rows if loan[1] in restricted_ids)
        checks.add(
            "QUOTA-03",
            "受限读者无新增借阅记录（BR-2；当前受限状态只约束新增借阅）",
            restricted_loans,
            0,
            restricted_loans,
            details={"note": "生成器与夹具中受限读者从不进入可借池；若引入受限时间点须改用事件判定"},
        )

        # ---------------- ID：真实身份字段扫描 ----------------
        bad_names = scalar("SELECT COUNT(*) FROM reader WHERE display_name NOT LIKE '模拟读者%'")
        bad_cards = scalar(
            "SELECT COUNT(*) FROM reader WHERE length(card_no) != 12 OR "
            "card_no NOT GLOB '6200[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]'"
        )
        bad_authors = scalar("SELECT COUNT(*) FROM book WHERE author NOT LIKE '模拟作者%'")
        bad_titles = scalar("SELECT COUNT(*) FROM book WHERE title NOT LIKE '模拟%'")
        pattern_hits = 0
        pattern_examples: list[dict] = []
        scan_sql = (
            "SELECT 'reader.display_name', display_name FROM reader "
            "UNION ALL SELECT 'reader.card_no', card_no FROM reader "
            "UNION ALL SELECT 'book.title', title FROM book "
            "UNION ALL SELECT 'book.author', author FROM book "
            "UNION ALL SELECT 'book.isbn', isbn FROM book "
            "UNION ALL SELECT 'copy.barcode', barcode FROM copy"
        )
        for source, text in conn.execute(scan_sql):
            if not text:
                continue
            hit = _ID_RE.search(text) or _PHONE_RE.search(text)
            if hit:
                pattern_hits += 1
                if len(pattern_examples) < max_examples:
                    pattern_examples.append({"field": source, "value": text, "match": hit.group(0)})
        id_total = bad_names + bad_cards + bad_authors + bad_titles + pattern_hits
        checks.add(
            "ID-01",
            "无真实个人信息：标识均为“模拟”命名，且无身份证号/手机号模式",
            id_total,
            0,
            id_total,
            details={
                "nonSimulatedDisplayName": bad_names,
                "nonSyntheticCardNo": bad_cards,
                "nonSimulatedAuthor": bad_authors,
                "nonSimulatedTitle": bad_titles,
                "idOrPhonePatternHits": pattern_hits,
                "examples": pattern_examples,
            },
        )

        # ---------------- CNT：规模与窗口 ----------------
        if expect_formal or expected_counts:
            wanted = expected_counts or common.FORMAL_SCALE
            mismatches = {
                k: {"expected": v, "actual": counts.get(k)} for k, v in wanted.items() if counts.get(k) != v
            }
            count_diff = sum(abs((v["actual"] or 0) - v["expected"]) for v in mismatches.values())
            checks.add(
                "CNT-01",
                "正式规模精确行数（book 10000 / copy 50000 / reader 20000 / loan 300000）",
                {k: counts.get(k) for k in wanted},
                wanted,
                count_diff,
                details={"mismatches": mismatches, "copyStatusHistory": counts.get("copy_status_history")},
            )
        if expect_formal:
            days = (date.fromisoformat(snapshot) - date.fromisoformat(common.WINDOW_START_DATE)).days + 1
            seed_ok = meta.get("seed") == str(common.DEFAULT_SEED)
            checks.add(
                "CNT-02",
                "36 个月数据窗（2023-12-01 至 2026-11-30）与固定种子 20261228",
                {"days": days, "seed": meta.get("seed"), "snapshotDate": snapshot},
                {"days": 1096, "seed": str(common.DEFAULT_SEED), "snapshotDate": "2026-11-30"},
                0 if days == 1096 and seed_ok and snapshot == "2026-11-30" else 1,
                passed=days == 1096 and seed_ok and snapshot == "2026-11-30",
            )

        # ---------------- HIS：状态流水回放与级联 ----------------
        checks.add(
            "HIS-01",
            "状态流水回放：仅允许合法五态迁移且前后状态链一致、同册时间严格递增",
            illegal_transition + chain_break + non_increasing,
            0,
            illegal_transition + chain_break + non_increasing,
            details={
                "illegalTransition": illegal_transition,
                "chainBreak": chain_break,
                "nonIncreasing": non_increasing,
                "events": event_count,
                "examples": his_examples,
            },
        )
        checks.add(
            "HIS-02",
            "回放末状态与 copy.status、copy.status_updated_at 一致（无流水默认 available=登记时）",
            final_mismatch + updated_mismatch,
            0,
            final_mismatch + updated_mismatch,
            details={
                "finalStatusMismatch": final_mismatch,
                "updatedAtMismatch": updated_mismatch,
                "replayStatusCounts": replay_status_counts,
                "examples": replay_examples,
            },
        )

        expected_cascade_status = {
            ("available", "on_loan"): "active",
            ("on_loan", "available"): "returned",
            ("on_loan", "lost"): "lost",
        }
        cascade_bad = 0
        cascade_examples: list[dict] = []
        for loan_id, events in cascade_events.items():
            for ev in events:
                expected_status = expected_cascade_status.get((ev["fromStatus"], ev["toStatus"]))
                if expected_status is None or ev["cascadedStatus"] != expected_status:
                    cascade_bad += 1
                    if len(cascade_examples) < max_examples:
                        cascade_examples.append(
                            {"loanId": loan_id, "eventId": ev["eventId"],
                             "fromStatus": ev["fromStatus"], "toStatus": ev["toStatus"],
                             "cascadedStatus": ev["cascadedStatus"], "expected": expected_status}
                        )
        non_loan_with_cascade = scalar(
            "SELECT COUNT(*) FROM copy_status_history WHERE cascaded_loan_id IS NOT NULL AND "
            "NOT (from_status='available' AND to_status='on_loan') AND "
            "NOT (from_status='on_loan' AND to_status IN ('available','lost'))"
        )
        loan_side_bad = 0
        for loan in loan_rows:
            status = loan[7]
            returned_at = loan[6]
            c = copy_meta.get(loan[2])
            if status == "active" and (returned_at is not None or c is None or c[3] != "on_loan"):
                loan_side_bad += 1
            elif status == "returned" and (returned_at is None or returned_at < loan[4]):
                loan_side_bad += 1
            elif status == "lost" and returned_at is not None:
                loan_side_bad += 1
        checks.add(
            "HIS-03",
            "流水级联语义（checkout→active、return→returned、lost→lost；非借阅事件无级联）",
            cascade_bad + non_loan_with_cascade + loan_side_bad,
            0,
            cascade_bad + non_loan_with_cascade + loan_side_bad,
            details={
                "cascadeFieldMismatch": cascade_bad,
                "nonLoanEventWithCascade": non_loan_with_cascade,
                "loanSideInconsistency": loan_side_bad,
                "examples": cascade_examples,
            },
        )

        loan_events_bad = 0
        loan_event_examples: list[dict] = []
        for loan in loan_rows:
            loan_id, copy_id, loan_at, returned_at, status = loan[0], loan[2], loan[4], loan[6], loan[7]
            evs = cascade_events.get(loan_id, [])
            checkouts = [e for e in evs if e["toStatus"] == "on_loan"]
            returns = [e for e in evs if e["toStatus"] == "available"]
            losses = [e for e in evs if e["toStatus"] == "lost"]
            ok = (
                len(checkouts) == 1
                and checkouts[0]["businessAt"] == loan_at
                and checkouts[0]["copyId"] == copy_id
                and checkouts[0]["cascadedStatus"] == "active"
            )
            if status == "active":
                ok = ok and not returns and not losses and returned_at is None
            elif status == "returned":
                ok = (
                    ok and len(returns) == 1 and not losses
                    and returns[0]["businessAt"] == returned_at
                    and returns[0]["cascadedStatus"] == "returned"
                )
            elif status == "lost":
                ok = (
                    ok and len(losses) == 1 and not returns
                    and losses[0]["cascadedStatus"] == "lost"
                )
            else:
                ok = False
            if not ok:
                loan_events_bad += 1
                if len(loan_event_examples) < max_examples:
                    loan_event_examples.append(
                        {"loanId": loan_id, "status": status, "events": [e["toStatus"] for e in evs]}
                    )
        checks.add(
            "HIS-04",
            "借阅与流水一一对应（每笔借阅恰一条 checkout，returned/lost 终态事件与状态一致）",
            loan_events_bad,
            0,
            loan_events_bad,
            details={
                "loanStatusCounts": loan_status_counts,
                "loansWithCascade": len(cascade_events),
                "examples": loan_event_examples,
            },
        )

        # ---------------- CON：守恒与对账 ----------------
        sum_five = sum(table_status_counts.get(s, 0) for s in common.COPY_STATUSES)
        replay_diff = sum(
            abs(replay_status_counts.get(s, 0) - table_status_counts.get(s, 0)) for s in common.COPY_STATUSES
        )
        replay_missing = copy_total - sum(replay_status_counts.values())
        con1_diff = abs(copy_total - sum_statuses) + replay_diff + abs(replay_missing)
        checks.add(
            "CON-01",
            "全馆守恒：copy_total = Σ五态计数，且与事件回放得到的五态计数逐项一致",
            {"copyTotal": copy_total, "sumOfStatuses": sum_statuses,
             "tableStatusCounts": table_status_counts, "replayStatusCounts": replay_status_counts},
            0,
            con1_diff,
            details={"copyTotal": copy_total, "sumOfStatuses": sum_statuses,
                     "replayTableAbsDiff": replay_diff, "replayOutOfDomain": replay_missing},
        )

        bijection_diff = on_loan_without_active + active_not_on_loan + abs(active_total - on_loan_total)
        checks.add(
            "CON-02",
            "在借双向一一对应：on_loan 册件⇔active 借阅（无孤儿、无多重）",
            {"onLoanCopies": on_loan_total, "activeLoans": active_total,
             "onLoanWithoutActive": on_loan_without_active, "activeNotOnLoan": active_not_on_loan},
            0,
            bijection_diff,
            details={"onLoanWithoutActive": on_loan_without_active, "activeNotOnLoan": active_not_on_loan,
                     "countDifference": active_total - on_loan_total},
        )

        replay_by_copy: dict[str, dict] = {}
        for copy_id, book_id, zone_id, status, _updated_at, _registered_at in copy_rows:
            replay_by_copy[copy_id] = {
                "replayed": replay_state.get(copy_id, "available"),
                "declared": status,
                "book": book_id,
                "cat": book_category.get(book_id),
                "zone": zone_id,
            }

        def group_check(
            rule_id: str,
            name: str,
            key_name: str,
            all_group_keys: list[str],
            group_of_copy,
            active_map: dict[str, int],
        ) -> dict:
            declared: dict[str, dict[str, int]] = {}
            replayed: dict[str, dict[str, int]] = {}
            declared_total: dict[str, int] = {}
            for info in replay_by_copy.values():
                key = group_of_copy(info)
                d = declared.setdefault(key, {s: 0 for s in common.COPY_STATUSES})
                r = replayed.setdefault(key, {s: 0 for s in common.COPY_STATUSES})
                declared_total[key] = declared_total.get(key, 0) + 1
                if info["declared"] in d:
                    d[info["declared"]] += 1
                if info["replayed"] in r:
                    r[info["replayed"]] += 1
            groups_with_diff = 0
            max_abs_diff = 0
            diff_examples = []
            for key in all_group_keys:
                dcounts = declared.get(key, {s: 0 for s in common.COPY_STATUSES})
                rcounts = replayed.get(key, {s: 0 for s in common.COPY_STATUSES})
                active = active_map.get(key, 0)
                diffs = {
                    "statusSumVsTotal": abs(sum(dcounts.values()) - declared_total.get(key, 0)),
                    "replayVsDeclared": sum(abs(rcounts[s] - dcounts[s]) for s in common.COPY_STATUSES)
                    + abs(sum(rcounts.values()) - declared_total.get(key, 0)),
                    "onLoanVsActive": abs(dcounts.get("on_loan", 0) - active),
                    "replayOnLoanVsActive": abs(rcounts.get("on_loan", 0) - active),
                }
                if any(diffs.values()):
                    groups_with_diff += 1
                    max_abs_diff = max(max_abs_diff, *diffs.values())
                    if len(diff_examples) < max_examples:
                        diff_examples.append(
                            {key_name: key, "declared": dcounts, "replayed": rcounts,
                             "activeLoans": active, "diffs": diffs}
                        )
            checks.add(
                rule_id,
                name,
                {"groups": len(all_group_keys), "groupsWithDiff": groups_with_diff, "maxAbsDiff": max_abs_diff},
                0,
                max_abs_diff,
                passed=groups_with_diff == 0 and max_abs_diff == 0,
                details={"groupsChecked": len(all_group_keys), "groupsWithDiff": groups_with_diff,
                         "examples": diff_examples},
            )
            return {"groups": len(all_group_keys), "groupsWithDiff": groups_with_diff, "maxAbsDiff": max_abs_diff}

        zone_ids = [r[0] for r in rows("SELECT zone_id FROM zone ORDER BY zone_id")]
        category_ids = [r[0] for r in rows("SELECT category_id FROM category ORDER BY category_id")]
        book_ids = [r[0] for r in rows("SELECT book_id FROM book ORDER BY book_id")]
        zone_summary = group_check(
            "CON-03",
            "阅览区分组守恒（每个馆内阅览区：五态之和=册件数，on_loan=active，回放=声明状态）",
            "zone", zone_ids, lambda info: info["zone"], active_by_zone,
        )
        category_summary = group_check(
            "CON-04",
            "分类分组守恒（每个一级分类：五态之和=册件数，on_loan=active，回放=声明状态）",
            "category", category_ids, lambda info: info["cat"], active_by_cat,
        )
        book_summary = group_check(
            "CON-05",
            "书目分组守恒（每个书目：五态之和=册件数，on_loan=active，回放=声明状态）",
            "book", book_ids, lambda info: info["book"], active_by_book,
        )

        returned_total = loan_status_counts.get("returned", 0)
        lost_total = loan_status_counts.get("lost", 0)
        total_loan_rows = len(loan_rows)
        con6_diff = (
            abs(total_loan_rows - (active_total + returned_total + lost_total))
            + abs(returned_total - (ontime + overdue_ret))
            + bad_flag
        )
        loan_status_conservation = {
            "totalLoans": total_loan_rows,
            "active": active_total,
            "returned": returned_total,
            "lost": lost_total,
            "returnedOnTime": ontime,
            "overdueReturned": overdue_ret,
            "flagViolations": bad_flag,
        }
        checks.add(
            "CON-06",
            "借阅状态守恒：借阅总数=active+returned+lost；returned=按期归还+逾期归还；状态与归还时间一致",
            loan_status_conservation,
            0,
            con6_diff,
            details={"flagViolations": bad_flag, "diff": con6_diff},
        )

        lost_copies = table_status_counts.get("lost", 0)
        lost_balance = lost_available_events + lost_in_loan_events - lost_to_withdrawn
        con7_diff = (
            lost_with_active + lost_loan_copy_bad + lost_event_cascade_bad
            + abs(lost_copies - lost_balance) + abs(lost_total - lost_in_loan_events)
        )
        lost_summary = {
            "lostCopies": lost_copies,
            "lostLoans": lost_total,
            "lostInLoanEvents": lost_in_loan_events,
            "lostAvailableEvents": lost_available_events,
            "lostToWithdrawn": lost_to_withdrawn,
            "lostCopiesWithActiveLoan": lost_with_active,
            "lostLoanCopyNotLostOrWithdrawn": lost_loan_copy_bad,
            "lostCascadeFieldBad": lost_event_cascade_bad,
        }
        checks.add(
            "CON-07",
            "遗失联动：on_loan→lost 同事务关闭 active 借阅（lost 借阅数=级联事件数），遗失册无 active，"
            "遗失册数=遗失事件−遗失后注销",
            lost_summary,
            0,
            con7_diff,
            details=lost_summary,
        )

        overdue_open_readers = len(overdue_open_reader_set)
        con8_diff = (
            abs(overdue_on_loan_join - overdue_open_loans)
            + max(0, overdue_open_loans - on_loan_total)
            + abs(sum_five - copy_total)
        )
        overdue_summary = {
            "snapshotDate": snapshot,
            "cutoffAt": cutoff,
            "overdueOpenLoans": overdue_open_loans,
            "overdueOpenReaders": overdue_open_readers,
            "overdueOpenOnLoanCopies": overdue_on_loan_join,
            "overdueReturnedLoans": overdue_returned,
            "onLoanCopies": on_loan_total,
            "activeLoans": active_total,
            "sumOfFiveStatuses": sum_five,
            "copyTotal": copy_total,
            "note": "逾期仅为 active 借阅的子集，不单独占用库存状态槽位；overdue 借阅仍只计入 on_loan 一次",
        }
        checks.add(
            "CON-08",
            "逾期不重复计库存：overdue_open ⊆ active∩on_loan，五态之和=copy_total（无 overdue 槽位）",
            overdue_summary,
            0,
            con8_diff,
            details=overdue_summary,
        )

        conservation_summary = {
            "copyTotal": copy_total,
            "statusCounts": table_status_counts,
            "replayStatusCounts": replay_status_counts,
            "sumOfStatuses": sum_five,
            "openLoanCount": active_total,
            "onLoanCopyCount": on_loan_total,
            "balanced": con1_diff == 0 and bijection_diff == 0,
            "loanStatus": loan_status_conservation,
            "lost": lost_summary,
            "overdue": overdue_summary,
            "zone": zone_summary,
            "category": category_summary,
            "book": book_summary,
        }

        # ---------------- AGG：派生聚合表与明细重建一致（daily_loan_agg / reader_loan_span） ----------------
        rebuilt_agg: dict[tuple, tuple] = {}
        for row in conn.execute(
            """
            SELECT day, zone_id, category_id, reader_type,
                   SUM(loan_count), SUM(return_count), SUM(on_time_count), SUM(overdue_count)
            FROM (
              SELECT substr(l.loan_at, 1, 10) AS day, c.zone_id AS zone_id,
                     b.category_id AS category_id, r.reader_type AS reader_type,
                     1 AS loan_count, 0 AS return_count, 0 AS on_time_count, 0 AS overdue_count
              FROM loan l JOIN copy c ON c.copy_id = l.copy_id
              JOIN book b ON b.book_id = c.book_id JOIN reader r ON r.reader_id = l.reader_id
              UNION ALL
              SELECT substr(l.returned_at, 1, 10), c.zone_id, b.category_id, r.reader_type,
                     0, 1,
                     CASE WHEN date(l.returned_at, '+08:00') <= l.due_date THEN 1 ELSE 0 END,
                     CASE WHEN date(l.returned_at, '+08:00') > l.due_date THEN 1 ELSE 0 END
              FROM loan l JOIN copy c ON c.copy_id = l.copy_id
              JOIN book b ON b.book_id = c.book_id JOIN reader r ON r.reader_id = l.reader_id
              WHERE l.status = 'returned' AND l.returned_at IS NOT NULL
            )
            GROUP BY 1, 2, 3, 4
            """
        ):
            rebuilt_agg[tuple(row[:4])] = tuple(int(v or 0) for v in row[4:8])
        stored_agg: dict[tuple, tuple] = {}
        for row in conn.execute(
            "SELECT day, zone_id, category_id, reader_type, loan_count, return_count,"
            " on_time_count, overdue_count FROM daily_loan_agg"
        ):
            stored_agg[tuple(row[:4])] = tuple(int(v or 0) for v in row[4:8])
        agg_missing = [k for k in rebuilt_agg if k not in stored_agg]
        agg_extra = [k for k in stored_agg if k not in rebuilt_agg]
        agg_value_mismatch = [
            {
                "key": list(k), "stored": list(stored_agg[k]), "rebuilt": list(rebuilt_agg[k]),
                "diff": [stored_agg[k][i] - rebuilt_agg[k][i] for i in range(4)],
            }
            for k in rebuilt_agg
            if k in stored_agg and stored_agg[k] != rebuilt_agg[k]
        ]
        def _sum_field(data: dict[tuple, tuple], idx: int) -> int:
            return sum(v[idx] for v in data.values())

        agg_totals = {
            "stored": {
                "rows": len(stored_agg),
                "loan_count": _sum_field(stored_agg, 0),
                "return_count": _sum_field(stored_agg, 1),
                "on_time_count": _sum_field(stored_agg, 2),
                "overdue_count": _sum_field(stored_agg, 3),
            },
            "rebuilt": {
                "rows": len(rebuilt_agg),
                "loan_count": _sum_field(rebuilt_agg, 0),
                "return_count": _sum_field(rebuilt_agg, 1),
                "on_time_count": _sum_field(rebuilt_agg, 2),
                "overdue_count": _sum_field(rebuilt_agg, 3),
            },
        }
        agg_total_diff = sum(
            abs(agg_totals["stored"][k] - agg_totals["rebuilt"][k]) for k in agg_totals["stored"]
        )
        agg_diff = len(agg_missing) + len(agg_extra) + len(agg_value_mismatch) + agg_total_diff
        checks.add(
            "AGG-01",
            "daily_loan_agg 与 loan 明细重建逐键逐字段一致（loan_count/return_count/on_time_count/overdue_count）",
            {"storedRows": len(stored_agg), "rebuiltRows": len(rebuilt_agg), "totals": agg_totals,
             "missingKeys": len(agg_missing), "extraKeys": len(agg_extra),
             "valueMismatchKeys": len(agg_value_mismatch), "totalAbsDiff": agg_total_diff},
            0,
            agg_diff,
            details={
                "missingExamples": [list(k) for k in agg_missing[:5]],
                "extraExamples": [list(k) for k in agg_extra[:5]],
                "valueMismatchExamples": agg_value_mismatch[:5],
                "totals": agg_totals,
            },
        )

        rebuilt_span = {
            row[0]: (row[1], row[2])
            for row in conn.execute(
                "SELECT reader_id, MIN(loan_at), MAX(loan_at) FROM loan GROUP BY reader_id"
            )
        }
        stored_span = {
            row[0]: (row[1], row[2])
            for row in conn.execute("SELECT reader_id, first_loan_at, last_loan_at FROM reader_loan_span")
        }
        span_missing = [rid for rid in rebuilt_span if rid not in stored_span]
        span_extra = [rid for rid in stored_span if rid not in rebuilt_span]
        span_mismatch = [
            {"readerId": rid, "stored": list(stored_span[rid]), "rebuilt": list(rebuilt_span[rid])}
            for rid in rebuilt_span
            if rid in stored_span and stored_span[rid] != rebuilt_span[rid]
        ]
        span_diff = len(span_missing) + len(span_extra) + len(span_mismatch)
        checks.add(
            "AGG-02",
            "reader_loan_span 与 loan 按读者 MIN/MAX(loan_at) 一致（触发器维护结果可重建）",
            {"storedRows": len(stored_span), "rebuiltRows": len(rebuilt_span),
             "missing": len(span_missing), "extra": len(span_extra), "mismatch": len(span_mismatch)},
            0,
            span_diff,
            details={
                "missingExamples": span_missing[:5],
                "extraExamples": span_extra[:5],
                "mismatchExamples": span_mismatch[:5],
            },
        )
        derived_aggregates = {
            "dailyLoanAgg": {
                "storedRows": len(stored_agg), "rebuiltRows": len(rebuilt_agg), "totals": agg_totals,
                "diff": agg_diff,
            },
            "readerLoanSpan": {
                "storedRows": len(stored_span), "rebuiltRows": len(rebuilt_span), "diff": span_diff,
            },
        }

        # ---------------- REC：同库对账（直接 SQL vs backend.library.StatsService） ----------------
        reconciliation: dict = {"queries": [], "mismatchCount": 0, "comparisons": 0, "skipped": None}
        backend_library = None
        try:
            from backend import library as backend_library  # type: ignore
        except Exception as exc:  # noqa: BLE001
            reconciliation["skipped"] = f"backend.library 不可导入：{type(exc).__name__}: {exc}"

        if backend_library is not None and cutoff != backend_library.AS_OF:
            reconciliation["skipped"] = (
                f"数据集 cutoffAt={cutoff} 与 backend.library.AS_OF={common.DEFAULT_CUTOFF_AT} 不一致，"
                "跳过后端同库对账（试运行原型后端绑定候选截止时刻）"
            )
            backend_library = None

        if backend_library is None:
            if reconcile_backend:
                checks.skip(
                    "REC-01", "同库对账：直接 SQL 复算 vs backend.library.StatsService",
                    reconciliation["skipped"],
                )
                checks.skip("REC-02", "后端口径守恒 conservation()", reconciliation["skipped"])
        elif reconcile_backend:
            end_default = common.end_date_for_snapshot(snapshot)
            month_start = f"{snapshot[:8]}01"
            probe_queries = [
                {"name": f"{snapshot[:7]} 月窗口", "startDate": month_start, "endDate": end_default},
                {"name": f"{snapshot[:7]} 月窗口 + 阅览区 Z01", "startDate": month_start,
                 "endDate": end_default, "zoneId": "Z01"},
                {"name": f"空筛选（Z04 + C01 + student，{snapshot[:7]}）", "startDate": month_start,
                 "endDate": end_default, "zoneId": "Z04", "categoryId": "C01", "readerType": "student"},
            ]
            bconn = backend_library.connect(db_path)
            try:
                svc = backend_library.StatsService(bconn)
                for q in probe_queries:
                    direct = direct_sql_metrics(conn, q, snapshot, cutoff)
                    sf = backend_library.parse_stats_filter(
                        q.get("startDate"), q.get("endDate"), q.get("zoneId"),
                        q.get("categoryId"), q.get("readerType"),
                    )
                    drill = backend_library.parse_drill_filter()
                    comparisons = []
                    mismatches = []

                    def cmp_scalar(metric_id: str) -> None:
                        dval = direct[metric_id]
                        # 直接用统计模块各指标的计算方法（与卡片/健康端点共用同一实现），
                        # 避免复合端点对不适用参数返回 FILTER_NOT_APPLICABLE（契约 filterModel）。
                        cval = svc.metric_value(metric_id, sf)
                        same = dval == cval
                        comparisons.append(
                            {"metricId": metric_id, "directSql": dval, "backend": cval, "match": same}
                        )
                        if not same:
                            mismatches.append({"metricId": metric_id, "directSql": dval, "backend": cval})

                    for mid in (
                        "copy_total", "on_loan_copy_count", "open_loan_count", "loan_out_count",
                        "return_count", "returned_on_time_count", "overdue_returned_count",
                        "overdue_open_loan_count", "overdue_open_reader_count", "active_reader_count",
                        "damaged_event_count", "lost_event_count",
                    ):
                        cmp_scalar(mid)
                    status_backend = svc.copy_status_counts(sf)
                    status_match = direct["copy_status_count"] == status_backend
                    comparisons.append(
                        {"metricId": "copy_status_count", "directSql": direct["copy_status_count"],
                         "backend": status_backend, "match": status_match}
                    )
                    if not status_match:
                        mismatches.append(
                            {"metricId": "copy_status_count", "directSql": direct["copy_status_count"],
                             "backend": status_backend}
                        )
                    for mid in ("on_loan_rate", "overdue_open_rate", "return_on_time_rate",
                                "loans_per_active_reader"):
                        dval = direct[mid]
                        ratio_backend = svc.ratio(mid, sf)
                        bval = {
                            "value": ratio_backend["value"],
                            "numerator": ratio_backend["numerator"],
                            "denominator": ratio_backend["denominator"],
                        }
                        same = dval == bval
                        comparisons.append(
                            {"metricId": mid, "directSql": dval, "backend": bval, "match": same}
                        )
                        if not same:
                            mismatches.append({"metricId": mid, "directSql": dval, "backend": bval})
                    for mid in ("loan_out_count", "overdue_open_loan_count", "return_count"):
                        page = svc.detail(mid, sf, drill, 1, 5)
                        ddet = direct["_detail"][mid]
                        backend_ids = [item["loanId"] for item in page["items"]]
                        ids_match = backend_ids == ddet["firstLoanIds"]
                        total_match = page["total"] == ddet["total"] == direct[mid]
                        same = bool(total_match and ids_match)
                        comparisons.append(
                            {
                                "metricId": f"detail:{mid}",
                                "directSql": {"total": ddet["total"], "firstLoanIds": ddet["firstLoanIds"]},
                                "backend": {"total": page["total"], "firstLoanIds": backend_ids},
                                "match": same,
                            }
                        )
                        if not same:
                            mismatches.append(
                                {"metricId": f"detail:{mid}", "directSql": ddet,
                                 "backend": {"total": page["total"], "firstLoanIds": backend_ids}}
                            )
                    reconciliation["comparisons"] += len(comparisons)
                    reconciliation["mismatchCount"] += len(mismatches)
                    reconciliation["queries"].append(
                        {
                            "name": q["name"],
                            "query": q,
                            "comparisonCount": len(comparisons),
                            "mismatchCount": len(mismatches),
                            "mismatches": mismatches,
                            "comparisons": comparisons,
                        }
                    )
                backend_cons = svc.conservation()
                expected_cons = {
                    "copyTotal": conservation_summary["copyTotal"],
                    "sumOfStatuses": conservation_summary["sumOfStatuses"],
                    "openLoanCount": conservation_summary["openLoanCount"],
                    "onLoanCopyCount": conservation_summary["onLoanCopyCount"],
                    "balanced": True,
                }
                cons_match = all(backend_cons.get(k) == v for k, v in expected_cons.items())
                reconciliation["backendConservation"] = backend_cons
                checks.add(
                    "REC-02",
                    "后端口径守恒 conservation()（记分卡与直接 SQL 同值且 balanced=true）",
                    backend_cons,
                    expected_cons,
                    0 if cons_match else 1,
                    passed=cons_match,
                )
            finally:
                bconn.close()

            checks.add(
                "REC-01",
                "同库对账：逐项比较直接 SQL 复算与 backend.library.StatsService"
                "（三组查询的全部卡片指标、比率分子分母、明细 total 与首页 loanId）",
                {"comparisons": reconciliation["comparisons"], "mismatches": reconciliation["mismatchCount"]},
                0,
                reconciliation["mismatchCount"],
                details={
                    "queries": [
                        {"name": q["name"], "comparisonCount": q["comparisonCount"],
                         "mismatchCount": q["mismatchCount"], "mismatches": q["mismatches"]}
                        for q in reconciliation["queries"]
                    ]
                },
            )

        failed = [item for item in checks.items if not item["passed"]]
        result = {
            "dbPath": str(db_path.resolve()),
            "snapshotDate": snapshot,
            "cutoffAt": cutoff,
            "windowStart": window_start,
            "meta": meta,
            "ok": len(failed) == 0,
            "summary": {
                "total": len(checks.items),
                "passed": len(checks.items) - len(failed),
                "failed": len(failed),
                "failedRuleIds": [item["ruleId"] for item in failed],
                "skipped": [item["ruleId"] for item in checks.items if item.get("skipped")],
            },
            "counts": counts,
            "checks": checks.items,
            "conservation": conservation_summary,
            "derivedAggregates": derived_aggregates,
            "reconciliation": reconciliation,
            "metricsSnapshot": {
                "loanOutCountFull": total_loan_rows,
                "earlyMorningReturns": early_morning_returns,
                "minReturnTime": min_return_time,
                "returnedOnTime": ontime,
                "overdueReturned": overdue_ret,
                "overdueReturnedWithinCutoff": overdue_returned,
                "overdueOpenLoans": overdue_open_loans,
                "overdueOpenReaders": overdue_open_readers,
                "overdueOpenOnLoanCopies": overdue_on_loan_join,
                "overdueOpenDueOnSnapshot": sum(
                    1 for loan in loan_rows
                    if loan[7] == "active" and loan[5] == snapshot and loan[4] <= cutoff
                ),
                "activeLoans": active_total,
                "onLoanCopies": on_loan_total,
                "lostLoans": lost_total,
                "lostCopies": lost_copies,
                "damagedCopies": table_status_counts.get("damaged", 0),
                "withdrawnCopies": table_status_counts.get("withdrawn", 0),
                "availableCopies": table_status_counts.get("available", 0),
                "restrictedReaders": len(restricted_ids),
                "statusCounts": table_status_counts,
            },
        }
        return result
    finally:
        conn.close()


def _status_other(conn: sqlite3.Connection) -> list[tuple[str, int]]:
    """copy.status 中不属于五态枚举的值（DOM-01 失败时用于计入 sum_statuses）。"""
    rows = conn.execute(
        "SELECT status, COUNT(*) FROM copy WHERE status IS NULL OR status NOT IN "
        "('available','on_loan','lost','damaged','withdrawn') GROUP BY status"
    ).fetchall()
    return [(str(r[0]), int(r[1])) for r in rows]


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="试运行数据不变量检查")
    parser.add_argument("--db", required=True, help="SQLite 数据库路径")
    parser.add_argument("--expect-formal", action="store_true", help="按正式规模与 36 个月窗口校验行数")
    parser.add_argument("--no-backend-reconcile", action="store_true", help="跳过后端 StatsService 同库对账")
    parser.add_argument("--json-out", default=None, help="可选：完整 JSON 输出路径")
    args = parser.parse_args(argv)
    try:
        result = run_invariant_checks(
            args.db,
            expect_formal=args.expect_formal,
            reconcile_backend=not args.no_backend_reconcile,
        )
    except Exception as exc:  # noqa: BLE001
        print(json.dumps({"ok": False, "error": f"{type(exc).__name__}: {exc}"}, ensure_ascii=True))
        return 2
    if args.json_out:
        common.json_dump_atomic(args.json_out, result)
    print(json.dumps(result, ensure_ascii=True, sort_keys=True))
    return 0 if result["ok"] else 1


if __name__ == "__main__":
    sys.exit(main())
