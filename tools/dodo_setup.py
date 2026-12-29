"""Turn on checkout: make the three passes in Dodo Payments and give Vercel everything payments.py reads.

    python tools/dodo_setup.py            # check what's there and what would change; changes nothing
    python tools/dodo_setup.py --apply    # make the missing products and set the Vercel variables, then redeploy

Reads the keys from .env.dodo in the project folder (git-ignored), never from the command line, and never prints them:
    DODO_PAYMENTS_API_KEY=dodo_test_…      (or dodo_live_… once Dodo approves the account)
    DODO_PAYMENTS_WEBHOOK_KEY=whsec_…      (Developer → Webhooks → the endpoint's signing secret)
    DODO_TEST_EMAILS=you@example.com       (optional, test keys only: who gets the test checkout on the live site)

Products are matched by name, so running it twice makes nothing twice. A test key and a live key each need their own
products (Dodo keeps test and live apart): run it again with the live key when the account is approved.
"""
import shutil
import subprocess
import sys
from pathlib import Path

import requests

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
from payments import PLANS, USD_PLANS  # noqa: E402  (the prices the site shows are the prices made here)

VERCEL = [shutil.which("vercel") or "vercel", "--global-config", str(Path.home() / ".vercel-bestfit"), "--scope", "garv-shrivastavas-projects"]
DESCRIPTION = "Offerava Pro for {days} days, paid once: {resumes} tailored resumes, each with a referral note and cold email, " \
              "and an email when a strong new match posts. Doesn't renew."


def env_file() -> dict:
    f = ROOT / ".env.dodo"
    if not f.exists():
        sys.exit(f"Make {f} first (see the top of this file for its lines).")
    out = {}
    for line in f.read_text(encoding="utf-8").splitlines():
        if "=" in line and not line.lstrip().startswith("#"):
            k, v = line.split("=", 1)
            out[k.strip()] = v.strip().strip('"').strip("'")
    return out


def main(apply: bool):
    env = env_file()
    key, hook = env.get("DODO_PAYMENTS_API_KEY", ""), env.get("DODO_PAYMENTS_WEBHOOK_KEY", "")
    if not key.startswith(("dodo_test_", "dodo_live_")) and len(key) < 20:
        sys.exit("DODO_PAYMENTS_API_KEY in .env.dodo doesn't look like a Dodo key.")
    if not hook.startswith("whsec_"):
        sys.exit("DODO_PAYMENTS_WEBHOOK_KEY in .env.dodo should start with whsec_ (the webhook's signing secret).")
    test = key.startswith("dodo_test_")
    base = "https://test.dodopayments.com" if test else "https://live.dodopayments.com"
    s = requests.Session()
    s.headers["Authorization"] = f"Bearer {key}"
    print(f"Dodo {'TEST' if test else 'LIVE'} mode")

    r = s.get(base + "/products", params={"page_size": 100}, timeout=30)
    if r.status_code == 401:
        sys.exit("Dodo refused the key (401). Is it the key for this mode, copied whole?")
    r.raise_for_status()
    have = {p.get("name"): p.get("product_id") for p in r.json().get("items", [])}

    ids = {}
    for plan in USD_PLANS:
        p = PLANS[plan]
        name = f"Offerava {p['name']}"
        if have.get(name):
            ids[plan] = have[name]
            print(f"  {plan}: {name} exists ({ids[plan]})")
            continue
        print(f"  {plan}: {name} ${p['amount'] / 100:.2f} one-time  {'-> making it' if apply else '(would make it)'}")
        if apply:
            body = {"name": name, "description": DESCRIPTION.format(days=p["days"], resumes=p["resumes"]), "tax_category": "saas",
                    "price": {"type": "one_time_price", "currency": "USD", "price": p["amount"], "discount": 0,
                              "purchasing_power_parity": False, "tax_inclusive": False}}
            m = s.post(base + "/products", json=body, timeout=30)
            if not m.ok:
                sys.exit(f"Dodo wouldn't make {name}: {m.status_code} {m.text[:300]}")
            ids[plan] = m.json()["product_id"]
            print(f"    made {ids[plan]}")

    values = {"DODO_PAYMENTS_API_KEY": key, "DODO_PAYMENTS_WEBHOOK_KEY": hook,
              "DODO_PRODUCTS": ",".join(f"{k}={v}" for k, v in ids.items())}
    if test and env.get("DODO_TEST_EMAILS"):
        values["DODO_TEST_EMAILS"] = env["DODO_TEST_EMAILS"]
    if not apply:
        print("\nWould set on Vercel (Production):", ", ".join(values), "\nRun again with --apply to do it.")
        return
    if len(ids) != len(USD_PLANS):
        sys.exit("Not every pass has a product; nothing set on Vercel.")
    for name, value in values.items():
        # one overwrite in place: removing first and then adding could leave a variable missing if the add failed.
        # The value goes in on stdin, never on the command line.
        done = subprocess.run(VERCEL + ["env", "add", name, "--environment", "production", "--sensitive", "--force"],
                              cwd=ROOT, input=value, text=True, capture_output=True)
        print(f"  Vercel {name}: {'set' if done.returncode == 0 else 'FAILED ' + done.stderr.strip()[-200:]}")
    print("\nNow redeploy (git push, or: vercel --prod) and buy the Sprint pass once to check it end to end.")


if __name__ == "__main__":
    main("--apply" in sys.argv)
