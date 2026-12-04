"""Package the analysis engine for the in-browser build (GitHub Pages).

Outputs into frontend/public/engine/:
  app.zip          the backend `app` package (pure Python)
  wheels/*.whl     pure-Python dependencies not shipped by Pyodide
  manifest.json    list of wheels + build stamp, read by worker.js
Usage:  python -m scripts.build_web_engine
"""
from __future__ import annotations

import json
import shutil
import subprocess
import sys
import zipfile
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / "frontend" / "public" / "engine"
WHEELS = OUT / "wheels"
# Pure-Python packages missing from Pyodide 0.27.7 (numpy, pandas, scipy, sqlalchemy, pydantic, anyio,
# pillow... come from the Pyodide distribution itself). Versions chosen for pydantic 2.10 / Python 3.12.
PURE = ["fastapi==0.115.12", "starlette==0.46.2", "python-multipart==0.0.20", "openpyxl==3.1.5",
        "et_xmlfile==2.0.0", "reportlab==4.2.5", "chardet==5.2.0"]
SDIST_ONLY = ["fitparse==1.2.0"]


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    if WHEELS.exists():
        shutil.rmtree(WHEELS)
    WHEELS.mkdir()
    pip = [sys.executable, "-m", "pip"]
    for spec in PURE:
        subprocess.run([*pip, "download", "-q", "--no-deps", "--only-binary=:all:", "--python-version", "3.12",
                        "--platform", "any", "--implementation", "py", "-d", str(WHEELS), spec], check=True)
    for spec in SDIST_ONLY:
        subprocess.run([*pip, "wheel", "-q", "--no-deps", "-w", str(WHEELS), spec], check=True)
    app_dir = ROOT / "backend" / "app"
    with zipfile.ZipFile(OUT / "app.zip", "w", zipfile.ZIP_DEFLATED) as z:
        for f in sorted([*app_dir.rglob("*.py"), *app_dir.rglob("*.json")]):
            z.write(f, f.relative_to(app_dir.parent).as_posix())
    wheels = sorted(p.name for p in WHEELS.glob("*.whl"))
    stamp = datetime.now(timezone.utc).strftime("%Y%m%d%H%M%S")
    (OUT / "manifest.json").write_text(json.dumps({"wheels": wheels, "build": stamp}, indent=1))
    print(f"engine bundle: {len(wheels)} wheels, app.zip {(OUT / 'app.zip').stat().st_size // 1024} KB, build {stamp}")


if __name__ == "__main__":
    main()
