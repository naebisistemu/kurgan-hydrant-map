#!/usr/bin/env python3
"""Build compact 2GIS building/organization layers from raw Catalog API pages.

Input:  2gis_raw/buildings/page_*.json, 2gis_raw/branches/page_*.json
Output: data/2gis/manifest.json, data/2gis/tiles/15_x_y.json

Compact building record:
  i  building_id
  a  full address (full_name)
  f  ground floors (0 if unknown)
  u  underground floors (optional)
  p  purpose (Жилой дом, Частный дом, ...)
  c  [lat, lng] centroid
  g  flat polygon ring [lng, lat, lng, lat, ...]
  o  organizations array (optional)

Organization record (array, trailing empty values removed):
  [name, rubrics("primary|extra"), address_comment, phones[], website, email, schedule]
"""
from __future__ import annotations

import glob
import json
import math
import re
import statistics
from collections import Counter, defaultdict
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent
RAW = ROOT / "2gis_raw"
OUT = ROOT / "data" / "2gis"
TILE_Z = 15
DAY_ORDER = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]
DAY_RU = {"Mon": "пн", "Tue": "вт", "Wed": "ср", "Thu": "чт", "Fri": "пт", "Sat": "сб", "Sun": "вс"}


def load_pages(kind: str, required: bool = True) -> list[dict]:
    files = sorted(glob.glob(str(RAW / kind / "page_*.json")))
    if not files:
        if required:
            raise SystemExit(f"no raw pages in {RAW / kind}; run fetch_2gis.py first")
        return []
    items: list[dict] = []
    for path in files:
        with open(path, encoding="utf-8") as f:
            data = json.load(f)
        if data.get("meta", {}).get("code") != 200:
            raise SystemExit(f"bad page: {path}")
        items.extend(data["result"]["items"])
    return items


def fmt_day_hours(day_data: dict | None) -> str:
    if not day_data:
        return "выходной"
    hours = day_data.get("working_hours") or []
    if not hours:
        return "выходной"
    parts = []
    for h in hours:
        a, b = h.get("from"), h.get("to")
        if a and b:
            parts.append(f"{a}–{b}")
    return ", ".join(parts) if parts else "выходной"


def compact_schedule(sched: dict | None) -> str:
    if not sched:
        return ""
    if sched.get("is_24x7"):
        return "круглосуточно"
    per_day = {d: fmt_day_hours(sched.get(d)) for d in DAY_ORDER}
    if all(v == "00:00–24:00" for v in per_day.values()):
        return "круглосуточно"
    if not any(sched.get(d) for d in DAY_ORDER):
        return ""
    # Group consecutive days with identical hours.
    groups: list[tuple[int, int, str]] = []
    start = 0
    for i in range(1, len(DAY_ORDER) + 1):
        if i == len(DAY_ORDER) or per_day[DAY_ORDER[i]] != per_day[DAY_ORDER[start]]:
            groups.append((start, i - 1, per_day[DAY_ORDER[start]]))
            start = i
    out = []
    for a, b, hours in groups:
        if a == b:
            label = DAY_RU[DAY_ORDER[a]]
        else:
            label = f"{DAY_RU[DAY_ORDER[a]]}–{DAY_RU[DAY_ORDER[b]]}"
        if hours == "выходной":
            out.append(f"{label} выходной")
        else:
            out.append(f"{label} {hours}")
    return "; ".join(out)


def pick_schedule(it: dict) -> str:
    text = compact_schedule(it.get("schedule"))
    if text:
        return text
    for cg in it.get("contact_groups") or []:
        text = compact_schedule(cg.get("schedule"))
        if text:
            return text
    return ""


def org_record(it: dict) -> list:
    rubrics = []
    seen_r = set()
    primary = [r for r in it.get("rubrics") or [] if r.get("kind") == "primary"]
    others = [r for r in it.get("rubrics") or [] if r.get("kind") != "primary"]
    for r in primary + others:
        name = (r.get("name") or "").strip()
        if name and name not in seen_r:
            seen_r.add(name)
            rubrics.append(name)
        if len(rubrics) >= 3:
            break
    phones = []
    seen_ph = set()
    website = ""
    email = ""
    for cg in it.get("contact_groups") or []:
        for c in cg.get("contacts") or []:
            typ = c.get("type")
            if typ == "phone":
                text = (c.get("print_text") or c.get("text") or "").strip()
                key = re.sub(r"\D", "", text)
                if text and key not in seen_ph and len(phones) < 3:
                    seen_ph.add(key)
                    phones.append(text)
            elif typ == "website" and not website:
                website = (c.get("text") or c.get("url") or "").strip()
            elif typ == "email" and not email:
                email = (c.get("text") or "").strip()
    rec = [
        (it.get("name") or "").strip(),
        "|".join(rubrics),
        (it.get("address_comment") or "").strip(),
        phones,
        website,
        email,
        pick_schedule(it),
    ]
    while len(rec) > 1 and (rec[-1] == "" or rec[-1] == []):
        rec.pop()
    return rec


def simplify_ring(points: list[tuple[float, float]], eps: float) -> list[tuple[float, float]]:
    """Ramer-Douglas-Peucker simplification for a closed/open ring."""
    if len(points) <= 4:
        return points

    def perp(p, a, b):
        if a == b:
            return math.hypot(p[0] - a[0], p[1] - a[1])
        x1, y1 = a
        x2, y2 = b
        x0, y0 = p
        return abs((y2 - y1) * x0 - (x2 - x1) * y0 + x2 * y1 - y2 * x1) / math.hypot(y2 - y1, x2 - x1)

    def rdp(pts):
        if len(pts) < 3:
            return pts
        a, b = pts[0], pts[-1]
        idx, dmax = 0, 0.0
        for i in range(1, len(pts) - 1):
            d = perp(pts[i], a, b)
            if d > dmax:
                idx, dmax = i, d
        if dmax > eps:
            left = rdp(pts[: idx + 1])
            right = rdp(pts[idx:])
            return left[:-1] + right
        return [a, b]

    closed = points[0] == points[-1]
    work = points[:-1] if closed else points
    if len(work) < 4:
        return points
    # Split the ring into two halves to preserve a closed shape.
    mid = len(work) // 2
    first = rdp(work[: mid + 1])
    second = rdp(work[mid:] + [work[0]])
    out = first[:-1] + second
    if out[0] != out[-1]:
        out.append(out[0])
    return out if len(out) >= 4 else points


NUM_RE = re.compile(r"-?\d+(?:\.\d+)?")


def parse_wkt_ring(wkt: str) -> list[tuple[float, float]] | None:
    """Return the largest outer ring (lng, lat) from a WKT POLYGON/MULTIPOLYGON."""
    if not wkt or "POLYGON" not in wkt:
        return None
    rings: list[list[tuple[float, float]]] = []
    if wkt.startswith("MULTIPOLYGON"):
        # Outer polygons have double parentheses: ((ring)), ((ring))
        for poly in re.findall(r"\(\(([^()]*)\)\)", wkt):
            ring = _parse_ring_text(poly)
            if ring:
                rings.append(ring)
    else:
        body = wkt[wkt.find("((") + 2: wkt.rfind("))")]
        for chunk in body.split("),("):
            ring = _parse_ring_text(chunk)
            if ring:
                rings.append(ring)
    if not rings:
        return None
    return max(rings, key=len)


def _parse_ring_text(text: str) -> list[tuple[float, float]] | None:
    nums = [float(x) for x in NUM_RE.findall(text)]
    if len(nums) < 6 or len(nums) % 2:
        return None
    pts = [(nums[i], nums[i + 1]) for i in range(0, len(nums), 2)]
    if pts[0] != pts[-1]:
        pts.append(pts[0])
    return pts


def tile_xy(lat: float, lng: float, z: int) -> tuple[int, int]:
    n = 2 ** z
    x = int((lng + 180.0) / 360.0 * n)
    lat_rad = math.radians(lat)
    y = int((1.0 - math.asinh(math.tan(lat_rad)) / math.pi) / 2.0 * n)
    return x, y


def parse_point(text: str) -> tuple[float, float] | None:
    nums = NUM_RE.findall(text or "")
    if len(nums) < 2:
        return None
    return float(nums[1]), float(nums[0])  # lat, lng


def main() -> None:
    print("loading branches...")
    branches = load_pages("branches")
    orgs_by_building: dict[str, list[list]] = defaultdict(list)
    unmatched_branches = 0
    for br in branches:
        bid = str((br.get("address") or {}).get("building_id") or "")
        if not bid:
            unmatched_branches += 1
            continue
        orgs_by_building[bid].append(org_record(br))
    for bid in orgs_by_building:
        orgs_by_building[bid].sort(key=lambda o: ((o[1].split("|")[0] if len(o) > 1 and o[1] else "яяя").lower(), (o[0] or "").lower()))
    print(f"branches: {len(branches)}, with building: {len(branches) - unmatched_branches}, buildings with orgs: {len(orgs_by_building)}")

    print("loading buildings (both pagination variants, dedupe by building_id)...")
    buildings = []
    seen_bids = set()
    # The Catalog API alternates between two result orderings; union both.
    for variant in ("buildings", "buildings_alt"):
        pages = load_pages(variant, required=(variant == "buildings"))
        added = 0
        for b in pages:
            bid = str((b.get("address") or {}).get("building_id") or "")
            if bid and bid in seen_bids:
                continue
            if bid:
                seen_bids.add(bid)
            buildings.append(b)
            added += 1
        print(f"  {variant}: +{added} unique buildings")
    tiles: dict[tuple[int, int], list[dict]] = defaultdict(list)
    stats = Counter()
    floors_missing = 0
    no_poly = 0
    multi = 0
    matched_bids = set()
    tile_bounds: dict[tuple[int, int], list[float]] = {}

    for b in buildings:
        stats["buildings"] += 1
        addr = b.get("address") or {}
        bid = str(addr.get("building_id") or "")
        full_name = (b.get("full_name") or "").strip()
        if not full_name:
            parts = [addr.get("components", [{}])[0].get("street", ""), addr.get("number", "")]
            full_name = (b.get("address_name") or b.get("name") or "").strip()
        geom = b.get("geometry") or {}
        c = parse_point(geom.get("centroid", ""))
        if not c:
            stats["no_centroid"] += 1
            continue
        lat, lng = c
        hover = geom.get("hover") or ""
        ring = parse_wkt_ring(hover)
        if not ring:
            no_poly += 1
            continue
        if hover.startswith("MULTIPOLYGON"):
            multi += 1
        # Simplify only dense rings, then round.
        if len(ring) > 14:
            ring = simplify_ring(ring, 0.00003)
        # Drop duplicate closing point.
        if len(ring) > 1 and ring[0] == ring[-1]:
            ring = ring[:-1]
        if len(ring) < 3:
            no_poly += 1
            continue
        flat: list[float] = []
        for x, y in ring:
            flat.append(round(x, 5))
            flat.append(round(y, 5))
        floors = b.get("floors") or {}
        fg = floors.get("ground_count")
        ug = floors.get("underground_count")
        if not isinstance(fg, int):
            fg = 0
            floors_missing += 1
        rec: dict = {
            "i": bid,
            "a": full_name,
            "f": fg,
            "p": (b.get("purpose_name") or "").strip(),
            "c": [round(lat, 6), round(lng, 6)],
            "g": flat,
        }
        if isinstance(ug, int) and ug > 0:
            rec["u"] = ug
        olist = orgs_by_building.get(bid)
        if olist:
            rec["o"] = olist
            matched_bids.add(bid)
        x, y = tile_xy(lat, lng, TILE_Z)
        tiles[(x, y)].append(rec)
        stats["with_orgs_buildings"] += 1 if olist else 0
        stats["orgs_attached"] += len(olist) if olist else 0
        bb = tile_bounds.get((x, y))
        if bb is None:
            tile_bounds[(x, y)] = [lat, lng, lat, lng]
        else:
            bb[0] = min(bb[0], lat); bb[1] = min(bb[1], lng)
            bb[2] = max(bb[2], lat); bb[3] = max(bb[3], lng)

    OUT.mkdir(parents=True, exist_ok=True)
    tdir = OUT / "tiles"
    tdir.mkdir(parents=True, exist_ok=True)
    # Clean stale tile files.
    for old in tdir.glob("*.json"):
        old.unlink()

    manifest_tiles = []
    total_raw = 0
    compressed_est = 0
    for (x, y) in sorted(tiles):
        items = tiles[(x, y)]
        # Stable order by address for deterministic output.
        items.sort(key=lambda r: (r["a"], r["i"]))
        name = f"{TILE_Z}_{x}_{y}.json"
        payload = {"z": TILE_Z, "x": x, "y": y, "items": items}
        text = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
        (tdir / name).write_text(text, encoding="utf-8")
        total_raw += len(text.encode("utf-8"))
        manifest_tiles.append({
            "x": x, "y": y, "f": f"tiles/{name}", "n": len(items),
            "b": [round(v, 6) for v in tile_bounds[(x, y)]],
        })
    unmatched_orgs_buildings = len(set(orgs_by_building) - matched_bids)
    unmatched_orgs_count = sum(len(orgs_by_building[k]) for k in set(orgs_by_building) - matched_bids)
    manifest = {
        "source": "2ГИС Catalog API 3.0 (region_id=10, Курганская область)",
        "generated": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "tileZoom": TILE_Z,
        "buildings": stats["buildings"] - stats["no_centroid"] - no_poly,
        "organizations": stats["orgs_attached"],
        "tiles": manifest_tiles,
    }
    (OUT / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(json.dumps({
        "buildings_pages_items": stats["buildings"],
        "buildings_out": manifest["buildings"],
        "orgs_total": len(branches),
        "orgs_no_building_id": unmatched_branches,
        "orgs_attached": stats["orgs_attached"],
        "buildings_with_orgs": stats["with_orgs_buildings"],
        "orgs_unmatched_buildings": unmatched_orgs_buildings,
        "orgs_unmatched_count": unmatched_orgs_count,
        "floors_missing": floors_missing,
        "no_polygon": no_poly,
        "multipolygon": multi,
        "tiles": len(manifest_tiles),
        "tile_bytes_raw": total_raw,
    }, ensure_ascii=False, indent=1))


if __name__ == "__main__":
    main()
