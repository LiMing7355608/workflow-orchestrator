import { ArrowRight, Compass } from 'lucide-react';
import { Link } from 'react-router-dom';
import { buttonStyles } from '../components/ui/Button';
import { Card } from '../components/ui/Card';
import { EmptyState } from '../components/ui/EmptyState';
import { usePageTitle } from '../lib/use-page-title';

export function NotFoundPage() {
  usePageTitle('页面未找到');

  return (
    <div className="mx-auto max-w-[720px] px-6 py-16 max-[900px]:px-4">
      <Card>
        <EmptyState
          icon={Compass}
          title="找不到这个页面"
          description="链接可能已过期。若要继续查看任务，请从运行记录重新打开。"
          action={
            <div className="flex flex-wrap justify-center gap-2">
              <Link className={buttonStyles({ size: 'sm' })} to="/runs">
                查看运行记录 <ArrowRight aria-hidden="true" className="size-3.5" />
              </Link>
              <Link className={buttonStyles({ size: 'sm', variant: 'secondary' })} to="/">
                返回工作台
              </Link>
            </div>
          }
        />
      </Card>
    </div>
  );
}
