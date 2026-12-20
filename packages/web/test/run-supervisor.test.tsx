import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SupervisorControls } from '../src/components/run/SupervisorDesk';
import { SupervisorGraphForm } from '../src/components/run/SupervisorGraphForm';
import { ReceiptLog } from '../src/components/run/SupervisorAudit';
import { canEditTask, instructionLabel, intentKey, sendInstruction, sendSupervisor, type SupervisorState } from '../src/lib/run-supervisor';
import type { WorkflowNode, WorkflowRunDetail } from '../src/types/workflow';

const node:WorkflowNode={id:'verify',title:'核对交付物',description:'',type:'implement',agent:'OpenCode',agentId:'opencode',modelSlot:'I1',
  status:'ready',files:['note.md'],dependsOn:[],attempts:0};
const run:WorkflowRunDetail={id:'run-x',title:'监督验收',goal:'生成样例',summary:'',stage:'execute',progress:0,status:'running',
  updatedAt:'2026-12-21T00:00:00Z',nodeCount:1,specVersion:'1',edges:[],events:[],conversation:[],nodeConversations:{},
  nodes:[node],supervisorEnabled:true,modelGrants:{implement:[{agentId:'opencode',model:'test-model'}],review:[]}};
const state:SupervisorState={enabled:true,graphVersion:3,holds:[{nodeId:node.id,reason:'等待用户澄清'}],awaitingConfirmation:false,deliveries:[]};
const final:SupervisorState={...state,deliveryVersion:'2',awaitingConfirmation:true,deliveries:[
  {version:'1',graphVersion:1,at:run.updatedAt},{version:'2',graphVersion:3,at:run.updatedAt}]};
const render=(r=run,s=state,stale=false)=>renderToStaticMarkup(<SupervisorControls run={r} state={s} stale={stale} onChanged={()=>{}}/>);
afterEach(()=>vi.unstubAllGlobals());
describe('supervised run UI',()=>{
  it('allows graph edits only before any attempt and keeps holds/reasons visible',()=>{
    expect(canEditTask(node)).toBe(true);
    for (const patch of [{attempts:1},{startedAt:run.updatedAt},{interruptedAt:run.updatedAt},{status:'running'}] as const)
      expect(canEditTask({...node,...patch})).toBe(false);
    expect(render()).toContain('等待用户澄清');
    expect(render(run,{...state,adapterStatus:'degraded',degradedReason:'只读限制不可用'})).toContain('只读限制不可用');
    expect(render()).toContain('解除选中节点的暂缓');
    expect(render({...run,status:'paused'})).toMatch(/<fieldset disabled/);
    expect(render(run,state,true)).toMatch(/<fieldset disabled/);
    expect(render(run,state,true)).toContain('上次读取');
  });
  it('shows retained releases and gates the exact currently presented delivery',()=>{
    const html=render({...run,status:'waiting_for_boss'},final);
    expect(html).toContain('待你确认当前交付版本');
    expect(html).toContain('确认交付 v2 并结束本轮');
    expect(html).toContain('交付 v1');
    expect(html).toContain('保留当前版本，追加新任务');
    expect(render({...run,status:'completed'},{...final,awaitingConfirmation:false})).not.toContain('并结束本轮');
    expect(render({...run,status:'paused'},final)).toMatch(/<button[^>]+disabled[^>]*>确认交付 v2 并结束本轮/);
  });
  it('uses only grants from this run and reports the real operation actor',()=>{
    const html=renderToStaticMarkup(<SupervisorGraphForm run={run} disabled={false} onCommand={async()=>false}/>);
    expect(html).toContain('opencode · test-model');
    expect(html).toContain('提交这批改图');
    const log=renderToStaticMarkup(<ReceiptLog items={[{kind:'hold',actor:'pm',nodeIds:['verify'],requestId:'1',graphVersion:3,reason:'暂停上游'}]}/>);
    expect(log).toContain('PM');expect(log).toContain('verify');expect(log).toContain('暂停上游');
  });
  it('keeps a retry tied to identical graph/attempt, version and operation',()=>{
    const x=intentKey(null,['r',2,'attempt-1','text'],()=>'original');
    expect(intentKey(x,['r',2,'attempt-1','text'],()=>'different')).toBe(x);
    expect(intentKey(x,['r',3,'attempt-1','text'],()=>'new').id).toBe('new');
    expect(intentKey(x,['r',2,'attempt-2','text'],()=>'new').id).toBe('new');
    expect(instructionLabel.acknowledged).not.toBe(instructionLabel.unconfirmed);
  });
  it('encodes paths and sends server-owned human command and exact server attempt ID without inventing acknowledgment',async()=>{
    const fetchMock=vi.fn().mockResolvedValue(new Response(JSON.stringify({ok:true,requestId:'cmd',graphVersion:3})));
    vi.stubGlobal('fetch',fetchMock);
    await sendSupervisor('r/x','cmd',3,{kind:'confirm',deliveryVersion:'2'});
    expect(fetchMock.mock.calls[0]![0]).toBe('/api/runs/r%2Fx/supervisor/commands');
    expect(JSON.parse(fetchMock.mock.calls[0]![1].body)).toEqual({requestId:'cmd',expectedGraphVersion:3,command:{kind:'confirm',deliveryVersion:'2'}});
    fetchMock.mockResolvedValue(new Response(JSON.stringify({attemptId:'opaque',requestId:'ins',status:'unconfirmed',at:run.updatedAt})));
    const got=await sendInstruction('r/x','n/2','opaque','ins','新增核对');
    expect(got.status).toBe('unconfirmed');
    expect(fetchMock.mock.calls[1]![0]).toBe('/api/runs/r%2Fx/nodes/n%2F2/instructions');
    expect(JSON.parse(fetchMock.mock.calls[1]![1].body)).toEqual({attemptId:'opaque',requestId:'ins',text:'新增核对'});
  });
  it('does not retry when a stale-version conflict is returned',async()=>{
    const fetchMock=vi.fn().mockResolvedValue(new Response(JSON.stringify({message:'版本失效'}),{status:409}));vi.stubGlobal('fetch',fetchMock);
    await expect(sendSupervisor('r','key',3,{kind:'release',nodeIds:['verify'],reason:'已核实'})).rejects.toThrow('版本失效');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
