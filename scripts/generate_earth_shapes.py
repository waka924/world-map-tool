#!/usr/bin/env python3
"""
「地球と比べる」で架空世界の上に置く、実在の大陸・国・島の輪郭 public/maps/earth/shapes.json を作る。

入力は generate_earth_assets.py と同じ Natural Earth 10m（パブリックドメイン。scripts/.cache/ を再利用する）。

輪郭は緯度経度ではなく、それぞれの中心から見た正積方位図法（LAEA）の平面座標（東 x・北 y、0.1 km 単位）で持つ。
平面の面積がそのまま球面の面積になるので、アプリは半径の違う惑星の上でも、どこに置いても実際の面積のまま描ける。

使い方: scripts/.venv/Scripts/python scripts/generate_earth_shapes.py
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

import numpy as np
import shapely
from shapely.geometry import MultiPolygon, Point, Polygon, box, shape
from shapely.geometry.polygon import orient
from shapely.ops import unary_union

sys.path.insert(0, str(Path(__file__).resolve().parent))
from generate_earth_assets import EARTH_RADIUS_KM as R  # noqa: E402
from generate_earth_assets import ROOT, natural_earth  # noqa: E402

CACHE = ROOT / "scripts" / ".cache"
OUT = ROOT / "public" / "maps" / "earth" / "shapes.json"
UNIT_KM = 0.1
MIN_AREA_KM2 = 10

# 本土と遠く離れた海外領土が 1 つの国になっているものは、本土の範囲だけを使う（経度・緯度の範囲）
MAINLAND = {
    "FRA": ("フランス（本土）", box(-6, 41, 10, 52)),
    "NLD": ("オランダ（本土）", box(3, 50, 8, 54)),
    "NOR": ("ノルウェー（本土）", box(4, 57, 32, 72)),
}
# ヨーロッパとアジアの境（ウラル山脈・カスピ海・カフカス山脈のおおよその線）。この多角形の内側のロシアをヨーロッパに入れる
EUROPE_RUSSIA = Polygon([(18, 85), (69, 85), (66, 68), (59, 62), (59, 55), (61, 51), (51, 47), (48, 42), (44, 43), (36, 44), (18, 44)])
ISLANDS = [
    ("honshu", "本州", "Honshu", 138.5, 36.3),
    ("hokkaido", "北海道", "Hokkaido", 142.8, 43.4),
    ("kyushu", "九州", "Kyushu", 131.0, 32.7),
    ("shikoku", "四国", "Shikoku", 133.5, 33.7),
    ("great-britain", "グレートブリテン島", "Great Britain", -1.5, 52.5),
    ("borneo", "ボルネオ島", "Borneo", 114.0, 0.5),
    ("new-guinea", "ニューギニア島", "New Guinea", 141.0, -5.5),
    ("sumatra", "スマトラ島", "Sumatra", 102.0, -1.0),
    ("java", "ジャワ島", "Java", 110.0, -7.3),
    ("sakhalin", "樺太（サハリン）", "Sakhalin", 142.9, 50.0),
]


def clean(g):
    g = g if g.is_valid else shapely.make_valid(g)
    return unary_union([p for p in shapely.get_parts(shapely.get_parts(g)) if p.geom_type == "Polygon"])


def laea(xy: np.ndarray, lon0: float, lat0: float) -> np.ndarray:
    lam, phi, p0 = np.radians(xy[:, 0] - lon0), np.radians(xy[:, 1]), np.radians(lat0)
    c = np.sin(p0) * np.sin(phi) + np.cos(p0) * np.cos(phi) * np.cos(lam)
    k = R * np.sqrt(2 / np.maximum(1 + c, 1e-9))
    return np.column_stack([k * np.cos(phi) * np.sin(lam), k * (np.cos(p0) * np.sin(phi) - np.sin(p0) * np.cos(phi) * np.cos(lam))])


def inverse(x: float, y: float, lon0: float, lat0: float) -> tuple[float, float]:
    rho = float(np.hypot(x, y))
    if rho < 1e-9:
        return lon0, lat0
    c, p0 = 2 * np.arcsin(rho / (2 * R)), np.radians(lat0)
    lat = np.arcsin(np.cos(c) * np.sin(p0) + y * np.sin(c) * np.cos(p0) / rho)
    lon = np.arctan2(x * np.sin(c), rho * np.cos(p0) * np.cos(c) - y * np.sin(p0) * np.sin(c))
    return (lon0 + float(np.degrees(lon)) + 540) % 360 - 180, float(np.degrees(lat))


def project(g, lon0: float, lat0: float):
    """中心から見た平面へ。日付変更線・南極点で切れている図形は、継ぎ目を少し太らせて閉じる"""
    p = shapely.make_valid(shapely.transform(shapely.segmentize(g, 0.5), lambda a: laea(a, lon0, lat0)))
    lon_min, _, lon_max, _ = g.bounds
    if lon_max - lon_min > 359:
        p = p.buffer(1.0, join_style="mitre").buffer(-1.0, join_style="mitre")
    return clean(p)


def make(id_: str, name: str, en: str, kind: str, g) -> dict | None:
    v = shapely.get_coordinates(max(shapely.get_parts(g), key=lambda q: q.area))
    lam, phi = np.radians(v[:, 0]), np.radians(v[:, 1])
    m = np.array([np.cos(phi) * np.cos(lam), np.cos(phi) * np.sin(lam), np.sin(phi)]).mean(axis=1)
    lon, lat = float(np.degrees(np.arctan2(m[1], m[0]))), float(np.degrees(np.arctan2(m[2], np.hypot(m[0], m[1]))))
    for _ in range(3):
        p = project(g, lon, lat)
        lon, lat = inverse(p.centroid.x, p.centroid.y, lon, lat)
    p = project(g, lon, lat)
    area = p.area
    if area < MIN_AREA_KM2:
        return None
    tol = max(0.1, area**0.5 / 300)
    s = p.simplify(tol)
    parts = [Polygon(q.exterior, [h for h in q.interiors if Polygon(h).area > 9 * tol**2]) for q in shapely.get_parts(s)]
    biggest = max(q.area for q in parts)
    parts = [q for q in parts if q.area > 4 * tol**2 or q.area == biggest]
    # 省いた小島・間引きで変わった面積を、全体のわずかな拡大で元に戻す（描いた面積 = 元の面積）
    k = (area / sum(q.area for q in parts)) ** 0.5
    assert abs(k - 1) < 0.02, (name, k)
    polys = []
    for q in parts:
        rings = []
        for ring in (lambda o: [o.exterior, *o.interiors])(orient(q, -1.0)):  # 外周は時計回り（d3-geo の向き）
            a = np.rint(np.asarray(ring.coords)[:-1] * k / UNIT_KM).astype(int)
            a = a[np.any(a != np.roll(a, 1, axis=0), axis=1)]
            if len(a) >= 3:
                d = np.vstack([a[:1], np.diff(a, axis=0)])  # 前の点との差で持つ（ファイルを小さくする）
                rings.append(d.ravel().tolist())
        if rings:
            polys.append(rings)
    return {"id": id_, "name": name, "en": en, "kind": kind, "lat": round(lat, 3), "lon": round(lon, 3), "areaKm2": round(area), "polygons": polys}


def main() -> int:
    recs = [(r.record.as_dict(), clean(shape(r.shape.__geo_interface__))) for r in natural_earth("countries", CACHE).iterShapeRecords()]
    land = [q for r in natural_earth("land", CACHE).iterShapes() for q in shapely.get_parts(clean(shape(r.__geo_interface__)))]
    by = {r["ADM0_A3"]: g for r, g in recs}
    cont = lambda c: [g for r, g in recs if r["CONTINENT"] == c and r["ADM0_A3"] != "RUS"]  # noqa: E731
    rus_eu, rus_as = by["RUS"].intersection(EUROPE_RUSSIA), by["RUS"].difference(EUROPE_RUSSIA)
    at = lambda lon, lat: next(q for q in land if q.contains(Point(lon, lat)))  # noqa: E731
    europe = [g.intersection(box(-32, 33, 70, 82)) for g in cont("Europe")]
    shapes = [
        make("asia", "アジア", "Asia", "continent", clean(unary_union([*cont("Asia"), rus_as]))),
        make("africa", "アフリカ", "Africa", "continent", clean(unary_union(cont("Africa")))),
        make("north-america", "北アメリカ", "North America", "continent", clean(unary_union(cont("North America")))),
        make("south-america", "南アメリカ", "South America", "continent", clean(unary_union([*cont("South America"), by["FRA"].intersection(box(-55, 1, -51, 6))]))),
        make("antarctica", "南極大陸", "Antarctica", "continent", by["ATA"]),
        make("europe", "ヨーロッパ（ウラル山脈まで）", "Europe", "continent", clean(unary_union([*europe, rus_eu]))),
        make("australia-mainland", "オーストラリア大陸", "Australia (mainland)", "continent", at(134, -25)),
    ]
    for r, g in recs:
        if r["TYPE"] in ("Lease", "Indeterminate") or r["ADM0_A3"] == "ATA":
            continue
        name, area_box = MAINLAND.get(r["ADM0_A3"], (r["NAME_JA"] or r["NAME"], None))
        shapes.append(make(r["ADM0_A3"].lower(), name, r["NAME_EN"] or r["NAME"], "country", clean(g.intersection(area_box)) if area_box else g))
    shapes += [make(i, ja, en, "island", at(lon, lat)) for i, ja, en, lon, lat in ISLANDS]
    shapes = sorted((s for s in shapes if s), key=lambda s: (["continent", "country", "island"].index(s["kind"]), -s["areaKm2"]))
    assert len({s["id"] for s in shapes}) == len(shapes)
    OUT.write_text(json.dumps({"version": 1, "unitKm": UNIT_KM, "shapes": shapes}, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8", newline="\n")
    pts = [sum(len(r) // 2 for p in s["polygons"] for r in p) for s in shapes]
    print(f"{len(shapes)} shapes / {sum(pts):,} points (max {max(pts)}) / {OUT.stat().st_size / 1e6:.2f} MB")
    for s in shapes:
        if s["kind"] != "country" or s["id"] in ("jpn", "usa", "rus", "fra", "grl", "gbr", "fji", "nzl", "kaz"):
            print(f"  {s['kind']:9} {s['id']:20} {s['areaKm2']:>12,}  {s['lat']},{s['lon']}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
