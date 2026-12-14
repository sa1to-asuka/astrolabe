"""Prepare an offline Astrometry.net compatibility runtime; never starts ANSVR server.
Run once with network access. Image solving itself is completely offline.
"""
from pathlib import Path
from concurrent.futures import ThreadPoolExecutor
import urllib.request, zipfile, subprocess, hashlib, json, shutil
import importlib.util

base = Path(__file__).resolve().parents[1]
tools = base / '.tools'
runtime = base / '.runtime'
tools.mkdir(exist_ok=True)
indexes = runtime / 'indexes'
indexes.mkdir(parents=True, exist_ok=True)


def download(url, path, expected=None):
    if path.exists() and (not expected or hashlib.md5(path.read_bytes()).hexdigest() == expected):
        return
    partial = path.with_suffix(path.suffix + '.partial')
    print('Downloading', path.name, flush=True)
    with urllib.request.urlopen(url, timeout=60) as response, partial.open('wb') as out:
        while chunk := response.read(1024 * 1024):
            out.write(chunk)
    if expected and hashlib.md5(partial.read_bytes()).hexdigest() != expected:
        raise RuntimeError('Index checksum mismatch: ' + path.name)
    partial.replace(path)


engine = runtime / 'ansvr/cygwin_ansvr/lib/astrometry/bin/solve-field.exe'
if not engine.exists():
    download('https://adgsoftware.com/ansvr/ansvr-setup-0.22.exe', tools / 'ansvr-setup.exe')
    download('https://github.com/dscharrer/innoextract/releases/download/1.9/innoextract-1.9-windows.zip', tools / 'innoextract.zip')
    with zipfile.ZipFile(tools / 'innoextract.zip') as archive:
        archive.extractall(tools / 'innoextract')
    subprocess.run([str(tools / 'innoextract/innoextract.exe'), '--extract', '--output-dir', str(tools / 'ansvr'), str(tools / 'ansvr-setup.exe')], check=True, stdout=subprocess.DEVNULL)
    archive = next((tools / 'ansvr').rglob('cygwin_ansvr.zip'), None) or next((tools / 'ansvr').rglob('zip1.zip'))
    with zipfile.ZipFile(archive) as source:
        source.extractall(runtime / 'ansvr')

spec = importlib.util.spec_from_file_location('runtime_links', base / 'scripts/runtime-links.py')
links = importlib.util.module_from_spec(spec)
spec.loader.exec_module(links)
links.materialize(runtime / 'ansvr/cygwin_ansvr')

checksums = urllib.request.urlopen('https://data.astrometry.net/4100/md5sums.txt', timeout=30).read().decode()
lookup = {line.split()[1].lstrip('*'): line.split()[0] for line in checksums.splitlines() if len(line.split()) == 2}
names = [f'index-{n}.fits' for n in range(4111, 4120)]
with ThreadPoolExecutor(max_workers=4) as pool:
    list(pool.map(lambda name: download('https://data.astrometry.net/4100/' + name, indexes / name, lookup[name]), names))
(runtime / 'manifest.json').write_text(json.dumps({
    'engine': 'Astrometry.net via ANSVR 0.22 compatibility runtime',
    'indexes': names,
    'checksums': {name: lookup[name] for name in names}
}, indent=2))

# Prune the extracted Cygwin distribution down to only required Astrometry.net binaries/DLLs
prune_spec = importlib.util.spec_from_file_location('prune_runtime', base / 'scripts/prune-runtime.py')
prune = importlib.util.module_from_spec(prune_spec)
prune_spec.loader.exec_module(prune)
prune.main()

shutil.rmtree(tools, ignore_errors=True)
print('Offline runtime ready and pruned. Index size:', sum((indexes / n).stat().st_size for n in names), 'bytes', flush=True)
