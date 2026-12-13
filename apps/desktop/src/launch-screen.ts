import { workflowShellMarkSvg } from '../../../packages/web/src/lib/workflow-brand';

export const launchSize = 128;

// Offline and script-free. The Windows helper uses this same mark and blink cadence.
export function launchScreenUrl(): string {
  const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>Workflow Orchestrator · 启动中</title><style>
html,body{margin:0;background:transparent;overflow:hidden}
figure{width:100vw;height:100vh;margin:0}
figure>svg{display:block;width:100%;height:100%;}
figure circle{transform-box:fill-box;transform-origin:center;animation:launch-blink 3s ease-in-out infinite}
.status{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
@keyframes launch-blink{0%,5%,11%,100%{transform:scaleY(1)}7.5%{transform:scaleY(.32)}}
@media(prefers-reduced-motion:reduce){figure circle{animation:none}}
</style></head><body><main><figure aria-hidden="true">${workflowShellMarkSvg}</figure>
<div class="status" role="status">正在启动本地工作台…</div></main></body></html>`;
  return 'data:text/html;charset=UTF-8,' + encodeURIComponent(html);
}
