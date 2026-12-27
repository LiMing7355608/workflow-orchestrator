// Lop shares one silhouette across the title bar, tray and reminder button.
// Keep the eyes legible at 16 px and retain a light keyline on dark desktops.
function lop(shell:boolean){
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="64" height="64" fill="none">
    <path d="M9 30C7 21 8 10 13 8C17 6 23 12 26 15Q32 14 38 15C42 11 47 6 51 8C56 10 57 21 55 30C62 46 50 56 32 56S2 46 9 30Z" fill="#233958" stroke="${shell?'#ffffff':'#233958'}" stroke-width="2.4" stroke-linejoin="round"/>
    <path d="M13 23Q12 10 20 18L22 20ZM51 23Q52 10 44 18L42 20Z" fill="#9cbaef"/>
    <path d="M13 37C13 28 20 24 26 26Q32 28 38 26C45 24 51 28 51 37S43 50 32 50S13 46 13 37Z" fill="#f4f8ff"/>
    <g fill="#182c48"><circle cx="23" cy="36" r="3"/><circle cx="41" cy="36" r="3"/></g>
    <path d="M29 41Q32 44 35 41" stroke="#233958" stroke-width="2.3" stroke-linecap="round"/>
  </svg>`;
}
export const workflowMarkSvg=lop(false);
export const workflowShellMarkSvg=lop(true);
