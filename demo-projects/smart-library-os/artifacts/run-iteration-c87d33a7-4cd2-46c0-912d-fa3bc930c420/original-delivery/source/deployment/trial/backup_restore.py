"""Smart Library OS 试运行 · SQLite 一致性备份 / 恢复演练工具（deployment/trial）。

只处理试运行 SQLite 副本，不接触生产系统，不访问网络：
- ``backup``  ：使用 Python sqlite3 在线备份 API（``Connection.backup``）对 WAL 库
  做一致性备份，产物为单文件（journal_mode=DELETE），并生成清单（SHA-256、核心表
  行数、逐表内容摘要、dataset_meta 快照）。
- ``restore`` ：仅用于**显式确认的试运行副本**回退演练。必须提供
  ``--confirm-drill-target <与 --target 解析后完全一致的路径>``；拒绝把备份恢复到
  备份来源库本身，拒绝覆盖非试运行库（dataset_meta.datasetId 不以 ``trial`` 开头），
  拒绝写入 contracts/.git/node_modules。恢复先写临时文件并校验行数与内容摘要，
  全部一致后才原子替换目标库。
- ``verify``  ：按清单核对某库的核心表行数、逐表摘要、dataset_meta 与完整性；
  可选 ``--check-sha256`` 校验原始文件哈希（恢复后若切回 WAL 模式，文件头会变化，
  因此默认按内容摘要核对）。
- ``inspect`` ：输出某库的快照（行数、摘要、元数据、journal_mode、WAL 状态）。

退出码：0 成功；2 参数/保护规则拒绝；3 校验失败；4 IO/数据库错误。
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import shutil
import sqlite3
import sys
from datetime import datetime
from pathlib import Path
from typing import Any

CORE_TABLES = (
    "book",
    "copy",
    "reader",
    "loan",
    "copy_status_history",
    "idempotency_record",
    "dataset_meta",
)
META_FIELDS = ("datasetId", "dataLabel", "cutoffAt", "snapshotDate", "seed", "generatorVersion")
FORBIDDEN_PATH_PARTS = {"contracts", ".git", "node_modules", "frontend", "backend", "app"}


class ToolError(Exception):
    def __init__(self, message: str, exit_code: int = 2):
        super().__init__(message)
        self.exit_code = exit_code


def now_iso() -> str:
    return datetime.now().astimezone().isoformat(timespec="milliseconds")


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def quote_ident(name: str) -> str:
    return '"' + name.replace('"', '""') + '"'


def connect_readonly(path: Path) -> sqlite3.Connection:
    conn = sqlite3.connect(str(path), timeout=15.0)
    conn.execute("PRAGMA query_only = ON")
    conn.execute("PRAGMA busy_timeout = 10000")
    return conn


def list_tables(conn: sqlite3.Connection) -> list[str]:
    rows = conn.execute("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").fetchall()
    return [row[0] for row in rows]


def table_digest(conn: sqlite3.Connection, table: str) -> str:
    columns = [row[1] for row in conn.execute(f"PRAGMA table_info({quote_ident(table)})")]
    pk = sorted(
        ((row[5], row[1]) for row in conn.execute(f"PRAGMA table_info({quote_ident(table)})") if row[5] > 0),
        key=lambda item: item[0],
    )
    order = " ORDER BY " + ", ".join(quote_ident(name) for _, name in pk) if pk else ""
    cursor = conn.execute(f"SELECT * FROM {quote_ident(table)}{order}")
    digest = hashlib.sha256()
    digest.update(("TABLE:" + table + "|" + "|".join(columns) + "\n").encode("utf-8"))
    for row in cursor:
        line = json.dumps(list(row), ensure_ascii=False, separators=(",", ":"), default=str)
        digest.update(line.encode("utf-8"))
        digest.update(b"\n")
    return digest.hexdigest()


def snapshot(path: Path, *, with_digests: bool = True) -> dict[str, Any]:
    if not path.is_file():
        raise ToolError(f"database file not found: {path}", 4)
    try:
        conn = connect_readonly(path)
    except sqlite3.Error as exc:
        raise ToolError(f"cannot open database {path}: {exc}", 4) from exc
    try:
        try:
            quick = conn.execute("PRAGMA quick_check").fetchone()[0]
            journal = conn.execute("PRAGMA journal_mode").fetchone()[0]
            tables = list_tables(conn)
            present = [name for name in CORE_TABLES if name in tables]
            counts: dict[str, int] = {}
            digests: dict[str, str] = {}
            for table in present:
                counts[table] = int(conn.execute(f"SELECT COUNT(*) FROM {quote_ident(table)}").fetchone()[0])
                if with_digests:
                    digests[table] = table_digest(conn, table)
            meta: dict[str, str] = {}
            if "dataset_meta" in tables:
                for key, value in conn.execute("SELECT key, value FROM dataset_meta"):
                    meta[str(key)] = str(value)
            open_loans = None
            if "loan" in tables:
                open_loans = int(conn.execute("SELECT COUNT(*) FROM loan WHERE status='active'").fetchone()[0])
            business_digest = None
            if with_digests:
                combined = hashlib.sha256()
                for table in sorted(digests):
                    combined.update(f"{table}:{digests[table]}\n".encode("utf-8"))
                business_digest = combined.hexdigest()
        except sqlite3.Error as exc:
            raise ToolError(f"failed to inspect database {path}: {exc}", 4) from exc
    finally:
        conn.close()
    wal = path.with_name(path.name + "-wal")
    shm = path.with_name(path.name + "-shm")
    return {
        "path": str(path),
        "resolvedPath": str(path.resolve()),
        "sizeBytes": path.stat().st_size,
        "sha256": sha256_file(path),
        "journalMode": journal,
        "walPresent": wal.is_file(),
        "walBytes": wal.stat().st_size if wal.is_file() else 0,
        "shmPresent": shm.is_file(),
        "quickCheck": quick,
        "sqliteVersion": sqlite3.sqlite_version,
        "counts": counts,
        "openLoans": open_loans,
        "meta": meta,
        "dataset": {field: meta.get(field) for field in META_FIELDS},
        "tableDigests": digests,
        "businessDigest": business_digest,
    }


def is_trial_meta(meta: dict[str, Any]) -> bool:
    dataset_id = str(meta.get("datasetId") or "")
    return dataset_id.startswith("trial")


def compare_snapshots(expected: dict[str, Any], actual: dict[str, Any]) -> dict[str, Any]:
    expected_counts = expected.get("counts") or {}
    actual_counts = actual.get("counts") or {}
    counts_match = expected_counts == actual_counts
    expected_digests = expected.get("tableDigests") or {}
    actual_digests = actual.get("tableDigests") or {}
    digests_match = bool(expected_digests) and expected_digests == actual_digests
    # 清单里的 backup 段使用 "dataset" 子集，snapshot() 使用 "meta" 全量；两者都接受。
    expected_meta = expected.get("meta") or expected.get("dataset") or {}
    actual_meta = actual.get("meta") or actual.get("dataset") or {}
    meta_match = bool(expected_meta) and all(
        expected_meta.get(key) == actual_meta.get(key) for key in META_FIELDS)
    open_loans_match = expected.get("openLoans") == actual.get("openLoans")
    mismatched_tables = []
    for table in sorted(set(expected_digests) | set(actual_digests)):
        if expected_digests.get(table) != actual_digests.get(table):
            mismatched_tables.append(table)
    return {
        "countsMatch": counts_match,
        "digestsMatch": digests_match,
        "metaMatch": meta_match,
        "openLoansMatch": open_loans_match,
        "businessDigestMatch": expected.get("businessDigest") == actual.get("businessDigest")
        and actual.get("businessDigest") is not None,
        "mismatchedTables": mismatched_tables,
        "expectedCounts": expected_counts,
        "actualCounts": actual_counts,
    }


def cmd_backup(args: argparse.Namespace) -> int:
    source = Path(args.db).resolve()
    out = Path(args.out).resolve()
    manifest_path = Path(args.manifest).resolve() if args.manifest else out.with_name(out.name + ".manifest.json")
    if not source.is_file():
        raise ToolError(f"source database not found: {source}", 4)
    if out == source:
        raise ToolError("backup output must differ from source database", 2)
    if out.exists() and not args.overwrite:
        raise ToolError(f"backup output already exists (use --overwrite): {out}", 2)

    source_before = snapshot(source)
    if source_before["quickCheck"] != "ok":
        raise ToolError(f"source quick_check failed: {source_before['quickCheck']}", 3)
    if not is_trial_meta(source_before["meta"]) and not args.allow_non_trial:
        raise ToolError("refusing to back up: datasetId is not a trial dataset "
                        f"({source_before['meta'].get('datasetId')!r})", 2)

    out.parent.mkdir(parents=True, exist_ok=True)
    for sidecar in (out, out.with_name(out.name + "-wal"), out.with_name(out.name + "-shm")):
        if sidecar.exists():
            sidecar.unlink()
    try:
        src_conn = sqlite3.connect(str(source), timeout=30.0)
        try:
            src_conn.execute("PRAGMA busy_timeout = 10000")
            dst_conn = sqlite3.connect(str(out))
            try:
                src_conn.backup(dst_conn)
                # 备份产物为独立单文件，避免携带 -wal/-shm 旁路文件
                dst_conn.execute("PRAGMA journal_mode = DELETE")
                dst_conn.commit()
            finally:
                dst_conn.close()
        finally:
            src_conn.close()
    except sqlite3.Error as exc:
        raise ToolError(f"sqlite online backup failed: {exc}", 4) from exc

    backup_snapshot = snapshot(out)
    comparison = compare_snapshots(source_before, backup_snapshot)
    integrity_ok = backup_snapshot["quickCheck"] == "ok"
    if not (integrity_ok and comparison["countsMatch"] and comparison["digestsMatch"]
            and comparison["metaMatch"] and comparison["openLoansMatch"] and comparison["businessDigestMatch"]):
        raise ToolError("backup verification failed: " + json.dumps(comparison, ensure_ascii=True), 3)

    manifest = {
        "schemaVersion": 1,
        "kind": "trial-sqlite-consistency-backup",
        "tool": "deployment/trial/backup_restore.py",
        "createdAt": now_iso(),
        "sqliteVersion": sqlite3.sqlite_version,
        "method": "sqlite3.Connection.backup online backup API; destination journal_mode=DELETE",
        "source": {
            "path": str(source),
            "resolvedPath": str(source.resolve()),
            "sizeBytes": source_before["sizeBytes"],
            "sha256": source_before["sha256"],
            "journalMode": source_before["journalMode"],
            "walPresentAtBackup": source_before["walPresent"],
            "walBytesAtBackup": source_before["walBytes"],
            "sqliteVersion": source_before["sqliteVersion"],
        },
        "backup": {
            "path": str(out),
            "resolvedPath": str(out.resolve()),
            "sizeBytes": backup_snapshot["sizeBytes"],
            "sha256": backup_snapshot["sha256"],
            "journalMode": backup_snapshot["journalMode"],
            "quickCheck": backup_snapshot["quickCheck"],
            "counts": backup_snapshot["counts"],
            "openLoans": backup_snapshot["openLoans"],
            "dataset": backup_snapshot["dataset"],
            "tableDigests": backup_snapshot["tableDigests"],
            "businessDigest": backup_snapshot["businessDigest"],
        },
        "sourceSnapshot": {
            "counts": source_before["counts"],
            "openLoans": source_before["openLoans"],
            "dataset": source_before["dataset"],
            "tableDigests": source_before["tableDigests"],
            "businessDigest": source_before["businessDigest"],
            "journalMode": source_before["journalMode"],
            "walPresent": source_before["walPresent"],
            "walBytes": source_before["walBytes"],
        },
        "verification": {
            "integrityCheck": backup_snapshot["quickCheck"],
            **comparison,
        },
    }
    manifest_path.parent.mkdir(parents=True, exist_ok=True)
    manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    summary = {
        "status": "ok",
        "action": "backup",
        "backupPath": str(out),
        "manifestPath": str(manifest_path),
        "backupSha256": backup_snapshot["sha256"],
        "backupSizeBytes": backup_snapshot["sizeBytes"],
        "sourceJournalMode": source_before["journalMode"],
        "sourceWalPresent": source_before["walPresent"],
        "sourceWalBytes": source_before["walBytes"],
        "counts": backup_snapshot["counts"],
        "businessDigest": backup_snapshot["businessDigest"],
        "verification": manifest["verification"],
    }
    print(json.dumps(summary, ensure_ascii=True))
    return 0


def load_manifest(path: Path) -> dict[str, Any]:
    if not path.is_file():
        raise ToolError(f"manifest not found: {path}", 4)
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        raise ToolError(f"cannot parse manifest {path}: {exc}", 4) from exc
    if data.get("kind") != "trial-sqlite-consistency-backup" or "backup" not in data:
        raise ToolError(f"not a trial backup manifest: {path}", 2)
    return data


def check_backup_against_manifest(backup_path: Path, manifest: dict[str, Any]) -> dict[str, Any]:
    if not backup_path.is_file():
        raise ToolError(f"backup file not found: {backup_path}", 4)
    expected = manifest["backup"]
    actual_hash = sha256_file(backup_path)
    if actual_hash != expected.get("sha256"):
        raise ToolError(f"backup SHA-256 mismatch: expected {expected.get('sha256')}, got {actual_hash}", 3)
    actual = snapshot(backup_path)
    comparison = compare_snapshots(expected, actual)
    if actual["quickCheck"] != "ok":
        raise ToolError(f"backup quick_check failed: {actual['quickCheck']}", 3)
    if not (comparison["countsMatch"] and comparison["digestsMatch"]
            and comparison["metaMatch"] and comparison["openLoansMatch"]):
        raise ToolError("backup content mismatch against manifest: "
                        + json.dumps(comparison, ensure_ascii=True), 3)
    if actual["sha256"] != expected.get("sha256"):
        raise ToolError("backup file hash changed while verifying", 3)
    return {"backup": actual, "comparison": comparison, "sha256": actual_hash}


def cmd_restore(args: argparse.Namespace) -> int:
    backup_path = Path(args.backup).resolve()
    manifest_path = Path(args.manifest).resolve() if args.manifest else backup_path.with_name(
        backup_path.name + ".manifest.json")
    target = Path(args.target).resolve()
    manifest = load_manifest(manifest_path)

    confirm = args.confirm_drill_target
    if not confirm:
        raise ToolError("refused: --confirm-drill-target <target path> is required; "
                        "restore is only allowed on an explicitly confirmed trial copy", 2)
    if Path(confirm).resolve() != target:
        raise ToolError(f"refused: --confirm-drill-target ({confirm}) does not match --target ({target})", 2)
    if target == backup_path:
        raise ToolError("refused: restore target must differ from backup file", 2)
    source_resolved = str(Path(manifest.get("source", {}).get("resolvedPath") or "").resolve()) \
        if manifest.get("source", {}).get("resolvedPath") else ""
    if source_resolved and str(target) == source_resolved:
        raise ToolError("refused: restore target is the backup source database; "
                        "restore only into a separate drill/rollback copy", 2)
    lowered_parts = {part.lower() for part in target.parts}
    forbidden = sorted(lowered_parts & FORBIDDEN_PATH_PARTS)
    if forbidden:
        raise ToolError(f"refused: target path contains protected directory {forbidden}: {target}", 2)
    if target.is_dir():
        raise ToolError(f"refused: target is a directory: {target}", 2)

    backup_check = check_backup_against_manifest(backup_path, manifest)
    backup_snapshot = backup_check["backup"]
    if not is_trial_meta(backup_snapshot["meta"]):
        raise ToolError("refused: backup datasetId is not a trial dataset", 2)

    target_state_before: dict[str, Any] | None = None
    if target.exists():
        try:
            target_state_before = snapshot(target)
        except ToolError as exc:
            raise ToolError(f"refused: existing target is not a readable trial database: {exc}", 2) from exc
        if not is_trial_meta(target_state_before["meta"]):
            raise ToolError("refused: existing target is not a trial database "
                            f"(datasetId={target_state_before['meta'].get('datasetId')!r})", 2)

    target.parent.mkdir(parents=True, exist_ok=True)
    temp = target.with_name(f".{target.name}.restore-{os.getpid()}.tmp")
    if temp.exists():
        temp.unlink()
    try:
        shutil.copyfile(backup_path, temp)
        staged = snapshot(temp)
        stage_cmp = compare_snapshots(manifest["backup"], staged)
        if staged["quickCheck"] != "ok" or not (stage_cmp["countsMatch"] and stage_cmp["digestsMatch"]
                                                and stage_cmp["metaMatch"] and stage_cmp["openLoansMatch"]):
            raise ToolError("staged restore verification failed: "
                            + json.dumps(stage_cmp, ensure_ascii=True), 3)
        for sidecar in (target, target.with_name(target.name + "-wal"), target.with_name(target.name + "-shm")):
            if sidecar.exists():
                sidecar.unlink()
        os.replace(temp, target)
    except Exception:
        if temp.exists():
            temp.unlink()
        raise

    # 恢复后的演练库保持试运行约定的 WAL 模式（与应用连接设置一致）。
    conn = sqlite3.connect(str(target), timeout=15.0)
    try:
        conn.execute("PRAGMA journal_mode = WAL")
    finally:
        conn.close()

    restored = snapshot(target)
    final_cmp = compare_snapshots(manifest["backup"], restored)
    checks = {
        "integrityCheck": restored["quickCheck"],
        "countsMatch": final_cmp["countsMatch"],
        "digestsMatch": final_cmp["digestsMatch"],
        "metaMatch": final_cmp["metaMatch"],
        "openLoansMatch": final_cmp["openLoansMatch"],
        "businessDigestMatch": final_cmp["businessDigestMatch"],
        "rawSha256EqualsBackup": restored["sha256"] == manifest["backup"]["sha256"],
    }
    ok = (checks["integrityCheck"] == "ok" and checks["countsMatch"] and checks["digestsMatch"]
          and checks["metaMatch"] and checks["openLoansMatch"] and checks["businessDigestMatch"])
    report = {
        "schemaVersion": 1,
        "kind": "trial-restore-drill-result",
        "restoredAt": now_iso(),
        "tool": "deployment/trial/backup_restore.py",
        "status": "ok" if ok else "verification-failed",
        "target": str(target),
        "backup": str(backup_path),
        "manifest": str(manifest_path),
        "backupSha256": manifest["backup"]["sha256"],
        "backupSizeBytes": manifest["backup"]["sizeBytes"],
        "guardrails": {
            "confirmDrillTargetMatched": True,
            "targetIsSeparateTrialCopy": True,
            "backupSource": manifest.get("source", {}).get("path"),
            "existingTargetBeforeRestore": target_state_before is not None,
            "targetBeforeCounts": target_state_before["counts"] if target_state_before else None,
        },
        "restored": {
            "path": str(target),
            "sizeBytes": restored["sizeBytes"],
            "sha256": restored["sha256"],
            "journalMode": restored["journalMode"],
            "quickCheck": restored["quickCheck"],
            "counts": restored["counts"],
            "openLoans": restored["openLoans"],
            "dataset": restored["dataset"],
            "tableDigests": restored["tableDigests"],
            "businessDigest": restored["businessDigest"],
        },
        "checks": checks,
        "comparison": final_cmp,
    }
    if args.report:
        report_path = Path(args.report).resolve()
        report_path.parent.mkdir(parents=True, exist_ok=True)
        report_path.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({
        "status": report["status"],
        "action": "restore",
        "target": str(target),
        "restoredCounts": restored["counts"],
        "restoredSha256": restored["sha256"],
        "journalMode": restored["journalMode"],
        "checks": checks,
        "report": str(Path(args.report).resolve()) if args.report else None,
    }, ensure_ascii=True))
    return 0 if ok else 3


def cmd_verify(args: argparse.Namespace) -> int:
    db_path = Path(args.db).resolve()
    manifest_path = Path(args.manifest).resolve() if args.manifest else db_path.with_name(
        db_path.name + ".manifest.json")
    manifest = load_manifest(manifest_path)
    expected = manifest["backup"]
    actual = snapshot(db_path)
    comparison = compare_snapshots(expected, actual)
    if args.check_sha256 and actual["sha256"] != expected.get("sha256"):
        comparison["rawSha256Match"] = False
    ok = (actual["quickCheck"] == "ok" and comparison["countsMatch"] and comparison["digestsMatch"]
          and comparison["metaMatch"] and comparison["openLoansMatch"])
    if args.check_sha256:
        ok = ok and comparison.get("rawSha256Match", False)
    print(json.dumps({
        "status": "ok" if ok else "verification-failed",
        "action": "verify",
        "db": str(db_path),
        "manifest": str(manifest_path),
        "quickCheck": actual["quickCheck"],
        "journalMode": actual["journalMode"],
        "sizeBytes": actual["sizeBytes"],
        "sha256": actual["sha256"],
        "expectedSha256": expected.get("sha256"),
        "counts": actual["counts"],
        "openLoans": actual["openLoans"],
        "comparison": comparison,
    }, ensure_ascii=True))
    return 0 if ok else 3


def cmd_inspect(args: argparse.Namespace) -> int:
    result = snapshot(Path(args.db).resolve(), with_digests=not args.no_digests)
    result.pop("resolvedPath", None)
    print(json.dumps(result, ensure_ascii=True))
    return 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="Trial SQLite consistent backup / restore-drill tool")
    sub = parser.add_subparsers(dest="command", required=True)

    p_backup = sub.add_parser("backup", help="online consistent backup of a trial SQLite database")
    p_backup.add_argument("--db", required=True, help="source SQLite database (trial copy)")
    p_backup.add_argument("--out", required=True, help="backup output file")
    p_backup.add_argument("--manifest", help="manifest JSON path (default: <out>.manifest.json)")
    p_backup.add_argument("--overwrite", action="store_true", help="overwrite existing backup output")
    p_backup.add_argument("--allow-non-trial", action="store_true", help="skip datasetId trial guard")
    p_backup.set_defaults(func=cmd_backup)

    p_restore = sub.add_parser("restore", help="restore a backup into an explicitly confirmed trial copy")
    p_restore.add_argument("--backup", required=True, help="backup database file")
    p_restore.add_argument("--manifest", help="backup manifest (default: <backup>.manifest.json)")
    p_restore.add_argument("--target", required=True, help="explicit trial copy target path")
    p_restore.add_argument("--confirm-drill-target", required=True,
                           help="must equal --target (explicit confirmation for drill copies only)")
    p_restore.add_argument("--report", help="write restore drill report JSON to this path")
    p_restore.set_defaults(func=cmd_restore)

    p_verify = sub.add_parser("verify", help="verify a database against a backup manifest")
    p_verify.add_argument("--db", required=True, help="database file to verify")
    p_verify.add_argument("--manifest", required=True, help="backup manifest JSON")
    p_verify.add_argument("--check-sha256", action="store_true", help="also compare raw file SHA-256")
    p_verify.set_defaults(func=cmd_verify)

    p_inspect = sub.add_parser("inspect", help="print a database snapshot as JSON")
    p_inspect.add_argument("--db", required=True, help="database file to inspect")
    p_inspect.add_argument("--no-digests", action="store_true", help="skip per-table content digests")
    p_inspect.set_defaults(func=cmd_inspect)
    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    try:
        return args.func(args)
    except ToolError as exc:
        print(json.dumps({"status": "error", "action": args.command, "message": str(exc),
                          "exitCode": exc.exit_code}, ensure_ascii=True), file=sys.stderr)
        return exc.exit_code
    except Exception as exc:  # noqa: BLE001
        print(json.dumps({"status": "error", "action": args.command,
                          "message": f"{type(exc).__name__}: {exc}", "exitCode": 4},
                         ensure_ascii=True), file=sys.stderr)
        return 4


if __name__ == "__main__":
    raise SystemExit(main())
