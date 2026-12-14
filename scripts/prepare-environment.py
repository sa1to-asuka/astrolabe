"""Development setup only. Does not install ANSVR or start a network service."""
from pathlib import Path
from concurrent.futures import ThreadPoolExecutor
import urllib.request, zipfile, subprocess, json, os

base = Path(__file__).resolve().parents[1]
tools = base / '.tools'
tools.mkdir(exist_ok=True)
def download(url, target):
    if target.exists(): return
    with urllib.request.urlopen(url, timeout=60) as response, target.open('wb') as out:
        while chunk := response.read(1024 * 1024): out.write(chunk)

tasks = [
 ('https://adgsoftware.com/ansvr/ansvr-setup-0.22.exe', tools/'ansvr-setup.exe'),
 ('https://github.com/dscharrer/innoextract/releases/download/1.9/innoextract-1.9-windows.zip', tools/'innoextract.zip'),
 ('https://aka.ms/vs/17/release/vs_buildtools.exe', tools/'vs_buildtools.exe'),
]
with ThreadPoolExecutor(max_workers=3) as pool:
    list(pool.map(lambda task: download(*task), tasks))
with zipfile.ZipFile(tools/'innoextract.zip') as archive: archive.extractall(tools/'innoextract')
print('Downloads ready', flush=True)
result = subprocess.run([str(tools/'vs_buildtools.exe'), '--quiet', '--wait', '--norestart', '--nocache', '--installPath', r'C:\BuildTools', '--add', 'Microsoft.VisualStudio.Workload.VCTools', '--includeRecommended'], capture_output=True)
print('Build tools setup exit:', result.returncode, flush=True)
