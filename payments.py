"""Payments: Razorpay when its keys are set, otherwise direct UPI to your own UPI ID.

Razorpay: create order -> Checkout.js on the client -> verify signature -> upgrade.
UPI:      create order -> buyer pays the QR / upi:// link -> enters the UTR -> an admin approves it.

Env vars:
    RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET   from the Razorpay dashboard (test keys start rzp_test_)
    RAZORPAY_WEBHOOK_SECRET                optional, for the /api/billing/webhook backup path
    RAZORPAY_TEST_KEY_ID/_SECRET           test keys used only for RAZORPAY_TEST_EMAILS (e.g. Razorpay's
    RAZORPAY_TEST_EMAILS                   website reviewer), so they see a working checkout before go-live
    UPI_ID, UPI_NAME                       direct UPI while Razorpay isn't live (e.g. yourname@okaxis)
    RESUME_FIX_MAX_OPEN                    Resume Fix orders you can have in progress at once (default 10)
    DEMO_PAYMENTS=1                        local dev only: fake checkout when nothing else is set
"""
import hashlib
import hmac
import os
import re
import time
from urllib.parse import quote, urlencode

import requests

from db import conn, track

# Priced for students who aren't earning yet. Orders keep the amount they were made at, so changing a price here
# never touches an order already started.
PLANS = {
    "pro_week":    {"name": "Sprint · 7 days",           "amount": 4900,   "days": 7},
    "pro_season":  {"name": "Placement season · 90 days", "amount": 14900,  "days": 90},
    "pro_year":    {"name": "Pro · 1 year",              "amount": 39900,  "days": 365},
    # Done-for-you: we rewrite the resume by hand and email it. Comes with 30 days of Pro.
    "resume_fix":  {"name": "Resume Fix · done for you",  "amount": 14900,  "days": 30, "service": True},
    # Retired plans: kept so orders created before the switch can still be fulfilled by the webhook.
    "pro_month":   {"name": "Pro · Monthly",   "amount": 19900, "days": 30, "retired": True},
    "pro_quarter": {"name": "Pro · 3 Months",  "amount": 49900, "days": 90, "retired": True},
}
PUBLIC_PLANS = {k: v for k, v in PLANS.items() if not v.get("retired")}

KEY_ID = os.environ.get("RAZORPAY_KEY_ID", "")
KEY_SECRET = os.environ.get("RAZORPAY_KEY_SECRET", "")
# On the live site, test keys as the main keys would let anyone get Pro with a test card. Ignore them there.
if os.environ.get("VERCEL") and KEY_ID.startswith("rzp_test_"):
    print("RAZORPAY_KEY_ID is a test key; ignoring it in production. Use RAZORPAY_TEST_* for reviewers.")
    KEY_ID = KEY_SECRET = ""
TEST_KEY_ID = os.environ.get("RAZORPAY_TEST_KEY_ID", "")
TEST_KEY_SECRET = os.environ.get("RAZORPAY_TEST_KEY_SECRET", "")
TEST_EMAILS = {e.strip().lower() for e in os.environ.get("RAZORPAY_TEST_EMAILS", "").split(",") if e.strip()}
WEBHOOK_SECRET = os.environ.get("RAZORPAY_WEBHOOK_SECRET", "")
UPI_ID = os.environ.get("UPI_ID", "").strip()
UPI_NAME = os.environ.get("UPI_NAME", "OfferOrbit").strip()
DEMO = not (KEY_ID and KEY_SECRET) and os.environ.get("DEMO_PAYMENTS") == "1"
SERVICE_PLANS = {k for k, v in PLANS.items() if v.get("service")}
RESUME_FIX_MAX_OPEN = int(os.environ.get("RESUME_FIX_MAX_OPEN", "10"))
UTR_RX = re.compile(r"^[A-Za-z0-9]{10,30}$")
# A UPI buyer gets Pro the moment they send their payment reference, for this many days, and the rest of the plan
# when an admin matches it with the bank statement. Waiting hours on a ₹49 payment loses the sale.
PROVISIONAL_DAYS = float(os.environ.get("UPI_PROVISIONAL_DAYS", "2"))
PROVISIONAL_OPEN_MAX = int(os.environ.get("UPI_PROVISIONAL_OPEN_MAX", "25"))  # unconfirmed early starts at once
# Invites: someone who signs up through a friend's link and buys their first plan gets REFERRAL_DAYS more Pro, and so
# does the friend, for up to REFERRAL_MAX buyers each. Only real payments count, so fake accounts earn nothing.
REFERRAL_DAYS = float(os.environ.get("REFERRAL_DAYS", "7"))
REFERRAL_MAX = int(os.environ.get("REFERRAL_MAX", "10"))


def _creds(email: str | None = None) -> tuple[str, str] | None:
    """Razorpay (key id, secret) for this buyer: the live keys, or test keys for listed reviewer accounts."""
    if KEY_ID and KEY_SECRET:
        return KEY_ID, KEY_SECRET
    if email and email.lower() in TEST_EMAILS and TEST_KEY_ID and TEST_KEY_SECRET:
        return TEST_KEY_ID, TEST_KEY_SECRET
    return None


def _secret_for(key_id: str) -> str:
    return {k: v for k, v in ((KEY_ID, KEY_SECRET), (TEST_KEY_ID, TEST_KEY_SECRET)) if k and v}.get(key_id, "")


def mode(email: str | None = None) -> str:
    if _creds(email):
        return "razorpay"
    return "upi" if UPI_ID else "demo" if DEMO else "disabled"


def open_services() -> int:
    """Resume Fix orders paid (or awaiting UPI approval) but not delivered yet."""
    marks = ",".join("?" * len(SERVICE_PLANS))
    return conn().execute(f"SELECT COUNT(*) FROM payments WHERE plan IN ({marks}) AND status IN ('paid','claimed') "
                          "AND COALESCE(delivered, 0) = 0", tuple(SERVICE_PLANS)).fetchone()[0]


def upi_link(amount: int, ref: str) -> str:
    q = urlencode({"pa": UPI_ID, "pn": UPI_NAME, "am": f"{amount / 100:.2f}", "cu": "INR", "tn": f"OfferOrbit {ref}"},
                  safe="@", quote_via=quote)  # some UPI apps don't decode %40 in the payee address
    return f"upi://pay?{q}"


# ----------------------------------------------------------------------------- coupons
COUPON_RX = re.compile(r"^[A-Z0-9-]{3,24}$")


def coupon_check(code: str, plan: str | None = None) -> tuple[dict | None, str]:
    """(coupon, "") if it can be used (for this plan, when given), else (None, why not)."""
    code = (code or "").strip().upper()
    if not COUPON_RX.match(code):
        return None, "That code doesn't look right"
    db = conn()
    c = db.execute("SELECT * FROM coupons WHERE code=?", (code,)).fetchone()
    if not c:
        return None, "That code doesn't exist"
    if c["expires"] and c["expires"] < time.time():
        return None, "That code has expired"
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
    """Price after a percentage off, rounded to whole rupees (UPI amounts look odd with paise)."""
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


def create_order(user_id: int, plan: str, notes: str = "", coupon: dict | None = None, email: str = "") -> dict:
    p = PLANS[plan]
    amount = discounted(p["amount"], coupon["pct"]) if coupon else p["amount"]
    if amount <= 0:  # a 100% code: nothing to pay, so grant straight away
        order_id = f"free_{user_id}_{int(time.time() * 1000)}"
        conn().execute("INSERT INTO payments(user_id, order_id, plan, amount, status, created, notes, coupon, gateway) "
                       "VALUES(?,?,?,?,?,?,?,?,?)", (user_id, order_id, plan, 0, "created", time.time(), notes,
                                                     coupon["code"], "free"))
        _grant(order_id, "coupon")
        return {"order_id": order_id, "amount": 0, "currency": "INR", "plan_name": p["name"], "mode": "free"}
    m, creds = mode(email), _creds(email)
    if m == "razorpay":
        r = requests.post("https://api.razorpay.com/v1/orders", auth=creds, timeout=20, json={
            "amount": amount, "currency": "INR", "receipt": f"u{user_id}-{int(time.time())}",
            "notes": {"user_id": str(user_id), "plan": plan},
        })
        r.raise_for_status()
        order_id = r.json()["id"]
    elif m == "upi":
        order_id = f"upi_{user_id}_{int(time.time() * 1000)}"
    elif m == "demo":
        order_id = f"demo_{user_id}_{int(time.time() * 1000)}"
    else:
        raise RuntimeError("Payments are not configured")
    # gateway: the Razorpay key id the order was made with (so verify uses the matching secret), or upi/demo.
    gateway = creds[0] if m == "razorpay" else m
    pid = conn().execute("INSERT INTO payments(user_id, order_id, plan, amount, status, created, notes, coupon, gateway) "
                         "VALUES(?,?,?,?,?,?,?,?,?) RETURNING id",
                         (user_id, order_id, plan, amount, "created", time.time(), notes,
                          coupon["code"] if coupon else None, gateway)).fetchone()[0]
    out = {"order_id": order_id, "amount": amount, "currency": "INR", "key_id": creds[0] if creds else "",
           "plan_name": p["name"], "mode": m, "test": gateway.startswith("rzp_test_")}
    if m == "upi":
        ref = f"OO{pid}"  # goes in the UPI note so the payment is easy to find in your bank app
        # The UPI ID is only inside the QR / app link (the payer's app needs it); the page never prints it.
        out |= {"upi_link": upi_link(amount, ref), "ref": ref}
    return out


def _sig_ok(order_id: str, payment_id: str, signature: str) -> bool:
    row = conn().execute("SELECT gateway FROM payments WHERE order_id=?", (order_id,)).fetchone()
    gateway = (row["gateway"] if row else "") or (KEY_ID if order_id.startswith("order_") else "")
    if gateway == "demo":
        return mode() == "demo" and order_id.startswith("demo_")
    secret = _secret_for(gateway)
    if not secret:  # an empty secret would make the signature forgeable
        return False
    expected = hmac.new(secret.encode(), f"{order_id}|{payment_id}".encode(), hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected, signature or "")


def _grant(order_id: str, payment_id: str) -> bool:
    """Mark the order paid and extend Pro. Idempotent: a second call for the same order is a no-op."""
    db = conn()
    db.execute("BEGIN IMMEDIATE")
    try:
        # Claiming the order and extending in single statements keeps concurrent verify + webhook calls safe.
        # Test-key payments (reviewer checkout) unlock Pro but are kept out of revenue as 'test_paid'.
        row = db.execute("UPDATE payments SET payment_id=?, status=CASE WHEN COALESCE(gateway, '') LIKE 'rzp_test_%' "
                         "THEN 'test_paid' ELSE 'paid' END WHERE order_id=? AND status NOT IN ('paid','test_paid') "
                         "RETURNING user_id, plan, amount, status, COALESCE(provisional, 0) AS early",
                         (payment_id, order_id)).fetchone()
        if not row:
            exists = db.execute("SELECT 1 FROM payments WHERE order_id=?", (order_id,)).fetchone()
            db.execute("COMMIT")
            return bool(exists)
        now, days = time.time(), PLANS[row["plan"]]["days"]
        add = days * 86400 - row["early"]  # the early start on a UPI claim is part of the plan, not extra
        until = db.execute("UPDATE users SET pro_until=(CASE WHEN pro_until > ? THEN pro_until ELSE ? END) + ? WHERE id=? "
                           "RETURNING pro_until", (now, now, add, row["user_id"])).fetchone()["pro_until"]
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
    db.execute("UPDATE users SET pro_until=pro_until + ? WHERE id=?", (secs, buyer))  # the grant just put it past now
    rewarded = db.execute("UPDATE users SET pro_until=(CASE WHEN pro_until > ? THEN pro_until ELSE ? END) + ?, "
                          "ref_paid=COALESCE(ref_paid, 0) + 1 WHERE id=? AND COALESCE(ref_paid, 0) < ? RETURNING id",
                          (now, now, secs, r["referred_by"], REFERRAL_MAX)).fetchone()
    return {"inviter": r["referred_by"], "rewarded": bool(rewarded)}


def verify(user_id: int, order_id: str, payment_id: str, signature: str) -> bool:
    row = conn().execute("SELECT user_id FROM payments WHERE order_id=?", (order_id,)).fetchone()
    if not row or row["user_id"] != user_id or not _sig_ok(order_id, payment_id, signature):
        return False
    return _grant(order_id, payment_id)


def webhook(body: bytes, signature: str, event: dict) -> bool:
    """Backup path in case the user closes the tab before /verify runs."""
    if not WEBHOOK_SECRET:
        return False
    expected = hmac.new(WEBHOOK_SECRET.encode(), body, hashlib.sha256).hexdigest()
    if not hmac.compare_digest(expected, signature or ""):
        return False
    if event.get("event") in ("payment.captured", "order.paid"):
        pay = event["payload"]["payment"]["entity"]
        return _grant(pay["order_id"], pay["id"])
    return True


# ----------------------------------------------------------------------------- direct UPI
def claim_upi(user_id: int, order_id: str, utr: str) -> str:
    """The buyer says they paid. Returns "" on success, or the reason it was refused."""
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
    takes the early days back. Not after an earlier claim of theirs was rejected, not while another of their early
    starts is unconfirmed, and not past PROVISIONAL_OPEN_MAX open ones in all. Returns the new Pro end, or 0."""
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


def grant_manual(user_id: int, days: int, note: str = "") -> None:
    """Free months for college groups, cash sales, goodwill. Logged as a ₹0 payment so it shows on the dashboard."""
    db = conn()
    now = time.time()
    until = db.execute("UPDATE users SET pro_until=(CASE WHEN pro_until > ? THEN pro_until ELSE ? END) + ? WHERE id=? "
                       "RETURNING pro_until", (now, now, days * 86400, user_id)).fetchone()["pro_until"]
    db.execute("INSERT INTO payments(user_id, order_id, plan, amount, status, created, notes, paid_at, valid_until) "
               "VALUES(?,?,?,?,?,?,?,?,?)",
               (user_id, f"gift_{user_id}_{int(now * 1000)}", f"gift_{days}d", 0, "gift", now, note[:300], now, until))
