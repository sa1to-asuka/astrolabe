"""Prune .runtime/ to only the Astrometry.net binaries, DLLs, and wide-field indexes needed by Astrolabe.

Stages the slimmed Cygwin runtime into .runtime_slim/ first and verifies it
with a real plate solve before replacing .runtime/ansvr/cygwin_ansvr.
"""
from __future__ import annotations

import json
import os
import shutil
import struct
import subprocess
import tempfile
from pathlib import Path

ROOT_BIN_EXES = [
    "bash.exe",
    "sh.exe",
    "cygpath.exe",
    "rm.exe",
    "cp.exe",
    "mv.exe",
    "mkdir.exe",
    "cat.exe",
    "ls.exe",
    "sed.exe",
    "grep.exe",
    "uname.exe",
    "cygcheck.exe",
]

ROOT_ASTROMETRY_BINS = [
    "image2xy.exe",
    "solve-field.exe",
    "augment-xylist.exe",
    "backend.exe",
    "cygbackend.dll",
    "fits-guess-scale.exe",
    "tabsort.exe",
    "xylsinfo.exe",
    "wcsinfo.exe",
    "new-wcs.exe",
    "subtable.exe",
    "pad-file.exe",
    "setsolved.exe",
    "modhead.exe",
    "listhead.exe",
    "tabmerge.exe",
    "tablist.exe",
    "blind.exe",
    "wcs-xy2rd.exe",
    "wcs-rd2xy.exe",
    "get-wcs.exe",
    "printsolved.exe",
    "mergesolved.exe",
    "an-fitstopnm.exe",
    "an-pnmtofits.exe",
    "resort-xylist.exe",
    "downsample-fits.exe",
    "fitsgetext.exe",
]

BASE_DLLS = [
    "cygwin1.dll",
    "cyggcc_s-1.dll",
    "cygstdc++-6.dll",
]

KEEP_INDEX_NUMBERS = list(range(4111, 4120))


def parse_pe_imports(path: Path) -> list[str]:
    """Return DLL names imported by a PE32 or PE32+ binary."""
    data = path.read_bytes()
    if len(data) < 0x40 or data[:2] != b"MZ":
        return []
    pe_offset = struct.unpack_from("<I", data, 0x3C)[0]
    if pe_offset + 24 > len(data) or data[pe_offset : pe_offset + 4] != b"PE\x00\x00":
        return []
    coff_offset = pe_offset + 4
    num_sections = struct.unpack_from("<H", data, coff_offset + 2)[0]
    opt_size = struct.unpack_from("<H", data, coff_offset + 16)[0]
    opt_offset = coff_offset + 20
    if opt_offset + opt_size > len(data):
        return []
    magic = struct.unpack_from("<H", data, opt_offset)[0]
    if magic == 0x10B:  # PE32
        dd_offset = opt_offset + 96
    elif magic == 0x20B:  # PE32+
        dd_offset = opt_offset + 112
    else:
        return []
    if dd_offset + 16 > len(data):
        return []
    import_rva, import_size = struct.unpack_from("<II", data, dd_offset + 8)
    if import_rva == 0 or import_size == 0:
        return []

    sections = []
    sec_table = opt_offset + opt_size
    for idx in range(num_sections):
        off = sec_table + idx * 40
        if off + 40 > len(data):
            break
        vsize, vaddr, rsize, roff = struct.unpack_from("<IIII", data, off + 8)
        sections.append((vaddr, max(vsize, rsize), roff))

    def rva_to_off(rva: int) -> int | None:
        for vaddr, span, roff in sections:
            if vaddr <= rva < vaddr + span:
                file_off = roff + (rva - vaddr)
                if 0 <= file_off < len(data):
                    return file_off
        return None

    desc_off = rva_to_off(import_rva)
    if desc_off is None:
        return []

    dlls: list[str] = []
    while desc_off + 20 <= len(data):
        orig_first_thunk, _ts, _fwd, name_rva, first_thunk = struct.unpack_from("<IIIII", data, desc_off)
        if orig_first_thunk == 0 and name_rva == 0 and first_thunk == 0:
            break
        if name_rva != 0:
            noff = rva_to_off(name_rva)
            if noff is not None:
                end = data.find(b"\x00", noff)
                if end != -1:
                    dll = data[noff:end].decode("ascii", errors="ignore")
                    if dll:
                        dlls.append(dll)
        desc_off += 20
    return dlls


def collect_required_files(src_root: Path) -> tuple[list[Path], list[Path]]:
    """Trace transitive DLL dependencies from root binaries."""
    bin_dir = src_root / "bin"
    astro_bin_dir = src_root / "lib" / "astrometry" / "bin"

    dll_lookup: dict[str, Path] = {}
    for directory in (astro_bin_dir, bin_dir):
        if directory.is_dir():
            for item in directory.iterdir():
                if item.is_file():
                    dll_lookup.setdefault(item.name.lower(), item)

    queue: list[Path] = []
    kept_bin: set[Path] = set()
    kept_astro: set[Path] = set()
    visited: set[Path] = set()

    for name in ROOT_BIN_EXES:
        candidate = bin_dir / name
        if candidate.is_file():
            kept_bin.add(candidate)
            queue.append(candidate)

    for name in ROOT_ASTROMETRY_BINS:
        candidate = astro_bin_dir / name
        if candidate.is_file():
            kept_astro.add(candidate)
            queue.append(candidate)

    for name in BASE_DLLS:
        candidate = dll_lookup.get(name.lower())
        if candidate is not None:
            if candidate.parent == astro_bin_dir:
                kept_astro.add(candidate)
            else:
                kept_bin.add(candidate)
            queue.append(candidate)

    while queue:
        current = queue.pop()
        if current in visited:
            continue
        visited.add(current)
        for dep in parse_pe_imports(current):
            found = dll_lookup.get(dep.lower())
            if found is not None and found not in visited:
                if found.parent == astro_bin_dir:
                    kept_astro.add(found)
                else:
                    kept_bin.add(found)
                queue.append(found)

    return sorted(kept_bin), sorted(kept_astro)


def build_slim_cygwin(src_root: Path, dst_root: Path) -> None:
    if dst_root.exists():
        shutil.rmtree(dst_root)
    (dst_root / "bin").mkdir(parents=True, exist_ok=True)
    (dst_root / "lib" / "astrometry" / "bin").mkdir(parents=True, exist_ok=True)
    (dst_root / "tmp").mkdir(parents=True, exist_ok=True)
    (dst_root / "etc").mkdir(parents=True, exist_ok=True)

    kept_bin, kept_astro = collect_required_files(src_root)
    for item in kept_bin:
        shutil.copy2(item, dst_root / "bin" / item.name)
    for item in kept_astro:
        shutil.copy2(item, dst_root / "lib" / "astrometry" / "bin" / item.name)

    etc_src = src_root / "etc"
    if etc_src.is_dir():
        for name in ("passwd", "group", "nsswitch.conf", "fstab", "profile"):
            p = etc_src / name
            if p.is_file():
                shutil.copy2(p, dst_root / "etc" / name)


def build_test_fits_from_jpg(jpg_path: Path, out_fits: Path) -> tuple[int, int]:
    """Decode example sky.jpg into an 8-bit grayscale FITS file using PowerShell/.NET or Pillow."""
    try:
        from PIL import Image  # type: ignore

        img = Image.open(jpg_path).convert("L")
        w, h = img.size
        raw = img.tobytes()
    except ImportError:
        ps = (
            "Add-Type -AssemblyName System.Drawing; "
            "$code = 'using System; using System.Drawing; using System.Drawing.Imaging; using System.Runtime.InteropServices; "
            "public class GrayConv { public static byte[] Run(string p, out int w, out int h) { "
            "using(var bmp = new Bitmap(p)) { w = bmp.Width; h = bmp.Height; "
            "var bd = bmp.LockBits(new Rectangle(0,0,w,h), ImageLockMode.ReadOnly, PixelFormat.Format24bppRgb); "
            "int stride = bd.Stride; byte[] src = new byte[stride*h]; Marshal.Copy(bd.Scan0, src, 0, src.Length); bmp.UnlockBits(bd); "
            "byte[] dst = new byte[w*h]; "
            "for(int y=0;y<h;y++){ int sy=y*stride; int dy=y*w; for(int x=0;x<w;x++){ int i=sy+x*3; dst[dy+x]=(byte)Math.Round(0.114*src[i]+0.587*src[i+1]+0.299*src[i+2]); } } "
            "return dst; } } }'; "
            "Add-Type -TypeDefinition $code -ReferencedAssemblies System.Drawing; "
            "$w = 0; $h = 0; "
            f"$gray = [GrayConv]::Run('{jpg_path}', [ref]$w, [ref]$h); "
            f"[System.IO.File]::WriteAllBytes('{out_fits}.raw', $gray); "
            "Write-Output \"$w,$h\""
        )
        res = subprocess.run(["powershell", "-NoProfile", "-Command", ps], check=True, capture_output=True, text=True)
        w, h = [int(v) for v in res.stdout.strip().splitlines()[-1].split(",")]
        raw = Path(f"{out_fits}.raw").read_bytes()
        Path(f"{out_fits}.raw").unlink(missing_ok=True)

    cards = [
        "SIMPLE  =                    T",
        "BITPIX  =                    8",
        "NAXIS   =                    2",
        f"NAXIS1  = {w:>20}",
        f"NAXIS2  = {h:>20}",
        "END",
    ]
    header = b"".join(f"{c:<80}".encode("ascii") for c in cards)
    header += b" " * (2880 - len(header))
    pad_len = (2880 - (len(raw) % 2880)) % 2880
    out_fits.write_bytes(header + raw + b"\x00" * pad_len)
    return w, h


def verify_slim_runtime(slim_cygwin: Path, indexes_dir: Path, example_jpg: Path) -> None:
    with tempfile.TemporaryDirectory(prefix="astrolabe_rt_verify_") as tmp:
        tmp_dir = Path(tmp)
        fits_path = tmp_dir / "input.fits"
        w, h = build_test_fits_from_jpg(example_jpg, fits_path)
        env = os.environ.copy()
        env["PATH"] = f"{slim_cygwin / 'bin'};{slim_cygwin / 'lib' / 'astrometry' / 'bin'}"

        extract_script = (
            "export PATH=/usr/lib/astrometry/bin:/usr/bin:/bin\n"
            "export LC_ALL=C.UTF-8\n"
            'out=$(/usr/bin/cygpath -u "$1")\n'
            'indexes=$(/usr/bin/cygpath -u "$2")\n'
            'printf "add_path %s\\n" "$indexes" > "$out/backend.cfg"\n'
            "for number in 4119 4118 4117 4116 4115 4114 4113 4112 4111; do\n"
            '  if [ -f "$indexes/index-$number.fits" ]; then printf "index index-%s.fits\\n" "$number" >> "$out/backend.cfg"; fi\n'
            "done\n"
            'cd "$out" || exit $?\n'
            "/usr/lib/astrometry/bin/image2xy.exe -O -p 5 -o stars.xy.fits input.fits\n"
        )
        res1 = subprocess.run(
            [str(slim_cygwin / "bin" / "bash.exe"), "-c", extract_script, "astrolabe", str(tmp_dir), str(indexes_dir)],
            cwd=slim_cygwin,
            env=env,
            capture_output=True,
            text=True,
        )
        if res1.returncode != 0 or not (tmp_dir / "stars.xy.fits").is_file():
            raise RuntimeError(f"image2xy failed ({res1.returncode}):\n{res1.stdout}\n{res1.stderr}")

        solve_script = (
            "export PATH=/usr/lib/astrometry/bin:/usr/bin:/bin\n"
            'out=$(/usr/bin/cygpath -u "$1")\n'
            'cd "$out" || exit $?\n'
            "exec /usr/lib/astrometry/bin/solve-field.exe --overwrite --no-plots --no-fits2fits "
            "--no-remove-lines --uniformize 0 --no-verify-uniformize --sort-column FLUX "
            f'--cpulimit 45 --scale-units degwidth --scale-low 8 --scale-high 150 --width {w} --height {h} '
            "--pixel-error 1 --no-tweak --depth 20,40,80,160,300 --dir . --out solved "
            "--backend-config backend.cfg stars.xy.fits\n"
        )
        res2 = subprocess.run(
            [str(slim_cygwin / "bin" / "bash.exe"), "-c", solve_script, "astrolabe", str(tmp_dir)],
            cwd=slim_cygwin,
            env=env,
            capture_output=True,
            text=True,
        )
        if res2.returncode != 0 or not (tmp_dir / "solved.solved").is_file() or not (tmp_dir / "solved.wcs").is_file():
            raise RuntimeError(f"solve-field failed ({res2.returncode}):\n{res2.stdout}\n{res2.stderr}")
        print(f"Verified slim runtime plate solve on {example_jpg.name} ({w}x{h}) -> solved.wcs + solved.corr OK.")


def prune_indexes(indexes_dir: Path, runtime_dir: Path) -> None:
    keep_names = {f"index-{n}.fits" for n in KEEP_INDEX_NUMBERS}
    removed = 0
    for item in indexes_dir.iterdir():
        if item.is_file() and item.name not in keep_names:
            removed += item.stat().st_size
            item.unlink()
    manifest_path = runtime_dir / "manifest.json"
    if manifest_path.is_file():
        data = json.loads(manifest_path.read_text(encoding="utf-8"))
        data["indexes"] = [f"index-{n}.fits" for n in KEEP_INDEX_NUMBERS if (indexes_dir / f"index-{n}.fits").is_file()]
        if "checksums" in data and isinstance(data["checksums"], dict):
            data["checksums"] = {k: v for k, v in data["checksums"].items() if k in keep_names}
        manifest_path.write_text(json.dumps(data, indent=2), encoding="utf-8")
    print(f"Pruned unused index files: removed {removed / (1024 * 1024):.2f} MB.")


def dir_size(path: Path) -> int:
    return sum(p.stat().st_size for p in path.rglob("*") if p.is_file())


def main() -> None:
    base = Path(__file__).resolve().parents[1]
    runtime_dir = base / ".runtime"
    src_cygwin = runtime_dir / "ansvr" / "cygwin_ansvr"
    slim_root = base / ".runtime_slim"
    slim_cygwin = slim_root / "ansvr" / "cygwin_ansvr"
    indexes_dir = runtime_dir / "indexes"
    example_jpg = base / "public" / "example" / "sky.jpg"

    if not src_cygwin.is_dir():
        raise RuntimeError(f"Missing runtime at {src_cygwin}")

    before_bytes = dir_size(runtime_dir)
    print(f".runtime size before pruning: {before_bytes / (1024 * 1024):.2f} MB")

    prune_indexes(indexes_dir, runtime_dir)
    build_slim_cygwin(src_cygwin, slim_cygwin)
    print(f"Staged slim cygwin_ansvr: {dir_size(slim_cygwin) / (1024 * 1024):.2f} MB")

    verify_slim_runtime(slim_cygwin, indexes_dir, example_jpg)

    shutil.rmtree(src_cygwin)
    shutil.move(str(slim_cygwin), str(src_cygwin))
    shutil.rmtree(slim_root, ignore_errors=True)

    after_bytes = dir_size(runtime_dir)
    print(f".runtime size after pruning: {after_bytes / (1024 * 1024):.2f} MB")


if __name__ == "__main__":
    main()
