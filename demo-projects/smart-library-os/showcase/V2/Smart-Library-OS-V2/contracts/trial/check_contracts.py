"""Static and model checks for the trial contracts (openapi.yaml and metrics.yaml).

Run:  python contracts/trial/check_contracts.py [--evidence-ref <git-ref>]

What it checks
  1. Structure: YAML parses, every $ref resolves, every path parameter is declared,
     every write operation requires Idempotency-Key, MetricId enum equals the metric catalog.
  2. Filter model: every metric declares applicability for all filter dimensions; ratio metrics
     equal the AND of numerator and denominator; drillable metrics have the details family.
     Every analytics endpoint declares the global filters, the details endpoint declares the
     drill filters, composite endpoints declare metricIds, and the response schemas expose the
     fields the contract relies on (item status, errorCode, notApplicableFilters, totals, drill).
  3. Model execution on the control dataset (metrics.yaml#controlDataset): every entry of
     controlExpectedByQuery is executed against a reference model of the contract and compared.
  4. Same-WHERE sweep (RC-9): 144 filter combinations; cards, trend, heatmap, ranking,
     inventory and details must agree for the same filters.

Limits: step 3 and 4 validate the contract semantics on the fixture with a reference model in
this file. They do not prove that an implementation behaves the same; implementation evidence
is listed in docs/trial/traceability.csv.
"""
import argparse
import datetime as dt
import itertools
import json
import pathlib
import re
import subprocess
import sys
from decimal import ROUND_HALF_UP, Decimal

import yaml

HERE = pathlib.Path(__file__).resolve().parent
REPO = HERE.parent.parent
OA_PATH = HERE / "openapi.yaml"
MT_PATH = HERE / "metrics.yaml"
WRITE_METHODS = ("post", "put", "patch", "delete")
HTTP_METHODS = ("get",) + WRITE_METHODS
SNAPSHOT = dt.date(2026, 11, 30)
DEFAULT_END = dt.date(2026, 12, 1)
MAX_END = dt.date(2026, 12, 1)
GLOBAL_PARAMS = ["startDate", "endDate", "zoneId", "categoryId", "readerType"]
DRILL_PARAMS = ["bucket", "bucketEnd", "weekday", "status"]
FILTER_DIMS = ["window", "zoneId", "categoryId", "readerType", "bucket", "weekday", "status"]
API_TO_DIM = {"startDate": "window", "endDate": "window", "zoneId": "zoneId", "categoryId": "categoryId",
              "readerType": "readerType", "bucket": "bucket", "bucketEnd": "bucket",
              "weekday": "weekday", "status": "status"}
FAMILY_PATH = {"cards": "/analytics/cards", "health": "/analytics/health", "trend": "/analytics/trend",
               "heatmap": "/analytics/heatmap", "ranking": "/analytics/rankings/categories",
               "inventory": "/inventory/summary", "details": "/analytics/details/{metricId}"}
ANALYTICS_PATHS = {"/analytics/cards", "/analytics/trend", "/analytics/heatmap",
                   "/analytics/rankings/categories", "/analytics/health", "/analytics/details/{metricId}",
                   "/inventory/summary"}

errors = []
warnings = []
counts = {"structure": 0, "filterModel": 0, "controlQueries": 0, "sweepCombinations": 0, "sweepAssertions": 0}


def fail(msg):
    errors.append(msg)


class ApiError(Exception):
    def __init__(self, status, code, details=None):
        super().__init__(code)
        self.status = status
        self.code = code
        self.details = details


def load(path):
    with path.open(encoding="utf-8") as fh:
        return yaml.safe_load(fh)


oa = load(OA_PATH)
mt = load(MT_PATH)

# ---------------------------------------------------------------- 1. structure


def resolve_ref(ref):
    node = oa
    for part in ref.lstrip("#/").split("/"):
        if not isinstance(node, dict) or part not in node:
            return None
        node = node[part]
    return node


def walk_refs(node, where):
    if isinstance(node, dict):
        ref = node.get("$ref")
        if isinstance(ref, str) and ref.startswith("#/"):
            counts["structure"] += 1
            if resolve_ref(ref) is None:
                fail(f"unresolved $ref {ref} at {where}")
        for key, value in node.items():
            walk_refs(value, f"{where}/{key}")
    elif isinstance(node, list):
        for i, value in enumerate(node):
            walk_refs(value, f"{where}[{i}]")


def resolved_params(op):
    out = []
    for prm in op.get("parameters", []):
        if "$ref" in prm:
            prm = resolve_ref(prm["$ref"])
        out.append(prm)
    return out


walk_refs(oa, "#")
for path, item in oa["paths"].items():
    path_params = set(re.findall(r"\{(\w+)\}", path))
    for method, op in item.items():
        if method not in HTTP_METHODS:
            continue
        counts["structure"] += 1
        if "responses" not in op:
            fail(f"{method} {path} has no responses")
        params = resolved_params(op)
        declared = {p["name"] for p in params if p.get("in") == "path"}
        for name in path_params - declared:
            fail(f"{method} {path} path parameter {name} not declared")
        if method in WRITE_METHODS and "Idempotency-Key" not in {p.get("name") for p in params}:
            fail(f"{method} {path} is a write without Idempotency-Key")

catalog = mt["metrics"]
catalog_ids = [m["id"] for m in catalog]
by_id = {m["id"]: m for m in catalog}
enum_ids = oa["components"]["schemas"]["MetricId"]["enum"]
if len(catalog_ids) != len(set(catalog_ids)):
    fail("duplicate metric id in metrics.yaml")
if sorted(enum_ids) != sorted(catalog_ids):
    fail("MetricId enum differs from metrics.yaml: "
         f"only_enum={sorted(set(enum_ids) - set(catalog_ids))} "
         f"only_catalog={sorted(set(catalog_ids) - set(enum_ids))}")

codes = {str(k): v for k, v in oa["components"]["schemas"]["Error"].get("x-error-codes", {}).items()}
for needed in ("FILTER_NOT_APPLICABLE", "METRIC_NOT_DRILLABLE", "SNAPSHOT_RANGE_EXCEEDED"):
    counts["structure"] += 1
    if needed not in codes.get("422", []):
        fail(f"Error x-error-codes 422 lacks {needed}")
if "FILTER_NOT_APPLICABLE" not in codes.get("item-level-200", []):
    fail("Error x-error-codes item-level-200 lacks FILTER_NOT_APPLICABLE")

# ---------------------------------------------------------------- 2. filter model

fm = mt["filterModel"]
if fm["global"]["names"] != GLOBAL_PARAMS:
    fail(f"filterModel.global.names {fm['global']['names']} != {GLOBAL_PARAMS}")
if fm["drill"]["names"] != DRILL_PARAMS:
    fail(f"filterModel.drill.names {fm['drill']['names']} != {DRILL_PARAMS}")
root_fm = oa.get("x-filter-model", {})
if root_fm.get("global") != GLOBAL_PARAMS or root_fm.get("drill") != DRILL_PARAMS:
    fail("openapi x-filter-model global/drill differ from metrics.yaml filterModel")

for m in catalog:
    counts["filterModel"] += 1
    f = m.get("filters", {})
    if sorted(f.keys()) != sorted(FILTER_DIMS):
        fail(f"{m['id']}: filters must declare exactly {FILTER_DIMS}")
        continue
    if (f["bucket"] or f["weekday"]) and not f["window"]:
        fail(f"{m['id']}: bucket/weekday require window applicability")
    if m.get("class") == "ratio":
        num, den = by_id[m["derivedFrom"]["numerator"]], by_id[m["derivedFrom"]["denominator"]]
        for dim in FILTER_DIMS:
            if f[dim] != (num["filters"][dim] and den["filters"][dim]):
                fail(f"{m['id']}: ratio filter {dim} != AND of numerator and denominator")
        if m.get("drillable"):
            fail(f"{m['id']}: ratio metrics must not be drillable")
    if bool(m.get("drillable")) != ("details" in m.get("families", [])):
        fail(f"{m['id']}: drillable must match the presence of the details family")
    for fam in m.get("families", []):
        counts["filterModel"] += 1
        if fam not in FAMILY_PATH:
            fail(f"{m['id']}: unknown family {fam}")
        elif FAMILY_PATH[fam] not in oa["paths"]:
            fail(f"{m['id']}: family {fam} endpoint {FAMILY_PATH[fam]} missing from openapi")

for path in ANALYTICS_PATHS:
    if path not in oa["paths"]:
        fail(f"analytics path missing from openapi: {path}")
        continue
    op = oa["paths"][path]["get"]
    names = {p["name"] for p in resolved_params(op)}
    counts["filterModel"] += 1
    for name in GLOBAL_PARAMS:
        if name not in names:
            fail(f"{path} does not declare global filter {name}")
    if path == "/analytics/details/{metricId}":
        for name in DRILL_PARAMS:
            if name not in names:
                fail(f"details does not declare drill parameter {name}")
    elif any(name in names for name in DRILL_PARAMS):
        fail(f"{path} declares drill parameters, which are only allowed on details")
    if path in ("/analytics/cards", "/analytics/health") and "metricIds" not in names:
        fail(f"{path} must declare metricIds for sectioned calls")
    resp = op["responses"].get("422", {})
    if resp.get("$ref") != "#/components/responses/FilterNotApplicable":
        fail(f"{path} 422 response must reference FilterNotApplicable")

for section in mt.get("dashboardSections", []):
    counts["filterModel"] += 1
    for mid in section.get("metricIds", []):
        if mid not in by_id:
            fail(f"dashboard section {section['id']} references unknown metric {mid}")
    for ep in section.get("endpoints", []):
        base = ep.split("(")[0]
        if base not in oa["paths"] and base not in ("/inventory/summary",):
            fail(f"dashboard section {section['id']} references missing endpoint {base}")
    if set(section.get("filters", {})) != set(GLOBAL_PARAMS):
        fail(f"dashboard section {section['id']} must declare all global filters explicitly")

card_schema = oa["components"]["schemas"]["MetricCard"]
for key in ("status", "errorCode", "notApplicableFilters", "appliedFilters", "total"):
    counts["filterModel"] += 1
    if key not in card_schema["required"]:
        fail(f"MetricCard must require {key}")
if "totals" not in oa["components"]["schemas"]["TrendResponse"]["required"]:
    fail("TrendResponse must require totals")
if "drill" not in oa["components"]["schemas"]["DetailPage"]["required"]:
    fail("DetailPage must require drill")

# ---------------------------------------------------------------- 3. fixture and reference model

cd = mt["controlDataset"]
copies = {c["copyId"]: c for c in cd["copies"]}
readers = {r["readerId"]: r for r in cd["readers"]}
books = {b["bookId"]: b for b in cd["books"]}
zone_ids = [z["zoneId"] for z in cd["zones"]]
category_ids = [c["categoryId"] for c in cd["categories"]]
status_domain = ["available", "on_loan", "lost", "damaged", "withdrawn"]


def day(ts):
    return dt.datetime.fromisoformat(ts).date()


LOANS = []
for ln in cd["loans"]:
    c = copies[ln["copyId"]]
    LOANS.append({
        "id": ln["loanId"], "reader": ln["readerId"], "rtype": readers[ln["readerId"]]["readerType"],
        "copy": ln["copyId"], "zone": c["zoneId"], "cat": books[c["bookId"]]["categoryId"],
        "loanAt": ln["loanAt"], "loanDay": day(ln["loanAt"]), "due": dt.date.fromisoformat(ln["dueDate"]),
        "retAt": ln["returnedAt"], "retDay": day(ln["returnedAt"]) if ln["returnedAt"] else None,
        "status": ln["status"],
    })
COPY_ROWS = []
for c in cd["copies"]:
    COPY_ROWS.append({"id": c["copyId"], "zone": c["zoneId"], "cat": books[c["bookId"]]["categoryId"],
                      "bookId": c["bookId"], "status": c["status"]})
READER_ROWS = [{"id": r["readerId"], "rtype": r["readerType"]} for r in cd["readers"]]

# declared copy status must equal the status derived from active loans (RC-4 on the fixture)
for cr in COPY_ROWS:
    active = [l for l in LOANS if l["copy"] == cr["id"] and l["status"] == "active"]
    derived = "on_loan" if active else "available"
    if derived != cr["status"]:
        fail(f"fixture copy {cr['id']} declared {cr['status']} but loans imply {derived}")
    if len(active) > 1:
        fail(f"fixture copy {cr['id']} has {len(active)} active loans (RC-4)")


def bounds(p):
    start = p.get("startDate")
    end = p.get("endDate") or DEFAULT_END
    b, be = p.get("bucket"), p.get("bucketEnd")
    if b:
        start = max(start, b) if start else b
    if be:
        end = min(end, be)
    return start, end


def in_bounds(d, p):
    start, end = bounds(p)
    return (start is None or d >= start) and d < end


def weekday_ok(d, p):
    return p.get("weekday") is None or d.isoweekday() == p["weekday"]


def loan_ok(l, p):
    return ((p.get("zoneId") is None or l["zone"] == p["zoneId"])
            and (p.get("categoryId") is None or l["cat"] == p["categoryId"])
            and (p.get("readerType") is None or l["rtype"] == p["readerType"]))


def copy_ok(c, p):
    return ((p.get("zoneId") is None or c["zone"] == p["zoneId"])
            and (p.get("categoryId") is None or c["cat"] == p["categoryId"])
            and (p.get("status") is None or c["status"] == p["status"]))


def rows_for(metric_id, p):
    """Reference WHERE builder. Every family calls this with the same params."""
    if metric_id in ("copy_total", "copy_status_count"):
        return [{"id": c["id"], "copyId": c["id"], "bookId": c["bookId"], "zoneId": c["zone"],
                 "categoryId": c["cat"], "status": c["status"]}
                for c in COPY_ROWS if copy_ok(c, p)]
    if metric_id == "on_loan_copy_count":
        out = []
        for c in COPY_ROWS:
            if c["status"] != "on_loan" or not copy_ok(c, p):
                continue
            active = [l for l in LOANS if l["copy"] == c["id"] and l["status"] == "active"]
            if p.get("readerType") is None or any(l["rtype"] == p["readerType"] for l in active):
                out.append({"id": c["id"], "copyId": c["id"]})
        return out
    if metric_id == "open_loan_count":
        return [{"id": l["id"], "loanId": l["id"]} for l in LOANS
                if l["status"] == "active" and loan_ok(l, p)]
    if metric_id in ("loan_out_count", "active_reader_count", "category_loan_count"):
        out = [l for l in LOANS if loan_ok(l, p) and in_bounds(l["loanDay"], p) and weekday_ok(l["loanDay"], p)]
        return out
    if metric_id in ("return_count", "returned_on_time_count", "overdue_returned_count"):
        out = [l for l in LOANS if l["retDay"] and loan_ok(l, p) and in_bounds(l["retDay"], p)
               and weekday_ok(l["retDay"], p)]
        if metric_id == "returned_on_time_count":
            out = [l for l in out if l["retDay"] <= l["due"]]
        if metric_id == "overdue_returned_count":
            out = [l for l in out if l["retDay"] > l["due"]]
        return out
    if metric_id in ("overdue_open_loan_count", "overdue_open_reader_count"):
        out = [l for l in LOANS if l["status"] == "active" and l["due"] < SNAPSHOT and loan_ok(l, p)]
        return out
    if metric_id == "reader_type_count":
        return [r for r in READER_ROWS if p.get("readerType") is None or r["rtype"] == p["readerType"]]
    if metric_id in ("damaged_event_count", "lost_event_count"):
        return []
    raise KeyError(metric_id)


def detail_rows(metric_id, p):
    rows = rows_for(metric_id, p)
    if metric_id in ("loan_out_count", "open_loan_count"):
        loans = sorted(sorted(rows, key=lambda l: l["id"]), key=lambda l: l["loanAt"], reverse=True)
        return [{"id": l["id"], "loanId": l["id"], "loanAt": l["loanAt"], "copyId": l["copy"],
                 "readerId": l["reader"], "zoneId": l["zone"], "categoryId": l["cat"]} for l in loans]
    if metric_id in ("return_count", "returned_on_time_count", "overdue_returned_count"):
        loans = sorted(rows, key=lambda l: l["id"])
        loans = sorted(loans, key=lambda l: l["retAt"], reverse=True)
        return [{"id": l["id"], "loanId": l["id"], "returnedAt": l["retAt"], "dueDate": l["due"].isoformat(),
                 "copyId": l["copy"], "readerId": l["reader"]} for l in loans]
    if metric_id == "overdue_open_loan_count":
        loans = sorted(rows, key=lambda l: l["id"])
        loans = sorted(loans, key=lambda l: (SNAPSHOT - l["due"]).days, reverse=True)
        return [{"id": l["id"], "loanId": l["id"], "dueDate": l["due"].isoformat(),
                 "overdueDays": (SNAPSHOT - l["due"]).days, "copyId": l["copy"], "readerId": l["reader"]}
                for l in loans]
    if metric_id in ("overdue_open_reader_count", "active_reader_count"):
        src = {l["reader"]: readers[l["reader"]]["readerType"] for l in rows}
        return [{"id": rid, "readerId": rid, "readerType": rt} for rid, rt in sorted(src.items())]
    if metric_id == "reader_type_count":
        return [{"id": r["id"], "readerId": r["id"], "readerType": r["rtype"]} for r in sorted(rows, key=lambda r: r["id"])]
    if metric_id in ("copy_total", "copy_status_count", "on_loan_copy_count"):
        return [dict(r) for r in sorted(rows, key=lambda r: r["id"])]
    return []


def count_of(metric_id, p):
    rows = rows_for(metric_id, p)
    if metric_id in ("overdue_open_reader_count", "active_reader_count"):
        return len({l["reader"] for l in rows})
    return len(rows)


def ratio_value(metric_id, p):
    m = by_id[metric_id]
    num = count_of(m["derivedFrom"]["numerator"], p)
    den = count_of(m["derivedFrom"]["denominator"], p)
    if den == 0:
        return None, num, den
    value = float((Decimal(num) / Decimal(den)).quantize(Decimal("0.0001"), rounding=ROUND_HALF_UP))
    return value, num, den


def supplied(p, names):
    return [n for n in names if p.get(n) is not None]


def not_applicable(metric_id, p):
    m = by_id[metric_id]
    return [n for n in supplied(p, list(API_TO_DIM)) if not m["filters"][API_TO_DIM[n]]]


def check_range(p):
    if p.get("endDate") and p["endDate"] > MAX_END:
        raise ApiError(422, "SNAPSHOT_RANGE_EXCEEDED", {"endDate": p["endDate"].isoformat()})


def normalise(params):
    out = {}
    for key, value in (params or {}).items():
        if value is None:
            continue
        if key in ("startDate", "endDate", "bucket", "bucketEnd") and isinstance(value, (dt.date,)):
            value = value.isoformat()
        if key in ("startDate", "endDate", "bucket", "bucketEnd"):
            value = dt.date.fromisoformat(str(value))
        out[key] = value
    return out


def build_item(mid, p):
    m = by_id[mid]
    na = not_applicable(mid, p)
    applied = [n for n in supplied(p, GLOBAL_PARAMS) if n not in na]
    if na:
        return {"metricId": mid, "status": "FILTER_NOT_APPLICABLE", "errorCode": "FILTER_NOT_APPLICABLE",
                "value": None, "numerator": None, "denominator": None, "total": None,
                "appliedFilters": applied, "notApplicableFilters": na}
    if m["class"] == "ratio":
        value, num, den = ratio_value(mid, p)
        return {"metricId": mid, "status": "OK", "errorCode": None, "value": value,
                "numerator": num, "denominator": den, "total": None,
                "appliedFilters": applied, "notApplicableFilters": []}
    n = count_of(mid, p)
    return {"metricId": mid, "status": "OK", "errorCode": None, "value": float(n),
            "numerator": None, "denominator": None, "total": n,
            "appliedFilters": applied, "notApplicableFilters": []}


def cards(params, metric_ids=None):
    p = normalise(params)
    check_range(p)
    fam = [m["id"] for m in catalog if "cards" in m["families"]]
    items = []
    for mid in metric_ids or fam:
        if mid not in fam:
            raise ApiError(422, "VALIDATION_ERROR", {"metricId": mid})
        items.append(build_item(mid, p))
    return {"items": items}


def health(params, metric_ids=None):
    p = normalise(params)
    check_range(p)
    fam = [m["id"] for m in catalog if m.get("class") == "ratio" and "health" in m["families"]]
    items = []
    for mid in metric_ids or fam:
        if mid not in fam:
            raise ApiError(422, "VALIDATION_ERROR", {"metricId": mid})
        items.append(build_item(mid, p))
    return {"items": items}


def trend(params):
    p = normalise(params)
    check_range(p)
    na = [n for n in supplied(p, GLOBAL_PARAMS) if not by_id["loan_out_count"]["filters"][API_TO_DIM[n]]]
    if na:
        raise ApiError(422, "FILTER_NOT_APPLICABLE", {"parameter": na[0]})
    granularity = params.get("granularity", "month")
    start = p.get("startDate") or min(l["loanDay"] for l in LOANS)
    end = p.get("endDate") or DEFAULT_END
    buckets = []
    cur = start
    while cur < end:
        if granularity == "day":
            nxt = cur + dt.timedelta(days=1)
        else:
            nxt = dt.date(cur.year + (cur.month // 12), cur.month % 12 + 1, 1)
        bend = min(nxt, end)
        sub = dict(p, startDate=cur, endDate=bend)
        buckets.append({"bucketStart": cur.isoformat(),
                        "loanOutCount": count_of("loan_out_count", sub),
                        "returnCount": count_of("return_count", sub)})
        cur = bend
    totals = {"loanOutCount": sum(b["loanOutCount"] for b in buckets),
              "returnCount": sum(b["returnCount"] for b in buckets)}
    return {"totals": totals, "items": buckets}


def heatmap(params):
    p = normalise(params)
    check_range(p)
    na = [n for n in supplied(p, GLOBAL_PARAMS) if not by_id["loan_out_count"]["filters"][API_TO_DIM[n]]]
    if na:
        raise ApiError(422, "FILTER_NOT_APPLICABLE", {"parameter": na[0]})
    cells = {}
    for l in rows_for("loan_out_count", p):
        key = f"{l['zone']}-{l['loanDay'].isoweekday()}"
        cells[key] = cells.get(key, 0) + 1
    return {"cells": cells, "total": sum(cells.values())}


def ranking(params):
    p = normalise(params)
    check_range(p)
    na = [n for n in supplied(p, GLOBAL_PARAMS) if not by_id["category_loan_count"]["filters"][API_TO_DIM[n]]]
    if na:
        raise ApiError(422, "FILTER_NOT_APPLICABLE", {"parameter": na[0]})
    counts_by_cat = {}
    for l in rows_for("category_loan_count", p):
        counts_by_cat[l["cat"]] = counts_by_cat.get(l["cat"], 0) + 1
    rows = sorted(counts_by_cat.items(), key=lambda kv: (-kv[1], kv[0]))
    top = int(params.get("topN", 10))
    return {"rows": rows[:top], "total": sum(counts_by_cat.values())}


def inventory(params):
    p = normalise(params)
    check_range(p)
    na = [n for n in supplied(p, GLOBAL_PARAMS) if not by_id["copy_status_count"]["filters"][API_TO_DIM[n]]]
    if na:
        raise ApiError(422, "FILTER_NOT_APPLICABLE", {"parameter": na[0]})
    group_by = params.get("groupBy", "none")
    copies_f = [c for c in COPY_ROWS if copy_ok(c, p)]
    groups = {}
    if group_by == "none":
        domains = {"all": None}
    elif group_by == "zone":
        domains = {z: z for z in zone_ids}
    elif group_by == "category":
        domains = {c: c for c in category_ids}
    elif group_by == "status":
        domains = {s: s for s in status_domain}
    else:
        raise ApiError(422, "VALIDATION_ERROR", {"groupBy": group_by})
    for key in domains:
        members = [c for c in copies_f if group_by == "none"
                   or (group_by == "zone" and c["zone"] == key)
                   or (group_by == "category" and c["cat"] == key)
                   or (group_by == "status" and c["status"] == key)]
        sc = {s: 0 for s in status_domain}
        for c in members:
            sc[c["status"]] += 1
        groups[key] = {"copyTotal": len(members), "statusCounts": sc}
    on_loan = len([c for c in copies_f if c["status"] == "on_loan"])
    open_loans = len([l for l in LOANS if l["status"] == "active" and loan_ok(l, p)])
    sum_status = sum(1 for c in copies_f if c["status"] in status_domain)
    total = len(copies_f)
    return {"groups": groups,
            "conservation": {"copyTotal": total, "sumOfStatuses": sum_status, "openLoanCount": open_loans,
                             "onLoanCopyCount": on_loan,
                             "balanced": total == sum_status and on_loan == open_loans}}


def details(metric_id, params):
    p = normalise(params)
    m = by_id.get(metric_id)
    if m is None:
        raise ApiError(422, "VALIDATION_ERROR", {"metricId": metric_id})
    check_range(p)
    if not m.get("drillable"):
        raise ApiError(422, "METRIC_NOT_DRILLABLE", {"metricId": metric_id})
    na = not_applicable(metric_id, p)
    if na:
        raise ApiError(422, "FILTER_NOT_APPLICABLE", {"parameter": na[0], "metricId": metric_id})
    rows = detail_rows(metric_id, p)
    page = int(params.get("page", 1))
    size = int(params.get("pageSize", 50))
    if size > 200:
        raise ApiError(422, "VALIDATION_ERROR", {"field": "pageSize", "max": 200})
    return {"total": len(rows), "ids": [r["id"] for r in rows[(page - 1) * size: page * size]]}


def dispatch(endpoint, params, metric_id=None):
    if endpoint == "cards":
        return cards(params, params.get("metricIds").split(",") if params.get("metricIds") else None)
    if endpoint == "health":
        return health(params, params.get("metricIds").split(",") if params.get("metricIds") else None)
    if endpoint == "trend":
        return trend(params)
    if endpoint == "heatmap":
        return heatmap(params)
    if endpoint == "ranking":
        return ranking(params)
    if endpoint == "inventory":
        return inventory(params)
    if endpoint == "details":
        return details(metric_id, params)
    raise KeyError(endpoint)


def match_expect(result, exp, label):
    if "items" in exp:
        for mid, want in exp["items"].items():
            got = next((i for i in result.get("items", []) if i["metricId"] == mid), None)
            if got is None:
                fail(f"{label}: no item {mid}")
                continue
            for key, value in want.items():
                actual = got.get(key)
                if key in ("value",) and value is not None and actual is not None:
                    ok = abs(actual - float(value)) < 1e-9
                elif key == "notApplicableFilters":
                    ok = sorted(actual or []) == sorted(value)
                else:
                    ok = actual == value
                if not ok:
                    fail(f"{label}: {mid}.{key} got {actual!r}, expected {value!r}")
    if "totals" in exp:
        for k, v in exp["totals"].items():
            if result["totals"].get(k) != v:
                fail(f"{label}: totals.{k} got {result['totals'].get(k)}, expected {v}")
    if "buckets" in exp:
        got = result["items"]
        if len(got) != len(exp["buckets"]):
            fail(f"{label}: bucket count {len(got)} != {len(exp['buckets'])}")
        for g, w in zip(got, exp["buckets"]):
            for k, v in w.items():
                if g.get(k) != v:
                    fail(f"{label}: bucket {w['bucketStart']}.{k} got {g.get(k)}, expected {v}")
    if "cells" in exp and result.get("cells") != exp["cells"]:
        fail(f"{label}: cells {result.get('cells')} != {exp['cells']}")
    if "total" in exp and result.get("total") != exp["total"]:
        fail(f"{label}: total {result.get('total')} != {exp['total']}")
    if "rows" in exp:
        got_rows = [[c, n] for c, n in result.get("rows", [])]
        if got_rows != exp["rows"]:
            fail(f"{label}: rows {got_rows} != {exp['rows']}")
    if "groups" in exp:
        for key, want in exp["groups"].items():
            got = result["groups"].get(key)
            if got is None:
                fail(f"{label}: missing group {key}")
                continue
            if "copyTotal" in want and got["copyTotal"] != want["copyTotal"]:
                fail(f"{label}: group {key}.copyTotal {got['copyTotal']} != {want['copyTotal']}")
            for s, n in want.get("statusCounts", {}).items():
                if got["statusCounts"][s] != n:
                    fail(f"{label}: group {key}.statusCounts.{s} {got['statusCounts'][s]} != {n}")
    if "firstIds" in exp and result.get("ids", [])[:len(exp["firstIds"])] != exp["firstIds"]:
        fail(f"{label}: ids {result.get('ids')} do not start with {exp['firstIds']}")
    if "total" in exp and "ids" in result and result["total"] != exp["total"]:
        fail(f"{label}: total {result['total']} != {exp['total']}")


for q in mt["controlExpectedByQuery"]:
    counts["controlQueries"] += 1
    name = q["name"]
    params = dict(q.get("params") or {})
    exp = q["expect"]
    try:
        result = dispatch(q["endpoint"], params, q.get("metricId"))
    except ApiError as err:
        if "httpStatus" in exp:
            if err.status != exp["httpStatus"] or err.code != exp["errorCode"]:
                fail(f"{name}: got {err.status} {err.code}, expected {exp['httpStatus']} {exp['errorCode']}")
        else:
            fail(f"{name}: unexpected error {err.status} {err.code}")
        continue
    if "httpStatus" in exp:
        fail(f"{name}: expected HTTP {exp['httpStatus']} but request succeeded")
        continue
    match_expect(result, exp, name)

# ---------------------------------------------------------------- 4. same-WHERE sweep (RC-9)

WINDOWS = [(None, None), ("2026-11-01", "2026-12-01"), ("2026-11-02", "2026-12-01")]
for zone, cat, rtype, (ws, we) in itertools.product(
        [None] + zone_ids, [None] + category_ids, [None] + ["student", "staff", "public"], WINDOWS):
    counts["sweepCombinations"] += 1
    base = {"zoneId": zone, "categoryId": cat, "readerType": rtype}
    stock = {k: v for k, v in base.items() if v is not None}
    flow = dict(stock)
    if ws:
        flow["startDate"] = ws
    if we:
        flow["endDate"] = we
    tag = f"sweep zone={zone} cat={cat} rtype={rtype} window={ws}..{we}"
    loan_card = cards(flow, ["loan_out_count"])["items"][0]["value"]
    checks = [
        ("trend.totals.loanOutCount", trend(flow)["totals"]["loanOutCount"]),
        ("heatmap.total", heatmap(flow)["total"]),
        ("ranking.total", ranking(dict(flow, topN=50))["total"]),
        ("details(loan_out).total", details("loan_out_count", flow)["total"]),
    ]
    for label, value in checks:
        counts["sweepAssertions"] += 1
        if float(value) != loan_card:
            fail(f"{tag}: {label}={value} != cards loan_out_count={loan_card}")
    active_card = cards(flow, ["active_reader_count"])["items"][0]["value"]
    counts["sweepAssertions"] += 1
    if details("active_reader_count", flow)["total"] != active_card:
        fail(f"{tag}: details active_reader_count != cards")
    rank_sum = sum(n for _, n in ranking(dict(flow, topN=50))["rows"])
    counts["sweepAssertions"] += 1
    if rank_sum != loan_card:
        fail(f"{tag}: ranking rows sum {rank_sum} != loan_out {loan_card}")
    if rtype is None:
        counts["sweepAssertions"] += 1
        copy_card = cards(stock, ["copy_total"])["items"][0]["value"]
        if details("copy_total", stock)["total"] != copy_card:
            fail(f"{tag}: details copy_total != cards copy_total")
        if inventory(stock)["groups"]["all"]["copyTotal"] != copy_card:
            fail(f"{tag}: inventory copyTotal != cards copy_total")
    counts["sweepAssertions"] += 1
    with_reader = dict(stock)
    if rtype:
        with_reader["readerType"] = rtype
    on_loan_card = cards(with_reader, ["on_loan_copy_count"])["items"][0]["value"]
    if details("on_loan_copy_count", with_reader)["total"] != on_loan_card:
        fail(f"{tag}: details on_loan_copy_count != cards")
    counts["sweepAssertions"] += 1
    if ws is None and rtype is None and len(set(
            [trend(flow)["totals"]["loanOutCount"], loan_card])) != 1:
        fail(f"{tag}: trend and card disagree without window")

# ---------------------------------------------------------------- 5. evidence reference (optional)

parser = argparse.ArgumentParser()
parser.add_argument("--evidence-ref", default=None,
                    help="git ref whose tree is used to check traceability evidence paths (default: working tree)")
args = parser.parse_args()

tree = None
if args.evidence_ref:
    out = subprocess.run(["git", "-C", str(REPO), "ls-tree", "-r", "--name-only", args.evidence_ref],
                         capture_output=True, text=True, check=True)
    tree = set(out.stdout.splitlines())


def evidence_exists(path):
    clean = path.split("#", 1)[0].strip()
    if tree is not None:
        if clean.endswith("/") or clean.endswith("/**"):
            prefix = clean.rstrip("*").rstrip("/") + "/"
            return any(t.startswith(prefix) for t in tree)
        return clean in tree
    return (REPO / clean).exists()


validator_status = "not-installed"
try:
    from openapi_spec_validator import validate  # type: ignore
    from openapi_spec_validator.readers import read_from_filename  # type: ignore

    spec, _ = read_from_filename(str(OA_PATH))
    validate(spec)
    validator_status = "passed"
except ImportError:
    pass
except Exception as exc:  # noqa: BLE001
    validator_status = f"failed: {exc}"
    fail(f"openapi-spec-validator: {exc}")

trace_rows = None
trace_summary = {}
trace_path = REPO / "docs" / "trial" / "traceability.csv"
if trace_path.exists():
    import csv

    with trace_path.open(encoding="utf-8", newline="") as fh:
        trace_rows = list(csv.DictReader(fh))
    trace_by_id = {row.get("row_id", ""): row for row in trace_rows}
    for row in trace_rows:
        ev = row.get("evidence_path", "")
        status = row.get("evidence_status", "")
        if "未生成" in ev:
            fail(f"{row['row_id']}: evidence_path must not contain pending text; use pending_evidence")
        if not status:
            fail(f"{row['row_id']}: evidence_status missing")
        for item in [x.strip() for x in ev.split(";") if x.strip() and x.strip() != "-"]:
            if not evidence_exists(item):
                fail(f"{row['row_id']}: evidence path not found: {item}")
        trace_summary[row["row_id"]] = status
    # Guard against stale blockers when an integrated evidence report has
    # become available.  Evidence paths are resolved against --evidence-ref
    # when supplied, so a node-local checkout is not confused with missing
    # upstream evidence.
    integration = "reports/trial/integration.json"
    data_report = "reports/trial/data-experiments.json"
    backend_report = "reports/trial/backend.json"
    integration_present = evidence_exists(integration)
    data_present = evidence_exists(data_report)
    backend_present = evidence_exists(backend_report)
    if integration_present:
        try:
            if tree is not None:
                raw = subprocess.run(
                    ["git", "-C", str(REPO), "show", f"{args.evidence_ref}:{integration}"],
                    capture_output=True, check=True).stdout
                json.loads(raw.decode("utf-8"))
            else:
                json.loads((REPO / integration).read_text(encoding="utf-8"))
        except (subprocess.CalledProcessError, json.JSONDecodeError, OSError) as exc:
            fail(f"{integration}: evidence exists but is not valid JSON ({exc})")
        else:
            for row_id in ("T2", "T7"):
                row = trace_by_id.get(row_id)
                if row and "不是合法 JSON" in row.get("pending_evidence", ""):
                    fail(f"{row_id}: stale traceability blocker says integration.json is invalid")
    if data_present:
        row = trace_by_id.get("T4")
        if row:
            stale = ("仅提供控制夹具" in row.get("item", "") or
                     "正式生成器与两次哈希一致暂缓" in row.get("expected", ""))
            if stale:
                fail("T4: stale fixture-only wording despite data-experiments evidence")
    if backend_present:
        row = trace_by_id.get("T5")
        if row and "未生成（待 trial-backend 返工）" in row.get("pending_evidence", ""):
            fail("T5: stale backend-retwork blocker despite backend evidence")
        # The report is an experiment record, not final environment sign-off.
        if row and "开发机参考值" not in row.get("pending_evidence", "") and "参考机" not in row.get("pending_evidence", ""):
            fail("T5: pending evidence must retain the reference-machine boundary")
    if args.evidence_ref is None:
        warnings.append("evidence paths checked against the working tree only; pass --evidence-ref 70fc2c6 "
                        "to check the integrated upstream tree")
else:
    fail("docs/trial/traceability.csv missing")

report = {
    "errors": errors,
    "warnings": warnings,
    "openapiPaths": len(oa["paths"]),
    "metrics": len(catalog_ids),
    "checks": counts,
    "traceRows": len(trace_rows) if trace_rows is not None else 0,
    "evidenceRef": args.evidence_ref or "working-tree",
    "openapiSpecValidator": validator_status,
}
print(json.dumps(report, ensure_ascii=False, indent=2))
sys.exit(1 if errors else 0)
