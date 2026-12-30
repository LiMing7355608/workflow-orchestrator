/**
 * Mock HTTP 适配器：既可独立运行（npm run mock，127.0.0.1:8000），
 * 也可作为 Vite dev / preview 中间件挂载在同一端口 /api/v1 下（npm run dev 默认）。
 */
import http from 'node:http'
import { pathToFileURL } from 'node:url'
import { createMockEngine } from './generate.mjs'

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET,POST,PUT,OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type,Idempotency-Key,X-Mock-Delay,X-Mock-Empty,X-Mock-Status,X-Mock-Timeout,X-Mock-Scope',
  'Access-Control-Expose-Headers': 'Idempotent-Replayed',
}

async function readBody(req) {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return undefined
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  return Buffer.concat(chunks).toString('utf8')
}

export function createMockHandler(options = {}) {
  const engine = options.engine || createMockEngine(options)
  return async function handleNodeRequest(req, res, next) {
    const url = new URL(req.url || '/', 'http://127.0.0.1')
    const isApi = url.pathname === '/api/v1' || url.pathname.startsWith('/api/v1/') || url.pathname.startsWith('/__mock')
    if (!isApi) {
      if (typeof next === 'function') return next()
      res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8', ...CORS_HEADERS })
      res.end(JSON.stringify({ error: { code: 'NOT_FOUND', message: 'Mock 路径不存在', requestId: 'mock-http-404' } }))
      return
    }

    if (req.method === 'OPTIONS') {
      res.writeHead(204, CORS_HEADERS)
      res.end()
      return
    }

    try {
      const rawBody = await readBody(req)
      const result = await engine.handle({
        method: req.method || 'GET',
        path: url.pathname,
        query: url.searchParams,
        headers: req.headers,
        body: rawBody,
      })
      const headers = {
        ...CORS_HEADERS,
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      }
      for (const [k, v] of Object.entries(result.headers || {})) {
        if (k.toLowerCase() === 'content-type') continue
        headers[k] = v
      }
      res.writeHead(result.status, headers)
      res.end(JSON.stringify(result.body))
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8', ...CORS_HEADERS })
      res.end(
        JSON.stringify({
          error: { code: 'MOCK_INTERNAL_ERROR', message: String(err?.message || err), requestId: 'mock-http-500', details: null },
        }),
      )
    }
  }
}

export function mockApiMiddleware(options = {}) {
  const handler = createMockHandler(options)
  return function viteMockMiddleware(req, res, next) {
    void handler(req, res, next)
  }
}

export function createMockHttpServer(options = {}) {
  const handler = createMockHandler(options)
  return http.createServer((req, res) => {
    void handler(req, res)
  })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2)
  const portIdx = args.indexOf('--port')
  const port = portIdx >= 0 ? Number(args[portIdx + 1]) : Number(process.env.MOCK_PORT || 8000)
  const host = '127.0.0.1'
  const handler = createMockHandler({ port })
  const server = http.createServer((req, res) => {
    void handler(req, res)
  })
  server.listen(port, host, () => {
    console.log(`[trial-mock] OpenAPI DRAFT Mock listening on http://${host}:${port}/api/v1`)
  })
}
