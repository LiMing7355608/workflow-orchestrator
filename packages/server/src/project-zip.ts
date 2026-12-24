import { createHash } from 'node:crypto';
import { open, readdir } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { join } from 'node:path';
import { createDeflateRaw } from 'node:zlib';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { isWorkspaceFilePath } from '@orchestrator/core';

// Portable classic ZIP (UTF-8 filenames, deflate, data descriptors). Only archive
// regular files from the validated snapshot; never follow a symlink, junction or node worktree.
export function archiveSafePath(name:string) {
  if (!isWorkspaceFilePath(name) || name.split('/').some(part => /^(?:\.worktrees|\.workflow-orchestrator|workflow-output)$/i.test(part))) return false;
  return !name.split('/').some(part =>
    /^(?:node_modules|\.pnpm-store|\.npm|\.venv|venv|__pycache__|\.ssh|\.aws|\.azure|\.docker|\.kube|\.gnupg|\.pytest_cache|\.npmrc|\.pypirc|\.netrc|_netrc|\.env(?:\..*)?|id_(?:rsa|ecdsa|ed25519)(?:\.pub)?|\.git-credentials)$/i.test(part) ||
    /\.(?:pem|pfx|p12|key|jks|keystore|pyc)$/i.test(part) ||
    /^(?:(?:.*[-_.])?(?:credentials?|secrets?|tokens?|service[-_]?account)(?:[-_.].*)?\.(?:json|ya?ml|toml|ini|txt|xml|properties)|(?:credentials?|secrets?|tokens?))$/i.test(part));
}
const table = Array.from({length: 256}, (_, n) => {
  for (let i=0;i<8;i++) n = n & 1 ? (n >>> 1) ^ 0xedb88320 : n >>> 1;
  return n >>> 0;
});
export async function writeProjectZip(root: string, destination: string, macLaunch?: string) {
  const out = await open(destination, 'wx');
  let offset = 0;
  const hash = createHash('sha256');
  const central: Buffer[] = [];
  async function emit(b: Buffer) {
    if (offset + b.length >= 0xffffffff) throw new Error('ZIP 超过 4 GiB，请使用本地成品目录。');
    await out.writeFile(b); hash.update(b); offset += b.length;
  }
  async function visit(dir: string, prefix: string) {
    const entries = await readdir(dir, {withFileTypes:true});
    entries.sort((a,b) => a.name.localeCompare(b.name));
    for (const ent of entries) {
      const name = prefix + ent.name;
      if (!archiveSafePath(name) || ent.isSymbolicLink()) continue;
      const path=join(dir,ent.name);
      if(ent.isDirectory()) { await visit(path,name+'/'); continue; }
      if(!ent.isFile()) continue;
      if(central.length>=65534) throw new Error('ZIP 文件过多，请使用本地成品目录。');
      const bytes=Buffer.from(name);
      if(bytes.length>65535) throw new Error('ZIP 路径过长。');
      const start=offset;
      const h=Buffer.alloc(30);
      h.writeUInt32LE(0x04034b50); h.writeUInt16LE(20,4); h.writeUInt16LE(0x808,6);
      h.writeUInt16LE(8,8); h.writeUInt16LE(33,12); h.writeUInt16LE(bytes.length,26);
      await emit(h); await emit(bytes);
      let size=0, crc=0xffffffff;
      const dataOffset=offset;
      await pipeline(createReadStream(path),new Transform({transform(chunk: Buffer, enc, cb) {
        size+=chunk.length;
        if(size>=0xffffffff) { cb(new Error('单文件超过 ZIP 限制。'));return; }
        for(const byte of chunk) crc = (crc >>> 8) ^ table[(crc ^ byte) & 255]!;
        cb(null,chunk);
      }}), createDeflateRaw(),async function (chunks) {for await (const chunk of chunks) await emit(Buffer.from(chunk));});
      const packed=offset-dataOffset;
      crc=(crc^0xffffffff)>>>0;
      const dd=Buffer.alloc(16); dd.writeUInt32LE(0x08074b50);dd.writeUInt32LE(crc,4);dd.writeUInt32LE(packed,8);dd.writeUInt32LE(size,12);await emit(dd);
      const c=Buffer.alloc(46); c.writeUInt32LE(0x02014b50);c.writeUInt16LE(20,4);c.writeUInt16LE(20,6);
      c.writeUInt16LE(0x808,8);c.writeUInt16LE(8,10);c.writeUInt16LE(33,14);c.writeUInt32LE(crc,16);
      c.writeUInt32LE(packed,20);c.writeUInt32LE(size,24);c.writeUInt16LE(bytes.length,28);c.writeUInt32LE(start,42);
      if (name === macLaunch) {
        c.writeUInt16LE(0x0314, 4); // Unix creator, ZIP 2.0
        c.writeUInt32LE(0o100755 * 65536, 38);
      }
      central.push(Buffer.concat([c,bytes]));
    }
  }
  try {
    await visit(root,'');const start=offset;
    for(const c of central) await emit(c);
    const end=Buffer.alloc(22);end.writeUInt32LE(0x06054b50);end.writeUInt16LE(central.length,8);
    end.writeUInt16LE(central.length,10);end.writeUInt32LE(offset-start,12);end.writeUInt32LE(start,16);await emit(end);
    return { algorithm: 'sha256' as const, digest: hash.digest('hex'), bytes: offset };
  } finally {await out.close();}
}
