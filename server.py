"""Offerava web app: accounts, resume upload/builder, instant job matching, Razorpay billing.

Run locally:   uvicorn server:app --reload
Env vars:      see .env.example
"""
import base64
import hashlib
import html
import mimetypes
import os
from contextlib import asynccontextmanager
from pathlib import Path

# Load .env (local dev) before modules that read env vars at import time.
_env = Path(__file__).parent / ".env"
if _env.exists():
    for _line in _env.read_text(encoding="utf-8").splitlines():
        if "=" in _line and not _line.lstrip().startswith("#"):
            _k, _v = _line.split("=", 1)
            os.environ.setdefault(_k.strip(), _v.strip())

import json
import re
import secrets
import threading
import time
from collections import defaultdict
from urllib.parse import quote

import requests

from fastapi import Depends, FastAPI, File, HTTPException, Query, Request, Response, UploadFile
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, PlainTextResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

import ai
import alerts
import ats
import aimeter
import capexempt
import companies
import everify
import h1b
import emailer
import employers
import fulfil
import growth
import jobstore
import lifecycle
import livesearch
import payments
import resumeai
import roles
from db import DatabaseDown, conn, ist_day, track
from scorer import fits_experience, rank
from skills import extract_skills
from sources import log

HERE = Path(__file__).parent
CFG = json.loads((HERE / "config.json").read_text(encoding="utf-8"))
FREE_ATS_PER_DAY = int(os.environ.get("FREE_ATS_PER_DAY", "3"))
PRO_TAILORS_PER_DAY = int(os.environ.get("PRO_TAILORS_PER_DAY", "25"))  # cost guard
FREE_MATCHES = int(os.environ.get("FREE_MATCHES", "10"))  # free plan: full details for the top N fitting jobs
# Everything the AI does is part of a pass: free accounts and visitors never reach a model. How much of it a pass gets,
# and what stops it, is in aimeter.py (payments.PLANS has the resumes in each pass).
GOOGLE_CLIENT_ID = os.environ.get("GOOGLE_CLIENT_ID", "")
GOOGLE_CLIENT_SECRET = os.environ.get("GOOGLE_CLIENT_SECRET", "")
TRACK_STATUSES = ("saved", "applied", "interview", "offer", "rejected")
REFRESH_HOURS = float(os.environ.get("REFRESH_HOURS", "6"))
ENABLE_LINKEDIN = os.environ.get("ENABLE_LINKEDIN", "0") == "1"
SECURE_COOKIES = os.environ.get("SECURE_COOKIES", "0") == "1"
ADMIN_TOKEN = os.environ.get("ADMIN_TOKEN", "")
ADMIN_EMAILS = {e.strip().lower() for e in os.environ.get("ADMIN_EMAILS", "").split(",") if e.strip()}
SESSION_DAYS = 30
MAX_UPLOAD = 4 * 1024 * 1024  # Vercel rejects request bodies over 4.5 MB
ON_VERCEL = bool(os.environ.get("VERCEL"))
CRON_SECRET = os.environ.get("CRON_SECRET", "")



# ----------------------------------------------------------------------------- background scraper
def _scheduler() -> None:
    while True:
        try:
            due = time.time() - jobstore.last_refresh() > REFRESH_HOURS * 3600
            if due or not jobstore.pool():
                jobstore.refresh(CFG, linkedin=ENABLE_LINKEDIN)
        except Exception as e:  # keep the loop alive no matter what a source does
            log(f"refresh failed: {e!r}")
        try:
            growth.maybe_send_daily()
        except Exception as e:
            log(f"telegram digest failed: {e!r}")
        try:
            alerts.send_due(CFG)
        except Exception as e:
            log(f"job alerts failed: {e!r}")
        try:
            lifecycle.send_due()
        except Exception as e:
            log(f"lifecycle emails failed: {e!r}")
        time.sleep(300)


@asynccontextmanager
async def lifespan(_app):
    try:
        conn()
    except DatabaseDown as e:  # pages that don't need it still serve; the rest answer 503 until it's back
        log(f"database unreachable at startup: {e}")
    # Serverless instances freeze between requests, so on Vercel the refresh runs from Vercel Cron.
    if os.environ.get("DISABLE_SCHEDULER") != "1" and not ON_VERCEL:
        threading.Thread(target=_scheduler, daemon=True).start()
    yield


app = FastAPI(title="Offerava", docs_url=None, redoc_url=None, lifespan=lifespan)
DB_DOWN_MSG = ("Offerava can't reach its database right now, so searching, accounts and saved jobs are paused. "
               "Nothing you saved is lost. Please try again a little later.")


@app.exception_handler(DatabaseDown)
async def _database_down(request: Request, exc: DatabaseDown):
    log(f"database down ({request.url.path}): {exc}")
    headers = {"Retry-After": "300", "Cache-Control": "no-store"}
    if request.url.path.startswith("/api/"):
        return JSONResponse({"detail": DB_DOWN_MSG}, status_code=503, headers=headers)
    return HTMLResponse(f"<!doctype html><html lang=en><meta charset=utf-8><meta name=viewport content='width=device-width,initial-scale=1'>"
                        f"<title>Offerava is back shortly</title><link rel=stylesheet href='/static/base.css'>"
                        f"<body style='background:var(--rose)'><main class=wrap style='padding:16vh 0'>"
                        f"<h1 class=display style='font-size:clamp(40px,7vw,96px)'>Back shortly</h1>"
                        f"<p style='max-width:52ch;margin:24px 0 32px;font-size:18px'>{html.escape(DB_DOWN_MSG)}</p>"
                        f"<a class='btn primary lg' href='/'>Go to the home page</a></main></html>",
                        status_code=503, headers=headers)
mimetypes.add_type("font/woff2", ".woff2")  # the LaTeX preview's Computer Modern fonts; not in every mimetypes table
app.mount("/static", StaticFiles(directory=HERE / "static"), name="static")


# ----------------------------------------------------------------------------- auth helpers
def _hash_pw(pw: str, salt: bytes | None = None) -> str:
    salt = salt or secrets.token_bytes(16)
    h = hashlib.scrypt(pw.encode(), salt=salt, n=2**14, r=8, p=1, dklen=32)
    return f"scrypt${salt.hex()}${h.hex()}"


def _check_pw(pw: str, stored: str) -> bool:
    try:
        _, salt, _h = stored.split("$")
    except ValueError:
        return False
    return secrets.compare_digest(_hash_pw(pw, bytes.fromhex(salt)), stored)


def _tok_hash(t: str) -> str:
    return hashlib.sha256(t.encode()).hexdigest()


def _start_session(resp: Response, user_id: int) -> None:
    token = secrets.token_urlsafe(32)
    conn().execute("INSERT INTO sessions(token, user_id, expires) VALUES(?,?,?)",
                   (_tok_hash(token), user_id, time.time() + SESSION_DAYS * 86400))
    resp.set_cookie("sid", token, max_age=SESSION_DAYS * 86400, httponly=True, samesite="lax",
                    secure=SECURE_COOKIES, path="/")


def current_user(request: Request):
    token = request.cookies.get("sid")
    if not token:
        raise HTTPException(401, "Please log in")
    row = conn().execute(
        "SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token=? AND s.expires > ?",
        (_tok_hash(token), time.time())).fetchone()
    if not row:
        raise HTTPException(401, "Session expired, please log in again")
    return row


def is_pro(user) -> bool:
    return (user["pro_until"] or 0) > time.time()


def _need_pass(what: str) -> HTTPException:
    """402: the page answers it with the passes and their prices."""
    return HTTPException(402, f"{what} come with a pass. Passes are paid once and never renew.")


def is_admin(user) -> bool:
    return user["email"].lower() in ADMIN_EMAILS


def _visitor(request: Request) -> str:
    return re.sub(r"[^A-Za-z0-9_-]", "", request.headers.get("X-Visitor", ""))[:64]


_attempts: dict[str, list[float]] = defaultdict(list)


def _rate_limit(key: str, limit: int = 10, window: int = 600) -> None:
    now = time.time()
    hits = [t for t in _attempts[key] if now - t < window]
    if len(hits) >= limit:
        raise HTTPException(429, "Too many attempts, try again in a few minutes")
    hits.append(now)
    _attempts[key] = hits


# ----------------------------------------------------------------------------- auth routes
class SignupIn(BaseModel):
    email: str = Field(max_length=200)
    password: str = Field(min_length=8, max_length=200)
    name: str = Field(default="", max_length=100)


class LoginIn(BaseModel):
    email: str = Field(max_length=200)
    password: str = Field(max_length=200)


EMAIL_RX = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


def _new_token(user_id: int, kind: str, hours: float) -> str:
    t = secrets.token_urlsafe(32)
    db = conn()
    db.execute("DELETE FROM tokens WHERE user_id=? AND kind=?", (user_id, kind))
    db.execute("INSERT INTO tokens(token, user_id, kind, expires) VALUES(?,?,?,?)",
               (_tok_hash(t), user_id, kind, time.time() + hours * 3600))
    return t


def _use_token(t: str, kind: str) -> int:
    """Consume a one-time token, returning its user id. Raises 400 if it's wrong or expired."""
    row = conn().execute("DELETE FROM tokens WHERE token=? AND kind=? RETURNING user_id, expires",
                         (_tok_hash(t or ""), kind)).fetchone()
    if not row or row["expires"] < time.time():
        raise HTTPException(400, "This link has expired or was already used. Request a new one.")
    return row["user_id"]


def _send_verify(user_id: int, email: str) -> bool:
    if not emailer.enabled():
        return False
    t = _new_token(user_id, "verify", 72)
    return emailer.send(email, "Confirm your email for Offerava",
                        "<p>Confirm your email so we can send you job alerts and let you reset your password.</p>"
                        + emailer.button(f"{growth.SITE_URL}/verify?t={t}", "Confirm my email")
                        + "<p style='color:#6b7080'>The link works for 3 days.</p>")


@app.post("/api/signup")
def signup(body: SignupIn, request: Request, response: Response):
    _rate_limit(f"signup:{request.client.host if request.client else ''}")
    email = body.email.strip().lower()
    if not EMAIL_RX.match(email):
        raise HTTPException(400, "Enter a valid email")
    try:
        uid = conn().execute("INSERT INTO users(email, name, pw_hash, created) VALUES(?,?,?,?) RETURNING id",
                             (email, body.name.strip(), _hash_pw(body.password), time.time())).fetchone()[0]
    except Exception:
        raise HTTPException(409, "An account with this email already exists")
    _start_session(response, uid)
    _merge_guest(request, response, uid)
    track("signup", visitor=_visitor(request), user_id=uid)
    _apply_invite(request, uid)
    _send_verify(uid, email)
    return {"ok": True}


@app.post("/api/login")
def login(body: LoginIn, request: Request, response: Response):
    email = body.email.strip().lower()
    _rate_limit(f"login:{email}")
    row = conn().execute("SELECT * FROM users WHERE email=?", (email,)).fetchone()
    if not row or not _check_pw(body.password, row["pw_hash"]):
        raise HTTPException(401, "Wrong email or password")
    _start_session(response, row["id"])
    _merge_guest(request, response, row["id"])
    return {"ok": True}


REF_RX = re.compile(r"[a-z2-9]{6}")


def _apply_invite(request: Request, user_id: int) -> None:
    """Signed up after opening a friend's /r/<code> link: remember who invited them. Both get days once they buy."""
    code = request.cookies.get("oo_ref", "")
    if not REF_RX.fullmatch(code):
        return
    row = conn().execute("SELECT id FROM users WHERE ref_code=? AND id<>?", (code, user_id)).fetchone()
    if row:
        conn().execute("UPDATE users SET referred_by=? WHERE id=? AND referred_by IS NULL", (row["id"], user_id))
        track("invite_signup", user_id=user_id, utm=code)


def _ref_code(user_id: int) -> str:
    """The user's invite code, made on first use: 6 characters without look-alikes (no 0/o, 1/l/i)."""
    db = conn()
    for _ in range(5):
        row = db.execute("SELECT ref_code FROM users WHERE id=?", (user_id,)).fetchone()
        if row["ref_code"]:
            return row["ref_code"]
        code = "".join(secrets.choice("abcdefghjkmnpqrstuvwxyz23456789") for _ in range(6))
        if not db.execute("SELECT 1 FROM users WHERE ref_code=?", (code,)).fetchone():
            db.execute("UPDATE users SET ref_code=? WHERE id=? AND ref_code IS NULL", (code, user_id))
    return db.execute("SELECT ref_code FROM users WHERE id=?", (user_id,)).fetchone()["ref_code"] or ""


def _first_name(name: str | None) -> str:
    parts = (name or "").split()
    return parts[0][:30] if parts else ""


def _invite_bonus(user) -> dict | None:
    """For someone who signed up through an invite and hasn't bought yet: who invited them, and the days waiting."""
    if not user["referred_by"] or payments.REFERRAL_DAYS <= 0:
        return None
    db = conn()
    if db.execute("SELECT 1 FROM payments WHERE user_id=? AND status='paid' AND amount > 0", (user["id"],)).fetchone():
        return None
    row = db.execute("SELECT name FROM users WHERE id=?", (user["referred_by"],)).fetchone()
    return {"name": _first_name(row["name"] if row else ""), "days": payments.REFERRAL_DAYS}


@app.get("/r/{code}")
def invite_link(code: str):
    """A friend's invite link: keep the code for signup (30 days), then open the home page."""
    code = code.strip().lower()
    ok = REF_RX.fullmatch(code) and conn().execute("SELECT 1 FROM users WHERE ref_code=?", (code,)).fetchone()
    resp = RedirectResponse("/?utm_source=invite" if ok else "/", status_code=302)
    if ok:  # readable by the page, which shows who invited them; it's only a code, nothing secret
        resp.set_cookie("oo_ref", code, max_age=30 * 86400, samesite="lax", secure=SECURE_COOKIES, path="/")
    return resp


@app.get("/api/invite/{code}")
def invite_info(code: str, request: Request):
    """Who sent this invite, for the note a visitor sees. First name only."""
    _rate_limit(f"invite:{request.client.host if request.client else ''}", limit=30)
    code = code.lower()
    row = conn().execute("SELECT name FROM users WHERE ref_code=?", (code,)).fetchone() if REF_RX.fullmatch(code) else None
    if not row:
        raise HTTPException(404, "No such invite")
    return {"name": _first_name(row["name"]), "days": payments.REFERRAL_DAYS}


@app.get("/api/referral")
def referral(user=Depends(current_user)):
    """The account's invite code and how it's doing, for the invite panel."""
    joined = conn().execute("SELECT COUNT(*) FROM users WHERE referred_by=?", (user["id"],)).fetchone()[0]
    return {"code": _ref_code(user["id"]), "joined": joined, "paid": user["ref_paid"] or 0,
            "days": payments.REFERRAL_DAYS, "max": payments.REFERRAL_MAX}


def _google_redirect_uri() -> str:
    return f"{growth.SITE_URL}/api/auth/google/callback"


def _safe_next(n: str) -> str:
    """Where to land after signing in: only a page of this app (a path on this site, or an old /#/ address), never
    another site: a second slash (//evil.example) would leave it."""
    return n if re.fullmatch(r"/(?![/\\])[A-Za-z0-9/_?=&%.:+#-]{0,300}", n or "") else ""


@app.get("/api/auth/google")
def google_start(next: str = Query("", max_length=320)):
    """Step 1 of "Continue with Google": send the browser to Google's consent screen."""
    if not GOOGLE_CLIENT_ID:
        raise HTTPException(404, "Google sign-in isn't set up")
    from urllib.parse import urlencode
    state = secrets.token_urlsafe(24)
    q = urlencode({"client_id": GOOGLE_CLIENT_ID, "redirect_uri": _google_redirect_uri(), "response_type": "code",
                   "scope": "openid email profile", "state": state, "prompt": "select_account"})
    resp = RedirectResponse(f"https://accounts.google.com/o/oauth2/v2/auth?{q}", status_code=302)
    resp.set_cookie("g_state", state, max_age=600, httponly=True, samesite="lax", secure=SECURE_COOKIES, path="/")
    if _safe_next(next):
        resp.set_cookie("g_next", _safe_next(next), max_age=600, httponly=True, samesite="lax", secure=SECURE_COOKIES, path="/")
    return resp


@app.get("/api/auth/google/callback")
def google_callback(request: Request, code: str = "", state: str = "", error: str = ""):
    """Step 2: Google sends the browser back with a code; swap it for the verified identity and sign in."""
    fail = RedirectResponse("/login?error=google", status_code=302)
    if error or not code or not GOOGLE_CLIENT_ID or not secrets.compare_digest(request.cookies.get("g_state", ""), state or "-"):
        return fail
    try:
        import requests as rq
        tok = rq.post("https://oauth2.googleapis.com/token", timeout=15, data={
            "code": code, "client_id": GOOGLE_CLIENT_ID, "client_secret": GOOGLE_CLIENT_SECRET,
            "redirect_uri": _google_redirect_uri(), "grant_type": "authorization_code"}).json()
        # Google checks the signature for us here; we check it was issued to this app, for a verified email.
        info = rq.get("https://oauth2.googleapis.com/tokeninfo", params={"id_token": tok["id_token"]}, timeout=15).json()
    except Exception as e:
        log(f"google sign-in failed: {e!r}")
        return fail
    if (info.get("aud") != GOOGLE_CLIENT_ID or info.get("iss") not in ("accounts.google.com", "https://accounts.google.com")
            or str(info.get("email_verified")).lower() != "true" or not info.get("email")):
        return fail
    email, sub = info["email"].strip().lower(), info["sub"]
    db = conn()
    row = db.execute("SELECT id FROM users WHERE google_sub=? OR email=? ORDER BY google_sub IS NULL LIMIT 1",
                     (sub, email)).fetchone()
    new = row is None
    if new:  # no password: "google$" can never match a scrypt hash, so password login stays closed until they set one
        uid = db.execute("INSERT INTO users(email, name, pw_hash, created, verified, google_sub) VALUES(?,?,?,?,?,?) "
                         "RETURNING id", (email, info.get("name", "")[:100], "google$", time.time(), 1, sub)).fetchone()[0]
        track("signup", user_id=uid, visitor=_visitor(request), utm="google")
        _apply_invite(request, uid)
    else:
        uid = row["id"]
        db.execute("UPDATE users SET google_sub=?, verified=1 WHERE id=?", (sub, uid))
    resp = RedirectResponse(_safe_next(request.cookies.get("g_next", "")) or "/my-jobs", status_code=302)
    resp.delete_cookie("g_state", path="/")
    resp.delete_cookie("g_next", path="/")
    _start_session(resp, uid)
    _merge_guest(request, resp, uid)
    return resp


# Answers that are the same for every visitor: the CDN keeps them for 10 minutes and serves the old copy while it
# fetches a new one, so these rarely reach the function at all.
SHARED_CACHE = {"Cache-Control": "public, max-age=0, s-maxage=600, stale-while-revalidate=86400"}


@app.get("/api/config")
def api_config(response: Response):
    response.headers.update(SHARED_CACHE)
    return public_config()


def public_config() -> dict:
    """What the logged-out UI needs to know: sign-in options, where jobs come from, the choices on the search form."""
    try:
        companies, down = len({j.company for j in jobstore.pool_all() if j.source not in livesearch.LIVE_SOURCES}), False
    except DatabaseDown:  # the home page still draws; the count is left out
        companies, down = 0, True
    return {"google": bool(GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET), "sources": livesearch.enabled_sources(),
            "companies": companies, "db_down": down,
            "cities": list(livesearch.CITIES),
            "experience": livesearch.EXPERIENCE, "writer": resumeai.ai_enabled(), "h1b_fy": h1b.LATEST_FY, "support": SUPPORT_EMAIL,
            "limits": {"ai_per_day": aimeter.PER_DAY, "referral_days": payments.REFERRAL_DAYS,
                       "referral_resumes": payments.REFERRAL_RESUMES}}


@app.post("/api/logout")
def logout(request: Request, response: Response):
    if t := request.cookies.get("sid"):
        conn().execute("DELETE FROM sessions WHERE token=?", (_tok_hash(t),))
    response.delete_cookie("sid", path="/")
    return {"ok": True}


class ForgotIn(BaseModel):
    email: str = Field(max_length=200)


@app.post("/api/password/forgot")
def forgot(body: ForgotIn, request: Request):
    """Answers the same way whether or not the account exists, so it can't be used to probe emails."""
    email = body.email.strip().lower()
    _rate_limit(f"forgot:{request.client.host if request.client else ''}", limit=5)
    _rate_limit(f"forgot:{email}", limit=3, window=3600)
    if not emailer.enabled():
        raise HTTPException(503, "Password reset by email isn't switched on yet. Write to us from the Contact page.")
    row = conn().execute("SELECT id FROM users WHERE email=?", (email,)).fetchone()
    if row:
        t = _new_token(row["id"], "reset", 1)
        emailer.send(email, "Reset your Offerava password",
                     "<p>Someone (hopefully you) asked to reset your password.</p>"
                     + emailer.button(f"{growth.SITE_URL}/reset?t={t}", "Choose a new password")
                     + "<p style='color:#6b7080'>The link works for 1 hour. If you didn't ask, ignore this email.</p>")
    return {"ok": True}


class ResetIn(BaseModel):
    token: str = Field(max_length=200)
    password: str = Field(min_length=8, max_length=200)


@app.post("/api/password/reset")
def reset_password(body: ResetIn, response: Response):
    uid = _use_token(body.token, "reset")
    db = conn()
    # The link came from their inbox, so the email is confirmed too. Old sessions end everywhere.
    db.execute("UPDATE users SET pw_hash=?, verified=1 WHERE id=?", (_hash_pw(body.password), uid))
    db.execute("DELETE FROM sessions WHERE user_id=?", (uid,))
    _start_session(response, uid)
    return {"ok": True}


class ChangePwIn(BaseModel):
    current: str = Field(max_length=200)
    password: str = Field(min_length=8, max_length=200)


@app.post("/api/password/change")
def change_password(body: ChangePwIn, request: Request, user=Depends(current_user)):
    _rate_limit(f"pwchange:{user['id']}", limit=5)
    if not _check_pw(body.current, user["pw_hash"]):
        raise HTTPException(400, "Your current password is wrong")
    db = conn()
    db.execute("UPDATE users SET pw_hash=? WHERE id=?", (_hash_pw(body.password), user["id"]))
    # Log out every other device; keep this one.
    db.execute("DELETE FROM sessions WHERE user_id=? AND token!=?",
               (user["id"], _tok_hash(request.cookies.get("sid", ""))))
    return {"ok": True}


class TokenIn(BaseModel):
    token: str = Field(max_length=200)


@app.post("/api/verify")
def verify_email(body: TokenIn):
    conn().execute("UPDATE users SET verified=1 WHERE id=?", (_use_token(body.token, "verify"),))
    return {"ok": True}


@app.post("/api/verify/send")
def resend_verify(user=Depends(current_user)):
    _rate_limit(f"verify:{user['id']}", limit=3, window=3600)
    if user["verified"]:
        return {"ok": True, "already": True}
    if not _send_verify(user["id"], user["email"]):
        raise HTTPException(503, "Email isn't switched on yet")
    return {"ok": True}


def _usage(user_id: int) -> dict:
    db, day = conn(), time.time() - 86400

    def n(kind: str, since: float = 0) -> int:
        return db.execute("SELECT COUNT(*) FROM events WHERE user_id=? AND kind=? AND ts>=?",
                          (user_id, kind, since)).fetchone()[0]
    return {"ats_today": n("ats_check", day), "tailor_today": n("tailor", day), "tailor_total": n("tailor")}


@app.get("/api/me")
def me(request: Request):
    """The signed-in account, or null. Not a 401: every logged-out visit asks, and a 401 is a console error each time."""
    try:
        user = current_user(request)
    except HTTPException:
        return None
    r = conn().execute("SELECT filename, skills, updated FROM resumes WHERE user_id=?", (user["id"],)).fetchone()
    return {
        "email": user["email"], "name": user["name"], "yoe": user["yoe"],
        "pro": is_pro(user), "pro_until": user["pro_until"],
        "resume": {"filename": r["filename"], "skills": json.loads(r["skills"] or "[]"),
                   "updated": r["updated"]} if r and r["skills"] else None,
        "admin": is_admin(user), "grad_year": user["grad_year"], "verified": bool(user["verified"]),
        "alerts": user["alerts"] is None or bool(user["alerts"]),
        "prefs": json.loads(user["prefs"] or "{}"),
        "limits": {"ats_per_day": FREE_ATS_PER_DAY, "pro_tailors_per_day": PRO_TAILORS_PER_DAY},
        "usage": _usage(user["id"]), "ai": _ai_usage(user),
        "features": {"email": emailer.enabled(), "ai": ai.enabled()},
        "orders": _my_orders(user["id"]),
        "payments": _my_payments(user["id"]),
        "invite": _invite_bonus(user), "ref_paid": user["ref_paid"] or 0,
    }


def _my_payments(user_id: int) -> list[dict]:
    """Confirmed payments and gifts, newest first: the billing page's history and receipts."""
    rows = conn().execute(
        "SELECT order_id, payment_id, plan, amount, status, created, paid_at, valid_until, gateway FROM payments "
        "WHERE user_id=? AND status IN ('paid','test_paid','gift') ORDER BY COALESCE(paid_at, created) DESC LIMIT 20",
        (user_id,))
    out = []
    for r in rows:
        plan = payments.PLANS.get(r["plan"])
        days = plan["days"] if plan else int(re.sub(r"\D", "", r["plan"] or "") or 0)
        gw = r["gateway"] or ""
        out.append({"ref": r["order_id"], "plan": r["plan"], "amount": r["amount"], "status": r["status"],
                    "currency": payments.currency(r["plan"]),
                    "plan_name": plan["name"] if plan else f"Pro · {days} days (gift)", "days": days,
                    "paid_at": r["paid_at"] or r["created"], "valid_until": r["valid_until"],
                    "method": "UPI" if gw == "upi" or r["order_id"].startswith("upi_") else "Code" if gw == "free"
                              else "Gift" if r["status"] == "gift" else "Card, through Dodo Payments" if gw.startswith("dodo")
                              else "Demo" if gw == "demo" else "Razorpay",
                    "utr": r["payment_id"] if gw == "upi" or r["order_id"].startswith("upi_") else ""})
    return out


def _my_orders(user_id: int) -> list[dict]:
    """UPI payments waiting for approval and Resume Fix orders, so the user can see where they stand."""
    marks = ",".join("?" * len(payments.SERVICE_PLANS))
    rows = conn().execute(
        "SELECT order_id, plan, amount, status, created, delivered, kit IS NOT NULL AS has_kit, "
        "COALESCE(provisional, 0) > 0 AS early FROM payments "
        "WHERE user_id=? AND created>? "
        f"AND (status IN ('claimed','rejected') OR (plan IN ({marks}) AND status='paid')) ORDER BY created DESC LIMIT 5",
        (user_id, time.time() - 60 * 86400, *payments.SERVICE_PLANS))
    return [{**dict(r), "has_kit": bool(r["has_kit"]) and bool(r["delivered"]), "early": bool(r["early"]),
             "plan_name": payments.PLANS.get(r["plan"], {}).get("name", r["plan"]), "currency": payments.currency(r["plan"]),
             "service": r["plan"] in payments.SERVICE_PLANS} for r in rows]


class SettingsIn(BaseModel):
    yoe: float = Field(ge=0, le=40)
    name: str = Field(default="", max_length=100)
    grad_year: int | None = Field(default=None, ge=2015, le=2035)
    alerts: bool = True
    prefs: dict = Field(default_factory=dict)


@app.patch("/api/settings")
def settings(body: SettingsIn, user=Depends(current_user)):
    cities = body.prefs.get("cities", [])
    prefs = {**json.loads(user["prefs"] or "{}"),
             "cities": [str(c)[:40] for c in cities][:10] if isinstance(cities, list) else [],
             "remote": bool(body.prefs.get("remote", True))}
    if "roles" in body.prefs:
        prefs["roles"] = roles.clean(body.prefs["roles"])
    conn().execute("UPDATE users SET yoe=?, name=?, grad_year=?, alerts=?, prefs=? WHERE id=?",
                   (body.yoe, body.name.strip(), body.grad_year, int(body.alerts), json.dumps(prefs), user["id"]))
    return {"ok": True}


# ----------------------------------------------------------------------------- resume
BUILDER_FILES = ("LaTeX resume (Offerava)", "Resume Fix", "LaTeX resume (Offerava)", "LaTeX resume (OfferOrbit)")  # made in the builder, not uploaded (the last two: saved before the renames)


def _save_resume(user_id: int, filename: str, text: str, builder: str | None = None, parsed: str | None = None) -> list[str]:
    skills = sorted(extract_skills(text))
    db = conn()
    db.execute("""INSERT INTO resumes(user_id, filename, text, skills, builder, updated, parsed) VALUES(?,?,?,?,?,?,?)
                  ON CONFLICT(user_id) DO UPDATE SET filename=excluded.filename, text=excluded.text,
                  skills=excluded.skills, updated=excluded.updated, parsed=excluded.parsed,
                  builder=COALESCE(excluded.builder, resumes.builder)""",
               (user_id, filename, text, json.dumps(skills), builder, time.time(), parsed))
    return skills


async def _read_upload(file: UploadFile) -> str:
    """The text of an uploaded PDF, DOCX or TXT resume, or a 4xx that says what's wrong."""
    data = await file.read(MAX_UPLOAD + 1)
    if len(data) > MAX_UPLOAD:
        raise HTTPException(413, "File too large (max 4 MB)")
    name = (file.filename or "resume").lower()
    try:
        # The readers write each link's real address in where the file shows a label ("LinkedIn", "GitHub").
        if name.endswith(".pdf"):
            text = resumeai.pdf_text(data)
        elif name.endswith(".docx"):
            text = resumeai.docx_text(data)
        elif name.endswith(".txt"):
            text = data.decode("utf-8", errors="ignore")
        else:
            raise HTTPException(400, "Upload a PDF, DOCX or TXT file")
    except HTTPException:
        raise
    except Exception:
        raise HTTPException(400, "Couldn't read that file. Try exporting it as PDF again.")
    if len(text.strip()) < 50:
        raise HTTPException(400, "That file has almost no text (scanned image?). Upload a text-based PDF.")
    return text


@app.post("/api/resume")
async def upload_resume(file: UploadFile = File(...), user=Depends(current_user)):
    text = await _read_upload(file)
    skills = _save_resume(user["id"], file.filename or "resume", text)
    track("resume_upload", user_id=user["id"])
    return {"skills": skills}


class BuilderIn(BaseModel):
    data: dict
    use_for_matching: bool = True
    text: str = Field(default="", max_length=60_000)  # the typeset resume's text, as the browser rendered it


def _builder_text(d: dict) -> str:
    """Flatten builder JSON into plain text for skill extraction."""
    out = []

    def walk(x):
        if isinstance(x, dict):
            for k, v in x.items():
                if k != "tex":  # LaTeX source: its macros would read as skills; the rendered text is sent instead
                    walk(v)
        elif isinstance(x, list):
            for v in x:
                walk(v)
        elif isinstance(x, str):
            out.append(x)
    walk(d)
    return "\n".join(out)


@app.get("/api/builder")
def get_builder(user=Depends(current_user)):
    """The resume in the builder. Until one is saved there, the resume they uploaded, read into the builder's
    sections, so nobody retypes a resume we already have."""
    r = conn().execute("SELECT builder FROM resumes WHERE user_id=?", (user["id"],)).fetchone()
    if r and r["builder"]:
        return {"data": json.loads(r["builder"])}
    res = Actor("user", user).resume()
    if not res or not (res.get("text") or "").strip():
        return {"data": None}
    parsed = (res.get("parsed") or {}).get("resume")
    return {"data": parsed or resumeai.to_builder(resumeai.rule_read(res["text"])), "imported": res["filename"]}


class KeywordsIn(BaseModel):
    text: str = Field(max_length=30000)


@app.post("/api/keywords")
def keywords(body: KeywordsIn, request: Request, user=Depends(current_user)):
    """The skills a pasted job description asks for, for the builder's "match a job" panel."""
    _rate_limit(f"kw:{user['id']}", limit=30, window=600)
    return {"skills": sorted(extract_skills(body.text))}


@app.put("/api/builder")
def put_builder(body: BuilderIn, user=Depends(current_user)):
    raw = json.dumps(body.data)
    if len(raw) > 200_000:
        raise HTTPException(413, "Resume is too large")
    if body.use_for_matching:
        text = body.text.strip() if len(body.text.strip()) >= 50 else _builder_text(body.data)
        skills = _save_resume(user["id"], "LaTeX resume (Offerava)", text, raw)
        track("resume_built", user_id=user["id"])
    else:
        conn().execute("""INSERT INTO resumes(user_id, builder, updated) VALUES(?,?,?)
                          ON CONFLICT(user_id) DO UPDATE SET builder=excluded.builder""",
                       (user["id"], raw, time.time()))
        skills = None
    return {"ok": True, "skills": skills}


# ----------------------------------------------------------------------------- the search flow: visitors and accounts
# Anyone can upload a resume, say what they want and see scored jobs without an account: a "gid" cookie keeps their
# resume and search in the guests table. Signing up or in moves all of it onto the account (_merge_guest).
GUEST_DAYS = 30


def _guest(request: Request, response: Response | None = None, create: bool = False):
    t = request.cookies.get("gid", "")
    if t:
        row = conn().execute("SELECT * FROM guests WHERE token=?", (_tok_hash(t),)).fetchone()
        if row:
            return row
    if not create or response is None:
        return None
    t = secrets.token_urlsafe(32)
    now = time.time()
    conn().execute("INSERT INTO guests(token, created, updated, prefs) VALUES(?,?,?,?)", (_tok_hash(t), now, now, "{}"))
    response.set_cookie("gid", t, max_age=GUEST_DAYS * 86400, httponly=True, samesite="lax", secure=SECURE_COOKIES, path="/")
    return conn().execute("SELECT * FROM guests WHERE token=?", (_tok_hash(t),)).fetchone()


def _merge_guest(request: Request, response: Response, uid: int) -> None:
    """A visitor who just signed up or in: their uploaded resume and search become the account's."""
    g = _guest(request)
    if not g:
        return
    db = conn()
    if g["text"]:
        r = db.execute("SELECT updated, text FROM resumes WHERE user_id=?", (uid,)).fetchone()
        if not r or not (r["text"] or "").strip() or (r["updated"] or 0) < (g["updated"] or 0):
            _save_resume(uid, g["filename"] or "resume", g["text"], parsed=g["parsed"])
    gp = json.loads(g["prefs"] or "{}")
    if gp.get("titles"):
        u = db.execute("SELECT prefs FROM users WHERE id=?", (uid,)).fetchone()
        prefs = {**json.loads(u["prefs"] or "{}"), **{k: gp[k] for k in ("titles", "cities", "work", "search") if k in gp}}
        db.execute("UPDATE users SET prefs=?, yoe=? WHERE id=?", (json.dumps(prefs), gp.get("yoe", 0), uid))
    db.execute("DELETE FROM guests WHERE token=?", (g["token"],))
    response.delete_cookie("gid", path="/")


class Actor:
    """Whoever is using the search flow: an account (kind "user") or a visitor (kind "guest")."""

    def __init__(self, kind: str, row):
        self.kind, self.row = kind, row

    @property
    def user(self):
        return self.row if self.kind == "user" else None

    def prefs_raw(self) -> dict:
        return json.loads(self.row["prefs"] or "{}")

    def prefs(self) -> dict | None:
        p = self.prefs_raw()
        if not p.get("titles"):
            return None
        return livesearch.clean_prefs({**p, "yoe": self.row["yoe"] if self.kind == "user" else p.get("yoe", 0)})

    def save_prefs(self, p: dict, search_key: str | None = None) -> None:
        raw = {**self.prefs_raw(), "titles": p["titles"], "cities": p["cities"], "work": p["work"]}
        if search_key is not None:
            raw["search"] = search_key
        if self.kind == "user":
            conn().execute("UPDATE users SET prefs=?, yoe=? WHERE id=?", (json.dumps(raw), p["yoe"], self.row["id"]))
        else:
            raw["yoe"] = p["yoe"]
            conn().execute("UPDATE guests SET prefs=?, updated=? WHERE token=?", (json.dumps(raw), time.time(), self.row["token"]))

    def resume(self) -> dict | None:
        """{"filename", "text", "skills", "parsed", "builder", "updated"} or None."""
        if self.kind == "user":
            r = conn().execute("SELECT filename, text, skills, parsed, builder, updated FROM resumes WHERE user_id=?",
                               (self.row["id"],)).fetchone()
        else:
            r = self.row if self.row["text"] else None
        if not r or not (r["text"] or "").strip():
            return None
        return {"filename": r["filename"] or "resume", "text": r["text"], "skills": set(json.loads(r["skills"] or "[]")),
                "parsed": json.loads(r["parsed"]) if r["parsed"] else None,
                "builder": json.loads(r["builder"]) if self.kind == "user" and r["builder"] else None,
                "updated": r["updated"]}


def _actor(request: Request, response: Response | None = None, create: bool = False) -> Actor | None:
    u = _maybe_user(request)
    if u:
        return Actor("user", u)
    g = _guest(request, response, create)
    return Actor("guest", g) if g else None


def _ist_day_start(now: float | None = None) -> float:
    """Midnight US Eastern today, when the day's AI resumes reset. (The name is from the India version.)"""
    from datetime import datetime, timedelta, timezone
    now = time.time() if now is None else now
    try:
        from zoneinfo import ZoneInfo
        tz = ZoneInfo("America/New_York")
    except Exception:  # no tz database (Windows without tzdata): Eastern standard time
        tz = timezone(timedelta(hours=-5))
    return datetime.fromtimestamp(now, tz).replace(hour=0, minute=0, second=0, microsecond=0).timestamp()


def _ai_usage(user) -> dict:
    """The AI resumes this person can have written now. `credits` are left in the pass, `left` is how many of them today
    (US Eastern) still allows. Without a pass, none."""
    out = {"signed_in": bool(user), "pro": bool(user) and is_pro(user), "used": 0, "limit": aimeter.PER_DAY, "left": 0,
           "credits": 0, "resets_at": _ist_day_start() + 86400}
    if out["pro"]:
        used, credits = aimeter.used_today(user["id"]), aimeter.credits(user["id"])
        out.update(used=used, credits=credits, left=max(0, min(aimeter.PER_DAY - used, credits)))
    return out


def _understood(res: dict | None) -> dict | None:
    if not res:
        return None
    p = res["parsed"] or {}
    if not p.get("titles"):
        p = {**p, "titles": resumeai.suggest_titles((res.get("builder") or {}), res["skills"])}
    return {"filename": res["filename"], "skills": sorted(res["skills"]), "titles": p.get("titles") or [],
            "yoe": p.get("yoe"), "note": p.get("note", ""), "cities": p.get("cities") or [], "ai": bool(p.get("ai")),
            "name": ((p.get("resume") or res.get("builder") or {}).get("basics") or {}).get("name", ""),
            "name_editable": bool(p.get("resume")), "updated": res["updated"]}


@app.get("/api/profile")
def profile(request: Request):
    """Where this visitor or account is in the flow: resume, what we understood, search preferences, AI resumes left."""
    a = _actor(request)
    res = a.resume() if a else None
    p = a.prefs() if a else None
    key = a.prefs_raw().get("search") if a else None
    s = conn().execute("SELECT created, sources FROM searches WHERE key=?", (key,)).fetchone() if key else None
    return {"signed_in": bool(a and a.user), "resume": _understood(res), "prefs": p,
            "search": {"key": key, "created": s["created"], "sources": json.loads(s["sources"] or "{}")} if s else None,
            "ai": _ai_usage(a.user if a else None)}


def _store_reading(a: Actor, filename: str, text: str, u: dict) -> dict:
    parsed = json.dumps(u)
    if a.kind == "user":
        _save_resume(a.row["id"], filename, text, parsed=parsed)
    else:
        conn().execute("UPDATE guests SET filename=?, text=?, skills=?, parsed=?, updated=? WHERE token=?",
                       (filename[:200], text, json.dumps(u["skills"]), parsed, time.time(), a.row["token"]))
    return _understood({"filename": filename, "text": text, "skills": set(u["skills"]), "parsed": u, "updated": time.time()})


@app.post("/api/profile/resume")
async def profile_resume(request: Request, response: Response, file: UploadFile = File(...)):
    """Step one for everyone: upload a resume; we read it and suggest titles, experience and cities. The rule-based
    reading comes back at once. With a pass, the page then sends the same file to /api/profile/resume/read, and the AI's
    closer reading (tens of seconds on a busy model) replaces it when it's ready."""
    _rate_limit(f"upload:{request.client.host if request.client else ''}", limit=12, window=600)
    text = await _read_upload(file)
    a = _actor(request, response, create=True)
    if a.kind == "user":
        track("resume_upload", user_id=a.row["id"], visitor=_visitor(request))
    else:
        track("resume_upload", visitor=_visitor(request), utm="guest")
    return {"resume": _store_reading(a, file.filename or "resume", text, resumeai.understand(text, ai=False)),
            "ai_pending": resumeai.ai_enabled() and bool(a.user) and is_pro(a.user)}


@app.post("/api/profile/resume/read")
async def profile_resume_read(request: Request, file: UploadFile = File(...)):
    """The AI's reading of the resume just uploaded. It replaces the quick reading only if that resume is still the
    one on file, and keeps a name the visitor corrected by hand meanwhile."""
    _rate_limit(f"read:{request.client.host if request.client else ''}", limit=12, window=600)
    a = _actor(request)
    res = a.resume() if a else None
    text = await _read_upload(file)
    if not res or res["text"] != text:
        raise HTTPException(409, "A different resume is on file now")
    if not a.user or not is_pro(a.user) or not resumeai.ai_enabled() or not aimeter.may_read(a.user["id"]):
        return {"resume": _understood(res)}  # no pass, or enough uploads read today: the quick reading stands
    pdf = None
    if (file.filename or "").lower().endswith(".pdf"):  # the AI reads the file itself, which extraction mangles
        await file.seek(0)
        pdf = await file.read(MAX_UPLOAD + 1)
    with aimeter.on_behalf(a.user["id"]):
        u = resumeai.understand(text, pdf)
    if not u.get("ai"):
        return {"resume": _understood(res)}  # the model was unavailable: the quick reading stands
    old = res["parsed"] or {}
    if old.get("name_set") and old.get("resume"):
        u["resume"].setdefault("basics", {})["name"] = old["resume"].get("basics", {}).get("name", "")
        u["name_set"] = True
    if a.resume()["text"] != text:  # replaced while the model was reading
        raise HTTPException(409, "A different resume is on file now")
    text = u.pop("text", None) or text  # the AI's clean reading, when it has one, is the resume's text from here on
    return {"resume": _store_reading(a, file.filename or "resume", text, u)}


class NameIn(BaseModel):
    name: str = Field(min_length=1, max_length=100)


@app.patch("/api/profile/name")
def profile_name(body: NameIn, request: Request):
    """Correct the name we read from the resume (PDFs set in small caps often come out split: "GAR V SHRIV ASTA V A").
    AI resumes copy the name from here."""
    a = _actor(request)
    res = a.resume() if a else None
    if not res or not res["parsed"] or not res["parsed"].get("resume"):
        raise HTTPException(400, "Upload your resume first")
    p = res["parsed"]
    p["resume"].setdefault("basics", {})["name"] = body.name.strip()
    p["name_set"] = True  # a closer reading arriving later keeps this name
    if a.kind == "user":
        conn().execute("UPDATE resumes SET parsed=? WHERE user_id=?", (json.dumps(p), a.row["id"]))
    else:
        conn().execute("UPDATE guests SET parsed=? WHERE token=?", (json.dumps(p), a.row["token"]))
    return {"ok": True}


class PrefsIn(BaseModel):
    titles: list[str] = Field(max_length=livesearch.MAX_TITLES)
    yoe: float = Field(ge=0, le=40)
    cities: list[str] = Field(default_factory=list, max_length=12)
    work: list[str] = Field(default_factory=list, max_length=3)


@app.put("/api/profile/prefs")
def profile_prefs(body: PrefsIn, request: Request, response: Response):
    p = livesearch.clean_prefs(body.model_dump())
    if not p["titles"]:
        raise HTTPException(400, "Add at least one job title")
    a = _actor(request, response, create=True)
    a.save_prefs(p)
    return {"prefs": p}


class SearchIn(BaseModel):
    fresh: bool = False   # search again even if this search ran in the last few hours


@app.post("/api/search")
def run_search(body: SearchIn, request: Request, response: Response):
    """Search the job sites and the company-board pool for this person's preferences, then score every result."""
    a = _actor(request, response)
    if not a or not a.resume():
        raise HTTPException(400, "Upload your resume first")
    p = a.prefs()
    if not p:
        raise HTTPException(400, "Choose the job titles you want first")
    key = livesearch.prefs_key(p)
    db = conn()
    row = db.execute("SELECT created FROM searches WHERE key=?", (key,)).fetchone()
    if body.fresh or not row or time.time() - row["created"] > livesearch.SEARCH_TTL:
        _rate_limit(f"search:{request.client.host if request.client else ''}", limit=15, window=600)
        jobs, status = livesearch.search(p, budget=22.0 if ON_VERCEL else 26.0)
        jobstore.save_live(jobs)
        db.execute("""INSERT INTO searches(key, prefs, created, sources, jobs) VALUES(?,?,?,?,?)
                      ON CONFLICT(key) DO UPDATE SET prefs=excluded.prefs, created=excluded.created,
                      sources=excluded.sources, jobs=excluded.jobs""",
                   (key, json.dumps(p), time.time(), json.dumps(status), json.dumps([livesearch.pack(j) for j in jobs])))
    a.save_prefs(p, search_key=key)
    track("search", user_id=a.user["id"] if a.user else None, visitor=_visitor(request), path=",".join(p["titles"])[:200])
    return _results(a, key, p)


@app.get("/api/results")
def results(request: Request):
    a = _actor(request)
    if not a or not a.resume():
        return {"need": "resume"}
    p = a.prefs()
    if not p:
        return {"need": "prefs"}
    key = a.prefs_raw().get("search")
    if not key or key != livesearch.prefs_key(p):
        return {"need": "search"}
    return _results(a, key, p)


CHECK_TOP = int(os.environ.get("CHECK_OPEN_TOP", "30"))


MAX_ROWS = 2000   # how many matches My jobs is sent: all of them, short of a search for "Engineer"


def _to_check(rows: list[dict]) -> list[str]:
    """Which of these rows, in ranked order, are worth asking their boards about: the top of the list, and the top of
    what fits the person's experience. That's what people open and apply to first."""
    top = rows[:CHECK_TOP] + [r for r in rows if r.get("exp_ok")][:CHECK_TOP // 2]
    return list(dict.fromkeys(r["key"] for r in top))


class ClosedIn(BaseModel):
    keys: list[str] = Field(max_length=60)


@app.post("/api/results/closed")
def results_closed(body: ClosedIn, request: Request):
    """Which of these postings their boards say have closed. My jobs asks once it's on screen: the boards take seconds to
    answer, and the list used to wait for them behind an empty page."""
    _rate_limit(f"closed:{request.client.host if request.client else ''}", limit=60, window=600)
    keys = list(dict.fromkeys(k[:300] for k in body.keys))
    known = {k for k in keys if jobstore.is_closed(k)}
    jobs = [j for k in keys if k not in known and (j := jobstore.peek(k) or jobstore.get(k))]
    return {"closed": sorted(known | jobstore.check_open(jobs))}


def _results(a: Actor, key: str, p: dict) -> dict:
    row = conn().execute("SELECT created, sources, jobs FROM searches WHERE key=?", (key,)).fetchone()
    if not row:
        return {"need": "search"}
    t0 = time.perf_counter()
    found: dict[str, object] = {}
    saved = [j for j in map(livesearch.unpack, json.loads(row["jobs"] or "[]")) if livesearch.region_ok(j)]
    for j in saved + livesearch.from_pool(jobstore.pool_all(), p):
        if jobstore.is_closed(j.key):
            continue
        k = livesearch.dedupe_key(j)
        found[k] = livesearch._better(found[k], j) if k in found else j
    res = a.resume()
    text, skills, yoe = res["text"], res["skills"], p["yoe"]
    tracked = {}
    if a.user:
        tracked = {r["job_key"]: r["status"] for r in conn().execute(
            "SELECT job_key, status FROM tracker WHERE user_id=?", (a.user["id"],))}
    out = []
    for j in found.values():
        s = resumeai.score(text, skills, yoe, j)
        pot = resumeai.potential(text, skills, yoe, j, s)
        out.append({"key": j.key, "title": j.title, "company": j.company, "location": j.location, "url": j.url,
                    "domain": _domain_of(j.company, j.url),
                    "posted": (j.posted or "")[:10], "source": livesearch.source_label(j),
                    # boards that give no date (IBM): when our scrape first saw it, shown as "found", never "posted"
                    "seen": "" if j.posted or not j.extra.get("first_seen")
                    else time.strftime("%Y-%m-%d", time.gmtime(j.extra["first_seen"])),
                    "work": j.extra.get("workplace") or livesearch.workplace(j), "salary": j.extra.get("salary", ""), "sponsor": j.extra.get("sponsor", ""),
                    "h1b": h1b.for_job(j), "everify": everify.for_job(j),
                    "cap_exempt": capexempt.for_job(j), "min_years": j.extra.get("min_years"), "level": j.extra.get("level", ""),
                    "exp_ok": livesearch.exp_ok(j, yoe), "partial": bool(j.extra.get("partial")),
                    "related": livesearch.title_match(j.title, p["titles"]) == "related", "type": livesearch.job_type(j),
                    "score": s["score"], "parts": s["parts"], "matched": s["matched"], "missing": s["missing"],
                    "potential": pot["score"], "potential_parts": pot["parts"], "can_add": pot["can_add"],
                    "cities": livesearch.city_of(j.location), "status": tracked.get(j.key, "")})
    out.sort(key=lambda r: r["posted"] or "", reverse=True)
    out.sort(key=lambda r: -r["score"])
    sources: dict[str, int] = defaultdict(int)
    for r in out:
        sources[r["source"]] += 1
    return {"prefs": p, "key": key, "created": row["created"], "status": json.loads(row["sources"] or "{}"),
            "jobs": out[:MAX_ROWS], "total": len(out), "check": _to_check(out), "fits": sum(1 for r in out if r["exp_ok"]),
            "by_source": dict(sorted(sources.items(), key=lambda kv: -kv[1])),
            "resume": {"filename": res["filename"], "skills": len(skills)}, "ai": _ai_usage(a.user),
            "ms": round((time.perf_counter() - t0) * 1000)}


# ----------------------------------------------------------------------------- AI resume for one job
class AiResumeIn(BaseModel):
    job_key: str = Field(max_length=300)
    jd: str = Field(default="", max_length=30000)   # the full posting, pasted, when the job site only lists skills


def _base_resume(user_id: int, res: dict) -> dict:
    """The resume to tailor, in the builder's shape: the builder's own fields when the current resume was made there
    (and not hand-edited as LaTeX), otherwise the uploaded file as we read it. A resume uploaded before the pass was
    bought was read by rules only, so the AI reads it here, once, before writing from it."""
    b = res.get("builder") or {}
    if res["filename"] in BUILDER_FILES and b and not b.get("tex"):
        return {k: b.get(k) for k in ("basics", "summary", "experience", "projects", "education", "skills", "extras") if k in b}
    if res["parsed"] and res["parsed"].get("resume"):
        if res["parsed"].get("ai"):
            return res["parsed"]["resume"]
        # Read by rules: read it again (the AI, or the rules as they are today). Keep a name they corrected by hand.
        u, old = resumeai.understand(res["text"]), res["parsed"]
        base, name = u["resume"], (old["resume"].get("basics") or {}).get("name")
        if name and (old.get("name_set") or not u["ai"]):
            base.setdefault("basics", {})["name"] = name
        if u["ai"]:
            u.pop("text", None)  # the scores they've seen came from the text on file, so that stays
            conn().execute("UPDATE resumes SET parsed=? WHERE user_id=?",
                           (json.dumps({**u, "name_set": bool(old.get("name_set"))}), user_id))
        return base
    u = resumeai.understand(res["text"])  # resumes uploaded before this was built, or LaTeX edited by hand
    conn().execute("UPDATE resumes SET parsed=? WHERE user_id=?", (json.dumps(u), user_id))
    return u["resume"]


def _with_description(j):
    """A live-search job whose description wasn't fetched during the search: fetch it now and keep it."""
    if livesearch.fill_now(j):
        jobstore.save_live([j])
    return j


def _job_for(key: str, jd: str):
    """The job, with a pasted description standing in for a short one from the job site."""
    j = jobstore.get(key)
    if not j:
        raise HTTPException(404, "This job has closed or was removed from its board")
    j = _with_description(j)
    if len(jd.strip()) >= 200 and len(jd.strip()) > len(j.description or ""):
        from sources import Job
        j = Job(source=j.source, id=j.id, title=j.title, company=j.company, location=j.location, url=j.url,
                description=jd.strip(), posted=j.posted, seniority=j.seniority,
                extra={k: v for k, v in j.extra.items() if k not in ("skills", "level", "batches")})
        livesearch.finish(j)
    return j


def _ai_row(rid: int, user) -> dict:
    r = conn().execute("SELECT * FROM ai_resumes WHERE id=? AND user_id=?", (rid, user["id"])).fetchone()
    if not r:
        raise HTTPException(404, "That resume isn't in your account")
    return dict(r)


def _ai_view(r: dict, user) -> dict:
    d, x = json.loads(r["data"] or "{}"), json.loads(r["extra"] or "{}")
    return {"id": r["id"], "job_key": r["job_key"], "title": r["title"], "company": r["company"], "created": r["created"],
            "stage": r["stage"], "of": len(resumeai.PASSES) if x.get("ai") else 1, "status": r["status"],
            "stages": [label for _, label in resumeai.PASSES] if x.get("ai") else ["Tailored without the AI writer"],
            "resume": d.get("resume"), "base": d.get("base"), "changes": x.get("changes", []), "to_fill_in": x.get("to_fill_in", []),
            "flags": x.get("flags", []), "referral": x.get("referral", ""), "email": x.get("email", ""),
            "score_before": r["score_before"], "score_after": r["score_after"], "potential": x.get("potential"),
            "parts_before": x.get("parts_before"), "parts_after": x.get("parts_after"), "ai": bool(x.get("ai")),
            "error": x.get("error", ""), "url": x.get("url", ""), "location": x.get("location", ""),
            "used_jd": bool(x.get("used_jd")), "fit": x.get("fit", ""), "fit_passes": x.get("fit_passes", 0),
            "usage": _ai_usage(user)}


def _finish_scores(doc: dict, job, yoe: float) -> tuple[int, dict]:
    text = resumeai.to_text(resumeai.from_builder(doc))
    s = resumeai.score(text, extract_skills(text), yoe, job)
    return s["score"], s["parts"]


@app.post("/api/ai-resume")
def ai_resume_start(body: AiResumeIn, request: Request, user=Depends(current_user)):
    """Start an AI resume for one job. Writes the first draft now; the client then asks for each polishing pass."""
    use = _ai_usage(user)
    if not use["pro"]:
        raise _need_pass("AI resumes")
    no_credits = HTTPException(402, "You’ve used every AI resume in your pass. Another pass adds more, and its days.")
    day_full = HTTPException(429, f"That’s your {aimeter.PER_DAY} AI resumes for today. More at midnight Eastern time.")
    if use["credits"] <= 0:
        raise no_credits
    if use["left"] <= 0:
        raise day_full
    _rate_limit(f"ai:{user['id']}", limit=6, window=120)
    res = Actor("user", user).resume()
    if not res:
        raise HTTPException(400, "Add your resume first")
    j = _job_for(body.job_key, body.jd)
    if jobstore.check_open([j], budget=6.0):  # before any AI work: a resume for a closed posting is wasted
        raise HTTPException(410, f"{j.company} has closed this posting on its job board since we last read it, so we "
                                 "didn't write a resume for it, and none was taken from your pass. "
                                 "Pick another match.")
    ref = secrets.token_hex(8)  # what this resume's AI work is counted under
    slot = None
    if resumeai.ai_enabled():  # taken before any work, so clicks in several tabs can't share one; without the AI it's free
        try:
            slot = aimeter.take(user["id"])
        except aimeter.NoCredits:
            raise no_credits
        except aimeter.DayFull:
            raise day_full
    try:
        with aimeter.on_behalf(user["id"], ref):
            rid = _write_draft(body, user, res, j, ref)
    except Exception:
        if slot:
            aimeter.give_back(user["id"], slot)
        raise
    track("ai_resume", user_id=user["id"], visitor=_visitor(request), path=j.key[:200], utm="ai" if slot else "rules")
    return _ai_view(_ai_row(rid, user), user)


def _write_draft(body: AiResumeIn, user, res: dict, j, ref: str) -> int:
    """The first draft, saved. Returns its id."""
    base = _base_resume(user["id"], res)
    yoe = float(user["yoe"] or 0)
    before = resumeai.score(res["text"], res["skills"], yoe, j)
    pot = resumeai.potential(res["text"], res["skills"], yoe, j, before)
    jd = j.description or f"{j.title} at {j.company}."
    have, missing, allowed = before["matched"], before["missing"], pot["can_add"]
    x = {"ai": resumeai.ai_enabled(), "potential": pot["score"], "parts_before": before["parts"], "url": j.url,
         "location": j.location, "used_jd": len(body.jd.strip()) >= 200, "jd": jd[:30000], "allowed": allowed, "ref": ref,
         "have": have, "missing": [m for m in missing if m not in allowed]}
    now = time.time()
    try:
        if x["ai"]:
            out = resumeai.write_pass("draft", res["text"], base, j, jd, allowed, have, x["missing"], None, [])
        else:
            out = resumeai.quick_tailor(base, res["text"], j)
    except resumeai.AIBusy as e:  # the resume goes back to the pass when the first draft fails
        log(f"ai resume draft: AI busy for user {user['id']}: {e!r}")
        raise HTTPException(503, f"{e} This one wasn’t counted, so your pass still has it.",
                            headers={"Retry-After": str(e.retry_in)})
    except Exception as e:
        log(f"ai resume draft failed for user {user['id']}: {e!r}")
        raise HTTPException(502, "The AI writer couldn't start this one. Try again in a minute. "
                                 "It wasn’t counted, so your pass still has it.")
    doc, problems, flags = resumeai.guard(out["resume"], base, res["text"], j)
    x.update(changes=out["changes"], to_fill_in=out["to_fill_in"], flags=flags, problems=problems)
    done = not x["ai"]
    after, parts_after = _finish_scores(doc, j, yoe)
    x["parts_after"] = parts_after
    return conn().execute(
        "INSERT INTO ai_resumes(user_id, job_key, title, company, created, updated, stage, status, data, score_before, "
        "score_after, extra) VALUES(?,?,?,?,?,?,?,?,?,?,?,?) RETURNING id",
        (user["id"], j.key, j.title, j.company, now, now, 1, "done" if done else "running",
         json.dumps({"resume": doc, "base": base}), before["score"], after, json.dumps(x))).fetchone()[0]


def _paid_for(x: dict, user) -> bool:
    """Whether the AI may keep working on this resume: it was started on a pass (and finishes even if the pass ends
    meanwhile), or there is a pass now. Resumes from when free accounts had one a day are neither."""
    return bool(x.get("ref")) or is_pro(user)


NOT_FULLY_CHECKED = "This one needed more work than usual, so its last checks were skipped. Read every line before you send it."


class NextIn(BaseModel):
    finish: bool = False   # stop polishing and keep the current version (after a pass keeps failing)


@app.post("/api/ai-resume/{rid}/next")
def ai_resume_next(rid: int, body: NextIn, user=Depends(current_user)):
    """Run the next polishing pass: recruiter review, then keywords and format, then the fact check."""
    r = _ai_row(rid, user)
    if r["status"] == "done":
        return _ai_view(r, user)
    if not body.finish and not _paid_for(json.loads(r["extra"] or "{}"), user):
        raise _need_pass("The remaining checks")
    db = conn()
    # One pass at a time: a second click (or tab) waits for the first instead of paying for the pass twice.
    took = db.execute("UPDATE ai_resumes SET status='busy', updated=? WHERE id=? AND (status='running' OR "
                      "(status='busy' AND updated<?)) RETURNING id", (time.time(), rid, time.time() - 290)).fetchone()
    if not took:
        raise HTTPException(409, "This resume is being polished right now")
    d, x = json.loads(r["data"]), json.loads(r["extra"] or "{}")
    stage = r["stage"]
    j = _job_for(r["job_key"], x.get("jd", "") if x.get("used_jd") else "")
    res = Actor("user", user).resume()
    yoe = float(user["yoe"] or 0)
    status = "running"
    if body.finish or stage >= len(resumeai.PASSES):
        status = "done"
    else:
        name = resumeai.PASSES[stage][0]
        try:
            with aimeter.on_behalf(user["id"], x.get("ref") or f"id{rid}"):
                out = resumeai.write_pass(name, res["text"], d["base"], j, x.get("jd") or j.description or "",
                                          x.get("allowed", []), x.get("have", []), x.get("missing", []), d["resume"],
                                          x.get("problems", []), outreach=True)
            doc, problems, flags = resumeai.guard(out["resume"], d["base"], res["text"], j)
            d["resume"] = doc
            x.update(changes=out["changes"] or x.get("changes", []), to_fill_in=out["to_fill_in"], flags=flags,
                     problems=problems, error="")
            if name == "facts" and out.get("referral_message"):
                x.update(referral=out.get("referral_message", ""),
                         email=f"Subject: {out.get('cold_email_subject', '')}\n\n{out.get('cold_email', '')}".strip())
            stage += 1
            if stage >= len(resumeai.PASSES):
                status = "done"
        except aimeter.Spent:  # at its ceiling: what's written is good, and it says which checks it didn't get
            status, x["error"] = "done", ""
            x["flags"] = [*x.get("flags", []), NOT_FULLY_CHECKED]
        except Exception as e:  # keep the last good version; the client can retry or finish with it
            log(f"ai resume pass {name} failed for {rid}: {e!r}")
            x["error"] = (f"{e} Your resume so far is saved: keep it, or try this step again later."
                          if isinstance(e, resumeai.AIBusy)
                          else "This pass didn’t go through. Try it again, or keep the version you have.")
    after, x["parts_after"] = _finish_scores(d["resume"], j, yoe)
    db.execute("UPDATE ai_resumes SET stage=?, status=?, data=?, extra=?, score_after=?, updated=? WHERE id=?",
               (stage, status, json.dumps(d), json.dumps(x), after, time.time(), rid))
    return _ai_view(_ai_row(rid, user), user)


class FitIn(BaseModel):
    status: str = Field(pattern=r"^(ok|long|short)$")   # what TeX.fit() measured in the browser
    lines: int = Field(default=0, ge=0, le=80)
    t: float = Field(default=0, ge=-1, le=1)
    lh: float = Field(default=1.22, ge=1.0, le=1.6)
    gap: float = Field(default=1, ge=0.3, le=2.5)
    z: float = Field(default=1, ge=0.9, le=1.1)


FIT_PASSES = 2


@app.post("/api/ai-resume/{rid}/fit")
def ai_resume_fit(rid: int, body: FitIn, user=Depends(current_user)):
    """Make a finished resume fill exactly one page. The browser typesets it and reports: "ok" with the spacing that
    fills the page (saved with the resume, so the PDF matches), or "long"/"short" by so many lines, which runs a
    trim or fill pass (the AI writer, or the rules) and sends the new version back to be measured again."""
    r = _ai_row(rid, user)
    if r["status"] != "done":
        raise HTTPException(409, "Finish writing this resume first")
    d, x = json.loads(r["data"]), json.loads(r["extra"] or "{}")
    spacing = {"t": body.t, "lh": body.lh, "gap": body.gap, "z": body.z}
    passes = x.get("fit_passes", 0)
    if body.status == "ok" or passes >= FIT_PASSES:
        d["resume"]["fit"] = spacing
        if body.status == "short" and body.lines >= 3:
            note = "Your resume has less to say than a page holds. Add a project, a role or achievements to fill it."
            x["to_fill_in"] = [f for f in x.get("to_fill_in", []) if f != note] + [note]
        x["fit"] = body.status
    else:
        _rate_limit(f"fit:{user['id']}", limit=10, window=120)
        j = _job_for(r["job_key"], x.get("jd", "") if x.get("used_jd") else "")
        res = Actor("user", user).resume()
        try:
            doc = None
            if x.get("ai") and _paid_for(x, user):
                try:
                    with aimeter.on_behalf(user["id"], x.get("ref") or f"id{rid}"):
                        doc = resumeai.fit_pass(body.status, body.lines, res["text"], d["base"], j,
                                                x.get("jd") or j.description or "", x.get("allowed", []), x.get("have", []),
                                                x.get("missing", []), d["resume"])["resume"]
                except (aimeter.Spent, resumeai.AIBusy) as e:
                    log(f"ai resume fit for {rid} by the rules: {e}")
            if doc is None:
                doc = resumeai.rule_fit(body.status, body.lines, d["resume"], d["base"], j)
            doc, problems, flags = resumeai.guard(doc, d["base"], res["text"], j)
        except Exception as e:  # keep the version they have; it's still a good resume, just not page-exact yet
            log(f"ai resume fit failed for {rid}: {e!r}")
            d["resume"]["fit"] = spacing
            x["fit_passes"] = FIT_PASSES
        else:
            d["resume"] = doc
            note = ("Cut the points this job cares least about so it fits exactly one page." if body.status == "long"
                    else "Brought back points from your original that fit this job, to fill the page.")
            x.update(fit_passes=passes + 1, flags=sorted(set(x.get("flags", [])) | set(flags)),
                     changes=[c for c in x.get("changes", []) if c != note] + [note])
    after, x["parts_after"] = _finish_scores(d["resume"], _job_for(r["job_key"], x.get("jd", "") if x.get("used_jd") else ""),
                                             float(user["yoe"] or 0))
    conn().execute("UPDATE ai_resumes SET data=?, extra=?, score_after=?, updated=? WHERE id=?",
                   (json.dumps(d), json.dumps(x), after, time.time(), rid))
    return _ai_view(_ai_row(rid, user), user)


@app.get("/api/ai-resume/{rid}")
def ai_resume_get(rid: int, user=Depends(current_user)):
    return _ai_view(_ai_row(rid, user), user)


@app.get("/api/ai-resumes")
def ai_resume_list(user=Depends(current_user)):
    rows = conn().execute("SELECT id, job_key, title, company, created, stage, status, score_before, score_after FROM "
                          "ai_resumes WHERE user_id=? AND status!='failed' ORDER BY created DESC LIMIT 100", (user["id"],))
    return {"items": [dict(r) for r in rows], "usage": _ai_usage(user)}


# ----------------------------------------------------------------------------- matches
def _eligible(batches: list[int], grad_year: int | None) -> bool | None:
    """True/False when the posting names graduation batches and we know the user's; None otherwise."""
    return (grad_year in batches) if batches and grad_year else None


@app.get("/api/matches")
def matches(user=Depends(current_user)):
    db = conn()
    r = db.execute("SELECT skills FROM resumes WHERE user_id=?", (user["id"],)).fetchone()
    pool = jobstore.pool()
    meta = {"pool_size": len(pool), "last_refresh": jobstore.last_refresh(), "pro": is_pro(user),
            "companies": len({j.company for j in pool})}
    if not r or not r["skills"]:
        return {**meta, "need_resume": True, "jobs": []}

    t0 = time.perf_counter()
    picked = _roles(user)
    ranked = [s for s in _rank_for(user, set(json.loads(r["skills"])), pool) if not jobstore.is_closed(s.job.key)]
    fit = [s for s in ranked if fits_experience(s.job, user["yoe"])]
    gone = jobstore.check_open([s.job for s in ranked[:CHECK_TOP] + fit[:CHECK_TOP // 2]])
    ranked = [s for s in ranked if s.job.key not in gone] if gone else ranked
    pro = is_pro(user)
    unlocked = _unlocked(ranked, user["yoe"], pro, picked)
    seen = {row["job_key"] for row in db.execute("SELECT job_key FROM seen WHERE user_id=?", (user["id"],))}
    tracked = {row["job_key"]: row["status"] for row in
               db.execute("SELECT job_key, status FROM tracker WHERE user_id=?", (user["id"],))}
    def row(s):
        base = {"key": s.job.key, "score": s.score, "new": s.job.key not in seen, "title": s.job.title,
                "company": s.job.company, "location": s.job.location, "posted": s.job.posted[:10],
                "min_years": s.min_years, "exp_ok": fits_experience(s.job, user["yoe"]),
                "level": s.job.extra.get("level", ""), "status": tracked.get(s.job.key, ""),
                "role_match": roles.matches(s.job.title, picked)}
        if s.job.key not in unlocked:  # free plan beyond the top N: enough to see what's there, not to apply
            return {**base, "locked": True}
        return {**base, "source": s.job.source, "url": s.job.url, "matched": s.matched, "missing": s.missing,
                "reasons": s.reasons, "parts": s.parts, "batches": s.job.extra.get("batches", []),
                "eligible": _eligible(s.job.extra.get("batches", []), user["grad_year"])}
    jobs = [row(s) for s in ranked]
    fresh = [(user["id"], j["key"]) for j in jobs if j["new"]]
    if fresh:
        db.executemany("INSERT OR IGNORE INTO seen(user_id, job_key) VALUES(?,?)", fresh)

    # Skills that the user's good matches keep asking for: the "what to learn next" list.
    gaps: dict[str, int] = defaultdict(int)
    for s in ranked:
        if s.score >= 50:
            for k in s.missing:
                gaps[k] += 1
    fits = [j for j in jobs if j["exp_ok"]]
    return {
        **meta, "jobs": jobs, "total": len(fits), "strong": sum(1 for j in fits if j["score"] >= 70),
        "over_experience": len(jobs) - len(fits), "free_limit": FREE_MATCHES,
        "roles": [{"id": k, "label": roles.ROLES[k][0], "emoji": roles.ROLES[k][1]} for k in picked],
        "role_fits": sum(1 for j in fits if j["role_match"]),
        "locked": sum(1 for j in jobs if j.get("locked")),
        "gaps": sorted(gaps.items(), key=lambda kv: -kv[1])[:14],
        "ms": round((time.perf_counter() - t0) * 1000),
    }


def _roles(user) -> list[str]:
    return roles.clean(json.loads(user["prefs"] or "{}").get("roles", []))


def _rank_for(user, skills: set[str], pool=None):
    """This person's ranked matches: their resume skills, experience and the roles they picked."""
    cfg = {**CFG, "roles": _roles(user)}
    return rank(jobstore.pool() if pool is None else pool, skills, cfg, yoe=user["yoe"], limit=400)


def _unlocked(ranked, yoe, pro: bool, picked: list[str] = ()) -> set[str]:
    """Job keys this person can open: all of them on Pro, the top N that fit their experience on Free (jobs in
    the roles they picked first, so the free top N is what their matches page shows first)."""
    if pro:
        return {s.job.key for s in ranked}
    fits = [x for x in ranked if fits_experience(x.job, yoe)]
    if picked:
        fits.sort(key=lambda x: not roles.matches(x.job.title, picked))  # stable: keeps score order within each
    return {s.job.key for s in fits[:FREE_MATCHES]}


def _require_unlocked(user, key: str) -> None:
    """Free accounts can open the jobs in their top N; the rest are a Pro feature."""
    if is_pro(user):
        return
    r = conn().execute("SELECT skills FROM resumes WHERE user_id=?", (user["id"],)).fetchone()
    if not r or not r["skills"]:
        return
    ranked = [s for s in _rank_for(user, set(json.loads(r["skills"]))) if not jobstore.is_closed(s.job.key)]
    if key in {s.job.key for s in ranked} and key not in _unlocked(ranked, user["yoe"], False, _roles(user)):
        raise HTTPException(402, f"Free accounts see full details for their top {FREE_MATCHES} matches. "
                                 "Pro unlocks every match.")


@app.get("/api/stats")
def public_stats():
    pool = jobstore.pool()
    by_co: dict[str, int] = defaultdict(int)
    for j in pool:
        by_co[j.company] += 1
    return {"jobs": len(pool), "companies": len(by_co),
            "fresher": sum(1 for j in pool if j.extra.get("level") in ("intern", "fresher")),
            "no_experience_stated": sum(1 for j in pool if j.extra.get("level") in ("entry", "unstated")),
            "top_companies": [c for c, _ in sorted(by_co.items(), key=lambda kv: -kv[1])[:30]],
            "last_refresh": jobstore.last_refresh()}


# ----------------------------------------------------------------------------- roles
_role_cache: dict = {}


@app.get("/api/roles")
def role_catalog():
    """The roles a person can pick, with how many live jobs each has right now."""
    pool = jobstore.pool()
    if _role_cache.get("pool") is not pool:
        _role_cache.update(pool=pool, roles=roles.catalog(pool))
    return {"roles": _role_cache["roles"]}


@app.get("/api/roles/{rid}/jobs")
def role_jobs(rid: str):
    """The landing page's live picker: how many openings a role has right now, and the newest few that don't ask
    for experience, each with the sentence from its own description that says so."""
    if rid not in roles.ROLES:
        raise HTTPException(404, "Unknown role")
    pool = jobstore.pool()
    cache = _role_cache.setdefault("by_role", {})
    if (hit := cache.get(rid)) and hit[0] is pool:
        return hit[1]
    from scorer import FRESHER_WORDS
    mine = [j for j in pool if roles.matches(j.title, [rid])]
    open_ = [j for j in mine if (j.extra.get("min_years") or 0) == 0 and j.extra.get("level") != "experienced"]
    rank_level = {"intern": 0, "fresher": 0, "entry": 1, "unstated": 2, "junior": 2}
    open_.sort(key=lambda j: j.posted or "", reverse=True)
    open_.sort(key=lambda j: rank_level.get(j.extra.get("level"), 3))
    out, seen = [], set()
    for j in open_:
        if j.company in seen:
            continue
        seen.add(j.company)
        d = jobstore.describe(j)
        quote = _experience_line(d)
        if not quote and (m := FRESHER_WORDS.search(d)):
            start = max(d.rfind(". ", 0, m.start()) + 2, d.rfind("\n", 0, m.start()) + 1, 0)
            ends = [i for i in (d.find(". ", m.end()), d.find("\n", m.end())) if i != -1]
            quote = d[start: min(ends) if ends else len(d)].strip(" •-*.\t\xa0")[:200]
        out.append({"title": j.title[:80], "company": j.company[:40], "city": (_city(j.location) or [j.location[:30]])[0],
                    "posted": (j.posted or "")[:10], "level": j.extra.get("level", ""), "quote": quote[:200]})
        if len(out) == 3:
            break
    res = {"role": rid, "label": roles.ROLES[rid][0], "jobs": len(mine),
           "fresher": sum(1 for j in mine if j.extra.get("level") in ("intern", "fresher")),
           "open": len(open_), "sample": out}
    cache[rid] = (pool, res)
    return res


class RolesIn(BaseModel):
    roles: list[str] = Field(default_factory=list, max_length=20)
    yoe: float | None = Field(default=None, ge=0, le=40)
    grad_year: int | None = Field(default=None, ge=2015, le=2035)


@app.put("/api/roles")
def set_roles(body: RolesIn, user=Depends(current_user)):
    """Onboarding: the roles someone wants (an empty list means "show me everything"), plus experience and batch."""
    prefs = {**json.loads(user["prefs"] or "{}"), "roles": roles.clean(body.roles)}
    db = conn()
    db.execute("UPDATE users SET prefs=? WHERE id=?", (json.dumps(prefs), user["id"]))
    if body.yoe is not None:
        db.execute("UPDATE users SET yoe=? WHERE id=?", (body.yoe, user["id"]))
    if body.grad_year is not None:
        db.execute("UPDATE users SET grad_year=? WHERE id=?", (body.grad_year, user["id"]))
    track("roles_set", user_id=user["id"], path=",".join(prefs["roles"]) or "all")
    return {"ok": True, "roles": prefs["roles"]}


# ----------------------------------------------------------------------------- companies
def _city(loc: str) -> list[str]:
    low = (loc or "").lower()
    out = livesearch.city_of(loc)  # US metro areas, matched on whole words (region.py)
    if "remote" in low:
        out.append("Remote")
    return out


def _places(j) -> list[str]:
    """The search flow's place names for a job: its cities (Delhi NCR covers Noida and Gurugram), plus Remote."""
    if "_places" not in j.extra:  # pool jobs live until the next refresh, so this is worked out once per job
        out = livesearch.city_of(j.location)
        if (j.extra.get("workplace") or livesearch.workplace(j)) == "remote":
            out.append("Remote")
        j.extra["_places"] = out
    return j.extra["_places"]


def _tracked_jobs():
    """Jobs from the companies we track ourselves (career sites and job boards), not other people's live searches."""
    return [j for j in jobstore.pool_all() if j.source not in livesearch.LIVE_SOURCES]


_dom_cache: dict = {}


def _domain_of(company: str, url: str = "") -> str:
    """A company's own web domain, for its logo. Worked out once per pool for every tracked company (its careers board
    and its job links), and from the one job's link for anyone else."""
    pool = jobstore.pool_all()
    if _dom_cache.get("pool") is not pool:
        links: dict[str, list] = defaultdict(list)
        for j in pool:
            k = companies.key(j.company)
            if j.source not in livesearch.LIVE_SOURCES and len(links[k]) < 12:
                links[k].append(j.url)
        d = companies.directory(CFG)
        _dom_cache.update(pool=pool, by={k: companies.domain(c["name"], c.get("careers", ""), links.get(k, ()))
                                         for k, c in d.items()})
    k = companies.key(company)
    d = _dom_cache["by"].get(k) or companies.domain(company, "", [url] if url else ())
    return "" if d in companies.NO_LOGO else d


_co_counts: dict = {}


def _company_counts(loc: str):
    """Open jobs per company (all of them; in loc; in loc and saying new grads are OK), jobs per place, and each
    company's name as its jobs give it. Worked out once per pool for each place the page offers; any other place each
    time it's asked for."""
    pool = jobstore.pool_all()
    if _co_counts.get("pool") is not pool:
        _co_counts.clear()
        _co_counts["pool"] = pool
    if loc in _co_counts:
        return _co_counts[loc]
    counts: dict[str, dict] = {}
    places: dict[str, int] = defaultdict(int)
    names: dict[str, str] = {}
    keys: dict[str, str] = {}
    for j in _tracked_jobs():
        k = keys.get(j.company) or keys.setdefault(j.company, companies.key(j.company))
        c = counts.setdefault(k, {"all": 0, "here": 0, "fresher": 0})
        c["all"] += 1
        here = _places(j)
        for pl in here:
            places[pl] += 1
        if not loc or loc in here:
            c["here"] += 1
            c["fresher"] += j.extra.get("level") in ("intern", "fresher")
        names.setdefault(k, j.company)
    out = (counts, places, names)
    if loc in ("", "Remote", *livesearch.CITIES):
        _co_counts[loc] = out
    return out


def _named_first(q: str, name: str) -> int:
    """How well a company's name answers what was typed: it exactly, it to begin with, or somewhere in it."""
    k = companies.key(name)
    return 0 if k == q else 1 if k.startswith(q) else 2


@app.get("/api/companies")
def company_search(request: Request, q: str = Query("", max_length=80), loc: str = Query("", max_length=40),
                   cat: str = Query("", max_length=40), industry: str = Query("", max_length=60),
                   hiring: bool = False, offset: int = Query(0, ge=0, le=200000), limit: int = Query(60, ge=1, le=120)):
    """Every company we know of, a page at a time: the ones whose job boards we read, with their open jobs in a place;
    top employers we can't read; then every other US employer with an H-1B approval on USCIS's books (employers.py)."""
    _rate_limit(f"companies:{request.client.host if request.client else ''}", limit=240, window=60)
    d = companies.directory(CFG)
    counts, places, names = _company_counts(loc)
    for k, name in names.items():
        d.setdefault(k, {"name": name, "careers": "", "kind": "Tracked live", "tracked": True})
    qk = companies.key(q)
    also = employers.brands(q) if qk else set()  # typed as a legal name: "amazon development center" is Amazon
    rows, cats = [], defaultdict(int)
    for k, c in d.items():
        if qk and qk not in k and not any(w.startswith(qk) for w in k.split()) and k not in also:
            continue
        n = counts.get(k, {"all": 0, "here": 0, "fresher": 0})
        if not qk and c["tracked"] and not n["all"] and not h1b.record(c["name"]) and not capexempt.record(c["name"]):
            continue  # a board with nothing in the US and no H-1B on record: there if it's asked for by name
        category = companies.category(c["name"], c.get("kind", ""))
        cats[category] += 1
        if (cat and category != cat) or (hiring and not n["here"]) or (industry and employers.industry_of(c["name"]) != industry):
            continue
        rows.append({**c, "category": category, "jobs": n["here"], "jobs_all": n["all"], "fresher_jobs": n["fresher"], "listed": True})
    # Openings here first, then big employers with their own careers sites, then tracked ones with nothing here. For a
    # name that was typed, the company called that comes before one with more openings.
    rows.sort(key=lambda r: (_named_first(qk, r["name"]) if qk else 0, 0 if r["jobs"] else 2 if r["tracked"] else 1, -r["jobs"], r["name"].lower()))
    # A category is one of ours, and "hiring" means openings we've read, so neither says anything about the rest.
    rest = [] if cat or hiring or loc == "Remote" else employers.find(q, loc, industry, frozenset(d))
    n_rows, total = len(rows), len(rows) + len(rest)
    page = rows[offset:offset + limit]
    for r in page:
        r.update(domain=_domain_of(r["name"]), h1b=h1b.record(r["name"]), everify=everify.record(r["name"]),
                 cap_exempt=capexempt.record(r["name"]))
    page += [employers.row(i) for i in rest[max(0, offset - n_rows):max(0, offset + limit - n_rows)]]
    if qk and not offset:
        track("company_search", path=q[:80], utm=loc)
    out = {"companies": page, "query": q, "loc": loc, "cat": cat, "matched": total, "offset": offset,
           "hiring": sum(1 for r in rows if r["jobs"])}
    if not offset:  # what the page's filters offer; the later pages of a list don't repeat it
        out |= {"places": [{"name": c, "jobs": places.get(c, 0)} for c in ["Remote", *livesearch.CITIES]],
                "categories": [{"name": c, "companies": cats.get(c, 0)} for c in companies.CATEGORIES if cats.get(c)],
                "industries": [{"name": n, "companies": c} for n, c in employers.industries()],
                "employers": employers.count(), "years": employers.years(),
                "tracked": sum(1 for r in d.values() if r["tracked"] and counts.get(companies.key(r["name"]), {}).get("all"))}
    return out


@app.get("/api/companies/jobs")
def company_jobs(request: Request, name: str = Query(max_length=80), loc: str = Query("", max_length=40)):
    """Open jobs at one company, in one place if given, with the experience each asks for."""
    k = companies.key(name)
    jobs = [j for j in _tracked_jobs() if companies.key(j.company) == k and (not loc or loc in _places(j))]
    user = _maybe_user(request)
    scores = {}
    if user:
        r = conn().execute("SELECT skills FROM resumes WHERE user_id=?", (user["id"],)).fetchone()
        if r and r["skills"]:
            scores = {s.job.key: s.score for s in rank(jobs, set(json.loads(r["skills"])),
                                                         {**CFG, "roles": _roles(user)}, yoe=user["yoe"],
                                                         min_score=0, limit=500, relevant_only=False)}
    jobs.sort(key=lambda j: j.posted or "", reverse=True)       # newest first...
    jobs.sort(key=lambda j: -(scores.get(j.key) or 0))           # ...within best fit for this person, when signed in
    return {"name": name, "loc": loc, "yoe": user["yoe"] if user else None, "h1b": h1b.full(name),
            "everify": everify.record(name), "cap_exempt": capexempt.record(name),
            "jobs": [{
        "key": j.key, "title": j.title, "location": j.location, "posted": (j.posted or "")[:10], "url": j.url,
        "min_years": j.extra.get("min_years"), "level": j.extra.get("level", ""), "score": scores.get(j.key),
        "fits": fits_experience(j, user["yoe"]) if user else None,
        "skills": j.extra.get("skills", [])[:6]} for j in jobs[:300]]}


_find_text: dict = {}
_SMALL_WORDS = {"in", "at", "the", "for", "a", "an", "and", "or", "of", "near", "with", "job", "jobs", "role", "roles"}
_plain = lambda t: " " + " ".join(re.findall(r"[a-z0-9+#]+", t.lower())) + " "


def _searchable(jobs: list) -> dict:
    """What the search reads of each posting, worked out once per pool: (title, title and company, those with its places,
    skills and way of working), as plain lower-case words."""
    pool = jobstore.pool_all()
    if _find_text.get("pool") is not pool:
        _find_text.clear()
        _find_text.update(pool=pool, by={})
    by = _find_text["by"]
    for j in jobs:
        if j.key not in by:
            both = f"{j.title} {j.company}"
            work = j.extra.get("workplace") or livesearch.workplace(j)
            by[j.key] = (_plain(j.title), _plain(both),
                         _plain(" ".join([both, j.location or "", *_places(j), "remote" if work == "remote" else "", *j.extra.get("skills", [])])))
    return by


@app.get("/api/find")
def find_jobs(request: Request, q: str = Query("", max_length=80), offset: int = 0, limit: int = 20,
              newgrad: bool = False, remote: bool = False, record: bool = False, visa: bool = False):
    """The search: today's openings at the companies we track that hold every word typed, in their title, company, place or
    skills. Public, like the postings themselves; no scores (those need a resume)."""
    _rate_limit(f"find:{request.client.host if request.client else ''}", limit=400, window=600)
    words = re.findall(r"[a-z0-9+#]+", q.lower())
    words = [w for w in words if w not in _SMALL_WORDS] or words  # "python jobs in austin"
    if len(q.strip()) < 2 or not words:
        return {"jobs": [], "matched": 0, "openings": 0}
    tracked = _tracked_jobs()
    text = _searchable(tracked)
    hits = [j for j in tracked if all(f" {w}" in text[j.key][2] or w in text[j.key][1] for w in words)]
    # What was typed, as typed, in the title first: as whole words, then with the last word still being typed ("data eng"
    # finds Data Engineer), titles that start with it ahead; then the ones whose title and company hold all of it, ahead
    # of a place or a skill; then the most whole words; then the ones open to new grads; newest.
    phrase = " ".join(words)

    def rank(j):
        title, both, _ = text[j.key]
        y = j.extra.get("min_years")
        whole = sum(f" {w} " in both for w in words[:-1]) + (f" {words[-1]}" in both)
        return (f" {phrase} " not in title, f" {phrase}" not in title, not title.startswith(f" {phrase}"),
                not all(w in both for w in words), -whole, not (y is None or y <= 2))
    if newgrad:
        hits = [j for j in hits if j.extra.get("min_years") == 0 or j.extra.get("level") in ("intern", "fresher")]
    if remote:
        hits = [j for j in hits if (j.extra.get("workplace") or livesearch.workplace(j)) == "remote"]
    if visa:  # doesn't say no: most postings say nothing, and that isn't a no
        hits = [j for j in hits if j.extra.get("sponsor") not in ("no", "citizen")]
    if record:  # at companies with new H-1Bs approved
        new = {c: (h1b.record(c) or {}).get("new") for c in {j.company for j in hits}}
        hits = [j for j in hits if new[j.company]]
    hits.sort(key=lambda j: j.posted or "", reverse=True)
    hits.sort(key=rank)
    out, seen = [], {}
    for j in hits:
        k = (j.title.lower(), j.company)
        if k in seen:  # the same opening in several places: once
            seen[k] += 1
            continue
        seen[k] = 1
        out.append(j)
    page = out[max(0, offset):max(0, offset) + max(1, min(limit, 40))]
    return {"matched": len(hits), "openings": len(out), "jobs": [_found(j, seen[(j.title.lower(), j.company)]) for j in page]}


def _found(j, copies: int) -> dict:
    metro = livesearch.city_of(j.location)
    remote = (j.extra.get("workplace") or livesearch.workplace(j)) == "remote"
    return {"key": j.key, "title": re.sub(r"\s+", " ", j.title).strip()[:110], "company": j.company.strip()[:40],
            "domain": _domain_of(j.company, j.url), "url": j.url, "posted": (j.posted or "")[:10],
            "where": metro[0] if metro else "Remote" if remote else (j.location or "").split(",")[0][:28],
            "places": copies, "remote": remote, "salary": j.extra.get("salary", ""), "sponsor": j.extra.get("sponsor", ""),
            "min_years": j.extra.get("min_years"), "level": j.extra.get("level", ""), "skills": j.extra.get("skills", [])[:8],
            "h1b": h1b.record(j.company)}


# ----------------------------------------------------------------------------- per-job tools
class JobIn(BaseModel):
    job_key: str = Field(max_length=300)


def _job(key: str):
    j = jobstore.get(key)
    if not j:
        raise HTTPException(404, "This job has closed or was removed from its board")
    return j


def _resume_text(user_id: int) -> str:
    r = conn().execute("SELECT text FROM resumes WHERE user_id=?", (user_id,)).fetchone()
    if not r or not (r["text"] or "").strip():
        raise HTTPException(400, "Add your resume first")
    return r["text"]


@app.get("/api/jobs/detail")
def job_detail(request: Request, key: str = Query(max_length=300)):
    """The posting's own text, fetched on demand so the match list stays small. Open to everyone: the postings are
    public, and the search flow shows every result."""
    _rate_limit(f"detail:{request.client.host if request.client else ''}", limit=240, window=600)
    j = _with_description(_job(key))
    return {"closed": bool(jobstore.check_open([j])), "description": (j.description or "")[:30000], "skills": j.extra.get("skills", []),
            "min_years": j.extra.get("min_years"), "level": j.extra.get("level", ""), "url": j.url, "company": j.company,
            "experience_line": _experience_line(j.description or ""), "partial": bool(j.extra.get("partial")),
            "work": j.extra.get("workplace") or livesearch.workplace(j)}


def _experience_line(text: str) -> str:
    """The sentence in the posting that sets the experience requirement (the highest one), quoted as-is."""
    from scorer import YEAR_MENTION, required_years
    best = (-1, "")
    for m in YEAR_MENTION.finditer(text):
        start = max(text.rfind(". ", 0, m.start()) + 2, text.rfind("\n", 0, m.start()) + 1, 0)
        ends = [i for i in (text.find(". ", m.end()), text.find("\n", m.end())) if i != -1]
        line = text[start: min(ends) if ends else len(text)].strip(" •-*.\t\xa0")
        y = required_years(line)
        if y is not None and y > best[0]:
            best = (y, line[:240])
    return best[1]


@app.post("/api/jobs/ats")
def job_ats(body: JobIn, user=Depends(current_user)):
    if not is_pro(user) and _usage(user["id"])["ats_today"] >= FREE_ATS_PER_DAY:
        raise HTTPException(402, f"You've used today's {FREE_ATS_PER_DAY} free ATS checks. Pro has unlimited checks.")
    _require_unlocked(user, body.job_key)
    j = _job(body.job_key)
    report = ats.check(_resume_text(user["id"]), j.title, j.description)
    track("ats_check", user_id=user["id"])
    return report


@app.post("/api/jobs/tailor")
def job_tailor(body: JobIn, user=Depends(current_user)):
    used = _usage(user["id"])
    if is_pro(user):
        if used["tailor_today"] >= PRO_TAILORS_PER_DAY:
            raise HTTPException(429, f"That's {PRO_TAILORS_PER_DAY} tailored resumes today. More tomorrow!")
    else:
        raise _need_pass("Tailored resumes and referral messages")
    _require_unlocked(user, body.job_key)
    _rate_limit(f"tailor:{user['id']}", limit=6, window=60)
    j, text = _job(body.job_key), _resume_text(user["id"])
    result, note = None, ""
    if ai.enabled():
        try:
            with aimeter.on_behalf(user["id"]):
                result = ai.tailor(text, j.title, j.company, j.description, user["name"] or "").model_dump() | {"ai": True}
        except Exception as e:  # any API problem: fall back to the rule-based version rather than failing
            log(f"tailor failed for user {user['id']}: {e!r}")
            note = "The AI writer is busy, so these are rule-based suggestions. Try again in a minute."
    if result is None:
        result = ats.drafts(text, j.title, j.company, j.description, user["name"] or "")
    track("tailor", user_id=user["id"])
    return {**result, "note": note, "job": {"title": j.title, "company": j.company}}


# ----------------------------------------------------------------------------- Resume Fix (customer side)
def _my_fix(user_id: int) -> dict:
    marks = ",".join("?" * len(payments.SERVICE_PLANS))
    row = conn().execute(f"SELECT kit FROM payments WHERE user_id=? AND plan IN ({marks}) AND status='paid' "
                         "AND COALESCE(delivered, 0) > 0 AND kit IS NOT NULL ORDER BY delivered DESC LIMIT 1",
                         (user_id, *payments.SERVICE_PLANS)).fetchone()
    if not row:
        raise HTTPException(404, "Your Resume Fix isn't ready yet")
    return json.loads(row["kit"])


@app.get("/api/fix")
def my_fix(user=Depends(current_user)):
    k = _my_fix(user["id"])
    for j in k.get("shortlist", []):
        j["open"] = jobstore.get(j["key"]) is not None
    return {key: k.get(key) for key in ("resume", "changes", "to_fill_in", "referrals", "shortlist", "note", "generated")}


@app.post("/api/fix/load")
def my_fix_load(user=Depends(current_user)):
    """Put the rewritten resume into the builder and re-score matches against it."""
    k = _my_fix(user["id"])
    if not k.get("resume"):
        raise HTTPException(400, "This Resume Fix has no structured resume to load")
    skills = _save_resume(user["id"], "Resume Fix", _builder_text(k["resume"]), json.dumps(k["resume"]))
    track("fix_loaded", user_id=user["id"])
    return {"ok": True, "skills": skills}


# ----------------------------------------------------------------------------- application tracker
class TrackerIn(BaseModel):
    job_key: str = Field(max_length=300)
    status: str = Field(max_length=20)       # one of TRACK_STATUSES, or "" to remove
    note: str | None = Field(default=None, max_length=1000)


@app.get("/api/tracker")
def tracker_list(user=Depends(current_user)):
    rows = conn().execute("SELECT job_key, status, title, company, url, note, updated FROM tracker WHERE user_id=? "
                          "ORDER BY updated DESC", (user["id"],))
    out = []
    for r in rows:
        j = jobstore.get(r["job_key"])
        out.append({**dict(r), "open": j is not None, "location": j.location if j else "",
                    "posted": j.posted if j else "", "domain": _domain_of(r["company"] or "", r["url"] or "")})
    return {"items": out}


@app.put("/api/tracker")
def tracker_set(body: TrackerIn, user=Depends(current_user)):
    db = conn()
    if not body.status:
        db.execute("DELETE FROM tracker WHERE user_id=? AND job_key=?", (user["id"], body.job_key))
        return {"ok": True}
    if body.status not in TRACK_STATUSES:
        raise HTTPException(400, "Unknown status")
    j = jobstore.get(body.job_key)
    old = db.execute("SELECT title, company, url FROM tracker WHERE user_id=? AND job_key=?",
                     (user["id"], body.job_key)).fetchone()
    if not j and not old:
        raise HTTPException(404, "This job has closed or was removed from its board")
    title, company, url = (j.title, j.company, j.url) if j else (old["title"], old["company"], old["url"])
    db.execute("""INSERT INTO tracker(user_id, job_key, status, title, company, url, note, updated) VALUES(?,?,?,?,?,?,?,?)
                  ON CONFLICT(user_id, job_key) DO UPDATE SET status=excluded.status, updated=excluded.updated,
                  note=COALESCE(excluded.note, tracker.note)""",
               (user["id"], body.job_key, body.status, title, company, url, body.note, time.time()))
    if body.status in ("applied", "interview", "offer"):
        track(body.status, user_id=user["id"])
    return {"ok": True}


# ----------------------------------------------------------------------------- off-campus drives
def _today_ist() -> str:
    return time.strftime("%Y-%m-%d", time.gmtime(time.time() + 19800))


@app.get("/api/drives")
def drives():
    rows = conn().execute("SELECT id, company, role, batches, location, ctc, deadline, url, notes FROM drives "
                          "WHERE deadline='' OR deadline>=? ORDER BY CASE WHEN deadline='' THEN 1 ELSE 0 END, deadline",
                          (_today_ist(),))
    return {"drives": [dict(r) for r in rows]}


class DriveIn(BaseModel):
    company: str = Field(min_length=1, max_length=80)
    role: str = Field(min_length=1, max_length=120)
    batches: str = Field(default="", max_length=60)
    location: str = Field(default="", max_length=80)
    ctc: str = Field(default="", max_length=40)
    deadline: str = Field(default="", pattern=r"^(\d{4}-\d{2}-\d{2})?$")
    url: str = Field(pattern=r"^https://", max_length=500)
    notes: str = Field(default="", max_length=300)


def _admin(user):
    if not is_admin(user):
        raise HTTPException(403, "Admins only")


@app.post("/api/admin/drives")
def drive_add(body: DriveIn, user=Depends(current_user)):
    _admin(user)
    conn().execute("INSERT INTO drives(company, role, batches, location, ctc, deadline, url, notes, created) "
                   "VALUES(?,?,?,?,?,?,?,?,?)", (body.company.strip(), body.role.strip(), body.batches.strip(),
                   body.location.strip(), body.ctc.strip(), body.deadline, body.url.strip(), body.notes.strip(), time.time()))
    return {"ok": True}


@app.delete("/api/admin/drives/{drive_id}")
def drive_delete(drive_id: int, user=Depends(current_user)):
    _admin(user)
    conn().execute("DELETE FROM drives WHERE id=?", (drive_id,))
    return {"ok": True}


# ----------------------------------------------------------------------------- billing
def _maybe_user(request: Request):
    try:
        return current_user(request)
    except HTTPException:
        return None


def _plans(email: str | None) -> dict:
    m = payments.mode(email)
    return {"mode": m, "test": m == "dodo" and payments.DODO_TEST,  # a test checkout says so, and which card to use
            "limits": {"ats_per_day": FREE_ATS_PER_DAY, "free_matches": FREE_MATCHES, "ai_per_day": aimeter.PER_DAY},
            "plans": [{"id": k, **v} for k, v in payments.PUBLIC_PLANS.items()],
            "resume_fix_open": _resume_fix_open()}


def _resume_fix_open() -> bool:
    try:
        return payments.open_services() < payments.RESUME_FIX_MAX_OPEN
    except DatabaseDown:  # the pricing still shows; the Resume Fix waits until orders can be counted
        return False


@app.get("/api/plans")
def plans(request: Request):
    u = _maybe_user(request)  # reviewer accounts get the Razorpay test checkout
    return _plans(u["email"] if u else None)


class OrderIn(BaseModel):
    plan: str
    notes: str = Field(default="", max_length=600)   # Resume Fix: target role and anything we should know
    coupon: str = Field(default="", max_length=30)


@app.get("/api/coupon")
def coupon_info(request: Request, code: str = Query(max_length=30)):
    """Lets the pricing page show discounted prices for a code from a WhatsApp link or typed in."""
    _rate_limit(f"coupon:{request.client.host if request.client else ''}", limit=30)
    c, why = payments.coupon_check(code)
    return {"ok": bool(c), "message": why, **(c or {})}


@app.post("/api/billing/order")
def order(body: OrderIn, request: Request, user=Depends(current_user)):
    if body.plan not in payments.PUBLIC_PLANS:
        raise HTTPException(400, "Unknown plan")
    coupon = None
    if body.coupon.strip():
        coupon, why = payments.coupon_check(body.coupon, body.plan)
        if not coupon:
            raise HTTPException(400, why)
        if conn().execute("SELECT 1 FROM payments WHERE user_id=? AND coupon=? AND status IN ('paid','claimed')",
                          (user["id"], coupon["code"])).fetchone():
            raise HTTPException(400, "You've already used this code")
    free = bool(coupon) and payments.discounted(payments.PLANS[body.plan]["amount"], coupon["pct"]) <= 0
    if payments.mode(user["email"]) == "disabled" and not free:
        raise HTTPException(503, "Payments aren't set up yet")
    if body.plan in payments.SERVICE_PLANS:
        if len(body.notes.strip()) < 3:
            raise HTTPException(400, "Tell us the role you're applying for")
        if not conn().execute("SELECT 1 FROM resumes WHERE user_id=? AND text IS NOT NULL AND text!=''",
                              (user["id"],)).fetchone():
            raise HTTPException(400, "Upload your current resume first, so we have something to rewrite")
        if payments.open_services() >= payments.RESUME_FIX_MAX_OPEN:
            raise HTTPException(409, "Resume Fix is fully booked right now. Check back in a day or two.")
    _rate_limit(f"order:{user['id']}", limit=20)
    try:
        o = payments.create_order(user["id"], body.plan, body.notes.strip(), coupon, user["email"], user["name"] or "",
                                  growth.SITE_URL)
    except (RuntimeError, requests.RequestException) as e:
        log(f"checkout failed for user {user['id']}: {e!r}")
        raise HTTPException(502, "Checkout couldn't start. Try again in a minute.")
    track("checkout_start", user_id=user["id"], visitor=_visitor(request), utm=body.plan, amount=o["amount"])
    return {**o, "email": user["email"], "name": user["name"]}


@app.get("/api/billing/order/{order_id}")
def order_status(order_id: str, user=Depends(current_user)):
    """The billing page asks this after Dodo sends the buyer back, until the payment is confirmed."""
    row = conn().execute("SELECT plan, status, valid_until FROM payments WHERE order_id=? AND user_id=?",
                         (order_id[:80], user["id"])).fetchone()
    if not row:
        raise HTTPException(404, "No such order")
    return {"status": row["status"], "plan": row["plan"], "valid_until": row["valid_until"],
            "plan_name": payments.PLANS.get(row["plan"], {}).get("name", row["plan"])}


class OrderRef(BaseModel):
    order_id: str = Field(max_length=80)


@app.post("/api/billing/demo")
def demo_pay(body: OrderRef, user=Depends(current_user)):
    """Local development only (DEMO_PAYMENTS=1): the pretend checkout's pay button."""
    if not payments.demo_confirm(user["id"], body.order_id):
        raise HTTPException(400, "Not a demo order")
    return {"ok": True}


class NotifyIn(BaseModel):
    plan: str = Field(default="", max_length=20)


@app.post("/api/billing/notify")
def pass_notify(body: NotifyIn, user=Depends(current_user)):
    """While passes aren't on sale: remember who asked, so they can be told when checkout opens."""
    if not conn().execute("SELECT 1 FROM events WHERE kind='pass_notify' AND user_id=?", (user["id"],)).fetchone():
        track("pass_notify", user_id=user["id"], utm=body.plan if body.plan in payments.PUBLIC_PLANS else "")
    return {"ok": True}


@app.post("/api/billing/dodo-webhook")
async def dodo_webhook(request: Request):
    """Dodo Payments' webhook (payment.succeeded, refund.succeeded), signed the Standard Webhooks way."""
    ok = payments.dodo_webhook(await request.body(), request.headers)
    return JSONResponse({"ok": ok}, status_code=200 if ok else 400)


@app.get("/billing/return/{order_id}")
def billing_return(order_id: str, payment_id: str = Query("", max_length=100), status: str = Query("", max_length=40)):
    """Where Dodo sends the buyer after its checkout page. We look the payment up ourselves (the webhook does too),
    then the billing page shows the pass, or what went wrong."""
    order_id = order_id[:80]
    ok = bool(payment_id) and payments.dodo_confirm(order_id, payment_id)
    flag = "" if ok or status in ("", "succeeded", "processing") else "&failed=1"
    return RedirectResponse(f"/billing?paid={quote(order_id)}{flag}", status_code=303)


class ClaimIn(BaseModel):
    order_id: str = Field(max_length=80)
    utr: str = Field(max_length=40)


@app.get("/api/billing/pending")
def billing_pending(user=Depends(current_user)):
    """The buyer's page polls this after sending a UTR, so it can switch to Pro the moment an admin approves."""
    rows = conn().execute("SELECT order_id, status FROM payments WHERE user_id=? AND order_id LIKE 'upi_%' AND created>?",
                          (user["id"], time.time() - 3 * 86400)).fetchall()
    pick = lambda st: [r["order_id"] for r in rows if r["status"] == st]
    return {"claimed": pick("claimed"), "paid": pick("paid"), "rejected": pick("rejected")}


@app.post("/api/billing/upi/claim")
def upi_claim(body: ClaimIn, user=Depends(current_user)):
    _rate_limit(f"claim:{user['id']}", limit=8)
    if err := payments.claim_upi(user["id"], body.order_id, body.utr):
        raise HTTPException(400, err)
    early = payments.start_early(user["id"], body.order_id)  # Pro now; the rest of the plan once it's confirmed
    row = conn().execute("SELECT plan, amount, notes FROM payments WHERE order_id=?", (body.order_id,)).fetchone()
    e, days = html.escape, f"{payments.PROVISIONAL_DAYS:g}"
    _notify_admins(f"UPI payment to confirm: ₹{row['amount'] // 100} from {user['email']}",
                   f"<p><b>{e(user['email'])}</b> says they paid <b>₹{row['amount'] // 100}</b> for "
                   f"{e(payments.PLANS[row['plan']]['name'])}.</p><p>UTR: <b>{e(body.utr.strip().upper())}</b></p>"
                   + (f"<p>Notes: {e(row['notes'])}</p>" if row["notes"] else "")
                   + (f"<p>Pro is already on for {days} days. Approve to add the rest of the plan, or reject to take those "
                      "days back.</p>" if early else "<p>Check your bank app for this UTR, then approve it on the dashboard.</p>")
                   + emailer.button(f"{growth.SITE_URL}/admin", "Open the dashboard"),
                   f"₹{row['amount'] // 100} UPI from {user['email']}, UTR {body.utr.strip().upper()}"
                   + (f". Pro started for {days} days." if early else "."))
    return {"ok": True, "pro_now": bool(early), "early_days": payments.PROVISIONAL_DAYS if early else 0}


def _notify_admins(subject: str, body_html: str, short: str = "") -> None:
    """Email every admin (needs RESEND_API_KEY) and ping the Telegram chat (TELEGRAM_BOT_TOKEN + TELEGRAM_CHAT_ID)."""
    for addr in ADMIN_EMAILS:
        emailer.send(addr, subject, body_html)
    growth.telegram(f"{short or subject}\nConfirm it: {growth.SITE_URL}/admin")


def _ai_budget_alert(period: str, spent: float, budget: float) -> None:
    """Email only: the Telegram chat may be the public jobs channel."""
    stopped = spent >= 0.98 * budget
    var = "AI_DAILY_BUDGET_USD" if period == "today" else "AI_MONTHLY_BUDGET_USD"
    for addr in ADMIN_EMAILS:
        emailer.send(addr, f"Offerava AI: ${spent:.2f} of ${budget:g} spent {period}",
                     f"<p>The AI has cost <b>${spent:.2f}</b> {period}, of a ${budget:g} budget.</p><p>"
                     + ("New AI resumes are paused until it resets." if stopped else "At the budget, new AI resumes pause.")
                     + f" To allow more, raise {var} on Vercel and redeploy.</p>"
                     + emailer.button(f"{growth.SITE_URL}/admin", "See who used what"))


aimeter.alert = _ai_budget_alert


class VerifyIn(BaseModel):
    razorpay_order_id: str
    razorpay_payment_id: str = ""
    razorpay_signature: str = ""


@app.post("/api/billing/verify")
def verify(body: VerifyIn, user=Depends(current_user)):
    if not payments.verify(user["id"], body.razorpay_order_id, body.razorpay_payment_id, body.razorpay_signature):
        raise HTTPException(400, "Payment could not be verified")
    row = conn().execute("SELECT plan, notes FROM payments WHERE order_id=?", (body.razorpay_order_id,)).fetchone()
    if row and row["plan"] in payments.SERVICE_PLANS:
        _notify_admins(f"New Resume Fix order from {user['email']}",
                       f"<p>Target: {html.escape(row['notes'] or '')}</p>"
                       + emailer.button(f"{growth.SITE_URL}/admin", "Open the queue"))
    return {"ok": True}


@app.post("/api/billing/webhook")
async def razorpay_webhook(request: Request):
    body = await request.body()
    try:
        event = json.loads(body)
    except ValueError:
        raise HTTPException(400)
    ok = payments.webhook(body, request.headers.get("X-Razorpay-Signature", ""), event)
    return JSONResponse({"ok": ok}, status_code=200 if ok else 400)


# ----------------------------------------------------------------------------- admin + pages
@app.post("/api/admin/refresh")
def admin_refresh(request: Request):
    if not ADMIN_TOKEN or not secrets.compare_digest(request.headers.get("X-Admin-Token", ""), ADMIN_TOKEN):
        raise HTTPException(403)
    if ON_VERCEL:  # a background thread would be frozen with the instance, so run it in the request
        return jobstore.refresh(CFG, ENABLE_LINKEDIN, budget=180)
    threading.Thread(target=jobstore.refresh, args=(CFG, ENABLE_LINKEDIN), daemon=True).start()
    return {"started": True}


@app.get("/api/cron/refresh")
def cron_refresh(request: Request):
    """Vercel Cron (see vercel.json) calls this with "Authorization: Bearer $CRON_SECRET"."""
    if not CRON_SECRET or not secrets.compare_digest(request.headers.get("Authorization", ""), f"Bearer {CRON_SECRET}"):
        raise HTTPException(403)
    # The full refresh runs in GitHub Actions (.github/workflows/refresh.yml), which has no 300 s limit. When it has
    # run in the last 10 hours this only sends the alerts and emails; otherwise it refreshes what fits: the paging
    # career sites stop at ~70 s, descriptions get what's left, and the whole run ends inside Vercel's 300 s.
    if ON_VERCEL and time.time() - jobstore.last_refresh() < 10 * 3600:
        stats = {"skipped": "refreshed in the last 10 hours"}
    else:
        stats = jobstore.refresh(CFG, linkedin=ENABLE_LINKEDIN, budget=150 if ON_VERCEL else None)
    try:
        stats["alerts"] = alerts.send_due(CFG)
    except Exception as e:
        log(f"job alerts failed: {e!r}")
    try:
        stats["telegram"] = growth.send_digest()
    except Exception as e:
        log(f"telegram digest failed: {e!r}")
    try:
        stats["lifecycle"] = lifecycle.send_due()
    except Exception as e:
        log(f"lifecycle emails failed: {e!r}")
    return stats


@app.get("/api/health")
def health():
    return {"ok": True, "jobs": len(jobstore.pool())}


# Where people write to us. One setting, so moving to an address on our own domain is an environment change.
SUPPORT_EMAIL = os.environ.get("SUPPORT_EMAIL", "support@offerava.com")


@app.get("/legal", response_class=HTMLResponse)
def legal():
    page = (HERE / "static" / "legal.html").read_text(encoding="utf-8")
    page = _versioned(page.replace("<!--HEAD-->", growth.HEAD).replace("<!--BAR-->", growth.bar()).replace("<!--CLOSE-->", growth.close()))
    return HTMLResponse(page.replace("support@offerava.com", html.escape(SUPPORT_EMAIL)), headers=SHARED_CACHE)


# The addresses people type, and payment providers' reviews ask for, each lead to their part of /legal.
_LEGAL_PARTS = {"/terms": "terms", "/privacy": "privacy", "/refunds": "refunds", "/refund-policy": "refunds",
                "/delivery": "shipping", "/contact": "contact"}


def _to_legal(part: str):
    return lambda: RedirectResponse(f"/legal#{part}", status_code=301)


for _path, _part in _LEGAL_PARTS.items():
    app.add_api_route(_path, _to_legal(_part), methods=["GET"], include_in_schema=False)


# ----------------------------------------------------------------------------- analytics
class TrackIn(BaseModel):
    path: str = Field(default="", max_length=200)
    ref: str = Field(default="", max_length=300)
    utm: str = Field(default="", max_length=120)


@app.post("/api/track")
def track_pageview(body: TrackIn, request: Request):
    _rate_limit(f"track:{request.client.host if request.client else ''}", limit=300, window=600)
    ref = re.sub(r"^https?://(www\.)?", "", body.ref).split("/")[0]
    host = request.headers.get("host", "")
    track("pageview", visitor=_visitor(request), path=body.path, ref="" if ref == host else ref, utm=body.utm)
    return {"ok": True}


@app.get("/api/admin/orders")
def admin_orders(user=Depends(current_user)):
    """Everything waiting on you: UPI payments to confirm and Resume Fix orders to deliver."""
    _admin(user)
    marks = ",".join("?" * len(payments.SERVICE_PLANS))
    rows = conn().execute(
        "SELECT p.order_id, p.plan, p.amount, p.status, p.payment_id, p.notes, p.created, p.user_id, u.email, u.name, "
        "COALESCE(p.provisional, 0) > 0 AS early, "
        "r.filename FROM payments p JOIN users u ON u.id=p.user_id LEFT JOIN resumes r ON r.user_id=p.user_id "
        f"WHERE p.status='claimed' OR (p.plan IN ({marks}) AND p.status='paid' AND COALESCE(p.delivered, 0)=0) "
        "ORDER BY p.created", tuple(payments.SERVICE_PLANS))
    return {"orders": [{**dict(r), "plan_name": payments.PLANS.get(r["plan"], {}).get("name", r["plan"]),
                        "service": r["plan"] in payments.SERVICE_PLANS} for r in rows],
            "mode": payments.mode(), "upi_id": payments.UPI_ID}


def _service_order(order_id: str):
    row = conn().execute("SELECT p.*, u.email, u.name, u.yoe FROM payments p JOIN users u ON u.id=p.user_id "
                         "WHERE p.order_id=?", (order_id,)).fetchone()
    if not row or row["plan"] not in payments.SERVICE_PLANS or row["status"] != "paid":
        raise HTTPException(404, "No paid Resume Fix order with that id")
    return row


@app.post("/api/admin/orders/{order_id}/kit")
def admin_kit(order_id: str, user=Depends(current_user)):
    """Build the delivery kit: job shortlist + rewrite (Claude) or a paste-in prompt + referral drafts."""
    _admin(user)
    o = _service_order(order_id)
    r = conn().execute("SELECT text, skills FROM resumes WHERE user_id=?", (o["user_id"],)).fetchone()
    if not r or not (r["text"] or "").strip():
        raise HTTPException(400, "This customer has no resume on file")
    with aimeter.on_behalf(o["user_id"], f"fix-{order_id}"):
        k = fulfil.kit(r["text"], o["notes"] or "", o["name"] or "", o["email"], set(json.loads(r["skills"] or "[]")),
                       o["yoe"] or 0, CFG)
    conn().execute("UPDATE payments SET kit=? WHERE order_id=?", (json.dumps(k), order_id))
    return k


class KitIn(BaseModel):
    pasted: str = Field(default="", max_length=60000)    # JSON reply to the paste-in prompt
    resume: dict | None = None                           # or an edited builder-shaped resume
    note: str = Field(default="", max_length=2000)       # personal note shown to the customer


@app.put("/api/admin/orders/{order_id}/kit")
def admin_kit_save(order_id: str, body: KitIn, user=Depends(current_user)):
    _admin(user)
    o = _service_order(order_id)
    k = json.loads(o["kit"] or "{}")
    if not k:
        raise HTTPException(400, "Prepare the kit first")
    if body.pasted.strip():
        try:
            k = fulfil.apply_rewrite(k, fulfil.parse_pasted(body.pasted))
        except ValueError as e:
            raise HTTPException(400, str(e))
    elif body.resume is not None:
        if len(json.dumps(body.resume)) > 200_000:
            raise HTTPException(413, "Resume is too large")
        k["resume"] = body.resume
    k["note"] = body.note.strip()
    conn().execute("UPDATE payments SET kit=? WHERE order_id=?", (json.dumps(k), order_id))
    return k


@app.get("/api/admin/coupons")
def admin_coupons(user=Depends(current_user)):
    _admin(user)
    return {"coupons": payments.coupons(), "plans": list(payments.PUBLIC_PLANS)}


class CouponIn(BaseModel):
    code: str = Field(pattern=r"^[A-Za-z0-9-]{3,24}$")
    pct: int = Field(ge=1, le=100)
    max_uses: int = Field(default=0, ge=0, le=100000)   # 0 = unlimited
    days: float = Field(default=0, ge=0, le=365)        # 0 = never expires
    plans: list[str] = Field(default_factory=list)      # empty = every plan
    note: str = Field(default="", max_length=200)


@app.post("/api/admin/coupons")
def admin_coupon_add(body: CouponIn, user=Depends(current_user)):
    _admin(user)
    try:
        payments.create_coupon(body.code, body.pct, body.max_uses, body.days, body.plans, body.note)
    except Exception:
        raise HTTPException(409, "A code with that name already exists")
    return {"ok": True}


@app.delete("/api/admin/coupons/{code}")
def admin_coupon_delete(code: str, user=Depends(current_user)):
    _admin(user)
    conn().execute("UPDATE coupons SET expires=? WHERE code=?", (time.time() - 1, code.upper()))
    return {"ok": True}


@app.post("/api/admin/orders/{order_id}/{action}")
def admin_order_action(order_id: str, action: str, user=Depends(current_user)):
    _admin(user)
    fn = {"approve": payments.approve, "reject": payments.reject, "delivered": payments.mark_delivered}.get(action)
    if not fn:
        raise HTTPException(404)
    if not fn(order_id):
        raise HTTPException(409, "That order isn't in a state where this applies (already done?)")
    row = conn().execute("SELECT p.plan, p.amount, u.email, u.name FROM payments p JOIN users u ON u.id=p.user_id "
                         "WHERE p.order_id=?", (order_id,)).fetchone()
    first = html.escape((row["name"] or "").split(" ")[0] or "there")
    if action == "approve":
        service = row["plan"] in payments.SERVICE_PLANS
        emailer.send(row["email"], "Payment confirmed, Resume Fix is underway" if service else "Payment confirmed, you're on Pro",
                     f"<p>Hi {first}, we've confirmed your payment of ₹{row['amount'] // 100}. Pro is active on your account.</p>"
                     + ("<p>Your rewritten resume will reach this inbox within 48 hours.</p>" if service else "")
                     + emailer.button(f"{growth.SITE_URL}/my-jobs", "See my matches"))
    elif action == "delivered":
        has_kit = conn().execute("SELECT kit FROM payments WHERE order_id=?", (order_id,)).fetchone()["kit"]
        if has_kit:
            emailer.send(row["email"], "Your Resume Fix is ready",
                         f"<p>Hi {first}, your rewritten resume is ready, along with a shortlist of open jobs that fit "
                         "it and referral messages you can send today.</p>"
                         + emailer.button(f"{growth.SITE_URL}/fix?utm_source=email_fix", "Open my Resume Fix")
                         + "<p style='color:#6b7080'>Load it into the resume builder to download it as a PDF. "
                           "Reply to this email if you'd like any changes.</p>")
    elif action == "reject":
        emailer.send(row["email"], "We couldn't find your UPI payment",
                     f"<p>Hi {first}, we couldn't match the UPI reference you entered to a payment of ₹{row['amount'] // 100}. "
                     "If money left your account, reply to this email with a screenshot of the payment and we'll sort it out.</p>")
    return {"ok": True}


@app.get("/api/admin/users/{user_id}/resume")
def admin_resume(user_id: int, user=Depends(current_user)):
    """Plain text of a customer's resume, for delivering their Resume Fix."""
    _admin(user)
    r = conn().execute("SELECT filename, text FROM resumes WHERE user_id=?", (user_id,)).fetchone()
    if not r:
        raise HTTPException(404, "No resume on file")
    return {"filename": r["filename"], "text": r["text"] or ""}


class GrantIn(BaseModel):
    email: str = Field(max_length=200)
    days: int = Field(ge=1, le=400)
    resumes: int | None = Field(default=None, ge=0, le=200)   # AI resumes; None: one a day, 50 at most
    note: str = Field(default="", max_length=300)


@app.post("/api/admin/grant")
def admin_grant(body: GrantIn, user=Depends(current_user)):
    _admin(user)
    row = conn().execute("SELECT id FROM users WHERE email=?", (body.email.strip().lower(),)).fetchone()
    if not row:
        raise HTTPException(404, "No account with that email. Ask them to sign up first.")
    payments.grant_manual(row["id"], body.days, body.note.strip(), body.resumes)
    return {"ok": True}


def _first_uploaders_paid(n: int = 50) -> dict:
    """Of the first n people (admins excluded) who added a resume, how many paid anything."""
    db = conn()
    admin_ids = {r["id"] for r in db.execute("SELECT id, email FROM users") if r["email"].lower() in ADMIN_EMAILS}
    ids = [r["user_id"] for r in db.execute(
        "SELECT user_id, MIN(ts) t FROM events WHERE kind IN ('resume_upload','resume_built') AND user_id IS NOT NULL "
        "GROUP BY user_id ORDER BY t") if r["user_id"] not in admin_ids][:n]
    paid = {r["user_id"] for r in db.execute("SELECT DISTINCT user_id FROM payments WHERE status='paid' AND amount>0")}
    return {"of": len(ids), "paid": sum(1 for i in ids if i in paid), "target": n}


FUNNEL_STEPS = [("visited", "Visited"), ("uploaded", "Added a resume"), ("searched", "Saw their jobs"),
                ("signed_up", "Created an account"), ("ai", "Wrote an AI resume"), ("applied", "Marked a job applied"),
                ("checkout", "Started checkout"), ("paid", "Paid")]


def _funnel(since: float) -> dict:
    """People, not events, at each step of the flow as it runs today (guest upload first, account later), and the same
    steps per first-touch channel. A person is the browser's visitor id; a signed-in user is joined to theirs through any
    event that carried both, so a guest who uploads, searches and then signs up counts once."""
    db = conn()
    # admins and test accounts (example.com is reserved for tests; prod has a dozen QA sign-ups there)
    admins = {r["id"] for r in db.execute("SELECT id, email FROM users")
              if r["email"].lower() in ADMIN_EMAILS or r["email"].lower().endswith("@example.com")}
    # first touch and user->visitor links look back a quarter before the window, not over all time: the scan stays
    # bounded as events grow (a visitor whose first visit is older than that is credited to their earliest one in range)
    back = since - 90 * 86400
    u2v: dict[int, str] = {}
    for r in db.execute("SELECT user_id, visitor FROM events WHERE ts>=? AND user_id IS NOT NULL AND visitor!='' "
                        "ORDER BY ts", (back,)):
        u2v.setdefault(r["user_id"], r["visitor"])
    first: dict[str, str] = {}  # visitor -> channel of their first pageview: utm_source, else the referring site
    for r in db.execute("SELECT visitor, utm, ref FROM events WHERE ts>=? AND kind='pageview' AND visitor!='' ORDER BY ts",
                        (back,)):
        if r["visitor"] not in first:
            first[r["visitor"]] = (r["utm"] or "").lower().split(" / ")[0].strip() or r["ref"] or "direct"

    admin_v = {u2v[i] for i in admins if i in u2v}

    def who(visitor: str, uid) -> str | None:
        if uid in admins or (visitor and visitor in admin_v):
            return None
        # a signed-in user is one person whichever browser the event came from
        return (u2v.get(uid) if uid else None) or visitor or (f"u{uid}" if uid else None)

    steps: dict[str, set] = {k: set() for k, _ in FUNNEL_STEPS}
    kinds = {"pageview": "visited", "resume_upload": "uploaded", "resume_built": "uploaded", "search": "searched",
             "ai_resume": "ai", "checkout_start": "checkout"}
    for r in db.execute(f"SELECT kind, visitor, user_id FROM events WHERE ts>=? AND kind IN ({','.join('?' * len(kinds))})",
                        (since, *kinds)):
        p = who(r["visitor"], r["user_id"])
        if p and not (r["kind"] == "pageview" and p.startswith("u")):
            steps[kinds[r["kind"]]].add(p)
    for r in db.execute("SELECT id FROM users WHERE created>=?", (since,)):
        if (p := who("", r["id"])):
            steps["signed_up"].add(p)
    # anyone who got as far as applying, including those who moved on to an interview, offer or rejection
    for r in db.execute("SELECT DISTINCT user_id FROM tracker WHERE status IN ('applied','interview','offer','rejected') "
                        "AND updated>=?", (since,)):
        if (p := who("", r["user_id"])):
            steps["applied"].add(p)
    for r in db.execute("SELECT DISTINCT user_id FROM payments WHERE status='paid' AND amount>0 AND created>=?", (since,)):
        if (p := who("", r["user_id"])):
            steps["paid"].add(p)
    by: dict[str, dict] = {}
    for k, people in steps.items():
        for p in people:
            ch = first.get(p, "unknown")
            by.setdefault(ch, {key: 0 for key, _ in FUNNEL_STEPS})[k] += 1
    channels = sorted(({"name": ch, **v} for ch, v in by.items()), key=lambda r: (-r["visited"], -r["uploaded"]))[:15]
    return {"steps": [{"key": k, "label": l, "n": len(steps[k])} for k, l in FUNNEL_STEPS], "channels": channels}


_BOT_UA = re.compile(r"bot|crawl|spider|slurp|preview|monitor|curl|wget|python|headless|facebookexternalhit|whatsapp|"
                     r"go-http-client|axios|okhttp|java/|libwww|httpclient|node-fetch|undici", re.I)


def _seo_hit(request: Request) -> None:
    """The server-rendered pages run none of the app's JS, so they log their own view (people only, not crawlers)."""
    ua = request.headers.get("user-agent", "")
    if not ua or _BOT_UA.search(ua):
        return
    try:  # a person reads a few pages a minute; a loop past that would only bloat the events table
        _rate_limit(f"seo:{request.client.host if request.client else ''}", limit=30, window=600)
    except HTTPException:
        return
    ref = re.sub(r"^https?://(www\.)?", "", request.headers.get("referer", "")).split("/")[0]
    if ref == request.headers.get("host", ""):
        ref = ""
    try:
        track("seo_view", path=request.url.path[:200], ref=ref)
    except Exception as e:  # analytics never breaks a page
        log(f"seo_view: {e}")


@app.get("/api/admin/stats")
def admin_stats(days: int = 30, user=Depends(current_user)):
    if not is_admin(user):
        raise HTTPException(403, "Admins only")
    days = max(1, min(days, 365))
    db, now = conn(), time.time()
    since = now - days * 86400

    def count(sql, *args):
        return db.execute(sql, args).fetchone()[0] or 0

    usd = "plan IN (" + ",".join(f"'{p}'" for p in payments.USD_PLANS) + ")"  # our own plan ids, not user input

    def window(d):
        t = now - d * 86400
        return {
            "visitors": count("SELECT COUNT(DISTINCT visitor) FROM events WHERE kind='pageview' AND visitor!='' AND ts>=?", t),
            "pageviews": count("SELECT COUNT(*) FROM events WHERE kind='pageview' AND ts>=?", t),
            "signups": count("SELECT COUNT(*) FROM users WHERE created>=?", t),
            "uploads": count("SELECT COUNT(DISTINCT user_id) FROM events WHERE kind IN ('resume_upload','resume_built') AND ts>=?", t),
            "applied": count("SELECT COUNT(DISTINCT user_id) FROM events WHERE kind='applied' AND ts>=?", t),
            "tailors": count("SELECT COUNT(*) FROM events WHERE kind='tailor' AND ts>=?", t),
            "checkouts": count("SELECT COUNT(DISTINCT user_id) FROM events WHERE kind='checkout_start' AND ts>=?", t),
            "buyers": count("SELECT COUNT(DISTINCT user_id) FROM payments WHERE status='paid' AND created>=?", t),
            "revenue": count(f"SELECT SUM(amount) FROM payments WHERE status='paid' AND {usd} AND created>=?", t),
        }

    daily: dict[str, dict] = {}
    for r in db.execute(f"SELECT {ist_day('ts')} d, COUNT(DISTINCT visitor) n FROM events "
                        "WHERE kind='pageview' AND ts>=? GROUP BY d", (since,)):
        daily.setdefault(r["d"], {})["visitors"] = r["n"]
    for r in db.execute(f"SELECT {ist_day('created')} d, COUNT(*) n FROM users WHERE created>=? GROUP BY d", (since,)):
        daily.setdefault(r["d"], {})["signups"] = r["n"]
    for r in db.execute(f"SELECT {ist_day('created')} d, SUM(amount) n FROM payments "
                        f"WHERE status='paid' AND {usd} AND created>=? GROUP BY d", (since,)):
        daily.setdefault(r["d"], {})["revenue"] = r["n"]
    series = []
    for i in range(days - 1, -1, -1):
        d = time.strftime("%Y-%m-%d", time.gmtime(now + 19800 - i * 86400))
        x = daily.get(d, {})
        series.append({"date": d, "visitors": x.get("visitors", 0), "signups": x.get("signups", 0),
                       "revenue": x.get("revenue", 0)})

    def top(col):
        return [dict(r) for r in db.execute(
            f"SELECT {col} AS name, COUNT(DISTINCT visitor) AS visitors FROM events "
            f"WHERE kind='pageview' AND ts>=? AND {col}!='' GROUP BY {col} ORDER BY visitors DESC LIMIT 8", (since,))]

    ai_cost = aimeter.report(since)
    sales = [dict(r) for r in db.execute(f"SELECT amount, status FROM payments WHERE status IN ('paid','refunded') AND {usd} "
                                         "AND amount>0 AND gateway='dodo' AND created>=?", (since,))]
    ai_cost["fees"] = sum(payments.fees(s["amount"], s["status"] == "refunded") for s in sales) / 100
    ai_cost["kept"] = sum(s["amount"] for s in sales if s["status"] == "paid") / 100 - ai_cost["fees"] - ai_cost["spent"]

    def ai_since(p):  # whether a pass can still be refunded (legal.html#refunds): AI resumes written since it was paid
        return count("SELECT COUNT(*) FROM ai_resumes WHERE user_id=? AND created>=? AND status!='failed'",
                     p["user_id"], p["paid_at"]) if p["paid_at"] else None

    return {
        "today": window(1), "week": window(7), "period": window(days), "days": days, "series": series,
        "referrers": top("ref"), "pages": top("path"),
        "payments": [{**dict(r), "currency": payments.currency(r["plan"]), "ai_since": ai_since(r)} for r in db.execute(
            "SELECT p.created, p.plan, p.amount, p.status, p.user_id, p.paid_at, u.email FROM payments p JOIN users u ON u.id=p.user_id "
            "ORDER BY p.created DESC LIMIT 12")],
        "recent_users": [dict(r) for r in db.execute(
            "SELECT email, created, pro_until FROM users ORDER BY created DESC LIMIT 10")],
        "totals": {"users": count("SELECT COUNT(*) FROM users"),
                   "pro": count("SELECT COUNT(*) FROM users WHERE pro_until>?", now),
                   "revenue": count(f"SELECT SUM(amount) FROM payments WHERE status='paid' AND {usd}"),
                   "revenue_inr": count(f"SELECT SUM(amount) FROM payments WHERE status='paid' AND NOT {usd}"),
                   "waitlist": count("SELECT COUNT(DISTINCT user_id) FROM events WHERE kind='pass_notify'")},
        "first_uploaders": _first_uploaders_paid(),
        "funnel": _funnel(since), "ai": ai_cost,
        "seo_pages": [dict(r) for r in db.execute(
            "SELECT path AS name, COUNT(*) AS n FROM events WHERE kind='seo_view' AND ts>=? "
            "GROUP BY path ORDER BY n DESC LIMIT 12", (since,))],
        "seo_views": count("SELECT COUNT(*) FROM events WHERE kind='seo_view' AND ts>=?", since),
        "company_searches": [dict(r) for r in db.execute(
            "SELECT LOWER(path) AS name, COUNT(*) AS n FROM events WHERE kind='company_search' AND ts>=? "
            "GROUP BY LOWER(path) ORDER BY n DESC LIMIT 10", (since,))],
        "pending": count("SELECT COUNT(*) FROM payments WHERE status='claimed'"),
    }


# ----------------------------------------------------------------------------- public SEO pages
@app.get("/jobs", response_class=HTMLResponse)
def seo_index(request: Request):
    _seo_hit(request)
    return _versioned(growth.render_page(None))


@app.get("/jobs/{slug}", response_class=HTMLResponse)
def seo_page(slug: str, request: Request):
    if slug not in growth.categories():
        raise HTTPException(404)
    _seo_hit(request)
    return _versioned(growth.render_page(slug))


@app.get("/h1b", response_class=HTMLResponse)
def seo_h1b_index(request: Request):
    _seo_hit(request)
    return _versioned(growth.render_h1b_index())


@app.get("/h1b/{slug}", response_class=HTMLResponse)
def seo_h1b_company(slug: str, request: Request):
    if slug not in growth.h1b_companies():
        raise HTTPException(404)
    _seo_hit(request)
    return _versioned(growth.render_h1b_company(slug))


@app.get("/sitemap.xml")
def sitemap():
    return Response(growth.sitemap(), media_type="application/xml")


@app.get("/robots.txt", response_class=PlainTextResponse)
def robots():
    return f"User-agent: *\nAllow: /\nDisallow: /api/\nSitemap: {growth.SITE_URL}/sitemap.xml\n"


def _short_title(t: str) -> str:
    """A title short enough to sit inside a bubble: "GPU Verification Engineer - AI SoC Development" -> "GPU Verification
    Engineer". Empty when it can't be made short, or reads like an internal code ("IN_Associate_Automation...")."""
    t = re.sub(r"\s*\([^)]*\)?", "", t or "").strip()
    if "_" in t:
        return ""
    if len(t) > 30:
        t = re.split(r"\s+[-–—|]\s+|,\s+|\s+/\s+", t, maxsplit=1)[0].strip()
    return t if 3 < len(t) <= 30 else ""


# A fictional new grad the landing page scores today's openings against, so its orbit shows real jobs at real
# distances without anyone's resume. The page says it's a sample.
SAMPLE_RESUME = """Maya Chen
maya.chen@example.com | github.com/mayachen-sample | linkedin.com/in/mayachen-sample
Education
University of Michigan, B.S. Computer Science, May 2026, GPA 3.7
Experience
Software Engineering Intern, Fintech startup, New York, NY (May 2025 - Aug 2025)
- Built a React and TypeScript dashboard for payment disputes; cut review time from 6 minutes to 50 seconds
- Wrote REST APIs in Python (FastAPI) backed by PostgreSQL; added tests that caught 3 production bugs
Research Assistant, Michigan HCI Lab (Jan 2025 - Apr 2025)
- Analyzed 40,000 survey responses in Python with pandas and SQL
Projects
- Course planner: Next.js, Node.js, PostgreSQL, deployed on AWS; 1,200 students used it in its first term
- Distributed key-value store in Go for a systems course
Skills
Python, JavaScript, TypeScript, React, Next.js, Node.js, SQL, PostgreSQL, AWS, Docker, Git, Go, pandas"""


@app.get("/api/sample")
def sample(response: Response):
    """For the landing page: today's entry-level openings, each scored against a sample new grad's resume by the same
    scorer everyone gets, with the link to its posting on the employer's own site, and the live counts of what was read
    and what was left out. No descriptions."""
    response.headers.update(SHARED_CACHE)
    text = SAMPLE_RESUME
    skills = set(extract_skills(text))
    # The last three weeks' openings for the roles this sample would search for, best fits first, one per company;
    # a few weaker fits too, so the list shows a spread of scores.
    roles = ["Software Engineer", "Full Stack Developer", "Frontend Developer", "Backend Developer", "Data Analyst"]
    since = time.strftime("%Y-%m-%d", time.gmtime(time.time() - 21 * 86400))
    # Each card on the page links to its posting, and the page says that's on the employer's own site: so not the
    # remote-job boards, which link to their own copy.
    fresh = [j for j in jobstore.pool() if (j.posted or "") >= since and livesearch.title_match(j.title, roles)
             and j.source not in ("RemoteOK", "Remotive")
             and not re.search(r"senior|lead|staff|principal|manager|\bii+\b|\b[2-9]\b", j.title, re.I)
             and _short_title(j.title)]
    scored = sorted(((resumeai.score(text, skills, 0, j), j) for j in fresh), key=lambda sj: -sj[0]["score"])
    picks, seen = [], set()
    for s, j in scored[:200] + scored[len(scored) // 2:]:
        if j.company not in seen and len(picks) < (11 if len(picks) < 11 else 16):
            seen.add(j.company)
            picks.append((s, j))
    out = []
    for s, j in sorted(picks, key=lambda sj: -sj[0]["score"])[:16]:
        title = _short_title(j.title)
        pot = resumeai.potential(text, skills, 0, j, s)
        metro = livesearch.city_of(j.location)
        out.append({"key": j.key, "title": title, "full": re.sub(r"\s+", " ", j.title).strip()[:120],
                    "url": j.url if re.match(r"https?://", j.url or "") else "",
                    "company": j.company[:40], "domain": _domain_of(j.company, j.url), "where": metro[0] if metro else
                    ("Remote" if livesearch.workplace(j) == "remote" else j.location.split(",")[0][:24]),
                    "posted": (j.posted or "")[:10], "source": livesearch.source_label(j),
                    "salary": j.extra.get("salary", ""), "sponsor": j.extra.get("sponsor", ""), "h1b": h1b.for_job(j),
                    "score": s["score"], "after": pot["score"],
                    "parts": s["parts"], "after_parts": pot["parts"], "matched": s["matched"][:6],
                    "missing": s["missing"][:4], "can_add": pot["can_add"][:4]})
    every = jobstore.pool_all()
    day = time.time() - 86400
    new_today = sum(1 for j in every if (j.extra.get("first_seen") or 0) > day)
    # Open jobs whose employer had new H-1B petitions approved in the latest fiscal year USCIS has published, leaving out
    # postings that themselves say no sponsorship (or citizens only): the home page's count for F-1 / OPT students.
    rec: dict[str, dict | None] = {}
    sponsor_cos: set[str] = set()
    sponsor_jobs = closed = 0
    for j in every:
        if j.extra.get("sponsor") in ("no", "citizen"):
            closed += 1
            continue
        if j.company not in rec:
            rec[j.company] = h1b.record(j.company)
        r = rec[j.company] if h1b.trusted(j) else None
        if r and r["fy"] == h1b.LATEST_FY and r["new"]:
            sponsor_jobs += 1
            sponsor_cos.add(j.company)
    return {"jobs": out, "resume": "sample", "stats": {
        "h1b_jobs": sponsor_jobs, "h1b_companies": len(sponsor_cos), "no_sponsor": closed, "h1b_fy": h1b.LATEST_FY,
        "jobs": len(every), "companies": len({j.company for j in every}),
        # On a pool's first day everything is "new"; the number only means something once there's a yesterday.
        "new_today": new_today if new_today < len(every) * .5 else None,
        "with_pay": sum(1 for j in every if j.extra.get("salary")),
        "left_out": jobstore.left_out()}}


PNG_SIGNATURE = bytes([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A])
NO_LOGO = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=")
_LOGO_DOMAIN = re.compile(r"(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}")


@app.get("/api/logo")
def logo(d: str = Query("", max_length=100)):
    """A company's logo from the same origin, for anything that has to read its pixels (Google's favicon service sends no
    CORS header). Unknown sites get a 16 px globe back from Google: that's a 1 px image here,
    and the card keeps the company's initials. The CDN keeps each answer for a month."""
    d = d.strip().lower()
    if not _LOGO_DOMAIN.fullmatch(d):
        raise HTTPException(400, "Not a domain")
    try:
        r = requests.get("https://www.google.com/s2/favicons", params={"domain": d, "sz": 128}, timeout=5)
        img = r.content if r.ok and r.headers.get("content-type", "").startswith("image/png") else b""
    except requests.RequestException:
        img = b""
    width = int.from_bytes(img[16:20], "big") if img[:8] == PNG_SIGNATURE and len(img) < 300_000 else 0
    cache = {"Cache-Control": "public, max-age=604800, s-maxage=2592000"}
    if width <= 16:
        return Response(NO_LOGO, media_type="image/png", headers={"Cache-Control": "public, max-age=86400, s-maxage=604800"})
    return Response(img, media_type="image/png", headers=cache)


def _analytics_snippet() -> str:
    """Optional third-party analytics, switched on by env vars."""
    out = []
    if cid := os.environ.get("CLARITY_ID"):  # Microsoft Clarity: free heatmaps + session recordings
        out.append("<script>(function(c,l,a,r,i,t,y){c[a]=c[a]||function(){(c[a].q=c[a].q||[]).push(arguments)};"
                   "t=l.createElement(r);t.async=1;t.src='https://www.clarity.ms/tag/'+i;y=l.getElementsByTagName(r)[0];"
                   f"y.parentNode.insertBefore(t,y);}})(window,document,'clarity','script',{json.dumps(cid)});</script>")
    if tok := os.environ.get("CF_ANALYTICS_TOKEN"):  # Cloudflare Web Analytics: free, cookieless
        beacon = json.dumps({"token": tok}).replace('"', "&quot;")
        out.append(f'<script defer src="https://static.cloudflareinsights.com/beacon.min.js" data-cf-beacon="{beacon}"></script>')
    return "\n".join(out)


def _versioned(page: str) -> str:
    """Stamp each /static/ file the page names with a hash of its contents (?v=...). vercel.json lets browsers and the
    CDN keep stamped files for a year, and a deploy that changes a file changes its stamp. Fonts named from inside a
    stylesheet aren't stamped but are kept for a year too: give a changed font a new file name."""
    def stamp(m: re.Match) -> str:
        f = HERE / "static" / m.group(1)
        return f"{m.group(0)}?v={hashlib.md5(f.read_bytes()).hexdigest()[:10]}" if f.is_file() else m.group(0)
    return re.sub(r"/static/([\w./-]+\.(?:js|css|woff2))(?=[\"'])", stamp, page)


_INDEX = _versioned((HERE / "static" / "index.html").read_text(encoding="utf-8")
                    .replace("<!--ANALYTICS-->", _analytics_snippet())
                    .replace("<!--OG-->", f'<link rel="canonical" href="{growth.SITE_URL}/">'
                             + growth.og_tags("Offerava · Tech jobs where H-1Bs get approved, for F-1 and OPT students", growth.OG_DESC,
                                              growth.SITE_URL + "/")))


# The stamps already on the landing page's passport when it opens: the employers with the most new H-1B approvals.
_STAMPS = [{"name": c["name"], "h1b": {"fy": c["fy"], "new": c["new"]}} for c in h1b.ranked()[:4]]

# The app's screens, each at its own address (static/index.html's OO.APP). The public ones are their own page for
# search engines; the rest (behind a login, or one-off links) point them at the home page.
APP_PATHS = {"my-jobs", "start", "companies", "drives", "reset", "verify", "login", "signup", "tracker", "builder",
             "billing", "settings", "admin", "fix", "resumes", "resume", "matches"}
PUBLIC_PATHS = {"start", "companies", "drives"}


@app.get("/{path:path}")
def spa(path: str):
    if path.startswith("api/"):
        raise HTTPException(404)
    path = path.strip("/")
    # What the landing page would otherwise ask the API for before it could draw anything. Nothing here is about the
    # visitor, so the page stays the same for everyone and the CDN can serve it (a deploy clears the CDN's copy).
    cfg = public_config()
    boot = json.dumps({"config": cfg, "plans": _plans(None), "h1b": _STAMPS}, separators=(",", ":")).replace("<", "\\u003c")
    page = _INDEX.replace("<!--BOOT-->", f"<script>window.OO_BOOT={boot}</script>")
    if path in PUBLIC_PATHS:
        page = page.replace(f'<link rel="canonical" href="{growth.SITE_URL}/">',
                            f'<link rel="canonical" href="{growth.SITE_URL}/{path}">', 1)
    # anything else is not a page: the app still draws (its home page), but crawlers and links see a 404
    status = 200 if path in APP_PATHS or not path else 404
    # with the database down the page is drawn without its numbers: not one for the CDN to keep
    return HTMLResponse(page, status_code=status, headers={"Cache-Control": "no-store"} if cfg["db_down"] else SHARED_CACHE)
