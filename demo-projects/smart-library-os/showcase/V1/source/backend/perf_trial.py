"""正式规模性能夹具生成与压测（backend/perf_trial.py）。

用途（审查返工项 3）：在计划书正式规模（10000 书目 / 50000 馆藏册 / 20000 读者 /
300000 借阅，36 个月窗口 2023-12-01 至 2026-11-30，固定种子 20261228）上验证
汇总筛选 p95≤500 ms、明细分页 p95≤300 ms（G-7 / I-R2-3）。

用法（仓库根目录）::

    python -m backend.perf_trial generate --output <正式库路径> [--seed 20261228]
    python -m backend.perf_trial benchmark --db <正式库路径> [--report backend/perf_trial.json]

压测协议（计划书 T8 / run-protocol §6 V-10）：
- 预热 2 轮 + 正式 3 轮，每组每轮 100 次请求；
- p95 按正式样本升序最近秩计算，记录全部原始样本；
- 结论为开发机参考值（A-16），不代表参考机正式验收。

时间口径与业务约束与控制夹具一致：业务时间带 +08:00、不越过截止时刻、
同册任一时刻至多一笔 active 借阅、读者并发借阅不超上限、事件按册有序
（台账可回放，写路径与守恒校验口径一致）。
"""

from __future__ import annotations

import argparse
import json
import math
import random
import statistics
import sys
import time
from datetime import date, datetime, timedelta
from pathlib import Path

from backend import library
from backend.devserver import start_trial_server

REPO_ROOT = Path(__file__).resolve().parents[1]
FORMAL_SEED = 20261228
FORMAL_COUNTS = {"book": 10000, "copy": 50000, "reader": 20000, "loan": 300000}
WINDOW_START = date(2023, 12, 1)
WINDOW_END = date(2026, 11, 30)          # 含（快照日）
ZONE_COUNT = 5
CATEGORY_COUNT = 20
DATASET_ID = "trial-formal-perf-v1"


def _iso(dt: datetime) -> str:
    return dt.strftime("%Y-%m-%dT%H:%M:%S+08:00")


def _cutoff_naive() -> datetime:
    """截止时刻的本地（+08:00）无时区形式，用于生成器内的比较。"""
    return datetime.fromisoformat(library.CUTOFF_AT).replace(tzinfo=None)


CUTOFF = _cutoff_naive()


def generate_formal(db_path: str | Path, *, seed: int = FORMAL_SEED,
                    counts: dict | None = None) -> dict:
    """在干净路径生成正式规模库；已存在路径不会被覆盖。"""
    path = Path(db_path)
    if path.exists():
        raise FileExistsError(f"目标库已存在，不会覆盖：{path}")
    counts = {**FORMAL_COUNTS, **(counts or {})}
    rng = random.Random(seed)
    started = time.perf_counter()

    library.init_db(path)
    conn = library.connect(path)
    try:
        conn.execute("BEGIN IMMEDIATE")

        zones = [(f"Z{i:02d}", f"阅览区 {i}") for i in range(1, ZONE_COUNT + 1)]
        categories = [(f"C{i:02d}", f"分类 {i}") for i in range(1, CATEGORY_COUNT + 1)]
        conn.executemany("INSERT INTO zone (zone_id, name) VALUES (?, ?)", zones)
        conn.executemany("INSERT INTO category (category_id, name, parent_id) VALUES (?, ?, NULL)",
                         categories)

        # 书目/馆藏册/读者：登记时间在 36 个月窗口之前（保证窗口内全部可用）
        pre_start = WINDOW_START - timedelta(days=30)
        pre_end = WINDOW_START - timedelta(days=1)

        def pre_random_dt(hour: int) -> datetime:
            return datetime.fromordinal(rng.randint(pre_start.toordinal(),
                                                    pre_end.toordinal())).replace(
                hour=hour, minute=0, second=0)

        book_rows = []
        for i in range(1, counts["book"] + 1):
            book_rows.append((f"B{i:05d}", f"9787{i:09d}", f"模拟书目 {i}", "模拟作者",
                              rng.choice(categories)[0], rng.randint(1950, 2026),
                              _iso(pre_random_dt(9))))
        conn.executemany(
            "INSERT INTO book (book_id, isbn, title, author, category_id, publish_year, created_at)"
            " VALUES (?, ?, ?, ?, ?, ?, ?)", book_rows)

        copy_rows = []
        for i in range(1, counts["copy"] + 1):
            book_id = f"B{((i - 1) % counts['book']) + 1:05d}"
            reg = pre_random_dt(10)
            copy_rows.append((f"K{i:05d}", book_id, f"9{i:012d}", rng.choice(zones)[0],
                              "available", _iso(reg), _iso(reg)))
        conn.executemany(
            "INSERT INTO copy (copy_id, book_id, barcode, zone_id, status, status_updated_at,"
            " registered_at) VALUES (?, ?, ?, ?, ?, ?, ?)", copy_rows)

        reader_rows = []
        reader_limits = []
        for i in range(1, counts["reader"] + 1):
            u = rng.random()
            reader_type = "student" if u < 0.60 else ("staff" if u < 0.85 else "public")
            limit = rng.choice([3, 5, 5, 5, 5, 10])
            reader_limits.append(limit)
            reader_rows.append((f"R{i:05d}", f"7{i:011d}", f"模拟读者 {i}", reader_type,
                                limit, _iso(pre_random_dt(11))))
        conn.executemany(
            "INSERT INTO reader (reader_id, card_no, display_name, reader_type, loan_limit, restricted,"
            " restricted_reason, registered_at) VALUES (?, ?, ?, ?, ?, 0, NULL, ?)", reader_rows)

        # 36 个月借阅：学期/假期潮汐；按月推进
        months: list[tuple[int, int]] = []
        y, m = WINDOW_START.year, WINDOW_START.month
        while (y, m) <= (WINDOW_END.year, WINDOW_END.month):
            months.append((y, m))
            m += 1
            if m > 12:
                y, m = y + 1, 1
        weights = [1.3 if mm in (3, 4, 5, 6, 9, 10, 11, 12)
                   else (0.6 if mm in (1, 2, 7, 8) else 1.0) for _, mm in months]
        total_w = sum(weights)
        month_counts = [int(round(counts["loan"] * w / total_w)) for w in weights]
        month_counts[-1] += counts["loan"] - sum(month_counts)

        # 可用池：pool_now 为本月可借册件（其上一笔事件时间 < 本月起）；
        # 本月内归还的册件进入下月池，保证事件按册严格有序（台账可回放）。
        pool_now = list(range(1, counts["copy"] + 1))
        rng.shuffle(pool_now)
        future_pools: dict[int, list[int]] = {}
        reader_remaining = list(reader_limits)
        reader_pool = list(range(1, counts["reader"] + 1))  # 有剩余额度的读者
        reader_pool_pos = {r: i for i, r in enumerate(reader_pool)}

        loan_rows: list[tuple] = []
        event_rows: list[tuple] = []
        loan_seq = 0
        lost_count = damaged_count = active_count = 0
        for month_index, ((year, month), n_loans) in enumerate(zip(months, month_counts)):
            # 回收：上月底前归还的册件本月可借
            pool_now.extend(future_pools.pop(month_index, []))
            month_lo = date(year, month, 1)
            month_hi = date(year + (month // 12), (month % 12) + 1, 1)
            for _ in range(n_loans):
                if not pool_now:
                    raise ValueError(f"可用馆藏池在第 {month_index} 月耗尽")
                loan_seq += 1
                loan_at = datetime(year, month, rng.randint(1, 28), rng.randint(8, 21),
                                   rng.randint(0, 59), rng.randint(0, 59))
                if loan_at > CUTOFF:
                    loan_at = CUTOFF
                # 选册（swap-pop）
                pick = len(pool_now) - 1
                j = rng.randint(0, pick)
                copy_idx = pool_now[j]
                pool_now[j] = pool_now[pick]
                pool_now.pop()
                copy_id = f"K{copy_idx:05d}"
                # 选读者：有剩余额度（swap-pop；归还/遗失时回收额度）
                rj = rng.randint(0, len(reader_pool) - 1) if reader_pool else -1
                if rj < 0:
                    raise ValueError("读者额度池耗尽")
                r_idx = reader_pool[rj]
                reader_remaining[r_idx - 1] -= 1
                if reader_remaining[r_idx - 1] <= 0:
                    reader_pool[rj] = reader_pool[-1]
                    reader_pool.pop()
                    reader_pool_pos[r_idx] = -1
                reader_id = f"R{r_idx:05d}"
                due = (loan_at + timedelta(days=library.LOAN_PERIOD_DAYS)).date()
                u = rng.random()
                if u < 0.965:
                    candidate = loan_at + timedelta(days=rng.randint(1, 40),
                                                    hours=rng.randint(0, 10))
                    # 归还日钳制在本月内：保证「下一月才回池」的册件其末事件时间
                    # 严格早于下一月任何借出时间（台账按册有序，守恒成立）
                    month_last = datetime(year, month, 28 if month == 2 else
                                          (30 if month in (4, 6, 9, 11) else 31), 23, 59, 59)
                    if candidate >= datetime.combine(month_hi, datetime.min.time()):
                        candidate = month_last
                    if candidate <= CUTOFF and candidate > loan_at:
                        returned_at, status = candidate, "returned"
                    else:  # 窗口末尾来不及归还 → active
                        returned_at, status = None, "active"
                        active_count += 1
                elif u < 0.9725:
                    returned_at, status = None, "lost"
                    lost_count += 1
                else:
                    returned_at, status = None, "active"
                    active_count += 1
                loan_rows.append((f"L{loan_seq:06d}", reader_id, copy_id,
                                  f"B{((copy_idx - 1) % counts['book']) + 1:05d}",
                                  _iso(loan_at), due.isoformat(),
                                  _iso(returned_at) if returned_at else None, status))
                # 事件：借出（active 借阅）
                event_rows.append((copy_id, "available", "on_loan", _iso(loan_at),
                                   f"L{loan_seq:06d}", "active", None))
                if status == "returned":
                    event_rows.append((copy_id, "on_loan", "available", _iso(returned_at),
                                       f"L{loan_seq:06d}", "returned", None))
                    # 册件下月回池；读者额度回收
                    future_pools.setdefault(month_index + 1, []).append(copy_idx)
                    if reader_pool_pos.get(r_idx, -1) < 0:
                        reader_pool_pos[r_idx] = len(reader_pool)
                        reader_pool.append(r_idx)
                    reader_remaining[r_idx - 1] += 1
                elif status == "lost":
                    event_rows.append((copy_id, "on_loan", "lost", _iso(loan_at),
                                       f"L{loan_seq:06d}", "lost", None))
                    # 册件遗失退出流通；读者额度回收
                    if reader_pool_pos.get(r_idx, -1) < 0:
                        reader_pool_pos[r_idx] = len(reader_pool)
                        reader_pool.append(r_idx)
                    reader_remaining[r_idx - 1] += 1
                else:
                    # active 册件保持 on_loan；额度在窗口内不回收
                    pass

        # 损坏登记：从月末在馆册件中抽取少量（事件保持有序）
        damaged_targets = rng.sample(pool_now, k=min(len(pool_now), counts["copy"] // 100))
        for k, copy_idx in enumerate(damaged_targets):
            copy_id = f"K{copy_idx:05d}"
            when = datetime(2026, 11, 20 + (k % 8), 10, 0, 0)
            event_rows.append((copy_id, "available", "damaged", _iso(when), None, None,
                               "模拟损坏"))
            damaged_count += 1
            pool_now.remove(copy_idx)

        conn.executemany(
            "INSERT INTO loan (loan_id, reader_id, copy_id, book_id, loan_at, due_date,"
            " returned_at, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?)", loan_rows)

        # 事件按 (copy_id, business_at) 排序写入，保证台账按册有序可回放
        event_rows.sort(key=lambda e: (e[0], e[3]))
        numbered = []
        for i, (copy_id, from_status, to_status, business_at, cascaded_id,
                cascaded_status, reason) in enumerate(event_rows, start=1):
            numbered.append((f"H{i:06d}", copy_id, from_status, to_status, business_at,
                             cascaded_id, cascaded_status, reason))
        conn.executemany(
            "INSERT INTO copy_status_history (event_id, copy_id, from_status, to_status,"
            " business_at, cascaded_loan_id, cascaded_loan_status, reason)"
            " VALUES (?, ?, ?, ?, ?, ?, ?, ?)", numbered)

        # 册件状态按台账回放落库（事件回放推导，禁止直写库存）；
        # 单次遍历得到每册末事件状态与时间（O(n)，避免逐册重排序）
        replay_status: dict[str, str] = {}
        replay_last_at: dict[str, str] = {}
        for copy_id, _from, to_status, business_at, *_ in sorted(event_rows,
                                                                 key=lambda e: (e[0], e[3])):
            replay_status[copy_id] = to_status
            replay_last_at[copy_id] = business_at
        updates = []
        for i in range(1, counts["copy"] + 1):
            copy_id = f"K{i:05d}"
            status = replay_status.get(copy_id, "available")
            last_at = replay_last_at.get(copy_id, copy_rows[i - 1][5])
            updates.append((status, last_at, copy_id))
        conn.executemany("UPDATE copy SET status = ?, status_updated_at = ? WHERE copy_id = ?",
                         updates)

        # 按日聚合 + ANALYZE（正式规模下让查询计划器选择覆盖索引，压测实测必要）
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
        conn.execute("ANALYZE")

        meta_rows = {
            "datasetId": DATASET_ID,
            "dataLabel": library.DATA_LABEL,
            "seed": str(seed),
            "generatorVersion": "perf-0.1.0-trial",
            "snapshotDate": library.SNAPSHOT_DATE,
            "cutoffAt": library.CUTOFF_AT,
            "timezone": library.TIMEZONE_NAME,
            "scale": "formal",
        }
        conn.executemany("INSERT INTO dataset_meta (key, value) VALUES (?, ?)",
                         list(meta_rows.items()))
        conn.commit()

        actual_counts = {t: conn.execute(f"SELECT COUNT(*) FROM {t}").fetchone()[0]
                         for t in ("book", "copy", "reader", "loan", "copy_status_history")}
        for table, expected in (("book", counts["book"]), ("copy", counts["copy"]),
                                ("reader", counts["reader"]), ("loan", counts["loan"])):
            if actual_counts[table] != expected:
                raise ValueError(f"{table} 行数 {actual_counts[table]} ≠ 期望 {expected}")
        service = library.StatsService(conn)
        conservation = service.conservation()
        if not conservation["balanced"]:
            raise ValueError(f"正式库守恒校验未通过：{conservation}")
        elapsed = time.perf_counter() - started
        return {"output": str(path), "seed": seed, "counts": actual_counts,
                "conservation": conservation, "lostEvents": lost_count,
                "damagedEvents": damaged_count, "activeLoans": active_count,
                "elapsedSeconds": round(elapsed, 1)}
    finally:
        conn.close()


# ---------------------------------------------------------------------------
# 压测协议：预热 2 轮 + 正式 3 轮，每组每轮 100 次；p95 最近秩
# ---------------------------------------------------------------------------

QUERY_GROUPS = {
    "cards_full":        ("/analytics/cards", {}),
    "cards_window":      ("/analytics/cards", {"startDate": "2026-11-01", "endDate": "2026-12-01"}),
    "cards_stock":       ("/analytics/cards", {"metricIds": "copy_total,on_loan_copy_count,"
                                                       "open_loan_count,overdue_open_loan_count,"
                                                       "overdue_open_reader_count"}),
    "inventory_none":    ("/inventory/summary", {}),
    "inventory_zone":    ("/inventory/summary", {"groupBy": "zone"}),
    "details_window":    ("/analytics/details/loan_out_count",
                          {"startDate": "2026-11-01", "endDate": "2026-12-01"}),
    "details_full":      ("/analytics/details/loan_out_count", {}),
    "details_copy":      ("/analytics/details/copy_total", {"status": "on_loan"}),
    "trend_window":      ("/analytics/trend", {"startDate": "2026-11-01", "endDate": "2026-12-01"}),
    "trend_full":        ("/analytics/trend", {}),
    "heatmap_window":    ("/analytics/heatmap", {"startDate": "2026-11-01", "endDate": "2026-12-01"}),
    "ranking_window":    ("/analytics/rankings/categories",
                          {"startDate": "2026-11-01", "endDate": "2026-12-01"}),
    "health_window":     ("/analytics/health", {"startDate": "2026-11-01", "endDate": "2026-12-01"}),
}

SUMMARY_GROUPS = ("cards_full", "cards_window", "cards_stock", "inventory_none",
                  "inventory_zone", "trend_window", "trend_full", "heatmap_window",
                  "ranking_window", "health_window")
DETAIL_GROUPS = ("details_window", "details_full", "details_copy")
WARMUP_ROUNDS = 2
FORMAL_ROUNDS = 3
REQUESTS_PER_ROUND = 100


def p95_nearest_rank(samples: list[float]) -> float:
    ordered = sorted(samples)
    rank = math.ceil(0.95 * len(ordered))
    return ordered[rank - 1]


def benchmark(db_path: str | Path, *, warmup: int = WARMUP_ROUNDS, rounds: int = FORMAL_ROUNDS,
              per_round: int = REQUESTS_PER_ROUND) -> dict:
    server = start_trial_server(db_path)
    client = None
    try:
        import httpx

        client = httpx.Client(base_url=server.base_url, timeout=60.0)
        assert client.get("/health").status_code == 200

        results = {}
        for group, (path, params) in QUERY_GROUPS.items():
            samples: list[float] = []
            for _ in range(warmup * per_round):
                client.get(path, params=params)
            for _ in range(rounds * per_round):
                t0 = time.perf_counter()
                resp = client.get(path, params=params)
                elapsed_ms = (time.perf_counter() - t0) * 1000.0
                if resp.status_code != 200:
                    raise RuntimeError(f"{group} 返回 {resp.status_code}: {resp.text[:200]}")
                samples.append(elapsed_ms)
            ordered = sorted(samples)
            results[group] = {
                "samples": [round(s, 2) for s in ordered],
                "p50": round(ordered[len(ordered) // 2], 2),
                "p95": round(p95_nearest_rank(ordered), 2),
                "max": round(ordered[-1], 2),
                "mean": round(statistics.fmean(ordered), 2),
            }
            print(f"[bench] {group}: p50={results[group]['p50']}ms "
                  f"p95={results[group]['p95']}ms max={results[group]['max']}ms", flush=True)
        thresholds = {g: (500.0 if g in SUMMARY_GROUPS else 300.0) for g in QUERY_GROUPS}
        verdict = {g: {"p95": results[g]["p95"], "thresholdMs": thresholds[g],
                       "pass": results[g]["p95"] <= thresholds[g]}
                   for g in QUERY_GROUPS}
        return {"groups": results, "verdict": verdict,
                "protocol": {"warmupRounds": warmup, "formalRounds": rounds,
                             "requestsPerRound": per_round,
                             "p95Method": "升序最近秩 ceil(0.95*n)"}}
    finally:
        if client is not None:
            client.close()
        server.stop()


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="正式规模夹具生成与压测")
    sub = parser.add_subparsers(dest="command", required=True)
    p_gen = sub.add_parser("generate")
    p_gen.add_argument("--output", required=True)
    p_gen.add_argument("--seed", type=int, default=FORMAL_SEED)
    p_bench = sub.add_parser("benchmark")
    p_bench.add_argument("--db", required=True)
    p_bench.add_argument("--report", default=str(Path(__file__).with_name("perf_trial.json")))
    args = parser.parse_args(argv)
    if args.command == "generate":
        summary = generate_formal(args.output, seed=args.seed)
        print(json.dumps(summary, ensure_ascii=False, sort_keys=True))
        return 0
    report = benchmark(args.db)
    out = Path(args.report)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    failed = [g for g, v in report["verdict"].items() if not v["pass"]]
    print(json.dumps({"report": str(out), "failedGroups": failed}, ensure_ascii=False))
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
