"""独立 SQL 对账与即时一致实验（tests/trial_integration/test_reconciliation.py）。

覆盖（交付要求 / I-R2-5 / I-R4-2 / 修订契约 Q01..Q29）：
- 执行 contracts/trial/metrics.yaml controlExpectedByQuery 的全部 Q01..Q29 查询案例
  （卡片 metricIds 分组、FILTER_NOT_APPLICABLE 逐条目语义、health 零分母、趋势 totals、
  热力图 zoneId、排行 categoryId、库存分组与 422、明细 bucket/bucketEnd/weekday/status
  下钻、比率不可下钻、空组合等），逐条与真实 API 比对；
- 固定抽样种子 20261228：19 个在试指标 × 筛选场景，按指标字典 filters 适用性矩阵
  独立判定“应计算 / 应 FILTER_NOT_APPLICABLE”，可计算项与独立 SQL 直查比对；
- 图表合计 ↔ 卡片 ↔ 同筛选明细 total 三方对账（heatmap / rankings / trend /
  inventory 与 cards、details），差值不为 0 即判失败（RC-5/RC-6 跨图口径）；
- I-R4-2 即时一致：借出成功后首个查询、归还成功后首个查询，均在无补偿任务的
  同一进程读取库存汇总与同筛选明细，断言首查即包含该次事务提交；并以
  “滞后汇总夹具”作对照，确认差异检测能识别滞后。

运行（仓库根目录）::

    python -m pytest tests/trial_integration/test_reconciliation.py -q
"""

from __future__ import annotations

import json
import random
import sys
from decimal import ROUND_HALF_UP, Decimal
from pathlib import Path

import httpx
import pytest
import yaml

REPO_ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO_ROOT))

from backend import library, seed_trial  # noqa: E402
from backend.devserver import TrialServer  # noqa: E402

API = "/api/v1"
AS_OF = library.AS_OF
SNAPSHOT_DATE = library.SNAPSHOT_DATE
SAMPLE_SEED = 20261228

with (REPO_ROOT / "contracts" / "trial" / "metrics.yaml").open(encoding="utf-8") as fh:
    _METRICS = yaml.safe_load(fh)

QUERY_CASES = _METRICS["controlExpectedByQuery"]
METRIC_DEFS = {m["id"]: m for m in _METRICS["metrics"]}
METRIC_CLASSES = {m["id"]: m["class"] for m in _METRICS["metrics"]}
METRIC_FILTERS = {m["id"]: m["filters"] for m in _METRICS["metrics"]}

ALL_METRICS = [m["id"] for m in _METRICS["metrics"]]
COUNT_METRICS = [m for m in ALL_METRICS if METRIC_CLASSES[m] in
                 ("additive_count", "distinct_count", "point_in_time_stock")
                 and m not in ("copy_status_count", "reader_type_count")]
RATIO_METRICS = [m for m in ALL_METRICS if METRIC_CLASSES[m] == "ratio"]
DICT_METRICS = ["copy_status_count", "reader_type_count"]

# 独立复算场景（不传窗口 → endDate 默认 2026-12-01；覆盖维度组合与空态/零分母）
SCENARIOS = [
    {"name": "S1 默认窗口（不传参）", "params": {}},
    {"name": "S2 全局 2026-11 窗口", "params": {"startDate": "2026-11-01", "endDate": "2026-12-01"}},
    {"name": "S3 阅览区 Z01 + 窗口", "params": {"startDate": "2026-11-01", "endDate": "2026-12-01", "zoneId": "Z01"}},
    {"name": "S4 分类 C01 + 窗口", "params": {"startDate": "2026-11-01", "endDate": "2026-12-01", "categoryId": "C01"}},
    {"name": "S5 分类 C02 + 窗口", "params": {"startDate": "2026-11-01", "endDate": "2026-12-01", "categoryId": "C02"}},
    {"name": "S6 读者类型 student + 窗口", "params": {"startDate": "2026-11-01", "endDate": "2026-12-01", "readerType": "student"}},
    {"name": "S7 合法无结果组合（空态）", "params": {"startDate": "2026-11-01", "endDate": "2026-12-01",
                                                  "zoneId": "Z02", "categoryId": "C01", "readerType": "staff"}},
    {"name": "S8 零馆藏阅览区 Z03", "params": {"zoneId": "Z03"}},
    {"name": "S9 阅览区 Z01（不传窗口）", "params": {"zoneId": "Z01"}},
]
WINDOW_KEYS = ("startDate", "endDate")
HEALTH_FAMILY = ("on_loan_rate", "overdue_open_rate", "return_on_time_rate")
CARD_FAMILY = tuple(m for m in ALL_METRICS if m not in
                    ("copy_status_count", "category_loan_count", *HEALTH_FAMILY))

# 图表合计 ↔ 卡片 ↔ 同筛选明细 total 对账组合（RC-5/RC-6 跨图口径）
AGG_CHECKS = [
    {"id": "AGG-heatmap.total", "chart": "heatmap", "card": "loan_out_count",
     "detail": "loan_out_count", "scenarios": [1, 2, 3, 4]},
    {"id": "AGG-ranking.total", "chart": "ranking", "card": "category_loan_count",
     "detail": "category_loan_count", "scenarios": [1, 2, 3]},
    {"id": "AGG-trend.loanOut", "chart": "trend.loanOutCount", "card": "loan_out_count",
     "detail": "loan_out_count", "scenarios": [1, 2, 4, 5, 6]},
    {"id": "AGG-trend.return", "chart": "trend.returnCount", "card": "return_count",
     "detail": "return_count", "scenarios": [1, 2, 4]},
    {"id": "AGG-inventory.copyTotal", "chart": "inventory.copyTotal", "card": "copy_total",
     "detail": "copy_total", "scenarios": [0, 8]},
    {"id": "AGG-inventory.statusSum", "chart": "inventory.statusSum", "card": "copy_status_count",
     "detail": "copy_status_count", "scenarios": [0, 8]},
]


# ---------------------------------------------------------------------------
# 独立 SQL 复算（不引用 backend.library 的统计实现）
# ---------------------------------------------------------------------------


def _dims_sql(f: dict, params: dict, *, with_reader: bool = True) -> list[str]:
    clauses = []
    if f.get("zoneId"):
        clauses.append("c.zone_id = :zoneId")
        params.setdefault("zoneId", f["zoneId"])
    if f.get("categoryId"):
        clauses.append("b.category_id = :categoryId")
        params.setdefault("categoryId", f["categoryId"])
    if f.get("readerType") and with_reader:
        clauses.append("r.reader_type = :readerType")
        params.setdefault("readerType", f["readerType"])
    return clauses


def _window(column: str, f: dict, params: dict) -> str:
    clauses = [f"{column} <= :asOf"]
    params["asOf"] = AS_OF
    if f.get("startDate"):
        clauses.insert(0, f"{column} >= :startDate")
        params.setdefault("startDate", f["startDate"])
    clauses.append(f"{column} < :endDate")
    params.setdefault("endDate", f.get("endDate") or "2026-12-01")
    return " AND ".join(clauses)


_LOAN_FROM = ("FROM loan l JOIN copy c ON c.copy_id = l.copy_id "
              "JOIN book b ON b.book_id = c.book_id "
              "JOIN reader r ON r.reader_id = l.reader_id")


def sql_count(conn, metric_id: str, f: dict) -> int:
    """按指标字典定义独立重算可加/去重/时点计数（与 StatsService 无共享代码）。"""
    spec = METRIC_FILTERS[metric_id]
    params: dict = {}
    if metric_id == "copy_total":
        params["asOf"] = AS_OF
        where = " AND ".join(["c.registered_at <= :asOf", *_dims_sql(f, params, with_reader=False)])
        sql = f"SELECT COUNT(*) FROM copy c JOIN book b ON b.book_id = c.book_id WHERE {where}"
    elif metric_id == "on_loan_copy_count":
        params["asOf"] = AS_OF
        where = " AND ".join(["c.status = 'on_loan'", "c.registered_at <= :asOf", *_dims_sql(f, params)])
        sql = f"SELECT COUNT(*) FROM copy c JOIN book b ON b.book_id = c.book_id WHERE {where}"
    elif metric_id == "open_loan_count":
        params["asOf"] = AS_OF
        where = " AND ".join(["l.status = 'active'", "l.loan_at <= :asOf", *_dims_sql(f, params)])
        sql = f"SELECT COUNT(DISTINCT l.loan_id) {_LOAN_FROM} WHERE {where}"
    elif metric_id == "overdue_open_loan_count":
        params.update({"snapshot": SNAPSHOT_DATE, "asOf": AS_OF})
        where = " AND ".join(["l.status = 'active'", "l.due_date < :snapshot",
                              "l.loan_at <= :asOf", *_dims_sql(f, params)])
        sql = f"SELECT COUNT(DISTINCT l.loan_id) {_LOAN_FROM} WHERE {where}"
    elif metric_id == "overdue_open_reader_count":
        params.update({"snapshot": SNAPSHOT_DATE, "asOf": AS_OF})
        where = " AND ".join(["l.status = 'active'", "l.due_date < :snapshot",
                              "l.loan_at <= :asOf", *_dims_sql(f, params)])
        sql = f"SELECT COUNT(DISTINCT l.reader_id) {_LOAN_FROM} WHERE {where}"
    elif metric_id == "loan_out_count":
        where = " AND ".join([_window("l.loan_at", f, params), *_dims_sql(f, params)])
        sql = f"SELECT COUNT(DISTINCT l.loan_id) {_LOAN_FROM} WHERE {where}"
    elif metric_id == "return_count":
        where = " AND ".join([_window("l.returned_at", f, params), "l.status = 'returned'",
                              *_dims_sql(f, params)])
        sql = f"SELECT COUNT(DISTINCT l.loan_id) {_LOAN_FROM} WHERE {where}"
    elif metric_id == "returned_on_time_count":
        extra = "l.status = 'returned' AND substr(l.returned_at, 1, 10) <= l.due_date"
        where = " AND ".join([_window("l.returned_at", f, params), extra, *_dims_sql(f, params)])
        sql = f"SELECT COUNT(DISTINCT l.loan_id) {_LOAN_FROM} WHERE {where}"
    elif metric_id == "overdue_returned_count":
        extra = "l.status = 'returned' AND substr(l.returned_at, 1, 10) > l.due_date"
        where = " AND ".join([_window("l.returned_at", f, params), extra, *_dims_sql(f, params)])
        sql = f"SELECT COUNT(DISTINCT l.loan_id) {_LOAN_FROM} WHERE {where}"
    elif metric_id == "active_reader_count":
        where = " AND ".join([_window("l.loan_at", f, params), *_dims_sql(f, params)])
        sql = f"SELECT COUNT(DISTINCT l.reader_id) {_LOAN_FROM} WHERE {where}"
    elif metric_id == "category_loan_count":
        where = " AND ".join([_window("l.loan_at", f, params), *_dims_sql(f, params)])
        sql = f"SELECT COUNT(DISTINCT l.loan_id) {_LOAN_FROM} WHERE {where}"
    elif metric_id in ("damaged_event_count", "lost_event_count"):
        status = "damaged" if metric_id == "damaged_event_count" else "lost"
        where = " AND ".join([_window("h.business_at", f, params), f"h.to_status = '{status}'",
                              *_dims_sql(f, params, with_reader=False)])
        sql = ("SELECT COUNT(DISTINCT h.event_id) FROM copy_status_history h "
               "JOIN copy c ON c.copy_id = h.copy_id JOIN book b ON b.book_id = c.book_id "
               f"WHERE {where}")
    else:
        raise KeyError(metric_id)
    return conn.execute(sql, params).fetchone()[0]


def sql_status_counts(conn, f: dict) -> dict[str, int]:
    params: dict = {"asOf": AS_OF}
    where = " AND ".join(["c.registered_at <= :asOf", *_dims_sql(f, params, with_reader=False)])
    sql = (f"SELECT c.status, COUNT(*) FROM copy c JOIN book b ON b.book_id = c.book_id "
           f"WHERE {where} GROUP BY c.status")
    counts = {status: 0 for status in library.COPY_STATUSES}
    for status, n in conn.execute(sql, params):
        counts[status] = n
    return counts


def sql_reader_type_counts(conn, f: dict) -> dict[str, int]:
    params: dict = {"asOf": AS_OF}
    clauses = ["r.registered_at <= :asOf"]
    if f.get("readerType"):
        clauses.append("r.reader_type = :readerType")
        params["readerType"] = f["readerType"]
    sql = f"SELECT r.reader_type, COUNT(*) FROM reader r WHERE {' AND '.join(clauses)} GROUP BY r.reader_type"
    counts = {t: 0 for t in library.READER_TYPES}
    for rtype, n in conn.execute(sql, params):
        counts[rtype] = n
    return counts


def half_up4(numerator: int, denominator: int) -> float | None:
    if denominator == 0:
        return None
    value = Decimal(numerator) / Decimal(denominator)
    return float(value.quantize(Decimal("0.0001"), rounding=ROUND_HALF_UP))


def sql_metric(conn, metric_id: str, f: dict):
    """返回 (sql_value, applicable: bool)；比率返回 dict，字典指标返回 dict。"""
    spec = METRIC_FILTERS[metric_id]
    violated = []
    if spec.get("window") is False:
        violated += [k for k in WINDOW_KEYS if f.get(k)]
    for key in ("zoneId", "categoryId", "readerType"):
        if spec.get(key) is False and f.get(key):
            violated.append(key)
    if violated:
        return None, violated
    if metric_id == "copy_status_count":
        return sql_status_counts(conn, f), []
    if metric_id == "reader_type_count":
        return sql_reader_type_counts(conn, f), []
    if metric_id in RATIO_METRICS:
        num_den = {
            "on_loan_rate": ("on_loan_copy_count", "copy_total"),
            "overdue_open_rate": ("overdue_open_loan_count", "on_loan_copy_count"),
            "return_on_time_rate": ("returned_on_time_count", "return_count"),
            "loans_per_active_reader": ("loan_out_count", "active_reader_count"),
        }[metric_id]
        num = sql_count(conn, num_den[0], f)
        den = sql_count(conn, num_den[1], f)
        return {"numerator": num, "denominator": den, "value": half_up4(num, den)}, []
    return sql_count(conn, metric_id, f), []


# ---------------------------------------------------------------------------
# 夹具与便捷方法
# ---------------------------------------------------------------------------


class Trial:
    def __init__(self, db_path: Path):
        self.db_path = db_path
        seed_trial.seed_database(db_path)
        self.server = TrialServer(db_path).start()
        self.client = httpx.Client(base_url=self.server.base_url, timeout=60.0)

    def close(self) -> None:
        self.client.close()
        self.server.stop()

    def restart(self) -> None:
        self.client.close()
        self.server.stop()
        self.client = httpx.Client(base_url=self.server.start().base_url, timeout=60.0)

    def get(self, path: str, **params) -> httpx.Response:
        return self.client.get(path, params=params)

    def write(self, method: str, path: str, key: str, body: dict) -> httpx.Response:
        return self.client.request(method, path, json=body, headers={"Idempotency-Key": key})

    def sql(self, query: str, params: tuple = ()):
        conn = library.connect(self.db_path)
        try:
            return conn.execute(query, params).fetchall()
        finally:
            conn.close()

    def cards_map(self, **params) -> dict[str, dict]:
        """请求卡片族全部 14 个指标（其余 5 个指标经各自端点获取，见 metric_value）。"""
        query = {"metricIds": ",".join(m for m in ALL_METRICS if m in CARD_FAMILY), **params}
        data = self.get("/analytics/cards", **query).json()
        return {item["metricId"]: item for item in data["items"]}

    def health_map(self, **params) -> dict[str, dict]:
        query = {"metricIds": ",".join(HEALTH_FAMILY), **params}
        data = self.get("/analytics/health", **query).json()
        return {item["metricId"]: item for item in data["items"]}

    def metric_value(self, metric_id: str, **params):
        """按指标所属端点族取 API 实值：返回 (status, value, item_or_response)。"""
        if metric_id in CARD_FAMILY:
            item = self.cards_map(**params)[metric_id]
            return item["status"], item["value"], item
        if metric_id == "copy_status_count":
            detail = self.get("/analytics/details/copy_status_count", **params)
            if detail.status_code != 200:
                body = detail.json()
                if detail.status_code == 422 and body.get("error", {}).get("code") == "FILTER_NOT_APPLICABLE":
                    return "FILTER_NOT_APPLICABLE", None, body
                return "HTTP_" + str(detail.status_code), None, body
            data = detail.json()
            return "OK", data["total"], data
        if metric_id == "category_loan_count":
            resp = self.get("/analytics/rankings/categories", **params)
            if resp.status_code != 200:
                body = resp.json()
                if resp.status_code == 422 and body.get("error", {}).get("code") == "FILTER_NOT_APPLICABLE":
                    return "FILTER_NOT_APPLICABLE", None, body
                return "HTTP_" + str(resp.status_code), None, body
            data = resp.json()
            return "OK", data["total"], data
        if metric_id in HEALTH_FAMILY:
            item = self.health_map(**params)[metric_id]
            return item["status"], item["value"], item
        raise KeyError(metric_id)

    def summary(self, **params) -> dict:
        return self.get("/inventory/summary", **params).json()


@pytest.fixture()
def trial(tmp_path: Path) -> Trial:
    env = Trial(tmp_path / "reconcile.db")
    try:
        yield env
    finally:
        env.close()


# ---------------------------------------------------------------------------
# Q01..Q29：controlExpectedByQuery 全量执行（修订契约语义）
# ---------------------------------------------------------------------------


def _observe(trial: Trial, case: dict):
    endpoint = case["endpoint"]
    params = dict(case.get("params", {}))
    if endpoint == "cards":
        resp = trial.get("/analytics/cards", **params)
        return resp, {i["metricId"]: i for i in resp.json().get("items", [])}
    if endpoint == "health":
        resp = trial.get("/analytics/health", **params)
        return resp, {i["metricId"]: i for i in resp.json().get("items", [])}
    if endpoint == "trend":
        resp = trial.get("/analytics/trend", **params)
        return resp, resp.json()
    if endpoint == "heatmap":
        resp = trial.get("/analytics/heatmap", **params)
        return resp, resp.json()
    if endpoint == "ranking":
        resp = trial.get("/analytics/rankings/categories", **params)
        return resp, resp.json()
    if endpoint == "inventory":
        resp = trial.get("/inventory/summary", **params)
        return resp, resp.json()
    if endpoint == "details":
        metric_id = case["metricId"]
        resp = trial.get(f"/analytics/details/{metric_id}", **params)
        return resp, resp.json()
    raise KeyError(endpoint)


def _assert_item(expect: dict, item: dict, label: str) -> None:
    for key, value in expect.items():
        assert item.get(key) == value, f"{label}: {key}={item.get(key)!r} 期望 {value!r}"


def test_control_expected_by_query_q01_to_q29(trial: Trial):
    """修订契约 controlExpectedByQuery（Q01..Q29）逐条与真实 API 比对。"""
    for case in QUERY_CASES:
        name = case["name"]
        endpoint = case["endpoint"]
        resp, payload = _observe(trial, case)
        expect = case.get("expect", {})
        if "httpStatus" in expect:
            assert resp.status_code == expect["httpStatus"], name
            assert resp.json()["error"]["code"] == expect["errorCode"], name
            continue
        assert resp.status_code == 200, f"{name}: {resp.text[:200]}"
        if "items" in expect:
            for metric_id, item_expect in expect["items"].items():
                assert metric_id in payload, f"{name}: 缺少卡片 {metric_id}"
                _assert_item(item_expect, payload[metric_id], f"{name}/{metric_id}")
        if "totals" in expect:
            for key, value in expect["totals"].items():
                assert payload["totals"][key] == value, f"{name}: totals.{key}"
        if "buckets" in expect:
            assert payload["items"] == expect["buckets"], name
        if "cells" in expect:
            got = {f"{i['zoneId']}-{i['weekday']}": i["loanOutCount"] for i in payload["items"]}
            assert got == expect["cells"], name
        if "total" in expect and endpoint_expected_total(case):
            assert payload["total"] == expect["total"], name
        if "rows" in expect:
            got = [(i["categoryId"], i["loanOutCount"]) for i in payload["items"]]
            assert got == [tuple(r) for r in expect["rows"]], name
        if "groups" in expect:
            got = {i["groupKey"]: {"copyTotal": i["copyTotal"],
                                   "statusCounts": i["statusCounts"]} for i in payload["items"]}
            for zone, want in expect["groups"].items():
                assert got[zone]["copyTotal"] == want["copyTotal"], f"{name}/{zone}"
                if "statusCounts" in want:
                    # 夹具期望允许只写非零键（部分字典按子集比对）
                    for status, count in want["statusCounts"].items():
                        assert got[zone]["statusCounts"][status] == count, f"{name}/{zone}/{status}"
        if endpoint == "details":
            if "firstIds" in expect:
                key_field = "loanId" if "loan" in case.get("metricId", "") else (
                    "copyId" if "copy" in case.get("metricId", "") else "readerId")
                got_ids = [i[key_field] for i in payload["items"]]
                assert got_ids == expect["firstIds"], f"{name}: firstIds {got_ids}"
            if "drill" in expect:
                for key, value in expect["drill"].items():
                    assert payload["drill"][key] == value, f"{name}: drill.{key}"


def endpoint_expected_total(case: dict) -> bool:
    return case["endpoint"] in ("heatmap", "ranking", "details")


# ---------------------------------------------------------------------------
# 固定抽样种子：19 指标 × 场景（适用性矩阵 + 独立 SQL）
# ---------------------------------------------------------------------------


def test_fixed_seed_sampling_reconciles_all_metrics(trial: Trial):
    """固定种子 20261228：19 指标 × 8 场景——适用性判定 + 独立 SQL 复算全一致。"""
    rows: list[dict] = []
    for scenario in SCENARIOS:
        conn = library.connect(trial.db_path)
        try:
            for metric_id in ALL_METRICS:
                status, api_value, item = trial.metric_value(metric_id, **scenario["params"])
                sql_value, violated = sql_metric(conn, metric_id, scenario["params"])
                if violated:
                    assert status == "FILTER_NOT_APPLICABLE", \
                        f"{scenario['name']}/{metric_id}: 应不适用，实际 {status}"
                    assert api_value is None
                    if item and isinstance(item, dict) and item.get("notApplicableFilters") is not None:
                        assert sorted(item["notApplicableFilters"]) == sorted(violated), \
                            f"{scenario['name']}/{metric_id}: notApplicableFilters 不符"
                    elif item and isinstance(item, dict) and item.get("error", {}).get("details", {}).get("parameters") is not None:
                        assert sorted(item["error"]["details"]["parameters"]) == sorted(violated), \
                            f"{scenario['name']}/{metric_id}: 422 parameters 不符"
                    rows.append({"scenario": scenario["name"], "metricId": metric_id,
                                 "api": None, "sql": None, "applicability": "不适用（契约语义）"})
                    continue
                assert status == "OK", \
                    f"{scenario['name']}/{metric_id}: 应适用，实际 {status}"
                if metric_id in RATIO_METRICS:
                    assert api_value == sql_value["value"], \
                        f"{scenario['name']}/{metric_id}: API={api_value} SQL={sql_value['value']}"
                    assert item["numerator"] == sql_value["numerator"]
                    assert item["denominator"] == sql_value["denominator"]
                elif metric_id in DICT_METRICS or metric_id == "copy_status_count":
                    assert api_value == sum(sql_value.values()), \
                        f"{scenario['name']}/{metric_id}: API={api_value} SQL={sum(sql_value.values())}"
                else:
                    assert api_value == sql_value, \
                        f"{scenario['name']}/{metric_id}: API={api_value} SQL={sql_value}"
                rows.append({"scenario": scenario["name"], "metricId": metric_id,
                             "api": api_value, "sql": sql_value, "applicability": "适用"})
        finally:
            conn.close()
    # 固定种子抽样在案：随机抽 15 条记录（全量复算已全部通过）
    rng = random.Random(SAMPLE_SEED)
    sample = rng.sample([r for r in rows if r["applicability"] == "适用"], 15)
    assert len(sample) == 15
    # 明细 total 与卡片值一致（RC-6，同筛选：窗口指标带窗口，时点指标不带）
    params = {"startDate": "2026-11-01", "endDate": "2026-12-01"}
    cards = trial.cards_map(**params)
    for metric_id in ["loan_out_count", "return_count", "active_reader_count"]:
        detail = trial.get(f"/analytics/details/{metric_id}", **params).json()
        assert detail["total"] == cards[metric_id]["value"], metric_id
    for metric_id in ["open_loan_count", "copy_total"]:
        cards_pt = trial.cards_map()[metric_id]  # 时点指标：不传窗口才可计算
        detail = trial.get(f"/analytics/details/{metric_id}").json()
        assert detail["total"] == cards_pt["value"], metric_id
    copy_detail = trial.get("/analytics/details/copy_status_count").json()
    assert copy_detail["total"] == trial.summary()["items"][0]["copyTotal"]


# ---------------------------------------------------------------------------
# 图表合计 ↔ 卡片 ↔ 同筛选明细 total 三方对账（RC-5/RC-6，夹具库）
# ---------------------------------------------------------------------------


def _agg_values(trial: Trial, check: dict, params: dict) -> dict:
    """取同一筛选下图表合计、卡片值与明细 total 三方数值。"""
    out = {}
    chart = check["chart"]
    if chart == "heatmap":
        data = trial.get("/analytics/heatmap", **params).json()
        out["chart"] = data["total"]
        out["chartSum"] = sum(i["loanOutCount"] for i in data["items"])
    elif chart == "ranking":
        data = trial.get("/analytics/rankings/categories", **params).json()
        out["chart"] = data["total"]
        out["chartSum"] = sum(i["loanOutCount"] for i in data["items"])
    elif chart == "trend.loanOutCount":
        data = trial.get("/analytics/trend", granularity="month", **params).json()
        out["chart"] = data["totals"]["loanOutCount"]
        out["chartSum"] = sum(i["loanOutCount"] for i in data["items"])
    elif chart == "trend.returnCount":
        data = trial.get("/analytics/trend", granularity="month", **params).json()
        out["chart"] = data["totals"]["returnCount"]
        out["chartSum"] = sum(i["returnCount"] for i in data["items"])
    elif chart == "inventory.copyTotal":
        data = trial.summary(**params)
        out["chart"] = data["items"][0]["copyTotal"]
        out["chartSum"] = out["chart"]
    elif chart == "inventory.statusSum":
        data = trial.summary(**params)
        out["chart"] = sum(data["items"][0]["statusCounts"].values())
        out["chartSum"] = out["chart"]
    else:
        raise KeyError(chart)
    cards_status, card_value, _ = trial.metric_value(check["card"], **params)
    assert cards_status == "OK", f"{check['id']}: 卡片 {check['card']} 状态 {cards_status}"
    out["card"] = card_value
    detail_metric = "loan_out_count" if check["card"] == "category_loan_count" else check["detail"]
    detail = trial.get(f"/analytics/details/{detail_metric}", **params).json()
    out["detailTotal"] = detail["total"]
    return out


def test_chart_aggregate_matches_cards_and_detail_total(trial: Trial):
    """跨图对账：热力图/排行/趋势/库存合计 = 卡片值 = 同筛选明细 total（差值必须为 0）。"""
    failures = []
    for check in AGG_CHECKS:
        for index in check["scenarios"]:
            scenario = SCENARIOS[index]
            values = _agg_values(trial, check, scenario["params"])
            trio = {k: values[k] for k in ("chart", "card", "detailTotal")}
            if len(set(trio.values())) != 1:
                failures.append({"check": check["id"], "scenario": scenario["name"],
                                 "values": values})
            if "chartSum" in values and values["chartSum"] != values["chart"]:
                failures.append({"check": check["id"] + ":分项和", "scenario": scenario["name"],
                                 "values": values})
    assert not failures, json.dumps(failures, ensure_ascii=False, indent=1)


# ---------------------------------------------------------------------------
# RC-2/RC-4 与零分母/空态
# ---------------------------------------------------------------------------


def test_rc2_distinct_counts_are_not_bucket_sums(trial: Trial):
    """RC-2：去重计数按全筛选集合复算；分桶之和 ≥ 整体值，不得直接求和当作整体。"""
    conn = library.connect(trial.db_path)
    try:
        params = {"startDate": "2026-11-01", "endDate": "2026-12-01"}
        total = trial.cards_map(metricIds="active_reader_count", **params)["active_reader_count"]["value"]
        c01 = trial.cards_map(metricIds="active_reader_count", categoryId="C01",
                              **params)["active_reader_count"]["value"]
        c02 = trial.cards_map(metricIds="active_reader_count", categoryId="C02",
                              **params)["active_reader_count"]["value"]
        assert total == 3 and c01 == 2 and c02 == 2  # 分桶之和 4 > 整体 3（去重陷阱）
        assert total == sql_count(conn, "active_reader_count", params)
        assert c01 + c02 != total
    finally:
        conn.close()


def test_rc4_inventory_conservation_and_bidirectional_mapping(trial: Trial):
    """RC-4：copy_total=五态之和（守恒为全馆口径）；on_loan ↔ active 双向一一对应。"""
    summary = trial.summary()
    bucket = summary["items"][0]
    assert bucket["copyTotal"] == sum(bucket["statusCounts"].values())
    conservation = summary["conservation"]
    assert conservation["balanced"] is True
    assert conservation["copyTotal"] == conservation["sumOfStatuses"]
    assert conservation["openLoanCount"] == conservation["onLoanCopyCount"]
    # 双向一一对应：每册 on_loan 恰有一条 active；每条 active 的册件必为 on_loan
    on_loan_copies = [r[0] for r in trial.sql("SELECT copy_id FROM copy WHERE status = 'on_loan'")]
    active_copies = [r[0] for r in trial.sql("SELECT copy_id FROM loan WHERE status = 'active'")]
    assert sorted(on_loan_copies) == sorted(active_copies)
    assert len(on_loan_copies) == len(set(active_copies))
    # 带 zoneId 筛选时守恒仍为全馆口径（契约描述），分桶为维度切片
    zoned = trial.summary(zoneId="Z01", groupBy="zone")
    assert zoned["conservation"]["copyTotal"] == 5
    assert zoned["items"][0]["copyTotal"] == 3


def test_zero_denominator_and_empty_filters_render_cleanly(trial: Trial):
    """零分母（Z03）比率 value=null；合法无结果组合全为零且明细 total=0。"""
    health = trial.get("/analytics/health", zoneId="Z03").json()
    by_id = {i["metricId"]: i for i in health["items"]}
    for metric_id in ("on_loan_rate", "overdue_open_rate"):
        assert by_id[metric_id]["status"] == "OK"
        assert by_id[metric_id]["value"] is None
        assert by_id[metric_id]["numerator"] == 0 and by_id[metric_id]["denominator"] == 0
    empty = {"startDate": "2026-11-01", "endDate": "2026-12-01",
             "zoneId": "Z02", "categoryId": "C01", "readerType": "staff"}
    cards = trial.cards_map(**empty)
    assert cards["loan_out_count"]["value"] == 0
    assert cards["copy_total"]["status"] == "FILTER_NOT_APPLICABLE"  # readerType 对馆藏册不适用
    detail = trial.get("/analytics/details/loan_out_count", **empty).json()
    assert detail["total"] == 0 and detail["items"] == []
    assert detail["filters"]["zoneId"] == "Z02"  # 明细回显为纯服务端筛选


def test_rc7_same_asof_and_metric_version_everywhere(trial: Trial):
    """RC-7：同一组请求所有响应 asOf 与 metricVersion 一致；不随机器时钟变化。"""
    window = {"startDate": "2026-11-01", "endDate": "2026-12-01"}
    targets = [("/analytics/cards", window), ("/analytics/trend", window),
               ("/analytics/heatmap", window),
               ("/analytics/rankings/categories", window),
               ("/analytics/health", window),
               ("/inventory/summary", {}),  # 时点指标：时间窗口不适用
               ("/analytics/details/loan_out_count", window)]
    for endpoint, params in targets:
        data = trial.get(endpoint, **params).json()
        assert data["asOf"] == AS_OF, endpoint
        assert data["metricVersion"] == library.METRIC_VERSION, endpoint
    # 修订契约：时点指标（库存）传时间窗口 → 整单 422 FILTER_NOT_APPLICABLE
    inv_windowed = trial.get("/inventory/summary", startDate="2026-11-01")
    assert inv_windowed.status_code == 422
    assert inv_windowed.json()["error"]["code"] == "FILTER_NOT_APPLICABLE"


def test_no_machine_clock_in_business_sql(trial: Trial):
    """业务 SQL 不读取机器当前日期：复算结果只由 asOf 与库内容决定。"""
    cards_a = {k: trial.cards_map()[k]["value"] for k in CARD_FAMILY}
    values_again = {k: trial.cards_map()[k]["value"] for k in CARD_FAMILY}
    assert cards_a == values_again
    # 静态检查：backend/library.py 的 SQL 字符串常量不含机器时钟函数
    import ast
    source = (REPO_ROOT / "backend" / "library.py").read_text(encoding="utf-8")
    tree = ast.parse(source)
    banned = ("CURRENT_DATE", "CURRENT_TIMESTAMP", "CURRENT_TIME",
              "datetime('now'", "date('now'", "strftime('now'")
    violations = []
    for node in ast.walk(tree):
        if isinstance(node, ast.Constant) and isinstance(node.value, str):
            text = node.value
            for token in banned:
                if token in text and "FROM " in text:
                    violations.append(f"{token} 出现在 SQL 字符串中（行 {node.lineno}）")
    assert not violations, violations


# ---------------------------------------------------------------------------
# 即时一致实验（I-R4-2）
# ---------------------------------------------------------------------------


def _snapshot(trial: Trial) -> dict:
    """写入前的基线读数：库存汇总（含守恒）与同筛选明细。"""
    summary = trial.summary()
    cards = trial.cards_map()
    detail = trial.get("/analytics/details/open_loan_count").json()
    return {
        "statusCounts": summary["items"][0]["statusCounts"],
        "conservation": summary["conservation"],
        "on_loan_copy_count": cards["on_loan_copy_count"]["value"],
        "open_loan_count": cards["open_loan_count"]["value"],
        "detail_total": detail["total"],
        "detail_loan_ids": sorted(i["loanId"] for i in detail["items"]),
    }


def detect_summary_desync(stale: dict, fresh: dict) -> list[str]:
    """差异检测：对比滞后汇总与最新读数，返回不一致项清单（对账规则 RC-4）。"""
    diffs = []
    for status, value in stale["statusCounts"].items():
        if fresh["statusCounts"].get(status) != value:
            diffs.append(f"statusCounts.{status}: 滞后={value} 实际={fresh['statusCounts'][status]}")
    if stale["open_loan_count"] != fresh["open_loan_count"]:
        diffs.append(f"open_loan_count: 滞后={stale['open_loan_count']} 实际={fresh['open_loan_count']}")
    if stale["on_loan_copy_count"] != fresh["on_loan_copy_count"]:
        diffs.append(f"on_loan_copy_count: 滞后={stale['on_loan_copy_count']} "
                     f"实际={fresh['on_loan_copy_count']}")
    if stale["detail_total"] != fresh["detail_total"]:
        diffs.append(f"明细 total: 滞后={stale['detail_total']} 实际={fresh['detail_total']}")
    return diffs


def test_first_query_after_checkout_and_return_reflects_the_transaction(trial: Trial):
    """借出/归还成功后的首个查询即包含该事务；无补偿任务、汇总与明细一致。"""
    before = _snapshot(trial)
    assert before["open_loan_count"] == 4 and before["statusCounts"]["available"] == 1

    # 馆员办理借出：K02（available）借给 R03
    checkout = trial.write("POST", "/loans", "reconcile-loan-0000001", {
        "readerId": "R03", "copyId": "K02", "businessAt": "2026-11-28T12:00:00+08:00"})
    assert checkout.status_code == 201, checkout.text
    loan_id = checkout.json()["loanId"]

    after_checkout = _snapshot(trial)
    assert after_checkout["statusCounts"]["available"] == before["statusCounts"]["available"] - 1
    assert after_checkout["statusCounts"]["on_loan"] == before["statusCounts"]["on_loan"] + 1
    assert after_checkout["on_loan_copy_count"] == before["on_loan_copy_count"] + 1
    assert after_checkout["open_loan_count"] == before["open_loan_count"] + 1
    assert after_checkout["detail_total"] == before["detail_total"] + 1
    assert loan_id in after_checkout["detail_loan_ids"]
    assert after_checkout["conservation"]["balanced"] is True

    returned = trial.write("POST", f"/loans/{loan_id}/return", "reconcile-return-000001",
                           {"businessAt": "2026-11-29T09:00:00+08:00"})
    assert returned.status_code == 200, returned.text
    after_return = _snapshot(trial)
    assert after_return["statusCounts"] == before["statusCounts"]
    assert after_return["open_loan_count"] == before["open_loan_count"]
    assert after_return["detail_total"] == before["detail_total"]
    assert loan_id not in after_return["detail_loan_ids"]
    assert after_return["conservation"]["balanced"] is True


def test_desync_detection_identifies_lagging_summary_fixture(trial: Trial):
    """以滞后汇总夹具作对照：差异检测必须能识别滞后（否则检测自身无效）。"""
    before = _snapshot(trial)
    checkout = trial.write("POST", "/loans", "reconcile-loan-0000002", {
        "readerId": "R03", "copyId": "K02", "businessAt": "2026-11-28T13:00:00+08:00"})
    assert checkout.status_code == 201, checkout.text
    loan_id = checkout.json()["loanId"]
    fresh = _snapshot(trial)
    diffs = detect_summary_desync(before, fresh)
    assert diffs, "差异检测未识别滞后汇总夹具"
    assert any("statusCounts.available" in d for d in diffs)
    assert any("statusCounts.on_loan" in d for d in diffs)
    assert any("open_loan_count" in d for d in diffs)
    assert detect_summary_desync(fresh, fresh) == []
    returned = trial.write("POST", f"/loans/{loan_id}/return", "reconcile-return-000002",
                           {"businessAt": "2026-11-29T10:00:00+08:00"})
    assert returned.status_code == 200


def test_persistence_across_restart(trial: Trial):
    """应用重启后该次借还与登记仍可查到（数据保留于 LIBRARY_DB_PATH）。"""
    reader = trial.write("POST", "/readers", "persist-reader-0000001", {
        "cardNo": "66001100301", "displayName": "对账试运行读者", "readerType": "student",
        "loanLimit": 5, "businessAt": "2026-11-26T09:00:00+08:00"})
    assert reader.status_code == 201, reader.text
    reader_id = reader.json()["readerId"]
    checkout = trial.write("POST", "/loans", "persist-loan-00000001", {
        "readerId": reader_id, "copyId": "K02", "businessAt": "2026-11-28T14:00:00+08:00"})
    assert checkout.status_code == 201, checkout.text
    loan_id = checkout.json()["loanId"]

    trial.restart()

    loans = trial.get("/loans", readerId=reader_id).json()
    assert loans["total"] == 1 and loans["items"][0]["loanId"] == loan_id
    assert loans["items"][0]["status"] == "active"
    copies = trial.get("/copies/K02").json()
    assert copies["status"] == "on_loan"
    cards = trial.cards_map()
    assert cards["open_loan_count"]["value"] == 5
    assert cards["loan_out_count"]["value"] == 7
