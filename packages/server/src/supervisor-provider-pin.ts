import {createHash} from 'node:crypto';
import type {RunFacts} from '@orchestrator/core';
import type {ModelProviders,ProviderInput} from './model-providers.js';

type Service=Pick<ProviderInput,'baseUrl'|'protocol'>;
type Providers=Pick<ModelProviders,'get'|'resolveProvider'>;

/** A profile label, token rotation and timeout may change; the selected service must not.
 * Store only a digest of the non-secret, normalized endpoint identity. */
export function supervisorService(id:string|undefined,provider:Service|undefined):string|undefined{
  if(!id||!provider)return;
  try{
    const url=new URL(provider.baseUrl);
    if(url.password||url.username||url.search||url.hash)return;
    return createHash('sha256').update(JSON.stringify(['pm-service-v1',id,provider.protocol,url.origin,url.pathname])).digest('hex');
  }catch{return;}
}

export function pinnedSupervisorProviders(run:RunFacts,source:Providers):Providers{
  function allowed(id:string,provider:Service|undefined){
    const pin=id===run.plannerAgentId?run.supervisor?.pmService:id===run.reviewAgentId?run.supervisor?.reviewService:undefined;
    return !!pin && pin===supervisorService(id,provider);
  }
  return {
    get(id){
      const provider=source.get(id);
      return allowed(id,provider)?provider:undefined;
    },
    async resolveProvider(id){
      // Resolve a key only for an authorized service. Recheck the resolved
      // snapshot as well; provider settings may change during asynchronous I/O.
      if(!allowed(id,source.get(id)))return;
      const provider=await source.resolveProvider(id);
      return allowed(id,provider)?provider:undefined;
    },
  };
}
