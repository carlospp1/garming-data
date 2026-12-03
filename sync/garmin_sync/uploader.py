"""Upload to the web: POST /api/ingest (the days) and /api/garmin-tokens (the access of Netlify to Garmin), signed
with the sync key.

Signature: HMAC-SHA256(SYNC_SECRET, "<timestamp ms>.<body>") in hex, same as syncSignature() of the web. The web
rejects a signature that does not match, a clock more than 5 minutes off and a timestamp already used (replay).
"""

import hashlib
import hmac
import json
import time
from urllib.parse import urlparse

import requests

LOCAL_HOSTS = {"localhost", "127.0.0.1"}


class UploadError(Exception):
    pass


def validate_site_url(url: str) -> str:
    """https only (http only for a local test of the web on this machine)."""
    parsed = urlparse(url.strip())
    if parsed.scheme == "https" and parsed.hostname:
        pass
    elif parsed.scheme == "http" and parsed.hostname in LOCAL_HOSTS:
        pass
    else:
        raise UploadError("La dirección de la web tiene que empezar por https://")
    if parsed.path not in ("", "/") or parsed.query or parsed.fragment:
        raise UploadError("Solo la dirección de la web, sin ruta (p. ej. https://mi-garmin.netlify.app)")
    return f"{parsed.scheme}://{parsed.netloc}"


def signature(secret: str, timestamp: str, body: str) -> str:
    return hmac.new(secret.encode(), f"{timestamp}.{body}".encode(), hashlib.sha256).hexdigest()


_last_timestamp = 0


def _next_timestamp() -> str:
    """Milliseconds, always above the previous one: the web rejects a timestamp already used (several uploads in a row)."""
    global _last_timestamp
    _last_timestamp = max(int(time.time() * 1000), _last_timestamp + 1)
    return str(_last_timestamp)


def upload(site_url: str, secret: str, days: list[dict], post=None, profile: dict | None = None) -> dict:
    return _post_signed(site_url, "/api/ingest", secret, {"days": days, **({"profile": profile} if profile else {})}, post)


def upload_tokens(site_url: str, secret: str, tokens: dict, post=None) -> dict:
    """The tokens of a Garmin login of its own for Netlify: with them it reads Garmin by itself (no password)."""
    return _post_signed(site_url, "/api/garmin-tokens", secret, tokens, post)


def _post_signed(site_url: str, path: str, secret: str, payload: dict, post=None) -> dict:
    post = post or requests.post
    body = json.dumps(payload, separators=(",", ":"), ensure_ascii=False)
    timestamp = _next_timestamp()

    try:
        response = post(
            f"{validate_site_url(site_url)}{path}",
            data=body.encode("utf-8"),
            headers={
                "Content-Type": "application/json",
                "X-Sync-Timestamp": timestamp,
                "X-Sync-Signature": signature(secret, timestamp, body),
            },
            timeout=30,
        )
    except requests.RequestException as error:
        raise UploadError(f"No se pudo conectar con la web: {type(error).__name__}") from None

    try:
        data = response.json()
    except ValueError:
        data = {}

    if response.status_code != 200:
        raise UploadError(f"La web respondió {response.status_code}: {data.get('detail', 'sin detalle')}")

    return data
