import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { app, screen } from 'electron';
import { launchSize } from './launch-screen';

export interface LaunchSurface {
  isDestroyed(): boolean;
  isVisible(): boolean;
  destroy(): void;
  focus(): void;
}

// Electron only controls its lifetime. The helper has no renderer, commands or file access API.
export function openNativeGlyph(onVisible: () => void, onEnd: () => void): LaunchSurface | undefined {
  const path = join(app.isPackaged ? process.resourcesPath : __dirname, 'launch-glyph.exe');
  if (!existsSync(path)) return undefined;
  const size = Math.round(launchSize * screen.getPrimaryDisplay().scaleFactor);
  const child = spawn(path, [String(size)], { stdio: ['pipe','pipe','pipe'], shell: false });
  let visible = false, closed = false, output = '';
  const end = () => {
    if (closed) return;
    closed = true; visible = false; onEnd();
  };
  child.stdin.on('error', () => {}); // Closing simultaneously with the child is harmless.
  child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
    output = (output + chunk).slice(-128);
    if (!closed && !visible && output.includes('VISIBLE')) { visible = true; onVisible(); }
  });
  child.stderr.on('data', (chunk: Buffer) => console.warn('[launch glyph]', chunk.toString().trim()));
  child.once('error', end); child.once('exit', end);
  return {
    isDestroyed: () => closed,
    isVisible: () => visible && !closed,
    focus: () => {}, // Startup pixels never take keyboard focus.
    destroy: () => { if (!closed) { child.stdin.end(); end(); } },
  };
}
