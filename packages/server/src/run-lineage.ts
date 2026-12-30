import { createHash } from 'node:crypto';
import type { RunFacts } from '@orchestrator/core';

type EditionRun = Pick<RunFacts, 'id'|'title'|'workspaceRoot'|'iteration'> & {goal?:string};
const clean = (s: string) => s.replace(/[\x00-\x1f\x7f]/g, ' ').replace(/\s+/g, ' ').trim();
const generic = new Set(['按已采纳的迭代方案规划下一版', '按独立审查建议优化下一版']);

// Older runs persisted a generic button label, but already embedded the exact signed plan
// in their frozen spec. Recover only its public H1 after matching the *complete* Markdown
// hash; unmatched or ambiguous text can never rename a record. No filesystem reads.
const recovered = new WeakMap<EditionRun,string>();
function legacyPlanTitle(run:EditionRun):string {
  if(!generic.has(run.title)||!run.goal) return run.title;
  const cached=recovered.get(run); if(cached!==undefined)return cached;
  const r=run.iteration?.review;const fallback=()=>{recovered.set(run,run.title);return run.title;};
  if(!r || r.planFile!=='iteration-plan.md' || !Number.isSafeInteger(r.planRevision) || !/^[a-f0-9]{64}$/.test(r.planSha256||'') ||
      !/^[a-f0-9]{64}$/.test(r.planSourceSha256||'') || run.goal.length>250_000) return fallback();
  const anchor='来源计划 SHA-256 '+r.planSourceSha256+'；本草案修订 '+r.planRevision+'，文件 SHA-256 '+r.planSha256+'。\n'
    +'以下是用户明确采纳的下一轮待实施规划内容，不能替代现有验收和用户实际执行授权。\n';
  const start=run.goal.indexOf(anchor);
  if(start<0||run.goal.indexOf(anchor,start+anchor.length)!==-1)return fallback();
  const remaining=run.goal.slice(start+anchor.length);
  const title=/^# ([^\r\n]{1,240})(?:\r?\n|$)/.exec(remaining)?.[1]?.trim();if(!title)return fallback();
  const cuts=[remaining.length];
  for(const match of remaining.matchAll(/\n\n(?:## (?:应用交付|上一版已冻结|人工确认的验收用例|已采纳会议)|编排设置：|本次运行的人员与模型)/g)){
    if(cuts.length>=16)return fallback();
    cuts.push(match.index!);
  }
  for(const end of cuts){const raw=remaining.slice(0,end);
    for(const candidate of new Set([raw,raw.trimEnd(),raw.trimEnd()+'\n'])){
      if(createHash('sha256').update(candidate,'utf8').digest('hex')===r.planSha256){recovered.set(run,title);return title;}
    }
  }
  return fallback();
}

/** A display name, never a key for record/plan/preview selection. Keep just one project stem at any depth. */
export function editionName(project: string, change: string): string {
  const stem = clean(project).split(/\s+[—–]\s+|\s+·\s+/)[0]?.trim() || clean(project);
  if (!stem) return clean(change);
  let label = clean(change);
  if (label.startsWith(stem) && (!label.slice(stem.length) || /^[\s:：|·—–-]/.test(label.slice(stem.length))))
    label = label.slice(stem.length).replace(/^[\s:：|·—–-]+/,'');
  label = label.replace(/^V\d+\s*[:：·—–-]?\s*/i,'').replace(/[（(]待确认[)）]$/,'').trim();
  if (!label || generic.has(label) || label===clean(project)) label = '迭代优化';
  const point = Array.from(label);
  return stem + ' · ' + (point.length > 60 ? point.slice(0,59).join('')+'…' : label);
}

/** Read-only projection: resolve links solely through the recorded parent, generation and workspace;
 * never infer a relationship from filenames, titles, timestamps or a neighbour in the run list. */
export function projectLineage(current: EditionRun, runs: Record<string, EditionRun>): {title:string; parentRunTitle?:string} {
  const chain: EditionRun[] = [current];
  const seen = new Set([current.id]);
  for (let node = current; node.iteration; ) {
    const p = Object.hasOwn(runs,node.iteration.parentRunId) && runs[node.iteration.parentRunId];
    if (!p || seen.has(p.id) || p.id!==node.iteration.parentRunId || !node.workspaceRoot || p.workspaceRoot!==node.workspaceRoot ||
        !Number.isSafeInteger(node.iteration.generation) || (p.iteration?.generation ?? 1)+1!==node.iteration.generation)
      break;
    seen.add(p.id); chain.push(p); node=p;
  }
  if (chain.length===1) return {title:current.title};
  chain.reverse();
  const rootTitle = chain[0]!.title;
  let previous = rootTitle, title = rootTitle;
  for (const run of chain.slice(1)) { previous=title; title=editionName(rootTitle,legacyPlanTitle(run)); }
  return {title,parentRunTitle:previous};
}
