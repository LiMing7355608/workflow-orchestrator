"""Smart Library OS V2 离线候选包 · 从源码离线重建 dist（deployment/candidate）。

V2 生产前端是纯 ES Module + 静态 CSS（无需 Node/打包器）。本脚本只用标准库：
  v2/ui/app.html        -> dist/index.html        （V2 六页生产外壳）
  v2/ui/**              -> dist/v2/ui/**          （app.mjs + 六页工厂 + workbench.*）
  frontend/dist/assets  -> dist/assets/**         （可选：legacy Vue 真实模式构建产物）
  frontend/dist/index.html -> dist/legacy-vue-index.html （可选）
不访问网络，不改动源码。用法： python deployment/candidate/restage.py [--root <dir>]
"""

from __future__ import annotations

import argparse
import hashlib
import json
import shutil
import sys
from pathlib import Path


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def restage(root: Path) -> dict:
    root = root.resolve()
    dist = root / "dist"
    ui = root / "v2" / "ui"
    if not (ui / "app.html").is_file():
        raise RuntimeError(f"missing source shell: {ui / 'app.html'}")
    if dist.exists():
        shutil.rmtree(dist)
    dist.mkdir(parents=True)
    shutil.copy2(ui / "app.html", dist / "index.html")
    target_ui = dist / "v2" / "ui"
    shutil.copytree(ui, target_ui, ignore=shutil.ignore_patterns("__pycache__", "*.pyc"))
    legacy_dist = root / "frontend" / "dist"
    legacy_assets = []
    if (legacy_dist / "assets").is_dir():
        shutil.copytree(legacy_dist / "assets", dist / "assets")
        legacy_assets = sorted(p.name for p in (dist / "assets").glob("*") if p.is_file())
        if (legacy_dist / "index.html").is_file():
            shutil.copy2(legacy_dist / "index.html", dist / "legacy-vue-index.html")
    files = []
    for path in sorted(p for p in dist.rglob("*") if p.is_file()):
        files.append({"path": path.relative_to(dist).as_posix(), "bytes": path.stat().st_size,
                      "sha256": sha256_file(path)})
    return {"dist": str(dist), "fileCount": len(files), "legacyAssets": legacy_assets,
            "files": files}


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Rebuild dist/ from V2 sources offline")
    parser.add_argument("--root", default=str(Path(__file__).resolve().parents[2]))
    args = parser.parse_args(argv)
    result = restage(Path(args.root))
    print(json.dumps({k: v for k, v in result.items() if k != "files"}, ensure_ascii=True))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
