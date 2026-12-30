"""试运行本地服务启动辅助（仅绑定 127.0.0.1 回环地址，G-2/A-01）。

供 tests/trial_core 与 backend/trial_evidence.py 使用：在测试进程内以临时端口
启动 ``backend.main.create_app`` 构建的应用，返回 httpx 可用的 base_url。
"""

from __future__ import annotations

import threading
import time
from pathlib import Path

import uvicorn

from backend.main import create_app


class TrialServer:
    """在独立线程运行 uvicorn，绑定 127.0.0.1 的临时端口。"""

    def __init__(self, db_path: str | Path):
        self.db_path = str(db_path)
        self._server: uvicorn.Server | None = None
        self._thread: threading.Thread | None = None
        self.port: int | None = None

    def start(self, *, timeout: float = 30.0) -> "TrialServer":
        app = create_app(self.db_path)
        config = uvicorn.Config(app, host="127.0.0.1", port=0, log_level="warning")
        server = uvicorn.Server(config)
        thread = threading.Thread(target=server.run, daemon=True)
        thread.start()
        deadline = time.monotonic() + timeout
        while not server.started and time.monotonic() < deadline:
            time.sleep(0.05)
        if not server.started:
            raise RuntimeError("试运行服务未能在超时时间内启动")
        self._server = server
        self._thread = thread
        self.port = server.servers[0].sockets[0].getsockname()[1]
        return self

    @property
    def base_url(self) -> str:
        return f"http://127.0.0.1:{self.port}/api/v1"

    def bound_address(self) -> tuple[str, int]:
        """返回实际绑定的 (host, port)，用于回环绑定检查。"""
        host, port = self._server.servers[0].sockets[0].getsockname()[:2]
        return host, port

    def stop(self, *, timeout: float = 15.0) -> None:
        if self._server is not None:
            self._server.should_exit = True
            if self._thread is not None:
                self._thread.join(timeout=timeout)
            self._server = None
            self._thread = None


def start_trial_server(db_path: str | Path) -> TrialServer:
    return TrialServer(db_path).start()
