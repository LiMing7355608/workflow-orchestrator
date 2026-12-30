"""Smart Library OS V2 离线候选包 · 运行资源外部地址静态扫描（deployment/candidate）。

扫描随包运行的文件（dist/**、v2/ui/**、app/**、backend/**、deployment/candidate/**、
contracts/trial/openapi.yaml、v2/service/*.sql、v2/stats/*.sql）：
1. 任何 http(s):// 匹配必须只出现在许可证/注释、XML 命名空间或回环地址中；
2. 外部资源加载写法（src/href/url()/@import/fetch/WebSocket/EventSource/sendBeacon/远程
   import 指向 http(s)://）必须为零；
3. 额外列出 CSS 中的 @font-face 与字体引用，确认无网络字体。
只读文件，不访问网络。用法： python deployment/candidate/scan_resources.py --root <pkg> --out <json>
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
    ("dist", ("*",)),
    ("v2/ui", ("*.mjs", "*.css", "*.html", "*.js")),
    ("app", ("*.py",)),
    ("backend", ("*.py", "*.sql")),
    ("deployment/candidate", ("*.py", "*.bat", "*.ps1")),
    ("contracts/trial", ("openapi.yaml", "metrics.yaml")),
    ("v2/service", ("*.sql",)),
    ("v2/stats", ("*.sql",)),
]
SKIP_PARTS = {"__pycache__", "evidence", "node_modules", ".git", "logs"}
TRIM_CHARS = ").,;*"


def now_iso() -> str:
    return datetime.now().astimezone().isoformat(timespec="milliseconds")


def line_col(text: str, offset: int) -> tuple[int, int]:
    line = text.count("\n", 0, offset) + 1
    last_newline = text.rfind("\n", 0, offset)
    return line, offset - last_newline


def context_around(text: str, start: int, end: int, radius: int = 70) -> str:
    left = max(0, start - radius)
    right = min(len(text), end + radius)
    return text[left:right].replace("\r", " ").replace("\n", "\\n")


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
    return not prefix[:idx].rstrip().endswith(":")


def classify(url: str, text: str, start: int, end: int) -> tuple[str, str]:
    context = context_around(text, start, end)
    lowered = url.lower()
    if lowered.startswith("http://www.w3.org/"):
        return "xml-namespace", "W3C XML 命名空间标识符（非网络请求）"
    comment = in_block_comment(text, start) or in_line_comment(text, start)
    ctx_lower = context.lower()
    if comment and ("license" in ctx_lower or "license" in lowered or "apache" in ctx_lower
                    or "copyright" in ctx_lower or "spdx" in ctx_lower):
        return "license-or-comment", "位于许可证/版权注释中"
    if comment:
        return "comment", "位于注释中，不参与运行加载"
    host = re.sub(r"^https?://", "", lowered).split("/", 1)[0].split(":", 1)[0]
    if host in {"127.0.0.1", "localhost", "[::1]"}:
        return "loopback", "仅本机回环地址"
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
    font_faces: list[dict[str, str]] = []
    css_urls: dict[str, int] = {"local": 0, "data": 0, "external": 0, "other": 0}
    total_bytes = 0
    for path in files:
        raw = path.read_bytes()
        total_bytes += len(raw)
        rel_path = path.relative_to(root).as_posix()
        text = raw.decode("utf-8", errors="replace")
        files_info.append({"path": rel_path, "bytes": len(raw),
                           "sha256": hashlib.sha256(raw).hexdigest()})
        for match in URL_RE.finditer(text):
            url = match.group(0).rstrip(TRIM_CHARS)
            end = match.start() + len(url)
            line, column = line_col(text, match.start())
            classification, reason = classify(url, text, match.start(), end)
            url_matches.append({"path": rel_path, "line": line, "column": column, "url": url,
                                "classification": classification, "reason": reason,
                                "context": context_around(text, match.start(), end)})
        for name, pattern in SINK_PATTERNS:
            for match in pattern.finditer(text):
                line, column = line_col(text, match.start())
                sink_matches.append({"path": rel_path, "line": line, "column": column,
                                     "pattern": name, "match": match.group(0)[:200]})
        if path.suffix == ".css":
            for match in re.finditer(r"@font-face\s*{[^}]*}", text, flags=re.S | re.I):
                font_faces.append({"path": rel_path, "block": match.group(0)[:300]})
            for match in re.finditer(r"url\(\s*([^)]+?)\s*\)", text):
                value = match.group(1).strip("\"'")
                if value.startswith("data:"):
                    css_urls["data"] += 1
                elif value.lower().startswith(("http://", "https://", "//")):
                    css_urls["external"] += 1
                elif value.startswith(("/", "./", "../")) or not value.startswith("/"):
                    css_urls["local"] += 1
                else:
                    css_urls["other"] += 1
    by_class: dict[str, int] = {}
    for item in url_matches:
        by_class[item["classification"]] = by_class.get(item["classification"], 0) + 1
    allowed = {"xml-namespace", "license-or-comment", "comment", "loopback"}
    violations = [{"type": "external-url", **m} for m in url_matches if m["classification"] not in allowed]
    violations += [{"type": "external-sink-pattern", **m} for m in sink_matches]
    if css_urls["external"]:
        violations.append({"type": "css-external-url", "count": css_urls["external"]})
    return {
        "status": "pass" if not violations else "fail",
        "scannedAt": now_iso(),
        "root": str(root),
        "rule": "https?:// only in license/comment, XML namespace, or loopback; no external resource sinks; no external @font-face/url()",
        "filesScanned": len(files_info),
        "bytesScanned": total_bytes,
        "files": files_info,
        "urlMatches": {"total": len(url_matches), "byClassification": by_class, "matches": url_matches},
        "sinkMatches": {"total": len(sink_matches), "matches": sink_matches},
        "cssUrlCounts": css_urls,
        "fontFaces": {"count": len(font_faces), "blocks": font_faces},
        "violations": violations,
        "checks": {"unclassifiedExternalUrls": len([m for m in url_matches if m["classification"] not in allowed]),
                   "externalSinkPatterns": len(sink_matches),
                   "externalFontFaces": sum(1 for f in font_faces if "http" in f["block"].lower() or "url(" in f["block"].lower() and "data:" not in f["block"].lower()),
                   "violations": len(violations)},
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Static offline-resource scan for candidate runtime assets")
    parser.add_argument("--root", default=str(REPO_ROOT))
    parser.add_argument("--out")
    args = parser.parse_args(argv)
    result = scan(Path(args.root))
    if args.out:
        out = Path(args.out).resolve()
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({"status": result["status"], "filesScanned": result["filesScanned"],
                      "bytesScanned": result["bytesScanned"],
                      "urlMatches": result["urlMatches"]["total"],
                      "byClassification": result["urlMatches"]["byClassification"],
                      "sinkMatches": result["sinkMatches"]["total"],
                      "fontFaces": result["fontFaces"]["count"],
                      "cssUrlCounts": result["cssUrlCounts"],
                      "violations": len(result["violations"])}, ensure_ascii=True))
    return 0 if result["status"] == "pass" else 1


if __name__ == "__main__":
    raise SystemExit(main())
