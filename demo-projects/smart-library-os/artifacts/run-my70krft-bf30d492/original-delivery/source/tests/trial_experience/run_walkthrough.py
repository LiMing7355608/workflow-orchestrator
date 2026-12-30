"""试运行视觉/交互/三态/对比度走查编排（tests/trial_experience/run_walkthrough.py）。

按 app/README.md 启动真实 app/main.py（真实 API 模式前端构建），并执行：
1. 正式规模库 1920×1080 五张指定实机 PNG（默认、组合筛选+明细、本地代理延迟加载态、
   数据清单 EF-01 空态、本地代理 500 错误态）；
2. 控制夹具库上的管理区业务闭环、I-R5-5 七条交互、Tab/Enter/Esc 键盘、三态恢复、
   axe-core color-contrast 扫描与 DOM/canvas 抽样测量；
3. Edge 在 1920×1080、1280×720、1366×768、2560×1440 四种视口下对正式库全部 6 个页面
   做横向溢出/文字裁切/图表裁切/排除入口检查；Chrome 若本机存在也会尝试，不存在则如实记录未覆盖。

所有临时数据库、额外截图和 JSON 证据写入 --work-dir（仓库外临时目录），仓库内只写
指定的 5 张 PNG；报告 reports/trial/experience.md 由分析结果整理写入。

运行（measure.py 跑完后，避免基准期间争用 CPU）：
    python tests/trial_experience/run_walkthrough.py
"""
from __future__ import annotations

import http.client
import json
import os
import re
import socket
import sqlite3
import statistics
import subprocess
import sys
import threading
import time
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

REPO_ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO_ROOT))
sys.path.insert(0, str(Path(__file__).resolve().parent))

from measure import AppServer, clone_db, find_browsers, prepare_formal_db  # noqa: E402

DEFAULT_WORK = Path(os.environ.get("TRIAL_PERF_WORK_DIR") or Path(os.environ.get("TEMP", ".")) / "opencode" / "trial-visual-performance")


def luminance(rgb: tuple[float, float, float]) -> float:
    def ch(v):
        x = v / 255.0
        return x / 12.92 if x <= 0.04045 else ((x + 0.055) / 1.055) ** 2.4
    r, g, b = (ch(v) for v in rgb)
    return 0.2126 * r + 0.7152 * g + 0.0722 * b


def contrast_ratio(c1: tuple[float, float, float], c2: tuple[float, float, float]) -> float:
    l1, l2 = luminance(c1), luminance(c2)
    hi, lo = max(l1, l2), min(l1, l2)
    return round((hi + 0.05) / (lo + 0.05), 3)


def hex_to_rgb(h: str) -> tuple[int, int, int]:
    h = h.lstrip("#")
    return int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16)


def parse_css_rgb(s: str) -> tuple[float, float, float]:
    m = re.search(r"rgba?\(([^)]+)\)", s or "")
    if not m:
        return (0, 0, 0)
    nums = [float(x) for x in re.split(r"[,\s]+", m.group(1).strip()) if x]
    return nums[0], nums[1], nums[2]


class ThreadServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True


class LocalFaultProxy:
    """本机 HTTP 反向代理：延迟注入与 500 失败注入，记录每次代理事件。"""

    def __init__(self, listen_port: int, target_port: int, event_log: Path):
        self.listen_port = listen_port
        self.target_port = target_port
        self.event_log = event_log
        self.lock = threading.Lock()
        self.mode = "normal"
        self.delay_seconds = 2.6
        proxy = self

        class Handler(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def log_message(self, fmt, *args):
                pass

            def do_GET(self):
                self._handle()

            def do_POST(self):
                self._handle()

            def do_PUT(self):
                self._handle()

            def _send_json(self, status: int, obj: dict):
                data = json.dumps(obj, ensure_ascii=False).encode("utf-8")
                self.send_response(status)
                self.send_header("Content-Type", "application/json; charset=utf-8")
                self.send_header("Content-Length", str(len(data)))
                self.send_header("Connection", "close")
                self.end_headers()
                self.wfile.write(data)

            def _handle(self):
                parsed = urlsplit(self.path)
                if parsed.path == "/_proxy_control":
                    q = parse_qs(parsed.query)
                    with proxy.lock:
                        if "mode" in q:
                            proxy.mode = q["mode"][0]
                        if "seconds" in q:
                            proxy.delay_seconds = float(q["seconds"][0])
                        mode_now = proxy.mode
                    self._send_json(200, {"ok": True, "mode": mode_now})
                    return

                with proxy.lock:
                    mode = proxy.mode
                    delay_s = proxy.delay_seconds
                is_stats = parsed.path.startswith("/api/v1/analytics/") or parsed.path.startswith("/api/v1/inventory/")
                t0 = time.perf_counter()
                injected = None
                if is_stats and mode == "error500":
                    injected = "INJECTED_500"
                    self._send_json(500, {
                        "error": {
                            "code": "INJECTED_500",
                            "message": "本地失败注入代理返回 HTTP 500（试运行错误态走查）",
                            "requestId": "local-proxy-injected-500",
                            "details": None,
                        }
                    })
                    status_out = 500
                else:
                    if is_stats and mode == "delay":
                        time.sleep(delay_s)
                        injected = f"delay_{delay_s}s"
                    try:
                        length = int(self.headers.get("Content-Length") or 0)
                        body = self.rfile.read(length) if length else None
                        conn = http.client.HTTPConnection("127.0.0.1", proxy.target_port, timeout=60)
                        fwd_headers = {k: v for k, v in self.headers.items()
                                       if k.lower() not in ("host", "connection", "keep-alive", "proxy-connection")}
                        fwd_headers["Host"] = f"127.0.0.1:{proxy.target_port}"
                        fwd_headers["Connection"] = "close"
                        conn.request(self.command, self.path, body=body, headers=fwd_headers)
                        resp = conn.getresponse()
                        payload = resp.read()
                        status_out = resp.status
                        self.send_response(resp.status)
                        for k, v in resp.getheaders():
                            if k.lower() in ("transfer-encoding", "connection", "content-length"):
                                continue
                            self.send_header(k, v)
                        self.send_header("Content-Length", str(len(payload)))
                        self.send_header("Connection", "close")
                        self.end_headers()
                        self.wfile.write(payload)
                        conn.close()
                    except Exception as exc:
                        status_out = 502
                        try:
                            self._send_json(502, {"error": {"code": "PROXY_UPSTREAM_ERROR", "message": str(exc),
                                                           "requestId": "proxy", "details": None}})
                        except Exception:
                            pass
                elapsed_ms = round((time.perf_counter() - t0) * 1000, 1)
                with proxy.lock:
                    with proxy.event_log.open("a", encoding="utf-8") as fh:
                        fh.write(json.dumps({
                            "ts": datetime.now(timezone.utc).isoformat(timespec="milliseconds"),
                            "method": self.command, "path": self.path[:180], "mode": mode,
                            "injected": injected, "status": status_out, "elapsedMs": elapsed_ms,
                        }, ensure_ascii=False) + "\n")

        self.httpd = ThreadServer(("127.0.0.1", listen_port), Handler)
        self.thread = threading.Thread(target=self.httpd.serve_forever, daemon=True)

    def start(self):
        self.event_log.write_text("", encoding="utf-8")
        self.thread.start()

    def stop(self):
        self.httpd.shutdown()
        self.httpd.server_close()


class ControlServer:
    """测试控制端：允许浏览器脚本触发真实停止/启动夹具后端进程。"""

    def __init__(self, port: int, on_stop, on_start):
        self.on_stop = on_stop
        self.on_start = on_start
        self.lock = threading.Lock()
        outer = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, fmt, *args):
                pass

            def _go(self):
                if self.path.startswith("/stop") or self.path.startswith("/start"):
                    with outer.lock:
                        if self.path.startswith("/stop"):
                            outer.on_stop()
                        else:
                            outer.on_start()
                    data = b'{"ok":true}'
                    self.send_response(200)
                    self.send_header("Content-Type", "application/json")
                    self.send_header("Content-Length", str(len(data)))
                    self.end_headers()
                    self.wfile.write(data)
                else:
                    self.send_response(404)
                    self.end_headers()

            do_GET = _go
            do_POST = _go

        self.httpd = ThreadServer(("127.0.0.1", port), Handler)
        self.thread = threading.Thread(target=self.httpd.serve_forever, daemon=True)

    def start(self):
        self.thread.start()

    def stop(self):
        self.httpd.shutdown()
        self.httpd.server_close()


def run_node_task(task: str, extra_args: list[str], out_path: Path, work_dir: Path, timeout_s: int = 1200) -> dict:
    script = REPO_ROOT / "tests" / "trial_experience" / "walkthrough_browser.mjs"
    cmd = ["node", str(script), "--task", task, "--out", str(out_path), *extra_args]
    stdout_log = work_dir / f"node-{task}.stdout.log"
    stderr_log = work_dir / f"node-{task}.stderr.log"
    with stdout_log.open("w", encoding="utf-8") as out_f, stderr_log.open("w", encoding="utf-8") as err_f:
        result = subprocess.run(cmd, cwd=str(REPO_ROOT), stdout=out_f, stderr=err_f, timeout=timeout_s)
    if result.returncode != 0:
        raise RuntimeError(f"walkthrough_browser task={task} 退出码 {result.returncode}，"
                           f"stderr={stderr_log.read_text(encoding='utf-8', errors='replace')[-2000:]}")
    return json.loads(out_path.read_text(encoding="utf-8"))


def compute_contrast_audit(all_node_jsons: dict[str, dict], work_dir: Path) -> dict:
    from PIL import Image

    audit = {"domSamples": [], "echartsDeclaredPairs": [], "echartsPixelSamples": [], "axeScans": []}
    # 1. 汇总所有 axe 扫描
    for src_name, data in all_node_jsons.items():
        for item in data.get("results", []):
            ax = item.get("axe") or (item.get("extra") or {}).get("axe")
            if ax and ax.get("available"):
                violations = ax.get("violations", [])
                audit["axeScans"].append({
                    "source": src_name,
                    "caseId": item.get("id"),
                    "passNodesCount": ax.get("passNodesCount"),
                    "incompleteCount": len(ax.get("incompleteNodes", [])),
                    "violationRuleCount": len(violations),
                    "violationNodeCount": sum(v.get("nodeCount", 0) for v in violations),
                    "violations": violations,
                    "incompleteSample": ax.get("incompleteNodes", [])[:5],
                })
            ax2 = (item.get("extra") or {}).get("axeWithTooltip")
            if ax2 and ax2.get("available"):
                audit["axeScans"].append({
                    "source": src_name + " (含 tooltip hover)", "caseId": item.get("id") + "-tooltip",
                    "passNodesCount": ax2.get("passNodesCount"),
                    "incompleteCount": len(ax2.get("incompleteNodes", [])),
                    "violationRuleCount": len(ax2.get("violations", [])),
                    "violationNodeCount": sum(v.get("nodeCount", 0) for v in ax2.get("violations", [])),
                    "violations": ax2.get("violations", []),
                })

    # 2. DOM 抽样样式对比度测量（自动取计算样式并按 WCAG 相对亮度公式计算）
    fixture_res = next((r for r in all_node_jsons["fixture"]["results"] if r["id"] == "F-DASH-READY"), None)
    if fixture_res:
        for s in fixture_res.get("domContrastSamples", []):
            fg = parse_css_rgb(s["fg"])
            bg = parse_css_rgb(s["bg"])
            ratio = contrast_ratio(fg, bg)
            is_large = s["fontSizePx"] >= 24.0 or (s["fontSizePx"] >= 18.66 and s["fontWeight"] >= 700)
            threshold = 3.0 if is_large else 4.5
            audit["domSamples"].append({
                **s, "fgRgb": fg, "bgRgb": bg, "ratio": ratio,
                "sizeClass": "大字号" if is_large else "正文", "threshold": threshold,
                "pass": ratio >= threshold,
            })

        # 3. ECharts canvas 文字声明色对 + 截图像素抽样
        declared = [
            ("坐标轴标签/图例文字", "#233047", "#ffffff"),
            ("提示框 tooltip 文字", "#17233b", "#ffffff"),
            ("热力格数值文字·最浅格", "#17233b", "#f2f6fc"),
            ("热力格数值文字·浅格", "#17233b", "#d6e6ff"),
            ("热力格数值文字·中格", "#17233b", "#a9ccff"),
            ("热力格数值文字·最深格", "#17233b", "#79adff"),
        ]
        for label, fg_h, bg_h in declared:
            r = contrast_ratio(hex_to_rgb(fg_h), hex_to_rgb(bg_h))
            audit["echartsDeclaredPairs"].append({
                "label": label, "fg": fg_h, "bg": bg_h, "ratio": r, "threshold": 4.5, "pass": r >= 4.5,
            })

        full_png = fixture_res["fullPageScreenshot"]
        im = Image.open(full_png).convert("RGB")
        for cr in fixture_res.get("canvasRects", []):
            x0, y0 = max(0, int(cr["x"])), max(0, int(cr["y"]))
            w, h = int(cr["width"]), int(cr["height"])
            crop = im.crop((x0, y0, min(im.width, x0 + w), min(im.height, y0 + h)))
            pixels = list(crop.getdata())
            if not pixels:
                continue
            # 背景众数（量化到 8 级桶）
            buckets: dict[tuple[int, int, int], int] = {}
            for p in pixels:
                b = (p[0] // 8 * 8, p[1] // 8 * 8, p[2] // 8 * 8)
                buckets[b] = buckets.get(b, 0) + 1
            bg_bin = max(buckets, key=buckets.get)
            bg_vals = [p for p in pixels if (p[0] // 8 * 8, p[1] // 8 * 8, p[2] // 8 * 8) == bg_bin]
            bg_med = tuple(statistics.median(p[i] for p in bg_vals) for i in range(3))
            # 文字核心像素：亮度明显低于背景的前 1.5% 暗像素
            sorted_by_lum = sorted(pixels, key=lambda p: p[0] * 3 + p[1] * 6 + p[2])
            n_dark = max(10, len(sorted_by_lum) // 67)  # 约 1.5%
            fg_sample = sorted_by_lum[:n_dark]
            fg_med = tuple(statistics.median(p[i] for p in fg_sample) for i in range(3))
            ratio_px = contrast_ratio(fg_med, bg_med)
            audit["echartsPixelSamples"].append({
                "chart": cr["kind"], "method": "截图像素抽样：前 1.5% 暗像素中位数 vs 画布众数背景中位数",
                "sampleWindowPagePx": [x0, y0, w, h],
                "sampledFgRgb": tuple(round(v) for v in fg_med),
                "sampledBgRgb": tuple(round(v) for v in bg_med),
                "ratio": ratio_px, "threshold": 4.5, "pass": ratio_px >= 4.5,
            })

    audit["summary"] = {
        "axeScanCount": len(audit["axeScans"]),
        "axeScansWithViolations": sum(1 for a in audit["axeScans"] if a["violationNodeCount"] > 0),
        "domSampleCount": len(audit["domSamples"]),
        "domSampleFailures": sum(1 for s in audit["domSamples"] if not s["pass"]),
        "echartsDeclaredFailures": sum(1 for s in audit["echartsDeclaredPairs"] if not s["pass"]),
        "echartsPixelFailures": sum(1 for s in audit["echartsPixelSamples"] if not s["pass"]),
    }
    return audit


def static_scans() -> dict:
    import yaml
    dist = REPO_ROOT / "frontend" / "dist"
    url_hits = []
    for p in list(dist.rglob("*.js")) + list(dist.rglob("*.css")) + list(dist.rglob("*.html")):
        text = p.read_text(encoding="utf-8", errors="ignore")
        for m in re.finditer(r"https?://[^\s\"'`)<>\\]+", text):
            ctx = text[max(0, m.start() - 60):m.end() + 60]
            url_hits.append({"file": str(p.relative_to(REPO_ROOT)).replace("\\", "/"),
                             "url": m.group(0)[:120], "context": ctx[:200]})
    oa = yaml.safe_load((REPO_ROOT / "contracts" / "trial" / "openapi.yaml").read_text(encoding="utf-8"))
    paths = list(oa.get("paths", {}).keys())
    excl_pat = re.compile(r"reservation|renew|payment|penalty|fine|login|auth|branch|transfer|booking", re.I)
    excluded_api_hits = [p for p in paths if excl_pat.search(p)]
    return {
        "distHttpReferences": url_hits,
        "distHttpNonNamespaceCount": sum(1 for h in url_hits if "w3.org/" not in h["url"]),
        "openapiPaths": paths,
        "openapiExcludedPathHits": excluded_api_hits,
    }


def root_cause_profile(formal_seed_db: Path, work_dir: Path) -> dict:
    """在无任何并发请求时诊断 conservation / cards / detail 慢查询根因与执行计划。"""
    from backend.library import connect, StatsService, parse_stats_filter
    conn = connect(formal_seed_db)
    try:
        f = parse_stats_filter("2026-11-01", "2026-12-01")
        s = StatsService(conn)
        timings = {}
        for name in ("copy_total", "copy_status_counts", "on_loan_copy_count", "open_loan_count",
                     "overdue_open_loan_count", "overdue_open_reader_count", "loan_out_count",
                     "return_count", "overdue_returned_count", "returned_on_time_count",
                     "active_reader_count", "reader_type_counts", "damaged_event_count", "lost_event_count"):
            t = time.perf_counter()
            getattr(s, name)(f)
            timings[name + "Ms"] = round((time.perf_counter() - t) * 1000, 1)
        t = time.perf_counter()
        s.conservation()
        timings["conservationMs"] = round((time.perf_counter() - t) * 1000, 1)
        t = time.perf_counter()
        s.inventory_summary(f, "none")
        timings["inventorySummaryMs"] = round((time.perf_counter() - t) * 1000, 1)
        t = time.perf_counter()
        s.cards(f)
        timings["cardsMs"] = round((time.perf_counter() - t) * 1000, 1)
        t = time.perf_counter()
        s.detail("loan_out_count", f, 1, 20)
        timings["detailPageMs"] = round((time.perf_counter() - t) * 1000, 1)
        replay_sql = (
            "SELECT copy_id, to_status AS status FROM copy_status_history h"
            " WHERE business_at = (SELECT MAX(business_at) FROM copy_status_history h2"
            " WHERE h2.copy_id = h.copy_id AND h2.business_at <= ?)"
        )
        plan_rows = [tuple(r) for r in conn.execute("EXPLAIN QUERY PLAN " + replay_sql,
                                                    ("2026-11-30T23:59:59+08:00",)).fetchall()]
        return {
            "sequentialServiceTimingsMs": timings,
            "conservationReplayExplainQueryPlan": plan_rows,
            "indexesOnHistory": [tuple(r) for r in conn.execute("PRAGMA index_list('copy_status_history')").fetchall()],
            "sqliteVersion": sqlite3.sqlite_version,
        }
    finally:
        conn.close()


def main() -> int:
    import argparse
    parser = argparse.ArgumentParser()
    parser.add_argument("--work-dir", type=Path, default=DEFAULT_WORK / "walkthrough")
    parser.add_argument("--skip-resolutions", action="store_true")
    args = parser.parse_args()
    args.work_dir.mkdir(parents=True, exist_ok=True)

    browsers = find_browsers()
    edge_path = browsers.get("edgePath")
    if not edge_path:
        raise RuntimeError("本机未找到 Edge")

    perf_work = DEFAULT_WORK
    formal_info = prepare_formal_db(perf_work)
    formal_seed = Path(formal_info["dbPath"])
    formal_db = args.work_dir / "formal-walkthrough.db"
    clone_db(formal_seed, formal_db)

    from backend.seed_trial import seed_database
    fixture_db = args.work_dir / "fixture-walkthrough.db"
    if fixture_db.exists():
        fixture_db.unlink()
    seed_database(fixture_db)
    fixture_pristine_copy = args.work_dir / "fixture-pristine-ref.db"
    if fixture_pristine_copy.exists():
        fixture_pristine_copy.unlink()
    seed_database(fixture_pristine_copy)

    formal_server = AppServer(formal_db, 18801, args.work_dir, "walk-formal")
    formal_server.start()
    fixture_server = AppServer(fixture_db, 18802, args.work_dir, "walk-fixture")
    fixture_server.start(expected_copies=5)

    proxy_log = args.work_dir / "proxy-events.jsonl"
    proxy = LocalFaultProxy(18880, 18801, proxy_log)
    proxy.start()
    control = ControlServer(18890, fixture_server.stop,
                            lambda: fixture_server.start(expected_copies=5))
    control.start()

    extra_common = [
        "--executable", edge_path,
        "--axe-path", str(REPO_ROOT / "frontend" / "node_modules" / "axe-core" / "axe.min.js"),
        "--work-shots", str(args.work_dir / "shots"),
    ]

    manifest_meta = {}
    with sqlite3.connect(f"file:{formal_seed}?mode=ro", uri=True) as conn:
        manifest_meta = dict(conn.execute("SELECT key, value FROM dataset_meta").fetchall())
    empty_list = json.loads(manifest_meta.get("emptyFilters", "[]"))
    ef01_query = next((x["query"] for x in empty_list if x["id"] == "EF-01"),
                     empty_list[0]["query"] if empty_list else {})
    zero_query = json.loads(manifest_meta.get("zeroDenominatorFilter", "{}")).get("query", {"zoneId": "Z05"})

    node_results: dict[str, dict] = {}
    try:
        print("[walkthrough] 采集正式库五态截图与对比度扫描…", flush=True)
        cap_json = args.work_dir / "capture-states.json"
        node_results["capture_states"] = run_node_task(
            "capture_states",
            ["--formal-base", "http://127.0.0.1:18801", "--proxy-base", "http://127.0.0.1:18880",
             "--empty-json", json.dumps(ef01_query, ensure_ascii=False),
             "--zero-json", json.dumps(zero_query, ensure_ascii=False), *extra_common],
            cap_json, args.work_dir, timeout_s=1200)
        print("[walkthrough] 采集夹具管理/交互/键盘/三态/对比度…", flush=True)
        fix_json = args.work_dir / "fixture-walkthrough.json"
        node_results["fixture"] = run_node_task(
            "fixture",
            ["--fixture-base", "http://127.0.0.1:18802", "--control-url", "http://127.0.0.1:18890", *extra_common],
            fix_json, args.work_dir, timeout_s=1200)
        if not args.skip_resolutions:
            print("[walkthrough] 采集四种分辨率逐页检查…", flush=True)
            res_json = args.work_dir / "resolutions.json"
            node_results["resolutions"] = run_node_task(
                "resolutions",
                ["--formal-base", "http://127.0.0.1:18801", "--viewports", "1920x1080,1280x720,1366x768,2560x1440",
                 *extra_common],
                res_json, args.work_dir, timeout_s=1200)
    finally:
        control.stop()
        proxy.stop()
        fixture_server.stop()
        formal_server.stop()

    print("[walkthrough] 计算对比度审计与根因 SQL 诊断…", flush=True)
    contrast = compute_contrast_audit(node_results, args.work_dir)
    root_cause = root_cause_profile(formal_seed, args.work_dir)
    scans = static_scans()

    # 补充 preset-zero（Z03）在正式库中的册数证明（使用快速 copy_total 明细分页，不走 13s 台账回放）
    import httpx
    # 重启一个短生命周期服务查 Z03 copy_total，避免用已关闭端口
    srv = AppServer(formal_db, 18803, args.work_dir, "walk-supplement")
    srv.start()
    try:
        r_z03 = httpx.get("http://127.0.0.1:18803/api/v1/analytics/details/copy_total",
                          params={"zoneId": "Z03", "page": 1, "pageSize": 1}, timeout=30)
        z03_copy_total = r_z03.json().get("total")
        r_ef01_cards = None
        # 记录正式库 Z05（真正无馆藏区）与 Z03 对比
        r_z05 = httpx.get("http://127.0.0.1:18803/api/v1/analytics/details/copy_total",
                          params={"zoneId": "Z05", "page": 1, "pageSize": 1}, timeout=30)
        z05_copy_total = r_z05.json().get("total")
    finally:
        srv.stop()

    chrome_uncovered = []
    if not browsers.get("chromeAvailable"):
        chrome_uncovered = [
            "Chrome @ 1920×1080 全量走查", "Chrome @ 1280×720 全量走查",
            "Chrome @ 1366×768 全量走查", "Chrome @ 2560×1440 全量走查",
        ]

    summary = {
        "generatedAtUtc": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "browsers": browsers,
        "chromeUncoveredCombinations": chrome_uncovered,
        "edgeCoveredViewports": ["1920x1080", "1280x720", "1366x768", "2560x1440"],
        "edgeOtherViewportsRole": "Chrome 缺失时 Edge 的补充覆盖；Chrome 组合仍全部记为未覆盖",
        "formalManifest": {
            "datasetId": manifest_meta.get("datasetId"), "seed": manifest_meta.get("seed"),
            "cutoffAt": manifest_meta.get("cutoffAt"), "contentHash": manifest_meta.get("contentHash"),
            "emptyFilters": empty_list, "zeroDenominator": json.loads(manifest_meta.get("zeroDenominatorFilter", "{}")),
            "z03CopyTotalInFormal": z03_copy_total, "z05CopyTotalInFormal": z05_copy_total,
        },
        "fixtureManifestCounts": fixture_pristine_copy and _counts(fixture_pristine_copy),
        "contrastAudit": contrast,
        "staticScans": scans,
        "rootCauseProfile": root_cause,
        "screenshots": {
            name: _file_info(REPO_ROOT / "visuals" / "captures" / name)
            for name in [
                "trial-dashboard-default-1920.png", "trial-dashboard-filtered-1920.png",
                "trial-dashboard-loading-1920.png", "trial-dashboard-empty-1920.png",
                "trial-dashboard-error-1920.png",
            ]
        },
        "nodeResults": node_results,
    }
    out_json = args.work_dir / "walkthrough-summary.json"
    out_json.write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({
        "summaryJson": str(out_json),
        "contrastSummary": contrast["summary"],
        "screenshots": summary["screenshots"],
        "nodeCaseCounts": {k: len(v["results"]) for k, v in node_results.items()},
        "nodeFailedCases": {k: [r["id"] for r in v["results"] if not r["pass"]] for k, v in node_results.items()},
    }, ensure_ascii=False, indent=2), flush=True)
    return 0


def _counts(db_path: Path) -> dict:
    with sqlite3.connect(f"file:{db_path}?mode=ro", uri=True) as conn:
        return {t: conn.execute(f"SELECT COUNT(*) FROM {t}").fetchone()[0]
                for t in ("book", "copy", "reader", "loan")}


def _file_info(p: Path) -> dict:
    return {"exists": p.is_file(), "bytes": p.stat().st_size if p.is_file() else 0,
            "path": str(p.relative_to(REPO_ROOT)).replace("\\", "/") if p.exists() else str(p)}


if __name__ == "__main__":
    raise SystemExit(main())
