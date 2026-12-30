// Trusted Electron main process embedded only in verified Windows export packages.
export const verifiedDesktopShell = String.raw`'use strict';
const { app, BrowserWindow, dialog, session } = require('electron');
const fs = require('node:fs'), fsp = fs.promises;
const { join, dirname, resolve, delimiter, basename } = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const net = require('node:net'), http = require('node:http');
const { spawn, execFileSync } = require('node:child_process');
const { pipeline } = require('node:stream/promises'), { createGunzip } = require('node:zlib');
const payload = join(process.resourcesPath,'payload');
const config = JSON.parse(fs.readFileSync(join(__dirname,'release.json'),'utf8'));
const local = process.env.LOCALAPPDATA || app.getPath('appData');
const profile = join(local,'WorkflowDesktopApps',config.appId);
fs.mkdirSync(profile,{recursive:true}); app.setPath('userData',profile); app.setAppUserModelId('WorkflowDesktop.'+config.appId);
app.commandLine.appendSwitch('disable-background-networking'); app.commandLine.appendSwitch('no-proxy-server');
let child, win, scratch, quitting=false, ready=false;
let stopping=false;
const watchdog=[
  'import sys,runpy,os,threading,ctypes,_thread,signal,time',
  'from pathlib import Path',
  'from ctypes import wintypes',
  'pid=int(sys.argv.pop(1)); marker=Path(sys.argv.pop(1)); script=sys.argv.pop(1)',
  'k=ctypes.WinDLL("kernel32",use_last_error=True); k.OpenProcess.argtypes=[wintypes.DWORD,wintypes.BOOL,wintypes.DWORD]; k.OpenProcess.restype=wintypes.HANDLE',
  'k.WaitForSingleObject.argtypes=[wintypes.HANDLE,wintypes.DWORD]; k.WaitForSingleObject.restype=wintypes.DWORD',
  'handle=k.OpenProcess(0x00100000,False,pid)',
  'if not handle: raise RuntimeError("desktop parent no longer available")',
  'def watch():',
  '    while k.WaitForSingleObject(handle,300)==258 and not marker.exists(): pass',
  '    if signal.getsignal(signal.SIGTERM) not in (signal.SIG_DFL,signal.SIG_IGN): _thread.interrupt_main(signal.SIGTERM); time.sleep(4)',
  '    os._exit(0)',
  'threading.Thread(target=watch,daemon=True).start()',
  'sys.argv[0]=script; runpy.run_path(script,run_name="__main__")',
].join('\n');
function ownsSocket(pid,port){
 return new Promise(ok=>{
   const netstat=join(process.env.SystemRoot||'C:\\Windows','System32','netstat.exe');
   require('node:child_process').execFile(netstat,['-a','-n','-o','-p','tcp'],{cwd:process.resourcesPath,env:cleanEnv(),windowsHide:true,timeout:4500,maxBuffer:8*1024*1024},(err,out)=>{
     if(err)return ok(false);
     const rows=out.split(/\r?\n/).map(x=>x.trim().split(/\s+/)).filter(x=>x[0]==='TCP'&&x[1]==='127.0.0.1:'+port&&x[2]==='0.0.0.0:0');
     ok(rows.length===1&&Number(rows[0].at(-1))===pid);
   });
 });
}
const wait = ms => new Promise(r=>setTimeout(r,ms));
const log = msg => {try{ fs.appendFileSync(join(profile,'desktop-start.log'),new Date().toISOString()+' '+msg+'\n'); }catch{} };
const hash = b => createHash('sha256').update(b).digest('hex');
const localPath = p => typeof p === 'string' && /^[A-Za-z]:[\\/]/.test(p) && !p.startsWith('\\\\');
function cleanEnv(){
 const env={};for(const k of ['SystemRoot','WINDIR','USERPROFILE','APPDATA','LOCALAPPDATA','TEMP','TMP','SystemDrive','HOMEDRIVE','HOMEPATH','ProgramFiles','ProgramW6432','ProgramFiles(x86)'])if(process.env[k])env[k]=process.env[k];
 env.PATH=process.env.PATH || process.env.Path || '';env.NO_PROXY='127.0.0.1,localhost';env.PYTHONDONTWRITEBYTECODE='1';env.PYTHONIOENCODING='utf-8';return env;
}
function python(){
 const env=cleanEnv(); const dirs=env.PATH.split(delimiter).map(x=>x.trim().replace(/^"|"$/g,'')).filter(x=>localPath(x)&&!/[\\/]WindowsApps[\\/]?$/i.test(x));
 for(const base of [join(local,'Programs','Python'),process.env.ProgramFiles,process.env.ProgramW6432])if(localPath(base))try{for(const p of fs.readdirSync(base,{withFileTypes:true}))if(p.isDirectory()&&/^Python3\d{1,2}$/i.test(p.name))dirs.push(join(base,p.name));}catch{}
 // Only search installed local Python executables, never the delivery, CWD, a URL or a command string.
 for(const dir of [...new Set(dirs)].slice(0,128)){
   const py=join(dir,'python.exe'); if(!fs.existsSync(py))continue;
   try{ const out=execFileSync(py,['-B','-E','-P','-X','utf8','-c',config.pythonProbe,JSON.stringify(config.pins)],{cwd:process.resourcesPath,env,windowsHide:true,encoding:'utf8',timeout:6000});if(out.trim()==='READY')return py; }catch{}
 }
 throw Error('需要本机 Python 3.11+ 及交付锁定依赖：'+config.pins.map(x=>x.join('==')).join('、')+'。不会自动下载。');
}
async function prepare(){
 const runs=join(profile,'runtime');await fsp.mkdir(runs,{recursive:true});scratch=await fsp.mkdtemp(join(runs,'session-'));
 for(const row of config.files){
  if(row.path.split('/').some(s=>!s||s==='.'||s==='..'||/[\\:\u0000]/.test(s)))throw Error('交付路径无效');
  const src=join(payload,...row.path.split('/')); const b=await fsp.readFile(src);
  if(b.length!==row.bytes||hash(b)!==row.sha256)throw Error('交付包文件校验不通过：'+row.path);
  const out=join(scratch,...row.path.split('/'));await fsp.mkdir(dirname(out),{recursive:true});await fsp.writeFile(out,b,{flag:'wx'});
 }
 const data=join(config.reproducibleDemo?scratch:profile,'data');await fsp.mkdir(data,{recursive:true});const db=join(data,'library.db');
 if(fs.existsSync(db)){if(!fs.lstatSync(db).isFile()||fs.lstatSync(db).isSymbolicLink())throw Error('数据库路径无效');return db;}
 if(config.seed){
  const tmp=join(data,'.seed-'+randomUUID()), sha=createHash('sha256'), input=fs.createReadStream(join(payload,'seed.db.gz'));input.on('data',b=>sha.update(b));
  try{let written=0;const cap=new (require('node:stream').Transform)({transform(b,_enc,cb){written+=b.length;cb(written>config.seed.bytes?new Error('模拟数据体积不符'):null,b);}});await pipeline(input,createGunzip(),cap,fs.createWriteStream(tmp,{flags:'wx'}));if(sha.digest('hex')!==config.seed.sha256||(await fsp.stat(tmp)).size!==config.seed.bytes)throw Error('模拟数据校验失败。');
    // Link is atomic and exclusive. Never replace an existing database, even on a race.
    await fsp.link(tmp,db);
  }finally{await fsp.rm(tmp,{force:true});}
 }
 return db;
}
const reserve=()=>new Promise((ok,no)=>{const s=net.createServer();s.once('error',no);s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>ok(p));});});
function get(port,path){return new Promise(done=>{const req=http.get({hostname:'127.0.0.1',port,path,timeout:900,agent:false},r=>{let n=0,c=[];r.on('data',b=>{n+=b.length;if(n<=1048576)c.push(b);else req.destroy();});r.on('end',()=>done([r.statusCode,Buffer.concat(c).toString()]));r.on('error',()=>done([]));});req.on('timeout',()=>req.destroy());req.on('error',()=>done([]));});}
async function owned(port){try{const pid=Number(await fsp.readFile(join(scratch,'logs','app.pid'),'utf8'));const st=JSON.parse(await fsp.readFile(join(scratch,'logs','last-start.json'),'utf8'));return child && !!pid && child.pid===pid && st.pid===pid && st.host==='127.0.0.1'&&st.port===port&&st.status==='ready'&&resolve(st.appRoot)===resolve(scratch)&&child.exitCode===null&&child.signalCode===null;}catch{return false;}}
async function start(){
 const py=python(),db=await prepare();if(quitting)return;
 const port=await reserve(),origin='http://127.0.0.1:'+port;
 child=spawn(py,['-B','-E','-P','-X','utf8','-c',watchdog,String(process.pid),join(scratch,'desktop-stop'),join(scratch,...(config.launcher||'deployment/trial/launch.py').split('/')),'--app-root',scratch,'--db',db,...(config.launcher==='showcase_start.py'?[]:['--host','127.0.0.1']),'--port',String(port),'--no-browser'],{cwd:scratch,env:cleanEnv(),windowsHide:true,shell:false,stdio:['ignore','ignore','pipe']});
 let fail='';child.stderr.on('data',b=>{fail=(fail+b.toString()).slice(-900);});child.on('error',e=>{fail=e.message;});
 child.once('exit',(code)=>{log('运行服务退出 '+code);if(ready&&!quitting){dialog.showErrorBox('运行服务已停止','请重新启动桌面应用。');app.quit();}});
 for(let i=0;i<480;i++){
   if(quitting)return;
   if(child.exitCode!==null||child.signalCode||!child.pid)throw Error('运行服务未启动。'+fail);
   if(await owned(port)){const [hs,h]=await get(port,'/api/v1/health'),[ps,page]=await get(port,'/');if(hs===200&&ps===200&&(()=>{try{return JSON.parse(h).status==='ok';}catch{return false;}})()&&hash(Buffer.from(page))===config.indexSha){if(!await ownsSocket(child.pid,port))throw Error('端口不属于本次启动的 Python 进程。');break;}}
   if(i===479)throw Error('未能核验本次进程的首页与健康回执。');await wait(250);
 }
 if(quitting||child.exitCode!==null)return;
 const safe=url=>{try{return new URL(url).origin===origin;}catch{return false;}};
 session.defaultSession.setPermissionRequestHandler((_w,_p,cb)=>cb(false));
 session.defaultSession.webRequest.onBeforeRequest((d,cb)=>{cb({cancel:!(safe(d.url)||/^(?:data|blob):/.test(d.url))});});
 win=new BrowserWindow({width:1360,height:900,minWidth:860,minHeight:600,title:config.title,show:false,autoHideMenuBar:true,webPreferences:{contextIsolation:true,sandbox:true,nodeIntegration:false,webSecurity:true,webviewTag:false,devTools:false}});
 win.webContents.setWindowOpenHandler(()=>({action:'deny'}));win.webContents.on('will-navigate',(e,url)=>{if(!safe(url))e.preventDefault();});win.webContents.on('will-attach-webview',e=>e.preventDefault());
 await win.loadURL(origin+'/');if(quitting)return;ready=true;win.show();log('就绪 '+origin+' PID '+child.pid);
}
if(!app.requestSingleInstanceLock()){app.quit();}else{
 app.on('second-instance',()=>{if(win){if(win.isMinimized())win.restore();win.focus();}});
 app.on('window-all-closed',()=>app.quit());app.on('before-quit',e=>{
    quitting=true;if(!child||child.exitCode!==null||child.signalCode)return;
    e.preventDefault();if(stopping)return;stopping=true;
    let timer;const finish=()=>{clearTimeout(timer);app.quit();};child.once('exit',finish);
    try{fs.writeFileSync(join(scratch,'desktop-stop'),'stop',{flag:'wx'});}catch{}
    timer=setTimeout(()=>{if(child.exitCode===null&&!child.signalCode)try{child.kill();}catch{}},5500);
  });
 app.on('will-quit',()=>{if(scratch){try{const logs=join(scratch,'logs');for(const n of ['last-start.json','startup-failure.log']){const f=join(logs,n);if(fs.existsSync(f)&&fs.statSync(f).size<1024*1024)fs.copyFileSync(f,join(profile,n));}}catch{}
   try{fs.rmSync(scratch,{recursive:true,force:true,maxRetries:4,retryDelay:90});}catch{} }});
 app.whenReady().then(start).catch(e=>{if(!quitting){if(scratch && child?.pid && child.exitCode===null){try{fs.writeFileSync(join(scratch,'desktop-stop'),'stop',{flag:'wx'});}catch{}}log(String(e.message).slice(0,600));dialog.showErrorBox('桌面应用未能启动',String(e.message).slice(0,700));}app.quit();});
}
`;
