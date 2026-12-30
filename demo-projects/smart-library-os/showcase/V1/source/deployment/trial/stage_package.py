"""Smart Library OS 试运行 · 组装试运行部署目录（deployment/trial）。

把已验证的运行资源复制到一个全新目录，便于按 runbook 在隔离外网的新目录中
执行 ``start.bat``。只复制显式清单内的文件，不复制 ``node_modules``、日志、
运行时数据库、临时产物与 ``__pycache__``；输出 ``package-manifest.json``
记录每个文件的 SHA-256 与字节数。

用法::

    python deployment/trial/stage_package.py --dest <全新目录> [--force]

前置：``frontend/dist`` 已按真实 API 模式构建（VITE_API_MODE=real、
VITE_API_BASE=/api/v1）。本脚本不访问网络。
"""

from __future__ import annotations

import argparse
import fnmatch
import hashlib
import json
import shutil
import subprocess
import sys
from datetime import datetime
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]

DIRECTORY_FILES: list[tuple[str, tuple[str, ...]]] = [
    ("app", ("main.py", "README.md")),
    ("backend", ("*.py", "*.sql", "requirements.txt")),
    ("contracts/trial", ("openapi.yaml", "metrics.yaml", "check_contracts.py")),
    ("experiments/data", ("*.py", "README.md")),
    ("docs/trial", ("scope-and-decisions.md", "run-protocol.md", "traceability.csv")),
    ("deployment/trial", ("start.bat", "stop.bat", "launch.py", "backup_restore.py", "runbook.md",
                          "stage_package.py", "scan_offline.py", "probe_browser.mjs")),
    ("frontend", ("package.json", "package-lock.json", "README.md", "interaction-trial.md", "visual-trial.md")),
]
COPY_TREES: list[tuple[str, tuple[str, ...]]] = [
    ("frontend/dist", ("*",)),
]
ROOT_COPIES: list[tuple[str, str]] = [
    ("deployment/trial/start.bat", "start.bat"),
    ("deployment/trial/stop.bat", "stop.bat"),
    ("deployment/trial/runbook.md", "RUNBOOK.md"),
]
SKIP_PARTS = {"__pycache__", ".git", "node_modules", "logs"}


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def now_iso() -> str:
    return datetime.now().astimezone().isoformat(timespec="milliseconds")


def git_info(repo: Path) -> dict:
    info = {"commit": None, "dirty": None}
    try:
        commit = subprocess.run(["git", "rev-parse", "HEAD"], cwd=str(repo), capture_output=True, text=True, timeout=10)
        if commit.returncode == 0:
            info["commit"] = commit.stdout.strip()
        status = subprocess.run(["git", "status", "--porcelain"], cwd=str(repo), capture_output=True, text=True, timeout=10)
        if status.returncode == 0:
            info["dirty"] = bool(status.stdout.strip())
    except Exception:  # noqa: BLE001
        pass
    return info


def collect_files(source: Path, rel_dir: str, patterns: tuple[str, ...]) -> list[Path]:
    directory = source / rel_dir
    if not directory.is_dir():
        raise FileNotFoundError(f"required directory missing: {directory}")
    files = []
    for path in sorted(directory.rglob("*")):
        if not path.is_file():
            continue
        rel = path.relative_to(directory)
        if any(part in SKIP_PARTS for part in rel.parts):
            continue
        if any(fnmatch.fnmatch(path.name, pattern) for pattern in patterns):
            files.append(path)
    return files


def stage(dest: Path, *, force: bool = False) -> dict:
    source = REPO_ROOT
    dist = source / "frontend" / "dist"
    if not (dist / "index.html").is_file() or not (dist / "assets").is_dir():
        raise RuntimeError(
            "frontend/dist is missing; build it first: "
            "$env:VITE_API_MODE='real'; $env:VITE_API_BASE='/api/v1'; npm --prefix frontend run build")
    if dest.exists():
        if not force:
            raise RuntimeError(f"destination already exists (use --force): {dest}")
        shutil.rmtree(dest)
    dest.mkdir(parents=True)

    copied: list[str] = []
    for rel_dir, patterns in DIRECTORY_FILES:
        for src in collect_files(source, rel_dir, patterns):
            rel = src.relative_to(source)
            target = dest / rel
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(src, target)
            copied.append(rel.as_posix())
    for rel_dir, patterns in COPY_TREES:
        for src in collect_files(source, rel_dir, patterns):
            rel = src.relative_to(source)
            target = dest / rel
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(src, target)
            copied.append(rel.as_posix())
    for src_rel, dst_rel in ROOT_COPIES:
        src = source / src_rel
        target = dest / dst_rel
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(src, target)
        copied.append(dst_rel)

    files = []
    for target in sorted(p for p in dest.rglob("*") if p.is_file()):
        rel = target.relative_to(dest).as_posix()
        files.append({"path": rel, "bytes": target.stat().st_size, "sha256": sha256_file(target)})
    manifest = {
        "schemaVersion": 1,
        "kind": "trial-offline-package",
        "generatedAt": now_iso(),
        "sourceRepo": str(source),
        "sourceGit": git_info(source),
        "destination": str(dest),
        "fileCount": len(files),
        "totalBytes": sum(item["bytes"] for item in files),
        "files": files,
        "notes": [
            "trial package only: host Python 3.13.9 + pinned requirements are used as the local runtime; "
            "no portable Python runtime or offline wheelhouse is bundled",
            "runtime database (data/library.db) and logs/ are intentionally absent: start.bat initialises "
            "from the control fixture on first run",
        ],
    }
    (dest / "package-manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    return {"dest": str(dest), "fileCount": len(files), "totalBytes": manifest["totalBytes"],
            "manifest": str(dest / "package-manifest.json"), "files": copied}


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Assemble a trial deployment directory")
    parser.add_argument("--dest", required=True, help="new directory for the trial package")
    parser.add_argument("--force", action="store_true", help="replace existing destination directory")
    args = parser.parse_args(argv)
    try:
        result = stage(Path(args.dest).resolve(), force=args.force)
    except Exception as exc:  # noqa: BLE001
        print(f"[stage] FAILED: {exc}", file=sys.stderr)
        return 1
    print(json.dumps(result, ensure_ascii=True))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
