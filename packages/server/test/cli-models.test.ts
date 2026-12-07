import { expect, it } from 'vitest';
import { parseCliModels } from '../src/cli-models.js';

it('读取 OpenCode 的 provider/model ID，跳过日志与重复项', () => {
  const output = [
    'INFO loading local configuration',
    '\x1b[32mopencode/big-pickle\x1b[0m',
    'opencode/big-pickle',
    'local/organization/model@preview',
    'D:/projects/config.json',
  ].join('\r\n');
  expect(parseCliModels('opencode', output)).toEqual([
    { id: 'opencode/big-pickle', name: 'big-pickle', group: 'opencode' },
    { id: 'local/organization/model@preview', name: 'organization/model@preview', group: 'local' },
  ]);
});

it('从 CodeBuddy CLI 的模型选项读取多行列表', () => {
  const help = [
    'Options:',
    '  --model <model>  Model for the current session. Currently supported: (hy4std,',
    '                   hy4flash-free, deepseek-v4.1-flash, hy4std)',
    '  --output-format  Format (text, json, stream-json)',
  ].join('\r\n');
  expect(parseCliModels('codebuddy', help).map(({ id }) => id)).toEqual(['hy4std', 'hy4flash-free', 'deepseek-v4.1-flash']);
  expect(parseCliModels('codebuddy', '  --model <model>  Choose a model.')).toEqual([]);
});
