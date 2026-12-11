import { workflowShellMarkSvg } from '../../../packages/web/src/lib/workflow-brand';

export const launchSize = 128;

// Offline and script-free. Windows also applies a native region to this same outline.
export function launchScreenUrl(): string {
  const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>Workflow Orchestrator · 启动中</title><style>
html,body{margin:0;background:transparent;overflow:hidden}
figure{width:100vw;height:100vh;margin:0}
figure>svg{display:block;width:100%;height:100%;animation:launch-shine 980ms ease-in-out infinite}
.status{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
@keyframes launch-shine{0%,100%{filter:brightness(.85)}38%{filter:brightness(1.85) saturate(.75)}70%{filter:brightness(1.05)}}
@media(prefers-reduced-motion:reduce){figure>svg{animation:none}}
</style></head><body><main><figure aria-hidden="true">${workflowShellMarkSvg}</figure>
<div class="status" role="status">正在启动本地工作台…</div></main></body></html>`;
  return 'data:text/html;charset=UTF-8,' + encodeURIComponent(html);
}
