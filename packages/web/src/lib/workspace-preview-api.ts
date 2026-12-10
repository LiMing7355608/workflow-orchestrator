export interface WorkspacePreview {
  id: string;
  assetBase: string;
  html: string;
  expiresAt: string;
  commit: string;
}

export async function startWorkspacePreview(runId: string, nodeId: string, commit: string): Promise<WorkspacePreview> {
  const response = await fetch('/api/runs/' + encodeURIComponent(runId) + '/nodes/' + encodeURIComponent(nodeId) + '/preview', {
    method: 'POST', body: JSON.stringify({ commit }), headers: { 'Content-Type': 'application/json' },
  });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) throw new Error(data?.message ?? '本地预览暂不可用。');
  return data;
}

export function closeWorkspacePreview(id: string) {
  void fetch('/api/workspace-previews/' + encodeURIComponent(id), { method: 'DELETE', keepalive: true }).catch(() => {});
}
