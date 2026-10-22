"""HireOrbit web app: accounts, resume upload/builder, instant job matching, Razorpay billing.

Run locally:   uvicorn server:app --reload
Env vars:      see .env.example
"""
import hashlib
import io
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

from fastapi import Depends, FastAPI, File, HTTPException, Request, Response, UploadFile
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, PlainTextResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

import growth
import jobstore
import payments
from db import conn, track
from scorer import rank
from skills import extract_skills
from sources import log

HERE = Path(__file__).parent
CFG = json.loads((HERE / "config.json").read_text(encoding="utf-8"))
FREE_LIMIT = int(os.environ.get("FREE_MATCHES", "5"))
REFRESH_HOURS = float(os.environ.get("REFRESH_HOURS", "6"))
ENABLE_LINKEDIN = os.environ.get("ENABLE_LINKEDIN", "0") == "1"
SECURE_COOKIES = os.environ.get("SECURE_COOKIES", "0") == "1"
ADMIN_TOKEN = os.environ.get("ADMIN_TOKEN", "")
ADMIN_EMAILS = {e.strip().lower() for e in os.environ.get("ADMIN_EMAILS", "").split(",") if e.strip()}
SESSION_DAYS = 30
MAX_UPLOAD = 5 * 1024 * 1024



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
        time.sleep(300)


@asynccontextmanager
async def lifespan(_app):
    conn()
    if os.environ.get("DISABLE_SCHEDULER") != "1":
        threading.Thread(target=_scheduler, daemon=True).start()
    yield


app = FastAPI(title="HireOrbit", docs_url=None, redoc_url=None, lifespan=lifespan)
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


@app.post("/api/signup")
def signup(body: SignupIn, request: Request, response: Response):
    _rate_limit(f"signup:{request.client.host if request.client else ''}")
    email = body.email.strip().lower()
    if not EMAIL_RX.match(email):
        raise HTTPException(400, "Enter a valid email")
    try:
        cur = conn().execute("INSERT INTO users(email, name, pw_hash, created) VALUES(?,?,?,?)",
                             (email, body.name.strip(), _hash_pw(body.password), time.time()))
    except Exception:
        raise HTTPException(409, "An account with this email already exists")
    _start_session(response, cur.lastrowid)
    track("signup", visitor=_visitor(request), user_id=cur.lastrowid)
    return {"ok": True}


@app.post("/api/login")
def login(body: LoginIn, request: Request, response: Response):
    email = body.email.strip().lower()
    _rate_limit(f"login:{email}")
    row = conn().execute("SELECT * FROM users WHERE email=?", (email,)).fetchone()
    if not row or not _check_pw(body.password, row["pw_hash"]):
        raise HTTPException(401, "Wrong email or password")
    _start_session(response, row["id"])
    return {"ok": True}


@app.post("/api/logout")
def logout(request: Request, response: Response):
    if t := request.cookies.get("sid"):
        conn().execute("DELETE FROM sessions WHERE token=?", (_tok_hash(t),))
    response.delete_cookie("sid", path="/")
    return {"ok": True}


@app.get("/api/me")
def me(user=Depends(current_user)):
    r = conn().execute("SELECT filename, skills, updated FROM resumes WHERE user_id=?", (user["id"],)).fetchone()
    return {
        "email": user["email"], "name": user["name"], "yoe": user["yoe"],
        "pro": is_pro(user), "pro_until": user["pro_until"],
        "resume": {"filename": r["filename"], "skills": json.loads(r["skills"] or "[]"),
                   "updated": r["updated"]} if r and r["skills"] else None,
        "free_limit": FREE_LIMIT, "admin": is_admin(user),
    }


class SettingsIn(BaseModel):
    yoe: float = Field(ge=0, le=40)
    name: str = Field(default="", max_length=100)


@app.patch("/api/settings")
def settings(body: SettingsIn, user=Depends(current_user)):
    conn().execute("UPDATE users SET yoe=?, name=? WHERE id=?", (body.yoe, body.name.strip(), user["id"]))
    return {"ok": True}


# ----------------------------------------------------------------------------- resume
def _save_resume(user_id: int, filename: str, text: str, builder: str | None = None) -> list[str]:
    skills = sorted(extract_skills(text))
    db = conn()
    db.execute("""INSERT INTO resumes(user_id, filename, text, skills, builder, updated) VALUES(?,?,?,?,?,?)
                  ON CONFLICT(user_id) DO UPDATE SET filename=excluded.filename, text=excluded.text,
                  skills=excluded.skills, updated=excluded.updated,
                  builder=COALESCE(excluded.builder, resumes.builder)""",
               (user_id, filename, text, json.dumps(skills), builder, time.time()))
    return skills


@app.post("/api/resume")
async def upload_resume(file: UploadFile = File(...), user=Depends(current_user)):
    data = await file.read(MAX_UPLOAD + 1)
    if len(data) > MAX_UPLOAD:
        raise HTTPException(413, "File too large (max 5 MB)")
    name = (file.filename or "resume").lower()
    try:
        if name.endswith(".pdf"):
            from pypdf import PdfReader
            text = "\n".join(p.extract_text() or "" for p in PdfReader(io.BytesIO(data)).pages)
        elif name.endswith(".docx"):
            from docx import Document
            text = "\n".join(p.text for p in Document(io.BytesIO(data)).paragraphs)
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
    skills = _save_resume(user["id"], file.filename or "resume", text)
    track("resume_upload", user_id=user["id"])
    return {"skills": skills}


class BuilderIn(BaseModel):
    data: dict
    use_for_matching: bool = True


def _builder_text(d: dict) -> str:
    """Flatten builder JSON into plain text for skill extraction."""
    out = []

    def walk(x):
        if isinstance(x, dict):
            for v in x.values():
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
    r = conn().execute("SELECT builder FROM resumes WHERE user_id=?", (user["id"],)).fetchone()
    return {"data": json.loads(r["builder"]) if r and r["builder"] else None}


@app.put("/api/builder")
def put_builder(body: BuilderIn, user=Depends(current_user)):
    raw = json.dumps(body.data)
    if len(raw) > 200_000:
        raise HTTPException(413, "Resume is too large")
    if body.use_for_matching:
        skills = _save_resume(user["id"], "Built with HireOrbit", _builder_text(body.data), raw)
        track("resume_built", user_id=user["id"])
    else:
        conn().execute("""INSERT INTO resumes(user_id, builder, updated) VALUES(?,?,?)
                          ON CONFLICT(user_id) DO UPDATE SET builder=excluded.builder""",
                       (user["id"], raw, time.time()))
        skills = None
    return {"ok": True, "skills": skills}


# ----------------------------------------------------------------------------- matches
@app.get("/api/matches")
def matches(user=Depends(current_user)):
    r = conn().execute("SELECT skills FROM resumes WHERE user_id=?", (user["id"],)).fetchone()
    pool = jobstore.pool()
    meta = {"pool_size": len(pool), "last_refresh": jobstore.last_refresh(), "pro": is_pro(user)}
    if not r or not r["skills"]:
        return {**meta, "need_resume": True, "jobs": [], "locked": 0}

    t0 = time.perf_counter()
    ranked = rank(pool, set(json.loads(r["skills"])), CFG, yoe=user["yoe"], limit=300)
    db = conn()
    seen = {row["job_key"] for row in db.execute("SELECT job_key FROM seen WHERE user_id=?", (user["id"],))}

    visible = ranked if is_pro(user) else ranked[:FREE_LIMIT]
    jobs = [{
        "key": s.job.key, "score": s.score, "new": s.job.key not in seen,
        "title": s.job.title, "company": s.job.company, "location": s.job.location,
        "posted": s.job.posted[:10], "source": s.job.source, "url": s.job.url,
        "min_years": s.min_years, "matched": s.matched, "missing": s.missing, "reasons": s.reasons,
        "parts": s.parts,
    } for s in visible]
    db.executemany("INSERT OR IGNORE INTO seen(user_id, job_key) VALUES(?,?)",
                   [(user["id"], j["key"]) for j in jobs])

    # Skill gaps across the user's strong matches (computed from all, shown to everyone as a teaser).
    gaps: dict[str, int] = defaultdict(int)
    for s in ranked:
        if s.score >= 50:
            for k in s.missing:
                gaps[k] += 1
    return {
        **meta, "jobs": jobs,
        "locked": len(ranked) - len(visible),
        "locked_scores": [s.score for s in ranked[len(visible):len(visible) + 6]],
        "total": len(ranked), "strong": sum(1 for s in ranked if s.score >= 70),
        "gaps": sorted(gaps.items(), key=lambda kv: -kv[1])[:14],
        "ms": round((time.perf_counter() - t0) * 1000),
    }


@app.get("/api/stats")
def public_stats():
    pool = jobstore.pool()
    return {"jobs": len(pool), "companies": len({j.company for j in pool}),
            "last_refresh": jobstore.last_refresh()}


# ----------------------------------------------------------------------------- billing
@app.get("/api/plans")
def plans():
    return {"mode": payments.mode(), "free_limit": FREE_LIMIT,
            "plans": [{"id": k, **v} for k, v in payments.PLANS.items()]}


class OrderIn(BaseModel):
    plan: str


@app.post("/api/billing/order")
def order(body: OrderIn, user=Depends(current_user)):
    if body.plan not in payments.PLANS:
        raise HTTPException(400, "Unknown plan")
    if payments.mode() == "disabled":
        raise HTTPException(503, "Payments aren't set up yet")
    _rate_limit(f"order:{user['id']}", limit=20)
    o = payments.create_order(user["id"], body.plan)
    track("checkout_start", user_id=user["id"], utm=body.plan, amount=o["amount"])
    return {**o, "email": user["email"], "name": user["name"]}


class VerifyIn(BaseModel):
    razorpay_order_id: str
    razorpay_payment_id: str = ""
    razorpay_signature: str = ""


@app.post("/api/billing/verify")
def verify(body: VerifyIn, user=Depends(current_user)):
    if not payments.verify(user["id"], body.razorpay_order_id, body.razorpay_payment_id, body.razorpay_signature):
        raise HTTPException(400, "Payment could not be verified")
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
    threading.Thread(target=jobstore.refresh, args=(CFG, ENABLE_LINKEDIN), daemon=True).start()
    return {"started": True}


@app.get("/api/health")
def health():
    return {"ok": True, "jobs": len(jobstore.pool())}


@app.get("/legal")
def legal():
    return FileResponse(HERE / "static" / "legal.html")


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


@app.get("/api/admin/stats")
def admin_stats(days: int = 30, user=Depends(current_user)):
    if not is_admin(user):
        raise HTTPException(403, "Admins only")
    days = max(1, min(days, 365))
    db, now = conn(), time.time()
    since = now - days * 86400

    def count(sql, *args):
        return db.execute(sql, args).fetchone()[0] or 0

    def window(d):
        t = now - d * 86400
        return {
            "visitors": count("SELECT COUNT(DISTINCT visitor) FROM events WHERE kind='pageview' AND visitor!='' AND ts>=?", t),
            "pageviews": count("SELECT COUNT(*) FROM events WHERE kind='pageview' AND ts>=?", t),
            "signups": count("SELECT COUNT(*) FROM users WHERE created>=?", t),
            "uploads": count("SELECT COUNT(DISTINCT user_id) FROM events WHERE kind IN ('resume_upload','resume_built') AND ts>=?", t),
            "checkouts": count("SELECT COUNT(DISTINCT user_id) FROM events WHERE kind='checkout_start' AND ts>=?", t),
            "buyers": count("SELECT COUNT(DISTINCT user_id) FROM payments WHERE status='paid' AND created>=?", t),
            "revenue": count("SELECT SUM(amount) FROM payments WHERE status='paid' AND created>=?", t),
        }

    ist = "'unixepoch','+5 hours','+30 minutes'"
    daily: dict[str, dict] = {}
    for r in db.execute(f"SELECT date(ts,{ist}) d, COUNT(DISTINCT visitor) n FROM events "
                        "WHERE kind='pageview' AND ts>=? GROUP BY d", (since,)):
        daily.setdefault(r["d"], {})["visitors"] = r["n"]
    for r in db.execute(f"SELECT date(created,{ist}) d, COUNT(*) n FROM users WHERE created>=? GROUP BY d", (since,)):
        daily.setdefault(r["d"], {})["signups"] = r["n"]
    for r in db.execute(f"SELECT date(created,{ist}) d, SUM(amount) n FROM payments "
                        "WHERE status='paid' AND created>=? GROUP BY d", (since,)):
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

    return {
        "today": window(1), "week": window(7), "period": window(days), "days": days, "series": series,
        "referrers": top("ref"), "campaigns": top("utm"), "pages": top("path"),
        "payments": [dict(r) for r in db.execute(
            "SELECT p.created, p.plan, p.amount, p.status, u.email FROM payments p JOIN users u ON u.id=p.user_id "
            "ORDER BY p.created DESC LIMIT 12")],
        "recent_users": [dict(r) for r in db.execute(
            "SELECT email, created, pro_until FROM users ORDER BY created DESC LIMIT 10")],
        "totals": {"users": count("SELECT COUNT(*) FROM users"),
                   "pro": count("SELECT COUNT(*) FROM users WHERE pro_until>?", now),
                   "revenue": count("SELECT SUM(amount) FROM payments WHERE status='paid'")},
    }


# ----------------------------------------------------------------------------- public SEO pages
@app.get("/jobs", response_class=HTMLResponse)
def seo_index():
    return growth.render_page(None)


@app.get("/jobs/{slug}", response_class=HTMLResponse)
def seo_page(slug: str):
    if slug not in growth.categories():
        raise HTTPException(404)
    return growth.render_page(slug)


@app.get("/sitemap.xml")
def sitemap():
    return Response(growth.sitemap(), media_type="application/xml")


@app.get("/robots.txt", response_class=PlainTextResponse)
def robots():
    return f"User-agent: *\nAllow: /\nDisallow: /api/\nSitemap: {growth.SITE_URL}/sitemap.xml\n"


@app.get("/api/sample")
def sample():
    """A few fresh entry-level titles for the landing page carousel (no descriptions, no URLs)."""
    pool = sorted(jobstore.pool(), key=lambda j: j.posted or "", reverse=True)
    out, seen = [], set()
    for j in pool:
        if j.company in seen or not re.search(r"engineer|developer|sde", j.title, re.I):
            continue
        if re.search(r"senior|lead|staff|principal|manager", j.title, re.I):
            continue
        seen.add(j.company)
        out.append({"title": j.title[:60], "company": j.company[:40], "location": j.location[:40],
                    "skills": j.extra.get("skills", [])[:4]})
        if len(out) == 12:
            break
    return {"jobs": out}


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


_INDEX = (HERE / "static" / "index.html").read_text(encoding="utf-8").replace("<!--ANALYTICS-->", _analytics_snippet())


@app.get("/{path:path}")
def spa(path: str):
    if path.startswith("api/"):
        raise HTTPException(404)
    return HTMLResponse(_INDEX, headers={"Cache-Control": "no-cache"})
