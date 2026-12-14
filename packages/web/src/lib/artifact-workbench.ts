import type { DeliveryItem, DeliveryPin } from './delivery-library';

export interface ArtifactFile {
  path: string;
  bytes: number;
  kind: 'text' | 'image' | 'binary' | 'large' | 'restricted' | 'unavailable';
}

export interface ArtifactManifest extends DeliveryItem {
  runner: 'real' | 'mock';
  files: ArtifactFile[];
  removed: string[];
  previewable: boolean;
}

export type ArtifactContent = DeliveryPin & Pick<ArtifactFile, 'path' | 'bytes'> & (
  { kind: 'text'; text: string } | { kind: 'image'; dataUrl: string }
);

type Failure = { status: 'stale' | 'unsupported' | 'offline' };
export type ArtifactRead<T> = { status: 'ready'; value: T } | Failure;

export function readArtifactPin(runId: string | undefined, nodeId: string | undefined, params: URLSearchParams): DeliveryPin | null {
  const commits = params.getAll('expectedCommit'), revisions = params.getAll('expectedRevision');
  const commit = commits[0], revision = revisions[0];
  if (!runId || !nodeId || [runId, nodeId].some(id => !/^[a-z0-9][a-z0-9_.-]{0,127}$/i.test(id)) ||
      commits.length !== 1 || !commit || !/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(commit) ||
      revisions.length !== 1 || !revision || !/^[a-z0-9][a-z0-9_.-]{0,127}$/i.test(revision)) return null;
  return { runId, nodeId, commit, revision };
}

// No fallback to a working tree, latest delivery, guessed path or sample body.
async function read<T extends DeliveryPin>(pin: DeliveryPin, file?: ArtifactFile, signal?: AbortSignal): Promise<ArtifactRead<T>> {
  const base = '/api/runs/' + encodeURIComponent(pin.runId) + '/nodes/' + encodeURIComponent(pin.nodeId) + '/published-files';
  const params = new URLSearchParams({ expectedCommit: pin.commit, expectedRevision: pin.revision });
  if (file) params.set('path', file.path);
  try {
    const timeout = AbortSignal.timeout(12_000);
    const response = await fetch(base + (file ? '/content?' : '?') + params, {
      cache: 'no-store', signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    if ([400, 404, 409].includes(response.status)) return { status: 'stale' };
    if (response.status === 403 || response.status === 422) return { status: 'unsupported' };
    if (!response.ok) return { status: 'offline' };
    const value: T = await response.json();
    if (!value || value.runId !== pin.runId || value.nodeId !== pin.nodeId ||
        value.commit !== pin.commit || value.revision !== pin.revision) return { status: 'stale' };
    return { status: 'ready', value };
  } catch {
    return { status: 'offline' };
  }
}

const kinds = new Set(['text', 'image', 'binary', 'large', 'restricted', 'unavailable']);
const validPath = (path: unknown) => typeof path === 'string' && path.length > 0;

export async function readManifest(pin: DeliveryPin): Promise<ArtifactRead<ArtifactManifest>> {
  const result = await read<ArtifactManifest>(pin);
  if (result.status !== 'ready') return result;
  const m = result.value;
  if (typeof m.runTitle !== 'string' || typeof m.nodeTitle !== 'string' ||
      !['real', 'mock'].includes(m.runner) || typeof m.previewable !== 'boolean' ||
      !Array.isArray(m.files) || m.files.length !== m.fileCount ||
      !Array.isArray(m.removed) || m.removed.length !== m.removedCount || m.fileCount + m.removedCount > 512 ||
      !m.removed.every(validPath) || m.files.some(f =>
        !validPath(f?.path) || !kinds.has(f.kind) || !Number.isSafeInteger(f.bytes) || f.bytes < 0) ||
      (m.previewable && !m.files.some(f => f.path === 'index.html' && f.kind === 'text' && f.bytes > 0)) ||
      new Set([...m.removed, ...m.files.map(f => f.path)]).size !== m.fileCount + m.removedCount) {
    return { status: 'unsupported' };
  }
  return result;
}

export async function readArtifact(pin: DeliveryPin, file: ArtifactFile, signal?: AbortSignal): Promise<ArtifactRead<ArtifactContent>> {
  if (file.kind !== 'text' && file.kind !== 'image') return { status: 'unsupported' };
  const result = await read<ArtifactContent>(pin, file, signal);
  if (result.status !== 'ready') return result;
  const c = result.value;
  if (c.path !== file.path || c.bytes !== file.bytes || c.kind !== file.kind) return { status: 'stale' };
  // Never mount server-supplied URLs, SVG documents or HTML as an image.
  if (c.kind === 'image' ? typeof c.dataUrl !== 'string' || !/^data:image\/(?:png|jpeg|gif|webp|avif);base64,[A-Za-z0-9+/]+=*$/.test(c.dataUrl)
    : typeof c.text !== 'string') return { status: 'unsupported' };
  return result;
}
