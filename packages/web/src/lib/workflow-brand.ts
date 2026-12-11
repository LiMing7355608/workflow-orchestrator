// Waveball: a symmetric, genuinely transparent line mascot.
const outline = 'M10 41 C6 38 6 32 9 28 C7 22 11 17 16 16 C16 10 22 7 28 10 C30 6 34 6 36 10 C42 7 48 10 48 16 C53 17 57 22 55 28 C58 32 58 38 54 41';
const wave = 'M8 42 C14 42 16 50 22 50 C26 50 28 46 32 46 C36 46 38 50 42 50 C48 50 50 42 56 42';
const smile = 'M29.6 35 Q32 37.8 34.4 35';

function lines(ink: string, rim = 0): string {
  return `<g stroke-linecap="round" stroke-linejoin="round">
    <path d="${outline}" stroke="${ink}" stroke-width="${3.5+rim}"/>
    <path d="${wave}" stroke="${ink}" stroke-width="${3.5+rim}"/>
    <circle cx="23" cy="29.5" r="${2.15+rim/2}" fill="${ink}"/>
    <circle cx="41" cy="29.5" r="${2.15+rim/2}" fill="${ink}"/>
    <path d="${smile}" stroke="${ink}" stroke-width="${2.15+rim}"/>
  </g>`;
}

const start = '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64" fill="none">';
// The app's sidebar is light even when Windows itself is dark.
export const workflowMarkSvg = start + lines('#202124') + '</svg>';
// An ICO cannot adapt to a wallpaper: the dark keyline keeps white strokes
// legible on pale desktops, while the white core reads on dark surfaces.
export const workflowShellMarkSvg = start + lines('#202124', 1.7) + lines('#ffffff') + '</svg>';
