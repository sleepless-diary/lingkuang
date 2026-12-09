# -*- coding: utf-8 -*-
"""守卫共用：把 `app-dist` 当站点跑起来（没起就自己起，跑完关掉）。

这两个守卫都不依赖桌面应用、也不打真模型 —— `/api/**` 和 `/chat/completions` 都被路由掉了，
所以只要 `npm run build` 出过 `app-dist` 就能跑。
"""
import os
import socket
import subprocess
import time

HERE = os.path.dirname(os.path.abspath(__file__))
PORT = 8791


def _up():
    with socket.socket() as s:
        s.settimeout(0.3)
        return s.connect_ex(('127.0.0.1', PORT)) == 0


def ensure_server():
    """返回自己起的那个进程（本来就起着就返回 None）。"""
    if _up():
        return None
    proc = subprocess.Popen(['node', os.path.join(HERE, 'serve-app-dist.cjs')],
                            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    for _ in range(60):
        if _up():
            return proc
        time.sleep(0.1)
    proc.terminate()
    raise SystemExit('静态站起不来（8791）：先跑 npm run build 出 app-dist')


def stop_server(proc):
    if proc is not None:
        proc.terminate()
