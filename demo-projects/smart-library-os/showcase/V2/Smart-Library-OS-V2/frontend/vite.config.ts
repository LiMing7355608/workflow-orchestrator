import { defineConfig, loadEnv, type Plugin } from 'vite'
import vue from '@vitejs/plugin-vue'
import { mockApiMiddleware } from './mock/server.mjs'

/**
 * 本地 Mock 与真实 API 切换说明：
 * - 默认（VITE_API_MODE=mock 或未设置）：Vite dev / preview 直接挂载 /api/v1 Mock 中间件，单端口回环预览。
 * - 真实接口（VITE_API_MODE=real VITE_API_BASE=http://127.0.0.1:8000/api/v1 npm run dev）：
 *   前端仅从 import.meta.env 读取 API 基址，不修改任何页面源码。
 * - VITE_API_PROXY_TARGET：当 VITE_API_BASE 为相对路径 /api/v1 且 VITE_API_MODE=real 时的本机代理目标。
 */
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '')
  const apiMode = process.env.VITE_API_MODE || env.VITE_API_MODE || 'mock'
  const apiBase = process.env.VITE_API_BASE || env.VITE_API_BASE || '/api/v1'
  const proxyTarget = process.env.VITE_PROXY_TARGET || env.VITE_PROXY_TARGET || 'http://127.0.0.1:8000'
  const useInlineMock = apiMode !== 'real'

  const mockPlugin: Plugin = {
    name: 'smart-library-trial-openapi-mock',
    configureServer(server) {
      if (useInlineMock) server.middlewares.use(mockApiMiddleware())
    },
    configurePreviewServer(server) {
      if (useInlineMock) server.middlewares.use(mockApiMiddleware())
    },
  }

  /**
   * 移除第三方依赖中仅用于离线警告文案的在线文档 URL 字符串（运行时从不发起网络请求）。
   * 保留 W3C XML 命名空间标识（createElementNS 必需，非网络请求）与许可证注释链接。
   */
  const offlineUrlCleanupPlugin: Plugin = {
    name: 'trial-offline-doc-url-cleanup',
    generateBundle(_options, bundle) {
      for (const item of Object.values(bundle)) {
        if (item.type !== 'chunk') continue
        item.code = item.code
          .replace(/https:\/\/element-plus\.org\/[^\s"'`\\]+/g, 'element-plus-docs-offline')
          .replace(/https:\/\/vuejs\.org\/error-reference\/[^\s"'`\\]+/g, 'vue-error-reference-offline')
          .replace(/https:\/\/github\.com\/vuejs\/vue-next\/pull\/[^\s"'`\\]+/g, 'vue-change-note-offline')
      }
    },
  }

  return {
    plugins: [vue(), mockPlugin, offlineUrlCleanupPlugin],
    define: {
      'import.meta.env.VITE_API_MODE': JSON.stringify(apiMode),
      'import.meta.env.VITE_API_BASE': JSON.stringify(apiBase),
    },
    server: {
      host: '127.0.0.1',
      port: Number(env.VITE_DEV_PORT || 5173),
      strictPort: false,
      open: false,
      proxy:
        !useInlineMock && apiBase.startsWith('/')
          ? {
              '/api/v1': {
                target: proxyTarget,
                changeOrigin: false,
              },
            }
          : undefined,
    },
    preview: {
      host: '127.0.0.1',
      port: Number(env.VITE_PREVIEW_PORT || 4173),
      strictPort: false,
      open: false,
    },
    build: {
      outDir: 'dist',
      assetsDir: 'assets',
      sourcemap: false,
      target: 'es2020',
      chunkSizeWarningLimit: 1800,
      rollupOptions: {
        output: {
          manualChunks: {
            echarts: ['echarts/core', 'echarts/charts', 'echarts/components', 'echarts/renderers'],
            element: ['element-plus'],
            vue: ['vue'],
          },
        },
      },
    },
  }
})
