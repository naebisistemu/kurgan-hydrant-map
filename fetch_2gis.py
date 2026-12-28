#!/usr/bin/env python3
"""Download 2GIS Catalog API 3.0 data for region 10 (Kurgan Oblast).

Usage:
  python3 fetch_2gis.py buildings [--pages 1-2169] [--workers 6]
  python3 fetch_2gis.py branches  [--pages 1-325]  [--workers 6]

Raw pages are saved to 2gis_raw/<kind>/page_XXXX.json.
The script is resumable: existing valid pages are skipped.
"""
from __future__ import annotations

import argparse
import concurrent.futures
import json
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent
RAW = ROOT / "2gis_raw"
API = "https://catalog.api.2gis.com/3.0/items"
KEY = "rubnkm7490"
REGION_ID = "10"
PAGE_SIZE = 50

FIELDS = {
    "buildings": "items.address,items.geometry.centroid,items.geometry.hover,items.floors,"
                 "items.full_name,items.purpose_name",
    "branches": "items.address,items.address_comment,items.rubrics,items.contact_groups,"
                "items.schedule,items.name,items.full_name,items.name_ex",
}

_print_lock = threading.Lock()
_done = [0]
_total = [0]
_errors = []


def log(msg: str) -> None:
    with _print_lock:
        print(msg, flush=True)


def page_path(kind: str, page: int) -> Path:
    return RAW / kind / f"page_{page:04d}.json"


def is_valid(path: Path) -> bool:
    try:
        with path.open(encoding="utf-8") as f:
            d = json.load(f)
        return d.get("meta", {}).get("code") == 200 and isinstance(d.get("result", {}).get("items"), list)
    except Exception:
        return False


def fetch_page(kind: str, page: int) -> tuple[int, int, int | None, str | None]:
    path = page_path(kind, page)
    if path.exists() and is_valid(path):
        return page, -1, None, None
    params = {
        "type": "building" if kind == "buildings" else "branch",
        "region_id": REGION_ID,
        "page_size": str(PAGE_SIZE),
        "page": str(page),
        "fields": FIELDS[kind],
        "key": KEY,
    }
    url = API + "?" + urllib.parse.urlencode(params)
    last_err = None
    for attempt in range(5):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "KurganHydrantMap/1.0 (2GIS data import)"})
            with urllib.request.urlopen(req, timeout=40) as resp:
                data = json.load(resp)
            meta = data.get("meta", {})
            if meta.get("code") == 200:
                tmp = path.with_suffix(".tmp")
                with tmp.open("w", encoding="utf-8") as f:
                    json.dump(data, f, ensure_ascii=False)
                tmp.replace(path)
                return page, len(data["result"]["items"]), data["result"].get("total"), None
            err = meta.get("error", {}).get("message", "")
            last_err = f"code {meta.get('code')}: {err[:120]}"
            low = err.lower()
            if any(w in low for w in ("limit", "rate", "many", "quota", "forbidden")):
                time.sleep(min(60, 5 * (attempt + 1) ** 1.5))
                continue
            return page, 0, None, last_err
        except Exception as exc:  # noqa: BLE001
            last_err = f"{type(exc).__name__}: {str(exc)[:120]}"
            time.sleep(2 * (attempt + 1))
    return page, 0, None, last_err


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("kind", choices=["buildings", "branches"])
    ap.add_argument("--pages", default=None, help="range like 1-2169 or 1,2,3")
    ap.add_argument("--workers", type=int, default=6)
    args = ap.parse_args()
    kind = args.kind
    if args.pages:
        pages: list[int] = []
        for part in args.pages.split(","):
            if "-" in part:
                a, b = part.split("-", 1)
                pages.extend(range(int(a), int(b) + 1))
            else:
                pages.append(int(part))
    else:
        # Discover total from page 1 (cached or live) then cover all pages.
        if page_path(kind, 1).exists() and is_valid(page_path(kind, 1)):
            with page_path(kind, 1).open(encoding="utf-8") as f:
                total = json.load(f)["result"]["total"]
        else:
            _, _, total, err = fetch_page(kind, 1)
            if total is None:
                raise SystemExit(f"cannot discover total: {err}")
        pages = list(range(1, (total + PAGE_SIZE - 1) // PAGE_SIZE + 1))
    (RAW / kind).mkdir(parents=True, exist_ok=True)
    todo = [p for p in pages if not (page_path(kind, p).exists() and is_valid(page_path(kind, p)))]
    _total[0] = len(pages)
    log(f"{kind}: {len(pages)} pages requested, {len(pages) - len(todo)} already cached, fetching {len(todo)} with {args.workers} workers")
    t0 = time.time()
    idx = 0
    with concurrent.futures.ThreadPoolExecutor(max_workers=args.workers) as ex:
        futs = {ex.submit(fetch_page, kind, p): p for p in todo}
        for fut in concurrent.futures.as_completed(futs):
            page, n, total, err = fut.result()
            idx += 1
            if err:
                _errors.append((page, err))
                log(f"ERROR page {page}: {err}")
            if idx % 100 == 0 or idx == len(todo):
                rate = idx / max(0.001, time.time() - t0)
                eta = (len(todo) - idx) / max(0.001, rate)
                log(f"{kind}: {idx}/{len(todo)} done, {rate:.1f} pages/s, ETA {eta:.0f}s, errors {len(_errors)}")
    log(f"finished {kind}: errors={len(_errors)} elapsed={time.time() - t0:.1f}s")
    if _errors:
        log("first errors: " + "; ".join(f"{p}:{e}" for p, e in _errors[:5]))


if __name__ == "__main__":
    main()
