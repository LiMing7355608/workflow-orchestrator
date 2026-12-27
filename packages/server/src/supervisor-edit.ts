import {randomUUID} from 'node:crypto';
import {lstat,realpath,readFile,writeFile,rename,unlink,mkdir,link} from 'node:fs/promises';
import {join,resolve,dirname,isAbsolute,relative} from 'node:path';

export type ProjectEdit = {path:string; before:string|null; after:string};
const writing = new Set<string>();

// New files use create-if-absent. Existing files require a unique exact match.
// Do not follow junctions, edit orchestration state or replace linked files.
export async function editProjectFile(root:string, edit:ProjectEdit, canWrite:()=>boolean) {
  if(!canWrite())throw Error('inactive run');
  const base=await realpath(root);
  const parts=edit.path.split(/[\\/]/);
  if(parts.some(p=>!p || p==='.' || p==='..' || /[:\x00-\x1f]|[. ]$/.test(p) ||
    /^(?:\.git|\.workflow-orchestrator|\.workflow-orchestrator-.*|con|aux|prn|nul|com\d|lpt\d)(?:$|[.])/i.test(p)))
    throw Error('protected or invalid project path');
  const target=resolve(base,...parts);
  if(isAbsolute(relative(base,target)) || relative(base,target).startsWith('..'))throw Error('outside project');
  const key=process.platform==='win32'?target.toLowerCase():target;
  if(writing.has(key))throw Error('another edit is in progress');
  writing.add(key);
  const check=()=>{if(!canWrite())throw Error('run changed or project unavailable');};
  try {
    let dir=base;
    for(const p of parts.slice(0,-1)){
      dir=join(dir,p);
      if(edit.before===null){
        check();
        await mkdir(dir).catch(e=>{if(e.code!=='EEXIST')throw e;});
      }
      const st=await lstat(dir);
      if(!st.isDirectory()||st.isSymbolicLink()||relative(dir,await realpath(dir)))throw Error('unsafe parent');
    }
    let output=edit.after;
    let mode:number|undefined;
    let original:Buffer|undefined;
    if(edit.before!==null){
      const st=await lstat(target);
      if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||st.size>16*1024*1024)throw Error('unsafe or oversized target');
      original=await readFile(target);
      const text=original.toString('utf8');
      if(text.includes('\0')||!original.equals(Buffer.from(text)))throw Error('requires UTF-8 text');
      const i=text.indexOf(edit.before);
      if(i<0 || (edit.before ? text.indexOf(edit.before,i+1)>=0 : text.length>0))
        throw Error('expected a unique exact match; read again');
      output=text.slice(0,i)+edit.after+text.slice(i+edit.before.length);
      if(output===text)throw Error('unchanged');
      mode=st.mode & 0o777;
    }
    const temp=join(dirname(target),'.supervisor-'+randomUUID()+'.tmp');
    check();
    try{
      await writeFile(temp,output,{flag:'wx',mode:mode??0o600});
      if(relative(dir,await realpath(dir)))throw Error('directory changed');
      if(original){
        const now=await lstat(target);
        if(!now.isFile()||now.nlink!==1||!(await readFile(target)).equals(original))throw Error('file changed');
        check();
        await rename(temp,target);
      }else{
        check();
        await link(temp,target);
      }
    }finally{await unlink(temp).catch(()=>{});}
  }finally{writing.delete(key);}
}
