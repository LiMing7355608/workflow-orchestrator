import type { WorkflowEvent } from '../../types/workflow';
export const toolDuration=(e:WorkflowEvent)=> typeof e.toolElapsedMs==='number' ? (e.toolElapsedMs<1000 ? e.toolElapsedMs+' ms' : (e.toolElapsedMs/1000).toFixed(1)+' 秒') : '';
export const phaseLabel=(e:WorkflowEvent)=> e.toolPhase==='tool_completed'?'工具已完成':e.toolPhase==='tool_failed'?'工具失败':e.toolPhase==='tool_started'?'工具开始':'工具调用';
