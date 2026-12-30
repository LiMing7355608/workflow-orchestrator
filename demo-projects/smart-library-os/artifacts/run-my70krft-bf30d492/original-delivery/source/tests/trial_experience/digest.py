"""汇总 measure.py 与 run_walkthrough.py 产物，生成供报告引用的紧凑摘要与六要素用例表。"""
from __future__ import annotations

import csv
import json
import math
from collections import Counter, defaultdict
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
WORK = Path(__import__("tempfile").gettempdir()) / "smart-library-evidence" / "trial-visual-performance"


def nearest_rank(vals, q=0.95):
    if not vals:
        return None
    s = sorted(vals)
    return round(s[max(1, math.ceil(q * len(s))) - 1], 2)


def main():
    perf = json.loads((WORK / "performance-summary.json").read_text(encoding="utf-8"))
    wt_final = WORK / "walkthrough" / "walkthrough-summary-final.json"
    wt_path = wt_final if wt_final.exists() else (WORK / "walkthrough" / "walkthrough-summary.json")
    wt = json.loads(wt_path.read_text(encoding="utf-8"))
    with (REPO / "reports" / "trial" / "performance-samples.csv").open(encoding="utf-8-sig", newline="") as fh:
        rows = list(csv.DictReader(fh))

    groups = defaultdict(list)
    for r in rows:
        groups[(r["metricGroup"], r["cacheState"], r["roundType"])].append(r)

    metric_summary = []
    for g in sorted({k[0] for k in groups}):
        for cs in sorted({k[1] for k in groups if k[0] == g}):
            f = groups.get((g, cs, "formal"), [])
            vals = [float(x["sampleValueMs"]) for x in f]
            extra_vals = []
            extra_key = None
            if g == "first_screen_cold_data":
                extra_key = lambda x: (json.loads(x["extraJson"]).get("milestonesMs", {}) or {}).get("fourChartsPlusKpi")
            if g == "filter_repaint_e2e":
                extra_key = lambda x: json.loads(x["extraJson"]).get("fourChartsPlusKpiMs")
            if extra_key:
                extra_vals = [float(v) for x in f if (v := extra_key(x)) is not None]
            states = Counter()
            for x in f:
                ej = json.loads(x["extraJson"] or "{}")
                bs = ej.get("blockStates")
                if bs:
                    states[json.dumps(bs, sort_keys=True, ensure_ascii=False)] += 1
            metric_summary.append({
                "group": g, "cacheState": cs,
                "formalN": len(vals),
                "p50": nearest_rank(vals, 0.5), "p95": nearest_rank(vals, 0.95),
                "min": round(min(vals), 2) if vals else None,
                "max": round(max(vals), 2) if vals else None,
                "successCount": sum(1 for x in f if x["success"] in ("True", True, "true")),
                "statusCodes": dict(Counter(x["httpStatus"] for x in f)),
                "thresholdMs": f[0]["thresholdMs"] if f else None,
                "protocolComplete": f[0]["protocolComplete"] if f else None,
                "actualPerRound": f[0]["protocolActualFormalSamplesPerRound"] if f else None,
                "targetPerRound": f[0]["protocolTargetSamplesPerRound"] if f else None,
                "groupP95InCsv": f[0]["groupFormalNearestRankP95Ms"] if f else None,
                "extraAltP95": nearest_rank(extra_vals, 0.95) if extra_vals else None,
                "extraAltMinMax": [round(min(extra_vals), 1), round(max(extra_vals), 1)] if extra_vals else None,
                "blockStatePatterns": states.most_common(4),
                "firstSampleInRoundValues": [x["sampleValueMs"] for x in f if x["sampleIndex"] == "1"],
            })

    all_cases = []
    for task, data in wt["nodeResults"].items():
        for r in data["results"]:
            all_cases.append({"task": task, **r})

    ca = wt["contrastAudit"]
    layout_rows = [c for c in all_cases if c["id"].startswith("RES-")]
    layout_defects = [c for c in layout_rows if not c["pass"]]

    digest = {
        "environment": perf["environment"],
        "frontendBuild": perf["frontendBuild"],
        "dataset": {k: v for k, v in perf["dataset"].items() if k != "emptyFiltersFromManifest"},
        "metricSummary": metric_summary,
        "performanceGroupsJson": perf["groups"],
        "browsers": wt["browsers"],
        "chromeUncovered": wt["chromeUncoveredCombinations"],
        "formalManifestSummary": {
            "datasetId": wt["formalManifest"]["datasetId"],
            "z03CopyTotal": wt["formalManifest"]["z03CopyTotalInFormal"],
            "z05CopyTotal": wt["formalManifest"]["z05CopyTotalInFormal"],
        },
        "screenshots": wt["screenshots"],
        "contrastSummary": ca["summary"],
        "contrastDomSamples": [
            {k: s[k] for k in ("name", "fg", "bg", "fontSizePx", "fontWeight", "ratio", "sizeClass", "threshold", "pass")}
            for s in ca["domSamples"]
        ],
        "contrastEchartsDeclared": ca["echartsDeclaredPairs"],
        "contrastEchartsPixel": ca["echartsPixelSamples"],
        "axeViolationsNonZero": [s for s in ca["axeScans"] if s["violationNodeCount"] > 0],
        "axeIncompleteTotals": [s["incompleteCount"] for s in ca["axeScans"]],
        "staticScansSummary": {
            "distHttpNonNamespaceCount": wt["staticScans"]["distHttpNonNamespaceCount"],
            "distHttpReferences": wt["staticScans"]["distHttpReferences"],
            "openapiPathCount": len(wt["staticScans"]["openapiPaths"]),
            "openapiExcludedPathHits": wt["staticScans"]["openapiExcludedPathHits"],
        },
        "rootCauseProfile": wt["rootCauseProfile"],
        "layoutTotalCount": len(layout_rows),
        "layoutDefectCount": len(layout_defects),
        "layoutDefects": [
            {"id": c["id"], "viewport": c["layout"]["viewport"], "horizontalOverflow": c["layout"]["horizontalOverflow"],
             "maxWindowScrollX": c["layout"]["maxWindowScrollX"],
             "overflowCount": len(c["layout"]["overflowOutsideScrollContainers"]),
             "overflowSample": c["layout"]["overflowOutsideScrollContainers"][:3],
             "nonEllipsisHiddenClipped": c["layout"]["nonEllipsisHiddenClippedCount"],
             "nonEllipsisSamples": c["layout"]["nonEllipsisHiddenClippedSamples"][:3],
             "ellipsisClippedCount": c["layout"]["ellipsisClippedCount"],
             "canvasClipped": c["layout"]["canvasClippedCount"], "exclusionHits": c["layout"]["exclusionHits"]}
            for c in layout_defects
        ],
        "layoutSummaryAll": [
            {"id": c["id"], "pass": c["pass"], "maxScrollX": c["layout"]["maxWindowScrollX"],
             "overflowCount": len(c["layout"]["overflowOutsideScrollContainers"]),
             "hiddenClip": c["layout"]["nonEllipsisHiddenClippedCount"],
             "ellipsisClip": c["layout"]["ellipsisClippedCount"],
             "canvasClip": c["layout"]["canvasClippedCount"],
             "exclusionHits": len(c["layout"]["exclusionHits"])}
            for c in layout_rows
        ],
        "nonResolutionCases": [
            {k: c.get(k) for k in ("id", "category", "steps", "expected", "actual", "pass", "severity", "evidence")}
            for c in all_cases if not c["id"].startswith("RES-")
        ],
        "nodeConsoleSummary": {
            t: {"consoleErrors": d["consoleErrors"], "failedRequestsCount": len(d["failedRequests"])}
            for t, d in wt["nodeResults"].items()
        },
    }
    out = WORK / "digest.json"
    out.write_text(json.dumps(digest, ensure_ascii=False, indent=2), encoding="utf-8")

    # 六要素用例表（I-R6-6）输出到 work_dir 片段文件
    lines = [
        "| 用例 ID | 环境 | 步骤 | 预期 | 实际 | 证据 | 严重级 | 判定 |",
        "| --- | --- | --- | --- | --- | --- | --- | --- |",
    ]
    for c in all_cases:
        def esc(v):
            return str(v if v is not None else "").replace("|", "\\|").replace("\n", " ")
        env = c["environment"]
        env_s = f"{env.get('browser','')} / {env.get('viewport','')} / {env.get('dataset','')} / zoom {env.get('zoom','')} / asOf {env.get('asOf','')}"
        lines.append("| " + " | ".join([
            esc(c["id"]), esc(env_s), esc(c["steps"]), esc(c["expected"]), esc(c["actual"]),
            esc(c["evidence"]), esc(c["severity"]), "符合预期（检查项通过）" if c["pass"] else "不符合预期（记缺陷/未通过）",
        ]) + " |")
    (WORK / "case-table.md").write_text("\n".join(lines), encoding="utf-8")
    print(json.dumps({k: digest[k] for k in [
        "metricSummary", "screenshots", "contrastSummary", "contrastDomSamples",
        "contrastEchartsDeclared", "contrastEchartsPixel", "axeViolationsNonZero",
        "staticScansSummary", "layoutDefectCount", "layoutTotalCount",
    ]}, ensure_ascii=False, indent=2))
    print("non-resolution case results:")
    for c in digest["nonResolutionCases"]:
        print(("PASS" if c["pass"] else "FAIL"), c["id"], "|", c["actual"][:260])
    print("full digest:", out)


if __name__ == "__main__":
    main()
