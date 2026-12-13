import { randomUUID } from 'node:crypto';

const protocol = 'orchestrator:provider-key:v1';

export interface ProviderKeyProtector {
  seal(value: string): Promise<string>;
  open(value: string): Promise<string>;
}

export function desktopProviderKeyProtector(): ProviderKeyProtector {
  const pending = new Map<string, (result?: string) => void>();
  process.on('message', (message: unknown) => {
    if (!message || typeof message !== 'object') return;
    const { channel, id, result } = message as Record<string, unknown>;
    if (channel !== protocol || typeof id !== 'string') return;
    pending.get(id)?.(typeof result === 'string' && result.length > 0 && result.length <= 16_384
      ? result : undefined);
  });
  process.on('disconnect', () => {
    for (const settle of pending.values()) settle();
  });
  function call(operation: 'seal' | 'open', value: string): Promise<string> {
    return new Promise((resolve, reject) => {
      const unavailable = () => reject(new Error('OS-backed credentials unavailable'));
      if (!process.send || !process.connected) { unavailable(); return; }
      const id = randomUUID();
      const timer = setTimeout(() => settle(), 2_000);
      function settle(result?: string) {
        clearTimeout(timer);
        pending.delete(id);
        if (result) resolve(result);
        else unavailable();
      }
      pending.set(id, settle);
      try {
        process.send({ channel: protocol, id, operation, value }, (error: Error | null) => {
          if (error) settle();
        });
      } catch {
        settle();
      }
    });
  }
  return { seal: (value) => call('seal', value), open: (value) => call('open', value) };
}
