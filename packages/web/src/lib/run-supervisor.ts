import { HttpOperationError, operation } from './api';
import type { WorkflowNode } from '../types/workflow';

export type TaskFields = Pick<WorkflowNode, 'title' | 'description' | 'dependsOn' | 'files' | 'agentId' | 'modelSlot' | 'acceptance' | 'deliverables' | 'meetingRoleId' | 'maxAttempts'>;
export type AddTask = TaskFields & { id: string; type: 'implement' | 'review' };
export type ResetScope = 'self'|'downstream';
export interface ControlImpact {extraReview?:string;previewToken:string;resetNodeIds:string[];retainedNodeIds:string[];staleEvidence:string[];affectedApprovals:string[];runningNodeIds:string[]}
export type GraphOp = {kind:'remove';nodeId:string} | {kind:'add';node:AddTask} | {kind:'update';nodeId:string;patch:Partial<TaskFields>};
export type SupervisorCommand =
  | {kind:'hold'|'release';nodeIds:string[];reason:string;expectedHoldReason?:string}
  | {kind:'amend';operations:GraphOp[];reason:string;preserveHolds?:boolean;positions?:Record<string,{x:number;y:number}>}
  | {kind:'set_node_status';nodeId:string;status:'completed'|'incomplete'|'failed'|'skipped';reason:string}
  | {kind:'reset_node'|'retry_node';nodeId:string;scope:ResetScope;reason:string;previewToken?:string;holdAfter?:boolean}
  | {kind:'reassign_node';nodeId:string;agentId:string;modelSlot?:string;reason:string}
  | {kind:'confirm';deliveryVersion:string}
  | {kind:'dispatch_node';nodeId:string;reason:string}
  | {kind:'extend';deliveryVersion:string;nodes:AddTask[];reason:string};

export interface SupervisorReceipt {
  requestId:string; kind:string; actor?:string; at?:string; reason?:string; nodeIds?:string[]; graphVersion:number;
}
export interface SupervisorDelivery {
  version:string; at:string; graphVersion?:number; nodeIds?:string[];
  approvalIds?:string[];
  outputs?:Array<{nodeId:string;commit?:string;revision?:string}>;
}
export interface PmAmendment {
  proposalId:string; expectedGraphVersion:number; command:Extract<SupervisorCommand,{kind:'amend'}>;
}
export interface SupervisorState {
  pendingAmendment?:PmAmendment;
  adapterStatus?:'ready'|'degraded'|'disabled'; degradedReason?:string;
  positions?:Record<string,{x:number;y:number}>;
  enabled:boolean; graphVersion:number; holds:{nodeId:string;reason:string}[];
  awaitingConfirmation:boolean; deliveryVersion?:string; deliveries:SupervisorDelivery[]; receipts?:SupervisorReceipt[];
}
export interface InstructionReceipt {
  actor?:'user'|'supervisor'; attemptId:string; requestId:string; status:'acknowledged'|'unconfirmed'|'unsupported'|'expired'; at:string;
}
export interface InstructionState {
  capability:'negotiated'|'unsupported'; active:{attemptId:string;agentId:string;ready:boolean}|null; receipts:InstructionReceipt[];
}

const runPath = (id:string) => '/api/runs/' + encodeURIComponent(id);
const instructionsPath = (runId:string,nodeId:string) => runPath(runId) + '/nodes/' + encodeURIComponent(nodeId) + '/instructions';
export const previewControlImpact = (id:string,nodeIds:string[],scope:ResetScope,expectedGraphVersion:number,approval?:{approvalNodeId:string;requestReReview:boolean}) =>
  operation<ControlImpact>(runPath(id)+'/supervisor/reset-preview','POST',{nodeIds,scope,expectedGraphVersion,...approval});
export const readSupervisor = (id:string) => operation<SupervisorState>(runPath(id)+'/supervisor','GET');
export const confirmPmAmendment = (id:string,proposalId:string,expectedGraphVersion:number) =>
  operation<unknown>(runPath(id)+'/supervisor/proposals/'+encodeURIComponent(proposalId)+'/confirm','POST',{expectedGraphVersion});
export const sendSupervisor = (id:string,requestId:string,expectedGraphVersion:number,command:SupervisorCommand,expectedNodeToken?:string) =>
  operation<{ok:true;graphVersion:number;requestId:string;kind?:string;actor?:string;deliveryVersion?:string}>(runPath(id)+'/supervisor/commands','POST',{requestId,expectedGraphVersion,command,...(expectedNodeToken&&{expectedNodeToken})});
export const readInstructions = (runId:string,nodeId:string) => operation<InstructionState>(instructionsPath(runId,nodeId),'GET');
export const sendInstruction = (runId:string,nodeId:string,attemptId:string,requestId:string,text:string) =>
  operation<InstructionReceipt>(instructionsPath(runId,nodeId),'POST',{attemptId,requestId,text});

// Reuse a key only for an identical intent against the same graph revision or attempt.
// In particular, don't retry on network failures and never carry an old confirmation to a new delivery.
export function intentKey(last:{signature:string;id:string}|null, payload:unknown, uuid:()=>string = () => crypto.randomUUID()) {
  const signature = JSON.stringify(payload);
  return last?.signature === signature ? last : {signature,id:uuid()};
}
export function canEditTask(node:WorkflowNode) {
  if(node.canEditTask!==undefined)return node.canEditTask;
  return !node.startedAt && !node.interruptedAt && !node.finishedAt && !node.recovery && !node.delivery &&
    !node.publishedCommit && !node.pendingPublication && !node.verifiedInputs && !node.failureReason && node.attempts === 0 && (node.status === 'ready' || node.status === 'pending');
}
export const listLines = (value:string) => [...new Set(value.split(/\r?\n/).map(v => v.trim()).filter(Boolean))];
export function humanError(error:unknown) {
  if(error instanceof HttpOperationError && error.status === 409) return '请求未能按当前状态生效，请核对最新版本和节点记录。' + error.message;
  return error instanceof Error ? error.message : '没有收到可核实的回执，请刷新记录后再决定。';
}
export const instructionLabel:Record<InstructionReceipt['status'],string> = {
  acknowledged:'执行端已确认收到', unconfirmed:'尚未确认收到', unsupported:'不支持在途补充', expired:'该执行尝试已结束',
};
export const commandLabel:Record<string,string> = {
  hold:'暂缓',release:'解除暂缓',amend:'改图',confirm:'确认完成',extend:'追加交付',rescue:'异常补救',
};
