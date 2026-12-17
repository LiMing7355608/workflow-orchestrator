export const isApple = typeof window !== 'undefined' && typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);
export const shortcutModifier = isApple ? '⌘' : 'Ctrl';
