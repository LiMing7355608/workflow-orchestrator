import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { TemplatePreview } from '../src/components/run/TemplatePreview';
import type { WorkflowTemplatePreview } from '../src/lib/api';

const upstream = {id:'work',title:'实现本地保存',type:'implement',rank:1,dependsOn:[],acceptance:[],deliverables:[]} as const;
const data: WorkflowTemplatePreview = {
  id:'test-template', name:'桌面工具模板', nodeCount:2, createdAt:'2026-12-13', requireDeliverables:true, revision:'b'.repeat(64),
  nodes:[
    {...upstream,dependsOn:[],acceptance:[],deliverables:[]},
    {id:'review',title:'验收结果',type:'review',rank:2,dependsOn:['work'],acceptance:['重启后仍能读取'],deliverables:[{path:'report.md'}]},
  ],
};
it('以模板原有依赖、产物与验收内容呈现，不冒充运行结果',()=>{
  const html=renderToStaticMarkup(<TemplatePreview preview={data} reload={()=>{}}/>);
  expect(html).toContain('前置任务：实现本地保存');
  expect(html).toContain('重启后仍能读取');
  expect(html).toContain('report.md');
  expect(html).toContain('未记录验收条件');
  expect(html).not.toContain('已完成');
});
it('加载中和不可用分开，读不到不展示空模板',()=>{
  const render=(preview?: WorkflowTemplatePreview|null)=>renderToStaticMarkup(<TemplatePreview preview={preview} reload={()=>{}}/>);
  expect(render()).toContain('正在读取模板');
  expect(render(null)).toContain('不能创建草案');
  expect(render(null)).not.toContain('个任务');
});