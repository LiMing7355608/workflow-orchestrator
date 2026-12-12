import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect,it } from 'vitest';
import { writeProjectZip } from '../src/project-zip.js';
import { releaseRuleDigest, verifyReleaseContract } from '../src/release-contract.js';

it('distinguishes a valid ZIP carrying the wrong result from a correctly integrated result',async()=>{
  const root=await mkdtemp(join(tmpdir(),'release-contract-'));
  try{
    const source=join(root,'content');
    await mkdir(source);
    const commit='a'.repeat(40),file=join(source,'result.json');
    const cases=[{scenario:'百分比计算',path:'result.json',field:'result',equals:220,blocking:true},
      {scenario:'非强制诊断',path:'result.json',field:'status',equals:'ok',blocking:false}];
    await writeFile(file,JSON.stringify({result:200.1,status:'unknown'}));
    const bad=join(root,'bad.zip');
    const badStamp={...await writeProjectZip(source,bad),commit};
    expect(await verifyReleaseContract(bad,badStamp,commit,cases)).toMatchObject({status:'failed',checks:[
      {status:'failed',actual:200.1,expected:220},{status:'failed',blocking:false},
    ]});
    await writeFile(file,JSON.stringify({result:220,status:'unknown'}));
    const good=join(root,'good.zip');
    const goodStamp={...await writeProjectZip(source,good),commit};
    const passed=await verifyReleaseContract(good,goodStamp,commit,cases);
    expect(passed).toMatchObject({status:'passed',evidence:{
      scope:'archive-json',archiveSha256:goodStamp.digest,commit,rulesSha256:releaseRuleDigest(cases),
      outcome:'passed',required:1,counts:{passed:1,failed:1,unavailable:0},behavior:'not-executed',humanApproval:'unchanged',signed:false,
    },checks:[
      {status:'passed',actual:220},{status:'failed',blocking:false},
    ]});
    const changed=[{...cases[0]!,equals:219},cases[1]!];
    expect(releaseRuleDigest(changed)).not.toBe(releaseRuleDigest(cases));
    expect(releaseRuleDigest(cases.map(c=>({...c})))).toBe(releaseRuleDigest(cases));
    expect(await verifyReleaseContract(good,goodStamp,commit,changed)).toMatchObject({status:'failed',evidence:{
      archiveSha256:goodStamp.digest,rulesSha256:releaseRuleDigest(changed),outcome:'failed',behavior:'not-executed',
    }});
    expect(await verifyReleaseContract(good,badStamp,commit,cases)).toEqual({status:'mismatch'});
    expect(await verifyReleaseContract(good,goodStamp,'b'.repeat(40),cases)).toEqual({status:'unavailable'});
    expect(await verifyReleaseContract(good,goodStamp,commit,[{...cases[0]!,path:'absent.json'}])).toMatchObject({status:'failed',checks:[{reason:'最终 ZIP 缺少该文件。'}]});
    expect(await verifyReleaseContract(good,goodStamp,commit,[{...cases[0]!,blocking:false}])).toMatchObject({status:'unavailable'});
    await writeFile(file,' '.repeat(70*1024)+JSON.stringify({result:220}));
    const large=join(root,'large.zip');
    const largeStamp={...await writeProjectZip(source,large),commit};
    expect(await verifyReleaseContract(large,largeStamp,commit,cases)).toMatchObject({status:'unavailable',checks:[{status:'unavailable'},{status:'unavailable'}]});
  }finally{await rm(root,{recursive:true,force:true});}
});
