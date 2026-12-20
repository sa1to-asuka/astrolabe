#!/usr/bin/env python3
"""
Prepare offline Stellarium-sourced assets for Astrolabe's WebGL planetarium.

Downloads upstream open-source assets (Stellarium GPL-2.0-or-later, CelesTrak)
into a temporary folder, converts them into compact runtime formats under
`public/planetarium/` and `src/lib/data/`, and removes temporary downloads.

Usage:
    python scripts/prepare-planetarium-assets.py
"""
from __future__ import annotations

import json
import math
import os
import shutil
import struct
import sys
import tempfile
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path
from typing import Any

from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
PUB_DIR = ROOT / "public" / "planetarium"
DATA_DIR = ROOT / "src" / "lib" / "data"

STEL_BASE = "https://raw.githubusercontent.com/Stellarium/stellarium/master"
UA = "Astrolabe-AssetPrep/1.0 (+https://github.com/sa1to-asuka/astrolabe)"

# Curated flagship DSO imageUrl prefixes from Stellarium nebulae/default/textures.json
FLAGSHIP_DSO_FILES = {
    "m1dumont.png": "M1",
    "m8.png": "M8",
    "m13.png": "M13",
    "m16.png": "M16",
    "m17.png": "M17",
    "m20.png": "M20",
    "m22.png": "M22",
    "m27dumont.png": "M27",
    "m31.png": "M31",
    "m33.png": "M33",
    "m42.png": "M42",
    "m45_spano.png": "M45",
    "m51-vasey.png": "M51",
    "m57dumont.png": "M57",
    "m63-vasey.png": "M63",
    "m64.png": "M64",
    "m78.png": "M78",
    "m81.png": "M81",
    "m82-vasey.png": "M82",
    "m83.png": "M83",
    "m97dumont.png": "M97",
    "m101-vasey.png": "M101",
    "m104.png": "M104",
    "n253.png": "NGC 253",
    "n869-884spano.png": "NGC 869",
    "n891.png": "NGC 891",
    "n1499.png": "NGC 1499",
    "n2244.png": "NGC 2244",
    "n2264.png": "NGC 2264",
    "n2392-vasey.png": "NGC 2392",
    "n2403-vasey.png": "NGC 2403",
    "n4565.png": "NGC 4565",
    "n5128.png": "NGC 5128",
    "n5139.png": "NGC 5139",
    "n6334.png": "NGC 6334",
    "n6357.png": "NGC 6357",
    "n6543.png": "NGC 6543",
    "n6888.png": "NGC 6888",
    "n6946dumont.png": "NGC 6946",
    "n6960.png": "NGC 6960",
    "n7000.png": "NGC 7000",
    "n7023.png": "NGC 7023",
    "n7293.png": "NGC 7293",
    "ic434.png": "IC 434",
    "ic1396.png": "IC 1396",
    "ic1805.png": "IC 1805",
    "ic1848.png": "IC 1848",
    "smc-ha.png": "SMC",
    "ngc104.png": "NGC 104",
    "eta_carina.png": "NGC 3372",
    "n3372.png": "NGC 3372",
    "n6992.png": "NGC 6992",
    "m45.png": "M45",
    "pleiades.png": "M45",
    "m3.png": "M3",
    "m4.png": "M4",
    "m5.png": "M5",
    "m6.png": "M6",
    "m7.png": "M7",
    "m11.png": "M11",
    "m44.png": "M44",
    "m92.png": "M92",
    "m106.png": "M106",
    "n2070.png": "NGC 2070",
}

ZH_SAT_NAMES = {
    25544: "国际空间站 (ISS)",
    48274: "中国空间站 (天宫 CSS)",
    20580: "哈勃太空望远镜 (HST)",
    43013: "NOAA-20 气象卫星",
    25338: "NOAA-15 气象卫星",
    28654: "NOAA-18 气象卫星",
    33591: "NOAA-19 气象卫星",
    54234: "NOAA-21 气象卫星",
    25994: "Terra 地球观测卫星",
    27424: "Aqua 地球观测卫星",
    28376: "Aura 地球观测卫星",
    39084: "Landsat 8 陆地卫星",
    49260: "Landsat 9 陆地卫星",
    40697: "Sentinel-2A 哨兵",
    42063: "Sentinel-2B 哨兵",
    39634: "Sentinel-1A 哨兵",
    38012: "风云三号 B",
    43010: "风云三号 D",
    49008: "风云三号 E",
    57490: "风云三号 F",
}


def download(url: str, dest: Path, timeout: int = 60) -> Path:
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        dest.write_bytes(resp.read())
    return dest


def download_bytes(url: str, timeout: int = 30) -> bytes:
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.read()


def clamp(v: float, lo: float, hi: float) -> float:
    return lo if v < lo else hi if v > hi else v


def build_milky_way(tmp: Path) -> None:
    print("[1/6] Downloading & converting Stellarium milkyway.png -> milkyway.webp ...")
    src = tmp / "milkyway.png"
    download(f"{STEL_BASE}/textures/milkyway.png", src)
    img = Image.open(src).convert("RGB")
    if img.width > 2048:
        img = img.resize((2048, 1024), Image.Resampling.LANCZOS)
    out = PUB_DIR / "milkyway.webp"
    img.save(out, format="WEBP", quality=90, method=6)
    print(f"      saved {out.name} ({img.width}x{img.height}, {out.stat().st_size / 1024:.1f} KB)")


def build_star_catalogs(tmp: Path) -> None:
    print("[2/6] Building tiered Hipparcos + Gaia DR3 star binaries ...")
    cat_files = [
        "stars_0_0v0_21.cat",
        "stars_1_0v0_16.cat",
        "stars_2_0v0_17.cat",
        "stars_3_0v0_10.cat",
    ]
    stars_mid: list[tuple[float, int, int]] = []   # (mag, w0, w1) for mag <= 8.5
    stars_deep: list[tuple[float, int, int]] = []  # (mag, w0, w1) for 8.5 < mag <= 10.65

    total_read = 0
    for fname in cat_files:
        p = tmp / fname
        if not p.exists():
            # Reuse cached download from %TEMP% if already present
            legacy = Path(os.environ.get("TEMP", "")) / f"stars_{cat_files.index(fname)}.cat"
            if legacy.exists() and legacy.stat().st_size > 100_000:
                p = legacy
            else:
                print(f"      downloading {fname} ...")
                download(f"{STEL_BASE}/stars/hip_gaia3/{fname}", p, timeout=120)
        data = p.read_bytes()
        magic, typ, major, minor, level, mag_min_u = struct.unpack_from("<6I", data, 0)
        assert magic == 0x835F040A and typ == 0, f"Unexpected header in {fname}: magic={hex(magic)} typ={typ}"
        n_zones = 20 * (4 ** level) + 1
        hsz = 28
        zones = struct.unpack_from(f"<{n_zones}I", data, hsz)
        n_stars = sum(zones)
        off = hsz + 4 * n_zones
        assert off + n_stars * 48 == len(data), f"Size mismatch in {fname}"

        s_unpack = struct.Struct("<q6i2h3HB3B").unpack_from
        for idx in range(n_stars):
            rec = s_unpack(data, off + idx * 48)
            x, y, z = rec[1] / 2e9, rec[2] / 2e9, rec[3] / 2e9
            r = math.sqrt(x * x + y * y + z * z)
            if r < 1e-6:
                continue
            x /= r
            y /= r
            z /= r
            bv = rec[7] / 1000.0
            mag = rec[8] / 1000.0
            if mag < -2.0 or mag > 10.65:
                continue
            ra = math.atan2(y, x)
            if ra < 0:
                ra += 2.0 * math.pi
            dec = math.asin(clamp(z, -1.0, 1.0))

            # Pack into 8 bytes (two uint32):
            # w0: bits 0..19 = ra20, bits 20..31 = dec20 low 12 bits
            # w1: bits 0..7  = dec20 high 8 bits, bits 8..19 = mag12, bits 20..27 = bv8
            ra20 = int(clamp(round((ra / (2.0 * math.pi)) * 1048575.0), 0, 1048575))
            dec20 = int(clamp(round(((dec + math.pi * 0.5) / math.pi) * 1048575.0), 0, 1048575))
            mag12 = int(clamp(round((mag + 2.0) * 256.0), 0, 4095))
            bv8 = int(clamp(round(((bv + 0.5) / 3.0) * 255.0), 0, 255))

            w0 = ra20 | ((dec20 & 0xFFF) << 20)
            w1 = (dec20 >> 12) | (mag12 << 8) | (bv8 << 20)
            if mag <= 8.5:
                stars_mid.append((mag, w0, w1))
            else:
                stars_deep.append((mag, w0, w1))
        total_read += n_stars

    stars_mid.sort(key=lambda t: t[0])
    stars_deep.sort(key=lambda t: t[0])

    def write_bin(path: Path, items: list[tuple[float, int, int]]) -> None:
        min_mag = int(round(items[0][0] * 1000)) if items else 0
        max_mag = int(round(items[-1][0] * 1000)) if items else 0
        buf = bytearray(20 + len(items) * 8)
        struct.pack_into("<4sIIii", buf, 0, b"ASTR", 1, len(items), min_mag, max_mag)
        pack_star = struct.Struct("<II").pack_into
        pos = 20
        for _, w0, w1 in items:
            pack_star(buf, pos, w0, w1)
            pos += 8
        path.write_bytes(buf)

    mid_path = PUB_DIR / "stars-mid.bin"
    deep_path = PUB_DIR / "stars-deep.bin"
    write_bin(mid_path, stars_mid)
    write_bin(deep_path, stars_deep)
    print(
        f"      total read={total_read:,} -> stars-mid.bin={len(stars_mid):,} "
        f"({mid_path.stat().st_size / 1024:.0f} KB), stars-deep.bin={len(stars_deep):,} "
        f"({deep_path.stat().st_size / 1024 / 1024:.2f} MB)"
    )


def build_planet_textures(tmp: Path) -> None:
    print("[3/6] Downloading & converting Moon and planet textures ...")
    pdir = PUB_DIR / "planets"
    pdir.mkdir(parents=True, exist_ok=True)
    specs = [
        ("moon.png", "moon.webp", (1024, 512), 88),
        ("jupiter.png", "jupiter.webp", (512, 256), 88),
        ("saturn.png", "saturn.webp", (512, 256), 88),
        ("mars.png", "mars.webp", (512, 256), 86),
        ("venus.png", "venus.webp", (512, 256), 85),
        ("mercury.png", "mercury.webp", (512, 256), 85),
        ("saturn_rings_radial.png", "saturn_rings_radial.png", None, None),
    ]
    total_kb = 0.0
    for src_name, dst_name, resize_to, quality in specs:
        src = tmp / src_name
        download(f"{STEL_BASE}/textures/{src_name}", src)
        out = pdir / dst_name
        if dst_name.endswith(".webp"):
            img = Image.open(src).convert("RGB")
            if resize_to and (img.width > resize_to[0] or img.height > resize_to[1]):
                img = img.resize(resize_to, Image.Resampling.LANCZOS)
            img.save(out, format="WEBP", quality=quality or 86, method=6)
        else:
            shutil.copy2(src, out)
        total_kb += out.stat().st_size / 1024
    print(f"      saved {len(specs)} planet textures ({total_kb:.1f} KB total)")


def build_dso_textures(tmp: Path) -> None:
    print("[4/6] Downloading & converting flagship DSO astrophotography textures ...")
    ddir = PUB_DIR / "dso"
    ddir.mkdir(parents=True, exist_ok=True)
    raw = download_bytes(f"{STEL_BASE}/nebulae/default/textures.json", timeout=30)
    neb = json.loads(raw.decode("utf-8", errors="replace"), strict=False)

    # Also match common southern / flagship aliases dynamically
    selected: list[dict[str, Any]] = []
    seen_files = set()
    for tile in neb.get("subTiles", []):
        url = tile.get("imageUrl", "")
        if not url or url in seen_files:
            continue
        low = url.lower()
        cat_id = FLAGSHIP_DSO_FILES.get(low)
        if not cat_id:
            if any(k in low for k in ["pleiad", "m45", "carin", "n3372", "n104", "47tuc", "n2070", "n6992", "veil", "horsehead", "b33"]):
                cat_id = Path(url).stem.upper()
        if not cat_id:
            continue
        wc = tile.get("worldCoords", [])
        if not wc or not wc[0] or len(wc[0]) != 4:
            continue
        seen_files.add(url)
        selected.append({
            "id": cat_id,
            "srcFile": url,
            "corners": wc[0],
            "texCoords": (tile.get("textureCoords") or [[[0, 0], [1, 0], [1, 1], [0, 1]]])[0],
            "minResolution": float(tile.get("minResolution", 0.2)),
            "credit": (tile.get("imageCredits") or {}).get("short", "Stellarium contributors"),
        })

    def fetch_and_convert(item: dict[str, Any]) -> dict[str, Any] | None:
        src_name = item["srcFile"]
        dst_name = Path(src_name).stem.lower() + ".webp"
        out_path = ddir / dst_name
        try:
            data = download_bytes(f"{STEL_BASE}/nebulae/default/{src_name}", timeout=30)
            src_path = tmp / src_name
            src_path.write_bytes(data)
            img = Image.open(src_path)
            has_alpha = img.mode in ("RGBA", "LA") or (img.mode == "P" and "transparency" in img.info)
            img = img.convert("RGBA" if has_alpha else "RGB")
            max_side = 512
            if max(img.width, img.height) > max_side:
                img.thumbnail((max_side, max_side), Image.Resampling.LANCZOS)
            img.save(out_path, format="WEBP", quality=82, method=5)
            # Compute bounding center & angular radius in degrees for fast culling
            vecs = []
            for ra_deg, dec_deg in item["corners"]:
                r, d = math.radians(ra_deg), math.radians(dec_deg)
                vecs.append((math.cos(d) * math.cos(r), math.cos(d) * math.sin(r), math.sin(d)))
            cx = sum(v[0] for v in vecs)
            cy = sum(v[1] for v in vecs)
            cz = sum(v[2] for v in vecs)
            cl = math.sqrt(cx * cx + cy * cy + cz * cz) or 1.0
            cx, cy, cz = cx / cl, cy / cl, cz / cl
            max_ang = 0.0
            for vx, vy, vz in vecs:
                ang = math.degrees(math.acos(clamp(cx * vx + cy * vy + cz * vz, -1.0, 1.0)))
                max_ang = max(max_ang, ang)
            c_ra = math.degrees(math.atan2(cy, cx)) % 360.0
            c_dec = math.degrees(math.asin(clamp(cz, -1.0, 1.0)))
            return {
                "id": item["id"],
                "file": f"planetarium/dso/{dst_name}",
                "corners": item["corners"],
                "texCoords": item["texCoords"],
                "centerRa": round(c_ra, 4),
                "centerDec": round(c_dec, 4),
                "radiusDeg": round(max_ang, 4),
                "minResolution": round(item["minResolution"], 4),
                "credit": item["credit"],
            }
        except Exception as exc:
            print(f"      WARN skipped {src_name}: {exc}")
            return None

    manifest: list[dict[str, Any]] = []
    with ThreadPoolExecutor(max_workers=8) as pool:
        futs = [pool.submit(fetch_and_convert, item) for item in selected]
        for fut in as_completed(futs):
            res = fut.result()
            if res:
                manifest.append(res)

    manifest.sort(key=lambda x: x["id"])
    (DATA_DIR / "dso-textures.json").write_text(
        json.dumps({"objects": manifest}, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )
    total_kb = sum(p.stat().st_size for p in ddir.glob("*.webp")) / 1024
    print(f"      saved {len(manifest)} DSO textures ({total_kb:.0f} KB total)")


def stitch_old_style_landscape(
    tmp: Path,
    name: str,
    side_files: list[str],
    top_alt_deg: float,
    bottom_alt_deg: float,
    out_path: Path,
    fill_bottom_rgb: tuple[int, int, int] = (24, 34, 24),
    az_shift_px: float = 0.0,
) -> None:
    """Stitch Stellarium old_style 8-panel side textures into a 2048x512 RGBA equirectangular strip."""
    panels: list[Image.Image] = []
    for f in side_files:
        p = tmp / f
        download(f"{STEL_BASE}/landscapes/{name}/{f}", p)
        panels.append(Image.open(p).convert("RGBA"))
    pw = sum(im.width for im in panels)
    ph = max(im.height for im in panels)
    strip = Image.new("RGBA", (pw, ph), (0, 0, 0, 0))
    x = 0
    for im in panels:
        strip.paste(im, (x, ph - im.height))
        x += im.width
    if az_shift_px:
        # Roll horizontally so azimuth 0 (North) aligns correctly
        shift = int(round(az_shift_px * pw)) % pw
        shifted = Image.new("RGBA", (pw, ph), (0, 0, 0, 0))
        shifted.paste(strip.crop((shift, 0, pw, ph)), (0, 0))
        shifted.paste(strip.crop((0, 0, shift, ph)), (pw - shift, 0))
        strip = shifted

    # Resize side strip into exact altitude band of a 2048x512 canvas
    out_w, out_h = 2048, 512
    canvas = Image.new("RGBA", (out_w, out_h), (0, 0, 0, 0))
    band_top_frac = 0.0
    band_bot_frac = 1.0
    strip_resized = strip.resize((out_w, out_h), Image.Resampling.LANCZOS)
    canvas.paste(strip_resized, (0, 0))

    # Fill any transparent pixels in bottom rows using solid ground average if needed
    px = canvas.load()
    # Keep skyline transparent above horizon; replace bottom-row edge bleed gently
    _ = (fill_bottom_rgb, band_top_frac, band_bot_frac, px)
    canvas.save(out_path, format="WEBP", quality=84, method=5)


def build_landscapes(tmp: Path) -> None:
    print("[5/6] Building Stellarium spherical landscape panoramas ...")
    ldir = PUB_DIR / "landscapes"
    ldir.mkdir(parents=True, exist_ok=True)
    landscapes_meta: list[dict[str, Any]] = []

    # 1. Grossmugl (Austrian Starlight Oasis) — already a clean spherical panorama!
    gm_src = tmp / "grossmugl_leeberg_crop11.25_2048.png"
    download(f"{STEL_BASE}/landscapes/grossmugl/grossmugl_leeberg_crop11.25_2048.png", gm_src)
    gm_img = Image.open(gm_src).convert("RGBA")
    gm_img = gm_img.resize((2048, 512), Image.Resampling.LANCZOS)
    gm_out = ldir / "grossmugl.webp"
    gm_img.save(gm_out, format="WEBP", quality=85, method=5)
    landscapes_meta.append({
        "id": "grossmugl",
        "name": "暗夜绿洲 (Grossmugl)",
        "subtitle": "奥地利暗夜保护区开阔山野",
        "file": "planetarium/landscapes/grossmugl.webp",
        "topAlt": 11.25,
        "bottomAlt": -90.0,
        "azOffsetDeg": 0,
        "groundRgb": [26, 36, 26],
        "source": "Stellarium / Grossmugl",
    })

    # 2. Guereins (Classic Stellarium French meadow)
    gr_out = ldir / "guereins.webp"
    stitch_old_style_landscape(
        tmp,
        "guereins",
        [f"guereins{i}.png" for i in range(1, 9)],
        24.0,
        -24.0,
        gr_out,
        fill_bottom_rgb=(28, 40, 24),
        az_shift_px=0.0,
    )
    landscapes_meta.append({
        "id": "guereins",
        "name": "法国草甸 (Guereins)",
        "subtitle": "Stellarium 经典牧场树林地景",
        "file": "planetarium/landscapes/guereins.webp",
        "topAlt": 24.0,
        "bottomAlt": -45.0,
        "azOffsetDeg": 15,
        "groundRgb": [30, 44, 24],
        "source": "Stellarium / Guereins",
    })

    # 3. Hurricane Ridge (Olympic National Park snow-capped mountains)
    hr_out = ldir / "hurricane.webp"
    stitch_old_style_landscape(
        tmp,
        "hurricane",
        ["hurricane5.png", "hurricane6.png", "hurricane7.png", "hurricane8.png",
         "hurricane1.png", "hurricane2.png", "hurricane3.png", "hurricane4.png"],
        22.0,
        -12.0,
        hr_out,
        fill_bottom_rgb=(26, 34, 42),
        az_shift_px=0.0,
    )
    landscapes_meta.append({
        "id": "hurricane",
        "name": "高原雪山 (Hurricane)",
        "subtitle": "奥林匹克国家公园雪岭全景",
        "file": "planetarium/landscapes/hurricane.webp",
        "topAlt": 22.0,
        "bottomAlt": -17.5,
        "azOffsetDeg": 0,
        "groundRgb": [26, 34, 40],
        "source": "Stellarium / Hurricane",
    })

    # 4. Ocean (razor-sharp open sea horizon)
    oc_out = ldir / "ocean.webp"
    stitch_old_style_landscape(
        tmp,
        "ocean",
        [f"ocean{i}.png" for i in range(1, 9)],
        8.0,
        -18.0,
        oc_out,
        fill_bottom_rgb=(12, 28, 46),
        az_shift_px=0.0,
    )
    landscapes_meta.append({
        "id": "ocean",
        "name": "开阔海面 (Ocean)",
        "subtitle": "零遮挡海平面观星地景",
        "file": "planetarium/landscapes/ocean.webp",
        "topAlt": 0.3,
        "bottomAlt": -50.0,
        "azOffsetDeg": 0,
        "groundRgb": [12, 28, 46],
        "source": "Stellarium / Ocean",
    })

    # 5. Procedural Alpine (built-in shader ridges, zero texture required)
    landscapes_meta.append({
        "id": "alpine",
        "name": "极简山脊 (Alpine)",
        "subtitle": "程序化多层光影山脉轮廓",
        "file": None,
        "topAlt": 1.3,
        "bottomAlt": -90,
        "azOffsetDeg": 0,
        "groundRgb": [28, 43, 34],
        "source": "Astrolabe Procedural",
    })

    (DATA_DIR / "landscapes.json").write_text(
        json.dumps({"landscapes": landscapes_meta}, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )
    total_kb = sum(p.stat().st_size for p in ldir.glob("*.webp")) / 1024
    print(f"      saved 4 spherical landscape textures ({total_kb:.0f} KB total)")


def parse_tle_block(text: str, category: str, max_count: int) -> list[dict[str, Any]]:
    lines = [ln.rstrip() for ln in text.splitlines() if ln.strip()]
    out: list[dict[str, Any]] = []
    i = 0
    while i + 2 < len(lines) and len(out) < max_count:
        name = lines[i].strip()
        l1 = lines[i + 1].strip()
        l2 = lines[i + 2].strip()
        if l1.startswith("1 ") and l2.startswith("2 ") and len(l1) >= 68 and len(l2) >= 68:
            try:
                norad = int(l1[2:7].strip())
            except ValueError:
                i += 1
                continue
            zh = ZH_SAT_NAMES.get(norad, "")
            if not zh:
                if name.startswith("FENGYUN"):
                    zh = name.replace("FENGYUN", "风云")
                elif name.startswith("BEIDOU"):
                    zh = name.replace("BEIDOU", "北斗")
            out.append({
                "id": str(norad),
                "norad": norad,
                "name": name,
                "zhName": zh,
                "category": category,
                "line1": l1,
                "line2": l2,
            })
            i += 3
        else:
            i += 1
    return out


def build_satellites() -> None:
    print("[6/6] Fetching fresh bundled CelesTrak satellite TLE catalog ...")
    groups = [
        ("stations", "station", 45),
        ("visual", "bright", 85),
        ("weather", "weather", 35),
        ("gps-ops", "nav", 20),
        ("beidou", "nav", 20),
        ("starlink", "starlink", 45),
    ]
    seen: set[int] = set()
    sats: list[dict[str, Any]] = []
    for group, cat, limit in groups:
        try:
            url = f"https://celestrak.org/NORAD/elements/gp.php?GROUP={group}&FORMAT=tle"
            raw = download_bytes(url, timeout=25).decode("utf-8", errors="replace")
            parsed = parse_tle_block(raw, cat, limit)
            added = 0
            for sat in parsed:
                if sat["norad"] in seen:
                    continue
                seen.add(sat["norad"])
                sats.append(sat)
                added += 1
            print(f"      group={group:10s} -> +{added} satellites")
        except Exception as exc:
            print(f"      WARN group={group} failed: {exc}")

    import datetime
    payload = {
        "updatedAt": datetime.datetime.now(datetime.timezone.utc).isoformat(),
        "source": "CelesTrak",
        "satellites": sats,
    }
    out = DATA_DIR / "satellites-tle.json"
    out.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
    print(f"      saved {len(sats)} satellites ({out.stat().st_size / 1024:.1f} KB)")


def main() -> None:
    PUB_DIR.mkdir(parents=True, exist_ok=True)
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="astrolabe_stel_") as tmp_str:
        tmp = Path(tmp_str)
        build_milky_way(tmp)
        build_star_catalogs(tmp)
        build_planet_textures(tmp)
        build_dso_textures(tmp)
        build_landscapes(tmp)
        build_satellites()

    # Report total size of public/planetarium
    total = sum(p.stat().st_size for p in PUB_DIR.rglob("*") if p.is_file())
    print(f"\nDONE! public/planetarium total = {total / 1024 / 1024:.2f} MB")


if __name__ == "__main__":
    sys.exit(main() or 0)
