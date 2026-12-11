import { describe,expect,it } from 'vitest';
import { compareReleaseContracts } from '../src/release-regression.js';

const percent={path:'result.json',field:'result',scenario:'百分比计算',equals:220,blocking:true};
const divide={path:'result.json',field:'error',scenario:'除零错误码',equals:'DIVIDE_BY_ZERO',blocking:true};
const newRule={path:'result.json',field:'precision',scenario:'精度',equals:2,blocking:true};
const receipt=(rule:typeof percent|typeof divide|typeof newRule,status:'passed'|'failed'|'unavailable',actual?:number|string)=>
  ({...rule,expected:rule.equals,status,reason:'fixture',actual});
const old=[receipt(percent,'failed',200.1),receipt(divide,'passed','DIVIDE_BY_ZERO')];
const next=[receipt(percent,'passed',220),receipt(divide,'failed','WRONG'),receipt(newRule,'passed',2)];
const nodes=[{id:'calc',type:'implement',deliverables:[{path:'result.json'}]}];

describe('release regression comparison',()=>{
  it('finds a repair and a regression under exactly the same frozen rules, with unique routing',()=>{
    const report=compareReleaseContracts([percent,divide],[percent,divide,newRule],old,next,nodes);
    expect(report).toMatchObject([
      {change:'fixed',before:{actual:200.1},after:{actual:220}},
      {change:'regressed',owner:'calc',before:{actual:'DIVIDE_BY_ZERO'},after:{actual:'WRONG'}},
      {change:'added',after:{actual:2}},
    ]);
    expect(compareReleaseContracts([divide],[divide],old,next,[...nodes,{...nodes[0]!,id:'another'}])[0]).not.toHaveProperty('owner');
  });
  it('does not turn missing, changed, duplicate, removed or unverified rules into wins',()=>{
    expect(compareReleaseContracts([percent,divide],[percent,divide],[],next).map(r=>r.change)).toEqual(['unverified','unverified']);
    expect(compareReleaseContracts([percent,divide],[{...percent,equals:200}],old,next).map(r=>r.change)).toEqual(['different','different']);
    expect(compareReleaseContracts([percent,percent],[percent],old,next)[0]?.change).toBe('different');
    expect(compareReleaseContracts([percent],[percent],old,[receipt(percent,'unavailable')])[0]?.change).toBe('unverified');
  });
});
