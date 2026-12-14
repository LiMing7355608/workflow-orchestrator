export interface WorkspacePreview {
  id: string;
  assetBase: string;
  html: string;
  expiresAt: string;
  commit: string;
  revision?: string;
}

export class PreviewVersionError extends Error {}

export async function startWorkspacePreview(runId: string, nodeId: string, commit: string, revision?: string): Promise<WorkspacePreview> {
  const response = await fetch('/api/runs/' + encodeURIComponent(runId) + '/nodes/' + encodeURIComponent(nodeId) + '/preview', {
    method: 'POST', body: JSON.stringify({ commit, revision }), headers: { 'Content-Type': 'application/json' },
  });
  const data = await response.json().catch(() => null);
  if (response.status === 409) throw new PreviewVersionError('已发布版本不可用，请重新核对交付档案。');
  if (!response.ok || !data) throw new Error(data?.message ?? '本地预览暂不可用。');
  if (!/^[a-f0-9]{48}$/.test(data.id) || typeof data.assetBase !== 'string' ||
      !data.assetBase.endsWith('/' + data.id + '/')) throw new Error('本地预览地址无效。');
  if (data.commit !== commit || (revision !== undefined && data.revision !== revision)) {
    closeWorkspacePreview(data.id);
    throw new PreviewVersionError('交付版本已变化，请从档案重新选择。');
  }
  if (typeof data.html !== 'string' || !(Date.parse(data.expiresAt) > Date.now())) {
    closeWorkspacePreview(data.id);
    throw new Error('本次预览不可用或已过期，请重试。');
  }
  return data;
}

export function closeWorkspacePreview(id: string) {
  void fetch('/api/workspace-previews/' + encodeURIComponent(id), { method: 'DELETE', keepalive: true }).catch(() => {});
}
