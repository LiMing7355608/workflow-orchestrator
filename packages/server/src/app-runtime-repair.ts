const phases = {
  prepare: '准备交付快照',
  install: '安装项目依赖',
  backend: '启动后端',
  frontend: '启动前端',
  preview: '检查页面是否就绪',
} as const;

const kinds = {
  static: '静态应用',
  vite: 'Vite 前端',
  fastapi: 'FastAPI 后端',
  fullstack: '前后端应用',
  unsupported: '尚未识别的应用类型',
} as const;

/** A repair request is built from server-owned facts, never copied from stdout. */
export function runtimeRepairGoal(input: {
  runId: string;
  commit: string;
  kind: keyof typeof kinds;
  phase: keyof typeof phases;
  code?: number;
}): string {
  const runId = /^[-_a-zA-Z0-9]{1,128}$/.test(input.runId) ? input.runId : '未知';
  const commit = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/i.test(input.commit) ? input.commit : '未知';
  const code = typeof input.code === 'number' && Number.isSafeInteger(input.code) &&
    input.code >= 0 && input.code <= 0xffffffff ? `（退出码 ${input.code}）` : '';
  return [
    '修复上次交付的应用启动问题，并再次验证。',
    `原运行：${runId}；交付提交：${commit}。`,
    `应用类型：${kinds[input.kind]}；失败阶段：${phases[input.phase]}${code}。`,
    '先对照该提交检查项目入口、依赖锁、启动配置和缺失环境变量；只在新工作区提交必要修复，不改写原运行或已交付快照。',
    '验收：用同一份新提交实际启动应用，验证页面可打开、最小用户操作可完成，并汇报验证结果。若需要私密配置，只说明配置项名称，不读取或复制密钥。',
  ].join('\n');
}
