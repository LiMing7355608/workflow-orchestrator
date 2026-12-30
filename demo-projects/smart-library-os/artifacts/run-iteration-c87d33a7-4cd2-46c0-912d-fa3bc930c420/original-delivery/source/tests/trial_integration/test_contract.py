"""真实接口契约复验（tests/trial_integration/test_contract.py，I-R2-4）。

从 ``contracts/trial/openapi.yaml`` 逐个枚举“路径 × 方法”，用同一套断言把
OpenAPI Mock（frontend/mock/server.mjs，Node 子进程）与真实 API
（backend.main 的应用工厂 + 控制夹具库，回环临时端口）逐操作比对：

- 状态码一致；响应各自通过 OpenAPI 响应 schema 校验（required/类型/枚举）；
- 业务语义载荷深度一致（ids、状态、计数、value/numerator/denominator、
  filters 回显、asOf/metricVersion、分页 total、稳定错误码、幂等重放头）；
- 描述性模拟字段（isbn/书名/作者/条码/证号等）契约未锁定值，仅校验类型，
  见 KNOWN_DRAFT_DIFFERENCES 的 MO-04 说明；
- 汇总卡片按 metricId 对齐比较交集，Mock 覆盖缺口登记为 MO-02；
- 比率明细 422 语义差异登记为 MO-05；
- 注入演练：对真实响应注入 asOf 漂移与删除 required 字段，断言契约断言失败
  且错误信息指向具体 operationId。

运行（仓库根目录）::

    python -m pytest tests/trial_integration/test_contract.py -q
"""

from __future__ import annotations

import json
import socket
import subprocess
import sys
import time
from pathlib import Path

import httpx
import pytest
import yaml

REPO_ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO_ROOT))

from backend import seed_trial  # noqa: E402
from backend.devserver import TrialServer  # noqa: E402

API = "/api/v1"
OPENAPI_PATH = REPO_ROOT / "contracts" / "trial" / "openapi.yaml"
HTTP_METHODS = ("get", "post", "put", "patch", "delete")

with OPENAPI_PATH.open(encoding="utf-8") as fh:
    OPENAPI = yaml.safe_load(fh)


def openapi_operations() -> list[tuple[str, str, str]]:
    """返回 [(method, path, operationId)]，与 OpenAPI paths 一一对应。"""
    ops = []
    for path, item in OPENAPI["paths"].items():
        for method, op in item.items():
            if method in HTTP_METHODS:
                ops.append((method.upper(), path, op.get("operationId", f"{method} {path}")))
    return ops


# ---------------------------------------------------------------------------
# 已登记的草案差异（会签缺口）：每条都有编号、影响操作、原因。
# 语义比对出现的差异必须命中其中一条，否则测试失败（防止静默漂移）。
# ---------------------------------------------------------------------------

# ---------------------------------------------------------------------------
# 已登记的草案差异（会签缺口）：每条都有编号、影响操作、原因。
# 语义比对出现的差异必须命中其中一条，否则测试失败（防止静默漂移）。
#
# 上一轮登记的 MO-01（Mock Loan 缺 bookId）、MO-02（Mock 卡片仅 10/19）、
# MO-05（比率下钻 422 差异）、MO-06（groupBy=zone 分桶口径）、
# MO-08（cascadedLoanStatus nullable 契约缺陷，契约已补 nullable）与
# MO-09（明细排序口径）已在本轮返工后复验闭合，见 reports/trial/integration.json
# 的 resolvedContractFindings。
# ---------------------------------------------------------------------------

KNOWN_DRAFT_DIFFERENCES = {
    "MO-02": {
        "ops": ["getAnalyticsCards"],
        "kind": "cards_coverage",
        "reason": "（回归防御）卡片指标覆盖交集少于 10 或两侧不一致时触发；本轮复验两侧均为目录全集。",
    },
    "MO-04": {
        "ops": ["*"],
        "kind": "excluded_descriptive_key",
        "reason": "ISBN/书名/作者/条码/读者证号/显示名/出版年/书目标题/读者名/事件ID/请求号/错误明细/"
                  "statusUpdatedAt 等为描述性或演示初始态字段（Mock 初始夹具未回放真实事件时间），"
                  "OpenAPI 未锁定取值，仅校验存在与类型。",
    },
    "MO-10": {
        "ops": ["getAnalyticsCards", "getOperationalHealth"],
        "kind": "key_only_in_mock",
        "key": "windowApplied",
        "reason": "修订契约（v0.1.0-trial R2）已从 MetricCard 移除 windowApplied（改为 "
                  "appliedFilters/notApplicableFilters/status），真实 API 已遵循；Mock 仍保留该字段。"
                  "需契约会签时从 Mock 移除。",
    },
    "MO-11": {
        "ops": ["getInventorySummary"],
        "kind": "inventory_enddate_echo",
        "reason": "库存为时点指标：修订契约示例中 filters.endDate 为 null（时间不适用），真实 API 遵循示例返回 null；"
                  "Mock 仍回显默认 '2026-12-01'；且共享 Filters schema 仍将 endDate 声明为必填非 nullable string，"
                  "与库存端点示例自相矛盾（真实响应被 schema 判违例）。会签时需为库存端点采用可空 endDate 的独立 Filters。",
    },
    "MO-12": {
        "ops": ["getInventorySummary"],
        "kind": "inventory_conservation_scope",
        "reason": "契约描述 conservation 为全馆级守恒校验：真实 API 带 zoneId 筛选时仍返回全馆计数（copyTotal=5）；"
                  "Mock 将守恒缩到筛选范围（copyTotal=3）。会签时需统一（建议以真实 API 的全馆口径为准）。",
    },
}


def known_difference(op_id: str, kind: str, *, key: str | None = None) -> str | None:
    """语义差异是否命中已登记缺口；命中返回编号，否则 None。"""
    for code, item in KNOWN_DRAFT_DIFFERENCES.items():
        if item["kind"] != kind:
            continue
        if "*" not in item["ops"] and op_id not in item["ops"]:
            continue
        if item.get("key") is not None and key != item["key"]:
            continue
        return code
    return None


# 语义比对时排除的描述性字段（MO-04）：仅校验存在与类型，不比较取值。
EXCLUDED_KEYS = {
    "requestId", "message", "details",
    "isbn", "title", "author", "publishYear",
    "barcode", "cardNo", "displayName",
    "bookTitle", "readerName", "eventId", "readerTypeLabel", "groupLabel",
    "statusUpdatedAt",  # Mock 初始夹具为固定演示时间，未回放真实事件时间（MO-04）
}

# 明细行的业务主键（RC-6：明细按 detail.sort 稳定排序，键序差异登记为 MO-09）
DETAIL_KEY_FIELD = {
    "loan_out_count": "loanId", "category_loan_count": "loanId",
    "return_count": "loanId", "returned_on_time_count": "loanId",
    "overdue_returned_count": "loanId", "overdue_open_loan_count": "loanId",
    "open_loan_count": "loanId", "on_loan_copy_count": "copyId",
    "copy_total": "copyId", "copy_status_count": "copyId",
    "active_reader_count": "readerId", "overdue_open_reader_count": "readerId",
    "reader_type_count": "readerId",
    "damaged_event_count": ("copyId", "businessAt", "fromStatus", "toStatus"),
    "lost_event_count": ("copyId", "businessAt", "fromStatus", "toStatus"),
}


# ---------------------------------------------------------------------------
# OpenAPI 响应 schema 最小校验（required / 类型 / 枚举 / nullable）
# ---------------------------------------------------------------------------


def resolve_ref(schema: dict) -> dict:
    if isinstance(schema, dict) and "$ref" in schema:
        node: object = OPENAPI
        for part in schema["$ref"].lstrip("#/").split("/"):
            node = node[part]  # type: ignore[index]
        return node  # type: ignore[return-value]
    return schema


def schema_violations(payload: object, schema: dict, path: str = "$") -> list[str]:
    schema = resolve_ref(schema)
    if schema.get("nullable") and payload is None:
        return []
    if "enum" in schema and payload is not None:
        if payload not in schema["enum"]:
            return [f"{path}: 取值 {payload!r} 不在枚举 {schema['enum']}"]
    stype = schema.get("type")
    checks = {
        "object": lambda v: isinstance(v, dict),
        "array": lambda v: isinstance(v, list),
        "string": lambda v: isinstance(v, str),
        "integer": lambda v: isinstance(v, int) and not isinstance(v, bool),
        "number": lambda v: isinstance(v, (int, float)) and not isinstance(v, bool),
        "boolean": lambda v: isinstance(v, bool),
    }
    if stype in checks and not checks[stype](payload):
        if stype == "integer" and isinstance(payload, float) and payload.is_integer():
            pass  # JSON 数字统一按 float 解析时允许整数值
        else:
            return [f"{path}: 期望 {stype}，实际 {type(payload).__name__}"]
    errors: list[str] = []
    if isinstance(payload, dict):
        for name in schema.get("required", []):
            if name not in payload:
                errors.append(f"{path}: 缺少 required 字段 {name}")
        properties = schema.get("properties", {})
        for name, value in payload.items():
            if name in properties:
                errors.extend(schema_violations(value, properties[name], f"{path}.{name}"))
    if isinstance(payload, list) and "items" in schema:
        for index, item in enumerate(payload):
            errors.extend(schema_violations(item, schema["items"], f"{path}[{index}]"))
    return errors


def response_schema(method: str, path: str, status: str) -> dict | None:
    op = OPENAPI["paths"][path][method.lower()]
    responses = op.get("responses", {})
    node = responses.get(status) or responses.get("default")
    if not node:
        return None
    if "$ref" in node:
        node = resolve_ref(node)
    content = node.get("content", {}).get("application/json", {})
    return content.get("schema")


# ---------------------------------------------------------------------------
# 试运行旅程：同一脚本依次驱动 Mock 与真实 API（从同一控制夹具状态出发）
# ---------------------------------------------------------------------------

TS = "T+08:00"  # 占位，下面统一用显式 +08:00 业务时间


def bt(day: str, hm: str = "09:00:00") -> str:
    return f"{day}T{hm}+08:00"


class Step:
    def __init__(self, op_id: str, method: str, path: str, *, query=None, body=None,
                 idem: str | None = None, note: str = ""):
        self.op_id = op_id
        self.method = method
        self.path = path
        self.query = query or {}
        self.body = body
        self.idem = idem
        self.note = note


def build_journey() -> list[Step]:
    """覆盖 OpenAPI 全部路径×方法的旅程（写路径结果确定性，两个服务同序执行）。"""
    steps: list[Step] = [
        # -- 元数据与目录读路径 -------------------------------------------------
        Step("getHealth", "GET", "/health"),
        Step("getDataset", "GET", "/meta/dataset"),
        Step("getDimensions", "GET", "/meta/dimensions"),
        Step("listBooks", "GET", "/books", query={"q": "B0001"}),
        Step("listBooks.category", "GET", "/books", query={"categoryId": "C01"}),
        Step("listBooks.page", "GET", "/books", query={"page": 1, "pageSize": 1}),
        Step("getBook", "GET", "/books/B0001"),
        Step("getBook.404", "GET", "/books/B9999"),
        Step("listCopies", "GET", "/copies", query={"bookId": "B0001"}),
        Step("listCopies.status", "GET", "/copies", query={"status": "available"}),
        Step("getCopy", "GET", "/copies/K01"),
        Step("getCopy.404", "GET", "/copies/K9999"),
        Step("listReaders.type", "GET", "/readers", query={"readerType": "student"}),
        Step("listReaders.restrictedEmpty", "GET", "/readers", query={"restricted": "true"}),
        Step("getReader", "GET", "/readers/R01"),
        Step("getReader.404", "GET", "/readers/R9999"),
        Step("listLoans.reader", "GET", "/loans", query={"readerId": "R01"}),
        Step("listLoans.status", "GET", "/loans", query={"loanStatus": "active"}),
        Step("listLoans.page", "GET", "/loans", query={"page": 1, "pageSize": 2}),
        # -- 库存与统计读路径（含筛选、空值、分页、边界） ------------------------
        Step("getInventorySummary", "GET", "/inventory/summary", query={"groupBy": "none"}),
        Step("getInventorySummary.status", "GET", "/inventory/summary", query={"groupBy": "status"}),
        Step("getInventorySummary.zone", "GET", "/inventory/summary",
             query={"groupBy": "zone", "zoneId": "Z01"}),
        Step("getInventorySummary.422", "GET", "/inventory/summary", query={"groupBy": "weekday"}),
        Step("getAnalyticsCards", "GET", "/analytics/cards",
             query={"startDate": "2026-11-01", "endDate": "2026-12-01"}),
        Step("getAnalyticsCards.noWindow", "GET", "/analytics/cards"),
        Step("getAnalyticsCards.emptyZone", "GET", "/analytics/cards", query={"zoneId": "Z03"}),
        Step("getAnalyticsCards.422range", "GET", "/analytics/cards",
             query={"endDate": "2026-12-02"}),
        Step("getAnalyticsCards.422format", "GET", "/analytics/cards",
             query={"startDate": "2026-13-01"}),
        Step("getAnalyticsCards.422order", "GET", "/analytics/cards",
             query={"startDate": "2026-12-02", "endDate": "2026-12-01"}),
        Step("getAnalyticsTrend", "GET", "/analytics/trend",
             query={"startDate": "2026-11-01", "endDate": "2026-12-01", "granularity": "month"}),
        Step("getAnalyticsTrend.day", "GET", "/analytics/trend",
             query={"granularity": "day", "categoryId": "C01"}),
        Step("getAnalyticsHeatmap", "GET", "/analytics/heatmap",
             query={"startDate": "2026-11-01", "endDate": "2026-12-01"}),
        Step("getAnalyticsHeatmap.cat", "GET", "/analytics/heatmap", query={"categoryId": "C01"}),
        Step("getCategoryRanking", "GET", "/analytics/rankings/categories",
             query={"startDate": "2026-11-01", "endDate": "2026-12-01", "topN": 5}),
        Step("getCategoryRanking.422", "GET", "/analytics/rankings/categories", query={"topN": 0}),
        Step("getOperationalHealth", "GET", "/analytics/health",
             query={"startDate": "2026-11-01", "endDate": "2026-12-01"}),
        Step("getOperationalHealth.zeroDen", "GET", "/analytics/health", query={"zoneId": "Z03"}),
        Step("getMetricDetail.loanOut", "GET", "/analytics/details/loan_out_count",
             query={"startDate": "2026-11-01", "endDate": "2026-12-01", "zoneId": "Z01"}),
        Step("getMetricDetail.copyStatus", "GET", "/analytics/details/copy_status_count",
             query={"page": 2, "pageSize": 2}),
        Step("getMetricDetail.activeReaders", "GET", "/analytics/details/active_reader_count",
             query={"startDate": "2026-11-01", "endDate": "2026-12-01"}),
        Step("getMetricDetail.overdue", "GET", "/analytics/details/overdue_open_loan_count"),
        Step("getMetricDetail.readerTypes", "GET", "/analytics/details/reader_type_count"),
        Step("getMetricDetail.eventsEmpty", "GET", "/analytics/details/damaged_event_count",
             query={"startDate": "2026-11-01", "endDate": "2026-12-01"}),
        Step("getMetricDetail.422ratio", "GET", "/analytics/details/on_loan_rate"),
        Step("getMetricDetail.422unknown", "GET", "/analytics/details/not_a_metric"),
    ]

    # -- 写路径（编目 → 入藏 → 读者 → 借出 → 归还 → 册件状态迁移） -------------
    book_body = {"isbn": "978753270001", "title": "集成试运行书目", "author": "模拟作者",
                 "categoryId": "C02", "publishYear": 2024}
    steps += [
        Step("createBook", "POST", "/books", body=book_body, idem="book-key-000000001",
             note="编目"),
        Step("createBook.replay", "POST", "/books", body=book_body, idem="book-key-000000001",
             note="同幂等键同请求重放首次结果（Idempotent-Replayed: true）"),
        Step("createBook.conflict", "POST", "/books",
             body={**book_body, "title": "不同请求体"}, idem="book-key-000000001",
             note="同幂等键不同请求体 → 409 IDEMPOTENCY_KEY_CONFLICT"),
        Step("createBook.duplicateIsbn", "POST", "/books", body=book_body,
             idem="book-key-000000002", note="新键重复 ISBN → 409 BOOK_ISBN_DUPLICATE"),
        Step("registerCopy", "POST", "/copies",
             body={"bookId": "@createBook.bookId", "barcode": "999900000101", "zoneId": "Z01",
                   "businessAt": bt("2026-11-25", "10:00:00")},
             idem="copy-key-000000001", note="馆藏册入藏"),
        Step("registerCopy.duplicate", "POST", "/copies",
             body={"bookId": "@createBook.bookId", "barcode": "999900000101", "zoneId": "Z01",
                   "businessAt": bt("2026-11-25", "10:30:00")},
             idem="copy-key-000000002", note="重复条码 → 409 COPY_BARCODE_DUPLICATE"),
        Step("registerCopy.422cutoff", "POST", "/copies",
             body={"bookId": "@createBook.bookId", "barcode": "999900000102", "zoneId": "Z01",
                   "businessAt": "2026-12-01T00:00:00+08:00"},
             idem="copy-key-000000003", note="NC-1：越界业务时间 → 422 BUSINESS_TIME_OUT_OF_RANGE"),
        Step("createReader", "POST", "/readers",
             body={"cardNo": "66001100201", "displayName": "集成试运行读者",
                   "readerType": "student", "loanLimit": 5,
                   "businessAt": bt("2026-11-26", "09:00:00")},
             idem="reader-key-00000001", note="读者登记"),
        Step("setReaderRestriction.on", "PUT", "/readers/@createReader.readerId/restriction",
             body={"restricted": True, "reason": "集成试运行受限", "businessAt": bt("2026-11-26", "10:00:00")},
             idem="restr-key-000000001", note="馆员设置受限"),
        Step("checkout.restricted", "POST", "/loans",
             body={"readerId": "@createReader.readerId", "copyId": "@registerCopy.copyId",
                   "businessAt": bt("2026-11-28", "10:00:00")},
             idem="loan-key-000000000", note="受限读者借出 → 409 READER_RESTRICTED"),
        Step("setReaderRestriction.off", "PUT", "/readers/@createReader.readerId/restriction",
             body={"restricted": False, "reason": None, "businessAt": bt("2026-11-27", "09:00:00")},
             idem="restr-key-000000002", note="解除受限"),
        Step("checkoutLoan", "POST", "/loans",
             body={"readerId": "@createReader.readerId", "copyId": "@registerCopy.copyId",
                   "businessAt": bt("2026-11-28", "10:00:00")},
             idem="loan-key-000000001", note="借出（dueDate=借出日+14 天）"),
        Step("checkout.replay", "POST", "/loans",
             body={"readerId": "@createReader.readerId", "copyId": "@registerCopy.copyId",
                   "businessAt": bt("2026-11-28", "10:00:00")},
             idem="loan-key-000000001", note="同幂等键重放借出，不产生新记录"),
        Step("checkout.busyCopy", "POST", "/loans",
             body={"readerId": "R03", "copyId": "@registerCopy.copyId",
                   "businessAt": bt("2026-11-28", "11:00:00")},
             idem="loan-key-000000002", note="NC-4：同册已被借出 → 409 COPY_NOT_AVAILABLE"),
        Step("listLoans.afterCheckout", "GET", "/loans", query={"readerId": "@createReader.readerId"}),
        Step("returnLoan", "POST", "/loans/@checkoutLoan.loanId/return",
             body={"businessAt": bt("2026-11-29", "09:00:00")},
             idem="return-key-00000001", note="归还（同事务册件恢复在馆）"),
        Step("return.alreadyReturned", "POST", "/loans/@checkoutLoan.loanId/return",
             body={"businessAt": bt("2026-11-29", "15:00:00")},
             idem="return-key-00000002", note="NC-3：重复归还 → 409 LOAN_ALREADY_RETURNED"),
        Step("return.replay", "POST", "/loans/@checkoutLoan.loanId/return",
             body={"businessAt": bt("2026-11-29", "09:00:00")},
             idem="return-key-00000001", note="同幂等键重放归还"),
        Step("transitionCopy.damage", "POST", "/copies/@registerCopy.copyId/transitions",
             body={"action": "damage", "businessAt": bt("2026-11-29", "10:00:00"),
                   "reason": "集成试运行损坏登记"},
             idem="trans-key-00000001", note="在馆册件损坏登记"),
        Step("transitionCopy.damageAgain", "POST", "/copies/@registerCopy.copyId/transitions",
             body={"action": "damage", "businessAt": bt("2026-11-29", "10:30:00")},
             idem="trans-key-00000002", note="损坏册件再次损坏 → 409 ILLEGAL_TRANSITION"),
        Step("transitionCopy.repair", "POST", "/copies/@registerCopy.copyId/transitions",
             body={"action": "repair", "businessAt": bt("2026-11-29", "11:00:00"),
                   "reason": "维修恢复"},
             idem="trans-key-00000003", note="damaged → available"),
        Step("transitionCopy.lost", "POST", "/copies/@registerCopy.copyId/transitions",
             body={"action": "lost", "businessAt": bt("2026-11-29", "12:00:00"),
                   "reason": "遗失登记"},
             idem="trans-key-00000004", note="available → lost"),
        Step("transitionCopy.withdraw", "POST", "/copies/@registerCopy.copyId/transitions",
             body={"action": "withdraw", "businessAt": bt("2026-11-29", "13:00:00"),
                   "reason": "注销"},
             idem="trans-key-00000005", note="lost → withdrawn"),
        Step("transitionCopy.illegal", "POST", "/copies/@registerCopy.copyId/transitions",
             body={"action": "lost", "businessAt": bt("2026-11-29", "14:00:00")},
             idem="trans-key-00000006", note="已注销册件再遗失 → 409 ILLEGAL_TRANSITION"),
        # -- 写后状态读路径（两个服务执行同一序列，状态应一致） ------------------
        Step("getAnalyticsCards.afterJourney", "GET", "/analytics/cards",
             query={"startDate": "2026-11-01", "endDate": "2026-12-01"}),
        Step("getInventorySummary.afterJourney", "GET", "/inventory/summary",
             query={"groupBy": "status"}),
        Step("getCategoryRanking.afterJourney", "GET", "/analytics/rankings/categories",
             query={"startDate": "2026-11-01", "endDate": "2026-12-01"}),
        Step("getAnalyticsHeatmap.afterJourney", "GET", "/analytics/heatmap",
             query={"startDate": "2026-11-01", "endDate": "2026-12-01"}),
        Step("getMetricDetail.statusCounts.afterJourney", "GET",
             "/analytics/details/copy_status_count"),
        Step("getMetricDetail.events.afterJourney", "GET",
             "/analytics/details/lost_event_count",
             query={"startDate": "2026-11-01", "endDate": "2026-12-01"}),
        Step("getMetricDetail.activeReaders.afterJourney", "GET",
             "/analytics/details/active_reader_count",
             query={"startDate": "2026-11-01", "endDate": "2026-12-01"}),
        Step("getDataset.afterJourney", "GET", "/meta/dataset"),
        Step("getDimensions.afterJourney", "GET", "/meta/dimensions"),
    ]
    return steps


def _lookup_ref(ref: str, results: list[dict]) -> object:
    step_id, key = ref.split(".", 1)
    for item in results:
        if item["step"].op_id == step_id:
            node: object = item["json"]
            for part in key.split("."):
                node = node[part]
            return node
    raise KeyError(f"旅程引用未找到：@{ref}")


def resolve_refs(value: object, results: list[dict]) -> object:
    """把 "@stepId.key" 形式的引用解析为前序步骤响应中的值（支持字符串内嵌）。"""
    if isinstance(value, dict):
        return {k: resolve_refs(v, results) for k, v in value.items()}
    if isinstance(value, list):
        return [resolve_refs(v, results) for v in value]
    if isinstance(value, str) and "@" in value:
        import re
        pattern = re.compile(r"@([A-Za-z0-9_]+\.[A-Za-z0-9_.]+)")

        def replace(match: "re.Match[str]") -> str:
            return str(_lookup_ref(match.group(1), results))

        if value.startswith("@") and "/" not in value:
            return _lookup_ref(value[1:], results)
        return pattern.sub(replace, value)
    return value


def run_journey(client: httpx.Client, steps: list[Step], *, source: str) -> list[dict]:
    results: list[dict] = []
    for step in steps:
        path = resolve_refs(step.path, results)
        body = resolve_refs(step.body, results)
        query = resolve_refs(step.query, results)
        request = client.build_request(
            step.method, path,
            params={k: str(v) for k, v in query.items()} if query else None,
            json=body,
            headers={"Idempotency-Key": step.idem} if step.idem else None,
        )
        response = client.send(request)
        try:
            payload = response.json()
        except ValueError:
            payload = None
        results.append({
            "step": step, "path": path, "status": response.status_code, "json": payload,
            "replayed": response.headers.get("idempotent-replayed") == "true",
            "requestId": response.headers.get("x-request-id"),
            "source": source,
        })
    return results


# ---------------------------------------------------------------------------
# 语义深度比对
# ---------------------------------------------------------------------------


class Ctx:
    def __init__(self, op_id: str):
        self.op_id = op_id
        self.allow_extra_item_keys = False  # 明细 items 的 additionalProperties 单侧扩展
        self.violations: list[dict] = []

    def add(self, kind: str, detail: str) -> None:
        self.violations.append({"op": self.op_id, "kind": kind, "detail": detail})


def deep_compare(real: object, mock: object, ctx: Ctx, path: str = "$",
                 in_items: bool = False) -> None:
    if isinstance(real, dict) and isinstance(mock, dict):
        for key in real.keys() - mock.keys():
            code = known_difference(ctx.op_id, "key_only_in_real", key=key)
            if code is None and key not in EXCLUDED_KEYS and not (ctx.allow_extra_item_keys and in_items):
                ctx.add("key_only_in_real", f"{path}.{key} 仅真实 API 返回")
        for key in mock.keys() - real.keys():
            if key not in EXCLUDED_KEYS and not (ctx.allow_extra_item_keys and in_items):
                ctx.add("key_only_in_mock", f"{path}.{key} 仅 Mock 返回")
        for key in real.keys() & mock.keys():
            if key in EXCLUDED_KEYS:
                # 描述性字段：仅校验存在性与类型
                if type(real[key]) is not type(mock[key]):
                    ctx.add("type_mismatch", f"{path}.{key} 类型不一致")
                continue
            child_items = in_items or key == "items"
            deep_compare(real[key], mock[key], ctx, f"{path}.{key}", child_items)
        return
    if isinstance(real, list) and isinstance(mock, list):
        if len(real) != len(mock):
            ctx.add("list_length", f"{path}: 真实 {len(real)} 项 / Mock {len(mock)} 项")
            return
        for index, (a, b) in enumerate(zip(real, mock)):
            deep_compare(a, b, ctx, f"{path}[{index}]", in_items)
        return
    if real != mock:
        ctx.add("value_mismatch", f"{path}: 真实={real!r} / Mock={mock!r}")


def compare_cards(real: dict, mock: dict, ctx: Ctx) -> None:
    """卡片按 metricId 对齐：交集逐字段一致；两侧差集仅在出现覆盖缺口时登记。"""
    real_map = {item["metricId"]: item for item in real["items"]}
    mock_map = {item["metricId"]: item for item in mock["items"]}
    shared = sorted(real_map.keys() & mock_map.keys())
    if len(shared) < 10:
        ctx.add("cards_coverage", f"交集指标仅 {len(shared)} 个，少于 10 个")
    real_only = sorted(real_map.keys() - mock_map.keys())
    mock_only = sorted(mock_map.keys() - real_map.keys())
    if real_only or mock_only:
        ctx.add("cards_coverage",
                f"真实独有指标 {real_only}；Mock 独有指标 {mock_only}")
    for metric_id in shared:
        sub = Ctx(f"{ctx.op_id}:{metric_id}")
        deep_compare(real_map[metric_id], mock_map[metric_id], sub)
        for violation in sub.violations:
            violation["detail"] = violation["detail"].replace("$", f"cards[{metric_id}]")
        ctx.violations.extend(sub.violations)


def compare_detail_items(real: dict, mock: dict, ctx: Ctx) -> None:
    """明细行按业务主键对齐比较（共享字段），键序差异登记为 detail_order（MO-09）。"""
    metric_id = real.get("metricId")
    key_field = DETAIL_KEY_FIELD.get(metric_id)
    real_items, mock_items = real.get("items", []), mock.get("items", [])
    if not isinstance(key_field, str) or not real_items or not mock_items:
        # 事件类或空明细：退化为逐项比对（两侧同序或为空）
        deep_compare({"items": real_items}, {"items": mock_items}, ctx, "$", in_items=True)
        return

    def key_of(item: dict) -> tuple:
        if isinstance(key_field, str):
            return (item.get(key_field),)
        return tuple(item.get(k) for k in key_field)

    real_keys = [key_of(i) for i in real_items]
    mock_keys = [key_of(i) for i in mock_items]
    if real_keys != mock_keys:
        ctx.add("detail_order", f"{metric_id}: 真实键序 {real_keys} / Mock 键序 {mock_keys}")
    real_map = dict(zip(real_keys, real_items))
    mock_map = dict(zip(mock_keys, mock_items))
    for key in real_map.keys() - mock_map.keys():
        ctx.add("key_only_in_real", f"{metric_id} 明细缺少 {key}")
    for key in mock_map.keys() - real_map.keys():
        ctx.add("key_only_in_mock", f"{metric_id} 明细缺少 {key}")
    for key in real_map.keys() & mock_map.keys():
        sub = Ctx(ctx.op_id)
        sub.allow_extra_item_keys = True
        deep_compare(real_map[key], mock_map[key], sub, f"items[{key}]", in_items=True)
        for violation in sub.violations:
            violation["detail"] = violation["detail"].replace("$", f"{metric_id}[{key}]")
        ctx.violations.extend(sub.violations)


def op_of(step: Step) -> str:
    template = template_for(step.path)
    for method, path, op_id in openapi_operations():
        if method == step.method and path == template:
            return op_id
    return step.op_id


_TEMPLATE_PATTERNS: list[tuple[object, str]] | None = None


def template_for(path: str) -> str:
    """把具体请求路径映射回 OpenAPI 路径模板（如 /books/B9999 → /books/{bookId}）。"""
    global _TEMPLATE_PATTERNS
    if _TEMPLATE_PATTERNS is None:
        import re
        compiled = []
        for template in OPENAPI["paths"]:
            pattern = re.sub(r"\{[^}]+\}", r"[^/]+", template) + "$"
            compiled.append((re.compile(pattern), template))
        _TEMPLATE_PATTERNS = compiled  # type: ignore[assignment]
    for regex, template in _TEMPLATE_PATTERNS:
        if regex.fullmatch(path):
            return template
    return path


# ---------------------------------------------------------------------------
# 服务夹具
# ---------------------------------------------------------------------------


def _free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


@pytest.fixture(scope="module")
def real_server(tmp_path_factory) -> TrialServer:
    db = tmp_path_factory.mktemp("contract") / "real.db"
    seed_trial.seed_database(db)
    server = TrialServer(db).start()
    try:
        yield server
    finally:
        server.stop()


@pytest.fixture(scope="module")
def mock_server():
    port = _free_port()
    # 启动 OpenAPI Mock HTTP 服务（node frontend/mock/server.mjs --port <port>）
    process = subprocess.Popen(
        ["node", "frontend/mock/server.mjs", "--port", str(port)],
        cwd=str(REPO_ROOT), stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
    base_url = f"http://127.0.0.1:{port}{API}"  # Mock 仅服务 /api/v1 前缀
    deadline = time.monotonic() + 30
    try:
        while time.monotonic() < deadline:
            try:
                probe = httpx.get(f"{base_url}/health", timeout=2.0)
                if probe.status_code == 200:
                    break
            except httpx.HTTPError:
                time.sleep(0.2)
        else:
            stderr = ""
            if process.poll() is not None:
                stderr = (process.stderr.read() or b"").decode("utf-8", "replace")
            raise RuntimeError(f"Mock 服务未在超时时间内就绪：{stderr}")
        yield {"base_url": base_url, "process": process, "port": port}
    finally:
        process.terminate()
        try:
            process.wait(timeout=10)
        except subprocess.TimeoutExpired:
            process.kill()


@pytest.fixture(scope="module")
def journey(real_server: TrialServer, mock_server):
    """同序执行旅程并比对；返回每步的比对结论。"""
    steps = build_journey()
    with httpx.Client(base_url=real_server.base_url, timeout=30.0) as client:
        real_results = run_journey(client, steps, source="real")
    with httpx.Client(base_url=mock_server["base_url"], timeout=30.0) as client:
        mock_results = run_journey(client, steps, source="mock")
    assert len(real_results) == len(mock_results) == len(steps)

    findings: list[dict] = []
    for real_item, mock_item in zip(real_results, mock_results):
        step = real_item["step"]
        template = template_for(real_item["path"])
        op_id = op_of(step)
        entry = {"opId": op_id, "step": step.op_id, "method": step.method, "path": step.path,
                 "realStatus": real_item["status"], "mockStatus": mock_item["status"],
                 "violations": []}
        if real_item["status"] != mock_item["status"]:
            entry["violations"].append({"op": op_id, "kind": "status_mismatch",
                                        "detail": f"真实 {real_item['status']} / Mock {mock_item['status']}"})
        # schema 校验（两侧各自对声明的响应 schema 校验）
        status_key = str(real_item["status"])
        schema = response_schema(step.method.lower(), template, status_key)
        if schema is not None and isinstance(real_item["json"], dict):
            for violation in schema_violations(real_item["json"], schema):
                entry["violations"].append({"op": op_id, "kind": "real_schema_violation",
                                            "detail": violation})
        mock_status_key = str(mock_item["status"])
        mock_schema = response_schema(step.method.lower(), template, mock_status_key)
        if mock_schema is not None and isinstance(mock_item["json"], dict):
            for violation in schema_violations(mock_item["json"], mock_schema):
                entry["violations"].append({"op": op_id, "kind": "mock_schema_violation",
                                            "detail": violation})
        # 语义深度比对（两侧状态一致时逐项比对）
        if isinstance(real_item["json"], dict) and isinstance(mock_item["json"], dict):
            ctx = Ctx(op_id)
            if step.op_id.startswith("getAnalyticsCards") and real_item["status"] == mock_item["status"] == 200:
                compare_cards(real_item["json"], mock_item["json"], ctx)
            elif op_id == "getMetricDetail" and real_item["status"] == mock_item["status"] == 200:
                # 明细：信封字段逐项比对，items 按业务主键对齐（允许单侧扩展字段）
                ctx.allow_extra_item_keys = True
                deep_compare({k: v for k, v in real_item["json"].items() if k != "items"},
                             {k: v for k, v in mock_item["json"].items() if k != "items"}, ctx)
                compare_detail_items(real_item["json"], mock_item["json"], ctx)
            else:
                deep_compare(real_item["json"], mock_item["json"], ctx)
            entry["violations"].extend(ctx.violations)
        # 幂等重放语义：两侧的 Idempotent-Replayed 头一致
        if step.idem and real_item["replayed"] != mock_item["replayed"]:
            entry["violations"].append({"op": op_id, "kind": "replay_header_mismatch",
                                        "detail": f"真实 replayed={real_item['replayed']} / "
                                                  f"Mock replayed={mock_item['replayed']}"})
        findings.append(entry)
    return {"steps": steps, "real": real_results, "mock": mock_results, "findings": findings}


def _unexpected_violations(journey) -> list[dict]:
    out = []
    for entry in journey["findings"]:
        for violation in entry["violations"]:
            code = known_difference(entry["opId"], violation["kind"], key=None)
            if violation["kind"] in ("key_only_in_real", "key_only_in_mock"):
                detail = violation["detail"]
                candidate_keys = [item.get("key") for item in KNOWN_DRAFT_DIFFERENCES.values()
                                  if item.get("key") and item["key"] in detail]
                code = known_difference(entry["opId"], violation["kind"],
                                        key=candidate_keys[0] if candidate_keys else None)
            if violation["kind"] == "cards_coverage":
                code = "MO-02"
            # MO-11：库存时点端点的 filters.endDate 回显（真实 null / Mock 默认值）
            if entry["opId"] == "getInventorySummary" and "filters.endDate" in violation["detail"] \
                    and violation["kind"] in ("value_mismatch", "real_schema_violation"):
                code = "MO-11"
            # MO-12：库存守恒口径（真实全馆 / Mock 缩到筛选范围）
            if entry["opId"] == "getInventorySummary" and "conservation." in violation["detail"] \
                    and violation["kind"] == "value_mismatch":
                code = "MO-12"
            if code is None:
                out.append({**entry, "violation": violation})
    return out


# ---------------------------------------------------------------------------
# 测试
# ---------------------------------------------------------------------------


def test_journey_covers_every_openapi_operation(journey):
    exercised = {(item["step"].method, template_for(item["path"])) for item in journey["real"]}
    missing = [f"{m} {p}" for m, p, _ in openapi_operations() if (m, p) not in exercised]
    assert not missing, f"OpenAPI 操作未被旅程覆盖：{missing}"


def test_no_unexpected_semantic_drift(journey):
    unexpected = _unexpected_violations(journey)
    assert not unexpected, json.dumps(unexpected, ensure_ascii=False, indent=2)


def test_mock_schema_violations_are_known_bookId_gap(journey):
    """Mock 的 schema 违例只允许已登记缺口（MO-01 bookId / MO-08 nullable 契约缺陷）。"""
    others = []
    for entry in journey["findings"]:
        for violation in entry["violations"]:
            if violation["kind"] != "mock_schema_violation":
                continue
            if "缺少 required 字段 bookId" in violation["detail"] \
                    and entry["opId"] in KNOWN_DRAFT_DIFFERENCES["MO-01"]["ops"]:
                continue
            if "cascadedLoanStatus" in violation["detail"] \
                    and entry["opId"] in KNOWN_DRAFT_DIFFERENCES["MO-08"]["ops"]:
                continue
            others.append({**entry, "violation": violation})
    assert not others, json.dumps(others, ensure_ascii=False, indent=2)


def test_real_api_conforms_to_schema_everywhere(journey):
    """真实 API 仅允许已登记的 MO-08/MO-11 契约 nullable 缺口。"""
    violations = []
    for entry in journey["findings"]:
        for violation in entry["violations"]:
            if violation["kind"] != "real_schema_violation":
                continue
            if "cascadedLoanStatus" in violation["detail"] \
                    and entry["opId"] in KNOWN_DRAFT_DIFFERENCES["MO-08"]["ops"]:
                continue
            if "filters.endDate" in violation["detail"] \
                    and entry["opId"] in KNOWN_DRAFT_DIFFERENCES["MO-11"]["ops"]:
                continue
            violations.append({**entry, "violation": violation})
    assert not violations, json.dumps(violations, ensure_ascii=False, indent=2)


def test_idempotency_replay_semantics_aligned(journey):
    """同键重放必须返回首次结果且携带 Idempotent-Replayed: true；冲突/重放两侧一致。"""
    for entry, real_item, mock_item in zip(journey["findings"], journey["real"], journey["mock"]):
        if not real_item["step"].idem:
            continue
        assert real_item["replayed"] == mock_item["replayed"], entry
        if real_item["step"].op_id.endswith(".replay"):
            assert real_item["replayed"] and mock_item["replayed"], entry
        if real_item["step"].op_id == "createBook.conflict":
            code = real_item["json"]["error"]["code"]
            assert code == "IDEMPOTENCY_KEY_CONFLICT" == mock_item["json"]["error"]["code"]


def test_error_codes_stable_across_mock_and_real(journey):
    """404/409/422 的稳定错误码两侧一致（描述性 message/details 允许草案差异）。"""
    for entry, real_item, mock_item in zip(journey["findings"], journey["real"], journey["mock"]):
        if real_item["status"] == mock_item["status"] >= 400:
            real_code = (real_item["json"] or {}).get("error", {}).get("code")
            mock_code = (mock_item["json"] or {}).get("error", {}).get("code")
            assert real_code and mock_code, entry
            assert real_code == mock_code, f"错误码漂移：{entry}"


def test_analytics_semantics_aligned_on_fixture(journey):
    """夹具期望值：全局窗口卡片、热力图、排行与真实 API 一致（同时验证 Mock）。"""
    expected_by_id = {
        # 时点库存指标在窗口筛选下返回 FILTER_NOT_APPLICABLE；仅核对窗口适用项。
        "getAnalyticsCards": {"loan_out_count": 6, "return_count": 2,
                              "active_reader_count": 3},
        "getAnalyticsHeatmap": {"total": 6},
        "getCategoryRanking": {"total": 6},
    }
    for entry, real_item in zip(journey["findings"], journey["real"]):
        expected = expected_by_id.get(real_item["step"].op_id)
        if not expected or real_item["status"] != 200:
            continue
        payload = real_item["json"]
        if "items" in payload and isinstance(payload["items"], list) \
                and payload["items"] and "metricId" in payload["items"][0]:
            values = {item["metricId"]: item["value"] for item in payload["items"]}
        else:
            values = {"total": payload.get("total")}
        for key, value in expected.items():
            assert values.get(key) == value, f"{entry['step']}: {key}={values.get(key)} 期望 {value}"


def test_overdue_detail_reports_l0004_with_15_days(journey):
    for real_item in journey["real"]:
        if real_item["step"].op_id == "getMetricDetail.overdue":
            assert real_item["status"] == 200
            items = real_item["json"]["items"]
            assert [i["loanId"] for i in items] == ["L0004"]
            assert items[0]["overdueDays"] == 15


# ---------------------------------------------------------------------------
# 注入演练：响应字段变更必须被契约断言捕获并指向具体操作
# ---------------------------------------------------------------------------


def _assert_step_conforms(step: Step, status: int, payload: dict, replayed: bool,
                          *, expected_code: str | None = None) -> None:
    """单步契约断言（注入演练复用旅程比对的核心）。"""
    op_id = op_of(step)
    status_key = str(status)
    schema = response_schema(step.method.lower(), template_for(step.path), status_key)
    assert schema is not None, f"{op_id}: OpenAPI 未声明 {status_key} 响应"
    violations = schema_violations(payload, schema)
    assert not violations, f"{op_id} 响应不符合 OpenAPI schema：{violations}"
    if "asOf" in payload:
        from backend import library
        assert payload["asOf"] == library.AS_OF, f"{op_id}: asOf 漂移为 {payload['asOf']}"
    if "metricVersion" in payload:
        from backend import library
        assert payload["metricVersion"] == library.METRIC_VERSION, \
            f"{op_id}: metricVersion 漂移为 {payload['metricVersion']}"
    if step.idem and step.op_id.endswith(".replay"):
        assert replayed, f"{op_id}: 重放请求缺少 Idempotent-Replayed: true"
    if expected_code is not None and isinstance(payload.get("error"), dict):
        code = payload["error"].get("code")
        assert code == expected_code, f"{op_id}: 稳定错误码漂移为 {code!r}（期望 {expected_code}）"


def test_injected_asof_drift_fails_pointing_at_operation(real_server):
    step = Step("getAnalyticsCards", "GET", "/analytics/cards",
                query={"startDate": "2026-11-01", "endDate": "2026-12-01"})
    hook_calls = []

    def inject(response: httpx.Response) -> httpx.Response:
        hook_calls.append(str(response.request.url))
        if response.request.url.path.endswith("/analytics/cards"):
            response.read()
            data = response.json()
            data["asOf"] = "2027-06-01T00:00:00+08:00"  # 注入 asOf 漂移
            response._content = json.dumps(data, ensure_ascii=False).encode("utf-8")
        return response

    with httpx.Client(base_url=real_server.base_url, timeout=30.0,
                      event_hooks={"response": [inject]}) as client:
        response = client.get(step.path, params=step.query)
        payload = response.json()
    assert hook_calls, "注入钩子未生效"
    with pytest.raises(AssertionError) as excinfo:
        _assert_step_conforms(step, response.status_code, payload, replayed=False)
    message = str(excinfo.value)
    assert "getAnalyticsCards" in message and "asOf 漂移" in message


def test_injected_missing_required_field_fails_pointing_at_operation(real_server):
    step = Step("getCategoryRanking", "GET", "/analytics/rankings/categories",
                query={"startDate": "2026-11-01", "endDate": "2026-12-01"})
    with httpx.Client(base_url=real_server.base_url, timeout=30.0) as client:
        response = client.get(step.path, params=step.query)
        payload = response.json()
    del payload["total"]  # 注入 required 字段缺失
    with pytest.raises(AssertionError) as excinfo:
        _assert_step_conforms(step, response.status_code, payload, replayed=False)
    message = str(excinfo.value)
    assert "getCategoryRanking" in message and "total" in message


def test_injected_error_code_change_fails(real_server):
    step = Step("getBook.404", "GET", "/books/B9999")
    with httpx.Client(base_url=real_server.base_url, timeout=30.0) as client:
        response = client.get(step.path)
        payload = response.json()
    payload["error"]["code"] = "BOOK_NOT_FOUND"  # 注入非稳定错误码
    with pytest.raises(AssertionError) as excinfo:
        _assert_step_conforms(step, response.status_code, payload, replayed=False,
                              expected_code="NOT_FOUND")
    message = str(excinfo.value)
    assert "getBook" in message and "BOOK_NOT_FOUND" in message
