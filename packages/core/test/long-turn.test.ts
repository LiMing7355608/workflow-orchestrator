import { expect, it } from 'vitest';
import { DEFAULT_AGENT_PROFILES, longTurnLimitMs } from '../src/index';

it.each(DEFAULT_AGENT_PROFILES.map(profile => profile.id))(
  'all model adapters opt into the bounded deliberation policy: %s', (id) => {
    const profile = DEFAULT_AGENT_PROFILES.find(p => p.id === id)!;
    expect(longTurnLimitMs(profile)).toBe(900_000);
    expect(longTurnLimitMs({ ...profile, timeoutMs:40_000 })).toBe(40_000);
  },
);

it('bounds deliberate turns but keeps custom/shorter explicit timeouts unchanged', () => {
  const builtin = DEFAULT_AGENT_PROFILES.find(p => p.id === 'dsh-acp')!;
  expect(longTurnLimitMs(builtin)).toBe(900_000);
  expect(longTurnLimitMs({...builtin,timeoutMs:73_000})).toBe(73_000);
  expect(longTurnLimitMs({...builtin,id:'custom',timeoutMs:130_000})).toBe(130_000);
  expect(longTurnLimitMs({...builtin,transport:'http-model',timeoutMs:240_000})).toBe(240_000);
  expect(longTurnLimitMs({...builtin,transport:'http-model',timeoutMs:240_000,longTurnTimeoutMs:900_000})).toBe(900_000);
});
