// Shared by the offline Electron splash and the web workspace. No timers or remote assets.
export const workflowOrbitSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" fill="none" aria-hidden="true">
<style>
.orbit-tip{transform-origin:32px 32px;animation:workflow-orbit 1.25s linear infinite}
@keyframes workflow-orbit{to{transform:rotate(1turn)}}
@media(prefers-reduced-motion:reduce){.orbit-tip{animation:none}}
@media(forced-colors:active){.orbit-track{stroke:GrayText}.orbit-tip{stroke:CanvasText}}
</style>
<circle class="orbit-track" cx="32" cy="32" r="28.5" stroke="#dce6f2" stroke-width="3"/>
<circle class="orbit-tip" cx="32" cy="32" r="28.5" stroke="#335e94" stroke-width="3.2" stroke-linecap="round"
  pathLength="100" stroke-dasharray="23 77" stroke-dashoffset="8"/>
</svg>`;
