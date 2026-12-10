import { workflowMarkSvg } from '../../lib/workflow-brand';

const logoUri = 'data:image/svg+xml;charset=UTF-8,' + encodeURIComponent(workflowMarkSvg);

export function BrandMark({ className = 'size-6' }: { className?: string }) {
  return <img src={logoUri} alt="" aria-hidden="true" draggable={false} className={className} />;
}
