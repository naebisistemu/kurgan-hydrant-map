#!/usr/bin/env python3
"""Build clean hydrant dataset from the source HTML (3492 records).

- Parses marker coordinates and popup fields (titles, addresses, status) from
  source/hydrants_source.html.
- Recovers 69 obviously corrupted coordinate values (lost leading 6 in
  longitude, lost decimal point, lost 55. prefix in latitude).
- Relocates records whose source coordinates clearly contradict their address
  to the corresponding settlement (approximate, marked needs_review=True).
- Writes data/hydrants.json, data/hydrants.csv, data/hydrants.js,
  data/boundary.js and data/meta.json.
"""
from __future__ import annotations

import csv
import html
import json
import re
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path

BASE = Path(__file__).resolve().parent
SRC = BASE / "source" / "hydrants_source.html"
DATA = BASE / "data"

TYPE_LABELS = {
    "hydrant": "Пожарный гидрант (ПГ)",
    "reservoir": "Пожарный водоём (ПВ)",
    "tower": "Башня / водонасосная станция",
    "pier": "Пирс / водоём",
    "other": "Прочее / не указано",
}

# Approximate settlement coordinates from OSM/Overpass (verified manually).
# Used only where the source coordinate unmistakably belongs to another place.
OVERRIDES = {
    57: (54.633961, 64.091826, "В исходной БД координата попадала в Челябинскую область; перенесено к с. Становое (центр населённого пункта). Требуется уточнение."),
    411: (55.217098, 63.041981, "В исходной БД координата попадала в Челябинскую область; перенесено к д. Новь (центр населённого пункта). Требуется уточнение."),
    40: (54.361174, 63.270756, "Координата в БД не соответствовала с. Кислянка; перенесено к населённому пункту. Требуется уточнение."),
    3330: (55.343636, 64.920914, "Координата в БД указывала на д. Просвет; перенесено к д. Пименовка (центр). Требуется уточнение."),
    3331: (55.400391, 65.119217, "Координата в БД указывала на с. Кетово; перенесено к с. Новая Сидоровка (центр). Требуется уточнение."),
    3332: (55.474144, 65.075386, "Координата в БД указывала на с. Кетово; перенесено к с. Введенское (центр). Требуется уточнение."),
    3333: (55.474144, 65.075386, "Координата в БД указывала на с. Кетово; перенесено к с. Введенское (центр). Требуется уточнение."),
    3334: (55.606310, 64.935160, "Координата в БД указывала на с. Лесниково; перенесено к с. Иковка (центр). Требуется уточнение."),
    3335: (55.416345, 65.072837, "Координата в БД совпадала с записью в с. Лесниково; перенесено к п. Введенский. Требуется уточнение."),
    3336: (55.482890, 65.612040, "Координата в БД совпадала с записью в п. Крюково; перенесено к с. Колташево (район ул. Пушкина). Требуется уточнение."),
    3337: (55.332523, 65.540985, "Координата в БД совпадала с записью в д. Галкино 2-е; перенесено к с. Колесниково (центр). Требуется уточнение."),
    3338: (55.278683, 65.528397, "Координата в БД указывала на д. Новое Лушниково; перенесено к с. Каширино (центр). Требуется уточнение."),
    3339: (55.367424, 65.121239, "Координата в БД указывала на с. Костоусово; перенесено к д. Кропани (центр). Требуется уточнение."),
    3352: (55.522430, 65.719490, "Координата в БД не соответствовала д. Кривина; перенесено к населённому пункту. Требуется уточнение."),
}

# Records left at source coordinates but worth a manual check.
REVIEW_NOTES = {
    3340: "Координаты совпадают с записью «п. Зелёный лог»; проверьте, где находится СНТ «Костоусовец».",
    3349: "Координаты совпадают с записью №3354 (та же улица, другой номер ПВ); возможно дублирование.",
    3354: "Координаты совпадают с записью №3349 (та же улица, другой номер ПВ); возможно дублирование.",
}


def parse_source() -> list[dict]:
    src = SRC.read_text(encoding="utf-8", errors="ignore")
    lines = src.splitlines()
    raw: list[dict] = []
    pending = None
    for line in lines:
        s = line.strip()
        m = re.match(r"marker\s*=\s*L\.marker\(\[([-0-9.]+),\s*([-0-9.]+)\]\)\.addTo\(map\);", s)
        if m:
            pending = (float(m.group(1)), float(m.group(2)))
            continue
        if pending and s.startswith("marker.bindPopup("):
            prefix = 'marker.bindPopup("'
            inner = None
            for suf in ['").openPopup();', '").openPopup()', '");']:
                if s.startswith(prefix) and s.endswith(suf):
                    inner = s[len(prefix):-len(suf)]
                    break
            if inner is None:
                mm = re.match(r'marker\.bindPopup\("(.*)"\)\.openPopup\(\);?$', s)
                if mm:
                    inner = mm.group(1)
            if inner is None:
                pending = None
                continue
            content = inner.replace('\\"', '"').replace("\\'", "'").replace("\\\\", "\\")
            content = html.unescape(content)
            parts = re.split(r"<br\s*/?>", content)
            title = re.sub(r"<[^>]+>", "", parts[0]).strip() if parts else ""
            addr = status = ""
            for p in parts[1:]:
                plain = re.sub(r"<[^>]+>", "", p).strip()
                low = plain.lower()
                if low.startswith("адрес:"):
                    addr = plain.split(":", 1)[1].strip()
                elif low.startswith("статус:"):
                    status = plain.split(":", 1)[1].strip()
            raw.append({"lat": pending[0], "lng": pending[1], "title": title, "address": addr, "status": status})
            pending = None
    return raw


def fix_coord(lat: float, lng: float) -> tuple[float, float, str]:
    """Recover obvious formatting defects. Returns (lat, lng, note)."""
    notes: list[str] = []
    orig_lat, orig_lng = lat, lng
    if lat > 58:
        digits = str(int(round(lat)))
        if len(digits) == 6 and digits.startswith("21"):
            lat = float("55." + digits)
            notes.append("широта: восстановлено «55.»")
        else:
            notes.append(f"широта не распознана: {orig_lat}")
    if lng < 60:
        lng += 60.0
        notes.append("долгота: добавлено 60")
    elif lng > 70:
        digits = str(int(round(lng)))
        if len(digits) == 8:
            lng = float(digits[:2] + "." + digits[2:])
            notes.append("долгота: восстановлена десятичная точка")
        elif len(digits) == 7 and digits[0] in "45":
            lng = float("6" + digits[0] + "." + digits[1:])
            notes.append("долгота: восстановлены «6» и десятичная точка")
        else:
            notes.append(f"долгота не распознана: {orig_lng}")
    return round(lat, 6), round(lng, 6), "; ".join(notes)


def classify(title: str, address: str) -> str:
    t = (title or "").lower()
    a = (address or "").lower()
    if "пирс" in t or "пирс" in a or "водоем" in t or "водоём" in t:
        return "pier"
    if "башн" in t or "водонасосн" in t or "башн" in a:
        return "tower"
    if re.search(r"\bпв\b|пв[- ]?\d|пв\d", t):
        return "reservoir"
    if "пг" in t or "гидрант" in t:
        return "hydrant"
    return "other"


def status_kind(st: str) -> str:
    s = (st or "").lower()
    if s.startswith("неисправ"):
        return "bad"
    if "исправ" in s:
        return "ok"
    return "unknown"


def main() -> None:
    DATA.mkdir(exist_ok=True)
    raw = parse_source()
    assert len(raw) == 3492, f"unexpected source record count: {len(raw)}"
    recs: list[dict] = []
    for i, r in enumerate(raw, 1):
        lat, lng, note = fix_coord(r["lat"], r["lng"])
        fixed = bool(note) and not (abs(lat - r["lat"]) < 1e-9 and abs(lng - r["lng"]) < 1e-9)
        coord_source = "source"
        needs_review = False
        if note:
            coord_source = "recovered"
        if i in OVERRIDES:
            lat, lng, onote = OVERRIDES[i]
            lat, lng = round(lat, 6), round(lng, 6)
            note = (note + "; " if note else "") + onote
            coord_source = "address_approx"
            needs_review = True
        if i in REVIEW_NOTES:
            note = (note + "; " if note else "") + REVIEW_NOTES[i]
            needs_review = True
        typ = classify(r["title"], r["address"])
        recs.append({
            "id": i,
            "lat": lat,
            "lng": lng,
            "title": r["title"],
            "address": r["address"],
            "status": r["status"],
            "status_kind": status_kind(r["status"]),
            "type": typ,
            "type_label": TYPE_LABELS[typ],
            "coord_source": coord_source,
            "coord_fixed": coord_source in ("recovered", "address_approx"),
            "needs_review": needs_review,
            "coord_note": note,
            "orig_lat": r["lat"],
            "orig_lng": r["lng"],
        })

    # Optional sidecar with additional fields / photo links (e.g. from a KMZ source):
    # source/hydrants_extra.json = {"1": {"extra": {"Поле": "Значение"}, "photos": ["https://..."]}}
    extra_path = BASE / "source" / "hydrants_extra.json"
    if extra_path.exists():
        extra_data = json.loads(extra_path.read_text(encoding="utf-8"))
        for r in recs:
            e = extra_data.get(str(r["id"]))
            if not isinstance(e, dict):
                continue
            if isinstance(e.get("extra"), dict):
                r["extra"] = e["extra"]
            elif "photos" not in e and "extra" not in e:
                r["extra"] = e
            if isinstance(e.get("photos"), list):
                r["photos"] = [str(x) for x in e["photos"] if x]

    # Sanity checks: all cleaned coordinates must lie in the Kurgan region bbox.
    out = [r for r in recs if not (54.18 <= r["lat"] <= 56.85 and 61.95 <= r["lng"] <= 68.73)]
    assert not out, f"coordinates outside region after cleaning: {out[:3]}"

    (DATA / "hydrants.json").write_text(json.dumps(recs, ensure_ascii=False, indent=1), encoding="utf-8")
    with (DATA / "hydrants.csv").open("w", encoding="utf-8-sig", newline="") as fh:
        fields = ["id", "lat", "lng", "title", "address", "status", "type_label", "coord_source", "needs_review", "coord_note", "orig_lat", "orig_lng"]
        w = csv.DictWriter(fh, fieldnames=fields)
        w.writeheader()
        for r in recs:
            w.writerow({k: r[k] for k in fields})

    boundary = json.loads((DATA / "kurgan_boundary.geojson").read_text(encoding="utf-8"))
    meta = {
        "generated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "total": len(recs),
        "types": dict(Counter(r["type_label"] for r in recs)),
        "statuses": dict(Counter(r["status"] for r in recs)),
        "ok": sum(1 for r in recs if r["status_kind"] == "ok"),
        "bad": sum(1 for r in recs if r["status_kind"] == "bad"),
        "recovered": sum(1 for r in recs if r["coord_source"] == "recovered"),
        "address_approx": sum(1 for r in recs if r["coord_source"] == "address_approx"),
        "needs_review": sum(1 for r in recs if r["needs_review"]),
        "with_extra": sum(1 for r in recs if r.get("extra")),
        "with_photos": sum(1 for r in recs if r.get("photos")),
    }
    # JS payloads (allow opening index.html directly without a web server).
    (DATA / "hydrants.js").write_text("window.HYDRANTS = " + json.dumps(recs, ensure_ascii=False, separators=(",", ":")) + ";\n", encoding="utf-8")
    (DATA / "boundary.js").write_text("window.KURGAN_BOUNDARY = " + json.dumps(boundary, ensure_ascii=False, separators=(",", ":")) + ";\n", encoding="utf-8")
    (DATA / "meta.json").write_text(json.dumps(meta, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(meta, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
