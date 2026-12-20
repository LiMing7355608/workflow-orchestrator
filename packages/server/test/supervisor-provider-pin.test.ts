import {expect,it,vi} from 'vitest';
import {newSupervisorFacts,type RunFacts} from '@orchestrator/core';
import {pinnedSupervisorProviders,supervisorService} from '../src/supervisor-provider-pin.js';
import type {ProviderInput} from '../src/model-providers.js';
it('pins the destination both before and after asynchronous credential resolution; no credentials are part of its identity',async()=>{
  const fake:ProviderInput={protocol:'openai',baseUrl:'http://127.0.0.1:1/v1',label:'unit',model:'fixture'};
  const run:RunFacts={id:'fixture',createdAt:'now',workspaceRoot:'',title:'',summary:'',goal:'',specVersion:'v1',stage:'execute',
    plannerAgentId:'a',supervisor:{...newSupervisorFacts(),pmService:supervisorService('a',fake)},nodeOrder:[],nodes:{}};
  const source={get:()=>({...fake,id:'a'}),resolveProvider:vi.fn(async()=>({...fake,protocol:'anthropic' as const}))};
  const scoped=pinnedSupervisorProviders(run,source);
  expect(scoped.get('other')).toBeUndefined();
  expect(scoped.get('a')).toBeTruthy();expect(await scoped.resolveProvider('a')).toBeUndefined();
  expect(await scoped.resolveProvider('unknown')).toBeUndefined();expect(source.resolveProvider).toHaveBeenCalledTimes(1);
  expect(supervisorService('a',{...fake,baseUrl:'http://user:pass@127.0.0.1/'})).toBeUndefined();
  expect(supervisorService('a',{...fake,baseUrl:fake.baseUrl+'?secret=ignored'})).toBeUndefined();
  expect(supervisorService('a',fake)).toMatch(/^[a-f0-9]{64}$/);
});
