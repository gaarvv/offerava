"""Payments: passes sold in US dollars through Dodo Payments, our merchant of record.

Dodo:  create order -> a Dodo checkout session -> the buyer pays on Dodo's hosted page -> Dodo sends them back to
       /billing/return/<order>, where we look the payment up with Dodo's API, and Dodo's webhook confirms it as well.
       Either one grants the pass; granting twice is a no-op, so whichever arrives first wins.
India (retired 2026-11-22): Razorpay and direct UPI for the ₹ plans. New orders can't use them. Orders made before
       the switch can still be confirmed, approved or rejected, so that code stays.

Env vars:
    DODO_PAYMENTS_API_KEY      dodo_live_… from Dodo (Developer → API Keys). A dodo_test_… key works for trying it out;
                               on the live site a test key is only offered to the accounts in DODO_TEST_EMAILS, so
                               nobody else can get a pass with a test card.
    DODO_PAYMENTS_WEBHOOK_KEY  the webhook endpoint's signing secret (whsec_…), from its page in the Dodo dashboard.
                               The endpoint is <site>/api/billing/dodo-webhook.
    DODO_PRODUCTS              the three passes' product ids, made in the same mode as the key:
                               sprint=pdt_…,month=pdt_…,season=pdt_…
    DODO_TEST_EMAILS           with a test key on the live site: who gets the test checkout (comma-separated)
    DODO_API_BASE              optional: another API address (local testing against a stand-in)
    DEMO_PAYMENTS=1            local dev only: a pretend checkout when nothing else is set
"""
import base64
import binascii
import hashlib
import hmac
import json
import os
import re
import time
from urllib.parse import quote, urlencode

import requests

import aimeter
from db import conn, track

# US passes, in cents. One-time payments: nothing renews. Orders keep the amount they were made at, so changing a price
# here never touches an order already started (change the Dodo product's price to match).
# "resumes": the AI resumes in the pass. Keep resumes x AI_RESUME_CEILING_USD (aimeter.py, $0.40) under what's left of the
# price after fees(), so that even a pass used to its limit makes money. tests/test_ai_limits.py checks it.
PLANS = {
    "sprint": {"name": "Sprint · 2 weeks",  "amount": 1200, "days": 14, "currency": "USD", "resumes": 15},
    "month":  {"name": "Month · 30 days",   "amount": 1900, "days": 30, "currency": "USD", "resumes": 25},
    "season": {"name": "Season · 3 months", "amount": 3900, "days": 90, "currency": "USD", "resumes": 50, "hot": True},
    # India (₹, in paise), retired on 2026-11-22 with the move to the US. Kept so orders made before the switch can
    # still be confirmed, delivered and shown on receipts.
    "pro_week":    {"name": "Sprint · 7 days",            "amount": 4900,  "days": 7,   "currency": "INR", "retired": True},
    "pro_season":  {"name": "Placement season · 90 days", "amount": 14900, "days": 90,  "currency": "INR", "retired": True},
    "pro_year":    {"name": "Pro · 1 year",               "amount": 39900, "days": 365, "currency": "INR", "retired": True},
    # Done-for-you rewrite by hand, with 30 days of Pro. Not offered in the US.
    "resume_fix":  {"name": "Resume Fix · done for you",  "amount": 14900, "days": 30,  "currency": "INR", "service": True,
                    "retired": True},
    "pro_month":   {"name": "Pro · Monthly",   "amount": 19900, "days": 30, "currency": "INR", "retired": True},
    "pro_quarter": {"name": "Pro · 3 Months",  "amount": 49900, "days": 90, "currency": "INR", "retired": True},
}
for _p in os.environ.get("AI_RESUMES_PER_PASS", "").replace(" ", "").split(","):  # e.g. sprint=20,month=35,season=80
    if re.fullmatch(r"\w+=\d+", _p) and _p.split("=")[0] in PLANS:
        PLANS[_p.split("=")[0]]["resumes"] = int(_p.split("=")[1])
PUBLIC_PLANS = {k: v for k, v in PLANS.items() if not v.get("retired")}
USD_PLANS = tuple(k for k, v in PLANS.items() if v["currency"] == "USD")
SERVICE_PLANS = {k for k, v in PLANS.items() if v.get("service")}
RESUME_FIX_MAX_OPEN = int(os.environ.get("RESUME_FIX_MAX_OPEN", "10"))
ON_VERCEL = bool(os.environ.get("VERCEL"))
DEMO = os.environ.get("DEMO_PAYMENTS") == "1" and not ON_VERCEL


def fees(amount: int, refunded: bool = False) -> float:
    """About what Dodo keeps of a sale, in cents, at its dearest usual rate: 4% + 40c, and 1.5% more for a card from
    outside the US. A refund costs $1 and the fee isn't returned. (dodopayments.com/pricing, checked 2026-12-29.)"""
    return (amount * 0.055 + 40 + (100 if refunded else 0)) if amount else 0.0


def _had_pass(db, user_id: int, now: float) -> bool:
    r = db.execute("SELECT pro_until FROM users WHERE id=?", (user_id,)).fetchone()
    return bool(r) and (r["pro_until"] or 0) > now


def resumes_in(plan: str) -> int:
    return PLANS.get(plan, {}).get("resumes", aimeter.LEGACY_CREDITS)


# Adding a pass's AI resumes: on top of what's left while Pro is running, from zero once it has ended. Takes (now, n, n)
# and goes in the same UPDATE as pro_until, so it reads the end date from before this pass.
_ADD_RESUMES = f"ai_credits=CASE WHEN pro_until > ? THEN COALESCE(ai_credits, {aimeter.LEGACY_CREDITS}) + ? ELSE ? END"


def currency(plan: str) -> str:
    return PLANS.get(plan, {}).get("currency", "INR")


# ----------------------------------------------------------------------------- Dodo Payments
DODO_KEY = os.environ.get("DODO_PAYMENTS_API_KEY", "").strip()
DODO_WEBHOOK_KEY = os.environ.get("DODO_PAYMENTS_WEBHOOK_KEY", "").strip()
DODO_TEST = DODO_KEY.startswith("dodo_test_")
DODO_BASE = (os.environ.get("DODO_API_BASE") or
             ("https://test.dodopayments.com" if DODO_TEST else "https://live.dodopayments.com")).rstrip("/")
DODO_TEST_EMAILS = {e.strip().lower() for e in os.environ.get("DODO_TEST_EMAILS", "").split(",") if e.strip()}
DODO_PRODUCTS = dict(p.split("=", 1) for p in re.split(r"[,\s]+", os.environ.get("DODO_PRODUCTS", "").strip())
                     if "=" in p)
DODO_GATEWAYS = ("dodo", "dodo_test")
_ID = re.compile(r"^[A-Za-z0-9_-]{4,100}$")


def _dodo_ready() -> bool:
    return bool(DODO_KEY) and all(DODO_PRODUCTS.get(p, "").startswith("pdt_") for p in USD_PLANS)


def mode(email: str | None = None) -> str:
    """How a pass is bought right now: "dodo", "demo" (local only), or "disabled" (buyers can ask to be told)."""
    if _dodo_ready() and (not DODO_TEST or not ON_VERCEL or (email or "").lower() in DODO_TEST_EMAILS):
        return "dodo"
    return "demo" if DEMO else "disabled"


def _dodo(method: str, path: str, **kw) -> requests.Response:
    return requests.request(method, DODO_BASE + path, headers={"Authorization": f"Bearer {DODO_KEY}"}, timeout=20, **kw)


def _dodo_checkout(order_id: str, user_id: int, plan: str, email: str, name: str, site: str) -> dict:
    """A Dodo checkout session for one pass. Its page collects the card and the billing address (and adds US sales tax
    where it applies, as the merchant of record), then sends the buyer back to /billing/return/<order>."""
    customer = {"email": email}
    if name.strip():
        customer["name"] = name.strip()[:100]
    r = _dodo("POST", "/checkouts", json={
        "product_cart": [{"product_id": DODO_PRODUCTS[plan], "quantity": 1}],
        "customer": customer,
        "return_url": f"{site}/billing/return/{order_id}",
        "cancel_url": f"{site}/billing",
        "metadata": {"order_id": order_id, "user_id": str(user_id), "plan": plan},
    })
    if not r.ok:
        raise RuntimeError(f"Dodo checkout failed ({r.status_code}): {r.text[:300]}")
    d = r.json()
    if not d.get("checkout_url"):
        raise RuntimeError("Dodo returned no checkout_url")
    return d


def dodo_confirm(order_id: str, payment_id: str) -> bool:
    """The buyer is back from Dodo's page: look the payment up, and grant the pass if it went through and was made for
    this order. Never trusts the return URL's own "status": anyone can type a URL."""
    row = conn().execute("SELECT gateway, status FROM payments WHERE order_id=?", (order_id,)).fetchone()
    if not row or row["gateway"] not in DODO_GATEWAYS:
        return False
    if row["status"] in ("paid", "test_paid"):
        return True
    if not _ID.match(payment_id or "") or (row["gateway"] == "dodo_test") != DODO_TEST or not DODO_KEY:
        return False
    try:
        r = _dodo("GET", f"/payments/{payment_id}")
    except requests.RequestException:
        return False
    if not r.ok:
        return False
    p = r.json()
    if p.get("status") != "succeeded" or str((p.get("metadata") or {}).get("order_id", "")) != order_id:
        return False
    return _grant(order_id, payment_id)


def _dodo_signed(body: bytes, headers) -> bool:
    """Standard Webhooks signature, as Dodo sends it: HMAC-SHA256 of "<webhook-id>.<webhook-timestamp>.<body>" with the
    base64 secret after "whsec_", compared against each "v1,<base64>" in webhook-signature. Five minutes' tolerance."""
    mid, ts, sigs = headers.get("webhook-id", ""), headers.get("webhook-timestamp", ""), headers.get("webhook-signature", "")
    if not (DODO_WEBHOOK_KEY and mid and ts.isdigit() and sigs) or abs(time.time() - int(ts)) > 300:
        return False
    try:
        key = base64.b64decode(DODO_WEBHOOK_KEY.removeprefix("whsec_"), validate=True)
    except (binascii.Error, ValueError):
        return False
    expected = base64.b64encode(hmac.new(key, f"{mid}.{ts}.".encode() + body, hashlib.sha256).digest()).decode()
    return any(hmac.compare_digest(expected, s.split(",", 1)[1]) for s in sigs.split() if s.startswith("v1,"))


def dodo_webhook(body: bytes, headers) -> bool:
    """Dodo's webhook. False only for a bad signature or body; events we don't act on are acknowledged so they aren't
    sent again."""
    if not _dodo_signed(body, headers):
        return False
    try:
        event = json.loads(body)
    except ValueError:
        return False
    kind, data = event.get("type"), event.get("data") or {}
    if kind == "payment.succeeded":
        order_id, pid = str((data.get("metadata") or {}).get("order_id", "")), str(data.get("payment_id") or "")
        row = conn().execute("SELECT gateway FROM payments WHERE order_id=?", (order_id,)).fetchone()
        if row and row["gateway"] in DODO_GATEWAYS and pid and data.get("status") in (None, "succeeded"):
            _grant(order_id, pid)
    elif kind == "refund.succeeded" and data.get("payment_id"):
        refund(str(data["payment_id"]))
    return True


def refund(payment_id: str) -> bool:
    """A pass refunded on Dodo: its days and its AI resumes come off the buyer's Pro (never below now, or below none) and
    it stops counting as revenue."""
    db = conn()
    db.execute("BEGIN IMMEDIATE")
    try:
        row = db.execute("UPDATE payments SET status='refunded' WHERE payment_id=? AND status IN ('paid','test_paid') "
                         "AND gateway IN ('dodo','dodo_test') RETURNING user_id, plan", (payment_id,)).fetchone()
        if row:
            secs, now = PLANS[row["plan"]]["days"] * 86400, time.time()
            n = resumes_in(row["plan"])
            aimeter.grant(row["user_id"], -n)
            db.execute("UPDATE users SET pro_until=CASE WHEN pro_until - ? > ? THEN pro_until - ? ELSE ? END, "
                       "ai_credits=CASE WHEN COALESCE(ai_credits, 0) > ? THEN ai_credits - ? ELSE 0 END WHERE id=?",
                       (secs, now, secs, now, n, n, row["user_id"]))
        db.execute("COMMIT")
    except Exception:
        db.execute("ROLLBACK")
        raise
    if row:
        track("refund", user_id=row["user_id"], utm=row["plan"])
    return bool(row)


# ----------------------------------------------------------------------------- orders
def open_services() -> int:
    """Resume Fix orders paid (or awaiting UPI approval) but not delivered yet."""
    marks = ",".join("?" * len(SERVICE_PLANS))
    return conn().execute(f"SELECT COUNT(*) FROM payments WHERE plan IN ({marks}) AND status IN ('paid','claimed') "
                          "AND COALESCE(delivered, 0) = 0", tuple(SERVICE_PLANS)).fetchone()[0]


def create_order(user_id: int, plan: str, notes: str = "", coupon: dict | None = None, email: str = "",
                 name: str = "", site: str = "") -> dict:
    p = PLANS[plan]
    amount = discounted(p["amount"], coupon["pct"]) if coupon else p["amount"]
    base = {"amount": amount, "currency": p["currency"], "plan_name": p["name"]}
    if amount <= 0:  # a 100% code: nothing to pay, so grant straight away
        order_id = f"free_{user_id}_{int(time.time() * 1000)}"
        conn().execute("INSERT INTO payments(user_id, order_id, plan, amount, status, created, notes, coupon, gateway) "
                       "VALUES(?,?,?,?,?,?,?,?,?)", (user_id, order_id, plan, 0, "created", time.time(), notes,
                                                     coupon["code"], "free"))
        _grant(order_id, "coupon")
        return {**base, "order_id": order_id, "amount": 0, "mode": "free"}
    m = mode(email)
    if m not in ("dodo", "demo"):
        raise RuntimeError("Payments are not configured")
    order_id = f"{'oo' if m == 'dodo' else 'demo'}_{user_id}_{int(time.time() * 1000)}"
    gateway = ("dodo_test" if DODO_TEST else "dodo") if m == "dodo" else "demo"
    # Saved before the checkout exists, so a webhook that beats our own response still finds the order.
    conn().execute("INSERT INTO payments(user_id, order_id, plan, amount, status, created, notes, coupon, gateway) "
                   "VALUES(?,?,?,?,?,?,?,?,?)", (user_id, order_id, plan, amount, "created", time.time(), notes,
                                                 coupon["code"] if coupon else None, gateway))
    out = {**base, "order_id": order_id, "mode": m, "test": gateway == "dodo_test"}
    if m == "dodo":
        try:
            s = _dodo_checkout(order_id, user_id, plan, email, name, site)
        except Exception:
            conn().execute("UPDATE payments SET status='failed' WHERE order_id=?", (order_id,))
            raise
        # The session id sits in payment_id until the payment's own id replaces it.
        conn().execute("UPDATE payments SET payment_id=? WHERE order_id=?", (s.get("session_id") or "", order_id))
        out["checkout_url"] = s["checkout_url"]
    return out


def demo_confirm(user_id: int, order_id: str) -> bool:
    """Local dev: the pretend checkout's "pay" button."""
    row = conn().execute("SELECT user_id, gateway FROM payments WHERE order_id=?", (order_id,)).fetchone()
    return bool(DEMO and row and row["user_id"] == user_id and row["gateway"] == "demo") and _grant(order_id, "demo")


def _grant(order_id: str, payment_id: str) -> bool:
    """Mark the order paid and extend Pro. Idempotent: a second call for the same order is a no-op."""
    db = conn()
    db.execute("BEGIN IMMEDIATE")
    try:
        # Claiming the order and extending in single statements keeps concurrent return-page, webhook and approval
        # calls safe. Test-mode payments unlock Pro but are kept out of revenue as 'test_paid'.
        row = db.execute("UPDATE payments SET payment_id=?, status=CASE WHEN COALESCE(gateway, '') LIKE 'rzp_test_%' "
                         "OR gateway='dodo_test' THEN 'test_paid' ELSE 'paid' END "
                         "WHERE order_id=? AND status NOT IN ('paid','test_paid','refunded') "
                         "RETURNING user_id, plan, amount, status, COALESCE(provisional, 0) AS early",
                         (payment_id, order_id)).fetchone()
        if not row:
            exists = db.execute("SELECT 1 FROM payments WHERE order_id=?", (order_id,)).fetchone()
            db.execute("COMMIT")
            return bool(exists)
        now, days = time.time(), PLANS[row["plan"]]["days"]
        add = days * 86400 - row["early"]  # the early start on a UPI claim is part of the plan, not extra
        n = resumes_in(row["plan"])
        aimeter.grant(row["user_id"], n, _had_pass(db, row["user_id"], now))
        until = db.execute(f"UPDATE users SET pro_until=(CASE WHEN pro_until > ? THEN pro_until ELSE ? END) + ?, {_ADD_RESUMES} "
                           "WHERE id=? RETURNING pro_until",
                           (now, now, add, now, n, n, row["user_id"])).fetchone()["pro_until"]
        ref = _referral(db, row["user_id"], now) if row["status"] == "paid" and row["amount"] > 0 else None
        if ref:
            until += REFERRAL_DAYS * 86400
        db.execute("UPDATE payments SET paid_at=?, valid_until=? WHERE order_id=?", (now, until, order_id))
        db.execute("COMMIT")
        if row["status"] == "paid":
            track("purchase", user_id=row["user_id"], amount=row["amount"], utm=row["plan"])
        if ref:
            track("invite_paid", user_id=ref["inviter"], utm="rewarded" if ref["rewarded"] else "over_max",
                  amount=row["amount"])
        return True
    except Exception:
        db.execute("ROLLBACK")
        raise


# Invites: someone who signs up through a friend's link and buys their first plan gets REFERRAL_DAYS more Pro, and so
# does the friend, for up to REFERRAL_MAX buyers each. Only real payments count, so fake accounts earn nothing.
REFERRAL_DAYS = float(os.environ.get("REFERRAL_DAYS", "7"))
REFERRAL_RESUMES = int(os.environ.get("REFERRAL_RESUMES", "3"))   # the AI resumes that come with those days, for each
REFERRAL_MAX = int(os.environ.get("REFERRAL_MAX", "10"))


def _referral(db, buyer: int, now: float) -> dict | None:
    """Inside _grant: the first real payment of someone who signed up through an invite adds REFERRAL_DAYS to their Pro
    and, while they're under REFERRAL_MAX, to the inviter's. Returns {"inviter", "rewarded"}, or None."""
    r = db.execute("SELECT referred_by FROM users WHERE id=?", (buyer,)).fetchone()
    if REFERRAL_DAYS <= 0 or not r or not r["referred_by"]:
        return None
    if db.execute("SELECT COUNT(*) FROM payments WHERE user_id=? AND status='paid' AND amount > 0",
                  (buyer,)).fetchone()[0] != 1:
        return None
    secs = REFERRAL_DAYS * 86400
    aimeter.grant(buyer, REFERRAL_RESUMES)
    inviter_had = _had_pass(db, r["referred_by"], now)
    db.execute("UPDATE users SET pro_until=pro_until + ?, ai_credits=ai_credits + ? WHERE id=?",
               (secs, REFERRAL_RESUMES, buyer))  # the grant just put it past now
    rewarded = db.execute("UPDATE users SET pro_until=(CASE WHEN pro_until > ? THEN pro_until ELSE ? END) + ?, "
                          f"{_ADD_RESUMES}, ref_paid=COALESCE(ref_paid, 0) + 1 WHERE id=? AND COALESCE(ref_paid, 0) < ? RETURNING id",
                          (now, now, secs, now, REFERRAL_RESUMES, REFERRAL_RESUMES, r["referred_by"], REFERRAL_MAX)).fetchone()
    if rewarded:
        aimeter.grant(r["referred_by"], REFERRAL_RESUMES, inviter_had)
    return {"inviter": r["referred_by"], "rewarded": bool(rewarded)}


# ----------------------------------------------------------------------------- coupons
COUPON_RX = re.compile(r"^[A-Z0-9-]{3,24}$")


def coupon_check(code: str, plan: str | None = None) -> tuple[dict | None, str]:
    """(coupon, "") if it can be used (for this plan, when given), else (None, why not). A pass's price is set on its
    Dodo product, so only 100%-off codes (which skip checkout) work here; percentage codes are made in Dodo instead."""
    code = (code or "").strip().upper()
    if not COUPON_RX.match(code):
        return None, "That code doesn't look right"
    db = conn()
    c = db.execute("SELECT * FROM coupons WHERE code=?", (code,)).fetchone()
    if not c:
        return None, "That code doesn't exist"
    if c["expires"] and c["expires"] < time.time():
        return None, "That code has expired"
    if c["pct"] < 100 and mode() != "demo":
        return None, "That code can only be used at checkout"
    plans = [x for x in (c["plans"] or "").split(",") if x]
    if plan and plans and plan not in plans:
        return None, "That code doesn't apply to this plan"
    if c["max_uses"]:
        used = db.execute("SELECT COUNT(*) FROM payments WHERE coupon=? AND status IN ('paid','claimed')",
                          (code,)).fetchone()[0]
        if used >= c["max_uses"]:
            return None, "That code has been fully used"
    return {"code": code, "pct": c["pct"], "plans": plans}, ""


def discounted(amount: int, pct: int) -> int:
    """Price after a percentage off, rounded to the whole dollar or rupee."""
    return int(amount * (100 - pct) / 100 / 100 + 0.5) * 100  # half-up, same as Math.round in app.js


def create_coupon(code: str, pct: int, max_uses: int, days: float, plans: list[str], note: str) -> None:
    conn().execute("INSERT INTO coupons(code, pct, max_uses, expires, plans, note, created) VALUES(?,?,?,?,?,?,?)",
                   (code.strip().upper(), pct, max_uses, time.time() + days * 86400 if days else 0,
                    ",".join(p for p in plans if p in PLANS), note[:200], time.time()))


def coupons() -> list[dict]:
    rows = conn().execute(
        "SELECT c.*, (SELECT COUNT(*) FROM payments p WHERE p.coupon=c.code AND p.status='paid') AS used "
        "FROM coupons c ORDER BY c.created DESC")
    return [dict(r) for r in rows]


# ----------------------------------------------------------------------------- India, retired: finishing old orders
# Razorpay never went live, and direct UPI took ₹ payments confirmed by hand. No new order uses either; these finish
# the ones made before the switch (an admin approving a UPI claim, a late Razorpay webhook).
KEY_ID = os.environ.get("RAZORPAY_KEY_ID", "")
KEY_SECRET = os.environ.get("RAZORPAY_KEY_SECRET", "")
if ON_VERCEL and KEY_ID.startswith("rzp_test_"):  # test keys as the main keys would let anyone get Pro with a test card
    KEY_ID = KEY_SECRET = ""
TEST_KEY_ID = os.environ.get("RAZORPAY_TEST_KEY_ID", "")
TEST_KEY_SECRET = os.environ.get("RAZORPAY_TEST_KEY_SECRET", "")
WEBHOOK_SECRET = os.environ.get("RAZORPAY_WEBHOOK_SECRET", "")
UPI_ID = os.environ.get("UPI_ID", "").strip()
UPI_NAME = os.environ.get("UPI_NAME", "Offerava").strip()
UTR_RX = re.compile(r"^[A-Za-z0-9]{10,30}$")
# A UPI buyer got Pro the moment they sent their payment reference, for this many days, and the rest of the plan
# when an admin matched it with the bank statement.
PROVISIONAL_DAYS = float(os.environ.get("UPI_PROVISIONAL_DAYS", "2"))
PROVISIONAL_OPEN_MAX = int(os.environ.get("UPI_PROVISIONAL_OPEN_MAX", "25"))


def _secret_for(key_id: str) -> str:
    return {k: v for k, v in ((KEY_ID, KEY_SECRET), (TEST_KEY_ID, TEST_KEY_SECRET)) if k and v}.get(key_id, "")


def upi_link(amount: int, ref: str) -> str:
    q = urlencode({"pa": UPI_ID, "pn": UPI_NAME, "am": f"{amount / 100:.2f}", "cu": "INR", "tn": f"Offerava {ref}"},
                  safe="@", quote_via=quote)  # some UPI apps don't decode %40 in the payee address
    return f"upi://pay?{q}"


def _sig_ok(order_id: str, payment_id: str, signature: str) -> bool:
    row = conn().execute("SELECT gateway FROM payments WHERE order_id=?", (order_id,)).fetchone()
    secret = _secret_for((row["gateway"] if row else "") or "")
    if not secret:  # an empty secret would make the signature forgeable
        return False
    expected = hmac.new(secret.encode(), f"{order_id}|{payment_id}".encode(), hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected, signature or "")


def verify(user_id: int, order_id: str, payment_id: str, signature: str) -> bool:
    row = conn().execute("SELECT user_id FROM payments WHERE order_id=?", (order_id,)).fetchone()
    if not row or row["user_id"] != user_id or not _sig_ok(order_id, payment_id, signature):
        return False
    return _grant(order_id, payment_id)


def webhook(body: bytes, signature: str, event: dict) -> bool:
    """Razorpay's webhook, for any order made with it before the switch."""
    if not WEBHOOK_SECRET:
        return False
    expected = hmac.new(WEBHOOK_SECRET.encode(), body, hashlib.sha256).hexdigest()
    if not hmac.compare_digest(expected, signature or ""):
        return False
    if event.get("event") in ("payment.captured", "order.paid"):
        pay = event["payload"]["payment"]["entity"]
        return _grant(pay["order_id"], pay["id"])
    return True


def claim_upi(user_id: int, order_id: str, utr: str) -> str:
    """The buyer of an old UPI order says they paid. Returns "" on success, or the reason it was refused."""
    utr = utr.strip().upper()
    if not UTR_RX.match(utr):
        return "Enter the 12-digit UPI reference number (UTR) from your payment app"
    db = conn()
    if db.execute("SELECT 1 FROM payments WHERE payment_id=? AND order_id!=?", (utr, order_id)).fetchone():
        return "That UPI reference was already used for another order"
    row = db.execute("UPDATE payments SET status='claimed', payment_id=? WHERE order_id=? AND user_id=? "
                     "AND order_id LIKE 'upi_%' AND status IN ('created','claimed') RETURNING plan, amount",
                     (utr, order_id, user_id)).fetchone()
    if not row:
        return "This order can't be updated. Start a new payment."
    track("upi_claim", user_id=user_id, amount=row["amount"], utm=row["plan"])
    return ""


def start_early(user_id: int, order_id: str) -> float:
    """Switch Pro on for PROVISIONAL_DAYS right after a UPI claim; approve() adds the rest of the plan and reject()
    takes the early days back. Returns the new Pro end, or 0."""
    db = conn()
    if PROVISIONAL_DAYS <= 0 or db.execute(
            "SELECT 1 FROM payments WHERE user_id=? AND order_id LIKE 'upi_%' AND (status='rejected' OR "
            "(status='claimed' AND COALESCE(provisional, 0) > 0))", (user_id,)).fetchone():
        return 0
    if db.execute("SELECT COUNT(*) FROM payments WHERE status='claimed' AND COALESCE(provisional, 0) > 0"
                  ).fetchone()[0] >= PROVISIONAL_OPEN_MAX:
        return 0
    secs, now = PROVISIONAL_DAYS * 86400, time.time()
    db.execute("BEGIN IMMEDIATE")
    try:
        if not db.execute("UPDATE payments SET provisional=? WHERE order_id=? AND user_id=? AND status='claimed' "
                          "AND COALESCE(provisional, 0) = 0 RETURNING id", (secs, order_id, user_id)).fetchone():
            db.execute("COMMIT")
            return 0
        until = db.execute("UPDATE users SET pro_until=(CASE WHEN pro_until > ? THEN pro_until ELSE ? END) + ? WHERE id=? "
                           "RETURNING pro_until", (now, now, secs, user_id)).fetchone()["pro_until"]
        db.execute("COMMIT")
    except Exception:
        db.execute("ROLLBACK")
        raise
    track("upi_early", user_id=user_id, utm=order_id)
    return until


def approve(order_id: str) -> bool:
    row = conn().execute("SELECT payment_id FROM payments WHERE order_id=? AND status IN ('claimed','rejected')",
                         (order_id,)).fetchone()
    return bool(row) and _grant(order_id, row["payment_id"] or "manual")


def reject(order_id: str) -> bool:
    """No such payment: the claim is refused, and Pro days started early on it are taken back."""
    db = conn()
    row = db.execute("SELECT user_id, COALESCE(provisional, 0) AS early FROM payments WHERE order_id=? AND status='claimed'",
                     (order_id,)).fetchone()
    if not row:
        return False
    db.execute("UPDATE payments SET status='rejected', provisional=0 WHERE order_id=? AND status='claimed'", (order_id,))
    if row["early"]:
        now = time.time()
        db.execute("UPDATE users SET pro_until=CASE WHEN pro_until - ? > ? THEN pro_until - ? ELSE ? END WHERE id=?",
                   (row["early"], now, row["early"], now, row["user_id"]))
    return True


def mark_delivered(order_id: str) -> bool:
    return bool(conn().execute("UPDATE payments SET delivered=? WHERE order_id=? AND status='paid' RETURNING id",
                               (time.time(), order_id)).fetchone())


def grant_manual(user_id: int, days: int, note: str = "", resumes: int | None = None) -> None:
    """Free days for groups, goodwill or support, with about one AI resume a day (50 at most) unless told how many.
    Logged as a 0 payment so it shows on the dashboard."""
    resumes = min(days, 50) if resumes is None else resumes
    db = conn()
    now = time.time()
    aimeter.grant(user_id, resumes, _had_pass(db, user_id, now))
    until = db.execute(f"UPDATE users SET pro_until=(CASE WHEN pro_until > ? THEN pro_until ELSE ? END) + ?, {_ADD_RESUMES} "
                       "WHERE id=? RETURNING pro_until",
                       (now, now, days * 86400, now, resumes, resumes, user_id)).fetchone()["pro_until"]
    db.execute("INSERT INTO payments(user_id, order_id, plan, amount, status, created, notes, paid_at, valid_until) "
               "VALUES(?,?,?,?,?,?,?,?,?)",
               (user_id, f"gift_{user_id}_{int(now * 1000)}", f"gift_{days}d", 0, "gift", now, note[:300], now, until))
