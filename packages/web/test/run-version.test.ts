import { describe, expect, it } from 'vitest';
import { runGeneration, runVersion, previousRun, runDisplayTitle } from '../src/lib/run-version';
import { isRuntime } from '../src/lib/app-runtime';
import { isDeliveryActions } from '../src/lib/delivery-actions';

describe('product edition identity', () => {
  const child = { id:'next', generation:2, parentRunId:'original', iteration:{generation:2, parentRunId:'original', baseCommit:'a'.repeat(40)} };
  it('uses the authoritative version rather than names, status, or spec versions', () => {
    expect(runVersion({generation:1})).toBe('V1');
    expect(runDisplayTitle({...child,title:'same project title'})).toBe('V2 · same project title');
    expect(runDisplayTitle({title:'V9 example'})).toBe('V9 example');
    expect(runGeneration({})).toBeUndefined();
  });
  it('uses older full iterations but rejects conflicting or malformed generation', () => {
    expect(runVersion({id:child.id,iteration:child.iteration})).toBe('V2');
    expect(runVersion({...child,generation:3})).toBe('');
    expect(runVersion({generation:0})).toBe('');
    expect(runVersion({generation:1.5})).toBe('');
    expect(runVersion({...child,iteration:{...child.iteration,parentRunId:child.id}})).toBe('');
  });
  it('links only a distinct, safe parent in an exact recorded generation', () => {
    expect(previousRun(child)).toEqual({id:'original',version:'V1'});
    expect(previousRun({...child,parentRunId:'other'})).toBeUndefined();
    expect(previousRun({id:'next',generation:2,parentRunId:'next'})).toBeUndefined();
    expect(previousRun({id:'next',generation:2,parentRunId:'../../old'})).toBeUndefined();
    expect(previousRun({generation:1,parentRunId:'old'})).toBeUndefined();
  });
  const runtime = { runId:'next', generation:2, revision:'rev-2', commit:'a'.repeat(40), kind:'static',
    state:'idle', commands:[],requirements:[],blockers:[],logs:[] };
  const action = { runId:'next',generation:2,revision:'rev-2',commit:'a'.repeat(40),directory:'fixture',
    scripts:{launcherMode:'static'},terminal:{state:'idle',logs:[]},packager:{state:'idle',logs:[]} };
  it('rejects preview state from another version/run, retaining old unversioned protocol compatibility', () => {
    expect(isRuntime(runtime,'next',2)).toBe(true);
    expect(isRuntime(runtime,'original',2)).toBe(false);
    expect(isRuntime({...runtime,generation:1},'next',2)).toBe(false);
    expect(isRuntime({...runtime,generation:undefined},'next',2)).toBe(false);
    expect(isRuntime({...runtime,generation:undefined},'next')).toBe(true);
  });
  it('rejects delivery actions from another version/run', () => {
    expect(isDeliveryActions(action,'next',2)).toBe(true);
    expect(isDeliveryActions(action,'original',2)).toBe(false);
    expect(isDeliveryActions({...action,generation:1},'next',2)).toBe(false);
    expect(isDeliveryActions({...action,generation:undefined},'next',2)).toBe(false);
  });
});
