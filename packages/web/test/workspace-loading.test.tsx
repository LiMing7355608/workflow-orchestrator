import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { WorkspaceLoading } from '../src/components/ui/WorkspaceLoading';
import { Notice } from '../src/components/ui/Workspace';
import { workflowOrbitSvg } from '../src/lib/workflow-loader';

describe('workspace loading feedback', () => {
  it('announces the real operation without a fake percentage and uses the shared orbit', () => {
    const html = renderToStaticMarkup(<WorkspaceLoading label="正在打开运行…" />);
    expect(html).toContain('role="status"');
    expect(html).toContain('正在打开运行…');
    expect(html).toContain('alt="" aria-hidden="true"');
    expect(html).not.toContain('progressbar');
    expect(html).toContain(encodeURIComponent(workflowOrbitSvg));
    expect(html).toContain('class="workspace-loading-mark"');
    expect(html.match(/<img /g)).toHaveLength(1);
    expect(html).toContain('class="agent-mood" data-mood="running"');
    expect(html).toContain('data-workspace-loading');
    expect(html.match(/role="status"/g)).toHaveLength(1);
    expect(workflowOrbitSvg).toContain('prefers-reduced-motion:reduce');
    expect(workflowOrbitSvg).toContain('animation:none');
  });
  it('uses the orbit only for loading notices and retains the error alert', () => {
    expect(renderToStaticMarkup(<Notice tone="loading">正在读取方案…</Notice>)).toContain('data:image/svg+xml');
    const error = renderToStaticMarkup(<Notice tone="error">无法读取方案</Notice>);
    expect(error).toContain('role="alert"');
    expect(error).not.toContain('data:image/svg+xml');
  });
});
