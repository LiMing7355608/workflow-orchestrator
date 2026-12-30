import {execFile} from 'node:child_process';
import {stat} from 'node:fs/promises';
import {delimiter, isAbsolute, join, win32} from 'node:path';
import {promisify} from 'node:util';
import {isWorkspaceFilePath, type NodeFacts} from '@orchestrator/core';
const exec=promisify(execFile);
const prefix='节点产物保存失败：未找到已写入的交付文件。';

/** Never derive a gap or a browser requirement from a worker's prose or filename. */
export function missingDelivery(node:NodeFacts) {
  const saved=node.recovery, expected=node.deliverables;
  if(!node.failureReason?.startsWith(prefix) || node.publication || node.publishedCommit || node.delivery ||
     !saved || saved.storage!=='evidence' || !saved.files.length || saved.files.length!==saved.fileCount ||
     !saved.recoveryMissing?.length || saved.removed?.length || !expected?.length || expected.some(d=>d.kind==='remove'))return;
  const declared=new Set(expected.map(d=>d.path));
  const observed=[...saved.files.map(f=>f.path), ...saved.recoveryMissing];
  if(observed.length!==expected.length || new Set(observed).size!==expected.length ||
    !observed.every(path=>declared.has(path)&&isWorkspaceFilePath(path)))return;
  return {saved:saved.fileCount,missing:saved.recoveryMissing};
}

export type CaptureBrowser='Chrome'|'Edge';
export function requiredCaptureBrowser(node:NodeFacts):CaptureBrowser|undefined {
  const receipt=missingDelivery(node);
  if(!receipt)return;
  const missing=new Set(receipt.missing);
  const browsers=new Set<CaptureBrowser>();
  for(const d of node.deliverables!.filter(x=>missing.has(x.path))){
    const s=d.description??'';
    // Specific frozen photo requirements only. Alternatives, illustrations, mocks and
    // unspecified engines are not positive evidence of a local browser prerequisite.
    if(!/\.(?:png|webp|jpe?g)$/i.test(d.path) || !/(?:实机截图|真实截图|real[- ]browser screenshot|actual screenshot)/i.test(s) ||
      /(?:可选|或|替代|任选|模拟|示意|optional|\bor\b|instead|mock)/i.test(s))return;
    const chrome=/\b(?:Google )?Chrome\b/i.test(s),edge=/\b(?:Microsoft )?Edge\b/i.test(s);
    if(chrome===edge)return;
    browsers.add(chrome?'Chrome':'Edge');
  }
  return browsers.size===1?[...browsers][0]:undefined;
}

/** Discovery only. Never runs a browser, downloads a dependency or claims that
 * an existing executable proves a successful capture. Human retry remains available
 * for an explicitly managed remote lab/portable installation. */
export async function hasLocalCaptureBrowser(browser:CaptureBrowser):Promise<boolean> {
  if(process.platform!=='win32')return true; // unknown there: do not block.
  const chrome=browser==='Chrome', file=chrome?'chrome.exe':'msedge.exe';
  const env=process.env, paths=new Set<string>();
  const add=(p:string|undefined)=>{p=p?.trim().replace(/^"|"$/g,'');if(p && win32.isAbsolute(p) && !p.startsWith('\\\\') && win32.basename(p).toLowerCase()===file)paths.add(p);};
  for(const key of chrome?['CHROME_BIN','CHROME_PATH','GOOGLE_CHROME_BIN','PUPPETEER_EXECUTABLE_PATH']:['EDGE_BIN','EDGE_PATH','MSEDGE_PATH'])add(env[key]);
  for(const base of [env.ProgramFiles,env['ProgramFiles(x86)'],env.LOCALAPPDATA])if(base)
    add(join(base,chrome?'Google':'Microsoft',chrome?'Chrome':'Edge','Application',file));
  for(const dir of (env.PATH??'').split(delimiter))if(isAbsolute(dir)&&!dir.startsWith('\\\\'))add(join(dir,file));
  const exists=async(p:string)=>stat(p).then(s=>s.isFile(),()=>false);
  for(const path of paths)if(await exists(path))return true;
  // A custom install may only be registered in App Paths. Use the fixed system
  // utility without a shell. The registry value is a candidate path, never code.
  const sys=env.SystemRoot;if(!sys||!win32.isAbsolute(sys))return false;
  for(const key of ['HKCU\\Software','HKLM\\Software','HKLM\\Software\\WOW6432Node']){
    try{const {stdout}=await exec(join(sys,'System32','reg.exe'),['query',key+'\\Microsoft\\Windows\\CurrentVersion\\App Paths\\'+file,'/ve'],
      {timeout:2000,windowsHide:true,maxBuffer:8192,encoding:'utf8'});
      const raw=stdout.match(/\bREG_SZ[ \t]+([^\r\n]+)/i)?.[1]?.trim().replace(/^"|"$/g,'');
      if(raw && win32.isAbsolute(raw) && !raw.startsWith('\\\\') && win32.basename(raw).toLowerCase()===file && await exists(raw))return true;
    }catch{ /* Missing/disabled discovery is not proof of usable local chrome. */ }
  }
  return false;
}

export async function localCaptureBlock(node:NodeFacts,probe:(b:CaptureBrowser)=>Promise<boolean>=hasLocalCaptureBrowser) {
  const browser=requiredCaptureBrowser(node);
  if(!browser || await probe(browser))return;
  const gap=missingDelivery(node)!;
  return `已保留 ${gap.saved} 件，缺 ${gap.missing.length} 张 ${browser} 实机截图。本机未检测到 ${browser}，未重复调用 Agent。可配置该浏览器后补采，或确认新的浏览器验收范围；不会用其他浏览器冒充。`;
}
