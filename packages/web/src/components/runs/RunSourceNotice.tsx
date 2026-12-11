import { Link, useLocation } from 'react-router-dom';
import { Button } from '../ui/Button';

export function RunSourceNotice({ source, lastReadAt, reload }: {
  source: 'checking' | 'live' | 'offline' | 'demo'; lastReadAt?: number; reload: () => void;
}) {
  const { pathname, search } = useLocation();
  const params = new URLSearchParams(search);
  if (source === 'demo') params.delete('demo');
  else params.set('demo', '1');
  const modeLink = { pathname, search: params.toString() };
  return <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted" data-run-source={source}>
    <p role="status">
      {source === 'live' ? '本地运行记录' : source === 'demo' ? '示例回放 · 只读，不是你的运行记录' :
        source === 'checking' ? (lastReadAt ? '正在更新本地记录 · 暂显示上次读取' : '正在读取本地记录…') :
        lastReadAt ? '运行记录离线 · 显示上次读取于 ' + new Date(lastReadAt).toLocaleTimeString('zh-CN', { hour12: false }) :
          '运行记录离线 · 尚未读到本地数据'}
    </p>
    {source === 'offline' && <Button size="sm" variant="secondary" onClick={reload}>重试读取</Button>}
    {(source === 'demo' || source === 'offline') && <Link className="font-medium text-accent underline underline-offset-2" to={modeLink}>
      {source === 'demo' ? '返回本地记录' : '查看示例回放'}
    </Link>}
  </div>;
}
