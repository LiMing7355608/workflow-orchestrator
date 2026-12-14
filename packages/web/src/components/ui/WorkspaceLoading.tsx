import { BrandMark } from '../layout/BrandMark';
import './workspace-loading.css';
import { workflowOrbitSvg } from '../../lib/workflow-loader';

const orbit = 'data:image/svg+xml;charset=UTF-8,' + encodeURIComponent(workflowOrbitSvg);

export function LoadingOrbit({ className }: { className: string }) {
  return <img src={orbit} className={className} alt="" aria-hidden="true" draggable={false} />;
}

export function WorkspaceLoading({ label }: { label: string }) {
  return <div role="status" className="grid min-h-[15rem] place-content-center justify-items-center gap-3 px-4 text-center text-sm text-muted">
    <div className="workspace-loading-mark" aria-hidden="true">
      <LoadingOrbit className="size-14" />
      <BrandMark className="size-9" />
    </div>
    <span>{label}</span>
  </div>;
}
