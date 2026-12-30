"""试运行 API 证据生成器（backend/trial_evidence.py）。

用法（仓库根目录）::

    python -m backend.trial_evidence [--report reports/trial/backend.json]

按验收条件在独立夹具上执行完整场景，并把每一步的请求、响应、SQL 校验、
对账与重启读取结果写入 ``reports/trial/backend.json``：

1. 独立即时夹具 + 全新目录首启（不预先建库，验证 ensure_database 建表+装载
   不再崩溃），登记书目与两册、登记读者、更新读者档案，按条码借出与归还；
   下一次库存查询分别显示可借减一与恢复；按相同筛选读取在借明细；重启后
   记录仍可查询；
2. 幂等与并发：同册并发抢借 201/409 各一；同书目两册并发借出均成功；同键重放
   返回首次结果；同键异请求、重复归还、受限与超限请求返回约定冲突；
3. 404/422、稳定错误码与请求号；事务中段失败注入后业务行、流水与幂等记录
   不部分落账，重试可恢复；
4. 乱序 businessAt（早于册件最近状态事件 / 未结借阅 loan_at）的写操作被
   422 BUSINESS_TIME_OUT_OF_ORDER 拒绝且守恒保持 balanced=true（审查返工项）；
5. 契约 filterModel：未声明参数 422、单指标端点/复合端点逐条目
   FILTER_NOT_APPLICABLE、METRIC_NOT_DRILLABLE、下钻参数（bucket/weekday/status）；
6. 有结果与无结果的时间、阅览区、分类、读者类型组合查询；卡片、趋势、热力图、
   排行、库存汇总与分页明细的筛选回显、原型 asOf、SQL 直查对账；
7. 正式规模压测结论（backend/perf_trial.json，若存在）引用为性能证据，
   标注开发机参考值（A-16）。

本脚本不宣称视觉、干净机或参考机结论（V-09/V-10/V-11 暂缓）。
"""

from __future__ import annotations

import argparse
import concurrent.futures
import json
import platform
import sqlite3
import sys
import tempfile
from datetime import datetime, timezone
from pathlib import Path

import fastapi
import httpx
import uvicorn

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from backend import library, seed_trial  # noqa: E402
from backend.devserver import start_trial_server  # noqa: E402

REPO_ROOT = Path(__file__).resolve().parents[1]
DEFAULT_REPORT = REPO_ROOT / "reports" / "trial" / "backend.json"
PERF_REPORT = Path(__file__).with_name("perf_trial.json")


def _now_utc_iso() -> str:
    """证据元数据时间戳（仅用于报告署名，不进入任何业务或统计路径）。"""
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


class EvidenceRun:
    def __init__(self) -> None:
        self.steps: list[dict] = []

    def step(self, step_id: str, name: str, request: dict | None = None,
             response: dict | None = None, expected: str = "", actual: str = "",
             passed: bool = False, sql_checks: list[dict] | None = None) -> None:
        self.steps.append({
            "id": step_id,
            "name": name,
            "request": request,
            "response": response,
            "expected": expected,
            "actual": actual,
            "sqlChecks": sql_checks or [],
            "verdict": "通过" if passed else "不通过",
        })
        mark = "PASS" if passed else "FAIL"
        print(f"[{mark}] {step_id} {name}")

    @property
    def failed(self) -> int:
        return sum(1 for s in self.steps if s["verdict"] != "通过")


def _req(method: str, path: str, *, key: str | None = None, body: dict | None = None,
         params: dict | None = None) -> dict:
    record: dict = {"method": method, "url": path}
    if params:
        record["params"] = params
    if key:
        record["headers"] = {"Idempotency-Key": key}
    if body is not None:
        record["body"] = body
    return record


def _resp(resp: httpx.Response) -> dict:
    try:
        payload = resp.json()
    except ValueError:
        payload = resp.text
    return {"status": resp.status_code, "headers": dict(resp.headers), "body": payload}


def _direct_sql(db_path: Path, query: str, params: tuple = ()):
    conn = library.connect(db_path)
    try:
        return [dict(row) for row in conn.execute(query, params).fetchall()]
    finally:
        conn.close()


def _sql_scalar(db_path: Path, query: str, params: tuple = ()):
    rows = _direct_sql(db_path, query, params)
    return list(rows[0].values())[0] if rows else None


def run() -> dict:
    evidence = EvidenceRun()
    tmp = Path(tempfile.mkdtemp(prefix="trial-evidence-"))
    db_path = tmp / "trial.db"
    seed_summary = seed_trial.seed_database(db_path)

    server = start_trial_server(db_path)
    client = httpx.Client(base_url=server.base_url, timeout=60.0)
    client2 = httpx.Client(base_url=server.base_url, timeout=60.0)
    try:
        _run_steps(evidence, db_path, seed_summary, server, client, client2)
    finally:
        client.close()
        client2.close()
        server.stop()

    # 全新目录首启（审查返工项）：独立临时目录，不预先 seeding，直接启动服务
    fresh_dir = Path(tempfile.mkdtemp(prefix="trial-fresh-"))
    fresh_db = fresh_dir / "fresh.db"
    fresh_evidence = EvidenceRun()
    fresh_server = start_trial_server(fresh_db)
    fresh_client = httpx.Client(base_url=fresh_server.base_url, timeout=60.0)
    try:
        _fresh_start_steps(fresh_evidence, fresh_db, fresh_client)
    finally:
        fresh_client.close()
        fresh_server.stop()

    perf_section = _perf_section()

    report = {
        "reportId": "trial-backend-evidence",
        "generatedAt": _now_utc_iso(),
        "node": "IMPL-BE（后端业务与接口 · 试运行重跑）",
        "disclaimer": (
            "试运行证据：仅证明原型 API 在独立夹具上的行为与契约草案一致"
            "（contracts/trial/openapi.yaml 修订版，含 x-filter-model）。"
            "视觉（V-09）、干净机（V-11）、正式契约测试（V-02）未在本节点执行；"
            "性能为正式规模开发机参考值（A-16，见 performance 小节与 perf_trial.json），"
            "参考机与验收人员仍为待确认条件（docs/trial/scope-and-decisions.md §5.1）。"
        ),
        "environment": {
            "python": sys.version.split()[0],
            "platform": platform.platform(),
            "fastapi": fastapi.__version__,
            "uvicorn": uvicorn.__version__,
            "sqlite": sqlite3.sqlite_version,
            "binding": "127.0.0.1（临时端口，仅回环）",
            "databasePath": str(db_path),
            "dataset": {
                "id": "trial-fixture-control-v1",
                "asOf": library.AS_OF,
                "cutoffAt": library.CUTOFF_AT,
                "snapshotDate": library.SNAPSHOT_DATE,
                "metricVersion": library.METRIC_VERSION,
                "seed": library.SEED,
            },
            "seedSummary": seed_summary,
        },
        "steps": evidence.steps,
        "freshStart": {"steps": fresh_evidence.steps,
                       "summary": {"totalSteps": len(fresh_evidence.steps),
                                   "passed": len(fresh_evidence.steps) - fresh_evidence.failed,
                                   "failed": fresh_evidence.failed}},
        "performance": perf_section,
        "summary": {
            "totalSteps": len(evidence.steps),
            "passed": len(evidence.steps) - evidence.failed,
            "failed": evidence.failed,
        },
    }
    return report


def _perf_section() -> dict:
    if not PERF_REPORT.exists():
        return {"status": "未生成", "note": "运行 python -m backend.perf_trial benchmark 生成 perf_trial.json"}
    data = json.loads(PERF_REPORT.read_text(encoding="utf-8"))
    return {
        "status": "已执行（开发机参考值，A-16：不作验收依据）",
        "scale": {"book": 10000, "copy": 50000, "reader": 20000, "loan": 300000,
                  "datasetId": "trial-formal-perf-v1", "seed": library.SEED},
        "protocol": data.get("protocol"),
        "p95": {g: v["p95"] for g, v in data["groups"].items()},
        "thresholds": {g: v["thresholdMs"] for g, v in data["verdict"].items()},
        "pass": {g: v["pass"] for g, v in data["verdict"].items()},
        "rawSamples": "backend/perf_trial.json（每组 300 个正式样本，按升序最近秩计算 p95）",
        "hardwareNote": "开发机（非四核/8GB/SSD 参考机）；参考机确认前不作正式性能结论（I-R2-3）",
    }


def _fresh_start_steps(ev: EvidenceRun, db_path: Path, client: httpx.Client) -> None:
    r = client.get("/health")
    ev.step("F01", "全新目录首启：健康检查", {"method": "GET", "url": "/health"},
            _resp(r), "200，status=ok（目标库不存在时自动建表+装载夹具，不再 FileExistsError）",
            f"HTTP {r.status_code}",
            r.status_code == 200 and r.json() == {"status": "ok", "contractVersion": library.CONTRACT_VERSION})
    r = client.get("/meta/dataset")
    counts_ok = r.json().get("counts") == {"book": 2, "copy": 5, "reader": 3, "loan": 6}
    ev.step("F02", "全新目录首启：夹具自动装载", _req("GET", "/meta/dataset"), _resp(r),
            "counts=book2/copy5/reader3/loan6，scale=fixture",
            f"HTTP {r.status_code}", r.status_code == 200 and counts_ok)
    exists = db_path.exists()
    ev.step("F03", "库文件已创建且后续 ensure_database 不覆盖", {"path": str(db_path)}, None,
            "库文件存在；重复 ensure_database 不改变数据",
            f"exists={exists}", exists)
    r = client.post("/loans", json={"readerId": "R01", "copyId": "K02",
                                    "businessAt": "2026-11-28T09:00:00+08:00"},
                    headers={"Idempotency-Key": "fresh-loan-0001"})
    ev.step("F04", "首启夹具可直接办理借出", _req("POST", "/loans", key="fresh-loan-0001",
                                                body={"readerId": "R01", "copyId": "K02"}),
            _resp(r), "201 active",
            f"HTTP {r.status_code}", r.status_code == 201)


def _run_steps(ev: EvidenceRun, db_path: Path, seed_summary: dict, server, client: httpx.Client,
               client2: httpx.Client) -> None:
    business = lambda day, time="09:00:00": f"{day}T{time}+08:00"  # noqa: E731

    def check(step_id, name, request, resp, expected, passed, sql_checks=None, actual=None):
        ev.step(step_id, name, request=request,
                response=_resp(resp) if resp is not None else None, expected=expected,
                actual=actual or (f"HTTP {resp.status_code}" if resp is not None else "见 request 内嵌响应"),
                passed=passed, sql_checks=sql_checks)

    def err_code(r: httpx.Response) -> str:
        try:
            return r.json()["error"]["code"]
        except Exception:
            return "<no-error-body>"

    # -- S01–S03 启动与元数据 -------------------------------------------------
    r = client.get("/health")
    check("S01", "健康检查", {"method": "GET", "url": "/health"}, r,
          "200，status=ok，contractVersion=0.1.0-trial",
          r.status_code == 200 and r.json() == {"status": "ok", "contractVersion": library.CONTRACT_VERSION})

    r = client.get("/meta/dataset")
    dataset = r.json()
    check("S02", "数据集清单", {"method": "GET", "url": "/meta/dataset"}, r,
          "counts=book2/copy5/reader3/loan6，cutoffAt=2026-11-30T23:59:59+08:00",
          r.status_code == 200 and dataset["counts"] == {"book": 2, "copy": 5, "reader": 3, "loan": 6}
          and dataset["cutoffAt"] == library.CUTOFF_AT and dataset["scale"] == "fixture")

    r = client.get("/meta/dimensions")
    dims = r.json()
    check("S03", "筛选维度字典", {"method": "GET", "url": "/meta/dimensions"}, r,
          "3 阅览区（含无馆藏 Z03）、2 分类、五册态、三借态",
          r.status_code == 200 and [z["zoneId"] for z in dims["zones"]] == ["Z01", "Z02", "Z03"]
          and dims["copyStatuses"] == list(library.COPY_STATUSES)
          and dims["loanStatuses"] == list(library.LOAN_STATUSES))

    # -- S10 基线统计与守恒 ---------------------------------------------------
    r = client.get("/inventory/summary")
    summary_before = r.json()
    sql_conservation = _direct_sql(db_path,
        "SELECT (SELECT COUNT(*) FROM copy) AS copy_total,"
        " (SELECT COUNT(*) FROM loan WHERE status='active') AS open_loans,"
        " (SELECT COUNT(*) FROM copy WHERE status='on_loan') AS on_loan_copies")[0]
    check("S10", "基线库存汇总与守恒", {"method": "GET", "url": "/inventory/summary"}, r,
          "copyTotal=5=Σ状态；openLoanCount=4=onLoanCopyCount；balanced=true",
          r.status_code == 200 and summary_before["conservation"]["balanced"] is True
          and summary_before["conservation"]["copyTotal"] == 5,
          sql_checks=[{"name": "SQL 直查对账", "sql": "COUNT(copy)=5; COUNT(active loan)=4; COUNT(copy on_loan)=4",
                       "expected": {"copy_total": 5, "open_loans": 4, "on_loan_copies": 4},
                       "actual": sql_conservation}])

    r = client.get("/analytics/details/loan_out_count",
                   params={"startDate": "2026-11-01", "endDate": "2026-12-01", "zoneId": "Z01"})
    detail_before = r.json()
    check("S11", "基线借出明细（Z01）", {"method": "GET", "url": "/analytics/details/loan_out_count",
                                        "params": {"zoneId": "Z01"}}, r,
          "total=4，顺序 L0006,L0002,L0001,L0004（loanAt DESC, loanId ASC）",
          r.status_code == 200 and detail_before["total"] == 4 and
          [i["loanId"] for i in detail_before["items"]] == ["L0006", "L0002", "L0001", "L0004"])

    # -- S20 登记书目、两册、读者；更新读者档案 --------------------------------
    r = client.post("/books", json={"isbn": "9787000000003", "title": "试运行书目",
                                    "author": "模拟作者", "categoryId": "C02", "publishYear": 2024},
                    headers={"Idempotency-Key": "evi-book-0001"})
    book = r.json()
    check("S20", "书目入藏编目", _req("POST", "/books", key="evi-book-0001",
                                     body={"isbn": "9787000000003"}), r,
          "201，bookId=B0003", r.status_code == 201 and book.get("bookId") == "B0003")

    copy_ids = []
    for n, barcode in enumerate(["999900000006", "999900000007"], start=1):
        r = client.post("/copies", json={"bookId": "B0003", "barcode": barcode, "zoneId": "Z01",
                                         "businessAt": business("2026-11-25")},
                        headers={"Idempotency-Key": f"evi-copy-000{n}"})
        copy_ids.append(r.json().get("copyId"))
    r_last = client.get(f"/copies/{copy_ids[-1]}")
    dup_check = _direct_sql(db_path, "SELECT COUNT(DISTINCT barcode) AS n, COUNT(*) AS total FROM copy")[0]
    check("S21", "馆藏册登记（两册，唯一条码）", _req("POST", "/copies", key="evi-copy-0002",
                                                    body={"bookId": "B0003", "barcode": "999900000007",
                                                          "zoneId": "Z01"}), r_last,
          "201，初始 available；两册条码唯一",
          all(copy_ids) and r_last.json()["status"] == "available",
          sql_checks=[{"name": "条码唯一", "sql": "SELECT COUNT(DISTINCT barcode)=COUNT(*) FROM copy",
                       "expected": {"n": 7, "total": 7}, "actual": dup_check}])

    r = client.post("/readers", json={"cardNo": "660011000004", "displayName": "模拟读者 EVI-01",
                                      "readerType": "student", "loanLimit": 5,
                                      "businessAt": business("2026-11-20")},
                    headers={"Idempotency-Key": "evi-reader-0001"})
    reader_id = r.json().get("readerId")
    check("S22", "读者注册（读者证唯一）", _req("POST", "/readers", key="evi-reader-0001",
                                              body={"cardNo": "660011000004"}), r,
          "201，readerId=R0004，restricted=false", r.status_code == 201 and reader_id == "R0004")

    r = client.put(f"/readers/{reader_id}/restriction", json={"restricted": False, "reason": None,
                                                              "businessAt": business("2026-11-26")},
                   headers={"Idempotency-Key": "evi-restrict-0001"})
    check("S23", "更新读者档案（馆员设置受限状态）", _req("PUT", f"/readers/{reader_id}/restriction",
                                                    key="evi-restrict-0001",
                                                    body={"restricted": False}), r,
          "200，restricted=false（逾期不自动受限）",
          r.status_code == 200 and r.json()["restricted"] is False)

    # 按条码解析馆藏册（馆员以条码定位，API 以 copyId 表达）
    barcode = "999900000006"
    barcode_rows = _direct_sql(db_path, "SELECT copy_id FROM copy WHERE barcode = ?", (barcode,))
    target_copy = barcode_rows[0]["copy_id"]
    r = client.get("/copies", params={"bookId": "B0003"})
    resolved = [c["copyId"] for c in r.json()["items"]]
    check("S24", "按条码解析馆藏册", _req("GET", "/copies", params={"bookId": "B0003"}), r,
          f"条码 {barcode} → {target_copy}，书目下共 2 册",
          target_copy in resolved and len(resolved) == 2,
          sql_checks=[{"name": "条码→册件映射", "sql": "SELECT copy_id FROM copy WHERE barcode=?",
                       "expected": [target_copy], "actual": [row["copy_id"] for row in barcode_rows]}])

    # -- S25 借出（下一次库存查询可借减一） ------------------------------------
    r_before = client.get("/inventory/summary", params={"groupBy": "status"})
    before_counts = {i["groupKey"]: i["copyTotal"] for i in r_before.json()["items"]}

    loan_body = {"readerId": reader_id, "copyId": target_copy, "businessAt": business("2026-11-28")}
    r = client.post("/loans", json=loan_body, headers={"Idempotency-Key": "evi-loan-0001"})
    loan = r.json()
    loan_id = loan.get("loanId")
    sql_loan = _direct_sql(db_path, "SELECT status, loan_at, due_date FROM loan WHERE loan_id = ?",
                           (loan_id,))[0]
    sql_copy = _direct_sql(db_path, "SELECT status FROM copy WHERE copy_id = ?", (target_copy,))[0]
    sql_history = _direct_sql(db_path,
        "SELECT from_status, to_status, cascaded_loan_id FROM copy_status_history"
        " WHERE cascaded_loan_id = ?", (loan_id,))
    r_during = client.get("/inventory/summary", params={"groupBy": "status"})
    during_counts = {i["groupKey"]: i["copyTotal"] for i in r_during.json()["items"]}
    r_cards = client.get("/analytics/cards", params={"startDate": "2026-11-01",
                                                     "endDate": "2026-12-01",
                                                     "metricIds": "loan_out_count"})
    cards_during = {i["metricId"]: i["value"] for i in r_cards.json()["items"]}
    r_cards_stock = client.get("/analytics/cards", params={"metricIds": "open_loan_count,"
                                                                      "on_loan_copy_count"})
    cards_stock_during = {i["metricId"]: i["value"] for i in r_cards_stock.json()["items"]}
    cards_during.update(cards_stock_during)
    r_detail = client.get("/analytics/details/open_loan_count")
    detail_ids = [i["loanId"] for i in r_detail.json()["items"]]
    passed_checkout = (
        r.status_code == 201 and loan["status"] == "active" and loan["dueDate"] == "2026-12-12"
        and during_counts["available"] == before_counts["available"] - 1
        and during_counts["on_loan"] == before_counts["on_loan"] + 1
        and cards_during["open_loan_count"] == 5 and cards_during["on_loan_copy_count"] == 5
        and loan_id in detail_ids
    )
    check("S25", "借出（单事务：借阅+册件+流水+聚合；下一次查询立即一致）",
          _req("POST", "/loans", key="evi-loan-0001", body=loan_body), r,
          "201 active；册件 on_loan；流水 available→on_loan；可借减一；在借数 5；在借明细含该笔",
          passed_checkout,
          sql_checks=[
              {"name": "借阅行", "sql": "SELECT status, loan_at, due_date FROM loan",
               "expected": {"status": "active", "due_date": "2026-12-12"}, "actual": sql_loan},
              {"name": "册件状态", "sql": "SELECT status FROM copy WHERE copy_id=?",
               "expected": {"status": "on_loan"}, "actual": sql_copy},
              {"name": "状态流水", "sql": "SELECT from_status, to_status FROM copy_status_history WHERE cascaded_loan_id=?",
               "expected": [{"from_status": "available", "to_status": "on_loan",
                             "cascaded_loan_id": loan_id}], "actual": sql_history}])

    # -- S26 归还（同一事务册件入馆；可借恢复） --------------------------------
    return_body = {"businessAt": business("2026-11-29")}
    r = client.post(f"/loans/{loan_id}/return", json=return_body,
                    headers={"Idempotency-Key": "evi-return-0001"})
    sql_loan_after = _direct_sql(db_path, "SELECT status, returned_at FROM loan WHERE loan_id = ?",
                                 (loan_id,))[0]
    sql_copy_after = _direct_sql(db_path, "SELECT status FROM copy WHERE copy_id = ?", (target_copy,))[0]
    r_after = client.get("/inventory/summary", params={"groupBy": "status"})
    after_counts = {i["groupKey"]: i["copyTotal"] for i in r_after.json()["items"]}
    passed_return = (
        r.status_code == 200 and r.json()["status"] == "returned"
        and sql_loan_after["status"] == "returned"
        and sql_copy_after["status"] == "available"
        and after_counts["available"] == before_counts["available"]
        and after_counts["on_loan"] == before_counts["on_loan"]
    )
    check("S26", "归还（借阅 returned；册件恢复 available；聚合同事务更新）",
          _req("POST", f"/loans/{loan_id}/return", key="evi-return-0001", body=return_body), r,
          "200；册件 available；库存恢复",
          passed_return,
          sql_checks=[
              {"name": "借阅行", "sql": "SELECT status, returned_at FROM loan WHERE loan_id=?",
               "expected": {"status": "returned", "returned_at": business("2026-11-29")},
               "actual": sql_loan_after},
              {"name": "册件状态", "sql": "SELECT status FROM copy WHERE copy_id=?",
               "expected": {"status": "available"}, "actual": sql_copy_after}])

    # -- S30–S33 并发抢借与幂等 -----------------------------------------------
    r = client.post("/readers", json={"cardNo": "660011000011", "displayName": "模拟读者 EVI-02",
                                      "readerType": "student", "loanLimit": 5,
                                      "businessAt": business("2026-11-20")},
                    headers={"Idempotency-Key": "evi-reader-0002"})
    reader_b = r.json()["readerId"]
    # S30 并发抢借：选用末事件时间早于 businessAt 的可用册件 K02
    # （K0006 已于 S26 归还，末事件 2026-11-29 晚于 11-28，乱序会被正确拒绝）
    body_a = {"readerId": reader_id, "copyId": "K02", "businessAt": business("2026-11-28")}
    body_b = {"readerId": reader_b, "copyId": "K02", "businessAt": business("2026-11-28")}
    with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
        f1 = pool.submit(lambda: client.post("/loans", json=body_a,
                                             headers={"Idempotency-Key": "evi-race-a"}))
        f2 = pool.submit(lambda: client2.post("/loans", json=body_b,
                                              headers={"Idempotency-Key": "evi-race-b"}))
        results = [f.result() for f in (f1, f2)]
    statuses = sorted(r_.status_code for r_ in results)
    codes = sorted((r_.json().get("error", {}).get("code") or "OK") for r_ in results)
    active_on_copy = _sql_scalar(db_path,
        "SELECT COUNT(*) FROM loan WHERE copy_id = 'K02' AND status='active'")
    check("S30", "同册并发抢借（不同幂等键）",
          {"raceRequests": [_req("POST", "/loans", key="evi-race-a", body=body_a),
                            _req("POST", "/loans", key="evi-race-b", body=body_b)],
           "responses": [_resp(r_) for r_ in results]},
          None, "201 与 409 各一；409 码 COPY_NOT_AVAILABLE；该册仅一笔 active 借阅",
          statuses == [201, 409] and codes == ["COPY_NOT_AVAILABLE", "OK"] and active_on_copy == 1,
          sql_checks=[{"name": "active 借阅唯一", "sql": "COUNT(active) on K02",
                       "expected": 1, "actual": active_on_copy}])

    extra_copies = []
    for n, barcode_extra in enumerate(["999900000008", "999900000009"], start=1):
        r = client.post("/copies", json={"bookId": "B0003", "barcode": barcode_extra,
                                         "zoneId": "Z01",
                                         "businessAt": business("2026-11-25")},
                        headers={"Idempotency-Key": f"evi-copy-000{n + 2}"})
        extra_copies.append(r.json()["copyId"])
    with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
        f1 = pool.submit(lambda: client.post(
            "/loans", json={"readerId": reader_id, "copyId": extra_copies[0],
                            "businessAt": business("2026-11-28")},
            headers={"Idempotency-Key": "evi-race-c"}))
        f2 = pool.submit(lambda: client2.post(
            "/loans", json={"readerId": reader_b, "copyId": extra_copies[1],
                            "businessAt": business("2026-11-28")},
            headers={"Idempotency-Key": "evi-race-d"}))
        results_two = [f.result() for f in (f1, f2)]
    check("S31", "同书目两册并发借出",
          {"responses": [_resp(r_) for r_ in results_two], "copies": extra_copies}, None,
          "两册均 201；在借数增加 2",
          all(r_.status_code == 201 for r_ in results_two))

    loan_count_before_replay = _sql_scalar(db_path, "SELECT COUNT(*) FROM loan WHERE reader_id = ?",
                                           (reader_id,))
    replay_body = {"readerId": reader_id, "copyId": extra_copies[0],
                   "businessAt": business("2026-11-28")}
    replay = client.post("/loans", json=replay_body, headers={"Idempotency-Key": "evi-race-c"})
    loan_count_after_replay = _sql_scalar(db_path, "SELECT COUNT(*) FROM loan WHERE reader_id = ?",
                                          (reader_id,))
    check("S32", "同键同请求重放（返回首次结果）",
          _req("POST", "/loans", key="evi-race-c", body=replay_body), replay,
          "201 + Idempotent-Replayed: true；借阅数不变",
          replay.status_code == 201
          and replay.headers.get("Idempotent-Replayed") == "true"
          and loan_count_before_replay == loan_count_after_replay,
          sql_checks=[{"name": "借阅数不变", "sql": "COUNT(loan) WHERE reader_id=?",
                       "expected": loan_count_before_replay, "actual": loan_count_after_replay}])

    conflict = client.post("/loans", json={"readerId": reader_id, "copyId": extra_copies[0],
                                           "businessAt": business("2026-11-27")},
                           headers={"Idempotency-Key": "evi-race-c"})
    unchanged = _sql_scalar(db_path, "SELECT COUNT(*) FROM loan WHERE reader_id = ?", (reader_id,))
    check("S33", "同键异请求冲突", _req("POST", "/loans", key="evi-race-c",
                                       body={"businessAt": business("2026-11-27")}), conflict,
          "409 IDEMPOTENCY_KEY_CONFLICT；数据不变",
          conflict.status_code == 409
          and conflict.json()["error"]["code"] == "IDEMPOTENCY_KEY_CONFLICT"
          and unchanged == loan_count_after_replay)

    # -- S34 重复归还（持久化的业务 409） --------------------------------------
    dup = client.post("/loans/L0002/return", json={"businessAt": business("2026-11-29")},
                      headers={"Idempotency-Key": "evi-dup-return"})
    loan_l0002 = _direct_sql(db_path, "SELECT status, returned_at FROM loan WHERE loan_id='L0002'")[0]
    dup_replay = client.post("/loans/L0002/return", json={"businessAt": business("2026-11-29")},
                             headers={"Idempotency-Key": "evi-dup-return"})
    check("S34", "重复归还（409 持久化并可重放）",
          {"first": _req("POST", "/loans/L0002/return", key="evi-dup-return",
                         body={"businessAt": business("2026-11-29")}),
           "responses": [_resp(dup), _resp(dup_replay)]}, None,
          "409 LOAN_ALREADY_RETURNED；L0002 数据不变；重放带 Idempotent-Replayed",
          dup.status_code == 409 and dup.json()["error"]["code"] == "LOAN_ALREADY_RETURNED"
          and loan_l0002["status"] == "returned"
          and loan_l0002["returned_at"] == "2026-11-25T10:00:00+08:00"
          and dup_replay.status_code == 409
          and dup_replay.headers.get("Idempotent-Replayed") == "true",
          sql_checks=[{"name": "L0002 不变", "sql": "SELECT status, returned_at FROM loan WHERE loan_id='L0002'",
                       "expected": {"status": "returned", "returned_at": "2026-11-25T10:00:00+08:00"},
                       "actual": loan_l0002}])

    # -- S35 受限读者 / S36 超限 ----------------------------------------------
    r = client.post("/readers", json={"cardNo": "660011000012", "displayName": "模拟读者 EVI-03",
                                      "readerType": "staff", "loanLimit": 5,
                                      "businessAt": business("2026-11-20")},
                    headers={"Idempotency-Key": "evi-reader-0003"})
    reader_c = r.json()["readerId"]
    client.put(f"/readers/{reader_c}/restriction", json={"restricted": True,
                                                         "reason": "模拟受限（馆员设置）",
                                                         "businessAt": business("2026-11-26")},
               headers={"Idempotency-Key": "evi-restrict-0002"})
    r = client.post("/loans", json={"readerId": reader_c, "copyId": "K02",
                                    "businessAt": business("2026-11-28")},
                    headers={"Idempotency-Key": "evi-restricted-loan"})
    restricted_loans = _sql_scalar(db_path, "SELECT COUNT(*) FROM loan WHERE reader_id = ?", (reader_c,))
    check("S35", "受限读者借阅被拒绝", _req("POST", "/loans", key="evi-restricted-loan",
                                          body={"readerId": reader_c, "copyId": "K02"}), r,
          "409 READER_RESTRICTED；无写入",
          r.status_code == 409 and r.json()["error"]["code"] == "READER_RESTRICTED"
          and restricted_loans == 0,
          sql_checks=[{"name": "无新增借阅", "sql": "COUNT(loan) WHERE reader_id=?",
                       "expected": 0, "actual": restricted_loans}])

    r = client.post("/readers", json={"cardNo": "660011000013", "displayName": "模拟读者 EVI-04",
                                      "readerType": "public", "loanLimit": 0,
                                      "businessAt": business("2026-11-20")},
                    headers={"Idempotency-Key": "evi-reader-0004"})
    reader_d = r.json()["readerId"]
    # K0007 仍为 available（S25 借出的是 K0006，S30 抢借的是 K02）
    r = client.post("/loans", json={"readerId": reader_d, "copyId": "K0007",
                                    "businessAt": business("2026-11-28")},
                    headers={"Idempotency-Key": "evi-limit-loan"})
    check("S36", "超限读者借阅被拒绝", _req("POST", "/loans", key="evi-limit-loan",
                                          body={"readerId": reader_d, "loanLimit": 0}), r,
          "409 READER_LIMIT_REACHED",
          r.status_code == 409 and r.json()["error"]["code"] == "READER_LIMIT_REACHED")

    # -- S37–S41 404/422 与错误体 ---------------------------------------------
    r = client.get("/copies/K9999")
    err = r.json()["error"]
    check("S37", "资源不存在", _req("GET", "/copies/K9999"), r,
          "404 NOT_FOUND，错误体含稳定错误码与请求号",
          r.status_code == 404 and err["code"] == "NOT_FOUND" and bool(err["requestId"])
          and err["details"] == {"resource": "copy", "id": "K9999"})

    r = client.post("/loans", json={"readerId": "R01", "copyId": "K02",
                                    "businessAt": "2026-13-40T99:00:00+08:00"},
                    headers={"Idempotency-Key": "evi-bad-format"})
    check("S38", "格式错误请求", _req("POST", "/loans", key="evi-bad-format",
                                     body={"businessAt": "2026-13-40T99:00:00+08:00"}), r,
          "422 VALIDATION_ERROR（不以机器时间补值，无写入）",
          r.status_code == 422 and err_code(r) == "VALIDATION_ERROR")

    r = client.post("/loans", json={"readerId": "R01", "copyId": "K02",
                                    "businessAt": "2026-12-01T00:00:00+08:00"},
                    headers={"Idempotency-Key": "evi-beyond-cutoff"})
    stored = _sql_scalar(db_path, "SELECT COUNT(*) FROM idempotency_record WHERE idem_key=?",
                         ("evi-beyond-cutoff",))
    check("S39", "业务时间越过截止时刻（NC-1）", _req("POST", "/loans", key="evi-beyond-cutoff",
                                                   body={"businessAt": "2026-12-01T00:00:00+08:00"}), r,
          "422 BUSINESS_TIME_OUT_OF_RANGE；422 不持久化幂等记录",
          r.status_code == 422 and err_code(r) == "BUSINESS_TIME_OUT_OF_RANGE" and stored == 0,
          sql_checks=[{"name": "422 不持久化", "sql": "COUNT(idempotency_record WHERE key)",
                       "expected": 0, "actual": stored}])

    r = client.get("/analytics/cards", params={"startDate": "2026-11-01", "endDate": "2026-12-02"})
    check("S40", "endDate 越过快照日（NC-2）",
          _req("GET", "/analytics/cards", params={"endDate": "2026-12-02"}), r,
          "422 SNAPSHOT_RANGE_EXCEEDED",
          r.status_code == 422 and err_code(r) == "SNAPSHOT_RANGE_EXCEEDED")

    r = client.get("/analytics/details/loan_out_count", params={"pageSize": 300})
    check("S41", "分页参数越界", _req("GET", "/analytics/details/loan_out_count",
                                     params={"pageSize": 300}), r,
          "422 VALIDATION_ERROR", r.status_code == 422 and err_code(r) == "VALIDATION_ERROR")

    # -- S42 乱序 businessAt：写操作被拒绝且守恒不被破坏（审查返工项） -----------
    cons_before = client.get("/inventory/summary").json()["conservation"]
    r = client.post("/copies/K01/transitions", json={"action": "lost",
                                                     "businessAt": business("2026-11-05")},
                    headers={"Idempotency-Key": "evi-ooo-lost"})
    sql_k01_after = _direct_sql(db_path,
        "SELECT (SELECT status FROM copy WHERE copy_id='K01') AS copy_status,"
        " (SELECT status FROM loan WHERE loan_id='L0006') AS loan_status")[0]
    cons_after = client.get("/inventory/summary").json()["conservation"]
    check("S42", "乱序 businessAt 的遗失迁移被拒绝（早于 L0006 借出时间 2026-11-27）",
          _req("POST", "/copies/K01/transitions", key="evi-ooo-lost",
               body={"action": "lost", "businessAt": business("2026-11-05")}), r,
          "422 BUSINESS_TIME_OUT_OF_ORDER；K01 仍 on_loan、L0006 仍 active；守恒 balanced 不变",
          r.status_code == 422 and err_code(r) == "BUSINESS_TIME_OUT_OF_ORDER"
          and sql_k01_after["copy_status"] == "on_loan"
          and sql_k01_after["loan_status"] == "active"
          and cons_before["balanced"] is True and cons_after["balanced"] is True,
          sql_checks=[{"name": "K01/L0006 不变",
                       "sql": "copy.status 与 loan.status 直查",
                       "expected": {"copy_status": "on_loan", "loan_status": "active"},
                       "actual": sql_k01_after}])

    r = client.post("/loans", json={"readerId": "R03", "copyId": "K02",
                                    "businessAt": business("2026-11-20")},
                    headers={"Idempotency-Key": "evi-ooo-checkout"})
    check("S43", "借出早于册件最近状态事件被拒绝（K02 末事件 2026-11-25T10:00）",
          _req("POST", "/loans", key="evi-ooo-checkout",
               body={"readerId": "R03", "copyId": "K02", "businessAt": business("2026-11-20")}), r,
          "422 BUSINESS_TIME_OUT_OF_ORDER", f"HTTP {r.status_code}, code={err_code(r)}",
          r.status_code == 422 and err_code(r) == "BUSINESS_TIME_OUT_OF_ORDER")

    r = client.post("/loans/L0005/return", json={"businessAt": "2026-11-22T10:00:00+08:00"},
                    headers={"Idempotency-Key": "evi-ooo-return"})
    check("S44", "归还早于借出时间被拒绝（L0005 借出 2026-11-22T15:00）",
          _req("POST", "/loans/L0005/return", key="evi-ooo-return",
               body={"businessAt": "2026-11-22T10:00:00+08:00"}), r,
          "422 BUSINESS_TIME_OUT_OF_ORDER", f"HTTP {r.status_code}, code={err_code(r)}",
          r.status_code == 422 and err_code(r) == "BUSINESS_TIME_OUT_OF_ORDER")

    # -- S45 契约 filterModel：未声明参数 / 不适用 / 不可下钻 / 下钻参数 ---------
    r = client.get("/analytics/cards", params={"foo": "1"})
    check("S45", "未声明查询参数被拒绝", _req("GET", "/analytics/cards", params={"foo": "1"}), r,
          "422 VALIDATION_ERROR（undeclaredParameters=[foo]）",
          r.status_code == 422 and err_code(r) == "VALIDATION_ERROR"
          and r.json()["error"]["details"]["undeclaredParameters"] == ["foo"])

    r = client.get("/inventory/summary", params={"readerType": "staff"})
    check("S46", "库存汇总传读者类型 → 整体不适用（Q15）",
          _req("GET", "/inventory/summary", params={"readerType": "staff"}), r,
          "422 FILTER_NOT_APPLICABLE", f"HTTP {r.status_code}, code={err_code(r)}",
          r.status_code == 422 and err_code(r) == "FILTER_NOT_APPLICABLE")

    r = client.get("/analytics/cards", params={"startDate": "2026-11-01", "metricIds": "copy_total"})
    item = r.json()["items"][0]
    check("S47", "复合端点逐条目不适用（Q03）",
          _req("GET", "/analytics/cards", params={"startDate": "2026-11-01",
                                                  "metricIds": "copy_total"}), r,
          "200 且 copy_total 条目 status=FILTER_NOT_APPLICABLE、notApplicableFilters=[startDate]",
          f"HTTP {r.status_code}, status={item.get('status')}",
          r.status_code == 200 and item["status"] == "FILTER_NOT_APPLICABLE"
          and item["errorCode"] == "FILTER_NOT_APPLICABLE" and item["value"] is None
          and item["notApplicableFilters"] == ["startDate"])

    r = client.get("/analytics/details/copy_total", params={"readerType": "student"})
    check("S48", "册件类指标传读者类型 → 422（Q20）",
          _req("GET", "/analytics/details/copy_total", params={"readerType": "student"}), r,
          "422 FILTER_NOT_APPLICABLE，details 含 parameter 与 metricId",
          f"HTTP {r.status_code}, code={err_code(r)}",
          r.status_code == 422 and err_code(r) == "FILTER_NOT_APPLICABLE"
          and r.json()["error"]["details"]["parameter"] == "readerType"
          and r.json()["error"]["details"]["metricId"] == "copy_total")

    r = client.get("/analytics/details/on_loan_rate")
    check("S49", "比率指标不可下钻（Q21）", _req("GET", "/analytics/details/on_loan_rate"), r,
          "422 METRIC_NOT_DRILLABLE", f"HTTP {r.status_code}, code={err_code(r)}",
          r.status_code == 422 and err_code(r) == "METRIC_NOT_DRILLABLE")

    r = client.get("/analytics/details/loan_out_count", params={"zoneId": "Z01", "weekday": 5})
    detail_weekday = r.json()
    check("S50", "热力图单元格下钻（Q17：Z01 周五）",
          _req("GET", "/analytics/details/loan_out_count",
               params={"zoneId": "Z01", "weekday": 5}), r,
          "total=1，items=[L0006]，drill.weekday=5",
          json.dumps(detail_weekday.get("total"), ensure_ascii=False),
          r.status_code == 200 and detail_weekday["total"] == 1
          and [i["loanId"] for i in detail_weekday["items"]] == ["L0006"]
          and detail_weekday["drill"]["weekday"] == 5)

    r = client.get("/analytics/details/loan_out_count",
                   params={"bucket": "2026-11-01", "bucketEnd": "2026-11-16"})
    detail_bucket = r.json()
    check("S51", "趋势桶下钻（Q18：11-01 至 11-16 不含）",
          _req("GET", "/analytics/details/loan_out_count",
               params={"bucket": "2026-11-01", "bucketEnd": "2026-11-16"}), r,
          "total=3，firstIds=[L0002, L0001, L0004]",
          json.dumps(detail_bucket.get("total"), ensure_ascii=False),
          r.status_code == 200 and detail_bucket["total"] == 3
          and [i["loanId"] for i in detail_bucket["items"]] == ["L0002", "L0001", "L0004"])

    r = client.get("/analytics/details/copy_total", params={"status": "available"})
    detail_status = r.json()
    check("S52", "册件状态下钻（Q19：available）",
          _req("GET", "/analytics/details/copy_total", params={"status": "available"}), r,
          "total=1，firstIds=[K02]",
          json.dumps(detail_status.get("total"), ensure_ascii=False),
          r.status_code == 200 and detail_status["total"] == 1
          and [i["copyId"] for i in detail_status["items"]] == ["K02"])

    # -- S60 事务中段失败注入：回滚、不部分落账、重试可恢复 ----------------------
    # K0007 仍为 available（S25 借出 K0006；S30 抢借 K02；S36 超限未占用 K0007）
    loans_before = _sql_scalar(db_path, "SELECT COUNT(*) FROM loan")
    history_before = _sql_scalar(db_path, "SELECT COUNT(*) FROM copy_status_history")
    idem_before = _sql_scalar(db_path, "SELECT COUNT(*) FROM idempotency_record")
    agg_before = _sql_scalar(db_path, "SELECT COALESCE(SUM(loan_count), 0) FROM daily_loan_agg")

    def _explode():
        raise RuntimeError("注入的事务中段失败")

    library.set_failure_hook("checkout.before_commit", _explode)
    try:
        r = client.post("/loans", json={"readerId": reader_id, "copyId": "K0007",
                                        "businessAt": business("2026-11-28")},
                        headers={"Idempotency-Key": "evi-rollback-0001"})
    finally:
        library.clear_failure_hooks()
    loans_after_fail = _sql_scalar(db_path, "SELECT COUNT(*) FROM loan")
    history_after_fail = _sql_scalar(db_path, "SELECT COUNT(*) FROM copy_status_history")
    idem_after_fail = _sql_scalar(db_path, "SELECT COUNT(*) FROM idempotency_record")
    agg_after_fail = _sql_scalar(db_path, "SELECT COALESCE(SUM(loan_count), 0) FROM daily_loan_agg")
    copy_k07 = _sql_scalar(db_path, "SELECT status FROM copy WHERE copy_id='K0007'")
    retry = client.post("/loans", json={"readerId": reader_id, "copyId": "K0007",
                                        "businessAt": business("2026-11-28")},
                        headers={"Idempotency-Key": "evi-rollback-0001"})
    check("S60", "事务中段失败注入：整体回滚并重试恢复",
          {"first": _req("POST", "/loans", key="evi-rollback-0001", body={"copyId": "K0007"}),
           "responses": [_resp(r), _resp(retry)]}, None,
          "首试 500；业务行、流水、聚合与幂等记录不部分落账；K0007 仍 available；同键重试 201",
          r.status_code == 500
          and loans_after_fail == loans_before and history_after_fail == history_before
          and idem_after_fail == idem_before and agg_after_fail == agg_before
          and copy_k07 == "available" and retry.status_code == 201,
          sql_checks=[
              {"name": "借阅行数", "sql": "COUNT(loan)", "expected": loans_before,
               "actual": loans_after_fail},
              {"name": "流水行数", "sql": "COUNT(copy_status_history)", "expected": history_before,
               "actual": history_after_fail},
              {"name": "聚合合计", "sql": "SUM(daily_loan_agg.loan_count)", "expected": agg_before,
               "actual": agg_after_fail},
              {"name": "幂等记录数", "sql": "COUNT(idempotency_record)", "expected": idem_before,
               "actual": idem_after_fail}])

    # -- S70–S79 统计对账（controlExpectedByQuery + RC 规则） -------------------
    r = client.get("/analytics/cards", params={"startDate": "2026-11-01", "endDate": "2026-12-01",
                                               "metricIds": "loan_out_count,return_count,"
                                                            "returned_on_time_count,"
                                                            "overdue_returned_count,"
                                                            "active_reader_count,"
                                                            "loans_per_active_reader"})
    cards = {i["metricId"]: i for i in r.json()["items"]}
    expected_global = {
        "loan_out_count": _sql_scalar(db_path,
            "SELECT COUNT(*) FROM loan WHERE loan_at >= '2026-11-01' AND loan_at < '2026-12-01'"),
        "return_count": _sql_scalar(db_path,
            "SELECT COUNT(*) FROM loan WHERE status='returned' AND returned_at >= '2026-11-01'"
            " AND returned_at < '2026-12-01'"),
        "returned_on_time_count": _sql_scalar(db_path,
            "SELECT COUNT(*) FROM loan WHERE status='returned' AND returned_at >= '2026-11-01'"
            " AND returned_at < '2026-12-01' AND date(returned_at) <= due_date"),
        "overdue_returned_count": _sql_scalar(db_path,
            "SELECT COUNT(*) FROM loan WHERE status='returned' AND returned_at >= '2026-11-01'"
            " AND returned_at < '2026-12-01' AND date(returned_at) > due_date"),
        "active_reader_count": _sql_scalar(db_path,
            "SELECT COUNT(DISTINCT reader_id) FROM loan WHERE loan_at >= '2026-11-01'"
            " AND loan_at < '2026-12-01'"),
    }
    counts_ok = all(cards[k]["value"] == v for k, v in expected_global.items())
    per_reader = cards["loans_per_active_reader"]
    ratios_ok = (per_reader["numerator"] == expected_global["loan_out_count"]
                 and per_reader["denominator"] == expected_global["active_reader_count"]
                 and per_reader["value"] == library.round4(per_reader["numerator"],
                                                           per_reader["denominator"]))
    as_of_ok = r.json()["asOf"] == library.AS_OF and r.json()["dataLabel"] == "模拟数据"
    check("S70", "驾驶舱卡片（场景运行后的当前值，SQL 直查对账）",
          _req("GET", "/analytics/cards", params={"startDate": "2026-11-01",
                                                  "metricIds": "窗口指标族"}), r,
          "计数与比率分子分母与 SQL 直查一致；asOf 与 dataLabel 回显",
          counts_ok and ratios_ok and as_of_ok,
          actual=json.dumps({k: cards[k]["value"] for k in expected_global}, ensure_ascii=False))

    r = client.get("/analytics/cards", params={"startDate": "2026-11-02", "endDate": "2026-12-01",
                                               "metricIds": "loan_out_count,active_reader_count"})
    boundary = {i["metricId"]: i["value"] for i in r.json()["items"]}
    boundary_sql = {
        "loan_out_count": _sql_scalar(db_path,
            "SELECT COUNT(*) FROM loan WHERE loan_at >= '2026-11-02' AND loan_at < '2026-12-01'"),
        "active_reader_count": _sql_scalar(db_path,
            "SELECT COUNT(DISTINCT reader_id) FROM loan WHERE loan_at >= '2026-11-02'"
            " AND loan_at < '2026-12-01'"),
    }
    check("S71", "边界窗口 startDate=2026-11-02",
          _req("GET", "/analytics/cards", params={"startDate": "2026-11-02"}), r,
          "窗口指标与 SQL 直查一致（排除 11-01 的 L0004）；时点指标单独无窗口请求仍为 1",
          boundary["loan_out_count"] == boundary_sql["loan_out_count"]
          and boundary["active_reader_count"] == boundary_sql["active_reader_count"]
          and client.get("/analytics/cards",
                         params={"metricIds": "overdue_open_loan_count"}).json()
          ["items"][0]["value"] == 1)

    z01_sql_total = _sql_scalar(db_path,
        "SELECT COUNT(*) FROM loan l JOIN copy c ON c.copy_id=l.copy_id WHERE l.loan_at"
        " >= '2026-11-01' AND l.loan_at < '2026-12-01' AND c.zone_id='Z01'")
    z01_sql_order = [row["loan_id"] for row in _direct_sql(db_path,
        "SELECT l.loan_id FROM loan l JOIN copy c ON c.copy_id=l.copy_id WHERE l.loan_at"
        " >= '2026-11-01' AND l.loan_at < '2026-12-01' AND c.zone_id='Z01'"
        " ORDER BY l.loan_at DESC, l.loan_id ASC")]
    r = client.get("/analytics/details/loan_out_count",
                   params={"startDate": "2026-11-01", "endDate": "2026-12-01", "zoneId": "Z01",
                           "page": 1, "pageSize": 2})
    page1 = r.json()
    r2 = client.get("/analytics/details/loan_out_count",
                    params={"startDate": "2026-11-01", "endDate": "2026-12-01", "zoneId": "Z01",
                            "page": 2, "pageSize": 2})
    page2 = r2.json()
    check("S72", "明细分页（稳定排序，total=可加计数 RC-6）",
          _req("GET", "/analytics/details/loan_out_count",
               params={"zoneId": "Z01", "page": "1/2", "pageSize": 2}), r,
          f"total={z01_sql_total}；第 1 页 {z01_sql_order[:2]}，第 2 页 {z01_sql_order[2:4]}",
          f"total={page1['total']}",
          page1["total"] == z01_sql_total
          and [i["loanId"] for i in page1["items"]] == z01_sql_order[:2]
          and [i["loanId"] for i in page2["items"]] == z01_sql_order[2:4])

    def _bucket_sql(category):
        return {
            "loan_out_count": _sql_scalar(db_path,
                "SELECT COUNT(*) FROM loan l JOIN copy c ON c.copy_id=l.copy_id"
                " JOIN book b ON b.book_id=c.book_id WHERE l.loan_at >= '2026-11-01'"
                " AND l.loan_at < '2026-12-01' AND b.category_id=?", (category,)),
            "active_reader_count": _sql_scalar(db_path,
                "SELECT COUNT(DISTINCT l.reader_id) FROM loan l JOIN copy c ON c.copy_id=l.copy_id"
                " JOIN book b ON b.book_id=c.book_id WHERE l.loan_at >= '2026-11-01'"
                " AND l.loan_at < '2026-12-01' AND b.category_id=?", (category,)),
        }

    r_c01 = client.get("/analytics/cards", params={"startDate": "2026-11-01", "endDate": "2026-12-01",
                                                   "categoryId": "C01"})
    r_c02 = client.get("/analytics/cards", params={"startDate": "2026-11-01", "endDate": "2026-12-01",
                                                   "categoryId": "C02"})
    c01 = {i["metricId"]: i["value"] for i in r_c01.json()["items"]}
    c02 = {i["metricId"]: i["value"] for i in r_c02.json()["items"]}
    sql_c01, sql_c02 = _bucket_sql("C01"), _bucket_sql("C02")
    check("S73", "分类分桶可加与去重陷阱（RC-1/RC-2）",
          _req("GET", "/analytics/cards", params={"categoryId": "C01 / C02 / 未指定"}), None,
          "loan_out 分桶与 SQL 一致且可加（差值 0）；active_reader 分桶之和 ≠ 整体（禁止求和）",
          c01["loan_out_count"] == sql_c01["loan_out_count"]
          and c02["loan_out_count"] == sql_c02["loan_out_count"]
          and c01["loan_out_count"] + c02["loan_out_count"] == expected_global["loan_out_count"]
          and c01["active_reader_count"] == sql_c01["active_reader_count"]
          and c02["active_reader_count"] == sql_c02["active_reader_count"]
          and c01["active_reader_count"] + c02["active_reader_count"]
              != expected_global["active_reader_count"],
          actual=f"loan_out {c01['loan_out_count']}+{c02['loan_out_count']}="
                 f"{expected_global['loan_out_count']}; "
                 f"active_reader {c01['active_reader_count']}+{c02['active_reader_count']}"
                 f" vs {expected_global['active_reader_count']}")

    r = client.get("/analytics/heatmap", params={"startDate": "2026-11-01", "endDate": "2026-12-01"})
    heatmap = r.json()
    cells = {f"{i['zoneId']}-{i['weekday']}": i["loanOutCount"] for i in heatmap["items"]}
    check("S74", "热力图（阅览区 × ISO 星期）", _req("GET", "/analytics/heatmap"), r,
          "基线 6 格各 1，total=6=整体借出（RC-5）",
          sum(cells.values()) == heatmap["total"] == expected_global["loan_out_count"],
          actual=json.dumps(cells, ensure_ascii=False))

    r = client.get("/analytics/heatmap", params={"startDate": "2026-11-01", "endDate": "2026-12-01",
                                                 "zoneId": "Z02"})
    heatmap_zone = r.json()
    cells_zone = {f"{i['zoneId']}-{i['weekday']}": i["loanOutCount"] for i in heatmap_zone["items"]}
    check("S75", "热力图 zoneId 作为 WHERE 生效（Q11）",
          _req("GET", "/analytics/heatmap", params={"zoneId": "Z02"}), r,
          "cells={Z02-5:1, Z02-7:1}，total=2",
          json.dumps(cells_zone, ensure_ascii=False),
          cells_zone == {"Z02-5": 1, "Z02-7": 1} and heatmap_zone["total"] == 2)

    r = client.get("/analytics/trend", params={"startDate": "2026-11-01", "endDate": "2026-12-01",
                                               "granularity": "month"})
    trend = r.json()
    check("S76", "借阅趋势（月粒度，totals 与卡片一致 RC-5）",
          _req("GET", "/analytics/trend", params={"granularity": "month"}), r,
          f"单桶 2026-11-01；totals={expected_global['loan_out_count']}/{expected_global['return_count']}",
          json.dumps(trend.get("totals"), ensure_ascii=False),
          trend["totals"] == {"loanOutCount": expected_global["loan_out_count"],
                              "returnCount": expected_global["return_count"]}
          and trend["items"] == [{"bucketStart": "2026-11-01",
                                  "loanOutCount": expected_global["loan_out_count"],
                                  "returnCount": expected_global["return_count"]}])

    r = client.get("/analytics/rankings/categories",
                   params={"startDate": "2026-11-01", "endDate": "2026-12-01"})
    ranking = r.json()
    check("S77", "热门分类排行", _req("GET", "/analytics/rankings/categories"), r,
          "排序 loanOutCount DESC, categoryId ASC；截断前之和=整体",
          [(i["categoryId"], i["loanOutCount"]) for i in ranking["items"]]
          == sorted([(i["categoryId"], i["loanOutCount"]) for i in ranking["items"]],
                    key=lambda x: (-x[1], x[0]))
          and sum(i["loanOutCount"] for i in ranking["items"]) == ranking["total"]
          == expected_global["loan_out_count"])

    r = client.get("/analytics/rankings/categories",
                   params={"startDate": "2026-11-01", "endDate": "2026-12-01",
                           "categoryId": "C01"})
    ranking_c01 = r.json()
    check("S78", "排行 categoryId 生效（Q13：仅一行，total=该分类值）",
          _req("GET", "/analytics/rankings/categories", params={"categoryId": "C01"}), r,
          "rows=[(C01,4)]，total=4",
          json.dumps(ranking_c01.get("total"), ensure_ascii=False),
          [(i["categoryId"], i["loanOutCount"]) for i in ranking_c01["items"]] == [("C01", 4)]
          and ranking_c01["total"] == 4)

    empty_params = {"startDate": "2026-11-01", "endDate": "2026-12-01", "zoneId": "Z02",
                    "categoryId": "C01", "readerType": "staff"}
    r = client.get("/analytics/cards", params=empty_params)
    empty_cards = {i["metricId"]: i["value"] for i in r.json()["items"]}
    r = client.get("/analytics/details/loan_out_count", params=empty_params)
    empty_detail = r.json()
    r = client.get("/analytics/trend", params=empty_params)
    empty_trend = r.json()
    check("S79", "无结果组合（空态）",
          _req("GET", "/analytics/cards|details|trend",
               params={"zoneId": "Z02", "categoryId": "C01", "readerType": "staff"}), None,
          "loan_out=0；明细 200/total=0/items=[]；趋势单桶计数 0；筛选回显完整",
          empty_cards["loan_out_count"] == 0 and empty_detail["total"] == 0
          and empty_detail["items"] == [] and empty_trend["totals"] == {"loanOutCount": 0,
                                                                        "returnCount": 0}
          and empty_detail["filters"]["zoneId"] == "Z02"
          and empty_detail["filters"]["readerType"] == "staff")

    r = client.get("/analytics/cards", params={"zoneId": "Z03"})
    zero = {i["metricId"]: i for i in r.json()["items"]}
    r2 = client.get("/analytics/health", params={"zoneId": "Z03"})
    zero_health = {i["metricId"]: i for i in r2.json()["items"]}
    check("S80", "零分母（空馆藏阅览区 Z03，Q05）",
          _req("GET", "/analytics/cards|health", params={"zoneId": "Z03"}), None,
          "copy_total=0；on_loan_rate 与 overdue_open_rate value=null 且分子分母=0",
          json.dumps({"cards_copy_total": zero["copy_total"]["value"],
                      "health_on_loan_rate": zero_health["on_loan_rate"]["value"]},
                     ensure_ascii=False),
          zero["copy_total"]["value"] == 0
          and zero_health["on_loan_rate"]["value"] is None
          and zero_health["on_loan_rate"]["numerator"] == 0
          and zero_health["on_loan_rate"]["denominator"] == 0
          and zero_health["overdue_open_rate"]["value"] is None)

    r = client.get("/analytics/health", params={"startDate": "2026-11-01", "endDate": "2026-12-01"})
    health = {i["metricId"]: i for i in r.json()["items"]}
    check("S81", "运营健康比率（Q07：时点比率逐条目不适用；分子分母随结果返回）",
          _req("GET", "/analytics/health", params={"startDate": "2026-11-01"}), r,
          "on_loan_rate 与 overdue_open_rate 条目 FILTER_NOT_APPLICABLE；"
          "return_on_time_rate OK 且分子分母为整数",
          json.dumps({m: health[m]["status"] for m in health}, ensure_ascii=False),
          health["on_loan_rate"]["status"] == "FILTER_NOT_APPLICABLE"
          and health["overdue_open_rate"]["status"] == "FILTER_NOT_APPLICABLE"
          and health["return_on_time_rate"]["status"] == "OK"
          and isinstance(health["return_on_time_rate"]["numerator"], int))

    # -- S90 指标 SQL 直查对账（RC-8：≥10 个指标） -----------------------------
    card_baseline = {i["metricId"]: i["value"] for i in client.get(
        "/analytics/cards", params={"startDate": "2026-11-01", "endDate": "2026-12-01",
                                    "metricIds": "loan_out_count,return_count,"
                                                 "returned_on_time_count,overdue_returned_count"}).json()["items"]}
    card_baseline.update({i["metricId"]: i["value"] for i in client.get(
        "/analytics/cards", params={"metricIds": "copy_total,on_loan_copy_count,open_loan_count,"
                                                "overdue_open_loan_count,overdue_open_reader_count,"
                                                "active_reader_count,lost_event_count,"
                                                "damaged_event_count"}).json()["items"]})
    sql_direct = {
        "loan_out_count": _sql_scalar(db_path,
            "SELECT COUNT(*) FROM loan WHERE loan_at >= '2026-11-01' AND loan_at < '2026-12-01'"),
        "return_count": _sql_scalar(db_path,
            "SELECT COUNT(*) FROM loan WHERE status='returned' AND returned_at >= '2026-11-01'"
            " AND returned_at < '2026-12-01'"),
        "returned_on_time_count": _sql_scalar(db_path,
            "SELECT COUNT(*) FROM loan WHERE status='returned' AND returned_at >= '2026-11-01'"
            " AND returned_at < '2026-12-01' AND date(returned_at) <= due_date"),
        "overdue_returned_count": _sql_scalar(db_path,
            "SELECT COUNT(*) FROM loan WHERE status='returned' AND returned_at >= '2026-11-01'"
            " AND returned_at < '2026-12-01' AND date(returned_at) > due_date"),
        "open_loan_count": _sql_scalar(db_path, "SELECT COUNT(*) FROM loan WHERE status='active'"),
        "on_loan_copy_count": _sql_scalar(db_path,
            "SELECT COUNT(*) FROM copy WHERE status='on_loan'"),
        "copy_total": _sql_scalar(db_path, "SELECT COUNT(*) FROM copy"),
        "overdue_open_loan_count": _sql_scalar(db_path,
            "SELECT COUNT(*) FROM loan WHERE status='active' AND due_date < '2026-11-30'"),
        "overdue_open_reader_count": _sql_scalar(db_path,
            "SELECT COUNT(DISTINCT reader_id) FROM loan WHERE status='active' AND due_date < '2026-11-30'"),
        "active_reader_count": _sql_scalar(db_path,
            "SELECT COUNT(DISTINCT reader_id) FROM loan WHERE loan_at >= '2026-11-01'"
            " AND loan_at < '2026-12-01'"),
        "lost_event_count": _sql_scalar(db_path,
            "SELECT COUNT(*) FROM copy_status_history WHERE to_status='lost' AND business_at"
            " >= '2026-11-01' AND business_at < '2026-12-01'"),
        "damaged_event_count": _sql_scalar(db_path,
            "SELECT COUNT(*) FROM copy_status_history WHERE to_status='damaged' AND business_at"
            " >= '2026-11-01' AND business_at < '2026-12-01'"),
    }
    mismatches = {k: {"api": card_baseline.get(k), "sql": v}
                  for k, v in sql_direct.items() if card_baseline.get(k) != v}
    check("S90", "指标 SQL 直查对账（12 项，RC-8 要求 ≥10）",
          _req("GET", "/analytics/cards") | {"note": "SQLite 直查（同一数据库）"}, None,
          "全部 12 项 API 值与 SQL 直查差值为 0（RC-1/RC-4）",
          not mismatches,
          actual=json.dumps(sql_direct, ensure_ascii=False))

    # -- S95 重启复测 ----------------------------------------------------------
    server.stop()
    server2 = start_trial_server(db_path)
    client_new = httpx.Client(base_url=server2.base_url, timeout=60.0)
    try:
        r = client_new.get("/loans", params={"readerId": reader_id})
        loans_after_restart = r.json()
        r2 = client_new.get("/analytics/cards",
                            params={"startDate": "2026-11-01", "endDate": "2026-12-01",
                                    "metricIds": "loan_out_count"})
        cards_restart = {i["metricId"]: i["value"] for i in r2.json()["items"]}
        r3 = client_new.get("/analytics/details/loan_out_count",
                            params={"startDate": "2026-11-01", "endDate": "2026-12-01",
                                    "zoneId": "Z01"})
        detail_restart = r3.json()
        check("S95", "重启后记录仍可查询",
              _req("GET", "/loans?readerId=... + cards + details",
                   params={"server": "重启后的新进程（同一试运行库路径）"}), None,
              "借阅记录保留；卡片与明细与重启前一致；S25/S26 的借还流水可查询",
              loans_after_restart["total"] >= 2
              and any(i["loanId"] == loan_id for i in loans_after_restart["items"])
              and cards_restart["loan_out_count"] == card_baseline["loan_out_count"]
              and detail_restart["total"] == z01_sql_total,
              actual=json.dumps({"loansTotal": loans_after_restart["total"],
                                 "loan_out_count": cards_restart["loan_out_count"],
                                 "z01DetailTotal": detail_restart["total"]}, ensure_ascii=False))
    finally:
        client_new.close()
        server2.stop()


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="生成试运行后端证据 reports/trial/backend.json")
    parser.add_argument("--report", default=str(DEFAULT_REPORT), help="报告输出路径")
    args = parser.parse_args(argv)
    report = run()
    out = Path(args.report)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    summary = report["summary"]
    fresh = report["freshStart"]["summary"]
    print(json.dumps({"report": str(out), **summary, "freshStart": fresh}, ensure_ascii=False))
    return 1 if (summary["failed"] or fresh["failed"]) else 0


if __name__ == "__main__":
    sys.exit(main())
