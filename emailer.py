"""Transactional email via Resend (resend.com, free for 3,000 emails/month).

Env: RESEND_API_KEY, EMAIL_FROM (e.g. "OfferOrbit <hello@yourdomain.in>", on a domain verified in Resend).
Without a verified domain Resend only delivers to your own address, so verify one before launch.
"""
import html
import os

import requests

from sources import log


def enabled() -> bool:
    return bool(os.environ.get("RESEND_API_KEY"))


def send(to: str, subject: str, body_html: str) -> bool:
    if not enabled():
        return False
    try:
        r = requests.post("https://api.resend.com/emails", timeout=20,
                          headers={"Authorization": f"Bearer {os.environ['RESEND_API_KEY']}"},
                          json={"from": os.environ.get("EMAIL_FROM", "OfferOrbit <onboarding@resend.dev>"),
                                "to": [to], "subject": subject, "html": _wrap(body_html)})
    except requests.RequestException as e:
        log(f"email to {to} failed: {e!r}")
        return False
    if not r.ok:
        log(f"email to {to} failed: {r.status_code} {r.text[:200]}")
    return r.ok


def _wrap(inner: str) -> str:
    return f"""<div style="font-family:Inter,Segoe UI,Arial,sans-serif;max-width:560px;margin:0 auto;padding:24px;color:#14151f">
<div style="font-weight:700;font-size:18px;margin-bottom:18px">🛰️ OfferOrbit</div>{inner}
<p style="color:#6b7080;font-size:12px;margin-top:28px">You're getting this because you have an OfferOrbit account.</p></div>"""


def button(url: str, label: str) -> str:
    return (f'<p><a href="{html.escape(url)}" style="display:inline-block;background:#7c4dff;color:#fff;padding:11px 18px;'
            f'border-radius:10px;text-decoration:none;font-weight:600">{html.escape(label)}</a></p>')
