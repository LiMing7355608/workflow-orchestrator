import { Link } from 'react-router-dom';
import { ModelProviderPanel } from '../components/agents/ModelProviderPanel';
import { PageHeading } from '../components/ui/Workspace';
import { buttonStyles } from '../components/ui/Button';
import { usePageTitle } from '../lib/use-page-title';
import './tooling-surfaces.css';

export function ModelSettingsPage() {
  usePageTitle('网页 API');
  return <div className="studio-page provider-page workspace-enter">
    <PageHeading title="网页 API" detail="管理远程模型接口与默认模型。" actions={
      <Link className={buttonStyles({variant:'secondary'})} to="/agents?view=clients">本机客户端</Link>
    } />
    <ModelProviderPanel />
  </div>;
}
