import type {IterationReceipt,ReviewMonitorEvent,ReviewMonitorKind} from '../../lib/iteration-review';
import './review-receipts.css';

const labels:Record<ReviewMonitorKind,string>={
  accepted:'工作台已接单',checking:'核对客户端配置',dispatched:'已交给客户端',client_started:'客户端已启动',client_activity:'客户端有活动',
  list:'列出签收文件',search:'检索签收快照',read:'读取签收代码',public_output:'收到公开输出',public_note:'模型公开反馈',
  returned:'客户端已返回',validating:'核对答复与计划书',completed:'结果已保存',failed:'未采纳本次结果',cancelled:'已终止',interrupted:'已中断'
};
export const eventLabel=(e:ReviewMonitorEvent)=>labels[e.kind]+(e.kind==='public_output'&&e.chars?` · ${e.chars.toLocaleString()} 字符`:e.count&&e.count>1?` · ${e.count} 次`:'');
const fmt=(s:string)=>new Date(s).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false});
export function reviewHint(r:IterationReceipt,active:boolean){
 if(!active)return '';
 const m=r.monitor?.find(x=>x.requestId===(r.activeRequestId??r.id));
 const e=m?.events.at(-1);
 if(!e)return '等待过程回执';
 if(e.kind==='dispatched'||e.kind==='client_started')return '等待客户端回报';
 return eventLabel(e);
}
export function ReviewReceiptPanel({receipt,id}:{receipt:IterationReceipt;id:string}){
 const records=receipt.monitor??[];
 return <section id={id} className="ir-receipt-panel" aria-label="审查回执" data-review-receipts>
   <div className="ir-receipt-title">调用回执</div>
   {records.length?[...records].reverse().map((r,i)=>{
     const order=records.length-i,events=r.events;
     const list=<ol>{events.map(e=><li key={e.kind}><time dateTime={e.at}>{fmt(e.at)}</time><span>{eventLabel(e)}{e.note&&<q>{e.note}</q>}</span></li>)}</ol>;
     return i===0?<div key={r.requestId}>{records.length>1&&<b>第 {order} 次调用</b>}{list}</div>:
       <details key={r.requestId}><summary>第 {order} 次调用</summary>{list}</details>;
   }):<><ol><li><time>{fmt(receipt.createdAt)}</time><span>审查已登记</span></li>
       {receipt.status!=='running'&&<li><time>{fmt(receipt.updatedAt)}</time><span>记录状态：{({completed:'已完成',failed:'失败',interrupted:'中断',cancelled:'终止'})[receipt.status]}</span></li>}</ol>
       <small>这条历史记录未保存过程回执。</small></>}
   {receipt.incomplete?.partial?.assistantMessage&&<p>未采纳的公开答复：<q>{receipt.incomplete.partial.assistantMessage}</q></p>}
 </section>;
}
