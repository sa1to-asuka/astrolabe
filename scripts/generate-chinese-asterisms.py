"""Generate the offline Three Enclosures and Twenty-Eight Mansions overlay.

The source sky culture is the Chinese skyculture distributed with Stellarium.
Its HIP-based line definitions are bound to J2000 coordinates from HYG v3.8 so
the frontend can project them through the same WCS and local residual model as
the western constellation figures.
"""

from __future__ import annotations

import csv
import gzip
import json
import math
from pathlib import Path


ENCLOSURE_WALLS = {
    "\u7d2b\u5fae\u53f3\u57a3": "purple",
    "\u7d2b\u5fae\u5de6\u57a3": "purple",
    "\u592a\u5fae\u53f3\u57a3": "supreme",
    "\u592a\u5fae\u5de6\u57a3": "supreme",
    "\u5929\u5e02\u53f3\u57a3": "market",
    "\u5929\u5e02\u5de6\u57a3": "market",
}
ENCLOSURES = {
    "purple": {
        "id": "purple-forbidden-enclosure",
        "name": "\u7d2b\u5fae\u57a3",
        "englishName": "Purple Forbidden Enclosure",
    },
    "supreme": {
        "id": "supreme-palace-enclosure",
        "name": "\u592a\u5fae\u57a3",
        "englishName": "Supreme Palace Enclosure",
    },
    "market": {
        "id": "heavenly-market-enclosure",
        "name": "\u5929\u5e02\u57a3",
        "englishName": "Heavenly Market Enclosure",
    },
}


def mean_sky_position(nodes: list[dict]) -> tuple[float, float]:
    if not nodes:
        return (0.0, 0.0)
    ra = math.degrees(
        math.atan2(
            sum(math.sin(math.radians(node["ra"])) for node in nodes),
            sum(math.cos(math.radians(node["ra"])) for node in nodes),
        )
    ) % 360.0
    dec = sum(node["dec"] for node in nodes) / len(nodes)
    return (round(ra, 5), round(dec, 5))


def make_asterism(entry: dict, nodes_by_hip: dict[int, dict]) -> dict:
    nodes = [
        nodes_by_hip[hip]
        for line in entry.get("lines", [])
        for hip in line
        if hip in nodes_by_hip
    ]
    unique_nodes = {node["hip"]: node for node in nodes}
    label_ra, label_dec = mean_sky_position(list(unique_nodes.values()))
    common_name = entry["common_name"]
    return {
        "id": entry["id"].replace(" ", "-"),
        "name": common_name["native"],
        "englishName": common_name.get("english", ""),
        "lines": entry.get("lines", []),
        "labelRa": label_ra,
        "labelDec": label_dec,
    }


def main() -> None:
    root = Path(__file__).resolve().parents[1]
    source_index = root / ".tools" / "stellarium-chinese-index.json"
    source_hyg = root / ".tools" / "hyg_v38.csv.gz"
    output = root / "src" / "lib" / "data" / "chinese-asterisms.json"

    sky_culture = json.loads(source_index.read_text(encoding="utf-8"))
    mansion_order = [
        item["native"] + "\u5bbf"
        for item in sky_culture["lunar_system"]["names"]
    ]
    mansion_by_name = {
        item["common_name"]["native"]: item
        for item in sky_culture["constellations"]
        if item["common_name"]["native"].endswith("\u5bbf")
    }
    wall_by_name = {
        item["common_name"]["native"]: item
        for item in sky_culture["constellations"]
        if item["common_name"]["native"] in ENCLOSURE_WALLS
    }
    selected = list(mansion_by_name.values()) + list(wall_by_name.values())
    required_hips = {
        hip
        for item in selected
        for line in item.get("lines", [])
        for hip in line
    }
    nodes_by_hip: dict[int, dict] = {}
    with gzip.open(source_hyg, "rt", encoding="utf-8", newline="") as source:
        for row in csv.DictReader(source):
            try:
                hip = int(row.get("hip", ""))
            except ValueError:
                continue
            if hip not in required_hips:
                continue
            try:
                ra = round(float(row["ra"]) * 15.0, 5)
                dec = round(float(row["dec"]), 5)
                magnitude = round(float(row["mag"]), 2)
            except (KeyError, TypeError, ValueError):
                continue
            nodes_by_hip[hip] = {
                "hip": hip,
                "ra": ra,
                "dec": dec,
                "magnitude": magnitude,
                "properName": (row.get("proper") or "").strip(),
                "bayer": (row.get("bayer") or "").strip(),
                "constellation": (row.get("con") or "").strip(),
            }

    missing = sorted(required_hips - nodes_by_hip.keys())
    if missing:
        raise ValueError(f"HYG is missing Chinese skyculture HIP ids: {missing}")

    asterisms: list[dict] = []
    for name in mansion_order:
        if name not in mansion_by_name:
            raise ValueError(f"Missing lunar mansion figure: {name}")
        item = make_asterism(mansion_by_name[name], nodes_by_hip)
        asterisms.append({**item, "group": "mansion"})

    for group_id, definition in ENCLOSURES.items():
        walls = [
            item
            for name, item in wall_by_name.items()
            if ENCLOSURE_WALLS[name] == group_id
        ]
        lines = [line for wall in walls for line in wall.get("lines", [])]
        proxy = {
            "id": definition["id"],
            "common_name": {
                "native": definition["name"],
                "english": definition["englishName"],
            },
            "lines": lines,
        }
        item = make_asterism(proxy, nodes_by_hip)
        asterisms.append({**item, "group": "enclosure"})

    used_hips = sorted(
        {
            hip
            for item in asterisms
            for line in item["lines"]
            for hip in line
            if hip in nodes_by_hip
        }
    )
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(
        json.dumps(
            {
                "schemaVersion": 1,
                "source": {
                    "name": "Stellarium Chinese skyculture",
                    "repository": "https://github.com/Stellarium/stellarium-skycultures",
                    "license": "AGPL-3.0-or-later",
                    "positions": "HYG Database v3.8",
                    "positionsLicense": "CC-BY-SA-4.0",
                },
                "count": len(asterisms),
                "nodes": [nodes_by_hip[hip] for hip in used_hips],
                "asterisms": asterisms,
            },
            ensure_ascii=False,
            separators=(",", ":"),
        ),
        encoding="utf-8",
    )
    print(
        f"Wrote {len(asterisms)} Chinese asterisms, "
        f"{len(used_hips)} stars to {output}"
    )


if __name__ == "__main__":
    main()
