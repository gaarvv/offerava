"""Vercel entrypoint: every request is rewritten here (see vercel.json) and served by the FastAPI app."""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from server import app  # noqa: E402,F401
