import type { EnterpriseReading } from './enterprise-reading.js';
import type { PlanWorkMap, WorkPackage } from './plan-work-map.js';
export const enterpriseKinds=['user','frontend','backend','data','integration','domain','operations','qa'] as const;
export type EnterpriseKind=typeof enterpriseKinds[number];
export const enterpriseFields=['scope','scenarios','architecture','experience','rollout'] as const;
export type EnterpriseField=typeof enterpriseFields[number];
export interface EnterpriseRef { field:EnterpriseField;index:number } // zero-based in the published safe projection
export interface EnterpriseModule { kind:EnterpriseKind;title:string;refs:EnterpriseRef[];taskIds:string[] }
export const enterpriseKindLabel:Record<EnterpriseKind,string>={
 user:'用户角色与业务需求',frontend:'前端页面与交互',backend:'后端服务与业务规则',data:'数据设计与管理',integration:'接口与系统集成',
 domain:'专项方案与功能实现',operations:'部署运维与交接',qa:'质量验证与验收',
};
const norms=(s:string)=>s.normalize('NFKC').replace(/[\s\p{P}]/gu,'').toLowerCase();
const pattern:Record<Exclude<EnterpriseKind,'domain'>,RegExp>={
 user:/(用户|角色|权限|业务需求|读者|馆员|顾客|管理员|操作员|参与者|受众|使用者|工作流|场景|persona|actor|stakeholder|permission)/iu,
 frontend:/(前端|页面|界面|交互|用户操作层|UI\b|frontend|front.end|client.side|页面组件|操作体验)/iu,
 backend:/(后端|服务端|业务规则|业务逻辑|业务开发|数据处理服务|服务层|backend|server.side|business logic)/iu,
 data:/(数据层|数据库|数据模型|数据存储|数据工程|备份|恢复|报表|统计|数据治理|数据管理|数据集|持久化|database|storage|dataset|data model)/iu,
 integration:/(接口|集成|对接|API\b|互联|integration|webhook|协议)/iu,
 operations:/(发布|部署|上线|试点|培训|交接|运维|回退|交付层|安装|rollout|deployment|operations)/iu,
 qa:/(验收|测试|复验|验证|质检|QA\b|test case|acceptance|verification)/iu,
};
export const matchingKind=(kind:EnterpriseKind,source:string)=>kind==='domain'||pattern[kind].test(source);
const titleFrom=(value:string,field:EnterpriseField,index:number)=>{
 const explicit=/^([^：:]{2,30})[：:]\s*\S/u.exec(value)?.[1];
 if(explicit)return explicit;
 if(value.length<=32)return value;
 const type={scope:'功能要求',scenarios:'业务场景',architecture:'方案模块',experience:'交互要求',rollout:'发布安排'}[field];
 return type+' '+String(index+1);
};
function sourceText(e:EnterpriseReading,work:PlanWorkMap,m:EnterpriseModule){
 const ids=new Set(m.taskIds);
 return [...m.refs.map(r=>e[r.field]?.[r.index]??''),...work.tasks.filter(t=>ids.has(t.id)).flatMap(t=>[t.title,t.owner,...t.outputs,e.taskDetails.find(d=>d.id===t.id)?.objective??''])].join('\n');
}
export function validOutlineModule(e:EnterpriseReading,work:PlanWorkMap,m:EnterpriseModule){
 if(!m||typeof m.title!=='string'||!Array.isArray(m.refs)||!Array.isArray(m.taskIds)||m.refs.length>20||m.taskIds.length>36||!m.refs.every(r=>r&&typeof r==='object')||!m.taskIds.every(id=>typeof id==='string'))return false;
 if(!enterpriseKinds.includes(m.kind)||!m.title.trim()||m.title.length>70||/[\r\n<>]/u.test(m.title)||(!m.refs.length&&!m.taskIds.length))return false;
 if(!m.refs.every(r=>enterpriseFields.includes(r.field)&&Number.isSafeInteger(r.index)&&r.index>=0&&r.index<e[r.field].length)||
    !m.taskIds.every(id=>work.tasks.some(t=>t.id===id)))return false;
 if(new Set(m.refs.map(r=>r.field+':'+r.index)).size!==m.refs.length||new Set(m.taskIds).size!==m.taskIds.length)return false;
 const source=sourceText(e,work,m),title=norms(m.title);
 return title.length>=2&&norms(source).includes(title)&&matchingKind(m.kind,source);
}
function taskCategory(t:WorkPackage,e:EnterpriseReading):EnterpriseKind{
 const focus=t.title+' '+t.owner,detail=e.taskDetails.find(x=>x.id===t.id)?.objective??'';
 if(pattern.qa.test(focus)&&/(审查|验收|测试|复验|验证|QA\b|tester)/iu.test(t.owner))return 'qa';
 if(pattern.frontend.test(focus))return 'frontend';
 if(/(后端|服务端|业务开发|业务规则|业务逻辑)/iu.test(focus))return 'backend';
 if(pattern.data.test(focus))return 'data';
 if(pattern.integration.test(t.title))return 'integration';
 if(pattern.operations.test(t.title)||pattern.operations.test(t.owner))return 'operations';
 if(pattern.user.test(t.title)&&/(需求|范围|权限|角色|流程|梳理|规则)/u.test(t.title))return 'user';
 if(pattern.qa.test(t.title))return 'qa';
 if(pattern.backend.test(detail))return 'backend';
 return 'domain';
}
function referenceCategory(field:EnterpriseField,line:string):EnterpriseKind{
 if(field==='experience')return pattern.frontend.test(line)?'frontend':'domain';
 if(field==='rollout')return 'operations'; // source field is explicitly release/rollback
 if(field==='scope'||field==='scenarios')return 'user'; // source fields are explicitly business needs/scenarios
 // Label first: if a module says multiple things, use the declared name.
 const text=line.replace(/[：:].*$/u,'');
 for(const k of ['frontend','backend','data','integration','operations','qa','user'] as const)if(pattern[k].test(text))return k;
 for(const k of ['frontend','backend','data','integration','operations','qa'] as const)if(pattern[k].test(line))return k;
 return 'domain';
}
/** Compose a complete, non-duplicating index. Unrecognised work remains visible by exact task title,
 * rather than assuming every project is a website. Model hints are read-only and source-bound. */
export function enterpriseModules(e:EnterpriseReading,work:PlanWorkMap){
 const modules:EnterpriseModule[]=[],assigned=new Set<string>(),used=new Set<string>();
 const append=(m:EnterpriseModule)=>{
  const refs=m.refs.filter(r=>!used.has(r.field+':'+r.index)),taskIds=m.taskIds.filter(id=>!assigned.has(id));
  if(!refs.length&&!taskIds.length)return;
  refs.forEach(r=>used.add(r.field+':'+r.index));taskIds.forEach(id=>assigned.add(id));modules.push({...m,refs,taskIds});
 };
 for(const m of Array.isArray(e.outline)?e.outline:[])if(validOutlineModule(e,work,m))append(m);
 // Legacy reports can also expose roles actually named in business material, without mistaking the Agent owner for an end user.
 const rolePrefix=/^(普通用户|读者|馆员|运营负责人|负责人|系统管理员|管理员|教师|学生|访客|顾客|采购员|审核员|配送员|客服|操作员|研究人员|医生|护士)(?=权限|入口|角色|[：:]|找书|查找|检索|办理|查看|登录|管理|提交|核对|使用|的)/u;
 const roles=new Map<string,EnterpriseRef[]>();for(const field of ['scope','scenarios'] as const)e[field].forEach((value,index)=>{
   if(used.has(field+':'+index))return;const name=rolePrefix.exec(value)?.[1];if(!name)return;const refs=roles.get(name)??[];refs.push({field,index});roles.set(name,refs);
 });for(const [title,refs] of roles)append({kind:'user',title,refs,taskIds:[]});
 for(const t of work.tasks)if(!assigned.has(t.id))append({kind:taskCategory(t,e),title:t.title,refs:[],taskIds:[t.id]});
 // Scope and scenarios already have their own full headings in the body. Only separately
 // described architecture/experience are added here; no text invented to fill a category.
 e.architecture.forEach((value,index)=>{const field='architecture' as const;if(used.has(field+':'+index))return;append({kind:referenceCategory(field,value),title:titleFrom(value,field,index),refs:[{field,index}],taskIds:[]});});
 const interaction=e.experience.flatMap((_,index)=>used.has('experience:'+index)?[]:[{field:'experience' as const,index}]);if(interaction.length)append({kind:modules.some(m=>m.kind==='frontend')?'frontend':'domain',title:'界面与交互要求',refs:interaction,taskIds:[]});
 return enterpriseKinds.map(kind=>({kind,title:enterpriseKindLabel[kind],modules:modules.filter(m=>m.kind===kind)})).filter(g=>g.modules.length);
}
