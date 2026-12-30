from __future__ import annotations
import argparse, os, sys, subprocess, runpy
from pathlib import Path
def main():
    p=argparse.ArgumentParser()
    p.add_argument('--app-root', default=str(Path(__file__).resolve().parent))
    p.add_argument('--db',default=os.environ.get('LIBRARY_DB_PATH',''))
    p.add_argument('--port',type=int,default=int(os.environ.get('LIBRARY_PORT','8011')))
    p.add_argument('--no-browser',action='store_true')
    a=p.parse_args()
    root=Path(__file__).resolve().parent
    if Path(a.app_root).resolve()!=root:p.error('app-root must be this showcase source')
    data=(root/'data').resolve()
    db=Path(a.db) if a.db else data/'demo.db'
    db=(db if db.is_absolute() else root/db).resolve()
    if data not in db.parents or db.suffix.lower()!='.db':p.error('db must belong to this showcase source data directory')
    if a.port in (8000,63177) or not 1024<=a.port<=65535:p.error('select an independent loopback port')
    os.chdir(root);sys.path.insert(0,str(root));os.environ['PYTHONDONTWRITEBYTECODE']='1';sys.dont_write_bytecode=True
    data.mkdir(exist_ok=True)
    if not db.exists():
        print('[showcase] Generating seeded synthetic trial data; please wait.',flush=True)
        subprocess.run([sys.executable,'-B','-m','experiments.data.generate_trial','--seed','20261228','--as-of','2026-11-30T23:59:59+08:00','--output',str(db),'--json-out',str(db.with_suffix('.manifest.json'))],cwd=root,check=True)
    launcher=root/'deployment'/'trial'/'launch.py'
    sys.argv=[str(launcher),'--app-root',str(root),'--db',str(db),'--host','127.0.0.1','--port',str(a.port)]
    if a.no_browser or os.environ.get('LIBRARY_NO_BROWSER') in ('1','true','True'):sys.argv.append('--no-browser')
    runpy.run_path(str(launcher),run_name='__main__')
if __name__=='__main__':main()
