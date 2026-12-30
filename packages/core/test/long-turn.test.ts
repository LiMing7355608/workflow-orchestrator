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

import { executionReviewBudget } from '../src/long-turn.js';

it.each(DEFAULT_AGENT_PROFILES)('gives only the default $id review route a 20-minute finite total budget',p=>{
  expect(executionReviewBudget(p).timeoutMs).toBe(1_200_000);
  expect(executionReviewBudget({...p,timeoutMs:90_000}).timeoutMs).toBe(90_000);
  expect(executionReviewBudget({...p,longTurnTimeoutMs:60_000}).timeoutMs).toBe(60_000);
  expect(executionReviewBudget({...p,longTurnTimeoutMs:9_000_000}).timeoutMs).toBe(1_200_000);
});
it('preserves custom client/HTTP limits and never pretends final-only protocols can signal progress',()=>{
 const p=DEFAULT_AGENT_PROFILES.find(x=>x.id==='opencode')!;
 expect(executionReviewBudget({...p,transport:'http-model',timeoutMs:72_000})).toEqual({timeoutMs:72_000});
 expect(executionReviewBudget({...p,transport:'http-model',timeoutMs:240_000,longTurnTimeoutMs:900_000})).toEqual({timeoutMs:900_000});
 expect(executionReviewBudget({...p,id:'custom',timeoutMs:45_000}).progressDeadline).toEqual({firstResponseMs:45_000,inactivityMs:45_000});
 expect(executionReviewBudget({...p,launch:{...p.launch,streamAdapter:undefined}}).progressDeadline).toBeUndefined();
});
