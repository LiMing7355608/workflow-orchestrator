import { createHash } from 'node:crypto';
import type { MeetingArchiveKind,MeetingArchivePublication } from '../../core/src/meeting-archive.js';
import { publishedMeetingReport } from '../../core/src/meeting-report-bytes.js';
import type { FocusedReview } from './meeting-delivery.js';
import { technicalReview } from './meeting-delivery.js';

export const archiveNames:Record<MeetingArchiveKind,string>={plan:'project-plan.html',spec:'solution.md',review:'review-report.html',handoff:'handoff.json'};
export const archiveKinds=Object.keys(archiveNames) as MeetingArchiveKind[];
export const sha=(text:string|Buffer)=>createHash('sha256').update(text).digest('hex');
export interface ArchiveCandidate {meetingId:string;publication:MeetingArchivePublication;contents:Record<MeetingArchiveKind,string>}
const escape=(s:string)=>s.replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]!));
const plain=(s:string)=>escape(s.replace(/\\([\\`*_\[\]<>|~])/gu,'$1'));
const cells=(s:string)=>s.trim().replace(/^\|\s*|\s*\|$/g,'').split(/(?<!\\)\|/u).map(s=>plain(s.trim()));
/** Render only the bounded generated document syntax. Model text is always escaped; no
 * active HTML, links, images, remote resources or arbitrary scripts. Explicit heading hierarchy. */
export function archiveHtml(title:string,markdown:string,subtitle:string):string{
 const lines=markdown.replace(/\r\n?/g,'\n').split('\n'),body:string[]=[],index:Array<{id:string;text:string;depth:number}>=[];
 let i=0;
 while(i<lines.length){
  const line=lines[i]!,head=/^(#{1,6})\s+(.+)$/u.exec(line);
  if(!line.trim()){i++;continue;}
  if(head){const depth=head[1]!.length,id='section-'+(index.length+1),text=plain(head[2]!);index.push({id,text,depth});body.push('<h'+depth+' id="'+id+'">'+text+'</h'+depth+'>');i++;continue;}
  if(line.trim().startsWith('|')&&i+1<lines.length&&/^\s*\|\s*:?[- ]+/.test(lines[i+1]!)){
   const heads=cells(line);i+=2;const rows:string[]=[];
   while(i<lines.length&&lines[i]!.trim().startsWith('|')){rows.push('<tr>'+cells(lines[i++]!).map(s=>'<td>'+s+'</td>').join('')+'</tr>');}
   body.push('<div class="table"><table><thead><tr>'+heads.map(s=>'<th>'+s+'</th>').join('')+'</tr></thead><tbody>'+rows.join('')+'</tbody></table></div>');continue;
  }
  const bullet=/^\s*(?:[-*]|\d+\.)\s+/u;
  if(bullet.test(line)){
   const ordered=/^\s*\d+\./u.test(line),tag=ordered?'ol':'ul',items:string[]=[];
   while(i<lines.length&&bullet.test(lines[i]!)&&/^\s*\d+\./u.test(lines[i]!)===ordered)items.push('<li>'+plain(lines[i++]!.replace(bullet,''))+'</li>');
   body.push('<'+tag+'>'+items.join('')+'</'+tag+'>');continue;
  }
  if(/^>\s*/u.test(line)){body.push('<blockquote>'+plain(line.replace(/^>\s*/u,''))+'</blockquote>');i++;continue;}
  const paragraph:string[]=[line];i++;
  while(i<lines.length&&lines[i]!.trim()&&!/^(?:#{1,6}\s|\s*\||>\s|\s*(?:[-*]|\d+\.)\s)/u.test(lines[i]!))paragraph.push(lines[i++]!);
  body.push('<p>'+paragraph.map(plain).join('<br>')+'</p>');
 }
 const lead=body[0]?.startsWith('<h1 ')?body.shift()??'':'';
 const toc=index.length>1?'<nav><strong>章节目录</strong><ol>'+index.filter(h=>h.depth>1).map(h=>'<li class="level-'+h.depth+'"><a href="#'+h.id+'">'+h.text+'</a></li>').join('')+'</ol></nav>':'';
 return '<!doctype html>\n<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; base-uri \'none\'; form-action \'none\'"><title>'+escape(title)+'</title><style>html{background:#eef2f6;color:#243749;font:16px/1.75 system-ui,Microsoft YaHei,sans-serif}body{margin:0}main{max-width:64rem;margin:24px auto;background:#fff;border:1px solid #dce5eb;border-radius:12px;padding:32px clamp(18px,4vw,54px);box-sizing:border-box}header{font-size:13px;color:#50708a;border-bottom:1px solid #dbe4ed;padding-bottom:10px}h1{font-size:30px;line-height:1.35;margin:20px 0;color:#1d3e58}h2{font-size:22px;border-bottom:1px solid #dce5eb;padding-bottom:7px;margin:30px 0 15px;color:#264e70}h3{font-size:18px;margin:22px 0 8px}h4,h5,h6{font-size:16px;margin:16px 0 6px;color:#355d7c}p,li{overflow-wrap:anywhere}p{max-width:44em;margin:8px 0}ul,ol{padding-left:1.4em}li{margin:5px 0}blockquote{background:#fff7e9;border-left:3px solid #b5853d;padding:8px 12px;margin:12px 0;color:#795623}nav{background:#f3f7fb;border:1px solid #dce5ed;border-radius:7px;padding:12px 16px;margin:17px 0}nav ol{list-style:none;padding:0;columns:2;column-gap:18px;font-size:13px}nav li{margin:3px 0;break-inside:avoid}.level-3{padding-left:12px}.level-4,.level-5,.level-6{padding-left:24px}a{color:#315d83;text-decoration:none}.table{overflow:auto;margin:12px 0}table{border-collapse:collapse;width:100%;font-size:14px;line-height:1.6}th,td{text-align:left;vertical-align:top;padding:9px 11px;border:1px solid #dbe4ec;overflow-wrap:anywhere}th{background:#eaf1f7}tr:nth-child(even) td{background:#f8fafc}@media(max-width:640px){main{margin:0;border:0;border-radius:0;padding:16px}nav ol{columns:1}}@media print{html,body,main{background:#fff;border:0;margin:0;padding:0;max-width:none;color:#243749}h1,h2,h3,h4{break-after:avoid}tr{break-inside:avoid}thead{display:table-header-group}}@page{size:A4;margin:18mm}</style></head><body><main><header>'+escape(subtitle)+'</header>' +lead+toc+body.join('\n')+'</main></body></html>\n';
}
function reviewMarkdown(title:string,review:FocusedReview,outcome:MeetingArchivePublication['outcome']){
 const open=new Set(review.openIssueIds??[]),issues=review.issues??[];
 const esc=(s:string)=>s.replace(/[\r\n]+/gu,' ');
 return ['# '+esc(title)+' · 复核报告','> '+(outcome==='formal'?'本轮方案具备正式交接条件，开发与成品验收仍未执行。':'有条件交付，尚未满足的条件不得视为已经批准。'),
  '## 复核范围与有效回执',
  ...review.reviewers.map(name=>{const r=review.reviews.find(r=>r.author===name);return '- '+esc(name)+'：'+(r?.approach?'已返回独立意见。':'未取得有效独立意见。');}),
  '## 关键争议与复验',
  ...(issues.length?issues.flatMap(issue=>{
    const checks=review.checks.filter(c=>c.issueId===issue.id);
    return ['### '+esc(issue.title),'- 影响：'+({blocking:'阻断',material:'重要',minor:'一般'}[issue.impact]||issue.impact),
      '- 问题：'+esc(issue.question),'- 本轮状态：'+(open.has(issue.id)?'待确认或验证':'已在本轮方案核对'),
      ...(issue.input?['- 人工裁决：'+esc(issue.input)]:[]),
      ...checks.map(c=>'- '+esc(c.by)+' · '+(c.verdict==='addressed'?'已处理':'仍待确认')+'：'+esc(c.explanation)+(c.taskIds.length?'（对应任务：'+c.taskIds.join('、')+'）':'')),
      ...review.investigations.filter(r=>r.issueId===issue.id).map(r=>'- '+esc(r.by)+' · 核查：'+esc(r.analysis)+'。建议修订：'+esc(r.revision)),
      ...(!checks.length?['- 尚无独立复验记录。']:[])];
  }):['本轮没有登记结构化争议；不代表项目已经通过成品验收。']),
  ...(review.warnings.length?['## 交付限制',...review.warnings.map(s=>'- '+esc(s))]:[]),
  '## 依据','完整执行规格与机器复核记录保留在同目录 solution.md 和 handoff.json 中。'].join('\n\n');
}
export function makeArchiveCandidate(input:{meetingId:string;title:string;revision:number;round:number;outcome:'formal'|'conditional';report:string;reading:string;review:FocusedReview}):ArchiveCandidate{
 const spec=publishedMeetingReport(input.report),publication={revision:input.revision,round:input.round,outcome:input.outcome,reportSha256:sha(spec),publishedAt:new Date().toISOString()};
 const subtitle=(input.reading.includes('示例回放')?'示例回放 · ':'')+'第 '+input.round+' 轮 · 修订 '+input.revision+' · '+(input.outcome==='formal'?'正式出版 · 计划，非成品验收':'有条件交付 · 尚未正式批准');
 return {meetingId:input.meetingId,publication,contents:{plan:archiveHtml(input.title+' · 项目计划书',input.reading,subtitle),
  spec,review:archiveHtml(input.title+' · 复核报告',reviewMarkdown(input.title,input.review,input.outcome),subtitle),handoff:JSON.stringify(technicalReview(input.review),null,2)+'\n'}};
}
