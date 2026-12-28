#!/usr/bin/env python3
"""Fetch the second pagination variant for every 2GIS buildings page.

The Catalog API demo key balances between two result orderings; a single pass
over pages therefore misses ~25% of buildings. For every page we keep the
already cached variant and fetch until the other variant (different ID set)
arrives. Variant pages are stored in 2gis_raw/buildings_alt/.
"""
from __future__ import annotations

import concurrent.futures
import json
import threading
import time
import urllib.parse
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent
RAW = ROOT / "2gis_raw"
SRC = RAW / "buildings"
ALT = RAW / "buildings_alt"
ALT.mkdir(parents=True, exist_ok=True)
API = "https://catalog.api.2gis.com/3.0/items"
KEY = "rubnkm7490"
FIELDS = "items.address,items.geometry.centroid,items.geometry.hover,items.floors,items.full_name,items.purpose_name"
TOTAL_PAGES = 2169

lock = threading.Lock()
done = [0]
failed = []
requests_made = [0]


def sig(items) -> tuple:
    return tuple(str((it.get("address") or {}).get("building_id") or "") for it in items)


def fetch_live(page: int):
    params = {
        "type": "building", "region_id": "10", "page_size": "50", "page": str(page),
        "fields": FIELDS, "key": KEY,
    }
    url = API + "?" + urllib.parse.urlencode(params)
    for attempt in range(4):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "KurganHydrantMap/1.0 (2GIS data import)"})
            with urllib.request.urlopen(req, timeout=40) as resp:
                data = json.load(resp)
            if data.get("meta", {}).get("code") == 200:
                return data
            time.sleep(1.5 * (attempt + 1))
        except Exception:
            time.sleep(1.5 * (attempt + 1))
    return None


def work(page: int):
    src = SRC / f"page_{page:04d}.json"
    alt = ALT / f"page_{page:04d}.json"
    with src.open(encoding="utf-8") as f:
        first = sig(json.load(f)["result"]["items"])
    if alt.exists():
        try:
            with alt.open(encoding="utf-8") as f:
                if sig(json.load(f)["result"]["items"]) != first:
                    return page, True, 0, "cached"
        except Exception:
            pass
    tries = 0
    for _ in range(14):
        data = fetch_live(page)
        tries += 1
        with lock:
            requests_made[0] += 1
        if not data:
            continue
        s = sig(data["result"]["items"])
        if s != first:
            tmp = alt.with_suffix(".tmp")
            with tmp.open("w", encoding="utf-8") as f:
                json.dump(data, f, ensure_ascii=False)
            tmp.replace(alt)
            return page, True, tries, None
        time.sleep(0.08)
    return page, False, tries, "no second variant after 14 tries"


def main():
    pages = list(range(1, TOTAL_PAGES + 1))
    # Fix page 1 if cached is missing.
    t0 = time.time()
    with concurrent.futures.ThreadPoolExecutor(max_workers=16) as ex:
        futs = {ex.submit(work, p): p for p in pages}
        for fut in concurrent.futures.as_completed(futs):
            page, ok, tries, err = fut.result()
            with lock:
                done[0] += 1
                if not ok:
                    failed.append((page, err))
                if done[0] % 100 == 0 or done[0] == len(pages):
                    el = time.time() - t0
                    print(f"pages {done[0]}/{len(pages)}, requests {requests_made[0]}, {requests_made[0]/max(el,0.1):.1f} req/s, failed {len(failed)}, elapsed {el:.0f}s", flush=True)
    print(f"finished: failed={len(failed)} {failed[:10]}, total_requests={requests_made[0]}, elapsed={time.time()-t0:.1f}s", flush=True)


if __name__ == "__main__":
    main()
