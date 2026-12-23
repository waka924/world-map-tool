#!/usr/bin/env python3
"""
「現実の地球（Earth）」プリセット用の地図画像を作る前処理（Step 1）。

正距円筒図法・8192×4096 px（西経 180°〜東経 180°、北緯 90°〜南緯 90°。1 画素 = 360/8192 度の正方形）で、
次の 3 枚を public/maps/earth/ に書き出す。

  earth_binary.png              陸地と海（＋主要湖沼）の厳密 2 色。アンチエイリアスなし、1bit インデックス PNG
  earth_satellite.webp          NASA Blue Marble Next Generation（2004 年 7 月・地形＋海底地形）
  earth_satellite_labeled.webp  上に陸上の国境線と主要国の国名（英語）を重ねたもの
  thumbnail.webp                初期画面の「登録済みマップ」一覧に出す 640×320 px の縮小版（衛星写真）

アプリとの整合:
  - 海の色はサンプル地図の「大洋」と同じ #2E6E9E。アプリは初回読み込み時に最大面積の色を「海」にするので、
    palette.json がなくても海・陸が正しく判定される（海は地表の約 71 %）
  - 湖沼は海と同じ色でくり抜く。アプリは外洋につながらない水域を自動で「湖」として扱う
  - アプリの PNG デコーダは 1bit のインデックス PNG を読める

入力（どれもパブリックドメインまたは再配布可）は scripts/.cache/ に保存し、2 回目以降は再利用する:
  - NASA Visible Earth / Blue Marble Next Generation（クレジット: NASA Earth Observatory）
  - Natural Earth 10m（パブリックドメイン）: land / lakes / admin_0_boundary_lines_land / admin_0_countries

使い方（リポジトリの直下で）:
  python -m venv scripts/.venv
  scripts/.venv/Scripts/python -m pip install -r scripts/requirements-earth.txt   # macOS・Linux は scripts/.venv/bin/python
  scripts/.venv/Scripts/python scripts/generate_earth_assets.py
"""

from __future__ import annotations

import argparse
import io
import math
import sys
import time
import urllib.request
import zipfile
from dataclasses import dataclass
from pathlib import Path

import numpy as np
import shapefile  # pyshp
from PIL import Image, ImageDraw, ImageFont

W, H = 8192, 4096
EARTH_RADIUS_KM = 6371.0088  # アプリの既定の惑星半径（平均半径）と同じ
SEA_RGB = (0x2E, 0x6E, 0x9E)  # サンプル地図の「大洋」と同じ
LAND_RGB = (0xC8, 0xB9, 0x8F)
# 実際の陸地面積（湖・内水面を含む）。Natural Earth の陸地はこれとほぼ一致するはず
REAL_LAND_KM2 = (1.46e8, 1.51e8)

ROOT = Path(__file__).resolve().parent.parent
BMNG_URL = (
    "https://assets.science.nasa.gov/content/dam/science/esd/eo/images/bmng/"
    "bmng-topography-bathymetry/july/world.topo.bathy.200407.3x21600x10800.jpg"
)
NE_BASE = "https://naciscdn.org/naturalearth/10m/"
NE_LAYERS = {
    "land": "physical/ne_10m_land.zip",
    "lakes": "physical/ne_10m_lakes.zip",
    "borders": "cultural/ne_10m_admin_0_boundary_lines_land.zip",
    "countries": "cultural/ne_10m_admin_0_countries.zip",
}
USER_AGENT = "earth-assets-script/1.0 (+python-urllib)"


def _encodable(text: str) -> bool:
    try:
        text.encode(sys.stdout.encoding or "utf-8")
        return True
    except (UnicodeEncodeError, LookupError):
        return False


# Windows の日本語コンソール（cp932）は「²」を表示できない
KM2 = "km²" if _encodable("km²") else "km2"


def log(msg: str) -> None:
    print(msg.replace("km²", KM2), flush=True)


# ---------------------------------------------------------------------------
# ダウンロード（キャッシュつき）
# ---------------------------------------------------------------------------


def download(url: str, dest: Path) -> Path:
    if dest.exists() and dest.stat().st_size > 0:
        log(f"  キャッシュを使用: {dest.name} ({dest.stat().st_size / 1e6:.1f} MB)")
        return dest
    dest.parent.mkdir(parents=True, exist_ok=True)
    part = dest.with_suffix(dest.suffix + ".part")
    log(f"  ダウンロード: {url}")
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=120) as res, open(part, "wb") as f:
        total = int(res.headers.get("Content-Length") or 0)
        done = 0
        last = 0.0
        while chunk := res.read(1 << 20):
            f.write(chunk)
            done += len(chunk)
            if time.time() - last > 2:
                last = time.time()
                pct = f"{done / total * 100:5.1f}%" if total else ""
                log(f"    {done / 1e6:7.1f} MB {pct}")
    if total and part.stat().st_size != total:
        part.unlink()
        raise RuntimeError(f"{url} のダウンロードが途中で切れました（{done} / {total} バイト）")
    part.replace(dest)
    log(f"    完了: {dest.name} ({dest.stat().st_size / 1e6:.1f} MB)")
    return dest


def natural_earth(name: str, cache: Path) -> shapefile.Reader:
    """zip の中のシェープファイルを、展開せずに読む（長いパスでも Windows のパス長の上限に当たらない）"""
    rel = NE_LAYERS[name]
    zpath = download(NE_BASE + rel, cache / Path(rel).name)
    stem = zpath.stem
    with zipfile.ZipFile(zpath) as z:
        part = {ext: io.BytesIO(z.read(f"{stem}.{ext}")) for ext in ("shp", "shx", "dbf")}
    return shapefile.Reader(shp=part["shp"], shx=part["shx"], dbf=part["dbf"], encoding="utf-8")


# ---------------------------------------------------------------------------
# 座標と面積
# ---------------------------------------------------------------------------


def to_px(lon: np.ndarray, lat: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """経緯度 → 画素の連続座標（画素 i は [i, i+1) を占め、中心は i + 0.5）"""
    return (lon + 180.0) / 360.0 * W, (90.0 - lat) / 180.0 * H


def row_areas_km2() -> np.ndarray:
    """各行の 1 画素あたりの球面面積（km²）"""
    lat_edges = np.radians(90.0 - np.arange(H + 1) * 180.0 / H)
    return EARTH_RADIUS_KM**2 * (2 * math.pi / W) * (np.sin(lat_edges[:-1]) - np.sin(lat_edges[1:]))


def mask_area_km2(mask: np.ndarray) -> float:
    return float(np.count_nonzero(mask, axis=1) @ row_areas_km2())


def ring_area_km2(lon: np.ndarray, lat: np.ndarray) -> float:
    """球面上の多角形の符号つき面積（d3-geo などと同じ近似式）"""
    lam = np.radians(lon)
    s = np.sin(np.radians(lat))
    return float(np.sum((np.roll(lam, -1) - lam) * (2 + s + np.roll(s, -1))) * EARTH_RADIUS_KM**2 / 2)


# ---------------------------------------------------------------------------
# アンチエイリアスなしのラスタライズ（偶奇規則・画素中心で判定）
# ---------------------------------------------------------------------------


def polygon_edges(reader: shapefile.Reader, keep=lambda rec: True) -> np.ndarray:
    """すべての多角形の辺 [x0, y0, x1, y1]（画素の連続座標）"""
    chunks = []
    for sr in reader.iterShapeRecords():
        if not keep(sr.record) or not sr.shape.points:
            continue
        pts = np.asarray(sr.shape.points, dtype=np.float64)
        parts = list(sr.shape.parts) + [len(pts)]
        for a, b in zip(parts[:-1], parts[1:]):
            ring = pts[a:b]
            if len(ring) < 3:
                continue
            x, y = to_px(ring[:, 0], ring[:, 1])
            chunks.append(np.stack([x, y, np.roll(x, -1), np.roll(y, -1)], axis=1))
    return np.concatenate(chunks)


def rasterize(edges: np.ndarray) -> np.ndarray:
    """
    画素の中心 (i + 0.5, j + 0.5) が多角形の内側なら True。
    各行で中心の高さを横切る辺の交点を求め、その右側の画素の「内外の反転」を数えて横に累積する。
    Pillow の多角形塗り（輪郭の画素まで塗る）と違い、海岸線の長さに比例した面積の誤差が出ない。
    """
    x0, y0, x1, y1 = edges.T
    ymin = np.minimum(y0, y1)
    ymax = np.maximum(y0, y1)
    j0 = np.clip(np.ceil(ymin - 0.5), 0, H).astype(np.int64)  # 中心の高さ j + 0.5 が [ymin, ymax) に入る行
    j1 = np.clip(np.ceil(ymax - 0.5), 0, H).astype(np.int64)
    n = j1 - j0
    sel = n > 0
    x0, y0, x1, y1, j0, n = x0[sel], y0[sel], x1[sel], y1[sel], j0[sel], n[sel]
    idx = np.repeat(np.arange(len(n)), n)
    rows = j0[idx] + (np.arange(idx.size) - np.repeat(np.cumsum(n) - n, n))
    t = (rows + 0.5 - y0[idx]) / (y1[idx] - y0[idx])
    xc = x0[idx] + t * (x1[idx] - x0[idx])
    cols = np.clip(np.ceil(xc - 0.5), 0, W).astype(np.int64)  # 中心が交点より右の最初の画素
    flat, count = np.unique(rows * (W + 1) + cols, return_counts=True)
    toggle = np.zeros(H * (W + 1), dtype=np.uint8)
    toggle[flat] = count & 1
    toggle = toggle.reshape(H, W + 1)[:, :W]
    return (np.cumsum(toggle, axis=1, dtype=np.uint8) & 1).astype(bool)  # uint8 のあふれは 256 を法とするので偶奇は保たれる


# ---------------------------------------------------------------------------
# 1. 二値画像
# ---------------------------------------------------------------------------


def make_binary(cache: Path, out: Path) -> tuple[np.ndarray, dict]:
    log("[1/3] earth_binary.png（陸地と海・湖の 2 色）")
    land = rasterize(polygon_edges(natural_earth("land", cache)))
    lakes = rasterize(polygon_edges(natural_earth("lakes", cache)))
    final = land & ~lakes
    stats = {
        "land_polygons_km2": mask_area_km2(land),
        "lakes_km2": mask_area_km2(land & lakes),
        "land_km2": mask_area_km2(final),
    }

    img = Image.fromarray(final.astype(np.uint8), mode="P")
    img.putpalette(list(SEA_RGB) + list(LAND_RGB))
    path = out / "earth_binary.png"
    img.save(path, format="PNG", bits=1, optimize=True)

    # --- 検査：読み直して、厳密に 2 色・陸地面積が現実と合うこと ---
    back = Image.open(path)
    assert back.size == (W, H), back.size
    assert back.mode == "P", back.mode
    rgb = np.asarray(back.convert("RGB"))
    keys = (rgb[..., 0].astype(np.uint32) << 16) | (rgb[..., 1].astype(np.uint32) << 8) | rgb[..., 2]
    uniq = np.unique(keys)
    stats["unique_colors"] = int(uniq.size)
    expected = sorted(((c[0] << 16) | (c[1] << 8) | c[2]) for c in (SEA_RGB, LAND_RGB))
    assert uniq.size == 2 and list(map(int, uniq)) == expected, f"ユニーク色が 2 色ではありません: {[f'#{int(k):06X}' for k in uniq[:10]]}"
    land_key = (LAND_RGB[0] << 16) | (LAND_RGB[1] << 8) | LAND_RGB[2]
    assert np.array_equal(keys == land_key, final), "書き出した PNG の陸地が元のマスクと一致しません"
    lo, hi = REAL_LAND_KM2
    assert lo <= stats["land_polygons_km2"] <= hi, f"陸地面積 {stats['land_polygons_km2']:,.0f} km² が現実の値（約 1.49 億 km²）と合いません"
    assert lo - 4e6 <= stats["land_km2"] <= hi, f"湖を除いた陸地面積 {stats['land_km2']:,.0f} km² が想定外です"

    stats["bytes"] = path.stat().st_size
    log(
        f"  ユニーク色 {uniq.size}（{'・'.join(f'#{int(k):06X}' for k in uniq)}）"
        f" / 陸地 {stats['land_polygons_km2'] / 1e8:.4f} 億 km²（うち湖 {stats['lakes_km2'] / 1e4:,.0f} 万 km²）"
        f" → 湖を除く {stats['land_km2'] / 1e8:.4f} 億 km²"
    )
    return final, stats


# ---------------------------------------------------------------------------
# 2. 衛星画像
# ---------------------------------------------------------------------------


def satellite_water(rgb: np.ndarray) -> np.ndarray:
    """Blue Marble（地形＋海底地形）の画素が水か（青が赤より強く、緑より弱くない。氷床・砂漠・植生は外れる）"""
    r = rgb[..., 0].astype(np.int16)
    g = rgb[..., 1].astype(np.int16)
    b = rgb[..., 2].astype(np.int16)
    return (b > r + 10) & (b >= g - 12)


def check_alignment(sat_rgb: np.ndarray, land: np.ndarray, radius: int = 3) -> tuple[tuple[int, int], float, float, float]:
    """
    衛星画像の色から推定した水域と、二値画像の水域を ±radius px ずらして重ね、
    いちばんよく一致するずれ (dx, dy)・その一致率・ずれ 0 の一致率・1px ずらしたときの最良の一致率を返す。
    """
    water_bin = ~land
    water_sat = satellite_water(sat_rgb)
    band = slice(radius + 200, H - radius - 200)  # 極付近の氷床・氷棚は除く
    ref = water_bin[band]
    best = ((0, 0), -1.0)
    zero = 0.0
    near = 0.0
    for dy in range(-radius, radius + 1):
        rows = water_sat[band.start + dy : band.stop + dy]
        for dx in range(-radius, radius + 1):
            score = np.count_nonzero(np.roll(rows, dx, axis=1) == ref) / ref.size
            if score > best[1]:
                best = ((dx, dy), score)
            if dx == 0 and dy == 0:
                zero = score
            elif max(abs(dx), abs(dy)) == 1:
                near = max(near, score)
    return best[0], best[1], zero, near


def make_satellite(cache: Path, out: Path, land: np.ndarray, quality: int) -> tuple[Image.Image, dict]:
    log("[2/3] earth_satellite.webp（NASA Blue Marble 2004 年 7 月）")
    src = download(BMNG_URL, cache / Path(BMNG_URL).name)
    Image.MAX_IMAGE_PIXELS = None  # 21600×10800（2.3 億画素）
    with Image.open(src) as im:
        assert im.size == (21600, 10800), f"想定外の大きさです: {im.size}"
        im.draft("RGB", (im.width // 2, im.height // 2))  # JPEG を 1/2 で直接デコード（範囲は変わらない）
        im = im.convert("RGB")
        # 画素の辺どうしを合わせる縮小なので、左右 ±180°・上下 ±90° の範囲はそのまま
        sat = im.resize((W, H), Image.Resampling.LANCZOS)
    rgb = np.asarray(sat)
    (dx, dy), score, zero, near = check_alignment(rgb, land)
    log(
        f"  位置合わせの検査（水域の一致率）: ずれ 0px {zero * 100:.2f}% / 1px ずらすと最大 {near * 100:.2f}%"
        f" / 最良 dx={dx}, dy={dy}"
    )
    assert (dx, dy) == (0, 0), f"衛星画像と二値画像が ({dx}, {dy}) px ずれています"
    path = out / "earth_satellite.webp"
    sat.save(path, format="WEBP", quality=quality, method=6)
    with Image.open(path) as back:
        assert back.size == (W, H), back.size
    return sat, {"bytes": path.stat().st_size, "match": zero}


# ---------------------------------------------------------------------------
# 3. 国境線と国名
# ---------------------------------------------------------------------------

FONT_CANDIDATES = [
    "C:/Windows/Fonts/arialbd.ttf",
    "C:/Windows/Fonts/segoeuib.ttf",
    "/System/Library/Fonts/Supplemental/Arial Bold.ttf",
    "/Library/Fonts/Arial Bold.ttf",
    "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
    "/usr/share/fonts/dejavu/DejaVuSans-Bold.ttf",
    "/usr/share/fonts/TTF/DejaVuSans-Bold.ttf",
]


def load_font(path: str | None):
    for p in [path] if path else FONT_CANDIDATES:
        if p and Path(p).exists():
            return lambda size, p=p: ImageFont.truetype(p, size), Path(p).name
    if path:
        raise FileNotFoundError(path)
    return lambda size: ImageFont.load_default(size), "Pillow 内蔵フォント"


def draw_borders(base: Image.Image, cache: Path, width_px: float = 2.0, alpha: float = 0.8) -> int:
    """陸上の国境線を半透明の白い細線で描く（2 倍で描いて縮小し、なめらかにする）"""
    ss = 2
    mask = Image.new("L", (W * ss, H * ss), 0)
    draw = ImageDraw.Draw(mask)
    lines = 0
    for shape in natural_earth("borders", cache).iterShapes():
        pts = np.asarray(shape.points, dtype=np.float64)
        parts = list(shape.parts) + [len(pts)]
        for a, b in zip(parts[:-1], parts[1:]):
            seg = pts[a:b]
            # 日付変更線をまたぐ所で切る
            cut = np.nonzero(np.abs(np.diff(seg[:, 0])) > 180)[0] + 1
            for piece in np.split(seg, cut):
                if len(piece) < 2:
                    continue
                x, y = to_px(piece[:, 0], piece[:, 1])
                draw.line(list(zip((x * ss).tolist(), (y * ss).tolist())), fill=255, width=round(width_px * ss), joint="curve")
                lines += 1
    cover = np.asarray(mask.resize((W, H), Image.Resampling.BOX), dtype=np.float32)
    a = Image.fromarray(np.round(cover * alpha).astype(np.uint8), mode="L")
    base.paste(Image.new("RGB", (W, H), (255, 255, 255)), (0, 0), a)
    return lines


@dataclass
class Country:
    name: str
    kind: str  # Natural Earth の TYPE
    x: float
    y: float
    area_km2: float
    labelrank: int
    width_px: float

    @property
    def priority(self) -> float:
        """置く順番の重み。主権国家を、同じくらいの大きさの属領・帰属未定地より先に置く"""
        return self.area_km2 * (1.0 if self.kind in SOVEREIGN else 0.3)


SOVEREIGN = {"Sovereign country", "Country", "Sovereignty", "Disputed"}
# 種類ごとに、ラベルを付ける最小の面積（km²）。係争中の岩礁・租借地・ごく小さな属領には付けない
# （"Country" は Greenland・Åland・Jersey など、主権国家の一部で別に扱われる地域）
MIN_LABEL_AREA = {"Sovereign country": 0, "Sovereignty": 0, "Country": 2_000, "Disputed": 2_000, "Dependency": 2_000, "Indeterminate": 5_000}


def read_countries(cache: Path) -> list[Country]:
    out = []
    for sr in natural_earth("countries", cache).iterShapeRecords():
        rec = sr.record.as_dict()
        pts = np.asarray(sr.shape.points, dtype=np.float64)
        if len(pts) == 0:
            continue
        parts = list(sr.shape.parts) + [len(pts)]
        # 面積は「国全体」、横幅はラベルを置く点を含む（いちばん大きい）多角形で測る
        rings = [pts[a:b] for a, b in zip(parts[:-1], parts[1:])]
        area = abs(sum(ring_area_km2(r[:, 0], r[:, 1]) for r in rings))
        biggest = max(rings, key=lambda r: abs(ring_area_km2(r[:, 0], r[:, 1])))
        width = (biggest[:, 0].max() - biggest[:, 0].min()) / 360 * W
        lx, ly = rec.get("LABEL_X"), rec.get("LABEL_Y")
        if lx is None or ly is None:
            lx, ly = biggest[:, 0].mean(), biggest[:, 1].mean()
        x, y = to_px(np.array([lx]), np.array([ly]))
        kind = rec.get("TYPE") or ""
        if area < MIN_LABEL_AREA.get(kind, math.inf):
            continue
        name = rec.get("NAME") or rec.get("ADMIN")
        out.append(Country(name, kind, float(x[0]), float(y[0]), area, int(rec.get("LABELRANK") or 10), width))
    return out


SIZE_STEPS = [(5_000_000, 46), (1_500_000, 38), (500_000, 31), (150_000, 25), (40_000, 20), (10_000, 17), (0, 14)]
MIN_SIZE = 14


def font_size(c: Country) -> int:
    size = next(s for limit, s in SIZE_STEPS if c.area_km2 >= limit)
    if c.labelrank <= 2:
        size += 4  # 主要国は一段目立たせる
    elif c.labelrank >= 6:
        size = max(MIN_SIZE, size - 3)
    return size


def wrap(name: str, font, width_px: float) -> str:
    """国の横幅からはみ出す名前は、真ん中に近い空白で 2 行に分ける"""
    if " " not in name or font.getlength(name) <= max(width_px * 1.3, 48):
        return name
    words = name.split(" ")
    best = min(range(1, len(words)), key=lambda i: abs(len(" ".join(words[:i])) - len(" ".join(words[i:]))))
    return " ".join(words[:best]) + "\n" + " ".join(words[best:])


def draw_labels(base: Image.Image, cache: Path, font_path: str | None) -> tuple[int, list[str], str]:
    make_font, font_name = load_font(font_path)
    countries = read_countries(cache)
    # 大きな国から置く（同じくらいなら LABELRANK の小さい = 主要な国から）
    countries.sort(key=lambda c: (-c.priority, c.labelrank))
    layer = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    draw = ImageDraw.Draw(layer)
    placed: list[tuple[float, float, float, float]] = []
    skipped: list[str] = []
    fonts: dict[int, ImageFont.FreeTypeFont] = {}

    def overlaps(box):
        x0, y0, x1, y1 = box
        return any(x0 < b[2] and b[0] < x1 and y0 < b[3] and b[1] < y1 for b in placed)

    # まだ置いていない国のラベル点。大きな国の名前で、隣の小さな国の置き場所をふさがないようにする
    # （ごく小さな国まで守ると大きな国の名前が押し出されるので、5,000 km² 以上の国だけ）
    pending = {id(c): (c.x, c.y) for c in countries if c.area_km2 >= 5_000}

    def covers_pending(box, me):
        x0, y0, x1, y1 = box
        return any(x0 - 4 <= px <= x1 + 4 and y0 - 4 <= py <= y1 + 4 for k, (px, py) in pending.items() if k != me)

    def measure(name: str, s: int):
        font = fonts.setdefault(s, make_font(s))
        text = wrap(name, font, c.width_px)
        stroke = max(2, round(s / 7))
        l, t, r, b = draw.multiline_textbbox((0, 0), text, font=font, align="center", stroke_width=stroke, spacing=round(s * 0.15))
        return font, text, stroke, (l, t, r, b)

    for c in countries:
        pending.pop(id(c), None)
        size = font_size(c)
        # 候補の大きさ：基準から最小まで。国の横幅から大きくはみ出す大きさは使わない（隣の国の場所をふさがないように）
        sizes = list(range(size, MIN_SIZE - 1, -2)) + ([MIN_SIZE] if (size - MIN_SIZE) % 2 else [])
        fit = [s for s in sizes if (lambda bb: bb[2] - bb[0])(measure(c.name, s)[3]) <= max(c.width_px * 1.3, 48)]
        sizes = fit or [MIN_SIZE]
        done = False
        # 1 回目はほかの国のラベル点を避け、どこにも置けなければ 2 回目は避けずに置く
        tries = [(s, avoid) for avoid in (True, False) for s in sizes[:: max(1, len(sizes) // 3)] + ([sizes[-1]] if len(sizes) > 1 else [])]
        # 入らなければ小さくして試す（最小の大きさより小さくはしない = 過密な所の極小国は、文字を潰さずに省く）
        for s, avoid in tries:
            font, text, stroke, (l, t, r, b) = measure(c.name, s)
            w, h = r - l, b - t
            # 置く候補：ラベル点を中心に、だめなら上下左右・斜めへ少しずらす
            offsets = [(0, 0), (0, -h * 0.7), (0, h * 0.7), (-w * 0.45, 0), (w * 0.45, 0)]
            offsets += [(dx * w * 0.4, dy * h * 0.8) for dx in (-1, 1) for dy in (-1, 1)]
            for ox, oy in offsets:
                x0 = c.x + ox - w / 2
                y0 = c.y + oy - h / 2
                pad = 2 + s * 0.12
                box = (x0 - pad, y0 - pad, x0 + w + pad, y0 + h + pad)
                if box[0] < 0 or box[1] < 0 or box[2] > W or box[3] > H or overlaps(box):
                    continue
                if avoid and covers_pending(box, id(c)):
                    continue
                draw.multiline_text(
                    (x0 - l, y0 - t),
                    text,
                    font=font,
                    fill=(255, 255, 255, 255),
                    align="center",
                    spacing=round(s * 0.15),
                    stroke_width=stroke,
                    stroke_fill=(12, 18, 28, 225),
                )
                placed.append(box)
                done = True
                break
            if done:
                break
        if not done:
            skipped.append(c.name)
    base.paste(layer, (0, 0), layer)
    return len(placed), skipped, font_name


def make_labeled(sat: Image.Image, cache: Path, out: Path, quality: int, font_path: str | None) -> dict:
    log("[3/3] earth_satellite_labeled.webp（国境線＋国名）")
    img = sat.copy()
    lines = draw_borders(img, cache)
    labels, skipped, font_name = draw_labels(img, cache, font_path)
    log(f"  国境線 {lines:,} 本 / 国名 {labels} / {labels + len(skipped)} か国・地域（フォント: {font_name}）")
    log(f"  重なるため省いた {len(skipped)} 件: {', '.join(skipped)}")
    path = out / "earth_satellite_labeled.webp"
    img.save(path, format="WEBP", quality=quality, method=6)
    with Image.open(path) as back:
        assert back.size == (W, H), back.size
    return {"bytes": path.stat().st_size, "labels": labels, "skipped": skipped, "font": font_name}


def make_thumbnail(sat: Image.Image, out: Path) -> dict:
    """初期画面の一覧に出す縮小版（衛星写真を 640×320 に縮める）"""
    path = out / "thumbnail.webp"
    sat.resize((640, 320), Image.Resampling.LANCZOS).save(path, format="WEBP", quality=80, method=6)
    return {"bytes": path.stat().st_size}


# ---------------------------------------------------------------------------


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0], formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--out", type=Path, default=ROOT / "public" / "maps" / "earth", help="出力先（既定: public/maps/earth）")
    ap.add_argument("--cache", type=Path, default=ROOT / "scripts" / ".cache", help="ダウンロードのキャッシュ（既定: scripts/.cache）")
    ap.add_argument("--quality", type=int, default=85, help="WebP の品質（既定: 85）")
    ap.add_argument("--font", help="国名に使う TrueType フォント（既定: Arial Bold などを自動で探す）")
    args = ap.parse_args()
    args.out.mkdir(parents=True, exist_ok=True)
    t0 = time.time()

    land, binary = make_binary(args.cache, args.out)
    sat, satellite = make_satellite(args.cache, args.out, land, args.quality)
    labeled = make_labeled(sat, args.cache, args.out, args.quality, args.font)
    thumb = make_thumbnail(sat, args.out)

    mb = lambda n: f"{n / 1024 / 1024:.2f} MB"  # noqa: E731
    log("")
    log(f"完了（{time.time() - t0:.0f} 秒）→ {args.out}")
    log(f"  earth_binary.png              {W}×{H}  {mb(binary['bytes'])}  ユニーク色 {binary['unique_colors']}  陸地 {binary['land_km2']:,.0f} km²")
    log(f"  earth_satellite.webp          {W}×{H}  {mb(satellite['bytes'])}  二値画像との水域の一致 {satellite['match'] * 100:.2f}%（ずれ 0px）")
    log(f"  earth_satellite_labeled.webp  {W}×{H}  {mb(labeled['bytes'])}  国名ラベル {labeled['labels']} か国・地域")
    log(f"  thumbnail.webp                640×320  {mb(thumb['bytes'])}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
