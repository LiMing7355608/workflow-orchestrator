"""Smart Library OS V2 integration verification (integrate-app auxiliary script).

Self-contained real-HTTP replay against the verified native entry
(app.main:app via uvicorn, loopback only):

  1. Fixture lending replay on an isolated control-fixture DB:
     checkout / same-key replay / same-key conflict / SQL<->HTTP idempotency
     interop (canonical scope + legacy double-prefix compat, D-02) /
     concurrent same-copy / concurrent different-copies same book /
     restricted reader / reader limit / business-time range & order /
     duplicate return + replay / foreign-Origin write probe (records the
     absence of an Origin block; loopback bind is the boundary) /
     restart replay on the same DB file.
  2. Formal-scale read performance + reconciliation (optional, needs a
     formal seed DB): cold concurrent first reads (persistent connections),
     warm endpoint timings (15 reps, persistent client), cards vs direct
     SQL counts, inventory conservation, trend bucket drill total.
  3. Legacy/abnormal DB probes: corrupt-text DB and empty-file DB are
     preserved (corrupt file byte-identical); meta endpoint surfaces
     INTERNAL_ERROR with a requestId instead of covering the file.

Usage (repo root):
  python v2/runtime/verify_integration.py [--formal-src <formal.db>]
      [--work-dir <dir>] [--fixture-port 18931] [--formal-port 18932]
      [--out <results.json>]

Outputs a JSON results file; uvicorn subprocesses are always terminated
and waited for. Timings use persistent httpx clients (per-request client
creation was found to add a uniform ~1.6s artefact and is not used).
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import platform
import shutil
import sqlite3
import statistics
import subprocess
import sys
import threading
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


def sha256_file(p: Path) -> str:
    return hashlib.sha256(p.read_bytes()).hexdigest()


def pct_stats(xs):
    xs = sorted(xs)
    return {
        "n": len(xs),
        "medianMs": round(statistics.median(xs), 1),
        "p95Ms": round(xs[min(len(xs) - 1, int(0.95 * len(xs)))], 1),
        "maxMs": round(max(xs), 1),
        "minMs": round(min(xs), 1),
        "rawMs": [round(x, 1) for x in xs],
    }


class Server:
    def __init__(self, db: Path, dist: Path, port: int, tag: str, work: Path):
        self.port = port
        self.base = f"http://127.0.0.1:{port}"
        env = dict(os.environ)
        env["LIBRARY_DB_PATH"] = str(db)
        env["APP_DIST_DIR"] = str(dist)
        env["PYTHONUNBUFFERED"] = "1"
        self.log = open(work / f"uvicorn-{tag}.log", "wb")
        t0 = time.perf_counter()
        self.proc = subprocess.Popen(
            [sys.executable, "-m", "uvicorn", "app.main:app",
             "--host", "127.0.0.1", "--port", str(port)],
            cwd=str(ROOT), env=env, stdout=self.log, stderr=subprocess.STDOUT)
        self.startup_ms = None
        for _ in range(120):
            if self.proc.poll() is not None:
                raise RuntimeError(f"server {tag} exited early with {self.proc.returncode}")
            try:
                import httpx
                r = httpx.get(self.base + "/api/v1/health", timeout=1)
                if r.status_code == 200:
                    self.startup_ms = round((time.perf_counter() - t0) * 1000, 1)
                    break
            except Exception:
                pass
            time.sleep(0.5)
        if self.startup_ms is None:
            raise RuntimeError(f"server {tag} not ready")

    def stop(self):
        self.proc.terminate()
        try:
            return self.proc.wait(timeout=15)
        except subprocess.TimeoutExpired:
            self.proc.kill()
            return self.proc.wait(timeout=10)


def build_stage(work: Path) -> Path:
    stage = work / "stage"
    if stage.exists():
        shutil.rmtree(stage)
    shutil.copytree(ROOT / "v2/ui", stage / "v2/ui")
    shutil.copy(ROOT / "v2/ui/app.html", stage / "index.html")
    (stage / "assets").mkdir(parents=True, exist_ok=True)
    return stage


def db_counts(db: Path):
    conn = sqlite3.connect(str(db))
    conn.row_factory = sqlite3.Row
    out = {t: conn.execute(f"SELECT COUNT(*) n FROM {t}").fetchone()["n"]
           for t in ("loan", "copy", "copy_status_history", "idempotency_record", "daily_loan_agg")}
    out["idem_scopes"] = [dict(r) for r in conn.execute(
        "SELECT scope, COUNT(*) n FROM idempotency_record GROUP BY scope ORDER BY scope")]
    conn.close()
    return out


class Client:
    """Persistent-connection HTTP helper recording status/code/requestId."""

    def __init__(self, base):
        import httpx
        self.c = httpx.Client(base_url=base, timeout=30)

    def req(self, method, path, body=None, key=None, headers=None):
        h = dict(headers or {})
        if key:
            h["Idempotency-Key"] = key
        t0 = time.perf_counter()
        r = self.c.request(method, path, json=body, headers=h)
        dt = round((time.perf_counter() - t0) * 1000, 1)
        try:
            b = r.json()
        except Exception:
            b = r.text[:300]
        err = b.get("error") if isinstance(b, dict) else None
        return {"status": r.status_code, "ms": dt,
                "replayed": r.headers.get("Idempotent-Replayed"),
                "code": err.get("code") if err else None,
                "requestId": err.get("requestId") if err else None,
                "details": err.get("details") if err else None, "body": b}

    def get(self, path):
        t0 = time.perf_counter()
        r = self.c.get(path)
        return r, round((time.perf_counter() - t0) * 1000, 1)


def hash_payload(pl) -> str:
    return hashlib.sha256(json.dumps(
        pl, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def fixture_replay(work: Path, stage: Path, port: int):
    import httpx  # noqa: F401  (ensures importable before Client use)
    results = {"steps": [], "servers": []}
    db = work / "fixture-integrate.db"
    for suf in ("", "-wal", "-shm"):
        f = Path(str(db) + suf)
        if f.exists():
            f.unlink()
    r = subprocess.run([sys.executable, "-m", "backend.seed_trial", "--output", str(db)],
                       cwd=str(ROOT), capture_output=True, text=True)
    results["seed"] = {"exit": r.returncode, "stdout": r.stdout[-400:], "stderr": r.stderr[-400:]}
    assert r.returncode == 0, r.stdout + r.stderr
    results["countsBefore"] = db_counts(db)
    steps = results["steps"]

    def step(name, res, **extra):
        res = {"name": name, **res, **extra}
        steps.append(res)
        print(f"  {name}: {res.get('status')} {res.get('code') or ''}")
        return res

    srv = Server(db, stage, port, "fix1", work)
    results["servers"].append({"tag": "fix1", "startupMs": srv.startup_ms})
    cl = Client(srv.base)
    try:
        step("health", cl.req("GET", "/api/v1/health"))
        step("meta-dataset", cl.req("GET", "/api/v1/meta/dataset"))
        step("inventory-summary", cl.req("GET", "/api/v1/inventory/summary?groupBy=none"))
        payload = {"readerId": "R01", "copyId": "K02", "businessAt": "2026-11-28T10:00:00+08:00"}
        step("checkout-main", cl.req("POST", "/api/v1/loans", payload, "integ-main-0000001"))
        step("checkout-replay-same", cl.req("POST", "/api/v1/loans", payload, "integ-main-0000001"))
        step("checkout-conflict-diff", cl.req("POST", "/api/v1/loans",
             {"readerId": "R02", "copyId": "K02", "businessAt": "2026-11-28T10:00:00+08:00"},
             "integ-main-0000001"))
        conn = sqlite3.connect(str(db)); conn.row_factory = sqlite3.Row
        results["crossLayerHttpToSqlCanonical"] = [dict(x) for x in conn.execute(
            "SELECT scope, idem_key, status_code FROM idempotency_record WHERE idem_key=?",
            ("integ-main-0000001",))]
        pl2 = {"readerId": "R02", "copyId": "K01", "businessAt": "2026-11-28T11:00:00+08:00"}
        body2 = {"loanId": "L9001", "readerId": "R02", "copyId": "K01", "bookId": "B0001",
                 "loanAt": "2026-11-28T11:00:00+08:00", "dueDate": "2026-12-12",
                 "returnedAt": None, "status": "active"}
        conn.execute("INSERT INTO idempotency_record(scope,idem_key,request_hash,status_code,response_body,created_at) VALUES (?,?,?,?,?,?)",
                     ("POST /api/v1/loans", "integ-sqlcanon-001", hash_payload(pl2), 201,
                      json.dumps(body2, ensure_ascii=False, sort_keys=True), "2026-11-30T23:59:59+08:00"))
        pl3 = {"readerId": "R03", "copyId": "K03", "businessAt": "2026-11-28T12:00:00+08:00"}
        body3 = dict(body2); body3.update({"loanId": "L9002", "readerId": "R03", "copyId": "K03",
                                           "loanAt": "2026-11-28T12:00:00+08:00"})
        conn.execute("INSERT INTO idempotency_record(scope,idem_key,request_hash,status_code,response_body,created_at) VALUES (?,?,?,?,?,?)",
                     ("POST POST /api/v1/loans", "integ-legacy-0001", hash_payload(pl3), 201,
                      json.dumps(body3, ensure_ascii=False, sort_keys=True), "2026-11-30T23:59:59+08:00"))
        conn.commit(); conn.close()
        before_sql = db_counts(db)
        step("sql-canonical-to-http-replay", cl.req("POST", "/api/v1/loans", pl2, "integ-sqlcanon-001"))
        step("sql-legacy-to-http-replay", cl.req("POST", "/api/v1/loans", pl3, "integ-legacy-0001"))
        results["sqlReplayCountsUnchanged"] = db_counts(db) == before_sql
        for i, bc in enumerate(["310099900001", "310099900002", "310099900003"], 1):
            step(f"create-copy-{i}", cl.req("POST", "/api/v1/copies",
                 {"bookId": "B0001", "barcode": bc, "zoneId": "Z01", "businessAt": "2026-11-20T10:00:00+08:00"},
                 f"integ-copy-000000{i}"))
        lst = cl.req("GET", "/api/v1/copies?status=available&page=1&pageSize=20")
        steps.append({"name": "list-available-copies", "status": lst["status"], "body": lst["body"]})
        avail = [it["copyId"] for it in lst["body"]["items"]]
        race_copy = avail[0]
        out = {}
        def race(tag, pl, key):
            out[tag] = Client(srv.base).req("POST", "/api/v1/loans", pl, key)
        ths = [threading.Thread(target=race, args=("A", {"readerId": "R01", "copyId": race_copy, "businessAt": "2026-11-28T13:00:00+08:00"}, "integ-race-a-0000001")),
               threading.Thread(target=race, args=("B", {"readerId": "R02", "copyId": race_copy, "businessAt": "2026-11-28T13:00:00+08:00"}, "integ-race-b-0000001"))]
        [t.start() for t in ths]; [t.join() for t in ths]
        steps.append({"name": "concurrent-same-copy", "copyId": race_copy, "results": out})
        lst2 = cl.req("GET", "/api/v1/copies?status=available&page=1&pageSize=20")
        avail2 = [x["copyId"] for x in lst2["body"]["items"]]
        out2 = {}
        def race2(tag, pl, key):
            out2[tag] = Client(srv.base).req("POST", "/api/v1/loans", pl, key)
        if len(avail2) >= 2:
            ths = [threading.Thread(target=race2, args=("A", {"readerId": "R01", "copyId": avail2[0], "businessAt": "2026-11-28T13:05:00+08:00"}, "integ-diff-a-0000001")),
                   threading.Thread(target=race2, args=("B", {"readerId": "R02", "copyId": avail2[1], "businessAt": "2026-11-28T13:05:00+08:00"}, "integ-diff-b-0000001"))]
            [t.start() for t in ths]; [t.join() for t in ths]
        steps.append({"name": "concurrent-different-copies-same-book", "results": out2})
        step("create-copy-for-restricted", cl.req("POST", "/api/v1/copies",
             {"bookId": "B0001", "barcode": "310099900004", "zoneId": "Z01", "businessAt": "2026-11-20T10:00:00+08:00"},
             "integ-copy-0000004"))
        step("restrict-R03", cl.req("PUT", "/api/v1/readers/R03/restriction",
             {"restricted": True, "reason": "integration restricted probe", "businessAt": "2026-11-29T10:00:00+08:00"},
             "integ-restrict-00001"))
        lst3 = cl.req("GET", "/api/v1/copies?status=available&page=1&pageSize=20")
        avail3 = [x["copyId"] for x in lst3["body"]["items"]]
        if avail3:
            step("checkout-restricted", cl.req("POST", "/api/v1/loans",
                 {"readerId": "R03", "copyId": avail3[0], "businessAt": "2026-11-29T11:00:00+08:00"},
                 "integ-restricted-001"))
        step("create-reader-limit1", cl.req("POST", "/api/v1/readers",
             {"cardNo": "620099900001", "displayName": "integration limit reader", "readerType": "public",
              "loanLimit": 1, "businessAt": "2026-11-20T10:00:00+08:00"}, "integ-reader-lim-0001"))
        step("create-copy-limit-a", cl.req("POST", "/api/v1/copies",
             {"bookId": "B0001", "barcode": "310099900005", "zoneId": "Z01", "businessAt": "2026-11-20T10:00:00+08:00"},
             "integ-copy-0000005"))
        step("create-copy-limit-b", cl.req("POST", "/api/v1/copies",
             {"bookId": "B0001", "barcode": "310099900006", "zoneId": "Z01", "businessAt": "2026-11-20T10:00:00+08:00"},
             "integ-copy-0000006"))
        rl2 = cl.req("GET", "/api/v1/readers?page=1&pageSize=20")
        new_reader = [x["readerId"] for x in rl2["body"]["items"] if x["cardNo"] == "620099900001"]
        results["limitReaderId"] = new_reader
        if new_reader:
            nr = new_reader[0]
            lst4 = cl.req("GET", "/api/v1/copies?status=available&page=1&pageSize=20")
            av4 = [x["copyId"] for x in lst4["body"]["items"]]
            if len(av4) >= 2:
                step("limit-first-checkout", cl.req("POST", "/api/v1/loans",
                     {"readerId": nr, "copyId": av4[0], "businessAt": "2026-11-29T12:00:00+08:00"}, "integ-limit-first-001"))
                step("limit-second-checkout", cl.req("POST", "/api/v1/loans",
                     {"readerId": nr, "copyId": av4[1], "businessAt": "2026-11-29T12:01:00+08:00"}, "integ-limit-second-01"))
        step("business-time-out-of-range", cl.req("POST", "/api/v1/loans",
             {"readerId": "R01", "copyId": "K02", "businessAt": "2026-12-01T00:00:00+08:00"}, "integ-oorange-000001"))
        step("return-out-of-order", cl.req("POST", "/api/v1/loans/L0007/return",
             {"businessAt": "2026-11-28T09:00:00+08:00"}, "integ-ooo-000000001"))
        step("not-found-reader", cl.req("POST", "/api/v1/loans",
             {"readerId": "R9999", "copyId": "K02", "businessAt": "2026-11-28T10:00:00+08:00"}, "integ-notfound-0001"))
        step("foreign-origin-write-probe", cl.req("POST", "/api/v1/loans",
             {"readerId": "R01", "copyId": "K02", "businessAt": "2026-11-28T10:00:00+08:00"},
             "integ-origin-0000001", headers={"Origin": "https://evil.example", "Referer": "https://evil.example/"}))
        step("return-main", cl.req("POST", "/api/v1/loans/L0007/return",
             {"businessAt": "2026-11-29T10:00:00+08:00"}, "integ-return-main-001"))
        step("return-duplicate-newkey", cl.req("POST", "/api/v1/loans/L0007/return",
             {"businessAt": "2026-11-29T11:00:00+08:00"}, "integ-return-dup-0001"))
        step("return-duplicate-replay", cl.req("POST", "/api/v1/loans/L0007/return",
             {"businessAt": "2026-11-29T11:00:00+08:00"}, "integ-return-dup-0001"))
        results["countsBeforeRestart"] = db_counts(db)
    finally:
        results["server1Exit"] = srv.stop()
    srv2 = Server(db, stage, port, "fix2", work)
    results["servers"].append({"tag": "fix2-restart", "startupMs": srv2.startup_ms})
    cl2 = Client(srv2.base)
    try:
        step("after-restart-return-replay", cl2.req("POST", "/api/v1/loans/L0007/return",
             {"businessAt": "2026-11-29T10:00:00+08:00"}, "integ-return-main-001"))
        step("after-restart-checkout-replay", cl2.req("POST", "/api/v1/loans", payload, "integ-main-0000001"))
        results["countsAfterRestart"] = db_counts(db)
    finally:
        results["server2Exit"] = srv2.stop()
    return results


def formal_section(work: Path, stage: Path, port: int, src: Path):
    db = work / "formal-api.db"
    for suf in ("", "-wal", "-shm"):
        f = Path(str(db) + suf)
        if f.exists():
            f.unlink()
    shutil.copy(src, db)
    out = {"sourceDb": str(src), "copyBytes": db.stat().st_size}
    srv = Server(db, stage, port, "formal", work)
    out["startupMsUntilHealth_includesWalAndLedgerWarmup"] = srv.startup_ms
    try:
        paths = ["/api/v1/meta/dataset",
                 "/api/v1/analytics/cards?startDate=2026-11-01&endDate=2026-12-01",
                 "/api/v1/inventory/summary?groupBy=zone",
                 "/api/v1/analytics/trend?startDate=2026-11-01&endDate=2026-12-01&granularity=day",
                 "/api/v1/books?page=1&pageSize=10",
                 "/api/v1/copies?page=1&pageSize=10"]
        clients = [Client(srv.base) for _ in paths]
        cold = {}
        def hit(tag, path, client):
            r, ms = client.get(path)
            cold[tag] = {"path": path, "status": r.status_code, "ms": ms}
        ths = [threading.Thread(target=hit, args=(f"c{i}", u, clients[i])) for i, u in enumerate(paths)]
        [t.start() for t in ths]; [t.join() for t in ths]
        out["concurrentFirstReads_afterStartupWarmup"] = cold
        endpoints = ["/api/v1/health", "/api/v1/meta/dataset", "/api/v1/meta/dimensions",
                     "/api/v1/analytics/cards?startDate=2026-11-01&endDate=2026-12-01",
                     "/api/v1/analytics/trend?startDate=2026-11-01&endDate=2026-12-01&granularity=day",
                     "/api/v1/analytics/heatmap?startDate=2026-11-01&endDate=2026-12-01",
                     "/api/v1/analytics/rankings/categories?startDate=2026-11-01&endDate=2026-12-01",
                     "/api/v1/analytics/health?startDate=2026-11-01&endDate=2026-12-01",
                     "/api/v1/inventory/summary?groupBy=zone",
                     "/api/v1/books?page=1&pageSize=10", "/api/v1/copies?page=1&pageSize=10",
                     "/api/v1/readers?page=1&pageSize=10", "/api/v1/loans?loanStatus=active&page=1&pageSize=10"]
        main_cl = Client(srv.base)
        timings = []
        for u in endpoints:
            ts, sts = [], []
            for _ in range(15):
                r, ms = main_cl.get(u); ts.append(ms); sts.append(r.status_code)
            timings.append({"path": u, "statuses": sorted(set(sts)), **pct_stats(ts)})
        out["endpointTimingsWarm15"] = timings
        cards = main_cl.get("/api/v1/analytics/cards?metricIds=copy_total,on_loan_copy_count,open_loan_count,loan_out_count&startDate=2026-11-01&endDate=2026-12-01")[0].json()
        out["cardsNovSubset"] = cards
        trend_r = main_cl.get("/api/v1/analytics/trend?startDate=2026-11-01&endDate=2026-12-01&granularity=day")[0]
        trend = trend_r.json()
        out["trendNovTotals"] = trend.get("totals")
        day1 = trend["items"][0] if trend.get("items") else None
        if day1:
            from datetime import date, timedelta
            bs = day1.get("bucketStart") or day1.get("bucket")
            be = day1.get("bucketEnd") or (date.fromisoformat(str(bs)[:10]) + timedelta(days=1)).isoformat()
            d = main_cl.get(f"/api/v1/analytics/details/loan_out_count?startDate=2026-11-01&endDate=2026-12-01&bucket={bs}&bucketEnd={be}&page=1&pageSize=1")[0]
            out["trendBucketDrill"] = {"status": d.status_code, "total": d.json().get("total"),
                                        "expectedBucketLoanOut": day1.get("loanOutCount"), "bucket": bs, "bucketEnd": be}
        conn = sqlite3.connect(f"file:{db}?mode=ro", uri=True); conn.row_factory = sqlite3.Row
        out["sqlDirect"] = {
            "copy_total": conn.execute("SELECT COUNT(*) n FROM copy").fetchone()["n"],
            "on_loan_copy_count": conn.execute("SELECT COUNT(*) n FROM copy WHERE status='on_loan'").fetchone()["n"],
            "open_loan_count": conn.execute("SELECT COUNT(*) n FROM loan WHERE status='active'").fetchone()["n"],
            "loan_out_nov_from_loan": conn.execute("SELECT COUNT(*) n FROM loan WHERE loan_at>='2026-11-01T00:00:00+08:00' AND loan_at<'2026-12-01T00:00:00+08:00'").fetchone()["n"],
            "loan_out_nov_from_dailyAgg": conn.execute("SELECT COALESCE(SUM(loan_count),0) n FROM daily_loan_agg WHERE day>='2026-11-01' AND day<'2026-12-01'").fetchone()["n"],
            "activePerCopyViolations": conn.execute("SELECT COUNT(*) n FROM (SELECT copy_id FROM loan WHERE status='active' GROUP BY copy_id HAVING COUNT(*)>1)").fetchone()["n"],
        }
        queries = {
            "copy_total_count": "SELECT COUNT(*) FROM copy",
            "onloan_count": "SELECT COUNT(*) FROM copy WHERE status='on_loan'",
            "daily_agg_sum_nov": "SELECT COALESCE(SUM(loan_count),0) FROM daily_loan_agg WHERE day>='2026-11-01' AND day<'2026-12-01'",
        }
        qt = {}
        for name, q in queries.items():
            ts = []
            for _ in range(15):
                t0 = time.perf_counter(); conn.execute(q).fetchone(); ts.append((time.perf_counter() - t0) * 1000)
            qt[name] = {"sql": q, **pct_stats(ts)}
        out["sqlTimingsWarm15"] = qt
        # ledger probe timings (the pre-warmup bottleneck, direct SQL)
        probes = {
            "future_events_probe": "SELECT COUNT(*) FROM copy c CROSS JOIN copy_status_history h ON h.copy_id=c.copy_id AND h.business_at>c.status_updated_at",
            "status_mismatch_probe": "SELECT COUNT(*) FROM copy c WHERE c.status != COALESCE((SELECT h.to_status FROM copy_status_history h WHERE h.copy_id=c.copy_id AND h.business_at=c.status_updated_at ORDER BY h.event_id DESC LIMIT 1),'available')",
        }
        pt = {}
        for name, q in probes.items():
            ts = []
            for _ in range(3):
                t0 = time.perf_counter(); conn.execute(q).fetchone(); ts.append((time.perf_counter() - t0) * 1000)
            pt[name] = {"sql": q, "rawMs": [round(x, 1) for x in ts]}
        out["ledgerProbeSqlTimings"] = pt
        conn.close()
        # --- Combo matrix (review rework): window/no-window x dims/no-dims ---
        # Same-effective-caliber consistency is asserted only where the caliber
        # is identical: no-window == full-36m window for window metrics
        # (dataset starts 2023-12-01), heatmap total == loan_out_count for the
        # same filter, and open_loan_count == on_loan_copy_count (conservation
        # identity) for the same dimension filter. Point-in-time stock metrics
        # supplied with a window are FILTER_NOT_APPLICABLE by contract and are
        # not compared across that boundary.
        stock_ids = "copy_total,on_loan_copy_count,open_loan_count,overdue_open_loan_count,overdue_open_reader_count,reader_type_count"
        flow_ids = "loan_out_count,return_count,overdue_returned_count,returned_on_time_count,active_reader_count,loans_per_active_reader"
        dim_q = "zoneId=Z01&categoryId=C01&readerType=student"
        combo_defs = {
            "nowin_nodims": "",
            "nowin_alldims": "&" + dim_q,
            "win_nodims": "?startDate=2026-11-01&endDate=2026-12-01",
            "win_alldims": "?startDate=2026-11-01&endDate=2026-12-01&" + dim_q,
            "full36_alldims": "?startDate=2023-12-01&endDate=2026-12-01&" + dim_q,
        }
        def cards_map(qs, ids):
            if qs.startswith("?"):
                url = f"/api/v1/analytics/cards{qs}&metricIds={ids}"
            elif qs.startswith("&"):
                url = f"/api/v1/analytics/cards?{qs[1:]}&metricIds={ids}"
            else:
                url = f"/api/v1/analytics/cards?metricIds={ids}"
            r, ms = main_cl.get(url)
            body = r.json()
            if "items" not in body:
                raise RuntimeError(f"cards failed qs={qs!r} status={r.status_code} body={body}")
            return {i["metricId"]: i["value"] for i in body["items"]}, ms, r.status_code
        matrix = {}
        for cname, qs in combo_defs.items():
            entry = {}
            for label, ids in (("stock", stock_ids), ("flow", flow_ids)):
                ts, vals, st = [], None, None
                for _ in range(5):
                    vals, ms, st = cards_map(qs, ids); ts.append(ms)
                entry[label] = {"status": st, "values": vals, **pct_stats(ts)}
            # heatmap: windowed variants carry the window; no-window variants do not
            hqs = qs if qs.startswith("?") else (("?" + qs[1:]) if qs.startswith("&") else "")
            ts, htot, hcells, st = [], None, None, None
            for _ in range(5):
                r, ms = main_cl.get(f"/api/v1/analytics/heatmap{hqs}")
                body = r.json(); htot, hcells, st = body.get("total"), len(body.get("items", [])), r.status_code
                ts.append(ms)
            entry["heatmap"] = {"status": st, "total": htot, "cells": hcells, **pct_stats(ts)}
            ts, tots, st = [], None, None
            for _ in range(5):
                tqs = qs if qs.startswith("?") else (("?" + qs[1:]) if qs.startswith("&") else "")
                r, ms = main_cl.get(f"/api/v1/analytics/trend{tqs}&granularity=day" if tqs else "/api/v1/analytics/trend?granularity=day")
                tots, st = r.json().get("totals"), r.status_code; ts.append(ms)
            entry["trendDay"] = {"status": st, "totals": tots, **pct_stats(ts)}
            matrix[cname] = entry
        consistency = {
            "openEqOnLoan_alldims": matrix["nowin_alldims"]["stock"]["values"]["open_loan_count"] == matrix["nowin_alldims"]["stock"]["values"]["on_loan_copy_count"],
            "openEqOnLoan_nodims": matrix["nowin_nodims"]["stock"]["values"]["open_loan_count"] == matrix["nowin_nodims"]["stock"]["values"]["on_loan_copy_count"],
            "activeReader_nowinEqFull36_alldims": matrix["nowin_alldims"]["flow"]["values"]["active_reader_count"] == matrix["full36_alldims"]["flow"]["values"]["active_reader_count"],
            "loanOut_nowinEqFull36_alldims": matrix["nowin_alldims"]["flow"]["values"]["loan_out_count"] == matrix["full36_alldims"]["flow"]["values"]["loan_out_count"],
            "heatmapEqLoanOut_nowin_alldims": matrix["nowin_alldims"]["heatmap"]["total"] == matrix["nowin_alldims"]["flow"]["values"]["loan_out_count"],
            "heatmapEqLoanOut_win_alldims": matrix["win_alldims"]["heatmap"]["total"] == matrix["win_alldims"]["flow"]["values"]["loan_out_count"],
            "trendEqLoanOut_nowin_alldims": matrix["nowin_alldims"]["trendDay"]["totals"]["loanOutCount"] == matrix["nowin_alldims"]["flow"]["values"]["loan_out_count"],
        }
        matrix["_consistencySameCaliber"] = consistency
        out["comboMatrix"] = matrix
    finally:
        out["serverExit"] = srv.stop()
    return out


def old_db_probes(work: Path, stage: Path, base_port: int):
    out = {}
    for name, content, port in [("corrupt", b"this is not a sqlite database - legacy corrupt sample\n", base_port),
                                 ("empty", b"", base_port + 1)]:
        db = work / f"old-{name}.db"
        db.write_bytes(content)
        before_hash, before_len = sha256_file(db), len(content)
        srv = Server(db, stage, port, f"old-{name}", work)
        res = {"sha256Before": before_hash, "bytesBefore": before_len, "startupMs": srv.startup_ms}
        try:
            cl = Client(srv.base)
            r, ms = cl.get("/api/v1/meta/dataset")
            res["metaDataset"] = {"status": r.status_code, "body": r.json(), "ms": ms}
        finally:
            res["serverExit"] = srv.stop()
        res["sha256After"] = sha256_file(db)
        res["bytesAfter"] = db.stat().st_size
        res["preservedByteIdentical"] = res["sha256After"] == before_hash
        out[name] = res
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--formal-src", default="")
    ap.add_argument("--work-dir", default="")
    ap.add_argument("--out", default="")
    ap.add_argument("--fixture-port", type=int, default=18931)
    ap.add_argument("--formal-port", type=int, default=18932)
    ap.add_argument("--skip-old-db", action="store_true")
    args = ap.parse_args()

    work = Path(args.work_dir) if args.work_dir else Path(os.environ.get("TEMP", ".")) / "smart-library-os-v2-verify"
    work.mkdir(parents=True, exist_ok=True)
    stage = build_stage(work)
    out = {
        "schema": "smart-library-os-v2/runtime/verify-integration-results/v1",
        "root": str(ROOT),
        "python": sys.version.split()[0],
        "platform": platform.platform(),
        "stage": str(stage),
    }
    print("[1/3] fixture lending replay")
    out["fixture"] = fixture_replay(work, stage, args.fixture_port)
    if args.formal_src:
        print("[2/3] formal-scale performance + reconciliation")
        out["formal"] = formal_section(work, stage, args.formal_port, Path(args.formal_src))
    else:
        out["formal"] = {"skipped": "no --formal-src given"}
    if not args.skip_old_db:
        print("[3/3] legacy/abnormal DB probes")
        out["oldDb"] = old_db_probes(work, stage, args.formal_port + 10)
    dest = Path(args.out) if args.out else work / "integration-results.json"
    dest.write_text(json.dumps(out, ensure_ascii=False, indent=2), encoding="utf-8")
    print("WROTE", dest)


if __name__ == "__main__":
    main()
