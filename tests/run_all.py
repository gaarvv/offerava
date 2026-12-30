"""Run every test file, a few at a time, each in its own process (some keep state that the others would trip over).

    pip install -r requirements-dev.txt
    python tests/run_all.py

No keys, network or real database needed: each file uses a throwaway one.
"""
import os
import subprocess
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

HERE = Path(__file__).resolve().parent
ALSO_ON_MONGO = {"test_ai_limits.py", "test_protections.py"}  # production's database is MongoDB
# Real settings on this machine must not reach a test, whatever the test itself remembers to clear.
UNSET = ("MONGODB_URI", "DATABASE_URL", "POSTGRES_URL", "ANTHROPIC_API_KEY", "GEMINI_API_KEY", "RESEND_API_KEY",
         "DODO_PAYMENTS_API_KEY", "TEST_DB", "VERCEL")


def run(job):
    f, mongo = job
    env = {k: v for k, v in os.environ.items() if k not in UNSET} | {"PYTHONIOENCODING": "utf-8"} | ({"TEST_DB": "mongo"} if mongo else {})
    t = time.time()
    try:
        p = subprocess.run([sys.executable, str(f)], cwd=HERE.parent, env=env, timeout=300, stdout=subprocess.PIPE,
                           stderr=subprocess.STDOUT, encoding="utf-8", errors="replace")
        code, out = p.returncode, p.stdout
    except subprocess.TimeoutExpired as e:
        code, out = "timed out", str(e.stdout or "")
    return f.name + (" (MongoDB)" if mongo else ""), code, out, time.time() - t


if __name__ == "__main__":
    files = sorted(HERE.glob("test_*.py"))
    jobs = [(f, False) for f in files] + [(f, True) for f in files if f.name in ALSO_ON_MONGO]
    failed = []
    with ThreadPoolExecutor(min(4, os.cpu_count() or 2)) as pool:
        for name, code, out, secs in pool.map(run, jobs):
            print(f"{'ok  ' if code == 0 else 'FAIL'} {name}  {secs:.0f}s", flush=True)
            if code != 0:
                failed.append(name)
                print(out[-6000:], flush=True)
    print(f"{len(jobs) - len(failed)} of {len(jobs)} passed" + (f"; failed: {', '.join(failed)}" if failed else ""))
    sys.exit(1 if failed else 0)
