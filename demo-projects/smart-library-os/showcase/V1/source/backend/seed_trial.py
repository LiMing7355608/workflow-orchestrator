"""试运行控制夹具装载器（backend/seed_trial.py）。

用法（仓库根目录）::

    python -m backend.seed_trial --output <试运行数据库路径>

- 数据源：``contracts/trial/metrics.yaml`` 的 ``controlDataset``（A-02：唯一数据源，
  任何实现不得另行手写替代）。本脚本只对夹具未给出的描述性字段（ISBN、书名、
  读者证号、条码）做确定性合成，不改动任何业务数值。
- 册件状态由借还事件回放推导（I-R3-2：禁止直写库存或状态字段），并与夹具中
  声明的 ``copy.status`` 一致性校验；
- 夹具未包含受限读者（controlExpected 的读者计数为 3 人），受限读者由
  ``PUT /readers/{id}/restriction`` 在运行期产生；如需演示可用
  ``--with-restricted-reader`` 追加一名夹具外受限读者（会改变 reader_type_count
  口径，不得用于契约复算 V-03）；
- 已存在的输出文件不会被覆盖，除非显式提供 ``--force``。
"""

from __future__ import annotations

import argparse
import json
import sys
from datetime import datetime, timedelta
from pathlib import Path

import yaml

from backend import library
from backend.library import connect, init_db

METRICS_PATH = Path(__file__).resolve().parents[1] / "contracts" / "trial" / "metrics.yaml"


def _load_control_dataset(path: Path = METRICS_PATH) -> dict:
    data = yaml.safe_load(path.read_text(encoding="utf-8"))
    return data["controlDataset"]


def _synthetic_book_fields(book_id: str) -> dict:
    return {
        "isbn": f"9787{int(book_id[1:]):09d}",
        "title": f"模拟书目 {book_id}",
        "author": "模拟作者",
        "publishYear": 2019,
    }


def _synthetic_reader_fields(reader_id: str) -> dict:
    return {
        "cardNo": f"6200{int(reader_id[1:]):08d}",
        "displayName": f"模拟读者 {reader_id}",
    }


def _synthetic_copy_fields(copy_id: str) -> dict:
    return {"barcode": f"310{int(copy_id[1:]):010d}"}


def _replay_copy_status(loans: list[dict], registered_at: str) -> tuple[str, str, list[dict]]:
    """以借还事件回放推导每册当前状态（I-R3-2），返回 (最终状态, 最后状态时间, 状态流水)。"""
    events: list[dict] = []
    current = "available"
    last_at = registered_at
    for loan in sorted(loans, key=lambda item: item["loanAt"]):
        events.append({
            "copyId": loan["copyId"],
            "fromStatus": current,
            "toStatus": "on_loan",
            "businessAt": loan["loanAt"],
            "cascadedLoanId": loan["loanId"],
            "cascadedLoanStatus": "active",
            "reason": None,
        })
        current = "on_loan"
        last_at = loan["loanAt"]
        if loan.get("returnedAt"):
            events.append({
                "copyId": loan["copyId"],
                "fromStatus": "on_loan",
                "toStatus": "available",
                "businessAt": loan["returnedAt"],
                "cascadedLoanId": loan["loanId"],
                "cascadedLoanStatus": "returned",
                "reason": None,
            })
            current = "available"
            last_at = loan["returnedAt"]
    return current, last_at, events


def seed_database(db_path: str | Path, *, control_dataset: dict | None = None,
                  with_restricted_reader: bool = False) -> dict:
    """在指定路径创建试运行库并装载控制夹具。返回装载摘要。"""
    fixture = control_dataset or _load_control_dataset()
    path = Path(db_path)
    if path.exists():
        raise FileExistsError(f"目标库已存在，不会覆盖：{path}（如需重建请先删除）")
    init_db(path)
    conn = connect(path)
    try:
        # 维度与书目 -------------------------------------------------------
        conn.executemany("INSERT INTO zone (zone_id, name) VALUES (?, ?)",
                         [(z["zoneId"], z["name"]) for z in fixture["zones"]])
        conn.executemany("INSERT INTO category (category_id, name, parent_id) VALUES (?, ?, NULL)",
                         [(c["categoryId"], c["name"]) for c in fixture["categories"]])

        book_ids = sorted({b["bookId"] for b in fixture["books"]})
        book_category = {b["bookId"]: b["categoryId"] for b in fixture["books"]}
        for book_id in book_ids:
            fields = _synthetic_book_fields(book_id)
            conn.execute(
                "INSERT INTO book (book_id, isbn, title, author, category_id, publish_year, created_at)"
                " VALUES (?, ?, ?, ?, ?, ?, ?)",
                (book_id, fields["isbn"], fields["title"], fields["author"],
                 book_category[book_id], fields["publishYear"], library.AS_OF))

        reader_ids = [r["readerId"] for r in fixture["readers"]]
        reader_row = {r["readerId"]: r for r in fixture["readers"]}
        for reader_id in reader_ids:
            spec = reader_row[reader_id]
            fields = _synthetic_reader_fields(reader_id)
            conn.execute(
                "INSERT INTO reader (reader_id, card_no, display_name, reader_type, loan_limit,"
                " restricted, restricted_reason, registered_at) VALUES (?, ?, ?, ?, ?, 0, NULL, ?)",
                (reader_id, fields["cardNo"], fields["displayName"], spec["readerType"],
                 spec["loanLimit"], spec["registeredAt"]))

        copy_ids = [c["copyId"] for c in fixture["copies"]]
        copy_row = {c["copyId"]: c for c in fixture["copies"]}
        for copy_id in copy_ids:
            spec = copy_row[copy_id]
            fields = _synthetic_copy_fields(copy_id)
            conn.execute(
                "INSERT INTO copy (copy_id, book_id, barcode, zone_id, status, status_updated_at,"
                " registered_at) VALUES (?, ?, ?, ?, 'available', ?, ?)",
                (copy_id, spec["bookId"], fields["barcode"], spec["zoneId"],
                 spec["registeredAt"], spec["registeredAt"]))

        # 借阅（含 dueDate 与夹具一致性校验） --------------------------------
        loans = fixture["loans"]
        copy_book = {c["copyId"]: c["bookId"] for c in fixture["copies"]}
        for loan in loans:
            loan_at = loan["loanAt"]
            expected_due = (datetime.fromisoformat(loan_at).date()
                            + timedelta(days=library.LOAN_PERIOD_DAYS)).isoformat()
            if loan["dueDate"] != expected_due:
                raise ValueError(
                    f"{loan['loanId']} 的 dueDate {loan['dueDate']} 与借期规则（+{library.LOAN_PERIOD_DAYS} 天）不一致")
            conn.execute(
                "INSERT INTO loan (loan_id, reader_id, copy_id, book_id, loan_at, due_date,"
                " returned_at, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                (loan["loanId"], loan["readerId"], loan["copyId"], copy_book[loan["copyId"]],
                 loan_at, loan["dueDate"], loan.get("returnedAt"), loan["status"]))

        # 事件回放推导册件状态，与夹具声明一致性校验 -------------------------
        loans_by_copy: dict[str, list[dict]] = {}
        for loan in loans:
            loans_by_copy.setdefault(loan["copyId"], []).append(loan)
        all_events: list[dict] = []
        for copy_id in copy_ids:
            registered_at = copy_row[copy_id]["registeredAt"]
            replayed_status, last_at, events = _replay_copy_status(
                loans_by_copy.get(copy_id, []), registered_at)
            declared = copy_row[copy_id]["status"]
            if replayed_status != declared:
                raise ValueError(
                    f"夹具状态不一致：{copy_id} 声明 {declared}，事件回放为 {replayed_status}")
            all_events.extend(events)
            conn.execute("UPDATE copy SET status = ?, status_updated_at = ? WHERE copy_id = ?",
                         (replayed_status, last_at, copy_id))
        # A-06：借出不得早于册件登记或读者注册
        for loan in loans:
            if loan["loanAt"] < copy_row[loan["copyId"]]["registeredAt"]:
                raise ValueError(f"{loan['loanId']} 早于册件登记时间")
            if loan["loanAt"] < reader_row[loan["readerId"]]["registeredAt"]:
                raise ValueError(f"{loan['loanId']} 早于读者注册时间")

        all_events.sort(key=lambda e: (e["businessAt"], e["copyId"], e["toStatus"]))
        for index, event in enumerate(all_events, start=1):
            conn.execute(
                "INSERT INTO copy_status_history (event_id, copy_id, from_status, to_status,"
                " business_at, cascaded_loan_id, cascaded_loan_status, reason)"
                " VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                (f"H{index:04d}", event["copyId"], event["fromStatus"], event["toStatus"],
                 event["businessAt"], event["cascadedLoanId"], event["cascadedLoanStatus"],
                 event["reason"]))

        # 按日聚合（可按明细重建；与 API 写路径同一口径）
        conn.execute(
            "INSERT INTO daily_loan_agg (day, zone_id, category_id, reader_type,"
            " loan_count, return_count, on_time_count, overdue_count)"
            " SELECT substr(l.loan_at, 1, 10), c.zone_id, b.category_id, r.reader_type,"
            " COUNT(*), 0, 0, 0"
            " FROM loan l JOIN copy c ON c.copy_id = l.copy_id"
            " JOIN book b ON b.book_id = c.book_id JOIN reader r ON r.reader_id = l.reader_id"
            " GROUP BY 1, 2, 3, 4")
        conn.execute(
            "INSERT INTO daily_loan_agg (day, zone_id, category_id, reader_type,"
            " loan_count, return_count, on_time_count, overdue_count)"
            " SELECT substr(l.returned_at, 1, 10), c.zone_id, b.category_id, r.reader_type,"
            " 0, COUNT(*), SUM(CASE WHEN date(l.returned_at) <= l.due_date THEN 1 ELSE 0 END),"
            " SUM(CASE WHEN date(l.returned_at) > l.due_date THEN 1 ELSE 0 END)"
            " FROM loan l JOIN copy c ON c.copy_id = l.copy_id"
            " JOIN book b ON b.book_id = c.book_id JOIN reader r ON r.reader_id = l.reader_id"
            " WHERE l.returned_at IS NOT NULL"
            " GROUP BY 1, 2, 3, 4"
            " ON CONFLICT(day, zone_id, category_id, reader_type) DO UPDATE SET"
            " return_count = return_count + excluded.return_count,"
            " on_time_count = on_time_count + excluded.on_time_count,"
            " overdue_count = overdue_count + excluded.overdue_count")

        conn.execute("ANALYZE")  # 正式规模下让查询计划器选择覆盖索引（压测实测必要）

        # 数据集清单（meta/dataset 使用） ------------------------------------
        meta_rows = {
            "datasetId": fixture["id"],
            "dataLabel": library.DATA_LABEL,
            "seed": str(library.SEED),
            "generatorVersion": library.GENERATOR_VERSION,
            "snapshotDate": library.SNAPSHOT_DATE,
            "cutoffAt": library.CUTOFF_AT,
            "timezone": library.TIMEZONE_NAME,
            "scale": fixture["scale"],
        }
        conn.executemany("INSERT INTO dataset_meta (key, value) VALUES (?, ?)",
                         list(meta_rows.items()))

        # 可选：夹具外演示受限读者（不属于控制夹具口径） ---------------------
        if with_restricted_reader:
            conn.execute(
                "INSERT INTO reader (reader_id, card_no, display_name, reader_type, loan_limit,"
                " restricted, restricted_reason, registered_at)"
                " VALUES ('R90', 'CARD-R90', '模拟受限读者', 'public', 0, 1, ?, ?)",
                ("演示用受限读者；启用后 reader_type_count 偏离控制夹具期望值",
                 "2026-01-05T09:00:00+08:00"))

        # 装载自检：规模、守恒与双向一一对应 ---------------------------------
        counts = {t: conn.execute(f"SELECT COUNT(*) AS n FROM {t}").fetchone()["n"]
                  for t in ("book", "copy", "reader", "loan", "copy_status_history")}
        expected_counts = {"book": len(book_ids), "copy": len(copy_ids),
                           "reader": len(reader_ids), "loan": len(loans)}
        for table, expected in expected_counts.items():
            if counts[table] != expected:
                raise ValueError(f"{table} 行数 {counts[table]} 与夹具期望 {expected} 不一致")
        conservation = library.StatsService(conn).conservation()
        if not conservation["balanced"]:
            raise ValueError(f"装载后守恒校验未通过：{conservation}")
        conn.execute("INSERT INTO dataset_meta (key, value) VALUES ('loadCheck', ?)",
                     (json.dumps({"counts": counts, "conservation": conservation},
                                 ensure_ascii=False, sort_keys=True),))
        conn.commit()
        summary = {"output": str(path), "counts": counts, "conservation": conservation,
                   "withRestrictedReader": with_restricted_reader}
        return summary
    finally:
        conn.close()


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="装载试运行控制夹具（controlDataset）")
    parser.add_argument("--output", required=True, help="试运行数据库路径（SQLite 单文件）")
    parser.add_argument("--force", action="store_true",
                        help="（保留参数）目标文件存在时报错；脚本不覆盖已存在数据库")
    parser.add_argument("--with-restricted-reader", action="store_true",
                        help="追加夹具外演示受限读者（会偏离控制夹具期望值，勿用于 V-03）")
    args = parser.parse_args(argv)
    output = Path(args.output)
    if output.exists() and not args.force:
        print(json.dumps({"error": "目标库已存在，脚本不会覆盖已存在的数据库", "output": str(output)},
                         ensure_ascii=False))
        return 2
    if output.exists() and args.force:
        print(json.dumps({"error": "--force 也不覆盖已存在数据库；请先删除文件后再装载", "output": str(output)},
                         ensure_ascii=False))
        return 2
    summary = seed_database(output, with_restricted_reader=args.with_restricted_reader)
    print(json.dumps(summary, ensure_ascii=False, sort_keys=True))
    return 0


if __name__ == "__main__":
    sys.exit(main())
