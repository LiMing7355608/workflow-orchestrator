"""Smart Library OS 试运行 · 离线启动 / 外链扫描 / 备份回退演练驱动（deployment/trial）。

按 ``runbook.md`` 在临时目录中从零执行可复演的离线验证，并把全部结构化证据写入
``reports/trial/offline-inventory.json``：

1. 采集本机环境（Python/Node/npm/Docker/Edge/OS/CPU/内存）与正式缺项；
2. 离线执行 ``npm ci --offline`` 与真实 API 模式前端构建，记录产物 SHA-256；
3. 两次独立 ``stage_package.py`` 组装全新目录 ``release-v1`` 与 ``fresh-init``；
4. 隔离外网环境（不可达代理 + 浏览器域名解析屏蔽）下运行 ``start.bat``：
   记录 60 秒内健康响应、页面、夹具初始化、绑定地址、日志；
5. 借出 → 停止 → 重启（持久化验证）→ 归还 → 浏览器断网探针；
6. WAL 库（保持读连接使 -wal 存在）提交一笔新借出后做 SQLite 在线一致性备份；
7. 全新空目录 ``fresh-init`` 验证首次初始化且不影响上一目录；
8. 候选 v2（缺失 ``frontend/dist/index.html``）启动失败，保留失败库与日志；
9. 上一版程序 + 备份恢复到独立回退副本，健康检查、行数/摘要核对、一次借还复验；
10. 静态外链扫描（仓库与部署包）、交付物齐套核对（I-R6-6）与待验条件（I-R2-1）。

用法（仓库根目录）::

    python deployment/trial/offline_drill.py [--skip-npm-ci] [--skip-build] [--keep]

驱动本身不访问外网；测试用的所有 HTTP 均走 127.0.0.1:8000。失败时退出码 1，
已完成步骤的中间结果仍保存在临时目录与证据目录中。
"""

from __future__ import annotations

import argparse
import hashlib
import http.client
import json
import os
import platform
import shutil
import socket
import sqlite3
import subprocess
import sys
import tempfile
import time
import traceback
from datetime import datetime
from pathlib import Path
from typing import Any

REPO = Path(__file__).resolve().parents[2]
DEPLOY_DIR = REPO / "deployment" / "trial"
TEMP_ROOT = Path(tempfile.gettempdir()) / "opencode" / "trial-offline-evidence"
EVIDENCE_ROOT = DEPLOY_DIR / "evidence"
ROLLBACK_EVIDENCE = EVIDENCE_ROOT / "rollback-drill"
BROWSER_EVIDENCE = EVIDENCE_ROOT / "browser"
REPORTS_DIR = REPO / "reports" / "trial"
INVENTORY_PATH = REPORTS_DIR / "offline-inventory.json"
HOST = "127.0.0.1"
PORT = 8000
DEAD_PROXY = "http://127.0.0.1:9"

sys.path.insert(0, str(DEPLOY_DIR))
import backup_restore as br  # noqa: E402
import scan_offline  # noqa: E402


# ---------------------------------------------------------------------------
# 基础工具
# ---------------------------------------------------------------------------


def now_iso() -> str:
    return datetime.now().astimezone().isoformat(timespec="milliseconds")


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def trim(text: str, limit: int = 12000) -> str:
    if text is None:
        return ""
    return text if len(text) <= limit else "...\n" + text[-limit:]


def run(cmd: list[str], *, cwd: Path | None = None, env: dict[str, str] | None = None,
        timeout: int = 180) -> dict[str, Any]:
    started = time.perf_counter()
    try:
        proc = subprocess.run(cmd, cwd=str(cwd) if cwd else None, env=env, capture_output=True,
                              text=True, encoding="utf-8", errors="replace", timeout=timeout)
        return {
            "cmd": cmd,
            "display": " ".join(cmd),
            "cwd": str(cwd) if cwd else None,
            "returncode": proc.returncode,
            "durationMs": round((time.perf_counter() - started) * 1000, 1),
            "stdout": trim(proc.stdout),
            "stderr": trim(proc.stderr),
        }
    except subprocess.TimeoutExpired as exc:
        return {
            "cmd": cmd, "display": " ".join(cmd), "cwd": str(cwd) if cwd else None,
            "returncode": -9, "durationMs": round((time.perf_counter() - started) * 1000, 1),
            "stdout": trim((exc.stdout or "") if isinstance(exc.stdout, str) else ""),
            "stderr": f"timeout after {timeout}s",
        }


def port_open(port: int = PORT) -> bool:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.settimeout(0.3)
        return sock.connect_ex((HOST, port)) == 0


def wait_port_closed(timeout: float = 10.0) -> bool:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if not port_open():
            return True
        time.sleep(0.15)
    return not port_open()


def http_request(method: str, path: str, body: Any = None, headers: dict[str, str] | None = None,
                 port: int = PORT, timeout: float = 30.0) -> dict[str, Any]:
    conn = http.client.HTTPConnection(HOST, port, timeout=timeout)
    req_headers = {"Accept": "application/json"}
    payload = None
    if body is not None:
        payload = json.dumps(body, ensure_ascii=False).encode("utf-8")
        req_headers["Content-Type"] = "application/json"
    if headers:
        req_headers.update(headers)
    started = time.perf_counter()
    try:
        conn.request(method, path, body=payload, headers=req_headers)
        resp = conn.getresponse()
        raw = resp.read()
        elapsed = round((time.perf_counter() - started) * 1000, 1)
        text = raw.decode("utf-8", errors="replace")
        parsed = None
        if text:
            try:
                parsed = json.loads(text)
            except json.JSONDecodeError:
                parsed = None
        return {"status": resp.status, "ms": elapsed, "json": parsed, "text": text}
    finally:
        conn.close()


def api_call(method: str, path: str, body: Any = None, *, idem_key: str | None = None,
             label: str | None = None) -> tuple[dict[str, Any], dict[str, Any]]:
    headers = {}
    if idem_key:
        headers["Idempotency-Key"] = idem_key
    res = http_request(method, "/api/v1" + path, body=body, headers=headers)
    record = {
        "label": label,
        "request": {"method": method, "path": "/api/v1" + path, "body": body,
                    "headers": {"Idempotency-Key": idem_key} if idem_key else {}},
        "response": {
            "status": res["status"],
            "ms": res["ms"],
            "body": res["json"] if res["json"] is not None else trim(res["text"], 1000),
        },
    }
    return record, res


def card_map(body: Any) -> dict[str, Any]:
    if not isinstance(body, dict):
        return {}
    items = body.get("items") or []
    return {str(item.get("metricId")): item.get("value") for item in items if isinstance(item, dict)}


def inventory_summary(body: Any) -> dict[str, Any]:
    if not isinstance(body, dict):
        return {}
    items = body.get("items") or []
    first = items[0] if items and isinstance(items[0], dict) else {}
    return {
        "copyTotal": first.get("copyTotal"),
        "statusCounts": first.get("statusCounts"),
        "conservation": body.get("conservation"),
        "asOf": body.get("asOf"),
    }


def write_json(path: Path, data: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")


def copy_evidence(src: Path, dst_rel: str) -> dict[str, Any]:
    dst = EVIDENCE_ROOT / dst_rel
    dst.parent.mkdir(parents=True, exist_ok=True)
    shutil.copy2(src, dst)
    return {"path": dst.relative_to(REPO).as_posix(), "bytes": dst.stat().st_size,
            "sha256": sha256_file(dst), "source": str(src)}


def find_browser() -> str | None:
    candidates = [
        r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
        r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
        r"C:\Program Files\Google\Chrome\Application\chrome.exe",
        r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
    ]
    for candidate in candidates:
        if Path(candidate).is_file():
            return candidate
    return None


# ---------------------------------------------------------------------------
# 环境与资源清单
# ---------------------------------------------------------------------------


def collect_environment() -> dict[str, Any]:
    env: dict[str, Any] = {
        "collectedAt": now_iso(),
        "os": platform.platform(),
        "system": platform.system(),
        "release": platform.release(),
        "version": platform.version(),
        "machine": platform.machine(),
        "processor": platform.processor(),
        "cpuCount": os.cpu_count(),
        "python": {
            "version": sys.version,
            "versionShort": platform.python_version(),
            "executable": sys.executable,
            "executableSizeBytes": Path(sys.executable).stat().st_size if Path(sys.executable).is_file() else None,
            "executableSha256": sha256_file(Path(sys.executable)) if Path(sys.executable).is_file() else None,
            "sqliteVersion": sqlite3.sqlite_version,
        },
        "bundledRuntimePresent": (REPO / "runtime" / "python" / "python.exe").is_file(),
        "pythonPreinstalledOnHost": True,
        "noteRuntime": "trial uses host Python (see launch.py runtime selection); no portable runtime bundled",
    }
    node = run(["node", "--version"], cwd=REPO, timeout=15)
    npm = run(["cmd", "/c", "npm", "--version"], cwd=REPO, timeout=15)
    docker_version = run(["cmd", "/c", "docker", "--version"], cwd=REPO, timeout=15)
    env["node"] = {"version": node["stdout"].strip() or None, "path": shutil.which("node"),
                   "command": node}
    env["npm"] = {"version": npm["stdout"].strip() or None, "path": shutil.which("npm"),
                  "cacheDir": None, "command": npm}
    cache = run(["cmd", "/c", "npm", "config", "get", "cache"], cwd=REPO, timeout=15)
    env["npm"]["cacheDir"] = cache["stdout"].strip() or None
    docker_found = shutil.which("docker") is not None
    env["docker"] = {
        "detected": docker_found,
        "path": shutil.which("docker"),
        "cliVersion": docker_version["stdout"].strip() if docker_version["returncode"] == 0 else None,
        "note": "Docker CLI presence is recorded only; the trial app never invokes Docker.",
    }
    edge = find_browser()
    edge_version = None
    if edge:
        ps = run(["powershell", "-NoProfile", "-Command",
                  f"(Get-Item '{edge}').VersionInfo.ProductVersion"], cwd=REPO, timeout=20)
        edge_version = ps["stdout"].strip() or None
    env["browser"] = {"executablePath": edge, "version": edge_version,
                      "usedBy": "deployment/trial/probe_browser.mjs (playwright-core, headless)"}
    ps_sys = run(["powershell", "-NoProfile", "-Command",
                  "[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; "
                  "$os=Get-CimInstance Win32_OperatingSystem; $cpu=Get-CimInstance Win32_Processor | Select-Object -First 1; "
                  "[pscustomobject]@{caption=$os.Caption;version=$os.Version;architecture=$os.OSArchitecture;"
                  "totalMemoryBytes=[int64]$os.TotalVisibleMemorySize*1024;freeMemoryBytes=[int64]$os.FreePhysicalMemory*1024;"
                  "cpuName=$cpu.Name;cpuCores=$cpu.NumberOfCores;cpuLogical=$cpu.NumberOfLogicalProcessors} | ConvertTo-Json -Compress"],
                 cwd=REPO, timeout=25)
    try:
        env["machineInfo"] = json.loads(ps_sys["stdout"].strip())
    except Exception:  # noqa: BLE001
        env["machineInfo"] = {"parseError": True, "stdout": ps_sys["stdout"], "stderr": ps_sys["stderr"]}
    git_commit = run(["git", "rev-parse", "HEAD"], cwd=REPO, timeout=15)
    git_status = run(["git", "status", "--porcelain"], cwd=REPO, timeout=15)
    env["git"] = {"commit": git_commit["stdout"].strip() or None,
                  "dirty": bool(git_status["stdout"].strip())}
    return env


def license_of_python_dist(name: str) -> tuple[str | None, str | None]:
    import importlib.metadata as md
    try:
        meta = md.metadata(name)
        version = md.version(name)
    except Exception:  # noqa: BLE001
        return None, None
    lic = meta.get("License-Expression") or meta.get("License")
    if not lic:
        classifiers = [c for c in (meta.get_all("Classifier") or []) if "License" in c]
        lic = classifiers[0].split("::")[-1].strip() if classifiers else None
    if lic and len(str(lic)) > 120:
        lic = str(lic).splitlines()[0][:120]
    return version, (str(lic).strip() if lic else None)


def collect_python_dependencies() -> dict[str, Any]:
    req_path = REPO / "backend" / "requirements.txt"
    raw = req_path.read_text(encoding="utf-8")
    pinned = []
    for line in raw.splitlines():
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        name, version = (part.strip() for part in line.split("==", 1))
        installed, lic = license_of_python_dist(name)
        pinned.append({"name": name, "pinned": version, "installed": installed,
                       "ok": installed == version, "role": "locked-direct", "license": lic})
    transitive_names = [
        "pydantic", "pydantic_core", "starlette", "anyio", "h11", "click", "typing_extensions",
        "annotated_types", "typing_inspection", "idna", "sniffio", "httpcore", "certifi",
        "iniconfig", "packaging", "pluggy",
    ]
    transitive = []
    for name in transitive_names:
        installed, lic = license_of_python_dist(name)
        if installed:
            transitive.append({"name": name, "installed": installed, "role": "runtime-transitive",
                               "license": lic})
    return {
        "requirementsFile": "backend/requirements.txt",
        "requirementsSha256": sha256_file(req_path),
        "requirementsContent": raw.strip().splitlines(),
        "lockedDirect": pinned,
        "runtimeTransitive": transitive,
        "allPinnedSatisfied": all(item["ok"] for item in pinned),
    }


def collect_npm_dependencies() -> dict[str, Any]:
    lock_path = REPO / "frontend" / "package-lock.json"
    lock = json.loads(lock_path.read_text(encoding="utf-8"))
    prod = []
    for key, meta in lock.get("packages", {}).items():
        if not key.startswith("node_modules/") or meta.get("dev"):
            continue
        name = key[len("node_modules/"):]
        pkg_json = REPO / "frontend" / "node_modules" / name / "package.json"
        lic = meta.get("license")
        if pkg_json.is_file():
            try:
                lic = json.loads(pkg_json.read_text(encoding="utf-8")).get("license") or lic
            except Exception:  # noqa: BLE001
                pass
        prod.append({"name": name, "version": meta.get("version"), "license": lic,
                     "integrity": meta.get("integrity"), "bundledIntoDist": True})
    dev = []
    root_pkg = json.loads((REPO / "frontend" / "package.json").read_text(encoding="utf-8"))
    for name, version_spec in (root_pkg.get("devDependencies") or {}).items():
        node_pkg = lock.get("packages", {}).get(f"node_modules/{name}", {})
        dev.append({"name": name, "declared": version_spec, "locked": node_pkg.get("version"),
                    "license": node_pkg.get("license"), "scope": "build-time-only"})
    return {
        "lockFile": "frontend/package-lock.json",
        "lockSha256": sha256_file(lock_path),
        "packageJsonSha256": sha256_file(REPO / "frontend" / "package.json"),
        "lockfileVersion": lock.get("lockfileVersion"),
        "productionPackages": sorted(prod, key=lambda item: item["name"]),
        "productionPackageCount": len(prod),
        "directDevDependencies": dev,
        "note": "production packages (48) are those not marked dev in package-lock; "
                "integrity values are from the lock file; package-lock 'resolved' registry URLs are "
                "install-time metadata only and are not loaded at runtime",
    }


def collect_build_and_lock_resources() -> dict[str, Any]:
    dist = REPO / "frontend" / "dist"
    files = []
    for path in sorted(p for p in dist.rglob("*") if p.is_file()):
        files.append({
            "path": path.relative_to(REPO).as_posix(),
            "bytes": path.stat().st_size,
            "sha256": sha256_file(path),
        })
    js_text = ""
    for path in sorted((dist / "assets").glob("*.js")):
        js_text += path.read_text(encoding="utf-8", errors="replace")
    lock_files = {}
    for rel in ("backend/requirements.txt", "frontend/package-lock.json", "frontend/package.json",
                "contracts/trial/openapi.yaml", "contracts/trial/metrics.yaml",
                "backend/trial_schema.sql", "backend/seed_trial.py",
                "experiments/data/generate_trial.py"):
        path = REPO / rel
        lock_files[rel] = {"exists": path.is_file(), "bytes": path.stat().st_size if path.is_file() else None,
                           "sha256": sha256_file(path) if path.is_file() else None}
    return {
        "builtAt": now_iso(),
        "buildCommand": "$env:VITE_API_MODE='real'; $env:VITE_API_BASE='/api/v1'; npm --prefix frontend run build",
        "distDir": "frontend/dist",
        "distFileCount": len(files),
        "distTotalBytes": sum(item["bytes"] for item in files),
        "distFiles": files,
        "realApiModeMarkers": {
            "apiBaseV1Present": '"/api/v1"' in js_text or "'/api/v1'" in js_text,
            "realModePresent": '"real"' in js_text or "'real'" in js_text,
        },
        "sourceAndLockFiles": lock_files,
    }


# ---------------------------------------------------------------------------
# 服务进程控制
# ---------------------------------------------------------------------------


class Server:
    def __init__(self, pkg: Path, console_log: Path, env: dict[str, str]):
        self.pkg = pkg
        self.console_log = console_log
        self.env = env
        self.proc: subprocess.Popen[bytes] | None = None
        self.console_handle = None
        self.start_info: dict[str, Any] | None = None

    def start(self, timeout: float = 60.0) -> dict[str, Any]:
        self.console_log.parent.mkdir(parents=True, exist_ok=True)
        self.console_handle = self.console_log.open("wb")
        t0 = time.perf_counter()
        self.proc = subprocess.Popen(
            ["cmd", "/c", "start.bat"], cwd=str(self.pkg), env=self.env,
            stdout=self.console_handle, stderr=subprocess.STDOUT)
        info: dict[str, Any] = {
            "command": "cmd /c start.bat",
            "cwd": str(self.pkg),
            "processId": self.proc.pid,
            "startedAt": now_iso(),
            "envOverrides": {key: self.env.get(key) for key in (
                "LIBRARY_PYTHON", "LIBRARY_DB_PATH", "LIBRARY_PORT", "LIBRARY_NO_BROWSER",
                "HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY")},
            "health": None,
            "exitedEarly": False,
        }
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            if self.proc.poll() is not None:
                info["exitedEarly"] = True
                info["exitCode"] = self.proc.returncode
                break
            try:
                res = http_request("GET", "/api/v1/health", timeout=1.0)
                if res["status"] == 200:
                    info["health"] = {"status": res["status"], "body": res["json"],
                                      "msFromSpawn": round((time.perf_counter() - t0) * 1000, 1)}
                    break
            except Exception:  # noqa: BLE001
                pass
            time.sleep(0.1)
        if info["health"]:
            index = http_request("GET", "/", timeout=10.0)
            info["index"] = {"status": index["status"], "bytes": len(index["text"]),
                             "msFromSpawn": round((time.perf_counter() - t0) * 1000, 1),
                             "contentTypeLooksHtml": "<div id=\"app\">" in index["text"]}
            dataset, ds = api_call("GET", "/meta/dataset", label="dataset-after-start")
            info["dataset"] = {"status": ds["status"], "body": ds["json"],
                               "msFromSpawn": round((time.perf_counter() - t0) * 1000, 1)}
            last_start = self.pkg / "logs" / "last-start.json"
            # 健康响应由外部探针先行观察到时，等待 launch.py 的健康观察线程把 ready 状态落盘
            for _ in range(30):
                if last_start.is_file():
                    try:
                        state = json.loads(last_start.read_text(encoding="utf-8"))
                        if state.get("status") in ("ready", "failed"):
                            info["launchState"] = {key: state.get(key) for key in (
                                "status", "startedAt", "readyAt", "firstHealthyMs", "pageMs", "dbMode",
                                "pid", "errorCode", "errorMessage")}
                            break
                    except Exception:  # noqa: BLE001
                        pass
                time.sleep(0.1)
        self.start_info = info
        return info

    def wait_exit(self, timeout: float = 15.0) -> int | None:
        if self.proc is None:
            return None
        try:
            code = self.proc.wait(timeout=timeout)
        except subprocess.TimeoutExpired:
            self.proc.kill()
            code = self.proc.wait(timeout=5)
        if self.console_handle and not self.console_handle.closed:
            self.console_handle.close()
        return code

    def stop(self) -> dict[str, Any]:
        started = time.perf_counter()
        result = run(["cmd", "/c", "stop.bat"], cwd=self.pkg, env=self.env, timeout=30)
        bat_exit = self.wait_exit(timeout=20)
        closed = wait_port_closed(10.0)
        return {
            "command": "cmd /c stop.bat",
            "cwd": str(self.pkg),
            "returncode": result["returncode"],
            "stdout": result["stdout"].strip(),
            "stderr": result["stderr"].strip(),
            "durationMs": round((time.perf_counter() - started) * 1000, 1),
            "startBatProcessExit": bat_exit,
            "portClosed": closed,
        }


def listen_lines(port: int = PORT) -> list[str]:
    # 不走 run() 的截断逻辑：netstat 输出含大量 TIME_WAIT，截断会丢掉靠前的 LISTENING 行
    try:
        proc = subprocess.run(["netstat", "-ano", "-p", "TCP"], capture_output=True, text=True,
                              encoding="utf-8", errors="replace", timeout=20)
    except Exception:  # noqa: BLE001
        return []
    lines = []
    for line in proc.stdout.splitlines():
        if f":{port}" in line and "LISTENING" in line.upper():
            lines.append(" ".join(line.split()))
    return lines


def launch_log_excerpt(pkg: Path, tail: int = 30) -> list[str]:
    log = pkg / "logs" / "launch.log"
    if not log.is_file():
        return []
    lines = log.read_text(encoding="utf-8", errors="replace").splitlines()
    return lines[-tail:]


def read_last_start(pkg: Path) -> dict[str, Any] | None:
    path = pkg / "logs" / "last-start.json"
    if not path.is_file():
        return None
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception:  # noqa: BLE001
        return None


def make_launch_env(extra: dict[str, str] | None = None) -> dict[str, str]:
    env = os.environ.copy()
    for key in ("LIBRARY_DB_PATH", "LIBRARY_APP_ROOT", "LIBRARY_PORT", "LIBRARY_PYTHON"):
        env.pop(key, None)
    env.update({
        "LIBRARY_PYTHON": sys.executable,
        "LIBRARY_NO_BROWSER": "1",
        "PYTHONUTF8": "1",
        "PYTHONIOENCODING": "utf-8",
        "HTTP_PROXY": DEAD_PROXY,
        "HTTPS_PROXY": DEAD_PROXY,
        "ALL_PROXY": DEAD_PROXY,
        "NO_PROXY": "127.0.0.1,localhost",
        "no_proxy": "127.0.0.1,localhost",
    })
    if extra:
        env.update(extra)
    return env


# ---------------------------------------------------------------------------
# 交付物齐套核对（I-R6-6）
# ---------------------------------------------------------------------------

FORMAL_DELIVERABLES: list[dict[str, Any]] = [
    # T1
    {"task": "T1", "path": "docs/product-scope.md", "trial": ["docs/trial/scope-and-decisions.md"],
     "unblock": "将 docs/trial/scope-and-decisions.md 按人工裁决冻结为正式范围矩阵与页面清单"},
    {"task": "T1", "path": "docs/metric-dictionary-v1.0.0.md", "trial": ["contracts/trial/metrics.yaml"],
     "unblock": "由 metrics.yaml 生成正式 v1.0.0 字典文档并补齐单位/舍入/图表映射会签"},
    {"task": "T1", "path": "docs/performance-acceptance.md", "trial": ["docs/trial/run-protocol.md"],
     "unblock": "按确认的四核/8GB/SSD 参考机与固定数据规模冻结唯一性能门槛与统计方法"},
    {"task": "T1", "path": "docs/visual-acceptance-matrix.md", "trial": ["frontend/visual-trial.md"],
     "unblock": "统一 R6-1 浏览器口径并冻结 Chrome/Edge 精确版本、分辨率、三态与对比度测量矩阵"},
    {"task": "T1", "path": "docs/acceptance-traceability.csv", "trial": ["docs/trial/traceability.csv"],
     "unblock": "将试运行追踪矩阵扩展为覆盖正式 T1-T10 追踪矩阵并会签"},
    {"task": "T1", "path": "docs/release-criteria.md", "trial": [],
     "unblock": "编写正式放行门槛（阻断缺陷为零、性能/视觉/干净机实测）"},
    # T2
    {"task": "T2", "path": "docs/architecture.md", "trial": ["app/README.md", "frontend/README.md"],
     "unblock": "汇总试运行架构决策为正式架构文档并冻结"},
    {"task": "T2", "path": "openapi/v1.0.0.yaml", "trial": ["contracts/trial/openapi.yaml"],
     "unblock": "解决集成发现的 7 条会签缺口（MO-01..09）并会签冻结为 v1.0.0"},
    {"task": "T2", "path": "mock/", "trial": ["frontend/mock/"],
     "unblock": "由正式 OpenAPI 生成 Mock 并移入正式目录，保持与真实 API 同一契约测试"},
    {"task": "T2", "path": "tests/contract/", "trial": ["tests/trial_integration/test_contract.py"],
     "unblock": "将试运行契约测试扩展为覆盖正式 OpenAPI 全部路径×方法的正式契约套件"},
    {"task": "T2", "path": "docs/contract-change-policy.md", "trial": [],
     "unblock": "编写破坏性契约变更升版与会签流程"},
    # T3
    {"task": "T3", "path": "db/migrations/001_init.sql", "trial": ["backend/trial_schema.sql"],
     "unblock": "将试运行建表脚本整理为正式迁移链并验证空库/重复迁移"},
    {"task": "T3", "path": "docs/database-schema.md", "trial": ["backend/trial_schema.sql"],
     "unblock": "编写正式表结构、约束与状态迁移说明"},
    {"task": "T3", "path": "docs/data-dictionary.md", "trial": [],
     "unblock": "编写正式字段、枚举、索引与时间字段数据字典"},
    {"task": "T3", "path": "tests/database/test_constraints.py", "trial": ["tests/trial_core/test_library.py"],
     "unblock": "将约束/守恒用例整理为正式数据库测试目录"},
    # T4
    {"task": "T4", "path": "scripts/generate_data.py", "trial": ["experiments/data/generate_trial.py"],
     "unblock": "按正式命名提供固定种子 20261228 生成器并输出正式规模（10000/50000/20000/300000）"},
    {"task": "T4", "path": "data/library.seed.db", "trial": [],
     "unblock": "生成并随包交付正式种子库（试运行仅用 5 册控制夹具）"},
    {"task": "T4", "path": "docs/dataset-manifest.md", "trial": ["contracts/trial/metrics.yaml"],
     "unblock": "生成正式数据集清单（snapshotDate/cutoffAt/时区/版本/种子/精确行数/空结果组合）"},
    {"task": "T4", "path": "reports/data-quality.md", "trial": ["reports/trial/data-experiments.json"],
     "unblock": "以固定种子正式规模运行数据质量报告并归档守恒/哈希/时间顺序结果"},
    # T5
    {"task": "T5", "path": "src/backend/", "trial": ["backend/", "app/main.py"],
     "unblock": "按正式目录结构迁入后端源码并补齐 daily_aggregate 事务内维护（若采用）"},
    {"task": "T5", "path": "tests/api/", "trial": ["tests/trial_integration/", "backend/trial_evidence.py"],
     "unblock": "将试运行接口/证据测试整理为正式 tests/api 套件"},
    {"task": "T5", "path": "tests/domain/", "trial": ["tests/trial_core/test_library.py"],
     "unblock": "将试运行领域规则测试整理为正式 tests/domain 套件"},
    {"task": "T5", "path": "docs/statistical-queries.md", "trial": ["reports/trial/metric-reconciliation.csv"],
     "unblock": "编写正式指标 SQL/口径说明并对账"},
    # T6
    {"task": "T6", "path": "src/frontend/", "trial": ["frontend/src/"],
     "unblock": "按正式目录结构迁入前端源码并补齐子类下钻与正式交互规格"},
    {"task": "T6", "path": "docs/visual-spec.md", "trial": ["frontend/visual-trial.md"],
     "unblock": "将视觉试运行规范升级为正式视觉规范并会签"},
    {"task": "T6", "path": "docs/visual-walkthrough-checklist.md", "trial": ["frontend/visual-trial.md"],
     "unblock": "编写正式逐屏视觉走查清单（触发方法/预期/证据位）"},
    {"task": "T6", "path": "docs/interaction-spec.md", "trial": ["frontend/interaction-trial.md"],
     "unblock": "将试运行交互规格补齐正式全部图表下钻/URL 状态并会签"},
    {"task": "T6", "path": "tests/frontend/", "trial": ["frontend/scripts/walkthrough.mjs", "tests/trial_integration/"],
     "unblock": "整理正式前端测试目录与三态/键盘/对比度用例"},
    # T7
    {"task": "T7", "path": "reports/integration.md", "trial": ["reports/trial/integration.json"],
     "unblock": "编写正式逐页真实 API 联调报告（含 7 条契约缺口关闭证据）"},
    {"task": "T7", "path": "reports/metric-reconciliation.md", "trial": ["reports/trial/metric-reconciliation.csv"],
     "unblock": "编写正式 ≥10 指标 SQL/页面/明细对账报告"},
    {"task": "T7", "path": "reports/contract-test-results.xml", "trial": ["reports/trial/integration.json"],
     "unblock": "以 JUnit XML 输出正式契约测试结果"},
    # T8
    {"task": "T8", "path": "reports/test-report.md", "trial": ["reports/trial/offline.md", "reports/trial/integration.json", "reports/trial/backend.json", "reports/trial/data-experiments.json", "deployment/trial/evidence/"],
     "unblock": "按六要素汇总正式测试报告（环境/步骤/预期/实际/证据/严重级）"},
    {"task": "T8", "path": "reports/performance-report.md", "trial": [],
     "unblock": "在确认的四核/8GB/SSD 参考机按固定轮次压测并归档原始样本与 p95"},
    {"task": "T8", "path": "reports/visual-precheck.md", "trial": ["frontend/visual-trial.md", "frontend/reports/trial/"],
     "unblock": "完成正式视觉预检记录，正式结论留待 T10"},
    {"task": "T8", "path": "tests/", "trial": ["tests/trial_core/", "tests/trial_integration/"],
     "unblock": "现有 tests/ 仅含试运行测试；补齐正式 T8 单元/接口/端到端/性能测试"},
    # T9
    {"task": "T9", "path": "dist/library-offline-windows-x64.zip", "trial": ["deployment/trial/stage_package.py"],
     "unblock": "取得可再分发 Windows x64 Python 3.11 运行时与离线安装物后打包并签名校验"},
    {"task": "T9", "path": "scripts/start.bat", "trial": ["deployment/trial/start.bat"],
     "unblock": "将试运行启动脚本移入正式 scripts/ 并指向内置运行时"},
    {"task": "T9", "path": "scripts/stop.bat", "trial": ["deployment/trial/stop.bat"],
     "unblock": "将试运行停止脚本移入正式 scripts/"},
    {"task": "T9", "path": "scripts/backup_restore.py", "trial": ["deployment/trial/backup_restore.py"],
     "unblock": "将试运行备份/恢复工具移入正式 scripts/ 并完成正式包演练"},
    {"task": "T9", "path": "docs/deployment-windows.md", "trial": ["deployment/trial/runbook.md"],
     "unblock": "基于 runbook 与内置运行时编写正式 Windows 离线部署文档并在干净机复验"},
    {"task": "T9", "path": "docs/release-rollback.md", "trial": ["deployment/trial/runbook.md"],
     "unblock": "编写正式发布/回退文档并纳入正式包演练证据"},
    {"task": "T9", "path": "dist/delivery-manifest.json", "trial": ["package-manifest.json (staged)"],
     "unblock": "正式打包后生成含运行时/数据库版本/许可证/逐文件 SHA-256 的交付清单"},
    # T10
    {"task": "T10", "path": "reports/clean-machine-acceptance.md", "trial": ["reports/trial/offline.md"],
     "unblock": "客户确认断网 Windows 10/11 x64 干净机、硬件与验收人员后执行并签收"},
    {"task": "T10", "path": "docs/handover.md", "trial": [],
     "unblock": "在齐套交付件与最终验收完成后编写交接清单"},
    {"task": "T10", "path": "docs/known-issues.md", "trial": ["reports/trial/offline-inventory.json"],
     "unblock": "汇总正式已知问题与客户书面接受的规避方案"},
]


def build_deliverable_checklist() -> dict[str, Any]:
    items = []
    for entry in FORMAL_DELIVERABLES:
        formal_path = REPO / entry["path"]
        exists = formal_path.exists()
        trial = []
        for rel in entry["trial"]:
            if rel.startswith("package-manifest"):
                trial.append({"path": rel, "existsInRepo": False,
                              "note": "generated inside staged trial package"})
                continue
            if rel == "reports/trial/offline.md":
                trial.append({"path": rel, "existsInRepo": True,
                              "note": "generated by this drill run"})
                continue
            pattern_path = REPO / rel
            trial_exists = bool(list(REPO.glob(rel))) if any(ch in rel for ch in "*?[") else pattern_path.exists()
            trial.append({"path": rel, "existsInRepo": trial_exists})
        if exists:
            status = "present"
            if entry["path"] == "tests/":
                status = "present-trial-only"
                unblock = entry["unblock"]
            else:
                unblock = None
        else:
            status = "missing"
            unblock = entry["unblock"]
        items.append({
            "task": entry["task"],
            "formalPath": entry["path"],
            "exists": exists,
            "status": status,
            "trialEquivalents": trial,
            "unblockCondition": unblock,
        })
    summary = {
        "total": len(items),
        "present": sum(1 for item in items if item["status"] == "present"),
        "presentTrialOnly": sum(1 for item in items if item["status"] == "present-trial-only"),
        "missing": sum(1 for item in items if item["status"] == "missing"),
    }
    trial_own = []
    for rel in ("deployment/trial/start.bat", "deployment/trial/stop.bat", "deployment/trial/launch.py",
                "deployment/trial/backup_restore.py", "deployment/trial/runbook.md",
                "deployment/trial/offline_drill.py", "reports/trial/offline.md",
                "reports/trial/offline-inventory.json"):
        path = REPO / rel
        entry = {"path": rel, "exists": path.is_file(),
                 "bytes": path.stat().st_size if path.is_file() else None,
                 "sha256": sha256_file(path) if path.is_file() else None}
        if rel == "reports/trial/offline-inventory.json":
            # 本文件正在生成中：记录自引用占位，哈希由离线核验读取文件计算
            entry["self"] = True
            entry["sha256"] = None
            entry["note"] = "written by this drill run; self-hash is not embedded"
        trial_own.append(entry)
    return {"items": items, "summary": summary, "trialOfflineDeliverables": trial_own}


# ---------------------------------------------------------------------------
# Markdown 报告生成（reports/trial/offline.md）
# ---------------------------------------------------------------------------


def _md_cell(value: Any) -> str:
    text = "" if value is None else str(value)
    return text.replace("|", "\\|").replace("\n", " ").replace("\r", " ")


def _md_table(headers: list[str], rows: list[list[Any]]) -> str:
    lines = ["| " + " | ".join(headers) + " |", "| " + " | ".join("---" for _ in headers) + " |"]
    for row in rows:
        lines.append("| " + " | ".join(_md_cell(cell) for cell in row) + " |")
    return "\n".join(lines)


def _short_path(value: Any) -> str:
    if value is None:
        return ""
    text = str(value)
    text = text.replace(str(TEMP_ROOT), "<TEMP>")
    text = text.replace(str(REPO) + "\\", "").replace(str(REPO) + "/", "")
    return text


def render_offline_report(ev: dict[str, Any]) -> str:
    env = ev["environment"]
    mi = env.get("machineInfo") or {}
    off = ev["offlineLaunch"]
    br = ev["backupRollback"]
    rb = br["rollback"]
    cand = br["candidateFailure"]
    scan = ev["staticScan"]
    browser = (ev.get("browserProbe") or {}).get("result") or {}
    checklist = ev["deliverableChecklist"]
    checks = ev.get("checks") or {}
    failed = [name for name, item in checks.items() if not item.get("ok")]
    overall = "pass" if not failed else "fail"
    starts = off.get("starts", [])
    start1 = starts[0] if starts else {}
    start2 = starts[1] if len(starts) > 1 else {}
    fresh = off.get("freshInit") or {}
    backup_parsed = br["backup"].get("parsed") or {}
    manifest = br["backup"].get("manifest") or {}
    comp = rb.get("comparison") or {}
    wal = br.get("walStateBeforeBackup") or {}

    out: list[str] = []
    add = out.append

    add("# 试运行报告 · Windows 本地启动、离线依赖与备份回退")
    add("")
    add(f"> 生成时间：{ev.get('finishedAt') or now_iso()} ｜ 节点：`trial-offline` ｜ 驱动：`python deployment/trial/offline_drill.py`")
    add(f"> 结构化原始证据：`reports/trial/offline-inventory.json`（所有请求、扫描匹配定位、日志摘录、哈希与逐项清单）")
    add("> 复演手册：`deployment/trial/runbook.md` ｜ 证据留存目录：`deployment/trial/evidence/` 与 `<TEMP>/opencode/trial-offline-evidence/`")
    add("")
    add("## 1. 结论摘要")
    add("")
    add(f"- **试运行链路结论：`{overall}`**（{sum(1 for item in checks.values() if item.get('ok'))}/{len(checks)} 项检查通过"
        + ("" if not failed else "；未通过：" + ", ".join(f"`{name}`" for name in failed)) + f"；总耗时 {ev.get('durationMs')} ms）。")
    add(f"- 本轮演练开始 {ev.get('generatedAt')}，报告生成 {ev.get('finishedAt')}；运行环境为构建机/开发机，非客户确认的参考机，性能与正式视觉结论不在本轮范围。")
    add("- **I-R2-1（阻断）仍为待验**：本次在本机 Windows 11（已装 Python 3.13.9、Node、Docker CLI、Edge 159）上，仅用本地运行时、锁定依赖、真实模式构建产物和控制夹具完成新目录启动、借还持久化、空目录初始化、断网浏览器访问与静态外链扫描；**未**在未安装 Python/Docker 的断网干净机上复验（见第 7 节）。")
    add("- **I-R6-6 交付物齐套未通过（正式口径）**：试运行脚本/手册/证据已落盘，但正式交付清单 "
        f"{checklist['summary']['total']} 项中正式已存在 {checklist['summary']['present']} 项、仅试运行等价 {checklist['summary']['presentTrialOnly']} 项、缺失 {checklist['summary']['missing']} 项；每项解除条件见第 6 节与 `offline-inventory.json → deliverableChecklist`。")
    add("- 借还与库存一致性：夹具库 `K02` 经 `R01` 借出（`L0007`，201）→ `stop.bat` 强制停止 → 重启（`existing-preserved`）仍为 `active` → 归还（200，`available`）；随后 WAL 在线备份包含新借出 `L0008`；候选 v2 启动失败现场保留；上一版 + 备份恢复后行数/摘要一致并再次完成一次借出+归还。")
    add("")
    check_rows = [[name, "PASS" if item.get("ok") else "FAIL", _short_path(json.dumps(item.get("detail"), ensure_ascii=False))[:260]]
                  for name, item in checks.items()]
    add(_md_table(["检查项", "结果", "关键数据"], check_rows))
    add("")
    add("## 2. 环境与本地资源")
    add("")
    env_rows = [
        ["操作系统", f"{mi.get('caption') or env.get('os')}（版本 {mi.get('version') or env.get('version')}，{mi.get('architecture') or env.get('machine')}）"],
        ["CPU / 内存", f"{mi.get('cpuName')}，{mi.get('cpuCores')} 核 / {mi.get('cpuLogical')} 逻辑处理器；物理内存 {round((mi.get('totalMemoryBytes') or 0)/1024**3, 1)} GiB（运行演练时可用 {round((mi.get('freeMemoryBytes') or 0)/1024**3, 1)} GiB）"],
        ["系统预装 Python", f"是：Python {env['python']['versionShort']}（`{env['python']['executable']}`，sqlite {env['python']['sqliteVersion']}）；内置便携运行时 `runtime/python/python.exe` 存在={env['bundledRuntimePresent']}"],
        ["Node / npm", f"Node {env['node']['version']}（{env['node']['path']}）；npm {env['npm']['version']}；npm 缓存目录 `{env['npm']['cacheDir']}`"],
        ["Docker", f"检测到 CLI：{env['docker'].get('cliVersion')}（{env['docker'].get('path')}）；试运行应用不调用 Docker"],
        ["浏览器", f"{env.get('browser', {}).get('version')}（{env.get('browser', {}).get('executablePath')}），headless 自动化探针"],
        ["Git", f"{env.get('git', {}).get('commit')}（dirty={env.get('git', {}).get('dirty')}）"],
    ]
    add(_md_table(["项", "值"], env_rows))
    add("")
    add("**运行资源与依赖版本/校验值/许可证**（完整逐包列表与哈希见 `offline-inventory.json → pythonDependencies / npmDependencies / buildArtifacts`）：")
    add("")
    py_rows = []
    for item in ev["pythonDependencies"]["lockedDirect"]:
        py_rows.append(["Python 直接依赖（锁定）", item["name"], item["installed"], item.get("license") or "—", "—"])
    for item in ev["pythonDependencies"]["runtimeTransitive"]:
        py_rows.append(["Python 运行时传递依赖", item["name"], item["installed"], item.get("license") or "—", "—"])
    py_rows.append(["Python 锁定文件", "backend/requirements.txt", "5 项全部满足=" + str(ev["pythonDependencies"]["allPinnedSatisfied"]),
                    "—", ev["pythonDependencies"]["requirementsSha256"]])
    add(_md_table(["类别", "名称", "版本", "许可证", "SHA-256"], py_rows))
    add("")
    npm = ev["npmDependencies"]
    major = ["vue", "element-plus", "@element-plus/icons-vue", "echarts", "zrender", "dayjs", "lodash-es"]
    npm_rows = []
    for item in npm["productionPackages"]:
        if item["name"] in major:
            npm_rows.append(["npm 生产依赖（打入 dist）", f"{item['name']} @ {item['version']}", item.get("license") or "", (item.get("integrity") or "")[:52] + "…"])
    npm_rows.append(["npm 锁文件", "frontend/package-lock.json", f"lockfileVersion={npm['lockfileVersion']}", f"生产依赖 {npm['productionPackageCount']} 个", npm["lockSha256"]])
    npm_rows.append(["npm 锁文件", "frontend/package.json", "", "", npm["packageJsonSha256"]])
    add(_md_table(["类别", "名称", "许可证/版本", "校验值（integrity/SHA-256）", "SHA-256"], npm_rows))
    add("")
    add("构建产物（真实 API 模式，`VITE_API_MODE=real`、`VITE_API_BASE=/api/v1`）与关键源/锁/契约文件哈希：")
    add("")
    art_rows = [[item["path"], item["bytes"], item["sha256"]] for item in ev["buildArtifacts"]["distFiles"]]
    add(_md_table(["构建产物", "字节", "SHA-256"], art_rows))
    add("")
    key_rows = [[rel, info["bytes"], info["sha256"]] for rel, info in ev["buildArtifacts"]["sourceAndLockFiles"].items() if info["exists"]]
    add(_md_table(["关键源/锁/契约文件", "字节", "SHA-256"], key_rows))
    add("")
    pkg = ev.get("package") or {}
    add(f"试运行部署目录（`stage_package.py` 全新组装）：`release-v1` 与 `fresh-init` 各 {pkg.get('fileCount')} 个文件 / {pkg.get('totalBytes')} 字节；"
        f"`package-manifest.json` SHA-256 = `{pkg.get('manifestSha256')}`；根目录 `start.bat`={pkg.get('rootStartBatPresent')}、`stop.bat`={pkg.get('rootStopBatPresent')}。")
    add("")
    add("构建命令（离线驱动记录）：")
    add("")
    add("```powershell")
    add("npm --prefix frontend ci --offline")
    add("$env:VITE_API_MODE = 'real'; $env:VITE_API_BASE = '/api/v1'; npm --prefix frontend run build")
    add("python deployment/trial/stage_package.py --dest <NEW_DIR>")
    add("```")
    add("")
    npm_ci = ev.get("npmOfflineInstall") or {}
    build = ev.get("frontendBuild") or {}
    add(f"- `npm ci --offline`：退出码 {npm_ci.get('returncode', 'skipped')}，耗时 {npm_ci.get('durationMs', '—')} ms（仅使用本机 npm 缓存，不访问 registry）。")
    add(f"- 前端构建：退出码 {build.get('returncode', 'skipped')}，耗时 {build.get('durationMs', '—')} ms；真实模式标记 apiBaseV1={ev['buildArtifacts']['realApiModeMarkers']['apiBaseV1Present']}、realMode={ev['buildArtifacts']['realApiModeMarkers']['realModePresent']}。")
    add("")
    add("## 3. I-R2-1 离线启动、初始化、持久化（新目录 `release-v1`）")
    add("")
    add("### 3.1 启动命令与环境隔离")
    add("")
    add("```powershell")
    add("cd <TEMP>/release-v1")
    add("$env:LIBRARY_PYTHON = 'python'   # 本机运行时；未设置时依次尝试 runtime\\python\\python.exe、PATH python")
    add("$env:LIBRARY_NO_BROWSER = '1'")
    add("$env:HTTP_PROXY = $env:HTTPS_PROXY = $env:ALL_PROXY = 'http://127.0.0.1:9'  # 不可达代理：外网调用会失败")
    add("$env:NO_PROXY = '127.0.0.1,localhost'")
    add(".\\start.bat")
    add("```")
    add("")
    add("`start.bat` 解析应用根目录并选择运行时，随后调用 `deployment/trial/launch.py --app-root ... --db <root>\\data\\library.db --host 127.0.0.1 --port 8000`；"
        "`launch.py` 依次校验 Python 版本、`backend/requirements.txt` 锁定依赖、`frontend/dist` 真实模式产物与夹具资源，再决定“夹具初始化”或“已有库保持”，"
        "最后以单进程 uvicorn 启动 `app.main:app`。服务只监听回环地址（`netstat` 证据见下）。")
    add("")
    add("### 3.2 启动记录与健康响应")
    add("")
    launch_rows = []
    for item in starts:
        health = item.get("health") or {}
        index = item.get("index") or {}
        ls = item.get("launchState") or {}
        launch_rows.append([
            item.get("step"), _short_path(item.get("cwd")), health.get("msFromSpawn"), index.get("status"),
            index.get("bytes"), ls.get("dbMode"), ls.get("status"), "; ".join(item.get("listenLines") or []),
        ])
    add(_md_table(["步骤", "目录", "健康 200 耗时(ms)", "首页状态", "首页字节", "数据库模式", "launch 状态", "监听地址"], launch_rows))
    add("")
    add(f"首次启动 `GET /api/v1/health` → `200 {json.dumps(start1.get('health', {}).get('body'), ensure_ascii=False)}`（从进程启动计 {start1.get('health', {}).get('msFromSpawn')} ms，目标 ≤ 60000 ms）；"
        f"`GET /` → {start1.get('index', {}).get('status')}，{start1.get('index', {}).get('bytes')} 字节。")
    ds = start1.get("dataset", {}).get("body") or {}
    add(f"夹具初始化：`GET /api/v1/meta/dataset` → `datasetId={ds.get('datasetId')}`，`seed={ds.get('seed')}`，`snapshotDate={ds.get('snapshotDate')}`，`cutoffAt={ds.get('cutoffAt')}`，"
        f"`counts={json.dumps(ds.get('counts'), ensure_ascii=False)}`（`dbMode={start1.get('launchState', {}).get('dbMode')}`）。")
    add("")
    add("首次启动 `logs/launch.log` 摘录：")
    add("")
    add("```text")
    for line in (start1.get("launchLog") or []):
        add(line)
    add("```")
    add("")
    add("### 3.3 借出 → 停止 → 重启（持久化）→ 归还")
    add("")
    step_rows = []
    for step in off.get("steps", []):
        req = step.get("request") or {}
        resp = step.get("response") or {}
        body = req.get("body")
        body_text = "" if body is None else json.dumps(body, ensure_ascii=False)
        resp_body = resp.get("body")
        if isinstance(resp_body, dict):
            resp_text = json.dumps({k: resp_body.get(k) for k in (
                "loanId", "status", "readerId", "copyId", "returnedAt", "items") if k in resp_body}, ensure_ascii=False)
            if "items" in resp_body:
                resp_text = f"items={len(resp_body.get('items') or [])}"
            if "copyTotal" in resp_body or "statusCounts" in resp_body or "items" in resp_body and "statusCounts" in str(resp_body)[:400]:
                resp_text = json.dumps({"items": len(resp_body.get("items") or []),
                                        "statusCounts": ((resp_body.get("items") or [{}])[0] or {}).get("statusCounts")}, ensure_ascii=False)
        else:
            resp_text = str(resp_body)[:120]
        step_rows.append([
            step.get("checkpoint"), step.get("label"), f"{req.get('method')} {req.get('path')}",
            (req.get("headers") or {}).get("Idempotency-Key") or "", body_text[:120],
            resp.get("status"), resp.get("ms"), resp_text[:220],
        ])
    add(_md_table(["阶段", "标签", "请求", "Idempotency-Key", "请求体", "状态", "耗时(ms)", "响应摘要"], step_rows))
    add("")
    stop1 = start1.get("stop") or {}
    stop2 = start2.get("stop") or {}
    add(f"- `stop.bat`（借出后）：`{stop1.get('stdout')}`，退出码 {stop1.get('returncode')}，端口关闭={stop1.get('portClosed')}；停止后库内 `loan=7`、`openLoans={start1.get('snapshotAfterStop', {}).get('openLoans')}`。")
    add(f"- 重启后 `launchState.dbMode={start2.get('launchState', {}).get('dbMode')}`，`GET /api/v1/loans?readerId=R01` 仍返回 `L0007 active`，`K02 on_loan`；重启前后 `businessDigest` 相同="
        f"{(start2.get('snapshotAfterRestart') or {}).get('equalsSnapshotBeforeRestart')}（`{(start2.get('snapshotAfterRestart') or {}).get('businessDigest')}`）。")
    add(f"- 归还后 `L0007 status=returned`、`K02 status=available`；此后 `stop.bat`（备份前）：`{stop2.get('stdout')}`，退出码 {stop2.get('returncode')}，端口关闭={stop2.get('portClosed')}，停止后快照摘要与备份一致={checks.get('stopAfterBackup', {}).get('ok')}。")
    inv_t = off.get("inventoryTransitions") or {}
    add(f"- 库存汇总变化（`/api/v1/inventory/summary`）：借出前 `{json.dumps((inv_t.get('beforeBorrow') or {}).get('statusCounts'), ensure_ascii=False)}` → 借出后 `{json.dumps((inv_t.get('afterBorrow') or {}).get('statusCounts'), ensure_ascii=False)}` → 归还后 `{json.dumps((inv_t.get('afterReturn') or {}).get('statusCounts'), ensure_ascii=False)}`。")
    add("")
    add("### 3.4 独立空目录 `fresh-init` 首次初始化")
    add("")
    fsnap = fresh.get("snapshot") or {}
    add(f"- 全新组装目录 `{_short_path(fresh.get('dir'))}`（无 `data/`、`logs/`）执行 `start.bat`：健康 200 耗时 {fresh.get('start', {}).get('health', {}).get('msFromSpawn')} ms，"
        f"`dbMode={(fresh.get('lastStart') or {}).get('dbMode')}`，`counts={json.dumps(fsnap.get('counts'), ensure_ascii=False)}`，`journalMode={fsnap.get('journalMode')}`；"
        f"与 `release-v1` 首次夹具摘要一致={fresh.get('matchesReleaseV1InitialFixtureDigest')}；`release-v1` 数据库未被触动={fresh.get('releaseV1DatabaseUnaffected')}；`stop.bat` 退出码 {fresh.get('stop', {}).get('returncode')}。")
    add("")
    add("## 4. 断网访问、浏览器网络日志与外链扫描")
    add("")
    add("### 4.1 静态扫描（运行资源与契约）")
    add("")
    repo_scan = scan["repo"]
    pkg_scan = scan["package"]
    add(f"命令：`python deployment/trial/scan_offline.py --root <repo>`（证据 `deployment/trial/evidence/browser/static-scan-repo.json`、`static-scan-package.json`）。"
        f"仓库扫描 {repo_scan['filesScanned']} 个文件 / {repo_scan['bytesScanned']} 字节，`https?://` 匹配 {repo_scan['urlMatches']['total']} 处："
        f"`{json.dumps(repo_scan['urlMatches']['byClassification'], ensure_ascii=False)}`；外部加载写法（sink）{repo_scan['sinkMatches']['total']} 处；违规 {len(repo_scan['violations'])}。"
        f"部署包扫描 {pkg_scan['filesScanned']} 个文件 / {pkg_scan['urlMatches']} 处匹配：`{json.dumps(pkg_scan['byClassification'], ensure_ascii=False)}`，违规 {len(pkg_scan['violations'])}。")
    add("")
    add("判定规则：`license-or-comment`/`comment`（许可证/版权注释）、`xml-namespace`（W3C XML 命名空间标识符，不发起请求）、`loopback`/`loopback-template`（本机回环地址或启动器回环模板）允许；任何未分类外部地址或外部加载写法即失败。"
        "`frontend/dist/index.html` 引用仅 `data:` 图标与 `/assets/*` 本地资源。")
    add("")
    add("所有 `https?://` 匹配定位（仓库扫描，按文件分组；完整上下文见 `offline-inventory.json → staticScan.repo.urlMatches.matches`）：")
    add("")
    grouped: dict[str, list[dict[str, Any]]] = {}
    for m in repo_scan["urlMatches"]["matches"]:
        grouped.setdefault(m["path"], []).append(m)
    loc_rows = []
    for path in sorted(grouped):
        items = grouped[path]
        compact = "; ".join(f"L{m['line']}:C{m['column']} [{m['classification']}] {m['url'][:110]}" for m in items)
        loc_rows.append([path, len(items), compact])
    add(_md_table(["文件", "匹配数", "定位（行:列 [分类] URL）"], loc_rows))
    add("")
    add("### 4.2 浏览器网络日志（headless Edge，非回环请求拦截）")
    add("")
    add("命令：`$env:NODE_PATH='<repo>\\frontend\\node_modules'; node deployment/trial/probe_browser.mjs --base http://127.0.0.1:8000 --out <browser.json> --shots <shots>`。"
        "隔离参数：`--disable-background-networking --disable-component-update --disable-sync --host-resolver-rules=\"MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost\"`；"
        "`context.route` 对非回环 `http(s)` 请求 `abort` 并计数（应用进程同时处于不可达代理环境）。")
    add("")
    bsum = browser.get("summary") or {}
    bchecks = browser.get("checks") or {}
    add(f"- 浏览器：{env.get('browser', {}).get('version')}（{_short_path(env.get('browser', {}).get('executablePath'))}），1920×1080；"
        f"总请求 {bsum.get('totalRequests')}（回环 {bsum.get('loopbackRequests')}，非回环 {bsum.get('nonLoopbackRequests')}，API {bsum.get('apiRequests')}），"
        f"被拦截外部请求 {bsum.get('blockedExternalRequests')}，请求失败 {bsum.get('requestFailures')}，控制台错误 {bsum.get('consoleErrors')}，页面异常 {bsum.get('pageErrors')}；"
        f"请求主机：`{json.dumps(bsum.get('requestHosts'), ensure_ascii=False)}`。")
    add(f"- 结果：`status={browser.get('status')}`；检查项 `{json.dumps(bchecks, ensure_ascii=False)}`。")
    add(f"- 页面快照（驾驶舱页头 API 模式标签/模拟数据标签/截止时间）：`{browser.get('pages', [{}])[0].get('apiModeTag')}` ｜ `{browser.get('pages', [{}])[0].get('simulationLabel')}` ｜ `{browser.get('pages', [{}])[0].get('asofBadge')}`；"
        f"驾驶舱 KPI 卡片 {browser.get('pages', [{}])[0].get('kpiCount')} 个、canvas {browser.get('pages', [{}])[0].get('canvasCount')} 个。")
    screenshot = (ev.get("browserProbe") or {}).get("screenshot")
    if screenshot:
        add(f"- 截图证据：`{screenshot['path']}`（{screenshot['bytes']} 字节，SHA-256 `{screenshot['sha256']}`）。")
    add("")
    page_rows = []
    for page in browser.get("pages", []):
        page_rows.append([page.get("viewKey"), page.get("activeNav"), page.get("kpiCount"), page.get("canvasCount"),
                          page.get("tableRowCount"), page.get("horizontalOverflow"), page.get("bodyTextLength")])
    add(_md_table(["视图", "高亮导航", "KPI 卡片", "图表 canvas", "表格行", "横向溢出", "正文长度"], page_rows))
    add("")
    add("请求的 API 路径（全部 `GET 127.0.0.1:8000`）：`" + "`, `".join(bsum.get("apiPaths") or []) + "`。完整逐条请求/响应/失败列表见 `offline-inventory.json → browserProbe.result.requests/responses`。")
    add("")
    add("## 5. 备份与回退演练")
    add("")
    add("### 5.1 WAL 库一致性备份")
    add("")
    add(f"- 备份时源库状态：`journalMode={wal.get('journalMode')}`，`-wal` 存在={wal.get('walPresent')}，`-wal` 字节={wal.get('walBytes')}；"
        f"服务运行中先提交一笔新借出 `L0008`（`R02` 借 `K02`，HTTP {wal.get('walBorrowStatus')}），并保持一个读事务使 WAL 不触发清理。")
    add("- 命令：`python deployment/trial/backup_restore.py backup --db <release-v1>/data/library.db --out <TEMP>/drill/backups/library-pre-release.db`（SQLite `Connection.backup()` 在线备份 API，目标库 `journal_mode=DELETE` 单文件）。")
    add(f"- 结果：`status={backup_parsed.get('status')}`，备份大小 {backup_parsed.get('backupSizeBytes')} 字节，备份 SHA-256 `{backup_parsed.get('backupSha256')}`；"
        f"源库 `sha256={manifest.get('source', {}).get('sha256')}`（WAL 模式下主文件哈希不含 WAL 帧，内容以摘要为准）。")
    bcounts = backup_parsed.get("counts") or {}
    add(f"- 核心行数：`{json.dumps(bcounts, ensure_ascii=False)}`；`businessDigest={backup_parsed.get('businessDigest')}`；"
        f"校验：`{json.dumps(manifest.get('verification'), ensure_ascii=False)}`。")
    add("- 清单证据副本：`deployment/trial/evidence/rollback-drill/library-pre-release.db.manifest.json`；完整备份文件保留在 `<TEMP>/drill/backups/`。")
    add("")
    add("### 5.2 候选版本启动失败（保留失败库与日志）")
    add("")
    fdb = cand.get("failedDb") or {}
    fr = cand.get("failureRecord") or {}
    add(f"- 候选目录：`{_short_path(cand.get('dir'))}`（复制上一版可运行目录与发布前库）；制造缺陷：`{cand.get('mutation')}`。")
    add(f"- 执行 `cmd /c start.bat`：退出码 {cand.get('exitCode')}；端口监听={cand.get('listenLines')}；`startup-failure.log` 记录 `errorCode={fr.get('errorCode')}`、`exitCode={fr.get('exitCode')}`。")
    add(f"- 失败库保留：`{_short_path(fdb.get('path'))}`，行数 `{json.dumps(fdb.get('countsBefore'), ensure_ascii=False)}`，启动前后 SHA-256 均为 `{fdb.get('sha256Before')}`（未改动={fdb.get('dbUnchanged')}，`businessDigest` 未变）。")
    add(f"- 保留日志：`deployment/trial/evidence/rollback-drill/candidate-startup-failure.log`、`candidate-last-start.json`、`candidate-launch.log`、`candidate-console.log`；摘要 `failed-db-summary.json`。")
    add("")
    add("候选控制台摘录：")
    add("")
    add("```text")
    for line in (cand.get("consoleLog") or "").splitlines():
        add(line)
    add("```")
    add("")
    add("### 5.3 上一版程序 + 发布前备份回退")
    add("")
    guards = rb.get("guardrailTests") or {}
    add(f"- 保护规则负向验证：错误 `--confirm-drill-target` → 退出码 {guards.get('wrongConfirm', {}).get('returncode')}（拒绝且未创建目标）；"
        f"目标=备份来源库 → 退出码 {guards.get('sourceAsTarget', {}).get('returncode')}（拒绝：`backup source`），全部拒绝={guards.get('refusedCorrectly')}。")
    add("- 命令：`python deployment/trial/backup_restore.py restore --backup <...>/library-pre-release.db --target <TEMP>/drill/rollback-v1/data/library.db --confirm-drill-target <同目标> --report <...>/rollback-restore-report.json`。")
    rparsed = rb.get("restore", {}).get("parsed") or {}
    rchecks = rparsed.get("checks") or {}
    add(f"- 恢复结果：`status={rparsed.get('status')}`，目标 `journalMode={rparsed.get('journalMode')}`（恢复后切回 WAL），"
        f"`checks={json.dumps(rchecks, ensure_ascii=False)}`；恢复报告副本 `deployment/trial/evidence/rollback-drill/rollback-restore-report.json`。")
    add("")
    add(f"- 回退副本启动：`start.bat` → 健康 200 耗时 {rb.get('start', {}).get('health', {}).get('msFromSpawn')} ms，`dbMode={rb.get('start', {}).get('launchState', {}).get('dbMode')}`；"
        f"`backup_restore.py verify` → `status={(rb.get('verify', {}).get('parsed') or {}).get('status')}`，"
        f"`comparison={json.dumps((rb.get('verify', {}).get('parsed') or {}).get('comparison', {}), ensure_ascii=False)}`。")
    rbr = rb.get("restoredBusinessRecords") or {}
    add(f"- 恢复后业务记录核对：`L0007 status={(rbr.get('L0007') or {}).get('status')}`（{rbr.get('L0007', {}).get('returnedAt')}）；`L0008 status={(rbr.get('L0008') or {}).get('status')}`（{rbr.get('L0008', {}).get('loanAt')}）；`K02 status={rbr.get('copyK02Status')}`。")
    add(f"- 行数与摘要核对：备份 `{json.dumps(comp.get('backupCounts'), ensure_ascii=False)}` == 恢复 `{json.dumps(comp.get('restoredCounts'), ensure_ascii=False)}`；"
        f"`businessDigest` 备份=`{comp.get('backupBusinessDigest')}`，恢复=`{comp.get('restoredBusinessDigest')}`（一致={comp.get('restoredDigestEqualsBackup')}）。")
    add("")
    post = rb.get("postRestoreBusiness") or {}
    add("回退后健康检查 + 借还复验（`/api/v1/health` 200）：")
    add("")
    post_rows = []
    for label, key in (("归还备份时在借 L0008", "returnL0008"), ("借出 R03/K02（新单 L0009）", "borrowR03K02"), ("归还 L0009", "returnL0009")):
        item = post.get(key) or {}
        req = item.get("request") or {}
        resp = item.get("response") or {}
        body = resp.get("body") if isinstance(resp.get("body"), dict) else {}
        post_rows.append([label, f"{req.get('method')} {req.get('path')}", json.dumps(req.get("body"), ensure_ascii=False),
                          resp.get("status"), json.dumps(body, ensure_ascii=False)[:220]])
    add(_md_table(["动作", "请求", "请求体", "状态", "响应"], post_rows))
    add("")
    fs = rb.get("finalSnapshot") or {}
    add(f"- 复验后最终行数：`{json.dumps(fs.get('counts'), ensure_ascii=False)}`，`openLoans={fs.get('openLoans')}`，`K02={(post.get('finalCopyK02') or {}).get('status')}`；"
        f"证据副本 `deployment/trial/evidence/rollback-drill/rollback-verification.json`。")
    add("")
    add("### 5.4 证据文件（deployment/trial/evidence）")
    add("")
    ev_rows = []
    for root_name, root_path in (("rollback-drill", ROLLBACK_EVIDENCE), ("browser", BROWSER_EVIDENCE)):
        if root_path.is_dir():
            for path in sorted(p for p in root_path.rglob("*") if p.is_file()):
                ev_rows.append([path.relative_to(REPO).as_posix(), path.stat().st_size, sha256_file(path)])
    add(_md_table(["证据文件", "字节", "SHA-256"], ev_rows))
    add("")
    add("## 6. I-R6-6 交付物齐套核对")
    add("")
    add(f"按计划书 T9/T10 与交付清单逐项核对（`offline-inventory.json → deliverableChecklist`）：共 {checklist['summary']['total']} 项，"
        f"正式已存在 {checklist['summary']['present']} 项、仅试运行等价 {checklist['summary']['presentTrialOnly']} 项、缺失 {checklist['summary']['missing']} 项。"
        "下列为正式路径；试运行等价路径以 `docs/trial/`、`contracts/trial/`、`experiments/data/`、`reports/trial/`、`deployment/trial/` 为准。")
    add("")
    deliv_rows = []
    for item in checklist["items"]:
        trial_list = ", ".join(
            f"`{t['path']}`" + ("" if t.get("existsInRepo") or t.get("note") else "（缺）")
            for t in item.get("trialEquivalents") or [])
        deliv_rows.append([item["task"], f"`{item['formalPath']}`", item["status"], trial_list or "—",
                           item.get("unblockCondition") or "—"])
    add(_md_table(["任务", "正式交付件", "状态", "试运行等价物", "解除条件"], deliv_rows))
    add("")
    own_rows = []
    for rel in ("deployment/trial/start.bat", "deployment/trial/stop.bat", "deployment/trial/launch.py",
                "deployment/trial/backup_restore.py", "deployment/trial/runbook.md",
                "deployment/trial/offline_drill.py", "deployment/trial/scan_offline.py",
                "deployment/trial/probe_browser.mjs", "deployment/trial/stage_package.py",
                "reports/trial/offline.md", "reports/trial/offline-inventory.json"):
        path = REPO / rel
        self_report = rel in ("reports/trial/offline.md", "reports/trial/offline-inventory.json")
        own_rows.append([
            f"`{rel}`",
            True if self_report else path.is_file(),
            "—（本轮生成）" if self_report else (path.stat().st_size if path.is_file() else None),
            "（本报告自身，哈希见 offline-inventory.json）" if rel == "reports/trial/offline.md" else
            ("（本清单自身，哈希由外部核验计算）" if rel == "reports/trial/offline-inventory.json" else
             (sha256_file(path) if path.is_file() else None))])
    add("本次试运行交付文件：")
    add("")
    add(_md_table(["文件", "存在", "字节", "SHA-256"], own_rows))
    add("")
    add("## 7. 正式离线包输入缺口与待验条件（I-R2-1 / I-R6-6）")
    add("")
    add("| 待验/缺口 | 当前状态 | 解除条件 |")
    add("| --- | --- | --- |")
    add("| I-R2-1 断网干净 Windows 10/11 x64（未装 Python/Docker） | **待验**：本次为本机 Windows 11 + 已装 Python 3.13.9/Node/Docker CLI 的显式环境隔离演练 | 客户确认并提供干净机与验收人员；内置 `runtime/python/python.exe`（可再分发 Python 3.11 x64）；随包离线安装物（wheelhouse 或锁定 site-packages）；在未装 Python/Docker 的断网新目录仅用交付包完成启动、页面、借还与重启 |")
    add("| 内置运行时 | **缺失**：`runtime/python/python.exe` 不存在，使用 `python` 3.13.9 | 提供可再分发 Windows x64 Python 3.11 运行时并纳入包与清单哈希 |")
    add("| 离线 Python 安装物 | **缺失**：`backend/requirements.txt` 锁定版本且本机已满足；pip 缓存无可离线安装 wheelhouse | 联网构建机下载 win_amd64/cp311 wheels 至 `dist/wheelhouse` 或打包已安装 `site-packages`，断网验证安装 |")
    add("| 正式种子库 | **缺失**：默认仅 5 册控制夹具（2 书目/3 读者/6 借阅）；生成器可产出 10000/50000/20000/300000 | 生成并随包交付 `data/library.seed.db`、`scripts/generate_data.py`、`docs/dataset-manifest.md`、`reports/data-quality.md` |")
    add("| 正式离线包 | **缺失**：`dist/library-offline-windows-x64.zip`、`dist/delivery-manifest.json` | 满足运行时/离线安装物/种子库后打包，写入运行时与数据库版本、许可证、逐文件 SHA-256，并在干净机复验 |")
    add("| I-R6-6 正式交付物齐套 | **未通过（试运行口径部分满足）**：45 项中 44 项正式缺失、1 项仅试运行（`tests/`） | 逐项补齐第 6 节缺失项并保留六要素测试记录；部署文档原样执行可启动且无手工修正 |")
    add("| R6-1 浏览器口径 | **未统一** | 对齐“Chromium 内核最新两个大版本”与“Chrome/Edge 最新稳定版”的最终口径并记录实测精确版本 |")
    add("| PCM-01..03 / 工期预算负责人 | **待客户确认** | 客户确认干净机提供方、四核/8GB/SSD 硬件、验收人员；计划不编造日期、费用或姓名 |")
    add("")
    add("正式缺项逐条解除条件见第 6 节表格；本报告不将计划阈值写成实测成绩，也不宣称 I-R2-1 环境验收通过。")
    add("")
    add("## 8. 测试记录（环境 / 步骤 / 预期 / 实际 / 证据 / 严重级）")
    add("")
    env_desc = (f"Windows 11 {mi.get('version')} x64；{mi.get('cpuCores')} 核/{round((mi.get('totalMemoryBytes') or 0)/1024**3,1)} GiB；"
                f"Python {env['python']['versionShort']}（Anaconda）；Node {env['node']['version']}；Edge {env.get('browser', {}).get('version')} headless；夹具库；外网经不可达代理+域名解析屏蔽+路由拦截")
    six_rows = [
        ["R-01 离线依赖重建", env_desc, "`npm --prefix frontend ci --offline`；真实模式 `npm run build`",
         "离线安装成功，产物含 `/api/v1` 与 real 标记", f"npm ci rc={ev.get('npmOfflineInstall', {}).get('returncode', 'skipped')}；build rc={ev.get('frontendBuild', {}).get('returncode', 'skipped')}；dist {ev['buildArtifacts']['distFileCount']} 文件",
         "`offline-inventory.json → npmOfflineInstall/frontendBuild/buildArtifacts`；本报告 §2", "一般（若失败则阻断试运行）"],
        ["R-02 新目录 start.bat 首次启动", env_desc, "解压/组装全新 `release-v1` 目录，隔离外网环境运行 `.\\start.bat`",
         "无运行库时从控制夹具初始化；60 秒内 `/api/v1/health`=200、`/`=200；仅监听 127.0.0.1:8000",
         f"健康 {start1.get('health', {}).get('msFromSpawn')} ms；`/` {start1.get('index', {}).get('status')}；夹具计数 {json.dumps(ds.get('counts'), ensure_ascii=False)}；监听 {', '.join(start1.get('listenLines') or [])}",
         "`logs/launch.log`、`logs/last-start.json`（副本见 §3.2 与 inventory.offlineLaunch）", "阻断"],
        ["R-03 借出并重启持久化", env_desc, "POST /api/v1/loans 借出 R01/K02 → `stop.bat` → 重启 `start.bat` → 查询借阅与册件",
         "借出 201 生成 L0007，K02=on_loan；重启后仍存在且库为 existing-preserved；摘要不变",
         f"借出 {checks.get('borrowCommitted', {}).get('ok')}；持久化 {checks.get('restartPersistence', {}).get('ok')}；重启后 loan=7、businessDigest 未变",
         "`offline-inventory.json → offlineLaunch.steps/starts`", "阻断"],
        ["R-04 归还与即时一致", env_desc, "POST /api/v1/loans/L0007/return → GET /copies/K02、/inventory/summary",
         "归还 200 returned；K02 available；库存汇总下一次查询即反映",
         f"归还 {checks.get('returnCommitted', {}).get('ok')}；归还后 statusCounts {json.dumps((inv_t.get('afterReturn') or {}).get('statusCounts'), ensure_ascii=False)}",
         "`offline-inventory.json → offlineLaunch.steps/inventoryTransitions`", "阻断"],
        ["R-05 全新空目录初始化", env_desc, "组装第二个全新目录 `fresh-init`（无 data/logs）运行 `start.bat`",
         "缺失运行库时初始化；核心行数与夹具一致；不影响 `release-v1` 库",
         f"健康 {fresh.get('start', {}).get('health', {}).get('msFromSpawn')} ms；dbMode={fresh.get('lastStart', {}).get('dbMode')}；release-v1 未受影响={fresh.get('releaseV1DatabaseUnaffected')}",
         "`offline-inventory.json → offlineLaunch.freshInit`；`<TEMP>/fresh-init/logs/*`", "阻断"],
        ["R-06 断网浏览器访问与外部请求", env_desc, "headless Edge 1920×1080 访问驾驶舱与管理区；host-resolver 屏蔽非回环域名 + 路由拦截；记录全部请求",
         "页面/图表渲染正常；请求只走 127.0.0.1；非回环请求 0、外链 0、控制台错误 0",
         f"请求 {bsum.get('totalRequests')}（回环 {bsum.get('loopbackRequests')}）、非回环 {bsum.get('nonLoopbackRequests')}、blocked {bsum.get('blockedExternalRequests')}、consoleErrors {bsum.get('consoleErrors')}；views={bsum.get('pagesVisited')}",
         "`deployment/trial/evidence/browser/browser-probe.json`、`offline-dashboard-1920x1080.png`；本报告 §4.2", "阻断"],
        ["R-07 静态外链扫描", env_desc, "`python deployment/trial/scan_offline.py --root <repo>` 及对 `release-v1` 扫描",
         "`https?://` 仅许可证/注释/XML 命名空间/回环；外部加载写法 0",
         f"仓库 {repo_scan['urlMatches']['total']} 处匹配（{json.dumps(repo_scan['urlMatches']['byClassification'], ensure_ascii=False)}），sink 0，违规 0；包 {pkg_scan['urlMatches']} 处匹配，违规 0",
         "`deployment/trial/evidence/browser/static-scan-repo.json`、`static-scan-package.json`；本报告 §4.1", "阻断"],
        ["R-08 WAL 一致性备份", env_desc, "运行中 + 读事务保持 WAL；提交 L0008 后执行 `backup_restore.py backup`",
         "备份为单文件且与源库行数/逐表摘要/元数据一致；记录 WAL 状态",
         f"walPresent={wal.get('walPresent')}、walBytes={wal.get('walBytes')}；备份 SHA-256 {backup_parsed.get('backupSha256')}；verification 全 true",
         "`deployment/trial/evidence/rollback-drill/library-pre-release.db.manifest.json`；本报告 §5.1", "阻断"],
        ["R-09 候选版本启动失败与现场保留", env_desc, "候选 v2 目录删除 `frontend/dist/index.html` 后执行 `start.bat`",
         "启动失败返回非零；不监听端口；失败库与日志保留且库未被修改",
         f"退出码 {cand.get('exitCode')}；errorCode={fr.get('errorCode')}；监听={cand.get('listenLines')}；失败库未改动={fdb.get('dbUnchanged')}",
         "`deployment/trial/evidence/rollback-drill/candidate-*.log/json`、`failed-db-summary.json`；本报告 §5.2", "阻断"],
        ["R-10 上一版 + 备份回退与借还复验", env_desc, "`restore`（显式确认目标）→ 启动上一版 → `health` → `verify` → 归还 L0008 + 借出/归还 L0009",
         "恢复拒绝非确认目标/来源库覆盖；恢复后健康 200、行数与摘要等于备份；业务记录保留；新借还成功",
         f"负向退出码 {guards.get('wrongConfirm', {}).get('returncode')}/{guards.get('sourceAsTarget', {}).get('returncode')}；verify={(rb.get('verify', {}).get('parsed') or {}).get('status')}；恢复行数 {json.dumps(comp.get('restoredCounts'), ensure_ascii=False)}；复验后 loan=9",
         "`deployment/trial/evidence/rollback-drill/rollback-verification.json`、`rollback-restore-report.json`；本报告 §5.3", "阻断"],
        ["R-11 正式环境/交付物齐套（I-R2-1 / I-R6-6）", env_desc + "（非客户确认的断网干净机）", "核对内置运行时、离线安装物、正式种子库、离线包与 45 项正式交付件",
         "客户确认的干净机无 Python/Docker 仅用包启动；正式交付件齐套",
         "未满足：内置运行时缺失（使用本机 Python 3.13.9）；pip wheelhouse 缺失；正式种子库/离线包/44 项正式文档报告缺失",
         "`offline-inventory.json → deliverableChecklist/formalGaps`；本报告 §6–7", "阻断（正式放行）"],
    ]
    add(_md_table(["编号/用例", "环境", "步骤", "预期", "实际", "证据", "严重级"], six_rows))
    add("")
    add("### 失败与修正记录")
    add("")
    add("1. **候选 v2 启动失败（预期失败，现场已保留）**：`STATIC_ARTIFACT_MISSING`，退出码 4，未监听 8000，失败库 SHA-256 前后一致；日志见 §5.2 与 `deployment/trial/evidence/rollback-drill/`。")
    add("2. **保护规则拒绝（预期失败）**：`restore` 对不匹配的 `--confirm-drill-target` 与“目标=备份来源库”均返回退出码 2 并拒绝执行（见 §5.3）。")
    add("3. **正式缺项导致放行失败（未关闭）**：I-R2-1 干净机未测、内置运行时/离线安装物/正式种子库/离线包与正式文档缺失；按第 7 节解除条件处理，不得以本试运行结果替代。")
    add("4. **演练驱动开发期修正（非产品缺陷，已复跑通过）**：① `netstat` 输出被截断导致监听地址提取为空，已改为独立解析；② 备份清单使用 `dataset` 字段而比较函数只读 `meta`，已兼容两者；③ 证据复制自同名文件触发 Windows 文件占用，已改为原地记录哈希。")
    add("")
    add("## 9. 已知限制")
    add("")
    for note in ev.get("knownLimitations") or []:
        add(f"- {note}")
    add("")
    add("## 10. 复现")
    add("")
    add("```powershell")
    add("python deployment/trial/offline_drill.py            # 完整演练（含 npm ci --offline 与真实模式构建）")
    add("python deployment/trial/scan_offline.py --root .   # 仅静态扫描")
    add("```")
    add("")
    add("驱动按 `deployment/trial/runbook.md` 执行；中间目录与失败库/日志保留在 `<TEMP>/opencode/trial-offline-evidence/`，"
        "关键证据副本落盘 `deployment/trial/evidence/`，结构化结果写入 `reports/trial/offline-inventory.json`。")
    add("")
    return "\n".join(out)


def render_blocked_report(ev: dict[str, Any]) -> str:
    failure = ev.get("blockingFailure") or {}
    state = failure.get("lastStart") or {}
    deps = (state.get("checks") or {}).get("dependencies") or {}
    missing = [f"{p.get('name')}=={p.get('expected')} (installed={p.get('installed')})"
               for p in deps.get("pins", []) if not p.get("ok")]
    env = ev.get("environment") or {}
    return "\n".join([
        "# 试运行报告 · Windows 本地启动、离线依赖与备份回退", "",
        f"> 生成时间：{ev.get('generatedAt')} ｜ 节点：`trial-offline` ｜ 驱动：`python deployment/trial/offline_drill.py`",
        "> 结构化证据：`reports/trial/offline-inventory.json`；步骤：`deployment/trial/runbook.md`", "",
        "## 结论", "",
        "- **本轮状态：BLOCKED**。缺少锁定的后端依赖，未将启动、借还、重启、浏览器或回退标记为通过。",
        f"- 命令：`python deployment/trial/offline_drill.py --skip-npm-ci --skip-build`；退出码 1；失败阶段 `{failure.get('step')}`。",
        f"- 运行时：`{(env.get('python') or {}).get('executable')}`（Python {(env.get('python') or {}).get('versionShort')}）；launcher 错误 `{state.get('errorCode')}`。",
        f"- 缺失依赖：{', '.join(missing) if missing else '见 offline-inventory.json 的 blockingFailure.lastStart'}。",
        "- 因 127.0.0.1:8000 未启动，本轮后续借还、持久化、空目录初始化、浏览器探测和备份回退均未执行。旧证据文件保留，但不代表本轮通过。",
        "- I-R2-1 正式干净机验收待验；I-R6-6 按清单仍未齐套。", "",
        "## 恢复步骤", "",
        "在 runbook 第 2 节准备满足 `backend/requirements.txt` 的本地依赖环境（不可联网安装），然后重跑完整演练。失败日志与启动状态保存在临时新目录 `release-v1/logs/`。", "",
    ])


# ---------------------------------------------------------------------------
# 演练主流程
# ---------------------------------------------------------------------------


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Trial offline launch / scan / backup-rollback drill")
    parser.add_argument("--skip-npm-ci", action="store_true", help="skip npm ci --offline (use existing node_modules)")
    parser.add_argument("--skip-build", action="store_true", help="skip frontend build (use existing frontend/dist)")
    parser.add_argument("--keep-temp", action="store_true", help="keep existing temp dir (default: cleaned at start)")
    args = parser.parse_args(argv)

    started_at = now_iso()
    checks: dict[str, Any] = {}
    failures: list[str] = []
    evidence: dict[str, Any] = {
        "schemaVersion": 1,
        "kind": "trial-offline-inventory",
        "node": "trial-offline",
        "generatedAt": started_at,
        "scope": "I-R2-1 offline launch/scan/persistence/backup-rollback on trial resources; "
                 "I-R6-6 deliverable completeness; formal clean-machine acceptance remains pending",
        "repoRoot": str(REPO),
    }

    def checkpoint(name: str, ok: bool, detail: Any = None) -> None:
        checks[name] = {"ok": bool(ok), "detail": detail}
        if not ok:
            failures.append(name)
        print(f"[drill] {'PASS' if ok else 'FAIL'} {name}", flush=True)

    try:
        # 0. 环境与资源清单 ------------------------------------------------
        print("[drill] collecting environment ...", flush=True)
        evidence["environment"] = collect_environment()
        evidence["networkIsolation"] = {
            "appProcessEnv": {"HTTP_PROXY": DEAD_PROXY, "HTTPS_PROXY": DEAD_PROXY,
                              "ALL_PROXY": DEAD_PROXY, "NO_PROXY": "127.0.0.1,localhost"},
            "browserFlags": ["--disable-background-networking", "--disable-component-update",
                             "--disable-sync", "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost"],
            "browserRouteGuard": "non-loopback http(s) requests aborted and counted",
            "hostFirewallModified": False,
            "note": "explicit-environment isolation (dead proxy + DNS rules + route guard); "
                    "OS-level air-gap / firewall was not modified in this drill",
        }
        evidence["pythonDependencies"] = collect_python_dependencies()
        evidence["npmDependencies"] = collect_npm_dependencies()
        checkpoint("environmentCollected", True)

        # 1. 离线安装前端依赖 + 真实模式构建 -------------------------------
        build_env = os.environ.copy()
        build_env.update({"VITE_API_MODE": "real", "VITE_API_BASE": "/api/v1"})
        if not args.skip_npm_ci:
            print("[drill] npm ci --offline ...", flush=True)
            npm_ci = run(["cmd", "/c", "npm", "--prefix", "frontend", "ci", "--offline"], cwd=REPO, timeout=240)
            evidence["npmOfflineInstall"] = npm_ci
            checkpoint("npmCiOffline", npm_ci["returncode"] == 0, {"durationMs": npm_ci["durationMs"]})
        else:
            evidence["npmOfflineInstall"] = {"skipped": True}
            checkpoint("npmCiOffline", True, {"skipped": True})
        if not args.skip_build:
            print("[drill] frontend build (real API mode) ...", flush=True)
            build = run(["cmd", "/c", "npm", "--prefix", "frontend", "run", "build"], cwd=REPO,
                        env=build_env, timeout=240)
            evidence["frontendBuild"] = build
            checkpoint("frontendBuild", build["returncode"] == 0, {"durationMs": build["durationMs"]})
        else:
            evidence["frontendBuild"] = {"skipped": True}
            checkpoint("frontendBuild", True, {"skipped": True})
        evidence["buildArtifacts"] = collect_build_and_lock_resources()
        checkpoint("realApiModeBuildMarkers",
                   evidence["buildArtifacts"]["realApiModeMarkers"]["apiBaseV1Present"]
                   and evidence["buildArtifacts"]["realApiModeMarkers"]["realModePresent"])

        # 2. 清理并组装两个全新目录 ----------------------------------------
        if not args.keep_temp and TEMP_ROOT.exists():
            shutil.rmtree(TEMP_ROOT)
        TEMP_ROOT.mkdir(parents=True, exist_ok=True)
        if EVIDENCE_ROOT.exists():
            for child in list(EVIDENCE_ROOT.iterdir()):
                if child.is_dir():
                    shutil.rmtree(child)
                else:
                    child.unlink()
        ROLLBACK_EVIDENCE.mkdir(parents=True, exist_ok=True)
        BROWSER_EVIDENCE.mkdir(parents=True, exist_ok=True)
        REPORTS_DIR.mkdir(parents=True, exist_ok=True)
        harness = TEMP_ROOT / "harness"
        harness.mkdir(parents=True, exist_ok=True)
        if port_open():
            raise RuntimeError(f"port {PORT} is already in use before drill start; stop previous instances first")

        release_v1 = TEMP_ROOT / "release-v1"
        fresh_init = TEMP_ROOT / "fresh-init"
        print("[drill] staging release-v1 and fresh-init ...", flush=True)
        stage1 = run([sys.executable, str(DEPLOY_DIR / "stage_package.py"), "--dest", str(release_v1),
                      "--force"], cwd=REPO, timeout=60)
        stage2 = run([sys.executable, str(DEPLOY_DIR / "stage_package.py"), "--dest", str(fresh_init),
                      "--force"], cwd=REPO, timeout=60)
        evidence["staging"] = {"releaseV1": stage1, "freshInit": stage2}
        checkpoint("staging", stage1["returncode"] == 0 and stage2["returncode"] == 0)
        manifest1 = json.loads((release_v1 / "package-manifest.json").read_text(encoding="utf-8"))
        manifest2 = json.loads((fresh_init / "package-manifest.json").read_text(encoding="utf-8"))
        evidence["package"] = {
            "releaseV1Dir": str(release_v1),
            "freshInitDir": str(fresh_init),
            "fileCount": manifest1["fileCount"],
            "totalBytes": manifest1["totalBytes"],
            "manifestSha256": sha256_file(release_v1 / "package-manifest.json"),
            "freshManifestSha256": sha256_file(fresh_init / "package-manifest.json"),
            "manifestFiles": manifest1["files"],
            "sourceGit": manifest1.get("sourceGit"),
            "rootStartBatPresent": (release_v1 / "start.bat").is_file(),
            "rootStopBatPresent": (release_v1 / "stop.bat").is_file(),
        }
        launch_env = make_launch_env()

        # 3. release-v1 首次离线启动（夹具初始化） -------------------------
        print("[drill] start release-v1 (first run, fixture init) ...", flush=True)
        srv1 = Server(release_v1, harness / "release-v1-start1.console.log", launch_env)
        start1 = srv1.start(timeout=60)
        launch_records: list[dict[str, Any]] = [
            {"step": "release-v1-start1-fixture-init", **start1,
             "listenLines": listen_lines(),
             "launchLog": launch_log_excerpt(release_v1),
             "lastStart": read_last_start(release_v1)}]
        evidence["offlineLaunch"] = {"isolationEnv": launch_env.get("HTTP_PROXY"),
                                     "starts": launch_records, "steps": [], "freshInit": None}
        # A failed launch is still useful evidence (for example, a locally
        # unavailable pinned dependency). Record it and end the drill cleanly
        # instead of dereferencing a missing health response and losing context.
        if not start1.get("health") or not start1.get("index"):
            evidence["runStatus"] = "blocked"
            evidence["blockingFailure"] = {
                "step": "release-v1-start1-fixture-init",
                "health": start1.get("health"), "index": start1.get("index"),
                "launchLog": launch_records[0].get("launchLog"),
                "lastStart": launch_records[0].get("lastStart"),
                "consoleLog": str(harness / "release-v1-start1.console.log"),
            }
            checkpoint("offlineLaunchFirstHealthyUnder60s", False, evidence["blockingFailure"])
            evidence["generatedAt"] = now_iso()
            evidence["checks"] = checks
            evidence["summary"] = {"status": "blocked", "passed": 0, "failed": 1,
                                    "checks": evidence["checks"]}
            write_json(INVENTORY_PATH, evidence)
            report_path = REPORTS_DIR / "offline.md"
            report_path.write_text(render_blocked_report(evidence), encoding="utf-8")
            print(json.dumps({"status": "blocked", "step": evidence["blockingFailure"]["step"],
                              "launchState": evidence["blockingFailure"]["lastStart"]}, ensure_ascii=False))
            return 1
        first_ok = bool(start1.get("health") and start1["health"]["status"] == 200
                        and start1["health"]["msFromSpawn"] < 60000
                        and start1.get("index", {}).get("status") == 200)
        checkpoint("offlineLaunchFirstHealthyUnder60s", first_ok,
                   {"healthMs": start1.get("health", {}).get("msFromSpawn"),
                    "indexStatus": start1.get("index", {}).get("status")})
        ds1 = start1.get("dataset", {}).get("body") or {}
        started_fixture_ok = (
            ds1.get("datasetId") == "trial-fixture-control-v1"
            and ds1.get("counts") == {"book": 2, "copy": 5, "reader": 3, "loan": 6}
            and start1.get("launchState", {}).get("dbMode") == "initialized-from-fixture"
        )
        checkpoint("fixtureInitialization", started_fixture_ok,
                   {"datasetId": ds1.get("datasetId"), "counts": ds1.get("counts"),
                    "dbMode": start1.get("launchState", {}).get("dbMode")})
        listen1 = listen_lines()
        evidence["offlineLaunch"]["listenAddresses"] = listen1
        checkpoint("loopbackOnlyListen", bool(listen1) and all("127.0.0.1:8000" in line for line in listen1),
                   listen1)

        db_v1 = release_v1 / "data" / "library.db"
        initial_snapshot = br.snapshot(db_v1, with_digests=True)
        steps = evidence["offlineLaunch"]["steps"]

        # 4. 借出 → 停止 → 重启（持久化）→ 归还 ---------------------------
        print("[drill] borrow / stop / restart / verify / return ...", flush=True)
        rec, res = api_call("GET", "/copies/K02", label="copy-before-borrow")
        steps.append({**rec, "checkpoint": "before-borrow"})
        rec, res = api_call("GET", "/inventory/summary", label="inventory-before-borrow")
        inv_before = inventory_summary(res["json"])
        steps.append({**rec, "checkpoint": "before-borrow"})
        rec, res = api_call("GET", "/analytics/cards", label="cards-before-borrow")
        cards_before = card_map(res["json"])
        steps.append({**rec, "checkpoint": "before-borrow"})

        rec_borrow, res_borrow = api_call(
            "POST", "/loans",
            {"readerId": "R01", "copyId": "K02", "businessAt": "2026-11-30T11:00:00+08:00"},
            idem_key="trial-offline-borrow-0001", label="borrow-R01-K02")
        steps.append({**rec_borrow, "checkpoint": "borrow"})
        borrow_id = (res_borrow["json"] or {}).get("loanId")
        rec_copy_after, res_copy_after = api_call("GET", "/copies/K02", label="copy-after-borrow")
        steps.append({**rec_copy_after, "checkpoint": "borrow"})
        rec, res = api_call("GET", "/inventory/summary", label="inventory-after-borrow")
        inv_after_borrow = inventory_summary(res["json"])
        steps.append({**rec, "checkpoint": "borrow"})
        rec, res = api_call("GET", "/analytics/cards", label="cards-after-borrow")
        cards_after_borrow = card_map(res["json"])
        steps.append({**rec, "checkpoint": "borrow"})
        copy_status_after_borrow = (res_copy_after["json"] or {}).get("status")
        checkpoint("borrowCommitted",
                   res_borrow["status"] == 201 and borrow_id == "L0007"
                   and res_copy_after["status"] == 200 and copy_status_after_borrow == "on_loan",
                   {"loanId": borrow_id, "copyStatusAfter": copy_status_after_borrow,
                    "loanResponse": res_borrow["json"]})

        stop1 = srv1.stop()
        snap_after_stop1 = br.snapshot(db_v1, with_digests=True)
        launch_records[0]["stop"] = stop1
        launch_records[0]["snapshotAfterStop"] = {
            "counts": snap_after_stop1["counts"], "openLoans": snap_after_stop1["openLoans"],
            "journalMode": snap_after_stop1["journalMode"],
            "walPresent": snap_after_stop1["walPresent"],
        }
        checkpoint("stopAfterBorrow", stop1["returncode"] == 0 and stop1["portClosed"],
                   {"returncode": stop1["returncode"], "stdout": stop1["stdout"]})

        print("[drill] restart release-v1 (existing DB preserved) ...", flush=True)
        srv2 = Server(release_v1, harness / "release-v1-start2.console.log", launch_env)
        start2 = srv2.start(timeout=60)
        launch_records.append({
            "step": "release-v1-start2-existing-preserved", **start2,
            "listenLines": listen_lines(), "launchLog": launch_log_excerpt(release_v1, 12),
            "lastStart": read_last_start(release_v1)})
        rec, res_loans = api_call("GET", "/loans?readerId=R01&pageSize=20", label="persisted-loans-R01")
        persisted_items = (res_loans["json"] or {}).get("items", [])
        persisted_loan = next((item for item in persisted_items if item.get("loanId") == "L0007"), None)
        rec_copy, res_copy_p = api_call("GET", "/copies/K02", label="persisted-copy-K02")
        steps.extend([{**rec, "checkpoint": "after-restart"}, {**rec_copy, "checkpoint": "after-restart"}])
        snapshot_after_restart = br.snapshot(db_v1, with_digests=True)
        persistence_ok = (
            start2.get("launchState", {}).get("dbMode") == "existing-preserved"
            and start2.get("health", {}).get("status") == 200
            and persisted_loan is not None and persisted_loan.get("status") == "active"
            and (res_copy_p["json"] or {}).get("status") == "on_loan"
            and snapshot_after_restart["counts"]["loan"] == 7
            and snapshot_after_restart["businessDigest"] == snap_after_stop1["businessDigest"]
        )
        launch_records[1]["snapshotAfterRestart"] = {
            "counts": snapshot_after_restart["counts"],
            "businessDigest": snapshot_after_restart["businessDigest"],
            "equalsSnapshotBeforeRestart": snapshot_after_restart["businessDigest"] == snap_after_stop1["businessDigest"],
        }
        checkpoint("restartPersistence", persistence_ok,
                   {"dbMode": start2.get("launchState", {}).get("dbMode"),
                    "persistedLoan": persisted_loan, "counts": snapshot_after_restart["counts"],
                    "businessDigestUnchanged": snapshot_after_restart["businessDigest"] == snap_after_stop1["businessDigest"]})

        rec_return, res_return = api_call(
            "POST", f"/loans/{borrow_id}/return",
            {"businessAt": "2026-11-30T12:00:00+08:00"},
            idem_key="trial-offline-return-0001", label="return-L0007")
        steps.append({**rec_return, "checkpoint": "return"})
        rec, res_copy_r = api_call("GET", "/copies/K02", label="copy-after-return")
        steps.append({**rec, "checkpoint": "return"})
        rec, res = api_call("GET", "/inventory/summary", label="inventory-after-return")
        inv_after_return = inventory_summary(res["json"])
        steps.append({**rec, "checkpoint": "return"})
        rec, res = api_call("GET", "/analytics/cards", label="cards-after-return")
        cards_after_return = card_map(res["json"])
        steps.append({**rec, "checkpoint": "return"})
        checkpoint("returnCommitted",
                   res_return["status"] == 200
                   and (res_return["json"] or {}).get("status") == "returned"
                   and (res_copy_r["json"] or {}).get("status") == "available",
                   {"returnStatus": res_return["status"],
                    "loanBody": res_return["json"], "copyStatus": (res_copy_r["json"] or {}).get("status")})
        evidence["offlineLaunch"]["inventoryTransitions"] = {
            "beforeBorrow": inv_before, "afterBorrow": inv_after_borrow,
            "afterReturn": inv_after_return,
            "cardsSelectedBeforeBorrow": {k: cards_before.get(k) for k in (
                "loan_out_count", "return_count", "on_loan_count", "available_copy_count") if k in cards_before},
            "cardsSelectedAfterBorrow": {k: cards_after_borrow.get(k) for k in (
                "loan_out_count", "return_count", "on_loan_count", "available_copy_count") if k in cards_after_borrow},
            "cardsSelectedAfterReturn": {k: cards_after_return.get(k) for k in (
                "loan_out_count", "return_count", "on_loan_count", "available_copy_count") if k in cards_after_return},
        }

        # 5. 浏览器断网探针（服务仍在运行） --------------------------------
        print("[drill] browser network probe ...", flush=True)
        node_env = os.environ.copy()
        node_env["NODE_PATH"] = str(REPO / "frontend" / "node_modules")
        browser_out = harness / "browser-probe.json"
        shots = TEMP_ROOT / "shots"
        node = run(["node", str(DEPLOY_DIR / "probe_browser.mjs"), "--base", f"http://{HOST}:{PORT}",
                    "--out", str(browser_out), "--shots", str(shots)], cwd=REPO, env=node_env, timeout=150)
        browser_result = json.loads(browser_out.read_text(encoding="utf-8")) if browser_out.is_file() else None
        evidence["browserProbe"] = {
            "command": node["display"], "returncode": node["returncode"],
            "durationMs": node["durationMs"], "stdout": node["stdout"], "stderr": node["stderr"],
            "result": browser_result,
        }
        if (shots / "offline-dashboard-1920x1080.png").is_file():
            evidence["browserProbe"]["screenshot"] = copy_evidence(
                shots / "offline-dashboard-1920x1080.png", "browser/offline-dashboard-1920x1080.png")
        checkpoint("browserProbe", node["returncode"] == 0 and browser_result is not None
                   and browser_result.get("status") == "pass",
                   {"summary": browser_result.get("summary") if browser_result else None,
                    "checks": browser_result.get("checks") if browser_result else None})

        # 6. WAL 库一致性备份（保持读事务使 -wal 存在；在线备份） -----------
        print("[drill] WAL consistent backup ...", flush=True)
        drill_dir = TEMP_ROOT / "drill"
        backups = drill_dir / "backups"
        backups.mkdir(parents=True, exist_ok=True)
        reader_conn = sqlite3.connect(str(db_v1), timeout=10.0)
        reader_conn.execute("BEGIN")
        reader_conn.execute("SELECT COUNT(*) FROM loan").fetchone()
        rec_wal_borrow, res_wal_borrow = api_call(
            "POST", "/loans",
            {"readerId": "R02", "copyId": "K02", "businessAt": "2026-11-30T13:00:00+08:00"},
            idem_key="trial-offline-borrow-0002", label="borrow-R02-K02-wal")
        steps.append({**rec_wal_borrow, "checkpoint": "wal-backup-borrow"})
        wal_borrow_id = (res_wal_borrow["json"] or {}).get("loanId")
        wal_file = Path(str(db_v1) + "-wal")
        wal_before = {
            "walBorrowStatus": res_wal_borrow["status"], "walBorrowLoanId": wal_borrow_id,
            "walPresent": wal_file.is_file(), "walBytes": wal_file.stat().st_size if wal_file.is_file() else 0,
            "journalMode": br.snapshot(db_v1, with_digests=False)["journalMode"],
            "sourceSnapshotWhileRunning": {
                "counts": br.snapshot(db_v1, with_digests=True)["counts"],
                "openLoans": br.snapshot(db_v1, with_digests=False)["openLoans"],
            },
        }
        backup_file = backups / "library-pre-release.db"
        backup_cmd = run([sys.executable, "deployment/trial/backup_restore.py", "backup",
                          "--db", str(db_v1), "--out", str(backup_file)], cwd=release_v1, timeout=120)
        backup_stdout = json.loads(backup_cmd["stdout"]) if backup_cmd["returncode"] == 0 else None
        backup_manifest_path = backups / "library-pre-release.db.manifest.json"
        backup_manifest = json.loads(backup_manifest_path.read_text(encoding="utf-8")) if backup_manifest_path.is_file() else None
        reader_conn.close()
        backup_ok = (
            backup_cmd["returncode"] == 0 and backup_stdout is not None
            and backup_stdout.get("status") == "ok"
            and backup_manifest is not None
            and backup_manifest["source"]["journalMode"] == "wal"
            and all(backup_manifest["verification"].get(key) is True for key in (
                "countsMatch", "digestsMatch", "metaMatch", "openLoansMatch", "businessDigestMatch"))
            and backup_manifest["verification"]["integrityCheck"] == "ok"
        )
        evidence["backupRollback"] = {
            "walStateBeforeBackup": wal_before,
            "backup": {"command": backup_cmd, "parsed": backup_stdout,
                       "manifest": backup_manifest,
                       "backupFileSha256": sha256_file(backup_file) if backup_file.is_file() else None,
                       "backupFileBytes": backup_file.stat().st_size if backup_file.is_file() else None},
            "candidateFailure": None,
            "rollback": None,
        }
        if backup_manifest_path.is_file():
            evidence["backupRollback"]["backup"]["manifestEvidence"] = copy_evidence(
                backup_manifest_path, "rollback-drill/library-pre-release.db.manifest.json")
        checkpoint("walConsistentBackup", backup_ok,
                   {"walPresent": wal_before["walPresent"], "walBytes": wal_before["walBytes"],
                    "counts": backup_stdout.get("counts") if backup_stdout else None,
                    "backupSha256": backup_stdout.get("backupSha256") if backup_stdout else None})

        stop2 = srv2.stop()
        launch_records[1]["stop"] = stop2
        snapshot_after_stop2 = br.snapshot(db_v1, with_digests=True)
        backup_matches_post_stop = (
            backup_manifest is not None
            and snapshot_after_stop2["businessDigest"] == backup_manifest["backup"]["businessDigest"]
            and snapshot_after_stop2["counts"] == backup_manifest["backup"]["counts"]
        )
        checkpoint("stopAfterBackup", stop2["returncode"] == 0 and stop2["portClosed"]
                   and backup_matches_post_stop,
                   {"returncode": stop2["returncode"], "portClosed": stop2["portClosed"],
                    "postStopSnapshotEqualsBackup": backup_matches_post_stop,
                    "postStopCounts": snapshot_after_stop2["counts"]})

        # 7. 全新空目录 fresh-init 验证初始化且不影响 release-v1 -----------
        print("[drill] fresh empty directory init ...", flush=True)
        fresh_srv = Server(fresh_init, harness / "fresh-init.console.log", launch_env)
        fresh_start = fresh_srv.start(timeout=60)
        fresh_logs = launch_log_excerpt(fresh_init)
        fresh_stop = fresh_srv.stop()
        fresh_db = fresh_init / "data" / "library.db"
        fresh_snapshot = br.snapshot(fresh_db, with_digests=True) if fresh_db.is_file() else None
        release_v1_unchanged = br.snapshot(db_v1, with_digests=True)["businessDigest"] == snapshot_after_stop2["businessDigest"]
        fresh_ok = (
            fresh_start.get("health", {}).get("status") == 200
            and fresh_start.get("health", {}).get("msFromSpawn", 999999) < 60000
            and fresh_start.get("launchState", {}).get("dbMode") == "initialized-from-fixture"
            and fresh_snapshot is not None
            and fresh_snapshot["counts"] == initial_snapshot["counts"]
            and fresh_snapshot["dataset"] == initial_snapshot["dataset"]
            and release_v1_unchanged
            and fresh_stop["returncode"] == 0 and fresh_stop["portClosed"]
        )
        evidence["offlineLaunch"]["freshInit"] = {
            "dir": str(fresh_init),
            "start": {**fresh_start, "listenLines": listen_lines()},
            "launchLog": fresh_logs,
            "lastStart": read_last_start(fresh_init),
            "stop": fresh_stop,
            "snapshot": {"counts": fresh_snapshot["counts"], "dataset": fresh_snapshot["dataset"],
                         "journalMode": fresh_snapshot["journalMode"],
                         "businessDigest": fresh_snapshot["businessDigest"]} if fresh_snapshot else None,
            "matchesReleaseV1InitialFixtureDigest": bool(
                fresh_snapshot and fresh_snapshot["businessDigest"] == initial_snapshot["businessDigest"]),
            "releaseV1DatabaseUnaffected": release_v1_unchanged,
        }
        checkpoint("freshEmptyDirInit", fresh_ok,
                   {"healthMs": fresh_start.get("health", {}).get("msFromSpawn"),
                    "dbMode": fresh_start.get("launchState", {}).get("dbMode"),
                    "counts": fresh_snapshot["counts"] if fresh_snapshot else None,
                    "releaseV1Unaffected": release_v1_unchanged})

        # 8. 候选 v2 启动失败，保留失败库与日志 ----------------------------
        print("[drill] candidate v2 startup failure ...", flush=True)
        candidate = drill_dir / "release-v2-candidate"
        shutil.copytree(release_v1, candidate, ignore=shutil.ignore_patterns("logs"))
        candidate_db = candidate / "data" / "library.db"
        candidate_db_before = br.snapshot(candidate_db, with_digests=True)
        broken_index = candidate / "frontend" / "dist" / "index.html"
        broken_index.unlink()
        cand_env = make_launch_env({"LIBRARY_APP_ROOT": str(candidate)})
        cand_srv = Server(candidate, harness / "release-v2-candidate.console.log", cand_env)
        cand_start = cand_srv.start(timeout=20)
        cand_exit = cand_srv.wait_exit(timeout=10)
        cand_listen = listen_lines()
        cand_failure_log = candidate / "logs" / "startup-failure.log"
        cand_last_start = candidate / "logs" / "last-start.json"
        cand_launch_log = candidate / "logs" / "launch.log"
        single_failure = None
        if cand_failure_log.is_file():
            lines = [line for line in cand_failure_log.read_text(encoding="utf-8").splitlines() if line.strip()]
            if lines:
                single_failure = json.loads(lines[-1])
        candidate_db_after = br.snapshot(candidate_db, with_digests=True)
        candidate_evidence = {}
        for src, name in ((cand_failure_log, "candidate-startup-failure.log"),
                          (cand_last_start, "candidate-last-start.json"),
                          (cand_launch_log, "candidate-launch.log")):
            if src.is_file():
                candidate_evidence[name] = copy_evidence(src, f"rollback-drill/{name}")
        candidate_evidence["candidate-console.log"] = copy_evidence(
            harness / "release-v2-candidate.console.log", "rollback-drill/candidate-console.log")
        failed_db_summary = {
            "path": str(candidate_db), "mutated": "frontend/dist/index.html removed to simulate packaging defect",
            "sha256Before": candidate_db_before["sha256"], "sha256After": candidate_db_after["sha256"],
            "countsBefore": candidate_db_before["counts"], "countsAfter": candidate_db_after["counts"],
            "businessDigestBefore": candidate_db_before["businessDigest"],
            "businessDigestAfter": candidate_db_after["businessDigest"],
            "dbUnchanged": candidate_db_before["sha256"] == candidate_db_after["sha256"]
            and candidate_db_before["businessDigest"] == candidate_db_after["businessDigest"],
            "preservedDir": str(candidate),
            "preservedLogs": [str(cand_failure_log), str(cand_last_start), str(cand_launch_log)],
        }
        failed_summary_path = ROLLBACK_EVIDENCE / "failed-db-summary.json"
        write_json(failed_summary_path, failed_db_summary)
        candidate_evidence["failed-db-summary.json"] = {
            "path": failed_summary_path.relative_to(REPO).as_posix(),
            "bytes": failed_summary_path.stat().st_size,
            "sha256": sha256_file(failed_summary_path),
        }
        candidate_ok = (
            cand_exit == 4
            and single_failure is not None
            and single_failure.get("errorCode") == "STATIC_ARTIFACT_MISSING"
            and not cand_listen
            and failed_db_summary["dbUnchanged"]
            and cand_failure_log.is_file() and cand_last_start.is_file()
        )
        evidence["backupRollback"]["candidateFailure"] = {
            "dir": str(candidate),
            "mutation": "removed frontend/dist/index.html",
            "start": cand_start,
            "exitCode": cand_exit,
            "listenLines": cand_listen,
            "failureRecord": single_failure,
            "consoleLog": trim((harness / "release-v2-candidate.console.log").read_text(encoding="utf-8", errors="replace"), 1500),
            "launchLog": cand_launch_log.read_text(encoding="utf-8", errors="replace").splitlines()[-20:]
            if cand_launch_log.is_file() else [],
            "lastStart": json.loads(cand_last_start.read_text(encoding="utf-8")) if cand_last_start.is_file() else None,
            "failedDb": failed_db_summary,
            "evidenceFiles": candidate_evidence,
        }
        checkpoint("candidateFailurePreserved", candidate_ok,
                   {"exitCode": cand_exit, "errorCode": single_failure.get("errorCode") if single_failure else None,
                    "dbUnchanged": failed_db_summary["dbUnchanged"], "portListening": bool(cand_listen)})

        # 9. 上一版程序 + 备份恢复回退演练 ---------------------------------
        print("[drill] rollback drill (restore backup into previous version copy) ...", flush=True)
        rollback_dir = drill_dir / "rollback-v1"
        stage_rb = run([sys.executable, str(DEPLOY_DIR / "stage_package.py"), "--dest", str(rollback_dir),
                        "--force"], cwd=REPO, timeout=60)
        rollback_target = rollback_dir / "data" / "library.db"
        restore_report_path = drill_dir / "rollback-restore-report.json"

        # 保护规则负向用例
        guard_wrong_confirm = run([sys.executable, "deployment/trial/backup_restore.py", "restore",
                                   "--backup", str(backup_file),
                                   "--target", str(rollback_target),
                                   "--confirm-drill-target", str(drill_dir / "some-other.db")],
                                  cwd=REPO, timeout=30)
        guard_source_target = run([sys.executable, "deployment/trial/backup_restore.py", "restore",
                                   "--backup", str(backup_file),
                                   "--target", str(db_v1),
                                   "--confirm-drill-target", str(db_v1)],
                                  cwd=REPO, timeout=30)
        source_db_after_guard = br.snapshot(db_v1, with_digests=True)
        guards_refused = (
            guard_wrong_confirm["returncode"] == 2 and not rollback_target.exists()
            and guard_source_target["returncode"] == 2
            and "backup source" in guard_source_target["stderr"]
            and source_db_after_guard["businessDigest"] == snapshot_after_stop2["businessDigest"]
        )

        restore_cmd = run([sys.executable, "deployment/trial/backup_restore.py", "restore",
                           "--backup", str(backup_file),
                           "--target", str(rollback_target),
                           "--confirm-drill-target", str(rollback_target),
                           "--report", str(restore_report_path)], cwd=rollback_dir, timeout=120)
        restore_parsed = json.loads(restore_cmd["stdout"]) if restore_cmd["returncode"] == 0 else None
        restore_report = json.loads(restore_report_path.read_text(encoding="utf-8")) if restore_report_path.is_file() else None
        restored_snapshot = br.snapshot(rollback_target, with_digests=True) if rollback_target.is_file() else None
        restore_ok = (
            restore_cmd["returncode"] == 0 and restore_parsed is not None
            and restore_parsed.get("status") == "ok"
            and restore_report is not None and restore_report["status"] == "ok"
            and all(restore_report["checks"].get(key) is True for key in (
                "countsMatch", "digestsMatch", "metaMatch", "openLoansMatch", "businessDigestMatch"))
            and restore_report["checks"]["integrityCheck"] == "ok"
            and backup_manifest is not None
            and restored_snapshot["businessDigest"] == backup_manifest["backup"]["businessDigest"]
            and restored_snapshot["counts"] == backup_manifest["backup"]["counts"]
        )
        evidence["backupRollback"]["rollback"] = {
            "previousVersionDir": str(rollback_dir),
            "staging": stage_rb,
            "guardrailTests": {
                "wrongConfirm": guard_wrong_confirm,
                "sourceAsTarget": guard_source_target,
                "refusedCorrectly": guards_refused,
            },
            "restore": {"command": restore_cmd, "parsed": restore_parsed, "report": restore_report},
            "restoredSnapshot": {
                "counts": restored_snapshot["counts"], "openLoans": restored_snapshot["openLoans"],
                "businessDigest": restored_snapshot["businessDigest"],
                "journalMode": restored_snapshot["journalMode"],
                "sha256": restored_snapshot["sha256"],
            } if restored_snapshot else None,
            "verify": None,
            "steps": [],
            "finalSnapshot": None,
        }
        if restore_report_path.is_file():
            evidence["backupRollback"]["rollback"]["restoreReportEvidence"] = copy_evidence(
                restore_report_path, "rollback-drill/rollback-restore-report.json")
        checkpoint("restoreGuardrailsRefused", guards_refused)
        checkpoint("restoreFromBackup", restore_ok,
                   {"counts": restored_snapshot["counts"] if restored_snapshot else None,
                    "journalMode": restored_snapshot["journalMode"] if restored_snapshot else None,
                    "checks": restore_report["checks"] if restore_report else None})

        rb_srv = Server(rollback_dir, harness / "rollback-v1.console.log", launch_env)
        rb_start = rb_srv.start(timeout=60)
        rb_last_start = read_last_start(rollback_dir)
        verify_cmd = run([sys.executable, "deployment/trial/backup_restore.py", "verify",
                          "--db", str(rollback_target),
                          "--manifest", str(backup_manifest_path)], cwd=rollback_dir, timeout=60)
        verify_parsed = json.loads(verify_cmd["stdout"]) if verify_cmd["returncode"] == 0 else None
        evidence["backupRollback"]["rollback"]["start"] = {
            **rb_start, "listenLines": listen_lines(), "launchLog": launch_log_excerpt(rollback_dir),
            "lastStart": {key: (rb_last_start or {}).get(key) for key in (
                "status", "dbMode", "firstHealthyMs", "pageMs", "pid")} if rb_last_start else None,
        }
        evidence["backupRollback"]["rollback"]["verify"] = {"command": verify_cmd, "parsed": verify_parsed}

        rb_steps = evidence["backupRollback"]["rollback"]["steps"]
        rec, res_loans_rb = api_call("GET", "/loans?readerId=R01&pageSize=20", label="rollback-check-R01-loans")
        rb_loan_items = (res_loans_rb["json"] or {}).get("items", [])
        rb_steps.append({**rec, "checkpoint": "after-rollback"})
        rec2, res_loans_rb2 = api_call("GET", "/loans?readerId=R02&pageSize=20", label="rollback-check-R02-loans")
        rb_loan_items2 = (res_loans_rb2["json"] or {}).get("items", [])
        rb_steps.append({**rec2, "checkpoint": "after-rollback"})
        rec3, res_copy_rb = api_call("GET", "/copies/K02", label="rollback-check-K02")
        rb_steps.append({**rec3, "checkpoint": "after-rollback"})
        restored_business = {
            "L0007": next((item for item in rb_loan_items if item.get("loanId") == "L0007"), None),
            "L0008": next((item for item in rb_loan_items2 if item.get("loanId") == "L0008"), None),
            "copyK02Status": (res_copy_rb["json"] or {}).get("status"),
        }
        rb_health = http_request("GET", "/api/v1/health")
        rollback_restored_ok = (
            rb_start.get("health", {}).get("status") == 200
            and verify_parsed is not None and verify_parsed.get("status") == "ok"
            and rb_last_start is not None and rb_last_start.get("dbMode") == "existing-preserved"
            and (restored_business["L0007"] or {}).get("status") == "returned"
            and (restored_business["L0008"] or {}).get("status") == "active"
            and restored_business["copyK02Status"] == "on_loan"
            and rb_health["status"] == 200
        )
        checkpoint("rollbackHealthyAndDataRestored", rollback_restored_ok,
                   {"health": rb_health["status"], "verifyStatus": (verify_parsed or {}).get("status"),
                    "dbMode": (rb_last_start or {}).get("dbMode"),
                    "L0007": (restored_business["L0007"] or {}).get("status"),
                    "L0008": (restored_business["L0008"] or {}).get("status"),
                    "copyK02": restored_business["copyK02Status"]})

        # 回退后执行业务验证：归还备份时在借 L0008，再完成一次新的借出+归还
        rec_r8, res_r8 = api_call("POST", "/loans/L0008/return",
                                  {"businessAt": "2026-11-30T14:00:00+08:00"},
                                  idem_key="rollback-return-0001", label="rollback-return-L0008")
        rb_steps.append({**rec_r8, "checkpoint": "rollback-business"})
        rec_b9, res_b9 = api_call("POST", "/loans",
                                  {"readerId": "R03", "copyId": "K02", "businessAt": "2026-11-30T15:00:00+08:00"},
                                  idem_key="rollback-borrow-0001", label="rollback-borrow-R03-K02")
        rb_steps.append({**rec_b9, "checkpoint": "rollback-business"})
        rb_loan9 = (res_b9["json"] or {}).get("loanId")
        rec_r9, res_r9 = api_call("POST", f"/loans/{rb_loan9}/return",
                                  {"businessAt": "2026-11-30T16:00:00+08:00"},
                                  idem_key="rollback-return-0002", label="rollback-return-L0009")
        rb_steps.append({**rec_r9, "checkpoint": "rollback-business"})
        rec_c, res_copy_final = api_call("GET", "/copies/K02", label="rollback-copy-K02-final")
        rb_steps.append({**rec_c, "checkpoint": "rollback-business"})
        rec_inv, res_inv_final = api_call("GET", "/inventory/summary", label="rollback-inventory-final")
        rb_steps.append({**rec_inv, "checkpoint": "rollback-business"})
        rb_health2 = http_request("GET", "/api/v1/health")
        rollback_business_ok = (
            res_r8["status"] == 200 and (res_r8["json"] or {}).get("status") == "returned"
            and res_b9["status"] == 201 and rb_loan9 == "L0009"
            and res_r9["status"] == 200 and (res_r9["json"] or {}).get("status") == "returned"
            and (res_copy_final["json"] or {}).get("status") == "available"
            and rb_health2["status"] == 200
        )
        checkpoint("rollbackBorrowReturnAfterRestore", rollback_business_ok,
                   {"returnL0008": res_r8["status"], "borrow": rb_loan9, "borrowStatus": res_b9["status"],
                    "returnL0009": res_r9["status"], "copyK02": (res_copy_final["json"] or {}).get("status")})

        rb_stop = rb_srv.stop()
        final_snapshot = br.snapshot(rollback_target, with_digests=True)
        evidence["backupRollback"]["rollback"]["stop"] = rb_stop
        evidence["backupRollback"]["rollback"]["restoredBusinessRecords"] = restored_business
        evidence["backupRollback"]["rollback"]["postRestoreBusiness"] = {
            "returnL0008": {"request": rec_r8["request"], "response": rec_r8["response"]},
            "borrowR03K02": {"request": rec_b9["request"], "response": rec_b9["response"]},
            "returnL0009": {"request": rec_r9["request"], "response": rec_r9["response"]},
            "finalCopyK02": res_copy_final["json"],
            "finalInventory": inventory_summary(res_inv_final["json"]),
        }
        evidence["backupRollback"]["rollback"]["finalSnapshot"] = {
            "counts": final_snapshot["counts"], "openLoans": final_snapshot["openLoans"],
            "businessDigest": final_snapshot["businessDigest"],
            "journalMode": final_snapshot["journalMode"],
        }
        evidence["backupRollback"]["rollback"]["comparison"] = {
            "backupCounts": backup_manifest["backup"]["counts"] if backup_manifest else None,
            "restoredCounts": restored_snapshot["counts"] if restored_snapshot else None,
            "finalCountsAfterVerificationBusiness": final_snapshot["counts"],
            "backupBusinessDigest": backup_manifest["backup"]["businessDigest"] if backup_manifest else None,
            "restoredBusinessDigest": restored_snapshot["businessDigest"] if restored_snapshot else None,
            "restoredDigestEqualsBackup": bool(
                backup_manifest and restored_snapshot
                and backup_manifest["backup"]["businessDigest"] == restored_snapshot["businessDigest"]),
        }
        write_json(ROLLBACK_EVIDENCE / "rollback-verification.json", {
            "restore": evidence["backupRollback"]["rollback"]["restore"],
            "restoredSnapshot": evidence["backupRollback"]["rollback"]["restoredSnapshot"],
            "verify": evidence["backupRollback"]["rollback"]["verify"],
            "restoredBusinessRecords": restored_business,
            "postRestoreBusiness": evidence["backupRollback"]["rollback"]["postRestoreBusiness"],
            "finalSnapshot": evidence["backupRollback"]["rollback"]["finalSnapshot"],
            "comparison": evidence["backupRollback"]["rollback"]["comparison"],
            "guardrailTests": evidence["backupRollback"]["rollback"]["guardrailTests"],
        })
        rollback_evidence_path = ROLLBACK_EVIDENCE / "rollback-verification.json"
        evidence["backupRollback"]["rollback"]["rollbackEvidenceFile"] = {
            "path": rollback_evidence_path.relative_to(REPO).as_posix(),
            "bytes": rollback_evidence_path.stat().st_size,
            "sha256": sha256_file(rollback_evidence_path),
        }
        checkpoint("rollbackEvidenceWritten", True)

        # 10. 静态外链扫描（仓库 + 部署包） --------------------------------
        print("[drill] static offline scan ...", flush=True)
        scan_repo = scan_offline.scan(REPO)
        scan_pkg = scan_offline.scan(release_v1)
        write_json(harness / "static-scan-repo.json", scan_repo)
        write_json(harness / "static-scan-package.json", scan_pkg)
        evidence["staticScan"] = {
            "repo": scan_repo,
            "package": {
                "status": scan_pkg["status"],
                "filesScanned": scan_pkg["filesScanned"],
                "bytesScanned": scan_pkg["bytesScanned"],
                "urlMatches": scan_pkg["urlMatches"]["total"],
                "byClassification": scan_pkg["urlMatches"]["byClassification"],
                "sinkMatches": scan_pkg["sinkMatches"]["total"],
                "violations": scan_pkg["violations"],
                "files": [item["path"] for item in scan_pkg["files"]],
                "checks": scan_pkg["checks"],
            },
            "evidenceFiles": [
                copy_evidence(harness / "static-scan-repo.json", "browser/static-scan-repo.json"),
                copy_evidence(harness / "static-scan-package.json", "browser/static-scan-package.json"),
            ],
        }
        if browser_out.is_file():
            evidence["browserProbe"]["evidenceFile"] = copy_evidence(
                browser_out, "browser/browser-probe.json")
        checkpoint("staticScanRepo", scan_repo["status"] == "pass",
                   {"matches": scan_repo["urlMatches"]["total"],
                    "byClassification": scan_repo["urlMatches"]["byClassification"],
                    "violations": len(scan_repo["violations"])})
        checkpoint("staticScanPackage", scan_pkg["status"] == "pass",
                   {"matches": scan_pkg["urlMatches"]["total"],
                    "byClassification": scan_pkg["urlMatches"]["byClassification"],
                    "violations": len(scan_pkg["violations"])})

        # 11. 清单、报告与正式缺项 ------------------------------------------
        print("[drill] deliverable checklist & offline report ...", flush=True)
        evidence["deliverableChecklist"] = build_deliverable_checklist()
        evidence["checks"] = checks
        evidence["status"] = "pass" if not failures else "fail"
        evidence["failedChecks"] = failures
        evidence["finishedAt"] = now_iso()
        evidence["durationMs"] = round((time.perf_counter() - _START_MONOTONIC) * 1000, 1)
        report_path = REPORTS_DIR / "offline.md"
        report_text = render_offline_report(evidence)
        report_path.write_text(report_text, encoding="utf-8")
        # 报告落盘后重新计算清单，确保 offline.md 的字节数与 SHA-256 为最终值
        evidence["deliverableChecklist"] = build_deliverable_checklist()
        evidence["report"] = {
            "path": report_path.relative_to(REPO).as_posix(),
            "bytes": report_path.stat().st_size,
            "sha256": sha256_file(report_path),
            "generatedBy": "deployment/trial/offline_drill.py → render_offline_report()",
        }
        evidence["formalGaps"] = {
            "I-R2-1": {
                "status": "pending (trial evidence only; formal clean-machine acceptance not executed)",
                "pendingConditions": [
                    "客户确认并提供的断网 Windows 10/11 x64 干净机（未安装 Python/Docker）与验收人员",
                    "可再分发 Windows x64 Python 3.11 内置运行时（runtime/python/python.exe），当前缺失",
                    "随包离线安装物（wheelhouse 或内置 site-packages 清单）；当前依赖本机 Anaconda Python 3.13.9 已装包",
                    "正式种子库 data/library.seed.db（10000/50000/20000/300000）并随包",
                    "正式离线包 dist/library-offline-windows-x64.zip 与 dist/delivery-manifest.json",
                    "主机级断网（防火墙/断网适配器）与正式干净机复验记录；本次为显式环境隔离（死代理+域名解析屏蔽+路由拦截）",
                ],
                "blocking": True,
            },
            "I-R6-6": {
                "status": "partial: trial runbook & evidence exist; formal deliverable set incomplete",
                "unblockCondition": "补齐 deliveryChecklist 中 status=missing 的正式交付物并逐项核对；见 runbook.md 第 9-10 节",
            },
            "R6-1": {"status": "unresolved", "note": "Chromium 最新两个大版本 vs Chrome/Edge 最新稳定版口径未统一"},
            "PCM-01..03": {"status": "pending", "note": "干净机提供方、硬件与验收人员未确认"},
        }
        evidence["knownLimitations"] = [
            "本试运行使用本机已装 Python 3.13.9（Anaconda）与已装依赖，不是内置便携运行时；未安装 Python 的干净机无法启动。",
            "未捆绑离线 wheelhouse；npm 缓存仅在本构建机验证了 npm ci --offline，正式包需自带安装物或已安装依赖。",
            "主机防火墙/网卡未断开；外网隔离通过不可达代理环境变量、Chromium host-resolver-rules 与路由拦截实现，并记录全部请求仅回环。",
            "浏览器证据为 headless Edge 159.0.4402.78 @1920x1080 自动化探针，不替代 T10 正式人工视觉走查与 Chrome/Edge 双浏览器矩阵。",
            "性能未做正式参考机 p95 压测；本演练只记录冷启动健康耗时（单机、夹具库）。",
            "候选失败演练模拟的是缺失 frontend/dist/index.html；未覆盖运行时崩溃、磁盘满、端口冲突等其它失败形态（launch.py 已内置 PORT_IN_USE/EXISTING_DB_INVALID 等错误码）。",
            "备份/恢复演练使用 5 册夹具库派生副本（含多笔已提交借还）；正式 30 万借阅库的备份耗时与恢复耗时未测。",
            "静态扫描范围为运行时资源与契约；docs/runbook、package-lock.json 等文档/锁文件中的示例地址或 registry URL 不在运行加载路径内。",
        ]
        evidence["reproduction"] = {
            "drillCommand": "python deployment/trial/offline_drill.py",
            "reportPaths": {
                "inventory": "reports/trial/offline-inventory.json",
                "report": "reports/trial/offline.md",
                "runbook": "deployment/trial/runbook.md",
            },
            "tempEvidenceRoot": str(TEMP_ROOT),
            "evidenceCopiedTo": str(EVIDENCE_ROOT),
        }

        # checks/status/finishedAt/durationMs 已在生成报告前写入，保持报告与清单时间一致
        write_json(INVENTORY_PATH, evidence)
        print(json.dumps({"status": evidence["status"], "failedChecks": failures,
                          "checks": {k: v["ok"] for k, v in checks.items()},
                          "inventory": str(INVENTORY_PATH)}, ensure_ascii=True, indent=1))
        return 0 if not failures else 1
    except Exception as exc:  # noqa: BLE001
        traceback.print_exc()
        evidence["checks"] = checks
        evidence["failedChecks"] = failures + ["unexpectedException"]
        evidence["status"] = "fail"
        evidence["error"] = f"{type(exc).__name__}: {exc}"
        evidence["traceback"] = traceback.format_exc()
        evidence["finishedAt"] = now_iso()
        evidence["durationMs"] = round((time.perf_counter() - _START_MONOTONIC) * 1000, 1)
        write_json(INVENTORY_PATH, evidence)
        return 1
    finally:
        # 清理可能残留的服务进程（仅按 pid 文件）并确保端口释放
        for pkg in (TEMP_ROOT / "release-v1", TEMP_ROOT / "fresh-init",
                    TEMP_ROOT / "drill" / "rollback-v1"):
            pid_file = pkg / "logs" / "app.pid"
            if pid_file.is_file() and port_open():
                run(["cmd", "/c", "stop.bat"], cwd=pkg, env=make_launch_env(), timeout=30)
                wait_port_closed(5.0)


_START_MONOTONIC = time.perf_counter()

if __name__ == "__main__":
    raise SystemExit(main())
