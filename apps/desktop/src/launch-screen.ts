import { workflowShellMarkSvg } from '../../../packages/web/src/lib/workflow-brand';

export const launchSize = 128;
export const launchBounds = { width: launchSize * 2, height: launchSize * 86 / 64 };

// Offline and script-free. The Windows helper uses this same mark and blink cadence.
export function launchScreenUrl(): string {
  const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>Workflow Orchestrator · 启动中</title><style>
html,body{margin:0;background:transparent;overflow:hidden}
main{display:flex;flex-direction:column;align-items:center;font:500 14px/22px system-ui,sans-serif;color:#202124}
figure{width:128px;height:120px;margin:0}
figure>svg{display:block;width:128px;height:128px}
figure circle{transform-box:fill-box;transform-origin:center}
.name{font-size:17px;line-height:20px;letter-spacing:-.02em;white-space:nowrap;
  -webkit-text-stroke:3px #fff;paint-order:stroke fill}
.status{margin-top:4px;padding:0 14px;border-radius:12px;color:white;background:#1e2431;
  animation:launch-wait 3s step-end both}
@keyframes launch-wait{from{visibility:hidden}to{visibility:visible}}
@media(prefers-reduced-motion:no-preference){
  figure>svg{animation:launch-greeting 620ms ease-in-out}
  figure circle{animation:launch-blink 185ms 145ms ease-in-out}
  .name{animation:launch-signature 700ms 35ms ease-in-out both}
  @keyframes launch-greeting{18%{transform:translateY(2px)}52%{transform:translateY(-4px)}82%{transform:translateY(1px)}}
  @keyframes launch-blink{43%{transform:scaleY(.45)}}
  @keyframes launch-signature{from{clip-path:inset(-4px 100% -4px -4px)}to{clip-path:inset(-4px)}}
}
@media(forced-colors:active){.name{-webkit-text-stroke-color:Canvas}.status{border:1px solid CanvasText}}
</style></head><body><main><figure aria-hidden="true">${workflowShellMarkSvg}</figure>
<div class="name">Workflow Orchestrator</div>
<div class="status" role="status">正在启动，请稍候</div></main></body></html>`;
  return 'data:text/html;charset=UTF-8,' + encodeURIComponent(html);
}
