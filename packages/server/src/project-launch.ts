import { lstat, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

async function file(root: string, name: string) {
  return (await lstat(join(root,name)).catch(()=>undefined))?.isFile() ?? false;
}
async function text(root: string, name: string) {
  const path=join(root,name); const stat=await lstat(path).catch(()=>undefined);
  return stat?.isFile() && stat.size < 512_000 ? readFile(path,'utf8') : '';
}
export function archiveFilename(project: string, revision: string, generation = 1) {
  const title=project.normalize('NFC').replace(/[<>:"/\\|?*\u0000-\u001f\u007f]/g,' ').replace(/\s+/g,' ').trim().slice(0,60).replace(/[. ]+$/,'') || 'Project';
  const v=Number.isSafeInteger(generation) && generation>0 ? generation : 1;
  return '项目-'+title+'-v'+v+'-'+revision.replace(/[^a-z0-9]/gi,'').slice(0,10)+'.zip';
}

export async function prepareLauncher(root:string,title:string,version:string) {
  let mode='unsupported', entry='', app='';
  const front = await text(root,'frontend/package.json');
  if(front || await file(root,'backend/requirements.txt')) {
    let vite=false;
    try { const pkg=JSON.parse(front);vite=Boolean(pkg.dependencies?.vite || pkg.devDependencies?.vite); } catch {}
    for(const [src,mod] of [['backend/main.py','main:app'],['backend/app/main.py','app.main:app']] as const) {
      const code=await text(root,src);
      if(/(?:^|\n)app\s*(?::[^=\n]+)?=\s*(?:fastapi\.)?FastAPI\s*\(/.test(code)) {app=mod;break;}
    }
    if(vite && app && await file(root,'frontend/index.html')) mode='fullstack';
  } else if(await file(root,'index.html') && !await file(root,'package.json')) {mode='static';entry='index.html';}
  else if(!await file(root,'package.json')) {
    for(const name of ['main.py','calculator.py','app.py']) if(await file(root,name)){entry=name;mode='python';break;}
  }
  let serial=0, name='', launch='', macLaunch='';
  for(;;) {
    const suffix=serial?'-'+serial:'';
    name='workflow-launch'+suffix;launch='START-WINDOWS'+suffix+'.cmd';
    macLaunch = 'START-MAC' + suffix + '.command';
    if (await lstat(join(root, macLaunch)).catch(() => undefined)) {
      serial++;
      continue;
    }
    if(!await lstat(join(root,name)).catch(()=>undefined) && !await lstat(join(root,launch)).catch(()=>undefined)) break;
    serial++;
  }
  await mkdir(join(root,name));
  const metadata={title,version,mode,entry,app,launch,macLaunch,docs:name+'/README.md'};
  await writeFile(join(root,name,'manifest.json'),JSON.stringify(metadata,null,2)+'\n',{flag:'wx'});
  await writeFile(join(root,name,'launch.py'),bootstrap,{flag:'wx'});
  const batch=['@echo off','setlocal DisableDelayedExpansion','pushd "%~dp0" || exit /b 1',
    'set "PYEXE="','for %%F in (python.exe) do set "PYEXE=%%~$PATH:F"',
    'if exist ".venv\\Scripts\\python.exe" set "PYEXE=%CD%\\.venv\\Scripts\\python.exe"',
    'if exist "backend\\.venv\\Scripts\\python.exe" set "PYEXE=%CD%\\backend\\.venv\\Scripts\\python.exe"',
    'if not defined PYEXE goto no_python','"%PYEXE%" "'+name+'\\launch.py"','set "RC=%ERRORLEVEL%"','goto finish',
    ':no_python','echo Python 3.9+ is required. No files or packages were installed.','set "RC=1"',
    ':finish','popd','if not "%RC%"=="0" pause','exit /b %RC%',''].join('\r\n');
  await writeFile(join(root,launch),batch,{flag:'wx'});
  const macScript = [
    '#!/bin/sh',
    'cd -P "$(dirname "$0")" || exit 1',
    'export PATH="$PATH:/opt/homebrew/bin:/usr/local/bin"',
    'for python in backend/.venv/bin/python .venv/bin/python python3; do',
    '  if command -v "$python" >/dev/null 2>&1; then',
    '    exec "$python" "' + name + '/launch.py" "$@"',
    '  fi',
    'done',
    'echo "Python 3.9+ is required." >&2',
    'exit 1',
    '',
  ].join('\n');
  await writeFile(join(root, macLaunch), macScript, { flag: 'wx', mode: 0o755 });
  const docs='# '+title+' · '+version+'\n\n完整解压 ZIP，仅在信任项目代码时启动。请先安装 Python 3.9+。\n\n- macOS 双击 '+macLaunch+'，也可在项目根目录运行 sh ./'+macLaunch+'。\n- Windows 双击 '+launch+'。\n\n'+
    ({fullstack:'已识别 React/Vite + FastAPI：手动按项目锁文件在 frontend 安装依赖，并为 backend/.venv 或项目 .venv 安装后端声明的依赖（包括 uvicorn、fastapi）。启动器直接调用已安装的 vite 与 uvicorn，不安装、不下载。前端 127.0.0.1:5173，后端 127.0.0.1:8000；跨域、API 路径和环境变量仍以项目配置为准。',static:'检测到根目录 index.html。使用仅监听 127.0.0.1 的 Python 静态服务器提供文件。',python:'检测到 Python 入口 '+entry+'。请先按项目说明手动准备依赖，再启动。',unsupported:'未识别完整受支持的入口；此包只提供源码，不会猜测命令。请查看项目自己的 README。'}[mode])+
    '\n\n可运行 python '+name+'/launch.py --check 做前置检查，不启动服务。检查通过不等于端到端验收通过。按 Ctrl+C 结束启动器及其服务。\n';
  await writeFile(join(root,name,'README.md'),docs,{flag:'wx'});
  return metadata;
}

const bootstrap = "#!/usr/bin/env python3\nimport json, os, sys, subprocess, time, shutil, socket, webbrowser\nfrom pathlib import Path\nfrom importlib import metadata\n\nhere = Path(__file__).resolve().parent\nroot = here.parent\nm = json.loads((here / 'manifest.json').read_text(encoding='utf8'))\ndef fail(msg):\n    print(msg, file=sys.stderr)\n    sys.exit(2)\ndef runtime(name):\n    for directory in os.environ.get('PATH', '').split(os.pathsep):\n        base = Path(directory.strip('\"'))\n        if not base.is_absolute() or base.resolve() == root: continue\n        path = base / name\n        if path.is_file(): return str(path.resolve())\n    return None\ndef available(port):\n    with socket.socket() as s:\n        try: s.bind(('127.0.0.1', port))\n        except OSError: fail('Port %s is in use. Stop the other service first.' % port)\nif sys.version_info < (3,9): fail('Python 3.9 or newer is required.')\nsmoke='--smoke' in sys.argv\ndef port(preferred):\n    if not smoke: return preferred\n    with socket.socket() as s:\n        s.bind(('127.0.0.1',0));return s.getsockname()[1]\nbackend_port=port(8000)\nfrontend_port=port(5173)\nwhile frontend_port==backend_port: frontend_port=port(5173)\nmode=m['mode']\nif mode=='unsupported': fail('No supported complete entrypoint. See the project README.')\ncommands=[]\nif mode=='fullstack':\n    node=runtime('node.exe' if os.name=='nt' else 'node')\n    vite=root/'frontend/node_modules/vite/bin/vite.js'\n    if not node or not vite.is_file(): fail('Missing Node.js or frontend dependencies. Install the declared frontend dependencies first.')\n    for pkg in ('fastapi','uvicorn'):\n        try: metadata.version(pkg)\n        except metadata.PackageNotFoundError: fail('Missing Python dependency: '+pkg+'. Prepare the backend environment first.')\n    commands=[([sys.executable,'-m','uvicorn',m['app'],'--host','127.0.0.1','--port',str(backend_port)],root/'backend'),([node,str(vite),'--host','127.0.0.1','--port',str(frontend_port),'--strictPort'],root/'frontend')]\nelif mode=='python': commands=[([sys.executable,str(root/m['entry'])],root)]\nelif mode=='static': commands=[([sys.executable,'-m','http.server',str(backend_port),'--bind','127.0.0.1'],root)]\nelse: fail('Unsupported manifest.')\nif '--check' in sys.argv:\n    print('Entrypoint prerequisites checked; application has not been executed.')\n    sys.exit(0)\nchildren=[]\ntry:\n    if mode in ('static','fullstack'): available(backend_port)\n    if mode=='fullstack': available(frontend_port)\n    for args,cwd in commands: children.append(subprocess.Popen(args,cwd=cwd))\n    if smoke and mode in ('static','fullstack'):\n        import urllib.request\n        urls=['http://127.0.0.1:%d/' % (frontend_port if mode=='fullstack' else backend_port)]\n        if mode=='fullstack': urls.append('http://127.0.0.1:%d/openapi.json' % backend_port)\n        opener=urllib.request.build_opener(urllib.request.ProxyHandler({}))\n        for url in urls:\n            for _ in range(120):\n                if any(c.poll() is not None for c in children): fail('Startup process exited.')\n                try:\n                    with opener.open(url, timeout=0.5) as res:\n                        if res.status!=200: raise OSError('not ready')\n                    print('HTTP 200: '+url,flush=True);break\n                except OSError: time.sleep(0.1)\n            else: fail('HTTP probe did not pass: '+url)\n        sys.exit(0)\n    if mode in ('static','fullstack'):\n        port=frontend_port if mode=='fullstack' else backend_port\n        for _ in range(100):\n            if any(c.poll() is not None for c in children): break\n            try:\n                with socket.create_connection(('127.0.0.1',port),timeout=0.2): pass\n                url='http://127.0.0.1:'+str(port)+'/'\n                print('Open '+url,flush=True);webbrowser.open(url);break\n            except OSError: time.sleep(0.1)\n    while all(c.poll() is None for c in children): time.sleep(0.2)\n    sys.exit(next(c.returncode for c in children if c.returncode is not None))\nexcept KeyboardInterrupt: pass\nfinally:\n    for c in children:\n        if c.poll() is None: c.terminate()\n    for c in children:\n        try: c.wait(timeout=3)\n        except subprocess.TimeoutExpired: c.kill();c.wait()\n";
