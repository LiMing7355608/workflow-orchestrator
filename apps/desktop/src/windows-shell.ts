import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { delimiter, dirname, join, resolve } from 'node:path';
import { app, nativeImage, shell } from 'electron';

export const windowsAppId = 'WorkflowOrchestrator.Desktop';
export const windowsDisplayName = 'Workflow Orchestrator';

export function windowsIconPath() {
  return app.isPackaged ? join(process.resourcesPath, 'workflow-waveball-mono.ico') :
    join(__dirname, '..', 'branding', 'workflow-waveball-mono.ico');
}

// Our ICO stores PNG frames so Electron can load the exact icon without using the Shell cache.
export function windowsIcon() {
  try {
    const ico = readFileSync(windowsIconPath());
    const count = ico.readUInt16LE(4);
    for (let i = 0; i < count; i++) {
      const entry = 6 + 16 * i;
      if (ico[entry] === 64 && ico[entry + 1] === 64) {
        const size = ico.readUInt32LE(entry + 8), offset = ico.readUInt32LE(entry + 12);
        return nativeImage.createFromBuffer(ico.subarray(offset, offset + size));
      }
    }
  } catch { /* Executable icon remains the fallback. */ }
  return undefined;
}

// Preserve the PATH setup of 启动新版.cmd when a proper Windows shortcut runs the EXE directly.
export function prepareWindowsCliPath() {
  const entries = [
    process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'SEWorkflowDevTools', 'mingit-2.56.1', 'cmd'),
    process.env.APPDATA && join(process.env.APPDATA, 'npm'),
  ].filter((item): item is string => Boolean(item) && existsSync(item!));
  const path = (process.env.PATH ?? '').split(delimiter);
  const present = new Set(path.map(item => item.toLowerCase()));
  process.env.PATH = [...entries.filter(item => !present.has(item.toLowerCase())), ...path].join(delimiter);
}

export function repairWindowsShortcuts() {
  const exe = process.execPath;
  const workDir = dirname(exe);
  const icon = windowsIconPath();
  if (!existsSync(icon)) throw new Error('Windows logo resource is missing');
  const samePath = (a: string | undefined, b: string) => !!a && resolve(a).toLowerCase() === resolve(b).toLowerCase();
  const launcher = join(dirname(workDir), '启动新版.cmd');
  const desktop = app.getPath('desktop');
  const pinned = process.env.APPDATA && join(process.env.APPDATA, 'Microsoft', 'Internet Explorer', 'Quick Launch', 'User Pinned', 'TaskBar');
  let desktopMatches = 0;
  const record = { target: exe, cwd: workDir, description: 'Workflow Orchestrator 工作台', icon, iconIndex: 0, appUserModelId: windowsAppId };
  const verify = (file: string) => {
    const saved = shell.readShortcutLink(file);
    if (!samePath(saved.target, exe) || !samePath(saved.icon, icon) || saved.appUserModelId !== windowsAppId) {
      throw new Error('Shortcut icon or application identity could not be verified');
    }
  };
  for (const dir of [desktop, pinned]) {
    if (!dir || !existsSync(dir)) continue;
    for (const name of readdirSync(dir)) {
      if (!name.toLowerCase().endsWith('.lnk')) continue;
      const file = join(dir, name);
      let old: ReturnType<typeof shell.readShortcutLink>;
      try { old = shell.readShortcutLink(file); } catch { continue; }
      if (!samePath(old.target, exe) && !samePath(old.target, launcher)) continue;
      if (!shell.writeShortcutLink(file, 'update', { ...record, args: old.args })) throw new Error('Unable to update an existing Workflow Orchestrator shortcut');
      verify(file);
      if (dir === desktop) desktopMatches++;
    }
  }
  if (desktopMatches === 0) {
    const file = join(desktop, windowsDisplayName + '.lnk');
    // Never overwrite a same-named link to a different program.
    if (existsSync(file) || !shell.writeShortcutLink(file, 'create', record)) throw new Error('Unable to create the Workflow Orchestrator desktop shortcut');
    verify(file);
  }
}
