import os
import sys
import tempfile
from pathlib import Path

# Isolated database / file store for the whole test session (must be set before app import).
_tmp = tempfile.mkdtemp(prefix="fi_test_")
os.environ["FI_DATA_DIR"] = _tmp
os.environ.pop("DATABASE_URL", None)
os.environ.pop("FI_API_KEY", None)
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
