import {createHash,randomUUID} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
const git=promisify(execFile);
import {lstat,realpath,readFile,writeFile,rename,unlink,mkdir,link} from 'node:fs/promises';
import {join,resolve,dirname,isAbsolute,relative} from 'node:path';

export type ProjectEdit = {path:string; before:string|null; after:string} |
  {path:string;operation:'delete_file';expectedSha256:string};
// The project can be edited; credentials, published delivery records and host internals are not project source.
export function protectedProjectPath(path:string) {
  return path.split(/[\\/]/).some(part=>/^(?:\.git|\.workflow-orchestrator(?:-.*)?|workflow-output|node_modules|\.ssh|\.gnupg|\.codex|\.claude|\.kube|\.aws|\.azure|\.gcloud|\.env(?:\..*)?|\.npmrc|\.pypirc|\.netrc|\.git-credentials|credentials?(?:\..*)?|id_(?:rsa|ed25519)(?:\..*)?|.*\.(?:key|pem|pfx|p12))$/i.test(part));
}
const writing = new Set<string>();

// New files use create-if-absent. Existing files require a unique exact match.
// Do not follow junctions, edit orchestration state or replace linked files.
export async function editProjectFile(root:string, edit:ProjectEdit, canWrite:()=>boolean) {
  if(!canWrite())throw Error('inactive run');
  const base=await realpath(root);
  const parts=edit.path.split(/[\\/]/);
  if(protectedProjectPath(edit.path) || parts.some(p=>!p || p==='.' || p==='..' || /[:\x00-\x1f]|[. ]$/.test(p) ||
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
      if('before' in edit && edit.before===null){
        check();
        await mkdir(dir).catch(e=>{if(e.code!=='EEXIST')throw e;});
      }
      const st=await lstat(dir);
      if(!st.isDirectory()||st.isSymbolicLink()||relative(dir,await realpath(dir)))throw Error('unsafe parent');
    }
    if('expectedSha256' in edit){
      const st=await lstat(target);
      if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||st.size>16*1024*1024 || relative(target,await realpath(target)))
        throw Error('requires a regular, unlinked file up to 16 MiB');
      const original=await readFile(target);
      if(createHash('sha256').update(original).digest('hex')!==edit.expectedSha256)throw Error('file changed; inspect again');
      // Automatic deletion is reversible only if these exact bytes are still in the current commit,
      // not merely a file with the same name. Do not touch dirty/untracked/staged user work.
      const file=parts.join('/'), common=['--no-optional-locks','--literal-pathspecs','-c','core.fsmonitor=false'];
      const opts={cwd:base,windowsHide:true,timeout:8000,maxBuffer:17*1024*1024};
      const head=(await git('git',[...common,'rev-parse','--verify','HEAD'],opts)).stdout.trim();
      if(!/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(head))throw Error('no committed source revision');
      const tree=(await git('git',[...common,'ls-tree','-z',head,'--',file],opts)).stdout;
      const entry=/^100(?:644|755) blob ([a-f0-9]{40}(?:[a-f0-9]{24})?)\t([^\0]+)\0$/u.exec(tree);
      if(!entry || entry[2]!==file)throw Error('only a file at the current committed revision is recoverable');
      const blob=(await git('git',[...common,'cat-file','blob',entry[1]!],{...opts,encoding:'buffer'})).stdout;
      if(!blob.equals(original))throw Error('working bytes differ from the recoverable committed version');
      const staged=(await git('git',[...common,'diff','--cached','--no-ext-diff','--name-only','-z',head,'--',file],opts)).stdout;
      if(staged)throw Error('staged user changes are protected');
      if(relative(dir,await realpath(dir)))throw Error('directory changed');
      check();
      // Rename first, recheck the identity and contents we actually removed. Never overwrite a racing writer.
      const tomb=join(dir,'.supervisor-'+randomUUID()+'.pending-delete');
      await rename(target,tomb);
      try {
        const moved=await lstat(tomb);
        if(moved.dev!==st.dev || moved.ino!==st.ino || !moved.isFile() || moved.nlink!==1 ||
          !(await readFile(tomb)).equals(original) || relative(dir,await realpath(dir)))throw Error('file changed during deletion');
        check();
      }catch(error){
        // A concurrently recreated target wins. Keep the displaced data intact if restoration collides.
        await link(tomb,target).then(()=>unlink(tomb)).catch(()=>{});throw error;
      }
      await unlink(tomb);return;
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
