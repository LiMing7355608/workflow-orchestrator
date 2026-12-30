"""Smart Library OS V2 离线候选包 · 本地启动器（deployment/candidate）。

职责（只做启动编排，不复制业务逻辑，不访问外部网络）：
1. 启动前自检：Python >= 3.11、backend/requirements.txt 锁定依赖、随包静态产物
   ``dist/``（V2 生产外壳 index.html + /v2/ui/**，可选 legacy Vue 构建 assets/**）；
2. 数据库准备：``LIBRARY_DB_PATH``（默认 ``<app-root>/data/library.db``）
   - 不存在  → 从控制夹具初始化（backend.seed_trial，与 app.main 初始化语义一致）；
   - 已存在  → 只读校验 quick_check + 必备表；异常/损坏/空文件一律拒绝启动并
     原样保留文件，写 startup-failure.log 后退出（退出码 6），绝不覆盖或改写；
3. 仅绑定回环地址 ``127.0.0.1``（显式拒绝非回环 host），单进程托管
   ``app.main:app``（同源 /api/v1 + dist 静态资源）；
4. 日志落盘 ``<app-root>/logs/``：launch.log（步骤）、server.log（仅生命周期与
   错误，访问日志关闭以避免持久化查询串/请求体）、last-start.json、
   startup-failure.log、app.pid（供 stop.bat 停止服务）。

退出码：0 正常结束；2 Python 版本不足；3 依赖缺失/版本不符；4 静态产物缺失/不完整；
5 端口被占用；6 数据库/夹具不可用（含异常旧库保护）；7 未预期错误。
"""

from __future__ import annotations

import argparse
import hashlib
import importlib
import importlib.metadata
import json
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

LOOPBACK_HOSTS = {"127.0.0.1"}
REQUIRED_TABLES = ("book", "copy", "reader", "loan", "copy_status_history", "dataset_meta",
                   "idempotency_record", "daily_loan_agg", "zone", "category")
COUNTED_TABLES = ("book", "copy", "reader", "loan", "copy_status_history", "idempotency_record")
RUNTIME_IMPORTS = ("fastapi", "uvicorn", "pydantic", "yaml")
MIN_PYTHON = (3, 11)
V2_MODULES = (
    "v2/ui/app.mjs",
    "v2/ui/workbench.mjs",
    "v2/ui/workbench.css",
    "v2/ui/showcase.css",
    "v2/ui/dashboard.mjs",
    "v2/ui/circulation.mjs",
    "v2/ui/management/catalog.mjs",
    "v2/ui/management/copies.mjs",
    "v2/ui/management/readers.mjs",
    "v2/ui/management/inventory.mjs",
)
SAFE_LOG_PATTERN = re.compile(r"(?i)(cardNo|displayName|Idempotency-Key|Authorization)\s*[=:]\s*[^\s,;]+")


def now_iso() -> str:
    return datetime.now().astimezone().isoformat(timespec="milliseconds")


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def default_app_root() -> Path:
    # <app-root>/deployment/candidate/launch.py -> parents[2] 即应用根目录
    candidate = Path(__file__).resolve().parents[2]
    if (candidate / "app" / "main.py").is_file():
        return candidate
    return Path.cwd().resolve()


def redact(text: str) -> str:
    """日志脱敏：任何疑似卡号/姓名/幂等键/令牌键值对一律替换为 [REDACTED]。"""
    return SAFE_LOG_PATTERN.sub(lambda m: m.group(1) + "=[REDACTED]", text)


class LaunchFailure(Exception):
    def __init__(self, code: str, exit_code: int, message: str):
        super().__init__(message)
        self.code = code
        self.exit_code = exit_code
        self.message = message


class Launcher:
    def __init__(self, args: argparse.Namespace):
        self.app_root = Path(args.app_root).resolve() if args.app_root else default_app_root()
        self.dist_dir = (Path(args.dist).resolve() if args.dist else (self.app_root / "dist").resolve())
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
        self.db_path = (db_path if db_path.is_absolute() else (self.app_root / db_path)).resolve()
        self.preflight_only = bool(args.preflight_only)
        self.open_browser = not (args.no_browser or os.environ.get("LIBRARY_NO_BROWSER", "").strip() not in ("", "0", "false", "False"))
        self.no_init = bool(args.no_init)
        self.started_at = now_iso()
        self.started_monotonic = time.perf_counter()
        self.state: dict[str, Any] = {
            "schemaVersion": 1,
            "status": "starting",
            "startedAt": self.started_at,
            "pid": os.getpid(),
            "appRoot": str(self.app_root),
            "distDir": str(self.dist_dir),
            "dbPath": str(self.db_path),
            "host": self.host,
            "port": self.port,
            "python": sys.version.split()[0],
            "executable": sys.executable,
            "command": " ".join([Path(sys.executable).name, "deployment/candidate/launch.py", *sys.argv[1:]]),
            "logFile": str(self.launch_log),
        }
        self.checks: dict[str, Any] = {}

    # -- 日志与状态落盘 ----------------------------------------------------

    def log(self, message: str, level: str = "INFO") -> None:
        line = f"{now_iso()} [{level}] {redact(message)}"
        try:
            with self.launch_log.open("a", encoding="utf-8") as handle:
                handle.write(line + "\n")
        except OSError:
            pass
        print(f"[launch] {redact(message)}", flush=True)

    def write_state(self) -> None:
        tmp = self.state_file.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(self.state, ensure_ascii=False, indent=2), encoding="utf-8")
        os.replace(tmp, self.state_file)

    def fail(self, code: str, exit_code: int, message: str) -> None:
        self.state.update({
            "status": "failed",
            "finishedAt": now_iso(),
            "errorCode": code,
            "errorMessage": redact(message),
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
            "message": redact(message),
            "appRoot": str(self.app_root),
            "dbPath": str(self.db_path),
            "host": self.host,
            "port": self.port,
            "dbPreserved": self.db_path.exists(),
            "dbSha256": sha256_file(self.db_path) if self.db_path.is_file() else None,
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
            except Exception as exc:  # noqa: BLE001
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
        dist = self.dist_dir
        index = dist / "index.html"
        detail: dict[str, Any] = {"distDir": str(dist), "indexHtml": str(index), "indexExists": index.is_file()}
        self.checks["static"] = detail
        if not index.is_file():
            self.fail("STATIC_ARTIFACT_MISSING", EXIT_STATIC,
                      f"缺少前端产物 {index}；可从源码重建 dist（deployment/candidate/restage.py）")
        html = index.read_text(encoding="utf-8", errors="replace")
        stripped = re.sub(r"<!--.*?-->", "", html, flags=re.S)
        if re.search(r"https?://", stripped):
            self.fail("STATIC_ARTIFACT_EXTERNAL", EXIT_STATIC, "dist/index.html 含外部地址")
        if "/v2/ui/app.mjs" not in html or "/v2/ui/workbench.css" not in html:
            self.fail("STATIC_ARTIFACT_NOT_V2", EXIT_STATIC,
                      "dist/index.html 不是 V2 生产外壳（缺少 /v2/ui/app.mjs 或 /v2/ui/workbench.css 引用）")
        missing = [rel for rel in V2_MODULES if not (dist / rel).is_file()]
        detail["v2Modules"] = [{"path": rel, "exists": (dist / rel).is_file()}
                               for rel in V2_MODULES]
        app_js = dist / "v2/ui/app.mjs"
        markers = {}
        if app_js.is_file():
            text = app_js.read_text(encoding="utf-8", errors="replace")
            markers = {
                "hasRealMode": "'real'" in text,
                "hasApiBase": "/api/v1" in text,
                "hasSixFactories": all(k in text for k in
                                       ("createDashboardPage", "createCirculationPage", "createCatalogPage",
                                        "createCopiesPage", "createReadersPage", "createInventoryPage")),
            }
        detail["v2Markers"] = markers
        if missing or not all(markers.values()):
            self.fail("STATIC_ARTIFACT_INVALID", EXIT_STATIC,
                      f"V2 静态产物不完整：missing={missing} markers={markers}")
        assets_dir = dist / "assets"
        legacy = dist / "legacy-vue-index.html"
        detail["legacyVueAssets"] = sorted(p.name for p in assets_dir.glob("*") if p.is_file()) if assets_dir.is_dir() else []
        detail["legacyVueIndex"] = legacy.is_file()
        detail["v2ModuleSha256"] = {rel: sha256_file(dist / rel) for rel in V2_MODULES}
        self.log(f"静态产物校验通过：V2 外壳 + {len(V2_MODULES)} 个模块"
                 + (f"；legacy Vue 产物 {len(detail['legacyVueAssets'])} 个" if detail["legacyVueAssets"] else ""))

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
        if str(self.app_root) not in sys.path:
            sys.path.insert(0, str(self.app_root))
        os.chdir(self.app_root)
        db_info: dict[str, Any] = {"path": str(self.db_path), "existedBefore": self.db_path.exists()}
        if self.db_path.exists():
            # 异常旧库保护：只读检查；任何异常都不初始化、不覆盖、不改写文件。
            try:
                snapshot = self._inspect_db(self.db_path)
            except sqlite3.Error as exc:
                self.fail("EXISTING_DB_INVALID", EXIT_DATABASE,
                          f"已存在的数据库无法读取（不会覆盖，已原样保留）：{self.db_path}：{exc}")
            if snapshot["quickCheck"] != "ok":
                self.fail("EXISTING_DB_INVALID", EXIT_DATABASE,
                          f"已存在的数据库 quick_check={snapshot['quickCheck']}（不会覆盖，已原样保留）：{self.db_path}")
            if snapshot["missingTables"]:
                self.fail("EXISTING_DB_INVALID", EXIT_DATABASE,
                          f"已存在的文件不是 Smart Library 数据库（缺少表 {snapshot['missingTables']}）；"
                          f"不会覆盖或初始化，已原样保留：{self.db_path}；如为异常旧库请用 recover.ps1 从备份恢复到新目录")
            db_info.update({"mode": "existing-preserved", **snapshot})
            self.state["dbMode"] = "existing-preserved"
            self.log(f"检测到已有数据库，保持持久化不覆盖：{self.db_path} "
                     f"counts={snapshot['counts']} datasetId={snapshot['datasetId']}")
        else:
            if self.no_init:
                self.fail("DB_MISSING_NO_INIT", EXIT_DATABASE,
                          f"数据库不存在且指定 --no-init（不初始化）：{self.db_path}")
            try:
                from experiments.data.generate_trial import generate_database
                self.db_path.parent.mkdir(parents=True, exist_ok=True)
                self.log("首次启动：生成固定种子 20261228 展示模拟数据（10,000 书目 / 50,000 馆藏 / 20,000 读者 / 300,000 借阅，可能需约一分钟）")
                generated = generate_database(self.db_path, seed=20261228, as_of="2026-11-30T23:59:59+08:00")
                if generated.get("contentHash") != "125105c56d8585d16d518c5f8275e89c1eca594417082db824d7ddff4a9cb604":
                    self.fail("SHOWCASE_SEED_MISMATCH", EXIT_DATABASE, "固定种子规范化内容哈希不匹配；不会覆盖新库，请检查生成器")
                self.log("展示模拟数据生成完成，内容哈希=" + generated["contentHash"])
            except Exception as exc:  # noqa: BLE001
                self.fail("FIXTURE_INIT_FAILED", EXIT_DATABASE,
                          f"从展示固定种子初始化数据库失败：{type(exc).__name__}: {exc}")
            snapshot = self._inspect_db(self.db_path)
            if snapshot["quickCheck"] != "ok" or snapshot["missingTables"]:
                self.fail("FIXTURE_INIT_INVALID", EXIT_DATABASE,
                          f"夹具初始化结果无效：quick_check={snapshot['quickCheck']} "
                          f"missing={snapshot['missingTables']}")
            db_info.update({"mode": "initialized-from-showcase-seed", **snapshot})
            self.state["dbMode"] = "initialized-from-showcase-seed"
            self.log(f"运行库不存在 → 已从固定种子展示数据初始化：{self.db_path} "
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
                # 访问日志关闭：不把查询串/请求路径持久化进日志（脱敏设计）。
                "uvicorn.access": {"handlers": ["file"], "level": "WARNING", "propagate": False},
            },
        }

    def _watch_health(self, open_browser: bool) -> None:
        base = f"http://{self.host}:{self.port}"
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
        self.log(f"启动 Smart Library OS V2 候选包：appRoot={self.app_root} dist={self.dist_dir} "
                 f"db={self.db_path} bind={self.host}:{self.port}")
        if self.host not in LOOPBACK_HOSTS:
            self.fail("NON_LOOPBACK_HOST", EXIT_UNEXPECTED,
                      f"候选包仅允许绑定本机回环地址 127.0.0.1，收到 host={self.host!r}")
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

        os.environ["LIBRARY_DB_PATH"] = str(self.db_path)
        os.environ["APP_DIST_DIR"] = str(self.dist_dir)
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
                access_log=False,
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
    parser = argparse.ArgumentParser(description="Smart Library OS V2 离线候选包本地启动器（仅回环地址）")
    parser.add_argument("--app-root", help="应用根目录（包含 app/、backend/、v2/ui/、dist/）")
    parser.add_argument("--dist", help="静态产物目录（默认 <app-root>/dist）")
    parser.add_argument("--db", help="SQLite 数据库路径（默认 <app-root>/data/library.db）")
    parser.add_argument("--host", default="127.0.0.1", help="监听地址，仅允许 127.0.0.1")
    parser.add_argument("--port", type=int, default=8000, help="监听端口（默认 8000）")
    parser.add_argument("--no-browser", action="store_true", help="就绪后不自动打开浏览器")
    parser.add_argument("--no-init", action="store_true", help="数据库不存在时不初始化（直接失败）")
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
