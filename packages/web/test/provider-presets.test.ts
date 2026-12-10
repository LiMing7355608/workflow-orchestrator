import { expect, it } from 'vitest';
import { providerPresets, settingsForPreset } from '../src/lib/provider-presets';
it('creates isolated editable HTTP drafts without saved IDs, keys, or tool permissions', () => {
  expect(providerPresets).toHaveLength(8);
  for (const preset of providerPresets) {
    const draft = settingsForPreset(preset);
    expect(draft).toEqual({ label: preset.label, model: preset.model, baseUrl: preset.baseUrl, protocol: 'openai', streaming: true });
    if (draft.baseUrl) expect(new URL(draft.baseUrl).protocol).toBe('https:'); else expect(draft.label).toContain('百炼');
    draft.apiKey = 'draft-only-not-a-key';
    expect(settingsForPreset(preset).apiKey).toBeUndefined();
  }
});
