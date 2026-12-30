import { createServer, request, type IncomingMessage, type ServerResponse } from 'node:http';
import { lstat, readFile, readdir } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { archiveSafePath } from './project-zip.js';

const local = '127.0.0.1';
const types: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.mjs': 'text/javascript', '.js': 'text/javascript', '.json': 'application/json',
  '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.png': 'image/png', '.gif': 'image/gif',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.avif': 'image/avif',
  '.mp3': 'audio/mpeg', '.mp4': 'video/mp4', '.wav': 'audio/wav', '.webm': 'video/webm',
  '.webmanifest': 'application/manifest+json', '.txt': 'text/plain; charset=utf-8',
};
const publicPath = (name: string) => archiveSafePath(name) && !name.split('/').some(p => p.startsWith('.')) &&
  Object.hasOwn(types, extname(name).toLowerCase()) && !/^(?:package(?:-lock)?\.json|workflow-launch(?:-\d+)?\/)/i.test(name);

export function staticAssets(files: Map<string, Buffer>, dir: string) {
  const assets = new Map<string, Buffer>();
  for (const [name, data] of files) {
    if (!name.startsWith(dir)) continue;
    const relative = name.slice(dir.length);
    if (publicPath(relative) && !relative.startsWith('backend/')) assets.set(relative, data);
  }
  return assets;
}

// Snapshot only the build output: the gateway never resolves a path supplied by a browser on disk.
export async function builtAssets(root: string) {
  const assets = new Map<string, Buffer>();
  let total = 0, visited = 0;
  async function walk(prefix: string) {
    const dir = join(root, prefix);
    if (!(await lstat(dir)).isDirectory()) throw new Error();
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (++visited > 5000) throw new Error();
      const rel = prefix + entry.name;
      if (!archiveSafePath(rel) || entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) await walk(rel + '/');
      else if (entry.isFile() && publicPath(rel)) {
        const file = join(root, rel);
        const info = await lstat(file);
        total += info.size;
        if (!info.isFile() || info.nlink !== 1 || total > 64 * 1024 * 1024) throw new Error();
        assets.set(rel, await readFile(file));
      }
    }
  }
  await walk('');
  return assets;
}

export function preflightPage(assets: Map<string, Buffer>) {
  const page = assets.get('index.html')?.toString('utf8');
  if (!page?.trim()) return '构建结果缺少 index.html。';
  const html = page.replace(/<!--[\s\S]*?-->/g, '');
  // A browser also accepts unquoted src= values. Tokenize opening-tag
  // attributes so quoted text or data-src cannot look like an actual src.
  const opening = /<script(?=[\s>])((?:[^"'<>]|"[^"]*"|'[^']*')*)>/gi;
  const closing = /<\/script\s*>/gi;
  for (let open = opening.exec(html); open; open = opening.exec(html)) {
    closing.lastIndex = opening.lastIndex;
    const close = closing.exec(html);
    opening.lastIndex = close ? closing.lastIndex : html.length;
    const tokens = open[1]?.matchAll(/([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g);
    const attribute = tokens && Array.from(tokens).find((token) => token[1]?.toLowerCase() === 'src');
    if (!attribute) continue;
    const src = (attribute[2] ?? attribute[3] ?? attribute[4] ?? '').trim();
    if (!src) return '页面引用的脚本路径无效。';
    try {
      const url = new URL(src, 'http://127.0.0.1/');
      if (url.origin !== 'http://127.0.0.1') return '页面需要外部脚本。请将依赖一并打包到项目内。';
      if (!assets.has(decodeURIComponent(url.pathname.slice(1)))) return '页面引用的本地脚本缺失，请核对交付清单或资源路径。';
    } catch { return '页面引用的脚本路径无效。'; }
  }
}

// Keep one public origin even for two processes. Never forward the workbench's
// cookies, Referer, arbitrary Host, redirects or upstream response policies.
function proxy(req: IncomingMessage, res: ServerResponse, port: number, path: string, interactive=false) {
  const headers: Record<string, string> = {};
  for (const name of ['content-type', 'content-length', 'accept']) {
    const value = req.headers[name];
    if (typeof value === 'string') headers[name] = value;
  }
  const idempotency=req.headers['idempotency-key'];if(interactive&&typeof idempotency==='string'&&idempotency.length>=8&&idempotency.length<=128&&/^[\x20-\x7e]+$/.test(idempotency))headers['idempotency-key']=idempotency;
  if (Number(headers['content-length']) > 4 * 1024 * 1024) return res.writeHead(413).end();
  const upstream = request({ host: local, port, method: req.method, path, headers, agent: false }, response => {
    const status = response.statusCode ?? 502;
    res.writeHead(status, { 'content-type': response.headers['content-type'] ?? 'application/octet-stream' });
    response.on('error', () => res.destroy()).pipe(res);
  });
  let size = 0;
  req.on('data', (chunk: Buffer) => { if ((size += chunk.length) > 4 * 1024 * 1024) upstream.destroy(); });
  req.on('error', () => upstream.destroy());
  res.on('close', () => upstream.destroy());
  upstream.setTimeout(15_000, () => upstream.destroy());
  upstream.on('error', () => { if (!res.headersSent) res.writeHead(502); res.end(); });
  req.pipe(upstream);
}

export async function openPreview(assets: Map<string, Buffer> | undefined, api: number | undefined,
  parentOrigin: string, report: (text: string) => void, checkBackend?:()=>Promise<boolean>,interactive=false) {
  let url = '';
  const server = createServer(async (req, res) => {
    const { host, origin } = req.headers;
    const method = req.method ?? '';
    if (!url || 'http://' + host + '/' !== url || (origin && origin + '/' !== url) ||
        req.headers['sec-fetch-dest'] === 'serviceworker' ||
        !['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'].includes(method))
      return res.writeHead(403).end();
    res.setHeader('Content-Security-Policy', [
      "default-src 'self'", "script-src 'self' 'unsafe-inline'", "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: blob:", "media-src 'self' blob:", "font-src 'self' data:",
      "object-src 'none'", "base-uri 'self'", "worker-src 'none'", "frame-src 'none'",
      "form-action 'self'", 'frame-ancestors ' + parentOrigin,
    ].join('; '));
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), display-capture=()');
    try {
      const target = new URL(req.url ?? '/', url);
      if (target.origin + '/' !== url || !target.pathname.startsWith('/') || target.pathname.startsWith('//'))
        return res.writeHead(400).end();
      const name = decodeURIComponent(target.pathname.slice(1)) || 'index.html';
      if (api && (!assets || /^api(?:\/|$)/.test(name))) {
        if (method !== 'GET' && method !== 'HEAD' && !origin && req.headers['sec-fetch-site'] !== 'same-origin')
          return res.writeHead(403).end();
        if(checkBackend && !await checkBackend())return res.writeHead(503).end();
        return proxy(req, res, api, !assets && target.pathname === '/' ? '/openapi.json' : target.pathname + target.search,interactive);
      }
      if (method !== 'GET' && method !== 'HEAD') return res.writeHead(405).end();
      const entry = assets?.has(name) ? name : !extname(name) && req.headers.accept?.includes('text/html') ? 'index.html' : name;
      const body = assets?.get(entry);
      if (!body) return res.writeHead(404).end();
      res.writeHead(200, { 'content-type': types[extname(entry).toLowerCase()]!, 'content-length': body.length });
      return res.end(method === 'HEAD' ? undefined : body);
    } catch { return res.writeHead(400).end(); }
  });
  server.maxConnections = 32;
  server.requestTimeout = 15_000;
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, local, () => { server.off('error', reject); resolve(); });
  });
  server.on('error', () => report('本地预览连接异常。'));
  const address = server.address();
  if (!address || typeof address === 'string') { server.close(); throw new Error(); }
  url = 'http://' + local + ':' + address.port + '/';
  return {
    url,
    async close() {
      await new Promise<void>(resolve => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
    },
  };
}
