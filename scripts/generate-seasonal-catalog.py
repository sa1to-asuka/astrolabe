"""Generate offline seasonal asterisms from the public HYG database.

The HIP line definitions are compact factual geometry for seven widely used
naked-eye patterns. HYG supplies the J2000 positions, designations and proper
names used to bind each projected endpoint to a real star.
"""

from __future__ import annotations

import argparse
import csv
import gzip
import io
import json
import math
from pathlib import Path


PATTERNS = [
    {
        "id": "big-dipper",
        "name": "北斗七星",
        "season": "全年",
        "lines": [
            [54061, 53910], [53910, 58001], [58001, 59774],
            [59774, 62956], [62956, 65378], [65378, 67301],
        ],
    },
    {
        "id": "spring-triangle",
        "name": "春季大三角",
        "season": "春季",
        "lines": [[69673, 65474], [65474, 57632], [57632, 69673]],
    },
    {
        "id": "spring-diamond",
        "name": "春季大钻石",
        "season": "春季",
        "lines": [[69673, 65474], [65474, 57632], [57632, 63125], [63125, 69673]],
    },
    {
        "id": "summer-triangle",
        "name": "夏季大三角",
        "season": "夏季",
        "lines": [[91262, 102098], [102098, 97649], [97649, 91262]],
    },
    {
        "id": "autumn-square",
        "name": "秋季四边形",
        "season": "秋季",
        "lines": [[113963, 113881], [113881, 677], [677, 1067], [1067, 113963]],
    },
    {
        "id": "winter-triangle",
        "name": "冬季大三角",
        "season": "冬季",
        "lines": [[27989, 32349], [32349, 37279], [37279, 27989]],
    },
    {
        "id": "winter-diamond",
        "name": "冬季大钻石",
        "season": "冬季",
        "lines": [
            [32349, 24436], [24436, 21421], [21421, 24608],
            [24608, 37826], [37826, 37279], [37279, 32349],
        ],
    },
]


def open_text(path: Path):
    if path.suffix.lower() == ".gz":
        return io.TextIOWrapper(gzip.open(path, "rb"), encoding="utf-8", newline="")
    return path.open(encoding="utf-8", newline="")


def main() -> None:
    root = Path(__file__).resolve().parents[1]
    parser = argparse.ArgumentParser()
    parser.add_argument("input", type=Path, help="HYG v3 CSV or CSV.gz")
    parser.add_argument(
        "--output",
        type=Path,
        default=root / "src/lib/data/seasonal-asterisms.json",
    )
    parser.add_argument(
        "--star-names",
        type=Path,
        default=root / "src/lib/data/star-names-zh.json",
    )
    args = parser.parse_args()

    chinese_names = json.loads(args.star_names.read_text(encoding="utf-8"))
    required = {hip for pattern in PATTERNS for pair in pattern["lines"] for hip in pair}
    found: dict[int, dict] = {}
    with open_text(args.input) as source:
        for row in csv.DictReader(source):
            try:
                hip = int(row["hip"])
            except (KeyError, TypeError, ValueError):
                continue
            if hip not in required:
                continue
            try:
                ra = round(float(row["ra"]) * 15.0, 5)
                dec = round(float(row["dec"]), 5)
                magnitude = round(float(row["mag"]), 2)
            except (KeyError, TypeError, ValueError):
                continue
            proper = (row.get("proper") or "").strip()
            found[hip] = {
                "hip": hip,
                "ra": ra,
                "dec": dec,
                "magnitude": magnitude,
                "properName": proper,
                "chineseName": chinese_names.get(proper, ""),
                "bayer": (row.get("bayer") or "").strip(),
                "constellation": (row.get("con") or "").strip(),
            }

    missing = sorted(required - found.keys())
    if missing:
        raise ValueError(f"HYG source is missing HIP identifiers: {missing}")

    patterns = []
    for pattern in PATTERNS:
        node_ids = {hip for pair in pattern["lines"] for hip in pair}
        nodes = [found[hip] for hip in sorted(node_ids)]
        mean_ra = math.degrees(math.atan2(
            sum(math.sin(math.radians(node["ra"])) for node in nodes),
            sum(math.cos(math.radians(node["ra"])) for node in nodes),
        )) % 360.0
        patterns.append({
            **pattern,
            "ra": round(mean_ra, 4),
            "dec": round(sum(node["dec"] for node in nodes) / len(nodes), 4),
            "nodes": nodes,
        })

    output = {
        "schemaVersion": 1,
        "source": {
            "name": "HYG Database v3.8",
            "repository": "https://github.com/astronexus/HYG-Database",
            "license": "CC-BY-SA-4.0",
            "hygBlobSha1": "71b5857d05ce1fff6bb9d665515040f427e53596",
        },
        "count": len(patterns),
        "patterns": patterns,
    }
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(
        json.dumps(output, ensure_ascii=False, separators=(",", ":")),
        encoding="utf-8",
    )
    print(f"Wrote {len(patterns)} patterns and {len(found)} stars to {args.output}")


if __name__ == "__main__":
    main()
