"""What stands between the site and abuse: how often one visitor may ask, and what a browser may run on our pages.

Rate limits are counted in the database, so every server sees the same count: Vercel runs several, and each starts
from nothing. The busy read-only routes count in memory only, because a database write per page view costs more than
it protects.
"""
import base64
import hashlib
import hmac
import ipaddress
import os
import re
import secrets
import threading
import time

from fastapi import HTTPException, Request

from db import conn
from sources import log

ON_VERCEL = bool(os.environ.get("VERCEL"))

# ----------------------------------------------------------------------------- rate limits
_attempts: dict[str, list[float]] = {}
_lock = threading.Lock()
MAX_KEYS = 20_000     # in memory; past this, everything idle for LONGEST is dropped
LONGEST = 3600


def client_ip(request: Request) -> str:
    """The visitor's address. On Vercel it is in a header Vercel sets itself; anywhere else such a header could be
    anyone's invention, so only the connection counts. One IPv6 home or phone has a whole /64, so that is the unit."""
    raw = request.headers.get("x-real-ip", "").strip() if ON_VERCEL else ""
    raw = raw or (request.client.host if request.client else "")
    try:
        ip = ipaddress.ip_address(raw)
    except ValueError:
        return raw[:64]
    if ip.version == 6:
        return str(ip.ipv4_mapped or ipaddress.ip_network((ip, 64), strict=False))
    return str(ip)


def _too_many(wait: float) -> HTTPException:
    return HTTPException(429, "Too many attempts, try again in a few minutes", headers={"Retry-After": str(max(1, int(wait) + 1))})


def rate_limit(key: str, limit: int = 10, window: int = 600, shared: bool = True) -> None:
    """Raise 429 once `key` has been seen `limit` times in `window` seconds (at most LONGEST).

    This server's own count comes first: it slides, and someone already over it costs no database write. The shared
    count is per fixed slot of `window` seconds. If the database can't answer, this server's count still holds."""
    now = time.time()
    with _lock:
        hits = [t for t in _attempts.get(key, ()) if now - t < window]
        if len(hits) >= limit:
            raise _too_many(hits[0] + window - now)
        _attempts[key] = hits + [now]
        if len(_attempts) > MAX_KEYS:
            for k in [k for k, v in _attempts.items() if now - v[-1] > LONGEST]:
                del _attempts[k]
    if not shared:
        return
    end = (now // window + 1) * window
    try:
        n = _count(f"{key}|{window}|{int(end)}", end)
    except Exception as e:  # a limiter must never be what takes the site down
        log(f"rate limit: the shared count failed, using this server's own: {e!r}")
        return
    if n > limit:
        raise _too_many(end - now)


def _count(slot: str, until: float) -> int:
    # Keys hold IP addresses and emails, so only a keyed hash is stored, and only until the slot is over.
    k = hmac.new(os.environ.get("CRON_SECRET", "").encode() or b"offerava", slot.encode(), hashlib.sha256).hexdigest()[:40]
    n = conn().execute("INSERT INTO rate_limits(k, n, until) VALUES(?,?,?) ON CONFLICT(k) DO UPDATE SET "
                       "n=rate_limits.n + excluded.n RETURNING n", (k, 1, until)).fetchone()["n"]
    if n == 1 and secrets.randbelow(20) == 0:
        sweep()
    return n


def sweep() -> None:
    """Delete counts whose time is over. Runs now and then as new ones are made, and daily from the cron job."""
    conn().execute("DELETE FROM rate_limits WHERE until < ?", (time.time(),))


# ----------------------------------------------------------------------------- what browsers may do with our pages
# The only files from other hosts a page may run, each named in full. The pages also give a hash of each
# (integrity=...), so a changed file is refused.
CDN_SCRIPTS = (
    "https://cdn.jsdelivr.net/npm/sortablejs@1.15.6/Sortable.min.js",
    "https://cdn.jsdelivr.net/npm/canvas-confetti@1.9.4/dist/confetti.browser.min.js",
    "https://cdnjs.cloudflare.com/ajax/libs/codemirror/5.65.16/codemirror.min.js",
    "https://cdnjs.cloudflare.com/ajax/libs/codemirror/5.65.16/mode/stex/stex.min.js",
)
CDN_STYLES = ("https://cdnjs.cloudflare.com/ajax/libs/codemirror/5.65.16/codemirror.min.css",)

# vercel.json gives the same ones to /static/, which Vercel serves without asking the app.
HEADERS = {
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
    "Cross-Origin-Opener-Policy": "same-origin-allow-popups",
}

_SCRIPT = re.compile(r"<script\b([^>]*)>(.*?)</script>", re.S | re.I)


def inline_scripts(page: str) -> list[str]:
    """The scripts written into a page. Data blocks (type=application/json, ld+json) never run, so they don't count."""
    return [body for attrs, body in _SCRIPT.findall(page) if not re.search(r"\bsrc=|application/(ld\+)?json", attrs)]


def policy(*pages: str) -> str:
    """The Content-Security-Policy for every page. `pages` are our own templates, read once at startup: their inline
    scripts are allowed by hash. Nothing that arrives later is, so a script smuggled into a job title doesn't run."""
    hashes = sorted({"'sha256-" + base64.b64encode(hashlib.sha256(s.encode()).digest()).decode() + "'"
                     for p in pages for s in inline_scripts(p)})
    script, connect, img = [], [], []
    if os.environ.get("CLARITY_ID"):
        script += ["https://*.clarity.ms"]
        connect += ["https://*.clarity.ms", "https://c.bing.com"]
        img += ["https://*.clarity.ms", "https://c.bing.com"]
    if os.environ.get("CF_ANALYTICS_TOKEN"):
        script += ["https://static.cloudflareinsights.com"]
        connect += ["https://cloudflareinsights.com"]
    return "; ".join(" ".join(x) for x in (
        ["default-src 'self'"],
        ["script-src 'self'", *hashes, *CDN_SCRIPTS, *script],
        ["style-src 'self' 'unsafe-inline'", *CDN_STYLES],      # the pages set sizes and colours in style="..."
        ["img-src 'self' data: https://www.google.com/s2/favicons https://*.gstatic.com", *img],  # company logos
        ["font-src 'self' data:"],
        ["connect-src 'self'", *connect],
        ["worker-src 'self' blob:"],                            # the confetti draws in one
        ["form-action 'self' https://www.overleaf.com"],        # "Open in Overleaf"
        ["frame-src 'none'"], ["object-src 'none'"], ["base-uri 'none'"], ["frame-ancestors 'none'"]))


class BrowserProtections:
    """Puts HEADERS on every answer, and the policy on every page."""

    def __init__(self, app, csp: str):
        self.app = app
        self.every = [(k.lower().encode(), v.encode()) for k, v in HEADERS.items()]
        self.csp = (b"content-security-policy", csp.encode())

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.app(scope, receive, send)

        async def send_with(message):
            if message["type"] == "http.response.start":
                have = {k.lower(): v for k, v in message.get("headers", [])}
                add = [h for h in self.every if h[0] not in have]
                if have.get(b"content-type", b"").startswith(b"text/html"):
                    add.append(self.csp)
                message = {**message, "headers": [*message.get("headers", []), *add]}
            await send(message)
        await self.app(scope, receive, send_with)
