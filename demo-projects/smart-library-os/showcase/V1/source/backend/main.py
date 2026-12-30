"""FastAPI 试运行原型入口与应用工厂（IMPL-BE）。

启动方式（仓库根目录）::

    python -m uvicorn backend.main:app --host 127.0.0.1 --port 8000

- 仅绑定本机回环地址（G-2：127.0.0.1，禁止 0.0.0.0）；
- 数据库路径通过环境变量 ``LIBRARY_DB_PATH`` 指定（默认 ``data/library.db``）；
  测试与试运行启动均使用明确的试运行库路径；
- 目标库不存在时自动建表并装载控制夹具（``backend/seed_trial.py``），
  已存在的库不会被覆盖（审查返工项：全新目录首启不再崩溃）；
- 服务提供 ``/api/v1``（契约见 contracts/trial/openapi.yaml，含 filterModel）；
  错误体统一为 ``{"error": {code, message, requestId, details}}``；
- 端点未声明的查询参数返回 422 VALIDATION_ERROR（不静默忽略）。
"""

from __future__ import annotations

import os
import uuid
from pathlib import Path
from typing import Literal

from fastapi import Body, Depends, FastAPI, Header, HTTPException, Query, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from backend import library
from backend.library import (
    ApiError,
    BusinessConflict,
    DrillFilter,
    StatsFilter,
    StatsService,
    ensure_database,
    filter_not_applicable,
    parse_drill_filter,
    parse_stats_filter,
    run_idempotent,
)

DEFAULT_DB_PATH = "data/library.db"

CopyStatus = Literal["available", "on_loan", "lost", "damaged", "withdrawn"]
LoanStatus = Literal["active", "returned", "lost"]
ReaderType = Literal["student", "staff", "public"]
MetricIdParam = Literal[tuple(library.METRIC_IDS)]  # type: ignore[valid-type]

GLOBAL_PARAMS = ("startDate", "endDate", "zoneId", "categoryId", "readerType")
DRILL_PARAMS = ("bucket", "bucketEnd", "weekday", "status")

# 每个端点声明的查询参数（契约 x-filter-model.undeclaredParameter）
ROUTE_PARAMS: dict[str, set[str]] = {
    "/api/v1/health": set(),
    "/api/v1/meta/dataset": set(),
    "/api/v1/meta/dimensions": set(),
    "/api/v1/books": {"q", "categoryId", "page", "pageSize"},
    "/api/v1/books/{bookId}": set(),
    "/api/v1/copies": {"bookId", "zoneId", "status", "page", "pageSize"},
    "/api/v1/copies/{copyId}": set(),
    "/api/v1/copies/{copyId}/transitions": set(),
    "/api/v1/readers": {"readerType", "restricted", "page", "pageSize"},
    "/api/v1/readers/{readerId}": set(),
    "/api/v1/readers/{readerId}/restriction": set(),
    "/api/v1/loans": {"readerId", "copyId", "loanStatus", "startDate", "endDate",
                      "page", "pageSize"},
    "/api/v1/loans/{loanId}/return": set(),
    "/api/v1/inventory/summary": {"startDate", "endDate", "readerType", "zoneId",
                                  "categoryId", "groupBy"},
    "/api/v1/analytics/cards": {"startDate", "endDate", "zoneId", "categoryId",
                                "readerType", "metricIds"},
    "/api/v1/analytics/trend": {*GLOBAL_PARAMS, "granularity"},
    "/api/v1/analytics/heatmap": set(GLOBAL_PARAMS),
    "/api/v1/analytics/rankings/categories": {*GLOBAL_PARAMS, "topN"},
    "/api/v1/analytics/health": {*GLOBAL_PARAMS, "metricIds"},
    "/api/v1/analytics/details/{metricId}": {*GLOBAL_PARAMS, *DRILL_PARAMS,
                                             "page", "pageSize"},
}


# ---------------------------------------------------------------------------
# 请求模型（与 contracts/trial/openapi.yaml 的 schema 一致）
# ---------------------------------------------------------------------------


class CreateBook(BaseModel):
    isbn: str = Field(min_length=10, max_length=13)
    title: str = Field(min_length=1, max_length=200)
    author: str = Field(default="", max_length=100)
    categoryId: str
    publishYear: int = Field(ge=1900, le=2026)


class RegisterCopy(BaseModel):
    bookId: str
    barcode: str = Field(min_length=6, max_length=32)
    zoneId: str
    businessAt: str


class CopyTransition(BaseModel):
    action: Literal["damage", "lost", "repair", "withdraw"]
    businessAt: str
    reason: str | None = Field(default=None, max_length=200)


class CreateReader(BaseModel):
    cardNo: str = Field(min_length=6, max_length=32)
    displayName: str = Field(default="", max_length=50)
    readerType: ReaderType
    loanLimit: int = Field(ge=0, le=50)
    businessAt: str


class ReaderRestriction(BaseModel):
    restricted: bool
    reason: str | None = Field(default=None, max_length=200)
    businessAt: str


class Checkout(BaseModel):
    readerId: str
    copyId: str
    businessAt: str


class Return(BaseModel):
    businessAt: str


# ---------------------------------------------------------------------------
# 错误处理
# ---------------------------------------------------------------------------

_IDEMPOTENT_SCOPES = {
    "books": "POST /api/v1/books",
    "copies": "POST /api/v1/copies",
    "transitions": "POST /api/v1/copies/{copyId}/transitions",
    "readers": "POST /api/v1/readers",
    "restriction": "PUT /api/v1/readers/{readerId}/restriction",
    "loans": "POST /api/v1/loans",
    "return": "POST /api/v1/loans/{loanId}/return",
}


def _error_response(request: Request, status: int, body: dict,
                    replayed: bool = False) -> JSONResponse:
    headers = {"Idempotent-Replayed": "true"} if replayed else None
    return JSONResponse(status_code=status, content=body, headers=headers)


def _request_id(request: Request) -> str:
    return getattr(request.state, "request_id", None) or uuid.uuid4().hex[:16]


def _register_exception_handlers(app: FastAPI) -> None:
    @app.exception_handler(ApiError)
    async def handle_api_error(request: Request, exc: ApiError) -> JSONResponse:
        stored = getattr(exc, "stored_body", None)
        body = stored if stored is not None else exc.body(_request_id(request))
        return _error_response(request, exc.status, body)

    @app.exception_handler(RequestValidationError)
    async def handle_validation(request: Request, exc: RequestValidationError) -> JSONResponse:
        errors = []
        for item in exc.errors():
            errors.append({
                "field": ".".join(str(part) for part in item.get("loc", []) if part != "body"),
                "message": item.get("msg", ""),
            })
        error = ApiError(422, "VALIDATION_ERROR", "请求参数校验失败", {"errors": errors})
        return _error_response(request, 422, error.body(_request_id(request)))

    @app.exception_handler(HTTPException)
    async def handle_http_exception(request: Request, exc: HTTPException) -> JSONResponse:
        code = "NOT_FOUND" if exc.status_code == 404 else "VALIDATION_ERROR"
        if exc.status_code >= 500:
            code = "INTERNAL_ERROR"
        error = ApiError(exc.status_code, code, str(exc.detail))
        return _error_response(request, exc.status_code, error.body(_request_id(request)))

    @app.exception_handler(Exception)
    async def handle_unexpected(request: Request, exc: Exception) -> JSONResponse:
        error = ApiError(500, "INTERNAL_ERROR", "服务内部错误，事务已回滚")
        return _error_response(request, 500, error.body(_request_id(request)))


def param_guard(request: Request) -> None:
    """端点未声明的查询参数 → 422 VALIDATION_ERROR（x-filter-model.undeclaredParameter）。"""
    route = request.scope.get("route")
    template = getattr(route, "path_format", None) or (route.path if route else None)
    allowed = ROUTE_PARAMS.get(template)
    if allowed is None:
        return
    unknown = sorted(set(request.query_params.keys()) - allowed)
    if unknown:
        raise ApiError(422, "VALIDATION_ERROR", "请求包含端点未声明的查询参数",
                       {"undeclaredParameters": unknown, "declared": sorted(allowed)})


def _parse_metric_ids(raw: str | None, family: tuple[str, ...], family_name: str) -> tuple[str, ...] | None:
    if raw is None:
        return None
    ids = tuple(part.strip() for part in raw.split(",") if part.strip())
    invalid = [mid for mid in ids if mid not in family]
    if invalid:
        raise ApiError(422, "VALIDATION_ERROR",
                       f"metricIds 含不属于 {family_name} 指标族的 ID",
                       {"invalid": invalid, "family": list(family)})
    return ids or None


# ---------------------------------------------------------------------------
# 应用工厂
# ---------------------------------------------------------------------------


def create_app(db_path: str | Path | None = None) -> FastAPI:
    """构建试运行原型应用。``db_path`` 为明确的试运行库路径。"""
    resolved = Path(db_path or os.environ.get("LIBRARY_DB_PATH") or DEFAULT_DB_PATH)
    ensure_database(resolved)

    app = FastAPI(
        title="Smart Library OS 试运行原型 API（草案）",
        version="0.1.0-trial",
        docs_url="/api/v1/docs",
        openapi_url="/api/v1/openapi.json",
    )
    app.state.db_path = str(resolved)

    @app.middleware("http")
    async def request_id_middleware(request: Request, call_next):
        request.state.request_id = uuid.uuid4().hex[:16]
        response = await call_next(request)
        response.headers["X-Request-Id"] = request.state.request_id
        return response

    _register_exception_handlers(app)

    def conn_dependency():
        conn = library.connect(resolved)
        try:
            yield conn
        finally:
            conn.close()

    deps = {"conn": Depends(conn_dependency), "guard": Depends(param_guard)}

    def _finish(request: Request, status: int, response: dict, replayed: bool):
        if replayed or status >= 400:
            return _error_response(request, status, response, replayed)
        return response

    # -- system / meta ------------------------------------------------------

    @app.get("/api/v1/health", tags=["system"], operation_id="getHealth")
    def health(guard=deps["guard"]):
        return {"status": "ok", "contractVersion": library.CONTRACT_VERSION}

    @app.get("/api/v1/meta/dataset", tags=["meta"], operation_id="getDataset")
    def get_dataset(conn=deps["conn"], guard=deps["guard"]):
        return library.dataset_manifest(conn)

    @app.get("/api/v1/meta/dimensions", tags=["meta"], operation_id="getDimensions")
    def get_dimensions(conn=deps["conn"], guard=deps["guard"]):
        return library.dimensions(conn)

    # -- catalog: books -----------------------------------------------------

    @app.get("/api/v1/books", tags=["catalog"], operation_id="listBooks")
    def list_books(
        conn=deps["conn"], guard=deps["guard"],
        q: str | None = Query(default=None, max_length=100),
        categoryId: str | None = Query(default=None),
        page: int = Query(default=1, ge=1),
        pageSize: int = Query(default=library.DEFAULT_PAGE_SIZE, ge=1, le=library.MAX_PAGE_SIZE),
    ):
        return library.list_books(conn, q=q, category_id=categoryId, page=page, page_size=pageSize)

    @app.post("/api/v1/books", tags=["catalog"], operation_id="createBook", status_code=201)
    def create_book(
        request: Request, conn=deps["conn"], guard=deps["guard"],
        payload: CreateBook = Body(...),
        idempotency_key: str = Header(..., min_length=8, max_length=128, alias="Idempotency-Key"),
    ):
        body = payload.model_dump()
        status, response, replayed = run_idempotent(
            conn, method="POST", path_template=_IDEMPOTENT_SCOPES["books"],
            idem_key=idempotency_key, request_payload=body,
            execute=lambda: library.create_book(conn, body), request_id=_request_id(request))
        return _finish(request, status, response, replayed)

    @app.get("/api/v1/books/{bookId}", tags=["catalog"], operation_id="getBook")
    def get_book(bookId: str, conn=deps["conn"], guard=deps["guard"]):
        return library.get_book(conn, bookId)

    # -- catalog: copies ----------------------------------------------------

    @app.get("/api/v1/copies", tags=["catalog"], operation_id="listCopies")
    def list_copies(
        conn=deps["conn"], guard=deps["guard"],
        bookId: str | None = Query(default=None),
        zoneId: str | None = Query(default=None),
        status: CopyStatus | None = Query(default=None),
        page: int = Query(default=1, ge=1),
        pageSize: int = Query(default=library.DEFAULT_PAGE_SIZE, ge=1, le=library.MAX_PAGE_SIZE),
    ):
        return library.list_copies(conn, book_id=bookId, zone_id=zoneId, status=status,
                                   page=page, page_size=pageSize)

    @app.post("/api/v1/copies", tags=["catalog"], operation_id="registerCopy", status_code=201)
    def register_copy(
        request: Request, conn=deps["conn"], guard=deps["guard"],
        payload: RegisterCopy = Body(...),
        idempotency_key: str = Header(..., min_length=8, max_length=128, alias="Idempotency-Key"),
    ):
        body = payload.model_dump()
        status, response, replayed = run_idempotent(
            conn, method="POST", path_template=_IDEMPOTENT_SCOPES["copies"],
            idem_key=idempotency_key, request_payload=body,
            execute=lambda: library.register_copy(conn, body), request_id=_request_id(request))
        return _finish(request, status, response, replayed)

    @app.get("/api/v1/copies/{copyId}", tags=["catalog"], operation_id="getCopy")
    def get_copy(copyId: str, conn=deps["conn"], guard=deps["guard"]):
        return library.get_copy(conn, copyId)

    @app.post("/api/v1/copies/{copyId}/transitions", tags=["inventory"], operation_id="transitionCopy")
    def transition_copy(
        request: Request, copyId: str, conn=deps["conn"], guard=deps["guard"],
        payload: CopyTransition = Body(...),
        idempotency_key: str = Header(..., min_length=8, max_length=128, alias="Idempotency-Key"),
    ):
        body = payload.model_dump()
        status, response, replayed = run_idempotent(
            conn, method="POST", path_template=_IDEMPOTENT_SCOPES["transitions"],
            idem_key=idempotency_key, request_payload={"copyId": copyId, **body},
            execute=lambda: library.transition_copy(conn, copyId, body),
            request_id=_request_id(request))
        return _finish(request, status, response, replayed)

    # -- catalog: readers ---------------------------------------------------

    @app.get("/api/v1/readers", tags=["catalog"], operation_id="listReaders")
    def list_readers(
        conn=deps["conn"], guard=deps["guard"],
        readerType: ReaderType | None = Query(default=None),
        restricted: bool | None = Query(default=None),
        page: int = Query(default=1, ge=1),
        pageSize: int = Query(default=library.DEFAULT_PAGE_SIZE, ge=1, le=library.MAX_PAGE_SIZE),
    ):
        return library.list_readers(conn, reader_type=readerType, restricted=restricted,
                                    page=page, page_size=pageSize)

    @app.post("/api/v1/readers", tags=["catalog"], operation_id="createReader", status_code=201)
    def create_reader(
        request: Request, conn=deps["conn"], guard=deps["guard"],
        payload: CreateReader = Body(...),
        idempotency_key: str = Header(..., min_length=8, max_length=128, alias="Idempotency-Key"),
    ):
        body = payload.model_dump()
        status, response, replayed = run_idempotent(
            conn, method="POST", path_template=_IDEMPOTENT_SCOPES["readers"],
            idem_key=idempotency_key, request_payload=body,
            execute=lambda: library.create_reader(conn, body), request_id=_request_id(request))
        return _finish(request, status, response, replayed)

    @app.get("/api/v1/readers/{readerId}", tags=["catalog"], operation_id="getReader")
    def get_reader(readerId: str, conn=deps["conn"], guard=deps["guard"]):
        return library.get_reader(conn, readerId)

    @app.put("/api/v1/readers/{readerId}/restriction", tags=["catalog"],
             operation_id="setReaderRestriction")
    def set_restriction(
        request: Request, readerId: str, conn=deps["conn"], guard=deps["guard"],
        payload: ReaderRestriction = Body(...),
        idempotency_key: str = Header(..., min_length=8, max_length=128, alias="Idempotency-Key"),
    ):
        body = payload.model_dump()
        status, response, replayed = run_idempotent(
            conn, method="PUT", path_template=_IDEMPOTENT_SCOPES["restriction"],
            idem_key=idempotency_key, request_payload={"readerId": readerId, **body},
            execute=lambda: library.set_restriction(conn, readerId, body),
            request_id=_request_id(request))
        return _finish(request, status, response, replayed)

    # -- circulation --------------------------------------------------------

    @app.get("/api/v1/loans", tags=["circulation"], operation_id="listLoans")
    def list_loans(
        conn=deps["conn"], guard=deps["guard"],
        readerId: str | None = Query(default=None),
        copyId: str | None = Query(default=None),
        loanStatus: LoanStatus | None = Query(default=None),
        startDate: str | None = Query(default=None),
        endDate: str | None = Query(default=None),
        page: int = Query(default=1, ge=1),
        pageSize: int = Query(default=library.DEFAULT_PAGE_SIZE, ge=1, le=library.MAX_PAGE_SIZE),
    ):
        return library.list_loans(conn, reader_id=readerId, copy_id=copyId, loan_status=loanStatus,
                                  start_date=startDate, end_date=endDate, page=page,
                                  page_size=pageSize)

    @app.post("/api/v1/loans", tags=["circulation"], operation_id="checkoutLoan", status_code=201)
    def checkout_loan(
        request: Request, conn=deps["conn"], guard=deps["guard"],
        payload: Checkout = Body(...),
        idempotency_key: str = Header(..., min_length=8, max_length=128, alias="Idempotency-Key"),
    ):
        body = payload.model_dump()
        status, response, replayed = run_idempotent(
            conn, method="POST", path_template=_IDEMPOTENT_SCOPES["loans"],
            idem_key=idempotency_key, request_payload=body,
            execute=lambda: library.checkout(conn, body), request_id=_request_id(request))
        return _finish(request, status, response, replayed)

    @app.post("/api/v1/loans/{loanId}/return", tags=["circulation"], operation_id="returnLoan")
    def return_loan(
        request: Request, loanId: str, conn=deps["conn"], guard=deps["guard"],
        payload: Return = Body(...),
        idempotency_key: str = Header(..., min_length=8, max_length=128, alias="Idempotency-Key"),
    ):
        body = payload.model_dump()
        status, response, replayed = run_idempotent(
            conn, method="POST", path_template=_IDEMPOTENT_SCOPES["return"],
            idem_key=idempotency_key, request_payload={"loanId": loanId, **body},
            execute=lambda: library.return_loan(conn, loanId, body), request_id=_request_id(request))
        return _finish(request, status, response, replayed)

    # -- inventory（时点端点：window 与 readerType 不适用 → 整体 422） ---------

    @app.get("/api/v1/inventory/summary", tags=["inventory"], operation_id="getInventorySummary")
    def inventory_summary(
        conn=deps["conn"], guard=deps["guard"],
        startDate: str | None = Query(default=None),
        endDate: str | None = Query(default=None),
        readerType: ReaderType | None = Query(default=None),
        zoneId: str | None = Query(default=None),
        categoryId: str | None = Query(default=None),
        groupBy: Literal["none", "status", "zone", "category"] = Query(default="none"),
    ):
        metric_id = "copy_status_count"
        offending = [p for p, v in (("startDate", startDate), ("endDate", endDate),
                                    ("readerType", readerType)) if v is not None]
        if offending:
            raise filter_not_applicable(offending[0], metric_id, parameters=offending)
        f = parse_stats_filter(zone_id=zoneId, category_id=categoryId)
        result = StatsService(conn).inventory_summary(zoneId, categoryId, groupBy)
        return {
            "metricVersion": library.METRIC_VERSION,
            "asOf": library.AS_OF,
            "filters": {
                "startDate": None,
                "endDate": None,
                "zoneId": f.zone_id,
                "categoryId": f.category_id,
                "readerType": None,
            },
            "groupBy": groupBy,
            **result,
        }

    # -- analytics ----------------------------------------------------------

    @app.get("/api/v1/analytics/cards", tags=["analytics"], operation_id="getAnalyticsCards")
    def analytics_cards(
        conn=deps["conn"], guard=deps["guard"],
        startDate: str | None = Query(default=None),
        endDate: str | None = Query(default=None),
        zoneId: str | None = Query(default=None),
        categoryId: str | None = Query(default=None),
        readerType: ReaderType | None = Query(default=None),
        metricIds: str | None = Query(default=None),
    ):
        f = parse_stats_filter(startDate, endDate, zoneId, categoryId, readerType)
        requested = _parse_metric_ids(metricIds, library.CARD_METRICS, "cards")
        return {
            "metricVersion": library.METRIC_VERSION,
            "asOf": library.AS_OF,
            "dataLabel": library.DATA_LABEL,
            "filters": f.echo(),
            "items": StatsService(conn).cards(f, requested),
        }

    @app.get("/api/v1/analytics/trend", tags=["analytics"], operation_id="getAnalyticsTrend")
    def analytics_trend(
        conn=deps["conn"], guard=deps["guard"],
        startDate: str | None = Query(default=None),
        endDate: str | None = Query(default=None),
        zoneId: str | None = Query(default=None),
        categoryId: str | None = Query(default=None),
        readerType: ReaderType | None = Query(default=None),
        granularity: Literal["day", "month"] = Query(default="month"),
    ):
        f = parse_stats_filter(startDate, endDate, zoneId, categoryId, readerType)
        result = StatsService(conn).trend(f, granularity)
        return {
            "metricVersion": library.METRIC_VERSION,
            "asOf": library.AS_OF,
            "filters": f.echo(),
            "granularity": granularity,
            **result,
        }

    @app.get("/api/v1/analytics/heatmap", tags=["analytics"], operation_id="getAnalyticsHeatmap")
    def analytics_heatmap(
        conn=deps["conn"], guard=deps["guard"],
        startDate: str | None = Query(default=None),
        endDate: str | None = Query(default=None),
        zoneId: str | None = Query(default=None),
        categoryId: str | None = Query(default=None),
        readerType: ReaderType | None = Query(default=None),
    ):
        f = parse_stats_filter(startDate, endDate, zoneId, categoryId, readerType)
        items, total = StatsService(conn).heatmap(f)
        return {
            "metricVersion": library.METRIC_VERSION,
            "asOf": library.AS_OF,
            "filters": f.echo(),
            "metricId": "loan_out_count",
            "total": total,
            "items": items,
        }

    @app.get("/api/v1/analytics/rankings/categories", tags=["analytics"],
             operation_id="getCategoryRanking")
    def analytics_ranking(
        conn=deps["conn"], guard=deps["guard"],
        startDate: str | None = Query(default=None),
        endDate: str | None = Query(default=None),
        zoneId: str | None = Query(default=None),
        categoryId: str | None = Query(default=None),
        readerType: ReaderType | None = Query(default=None),
        topN: int = Query(default=10, ge=1, le=50),
    ):
        f = parse_stats_filter(startDate, endDate, zoneId, categoryId, readerType)
        items, total = StatsService(conn).category_ranking(f, topN)
        return {
            "metricVersion": library.METRIC_VERSION,
            "asOf": library.AS_OF,
            "filters": f.echo(),
            "metricId": "category_loan_count",
            "total": total,
            "items": items,
        }

    @app.get("/api/v1/analytics/health", tags=["analytics"], operation_id="getOperationalHealth")
    def analytics_health(
        conn=deps["conn"], guard=deps["guard"],
        startDate: str | None = Query(default=None),
        endDate: str | None = Query(default=None),
        zoneId: str | None = Query(default=None),
        categoryId: str | None = Query(default=None),
        readerType: ReaderType | None = Query(default=None),
        metricIds: str | None = Query(default=None),
    ):
        f = parse_stats_filter(startDate, endDate, zoneId, categoryId, readerType)
        requested = _parse_metric_ids(metricIds, library.HEALTH_METRICS, "health")
        return {
            "metricVersion": library.METRIC_VERSION,
            "asOf": library.AS_OF,
            "filters": f.echo(),
            "items": StatsService(conn).health(f, requested),
        }

    @app.get("/api/v1/analytics/details/{metricId}", tags=["analytics"], operation_id="getMetricDetail")
    def analytics_details(
        metricId: MetricIdParam, conn=deps["conn"], guard=deps["guard"],
        startDate: str | None = Query(default=None),
        endDate: str | None = Query(default=None),
        zoneId: str | None = Query(default=None),
        categoryId: str | None = Query(default=None),
        readerType: ReaderType | None = Query(default=None),
        bucket: str | None = Query(default=None),
        bucketEnd: str | None = Query(default=None),
        weekday: int | None = Query(default=None, ge=1, le=7),
        status: CopyStatus | None = Query(default=None),
        page: int = Query(default=1, ge=1),
        pageSize: int = Query(default=library.DEFAULT_PAGE_SIZE, ge=1, le=library.MAX_PAGE_SIZE),
    ):
        if metricId not in library.DRILLABLE_METRICS:
            target = library.DRILL_TARGETS.get(metricId)
            if target:
                message = (f"指标 {metricId} 不提供明细，请下钻其目标指标 {target}"
                           "并携带同一筛选")
            else:
                message = (f"比率指标 {metricId} 不提供明细，请下钻其分子或分母指标")
            raise ApiError(422, "METRIC_NOT_DRILLABLE", message, {"metricId": metricId})
        applicability = library.METRIC_FILTERS[metricId]
        f = parse_stats_filter(startDate, endDate, zoneId, categoryId, readerType)
        d = parse_drill_filter(bucket, bucketEnd, weekday, status)
        passed_params = [*f.passed, *d.passed]
        for name in passed_params:
            if not applicability.get(name, True):
                raise filter_not_applicable(name, metricId)
        return StatsService(conn).detail(metricId, f, d, page, pageSize)

    return app


def __getattr__(name: str):  # PEP 562：延迟创建模块级 app，避免 import 时副作用
    if name == "app":
        return create_app()
    raise AttributeError(f"module {__name__!r} has no attribute {name!r}")
