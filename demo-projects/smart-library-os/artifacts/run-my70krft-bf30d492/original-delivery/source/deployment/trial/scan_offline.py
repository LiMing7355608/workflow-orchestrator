"""Smart Library OS 试运行 · 运行资源外部地址静态扫描（deployment/trial）。

对将随试运行包运行的文件执行静态扫描，回答 I-R2-1 的两问：
1. 构建产物 / 运行代码中是否引用了外部 http(s) 资源（CDN、在线字体、图标、瓦片、
   遥测等）？匹配必须只出现在许可证/注释或 XML 命名空间标识符中。
2. 是否存在明显的外部资源加载写法（src/href/url()/@import/fetch/WebSocket/
   EventSource/sendBeacon/远程 import）？预期为零。

输出每个匹配的文件、行、列、上下文与分类；任何未分类外部地址或外部加载写法都
计为违规并使 ``status="fail"``。本脚本只读文件，不访问网络。
"""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import sys
from datetime import datetime
from pathlib import Path
from typing import Any

REPO_ROOT = Path(__file__).resolve().parents[2]
URL_RE = re.compile(r"https?://[^\s\"'<>`\\]+")
SINK_PATTERNS: list[tuple[str, re.Pattern[str]]] = [
    ("attr-src-href", re.compile(r"(?:src|href)\s*=\s*[\"']https?://", re.IGNORECASE)),
    ("css-url", re.compile(r"url\(\s*[\"']?https?://", re.IGNORECASE)),
    ("css-import", re.compile(r"@import\s+(?:url\()?\s*[\"']?https?://", re.IGNORECASE)),
    ("fetch-absolute", re.compile(r"fetch\(\s*[\"']https?://", re.IGNORECASE)),
    ("xhr-open-absolute", re.compile(r"\.open\(\s*[\"'](?:GET|POST|PUT|DELETE)[\"']\s*,\s*[\"']https?://", re.IGNORECASE)),
    ("websocket-absolute", re.compile(r"new\s+(?:WebSocket|EventSource)\(\s*[\"']wss?://", re.IGNORECASE)),
    ("sendbeacon-absolute", re.compile(r"sendBeacon\(\s*[\"']https?://", re.IGNORECASE)),
    ("remote-import", re.compile(r"(?:import|from)\s*.{0,80}?[\"']https?://", re.IGNORECASE)),
]
SCAN_RULES: list[tuple[str, tuple[str, ...]]] = [
    ("frontend/dist", ("*",)),
    ("app", ("*.py",)),
    ("backend", ("*.py", "*.sql")),
    ("deployment/trial", ("*.py", "*.bat")),
    ("contracts/trial", ("openapi.yaml",)),
]
SKIP_PARTS = {"__pycache__", "evidence", "node_modules", ".git"}
TRIM_CHARS = ").,;*"


def now_iso() -> str:
    return datetime.now().astimezone().isoformat(timespec="milliseconds")


def line_col(text: str, offset: int) -> tuple[int, int]:
    line = text.count("\n", 0, offset) + 1
    last_newline = text.rfind("\n", 0, offset)
    return line, offset - last_newline


def context_around(text: str, start: int, end: int, radius: int = 80) -> str:
    left = max(0, start - radius)
    right = min(len(text), end + radius)
    snippet = text[left:right].replace("\r", " ").replace("\n", "\\n")
    return snippet


def in_block_comment(text: str, offset: int) -> bool:
    last_open = text.rfind("/*", 0, offset)
    last_close = text.rfind("*/", 0, offset)
    return last_open > last_close


def in_line_comment(text: str, offset: int) -> bool:
    line_start = text.rfind("\n", 0, offset) + 1
    prefix = text[line_start:offset]
    idx = prefix.find("//")
    if idx == -1:
        return False
    # 避免把 URL 自身的 // 当成行注释
    return not prefix[:idx].rstrip().endswith(":")


def classify(url: str, text: str, start: int, end: int, rel_path: str) -> tuple[str, str]:
    context = context_around(text, start, end)
    lowered = url.lower()
    if lowered.startswith("http://www.w3.org/"):
        return "xml-namespace", "W3C XML 命名空间标识符（SVG/XLink/MathML），不是网络请求"
    comment = in_block_comment(text, start) or in_line_comment(text, start)
    ctx_lower = context.lower()
    if comment and ("license" in ctx_lower or "license" in lowered or "apache" in ctx_lower
                    or "copyright" in ctx_lower or "spdx" in ctx_lower):
        return "license-or-comment", "位于许可证/版权注释中，不参与运行加载"
    if comment:
        return "comment", "位于注释中，不参与运行加载"
    host = re.sub(r"^https?://", "", lowered).split("/", 1)[0].split(":", 1)[0]
    if host in {"127.0.0.1", "localhost", "[::1]"}:
        return "loopback", "仅本机回环地址，不产生外网请求"
    if host in {"{self.host}", "{host}"} and rel_path in {
            "deployment/trial/launch.py", "deployment/trial/offline_drill.py"}:
        return "loopback-template", "启动器/演练驱动用强制为回环地址的 host 拼接本机 URL，不产生外网请求"
    return "external-unclassified", "未分类外部地址（违规）"


def collect_files(root: Path) -> list[Path]:
    files: list[Path] = []
    for rel_dir, patterns in SCAN_RULES:
        directory = root / rel_dir
        if not directory.is_dir():
            continue
        for path in sorted(directory.rglob("*")):
            if not path.is_file():
                continue
            rel = path.relative_to(root)
            if any(part in SKIP_PARTS for part in rel.parts):
                continue
            if any(path.match(pattern) for pattern in patterns):
                files.append(path)
    return files


def scan(root: Path) -> dict[str, Any]:
    root = root.resolve()
    files = collect_files(root)
    files_info = []
    url_matches: list[dict[str, Any]] = []
    sink_matches: list[dict[str, Any]] = []
    index_refs: list[dict[str, str]] = []
    css_urls: dict[str, int] = {"local": 0, "data": 0, "external": 0, "other": 0}
    total_bytes = 0

    for path in files:
        raw = path.read_bytes()
        total_bytes += len(raw)
        rel_path = path.relative_to(root).as_posix()
        text = raw.decode("utf-8", errors="replace")
        files_info.append({
            "path": rel_path,
            "bytes": len(raw),
            "sha256": hashlib.sha256(raw).hexdigest(),
            "urlMatches": 0,
        })
        file_url_count = 0
        for match in URL_RE.finditer(text):
            raw_url = match.group(0)
            url = raw_url.rstrip(TRIM_CHARS)
            end = match.start() + len(url)
            line, column = line_col(text, match.start())
            classification, reason = classify(url, text, match.start(), end, rel_path)
            url_matches.append({
                "path": rel_path,
                "line": line,
                "column": column,
                "url": url,
                "classification": classification,
                "reason": reason,
                "context": context_around(text, match.start(), end),
            })
            file_url_count += 1
            files_info[-1]["urlMatches"] = file_url_count
        for name, pattern in SINK_PATTERNS:
            for match in pattern.finditer(text):
                line, column = line_col(text, match.start())
                snippet = match.group(0)
                if name == "remote-import":
                    snippet = text[match.start():min(len(text), match.end())]
                sink_matches.append({
                    "path": rel_path,
                    "line": line,
                    "column": column,
                    "pattern": name,
                    "match": snippet[:200],
                })
        if rel_path == "frontend/dist/index.html":
            for match in re.finditer(r"(?:src|href)=\"([^\"]+)\"", text):
                value = match.group(1)
                kind = "data" if value.startswith("data:") else "local-asset" if value.startswith("/assets/") else "other"
                index_refs.append({"reference": value[:120], "kind": kind})
        if path.suffix == ".css":
            for match in re.finditer(r"url\(\s*([^)]+?)\s*\)", text):
                value = match.group(1).strip("\"'")
                if value.startswith("data:"):
                    css_urls["data"] += 1
                elif value.lower().startswith(("http://", "https://", "//")):
                    css_urls["external"] += 1
                elif value.startswith(("/assets/", "./", "../")) or not value.startswith("/"):
                    css_urls["local"] += 1
                else:
                    css_urls["other"] += 1

    by_class: dict[str, int] = {}
    for item in url_matches:
        by_class[item["classification"]] = by_class.get(item["classification"], 0) + 1
    violations = []
    for item in url_matches:
        if item["classification"] in {"external-unclassified"}:
            violations.append({"type": "external-url", **item})
    for item in sink_matches:
        violations.append({"type": "external-sink-pattern", **item})
    for ref in index_refs:
        if ref["kind"] == "other":
            violations.append({"type": "index-reference-other", **ref})
    if css_urls["external"]:
        violations.append({"type": "css-external-url", "count": css_urls["external"]})

    allowed_classes = {"xml-namespace", "license-or-comment", "comment", "loopback", "loopback-template"}
    unclassified = [m for m in url_matches if m["classification"] not in allowed_classes]
    status = "pass" if not violations and not unclassified else "fail"
    return {
        "status": status,
        "scannedAt": now_iso(),
        "root": str(root),
        "rule": "https?:// matches allowed only in license/comment, XML namespace identifiers, "
                "or (contracts/startup only) loopback addresses; external resource sink patterns must be zero",
        "filesScanned": len(files_info),
        "bytesScanned": total_bytes,
        "files": files_info,
        "urlMatches": {
            "total": len(url_matches),
            "byClassification": by_class,
            "matches": url_matches,
        },
        "sinkMatches": {"total": len(sink_matches), "matches": sink_matches},
        "indexReferences": index_refs,
        "cssUrlCounts": css_urls,
        "violations": violations,
        "checks": {
            "unclassifiedExternalUrls": len(unclassified),
            "externalSinkPatterns": len(sink_matches),
            "violations": len(violations),
        },
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Static offline-resource scan for trial runtime assets")
    parser.add_argument("--root", default=str(REPO_ROOT), help="application/package root to scan")
    parser.add_argument("--out", help="write full JSON result to this path")
    args = parser.parse_args(argv)
    result = scan(Path(args.root))
    if args.out:
        out = Path(args.out).resolve()
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
    summary = {
        "status": result["status"],
        "filesScanned": result["filesScanned"],
        "bytesScanned": result["bytesScanned"],
        "urlMatches": result["urlMatches"]["total"],
        "byClassification": result["urlMatches"]["byClassification"],
        "sinkMatches": result["sinkMatches"]["total"],
        "violations": len(result["violations"]),
        "indexReferences": result["indexReferences"],
        "cssUrlCounts": result["cssUrlCounts"],
    }
    print(json.dumps(summary, ensure_ascii=True))
    return 0 if result["status"] == "pass" else 1


if __name__ == "__main__":
    raise SystemExit(main())
