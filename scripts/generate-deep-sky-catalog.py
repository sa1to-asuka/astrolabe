#!/usr/bin/env python3
"""Build the compact offline deep-sky catalogue from OpenNGC.

Source: https://github.com/mattiaverga/OpenNGC
License: CC BY-SA 4.0

The generated file keeps only the fields needed for projection, filtering and
labels. Object positions and identifiers remain derived from OpenNGC.
"""

from __future__ import annotations

import argparse
import csv
import hashlib
import io
import json
import re
import urllib.request
import zipfile
from pathlib import Path
from typing import Any

ARCHIVE_URL = "https://codeload.github.com/mattiaverga/OpenNGC/zip/refs/heads/master"
FILES = {
    "ngc": "database_files/NGC.csv",
    "addendum": "database_files/addendum.csv",
}


def read_archive(path: Path) -> tuple[dict[str, str], str]:
    digest = hashlib.sha256(path.read_bytes()).hexdigest()
    files: dict[str, str] = {}
    with zipfile.ZipFile(path) as archive:
        for member in archive.namelist():
            for key, relative in FILES.items():
                if member.endswith(f"/{relative}"):
                    files[key] = archive.read(member).decode("utf-8-sig")
    missing = set(FILES) - set(files)
    if missing:
        raise RuntimeError(f"OpenNGC archive is missing: {', '.join(sorted(missing))}")
    return files, digest


def parse_ra(value: str) -> float | None:
    parts = value.strip().split(":")
    if len(parts) != 3:
        return None
    try:
        hours, minutes, seconds = (float(part) for part in parts)
    except ValueError:
        return None
    return (hours + minutes / 60 + seconds / 3600) * 15


def parse_dec(value: str) -> float | None:
    text = value.strip()
    if not text:
        return None
    sign = -1 if text[0] == "-" else 1
    parts = text.lstrip("+-").split(":")
    if len(parts) != 3:
        return None
    try:
        degrees, minutes, seconds = (float(part) for part in parts)
    except ValueError:
        return None
    return sign * (degrees + minutes / 60 + seconds / 3600)


def number(value: str) -> float | None:
    try:
        result = float(value)
    except (TypeError, ValueError):
        return None
    return result if result == result and abs(result) < 1e6 else None


def unique(values: list[str]) -> list[str]:
    seen: set[str] = set()
    result: list[str] = []
    for value in values:
        value = value.strip()
        if value and value not in seen:
            seen.add(value)
            result.append(value)
    return result


def catalog_alias(value: str) -> str | None:
    text = value.strip().upper()
    caldwell = re.match(r"^C\s*0*(\d{1,3})$", text)
    if caldwell:
        return f"C{int(caldwell.group(1)):03d}"
    melotte = re.match(r"^MEL\s*0*(\d{1,3})$", text)
    if melotte:
        return f"Mel{int(melotte.group(1)):03d}"
    return None


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--output",
        type=Path,
        default=Path("src/lib/data/deep-sky.json"),
    )
    parser.add_argument(
        "--archive",
        type=Path,
        help="Existing OpenNGC master ZIP; downloaded to a temporary file when omitted.",
    )
    args = parser.parse_args()

    archive_path = args.archive
    temporary: Path | None = None
    if archive_path is None:
        temporary = Path(".tools/OpenNGC-master.zip")
        temporary.parent.mkdir(parents=True, exist_ok=True)
        request = urllib.request.Request(
            ARCHIVE_URL,
            headers={"User-Agent": "Astrolabe-OpenNGC-Builder"},
        )
        with urllib.request.urlopen(request, timeout=120) as response:
            temporary.write_bytes(response.read())
        archive_path = temporary
    sources, archive_sha256 = read_archive(archive_path)

    objects: dict[str, dict[str, Any]] = {}
    counts = {"messier": 0, "caldwell": 0, "melotte": 0, "ngcIc": 0}
    for source_name, path in FILES.items():
        reader = csv.DictReader(
            io.StringIO(sources[source_name]),
            delimiter=";",
        )
        for row in reader:
            name = (row.get("Name") or "").strip()
            ra = parse_ra(row.get("RA") or "")
            dec = parse_dec(row.get("Dec") or "")
            if not name or ra is None or dec is None:
                continue

            catalog_names: list[str] = []
            messier = (row.get("M") or "").strip()
            if messier:
                catalog_names.append(f"M{messier}")
            if name.upper().startswith("C") and name[1:].isdigit():
                catalog_names.append(name.upper())
            if name.upper().startswith("MEL"):
                catalog_names.append(name.upper())
            if name.upper().startswith("NGC"):
                catalog_names.append(name.upper())
            if name.upper().startswith("IC"):
                catalog_names.append(name.upper())

            identifiers = [
                item.strip()
                for item in (row.get("Identifiers") or "").split(",")
                if item.strip()
            ]
            catalog_names.extend(
                alias
                for item in identifiers
                if (alias := catalog_alias(item))
            )
            if not catalog_names and source_name == "addendum":
                continue

            catalogs: list[str] = []
            if any(item.startswith("M") for item in catalog_names):
                catalogs.append("messier")
                counts["messier"] += 1
            if any(item.startswith("C") and item[1:].isdigit() for item in catalog_names):
                catalogs.append("caldwell")
                counts["caldwell"] += 1
            if any(item.startswith("MEL") for item in catalog_names):
                catalogs.append("melotte")
                counts["melotte"] += 1
            if name.upper().startswith(("NGC", "IC")):
                catalogs.append("ngcIc")
                counts["ngcIc"] += 1

            aliases = unique(catalog_names + identifiers[:12])
            common = unique(
                item.strip()
                for item in (row.get("Common names") or "").split(",")
                if item.strip()
            )[:3]
            mag_v = number(row.get("V-Mag") or "")
            mag_b = number(row.get("B-Mag") or "")
            magnitude = mag_v if mag_v is not None else mag_b
            major_axis = number(row.get("MajAx") or "")
            minor_axis = number(row.get("MinAx") or "")
            surface_brightness = number(row.get("SurfBr") or "")
            kind = (row.get("Type") or "").strip()

            objects[name] = {
                "name": name,
                "ra": round(ra, 6),
                "dec": round(dec, 6),
                "type": kind,
                "magnitude": magnitude,
                "majorAxis": major_axis,
                "minorAxis": minor_axis,
                "surfaceBrightness": surface_brightness,
                "constellation": (row.get("Const") or "").strip(),
                "aliases": aliases[:16],
                "commonNames": common,
                "catalogs": catalogs,
            }

    payload = {
        "schemaVersion": 1,
        "source": {
            "name": "OpenNGC",
            "repository": "https://github.com/mattiaverga/OpenNGC",
            "revision": "master",
            "archiveSha256": archive_sha256,
            "license": "CC-BY-SA-4.0",
        },
        "counts": counts,
        "objects": sorted(objects.values(), key=lambda item: item["name"]),
    }
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(
        json.dumps(payload, ensure_ascii=False, separators=(",", ":")),
        encoding="utf-8",
    )
    print(
        f"Wrote {len(objects)} objects to {args.output} "
        f"({args.output.stat().st_size / 1024:.1f} KiB), counts={counts}"
    )


if __name__ == "__main__":
    main()
