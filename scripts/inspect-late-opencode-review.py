"""Read an existing late OpenCode v2 execution-review receipt; never send a turn.

Output is evidence, NOT an applied verdict. There is no scheduler, journal write,
model invocation or approval API in this utility. Unsupported/ambiguous evidence
is rejected. Run on the machine which owns the original workspace and native DB.
"""
import argparse
import hashlib
import json
import os
import re
import sqlite3
from datetime import datetime, timezone
from pathlib import Path, PurePosixPath


def require(expression, reason):
    if not expression:
        raise ValueError(reason)


def one(items, reason):
    require(len(items) == 1, reason)
    return items[0]


def digest(b):
    return hashlib.sha256(b).hexdigest()


def ms(at):
    return round(datetime.fromisoformat(at.replace("Z", "+00:00")).timestamp() * 1000)


def utc(t):
    return datetime.fromtimestamp(t/1000, timezone.utc).isoformat(timespec="milliseconds")


def unique_fields(pairs):
    d = {}
    for k, v in pairs:
        require(k not in d, "duplicate JSON field")
        d[k] = v
    return d


def inspect(project, run_id, node_id, call_id, candidate, dbfile):
    for item in (run_id,node_id,call_id):
        require(re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]{0,125}", item), "invalid identifier")
    root=Path(project).resolve(strict=True); internal=root/".workflow-orchestrator"
    run=(internal/"runs"/run_id).resolve(strict=True)
    work=(internal/"worktrees"/run_id/node_id).resolve(strict=True)
    require(run.is_relative_to(root) and work.is_relative_to(root), "workspace path mismatch")
    plan=json.loads((run/"plan.json").read_text("utf-8-sig")); node=one([n for n in plan["nodes"] if n["id"]==node_id],"node missing")
    require(node.get("type")=="review","not an independent execution review")
    journal=run/"events.jsonl"; raw=journal.read_bytes(); je=[json.loads(l) for l in raw.decode("utf-8-sig").splitlines() if l.strip()]
    events=[e for e in je if e.get("runId")==run_id]
    same=[e for e in events if e.get("nodeId")==node_id]
    start=[e for e in same if e["type"]=="node.started"][-1]
    dispatch=start["dispatch"]; require(dispatch["agentId"]=="opencode","wrong runner")
    inputs=start["handoff"]["consumedInputs"]
    require(inputs and len(set(i["nodeId"] for i in inputs))==len(inputs) and
            all(re.fullmatch("[0-9a-f]{40}|[0-9a-f]{64}",i["commit"]) for i in inputs),"unverified input commits")
    tail=same[same.index(start):]
    fail=one([e for e in tail if e["type"]=="node.failed"],"ambiguous failed attempt")
    require(fail.get("controlEpoch")==start.get("controlEpoch") and
            re.search("本地.*时限|审查连续无可观察进展|审查未收到首个公开进展",fail["reason"]),
            "not a matching host timeout")
    require(not any(e["type"] in ("node.reset","node.completed","review.verdict","node.interrupted","review.external")
                    for e in tail),"attempt superseded")
    require(not any(e["type"]=="node.published" and e.get("nodeId") in {i["nodeId"] for i in inputs}
                    for e in events[events.index(start)+1:]),"upstream version changed")
    sessions=[e for e in tail if e["type"]=="agent.session" and e["agentId"]=="opencode" and
              start["at"]<=e["at"]<=fail["at"]]
    require(len(set(e["sessionId"] for e in sessions))==1,"no unique native session")
    sid=sessions[0]["sessionId"]
    require(re.fullmatch(r"ses_[A-Za-z0-9_-]{1,150}",sid),"invalid session id")
    records=[e["record"] for e in events if e["type"]=="agent.usage" and e["record"].get("id")==call_id]
    require([r["status"] for r in records]==["pending","failed"],"wrong/ambiguous failed call")
    req,terminal=records
    require(all(r.get("agentId")=="opencode" and r.get("nodeId")==node_id and r.get("activityRole")=="review"
                and r.get("attempt")==req.get("attempt") and r.get("startedAt")==req.get("startedAt")
                and r.get("requestedModel")==dispatch["requestedModel"] for r in records),"different assignment")
    before, captured, failed=ms(req["startedAt"]),ms(sessions[0]["at"]),ms(fail["at"])
    require(ms(start["at"])<=before<=captured<=ms(terminal["finishedAt"])<=failed and failed-ms(terminal["finishedAt"])<10_000,
            "call not bound to attempt times")
    rel=PurePosixPath(candidate)
    require(not rel.is_absolute() and ".." not in rel.parts and not re.search(r"[\\:]",candidate)
            and rel.suffix.lower()==".zip","invalid candidate path")
    file=(work/rel).resolve(strict=True)
    require(file.is_relative_to(work) and file.is_file(),"candidate not in review checkout")
    with file.open("rb") as inp:
        sha=hashlib.file_digest(inp,"sha256").hexdigest()
    # An explicit read transaction includes any WAL records in one consistent snapshot.
    # Only query this bound session; do not select reasoning, instruction or tool payload columns.
    conn=sqlite3.connect(Path(dbfile).resolve(strict=True).as_uri()+"?mode=ro",uri=True)
    try:
        conn.execute("pragma query_only=on");conn.execute("begin")
        meta=one(conn.execute("select directory,model,time_busy,time_idle,idle_outcome from session_v2 where id=?",(sid,)).fetchall(),"session not found")
        directory,model,busy,idle,outcome=meta; model=json.loads(model)
        selected=dispatch["requestedModel"]
        require(os.path.normcase(str(Path(directory).resolve()))==os.path.normcase(str(work)) and
                model.get("providerID","")+"/"+model.get("id","")==selected,"native worktree or model mismatch")
        require(outcome=="succeeded" and isinstance(idle,int) and isinstance(busy,int) and before-1500<=busy<=captured+1500
                and failed<idle<=datetime.now(timezone.utc).timestamp()*1000+2000,"native session not the matching late completion")
        user=one(conn.execute("select id,seq,time_created,json_extract(data,'$.text') from session_message where session_id=? and type='user' and time_created>=? order by seq",(sid,before-1500)).fetchall(),"another user input or missing input")
        uid,useq,utime,prompt=user
        require(before-1500<=utime<=captured+1500 and isinstance(prompt,str) and
                prompt.startswith("# 任务："+node["title"]+"\n") and sha in prompt and
                all(i["commit"] in prompt for i in inputs),"prompt/candidate/input commits not bound")
        rows=conn.execute("select id,seq,time_created,json_extract(data,'$.time.completed'),json_extract(data,'$.model.providerID'),json_extract(data,'$.model.id'),json_extract(data,'$.model.variant') from session_message where session_id=? and seq>? and type='assistant' and json_extract(data,'$.finish') in ('stop','end_turn') order by seq",(sid,useq)).fetchall()
        mid,seq,tstart,tend,provider,modelid,variant=one(rows,"missing or ambiguous native final")
        require(provider+"/"+modelid==selected and (not req.get("reasoning",{}).get("level") or
                variant==req["reasoning"]["level"]) and utime<=tstart<=tend and failed<tend<=idle,"terminal identity or time mismatch")
        post=conn.execute("select type,time_created,json_extract(data,'$.outcome') from session_message where session_id=? and seq>? order by seq",(sid,seq)).fetchall()
        require(post==[("idle",idle,"succeeded")],"a later message/turn exists")
        parts=conn.execute("select json_extract(data,'$.text') from session_part where session_id=? and message_id=? and type='text' order by ordinal",(sid,mid)).fetchall()
        require(parts and all(isinstance(x[0],str) for x in parts),"no public answer")
        report="".join(row[0] for row in parts)
    finally:conn.close()
    require(0<len(report.encode())<=256*1024 and sha in report,"public answer not bound to candidate")
    verdict=one(re.findall(r"^VERDICT:[ \t]*(APPROVED|CHANGES_REQUESTED)[ \t]*\r?$",report,re.M),"missing or conflicting verdict")
    require(report.rstrip().endswith("VERDICT: "+verdict),"verdict not final")
    issues=[]
    if verdict=="CHANGES_REQUESTED":
        line=one(re.findall(r"^ISSUES:[ \t]*(\{[^\n]*\})[ \t]*\r?$",report,re.M),"no unique public issues block")
        issues=json.loads(line,object_pairs_hook=unique_fields)["issues"]
        require(isinstance(issues,list) and issues and len(set(i["nodeId"] for i in issues))==len(issues) and
                all(i["nodeId"] in {n["id"] for n in plan["nodes"]} and isinstance(i.get("requiredChanges"),list) and
                    i["requiredChanges"] and all(isinstance(c,str) and c.strip() for c in i["requiredChanges"]) for i in issues),
                "issues not mapped to original nodes")
    require(journal.read_bytes()==raw,"journal changed during read; no receipt emitted")
    return {"format":"late-native-review-evidence-v1","disposition":"read-only-not-applied","runId":run_id,"nodeId":node_id,
            "attempt":req["attempt"],"callId":call_id,"sessionId":sid,"userMessageId":uid,"finalMessageId":mid,
            "inputSha256":digest(prompt.encode()),"sourceJournalSha256":digest(raw),"consumedInputs":inputs,
            "candidate":{"path":candidate,"bytes":file.stat().st_size,"sha256":sha},"requestedModel":selected,
            "reportedModel":provider+"/"+modelid,"variant":variant,"startedAt":req["startedAt"],"hostFailedAt":fail["at"],
            "nativeFinishedAt":utc(tend),"nativeIdleAt":utc(idle),"hostReason":fail["reason"],
            "verdict":verdict,"issues":issues,"reportSha256":digest(report.encode()),"report":report}


if __name__=="__main__":
    import sys
    ap=argparse.ArgumentParser(description=__doc__)
    for key in ("project","run","node","call","candidate"):
        ap.add_argument("--"+key,required=True)
    ap.add_argument("--db",default=str(Path.home()/".local/share/opencode/opencode.db"))
    args=ap.parse_args()
    try:
        receipt=inspect(args.project,args.run,args.node,args.call,args.candidate,args.db)
    except (OSError,sqlite3.Error,ValueError,IndexError,KeyError,TypeError) as err:
        sys.exit("No verified late receipt: "+str(err))
    sys.stdout.buffer.write(json.dumps(receipt,ensure_ascii=False,indent=2).encode("utf8")+b"\n")
