#!/usr/bin/env python3
"""Static server for the Kurgan hydrant map + Nominatim geocoding proxy.

Usage: python3 server.py [--host 0.0.0.0] [--port 8080]
"""
from __future__ import annotations

import argparse
import json
import logging
import re
import threading
import time
import urllib.parse
import urllib.request
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parent
NOMINATIM_URL = "https://nominatim.openstreetmap.org/search"
USER_AGENT = "KurganHydrantMap/1.0 (local hydrant map; geocoding proxy)"
VIEWBOX = "61.95,56.85,68.73,54.18"  # left,top,right,bottom — Kurgan Oblast bbox

logger = logging.getLogger("kurgan_map")

_rate_lock = threading.Lock()
_last_call = [0.0]
_cache: dict[str, tuple[float, list]] = {}
CACHE_TTL = 3600.0


def clean_query(query: str) -> str:
    """Nominatim often returns nothing for queries with 'с.', 'село', 'ул.' etc."""
    q = query.strip()
    q = re.sub(r"(?i)(^|,\s*)(с|село|д|деревня|п|посёлок|поселок|г|город|ст|станица|пгт|рп)\.?\s+", r"\1", q)
    q = re.sub(r"(?i)\bул\.\s*", "улица ", q)
    q = re.sub(r"(?i)\bпр-т\.?\s*", "проспект ", q)
    q = re.sub(r"(?i)\bпер\.\s*", "переулок ", q)
    q = re.sub(r"\s+", " ", q).strip(" ,")
    return q


def _nominatim_request(query: str) -> list[dict]:
    """One rate-limited Nominatim request (<= 1 request/sec)."""
    params = {
        "q": query,
        "format": "json",
        "limit": "6",
        "addressdetails": "1",
        "countrycodes": "ru",
        "viewbox": VIEWBOX,
        "bounded": "1",
        "accept-language": "ru",
    }
    url = NOMINATIM_URL + "?" + urllib.parse.urlencode(params)
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT, "Accept": "application/json", "Accept-Language": "ru"})
    with _rate_lock:
        wait = 1.1 - (time.time() - _last_call[0])
        if wait > 0:
            time.sleep(wait)
        _last_call[0] = time.time()
        with urllib.request.urlopen(req, timeout=20) as resp:
            data = json.loads(resp.read().decode("utf-8", errors="replace"))
    return data if isinstance(data, list) else []


def geocode_nominatim(query: str) -> list[dict]:
    """Proxy one query to Nominatim with Kurgan Oblast bounds and 1 req/sec limit."""
    key = query.strip().lower()
    cached = _cache.get(key)
    if cached and time.time() - cached[0] < CACHE_TTL:
        return cached[1]
    data = _nominatim_request(query)
    if not data:
        cleaned = clean_query(query)
        if cleaned and cleaned.lower() != query.strip().lower():
            data = _nominatim_request(cleaned)
    out: list[dict] = []
    if isinstance(data, list):
        for r in data:
            try:
                lat = float(r.get("lat"))
                lon = float(r.get("lon"))
            except (TypeError, ValueError):
                continue
            if not (54.18 <= lat <= 56.85 and 61.95 <= lon <= 68.73):
                continue
            out.append({
                "display_name": r.get("display_name", ""),
                "lat": lat,
                "lon": lon,
                "type": r.get("type", ""),
                "category": r.get("class", ""),
                "address": r.get("address", {}),
            })
    _cache[key] = (time.time(), out)
    return out


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT), **kwargs)

    def log_message(self, fmt, *args):  # quieter logging
        logger.info("%s - %s", self.address_string(), fmt % args)

    def _send_json(self, status: int, payload: dict) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        if parsed.path == "/api/health":
            self._send_json(200, {"ok": True, "service": "kurgan-hydrant-map"})
            return
        if parsed.path == "/api/geocode":
            q = (urllib.parse.parse_qs(parsed.query).get("q") or [""])[0].strip()
            if len(q) < 2 or len(q) > 300:
                self._send_json(400, {"error": "query must be 2..300 characters"})
                return
            try:
                results = geocode_nominatim(q)
                self._send_json(200, results)
            except Exception as exc:
                logger.warning("Nominatim error for %r: %s: %s", q[:80], type(exc).__name__, str(exc)[:160])
                self._send_json(502, {"error": "geocoder unavailable"})
            return
        # Static files: add long cache for vendor/assets, no-cache for HTML/JS/CSS during development.
        super().do_GET()

    def end_headers(self):
        if self.path.startswith("/api/"):
            super().end_headers()
            return
        if self.path.endswith((".html", ".js", ".css", "/")) or self.path == "/":
            self.send_header("Cache-Control", "no-cache")
        super().end_headers()


def main() -> None:
    parser = argparse.ArgumentParser(description="Kurgan hydrant map web server")
    parser.add_argument("--host", default="0.0.0.0")
    parser.add_argument("--port", type=int, default=8080)
    args = parser.parse_args()
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s", datefmt="%Y-%m-%d %H:%M:%S")
    ThreadingHTTPServer.allow_reuse_address = True
    httpd = ThreadingHTTPServer((args.host, args.port), Handler)
    logger.info("Kurgan map server: http://%s:%d (root=%s)", args.host, args.port, ROOT)
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        httpd.server_close()


if __name__ == "__main__":
    main()
