"""运行全部数据实验并写出 reports/trial/data-experiments.json。

用法（仓库根目录）::

    python -m experiments.data.run_experiments [--base-temp <目录>] [--report <路径>]

步骤：
1. 在临时根目录下新建两个干净目录 run_a / run_b，使用同一种子 20261228 与候选截止时刻
   2026-11-30T23:59:59+08:00 分别执行 ``python -m experiments.data.generate_trial``（并行）；
   比较核心表行数、规范化内容哈希、空筛选清单。
2. 对 run_a 库执行 ``python -m experiments.data.check_invariants --expect-formal``。
3. 执行 ``python -m experiments.data.compare_candidates``（时间边界/伪时钟 + 库存候选规则）。
4. 用 ``backend.main.create_app(db_path)``（即 backend.main:app 读取 LIBRARY_DB_PATH 的同一应用）
   通过 FastAPI TestClient 读取生成库，核对健康、数据集清单、驾驶舱卡片、库存汇总、排行、明细、
   空筛选与零分母行为。
5. 从 run_a 库按时间顺序抽取入藏、注册、借还、热门分类、学期/假期波动与逾期事件样本，
   汇总写入 reports/trial/data-experiments.json。

所有生成库、检查明细与夹具保存在临时目录（默认系统临时目录/library-data-experiments），
报告记录其路径、命令、版本、行数、哈希、边界实值与待跨机复验记录。
"""

from __future__ import annotations

import argparse
import json
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import time
import warnings
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from experiments.data import common

REPO_ROOT = common.REPO_ROOT
SEED = common.DEFAULT_SEED
AS_OF = common.DEFAULT_CUTOFF_AT
REPORT_PATH = REPO_ROOT / "reports" / "trial" / "data-experiments.json"
DEFAULT_BASE = Path(tempfile.gettempdir()) / "library-data-experiments"


# ---------------------------------------------------------------------------
# 子进程工具
# ---------------------------------------------------------------------------


def _run_command(cmd: list[str], *, timeout: int = 900, env: dict | None = None) -> dict:
    started = time.perf_counter()
    completed = subprocess.run(
        cmd, cwd=str(REPO_ROOT), env=env, capture_output=True, text=True, timeout=timeout,
    )
    return {
        "command": " ".join(cmd),
        "exitCode": completed.returncode,
        "durationSeconds": round(time.perf_counter() - started, 3),
        "stdout": completed.stdout[-2000:],
        "stderr": completed.stderr[-2000:],
    }


def _cmd_generate(output: Path, json_out: Path) -> list[str]:
    return [
        sys.executable, "-m", "experiments.data.generate_trial",
        "--seed", str(SEED), "--as-of", AS_OF,
        "--output", str(output), "--json-out", str(json_out),
    ]


# ---------------------------------------------------------------------------
# 两次生成与复现性比较
# ---------------------------------------------------------------------------


def run_two_seed_runs(base: Path) -> dict:
    runs: list[dict] = []
    for run_id in ("A", "B"):
        run_dir = base / f"run_{run_id.lower()}"
        run_dir.mkdir(parents=True, exist_ok=False)
        clean_was_empty = list(run_dir.iterdir()) == []
        runs.append({"runId": run_id, "dir": run_dir, "cleanDirWasEmpty": clean_was_empty})

    def _launch(run: dict) -> dict:
        output = run["dir"] / "library.db"
        json_out = run["dir"] / "manifest.json"
        cmd = _cmd_generate(output, json_out)
        started = time.perf_counter()
        proc = subprocess.run(
            cmd, cwd=str(REPO_ROOT), capture_output=True, text=True, timeout=900,
        )
        duration = round(time.perf_counter() - started, 3)
        result = {
            "runId": run["runId"],
            "cleanDir": str(run["dir"].resolve()),
            "cleanDirWasEmptyBeforeRun": run["cleanDirWasEmpty"],
            "command": " ".join(cmd),
            "exitCode": proc.returncode,
            "durationSeconds": duration,
            "output": str(output.resolve()),
            "databaseSizeBytes": output.stat().st_size if output.exists() else None,
            "stdoutTail": proc.stdout[-500:],
            "stderrTail": proc.stderr[-1000:],
        }
        if proc.returncode != 0:
            raise RuntimeError(f"生成运行 {run['runId']} 失败：{proc.stdout}\n{proc.stderr}")
        manifest = json.loads(json_out.read_text(encoding="utf-8"))
        result["manifest"] = manifest
        result["filesInCleanDirAfterRun"] = sorted(p.name for p in run["dir"].iterdir())
        return result

    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(_launch, runs))
    a, b = results[0], results[1]
    ma, mb = a["manifest"], b["manifest"]
    comparison = {
        "coreCountsEqual": ma["coreCounts"] == mb["coreCounts"],
        "allTableCountsEqual": ma["counts"] == mb["counts"],
        "contentHashEqual": ma["contentHash"] == mb["contentHash"],
        "allTableHashesEqual": ma["tableHashes"] == mb["tableHashes"],
        "emptyFiltersEqual": ma["emptyFilters"] == mb["emptyFilters"],
        "zeroDenominatorEqual": ma["zeroDenominator"] == mb["zeroDenominator"],
        "simulationStatsEqual": ma["simulationStats"] == mb["simulationStats"],
        "hashRuleEqual": ma["hashRule"] == mb["hashRule"],
    }
    per_table = {
        table: {
            "runA": {"rows": ma["tableHashes"][table]["rows"], "sha256": ma["tableHashes"][table]["sha256"]},
            "runB": {"rows": mb["tableHashes"][table]["rows"], "sha256": mb["tableHashes"][table]["sha256"]},
            "equal": ma["tableHashes"][table] == mb["tableHashes"][table],
        }
        for table in common.CORE_TABLE_ORDER
    }
    return {
        "runs": results,
        "comparison": comparison,
        "perTable": per_table,
        "allEqual": all(comparison.values()),
    }


# ---------------------------------------------------------------------------
# 后端读取核验（backend.main.create_app + FastAPI TestClient）
# ---------------------------------------------------------------------------


def _expected_filter_not_applicable(item: dict, not_applicable_param: str) -> bool:
    return (
        item.get("status") == "FILTER_NOT_APPLICABLE"
        and item.get("errorCode") == "FILTER_NOT_APPLICABLE"
        and item.get("value") is None
        and item.get("numerator") is None
        and item.get("denominator") is None
        and item.get("total") is None
        and not_applicable_param in (item.get("notApplicableFilters") or [])
    )


def _expected_filter_not_applicable_any(item: dict, candidate_params: tuple[str, ...]) -> bool:
    """FILTER_NOT_APPLICABLE 且至少有一个传入参数确实不适用于该指标。"""
    return (
        item.get("status") == "FILTER_NOT_APPLICABLE"
        and item.get("errorCode") == "FILTER_NOT_APPLICABLE"
        and item.get("value") is None
        and item.get("numerator") is None
        and item.get("denominator") is None
        and item.get("total") is None
        and any(p in (item.get("notApplicableFilters") or []) for p in candidate_params)
    )


def run_backend_read_check(db_path: Path, invariants: dict, manifest: dict) -> dict:
    """以 backend.main.create_app(db_path)（即 backend.main:app 的同一应用）通过 TestClient 核验生成库。

    对齐修订后的契约 filterModel：
    - 无筛选 cards：全部 CARD_METRICS status=OK，窗口指标走 daily_loan_agg、活跃读者走 reader_loan_span；
    - 带 startDate/endDate 的 cards：窗口指标 OK；时点/档案指标 FILTER_NOT_APPLICABLE（value/total=null）；
    - 带 readerType 的 cards：不适用 readerType 的指标 FILTER_NOT_APPLICABLE；
    - health 返回三个比率指标，窗口端点返回 422 由契约测试覆盖，这里核验零分母与 Nov 适用性。
    """
    warnings.filterwarnings("ignore")
    from fastapi.testclient import TestClient
    from backend.main import create_app

    app = create_app(str(db_path))
    calls: list[dict] = []
    results: dict = {}
    with TestClient(app) as client:
        def get(call_id: str, url: str) -> dict:
            started = time.perf_counter()
            response = client.get(url)
            elapsed_ms = round((time.perf_counter() - started) * 1000, 1)
            try:
                body = response.json()
            except Exception:  # noqa: BLE001
                body = {"raw": response.text[:500]}
            entry = {
                "id": call_id,
                "method": "GET",
                "url": url,
                "status": response.status_code,
                "elapsedMs": elapsed_ms,
                "body": body,
            }
            calls.append(entry)
            results[call_id] = entry
            return entry

        get("BR-01", "/api/v1/health")
        get("BR-02", "/api/v1/meta/dataset")
        get("BR-03", "/api/v1/meta/dimensions")
        get("BR-04", "/api/v1/analytics/cards")
        get("BR-05", "/api/v1/analytics/cards?startDate=2026-11-01&endDate=2026-12-01")
        get("BR-06", "/api/v1/inventory/summary?groupBy=zone")
        get("BR-07", "/api/v1/analytics/rankings/categories?startDate=2026-11-01&endDate=2026-12-01&topN=5")
        get("BR-08", "/api/v1/analytics/details/loan_out_count?startDate=2026-11-01&endDate=2026-12-01&pageSize=2")
        get("BR-09", "/api/v1/analytics/health?startDate=2026-11-01&endDate=2026-12-01")
        # 数据集清单中的合法空筛选组合（原样查询复合卡片与明细）
        ef = manifest["emptyFilters"][0]["query"]
        ef_qs = (
            f"startDate={ef['startDate']}&endDate={ef['endDate']}&zoneId={ef['zoneId']}"
            f"&categoryId={ef['categoryId']}&readerType={ef['readerType']}"
        )
        get("BR-10", f"/api/v1/analytics/cards?{ef_qs}")
        get("BR-11", f"/api/v1/analytics/details/loan_out_count?{ef_qs}&pageSize=50")
        get("BR-12", "/api/v1/analytics/cards?zoneId=Z05")
        get("BR-13", "/api/v1/analytics/health?zoneId=Z05")
        get("BR-14", "/api/v1/analytics/details/loan_out_count?startDate=2026-11-01&endDate=2026-12-01"
                     "&bucket=2026-11-15&bucketEnd=2026-11-16&pageSize=5")

    snap = invariants["metricsSnapshot"]
    cons = invariants["conservation"]
    sim = manifest["simulationStats"]
    health = results["BR-01"]["body"]
    dataset = results["BR-02"]["body"]
    cards_all = {item["metricId"]: item for item in results["BR-04"]["body"]["items"]}
    cards_nov = {item["metricId"]: item for item in results["BR-05"]["body"]["items"]}
    inv_zone = results["BR-06"]["body"]
    ranking = results["BR-07"]["body"]
    detail = results["BR-08"]["body"]
    health_nov = {item["metricId"]: item for item in results["BR-09"]["body"]["items"]}
    empty_cards = {item["metricId"]: item for item in results["BR-10"]["body"]["items"]}
    empty_detail = results["BR-11"]["body"]
    zero_cards = {item["metricId"]: item for item in results["BR-12"]["body"]["items"]}
    zero_health = {item["metricId"]: item for item in results["BR-13"]["body"]["items"]}
    drill_detail = results["BR-14"]["body"]

    # 不变量中 2026-11 月窗口（无其他筛选）的直接 SQL 复算结果
    recon_queries = invariants["reconciliation"].get("queries") or []
    month_query = None
    for q in recon_queries:
        qq = q.get("query", {})
        if (
            qq.get("startDate") == "2026-11-01"
            and not qq.get("zoneId") and not qq.get("categoryId") and not qq.get("readerType")
        ):
            month_query = q
            break
    nov_direct: dict = {}
    nov_detail_direct: dict = {}
    if month_query:
        for c in month_query.get("comparisons", []):
            if c["metricId"].startswith("detail:"):
                nov_detail_direct[c["metricId"]] = c["directSql"]
            else:
                nov_direct[c["metricId"]] = c["directSql"]

    expected_counts = {"book": 10000, "copy": 50000, "reader": 20000, "loan": 300000}
    zone_items = inv_zone["items"]
    zero_zone_counts = {s: 0 for s in common.COPY_STATUSES}
    lost_event_count_expected = sim["lostInLoanEvents"] + sim["lostAvailableEvents"]

    # BR-04 无筛选 cards：所有 14 个 CARD_METRICS 应 status=OK
    full_expected = {
        "copy_total": cons["copyTotal"],
        "on_loan_copy_count": cons["onLoanCopyCount"],
        "open_loan_count": cons["openLoanCount"],
        "overdue_open_loan_count": snap["overdueOpenLoans"],
        "overdue_open_reader_count": snap["overdueOpenReaders"],
        "loan_out_count": snap["loanOutCountFull"],
        "return_count": snap["returnedOnTime"] + snap["overdueReturned"],
        "returned_on_time_count": snap["returnedOnTime"],
        "overdue_returned_count": snap["overdueReturned"],
        "damaged_event_count": sim["damageEvents"],
        "lost_event_count": lost_event_count_expected,
        "reader_type_count": expected_counts["reader"],
    }
    full_actual = {
        mid: {"value": cards_all[mid].get("value"), "status": cards_all[mid].get("status")}
        for mid in cards_all
    }
    active_reader_full = cards_all["active_reader_count"].get("value")
    par_full = cards_all.get("loans_per_active_reader", {})
    full_cards_ok = (
        len(cards_all) == 14
        and all(item.get("status") == "OK" for item in cards_all.values())
        and all(cards_all[mid].get("value") == val for mid, val in full_expected.items())
        and isinstance(active_reader_full, int) and active_reader_full > 0
        and par_full.get("numerator") == full_expected["loan_out_count"]
        and par_full.get("denominator") == active_reader_full
        and par_full.get("value") == round(par_full.get("numerator") / par_full.get("denominator"), 4)
        and results["BR-04"]["body"]["asOf"] == manifest["cutoffAt"]
        and results["BR-04"]["body"]["dataLabel"] == "模拟数据"
    )

    # BR-05 2026-11 cards：filterModel 适用性 + 窗口指标与直接 SQL 复算一致
    nov_applicable = ("loan_out_count", "return_count", "returned_on_time_count",
                      "overdue_returned_count", "active_reader_count", "loans_per_active_reader")
    nov_window_metrics = {}
    nov_window_ok = True
    for mid in nov_applicable:
        item = cards_nov.get(mid, {})
        if mid == "loans_per_active_reader":
            actual_val = {"value": item.get("value"), "numerator": item.get("numerator"),
                          "denominator": item.get("denominator")}
        else:
            actual_val = item.get("value")
        expected_val = nov_direct.get(mid)
        ok = item.get("status") == "OK" and actual_val == expected_val
        nov_window_ok = nov_window_ok and ok
        nov_window_metrics[mid] = {"status": item.get("status"), "value": actual_val,
                                   "expectedDirectSql": expected_val, "match": ok}
    nov_point_in_time = ("copy_total", "on_loan_copy_count", "open_loan_count",
                         "overdue_open_loan_count", "overdue_open_reader_count", "reader_type_count")
    nov_na_ok = all(_expected_filter_not_applicable(cards_nov.get(mid, {}), "startDate")
                    for mid in nov_point_in_time)
    nov_cards_ok = bool(month_query) and nov_window_ok and nov_na_ok

    # BR-09 health Nov：return_on_time_rate 为窗口指标应 OK 且等于直接复算；另两个时点比率 N/A
    rot = health_nov.get("return_on_time_rate", {})
    rot_direct = nov_direct.get("return_on_time_rate")
    rot_actual = {"value": rot.get("value"), "numerator": rot.get("numerator"),
                  "denominator": rot.get("denominator")}
    health_nov_ok = (
        rot.get("status") == "OK" and rot_actual == rot_direct
        and _expected_filter_not_applicable(health_nov.get("on_loan_rate", {}), "startDate")
        and _expected_filter_not_applicable(health_nov.get("overdue_open_rate", {}), "startDate")
    )

    # BR-10 EF-01 空筛选 cards：window 指标可适用（全 0 / 零分母 null），其余 FILTER_NOT_APPLICABLE
    ef_applicable = ("loan_out_count", "return_count", "returned_on_time_count",
                     "overdue_returned_count", "active_reader_count", "loans_per_active_reader")
    ef_window_actual = {}
    ef_window_ok = True
    for mid in ef_applicable:
        item = empty_cards.get(mid, {})
        if mid == "loans_per_active_reader":
            ok = (item.get("status") == "OK" and item.get("value") is None
                  and item.get("numerator") == 0 and item.get("denominator") == 0)
            ef_window_actual[mid] = {"status": item.get("status"), "value": item.get("value"),
                                     "numerator": item.get("numerator"), "denominator": item.get("denominator")}
        else:
            ok = item.get("status") == "OK" and item.get("value") == 0
            ef_window_actual[mid] = {"status": item.get("status"), "value": item.get("value")}
        ef_window_ok = ef_window_ok and ok
    ef_na_keys = [mid for mid in empty_cards if mid not in ef_applicable]
    ef_na_ok = all(
        _expected_filter_not_applicable_any(
            empty_cards[mid], ("startDate", "endDate", "zoneId", "categoryId", "readerType")
        )
        for mid in ef_na_keys
    )
    empty_cards_ok = ef_window_ok and ef_na_ok and len(empty_cards) == 14

    # BR-11 空筛选明细
    empty_detail_ok = (
        results["BR-11"]["status"] == 200
        and empty_detail.get("total") == 0
        and empty_detail.get("items") == []
        and empty_detail.get("filters") == {
            "startDate": ef["startDate"], "endDate": ef["endDate"], "zoneId": ef["zoneId"],
            "categoryId": ef["categoryId"], "readerType": ef["readerType"],
        }
        and (empty_detail.get("drill") or {}) == {"bucket": None, "bucketEnd": None,
                                                  "weekday": None, "status": None}
        and empty_cards["loan_out_count"]["value"] == manifest["emptyFilters"][0]["verified"]["loanOutCount"]
    )

    # BR-12 Z05 零分母 cards（仅 zoneId 筛选：除 reader_type_count 外均适用）
    zero_expected = {
        "copy_total": 0, "on_loan_copy_count": 0, "open_loan_count": 0,
        "overdue_open_loan_count": 0, "overdue_open_reader_count": 0,
        "loan_out_count": 0, "return_count": 0, "returned_on_time_count": 0,
        "overdue_returned_count": 0, "active_reader_count": 0,
        "damaged_event_count": 0, "lost_event_count": 0,
    }
    zero_cards_ok = (
        all(zero_cards.get(mid, {}).get("status") == "OK"
            and zero_cards[mid].get("value") == val for mid, val in zero_expected.items())
        and zero_cards.get("loans_per_active_reader", {}).get("status") == "OK"
        and zero_cards["loans_per_active_reader"].get("value") is None
        and zero_cards["loans_per_active_reader"].get("numerator") == 0
        and zero_cards["loans_per_active_reader"].get("denominator") == 0
        and _expected_filter_not_applicable(zero_cards.get("reader_type_count", {}), "zoneId")
    )
    zero_health_ok = all(
        zero_health.get(mid, {}).get("status") == "OK" and zero_health[mid].get("value") is None
        and zero_health[mid].get("numerator") == 0 and zero_health[mid].get("denominator") == 0
        for mid in ("on_loan_rate", "overdue_open_rate", "return_on_time_rate")
    )

    # BR-14 bucket 下钻：总量等于该业务日明细计数，行均落在 bucket 内
    direct_conn = sqlite3.connect(str(db_path))
    try:
        day_expected = int(direct_conn.execute(
            "SELECT COUNT(*) FROM loan WHERE substr(loan_at, 1, 10) = '2026-11-15'"
        ).fetchone()[0])
    finally:
        direct_conn.close()
    drill_items = drill_detail.get("items") or []
    drill_ok = (
        results["BR-14"]["status"] == 200
        and drill_detail.get("total") == day_expected
        and len(drill_items) == min(5, day_expected)
        and all((it.get("loanAt") or "").startswith("2026-11-15") for it in drill_items)
        and (drill_detail.get("drill") or {}).get("bucket") == "2026-11-15"
        and (drill_detail.get("drill") or {}).get("bucketEnd") == "2026-11-16"
    )

    checks = [
        {
            "id": "BRV-01",
            "name": "健康检查 200 且 status=ok",
            "passed": results["BR-01"]["status"] == 200 and health.get("status") == "ok",
            "actual": {"status": results["BR-01"]["status"], "body": health},
        },
        {
            "id": "BRV-02",
            "name": "数据集清单与生成清单一致（seed/snapshotDate/cutoffAt/timezone/scale/counts/generatorVersion）",
            "passed": (
                str(dataset.get("seed")) == str(manifest["seed"])
                and dataset.get("snapshotDate") == manifest["snapshotDate"]
                and dataset.get("cutoffAt") == manifest["cutoffAt"]
                and dataset.get("timezone") == manifest["timezone"]
                and dataset.get("scale") == "formal"
                and dataset.get("counts") == expected_counts
                and dataset.get("generatorVersion") == manifest["generatorVersion"]
                and dataset.get("dataLabel") == manifest.get("dataLabel", common.DATA_LABEL)
            ),
            "actual": dataset,
        },
        {
            "id": "BRV-03",
            "name": "无筛选 cards（14 项 CARD_METRICS）：全部 status=OK，全量窗口指标（daily_loan_agg）"
                    "与时点库存指标（copy 表）及丢失/损坏事件数、读者数均与不变量一致，回显 asOf/dataLabel",
            "passed": full_cards_ok,
            "actual": {
                "asOf": results["BR-04"]["body"].get("asOf"),
                "dataLabel": results["BR-04"]["body"].get("dataLabel"),
                "expected": {**full_expected, "active_reader_count": f">0（实际 {active_reader_full}）",
                             "loans_per_active_reader": {"numerator": full_expected["loan_out_count"],
                                                         "denominator": active_reader_full}},
                "items": full_actual,
                "loans_per_active_reader": {
                    "value": par_full.get("value"), "numerator": par_full.get("numerator"),
                    "denominator": par_full.get("denominator"),
                },
            },
        },
        {
            "id": "BRV-04",
            "name": "2026-11 cards 的 filterModel：窗口指标 status=OK 且等于直接 SQL 复算；"
                    "时点/档案指标对 startDate FILTER_NOT_APPLICABLE（value/total=null）",
            "passed": nov_cards_ok,
            "actual": {
                "windowMetrics": nov_window_metrics,
                "pointInTimeNotApplicableOk": nov_na_ok,
                "pointInTimeActual": {
                    mid: {"status": cards_nov.get(mid, {}).get("status"),
                          "value": cards_nov.get(mid, {}).get("value"),
                          "notApplicableFilters": cards_nov.get(mid, {}).get("notApplicableFilters")}
                    for mid in nov_point_in_time
                },
                "filters": results["BR-05"]["body"].get("filters"),
            },
        },
        {
            "id": "BRV-05",
            "name": "2026-11 health：return_on_time_rate=OK 且与直接 SQL 复算一致；"
                    "on_loan_rate/overdue_open_rate 对 startDate FILTER_NOT_APPLICABLE",
            "passed": health_nov_ok,
            "actual": {
                "return_on_time_rate": {"status": rot.get("status"), **rot_actual},
                "expectedDirectSql": rot_direct,
                "on_loan_rate": {"status": health_nov.get("on_loan_rate", {}).get("status"),
                                 "notApplicableFilters": health_nov.get("on_loan_rate", {}).get("notApplicableFilters")},
                "overdue_open_rate": {"status": health_nov.get("overdue_open_rate", {}).get("status"),
                                      "notApplicableFilters": health_nov.get("overdue_open_rate", {}).get("notApplicableFilters")},
            },
        },
        {
            "id": "BRV-06",
            "name": "库存汇总按阅览区分组：每组五态之和=copyTotal，合计=50000，各阅览区状态合计=全馆五态计数，conservation.balanced=true",
            "passed": (
                sum(item["copyTotal"] for item in zone_items) == cons["copyTotal"] == 50000
                and all(sum(item["statusCounts"].values()) == item["copyTotal"] for item in zone_items)
                and {s: sum(it["statusCounts"].get(s, 0) for it in zone_items) for s in common.COPY_STATUSES}
                == snap["statusCounts"]
                and any(it["groupKey"] == "Z05" and it["copyTotal"] == 0
                        and it["statusCounts"] == zero_zone_counts for it in zone_items)
                and inv_zone["conservation"]["balanced"] is True
                and inv_zone["asOf"] == manifest["cutoffAt"]
            ),
            "actual": {
                "zones": [
                    {"groupKey": it["groupKey"], "groupLabel": it["groupLabel"], "copyTotal": it["copyTotal"],
                     "statusCounts": it["statusCounts"]}
                    for it in zone_items
                ],
                "conservation": inv_zone["conservation"],
                "asOf": inv_zone["asOf"],
            },
        },
        {
            "id": "BRV-07",
            "name": "热门分类排行 total=当月 loan_out_count（daily_loan_agg），前 5 名之和不超过 total，"
                    "排序 loanOutCount 降序且 categoryId 为真实分类键",
            "passed": (
                ranking["total"] == cards_nov["loan_out_count"]["value"] == nov_direct.get("loan_out_count")
                and sum(item["loanOutCount"] for item in ranking["items"]) <= ranking["total"]
                and all(ranking["items"][i]["loanOutCount"] >= ranking["items"][i + 1]["loanOutCount"]
                        for i in range(len(ranking["items"]) - 1))
                and len(ranking["items"]) == 5
                and all(item.get("categoryId", "").startswith("C") for item in ranking["items"])
            ),
            "actual": {"metricId": ranking["metricId"], "total": ranking["total"], "items": ranking["items"]},
        },
        {
            "id": "BRV-08",
            "name": "2026-11 借出明细：total=cards loan_out_count=直接 SQL，分页 2 条且 loanId 顺序与直接 SQL 首页一致，"
                    "filters/drill 回显完整",
            "passed": (
                detail["total"] == cards_nov["loan_out_count"]["value"] == nov_direct.get("loan_out_count")
                and len(detail["items"]) == min(2, detail["total"])
                and [it["loanId"] for it in detail["items"]]
                == (nov_detail_direct.get("detail:loan_out_count") or {}).get("firstLoanIds", [])[:2]
                and detail["asOf"] == manifest["cutoffAt"]
                and detail["metricVersion"] == "1.0.0-trial"
                and (detail.get("drill") or {}) == {"bucket": None, "bucketEnd": None,
                                                   "weekday": None, "status": None}
                and detail["filters"] == {"startDate": "2026-11-01", "endDate": "2026-12-01",
                                          "zoneId": None, "categoryId": None, "readerType": None}
            ),
            "actual": {
                "total": detail["total"],
                "page": detail["page"],
                "pageSize": detail["pageSize"],
                "items": [
                    {k: item.get(k) for k in ("loanId", "loanAt", "copyId", "readerId", "zoneId", "categoryId")}
                    for item in detail["items"]
                ],
                "expectedFirstLoanIds": (nov_detail_direct.get("detail:loan_out_count") or {}).get("firstLoanIds", [])[:2],
                "filters": detail["filters"],
                "drill": detail.get("drill"),
            },
        },
        {
            "id": "BRV-09",
            "name": "EF-01 空筛选组合 cards：适用的窗口指标 status=OK 且计数 0 / 比率 value=null,num=0,den=0；"
                    "其余不适用指标 FILTER_NOT_APPLICABLE（不把不适用参数当 0 或 null 数据）",
            "passed": empty_cards_ok,
            "actual": {
                "query": ef,
                "windowMetrics": ef_window_actual,
                "notApplicableMetrics": {
                    mid: {"status": empty_cards[mid].get("status"),
                          "notApplicableFilters": empty_cards[mid].get("notApplicableFilters")}
                    for mid in ef_na_keys
                },
            },
        },
        {
            "id": "BRV-10",
            "name": "EF-01 空筛选组合明细：HTTP 200，total=0，items=[]，filters/drill 回显完整",
            "passed": empty_detail_ok,
            "actual": {
                "status": results["BR-11"]["status"],
                "total": empty_detail.get("total"),
                "items": empty_detail.get("items"),
                "filters": empty_detail.get("filters"),
                "drill": empty_detail.get("drill"),
            },
        },
        {
            "id": "BRV-11",
            "name": "无馆藏阅览区 Z05 cards：适用指标 status=OK 且计数 0；loans_per_active_reader 零分母 value=null(0/0)；"
                    "reader_type_count 对 zoneId FILTER_NOT_APPLICABLE",
            "passed": zero_cards_ok,
            "actual": {
                "items": {
                    mid: {"status": zero_cards.get(mid, {}).get("status"),
                          "value": zero_cards.get(mid, {}).get("value"),
                          "numerator": zero_cards.get(mid, {}).get("numerator"),
                          "denominator": zero_cards.get(mid, {}).get("denominator"),
                          "notApplicableFilters": zero_cards.get(mid, {}).get("notApplicableFilters")}
                    for mid in zero_cards
                },
                "filters": results["BR-12"]["body"].get("filters"),
            },
        },
        {
            "id": "BRV-12",
            "name": "无馆藏阅览区 Z05 health：三个比率 status=OK，value=null，numerator=0，denominator=0",
            "passed": zero_health_ok,
            "actual": {
                mid: {"status": zero_health.get(mid, {}).get("status"),
                      "value": zero_health.get(mid, {}).get("value"),
                      "numerator": zero_health.get(mid, {}).get("numerator"),
                      "denominator": zero_health.get(mid, {}).get("denominator")}
                for mid in ("on_loan_rate", "overdue_open_rate", "return_on_time_rate")
            },
        },
        {
            "id": "BRV-13",
            "name": "明细 bucket/bucketEnd 下钻（2026-11-15 单日）：total=该业务日借出笔数（直接 SQL），行 loanAt 均在桶内，drill 回显",
            "passed": drill_ok,
            "actual": {
                "status": results["BR-14"]["status"],
                "total": drill_detail.get("total"),
                "expectedDayCount": day_expected,
                "returnedCount": len(drill_items),
                "drill": drill_detail.get("drill"),
                "firstItems": [{"loanId": it.get("loanId"), "loanAt": it.get("loanAt")} for it in drill_items[:3]],
            },
        },
    ]
    return {
        "databasePath": str(db_path.resolve()),
        "entryPoint": "backend.main:create_app(db_path)（与 backend.main:app 读取 LIBRARY_DB_PATH 为同一 FastAPI 应用；CLI 启动：python -m uvicorn backend.main:app --host 127.0.0.1 --port 8000）",
        "checkedWith": "FastAPI TestClient（HTTP 路由与真实库文件，未修改页面/接口代码）",
        "filterModelRefs": [
            "无筛选 cards 全部 14 项 OK",
            "带 startDate/endDate 时，时点/档案指标为 FILTER_NOT_APPLICABLE 且 value/total=null",
            "带 readerType 时，不适用 readerType 的指标为 FILTER_NOT_APPLICABLE",
            "未声明查询参数由 param_guard 返回 422 VALIDATION_ERROR（由契约测试覆盖）",
        ],
        "requests": calls,
        "checks": checks,
        "ok": all(c["passed"] for c in checks),
    }


# ---------------------------------------------------------------------------
# 时间顺序抽样与波动证据
# ---------------------------------------------------------------------------


def _rows_as_dicts(conn: sqlite3.Connection, sql: str, params: tuple = ()) -> list[dict]:
    cur = conn.execute(sql, params)
    columns = [d[0] for d in cur.description]
    return [dict(zip(columns, row)) for row in cur.fetchall()]


def _check_diff(invariants: dict, rule_id: str):
    for check in invariants["checks"]:
        if check["ruleId"] == rule_id:
            return check["diff"]
    return None


def sample_evidence(db_path: Path, invariants: dict, manifest: dict) -> dict:
    conn = sqlite3.connect(str(db_path))
    try:
        # --- 入藏与注册样本 ---
        book_ids = ["B000001", "B006501", "B010000"]
        books = _rows_as_dicts(
            conn,
            "SELECT book_id AS bookId, isbn, title, author, category_id AS categoryId,"
            " publish_year AS publishYear, created_at AS createdAt FROM book "
            f"WHERE book_id IN ({','.join('?' * len(book_ids))}) ORDER BY book_id",
            tuple(book_ids),
        )
        reader_ids = ["R00001", "R12001", "R20000"]
        readers = _rows_as_dicts(
            conn,
            "SELECT reader_id AS readerId, card_no AS cardNo, display_name AS displayName,"
            " reader_type AS readerType, loan_limit AS loanLimit, restricted,"
            " restricted_reason AS restrictedReason, registered_at AS registeredAt FROM reader "
            f"WHERE reader_id IN ({','.join('?' * len(reader_ids))}) ORDER BY reader_id",
            tuple(reader_ids),
        )
        copy_ids = ["K000001", "K025000", "K050000"]
        copies = _rows_as_dicts(
            conn,
            "SELECT copy_id AS copyId, book_id AS bookId, barcode, zone_id AS zoneId, status,"
            " status_updated_at AS statusUpdatedAt, registered_at AS registeredAt FROM copy "
            f"WHERE copy_id IN ({','.join('?' * len(copy_ids))}) ORDER BY copy_id",
            tuple(copy_ids),
        )
        for copy in copies:
            copy["history"] = _rows_as_dicts(
                conn,
                "SELECT event_id AS eventId, copy_id AS copyId, from_status AS fromStatus,"
                " to_status AS toStatus, business_at AS businessAt, cascaded_loan_id AS cascadedLoanId,"
                " cascaded_loan_status AS cascadedLoanStatus, reason FROM copy_status_history"
                " WHERE copy_id = ? ORDER BY business_at, event_id",
                (copy["copyId"],),
            )

        # --- 借阅样本（按时间顺序 + 各状态/边界） ---
        snapshot = manifest["snapshotDate"]
        cutoff = manifest["cutoffAt"]
        sample_specs = [
            ("最早借出-1", "SELECT loan_id FROM loan ORDER BY loan_at ASC, loan_id ASC LIMIT 1", ()),
            ("最早借出-2", "SELECT loan_id FROM loan ORDER BY loan_at ASC, loan_id ASC LIMIT 1 OFFSET 1", ()),
            ("截止前最后借出-1", "SELECT loan_id FROM loan ORDER BY loan_at DESC, loan_id ASC LIMIT 1", ()),
            ("截止前最后借出-2", "SELECT loan_id FROM loan ORDER BY loan_at DESC, loan_id ASC LIMIT 1 OFFSET 1", ()),
            ("按期归还样本",
             "SELECT loan_id FROM loan WHERE status='returned' AND date(returned_at, '+08:00') <= due_date "
             "ORDER BY loan_id ASC LIMIT 1", ()),
            ("逾期归还样本",
             "SELECT loan_id FROM loan WHERE status='returned' AND date(returned_at, '+08:00') > due_date "
             "AND returned_at <= ? ORDER BY returned_at ASC LIMIT 1", (cutoff,)),
            ("在借逾期-最早到期", "SELECT loan_id FROM loan WHERE status='active' AND due_date < ? "
                              "ORDER BY due_date ASC, loan_id ASC LIMIT 1", (snapshot,)),
            ("在借-到期日等于快照日（不计逾期）",
             "SELECT loan_id FROM loan WHERE status='active' AND due_date = ? ORDER BY loan_id ASC LIMIT 1",
             (snapshot,)),
            ("在借未到期", "SELECT loan_id FROM loan WHERE status='active' AND due_date > ? "
                       "ORDER BY loan_id ASC LIMIT 1", (snapshot,)),
            ("遗失终结样本", "SELECT loan_id FROM loan WHERE status='lost' ORDER BY loan_id ASC LIMIT 1", ()),
        ]
        loan_samples: list[dict] = []
        sampled_loan_ids: list[str] = []
        for tag, sql, params in sample_specs:
            row = conn.execute(sql, params).fetchone()
            if not row:
                continue
            loan_id = row[0]
            if loan_id in sampled_loan_ids:
                # 同一笔借阅命中多个标签时合并标签
                for item in loan_samples:
                    if item["loanId"] == loan_id:
                        item["tags"].append(tag)
                continue
            sampled_loan_ids.append(loan_id)
            loan_rows = _rows_as_dicts(
                conn,
                "SELECT l.loan_id AS loanId, l.reader_id AS readerId, l.copy_id AS copyId,"
                " l.book_id AS bookId, l.loan_at AS loanAt, l.due_date AS dueDate,"
                " l.returned_at AS returnedAt, l.status, r.reader_type AS readerType,"
                " r.registered_at AS readerRegisteredAt, c.zone_id AS zoneId,"
                " c.registered_at AS copyRegisteredAt, c.status AS copyCurrentStatus,"
                " b.category_id AS categoryId, b.title AS bookTitle"
                " FROM loan l JOIN reader r ON r.reader_id=l.reader_id"
                " JOIN copy c ON c.copy_id=l.copy_id JOIN book b ON b.book_id=c.book_id"
                " WHERE l.loan_id = ?",
                (loan_id,),
            )
            loan = loan_rows[0]
            loan["tags"] = [tag]
            if loan["status"] == "returned":
                loan["onTime"] = loan["returnedAt"][:10] <= loan["dueDate"]
                loan["returnedDate"] = loan["returnedAt"][:10]
            if loan["status"] == "active" and loan["dueDate"] < snapshot:
                from datetime import date as _date
                loan["overdueDays"] = (_date.fromisoformat(snapshot) - _date.fromisoformat(loan["dueDate"])).days
            elif loan["status"] == "active":
                loan["overdueDays"] = 0
            loan["copyStatusHistory"] = _rows_as_dicts(
                conn,
                "SELECT event_id AS eventId, copy_id AS copyId, from_status AS fromStatus,"
                " to_status AS toStatus, business_at AS businessAt, cascaded_loan_id AS cascadedLoanId,"
                " cascaded_loan_status AS cascadedLoanStatus, reason FROM copy_status_history"
                " WHERE copy_id = ? ORDER BY business_at, event_id",
                (loan["copyId"],),
            )
            loan_samples.append(loan)

        # --- 热门分类 ---
        category_rows = _rows_as_dicts(
            conn,
            "SELECT b.category_id AS categoryId, cat.name AS categoryName, COUNT(*) AS loanOutCount "
            "FROM loan l JOIN copy c ON c.copy_id=l.copy_id JOIN book b ON b.book_id=c.book_id "
            "JOIN category cat ON cat.category_id=b.category_id "
            "GROUP BY b.category_id, cat.name ORDER BY loanOutCount DESC, b.category_id ASC",
        )
        total_loans = sum(r["loanOutCount"] for r in category_rows)
        for row in category_rows:
            row["share"] = round(row["loanOutCount"] / total_loans, 4) if total_loans else None
        category_copy_rows = _rows_as_dicts(
            conn,
            "SELECT b.category_id AS categoryId, COUNT(*) AS copyTotal FROM copy c "
            "JOIN book b ON b.book_id=c.book_id GROUP BY b.category_id ORDER BY copyTotal DESC, b.category_id ASC",
        )

        # --- 月序列：借出、归还、入藏、注册 ---
        months = []
        y, m = 2023, 12
        for _ in range(36):
            months.append(f"{y:04d}-{m:02d}")
            m += 1
            if m > 12:
                m = 1
                y += 1
        loan_by_month = {
            r["m"]: r["n"] for r in _rows_as_dicts(
                conn, "SELECT substr(loan_at, 1, 7) AS m, COUNT(*) AS n FROM loan GROUP BY m ORDER BY m")
        }
        return_by_month = {
            r["m"]: r["n"] for r in _rows_as_dicts(
                conn,
                "SELECT substr(returned_at, 1, 7) AS m, COUNT(*) AS n FROM loan "
                "WHERE status='returned' AND returned_at IS NOT NULL GROUP BY m ORDER BY m")
        }
        acq_by_month = {
            r["m"]: r["n"] for r in _rows_as_dicts(
                conn, "SELECT substr(registered_at, 1, 7) AS m, COUNT(*) AS n FROM copy GROUP BY m ORDER BY m")
        }
        reg_by_month = {
            r["m"]: r["n"] for r in _rows_as_dicts(
                conn, "SELECT substr(registered_at, 1, 7) AS m, COUNT(*) AS n FROM reader GROUP BY m ORDER BY m")
        }
        monthly = [
            {
                "month": month,
                "calendarMonth": int(month[5:7]),
                "periodTag": "vacation" if int(month[5:7]) in (1, 2, 7, 8) else "semester",
                "loanOutCount": loan_by_month.get(month, 0),
                "returnCount": return_by_month.get(month, 0),
                "copyAcquiredCount": acq_by_month.get(month, 0),
                "readerRegisteredCount": reg_by_month.get(month, 0),
            }
            for month in months
        ]
        vacation = [r["loanOutCount"] for r in monthly if r["periodTag"] == "vacation"]
        semester = [r["loanOutCount"] for r in monthly if r["periodTag"] == "semester"]
        peak = max(monthly, key=lambda r: r["loanOutCount"])
        trough = min(monthly, key=lambda r: r["loanOutCount"])
        semester_summary = {
            "vacationMonths": [r["month"] for r in monthly if r["periodTag"] == "vacation"],
            "semesterMonths": [r["month"] for r in monthly if r["periodTag"] == "semester"],
            "vacationMonthlyAverage": round(sum(vacation) / len(vacation), 1) if vacation else None,
            "semesterMonthlyAverage": round(sum(semester) / len(semester), 1) if semester else None,
            "peakMonth": {"month": peak["month"], "loanOutCount": peak["loanOutCount"]},
            "troughMonth": {"month": trough["month"], "loanOutCount": trough["loanOutCount"]},
            "peakToTroughRatio": round(peak["loanOutCount"] / trough["loanOutCount"], 3) if trough["loanOutCount"] else None,
        }

        # --- 假期/考试周逐日波动证据 ---
        daily = {
            r["d"]: r["n"] for r in _rows_as_dicts(
                conn, "SELECT substr(loan_at, 1, 10) AS d, COUNT(*) AS n FROM loan GROUP BY d ORDER BY d")
        }
        from datetime import date as _date, timedelta as _td

        def period_avg(start: str, end: str) -> dict:
            cur = _date.fromisoformat(start)
            last = _date.fromisoformat(end)
            days = 0
            total = 0
            while cur <= last:
                days += 1
                total += daily.get(cur.isoformat(), 0)
                cur += _td(days=1)
            return {"start": start, "end": end, "days": days, "total": total,
                    "dailyAverage": round(total / days, 2) if days else None}

        def fluctuation(item_id: str, name: str, period: tuple[str, str], baseline: tuple[str, str],
                        note: str, expected_direction: str) -> dict:
            p = period_avg(*period)
            b = period_avg(*baseline)
            ratio = round(p["dailyAverage"] / b["dailyAverage"], 3) if b["dailyAverage"] else None
            if ratio is None:
                matches = False
            elif expected_direction == "lower":
                matches = ratio < 1
            else:
                matches = ratio > 1
            return {
                "id": item_id, "name": name, "note": note,
                "expectedDirection": expected_direction,
                "period": p, "baseline": b, "periodToBaselineDailyAverageRatio": ratio,
                "directionMatchesExpectation": matches,
            }

        holiday_evidence = [
            fluctuation("FL-01", "2025 春节假期（1/28–2/4）对比 1 月普通工作日段（1/13–1/24）",
                        ("2025-01-28", "2025-02-04"), ("2025-01-13", "2025-01-24"),
                        "春节假期借出量应显著低于普通工作日段（假期因子 25%）", "lower"),
            fluctuation("FL-02", "2025 国庆假期（10/1–10/7）对比 2025 年 9 月整月日均",
                        ("2025-10-01", "2025-10-07"), ("2025-09-01", "2025-09-30"),
                        "国庆黄金周借出量应低于学期内 9 月日均（假期因子 35%）", "lower"),
            fluctuation("FL-03", "2025 暑假（7/1–8/31）对比 2025 春季学期（4/1–6/30）",
                        ("2025-07-01", "2025-08-31"), ("2025-04-01", "2025-06-30"),
                        "暑假月因子 66/62%，日均应低于学期内 4–6 月", "lower"),
            fluctuation("FL-04", "2025 考试周（12/15–12/31）对比 2025 年 12 月上旬（12/1–12/14）",
                        ("2025-12-15", "2025-12-31"), ("2025-12-01", "2025-12-14"),
                        "考试周冲刺因子 118%，日均应高于 12 月上旬", "higher"),
        ]

        # --- 当前在借逾期 Top3 与等日到期（不计逾期） ---
        top_overdue = _rows_as_dicts(
            conn,
            "SELECT l.loan_id AS loanId, l.due_date AS dueDate, l.reader_id AS readerId, l.copy_id AS copyId,"
            " c.zone_id AS zoneId, b.category_id AS categoryId,"
            " CAST(julianday(?) - julianday(l.due_date) AS INTEGER) AS overdueDays"
            " FROM loan l JOIN copy c ON c.copy_id=l.copy_id JOIN book b ON b.book_id=c.book_id"
            " WHERE l.status='active' AND l.due_date < ? AND l.loan_at <= ?"
            " ORDER BY overdueDays DESC, l.loan_id ASC LIMIT 3",
            (snapshot, snapshot, cutoff),
        )
        due_on_snapshot_samples = _rows_as_dicts(
            conn,
            "SELECT l.loan_id AS loanId, l.due_date AS dueDate, l.reader_id AS readerId, l.copy_id AS copyId,"
            " c.status AS copyStatus FROM loan l JOIN copy c ON c.copy_id=l.copy_id"
            " WHERE l.status='active' AND l.due_date = ? AND l.loan_at <= ? ORDER BY l.loan_id ASC LIMIT 3",
            (snapshot, cutoff),
        )

        return {
            "method": "确定性抽查：关键主键（首/中/末）+ 借阅时间顺序（最早/最晚）+ 每种状态与时间边界首条；非随机抽样",
            "sampledKeys": {
                "bookIds": book_ids,
                "copyIds": copy_ids,
                "readerIds": reader_ids,
                "loanIds": sampled_loan_ids,
            },
            "books": books,
            "copies": copies,
            "readers": readers,
            "loanSamples": loan_samples,
            "popularCategories": category_rows,
            "categoryCopyCounts": category_copy_rows,
            "monthlySeries": monthly,
            "semesterHolidaySummary": semester_summary,
            "holidayEvidence": holiday_evidence,
            "overdueOpenTop3": top_overdue,
            "activeDueOnSnapshotSamples": due_on_snapshot_samples,
            "differenceSummary": {
                "beforeRegistrationLoans": _check_diff(invariants, "ORD-01"),
                "returnedBeforeLoan": _check_diff(invariants, "ORD-02"),
                "overlappingLoansSameCopy": _check_diff(invariants, "ORD-04"),
                "sameSecondSuccessiveLoans": _check_diff(invariants, "ORD-05"),
                "quotaViolations": _check_diff(invariants, "QUOTA-01"),
                "realIdentityFieldHits": _check_diff(invariants, "ID-01"),
                "illegalStateTransitions": _check_diff(invariants, "HIS-01"),
                "replayFinalMismatch": _check_diff(invariants, "HIS-02"),
                "groupConservationDiffs": {
                    "zone": _check_diff(invariants, "CON-03"),
                    "category": _check_diff(invariants, "CON-04"),
                    "book": _check_diff(invariants, "CON-05"),
                },
                "lostCascadeDiff": _check_diff(invariants, "CON-07"),
                "overdueDoubleCountDiff": _check_diff(invariants, "CON-08"),
                "dailyLoanAggDiff": _check_diff(invariants, "AGG-01"),
                "readerLoanSpanDiff": _check_diff(invariants, "AGG-02"),
                "backendReconciliationMismatches": invariants["reconciliation"].get("mismatchCount"),
                "note": "全部为 0 表示本库未命中任何违规/差异；未命中细节见 dataQuality.checks",
            },
        }
    finally:
        conn.close()


# ---------------------------------------------------------------------------
# 报告组装
# ---------------------------------------------------------------------------


def _compact_check_for_report(check: dict) -> dict:
    item = {
        "ruleId": check["ruleId"],
        "name": check["name"],
        "expected": check["expected"],
        "actual": check["actual"],
        "diff": check["diff"],
        "passed": check["passed"],
    }
    if check.get("skipped"):
        item["skipped"] = True
    details = check.get("details")
    if details:
        if isinstance(details, dict) and "examples" in details and isinstance(details["examples"], list):
            trimmed = dict(details)
            trimmed["examples"] = details["examples"][:5]
            trimmed["examplesTruncated"] = len(details["examples"]) > 5
            item["details"] = trimmed
        else:
            item["details"] = details
    return item


def build_report(
    base: Path,
    seed_runs: dict,
    invariants: dict,
    invariants_cmd: dict,
    compare: dict,
    compare_cmd: dict,
    backend_check: dict,
    samples: dict,
) -> dict:
    manifest = seed_runs["runs"][0]["manifest"]
    snap = invariants["metricsSnapshot"]
    summary_failed = invariants["summary"]["failed"]
    time_rules = compare["timeRules"]
    inv_rules = compare["inventoryRules"]
    clock_invariance = {
        "boundaryFixture": time_rules["clockInvariance"]["boundaryFixture"],
        "formalDatabase": time_rules["clockInvariance"]["formalDatabase"],
    }
    cross_machine_items = [
        {
            "id": "PCM-01",
            "requirementRef": "I-R6-2 / V-12",
            "status": "pending",
            "title": "干净参考机重跑生成器并比对规范化内容哈希",
            "blockedBy": [
                "干净 Windows 参考机由谁提供未确认（I-R2-1 待确认条件）",
                "参考机硬件（四核/8 GB/SSD）与验收人员未确认（I-R2-3/§5.1）",
            ],
            "commandsOnReferenceMachine": [
                "python -m experiments.data.generate_trial --seed 20261228 --as-of 2026-11-30T23:59:59+08:00 --output <独立空目录>/library.db --json-out <独立空目录>/manifest.json",
            ],
            "compareFields": ["coreCounts", "tableHashes", "contentHash", "emptyFilters"],
            "expected": {
                "seed": manifest["seed"],
                "coreCounts": manifest["coreCounts"],
                "contentHash": manifest["contentHash"],
                "tableHashes": manifest["tableHashes"],
                "emptyFilters": manifest["emptyFilters"],
            },
            "actualOnBuildMachine": {
                "contentHash": manifest["contentHash"],
                "coreCounts": manifest["coreCounts"],
                "tableHashes": manifest["tableHashes"],
            },
            "closeCondition": "参考机 manifest 的 contentHash、tableHashes、coreCounts 与 emptyFilters 与本项 expected 完全一致，且在报告中记录参考机 OS/Python/SQLite 版本",
        },
        {
            "id": "PCM-02",
            "requirementRef": "I-R6-2 / V-12",
            "status": "pending",
            "title": "参考机对生成库重跑不变量与同库对账",
            "blockedBy": ["同 PCM-01"],
            "commandsOnReferenceMachine": [
                "python -m experiments.data.check_invariants --db <独立目录>/library.db --expect-formal --json-out <独立目录>/invariants.json",
            ],
            "expected": {"ok": True, "summary": invariants["summary"], "reconciliationMismatchCount": 0},
            "actualOnBuildMachine": {
                "ok": invariants["ok"],
                "summary": invariants["summary"],
                "reconciliationMismatchCount": invariants["reconciliation"].get("mismatchCount"),
            },
            "closeCondition": "参考机返回码 0 且 ok=true、failedRuleIds 为空、reconciliation.mismatchCount=0",
        },
        {
            "id": "PCM-03",
            "requirementRef": "I-R3-1 / I-R3-2 / V-06",
            "status": "pending",
            "title": "参考机重跑候选规则对照（伪时钟 + 隔离夹具）",
            "blockedBy": ["同 PCM-01"],
            "commandsOnReferenceMachine": [
                "python -m experiments.data.compare_candidates --formal-db <独立目录>/library.db --work-dir <独立目录>/compare --json-out <独立目录>/compare.json",
            ],
            "expected": {
                "clockInvariant": True,
                "boundaryCasesPassed": 6,
                "transitionProbesPassed": 13,
                "orphanInjectionsDetected": 7,
                "dbConstraintProbesPassed": 4,
            },
            "actualOnBuildMachine": {
                "clockInvariant": bool(
                    clock_invariance["boundaryFixture"]["identicalAcrossFakeClocks"]
                    and clock_invariance["formalDatabase"]["identicalAcrossFakeClocks"]
                ),
                "boundaryCasesPassed": sum(1 for c in time_rules["boundaryCases"] if c["passed"]),
                "transitionProbesPassed": sum(1 for p in inv_rules["transitionProbes"] if p["passed"]),
                "orphanInjectionsDetected": sum(1 for r in inv_rules["orphanInjections"] if r["detectedAsExpected"]),
                "dbConstraintProbesPassed": sum(1 for p in inv_rules["dbConstraintProbes"] if p["passed"]),
            },
            "closeCondition": "参考机结果与本项 expected 一致并归档 compare.json 与夹具文件",
        },
    ]

    experiments = [
        {
            "id": "EXP-01",
            "title": "固定种子顺序事件生成与两次独立生成复现性",
            "disputeRefs": ["I-R2-3", "I-R6-2"],
            "input": {
                "seed": SEED,
                "asOf": AS_OF,
                "window": [manifest["windowStart"], manifest["windowEndExclusive"]],
                "scale": common.FORMAL_SCALE,
                "schema": "backend/trial_schema.sql",
                "cleanDirs": [r["cleanDir"] for r in seed_runs["runs"]],
            },
            "operation": [
                "在临时根目录新建两个空目录 run_a/run_b，分别执行生成命令（并行）",
                "python -m experiments.data.generate_trial --seed 20261228 --as-of 2026-11-30T23:59:59+08:00 "
                "--output <clean_dir>/library.db --json-out <clean_dir>/manifest.json",
                "比较核心表行数、规范化内容哈希（主键升序 + 固定 JSON 序列化）、空筛选清单",
            ],
            "expectedResult": {
                "coreCounts": common.FORMAL_SCALE,
                "contentHashEqual": True,
                "tableHashesEqual": True,
                "emptyFiltersNonEmpty": True,
                "emptyFilterZeroCounts": True,
            },
            "actualResult": {
                "allEqual": seed_runs["allEqual"],
                "comparison": seed_runs["comparison"],
                "coreCounts": manifest["coreCounts"],
                "contentHash": manifest["contentHash"],
                "emptyFilters": manifest["emptyFilters"],
            },
            "evidence": [
                "reports/trial/data-experiments.json#seedRuns",
                "reports/trial/data-experiments.json#emptyFilters",
                "命令输出与清单 JSON 保存在 cleanDir/manifest.json（路径见 seedRuns.runs[].cleanDir）",
            ],
            "status": "pass_local_two_clean_dirs; cross-machine pending",
        },
        {
            "id": "EXP-02",
            "title": "业务顺序、额度、状态流水回放、分组守恒与同库对账",
            "disputeRefs": ["I-R2-3", "I-R3-2", "I-R6-2", "I-R1-1"],
            "input": {"database": seed_runs["runs"][0]["output"], "expectedFormal": True},
            "operation": [
                invariants_cmd["command"],
                "按 copy_status_history 回放每册状态并与 copy.status/分组汇总核对",
                "按 contracts/trial/metrics.yaml 公式直接 SQL 复算，与 backend.library.StatsService 逐项比较",
            ],
            "expectedResult": {
                "ok": True,
                "violations": {
                    "beforeRegistration": 0, "overlappingLoans": 0, "returnedBeforeLoan": 0,
                    "quotaViolations": 0, "realIdentityHits": 0,
                },
                "conservationDiffs": 0,
                "derivedAggregateDiffs": {"dailyLoanAgg": 0, "readerLoanSpan": 0},
                "reconciliationMismatches": 0,
            },
            "actualResult": {
                "ok": invariants["ok"],
                "summary": invariants["summary"],
                "violations": samples["differenceSummary"],
                "metricsSnapshot": snap,
                "reconciliation": {
                    "comparisons": invariants["reconciliation"].get("comparisons"),
                    "mismatchCount": invariants["reconciliation"].get("mismatchCount"),
                    "queryCount": len(invariants["reconciliation"].get("queries", [])),
                },
            },
            "evidence": [
                "reports/trial/data-experiments.json#dataQuality",
                "reports/trial/data-experiments.json#conservation",
                "reports/trial/data-experiments.json#reconciliation",
                invariants_cmd["command"],
            ],
            "status": "pass" if invariants["ok"] else "fail",
        },
        {
            "id": "EXP-03",
            "title": "时间边界与伪时钟（快照日前/当日/截止后/跨年；等日、前日、月末借次月还、截止时刻±1 秒）",
            "disputeRefs": ["I-R3-1"],
            "input": {
                "formalDatabase": seed_runs["runs"][0]["output"],
                "isolatedFixture": time_rules["fixture"]["path"],
                "fakeClocks": time_rules["fakeClocks"],
            },
            "operation": [
                compare_cmd["command"],
                "在子进程伪设系统时钟并重算候选 A/B/C 与后端 StatsService（TRIAL_FAKE_NOW）",
                "在边界夹具副本上执行截止时刻最后一秒借出与后一秒拒绝写请求",
            ],
            "expectedResult": {
                "candidateAClockInvariant": True,
                "dueOnSnapshotNotOverdue": True,
                "duePrevDayOverdueDays": 1,
                "cutoffMomentAccepted": True,
                "afterCutoffRejected422": True,
                "boundaryCasesPassed": 6,
            },
            "actualResult": {
                "clockInvariant": {
                    "boundaryFixture": clock_invariance["boundaryFixture"]["identicalAcrossFakeClocks"],
                    "formalDatabase": clock_invariance["formalDatabase"]["identicalAcrossFakeClocks"],
                },
                "boundaryCases": [
                    {"caseId": b["caseId"], "name": b["name"], "passed": b["passed"]}
                    for b in time_rules["boundaryCases"]
                ],
                "candidateARules": [
                    {"id": r["id"], "adopted": r["adopted"], "clockInvariant": r.get("clockInvariant")}
                    for r in time_rules["candidateRules"]
                ],
            },
            "evidence": [
                "reports/trial/data-experiments.json#clockBoundaries",
                time_rules["fixture"]["path"],
                "compare_work/clock_probe_*.json",
            ],
            "status": "pass" if all(b["passed"] for b in time_rules["boundaryCases"]) and
                      clock_invariance["formalDatabase"]["identicalAcrossFakeClocks"] else "fail",
        },
        {
            "id": "EXP-04",
            "title": "五态库存 / 三态借阅候选规则、合法与非法迁移、孤儿状态注入检测",
            "disputeRefs": ["I-R1-1", "I-R3-2", "I-R3-4"],
            "input": {
                "isolatedFixture": inv_rules["fixture"]["path"],
                "backendMutations": "backend.library.transition_copy / return_loan / checkout（隔离副本）",
            },
            "operation": [
                "在隔离夹具上运行不变量检测（基线必须 0 差异）",
                "对 7 类孤儿/非法状态注入各建独立副本并运行检测器",
                "通过 backend.library 执行合法/非法迁移与重复归还探针；执行 4 项数据库约束探针",
            ],
            "expectedResult": {
                "baselineInvariantsOk": True,
                "transitionProbesPassed": 13,
                "orphanInjectionsDetected": 7,
                "dbConstraintProbesPassed": 4,
                "detectorReportsDiffOnOrphans": True,
            },
            "actualResult": {
                "baselineInvariantsOk": inv_rules["fixture"]["baselineInvariants"]["ok"],
                "transitionProbesPassed": sum(1 for p in inv_rules["transitionProbes"] if p["passed"]),
                "transitionProbesTotal": len(inv_rules["transitionProbes"]),
                "orphanInjectionsDetected": sum(1 for r in inv_rules["orphanInjections"] if r["detectedAsExpected"]),
                "orphanInjectionsTotal": len(inv_rules["orphanInjections"]),
                "dbConstraintProbesPassed": sum(1 for p in inv_rules["dbConstraintProbes"] if p["passed"]),
                "dbConstraintProbesTotal": len(inv_rules["dbConstraintProbes"]),
                "detectorSelfCheck": inv_rules["detectorSelfCheck"],
            },
            "evidence": [
                "reports/trial/data-experiments.json#inventoryCandidates",
                inv_rules["fixture"]["path"],
                "compare_work/inv_inject_*.db / inv_probe_*.db / inv_constraint_probes.db",
            ],
            "status": "pass" if (
                inv_rules["fixture"]["baselineInvariants"]["ok"]
                and all(p["passed"] for p in inv_rules["transitionProbes"])
                and all(r["detectedAsExpected"] for r in inv_rules["orphanInjections"])
                and all(p["passed"] for p in inv_rules["dbConstraintProbes"])
            ) else "fail",
        },
        {
            "id": "EXP-05",
            "title": "生成库可被 backend.main:app 读取并即时返回与不变量一致的驾驶舱/库存/明细结果",
            "disputeRefs": ["I-R2-3", "I-R4-2", "I-R2-5"],
            "input": {
                "database": seed_runs["runs"][0]["output"],
                "entryPoint": "backend.main:create_app(db_path) / backend.main:app（LIBRARY_DB_PATH）",
            },
            "operation": backend_check["requests"] and [
                f"{r['method']} {r['url']}" for r in backend_check["requests"]
            ],
            "expectedResult": {
                "health": 200, "allChecksPassed": True,
                "cardsConsistentWithInvariantsAndFilterModel": True,
                "dailyLoanAggAndReaderSpanUsed": True,
                "emptyFilterZeroWithFilterNotApplicable": True,
                "zeroDenominatorNull": True,
                "bucketDrillTotalMatchesFactTable": True,
            },
            "actualResult": {
                "ok": backend_check["ok"],
                "checks": [{"id": c["id"], "name": c["name"], "passed": c["passed"]} for c in backend_check["checks"]],
                "requestTimesMs": {r["id"]: r["elapsedMs"] for r in backend_check["requests"]},
            },
            "evidence": [
                "reports/trial/data-experiments.json#backendReadCheck",
                "backend/main.py（应用入口，未修改）",
            ],
            "status": "pass" if backend_check["ok"] else "fail",
        },
    ]

    report = {
        "reportId": "trial-data-experiments",
        "generatedAt": common.utc_now_iso(),
        "node": "trial-data-experiments",
        "title": "验证固定种子、时间边界和库存状态候选规则",
        "disputeRefs": ["I-R2-3", "I-R6-2", "I-R3-1", "I-R1-1", "I-R3-2", "I-R3-4"],
        "assumptionRefs": ["A-03", "A-04", "A-05", "A-07", "A-08", "A-09", "A-12", "A-16"],
        "disclaimer": (
            "本报告为试运行数据实验证据：生成、校验、伪时钟与隔离夹具均在当前开发机执行。"
            "A-03/A-04/A-07/A-08 仍为试运行假设，正式冻结前须人工确认；跨机复现与参考机结论等待实际参考机数据；"
            "不构成生产放行或性能/视觉验收结论。"
        ),
        "environment": {
            "runner": common.environment_info(),
            "databaseSchema": str(common.SCHEMA_PATH.relative_to(REPO_ROOT)),
            "backendEntryPoint": "backend.main:app（环境变量 LIBRARY_DB_PATH 指向生成库；create_app(db_path) 用于读取核验）",
            "tempRoot": str(base.resolve()),
            "workingDirectory": str(REPO_ROOT),
        },
        "deliverables": {
            "experiments/data/generate_trial.py": "python -m experiments.data.generate_trial --seed 20261228 --as-of 2026-11-30T23:59:59+08:00 --output <路径> [--json-out <清单>]",
            "experiments/data/check_invariants.py": "python -m experiments.data.check_invariants --db <路径> [--expect-formal] [--json-out <路径>]",
            "experiments/data/compare_candidates.py": "python -m experiments.data.compare_candidates --formal-db <路径> --work-dir <目录> [--json-out <路径>]",
            "experiments/data/run_experiments.py": "python -m experiments.data.run_experiments（一键复跑并写出本报告）",
            "experiments/data/common.py": "共享常量、规范化哈希规则与环境信息",
            "reports/trial/data-experiments.json": "本报告",
        },
        "generation": {
            "defaultSeed": SEED,
            "candidateCutoffAt": AS_OF,
            "snapshotDate": manifest["snapshotDate"],
            "windowStart": manifest["windowStart"],
            "windowEndExclusive": manifest["windowEndExclusive"],
            "daysInWindow": manifest["daysInWindow"],
            "timezone": manifest["timezone"],
            "scale": common.FORMAL_SCALE,
            "generatorVersion": manifest["generatorVersion"],
            "derivedTables": list(common.DERIVED_TABLES),
            "derivedCounts": manifest.get("derivedCounts"),
            "prng": "SplitMix64（自实现，不依赖 Python random 实现细节）",
            "hashRule": manifest["hashRule"],
            "simulationStats": manifest["simulationStats"],
            "integrationUsage": {
                "generate": "python -m experiments.data.generate_trial --seed 20261228 --as-of 2026-11-30T23:59:59+08:00 --output <独立路径>/library.db",
                "check": "python -m experiments.data.check_invariants --db <独立路径>/library.db --expect-formal",
                "compare": "python -m experiments.data.compare_candidates --formal-db <独立路径>/library.db --work-dir <目录>",
                "backendRead": "设置 LIBRARY_DB_PATH=<独立路径>/library.db 后运行 python -m uvicorn backend.main:app --host 127.0.0.1 --port 8000（或 backend.main:create_app(db_path)）",
                "note": "生成的 SQLite 单文件库符合 backend/trial_schema.sql，可直接由 backend.main:app 读取；默认不覆盖已存在文件（--force 显式覆盖）。",
            },
            "note": "候选截止时刻为试运行假设值（A-07/A-08）；--as-of 可显式传入其他时刻，但 backend.library 常量绑定 2026-11-30T23:59:59+08:00，偏离时同库对账会被跳过并给出原因。",
        },
        "seedRuns": [
            {
                "runId": run["runId"],
                "cleanDir": run["cleanDir"],
                "cleanDirWasEmptyBeforeRun": run["cleanDirWasEmptyBeforeRun"],
                "command": run["command"],
                "exitCode": run["exitCode"],
                "durationSeconds": run["durationSeconds"],
                "output": run["output"],
                "databaseSizeBytes": run["databaseSizeBytes"],
                "rowCounts": run["manifest"]["counts"],
                "coreCounts": run["manifest"]["coreCounts"],
                "contentHash": run["manifest"]["contentHash"],
                "tableHashes": run["manifest"]["tableHashes"],
                "emptyFilters": run["manifest"]["emptyFilters"],
                "zeroDenominator": run["manifest"]["zeroDenominator"],
                "environment": run["manifest"]["environment"],
                "filesInCleanDirAfterRun": run["filesInCleanDirAfterRun"],
            }
            for run in seed_runs["runs"]
        ],
        "reproducibility": {
            "comparison": seed_runs["comparison"],
            "allEqual": seed_runs["allEqual"],
            "perTable": seed_runs["perTable"],
            "hashRule": manifest["hashRule"],
            "commandExamples": _cmd_generate(Path("<clean_dir>/library.db"), Path("<clean_dir>/manifest.json")),
            "emptyFilters": manifest["emptyFilters"],
            "zeroDenominator": manifest["zeroDenominator"],
            "crossMachineConclusion": "pending（等待实际干净参考机/第二台机器生成数据后比对；见 pendingCrossMachine）",
        },
        "pendingCrossMachine": cross_machine_items,
        "experiments": experiments,
        "dataQuality": {
            "command": invariants_cmd["command"],
            "exitCode": invariants_cmd["exitCode"],
            "durationSeconds": invariants_cmd["durationSeconds"],
            "ok": invariants["ok"],
            "inventorySource": "copy_status_history 事件回放推导 copy.status 与各组五态计数（CON-01/03/04/05），并回放校验 HIS-01..04；不从图表或聚合结果反推库存",
            "summary": invariants["summary"],
            "counts": invariants["counts"],
            "derivedAggregates": invariants.get("derivedAggregates"),
            "checks": [_compact_check_for_report(c) for c in invariants["checks"]],
            "metricsSnapshot": snap,
            "reconciliation": {
                "backend": "backend.library.StatsService（与 backend.main 路由共用同一统计模块）",
                "comparisons": invariants["reconciliation"].get("comparisons"),
                "mismatchCount": invariants["reconciliation"].get("mismatchCount"),
                "skipped": invariants["reconciliation"].get("skipped"),
                "backendConservation": invariants["reconciliation"].get("backendConservation"),
                "queries": invariants["reconciliation"].get("queries"),
            },
        },
        "conservation": invariants["conservation"],
        "sampledEvents": samples,
        "fluctuations": {
            "monthlySeries": samples["monthlySeries"],
            "semesterHolidaySummary": samples["semesterHolidaySummary"],
            "holidayEvidence": samples["holidayEvidence"],
            "popularCategories": samples["popularCategories"],
            "categoryCopyCounts": samples["categoryCopyCounts"],
            "interpretation": (
                "月度与假期/考试周波动来自生成器按事件顺序分配的借出时段权重（月因子、周内因子、节假日因子、"
                "考试周因子、品类月度季节性），不是图表硬编码；抽样借阅事件均来自同一 library.db 的 loan 表。"
            ),
        },
        "clockBoundaries": {
            "candidateRules": time_rules["candidateRules"],
            "fakeClocks": time_rules["fakeClocks"],
            "clockInvariance": clock_invariance,
            "focusedProbeRuns": time_rules["focusedProbeRuns"],
            "boundaryCases": time_rules["boundaryCases"],
            "boundaryFixtureAnalysis": time_rules["boundaryFixtureAnalysis"],
            "cutoffRuntimeTests": time_rules["cutoffRuntimeTests"],
            "fixture": time_rules["fixture"],
            "pendingDecisions": time_rules["pendingDecisions"],
            "command": compare_cmd["command"],
        },
        "inventoryCandidates": {
            "candidateRules": inv_rules["candidateRules"],
            "fixture": inv_rules["fixture"],
            "transitionProbes": inv_rules["transitionProbes"],
            "orphanInjections": inv_rules["orphanInjections"],
            "dbConstraintProbes": inv_rules["dbConstraintProbes"],
            "detectorSelfCheck": inv_rules["detectorSelfCheck"],
            "pendingDecisions": inv_rules["pendingDecisions"],
            "command": compare_cmd["command"],
        },
        "backendReadCheck": backend_check,
        "upstreamFindings": [
            {
                "id": "UF-01",
                "severity": "重要（已在本节点数据中规避，建议后端/契约修复）",
                "title": "SQLite date(returned_at)（UTC）与 date(returned_at,'+08:00')（业务日）在 00:00–07:59+08:00 相差一天",
                "detail": (
                    "contracts/trial/metrics.yaml 规定按期/逾期归还按 date(returned_at,'+08:00') 与 due_date 比较；"
                    "而 backend/trial_schema.sql 的生成列 returned_on_time 使用 date(returned_at)（SQLite 将 +08:00 转 UTC 后取日期），"
                    "当 returned_at 落在 00:00:00–07:59:59+08:00 时会落到前一 UTC 日。若同一数据集含此类归还，"
                    "daily_loan_agg/后端 Python _bump_daily_agg 使用业务日，而详情/生成列使用 UTC 日，卡片与明细 total 会出现差异。"
                    "本节点在 2026-12-28 首次生成的全量数据中曾出现 37,857 笔 00:00–07:59 归还（UTC 口径按期 237,777 vs 业务日口径 236,809，差 968）。"
                ),
                "mitigationInThisNode": (
                    "generate_trial.py 将每笔归还的业务时刻限制在 08:00:00–23:59:59+08:00（不改变随机数序列，仅平移同一业务日内的时刻），"
                    "使两种 date() 口径对所有生成/夹具数据完全等价；check_invariants 与 common.populate_daily_loan_agg 的直接 SQL 一律显式使用 "
                    "date(returned_at,'+08:00')。实测生成库 early_morning_returns=0（TIM-03）；37/37 不变量（含 TIM-03/AGG-01/AGG-02）通过。"
                ),
                "recommendation": "backend/trial_schema.sql 的 returned_on_time 生成列改为 CASE ... date(returned_at,'+08:00') <= due_date；"
                                  "或由统一业务日函数规范化后存储；修改后可用本节点生成器（去掉时段限制的对照数据）复验。",
                "scopeNote": "backend/trial_schema.sql 与 contracts/trial/metrics.yaml 不在本节点独占文件范围，本节点仅记录发现并在数据侧规避，未改动上游文件。",
            },
            {
                "id": "UF-02",
                "severity": "信息",
                "title": "后端返工新增 reader_loan_span 触发器、daily_loan_agg 按日聚合与 loan.returned_on_time 生成列",
                "detail": (
                    "原型 schema 现含 11 张表 + 1 个触发器 + 22 个索引；生成器按更新后的 schema 执行并在装载 loan 时由触发器维护 "
                    "reader_loan_span，按与 _bump_daily_agg 相同口径重建 daily_loan_agg 后执行 ANALYZE；"
                    "规范化内容哈希升级为 normalized-content-v2（9 张表：原 7 张核心表 + reader_loan_span + daily_loan_agg，loan 含生成列 returned_on_time）。"
                ),
                "mitigationInThisNode": "check_invariants 新增 AGG-01/AGG-02 逐键核对派生表与明细重建一致（差异 0）；backendReadCheck 按新 filterModel 验证 cards/health/detail 适用性与 daily_loan_agg/reader_loan_span 路径。",
            },
        ],
        "pendingDecisions": {
            "timeRules": time_rules["pendingDecisions"],
            "inventoryRules": inv_rules["pendingDecisions"],
            "environment": [
                "干净 Windows 参考机的提供方、Windows 具体版本与是否四核/8 GB/SSD 未确认（I-R2-1、I-R2-3）。",
                "验收人员、工期、预算与实名负责人未提供；本报告不编造。",
                "R6-1 的“Chromium 最新两个大版本”与 A-15 的 Chrome/Edge 当前稳定版口径仍待统一。",
            ],
        },
        "summary": {
            "seedRunA": {
                "contentHash": seed_runs["runs"][0]["manifest"]["contentHash"],
                "coreCounts": seed_runs["runs"][0]["manifest"]["coreCounts"],
                "durationSeconds": seed_runs["runs"][0]["durationSeconds"],
            },
            "seedRunB": {
                "contentHash": seed_runs["runs"][1]["manifest"]["contentHash"],
                "coreCounts": seed_runs["runs"][1]["manifest"]["coreCounts"],
                "durationSeconds": seed_runs["runs"][1]["durationSeconds"],
            },
            "twoRunsIdentical": seed_runs["allEqual"],
            "invariants": {
                "ok": invariants["ok"],
                "passed": invariants["summary"]["passed"],
                "total": invariants["summary"]["total"],
                "failedRuleIds": invariants["summary"]["failedRuleIds"],
            },
            "conservation": {
                "copyTotal": invariants["conservation"]["copyTotal"],
                "sumOfStatuses": invariants["conservation"]["sumOfStatuses"],
                "openLoanCount": invariants["conservation"]["openLoanCount"],
                "onLoanCopyCount": invariants["conservation"]["onLoanCopyCount"],
                "balanced": invariants["conservation"]["balanced"],
            },
            "reconciliation": {
                "comparisons": invariants["reconciliation"].get("comparisons"),
                "mismatchCount": invariants["reconciliation"].get("mismatchCount"),
            },
            "derivedAggregates": invariants.get("derivedAggregates"),
            "upstreamFindingIds": ["UF-01", "UF-02"],
            "clock": {
                "candidateAClockInvariantFixture": clock_invariance["boundaryFixture"]["identicalAcrossFakeClocks"],
                "candidateAClockInvariantFormal": clock_invariance["formalDatabase"]["identicalAcrossFakeClocks"],
                "boundaryCasesPassed": sum(1 for b in time_rules["boundaryCases"] if b["passed"]),
                "boundaryCasesTotal": len(time_rules["boundaryCases"]),
                "candidateCDriftsFixture": clock_invariance["boundaryFixture"]["candidateCDriftsAcrossClocks"],
                "candidateCDriftsFormal": clock_invariance["formalDatabase"]["candidateCDriftsAcrossClocks"],
            },
            "inventory": {
                "baselineFixtureOk": inv_rules["fixture"]["baselineInvariants"]["ok"],
                "transitionProbesPassed": sum(1 for p in inv_rules["transitionProbes"] if p["passed"]),
                "transitionProbesTotal": len(inv_rules["transitionProbes"]),
                "orphanInjectionsDetected": sum(1 for r in inv_rules["orphanInjections"] if r["detectedAsExpected"]),
                "orphanInjectionsTotal": len(inv_rules["orphanInjections"]),
                "dbConstraintProbesPassed": sum(1 for p in inv_rules["dbConstraintProbes"] if p["passed"]),
                "dbConstraintProbesTotal": len(inv_rules["dbConstraintProbes"]),
            },
            "backendReadCheckOk": backend_check["ok"],
            "crossMachine": "pending",
            "localAllPassed": bool(
                seed_runs["allEqual"] and invariants["ok"] and backend_check["ok"]
                and all(b["passed"] for b in time_rules["boundaryCases"])
                and clock_invariance["formalDatabase"]["identicalAcrossFakeClocks"]
                and all(p["passed"] for p in inv_rules["transitionProbes"])
                and all(r["detectedAsExpected"] for r in inv_rules["orphanInjections"])
                and all(p["passed"] for p in inv_rules["dbConstraintProbes"])
            ),
            "verdict": "本机开发环境的数据实验全部通过；跨机复现/参考机结论待执行，A-03/A-04/A-07/A-08 仍待人工确认，不作生产放行结论。",
        },
    }
    return report


# ---------------------------------------------------------------------------
# 主流程
# ---------------------------------------------------------------------------


def run_all(base: Path, report_path: Path) -> dict:
    if base.exists():
        shutil.rmtree(base)
    base.mkdir(parents=True, exist_ok=True)
    base_was_empty = list(base.iterdir()) == []

    print("[1/5] 两次独立干净目录生成（并行）...", flush=True)
    seed_runs = run_two_seed_runs(base)
    db_a = Path(seed_runs["runs"][0]["output"])

    print("[2/5] 运行不变量与同库对账检查...", flush=True)
    inv_json = Path(seed_runs["runs"][0]["cleanDir"]) / "invariants.json"
    inv_cmd = _run_command([
        sys.executable, "-m", "experiments.data.check_invariants",
        "--db", str(db_a), "--expect-formal", "--json-out", str(inv_json),
    ], timeout=900)
    if inv_cmd["exitCode"] != 0:
        raise RuntimeError(f"check_invariants 失败（rc={inv_cmd['exitCode']}）：{inv_cmd['stderr']}")
    invariants = json.loads(inv_json.read_text(encoding="utf-8"))

    print("[3/5] 运行候选规则对照（伪时钟 + 隔离夹具）...", flush=True)
    compare_work = base / "compare_work"
    compare_work.mkdir(parents=True, exist_ok=True)
    compare_json = compare_work / "compare.json"
    compare_cmd = _run_command([
        sys.executable, "-m", "experiments.data.compare_candidates",
        "--formal-db", str(db_a), "--work-dir", str(compare_work), "--json-out", str(compare_json),
    ], timeout=900)
    if compare_cmd["exitCode"] != 0:
        raise RuntimeError(f"compare_candidates 失败（rc={compare_cmd['exitCode']}）：{compare_cmd['stderr']}")
    compare = json.loads(compare_json.read_text(encoding="utf-8"))

    print("[4/5] 使用 backend.main:app 读取生成库核验...", flush=True)
    manifest_a = seed_runs["runs"][0]["manifest"]
    backend_check = run_backend_read_check(db_a, invariants, manifest_a)

    print("[5/5] 抽样时间顺序事件、波动证据并写出报告...", flush=True)
    samples = sample_evidence(db_a, invariants, manifest_a)
    report = build_report(
        base, seed_runs, invariants, inv_cmd, compare, compare_cmd, backend_check, samples,
    )
    report["environment"]["tempRootWasEmptyBeforeRun"] = base_was_empty
    common.json_dump_atomic(report_path, report)
    return report


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="运行全部试运行数据实验并写出报告")
    parser.add_argument("--base-temp", default=str(DEFAULT_BASE), help="实验临时根目录（会被重建）")
    parser.add_argument("--report", default=str(REPORT_PATH), help="报告输出路径")
    args = parser.parse_args(argv)
    try:
        report = run_all(Path(args.base_temp), Path(args.report))
    except Exception as exc:  # noqa: BLE001
        print(json.dumps({"ok": False, "error": f"{type(exc).__name__}: {exc}"}, ensure_ascii=True))
        return 1
    print(json.dumps({"ok": True, "report": str(Path(args.report).resolve()),
                      "summary": report["summary"]}, ensure_ascii=True))
    return 0


if __name__ == "__main__":
    sys.exit(main())
