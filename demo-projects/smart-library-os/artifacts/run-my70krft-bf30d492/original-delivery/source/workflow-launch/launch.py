#!/usr/bin/env python3
import json, os, re, sys, subprocess, time, socket, threading, webbrowser
from pathlib import Path
from importlib import metadata

here = Path(__file__).resolve().parent
root = here.parent
m = json.loads((here / 'manifest.json').read_text(encoding='utf8'))
status_file = os.environ.get('WORKFLOW_LAUNCH_STATUS_FILE', '').strip()
no_browser = os.environ.get('WORKFLOW_LAUNCH_NO_BROWSER', '') == '1'
auto_install = os.environ.get('WORKFLOW_LAUNCH_AUTO_INSTALL', '') == '1'
dynamic_port = os.environ.get('WORKFLOW_LAUNCH_DYNAMIC_PORT', '') == '1' or bool(status_file)

def write_status(payload):
    if not status_file:
        return
    try:
        target = Path(status_file)
        target.parent.mkdir(parents=True, exist_ok=True)
        tmp = target.with_suffix('.tmp')
        tmp.write_text(json.dumps(payload, ensure_ascii=False), encoding='utf8')
        tmp.replace(target)
    except Exception:
        pass

final_state_written = False
def fail(msg):
    global final_state_written
    final_state_written = True
    write_status({'state': 'failed', 'error': msg, 'pid': os.getpid(), 'mode': m.get('mode', 'unsupported')})
    print(msg, file=sys.stderr, flush=True)
    sys.exit(2)

def runtime(name):
    for directory in os.environ.get('PATH', '').split(os.pathsep):
        base = Path(directory.strip('"'))
        if not base.is_absolute():
            continue
        try:
            if base.resolve() == root:
                continue
        except OSError:
            continue
        path = base / name
        if path.is_file():
            return str(path.resolve())
    return None

def find_npm():
    candidates = ('npm.cmd', 'npm.exe', 'npm') if os.name == 'nt' else ('npm',)
    for name in candidates:
        hit = runtime(name)
        if hit:
            return hit
    return None

def can_bind(port_num):
    with socket.socket() as s:
        try:
            s.bind(('127.0.0.1', port_num))
            return True
        except OSError:
            return False

def pick_port(preferred, used=()):
    if not smoke and preferred not in used and can_bind(preferred):
        return preferred
    if not smoke and not dynamic_port:
        fail('Port %s is in use. Stop the other service first.' % preferred)
    for _ in range(30):
        with socket.socket() as s:
            s.bind(('127.0.0.1', 0))
            cand = s.getsockname()[1]
            if cand not in used:
                return cand
    fail('Unable to allocate a free loopback port.')

if sys.version_info < (3, 9):
    fail('Python 3.9 or newer is required.')

smoke = '--smoke' in sys.argv
check_only = '--check' in sys.argv
mode = m.get('mode', 'unsupported')
if mode == 'unsupported':
    fail('No supported complete entrypoint. See the project README.')

frontend_dir = root / m.get('frontendDir', 'frontend' if mode == 'fullstack' else '.')
backend_dir = root / m.get('backendDir', 'backend' if mode == 'fullstack' else '.')

def ensure_node_deps(target_dir, require_vite=False):
    node_bin = runtime('node.exe' if os.name == 'nt' else 'node')
    if not node_bin:
        fail('Missing Node.js or frontend dependencies. Install the declared frontend dependencies first.')
    vite_js = target_dir / 'node_modules/vite/bin/vite.js'
    has_mods = (target_dir / 'node_modules').is_dir() and (not require_vite or vite_js.is_file())
    if has_mods:
        return node_bin, vite_js
    if check_only or not auto_install:
        fail('Missing Node.js or frontend dependencies. Install the declared frontend dependencies first.')
    npm_bin = find_npm()
    if not npm_bin:
        fail('Missing npm to install frontend dependencies.')
    write_status({'state': 'starting', 'phase': 'install', 'pid': os.getpid(), 'mode': mode})
    cmd = [npm_bin, 'ci'] if (target_dir / 'package-lock.json').is_file() else [npm_bin, 'install']
    print('[workflow-launch] Installing frontend dependencies via:', ' '.join(cmd), flush=True)
    res = subprocess.run(cmd, cwd=target_dir)
    if res.returncode != 0 and cmd[1] == 'ci':
        print('[workflow-launch] npm ci failed, retrying with npm install...', flush=True)
        res = subprocess.run([npm_bin, 'install'], cwd=target_dir)
    if res.returncode != 0:
        fail('Failed to install frontend dependencies (exit code %s).' % res.returncode)
    if require_vite and not vite_js.is_file():
        fail('Vite binary not found after installing dependencies.')
    return node_bin, vite_js

def ensure_python_backend(target_dir):
    py_exe = sys.executable
    missing = []
    for pkg in ('fastapi', 'uvicorn'):
        try:
            metadata.version(pkg)
        except metadata.PackageNotFoundError:
            missing.append(pkg)
    if not missing:
        return py_exe
    if check_only or not auto_install:
        fail('Missing Python dependency: ' + missing[0] + '. Prepare the backend environment first.')
    venv_dir = target_dir / '.venv'
    venv_py = venv_dir / ('Scripts/python.exe' if os.name == 'nt' else 'bin/python')
    if not venv_py.is_file():
        write_status({'state': 'starting', 'phase': 'install', 'pid': os.getpid(), 'mode': mode})
        print('[workflow-launch] Creating local Python venv...', flush=True)
        res = subprocess.run([sys.executable, '-m', 'venv', str(venv_dir)], cwd=target_dir)
        if res.returncode != 0:
            fail('Failed to create Python virtual environment.')
    req = target_dir / 'requirements.txt'
    if req.is_file():
        print('[workflow-launch] Installing backend requirements.txt...', flush=True)
        res = subprocess.run([str(venv_py), '-m', 'pip', 'install', '-r', str(req)], cwd=target_dir)
        if res.returncode != 0:
            fail('Failed to install Python requirements.')
    print('[workflow-launch] Ensuring fastapi and uvicorn...', flush=True)
    res = subprocess.run([str(venv_py), '-m', 'pip', 'install', 'fastapi', 'uvicorn'], cwd=target_dir)
    if res.returncode != 0:
        fail('Failed to install fastapi/uvicorn.')
    return str(venv_py)

backend_port = None
frontend_port = None
commands = []
write_status({'state': 'starting', 'pid': os.getpid(), 'mode': mode})

if mode == 'fullstack':
    node, vite = ensure_node_deps(frontend_dir, require_vite=True)
    py_backend = ensure_python_backend(backend_dir)
    backend_port = pick_port(8000)
    frontend_port = pick_port(5173, (backend_port,))
    commands = [
        ([py_backend, '-m', 'uvicorn', m['app'], '--host', '127.0.0.1', '--port', str(backend_port)], backend_dir, None),
        ([node, str(vite), '--host', '127.0.0.1', '--port', str(frontend_port), '--strictPort'], frontend_dir, {'VITE_API_BASE_URL': '/api', 'VITE_API_URL': '/api'}),
    ]
elif mode == 'vite':
    node, vite = ensure_node_deps(frontend_dir, require_vite=True)
    frontend_port = pick_port(5173)
    commands = [([node, str(vite), '--host', '127.0.0.1', '--port', str(frontend_port), '--strictPort'], frontend_dir, None)]
elif mode == 'fastapi':
    py_backend = ensure_python_backend(backend_dir)
    backend_port = pick_port(8000)
    commands = [([py_backend, '-m', 'uvicorn', m['app'], '--host', '127.0.0.1', '--port', str(backend_port)], backend_dir, None)]
elif mode == 'static':
    frontend_port = pick_port(8000)
    commands = [([sys.executable, '-m', 'http.server', str(frontend_port), '--bind', '127.0.0.1'], frontend_dir, None)]
elif mode == 'node':
    ensure_node_deps(frontend_dir, require_vite=False)
    npm_bin = find_npm()
    if not npm_bin:
        fail('Missing npm executable.')
    frontend_port = pick_port(5173)
    script_name = m.get('script') or 'dev'
    commands = [([npm_bin, 'run', script_name], frontend_dir, {'PORT': str(frontend_port), 'HOST': '127.0.0.1'})]
elif mode == 'python':
    commands = [([sys.executable, str(root / m['entry'])], root, None)]
else:
    fail('Unsupported manifest.')

if check_only:
    print('Entrypoint prerequisites checked; application has not been executed.')
    sys.exit(0)

children = []
discovered_url = [None]
url_re = re.compile(r'https?://(?:127\.0\.0\.1|localhost):(\d{2,5})/?')

def watch_node_output(proc):
    if not proc.stdout:
        return
    for line in proc.stdout:
        sys.stdout.write(line)
        sys.stdout.flush()
        hit = url_re.search(line)
        if hit and not discovered_url[0]:
            discovered_url[0] = 'http://127.0.0.1:' + hit.group(1) + '/'

try:
    for args, cwd, extra_env in commands:
        env = os.environ.copy()
        if extra_env:
            env.update(extra_env)
        if mode == 'node':
            proc = subprocess.Popen(args, cwd=cwd, env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
            children.append(proc)
            threading.Thread(target=watch_node_output, args=(proc,), daemon=True).start()
        else:
            children.append(subprocess.Popen(args, cwd=cwd, env=env))

    if smoke and mode in ('static', 'fullstack', 'vite', 'fastapi'):
        import urllib.request
        urls = []
        if frontend_port:
            urls.append('http://127.0.0.1:%d/' % frontend_port)
        if backend_port:
            urls.append('http://127.0.0.1:%d/openapi.json' % backend_port)
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        for url in urls:
            for _ in range(120):
                if any(c.poll() is not None for c in children):
                    fail('Startup process exited.')
                try:
                    with opener.open(url, timeout=0.5) as res:
                        if res.status != 200:
                            raise OSError('not ready')
                    print('HTTP 200: ' + url, flush=True)
                    break
                except OSError:
                    time.sleep(0.1)
            else:
                fail('HTTP probe did not pass: ' + url)
        sys.exit(0)

    if mode in ('static', 'fullstack', 'vite', 'fastapi', 'node'):
        primary_port = frontend_port or backend_port
        ready_url = None
        for _ in range(200):
            if any(c.poll() is not None for c in children):
                break
            if discovered_url[0]:
                cand_port = int(discovered_url[0].rsplit(":", 1)[1].rstrip("/"))
                try:
                    with socket.create_connection(('127.0.0.1', cand_port), timeout=0.2):
                        ready_url = discovered_url[0]
                        primary_port = cand_port
                        break
                except OSError:
                    pass
            if primary_port:
                try:
                    with socket.create_connection(('127.0.0.1', primary_port), timeout=0.2):
                        ready_url = 'http://127.0.0.1:%d/' % primary_port
                        break
                except OSError:
                    pass
            time.sleep(0.15)
        if ready_url:
            write_status({'state': 'running', 'pid': os.getpid(), 'childPids': [c.pid for c in children], 'mode': mode, 'url': ready_url, 'port': primary_port, 'backendPort': backend_port})
            print('Open ' + ready_url, flush=True)
            if not no_browser:
                webbrowser.open(ready_url)

    while all(c.poll() is None for c in children):
        time.sleep(0.2)
    rc = next((c.returncode for c in children if c.returncode is not None), 0)
    if rc != 0:
        final_state_written = True
        write_status({'state': 'failed', 'error': 'Process exited with code %s' % rc, 'pid': os.getpid(), 'mode': mode})
    sys.exit(rc)
except KeyboardInterrupt:
    pass
finally:
    for c in children:
        if c.poll() is None:
            c.terminate()
    for c in children:
        try:
            c.wait(timeout=3)
        except subprocess.TimeoutExpired:
            c.kill()
            c.wait()
    if not final_state_written:
        write_status({'state': 'stopped', 'pid': os.getpid(), 'mode': mode})
