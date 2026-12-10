import { ModelProviderPanel } from '../components/agents/ModelProviderPanel';
import { PageHeading } from '../components/ui/Workspace';
import { usePageTitle } from '../lib/use-page-title';
import './tooling-surfaces.css';

export function ModelSettingsPage() {
  usePageTitle('模型设置');
  return <div className="studio-page max-w-[1030px]">
    <PageHeading title="模型设置" detail="管理网页 API，核对模型目录和实际回复。" />
    <ModelProviderPanel />
    <details className="studio-disclosure mt-4">
      <summary className="cursor-pointer font-medium">书生·端砚接入填写示例</summary>
      <dl className="settings-help mt-3">
        <dt>接口协议</dt><dd>OpenAI Chat Completions</dd>
        <dt>服务地址</dt><dd><code>https://discovery-api.intern-ai.org.cn/v1</code></dd>
        <dt>API 密钥</dt><dd>从端砚的 TokenPlan「API Key」页面创建。</dd>
        <dt>默认模型 ID</dt><dd>读取模型目录后选择，或填写端砚文档列出的模型 ID。</dd>
      </dl>
      <a href="https://discovery.intern-ai.org.cn/token-plan/home?dockey=07-agent-tools.md" target="_blank" rel="noreferrer"
        className="mt-3 inline-block text-accent underline">书生·端砚接入文档</a>
    </details>
  </div>;
}
