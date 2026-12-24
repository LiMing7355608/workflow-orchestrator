import { lstat, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export type LauncherMode =
  | 'fullstack'
  | 'vite'
  | 'static'
  | 'fastapi'
  | 'node'
  | 'python'
  | 'unsupported';

export interface LauncherMetadata {
  title: string;
  version: string;
  mode: LauncherMode;
  entry: string;
  app: string;
  launch: string;
  macLaunch: string;
  docs: string;
  frontendDir?: string;
  backendDir?: string;
  script?: string;
}

const FASTAPI_ENTRY = /(?:^|\n)app\s*(?::[^=\n]+)?=\s*(?:fastapi\.)?FastAPI\s*\(/;

async function isFile(root: string, name: string) {
  return (await lstat(join(root, name)).catch(() => undefined))?.isFile() ?? false;
}

async function isDirectory(root: string, name: string) {
  return (await lstat(join(root, name)).catch(() => undefined))?.isDirectory() ?? false;
}

async function readText(root: string, name: string) {
  const path = join(root, name);
  const stat = await lstat(path).catch(() => undefined);
  return stat?.isFile() && stat.size < 512_000 ? readFile(path, 'utf8') : '';
}

function parsePackageJson(raw: string): {
  vite: boolean;
  script?: string;
} {
  if (!raw.trim()) return { vite: false };
  try {
    const pkg = JSON.parse(raw) as {
      dependencies?: Record<string, unknown>;
      devDependencies?: Record<string, unknown>;
      scripts?: Record<string, unknown>;
    };
    const vite = Boolean(pkg.dependencies?.vite || pkg.devDependencies?.vite);
    const scripts = pkg.scripts && typeof pkg.scripts === 'object' ? pkg.scripts : undefined;
    const preferred = ['dev', 'start', 'preview'].find(
      (key) => typeof scripts?.[key] === 'string' && String(scripts[key]).trim().length > 0,
    );
    return { vite, script: preferred };
  } catch {
    return { vite: false };
  }
}

async function detectFastApi(root: string, dir: '' | 'backend/') {
  const candidates = dir
    ? ([
        ['backend/main.py', 'main:app'],
        ['backend/app/main.py', 'app.main:app'],
        ['backend/app.py', 'app:app'],
      ] as const)
    : ([
        ['main.py', 'main:app'],
        ['app/main.py', 'app.main:app'],
        ['app.py', 'app:app'],
      ] as const);
  for (const [src, mod] of candidates) {
    const code = await readText(root, src);
    if (FASTAPI_ENTRY.test(code)) return { src, mod };
  }
  return undefined;
}

export async function inspectLaunchLayout(root: string): Promise<
  Pick<LauncherMetadata, 'mode' | 'entry' | 'app' | 'frontendDir' | 'backendDir' | 'script'>
> {
  const hasFrontendDir = await isDirectory(root, 'frontend');
  const hasBackendDir = await isDirectory(root, 'backend');
  const frontPkgRaw = await readText(root, 'frontend/package.json');
  const frontPkg = parsePackageJson(frontPkgRaw);
  const frontIndex = await isFile(root, 'frontend/index.html');
  const backendFastApi = await detectFastApi(root, 'backend/');
  const hasBackendReqs = await isFile(root, 'backend/requirements.txt');

  if (hasFrontendDir || hasBackendDir || frontPkgRaw || hasBackendReqs) {
    const frontReadyVite = frontPkg.vite && frontIndex;
    if (frontReadyVite && backendFastApi) {
      return {
        mode: 'fullstack',
        entry: 'frontend/index.html',
        app: backendFastApi.mod,
        frontendDir: 'frontend',
        backendDir: 'backend',
      };
    }
    // Preserve strict fullstack check when both frontend/ and backend/ directories exist.
    if (hasFrontendDir && hasBackendDir) {
      return { mode: 'unsupported', entry: '', app: '' };
    }
    if (hasFrontendDir || frontPkgRaw) {
      if (frontReadyVite) {
        return { mode: 'vite', entry: 'frontend/index.html', app: '', frontendDir: 'frontend' };
      }
      if (frontIndex && !frontPkgRaw) {
        return { mode: 'static', entry: 'frontend/index.html', app: '', frontendDir: 'frontend' };
      }
      if (frontPkg.script) {
        return { mode: 'node', entry: 'frontend/package.json', app: '', frontendDir: 'frontend', script: frontPkg.script };
      }
      return { mode: 'unsupported', entry: '', app: '' };
    }
    if (backendFastApi) {
      return { mode: 'fastapi', entry: backendFastApi.src, app: backendFastApi.mod, backendDir: 'backend' };
    }
    return { mode: 'unsupported', entry: '', app: '' };
  }

  const rootPkgRaw = await readText(root, 'package.json');
  const rootPkg = parsePackageJson(rootPkgRaw);
  const rootIndex = await isFile(root, 'index.html');

  if (rootPkgRaw) {
    if (rootPkg.vite && rootIndex) {
      return { mode: 'vite', entry: 'index.html', app: '', frontendDir: '.' };
    }
    if (rootPkg.script) {
      return { mode: 'node', entry: 'package.json', app: '', frontendDir: '.', script: rootPkg.script };
    }
    if (rootIndex) {
      return { mode: 'static', entry: 'index.html', app: '', frontendDir: '.' };
    }
    return { mode: 'unsupported', entry: '', app: '' };
  }

  if (rootIndex) {
    return { mode: 'static', entry: 'index.html', app: '', frontendDir: '.' };
  }

  const rootFastApi = await detectFastApi(root, '');
  if (rootFastApi) {
    return { mode: 'fastapi', entry: rootFastApi.src, app: rootFastApi.mod, backendDir: '.' };
  }

  for (const name of ['main.py', 'calculator.py', 'app.py']) {
    if (await isFile(root, name)) {
      return { mode: 'python', entry: name, app: '' };
    }
  }

  return { mode: 'unsupported', entry: '', app: '' };
}

export function archiveFilename(project: string, revision: string, generation = 1) {
  const title =
    project
      .normalize('NFC')
      .replace(/[<>:"/\\|?*\u0000-\u001f\u007f]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 60)
      .replace(/[. ]+$/, '') || 'Project';
  const v = Number.isSafeInteger(generation) && generation > 0 ? generation : 1;
  return '项目-' + title + '-v' + v + '-' + revision.replace(/[^a-z0-9]/gi, '').slice(0, 10) + '.zip';
}

export async function prepareLauncher(root: string, title: string, version: string): Promise<LauncherMetadata> {
  const detected = await inspectLaunchLayout(root);
  const { mode, entry, app, frontendDir, backendDir, script } = detected;

  let serial = 0;
  let name = '';
  let launch = '';
  let macLaunch = '';
  for (;;) {
    const suffix = serial ? '-' + serial : '';
    name = 'workflow-launch' + suffix;
    launch = 'START-WINDOWS' + suffix + '.cmd';
    macLaunch = 'START-MAC' + suffix + '.command';
    if (await lstat(join(root, macLaunch)).catch(() => undefined)) {
      serial++;
      continue;
    }
    if (
      !(await lstat(join(root, name)).catch(() => undefined)) &&
      !(await lstat(join(root, launch)).catch(() => undefined))
    ) {
      break;
    }
    serial++;
  }

  await mkdir(join(root, name));
  const metadata: LauncherMetadata = {
    title,
    version,
    mode,
    entry,
    app,
    launch,
    macLaunch,
    docs: name + '/README.md',
    ...(frontendDir ? { frontendDir } : {}),
    ...(backendDir ? { backendDir } : {}),
    ...(script ? { script } : {}),
  };
  await writeFile(join(root, name, 'manifest.json'), JSON.stringify(metadata, null, 2) + '\n', { flag: 'wx' });
  await writeFile(join(root, name, 'launch.py'), bootstrap, { flag: 'wx' });
  await writeFile(join(root, name, 'launch.mjs'), nodeBootstrap, { flag: 'wx' });

  const preferNode = mode === 'static' || mode === 'vite' || mode === 'node';
  const batch = [
    '@echo off',
    'setlocal DisableDelayedExpansion',
    'pushd "%~dp0" || exit /b 1',
    ...(preferNode
      ? [
          'set "NODEEXE="',
          'for %%F in (node.exe) do set "NODEEXE=%%~$PATH:F"',
          'if defined NODEEXE (',
          '  "%NODEEXE%" "' + name + '\\launch.mjs" %*',
          '  set "RC=%ERRORLEVEL%"',
          '  goto finish',
          ')',
        ]
      : []),
    'set "PYEXE="',
    'for %%F in (python.exe) do set "PYEXE=%%~$PATH:F"',
    'if exist ".venv\\Scripts\\python.exe" set "PYEXE=%CD%\\.venv\\Scripts\\python.exe"',
    'if exist "backend\\.venv\\Scripts\\python.exe" set "PYEXE=%CD%\\backend\\.venv\\Scripts\\python.exe"',
    'if defined PYEXE (',
    '  "%PYEXE%" "' + name + '\\launch.py" %*',
    '  set "RC=%ERRORLEVEL%"',
    '  goto finish',
    ')',
    'where py.exe >nul 2>nul && (',
    '  py.exe -3 "' + name + '\\launch.py" %*',
    '  set "RC=%ERRORLEVEL%"',
    '  goto finish',
    ')',
    'echo Node.js 18+ or Python 3.9+ is required. No files or packages were installed.',
    'set "RC=1"',
    ':finish',
    'popd',
    'if not "%RC%"=="0" if not defined WORKFLOW_LAUNCH_NO_PAUSE pause',
    'exit /b %RC%',
    '',
  ].join('\r\n');
  await writeFile(join(root, launch), batch, { flag: 'wx' });

  const macScript = [
    '#!/bin/sh',
    'cd -P "$(dirname "$0")" || exit 1',
    'export PATH="$PATH:/opt/homebrew/bin:/usr/local/bin:$HOME/.local/bin"',
    'if [ -d "$HOME/.nvm/versions/node" ]; then',
    '  NVM_LATEST="$(ls -1 "$HOME/.nvm/versions/node" 2>/dev/null | grep -E "^v[0-9]+\\.[0-9]+\\.[0-9]+$" | sort -V | tail -n 1)"',
    '  if [ -n "$NVM_LATEST" ] && [ -d "$HOME/.nvm/versions/node/$NVM_LATEST/bin" ]; then',
    '    export PATH="$HOME/.nvm/versions/node/$NVM_LATEST/bin:$PATH"',
    '  fi',
    'fi',
    ...(preferNode
      ? [
          'if command -v node >/dev/null 2>&1; then',
          '  exec node "' + name + '/launch.mjs" "$@"',
          'fi',
        ]
      : []),
    'for python in backend/.venv/bin/python .venv/bin/python python3; do',
    '  if command -v "$python" >/dev/null 2>&1; then',
    '    exec "$python" "' + name + '/launch.py" "$@"',
    '  fi',
    'done',
    'echo "Node.js 18+ or Python 3.9+ is required." >&2',
    'exit 1',
    '',
  ].join('\n');
  await writeFile(join(root, macLaunch), macScript, { flag: 'wx', mode: 0o755 });

  const modeDoc: Record<LauncherMode, string> = {
    fullstack:
      '已识别 React/Vite + FastAPI：支持在工作台终端一键启动（缺失依赖时可按提示自动安装），也可手动安装 frontend 依赖与 backend/.venv 依赖后双击运行。默认前端 127.0.0.1:5173，后端 127.0.0.1:8000（端口占用时终端模式会自动避让）。',
    vite:
      '已识别 Vite 前端应用：启动器会通过本机 Node.js 与 Vite 启动本地开发服务器并打开预览地址。',
    static:
      '检测到静态网页入口 ' + entry + '。使用仅监听 127.0.0.1 的 Python 静态服务器提供访问。',
    fastapi:
      '已识别 FastAPI 后端入口 ' + app + '。通过 Uvicorn 监听 127.0.0.1 提供接口与 OpenAPI 文档。',
    node:
      '已识别 Node.js 项目脚本 npm run ' + (script ?? 'dev') + '。启动器会通过 npm 启动本地服务。',
    python:
      '检测到 Python 入口 ' + entry + '。请先按项目说明准备依赖，再启动。',
    unsupported:
      '未识别完整受支持的入口；此包只提供源码，不会猜测命令。请查看项目自己的 README。',
  };

  const docs =
    '# ' +
    title +
    ' · ' +
    version +
    '\n\n完整解压 ZIP，仅在信任项目代码时启动。请先安装 Python 3.9+。\n\n- macOS 双击 ' +
    macLaunch +
    '，也可在项目根目录运行 sh ./' +
    macLaunch +
    '。\n- Windows 双击 ' +
    launch +
    '。\n\n' +
    modeDoc[mode] +
    '\n\n可运行 python ' +
    name +
    '/launch.py --check 做前置检查，不启动服务。检查通过不等于端到端验收通过。按 Ctrl+C 结束启动器及其服务。\n';
  await writeFile(join(root, name, 'README.md'), docs, { flag: 'wx' });
  return metadata;
}

const bootstrap = [
  '#!/usr/bin/env python3',
  'import json, os, re, sys, subprocess, time, socket, threading, webbrowser',
  'from pathlib import Path',
  'from importlib import metadata',
  '',
  'here = Path(__file__).resolve().parent',
  'root = here.parent',
  "m = json.loads((here / 'manifest.json').read_text(encoding='utf8'))",
  "status_file = os.environ.get('WORKFLOW_LAUNCH_STATUS_FILE', '').strip()",
  "no_browser = os.environ.get('WORKFLOW_LAUNCH_NO_BROWSER', '') == '1'",
  "auto_install = os.environ.get('WORKFLOW_LAUNCH_AUTO_INSTALL', '') == '1'",
  "dynamic_port = os.environ.get('WORKFLOW_LAUNCH_DYNAMIC_PORT', '') == '1' or bool(status_file)",
  '',
  'def write_status(payload):',
  '    if not status_file:',
  '        return',
  '    try:',
  '        target = Path(status_file)',
  '        target.parent.mkdir(parents=True, exist_ok=True)',
  "        tmp = target.with_suffix('.tmp')",
  "        tmp.write_text(json.dumps(payload, ensure_ascii=False), encoding='utf8')",
  '        tmp.replace(target)',
  '    except Exception:',
  '        pass',
  '',
  "final_state_written = False",
  "def fail(msg):",
  "    global final_state_written",
  "    final_state_written = True",
  "    write_status({'state': 'failed', 'error': msg, 'pid': os.getpid(), 'mode': m.get('mode', 'unsupported')})",
  '    print(msg, file=sys.stderr, flush=True)',
  '    sys.exit(2)',
  '',
  'def runtime(name):',
  "    for directory in os.environ.get('PATH', '').split(os.pathsep):",
  '        base = Path(directory.strip(\'"\'))',
  '        if not base.is_absolute():',
  '            continue',
  '        try:',
  '            if base.resolve() == root:',
  '                continue',
  '        except OSError:',
  '            continue',
  '        path = base / name',
  '        if path.is_file():',
  '            return str(path.resolve())',
  '    return None',
  '',
  'def find_npm():',
  "    candidates = ('npm.cmd', 'npm.exe', 'npm') if os.name == 'nt' else ('npm',)",
  '    for name in candidates:',
  '        hit = runtime(name)',
  '        if hit:',
  '            return hit',
  '    return None',
  '',
  'def can_bind(port_num):',
  '    with socket.socket() as s:',
  '        try:',
  "            s.bind(('127.0.0.1', port_num))",
  '            return True',
  '        except OSError:',
  '            return False',
  '',
  'def pick_port(preferred, used=()):',
  '    if not smoke and preferred not in used and can_bind(preferred):',
  '        return preferred',
  '    if not smoke and not dynamic_port:',
  "        fail('Port %s is in use. Stop the other service first.' % preferred)",
  '    for _ in range(30):',
  '        with socket.socket() as s:',
  "            s.bind(('127.0.0.1', 0))",
  '            cand = s.getsockname()[1]',
  '            if cand not in used:',
  '                return cand',
  "    fail('Unable to allocate a free loopback port.')",
  '',
  'if sys.version_info < (3, 9):',
  "    fail('Python 3.9 or newer is required.')",
  '',
  "smoke = '--smoke' in sys.argv",
  "check_only = '--check' in sys.argv",
  "mode = m.get('mode', 'unsupported')",
  "if mode == 'unsupported':",
  "    fail('No supported complete entrypoint. See the project README.')",
  '',
  "frontend_dir = root / m.get('frontendDir', 'frontend' if mode == 'fullstack' else '.')",
  "backend_dir = root / m.get('backendDir', 'backend' if mode == 'fullstack' else '.')",
  '',
  'def ensure_node_deps(target_dir, require_vite=False):',
  "    node_bin = runtime('node.exe' if os.name == 'nt' else 'node')",
  '    if not node_bin:',
  "        fail('Missing Node.js or frontend dependencies. Install the declared frontend dependencies first.')",
  "    vite_js = target_dir / 'node_modules/vite/bin/vite.js'",
  "    has_mods = (target_dir / 'node_modules').is_dir() and (not require_vite or vite_js.is_file())",
  '    if has_mods:',
  '        return node_bin, vite_js',
  '    if check_only or not auto_install:',
  "        fail('Missing Node.js or frontend dependencies. Install the declared frontend dependencies first.')",
  '    npm_bin = find_npm()',
  '    if not npm_bin:',
  "        fail('Missing npm to install frontend dependencies.')",
  "    write_status({'state': 'starting', 'phase': 'install', 'pid': os.getpid(), 'mode': mode})",
  "    cmd = [npm_bin, 'ci'] if (target_dir / 'package-lock.json').is_file() else [npm_bin, 'install']",
  "    print('[workflow-launch] Installing frontend dependencies via:', ' '.join(cmd), flush=True)",
  '    res = subprocess.run(cmd, cwd=target_dir)',
  "    if res.returncode != 0 and cmd[1] == 'ci':",
  "        print('[workflow-launch] npm ci failed, retrying with npm install...', flush=True)",
  "        res = subprocess.run([npm_bin, 'install'], cwd=target_dir)",
  '    if res.returncode != 0:',
  "        fail('Failed to install frontend dependencies (exit code %s).' % res.returncode)",
  '    if require_vite and not vite_js.is_file():',
  "        fail('Vite binary not found after installing dependencies.')",
  '    return node_bin, vite_js',
  '',
  'def ensure_python_backend(target_dir):',
  '    py_exe = sys.executable',
  '    missing = []',
  "    for pkg in ('fastapi', 'uvicorn'):",
  '        try:',
  '            metadata.version(pkg)',
  '        except metadata.PackageNotFoundError:',
  '            missing.append(pkg)',
  '    if not missing:',
  '        return py_exe',
  '    if check_only or not auto_install:',
  "        fail('Missing Python dependency: ' + missing[0] + '. Prepare the backend environment first.')",
  "    venv_dir = target_dir / '.venv'",
  "    venv_py = venv_dir / ('Scripts/python.exe' if os.name == 'nt' else 'bin/python')",
  '    if not venv_py.is_file():',
  "        write_status({'state': 'starting', 'phase': 'install', 'pid': os.getpid(), 'mode': mode})",
  "        print('[workflow-launch] Creating local Python venv...', flush=True)",
  "        res = subprocess.run([sys.executable, '-m', 'venv', str(venv_dir)], cwd=target_dir)",
  '        if res.returncode != 0:',
  "            fail('Failed to create Python virtual environment.')",
  "    req = target_dir / 'requirements.txt'",
  '    if req.is_file():',
  "        print('[workflow-launch] Installing backend requirements.txt...', flush=True)",
  "        res = subprocess.run([str(venv_py), '-m', 'pip', 'install', '-r', str(req)], cwd=target_dir)",
  '        if res.returncode != 0:',
  "            fail('Failed to install Python requirements.')",
  "    print('[workflow-launch] Ensuring fastapi and uvicorn...', flush=True)",
  "    res = subprocess.run([str(venv_py), '-m', 'pip', 'install', 'fastapi', 'uvicorn'], cwd=target_dir)",
  '    if res.returncode != 0:',
  "        fail('Failed to install fastapi/uvicorn.')",
  '    return str(venv_py)',
  '',
  'backend_port = None',
  'frontend_port = None',
  'commands = []',
  "write_status({'state': 'starting', 'pid': os.getpid(), 'mode': mode})",
  '',
  "if mode == 'fullstack':",
  '    node, vite = ensure_node_deps(frontend_dir, require_vite=True)',
  '    py_backend = ensure_python_backend(backend_dir)',
  '    backend_port = pick_port(8000)',
  '    frontend_port = pick_port(5173, (backend_port,))',
  '    commands = [',
  "        ([py_backend, '-m', 'uvicorn', m['app'], '--host', '127.0.0.1', '--port', str(backend_port)], backend_dir, None),",
  "        ([node, str(vite), '--host', '127.0.0.1', '--port', str(frontend_port), '--strictPort'], frontend_dir, {'VITE_API_BASE_URL': '/api', 'VITE_API_URL': '/api'}),",
  '    ]',
  "elif mode == 'vite':",
  '    node, vite = ensure_node_deps(frontend_dir, require_vite=True)',
  '    frontend_port = pick_port(5173)',
  "    commands = [([node, str(vite), '--host', '127.0.0.1', '--port', str(frontend_port), '--strictPort'], frontend_dir, None)]",
  "elif mode == 'fastapi':",
  '    py_backend = ensure_python_backend(backend_dir)',
  '    backend_port = pick_port(8000)',
  "    commands = [([py_backend, '-m', 'uvicorn', m['app'], '--host', '127.0.0.1', '--port', str(backend_port)], backend_dir, None)]",
  "elif mode == 'static':",
  '    frontend_port = pick_port(8000)',
  "    commands = [([sys.executable, '-m', 'http.server', str(frontend_port), '--bind', '127.0.0.1'], frontend_dir, None)]",
  "elif mode == 'node':",
  '    ensure_node_deps(frontend_dir, require_vite=False)',
  '    npm_bin = find_npm()',
  '    if not npm_bin:',
  "        fail('Missing npm executable.')",
  '    frontend_port = pick_port(5173)',
  "    script_name = m.get('script') or 'dev'",
  "    commands = [([npm_bin, 'run', script_name], frontend_dir, {'PORT': str(frontend_port), 'HOST': '127.0.0.1'})]",
  "elif mode == 'python':",
  "    commands = [([sys.executable, str(root / m['entry'])], root, None)]",
  'else:',
  "    fail('Unsupported manifest.')",
  '',
  'if check_only:',
  "    print('Entrypoint prerequisites checked; application has not been executed.')",
  '    sys.exit(0)',
  '',
  'children = []',
  'discovered_url = [None]',
  "url_re = re.compile(r'https?://(?:127\\.0\\.0\\.1|localhost):(\\d{2,5})/?')",
  '',
  'def watch_node_output(proc):',
  '    if not proc.stdout:',
  '        return',
  '    for line in proc.stdout:',
  '        sys.stdout.write(line)',
  '        sys.stdout.flush()',
  '        hit = url_re.search(line)',
  '        if hit and not discovered_url[0]:',
  "            discovered_url[0] = 'http://127.0.0.1:' + hit.group(1) + '/'",
  '',
  'try:',
  '    for args, cwd, extra_env in commands:',
  '        env = os.environ.copy()',
  '        if extra_env:',
  '            env.update(extra_env)',
  "        if mode == 'node':",
  '            proc = subprocess.Popen(args, cwd=cwd, env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)',
  '            children.append(proc)',
  '            threading.Thread(target=watch_node_output, args=(proc,), daemon=True).start()',
  '        else:',
  '            children.append(subprocess.Popen(args, cwd=cwd, env=env))',
  '',
  "    if smoke and mode in ('static', 'fullstack', 'vite', 'fastapi'):",
  '        import urllib.request',
  '        urls = []',
  '        if frontend_port:',
  "            urls.append('http://127.0.0.1:%d/' % frontend_port)",
  '        if backend_port:',
  "            urls.append('http://127.0.0.1:%d/openapi.json' % backend_port)",
  '        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))',
  '        for url in urls:',
  '            for _ in range(120):',
  '                if any(c.poll() is not None for c in children):',
  "                    fail('Startup process exited.')",
  '                try:',
  '                    with opener.open(url, timeout=0.5) as res:',
  '                        if res.status != 200:',
  "                            raise OSError('not ready')",
  "                    print('HTTP 200: ' + url, flush=True)",
  '                    break',
  '                except OSError:',
  '                    time.sleep(0.1)',
  '            else:',
  "                fail('HTTP probe did not pass: ' + url)",
  '        sys.exit(0)',
  '',
  "    if mode in ('static', 'fullstack', 'vite', 'fastapi', 'node'):",
  '        primary_port = frontend_port or backend_port',
  '        ready_url = None',
  '        for _ in range(200):',
  '            if any(c.poll() is not None for c in children):',
  '                break',
  '            if discovered_url[0]:',
  '                cand_port = int(discovered_url[0].rsplit(":", 1)[1].rstrip("/"))',
  '                try:',
  "                    with socket.create_connection(('127.0.0.1', cand_port), timeout=0.2):",
  '                        ready_url = discovered_url[0]',
  '                        primary_port = cand_port',
  '                        break',
  '                except OSError:',
  '                    pass',
  '            if primary_port:',
  '                try:',
  "                    with socket.create_connection(('127.0.0.1', primary_port), timeout=0.2):",
  "                        ready_url = 'http://127.0.0.1:%d/' % primary_port",
  '                        break',
  '                except OSError:',
  '                    pass',
  '            time.sleep(0.15)',
  '        if ready_url:',
  "            write_status({'state': 'running', 'pid': os.getpid(), 'childPids': [c.pid for c in children], 'mode': mode, 'url': ready_url, 'port': primary_port, 'backendPort': backend_port})",
  "            print('Open ' + ready_url, flush=True)",
  '            if not no_browser:',
  '                webbrowser.open(ready_url)',
  '',
  '    while all(c.poll() is None for c in children):',
  '        time.sleep(0.2)',
  '    rc = next((c.returncode for c in children if c.returncode is not None), 0)',
  '    if rc != 0:',
  '        final_state_written = True',
  "        write_status({'state': 'failed', 'error': 'Process exited with code %s' % rc, 'pid': os.getpid(), 'mode': mode})",
  '    sys.exit(rc)',
  'except KeyboardInterrupt:',
  '    pass',
  'finally:',
  '    for c in children:',
  '        if c.poll() is None:',
  '            c.terminate()',
  '    for c in children:',
  '        try:',
  '            c.wait(timeout=3)',
  '        except subprocess.TimeoutExpired:',
  '            c.kill()',
  '            c.wait()',
  '    if not final_state_written:',
  "        write_status({'state': 'stopped', 'pid': os.getpid(), 'mode': mode})",
  '',
].join('\n');

const nodeBootstrap = [
  "import { createServer } from 'node:http';",
  "import { spawn, spawnSync } from 'node:child_process';",
  "import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from 'node:fs';",
  "import { createServer as createNetServer, createConnection } from 'node:net';",
  "import { dirname, extname, join, resolve, sep } from 'node:path';",
  "import { fileURLToPath } from 'node:url';",
  '',
  'const here = dirname(fileURLToPath(import.meta.url));',
  'const root = dirname(here);',
  "const manifest = JSON.parse(readFileSync(join(here, 'manifest.json'), 'utf8'));",
  "const statusFile = (process.env.WORKFLOW_LAUNCH_STATUS_FILE || '').trim();",
  "const noBrowser = process.env.WORKFLOW_LAUNCH_NO_BROWSER === '1';",
  "const autoInstall = process.env.WORKFLOW_LAUNCH_AUTO_INSTALL === '1';",
  "const dynamicPort = process.env.WORKFLOW_LAUNCH_DYNAMIC_PORT === '1' || Boolean(statusFile);",
  "const smoke = process.argv.includes('--smoke');",
  "const checkOnly = process.argv.includes('--check');",
  "const mode = manifest.mode || 'unsupported';",
  'let finalWritten = false;',
  '',
  'function writeStatus(payload) {',
  '  if (!statusFile) return;',
  '  try {',
  '    mkdirSync(dirname(statusFile), { recursive: true });',
  "    const tmp = statusFile + '.tmp';",
  "    writeFileSync(tmp, JSON.stringify(payload), 'utf8');",
  '    renameSync(tmp, statusFile);',
  '  } catch {}',
  '}',
  '',
  'function fail(msg) {',
  '  finalWritten = true;',
  "  writeStatus({ state: 'failed', error: msg, pid: process.pid, mode });",
  '  console.error(msg);',
  '  process.exit(2);',
  '}',
  '',
  'function openSystemBrowser(url) {',
  '  if (noBrowser) return;',
  "  const cmd = process.platform === 'darwin' ? ['open', [url]] : process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]] : ['xdg-open', [url]];",
  "  try { spawn(cmd[0], cmd[1], { detached: true, stdio: 'ignore' }).unref(); } catch {}",
  '}',
  '',
  'function canBind(port) {',
  '  return new Promise((done) => {',
  '    const srv = createNetServer();',
  "    srv.once('error', () => done(false));",
  "    srv.listen(port, '127.0.0.1', () => srv.close(() => done(true)));",
  '  });',
  '}',
  '',
  'async function pickPort(preferred) {',
  '  if (!smoke && await canBind(preferred)) return preferred;',
  '  if (!smoke && !dynamicPort) fail(`Port ${preferred} is in use. Stop the other service first.`);',
  '  return new Promise((done, rej) => {',
  '    const srv = createNetServer();',
  "    srv.once('error', rej);",
  "    srv.listen(0, '127.0.0.1', () => {",
  '      const addr = srv.address();',
  '      srv.close(() => done(addr.port));',
  '    });',
  '  });',
  '}',
  '',
  'const MIME = {',
  "  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',",
  "  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',",
  "  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml',",
  "  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',",
  "  '.gif': 'image/gif', '.ico': 'image/x-icon', '.woff': 'font/woff', '.woff2': 'font/woff2',",
  "  '.ttf': 'font/ttf', '.wasm': 'application/wasm', '.txt': 'text/plain; charset=utf-8',",
  '};',
  '',
  "writeStatus({ state: 'starting', pid: process.pid, mode });",
  "const targetDir = resolve(root, manifest.frontendDir || '.');",
  "const npmBin = process.platform === 'win32' ? 'npm.cmd' : 'npm';",
  '',
  'function ensureDeps(requireVite) {',
  "  const viteJs = join(targetDir, 'node_modules', 'vite', 'bin', 'vite.js');",
  "  const hasMods = existsSync(join(targetDir, 'node_modules')) && (!requireVite || existsSync(viteJs));",
  '  if (hasMods) return viteJs;',
  '  if (checkOnly || !autoInstall) fail("Missing Node.js or frontend dependencies. Install the declared frontend dependencies first.");',
  "  writeStatus({ state: 'starting', phase: 'install', pid: process.pid, mode });",
  "  const hasLock = existsSync(join(targetDir, 'package-lock.json'));",
  "  let args = [hasLock ? 'ci' : 'install'];",
  "  console.log('[workflow-launch] Installing dependencies via: npm ' + args.join(' '));",
  "  let res = spawnSync(npmBin, args, { cwd: targetDir, stdio: 'inherit', shell: process.platform === 'win32' });",
  '  if (res.status !== 0 && hasLock) {',
  "    console.log('[workflow-launch] npm ci failed, retrying with npm install...');",
  "    res = spawnSync(npmBin, ['install'], { cwd: targetDir, stdio: 'inherit', shell: process.platform === 'win32' });",
  '  }',
  '  if (res.status !== 0) fail(`Failed to install dependencies (exit code ${res.status}).`);',
  '  if (requireVite && !existsSync(viteJs)) fail("Vite binary not found after installing dependencies.");',
  '  return viteJs;',
  '}',
  '',
  'if (checkOnly) {',
  "  if (mode === 'vite') ensureDeps(true);",
  "  else if (mode === 'node') ensureDeps(false);",
  "  else if (mode !== 'static') fail('Unsupported mode for Node launcher.');",
  "  console.log('Entrypoint prerequisites checked; application has not been executed.');",
  '  process.exit(0);',
  '}',
  '',
  "if (mode === 'static') {",
  '  const port = await pickPort(8000);',
  '  const server = createServer((req, res) => {',
  '    try { const reqUrl = new URL(req.url || "/", "http://127.0.0.1/");',
  '    const clean = decodeURIComponent(reqUrl.pathname).replace(/^\\/+/, "");',
  '    let file = resolve(targetDir, clean || "index.html");',
  '    const base = realpathSync(targetDir);',
    '    if (file !== resolve(targetDir) && !file.startsWith(resolve(targetDir) + sep)) { res.writeHead(403).end(); return; }',
    '    if (!existsSync(file) || statSync(file).isDirectory()) file = resolve(targetDir, "index.html");',
    '    if (!existsSync(file)) { res.writeHead(404).end(); return; }',
    '    file = realpathSync(file);',
    '    if (!file.startsWith(base + sep) || !statSync(file).isFile()) { res.writeHead(403).end(); return; }',
    '    const ext = extname(file).toLowerCase();',
  '    res.writeHead(200, { "Content-Type": MIME[ext] || "application/octet-stream" });',
  '    res.end(readFileSync(file)); } catch { if (!res.headersSent) res.writeHead(400); res.end(); }',
  '  });',
  "  await new Promise((done, rej) => { server.once('error', rej); server.listen(port, '127.0.0.1', done); });",
  '  const url = `http://127.0.0.1:${port}/`;',
  "  writeStatus({ state: 'running', pid: process.pid, childPids: [], mode, url, port });",
  "  console.log('Open ' + url);",
  '  if (smoke) { console.log("HTTP 200: " + url); server.close(); process.exit(0); }',
  '  openSystemBrowser(url);',
  '  const shutdown = () => { server.close(); if (!finalWritten) writeStatus({ state: "stopped", pid: process.pid, mode }); process.exit(0); };',
  "  process.on('SIGINT', shutdown); process.on('SIGTERM', shutdown);",
  "} else if (mode === 'vite' || mode === 'node') {",
  "  const viteJs = mode === 'vite' ? ensureDeps(true) : '';",
  '  const port = await pickPort(5173);',
  "  const child = mode === 'vite'",
  "    ? spawn(process.execPath, [viteJs, '--host', '127.0.0.1', '--port', String(port), '--strictPort'], { cwd: targetDir, stdio: ['ignore', 'pipe', 'pipe'] })",
  "    : spawn(npmBin, ['run', manifest.script || 'dev'], { cwd: targetDir, env: { ...process.env, PORT: String(port), HOST: '127.0.0.1' }, stdio: ['ignore', 'pipe', 'pipe'], shell: process.platform === 'win32' });",
  '  let discoveredPort = mode === "vite" ? port : null;',
  '  const urlRe = /https?:\\/\\/(?:127\\.0\\.0\\.1|localhost):(\\d{2,5})\\/?/;',
  '  const forward = (chunk, out) => {',
  '    const text = chunk.toString("utf8");',
  '    out.write(text);',
  '    const hit = urlRe.exec(text);',
  '    if (hit && !discoveredPort) discoveredPort = Number(hit[1]);',
  '  };',
  "  child.stdout?.on('data', (c) => forward(c, process.stdout));",
  "  child.stderr?.on('data', (c) => forward(c, process.stderr));",
  '  let announced = false;',
  '  const probe = setInterval(() => {',
  '    if (announced || !discoveredPort) return;',
  '    const p = discoveredPort;',
  '    const sock = createConnection(p, "127.0.0.1", () => {',
  '      sock.destroy();',
  '      if (announced) return;',
  '      announced = true;',
  '      clearInterval(probe);',
  '      const url = `http://127.0.0.1:${p}/`;',
  "      writeStatus({ state: 'running', pid: process.pid, childPids: child.pid ? [child.pid] : [], mode, url, port: p });",
  "      console.log('Open ' + url);",
  '      openSystemBrowser(url);',
  '    });',
  "    sock.on('error', () => sock.destroy());",
  '  }, 200);',
  '  const stopChild = () => {',
  '    clearInterval(probe);',
  '    if (child.exitCode === null) { try { child.kill(); } catch {} }',
  '    if (!finalWritten) writeStatus({ state: "stopped", pid: process.pid, mode });',
  '    process.exit(0);',
  '  };',
  "  process.on('SIGINT', stopChild); process.on('SIGTERM', stopChild);",
  "  child.once('exit', (code) => {",
  '    clearInterval(probe);',
  '    if (code && code !== 0) fail(`Process exited with code ${code}`);',
  '    if (!finalWritten) writeStatus({ state: "stopped", pid: process.pid, mode });',
  '    process.exit(code || 0);',
  '  });',
  '} else {',
  "  fail('Unsupported mode for Node launcher.');",
  '}',
  '',
].join('\n');
