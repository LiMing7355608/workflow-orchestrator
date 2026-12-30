"""Offline contract tests. Never open a real OpenCode database or user project."""
import hashlib, json, runpy, sqlite3, tempfile, unittest
from datetime import datetime, timezone
from pathlib import Path

inspect=runpy.run_path(str(Path(__file__).with_name("inspect-late-opencode-review.py")))["inspect"]
def iso(t):
    return datetime.fromtimestamp(t/1000,timezone.utc).isoformat(timespec="milliseconds").replace("+00:00","Z")

class Inspect(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory(); self.addCleanup(self.tmp.cleanup); self.p=Path(self.tmp.name)
        self.rid="demo";self.n="review";self.sid="ses_bound";self.c="call-1";self.at=1_700_000_000_000
        self.r=self.p/".workflow-orchestrator/runs/demo";self.r.mkdir(parents=True)
        self.w=self.p/".workflow-orchestrator/worktrees/demo/review";self.w.mkdir(parents=True)
        self.h="a"*40;self.sha=hashlib.sha256(b"package").hexdigest(); (self.w/"candidate.zip").write_bytes(b"package")
        self.model={"providerID":"provider","id":"model","variant":"high"}
        self.final="zip "+self.sha+'\nISSUES: {"issues":[{"nodeId":"ui","requiredChanges":["Improve"]}]}\nVERDICT: CHANGES_REQUESTED\n'
        (self.r/"plan.json").write_text(json.dumps({"nodes":[{"id":"review","type":"review","title":"Review"},{"id":"ui","type":"implement"}]}))
        flag={"agentId":"opencode","requestedModel":"provider/model","reasoning":{"level":"high"}}
        rec={**flag,"nodeId":"review","activityRole":"review","attempt":3,"id":self.c,"startedAt":iso(self.at+100)}
        def ev(kind,t,**fields):return {"type":kind,"runId":self.rid,"nodeId":self.n,"at":iso(self.at+t),**fields}
        self.ev=[ev("node.started",0,controlEpoch=1,dispatch=flag,handoff={"consumedInputs":[{"nodeId":"ui","commit":self.h}]}),
                 ev("agent.usage",100,record={**rec,"status":"pending"}),ev("agent.session",900,sessionId=self.sid,agentId="opencode"),
                 ev("agent.usage",300_010,record={**rec,"status":"failed","finishedAt":iso(self.at+300_005)}),
                 ev("node.failed",300_020,controlEpoch=1,reason="Agent 达到本地总时限（300 秒）")]
        self.eventfile=self.r/"events.jsonl";self.eventfile.write_text("\n".join(json.dumps(e) for e in self.ev))
        self.dbfile=self.p/"test.db";self.db=sqlite3.connect(self.dbfile);self.addCleanup(self.db.close)
        self.db.executescript("""create table session_v2(id,directory,model,time_busy,time_idle,idle_outcome);
        create table session_message(id,session_id,type,seq,time_created,data);
        create table session_part(message_id,session_id,ordinal,type,data);""")
        self.db.execute("insert into session_v2 values(?,?,?,?,?,?)",(self.sid,str(self.w),json.dumps(self.model),self.at+200,self.at+950_002,"succeeded"))
        self.message("u","user",10,250,{"text":"# 任务：Review\n"+self.sha+" "+self.h})
        self.message("f","assistant",20,900_000,{"time":{"completed":self.at+950_000},"model":self.model,"finish":"stop"})
        self.message("z","idle",21,950_002,{"outcome":"succeeded"})
        for idx,(kind,content) in enumerate([("text",{"text":self.final}),("reasoning",{"text":"PRIVATE"}),("tool",{"output":"NEVER"})]):
            self.db.execute("insert into session_part values(?,?,?,?,?)",("f",self.sid,idx,kind,json.dumps(content)))
        self.db.commit()
    def message(self,mid,typ,seq,t,data):
        self.db.execute("insert into session_message values(?,?,?,?,?,?)",(mid,self.sid,typ,seq,self.at+t,json.dumps(data)))
    def read(self):
        self.db.commit()
        return inspect(self.p,self.rid,self.n,self.c,"candidate.zip",self.dbfile)
    def test_recovers_evidence_not_approval(self):
        old=self.eventfile.read_bytes();r=self.read()
        self.assertEqual(r["verdict"],"CHANGES_REQUESTED");self.assertEqual(r["disposition"],"read-only-not-applied")
        self.assertEqual(r["report"],self.final);self.assertNotIn("PRIVATE",str(r));self.assertNotIn("NEVER",str(r))
        self.assertEqual(self.eventfile.read_bytes(),old)
    def test_refuses_new_user(self):
        self.message("u2","user",13,80_000,{"text":"some other turn"})
        with self.assertRaisesRegex(ValueError,"another user input"):self.read()
    def test_refuses_wrong_model(self):
        self.db.execute("update session_v2 set model='{}'")
        with self.assertRaisesRegex(ValueError,"model mismatch"):self.read()
    def test_refuses_mismatched_candidate(self):
        (self.w/"candidate.zip").write_bytes(b"changed")
        with self.assertRaisesRegex(ValueError,"not bound"):self.read()
    def test_refuses_reset(self):
        self.eventfile.write_text(self.eventfile.read_text()+'\n'+json.dumps({**self.ev[-1],"type":"node.reset"}))
        with self.assertRaisesRegex(ValueError,"superseded"):self.read()
    def test_no_pending_as_final(self):
        self.db.execute("update session_message set data=json_set(data,'$.finish','tool-calls') where id='f'")
        with self.assertRaisesRegex(ValueError,"ambiguous native final"):self.read()
    def test_refuses_another_checkout(self):
        self.db.execute("update session_v2 set directory=?",(str(self.p),))
        with self.assertRaisesRegex(ValueError,"worktree"):self.read()
    def test_refuses_conflicting_verdicts(self):
        self.db.execute("update session_part set data=? where type='text'",(json.dumps({"text":"VERDICT: APPROVED\n"+self.final}),))
        with self.assertRaisesRegex(ValueError,"conflicting verdict"):self.read()
    def test_refuses_stale_or_missing_original_commit(self):
        self.db.execute("update session_message set data=replace(data,?,?) where id='u'",(self.h,"b"*40))
        with self.assertRaisesRegex(ValueError,"not bound"):self.read()
    def test_no_unrelated_session(self):
        self.db.execute("update session_v2 set id='ses_other'")
        with self.assertRaisesRegex(ValueError,"not found"):self.read()

if __name__=="__main__":
    unittest.main()
