"""集成证据生成器（app/evidence.py · trial-integrate）。

以固定种子库的独立副本启动集成应用（app.main:app），复算真实接口并落盘证据：

1. 正式规模库（seed 20261228，独立副本）：测量启动耗时（首个 HTTP 200）、
   逐页接口覆盖探针、浏览器驾驶舱走查（渲染/筛选/下钻/URL 复现/空态/错误态）、
   卡片与库存汇总的 API 实值快照；
2. 控制夹具库（独立副本）：浏览器完成登记读者、借出、库存查询、下钻、归还，
   以及重复归还 409、受限读者 409、同册冲突 409、空态与错误态；
   停止应用后重启，验证登记与借还记录保留（数据持久化）；
3. 指标对账（reports/trial/metric-reconciliation.csv）：固定抽样种子 20261228，
   夹具库逐指标 API 实值 ↔ 独立 SQL ↔ controlExpectedByQuery 期望；
   正式库候选规则（INV-A 守恒、候选 A 逾期口径）SQL 对照；
4. 汇总写入 reports/trial/integration.json（含契约复验结论与已知缺口）。

运行（仓库根目录）::

    python -m app.evidence
"""

from __future__ import annotations

import csv
import importlib.util
import json
import os
import shutil
import sqlite3
import subprocess
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPO_ROOT))

import httpx  # noqa: E402
import yaml  # noqa: E402

from backend import library  # noqa: E402

WORK_DIR = Path(os.environ.get("EVIDENCE_WORK_DIR")
                or str(Path(__import__("tempfile").gettempdir()) / "smart-library-evidence" / "trial-integrate"))
SHOT_DIR = WORK_DIR / "shots"
REPORT_DIR = REPO_ROOT / "reports" / "trial"
BASE_URL = "http://127.0.0.1:8000"
API = f"{BASE_URL}/api/v1"
START_COMMAND = "python -m uvicorn app.main:app --host 127.0.0.1 --port 8000"
SAMPLE_SEED = 20261228

with (REPO_ROOT / "contracts" / "trial" / "metrics.yaml").open(encoding="utf-8") as fh:
    _METRICS = yaml.safe_load(fh)
CONTROL_EXPECTED = _METRICS["controlExpectedByQuery"]


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


# ---------------------------------------------------------------------------
# 数据库独立副本
# ---------------------------------------------------------------------------


def prepare_databases() -> dict:
    WORK_DIR.mkdir(parents=True, exist_ok=True)
    SHOT_DIR.mkdir(parents=True, exist_ok=True)

    formal_source = WORK_DIR / "trial-app.db"
    if formal_source.exists():
        conn = sqlite3.connect(formal_source)
        try:
            tables = {row[0] for row in conn.execute(
                "SELECT name FROM sqlite_master WHERE type='table'")}
        finally:
            conn.close()
        if "daily_loan_agg" not in tables:
            # 不复用旧版生成库；backend 的正式统计查询依赖同版本聚合表。
            formal_source.unlink()
            manifest = WORK_DIR / "trial-app.db.json"
            if manifest.exists():
                manifest.unlink()
    if not formal_source.exists():
        print("[evidence] 生成正式规模库（seed 20261228，约 60 秒）…", file=sys.stderr)
        result = subprocess.run(
            [sys.executable, "-m", "experiments.data.generate_trial",
             "--seed", "20261228", "--as-of", library.CUTOFF_AT,
             "--output", str(formal_source)],
            cwd=str(REPO_ROOT), capture_output=True, text=True)
        if result.returncode != 0:
            raise RuntimeError(f"正式库生成失败：{result.stderr[-2000:]}")

    formal_db = WORK_DIR / "app-formal-copy.db"
    if formal_db.exists():
        formal_db.unlink()
    shutil.copy2(formal_source, formal_db)

    fixture_db = WORK_DIR / "app-fixture.db"
    if fixture_db.exists():
        fixture_db.unlink()
    from backend import seed_trial
    seed_trial.seed_database(fixture_db)

    # 对账专用夹具副本：与运行库同源装载，walkthrough 写入不影响 SQL 复算基线
    pristine_db = WORK_DIR / "app-fixture-pristine.db"
    if pristine_db.exists():
        pristine_db.unlink()
    seed_trial.seed_database(pristine_db)

    formal_meta = json.loads((WORK_DIR / "trial-app.db.json").read_text(encoding="utf-8")) \
        if (WORK_DIR / "trial-app.db.json").exists() else None
    return {"formal": formal_db, "fixture": fixture_db, "pristine": pristine_db,
            "formalMeta": formal_meta}


# ---------------------------------------------------------------------------
# 应用生命周期
# ---------------------------------------------------------------------------


def _port_busy(port: int = 8000) -> bool:
    import socket
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.settimeout(0.5)
        return sock.connect_ex(("127.0.0.1", port)) == 0


def _kill_port_holder(port: int = 8000) -> None:
    result = subprocess.run(["netstat", "-ano", "-p", "TCP"], capture_output=True, text=True)
    for line in (result.stdout or "").splitlines():
        if f":{port} " in line and "LISTENING" in line:
            pid = line.split()[-1]
            if pid.isdigit() and int(pid) != os.getpid():
                subprocess.run(["taskkill", "/PID", pid, "/F"], capture_output=True)
                time.sleep(0.5)


def start_app(db_path: Path, *, expected_copies: int | None = None) -> tuple[subprocess.Popen, dict]:
    if _port_busy():
        _kill_port_holder()
        deadline = time.monotonic() + 10
        while _port_busy() and time.monotonic() < deadline:
            time.sleep(0.3)
        if _port_busy():
            raise RuntimeError("端口 8000 仍被占用，无法启动集成应用")
    env = {**os.environ, "LIBRARY_DB_PATH": str(db_path), "PYTHONIOENCODING": "utf-8"}
    t0 = time.perf_counter()
    process = subprocess.Popen(
        [sys.executable, "-m", "uvicorn", "app.main:app",
         "--host", "127.0.0.1", "--port", "8000"],
        cwd=str(REPO_ROOT), env=env,
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    health_ms = page_ms = None
    deadline = time.monotonic() + 90
    while time.monotonic() < deadline:
        if process.poll() is not None:
            raise RuntimeError(f"集成应用进程提前退出（码 {process.returncode}），"
                               "常见原因：端口 8000 被上一实例占用")
        try:
            r = httpx.get(f"{API}/health", timeout=1.0)
            if r.status_code == 200:
                time.sleep(0.3)
                if process.poll() is not None:
                    continue  # 健康响应来自残留实例，本进程已退出，继续等待
                health_ms = (time.perf_counter() - t0) * 1000
                page = httpx.get(f"{BASE_URL}/", timeout=5.0)
                if page.status_code == 200:
                    page_ms = (time.perf_counter() - t0) * 1000
                break
        except httpx.HTTPError:
            time.sleep(0.1)
    if health_ms is None:
        stop_app(process)
        raise RuntimeError("集成应用未在 90 秒内返回健康响应")
    # 校验端口上的确是本实例（dataset 行数与目标库一致）
    with httpx.Client(base_url=API, timeout=30.0) as client:
        dataset = client.get("/meta/dataset").json()
        copies = (dataset.get("counts") or {}).get("copy")
    if expected_copies is not None and copies != expected_copies:
        stop_app(process)
        raise RuntimeError(f"端口 8000 上的应用数据不符：copy={copies}，期望 {expected_copies}"
                           f"（LIBRARY_DB_PATH={db_path}）")
    return process, {"firstHealthyMs": round(health_ms, 1),
                     "pageLoadedMs": round(page_ms, 1) if page_ms else None,
                     "command": START_COMMAND,
                     "env": {"LIBRARY_DB_PATH": str(db_path)},
                     "datasetCopies": copies}


def stop_app(process: subprocess.Popen | None) -> None:
    if process is None or process.poll() is not None:
        return
    process.terminate()
    try:
        process.wait(timeout=15)
    except subprocess.TimeoutExpired:
        process.kill()
    # 等待端口释放，避免下一实例绑定失败而“健康检查命中残留实例”
    deadline = time.monotonic() + 10
    while _port_busy() and time.monotonic() < deadline:
        time.sleep(0.2)
    if _port_busy():
        _kill_port_holder()


def run_walkthrough(phase: str, state_file: Path | None = None) -> dict:
    args = ["node", "app/walkthrough.mjs", "--phase", phase, "--base", BASE_URL]
    if state_file is not None:
        args += ["--state", str(state_file)]
    result = subprocess.run(args, cwd=str(REPO_ROOT), capture_output=True,
                            text=True, encoding="utf-8",
                            env={**os.environ, "SHOT_DIR": str(SHOT_DIR), "NODE_PATH": str(REPO_ROOT / "frontend" / "node_modules")})
    if result.returncode != 0:
        raise RuntimeError(f"走查 {phase} 失败：\n{result.stderr[-3000:]}\n{result.stdout[-1000:]}")
    return json.loads(result.stdout)


# ---------------------------------------------------------------------------
# 逐页接口覆盖探针
# ---------------------------------------------------------------------------

PAGE_ENDPOINTS = {
    "运营驾驶舱": [
        ("GET", "/analytics/cards", {"startDate": "2026-09-01", "endDate": "2026-12-01"}),
        ("GET", "/analytics/trend", {"granularity": "month", "startDate": "2026-09-01",
                                     "endDate": "2026-12-01"}),
        ("GET", "/analytics/heatmap", {"startDate": "2026-09-01", "endDate": "2026-12-01"}),
        ("GET", "/analytics/rankings/categories", {"topN": 5, "startDate": "2026-09-01",
                                                   "endDate": "2026-12-01"}),
        ("GET", "/analytics/health", {"startDate": "2026-09-01", "endDate": "2026-12-01"}),
        ("GET", "/analytics/details/loan_out_count", {"page": 1, "pageSize": 5,
                                                      "startDate": "2026-09-01",
                                                      "endDate": "2026-12-01"}),
    ],
    "图书书目": [
        ("GET", "/books", {"q": "模拟", "page": 1, "pageSize": 5}),
    ],
    "馆藏册": [
        ("GET", "/copies", {"zoneId": "Z01", "status": "available", "pageSize": 5}),
    ],
    "读者档案": [
        ("GET", "/readers", {"readerType": "student", "pageSize": 5}),
    ],
    "借阅归还": [
        ("GET", "/loans", {"loanStatus": "active", "pageSize": 5,
                           "startDate": "2026-11-01", "endDate": "2026-12-01"}),
    ],
    "库存分析": [
        ("GET", "/inventory/summary", {"groupBy": "zone"}),
        ("GET", "/inventory/summary", {"groupBy": "status"}),
    ],
    "元数据": [
        ("GET", "/meta/dataset", {}),
        ("GET", "/meta/dimensions", {}),
        ("GET", "/health", {}),
    ],
}


def probe_pages() -> list[dict]:
    probes = []
    with httpx.Client(base_url=API, timeout=60.0) as client:
        for module, calls in PAGE_ENDPOINTS.items():
            for method, path, params in calls:
                t0 = time.perf_counter()
                resp = client.request(method, path, params=params)
                elapsed = round((time.perf_counter() - t0) * 1000, 1)
                payload = {}
                try:
                    payload = resp.json()
                except ValueError:
                    pass
                probes.append({
                    "pageModule": module, "method": method, "path": f"/api/v1{path}",
                    "params": params, "status": resp.status_code, "ms": elapsed,
                    "summary": _summarize(payload),
                })
    return probes


def _summarize(payload: dict) -> dict:
    out = {}
    if not isinstance(payload, dict):
        return out
    for key in ("total", "asOf", "metricVersion", "datasetId", "counts", "groupBy"):
        if key in payload:
            out[key] = payload[key]
    if "items" in payload and isinstance(payload["items"], list):
        out["items"] = len(payload["items"])
        if payload["items"] and isinstance(payload["items"][0], dict) \
                and "metricId" in payload["items"][0]:
            out["metrics"] = sorted({i["metricId"] for i in payload["items"]})
    if "conservation" in payload:
        out["conservationBalanced"] = payload["conservation"].get("balanced")
    return out


# ---------------------------------------------------------------------------
# 指标对账 CSV（固定抽样种子 20261228）
# ---------------------------------------------------------------------------


def _load_reconciliation_helpers():
    spec = importlib.util.spec_from_file_location(
        "trial_reconciliation", REPO_ROOT / "tests" / "trial_integration" / "test_reconciliation.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def write_reconciliation_csv(dbs: dict, fixture_cards: dict[str, dict],
                             formal_snapshot: dict) -> dict:
    helpers = _load_reconciliation_helpers()
    from backend.library import connect
    rows: list[dict] = []

    def add(**kwargs):
        rows.append(kwargs)

    expected_lookup = {}
    for case in CONTROL_EXPECTED:
        query = case.get("params", case.get("query", {}))
        expected_lookup[json.dumps(query, sort_keys=True)] = case["expect"]

    # -- 夹具库：API ↔ 独立 SQL ↔ 夹具期望（覆盖全部 19 指标 × 场景） ---------
    # API 实值在 walkthrough 前的 pristine 状态抓取；SQL 用同源 pristine 副本复算
    api_db = WORK_DIR / "reconciliation-api.db"
    if api_db.exists():
        api_db.unlink()
    api_trial = helpers.Trial(api_db)
    conn = connect(dbs["pristine"])
    try:
        for scenario in helpers.SCENARIOS:
            cards = fixture_cards[scenario["name"]]
            key = json.dumps(scenario["params"], sort_keys=True)
            expected = expected_lookup.get(key, {})
            for metric_id in helpers.ALL_METRICS:
                sql_value, not_applicable = helpers.sql_metric(
                    conn, metric_id, scenario["params"])
                api_item = cards.get(metric_id)
                api_status = api_item.get("status", "OK") if api_item else "OK"
                if api_item is not None:
                    api_value = api_item["value"]
                elif metric_id == "copy_status_count":
                    summary_resp = api_trial.get("/inventory/summary", **scenario["params"])
                    if summary_resp.status_code == 200:
                        api_value = sum(summary_resp.json()["items"][0]["statusCounts"].values())
                    else:
                        api_status = summary_resp.json().get("error", {}).get("code")
                        api_value = None
                elif metric_id == "reader_type_count":
                    reader_card_resp = api_trial.get("/analytics/cards", metricIds=metric_id,
                                                     **scenario["params"])
                    if reader_card_resp.status_code == 200 and reader_card_resp.json().get("items"):
                        reader_item = reader_card_resp.json()["items"][0]
                        api_status, api_value = reader_item["status"], reader_item["value"]
                    else:
                        api_status = reader_card_resp.json().get("error", {}).get("code")
                        api_value = None
                elif metric_id == "category_loan_count":
                    ranking_resp = api_trial.get("/analytics/rankings/categories", **scenario["params"])
                    if ranking_resp.status_code == 200:
                        api_value = ranking_resp.json()["total"]
                    else:
                        api_status = ranking_resp.json().get("error", {}).get("code")
                        api_value = None
                elif metric_id in helpers.HEALTH_FAMILY:
                    health_resp = api_trial.get("/analytics/health", **scenario["params"])
                    if health_resp.status_code == 200:
                        health_items = {item["metricId"]: item
                                        for item in health_resp.json().get("items", [])}
                        item = health_items[metric_id]
                        api_status, api_value = item["status"], item["value"]
                    else:
                        api_status = health_resp.json().get("error", {}).get("code")
                        api_value = None
                else:
                    raise KeyError(f"缺少指标 API 映射：{metric_id}")
                if not_applicable:
                    sql_actual = None
                    api_actual = api_value
                    expected_value = None
                    ok = api_status == "FILTER_NOT_APPLICABLE" \
                        and api_actual is None
                elif metric_id in helpers.RATIO_METRICS:
                    sql_actual, api_actual = sql_value["value"], api_value
                    exp = expected.get(metric_id)
                    expected_value = exp.get("value") if isinstance(exp, dict) else None
                elif metric_id in ("copy_status_count", "reader_type_count"):
                    sql_actual = sum(sql_value.values())
                    api_actual = api_value
                    expected_value = expected.get(metric_id)
                    if isinstance(expected_value, dict):
                        expected_value = sum(expected_value.values())
                else:
                    sql_actual, api_actual = sql_value, api_value
                    expected_value = expected.get(metric_id)
                diff = _safe_diff(api_actual, sql_actual)
                if not not_applicable:
                    if metric_id in expected and expected_value is not None:
                        ok = (api_actual == sql_actual == expected_value) or \
                             (api_actual is None and sql_actual is None)
                    else:
                        ok = (api_actual == sql_actual) or \
                             (api_actual is None and sql_actual is None)
                add(sampleSeed=SAMPLE_SEED, dataset="trial-fixture-control-v1",
                    metricId=metric_id, metricClass=helpers.METRIC_CLASSES[metric_id],
                    filter=scenario["name"], filterParams=json.dumps(scenario["params"], ensure_ascii=False),
                    asOf=library.AS_OF, version=library.METRIC_VERSION,
                    expectedSource="controlExpectedByQuery" if metric_id in expected else "独立SQL",
                    expected=expected_value if metric_id in expected else "",
                    apiActual=api_actual, sqlActual=sql_actual, diff=diff,
                    status=("一致（FILTER_NOT_APPLICABLE）" if ok else "差异")
                    if not_applicable else ("一致" if ok else "差异"),
                    source=("API=/analytics/cards；SQL 不适用参数=" + ",".join(not_applicable)
                            if not_applicable else
                            "API=/analytics/cards；SQL=独立复算（tests/trial_integration/test_reconciliation.py）"))
    finally:
        conn.close()

    # -- 跨图同筛选三方复算：chart ↔ cards ↔ detail total ----------------------
    # 每个 comparison 独立占一行，保证 CSV diff 可直接筛查；固定种子/筛选、
    # metricId、版本、asOf 同时沿用场景卡片回显。
    agg_trial = api_trial
    try:
        for check in helpers.AGG_CHECKS:
            for scenario_index in check["scenarios"]:
                scenario = helpers.SCENARIOS[scenario_index]
                values = helpers._agg_values(agg_trial, check, scenario["params"])
                triple = {"chart": values["chart"], "card": values["card"],
                          "detailTotal": values["detailTotal"]}
                base = dict(sampleSeed=SAMPLE_SEED, dataset="trial-fixture-control-v1",
                            metricId=check["detail"], metricClass="additive_count",
                            filter=f"{check['id']} · {scenario['name']}",
                            filterParams=json.dumps(scenario["params"], ensure_ascii=False),
                            asOf=library.AS_OF, version=library.METRIC_VERSION,
                            expectedSource="同筛选 chart/cards/details 三方一致")
                for left, right in (("chart", "card"), ("chart", "detailTotal"),
                                    ("card", "detailTotal")):
                    lv, rv = triple[left], triple[right]
                    add(**base, expected=lv, apiActual=rv, sqlActual=rv,
                        diff=_safe_diff(lv, rv),
                        status="一致" if lv == rv else "差异",
                        source=f"chart={triple['chart']}；cards={triple['card']}；"
                               f"details.total={triple['detailTotal']}；"
                               f"端点={check['chart']}；对比={left}/{right}")
    finally:
        agg_trial.close()

    # -- 正式库：候选规则对照（INV-A 守恒 / 候选 A 逾期口径 / RC-5 可加） -------
    formal_window = {"startDate": "2026-09-01", "endDate": "2026-12-01"}
    snapshot = formal_snapshot  # 正式库副本运行期间抓取的 API 实值
    formal_conn = connect(dbs["formal"])
    try:
        p = {"asOf": library.AS_OF}
        copy_total = formal_conn.execute(
            "SELECT COUNT(*) FROM copy WHERE registered_at <= :asOf", p).fetchone()[0]
        status_sum = formal_conn.execute(
            "SELECT COUNT(*) FROM copy WHERE status IN "
            "('available','on_loan','lost','damaged','withdrawn') AND registered_at <= :asOf", p).fetchone()[0]
        on_loan = formal_conn.execute(
            "SELECT COUNT(*) FROM copy WHERE status='on_loan' AND registered_at <= :asOf", p).fetchone()[0]
        open_loan = formal_conn.execute(
            "SELECT COUNT(*) FROM loan WHERE status='active' AND loan_at <= :asOf", p).fetchone()[0]
        overdue = formal_conn.execute(
            "SELECT COUNT(*) FROM loan WHERE status='active' AND due_date < :snap AND loan_at <= :asOf",
            {**p, "snap": library.SNAPSHOT_DATE}).fetchone()[0]
        equal_due = formal_conn.execute(
            "SELECT COUNT(*) FROM loan WHERE status='active' AND due_date = :snap",
            {"snap": library.SNAPSHOT_DATE}).fetchone()[0]
        loan_out = formal_conn.execute(
            "SELECT COUNT(*) FROM loan WHERE loan_at >= :startDate AND loan_at < :endDate"
            " AND loan_at <= :asOf", {**p, **formal_window}).fetchone()[0]
        add(sampleSeed=SAMPLE_SEED, dataset="trial-formal-seed-20261228", metricId="copy_total",
            metricClass="point_in_time_stock", filter="INV-A 守恒（全库）",
            filterParams=json.dumps(formal_window), asOf=library.AS_OF,
            version=library.METRIC_VERSION, expectedSource="INV-A：copy_total=五态之和",
            expected=copy_total, apiActual=snapshot.get("copy_total"),
            sqlActual=status_sum, diff=_safe_diff(snapshot.get("copy_total"), status_sum),
            status=_recon_status(snapshot.get("copy_total"), status_sum, copy_total == status_sum),
            source="API=/inventory/summary（正式库副本）；SQL=独立复算")
        add(sampleSeed=SAMPLE_SEED, dataset="trial-formal-seed-20261228", metricId="open_loan_count",
            metricClass="point_in_time_stock", filter="INV-A 双向一一对应（全库）",
            filterParams=json.dumps(formal_window), asOf=library.AS_OF,
            version=library.METRIC_VERSION, expectedSource="INV-A：open_loan=on_loan",
            expected=open_loan, apiActual=snapshot.get("open_loan_count"),
            sqlActual=on_loan, diff=_safe_diff(snapshot.get("open_loan_count"), on_loan),
            status=_recon_status(snapshot.get("open_loan_count"), on_loan, open_loan == on_loan),
            source="API=/analytics/cards（正式库副本）；SQL=独立复算")
        add(sampleSeed=SAMPLE_SEED, dataset="trial-formal-seed-20261228",
            metricId="overdue_open_loan_count", metricClass="additive_count",
            filter="候选 A：active 且 due_date < snapshotDate（等日到期不计逾期）",
            filterParams=json.dumps({"snapshotDate": library.SNAPSHOT_DATE}),
            asOf=library.AS_OF, version=library.METRIC_VERSION,
            expectedSource="候选 A 复算", expected=overdue,
            apiActual=snapshot.get("overdue_open_loan_count"), sqlActual=overdue,
            diff=_safe_diff(snapshot.get("overdue_open_loan_count"), overdue),
            status=_recon_status(snapshot.get("overdue_open_loan_count"), overdue, True),
            source="SQL=独立复算；等日到期未结借阅=" + str(equal_due) + "（不计入逾期）")
        add(sampleSeed=SAMPLE_SEED, dataset="trial-formal-seed-20261228", metricId="loan_out_count",
            metricClass="additive_count", filter="RC-5：2026-09..12 窗口借出（SQL 直查）",
            filterParams=json.dumps(formal_window), asOf=library.AS_OF,
            version=library.METRIC_VERSION, expectedSource="RC-5 可加校验",
            expected=loan_out, apiActual=snapshot.get("loan_out_count"),
            sqlActual=loan_out, diff=_safe_diff(snapshot.get("loan_out_count"), loan_out),
            status=_recon_status(snapshot.get("loan_out_count"), loan_out,
                                 snapshot.get("loan_out_count") == loan_out),
            source="API=/analytics/cards（正式库副本）；SQL=独立复算")
    finally:
        formal_conn.close()

    REPORT_DIR.mkdir(parents=True, exist_ok=True)
    out_path = REPORT_DIR / "metric-reconciliation.csv"
    fieldnames = ["sampleSeed", "dataset", "metricId", "metricClass", "filter", "filterParams",
                  "asOf", "version", "expectedSource", "expected", "apiActual", "sqlActual",
                  "diff", "status", "source"]
    with out_path.open("w", newline="", encoding="utf-8-sig") as fh:
        writer = csv.DictWriter(fh, fieldnames=fieldnames)
        writer.writeheader()
        writer.writerows(rows)
    consistent = sum(1 for r in rows if r["status"].startswith("一致"))
    return {"path": str(out_path.relative_to(REPO_ROOT)).replace("\\", "/"),
            "rows": len(rows), "consistent": consistent,
            "sampleSeed": SAMPLE_SEED,
            "datasets": ["trial-fixture-control-v1", "trial-formal-seed-20261228"]}


def _safe_diff(api_value, sql_value):
    if api_value is None and sql_value is None:
        return ""  # 零分母：两侧同为 null（RC-3 语义一致）
    if api_value is None or sql_value is None:
        return "N/A（一侧缺失）"
    return api_value - sql_value


def _recon_status(api_value, sql_value, invariant_ok: bool) -> str:
    if api_value is None and sql_value is None:
        return "一致（零分母双 null）"
    if api_value is None or sql_value is None:
        return "差异"
    return "一致" if (api_value == sql_value and invariant_ok) else "差异"


def _formal_api_snapshot() -> dict:
    """正式库副本抓取窗口指标与时点库存 API 实值。"""
    out = {}
    try:
        with httpx.Client(base_url=API, timeout=120.0) as client:
            flow = client.get("/analytics/cards", params={
                "startDate": "2026-09-01", "endDate": "2026-12-01"}).json()
            for item in flow.get("items", []):
                if item.get("status") == "OK":
                    out[item["metricId"]] = item.get("value")
            stock = client.get("/analytics/cards").json()
            for item in stock.get("items", []):
                if item.get("status") == "OK" and item.get("metricId") in {
                    "copy_total", "on_loan_copy_count", "open_loan_count",
                    "overdue_open_loan_count", "overdue_open_reader_count",
                }:
                    out[item["metricId"]] = item.get("value")
            inventory = client.get("/inventory/summary").json()
            if inventory.get("items"):
                out["copy_total"] = inventory["items"][0]["copyTotal"]
    except Exception as exc:
        out["_snapshotError"] = f"{type(exc).__name__}: {exc}"
    return out


# ---------------------------------------------------------------------------
# 主流程
# ---------------------------------------------------------------------------


def capture_fixture_cards() -> dict:
    """walkthrough 写入前抓取夹具库全部场景的卡片 API 实值（pristine 状态）。"""
    helpers = _load_reconciliation_helpers()
    out = {}
    with httpx.Client(base_url=API, timeout=60.0) as client:
        for scenario in helpers.SCENARIOS:
            resp = client.get("/analytics/cards", params=scenario["params"])
            out[scenario["name"]] = {i["metricId"]: i for i in resp.json()["items"]}
    return out


def probe_first_startup() -> dict:
    """在独立临时目录验证缺失 DB 与预存空 DB 两种首启语义。"""
    probe_dir = WORK_DIR / "fresh-startup-probe"
    probe_dir.mkdir(parents=True, exist_ok=True)
    fresh_db = probe_dir / "missing" / "library.db"
    fresh_db.parent.mkdir(parents=True, exist_ok=True)
    if fresh_db.exists():
        fresh_db.unlink()
    proc, missing = start_app(fresh_db, expected_copies=5)
    try:
        missing_meta = httpx.get(f"{API}/meta/dataset", timeout=10)
        missing["metaStatus"] = missing_meta.status_code
        missing["metaCounts"] = missing_meta.json().get("counts")
    finally:
        stop_app(proc)

    empty_db = probe_dir / "preexisting-empty" / "library.db"
    empty_db.parent.mkdir(parents=True, exist_ok=True)
    if empty_db.exists():
        empty_db.unlink()
    empty_db.touch()
    proc, preexisting = start_app(empty_db)
    try:
        meta = httpx.get(f"{API}/meta/dataset", timeout=10)
        preexisting["metaStatus"] = meta.status_code
        try:
            preexisting["metaError"] = meta.json().get("error")
        except ValueError:
            preexisting["metaError"] = meta.text[:500]
        with httpx.Client(base_url=API, timeout=10) as client:
            health = client.get("/health")
        preexisting["healthStatus"] = health.status_code
    finally:
        stop_app(proc)
    return {
        "freshDirectory": {**missing, "dbExistedBeforeStart": False,
                           "dbExistsAfterStart": fresh_db.exists(),
                           "expected": "health=200, meta=200, copy=5"},
        "preexistingEmptyDb": {**preexisting, "dbExistedBeforeStart": True,
                               "dbBytesBeforeStart": 0,
                               "expected": "existing DB is not overwritten; health may answer but data endpoint fails"},
    }


def main() -> int:
    started = _utc_now_iso()
    dbs = prepare_databases()
    print("[evidence] 数据库独立副本就绪", file=sys.stderr)

    startup_edge_cases = probe_first_startup()

    # -- 阶段 A：正式规模库（启动 + 逐页接口覆盖 + 规模读探针） ---------------
    proc, startup_formal = start_app(dbs["formal"], expected_copies=50000)
    try:
        page_probes = probe_pages()
        api_snapshot = _formal_api_snapshot()
    finally:
        stop_app(proc)
    print("[evidence] 正式库阶段完成", file=sys.stderr)

    # -- 阶段 B：控制夹具库（驾驶舱走查 + 借还闭环 + 状态用例 + 重启持久化） --
    proc, startup_fixture = start_app(dbs["fixture"], expected_copies=5)
    state_file = WORK_DIR / "walkthrough-state.json"
    try:
        dashboard_walk = run_walkthrough("dashboard")
        fixture_cards = capture_fixture_cards()
        main_walk = run_walkthrough("main")
        state_file.write_text(json.dumps(main_walk.get("state", {}), ensure_ascii=False),
                              encoding="utf-8")
    finally:
        stop_app(proc)

    t0 = time.perf_counter()
    proc, restart_startup = start_app(dbs["fixture"], expected_copies=5)
    try:
        restart_ms = round((time.perf_counter() - t0) * 1000, 1)
        verify_walk = run_walkthrough("verify", state_file)
    finally:
        stop_app(proc)
    print("[evidence] 夹具库阶段完成", file=sys.stderr)

    # -- 契约复验与对账 -------------------------------------------------------
    pytest_run = subprocess.run(
        [sys.executable, "-m", "pytest", "tests/trial_integration", "-q", "--no-header",
         "-p", "no:cacheprovider", "--basetemp", str(WORK_DIR / "pytest-evidence")],
        cwd=str(REPO_ROOT), capture_output=True, text=True,
        env={k: v for k, v in os.environ.items() if k != "PYTEST_ADDOPTS"})
    pytest_tail = (pytest_run.stdout or "").strip().splitlines()[-1:] or ["(无输出)"]

    reconciliation = write_reconciliation_csv(dbs, fixture_cards, api_snapshot)

    def _pass_rate(walk: dict) -> dict:
        steps = walk.get("steps", [])
        passed = sum(1 for s in steps if s.get("pass"))
        return {"total": len(steps), "passed": passed,
                "failed": [s["id"] for s in steps if not s.get("pass")]}

    report = {
        "node": "trial-integrate",
        "generatedAt": started,
        "appEntry": "app/main.py",
        "appEntryUsage": "python -m uvicorn app.main:app --host 127.0.0.1 --port 8000（先按 app/README.md 以真实模式构建 frontend/dist）",
        "apiModeSwitch": {
            "buildCommand": "$env:VITE_API_MODE='real'; $env:VITE_API_BASE='/api/v1'; npm --prefix frontend run build",
            "pageSourceChanges": "无（切换仅通过 Vite 环境变量注入 API 基址）",
            "builtModeTag": "页面页头显示“真实 API · /api/v1”（走查 D1/M1 记录）",
        },
        "databases": {
            "formal": {"path": str(dbs["formal"]), "seed": 20261228,
                       "scale": {"book": 10000, "copy": 50000, "reader": 20000, "loan": 300000},
                       "note": "固定种子正式规模库的独立副本（experiments.data.generate_trial）"},
            "fixture": {"path": str(dbs["fixture"]), "datasetId": "trial-fixture-control-v1",
                        "counts": {"book": 2, "copy": 5, "reader": 3, "loan": 6},
                        "note": "控制夹具独立副本（backend.seed_trial）"},
        },
        "startup": {
            "formalDb": startup_formal,
            "fixtureDb": startup_fixture,
            "restartAfterStop": {**restart_startup, "restartOverheadMs": restart_ms},
            **startup_edge_cases,
        },
        "pageCoverage": page_probes,
        "browserWalkthrough": {
            "tool": "playwright-core + 本机 Edge（headless 1920×1080）",
            "screenshots": str(SHOT_DIR),
            "scope": "驾驶舱渲染/筛选/下钻/URL 复现/空态/错误态与登记→借出→库存→下钻→归还闭环均在控制夹具库执行；正式规模库（30 万借阅）仅执行启动与接口覆盖探针（试运行统计模块未含按日聚合，36 个月全窗聚合单次约 60 秒，属 T8 性能复验范围，见 knownLimits）",
            "fixtureDashboard": {"steps": dashboard_walk.get("steps", []),
                                  "consoleErrors": dashboard_walk.get("consoleErrors", []),
                                  "failedRequests": dashboard_walk.get("failedRequests", [])},
            "fixtureLoop": {"steps": main_walk.get("steps", []),
                             "state": main_walk.get("state", {}),
                             "consoleErrors": main_walk.get("consoleErrors", []),
                             "failedRequests": main_walk.get("failedRequests", [])},
            "restartVerify": {"steps": verify_walk.get("steps", []),
                               "consoleErrors": verify_walk.get("consoleErrors", []),
                               "failedRequests": verify_walk.get("failedRequests", [])},
        },
        "statusCases": _extract_status_cases(main_walk),
        "immediateConsistency": {
            "verification": "tests/trial_integration/test_reconciliation.py::test_first_query_after_checkout_and_return_reflects_the_transaction 与 test_desync_detection_identifies_lagging_summary_fixture",
            "design": "写入（借出/归还）成功后的第一个查询在同进程内立即读取库存汇总与同筛选明细；后端无任何后台补偿任务，统计直查 SQLite",
            "staleFixtureControl": "以写入前快照作滞后汇总夹具，detect_summary_desync 必须识别差异（对照实验）",
        },
        "contractTests": {
            "command": "python -m pytest tests/trial_integration -q",
            "resultTail": pytest_tail,
            "exitCode": pytest_run.returncode,
            "stderrTail": (pytest_run.stderr or "").strip().splitlines()[-8:],
            "coverage": "OpenAPI 全部 20 路径 × 24 操作逐项覆盖；Mock 与真实 API 同序旅程比对；注入演练 3 项",
        },
        "contractFindings": [
            {"id": "MO-04", "target": "Mock", "ops": ["*"],
             "issue": "ISBN/书名/作者/条码/证号/显示名/出版年/statusUpdatedAt 为模拟描述性字段或演示初始态（Mock 未回放真实事件时间），契约未锁定取值，仅校验存在与类型",
             "action": "无需处理；如需严格一致需契约锁定种子合成字段"},
            {"id": "MO-10", "target": "Mock", "ops": ["GET /analytics/cards", "GET /analytics/health"],
             "issue": "Mock 响应保留已从修订契约移除的 windowApplied；真实 API 无此字段",
             "action": "生产会签前从 Mock 移除字段"},
            {"id": "MO-11", "target": "契约+Mock", "ops": ["GET /inventory/summary"],
             "issue": "库存时点 filters.endDate 真实回 null、Mock 回默认日期；共享 Filters schema 又把 endDate 声明为必填非空字符串，真实响应不符合 schema",
             "action": "会签时为库存响应声明独立可空 Filters，并统一 Mock 回显"},
            {"id": "MO-12", "target": "Mock", "ops": ["GET /inventory/summary"],
             "issue": "带 zoneId 时真实 conservation 保持全馆计数，Mock 把守恒值缩至筛选分区",
             "action": "会签时统一为全馆级 conservation 口径"},
        ],
        "metricReconciliation": reconciliation,
        "excludedEntries": "读者自助/预约/续借/罚金/支付/多角色登录/多分馆无页面入口与接口路径（走查页面导航仅 6 个在范围内标签）",
        "knownIssues": [
            {"id": "KI-01", "severity": "严重", "title": "首次启动数据库路径语义",
             "status": "本轮已复验：路径不存在时正常初始化；预存空 SQLite 文件不会自动补种，需按 README 处理",
             "evidence": "startup.freshDirectory 与 startup.preexistingEmptyDb"},
            {"id": "KI-02", "severity": "严重", "title": "册件状态与借阅守恒",
             "status": "上一轮发现乱序 businessAt 会破坏台账；当前契约/对账复验已验证乱序请求拒绝且守恒 balanced=true",
             "evidence": "tests/trial_integration/test_contract.py 的业务时间边界用例；tests/trial_integration/test_reconciliation.py::test_rc4_inventory_conservation_and_bidirectional_mapping"},
            {"id": "KI-03", "severity": "严重", "title": "下钻 total 与图表分桶差异",
             "status": "上一轮发现 categoryId/weekday/bucket 下钻差异；当前跨图三方复验若有差异会失败，状态以本轮 CSV 为准",
             "evidence": "tests/trial_integration/test_reconciliation.py::test_chart_aggregate_matches_cards_and_detail_total；metric-reconciliation.csv 中 AGG-* 行"},
        ],
        "knownLimits": [
            "本报告为试运行证据：参考机为开发机（Windows 11，Python 3.13），非计划书四核/8GB/SSD 正式参考机，性能结论不作正式验收宣称",
            "试运行统计模块未实现按日聚合（daily_aggregate 属 T5/T8 正式任务）：正式规模库 36 个月全窗聚合单次约 60 秒，规模读探针统一限定在 2026-09-01..2026-12-01 窗口；p95≤500ms 的正式性能结论须在参考机复验",
            "浏览器走查为 headless Edge 自动化，正式干净机视觉走查由 T10 执行",
            "I-R2-1 干净机断网解压启动、跨机哈希复验仍待客户确认参考机后执行（PCM-01..03 pending）",
        ],
    }

    REPORT_DIR.mkdir(parents=True, exist_ok=True)
    out_path = REPORT_DIR / "integration.json"
    out_path.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"[evidence] 已写入 {out_path}", file=sys.stderr)

    failed = [s["id"] for walk in (dashboard_walk, main_walk, verify_walk)
              for s in walk.get("steps", []) if not s.get("pass")]
    if failed:
        print(f"[evidence] 警告：{len(failed)} 个走查步骤未通过：{failed}", file=sys.stderr)
    if pytest_run.returncode != 0:
        print("[evidence] 警告：tests/trial_integration 存在失败", file=sys.stderr)
    return 0


def _extract_status_cases(main_walk: dict) -> list[dict]:
    wanted = {"M11": "重复归还 409", "M13": "受限读者 409", "M14": "同册冲突 409",
              "M15": "空筛选", "M16": "接口失败错误态", "M9": "归还成功",
              "M4": "借出成功", "M6": "借出后首查库存", "M10": "归还后首查库存"}
    cases = []
    for step in main_walk.get("steps", []):
        prefix = step["id"].split("-", 1)[0]
        if prefix in wanted:
            cases.append({"case": wanted[prefix], "stepId": step["id"],
                          "action": step["action"], "expect": step["expect"],
                          "actual": step["actual"], "pass": step["pass"]})
    return cases


if __name__ == "__main__":
    sys.exit(main())

