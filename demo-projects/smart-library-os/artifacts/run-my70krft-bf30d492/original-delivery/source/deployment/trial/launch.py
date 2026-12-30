"""Smart Library OS 试运行 · Windows 本地启动器（deployment/trial）。

职责：
1. 启动前自检：Python 版本、``backend/requirements.txt`` 锁定依赖、前端真实模式
   构建产物（``frontend/dist``）以及库/夹具资源；
2. 数据库准备：``LIBRARY_DB_PATH``（默认 ``<app-root>/data/library.db``）不存在时
   从 ``contracts/trial/metrics.yaml`` 的控制夹具初始化（``backend.seed_trial``）；
   已存在时只做只读校验，**绝不覆盖**（持久化语义）；
3. 仅绑定 ``127.0.0.1``，启动 ``app.main:app``（复用后端 ``/api/v1`` 与静态页面）；
4. 记录证据到 ``<app-root>/logs/``：
   - ``launch.log``：启动器步骤日志；
   - ``server.log``：uvicorn 访问/错误日志；
   - ``last-start.json``：最近一次启动状态（ready/failed/stopped、耗时、库信息）；
   - ``startup-failure.log``：启动失败时的结构化失败记录（失败库与日志保留）；
   - ``app.pid``：当前服务进程号，供 ``stop.bat`` 使用。

退出码：0 正常结束；2 Python 版本不足；3 依赖缺失/版本不符；4 静态产物缺失或
非真实 API 模式；5 端口被占用；6 数据库/夹具不可用；7 未预期错误。

本文件只使用标准库 + 已锁定依赖，不访问网络；覆盖 ``app/main.py`` 的启动链路，
不复制任何业务逻辑。
"""

from __future__ import annotations

import argparse
import hashlib
import importlib
import importlib.metadata
import json
import logging.config
import os
import re
import socket
import sqlite3
import sys
import threading
import time
import traceback
import urllib.request
import webbrowser
from datetime import datetime
from pathlib import Path
from typing import Any

EXIT_OK = 0
EXIT_PYTHON = 2
EXIT_DEPENDENCY = 3
EXIT_STATIC = 4
EXIT_PORT = 5
EXIT_DATABASE = 6
EXIT_UNEXPECTED = 7

LOOPBACK_HOSTS = {"127.0.0.1", "localhost", "::1"}
REQUIRED_TABLES = ("book", "copy", "reader", "loan", "copy_status_history", "dataset_meta")
COUNTED_TABLES = ("book", "copy", "reader", "loan", "copy_status_history", "idempotency_record")
RUNTIME_IMPORTS = ("fastapi", "uvicorn", "pydantic", "yaml")
MIN_PYTHON = (3, 11)


class LaunchFailure(Exception):
    """携带稳定错误码与退出码的启动失败。"""

    def __init__(self, code: str, exit_code: int, message: str):
        super().__init__(message)
        self.code = code
        self.exit_code = exit_code
        self.message = message


def now_iso() -> str:
    return datetime.now().astimezone().isoformat(timespec="milliseconds")


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def default_app_root() -> Path:
    # <app-root>/deployment/trial/launch.py -> parents[2] 即应用根目录
    candidate = Path(__file__).resolve().parents[2]
    if (candidate / "app" / "main.py").is_file():
        return candidate
    return Path.cwd().resolve()


class Launcher:
    def __init__(self, args: argparse.Namespace):
        self.app_root = Path(args.app_root).resolve() if args.app_root else default_app_root()
        self.logs_dir = self.app_root / "logs"
        self.logs_dir.mkdir(parents=True, exist_ok=True)
        self.launch_log = self.logs_dir / "launch.log"
        self.state_file = self.logs_dir / "last-start.json"
        self.failure_log = self.logs_dir / "startup-failure.log"
        self.pid_file = self.logs_dir / "app.pid"
        self.host = args.host
        self.port = int(args.port)
        raw_db = args.db or os.environ.get("LIBRARY_DB_PATH") or str(self.app_root / "data" / "library.db")
        db_path = Path(raw_db)
        self.db_path = db_path if db_path.is_absolute() else (self.app_root / db_path)
        self.db_path = self.db_path.resolve()
        self.preflight_only = bool(args.preflight_only)
        self.open_browser = not (args.no_browser or os.environ.get("LIBRARY_NO_BROWSER", "").strip() not in ("", "0", "false", "False"))
        self.started_at = now_iso()
        self.started_monotonic = time.perf_counter()
        self.state: dict[str, Any] = {
            "schemaVersion": 1,
            "status": "starting",
            "startedAt": self.started_at,
            "pid": os.getpid(),
            "appRoot": str(self.app_root),
            "dbPath": str(self.db_path),
            "host": self.host,
            "port": self.port,
            "python": sys.version.split()[0],
            "executable": sys.executable,
            "command": " ".join([Path(sys.executable).name, "deployment/trial/launch.py", *sys.argv[1:]]),
            "logFile": str(self.launch_log),
        }
        self.checks: dict[str, Any] = {}

    # -- 日志与状态落盘 ----------------------------------------------------

    def log(self, message: str, level: str = "INFO") -> None:
        line = f"{now_iso()} [{level}] {message}"
        try:
            with self.launch_log.open("a", encoding="utf-8") as handle:
                handle.write(line + "\n")
        except OSError:
            pass
        print(f"[launch] {message}", flush=True)

    def write_state(self) -> None:
        tmp = self.state_file.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(self.state, ensure_ascii=False, indent=2), encoding="utf-8")
        os.replace(tmp, self.state_file)

    def fail(self, code: str, exit_code: int, message: str) -> None:
        self.state.update({
            "status": "failed",
            "finishedAt": now_iso(),
            "errorCode": code,
            "errorMessage": message,
            "checks": self.checks,
        })
        try:
            self.write_state()
        except OSError:
            pass
        self.log(f"FAIL {code}: {message}", level="ERROR")
        failure = {
            "schemaVersion": 1,
            "timestamp": now_iso(),
            "errorCode": code,
            "exitCode": exit_code,
            "message": message,
            "appRoot": str(self.app_root),
            "dbPath": str(self.db_path),
            "host": self.host,
            "port": self.port,
            "checks": self.checks,
            "logFile": str(self.launch_log),
        }
        try:
            with self.failure_log.open("a", encoding="utf-8") as handle:
                handle.write(json.dumps(failure, ensure_ascii=False) + "\n")
        except OSError:
            pass
        raise LaunchFailure(code, exit_code, message)

    # -- 启动前自检 --------------------------------------------------------

    def check_python(self) -> None:
        info = {
            "version": sys.version.split()[0],
            "implementation": sys.implementation.name,
            "executable": sys.executable,
            "platform": sys.platform,
            "sqlite": sqlite3.sqlite_version,
        }
        self.checks["python"] = info
        self.log(f"Python {info['version']} @ {info['executable']} (sqlite {info['sqlite']})")
        if sys.version_info < MIN_PYTHON:
            self.fail("PYTHON_VERSION", EXIT_PYTHON,
                      f"需要 Python >= {MIN_PYTHON[0]}.{MIN_PYTHON[1]}，当前 {info['version']}")

    def parse_requirements(self) -> list[tuple[str, str]]:
        req_path = self.app_root / "backend" / "requirements.txt"
        if not req_path.is_file():
            self.fail("REQUIREMENTS_MISSING", EXIT_DEPENDENCY, f"缺少锁定依赖文件 {req_path}")
        pins: list[tuple[str, str]] = []
        for raw in req_path.read_text(encoding="utf-8").splitlines():
            line = raw.strip()
            if not line or line.startswith("#"):
                continue
            if "==" not in line:
                self.fail("REQUIREMENTS_UNPINNED", EXIT_DEPENDENCY,
                          f"requirements.txt 存在未锁定版本的条目：{line!r}")
            name, version = (part.strip() for part in line.split("==", 1))
            pins.append((name, version))
        if not pins:
            self.fail("REQUIREMENTS_EMPTY", EXIT_DEPENDENCY, "requirements.txt 没有可校验的锁定条目")
        return pins

    def check_dependencies(self) -> None:
        req_path = self.app_root / "backend" / "requirements.txt"
        pins = self.parse_requirements()
        results = []
        problems = []
        for name, expected in pins:
            try:
                installed = importlib.metadata.version(name)
            except importlib.metadata.PackageNotFoundError:
                installed = None
            ok = installed == expected
            results.append({"name": name, "expected": expected, "installed": installed, "ok": ok})
            if not ok:
                problems.append(f"{name}: 需要 {expected}，实际 {installed}")
        imports = []
        for module_name in RUNTIME_IMPORTS:
            try:
                module = importlib.import_module(module_name)
                imports.append({"module": module_name, "ok": True,
                                "version": getattr(module, "__version__", None)})
            except Exception as exc:  # noqa: BLE001 - 依赖自检需要捕获全部导入错误
                imports.append({"module": module_name, "ok": False, "error": str(exc)})
                problems.append(f"import {module_name} 失败：{exc}")
        self.checks["dependencies"] = {
            "requirementsFile": str(req_path),
            "requirementsSha256": sha256_file(req_path),
            "pins": results,
            "imports": imports,
        }
        if problems:
            self.fail("DEPENDENCY_MISMATCH", EXIT_DEPENDENCY, "；".join(problems))
        self.log("依赖校验通过：" + ", ".join(f"{item['name']}=={item['installed']}" for item in results))

    def check_static(self) -> None:
        dist = self.app_root / "frontend" / "dist"
        index = dist / "index.html"
        detail: dict[str, Any] = {
            "distDir": str(dist),
            "indexHtml": str(index),
            "indexExists": index.is_file(),
            "assets": [],
            "referencedAssets": [],
            "realApiModeMarker": False,
            "apiBaseMarker": False,
        }
        self.checks["static"] = detail
        if not index.is_file():
            self.fail("STATIC_ARTIFACT_MISSING", EXIT_STATIC,
                      f"缺少前端构建产物 {index}；请先按 runbook 以 VITE_API_MODE=real "
                      "VITE_API_BASE=/api/v1 构建 frontend/dist")
        html = index.read_text(encoding="utf-8", errors="replace")
        if re.search(r"https?://", re.sub(r"data:image/svg\+xml[^\"]*", "", html)):
            self.fail("STATIC_ARTIFACT_EXTERNAL", EXIT_STATIC,
                      "frontend/dist/index.html 含非 data-URI 的外部地址")
        references = re.findall(r"(?:src|href)=\"(/assets/[^\"]+)\"", html)
        missing = []
        for ref in references:
            target = dist / ref.lstrip("/")
            if not target.is_file():
                missing.append(ref)
        detail["referencedAssets"] = references
        assets_dir = dist / "assets"
        asset_files = sorted(p for p in assets_dir.rglob("*") if p.is_file()) if assets_dir.is_dir() else []
        detail["assets"] = [{"path": str(p.relative_to(dist)).replace("\\", "/"), "bytes": p.stat().st_size}
                            for p in asset_files]
        js_files = [p for p in asset_files if p.suffix == ".js"]
        self.checks["static"]["jsSha256"] = {
            str(p.relative_to(dist)).replace("\\", "/"): sha256_file(p) for p in js_files
        }
        if not references or missing or not any(p.suffix == ".js" for p in asset_files) \
                or not any(p.suffix == ".css" for p in asset_files):
            self.fail("STATIC_ARTIFACT_INVALID", EXIT_STATIC,
                      f"前端构建产物不完整：references={len(references)} missing={missing} assets={len(asset_files)}")
        api_markers = []
        real_markers = []
        for js in js_files:
            text = js.read_text(encoding="utf-8", errors="replace")
            text = text.replace('\\"', '"')
            if '"/api/v1"' in text or "'/api/v1'" in text:
                api_markers.append(js.name)
            if '"real"' in text or "'real'" in text:
                real_markers.append(js.name)
        detail["apiBaseMarker"] = bool(api_markers)
        detail["realApiModeMarker"] = bool(real_markers)
        detail["apiBaseMarkerFiles"] = api_markers
        detail["realApiModeFiles"] = real_markers
        if not api_markers or not real_markers:
            self.fail("STATIC_ARTIFACT_NOT_REAL_MODE", EXIT_STATIC,
                      "frontend/dist 不是真实 API 模式构建（未找到 \"/api/v1\" 或 \"real\" 标记）；"
                      "请使用 VITE_API_MODE=real VITE_API_BASE=/api/v1 重新构建")
        self.log(f"静态产物校验通过：{len(asset_files)} 个资源文件，API=/api/v1 real 模式")

    def check_fixture_inputs(self) -> None:
        metrics = self.app_root / "contracts" / "trial" / "metrics.yaml"
        schema = self.app_root / "backend" / "trial_schema.sql"
        seeder = self.app_root / "backend" / "seed_trial.py"
        missing = [str(p) for p in (metrics, schema, seeder) if not p.is_file()]
        self.checks["fixture"] = {
            "metricsPath": str(metrics),
            "metricsSha256": sha256_file(metrics) if metrics.is_file() else None,
            "schemaPath": str(schema),
            "schemaSha256": sha256_file(schema) if schema.is_file() else None,
            "seederPath": str(seeder),
            "seederSha256": sha256_file(seeder) if seeder.is_file() else None,
        }
        if missing:
            self.fail("FIXTURE_SOURCE_MISSING", EXIT_DATABASE,
                      "缺少夹具/建表资源：" + ", ".join(missing))

    def _inspect_db(self, path: Path) -> dict[str, Any]:
        conn = sqlite3.connect(str(path), timeout=10.0)
        try:
            quick = conn.execute("PRAGMA quick_check").fetchone()[0]
            journal = conn.execute("PRAGMA journal_mode").fetchone()[0]
            tables = {row[0] for row in conn.execute(
                "SELECT name FROM sqlite_master WHERE type='table'")}
            missing = [table for table in REQUIRED_TABLES if table not in tables]
            counts: dict[str, int] = {}
            for table in COUNTED_TABLES:
                if table in tables:
                    counts[table] = int(conn.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0])
            meta: dict[str, str] = {}
            if "dataset_meta" in tables:
                meta = {str(k): str(v) for k, v in conn.execute("SELECT key, value FROM dataset_meta")}
            open_loans = None
            if "loan" in tables:
                open_loans = int(conn.execute(
                    "SELECT COUNT(*) FROM loan WHERE status='active'").fetchone()[0])
            return {
                "quickCheck": quick,
                "journalMode": journal,
                "missingTables": missing,
                "counts": counts,
                "openLoans": open_loans,
                "datasetId": meta.get("datasetId"),
                "cutoffAt": meta.get("cutoffAt"),
                "snapshotDate": meta.get("snapshotDate"),
                "seed": meta.get("seed"),
                "dataLabel": meta.get("dataLabel"),
                "sizeBytes": path.stat().st_size,
                "sha256": sha256_file(path),
            }
        finally:
            conn.close()

    def prepare_database(self) -> None:
        # 确保可以从应用根目录导入 backend
        if str(self.app_root) not in sys.path:
            sys.path.insert(0, str(self.app_root))
        os.chdir(self.app_root)
        db_info: dict[str, Any] = {"path": str(self.db_path), "existedBefore": self.db_path.exists()}
        if self.db_path.exists():
            try:
                snapshot = self._inspect_db(self.db_path)
            except sqlite3.Error as exc:
                self.fail("EXISTING_DB_INVALID", EXIT_DATABASE,
                          f"已存在的数据库无法读取（不会覆盖）：{self.db_path}：{exc}")
            if snapshot["quickCheck"] != "ok":
                self.fail("EXISTING_DB_INVALID", EXIT_DATABASE,
                          f"已存在的数据库 quick_check={snapshot['quickCheck']}（不会覆盖）：{self.db_path}")
            if snapshot["missingTables"]:
                self.fail("EXISTING_DB_INVALID", EXIT_DATABASE,
                          f"已存在的数据库缺少表 {snapshot['missingTables']}（不会覆盖）：{self.db_path}")
            db_info.update({"mode": "existing-preserved", **snapshot})
            self.state["dbMode"] = "existing-preserved"
            self.log(f"检测到已有数据库，保持持久化不覆盖：{self.db_path} "
                     f"counts={snapshot['counts']} datasetId={snapshot['datasetId']}")
        else:
            try:
                from backend import seed_trial  # 延迟导入，确保路径与 cwd 已就绪
                self.db_path.parent.mkdir(parents=True, exist_ok=True)
                seed_trial.seed_database(self.db_path)
            except Exception as exc:  # noqa: BLE001
                self.fail("FIXTURE_INIT_FAILED", EXIT_DATABASE,
                          f"从控制夹具初始化数据库失败：{type(exc).__name__}: {exc}")
            snapshot = self._inspect_db(self.db_path)
            if snapshot["quickCheck"] != "ok" or snapshot["missingTables"]:
                self.fail("FIXTURE_INIT_INVALID", EXIT_DATABASE,
                          f"夹具初始化结果无效：quick_check={snapshot['quickCheck']} "
                          f"missing={snapshot['missingTables']}")
            db_info.update({"mode": "initialized-from-fixture", **snapshot})
            self.state["dbMode"] = "initialized-from-fixture"
            self.log(f"运行库不存在 → 已从控制夹具初始化：{self.db_path} "
                     f"counts={snapshot['counts']} datasetId={snapshot['datasetId']}")
        self.checks["database"] = db_info
        self.state["database"] = db_info

    def check_port(self) -> None:
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
            sock.settimeout(0.5)
            if sock.connect_ex((self.host, self.port)) == 0:
                self.fail("PORT_IN_USE", EXIT_PORT,
                          f"{self.host}:{self.port} 已被占用；请先运行 stop.bat 或释放端口")

    # -- 启动服务 ----------------------------------------------------------

    def _log_config(self) -> dict[str, Any]:
        server_log = str(self.logs_dir / "server.log")
        return {
            "version": 1,
            "disable_existing_loggers": False,
            "formatters": {
                "default": {"format": "%(asctime)s %(levelname)s %(name)s: %(message)s"},
            },
            "handlers": {
                "console": {"class": "logging.StreamHandler", "formatter": "default",
                            "stream": "ext://sys.stdout"},
                "file": {"class": "logging.FileHandler", "formatter": "default",
                         "filename": server_log, "encoding": "utf-8"},
            },
            "loggers": {
                "uvicorn": {"handlers": ["console", "file"], "level": "INFO", "propagate": False},
                "uvicorn.error": {"level": "INFO"},
                "uvicorn.access": {"handlers": ["console", "file"], "level": "INFO",
                                   "propagate": False},
            },
        }

    def _watch_health(self, open_browser: bool) -> None:
        base = f"http://{self.host}:{self.port}"
        # 只探测回环地址：显式忽略系统/环境代理，避免离线隔离测试中被代理环境变量影响。
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        deadline = time.monotonic() + 60.0
        last_error = None
        while time.monotonic() < deadline:
            try:
                with opener.open(f"{base}/api/v1/health", timeout=1.0) as resp:
                    body = resp.read().decode("utf-8", errors="replace")
                    if resp.status == 200:
                        health_ms = round((time.perf_counter() - self.started_monotonic) * 1000, 1)
                        page_ms = None
                        try:
                            with opener.open(f"{base}/", timeout=5.0) as page:
                                page.read(1)
                                if page.status == 200:
                                    page_ms = round((time.perf_counter() - self.started_monotonic) * 1000, 1)
                        except Exception as exc:  # noqa: BLE001
                            last_error = f"index: {exc}"
                        self.state.update({
                            "status": "ready",
                            "readyAt": now_iso(),
                            "firstHealthyMs": health_ms,
                            "pageMs": page_ms,
                            "healthBody": body,
                        })
                        try:
                            self.write_state()
                        except OSError:
                            pass
                        self.log(f"READY {base}/ health={health_ms}ms page={page_ms}ms body={body}")
                        if open_browser:
                            try:
                                webbrowser.open(f"{base}/")
                            except Exception:  # noqa: BLE001
                                pass
                        return
            except Exception as exc:  # noqa: BLE001
                last_error = str(exc)
                time.sleep(0.1)
        self.log(f"WARN 60 秒内未观测到健康响应：{last_error}", level="WARNING")

    def run(self) -> int:
        self.log(f"启动试运行应用：appRoot={self.app_root} db={self.db_path} "
                 f"bind={self.host}:{self.port}")
        if self.host not in LOOPBACK_HOSTS:
            self.fail("NON_LOOPBACK_HOST", EXIT_UNEXPECTED,
                      f"试运行仅允许绑定回环地址，收到 host={self.host!r}")
        self.check_python()
        self.check_dependencies()
        self.check_static()
        self.check_fixture_inputs()
        self.prepare_database()
        self.checks["port"] = {"host": self.host, "port": self.port}
        if self.preflight_only:
            self.state.update({"status": "preflight-ok", "checks": self.checks,
                               "preflightMs": round((time.perf_counter() - self.started_monotonic) * 1000, 1)})
            self.write_state()
            self.log("预检通过（--preflight-only，不启动服务）")
            return EXIT_OK
        self.check_port()

        # 让 app.main 读取到解析后的绝对路径与静态产物目录
        os.environ["LIBRARY_DB_PATH"] = str(self.db_path)
        os.environ["APP_DIST_DIR"] = str(self.app_root / "frontend" / "dist")
        if str(self.app_root) not in sys.path:
            sys.path.insert(0, str(self.app_root))

        self.pid_file.write_text(str(os.getpid()), encoding="utf-8")
        self.state["checks"] = self.checks
        self.write_state()

        watcher = threading.Thread(target=self._watch_health, args=(self.open_browser,), daemon=True)
        watcher.start()

        try:
            import uvicorn

            uvicorn.run(
                "app.main:app",
                host=self.host,
                port=self.port,
                log_config=self._log_config(),
                access_log=True,
                reload=False,
                workers=1,
            )
        finally:
            try:
                if self.pid_file.is_file() and self.pid_file.read_text(encoding="utf-8").strip() == str(os.getpid()):
                    self.pid_file.unlink()
            except OSError:
                pass
            if self.state.get("status") == "ready":
                self.state.update({"status": "stopped", "stoppedAt": now_iso()})
                try:
                    self.write_state()
                except OSError:
                    pass
                self.log("服务已停止")
        return EXIT_OK


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Smart Library OS 试运行本地启动器（仅回环地址）")
    parser.add_argument("--app-root", help="应用根目录（包含 app/、backend/、frontend/dist/）")
    parser.add_argument("--db", help="SQLite 数据库路径（默认 <app-root>/data/library.db）")
    parser.add_argument("--host", default="127.0.0.1", help="监听地址，仅允许回环地址")
    parser.add_argument("--port", type=int, default=8000, help="监听端口（默认 8000）")
    parser.add_argument("--no-browser", action="store_true", help="就绪后不自动打开浏览器")
    parser.add_argument("--preflight-only", action="store_true", help="只做自检与数据库准备后退出")
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    launcher = Launcher(args)
    try:
        return launcher.run()
    except LaunchFailure as exc:
        print(f"[launch] STARTUP FAILED [{exc.code}] {exc.message}", file=sys.stderr, flush=True)
        return exc.exit_code
    except Exception as exc:  # noqa: BLE001
        detail = f"{type(exc).__name__}: {exc}\n{traceback.format_exc()}"
        try:
            launcher.fail("UNEXPECTED_ERROR", EXIT_UNEXPECTED, detail)
        except LaunchFailure as failure:
            return failure.exit_code
        return EXIT_UNEXPECTED


if __name__ == "__main__":
    raise SystemExit(main())
