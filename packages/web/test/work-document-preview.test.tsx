import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { WorkDocumentPreview } from '../src/components/run/WorkDocumentPreview';
import { MarkdownDocument } from '../src/components/ui/MarkdownDocument';
import { readableWorkDocument } from '../src/lib/readable-work-document';
const sample='建立前后端共享约定：1) 建立 docs/api-contract.md； 2) 校验 POST /api/calculate； 3) 记录精度 16.5； 4) 生成报告； 5) 忽略 .venv。';
it('formats the screenshot-style engineering brief as a real ordered list in both entry surfaces',()=>{
 for(const component of [<WorkDocumentPreview text={sample}/>,<MarkdownDocument text={sample} title="规格" filename="spec.md"/>]) {
  const html=renderToStaticMarkup(component); expect(html.match(/<li>/g)).toHaveLength(5); expect(html).toContain('POST /api/calculate'); expect(html).toContain('16.5');
 }
 expect(renderToStaticMarkup(<WorkDocumentPreview text={sample}/>)).toContain('展开全文');
});
it('preserves markers within fenced code, inline code, links and URLs',()=>{
 const code='~~~txt\n示范：1) 原样； 2) 原样。\n~~~';
 const src='说明：1) 保留 `样例：1) x； 2) y`； 2) 查看 [说明](https://example.com)。';
 const result=readableWorkDocument(src+'\n'+code);expect(result).toContain(code);expect(result).toContain('`样例：1) x； 2) y`');expect(result).toContain('2. 查看 [说明]');
});
it('does not inject HTML or fetch embedded remote images',()=>{
 const html=renderToStaticMarkup(<WorkDocumentPreview text={'<script>alert(1)</script>\n\n![图](https://example.com/p.png)'} />);
 expect(html).not.toContain('<script'); expect(html).not.toContain('<img');
});
