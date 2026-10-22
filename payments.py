"""Razorpay payments: create order -> Checkout.js on the client -> verify signature -> upgrade.

Env vars:
    RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET   from the Razorpay dashboard (test keys start rzp_test_)
    RAZORPAY_WEBHOOK_SECRET                optional, for the /api/billing/webhook backup path
    DEMO_PAYMENTS=1                        local dev only: fake checkout when no keys are set
"""
import hashlib
import hmac
import os
import time

import requests

from db import conn, track

PLANS = {
    "pro_week":    {"name": "Sprint · 7 days",           "amount": 9900,   "days": 7},
    "pro_season":  {"name": "Placement season · 90 days", "amount": 29900,  "days": 90},
    "pro_year":    {"name": "Pro · 1 year",              "amount": 99900,  "days": 365},
    # Retired plans: kept so orders created before the switch can still be fulfilled by the webhook.
    "pro_month":   {"name": "Pro · Monthly",   "amount": 19900, "days": 30, "retired": True},
    "pro_quarter": {"name": "Pro · 3 Months",  "amount": 49900, "days": 90, "retired": True},
}
PUBLIC_PLANS = {k: v for k, v in PLANS.items() if not v.get("retired")}

KEY_ID = os.environ.get("RAZORPAY_KEY_ID", "")
KEY_SECRET = os.environ.get("RAZORPAY_KEY_SECRET", "")
WEBHOOK_SECRET = os.environ.get("RAZORPAY_WEBHOOK_SECRET", "")
DEMO = not (KEY_ID and KEY_SECRET) and os.environ.get("DEMO_PAYMENTS") == "1"


def mode() -> str:
    return "razorpay" if KEY_ID and KEY_SECRET else "demo" if DEMO else "disabled"


def create_order(user_id: int, plan: str) -> dict:
    p = PLANS[plan]
    if mode() == "razorpay":
        r = requests.post("https://api.razorpay.com/v1/orders", auth=(KEY_ID, KEY_SECRET), timeout=20, json={
            "amount": p["amount"], "currency": "INR", "receipt": f"u{user_id}-{int(time.time())}",
            "notes": {"user_id": str(user_id), "plan": plan},
        })
        r.raise_for_status()
        order_id = r.json()["id"]
    elif mode() == "demo":
        order_id = f"demo_{user_id}_{int(time.time() * 1000)}"
    else:
        raise RuntimeError("Payments are not configured")
    conn().execute("INSERT INTO payments(user_id, order_id, plan, amount, status, created) VALUES(?,?,?,?,?,?)",
                   (user_id, order_id, plan, p["amount"], "created", time.time()))
    return {"order_id": order_id, "amount": p["amount"], "currency": "INR", "key_id": KEY_ID,
            "plan_name": p["name"], "mode": mode()}


def _sig_ok(order_id: str, payment_id: str, signature: str) -> bool:
    if mode() == "demo":
        return order_id.startswith("demo_")
    expected = hmac.new(KEY_SECRET.encode(), f"{order_id}|{payment_id}".encode(), hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected, signature or "")


def _grant(order_id: str, payment_id: str) -> bool:
    """Mark the order paid and extend Pro. Idempotent: a second call for the same order is a no-op."""
    db = conn()
    db.execute("BEGIN IMMEDIATE")
    try:
        # Claiming the order and extending in single statements keeps concurrent verify + webhook calls safe.
        row = db.execute("UPDATE payments SET status='paid', payment_id=? WHERE order_id=? AND status!='paid' "
                         "RETURNING user_id, plan, amount", (payment_id, order_id)).fetchone()
        if not row:
            exists = db.execute("SELECT 1 FROM payments WHERE order_id=?", (order_id,)).fetchone()
            db.execute("COMMIT")
            return bool(exists)
        now, days = time.time(), PLANS[row["plan"]]["days"]
        db.execute("UPDATE users SET pro_until=(CASE WHEN pro_until > ? THEN pro_until ELSE ? END) + ? WHERE id=?",
                   (now, now, days * 86400, row["user_id"]))
        db.execute("COMMIT")
        track("purchase", user_id=row["user_id"], amount=row["amount"], utm=row["plan"])
        return True
    except Exception:
        db.execute("ROLLBACK")
        raise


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
