"""Smart Library OS 试运行性能测量（tests/trial_experience/measure.py）。

测量对象：真实单进程集成应用 ``app/main.py``（``python -m uvicorn app.main:app``），
静态页面来自 ``frontend/dist``（必须按 app/README.md 以 VITE_API_MODE=real、
VITE_API_BASE=/api/v1 构建），接口为同源 ``/api/v1``。所有写入只使用独立临时库副本，
不修改仓库内任何业务源码。

测量规程（I-R2-3 / G-7）：
- 数据集：固定种子 20261228、截止 2026-11-30T23:59:59+08:00 的正式规模原型库
  （10000 book / 50000 copy / 20000 reader / 300000 loan），并复算规范化内容哈希。
- 单机单用户为正式结论口径；四并发（concurrency4_stability）仅记录稳定性。
- 默认预热 2 轮、正式 3 轮、API 每组每轮 100 次；冷、热缓存分记。
- p95 采用正式样本升序最近秩：sorted_samples[ceil(0.95 * N) - 1]。
- 浏览器慢指标（首屏、筛选重绘）默认每组每轮 5 次正式样本（--browser-samples-per-round
  可调至 100），小于 100 时 CSV 明确标 protocolComplete=false，不作为正式样本量验收结论。
- 冷缓存定义（必须阅读）：
  * API cold：每一轮（含预热轮）重启 uvicorn 进程，并把种子库复制为**新的磁盘文件**，
    使新一轮开始时 OS 文件页缓存未被本文件预热；应用后端每个请求新建 SQLite 连接。
    同一轮 100 次请求内第 1 次最冷、后续逐步命中 OS 缓存，CSV 以 sampleIndex 保留该顺序。
  * 浏览器 cold：每轮重启 uvicorn + 新数据库文件副本 + 全新浏览器 context +
    CDP Network.setCacheDisabled(true)（HTTP 缓存强制禁用）。应用未提供 Lighthouse TTI，
    首屏可交互采用“全部分区离开加载态后 80ms 稳定窗口”的可交互代理时间，
    并在 CSV extraJson 中记录 KPI/4 图/5 图等分项里程碑，报告中明确标注代理口径。

运行方式（仓库根目录）：
    # 首次需真实模式构建：
    $env:VITE_API_MODE="real"; $env:VITE_API_BASE="/api/v1"; npm --prefix frontend run build
    # 默认完整采集（约 25~40 分钟，取决于本机磁盘与 CPU）：
    python tests/trial_experience/measure.py
    # 正式参考机上按浏览器 100 次/轮复验：
    python tests/trial_experience/measure.py --browser-samples-per-round 100 --build
"""
from __future__ import annotations

import argparse
import concurrent.futures
import csv
import hashlib
import json
import math
import os
import platform
import shutil
import socket
import sqlite3
import statistics
import subprocess
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

import httpx  # noqa: E402

import tempfile


DEFAULT_WORK_DIR = Path(
    os.environ.get("TRIAL_PERF_WORK_DIR")
    or Path(tempfile.gettempdir()) / "opencode" / "trial-visual-performance"
)
CSV_FIELDS = [
    "metricGroup", "metricLabel", "query", "cacheState", "roundType", "roundIndex",
    "sampleIndex", "sampleValueMs", "thresholdMs", "thresholdRule", "thresholdComparison",
    "groupFormalNearestRankP95Ms", "protocolTargetSamplesPerRound",
    "protocolActualFormalSamplesPerRound", "protocolComplete", "concurrency",
    "httpStatus", "success", "browser", "sqliteVersion", "cacheNote", "extraJson",
]


# 预置阈值（唯一正式口径 G-7；100 ms 图表交互不采用）
GROUP_META = {
    "summary_filter": {
        "label": "汇总筛选（固定组合：阅览区×星期热力图聚合查询）",
        "thresholdMs": 500.0,
        "rule": "汇总筛选 p95<=500 ms（热缓存正式判定口径，冷缓存同时记录）",
    },
    "detail_pagination": {
        "label": "明细分页（loan_out_count 第 1 页 pageSize=20）",
        "thresholdMs": 300.0,
        "rule": "明细分页 p95<=300 ms（热缓存正式判定口径，冷缓存同时记录）",
    },
    "summary_cards_diag": {
        "label": "KPI 汇总卡片诊断探针（analytics/cards，非完整 100 次/轮协议）",
        "thresholdMs": 500.0,
        "rule": "汇总筛选 p95<=500 ms（仅诊断参考，protocolComplete=false）",
    },
    "first_screen_cold_data": {
        "label": "冷缓存首屏数据（全部 5 图分区与 KPI 均离开加载态）",
        "thresholdMs": 2000.0,
        "rule": "冷缓存首屏数据 p95<=2 s",
    },
    "first_screen_interactive": {
        "label": "首屏可交互代理时间（全部离开加载态后 80ms 稳定窗口）",
        "thresholdMs": 3000.0,
        "rule": "首屏可交互<=3 s（可交互代理口径，非 Lighthouse TTI）",
    },
    "filter_repaint_e2e": {
        "label": "筛选变更到受影响图表重绘完成端到端时间",
        "thresholdMs": 1000.0,
        "rule": "筛选重绘端到端 p95<=1 s",
    },
    "concurrency4_stability": {
        "label": "四并发稳定性（仅记录稳定性，不用单用户阈值判定）",
        "thresholdMs": None,
        "rule": "四并发仅测稳定性：无 5xx、无超时/异常、服务不崩溃",
    },
}


def nearest_rank(values: list[float], q: float = 0.95) -> float | None:
    if not values:
        return None
    ordered = sorted(values)
    rank = max(1, math.ceil(q * len(ordered)))
    return round(ordered[rank - 1], 3)


def percentile_summary(values: list[float]) -> dict:
    if not values:
        return {}
    return {
        "n": len(values),
        "min": round(min(values), 2),
        "p50NearestRank": nearest_rank(values, 0.50),
        "p95NearestRank": nearest_rank(values, 0.95),
        "max": round(max(values), 2),
        "mean": round(statistics.mean(values), 2),
    }


def port_busy(port: int) -> bool:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.settimeout(0.5)
        return s.connect_ex(("127.0.0.1", port)) == 0


def exe_product_version(path: str | None) -> str | None:
    if not path or not Path(path).exists():
        return None
    try:
        out = subprocess.run(
            ["powershell", "-NoProfile", "-Command",
             f"(Get-Item -LiteralPath '{path}').VersionInfo.ProductVersion"],
            capture_output=True, text=True, timeout=20,
        )
        return out.stdout.strip() or None
    except Exception:
        return None


def find_browsers() -> dict:
    candidates_edge = [
        r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
        r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
    ]
    candidates_chrome = [
        r"C:\Program Files\Google\Chrome\Application\chrome.exe",
        r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
        str(Path(os.environ.get("LOCALAPPDATA", "C:/nonexistent")) / "Google/Chrome/Application/chrome.exe"),
    ]
    edge = next((p for p in candidates_edge if Path(p).is_file()), None)
    chrome = next((p for p in candidates_chrome if Path(p).is_file()), None)
    return {
        "edgePath": edge,
        "edgeVersion": exe_product_version(edge),
        "chromePath": chrome,
        "chromeVersion": exe_product_version(chrome),
        "chromeAvailable": chrome is not None,
        "chromeSearchedPaths": candidates_chrome,
    }


def collect_environment(browser_info: dict) -> dict:
    info = {
        "capturedAtUtc": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "os": f"{platform.system()} {platform.release()} ({platform.version()})",
        "platformDetail": platform.platform(),
        "python": sys.version.split()[0],
        "pythonImplementation": platform.python_implementation(),
        "sqlite": sqlite3.sqlite_version,
        "fastapi": None,
        "uvicorn": None,
        "node": None,
        "cpuModel": None,
        "cpuPhysicalCores": None,
        "cpuLogicalCores": os.cpu_count(),
        "memoryTotalGB": None,
        "diskMediaType": None,
        "diskModel": None,
        "browsers": browser_info,
        "isConfirmedFourCore8GBReferenceMachine": False,
        "referenceMachineGap": "开发机非客户确认的四核/8GB 参考机，全部性能结果仅作试运行参考（A-16）",
    }
    try:
        import fastapi
        import uvicorn
        info["fastapi"] = fastapi.__version__
        info["uvicorn"] = uvicorn.__version__
    except Exception:
        pass
    try:
        out = subprocess.run(["node", "--version"], capture_output=True, text=True, timeout=10)
        info["node"] = out.stdout.strip()
    except Exception:
        pass
    try:
        ps = subprocess.run(
            ["powershell", "-NoProfile", "-Command",
             "$cpu=Get-CimInstance Win32_Processor|Select-Object -First 1 Name,NumberOfCores,NumberOfLogicalProcessors;"
             "$ram=[math]::Round((Get-CimInstance Win32_ComputerSystem).TotalPhysicalMemory/1GB,2);"
             "$disk=Get-PhysicalDisk|Where-Object MediaType -eq 'SSD'|Select-Object -First 1 FriendlyName,MediaType;"
             "@{cpu=$cpu;ramGB=$ram;ssd=$disk}|ConvertTo-Json -Compress"],
            capture_output=True, text=True, timeout=30,
        )
        d = json.loads(ps.stdout.strip())
        info["cpuModel"] = (d.get("cpu") or {}).get("Name")
        info["cpuPhysicalCores"] = (d.get("cpu") or {}).get("NumberOfCores")
        info["cpuLogicalCores"] = (d.get("cpu") or {}).get("NumberOfLogicalProcessors")
        info["memoryTotalGB"] = d.get("ramGB")
        ssd = d.get("ssd") or {}
        info["diskModel"] = ssd.get("FriendlyName")
        info["diskMediaType"] = ssd.get("MediaType")
    except Exception as exc:
        info["hardwareProbeError"] = str(exc)
    return info


def file_sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(8 * 1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def table_counts(db_path: Path) -> dict:
    conn = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True)
    try:
        return {t: conn.execute(f"SELECT COUNT(*) FROM {t}").fetchone()[0]
                for t in ("book", "copy", "reader", "loan", "copy_status_history")}
    finally:
        conn.close()


def prepare_formal_db(work_dir: Path) -> dict:
    db = work_dir / "formal-seed-20261228.db"
    expected = {"book": 10000, "copy": 50000, "reader": 20000, "loan": 300000}
    generated_now = False
    counts = table_counts(db) if db.exists() else {}
    if not all(counts.get(k) == v for k, v in expected.items()):
        if db.exists():
            db.unlink()
        cmd = [sys.executable, "-m", "experiments.data.generate_trial",
               "--seed", "20261228", "--as-of", "2026-11-30T23:59:59+08:00",
               "--output", str(db)]
        gen_log = work_dir / "generate-trial.log"
        with gen_log.open("w", encoding="utf-8") as fh:
            subprocess.run(cmd, cwd=str(REPO_ROOT), check=True, stdout=fh, stderr=subprocess.STDOUT)
        generated_now = True
    from experiments.data.common import connect_plain, normalized_content_hash
    conn = connect_plain(db)
    try:
        nh = normalized_content_hash(conn)
    finally:
        conn.close()
    meta_conn = sqlite3.connect(f"file:{db}?mode=ro", uri=True)
    try:
        meta = dict(meta_conn.execute("SELECT key, value FROM dataset_meta").fetchall())
        dims_empty = meta.get("emptyFilters", "")
    finally:
        meta_conn.close()
    upstream_hash = None
    de_path = REPO_ROOT / "reports" / "trial" / "data-experiments.json"
    if de_path.exists():
        de = json.loads(de_path.read_text(encoding="utf-8"))
        # 从上游实验报告中提取 64 位哈希字符串，仅作交叉比对
        raw = json.dumps(de)
        import re
        hashes = set(re.findall(r'"contentHash":\s*"([0-9a-f]{64})"', raw))
        upstream_hash = sorted(hashes)[0] if hashes else None
    return {
        "dbPath": str(db),
        "generatedInThisRun": generated_now,
        "seed": 20261228,
        "cutoffAt": "2026-11-30T23:59:59+08:00",
        "coreCounts": table_counts(db),
        "normalizedContentHash": nh["contentHash"],
        "datasetMetaContentHash": meta.get("contentHash"),
        "upstreamDataExperimentsHash": upstream_hash,
        "hashMatchesMeta": nh["contentHash"] == meta.get("contentHash"),
        "hashMatchesUpstream": (nh["contentHash"] == upstream_hash) if upstream_hash else None,
        "fileSha256": file_sha256(db),
        "dbSizeBytes": db.stat().st_size,
        "emptyFiltersFromManifest": dims_empty,
        "command": f"{sys.executable} -m experiments.data.generate_trial --seed 20261228 --as-of 2026-11-30T23:59:59+08:00 --output <db>",
    }


def clone_db(src: Path, dst: Path) -> None:
    for suffix in ("", "-wal", "-shm"):
        p = Path(str(dst) + suffix)
        if p.exists():
            p.unlink()
    shutil.copy2(src, dst)


class AppServer:
    """真实 app/main.py 子进程生命周期与访问日志静默等待。"""

    def __init__(self, db_path: Path, port: int, work_dir: Path, tag: str):
        self.db_path = db_path
        self.port = port
        self.log_path = work_dir / f"uvicorn-{tag}-{port}.log"
        self.proc: subprocess.Popen | None = None
        self.startupMs = None

    def start(self, expected_copies: int = 50000, timeout_s: float = 90.0) -> dict:
        if port_busy(self.port):
            raise RuntimeError(f"端口 {self.port} 已被占用，无法启动 app.main:app")
        env = dict(os.environ)
        env["LIBRARY_DB_PATH"] = str(self.db_path)
        env["APP_DIST_DIR"] = str(REPO_ROOT / "frontend" / "dist")
        env["PYTHONIOENCODING"] = "utf-8"
        env["PYTHONDONTWRITEBYTECODE"] = "1"
        log_fh = self.log_path.open("w", encoding="utf-8")
        t0 = time.perf_counter()
        self.proc = subprocess.Popen(
            [sys.executable, "-m", "uvicorn", "app.main:app",
             "--host", "127.0.0.1", "--port", str(self.port), "--access-log"],
            cwd=str(REPO_ROOT), env=env, stdout=log_fh, stderr=subprocess.STDOUT)
        self._log_fh = log_fh
        base = f"http://127.0.0.1:{self.port}"
        deadline = time.monotonic() + timeout_s
        first_healthy_ms = None
        while time.monotonic() < deadline:
            if self.proc.poll() is not None:
                tail = self.log_path.read_text(encoding="utf-8", errors="replace")[-2000:]
                raise RuntimeError(f"app.main 提前退出码 {self.proc.returncode}:\n{tail}")
            try:
                with httpx.Client(timeout=2.0) as c:
                    r = c.get(f"{base}/api/v1/health")
                    if r.status_code == 200:
                        if first_healthy_ms is None:
                            first_healthy_ms = (time.perf_counter() - t0) * 1000
                        ds = c.get(f"{base}/api/v1/meta/dataset", timeout=15.0).json()
                        if (ds.get("counts") or {}).get("copy") == expected_copies:
                            page = c.get(f"{base}/", timeout=15.0)
                            page_ms = (time.perf_counter() - t0) * 1000
                            self.startupMs = {
                                "firstHealthyMs": round(first_healthy_ms, 1),
                                "staticIndex200Ms": round(page_ms, 1),
                                "datasetCounts": ds.get("counts"),
                                "asOf": ds.get("cutoffAt"),
                            }
                            return self.startupMs
            except Exception:
                pass
            time.sleep(0.15)
        raise TimeoutError(f"app.main 未在 {timeout_s}s 内就绪（{self.db_path}）")

    def wait_log_quiet(self, quiet_s: float = 1.5, timeout_s: float = 90.0) -> None:
        deadline = time.monotonic() + timeout_s
        last_size = self.log_path.stat().st_size if self.log_path.exists() else 0
        last_change = time.monotonic()
        while time.monotonic() < deadline:
            time.sleep(0.25)
            size = self.log_path.stat().st_size if self.log_path.exists() else 0
            if size != last_size:
                last_size = size
                last_change = time.monotonic()
            elif time.monotonic() - last_change >= quiet_s:
                return

    def stop(self) -> None:
        if self.proc is not None and self.proc.poll() is None:
            self.proc.terminate()
            try:
                self.proc.wait(timeout=15)
            except subprocess.TimeoutExpired:
                self.proc.kill()
                self.proc.wait(timeout=10)
        if getattr(self, "_log_fh", None):
            try:
                self._log_fh.close()
            except Exception:
                pass
        deadline = time.monotonic() + 10
        while port_busy(self.port) and time.monotonic() < deadline:
            time.sleep(0.2)

    def __enter__(self):
        self.start()
        return self

    def __exit__(self, *exc):
        self.stop()


def run_node_perf(mode: str, base: str, cache_state: str, plan: list[dict],
                  edge_path: str, work_dir: Path, log_file: Path,
                  group_name: str, target_per_round: int = 100) -> tuple[list[dict], str]:
    script = REPO_ROOT / "tests" / "trial_experience" / "browser_perf.mjs"
    out_json = work_dir / f"node-perf-{group_name}-{cache_state}-{len(plan)}r-{int(time.time())}.json"
    plan_json = json.dumps(plan, ensure_ascii=False)
    cmd = [
        "node", str(script), "--mode", mode, "--base", base, "--cache", cache_state,
        "--executable", edge_path, "--rounds-plan", plan_json,
        "--round-type", plan[0]["roundType"], "--round", str(plan[0]["roundIndex"]),
        "--samples", str(plan[0]["samples"]), "--log-file", str(log_file),
        "--group", group_name, "--target-samples", str(target_per_round),
    ]
    result = subprocess.run(cmd, cwd=str(REPO_ROOT), capture_output=True, text=True,
                            encoding="utf-8", timeout=3600)
    if result.returncode != 0:
        raise RuntimeError(f"browser_perf.mjs 失败：\n{result.stderr[-3000:]}\n{result.stdout[-1000:]}")
    payload = json.loads(result.stdout)
    out_json.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    return payload["samples"], payload["browserVersion"]


def add_sample_row(rows: list[dict], group: str, sample: dict, target_per_round: int,
                   actual_per_round: int, protocol_complete: bool, concurrency: int,
                   browser_name: str, cache_note: str, sqlite_version: str) -> None:
    meta = GROUP_META[group]
    rows.append({
        "metricGroup": group,
        "metricLabel": meta["label"],
        "query": sample["query"],
        "cacheState": sample["cacheState"],
        "roundType": sample["roundType"],
        "roundIndex": sample["roundIndex"],
        "sampleIndex": sample["sampleIndex"],
        "sampleValueMs": round(float(sample["sampleValueMs"]), 3),
        "thresholdMs": meta["thresholdMs"] if meta["thresholdMs"] is not None else "",
        "thresholdRule": meta["rule"],
        "thresholdComparison": "",  # 汇总后回填
        "groupFormalNearestRankP95Ms": "",  # 汇总后回填
        "protocolTargetSamplesPerRound": target_per_round,
        "protocolActualFormalSamplesPerRound": actual_per_round,
        "protocolComplete": "true" if protocol_complete else "false",
        "concurrency": concurrency,
        "httpStatus": sample.get("httpStatus", ""),
        "success": sample.get("success", ""),
        "browser": browser_name,
        "sqliteVersion": sqlite_version,
        "cacheNote": cache_note,
        "extraJson": json.dumps(sample.get("extra", {}), ensure_ascii=False, separators=(",", ":")),
    })


def finalize_group(rows: list[dict], group: str, cache_state: str, target_per_round: int,
                   actual_per_round: int, protocol_complete: bool) -> dict:
    formal = [r for r in rows if r["metricGroup"] == group and r["cacheState"] == cache_state
              and r["roundType"] == "formal"]
    values = [r["sampleValueMs"] for r in formal]
    p95 = nearest_rank(values, 0.95)
    meta = GROUP_META[group]
    threshold = meta["thresholdMs"]
    cmp_result = "not_applicable"
    if threshold is not None and p95 is not None:
        cmp_result = "pass" if p95 <= threshold else "fail"
    for r in formal:
        r["groupFormalNearestRankP95Ms"] = p95 if p95 is not None else ""
        r["thresholdComparison"] = cmp_result
    per_round = {}
    for r_idx in sorted({r["roundIndex"] for r in formal}):
        rv = [r["sampleValueMs"] for r in formal if r["roundIndex"] == r_idx]
        per_round[str(r_idx)] = percentile_summary(rv)
    return {
        "group": group,
        "cacheState": cache_state,
        "thresholdMs": threshold,
        "rule": meta["rule"],
        "formalStats": percentile_summary(values),
        "perRoundStats": per_round,
        "thresholdComparison": cmp_result,
        "protocolTargetSamplesPerRound": target_per_round,
        "protocolActualFormalSamplesPerRound": actual_per_round,
        "protocolComplete": protocol_complete,
        "formalApplicability": "non_reference_machine" + ("_and_incomplete_sample_protocol" if not protocol_complete else ""),
    }


def measure_api_group(group: str, cache_state: str, src_db: Path, work_dir: Path, port: int,
                      path: str, params: dict, samples_per_round: int,
                      warmup_samples_per_round: int | None = None,
                      protocol_complete: bool = True) -> tuple[list[dict], dict]:
    warm_wu = samples_per_round if warmup_samples_per_round is None else warmup_samples_per_round
    rows: list[dict] = []
    plan = ([{"roundType": "warmup", "roundIndex": r, "samples": warm_wu} for r in (1, 2)]
            + [{"roundType": "formal", "roundIndex": r, "samples": samples_per_round} for r in (1, 2, 3)])
    url = f"http://127.0.0.1:{port}{path}"
    cache_note = (
        "cold: 每轮重启 app.main 进程并复制全新数据库文件（新一轮起点 OS 文件缓存冷），"
        "应用每请求新建 SQLite 连接（SQLite 页缓存每请求冷）；轮内 sampleIndex=1 最冷、后续逐步命中 OS 缓存"
        if cache_state == "cold" else
        "warm: 同一 uvicorn 进程与同一数据库文件副本连续运行，完成 2 轮预热后测量；应用每请求新建 SQLite 连接、OS 文件缓存热"
    )
    if cache_state == "warm":
        db_copy = work_dir / f"run-{group}-warm.db"
        clone_db(src_db, db_copy)
        server = AppServer(db_copy, port, work_dir, f"{group}-warm")
        server.start()
        try:
            with httpx.Client(timeout=60.0) as client:
                for step in plan:
                    for i in range(step["samples"]):
                        t0 = time.perf_counter()
                        status = None
                        ok = False
                        extra = {}
                        try:
                            resp = client.get(url, params=params)
                            status = resp.status_code
                            ok = 200 <= status < 300
                            body = resp.json()
                            extra = {"bytes": len(resp.content)}
                            if isinstance(body, dict) and isinstance(body.get("items"), list):
                                extra["itemCount"] = len(body["items"])
                                if "total" in body:
                                    extra["total"] = body["total"]
                        except Exception as exc:
                            extra = {"error": f"{type(exc).__name__}: {exc}"}
                        elapsed = (time.perf_counter() - t0) * 1000
                        rows.append({
                            "metricGroup": group, "metricLabel": GROUP_META[group]["label"],
                            "query": f"GET {path}?{httpx.QueryParams(params)}",
                            "cacheState": cache_state, "roundType": step["roundType"],
                            "roundIndex": step["roundIndex"], "sampleIndex": i + 1,
                            "sampleValueMs": round(elapsed, 3),
                            "thresholdMs": GROUP_META[group]["thresholdMs"] or "",
                            "thresholdRule": GROUP_META[group]["rule"],
                            "thresholdComparison": "", "groupFormalNearestRankP95Ms": "",
                            "protocolTargetSamplesPerRound": 100,
                            "protocolActualFormalSamplesPerRound": samples_per_round,
                            "protocolComplete": "true" if protocol_complete else "false",
                            "concurrency": 1, "httpStatus": status or "", "success": ok,
                            "browser": "", "sqliteVersion": sqlite3.sqlite_version,
                            "cacheNote": cache_note,
                            "extraJson": json.dumps(extra, ensure_ascii=False, separators=(",", ":")),
                        })
            server.wait_log_quiet()
        finally:
            server.stop()
        summary = finalize_group(rows, group, cache_state, 100, samples_per_round, protocol_complete)
        summary["startup"] = server.startupMs
        return rows, summary

    # cold: 每轮新进程 + 新数据库文件副本
    for step in plan:
        tag = f"{group}-cold-r{step['roundIndex']}-{step['roundType']}"
        db_copy = work_dir / f"{tag}.db"
        clone_db(src_db, db_copy)
        server = AppServer(db_copy, port, work_dir, tag)
        server.start()
        try:
            with httpx.Client(timeout=60.0) as client:
                for i in range(step["samples"]):
                    t0 = time.perf_counter()
                    status = None
                    ok = False
                    extra = {}
                    try:
                        resp = client.get(url, params=params)
                        status = resp.status_code
                        ok = 200 <= status < 300
                        body = resp.json()
                        extra = {"bytes": len(resp.content)}
                        if isinstance(body, dict) and isinstance(body.get("items"), list):
                            extra["itemCount"] = len(body["items"])
                            if "total" in body:
                                extra["total"] = body["total"]
                    except Exception as exc:
                        extra = {"error": f"{type(exc).__name__}: {exc}"}
                    elapsed = (time.perf_counter() - t0) * 1000
                    extra["roundFreshProcess"] = True
                    extra["roundFreshDbFile"] = True
                    rows.append({
                        "metricGroup": group, "metricLabel": GROUP_META[group]["label"],
                        "query": f"GET {path}?{httpx.QueryParams(params)}",
                        "cacheState": cache_state, "roundType": step["roundType"],
                        "roundIndex": step["roundIndex"], "sampleIndex": i + 1,
                        "sampleValueMs": round(elapsed, 3),
                        "thresholdMs": GROUP_META[group]["thresholdMs"] or "",
                        "thresholdRule": GROUP_META[group]["rule"],
                        "thresholdComparison": "", "groupFormalNearestRankP95Ms": "",
                        "protocolTargetSamplesPerRound": 100,
                        "protocolActualFormalSamplesPerRound": samples_per_round,
                        "protocolComplete": "true" if protocol_complete else "false",
                        "concurrency": 1, "httpStatus": status or "", "success": ok,
                        "browser": "", "sqliteVersion": sqlite3.sqlite_version,
                        "cacheNote": cache_note,
                        "extraJson": json.dumps(extra, ensure_ascii=False, separators=(",", ":")),
                    })
            server.wait_log_quiet()
        finally:
            server.stop()
        # 删除当轮大体积冷库副本，保留哈希与日志证据
        for suffix in ("", "-wal", "-shm"):
            p = Path(str(db_copy) + suffix)
            if p.exists():
                p.unlink()
    summary = finalize_group(rows, group, cache_state, 100, samples_per_round, protocol_complete)
    cold_first_samples = [r["sampleValueMs"] for r in rows
                          if r["cacheState"] == "cold" and r["roundType"] == "formal" and r["sampleIndex"] == 1]
    summary["coldRoundFirstSampleStats"] = percentile_summary(cold_first_samples)
    return rows, summary


def measure_concurrency4(src_db: Path, work_dir: Path, port: int, per_round: int = 100) -> tuple[list[dict], dict]:
    group = "concurrency4_stability"
    db_copy = work_dir / "run-concurrency4.db"
    clone_db(src_db, db_copy)
    server = AppServer(db_copy, port, work_dir, "concurrency4")
    server.start()
    rows: list[dict] = []
    url = f"http://127.0.0.1:{port}/api/v1/analytics/details/loan_out_count"
    params = {"startDate": "2026-11-01", "endDate": "2026-12-01", "page": 1, "pageSize": 20}
    try:
        plan = ([{"roundType": "warmup", "roundIndex": r, "samples": per_round} for r in (1, 2)]
                + [{"roundType": "formal", "roundIndex": r, "samples": per_round} for r in (1, 2, 3)])
        for step in plan:
            t_start = time.perf_counter()
            def one(idx: int):
                # 每线程独立客户端连接池，4 个固定 worker 并发提交
                with httpx.Client(timeout=60.0) as client:
                    t0 = time.perf_counter()
                    code = None
                    ok = False
                    err = None
                    try:
                        resp = client.get(url, params={**params, "page": (idx % 5) + 1})
                        code = resp.status_code
                        ok = code == 200
                    except Exception as exc:
                        err = f"{type(exc).__name__}: {exc}"
                    return idx, round((time.perf_counter() - t0) * 1000, 3), code, ok, err
            with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
                results = list(pool.map(one, range(step["samples"])))
            wall_s = time.perf_counter() - t_start
            for idx, ms, code, ok, err in results:
                rows.append({
                    "metricGroup": group, "metricLabel": GROUP_META[group]["label"],
                    "query": f"GET /api/v1/analytics/details/loan_out_count?page={(idx % 5) + 1}&pageSize=20&startDate=2026-11-01&endDate=2026-12-01",
                    "cacheState": "warm", "roundType": step["roundType"],
                    "roundIndex": step["roundIndex"], "sampleIndex": idx + 1,
                    "sampleValueMs": ms, "thresholdMs": "", "thresholdRule": GROUP_META[group]["rule"],
                    "thresholdComparison": "not_applicable", "groupFormalNearestRankP95Ms": "",
                    "protocolTargetSamplesPerRound": 100, "protocolActualFormalSamplesPerRound": per_round,
                    "protocolComplete": "true" if per_round == 100 else "false", "concurrency": 4,
                    "httpStatus": code or "", "success": ok, "browser": "",
                    "sqliteVersion": sqlite3.sqlite_version,
                    "cacheNote": "warm；4 并发稳定性测试，不套用单机单用户 p95 门槛",
                    "extraJson": json.dumps({"wallSecondsRound": round(wall_s, 2),
                                             "throughputRps": round(step["samples"] / wall_s, 3),
                                             "error": err}, ensure_ascii=False),
                })
            server.wait_log_quiet()
    finally:
        server.stop()
    formal = [r for r in rows if r["roundType"] == "formal"]
    n = len(formal)
    success_n = sum(1 for r in formal if r["success"] is True)
    codes: dict[str, int] = {}
    for r in formal:
        k = str(r["httpStatus"])
        codes[k] = codes.get(k, 0) + 1
    stats = percentile_summary([r["sampleValueMs"] for r in formal])
    stable = success_n == n and codes.get("5xx", 0) == 0 and not any(int(k) >= 500 for k in codes if k != "None")
    summary = {
        "group": group, "cacheState": "warm", "formalRequests": n,
        "successCount": success_n, "successRate": round(success_n / n, 6) if n else 0,
        "httpStatusCounts": codes, "latencyStatsMs": stats,
        "stabilityPass": stable, "concurrency": 4, "protocolComplete": per_round == 100,
        "note": "四并发只判定稳定性（全部 HTTP 200、无 5xx/超时），延迟不作正式性能验收阈值",
    }
    return rows, summary


def verify_frontend_real_build() -> dict:
    dist = REPO_ROOT / "frontend" / "dist"
    index = dist / "index.html"
    if not index.is_file():
        raise RuntimeError("缺少 frontend/dist/index.html，请先按 app/README.md 构建真实模式前端")
    js_files = list((dist / "assets").glob("*.js"))
    has_api = any("/api/v1" in p.read_text(encoding="utf-8", errors="ignore") for p in js_files)
    return {
        "distIndex": str(index),
        "jsFileCount": len(js_files),
        "containsApiV1": has_api,
        "distBuiltAt": datetime.fromtimestamp(index.stat().st_mtime, tz=timezone.utc).isoformat(timespec="seconds"),
        "indexSha256": file_sha256(index),
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="试运行视觉/性能证据：真实 app/main.py API、首屏与筛选重绘测量")
    parser.add_argument("--work-dir", type=Path, default=DEFAULT_WORK_DIR)
    parser.add_argument("--output-csv", type=Path, default=REPO_ROOT / "reports" / "trial" / "performance-samples.csv")
    parser.add_argument("--port", type=int, default=18765)
    parser.add_argument("--samples-per-round", type=int, default=100, help="API 正式组每组每轮样本数（默认 100）")
    parser.add_argument("--browser-samples-per-round", type=int, default=5,
                        help="浏览器慢指标正式样本每轮次数（默认 5；正式参考机复验应传 100）")
    parser.add_argument("--groups", default="summary_filter,detail_pagination,summary_cards_diag,browser,stability",
                        help="逗号分隔子集")
    parser.add_argument("--build", action="store_true", help="先按 VITE_API_MODE=real VITE_API_BASE=/api/v1 构建前端")
    parser.add_argument("--resume", action="store_true", help="从 work-dir/measure-checkpoint.json 恢复已完成的 API/稳定性子组")
    args = parser.parse_args()

    args.work_dir.mkdir(parents=True, exist_ok=True)
    selected = {s.strip() for s in args.groups.split(",") if s.strip()}
    if args.build:
        env = {**os.environ, "VITE_API_MODE": "real", "VITE_API_BASE": "/api/v1"}
        subprocess.run(["npm", "--prefix", "frontend", "run", "build"], cwd=str(REPO_ROOT),
                       env=env, check=True, shell=(os.name == "nt"))

    frontend_info = verify_frontend_real_build()
    browsers = find_browsers()
    env_info = collect_environment(browsers)
    dataset_info = prepare_formal_db(args.work_dir)
    print(f"[measure] 正式库行数 {dataset_info['coreCounts']} hash={dataset_info['normalizedContentHash']}", flush=True)

    src_db = Path(dataset_info["dbPath"])
    ckpt_path = args.work_dir / "measure-checkpoint.json"
    rows: list[dict] = []
    summaries: list[dict] = []
    done_keys: set[str] = set()
    if args.resume and ckpt_path.exists():
        ck = json.loads(ckpt_path.read_text(encoding="utf-8"))
        rows = ck.get("rows", [])
        summaries = ck.get("summaries", [])
        done_keys = set(ck.get("doneKeys", []))

    def save_ckpt():
        tmp = ckpt_path.with_suffix(".tmp.json")
        tmp.write_text(json.dumps({"doneKeys": sorted(done_keys), "rows": rows, "summaries": summaries},
                                  ensure_ascii=False), encoding="utf-8")
        tmp.replace(ckpt_path)

    s_api = args.samples_per_round
    protocol_full_api = s_api == 100

    def log(msg: str):
        print(f"[measure {datetime.now().strftime('%H:%M:%S')}] {msg}", flush=True)

    # 1. 汇总筛选（固定热力图聚合查询，热/冷各预热 2 + 正式 3 轮）
    for group_name, path_api, params_api in [
        ("summary_filter", "/api/v1/analytics/heatmap", {"startDate": "2026-11-01", "endDate": "2026-12-01"}),
        ("detail_pagination", "/api/v1/analytics/details/loan_out_count",
         {"startDate": "2026-11-01", "endDate": "2026-12-01", "page": 1, "pageSize": 20}),
    ]:
        if group_name not in selected:
            continue
        for cs in ("warm", "cold"):
            ck_key = f"{group_name}:{cs}"
            if ck_key in done_keys:
                log(f"{ck_key} 已由 checkpoint 恢复，跳过")
                continue
            log(f"{ck_key} 开始")
            r, s = measure_api_group(
                group_name, cs, src_db, args.work_dir, args.port, path_api, params_api,
                s_api, protocol_complete=protocol_full_api)
            rows.extend(r)
            summaries.append(s)
            done_keys.add(ck_key)
            save_ckpt()
            log(f"{ck_key} 完成 formal p95={s['formalStats'].get('p95NearestRank')} ms")

    # 3. KPI 卡片汇总诊断探针（默认少量样本，明确非完整协议）
    if "summary_cards_diag" in selected:
        for cs in ("warm", "cold"):
            ck_key = f"summary_cards_diag:{cs}"
            if ck_key in done_keys:
                continue
            log(f"{ck_key} 开始（诊断探针）")
            r, s = measure_api_group(
                "summary_cards_diag", cs, src_db, args.work_dir, args.port,
                "/api/v1/analytics/cards",
                {"startDate": "2026-11-01", "endDate": "2026-12-01"},
                5, warmup_samples_per_round=3, protocol_complete=False)
            rows.extend(r)
            summaries.append(s)
            done_keys.add(ck_key)
            save_ckpt()
            log(f"{ck_key} 完成 formal p95={s['formalStats'].get('p95NearestRank')} ms")

    # 4. 浏览器：冷缓存首屏数据与可交互（每轮独立进程 + 新 DB 副本 + 新 context + 禁 HTTP 缓存）
    if "browser" in selected and "browser:all" not in done_keys:
        edge_path = browsers.get("edgePath")
        if not edge_path:
            raise RuntimeError("未找到本机 Edge，浏览器测量无法执行")
        n_b = args.browser_samples_per_round
        b_proto_full = n_b == 100
        fs_rows_cold: list[dict] = []
        for step in ([{"roundType": "warmup", "roundIndex": r} for r in (1, 2)]
                     + [{"roundType": "formal", "roundIndex": r} for r in (1, 2, 3)]):
            tag = f"fs-cold-{step['roundType']}-{step['roundIndex']}"
            db_copy = args.work_dir / f"{tag}.db"
            clone_db(src_db, db_copy)
            server = AppServer(db_copy, args.port, args.work_dir, tag)
            startup = server.start()
            log(f"首屏冷缓存轮次 {step['roundType']}#{step['roundIndex']} 开始（样本 {n_b}）")
            try:
                samples, bver = run_node_perf(
                    "first-screen", f"http://127.0.0.1:{args.port}", "cold",
                    [{"roundType": step["roundType"], "roundIndex": step["roundIndex"], "samples": n_b}],
                    edge_path, args.work_dir, server.log_path, "first_screen_cold_data", 100)
            finally:
                server.stop()
            for suffix in ("", "-wal", "-shm"):
                p = Path(str(db_copy) + suffix)
                if p.exists():
                    p.unlink()
            cache_note = ("cold: 每轮新 uvicorn 进程+新数据库文件副本，每样本全新浏览器 context 且 CDP 禁用 HTTP 缓存；"
                          "首屏数据取全部 5 图分区+KPI 离开加载态（另在 extraJson 记录 4 图+KPI 较宽里程碑）")
            for s in samples:
                fs_rows_cold.append({
                    **s, "sampleValueMs": s["sampleValueMs"],
                    "extra": {**s["extra"], "startupMs": startup},
                })
                data_row = dict(fs_rows_cold[-1])
                # 先存临时原始值，稍后统一 add_sample_row
                data_row["_interactive"] = s.get("interactiveMs")
                fs_rows_cold[-1] = data_row

        # 展开为 first_screen_cold_data 与 first_screen_interactive 两组行
        group_tmp: list[dict] = []
        browser_name = f"Edge {browsers.get('edgeVersion') or 'unknown'} (Chromium {bver})"
        for item in fs_rows_cold:
            data_sample = {"query": item["query"], "cacheState": "cold", "roundType": item["roundType"],
                           "roundIndex": item["roundIndex"], "sampleIndex": item["sampleIndex"],
                           "sampleValueMs": item["sampleValueMs"], "httpStatus": 200, "success": True,
                           "extra": item["extra"]}
            add_sample_row(group_tmp, "first_screen_cold_data", data_sample, 100, n_b, b_proto_full,
                           1, browser_name, "cold: 新进程+新DB文件+新浏览器context+CDP禁用HTTP缓存", sqlite3.sqlite_version)
            inter_sample = {**data_sample, "sampleValueMs": item.get("_interactive") or item["sampleValueMs"]}
            add_sample_row(group_tmp, "first_screen_interactive", inter_sample, 100, n_b, b_proto_full,
                           1, browser_name, "cold: 同上；可交互为代理指标（非 Lighthouse TTI）", sqlite3.sqlite_version)
        for gname in ("first_screen_cold_data", "first_screen_interactive"):
            formal_vals = [r["sampleValueMs"] for r in group_tmp if r["metricGroup"] == gname and r["roundType"] == "formal"]
            p95 = nearest_rank(formal_vals, 0.95)
            threshold = GROUP_META[gname]["thresholdMs"]
            cmp_res = "pass" if (p95 is not None and p95 <= threshold) else "fail"
            for r in group_tmp:
                if r["metricGroup"] == gname:
                    if r["roundType"] == "formal":
                        r["groupFormalNearestRankP95Ms"] = p95
                        r["thresholdComparison"] = cmp_res
                    else:
                        r["thresholdComparison"] = cmp_res
            summaries.append({
                "group": gname, "cacheState": "cold", "thresholdMs": threshold,
                "formalStats": percentile_summary(formal_vals), "thresholdComparison": cmp_res,
                "protocolTargetSamplesPerRound": 100, "protocolActualFormalSamplesPerRound": n_b,
                "protocolComplete": b_proto_full,
                "formalApplicability": "non_reference_machine" + ("" if b_proto_full else "_and_incomplete_sample_protocol"),
                "note": "交互里程碑为代理口径；lenient fourChartsPlusKpi 样本见 CSV extraJson",
            })
        rows.extend(group_tmp)

        # 5. 筛选重绘端到端（warm：同一页面、同一服务端连续预热 2 轮 + 正式 3 轮）
        n_fr = n_b
        log(f"筛选重绘端到端 warm 开始（每轮 {n_fr}）")
        plan_fr = ([{"roundType": "warmup", "roundIndex": r, "samples": n_fr} for r in (1, 2)]
                   + [{"roundType": "formal", "roundIndex": r, "samples": n_fr} for r in (1, 2, 3)])
        db_warm = args.work_dir / "run-browser-fr-warm.db"
        clone_db(src_db, db_warm)
        server = AppServer(db_warm, args.port, args.work_dir, "fr-warm")
        server.start()
        try:
            samples_fr, bver = run_node_perf(
                "filter-repaint", f"http://127.0.0.1:{args.port}", "warm", plan_fr,
                edge_path, args.work_dir, server.log_path, "filter_repaint_e2e", 100)
        finally:
            server.stop()
        browser_name = f"Edge {browsers.get('edgeVersion') or 'unknown'} (Chromium {bver})"
        for s in samples_fr:
            add_sample_row(rows, "filter_repaint_e2e", s, 100, n_fr, b_proto_full, 1,
                           browser_name, "warm: 同一浏览器页面、同一 app.main 进程与数据库，完成自身 2 轮预热后正式测量",
                           sqlite3.sqlite_version)
        summaries.append(finalize_group(rows, "filter_repaint_e2e", "warm", 100, n_fr, b_proto_full))
        done_keys.add("browser:all")
        save_ckpt()

    # 6. 四并发稳定性
    if "stability" in selected and "stability" not in done_keys:
        log("concurrency4_stability 开始")
        r, s = measure_concurrency4(src_db, args.work_dir, args.port, per_round=s_api)
        rows.extend(r)
        summaries.append(s)
        done_keys.add("stability")
        save_ckpt()

    # 四并发回填 groupFormalNearestRankP95Ms（仅展示，不作判定）
    formal_stab = [r["sampleValueMs"] for r in rows if r["metricGroup"] == "concurrency4_stability" and r["roundType"] == "formal"]
    p95_stab = nearest_rank(formal_stab, 0.95)
    for r in rows:
        if r["metricGroup"] == "concurrency4_stability" and r["roundType"] == "formal":
            r["groupFormalNearestRankP95Ms"] = p95_stab

    args.output_csv.parent.mkdir(parents=True, exist_ok=True)
    with args.output_csv.open("w", newline="", encoding="utf-8-sig") as fh:
        writer = csv.DictWriter(fh, fieldnames=CSV_FIELDS)
        writer.writeheader()
        writer.writerows(rows)

    summary_payload = {
        "generatedAtUtc": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "environment": env_info,
        "frontendBuild": frontend_info,
        "dataset": dataset_info,
        "serverEntry": "app.main:app（python -m uvicorn app.main:app --host 127.0.0.1 --port <port>）",
        "p95Method": "正式样本升序最近秩 sorted[ceil(0.95*N)-1]；仅统计 roundType=formal 样本",
        "coldCacheDefinition": "API cold 每轮重启进程并复制新数据库文件，轮内按 sampleIndex 递增逐步热化；浏览器 cold 每轮新进程+新DB文件+全新浏览器context+CDP禁用HTTP缓存",
        "groups": summaries,
        "csvPath": (str(args.output_csv.relative_to(REPO_ROOT)).replace("\\", "/")
                    if args.output_csv.resolve().is_relative_to(REPO_ROOT.resolve())
                    else str(args.output_csv)),
        "csvRows": len(rows),
        "commandLine": [sys.executable, *sys.argv],
    }
    summary_path = args.work_dir / "performance-summary.json"
    summary_path.write_text(json.dumps(summary_payload, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({"csv": str(args.output_csv), "rows": len(rows), "summary": str(summary_path),
                      "groupSummary": summaries}, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
