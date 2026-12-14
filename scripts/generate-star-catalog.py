"""Build the compact, offline bright-star catalog used by the viewport.

Input is the public HYG database CSV (CC BY-SA 4.0) with the standard columns
`ra,dec,mag,bayer,con,proper`. Output contains only stars visible in wide-field
photographs and the names needed by the annotation layer.
"""

from __future__ import annotations

import argparse
import csv
import gzip
import json
from pathlib import Path


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("input", type=Path, help="HYG CSV source")
    parser.add_argument(
        "--output",
        type=Path,
        default=Path(__file__).resolve().parents[1] / "src/lib/data/stars.json",
    )
    parser.add_argument("--max-magnitude", type=float, default=6.0)
    parser.add_argument("--min-magnitude", type=float, default=-99.0)
    args = parser.parse_args()

    stars = []
    opener = gzip.open if args.input.suffix.lower() == ".gz" else open
    with opener(args.input, "rt", encoding="utf-8", newline="") as source:
        for row in csv.DictReader(source):
            try:
                # HYG stores right ascension in hours; the application uses degrees.
                ra = round(float(row["ra"]) * 15.0, 5)
                dec = round(float(row["dec"]), 5)
                magnitude = round(float(row["mag"]), 2)
            except (KeyError, TypeError, ValueError):
                continue
            if magnitude > args.max_magnitude or magnitude <= args.min_magnitude:
                continue
            proper = (row.get("proper") or "").strip()
            if proper == "Sol":
                continue
            stars.append(
                {
                    "ra": ra,
                    "dec": dec,
                    "mag": magnitude,
                    "bayer": (row.get("bayer") or "").strip(),
                    "con": (row.get("con") or "").strip(),
                    "name": proper,
                }
            )

    stars.sort(key=lambda star: (star["mag"], star["ra"], star["dec"]))
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(
        json.dumps(stars, ensure_ascii=False, separators=(",", ":")),
        encoding="utf-8",
    )
    print(f"Wrote {len(stars)} stars to {args.output}")


if __name__ == "__main__":
    main()
