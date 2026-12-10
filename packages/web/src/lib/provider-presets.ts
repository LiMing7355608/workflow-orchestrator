import type { ModelProviderSettings } from '../types/agent';

/** Suggestions only. Selecting a preset never saves credentials or contacts a service. */
export const providerPresets = [
  { label: 'Google Gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', model: 'gemini-4-hydrogen',
    docs: 'https://ai.google.dev/gemini-api/docs/openai' },
  { label: 'Kimi（月之暗面，国际站）', baseUrl: 'https://api.moonshot.ai/v1', model: 'kimi-k3.1-pro',
    docs: 'https://platform.kimi.ai/docs/get-your-api-key' },
  { label: '小米 MiMo', baseUrl: 'https://api.xiaomimimo.com/v1', model: 'mimo-v2.5-pro',
    docs: 'https://platform.xiaomimimo.com/docs/en-US/usage-guide/passing-back-reasoning_content' },
  { label: 'DeepSeek', baseUrl: 'https://api.deepseek.com', model: 'deepseek-flash', docs: 'https://api-docs.deepseek.com/' },
  { label: '通义千问（阿里云百炼）', baseUrl: '', model: 'qwen-plus', docs: 'https://www.alibabacloud.com/help/en/model-studio/compatibility-of-openai-with-dashscope' },
  { label: 'GLM（Z.AI 国际站）', baseUrl: 'https://api.z.ai/api/paas/v4', model: 'glm-5.4', docs: 'https://docs.z.ai/guides/overview/quick-start' },
  { label: 'MiniMax（国际站）', baseUrl: 'https://api.minimax.io/v1', model: 'MiniMax-M4', docs: 'https://platform.minimax.io/docs/api-reference/text-openai-api' },
  { label: 'OpenRouter（聚合网关）', baseUrl: 'https://openrouter.ai/api/v1', model: '', docs: 'https://openrouter.ai/docs/api/api-reference/chat/create-a-chat-completion' },
] as const;

export function settingsForPreset(preset: typeof providerPresets[number]): ModelProviderSettings {
  return { label: preset.label, baseUrl: preset.baseUrl, model: preset.model, protocol: 'openai', streaming: true };
}
