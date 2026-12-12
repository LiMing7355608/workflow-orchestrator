import type { AcceptanceCase, RunFacts } from '@orchestrator/core';
import { acceptanceCaseOwners } from './field-check.js';
import type { verifyReleaseContract } from './release-contract.js';

type ContractResult = Awaited<ReturnType<typeof verifyReleaseContract>>;
type Observation = NonNullable<ContractResult['checks']>[number];
const identity = (entry:AcceptanceCase) => JSON.stringify([entry.path,entry.field]);
const sameRule = (a:AcceptanceCase,b:AcceptanceCase) =>
  a.check===b.check && a.path===b.path && a.field===b.field && a.equals===b.equals &&
  a.blocking===b.blocking && a.scenario===b.scenario;
function group<T extends AcceptanceCase>(cases:readonly T[]) {
  const groups=new Map<string,T[]>();
  for(const rule of cases){const key=identity(rule);groups.set(key,[...(groups.get(key)??[]),rule]);}
  return groups;
}

export function frozenReleaseCases(run:Pick<RunFacts,'acceptanceCases'|'artifactExpectation'>):AcceptanceCase[] {
  const cases=[...(run.acceptanceCases??[])];
  if(run.artifactExpectation){
    const {path,field,equals}=run.artifactExpectation;
    cases.push({path,field,equals,scenario:'固定字段',blocking:true});
  }
  return cases;
}

export function compareReleaseContracts(
  baseline:readonly AcceptanceCase[],current:readonly AcceptanceCase[],
  before:readonly Observation[]=[],after:readonly Observation[]=[],
  nodes:Parameters<typeof acceptanceCaseOwners>[0]=[],
) {
  const old=group(baseline),next=group(current);
  const checks=(receipts:readonly Observation[],key:string,rule:AcceptanceCase)=>{
    const candidates=receipts.filter(c=>JSON.stringify([c.path,c.field])===key && c.expected===rule.equals && c.check===rule.check &&
      c.blocking===rule.blocking && c.scenario===rule.scenario);
    return candidates.length===1?candidates[0]:undefined;
  };
  return [...new Set([...old.keys(),...next.keys()])].map(key=>{
    const a=old.get(key)??[],b=next.get(key)??[];
    const rule=b[0]??a[0]!;
    if(a.length>1 || b.length>1) return {key,rule,change:'different' as const,reason:'存在重复规则，不能唯一对应。'};
    if(a.length===0)return {key,rule,change:'added' as const,after:checks(after,key,rule),reason:'新版新增规则，不计入修复。'};
    if(b.length===0)return {key,rule,change:'different' as const,before:checks(before,key,rule),reason:'新版没有保留此基线规则。'};
    if(!sameRule(a[0]!,b[0]!))return {key,rule,change:'different' as const,reason:'场景、预期或必过设置已变，不用新规则追溯旧版。'};
    const left=checks(before,key,rule),right=checks(after,key,rule);
    if(!left || !right || left.status==='unavailable' || right.status==='unavailable')
      return {key,rule,before:left,after:right,change:'unverified' as const,reason:'至少一版没有可核对的证据。'};
    const change=left.status==='failed'&&right.status==='passed'?'fixed' as const:
      left.status==='passed'&&right.status==='failed'?'regressed' as const:'unchanged' as const;
    const owner=change==='regressed'?acceptanceCaseOwners(nodes,[rule])?.[0]:undefined;
    return {key,rule,before:left,after:right,change,...(owner?{owner}: {})};
  });
}
