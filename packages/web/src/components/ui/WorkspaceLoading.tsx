import { AgentMood } from '../agents/AgentMood';
import './workspace-loading.css';
import { workflowOrbitSvg } from '../../lib/workflow-loader';

const orbit = 'data:image/svg+xml;charset=UTF-8,' + encodeURIComponent(workflowOrbitSvg);

export function LoadingOrbit({ className }: { className: string }) {
  return <img src={orbit} className={className} alt="" aria-hidden="true" draggable={false} />;
}

export function WorkspaceLoading({ label }: { label: string }) {
  return <div role="status" className="workspace-loading" data-workspace-loading="">
    <div className="workspace-loading-card">
      <span className="workspace-loading-mark" aria-hidden="true">
        <LoadingOrbit className="workspace-loading-orbit" />
        <span className="workspace-loading-lop"><AgentMood state="running" companion /></span>
      </span>
      <div className="workspace-loading-copy">
        <span className="workspace-loading-kicker" aria-hidden="true">LOP · WORKSPACE</span>
        <span className="workspace-loading-label">{label}</span>
      </div>
    </div>
  </div>;
}
