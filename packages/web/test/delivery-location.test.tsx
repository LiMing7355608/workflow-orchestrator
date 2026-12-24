import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { DeliveryLocation } from '../src/components/run/DeliveryLocation';
const render=(published:boolean,dir:string)=>renderToStaticMarkup(<DeliveryLocation path={dir} runId="qa-run" published={published}/>);
it('keeps the full native location under a disclosure and never calls an unintegrated directory a release',()=>{
  const old=render(false,'C:\\product\\workflow-output\\旧项目');
  expect(old).toContain('待集成');expect(old).toContain('>qa-run<');expect(old).toContain('旧项目');
  expect(old).not.toContain('<details open');expect(old).toContain('复制完整交付路径');
  const modern=render(false,'D:\\output\\farm-a93f7190f13b');
  expect(modern).toContain('>farm-a93f7190f13b<');
  expect(modern).toContain('此目录用于正式交付');
});
it('distinguishes the declared project version from the orchestrator revision',()=>{
  const asset={id:'v1.4.2-r3-4aa0e03dfd52',filename:'notekit-v1.4.2-r3-4aa0e03dfd52.zip',sourceVersion:'1.4.2'};
  const html=renderToStaticMarkup(<DeliveryLocation runId="qa-run" path={'D:\\output\\releases\\'+asset.id} published delivery={{revision:'abc',artifact:asset,fileCount:5,files:[],removed:[]}}/>);
  expect(html).toContain('5 个源文件');expect(html).toContain('项目声明版本：1.4.2');expect(html).toContain(asset.id);
  expect(render(true,'D:\\output\\V1')).toContain('未记录项目声明版本');
});
