import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync, unlinkSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
if (process.platform === 'win32') {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const framework = resolve(process.env.SystemRoot || 'C:/Windows', 'Microsoft.NET');
  const csc = ['Framework64','Framework'].map(dir => resolve(framework, dir, 'v4.0.30319/csc.exe')).find(existsSync);
  if (!csc) throw new Error('The Windows .NET Framework C# compiler is required for the desktop native helpers.');
  const out = resolve(root,'dist'); mkdirSync(out,{recursive:true});
  // Visual-only iterations must not replace the separate key-protection helper.
  if (!process.argv.includes('--glyph-only')) {
    execFileSync(csc, ['/nologo','/optimize+','/target:winexe','/platform:anycpu','/codepage:65001','/reference:System.Security.dll',
      '/out:'+resolve(out,'provider-key-protection.exe'),resolve(root,'src/windows-provider-key.cs')], {stdio:'inherit',windowsHide:true});
  }
  const icon = resolve(root,'branding/workflow-waveball-mono.ico');
  const source = readFileSync(icon);
  const entries = Array.from({length:source.readUInt16LE(4)}, (_,i)=>6+16*i);
  const p = entries.find(o => source[o] === 0 && source[o+1] === 0);
  if (p === undefined) throw new Error('Missing 256x256 launch icon');
  const off=source.readUInt32LE(p+12), length=source.readUInt32LE(p+8);
  if(off+length>source.length || source.readUInt32BE(off)!==0x89504e47) throw new Error('Expected embedded 256px PNG');
  const png = resolve(out,'launch-glyph.build.png'); writeFileSync(png,source.subarray(off,off+length));
  try { execFileSync(csc, ['/nologo','/optimize+','/target:winexe','/platform:anycpu','/codepage:65001','/reference:System.Drawing.dll','/reference:System.Windows.Forms.dll',
    '/out:'+resolve(out,'launch-glyph.exe'),'/win32icon:'+icon,'/resource:'+png+',workflow.png',resolve(root,'src/windows-glyph.cs')], {stdio:'inherit',windowsHide:true}); } finally { unlinkSync(png); }
}
