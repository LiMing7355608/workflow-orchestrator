import { execFile, type ChildProcess } from 'node:child_process';
import { join } from 'node:path';
import { app, safeStorage } from 'electron';

const protocol = 'orchestrator:provider-key:v1';
const windowsFormat = 'dpapi-v1:';

function decode(value: string): Buffer | undefined {
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(value)) return undefined;
  const bytes = Buffer.from(value, 'base64');
  return bytes.toString('base64') === value ? bytes : undefined;
}

function windowsDpapi(operation: 'seal' | 'open', value: string): Promise<string | undefined> {
  const prefix = windowsFormat;
  const input = operation === 'seal' ? Buffer.from(value, 'utf8')
    : value.startsWith(prefix) ? decode(value.slice(prefix.length)) : undefined;
  if (!input?.length) return Promise.resolve(undefined);
  const helper = join(app.isPackaged ? process.resourcesPath : __dirname, 'provider-key-protection.exe');
  return new Promise((resolve) => {
    const child = execFile(helper, [operation], { shell: false, windowsHide: true, encoding: 'buffer',
      timeout: 1_500, maxBuffer: 12_288 }, (error, output) => {
      const result = error || !output.length ? undefined : operation === 'seal'
        ? prefix + output.toString('base64') : output.toString('utf8');
      input.fill(0);
      output.fill(0);
      resolve(result);
    });
    child.stdin?.on('error', () => {});
    child.stdin?.end(input);
  });
}

export function bindProviderKeyBroker(child: ChildProcess): void {
  // This is the dedicated inherited channel to our own Node server, not renderer IPC.
  let inFlight = 0;
  child.on('message', async (message: unknown) => {
    if (!child.connected || !message || typeof message !== 'object') return;
    const { channel, id, operation, value } = message as Record<string, unknown>;
    if (channel !== protocol || typeof id !== 'string' || !/^[a-f0-9-]{36}$/.test(id) ||
        typeof value !== 'string' || !value || value.length > 16_384 ||
        (operation !== 'seal' && operation !== 'open')) return;
    if (inFlight >= 8 || (operation === 'seal' && value.length > 4_096)) {
      child.send({ channel: protocol, id }, () => {});
      return;
    }
    let result: string | undefined;
    inFlight++;
    try {
      if (process.platform === 'win32') {
        result = await windowsDpapi(operation, value);
      } else if (safeStorage.isEncryptionAvailable() &&
          (process.platform !== 'linux' ||
            !['basic_text', 'unknown'].includes(safeStorage.getSelectedStorageBackend()))) {
        if (operation === 'seal') {
          result = safeStorage.encryptString(value).toString('base64');
        } else {
          const bytes = decode(value);
          if (bytes) result = safeStorage.decryptString(bytes);
        }
      }
    } catch {
      // Encryption, decryption and selected backend failures never expose native error details.
    } finally {
      inFlight--;
    }
    if (child.connected) child.send({ channel: protocol, id, result }, () => {});
  });
}
