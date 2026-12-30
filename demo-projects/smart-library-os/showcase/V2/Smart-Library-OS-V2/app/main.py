"""Smart Library OS 试运行 · 单进程集成应用入口（trial-integrate）。

职责（交付要求）：
- 复用 ``backend/main.py`` 的全部 ``/api/v1`` 路由、错误处理与幂等语义（不复制业务代码）；
- 托管 ``frontend/dist`` 的真实 API 模式构建产物（VITE_API_MODE=real、VITE_API_BASE=/api/v1
  同源构建），单进程同时提供页面与接口；
- 仅绑定本机回环地址（G-2：由启动命令指定 127.0.0.1，代码不监听 0.0.0.0）；
- 数据库路径通过环境变量 ``LIBRARY_DB_PATH`` 指定（默认 ``data/library.db``），
  目标库不存在时自动建表并装载 ``contracts/trial/metrics.yaml`` 的控制夹具
  （backend.seed_trial），已存在的库不会被覆盖。

启动（仓库根目录，前端需先完成真实模式构建，见 app/README.md）::

    python -m uvicorn app.main:app --host 127.0.0.1 --port 8000

可观察的验收行为：
- ``http://127.0.0.1:8000/`` 返回馆员工作台页面（静态构建产物）；
- ``http://127.0.0.1:8000/api/v1/health`` 返回 200；
- 页面内完成登记读者、借出、库存查询、下钻与归还，数据写入
  ``LIBRARY_DB_PATH`` 指向的 SQLite 库，重启应用后仍可查到；
- 未匹配页面的 ``/api/*`` 路径返回契约错误体（404 NOT_FOUND），其余未知路径
  回退到 index.html（单页应用）。
"""

from __future__ import annotations

import os
import sqlite3
import uuid
from pathlib import Path

from fastapi import FastAPI, Request
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from backend.main import create_app as create_backend_app

DEFAULT_DB_PATH = "data/library.db"
DEFAULT_DIST_DIR = "frontend/dist"

_ERROR_BODY_404 = {
    "error": {
        "code": "NOT_FOUND",
        "message": "API 路径不存在（未匹配任何已发布接口）",
        "requestId": "app-static-404",
        "details": None,
    }
}


def _resolve(value: str | None, default: str) -> Path:
    raw = value or default
    path = Path(raw)
    return path if path.is_absolute() else Path.cwd() / path


def create_app(*, db_path: str | Path | None = None,
               dist_dir: str | Path | None = None) -> FastAPI:
    """构建集成应用：复用后端 API 路由 + 托管前端构建产物。"""
    resolved_db = Path(db_path or os.environ.get("LIBRARY_DB_PATH") or DEFAULT_DB_PATH)
    resolved_dist = _resolve(
        dist_dir or os.environ.get("APP_DIST_DIR") or DEFAULT_DIST_DIR, DEFAULT_DIST_DIR)
    index_file = resolved_dist / "index.html"
    if not index_file.is_file():
        raise RuntimeError(
            f"未找到前端构建产物 {index_file}；请先按 app/README.md 执行真实模式构建"
            "（VITE_API_MODE=real VITE_API_BASE=/api/v1 npm --prefix frontend run build）")

    backend_app = create_backend_app(resolved_db)

    app = FastAPI(
        title="Smart Library OS 试运行集成应用（单进程）",
        description="backend.main 的 /api/v1 与 frontend/dist 静态页面同进程托管；"
                    "契约见 /api/v1/openapi.json（DRAFT 0.1.0-trial）。",
        version="0.1.0-trial",
        docs_url=None,
        openapi_url=None,  # OpenAPI 由 backend 子应用在 /api/v1/openapi.json 提供
    )
    app.state.db_path = str(resolved_db)
    app.state.dist_dir = str(resolved_dist)
    app.state.backend_app = backend_app

    @app.middleware("http")
    async def request_id_middleware(request: Request, call_next):
        request.state.request_id = uuid.uuid4().hex[:16]
        response = await call_next(request)
        response.headers["X-Request-Id"] = request.state.request_id
        return response

    # 复用后端子应用的异常处理器与全部路由（含 /api/v1/docs、/api/v1/openapi.json）。
    for exc_type, handler in backend_app.exception_handlers.items():
        app.add_exception_handler(exc_type, handler)
    app.router.routes.extend(backend_app.router.routes)

    # 静态资源与单页应用兜底（注册在 API 路由之后，保证 /api/v1/* 优先匹配）。
    assets_dir = resolved_dist / "assets"
    app.mount("/assets", StaticFiles(directory=str(assets_dir)), name="assets")

    @app.get("/api/showcase/accessions", include_in_schema=False)
    def showcase_accessions(zoneId: str | None = None, categoryId: str | None = None):
        """展示优化版专用：以真实册件 registered_at 聚合固定十二个月的入藏件数。
        不读取个人信息，不使用机器时间，不改动 /api/v1 契约；读者类型对入藏不适用。
        """
        from backend.library import ApiError
        begin, end = "2025-12-01", "2026-12-01"
        sql_filters = ["c.registered_at >= ?", "c.registered_at < ?"]
        args = [begin, end]
        conn = sqlite3.connect(resolved_db.resolve().as_uri()+"?mode=ro", uri=True, timeout=5.0)
        try:
            for param, value, lookup, field, column in (
                ("zoneId", zoneId, "zone", "zone_id", "c.zone_id"),
                ("categoryId", categoryId, "category", "category_id", "b.category_id"),
            ):
                if value:
                    if conn.execute(f"SELECT 1 FROM {lookup} WHERE {field}=?", (value,)).fetchone() is None:
                        raise ApiError(422, "VALIDATION_ERROR", f"{param} 不存在", {param: value})
                    sql_filters.append(column+"=?"); args.append(value)
            found = dict(conn.execute("SELECT substr(c.registered_at,1,7), COUNT(*) FROM copy c JOIN book b ON b.book_id=c.book_id WHERE "+" AND ".join(sql_filters)+" GROUP BY 1", args))
        finally:
            conn.close()
        months = ["2025-12"]+[f"2026-{m:02d}" for m in range(1,12)]
        return {"dataLabel":"模拟数据","startDate":begin,"endDate":end,
                "filters":{"zoneId":zoneId,"categoryId":categoryId},
                "total":sum(found.values()),"items":[{"month":m,"registeredCount":found.get(m,0)} for m in months]}

    @app.get("/", include_in_schema=False)
    def index() -> FileResponse:
        return FileResponse(index_file, media_type="text/html")

    @app.get("/{full_path:path}", include_in_schema=False)
    def spa_fallback(full_path: str) -> FileResponse:
        if full_path.startswith("api/") or full_path == "api":
            return JSONResponse(status_code=404, content=_ERROR_BODY_404)
        candidate = (resolved_dist / full_path).resolve()
        if candidate.is_file() and str(candidate).startswith(str(resolved_dist.resolve())):
            return FileResponse(candidate)
        return FileResponse(index_file, media_type="text/html")

    return app


def __getattr__(name: str):  # PEP 562：延迟创建模块级 app，避免 import 时副作用
    if name == "app":
        return create_app()
    raise AttributeError(f"module {__name__!r} has no attribute {name!r}")
