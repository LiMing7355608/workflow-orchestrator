/** The persisted journal may contain old provider envelopes. Present only the
 * public reply/finding schema; never dump unrecognized objects into the DOM or clipboard. */
export interface ReplyItem {text:string; action?:string; nodeIds:string[]}
export interface ReplySection {label:string; items:ReplyItem[]}
export interface CustomerReply {title?:string; summary:string; sections:ReplySection[]; incomplete?:boolean; structured:boolean; verdict?:string}
const obj=(v:unknown):Record<string,unknown>=>v && typeof v==='object' && !Array.isArray(v)?v as Record<string,unknown>:{};
function clean(value:unknown):string{
  if(typeof value!=='string')return '';
  return value.replace(/<(think|thinking|reasoning|analysis)(?:\s[^>]*)?>[\s\S]*?(?:<\/\1\s*>|$)/gi,'').trim();
}
const one=(...values:unknown[])=>values.map(clean).find(Boolean)??'';
function asItem(v:unknown):ReplyItem|null{
  const r=obj(v);
  const text=one(typeof v==='string'?v:null,r.text,r.issue,r.title,r.message,r.description,r.suggestion,r.recommendation);
  if(!text)return null;
  const action=one(r.suggestion,r.recommendation,r.fix,r.revision);
  const ids=Array.isArray(r.nodeIds)?r.nodeIds:[r.nodeId];
  return {text,action:action && action!==text?action:undefined,nodeIds:ids.filter((i):i is string=>typeof i==='string'&&/^[\w.:-]{1,100}$/.test(i))};
}
export function customerReply(value:string):CustomerReply{
  const cleaned=clean(value);
  let s=cleaned.replace(/^\x60\x60\x60(?:json)?\s*/i,'').replace(/\s*\x60\x60\x60$/,'').trim();
  const fenced=/\x60\x60\x60json\s*([\s\S]*?)(?:\x60\x60\x60|$)/i.exec(cleaned);
  if(fenced && /"(?:findings|summary|thinking|reasoning|analysis|tool_calls|rawInput)"\s*:/.test(fenced[1]??''))s=(fenced[1]??'').trim();
  if(!s.startsWith('{')){
    const pos=s.indexOf('{'); if(pos>=0 && /"(?:findings|thinking|reasoning|tool_calls)"\s*:/.test(s.slice(pos)))s=s.slice(pos);
  }
  if(!/^[{[]/.test(s) || (/^\[/.test(s) && !/^\[\s*(?:\{|\])/.test(s)))return {structured:false,summary:cleaned,sections:[]};
  let parsed:unknown;try{parsed=JSON.parse(s);}catch{return {structured:true,incomplete:true,summary:'',sections:[]};}
  const r=obj(parsed), sections:ReplySection[]=[];
  // Older journals may store a whole provider reply. Only accept known public message blocks.
  if(r.type==='assistant' || r.role==='assistant'){
    const body=obj(r.message).content??r.content;
    const visible=typeof body==='string'?clean(body):Array.isArray(body)?body.filter(b=>obj(b).type==='text' && obj(b).thought!==true && obj(b).thinking!==true).map(b=>clean(obj(b).text)).filter(Boolean).join('\n\n'):'';
    if(visible)return customerReply(visible);
  }
  const add=(label:string,items:unknown[])=>{const rendered=items.map(asItem).filter((x):x is ReplyItem=>x!==null);if(rendered.length)sections.push({label,items:rendered});};
  const findings=Array.isArray(r.findings)?r.findings:null;
  if(findings){
    const group=(f:unknown)=>{const level=obj(f).severity;return ['required','critical','high','blocker','error'].includes(String(level))?'必须修改':['suggestion','low','info'].includes(String(level))?'改进建议':'审查意见';};
    for(const label of ['必须修改','审查意见','改进建议'])add(label,findings.filter(f=>group(f)===label));
  }
  if(Array.isArray(r.suggestions))add('其他建议',r.suggestions);
  const nodes=Array.isArray(r.nodes)?r.nodes:Array.isArray(obj(r.dag).nodes)?obj(r.dag).nodes as unknown[]:null;
  if(nodes)add('任务安排',nodes.map(n=>({text:one(obj(n).title,obj(n).name),suggestion:obj(n).description,nodeIds:[]})));
  const verdict=({approved:'通过',rejected:'未通过',needs_revision:'需修改',changes_requested:'需修改'} as Record<string,string>)[String(r.verdict??'')];
  const summary=one(r.summary,r.conclusion,r.answer,r.response,typeof r.result==='string'?r.result:'');
  return {structured:true,title:findings || verdict?'审查结论': nodes?'任务方案':one(r.title)||'模型回复',
    summary:summary || (findings && !findings.length?'本次审查没有提出修改意见。':!sections.length && !verdict?'没有可展示的公开正文。':''),
    verdict,sections};
}
export function readableCopy(r:CustomerReply,nodeName:(id:string)=>string){
  return [r.title,r.verdict,r.summary,...r.sections.flatMap(s=>[s.label,...s.items.map((i,n)=>
    (n+1)+'. '+i.text+(i.action?'\n建议：'+i.action:'')+(i.nodeIds.length?'\n涉及任务：'+i.nodeIds.map(nodeName).join('、'):''))])].filter(Boolean).join('\n\n');
}
