import { openSingleFile } from './single-file.js';
import { execFile } from 'node:child_process';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, readdir, realpath, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { promisify } from 'node:util';
import { isWorkspaceFilePath, type RunFacts, type SavedTaskFiles } from '@orchestrator/core';
import { verifyArchiveIntegrity } from './archive-integrity.js';
import { deliveryDirectory } from './deliveries.js';
import { ownedPath, projectRunPath } from './project-files.js';

const exec = promisify(execFile);
const oid = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const marker = 'orchestrator-owner-v1.json';
const same = (a:string,b:string) => relative(resolve(a),resolve(b)) === '';
const validSlot = (slot:string) => /^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,126}$/.test(slot) && slot !== '.' && slot !== '..';
async function git(cwd:string, ...args:string[]) {
  // No pager, prompts, optional index locks, external diff, fsmonitor or status caches.
  return (await exec('git', ['--no-optional-locks','-c','core.fsmonitor=false','-c','core.untrackedCache=false',
    '-c','core.quotepath=false',...args], {cwd,windowsHide:true,timeout:30_000,maxBuffer:8*1024*1024,
    env:{...Object.fromEntries(Object.entries(process.env).filter(([key])=>!/^GIT_/i.test(key))),GIT_TERMINAL_PROMPT:'0',GIT_ALLOW_PROTOCOL:'',GIT_NO_LAZY_FETCH:'1',GIT_NO_REPLACE_OBJECTS:'1'}})).stdout;
}
interface Owner { version:1; run:string; slot:string; directory:string; admin:string; common:string; token:string }

/** Never claim pre-existing directories, custom/legacy scratch roots, or default project checkouts.
 * A fresh Git administrative directory and a private run receipt must agree on the birth token. */
export async function recordCheckoutBirth(root:string, worktrees:string, run:string, slot:string) {
  try {
    if (!validSlot(slot) || !same(worktrees, await ownedPath(root,'.workflow-orchestrator','worktrees'))) return;
    const dir = await ownedPath(root,'.workflow-orchestrator','worktrees',run,slot);
    const {admin,common} = await adminDirs(root,dir);
    if (!same(await realpath(root),root) || !same(await realpath(dir),dir)) return;
    const owner:Owner = {version:1,run,slot,directory:dir,admin,common,token:randomUUID()};
    // Every newly created checkout receives a fresh immutable receipt; old ones are never overwritten.
    // A new revision may legitimately recreate a retired checkout on its retained branch.
    const ledger=await projectRunPath(root,run,'checkout-owners',slot,owner.token+'.json');
    await mkdir(dirname(ledger),{recursive:true});
    await writeFile(await ownedPath(admin,marker),JSON.stringify(owner),{flag:'wx',mode:0o600});
    await writeFile(ledger,JSON.stringify(owner),{flag:'wx',mode:0o600});
  } catch { /* No ownership evidence = never automatically remove. The user's run can proceed. */ }
}

async function adminDirs(root:string, dir:string) {
  const common = resolve(root,(await git(root,'rev-parse','--git-common-dir')).trim());
  const localCommon = resolve(dir,(await git(dir,'rev-parse','--git-common-dir')).trim());
  const admin = resolve((await git(dir,'rev-parse','--absolute-git-dir')).trim());
  const link = await lstat(join(dir,'.git'));
  if (!link.isFile() || link.nlink!==1 || link.isSymbolicLink() || !same(await realpath(common),common) ||
      !same(localCommon,common) || !same(dirname(admin),join(common,'worktrees')) ||
      !same(await realpath(admin),admin) || !same((await git(dir,'rev-parse','--show-toplevel')).trim(),dir))
    throw Error('unregistered checkout');
  return {admin,common};
}

export function signedCheckoutPlan(run:RunFacts) {
  const s=run.supervisor, snap=s?.deliveries.at(-1), sign=s?.receipts.at(-1);
  if (!s || !snap || !sign || !run.completedAt || run.pausedAt || s.awaitingConfirmation || Object.keys(s.holds).length ||
      sign.actor!=='user' || sign.kind!=='confirm' || sign.at!==run.completedAt || sign.deliveryVersion!==snap.version ||
      snap.version!==s.deliveryVersion || sign.graphVersion!==s.graphVersion || snap.graphVersion+1!==s.graphVersion ||
      run.nodeOrder.length!==snap.nodeIds.length || run.nodeOrder.some(id=> !snap.nodeIds.includes(id) ||
        !run.nodes[id]?.finishedAt || run.nodes[id]?.failureReason || run.nodes[id]?.interruptedAt || run.nodes[id]?.evidenceStale || run.nodes[id]?.controlHold)) return;
  const merge=run.nodeOrder.map(id=>run.nodes[id]!).filter(n=>n.action==='merge' && n.mergeReceipt?.commit && n.delivery?.archive)
    .sort((a,b)=>b.finishedAt!.localeCompare(a.finishedAt!))[0];
  const release=merge?.delivery, archive=release?.archive, receipt=merge?.mergeReceipt;
  if (!merge || !receipt || !archive || !release || !oid.test(archive.commit) ||
      receipt.commit!==archive.commit || merge.mergedBranch!=='run/'+run.id ||
      !snap.outputs.some(o=>o.nodeId===merge.id && o.commit===archive.commit && o.revision===release.revision) ||
      !receipt.merged.length) return;
  const nodes=[];
  for(const id of new Set(receipt.merged)) {
    const node=run.nodes[id];
    if (!node || !validSlot(id) || id==='_integration' || node.type!=='implement' ||
        !node.publishedCommit || !oid.test(node.publishedCommit) || !node.delivery?.revision ||
        !snap.outputs.some(o=>o.nodeId===id && o.commit===node.publishedCommit && o.revision===node.delivery?.revision)) return;
    nodes.push({slot:id,branch:'node/'+run.id+'/'+id,commit:node.publishedCommit,ref:'refs/orchestrator/published/'+run.id+'/'+id+'/commit',delivery:node.delivery});
  }
  return {archive, merge, release, nodes, key:snap.version+':'+archive.commit+':'+release.revision};
}

async function ownerMatches(root:string,run:string,slot:string,dir:string,admin:string,common:string) {
  const read = async (path:string) => { const fd=await openSingleFile(path,undefined,4096); try{return await fd.readFile('utf8');}finally{await fd.close();} };
  const b=await read(await ownedPath(admin,marker)), s=JSON.parse(b) as Owner;
  if(typeof s.token!=='string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(s.token))return false;
  const a=await read(await projectRunPath(root,run,'checkout-owners',slot,s.token+'.json'));
  return a===b && s.version===1 && s.run===run && s.slot===slot &&
    same(s.directory,dir) && same(s.admin,admin) && same(s.common,common);
}

/** Git ignores several kinds of bytes: ignored files, empty directories, skip-worktree/assume-unchanged,
 * symlinks, and nested repositories. No automatic deletion if ANY such content exists. */
async function cleanRegularCheckout(dir:string,admin:string) {
  const operations=/^(?:locked|.*\.lock|MERGE_HEAD|REBASE_HEAD|BISECT_START|CHERRY_PICK_HEAD|REVERT_HEAD|AUTO_MERGE|rebase-apply|rebase-merge|sequencer)$/i;
  if ((await readdir(admin)).some(n=>operations.test(n))) return false;
  if ((await git(dir,'status','--porcelain=v1','-z','--ignored=matching','--untracked-files=all','--ignore-submodules=none')).length) return false;
  const index=(await git(dir,'ls-files','--stage','-z')).split('\0').filter(Boolean);
  const flags=(await git(dir,'ls-files','-v','-z')).split('\0').filter(Boolean);
  if (!flags.every(e=>e.startsWith('H ')) || flags.length!==index.length || index.length>100000) return false;
  const files=new Set<string>(), dirs=new Set<string>();
  for(const row of index) {
    const m=/^100(?:644|755) [a-f0-9]+ 0\t([\s\S]+)$/.exec(row); if(!m) return false;
    const name=m[1]!; const parts=name.split('/');
    if (parts.some(p=>!p || p==='.' || p==='..' || p.toLowerCase()==='.git')) return false;
    files.add(name);
    let prefix=''; for (const part of parts.slice(0,-1)){prefix+=part+'/';dirs.add(prefix);}
  }
  const pending=['']; let seen=0;
  while(pending.length) {
    const prefix=pending.pop()!;
    for(const entry of await readdir(join(dir,prefix),{withFileTypes:true})) {
      const name=prefix+entry.name;
      if(entry.isSymbolicLink()) return false; // includes Windows junctions
      if(name==='.git' && entry.isFile())continue;
      if(entry.isDirectory() && dirs.has(name+'/')) pending.push(name+'/');
      else if(entry.isFile() && files.has(name)) {
        const f=await lstat(join(dir,name));
        if(!f.isFile() || f.nlink!==1) return false;
        seen++;
      }
      else return false;
    }
  }
  return seen===files.size;
}


/** In-memory birth identity for disposable planner/reviewer checkouts. A branch name is not
 * evidence of who created a directory, and uncommitted or ignored bytes are never in that branch. */
export async function checkoutBirthKey(dir:string) {
  const st=await lstat(join(dir,'.git'),{bigint:true});
  return st.isFile() && st.ino!==0n ? [st.dev,st.ino,st.birthtimeNs].join(':') : undefined;
}
export async function releaseCleanTransient(root:string,dir:string,branch:string,born?:string) {
  try {
    if(!born || !same(await realpath(dir),dir) ||
        (await checkoutBirthKey(dir))+':'+(await git(dir,'rev-parse','HEAD')).trim()!==born)return false;
    const {admin}=await adminDirs(root,dir);
    if((await git(dir,'symbolic-ref','HEAD')).trim()!=='refs/heads/'+branch || !await cleanRegularCheckout(dir,admin)) return false;
    await git(root,'worktree','remove','--',dir);return true;
  } catch {return false;}
}

/** The visible manifest is only a sample for large integrated releases; the separate full ZIP is verified by digest. */
export async function readableEvidence(directory:string, delivery:SavedTaskFiles) {
  if (!same(await realpath(directory),directory) || !(await lstat(directory)).isDirectory() || !Array.isArray(delivery.files))return false;
  for(const f of delivery.files){
    if(!isWorkspaceFilePath(f.path) || !Number.isSafeInteger(f.bytes) || f.bytes<0)return false;
    const handle=await openSingleFile(join(directory,...f.path.split('/')),f.bytes).catch(()=>undefined);
    if(!handle)return false;
    await handle.close();
  }
  return true;
}

export type CheckoutCompaction = {removed:string[]; kept:string[]; reason?:string};
/** Per-candidate, fail closed. Never discover candidates by scanning a user's arbitrary folders.
 * No branch/ref deletion, force, prune, gc, generic recursive removal or network calls. */
export async function compactSignedCheckouts(root:string, run:RunFacts, stillIdle:()=>boolean):Promise<CheckoutCompaction> {
  const result:CheckoutCompaction={removed:[],kept:[]};
  const p=signedCheckoutPlan(run);
  if (!p || !stillIdle()) return {...result,reason:'not-signed-or-busy'};
  // An OS-released, local-only mutex prevents two application processes from retiring a checkout
  // concurrently. An occupied/stale socket never authorises unlinking it. No TCP listener.
  const key=createHash('sha256').update((process.platform==='win32'?resolve(root).toLowerCase():resolve(root))+'\0'+run.id).digest('hex').slice(0,32);
  const address=process.platform==='win32'?'\\\\.\\pipe\\workflow-retire-'+key : process.platform==='linux'?'\0workflow-retire-'+key : join(tmpdir(),'wf-retire-'+key+'.sock');
  const lease=createServer(socket=>socket.destroy());
  try {
    if(!same(root,await realpath(root)))return {...result,reason:'unverified-root'};
    const owners=await projectRunPath(root,run.id,'checkout-owners');
    if(!(await lstat(owners)).isDirectory())return {...result,reason:'unknown-owner'};
    const slots=[...p.nodes.map(n=>n.slot),'_integration'];
    let exists=false;
    for(const slot of slots) {
      const d=await ownedPath(root,'.workflow-orchestrator','worktrees',run.id,slot);
      const info=await lstat(d).catch(e=>{if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;});
      if(info?.isDirectory()){exists=true;break;}
    }
    // Do not rehash old ZIPs or mark an already collected release busy on every launch.
    if(!exists)return {...result,reason:'already-retired'};
    const acquired=await new Promise<boolean>(resolveLock=>{lease.once('error',()=>resolveLock(false));lease.listen({path:address,exclusive:true},()=>resolveLock(true));});
    if(!acquired || !stillIdle()) return {...result,reason:'busy'};
    const integrationRef='refs/orchestrator/integration/'+run.id+'/commit';
    if((await git(root,'rev-parse','--verify',integrationRef)).trim()!==p.archive.commit ||
       !(await git(root,'for-each-ref','--format=%(objectname)','refs/orchestrator/integration/'+run.id+'/receipts/')).split(/\r?\n/).includes(p.archive.commit))
      return {...result,reason:'missing-merge-receipt'};
    if(!await readableEvidence(await deliveryDirectory(root,run.id,p.merge.id,p.release,'integrated'),p.release) ||
       await verifyArchiveIntegrity(await projectRunPath(root,run.id,'output',p.release.revision+'.zip'),p.archive)!=='matched')
      return {...result,reason:'archive-not-verified'};
    const pointer=await projectRunPath(root,run.id,'output','current.json');
    const pointerStat=await lstat(pointer);
    if(!pointerStat.isFile()||pointerStat.size>2_000_000)return {...result,reason:'unverified-index'};
    const current=JSON.parse(await readFile(pointer,'utf8'));
    if(current.revision!==p.release.revision || current.commit!==p.archive.commit || current.archive?.digest!==p.archive.digest)
      return {...result,reason:'unverified-index'};
    for (const n of p.nodes) {
      if(!await readableEvidence(await deliveryDirectory(root,run.id,n.slot,n.delivery,'task'),n.delivery))
        return {...result,reason:'missing-task-evidence'};
    }
    for(const c of [...p.nodes,{slot:'_integration',branch:'run/'+run.id,ref:integrationRef,commit:p.archive.commit}]) {
      try {
        if(!stillIdle()){result.reason='busy';break;}
        const dir=await ownedPath(root,'.workflow-orchestrator','worktrees',run.id,c.slot);
        if(!same(await realpath(dir),dir))throw Error('path changed');
        const {admin,common}=await adminDirs(root,dir);
        if(!await ownerMatches(root,run.id,c.slot,dir,admin,common))throw Error('not host-owned');
        const branch='refs/heads/'+c.branch;
        const list=(await git(root,'worktree','list','--porcelain')).split(/\r?\n\r?\n/);
        const record=list.map(r=>r.trimEnd().split(/\r?\n/)).find(r=>r.includes('branch '+branch));
        if(!record || !record[0]?.startsWith('worktree ') || !same(record[0].slice(9),dir) ||
            record.some(line=>/^(?:locked|prunable|bare|detached)(?: |$)/.test(line)) ||
            (await git(dir,'symbolic-ref','HEAD')).trim()!==branch || (await git(dir,'rev-parse','HEAD')).trim()!==c.commit ||
            (await git(root,'rev-parse','--verify',c.ref)).trim()!==c.commit)throw Error('not the recorded checkout');
        await git(root,'merge-base','--is-ancestor',c.commit,p.archive.commit);
        if (!await cleanRegularCheckout(dir,admin)||!stillIdle())throw Error('not clean/idle');
        // A branch or ownership receipt can change while a large checkout is inspected.
        const tips=(await git(dir,'rev-parse','HEAD',c.ref,branch,integrationRef)).trim().split(/\r?\n/);
        if(tips.join(':')!==[c.commit,c.commit,c.commit,p.archive.commit].join(':') ||
            (await git(dir,'symbolic-ref','HEAD')).trim()!==branch || !await ownerMatches(root,run.id,c.slot,dir,admin,common) || !stillIdle())
          throw Error('checkout changed during inspection');
        // Recheck auxiliary bytes (including ignored files) after refs/receipt I/O; Git then
        // rechecks registration, ordinary dirt and Git locks at its own removal boundary.
        if((await git(dir,'status','--porcelain=v1','-z','--ignored=matching','--untracked-files=all','--ignore-submodules=none')).length || !stillIdle())
          throw Error('checkout changed during verification');
        await git(root,'worktree','remove','--',dir);
        result.removed.push(c.slot);
      } catch {result.kept.push(c.slot);}
    }
  } catch {result.reason='unverified-or-unavailable';}
  finally { if(lease.listening) await new Promise<void>(done=>lease.close(()=>done())); }
  return result;
}
