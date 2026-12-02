"""Runs the FastAPI app inside Pyodide (no server, no threads).

The worker calls `handle()` with an HTTP-like request; it is passed straight to the ASGI app.
Pyodide has no threads, so FastAPI/Starlette helpers that would use a thread pool are replaced
by direct calls (safe here: one request at a time, single user).
"""
import asyncio
import io
import json
import os
import shutil
import sys
import zipfile
from contextlib import asynccontextmanager

os.environ.setdefault("FI_DATA_DIR", "/data")
sys.path.insert(0, "/engine")


async def _run_direct(func, *args, **kwargs):
    return func(*args, **kwargs)


@asynccontextmanager
async def _cm_direct(cm):
    with cm as value:
        yield value


import starlette.concurrency as _sc  # noqa: E402

_sc.run_in_threadpool = _run_direct
import starlette.datastructures as _sd  # noqa: E402
import fastapi.concurrency as _fc  # noqa: E402
import fastapi.routing as _fr  # noqa: E402
import fastapi.dependencies.utils as _du  # noqa: E402

for _m in (_sd, _fc, _fr, _du):
    if hasattr(_m, "run_in_threadpool"):
        _m.run_in_threadpool = _run_direct
for _m in (_fc, _du):
    if hasattr(_m, "contextmanager_in_threadpool"):
        _m.contextmanager_in_threadpool = _cm_direct

from app.main import app  # noqa: E402
from app.models import VideoAsset  # noqa: E402
from app.db import SessionLocal  # noqa: E402

DATA = os.environ["FI_DATA_DIR"]


async def handle(method, path, query, headers_json, body):
    headers = [(k.lower().encode(), str(v).encode()) for k, v in json.loads(headers_json).items()]
    body_bytes = bytes(body.to_py()) if body is not None and hasattr(body, "to_py") else (bytes(body) if body else b"")
    scope = {"type": "http", "asgi": {"version": "3.0"}, "http_version": "1.1", "method": method, "scheme": "http",
             "path": path, "raw_path": path.encode(), "query_string": query.encode(), "headers": headers,
             "client": ("127.0.0.1", 0), "server": ("localhost", 80), "root_path": ""}
    state = {"sent": False, "status": 500, "headers": [], "chunks": []}
    done = asyncio.Event()

    async def receive():
        if not state["sent"]:
            state["sent"] = True
            return {"type": "http.request", "body": body_bytes, "more_body": False}
        await done.wait()
        return {"type": "http.disconnect"}

    async def send(msg):
        if msg["type"] == "http.response.start":
            state["status"] = msg["status"]
            state["headers"] = [(k.decode(), v.decode()) for k, v in msg.get("headers", [])]
        elif msg["type"] == "http.response.body":
            state["chunks"].append(msg.get("body", b""))
            if not msg.get("more_body"):
                done.set()

    await app(scope, receive, send)
    done.set()
    return state["status"], json.dumps(state["headers"]), b"".join(state["chunks"])


def video_bytes(video_id):
    with SessionLocal() as db:
        v = db.get(VideoAsset, int(video_id))
        if not v or not v.stored_path or not os.path.exists(v.stored_path):
            return None
        with open(v.stored_path, "rb") as f:
            return f.read()


def backup():
    """Whole workspace (database + imported files + GPS series) as one zip."""
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("FOOTBALL_INTELLIGENCE_BACKUP.txt", "Sauvegarde Football Intelligence\n")
        for root, _, files in os.walk(DATA):
            for name in files:
                full = os.path.join(root, name)
                z.write(full, os.path.relpath(full, DATA))
    return buf.getvalue()


def _clear():
    from app.db import engine
    engine.dispose()
    for entry in os.listdir(DATA):
        p = os.path.join(DATA, entry)
        shutil.rmtree(p) if os.path.isdir(p) else os.remove(p)


def _reinit():
    from app.db import FILES_DIR, init_db
    os.makedirs(FILES_DIR, exist_ok=True)
    os.makedirs(os.path.join(FILES_DIR, "series"), exist_ok=True)
    init_db()


def restore(data):
    raw = bytes(data.to_py()) if hasattr(data, "to_py") else bytes(data)
    with zipfile.ZipFile(io.BytesIO(raw)) as z:
        names = z.namelist()
        if "FOOTBALL_INTELLIGENCE_BACKUP.txt" not in names:
            raise ValueError("Ce fichier n'est pas une sauvegarde Football Intelligence.")
        for member in names:
            target = os.path.normpath(os.path.join(DATA, member))
            if not target.startswith(DATA + os.sep):
                raise ValueError("Sauvegarde invalide (chemin hors du dossier de données).")
        _clear()
        z.extractall(DATA)
    _reinit()
    return True


def wipe():
    _clear()
    _reinit()
    return True
