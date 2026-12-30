"""复跑修正后的正式库截图任务（filtered 选 Z03+C02 非空组合；empty 区分 EF-01 原样诊断与清单空态验收组合）。

不覆盖首轮 JSON 证据：首轮存入 archive 字段，新结果作为 capture_states 主记录，并重新汇总对比度扫描。
"""
from __future__ import annotations

import json
import sqlite3
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO))
sys.path.insert(0, str(Path(__file__).resolve().parent))

from run_walkthrough import (  # noqa: E402
    AppServer, DEFAULT_WORK, LocalFaultProxy, clone_db, compute_contrast_audit, run_node_task,
)


def main():
    work = DEFAULT_WORK / "walkthrough"
    perf_work = DEFAULT_WORK
    formal_seed = perf_work / "formal-seed-20261228.db"
    formal_db = work / "formal-recapture.db"
    clone_db(formal_seed, formal_db)

    srv = AppServer(formal_db, 18821, work, "recapture-formal")
    srv.start(expected_copies=50000)
    proxy = LocalFaultProxy(18882, 18821, work / "proxy-events-recapture.jsonl")
    proxy.start()

    meta = {}
    with sqlite3.connect(f"file:{formal_seed}?mode=ro", uri=True) as conn:
        meta = dict(conn.execute("SELECT key, value FROM dataset_meta").fetchall())
    empty_list = json.loads(meta.get("emptyFilters", "[]"))
    ef01 = next((x["query"] for x in empty_list if x["id"] == "EF-01"), {})
    zero = json.loads(meta.get("zeroDenominatorFilter", "{}")).get("query", {"zoneId": "Z05"})

    axe_path = REPO / "frontend" / "node_modules" / "axe-core" / "axe.min.js"
    edge_path = r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"
    out_json = work / "capture-states-v2.json"
    try:
        v2 = run_node_task(
            "capture_states",
            ["--formal-base", "http://127.0.0.1:18821", "--proxy-base", "http://127.0.0.1:18882",
             "--empty-json", json.dumps(ef01, ensure_ascii=False),
             "--zero-json", json.dumps(zero, ensure_ascii=False),
             "--executable", edge_path, "--axe-path", str(axe_path),
             "--work-shots", str(work / "shots-v2")],
            out_json, work, timeout_s=900)
    finally:
        proxy.stop()
        srv.stop()

    summary_path = work / "walkthrough-summary.json"
    full = json.loads(summary_path.read_text(encoding="utf-8"))
    archive = full.setdefault("nodeResultsArchive", {})
    if "capture_states_initial" not in archive:
        archive["capture_states_initial"] = full["nodeResults"]["capture_states"]
    full["nodeResults"]["capture_states"] = v2
    # 首轮 preset 标签测试和 Z03 对比仍保存在首轮其它 JSON / formalManifest 中
    full["contrastAudit"] = compute_contrast_audit(
        {k: v for k, v in full["nodeResults"].items()}, work)
    for name in full["screenshots"]:
        p = REPO / full["screenshots"][name]["path"]
        full["screenshots"][name] = {
            "exists": p.is_file(), "bytes": p.stat().st_size if p.is_file() else 0,
            "path": full["screenshots"][name]["path"],
        }
    final_path = work / "walkthrough-summary-final.json"
    final_path.write_text(json.dumps(full, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({
        "final": str(final_path),
        "failedCaptureCases": [r["id"] for r in v2["results"] if not r["pass"]],
        "cases": [{"id": r["id"], "pass": r["pass"], "actual": r["actual"][:300]} for r in v2["results"]],
    }, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    raise SystemExit(main())
