import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { DispatchQueue } from '../src/components/run/DispatchQueue';

const tasks = [{ id:'a', title:'工作区' }, { id:'b', title:'接口文件' }, { id:'c', title:'说明' }];
const onNode = () => {};

it('labels a draft as a prediction and links both sides of a scope conflict', () => {
  const html = renderToStaticMarkup(<DispatchQueue draft tasks={tasks} onNode={onNode}
    preview={{limit:2,occupied:[],eligible:['a','c'],waiting:[{id:'b',reason:'write',scope:'api',blocker:'a'}]}} />);
  expect(html).toContain('首批派发预览');
  expect(html).toContain('写入范围重叠 · api');
  expect(html).toContain('查看任务 · 接口文件');
  expect(html.match(/查看任务 · 工作区/g)).toHaveLength(2);
  expect(html).not.toContain('运行中');
});

it('omits empty queues and keeps a live reservation distinct from a running model', () => {
  const preview = { limit:1,occupied:[],eligible:[],waiting:[] };
  expect(renderToStaticMarkup(<DispatchQueue tasks={tasks} onNode={onNode} preview={preview} />)).toBe('');
  const html = renderToStaticMarkup(<DispatchQueue tasks={tasks} onNode={onNode}
    preview={{...preview,occupied:['b'],waiting:[{id:'c',reason:'capacity'}]}} />);
  expect(html).toContain('占用 1 / 1');
  expect(html).toContain('等待空位');
});
