import { useState } from 'react';
import { CircleCheck, CircleAlert, FolderSearch, Info } from 'lucide-react';
import { fetchWorkspaceReadiness, type WorkspaceReadiness } from '../../lib/api';
import { Button } from '../ui/Button';

export function WorkspaceReadinessPanel({ root, disabled, onBlocked }: {
  root: string; disabled: boolean; onBlocked: (root: string, blocked: boolean) => void;
}) {
  const [result, setResult] = useState<WorkspaceReadiness | null>();
  const [busy, setBusy] = useState(false);
  async function inspect() {
    setBusy(true);
    const next = await fetchWorkspaceReadiness(root);
    setResult(next);
    if (next) onBlocked(root, next.checks.some(check => check.status === 'blocked'));
    setBusy(false);
  }
  return <section className="mt-2 rounded-xl bg-subtle/65 p-2.5 text-xs" aria-label="项目环境预检">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <span className="flex items-center gap-1.5 font-medium"><FolderSearch className="size-4 text-accent" aria-hidden="true" />项目环境预检</span>
      <Button type="button" size="sm" variant="secondary" disabled={disabled || busy} onClick={() => void inspect()}>
        {busy ? '检查中…' : result ? '重新检查' : '检查环境'}
      </Button>
    </div>
    <div aria-live="polite" className="mt-1 space-y-1.5 leading-5 text-muted">
      {result === null && <p>暂时无法检查，不能确认环境就绪。</p>}
      {result === undefined && <p>检查目录访问、运行时、依赖锁文件与测试入口。不安装依赖，不运行项目命令。</p>}
      {result && <><p>这是静态检查，不等同于开跑或通过验收。</p><ul className="space-y-1.5">
        {result.checks.map(check => {
          const Icon = check.status === 'observed' ? CircleCheck : check.status === 'blocked' ? CircleAlert : Info;
          return <li key={check.label} data-workspace-check={check.status} className="flex items-start gap-1.5 [overflow-wrap:anywhere]">
            <Icon aria-hidden="true" className={'mt-0.5 size-3.5 shrink-0 ' + (check.status === 'blocked' ? 'text-danger' : check.status === 'observed' ? 'text-success' : 'text-accent')}/>
            <span><strong className="text-ink">{check.label}：</strong>{check.detail}</span>
          </li>;
        })}
      </ul></>}
    </div>
  </section>;
}
