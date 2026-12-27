import { ArrowRight, ChevronRight, ListChecks } from 'lucide-react';
import type { MeetingView } from '../../types/operations';
import { Badge } from '../ui/Badge';
import { Button } from '../ui/Button';
import { Card } from '../ui/Card';
import { decisionDesk } from './decision-desk';

export function MeetingDecisionDesk({room,onReview,onAdjudicate}:{room:MeetingView;onReview:()=>void;onAdjudicate:()=>void}) {
  const desk = decisionDesk(room);
  if (!desk.review && !desk.adjudicate && !room.reportOutcome && !desk.stale) return null;
  return <Card className="meeting-decision-overview" aria-label="当前会议决策摘要">
    <details className="meeting-decision-fold">
    <summary className="meeting-decision-title"><ListChecks aria-hidden="true" size={16} /><h2>当前决策</h2>
      {desk.round != null && <span className="text-xs text-muted">第 {desk.round} 轮</span>}
      <Badge dot tone={desk.agreed ? 'green' : 'amber'}>{desk.stale ? '旧结论待复核' : desk.adjudicate ? '待人工裁决' : desk.agreed ? '已达共识' : '尚未达成共识'}</Badge>
      <span className="meeting-decision-receipts">{desk.open.length ? desk.open.length + ' 项争议 · ' : ''}查看依据<ChevronRight size={14} aria-hidden /></span>
    </summary>
    <div className="meeting-decision-columns">
      <section><h3 className="font-semibold text-ink">{desk.stale ? '上次复核记录' : '争议与依据'}{desk.open.length ? ' · '+desk.open.length : ''}</h3>
        {!desk.open.length ? <p className="mt-1 text-muted">{desk.agreed ? '本轮没有待决争议。' : '暂无结构化争议记录。'}</p> :
          <ul className="mt-1 space-y-1">{desk.open.slice(0,3).map((q,i)=><li key={i}><details>
            <summary className="cursor-pointer break-words text-ink">{q.title}</summary>
            <div className="space-y-1 border-l border-line pl-3 text-muted">
              {q.detail && <p>{q.detail}</p>}{q.sources.length ? q.sources.map((s,j)=><p key={j}><strong>{s.label}：</strong>{s.text}</p>) : <p>尚无关联依据。</p>}
            </div></details></li>)}</ul>}
        {desk.open.length>3 && <Button size="sm" variant="secondary" className="mt-2" onClick={onReview}>查看全部 {desk.open.length} 项<ArrowRight size={14} aria-hidden="true" /></Button>}
        {desk.confirmed.length>0 && <details className="mt-2 text-muted"><summary className="cursor-pointer">已通过复验 · {desk.confirmed.length} 项</summary><ul className="mt-1 list-disc pl-4">{desk.confirmed.map((item,i)=><li key={i}>{item}</li>)}</ul></details>}
      </section>
      <section className="meeting-decision-next"><h3 className="font-semibold text-ink">下一步{desk.pendingCount ? ' · '+desk.pendingCount+' 项待答' : ''}</h3>
        <p className="my-1 break-words text-muted">{desk.next}</p>
        <Button size="sm" variant="secondary" onClick={desk.adjudicate ? onAdjudicate : onReview}>{desk.adjudicate ? '查看待裁决问题' : '查看方案与复核记录'}<ArrowRight size={14} aria-hidden="true" /></Button>
      </section>
    </div>
    </details>
  </Card>;
}