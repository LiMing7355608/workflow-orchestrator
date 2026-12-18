import { Menu, MenuItem, dialog, safeStorage, shell } from 'electron';
import { constants } from 'node:fs';
import { access } from 'node:fs/promises';

export async function canUseProject(path: string) {
  try {
    await access(path, constants.R_OK | constants.W_OK | constants.X_OK);
    return true;
  } catch {
    await dialog.showMessageBox({
      type: 'warning', message: '工作台无法读写所选目录',
      detail: '请检查目录权限，或在系统设置的“隐私与安全性 → 文件与文件夹”中允许访问。也可以选择其他目录。',
    });
    return false;
  }
}

export function installWorkbenchMenu(data: string, activate: () => void) {
  const menu = Menu.getApplicationMenu() ?? Menu.buildFromTemplate([
    { role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' },
  ]);
  menu.append(new MenuItem({ label: '工作台', submenu: [
    { label: '显示工作台', accelerator: 'Command+Shift+1', click: activate },
    { label: '打开数据目录', accelerator: 'Command+Shift+D', click: async () => {
      const error = await shell.openPath(data);
      if (error) dialog.showErrorBox('无法打开数据目录', error);
    } },
    { label: '本机运行信息', click: async () => {
      let available = false;
      try { available = safeStorage.isEncryptionAvailable(); } catch { /* Locked keychain */ }
      await dialog.showMessageBox({
        message: process.env.AGENT_RUNNER === 'mock' ? '演示模式' : '真实模式',
        detail: [
          '数据目录  ' + data,
          available ? '系统加密服务可用' : '系统加密不可用，请检查登录钥匙串后重试。',
          '网页启动脚本使用独立日志目录，历史记录不会自动合并。',
        ].join('\n'),
      });
    } },
  ] }));
  Menu.setApplicationMenu(menu);
}
