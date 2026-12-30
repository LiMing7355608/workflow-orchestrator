import type { AgentProfile } from '../../types/agent';
import { AgentModelField } from '../agents/AgentModelField';
import { RoundedSelect } from '../ui/RoundedSelect';

/** Shared exact planner/client/model controls for New Run and reconfiguring iterations. */
export function RunPlannerFields({agents,plannerId,model,reasoning,onAgent,onModel,workspaceRoot,disabled=false}:{
  agents:AgentProfile[]; plannerId:string; model:string; reasoning:{value?:string;onChange:(value?:string)=>void};
  onAgent:(value:string)=>void; onModel:(value:string)=>void; workspaceRoot:string; disabled?:boolean;
}) {
  const planner=agents.find(a=>a.id===plannerId);
  return <div className="space-y-3">
    <label className="block space-y-1.5 text-xs font-medium text-muted">
      <span>PM 编排器</span>
      <RoundedSelect aria-label="编排器" value={planner?.id??''} disabled={!agents.length||disabled}
        className="studio-control w-full text-xs text-ink" onChange={e=>onAgent(e.target.value)}>
        {!planner&&<option value="" disabled>{agents.length?'请重新选择编排器':'暂无可用 Agent'}</option>}
        {agents.map(agent=><option key={agent.id} value={agent.id}>{agent.label}{agent.availability!=='ready'&&'（已安装）'}</option>)}
      </RoundedSelect>
    </label>
    {planner&&<AgentModelField agent={planner} label="编排器模型" value={model} disabled={disabled}
      onChange={onModel} reasoning={reasoning} useClientDepth workspaceRoot={workspaceRoot}/>}
  </div>;
}
