/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_API_MODE?: 'mock' | 'real'
  readonly VITE_API_BASE?: string
  readonly VITE_REQUEST_TIMEOUT_MS?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}

declare module '*.mjs' {
  const value: any
  export default value
  export const createMockEngine: any
  export const createMockHttpServer: any
  export const mockApiMiddleware: any
  export const loadTrialContracts: any
}
