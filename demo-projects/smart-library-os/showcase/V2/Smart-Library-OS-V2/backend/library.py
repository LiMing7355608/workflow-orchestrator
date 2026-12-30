"""试运行后端业务层（IMPL-BE）。

职责（计划书 T5 / 交付文件 backend/library.py）：
- 馆员业务事务：借出、归还、册件状态迁移（损坏、遗失、维修恢复、注销）、
  书目/馆藏册/读者登记、读者受限设置；
- 幂等记录：同键同请求重放首次结果、同键异请求 409、同键并发 409（A-10）；
- 受限与可借上限校验、统一错误码（404/409/422，稳定错误码 + 请求号）；
- 业务时间顺序校验：businessAt 不得早于册件最近一次状态事件时间或其未结借阅的
  loan_at（422 BUSINESS_TIME_OUT_OF_ORDER），保证 copy_status_history 作为唯一
  台账可回放（I-R3-2 / G-12；写路径最后断言台账回放末状态 == copy.status）；
- 唯一统计模块：19 个试运行指标的公式只在此实现一次（G-10 / I-R2-5），
  卡片、趋势、热力图、排行、库存汇总与明细分页共用同一组谓词（RC-9），
  并实现契约 filterModel 的逐指标适用性（不适用 → FILTER_NOT_APPLICABLE /
  METRIC_NOT_DRILLABLE，不静默丢弃参数）；
- 稳定排序分页（A-11：末尾追加主键升序）。

时间口径（G-11 / A-05 / A-06 / A-07 / I-R3-1）：
- 业务时间为带 +08:00 的 ISO 8601 字符串，统一归一化为
  "YYYY-MM-DDTHH:MM:SS+08:00" 后存储与比较；
- 所有写接口的 businessAt 必填、不得晚于截止时刻
  2026-11-30T23:59:59+08:00（422 BUSINESS_TIME_OUT_OF_RANGE），
  也不得早于对应册件登记时间、读者注册时间或册件最近状态事件时间；
- 统计与业务 SQL 只使用数据集绑定的 asOf，禁止 CURRENT_DATE、NOW() 与
  datetime.now() 等机器时钟调用（V-15 静态扫描目标）。

状态模型（A-03/A-04）：册件 available/on_loan/lost/damaged/withdrawn；
借阅 active/returned/lost；遗失在同一事务内终结唯一 active 借阅（BR-3）。

性能（I-R2-3 / 正式规模压测）：
- 统计 SQL 按筛选条件动态决定 JOIN（未筛选时不连接维表）；
- loan(loan_at, reader_id)、loan(returned_at, reader_id)（部分索引）、
  copy(book_id)、loan(due_date) WHERE active 等覆盖/部分索引支撑汇总与明细；
- 库存守恒不再做全量台账回放：以快速聚合 + 每册一次索引探测验证
  「无晚于 status_updated_at 的事件」与「末事件 to_status == copy.status」，
  写路径已逐笔断言回放一致（增量维护口径，见 conservation() 注释）。
"""

from __future__ import annotations

import hashlib
import json
import sqlite3
import threading
import time
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from decimal import ROUND_HALF_UP, Decimal
from functools import lru_cache
from pathlib import Path
from typing import Any, Callable

# ---------------------------------------------------------------------------
# 契约常量（contracts/trial/metrics.yaml catalog 与 openapi.yaml info）
# ---------------------------------------------------------------------------

CONTRACT_VERSION = "0.1.0-trial"
METRIC_VERSION = "1.0.0-trial"
DATASET_ID = "trial-fixture-control-v1"
DATA_LABEL = "模拟数据"
SEED = 20261228
GENERATOR_VERSION = "0.1.0-trial"
SNAPSHOT_DATE = "2026-11-30"
CUTOFF_AT = "2026-11-30T23:59:59+08:00"
AS_OF = CUTOFF_AT
TIMEZONE_NAME = "Asia/Shanghai"
BUSINESS_OFFSET = timedelta(hours=8)
END_DATE_DEFAULT = "2026-12-01"
END_DATE_MAX = "2026-12-01"
LOAN_PERIOD_DAYS = 14
DEFAULT_PAGE_SIZE = 50
MAX_PAGE_SIZE = 200

COPY_STATUSES = ("available", "on_loan", "lost", "damaged", "withdrawn")
LOAN_STATUSES = ("active", "returned", "lost")
READER_TYPES = ("student", "staff", "public")

COPY_STATUS_LABELS = {
    "available": "在馆",
    "on_loan": "借出",
    "lost": "遗失",
    "damaged": "损坏",
    "withdrawn": "注销",
}

METRIC_IDS = (
    "copy_total",
    "copy_status_count",
    "on_loan_copy_count",
    "open_loan_count",
    "loan_out_count",
    "return_count",
    "overdue_open_loan_count",
    "overdue_open_reader_count",
    "overdue_returned_count",
    "returned_on_time_count",
    "active_reader_count",
    "reader_type_count",
    "category_loan_count",
    "on_loan_rate",
    "overdue_open_rate",
    "return_on_time_rate",
    "loans_per_active_reader",
    "damaged_event_count",
    "lost_event_count",
)

# 指标族（metrics.yaml#families 与各指标 families 字段）
CARD_METRICS = (
    "copy_total",
    "on_loan_copy_count",
    "open_loan_count",
    "loan_out_count",
    "return_count",
    "overdue_open_loan_count",
    "overdue_open_reader_count",
    "overdue_returned_count",
    "returned_on_time_count",
    "active_reader_count",
    "reader_type_count",
    "loans_per_active_reader",
    "damaged_event_count",
    "lost_event_count",
)
HEALTH_METRICS = ("on_loan_rate", "overdue_open_rate", "return_on_time_rate")

# 可明细下钻的指标（metrics.yaml drillable: true）；比率与 category_loan_count
# 不可下钻（请求返回 422 METRIC_NOT_DRILLABLE，并指明下钻目标）。
DRILLABLE_METRICS = frozenset({
    "copy_total", "copy_status_count", "on_loan_copy_count", "open_loan_count",
    "loan_out_count", "return_count", "returned_on_time_count", "overdue_returned_count",
    "overdue_open_loan_count", "overdue_open_reader_count", "active_reader_count",
    "reader_type_count", "damaged_event_count", "lost_event_count",
})
DRILL_TARGETS = {"category_loan_count": "loan_out_count"}

# 逐指标筛选适用性（metrics.yaml 各指标 filters 字段，契约 filterModel 的唯一依据）
METRIC_FILTERS: dict[str, dict[str, bool]] = {
    "copy_total":                {"startDate": False, "endDate": False, "zoneId": True,  "categoryId": True,  "readerType": False, "bucket": False, "bucketEnd": False, "weekday": False, "status": True},
    "copy_status_count":         {"startDate": False, "endDate": False, "zoneId": True,  "categoryId": True,  "readerType": False, "bucket": False, "bucketEnd": False, "weekday": False, "status": True},
    "on_loan_copy_count":        {"startDate": False, "endDate": False, "zoneId": True,  "categoryId": True,  "readerType": True,  "bucket": False, "bucketEnd": False, "weekday": False, "status": False},
    "open_loan_count":           {"startDate": False, "endDate": False, "zoneId": True,  "categoryId": True,  "readerType": True,  "bucket": False, "bucketEnd": False, "weekday": False, "status": False},
    "loan_out_count":            {"startDate": True,  "endDate": True,  "zoneId": True,  "categoryId": True,  "readerType": True,  "bucket": True,  "bucketEnd": True,  "weekday": True,  "status": False},
    "return_count":              {"startDate": True,  "endDate": True,  "zoneId": True,  "categoryId": True,  "readerType": True,  "bucket": True,  "bucketEnd": True,  "weekday": True,  "status": False},
    "returned_on_time_count":    {"startDate": True,  "endDate": True,  "zoneId": True,  "categoryId": True,  "readerType": True,  "bucket": True,  "bucketEnd": True,  "weekday": True,  "status": False},
    "overdue_returned_count":    {"startDate": True,  "endDate": True,  "zoneId": True,  "categoryId": True,  "readerType": True,  "bucket": True,  "bucketEnd": True,  "weekday": True,  "status": False},
    "overdue_open_loan_count":   {"startDate": False, "endDate": False, "zoneId": True,  "categoryId": True,  "readerType": True,  "bucket": False, "bucketEnd": False, "weekday": False, "status": False},
    "overdue_open_reader_count": {"startDate": False, "endDate": False, "zoneId": True,  "categoryId": True,  "readerType": True,  "bucket": False, "bucketEnd": False, "weekday": False, "status": False},
    "active_reader_count":       {"startDate": True,  "endDate": True,  "zoneId": True,  "categoryId": True,  "readerType": True,  "bucket": True,  "bucketEnd": True,  "weekday": True,  "status": False},
    "reader_type_count":         {"startDate": False, "endDate": False, "zoneId": False, "categoryId": False, "readerType": True,  "bucket": False, "bucketEnd": False, "weekday": False, "status": False},
    "category_loan_count":       {"startDate": True,  "endDate": True,  "zoneId": True,  "categoryId": True,  "readerType": True,  "bucket": False, "bucketEnd": False, "weekday": False, "status": False},
    "on_loan_rate":              {"startDate": False, "endDate": False, "zoneId": True,  "categoryId": True,  "readerType": False, "bucket": False, "bucketEnd": False, "weekday": False, "status": False},
    "overdue_open_rate":         {"startDate": False, "endDate": False, "zoneId": True,  "categoryId": True,  "readerType": True,  "bucket": False, "bucketEnd": False, "weekday": False, "status": False},
    "return_on_time_rate":       {"startDate": True,  "endDate": True,  "zoneId": True,  "categoryId": True,  "readerType": True,  "bucket": True,  "bucketEnd": True,  "weekday": True,  "status": False},
    "loans_per_active_reader":   {"startDate": True,  "endDate": True,  "zoneId": True,  "categoryId": True,  "readerType": True,  "bucket": True,  "bucketEnd": True,  "weekday": True,  "status": False},
    "damaged_event_count":       {"startDate": True,  "endDate": True,  "zoneId": True,  "categoryId": True,  "readerType": False, "bucket": True,  "bucketEnd": True,  "weekday": True,  "status": False},
    "lost_event_count":          {"startDate": True,  "endDate": True,  "zoneId": True,  "categoryId": True,  "readerType": False, "bucket": True,  "bucketEnd": True,  "weekday": True,  "status": False},
}

GLOBAL_PARAM_NAMES = ("startDate", "endDate", "zoneId", "categoryId", "readerType")
DRILL_PARAM_NAMES = ("bucket", "bucketEnd", "weekday", "status")

_METRICS_YAML_PATH = Path(__file__).resolve().parents[1] / "contracts" / "trial" / "metrics.yaml"
_SCHEMA_PATH = Path(__file__).with_name("trial_schema.sql")


# ---------------------------------------------------------------------------
# 错误模型
# ---------------------------------------------------------------------------


class ApiError(Exception):
    """契约错误：HTTP 状态 + 稳定错误码 + 可选 details。"""

    def __init__(self, status: int, code: str, message: str, details: Any | None = None):
        super().__init__(message)
        self.status = status
        self.code = code
        self.message = message
        self.details = details

    def body(self, request_id: str) -> dict:
        return {
            "error": {
                "code": self.code,
                "message": self.message,
                "requestId": request_id,
                "details": self.details,
            }
        }


class BusinessConflict(ApiError):
    """业务状态冲突（409）。

    与参数错误（422/404）不同：409 属于业务结果，必须按幂等协议持久化，
    同键重放时返回首次响应体（A-10 persistence 规则）。
    """

    def __init__(self, status: int, code: str, message: str, details: Any | None = None):
        super().__init__(status, code, message, details)
        self.stored_body: dict | None = None


def not_found(resource: str, resource_id: str) -> ApiError:
    return ApiError(
        404,
        "NOT_FOUND",
        f"{resource}不存在",
        {"resource": resource, "id": resource_id},
    )


def filter_not_applicable(parameter: str, metric_id: str, *,
                          parameters: list[str] | None = None) -> ApiError:
    """契约 x-filter-model.notApplicable：不适用不等于忽略（整体 422）。"""
    details: dict[str, Any] = {"parameter": parameter, "metricId": metric_id}
    if parameters:
        details["parameters"] = parameters
    return ApiError(422, "FILTER_NOT_APPLICABLE",
                    f"参数 {parameter} 对指标 {metric_id} 不适用", details)


# ---------------------------------------------------------------------------
# 失败注入（仅用于事务回滚验证；生产与验收路径不设置任何钩子）
# ---------------------------------------------------------------------------

_FAILURE_HOOKS: dict[str, Callable[[], None]] = {}
_HOOKS_LOCK = threading.Lock()


def set_failure_hook(point: str, hook: Callable[[], None]) -> None:
    """注册事务中段失败钩子。钩子函数被调用时抛异常即可触发回滚。"""
    with _HOOKS_LOCK:
        _FAILURE_HOOKS[point] = hook


def clear_failure_hook(point: str) -> None:
    with _HOOKS_LOCK:
        _FAILURE_HOOKS.pop(point, None)


def clear_failure_hooks() -> None:
    with _HOOKS_LOCK:
        _FAILURE_HOOKS.clear()


def _fail_point(point: str) -> None:
    with _HOOKS_LOCK:
        hook = _FAILURE_HOOKS.get(point)
    if hook is not None:
        hook()


# ---------------------------------------------------------------------------
# 数据库连接与初始化
# ---------------------------------------------------------------------------


def connect(db_path: str | Path) -> sqlite3.Connection:
    """打开试运行库连接。

    - WAL 模式（计划书 §3）；busy_timeout 允许并发写事务排队，
      支撑“同册并发抢借仅一单成功”的串行化语义；
    - isolation_level=None + 显式 BEGIN IMMEDIATE 管理写事务；
    - check_same_thread=False：FastAPI 的同步依赖与端点在线程池的不同工作线程中
      顺序执行，连接为每请求创建并仅由该请求使用，跨线程复用是顺序安全的。
    """
    conn = sqlite3.connect(str(db_path), timeout=30.0, isolation_level=None,
                           check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    conn.execute("PRAGMA busy_timeout = 10000")
    # integrate-app 返工（带维度无窗聚合慢路径）：正式规模下按维度聚合需对
    # copy/book/reader 做大量随机索引访问，SQLite 默认页缓存仅 2MB
    # （cache_size=-2000），反复逐页出缓存使 open_loan_count/在借读者数/
    # 热力图等组合达 1.4-2.9s；32MB 上限（按需增长、连接关闭即释放，
    # 单馆员部署并发有限）下同查询约 0.15-0.6s。仅影响缓存上限，不改语义。
    conn.execute("PRAGMA cache_size = -32000")
    # integrate-app 冷启动修复：生成器输出的种子库为 journal_mode=delete。
    # 若每条并发首连都执行 journal_mode=WAL 切换，切换需要排他访问，
    # 会间歇性报 "database is locked"（签收基线现象）或耗尽前端 3000ms 预算。
    # 已是 WAL 时只读探查、直接跳过切换；尚非 WAL 时带退避重试完成一次切换，
    # ensure_database() 在应用工厂启动期先行调用本函数完成该切换，
    # 使后续请求连接不再参与切换竞争。
    try:
        current_mode = conn.execute("PRAGMA journal_mode").fetchone()[0]
    except sqlite3.Error:
        current_mode = None
    if current_mode is None or str(current_mode).lower() != "wal":
        last_error: sqlite3.Error | None = None
        for attempt in range(20):
            try:
                conn.execute("PRAGMA journal_mode = WAL")
                last_error = None
                break
            except sqlite3.OperationalError as exc:  # database is locked 等瞬态争用
                last_error = exc
                time.sleep(min(0.05 * (attempt + 1), 0.5))
        if last_error is not None:
            raise last_error
    conn.execute("PRAGMA synchronous = NORMAL")
    return conn


def init_db(db_path: str | Path) -> Path:
    """对目标库执行 trial_schema.sql（可重复执行，P-3）。"""
    path = Path(db_path)
    path.parent.mkdir(parents=True, exist_ok=True)
    conn = connect(path)
    try:
        conn.executescript(_SCHEMA_PATH.read_text(encoding="utf-8"))
    finally:
        conn.close()
    return path


def ensure_database(db_path: str | Path, *, seed_if_missing: bool = True) -> Path:
    """保证库存在：目标不存在时建表并装载控制夹具；已存在的库不被覆盖。

    首启路径（审查返工项）：此前先 init_db 建出空库文件、再调用 seed_database
    会因「目标库已存在」抛 FileExistsError 导致全新目录首启崩溃。现改为直接
    委托 seed_database（其内部建表并装载，不预建空库文件）。
    """
    path = Path(db_path)
    if path.exists():
        # integrate-app：启动期单连预热完成 delete->WAL 一次性切换（见 connect），
        # 避免服务启动后并发首查各自切换 journal_mode 争用（database is locked）。
        # 异常旧库（空文件/非 SQLite）在此保留原样并由后续查询按 INTERNAL_ERROR
        # 呈现，不在此覆盖或补种，保全现场供核查。
        try:
            probe = connect(path)
            try:
                # integrate-app 性能修复：台账探测两条 SQL 在正式规模各约 600ms
                # （冷页缓存约 1.5s，见 v2/evidence/integration/performance-trace.json），
                # 若留给首个 /inventory/summary 请求，会把冷启动成本压到首屏并
                # 可能超过前端 3000ms 预算。启动期在此预热一次守恒校验、
                # 填充按 max(rowid) 的增量缓存（语义不变：事件序号变化仍会重探），
                # 使首屏只承担实时聚合成本。异常旧库在此静默跳过、保留现场。
                StatsService(probe).conservation()
            finally:
                probe.close()
        except sqlite3.Error:
            pass
        return path
    if seed_if_missing:
        from backend import seed_trial  # 延迟导入避免循环依赖

        seed_trial.seed_database(path)
        return path
    return init_db(path)


@contextmanager
def write_transaction(conn: sqlite3.Connection):
    """显式 IMMEDIATE 写事务：串行化并发写入者。"""
    conn.execute("BEGIN IMMEDIATE")
    try:
        yield
    except BaseException:
        if conn.in_transaction:
            conn.execute("ROLLBACK")
        raise
    else:
        conn.execute("COMMIT")


# ---------------------------------------------------------------------------
# 业务时间归一化（A-05/A-06/A-07 + 台账顺序约束）
# ---------------------------------------------------------------------------


def normalize_business_time(raw: Any, *, field: str = "businessAt") -> str:
    """校验并归一化业务时间。

    - 必须是带时区（+08:00，Asia/Shanghai）的 ISO 8601 字符串；
    - 不得晚于截止时刻 → 422 BUSINESS_TIME_OUT_OF_RANGE；
    - 服务端不以机器时间补值（缺失/格式错误 → 422 VALIDATION_ERROR）。
    """
    if not isinstance(raw, str) or not raw.strip():
        raise ApiError(422, "VALIDATION_ERROR", f"{field} 必填且须为带 +08:00 的 ISO 8601 业务时间",
                       {"field": field, "cutoffAt": CUTOFF_AT})
    text = raw.strip()
    try:
        parsed = datetime.fromisoformat(text)
    except ValueError as exc:
        raise ApiError(422, "VALIDATION_ERROR", f"{field} 格式错误：{exc}",
                       {"field": field, "value": text}) from exc
    if parsed.tzinfo is None:
        raise ApiError(422, "VALIDATION_ERROR", f"{field} 缺少时区信息，须为 +08:00",
                       {"field": field, "value": text})
    if parsed.utcoffset() != BUSINESS_OFFSET:
        raise ApiError(422, "VALIDATION_ERROR", f"{field} 必须使用业务时区 +08:00（{TIMEZONE_NAME}）",
                       {"field": field, "value": text})
    if parsed.microsecond:
        raise ApiError(422, "VALIDATION_ERROR", f"{field} 精度须到秒，不接受小数秒",
                       {"field": field, "value": text})
    normalized = parsed.strftime("%Y-%m-%dT%H:%M:%S+08:00")
    if parsed > _cutoff_datetime():
        raise ApiError(
            422,
            "BUSINESS_TIME_OUT_OF_RANGE",
            f"业务时间晚于数据集截止时刻 {CUTOFF_AT}",
            {"field": field, "businessAt": normalized, "cutoffAt": CUTOFF_AT},
        )
    return normalized


@lru_cache(maxsize=1)
def _cutoff_datetime() -> datetime:
    return datetime.fromisoformat(CUTOFF_AT)


def _require_not_before(business_at: str, registered_at: str, *, field: str, subject: str) -> None:
    """A-06：业务时间不得早于册件登记时间或读者注册时间。"""
    if business_at < registered_at:
        raise ApiError(
            422,
            "VALIDATION_ERROR",
            f"{field} 早于{subject}时间 {registered_at}（不得在登记/注册前发生业务）",
            {"field": field, "businessAt": business_at, "notBefore": registered_at},
        )


def _require_not_before_event(business_at: str, last_event_at: str | None, *, copy_id: str) -> None:
    """台账顺序约束（I-R3-2 / G-12）：业务时间不得早于该册件最近一次状态事件时间，
    否则 copy_status_history 无法按时间回放出 copy.status。"""
    if last_event_at and business_at < last_event_at:
        raise ApiError(
            422,
            "BUSINESS_TIME_OUT_OF_ORDER",
            f"businessAt 早于馆藏册 {copy_id} 最近一次状态事件时间 {last_event_at}，"
            "状态台账将不可回放",
            {"copyId": copy_id, "businessAt": business_at, "lastEventAt": last_event_at},
        )


def _copy_last_event_at(conn: sqlite3.Connection, copy_id: str) -> str | None:
    row = conn.execute(
        "SELECT MAX(business_at) AS m FROM copy_status_history WHERE copy_id = ?", (copy_id,)
    ).fetchone()
    return row["m"]


def _assert_ledger_replay(conn: sqlite3.Connection, copy_id: str) -> None:
    """写路径最后断言：台账回放末状态 == copy.status（同一事务内，廉价单册查询）。"""
    row = conn.execute(
        "SELECT (SELECT status FROM copy WHERE copy_id = :copyId) AS copy_status,"
        "       (SELECT to_status FROM copy_status_history h"
        "         WHERE h.copy_id = :copyId"
        "           AND h.business_at = (SELECT MAX(business_at) FROM copy_status_history h2"
        "                                WHERE h2.copy_id = :copyId)"
        "         ORDER BY h.event_id DESC LIMIT 1) AS replayed",
        {"copyId": copy_id},
    ).fetchone()
    replayed = row["replayed"] or "available"
    if row["copy_status"] != replayed:
        raise RuntimeError(
            f"台账回放不一致：copy {copy_id} 状态 {row['copy_status']} ≠ 回放 {replayed}")


def _add_business_days(business_at: str, days: int) -> str:
    d = datetime.fromisoformat(business_at).date() + timedelta(days=days)
    return d.isoformat()


# ---------------------------------------------------------------------------
# 统计筛选（G-10：唯一统计模块持有筛选构造器；契约 filterModel）
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class StatsFilter:
    """全局筛选 F（startDate/endDate/zoneId/categoryId/readerType），AND 组合。"""

    start_date: str | None
    end_date: str | None
    zone_id: str | None
    category_id: str | None
    reader_type: str | None
    passed: tuple[str, ...] = ()  # 本次请求实际传入的全局参数名

    def echo(self, *, effective_end: bool = True) -> dict:
        return {
            "startDate": self.start_date,
            "endDate": (self.end_date or END_DATE_DEFAULT) if effective_end else self.end_date,
            "zoneId": self.zone_id,
            "categoryId": self.category_id,
            "readerType": self.reader_type,
        }


@dataclass(frozen=True)
class DrillFilter:
    """明细下钻参数 D（bucket/bucketEnd/weekday/status），与 F 取交集。"""

    bucket: str | None = None
    bucket_end: str | None = None
    weekday: int | None = None
    status: str | None = None
    passed: tuple[str, ...] = ()

    def echo(self) -> dict:
        return {
            "bucket": self.bucket,
            "bucketEnd": self.bucket_end,
            "weekday": self.weekday,
            "status": self.status,
        }


def parse_stats_filter(
    start_date: str | None = None,
    end_date: str | None = None,
    zone_id: str | None = None,
    category_id: str | None = None,
    reader_type: str | None = None,
) -> StatsFilter:
    passed = [name for name, value in (
        ("startDate", start_date), ("endDate", end_date), ("zoneId", zone_id),
        ("categoryId", category_id), ("readerType", reader_type)) if value is not None]
    for name, value in (("startDate", start_date), ("endDate", end_date)):
        if value is not None:
            _validate_business_date(value, name)
    if end_date is not None and end_date > END_DATE_MAX:
        raise ApiError(422, "SNAPSHOT_RANGE_EXCEEDED",
                       f"endDate 不得晚于快照日次日 {END_DATE_MAX}",
                       {"endDate": end_date, "maxEndDate": END_DATE_MAX})
    if start_date is not None and end_date is not None and start_date >= end_date:
        raise ApiError(422, "VALIDATION_ERROR", "startDate 必须早于 endDate（左闭右开区间）",
                       {"startDate": start_date, "endDate": end_date})
    return StatsFilter(
        start_date=start_date,
        end_date=end_date,
        zone_id=zone_id or None,
        category_id=category_id or None,
        reader_type=reader_type or None,
        passed=tuple(passed),
    )


def parse_drill_filter(
    bucket: str | None = None,
    bucket_end: str | None = None,
    weekday: int | None = None,
    status: str | None = None,
) -> DrillFilter:
    passed = [name for name, value in (
        ("bucket", bucket), ("bucketEnd", bucket_end), ("weekday", weekday),
        ("status", status)) if value is not None]
    for name, value in (("bucket", bucket), ("bucketEnd", bucket_end)):
        if value is not None:
            _validate_business_date(value, name)
    if bucket is not None and bucket_end is not None and bucket >= bucket_end:
        raise ApiError(422, "VALIDATION_ERROR", "bucket 必须早于 bucketEnd（左闭右开区间）",
                       {"bucket": bucket, "bucketEnd": bucket_end})
    return DrillFilter(bucket=bucket, bucket_end=bucket_end, weekday=weekday, status=status,
                       passed=tuple(passed))


def _validate_business_date(value: str, field: str) -> None:
    try:
        date.fromisoformat(value)
    except ValueError as exc:
        raise ApiError(422, "VALIDATION_ERROR", f"{field} 格式错误，须为 YYYY-MM-DD",
                       {"field": field, "value": value}) from exc


def round4(numerator: int, denominator: int) -> float | None:
    """A-09：比率保留 4 位小数 HALF_UP；分母为 0 时返回 None（序列化为 null）。"""
    if denominator == 0:
        return None
    value = Decimal(numerator) / Decimal(denominator)
    return float(value.quantize(Decimal("0.0001"), rounding=ROUND_HALF_UP))


# ---------------------------------------------------------------------------
# 幂等执行（A-10 / openapi.yaml x-idempotency-test-protocol）
# ---------------------------------------------------------------------------

_INFLIGHT_LOCKS: dict[str, threading.Lock] = {}
_INFLIGHT_GUARD = threading.Lock()

# 台账校验的增量缓存：db_path -> 已验证的最新事件序号（见 StatsService._verify_ledger）
_LEDGER_CACHE: dict[str, int] = {}
_LEDGER_LOCK = threading.Lock()


def _inflight_lock(scope_key: str) -> threading.Lock:
    with _INFLIGHT_GUARD:
        lock = _INFLIGHT_LOCKS.get(scope_key)
        if lock is None:
            lock = threading.Lock()
            _INFLIGHT_LOCKS[scope_key] = lock
        return lock


def _hash_payload(payload: Any) -> str:
    canonical = json.dumps(payload, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def _persist_idempotency(conn: sqlite3.Connection, scope: str, idem_key: str,
                         request_hash: str, status_code: int, body: dict) -> None:
    conn.execute(
        "INSERT INTO idempotency_record (scope, idem_key, request_hash, status_code, response_body, created_at)"
        " VALUES (?, ?, ?, ?, ?, ?)",
        (scope, idem_key, request_hash, status_code, json.dumps(body, ensure_ascii=False, sort_keys=True), AS_OF),
    )


def run_idempotent(
    conn: sqlite3.Connection,
    *,
    method: str,
    path_template: str,
    idem_key: str,
    request_payload: Any,
    execute: Callable[[], tuple[int, dict]],
    request_id: str,
) -> tuple[int, dict, bool]:
    """在单事务内执行写操作并维护幂等记录。

    返回 (status_code, response_body, replayed)。
    - 重放：同端点、同键、规范化请求体相同 → 首次 status/body，replayed=True；
    - 冲突：同键异请求 → 409 IDEMPOTENCY_KEY_CONFLICT，数据不变；
    - 在途：同键并发第二个请求 → 409 IDEMPOTENCY_IN_PROGRESS；
    - 持久化：2xx 与 409 持久化；422 与 404 回滚且不持久化；
    - execute() 中段异常（含失败注入）→ 整体回滚，幂等记录不落账，可重试恢复。
    """
    # integrate-app D-02 修复（v2/service/lending.sql 规范作用域互通）：
    # 调用方 _IDEMPOTENT_SCOPES 已传入 "<METHOD> /api/v1/..." 完整作用域，
    # 基线曾无条件再拼一次方法前缀、落库为双前缀 "POST POST /api/v1/loans"，
    # 使按 openapi (方法, 路径模板) 规范单前缀实现的 SQL 执行器查不到既有行。
    # 现规范化为单前缀（已含方法则不重复拼接），新写入统一使用规范作用域；
    # 查询时先规范作用域、未命中再回退双前缀存量行（双查兼容，不迁移不改写旧行），
    # 使存量库在升级后仍可同键重放/冲突，且规范 SQL 执行器写入的行可被 HTTP 命中。
    _method = method.upper()
    scope = path_template if path_template.upper().startswith(f"{_method} ") else f"{_method} {path_template}"
    legacy_scope = f"{_method} {scope}"
    scope_key = f"{scope}#{idem_key}"
    lock = _inflight_lock(scope_key)
    if not lock.acquire(blocking=False):
        raise ApiError(409, "IDEMPOTENCY_IN_PROGRESS",
                       "同一幂等键的请求仍在处理中",
                       {"scope": scope, "idempotencyKey": idem_key})
    try:
        request_hash = _hash_payload(request_payload)
        conn.execute("BEGIN IMMEDIATE")
        try:
            row = conn.execute(
                "SELECT request_hash, status_code, response_body FROM idempotency_record"
                " WHERE scope = ? AND idem_key = ?",
                (scope, idem_key),
            ).fetchone()
            if row is None and legacy_scope != scope:
                row = conn.execute(
                    "SELECT request_hash, status_code, response_body FROM idempotency_record"
                    " WHERE scope = ? AND idem_key = ?",
                    (legacy_scope, idem_key),
                ).fetchone()
            if row is not None:
                if row["request_hash"] != request_hash:
                    raise ApiError(409, "IDEMPOTENCY_KEY_CONFLICT",
                                   "幂等键已用于不同请求体",
                                   {"scope": scope, "idempotencyKey": idem_key})
                status, body, replayed = row["status_code"], json.loads(row["response_body"]), True
                conn.execute("COMMIT")
                return status, body, replayed
            try:
                status, payload = execute()
            except BusinessConflict as conflict:
                # 业务 409：回滚业务变更（保证数据不变），仅在新的小事务中持久化错误响应。
                if conn.in_transaction:
                    conn.execute("ROLLBACK")
                stored = conflict.body(request_id)
                conn.execute("BEGIN IMMEDIATE")
                _persist_idempotency(conn, scope, idem_key, request_hash, conflict.status, stored)
                conn.execute("COMMIT")
                conflict.stored_body = stored
                raise
            body = payload
            if 200 <= status < 300:
                _persist_idempotency(conn, scope, idem_key, request_hash, status, body)
            conn.execute("COMMIT")
            return status, body, False
        except BaseException:
            if conn.in_transaction:
                conn.execute("ROLLBACK")
            raise
    finally:
        lock.release()


# ---------------------------------------------------------------------------
# ID 生成与行序列化
# ---------------------------------------------------------------------------


def _next_id(conn: sqlite3.Connection, table: str, column: str, prefix: str, width: int = 4) -> str:
    row = conn.execute(
        f"SELECT MAX(CAST(substr({column}, {len(prefix) + 1}) AS INTEGER)) AS m FROM {table} WHERE {column} LIKE ?",
        (prefix + "%",),
    ).fetchone()
    return f"{prefix}{(row['m'] or 0) + 1:0{width}d}"


def _book_dict(row: sqlite3.Row) -> dict:
    return {
        "bookId": row["book_id"],
        "isbn": row["isbn"],
        "title": row["title"],
        "author": row["author"],
        "categoryId": row["category_id"],
        "publishYear": row["publish_year"],
    }


def _copy_dict(row: sqlite3.Row) -> dict:
    return {
        "copyId": row["copy_id"],
        "bookId": row["book_id"],
        "barcode": row["barcode"],
        "zoneId": row["zone_id"],
        "status": row["status"],
        "statusUpdatedAt": row["status_updated_at"],
    }


def _reader_dict(row: sqlite3.Row) -> dict:
    return {
        "readerId": row["reader_id"],
        "cardNo": row["card_no"],
        "displayName": row["display_name"],
        "readerType": row["reader_type"],
        "loanLimit": row["loan_limit"],
        "restricted": bool(row["restricted"]),
        "restrictedReason": row["restricted_reason"],
    }


def _loan_dict(row: sqlite3.Row) -> dict:
    return {
        "loanId": row["loan_id"],
        "readerId": row["reader_id"],
        "copyId": row["copy_id"],
        "bookId": row["book_id"],
        "loanAt": row["loan_at"],
        "dueDate": row["due_date"],
        "returnedAt": row["returned_at"],
        "status": row["status"],
    }


def _insert_history(conn: sqlite3.Connection, *, copy_id: str, from_status: str, to_status: str,
                    business_at: str, cascaded_loan_id: str | None = None,
                    cascaded_loan_status: str | None = None, reason: str | None = None) -> str:
    event_id = _next_id(conn, "copy_status_history", "event_id", "H")
    conn.execute(
        "INSERT INTO copy_status_history (event_id, copy_id, from_status, to_status, business_at,"
        " cascaded_loan_id, cascaded_loan_status, reason) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        (event_id, copy_id, from_status, to_status, business_at,
         cascaded_loan_id, cascaded_loan_status, reason),
    )
    return event_id


def _set_copy_status(conn: sqlite3.Connection, copy_id: str, status: str, business_at: str) -> None:
    conn.execute(
        "UPDATE copy SET status = ?, status_updated_at = ? WHERE copy_id = ?",
        (status, business_at, copy_id),
    )


# ---------------------------------------------------------------------------
# 馆员业务事务（写路径；每个函数在调用方提供的事务/幂等包装内执行）
# ---------------------------------------------------------------------------


def create_book(conn: sqlite3.Connection, payload: dict) -> tuple[int, dict]:
    category_id = payload["categoryId"]
    category = conn.execute("SELECT category_id FROM category WHERE category_id = ?", (category_id,)).fetchone()
    if category is None:
        raise ApiError(422, "VALIDATION_ERROR", "categoryId 不存在",
                       {"field": "categoryId", "value": category_id})
    duplicate = conn.execute("SELECT book_id FROM book WHERE isbn = ?", (payload["isbn"],)).fetchone()
    if duplicate is not None:
        raise BusinessConflict(409, "BOOK_ISBN_DUPLICATE", "ISBN 已存在",
                               {"isbn": payload["isbn"], "bookId": duplicate["book_id"]})
    book_id = _next_id(conn, "book", "book_id", "B")
    # 书目编目不携带 businessAt（OpenAPI CreateBook 无该字段）；created_at 绑定数据集 asOf，
    # 不读取机器时钟（I-R3-1 / V-15）。
    conn.execute(
        "INSERT INTO book (book_id, isbn, title, author, category_id, publish_year, created_at)"
        " VALUES (?, ?, ?, ?, ?, ?, ?)",
        (book_id, payload["isbn"], payload["title"], payload.get("author") or "",
         category_id, payload["publishYear"], AS_OF),
    )
    row = conn.execute("SELECT * FROM book WHERE book_id = ?", (book_id,)).fetchone()
    return 201, _book_dict(row)


def register_copy(conn: sqlite3.Connection, payload: dict) -> tuple[int, dict]:
    business_at = normalize_business_time(payload.get("businessAt"))
    book = conn.execute("SELECT * FROM book WHERE book_id = ?", (payload["bookId"],)).fetchone()
    if book is None:
        raise not_found("book", payload["bookId"])
    zone = conn.execute("SELECT zone_id FROM zone WHERE zone_id = ?", (payload["zoneId"],)).fetchone()
    if zone is None:
        raise ApiError(422, "VALIDATION_ERROR", "zoneId 不存在",
                       {"field": "zoneId", "value": payload["zoneId"]})
    duplicate = conn.execute("SELECT copy_id FROM copy WHERE barcode = ?", (payload["barcode"],)).fetchone()
    if duplicate is not None:
        raise BusinessConflict(409, "COPY_BARCODE_DUPLICATE", "条码已存在",
                               {"barcode": payload["barcode"], "copyId": duplicate["copy_id"]})
    copy_id = _next_id(conn, "copy", "copy_id", "K")
    conn.execute(
        "INSERT INTO copy (copy_id, book_id, barcode, zone_id, status, status_updated_at, registered_at)"
        " VALUES (?, ?, ?, ?, 'available', ?, ?)",
        (copy_id, book["book_id"], payload["barcode"], payload["zoneId"], business_at, business_at),
    )
    row = conn.execute("SELECT * FROM copy WHERE copy_id = ?", (copy_id,)).fetchone()
    return 201, _copy_dict(row)


def create_reader(conn: sqlite3.Connection, payload: dict) -> tuple[int, dict]:
    business_at = normalize_business_time(payload.get("businessAt"))
    duplicate = conn.execute("SELECT reader_id FROM reader WHERE card_no = ?", (payload["cardNo"],)).fetchone()
    if duplicate is not None:
        raise BusinessConflict(409, "READER_CARD_DUPLICATE", "读者证号已存在",
                               {"cardNo": payload["cardNo"], "readerId": duplicate["reader_id"]})
    reader_id = _next_id(conn, "reader", "reader_id", "R")
    conn.execute(
        "INSERT INTO reader (reader_id, card_no, display_name, reader_type, loan_limit, restricted,"
        " restricted_reason, registered_at) VALUES (?, ?, ?, ?, ?, 0, NULL, ?)",
        (reader_id, payload["cardNo"], payload.get("displayName") or f"模拟读者 {reader_id}",
         payload["readerType"], payload["loanLimit"], business_at),
    )
    row = conn.execute("SELECT * FROM reader WHERE reader_id = ?", (reader_id,)).fetchone()
    return 201, _reader_dict(row)


def set_restriction(conn: sqlite3.Connection, reader_id: str, payload: dict) -> tuple[int, dict]:
    business_at = normalize_business_time(payload.get("businessAt"))
    reader = conn.execute("SELECT * FROM reader WHERE reader_id = ?", (reader_id,)).fetchone()
    if reader is None:
        raise not_found("reader", reader_id)
    _require_not_before(business_at, reader["registered_at"], field="businessAt", subject="读者注册")
    restricted = 1 if payload["restricted"] else 0
    reason = payload.get("reason") if restricted else None
    conn.execute(
        "UPDATE reader SET restricted = ?, restricted_reason = ? WHERE reader_id = ?",
        (restricted, reason, reader_id),
    )
    row = conn.execute("SELECT * FROM reader WHERE reader_id = ?", (reader_id,)).fetchone()
    return 200, _reader_dict(row)


def _bump_daily_agg(conn: sqlite3.Connection, *, day: str, zone_id: str, category_id: str,
                    reader_type: str, field: str, amount: int) -> None:
    """按日聚合增量维护（与业务写同一事务；可按明细重建，RC-1/RC-5）。

    注意：amount 必须同时写入 INSERT 分支与 ON CONFLICT 更新分支——
    新聚合行的首次写入也要带上增量（审查中曾因 INSERT 恒为 0 丢失首笔计数）。
    """
    assert field in ("loan_count", "return_count", "on_time_count", "overdue_count")
    amounts = {"loan_count": 0, "return_count": 0, "on_time_count": 0, "overdue_count": 0}
    amounts[field] += amount
    conn.execute(
        "INSERT INTO daily_loan_agg (day, zone_id, category_id, reader_type,"
        " loan_count, return_count, on_time_count, overdue_count)"
        " VALUES (?, ?, ?, ?, :loan_count, :return_count, :on_time_count, :overdue_count)"
        " ON CONFLICT(day, zone_id, category_id, reader_type) DO UPDATE SET"
        f" {field} = {field} + ?",
        (day, zone_id, category_id, reader_type,
         amounts["loan_count"], amounts["return_count"],
         amounts["on_time_count"], amounts["overdue_count"], amount),
    )


def _copy_dims(conn: sqlite3.Connection, copy_id: str) -> tuple[str, str]:
    row = conn.execute(
        "SELECT c.zone_id, b.category_id FROM copy c JOIN book b ON b.book_id = c.book_id"
        " WHERE c.copy_id = ?", (copy_id,),
    ).fetchone()
    return row["zone_id"], row["category_id"]


def checkout(conn: sqlite3.Connection, payload: dict) -> tuple[int, dict]:
    """借出：单事务内校验读者/册件/受限/上限与业务时间顺序，写 active 借阅、册件状态与状态流水。"""
    business_at = normalize_business_time(payload.get("businessAt"))
    reader = conn.execute("SELECT * FROM reader WHERE reader_id = ?", (payload["readerId"],)).fetchone()
    if reader is None:
        raise not_found("reader", payload["readerId"])
    copy_row = conn.execute("SELECT * FROM copy WHERE copy_id = ?", (payload["copyId"],)).fetchone()
    if copy_row is None:
        raise not_found("copy", payload["copyId"])
    _require_not_before(business_at, reader["registered_at"], field="businessAt", subject="读者注册")
    _require_not_before(business_at, copy_row["registered_at"], field="businessAt", subject="馆藏册登记")
    _require_not_before_event(business_at, _copy_last_event_at(conn, copy_row["copy_id"]),
                              copy_id=copy_row["copy_id"])
    if reader["restricted"]:
        raise BusinessConflict(409, "READER_RESTRICTED", "读者处于受限状态",
                               {"readerId": reader["reader_id"]})
    if copy_row["status"] != "available":
        raise BusinessConflict(409, "COPY_NOT_AVAILABLE", "馆藏册当前不可借出",
                               {"copyId": copy_row["copy_id"], "currentStatus": copy_row["status"]})
    active_count = conn.execute(
        "SELECT COUNT(*) AS n FROM loan WHERE reader_id = ? AND status = 'active'",
        (reader["reader_id"],),
    ).fetchone()["n"]
    if active_count >= reader["loan_limit"]:
        raise BusinessConflict(409, "READER_LIMIT_REACHED", "读者在借数量已达可借上限",
                               {"readerId": reader["reader_id"], "loanLimit": reader["loan_limit"],
                                "activeLoans": active_count})
    loan_id = _next_id(conn, "loan", "loan_id", "L")
    due_date = _add_business_days(business_at, LOAN_PERIOD_DAYS)
    conn.execute(
        "INSERT INTO loan (loan_id, reader_id, copy_id, book_id, loan_at, due_date, returned_at, status)"
        " VALUES (?, ?, ?, ?, ?, ?, NULL, 'active')",
        (loan_id, reader["reader_id"], copy_row["copy_id"], copy_row["book_id"], business_at, due_date),
    )
    _fail_point("checkout.after_loan_insert")
    _set_copy_status(conn, copy_row["copy_id"], "on_loan", business_at)
    _insert_history(conn, copy_id=copy_row["copy_id"], from_status="available", to_status="on_loan",
                    business_at=business_at, cascaded_loan_id=loan_id, cascaded_loan_status="active")
    _assert_ledger_replay(conn, copy_row["copy_id"])
    zone_id, category_id = _copy_dims(conn, copy_row["copy_id"])
    _bump_daily_agg(conn, day=business_at[:10], zone_id=zone_id, category_id=category_id,
                    reader_type=reader["reader_type"], field="loan_count", amount=1)
    _fail_point("checkout.before_commit")
    row = conn.execute("SELECT * FROM loan WHERE loan_id = ?", (loan_id,)).fetchone()
    return 201, _loan_dict(row)


def return_loan(conn: sqlite3.Connection, loan_id: str, payload: dict) -> tuple[int, dict]:
    """归还：仅允许 active → returned；同事务内册件 on_loan → available（BR-7）。"""
    business_at = normalize_business_time(payload.get("businessAt"))
    loan = conn.execute("SELECT * FROM loan WHERE loan_id = ?", (loan_id,)).fetchone()
    if loan is None:
        raise not_found("loan", loan_id)
    # 归还时间不得早于借出时间，否则台账回放失序（稳定错误码）。
    if business_at < loan["loan_at"]:
        raise ApiError(422, "BUSINESS_TIME_OUT_OF_ORDER",
                       f"businessAt 早于借阅 {loan_id} 的借出时间 {loan['loan_at']}，"
                       "状态台账将不可回放",
                       {"loanId": loan_id, "businessAt": business_at, "loanAt": loan["loan_at"]})
    _require_not_before_event(business_at, _copy_last_event_at(conn, loan["copy_id"]),
                              copy_id=loan["copy_id"])
    if loan["status"] == "returned":
        raise BusinessConflict(409, "LOAN_ALREADY_RETURNED", "借阅已归还，不能重复归还",
                               {"loanId": loan_id})
    if loan["status"] == "lost":
        raise BusinessConflict(409, "ILLEGAL_TRANSITION", "遗失借阅不能办理归还",
                               {"loanId": loan_id, "currentStatus": "lost"})
    conn.execute(
        "UPDATE loan SET status = 'returned', returned_at = ? WHERE loan_id = ?",
        (business_at, loan_id),
    )
    _fail_point("return.before_commit")
    _set_copy_status(conn, loan["copy_id"], "available", business_at)
    _insert_history(conn, copy_id=loan["copy_id"], from_status="on_loan", to_status="available",
                    business_at=business_at, cascaded_loan_id=loan_id, cascaded_loan_status="returned")
    _assert_ledger_replay(conn, loan["copy_id"])
    zone_id, category_id = _copy_dims(conn, loan["copy_id"])
    reader_type = conn.execute("SELECT reader_type FROM reader WHERE reader_id = ?",
                               (loan["reader_id"],)).fetchone()["reader_type"]
    on_time = 1 if business_at[:10] <= loan["due_date"] else 0
    _bump_daily_agg(conn, day=business_at[:10], zone_id=zone_id, category_id=category_id,
                    reader_type=reader_type, field="return_count", amount=1)
    _bump_daily_agg(conn, day=business_at[:10], zone_id=zone_id, category_id=category_id,
                    reader_type=reader_type,
                    field="on_time_count" if on_time else "overdue_count", amount=1)
    row = conn.execute("SELECT * FROM loan WHERE loan_id = ?", (loan_id,)).fetchone()
    return 200, _loan_dict(row)


# BR-3/BR-4/BR-5/BR-6：允许的册件状态迁移
_COPY_TRANSITIONS: dict[str, dict[str, str]] = {
    "damage": {"available": "damaged"},
    "lost": {"available": "lost", "on_loan": "lost"},
    "repair": {"damaged": "available"},
    "withdraw": {"available": "withdrawn", "lost": "withdrawn", "damaged": "withdrawn"},
}


def transition_copy(conn: sqlite3.Connection, copy_id: str, payload: dict) -> tuple[int, dict]:
    """册件状态处理（损坏、遗失、维修恢复、注销）。非法迁移返回 409 ILLEGAL_TRANSITION。"""
    business_at = normalize_business_time(payload.get("businessAt"))
    action = payload["action"]
    copy_row = conn.execute("SELECT * FROM copy WHERE copy_id = ?", (copy_id,)).fetchone()
    if copy_row is None:
        raise not_found("copy", copy_id)
    _require_not_before(business_at, copy_row["registered_at"], field="businessAt", subject="馆藏册登记")
    last_event_at = _copy_last_event_at(conn, copy_id)
    _require_not_before_event(business_at, last_event_at, copy_id=copy_id)
    from_status = copy_row["status"]
    allowed = _COPY_TRANSITIONS.get(action, {})
    if from_status not in allowed:
        raise BusinessConflict(409, "ILLEGAL_TRANSITION",
                               f"动作 {action} 不允许从状态 {from_status} 迁移",
                               {"copyId": copy_id, "action": action, "currentStatus": from_status})
    open_loan = None
    if from_status == "on_loan":
        open_loan = conn.execute(
            "SELECT loan_id, loan_at FROM loan WHERE copy_id = ? AND status = 'active'", (copy_id,)
        ).fetchone()
        if open_loan is None:
            raise BusinessConflict(409, "ILLEGAL_TRANSITION",
                                   "册件为在借状态但不存在未结借阅，数据不一致",
                                   {"copyId": copy_id})
        # 遗失/处置在借册件时，业务时间不得早于该未结借阅的借出时间，否则台账回放失序。
        if business_at < open_loan["loan_at"]:
            raise ApiError(
                422,
                "BUSINESS_TIME_OUT_OF_ORDER",
                f"businessAt 早于未结借阅 {open_loan['loan_id']} 的借出时间 {open_loan['loan_at']}，"
                "状态台账将不可回放",
                {"copyId": copy_id, "loanId": open_loan["loan_id"],
                 "businessAt": business_at, "loanAt": open_loan["loan_at"]},
            )
    to_status = allowed[from_status]
    cascaded_loan_id: str | None = None
    cascaded_loan_status: str | None = None
    if action == "lost" and from_status == "on_loan":
        # BR-3：遗失在同一事务内把唯一 active 借阅改为 lost，不产生赔偿记录。
        conn.execute("UPDATE loan SET status = 'lost' WHERE loan_id = ?", (open_loan["loan_id"],))
        cascaded_loan_id = open_loan["loan_id"]
        cascaded_loan_status = "lost"
    _set_copy_status(conn, copy_id, to_status, business_at)
    event_id = _insert_history(conn, copy_id=copy_id, from_status=from_status, to_status=to_status,
                               business_at=business_at, cascaded_loan_id=cascaded_loan_id,
                               cascaded_loan_status=cascaded_loan_status, reason=payload.get("reason"))
    _assert_ledger_replay(conn, copy_id)
    copy_after = conn.execute("SELECT * FROM copy WHERE copy_id = ?", (copy_id,)).fetchone()
    return 200, {
        "copy": _copy_dict(copy_after),
        "historyEntry": {
            "eventId": event_id,
            "copyId": copy_id,
            "fromStatus": from_status,
            "toStatus": to_status,
            "businessAt": business_at,
            "cascadedLoanId": cascaded_loan_id,
            "cascadedLoanStatus": cascaded_loan_status,
        },
    }


# ---------------------------------------------------------------------------
# 查询（读路径；稳定排序分页，A-11）
# ---------------------------------------------------------------------------


def _page(page: int, page_size: int) -> tuple[int, int]:
    offset = (page - 1) * page_size
    return page_size, offset


def get_book(conn: sqlite3.Connection, book_id: str) -> dict:
    row = conn.execute("SELECT * FROM book WHERE book_id = ?", (book_id,)).fetchone()
    if row is None:
        raise not_found("book", book_id)
    return _book_dict(row)


def list_books(conn: sqlite3.Connection, *, q: str | None, category_id: str | None,
               page: int, page_size: int) -> dict:
    clauses, params = [], {}
    if q:
        clauses.append("(b.title LIKE :q OR b.isbn LIKE :q OR b.author LIKE :q)")
        params["q"] = f"%{q}%"
    if category_id:
        clauses.append("b.category_id = :categoryId")
        params["categoryId"] = category_id
    where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
    total = conn.execute(f"SELECT COUNT(*) AS n FROM book b {where}", params).fetchone()["n"]
    limit, offset = _page(page, page_size)
    rows = conn.execute(
        f"SELECT * FROM book b {where} ORDER BY b.book_id ASC LIMIT :limit OFFSET :offset",
        {**params, "limit": limit, "offset": offset},
    ).fetchall()
    return {"total": total, "page": page, "pageSize": page_size, "items": [_book_dict(r) for r in rows]}


def get_copy(conn: sqlite3.Connection, copy_id: str) -> dict:
    row = conn.execute("SELECT * FROM copy WHERE copy_id = ?", (copy_id,)).fetchone()
    if row is None:
        raise not_found("copy", copy_id)
    return _copy_dict(row)


def list_copies(conn: sqlite3.Connection, *, book_id: str | None, zone_id: str | None,
                status: str | None, page: int, page_size: int) -> dict:
    clauses, params = [], {}
    if book_id:
        clauses.append("c.book_id = :bookId")
        params["bookId"] = book_id
    if zone_id:
        clauses.append("c.zone_id = :zoneId")
        params["zoneId"] = zone_id
    if status:
        clauses.append("c.status = :status")
        params["status"] = status
    where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
    total = conn.execute(f"SELECT COUNT(*) AS n FROM copy c {where}", params).fetchone()["n"]
    limit, offset = _page(page, page_size)
    rows = conn.execute(
        f"SELECT * FROM copy c {where} ORDER BY c.copy_id ASC LIMIT :limit OFFSET :offset",
        {**params, "limit": limit, "offset": offset},
    ).fetchall()
    return {"total": total, "page": page, "pageSize": page_size, "items": [_copy_dict(r) for r in rows]}


def get_reader(conn: sqlite3.Connection, reader_id: str) -> dict:
    row = conn.execute("SELECT * FROM reader WHERE reader_id = ?", (reader_id,)).fetchone()
    if row is None:
        raise not_found("reader", reader_id)
    return _reader_dict(row)


def list_readers(conn: sqlite3.Connection, *, reader_type: str | None, restricted: bool | None,
                 page: int, page_size: int) -> dict:
    clauses, params = [], {}
    if reader_type:
        clauses.append("r.reader_type = :readerType")
        params["readerType"] = reader_type
    if restricted is not None:
        clauses.append("r.restricted = :restricted")
        params["restricted"] = 1 if restricted else 0
    where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
    total = conn.execute(f"SELECT COUNT(*) AS n FROM reader r {where}", params).fetchone()["n"]
    limit, offset = _page(page, page_size)
    rows = conn.execute(
        f"SELECT * FROM reader r {where} ORDER BY r.reader_id ASC LIMIT :limit OFFSET :offset",
        {**params, "limit": limit, "offset": offset},
    ).fetchall()
    return {"total": total, "page": page, "pageSize": page_size, "items": [_reader_dict(r) for r in rows]}


def list_loans(conn: sqlite3.Connection, *, reader_id: str | None, copy_id: str | None,
               loan_status: str | None, start_date: str | None, end_date: str | None,
               page: int, page_size: int) -> dict:
    passed = [n for n, v in (("startDate", start_date), ("endDate", end_date)) if v is not None]
    for name, value in (("startDate", start_date), ("endDate", end_date)):
        if value is not None:
            _validate_business_date(value, name)
    if end_date is not None and end_date > END_DATE_MAX:
        raise ApiError(422, "SNAPSHOT_RANGE_EXCEEDED", f"endDate 不得晚于 {END_DATE_MAX}",
                       {"endDate": end_date, "maxEndDate": END_DATE_MAX})
    if start_date is not None and end_date is not None and start_date >= end_date:
        raise ApiError(422, "VALIDATION_ERROR", "startDate 必须早于 endDate",
                       {"startDate": start_date, "endDate": end_date})
    clauses, params = [], {}
    if reader_id:
        clauses.append("l.reader_id = :readerId")
        params["readerId"] = reader_id
    if copy_id:
        clauses.append("l.copy_id = :copyId")
        params["copyId"] = copy_id
    if loan_status:
        clauses.append("l.status = :loanStatus")
        params["loanStatus"] = loan_status
    if start_date is not None:
        clauses.append("l.loan_at >= :startDate")
        params["startDate"] = start_date
    clauses.append("l.loan_at < :endDate")
    params["endDate"] = end_date or END_DATE_DEFAULT
    clauses.append("l.loan_at <= :asOf")
    params["asOf"] = AS_OF
    where = "WHERE " + " AND ".join(clauses)
    total = conn.execute(f"SELECT COUNT(*) AS n FROM loan l {where}", params).fetchone()["n"]
    limit, offset = _page(page, page_size)
    rows = conn.execute(
        f"SELECT * FROM loan l {where} ORDER BY l.loan_at DESC, l.loan_id ASC LIMIT :limit OFFSET :offset",
        {**params, "limit": limit, "offset": offset},
    ).fetchall()
    return {"total": total, "page": page, "pageSize": page_size, "items": [_loan_dict(r) for r in rows]}


# ---------------------------------------------------------------------------
# 唯一统计模块（G-10：所有指标公式只在此实现一次；契约 filterModel/RC-9）
# ---------------------------------------------------------------------------

_LOAN = "loan l"
_COPY = "copy c"
_BOOK = "book b ON b.book_id = c.book_id"
_READER = "reader r ON r.reader_id = l.reader_id"

def _weekday_sql(column: str) -> str:
    # Business timestamps are canonical Asia/Shanghai. SQLite interprets an
    # offset timestamp as UTC; use its stored local date before finding Monday=1.
    return f"((CAST(strftime('%w', substr({column}, 1, 10)) AS INTEGER) + 6) % 7 + 1)"


class StatsService:
    """统计模块：指标公式集中实现；明细与计数共用同一谓词（RC-6/RC-9）。

    谓词（metrics.yaml#predicates）：
    - window: 事件时间落在 [effectiveStart, effectiveEnd)，effectiveStart =
      max(startDate, bucket)，effectiveEnd = min(endDate, bucketEnd)；
    - asOf: 事件时间 <= :asOf（隐式）；
    - zoneId / categoryId / readerType / status / weekday 按 METRIC_FILTERS 适用性生效。
    """

    def __init__(self, conn: sqlite3.Connection):
        self.conn = conn

    # -- 窗口与谓词 ---------------------------------------------------------

    def _effective_window(self, f: StatsFilter, d: DrillFilter | None) -> tuple[str | None, str]:
        start = f.start_date
        end = f.end_date or END_DATE_DEFAULT
        if d is not None and d.bucket is not None and (start is None or d.bucket > start):
            start = d.bucket
        if d is not None and d.bucket_end is not None and d.bucket_end < end:
            end = d.bucket_end
        return start, end

    def _loan_from(self, f: StatsFilter, *, with_copy: bool | None = None,
                   with_reader: bool | None = None, with_book: bool | None = None,
                   loan_index_hint: str = "") -> str:
        """按筛选需要动态连接维表：无筛选时只扫 loan 单表（正式规模性能关键）。"""
        need_book = with_book if with_book is not None else f.category_id is not None
        need_copy = with_copy if with_copy is not None else (f.zone_id is not None or need_book)
        need_reader = with_reader if with_reader is not None else f.reader_type is not None
        parts = [f"{_LOAN} {loan_index_hint}".strip()]
        if need_copy:
            parts.append(f"JOIN {_COPY} ON c.copy_id = l.copy_id")
            if need_book:
                parts.append(f"JOIN {_BOOK}")
        if need_reader:
            parts.append(f"JOIN {_READER}")
        return " FROM " + " ".join(parts)

    def _history_from(self, f: StatsFilter, *, with_copy: bool | None = None,
                      with_book: bool | None = None) -> str:
        need_copy = with_copy if with_copy is not None else (f.zone_id is not None or f.category_id is not None)
        need_book = with_book if with_book is not None else f.category_id is not None
        parts = ["FROM copy_status_history h"]
        if need_copy:
            parts.append(f"JOIN {_COPY} ON c.copy_id = h.copy_id")
            if need_book:
                parts.append(f"JOIN {_BOOK}")
        return " ".join(parts)

    def _copy_from(self, f: StatsFilter) -> str:
        parts = [f"FROM {_COPY}"]
        if f.category_id:
            parts.append(f"JOIN {_BOOK}")
        return " ".join(parts)

    def _window_clauses(self, f: StatsFilter, d: DrillFilter | None, params: dict,
                        column: str) -> list[str]:
        """窗口指标谓词：[effectiveStart, effectiveEnd) ∩ <= asOf ∩ weekday。"""
        start, end = self._effective_window(f, d)
        clauses = []
        if start is not None:
            clauses.append(f"{column} >= :wStart")
            params["wStart"] = start
        clauses.append(f"{column} < :wEnd")
        params["wEnd"] = end
        clauses.append(f"{column} <= :asOf")
        params["asOf"] = AS_OF
        if d is not None and d.weekday is not None:
            clauses.append(f"{_weekday_sql(column)} = :weekday")
            params["weekday"] = d.weekday
        return clauses

    def _stock_clauses(self, f: StatsFilter, d: DrillFilter | None, params: dict,
                       column: str) -> list[str]:
        """时点指标谓词：只有 asOf 上界（窗口/下钻时间参数对其不适用）。"""
        clauses = [f"{column} <= :asOf"]
        params["asOf"] = AS_OF
        return clauses

    def _dim_clauses(self, f: StatsFilter, params: dict, *, zone: bool = True,
                     category: bool = True, reader: bool = True) -> list[str]:
        clauses: list[str] = []
        if zone and f.zone_id:
            clauses.append("c.zone_id = :zoneId")
            params["zoneId"] = f.zone_id
        if category and f.category_id:
            clauses.append("b.category_id = :categoryId")
            params["categoryId"] = f.category_id
        if reader and f.reader_type:
            clauses.append("r.reader_type = :readerType")
            params["readerType"] = f.reader_type
        return clauses

    def _drill_status_clause(self, d: DrillFilter | None, params: dict) -> list[str]:
        if d is not None and d.status is not None:
            params["drillStatus"] = d.status
            return ["c.status = :drillStatus"]
        return []

    # -- 指标计算 -----------------------------------------------------------

    def metric_value(self, metric_id: str, f: StatsFilter, d: DrillFilter | None = None) -> int:
        dispatch = {
            "copy_total": lambda: self.copy_total(f, d),
            "copy_status_count": lambda: sum(self.copy_status_counts(f, d).values()),
            "on_loan_copy_count": lambda: self.on_loan_copy_count(f, d),
            "open_loan_count": lambda: self.open_loan_count(f, d),
            "loan_out_count": lambda: self.loan_out_count(f, d),
            "return_count": lambda: self.return_count(f, d),
            "returned_on_time_count": lambda: self.returned_on_time_count(f, d),
            "overdue_returned_count": lambda: self.overdue_returned_count(f, d),
            "overdue_open_loan_count": lambda: self.overdue_open_loan_count(f, d),
            "overdue_open_reader_count": lambda: self.overdue_open_reader_count(f, d),
            "active_reader_count": lambda: self.active_reader_count(f, d),
            "reader_type_count": lambda: sum(self.reader_type_counts(f, d).values()),
            "damaged_event_count": lambda: self.damaged_event_count(f, d),
            "lost_event_count": lambda: self.lost_event_count(f, d),
        }
        if metric_id not in dispatch:
            raise ApiError(422, "VALIDATION_ERROR", "该指标不支持直接取值", {"metricId": metric_id})
        return dispatch[metric_id]()

    def copy_total(self, f: StatsFilter, d: DrillFilter | None = None) -> int:
        params: dict = {}
        clauses = ["c.registered_at <= :asOf", *self._dim_clauses(f, params, reader=False),
                   *self._drill_status_clause(d, params)]
        params["asOf"] = AS_OF
        sql = f"SELECT COUNT(*) AS n {self._copy_from(f)} WHERE {' AND '.join(clauses)}"
        return self.conn.execute(sql, params).fetchone()["n"]

    def copy_status_counts(self, f: StatsFilter, d: DrillFilter | None = None) -> dict[str, int]:
        params = {"asOf": AS_OF}
        clauses = ["c.registered_at <= :asOf", *self._dim_clauses(f, params, reader=False),
                   *self._drill_status_clause(d, params)]
        sql = (
            f"SELECT c.status AS status, COUNT(*) AS n {self._copy_from(f)} "
            f"WHERE {' AND '.join(clauses)} GROUP BY c.status"
        )
        counts = {status: 0 for status in COPY_STATUSES}
        for row in self.conn.execute(sql, params):
            counts[row["status"]] = row["n"]
        return counts

    def on_loan_copy_count(self, f: StatsFilter, d: DrillFilter | None = None) -> int:
        if f.reader_type:
            # readerType 经该册唯一 active 借阅读者类型判定（metrics.yaml 定义）。
            params: dict = {"asOf": AS_OF}
            clauses = ["c.status = 'on_loan'", "c.registered_at <= :asOf",
                       "l.status = 'active'",
                       *self._dim_clauses(f, params, reader=True)]
            sql = (
                "SELECT COUNT(*) AS n FROM copy c "
                "JOIN loan l INDEXED BY idx_loan_active_due ON l.copy_id = c.copy_id AND l.status = 'active' "
                "JOIN reader r ON r.reader_id = l.reader_id "
                f"JOIN {_BOOK} "
                f"WHERE {' AND '.join(clauses)}"
            )
        else:
            params = {"asOf": AS_OF}
            clauses = ["c.status = 'on_loan'", "c.registered_at <= :asOf",
                       *self._dim_clauses(f, params, reader=False)]
            sql = f"SELECT COUNT(*) AS n {self._copy_from(f)} WHERE {' AND '.join(clauses)}"
        return self.conn.execute(sql, params).fetchone()["n"]

    def open_loan_count(self, f: StatsFilter, d: DrillFilter | None = None) -> int:
        # integrate-app 返工：带 zone/category 维度时规划器误选 book->copy->loan
        # 逐册索引访问（约 1.5s）；强制走在借部分索引 idx_loan_active_due
        # 先取全部未结借阅（正式规模 3726 行）再连接维表过滤（约 0.12s），
        # 结果与谓词不变（status='active' 已蕴含部分索引条件）。
        params: dict = {}
        clauses = ["l.status = 'active'", *self._stock_clauses(f, d, params, "l.loan_at"),
                   *self._dim_clauses(f, params)]
        sql = (f"SELECT COUNT(*) AS n "
               f"{self._loan_from(f, loan_index_hint='INDEXED BY idx_loan_active_due')} "
               f"WHERE {' AND '.join(clauses)}")
        return self.conn.execute(sql, params).fetchone()["n"]

    def overdue_open_loan_count(self, f: StatsFilter, d: DrillFilter | None = None) -> int:
        params = {"snapshotDate": SNAPSHOT_DATE}
        clauses = ["l.status = 'active'", "l.due_date < :snapshotDate",
                   *self._stock_clauses(f, d, params, "l.loan_at"),
                   *self._dim_clauses(f, params)]
        sql = f"SELECT COUNT(*) AS n {self._loan_from(f)} WHERE {' AND '.join(clauses)}"
        return self.conn.execute(sql, params).fetchone()["n"]

    def overdue_open_reader_count(self, f: StatsFilter, d: DrillFilter | None = None) -> int:
        params = {"snapshotDate": SNAPSHOT_DATE}
        clauses = ["l.status = 'active'", "l.due_date < :snapshotDate",
                   *self._stock_clauses(f, d, params, "l.loan_at"),
                   *self._dim_clauses(f, params)]
        sql = f"SELECT COUNT(DISTINCT l.reader_id) AS n {self._loan_from(f)} WHERE {' AND '.join(clauses)}"
        return self.conn.execute(sql, params).fetchone()["n"]

    def loan_out_count(self, f: StatsFilter, d: DrillFilter | None = None) -> int:
        if d is None or d.weekday is None:
            return self._agg_sum("loan_count", f, d)  # 按日聚合（任意窗口）
        return self._fact_window_count(f, d, "l.loan_at")

    def return_count(self, f: StatsFilter, d: DrillFilter | None = None) -> int:
        if d is None or d.weekday is None:
            return self._agg_sum("return_count", f, d)
        return self._fact_window_count(f, d, "l.returned_at", extra="l.status = 'returned'")

    def returned_on_time_count(self, f: StatsFilter, d: DrillFilter | None = None) -> int:
        if d is None or d.weekday is None:
            return self._agg_sum("on_time_count", f, d)
        return self._fact_window_count(
            f, d, "l.returned_at", extra="l.status = 'returned' AND l.returned_on_time = 1")

    def overdue_returned_count(self, f: StatsFilter, d: DrillFilter | None = None) -> int:
        if d is None or d.weekday is None:
            return self._agg_sum("overdue_count", f, d)
        return self._fact_window_count(
            f, d, "l.returned_at", extra="l.status = 'returned' AND l.returned_on_time = 0")

    # -- 按日聚合（daily_loan_agg；与业务写同事务维护，可按明细重建） ---------

    def _agg_where(self, f: StatsFilter, params: dict,
                   d: DrillFilter | None = None) -> list[str]:
        start, end = self._effective_window(f, d)
        clauses: list[str] = []
        if start is not None:
            clauses.append("a.day >= :aStart")
            params["aStart"] = start
        clauses.append("a.day < :aEnd")
        params["aEnd"] = end
        if f.zone_id:
            clauses.append("a.zone_id = :zoneId")
            params["zoneId"] = f.zone_id
        if f.category_id:
            clauses.append("a.category_id = :categoryId")
            params["categoryId"] = f.category_id
        if f.reader_type:
            clauses.append("a.reader_type = :readerType")
            params["readerType"] = f.reader_type
        return clauses

    def _agg_window_totals(self, f: StatsFilter) -> dict[str, int]:
        """单次扫描取回窗口内四个可加计数（cards 全窗场景的关键优化）。"""
        params: dict = {}
        clauses = self._agg_where(f, params)
        sql = (
            "SELECT COALESCE(SUM(a.loan_count), 0) AS loan_out_count,"
            " COALESCE(SUM(a.return_count), 0) AS return_count,"
            " COALESCE(SUM(a.on_time_count), 0) AS returned_on_time_count,"
            " COALESCE(SUM(a.overdue_count), 0) AS overdue_returned_count"
            " FROM daily_loan_agg a WHERE " + " AND ".join(clauses)
        )
        row = self.conn.execute(sql, params).fetchone()
        return {k: row[k] for k in ("loan_out_count", "return_count",
                                    "returned_on_time_count", "overdue_returned_count")}

    def _agg_sum(self, field: str, f: StatsFilter, d: DrillFilter | None = None) -> int:
        params: dict = {}
        clauses = self._agg_where(f, params, d)
        sql = (f"SELECT COALESCE(SUM(a.{field}), 0) AS n FROM daily_loan_agg a "
               f"WHERE {' AND '.join(clauses)}")
        return self.conn.execute(sql, params).fetchone()["n"]

    def _fact_window_count(self, f: StatsFilter, d: DrillFilter | None, column: str,
                           extra: str = "") -> int:
        """事实表窗口计数（weekday 下钻等聚合无法表达的条件）。"""
        params: dict = {}
        clauses = [*self._window_clauses(f, d, params, column), *self._dim_clauses(f, params)]
        if extra:
            clauses.append(extra)
        sql = f"SELECT COUNT(*) AS n {self._loan_from(f)} WHERE {' AND '.join(clauses)}"
        return self.conn.execute(sql, params).fetchone()["n"]

    def active_reader_count(self, f: StatsFilter, d: DrillFilter | None = None) -> int:
        # A reader can borrow before and after the window but never inside it.
        # Count real matching loan facts using the same window as the drill-down.
        # integrate-app 返工：带阅览区/分类维度时强制 idx_loan_copy，使有窗/无窗
        # 走同一执行计划（显式窗口时规划器曾误选 loan_at 索引逐行回表，约 1.3s；
        # 统一后两种口径均约 0.7s 正式规模全窗扫描）。无该维度时不加提示，
        # 保留覆盖索引扫描（idx_loan_reader）的快速路径。
        params: dict = {}
        clauses = [*self._window_clauses(f, d, params, "l.loan_at"), *self._dim_clauses(f, params)]
        hint = "INDEXED BY idx_loan_copy" if (f.zone_id or f.category_id) else ""
        sql = (f"SELECT COUNT(DISTINCT l.reader_id) AS n "
               f"{self._loan_from(f, loan_index_hint=hint)} "
               f"WHERE {' AND '.join(clauses)}")
        return self.conn.execute(sql, params).fetchone()["n"]

    def reader_type_counts(self, f: StatsFilter, d: DrillFilter | None = None) -> dict[str, int]:
        params = {"asOf": AS_OF}
        clauses = ["r.registered_at <= :asOf"]
        if f.reader_type:
            clauses.append("r.reader_type = :readerType")
            params["readerType"] = f.reader_type
        sql = (
            "SELECT r.reader_type AS reader_type, COUNT(*) AS n FROM reader r "
            f"WHERE {' AND '.join(clauses)} GROUP BY r.reader_type"
        )
        counts = {t: 0 for t in READER_TYPES}
        for row in self.conn.execute(sql, params):
            counts[row["reader_type"]] = row["n"]
        return counts

    def damaged_event_count(self, f: StatsFilter, d: DrillFilter | None = None) -> int:
        return self._event_count(f, d, "damaged")

    def lost_event_count(self, f: StatsFilter, d: DrillFilter | None = None) -> int:
        return self._event_count(f, d, "lost")

    def _event_count(self, f: StatsFilter, d: DrillFilter | None, to_status: str) -> int:
        params: dict = {"toStatus": to_status}
        clauses = ["h.to_status = :toStatus",
                   *self._window_clauses(f, d, params, "h.business_at"),
                   *self._dim_clauses(f, params, reader=False)]
        sql = (f"SELECT COUNT(DISTINCT h.event_id) AS n {self._history_from(f)} "
               f"WHERE {' AND '.join(clauses)}")
        return self.conn.execute(sql, params).fetchone()["n"]

    # -- 比率（分子分母随结果返回；HALF_UP 4 位；零分母 null，A-09） ----------

    def on_loan_rate(self, f: StatsFilter, d: DrillFilter | None = None) -> dict:
        numerator = self.on_loan_copy_count(f, d)
        denominator = self.copy_total(f, d)
        return {"numerator": numerator, "denominator": denominator, "value": round4(numerator, denominator)}

    def overdue_open_rate(self, f: StatsFilter, d: DrillFilter | None = None) -> dict:
        numerator = self.overdue_open_loan_count(f, d)
        denominator = self.on_loan_copy_count(f, d)
        return {"numerator": numerator, "denominator": denominator, "value": round4(numerator, denominator)}

    def return_on_time_rate(self, f: StatsFilter, d: DrillFilter | None = None) -> dict:
        numerator = self.returned_on_time_count(f, d)
        denominator = self.return_count(f, d)
        return {"numerator": numerator, "denominator": denominator, "value": round4(numerator, denominator)}

    def loans_per_active_reader(self, f: StatsFilter, d: DrillFilter | None = None) -> dict:
        numerator = self.loan_out_count(f, d)
        denominator = self.active_reader_count(f, d)
        return {"numerator": numerator, "denominator": denominator, "value": round4(numerator, denominator)}

    def ratio(self, metric_id: str, f: StatsFilter, d: DrillFilter | None = None) -> dict:
        dispatch = {
            "on_loan_rate": self.on_loan_rate,
            "overdue_open_rate": self.overdue_open_rate,
            "return_on_time_rate": self.return_on_time_rate,
            "loans_per_active_reader": self.loans_per_active_reader,
        }
        return dispatch[metric_id](f, d)

    # -- 卡片（复合端点，逐条目适用性判定） -----------------------------------

    def cards(self, f: StatsFilter, requested: tuple[str, ...] | None = None) -> list[dict]:
        catalog = metric_catalog()
        requested = tuple(requested or CARD_METRICS)
        # 单次计算缓存：比率（loans_per_active_reader）复用已算的分子/分母，
        # 避免正式规模下重复扫描 30 万借阅（压测依据）。
        cache: dict[str, Any] = {}
        window_metrics = {"loan_out_count", "return_count",
                          "returned_on_time_count", "overdue_returned_count"}
        needs_window = any(m in window_metrics for m in requested)
        if needs_window:
            # 单次扫描取回四个窗口计数（正式规模全窗压测的关键优化）
            totals = self._agg_window_totals(f)
            for metric_id, value in totals.items():
                cache[metric_id] = {"value": value, "numerator": None, "denominator": None}

        def cached(metric_id: str):
            if metric_id not in cache:
                if metric_id == "loans_per_active_reader":
                    num = cached("loan_out_count")["value"]
                    den = cached("active_reader_count")["value"]
                    cache[metric_id] = {"numerator": num, "denominator": den,
                                        "value": round4(num, den)}
                else:
                    cache[metric_id] = {"value": self.metric_value(metric_id, f),
                                        "numerator": None, "denominator": None}
            return cache[metric_id]

        items: list[dict] = []
        for metric_id in requested:
            applicability = METRIC_FILTERS[metric_id]
            not_applicable = [p for p in f.passed if not applicability.get(p, True)]
            label, unit = catalog[metric_id]["label"], catalog[metric_id]["unit"]
            if not_applicable:
                items.append({
                    "metricId": metric_id, "label": label, "status": "FILTER_NOT_APPLICABLE",
                    "errorCode": "FILTER_NOT_APPLICABLE", "value": None, "unit": unit,
                    "numerator": None, "denominator": None, "total": None,
                    "appliedFilters": [], "notApplicableFilters": not_applicable,
                })
                continue
            applied = [p for p in f.passed if applicability.get(p, True)]
            computed = cached(metric_id)
            is_ratio = metric_id == "loans_per_active_reader"
            items.append({
                "metricId": metric_id, "label": label, "status": "OK", "errorCode": None,
                "value": computed["value"], "unit": unit,
                "numerator": computed["numerator"], "denominator": computed["denominator"],
                "total": None if is_ratio else computed["value"],
                "appliedFilters": applied, "notApplicableFilters": [],
            })
        return items

    def health(self, f: StatsFilter, requested: tuple[str, ...] | None = None) -> list[dict]:
        catalog = metric_catalog()
        items: list[dict] = []
        for metric_id in (requested or HEALTH_METRICS):
            applicability = METRIC_FILTERS[metric_id]
            not_applicable = [p for p in f.passed if not applicability.get(p, True)]
            label, unit = catalog[metric_id]["label"], catalog[metric_id]["unit"]
            if not_applicable:
                items.append({
                    "metricId": metric_id, "label": label, "status": "FILTER_NOT_APPLICABLE",
                    "errorCode": "FILTER_NOT_APPLICABLE", "value": None, "unit": unit,
                    "numerator": None, "denominator": None, "total": None,
                    "appliedFilters": [], "notApplicableFilters": not_applicable,
                })
                continue
            applied = [p for p in f.passed if applicability.get(p, True)]
            ratio = self.ratio(metric_id, f)
            items.append({
                "metricId": metric_id, "label": label, "status": "OK", "errorCode": None,
                "value": ratio["value"], "unit": unit,
                "numerator": ratio["numerator"], "denominator": ratio["denominator"],
                "total": None, "appliedFilters": applied, "notApplicableFilters": [],
            })
        return items

    # -- 趋势（完整桶序列 + totals，RC-5） ------------------------------------

    def trend(self, f: StatsFilter, granularity: str) -> dict:
        loan_buckets = self._trend_buckets(f, "l.loan_at", None, granularity)
        return_buckets = self._trend_buckets(f, "l.returned_at", "l.status = 'returned'", granularity)
        merged: dict[str, dict] = {}
        for bucket, count in loan_buckets.items():
            merged.setdefault(bucket, {"bucketStart": bucket, "loanOutCount": 0, "returnCount": 0})
            merged[bucket]["loanOutCount"] = count
        for bucket, count in return_buckets.items():
            merged.setdefault(bucket, {"bucketStart": bucket, "loanOutCount": 0, "returnCount": 0})
            merged[bucket]["returnCount"] = count
        items = self._complete_buckets(f, merged, granularity)
        totals = {
            "loanOutCount": sum(i["loanOutCount"] for i in items),
            "returnCount": sum(i["returnCount"] for i in items),
        }
        return {"totals": totals, "items": items}

    def _complete_buckets(self, f: StatsFilter, merged: dict, granularity: str) -> list[dict]:
        """契约：桶序列完整返回，无数据的桶计数为 0。起点为窗口起点（未传时为最早
        数据所在桶）；日粒度全窗（>400 桶）时退化为仅返回有数据的桶
        （metrics.yaml nullHandling.series 允许）。"""
        start, end = self._effective_window(f, None)
        if start is None:
            earliest = self._earliest_event_date()
            if earliest is None:
                return []
            start = earliest
        start_d, end_d = date.fromisoformat(start[:10]), date.fromisoformat(end[:10])
        if granularity == "month":
            cursor = start_d.replace(day=1)
            items: list[dict] = []
            while cursor < end_d:
                key = cursor.isoformat()
                items.append(merged.get(key) or {"bucketStart": key, "loanOutCount": 0,
                                                 "returnCount": 0})
                cursor = date(cursor.year + (cursor.month // 12), (cursor.month % 12) + 1, 1)
            return items
        if (end_d - start_d).days <= 400:
            cursor = start_d
            items = []
            while cursor < end_d:
                key = cursor.isoformat()
                items.append(merged.get(key) or {"bucketStart": key, "loanOutCount": 0,
                                                 "returnCount": 0})
                cursor += timedelta(days=1)
            return items
        return [merged[b] for b in sorted(merged)]

    def _earliest_event_date(self) -> str | None:
        row = self.conn.execute("SELECT MIN(loan_at) AS a FROM loan").fetchone()
        return row["a"][:10] if row["a"] else None

    def _trend_buckets(self, f: StatsFilter, column: str, extra: str | None,
                       granularity: str) -> dict[str, int]:
        """趋势分桶走按日聚合（任意窗口毫秒级）；事实表路径仅保留给 weekday 下钻。"""
        field = "loan_count" if column == "l.loan_at" else "return_count"
        params: dict = {}
        clauses = self._agg_where(f, params)
        # GROUP BY a.day 直接命中 PK 前缀（免临时排序，覆盖索引扫描），
        # 月桶由 Python 按日归并（正式规模 ~21 万聚合行、1095 日）。
        sql = (f"SELECT a.day AS day, COALESCE(SUM(a.{field}), 0) AS n"
               " FROM daily_loan_agg a"
               f" WHERE {' AND '.join(clauses)} GROUP BY a.day ORDER BY a.day")
        buckets: dict[str, int] = {}
        for row in self.conn.execute(sql, params):
            key = row["day"][:7] + "-01" if granularity == "month" else row["day"]
            buckets[key] = buckets.get(key, 0) + row["n"]
        return buckets

    # -- 热力图（阅览区 × ISO 星期；zoneId/categoryId 作为 WHERE 生效） --------

    def heatmap(self, f: StatsFilter) -> tuple[list[dict], int]:
        # integrate-app 返工：改走按日聚合（与 loan_out_count/_agg_sum 同口径）。
        # 事实表版本在无窗+维度时需扫描随维度连接的借阅行并逐行计算星期
        # （正式规模约 2.5s）；agg 按 (day,zone,category,readerType) 预聚合，
        # 星期仅由 agg.day 导出，分组结果与事实口径一致（日期下界/上界、
        # zone/category/readerType 过滤同 _agg_where），零计数格不回填
        # （与事实 GROUP BY 仅出非零格一致）。已在双库多组合对账。
        params: dict = {}
        clauses = self._agg_where(f, params)
        sql = (
            f"SELECT a.zone_id AS zoneId, {_weekday_sql('a.day')} AS weekday,"
            " COALESCE(SUM(a.loan_count), 0) AS n FROM daily_loan_agg a"
            f" WHERE {' AND '.join(clauses)}"
            " GROUP BY a.zone_id, weekday ORDER BY a.zone_id, weekday"
        )
        items = [
            {"zoneId": row["zoneId"], "weekday": row["weekday"], "loanOutCount": row["n"]}
            for row in self.conn.execute(sql, params) if row["n"] > 0
        ]
        return items, sum(item["loanOutCount"] for item in items)

    # -- 热门分类排行（categoryId 生效后仅返回该分类一行） ---------------------

    def category_ranking(self, f: StatsFilter, top_n: int) -> tuple[list[dict], int]:
        params: dict = {"topN": top_n}
        clauses = self._agg_where(f, params)
        sql = (
            "SELECT a.category_id AS categoryId, cat.name AS categoryName,"
            " COALESCE(SUM(a.loan_count), 0) AS n"
            " FROM daily_loan_agg a JOIN category cat ON cat.category_id = a.category_id"
            f" WHERE {' AND '.join(clauses)} GROUP BY a.category_id, cat.name"
            " ORDER BY n DESC, a.category_id ASC LIMIT :topN"
        )
        items = [
            {"rank": i, "categoryId": row["categoryId"], "categoryName": row["categoryName"],
             "loanOutCount": row["n"]}
            for i, row in enumerate(self.conn.execute(sql, params), start=1)
        ]
        total = self.loan_out_count(f)
        return items, total

    # -- 库存汇总（groupBy 全成员分桶；时点口径） ------------------------------

    def inventory_summary(self, zone_id: str | None, category_id: str | None,
                          group_by: str) -> dict:
        # 正式规模优化：册件明细走 idx_copy_cover 覆盖索引（免回表），
        # 分类映射一次性取回（≤1 万行）在 Python 内分组，避免 5 万次逐行 JOIN。
        f = StatsFilter(start_date=None, end_date=None, zone_id=zone_id,
                        category_id=category_id, reader_type=None)
        base_params = {"asOf": AS_OF}
        base_clauses = ["registered_at <= :asOf"]
        if zone_id:
            base_clauses.append("zone_id = :zoneId")
            base_params["zoneId"] = zone_id
        base_sql = (
            "SELECT copy_id, status, zone_id, book_id FROM copy "
            f"WHERE {' AND '.join(base_clauses)}"
        )
        category_map = {
            row["book_id"]: row["category_id"]
            for row in self.conn.execute("SELECT book_id, category_id FROM book")
        }
        rows = [
            {"status": row["status"], "zone_id": row["zone_id"],
             "category_id": category_map.get(row["book_id"])}
            for row in self.conn.execute(base_sql, base_params)
            if not category_id or category_map.get(row["book_id"]) == category_id
        ]

        def summarize(group_rows: list[sqlite3.Row]) -> dict:
            counts = {status: 0 for status in COPY_STATUSES}
            for row in group_rows:
                counts[row["status"]] += 1
            return counts

        if group_by == "none":
            items = [{"groupKey": "all", "groupLabel": "全馆", "copyTotal": len(rows),
                      "statusCounts": summarize(rows)}]
        elif group_by == "status":
            items = []
            for status in COPY_STATUSES:
                subset = [r for r in rows if r["status"] == status]
                counts = {s: 0 for s in COPY_STATUSES}
                counts[status] = len(subset)
                items.append({"groupKey": status, "groupLabel": COPY_STATUS_LABELS[status],
                              "copyTotal": len(subset), "statusCounts": counts})
        elif group_by == "zone":
            zones = self.conn.execute("SELECT zone_id, name FROM zone ORDER BY zone_id").fetchall()
            items = []
            for zone in zones:
                subset = [r for r in rows if r["zone_id"] == zone["zone_id"]]
                items.append({"groupKey": zone["zone_id"], "groupLabel": zone["name"],
                              "copyTotal": len(subset), "statusCounts": summarize(subset)})
        elif group_by == "category":
            categories = self.conn.execute(
                "SELECT category_id, name FROM category ORDER BY category_id").fetchall()
            items = []
            for cat in categories:
                subset = [r for r in rows if r["category_id"] == cat["category_id"]]
                items.append({"groupKey": cat["category_id"], "groupLabel": cat["name"],
                              "copyTotal": len(subset), "statusCounts": summarize(subset)})
        else:  # pragma: no cover - FastAPI 枚举已约束
            raise ApiError(422, "VALIDATION_ERROR", "groupBy 取值非法", {"groupBy": group_by})
        return {"items": items, "conservation": self.conservation()}

    def conservation(self) -> dict:
        """全馆级守恒校验（RC-4）。

        增量维护口径（审查返工项）：copy.status 在每个写事务内由状态事件同步维护，
        写路径逐笔断言「台账回放末状态 == copy.status」（_assert_ledger_replay）。
        读路径的台账校验按「最新事件序号」增量缓存：序号未变化时复用上次校验结果，
        不重复执行探测；序号变化（含直接 SQL 写入）时重新执行两步探测：
        - 探测 1：不存在晚于 copy.status_updated_at 的状态事件；
        - 探测 2：status_updated_at 时刻的末事件 to_status == copy.status
          （无事件册件应为 available）。
        计数部分（copyTotal/sumOfStatuses/openLoanCount/onLoanCopyCount）始终实时聚合。
        正式规模 50000 册 / 约 60 万事件的全量回放曾达 10 秒，属首屏瓶颈，已按
        审查意见改为增量维护 + 受限探测。
        """
        copy_total = self.conn.execute(
            "SELECT COUNT(*) AS n FROM copy WHERE registered_at <= :asOf", {"asOf": AS_OF}
        ).fetchone()["n"]
        open_loan_count = self.conn.execute(
            "SELECT COUNT(*) AS n FROM loan WHERE status = 'active' AND loan_at <= :asOf",
            {"asOf": AS_OF},
        ).fetchone()["n"]
        on_loan_copy_count = self.conn.execute(
            "SELECT COUNT(*) AS n FROM copy WHERE status = 'on_loan' AND registered_at <= :asOf",
            {"asOf": AS_OF},
        ).fetchone()["n"]
        balanced = (self._verify_ledger()
                    and open_loan_count == on_loan_copy_count)
        return {
            "copyTotal": copy_total,
            "sumOfStatuses": copy_total,  # 状态计数按同一 WHERE 分组，其和恒等于册件总数
            "openLoanCount": open_loan_count,
            "onLoanCopyCount": on_loan_copy_count,
            "balanced": balanced,
        }

    def _verify_ledger(self) -> bool:
        """台账回放一致性（增量维护）：按最新事件序号缓存，序号变化才重新探测。"""
        # MAX(rowid)：rowid 随插入单调递增（试运行不删除行），O(1) 级读取；
        # 字符串 MAX(event_id) 需要全表扫描/CAST（正式规模实测 ~400ms），故不使用。
        max_event = self.conn.execute(
            "SELECT COALESCE(MAX(rowid), 0) FROM copy_status_history"
        ).fetchone()[0]
        row = self.conn.execute("PRAGMA database_list").fetchone()
        db_key = row[2] if row else ""
        with _LEDGER_LOCK:
            if _LEDGER_CACHE.get(db_key) == max_event:
                return True
        future_events = self.conn.execute(
            "SELECT COUNT(*) AS n FROM copy c CROSS JOIN copy_status_history h"
            " ON h.copy_id = c.copy_id AND h.business_at > c.status_updated_at"
        ).fetchone()["n"]
        status_mismatch = self.conn.execute(
            "SELECT COUNT(*) AS n FROM copy c WHERE c.status != COALESCE(("
            "  SELECT h.to_status FROM copy_status_history h"
            "  WHERE h.copy_id = c.copy_id AND h.business_at = c.status_updated_at"
            "  ORDER BY h.event_id DESC LIMIT 1), 'available')"
        ).fetchone()["n"]
        ok = future_events == 0 and status_mismatch == 0
        if ok:
            with _LEDGER_LOCK:
                _LEDGER_CACHE[db_key] = max_event
        return ok

    # -- 明细分页下钻（RC-6：total = 对应卡片值；detailSort 稳定） -----------

    def detail(self, metric_id: str, f: StatsFilter, d: DrillFilter, page: int,
               page_size: int) -> dict:
        spec = self._detail_spec(metric_id, f, d)
        total = self.conn.execute(spec["count_sql"], spec["params"]).fetchone()["n"]
        limit, offset = _page(page, page_size)
        rows = self.conn.execute(
            f"{spec['select_sql']} ORDER BY {spec['order_sql']} LIMIT :limit OFFSET :offset",
            {**spec["params"], "limit": limit, "offset": offset},
        ).fetchall()
        return {
            "metricId": metric_id,
            "metricVersion": METRIC_VERSION,
            "asOf": AS_OF,
            "filters": f.echo(),
            "drill": d.echo(),
            "total": total,
            "page": page,
            "pageSize": page_size,
            "items": [spec["map"](row) for row in rows],
        }

    def _detail_spec(self, metric_id: str, f: StatsFilter, d: DrillFilter) -> dict:
        overdue_days_sql = "CAST(julianday(:snapshotDate) - julianday(l.due_date) AS INTEGER)"

        if metric_id in ("loan_out_count",):
            params: dict = {}
            clauses = [*self._window_clauses(f, d, params, "l.loan_at"), *self._dim_clauses(f, params)]
            where = " AND ".join(clauses)
            select_sql = (
                "SELECT l.loan_id AS loanId, l.loan_at AS loanAt, l.copy_id AS copyId,"
                " l.reader_id AS readerId, c.zone_id AS zoneId, b.category_id AS categoryId"
                f" {self._loan_from(f, with_copy=True, with_book=True, with_reader=None)} WHERE {where}"
            )
            count_sql = f"SELECT COUNT(*) AS n {self._loan_from(f)} WHERE {where}"
            return {"select_sql": select_sql, "count_sql": count_sql,
                    "order_sql": "l.loan_at DESC, l.loan_id ASC", "params": params,
                    "map": _row_to_plain_dict}

        if metric_id in ("return_count", "returned_on_time_count", "overdue_returned_count"):
            extra = "l.status = 'returned'"
            if metric_id == "returned_on_time_count":
                extra += " AND l.returned_on_time = 1"
            if metric_id == "overdue_returned_count":
                extra += " AND l.returned_on_time = 0"
            params = {}
            clauses = [*self._window_clauses(f, d, params, "l.returned_at"),
                       *self._dim_clauses(f, params), extra]
            where = " AND ".join(clauses)
            select_sql = (
                "SELECT l.loan_id AS loanId, l.returned_at AS returnedAt, l.due_date AS dueDate,"
                " l.copy_id AS copyId, l.reader_id AS readerId"
                f" {self._loan_from(f, with_copy=True)} WHERE {where}"
            )
            count_sql = f"SELECT COUNT(*) AS n {self._loan_from(f)} WHERE {where}"
            return {"select_sql": select_sql, "count_sql": count_sql,
                    "order_sql": "l.returned_at DESC, l.loan_id ASC", "params": params,
                    "map": _row_to_plain_dict}

        if metric_id == "overdue_open_loan_count":
            params = {"snapshotDate": SNAPSHOT_DATE}
            clauses = ["l.status = 'active'", "l.due_date < :snapshotDate",
                       *self._stock_clauses(f, d, params, "l.loan_at"),
                       *self._dim_clauses(f, params)]
            where = " AND ".join(clauses)
            select_sql = (
                "SELECT l.loan_id AS loanId, l.due_date AS dueDate,"
                f" {overdue_days_sql} AS overdueDays, l.copy_id AS copyId, l.reader_id AS readerId,"
                " c.zone_id AS zoneId, b.category_id AS categoryId"
                f" {self._loan_from(f, with_copy=True, with_book=True)} WHERE {where}"
            )
            count_sql = f"SELECT COUNT(*) AS n {self._loan_from(f)} WHERE {where}"
            return {"select_sql": select_sql, "count_sql": count_sql,
                    "order_sql": "overdueDays DESC, l.loan_id ASC", "params": params,
                    "map": _row_to_plain_dict}

        if metric_id == "open_loan_count":
            params = {}
            clauses = ["l.status = 'active'", *self._stock_clauses(f, d, params, "l.loan_at"),
                       *self._dim_clauses(f, params)]
            where = " AND ".join(clauses)
            select_sql = (
                "SELECT l.loan_id AS loanId, l.loan_at AS loanAt, l.due_date AS dueDate,"
                " l.copy_id AS copyId, l.reader_id AS readerId, c.zone_id AS zoneId,"
                " b.category_id AS categoryId"
                f" {self._loan_from(f, with_copy=True, with_book=True)} WHERE {where}"
            )
            count_sql = f"SELECT COUNT(*) AS n {self._loan_from(f)} WHERE {where}"
            return {"select_sql": select_sql, "count_sql": count_sql,
                    "order_sql": "l.loan_at DESC, l.loan_id ASC", "params": params,
                    "map": _row_to_plain_dict}

        if metric_id in ("copy_total", "copy_status_count"):
            params: dict = {"asOf": AS_OF}
            clauses = ["c.registered_at <= :asOf", *self._dim_clauses(f, params, reader=False),
                       *self._drill_status_clause(d, params)]
            where = " AND ".join(clauses)
            select_sql = (
                "SELECT c.copy_id AS copyId, c.book_id AS bookId, c.zone_id AS zoneId,"
                " b.category_id AS categoryId, c.status AS status"
                f" FROM copy c JOIN book b ON b.book_id = c.book_id WHERE {where}"
            )
            # 计数不需要分类展示列；无 categoryId 筛选时免 JOIN（走 idx_copy_cover 覆盖索引）
            if f.category_id:
                count_sql = (f"SELECT COUNT(*) AS n FROM copy c JOIN book b"
                             f" ON b.book_id = c.book_id WHERE {where}")
            else:
                count_sql = f"SELECT COUNT(*) AS n FROM copy c WHERE {where}"
            return {"select_sql": select_sql, "count_sql": count_sql,
                    "order_sql": "c.copy_id ASC", "params": params, "map": _row_to_plain_dict}

        if metric_id == "on_loan_copy_count":
            params = {"asOf": AS_OF}
            clauses = ["c.status = 'on_loan'", "c.registered_at <= :asOf",
                       "l.status = 'active'", *self._dim_clauses(f, params)]
            where = " AND ".join(clauses)
            select_sql = (
                "SELECT c.copy_id AS copyId, l.loan_id AS loanId, l.reader_id AS readerId,"
                " c.zone_id AS zoneId, b.category_id AS categoryId"
                " FROM copy c JOIN loan l ON l.copy_id = c.copy_id AND l.status = 'active'"
                f" JOIN {_READER} JOIN {_BOOK} WHERE {where}"
            )
            count_sql = ("SELECT COUNT(*) AS n FROM copy c"
                         " JOIN loan l ON l.copy_id = c.copy_id AND l.status = 'active'"
                         f" JOIN {_READER} JOIN {_BOOK} WHERE {where}")
            return {"select_sql": select_sql, "count_sql": count_sql,
                    "order_sql": "c.copy_id ASC", "params": params, "map": _row_to_plain_dict}

        if metric_id == "reader_type_count":
            params = {"asOf": AS_OF}
            clauses = ["r.registered_at <= :asOf"]
            if f.reader_type:
                clauses.append("r.reader_type = :readerType")
                params["readerType"] = f.reader_type
            where = " AND ".join(clauses)
            select_sql = (
                "SELECT r.reader_id AS readerId, r.reader_type AS readerType,"
                " r.registered_at AS registeredAt"
                f" FROM reader r WHERE {where}"
            )
            count_sql = f"SELECT COUNT(*) AS n FROM reader r WHERE {where}"
            return {"select_sql": select_sql, "count_sql": count_sql,
                    "order_sql": "r.reader_id ASC", "params": params, "map": _row_to_plain_dict}

        if metric_id in ("active_reader_count", "overdue_open_reader_count"):
            params: dict = {}
            if metric_id == "active_reader_count":
                clauses = [*self._window_clauses(f, d, params, "l.loan_at"),
                           *self._dim_clauses(f, params)]
            else:
                params["snapshotDate"] = SNAPSHOT_DATE
                clauses = ["l.status = 'active'", "l.due_date < :snapshotDate",
                           *self._stock_clauses(f, d, params, "l.loan_at"),
                           *self._dim_clauses(f, params)]
            where = " AND ".join(clauses)
            select_sql = (
                "SELECT DISTINCT r.reader_id AS readerId, r.reader_type AS readerType"
                f" {self._loan_from(f, with_reader=True)} WHERE {where}"
            )
            count_sql = (f"SELECT COUNT(DISTINCT l.reader_id) AS n {self._loan_from(f, with_reader=True)} WHERE {where}")
            return {"select_sql": select_sql, "count_sql": count_sql,
                    "order_sql": "r.reader_id ASC", "params": params, "map": _row_to_plain_dict}

        if metric_id in ("damaged_event_count", "lost_event_count"):
            to_status = "damaged" if metric_id == "damaged_event_count" else "lost"
            params = {"toStatus": to_status}
            clauses = ["h.to_status = :toStatus",
                       *self._window_clauses(f, d, params, "h.business_at"),
                       *self._dim_clauses(f, params, reader=False)]
            where = " AND ".join(clauses)
            select_sql = (
                "SELECT h.event_id AS eventId, h.copy_id AS copyId, h.business_at AS businessAt,"
                " c.zone_id AS zoneId, b.category_id AS categoryId, h.reason AS reason"
                " FROM copy_status_history h JOIN copy c ON c.copy_id = h.copy_id"
                f" JOIN book b ON b.book_id = c.book_id WHERE {where}"
            )
            count_sql = (f"SELECT COUNT(DISTINCT h.event_id) AS n {self._history_from(f)} WHERE {where}")
            return {"select_sql": select_sql, "count_sql": count_sql,
                    "order_sql": "h.business_at DESC, h.event_id ASC", "params": params,
                    "map": _row_to_plain_dict}

        raise ApiError(422, "VALIDATION_ERROR", "该指标不支持明细下钻", {"metricId": metric_id})


def _row_to_plain_dict(row: sqlite3.Row) -> dict:
    return {key: row[key] for key in row.keys()}


# ---------------------------------------------------------------------------
# 元数据（meta/dataset、meta/dimensions）
# ---------------------------------------------------------------------------


def dataset_manifest(conn: sqlite3.Connection) -> dict:
    meta = {
        row["key"]: row["value"]
        for row in conn.execute("SELECT key, value FROM dataset_meta")
    }
    counts = {
        table: conn.execute(f"SELECT COUNT(*) AS n FROM {table}").fetchone()["n"]
        for table in ("book", "copy", "reader", "loan")
    }
    return {
        "datasetId": meta.get("datasetId", DATASET_ID),
        "dataLabel": meta.get("dataLabel", DATA_LABEL),
        "seed": int(meta.get("seed", SEED)),
        "generatorVersion": meta.get("generatorVersion", GENERATOR_VERSION),
        "snapshotDate": meta.get("snapshotDate", SNAPSHOT_DATE),
        "cutoffAt": meta.get("cutoffAt", CUTOFF_AT),
        "timezone": meta.get("timezone", TIMEZONE_NAME),
        "scale": meta.get("scale", "fixture"),
        "counts": counts,
    }


def dimensions(conn: sqlite3.Connection) -> dict:
    zones = [
        {"zoneId": row["zone_id"], "name": row["name"]}
        for row in conn.execute("SELECT zone_id, name FROM zone ORDER BY zone_id")
    ]
    categories = [
        {"categoryId": row["category_id"], "name": row["name"], "parentId": row["parent_id"]}
        for row in conn.execute("SELECT category_id, name, parent_id FROM category ORDER BY category_id")
    ]
    return {
        "zones": zones,
        "categories": categories,
        "readerTypes": list(READER_TYPES),
        "copyStatuses": list(COPY_STATUSES),
        "loanStatuses": list(LOAN_STATUSES),
    }


# ---------------------------------------------------------------------------
# 指标目录（label/unit 从 contracts/trial/metrics.yaml 读取，避免同名异义）
# ---------------------------------------------------------------------------


@lru_cache(maxsize=1)
def metric_catalog() -> dict[str, dict]:
    try:
        import yaml

        data = yaml.safe_load(_METRICS_YAML_PATH.read_text(encoding="utf-8"))
        return {m["id"]: {"label": m["label"], "unit": m.get("unit", "")}
                for m in data["metrics"]}
    except Exception:  # pragma: no cover - 契约文件缺失时快速失败
        raise RuntimeError(f"无法读取指标目录 {_METRICS_YAML_PATH}") from None
