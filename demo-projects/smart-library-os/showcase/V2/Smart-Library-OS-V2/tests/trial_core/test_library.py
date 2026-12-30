"""试运行核心测试（tests/trial_core/test_library.py）。

覆盖（交付要求 + 本轮审查返工项）：业务事务、并发（同册抢借/同书目两册）、
幂等（重放/同键异请求/同键并发）、事务中段失败回滚与重试恢复、统一统计筛选与
稳定分页查询（契约 Q01–Q29 口径）、重启复测、数据库约束探针、404/422 错误语义、
服务回环绑定与机器时钟静态扫描；

本轮新增：
- 全新目录首启（ensure_database 建表+装载夹具，不再 FileExistsError 崩溃）；
- 乱序 businessAt（早于册件最近状态事件 / 未结借阅 loan_at）的写操作被
  422 BUSINESS_TIME_OUT_OF_ORDER 拒绝，守恒保持 balanced=true；
- 契约 filterModel：未声明参数 422、单指标端点 FILTER_NOT_APPLICABLE、
  复合端点逐条目 FILTER_NOT_APPLICABLE、METRIC_NOT_DRILLABLE、下钻参数。
"""

from __future__ import annotations

import concurrent.futures
import sqlite3
import sys
from pathlib import Path

import httpx
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from backend import library, seed_trial  # noqa: E402
from backend.devserver import start_trial_server  # noqa: E402

API = "/api/v1"


class Trial:
    """一个测试实例的试运行环境：独立夹具库 + 回环端口服务。"""

    def __init__(self, db_path: Path, *, pre_seed: bool = True):
        self.db_path = db_path
        if pre_seed:
            seed_trial.seed_database(db_path)
        self.server = start_trial_server(db_path)  # 首启不崩溃（含未预 seeding 情形）
        self.client = httpx.Client(base_url=self.server.base_url, timeout=30.0)

    def close(self) -> None:
        self.client.close()
        self.server.stop()

    def get(self, path: str, **params) -> httpx.Response:
        return self.client.get(path, params=params)

    def write(self, method: str, path: str, key: str, body: dict) -> httpx.Response:
        return self.client.request(method, path, json=body, headers={"Idempotency-Key": key})

    def restart(self) -> None:
        self.client.close()
        self.server.stop()
        self.server = start_trial_server(self.db_path)
        self.client = httpx.Client(base_url=self.server.base_url, timeout=30.0)

    # -- 直查（SQL 对账使用同一数据库） ---------------------------------------

    def sql(self, query: str, params: tuple = ()) -> list[sqlite3.Row]:
        conn = library.connect(self.db_path)
        try:
            return conn.execute(query, params).fetchall()
        finally:
            conn.close()

    def sql_scalar(self, query: str, params: tuple = ()):
        return self.sql(query, params)[0][0]

    # -- 统计辅助 -----------------------------------------------------------

    def status_counts(self, **params) -> dict:
        data = self.get("/inventory/summary", **params).json()
        return data["items"][0]["statusCounts"] if data["items"] else {}

    def card(self, metric_id: str, **params) -> dict:
        data = self.get("/analytics/cards", **params).json()
        for item in data["items"]:
            if item["metricId"] == metric_id:
                return item
        raise AssertionError(f"缺少指标卡片 {metric_id}")

    def health_item(self, metric_id: str, **params) -> dict:
        data = self.get("/analytics/health", **params).json()
        for item in data["items"]:
            if item["metricId"] == metric_id:
                return item
        raise AssertionError(f"缺少健康条目 {metric_id}")


@pytest.fixture()
def trial(tmp_path: Path) -> Trial:
    env = Trial(tmp_path / "trial.db")
    try:
        yield env
    finally:
        env.close()


def _business_at(day: str, time: str = "09:00:00") -> str:
    return f"{day}T{time}+08:00"


def _register_reader(trial: Trial, card: str, *, loan_limit: int = 5,
                     day: str = "2026-11-20") -> str:
    resp = trial.write("POST", "/readers", key=f"reader-{card}", body={
        "cardNo": card,
        "displayName": f"模拟读者 {card}",
        "readerType": "student",
        "loanLimit": loan_limit,
        "businessAt": _business_at(day),
    })
    assert resp.status_code == 201, resp.text
    return resp.json()["readerId"]


def _register_book_with_copies(trial: Trial, *, isbn: str, barcodes: list[str],
                               zone_id: str = "Z01") -> tuple[str, list[str]]:
    book = trial.write("POST", "/books", key=f"book-{isbn}", body={
        "isbn": isbn, "title": f"试运行书目 {isbn}", "author": "模拟作者",
        "categoryId": "C02", "publishYear": 2024,
    })
    assert book.status_code == 201, book.text
    book_id = book.json()["bookId"]
    copy_ids = []
    for barcode in barcodes:
        copy = trial.write("POST", "/copies", key=f"copy-{barcode}", body={
            "bookId": book_id, "barcode": barcode, "zoneId": zone_id,
            "businessAt": _business_at("2026-11-25"),
        })
        assert copy.status_code == 201, copy.text
        copy_ids.append(copy.json()["copyId"])
    return book_id, copy_ids


# ---------------------------------------------------------------------------
# 全新目录首启（审查返工项 1）：ensure_database 建表+装载，不再崩溃
# ---------------------------------------------------------------------------


def test_fresh_directory_first_start_seeds_fixture(tmp_path: Path):
    db = tmp_path / "nested" / "fresh.db"
    assert not db.exists()
    env = Trial(db, pre_seed=False)  # 不预先 seeding，直接启动服务
    try:
        resp = env.get("/health")
        assert resp.status_code == 200
        dataset = env.get("/meta/dataset").json()
        assert dataset["counts"] == {"book": 2, "copy": 5, "reader": 3, "loan": 6}
        assert dataset["scale"] == "fixture"
        # 首启夹具可直接办理借还
        resp = env.write("POST", "/loans", "fresh-start-loan", {
            "readerId": "R01", "copyId": "K02", "businessAt": _business_at("2026-11-28")})
        assert resp.status_code == 201
    finally:
        env.close()
    # 库文件已创建；再次 ensure_database 不覆盖已有库
    assert db.exists()
    library.ensure_database(db)
    conn = library.connect(db)
    try:
        assert conn.execute("SELECT COUNT(*) FROM loan").fetchone()[0] == 7
    finally:
        conn.close()


def test_ensure_database_on_missing_path_direct_call(tmp_path: Path):
    db = tmp_path / "direct.db"
    library.ensure_database(db)  # 此前会抛 FileExistsError（审查返工项）
    conn = library.connect(db)
    try:
        counts = {t: conn.execute(f"SELECT COUNT(*) FROM {t}").fetchone()[0]
                  for t in ("book", "copy", "reader", "loan")}
    finally:
        conn.close()
    assert counts == {"book": 2, "copy": 5, "reader": 3, "loan": 6}


def test_migrations_are_repeatable(tmp_path: Path):
    db = tmp_path / "twice.db"
    seed_trial.seed_database(db)
    library.init_db(db)  # 第二次执行不报错、不破坏数据
    conn = library.connect(db)
    try:
        counts = {t: conn.execute(f"SELECT COUNT(*) FROM {t}").fetchone()[0]
                  for t in ("book", "copy", "reader", "loan")}
    finally:
        conn.close()
    assert counts == {"book": 2, "copy": 5, "reader": 3, "loan": 6}


# ---------------------------------------------------------------------------
# 启动与元数据
# ---------------------------------------------------------------------------


def test_loopback_binding_only(trial: Trial):
    host, port = trial.server.bound_address()
    assert host == "127.0.0.1"
    assert isinstance(port, int)


def test_health_and_dataset_meta(trial: Trial):
    resp = trial.get("/health")
    assert resp.status_code == 200
    assert resp.json() == {"status": "ok", "contractVersion": library.CONTRACT_VERSION}

    dataset = trial.get("/meta/dataset").json()
    assert dataset["datasetId"] == "trial-fixture-control-v1"
    assert dataset["cutoffAt"] == library.CUTOFF_AT
    assert dataset["snapshotDate"] == library.SNAPSHOT_DATE
    assert dataset["counts"] == {"book": 2, "copy": 5, "reader": 3, "loan": 6}

    dims = trial.get("/meta/dimensions").json()
    assert [z["zoneId"] for z in dims["zones"]] == ["Z01", "Z02", "Z03"]
    assert dims["copyStatuses"] == list(library.COPY_STATUSES)
    assert dims["loanStatuses"] == list(library.LOAN_STATUSES)


# ---------------------------------------------------------------------------
# 台账顺序约束（审查返工项 2）：乱序 businessAt 被拒绝且守恒不被破坏
# ---------------------------------------------------------------------------


def test_out_of_order_business_time_rejected_and_conservation_kept(trial: Trial):
    # 复现审查场景：对 active 借阅 K01（L0006，loan_at=2026-11-27T10:00）
    # 用更早的 businessAt 提交 lost → 422 BUSINESS_TIME_OUT_OF_ORDER
    resp = trial.write("POST", "/copies/K01/transitions", "ooo-lost-0001", {
        "action": "lost", "businessAt": _business_at("2026-11-05")})
    assert resp.status_code == 422
    assert resp.json()["error"]["code"] == "BUSINESS_TIME_OUT_OF_ORDER"
    details = resp.json()["error"]["details"]
    assert details["copyId"] == "K01" and details["lastEventAt"] == "2026-11-27T10:00:00+08:00"

    # 借出同样受约束：K02 最近事件为归还（2026-11-25T10:00），更早时间借出被拒绝
    resp = trial.write("POST", "/loans", "ooo-checkout-0001", {
        "readerId": "R03", "copyId": "K02", "businessAt": _business_at("2026-11-20")})
    assert resp.status_code == 422
    assert resp.json()["error"]["code"] == "BUSINESS_TIME_OUT_OF_ORDER"

    # 归还同样受约束：L0005 借出时间为 2026-11-22T15:00
    resp = trial.write("POST", "/loans/L0005/return", "ooo-return-0001", {
        "businessAt": "2026-11-22T10:00:00+08:00"})
    assert resp.status_code == 422
    assert resp.json()["error"]["code"] == "BUSINESS_TIME_OUT_OF_ORDER"

    # 数据不变：台账、册件状态与守恒均未被破坏
    assert trial.sql_scalar("SELECT status FROM copy WHERE copy_id='K01'") == "on_loan"
    assert trial.sql_scalar("SELECT status FROM loan WHERE loan_id='L0006'") == "active"
    summary = trial.get("/inventory/summary").json()
    assert summary["conservation"]["balanced"] is True

    # 合法顺序的 lost 仍可成功（businessAt 晚于最近事件与 loan_at）
    ok = trial.write("POST", "/copies/K01/transitions", "ooo-lost-0002", {
        "action": "lost", "businessAt": _business_at("2026-11-29")})
    assert ok.status_code == 200
    assert trial.sql_scalar("SELECT status FROM loan WHERE loan_id='L0006'") == "lost"
    summary = trial.get("/inventory/summary").json()
    assert summary["conservation"]["balanced"] is True
    assert trial.card("lost_event_count", startDate="2026-11-01",
                      endDate="2026-12-01")["value"] == 1


# ---------------------------------------------------------------------------
# 登记与借还主流程（验收条件 1）
# ---------------------------------------------------------------------------


def test_register_catalog_reader_profile_then_checkout_and_return(trial: Trial):
    book_id, copy_ids = _register_book_with_copies(
        trial, isbn="9787000000003", barcodes=["999900000006", "999900000007"])
    assert len(copy_ids) == 2

    reader_id = _register_reader(trial, "660011000004")
    restriction = trial.write("PUT", f"/readers/{reader_id}/restriction", key="restr-0001", body={
        "restricted": False, "reason": None, "businessAt": _business_at("2026-11-26"),
    })
    assert restriction.status_code == 200
    assert restriction.json()["restricted"] is False

    # 按条码解析馆藏册（馆员操作以条码定位，API 以 copyId 表达）
    copies = trial.get("/copies", bookId=book_id).json()["items"]
    barcode_to_copy = {c["barcode"]: c["copyId"] for c in copies}
    target = barcode_to_copy["999900000006"]

    before = trial.status_counts()
    assert before["available"] == 3 and before["on_loan"] == 4

    checkout = trial.write("POST", "/loans", key="loan-0001", body={
        "readerId": reader_id, "copyId": target, "businessAt": _business_at("2026-11-28"),
    })
    assert checkout.status_code == 201, checkout.text
    loan = checkout.json()
    assert loan["status"] == "active" and loan["returnedAt"] is None
    assert loan["dueDate"] == "2026-12-12"  # 借出日 +14 天

    # 下一次库存查询：可借减一、在借加一（G-13 即时一致）
    during = trial.status_counts()
    assert during["available"] == before["available"] - 1
    assert during["on_loan"] == before["on_loan"] + 1
    assert trial.card("on_loan_copy_count")["value"] == 5
    assert trial.card("open_loan_count")["value"] == 5

    # 相同筛选的在借明细可查询到该笔借出（open_loan_count 为时点指标，不带窗口）
    detail = trial.get("/analytics/details/open_loan_count").json()
    assert any(item["loanId"] == loan["loanId"] for item in detail["items"])

    # 归还：同事务册件恢复 available
    returned = trial.write("POST", f"/loans/{loan['loanId']}/return", key="return-0001",
                           body={"businessAt": _business_at("2026-11-29")})
    assert returned.status_code == 200, returned.text
    assert returned.json()["status"] == "returned"
    assert returned.json()["returnedAt"] == _business_at("2026-11-29")

    after = trial.status_counts()
    assert after == before  # 可借恢复
    assert trial.card("open_loan_count")["value"] == 4

    # 状态流水核对
    events = trial.sql(
        "SELECT from_status, to_status, cascaded_loan_id FROM copy_status_history"
        " WHERE cascaded_loan_id = ? ORDER BY business_at", (loan["loanId"],))
    assert [(e["from_status"], e["to_status"]) for e in events] == [
        ("available", "on_loan"), ("on_loan", "available")]

    # 重启后记录仍可查询
    trial.restart()
    loans_after_restart = trial.get("/loans", readerId=reader_id).json()
    assert loans_after_restart["total"] == 1
    assert loans_after_restart["items"][0]["status"] == "returned"
    assert trial.card("loan_out_count")["value"] == 7  # 窗口内新增一笔借出


# ---------------------------------------------------------------------------
# 并发、幂等与冲突（验收条件 2）
# ---------------------------------------------------------------------------


def test_concurrent_checkout_same_copy_only_one_success(trial: Trial):
    reader_a = _register_reader(trial, "660011000011")
    reader_b = _register_reader(trial, "660011000012")
    body_a = {"readerId": reader_a, "copyId": "K02", "businessAt": _business_at("2026-11-28")}
    body_b = {"readerId": reader_b, "copyId": "K02", "businessAt": _business_at("2026-11-28")}

    with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
        futures = [
            pool.submit(trial.write, "POST", "/loans", "concurrent-a", body_a),
            pool.submit(trial.write, "POST", "/loans", "concurrent-b", body_b),
        ]
        results = [f.result() for f in futures]

    statuses = sorted(r.status_code for r in results)
    assert statuses == [201, 409]
    conflict = next(r for r in results if r.status_code == 409)
    assert conflict.json()["error"]["code"] == "COPY_NOT_AVAILABLE"
    assert trial.sql_scalar(
        "SELECT COUNT(*) FROM loan WHERE copy_id = 'K02' AND status='active'") == 1
    assert trial.card("open_loan_count")["value"] == 5


def test_concurrent_checkout_two_copies_of_same_book_both_success(trial: Trial):
    book_id, copy_ids = _register_book_with_copies(
        trial, isbn="9787000000004", barcodes=["999900000021", "999900000022"])
    reader_a = _register_reader(trial, "660011000013")
    reader_b = _register_reader(trial, "660011000014")

    with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
        futures = [
            pool.submit(trial.write, "POST", "/loans", "two-copies-a",
                        {"readerId": reader_a, "copyId": copy_ids[0],
                         "businessAt": _business_at("2026-11-28")}),
            pool.submit(trial.write, "POST", "/loans", "two-copies-b",
                        {"readerId": reader_b, "copyId": copy_ids[1],
                         "businessAt": _business_at("2026-11-28")}),
        ]
        results = [f.result() for f in futures]

    assert [r.status_code for r in results] == [201, 201]
    assert trial.card("on_loan_copy_count")["value"] == 6


def test_idempotent_replay_returns_first_result(trial: Trial):
    reader_id = _register_reader(trial, "660011000015")
    body = {"readerId": reader_id, "copyId": "K02", "businessAt": _business_at("2026-11-28")}
    first = trial.write("POST", "/loans", "idem-replay-0001", body)
    assert first.status_code == 201
    replay = trial.write("POST", "/loans", "idem-replay-0001", body)
    assert replay.status_code == 201
    assert replay.headers.get("Idempotent-Replayed") == "true"
    assert replay.json() == first.json()  # 首次响应体原样重放
    assert trial.sql_scalar("SELECT COUNT(*) FROM loan WHERE reader_id = ?", (reader_id,)) == 1


def test_idempotent_same_key_different_body_conflict(trial: Trial):
    reader_id = _register_reader(trial, "660011000016")
    body = {"readerId": reader_id, "copyId": "K02", "businessAt": _business_at("2026-11-28")}
    other = {"readerId": reader_id, "copyId": "K02", "businessAt": _business_at("2026-11-27")}
    first = trial.write("POST", "/loans", "idem-conflict-0001", body)
    assert first.status_code == 201
    conflict = trial.write("POST", "/loans", "idem-conflict-0001", other)
    assert conflict.status_code == 409
    assert conflict.json()["error"]["code"] == "IDEMPOTENCY_KEY_CONFLICT"
    assert trial.sql_scalar("SELECT COUNT(*) FROM loan WHERE reader_id = ?", (reader_id,)) == 1
    assert trial.sql_scalar("SELECT loan_at FROM loan WHERE reader_id = ?",
                            (reader_id,)) == _business_at("2026-11-28")


def test_idempotency_conflict_results_are_persisted(trial: Trial):
    dup = trial.write("POST", "/loans/L0002/return", "dup-return-0001",
                      {"businessAt": _business_at("2026-11-29")})
    assert dup.status_code == 409
    assert dup.json()["error"]["code"] == "LOAN_ALREADY_RETURNED"
    replay = trial.write("POST", "/loans/L0002/return", "dup-return-0001",
                         {"businessAt": _business_at("2026-11-29")})
    assert replay.status_code == 409
    assert replay.headers.get("Idempotent-Replayed") == "true"

    bad = trial.write("POST", "/loans", "validation-not-persisted",
                      {"readerId": "R01", "copyId": "K02",
                       "businessAt": "2026-12-01T00:00:00+08:00"})
    assert bad.status_code == 422
    stored = trial.sql("SELECT COUNT(*) AS n FROM idempotency_record WHERE idem_key = ?",
                       ("validation-not-persisted",))
    assert stored[0]["n"] == 0


def test_restricted_reader_checkout_conflict(trial: Trial):
    reader_id = _register_reader(trial, "660011000017")
    restrict = trial.write("PUT", f"/readers/{reader_id}/restriction", key="restr-0002", body={
        "restricted": True, "reason": "模拟受限（馆员设置）", "businessAt": _business_at("2026-11-26"),
    })
    assert restrict.status_code == 200
    assert restrict.json()["restricted"] is True
    resp = trial.write("POST", "/loans", "restricted-loan-0001", {
        "readerId": reader_id, "copyId": "K02", "businessAt": _business_at("2026-11-28")})
    assert resp.status_code == 409
    assert resp.json()["error"]["code"] == "READER_RESTRICTED"
    assert trial.sql_scalar("SELECT COUNT(*) FROM loan WHERE reader_id = ?", (reader_id,)) == 0
    # 逾期本身不自动限制读者：R03 有一笔在借逾期但仍可借
    ok = trial.write("POST", "/loans", "overdue-reader-ok", {
        "readerId": "R03", "copyId": "K02", "businessAt": _business_at("2026-11-28")})
    assert ok.status_code == 201


def test_loan_limit_conflict(trial: Trial):
    reader_id = _register_reader(trial, "660011000018", loan_limit=0)
    resp = trial.write("POST", "/loans", "limit-loan-0001", {
        "readerId": reader_id, "copyId": "K02", "businessAt": _business_at("2026-11-28")})
    assert resp.status_code == 409
    assert resp.json()["error"]["code"] == "READER_LIMIT_REACHED"


def test_duplicate_return_data_unchanged(trial: Trial):
    resp = trial.write("POST", "/loans/L0002/return", "dup-return-0002",
                       {"businessAt": _business_at("2026-11-29")})
    assert resp.status_code == 409
    assert resp.json()["error"]["code"] == "LOAN_ALREADY_RETURNED"
    loan = trial.sql("SELECT status, returned_at FROM loan WHERE loan_id = 'L0002'")[0]
    assert loan["status"] == "returned"
    assert loan["returned_at"] == "2026-11-25T10:00:00+08:00"
    # 遗失借阅不能办理归还：先通过遗失把 L0003 级联为 lost，再尝试归还
    lost_transition = trial.write("POST", "/copies/K03/transitions", "return-lost-transition",
                                  {"action": "lost", "businessAt": _business_at("2026-11-28")})
    assert lost_transition.status_code == 200
    lost = trial.write("POST", "/loans/L0003/return", "return-lost-0001",
                       {"businessAt": _business_at("2026-11-29")})
    assert lost.status_code == 409
    assert lost.json()["error"]["code"] == "ILLEGAL_TRANSITION"
    assert trial.sql_scalar("SELECT status FROM loan WHERE loan_id = 'L0003'") == "lost"
    assert trial.sql_scalar("SELECT status FROM copy WHERE copy_id = 'K03'") == "lost"


# ---------------------------------------------------------------------------
# 错误语义（验收条件 3 前半）：404 / 422、稳定错误码与请求号
# ---------------------------------------------------------------------------


def test_not_found_and_validation_errors(trial: Trial):
    missing = trial.get("/copies/K9999")
    assert missing.status_code == 404
    body = missing.json()["error"]
    assert body["code"] == "NOT_FOUND"
    assert body["requestId"] and missing.headers.get("X-Request-Id") == body["requestId"]
    assert body["details"] == {"resource": "copy", "id": "K9999"}

    unknown_reader = trial.write("POST", "/loans", "unknown-reader-0001", {
        "readerId": "R9999", "copyId": "K02", "businessAt": _business_at("2026-11-28")})
    assert unknown_reader.status_code == 404

    bad_time = trial.write("POST", "/loans", "bad-time-0001", {
        "readerId": "R01", "copyId": "K02", "businessAt": "2026-13-01T10:00:00+08:00"})
    assert bad_time.status_code == 422
    assert bad_time.json()["error"]["code"] == "VALIDATION_ERROR"

    beyond = trial.write("POST", "/loans", "beyond-cutoff-0001", {
        "readerId": "R01", "copyId": "K02", "businessAt": "2026-12-01T00:00:00+08:00"})
    assert beyond.status_code == 422
    assert beyond.json()["error"]["code"] == "BUSINESS_TIME_OUT_OF_RANGE"

    before_registered = trial.write("POST", "/loans", "before-register-0001", {
        "readerId": "R01", "copyId": "K02", "businessAt": _business_at("2026-01-01")})
    assert before_registered.status_code == 422
    assert before_registered.json()["error"]["code"] == "VALIDATION_ERROR"

    page_error = trial.get("/analytics/details/loan_out_count", pageSize=300)
    assert page_error.status_code == 422
    assert page_error.json()["error"]["code"] == "VALIDATION_ERROR"

    range_error = trial.get("/analytics/cards", startDate="2026-11-01", endDate="2026-12-02")
    assert range_error.status_code == 422
    assert range_error.json()["error"]["code"] == "SNAPSHOT_RANGE_EXCEEDED"


def test_undeclared_query_parameter_rejected(trial: Trial):
    resp = trial.get("/analytics/cards", foo="1")
    assert resp.status_code == 422
    body = resp.json()["error"]
    assert body["code"] == "VALIDATION_ERROR"
    assert body["details"]["undeclaredParameters"] == ["foo"]

    resp = trial.get("/analytics/heatmap", topN=3)  # topN 不属于 heatmap 声明参数
    assert resp.status_code == 422
    assert resp.json()["error"]["details"]["undeclaredParameters"] == ["topN"]


def test_missing_idempotency_key_rejected(trial: Trial):
    resp = trial.client.post("/loans", json={
        "readerId": "R01", "copyId": "K02", "businessAt": _business_at("2026-11-28")})
    assert resp.status_code == 422
    assert resp.json()["error"]["code"] == "VALIDATION_ERROR"


# ---------------------------------------------------------------------------
# 事务中段失败注入：整体回滚、幂等记录不落账、重试可恢复（验收条件 3 后半）
# ---------------------------------------------------------------------------


def test_mid_transaction_failure_rolls_back_and_recovers(trial: Trial):
    reader_id = _register_reader(trial, "660011000019")
    body = {"readerId": reader_id, "copyId": "K02", "businessAt": _business_at("2026-11-28")}
    loans_before = trial.sql_scalar("SELECT COUNT(*) FROM loan")
    history_before = trial.sql_scalar("SELECT COUNT(*) FROM copy_status_history")

    def _explode():
        raise RuntimeError("注入的事务中段失败")

    library.set_failure_hook("checkout.before_commit", _explode)
    try:
        resp = trial.write("POST", "/loans", "rollback-0001", body)
        assert resp.status_code == 500
        assert resp.json()["error"]["code"] == "INTERNAL_ERROR"
        assert trial.sql_scalar("SELECT COUNT(*) FROM loan") == loans_before
        assert trial.sql_scalar("SELECT COUNT(*) FROM copy_status_history") == history_before
        assert trial.sql_scalar(
            "SELECT COUNT(*) FROM idempotency_record WHERE idem_key = ?", ("rollback-0001",)) == 0
        assert trial.sql_scalar("SELECT status FROM copy WHERE copy_id = 'K02'") == "available"
    finally:
        library.clear_failure_hooks()

    retry = trial.write("POST", "/loans", "rollback-0001", body)
    assert retry.status_code == 201
    assert trial.sql_scalar("SELECT COUNT(*) FROM loan") == loans_before + 1
    assert trial.sql_scalar("SELECT status FROM copy WHERE copy_id = 'K02'") == "on_loan"


def test_return_transaction_failure_hook_also_rolls_back(trial: Trial):
    reader_id = _register_reader(trial, "660011000020")
    checkout = trial.write("POST", "/loans", "return-rollback-loan", {
        "readerId": reader_id, "copyId": "K02", "businessAt": _business_at("2026-11-28")})
    loan_id = checkout.json()["loanId"]

    def _explode():
        raise RuntimeError("注入的归还事务失败")

    library.set_failure_hook("return.before_commit", _explode)
    try:
        resp = trial.write("POST", f"/loans/{loan_id}/return", "return-rollback-0001",
                           {"businessAt": _business_at("2026-11-29")})
        assert resp.status_code == 500
        assert trial.sql_scalar("SELECT status FROM loan WHERE loan_id = ?", (loan_id,)) == "active"
        assert trial.sql_scalar("SELECT status FROM copy WHERE copy_id = 'K02'") == "on_loan"
    finally:
        library.clear_failure_hooks()
    retry = trial.write("POST", f"/loans/{loan_id}/return", "return-rollback-0001",
                        {"businessAt": _business_at("2026-11-29")})
    assert retry.status_code == 200


# ---------------------------------------------------------------------------
# 数据库约束探针（T3 / I-R3-2 的可证伪约束）
# ---------------------------------------------------------------------------


def test_database_constraints_reject_illegal_rows(trial: Trial):
    conn = library.connect(trial.db_path)
    try:
        conn.execute("BEGIN IMMEDIATE")  # 所有探针在一个事务内，结束统一回滚

        def expect_integrity(statement: str, params: tuple = ()):
            with pytest.raises(sqlite3.IntegrityError):
                conn.execute(statement, params)

        expect_integrity(
            "INSERT INTO copy (copy_id, book_id, barcode, zone_id, status, status_updated_at, registered_at)"
            " VALUES ('KX01', 'B0001', '3100000000001', 'Z01', 'available', ?, ?)",
            (_business_at("2026-11-28"), _business_at("2026-11-28")))
        expect_integrity(
            "INSERT INTO reader (reader_id, card_no, display_name, reader_type, loan_limit, restricted, registered_at)"
            " VALUES ('RX01', '620000000001', 'x', 'student', 5, 0, ?)", (_business_at("2026-11-28"),))
        expect_integrity(
            "INSERT INTO copy (copy_id, book_id, barcode, zone_id, status, status_updated_at, registered_at)"
            " VALUES ('KX02', 'B0001', '3100000000999', 'Z01', 'overdue', ?, ?)",
            (_business_at("2026-11-28"), _business_at("2026-11-28")))
        # 同一册两笔 active 借阅（部分唯一索引；K05 已有 active 借阅 L0005）
        expect_integrity(
            "INSERT INTO loan (loan_id, reader_id, copy_id, book_id, loan_at, due_date, returned_at, status)"
            " VALUES ('LX01', 'R01', 'K05', 'B0001', ?, '2026-12-05', NULL, 'active')",
            (_business_at("2026-11-28"),))
        # 归还早于借出
        expect_integrity(
            "INSERT INTO loan (loan_id, reader_id, copy_id, book_id, loan_at, due_date, returned_at, status)"
            " VALUES ('LX02', 'R01', 'K05', 'B0001', ?, '2026-12-05', ?, 'returned')",
            (_business_at("2026-11-20"), _business_at("2026-11-19")))
        # 非法借阅状态
        expect_integrity(
            "INSERT INTO loan (loan_id, reader_id, copy_id, book_id, loan_at, due_date, returned_at, status)"
            " VALUES ('LX03', 'R01', 'K05', 'B0001', ?, '2026-12-05', NULL, 'renewed')",
            (_business_at("2026-11-20"),))

        # 合法对照：同书目不同册的借阅不受影响（K05 在借时 K02 仍可新增 active 借阅）
        conn.execute(
            "INSERT INTO loan (loan_id, reader_id, copy_id, book_id, loan_at, due_date, returned_at, status)"
            " VALUES ('LY01', 'R01', 'K02', 'B0001', ?, '2026-12-05', NULL, 'active')",
            (_business_at("2026-11-28"),))
        assert conn.execute("SELECT COUNT(*) FROM loan WHERE loan_id = 'LY01'").fetchone()[0] == 1
        conn.execute("ROLLBACK")
    finally:
        conn.close()


def test_conservation_after_seed(trial: Trial):
    summary = trial.get("/inventory/summary").json()
    assert summary["conservation"] == {
        "copyTotal": 5, "sumOfStatuses": 5, "openLoanCount": 4, "onLoanCopyCount": 4,
        "balanced": True,
    }
    assert summary["items"][0]["statusCounts"] == {
        "available": 1, "on_loan": 4, "lost": 0, "damaged": 0, "withdrawn": 0}


# ---------------------------------------------------------------------------
# 统计与明细（验收条件 4）：契约 Q01–Q29 口径、空结果、零分母、稳定分页
# ---------------------------------------------------------------------------

WINDOW = {"startDate": "2026-11-01", "endDate": "2026-12-01"}


def test_cards_match_contract_q01_q02(trial: Trial):
    # Q01：时点卡片（不传窗口）
    data = trial.get("/analytics/cards", metricIds=
                     "copy_total,on_loan_copy_count,open_loan_count,"
                     "overdue_open_loan_count,overdue_open_reader_count").json()
    items = {i["metricId"]: i for i in data["items"]}
    assert items["copy_total"]["status"] == "OK"
    assert items["copy_total"]["value"] == 5 and items["copy_total"]["total"] == 5
    assert items["on_loan_copy_count"]["value"] == 4
    assert items["open_loan_count"]["value"] == 4
    assert items["overdue_open_loan_count"]["value"] == 1
    assert items["overdue_open_reader_count"]["value"] == 1
    # 时点条目 appliedFilters 为空（未传任何参数）
    assert items["copy_total"]["appliedFilters"] == []
    assert items["copy_total"]["notApplicableFilters"] == []

    # Q02：窗口卡片
    data = trial.get("/analytics/cards", startDate="2026-11-01", endDate="2026-12-01",
                     metricIds="loan_out_count,return_count,returned_on_time_count,"
                               "overdue_returned_count,active_reader_count,loans_per_active_reader").json()
    items = {i["metricId"]: i for i in data["items"]}
    assert items["loan_out_count"]["value"] == 6 and items["loan_out_count"]["total"] == 6
    assert items["return_count"]["value"] == 2
    assert items["returned_on_time_count"]["value"] == 1
    assert items["overdue_returned_count"]["value"] == 1
    assert items["active_reader_count"]["value"] == 3 and items["active_reader_count"]["total"] == 3
    per_reader = items["loans_per_active_reader"]
    assert per_reader["value"] == 2.0 and per_reader["numerator"] == 6 and per_reader["denominator"] == 3
    assert per_reader["total"] is None
    assert items["loan_out_count"]["appliedFilters"] == ["startDate", "endDate"]


def test_cards_item_level_filter_not_applicable(trial: Trial):
    # Q03/Q04：复合端点逐条目不适用；其余条目照常
    data = trial.get("/analytics/cards", startDate="2026-11-01", metricIds="copy_total").json()
    item = {i["metricId"]: i for i in data["items"]}["copy_total"]
    assert item["status"] == "FILTER_NOT_APPLICABLE"
    assert item["errorCode"] == "FILTER_NOT_APPLICABLE"
    assert item["value"] is None and item["total"] is None
    assert item["notApplicableFilters"] == ["startDate"]

    data = trial.get("/analytics/cards", readerType="student",
                     metricIds="copy_total,loan_out_count").json()
    items = {i["metricId"]: i for i in data["items"]}
    assert items["copy_total"]["notApplicableFilters"] == ["readerType"]
    assert items["loan_out_count"]["status"] == "OK" and items["loan_out_count"]["value"] == 4

    # metricIds 含不属于卡片指标族的 ID → 422 VALIDATION_ERROR
    bad = trial.get("/analytics/cards", metricIds="on_loan_rate")
    assert bad.status_code == 422
    assert bad.json()["error"]["code"] == "VALIDATION_ERROR"


def test_health_matches_contract_q05_q07(trial: Trial):
    # Q05：零分母（Z03）
    data = trial.get("/analytics/health", zoneId="Z03",
                     metricIds="on_loan_rate,overdue_open_rate").json()
    items = {i["metricId"]: i for i in data["items"]}
    assert items["on_loan_rate"]["value"] is None
    assert items["on_loan_rate"]["numerator"] == 0 and items["on_loan_rate"]["denominator"] == 0
    assert items["overdue_open_rate"]["value"] is None

    # Q06：Z01 分区（HALF_UP 4 位）
    data = trial.get("/analytics/health", zoneId="Z01",
                     metricIds="on_loan_rate,overdue_open_rate").json()
    items = {i["metricId"]: i for i in data["items"]}
    assert items["on_loan_rate"]["value"] == 0.6667
    assert items["on_loan_rate"]["numerator"] == 2 and items["on_loan_rate"]["denominator"] == 3
    assert items["overdue_open_rate"]["value"] == 0.5

    # Q07：时点比率传窗口 → 逐条目不适用
    data = trial.get("/analytics/health", startDate="2026-11-01", endDate="2026-12-01",
                     metricIds="on_loan_rate,return_on_time_rate").json()
    items = {i["metricId"]: i for i in data["items"]}
    assert items["on_loan_rate"]["status"] == "FILTER_NOT_APPLICABLE"
    assert items["on_loan_rate"]["notApplicableFilters"] == ["startDate", "endDate"]
    assert items["return_on_time_rate"]["status"] == "OK"
    assert items["return_on_time_rate"]["value"] == 0.5


def test_trend_totals_and_buckets(trial: Trial):
    # Q08
    j = trial.get("/analytics/trend", startDate="2026-11-01", endDate="2026-12-01",
                  granularity="month").json()
    assert j["totals"] == {"loanOutCount": 6, "returnCount": 2}
    assert j["items"] == [{"bucketStart": "2026-11-01", "loanOutCount": 6, "returnCount": 2}]

    # Q09：readerType=staff（category_loan_count 之外的维度对 trend 生效）
    j = trial.get("/analytics/trend", startDate="2026-11-01", endDate="2026-12-01",
                  readerType="staff", granularity="month").json()
    assert j["totals"] == {"loanOutCount": 2, "returnCount": 0}

    # 全窗（不传 startDate）：完整桶序列，无数据桶为 0，totals 与卡片一致
    j = trial.get("/analytics/trend", granularity="month").json()
    assert j["totals"]["loanOutCount"] == 6
    loan_out = trial.card("loan_out_count")["value"]
    assert j["totals"]["loanOutCount"] == loan_out  # RC-5
    assert sum(i["loanOutCount"] for i in j["items"]) == j["totals"]["loanOutCount"]


def test_heatmap_zone_and_category_apply(trial: Trial):
    # Q10
    j = trial.get("/analytics/heatmap", startDate="2026-11-01", endDate="2026-12-01").json()
    cells = {f"{i['zoneId']}-{i['weekday']}": i["loanOutCount"] for i in j["items"]}
    assert cells == {"Z01-2": 1, "Z01-4": 1, "Z01-5": 1, "Z01-7": 1, "Z02-5": 1, "Z02-7": 1}
    assert j["total"] == 6
    # Q11：zoneId 作为 WHERE 生效
    j = trial.get("/analytics/heatmap", startDate="2026-11-01", endDate="2026-12-01",
                  zoneId="Z02").json()
    cells = {f"{i['zoneId']}-{i['weekday']}": i["loanOutCount"] for i in j["items"]}
    assert cells == {"Z02-5": 1, "Z02-7": 1} and j["total"] == 2
    # RC-5：热力图 total 等于同筛选卡片值
    card = trial.card("loan_out_count", startDate="2026-11-01", endDate="2026-12-01",
                      zoneId="Z02")
    assert j["total"] == card["value"]


def test_ranking_category_filter_applies(trial: Trial):
    # Q12
    j = trial.get("/analytics/rankings/categories",
                  startDate="2026-11-01", endDate="2026-12-01").json()
    rows = [(i["categoryId"], i["loanOutCount"]) for i in j["items"]]
    assert rows == [("C01", 4), ("C02", 2)] and j["total"] == 6
    # Q13：categoryId 生效后仅返回该分类一行，total = 该分类借出册次
    j = trial.get("/analytics/rankings/categories",
                  startDate="2026-11-01", endDate="2026-12-01", categoryId="C01").json()
    rows = [(i["categoryId"], i["loanOutCount"]) for i in j["items"]]
    assert rows == [("C01", 4)] and j["total"] == 4


def test_inventory_grouping_and_not_applicable(trial: Trial):
    # Q14：groupBy 分桶为维度全部成员（含零计数）
    j = trial.get("/inventory/summary", groupBy="zone").json()
    groups = {i["groupKey"]: i for i in j["items"]}
    assert groups["Z01"]["copyTotal"] == 3
    assert groups["Z01"]["statusCounts"]["available"] == 1
    assert groups["Z01"]["statusCounts"]["on_loan"] == 2
    assert groups["Z02"]["copyTotal"] == 2 and groups["Z02"]["statusCounts"]["on_loan"] == 2
    assert groups["Z03"]["copyTotal"] == 0
    assert sum(i["copyTotal"] for i in j["items"]) == j["conservation"]["copyTotal"]
    # Q15：库存汇总传读者类型 → 整体 422 FILTER_NOT_APPLICABLE
    r = trial.get("/inventory/summary", readerType="staff")
    assert r.status_code == 422
    assert r.json()["error"]["code"] == "FILTER_NOT_APPLICABLE"
    r = trial.get("/inventory/summary", startDate="2026-11-01")
    assert r.status_code == 422
    assert r.json()["error"]["code"] == "FILTER_NOT_APPLICABLE"
    # 时点端点 filters 回显 window 参数为 null
    j = trial.get("/inventory/summary").json()
    assert j["filters"]["startDate"] is None and j["filters"]["endDate"] is None


def test_detail_drill_params_match_contract(trial: Trial):
    # Q16：Z01 分页
    j = trial.get("/analytics/details/loan_out_count", startDate="2026-11-01",
                  endDate="2026-12-01", zoneId="Z01", pageSize=2).json()
    assert j["total"] == 4 and [i["loanId"] for i in j["items"]] == ["L0006", "L0002"]
    assert j["drill"] == {"bucket": None, "bucketEnd": None, "weekday": None, "status": None}

    # Q17：热力图单元格下钻（Z01 周五）
    j = trial.get("/analytics/details/loan_out_count", zoneId="Z01", weekday=5).json()
    assert j["total"] == 1 and [i["loanId"] for i in j["items"]] == ["L0006"]
    assert j["drill"]["weekday"] == 5

    # Q18：趋势桶下钻（11-01 至 11-16 不含）
    j = trial.get("/analytics/details/loan_out_count",
                  bucket="2026-11-01", bucketEnd="2026-11-16").json()
    assert j["total"] == 3 and [i["loanId"] for i in j["items"]] == ["L0002", "L0001", "L0004"]

    # Q19：册件状态下钻（available）
    j = trial.get("/analytics/details/copy_total", status="available").json()
    assert j["total"] == 1 and [i["copyId"] for i in j["items"]] == ["K02"]

    # Q20/Q22：不适用参数 → 422 FILTER_NOT_APPLICABLE（details 写明参数名与 metricId）
    r = trial.get("/analytics/details/copy_total", readerType="student")
    assert r.status_code == 422
    err = r.json()["error"]
    assert err["code"] == "FILTER_NOT_APPLICABLE"
    assert err["details"]["parameter"] == "readerType"
    assert err["details"]["metricId"] == "copy_total"
    r = trial.get("/analytics/details/overdue_open_loan_count", startDate="2026-11-01")
    assert r.status_code == 422
    assert r.json()["error"]["code"] == "FILTER_NOT_APPLICABLE"

    # Q21：比率指标不可下钻
    r = trial.get("/analytics/details/on_loan_rate")
    assert r.status_code == 422
    assert r.json()["error"]["code"] == "METRIC_NOT_DRILLABLE"
    # category_loan_count 不可下钻，但指明目标 loan_out_count
    r = trial.get("/analytics/details/category_loan_count")
    assert r.status_code == 422
    assert r.json()["error"]["code"] == "METRIC_NOT_DRILLABLE"
    assert "loan_out_count" in r.json()["error"]["message"]

    # Q23：逾期在借（时点，无窗口）
    j = trial.get("/analytics/details/overdue_open_loan_count").json()
    assert j["total"] == 1 and j["items"][0]["loanId"] == "L0004"
    assert j["items"][0]["overdueDays"] == 15  # 快照日 - 到期日

    # Q24：无结果组合（空态）
    j = trial.get("/analytics/details/loan_out_count", zoneId="Z02", categoryId="C01",
                  readerType="staff").json()
    assert j["total"] == 0 and j["items"] == []

    # Q29：活跃读者明细（整体 3 人，readerId ASC）
    j = trial.get("/analytics/details/active_reader_count",
                  startDate="2026-11-01", endDate="2026-12-01").json()
    assert j["total"] == 3 and [i["readerId"] for i in j["items"]] == ["R01", "R02", "R03"]


def test_boundary_window_matches_contract_q25(trial: Trial):
    data = trial.get("/analytics/cards", startDate="2026-11-02", endDate="2026-12-01",
                     metricIds="loan_out_count,active_reader_count").json()
    items = {i["metricId"]: i["value"] for i in data["items"]}
    assert items["loan_out_count"] == 5       # 排除 11-01 的 L0004
    assert items["active_reader_count"] == 2
    # 时点指标忽略窗口且不接受窗口参数（Q22/Q03）：单独无窗口请求 overdue
    overdue = trial.card("overdue_open_loan_count")["value"]
    assert overdue == 1


def test_windowed_active_readers_and_per_capita_count_real_borrowers(trial: Trial):
    # R01 borrows Nov 3, 5 and 22: spans the 4th and 20th, but did not borrow then.
    cases = [
        ("2026-11-04", "2026-11-05", {}, [], 0),
        ("2026-11-05", "2026-11-06", {}, ["R01"], 1),
        ("2026-11-20", "2026-11-21", {}, ["R02"], 1),
        ("2026-11-03", "2026-11-06", {}, ["R01"], 2),
        ("2026-11-03", "2026-11-22", {}, ["R01", "R02"], 3),
        ("2026-11-03", "2026-11-06", {"zoneId": "Z01", "categoryId": "C01",
                                       "readerType": "student"}, ["R01"], 2),
        ("2026-11-20", "2026-11-21", {"readerType": "student"}, [], 0),
    ]
    for start, end, dims, ids, loans in cases:
        f = dict(startDate=start, endDate=end, **dims)
        r = trial.get("/analytics/cards", metricIds="active_reader_count,loans_per_active_reader", **f)
        assert r.status_code == 200, r.text
        active, ratio = r.json()["items"]
        assert (active["value"], active["total"]) == (len(ids), len(ids))
        assert (ratio["numerator"], ratio["denominator"], ratio["value"]) == (
            loans, len(ids), loans / len(ids) if ids else None)
        detail = trial.get("/analytics/details/active_reader_count", **f).json()
        assert (detail["total"], [r["readerId"] for r in detail["items"]]) == (len(ids), ids)


def test_active_and_ratio_share_intersected_bucket_and_local_weekday(trial: Trial):
    # Saturday just after midnight in Shanghai is still Friday in UTC.
    resp = trial.write("POST", "/loans", "local-midnight-regression", {
        "readerId": "R02", "copyId": "K02", "businessAt": _business_at("2026-11-28", "00:15:00")})
    assert resp.status_code == 201, resp.text
    f = library.StatsFilter("2026-11-02", "2026-11-29", None, None, None)
    conn = library.connect(trial.db_path)
    try:
        metric = library.StatsService(conn)
        for lo, hi, day, ids, loans in [
            ("2026-11-01", "2026-11-06", None, ["R01"], 2),  # start clipped by global window
            ("2026-11-20", "2026-11-21", None, ["R02"], 1),
            ("2026-11-29", "2026-12-01", None, [], 0),       # no intersection
            ("2026-11-28", "2026-11-30", 6, ["R02"], 1),    # local day, end clipped
            ("2026-11-28", "2026-11-30", 5, [], 0),
        ]:
            d = library.DrillFilter(lo, hi, day)
            assert metric.active_reader_count(f, d) == len(ids)
            assert metric.loans_per_active_reader(f, d) == {
                "numerator": loans, "denominator": len(ids),
                "value": loans / len(ids) if ids else None}
            params = {"startDate": f.start_date, "endDate": f.end_date, "bucket": lo,
                      "bucketEnd": hi, **({"weekday": day} if day is not None else {})}
            detail = trial.get("/analytics/details/active_reader_count", **params).json()
            assert (detail["total"], [r["readerId"] for r in detail["items"]]) == (len(ids), ids)
    finally:
        conn.close()


def test_category_buckets_and_distinct_trap(trial: Trial):
    c01 = {i["metricId"]: i["value"] for i in
           trial.get("/analytics/cards", startDate="2026-11-01", endDate="2026-12-01",
                     categoryId="C01").json()["items"]}
    c02 = {i["metricId"]: i["value"] for i in
           trial.get("/analytics/cards", startDate="2026-11-01", endDate="2026-12-01",
                     categoryId="C02").json()["items"]}
    all_cards = {i["metricId"]: i["value"] for i in
                 trial.get("/analytics/cards", startDate="2026-11-01",
                           endDate="2026-12-01").json()["items"]}
    # 可加计数：分桶之和等于整体（RC-1）
    assert c01["loan_out_count"] + c02["loan_out_count"] == all_cards["loan_out_count"] == 6
    # 去重陷阱（RC-2）：分桶之和 4 != 整体 3，禁止求和
    assert c01["active_reader_count"] == 2 and c02["active_reader_count"] == 2
    assert all_cards["active_reader_count"] == 3


def test_zero_denominator_zone_returns_null_ratio(trial: Trial):
    data = trial.get("/analytics/health", zoneId="Z03").json()
    items = {i["metricId"]: i for i in data["items"]}
    assert items["on_loan_rate"]["value"] is None
    assert items["on_loan_rate"]["numerator"] == 0 and items["on_loan_rate"]["denominator"] == 0
    assert items["overdue_open_rate"]["value"] is None
    assert items["return_on_time_rate"]["value"] is None
    # 库存卡片在 Z03 为零（copy_total 经 cards）
    assert trial.card("copy_total", zoneId="Z03")["value"] == 0


def test_empty_combination_returns_zero_without_error(trial: Trial):
    params = dict(startDate="2026-11-01", endDate="2026-12-01",
                  zoneId="Z02", categoryId="C01", readerType="staff")
    cards = {i["metricId"]: i["value"] for i in trial.get("/analytics/cards", **params).json()["items"]}
    assert cards["loan_out_count"] == 0
    detail = trial.get("/analytics/details/loan_out_count", **params).json()
    assert detail["total"] == 0 and detail["items"] == []
    assert detail["filters"]["zoneId"] == "Z02" and detail["filters"]["readerType"] == "staff"
    # 趋势：完整桶序列（计数为 0）
    trend = trial.get("/analytics/trend", **params).json()
    assert trend["totals"] == {"loanOutCount": 0, "returnCount": 0}
    assert trend["items"] == [{"bucketStart": "2026-11-01", "loanOutCount": 0, "returnCount": 0}]
    # 热力图契约含 zoneId：无结果组合直接为空
    heatmap = trial.get("/analytics/heatmap", **params).json()
    assert heatmap["items"] == [] and heatmap["total"] == 0


def test_stats_sql_reconciliation(trial: Trial):
    """API 卡片值与同一数据库的 SQL 直查差值为 0（RC-1/RC-4 抽查）。"""
    window = trial.get("/analytics/cards", startDate="2026-11-01", endDate="2026-12-01",
                       metricIds="loan_out_count,return_count").json()
    items = {i["metricId"]: i["value"] for i in window["items"]}
    assert items["loan_out_count"] == trial.sql_scalar(
        "SELECT COUNT(*) FROM loan l JOIN copy c ON c.copy_id=l.copy_id"
        " WHERE l.loan_at >= '2026-11-01' AND l.loan_at < '2026-12-01'")
    assert items["return_count"] == trial.sql_scalar(
        "SELECT COUNT(*) FROM loan WHERE status='returned' AND returned_at >= '2026-11-01'"
        " AND returned_at < '2026-12-01'")
    stock = trial.get("/analytics/cards", metricIds="open_loan_count,copy_total").json()
    stock_items = {i["metricId"]: i["value"] for i in stock["items"]}
    assert stock_items["open_loan_count"] == trial.sql_scalar(
        "SELECT COUNT(*) FROM loan WHERE status='active'")
    assert stock_items["copy_total"] == trial.sql_scalar("SELECT COUNT(*) FROM copy")


def test_daily_agg_follows_write_transactions(trial: Trial):
    """按日聚合与业务写同事务更新：借出/归还后窗口计数立即 +1（G-13/RC-5）。"""
    before = {i["metricId"]: i["value"] for i in trial.get(
        "/analytics/cards", startDate="2026-11-01", endDate="2026-12-01",
        metricIds="loan_out_count,return_count").json()["items"]}
    checkout = trial.write("POST", "/loans", "agg-checkout-0001", {
        "readerId": "R01", "copyId": "K02", "businessAt": _business_at("2026-11-28")})
    assert checkout.status_code == 201
    after_checkout = {i["metricId"]: i["value"] for i in trial.get(
        "/analytics/cards", startDate="2026-11-01", endDate="2026-12-01",
        metricIds="loan_out_count,return_count").json()["items"]}
    assert after_checkout["loan_out_count"] == before["loan_out_count"] + 1
    assert after_checkout["return_count"] == before["return_count"]

    returned = trial.write("POST", f"/loans/{checkout.json()['loanId']}/return",
                           "agg-return-0001", {"businessAt": _business_at("2026-11-29")})
    assert returned.status_code == 200
    after_return = {i["metricId"]: i["value"] for i in trial.get(
        "/analytics/cards", startDate="2026-11-01", endDate="2026-12-01",
        metricIds="loan_out_count,return_count").json()["items"]}
    assert after_return["loan_out_count"] == after_checkout["loan_out_count"]
    assert after_return["return_count"] == before["return_count"] + 1

    # 聚合可按明细重建：全窗聚合总和 = 事实表计数（RC-1）
    assert after_return["loan_out_count"] == trial.sql_scalar(
        "SELECT COALESCE(SUM(loan_count), 0) FROM daily_loan_agg"
        " WHERE day >= '2026-11-01' AND day < '2026-12-01'")
    assert trial.sql_scalar(
        "SELECT COALESCE(SUM(loan_count), 0) FROM daily_loan_agg") == trial.sql_scalar(
        "SELECT COUNT(*) FROM loan")


# ---------------------------------------------------------------------------
# 机器时钟静态扫描（V-15）：业务与服务代码不读取机器时间
# ---------------------------------------------------------------------------


def test_no_machine_time_calls_in_business_code():
    """V-15：业务与服务代码不读取机器时钟（docstring 中的禁令文字不算命中）。"""
    import ast

    def scan(source: str, name: str) -> None:
        tree = ast.parse(source)
        docstring_nodes = set()
        for node in ast.walk(tree):
            if isinstance(node, (ast.Module, ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
                first = node.body[0] if node.body else None
                if isinstance(first, ast.Expr) and isinstance(first.value, ast.Constant) \
                        and isinstance(first.value.value, str):
                    docstring_nodes.add(id(first.value))
        for node in ast.walk(tree):
            if isinstance(node, ast.Call):
                func = node.func
                if isinstance(func, ast.Attribute) and func.attr in {"now", "utcnow", "today"}:
                    base = func.value
                    if isinstance(base, ast.Name) and base.id in {"datetime", "date"}:
                        raise AssertionError(f"{name} 含机器时间调用 datetime.{func.attr}")
                if isinstance(func, ast.Attribute) and func.attr == "time" \
                        and isinstance(func.value, ast.Name) and func.value.id == "time":
                    raise AssertionError(f"{name} 含机器时间调用 time.time()")
            if isinstance(node, ast.Constant) and isinstance(node.value, str) \
                    and id(node) not in docstring_nodes:
                for token in ("CURRENT_DATE", "NOW("):
                    assert token not in node.value, f"{name} 的 SQL 含 {token}"

    backend_dir = Path(library.__file__).resolve().parent
    for name in ("library.py", "main.py", "seed_trial.py"):
        scan((backend_dir / name).read_text(encoding="utf-8"), name)


# ---------------------------------------------------------------------------
# 重启复测（独立于主流程测试）
# ---------------------------------------------------------------------------


def test_restart_persistence(trial: Trial):
    reader_id = _register_reader(trial, "660011000030")
    checkout = trial.write("POST", "/loans", "restart-loan-0001", {
        "readerId": reader_id, "copyId": "K02", "businessAt": _business_at("2026-11-28")})
    assert checkout.status_code == 201
    loan_id = checkout.json()["loanId"]

    trial.restart()
    loans = trial.get("/loans", readerId=reader_id).json()
    assert loans["total"] == 1 and loans["items"][0]["loanId"] == loan_id
    assert trial.card("open_loan_count")["value"] == 5
    assert trial.sql_scalar("SELECT status FROM copy WHERE copy_id = 'K02'") == "on_loan"
    detail = trial.get("/analytics/details/loan_out_count",
                       startDate="2026-11-01", endDate="2026-12-01").json()
    assert detail["total"] == 7


# ---------------------------------------------------------------------------
# 册件状态迁移（BR-3 至 BR-6 的最小验证）
# ---------------------------------------------------------------------------


def test_copy_transitions_legal_and_illegal(trial: Trial):
    damaged = trial.write("POST", "/copies/K02/transitions", "damage-0001",
                          {"action": "damage", "businessAt": _business_at("2026-11-28"),
                           "reason": "模拟损坏"})
    assert damaged.status_code == 200
    assert damaged.json()["copy"]["status"] == "damaged"
    entry = damaged.json()["historyEntry"]
    assert entry["fromStatus"] == "available" and entry["toStatus"] == "damaged"
    assert entry["cascadedLoanId"] is None and entry["cascadedLoanStatus"] is None  # MO-08
    assert trial.card("damaged_event_count", startDate="2026-11-01",
                      endDate="2026-12-01")["value"] == 1
    repaired = trial.write("POST", "/copies/K02/transitions", "repair-0001",
                           {"action": "repair", "businessAt": _business_at("2026-11-29")})
    assert repaired.status_code == 200
    assert repaired.json()["copy"]["status"] == "available"
    # on_loan 直接损坏被拒绝（BR-4）
    on_loan_damage = trial.write("POST", "/copies/K03/transitions", "damage-0002",
                                 {"action": "damage", "businessAt": _business_at("2026-11-28")})
    assert on_loan_damage.status_code == 409
    assert on_loan_damage.json()["error"]["code"] == "ILLEGAL_TRANSITION"
    # 遗失在借册件：册件 lost + active 借阅 lost（BR-3）
    lost = trial.write("POST", "/copies/K03/transitions", "lost-0001",
                       {"action": "lost", "businessAt": _business_at("2026-11-28")})
    assert lost.status_code == 200
    assert lost.json()["historyEntry"]["cascadedLoanId"] == "L0003"
    assert lost.json()["historyEntry"]["cascadedLoanStatus"] == "lost"
    assert trial.sql_scalar("SELECT status FROM loan WHERE loan_id = 'L0003'") == "lost"
    assert trial.card("lost_event_count", startDate="2026-11-01", endDate="2026-12-01")["value"] == 1
    # 注销 on_loan 册件被拒绝（BR-6）；available 可注销
    withdraw_on_loan = trial.write("POST", "/copies/K04/transitions", "withdraw-0001",
                                   {"action": "withdraw", "businessAt": _business_at("2026-11-28")})
    assert withdraw_on_loan.status_code == 409
    withdrawn = trial.write("POST", "/copies/K02/transitions", "withdraw-0002",
                            {"action": "withdraw", "businessAt": _business_at("2026-11-29")})
    assert withdrawn.status_code == 200
    assert withdrawn.json()["copy"]["status"] == "withdrawn"
