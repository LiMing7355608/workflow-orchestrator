import { expect, it } from 'vitest';
import { analyzePlan } from '../src/components/run/plan-analysis';
const task = (id: string, ...dependsOn: string[]) => ({ id, dependsOn });
it('groups independent prerequisites and puts the join on the next layer', () => {
  const a = task('a'), b = task('b'), c = task('review','a','b'), d = task('approve','review');
  expect(analyzePlan([d,c,a,b])).toEqual({ layers:[[a,b],[c],[d]], unresolved:[], missing:[],parallelLayers:1 });
});
it('never labels missing, cyclic or ambiguous dependencies as parallel work', () => {
  const a = task('a'), b = task('b','missing'), c = task('c','d'), d = task('d','c');
  expect(analyzePlan([a,b,c,d])).toEqual({ layers:[[a]], unresolved:[b,c,d], missing:['missing'],parallelLayers:0 });
  expect(analyzePlan([a,a]).layers).toEqual([]);
});
