import {describe,expect,it} from 'vitest';
import {renderToStaticMarkup} from 'react-dom/server';
import {dependencyOrder,type WorkPackage,type PlanWorkMap} from '../../core/src/plan-work-map';
import {PlanWorkGuide, WorkFacts} from '../src/components/meetings/PlanWorkGuide';
import {validWorkMap} from '../src/lib/visual-reading';
const node=(id:string,dependsOn:string[]=[],gate:WorkPackage['gate']='none'):WorkPackage=>({id,title:'工作'+id,stage:'首期',owner:'负责人',dependsOn,gate,outputs:['可交付成果'],checks:1,acceptance:{action:'输入书名',expected:'显示架号'}});
const map=(tasks:WorkPackage[]):PlanWorkMap=>({tasks,approach:[],rollout:[]});
describe('客户阅读版的任务依赖与交付',()=>{
  it('乱序、相互独立的根节点以及两条汇合边：最长链上每个箭头都在原规格，最长不等于耗时',()=>{
    const tasks=[node('finish',['left','right']),node('right',['start']),node('left',['start']),node('other'),node('start')],work=map(tasks);
    const graph=dependencyOrder(tasks)!;expect(graph.edges).toBe(4);expect(graph.order.at(-1)).toBe('finish');
    expect(graph.path).toHaveLength(3);graph.path.slice(1).forEach((id,i)=>expect(tasks.find(t=>t.id===id)!.dependsOn).toContain(graph.path[i]));
    const html=renderToStaticMarkup(<><WorkFacts work={work}/><PlanWorkGuide work={work}/></>);
    for(const label of ['不表示工期','工作left、工作right','必须先完成','怎么试','无上游任务','验收样例不是实测结果'])expect(html).toContain(label);
  });
  it('没有边不画箭头，也不把独立工作捏造成一条流程',()=>{
    const work=map([node('A'),node('B')]);expect(validWorkMap(work)).toBe(true);
    const html=renderToStaticMarkup(<PlanWorkGuide work={work}/>);expect(html).toContain('本轮工作之间未登记依赖');expect(html).not.toContain('class="brief-path"');expect(html).not.toContain('哪里要等多项工作');
  });
  it('拒绝未知节点、自环、循环、重复边/ID、超限模型；36 个合法节点不因显示上限丢边',()=>{
    for(const bad of [[],[node('a',['b'])],[node('a',['a'])],[node('a',['b']),node('b',['a'])],[node('a'),node('b',['a','a'])],[node('a'),node('a')],[node('<script>')]])expect(dependencyOrder(bad)).toBeUndefined();
    const full=Array.from({length:36},(_,i)=>node('T'+i,i?['T'+(i-1)]:[]));expect(validWorkMap(map(full))).toBe(true);expect(dependencyOrder(full)!.path).toHaveLength(36);
    const html=renderToStaticMarkup(<PlanWorkGuide work={map(full)}/>);expect(html).toContain('工作T35');expect(html).toContain('其余工作包及全部直接依赖');
    expect(dependencyOrder([...full,node('extra')])).toBeUndefined();
  });
  it('前置条件不从无关分支蔓延，损坏或不实的标记不当成可执行状态',()=>{
    const checked=[node('a',[],'direct'),node('b',['a'],'upstream'),node('c'),node('d',['c','b'],'upstream')];expect(validWorkMap(map(checked))).toBe(true);
    expect(validWorkMap(map(checked.map(t=>t.id==='b'?{...t,gate:'none'}:t)))).toBe(false);expect(validWorkMap(map([node('a',[],'upstream')]))).toBe(false);
    expect(validWorkMap(map([{...node('a'),checks:0}]))).toBe(false);
    const plain=map([{...node('a'),checks:0,acceptance:undefined,outputs:[]}]);const html=renderToStaticMarkup(<PlanWorkGuide work={plain}/>);expect(html).toContain('未记录验收条款');expect(html).toContain('具体产物见执行规格');expect(html).not.toContain('看验收样例');
  });
});
